import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PassThrough } from 'node:stream';
import vm from 'node:vm';
import { createMcpFilterProxy } from '../src/mcp/proxy.mjs';
import { computePipDimensions, createPipManager, matchWindowByTarget } from '../src/pip/manager.mjs';
import {
  clearRuntimeEndpoint,
  extractActivityFromToolCall,
  extractCursorHintFromToolArgs,
  extractCursorStepsFromToolArgs,
  extractSnapshotIdFromToken,
  notifySidecarActivity,
  parseElementsFromTreeMarkdown,
  readRuntimeEndpoint,
  writeRuntimeEndpoint,
} from '../src/pip/runtime-bridge.mjs';
import { resolveCallerConversationFromTranscripts } from '../src/pip/transcript-attribution.mjs';
import { PLUGIN_VERSION } from '../src/shared/constants.mjs';
import { DEFAULT_SETTINGS, createSettingsStore } from '../src/shared/settings.mjs';
import { createLivePaneServer } from '../src/sidecar/server.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function makeTempDir() {
  return mkdtempSync(join(tmpdir(), 'agy-cu-pip-test-'));
}

function createFakePipChild() {
  const proc = new EventEmitter();
  const sent = [];
  proc.killed = false;
  proc.exitCode = null;
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.stdin.on('data', (chunk) => {
    for (const line of chunk.toString('utf8').split('\n')) {
      if (line.trim()) sent.push(JSON.parse(line));
    }
  });
  proc.kill = () => {
    proc.killed = true;
    proc.exitCode = 0;
    proc.emit('exit', 0, null);
    return true;
  };
  return { proc, sent };
}

test('computePipDimensions adapts with exact proportional contain-fit across portrait, square, and landscape presets', () => {
  // Calculator 230x408 (portrait) -> fits inside medium portrait box (196x264) preserving true 230:408 ratio (zero pillarboxes)
  const calcMed = computePipDimensions('medium', { width: 230, height: 408 });
  assert.deepEqual(calcMed, { width: 149, height: 264 });
  assert.ok(Math.abs(calcMed.width / calcMed.height - 230 / 408) < 0.005);

  const calcCompact = computePipDimensions('compact', { width: 230, height: 408 });
  assert.deepEqual(calcCompact, { width: 126, height: 224 });

  const calcLarge = computePipDimensions('large', { width: 230, height: 408 });
  assert.deepEqual(calcLarge, { width: 189, height: 336 });

  // Tall 50:120 aspect preserves exact 50:120 inside medium box (196x264) -> 110x264
  const tallRatio = computePipDimensions('medium', { width: 50, height: 120 });
  assert.deepEqual(tallRatio, { width: 110, height: 264 });

  // Slightly portrait 230x320 -> 190x264 (never exceeds 196x264)
  const portrait = computePipDimensions('medium', { width: 230, height: 320 });
  assert.deepEqual(portrait, { width: 190, height: 264 });

  // 16:10 Chrome 1440x900 in compact (224x150) -> exact 224x140 (zero letterboxes)
  const landscape = computePipDimensions('compact', { width: 1440, height: 900 });
  assert.deepEqual(landscape, { width: 224, height: 140 });

  // Square 800x800 in medium (276x184) -> exact 184x184
  const square = computePipDimensions('medium', { width: 800, height: 800 });
  assert.deepEqual(square, { width: 184, height: 184 });

  const fallback = computePipDimensions('large', null);
  assert.deepEqual(fallback, { width: 360, height: 240 });
});

test('runtime-bridge writes, reads, PID-guards cleanup, and extracts tool activities', async () => {
  const dir = makeTempDir();
  const filePath = join(dir, 'runtime.json');
  try {
    assert.equal(readRuntimeEndpoint(filePath), null);
    writeRuntimeEndpoint({
      origin: 'http://127.0.0.1:43210',
      port: 43210,
      token: 'secret-tok',
      pid: 99991,
      filePath,
    });
    const read = readRuntimeEndpoint(filePath);
    assert.equal(read.origin, 'http://127.0.0.1:43210');
    assert.equal(read.token, 'secret-tok');

    // Mismatched PID must not delete another live server's runtime file
    clearRuntimeEndpoint({ pid: 11111, filePath });
    assert.ok(readRuntimeEndpoint(filePath));

    // Activity extraction
    assert.equal(extractActivityFromToolCall('list_apps', {}), null);
    assert.deepEqual(
      extractActivityFromToolCall('click', { pid: 123, window_id: 456, session: 's1' }),
      {
        tool: 'click',
        pid: 123,
        windowId: 456,
        app: '',
        session: 's1',
        conversationId: '',
        phase: 'start',
        ended: false,
        foreground: false,
        stepSpec: { tool: 'click', args: { pid: 123, window_id: 456 } },
      },
    );
    assert.deepEqual(extractActivityFromToolCall('end_session', { session: 's1' }), {
      tool: 'end_session',
      session: 's1',
      conversationId: '',
      phase: 'end',
      ended: true,
    });

    // Fire-and-forget notification
    const calls = [];
    notifySidecarActivity(
      { tool: 'click', pid: 123, windowId: 456 },
      {
        filePath,
        fetchFn: async (url, init) => {
          calls.push({ url, init });
          return { ok: true };
        },
      },
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'http://127.0.0.1:43210/api/pip/activity');
    assert.equal(calls[0].init.headers['X-Sidecar-Token'], 'secret-tok');

    clearRuntimeEndpoint({ pid: 99991, filePath });
    assert.equal(readRuntimeEndpoint(filePath), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createPipManager honors autoPip default, session dismiss suppression, and settings updates', async () => {
  const dir = makeTempDir();
  try {
    const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
    assert.equal(settingsStore.get().autoPip, true);

    const { proc, sent } = createFakePipChild();
    const mgr = createPipManager({
      getServerInfo: () => ({ origin: 'http://127.0.0.1:55555', port: 55555, adminToken: 'adm' }),
      settingsStore,
      platform: 'darwin',
      ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
      spawnFn: () => proc,
    });

    // 1. Auto-pops on first activity (and forwards windowId + autoFps/fps for native macOS ScreenCaptureKit GPU streaming)
    const r1 = await mgr.reportActivity({ tool: 'click', pid: 100, windowId: 200, app: 'Calculator', session: 'runA' });
    assert.equal(r1.autoPopped, true);
    assert.equal(mgr.getStatus().visible, true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].cmd, 'show');
    assert.equal(sent[0].url, 'http://127.0.0.1:55555/pip?token=adm');
    assert.equal(sent[0].windowId, 200);
    assert.equal(sent[0].autoFps, true);
    assert.equal(sent[0].fps, 60);
    assert.equal(sent[0].onlyWhenHostActive, true);
    assert.equal(sent[0].sizePreset, 'medium');

    // Live config sync forwards updated onlyWhenHostActive flag without hiding PiP
    settingsStore.update({ pipOnlyWhenHostActive: false });
    assert.equal(mgr.syncConfig(), true);
    const lastCfg1 = [...sent].reverse().find((c) => c.cmd === 'config');
    assert.ok(lastCfg1);
    assert.equal(lastCfg1.onlyWhenHostActive, false);

    // Native helper streamMode telemetry updates pip status cleanly
    proc.stdout.write(`${JSON.stringify({ event: 'streamMode', mode: 'native-sck', fps: 30, nativeScreenCaptureAccess: true })}\n`);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(mgr.getStatus().streamMode, 'native-sck');
    assert.equal(mgr.getStatus().nativeScreenCaptureAccess, true);

    // Explicit screen capture permission request forwards cmd and handles screenAccess event
    const reqRes = mgr.requestNativeScreenCaptureAccess();
    assert.equal(reqRes.requested, true);
    assert.equal(sent.at(-1).cmd, 'requestScreenCapture');
    proc.stdout.write(`${JSON.stringify({ event: 'screenAccess', nativeScreenCaptureAccess: false })}\n`);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(mgr.getStatus().nativeScreenCaptureAccess, false);

    // 2. User manually closes PiP -> suppresses further auto-pops in SAME session
    proc.stdout.write(`${JSON.stringify({ event: 'closed' })}\n`);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(mgr.getStatus().visible, false);

    const r2 = await mgr.reportActivity({ tool: 'type_text', pid: 100, windowId: 200, session: 'runA' });
    assert.equal(r2.autoPopped, false);
    assert.equal(r2.reason, 'dismissed_for_run');

    // 3. New session cleanly re-enables auto-popup
    const r3 = await mgr.reportActivity({ tool: 'launch_app', app: 'TextEdit', session: 'runB' });
    assert.equal(r3.autoPopped, true);
    assert.equal(mgr.getStatus().visible, true);

    // 4. Disabling autoPip blocks automatic popups while manual show still works
    mgr.hide();
    settingsStore.update({ autoPip: false });
    const r4 = await mgr.reportActivity({ tool: 'click', pid: 100, windowId: 200, session: 'runC' });
    assert.equal(r4.autoPopped, false);
    assert.equal(r4.reason, 'auto_pip_disabled');

    const rManual = await mgr.show({ manual: true });
    assert.equal(rManual.shown, true);
    assert.equal(mgr.getStatus().visible, true);

    mgr.destroy();
    assert.ok(sent.some((m) => m.cmd === 'quit'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createPipManager forwards host content anchorRect and degrades safely on anchor lookup failures', async () => {
  const dir = makeTempDir();
  try {
    const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
    const { proc, sent } = createFakePipChild();
    let mode = 'valid';
    const mgr = createPipManager({
      getServerInfo: () => ({ origin: 'http://127.0.0.1:55555', port: 55555, adminToken: 'adm' }),
      settingsStore,
      platform: 'darwin',
      ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
      spawnFn: () => proc,
      getAnchorBounds: async () => {
        if (mode === 'valid') return { x: 257.4, y: 73.2, width: 1471, height: 963 };
        if (mode === 'tiny') return { x: 0, y: 0, width: 120, height: 80 };
        throw new Error('cdp_timeout');
      },
    });

    const r1 = await mgr.show({ manual: true });
    assert.equal(r1.shown, true);
    assert.deepEqual(r1.anchorRect, { x: 257, y: 73, width: 1471, height: 963 });
    assert.deepEqual(sent[0].anchorRect, { x: 257, y: 73, width: 1471, height: 963 });

    mode = 'tiny';
    const r2 = await mgr.show({ manual: true });
    assert.equal(r2.shown, true);
    assert.equal(r2.anchorRect, null);
    assert.equal(sent[1].anchorRect, null);

    mode = 'throw';
    const r3 = await mgr.show({ manual: true });
    assert.equal(r3.shown, true);
    assert.equal(r3.anchorRect, null);
    assert.equal(sent[2].anchorRect, null);

    mgr.destroy();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('server exposes /pip and /api/pip/* with strict admin-only scope', async () => {
  const dir = makeTempDir();
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  const { proc, sent } = createFakePipChild();

  const fakeBridge = {
    getStatus: () => ({ binaryFound: true, binaryPath: '/fake/cua-driver', running: true }),
    listTools: async () => [],
    callTool: async (name) => {
      if (name === 'list_windows') {
        return { structuredContent: { windows: [{ pid: 77, window_id: 88, app_name: 'TextEdit', title: 'Doc', bounds: { x: 0, y: 0, width: 640, height: 480 }, is_on_screen: true }] } };
      }
      if (name === 'agent_display') return { structuredContent: { displays: [] } };
      if (name === 'list_sessions') return { structuredContent: { sessions: [] } };
      if (name === 'check_permissions') return { structuredContent: { accessibility: true, screen_recording: true } };
      return { structuredContent: {} };
    },
    destroy: () => {},
  };

  let srv;
  try {
    const pipManager = createPipManager({
      getServerInfo: () => ({ origin: srv.origin, port: srv.port, adminToken: srv.adminToken }),
      settingsStore,
      platform: 'darwin',
      ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
      spawnFn: () => proc,
    });

    srv = await createLivePaneServer({
      port: 0,
      adminToken: 'adm-secret',
      viewerToken: 'view-secret',
      env: { ANTIGRAVITY_SIDECAR_TOKEN: 'adm-secret' },
      bridge: fakeBridge,
      settingsStore,
      pipManager,
      enablePassivePipObserver: false,
      disableHostPreload: true,
    });

    // Unauthenticated /pip is rejected
    const unauth = await fetch(`${srv.origin}/pip`);
    assert.equal(unauth.status, 401);

    // Authenticated /pip renders classic non-module script & boot payload
    const authed = await fetch(`${srv.origin}/pip?token=adm-secret`);
    assert.equal(authed.status, 200);
    const html = await authed.text();
    assert.match(html, /"mode":"pip"/);
    assert.match(html, /<script defer src="\/assets\/pip\.js"><\/script>/);
    assert.doesNotMatch(html, /type="module"/);

    // Viewer token cannot call mutating /api/pip/*
    const viewerShow = await fetch(`${srv.origin}/api/pip/show`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'view-secret' },
      body: '{}',
    });
    assert.equal(viewerShow.status, 403);

    // Admin activity auto-pops PiP
    const actRes = await fetch(`${srv.origin}/api/pip/activity`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-secret' },
      body: JSON.stringify({ tool: 'click', pid: 77, windowId: 88, app: 'TextEdit', session: 's1' }),
    });
    const actJson = await actRes.json();
    assert.equal(actRes.status, 200);
    assert.equal(actJson.autoPopped, true);
    assert.equal(actJson.pip.visible, true);

    // Updating pipCorner while visible sends updated geometry command
    const prevCount = sent.length;
    const setRes = await fetch(`${srv.origin}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-secret' },
      body: JSON.stringify({ pipCorner: 'bottom-left' }),
    });
    const setJson = await setRes.json();
    assert.equal(setJson.settings.pipCorner, 'bottom-left');
    assert.ok(sent.length > prevCount);
    assert.equal(sent[sent.length - 1].corner, 'bottom-left');

    // Toggle hides visible PiP
    const togRes = await fetch(`${srv.origin}/api/pip/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-secret' },
      body: '{}',
    });
    const togJson = await togRes.json();
    assert.equal(togJson.visible, false);
  } finally {
    if (srv) await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP proxy emits onToolActivity only for allowed GUI tools and enriches launch_app target', async () => {
  const clientIn = new PassThrough();
  const clientOut = new PassThrough();
  const upIn = new PassThrough();
  const upOut = new PassThrough();
  const fakeChild = new EventEmitter();
  fakeChild.stdin = upIn;
  fakeChild.stdout = upOut;
  fakeChild.stderr = new PassThrough();
  fakeChild.kill = () => true;

  const activities = [];
  const proxy = createMcpFilterProxy({
    profile: 'desktop',
    binaryPath: '/fake/cua-driver',
    spawnFn: () => fakeChild,
    inStream: clientIn,
    outStream: clientOut,
    errStream: new PassThrough(),
    onToolActivity: (ev) => activities.push(ev),
  });

  // Auto-reply to upstream requests
  upIn.on('data', (chunk) => {
    for (const line of chunk.toString('utf8').split('\n')) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.method === 'initialize') {
        upOut.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: {}, instructions: '' } })}\n`);
      } else if (msg.method === 'tools/call' && msg.params?.name === 'launch_app') {
        upOut.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              content: [{ type: 'text', text: '{}' }],
              structuredContent: { pid: 9001, window_id: 4242, app_name: 'Calculator' },
            },
          })}\n`,
        );
      }
    }
  });

  clientIn.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
  // Blocked browser tool must NOT emit activity
  clientIn.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'browser_click', arguments: {} } })}\n`);
  // Allowed launch_app emits initial + enriched target activity
  clientIn.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'launch_app', arguments: { app: 'Calculator', session: 'calc1' } } })}\n`);

  await new Promise((r) => setTimeout(r, 40));

  assert.equal(activities.length, 2);
  assert.equal(activities[0].tool, 'launch_app');
  assert.equal(activities[0].app, 'Calculator');
  assert.equal(activities[1].pid, 9001);
  assert.equal(activities[1].windowId, 4242);
  assert.equal(activities[1].session, 'calc1');

  proxy.close();
});

test('MCP proxy resolves element_token via snapshot cache, nested run_steps, and localized Calculator target without passive clobber', async () => {
  assert.equal(extractSnapshotIdFromToken('s0000002a:11'), 's0000002a');
  assert.equal(extractSnapshotIdFromToken('invalid'), '');

  // Nested run_steps + snapshot resolution
  const nestedAct = extractActivityFromToolCall(
    'run_steps',
    { steps: [{ tool: 'click', args: { element_token: 's0000002a:11' } }], session: 'calc-3' },
    { resolveSnapshot: (sid) => (sid === 's0000002a' ? { pid: 20473, windowId: 86787, app: '计算器' } : null) },
  );
  assert.deepEqual(nestedAct, {
    tool: 'run_steps',
    pid: 20473,
    windowId: 86787,
    app: '计算器',
    session: 'calc-3',
    conversationId: '',
    phase: 'start',
    ended: false,
    foreground: false,
    stepSpec: { tool: 'run_steps', args: {}, steps: [{ tool: 'click', args: {} }] },
    cursorSteps: [
      {
        coordSpace: 'screen',
        x: null,
        y: null,
        fromX: null,
        fromY: null,
        action: 'click',
        button: 'left',
        elementIndex: 11,
        role: '',
        name: '',
        nth: null,
        postActionWait: 'default',
        delayMs: 0,
      },
    ],
  });

  // Localized macOS bundle_id / English name matching against Chinese macOS window title
  const windows = [
    { pid: 9178, windowId: 82356, appName: 'Code', title: 'workspace', bounds: { x: 0, y: 33, width: 1728, height: 1003 } },
    { pid: 20473, windowId: 86787, appName: '计算器', title: '计算器', bounds: { x: 371, y: 372, width: 230, height: 408 } },
  ];
  assert.equal(matchWindowByTarget(windows, { app: 'com.apple.calculator' })?.pid, 20473);
  assert.equal(matchWindowByTarget(windows, { app: 'Calculator' })?.windowId, 86787);
  assert.equal(matchWindowByTarget(windows, { pid: 20473 })?.windowId, 86787);

  // End-to-end proxy -> snapshot cache -> element_token click
  const clientIn = new PassThrough();
  const clientOut = new PassThrough();
  const upIn = new PassThrough();
  const upOut = new PassThrough();
  const fakeChild = new EventEmitter();
  fakeChild.stdin = upIn;
  fakeChild.stdout = upOut;
  fakeChild.stderr = new PassThrough();
  fakeChild.kill = () => true;

  const activities = [];
  const proxy = createMcpFilterProxy({
    profile: 'desktop',
    binaryPath: '/fake/cua-driver',
    spawnFn: () => fakeChild,
    inStream: clientIn,
    outStream: clientOut,
    errStream: new PassThrough(),
    onToolActivity: (ev) => activities.push(ev),
  });

  upIn.on('data', (chunk) => {
    for (const line of chunk.toString('utf8').split('\n')) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      assert.equal('__agyReqActivity' in msg, false, 'internal tracking fields must never leak over wire');
      if (msg.method === 'initialize') {
        upOut.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: {}, instructions: '' } })}\n`);
      } else if (msg.method === 'tools/call' && msg.params?.name === 'get_window_state') {
        upOut.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              content: [{ type: 'text', text: '{}' }],
              structuredContent: { pid: 20473, window_id: 86787, app_name: '计算器', snapshot_id: 's0000cafe' },
            },
          })}\n`,
        );
      } else if (msg.method === 'tools/call' && msg.params?.name === 'click') {
        upOut.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: '{}' }], structuredContent: { ok: true } } })}\n`);
      }
    }
  });

  clientIn.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
  clientIn.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_window_state', arguments: { pid: 20473 } } })}\n`);
  await new Promise((r) => setTimeout(r, 40));
  clientIn.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'click', arguments: { element_token: 's0000cafe:7' } } })}\n`);
  await new Promise((r) => setTimeout(r, 40));

  const clickEv = activities.find((a) => a.tool === 'click');
  assert.ok(clickEv, 'element_token click should emit activity');
  assert.equal(clickEv.pid, 20473);
  assert.equal(clickEv.windowId, 86787);
  assert.equal(clickEv.app, '计算器');
  proxy.close();

  // PipManager resolves pid-only Calculator target into portrait dimensions & rejects passive Code overwrite
  const dir = makeTempDir();
  try {
    const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
    const { proc, sent } = createFakePipChild();
    const mgr = createPipManager({
      getServerInfo: () => ({ origin: 'http://127.0.0.1:55555', port: 55555, adminToken: 'adm' }),
      settingsStore,
      discovery: {
        getSnapshot: async () => ({ windows }),
        invalidate() {},
      },
      platform: 'darwin',
      ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
      spawnFn: () => proc,
    });

    const rCalc = await mgr.reportActivity({ tool: 'click', pid: 20473, session: 'calc-3' });
    assert.equal(rCalc.autoPopped, true);
    assert.equal(mgr.getStatus().activeTarget.pid, 20473);
    assert.equal(mgr.getStatus().activeTarget.windowId, 86787);
    assert.equal(mgr.getStatus().activeTarget.appName, '计算器');
    assert.ok(sent[0].height > sent[0].width, 'Calculator portrait window should size PiP vertically');

    const rPassive = await mgr.reportActivity({
      tool: 'session_active',
      pid: 9178,
      windowId: 82356,
      app: 'Code',
      session: 'calc-3',
      source: 'passive',
    });
    assert.equal(rPassive.autoPopped, false);
    assert.equal(rPassive.reason, 'direct_activity_recent');
    assert.equal(mgr.getStatus().activeTarget.pid, 20473, 'passive poll must never clobber active Calculator target');

    mgr.destroy();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createPipManager falls back to Right Aux Pane on non-macOS or helper failure once per run, then popout on manual', async () => {
  const dir = makeTempDir();
  try {
    const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
    let auxCalls = 0;
    let auxSucceeds = true;
    let popoutCalls = 0;

    const mgr = createPipManager({
      getServerInfo: () => ({ origin: 'http://127.0.0.1:55555', port: 55555, adminToken: 'adm' }),
      settingsStore,
      platform: 'win32',
      openAuxPaneFallback: async () => {
        auxCalls += 1;
        return auxSucceeds ? { opened: true, via: 'plugins_submenu' } : { opened: false, reason: 'no_cdp' };
      },
      fallbackLauncher: () => {
        popoutCalls += 1;
        return { launched: true, mode: 'windows-default' };
      },
    });

    // 1. Auto activity on Windows automatically opens Right Aux Pane once for the task run
    const r1 = await mgr.reportActivity({ tool: 'click', pid: 42, windowId: 100, app: 'Notepad', session: 'win-run-1' });
    assert.equal(r1.autoPopped, true);
    assert.equal(r1.mode, 'aux-pane-fallback');
    assert.equal(auxCalls, 1);

    // 2. Second activity in the SAME run does NOT repeatedly force-reopen the Right Aux Pane
    const r2 = await mgr.reportActivity({ tool: 'type_text', pid: 42, windowId: 100, app: 'Notepad', session: 'win-run-1' });
    assert.equal(r2.autoPopped, false);
    assert.equal(r2.reason, 'aux_fallback_already_opened');
    assert.equal(auxCalls, 1);

    // 3. Brand-new session cleanly triggers Right Aux Pane fallback again
    const r3 = await mgr.reportActivity({ tool: 'launch_app', pid: 55, windowId: 200, app: 'Calc', session: 'win-run-2' });
    assert.equal(r3.autoPopped, true);
    assert.equal(r3.mode, 'aux-pane-fallback');
    assert.equal(auxCalls, 2);

    // 4. Manual trigger when CDP/Aux Pane is unavailable degrades gracefully to standalone browser popout
    auxSucceeds = false;
    const rManual = await mgr.show({ manual: true });
    assert.equal(rManual.shown, true);
    assert.equal(rManual.mode, 'windows-default');
    assert.equal(auxCalls, 3);
    assert.equal(popoutCalls, 1);

    mgr.destroy();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createPipManager isolates concurrent conversations, hides on chat switch, and never flickers while tools are in flight', async () => {
  const dir = makeTempDir();
  try {
    const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
    settingsStore.update({ pipAutoHideSec: 5 });

    const windows = [
      { pid: 20473, windowId: 86787, appName: '计算器', title: '计算器', bounds: { x: 371, y: 372, width: 230, height: 408 } },
      { pid: 1299, windowId: 59, appName: '备忘录', title: '备忘录', bounds: { x: 164, y: 230, width: 1000, height: 660 } },
    ];
    let currentConv = 'conv-A';
    const { proc, sent } = createFakePipChild();

    const mgr = createPipManager({
      getServerInfo: () => ({ origin: 'http://127.0.0.1:55555', port: 55555, adminToken: 'adm' }),
      settingsStore,
      discovery: { getSnapshot: async () => ({ windows }), invalidate() {} },
      getActiveConversationId: async () => currentConv,
      platform: 'darwin',
      ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
      spawnFn: () => proc,
    });

    // 1. Conv A starts a long-running in-flight run_steps on Calculator
    const aStart = await mgr.reportActivity({
      tool: 'run_steps',
      pid: 20473,
      windowId: 86787,
      app: '计算器',
      session: 'calc-A',
      phase: 'start',
    });
    assert.equal(aStart.autoPopped, true);
    assert.equal(aStart.conversationId, 'conv-A');
    assert.equal(mgr.getStatus().visible, true);
    assert.equal(mgr.getStatus().inflightCount, 1);
    assert.equal(mgr.getStatus().activeTarget.pid, 20473);
    assert.ok(sent[sent.length - 1].height > sent[sent.length - 1].width, 'Calculator PiP should be portrait');

    // 2. User switches to Conv B (no active run) -> Conv A PiP hides immediately without dismissing Conv A!
    currentConv = 'conv-B';
    const swB = await mgr.setActiveConversation('conv-B');
    assert.equal(swB.changed, true);
    assert.equal(mgr.getStatus().visible, false);
    assert.equal(mgr.getStatus().activeTarget, null);
    assert.equal(sent[sent.length - 1].cmd, 'hide');

    // 3. Conv A finishes its step & fires another click while user is STILL on Conv B -> must NOT pop over Conv B!
    const aFinish = await mgr.reportActivity({
      tool: 'run_steps',
      pid: 20473,
      windowId: 86787,
      app: '计算器',
      session: 'calc-A',
      phase: 'finish',
    });
    assert.equal(aFinish.autoPopped, false);
    assert.equal(aFinish.reason, 'background_conversation');
    assert.equal(mgr.getStatus().visible, false);

    // 4. Conv B starts its own concurrent task on Notes -> pops landscape PiP for Conv B only!
    const bStart = await mgr.reportActivity({
      tool: 'type_text',
      pid: 1299,
      windowId: 59,
      app: '备忘录',
      session: 'notes-B',
      phase: 'start',
    });
    assert.equal(bStart.autoPopped, true);
    assert.equal(bStart.conversationId, 'conv-B');
    assert.equal(mgr.getStatus().visible, true);
    assert.equal(mgr.getStatus().activeTarget.pid, 1299);
    assert.equal(mgr.getStatus().activeRuns.length, 2);
    assert.ok(sent[sent.length - 1].width > sent[sent.length - 1].height, 'Notes PiP should be landscape');

    // 5. Conv A calls end_session in the background -> must NOT interrupt Conv B's active PiP!
    await mgr.reportActivity({ tool: 'end_session', session: 'calc-A', phase: 'end', ended: true });
    assert.equal(mgr.getStatus().visible, true);
    assert.equal(mgr.getStatus().activeTarget.pid, 1299);
    assert.equal(mgr.getStatus().actionEnded, false);

    // 6. Switch back to Conv A -> sees Conv A's finished Calculator PiP in portrait dimensions;
    //    dismiss Conv A -> switch back to Conv B -> Conv B is still active and unaffected!
    currentConv = 'conv-A';
    await mgr.setActiveConversation('conv-A');
    assert.equal(mgr.getStatus().visible, true);
    assert.equal(mgr.getStatus().activeTarget.pid, 20473);
    assert.equal(mgr.getStatus().actionEnded, true);
    assert.ok(sent[sent.length - 1].height > sent[sent.length - 1].width, 'ended Calculator PiP retains portrait dims');

    mgr.hide({ userDismissed: true });
    assert.equal(mgr.getStatus().visible, false);

    currentConv = 'conv-B';
    await mgr.setActiveConversation('conv-B');
    assert.equal(mgr.getStatus().visible, true);
    assert.equal(mgr.getStatus().activeTarget.pid, 1299);

    mgr.destroy();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP proxy injects/strips conversation_id cleanly and prevents background chat from hijacking foreground chat PiP', async () => {
  const clientIn = new PassThrough();
  const clientOut = new PassThrough();
  const upIn = new PassThrough();
  const upOut = new PassThrough();
  const fakeChild = new EventEmitter();
  fakeChild.stdin = upIn;
  fakeChild.stdout = upOut;
  fakeChild.stderr = new PassThrough();
  fakeChild.kill = () => true;

  const activities = [];
  const upstreamArgs = [];
  const proxy = createMcpFilterProxy({
    profile: 'desktop',
    binaryPath: '/fake/cua-driver',
    spawnFn: () => fakeChild,
    inStream: clientIn,
    outStream: clientOut,
    errStream: new PassThrough(),
    onToolActivity: (ev) => activities.push(ev),
  });

  const clientReplies = new Map();
  let cBuf = '';
  clientOut.on('data', (chunk) => {
    cBuf += chunk.toString('utf8');
    let i;
    while ((i = cBuf.indexOf('\n')) !== -1) {
      const l = cBuf.slice(0, i).trim();
      cBuf = cBuf.slice(i + 1);
      if (!l) continue;
      const m = JSON.parse(l);
      if (m.id !== undefined) clientReplies.set(m.id, m);
    }
  });

  upIn.on('data', (chunk) => {
    for (const line of chunk.toString('utf8').split('\n')) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.method === 'initialize') {
        upOut.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: {}, instructions: '' } })}\n`);
      } else if (msg.method === 'tools/list') {
        upOut.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              tools: [
                { name: 'launch_app', inputSchema: { type: 'object', additionalProperties: false, properties: { name: { type: 'string' }, session: { type: 'string' } } } },
                { name: 'get_window_state', inputSchema: { type: 'object', additionalProperties: false, properties: { pid: { type: 'integer' }, window_id: { type: 'integer' } } } },
                { name: 'click', inputSchema: { type: 'object', additionalProperties: false, properties: { element_token: { type: 'string' } } } },
                { name: 'list_apps', inputSchema: { type: 'object', additionalProperties: false, properties: {} } },
                { name: 'end_session', inputSchema: { type: 'object', additionalProperties: false, properties: { session: { type: 'string' } } } },
              ],
            },
          })}\n`,
        );
      } else if (msg.method === 'tools/call') {
        upstreamArgs.push({ name: msg.params.name, args: msg.params.arguments });
        assert.equal('conversation_id' in (msg.params.arguments || {}), false, 'conversation_id MUST be stripped before upstream cua-driver');
        if (msg.params.name === 'get_window_state') {
          upOut.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: '{}' }], structuredContent: { pid: 1294, window_id: 80577, app_name: 'Google Chrome', snapshot_id: 's0000beef' } } })}\n`);
        } else {
          upOut.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: '{}' }], structuredContent: { pid: 1294, window_id: 80577, app_name: 'Google Chrome' } } })}\n`);
        }
      }
    }
  });

  clientIn.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
  clientIn.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })}\n`);
  await new Promise((r) => setTimeout(r, 40));

  const toolsList = clientReplies.get(2)?.result?.tools || [];
  assert.ok(toolsList.find((t) => t.name === 'launch_app')?.inputSchema?.properties?.conversation_id);
  assert.ok(toolsList.find((t) => t.name === 'end_session')?.inputSchema?.properties?.conversation_id);
  assert.equal(toolsList.find((t) => t.name === 'list_apps')?.inputSchema?.properties?.conversation_id, undefined);

  // Background video conversation sends launch_app + get_window_state with conversation_id, then click by element_token ONLY
  clientIn.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'launch_app', arguments: { name: 'Google Chrome', session: 'vid-1', conversation_id: 'conv-video-B' } } })}\n`);
  clientIn.write(`${JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_window_state', arguments: { pid: 1294, window_id: 80577, session: 'vid-1' } } })}\n`);
  await new Promise((r) => setTimeout(r, 40));
  clientIn.write(`${JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'click', arguments: { element_token: 's0000beef:9' } } })}\n`);
  clientIn.write(`${JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'end_session', arguments: { session: 'vid-1' } } })}\n`);
  await new Promise((r) => setTimeout(r, 40));

  const clickEv = activities.find((a) => a.tool === 'click' && a.phase === 'start');
  assert.equal(clickEv?.conversationId, 'conv-video-B', 'element_token click must inherit conversationId from snapshot cache');
  const endEv = activities.find((a) => a.tool === 'end_session');
  assert.equal(endEv?.conversationId, 'conv-video-B', 'end_session must inherit conversationId from session cache');
  proxy.close();

  // Verify user's exact cross-talk scenario: user is viewing conv-calc-A while conv-video-B launches Chrome!
  const dir = makeTempDir();
  try {
    const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
    const windows = [
      { pid: 1294, windowId: 80577, appName: 'Google Chrome', title: 'YouTube', bounds: { x: 0, y: 0, width: 1280, height: 800 } },
    ];
    const { proc } = createFakePipChild();
    const mgr = createPipManager({
      getServerInfo: () => ({ origin: 'http://127.0.0.1:55555', port: 55555, adminToken: 'adm' }),
      settingsStore,
      discovery: { getSnapshot: async () => ({ windows }), invalidate() {} },
      getActiveConversationId: async () => 'conv-calc-A',
      platform: 'darwin',
      ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
      spawnFn: () => proc,
    });
    await mgr.setActiveConversation('conv-calc-A');

    // Background conv-video-B launches Chrome with explicit conversationId -> MUST NOT pop in conv-calc-A!
    const bgRes = await mgr.reportActivity({
      tool: 'launch_app',
      pid: 1294,
      windowId: 80577,
      app: 'Google Chrome',
      session: 'vid-1',
      conversationId: 'conv-video-B',
      phase: 'start',
    });
    assert.equal(bgRes.autoPopped, false);
    assert.equal(bgRes.reason, 'background_conversation');
    assert.equal(bgRes.conversationId, 'conv-video-B');
    assert.equal(mgr.getStatus().visible, false);

    // Switch to conv-video-B -> Chrome PiP immediately appears!
    await mgr.setActiveConversation('conv-video-B');
    assert.equal(mgr.getStatus().visible, true);
    assert.equal(mgr.getStatus().activeTarget.windowId, 80577);

    mgr.destroy();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('plugin version stays in strict lockstep across package.json, plugin.json, and runtime constants', () => {
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
  const manifest = JSON.parse(readFileSync(join(REPO_ROOT, 'plugin.json'), 'utf8'));
  const ver = pkg.version;
  assert.match(ver, /^\d+\.\d+\.\d+$/);
  assert.equal(manifest.version, ver, 'plugin.json version must match package.json');
  assert.equal(PLUGIN_VERSION, ver, 'PLUGIN_VERSION constant must match package.json');

  const constantsSrc = readFileSync(join(REPO_ROOT, 'src/shared/constants.mjs'), 'utf8');
  assert.ok(constantsSrc.includes(`return '${ver}';`), 'constants.mjs fallback version must match package.json');
  const clientScriptSrc = readFileSync(join(REPO_ROOT, 'src/cdp/client-script.mjs'), 'utf8');
  assert.ok(clientScriptSrc.includes(`'${ver}'`), 'client-script.mjs default version must match package.json');
  const settingsHtml = readFileSync(join(REPO_ROOT, 'src/sidecar/ui/settings.html'), 'utf8');
  assert.ok(settingsHtml.includes(`>v${ver}<`), 'settings.html version pills must match package.json');
  const settingsJs = readFileSync(join(REPO_ROOT, 'src/sidecar/ui/settings.js'), 'utf8');
  assert.ok(settingsJs.includes(`'${ver}'`), 'settings.js fallback version must match package.json');
});

function writeTranscriptLines(brainDir, convId, lines, mtimeDate = new Date()) {
  const logDir = join(brainDir, convId, '.system_generated', 'logs');
  mkdirSync(logDir, { recursive: true });
  const filePath = join(logDir, 'transcript.jsonl');
  writeFileSync(filePath, `${lines.join('\n')}\n`, 'utf8');
  utimesSync(filePath, mtimeDate, mtimeDate);
  return filePath;
}

test('resolveCallerConversationFromTranscripts deterministically attributes callers even from large files and prose noise', () => {
  const dir = makeTempDir();
  try {
    const brainDir = join(dir, 'brain');
    const now = Date.now();
    const convCalc = '7d66ab18-da0d-45f8-a7a4-7561191bea65';
    const convVideo = 'b98f560e-72ad-4040-93d0-1fc5a41fe9ef';

    // Pad convCalc with >64KB of older unrelated lines to prove tail-only reading works accurately.
    const padLines = Array.from({ length: 120 }, (_, i) =>
      JSON.stringify({
        step_index: i + 1,
        type: 'GENERIC',
        created_at: new Date(now - 60_000).toISOString(),
        content: 'x'.repeat(600),
      }),
    );
    writeTranscriptLines(
      brainDir,
      convCalc,
      [
        ...padLines,
        JSON.stringify({
          step_index: 165,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(now - 4_000).toISOString(),
          tool_calls: [
            {
              name: 'call_mcp_tool',
              args: {
                ServerName: '"agy-computer-use_desktop"',
                ToolName: '"launch_app"',
                Arguments: JSON.stringify({ bundle_id: 'com.apple.calculator', session: 'calc-8' }),
              },
            },
          ],
        }),
        JSON.stringify({
          step_index: 168,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(now - 2_000).toISOString(),
          tool_calls: [
            {
              name: 'call_mcp_tool',
              args: {
                ServerName: '"agy-computer-use_desktop"',
                ToolName: '"get_window_state"',
                Arguments: JSON.stringify({ pid: 86188, window_id: 87453, session: 'calc-8' }),
              },
            },
          ],
        }),
      ],
      new Date(now - 2_000),
    );

    // convVideo is NEWER AND explicitly mentions "agy-computer-use_desktop" and "calc-8" in prose content!
    writeTranscriptLines(
      brainDir,
      convVideo,
      [
        JSON.stringify({
          step_index: 1430,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(now - 1_000).toISOString(),
          content: 'Debugging agy-computer-use_desktop session calc-8 while playing Chrome video.',
          tool_calls: [
            {
              name: 'call_mcp_tool',
              args: {
                ServerName: '"agy-computer-use_desktop"',
                ToolName: '"click"',
                Arguments: JSON.stringify({
                  pid: 1294,
                  window_id: 80577,
                  session: 'chrome-video-2m',
                  conversation_id: convVideo,
                }),
              },
            },
          ],
        }),
      ],
      new Date(now - 500),
    );

    // 1. Exact session match beats newer transcript with prose noise
    assert.equal(
      resolveCallerConversationFromTranscripts({
        tool: 'launch_app',
        app: 'com.apple.calculator',
        session: 'calc-8',
        brainDir,
        now,
      }),
      convCalc,
    );

    // 2. Follow-up tool not yet flushed still attributes via same-session history in transcript
    assert.equal(
      resolveCallerConversationFromTranscripts({
        tool: 'verify_state',
        pid: 86188,
        windowId: 87453,
        session: 'calc-8',
        brainDir,
        now,
      }),
      convCalc,
    );

    // 3. Localized app match without session still resolves com.apple.calculator -> convCalc
    assert.equal(
      resolveCallerConversationFromTranscripts({
        tool: 'launch_app',
        app: '计算器',
        brainDir,
        now,
      }),
      convCalc,
    );

    // 4. Chrome video click resolves to convVideo
    assert.equal(
      resolveCallerConversationFromTranscripts({
        tool: 'click',
        pid: 1294,
        windowId: 80577,
        session: 'chrome-video-2m',
        brainDir,
        now,
      }),
      convVideo,
    );

    // 5. Tool-only tie across two conversations with zero identifiers fails closed ('')
    writeTranscriptLines(
      brainDir,
      convCalc,
      [
        JSON.stringify({
          step_index: 200,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(now - 500).toISOString(),
          tool_calls: [
            {
              name: 'call_mcp_tool',
              args: { ServerName: '"agy-computer-use_desktop"', ToolName: '"get_desktop_state"', Arguments: '{}' },
            },
          ],
        }),
      ],
      new Date(now - 500),
    );
    writeTranscriptLines(
      brainDir,
      convVideo,
      [
        JSON.stringify({
          step_index: 1500,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(now - 400).toISOString(),
          tool_calls: [
            {
              name: 'call_mcp_tool',
              args: { ServerName: '"agy-computer-use_desktop"', ToolName: '"get_desktop_state"', Arguments: '{}' },
            },
          ],
        }),
      ],
      new Date(now - 400),
    );
    assert.equal(
      resolveCallerConversationFromTranscripts({ tool: 'get_desktop_state', brainDir, now }),
      '',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createPipManager eliminates Calculator<->Video ping-pong even when old chat omits conversation_id, and handles late transcript flush + tab switch race', async () => {
  const dir = makeTempDir();
  try {
    const brainDir = join(dir, 'brain');
    const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
    const convCalc = '7d66ab18-da0d-45f8-a7a4-7561191bea65';
    const convVideo = 'b98f560e-72ad-4040-93d0-1fc5a41fe9ef';
    const windows = [
      { pid: 86188, windowId: 87453, appName: '计算器', title: '计算器', bounds: { x: 100, y: 100, width: 230, height: 320 } },
      { pid: 1294, windowId: 80577, appName: 'Google Chrome', title: 'YouTube', bounds: { x: 0, y: 0, width: 1280, height: 800 } },
    ];
    let activeConv = convVideo; // User already switched to Video chat!
    let anchorDelayMs = 0;

    writeTranscriptLines(brainDir, convCalc, [
      JSON.stringify({
        step_index: 165,
        type: 'PLANNER_RESPONSE',
        created_at: new Date().toISOString(),
        tool_calls: [
          {
            name: 'call_mcp_tool',
            args: {
              ServerName: '"agy-computer-use_desktop"',
              ToolName: '"launch_app"',
              Arguments: JSON.stringify({ bundle_id: 'com.apple.calculator', session: 'calc-8' }),
            },
          },
        ],
      }),
    ]);

    const { proc, sent } = createFakePipChild();
    const mgr = createPipManager({
      getServerInfo: () => ({ origin: 'http://127.0.0.1:55555', port: 55555, adminToken: 'adm' }),
      settingsStore,
      discovery: { getSnapshot: async () => ({ windows }), invalidate() {} },
      getActiveConversationId: async () => activeConv,
      resolveCallerConversation: (q) => resolveCallerConversationFromTranscripts({ ...q, brainDir }),
      transcriptRetryDelayMs: 0,
      anchorCacheTtlMs: 0,
      getAnchorBounds: async () => {
        if (anchorDelayMs > 0) await new Promise((r) => setTimeout(r, anchorDelayMs));
        return { x: 257, y: 73, width: 1471, height: 963 };
      },
      platform: 'darwin',
      ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
      spawnFn: () => proc,
    });
    await mgr.setActiveConversation(convVideo);

    // 1. Old Calc chat sends launch_app WITHOUT conversation_id while user is already in convVideo!
    const calcStart = await mgr.reportActivity({
      tool: 'launch_app',
      app: 'com.apple.calculator',
      session: 'calc-8',
      phase: 'start',
    });
    assert.equal(calcStart.autoPopped, false, 'Calc from background chat must NEVER pop in Video chat');
    assert.equal(calcStart.reason, 'background_conversation');
    assert.equal(calcStart.conversationId, convCalc);
    assert.equal(calcStart.boundBy, 'transcript');
    assert.equal(mgr.getStatus().visible, false);

    // 2. Video chat launches Chrome -> pops Chrome PiP cleanly in convVideo
    const vidStart = await mgr.reportActivity({
      tool: 'launch_app',
      pid: 1294,
      windowId: 80577,
      app: 'Google Chrome',
      session: 'chrome-video-2m',
      conversationId: convVideo,
      phase: 'start',
    });
    assert.equal(vidStart.autoPopped, true);
    assert.equal(mgr.getStatus().activeTarget.pid, 1294);

    // 3. Old Calc chat sends run_steps WITHOUT conversation_id -> must NOT hijack Video PiP!
    const calcStep = await mgr.reportActivity({
      tool: 'run_steps',
      pid: 86188,
      windowId: 87453,
      app: '计算器',
      session: 'calc-8',
      phase: 'start',
    });
    assert.equal(calcStep.autoPopped, false);
    assert.equal(calcStep.reason, 'background_conversation');
    assert.equal(mgr.getStatus().activeTarget.pid, 1294, 'Video chat PiP must remain strictly on Chrome');

    // 4. Switch to Conv 1 (Calc) -> Calculator PiP immediately appears in portrait dimensions!
    activeConv = convCalc;
    await mgr.setActiveConversation(convCalc);
    assert.equal(mgr.getStatus().visible, true);
    assert.equal(mgr.getStatus().activeTarget.pid, 86188);
    assert.ok(sent[sent.length - 1].height > sent[sent.length - 1].width);

    // 5. Switch back to Conv 2 (Video) -> Chrome Video PiP immediately reappears in landscape dimensions!
    activeConv = convVideo;
    await mgr.setActiveConversation(convVideo);
    assert.equal(mgr.getStatus().visible, true);
    assert.equal(mgr.getStatus().activeTarget.pid, 1294);
    assert.ok(sent[sent.length - 1].width > sent[sent.length - 1].height);

    // 6. Late-flush recovery: a brand-new session `calc-late` starts BEFORE transcript flushes (falls back to heuristic),
    //    then transcript flushes before `finish` -> immediately re-attributes to convCalc and restores convVideo!
    await mgr.reportActivity({
      tool: 'launch_app',
      pid: 86188,
      windowId: 87453,
      app: '计算器',
      session: 'calc-late',
      phase: 'start',
    });
    writeTranscriptLines(brainDir, convCalc, [
      JSON.stringify({
        step_index: 210,
        type: 'PLANNER_RESPONSE',
        created_at: new Date().toISOString(),
        tool_calls: [
          {
            name: 'call_mcp_tool',
            args: {
              ServerName: '"agy-computer-use_desktop"',
              ToolName: '"launch_app"',
              Arguments: JSON.stringify({ bundle_id: 'com.apple.calculator', session: 'calc-late' }),
            },
          },
        ],
      }),
    ]);
    const lateFinish = await mgr.reportActivity({
      tool: 'launch_app',
      pid: 86188,
      windowId: 87453,
      app: '计算器',
      session: 'calc-late',
      phase: 'finish',
    });
    assert.equal(lateFinish.conversationId, convCalc);
    assert.equal(lateFinish.boundBy, 'transcript');
    assert.equal(lateFinish.reason, 'background_conversation');
    assert.equal(mgr.getStatus().activeTarget.pid, 1294, 'After re-attribution, Video chat restores Chrome PiP');

    // 7. Stale displayRun epoch guard: slow anchor probe while user switches chats mid-await must NOT pop over new chat!
    activeConv = convCalc;
    await mgr.setActiveConversation(convCalc);
    anchorDelayMs = 60;
    const sentBeforeRace = sent.length;
    const slowCalcPop = mgr.reportActivity({
      tool: 'click',
      pid: 86188,
      windowId: 87453,
      app: '计算器',
      session: 'calc-8-race',
      conversationId: convCalc,
      phase: 'start',
    });
    // Switch away to an empty conversation BEFORE the 60ms anchor probe finishes!
    await new Promise((r) => setTimeout(r, 15));
    activeConv = 'conv-empty-C';
    await mgr.setActiveConversation('conv-empty-C');
    const slowRes = await slowCalcPop;
    assert.equal(slowRes.autoPopped, false);
    assert.equal(slowRes.reason, 'superseded');
    assert.equal(mgr.getStatus().visible, false);
    const cmdsAfterRace = sent.slice(sentBeforeRace).map((m) => m.cmd);
    assert.equal(cmdsAfterRace[cmdsAfterRace.length - 1], 'hide', 'Stale displayRun must never emit show after hide');

    // 8. Freshness check inside reportActivity must immediately reconcile & hide old chat PiP when user switched chats
    //    before the 650ms poller fires (so a later setActiveConversation with the same ID doesn't leave old PiP stuck).
    anchorDelayMs = 0;
    activeConv = convCalc;
    await mgr.setActiveConversation(convCalc);
    assert.equal(mgr.getStatus().visible, true);
    // Wait >250ms freshness window, then switch user's real tab to conv-empty-D WITHOUT calling setActiveConversation yet!
    await new Promise((r) => setTimeout(r, 270));
    activeConv = 'conv-empty-D';
    const afterSilentSwitch = await mgr.reportActivity({
      tool: 'click',
      pid: 86188,
      windowId: 87453,
      app: '计算器',
      session: 'calc-8',
      phase: 'finish',
    });
    assert.equal(afterSilentSwitch.reason, 'background_conversation');
    assert.equal(mgr.getStatus().visible, false, 'Old chat PiP must be hidden immediately when live conv check detects switch');

    mgr.destroy();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createPipManager records bounded activity timeline, pairs durations, supports pin toggle, and exposes /api/activity & /api/pip/pin', async () => {
  const dir = makeTempDir();
  let srv;
  try {
    const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
    const { proc, sent } = createFakePipChild();
    const mgr = createPipManager({
      getServerInfo: () => ({ origin: srv?.origin || 'http://127.0.0.1:55555', port: srv?.port || 55555, adminToken: 'adm-act' }),
      settingsStore,
      discovery: {
        getSnapshot: async () => ({
          windows: [{ pid: 77, windowId: 707, appName: 'Calculator', title: 'Calculator', bounds: { x: 0, y: 0, width: 240, height: 420 } }],
        }),
        invalidate() {},
      },
      platform: 'darwin',
      ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
      spawnFn: () => proc,
    });

    await mgr.reportActivity({
      tool: 'launch_app',
      pid: 77,
      windowId: 707,
      app: 'Calculator',
      session: 's-calc',
      conversationId: 'conv-1',
      phase: 'start',
    });
    await new Promise((r) => setTimeout(r, 15));
    await mgr.reportActivity({
      tool: 'launch_app',
      pid: 77,
      windowId: 707,
      app: 'Calculator',
      session: 's-calc',
      conversationId: 'conv-1',
      phase: 'finish',
    });

    const log1 = mgr.getActivityLog({ conversationId: 'conv-1' });
    assert.equal(log1.length, 1, 'start+finish for same tool/session should merge cleanly into one timeline item');
    assert.equal(log1[0].phase, 'finish');
    assert.ok(typeof log1[0].durationMs === 'number' && log1[0].durationMs >= 10);
    assert.equal(mgr.getActivityLog({ conversationId: 'conv-other' }).length, 0);

    // Pin toggle forwards { cmd: 'pin', pinned } to Swift helper and reflects in status
    mgr.setPinned(true);
    assert.equal(mgr.getStatus().pinned, true);
    assert.ok(sent.some((m) => m.cmd === 'pin' && m.pinned === true));
    mgr.setPinned(false);
    assert.equal(mgr.getStatus().pinned, false);

    // Verify HTTP /api/activity, /api/activity/clear, and /api/pip/pin
    srv = await createLivePaneServer({
      port: 0,
      adminToken: 'adm-act',
      viewerToken: 'view-act',
      settingsStore,
      pipManager: mgr,
      enablePassivePipObserver: false,
      enableConversationWatcher: false,
      disableHostPreload: true,
      bridge: {
        getStatus: () => ({ binaryFound: true, binaryPath: '/fake/cua-driver' }),
        callTool: async () => ({ structuredContent: {} }),
        destroy() {},
      },
    });

    const actRes = await fetch(`${srv.origin}/api/activity?conversationId=conv-1`, {
      headers: { 'X-Sidecar-Token': 'adm-act' },
    }).then((r) => r.json());
    assert.equal(actRes.ok, true);
    assert.equal(actRes.items.length, 1);
    assert.equal(actRes.items[0].tool, 'launch_app');

    const pinRes = await fetch(`${srv.origin}/api/pip/pin`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-act', 'Content-Type': 'application/json' },
      body: JSON.stringify({ pinned: true }),
    }).then((r) => r.json());
    assert.equal(pinRes.ok, true);
    assert.equal(pinRes.pinned, true);
    assert.equal(pinRes.pip.pinned, true);

    const clrRes = await fetch(`${srv.origin}/api/activity/clear`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-act', 'Content-Type': 'application/json' },
      body: '{}',
    }).then((r) => r.json());
    assert.equal(clrRes.ok, true);
    assert.equal(mgr.getActivityLog().length, 0);
  } finally {
    if (srv) await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('macos-pip.swift guards resize mutations behind throttle gate and resets pause only on hidePanel/re-show', () => {
  const swiftSrc = readFileSync(join(REPO_ROOT, 'src/pip/macos-pip.swift'), 'utf8');

  // 1. Resize throttle must NOT mutate sourceWindowSize / sourceScaleFactor before the >= 0.35 gate
  const resizeStart = swiftSrc.indexOf('// Live target window resize');
  const autoFpsStart = swiftSrc.indexOf('if self.autoFpsMode && uptime - self.lastLowPowerCheckAt');
  assert.ok(resizeStart > 0 && autoFpsStart > resizeStart, 'Expected resize tracking block in macos-pip.swift');
  const resizeBlock = swiftSrc.slice(resizeStart, autoFpsStart);
  const gateIdx = resizeBlock.indexOf('if needsReconfig && uptime - self.lastResizeReconfigAt >= 0.35');
  assert.ok(gateIdx > 0, 'Expected 0.35s resize throttle gate');
  const beforeGate = resizeBlock.slice(0, gateIdx);
  const afterGate = resizeBlock.slice(gateIdx);
  assert.equal(
    beforeGate.includes('self.sourceWindowSize ='),
    false,
    'sourceWindowSize must NOT be mutated before the 0.35s throttle gate',
  );
  assert.equal(
    beforeGate.includes('self.sourceScaleFactor ='),
    false,
    'sourceScaleFactor must NOT be mutated before the 0.35s throttle gate',
  );
  assert.ok(afterGate.includes('self.sourceWindowSize ='), 'sourceWindowSize must update inside the throttle gate');
  assert.ok(afterGate.includes('self.sourceScaleFactor ='), 'sourceScaleFactor must update inside the throttle gate');
  assert.ok(afterGate.includes('pendingResizeWork'), 'throttled resize should schedule trailing reconfigure');
  assert.ok(
    beforeGate.includes('self.pendingSourceSize =') && beforeGate.includes('self.pendingSourceScale ='),
    'pending size & scale must be tracked independently so absent attachments do not clobber pending resizes',
  );
  assert.ok(
    afterGate.includes('if self.pendingResizeWork == nil'),
    'throttled frames should reuse a single trailing DispatchWorkItem per throttle window',
  );

  // 1b. Paused GPU stream must allow a single first-frame hydration after Cmd+Tab restart without blank screen
  assert.ok(
    swiftSrc.includes('!(snap.paused && snap.deliveredFirstFrame)'),
    'outputQueue guard must permit first-frame hydration when paused && !deliveredFirstFrame',
  );
  assert.ok(
    swiftSrc.includes('if liveSnap.paused && liveSnap.deliveredFirstFrame { return }'),
    'main-queue commit must drop extra frames once first hydration frame is delivered while paused',
  );

  // 1c. case "show" must recover from interrupted 140ms hide fade-out (alphaValue & expanded reset)
  const showStart = swiftSrc.indexOf('case "show":');
  const configStart = swiftSrc.indexOf('case "config":', showStart);
  assert.ok(showStart > 0 && configStart > showStart);
  const showBlock = swiftSrc.slice(showStart, configStart);
  assert.ok(
    showBlock.includes('expanded = false') && showBlock.includes('applyVideoTransform(zoom: 1, panX: 0, panY: 0)'),
    'case "show" from hidden state must reset expanded & transform even if hide fade-out had not finished',
  );
  assert.ok(
    showBlock.includes('if !wasLogicallyVisible || abs(panel.alphaValue - targetAlpha) > 0.02') &&
      showBlock.includes('let targetAlpha = desiredPanelAlpha()'),
    'case "show" must restore desiredPanelAlpha() even when panel.isVisible is still true during hide fade-out',
  );

  // 1d. webView(_:didFinish:) must sync hidden and paused state
  const didFinishStart = swiftSrc.indexOf('func webView(_ webView: WKWebView, didFinish');
  const notifyJsStart = swiftSrc.indexOf('private func notifyJs(', didFinishStart);
  assert.ok(didFinishStart > 0 && notifyJsStart > didFinishStart);
  const didFinishBlock = swiftSrc.slice(didFinishStart, notifyJsStart);
  assert.ok(didFinishBlock.includes('hidden:') && didFinishBlock.includes('paused:'));

  // 2. hidePanel must reset native pause and pass paused: false in BOTH invisible & animated branches
  const hideStart = swiftSrc.indexOf('private func hidePanel(userInitiated: Bool)');
  const hideEnd = swiftSrc.indexOf('func userContentController(', hideStart);
  assert.ok(hideStart > 0 && hideEnd > hideStart);
  const hideBlock = swiftSrc.slice(hideStart, hideEnd);
  assert.ok(hideBlock.includes('setNativePaused(false)'), 'hidePanel must call setNativePaused(false)');
  const pausedSyncMatches = hideBlock.match(/paused:\s*false/g) || [];
  assert.ok(
    pausedSyncMatches.length >= 2,
    `hidePanel must pass paused: false in both invisible and animated completion paths (found ${pausedSyncMatches.length})`,
  );

  // 3. syncHostActivationVisibility must NOT reset pause during brief host app switches
  const hostVisStart = swiftSrc.indexOf('private func syncHostActivationVisibility()');
  const hostVisEnd = swiftSrc.indexOf('func applicationDidFinishLaunching(', hostVisStart);
  assert.ok(hostVisStart > 0 && hostVisEnd > hostVisStart);
  const hostVisBlock = swiftSrc.slice(hostVisStart, hostVisEnd);
  assert.equal(
    hostVisBlock.includes('setNativePaused(false)'),
    false,
    'syncHostActivationVisibility must not reset native pause on brief app-switch',
  );
  assert.equal(
    hostVisBlock.includes('paused: false'),
    false,
    'syncHostActivationVisibility must not clear JS paused state on brief app-switch',
  );
  assert.ok(
    hostVisBlock.includes('abs(panel.alphaValue - targetAlpha) > 0.02') &&
      hostVisBlock.includes('let targetAlpha = desiredPanelAlpha()'),
    'syncHostActivationVisibility must restore desiredPanelAlpha() if panel was mid-fade',
  );

  // 4. Background cursor updates for non-activating .accessory NSPanel (SetsCursorInBackground + cursorUpdate + grip hit-test)
  assert.ok(
    swiftSrc.includes('SetsCursorInBackground') && swiftSrc.includes('dlsym('),
    'macos-pip.swift must enable SetsCursorInBackground dynamically via dlsym so WindowServer honors cursors while NSApp.isActive == false',
  );
  assert.ok(
    swiftSrc.includes('.cursorUpdate') && swiftSrc.includes('override func cursorUpdate(with event: NSEvent)'),
    'PipHoverContainerView must subscribe to .cursorUpdate tracking events',
  );
  assert.ok(
    swiftSrc.includes('enableBackgroundCursorUpdates()'),
    'applicationDidFinishLaunching must invoke enableBackgroundCursorUpdates()',
  );
  assert.ok(
    swiftSrc.includes('isPointInResizeGrip(') && swiftSrc.includes('resetCursorIfOwned()'),
    'PipController must hit-test bottom-right resize grip natively and reset owned cursors on hide',
  );
  assert.ok(
    swiftSrc.includes('case "setHitRegions":') && swiftSrc.includes('pointerHitRects') && swiftSrc.includes('resolveCursorKind('),
    'PipController must support native AppKit hit-region cursor resolution for top-right controls without relying on background WKWebView pointermove',
  );
  assert.ok(
    swiftSrc.includes('__agyPipPointerMove') && swiftSrc.includes('pushPointerMoveToJs('),
    'PipController must drive native pointer coordinates to __agyPipPointerMove so hover states and tooltips work in non-activating WKWebView',
  );
  assert.ok(
    swiftSrc.includes('hoverExitWatchdog') && swiftSrc.includes('handlePointerExitedPanel()'),
    'PipController must run a hover-only mouseLocation watchdog to recover from dropped NSTrackingArea.mouseExited events',
  );
  assert.ok(
    swiftSrc.includes('case "cursor":') &&
      swiftSrc.includes('window.__agyPipCursor') &&
      swiftSrc.includes('virtualCursorEnabled'),
    'PipController must forward cmd:cursor events to __agyPipCursor and sync virtualCursorEnabled state',
  );
  // 5. Exact proportional contain-fit sizing invariants (zero black pillarboxes on narrow portrait windows like Calculator)
  assert.ok(
    swiftSrc.includes('panel.minSize = NSSize(width: 96, height: 96)') &&
      swiftSrc.includes('w >= 96, h >= 96'),
    'macos-pip.swift must allow narrow portrait PiP widths down to 96px without inflating to 180px black bars',
  );
  assert.ok(
    swiftSrc.includes('private func containSize(aspect:') &&
      swiftSrc.includes('targetAspect') &&
      swiftSrc.includes('onSourceSizeChange'),
    'macos-pip.swift must lock aspect ratio via containSize in compact, expanded, live-resize, and corner-drag modes',
  );
  // 6. Native CuaDriver cursor compositing via SCContentFilter(display:including:) + live window bounds tracking
  assert.ok(
    swiftSrc.includes('SCContentFilter(display: display, including: [win] + cuaOverlays)') &&
      swiftSrc.includes('findCuaOverlayWindows(') &&
      swiftSrc.includes('computeDisplayLocalSourceRect(') &&
      swiftSrc.includes('queryCurrentWindowBounds(') &&
      swiftSrc.includes('nativeCursorComposited'),
    'macos-pip.swift must composite native CuaDriver overlay windows when virtualCursorEnabled and suppress duplicate DOM cursor',
  );
  // 7. Shadow suppression & off-Space safety (prevents macOS Liquid Glass ~16pt shadow-cutout perimeter flash
  //    and unretained temporary CGColor crashes in SCStreamConfiguration)
  assert.ok(
    swiftSrc.includes('cfg.ignoreShadowsSingleWindow = true') &&
      swiftSrc.includes('cfg.ignoreShadowsDisplay = true') &&
      swiftSrc.includes('if #available(macOS 14.0, *), includeVirtualCursor, win.isOnScreen') &&
      !swiftSrc.includes('cfg.backgroundColor'),
    'macos-pip.swift must disable single-window & display shadows on SCStreamConfiguration and gate display compositing on macOS 14+ & win.isOnScreen',
  );
  // 8. Narrow-window cursor priority, programmaticMoveDepth counter, setExpanded anchor preservation, and magnetic corner snap
  const resolveStart = swiftSrc.indexOf('private func resolveCursorKind(');
  const resolveEnd = swiftSrc.indexOf('private func commitCursor(', resolveStart);
  assert.ok(resolveStart > 0 && resolveEnd > resolveStart);
  const resolveBlock = swiftSrc.slice(resolveStart, resolveEnd);
  const ptrIdx = resolveBlock.indexOf('pointerHitRects.contains');
  const rszIdx = resolveBlock.indexOf('resizeHitRects.contains');
  const gripIdx = resolveBlock.indexOf('isPointInResizeGrip(pt)');
  assert.ok(
    ptrIdx > 0 && rszIdx > ptrIdx && gripIdx > rszIdx,
    'resolveCursorKind must prioritize pointerHitRects over resizeHitRects and fallback isPointInResizeGrip so narrow #pip-close never gets nwse-resize',
  );
  assert.ok(
    swiftSrc.includes('private var programmaticMoveDepth: Int = 0') &&
      swiftSrc.includes('private func animatePanelFrame(') &&
      swiftSrc.includes('private func withProgrammaticMove('),
    'macos-pip.swift must guard overlapping animations with programmaticMoveDepth counter',
  );
  const setExpStart = swiftSrc.indexOf('private func setExpanded(');
  const setExpEnd = swiftSrc.indexOf('private func hidePanel(', setExpStart);
  assert.ok(setExpStart > 0 && setExpEnd > setExpStart);
  const setExpBlock = swiftSrc.slice(setExpStart, setExpEnd);
  assert.ok(
    setExpBlock.includes('if userHasDragged, let orig = savedCompactOrigin') &&
      !setExpBlock.includes('if !userHasDragged {\n                savedCompactOrigin'),
    'setExpanded must only restore savedCompactOrigin when userHasDragged is true so snapped/anchored corners are preserved',
  );
  const dragEndStart = swiftSrc.indexOf('case "dragEnd":');
  const resizeStartIdx = swiftSrc.indexOf('case "resizeStart":', dragEndStart);
  assert.ok(dragEndStart > 0 && resizeStartIdx > dragEndStart);
  const dragEndBlock = swiftSrc.slice(dragEndStart, resizeStartIdx);
  assert.ok(
    dragEndBlock.includes('computeMagneticCornerSnap(for:') &&
      dragEndBlock.includes('lastCorner = snap.corner') &&
      dragEndBlock.includes('userHasDragged = false') &&
      dragEndBlock.includes('savedCompactOrigin = nil') &&
      swiftSrc.includes('lastConfiguredCorner'),
    'dragEnd must magnetically snap near corners, update lastCorner, clear userHasDragged, and keep lastConfiguredCorner separate so subsequent show commands do not yank the snapped corner back',
  );
  // 9. Codex-style content-area rubber-band drag & spring bounce-back (skipped only when cross-app pinned)
  assert.ok(
    swiftSrc.includes('private func activeContentBounceBounds(for size: NSSize) -> NSRect?') &&
      swiftSrc.includes('guard !pinnedOverride, let anchor = lastAnchorRect else { return nil }') &&
      swiftSrc.includes('private func applyContentRubberBand(') &&
      swiftSrc.includes('private func clampPanelFrame(') &&
      swiftSrc.includes('CAMediaTimingFunction(controlPoints: 0.22, 1.24, 0.36, 1.0)') &&
      dragEndBlock.includes('restrictToAnchor: true') &&
      dragEndBlock.includes('emit(["event": "bounced"])'),
    'macos-pip.swift must apply rubber-band drag resistance outside lastAnchorRect and spring-bounce back inside on release (both compact & expanded) while preserving free cross-app drag when pinned',
  );
});

function createPipJsSandbox({
  platform = 'darwin',
  fetchImpl,
  clipboardWriteImpl = null,
  nativeHost = null,
  createImageBitmapImpl = null,
  createElementImpl = null,
  requestAnimationFrameImpl = null,
  EventSourceImpl = null,
  initialPid = 42,
  initialWindowId = 99,
  language = 'en',
} = {}) {
  const elements = new Map();
  const makeClassList = () => {
    const set = new Set();
    return {
      add(...cls) {
        for (const c of cls) set.add(c);
      },
      remove(...cls) {
        for (const c of cls) set.delete(c);
      },
      toggle(c, force) {
        if (force === undefined) {
          if (set.has(c)) {
            set.delete(c);
            return false;
          }
          set.add(c);
          return true;
        }
        if (force) set.add(c);
        else set.delete(c);
        return Boolean(force);
      },
      contains(c) {
        return set.has(c);
      },
    };
  };
  const makeNode = (idOrTag) => {
    const listeners = new Map();
    const styleProps = {};
    const attrs = {};
    const children = [];
    const obj = {
      id: idOrTag,
      tagName: String(idOrTag || '').toUpperCase(),
      className: '',
      classList: makeClassList(),
      dataset: {},
      children,
      style: {
        transform: '',
        props: styleProps,
        setProperty(k, v) {
          styleProps[k] = v;
        },
      },
      attrs,
      setAttribute(k, v) {
        attrs[k] = String(v);
      },
      appendChild(child) {
        children.push(child);
        return child;
      },
      offsetWidth: 28,
      textContent: '',
      innerHTML: '',
      width: 0,
      height: 0,
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, ev = {}) {
        const event = { stopPropagation() {}, preventDefault() {}, ...ev };
        for (const fn of listeners.get(type) || []) fn(event);
      },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 276, height: 184 }),
      getContext: () => null,
      toBlob: (cb) => cb(null),
      closest: () => null,
    };
    return obj;
  };
  const makeEl = (id) => {
    const obj = makeNode(id);
    elements.set(id, obj);
    return obj;
  };

  for (const id of [
    'pip-shell',
    'pip-viewport',
    'pip-canvas',
    'pip-agent-cursor-layer',
    'pip-agent-cursor',
    'pip-agent-ripple',
    'pip-agent-trail',
    'pip-agent-trail-line',
    'pip-empty',
    'pip-empty-text',
    'pip-status-chip',
    'pip-peek-dot',
    'pip-peek-label',
    'pip-rec-badge',
    'pip-rec-time',
    'pip-top-status',
    'pip-switcher-caret',
    'pip-dot',
    'pip-label',
    'pip-hint',
    'pip-meta',
    'pip-zoom-badge',
    'pip-toast',
    'pip-unlock-gpu',
    'pip-pin',
    'pip-snap',
    'pip-focus',
    'pip-focus-glyph',
    'pip-expand',
    'pip-expand-glyph',
    'pip-pause',
    'pip-pause-glyph',
    'pip-record',
    'pip-record-glyph',
    'pip-stop',
    'pip-stop-glyph',
    'pip-close',
    'pip-resize-grip',
  ]) {
    makeEl(id);
  }
  elements.get('pip-rec-badge').classList.add('hidden');

  const storageMap = new Map();
  const timers = [];
  const intervals = [];
  const windowListeners = new Map();
  const docEl = { classList: makeClassList(), lang: 'en' };
  const sandbox = {
    localStorage: {
      getItem: (k) => (storageMap.has(String(k)) ? storageMap.get(String(k)) : null),
      setItem: (k, v) => storageMap.set(String(k), String(v)),
      removeItem: (k) => storageMap.delete(String(k)),
    },
    URL,
    URLSearchParams,
    Headers,
    AbortController,
    Blob,
    performance,
    Date,
    Math,
    Number,
    Boolean,
    String,
    Object,
    Array,
    Promise,
    Error,
    setTimeout(fn, ms) {
      const handle = { fn, ms, cleared: false };
      timers.push(handle);
      return handle;
    },
    clearTimeout(handle) {
      if (handle) handle.cleared = true;
    },
    setInterval(fn, ms) {
      const handle = { fn, ms, cleared: false };
      intervals.push(handle);
      return handle;
    },
    clearInterval(handle) {
      if (handle) handle.cleared = true;
    },
    requestAnimationFrame: requestAnimationFrameImpl || (() => 0),
    Element: function Element() {},
    ClipboardItem: function ClipboardItem(items) {
      this.items = items;
    },
    fetch: fetchImpl,
    navigator: {
      language: language === 'zh-CN' ? 'zh-CN' : 'en-US',
      clipboard: clipboardWriteImpl ? { write: clipboardWriteImpl } : {},
    },
    location: { href: 'http://127.0.0.1:47321/pip?token=test-tok', search: '?token=test-tok' },
    history: { replaceState() {} },
    devicePixelRatio: 2,
    __AGY_CU_BOOT__: {
      platform,
      token: 'test-tok',
      initialPid,
      initialWindowId,
      language,
    },
    document: {
      documentElement: docEl,
      getElementById: (id) => elements.get(id) || null,
      querySelectorAll: () => [],
      createElement: createElementImpl || ((tag) => makeNode(tag)),
    },
    ...(createImageBitmapImpl ? { createImageBitmap: createImageBitmapImpl } : {}),
    ...(EventSourceImpl ? { EventSource: EventSourceImpl } : {}),
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
    dispatchWindowEvent(type, ev = {}) {
      for (const fn of windowListeners.get(type) || []) fn(ev);
    },
    close() {},
  };
  if (nativeHost) {
    sandbox.webkit = { messageHandlers: { pipHost: nativeHost } };
  }
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);
  for (const rel of ['src/sidecar/ui/shared.js', 'src/sidecar/ui/i18n.js', 'src/sidecar/ui/pip.js']) {
    vm.runInContext(readFileSync(join(REPO_ROOT, rel), 'utf8'), ctx, { filename: rel });
  }
  return { sandbox, elements, timers, intervals };
}

test('pip.js synchronizes paused state across hide/re-show and falls back cleanly for cross-platform clipboard copy', async () => {
  // Part 1: Pause toggle + __agyPipSync({ hidden: true, paused: false }) + host switch preservation + __agyPipRefresh
  const nativeMessages = [];
  const { sandbox: sb1, elements: el1, timers: timers1 } = createPipJsSandbox({
    platform: 'darwin',
    nativeHost: { postMessage: (msg) => nativeMessages.push(msg) },
    fetchImpl: async (url) => {
      if (String(url).includes('/api/settings')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, settings: {} }) };
      }
      if (String(url).includes('/api/state')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, pip: {}, windows: [] }) };
      }
      return { ok: false, status: 500, json: async () => ({ ok: false }) };
    },
  });

  // Pause via user click
  el1.get('pip-pause').dispatch('click');
  assert.equal(el1.get('pip-pause').classList.contains('paused'), true);
  assert.match(el1.get('pip-pause-glyph').innerHTML, /<path d="M4\.6/); // play icon
  assert.equal(el1.get('pip-dot').className, 'pip-dot paused');
  assert.equal(el1.get('pip-pause').dataset.tip, 'Resume');
  assert.deepEqual({ ...nativeMessages[nativeMessages.length - 1] }, { action: 'setPaused', paused: true });

  // Brief host app-switch hide (no paused field) -> must preserve paused state
  sb1.__agyPipSync({ hidden: true, nativeStream: false });
  assert.equal(el1.get('pip-pause').classList.contains('paused'), true);

  // Full hidePanel reset (hidden: true, paused: false) -> resets UI cleanly without echoing setPaused or scheduling fetch
  const msgCountBeforeHide = nativeMessages.length;
  const timersBeforeHide = timers1.length;
  sb1.__agyPipSync({ expanded: false, hidden: true, paused: false, nativeStream: false });
  assert.equal(el1.get('pip-pause').classList.contains('paused'), false);
  assert.match(el1.get('pip-pause-glyph').innerHTML, /<rect x="4"/); // pause icon
  assert.equal(el1.get('pip-pause').dataset.tip, 'Pause');
  assert.equal(nativeMessages.length, msgCountBeforeHide, 'sync from Swift must not echo setPaused back to native host');
  assert.equal(timers1.length, timersBeforeHide, 'unpausing while hidden must not schedule frame fetch');

  // Re-pause and verify __agyPipRefresh({ paused: false }) also clears paused state
  el1.get('pip-pause').dispatch('click');
  assert.equal(el1.get('pip-pause').classList.contains('paused'), true);
  sb1.__agyPipRefresh({ expanded: false, pinned: false, hidden: false, paused: false, nativeStream: false });
  assert.equal(el1.get('pip-pause').classList.contains('paused'), false);

  // Part 2: Non-macOS (win32) skips /api/snapshot/copy and copies lossless PNG via /api/frame + browser ClipboardItem
  const winCalls = [];
  const winClipboardWrites = [];
  const { elements: elWin } = createPipJsSandbox({
    platform: 'win32',
    clipboardWriteImpl: async (items) => {
      winClipboardWrites.push(items);
    },
    fetchImpl: async (url) => {
      const s = String(url);
      winCalls.push(s);
      if (s.includes('/api/frame')) {
        return { ok: true, status: 200, blob: async () => new Blob([Uint8Array.from([137, 80, 78, 71])], { type: 'image/png' }) };
      }
      if (s.includes('/api/settings')) return { ok: true, status: 200, json: async () => ({ ok: true, settings: {} }) };
      return { ok: true, status: 200, json: async () => ({ ok: true, pip: {}, windows: [] }) };
    },
  });

  elWin.get('pip-snap').dispatch('click');
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(
    winCalls.some((u) => u.includes('/api/snapshot/copy')),
    false,
    'Non-macOS must not hit macOS-only /api/snapshot/copy',
  );
  assert.ok(
    winCalls.some((u) => u.includes('/api/frame?pid=42&window_id=99&dim=1600&format=png&nocache=1')),
    'Non-macOS must fetch lossless PNG via /api/frame',
  );
  assert.equal(winClipboardWrites.length, 1);
  assert.ok(winClipboardWrites[0][0].items['image/png'] instanceof Blob);
  assert.equal(elWin.get('pip-toast').textContent, 'Copied PNG to clipboard');

  // Part 3: macOS native /api/snapshot/copy failure falls back cleanly to /api/frame + browser ClipboardItem
  const macFallbackCalls = [];
  const macClipboardWrites = [];
  const { elements: elMacFb } = createPipJsSandbox({
    platform: 'darwin',
    clipboardWriteImpl: async (items) => {
      macClipboardWrites.push(items);
    },
    fetchImpl: async (url) => {
      const s = String(url);
      macFallbackCalls.push(s);
      if (s.includes('/api/snapshot/copy')) {
        return { ok: false, status: 500, json: async () => ({ ok: false, error: 'pbcopy_failed' }) };
      }
      if (s.includes('/api/frame')) {
        return { ok: true, status: 200, blob: async () => new Blob([Uint8Array.from([137, 80, 78, 71])], { type: 'image/png' }) };
      }
      if (s.includes('/api/settings')) return { ok: true, status: 200, json: async () => ({ ok: true, settings: {} }) };
      return { ok: true, status: 200, json: async () => ({ ok: true, pip: {}, windows: [] }) };
    },
  });

  elMacFb.get('pip-snap').dispatch('click');
  await new Promise((r) => setTimeout(r, 25));
  assert.ok(macFallbackCalls.some((u) => u.includes('/api/snapshot/copy')));
  assert.ok(macFallbackCalls.some((u) => u.includes('/api/frame?pid=42&window_id=99&dim=1600&format=png&nocache=1')));
  assert.equal(macClipboardWrites.length, 1);
  assert.equal(elMacFb.get('pip-toast').textContent, 'Copied PNG to clipboard');

  // Part 4: macOS native /api/snapshot/copy success avoids extra /api/frame request
  const macNativeCalls = [];
  const { elements: elMacOk } = createPipJsSandbox({
    platform: 'darwin',
    fetchImpl: async (url) => {
      const s = String(url);
      macNativeCalls.push(s);
      if (s.includes('/api/snapshot/copy')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, copied: true }) };
      }
      if (s.includes('/api/settings')) return { ok: true, status: 200, json: async () => ({ ok: true, settings: {} }) };
      return { ok: true, status: 200, json: async () => ({ ok: true, pip: {}, windows: [] }) };
    },
  });

  elMacOk.get('pip-snap').dispatch('click');
  await new Promise((r) => setTimeout(r, 25));
  assert.ok(macNativeCalls.some((u) => u.includes('/api/snapshot/copy')));
  assert.equal(macNativeCalls.some((u) => u.includes('/api/frame')), false);
  assert.equal(elMacOk.get('pip-toast').textContent, 'Copied PNG to clipboard');

  // Part 5: When both server and browser clipboard fail, displays failure toast cleanly
  const { elements: elFail } = createPipJsSandbox({
    platform: 'linux',
    clipboardWriteImpl: null,
    fetchImpl: async (url) => {
      const s = String(url);
      if (s.includes('/api/frame')) return { ok: false, status: 500 };
      if (s.includes('/api/settings')) return { ok: true, status: 200, json: async () => ({ ok: true, settings: {} }) };
      return { ok: true, status: 200, json: async () => ({ ok: true, pip: {}, windows: [] }) };
    },
  });

  elFail.get('pip-snap').dispatch('click');
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(elFail.get('pip-toast').textContent, 'Failed to copy PNG');

  // Part 6: Pausing/hiding during an in-flight /api/frame aborts cleanly with ZERO rescheduled timers,
  // and __agyPipSync({ hidden: false, paused: false, nativeStream: true }) applies nativeStream before paused.
  let abortFired = false;
  let rejectInFlightFrame = null;
  const { sandbox: sbAbort, elements: elAbort, timers: timersAbort } = createPipJsSandbox({
    platform: 'darwin',
    fetchImpl: (url, opts = {}) => {
      const s = String(url);
      if (s.includes('/api/settings')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, settings: {} }) });
      }
      if (s.includes('/api/state')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            pip: {},
            windows: [{ pid: 42, windowId: 99, appName: 'Calculator' }],
          }),
        });
      }
      if (s.includes('/api/frame')) {
        return new Promise((_resolve, reject) => {
          rejectInFlightFrame = reject;
          opts.signal?.addEventListener('abort', () => {
            abortFired = true;
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      }
      return Promise.resolve({ ok: false, status: 500 });
    },
  });
  await new Promise((r) => setTimeout(r, 15));
  // Trigger the initial scheduled fetchFrame timer manually
  const activeBootTimers = timersAbort.filter((t) => !t.cleared);
  assert.equal(activeBootTimers.length, 1);
  activeBootTimers[0].fn();
  assert.equal(typeof rejectInFlightFrame, 'function');

  // Pause while fetchFrame is in-flight -> aborts cleanly and must NOT schedule any new frame timers
  const countBeforePause = timersAbort.length;
  elAbort.get('pip-pause').dispatch('click');
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(abortFired, true, 'pausing must abort in-flight /api/frame request');
  assert.equal(
    timersAbort.slice(countBeforePause).filter((t) => !t.cleared).length,
    0,
    'AbortError from pausing must not reschedule a polling timer',
  );

  // Syncing unhide + unpause + nativeStream:true together must NOT schedule a spurious JPEG frame timer
  sbAbort.__agyPipSync({ hidden: true, paused: true, nativeStream: false });
  const countBeforeNativeSync = timersAbort.length;
  sbAbort.__agyPipSync({ hidden: false, paused: false, nativeStream: true, nativeFps: 60 });
  assert.equal(
    timersAbort.slice(countBeforeNativeSync).filter((t) => !t.cleared).length,
    0,
    'nativeStream:true in __agyPipSync must be applied before paused:false so zero JPEG timers are scheduled',
  );

  // Part 7: SHARED.copyPngBlobToBrowserClipboard transcodes image/jpeg fallback blobs to image/png
  const jpegClipboardWrites = [];
  let closedBitmap = false;
  const { elements: elJpeg } = createPipJsSandbox({
    platform: 'linux',
    clipboardWriteImpl: async (items) => {
      jpegClipboardWrites.push(items);
    },
    createImageBitmapImpl: async () => ({
      width: 64,
      height: 48,
      close() {
        closedBitmap = true;
      },
    }),
    createElementImpl: (tag) => {
      if (tag !== 'canvas') return null;
      return {
        width: 0,
        height: 0,
        getContext: () => ({ drawImage() {} }),
        toBlob: (cb, mime) => cb(new Blob([Uint8Array.from([137, 80, 78, 71])], { type: mime })),
      };
    },
    fetchImpl: async (url) => {
      const s = String(url);
      if (s.includes('/api/frame')) {
        return { ok: true, status: 200, blob: async () => new Blob([Uint8Array.from([255, 216, 255])], { type: 'image/jpeg' }) };
      }
      if (s.includes('/api/settings')) return { ok: true, status: 200, json: async () => ({ ok: true, settings: {} }) };
      return { ok: true, status: 200, json: async () => ({ ok: true, pip: {}, windows: [] }) };
    },
  });
  elJpeg.get('pip-snap').dispatch('click');
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(jpegClipboardWrites.length, 1);
  assert.equal(jpegClipboardWrites[0][0].items['image/png'].type, 'image/png');
  assert.equal(closedBitmap, true);
  assert.equal(elJpeg.get('pip-toast').textContent, 'Copied PNG to clipboard');

  // Part 8: Native __agyPipPointerMove drives .is-hover cleanly across buttons/grip and clears on __agyPipHover(false)
  let hitResult = null;
  const hoverMsgs = [];
  const { sandbox: sbHover, elements: elHover } = createPipJsSandbox({
    platform: 'darwin',
    nativeHost: { postMessage: (msg) => hoverMsgs.push(msg) },
    fetchImpl: async (url) => {
      if (String(url).includes('/api/settings')) return { ok: true, status: 200, json: async () => ({ ok: true, settings: {} }) };
      return { ok: true, status: 200, json: async () => ({ ok: true, pip: {}, windows: [] }) };
    },
  });
  elHover.get('pip-expand').closest = (sel) => (sel.includes('.pip-btn') ? elHover.get('pip-expand') : null);
  elHover.get('pip-resize-grip').closest = (sel) => (sel.includes('.pip-resize-grip') ? elHover.get('pip-resize-grip') : null);
  sbHover.document.elementFromPoint = () => hitResult;

  hitResult = elHover.get('pip-expand');
  sbHover.__agyPipPointerMove(180, 18);
  assert.equal(elHover.get('pip-expand').classList.contains('is-hover'), true);

  hitResult = elHover.get('pip-resize-grip');
  sbHover.__agyPipPointerMove(268, 176);
  assert.equal(elHover.get('pip-expand').classList.contains('is-hover'), false);
  assert.equal(elHover.get('pip-resize-grip').classList.contains('is-hover'), true);

  sbHover.__agyPipHover(false);
  assert.equal(elHover.get('pip-resize-grip').classList.contains('is-hover'), false);

  // Part 9: Transient action peek expands #pip-status-chip on action change and auto-collapses after 2.6s
  let peekAction = 'Clicking · Calculator';
  const { elements: elPeek, timers: timersPeek } = createPipJsSandbox({
    platform: 'darwin',
    fetchImpl: async (url) => {
      if (String(url).includes('/api/settings')) return { ok: true, status: 200, json: async () => ({ ok: true, settings: {} }) };
      if (String(url).includes('/api/state')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            pip: { actionLabel: peekAction },
            windows: [{ pid: 42, windowId: 99, appName: 'Calculator' }],
          }),
        };
      }
      return { ok: false, status: 500 };
    },
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(elPeek.get('pip-status-chip').classList.contains('is-peeking'), true);
  assert.equal(elPeek.get('pip-peek-label').textContent, 'Clicking · Calculator');
  const peekTimer = timersPeek.find((tm) => !tm.cleared && tm.ms === 2600);
  assert.ok(peekTimer, 'action switch must schedule a 2600ms auto-collapse timer');
  peekTimer.fn();
  assert.equal(elPeek.get('pip-status-chip').classList.contains('is-peeking'), false);
});

test('pipVirtualCursor defaults to true, persists toggle, and MCP proxy probes get_agent_cursor_state without client leak', async () => {
  const dir = makeTempDir();
  try {
    assert.equal(DEFAULT_SETTINGS.pipVirtualCursor, true);
    const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
    assert.equal(settingsStore.get().pipVirtualCursor, true);

    // Hint extraction guards: ignore from_zoom & null/empty coords, preserve desktop drag coords
    assert.equal(extractCursorHintFromToolArgs('click', { x: 100, y: 120, from_zoom: true }), null);
    assert.equal(extractCursorHintFromToolArgs('click', { x: null, y: '' }), null);
    assert.deepEqual(
      extractCursorHintFromToolArgs('drag', {
        scope: 'desktop',
        from_x: 410,
        from_y: 420,
        to_x: 510,
        to_y: 520,
      }),
      {
        coordSpace: 'screen',
        x: 510,
        y: 520,
        fromX: 410,
        fromY: 420,
        action: 'drag',
        button: 'left',
      },
    );

    const clientIn = new PassThrough();
    const clientOut = new PassThrough();
    const upIn = new PassThrough();
    const upOut = new PassThrough();
    const fakeChild = new EventEmitter();
    fakeChild.stdin = upIn;
    fakeChild.stdout = upOut;
    fakeChild.stderr = new PassThrough();
    fakeChild.kill = () => true;

    const clientMsgs = [];
    clientOut.on('data', (chunk) => {
      for (const line of chunk.toString('utf8').split('\n')) {
        if (line.trim()) clientMsgs.push(JSON.parse(line));
      }
    });

    const upstreamTools = [];
    upIn.on('data', (chunk) => {
      for (const line of chunk.toString('utf8').split('\n')) {
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (msg.method === 'initialize') {
          upOut.write(
            `${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: {}, instructions: '' } })}\n`,
          );
        } else if (msg.method === 'tools/call') {
          upstreamTools.push({ id: msg.id, name: msg.params?.name, args: msg.params?.arguments });
          if (msg.params?.name === 'get_window_state') {
            upOut.write(
              `${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: {
                  content: [{ type: 'text', text: '{}' }],
                  structuredContent: { pid: 86188, window_id: 87453, app_name: 'Calculator', snapshot_id: 's0000001a' },
                },
              })}\n`,
            );
          } else if (msg.params?.name === 'click') {
            upOut.write(
              `${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: { content: [{ type: 'text', text: '{"ok":true}' }], structuredContent: { ok: true } },
              })}\n`,
            );
          } else if (msg.params?.name === 'get_agent_cursor_state') {
            upOut.write(
              `${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: {
                  content: [{ type: 'text', text: '{}' }],
                  structuredContent: {
                    position: { x: 405, y: 583 },
                    visual_state: { resolved_action: 'click' },
                  },
                },
              })}\n`,
            );
          }
        }
      }
    });

    const activities = [];
    const proxy = createMcpFilterProxy({
      profile: 'desktop',
      binaryPath: '/fake/cua-driver',
      spawnFn: () => fakeChild,
      inStream: clientIn,
      outStream: clientOut,
      errStream: new PassThrough(),
      settingsStore,
      onToolActivity: (ev) => activities.push(ev),
    });

    clientIn.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
    clientIn.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_window_state', arguments: { pid: 86188, session: 'calc-v' } } })}\n`,
    );
    await new Promise((r) => setTimeout(r, 25));

    // AX element_token click -> proxy finishes click, forwards client response, then internally probes get_agent_cursor_state
    clientIn.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'click', arguments: { element_token: 's0000001a:7', session: 'calc-v' } } })}\n`,
    );
    await new Promise((r) => setTimeout(r, 40));

    assert.deepEqual(
      clientMsgs.map((m) => m.id),
      [1, 2, 3],
      'Internal get_agent_cursor_state probe response must never leak to MCP client',
    );
    const cursorEvents = activities.filter((a) => a.phase === 'cursor');
    assert.equal(cursorEvents.length, 1);
    assert.equal(cursorEvents[0].tool, 'click');
    assert.equal(cursorEvents[0].pid, 86188);
    assert.equal(cursorEvents[0].windowId, 87453);
    assert.deepEqual(cursorEvents[0].cursor, {
      coordSpace: 'screen',
      x: 405,
      y: 583,
      fromX: null,
      fromY: null,
      fromCoordSpace: '',
      action: 'click',
      button: 'left',
    });

    // Disabling pipVirtualCursor stops internal cursor probing completely
    settingsStore.update({ pipVirtualCursor: false });
    assert.equal(settingsStore.get().pipVirtualCursor, false);
    const probesBefore = upstreamTools.filter((t) => t.name === 'get_agent_cursor_state').length;
    clientIn.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'click', arguments: { element_token: 's0000001a:8', session: 'calc-v' } } })}\n`,
    );
    await new Promise((r) => setTimeout(r, 35));
    assert.equal(
      upstreamTools.filter((t) => t.name === 'get_agent_cursor_state').length,
      probesBefore,
      'Must skip get_agent_cursor_state probe when pipVirtualCursor is disabled',
    );

    proxy.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createPipManager normalizes screen/window cursor coordinates, pushes cmd:cursor without polluting activityLog, and respects toggle', async () => {
  const dir = makeTempDir();
  try {
    const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
    const { proc, sent } = createFakePipChild();
    const fakeDiscovery = {
      invalidate() {},
      async getSnapshot() {
        return {
          windows: [
            {
              pid: 86188,
              windowId: 87453,
              appName: 'Calculator',
              title: 'Calculator',
              bounds: { x: 371, y: 372, width: 230, height: 408 },
              isOnScreen: true,
            },
          ],
        };
      },
    };
    const mgr = createPipManager({
      getServerInfo: () => ({ origin: 'http://127.0.0.1:55555', port: 55555, adminToken: 'adm' }),
      settingsStore,
      discovery: fakeDiscovery,
      platform: 'darwin',
      ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
      spawnFn: () => proc,
    });

    await mgr.reportActivity({ tool: 'click', pid: 86188, windowId: 87453, app: 'Calculator', session: 'c1', phase: 'start' });
    await mgr.reportActivity({ tool: 'click', pid: 86188, windowId: 87453, app: 'Calculator', session: 'c1', phase: 'finish' });
    assert.equal(mgr.getActivityLog().length, 1);
    assert.equal(mgr.getStatus().inflightCount, 0);
    assert.equal(sent[0].virtualCursor, true);

    // Exact center of bounds { x: 371, y: 372, width: 230, height: 408 } is (486, 576) -> (0.5, 0.5)
    const curRes = await mgr.reportActivity({
      tool: 'click',
      pid: 86188,
      windowId: 87453,
      app: 'Calculator',
      session: 'c1',
      phase: 'cursor',
      cursor: { coordSpace: 'screen', x: 486, y: 576, action: 'click', button: 'left' },
    });
    assert.equal(curRes.cursorUpdated, true);
    assert.equal(mgr.getActivityLog().length, 1, 'phase:cursor must not add duplicate rows to activityLog');
    assert.equal(mgr.getStatus().inflightCount, 0, 'phase:cursor must not mutate inflightCount');
    const cursorCmd = sent.at(-1);
    assert.equal(cursorCmd.cmd, 'cursor');
    assert.equal(cursorCmd.nx, 0.5);
    assert.equal(cursorCmd.ny, 0.5);
    assert.equal(cursorCmd.sourceWidth, 230);
    assert.equal(cursorCmd.sourceHeight, 408);
    assert.equal(mgr.getStatus().cursor.nx, 0.5);
    assert.deepEqual(mgr.getStatus().activeTargetBounds, { width: 230, height: 408 });

    // Out-of-window screen coordinates are rejected cleanly without emitting a helper command
    const countBeforeOob = sent.length;
    const oobRes = await mgr.reportActivity({
      tool: 'click',
      pid: 86188,
      windowId: 87453,
      session: 'c1',
      phase: 'cursor',
      cursor: { coordSpace: 'screen', x: 9999, y: 9999, action: 'click' },
    });
    assert.equal(oobRes.cursorUpdated, false);
    assert.equal(sent.length, countBeforeOob);

    // Turning off pipVirtualCursor syncs config to Swift, clears status.cursor, and short-circuits cursor updates
    settingsStore.update({ pipVirtualCursor: false });
    assert.equal(mgr.syncConfig(), true);
    const lastCfg2 = [...sent].reverse().find((c) => c.cmd === 'config');
    assert.ok(lastCfg2);
    assert.equal(lastCfg2.virtualCursor, false);
    assert.equal(mgr.getStatus().virtualCursorEnabled, false);
    assert.equal(mgr.getStatus().cursor, null);

    const countBeforeDisabled = sent.length;
    const disRes = await mgr.reportActivity({
      tool: 'click',
      pid: 86188,
      windowId: 87453,
      session: 'c1',
      phase: 'cursor',
      cursor: { coordSpace: 'screen', x: 486, y: 576, action: 'click' },
    });
    assert.equal(disRes.cursorUpdated, false);
    assert.equal(disRes.reason, 'virtual_cursor_disabled');
    assert.equal(sent.length, countBeforeDisabled);

    mgr.destroy();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pip.js renders virtual cursor with resizeAspect mapping, drag trail, click ripples, 3.8s fade, and toggle-off hide', async () => {
  const rafQueue = [];
  const { sandbox: sb, elements: el, timers } = createPipJsSandbox({
    platform: 'darwin',
    requestAnimationFrameImpl: (cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    },
    fetchImpl: async (url) => {
      if (String(url).includes('/api/settings')) return { ok: true, status: 200, json: async () => ({ ok: true, settings: { pipVirtualCursor: true } }) };
      return { ok: true, status: 200, json: async () => ({ ok: true, pip: {}, windows: [] }) };
    },
  });

  // Portrait source (230x408) letterboxed inside 276x184 viewport:
  // vw = 184 * (230/408) = 103.725..., vx = (276 - vw)/2 = 86.137...; center (0.5, 0.5) -> (138, 92)
  sb.__agyPipCursor({
    seq: 1,
    nx: 0.5,
    ny: 0.5,
    action: 'click',
    button: 'left',
    sourceWidth: 230,
    sourceHeight: 408,
    ts: Date.now(),
  });
  assert.equal(el.get('pip-agent-cursor').classList.contains('visible'), true);
  assert.equal(el.get('pip-agent-cursor').classList.contains('clicking'), true);
  assert.equal(el.get('pip-agent-cursor').style.transform, 'translate3d(138px, 92px, 0)');
  assert.equal(el.get('pip-agent-ripple').classList.contains('active'), true);
  assert.equal(el.get('pip-agent-ripple').style.props['--rx'], '138px');
  assert.equal(el.get('pip-agent-ripple').style.props['--ry'], '92px');

  // 3.8s idle auto-fade timer hides cursor cleanly
  const fadeTimer = timers.find((t) => !t.cleared && t.ms === 3800);
  assert.ok(fadeTimer, 'must schedule 3800ms idle fade timer');
  fadeTimer.fn();
  assert.equal(el.get('pip-agent-cursor').classList.contains('visible'), false);
  assert.equal(el.get('pip-agent-cursor').classList.contains('clicking'), false);

  // Right-click & double-click ripple variants
  sb.__agyPipCursor({ seq: 2, nx: 0.25, ny: 0.25, action: 'right_click', button: 'right', sourceWidth: 230, sourceHeight: 408, ts: Date.now() });
  assert.equal(el.get('pip-agent-ripple').classList.contains('right'), true);
  sb.__agyPipCursor({ seq: 3, nx: 0.75, ny: 0.25, action: 'double_click', button: 'left', sourceWidth: 230, sourceHeight: 408, ts: Date.now() });
  assert.equal(el.get('pip-agent-ripple').classList.contains('double'), true);
  sb.__agyPipCursor({ seq: 4, nx: 0.5, ny: 0.75, action: 'scroll', button: 'left', sourceWidth: 230, sourceHeight: 408, ts: Date.now() });
  assert.equal(el.get('pip-agent-ripple').classList.contains('soft'), true);

  // Drag gesture draws dashed trail from start -> end and animates cursor on RAF
  rafQueue.length = 0;
  sb.__agyPipCursor({
    seq: 5,
    nx: 0.8,
    ny: 0.8,
    fromNx: 0.2,
    fromNy: 0.2,
    action: 'drag',
    button: 'left',
    sourceWidth: 230,
    sourceHeight: 408,
    ts: Date.now(),
  });
  assert.equal(el.get('pip-agent-trail').classList.contains('visible'), true);
  assert.ok(Number(el.get('pip-agent-trail-line').attrs.x2) > Number(el.get('pip-agent-trail-line').attrs.x1));
  assert.ok(Number(el.get('pip-agent-trail-line').attrs.y2) > Number(el.get('pip-agent-trail-line').attrs.y1));
  assert.ok(rafQueue.length >= 1, 'drag should glide cursor to target on requestAnimationFrame');
  rafQueue.shift()();
  assert.equal(el.get('pip-agent-cursor').classList.contains('instant'), false);
  const trailFade = timers.find((t) => !t.cleared && t.ms === 900);
  assert.ok(trailFade);
  trailFade.fn();
  assert.equal(el.get('pip-agent-trail').classList.contains('visible'), false);

  // Disabling virtualCursor via __agyPipSync immediately hides cursor and suppresses new events
  sb.__agyPipSync({ virtualCursor: false });
  assert.equal(el.get('pip-agent-cursor').classList.contains('visible'), false);
  assert.equal(el.get('pip-agent-ripple').classList.contains('active'), false);
  sb.__agyPipCursor({ seq: 6, nx: 0.5, ny: 0.5, action: 'click', sourceWidth: 230, sourceHeight: 408, ts: Date.now() });
  assert.equal(el.get('pip-agent-cursor').classList.contains('visible'), false);

  // When ScreenCaptureKit is natively compositing CuaDriver cursor, suppress duplicate DOM cursor; resume on fallback
  sb.__agyPipSync({ virtualCursor: true, nativeStream: true, nativeCursorComposited: true });
  sb.__agyPipCursor({ seq: 7, nx: 0.5, ny: 0.5, action: 'click', sourceWidth: 230, sourceHeight: 408, ts: Date.now() });
  assert.equal(
    el.get('pip-agent-cursor').classList.contains('visible'),
    false,
    'Must suppress synthetic DOM cursor when ScreenCaptureKit natively composites CuaDriver cursor',
  );
  sb.__agyPipSync({ nativeStream: false, nativeCursorComposited: false });
  sb.__agyPipCursor({ seq: 8, nx: 0.5, ny: 0.5, action: 'click', sourceWidth: 230, sourceHeight: 408, ts: Date.now() });
  assert.equal(
    el.get('pip-agent-cursor').classList.contains('visible'),
    true,
    'Must seamlessly resume synthetic DOM cursor in JPEG fallback mode',
  );
});

test('mid-run_steps virtual cursor parses tree_markdown, enriches cursorSteps, plays waypoints while in-flight, and cancels on finish', async () => {
  // 1. parseElementsFromTreeMarkdown extracts role & label without ever capturing text values after `=`
  const md = [
    '- [0] AXWindow "计算器" [id=main]',
    '  - AXStaticText = "secret-value"',
    '  - [5] AXButton (7) [id=Seven actions=[press]]',
    '  - [13] AXButton (1) [id=One actions=[press]]',
    '  - [20] AXButton (等于) [id=Equals actions=[press]]',
  ].join('\n');
  const parsedMap = parseElementsFromTreeMarkdown(md);
  assert.equal(parsedMap.get(5).role, 'AXButton');
  assert.equal(parsedMap.get(5).name, '7');
  assert.equal(parsedMap.get(20).name, '等于');

  // 2. extractCursorStepsFromToolArgs resolves element_token rows via resolver & keeps post_action_wait/delay_ms
  const extracted = extractCursorStepsFromToolArgs(
    'run_steps',
    {
      delay_ms: 20,
      steps: [
        { tool: 'click', args: { element_token: 's00000076:13', post_action_wait: 'none' } },
        { tool: 'click', args: { role: 'AXButton', name: '7', post_action_wait: 'none' } },
        { tool: 'click', args: { element_token: 's00000076:20' } },
      ],
    },
    { resolveElement: (sid, idx) => (sid === 's00000076' ? parsedMap.get(idx) : null) },
  );
  assert.equal(extracted.length, 3);
  assert.equal(extracted[0].role, 'AXButton');
  assert.equal(extracted[0].name, '1');
  assert.equal(extracted[0].postActionWait, 'none');
  assert.equal(extracted[0].delayMs, 20);
  assert.equal(extracted[1].name, '7');
  assert.equal(extracted[2].name, '等于');

  // 3. createPipManager resolves live element centers via resolveWindowElements and emits cmd:cursor while run_steps is in-flight
  const dir = makeTempDir();
  try {
    const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
    const { proc, sent } = createFakePipChild();
    let elementLookups = 0;
    const mgr = createPipManager({
      getServerInfo: () => ({ origin: 'http://127.0.0.1:55555', port: 55555, adminToken: 'adm' }),
      settingsStore,
      discovery: {
        getSnapshot: async () => ({
          windows: [
            { pid: 86188, windowId: 87453, appName: '计算器', title: '计算器', bounds: { x: 371, y: 372, width: 230, height: 408 } },
          ],
        }),
        invalidate() {},
      },
      resolveWindowElements: async () => {
        elementLookups += 1;
        return [
          { index: 13, role: 'AXButton', label: '1', title: '', description: '1', cx: 405, cy: 691 },
          { index: 5, role: 'AXButton', label: '7', title: '', description: '7', cx: 405, cy: 583 },
          { index: 20, role: 'AXButton', label: '等于', title: '', description: '等于', cx: 567, cy: 745 },
        ];
      },
      platform: 'darwin',
      ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
      spawnFn: () => proc,
    });

    await mgr.reportActivity({
      tool: 'run_steps',
      pid: 86188,
      windowId: 87453,
      app: '计算器',
      session: 'calc-seq',
      phase: 'start',
      cursorSteps: extracted,
    });

    // Wait a tick for async resolveWindowElements + immediate first waypoint emission
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(elementLookups, 1);
    const showCmd = sent.find((m) => m.cmd === 'show');
    assert.equal(showCmd.width, 149);
    assert.equal(showCmd.height, 264);
    assert.equal(showCmd.sourceWidth, 230);
    assert.equal(showCmd.sourceHeight, 408);

    const cursorMsgs1 = sent.filter((m) => m.cmd === 'cursor');
    assert.equal(cursorMsgs1.length, 1, 'First waypoint of run_steps must emit immediately while still in-flight');
    assert.ok(Math.abs(cursorMsgs1[0].nx - (405 - 371) / 230) < 0.002);
    assert.ok(Math.abs(cursorMsgs1[0].ny - (691 - 372) / 408) < 0.002);

    // Finish arrives early -> cancels remaining scheduled waypoints cleanly
    await mgr.reportActivity({
      tool: 'run_steps',
      pid: 86188,
      windowId: 87453,
      app: '计算器',
      session: 'calc-seq',
      phase: 'finish',
    });
    const countAfterFinish = sent.filter((m) => m.cmd === 'cursor').length;
    await new Promise((r) => setTimeout(r, 420));
    assert.equal(
      sent.filter((m) => m.cmd === 'cursor').length,
      countAfterFinish,
      'Cancelled waypoints must never fire after phase:finish',
    );
    mgr.destroy();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createPipManager caches anchorRect across rapid auto calls and invalidates on manual show or chat switch', async () => {
  const dir = makeTempDir();
  try {
    const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
    const { proc } = createFakePipChild();
    let anchorCalls = 0;
    const mgr = createPipManager({
      getServerInfo: () => ({ origin: 'http://127.0.0.1:55555', port: 55555, adminToken: 'adm' }),
      settingsStore,
      getAnchorBounds: async () => {
        anchorCalls += 1;
        return { x: 200, y: 80, width: 1200, height: 800 };
      },
      platform: 'darwin',
      ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
      spawnFn: () => proc,
    });

    await mgr.reportActivity({ tool: 'click', pid: 10, windowId: 20, session: 's1', conversationId: 'c1', phase: 'start' });
    assert.equal(anchorCalls, 1);
    await mgr.reportActivity({ tool: 'click', pid: 10, windowId: 20, session: 's1', conversationId: 'c1', phase: 'finish' });
    assert.equal(anchorCalls, 1, 'Rapid consecutive auto calls must reuse cached anchorRect');

    await mgr.setActiveConversation('c2');
    await mgr.reportActivity({ tool: 'click', pid: 10, windowId: 20, session: 's2', conversationId: 'c2', phase: 'start' });
    assert.equal(anchorCalls, 2, 'Switching conversation must refresh anchorRect');

    await mgr.show({ manual: true });
    assert.equal(anchorCalls, 3, 'Manual show must always probe fresh anchorRect');
    mgr.destroy();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createLivePaneServer resolves real window elements via bridge.callTool and populates pip.cursor on POST /api/pip/activity', async () => {
  const dir = makeTempDir();
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  let elementsQueries = 0;
  const fakeBridge = {
    getStatus: () => ({ binaryFound: true, binaryPath: '/fake/cua-driver', running: true }),
    listTools: async () => [],
    callTool: async (name, args) => {
      if (name === 'list_windows') {
        return {
          structuredContent: {
            windows: [
              {
                pid: 86188,
                window_id: 87453,
                app_name: '计算器',
                title: '计算器',
                bounds: { x: 371, y: 372, width: 230, height: 408 },
                is_on_screen: true,
              },
            ],
          },
        };
      }
      if (name === 'get_window_state' && args?.tree_format === 'elements') {
        elementsQueries += 1;
        return {
          structuredContent: {
            elements: [
              { element_index: 5, role: 'AXButton', label: '7', description: '7', frame: { x: 381, y: 559, w: 48, h: 48 } },
              { element_index: 8, role: 'AXButton', label: '乘', description: '乘', frame: { x: 543, y: 559, w: 48, h: 48 } },
            ],
          },
        };
      }
      if (name === 'agent_display') return { structuredContent: { displays: [] } };
      if (name === 'list_sessions') return { structuredContent: { sessions: [] } };
      if (name === 'check_permissions') return { structuredContent: { accessibility: true, screen_recording: true } };
      return { structuredContent: {} };
    },
    destroy() {},
  };

  const srv = await createLivePaneServer({
    port: 0,
    bridge: fakeBridge,
    settingsStore,
    enablePipManager: true,
    enableHostInjector: false,
    autoUpdateCheck: false,
  });
  try {
    const startRes = await fetch(`${srv.origin}/api/pip/activity`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': srv.adminToken },
      body: JSON.stringify({
        tool: 'run_steps',
        pid: 86188,
        windowId: 87453,
        app: '计算器',
        session: 'srv-elem-test',
        phase: 'start',
        ended: false,
        cursorSteps: [
          { action: 'click', button: 'left', role: 'AXButton', name: '7', postActionWait: 'none', delayMs: 0 },
          { action: 'click', button: 'left', role: 'AXButton', name: '乘', postActionWait: 'none', delayMs: 0 },
        ],
      }),
    }).then((r) => r.json());
    assert.equal(startRes.ok, true);

    await new Promise((r) => setTimeout(r, 40));
    const st = await fetch(`${srv.origin}/api/state`, {
      headers: { 'X-Sidecar-Token': srv.adminToken },
    }).then((r) => r.json());
    assert.equal(elementsQueries, 1, 'server.mjs default resolveWindowElements must call bridge get_window_state(tree_format:elements)');
    assert.ok(st.pip?.cursor, 'server.mjs must populate pip.cursor in real time during run_steps');
    assert.ok(Math.abs(st.pip.cursor.nx - (405 - 371) / 230) < 0.005);
    assert.ok(Math.abs(st.pip.cursor.ny - (583 - 372) / 408) < 0.005);
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pip.js focus target button handles empty/busy/success/error states, bilingual i18n, and four-state error feedback', async () => {
  // 1. No-target empty state (zh-CN): disabled styling, tooltip, toast, zero API calls
  const emptyCalls = [];
  const { elements: elEmpty } = createPipJsSandbox({
    platform: 'darwin',
    initialPid: null,
    initialWindowId: null,
    language: 'zh-CN',
    fetchImpl: async (url) => {
      emptyCalls.push(String(url));
      if (String(url).includes('/api/settings')) return { ok: true, status: 200, json: async () => ({ ok: true, settings: {} }) };
      if (String(url).includes('/api/state')) return { ok: true, status: 200, json: async () => ({ ok: true, pip: {}, windows: [] }) };
      return { ok: false, status: 500, json: async () => ({ ok: false }) };
    },
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(elEmpty.get('pip-focus').classList.contains('is-disabled'), true);
  assert.equal(elEmpty.get('pip-focus').attrs['aria-disabled'], 'true');
  assert.equal(elEmpty.get('pip-focus').dataset.tip, '暂无目标窗口');

  elEmpty.get('pip-focus').dispatch('click');
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(
    emptyCalls.some((u) => u.includes('/api/window/bring-to-front')),
    false,
    'Clicking disabled #pip-focus without a target must not call /api/window/bring-to-front',
  );
  assert.equal(elEmpty.get('pip-toast').textContent, '暂无可唤起的目标窗口');
  assert.equal(elEmpty.get('pip-toast').classList.contains('hidden'), false);

  // 2. Active target (en): anti-double-click busy guard, success toast, then error toast on failure
  let resolveFocus = null;
  let focusMode = 'pending';
  const focusRequests = [];
  const { elements: elFocus } = createPipJsSandbox({
    platform: 'darwin',
    language: 'en',
    fetchImpl: (url, init = {}) => {
      const s = String(url);
      if (s.includes('/api/settings')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, settings: {} }) });
      }
      if (s.includes('/api/state')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            pip: {},
            windows: [{ pid: 42, windowId: 99, appName: 'Calculator' }],
          }),
        });
      }
      if (s.includes('/api/window/bring-to-front')) {
        focusRequests.push(JSON.parse(init.body || '{}'));
        if (focusMode === 'pending') {
          return new Promise((resolve) => {
            resolveFocus = resolve;
          });
        }
        return Promise.resolve({
          ok: false,
          status: 500,
          json: async () => ({ ok: false, error: 'window_not_found' }),
        });
      }
      if (s.includes('/api/permissions/screen-recording')) {
        return Promise.resolve({
          ok: false,
          status: 500,
          json: async () => ({ ok: false, error: 'tcc_unavailable' }),
        });
      }
      if (s.includes('/api/revoke')) {
        return Promise.resolve({
          ok: false,
          status: 503,
          json: async () => ({ ok: false, error: 'driver_offline' }),
        });
      }
      if (s.includes('/api/frame')) {
        return Promise.resolve({ ok: false, status: 403 });
      }
      return Promise.resolve({ ok: false, status: 500 });
    },
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(elFocus.get('pip-focus').classList.contains('is-disabled'), false);
  assert.equal(elFocus.get('pip-focus').attrs['aria-disabled'], 'false');
  assert.equal(elFocus.get('pip-focus').dataset.tip, 'Focus App');

  // Rapid double click sends only 1 request and holds busy state until settled
  elFocus.get('pip-focus').dispatch('click');
  elFocus.get('pip-focus').dispatch('click');
  assert.equal(focusRequests.length, 1);
  assert.deepEqual(focusRequests[0], { pid: 42, windowId: 99 });
  assert.equal(elFocus.get('pip-focus').classList.contains('is-busy'), true);
  assert.equal(elFocus.get('pip-focus').attrs['aria-disabled'], 'true');

  resolveFocus({ ok: true, status: 200, json: async () => ({ ok: true }) });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(elFocus.get('pip-focus').classList.contains('is-busy'), false);
  assert.equal(elFocus.get('pip-focus').attrs['aria-disabled'], 'false');
  assert.equal(elFocus.get('pip-toast').textContent, 'Focused Calculator');
  assert.equal(elFocus.get('pip-toast').classList.contains('error'), false);

  // Focus failure surfaces error toast with .error class
  focusMode = 'error';
  elFocus.get('pip-focus').dispatch('click');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(elFocus.get('pip-toast').textContent, 'Focus failed: window_not_found');
  assert.equal(elFocus.get('pip-toast').classList.contains('error'), true);

  // Unlock GPU failure surfaces error toast instead of swallowing
  elFocus.get('pip-unlock-gpu').dispatch('click');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(elFocus.get('pip-toast').textContent, 'Failed to open settings: tcc_unavailable');
  assert.equal(elFocus.get('pip-toast').classList.contains('error'), true);

  // Armed Stop /api/revoke failure surfaces error toast instead of swallowing
  elFocus.get('pip-stop').dispatch('click'); // arm
  elFocus.get('pip-stop').dispatch('click'); // confirm
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(elFocus.get('pip-toast').textContent, 'Stop failed: driver_offline');
  assert.equal(elFocus.get('pip-toast').classList.contains('error'), true);

  // Frame 403 error before first bitmap updates #pip-empty with error class and permission hint
  const frameErrSandbox = createPipJsSandbox({
    platform: 'darwin',
    language: 'en',
    fetchImpl: async (url) => {
      const s = String(url);
      if (s.includes('/api/settings')) return { ok: true, status: 200, json: async () => ({ ok: true, settings: {} }) };
      if (s.includes('/api/state')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, pip: {}, windows: [{ pid: 42, windowId: 99, appName: 'Calculator' }] }) };
      }
      if (s.includes('/api/frame')) return { ok: false, status: 403 };
      return { ok: false, status: 500 };
    },
  });
  await new Promise((r) => setTimeout(r, 20));
  const frameTimer = frameErrSandbox.timers.find((tm) => !tm.cleared && tm.ms === 15);
  assert.ok(frameTimer, 'expected scheduled fetchFrame timer');
  frameTimer.fn();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(frameErrSandbox.elements.get('pip-empty').classList.contains('is-error'), true);
  assert.equal(frameErrSandbox.elements.get('pip-empty-text').textContent, 'Screen recording permission required');
});

test('pip.js clamps narrow-window (149x264) tooltips inside shell, syncs hitRegions with #pip-focus, and aligns dblclick zoom reset to 1.02', async () => {
  const nativeMsgs = [];
  const { sandbox: sb, elements: el } = createPipJsSandbox({
    platform: 'darwin',
    language: 'zh-CN',
    nativeHost: { postMessage: (msg) => nativeMsgs.push(msg) },
    fetchImpl: async (url) => {
      if (String(url).includes('/api/settings')) return { ok: true, status: 200, json: async () => ({ ok: true, settings: {} }) };
      if (String(url).includes('/api/state')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, pip: {}, windows: [{ pid: 42, windowId: 99, appName: '计算器' }] }) };
      }
      return { ok: false, status: 500 };
    },
  });
  await new Promise((r) => setTimeout(r, 20));

  // Simulate narrow 149x264 Calculator PiP: secondary buttons hidden (0x0), 6 primary buttons centered
  el.get('pip-shell').getBoundingClientRect = () => ({ left: 0, top: 0, width: 149, height: 264 });
  el.get('pip-pin').getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0 });
  el.get('pip-snap').getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0 });
  el.get('pip-focus').getBoundingClientRect = () => ({ left: 14.5, top: 232, width: 20, height: 22 });
  el.get('pip-expand').getBoundingClientRect = () => ({ left: 34.5, top: 232, width: 20, height: 22 });
  el.get('pip-pause').getBoundingClientRect = () => ({ left: 54.5, top: 232, width: 20, height: 22 });
  el.get('pip-record').getBoundingClientRect = () => ({ left: 74.5, top: 232, width: 20, height: 22 });
  el.get('pip-stop').getBoundingClientRect = () => ({ left: 94.5, top: 232, width: 20, height: 22 });
  el.get('pip-close').getBoundingClientRect = () => ({ left: 114.5, top: 232, width: 20, height: 22 });
  el.get('pip-resize-grip').getBoundingClientRect = () => ({ left: 127, top: 242, width: 22, height: 22 });
  el.get('pip-top-status').getBoundingClientRect = () => ({ left: 8, top: 8, width: 88, height: 18 });
  el.get('pip-zoom-badge').classList.add('hidden');
  el.get('pip-unlock-gpu').classList.add('hidden');
  el.get('pip-rec-badge').classList.add('hidden');

  nativeMsgs.length = 0;
  sb.__agyPipHover(true);

  const hitMsg = nativeMsgs.find((m) => m.action === 'setHitRegions');
  assert.ok(hitMsg, 'Hovering PiP must push setHitRegions to native host');
  assert.equal(hitMsg.pointer.length, 7, 'Narrow 149x264 mode must report all 6 visible primary buttons including #pip-focus and #pip-record plus clickable #pip-top-status');
  assert.equal(hitMsg.resize.length, 1);

  assert.equal(el.get('pip-focus').dataset.tipAlign, 'left', 'First visible button (#pip-focus) must left-align tooltip');
  assert.equal(el.get('pip-close').dataset.tipAlign, 'right', 'Last visible button (#pip-close) must right-align tooltip');
  assert.equal(el.get('pip-stop').dataset.tipAlign, 'center');

  // Ultra-narrow 110px window with armed #pip-stop ("再点确认") near right edge -> negative --tip-shift prevents right-edge clipping
  el.get('pip-shell').getBoundingClientRect = () => ({ left: 0, top: 0, width: 110, height: 220 });
  el.get('pip-stop').getBoundingClientRect = () => ({ left: 66, top: 190, width: 22, height: 22 });
  el.get('pip-close').getBoundingClientRect = () => ({ left: 88, top: 190, width: 22, height: 22 });
  el.get('pip-stop').dispatch('click'); // arm -> tip becomes "再点确认"
  const shiftVal = parseFloat(el.get('pip-stop').style.props['--tip-shift'] || '0');
  assert.ok(shiftVal < 0, `Expected negative --tip-shift to prevent right clipping on 110px window, got ${shiftVal}`);

  // Expanded wide window (360px): secondary buttons visible -> #pip-pin becomes left-aligned, #pip-focus becomes centered
  el.get('pip-shell').getBoundingClientRect = () => ({ left: 0, top: 0, width: 360, height: 240 });
  el.get('pip-pin').getBoundingClientRect = () => ({ left: 84, top: 204, width: 26, height: 26 });
  el.get('pip-snap').getBoundingClientRect = () => ({ left: 110, top: 204, width: 26, height: 26 });
  el.get('pip-focus').getBoundingClientRect = () => ({ left: 141, top: 204, width: 26, height: 26 });
  el.get('pip-expand').getBoundingClientRect = () => ({ left: 167, top: 204, width: 26, height: 26 });
  el.get('pip-pause').getBoundingClientRect = () => ({ left: 193, top: 204, width: 26, height: 26 });
  el.get('pip-stop').getBoundingClientRect = () => ({ left: 219, top: 204, width: 26, height: 26 });
  el.get('pip-close').getBoundingClientRect = () => ({ left: 245, top: 204, width: 26, height: 26 });
  sb.__agyPipSync({ expanded: true });
  assert.equal(el.get('pip-pin').dataset.tipAlign, 'left');
  assert.equal(el.get('pip-focus').dataset.tipAlign, 'center');
  assert.equal(el.get('pip-close').dataset.tipAlign, 'right');

  // Expanded wheel zoom > 1.02 + dblclick resets zoom to 100% without collapsing; second dblclick at 100% collapses
  el.get('pip-viewport').dispatch('wheel', { deltaY: -100, clientX: 180, clientY: 120 });
  assert.equal(el.get('pip-zoom-badge').classList.contains('hidden'), false);
  const expandMsgsBeforeDbl = nativeMsgs.filter((m) => m.action === 'setExpanded').length;
  el.get('pip-viewport').dispatch('dblclick');
  assert.equal(el.get('pip-zoom-badge').classList.contains('hidden'), true, 'dblclick while zoomed must reset zoom to 100%');
  assert.equal(
    nativeMsgs.filter((m) => m.action === 'setExpanded').length,
    expandMsgsBeforeDbl,
    'dblclick while zoomed must NOT collapse expanded PiP',
  );
  el.get('pip-viewport').dispatch('dblclick');
  assert.equal(
    nativeMsgs.filter((m) => m.action === 'setExpanded').length,
    expandMsgsBeforeDbl + 1,
    'dblclick at 100% zoom must toggle expand/restore',
  );

  // Verify dblclick threshold is aligned to 1.02 (not stale 1.05)
  const pipJsSrc = readFileSync(join(REPO_ROOT, 'src/sidecar/ui/pip.js'), 'utf8');
  assert.ok(pipJsSrc.includes('state.expanded && state.zoom > 1.02'));
  assert.equal(pipJsSrc.includes('state.zoom > 1.05'), false);
});

test('pip.js Smart Rescue switches #pip-focus on inVirtualDisplay, prevents double-submit, and handles move-to-main/display errors fail-closed', async () => {
  let virtualFlag = true;
  let moveMainMode = 'pending';
  let resolveMoveMain = null;
  let moveDisplayShouldFail = false;
  const apiCalls = [];

  const { sandbox: sb, elements: el } = createPipJsSandbox({
    platform: 'darwin',
    language: 'en',
    fetchImpl: (url, init = {}) => {
      const s = String(url);
      const body = init.body ? JSON.parse(init.body) : null;
      apiCalls.push({ url: s, body });
      if (s.includes('/api/settings')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, settings: {} }) });
      }
      if (s.includes('/api/state')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            pip: {},
            windows: [
              { pid: 42, windowId: 99, appName: 'Calculator', title: 'Calculator', inVirtualDisplay: virtualFlag },
            ],
          }),
        });
      }
      if (s.includes('/api/window/move-to-main')) {
        if (moveMainMode === 'pending') {
          return new Promise((resolve) => {
            resolveMoveMain = resolve;
          });
        }
        return Promise.resolve({
          ok: false,
          status: 500,
          json: async () => ({ ok: false, error: 'frame_failed' }),
        });
      }
      if (s.includes('/api/window/move-to-display')) {
        if (moveDisplayShouldFail) {
          return Promise.resolve({
            ok: false,
            status: 404,
            json: async () => ({ ok: false, code: 'NO_VIRTUAL_DISPLAY', error: 'No active virtual display found' }),
          });
        }
        virtualFlag = true;
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
      }
      if (s.includes('/api/window/bring-to-front')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
      }
      return Promise.resolve({ ok: false, status: 500 });
    },
  });

  await new Promise((r) => setTimeout(r, 20));
  assert.equal(el.get('pip-focus').classList.contains('is-rescue'), true);
  assert.equal(el.get('pip-focus').classList.contains('is-disabled'), false);
  assert.match(el.get('pip-focus-glyph').innerHTML, /<rect x="2" y="2\.8"/, 'inVirtualDisplay window must show SHARED.ICONS.toMain');
  assert.ok(el.get('pip-focus').dataset.tip.length > 0 && el.get('pip-focus').dataset.tip !== 'Focus App');

  // Double-click #pip-focus while in virtual display -> calls move-to-main once with focus: true & holds busy state
  el.get('pip-focus').dispatch('click');
  el.get('pip-focus').dispatch('click');
  const moveCalls = apiCalls.filter((c) => c.url.includes('/api/window/move-to-main'));
  assert.equal(moveCalls.length, 1);
  assert.deepEqual(moveCalls[0].body, { pid: 42, windowId: 99, focus: true });
  assert.equal(el.get('pip-focus').classList.contains('is-busy'), true);
  assert.equal(el.get('pip-focus').attrs['aria-disabled'], 'true');

  virtualFlag = false;
  resolveMoveMain({ ok: true, status: 200, json: async () => ({ ok: true }) });
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(el.get('pip-focus').classList.contains('is-busy'), false);
  assert.equal(el.get('pip-focus').classList.contains('is-rescue'), false);
  assert.match(el.get('pip-focus-glyph').innerHTML, /M6\.5 3\.5h6v6/, 'Rescued main-display window must restore SHARED.ICONS.focus');
  assert.equal(el.get('pip-focus').dataset.tip, 'Focus App');
  assert.equal(el.get('pip-toast').classList.contains('error'), false);

  // Clicking #pip-focus now calls bring-to-front (not move-to-main)
  el.get('pip-focus').dispatch('click');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(apiCalls.filter((c) => c.url.includes('/api/window/bring-to-front')).length, 1);

  // Context menu moveToDisplay failure surfaces fail-closed error toast
  moveDisplayShouldFail = true;
  sb.__agyPipMenuAction('moveToDisplay', { pid: 42, windowId: 99 });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(el.get('pip-toast').classList.contains('error'), true);
  assert.match(el.get('pip-toast').textContent, /No active virtual display/);

  // Context menu moveToDisplay success flips icon back to Smart Rescue toMain
  moveDisplayShouldFail = false;
  sb.__agyPipMenuAction('moveToDisplay', { pid: 42, windowId: 99 });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(el.get('pip-focus').classList.contains('is-rescue'), true);
  assert.equal(el.get('pip-toast').classList.contains('error'), false);

  // Move-to-main server error surfaces fail-closed error toast and preserves virtual state
  moveMainMode = 'error';
  el.get('pip-focus').dispatch('click');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(el.get('pip-toast').classList.contains('error'), true);
  assert.match(el.get('pip-toast').textContent, /frame_failed/);
  assert.equal(el.get('pip-focus').classList.contains('is-rescue'), true);
});

test('pip.js native NSMenu window switcher, right-click context menu, openSettings, and ghostMode persistence/sync work end-to-end', async () => {
  const nativeMsgs = [];
  const apiCalls = [];
  let activeTarget = { pid: 42, windowId: 99, appName: 'Calculator' };

  const { sandbox: sb, elements: el } = createPipJsSandbox({
    platform: 'darwin',
    language: 'en',
    nativeHost: { postMessage: (msg) => nativeMsgs.push(msg) },
    fetchImpl: async (url, init = {}) => {
      const s = String(url);
      const body = init.body ? JSON.parse(init.body) : null;
      apiCalls.push({ url: s, body });
      if (s.includes('/api/settings')) return { ok: true, status: 200, json: async () => ({ ok: true, settings: {} }) };
      if (s.includes('/api/state')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            pip: { activeTarget },
            windows: [
              { pid: 42, windowId: 99, appName: 'Calculator', title: 'Calculator', inVirtualDisplay: false },
              { pid: 77, windowId: 202, appName: 'Notes', title: 'Sprint Plan', inVirtualDisplay: true },
            ],
          }),
        };
      }
      if (s.includes('/api/pip/show')) {
        activeTarget = { pid: body.pid, windowId: body.windowId, appName: body.appName || '' };
        return { ok: true, status: 200, json: async () => ({ ok: true, shown: true }) };
      }
      if (s.includes('/api/host/open-settings')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, openedInHost: true }) };
      }
      return { ok: false, status: 500, json: async () => ({ ok: false }) };
    },
  });

  await new Promise((r) => setTimeout(r, 25));

  // Multiple windows show switcher caret on #pip-top-status
  assert.equal(el.get('pip-switcher-caret').classList.contains('hidden'), false);
  el.get('pip-top-status').getBoundingClientRect = () => ({ left: 8, top: 8, width: 96, height: 18 });

  // 1. Clicking #pip-top-status sends showWindowMenu payload with selected & virtual-display metadata
  nativeMsgs.length = 0;
  el.get('pip-top-status').dispatch('click');
  const winMenuMsg = nativeMsgs.find((m) => m.action === 'showWindowMenu');
  assert.ok(winMenuMsg, 'Clicking .pip-top-status must post showWindowMenu');
  assert.equal(winMenuMsg.items.length, 2);
  assert.equal(winMenuMsg.items[0].selected, true);
  assert.equal(winMenuMsg.items[0].inVirtualDisplay, false);
  assert.equal(winMenuMsg.items[1].selected, false);
  assert.equal(winMenuMsg.items[1].inVirtualDisplay, true);
  assert.equal(winMenuMsg.items[1].subtitle, 'Sprint Plan');
  assert.deepEqual({ ...winMenuMsg.anchorRect }, { x: 8, y: 8, width: 96, height: 18 });

  // 2. Selecting a window from NSMenu switches target immediately & persists via POST /api/pip/show
  nativeMsgs.length = 0;
  sb.__agyPipMenuAction('selectWindow', { pid: 77, windowId: 202 });
  await new Promise((r) => setTimeout(r, 25));
  assert.ok(nativeMsgs.some((m) => m.action === 'setTarget' && m.windowId === 202));
  const showCall = apiCalls.find((c) => c.url.includes('/api/pip/show'));
  assert.ok(showCall, 'selectWindow must persist target via POST /api/pip/show');
  assert.deepEqual(showCall.body, { pid: 77, windowId: 202, appName: 'Notes', manual: true });
  assert.equal(el.get('pip-focus').classList.contains('is-rescue'), true, 'Switching to virtual-display window must activate Smart Rescue');

  // 3. Right-click (contextmenu) on #pip-shell calls preventDefault and posts showContextMenu with full localized labels
  nativeMsgs.length = 0;
  let prevented = false;
  let stopped = false;
  el.get('pip-shell').dispatch('contextmenu', {
    preventDefault: () => { prevented = true; },
    stopPropagation: () => { stopped = true; },
  });
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  const ctxMsg = nativeMsgs.find((m) => m.action === 'showContextMenu');
  assert.ok(ctxMsg, 'Right-clicking PiP must post showContextMenu');
  assert.equal(ctxMsg.inVirtualDisplay, true);
  assert.equal(ctxMsg.ghostMode, false);
  assert.deepEqual({ ...ctxMsg.selected }, { pid: 77, windowId: 202 });
  for (const labelKey of [
    'switchWindow',
    'resetLayout',
    'snapCorner',
    'cornerTl',
    'cornerTr',
    'cornerBl',
    'cornerBr',
    'moveToMain',
    'moveToDisplay',
    'ghostMode',
    'openSettings',
    'noWindows',
  ]) {
    assert.ok(typeof ctxMsg.labels[labelKey] === 'string' && ctxMsg.labels[labelKey].length > 0, `Missing label ${labelKey}`);
  }

  // 4. __agyPipOpenContextMenu() works for native rightMouseDown forwarding
  nativeMsgs.length = 0;
  assert.equal(sb.__agyPipOpenContextMenu(), true);
  assert.equal(nativeMsgs.filter((m) => m.action === 'showContextMenu').length, 1);

  // 5. Ghost mode defaults OFF, syncs without echo when Swift drives it, persists to localStorage, and forwards JS toggle
  assert.equal(el.get('pip-shell').classList.contains('ghost-mode'), false);
  nativeMsgs.length = 0;
  sb.__agyPipMenuAction('toggleGhostMode', { enabled: true });
  assert.equal(el.get('pip-shell').classList.contains('ghost-mode'), true);
  assert.equal(sb.localStorage.getItem('agy_cu_pip_ghost_mode'), '1');
  assert.equal(nativeMsgs.some((m) => m.action === 'setGhostMode'), false, 'Swift-originated ghostMode must not echo setGhostMode');

  // Explicit toggle without payload flips state and informs Swift
  sb.__agyPipMenuAction('toggleGhostMode');
  assert.equal(el.get('pip-shell').classList.contains('ghost-mode'), false);
  assert.equal(sb.localStorage.getItem('agy_cu_pip_ghost_mode'), '0');
  assert.ok(nativeMsgs.some((m) => m.action === 'setGhostMode' && m.enabled === false));

  // __agyPipSync({ ghostMode: true }) syncs cleanly without echo
  nativeMsgs.length = 0;
  sb.__agyPipSync({ ghostMode: true });
  assert.equal(el.get('pip-shell').classList.contains('ghost-mode'), true);
  assert.equal(nativeMsgs.some((m) => m.action === 'setGhostMode'), false);

  // 6. openSettings calls POST /api/host/open-settings
  sb.__agyPipMenuAction('openSettings');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(apiCalls.filter((c) => c.url.includes('/api/host/open-settings')).length, 1);

  // 7. resetLayout resets zoom cleanly
  sb.__agyPipSync({ expanded: true });
  el.get('pip-viewport').dispatch('wheel', { deltaY: -100, clientX: 120, clientY: 90 });
  assert.equal(el.get('pip-zoom-badge').classList.contains('hidden'), false);
  sb.__agyPipMenuAction('resetLayout', { corner: 'top-left' });
  assert.equal(el.get('pip-zoom-badge').classList.contains('hidden'), true);
});

test('macos-pip.swift enforces native NSMenu safety, right-click forwarding, Ghost Opacity, programmaticMoveDepth snap/reset, and macOS 14 availability guard', () => {
  const swiftSrc = readFileSync(join(REPO_ROOT, 'src/pip/macos-pip.swift'), 'utf8');

  // 1. Right-click interception on both PipWebView and PipHoverContainerView + default WebKit menu suppression
  assert.ok(swiftSrc.includes('final class PipWebView: WKWebView'));
  assert.ok(swiftSrc.includes('override func rightMouseDown(with event: NSEvent)'));
  assert.ok(swiftSrc.includes('override func willOpenMenu(_ menu: NSMenu, with event: NSEvent)'));
  assert.ok(swiftSrc.includes('menu.removeAllItems()'));
  assert.ok(swiftSrc.includes('window.__agyPipOpenContextMenu'));

  // 2. Strong NSMenuDelegate / target-action ownership & safe deferred release
  assert.ok(swiftSrc.includes('private final class PipMenuBridge: NSObject, NSMenuDelegate'));
  assert.ok(swiftSrc.includes('private var activeMenu: NSMenu? = nil'));
  assert.ok(swiftSrc.includes('private var activeMenuBridge: PipMenuBridge? = nil'));
  assert.ok(swiftSrc.includes('menu.autoenablesItems = false'));

  // 3. isMenuOpen pauses hoverExitWatchdog and keeps alphaValue = 1.0, restoring cleanly after popUp/menuDidClose
  assert.ok(swiftSrc.includes('private var isMenuOpen: Bool = false'));
  assert.ok(swiftSrc.includes('if self.isUserDragging || self.isUserResizing || self.isMenuOpen { return }'));
  assert.ok(swiftSrc.includes('func menuDidClose(_ menu: NSMenu)'));
  assert.ok(swiftSrc.includes('endMenuSession()'));

  // 4. Ghost Mode defaults OFF, uses 0.55 resting alpha, persists via UserDefaults, restores 1.0 on hover/drag/resize/menu
  assert.ok(swiftSrc.includes('private static let ghostRestAlpha: CGFloat = 0.55'));
  assert.ok(swiftSrc.includes('private var ghostMode: Bool = false'));
  assert.ok(swiftSrc.includes('if pointerInsidePanel || isUserDragging || isUserResizing || isMenuOpen'));
  assert.ok(swiftSrc.includes('UserDefaults.standard.set(ghostMode, forKey: Self.ghostModeDefaultsKey)'));

  // 5. JSON-safe Swift -> JS bridge via JSONSerialization
  assert.ok(swiftSrc.includes('private func encodeJsonLiteral(_ obj: Any) -> String?'));
  assert.ok(swiftSrc.includes('window.__agyPipMenuAction && window.__agyPipMenuAction('));

  // 6. snapToCorner & resetLayout use animatePanelFrame (programmaticMoveDepth) and resetLayout restores lastConfiguredCorner (default top-left, never hardcoded bottom-right)
  const resetStart = swiftSrc.indexOf('private func resetLayout()');
  const resetEnd = swiftSrc.indexOf('private func activeScreenFrame()', resetStart);
  assert.ok(resetStart > 0 && resetEnd > resetStart);
  const resetBlock = swiftSrc.slice(resetStart, resetEnd);
  assert.equal(
    resetBlock.includes('"bottom-right"'),
    false,
    'resetLayout() must NOT hardcode "bottom-right"; it must restore lastConfiguredCorner (default top-left)',
  );
  assert.ok(resetBlock.includes('lastConfiguredCorner') && resetBlock.includes('"top-left"'));
  assert.ok(resetBlock.includes('lastCorner = corner'));
  assert.ok(resetBlock.includes('computeFrame(size: compactSize, corner: corner, anchorRect: lastAnchorRect)'));
  assert.ok(resetBlock.includes('dispatchMenuActionToJs("resetLayout", payload: ["corner": corner])'));
  assert.ok(resetBlock.includes('emit(["event": "resetLayout", "corner": corner])'));
  assert.ok(resetBlock.includes('animatePanelFrame('));

  // 7. macOS 14.0+ ScreenCaptureKit shadow guard preserved
  assert.ok(swiftSrc.includes('if #available(macOS 14.0, *)'));
  assert.ok(swiftSrc.includes('cfg.ignoreShadowsSingleWindow = true'));
  assert.ok(swiftSrc.includes('cfg.ignoreShadowsDisplay = true'));
});

test('macos-pip.swift implements thread-safe 60fps AVAssetWriter recording, resize scaling, auto-finalize, NDJSON protocol, and NSMenu item', () => {
  const swiftSrc = readFileSync(join(REPO_ROOT, 'src/pip/macos-pip.swift'), 'utf8');

  // 1. Native AVFoundation + CoreImage imports & dedicated serial recorder queue
  assert.ok(swiftSrc.includes('import AVFoundation'));
  assert.ok(swiftSrc.includes('import CoreImage'));
  assert.ok(swiftSrc.includes('final class WindowVideoRecorder'));
  assert.ok(swiftSrc.includes('DispatchQueue(label: "com.agy.pip.recorder"'));

  // 2. AVAssetWriter (.mp4, H.264, expectsMediaDataInRealTime, PixelBufferAdaptor, 32BGRA, even alignment, fragmented MP4)
  assert.ok(swiftSrc.includes('AVAssetWriter(outputURL: outputURL, fileType: .mp4)'));
  assert.ok(swiftSrc.includes('shouldOptimizeForNetworkUse = false'));
  assert.ok(swiftSrc.includes('movieFragmentInterval = CMTime(seconds: 2, preferredTimescale: 600)'));
  assert.ok(swiftSrc.includes('AVVideoCodecType.h264'));
  assert.ok(swiftSrc.includes('expectsMediaDataInRealTime = true'));
  assert.ok(swiftSrc.includes('AVAssetWriterInputPixelBufferAdaptor'));
  assert.ok(swiftSrc.includes('kCVPixelFormatType_32BGRA'));
  assert.ok(swiftSrc.includes('max(16, rawW & ~1)'));
  assert.ok(swiftSrc.includes('max(16, rawH & ~1)'));

  // 3. Non-blocking SCStream tap + backpressure + monotonic PTS + mid-recording resize CIContext scaling
  assert.ok(swiftSrc.includes('CMSampleBufferGetPresentationTimeStamp(sampleBuffer)'));
  assert.ok(swiftSrc.includes('recorder.append(pixelBuffer: pixelBuffer, presentationTime: pts)'));
  assert.ok(swiftSrc.includes('isReadyForMoreMediaData'));
  assert.ok(swiftSrc.includes('CMTimeCompare(presentationTime, lastFramePTS) <= 0'));
  assert.ok(swiftSrc.includes('CVPixelBufferPoolCreatePixelBuffer'));
  assert.ok(swiftSrc.includes('CIContext('));
  assert.ok(swiftSrc.includes('scalePixelBufferOnQueue('));

  // 4. Auto-finalize on stopRecording, hidePanel, stream stop(), quit, SIGTERM, applicationWillTerminate, and stdin EOF
  assert.ok(swiftSrc.includes('signal(SIGTERM, SIG_IGN)'));
  assert.ok(swiftSrc.includes('DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)'));
  assert.ok(swiftSrc.includes('func applicationWillTerminate(_ notification: Notification)'));
  assert.ok(swiftSrc.includes('stopRecordingSyncIfActive()'));
  assert.ok(swiftSrc.includes('videoRecorder?.stop(emitIfIdle: false)'));
  const hideStart = swiftSrc.indexOf('private func hidePanel(userInitiated: Bool)');
  const hideEnd = swiftSrc.indexOf('func userContentController(', hideStart);
  assert.ok(swiftSrc.slice(hideStart, hideEnd).includes('stopRecordingCommand(emitIfIdle: false)'));

  // 5. NDJSON commands & recordingState event contract
  assert.ok(swiftSrc.includes('case "startRecording":'));
  assert.ok(swiftSrc.includes('case "stopRecording":'));
  assert.ok(swiftSrc.includes('"event": "recordingState"'));
  assert.ok(swiftSrc.includes('"outputPath": outputPath'));
  assert.ok(swiftSrc.includes('"durationMs":'));
  assert.ok(swiftSrc.includes('"frameCount":'));
  assert.ok(swiftSrc.includes('"bytes":'));

  // 6. Native right-click NSMenu Start/Stop Recording item wired to __agyPipMenuAction("toggleRecording")
  assert.ok(swiftSrc.includes('body["recordingActive"] as? Bool'));
  assert.ok(swiftSrc.includes('lbl("stopRecording", "Stop Recording")'));
  assert.ok(swiftSrc.includes('lbl("startRecording", "Start Recording")'));
  assert.ok(swiftSrc.includes('dispatchMenuActionToJs("toggleRecording", payload: [:])'));

  // 7. macOS 14.0+ ScreenCaptureKit shadow guard remains intact
  assert.ok(swiftSrc.includes('if #available(macOS 14.0, *)'));
  assert.ok(swiftSrc.includes('cfg.ignoreShadowsSingleWindow = true'));
  assert.ok(swiftSrc.includes('cfg.ignoreShadowsDisplay = true'));
});

test('pip.js #pip-record handles macOS recording lifecycle, busy lock, live MM:SS badge, Finder reveal toast, NSMenu toggleRecording, and non-macOS disable', async () => {
  const apiCalls = [];
  const nativeMsgs = [];
  let resolveStart = null;
  let stopShouldFail = false;
  let revealShouldFail = false;
  let recordingState = { active: false, supported: true, outputPath: '', startedAt: 0, durationMs: 0, frameCount: 0, bytes: 0, error: null };

  const { sandbox: sb, elements: el, intervals } = createPipJsSandbox({
    platform: 'darwin',
    language: 'en',
    nativeHost: { postMessage: (msg) => nativeMsgs.push(msg) },
    fetchImpl: (url, init = {}) => {
      const s = String(url);
      const body = init.body ? JSON.parse(init.body) : null;
      apiCalls.push({ url: s, body });
      if (s.includes('/api/settings')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, settings: {} }) });
      }
      if (s.includes('/api/state')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            pip: {},
            recording: recordingState,
            windows: [{ pid: 42, windowId: 99, appName: 'Calculator', title: 'Calculator' }],
          }),
        });
      }
      if (s.includes('/api/recording/start')) {
        return new Promise((resolve) => {
          resolveStart = resolve;
        });
      }
      if (s.includes('/api/recording/stop')) {
        if (stopShouldFail) {
          return Promise.resolve({ ok: false, status: 500, json: async () => ({ ok: false, error: 'stop_timeout' }) });
        }
        recordingState = {
          active: false,
          supported: true,
          outputPath: '/tmp/AGY Computer Use/Calculator-20261204-120000.mp4',
          startedAt: Date.now() - 4000,
          durationMs: 4000,
          frameCount: 240,
          bytes: 512000,
          error: null,
        };
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, recording: recordingState }) });
      }
      if (s.includes('/api/recording/reveal')) {
        if (revealShouldFail) {
          return Promise.resolve({ ok: false, status: 403, json: async () => ({ ok: false, error: 'outside_recording_dir' }) });
        }
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
      }
      return Promise.resolve({ ok: false, status: 500, json: async () => ({ ok: false }) });
    },
  });

  await new Promise((r) => setTimeout(r, 25));
  assert.equal(el.get('pip-record').classList.contains('is-disabled'), false);
  assert.equal(el.get('pip-record').classList.contains('is-recording'), false);
  assert.equal(el.get('pip-rec-badge').classList.contains('hidden'), true);

  // 1. Rapid double-click on #pip-record fires only one POST /api/recording/start and holds busy guard
  el.get('pip-record').dispatch('click');
  el.get('pip-record').dispatch('click');
  const startCalls = apiCalls.filter((c) => c.url.includes('/api/recording/start'));
  assert.equal(startCalls.length, 1);
  assert.deepEqual(startCalls[0].body, { pid: 42, windowId: 99, appName: 'Calculator' });
  assert.equal(el.get('pip-record').classList.contains('is-busy'), true);
  assert.equal(el.get('pip-record').attrs['aria-disabled'], 'true');

  recordingState = {
    active: true,
    supported: true,
    outputPath: '/tmp/AGY Computer Use/Calculator-20261204-120000.mp4',
    startedAt: Date.now() - 65_000,
    durationMs: 0,
    frameCount: 0,
    bytes: 0,
    error: null,
  };
  resolveStart({ ok: true, status: 200, json: async () => ({ ok: true, recording: recordingState }) });
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(el.get('pip-record').classList.contains('is-busy'), false);
  assert.equal(el.get('pip-record').classList.contains('is-recording'), true);
  assert.equal(el.get('pip-shell').classList.contains('is-recording'), true);
  assert.equal(el.get('pip-rec-badge').classList.contains('hidden'), false);
  assert.equal(el.get('pip-rec-time').textContent, '01:05');

  // 2. Right-click context menu reports recordingActive: true and localized startRecording/stopRecording labels
  nativeMsgs.length = 0;
  assert.equal(sb.__agyPipOpenContextMenu(), true);
  const ctxMsg = nativeMsgs.find((m) => m.action === 'showContextMenu');
  assert.ok(ctxMsg);
  assert.equal(ctxMsg.recordingActive, true);
  assert.ok(typeof ctxMsg.labels.startRecording === 'string' && ctxMsg.labels.startRecording.length > 0);
  assert.ok(typeof ctxMsg.labels.stopRecording === 'string' && ctxMsg.labels.stopRecording.length > 0);

  // 3. Stop failure via NSMenu toggleRecording surfaces fail-closed error toast and stays recording
  stopShouldFail = true;
  sb.__agyPipMenuAction('toggleRecording', {});
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(el.get('pip-toast').classList.contains('error'), true);
  assert.match(el.get('pip-toast').textContent, /stop_timeout/);
  assert.equal(el.get('pip-record').classList.contains('is-recording'), true);

  // 4. Stop success via NSMenu toggleRecording stops badge timer and shows Reveal-in-Finder toast action button
  stopShouldFail = false;
  nativeMsgs.length = 0;
  sb.__agyPipMenuAction('toggleRecording', {});
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(el.get('pip-record').classList.contains('is-recording'), false);
  assert.equal(el.get('pip-rec-badge').classList.contains('hidden'), true);
  assert.equal(el.get('pip-toast').classList.contains('hidden'), false);
  assert.equal(el.get('pip-toast').classList.contains('has-action'), true);
  const recTickIntervals = intervals.filter((iv) => iv.ms === 500);
  assert.ok(recTickIntervals.length >= 1 && recTickIntervals.every((iv) => iv.cleared), 'Recording 500ms tick interval must be cleared on stop');

  const revealBtn = el.get('pip-toast').children.find((ch) => ch.className === 'pip-toast-action');
  assert.ok(revealBtn, 'Stopped recording toast must render clickable Reveal-in-Finder button');

  // Reveal failure surfaces fail-closed error toast
  revealShouldFail = true;
  revealBtn.dispatch('click');
  await new Promise((r) => setTimeout(r, 25));
  const revealCalls = apiCalls.filter((c) => c.url.includes('/api/recording/reveal'));
  assert.equal(revealCalls.length, 1);
  assert.deepEqual(revealCalls[0].body, { path: '/tmp/AGY Computer Use/Calculator-20261204-120000.mp4' });
  assert.equal(el.get('pip-toast').classList.contains('error'), true);
  assert.match(el.get('pip-toast').textContent, /outside_recording_dir/);

  // 5. Non-macOS platform disables #pip-record fail-closed with zero API call
  const winCalls = [];
  const { elements: elWin } = createPipJsSandbox({
    platform: 'win32',
    language: 'en',
    fetchImpl: async (url) => {
      winCalls.push(String(url));
      if (String(url).includes('/api/settings')) return { ok: true, status: 200, json: async () => ({ ok: true, settings: {} }) };
      if (String(url).includes('/api/state')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, pip: {}, recording: { active: false, supported: false }, windows: [] }) };
      }
      return { ok: false, status: 500, json: async () => ({ ok: false }) };
    },
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(elWin.get('pip-record').classList.contains('is-disabled'), true);
  assert.equal(elWin.get('pip-record').attrs['aria-disabled'], 'true');
  elWin.get('pip-record').dispatch('click');
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(winCalls.some((u) => u.includes('/api/recording/start')), false);
  assert.equal(elWin.get('pip-toast').classList.contains('error'), true);
});

test('pip.js connects EventSource /api/events for instant recording/cursor/pip updates, reconnects on error, and cleans up on beforeunload', async () => {
  const sseInstances = [];
  class FakeEventSource {
    constructor(url) {
      this.url = url;
      this.closed = false;
      this.listeners = new Map();
      sseInstances.push(this);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    emit(type, payload) {
      const ev = payload === undefined ? {} : { data: typeof payload === 'string' ? payload : JSON.stringify(payload) };
      for (const fn of this.listeners.get(type) || []) fn(ev);
    }
    close() {
      this.closed = true;
    }
  }

  const { sandbox: sb, elements: el, timers, intervals } = createPipJsSandbox({
    platform: 'darwin',
    language: 'en',
    EventSourceImpl: FakeEventSource,
    fetchImpl: async (url) => {
      if (String(url).includes('/api/settings')) return { ok: true, status: 200, json: async () => ({ ok: true, settings: {} }) };
      if (String(url).includes('/api/state')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            pip: {},
            windows: [{ pid: 42, windowId: 99, appName: 'Calculator' }],
          }),
        };
      }
      return { ok: false, status: 500, json: async () => ({ ok: false }) };
    },
  });

  await new Promise((r) => setTimeout(r, 20));
  assert.equal(sseInstances.length, 1);
  assert.equal(sseInstances[0].url, '/api/events?token=test-tok');

  // Instant SSE recording event activates recording UI without waiting for poll
  sseInstances[0].emit('connected', { ok: true });
  sseInstances[0].emit('recording', {
    active: true,
    supported: true,
    outputPath: '/tmp/AGY Computer Use/Calc.mp4',
    startedAt: Date.now() - 12_000,
    durationMs: 12_000,
    frameCount: 600,
    bytes: 0,
    error: null,
  });
  assert.equal(el.get('pip-record').classList.contains('is-recording'), true);
  assert.equal(el.get('pip-rec-badge').classList.contains('hidden'), false);
  assert.equal(el.get('pip-rec-time').textContent, '00:12');

  // Instant SSE cursor envelope from a DIFFERENT window must be ignored (session/window isolation)
  sseInstances[0].emit('cursor', {
    pid: 9999,
    windowId: 8888,
    cursor: {
      seq: 10,
      nx: 0.2,
      ny: 0.2,
      action: 'click',
      button: 'left',
      sourceWidth: 230,
      sourceHeight: 408,
      ts: Date.now(),
    },
  });
  assert.equal(el.get('pip-agent-cursor').classList.contains('visible'), false, 'Mismatched pid/windowId SSE cursor envelope must be ignored');

  // Instant SSE cursor envelope matching selected window unwraps payload.cursor and renders virtual cursor
  sseInstances[0].emit('cursor', {
    pid: 42,
    windowId: 99,
    cursor: {
      seq: 11,
      nx: 0.5,
      ny: 0.5,
      action: 'click',
      button: 'left',
      sourceWidth: 230,
      sourceHeight: 408,
      ts: Date.now(),
    },
  });
  assert.equal(el.get('pip-agent-cursor').classList.contains('visible'), true);

  // Instant SSE pip event updates pinned state
  sseInstances[0].emit('pip', { pinned: true });
  assert.equal(el.get('pip-pin').classList.contains('active'), true);

  // SSE error closes socket and schedules backoff reconnect
  sseInstances[0].emit('error');
  assert.equal(sseInstances[0].closed, true);
  const reconnectTimer = timers.find((tm) => !tm.cleared && tm.ms === 1500);
  assert.ok(reconnectTimer, 'SSE error must schedule backoff reconnect timer');
  reconnectTimer.fn();
  assert.equal(sseInstances.length, 2);
  assert.equal(sseInstances[1].closed, false);

  // beforeunload cleanly closes active EventSource and clears all active intervals
  sb.dispatchWindowEvent('beforeunload');
  assert.equal(sseInstances[1].closed, true);
  assert.ok(intervals.every((iv) => iv.cleared), 'beforeunload must clear both recording tick and state poll intervals');
});

test('macos-pip.swift P1-1 hardens recording lifecycle: queueDepth>=6, focus-loss keep-alive, paused feed, static seed/tail, fail-closed stream errors, and target-switch finalize', () => {
  const swiftSrc = readFileSync(join(REPO_ROOT, 'src/pip/macos-pip.swift'), 'utf8');

  // 1. Pool headroom: SCStreamConfiguration.queueDepth >= 6 & macOS 14 shadow suppression preserved
  const qdMatch = swiftSrc.match(/cfg\.queueDepth\s*=\s*(\d+)/);
  assert.ok(qdMatch && Number(qdMatch[1]) >= 6, `Expected cfg.queueDepth >= 6, got ${qdMatch?.[0]}`);
  assert.ok(
    swiftSrc.includes('if #available(macOS 14.0, *)') &&
      swiftSrc.includes('cfg.ignoreShadowsSingleWindow = true') &&
      swiftSrc.includes('cfg.ignoreShadowsDisplay = true'),
  );

  // 2. Focus-loss & non-interactive hide keep-alive while recording
  const hostVisStart = swiftSrc.indexOf('private func syncHostActivationVisibility()');
  const hostVisEnd = swiftSrc.indexOf('func applicationDidFinishLaunching(', hostVisStart);
  const hostVisBlock = swiftSrc.slice(hostVisStart, hostVisEnd);
  assert.ok(
    hostVisBlock.includes('let recordingAlive = isRecorderActive()') &&
      hostVisBlock.includes('if !recordingAlive {\n                stopNativeStream()'),
    'syncHostActivationVisibility must keep SCStream alive on focus loss when recording is active',
  );

  const syncStreamStart = swiftSrc.indexOf('private func syncNativeStream(');
  const syncStreamEnd = swiftSrc.indexOf('private func stopNativeStream(', syncStreamStart);
  const syncStreamBlock = swiftSrc.slice(syncStreamStart, syncStreamEnd);
  assert.ok(
    syncStreamBlock.includes('let keepAliveForRecording = forceForRecording || isRecorderActive()') &&
      syncStreamBlock.includes('(panel.isVisible || keepAliveForRecording)'),
    'syncNativeStream must keep SCStream alive while recording even when panel is temporarily hidden',
  );

  const hideStart = swiftSrc.indexOf('private func hidePanel(userInitiated: Bool)');
  const hideEnd = swiftSrc.indexOf('func userContentController(', hideStart);
  const hideBlock = swiftSrc.slice(hideStart, hideEnd);
  assert.ok(
    hideBlock.includes('let keepRecordingAlive = !userInitiated && isRecorderActive()') &&
      hideBlock.includes('if userInitiated {\n            stopRecordingCommand(emitIfIdle: false)') &&
      hideBlock.includes('if !keepRecordingAlive {\n            stopNativeStream()'),
    'hidePanel must stop recording on userInitiated close while keeping recording alive on non-interactive hide',
  );

  // Background stream cleanup / preview tier restoration once recording ends
  assert.ok(
    swiftSrc.includes('if !active && (wasRecording || hadRecordingOverride || !self.logicallyVisible || !self.panel.isVisible)') &&
      swiftSrc.includes('self.syncNativeStream()'),
    'recorder.onStateChange must restore preview stream or release background SCStream once recording finishes',
  );

  // 3. Paused preview still feeds active videoRecorder without updating visual layer
  const didOutputStart = swiftSrc.indexOf('func stream(_ stream: SCStream, didOutputSampleBuffer');
  const didStopStart = swiftSrc.indexOf('func stream(_ stream: SCStream, didStopWithError', didOutputStart);
  const didOutputBlock = swiftSrc.slice(didOutputStart, didStopStart);
  assert.ok(
    didOutputBlock.includes('recordingNow = videoRecorder?.isRecording ?? false') &&
      didOutputBlock.includes('let allowPreviewVisual = !(snap.paused && snap.deliveredFirstFrame)') &&
      didOutputBlock.includes('(allowPreviewVisual || recordingNow)'),
    'didOutputSampleBuffer must accept .complete frames while paused if videoRecorder.isRecording',
  );
  const appendIdx = didOutputBlock.indexOf('recorder.append(pixelBuffer: pixelBuffer, presentationTime: pts)');
  const skipVisualIdx = didOutputBlock.indexOf('if !allowPreviewVisual {');
  assert.ok(
    appendIdx > 0 && skipVisualIdx > appendIdx,
    'didOutputSampleBuffer must forward frames to videoRecorder BEFORE returning for paused visual preview',
  );

  // 4. Static-window frame 0 seed + single-frame tail on stop + cleanup on stream stop
  assert.ok(
    swiftSrc.includes('private var lastCapturedPixelBuffer: CVPixelBuffer? = nil') &&
      swiftSrc.includes('func latestCapturedPixelBuffer(for windowId: CGWindowID) -> CVPixelBuffer?') &&
      swiftSrc.includes('clearCapturedFrameLocked()'),
    'NativeWindowStreamer must retain and safely clear lastCapturedPixelBuffer per window',
  );
  assert.ok(
    swiftSrc.includes('seedPixelBuffer: CVPixelBuffer? = nil') &&
      swiftSrc.includes('let seedPTS = CMClockGetTime(CMClockGetHostTimeClock())') &&
      swiftSrc.includes('self.processFrameOnQueue(pixelBuffer: seed, presentationTime: seedPTS)'),
    'WindowVideoRecorder.start must immediately seed frame 0 at host clock when lastCapturedPixelBuffer exists',
  );
  assert.ok(
    swiftSrc.includes('lastWrittenPixelBuffer = (frameCount == 1) ? bufferToAppend : nil') &&
      swiftSrc.includes('frameCount == 1') &&
      swiftSrc.includes('CMTime(seconds: 0.25, preferredTimescale: 600)') &&
      swiftSrc.includes('activeSession.append(tailBuffer, withPresentationTime: tailPTS)'),
    'WindowVideoRecorder.stopOnQueue must append duplicate tail frame with >=0.25s offset for 1-frame static recordings',
  );

  // 5. Fail-closed startRecordingCommand + animated targetFrame preservation + stream-error recorder abort
  const startRecStart = swiftSrc.indexOf('private func startRecordingCommand(');
  const stopRecStart = swiftSrc.indexOf('private func stopRecordingCommand(', startRecStart);
  const startRecBlock = swiftSrc.slice(startRecStart, stopRecStart);
  assert.ok(
    startRecBlock.includes('let targetWid = requestedWindowId > 0 ? requestedWindowId : currentWindowId') &&
      startRecBlock.includes('targetFrame: pendingAnimatedFrame') &&
      startRecBlock.includes('forceForRecording: true') &&
      startRecBlock.includes('guard streamer.isStreamingOrStarting(windowId: targetWid) else') &&
      startRecBlock.includes('emitRecordingError("stream_not_active", outputPath: outputPath)') &&
      startRecBlock.includes('let seedBuffer = streamer.latestCapturedPixelBuffer(for: targetWid)'),
    'startRecordingCommand must honor windowId, preserve pendingAnimatedFrame, force stream for recording, fail-closed when stream cannot start, and pass seedBuffer',
  );
  assert.ok(
    swiftSrc.includes('var onStreamError: ((String) -> Void)?') &&
      swiftSrc.includes('rec.fail(error: reason)') &&
      swiftSrc.includes('self.onStreamError?(errReason)') &&
      swiftSrc.includes('self.onStreamError?("stream_output_failed:') &&
      swiftSrc.includes('self.onStreamError?("stream_start_failed:') &&
      swiftSrc.includes('func fail(error reason: String)'),
    'NativeWindowStreamer failure paths must abort active WindowVideoRecorder via onStreamError -> fail(error:)',
  );

  // 6. Target-switch mid-recording auto-finalizes BEFORE switching currentWindowId / SCStream
  const showBlock = swiftSrc.slice(swiftSrc.indexOf('case "show":'), swiftSrc.indexOf('case "config":'));
  const targetBlock = swiftSrc.slice(swiftSrc.indexOf('case "target":'), swiftSrc.indexOf('case "hide":'));
  const setTargetBlock = swiftSrc.slice(swiftSrc.indexOf('case "setTarget":'), swiftSrc.indexOf('case "setHitRegions":'));
  for (const [label, block] of [
    ['cmd:show', showBlock],
    ['cmd:target', targetBlock],
    ['action:setTarget', setTargetBlock],
  ]) {
    const finIdx = block.indexOf('finalizeRecordingBeforeTargetSwitch(nextWindowId: wid)');
    const setIdx = block.indexOf('currentWindowId = wid');
    assert.ok(
      finIdx > 0 && setIdx > finIdx,
      `${label} must finalize active recording before mutating currentWindowId`,
    );
  }
  assert.ok(
    showBlock.includes('let recordingAlive = isRecorderActive()') &&
      showBlock.includes('if !recordingAlive {\n                    stopNativeStream()'),
    'cmd:show inactive-host branch must not stop SCStream while recording is active',
  );
  // Late final recordingState preservation when stopSync times out (exactly-once handoff via SyncStopWaitState)
  assert.ok(
    swiftSrc.includes('private final class SyncStopWaitState') &&
      swiftSrc.includes('let callerTimedOut = waitState.complete(with: ev)') &&
      swiftSrc.includes('if callerTimedOut && !notifyCallback && !alreadyStopping') &&
      swiftSrc.includes('self?.notifyState(ev)'),
    'stopSync(notifyCallback: false) must still emit late final recordingState (path/bytes) if wait times out',
  );
});

test('pip.js P2-4 deduplicates virtual cursor via SHARED.createVirtualCursorOverlay, preserves 0x0 seq, tracks zoom/pan, and clears on window switch', async () => {
  const pipJsSrc = readFileSync(join(REPO_ROOT, 'src/sidecar/ui/pip.js'), 'utf8');

  // 1. Source contract: delegates to SHARED.createVirtualCursorOverlay, zero duplicate overlay code, classic IIFE, clean hygiene
  assert.ok(pipJsSrc.includes('SHARED.createVirtualCursorOverlay('), 'pip.js must instantiate SHARED.createVirtualCursorOverlay');
  assert.equal(pipJsSrc.includes('function mapNormalizedCursorPoint'), false, 'duplicate mapNormalizedCursorPoint must be removed');
  assert.equal(pipJsSrc.includes('let lastAgentCursorSeq'), false, 'duplicate lastAgentCursorSeq must be removed');
  assert.equal(pipJsSrc.includes('let agentCursorFadeTimer'), false, 'duplicate timer state must be removed');
  assert.doesNotMatch(pipJsSrc, /^\s*(import|export)\s+/m, 'pip.js must remain a classic IIFE with zero ES module syntax');
  assert.equal(pipJsSrc.includes('/Users/lu'), false);
  assert.equal(pipJsSrc.includes('Powertools'), false);

  // 2. 0x0 viewport MUST NOT swallow seq: re-sending exact same seq once viewport lays out renders cleanly!
  const rafQueue = [];
  const { sandbox: sb, elements: el } = createPipJsSandbox({
    platform: 'darwin',
    requestAnimationFrameImpl: (cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    },
    fetchImpl: async (url) => {
      if (String(url).includes('/api/settings')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, settings: { pipVirtualCursor: true } }) };
      }
      if (String(url).includes('/api/state')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            pip: {},
            windows: [
              { pid: 42, windowId: 99, appName: 'Calculator', title: 'Calculator' },
              { pid: 77, windowId: 202, appName: 'Notes', title: 'Notes' },
            ],
          }),
        };
      }
      if (String(url).includes('/api/pip/show')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, shown: true }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });
  await new Promise((r) => setTimeout(r, 20));

  // Verify existing pip.html cursor nodes received .vcursor-* adapter classes without creating duplicates
  assert.equal(el.get('pip-agent-cursor').classList.contains('vcursor-pointer'), true);
  assert.equal(el.get('pip-agent-ripple').classList.contains('vcursor-ripple'), true);
  assert.equal(el.get('pip-agent-trail').classList.contains('vcursor-trail'), true);
  assert.equal(el.get('pip-agent-trail-line').classList.contains('vcursor-trail-line'), true);
  assert.equal(el.get('pip-agent-cursor-layer').children.length, 0, 'must reuse existing pip.html DOM nodes without duplicating');

  // Collapse viewport to 0x0 and dispatch seq=42 -> must NOT render AND must NOT advance internal lastSeq
  el.get('pip-viewport').getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0 });
  const eventSeq42 = {
    seq: 42,
    nx: 0.5,
    ny: 0.5,
    action: 'click',
    button: 'left',
    sourceWidth: 230,
    sourceHeight: 408,
    ts: Date.now(),
  };
  sb.__agyPipCursor(eventSeq42);
  assert.equal(el.get('pip-agent-cursor').classList.contains('visible'), false, '0x0 viewport must skip rendering');

  // Restore real 276x184 viewport and replay EXACT same seq=42 -> must now render cleanly!
  el.get('pip-viewport').getBoundingClientRect = () => ({ left: 0, top: 0, width: 276, height: 184 });
  sb.__agyPipCursor({ ...eventSeq42, ts: Date.now() });
  assert.equal(el.get('pip-agent-cursor').classList.contains('visible'), true, 'replaying seq=42 after 0x0 must succeed');
  assert.equal(el.get('pip-agent-cursor').style.transform, 'translate3d(138px, 92px, 0)');

  // 3. Expanded wheel zoom repositions cursor cleanly via getTransform()
  sb.__agyPipSync({ expanded: true });
  sb.__agyPipCursor({
    seq: 43,
    nx: 0.25,
    ny: 0.25,
    action: 'click',
    sourceWidth: 276,
    sourceHeight: 184,
    ts: Date.now(),
  });
  const beforeZoomTransform = el.get('pip-agent-cursor').style.transform;
  assert.equal(beforeZoomTransform, 'translate3d(69px, 46px, 0)');
  el.get('pip-viewport').dispatch('wheel', { deltaY: -100, clientX: 138, clientY: 92 });
  const afterZoomTransform = el.get('pip-agent-cursor').style.transform;
  assert.notEqual(afterZoomTransform, beforeZoomTransform, 'zooming expanded PiP must reposition active virtual cursor');

  // 4. Switching target window instantly clears cursor & resets seq so lower seq on new window renders cleanly
  sb.__agyPipMenuAction('selectWindow', { pid: 77, windowId: 202 });
  assert.equal(el.get('pip-agent-cursor').classList.contains('visible'), false, 'window switch must immediately clear old cursor');
  sb.__agyPipCursor({
    seq: 1,
    nx: 0.5,
    ny: 0.5,
    action: 'click',
    sourceWidth: 276,
    sourceHeight: 184,
    ts: Date.now(),
  });
  assert.equal(el.get('pip-agent-cursor').classList.contains('visible'), true, 'resetSeq on window switch must allow fresh seq=1');

  // 5. Hiding panel immediately clears cursor
  sb.__agyPipSync({ hidden: true });
  assert.equal(el.get('pip-agent-cursor').classList.contains('visible'), false, 'hiding PiP must immediately clear cursor');
});

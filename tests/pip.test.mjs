import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { createMcpFilterProxy } from '../src/mcp/proxy.mjs';
import { computePipDimensions, createPipManager } from '../src/pip/manager.mjs';
import {
  clearRuntimeEndpoint,
  extractActivityFromToolCall,
  notifySidecarActivity,
  readRuntimeEndpoint,
  writeRuntimeEndpoint,
} from '../src/pip/runtime-bridge.mjs';
import { createSettingsStore } from '../src/shared/settings.mjs';
import { createLivePaneServer } from '../src/sidecar/server.mjs';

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

test('computePipDimensions adapts to portrait and landscape bounds across presets', () => {
  const portrait = computePipDimensions('medium', { width: 230, height: 320 });
  assert.ok(portrait.height > portrait.width, 'portrait bounds should produce tall PiP');
  assert.ok(portrait.width >= 210 && portrait.height === 350);

  const landscape = computePipDimensions('compact', { width: 1440, height: 900 });
  assert.equal(landscape.width, 320);
  assert.ok(landscape.height >= 185 && landscape.height <= 250);

  const fallback = computePipDimensions('large', null);
  assert.deepEqual(fallback, { width: 460, height: 310 });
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
      { tool: 'click', pid: 123, windowId: 456, app: '', session: 's1', ended: false },
    );
    assert.deepEqual(extractActivityFromToolCall('end_session', { session: 's1' }), {
      tool: 'end_session',
      session: 's1',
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

    // 1. Auto-pops on first activity
    const r1 = await mgr.reportActivity({ tool: 'click', pid: 100, windowId: 200, app: 'Calculator', session: 'runA' });
    assert.equal(r1.autoPopped, true);
    assert.equal(mgr.getStatus().visible, true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].cmd, 'show');
    assert.equal(sent[0].url, 'http://127.0.0.1:55555/pip?token=adm');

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

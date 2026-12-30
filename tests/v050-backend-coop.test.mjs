import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { CuaError } from '../src/cua/bridge.mjs';
import {
  DESKTOP_BROWSER_TOOLS,
  DESKTOP_CORE_TOOLS,
  MINIMAL_TOOLS,
} from '../src/mcp/profiles.mjs';
import {
  ANNOTATE_SCREEN_TOOL,
  WAIT_FOR_USER_STEP_TOOL,
  createMcpFilterProxy,
} from '../src/mcp/proxy.mjs';
import {
  notifySidecarActivity,
  writeRuntimeEndpoint,
} from '../src/pip/runtime-bridge.mjs';
import { PLUGIN_VERSION, SESSION_LABEL } from '../src/shared/constants.mjs';
import { DEFAULT_SETTINGS, createSettingsStore } from '../src/shared/settings.mjs';
import { MAX_TAKEOVER_LOG } from '../src/sidecar/coop.mjs';
import { createLivePaneServer } from '../src/sidecar/server.mjs';
import {
  createCoopWatchdog,
  detectBlockingDialog,
} from '../src/sidecar/watchdog.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');

function makeTempDir() {
  return mkdtempSync(join(tmpdir(), 'agy-v050-backend-'));
}

function createFakeUpstream(onMessage) {
  const proc = new EventEmitter();
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.killed = false;
  proc.kill = () => {
    proc.killed = true;
    proc.emit('exit', 0, null);
  };
  let buf = '';
  proc.stdin.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let nl = buf.indexOf('\n');
    while (nl !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) onMessage(JSON.parse(line), proc);
      nl = buf.indexOf('\n');
    }
  });
  return proc;
}

function createRpcClient(proxyOptions = {}) {
  const inStream = new PassThrough();
  const outStream = new PassThrough();
  const errStream = new PassThrough();
  const waiters = new Map();
  let buf = '';
  let nextId = 1;

  outStream.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let nl = buf.indexOf('\n');
    while (nl !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) {
        const msg = JSON.parse(line);
        if (msg.id !== undefined && msg.method === undefined && waiters.has(msg.id)) {
          const resolveFn = waiters.get(msg.id);
          waiters.delete(msg.id);
          resolveFn(msg);
        }
      }
      nl = buf.indexOf('\n');
    }
  });

  const proxy = createMcpFilterProxy({
    inStream,
    outStream,
    errStream,
    settingsPollIntervalMs: 0,
    ...proxyOptions,
  });

  const send = (method, params = {}) =>
    new Promise((resolveFn) => {
      const id = nextId++;
      waiters.set(id, resolveFn);
      inStream.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  const sendWithId = (id, method, params = {}) =>
    new Promise((resolveFn) => {
      waiters.set(id, resolveFn);
      inStream.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  const notify = (method, params = {}) => {
    inStream.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  };

  return {
    proxy,
    send,
    sendWithId,
    notify,
    close: () => proxy.close(),
  };
}

function createMockServerDeps({
  windows = [
    {
      pid: 700,
      windowId: 800,
      appName: 'Notes',
      title: 'Meeting Notes',
      bounds: { x: 0, y: 33, width: 1728, height: 1003 },
      inVirtualDisplay: false,
      displayId: 1,
      isHostApp: false,
    },
  ],
  upstreamTools = null,
  onCallTool = null,
} = {}) {
  const bridgeCalls = [];
  const currentWindows = [...windows];
  const toolList =
    upstreamTools ||
    [
      ...DESKTOP_CORE_TOOLS.filter((n) => n !== 'annotate_screen' && n !== 'wait_for_user_step'),
      ...DESKTOP_BROWSER_TOOLS.filter((n) => !DESKTOP_CORE_TOOLS.includes(n)),
    ].map((name) => ({
      name,
      description: `Upstream tool ${name}`,
      inputSchema: { type: 'object', properties: {} },
    }));

  const bridge = {
    getStatus: () => ({ connected: true, binaryPath: '/fake/cua-driver' }),
    listTools: async () => toolList,
    callTool: async (name, args) => {
      bridgeCalls.push({ name, args });
      if (typeof onCallTool === 'function') {
        const custom = await onCallTool(name, args);
        if (custom !== undefined) return custom;
      }
      if (name === 'get_window_state') {
        return {
          structuredContent: {
            screenshot_width: 1366,
            screenshot_height: 793,
            window_bounds: { x: 0, y: 33, width: 1728, height: 1003 },
            ui_tree_revision: 1,
            window_title: 'Meeting Notes',
            tree_markdown: '- [0] AXButton "Continue"',
          },
        };
      }
      return { structuredContent: { ok: true, tool: name, args } };
    },
    runCli: async () => ({ stdout: '0.73.0', stderr: '', exitCode: 0 }),
    destroy: () => {},
  };

  const discovery = {
    getSnapshot: async () => ({
      windows: currentWindows.map((w) => ({ ...w })),
      displays: [],
      displaysKnown: true,
      sessions: [],
      permissions: { accessibility: true, screenRecording: true },
    }),
    invalidate: () => {},
    invalidateWindows: () => {},
  };

  let captureCleared = 0;
  const capture = {
    getStats: () => ({ hits: 0, misses: 0 }),
    clearCache: () => {
      captureCleared += 1;
    },
  };

  return {
    bridge,
    discovery,
    capture,
    bridgeCalls,
    currentWindows,
    getCaptureCleared: () => captureCleared,
  };
}

test('1. v0.8.0+ profiles (37/40/18), Watchdog settings bounds, version lockstep & strict Viewer isolation', async () => {
  assert.equal(DESKTOP_CORE_TOOLS.length, 37);
  assert.equal(DESKTOP_BROWSER_TOOLS.length, 40);
  assert.equal(MINIMAL_TOOLS.length, 18);
  assert.ok(DESKTOP_CORE_TOOLS.includes('wait_for_user_step'));
  assert.ok(DESKTOP_BROWSER_TOOLS.includes('wait_for_user_step'));
  assert.ok(MINIMAL_TOOLS.includes('wait_for_user_step'));
  assert.equal(WAIT_FOR_USER_STEP_TOOL.name, 'wait_for_user_step');
  assert.equal(ANNOTATE_SCREEN_TOOL.name, 'annotate_screen');

  // Backend/manifest version lockstep matches package.json
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
  const manifest = JSON.parse(readFileSync(join(REPO_ROOT, 'plugin.json'), 'utf8'));
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.equal(manifest.version, pkg.version);
  assert.equal(PLUGIN_VERSION, pkg.version);

  const dir = makeTempDir();
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  const deps = createMockServerDeps();
  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm-v050',
    viewerToken: 'vwr-v050',
    settingsStore,
    bridge: deps.bridge,
    discovery: deps.discovery,
    capture: deps.capture,
    enablePipManager: false,
    enableAutoUpdateCheck: false,
    enableWatchdog: false,
    disableHostPreload: true,
  });

  try {
    // Watchdog defaults + clamping 10..120
    const def = settingsStore.get();
    assert.equal(DEFAULT_SETTINGS.watchdogEnabled, true);
    assert.equal(DEFAULT_SETTINGS.watchdogStallSec, 25);
    assert.equal(def.watchdogEnabled, true);
    assert.equal(def.watchdogStallSec, 25);

    const low = settingsStore.update({ watchdogEnabled: false, watchdogStallSec: 3 });
    assert.equal(low.watchdogEnabled, false);
    assert.equal(low.watchdogStallSec, 10);

    const high = settingsStore.update({ watchdogEnabled: true, watchdogStallSec: 999 });
    assert.equal(high.watchdogEnabled, true);
    assert.equal(high.watchdogStallSec, 120);

    // Admin /api/settings + /api/diagnostics -> 40 tools total (38 upstream + 2 synthetic), 37 desktop enabled
    const adminSet = await fetch(`${srv.origin}/api/settings`, {
      headers: { 'X-Sidecar-Token': 'adm-v050' },
    }).then((r) => r.json());
    assert.equal(adminSet.toolsCatalog.length, 40);
    assert.ok(adminSet.toolsCatalog.some((t) => t.name === 'annotate_screen'));
    assert.ok(adminSet.toolsCatalog.some((t) => t.name === 'wait_for_user_step'));

    const diag = await fetch(`${srv.origin}/api/diagnostics`, {
      headers: { 'X-Sidecar-Token': 'adm-v050' },
    }).then((r) => r.json());
    assert.equal(diag.policySummary.totalCount, 40);
    assert.equal(diag.policySummary.enabledCount, 37);

    // Viewer isolation: /api/settings strips watchdog fields, /api/state omits coop
    const viewerSet = await fetch(`${srv.origin}/api/settings`, {
      headers: { 'X-Sidecar-Token': 'vwr-v050' },
    }).then((r) => r.json());
    assert.equal('watchdogEnabled' in viewerSet.settings, false);
    assert.equal('watchdogStallSec' in viewerSet.settings, false);

    const viewerState = await fetch(`${srv.origin}/api/state`, {
      headers: { 'X-Sidecar-Token': 'vwr-v050' },
    }).then((r) => r.json());
    assert.equal('coop' in viewerState, false);

    // All new v0.5.0 POST routes strictly reject Viewer with 403 READ_ONLY_SCOPE
    for (const [route, payload] of [
      ['/api/coop/step/wait', { instruction: 'Click Continue' }],
      ['/api/coop/step/resolve', { id: 'gs_1', action: 'next' }],
      ['/api/coop/watchdog/dismiss', { id: 'wd_1' }],
      ['/api/takeover/handback', { note: 'done' }],
    ]) {
      const res = await fetch(`${srv.origin}${route}`, {
        method: 'POST',
        headers: { 'X-Sidecar-Token': 'vwr-v050', 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      assert.equal(res.status, 403, `${route} must return 403 for Viewer`);
      const body = await res.json();
      assert.equal(body.code, 'READ_ONLY_SCOPE');
    }
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('2. M1 wait_for_user_step: auto window_changed, manual next/skip/cancel (clearing annotations), timeout & never forwarded upstream', async () => {
  const dir = makeTempDir();
  const runtimeFilePath = join(dir, 'runtime.json');
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });

  let snapshotCalls = 0;
  let stateMode = 'change_on_second';
  const deps = createMockServerDeps({
    onCallTool: (name) => {
      if (name === 'get_window_state') {
        snapshotCalls += 1;
        if (stateMode === 'change_on_second' && snapshotCalls >= 2) {
          return {
            structuredContent: {
              ui_tree_revision: 2,
              window_title: 'Settings — Saved',
              tree_markdown: '- [0] AXStaticText "Saved successfully"',
            },
          };
        }
        return {
          structuredContent: {
            ui_tree_revision: 1,
            window_title: 'Settings',
            tree_markdown: '- [0] AXButton "Save"',
          },
        };
      }
      return undefined;
    },
  });

  const pipShowCalls = [];
  let clearAnnotationCalls = 0;
  const mockPipManager = {
    getStatus: () => ({ visible: false, activeConversationId: '' }),
    show: async (opts) => {
      pipShowCalls.push(opts);
      return { shown: true };
    },
    clearAnnotations: () => {
      clearAnnotationCalls += 1;
    },
    syncCoopConfig: () => {},
    destroy: async () => {},
  };

  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm-m1',
    viewerToken: 'vwr-m1',
    settingsStore,
    bridge: deps.bridge,
    discovery: deps.discovery,
    capture: deps.capture,
    pipManager: mockPipManager,
    guidedStepPollIntervalMs: 30,
    enableAutoUpdateCheck: false,
    enableWatchdog: false,
    disableHostPreload: true,
  });
  writeRuntimeEndpoint({
    origin: srv.origin,
    port: srv.port,
    token: 'adm-m1',
    filePath: runtimeFilePath,
  });

  const upstreamCalls = [];
  const client = createRpcClient({
    profile: 'desktop',
    binaryPath: '/fake/cua-driver',
    runtimeFilePath,
    onToolActivity: notifySidecarActivity,
    spawnFn: () =>
      createFakeUpstream((msg, proc) => {
        upstreamCalls.push(msg);
        if (msg.method === 'initialize') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { capabilities: { tools: {} }, serverInfo: { name: 'cua-driver', version: '0.73.0' } },
            })}\n`,
          );
        } else if (msg.method === 'tools/list') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { tools: [{ name: 'click' }] },
            })}\n`,
          );
        }
      }),
  });

  try {
    await client.send('initialize', { protocolVersion: '2024-11-05' });
    const list = await client.send('tools/list');
    assert.ok(list.result.tools.some((t) => t.name === 'wait_for_user_step'));

    // 2a. Auto window_changed detection + surfaces hidden PiP
    const autoRes = await client.send('tools/call', {
      name: 'wait_for_user_step',
      arguments: {
        instruction: 'Click Save in Settings',
        pid: 700,
        window_id: 800,
        step: 1,
        total_steps: 3,
        timeout_sec: 10,
        detect_window_change: true,
      },
    });
    assert.equal(autoRes.result.isError, undefined);
    assert.equal(autoRes.result.structuredContent.outcome, 'window_changed');
    assert.equal(autoRes.result.structuredContent.revisionChanged, true);
    assert.equal(autoRes.result.structuredContent.titleChanged, true);
    assert.match(autoRes.result.structuredContent.treeSnippet, /Saved successfully/);
    assert.equal(srv.coop.getState().guidedStep, null);
    assert.ok(pipShowCalls.length >= 1, 'hidden PiP must surface on guided step');
    assert.equal(pipShowCalls[0].pid, 700);
    assert.equal(pipShowCalls[0].windowId, 800);

    // Verify get_window_state was called with include_screenshot: false & tree_format: 'markdown'
    const pollCall = deps.bridgeCalls.find((c) => c.name === 'get_window_state');
    assert.equal(pollCall.args.include_screenshot, false);
    assert.equal(pollCall.args.tree_format, 'markdown');

    // 2b. Manual `next` with note
    stateMode = 'static';
    const nextWaitP = client.send('tools/call', {
      name: 'wait_for_user_step',
      arguments: {
        instruction: 'Enter 2FA code then click Next',
        step: 2,
        total_steps: 3,
        detect_window_change: false,
      },
    });
    await new Promise((r) => setTimeout(r, 40));
    const stepState = srv.coop.getState().guidedStep;
    assert.ok(stepState && stepState.id);
    assert.equal(stepState.step, 2);
    assert.equal(stepState.totalSteps, 3);

    const resolveNext = await fetch(`${srv.origin}/api/coop/step/resolve`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-m1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: stepState.id, action: 'next', note: '2FA entered' }),
    }).then((r) => r.json());
    assert.equal(resolveNext.ok, true);
    const nextRes = await nextWaitP;
    assert.equal(nextRes.result.structuredContent.outcome, 'next');
    assert.equal(nextRes.result.structuredContent.note, '2FA entered');

    // 2c. Manual `skip` AND `cancel` clear active annotations
    for (const action of ['skip', 'cancel']) {
      srv.coop.setAnnotations({
        annotations: [{ type: 'dot', x: 100, y: 100, label: 'Click here' }],
        durationMs: 30_000,
      });
      assert.ok(srv.coop.getState().activeAnnotations, 'annotation must be active before skip/cancel');

      const waitP = client.send('tools/call', {
        name: 'wait_for_user_step',
        arguments: { instruction: `Test ${action}`, detect_window_change: false },
      });
      await new Promise((r) => setTimeout(r, 30));
      const activeId = srv.coop.getState().guidedStep?.id;
      assert.ok(activeId);

      await fetch(`${srv.origin}/api/coop/step/resolve`, {
        method: 'POST',
        headers: { 'X-Sidecar-Token': 'adm-m1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: activeId, action }),
      });
      const res = await waitP;
      assert.equal(res.result.structuredContent.outcome, action);
      assert.equal(srv.coop.getState().activeAnnotations, null, `${action} must clear active annotations`);
    }
    assert.equal(clearAnnotationCalls, 2, 'skip and cancel must both clear native helper annotations');

    // 2d. Superseded guided step returns outcome='superseded' (distinct from user 'cancel')
    const firstWaitP = fetch(`${srv.origin}/api/coop/step/wait`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-m1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ instruction: 'Old guided step', detectWindowChange: false }),
    }).then((r) => r.json());
    await new Promise((r) => setTimeout(r, 25));
    const secondWaitP = client.send('tools/call', {
      name: 'wait_for_user_step',
      arguments: { instruction: 'Newer guided step', detect_window_change: false },
    });
    const firstRes = await firstWaitP;
    assert.equal(firstRes.ok, true);
    assert.equal(firstRes.outcome, 'superseded');
    await new Promise((r) => setTimeout(r, 25));
    const secondId = srv.coop.getState().guidedStep?.id;
    assert.ok(secondId);
    await fetch(`${srv.origin}/api/coop/step/resolve`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-m1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: secondId, action: 'next' }),
    });
    await secondWaitP;

    // Never forwarded upstream
    assert.equal(
      upstreamCalls.some((c) => c.method === 'tools/call' && c.params?.name === 'wait_for_user_step'),
      false,
    );
  } finally {
    client.close();
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('3. M1 timeout, FIFO ordering with annotate_screen & writes, out-of-band notifications/cancelled abort & offline fail-closed', async () => {
  const dir = makeTempDir();
  const runtimeFilePath = join(dir, 'runtime.json');
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  const deps = createMockServerDeps();

  // 3a. Timeout path (fast override)
  const timeoutSrv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm-to',
    viewerToken: 'vwr-to',
    settingsStore,
    bridge: deps.bridge,
    discovery: deps.discovery,
    capture: deps.capture,
    guidedStepTimeoutOverrideMs: 70,
    enablePipManager: false,
    enableAutoUpdateCheck: false,
    enableWatchdog: false,
    disableHostPreload: true,
  });
  try {
    const res = await fetch(`${timeoutSrv.origin}/api/coop/step/wait`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-to', 'Content-Type': 'application/json' },
      body: JSON.stringify({ instruction: 'Will time out', detectWindowChange: false }),
    }).then((r) => r.json());
    assert.equal(res.ok, true);
    assert.equal(res.outcome, 'timeout');
    assert.equal(timeoutSrv.coop.getState().guidedStep, null);
  } finally {
    await timeoutSrv.close();
  }

  // 3b. FIFO ordering (`annotate_screen` -> `wait_for_user_step` -> `click`) + `notifications/cancelled` out-of-band abort
  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm-fifo',
    viewerToken: 'vwr-fifo',
    settingsStore,
    bridge: deps.bridge,
    discovery: deps.discovery,
    capture: deps.capture,
    enablePipManager: false,
    enableAutoUpdateCheck: false,
    enableWatchdog: false,
    disableHostPreload: true,
  });
  writeRuntimeEndpoint({
    origin: srv.origin,
    port: srv.port,
    token: 'adm-fifo',
    filePath: runtimeFilePath,
  });

  const timeline = [];
  const upstreamMsgs = [];
  const client = createRpcClient({
    profile: 'desktop',
    binaryPath: '/fake/cua-driver',
    runtimeFilePath,
    onToolActivity: notifySidecarActivity,
    onAnnotate: async () => {
      timeline.push('annotate_start');
      await new Promise((r) => setTimeout(r, 40));
      timeline.push('annotate_end');
      return { ok: true, mode: 'ui-fallback', count: 1, durationMs: 5000 };
    },
    spawnFn: () =>
      createFakeUpstream((msg, proc) => {
        upstreamMsgs.push(msg);
        if (msg.method === 'initialize') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { capabilities: { tools: {} }, serverInfo: { name: 'cua-driver', version: '0.73.0' } },
            })}\n`,
          );
        } else if (msg.method === 'tools/call') {
          timeline.push(`upstream_${msg.params.name}`);
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { structuredContent: { ok: true } },
            })}\n`,
          );
        }
      }),
  });

  try {
    await client.send('initialize', { protocolVersion: '2024-11-05' });

    // Pipeline annotate_screen (id 10), wait_for_user_step (id 11), click (id 12)
    const pAnn = client.sendWithId(10, 'tools/call', {
      name: 'annotate_screen',
      arguments: { action: 'show', annotations: [{ type: 'dot', x: 50, y: 50 }] },
    });
    const pWait = client.sendWithId(11, 'tools/call', {
      name: 'wait_for_user_step',
      arguments: { instruction: 'Manual step to cancel', detect_window_change: false },
    });
    const pClick = client.sendWithId(12, 'tools/call', {
      name: 'click',
      arguments: { pid: 700, window_id: 800, x: 100, y: 100 },
    });

    // Wait until annotate finishes and wait_for_user_step is active on Sidecar
    await pAnn;
    await new Promise((r) => setTimeout(r, 60));
    assert.deepEqual(timeline, ['annotate_start', 'annotate_end']);
    assert.ok(srv.coop.getState().guidedStep, 'wait_for_user_step must be active after annotate finishes');
    assert.equal(
      upstreamMsgs.some((m) => m.method === 'tools/call' && m.params?.name === 'click'),
      false,
      'click must remain queued behind wait_for_user_step',
    );

    // Send out-of-band notifications/cancelled for id 11
    client.notify('notifications/cancelled', { requestId: 11, reason: 'User cancelled turn' });
    void pWait;

    // click (id 12) now unblocks and completes; Sidecar tears down guidedStep; cancel NEVER forwarded upstream!
    const clickRes = await pClick;
    assert.equal(clickRes.result.structuredContent.ok, true);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(srv.coop.getState().guidedStep, null, 'Sidecar must tear down guidedStep on client abort');
    assert.equal(
      upstreamMsgs.some((m) => m.method === 'notifications/cancelled'),
      false,
      'notifications/cancelled for local wait_for_user_step must NOT be forwarded upstream',
    );
  } finally {
    client.close();
    await srv.close();
  }

  // 3c. Sidecar offline -> fails closed with GUIDED_STEP_SIDECAR_UNAVAILABLE
  const offlineClient = createRpcClient({
    profile: 'desktop',
    binaryPath: '/fake/cua-driver',
    runtimeFilePath: join(dir, 'nonexistent-runtime.json'),
    spawnFn: () =>
      createFakeUpstream((msg, proc) => {
        if (msg.method === 'initialize') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { capabilities: { tools: {} }, serverInfo: { name: 'cua-driver', version: '0.73.0' } },
            })}\n`,
          );
        }
      }),
  });
  try {
    await offlineClient.send('initialize', { protocolVersion: '2024-11-05' });
    const offlineRes = await offlineClient.send('tools/call', {
      name: 'wait_for_user_step',
      arguments: { instruction: 'Should fail closed when Sidecar offline' },
    });
    assert.equal(offlineRes.result.isError, true);
    assert.equal(offlineRes.result.structuredContent.code, 'GUIDED_STEP_SIDECAR_UNAVAILABLE');
  } finally {
    offlineClient.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('4. M2 Watchdog: dialog detection, stall detection, dismiss dedup, auto-clear, paused/guardrail/guided suppression & zero screenshots', async () => {
  // 4a. Pure detectBlockingDialog unit tests
  const baseWin = { pid: 100, windowId: 101, appName: 'Safari', title: 'Sign In - Existing', isHostApp: false };
  const hostWin = { pid: 10, windowId: 11, appName: 'Antigravity', title: 'Login', isHostApp: true };
  const sysAuthWin = { pid: 200, windowId: 201, appName: 'SecurityAgent', title: 'Authentication', isHostApp: false };
  const captchaWin = { pid: 300, windowId: 301, appName: 'Chrome', title: 'Verify you are human (CAPTCHA)', isHostApp: false };

  const baseline = new Set(['100:101']);
  assert.equal(detectBlockingDialog([baseWin, hostWin], baseline, { pid: 100 }), null);

  const detectedSys = detectBlockingDialog([baseWin, captchaWin, sysAuthWin], baseline, { pid: 100 });
  assert.equal(detectedSys.kind, 'dialog');
  assert.equal(detectedSys.app, 'SecurityAgent');
  assert.equal(detectedSys.pid, 200);

  const detectedTitle = detectBlockingDialog([baseWin, captchaWin], baseline, { pid: 300 });
  assert.equal(detectedTitle.kind, 'dialog');
  assert.equal(detectedTitle.app, 'Chrome');
  assert.match(detectedTitle.summary, /CAPTCHA/);

  // 4b. Full watchdog lifecycle + Sidecar POST /api/coop/watchdog/dismiss
  const dir = makeTempDir();
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  settingsStore.update({ watchdogEnabled: true, watchdogStallSec: 15 });

  let fakeNow = 100_000;
  let runCtx = {
    active: true,
    runKey: 'run-1',
    inflightCount: 1,
    lastActivityAt: 100_000,
    activeTarget: { pid: 700, windowId: 800, appName: 'Notes', title: 'Meeting Notes' },
  };
  let coopState = { paused: false, pendingGuardrail: null, guidedStep: null };
  let visibleWindows = [
    { pid: 700, windowId: 800, appName: 'Notes', title: 'Meeting Notes', isHostApp: false },
    // Pre-existing ignored macOS Screen Recording nag dialog present BEFORE run starts must be baselined (zero false positive)
    { pid: 24474, windowId: 126489, appName: 'universalAccessAuthWarn', title: '录屏', isHostApp: false },
  ];
  const alertEvents = [];

  const wd = createCoopWatchdog({
    settingsStore,
    nowFn: () => fakeNow,
    getRunContext: () => runCtx,
    getCoopState: () => coopState,
    listWindows: async () => visibleWindows,
    onAlertChanged: (alert, meta) => alertEvents.push({ alert, meta }),
  });

  try {
    // Tick 1 captures baseline; no alert yet
    assert.equal(await wd.checkOnce(), null);

    // New system auth dialog pops up -> triggers alert
    visibleWindows = [
      ...visibleWindows,
      { pid: 901, windowId: 902, appName: 'CoreServicesUIAgent', title: 'Allow access?', isHostApp: false },
    ];
    const dialogAlert = await wd.checkOnce();
    assert.ok(dialogAlert && dialogAlert.id);
    assert.equal(dialogAlert.kind, 'dialog');
    assert.equal(dialogAlert.app, 'CoreServicesUIAgent');
    assert.equal(alertEvents.at(-1).meta.newlyDetected, true);

    // Dismissing silences this dialog key for the run (deduped!)
    const dis = wd.dismiss(dialogAlert.id);
    assert.equal(dis.found, true);
    assert.equal(wd.getAlert(), null);
    assert.equal(await wd.checkOnce(), null, 'dismissed dialog must stay deduped for same run');

    // Remove dialog, advance clock past 15s stall -> triggers stall alert
    visibleWindows = [visibleWindows[0]];
    fakeNow = 116_000;
    const stallAlert = await wd.checkOnce();
    assert.ok(stallAlert && stallAlert.kind === 'stall');
    assert.equal(stallAlert.app, 'Notes');

    // New activity auto-clears stall alert immediately
    runCtx.lastActivityAt = 117_000;
    fakeNow = 117_000;
    wd.notifyActivity({ lastActivityAt: 117_000 });
    assert.equal(wd.getAlert(), null, 'new activity must auto-clear stall alert');

    // Suppression when paused / pendingGuardrail / guidedStep
    coopState = { paused: true, pendingGuardrail: null, guidedStep: null };
    fakeNow = 140_000; // 23s elapsed > 15s stall threshold
    assert.equal(await wd.checkOnce(), null, 'stall must be suppressed while paused');

    // Unpause -> stall timer resets from resume time so no instant false-positive!
    coopState = { paused: false, pendingGuardrail: null, guidedStep: null };
    assert.equal(await wd.checkOnce(), null, 'resuming must not immediately trigger stall');

    // Suppressed during guidedStep
    coopState = { paused: false, pendingGuardrail: null, guidedStep: { id: 'gs_1' } };
    fakeNow = 160_000;
    assert.equal(await wd.checkOnce(), null, 'stall must be suppressed during guidedStep');

    // Suppressed during pendingGuardrail
    coopState = { paused: false, pendingGuardrail: { id: 'gr_1' }, guidedStep: null };
    fakeNow = 180_000;
    assert.equal(await wd.checkOnce(), null, 'stall must be suppressed during pendingGuardrail');

    // Clear coop blockers and advance past 15s -> triggers stall, then dropping inflightCount=0 auto-clears
    coopState = { paused: false, pendingGuardrail: null, guidedStep: null };
    await wd.checkOnce(); // marks unblocked at 180_000
    fakeNow = 196_000;
    assert.equal((await wd.checkOnce())?.kind, 'stall');

    // Tool finishes without end_session (inflightCount=0): auto-clears stall and stays silent even after >= stallSec
    runCtx.inflightCount = 0;
    assert.equal(await wd.checkOnce(), null, 'finishing in-flight tool must auto-clear stall');
    fakeNow = 240_000; // 44s idle with no end_session
    assert.equal(await wd.checkOnce(), null, 'idle run with inflightCount=0 must NOT raise stall');

    // New stuck in-flight call starts at 240_000 -> no instant trigger, stalls after >= 15s
    runCtx.inflightCount = 1;
    assert.equal(await wd.checkOnce(), null, 'fresh in-flight tool must not instantly stall');
    fakeNow = 256_000;
    assert.equal((await wd.checkOnce())?.kind, 'stall', 'stuck in-flight call >= stallSec must raise stall');

    runCtx = { active: false };
    assert.equal(await wd.checkOnce(), null, 'ending run must auto-clear alert');
  } finally {
    wd.destroy();
  }

  // 4c. Server integration: manual PiP run -> no alerts; non-manual idle run -> dialog works & no stall; stuck in-flight -> stall; dismiss returns 200 -> 404 & dedups; zero screenshots
  const deps = createMockServerDeps({
    windows: [
      { pid: 700, windowId: 800, appName: 'Notes', title: 'Meeting Notes', bounds: { x: 0, y: 0, width: 800, height: 600 }, isHostApp: false },
    ],
  });
  let serverNow = 500_000;
  let pipStatusState = {
    visible: false,
    displayedRunKey: 'manual:conv-1',
    actionEnded: false,
    lastActivityAt: 500_000,
    inflightCount: 0,
    activeTarget: { pid: 700, windowId: 800, appName: 'Notes', title: 'Meeting Notes' },
    activeConversationId: 'conv-wd',
    activeRuns: [
      {
        runKey: 'manual:conv-1',
        appName: 'Notes',
        pid: 700,
        windowId: 800,
        inflightCount: 0,
        ended: false,
        dismissed: false,
      },
    ],
  };
  const wdShowCalls = [];
  const wdPipManager = {
    hasActiveRuns: () => pipStatusState.activeRuns.length > 0,
    getStatus: () => pipStatusState,
    show: async (opts) => {
      wdShowCalls.push(opts);
      return { shown: true };
    },
    syncCoopConfig: () => {},
    destroy: async () => {},
  };
  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm-wd',
    viewerToken: 'vwr-wd',
    settingsStore,
    bridge: deps.bridge,
    discovery: deps.discovery,
    capture: deps.capture,
    pipManager: wdPipManager,
    watchdogNowFn: () => serverNow,
    enableAutoUpdateCheck: false,
    enableWatchdog: false,
    disableHostPreload: true,
  });
  try {
    // Manual PiP run -> ZERO alerts even if SecurityAgent appears or >= stallSec elapses!
    await srv.watchdog.checkOnce();
    deps.currentWindows.push({
      pid: 901,
      windowId: 902,
      appName: 'SecurityAgent',
      title: 'Authentication',
      bounds: { x: 100, y: 100, width: 420, height: 240 },
      isHostApp: false,
    });
    serverNow = 530_000;
    await srv.watchdog.checkOnce();
    assert.equal(srv.coop.getState().watchdogAlert, null, 'manual PiP run must NEVER raise watchdog alerts');
    assert.equal(wdShowCalls.length, 0);

    // Switch to a real non-manual Agent run (idle after last tool finished, inflightCount=0, no end_session)
    deps.currentWindows.pop();
    serverNow = 600_000;
    pipStatusState = {
      ...pipStatusState,
      displayedRunKey: 'session:agent-task-1',
      lastActivityAt: 600_000,
      inflightCount: 0,
      activeRuns: [
        {
          runKey: 'session:agent-task-1',
          appName: 'Notes',
          pid: 700,
          windowId: 800,
          inflightCount: 0,
          ended: false,
          dismissed: false,
        },
      ],
    };
    await srv.watchdog.checkOnce(); // captures baseline
    serverNow = 640_000; // 40s idle > 15s stallSec, no end_session
    await srv.watchdog.checkOnce();
    assert.equal(
      srv.coop.getState().watchdogAlert,
      null,
      'finished non-manual run with inflightCount=0 and no end_session must NOT raise stall alert',
    );

    // Dialog detection STILL works on non-manual active run
    deps.currentWindows.push({
      pid: 901,
      windowId: 902,
      appName: 'SecurityAgent',
      title: 'Authentication',
      bounds: { x: 100, y: 100, width: 420, height: 240 },
      isHostApp: false,
    });
    await srv.watchdog.checkOnce();
    const liveAlert = srv.coop.getState().watchdogAlert;
    assert.ok(liveAlert && liveAlert.id);
    assert.equal(liveAlert.kind, 'dialog');
    assert.equal(liveAlert.app, 'SecurityAgent');
    assert.equal(wdShowCalls.length, 1, 'new watchdog alert must gently surface hidden PiP');

    // Dismiss via Admin POST /api/coop/watchdog/dismiss -> 200, clears alert, dedups on re-check
    const disRes = await fetch(`${srv.origin}/api/coop/watchdog/dismiss`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-wd', 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: liveAlert.id }),
    });
    assert.equal(disRes.status, 200);
    const disJson = await disRes.json();
    assert.equal(disJson.ok, true);
    assert.equal(disJson.dismissedId, liveAlert.id);
    assert.equal(disJson.coop.watchdogAlert, null);

    // Re-checking stays deduped; dismissing again returns 404 WATCHDOG_ALERT_NOT_FOUND
    await srv.watchdog.checkOnce();
    assert.equal(srv.coop.getState().watchdogAlert, null);
    const disAgain = await fetch(`${srv.origin}/api/coop/watchdog/dismiss`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-wd', 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: liveAlert.id }),
    });
    assert.equal(disAgain.status, 404);
    assert.equal((await disAgain.json()).code, 'WATCHDOG_ALERT_NOT_FOUND');

    // Stuck in-flight tool call (inflightCount=1) >= stallSec raises stall alert!
    deps.currentWindows.pop();
    pipStatusState = {
      ...pipStatusState,
      lastActivityAt: 640_000,
      inflightCount: 1,
      activeRuns: [
        {
          ...pipStatusState.activeRuns[0],
          inflightCount: 1,
        },
      ],
    };
    await srv.watchdog.checkOnce(); // starts in-flight tracking at 640_000
    assert.equal(srv.coop.getState().watchdogAlert, null);
    serverNow = 656_000; // 16s >= 15s stallSec
    await srv.watchdog.checkOnce();
    assert.equal(srv.coop.getState().watchdogAlert?.kind, 'stall', 'stuck in-flight call >= stallSec must raise stall');

    assert.equal(
      deps.bridgeCalls.some((c) => c.name === 'get_window_state'),
      false,
      'Watchdog must NEVER call get_window_state / take screenshots',
    );
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('5. M3 Takeover drag (grounding + screenshot_context_missing retry + modifier array), hotkey canonicalization, privacy-safe log & handback resume', async () => {
  const dir = makeTempDir();
  const runtimeFilePath = join(dir, 'runtime.json');
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });

  let dragAttempts = 0;
  const deps = createMockServerDeps({
    onCallTool: (name) => {
      if (name === 'drag') {
        dragAttempts += 1;
        if (dragAttempts === 1) {
          throw new CuaError('screenshot_context_missing', 'screenshot_context_missing: ground window first');
        }
        return { structuredContent: { ok: true, dragged: true } };
      }
      return undefined;
    },
  });

  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm-m3',
    viewerToken: 'vwr-m3',
    settingsStore,
    bridge: deps.bridge,
    discovery: deps.discovery,
    capture: deps.capture,
    enablePipManager: false,
    enableAutoUpdateCheck: false,
    enableWatchdog: false,
    disableHostPreload: true,
  });
  writeRuntimeEndpoint({
    origin: srv.origin,
    port: srv.port,
    token: 'adm-m3',
    filePath: runtimeFilePath,
  });

  const client = createRpcClient({
    profile: 'desktop',
    binaryPath: '/fake/cua-driver',
    runtimeFilePath,
    onToolActivity: notifySidecarActivity,
    spawnFn: () =>
      createFakeUpstream((msg, proc) => {
        if (msg.method === 'initialize') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { capabilities: { tools: {} }, serverInfo: { name: 'cua-driver', version: '0.73.0' } },
            })}\n`,
          );
        } else if (msg.method === 'tools/call') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { content: [{ type: 'text', text: 'clicked ok' }], structuredContent: { ok: true } },
            })}\n`,
          );
        }
      }),
  });

  try {
    await client.send('initialize', { protocolVersion: '2024-11-05' });

    // 5a. Takeover drag with normalized coords + modifiers + screenshot_context_missing single retry
    const dragRes = await fetch(`${srv.origin}/api/takeover/input`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-m3', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pid: 700,
        windowId: 800,
        action: 'drag',
        fromNx: 0.25,
        fromNy: 0.5,
        toNx: 0.75,
        toNy: 0.5,
        button: 'left',
        durationMs: 420,
        modifiers: ['Alt', 'Command'],
      }),
    }).then((r) => r.json());
    assert.equal(dragRes.ok, true);
    assert.equal(dragAttempts, 2, 'drag must retry once on screenshot_context_missing');

    const groundCalls = deps.bridgeCalls.filter((c) => c.name === 'get_window_state');
    assert.ok(groundCalls.length >= 2, 'retry must force re-grounding via get_window_state');
    assert.equal(groundCalls[0].args.display_only, false);
    assert.equal(groundCalls[0].args.session, SESSION_LABEL);

    const dragCalls = deps.bridgeCalls.filter((c) => c.name === 'drag');
    assert.equal(dragCalls.length, 2);
    const lastDrag = dragCalls.at(-1).args;
    assert.equal(lastDrag.from_x, 342); // Math.round(0.25 * 1366)
    assert.equal(lastDrag.from_y, 397); // Math.round(0.5 * 793)
    assert.equal(lastDrag.to_x, 1025); // Math.round(0.75 * 1366)
    assert.equal(lastDrag.to_y, 397);
    assert.equal(lastDrag.button, 'left');
    assert.equal(lastDrag.duration_ms, 420);
    assert.deepEqual(lastDrag.modifier, ['option', 'cmd']);
    assert.equal('modifiers' in lastDrag, false, 'cua-driver drag uses array `modifier`, NOT `modifiers`');
    assert.equal(lastDrag.delivery_mode, 'background');
    assert.equal(lastDrag.session, SESSION_LABEL);

    // 5b. Takeover hotkey canonicalization (consolidated into 0.88+ press_key) + optional nx/ny grounding
    const hotkeyRes = await fetch(`${srv.origin}/api/takeover/input`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-m3', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pid: 700,
        windowId: 800,
        action: 'hotkey',
        keys: ['Command', 'Alt', 'K'],
        nx: 0.5,
        ny: 0.5,
      }),
    }).then((r) => r.json());
    assert.equal(hotkeyRes.ok, true);
    const hotkeyCall = deps.bridgeCalls.find((c) => c.name === 'press_key');
    assert.ok(hotkeyCall, 'Takeover hotkey must dispatch via canonical 0.88+ press_key');
    assert.equal(hotkeyCall.args.key, 'k');
    assert.deepEqual(hotkeyCall.args.modifiers, ['cmd', 'alt']);
    assert.equal(hotkeyCall.args.x, 683);
    assert.equal(hotkeyCall.args.y, 397);
    assert.equal(hotkeyCall.args.delivery_mode, 'background');
    assert.equal(hotkeyCall.args.session, SESSION_LABEL);

    // Invalid hotkey (modifiers only) rejected 400
    const badHotkey = await fetch(`${srv.origin}/api/takeover/input`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-m3', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pid: 700,
        windowId: 800,
        action: 'hotkey',
        keys: ['cmd', 'shift'],
      }),
    });
    assert.equal(badHotkey.status, 400);

    // 5c. Privacy-safe Takeover journal NEVER stores raw typed text
    const secretText = 'TopSecretPassphrase!999';
    const typeRes = await fetch(`${srv.origin}/api/takeover/input`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-m3', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pid: 700,
        windowId: 800,
        action: 'type_text',
        text: secretText,
      }),
    }).then((r) => r.json());
    assert.equal(typeRes.ok, true);

    const stateJson = JSON.stringify(srv.coop.getState());
    assert.equal(stateJson.includes(secretText), false, 'raw typed text must NEVER appear in coop state');
    const summary = srv.coop.getState().takeoverSummary;
    assert.equal(summary.count, 3);
    assert.equal(summary.app, 'Notes');
    const typeEntry = summary.items.find((i) => i.action === 'type_text');
    assert.equal(typeEntry.charCount, secretText.length);
    assert.equal('text' in typeEntry, false);

    // Bounded ring buffer MAX_TAKEOVER_LOG = 24
    for (let i = 0; i < MAX_TAKEOVER_LOG + 6; i += 1) {
      srv.coop.recordTakeoverAction({ action: 'click', pid: 700, windowId: 800, app: 'Notes', x: i, y: i });
    }
    assert.equal(srv.coop.getState().takeoverSummary.count, MAX_TAKEOVER_LOG);

    // 5d. Pause Agent -> start MCP write call -> Hand Back resumes Agent with privacy-safe summary + user note!
    srv.coop.pause({ reason: 'manual' });
    const pausedCallP = client.send('tools/call', {
      name: 'click',
      arguments: { pid: 700, window_id: 800, x: 50, y: 50 },
    });
    await new Promise((r) => setTimeout(r, 40));

    const hbRes = await fetch(`${srv.origin}/api/takeover/handback`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-m3', 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: 'Completed login manually', resumeAgent: true }),
    }).then((r) => r.json());

    assert.equal(hbRes.ok, true);
    assert.equal(hbRes.resumed, true);
    assert.equal(hbRes.coop.paused, false);
    assert.equal(hbRes.coop.takeoverSummary, null, 'handback must clear takeover journal');
    assert.match(hbRes.handbackNote, /Completed login manually/);
    assert.equal(hbRes.handbackNote.includes(secretText), false);

    const resumedCall = await pausedCallP;
    const noteChunk = resumedCall.result.content.find((c) => c.text?.includes('[User note on resume]'));
    assert.ok(noteChunk, 'resumed MCP tool call must receive [User note on resume]');
    assert.match(noteChunk.text, /Completed login manually/);
    assert.equal(noteChunk.text.includes(secretText), false);
  } finally {
    client.close();
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

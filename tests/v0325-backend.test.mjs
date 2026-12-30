import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { CuaError, CuaMcpBridge } from '../src/cua/bridge.mjs';
import { DiscoveryService } from '../src/cua/discovery.mjs';
import { DESKTOP_BROWSER_TOOLS } from '../src/mcp/profiles.mjs';
import { createMcpFilterProxy } from '../src/mcp/proxy.mjs';
import { createPipManager } from '../src/pip/manager.mjs';
import {
  BROWSER_VIEWPORT_CURSOR_TOOLS,
  CURSOR_ACTION_TOOLS,
  GUI_ACTIVITY_TOOLS,
  INPUT_TEXT_PLACEHOLDER,
  MAX_PENDING_ACTIVITY_NOTIFICATIONS,
  extractActivityFromToolCall,
  extractCursorHintFromToolArgs,
  extractCursorStepsFromToolArgs,
  notifySidecarActivity,
  writeRuntimeEndpoint,
} from '../src/pip/runtime-bridge.mjs';
import { createSettingsStore } from '../src/shared/settings.mjs';
import { createPluginUpdater } from '../src/shared/updater.mjs';
import { MAX_CONSECUTIVE_SSE_DROPS, createEventHub } from '../src/sidecar/events.mjs';
import {
  CUA_SCRIPT_ALLOWED_TOOLS,
  RUN_STEPS_ALLOWED_TOOLS,
  VALID_EXPORT_FORMATS,
  generateActivityExport,
} from '../src/sidecar/exporter.mjs';
import { FALLBACK_THEME_SHIM } from '../src/sidecar/http-utils.mjs';
import { createLivePaneServer } from '../src/sidecar/server.mjs';

function makeTempDir(prefix = 'agy-v0325-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

function createFakeUpstream(onRequest) {
  const proc = new EventEmitter();
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.killed = false;
  proc.exitCode = null;
  proc.kill = () => {
    proc.killed = true;
    proc.exitCode = 0;
    proc.emit('exit', 0, 'SIGTERM');
  };
  let buf = '';
  proc.stdin.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      onRequest(JSON.parse(line), proc);
    }
  });
  return proc;
}

function createRpcClient(proxyOptions) {
  const clientIn = new PassThrough();
  const clientOut = new PassThrough();
  const clientErr = new PassThrough();
  const proxy = createMcpFilterProxy({
    ...proxyOptions,
    inStream: clientIn,
    outStream: clientOut,
    errStream: clientErr,
  });

  const waiters = new Map();
  const notifications = [];
  let buf = '';
  clientOut.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.method !== undefined && msg.id === undefined) {
        notifications.push(msg);
        continue;
      }
      if (msg.id !== undefined && waiters.has(msg.id)) {
        const fn = waiters.get(msg.id);
        waiters.delete(msg.id);
        fn(msg);
      }
    }
  });

  let nextId = 1;
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const id = nextId++;
      waiters.set(id, resolve);
      clientIn.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  return { proxy, send, notifications, close: () => proxy.close() };
}

function createMockBridge(overrides = {}) {
  return {
    getStatus: () => ({
      binaryFound: true,
      binaryPath: '/mock/cua-driver',
      connected: true,
      serverInfo: { name: 'cua-driver', version: '0.73.0' },
    }),
    setCustomBinaryPath: () => {},
    listTools: async () => [
      {
        name: 'click',
        description: 'Click element or coordinates. '.repeat(20),
        inputSchema: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } } },
      },
    ],
    callTool: async (name) => {
      if (name === 'list_windows') {
        return {
          structuredContent: {
            windows: [
              {
                pid: 42,
                window_id: 99,
                app_name: 'Calculator',
                title: 'Calculator',
                is_on_screen: true,
                z_index: 0,
                bounds: { x: 100, y: 80, width: 400, height: 500 },
              },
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
    ...overrides,
  };
}

// ============================================================================
// 1. Compact GET /api/settings?compact=1 & GET /api/state filmstrip cap = 16
// ============================================================================

test('1. GET /api/settings?compact=1 skips toolsCatalog and returns <1 KB payload while preserving default Admin & Viewer responses', async () => {
  const dir = makeTempDir();
  let listToolsCalls = 0;
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  const bridge = createMockBridge({
    listTools: async () => {
      listToolsCalls += 1;
      return Array.from({ length: 40 }, (_, i) => ({
        name: `tool_${i}`,
        description: 'Verbose tool schema description '.repeat(25),
        inputSchema: { type: 'object', properties: { pid: { type: 'number' } } },
      }));
    },
  });

  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm-1',
    viewerToken: 'vwr-1',
    bridge,
    settingsStore,
    enablePassivePipObserver: false,
    enableConversationWatcher: false,
    disableHostPreload: true,
  });

  try {
    // Compact Admin request MUST skip getToolsCatalog() and return < 1 KB
    const compactRes = await fetch(`${srv.origin}/api/settings?compact=1`, {
      headers: { 'X-Sidecar-Token': 'adm-1' },
    });
    assert.equal(compactRes.status, 200);
    const compactRaw = await compactRes.text();
    assert.ok(Buffer.byteLength(compactRaw) < 1024, `compact payload must be <1 KB (got ${Buffer.byteLength(compactRaw)}B)`);
    assert.equal(listToolsCalls, 0, 'compact=1 must NOT invoke getToolsCatalog()');
    const compactJson = JSON.parse(compactRaw);
    assert.equal(compactJson.ok, true);
    assert.equal(typeof compactJson.settings, 'object');
    assert.equal('hostLanguage' in compactJson, true);
    assert.equal('toolsCatalog' in compactJson, false);
    assert.equal('defaults' in compactJson, false);
    assert.equal('profileSets' in compactJson, false);

    // Default Admin request preserves full payload with toolsCatalog, defaults, profileSets
    const fullRes = await fetch(`${srv.origin}/api/settings`, {
      headers: { 'X-Sidecar-Token': 'adm-1' },
    });
    assert.equal(fullRes.status, 200);
    const fullJson = await fullRes.json();
    assert.equal(listToolsCalls, 1);
    assert.equal(fullJson.toolsCatalog.length, 42);
    assert.ok(fullJson.toolsCatalog.some((t) => t.name === 'annotate_screen'));
    assert.ok(fullJson.toolsCatalog.some((t) => t.name === 'wait_for_user_step'));
    assert.ok(fullJson.defaults);
    assert.ok(fullJson.profileSets);

    // Viewer request with ?compact=1 still strictly returns viewer-safe subset only
    const viewerRes = await fetch(`${srv.origin}/api/settings?compact=1`, {
      headers: { 'X-Sidecar-Token': 'vwr-1' },
    });
    assert.equal(viewerRes.status, 200);
    const viewerJson = await viewerRes.json();
    assert.equal('customDriverPath' in viewerJson.settings, false);
    assert.equal('toolsCatalog' in viewerJson, false);
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('1b. GET /api/state returns up to 16 recentActivity / filmstrip items for Admin', async () => {
  const dir = makeTempDir();
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  settingsStore.update({ autoPip: false });
  const pipManager = createPipManager({
    getServerInfo: () => ({ origin: 'http://127.0.0.1:1', port: 1, adminToken: 'adm' }),
    settingsStore,
    platform: 'linux',
    resolveCallerConversation: null,
    thumbnailMinIntervalMs: 0,
    captureThumbnail: async () => ({ buffer: Buffer.from('JPG'), mimeType: 'image/jpeg' }),
  });

  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm-16',
    viewerToken: 'vwr-16',
    bridge: createMockBridge(),
    settingsStore,
    pipManager,
    enablePassivePipObserver: false,
    enableConversationWatcher: false,
    disableHostPreload: true,
  });

  try {
    for (let i = 1; i <= 18; i += 1) {
      await pipManager.reportActivity({
        tool: 'click',
        pid: 42,
        windowId: 99,
        app: 'Calculator',
        phase: 'finish',
        stepSpec: { tool: 'click', args: { x: i * 10, y: 20 } },
      });
    }
    const stateRes = await fetch(`${srv.origin}/api/state`, {
      headers: { 'X-Sidecar-Token': 'adm-16' },
    });
    assert.equal(stateRes.status, 200);
    const stateJson = await stateRes.json();
    assert.equal(stateJson.recentActivity.length, 16, 'GET /api/state must expose all 16 filmstrip activity entries');
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// 2. DiscoveryService.invalidateWindows() + listDaemonSessions() cache + passive backoff
// ============================================================================

test('2a. DiscoveryService.invalidateWindows() clears only windows/displays while preserving cachedPermissions and cachedSessions; listDaemonSessions() caches & coalesces', async () => {
  let winCalls = 0;
  let permCalls = 0;
  let sessCalls = 0;
  let releasePendingSess = null;

  const mockBridge = {
    getStatus: () => ({ binaryFound: true, connected: true }),
    async listDaemonSessions() {
      sessCalls += 1;
      if (sessCalls === 2) {
        return new Promise((resolve) => {
          releasePendingSess = () => resolve([{ session: 's-2', state: 'active', idle_seconds: 1 }]);
        });
      }
      return [{ session: `s-${sessCalls}`, state: 'active', idle_seconds: 1 }];
    },
    async callTool(name) {
      if (name === 'list_windows') {
        winCalls += 1;
        return {
          structuredContent: {
            windows: [
              {
                pid: 42,
                window_id: 99,
                app_name: `App${winCalls}`,
                title: `Win${winCalls}`,
                is_on_screen: true,
                bounds: { x: 0, y: 0, width: 300, height: 300 },
              },
            ],
          },
        };
      }
      if (name === 'agent_display') return { structuredContent: { displays: [] } };
      if (name === 'check_permissions') {
        permCalls += 1;
        return { structuredContent: { accessibility: true, screen_recording: true } };
      }
      return { structuredContent: {} };
    },
  };

  const svc = new DiscoveryService(mockBridge, {
    cacheTtlMs: 10_000,
    permissionsTtlMs: 15_000,
    sessionsTtlMs: 10_000,
  });

  const snap1 = await svc.getSnapshot();
  assert.equal(snap1.windows[0].appName, 'App1');
  assert.equal(winCalls, 1);
  assert.equal(permCalls, 1);
  assert.equal(sessCalls, 1);

  // invalidateWindows() MUST force list_windows refresh while keeping cachedPermissions & cachedSessions!
  svc.invalidateWindows();
  const snap2 = await svc.getSnapshot();
  assert.equal(snap2.windows[0].appName, 'App2');
  assert.equal(winCalls, 2);
  assert.equal(permCalls, 1, 'invalidateWindows() must preserve cachedPermissions');
  assert.equal(sessCalls, 1, 'invalidateWindows() must preserve cachedSessions');

  // Direct listDaemonSessions() reuses cachedSessions within TTL
  const cachedSess = await svc.listDaemonSessions();
  assert.equal(cachedSess[0].session, 's-1');
  assert.equal(sessCalls, 1, 'listDaemonSessions() must reuse cached sessions within TTL');

  // Full invalidate() clears sessions cache and concurrent listDaemonSessions() coalesce
  svc.invalidate();
  const p1 = svc.listDaemonSessions();
  const p2 = svc.listDaemonSessions();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sessCalls, 2, 'concurrent listDaemonSessions() must coalesce into one CLI poll');
  releasePendingSess();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1[0].session, 's-2');
  assert.equal(r2[0].session, 's-2');
});

test('2b. Sidecar passive session observer backs off exponentially when idle, reuses discovery session cache, and resets backoff immediately on activity', async () => {
  const dir = makeTempDir();
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  settingsStore.update({ autoPip: true });

  const pollTimes = [];
  let activeExternal = false;
  let passiveReported = 0;

  const bridge = createMockBridge({
    listDaemonSessions: async () => {
      pollTimes.push(Date.now());
      if (activeExternal) {
        return [{ session: 'ext-agent-1', state: 'active', idle_seconds: 1 }];
      }
      return [];
    },
  });
  const discovery = new DiscoveryService(bridge, {
    cacheTtlMs: 500,
    permissionsTtlMs: 15_000,
    sessionsTtlMs: 15,
  });

  const fakePm = {
    hasActiveRuns: () => false,
    getStatus: () => ({
      visible: false,
      lastActivityAt: 0,
      lastDirectActivityAt: 0,
      activeTarget: null,
      activeRuns: [],
    }),
    reportActivity: async (payload) => {
      if (payload.source === 'passive') passiveReported += 1;
      return { autoPopped: true };
    },
    destroy: async () => {},
  };

  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm-bo',
    viewerToken: 'vwr-bo',
    bridge,
    discovery,
    settingsStore,
    pipManager: fakePm,
    enablePassivePipObserver: true,
    passivePollBackoffMs: [30, 90, 180, 360],
    enableConversationWatcher: false,
    disableHostPreload: true,
  });

  try {
    // Wait long enough for 1st (30ms) + 2nd (90ms) + 3rd (180ms) idle polls (~330ms),
    // but far less than what a fixed 30ms interval would do (11+ polls!).
    await new Promise((r) => setTimeout(r, 340));
    assert.ok(pollTimes.length >= 2 && pollTimes.length <= 4, `expected backed-off 2-4 polls, got ${pollTimes.length}`);
    if (pollTimes.length >= 3) {
      const gap1 = pollTimes[1] - pollTimes[0];
      const gap2 = pollTimes[2] - pollTimes[1];
      assert.ok(gap2 > gap1, `backoff gap must grow (${gap1}ms -> ${gap2}ms)`);
    }

    // Now simulate activity via POST /api/pip/activity -> must reset backoff immediately to step 0 (30ms)!
    activeExternal = true;
    const beforeResetCount = pollTimes.length;
    await fetch(`${srv.origin}/api/pip/activity`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-bo', 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'click', pid: 42, windowId: 99, phase: 'finish' }),
    });
    // Wait 90ms (much less than 360ms max backoff!) -> poll must fire quickly and detect activeExternal!
    await new Promise((r) => setTimeout(r, 110));
    assert.ok(pollTimes.length > beforeResetCount, 'activity must reset passive poll backoff immediately');
    assert.ok(passiveReported >= 1, 'external session must be detected promptly after reset');
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// 3. MCP Proxy: listChanged, settings hot-sync, customDriverPath restart,
//    desktop+browser tracking & cursor safety, serialized notifySidecarActivity,
//    CuaMcpBridge.reconnect() + /api/driver/update --apply
// ============================================================================

test('3a. MCP proxy advertises capabilities.tools.listChanged, emits notifications/tools/list_changed on settings change, and restarts upstream on customDriverPath change', async () => {
  const dir = makeTempDir();
  const settingsPath = join(dir, 'settings.json');
  const settingsStore = createSettingsStore({ filePath: settingsPath });
  settingsStore.update({ toolProfile: 'desktop', customDriverPath: '' });

  const spawnedPaths = [];
  const spawnedProcs = [];

  const client = createRpcClient({
    settingsStore,
    settingsPollIntervalMs: 30,
    resolveBinary: ({ customPath } = {}) => customPath || '/default/cua-driver',
    spawnFn: (binPath) => {
      spawnedPaths.push(binPath);
      const proc = createFakeUpstream((msg, p) => {
        if (msg.method === 'initialize') {
          p.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                protocolVersion: '2025-06-18',
                capabilities: { tools: {} },
                instructions: 'Base.',
                serverInfo: { name: 'cua-driver', version: '0.73.0' },
              },
            })}\n`,
          );
        } else if (msg.method === 'tools/list') {
          p.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                tools: [{ name: 'list_windows' }, { name: 'browser_cdp' }, { name: 'move_cursor' }],
              },
            })}\n`,
          );
        } else if (msg.method === 'tools/call') {
          p.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { structuredContent: { ok: true, bin: binPath } },
            })}\n`,
          );
        }
      });
      spawnedProcs.push(proc);
      return proc;
    },
  });

  try {
    const init = await client.send('initialize', { protocolVersion: '2024-11-05' });
    assert.equal(init.result.capabilities?.tools?.listChanged, true, 'initialize must declare tools.listChanged=true');
    assert.deepEqual(spawnedPaths, ['/default/cua-driver']);

    // Mutate settings.json on disk to change toolProfile -> must emit notifications/tools/list_changed!
    const externalStore = createSettingsStore({ filePath: settingsPath });
    externalStore.update({ toolProfile: 'desktop+browser' });
    await new Promise((r) => setTimeout(r, 90));
    assert.ok(
      client.notifications.some((n) => n.method === 'notifications/tools/list_changed'),
      'profile change in settings.json must emit notifications/tools/list_changed',
    );
    const listAfter = await client.send('tools/list');
    assert.deepEqual(
      listAfter.result.tools.map((t) => t.name),
      ['list_windows', 'browser_cdp', 'annotate_screen', 'wait_for_user_step'],
    );

    // Mutate customDriverPath in settings.json -> must cleanly kill old upstream and respawn on new path!
    externalStore.update({ customDriverPath: '/custom/v2/cua-driver' });
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(spawnedProcs[0].killed, true, 'old upstream must be terminated when customDriverPath changes');
    assert.deepEqual(spawnedPaths, ['/default/cua-driver', '/custom/v2/cua-driver']);
    const callOnNew = await client.send('tools/call', { name: 'list_windows', arguments: {} });
    assert.equal(callOnNew.result.structuredContent.bin, '/custom/v2/cua-driver');
  } finally {
    client.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('3b. Canonical 0.88.2 desktop+browser tools track via browserTargetMap (cap 64) & sessionTargets, redact secrets, and never leak viewport coords into native window cursor', async () => {
  const browserTools = [
    'browser_prepare',
    'get_browser_state',
    'browser_cdp',
  ];
  for (const tool of browserTools) {
    assert.equal(GUI_ACTIVITY_TOOLS.has(tool), true, `${tool} must be in GUI_ACTIVITY_TOOLS`);
    assert.equal(DESKTOP_BROWSER_TOOLS.includes(tool), true, `${tool} must be in DESKTOP_BROWSER_TOOLS`);
  }
  assert.equal(GUI_ACTIVITY_TOOLS.has('browser'), true, 'packed browser must be in GUI_ACTIVITY_TOOLS');

  // Legacy viewport-coord guards remain fail-closed: browser_click & browser_pointer NEVER emit window cursor hints
  assert.equal(BROWSER_VIEWPORT_CURSOR_TOOLS.has('browser_click'), true);
  assert.equal(BROWSER_VIEWPORT_CURSOR_TOOLS.has('browser_pointer'), true);
  assert.equal(CURSOR_ACTION_TOOLS.has('browser'), true);
  assert.equal(CURSOR_ACTION_TOOLS.has('browser_click'), false);
  assert.equal(CURSOR_ACTION_TOOLS.has('browser_pointer'), false);
  assert.equal(extractCursorHintFromToolArgs('browser_click', { x: 120, y: 240 }), null);
  assert.equal(extractCursorHintFromToolArgs('browser_pointer', { action: 'drag', x: 10, y: 20, to_x: 90, to_y: 100 }), null);
  assert.deepEqual(extractCursorStepsFromToolArgs('browser_click', { x: 120, y: 240 }), []);
  assert.deepEqual(extractCursorStepsFromToolArgs('browser_pointer', { action: 'hover', x: 10, y: 20 }), []);

  // Packed browser redacts typed text & raw JS eval bodies; browser_cdp retains only method/tab_id/target_id (never raw params)
  const packedBrowserAct = extractActivityFromToolCall('browser', {
    profile: 'isolated',
    steps: [
      { type: { selector: '#pw', text: 'SUPER_SECRET_WEB_PASS' } },
      { eval: 'document.cookie' },
    ],
  });
  assert.equal(packedBrowserAct.stepSpec.args.steps[0].type.text, INPUT_TEXT_PLACEHOLDER);
  assert.equal(JSON.stringify(packedBrowserAct).includes('SUPER_SECRET_WEB_PASS'), false);
  assert.equal(JSON.stringify(packedBrowserAct).includes('document.cookie'), false);

  const cdpAct = extractActivityFromToolCall('browser_cdp', {
    target_id: 'tgt_1',
    tab_id: 'tab_1',
    method: 'Input.insertText',
    params: { text: 'SECRET_CDP_PAYLOAD' },
  });
  assert.equal(cdpAct.stepSpec.args.method, 'Input.insertText');
  assert.equal(JSON.stringify(cdpAct).includes('SECRET_CDP_PAYLOAD'), false);

  // End-to-end proxy test: get_browser_state binds target_id -> subsequent browser_cdp attributes pid/windowId/convId
  // and never leaks viewport coords into start cursor hint; browserTargetMap enforces cap=64 eviction
  const activities = [];
  const client = createRpcClient({
    profile: 'desktop+browser',
    binaryPath: '/fake/cua-driver',
    onToolActivity: (ev) => activities.push(ev),
    spawnFn: () =>
      createFakeUpstream((msg, proc) => {
        if (msg.method === 'initialize') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { capabilities: { tools: {} }, serverInfo: { name: 'cua-driver', version: '0.88.2' } },
            })}\n`,
          );
        } else if (msg.method === 'tools/call') {
          const name = msg.params.name;
          if (name === 'get_browser_state') {
            const idx = Number(msg.params.arguments?.pid || 500);
            proc.stdout.write(
              `${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: {
                  structuredContent: {
                    target_id: `tgt_${idx}`,
                    browser: { app_name: 'Google Chrome' },
                    tabs: [{ tab_id: 'tab_1' }],
                  },
                },
              })}\n`,
            );
          } else if (name === 'browser_prepare') {
            proc.stdout.write(
              `${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: {
                  structuredContent: {
                    target_id: 'tgt_prep',
                    pid: 700,
                    window_id: 701,
                    app_name: 'Brave Browser',
                  },
                },
              })}\n`,
            );
          } else {
            proc.stdout.write(
              `${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: { structuredContent: { ok: true } },
              })}\n`,
            );
          }
        }
      }),
  });

  try {
    await client.send('initialize', {});

    // 1. Bind target via get_browser_state
    await client.send('tools/call', {
      name: 'get_browser_state',
      arguments: { pid: 500, window_id: 900, session: 'sess-br', conversation_id: 'conv-br' },
    });

    // 2. Call browser_cdp with ONLY target_id + tab_id + viewport coords inside params — NO pid/window_id/session/conversation_id!
    activities.length = 0;
    await client.send('tools/call', {
      name: 'browser_cdp',
      arguments: {
        target_id: 'tgt_500',
        tab_id: 'tab_1',
        method: 'Input.dispatchMouseEvent',
        params: { type: 'mousePressed', x: 55, y: 77 },
      },
    });
    await new Promise((r) => setTimeout(r, 25));

    const startEv = activities.find((a) => a.tool === 'browser_cdp' && a.phase === 'start');
    const finishEv = activities.find((a) => a.tool === 'browser_cdp' && a.phase === 'finish');

    assert.ok(startEv);
    assert.equal(startEv.pid, 500);
    assert.equal(startEv.windowId, 900);
    assert.equal(startEv.app, 'Google Chrome');
    assert.equal(startEv.conversationId, 'conv-br');
    assert.equal(startEv.cursor, undefined, 'viewport coords inside CDP params MUST NOT attach as window cursor hint');

    assert.ok(finishEv);
    assert.equal(finishEv.pid, 500);
    assert.equal(finishEv.windowId, 900);
    assert.equal(finishEv.conversationId, 'conv-br');

    // 3. Call browser_cdp with unknown target_id but matching session -> falls back to sessionTargets!
    activities.length = 0;
    await client.send('tools/call', {
      name: 'browser_cdp',
      arguments: { target_id: 'tgt_unknown', tab_id: 'tab_1', session: 'sess-br', method: 'Page.navigate', params: { url: 'https://example.com' } },
    });
    const navStart = activities.find((a) => a.tool === 'browser_cdp' && a.phase === 'start');
    assert.equal(navStart.pid, 500);
    assert.equal(navStart.windowId, 900);
    assert.equal(navStart.conversationId, 'conv-br');

    // 4. browser_prepare binds tgt_prep -> browser_cdp resolves it cleanly
    await client.send('tools/call', {
      name: 'browser_prepare',
      arguments: { pid: 700, window_id: 701, conversation_id: 'conv-prep' },
    });
    activities.length = 0;
    await client.send('tools/call', {
      name: 'browser_cdp',
      arguments: { target_id: 'tgt_prep', tab_id: 'tab_1', method: 'Page.reload' },
    });
    await new Promise((r) => setTimeout(r, 25));
    const prepStart = activities.find((a) => a.tool === 'browser_cdp' && a.phase === 'start');
    assert.equal(prepStart.pid, 700);
    assert.equal(prepStart.windowId, 701);
    assert.equal(prepStart.app, 'Brave Browser');
    assert.equal(prepStart.conversationId, 'conv-prep');
    assert.equal(prepStart.cursor, undefined);

    // 5. Verify browserTargetMap cap=64 evicts oldest target_id after 65 additional bindings
    for (let i = 1; i <= 65; i += 1) {
      await client.send('tools/call', {
        name: 'get_browser_state',
        arguments: { pid: 1000 + i, window_id: 2000 + i, conversation_id: `conv-${i}` },
      });
    }
    activities.length = 0;
    // tgt_500 was the oldest and must have been evicted
    await client.send('tools/call', {
      name: 'browser_cdp',
      arguments: { target_id: 'tgt_500', tab_id: 'tab_1', method: 'Page.reload' },
    });
    const evictedStart = activities.find((a) => a.tool === 'browser_cdp' && a.phase === 'start');
    assert.equal(evictedStart.pid, null, 'browserTargetMap must evict entries beyond cap 64');

    // Most recent target (tgt_1065) must still resolve
    activities.length = 0;
    await client.send('tools/call', {
      name: 'browser_cdp',
      arguments: { target_id: 'tgt_1065', tab_id: 'tab_1', method: 'Page.reload' },
    });
    const recentStart = activities.find((a) => a.tool === 'browser_cdp' && a.phase === 'start');
    assert.equal(recentStart.pid, 1065);
    assert.equal(recentStart.windowId, 2065);
  } finally {
    client.close();
  }
});

test('3c. notifySidecarActivity serializes POSTs in strict FIFO order (finish never overtakes slow start) and bounds queue at 64', async () => {
  const dir = makeTempDir();
  const runtimePath = join(dir, 'runtime.json');
  writeRuntimeEndpoint({ origin: 'http://127.0.0.1:59999', port: 59999, token: 'tok', filePath: runtimePath });

  const deliveredPhases = [];
  let inFlight = 0;
  let maxConcurrent = 0;
  let releaseFirst = null;

  const fetchFn = async (_url, init) => {
    inFlight += 1;
    maxConcurrent = Math.max(maxConcurrent, inFlight);
    const body = JSON.parse(init.body);
    try {
      if (body.phase === 'start' && body.seq === 1) {
        await new Promise((r) => {
          releaseFirst = r;
        });
      }
      deliveredPhases.push(`${body.seq}:${body.phase}`);
      return { ok: true, status: 200 };
    } finally {
      inFlight -= 1;
    }
  };

  try {
    // Fire start (slow) followed immediately by finish (fast)
    notifySidecarActivity({ tool: 'click', phase: 'start', seq: 1 }, { filePath: runtimePath, fetchFn });
    notifySidecarActivity({ tool: 'click', phase: 'finish', seq: 1 }, { filePath: runtimePath, fetchFn });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(deliveredPhases.length, 0, 'finish MUST wait until start finishes');
    assert.equal(maxConcurrent, 1, 'notifications must never execute concurrently');
    releaseFirst();
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(deliveredPhases, ['1:start', '1:finish']);

    // Burst test: queue cap 64 while first request is blocked
    deliveredPhases.length = 0;
    let releaseBlocker = null;
    const burstDelivered = [];
    const burstFetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.seq === 0) {
        await new Promise((r) => {
          releaseBlocker = r;
        });
      }
      burstDelivered.push(body);
      return { ok: true, status: 200 };
    };

    notifySidecarActivity({ tool: 'click', phase: 'start', seq: 0 }, { filePath: runtimePath, fetchFn: burstFetch });
    for (let i = 1; i <= MAX_PENDING_ACTIVITY_NOTIFICATIONS + 20; i += 1) {
      notifySidecarActivity({ tool: 'click', phase: 'cursor', seq: i }, { filePath: runtimePath, fetchFn: burstFetch });
    }
    notifySidecarActivity({ tool: 'click', phase: 'finish', seq: 999 }, { filePath: runtimePath, fetchFn: burstFetch });
    await new Promise((r) => setTimeout(r, 15));
    releaseBlocker();
    await new Promise((r) => setTimeout(r, 40));

    // 1 active + at most 64 queued = at most 65 total delivered, and final finish(999) preserved!
    assert.ok(
      burstDelivered.length <= MAX_PENDING_ACTIVITY_NOTIFICATIONS + 1,
      `bounded queue must cap pending at ${MAX_PENDING_ACTIVITY_NOTIFICATIONS} (got ${burstDelivered.length})`,
    );
    assert.equal(burstDelivered.at(-1).seq, 999, 'terminal finish event must be preserved in FIFO order');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('3d. CuaMcpBridge.reconnect() cleanly respawns upgraded binary on next RPC and POST /api/driver/update {apply:true} triggers reconnect + discovery.invalidate', async () => {
  let spawnCount = 0;
  const procs = [];
  const bridge = new CuaMcpBridge({
    binaryPath: '/fake/cua-driver',
    spawnFn: () => {
      const idx = ++spawnCount;
      const proc = createFakeUpstream((msg, p) => {
        if (msg.method === 'initialize') {
          p.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                capabilities: { tools: {} },
                serverInfo: { name: 'cua-driver', version: idx === 1 ? '0.73.0' : '0.74.0' },
              },
            })}\n`,
          );
        } else if (msg.method === 'tools/call') {
          p.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { structuredContent: { spawnIdx: idx } },
            })}\n`,
          );
        }
      });
      procs.push(proc);
      return proc;
    },
    execFileFn: async (_bin, args) => {
      if (args[0] === 'update') {
        return { stdout: JSON.stringify({ updated: true, version: '0.74.0' }), stderr: '' };
      }
      return { stdout: '{}', stderr: '' };
    },
  });

  const dir = makeTempDir();
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  let invalidateCount = 0;
  const discovery = new DiscoveryService(bridge);
  const origInvalidate = discovery.invalidate.bind(discovery);
  discovery.invalidate = () => {
    invalidateCount += 1;
    return origInvalidate();
  };

  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm-upd',
    viewerToken: 'vwr-upd',
    bridge,
    discovery,
    settingsStore,
    enablePassivePipObserver: false,
    enableConversationWatcher: false,
    disableHostPreload: true,
  });

  try {
    const r1 = await bridge.callTool('list_windows', {});
    assert.equal(r1.structuredContent.spawnIdx, 1);
    assert.equal(bridge.getStatus().serverInfo.version, '0.73.0');

    // Dry-run update (apply: false) must NOT kill live MCP process
    const dryRes = await fetch(`${srv.origin}/api/driver/update`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-upd', 'Content-Type': 'application/json' },
      body: JSON.stringify({ apply: false }),
    });
    assert.equal(dryRes.status, 200);
    assert.equal(procs[0].killed, false);

    // Real upgrade (apply: true) MUST call bridge.reconnect() + discovery.invalidate()
    invalidateCount = 0;
    const applyRes = await fetch(`${srv.origin}/api/driver/update`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-upd', 'Content-Type': 'application/json' },
      body: JSON.stringify({ apply: true }),
    });
    assert.equal(applyRes.status, 200);
    assert.equal(procs[0].killed, true, 'old cua-driver MCP process must be torn down after update --apply');
    assert.ok(invalidateCount >= 1, 'discovery.invalidate() must be called after update --apply');

    // Next RPC call spawns fresh upgraded binary immediately without backoff
    const r2 = await bridge.callTool('list_windows', {});
    assert.equal(r2.structuredContent.spawnIdx, 2);
    assert.equal(bridge.getStatus().serverInfo.version, '0.74.0');
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// 4. Canonical cua-driver 0.88.2 sandbox `cua_script` exporter
// ============================================================================

test('4. format=cua_script generates executable cua.call() sandbox script restricted to 13-tool canonical 0.88.2 allowlist, canonicalizes legacy steps, excludes removed/unsafe tools, and preserves run_steps/run_script', async () => {
  assert.deepEqual(VALID_EXPORT_FORMATS, ['run_steps', 'run_script', 'cua_script']);
  assert.equal(RUN_STEPS_ALLOWED_TOOLS.size, 8);
  assert.equal(CUA_SCRIPT_ALLOWED_TOOLS.size, 13);

  const entries = [
    { id: 1, ts: 100, tool: 'launch_app', phase: 'finish', app: 'Calculator', stepSpec: { tool: 'launch_app', args: { name: 'Calculator', bundle_id: 'com.apple.calculator' } } },
    { id: 2, ts: 200, tool: 'list_apps', phase: 'finish', stepSpec: { tool: 'list_apps', args: {} } },
    { id: 3, ts: 300, tool: 'list_windows', phase: 'finish', stepSpec: { tool: 'list_windows', args: { pid: 42 } } },
    { id: 4, ts: 400, tool: 'get_window_state', phase: 'finish', pid: 42, windowId: 99, stepSpec: { tool: 'get_window_state', args: {} } },
    { id: 5, ts: 500, tool: 'move_cursor', phase: 'finish', pid: 42, windowId: 99, stepSpec: { tool: 'move_cursor', args: { x: 10, y: 20 } } },
    { id: 6, ts: 600, tool: 'click', phase: 'finish', pid: 42, windowId: 99, stepSpec: { tool: 'click', args: { role: 'AXButton', name: '7', modifier: ['cmd'], count: 2 } } },
    { id: 7, ts: 700, tool: 'type_text', phase: 'finish', pid: 42, windowId: 99, stepSpec: { tool: 'type_text', args: { text: 'SECRET_PASSWORD' } } },
    { id: 8, ts: 800, tool: 'clipboard_write', phase: 'finish', pid: 42, windowId: 99, stepSpec: { tool: 'clipboard_write', args: { text: 'SECRET_CLIP' } } },
    { id: 9, ts: 900, tool: 'kill_app', phase: 'finish', pid: 42, stepSpec: { tool: 'kill_app', args: { pid: 42 } } },
    { id: 10, ts: 1000, tool: 'verify_state', phase: 'finish', pid: 42, windowId: 99, stepSpec: { tool: 'verify_state', args: {} } },
    { id: 11, ts: 1100, tool: 'zoom', phase: 'finish', pid: 42, windowId: 99, stepSpec: { tool: 'zoom', args: { x: 10, y: 20 } } },
    {
      id: 12,
      ts: 1200,
      tool: 'run_steps',
      phase: 'finish',
      pid: 42,
      windowId: 99,
      stepSpec: {
        tool: 'run_steps',
        args: {},
        steps: [
          { tool: 'hover', args: { x: 5, y: 5 } },
          { tool: 'drag', args: { path: [[1, 2], [15, 20], [30, 40]] } },
          { tool: 'hotkey', args: { keys: ['command', 'c'] } },
        ],
      },
    },
    {
      id: 13,
      ts: 1300,
      tool: 'browser',
      phase: 'finish',
      app: 'Chrome',
      stepSpec: {
        tool: 'browser',
        args: {
          profile: 'isolated',
          steps: [
            { navigate: 'https://example.com' },
            { type: { selector: '#pw', text: 'SECRET_BROWSER_INPUT' } },
          ],
        },
      },
    },
  ];

  const exported = generateActivityExport(entries, { format: 'cua_script' });
  assert.equal(exported.ok, true);
  assert.equal(exported.format, 'cua_script');
  assert.match(exported.filename, /^agy-cua-script-\d{8}-\d{6}\.js$/);
  assert.equal(exported.stepCount, 11);
  assert.equal(exported.skippedCount, 0);
  assert.equal(exported.content.includes('cua.call("move_cursor"'), false);
  assert.equal(exported.content.includes('cua.call("hotkey"'), false);
  assert.equal(exported.content.includes('clipboard_write'), false);
  assert.equal(exported.content.includes('kill_app'), false);
  assert.equal(exported.content.includes('verify_state'), false);
  assert.equal(exported.content.includes('zoom'), false);
  assert.equal(exported.content.includes('SECRET_PASSWORD'), false);
  assert.equal(exported.content.includes('SECRET_CLIP'), false);
  assert.equal(exported.content.includes('SECRET_BROWSER_INPUT'), false);
  assert.equal(exported.content.includes('export '), false, 'sandbox script must be plain async body without ES module export');

  // Actually execute the generated cua_script inside an AsyncFunction sandbox with mock `cua.call`!
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const calls = [];
  const fn = new AsyncFunction('cua', exported.content);
  const ret = await fn({
    call: async (tool, args) => {
      assert.equal(CUA_SCRIPT_ALLOWED_TOOLS.has(tool), true, `disallowed tool invoked: ${tool}`);
      calls.push({ tool, args });
      return { ok: true };
    },
  });
  assert.deepEqual(ret, { ok: true, stepCount: 11 });
  assert.deepEqual(
    calls.map((c) => c.tool),
    ['launch_app', 'list_apps', 'list_windows', 'get_window_state', 'hover', 'click', 'type_text', 'hover', 'drag', 'press_key', 'browser'],
  );
  assert.equal(calls.find((c) => c.tool === 'type_text').args.text, INPUT_TEXT_PLACEHOLDER);
  assert.deepEqual(calls.find((c) => c.tool === 'drag').args.path, [[1, 2], [15, 20], [30, 40]]);
  assert.deepEqual(calls.find((c) => c.tool === 'press_key').args.modifiers, ['cmd']);
  assert.equal(calls.find((c) => c.tool === 'press_key').args.key, 'c');
  assert.equal(calls.find((c) => c.tool === 'browser').args.steps[1].type.text, INPUT_TEXT_PLACEHOLDER);

  // Verify HTTP route GET /api/activity/export?format=cua_script works for Admin and rejects Viewer (403)
  const dir = makeTempDir();
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  settingsStore.update({ autoPip: false });
  const pipManager = createPipManager({
    getServerInfo: () => ({ origin: 'http://127.0.0.1:1', port: 1, adminToken: 'adm' }),
    settingsStore,
    platform: 'linux',
    resolveCallerConversation: null,
  });
  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm-exp',
    viewerToken: 'vwr-exp',
    bridge: createMockBridge(),
    settingsStore,
    pipManager,
    enablePassivePipObserver: false,
    enableConversationWatcher: false,
    disableHostPreload: true,
  });

  try {
    await pipManager.reportActivity({
      tool: 'move_cursor',
      pid: 42,
      windowId: 99,
      phase: 'finish',
      stepSpec: { tool: 'move_cursor', args: { x: 1, y: 2 } },
    });
    await pipManager.reportActivity({
      tool: 'click',
      pid: 42,
      windowId: 99,
      phase: 'finish',
      stepSpec: { tool: 'click', args: { x: 50, y: 60 } },
    });
    await pipManager.reportActivity({
      tool: 'kill_app',
      pid: 42,
      phase: 'finish',
      stepSpec: { tool: 'kill_app', args: { pid: 42 } },
    });

    const viewerRes = await fetch(`${srv.origin}/api/activity/export?format=cua_script`, {
      headers: { 'X-Sidecar-Token': 'vwr-exp' },
    });
    assert.equal(viewerRes.status, 403);

    const adminRes = await fetch(`${srv.origin}/api/activity/export?format=cua_script`, {
      headers: { 'X-Sidecar-Token': 'adm-exp' },
    });
    assert.equal(adminRes.status, 200);
    const body = await adminRes.json();
    assert.equal(body.format, 'cua_script');
    assert.equal(body.stepCount, 2);
    assert.ok(body.content.includes('await cua.call("hover"'));
    assert.ok(body.content.includes('await cua.call("click"'));
    assert.equal(body.content.includes('kill_app'), false);
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// 5. Security & robustness: updater redirects/symlinks, SSE backpressure, iframe shim
// ============================================================================

test('5a. updater.mjs validates final redirected res.url against HTTPS GitHub allowlist and rejects symlinks with SYMLINK_REJECTED without mutating install dir', async () => {
  const dir = makeTempDir();
  try {
    const installDir = join(dir, 'installed');
    mkdirSync(installDir, { recursive: true });
    writeFileSync(join(installDir, 'package.json'), JSON.stringify({ name: 'agy-computer-use', version: '0.3.20' }));
    writeFileSync(join(installDir, 'plugin.json'), JSON.stringify({ name: 'agy-computer-use', version: '0.3.20' }));

    // 1. Disallowed redirect host must fail closed BEFORE reading body and cancel body stream
    let bodyRead = false;
    let bodyCancelled = false;
    const badRedirectUpdater = createPluginUpdater({
      repoRoot: installDir,
      fetchFn: async (url) => {
        if (url.includes('raw.githubusercontent.com')) {
          return { ok: true, status: 200, url, json: async () => ({ version: '0.3.25' }) };
        }
        if (url.includes('codeload.github.com')) {
          return {
            ok: true,
            status: 200,
            url: 'https://evil.example.com/malicious.tar.gz',
            body: {
              cancel: async () => {
                bodyCancelled = true;
              },
              getReader: () => {
                bodyRead = true;
                throw new Error('body should never be read');
              },
            },
            arrayBuffer: async () => {
              bodyRead = true;
              return new ArrayBuffer(0);
            },
          };
        }
        return { ok: false, status: 404 };
      },
    });
    await assert.rejects(
      () => badRedirectUpdater.applyUpdate(),
      (err) => err.code === 'DISALLOWED_REDIRECT' && /evil\.example\.com/.test(err.message),
    );
    assert.equal(bodyRead, false, 'redirected evil response body must NEVER be read');
    assert.equal(bodyCancelled, true, 'redirected evil response body stream must be cancelled');

    // 2. HTTP downgrade redirect must also fail closed
    const httpRedirectUpdater = createPluginUpdater({
      repoRoot: installDir,
      fetchFn: async (url) => {
        if (url.includes('raw.githubusercontent.com')) {
          return { ok: true, status: 200, url: 'http://raw.githubusercontent.com/downgrade/package.json', json: async () => ({ version: '0.3.25' }) };
        }
        return { ok: false, status: 404 };
      },
    });
    await assert.rejects(() => httpRedirectUpdater.checkForUpdate({ force: true }), (err) => err.code === 'DISALLOWED_REDIRECT');

    // 3. Allowed GitHub CDN redirect (objects.githubusercontent.com) + archive containing symlink -> SYMLINK_REJECTED, installDir untouched!
    const stageSym = join(dir, 'stage-sym', 'agy-computer-use-main');
    mkdirSync(join(stageSym, 'src'), { recursive: true });
    writeFileSync(join(stageSym, 'package.json'), JSON.stringify({ name: 'agy-computer-use', version: '0.3.25' }));
    writeFileSync(join(stageSym, 'plugin.json'), JSON.stringify({ name: 'agy-computer-use', version: '0.3.25' }));
    writeFileSync(join(stageSym, 'src', 'a_normal.mjs'), 'normal');
    symlinkSync('/etc/passwd', join(stageSym, 'src', 'z_evil_link'));

    const symTar = join(dir, 'sym.tar.gz');
    execFileSync('tar', ['-czf', symTar, '-C', join(dir, 'stage-sym'), 'agy-computer-use-main']);

    const symUpdater = createPluginUpdater({
      repoRoot: installDir,
      fetchFn: async (url) => {
        if (url.includes('raw.githubusercontent.com')) {
          return { ok: true, status: 200, url, json: async () => ({ version: '0.3.25' }) };
        }
        if (url.includes('codeload.github.com')) {
          const buf = readFileSync(symTar);
          return {
            ok: true,
            status: 200,
            url: 'https://objects.githubusercontent.com/github-production-release-asset/release.tar.gz',
            arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
          };
        }
        return { ok: false, status: 404 };
      },
    });

    await assert.rejects(() => symUpdater.applyUpdate(), (err) => err.code === 'SYMLINK_REJECTED');
    assert.equal(JSON.parse(readFileSync(join(installDir, 'package.json'), 'utf8')).version, '0.3.20', 'install dir must remain untouched on SYMLINK_REJECTED');
    assert.equal(existsSync(join(installDir, 'src', 'a_normal.mjs')), false, 'preflight symlink check must prevent partial writes');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('5b. SSE hub respects res.write() backpressure, resumes after drain, and disconnects persistently wedged clients after MAX_CONSECUTIVE_SSE_DROPS', () => {
  assert.equal(MAX_CONSECUTIVE_SSE_DROPS, 32);
  const hub = createEventHub({ maxClients: 8, heartbeatMs: 0 });

  function makeControllableRes() {
    const ee = new EventEmitter();
    ee.writableEnded = false;
    ee.destroyed = false;
    ee.writes = [];
    ee.nextWriteReturns = true;
    ee.writeHead = () => {};
    ee.write = (chunk) => {
      ee.writes.push(chunk);
      return ee.nextWriteReturns;
    };
    ee.end = () => {
      ee.writableEnded = true;
    };
    ee.destroy = () => {
      ee.destroyed = true;
    };
    return ee;
  }

  try {
    const healthy = makeControllableRes();
    const slow = makeControllableRes();
    const wedged = makeControllableRes();

    assert.equal(hub.attach(new EventEmitter(), healthy, { isAdmin: true }).accepted, true);
    assert.equal(hub.attach(new EventEmitter(), slow, { isAdmin: true }).accepted, true);
    assert.equal(hub.attach(new EventEmitter(), wedged, { isAdmin: true }).accepted, true);
    assert.equal(hub.getClientCount(), 3);

    // Trigger backpressure on slow & wedged clients on next write
    slow.nextWriteReturns = false;
    wedged.nextWriteReturns = false;
    const delivered1 = hub.broadcast('state-hint', { seq: 1 });
    assert.equal(delivered1, 3, 'the chunk that triggers backpressure was still accepted by res.write');
    assert.equal(slow.writes.length, 2);
    assert.equal(wedged.writes.length, 2);

    // Next broadcast skips slow & wedged while healthy still receives it!
    const delivered2 = hub.broadcast('state-hint', { seq: 2 });
    assert.equal(delivered2, 1, 'clogged clients must be skipped during backpressure');
    assert.equal(healthy.writes.length, 3);
    assert.equal(slow.writes.length, 2, 'slow client must not receive writes while draining');
    assert.equal(wedged.writes.length, 2, 'wedged client must not receive writes while draining');

    // Slow client drains and recovers cleanly
    slow.nextWriteReturns = true;
    slow.emit('drain');
    const delivered3 = hub.broadcast('state-hint', { seq: 3 });
    assert.equal(delivered3, 2, 'slow client must resume after drain while wedged remains skipped');
    assert.equal(slow.writes.length, 3);
    assert.equal(wedged.writes.length, 2);

    // Push wedged client to MAX_CONSECUTIVE_SSE_DROPS (already has 2 drops -> 30 more drops triggers destroy)
    for (let i = 0; i < MAX_CONSECUTIVE_SSE_DROPS - 2; i += 1) {
      hub.broadcast('state-hint', { seq: 100 + i });
    }
    assert.equal(wedged.destroyed, true, 'persistently wedged client must be destroyed after 32 consecutive drops');
    assert.equal(hub.getClientCount(), 2, 'healthy and recovered slow clients remain connected');
    assert.equal(healthy.destroyed, false);
    assert.equal(slow.destroyed, false);
  } finally {
    hub.closeAll();
  }
});

test('5c. FALLBACK_THEME_SHIM guards ev.source against untrusted cross-frame messages', () => {
  assert.ok(
    FALLBACK_THEME_SHIM.includes('if (ev.source && ev.source !== window.parent && ev.source !== window) return;'),
    'FALLBACK_THEME_SHIM must verify ev.source === window.parent || ev.source === window',
  );

  // Execute shim in a minimal mock window/document environment to verify runtime behavior
  let listener = null;
  const cssVars = new Map();
  let appliedTheme = '';
  const fakeParent = { role: 'parent' };
  const fakeWindow = {
    parent: fakeParent,
    addEventListener: (ev, fn) => {
      if (ev === 'message') listener = fn;
    },
  };
  const fakeDocument = {
    documentElement: {
      style: { setProperty: (k, v) => cssVars.set(k, v) },
      setAttribute: (k, v) => {
        if (k === 'data-theme') appliedTheme = v;
      },
    },
  };
  new Function('window', 'document', FALLBACK_THEME_SHIM)(fakeWindow, fakeDocument);
  assert.equal(typeof listener, 'function');

  // Untrusted sibling/popup source MUST be ignored
  listener({
    source: { role: 'evil-popup' },
    data: { type: 'theme-change', payload: { theme: 'evil', cssVariables: { '--bg': '#f00' } } },
  });
  assert.equal(appliedTheme, '');
  assert.equal(cssVars.size, 0);

  // Trusted window.parent source MUST apply theme
  listener({
    source: fakeParent,
    data: { type: 'theme-change', payload: { theme: 'dark', cssVariables: { '--bg': '#111' } } },
  });
  assert.equal(appliedTheme, 'dark');
  assert.equal(cssVars.get('--bg'), '#111');
});

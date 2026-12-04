import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { createCdpClient, createHostSidebarInjector } from '../src/cdp/injector.mjs';
import { CuaError, CuaMcpBridge } from '../src/cua/bridge.mjs';
import { FrameCaptureService } from '../src/cua/capture.mjs';
import { createPipManager } from '../src/pip/manager.mjs';
import {
  clearRuntimeEndpoint,
  readRuntimeEndpoint,
  writeRuntimeEndpoint,
} from '../src/pip/runtime-bridge.mjs';
import { createSettingsStore } from '../src/shared/settings.mjs';
import { createPluginUpdater } from '../src/shared/updater.mjs';
import { readJsonBody } from '../src/sidecar/http-utils.mjs';
import { createLivePaneServer } from '../src/sidecar/server.mjs';
import { createUpdateCoordinator } from '../src/sidecar/update-coordinator.mjs';

function makeTempDir(prefix = 'agy-cu-audit-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

function createMockPipChild({ failStdinWrite = false } = {}) {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.killed = false;
  child.exitCode = null;
  child.sent = [];

  if (failStdinWrite) {
    child.stdin.write = () => {
      const err = new Error('write EPIPE');
      err.code = 'EPIPE';
      child.stdin.emit('error', err);
      throw err;
    };
  } else {
    child.stdin.on('data', (chunk) => {
      for (const line of chunk.toString('utf8').split('\n').filter(Boolean)) {
        child.sent.push(JSON.parse(line));
      }
    });
  }

  child.kill = () => {
    child.killed = true;
    child.exitCode = 0;
    child.emit('exit', 0, 'SIGTERM');
  };
  return child;
}

test('/api/pip/show isolates background conversationId without stealing foreground and preserves manual show compatibility', async () => {
  const dir = makeTempDir('agy-cu-pip-iso-');
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  let activeHostConv = 'conv-a';
  const helperProcs = [];

  const mockDiscovery = {
    invalidate() {},
    async getSnapshot() {
      return {
        windows: [
          { pid: 101, windowId: 201, appName: 'AppA', title: 'WinA', bounds: { x: 0, y: 0, width: 800, height: 600 } },
          { pid: 102, windowId: 202, appName: 'AppB', title: 'WinB', bounds: { x: 10, y: 10, width: 600, height: 900 } },
        ],
        displays: [],
        recommendedTarget: { pid: 101, windowId: 201 },
      };
    },
  };

  let srv;
  const pipManager = createPipManager({
    getServerInfo: () => ({ origin: srv?.origin || 'http://127.0.0.1:55555', port: 55555, adminToken: 'adm-iso' }),
    settingsStore,
    discovery: mockDiscovery,
    getActiveConversationId: async () => activeHostConv,
    platform: 'darwin',
    ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
    spawnFn: () => {
      const c = createMockPipChild();
      helperProcs.push(c);
      return c;
    },
  });

  srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm-iso',
    viewerToken: 'view-iso',
    settingsStore,
    discovery: mockDiscovery,
    pipManager,
    enablePassivePipObserver: false,
    enableConversationWatcher: false,
    enableAutoUpdateCheck: false,
    disableHostPreload: true,
    bridge: {
      getStatus: () => ({ binaryFound: true, binaryPath: '/fake/cua-driver' }),
      listTools: async () => [],
      callTool: async () => ({ structuredContent: {} }),
      destroy: () => {},
    },
  });

  try {
    // 1. Manual show with no conversationId immediately pops in foreground conv-a.
    const fgRes = await fetch(`${srv.origin}/api/pip/show`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-iso', 'Content-Type': 'application/json' },
      body: JSON.stringify({ pid: 101, windowId: 201 }),
    }).then((r) => r.json());
    assert.equal(fgRes.ok, true);
    assert.equal(fgRes.shown, true);
    assert.equal(fgRes.runKey, 'manual:conv-a');
    assert.equal(helperProcs.length, 1);
    assert.equal(helperProcs[0].sent.filter((m) => m.cmd === 'show').length, 1);
    assert.equal(helperProcs[0].sent[0].windowId, 201);

    // 2. Explicit background conversationId registers run silently without stealing foreground PiP.
    const bgRes = await fetch(`${srv.origin}/api/pip/show`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-iso', 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: 'conv-b', pid: 102, windowId: 202 }),
    }).then((r) => r.json());
    assert.equal(bgRes.ok, true);
    assert.equal(bgRes.shown, false);
    assert.equal(bgRes.reason, 'background_conversation');
    assert.equal(bgRes.conversationId, 'conv-b');
    assert.equal(bgRes.runKey, 'manual:conv-b');
    // Foreground helper did NOT receive another show command and remains pinned on conv-a.
    assert.equal(helperProcs[0].sent.filter((m) => m.cmd === 'show').length, 1);
    assert.equal(pipManager.getStatus().displayedRunKey, 'manual:conv-a');
    assert.equal(pipManager.getStatus().activeTarget.windowId, 201);
    // Background run is tracked independently with its own target.
    const bgStatus = pipManager.getStatus({ conversationId: 'conv-b' });
    assert.equal(bgStatus.activeTarget.windowId, 202);
    assert.deepEqual(bgStatus.activeTargetBounds, { width: 600, height: 900 });

    // 3. Non-manual show with background conversationId also stays isolated.
    const bgAutoRes = await fetch(`${srv.origin}/api/pip/show`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-iso', 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: 'conv-b', manual: false }),
    }).then((r) => r.json());
    assert.equal(bgAutoRes.shown, false);
    assert.equal(bgAutoRes.reason, 'background_conversation');
    assert.equal(helperProcs[0].sent.filter((m) => m.cmd === 'show').length, 1);

    // 4. Background show without explicit pid/windowId must NOT inherit conv-a's displayed target.
    const bgNoTarget = await fetch(`${srv.origin}/api/pip/show`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-iso', 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversation_id: 'conv-c', appName: 'NonExistentApp' }),
    }).then((r) => r.json());
    assert.equal(bgNoTarget.shown, false);
    assert.equal(bgNoTarget.reason, 'background_conversation');
    assert.equal(pipManager.getStatus({ conversationId: 'conv-c' }).activeTarget, null);

    // 5. Switching host active conversation to conv-b reveals conv-b's pre-registered run automatically.
    activeHostConv = 'conv-b';
    const switchRes = await fetch(`${srv.origin}/api/host/context`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-iso', 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: 'conv-b' }),
    }).then((r) => r.json());
    assert.equal(switchRes.ok, true);
    assert.equal(switchRes.displayedRunKey, 'manual:conv-b');
    const shows = helperProcs[0].sent.filter((m) => m.cmd === 'show');
    assert.equal(shows.length, 2);
    assert.equal(shows[1].windowId, 202);

    // 6. Explicit conversationId matching foreground conv-b pops immediately.
    const sameConvRes = await fetch(`${srv.origin}/api/pip/show`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-iso', 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: 'conv-b', pid: 102, windowId: 202 }),
    }).then((r) => r.json());
    assert.equal(sameConvRes.shown, true);
    assert.equal(sameConvRes.runKey, 'manual:conv-b');
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('PiP manager handles stdin EPIPE safely, rolls back displayedRunKey on write failure, and guards stale helper stdout', async () => {
  const dir = makeTempDir('agy-cu-pip-epipe-');
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  let spawnCount = 0;
  const spawned = [];

  const pipManager = createPipManager({
    getServerInfo: () => ({ origin: 'http://127.0.0.1:55555', port: 55555, adminToken: 'adm' }),
    settingsStore,
    platform: 'darwin',
    ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
    spawnFn: () => {
      spawnCount += 1;
      const c = createMockPipChild({ failStdinWrite: spawnCount === 1 });
      spawned.push(c);
      return c;
    },
  });

  try {
    // First helper's stdin fails with EPIPE -> must not throw unhandled error, must fail closed & roll back displayedRunKey.
    const failedShow = await pipManager.show({ pid: 10, windowId: 20, manual: true });
    assert.equal(failedShow.shown, false);
    assert.equal(failedShow.reason, 'helper_write_failed');
    assert.equal(pipManager.getStatus().visible, false);
    assert.equal(pipManager.getStatus().displayedRunKey, '');

    // Exit first helper and spawn second healthy helper.
    const firstChild = spawned[0];
    firstChild.kill();
    const okShow = await pipManager.show({ pid: 10, windowId: 20, manual: true });
    assert.equal(okShow.shown, true);
    assert.equal(pipManager.getStatus().visible, true);

    // Stale stdout event from dead first helper must NOT affect active second helper state!
    firstChild.stdout.write(`${JSON.stringify({ event: 'closed' })}\n`);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(pipManager.getStatus().visible, true);
    assert.equal(pipManager.getStatus().displayedRunKey, 'manual:global');
  } finally {
    pipManager.destroy();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('PiP manager skips redundant transcript directory scans on cursor events for already-attributed sessions', async () => {
  const dir = makeTempDir('agy-cu-pip-cursor-');
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  let transcriptLookups = 0;

  const pipManager = createPipManager({
    getServerInfo: () => ({ origin: 'http://127.0.0.1:55555', port: 55555, adminToken: 'adm' }),
    settingsStore,
    discovery: {
      invalidate() {},
      async getSnapshot() {
        return {
          windows: [{ pid: 77, windowId: 88, appName: 'Calc', bounds: { x: 0, y: 0, width: 300, height: 500 } }],
          displays: [],
        };
      },
    },
    resolveCallerConversation: async () => {
      transcriptLookups += 1;
      return 'conv-fast';
    },
    platform: 'darwin',
    ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
    spawnFn: () => createMockPipChild(),
  });

  try {
    await pipManager.reportActivity({
      tool: 'click',
      session: 'sess-1',
      pid: 77,
      windowId: 88,
      phase: 'start',
    });
    const lookupsAfterStart = transcriptLookups;
    assert.equal(lookupsAfterStart, 1);

    // Rapid cursor events for the same already-attributed session must skip redundant transcript scans.
    const c1 = await pipManager.reportActivity({
      tool: 'click',
      session: 'sess-1',
      phase: 'cursor',
      cursor: { x: 100, y: 120, coordSpace: 'window', action: 'click' },
    });
    const c2 = await pipManager.reportActivity({
      tool: 'click',
      session: 'sess-1',
      phase: 'cursor',
      cursor: { x: 150, y: 200, coordSpace: 'window', action: 'click' },
    });
    assert.equal(c1.cursorUpdated, true);
    assert.equal(c2.cursorUpdated, true);
    assert.equal(transcriptLookups, lookupsAfterStart);
  } finally {
    pipManager.destroy();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('updater fails closed when git state inspection fails and blocks idle auto-hot-update', async () => {
  const dir = makeTempDir('agy-cu-upd-fc-');
  try {
    mkdirSync(join(dir, '.git'), { recursive: true });
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'agy-computer-use', version: '0.3.15', repository: { url: 'https://github.com/LuisTheAbysswalker/agy-computer-use.git' } }),
    );
    const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
    settingsStore.update({ autoInstallUpdates: true });

    const gitCalls = [];
    const updater = createPluginUpdater({
      repoRoot: dir,
      fetchFn: async (url) => {
        if (url.includes('raw.githubusercontent.com')) {
          return { ok: true, status: 200, json: async () => ({ version: '0.3.16' }) };
        }
        return { ok: false, status: 403, json: async () => ({}) };
      },
      execFileSyncFn: (cmd, args) => {
        gitCalls.push([cmd, ...args]);
        if (args[0] === 'status') {
          throw new Error('git status timed out');
        }
        return 'main\n';
      },
    });

    const check = await updater.checkForUpdate({ force: true });
    assert.equal(check.hasUpdate, true);
    assert.equal(check.installMode, 'git');
    assert.equal(check.gitStateAvailable, false);
    assert.equal(check.dirtyWorkingTree, true);

    await assert.rejects(() => updater.applyUpdate(), (err) => err.code === 'GIT_STATE_UNAVAILABLE');
    assert.equal(gitCalls.some((c) => c[1] === 'merge' || c[1] === 'fetch'), false);

    // UpdateCoordinator also refuses auto-install when gitStateAvailable === false even if dirtyWorkingTree was omitted.
    let applyCount = 0;
    const coord = createUpdateCoordinator({
      settingsStore,
      pluginUpdater: {
        async applyUpdate() {
          applyCount += 1;
          return { updated: true };
        },
      },
      idleHotUpdateGraceMs: 0,
    });
    coord.publishUpdateNotice({
      hasUpdate: true,
      currentVersion: '0.3.15',
      latestVersion: '0.3.16',
      installMode: 'git',
      gitStateAvailable: false,
      dirtyWorkingTree: false,
    });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(applyCount, 0);
    coord.stop();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CDP createCdpClient rejects immediately on pre-open close / send throw, and injector isolates failing hub windows', async () => {
  // 1. Pre-open close rejects immediately instead of waiting for timeoutMs
  class CloseBeforeOpenWS extends EventEmitter {
    constructor() {
      super();
      this.readyState = 0;
      setImmediate(() => this.emit('close'));
    }
    addEventListener(ev, fn) { this.on(ev, fn); }
    close() {}
  }
  const t0 = Date.now();
  await assert.rejects(
    () => createCdpClient('ws://127.0.0.1:1/page/1', { WebSocketImpl: CloseBeforeOpenWS, timeoutMs: 2_000 }),
    /closed before open/i,
  );
  assert.ok(Date.now() - t0 < 500);

  // 2. Synchronous socket.send throw rejects immediately without leaking pending timer
  class ThrowingSendWS extends EventEmitter {
    constructor() {
      super();
      this.readyState = 1;
      setImmediate(() => this.emit('open'));
    }
    addEventListener(ev, fn) { this.on(ev, fn); }
    send() { throw new Error('socket send failed'); }
    close() {}
  }
  const client = await createCdpClient('ws://127.0.0.1:1/page/2', { WebSocketImpl: ThrowingSendWS, timeoutMs: 2_000 });
  await assert.rejects(() => client.send('Runtime.evaluate', {}, 5_000), /socket send failed/);
  client.close();

  // 3. Multi-hub isolation: failing Hub 1 must not block healthy Hub 2 during sync() or dispose()
  const dir = makeTempDir('agy-cu-cdp-iso-');
  try {
    const portFile = join(dir, 'DevToolsActivePort');
    writeFileSync(portFile, '9222\n/devtools/browser/test\n', 'utf8');
    const touchedUrls = [];
    const injector = createHostSidebarInjector({
      portFilePath: portFile,
      pollIntervalMs: 0,
      getServerInfo: () => ({ port: 54321, adminToken: 'tok' }),
      fetchFn: async () => ({
        ok: true,
        async json() {
          return [
            { type: 'page', title: 'Dead - Antigravity', url: 'https://127.0.0.1:4444/c/1', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/dead' },
            { type: 'page', title: 'Live - Antigravity', url: 'https://127.0.0.1:4444/c/2', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/live' },
          ];
        },
      }),
      connectFn: async (wsUrl) => {
        touchedUrls.push(wsUrl);
        if (wsUrl.endsWith('/dead')) {
          throw new Error('Target closed');
        }
        return {
          async send() {
            return { result: { value: { status: 'mounted' } } };
          },
          close() {},
        };
      },
    });

    const st = await injector.sync();
    assert.equal(st.mounted, true);
    assert.equal(st.lastError, '');
    assert.deepEqual(touchedUrls, ['ws://127.0.0.1:9222/dead', 'ws://127.0.0.1:9222/live']);

    touchedUrls.length = 0;
    await injector.setEnabled(false);
    assert.equal(injector.getStatus().mounted, false);
    assert.deepEqual(touchedUrls, ['ws://127.0.0.1:9222/dead', 'ws://127.0.0.1:9222/live']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readJsonBody settles promptly on premature client close/abort and preserves BODY_TOO_LARGE precedence', async () => {
  // 1. Premature close with complete=false rejects with REQUEST_ABORTED
  const reqClose = new EventEmitter();
  reqClose.complete = false;
  const pClose = readJsonBody(reqClose, 1024);
  reqClose.emit('data', Buffer.from('{"partial":'));
  reqClose.emit('close');
  await assert.rejects(() => pClose, (err) => err instanceof CuaError && err.code === 'REQUEST_ABORTED');

  // 2. Aborted event rejects with REQUEST_ABORTED
  const reqAbort = new EventEmitter();
  reqAbort.complete = false;
  const pAbort = readJsonBody(reqAbort, 1024);
  reqAbort.emit('aborted');
  await assert.rejects(() => pAbort, (err) => err instanceof CuaError && err.code === 'REQUEST_ABORTED');

  // 3. Oversized payload rejects with BODY_TOO_LARGE even when req.destroy() synchronously emits 'close'
  const reqBig = new EventEmitter();
  reqBig.complete = false;
  reqBig.destroy = () => reqBig.emit('close');
  const pBig = readJsonBody(reqBig, 16);
  reqBig.emit('data', Buffer.alloc(32, 65));
  await assert.rejects(() => pBig, (err) => err instanceof CuaError && err.code === 'BODY_TOO_LARGE');
});

test('CuaMcpBridge.setCustomBinaryPath rejects in-flight RPC immediately without waiting for timeout', async () => {
  let spawnCalls = 0;
  const bridge = new CuaMcpBridge({
    binaryPath: '/fake/driver-a',
    callTimeoutMs: 5_000,
    spawnFn: (bin) => {
      spawnCalls += 1;
      const proc = new EventEmitter();
      proc.stdin = new PassThrough();
      proc.stdout = new PassThrough();
      proc.stderr = new PassThrough();
      proc.killed = false;
      proc.kill = () => {
        proc.killed = true;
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
          const msg = JSON.parse(line);
          if (msg.method === 'initialize') {
            proc.stdout.write(
              `${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { serverInfo: { name: bin } } })}\n`,
            );
          } else if (msg.method === 'tools/call' && bin === '/fake/driver-b') {
            proc.stdout.write(
              `${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { structuredContent: { bin } } })}\n`,
            );
          }
          // Intentionally hold driver-a tools/call pending
        }
      });
      return proc;
    },
  });

  try {
    const pendingCall = bridge.callTool('slow_tool', {});
    await new Promise((r) => setTimeout(r, 25));
    const t0 = Date.now();
    bridge.setCustomBinaryPath('/fake/driver-b');
    await assert.rejects(() => pendingCall, (err) => err instanceof CuaError && err.code === 'DISCONNECTED');
    assert.ok(Date.now() - t0 < 500, 'In-flight RPC must fail immediately on custom binary switch');

    // Subsequent call immediately uses new binary path without backoff delay.
    const nextRes = await bridge.callTool('fast_tool', {});
    assert.equal(nextRes.structuredContent.bin, '/fake/driver-b');
    assert.equal(spawnCalls, 2);
  } finally {
    bridge.destroy();
  }
});

test('FrameCaptureService.clearCache prevents stale in-flight frames from poisoning micro-cache or clobbering newer in-flight captures', async () => {
  const resolvers = [];
  const mockBridge = {
    callTool() {
      return new Promise((resolve) => {
        resolvers.push(resolve);
      });
    },
  };

  const svc = new FrameCaptureService(mockBridge, { microCacheTtlMs: 5_000 });
  const stalePromise = svc.capture({ pid: 10, windowId: 20, maxDimension: 680 });
  assert.equal(resolvers.length, 1);

  // Clear cache mid-flight (e.g. window moved to virtual display).
  svc.clearCache();

  // New capture must NOT coalesce onto stalePromise; it triggers a fresh bridge call.
  const freshPromise = svc.capture({ pid: 10, windowId: 20, maxDimension: 680 });
  assert.equal(resolvers.length, 2);

  // Resolve fresh capture first.
  const freshBytes = Buffer.from('fresh-frame-v2');
  resolvers[1]({
    content: [{ type: 'image', mimeType: 'image/jpeg', data: freshBytes.toString('base64') }],
    structuredContent: { screenshot_width: 680, screenshot_height: 400 },
  });
  const freshFrame = await freshPromise;
  assert.deepEqual(freshFrame.buffer, freshBytes);

  // Resolve stale capture AFTER fresh capture completed.
  const staleBytes = Buffer.from('stale-frame-v1');
  resolvers[0]({
    content: [{ type: 'image', mimeType: 'image/jpeg', data: staleBytes.toString('base64') }],
    structuredContent: { screenshot_width: 680, screenshot_height: 400 },
  });
  await stalePromise;

  // Next capture hits micro-cache and MUST return freshFrame (NOT overwritten by staleBytes).
  const cachedFrame = await svc.capture({ pid: 10, windowId: 20, maxDimension: 680 });
  assert.equal(resolvers.length, 2);
  assert.deepEqual(cachedFrame.buffer, freshBytes);
  assert.equal(cachedFrame.etag, freshFrame.etag);
});

test('readRuntimeEndpoint caches by mtime+size, reflects updates/deletes, and isolates caller mutations', async () => {
  const dir = makeTempDir('agy-cu-rt-cache-');
  const filePath = join(dir, 'runtime.json');
  try {
    assert.equal(readRuntimeEndpoint(filePath), null);

    writeRuntimeEndpoint({ origin: 'http://127.0.0.1:11111', port: 11111, token: 'tok-1', pid: process.pid, filePath });
    const first = readRuntimeEndpoint(filePath);
    assert.equal(first.origin, 'http://127.0.0.1:11111');
    assert.equal(first.token, 'tok-1');

    // Mutating returned object must not pollute cached copy.
    first.token = 'corrupted';
    const second = readRuntimeEndpoint(filePath);
    assert.equal(second.token, 'tok-1');

    // Overwriting endpoint invalidates cache immediately even within the same millisecond.
    writeRuntimeEndpoint({ origin: 'http://127.0.0.1:22222', port: 22222, token: 'tok-2', pid: process.pid, filePath });
    const third = readRuntimeEndpoint(filePath);
    assert.equal(third.origin, 'http://127.0.0.1:22222');
    assert.equal(third.token, 'tok-2');

    // Clearing endpoint invalidates cache and returns null.
    clearRuntimeEndpoint({ pid: process.pid, filePath });
    assert.equal(readRuntimeEndpoint(filePath), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

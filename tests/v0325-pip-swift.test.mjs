import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createPipManager, formatActionLabel } from '../src/pip/manager.mjs';
import { createSettingsStore } from '../src/shared/settings.mjs';
import { createControlRouteHandler } from '../src/sidecar/routes-control.mjs';
import { createDiskReloadWatcher, isLivePaneBusyForReload } from '../sidecars/live_pane/main.mjs';
import { readAllSwiftSource } from './helpers/swift-fixture.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SWIFT_SRC = readAllSwiftSource();

function makeTempDir() {
  return mkdtempSync(join(tmpdir(), 'agy-cu-v0325-pip-'));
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

function createFakeHttpReqRes(bodyObj) {
  const req = new PassThrough();
  req.method = 'POST';
  req.headers = { 'content-type': 'application/json' };
  const payload = JSON.stringify(bodyObj);
  queueMicrotask(() => {
    req.end(payload);
  });

  let statusCode = 0;
  let headers = {};
  let rawBody = '';
  const res = {
    headersSent: false,
    writeHead(code, hdrs = {}) {
      statusCode = code;
      headers = hdrs;
      res.headersSent = true;
    },
    end(chunk = '') {
      rawBody += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk || '');
    },
    getResult() {
      return { statusCode, headers, body: rawBody ? JSON.parse(rawBody) : null };
    },
  };
  return { req, res };
}

test('v0.3.25 storm dedup: same-run unchanged reportActivity skips displayRun/cmd:show, still emits pip+cursor, and re-shows on target/bounds/settings/anchorRect change', async () => {
  const dir = makeTempDir();
  try {
    const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
    const { proc, sent } = createFakePipChild();
    const events = [];
    let anchorCalls = 0;
    let currentAnchor = { x: 100, y: 80, width: 1200, height: 800 };
    let windows = [
      { pid: 100, windowId: 200, appName: 'Calculator', bounds: { x: 10, y: 20, width: 230, height: 408 } },
      { pid: 101, windowId: 201, appName: 'Safari', bounds: { x: 40, y: 40, width: 1200, height: 800 } },
    ];
    const mgr = createPipManager({
      getServerInfo: () => ({ origin: 'http://127.0.0.1:55555', port: 55555, adminToken: 'adm' }),
      settingsStore,
      discovery: { getSnapshot: async () => ({ windows }), invalidateWindows() {}, invalidate() {} },
      getAnchorBounds: async () => {
        anchorCalls += 1;
        return { ...currentAnchor };
      },
      anchorCacheTtlMs: 4_000,
      onEvent: (type, payload) => events.push({ type, payload }),
      platform: 'darwin',
      ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
      spawnFn: () => proc,
    });

    // 1. First tool call pops PiP -> 1 cmd:show
    const r1 = await mgr.reportActivity({
      tool: 'click',
      pid: 100,
      windowId: 200,
      app: 'Calculator',
      session: 'storm-s1',
      phase: 'start',
    });
    assert.equal(r1.autoPopped, true);
    assert.equal(sent.filter((m) => m.cmd === 'show').length, 1);
    assert.equal(anchorCalls, 1);

    // 2. Five consecutive tool calls on the same run/window/bounds/settings -> ZERO extra cmd:show or anchor lookups!
    const pipEventsBefore = events.filter((e) => e.type === 'pip').length;
    for (let i = 0; i < 5; i += 1) {
      const r = await mgr.reportActivity({
        tool: i % 2 === 0 ? 'click' : 'type_text',
        pid: 100,
        windowId: 200,
        app: 'Calculator',
        session: 'storm-s1',
        phase: i % 2 === 0 ? 'finish' : 'start',
        cursor: i === 2 ? { coordSpace: 'window', x: 115, y: 204, action: 'click' } : null,
      });
      assert.equal(r.autoPopped, true);
      assert.equal(r.deduped, true);
    }
    assert.equal(sent.filter((m) => m.cmd === 'show').length, 1, 'must NOT spam cmd:show on unchanged same-run activity');
    assert.equal(anchorCalls, 1, 'must NOT re-query anchor bounds on deduped activity');
    assert.equal(sent.filter((m) => m.cmd === 'cursor').length, 1, 'cursor updates must still push to helper');
    assert.equal(
      events.filter((e) => e.type === 'pip').length,
      pipEventsBefore + 5,
      'each deduped activity emits one pip SSE update',
    );
    assert.equal(mgr.getStatus().actionTool, 'click');

    // 3. Target window bounds change (resized) -> MUST re-send cmd:show with updated dims
    windows[0].bounds = { x: 10, y: 20, width: 900, height: 600 };
    const rResize = await mgr.reportActivity({
      tool: 'click',
      pid: 100,
      windowId: 200,
      app: 'Calculator',
      session: 'storm-s1',
      phase: 'start',
    });
    assert.equal(rResize.deduped, undefined);
    assert.equal(sent.filter((m) => m.cmd === 'show').length, 2, 'bounds change must trigger cmd:show');
    assert.ok(sent.at(-1).width > sent.at(-1).height, 'landscape bounds must resize PiP to landscape');

    // 4. Target window switch -> MUST re-send cmd:show with new windowId
    const rSwitch = await mgr.reportActivity({
      tool: 'click',
      pid: 101,
      windowId: 201,
      app: 'Safari',
      session: 'storm-s1',
      phase: 'start',
    });
    assert.equal(rSwitch.deduped, undefined);
    assert.equal(sent.filter((m) => m.cmd === 'show').length, 3);
    assert.equal(sent.at(-1).windowId, 201);

    // 5. Settings change (pipCorner) -> MUST re-send cmd:show with new corner
    settingsStore.update({ pipCorner: 'bottom-right' });
    await mgr.reportActivity({
      tool: 'click',
      pid: 101,
      windowId: 201,
      app: 'Safari',
      session: 'storm-s1',
      phase: 'finish',
    });
    assert.equal(sent.filter((m) => m.cmd === 'show').length, 4);
    assert.equal(sent.at(-1).corner, 'bottom-right');

    await mgr.destroy();

    // 6. Anchor rect change (user moves/resizes host window) -> MUST re-send cmd:show with new anchorRect, then dedup again
    const { proc: proc2, sent: sent2 } = createFakePipChild();
    let hostAnchor = { x: 100, y: 80, width: 1200, height: 800 };
    const mgr2 = createPipManager({
      getServerInfo: () => ({ origin: 'http://127.0.0.1:55555', port: 55555, adminToken: 'adm' }),
      settingsStore,
      discovery: { getSnapshot: async () => ({ windows }), invalidateWindows() {}, invalidate() {} },
      getAnchorBounds: async () => ({ ...hostAnchor }),
      anchorCacheTtlMs: 0,
      platform: 'darwin',
      ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
      spawnFn: () => proc2,
    });
    await mgr2.reportActivity({ tool: 'click', pid: 100, windowId: 200, app: 'Calculator', session: 'anchor-s1', phase: 'start' });
    assert.equal(sent2.filter((m) => m.cmd === 'show').length, 1);
    assert.deepEqual(sent2.at(-1).anchorRect, { x: 100, y: 80, width: 1200, height: 800 });

    // Unchanged anchor -> deduped (zero extra cmd:show)
    const rSameAnchor = await mgr2.reportActivity({ tool: 'click', pid: 100, windowId: 200, app: 'Calculator', session: 'anchor-s1', phase: 'finish' });
    assert.equal(rSameAnchor.deduped, true);
    assert.equal(sent2.filter((m) => m.cmd === 'show').length, 1);

    // Host window moved/resized -> MUST send fresh cmd:show with updated anchorRect!
    hostAnchor = { x: 320, y: 120, width: 1360, height: 860 };
    const rMovedAnchor = await mgr2.reportActivity({ tool: 'type_text', pid: 100, windowId: 200, app: 'Calculator', session: 'anchor-s1', phase: 'start' });
    assert.equal(rMovedAnchor.deduped, undefined);
    assert.equal(sent2.filter((m) => m.cmd === 'show').length, 2);
    assert.deepEqual(sent2.at(-1).anchorRect, { x: 320, y: 120, width: 1360, height: 860 });

    // Repeat at new anchor -> deduped again
    const rSteadyAgain = await mgr2.reportActivity({ tool: 'type_text', pid: 100, windowId: 200, app: 'Calculator', session: 'anchor-s1', phase: 'finish' });
    assert.equal(rSteadyAgain.deduped, true);
    assert.equal(sent2.filter((m) => m.cmd === 'show').length, 2);

    await mgr2.destroy();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v0.3.25 hide forwards userDismissed flag cleanly across explicit dismiss, auto-hide, and conversation switch', async () => {
  const dir = makeTempDir();
  try {
    const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
    const { proc, sent } = createFakePipChild();
    const mgr = createPipManager({
      getServerInfo: () => ({ origin: 'http://127.0.0.1:55555', port: 55555, adminToken: 'adm' }),
      settingsStore,
      platform: 'darwin',
      ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
      spawnFn: () => proc,
    });

    await mgr.setActiveConversation('conv-1');
    await mgr.reportActivity({ tool: 'click', pid: 100, windowId: 200, app: 'Calc', session: 's1', conversationId: 'conv-1' });
    mgr.hide({ userDismissed: true });
    assert.deepEqual(sent.at(-1), { cmd: 'hide', userDismissed: true });

    await mgr.show({ pid: 100, windowId: 200, appName: 'Calc', manual: true, conversationId: 'conv-1' });
    mgr.hide({ userDismissed: false });
    assert.deepEqual(sent.at(-1), { cmd: 'hide', userDismissed: false });

    await mgr.show({ pid: 100, windowId: 200, appName: 'Calc', manual: true, conversationId: 'conv-1' });
    await mgr.setActiveConversation('conv-2');
    assert.deepEqual(sent.at(-1), { cmd: 'hide', userDismissed: false });

    await mgr.destroy();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v0.3.25 startRecording timeout rollback sends stopRecording(emitIfIdle:false) before resetting state', async () => {
  const dir = makeTempDir();
  try {
    const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
    const { proc, sent } = createFakePipChild();
    const recEvents = [];
    const mgr = createPipManager({
      getServerInfo: () => ({ origin: 'http://127.0.0.1:55555', port: 55555, adminToken: 'adm' }),
      settingsStore,
      recordingDir: join(dir, 'rec'),
      recordingTimeoutMs: 40,
      onEvent: (type, payload) => {
        if (type === 'recording') recEvents.push(payload);
      },
      platform: 'darwin',
      ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
      spawnFn: () => proc,
    });

    await mgr.show({ pid: 100, windowId: 200, appName: 'Calc', manual: true });

    // Keep event loop alive while unref'd startRecording timeout fires on a mocked EventEmitter child.
    const keepLoopAlive = setTimeout(() => {}, 1_000);
    try {
      await assert.rejects(
        () => mgr.startRecording({ pid: 100, windowId: 200, appName: 'Calc', fps: 60 }),
        (err) => err?.code === 'TIMEOUT',
      );
    } finally {
      clearTimeout(keepLoopAlive);
    }

    const startIdx = sent.findIndex((m) => m.cmd === 'startRecording');
    const stopIdx = sent.findIndex((m) => m.cmd === 'stopRecording');
    assert.ok(startIdx >= 0 && stopIdx > startIdx, 'must send stopRecording after startRecording timeout');
    assert.deepEqual(sent[stopIdx], { cmd: 'stopRecording', emitIfIdle: false });

    const status = mgr.getRecordingStatus();
    assert.equal(status.active, false);
    assert.equal(status.starting, false);
    assert.match(String(status.error || ''), /timed out/i);
    assert.ok(recEvents.length >= 1 && recEvents.at(-1).active === false);

    await mgr.destroy();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v0.3.25 refreshTargetStream & routes-control move-to-display / move-to-main notify Swift to rebuild SCContentFilter', async () => {
  const dir = makeTempDir();
  try {
    const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
    const { proc, sent } = createFakePipChild();
    const mgr = createPipManager({
      getServerInfo: () => ({ origin: 'http://127.0.0.1:55555', port: 55555, adminToken: 'adm' }),
      settingsStore,
      platform: 'darwin',
      ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
      spawnFn: () => proc,
    });

    // Idle helper -> no-op
    assert.deepEqual(mgr.refreshTargetStream({ pid: 100, windowId: 200 }), {
      refreshed: false,
      reason: 'helper_idle',
    });

    await mgr.show({ pid: 100, windowId: 200, appName: 'Calc', manual: true });

    // Mismatched target -> does not disturb active stream
    assert.deepEqual(mgr.refreshTargetStream({ pid: 999, windowId: 888 }), {
      refreshed: false,
      reason: 'target_mismatch',
    });

    // Matching target via control routes: /api/window/move-to-display & /api/window/move-to-main
    const handler = createControlRouteHandler({
      bridge: {
        callTool: async (tool) => {
          if (tool === 'get_screen_size') return { structuredContent: { width: 1440, height: 900 } };
          return { structuredContent: { ok: true } };
        },
      },
      discovery: {
        getSnapshot: async () => ({
          displays: [{ displayId: 5, x: 1440, y: 0, width: 1280, height: 800 }],
          windows: [{ pid: 100, windowId: 200, appName: 'Calc', bounds: { x: 50, y: 50, width: 600, height: 420 } }],
        }),
        invalidate() {},
      },
      capture: { clearCache() {} },
      settingsStore,
      auth: { adminToken: 'a', viewerToken: 'v' },
      pipManager: mgr,
      ownedDisplayIds: new Set([5]),
      getActualOrigin: () => 'http://127.0.0.1:55555',
      getPipStatus: () => mgr.getStatus(),
      clearToolsCatalogCache() {},
    });

    const moveV = createFakeHttpReqRes({ pid: 100, windowId: 200 });
    await handler(moveV.req, moveV.res, '/api/window/move-to-display');
    assert.equal(moveV.res.getResult().statusCode, 200);
    assert.deepEqual(sent.at(-1), { cmd: 'refreshStream', windowId: 200, forceRebuild: true });

    const moveMain = createFakeHttpReqRes({ pid: 100, windowId: 200, focus: false });
    await handler(moveMain.req, moveMain.res, '/api/window/move-to-main');
    assert.equal(moveMain.res.getResult().statusCode, 200);
    assert.deepEqual(sent.at(-1), { cmd: 'refreshStream', windowId: 200, forceRebuild: true });

    await mgr.destroy();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v0.3.25 disk hot-reload watcher defers restart while recording or PiP runs are active and restarts once idle', async () => {
  // Unit checks for fail-closed busy predicate
  assert.equal(isLivePaneBusyForReload(null), false);
  assert.equal(isLivePaneBusyForReload({ getRecordingStatus: () => ({ active: false }), hasActiveRuns: () => false }), false);
  assert.equal(isLivePaneBusyForReload({ getRecordingStatus: () => ({ active: true }), hasActiveRuns: () => false }), true);
  assert.equal(isLivePaneBusyForReload({ getRecordingStatus: () => ({ stopping: true }), hasActiveRuns: () => false }), true);
  assert.equal(isLivePaneBusyForReload({ getRecordingStatus: () => ({ active: false }), hasActiveRuns: () => true }), true);
  assert.equal(
    isLivePaneBusyForReload({
      getRecordingStatus: () => {
        throw new Error('boom');
      },
    }),
    true,
    'must fail closed if recording status check throws',
  );

  // Live watcher deferral -> idle restart test
  let stamp = 'v1';
  let recordingActive = true;
  let activeRuns = false;
  let restartCount = 0;
  const watcher = createDiskReloadWatcher({
    bootStamp: 'v1',
    readStamp: () => stamp,
    getPipManager: () => ({
      getRecordingStatus: () => ({ active: recordingActive }),
      hasActiveRuns: () => activeRuns,
    }),
    onRestart: () => {
      restartCount += 1;
    },
    pollMs: 20,
    deferRecheckMs: 20,
    stableQuietChecks: 2,
    log: () => {},
  });

  try {
    stamp = 'v2';
    await new Promise((r) => setTimeout(r, 110));
    assert.equal(restartCount, 0, 'must NOT restart while recording is active');
    assert.equal(watcher.isDeferred(), true, 'watcher should enter deferred re-check state');

    // Switch from recording active -> active PiP run: still deferred!
    recordingActive = false;
    activeRuns = true;
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(restartCount, 0, 'must NOT restart while active PiP runs exist');

    // Become fully idle -> deferred re-check triggers restart exactly once
    activeRuns = false;
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(restartCount, 1, 'must restart cleanly once recording and active runs finish');
  } finally {
    watcher.stop();
  }
});

test('v0.3.25 granular discovery.invalidateWindows() and 12 desktop+browser action labels', async () => {
  const dir = makeTempDir();
  try {
    const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
    const { proc } = createFakePipChild();
    let invalidateWindowsCalls = 0;
    let fullInvalidateCalls = 0;
    const windows = [
      { pid: 100, windowId: 200, appName: 'Chrome', bounds: { x: 0, y: 0, width: 1200, height: 800 } },
      { pid: 101, windowId: 201, appName: 'Safari', bounds: { x: 0, y: 0, width: 1200, height: 800 } },
    ];
    const mgr = createPipManager({
      getServerInfo: () => ({ origin: 'http://127.0.0.1:55555', port: 55555, adminToken: 'adm' }),
      settingsStore,
      discovery: {
        getSnapshot: async () => ({ windows }),
        invalidateWindows: () => {
          invalidateWindowsCalls += 1;
        },
        invalidate: () => {
          fullInvalidateCalls += 1;
        },
      },
      platform: 'darwin',
      ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
      spawnFn: () => proc,
    });

    await mgr.show({ pid: 100, windowId: 200, appName: 'Chrome', manual: true });
    assert.equal(invalidateWindowsCalls, 1);
    assert.equal(fullInvalidateCalls, 0);

    await mgr.reportActivity({ tool: 'browser_navigate', pid: 101, windowId: 201, app: 'Safari', session: 'br-1' });
    assert.equal(invalidateWindowsCalls, 2);
    assert.equal(fullInvalidateCalls, 0);
    assert.equal(mgr.getStatus().actionLabel, '正在打开网页 · Safari');

    const browserTools = [
      'page',
      'get_browser_state',
      'browser_prepare',
      'browser_navigate',
      'browser_motion_policy',
      'browser_click',
      'browser_type',
      'browser_select',
      'browser_dialog',
      'browser_set_input_files',
      'browser_download',
      'browser_pointer',
    ];
    for (const tool of browserTools) {
      const label = formatActionLabel(tool, 'Chrome');
      assert.ok(!label.startsWith('正在执行 '), `expected dedicated Chinese label for ${tool}, got: ${label}`);
      assert.ok(label.endsWith(' · Chrome'));
    }

    await mgr.destroy();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v0.3.25 macos-pip.swift contracts: forceRebuild, cold-start recording sync, 0.09 bitrate, show frame dedup, userDismissed hide, SIGPIPE ignore', () => {
  // 1. Cross-display SCContentFilter forceRebuild
  assert.ok(SWIFT_SRC.includes('forceRebuild: Bool = false'));
  assert.ok(SWIFT_SRC.includes('if !forceRebuild, (stream != nil || isStarting), activeWindowId == windowId'));
  assert.ok(SWIFT_SRC.includes('maxEdge: self.activeMaxEdge,\n                                forceRebuild: true'));
  assert.ok(SWIFT_SRC.includes('case "refreshStream":'));

  // 2. Hidden-panel cold-start recording + 1080p tier + 0.09 bitrate factor + restore on stop
  assert.ok(SWIFT_SRC.includes('forceForRecording: Bool = false'));
  assert.ok(SWIFT_SRC.includes('minFps: Int? = nil'));
  assert.ok(SWIFT_SRC.includes('minEdge: Int? = nil'));
  assert.ok(SWIFT_SRC.includes('minEdge: 1920'));
  assert.ok(SWIFT_SRC.includes('* 0.09)))'));
  assert.ok(!SWIFT_SRC.includes('* 0.14)))'));

  // 3. Show frame delta < 0.5 skip + redundant shown/__agyPipRefresh guard
  assert.ok(SWIFT_SRC.includes('abs(panel.frame.origin.x - targetFrame.origin.x) < 0.5'));
  assert.ok(SWIFT_SRC.includes('abs(panel.frame.height - targetFrame.height) < 0.5'));
  assert.ok(SWIFT_SRC.includes('if stateChanged || !wasPanelVisible {'));

  // 4. Unified explicit hide userDismissed + stopRecording emitIfIdle
  assert.ok(SWIFT_SRC.includes('let userDismissed = (msg["userDismissed"] as? Bool) ?? false'));
  assert.ok(SWIFT_SRC.includes('hidePanel(userInitiated: userDismissed)'));
  assert.ok(SWIFT_SRC.includes('let emitIfIdle = (msg["emitIfIdle"] as? Bool) ?? true'));

  // 5. SIGPIPE ignore at startup + crash-safe stdout write
  assert.ok(SWIFT_SRC.includes('signal(SIGPIPE, SIG_IGN)'));
  assert.ok(SWIFT_SRC.includes('try? FileHandle.standardOutput.write(contentsOf: Data(line.utf8))'));
});

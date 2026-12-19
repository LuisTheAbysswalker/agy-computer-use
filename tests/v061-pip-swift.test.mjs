import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createPipManager, formatActionLabel } from '../src/pip/manager.mjs';
import {
  INPUT_TEXT_PLACEHOLDER,
  extractActivityFromToolCall,
  extractCursorHintFromToolArgs,
  extractCursorStepsFromToolArgs,
  sanitizeStepSpec,
} from '../src/pip/runtime-bridge.mjs';
import { createSettingsStore } from '../src/shared/settings.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SWIFT_PATH = join(REPO_ROOT, 'src/pip/macos-pip.swift');
const SWIFT_SRC = readFileSync(SWIFT_PATH, 'utf8');
const IS_MACOS = process.platform === 'darwin';

function makeTempDir(prefix = 'agy-cu-v061-') {
  return mkdtempSync(join(tmpdir(), prefix));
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
  proc.emitHelperEvent = (obj) => {
    proc.stdout.write(`${JSON.stringify(obj)}\n`);
  };
  proc.kill = () => {
    if (proc.killed) return true;
    proc.killed = true;
    proc.exitCode = 0;
    proc.emit('exit', 0, null);
    return true;
  };
  return { proc, sent };
}

// ============================================================================
// 1. P1-3: Retina 2x & Downscaled Virtual Cursor Normalization + Cache Invalidation
// ============================================================================

test('P1-3: normalizeCursorToWindow uses screenshotSize for window-space (Retina 2x & downscaled) and bounds for screen-space', async () => {
  const dir = makeTempDir();
  try {
    const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
    const { proc, sent } = createFakePipChild();
    const cursorEvents = [];
    let spaceCalls = 0;

    // Window 1: Retina 2x portrait Calculator (logical 230x408, screenshot 460x816)
    // Window 2: Downscaled 16:10 Chrome (logical 1728x1003, screenshot 1366x793)
    const windows = [
      {
        pid: 100,
        windowId: 200,
        appName: 'Calculator',
        title: 'Calculator',
        bounds: { x: 371, y: 372, width: 230, height: 408 },
      },
      {
        pid: 300,
        windowId: 400,
        appName: 'Chrome',
        title: 'Chrome',
        bounds: { x: 0, y: 33, width: 1728, height: 1003 },
      },
    ];
    const spaceMap = new Map([
      [
        '100:200',
        {
          windowBounds: { x: 371, y: 372, width: 230, height: 408 },
          screenshotSize: { width: 460, height: 816 },
          displayId: 1,
        },
      ],
      [
        '300:400',
        {
          windowBounds: { x: 0, y: 33, width: 1728, height: 1003 },
          screenshotSize: { width: 1366, height: 793 },
          displayId: 1,
        },
      ],
    ]);

    const mgr = createPipManager({
      getServerInfo: () => ({ origin: 'http://127.0.0.1:55555', port: 55555, adminToken: 'adm' }),
      settingsStore,
      discovery: { getSnapshot: async () => ({ windows }), invalidate() {} },
      resolveCoordinateSpace: async ({ pid, windowId }) => {
        spaceCalls += 1;
        return spaceMap.get(`${pid}:${windowId}`) || null;
      },
      onEvent: (type, payload) => {
        if (type === 'cursor') cursorEvents.push(payload.cursor);
      },
      platform: 'darwin',
      ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
      spawnFn: () => proc,
    });

    // 1a. Retina 2x window-space direct click at screenshot center (230, 408) -> (0.5, 0.5)
    await mgr.reportActivity({
      tool: 'click',
      pid: 100,
      windowId: 200,
      app: 'Calculator',
      session: 's-retina',
      phase: 'start',
      cursor: { coordSpace: 'window', x: 230, y: 408, action: 'click', button: 'left' },
    });
    assert.equal(spaceCalls, 1, 'window-space cursor must query resolveCoordinateSpace once');
    assert.equal(cursorEvents.length, 1);
    assert.equal(cursorEvents[0].nx, 0.5);
    assert.equal(cursorEvents[0].ny, 0.5);
    assert.equal(cursorEvents[0].sourceWidth, 460);
    assert.equal(cursorEvents[0].sourceHeight, 816);

    // 1b. Retina 2x window-space drag beyond logical bounds (115, 204) -> (345, 612) reuses cached screenshotSize!
    await mgr.reportActivity({
      tool: 'drag',
      pid: 100,
      windowId: 200,
      app: 'Calculator',
      session: 's-retina',
      phase: 'start',
      cursor: {
        coordSpace: 'window',
        fromX: 115,
        fromY: 204,
        x: 345,
        y: 612,
        action: 'drag',
        button: 'left',
      },
    });
    assert.equal(spaceCalls, 1, 'cached run.lastScreenshotSize must avoid redundant coordinate-space queries');
    const dragCur = cursorEvents.at(-1);
    assert.equal(dragCur.fromNx, 0.25);
    assert.equal(dragCur.fromNy, 0.25);
    assert.equal(dragCur.nx, 0.75);
    assert.equal(dragCur.ny, 0.75);
    assert.equal(dragCur.sourceWidth, 460);
    assert.equal(dragCur.sourceHeight, 816);

    // 1c. Screen-space cursor on the SAME Retina 2x window still normalizes against logical window bounds (230x408)
    const scrRes = await mgr.reportActivity({
      tool: 'click',
      pid: 100,
      windowId: 200,
      session: 's-retina',
      phase: 'cursor',
      cursor: { coordSpace: 'screen', x: 371 + 115, y: 372 + 204, action: 'click', button: 'left' },
    });
    assert.equal(scrRes.cursorUpdated, true);
    assert.equal(scrRes.cursor.nx, 0.5);
    assert.equal(scrRes.cursor.ny, 0.5);
    assert.equal(scrRes.cursor.sourceWidth, 230);
    assert.equal(scrRes.cursor.sourceHeight, 408);

    // 1d. Mixed space: window-space destination with screen-space fromX/fromY
    const mixedRes = await mgr.reportActivity({
      tool: 'drag',
      pid: 100,
      windowId: 200,
      session: 's-retina',
      phase: 'cursor',
      cursor: {
        coordSpace: 'window',
        fromCoordSpace: 'screen',
        fromX: 371 + 57.5, // 0.25 of logical 230
        fromY: 372 + 102, // 0.25 of logical 408
        x: 345, // 0.75 of screenshot 460
        y: 612, // 0.75 of screenshot 816
        action: 'drag',
        button: 'left',
      },
    });
    assert.equal(mixedRes.cursorUpdated, true);
    assert.equal(mixedRes.cursor.fromNx, 0.25);
    assert.equal(mixedRes.cursor.fromNy, 0.25);
    assert.equal(mixedRes.cursor.nx, 0.75);
    assert.equal(mixedRes.cursor.ny, 0.75);
    assert.equal(mixedRes.cursor.sourceWidth, 460);
    assert.equal(mixedRes.cursor.sourceHeight, 816);

    // 1e. Switching target window clears cached run.lastScreenshotSize and resolves downscaled 1366x793 space!
    await mgr.reportActivity({
      tool: 'click',
      pid: 300,
      windowId: 400,
      app: 'Chrome',
      session: 's-retina',
      phase: 'start',
      cursor: { coordSpace: 'window', x: 683, y: 396.5, action: 'click', button: 'left' },
    });
    assert.equal(spaceCalls, 2, 'target change must invalidate cached screenshotSize');
    const chromeCur = cursorEvents.at(-1);
    assert.equal(chromeCur.nx, 0.5);
    assert.equal(chromeCur.ny, 0.5);
    assert.equal(chromeCur.sourceWidth, 1366);
    assert.equal(chromeCur.sourceHeight, 793);

    // 1f. Window resize via refreshTargetStream invalidates cached screenshotSize cleanly
    spaceMap.set('300:400', {
      windowBounds: { x: 0, y: 33, width: 1000, height: 600 },
      screenshotSize: { width: 1000, height: 600 },
      displayId: 1,
    });
    mgr.refreshTargetStream({ pid: 300, windowId: 400, bounds: { x: 0, y: 33, width: 1000, height: 600 } });
    const postResize = await mgr.reportActivity({
      tool: 'click',
      pid: 300,
      windowId: 400,
      session: 's-retina',
      phase: 'cursor',
      cursor: { coordSpace: 'window', x: 500, y: 300, action: 'click', button: 'left' },
    });
    assert.equal(spaceCalls, 3, 'window resize must clear cached screenshotSize');
    assert.equal(postResize.cursor.nx, 0.5);
    assert.equal(postResize.cursor.ny, 0.5);
    assert.equal(postResize.cursor.sourceWidth, 1000);
    assert.equal(postResize.cursor.sourceHeight, 600);

    // Verify helper received cmd:cursor with the updated source dimensions
    const lastHelperCursor = [...sent].reverse().find((m) => m.cmd === 'cursor');
    assert.equal(lastHelperCursor.nx, 0.5);
    assert.equal(lastHelperCursor.sourceWidth, 1000);

    await mgr.destroy();

    // 1g. Fallback to windowBounds when resolveCoordinateSpace is absent or returns null
    const { proc: proc2 } = createFakePipChild();
    const mgrFallback = createPipManager({
      getServerInfo: () => ({ origin: 'http://127.0.0.1:55555', port: 55555, adminToken: 'adm' }),
      settingsStore,
      discovery: { getSnapshot: async () => ({ windows }), invalidate() {} },
      resolveCoordinateSpace: async () => null,
      platform: 'darwin',
      ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
      spawnFn: () => proc2,
    });
    await mgrFallback.reportActivity({
      tool: 'click',
      pid: 100,
      windowId: 200,
      app: 'Calculator',
      session: 's-fb',
      phase: 'start',
      cursor: { coordSpace: 'window', x: 115, y: 204, action: 'click', button: 'left' },
    });
    assert.equal(mgrFallback.getStatus().cursor.nx, 0.5);
    assert.equal(mgrFallback.getStatus().cursor.ny, 0.5);
    assert.equal(mgrFallback.getStatus().cursor.sourceWidth, 230);
    assert.equal(mgrFallback.getStatus().cursor.sourceHeight, 408);
    await mgrFallback.destroy();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// 2. P1-3 + P1-7: Packed computer.actions Cursor Parity, Multi-Waypoint Sequence & StepSpec Round-Trip
// ============================================================================

test('P1-3 & P1-7: packed computer.actions produce complete window-space waypoints, run startCursorSequence on Retina, and preserve idempotent stepSpec', async () => {
  const packedActions = [
    { click: { point: [100, 120] } },
    { double_click: { point: [140, 160] } },
    { right_click: { point: [180, 200] } },
    { triple_click: { point: [220, 240] } },
    { middle_click: { point: [260, 280] } },
    { move: { point: [300, 320] } },
    { drag: [100, 100, 340, 360] },
    { scroll: { x: 200, y: 250, direction: 'down', amount: 3 } },
  ];

  // 2a. extractCursorStepsFromToolArgs covers all 8 packed actions with complete window-space waypoints
  const steps = extractCursorStepsFromToolArgs('computer', { window: 200, actions: packedActions });
  assert.equal(steps.length, 8);
  assert.deepEqual(
    steps.map((s) => ({
      coordSpace: s.coordSpace,
      x: s.x,
      y: s.y,
      fromX: s.fromX,
      fromY: s.fromY,
      action: s.action,
      button: s.button,
    })),
    [
      { coordSpace: 'window', x: 100, y: 120, fromX: null, fromY: null, action: 'click', button: 'left' },
      { coordSpace: 'window', x: 140, y: 160, fromX: null, fromY: null, action: 'double_click', button: 'left' },
      { coordSpace: 'window', x: 180, y: 200, fromX: null, fromY: null, action: 'right_click', button: 'right' },
      { coordSpace: 'window', x: 220, y: 240, fromX: null, fromY: null, action: 'triple_click', button: 'left' },
      { coordSpace: 'window', x: 260, y: 280, fromX: null, fromY: null, action: 'middle_click', button: 'middle' },
      { coordSpace: 'window', x: 300, y: 320, fromX: null, fromY: null, action: 'move_cursor', button: 'left' },
      { coordSpace: 'window', x: 340, y: 360, fromX: 100, fromY: 100, action: 'drag', button: 'left' },
      { coordSpace: 'window', x: 200, y: 250, fromX: null, fromY: null, action: 'scroll', button: 'left' },
    ],
  );

  // Also check object-form drag `{ from, to }`, `[x, y]` move shorthand, and scroll `{ point }`
  const altSteps = extractCursorStepsFromToolArgs('computer', {
    actions: [
      { move: [50, 60] },
      { drag: { from: [10, 20], to: [90, 80] } },
      { scroll: { point: [40, 70], direction: 'up' } },
      { action: 'triple_click', x: 15, y: 25 },
      { action: 'middle_click', point: [35, 45] },
    ],
  });
  assert.equal(altSteps.length, 5);
  assert.equal(altSteps[0].action, 'move_cursor');
  assert.equal(altSteps[0].x, 50);
  assert.equal(altSteps[1].fromX, 10);
  assert.equal(altSteps[1].x, 90);
  assert.equal(altSteps[2].action, 'scroll');
  assert.equal(altSteps[2].x, 40);
  assert.equal(altSteps[3].action, 'triple_click');
  assert.equal(altSteps[4].button, 'middle');

  // 2b. extractCursorHintFromToolArgs returns the last complete window-space waypoint
  const hint = extractCursorHintFromToolArgs('computer', { actions: packedActions });
  assert.deepEqual(hint, {
    coordSpace: 'window',
    x: 200,
    y: 250,
    fromX: null,
    fromY: null,
    action: 'scroll',
    button: 'left',
  });

  // 2c. sanitizeStepSpec('computer', ...) is 100% idempotent & redacts secrets
  const rawSpec = sanitizeStepSpec('computer', {
    window: 200,
    actions: [
      ...packedActions,
      { type: { row: 3, value: 'super-secret-password' } },
      { set: { name: 'Email', value: 'alice@example.com' } },
      { insert: 'private-token' },
      { key: 'Return' },
      { shortcut: 'cmd+s' },
    ],
  });
  assert.equal(rawSpec.tool, 'computer');
  assert.equal(rawSpec.args.window, 200);
  assert.equal(rawSpec.actions.length, 13);
  assert.equal(rawSpec.actions[8].type.value, INPUT_TEXT_PLACEHOLDER);
  assert.equal(rawSpec.actions[9].set.value, INPUT_TEXT_PLACEHOLDER);
  assert.equal(rawSpec.actions[10].insert, INPUT_TEXT_PLACEHOLDER);
  const reSanitized = sanitizeStepSpec('computer', { ...(rawSpec.args || {}), actions: rawSpec.actions });
  assert.deepEqual(reSanitized, rawSpec, 're-sanitizing sanitized computer stepSpec must be strictly idempotent');

  // 2d. End-to-end: multi-action computer call -> startCursorSequence normalizes Retina 2x waypoints & activityLog preserves stepSpec.actions!
  const dir = makeTempDir();
  try {
    const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
    const { proc, sent } = createFakePipChild();
    const emittedCursors = [];

    const mgr = createPipManager({
      getServerInfo: () => ({ origin: 'http://127.0.0.1:55555', port: 55555, adminToken: 'adm' }),
      settingsStore,
      discovery: {
        getSnapshot: async () => ({
          windows: [
            {
              pid: 100,
              windowId: 200,
              appName: 'Calculator',
              title: 'Calculator',
              bounds: { x: 371, y: 372, width: 230, height: 408 },
            },
          ],
        }),
        invalidate() {},
      },
      resolveCoordinateSpace: async () => ({
        windowBounds: { x: 371, y: 372, width: 230, height: 408 },
        screenshotSize: { width: 460, height: 816 },
        displayId: 1,
      }),
      onEvent: (type, payload) => {
        if (type === 'cursor') emittedCursors.push(payload.cursor);
      },
      platform: 'darwin',
      ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
      spawnFn: () => proc,
    });

    const act = extractActivityFromToolCall(
      'computer',
      {
        window: 200,
        actions: [
          { move: { point: [115, 204] } },
          { drag: [115, 204, 345, 612] },
          { type: { name: 'Display', value: 'top-secret' } },
        ],
      },
      { resolvePackedTarget: () => ({ pid: 100, windowId: 200, app: 'Calculator' }) },
    );
    assert.equal(act.cursorSteps.length, 3);
    assert.equal(act.stepSpec.actions.length, 3);

    await mgr.reportActivity({ ...act, session: 's-packed', phase: 'start' });
    await new Promise((r) => setTimeout(r, 35));

    // Waypoint 0 (move to 115, 204 on 460x816) emitted immediately via startCursorSequence!
    assert.equal(emittedCursors.length, 1);
    assert.equal(emittedCursors[0].action, 'move_cursor');
    assert.equal(emittedCursors[0].nx, 0.25);
    assert.equal(emittedCursors[0].ny, 0.25);
    assert.equal(emittedCursors[0].sourceWidth, 460);
    assert.equal(emittedCursors[0].sourceHeight, 816);
    assert.ok(sent.some((m) => m.cmd === 'cursor' && m.nx === 0.25 && m.ny === 0.25));

    // Activity log preserved packed computer.actions intact (P1-7) with secrets redacted!
    const log = mgr.getActivityLog();
    assert.equal(log.length, 1);
    assert.equal(log[0].tool, 'computer');
    assert.ok(Array.isArray(log[0].stepSpec?.actions), 'normalizeIncomingStepSpec must preserve computer.actions');
    assert.equal(log[0].stepSpec.actions.length, 3);
    assert.deepEqual(log[0].stepSpec.actions[0], { move: { point: [115, 204] } });
    assert.deepEqual(log[0].stepSpec.actions[1], { drag: [115, 204, 345, 612] });
    assert.deepEqual(log[0].stepSpec.actions[2], { type: { name: 'Display', value: INPUT_TEXT_PLACEHOLDER } });

    // Finish cancels remaining scheduled waypoints cleanly
    await mgr.reportActivity({ tool: 'computer', pid: 100, windowId: 200, session: 's-packed', phase: 'finish' });
    const countAfterFinish = emittedCursors.length;
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(emittedCursors.length, countAfterFinish);

    await mgr.destroy();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// 3. P2-4: Ephemeral coopAttention Surfacing in pipManager.show()
// ============================================================================

test('P2-4: show({ coopAttention: true }) reuses active agent run or creates auto-expiring coop: run without permanent manual: run, preserving conv isolation', async () => {
  const dir = makeTempDir();
  try {
    const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
    settingsStore.update({ autoPip: false, pipAutoHideSec: 12 });
    const { proc } = createFakePipChild();
    const windows = [
      { pid: 100, windowId: 200, appName: 'Calculator', title: 'Calculator', bounds: { x: 0, y: 0, width: 230, height: 408 } },
      { pid: 300, windowId: 400, appName: 'Notes', title: 'Notes', bounds: { x: 0, y: 0, width: 800, height: 600 } },
    ];
    let activeConv = 'conv-A';

    const mgr = createPipManager({
      getServerInfo: () => ({ origin: 'http://127.0.0.1:55555', port: 55555, adminToken: 'adm' }),
      settingsStore,
      discovery: { getSnapshot: async () => ({ windows }), invalidate() {} },
      getActiveConversationId: async () => activeConv,
      platform: 'darwin',
      ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
      spawnFn: () => proc,
    });
    await mgr.setActiveConversation('conv-A');

    // 3a. No existing agent run -> coopAttention creates ephemeral `coop:conv-A` (NEVER `manual:conv-A`) and shows even with autoPip: false!
    const coopRes1 = await mgr.show({
      pid: 100,
      windowId: 200,
      appName: 'Calculator',
      coopAttention: true,
      conversationId: 'conv-A',
    });
    assert.equal(coopRes1.shown, true);
    assert.equal(coopRes1.runKey, 'coop:conv-A');
    assert.equal(mgr.getStatus().visible, true);
    assert.equal(
      mgr.getStatus().activeRuns.some((r) => r.runKey.startsWith('manual:')),
      false,
      'coopAttention must NEVER create a permanent manual: run',
    );

    // 3b. Conversation isolation: coopAttention for background conv-B must NOT steal focus!
    const bgRes = await mgr.show({
      pid: 300,
      windowId: 400,
      appName: 'Notes',
      coopAttention: true,
      conversationId: 'conv-B',
    });
    assert.equal(bgRes.shown, false);
    assert.equal(bgRes.reason, 'background_conversation');
    assert.equal(mgr.getStatus().displayedRunKey, 'coop:conv-A');

    // 3c. Existing active non-ended agent run (even when dismissed & autoPip: false) is reused by coopAttention without making it manual!
    mgr.hide();
    assert.equal(mgr.getStatus().visible, false);

    const agentRes = await mgr.reportActivity({
      tool: 'click',
      pid: 300,
      windowId: 400,
      app: 'Notes',
      session: 'sess-notes',
      conversationId: 'conv-A',
      phase: 'start',
    });
    assert.equal(agentRes.autoPopped, false);
    assert.equal(agentRes.reason, 'auto_pip_disabled');
    assert.equal(mgr.getStatus().visible, false);

    const reuseRes = await mgr.show({
      pid: 300,
      windowId: 400,
      appName: 'Notes',
      coopAttention: true,
      conversationId: 'conv-A',
    });
    assert.equal(reuseRes.shown, true);
    assert.equal(reuseRes.runKey, agentRes.runKey, 'coopAttention must reuse existing active non-ended agent run');
    assert.equal(mgr.getStatus().visible, true);
    assert.equal(
      mgr.getStatus().activeRuns.some((r) => r.runKey.startsWith('manual:')),
      false,
      'reusing existing run for coopAttention must not create a manual: run',
    );

    // Dismissing then receiving another coopAttention re-clears dismissed and surfaces the same agent run again
    mgr.hide({ userDismissed: true });
    assert.equal(mgr.getStatus().visible, false);
    const reuseAgain = await mgr.show({
      pid: 300,
      windowId: 400,
      coopAttention: true,
      conversationId: 'conv-A',
    });
    assert.equal(reuseAgain.shown, true);
    assert.equal(reuseAgain.runKey, agentRes.runKey);
    assert.equal(mgr.getStatus().visible, true);

    // Ending the reused agent run cleanly marks it ended (proving it was NOT converted into a permanent manual run)
    await mgr.reportActivity({
      tool: 'end_session',
      session: 'sess-notes',
      conversationId: 'conv-A',
      phase: 'end',
      ended: true,
    });
    assert.equal(mgr.getStatus().actionEnded, true);

    // Explicit manual: true still creates a manual: run as before
    const manualRes = await mgr.show({ pid: 100, windowId: 200, manual: true, conversationId: 'conv-A' });
    assert.equal(manualRes.shown, true);
    assert.equal(manualRes.runKey, 'manual:conv-A');

    await mgr.destroy();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// 4. P2-9: globalMonitorAvailable Propagation & Lazy Helper Spawn for Double-Esc
// ============================================================================

test('P2-9: exposes globalMonitorAvailable lifecycle and lazily spawns helper (without showing PiP) for Double-Esc when autoPip is false', async () => {
  const dir = makeTempDir();
  try {
    const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
    settingsStore.update({ autoPip: false, doubleEscPause: true });

    let spawnCount = 0;
    let activeChild = null;
    const pipEvents = [];
    const coopEvents = [];

    const mgr = createPipManager({
      getServerInfo: () => ({ origin: 'http://127.0.0.1:55555', port: 55555, adminToken: 'adm' }),
      settingsStore,
      onEvent: (type, payload) => {
        if (type === 'pip') pipEvents.push(payload);
      },
      onCoopEvent: (ev) => coopEvents.push(ev),
      platform: 'darwin',
      ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
      spawnFn: () => {
        spawnCount += 1;
        activeChild = createFakePipChild();
        return activeChild.proc;
      },
    });

    // Starts null before helper spawns
    assert.equal(mgr.getStatus().globalMonitorAvailable, null);
    assert.equal(spawnCount, 0);

    // Idle syncCoopConfig (no active run, mainDisplayActionActive: false) must NOT spawn helper
    const idleSync = mgr.syncCoopConfig({ doubleEscPause: true, mainDisplayActionActive: false });
    assert.equal(idleSync, false);
    assert.equal(spawnCount, 0);

    // Non-ended activity with autoPip: false & doubleEscPause: true (even in Virtual Display!) lazily spawns helper WITHOUT showing PiP
    const r1 = await mgr.reportActivity({
      tool: 'computer',
      pid: 500,
      windowId: 600,
      app: 'Notes',
      session: 'vdisp-1',
      phase: 'start',
    });
    assert.equal(r1.autoPopped, false);
    assert.equal(r1.reason, 'auto_pip_disabled');
    assert.equal(spawnCount, 1, 'must lazily spawn helper for global Double-Esc even when autoPip is false');
    assert.equal(mgr.getStatus().visible, false, 'lazy Double-Esc helper spawn must NOT show PiP panel');
    assert.equal(
      activeChild.sent.some((m) => m.cmd === 'show'),
      false,
      'must not send cmd:show when autoPip is false',
    );
    const coopCfg = activeChild.sent.find((m) => m.cmd === 'coopConfig');
    assert.ok(coopCfg, 'must send coopConfig to lazily spawned helper');
    assert.equal(coopCfg.doubleEscPause, true);
    assert.equal(coopCfg.mainDisplayActionActive, false);

    // globalMonitorStatus stdout event updates getStatus().globalMonitorAvailable, emits pip SSE, AND forwards to onCoopEvent
    pipEvents.length = 0;
    activeChild.proc.emitHelperEvent({ event: 'globalMonitorStatus', available: true });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(mgr.getStatus().globalMonitorAvailable, true);
    assert.ok(pipEvents.some((p) => p.globalMonitorAvailable === true));
    assert.ok(coopEvents.some((e) => e.event === 'globalMonitorStatus' && e.available === true));

    activeChild.proc.emitHelperEvent({ event: 'globalMonitorStatus', available: false });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(mgr.getStatus().globalMonitorAvailable, false);

    // Helper exit resets globalMonitorAvailable back to null
    activeChild.proc.kill();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(mgr.getStatus().globalMonitorAvailable, null);

    // With an active non-ended agent run still present, syncCoopConfig({ doubleEscPause: true, mainDisplayActionActive: false }) respawns helper!
    const respawnSync = mgr.syncCoopConfig({ doubleEscPause: true, mainDisplayActionActive: false });
    assert.equal(respawnSync, true);
    assert.equal(spawnCount, 2, 'syncCoopConfig must lazy-spawn when doubleEscPause is true and an agent run is active');
    assert.equal(mgr.getStatus().visible, false);

    await mgr.destroy();
    assert.equal(mgr.getStatus().globalMonitorAvailable, null);

    // When doubleEscPause is false & autoPip is false, reportActivity must NOT spawn helper
    const settingsOff = createSettingsStore({ filePath: join(dir, 'settings-off.json') });
    settingsOff.update({ autoPip: false, doubleEscPause: false });
    let offSpawns = 0;
    const mgrOff = createPipManager({
      getServerInfo: () => ({ origin: 'http://127.0.0.1:55555', port: 55555, adminToken: 'adm' }),
      settingsStore: settingsOff,
      platform: 'darwin',
      ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
      spawnFn: () => {
        offSpawns += 1;
        return createFakePipChild().proc;
      },
    });
    await mgrOff.reportActivity({ tool: 'click', pid: 500, windowId: 600, session: 's-off', phase: 'start' });
    assert.equal(offSpawns, 0, 'must not spawn helper when both autoPip and doubleEscPause are disabled');
    await mgrOff.destroy();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// 5. P3-2: Friendly formatActionLabel for Packed & Guided-Step Tools
// ============================================================================

test('P3-2: formatActionLabel returns friendly labels for wait_for_user_step, apps, computer, browser, recording, and parse_visual_regions', () => {
  const expected = {
    wait_for_user_step: '等待你的下一步',
    apps: '正在切换应用',
    computer: '正在操控窗口',
    browser: '正在操控浏览器',
    recording: '正在控制录制',
    parse_visual_regions: '正在解析视觉区域',
  };
  for (const [tool, label] of Object.entries(expected)) {
    assert.equal(formatActionLabel(tool, ''), label);
    assert.equal(formatActionLabel(tool, 'Chrome'), `${label} · Chrome`);
    assert.notEqual(formatActionLabel(tool, ''), `正在执行 ${tool}`);
  }
});

// ============================================================================
// 6. P1-5 (Swift half): Source Contract Checks & Zero-Warning Live Binary E2E
// ============================================================================

test('P1-5 Swift contract: separates allowKeyInput vs interceptKeyEquivalents and installs hidden AppKit Edit NSMenu under .accessory policy', () => {
  const panelStart = SWIFT_SRC.indexOf('final class FloatingPipPanel: NSPanel {');
  const panelEnd = SWIFT_SRC.indexOf('\nfinal class PipHoverContainerView', panelStart);
  assert.ok(panelStart > 0 && panelEnd > panelStart);
  const panelBlock = SWIFT_SRC.slice(panelStart, panelEnd);

  assert.ok(panelBlock.includes('var allowKeyInput: Bool = false'));
  assert.ok(panelBlock.includes('var interceptKeyEquivalents: Bool = false'));
  assert.ok(panelBlock.includes('guard interceptKeyEquivalents else'));

  // Hidden Edit NSMenu wired to First Responder selectors without activating NSApp
  assert.ok(SWIFT_SRC.includes('private func installEditMainMenu()'));
  assert.ok(SWIFT_SRC.includes('installEditMainMenu()'));
  assert.ok(SWIFT_SRC.includes('NSApp.mainMenu = mainMenu'));
  assert.ok(SWIFT_SRC.includes('Selector(("undo:"))'));
  assert.ok(SWIFT_SRC.includes('Selector(("redo:"))'));
  assert.ok(SWIFT_SRC.includes('#selector(NSText.cut(_:))'));
  assert.ok(SWIFT_SRC.includes('#selector(NSText.copy(_:))'));
  assert.ok(SWIFT_SRC.includes('#selector(NSText.paste(_:))'));
  assert.ok(SWIFT_SRC.includes('#selector(NSText.selectAll(_:))'));
  assert.ok(SWIFT_SRC.includes('NSApp.setActivationPolicy(.accessory)'));
  assert.ok(!SWIFT_SRC.includes('NSApp.activate'), 'must NEVER steal activation');

  // setKeyInput & disableKeyInput separate allowKeyInput vs interceptKeyEquivalents without stealing firstResponder
  const setKeyStart = SWIFT_SRC.indexOf('private func setKeyInput(');
  const buildPanelStart = SWIFT_SRC.indexOf('private func buildPanel()', setKeyStart);
  assert.ok(setKeyStart > 0 && buildPanelStart > setKeyStart);
  const keyBlock = SWIFT_SRC.slice(setKeyStart, buildPanelStart);
  assert.ok(keyBlock.includes('interceptShortcuts: Bool? = nil'));
  assert.ok(keyBlock.includes('let wantIntercept = wantEnabled && (interceptShortcuts ?? true)'));
  assert.ok(keyBlock.includes('panel.interceptKeyEquivalents = wantIntercept'));
  assert.ok(keyBlock.includes('if !wasAllowed {'));
  assert.ok(keyBlock.includes('panel.interceptKeyEquivalents = false'));

  // Both stdin and WKScriptMessageHandler accept optional interceptShortcuts
  const cmdBlock = SWIFT_SRC.slice(SWIFT_SRC.indexOf('private func handleCommand('), SWIFT_SRC.indexOf('func userContentController('));
  const hostBlock = SWIFT_SRC.slice(SWIFT_SRC.indexOf('func userContentController('));
  assert.ok(cmdBlock.includes('strictBoolValue(msg["interceptShortcuts"])'));
  assert.ok(hostBlock.includes('strictBoolValue(body["interceptShortcuts"])'));
});

if (IS_MACOS) {
  let buildDir = '';
  let binaryPath = '';

  before(() => {
    buildDir = makeTempDir('agy-cu-v061-swift-');
    binaryPath = join(buildDir, 'agy-pip-v061-test');
    execFileSync(
      'swiftc',
      [
        '-O',
        '-warnings-as-errors',
        '-framework', 'Cocoa',
        '-framework', 'WebKit',
        '-framework', 'ScreenCaptureKit',
        '-framework', 'AVFoundation',
        '-framework', 'CoreImage',
        '-framework', 'CoreMedia',
        '-framework', 'CoreVideo',
        '-framework', 'IOSurface',
        SWIFT_PATH,
        '-o', binaryPath,
      ],
      { timeout: 45_000, stdio: ['ignore', 'pipe', 'pipe'] },
    );
  });

  after(() => {
    if (buildDir) {
      rmSync(buildDir, { recursive: true, force: true });
    }
  });

  function spawnPipHelper() {
    const child = spawn(binaryPath, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    const events = [];
    const waiters = [];
    let stdoutBuf = '';

    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      let nl = stdoutBuf.indexOf('\n');
      while (nl >= 0) {
        const line = stdoutBuf.slice(0, nl).trim();
        stdoutBuf = stdoutBuf.slice(nl + 1);
        if (line) {
          const parsed = JSON.parse(line);
          events.push(parsed);
          for (let i = waiters.length - 1; i >= 0; i -= 1) {
            const w = waiters[i];
            if (w.predicate(parsed)) {
              waiters.splice(i, 1);
              clearTimeout(w.timer);
              w.resolve(parsed);
            }
          }
        }
        nl = stdoutBuf.indexOf('\n');
      }
    });

    const exitPromise = new Promise((resolveExit) => {
      child.once('exit', (code, signal) => resolveExit({ code, signal }));
    });

    function waitForEvent(predicate, timeoutMs = 4000, fromIndex = 0) {
      for (let i = fromIndex; i < events.length; i += 1) {
        if (predicate(events[i])) return Promise.resolve(events[i]);
      }
      return new Promise((resolveWait, rejectWait) => {
        const timer = setTimeout(() => {
          const idx = waiters.indexOf(entry);
          if (idx >= 0) waiters.splice(idx, 1);
          rejectWait(new Error(`Timed out waiting for event. Received: ${JSON.stringify(events)}`));
        }, timeoutMs);
        const entry = { predicate, resolve: resolveWait, timer };
        waiters.push(entry);
      });
    }

    function send(obj) {
      child.stdin.write(`${JSON.stringify(obj)}\n`);
    }

    async function quitAndWait() {
      if (child.exitCode === null && !child.killed) {
        send({ cmd: 'quit' });
      }
      return Promise.race([
        exitPromise,
        new Promise((_, reject) => setTimeout(() => reject(new Error('Helper did not exit on quit')), 4000)),
      ]);
    }

    function forceKill() {
      if (child.exitCode === null && !child.killed) {
        child.kill('SIGKILL');
      }
    }

    return { child, events, waitForEvent, send, quitAndWait, forceKill };
  }

  test('P1-5 Swift E2E (-O -warnings-as-errors): toggles interceptShortcuts independently of allowKeyInput and resets both on collapse/hide', async () => {
    const helper = spawnPipHelper();
    try {
      await helper.waitForEvent((e) => e.event === 'ready', 5000);
      await helper.waitForEvent((e) => e.event === 'globalMonitorStatus', 5000);

      // Hidden -> fails closed with both flags false
      let mark = helper.events.length;
      helper.send({ cmd: 'setKeyInput', enabled: true, interceptShortcuts: false });
      const evHidden = await helper.waitForEvent((e) => e.event === 'keyInput', 3000, mark);
      assert.deepEqual(evHidden, { event: 'keyInput', enabled: false, interceptShortcuts: false });

      // Show + expand
      mark = helper.events.length;
      helper.send({ cmd: 'show', onlyWhenHostActive: false, pinned: true, width: 276, height: 184 });
      await helper.waitForEvent((e) => e.event === 'shown', 3000, mark);

      mark = helper.events.length;
      helper.send({ cmd: 'expand', expanded: true });
      await helper.waitForEvent((e) => e.event === 'expanded' && e.expanded === true, 3000, mark);

      // 1. Focus <input> in Expanded PiP: enabled=true, interceptShortcuts=false (native Cmd+A/C/V/X/Z allowed)
      mark = helper.events.length;
      helper.send({ cmd: 'setKeyInput', enabled: true, interceptShortcuts: false });
      const evInputFocus = await helper.waitForEvent((e) => e.event === 'keyInput', 3000, mark);
      assert.deepEqual(evInputFocus, { event: 'keyInput', enabled: true, interceptShortcuts: false });

      // 2. Transition to Takeover shortcut forwarding without disabling keyInput
      mark = helper.events.length;
      helper.send({ cmd: 'setKeyInput', enabled: true, interceptShortcuts: true });
      const evTakeover = await helper.waitForEvent((e) => e.event === 'keyInput', 3000, mark);
      assert.deepEqual(evTakeover, { event: 'keyInput', enabled: true, interceptShortcuts: true });

      // 3. Return to <input> focus cleanly
      mark = helper.events.length;
      helper.send({ cmd: 'setKeyInput', enabled: true, interceptShortcuts: false });
      const evBackToInput = await helper.waitForEvent((e) => e.event === 'keyInput', 3000, mark);
      assert.deepEqual(evBackToInput, { event: 'keyInput', enabled: true, interceptShortcuts: false });

      // 4. Omitting interceptShortcuts defaults to enabled (true)
      mark = helper.events.length;
      helper.send({ cmd: 'setKeyInput', enabled: true });
      const evDefault = await helper.waitForEvent((e) => e.event === 'keyInput', 3000, mark);
      assert.deepEqual(evDefault, { event: 'keyInput', enabled: true, interceptShortcuts: true });

      // 5. Collapse resets BOTH allowKeyInput and interceptKeyEquivalents to false
      mark = helper.events.length;
      helper.send({ cmd: 'expand', expanded: false });
      const evCollapse = await helper.waitForEvent((e) => e.event === 'keyInput' && e.enabled === false, 3000, mark);
      assert.deepEqual(evCollapse, { event: 'keyInput', enabled: false, interceptShortcuts: false });

      // 6. Re-expand, enable with interceptShortcuts=false, then hide -> resets BOTH cleanly
      mark = helper.events.length;
      helper.send({ cmd: 'expand', expanded: true });
      await helper.waitForEvent((e) => e.event === 'expanded' && e.expanded === true, 3000, mark);

      mark = helper.events.length;
      helper.send({ cmd: 'setKeyInput', enabled: true, interceptShortcuts: false });
      await helper.waitForEvent((e) => e.event === 'keyInput' && e.enabled === true, 3000, mark);

      mark = helper.events.length;
      helper.send({ cmd: 'hide', userDismissed: true });
      const evHide = await helper.waitForEvent((e) => e.event === 'keyInput' && e.enabled === false, 3000, mark);
      assert.deepEqual(evHide, { event: 'keyInput', enabled: false, interceptShortcuts: false });

      const exitRes = await helper.quitAndWait();
      assert.equal(exitRes.code, 0);
    } finally {
      helper.forceKill();
    }
  });
}

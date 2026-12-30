import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { CuaError } from '../src/cua/bridge.mjs';
import { createMcpFilterProxy } from '../src/mcp/proxy.mjs';
import { buildRecordingFilename, createPipManager } from '../src/pip/manager.mjs';
import {
  CURSOR_ACTION_TOOLS,
  GUI_ACTIVITY_TOOLS,
  INPUT_TEXT_PLACEHOLDER,
  extractActivityFromToolCall,
  sanitizeStepSpec,
} from '../src/pip/runtime-bridge.mjs';
import {
  clearTranscriptAttributionCache,
  resolveCallerConversationFromTranscripts,
} from '../src/pip/transcript-attribution.mjs';
import { createSettingsStore } from '../src/shared/settings.mjs';
import { createPluginUpdater } from '../src/shared/updater.mjs';
import { MAX_SSE_CLIENTS, createEventHub } from '../src/sidecar/events.mjs';
import {
  RUN_STEPS_ALLOWED_TOOLS,
  extractExportableSteps,
  generateActivityExport,
} from '../src/sidecar/exporter.mjs';
import { HTML_CONTENT_SECURITY_POLICY, mapErrorStatus } from '../src/sidecar/http-utils.mjs';
import { verifyRecordingRevealPath } from '../src/sidecar/routes-driver.mjs';
import { createLivePaneServer } from '../src/sidecar/server.mjs';
import { createUpdateCoordinator } from '../src/sidecar/update-coordinator.mjs';

function makeTempDir(prefix = 'agy-harden-v0321-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

function createFakeProcess(onCmd) {
  const proc = new EventEmitter();
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.killed = false;
  proc.exitCode = null;
  proc.commands = [];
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
      const msg = JSON.parse(line);
      proc.commands.push(msg);
      onCmd?.(msg, proc);
    }
  });
  return proc;
}

async function readSseEventsUntil(res, predicate, timeoutMs = 2_000) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const events = [];
  let buffer = '';
  let timer;

  const parseFrames = () => {
    let splitIdx;
    while ((splitIdx = buffer.indexOf('\n\n')) !== -1) {
      const rawBlock = buffer.slice(0, splitIdx);
      buffer = buffer.slice(splitIdx + 2);
      const lines = rawBlock.split('\n');
      let event = 'message';
      const dataLines = [];
      for (const line of lines) {
        if (line.startsWith(':')) continue;
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
      }
      if (dataLines.length > 0) {
        let parsed = dataLines.join('\n');
        try {
          parsed = JSON.parse(parsed);
        } catch {
          // Raw text
        }
        events.push({ event, data: parsed });
      }
    }
  };

  try {
    await Promise.race([
      (async () => {
        while (!predicate(events)) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          parseFrames();
        }
      })(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('SSE read timeout')), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
  return events;
}

function createBasicBridge(overrides = {}) {
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  return {
    getStatus: () => ({
      binaryFound: true,
      binaryPath: '/mock/cua-driver',
      connected: true,
      serverInfo: { name: 'cua-driver', version: '0.73.0' },
    }),
    setCustomBinaryPath: () => {},
    listTools: async () => [
      { name: 'click', description: 'Click target', inputSchema: { type: 'object', properties: {} } },
    ],
    callTool: async (name, args) => {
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
      if (name === 'agent_display' && args?.action === 'list') {
        return { structuredContent: { displays: [{ display_id: 7, name: 'AGY', x: -1280, y: 0, width: 1280, height: 800 }] } };
      }
      if (name === 'agent_display' && args?.action === 'create') {
        return { structuredContent: { display_id: 7, name: args.name, x: -1280, y: 0, width: args.width, height: args.height } };
      }
      if (name === 'agent_display' && args?.action === 'remove') {
        return { structuredContent: { display_id: args.display_id } };
      }
      if (name === 'list_sessions') {
        return {
          structuredContent: {
            sessions: [{ session: 'secret-sess-1', owner_short_id: 'abc', state: 'active', idle_seconds: 1 }],
          },
        };
      }
      if (name === 'check_permissions') {
        return { structuredContent: { accessibility: true, screen_recording: true } };
      }
      if (name === 'get_screen_size') {
        return { structuredContent: { width: 1440, height: 900 } };
      }
      if (name === 'get_window_state') {
        if (args?.include_screenshot === false) {
          return {
            structuredContent: {
              elements: [
                { element_index: 0, role: 'AXWindow', title: 'Calculator', frame: { x: 100, y: 80, w: 400, h: 500 } },
                { element_index: 1, role: 'AXButton', label: 'AC', frame: { x: 120, y: 120, w: 60, h: 40 } },
              ],
            },
          };
        }
        return {
          content: [{ type: 'image', mimeType: 'image/png', data: png.toString('base64') }],
          structuredContent: { screenshot_width: 400, screenshot_height: 500 },
        };
      }
      return { structuredContent: {} };
    },
    revokeAll: async () => ({ ok: true, stdout: 'revoked', stderr: '' }),
    revokeSession: async (id) => ({ ok: true, revokedSession: id, stdout: 'ok' }),
    destroy() {},
    ...overrides,
  };
}

// ============================================================================
// P1-1: Recording concurrency, windowId forwarding, start/stop overlap, unique filename,
//       auto-hide & chat-switch protection, update-coordinator guard
// ============================================================================

test('P1-1: buildRecordingFilename appends unique suffix even for identical Date timestamps', () => {
  const fixed = new Date(2026, 11, 4, 16, 30, 45, 123);
  const f1 = buildRecordingFilename('Calculator', fixed);
  const f2 = buildRecordingFilename('Calculator', fixed);
  const f3 = buildRecordingFilename('Calculator', fixed);
  assert.match(f1, /^Calculator-20261204-163045-123-[0-9a-f]{4}\.mp4$/);
  assert.ok(new Set([f1, f2, f3]).size >= 2, 'random suffix must prevent same-ms filename collisions');
});

test('P1-1: startRecording locks atomically before await show(), rolls back on failure, forwards windowId, handles start/stop overlap, and protects against expiry/chat-switch', async () => {
  const dir = makeTempDir();
  const recDir = join(dir, 'recordings');
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  settingsStore.update({ pipAutoHideSec: 1 });

  let fakeHelper = null;
  let releaseAnchor = null;
  let blockAnchor = true;
  let autoAckStart = true;

  const pm = createPipManager({
    getServerInfo: () => ({ origin: 'http://127.0.0.1:55555', port: 55555, adminToken: 'adm' }),
    settingsStore,
    platform: 'darwin',
    recordingDir: recDir,
    recordingTimeoutMs: 1_500,
    anchorCacheTtlMs: 0,
    getAnchorBounds: async () => {
      if (blockAnchor) {
        await new Promise((r) => {
          releaseAnchor = r;
        });
      }
      return { x: 0, y: 0, width: 1200, height: 800 };
    },
    ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
    spawnFn: () => {
      fakeHelper = createFakeProcess((cmd, proc) => {
        if (cmd.cmd === 'startRecording' && autoAckStart) {
          proc.stdout.write(
            `${JSON.stringify({
              event: 'recordingState',
              active: true,
              outputPath: cmd.outputPath,
              startedAt: Date.now(),
              durationMs: 0,
              frameCount: 1,
              bytes: 100,
              error: null,
            })}\n`,
          );
        }
      });
      return fakeHelper;
    },
  });

  try {
    await pm.setActiveConversation('conv-A');

    // 1. Atomic starting lock BEFORE await show(): second concurrent caller rejects immediately with RECORDING_ALREADY_ACTIVE
    const firstStartP = pm.startRecording({ pid: 42, windowId: 99, appName: 'Calculator', fps: 60 });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(pm.getRecordingStatus().starting, true);
    await assert.rejects(
      () => pm.startRecording({ pid: 42, windowId: 99, appName: 'Calculator' }),
      (err) => err instanceof CuaError && err.code === 'RECORDING_ALREADY_ACTIVE',
    );

    releaseAnchor();
    blockAnchor = false;
    const rec = await firstStartP;
    assert.equal(rec.active, true);

    // 2. startRecording forwards `windowId: resolvedWid` to native helper
    const startCmd = fakeHelper.commands.find((c) => c.cmd === 'startRecording');
    assert.ok(startCmd);
    assert.equal(startCmd.windowId, 99);

    // 3. Chat switch while recording MUST NOT call hideHelperOnly()
    const cmdsBeforeSwitch = fakeHelper.commands.length;
    await pm.setActiveConversation('conv-B');
    assert.equal(pm.getStatus().visible, true, 'PiP must stay visible during active recording on chat switch');
    assert.equal(
      fakeHelper.commands.slice(cmdsBeforeSwitch).some((c) => c.cmd === 'hide'),
      false,
      'must not send hide command while recording is active',
    );

    // 4. Stop recording -> while stopping, startRecording rejects with RECORDING_STOPPING
    const stopP = pm.stopRecording();
    await assert.rejects(
      () => pm.startRecording({ pid: 42, windowId: 99 }),
      (err) => err instanceof CuaError && err.code === 'RECORDING_STOPPING',
    );
    // Stray `active: true` event while stop is pending must NOT prematurely reject stopP!
    fakeHelper.stdout.write(
      `${JSON.stringify({
        event: 'recordingState',
        active: true,
        outputPath: rec.outputPath,
        startedAt: rec.startedAt,
        durationMs: 400,
        frameCount: 24,
        bytes: 4096,
        error: null,
      })}\n`,
    );
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(pm.getRecordingStatus().stopping, true);
    // Now final `active: false` resolves stopP cleanly AND deferred chat-switch reconcile hides old conv-A PiP!
    fakeHelper.stdout.write(
      `${JSON.stringify({
        event: 'recordingState',
        active: false,
        outputPath: rec.outputPath,
        startedAt: rec.startedAt,
        durationMs: 1200,
        frameCount: 72,
        bytes: 65536,
        error: null,
      })}\n`,
    );
    const stopped = await stopP;
    assert.equal(stopped.active, false);
    assert.equal(stopped.frameCount, 72);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(pm.getStatus().visible, false, 'deferred reconcileDisplay must hide old-conv PiP after recording finishes');

    // 5. Overlap race: stopRecording called while startRecording is still awaiting helper ack ->
    //    `active: true` start ack resolves startP and does NOT reject stopP!
    autoAckStart = false;
    const raceStartP = pm.startRecording({ pid: 42, windowId: 99, appName: 'Calculator' });
    await new Promise((r) => setTimeout(r, 15));
    const raceStopP = pm.stopRecording();
    const lastStartCmd = fakeHelper.commands.filter((c) => c.cmd === 'startRecording').at(-1);
    fakeHelper.stdout.write(
      `${JSON.stringify({
        event: 'recordingState',
        active: true,
        outputPath: lastStartCmd.outputPath,
        startedAt: Date.now(),
        durationMs: 0,
        frameCount: 1,
        bytes: 128,
        error: null,
      })}\n`,
    );
    const raceStarted = await raceStartP;
    assert.equal(raceStarted.active, true);
    assert.equal(pm.getRecordingStatus().stopping, true);
    fakeHelper.stdout.write(
      `${JSON.stringify({
        event: 'recordingState',
        active: false,
        outputPath: lastStartCmd.outputPath,
        startedAt: raceStarted.startedAt,
        durationMs: 250,
        frameCount: 15,
        bytes: 8192,
        error: null,
      })}\n`,
    );
    const raceStopped = await raceStopP;
    assert.equal(raceStopped.active, false);
    assert.equal(raceStopped.frameCount, 15);
  } finally {
    await pm.destroy();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P1-1: startRecording rolls back starting flag if show() fails, and update-coordinator blocks auto-hot-update while recording', async () => {
  const dir = makeTempDir();
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  settingsStore.update({ autoCheckUpdates: true, autoInstallUpdates: true });

  // Rollback check: helper unavailable -> show fails -> starting flag MUST reset to false
  const pmFail = createPipManager({
    getServerInfo: () => ({ origin: 'http://127.0.0.1:55555', port: 55555, adminToken: 'adm' }),
    settingsStore,
    platform: 'darwin',
    ensureBinary: () => ({ available: false, reason: 'compile_error' }),
  });
  await assert.rejects(
    () => pmFail.startRecording({ pid: 42, windowId: 99 }),
    (err) => err instanceof CuaError && err.code === 'RECORDING_UNAVAILABLE',
  );
  assert.equal(pmFail.getRecordingStatus().starting, false, 'starting lock must roll back cleanly on show failure');
  await pmFail.destroy();

  // update-coordinator check: blocks auto-install while active/starting/stopping
  let applyCount = 0;
  let recState = { active: true, starting: false, stopping: false };
  const coord = createUpdateCoordinator({
    settingsStore,
    pipManager: {
      hasActiveRuns: () => false,
      getRecordingStatus: () => recState,
      getStatus: () => ({ visible: false, expanded: false, inflightCount: 0, lastActivityAt: 0 }),
    },
    pluginUpdater: {
      applyUpdate: async () => {
        applyCount += 1;
        return { updated: true, newVersion: '0.3.22' };
      },
    },
    idleHotUpdateGraceMs: 0,
    idleHotUpdateRetryMs: 60_000,
  });

  try {
    coord.publishUpdateNotice({
      hasUpdate: true,
      currentVersion: '0.3.20',
      latestVersion: '0.3.21',
      dirtyWorkingTree: false,
    });
    assert.equal(await coord.maybeAutoInstallUpdate(), false, 'active recording must block auto-hot-update');

    recState = { active: false, starting: true, stopping: false };
    assert.equal(await coord.maybeAutoInstallUpdate(), false, 'starting recording must block auto-hot-update');

    recState = { active: false, starting: false, stopping: true };
    assert.equal(await coord.maybeAutoInstallUpdate(), false, 'stopping recording must block auto-hot-update');
    assert.equal(applyCount, 0);

    recState = { active: false, starting: false, stopping: false };
    assert.equal(await coord.maybeAutoInstallUpdate(), true, 'idle non-recording state allows auto-hot-update');
    assert.equal(applyCount, 1);
  } finally {
    coord.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// P1-2: 8-tool canonical 0.88.2 exporter allowlist, element_token resolution,
//       shorthand run_steps, hover/click/press_key canonicalization, skip start/empty/targetless
// ============================================================================

test('P1-2: runtime-bridge & exporter align with cua-driver 0.88.2 schema, resolve element_token, support shorthand run_steps, and enforce strict 8-tool allowlist', () => {
  assert.equal(GUI_ACTIVITY_TOOLS.has('hover'), true);
  assert.equal(CURSOR_ACTION_TOOLS.has('hover'), true);
  assert.equal(GUI_ACTIVITY_TOOLS.has('move_cursor'), true);
  assert.equal(CURSOR_ACTION_TOOLS.has('move_cursor'), true);
  assert.equal(RUN_STEPS_ALLOWED_TOOLS.size, 8);

  const resolveElement = (sid, idx) =>
    sid === 's0000cafe' && idx === 7 ? { role: 'AXButton', name: 'Calculate' } : null;

  // element_token resolution inside extractActivityFromToolCall & sanitizeStepSpec
  const tokAct = extractActivityFromToolCall(
    'click',
    { element_token: 's0000cafe:7', modifier: ['cmd'], count: 2, app: 'Calculator', window: 'Main' },
    { resolveElement },
  );
  assert.equal(tokAct.stepSpec.args.role, 'AXButton');
  assert.equal(tokAct.stepSpec.args.name, 'Calculate');
  assert.deepEqual(tokAct.stepSpec.args.modifier, ['cmd']);
  assert.equal(tokAct.stepSpec.args.count, 2);
  assert.equal(tokAct.stepSpec.args.window, 'Main');

  // Shorthand run_steps + canonical 0.88.2 schema keys & legacy canonicalization + redaction
  const batchSpec = sanitizeStepSpec(
    'run_steps',
    {
      steps: [
        { click: { element_token: 's0000cafe:7', modifier: ['cmd', 'shift'] } },
        { scroll: { direction: 'down', amount: 5, by: 'lines' } },
        { press_key: { key: 'Return', modifiers: ['command', 'shift'] } },
        { move_cursor: { x: 200, y: 150 } },
        { drag: { from_x: 10, from_y: 20, to_x: 100, to_y: 200, modifier: ['opt'] } },
        { right_click: { x: 50, y: 60, modifier: 'ctrl' } },
        { type_text: { text: 'SUPER_SECRET_PIN' } },
        { set_value: { role: 'AXTextField', name: 'Code', value: 'SECRET_CODE' } },
      ],
    },
    { resolveElement },
  );
  assert.equal(batchSpec.steps.length, 8);
  assert.equal(batchSpec.steps[0].tool, 'click');
  assert.equal(batchSpec.steps[0].args.role, 'AXButton');
  assert.equal(batchSpec.steps[0].args.name, 'Calculate');
  assert.deepEqual(batchSpec.steps[0].args.modifier, ['cmd', 'shift']);
  assert.equal(batchSpec.steps[1].args.amount, 5);
  assert.equal(batchSpec.steps[1].args.by, 'lines');
  assert.deepEqual(batchSpec.steps[2].args.modifiers, ['command', 'shift']);
  assert.deepEqual(batchSpec.steps[4].args.modifier, ['opt']);
  assert.equal(batchSpec.steps[5].args.modifier, 'ctrl');
  assert.equal(batchSpec.steps[6].args.text, INPUT_TEXT_PLACEHOLDER);
  assert.equal(batchSpec.steps[7].args.value, INPUT_TEXT_PLACEHOLDER);
  assert.equal(JSON.stringify(batchSpec).includes('SUPER_SECRET_PIN'), false);
  assert.equal(JSON.stringify(batchSpec).includes('SECRET_CODE'), false);

  // invoke_menu.path & launch_app.bundle_id preserved in sanitizeStepSpec
  const menuSpec = sanitizeStepSpec('invoke_menu', { path: ['File', 'Save As…'] });
  assert.deepEqual(menuSpec.args.path, ['File', 'Save As…']);
  const launchSpec = sanitizeStepSpec('launch_app', { name: 'Calculator', bundle_id: 'com.apple.calculator' });
  assert.equal(launchSpec.args.name, 'Calculator');
  assert.equal(launchSpec.args.bundle_id, 'com.apple.calculator');

  // Exporter strict 8-tool allowlist + phase === 'start' skip + empty run_steps skip + targetless pointer/drag (all 4 coords) skip
  const exported = extractExportableSteps([
    { id: 1, ts: 1, tool: 'launch_app', phase: 'finish', stepSpec: launchSpec }, // NOT in 8-tool allowlist
    { id: 2, ts: 2, tool: 'invoke_menu', phase: 'finish', stepSpec: menuSpec }, // NOT in 8-tool allowlist
    { id: 3, ts: 3, tool: 'click', phase: 'start', stepSpec: { tool: 'click', args: { x: 10, y: 20 } } }, // incomplete start skipped
    { id: 4, ts: 4, tool: 'run_steps', phase: 'finish', stepSpec: { tool: 'run_steps', args: {}, steps: [] } }, // empty run_steps never falls through
    { id: 5, ts: 5, tool: 'click', phase: 'finish', stepSpec: { tool: 'click', args: {} } }, // targetless pointer skipped
    { id: 6, ts: 6, tool: 'hover', phase: 'finish', stepSpec: { tool: 'hover', args: {} } }, // targetless hover skipped
    { id: 7, ts: 7, tool: 'drag', phase: 'finish', stepSpec: { tool: 'drag', args: { from_x: 1, from_y: 2 } } }, // drag missing to_x/to_y skipped
    { id: 8, ts: 8, tool: 'drag', phase: 'finish', stepSpec: { tool: 'drag', args: { to_x: 100, to_y: 200 } } }, // drag missing from_x/from_y skipped
    { id: 9, ts: 9, tool: 'run_steps', phase: 'finish', pid: 42, windowId: 99, stepSpec: batchSpec },
  ]);

  assert.equal(exported.length, 8);
  assert.equal(exported.some((s) => s.tool === 'run_steps' || s.tool === 'launch_app' || s.tool === 'invoke_menu'), false);
  assert.equal(exported[0].tool, 'click');
  assert.equal(exported[0].name, 'Calculate');
  assert.deepEqual(exported[0].modifier, ['cmd', 'shift']);
  assert.equal(exported[1].amount, 5);
  assert.equal(exported[1].by, 'lines');
  assert.deepEqual(exported[2].modifiers, ['cmd', 'shift']);
  assert.equal(exported[3].tool, 'hover');
  assert.equal(exported[4].tool, 'drag');
  assert.equal(exported[4].from_x, 10);
  assert.equal(exported[4].to_x, 100);
  assert.deepEqual(exported[4].modifier, ['opt']);
  assert.equal(exported[5].tool, 'click');
  assert.equal(exported[5].button, 'right');
  assert.equal(exported[5].modifier, 'ctrl');
  const expJson = generateActivityExport(
    [{ id: 9, ts: 9, tool: 'run_steps', phase: 'finish', pid: 42, windowId: 99, stepSpec: batchSpec }],
    { format: 'run_steps' },
  );
  assert.equal(expJson.stepCount, 8);
});

// ============================================================================
// P1-3: Virtual cursor works when autoPip is OFF or floating PiP is dismissed
// ============================================================================

test('P1-3: reportActivity triggers startCursorSequence and SSE pip/cursor events even when autoPip is false or run is dismissed', async () => {
  const dir = makeTempDir();
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  settingsStore.update({ autoPip: false, pipVirtualCursor: true });

  const emitted = [];
  const windows = [
    { pid: 42, windowId: 99, appName: 'Calculator', title: 'Calculator', bounds: { x: 100, y: 100, width: 400, height: 500 } },
  ];

  const pm = createPipManager({
    getServerInfo: () => ({ origin: 'http://127.0.0.1:55555', port: 55555, adminToken: 'adm' }),
    settingsStore,
    platform: 'darwin',
    discovery: { getSnapshot: async () => ({ windows }), invalidate() {} },
    resolveWindowElements: async () => [{ index: 1, role: 'AXButton', label: 'AC', cx: 200, cy: 250 }],
    onEvent: (type, payload, opts) => emitted.push({ type, payload, opts }),
    ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
    spawnFn: () => createFakeProcess(),
  });

  try {
    await pm.setActiveConversation('conv-1');

    // 1. With autoPip OFF: lookup cursorStep resolves and emits SSE pip + cursor
    const res1 = await pm.reportActivity({
      tool: 'click',
      pid: 42,
      windowId: 99,
      app: 'Calculator',
      session: 's1',
      conversationId: 'conv-1',
      phase: 'start',
      cursorSteps: [{ action: 'click', role: 'AXButton', name: 'AC', x: null, y: null }],
    });
    assert.equal(res1.autoPopped, false);
    assert.equal(res1.reason, 'auto_pip_disabled');
    await new Promise((r) => setTimeout(r, 30));

    assert.ok(emitted.some((e) => e.type === 'pip'), 'must emit pip SSE event when autoPip is false');
    const cursorEv1 = emitted.find((e) => e.type === 'cursor');
    assert.ok(cursorEv1, 'must emit cursor SSE event from startCursorSequence when autoPip is false');
    assert.equal(cursorEv1.payload.cursor.nx, 0.25); // (200-100)/400
    assert.equal(cursorEv1.payload.cursor.ny, 0.3); // (250-100)/500

    // 2. Now enable autoPip, let it pop, then dismiss it; subsequent activity still emits pip + cursor without re-popping!
    settingsStore.update({ autoPip: true });
    await pm.reportActivity({ tool: 'click', pid: 42, windowId: 99, session: 's2', conversationId: 'conv-1', phase: 'start' });
    assert.equal(pm.getStatus().visible, true);
    pm.hide({ userDismissed: true });
    assert.equal(pm.getStatus().visible, false);

    emitted.length = 0;
    const resDismissed = await pm.reportActivity({
      tool: 'click',
      pid: 42,
      windowId: 99,
      app: 'Calculator',
      session: 's2',
      conversationId: 'conv-1',
      phase: 'start',
      cursorSteps: [{ action: 'click', role: 'AXButton', name: 'AC', x: null, y: null }],
    });
    assert.equal(resDismissed.autoPopped, false);
    assert.equal(resDismissed.reason, 'dismissed_for_run');
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(pm.getStatus().visible, false, 'dismissed PiP must remain hidden');
    assert.equal(pm.getStatus().activeTarget?.windowId, 99, 'Aux Pane / viewer still receives activeTarget');
    assert.ok(emitted.some((e) => e.type === 'pip'), 'must emit pip SSE event when run is dismissed');
    assert.ok(emitted.some((e) => e.type === 'cursor'), 'must emit cursor SSE event when run is dismissed');
  } finally {
    await pm.destroy();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// P1-4: Multi-conv activity/export isolation, idle conversation refresh, formatActionLabel
// ============================================================================

test('P1-4: getActivityLog defaults to activeConversationId, setActiveConversation emits state-hint, formatActionLabel covers new tools, and idle endpoints refresh context', async () => {
  const dir = makeTempDir();
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  settingsStore.update({ autoPip: false });

  let hostConv = 'conv-A';
  let hostConvCalls = 0;
  const hostInjector = {
    getActiveConversationId: async () => {
      hostConvCalls += 1;
      return hostConv;
    },
    getStatus: () => ({ enabled: true, mounted: true }),
    start() {},
    async stop() {},
  };

  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm',
    viewerToken: 'vwr',
    bridge: createBasicBridge(),
    settingsStore,
    hostInjector,
    enablePipManager: true,
    enableFilmstripCapture: false,
    enableConversationWatcher: false,
    enablePassivePipObserver: false,
    resolveCallerConversation: null,
    disableHostPreload: true,
  });

  const ac = new AbortController();
  try {
    // Seed activities for conv-A and conv-B and verify formatActionLabel for canonical 0.88.2 tools
    await srv.pipManager.setActiveConversation('conv-A');
    await srv.pipManager.reportActivity({
      tool: 'get_desktop_state',
      pid: 42,
      windowId: 99,
      app: 'Calculator',
      conversationId: 'conv-A',
      phase: 'finish',
    });
    assert.equal(srv.pipManager.getStatus().actionLabel, '正在读取桌面 · Calculator');

    await srv.pipManager.reportActivity({
      tool: 'hover',
      pid: 42,
      windowId: 99,
      app: 'Calculator',
      conversationId: 'conv-A',
      phase: 'finish',
    });
    assert.equal(srv.pipManager.getStatus().actionLabel, '正在悬停光标 · Calculator');

    await srv.pipManager.reportActivity({
      tool: 'set_agent_cursor',
      pid: 42,
      windowId: 99,
      app: 'Calculator',
      conversationId: 'conv-A',
      phase: 'finish',
    });
    assert.equal(srv.pipManager.getStatus().actionLabel, '正在设置代理光标 · Calculator');

    await srv.pipManager.reportActivity({
      tool: 'click',
      pid: 42,
      windowId: 99,
      app: 'Calculator',
      conversationId: 'conv-A',
      phase: 'finish',
      stepSpec: { tool: 'click', args: { x: 10, y: 20 } },
    });
    await srv.pipManager.reportActivity({
      tool: 'click',
      pid: 42,
      windowId: 99,
      app: 'Notes',
      conversationId: 'conv-B',
      phase: 'finish',
      stepSpec: { tool: 'click', args: { x: 300, y: 400 } },
    });

    // Default getActivityLog() uses activeConversationId ('conv-A') -> excludes conv-B
    const logA = srv.pipManager.getActivityLog();
    assert.equal(logA.some((i) => i.conversationId === 'conv-B'), false);
    assert.equal(logA.some((i) => i.conversationId === 'conv-A'), true);

    // Connect SSE and verify setActiveConversation emits `state-hint` with `conversation_changed`
    const sseRes = await fetch(`${srv.origin}/api/events`, {
      headers: { 'X-Sidecar-Token': 'adm' },
      signal: ac.signal,
    });
    setTimeout(() => {
      void srv.pipManager.setActiveConversation('conv-B');
    }, 20);
    const evs = await readSseEventsUntil(
      sseRes,
      (list) => list.some((e) => e.event === 'state-hint' && e.data?.reason === 'conversation_changed'),
    );
    const chEv = evs.find((e) => e.event === 'state-hint' && e.data?.reason === 'conversation_changed');
    assert.equal(chEv.data.conversationId, 'conv-B');

    // Now test idle conversation refresh: create a fresh idle server (0 active runs) where pipManager starts on conv-A
    // while hostInjector already switched to conv-B. GET /api/activity and /api/activity/export refresh to conv-B!
  } finally {
    await srv.close();
    ac.abort();
  }

  // Separate idle test with 0 active runs
  hostConv = 'conv-B';
  hostConvCalls = 0;
  let currentConv = 'conv-A';
  const idlePm = {
    hasActiveRuns: () => false,
    setActiveConversation: async (id) => {
      currentConv = id;
      return { changed: true, conversationId: id };
    },
    getActivityLog: ({ conversationId = '' } = {}) => {
      const target = conversationId || currentConv;
      return [
        { id: 1, ts: 1, tool: 'click', conversationId: 'conv-A', phase: 'finish', stepSpec: { tool: 'click', args: { x: 1, y: 1 } } },
        { id: 2, ts: 2, tool: 'click', conversationId: 'conv-B', phase: 'finish', stepSpec: { tool: 'click', args: { x: 2, y: 2 } } },
      ].filter((r) => r.conversationId === target);
    },
    getStatus: () => ({ visible: false, activeConversationId: currentConv, activeRuns: [] }),
    destroy: async () => {},
  };

  const srvIdle = await createLivePaneServer({
    port: 0,
    adminToken: 'adm',
    viewerToken: 'vwr',
    bridge: createBasicBridge(),
    settingsStore,
    hostInjector,
    pipManager: idlePm,
    enableConversationWatcher: false,
    enablePassivePipObserver: false,
    disableHostPreload: true,
  });

  try {
    const actRes = await fetch(`${srvIdle.origin}/api/activity`, { headers: { 'X-Sidecar-Token': 'adm' } });
    assert.equal(actRes.status, 200);
    const actJson = await actRes.json();
    assert.equal(actJson.items.length, 1);
    assert.equal(actJson.items[0].conversationId, 'conv-B');
    assert.equal(hostConvCalls, 1);

    // Within 1.5s freshness window, subsequent /api/state and /api/activity/export do NOT re-query CDP!
    const expRes = await fetch(`${srvIdle.origin}/api/activity/export?format=run_steps`, {
      headers: { 'X-Sidecar-Token': 'adm' },
    });
    const expJson = await expRes.json();
    assert.equal(JSON.parse(expJson.content).steps[0].x, 2);
    assert.equal(hostConvCalls, 1, '1.5s throttle must prevent redundant CDP calls');
  } finally {
    await srvIdle.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// P1-5: onStateMutated SSE broadcasts + /api/settings/reset side effects + clear dedup
// ============================================================================

test('P1-5: all control mutations broadcast state-hint, /api/activity/clear emits single state-hint, and /api/settings/reset clears all caches and refreshes visible PiP', async () => {
  const dir = makeTempDir();
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });

  let listToolsCalls = 0;
  let driverStatusCalls = 0;
  let captureClearCount = 0;
  let pipShowCount = 0;
  const bridge = createBasicBridge({
    listTools: async () => {
      listToolsCalls += 1;
      return [{ name: 'click', description: 'Click', inputSchema: { type: 'object', properties: {} } }];
    },
    getDriverStatus: async () => {
      driverStatusCalls += 1;
      return { available: true, version: '0.73.0', update: null, channel: null, permissions: null, config: {}, themes: [] };
    },
  });

  let pipVisible = true;
  const fakePm = {
    getStatus: () => ({ visible: pipVisible, activeRuns: [] }),
    show: async () => {
      pipShowCount += 1;
      return { shown: true };
    },
    syncConfig: () => true,
    clearActivityLog: () => {
      srv.eventHub.broadcast('state-hint', { reason: 'activity_cleared' });
      return { cleared: true };
    },
    destroy: async () => {},
  };

  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm',
    viewerToken: 'vwr',
    bridge,
    settingsStore,
    pipManager: fakePm,
    allowNonMacDisplay: true,
    enableConversationWatcher: false,
    enablePassivePipObserver: false,
    disableHostPreload: true,
  });

  const origClear = srv.capture.clearCache.bind(srv.capture);
  srv.capture.clearCache = () => {
    captureClearCount += 1;
    return origClear();
  };

  const ac = new AbortController();
  const post = (path, body = {}) =>
    fetch(`${srv.origin}${path}`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

  try {
    // Warm toolsCatalog and driverStatus caches
    await fetch(`${srv.origin}/api/settings`, { headers: { 'X-Sidecar-Token': 'adm' } });
    await fetch(`${srv.origin}/api/driver/status`, { headers: { 'X-Sidecar-Token': 'adm' } });
    assert.equal(listToolsCalls, 1);
    assert.equal(driverStatusCalls, 1);

    const sseRes = await fetch(`${srv.origin}/api/events`, {
      headers: { 'X-Sidecar-Token': 'adm' },
      signal: ac.signal,
    });

    const expectedReasons = [
      'display_created',
      'display_removed',
      'window_moved_to_display',
      'window_moved_to_main',
      'window_brought_to_front',
      'sessions_revoked',
      'session_revoked',
      'settings_updated',
      'settings_reset',
      'activity_cleared',
    ];

    setTimeout(async () => {
      await post('/api/display/create', { width: 1280, height: 800 });
      await post('/api/display/remove', { displayId: 7 });
      await post('/api/window/move-to-display', { pid: 42, windowId: 99, displayId: 7 });
      await post('/api/window/move-to-main', { pid: 42, windowId: 99 });
      await post('/api/window/bring-to-front', { pid: 42, windowId: 99 });
      await post('/api/revoke', {});
      await post('/api/session/revoke', { session: 'sess-1' });
      await post('/api/settings', { pipCorner: 'bottom-right' });
      captureClearCount = 0;
      pipShowCount = 0;
      await post('/api/settings/reset', {});
      await post('/api/activity/clear', {});
    }, 25);

    const evs = await readSseEventsUntil(
      sseRes,
      (list) => list.some((e) => e.event === 'state-hint' && e.data?.reason === 'activity_cleared'),
      3_000,
    );
    const reasons = evs.filter((e) => e.event === 'state-hint').map((e) => e.data?.reason);
    for (const r of expectedReasons) {
      assert.ok(reasons.includes(r), `missing state-hint reason: ${r}`);
    }
    assert.equal(
      reasons.filter((r) => r === 'activity_cleared').length,
      1,
      '/api/activity/clear must NOT emit duplicate state-hint events',
    );

    // Verify /api/settings/reset cleared capture cache, toolsCatalog cache, driverStatus cache, and refreshed visible PiP
    assert.ok(captureClearCount >= 1, '/api/settings/reset must call capture.clearCache()');
    assert.equal(pipShowCount, 1, '/api/settings/reset must refresh visible PiP');
    await fetch(`${srv.origin}/api/settings`, { headers: { 'X-Sidecar-Token': 'adm' } });
    await fetch(`${srv.origin}/api/driver/status`, { headers: { 'X-Sidecar-Token': 'adm' } });
    assert.equal(listToolsCalls, 2, '/api/settings/reset must invalidate toolsCatalog cache');
    assert.equal(driverStatusCalls, 2, '/api/settings/reset must invalidate driverStatus cache');
  } finally {
    await srv.close();
    ac.abort();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// P2-1: Strict viewerToken scope, SSE viewer isolation & Admin slot reservation, CSP
// ============================================================================

test('P2-1: viewerToken is strictly least-privilege across GET APIs, SSE streams (with 4 reserved Admin slots), and HTML CSP headers', async () => {
  const dir = makeTempDir();
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  settingsStore.update({ customDriverPath: '/secret/private/cua-driver', language: 'en' });

  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm-p21',
    viewerToken: 'vwr-p21',
    bridge: createBasicBridge(),
    settingsStore,
    pipManager: {
      getStatus: () => ({
        visible: false,
        activeConversationId: 'conv-1',
        displayedRunKey: 'sess:conv-1:s1',
        activeTarget: { pid: 42, windowId: 99, appName: 'Calculator' },
        activeRuns: [{ runKey: 'sess:conv-other:secret-sess', session: 'secret-sess', conversationId: 'conv-other' }],
      }),
      getActivityLog: () => [{ id: 1, ts: 1, tool: 'click', conversationId: 'conv-1', phase: 'finish' }],
      getThumbnail: () => ({ buffer: Buffer.from('JPEG'), mimeType: 'image/jpeg' }),
      getRecordingStatus: () => ({
        supported: true,
        active: true,
        outputPath: '/Users/private/Movies/secret.mp4',
        filename: 'secret.mp4',
        dir: '/Users/private/Movies',
      }),
      destroy: async () => {},
    },
    disableHostPreload: true,
  });

  const viewerAc = new AbortController();
  const adminAc = new AbortController();
  try {
    // 1. Admin-only GET routes reject viewerToken with 403 READ_ONLY_SCOPE
    for (const path of [
      '/api/diagnostics',
      '/api/driver/status',
      '/api/window/elements?pid=42&window_id=99',
      '/api/activity',
      '/api/activity/thumbnail?id=th_1',
      '/api/activity/export?format=run_steps',
    ]) {
      const r = await fetch(`${srv.origin}${path}`, { headers: { 'X-Sidecar-Token': 'vwr-p21' } });
      assert.equal(r.status, 403, `viewer must get 403 on ${path}`);
      assert.equal((await r.json()).code, 'READ_ONLY_SCOPE');
    }

    // 2. GET /api/settings returns ONLY viewer-safe display subset for viewer
    const vSetRes = await fetch(`${srv.origin}/api/settings`, { headers: { 'X-Sidecar-Token': 'vwr-p21' } });
    assert.equal(vSetRes.status, 200);
    const vSet = await vSetRes.json();
    assert.equal(vSet.ok, true);
    assert.deepEqual(Object.keys(vSet.settings).sort(), [
      'defaultFps',
      'expandedDimension',
      'jpegQuality',
      'language',
      'pipVirtualCursor',
      'streamFormat',
    ]);
    assert.equal('customDriverPath' in vSet.settings, false);
    assert.equal('toolsCatalog' in vSet, false);
    assert.equal('profileSets' in vSet, false);

    // 3. GET /api/state strips recentActivity, sessions, activeRuns, and local recording paths for viewer
    const vStateRes = await fetch(`${srv.origin}/api/state`, { headers: { 'X-Sidecar-Token': 'vwr-p21' } });
    assert.equal(vStateRes.status, 200);
    const vState = await vStateRes.json();
    assert.equal('recentActivity' in vState, false);
    assert.equal('sessions' in vState, false);
    assert.equal('activeRuns' in vState.pip, false, 'viewer pip must not expose activeRuns');
    assert.equal('activeConversationId' in vState.pip, false);
    assert.equal('displayedRunKey' in vState.pip, false);
    assert.equal(vState.pip.activeTarget?.pid, 42, 'viewer pip keeps activeTarget');
    assert.deepEqual(vState.recording, { active: true });
    assert.equal(JSON.stringify(vState).includes('/Users/private'), false);
    assert.equal(JSON.stringify(vState).includes('conv-other'), false);
    assert.equal(JSON.stringify(vState).includes('secret-sess'), false);

    // 4. SSE: viewer gets redacted initial connected.recording & pip, NO activity events, and redacted recording broadcasts
    const sseViewer = await fetch(`${srv.origin}/api/events`, {
      headers: { 'X-Sidecar-Token': 'vwr-p21' },
      signal: viewerAc.signal,
    });
    const sseAdmin = await fetch(`${srv.origin}/api/events`, {
      headers: { 'X-Sidecar-Token': 'adm-p21' },
      signal: adminAc.signal,
    });

    setTimeout(() => {
      srv.eventHub.broadcast('activity', { tool: 'click', pid: 42 }, { conversationId: 'conv-1' });
      srv.eventHub.broadcast('recording', {
        active: true,
        outputPath: '/Users/private/Movies/live.mp4',
        filename: 'live.mp4',
      });
      srv.eventHub.broadcast('state-hint', { reason: 'sync_done' });
    }, 25);

    const vEvs = await readSseEventsUntil(sseViewer, (l) => l.some((e) => e.event === 'state-hint'));
    const aEvs = await readSseEventsUntil(sseAdmin, (l) => l.some((e) => e.event === 'state-hint'));

    assert.deepEqual(vEvs[0].data.recording, { active: true });
    assert.equal('activeRuns' in vEvs[0].data.pip, false, 'viewer connected.pip must strip activeRuns');
    assert.equal(vEvs.some((e) => e.event === 'activity'), false, 'viewer must NEVER receive activity SSE');
    assert.equal(aEvs.some((e) => e.event === 'activity'), true, 'admin must receive activity SSE');
    const vRec = vEvs.find((e) => e.event === 'recording');
    assert.deepEqual(vRec?.data, { active: true });
    assert.equal(JSON.stringify(vEvs).includes('/Users/private'), false);
    assert.equal(JSON.stringify(vEvs).includes('conv-other'), false);
    const aRec = aEvs.find((e) => e.event === 'recording');
    assert.equal(aRec?.data?.outputPath, '/Users/private/Movies/live.mp4');

    // 5. HTML responses carry strict CSP header allowing plugin: and loopback Hub iframe ancestors
    for (const htmlPath of ['/?token=adm-p21', '/viewer?viewerToken=vwr-p21', '/settings?token=adm-p21', '/pip?token=adm-p21']) {
      const hRes = await fetch(`${srv.origin}${htmlPath}`);
      assert.equal(hRes.status, 200);
      const csp = hRes.headers.get('content-security-policy');
      assert.equal(csp, HTML_CONTENT_SECURITY_POLICY);
      assert.match(csp, /frame-ancestors[^;]*'self'/);
      assert.match(csp, /frame-ancestors[^;]*plugin:/);
      assert.match(csp, /frame-ancestors[^;]*http:\/\/127\.0\.0\.1:\*/);
      assert.match(csp, /frame-ancestors[^;]*https:\/\/127\.0\.0\.1:\*/);
      assert.match(csp, /frame-ancestors[^;]*http:\/\/localhost:\*/);
      assert.match(csp, /frame-ancestors[^;]*https:\/\/localhost:\*/);
    }
  } finally {
    await srv.close();
    viewerAc.abort();
    adminAc.abort();
    rmSync(dir, { recursive: true, force: true });
  }

  // 6. Direct EventHub check: reserve 4 of MAX_SSE_CLIENTS (24) for Admin clients (viewer max = 20)
  const hub = createEventHub({ maxClients: MAX_SSE_CLIENTS, heartbeatMs: 0 });
  const makeDummyRes = () => {
    const ee = new EventEmitter();
    ee.writableEnded = false;
    ee.destroyed = false;
    ee.writeHead = () => {};
    ee.write = () => true;
    ee.end = () => {
      ee.writableEnded = true;
    };
    ee.destroy = () => {
      ee.destroyed = true;
    };
    return ee;
  };
  try {
    for (let i = 0; i < 20; i += 1) {
      const r = hub.attach(new EventEmitter(), makeDummyRes(), { isAdmin: false });
      assert.equal(r.accepted, true, `viewer #${i + 1} should fit in 20 viewer slots`);
    }
    const viewer21 = hub.attach(new EventEmitter(), makeDummyRes(), { isAdmin: false });
    assert.equal(viewer21.accepted, false, '21st viewer must be rejected to preserve 4 Admin slots');
    assert.equal(viewer21.status, 503);

    for (let i = 0; i < 4; i += 1) {
      const a = hub.attach(new EventEmitter(), makeDummyRes(), { isAdmin: true });
      assert.equal(a.accepted, true, `Admin #${i + 1} must succeed in reserved Admin slot`);
    }
    const admin5 = hub.attach(new EventEmitter(), makeDummyRes(), { isAdmin: true });
    assert.equal(admin5.accepted, false, '25th client exceeds MAX_SSE_CLIENTS=24');
  } finally {
    hub.closeAll();
  }
});

// ============================================================================
// P2-2: 4-site tool-aware `name` vs `app` fix
// ============================================================================

test('P2-2: all 4 sibling sites only treat `name` as app on `launch_app` (never on UI element tools)', async () => {
  // Site 1: runtime-bridge.mjs
  const clickAct = extractActivityFromToolCall('click', { pid: 42, window_id: 99, role: 'AXButton', name: 'Submit' });
  assert.equal(clickAct.app, '', 'click.name is an element name, NOT an app name');

  const batchAct = extractActivityFromToolCall('run_steps', {
    steps: [{ click: { pid: 42, window_id: 99, name: 'Submit' } }],
  });
  assert.equal(batchAct.app, '', 'nested click.name must NOT become app');

  const launchAct = extractActivityFromToolCall('launch_app', { name: 'Calculator' });
  assert.equal(launchAct.app, 'Calculator', 'launch_app.name IS an app name');

  // Sites 2 & 3: proxy.mjs (`extractResultTarget` & `handleUpstreamLine`)
  const activities = [];
  const clientIn = new PassThrough();
  const clientOut = new PassThrough();
  const waiters = new Map();
  let buf = '';
  clientOut.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (waiters.has(msg.id)) {
        const fn = waiters.get(msg.id);
        waiters.delete(msg.id);
        fn(msg);
      }
    }
  });
  const proxy = createMcpFilterProxy({
    profile: 'desktop',
    binaryPath: '/fake/cua-driver',
    inStream: clientIn,
    outStream: clientOut,
    errStream: new PassThrough(),
    onToolActivity: (ev) => activities.push(ev),
    spawnFn: () =>
      createFakeProcess((msg, proc) => {
        if (msg.method === 'initialize') {
          proc.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { capabilities: { tools: {} } } })}\n`);
        } else if (msg.method === 'tools/call' && msg.params.name === 'click') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { structuredContent: { pid: 42, window_id: 99, name: 'Submit' } },
            })}\n`,
          );
        } else if (msg.method === 'tools/call' && msg.params.name === 'launch_app') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { structuredContent: { pid: 77, window_id: 88, name: 'Calculator' } },
            })}\n`,
          );
        }
      }),
  });
  let seq = 1;
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const id = seq++;
      waiters.set(id, resolve);
      clientIn.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  try {
    await send('initialize', {});
    await send('tools/call', { name: 'click', arguments: { pid: 42, window_id: 99, name: 'Submit' } });
    await send('tools/call', { name: 'launch_app', arguments: { name: 'Calculator' } });

    const clickFinish = activities.find((a) => a.tool === 'click' && a.phase === 'finish');
    assert.equal(clickFinish.app, '', 'proxy must not treat click result/args.name as app');
    const launchFinish = activities.find((a) => a.tool === 'launch_app' && a.phase === 'finish');
    assert.equal(launchFinish.app, 'Calculator', 'proxy must treat launch_app.name as app');
  } finally {
    proxy.close();
  }

  // Site 4: transcript-attribution.mjs
  const dir = makeTempDir();
  try {
    clearTranscriptAttributionCache();
    const convId = '11111111-2222-3333-4444-555555555555';
    const logDir = join(dir, convId, '.system_generated', 'logs');
    mkdirSync(logDir, { recursive: true });
    const now = Date.now();
    writeFileSync(
      join(logDir, 'transcript.jsonl'),
      `${JSON.stringify({
        type: 'PLANNER_RESPONSE',
        created_at: new Date(now - 500).toISOString(),
        tool_calls: [
          {
            name: 'call_mcp_tool',
            args: {
              ServerName: '"agy-computer-use_desktop"',
              ToolName: '"click"',
              Arguments: JSON.stringify({ pid: 42, window_id: 99, role: 'AXButton', name: 'Submit' }),
            },
          },
        ],
      })}\n`,
      'utf8',
    );
    // Query carries app='Calculator' (from snapshot cache); if transcript wrongly treated click.name='Submit'
    // as app, appsCompatible('Calculator', 'Submit') would hard-disqualify this conversation!
    const matched = resolveCallerConversationFromTranscripts({
      tool: 'click',
      pid: 42,
      windowId: 99,
      app: 'Calculator',
      brainDir: dir,
      now,
    });
    assert.equal(matched, convId, 'click.name must not disqualify transcript attribution against app=Calculator');
  } finally {
    clearTranscriptAttributionCache();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// P2-5: RECORDING_STOPPING -> 409, reveal isFile(), updater.mjs branch/stream/prune
// ============================================================================

test('P2-5: RECORDING_STOPPING maps to 409 and verifyRecordingRevealPath rejects directories ending with .mp4', () => {
  assert.equal(mapErrorStatus(new CuaError('RECORDING_STOPPING', 'stopping')), 409);
  assert.equal(mapErrorStatus(new CuaError('RECORDING_ALREADY_ACTIVE', 'active')), 409);

  const recDir = makeTempDir('agy-reveal-');
  try {
    const fakeDirMp4 = join(recDir, 'tricky.mp4');
    mkdirSync(fakeDirMp4, { recursive: true });
    const resDir = verifyRecordingRevealPath(fakeDirMp4, recDir);
    assert.equal(resDir.ok, false);
    assert.equal(resDir.status, 403);
    assert.equal(resDir.code, 'FORBIDDEN_PATH');

    const realMp4 = join(recDir, 'valid.mp4');
    writeFileSync(realMp4, 'MP4_DATA');
    const resFile = verifyRecordingRevealPath(realMp4, recDir);
    assert.equal(resFile.ok, true);
  } finally {
    rmSync(recDir, { recursive: true, force: true });
  }
});

test('P2-5: updater.mjs enforces branch check, streaming tarball size cap, and obsolete file pruning while preserving local metadata', async () => {
  const dir = makeTempDir('agy-upd-p25-');
  try {
    // 1. Git branch mismatch fails closed with BRANCH_MISMATCH before git fetch/merge
    const gitDir = join(dir, 'git-repo');
    mkdirSync(join(gitDir, '.git'), { recursive: true });
    writeFileSync(join(gitDir, 'package.json'), JSON.stringify({ name: 'agy-computer-use', version: '0.3.20' }));
    const gitCalls = [];
    const gitUpdater = createPluginUpdater({
      repoRoot: gitDir,
      branch: 'main',
      fetchFn: async (url) => {
        if (url.includes('raw.githubusercontent.com')) {
          return { ok: true, status: 200, json: async () => ({ version: '0.3.21' }) };
        }
        return { ok: false, status: 404 };
      },
      execFileSyncFn: (_cmd, args) => {
        gitCalls.push(args);
        if (args[0] === 'rev-parse' && args[1] === '--short') return 'abc1234\n';
        if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return 'feature/wip\n';
        if (args[0] === 'status') return '';
        return '';
      },
    });
    await assert.rejects(() => gitUpdater.applyUpdate(), (err) => err.code === 'BRANCH_MISMATCH');
    assert.equal(
      gitCalls.some((a) => a[0] === 'fetch' || a[0] === 'merge'),
      false,
      'must not run git fetch or merge when local branch differs from target branch',
    );

    // 2. Streaming tarball size cap aborts mid-stream without reading unbounded chunks
    const tarDir = join(dir, 'tar-install');
    mkdirSync(tarDir, { recursive: true });
    writeFileSync(join(tarDir, 'package.json'), JSON.stringify({ name: 'agy-computer-use', version: '0.3.20' }));
    writeFileSync(join(tarDir, 'plugin.json'), JSON.stringify({ name: 'agy-computer-use', version: '0.3.20' }));

    let chunksPulled = 0;
    let streamCancelled = false;
    const streamUpdater = createPluginUpdater({
      repoRoot: tarDir,
      maxTarballBytes: 1024,
      fetchFn: async (url) => {
        if (url.includes('raw.githubusercontent.com')) {
          return { ok: true, status: 200, json: async () => ({ version: '0.3.21' }) };
        }
        if (url.includes('codeload.github.com')) {
          const body = new ReadableStream(
            {
              pull(controller) {
                chunksPulled += 1;
                controller.enqueue(new Uint8Array(600));
              },
              cancel() {
                streamCancelled = true;
              },
            },
            { highWaterMark: 0 },
          );
          return { ok: true, status: 200, headers: new Headers(), body };
        }
        return { ok: false, status: 404 };
      },
    });
    await assert.rejects(() => streamUpdater.applyUpdate(), /exceeds 1024 limit/i);
    assert.equal(chunksPulled, 2, 'must abort immediately on chunk exceeding maxTarballBytes');
    assert.equal(streamCancelled, true, 'must cancel response stream on overflow');

    // 3. Tarball update prunes deleted files/dirs while preserving node_modules, .agents, and install receipts
    mkdirSync(join(tarDir, 'src', 'obsolete-dir'), { recursive: true });
    mkdirSync(join(tarDir, 'node_modules', 'pkg'), { recursive: true });
    mkdirSync(join(tarDir, '.agents', 'wiki'), { recursive: true });
    writeFileSync(join(tarDir, 'src', 'obsolete-dir', 'old.mjs'), 'old');
    writeFileSync(join(tarDir, 'src', 'removed.mjs'), 'removed');
    writeFileSync(join(tarDir, 'node_modules', 'pkg', 'index.js'), 'keep');
    writeFileSync(join(tarDir, '.agents', 'wiki', 'NOTES.md'), 'keep-agents');
    writeFileSync(join(tarDir, '.agy-install.json'), JSON.stringify({ installedAt: '2026-01-01' }));
    writeFileSync(join(tarDir, '.agy-market-receipt.json'), JSON.stringify({ id: 'agy-computer-use', version: '0.3.20' }));

    const stage = join(dir, 'stage-new', 'agy-computer-use-main');
    mkdirSync(join(stage, 'src'), { recursive: true });
    writeFileSync(join(stage, 'package.json'), JSON.stringify({ name: 'agy-computer-use', version: '0.3.21' }));
    writeFileSync(join(stage, 'plugin.json'), JSON.stringify({ name: 'agy-computer-use', version: '0.3.21' }));
    writeFileSync(join(stage, 'src', 'fresh.mjs'), 'fresh');
    const newTar = join(dir, 'new.tar.gz');
    execFileSync('tar', ['-czf', newTar, '-C', join(dir, 'stage-new'), 'agy-computer-use-main']);

    const pruneUpdater = createPluginUpdater({
      repoRoot: tarDir,
      fetchFn: async (url) => {
        if (url.includes('raw.githubusercontent.com')) {
          return { ok: true, status: 200, json: async () => ({ version: '0.3.21' }) };
        }
        if (url.includes('codeload.github.com')) {
          const data = readFileSync(newTar);
          const body = new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(data));
              controller.close();
            },
          });
          return { ok: true, status: 200, headers: new Headers(), body };
        }
        return { ok: false, status: 404 };
      },
    });

    const applied = await pruneUpdater.applyUpdate();
    assert.equal(applied.updated, true);
    assert.equal(existsSync(join(tarDir, 'src', 'fresh.mjs')), true);
    assert.equal(existsSync(join(tarDir, 'src', 'removed.mjs')), false, 'removed file must be pruned');
    assert.equal(existsSync(join(tarDir, 'src', 'obsolete-dir')), false, 'obsolete directory must be pruned');
    assert.equal(existsSync(join(tarDir, 'node_modules', 'pkg', 'index.js')), true, 'node_modules must be preserved');
    assert.equal(existsSync(join(tarDir, '.agents', 'wiki', 'NOTES.md')), true, '.agents must be preserved');
    assert.equal(existsSync(join(tarDir, '.agy-install.json')), true, '.agy-install.json must be preserved');
    assert.equal(
      JSON.parse(readFileSync(join(tarDir, '.agy-market-receipt.json'), 'utf8')).version,
      '0.3.21',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

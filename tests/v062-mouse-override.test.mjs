import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCoopCoordinator } from '../src/sidecar/coop.mjs';
import { createLivePaneServer } from '../src/sidecar/server.mjs';
import { createSettingsStore } from '../src/shared/settings.mjs';
import { isForegroundToolCall } from '../src/pip/runtime-bridge.mjs';
import { ensureCompiledPipHelper, readAllSwiftSource } from './helpers/swift-fixture.mjs';

function makeTempDir() {
  return mkdtempSync(join(tmpdir(), 'agy-cu-v062-'));
}

test('v0.6.2: isForegroundToolCall distinguishes explicit foreground pointer actions from default background calls', () => {
  // Default background calls MUST return false
  assert.equal(isForegroundToolCall('click', { x: 10, y: 20 }), false);
  assert.equal(isForegroundToolCall('type_text', { text: 'hello' }), false);
  assert.equal(isForegroundToolCall('computer', { window: 1, actions: [{ click: [10, 20] }] }), false);
  assert.equal(isForegroundToolCall('browser', { action: 'browser_click', arguments: { selector: '#go' } }), false);
  assert.equal(isForegroundToolCall('run_steps', { steps: [{ click: { x: 10, y: 20 } }] }), false);

  // Explicit foreground actions MUST return true
  assert.equal(isForegroundToolCall('bring_to_front', { pid: 100 }), true);
  assert.equal(isForegroundToolCall('click', { x: 10, y: 20, delivery_mode: 'foreground' }), true);
  assert.equal(isForegroundToolCall('computer', { foreground: true, actions: [{ click: [10, 20] }] }), true);
  assert.equal(
    isForegroundToolCall('browser', { action: 'browser_click', arguments: { delivery_mode: 'foreground' } }),
    true,
  );
  assert.equal(
    isForegroundToolCall('run_steps', { steps: [{ click: { x: 10, y: 20, delivery_mode: 'foreground' } }] }),
    true,
  );
  assert.equal(
    isForegroundToolCall('run_steps', { steps: [{ tool: 'bring_to_front', args: { pid: 100 } }] }),
    true,
  );
  assert.equal(
    isForegroundToolCall('run_steps', {
      steps: [{ tool: 'browser', args: { action: 'browser_click', arguments: { delivery_mode: 'foreground' } } }],
    }),
    true,
  );
});

test('v0.6.2: Coop & /api/agent/preflight ONLY arm mainDisplayActionActive on confirmed main-display foreground calls', async () => {
  const dir = makeTempDir();
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  settingsStore.update({ humanOverrideOnMouseMove: true, guardrailsEnabled: false });

  const syncedConfigs = [];
  const coop = createCoopCoordinator({
    settingsStore,
    onSyncCoopConfig: (cfg) => syncedConfigs.push({ ...cfg }),
  });

  try {
    // 1. Default background write calls on main display MUST NOT arm mainDisplayActionActive
    for (const call of [
      { tool: 'click', args: { x: 100, y: 200 }, inVirtualDisplay: false, targetDisplayKnown: true },
      { tool: 'type_text', args: { text: 'hi' }, inVirtualDisplay: false, targetDisplayKnown: true },
      { tool: 'computer', args: { window: 42, actions: [{ click: [10, 20] }] }, inVirtualDisplay: false, targetDisplayKnown: true },
      { tool: 'launch_app', args: { name: 'Calculator' }, inVirtualDisplay: false, targetDisplayKnown: false },
    ]) {
      const res = await coop.preflight(call);
      assert.equal(res.allow, true);
      assert.equal(coop.getState().mainDisplayActionActive, false, `${call.tool} background call must NOT arm mouse override`);
    }

    // Stray humanMouseOverride during background runs MUST NOT pause the Agent
    coop.handleHelperCoopEvent({ event: 'humanMouseOverride', distance: 90, ts: Date.now() });
    assert.equal(coop.getState().paused, false);

    // 2. Foreground call on Virtual Display MUST NOT arm mainDisplayActionActive
    const vFg = await coop.preflight({
      tool: 'click',
      args: { x: 10, y: 10, delivery_mode: 'foreground' },
      inVirtualDisplay: true,
      targetDisplayKnown: true,
    });
    assert.equal(vFg.allow, true);
    assert.equal(coop.getState().mainDisplayActionActive, false);

    // 3. Foreground call with unknown target display (cache miss / missing pid+windowId) MUST NOT arm
    const unknownFg = await coop.preflight({
      tool: 'bring_to_front',
      args: {},
      inVirtualDisplay: false,
      targetDisplayKnown: false,
    });
    assert.equal(unknownFg.allow, true);
    assert.equal(coop.getState().mainDisplayActionActive, false);

    // 4. Confirmed main-display foreground call DOES arm mainDisplayActionActive -> yields on mouse move!
    const mainFg = await coop.preflight({
      tool: 'click',
      args: { x: 10, y: 10, delivery_mode: 'foreground' },
      inVirtualDisplay: false,
      targetDisplayKnown: true,
    });
    assert.equal(mainFg.allow, true);
    assert.equal(coop.getState().mainDisplayActionActive, true);
    assert.ok(syncedConfigs.some((c) => c.mainDisplayActionActive === true));

    coop.handleHelperCoopEvent({ event: 'humanMouseOverride', distance: 64, ts: Date.now() });
    assert.equal(coop.getState().paused, true);
    assert.equal(coop.getState().reason, 'human_mouse_override');
  } finally {
    coop.destroy();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v0.6.2: Sidecar /api/agent/preflight route sets targetDisplayKnown=false on missing/unmatched windows', async () => {
  const dir = makeTempDir();
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  settingsStore.update({ humanOverrideOnMouseMove: true, guardrailsEnabled: false });

  const mockWindows = [
    { pid: 10, window_id: 11, app_name: 'Calculator', title: 'Calc', bounds: { x: 1500, y: 0, width: 300, height: 400 }, display_id: 2, is_on_screen: true },
    { pid: 20, window_id: 21, app_name: 'Notes', title: 'Notes', bounds: { x: 100, y: 100, width: 500, height: 400 }, display_id: 1, is_on_screen: true },
  ];
  const mockBridge = {
    getStatus: () => ({ binaryFound: true, connected: true, serverInfo: { name: 'cua-driver', version: '0.77.1' }, consecutiveFailures: 0, stderrTail: [] }),
    async listTools() { return []; },
    async callTool(name) {
      if (name === 'list_windows') return { structuredContent: { windows: mockWindows } };
      if (name === 'agent_display') return { structuredContent: { displays: [{ display_id: 2, name: 'Agent Desktop', x: 1440, y: 0, width: 1280, height: 800 }] } };
      if (name === 'check_permissions') return { structuredContent: { accessibility: true, screen_recording: true } };
      return { structuredContent: { ok: true } };
    },
    destroy() {},
  };

  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm-062',
    viewerToken: 'vwr-062',
    settingsStore,
    bridge: mockBridge,
    enablePipManager: false,
    enableRuntimeFile: false,
    disableHostPreload: true,
    enableAutoUpdateCheck: false,
    enablePassivePipObserver: false,
    enableConversationWatcher: false,
    enableWatchdog: false,
  });

  const H = { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-062' };
  try {
    // Unknown target (no pid/windowId) even with bring_to_front or explicit inVirtualDisplay:false -> targetDisplayKnown=false -> does NOT arm!
    const noTarget = await fetch(`${srv.origin}/api/agent/preflight`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ tool: 'bring_to_front', inVirtualDisplay: false, args: {} }),
    }).then((r) => r.json());
    assert.equal(noTarget.allow, true);
    assert.equal(srv.coop.getState().mainDisplayActionActive, false);

    // Cache-miss pid/windowId -> does NOT arm!
    const missTarget = await fetch(`${srv.origin}/api/agent/preflight`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ tool: 'click', pid: 9999, windowId: 9999, args: { delivery_mode: 'foreground' } }),
    }).then((r) => r.json());
    assert.equal(missTarget.allow, true);
    assert.equal(srv.coop.getState().mainDisplayActionActive, false);

    // Background click on confirmed main-display Notes (20/21) -> does NOT arm!
    const bgMain = await fetch(`${srv.origin}/api/agent/preflight`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ tool: 'click', pid: 20, windowId: 21, args: { x: 12, y: 15 } }),
    }).then((r) => r.json());
    assert.equal(bgMain.allow, true);
    assert.equal(bgMain.foreground, false);
    assert.equal(srv.coop.getState().mainDisplayActionActive, false);

    // Foreground click on confirmed Virtual Display Calculator (10/11) -> does NOT arm!
    const fgVirtual = await fetch(`${srv.origin}/api/agent/preflight`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ tool: 'click', pid: 10, windowId: 11, args: { delivery_mode: 'foreground' } }),
    }).then((r) => r.json());
    assert.equal(fgVirtual.allow, true);
    assert.equal(fgVirtual.inVirtualDisplay, true);
    assert.equal(srv.coop.getState().mainDisplayActionActive, false);

    // Foreground click on confirmed main-display Notes (20/21) -> ARMS cleanly!
    const fgMain = await fetch(`${srv.origin}/api/agent/preflight`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ tool: 'click', pid: 20, windowId: 21, args: { delivery_mode: 'foreground' } }),
    }).then((r) => r.json());
    assert.equal(fgMain.allow, true);
    assert.equal(fgMain.foreground, true);
    assert.equal(fgMain.inVirtualDisplay, false);
    assert.equal(srv.coop.getState().mainDisplayActionActive, true);
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v0.6.2/v0.6.3/v0.84.1 Swift contract & zero-warning compile: opt-in default OFF, CUA_AGNT userData + HID PID filter, deltaX/deltaY 80pt/300ms window, no localMouseMonitor & PiP bounds exclusion', { skip: process.platform !== 'darwin' }, () => {
  const swiftSrc = readAllSwiftSource();
  assert.ok(swiftSrc.includes('private var humanOverrideOnMouseMove: Bool = false'));
  assert.ok(swiftSrc.includes('static let humanOverrideThresholdPt: CGFloat = 80.0'));
  assert.ok(swiftSrc.includes('static let humanOverrideWindowSec: TimeInterval = 0.300'));
  assert.ok(swiftSrc.includes('static let syntheticCursorSuppressionSec: TimeInterval = 0.500'));
  assert.ok(swiftSrc.includes('static let cuaDriverEventUserData: Int64 = 0x4355_415F_4147_4E54'));
  assert.ok(swiftSrc.includes('hypot(event.deltaX, event.deltaY)'));
  assert.ok(!swiftSrc.includes('localMouseMonitor'));
  assert.ok(swiftSrc.includes('cg.getIntegerValueField(.eventSourceUserData) == cuaDriverEventUserData'));
  assert.ok(swiftSrc.includes('cg.getIntegerValueField(.eventSourceUnixProcessID) != 0'));
  assert.ok(swiftSrc.includes('if Self.isCuaDriverTaggedEvent(event) { return }'));
  assert.ok(swiftSrc.includes('if Self.isSyntheticCursorEvent(event) {'));
  assert.ok(swiftSrc.includes('panel.frame.insetBy(dx: -8, dy: -8).contains(loc)'));

  const outBin = ensureCompiledPipHelper();
  assert.ok(typeof outBin === 'string' && outBin.length > 0);
});

test('v0.6.3: humanOverrideOnMouseMove defaults OFF, idle double-Esc never pre-locks paused, pause surfaces PiP, and mouse-override timeout auto-releases zombie lock', async () => {
  const dir = makeTempDir();
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  assert.equal(settingsStore.get().humanOverrideOnMouseMove, false, 'humanOverrideOnMouseMove must default to false');

  let activeAgent = false;
  const attentionEvents = [];
  const keepAlive = setTimeout(() => {}, 5_000);
  const coop = createCoopCoordinator({
    settingsStore,
    pauseWaitTimeoutMs: 60,
    hasActiveAgentRun: () => activeAgent,
    onCoopAttention: (ev) => attentionEvents.push(ev),
  });

  try {
    // 1. Even on a confirmed main-display foreground call, humanMouseOverride is ignored when setting is default OFF
    await coop.preflight({
      tool: 'click',
      args: { x: 10, y: 10, delivery_mode: 'foreground' },
      inVirtualDisplay: false,
      targetDisplayKnown: true,
    });
    coop.handleHelperCoopEvent({ event: 'humanMouseOverride', distance: 150, ts: Date.now() });
    assert.equal(coop.getState().paused, false, 'default-OFF humanOverrideOnMouseMove must never pause on mouse move');

    // 2. Idle double-Esc clears annotations WITHOUT pre-locking paused=true
    // Reset mainDisplayActionActive explicitly via pause/resume cycle, then test idle double-Esc
    coop.pause({ reason: 'manual' });
    coop.resume();
    assert.equal(coop.getState().mainDisplayActionActive, false);
    attentionEvents.length = 0;
    coop.setAnnotations({ annotations: [{ type: 'dot', x: 50, y: 50 }], durationMs: 5000, mode: 'overlay' });
    coop.handleHelperCoopEvent({ event: 'doubleEscPause', ts: Date.now() });
    assert.equal(coop.getState().activeAnnotations, null);
    assert.equal(coop.getState().paused, false, 'Idle double-Esc must NOT set paused=true');
    assert.equal(attentionEvents.length, 0);

    // 3. Active-run double-Esc pauses AND surfaces PiP attention with kind="paused"
    activeAgent = true;
    coop.handleHelperCoopEvent({ event: 'doubleEscPause', ts: Date.now() });
    assert.equal(coop.getState().paused, true);
    assert.equal(coop.getState().reason, 'double_esc');
    assert.ok(attentionEvents.some((e) => e.kind === 'paused' && e.reason === 'double_esc'), 'pause must surface PiP');

    // Timeout error names exact pause reason
    const escTimeout = await coop.preflight({ tool: 'click', args: { x: 5, y: 5 } });
    assert.equal(escTimeout.allow, false);
    assert.equal(escTimeout.code, 'PAUSED_BY_USER');
    assert.match(escTimeout.error, /paused \(double_esc\)/);
    // Explicit double_esc remains paused until user resumes
    assert.equal(coop.getState().paused, true);
    coop.resume();

    // 4. Opt-in human_mouse_override auto-releases after timeout so next turn is NEVER zombie-locked
    settingsStore.update({ humanOverrideOnMouseMove: true });
    await coop.preflight({
      tool: 'click',
      args: { x: 10, y: 10, delivery_mode: 'foreground' },
      inVirtualDisplay: false,
      targetDisplayKnown: true,
    });
    coop.handleHelperCoopEvent({ event: 'humanMouseOverride', distance: 120, ts: Date.now() });
    assert.equal(coop.getState().paused, true);
    assert.equal(coop.getState().reason, 'human_mouse_override');

    const mouseTimeout = await coop.preflight({ tool: 'click', args: { x: 8, y: 8 } });
    assert.equal(mouseTimeout.allow, false);
    assert.match(mouseTimeout.error, /paused \(human_mouse_override\)/);
    assert.equal(coop.getState().paused, false, 'automatic human_mouse_override must auto-release on timeout to prevent zombie locks');

    // Subsequent turn succeeds cleanly without getting stuck!
    const nextTurn = await coop.preflight({ tool: 'click', args: { x: 9, y: 9 } });
    assert.equal(nextTurn.allow, true);
  } finally {
    clearTimeout(keepAlive);
    coop.destroy();
    rmSync(dir, { recursive: true, force: true });
  }
});

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SWIFT_PATH = join(REPO_ROOT, 'src/pip/macos-pip.swift');
const SWIFT_SRC = readFileSync(SWIFT_PATH, 'utf8');
const IS_MACOS = process.platform === 'darwin';

function makeTempDir() {
  return mkdtempSync(join(tmpdir(), 'agy-cu-v050-swift-'));
}

// ============================================================================
// 1. Source-level contract checks (cross-platform)
// ============================================================================

test('v0.5.0 Swift contract: FloatingPipPanel defaults allowKeyInput=false, gates canBecomeKey, never steals activation, forwards Cmd/Ctrl via performKeyEquivalent', () => {
  // FloatingPipPanel opt-in key focus without activating NSApp
  const panelClassStart = SWIFT_SRC.indexOf('final class FloatingPipPanel: NSPanel {');
  assert.ok(panelClassStart > 0, 'FloatingPipPanel class must exist');
  const panelClassEnd = SWIFT_SRC.indexOf('\nfinal class PipHoverContainerView', panelClassStart);
  assert.ok(panelClassEnd > panelClassStart);
  const panelBlock = SWIFT_SRC.slice(panelClassStart, panelClassEnd);

  assert.ok(panelBlock.includes('var allowKeyInput: Bool = false'), 'allowKeyInput must default to false');
  assert.ok(panelBlock.includes('override var canBecomeKey: Bool { allowKeyInput }'), 'canBecomeKey must be gated on allowKeyInput');
  assert.ok(panelBlock.includes('override var canBecomeMain: Bool { false }'), 'canBecomeMain must always stay false');
  assert.ok(panelBlock.includes('override func performKeyEquivalent(with event: NSEvent) -> Bool'), 'must override performKeyEquivalent');
  assert.ok(panelBlock.includes('guard allowKeyInput, event.type == .keyDown else'), 'must gate performKeyEquivalent on allowKeyInput and .keyDown');
  assert.ok(panelBlock.includes('mods.contains(.command) || mods.contains(.control)'), 'must only intercept Cmd/Ctrl chords');

  // Never activate NSApp; keep .nonactivatingPanel + .accessory
  assert.ok(!SWIFT_SRC.includes('NSApp.activate'), 'must NEVER call NSApp.activate');
  assert.ok(!SWIFT_SRC.includes('NSApplication.shared.activate'), 'must NEVER call NSApplication.shared.activate');
  assert.ok(SWIFT_SRC.includes('styleMask: [.borderless, .nonactivatingPanel, .resizable]'));
  assert.ok(SWIFT_SRC.includes('NSApp.setActivationPolicy(.accessory)'));

  // Structured JSON payload encoded via encodeJsonLiteral -> window.__agyPipKeyEquivalent?.(...)
  assert.ok(SWIFT_SRC.includes('"key": resolvedKey'));
  assert.ok(SWIFT_SRC.includes('"code": resolvedCode'));
  assert.ok(SWIFT_SRC.includes('"keyCode": Int(keyCode)'));
  assert.ok(SWIFT_SRC.includes('"shift": hasShift'));
  assert.ok(SWIFT_SRC.includes('"ctrl": hasCtrl'));
  assert.ok(SWIFT_SRC.includes('"alt": hasAlt'));
  assert.ok(SWIFT_SRC.includes('"meta": hasMeta'));
  assert.ok(SWIFT_SRC.includes('let json = encodeJsonLiteral(payload)'));
  assert.ok(SWIFT_SRC.includes('notifyJs("window.__agyPipKeyEquivalent?.(\\(json))")'));
});

test('v0.5.0 Swift contract: setKeyInput fails closed unless visible & expanded, and resets unconditionally on hide/collapse/close', () => {
  // Both pipHost action and stdin command wired with strict boolean parsing
  const pipHostIdx = SWIFT_SRC.indexOf('func userContentController(');
  const pipHostSetKeyIdx = SWIFT_SRC.indexOf('case "setKeyInput":', pipHostIdx);
  assert.ok(pipHostSetKeyIdx > pipHostIdx, 'pipHost must handle action "setKeyInput"');

  const cmdIdx = SWIFT_SRC.indexOf('private func handleCommand(');
  const cmdSetKeyIdx = SWIFT_SRC.indexOf('case "setKeyInput":', cmdIdx);
  assert.ok(cmdSetKeyIdx > cmdIdx && cmdSetKeyIdx < pipHostIdx, 'stdin handleCommand must handle cmd "setKeyInput"');

  // Fail-closed guard & explicit makeKey / makeFirstResponder(webView) / resignKey
  assert.ok(SWIFT_SRC.includes('guard logicallyVisible, panel.isVisible, expanded else'));
  assert.ok(SWIFT_SRC.includes('panel.allowKeyInput = true'));
  assert.ok(SWIFT_SRC.includes('panel.makeKey()'));
  assert.ok(SWIFT_SRC.includes('panel.makeFirstResponder(webView)'));
  assert.ok(SWIFT_SRC.includes('panel.allowKeyInput = false'));
  assert.ok(SWIFT_SRC.includes('panel.resignKey()'));

  // Unconditional disableKeyInput on collapse, hide, snapToCorner, resetLayout, windowWillClose, host deactivation
  assert.ok(SWIFT_SRC.includes('func windowWillClose(_ notification: Notification)'));
  assert.ok(SWIFT_SRC.includes('panel.delegate = self'));

  const setExpandedIdx = SWIFT_SRC.indexOf('private func setExpanded(_ want: Bool)');
  const setExpandedBody = SWIFT_SRC.slice(setExpandedIdx, setExpandedIdx + 300);
  assert.ok(setExpandedBody.includes('if !want {\n            disableKeyInput()\n        }'), 'setExpanded(false) must unconditionally disable key input');

  const hideIdx = SWIFT_SRC.indexOf('private func hidePanel(userInitiated: Bool)');
  const hideBody = SWIFT_SRC.slice(hideIdx, hideIdx + 200);
  assert.ok(hideBody.includes('disableKeyInput()'), 'hidePanel must unconditionally disable key input');

  const snapIdx = SWIFT_SRC.indexOf('private func snapToCorner(_ rawCorner: String)');
  const snapBody = SWIFT_SRC.slice(snapIdx, snapIdx + 500);
  assert.ok(snapBody.includes('disableKeyInput()'), 'snapToCorner collapsing expanded panel must disable key input');

  const resetIdx = SWIFT_SRC.indexOf('private func resetLayout()');
  const resetBody = SWIFT_SRC.slice(resetIdx, resetIdx + 500);
  assert.ok(resetBody.includes('disableKeyInput()'), 'resetLayout collapsing expanded panel must disable key input');
});

test('v0.5.0 Swift contract: AnnotationOverlayPanel and GlobalCoopMonitor invariants remain untouched', () => {
  const overlayStart = SWIFT_SRC.indexOf('private final class AnnotationOverlayPanel: NSPanel {');
  assert.ok(overlayStart > 0);
  const overlayBlock = SWIFT_SRC.slice(overlayStart, overlayStart + 180);
  assert.ok(overlayBlock.includes('override var canBecomeKey: Bool { false }'));
  assert.ok(overlayBlock.includes('override var canBecomeMain: Bool { false }'));
  assert.ok(!overlayBlock.includes('allowKeyInput'), 'AnnotationOverlayPanel must NEVER opt into key input');
  assert.ok(SWIFT_SRC.includes('panel.ignoresMouseEvents = true'));

  // GlobalCoopMonitor invariants from v0.4.0 preserved
  assert.ok(SWIFT_SRC.includes('AXIsProcessTrusted()'));
  assert.ok(!SWIFT_SRC.includes('CGPreflightListenEventAccess()'));
  assert.ok(!SWIFT_SRC.includes('addLocalMonitorForEvents(matching: .keyDown)'));
  assert.ok(!SWIFT_SRC.includes('.cgPath'));
});

// ============================================================================
// 2. Live compiled binary E2E tests (macOS only)
// ============================================================================

if (IS_MACOS) {
  let buildDir = '';
  let binaryPath = '';

  before(() => {
    buildDir = makeTempDir();
    binaryPath = join(buildDir, 'agy-pip-v050-test');
    execFileSync(
      'swiftc',
      [
        '-Onone',
        '-warnings-as-errors',
        '-framework', 'Cocoa',
        '-framework', 'WebKit',
        '-framework', 'ScreenCaptureKit',
        '-framework', 'CoreMedia',
        '-framework', 'CoreVideo',
        '-framework', 'VideoToolbox',
        '-framework', 'AVFoundation',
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
    let stderrText = '';

    child.stderr.on('data', (chunk) => {
      stderrText += chunk.toString('utf8');
    });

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
          rejectWait(new Error(`Timed out after ${timeoutMs}ms waiting for event. Received: ${JSON.stringify(events)}`));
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

    return { child, events, getStderr: () => stderrText, waitForEvent, send, quitAndWait, forceKill };
  }

  test('v0.5.0 Swift E2E: setKeyInput fails closed when hidden or compact, enables when visible+expanded, and resets unconditionally on collapse & hide', async () => {
    const helper = spawnPipHelper();
    try {
      await helper.waitForEvent((e) => e.event === 'ready', 5000);
      await helper.waitForEvent((e) => e.event === 'globalMonitorStatus', 5000);

      // 1. Hidden state -> setKeyInput(true) must fail closed to false
      let mark = helper.events.length;
      helper.send({ cmd: 'setKeyInput', enabled: true });
      const evHidden = await helper.waitForEvent((e) => e.event === 'keyInput', 3000, mark);
      assert.deepEqual(evHidden, { event: 'keyInput', enabled: false });

      // 2. Non-boolean enabled payloads -> fail closed to false without crash
      for (const badVal of ['true', 1, null, {}]) {
        mark = helper.events.length;
        helper.send({ cmd: 'setKeyInput', enabled: badVal });
        const evBad = await helper.waitForEvent((e) => e.event === 'keyInput', 3000, mark);
        assert.deepEqual(evBad, { event: 'keyInput', enabled: false });
      }

      // 3. Show PiP in compact mode -> setKeyInput(true) must still fail closed to false
      mark = helper.events.length;
      helper.send({
        cmd: 'show',
        onlyWhenHostActive: false,
        pinned: true,
        width: 276,
        height: 184,
      });
      await helper.waitForEvent((e) => e.event === 'shown', 3000, mark);

      mark = helper.events.length;
      helper.send({ cmd: 'setKeyInput', enabled: true });
      const evCompact = await helper.waitForEvent((e) => e.event === 'keyInput', 3000, mark);
      assert.deepEqual(evCompact, { event: 'keyInput', enabled: false });

      // 4. Expand PiP -> setKeyInput(true) succeeds, setKeyInput(false) disables cleanly
      mark = helper.events.length;
      helper.send({ cmd: 'expand', expanded: true });
      const evExp = await helper.waitForEvent((e) => e.event === 'expanded' && e.expanded === true, 3000, mark);
      assert.equal(evExp.expanded, true);

      mark = helper.events.length;
      helper.send({ cmd: 'setKeyInput', enabled: true });
      const evOn = await helper.waitForEvent((e) => e.event === 'keyInput', 3000, mark);
      assert.deepEqual(evOn, { event: 'keyInput', enabled: true });

      mark = helper.events.length;
      helper.send({ cmd: 'setKeyInput', enabled: false });
      const evOff = await helper.waitForEvent((e) => e.event === 'keyInput', 3000, mark);
      assert.deepEqual(evOff, { event: 'keyInput', enabled: false });

      // 5. Re-enable keyInput while expanded -> collapse must unconditionally reset keyInput to false
      mark = helper.events.length;
      helper.send({ cmd: 'setKeyInput', enabled: true });
      await helper.waitForEvent((e) => e.event === 'keyInput' && e.enabled === true, 3000, mark);

      mark = helper.events.length;
      helper.send({ cmd: 'expand', expanded: false });
      const evResetCollapse = await helper.waitForEvent((e) => e.event === 'keyInput' && e.enabled === false, 3000, mark);
      assert.deepEqual(evResetCollapse, { event: 'keyInput', enabled: false });
      await helper.waitForEvent((e) => e.event === 'expanded' && e.expanded === false, 3000, mark);

      // 6. Re-expand + enable keyInput -> hide/dismiss must unconditionally reset keyInput to false
      mark = helper.events.length;
      helper.send({ cmd: 'expand', expanded: true });
      await helper.waitForEvent((e) => e.event === 'expanded' && e.expanded === true, 3000, mark);

      mark = helper.events.length;
      helper.send({ cmd: 'setKeyInput', enabled: true });
      await helper.waitForEvent((e) => e.event === 'keyInput' && e.enabled === true, 3000, mark);

      mark = helper.events.length;
      helper.send({ cmd: 'hide', userDismissed: true });
      const evResetHide = await helper.waitForEvent((e) => e.event === 'keyInput' && e.enabled === false, 3000, mark);
      assert.deepEqual(evResetHide, { event: 'keyInput', enabled: false });
      await helper.waitForEvent((e) => e.event === 'closed', 3000, mark);

      const exitRes = await helper.quitAndWait();
      assert.equal(exitRes.code, 0);
    } finally {
      helper.forceKill();
    }
  });
}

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
  return mkdtempSync(join(tmpdir(), 'agy-cu-v040-swift-'));
}

// ============================================================================
// 1. Source-level contract checks (cross-platform)
// ============================================================================

test('v0.4.0 Swift contract: AnnotationOverlayController click-through panel, limits, 4 types, and CG->Cocoa multi-display mapping', () => {
  // Dedicated non-activating, click-through overlay panel across all Spaces
  assert.ok(SWIFT_SRC.includes('final class AnnotationOverlayPanel: NSPanel'));
  assert.ok(SWIFT_SRC.includes('final class AnnotationOverlayController'));
  assert.ok(SWIFT_SRC.includes('panel.ignoresMouseEvents = true'));
  assert.ok(SWIFT_SRC.includes('.canJoinAllSpaces'));
  assert.ok(SWIFT_SRC.includes('.fullScreenAuxiliary'));

  // Hard bounds: <= 12 annotations, durationMs clamped 1000..60000 default 8000
  assert.ok(SWIFT_SRC.includes('static let maxAnnotations = 12'));
  assert.ok(SWIFT_SRC.includes('static let defaultDurationMs = 8000'));
  assert.ok(SWIFT_SRC.includes('static let minDurationMs = 1000'));
  assert.ok(SWIFT_SRC.includes('static let maxDurationMs = 60000'));

  // All 4 annotation kinds + pulsing Core Animation layer (no macOS 14-only NSBezierPath.cgPath)
  assert.ok(SWIFT_SRC.includes('case box'));
  assert.ok(SWIFT_SRC.includes('case arrow'));
  assert.ok(SWIFT_SRC.includes('case dot'));
  assert.ok(SWIFT_SRC.includes('case label'));
  assert.ok(SWIFT_SRC.includes('CGPath(ellipseIn:'));
  assert.ok(!SWIFT_SRC.includes('.cgPath'), 'must not use macOS 14-only NSBezierPath.cgPath');

  // CGDisplay global top-left -> Cocoa bottom-left coordinate conversion & displayId matching
  assert.ok(SWIFT_SRC.includes('CGMainDisplayID()'));
  assert.ok(SWIFT_SRC.includes('NSDeviceDescriptionKey("NSScreenNumber")'));
  assert.ok(SWIFT_SRC.includes('primaryHeight - pt.y'));
  assert.ok(SWIFT_SRC.includes('primaryHeight - (rect.origin.y + rect.height)'));

  // NDJSON commands & cleared reasons
  assert.ok(SWIFT_SRC.includes('case "annotate":'));
  assert.ok(SWIFT_SRC.includes('case "clearAnnotations":'));
  assert.ok(SWIFT_SRC.includes('"event": "annotationsCleared"'));
  assert.ok(SWIFT_SRC.includes('self.onCleared?("timeout")'));
  assert.ok(SWIFT_SRC.includes('clear(reason: "esc")'));
  assert.ok(SWIFT_SRC.includes('clear(reason: "cmd")'));
});

test('v0.4.0 Swift contract: GlobalCoopMonitor double-Esc <=400ms, opt-in delta HID mouse override >=80pt/300ms with PID filter & PiP exclusion, graceful degradation', () => {
  assert.ok(SWIFT_SRC.includes('final class GlobalCoopMonitor'));
  assert.ok(SWIFT_SRC.includes('static let escKeyCode: UInt16 = 53'));
  assert.ok(SWIFT_SRC.includes('static let doubleEscWindowSec: TimeInterval = 0.400'));
  assert.ok(SWIFT_SRC.includes('static let syntheticCursorSuppressionSec: TimeInterval = 0.500'));
  assert.ok(SWIFT_SRC.includes('static let humanOverrideThresholdPt: CGFloat = 80.0'));
  assert.ok(SWIFT_SRC.includes('static let humanOverrideWindowSec: TimeInterval = 0.300'));
  assert.ok(SWIFT_SRC.includes('private var humanOverrideOnMouseMove: Bool = false'));
  assert.ok(SWIFT_SRC.includes('hypot(event.deltaX, event.deltaY)'));

  // Guard key repeats and modifier combos on Esc
  assert.ok(SWIFT_SRC.includes('guard !event.isARepeat else { return }'));

  // Permission preflight (Accessibility only — Input Monitoring alone does not deliver AppKit global keyDown) + nil-safe global monitor
  assert.ok(SWIFT_SRC.includes('AXIsProcessTrusted()'));
  assert.ok(!SWIFT_SRC.includes('CGPreflightListenEventAccess()'),
    'must use AXIsProcessTrusted() alone so globalMonitorStatus does not falsely report available with Input Monitoring only');
  assert.ok(SWIFT_SRC.includes('NSEvent.addGlobalMonitorForEvents(matching: .keyDown)'));
  assert.ok(!SWIFT_SRC.includes('addLocalMonitorForEvents(matching: .keyDown)'),
    'must not count local PiP Esc presses (menu/takeover dismissal) toward global doubleEscPause');
  assert.ok(!SWIFT_SRC.includes('localMouseMonitor'),
    'must not install localMouseMonitor (hovering PiP must never trigger humanMouseOverride)');
  assert.ok(SWIFT_SRC.includes('eventSourceUnixProcessID'),
    'must filter software-synthesized CGEventPost mouse events by non-zero Unix PID');
  assert.ok(SWIFT_SRC.includes('shouldIgnoreMouseLocation'),
    'must exclude mouse movement over Floating PiP frame');
  assert.ok(SWIFT_SRC.includes('"event": "globalMonitorStatus"'));
  assert.ok(SWIFT_SRC.includes('"available": available'));

  // Strict scope isolation: mouse override ONLY when humanOverrideOnMouseMove && mainDisplayActionActive, disarms immediately
  assert.ok(SWIFT_SRC.includes('guard humanOverrideOnMouseMove && mainDisplayActionActive else { return }'));
  assert.ok(SWIFT_SRC.includes('mainDisplayActionActive = false'));
  assert.ok(SWIFT_SRC.includes('removeMouseMonitors()'));

  // Synthetic cursor suppression must fire BEFORE panel.isVisible / virtualCursorEnabled early guard
  const cursorCaseIdx = SWIFT_SRC.indexOf('case "cursor":');
  const noteCursorIdx = SWIFT_SRC.indexOf('coopMonitor?.noteSyntheticCursorActivity()', cursorCaseIdx);
  const cursorGuardIdx = SWIFT_SRC.indexOf('guard virtualCursorEnabled, !nativeCursorComposited, panel.isVisible else { return }', cursorCaseIdx);
  assert.ok(cursorCaseIdx > 0 && noteCursorIdx > cursorCaseIdx && cursorGuardIdx > noteCursorIdx,
    'noteSyntheticCursorActivity() must run before cursor visibility guard');

  // NDJSON command & emitted events
  assert.ok(SWIFT_SRC.includes('case "coopConfig":'));
  assert.ok(SWIFT_SRC.includes('"event": "doubleEscPause"'));
  assert.ok(SWIFT_SRC.includes('"event": "humanMouseOverride"'));
  assert.ok(SWIFT_SRC.includes('"distance": distance'));
});

test('v0.4.0 Swift contract: preserves existing PiP, ScreenCaptureKit, recording, NSMenu, programmaticMoveDepth & SIGPIPE invariants', () => {
  assert.ok(SWIFT_SRC.includes('cfg.ignoreShadowsSingleWindow = true'));
  assert.ok(SWIFT_SRC.includes('cfg.ignoreShadowsDisplay = true'));
  assert.ok(SWIFT_SRC.includes('private var programmaticMoveDepth: Int = 0'));
  assert.ok(SWIFT_SRC.includes('signal(SIGPIPE, SIG_IGN)'));
  assert.ok(SWIFT_SRC.includes('try? FileHandle.standardOutput.write(contentsOf: Data(line.utf8))'));
  assert.ok(SWIFT_SRC.includes('final class PipMenuBridge'));
  assert.ok(SWIFT_SRC.includes('private func encodeJsonLiteral'));
  assert.ok(SWIFT_SRC.includes('NSApp.setActivationPolicy(.accessory)'));

  // Cleanup wired on all exit paths
  const cleanupMatches = SWIFT_SRC.match(/cleanupCoopAndAnnotations\(\)/g) || [];
  assert.ok(cleanupMatches.length >= 4, `expected cleanupCoopAndAnnotations() in all exit paths, found ${cleanupMatches.length}`);
});

// ============================================================================
// 2. Real compiled binary NDJSON E2E tests (macOS only)
// ============================================================================

if (IS_MACOS) {
  let buildDir = '';
  let binaryPath = '';

  before(() => {
    buildDir = makeTempDir();
    binaryPath = join(buildDir, 'agy-pip-v040-test');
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
        '-framework', 'IOSurface',
        '-framework', 'AVFoundation',
        '-framework', 'CoreImage',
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

    function sendRaw(line) {
      child.stdin.write(`${line}\n`);
    }

    async function quitAndWait() {
      if (child.exitCode === null && !child.killed) {
        send({ cmd: 'quit' });
      }
      const res = await Promise.race([
        exitPromise,
        new Promise((_, reject) => setTimeout(() => reject(new Error('Helper did not exit on quit')), 4000)),
      ]);
      return res;
    }

    function forceKill() {
      if (child.exitCode === null && !child.killed) {
        child.kill('SIGKILL');
      }
    }

    return {
      child,
      events,
      getStderr: () => stderrText,
      waitForEvent,
      send,
      sendRaw,
      quitAndWait,
      forceKill,
    };
  }

  test('v0.4.0 Swift E2E: emits ready + globalMonitorStatus on startup, handles annotate/clearAnnotations and idempotent clear', async () => {
    const helper = spawnPipHelper();
    try {
      const readyEv = await helper.waitForEvent((e) => e.event === 'ready', 5000);
      assert.equal(typeof readyEv.nativeScreenCaptureAccess, 'boolean');

      const statusEv = await helper.waitForEvent((e) => e.event === 'globalMonitorStatus', 5000);
      assert.equal(typeof statusEv.available, 'boolean');
      assert.equal(helper.events[0].event, 'ready', 'ready must remain the first emitted event');

      // Show all 4 annotation types
      const markIdx = helper.events.length;
      helper.send({
        cmd: 'annotate',
        durationMs: 15000,
        annotations: [
          { type: 'box', x: 100, y: 120, width: 200, height: 80, label: 'Target area', color: '#3B82F6', step: 1 },
          { type: 'arrow', x: 80, y: 80, toX: 160, toY: 140, label: 'Move here', color: 'cyan', step: 2 },
          { type: 'dot', x: 240, y: 200, label: 'Click dot', color: 'amber', step: 3 },
          { type: 'label', x: 320, y: 260, label: 'Step complete', color: 'green', step: 4 },
        ],
      });

      await new Promise((r) => setTimeout(r, 120));
      helper.send({ cmd: 'clearAnnotations' });
      const cleared = await helper.waitForEvent((e) => e.event === 'annotationsCleared', 3000, markIdx);
      assert.deepEqual(cleared, { event: 'annotationsCleared', reason: 'cmd' });

      // Second clearAnnotations while already hidden must NOT emit duplicate annotationsCleared
      const afterClearCount = helper.events.filter((e) => e.event === 'annotationsCleared').length;
      helper.send({ cmd: 'clearAnnotations' });
      await new Promise((r) => setTimeout(r, 120));
      assert.equal(
        helper.events.filter((e) => e.event === 'annotationsCleared').length,
        afterClearCount,
        'clearAnnotations on hidden overlay must not emit duplicate event',
      );

      const exitRes = await helper.quitAndWait();
      assert.equal(exitRes.code, 0);
    } finally {
      helper.forceKill();
    }
  });

  test('v0.4.0 Swift E2E: clamps durationMs < 1000 up to 1000ms and auto-fades out with annotationsCleared(timeout)', async () => {
    const helper = spawnPipHelper();
    try {
      await helper.waitForEvent((e) => e.event === 'globalMonitorStatus', 5000);
      const startMs = Date.now();
      const markIdx = helper.events.length;
      helper.send({
        cmd: 'annotate',
        durationMs: 150, // Below minimum -> must clamp to 1000ms
        annotations: [
          { type: 'dot', x: 160, y: 160, label: 'Clamped timeout test', color: '#10B981', step: 1 },
        ],
      });

      const cleared = await helper.waitForEvent((e) => e.event === 'annotationsCleared', 4000, markIdx);
      const elapsedMs = Date.now() - startMs;
      assert.deepEqual(cleared, { event: 'annotationsCleared', reason: 'timeout' });
      assert.ok(elapsedMs >= 900, `expected clamped >=1000ms timeout, cleared too early at ${elapsedMs}ms`);

      const exitRes = await helper.quitAndWait();
      assert.equal(exitRes.code, 0);
    } finally {
      helper.forceKill();
    }
  });

  test('v0.4.0 Swift E2E: replacing annotations cancels prior timeout via generation guard, and malformed/oversized payloads never crash', async () => {
    const helper = spawnPipHelper();
    try {
      await helper.waitForEvent((e) => e.event === 'globalMonitorStatus', 5000);
      const markIdx = helper.events.length;

      // 1st annotation with 1000ms timeout
      helper.send({
        cmd: 'annotate',
        durationMs: 1000,
        annotations: [{ type: 'label', x: 120, y: 120, label: 'First' }],
      });

      // After 450ms, replace with longer-lived annotation (5000ms)
      await new Promise((r) => setTimeout(r, 450));
      helper.send({
        cmd: 'annotate',
        durationMs: 5000,
        annotations: [{ type: 'label', x: 140, y: 140, label: 'Second replaces first' }],
      });

      // Wait until t=1450ms (past 1st annotation's 1000ms + 250ms fade) -> must NOT have timed out
      await new Promise((r) => setTimeout(r, 1000));
      assert.equal(
        helper.events.slice(markIdx).filter((e) => e.event === 'annotationsCleared').length,
        0,
        'stale timeout from replaced annotation must not fire',
      );

      // Stress: malformed JSON, >12 items, invalid types, boolean-as-number, coopConfig toggles, cursor commands
      helper.sendRaw('{not valid json');
      helper.send({
        cmd: 'coopConfig',
        doubleEscPause: true,
        humanOverrideOnMouseMove: true,
        mainDisplayActionActive: false,
      });
      helper.send({
        cmd: 'coopConfig',
        mainDisplayActionActive: true,
      });
      helper.send({
        cmd: 'cursor',
        nx: 0.5,
        ny: 0.5,
        action: 'move',
      });
      helper.send({
        cmd: 'coopConfig',
        mainDisplayActionActive: false,
        doubleEscPause: false,
      });

      const oversized = [];
      for (let i = 0; i < 20; i += 1) {
        oversized.push({
          type: i % 4 === 0 ? 'box' : i % 4 === 1 ? 'dot' : i % 4 === 2 ? 'arrow' : 'label',
          x: 60 + i * 10,
          y: 80 + i * 10,
          width: 40,
          height: 30,
          toX: i === 2 ? undefined : 140 + i * 10, // one malformed arrow missing toX
          toY: 160 + i * 10,
          label: `Item ${i + 1}`,
          color: i % 2 === 0 ? '#F59E0B' : 'not-a-color',
          step: i + 1,
        });
      }
      helper.send({
        cmd: 'annotate',
        displayId: 99999999, // unknown displayId must safely fallback to point/main screen
        durationMs: true, // boolean-as-number must fall back to default 8000ms
        annotations: oversized,
      });

      await new Promise((r) => setTimeout(r, 100));

      // Sending empty annotations clears active overlay cleanly with reason: "cmd"
      const emptyIdx = helper.events.length;
      helper.send({ cmd: 'annotate', annotations: [] });
      const cleared = await helper.waitForEvent((e) => e.event === 'annotationsCleared', 3000, emptyIdx);
      assert.deepEqual(cleared, { event: 'annotationsCleared', reason: 'cmd' });

      const exitRes = await helper.quitAndWait();
      assert.equal(exitRes.code, 0);
    } finally {
      helper.forceKill();
    }
  });
}

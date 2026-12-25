// macOS native Swift PiP helper child-process lifecycle, NDJSON IPC, panel state, frame grabs, coop monitors & overlays (`src/pip/helper-process.mjs`).

import { spawn } from 'node:child_process';
import { NdjsonLineFramer } from '../shared/ndjson.mjs';
import { terminateChildProcess } from '../shared/process.mjs';

export const DEFAULT_DESTROY_GRACE_MS = 3_000;
const MAX_PENDING_FRAME_GRABS = 4;
const SNAPSHOT_COMPARE_KEYS = Object.freeze([
  'runKey',
  'pid',
  'windowId',
  'url',
  'fps',
  'autoFps',
  'onlyWhenHostActive',
  'virtualCursor',
  'corner',
  'sizePreset',
  'width',
  'height',
  'sourceWidth',
  'sourceHeight',
]);

export function createHelperProcessController({
  platform = process.platform,
  settingsStore,
  binaryController,
  spawnFn = spawn,
  destroyGraceMs = DEFAULT_DESTROY_GRACE_MS,
  onCoopEvent = null,
  isDestroyed = () => false,
  hasActiveAgentRun = () => false,
  getActiveGrabWindowId = () => 0,
  getStatus = () => ({}),
  emitLiveEvent = () => {},
  onUserClosed = () => {},
  onRecordingEvent = () => {},
  onHelperDropped = () => {},
  onHideHelperOnly = () => {},
} = {}) {
  let proc = null;
  let visible = false;
  let expanded = false;
  let pinned = false;
  let lastShownSnapshot = null;
  let streamMode = 'cua-jpeg';
  let globalMonitorAvailable = null;

  const coopConfigState = {
    doubleEscPause: settingsStore?.get?.()?.doubleEscPause !== false,
    humanOverrideOnMouseMove: settingsStore?.get?.()?.humanOverrideOnMouseMove === true,
    mainDisplayActionActive: false,
  };

  const safeDestroyGraceMs =
    Number.isFinite(Number(destroyGraceMs)) && Number(destroyGraceMs) >= 0
      ? Number(destroyGraceMs)
      : DEFAULT_DESTROY_GRACE_MS;

  const pendingFrameGrabs = new Map(); // reqId -> { resolve, timer }
  let frameGrabSeq = 0;

  const hasProc = () => Boolean(proc);
  const isProcAlive = () => Boolean(proc && !proc.killed);
  const isProcRunning = () => Boolean(proc && !proc.killed && proc.exitCode === null);
  const isVisible = () => visible;
  const isExpanded = () => expanded;
  const isPinned = () => pinned;
  const getLastShownSnapshot = () => lastShownSnapshot;
  const getStreamMode = () => streamMode;
  const getGlobalMonitorAvailable = () => globalMonitorAvailable;

  function renameSnapshotRunKey(oldKey, newKey) {
    if (lastShownSnapshot && lastShownSnapshot.runKey === oldKey) {
      lastShownSnapshot.runKey = newKey;
    }
  }

  function matchesDisplayedCore(expected) {
    if (!visible || platform !== 'darwin' || !isProcRunning() || !lastShownSnapshot) return false;
    if (lastShownSnapshot.pinned !== pinned) return false;
    return SNAPSHOT_COMPARE_KEYS.every((key) => lastShownSnapshot[key] === expected[key]);
  }

  function failAllFrameGrabs() {
    for (const [, waiter] of pendingFrameGrabs) {
      clearTimeout(waiter.timer);
      try {
        waiter.resolve(null);
      } catch {
        // Ignore settlement errors.
      }
    }
    pendingFrameGrabs.clear();
  }

  function sendHelper(obj) {
    if (!proc || !proc.stdin || proc.stdin.destroyed) return false;
    try {
      proc.stdin.write(`${JSON.stringify(obj)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  function sendCoopConfigCommand() {
    return sendHelper({
      cmd: 'coopConfig',
      doubleEscPause: coopConfigState.doubleEscPause,
      humanOverrideOnMouseMove: coopConfigState.humanOverrideOnMouseMove,
      mainDisplayActionActive: coopConfigState.mainDisplayActionActive,
    });
  }

  function handleFrameGrabbedEvent(ev) {
    const reqId = typeof ev.reqId === 'string' ? ev.reqId : '';
    const waiter = reqId ? pendingFrameGrabs.get(reqId) : null;
    if (!waiter) return;
    pendingFrameGrabs.delete(reqId);
    clearTimeout(waiter.timer);
    const rawB64 =
      typeof ev.data === 'string' && ev.data.length > 0
        ? ev.data
        : typeof ev.b64 === 'string' && ev.b64.length > 0
          ? ev.b64
          : '';
    if (ev.ok === true && rawB64) {
      try {
        const buf = Buffer.from(rawB64, 'base64');
        if (buf.length > 0) {
          waiter.resolve({
            buffer: buf,
            width: Number(ev.width) || 0,
            height: Number(ev.height) || 0,
            format: 'jpeg',
            mimeType: 'image/jpeg',
          });
        } else {
          waiter.resolve(null);
        }
      } catch {
        waiter.resolve(null);
      }
    } else {
      waiter.resolve(null);
    }
  }

  function handleHelperLine(line) {
    try {
      const ev = JSON.parse(line);
      if (ev.event === 'closed') {
        visible = false;
        expanded = false;
        lastShownSnapshot = null;
        onUserClosed();
        emitLiveEvent('pip', getStatus());
      } else if (ev.event === 'hidden') {
        visible = false;
        expanded = false;
        lastShownSnapshot = null;
        emitLiveEvent('pip', getStatus());
      } else if (ev.event === 'ready') {
        if (typeof ev.nativeScreenCaptureAccess === 'boolean') {
          binaryController.setNativeScreenCaptureAccess(ev.nativeScreenCaptureAccess);
        }
        sendCoopConfigCommand();
      } else if (ev.event === 'streamMode') {
        if (typeof ev.mode === 'string') streamMode = ev.mode;
        if (typeof ev.nativeScreenCaptureAccess === 'boolean') {
          binaryController.setNativeScreenCaptureAccess(ev.nativeScreenCaptureAccess);
        }
        emitLiveEvent('pip', getStatus());
      } else if (ev.event === 'shown') {
        visible = true;
        expanded = Boolean(ev.expanded);
        if (typeof ev.pinned === 'boolean') {
          pinned = ev.pinned;
          if (lastShownSnapshot) lastShownSnapshot.pinned = pinned;
        }
        if (typeof ev.nativeScreenCaptureAccess === 'boolean') {
          binaryController.setNativeScreenCaptureAccess(ev.nativeScreenCaptureAccess);
        }
        emitLiveEvent('pip', getStatus());
      } else if (ev.event === 'pinned') {
        if (typeof ev.pinned === 'boolean') {
          pinned = ev.pinned;
          if (lastShownSnapshot) lastShownSnapshot.pinned = pinned;
        }
        emitLiveEvent('pip', getStatus());
      } else if (ev.event === 'screenAccess') {
        if (typeof ev.nativeScreenCaptureAccess === 'boolean') {
          binaryController.setNativeScreenCaptureAccess(ev.nativeScreenCaptureAccess);
        }
        emitLiveEvent('pip', getStatus());
      } else if (ev.event === 'expanded') {
        expanded = Boolean(ev.expanded);
        emitLiveEvent('pip', getStatus());
      } else if (ev.event === 'recordingState') {
        onRecordingEvent(ev);
      } else if (ev.event === 'frameGrabbed') {
        handleFrameGrabbedEvent(ev);
      } else if (
        ev.event === 'doubleEscPause' ||
        ev.event === 'humanMouseOverride' ||
        ev.event === 'annotationsCleared' ||
        ev.event === 'globalMonitorStatus'
      ) {
        if (ev.event === 'globalMonitorStatus' && typeof ev.available === 'boolean') {
          const nextAvail = Boolean(ev.available);
          if (globalMonitorAvailable !== nextAvail) {
            globalMonitorAvailable = nextAvail;
            emitLiveEvent('pip', getStatus());
          }
        }
        if (typeof onCoopEvent === 'function') {
          try {
            onCoopEvent(ev);
          } catch {
            // Never disrupt helper stdout processing on coop callback error.
          }
        }
      }
    } catch {
      // Ignore malformed stdout lines.
    }
  }

  function resetOnDrop(reason) {
    proc = null;
    visible = false;
    expanded = false;
    globalMonitorAvailable = null;
    lastShownSnapshot = null;
    failAllFrameGrabs();
    onHelperDropped(reason);
    emitLiveEvent('pip', getStatus());
  }

  function ensureHelperProcess() {
    if (isDestroyed() || platform !== 'darwin') return false;
    if (isProcRunning()) return true;

    if (!binaryController.getHelperBin()) {
      const built = binaryController.ensureBinarySync();
      if (!built.available) return false;
    }

    const child = spawnFn(binaryController.getHelperBin(), [], {
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    proc = child;

    // Attach error guards immediately after spawn so async spawn errors and stdin EPIPE never go uncaught.
    child.on('error', (err) => {
      if (proc === child) {
        binaryController.setCompileError(err.message);
        resetOnDrop(`PiP helper error: ${err.message}`);
      }
    });
    child.stdin?.on('error', () => {
      // Handled via exit/error events; avoids uncaught EPIPE crashes when helper exits mid-write.
    });

    const childFramer = new NdjsonLineFramer({
      onLine(line) {
        if (proc !== child) return;
        handleHelperLine(line);
      },
    });

    child.stdout?.on('data', (chunk) => {
      if (proc !== child) return;
      childFramer.push(chunk);
    });
    child.once('exit', () => {
      if (proc === child) {
        resetOnDrop('PiP helper exited during recording');
      }
    });
    return true;
  }

  function showPanel(showPayload, { runKey, pid = null } = {}) {
    if (!sendHelper(showPayload)) return false;
    visible = true;
    lastShownSnapshot = {
      runKey,
      pid,
      windowId: showPayload.windowId,
      url: showPayload.url,
      fps: showPayload.fps,
      autoFps: showPayload.autoFps,
      onlyWhenHostActive: showPayload.onlyWhenHostActive,
      virtualCursor: showPayload.virtualCursor,
      pinned: showPayload.pinned,
      corner: showPayload.corner,
      sizePreset: showPayload.sizePreset,
      width: showPayload.width,
      height: showPayload.height,
      sourceWidth: showPayload.sourceWidth || 0,
      sourceHeight: showPayload.sourceHeight || 0,
      anchorRect: showPayload.anchorRect ? { ...showPayload.anchorRect } : null,
    };
    emitLiveEvent('pip', getStatus());
    return true;
  }

  function hidePanel({ userDismissed = false } = {}) {
    if (proc) {
      sendHelper({ cmd: 'hide', userDismissed: Boolean(userDismissed) });
    }
    visible = false;
    expanded = false;
    lastShownSnapshot = null;
  }

  function hideHelperOnly() {
    if (proc && visible) {
      sendHelper({ cmd: 'hide', userDismissed: false });
    }
    visible = false;
    expanded = false;
    lastShownSnapshot = null;
    onHideHelperOnly();
    emitLiveEvent('pip', getStatus());
  }

  function setExpanded(next) {
    expanded = Boolean(next);
    if (proc) {
      sendHelper({ cmd: 'expand', expanded });
    }
    emitLiveEvent('pip', getStatus());
    return { expanded };
  }

  function setPinned(next) {
    pinned = Boolean(next);
    if (lastShownSnapshot) lastShownSnapshot.pinned = pinned;
    if (proc) {
      sendHelper({ cmd: 'pin', pinned });
    }
    emitLiveEvent('pip', getStatus());
    return { pinned };
  }

  function syncHelperConfig(settings) {
    if (isDestroyed() || !isProcAlive()) return false;
    if (lastShownSnapshot) {
      lastShownSnapshot.onlyWhenHostActive = settings.pipOnlyWhenHostActive !== false;
      lastShownSnapshot.virtualCursor = settings.pipVirtualCursor !== false;
    }
    sendHelper({
      cmd: 'config',
      onlyWhenHostActive: settings.pipOnlyWhenHostActive !== false,
      virtualCursor: settings.pipVirtualCursor !== false,
      hostBundleId: 'com.google.antigravity',
    });
    syncCoopConfig({
      doubleEscPause: settings.doubleEscPause !== false,
      humanOverrideOnMouseMove: settings.humanOverrideOnMouseMove === true,
    });
    return true;
  }

  function grabNativeFrame({ windowId = null, maxDimension = 960, quality = 72, timeoutMs = 450 } = {}) {
    if (isDestroyed() || platform !== 'darwin' || !isProcRunning() || streamMode !== 'scstream') {
      return Promise.resolve(null);
    }
    const targetWid = Number(windowId);
    if (!Number.isInteger(targetWid) || targetWid <= 0) {
      return Promise.resolve(null);
    }
    const displayedWid = Number(getActiveGrabWindowId() || 0);
    if (!displayedWid || displayedWid !== targetWid) {
      return Promise.resolve(null);
    }
    if (pendingFrameGrabs.size >= MAX_PENDING_FRAME_GRABS) {
      return Promise.resolve(null);
    }
    const reqId = `fg_${++frameGrabSeq}`;
    const safeTimeout = Math.max(100, Math.min(2_000, Math.round(Number(timeoutMs) || 450)));
    return new Promise((resolvePromise) => {
      const timer = setTimeout(() => {
        pendingFrameGrabs.delete(reqId);
        resolvePromise(null);
      }, safeTimeout);
      timer.unref?.();
      pendingFrameGrabs.set(reqId, { resolve: resolvePromise, timer });
      const sent = sendHelper({
        cmd: 'grabFrame',
        reqId,
        windowId: targetWid,
        maxDimension: Math.max(160, Math.min(2560, Math.round(Number(maxDimension) || 960))),
        quality: Math.max(30, Math.min(95, Math.round(Number(quality) || 72))),
      });
      if (!sent) {
        pendingFrameGrabs.delete(reqId);
        clearTimeout(timer);
        resolvePromise(null);
      }
    });
  }

  function ensureCoopMonitorHelper() {
    if (isDestroyed() || platform !== 'darwin') return false;
    const s = settingsStore.get();
    const wantDoubleEsc = s.doubleEscPause !== false;
    const wantMouseOverride = s.humanOverrideOnMouseMove === true;
    coopConfigState.doubleEscPause = wantDoubleEsc;
    coopConfigState.humanOverrideOnMouseMove = wantMouseOverride;
    if (!wantDoubleEsc && !(wantMouseOverride && coopConfigState.mainDisplayActionActive)) {
      return false;
    }
    if (isProcRunning()) {
      return true;
    }
    const prewarm = binaryController.getPrewarmPromise();
    if (!binaryController.getHelperBin() && prewarm) {
      void prewarm.then(() => {
        if (isDestroyed() || isProcRunning()) return;
        const latest = settingsStore.get();
        const latestDoubleEsc = latest.doubleEscPause !== false;
        const latestMouse = latest.humanOverrideOnMouseMove === true;
        if (!latestDoubleEsc && !(latestMouse && coopConfigState.mainDisplayActionActive)) {
          return;
        }
        if (ensureHelperProcess()) {
          sendCoopConfigCommand();
        }
      });
      return false;
    }
    if (!ensureHelperProcess()) return false;
    sendCoopConfigCommand();
    return true;
  }

  function syncCoopConfig({ doubleEscPause, humanOverrideOnMouseMove, mainDisplayActionActive } = {}) {
    if (typeof doubleEscPause === 'boolean') {
      coopConfigState.doubleEscPause = doubleEscPause;
    }
    if (typeof humanOverrideOnMouseMove === 'boolean') {
      coopConfigState.humanOverrideOnMouseMove = humanOverrideOnMouseMove;
    }
    if (typeof mainDisplayActionActive === 'boolean') {
      coopConfigState.mainDisplayActionActive = mainDisplayActionActive;
    }
    if (isDestroyed() || platform !== 'darwin') {
      return false;
    }
    if (!isProcRunning()) {
      const shouldSpawnForMainDisplay =
        mainDisplayActionActive === true &&
        (coopConfigState.doubleEscPause || coopConfigState.humanOverrideOnMouseMove);
      const shouldSpawnForActiveDoubleEsc =
        coopConfigState.doubleEscPause === true && hasActiveAgentRun();
      if (shouldSpawnForMainDisplay || shouldSpawnForActiveDoubleEsc) {
        if (!ensureHelperProcess()) return false;
      } else {
        return false;
      }
    }
    return sendCoopConfigCommand();
  }

  function showAnnotations({ annotations = [], displayId = null, durationMs = 8_000 } = {}) {
    if (isDestroyed()) {
      return { ok: false, mode: 'ui-fallback', reason: 'destroyed', count: 0 };
    }
    const list = Array.isArray(annotations) ? annotations.slice(0, 12) : [];
    const safeDuration = Math.max(1_000, Math.min(60_000, Math.round(Number(durationMs) || 8_000)));
    if (platform !== 'darwin') {
      return { ok: true, mode: 'ui-fallback', count: list.length, durationMs: safeDuration };
    }
    if (!ensureHelperProcess()) {
      return {
        ok: true,
        mode: 'ui-fallback',
        count: list.length,
        durationMs: safeDuration,
        reason: binaryController.getCompileError() || 'helper_unavailable',
      };
    }
    const cmdPayload = {
      cmd: 'annotate',
      annotations: list.map((item) => {
        const clean = {
          type: item.type,
          x: item.x,
          y: item.y,
        };
        if (item.width !== undefined) clean.width = item.width;
        if (item.height !== undefined) clean.height = item.height;
        if (item.toX !== undefined) clean.toX = item.toX;
        if (item.toY !== undefined) clean.toY = item.toY;
        if (item.label !== undefined) clean.label = item.label;
        if (item.color !== undefined) clean.color = item.color;
        if (item.step !== undefined) clean.step = item.step;
        return clean;
      }),
      durationMs: safeDuration,
    };
    const numDisp = Number(displayId);
    if (Number.isInteger(numDisp) && numDisp > 0) {
      cmdPayload.displayId = numDisp;
    }
    const sent = sendHelper(cmdPayload);
    return {
      ok: true,
      mode: sent ? 'overlay' : 'ui-fallback',
      count: list.length,
      durationMs: safeDuration,
    };
  }

  function clearAnnotations() {
    if (isDestroyed()) return { ok: false, cleared: false };
    if (platform === 'darwin' && isProcRunning()) {
      sendHelper({ cmd: 'clearAnnotations' });
    }
    return { ok: true, cleared: true };
  }

  function requestNativeScreenCaptureAccess() {
    if (isDestroyed() || platform !== 'darwin') {
      return { requested: false, nativeScreenCaptureAccess: binaryController.getNativeScreenCaptureAccess() };
    }
    if (!ensureHelperProcess()) {
      return { requested: false, nativeScreenCaptureAccess: binaryController.getNativeScreenCaptureAccess() };
    }
    sendHelper({ cmd: 'requestScreenCapture' });
    return { requested: true, nativeScreenCaptureAccess: binaryController.getNativeScreenCaptureAccess() };
  }

  async function requestNativeScreenCaptureAccessAsync() {
    if (isDestroyed() || platform !== 'darwin') {
      return { requested: false, nativeScreenCaptureAccess: binaryController.getNativeScreenCaptureAccess() };
    }
    await binaryController.prewarmBinaryAsync();
    return requestNativeScreenCaptureAccess();
  }

  function destroyHelperProcess({ wasRecording = false } = {}) {
    failAllFrameGrabs();
    visible = false;
    expanded = false;
    pinned = false;
    lastShownSnapshot = null;
    globalMonitorAvailable = null;

    if (!proc) return Promise.resolve();

    const child = proc;
    const isAlive = !child.killed && child.exitCode === null;
    if (wasRecording && isAlive) {
      sendHelper({ cmd: 'stopRecording' });
      sendHelper({ cmd: 'quit' });
      proc = null;
      return new Promise((resolvePromise) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          child.off?.('exit', done);
          child.off?.('error', done);
          resolvePromise();
        };
        const timer = setTimeout(() => {
          terminateChildProcess(child);
          done();
        }, safeDestroyGraceMs);
        child.once('exit', done);
        child.once('error', done);
      });
    }

    sendHelper({ cmd: 'quit' });
    proc = null;
    terminateChildProcess(child);
    return Promise.resolve();
  }

  return {
    hasProc,
    isProcAlive,
    isProcRunning,
    isVisible,
    isExpanded,
    isPinned,
    getLastShownSnapshot,
    getStreamMode,
    getGlobalMonitorAvailable,
    renameSnapshotRunKey,
    matchesDisplayedCore,
    ensureHelperProcess,
    sendHelper,
    showPanel,
    hidePanel,
    hideHelperOnly,
    setExpanded,
    setPinned,
    syncHelperConfig,
    failAllFrameGrabs,
    grabNativeFrame,
    ensureCoopMonitorHelper,
    syncCoopConfig,
    showAnnotations,
    clearAnnotations,
    requestNativeScreenCaptureAccess,
    requestNativeScreenCaptureAccessAsync,
    destroyHelperProcess,
  };
}

// Window recording lifecycle controller: macOS native SCK recording, cross-platform driver fallback & `.events.json` bookmarks (`src/pip/recording-controller.mjs`).

import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { CuaError } from '../cua/bridge.mjs';
import { formatActionLabel } from './activity-store.mjs';
import { buildRecordingFilename, resolveDefaultRecordingDir } from './mac-helper-build.mjs';

export const DEFAULT_RECORDING_TIMEOUT_MS = 5_000;
export const MAX_RECORDING_BOOKMARKS = 200;

export function createRecordingController({
  platform = process.platform,
  settingsStore,
  bridge = null,
  recordingDir = '',
  recordingTimeoutMs = DEFAULT_RECORDING_TIMEOUT_MS,
  isDestroyed = () => false,
  isVisible = () => false,
  isProcAlive = () => false,
  sendHelper = () => false,
  show,
  getDisplayedRun = () => null,
  getBestRun = () => null,
  scheduleRunExpiry = () => {},
  reconcileDisplay = () => {},
  emitLiveEvent = () => {},
}) {
  const resolvedRecordingDir = String(recordingDir || '').trim() || resolveDefaultRecordingDir();
  const safeRecordingTimeoutMs =
    Number.isFinite(Number(recordingTimeoutMs)) && Number(recordingTimeoutMs) > 0
      ? Number(recordingTimeoutMs)
      : DEFAULT_RECORDING_TIMEOUT_MS;

  const canUseDriverRecording = Boolean(bridge && typeof bridge.callTool === 'function');
  let recordingState = {
    supported: platform === 'darwin' || canUseDriverRecording,
    backend: platform === 'darwin' ? 'native' : canUseDriverRecording ? 'driver' : 'none',
    codec: settingsStore?.get?.()?.recordingCodec === 'hevc' ? 'hevc' : 'h264',
    active: false,
    starting: false,
    stopping: false,
    outputPath: '',
    filename: '',
    dir: resolvedRecordingDir,
    pid: null,
    windowId: null,
    appName: '',
    startedAt: 0,
    durationMs: 0,
    frameCount: 0,
    bytes: 0,
    error: null,
  };
  let pendingRecordingStart = null;
  let pendingRecordingStop = null;
  let deferredReconcileAfterRecording = false;
  let activeRecordingBookmarks = [];

  function appendRecordingBookmark({ tool = '', app = '', isError = false, guardrail = null, now = Date.now() } = {}) {
    if (!recordingState.active || !recordingState.startedAt) return;
    if (activeRecordingBookmarks.length >= MAX_RECORDING_BOOKMARKS) return;
    activeRecordingBookmarks.push({
      tMs: Math.max(0, now - recordingState.startedAt),
      ts: now,
      tool: String(tool || 'action'),
      app: String(app || ''),
      label: formatActionLabel(tool || 'action', app || ''),
      isError: Boolean(isError),
      guardrail: guardrail
        ? { decision: guardrail.decision, code: guardrail.code || '', reason: guardrail.reason || '' }
        : null,
    });
  }

  function persistRecordingBookmarks(outputPath) {
    if (!outputPath || typeof outputPath !== 'string' || !outputPath.toLowerCase().endsWith('.mp4')) return;
    try {
      if (!existsSync(outputPath)) return;
      const sidecarPath = outputPath.replace(/\.mp4$/i, '.events.json');
      const payload = {
        version: 1,
        filename: basename(outputPath),
        appName: recordingState.appName || '',
        codec: recordingState.codec || 'h264',
        startedAt: recordingState.startedAt || 0,
        durationMs: recordingState.durationMs || 0,
        bookmarks: activeRecordingBookmarks.slice(0, MAX_RECORDING_BOOKMARKS),
      };
      writeFileSync(sidecarPath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
    } catch {
      // Non-fatal bookmark sidecar persistence failure must never disrupt recording finalization.
    }
  }

  function getRecordingStatus() {
    const activeDuration =
      recordingState.active && recordingState.startedAt > 0
        ? Math.max(recordingState.durationMs, Date.now() - recordingState.startedAt)
        : recordingState.durationMs;
    return {
      ...recordingState,
      durationMs: activeDuration,
    };
  }

  function clearRecordingWaiter(kind) {
    const waiter = kind === 'start' ? pendingRecordingStart : pendingRecordingStop;
    if (!waiter) return null;
    clearTimeout(waiter.timer);
    if (kind === 'start') pendingRecordingStart = null;
    else pendingRecordingStop = null;
    return waiter;
  }

  function failRecordingWaiters(err) {
    const startW = clearRecordingWaiter('start');
    if (startW) startW.reject(err);
    const stopW = clearRecordingWaiter('stop');
    if (stopW) stopW.reject(err);
  }

  function isRecordingBusy() {
    return Boolean(
      recordingState.active ||
        recordingState.starting ||
        recordingState.stopping ||
        pendingRecordingStart ||
        pendingRecordingStop,
    );
  }

  function handleRecordingHelperEvent(ev) {
    const active = Boolean(ev.active);
    const errText = ev.error ? String(ev.error) : null;
    const outputPath = typeof ev.outputPath === 'string' && ev.outputPath ? ev.outputPath : recordingState.outputPath;
    const startedAt =
      Number.isFinite(Number(ev.startedAt)) && Number(ev.startedAt) > 0
        ? Number(ev.startedAt)
        : recordingState.startedAt;
    const durationMs =
      Number.isFinite(Number(ev.durationMs)) && Number(ev.durationMs) >= 0
        ? Number(ev.durationMs)
        : active && startedAt > 0
          ? Math.max(0, Date.now() - startedAt)
          : recordingState.durationMs;
    const frameCount =
      Number.isFinite(Number(ev.frameCount)) && Number(ev.frameCount) >= 0
        ? Number(ev.frameCount)
        : recordingState.frameCount;
    const bytes =
      Number.isFinite(Number(ev.bytes)) && Number(ev.bytes) >= 0 ? Number(ev.bytes) : recordingState.bytes;

    const wasActive = recordingState.active || recordingState.stopping;
    const shouldSettleStop = Boolean(pendingRecordingStop) && (!active || Boolean(errText));
    recordingState = {
      ...recordingState,
      active,
      starting: false,
      stopping: Boolean(pendingRecordingStop) && !shouldSettleStop,
      outputPath,
      filename: outputPath ? basename(outputPath) : recordingState.filename,
      startedAt,
      durationMs,
      frameCount,
      bytes,
      error: errText,
    };

    if (!active && wasActive && !errText && outputPath) {
      persistRecordingBookmarks(outputPath);
    }

    const snapshot = getRecordingStatus();
    emitLiveEvent('recording', snapshot);

    if (pendingRecordingStart) {
      const w = clearRecordingWaiter('start');
      if (errText || !active) {
        w.reject(new CuaError('RECORDING_FAILED', errText || 'Recording failed to start'));
      } else {
        w.resolve(snapshot);
        // Never fall through and reject a queued stop waiter on the start ack (`active: true`).
        return;
      }
    }
    if (pendingRecordingStop && (!active || Boolean(errText))) {
      const w = clearRecordingWaiter('stop');
      if (errText) {
        w.reject(new CuaError('RECORDING_FAILED', errText));
      } else {
        w.resolve(snapshot);
      }
    }
    if (deferredReconcileAfterRecording && !isRecordingBusy()) {
      deferredReconcileAfterRecording = false;
      void reconcileDisplay();
    }
  }

  function abortActiveRecordingOnHelperDrop(reason) {
    const hadActivity = recordingState.active || recordingState.starting || recordingState.stopping;
    if (!hadActivity && !pendingRecordingStart && !pendingRecordingStop) return;
    recordingState = {
      ...recordingState,
      active: false,
      starting: false,
      stopping: false,
      error: reason,
    };
    const err = new CuaError('RECORDING_FAILED', reason);
    failRecordingWaiters(err);
    emitLiveEvent('recording', getRecordingStatus());
    if (deferredReconcileAfterRecording && !isRecordingBusy()) {
      deferredReconcileAfterRecording = false;
      void reconcileDisplay();
    }
  }

  async function startRecording({ pid = null, windowId = null, appName = '', fps = 60, codec: requestedCodec = '' } = {}) {
    if (isDestroyed()) {
      throw new CuaError('DISCONNECTED', 'PiP manager has been destroyed');
    }
    const useDriverBackend = platform !== 'darwin' && canUseDriverRecording;
    if (platform !== 'darwin' && !useDriverBackend) {
      throw new CuaError('UNSUPPORTED_PLATFORM', 'Window recording is supported on macOS only');
    }
    if (recordingState.stopping || pendingRecordingStop) {
      throw new CuaError('RECORDING_STOPPING', 'A recording is currently stopping; wait for finalization');
    }
    if (recordingState.active || recordingState.starting || pendingRecordingStart) {
      throw new CuaError('RECORDING_ALREADY_ACTIVE', 'A recording is already in progress');
    }

    const configuredCodec = settingsStore?.get?.()?.recordingCodec === 'hevc' ? 'hevc' : 'h264';
    const codec = requestedCodec === 'hevc' ? 'hevc' : requestedCodec === 'h264' ? 'h264' : configuredCodec;
    activeRecordingBookmarks = [];

    // Acquire starting lock atomically BEFORE any await so concurrent callers fail closed immediately.
    recordingState = {
      ...recordingState,
      backend: useDriverBackend ? 'driver' : 'native',
      codec,
      starting: true,
      error: null,
    };

    try {
      const numPid = Number(pid);
      const numWid = Number(windowId);
      const hasPid = Number.isInteger(numPid) && numPid > 0;
      const hasWid = Number.isInteger(numWid) && numWid > 0;

      if (useDriverBackend) {
        const activeRun = getDisplayedRun() || getBestRun();
        const resolvedPid = hasPid ? numPid : activeRun?.activeTarget?.pid || null;
        const resolvedWid = hasWid ? numWid : activeRun?.activeTarget?.windowId || null;
        const resolvedApp =
          String(appName || activeRun?.activeTarget?.appName || activeRun?.actionApp || '').trim() || 'Window';
        try {
          mkdirSync(resolvedRecordingDir, { recursive: true });
        } catch {
          throw new CuaError('RECORDING_DIR_ERROR', 'Unable to create recordings directory');
        }
        const filename = buildRecordingFilename(resolvedApp);
        const outputPath = join(resolvedRecordingDir, filename);
        const safeFps = Math.max(15, Math.min(60, Math.round(Number(fps) || 30)));
        const args = { output_path: outputPath, fps: safeFps };
        if (resolvedPid) args.pid = resolvedPid;
        if (resolvedWid) args.window_id = resolvedWid;
        await bridge.callTool('start_recording', args, { timeoutMs: safeRecordingTimeoutMs });
        recordingState = {
          ...recordingState,
          supported: true,
          backend: 'driver',
          codec,
          active: true,
          starting: false,
          stopping: false,
          outputPath,
          filename,
          dir: resolvedRecordingDir,
          pid: resolvedPid,
          windowId: resolvedWid,
          appName: resolvedApp,
          startedAt: Date.now(),
          durationMs: 0,
          frameCount: 0,
          bytes: 0,
          error: null,
        };
        const snap = getRecordingStatus();
        emitLiveEvent('recording', snap);
        return snap;
      }

      const currentRun = getDisplayedRun();
      const targetDiffers =
        (hasPid && currentRun?.activeTarget?.pid !== numPid) ||
        (hasWid && currentRun?.activeTarget?.windowId !== numWid);

      if (!isVisible() || !isProcAlive() || targetDiffers) {
        const showRes = await show({
          pid: hasPid ? numPid : null,
          windowId: hasWid ? numWid : null,
          appName: typeof appName === 'string' ? appName : '',
          manual: true,
        });
        if (!showRes?.shown || !isProcAlive()) {
          throw new CuaError(
            'RECORDING_UNAVAILABLE',
            showRes?.reason
              ? `Unable to start PiP stream for recording (${showRes.reason})`
              : 'Unable to start native PiP stream for recording',
          );
        }
      }

      if (isDestroyed()) {
        throw new CuaError('DISCONNECTED', 'PiP manager has been destroyed');
      }

      const activeRun = getDisplayedRun() || getBestRun();
      const resolvedPid = hasPid ? numPid : activeRun?.activeTarget?.pid || null;
      const resolvedWid = hasWid ? numWid : activeRun?.activeTarget?.windowId || null;
      const resolvedApp =
        String(appName || activeRun?.activeTarget?.appName || activeRun?.actionApp || '').trim() || 'Window';

      // Protect an already-visible auto-PiP run from imminent auto-hide expiry during recording.
      if (activeRun && !activeRun.manual) {
        scheduleRunExpiry(activeRun);
      }

      try {
        mkdirSync(resolvedRecordingDir, { recursive: true });
      } catch {
        throw new CuaError('RECORDING_DIR_ERROR', 'Unable to create recordings directory');
      }
      const filename = buildRecordingFilename(resolvedApp);
      const outputPath = join(resolvedRecordingDir, filename);
      const safeFps = Math.max(15, Math.min(60, Math.round(Number(fps) || 60)));

      recordingState = {
        ...recordingState,
        supported: true,
        backend: 'native',
        codec,
        active: false,
        starting: true,
        stopping: false,
        outputPath,
        filename,
        dir: resolvedRecordingDir,
        pid: resolvedPid,
        windowId: resolvedWid,
        appName: resolvedApp,
        startedAt: Date.now(),
        durationMs: 0,
        frameCount: 0,
        bytes: 0,
        error: null,
      };

      const waitPromise = new Promise((resolvePromise, rejectPromise) => {
        const timer = setTimeout(() => {
          pendingRecordingStart = null;
          sendHelper({ cmd: 'stopRecording', emitIfIdle: false });
          recordingState = {
            ...recordingState,
            active: false,
            starting: false,
            error: 'Recording start timed out',
          };
          emitLiveEvent('recording', getRecordingStatus());
          rejectPromise(new CuaError('TIMEOUT', 'Recording start timed out waiting for native helper'));
        }, safeRecordingTimeoutMs);
        timer.unref?.();
        pendingRecordingStart = { resolve: resolvePromise, reject: rejectPromise, timer };
      });

      if (!sendHelper({ cmd: 'startRecording', outputPath, fps: safeFps, windowId: resolvedWid, codec })) {
        const w = clearRecordingWaiter('start');
        recordingState = {
          ...recordingState,
          active: false,
          starting: false,
          error: 'helper_write_failed',
        };
        emitLiveEvent('recording', getRecordingStatus());
        const err = new CuaError('RECORDING_FAILED', 'Failed to send startRecording command to PiP helper');
        if (w) w.reject(err);
        await waitPromise.catch(() => {});
        throw err;
      }

      return waitPromise;
    } catch (err) {
      if (!pendingRecordingStart && !recordingState.active && recordingState.starting) {
        recordingState = {
          ...recordingState,
          starting: false,
        };
      }
      throw err;
    }
  }

  async function stopRecording() {
    if (isDestroyed()) {
      throw new CuaError('DISCONNECTED', 'PiP manager has been destroyed');
    }
    if (!recordingState.active && !recordingState.starting && !recordingState.stopping) {
      return getRecordingStatus();
    }
    if (recordingState.backend === 'driver' && canUseDriverRecording) {
      recordingState = { ...recordingState, stopping: true };
      try {
        await bridge.callTool('stop_recording', {}, { timeoutMs: Math.max(safeRecordingTimeoutMs, 6_000) });
      } finally {
        const durationMs = recordingState.startedAt
          ? Math.max(0, Date.now() - recordingState.startedAt)
          : recordingState.durationMs;
        let bytes = recordingState.bytes || 0;
        try {
          if (recordingState.outputPath && existsSync(recordingState.outputPath)) {
            bytes = statSync(recordingState.outputPath).size;
          }
        } catch {
          // Ignore stat error.
        }
        recordingState = {
          ...recordingState,
          active: false,
          starting: false,
          stopping: false,
          durationMs,
          bytes,
        };
        persistRecordingBookmarks(recordingState.outputPath);
        emitLiveEvent('recording', getRecordingStatus());
      }
      return getRecordingStatus();
    }
    if (!isProcAlive()) {
      const err = new CuaError('RECORDING_FAILED', 'PiP helper is not running');
      recordingState = {
        ...recordingState,
        active: false,
        starting: false,
        stopping: false,
        error: err.message,
      };
      failRecordingWaiters(err);
      emitLiveEvent('recording', getRecordingStatus());
      throw err;
    }
    if (pendingRecordingStop) {
      throw new CuaError('RECORDING_STOPPING', 'Recording stop is already in progress');
    }

    recordingState = {
      ...recordingState,
      stopping: true,
    };

    const stopTimeoutMs = Math.max(safeRecordingTimeoutMs, 6_000);
    const waitPromise = new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        pendingRecordingStop = null;
        recordingState = {
          ...recordingState,
          active: false,
          stopping: false,
          error: 'Recording stop timed out',
        };
        emitLiveEvent('recording', getRecordingStatus());
        rejectPromise(new CuaError('TIMEOUT', 'Recording stop timed out waiting for finalization'));
      }, stopTimeoutMs);
      timer.unref?.();
      pendingRecordingStop = { resolve: resolvePromise, reject: rejectPromise, timer };
    });

    if (!sendHelper({ cmd: 'stopRecording' })) {
      const w = clearRecordingWaiter('stop');
      recordingState = {
        ...recordingState,
        active: false,
        stopping: false,
        error: 'helper_write_failed',
      };
      emitLiveEvent('recording', getRecordingStatus());
      const err = new CuaError('RECORDING_FAILED', 'Failed to send stopRecording command to PiP helper');
      if (w) w.reject(err);
      await waitPromise.catch(() => {});
      throw err;
    }

    return waitPromise;
  }

  function destroy() {
    const wasRecording = Boolean(
      recordingState.active || recordingState.starting || recordingState.stopping,
    );
    failRecordingWaiters(new CuaError('DISCONNECTED', 'PiP manager destroyed'));
    recordingState = {
      ...recordingState,
      active: false,
      starting: false,
      stopping: false,
    };
    deferredReconcileAfterRecording = false;
    return wasRecording;
  }

  return {
    getRecordingDir: () => resolvedRecordingDir,
    getRecordingStatus,
    getRecordingTarget: () => ({ pid: recordingState.pid, windowId: recordingState.windowId }),
    isRecordingBusy,
    setDeferredReconcile: (val) => {
      deferredReconcileAfterRecording = Boolean(val);
    },
    appendRecordingBookmark,
    persistRecordingBookmarks,
    handleRecordingHelperEvent,
    abortActiveRecordingOnHelperDrop,
    startRecording,
    stopRecording,
    destroy,
  };
}

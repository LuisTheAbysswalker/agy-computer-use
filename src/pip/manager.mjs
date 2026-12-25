// Cross-platform Always-on-Top Floating PiP Controller, Multi-Session Isolation & In-Flight Lifecycle (`src/pip/manager.mjs`).

import { spawn } from 'node:child_process';
import { resolvePluginDataDir } from '../shared/settings.mjs';
import {
  createActivityStore,
  DEFAULT_THUMBNAIL_MIN_INTERVAL_MS,
  formatActionLabel,
  MAX_FILMSTRIP,
} from './activity-store.mjs';
import { boundsDimensionsDiffer, createCursorEngine, normalizeSizePair } from './cursor-engine.mjs';
import { createHelperProcessController, DEFAULT_DESTROY_GRACE_MS } from './helper-process.mjs';
import {
  buildRecordingFilename,
  computePipDimensions,
  createMacHelperBinaryController,
  ensureMacPipBinary,
  ensureMacPipBinaryAsync,
  resolveDefaultRecordingDir,
} from './mac-helper-build.mjs';
import { createRecordingController, DEFAULT_RECORDING_TIMEOUT_MS } from './recording-controller.mjs';
import {
  ANCHOR_CACHE_TTL_MS,
  anchorRectsEqual,
  createTargetResolver,
  DEFAULT_TRANSCRIPT_RETRY_DELAY_MS,
  matchWindowByTarget,
} from './target-resolver.mjs';

export {
  buildRecordingFilename,
  computePipDimensions,
  ensureMacPipBinary,
  ensureMacPipBinaryAsync,
  formatActionLabel,
  matchWindowByTarget,
  MAX_FILMSTRIP,
  resolveDefaultRecordingDir,
};

const MAX_TRACKED_RUNS = 24;
const INFLIGHT_STALE_MS = 120_000;
const MIN_MID_TASK_GRACE_SEC = 30;
const DIRECT_ACTIVITY_PROTECT_MS = 60_000;

const BOUND_RANK = Object.freeze({
  none: 0,
  heuristic: 1,
  transcript: 2,
  explicit: 3,
});

function resolveStreamFps(settings) {
  const isAutoFps = settings.defaultFps === 'auto' || Number(settings.defaultFps) === 0;
  return { isAutoFps, fps: isAutoFps ? 60 : Number(settings.defaultFps) || 30 };
}

function extractSourceDims(bounds) {
  if (bounds && Number(bounds.width) > 40 && Number(bounds.height) > 40) {
    return { sourceWidth: Math.round(bounds.width), sourceHeight: Math.round(bounds.height) };
  }
  return { sourceWidth: 0, sourceHeight: 0 };
}

export function createPipManager({
  getServerInfo,
  settingsStore,
  discovery = null,
  bridge = null,
  resolveWindowElements = null,
  resolveCoordinateSpace = null,
  captureThumbnail = null,
  onEvent = null,
  onCoopEvent = null,
  recordingDir = '',
  recordingTimeoutMs = DEFAULT_RECORDING_TIMEOUT_MS,
  destroyGraceMs = DEFAULT_DESTROY_GRACE_MS,
  thumbnailMinIntervalMs = DEFAULT_THUMBNAIL_MIN_INTERVAL_MS,
  getAnchorBounds = null,
  anchorCacheTtlMs = ANCHOR_CACHE_TTL_MS,
  getActiveConversationId = null,
  resolveCallerConversation = null,
  transcriptRetryDelayMs = DEFAULT_TRANSCRIPT_RETRY_DELAY_MS,
  openAuxPaneFallback = null,
  platform = process.platform,
  dataDir = resolvePluginDataDir(),
  ensureBinary = ensureMacPipBinary,
  spawnFn = spawn,
  fallbackLauncher = null,
} = {}) {
  let destroyed = false;

  // Per-session isolated run table so concurrent Antigravity conversations never clobber each other.
  const runs = new Map(); // runKey -> RunState
  const sessionLocks = new Map(); // lockKey -> Promise chain

  let displayedRunKey = '';
  // Monotonic display epoch invalidates stale in-flight `displayRun()` awaits after hide/chat switch.
  let displayEpoch = 0;
  // Monotonic activity sequence breaks same-millisecond timestamp ties deterministically.
  let activitySeq = 0;
  let lastActivityAt = 0;
  let lastDirectActivityAt = 0;

  let helperController = null;
  let recordingController = null;

  function emitLiveEvent(type, payload, opts = {}) {
    if (destroyed || typeof onEvent !== 'function') return;
    try {
      onEvent(type, payload, opts);
    } catch {
      // Never disrupt PiP lifecycle on SSE broadcast errors.
    }
  }

  const binaryController = createMacHelperBinaryController({
    platform,
    dataDir,
    ensureBinary,
    isDestroyed: () => destroyed,
    isHelperAlive: () => Boolean(helperController?.isProcAlive()),
  });

  const targetResolver = createTargetResolver({
    discovery,
    resolveCoordinateSpace,
    getAnchorBounds,
    anchorCacheTtlMs,
    getActiveConversationId,
    resolveCallerConversation,
    transcriptRetryDelayMs,
    isDestroyed: () => destroyed,
    onConversationChanged: async () => {
      if (helperController.isVisible() || runs.size > 0) {
        displayEpoch += 1;
        await reconcileDisplay();
      }
    },
  });

  helperController = createHelperProcessController({
    platform,
    settingsStore,
    binaryController,
    spawnFn,
    destroyGraceMs,
    onCoopEvent,
    isDestroyed: () => destroyed,
    hasActiveAgentRun: () => hasActiveAgentRun(),
    getActiveGrabWindowId: () =>
      runs.get(displayedRunKey)?.activeTarget?.windowId ||
      helperController?.getLastShownSnapshot()?.windowId ||
      recordingController?.getRecordingTarget().windowId ||
      0,
    getStatus: () => getStatus(),
    emitLiveEvent,
    onUserClosed() {
      const cur = runs.get(displayedRunKey);
      if (cur) {
        if (cur.manual) {
          removeRun(cur.runKey);
        } else {
          cur.dismissed = true;
          clearRunTimer(cur);
        }
      }
      displayedRunKey = '';
    },
    onRecordingEvent(ev) {
      recordingController?.handleRecordingHelperEvent(ev);
    },
    onHelperDropped(reason) {
      recordingController?.abortActiveRecordingOnHelperDrop(reason);
    },
    onHideHelperOnly() {
      displayEpoch += 1;
      displayedRunKey = '';
    },
  });

  recordingController = createRecordingController({
    platform,
    settingsStore,
    bridge,
    recordingDir,
    recordingTimeoutMs,
    isDestroyed: () => destroyed,
    isVisible: () => helperController.isVisible(),
    isProcAlive: () => helperController.isProcAlive(),
    sendHelper: helperController.sendHelper,
    show: (opts) => show(opts),
    getDisplayedRun: () => runs.get(displayedRunKey) || null,
    getBestRun: () =>
      selectBestRun(targetResolver.getActiveConversation(), { includeAutoDisabled: true, includeDismissed: true }),
    scheduleRunExpiry: (run, overrideSec) => scheduleRunExpiry(run, overrideSec),
    reconcileDisplay: () => reconcileDisplay(),
    emitLiveEvent,
  });

  const activityStore = createActivityStore({
    isDestroyed: () => destroyed,
    captureThumbnail,
    thumbnailMinIntervalMs,
    getActiveConversationId: () => targetResolver.getActiveConversation(),
    emitLiveEvent,
    appendRecordingBookmark: (opts) => recordingController.appendRecordingBookmark(opts),
  });

  const cursorEngine = createCursorEngine({
    isDestroyed: () => destroyed,
    platform,
    settingsStore,
    runs,
    discovery,
    resolveWindowElements,
    resolveTargetBounds: (target) => targetResolver.resolveTargetBounds(target),
    resolveTargetSpace: (target, run) => targetResolver.resolveTargetSpace(target, run),
    getDisplayedRunKey: () => displayedRunKey,
    isVisible: () => helperController.isVisible(),
    isHelperRunning: () => helperController.hasProc(),
    sendHelper: helperController.sendHelper,
    getActiveConversationId: () => targetResolver.getActiveConversation(),
    isRunMatchesConversation: (run, convId) => isRunMatchesConversation(run, convId),
    isRunInflight: (run, now) => isRunInflight(run, now),
    selectBestRun: (convId, opts) => selectBestRun(convId, opts),
    emitLiveEvent,
  });

  async function withSessionLock(lockKey, fn) {
    if (!lockKey) return fn();
    const prev = sessionLocks.get(lockKey) || Promise.resolve();
    let release;
    const gate = new Promise((res) => {
      release = res;
    });
    const tail = prev.then(() => gate);
    sessionLocks.set(lockKey, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (sessionLocks.get(lockKey) === tail) {
        sessionLocks.delete(lockKey);
      }
    }
  }

  function buildPipUrl(target = null, { includeTarget = false } = {}) {
    const srv = getServerInfo();
    if (!srv || !srv.origin) return '';
    const qs = new URLSearchParams({ token: srv.adminToken });
    if (includeTarget && target?.pid) qs.set('pid', String(target.pid));
    if (includeTarget && target?.windowId) qs.set('window_id', String(target.windowId));
    return `${srv.origin}/pip?${qs.toString()}`;
  }

  function buildPanelDisplaySpec(run, settings, bounds, url = buildPipUrl(run.activeTarget, { includeTarget: false })) {
    const dims = computePipDimensions(settings.pipSize, bounds);
    const { isAutoFps, fps } = resolveStreamFps(settings);
    const { sourceWidth, sourceHeight } = extractSourceDims(bounds);
    return {
      runKey: run.runKey,
      pid: run.activeTarget?.pid || null,
      windowId: run.activeTarget?.windowId || 0,
      url,
      fps,
      autoFps: isAutoFps,
      onlyWhenHostActive: settings.pipOnlyWhenHostActive !== false,
      virtualCursor: settings.pipVirtualCursor !== false,
      corner: settings.pipCorner,
      sizePreset: settings.pipSize,
      width: dims.width,
      height: dims.height,
      sourceWidth,
      sourceHeight,
      dims,
    };
  }

  function createRunState({
    runKey,
    session = '',
    conversationId = '',
    conversationBoundBy = 'none',
    activeTarget = null,
    lastBounds = null,
    actionApp = '',
    now = Date.now(),
    directActivityAt = 0,
    source = 'mcp',
    manual = false,
  }) {
    return {
      runKey,
      session,
      conversationId,
      conversationBoundBy,
      activeTarget,
      lastBounds,
      lastScreenshotSize: null,
      actionLabel: '',
      actionTool: '',
      actionApp,
      actionEnded: false,
      inflightCount: 0,
      lastInflightStartAt: 0,
      lastActivityAt: now,
      lastActivitySeq: ++activitySeq,
      lastDirectActivityAt: directActivityAt,
      source,
      dismissed: false,
      auxFallbackOpened: false,
      expireTimer: null,
      manual,
    };
  }

  function applyTargetToRun(run, nextTarget, nextBounds, { invalidateOnChange = false } = {}) {
    const targetChanged = Boolean(
      nextTarget &&
        (!run.activeTarget ||
          nextTarget.pid !== run.activeTarget.pid ||
          nextTarget.windowId !== run.activeTarget.windowId),
    );
    const boundsResized = Boolean(nextBounds && boundsDimensionsDiffer(nextBounds, run.lastBounds));
    if (nextTarget) {
      run.activeTarget = nextTarget;
    }
    if (nextBounds) {
      run.lastBounds = nextBounds;
    } else if (targetChanged) {
      run.lastBounds = null;
    }
    if (targetChanged || boundsResized) {
      run.lastScreenshotSize = null;
    }
    if (invalidateOnChange && targetChanged) {
      targetResolver.invalidateDiscoveryWindows();
    }
  }

  function syncRunCursorDisplay(run, { cursor, cursorSteps, hasSequence, virtualCursorEnabled }) {
    if (hasSequence && virtualCursorEnabled) {
      cursorEngine.startCursorSequence(run, cursorSteps);
    } else if (cursor && run.lastCursor) {
      cursorEngine.pushCursorToHelper(run);
    }
  }

  function clearRunTimer(run) {
    if (run && run.expireTimer) {
      clearTimeout(run.expireTimer);
      run.expireTimer = null;
    }
  }

  function removeRun(runKey) {
    const run = runs.get(runKey);
    if (!run) return;
    clearRunTimer(run);
    cursorEngine.cancelCursorSequence(run);
    runs.delete(runKey);
    if (displayedRunKey === runKey) {
      displayedRunKey = '';
    }
  }

  function trimRunCapacity() {
    while (runs.size > MAX_TRACKED_RUNS) {
      let oldestKey = '';
      let oldestScore = Infinity;
      for (const [key, r] of runs) {
        if (key === displayedRunKey) continue;
        // Prefer evicting ended or dismissed runs before active ones.
        const score = (r.actionEnded || r.dismissed ? 0 : 1e15) + r.lastActivityAt;
        if (score < oldestScore) {
          oldestScore = score;
          oldestKey = key;
        }
      }
      if (!oldestKey) break;
      removeRun(oldestKey);
    }
  }

  function isRunInflight(run, now = Date.now()) {
    return Boolean(run && run.inflightCount > 0 && now - run.lastInflightStartAt < INFLIGHT_STALE_MS);
  }

  function isRunMatchesConversation(run, convId) {
    if (!run) return false;
    if (convId === null || convId === undefined) return true;
    if (!run.conversationId) return true; // Global/unbound run (e.g. manual without conversation or no CDP).
    return run.conversationId === convId;
  }

  function isRunEligibleForConversation(run, convId) {
    if (!run || run.dismissed) return false;
    return isRunMatchesConversation(run, convId);
  }

  function selectBestRun(
    convId = targetResolver.getActiveConversation(),
    { includeAutoDisabled = false, includeDismissed = false } = {},
  ) {
    const s = settingsStore.get();
    const now = Date.now();
    let best = null;
    for (const run of runs.values()) {
      const eligible = includeDismissed
        ? isRunMatchesConversation(run, convId)
        : isRunEligibleForConversation(run, convId);
      if (!eligible) continue;
      if (!includeAutoDisabled && !run.manual && !s.autoPip) continue;
      if (!best) {
        best = run;
        continue;
      }
      const runInflight = isRunInflight(run, now);
      const bestInflight = isRunInflight(best, now);
      if (runInflight !== bestInflight) {
        if (runInflight) best = run;
        continue;
      }
      if (run.actionEnded !== best.actionEnded) {
        if (!run.actionEnded) best = run;
        continue;
      }
      if (run.lastActivityAt !== best.lastActivityAt) {
        if (run.lastActivityAt > best.lastActivityAt) best = run;
        continue;
      }
      if ((run.lastActivitySeq || 0) > (best.lastActivitySeq || 0)) {
        best = run;
      }
    }
    return best;
  }

  function scheduleRunExpiry(run, overrideSec = null) {
    if (!run || destroyed) return;
    clearRunTimer(run);
    if (run.manual) return;

    const now = Date.now();
    // Never auto-hide while a tool call (e.g. a long `run_steps` batch) is still executing!
    if (isRunInflight(run, now)) {
      const remainingMs = Math.max(5_000, INFLIGHT_STALE_MS - (now - run.lastInflightStartAt));
      run.expireTimer = setTimeout(() => {
        run.expireTimer = null;
        if (!runs.has(run.runKey)) return;
        run.inflightCount = 0;
        scheduleRunExpiry(run);
      }, remainingMs);
      run.expireTimer.unref?.();
      return;
    }

    const s = settingsStore.get();
    const baseSec = Number(s.pipAutoHideSec || 0);
    if (baseSec <= 0 && overrideSec === null) return;

    let waitSec;
    if (overrideSec !== null) {
      waitSec = Math.max(1, overrideSec);
    } else if (run.actionEnded) {
      waitSec = Math.min(5, Math.max(2, baseSec));
    } else if (run.source === 'passive' || run.source === 'coop') {
      waitSec = Math.max(12, baseSec);
    } else {
      // Mid-task grace period between consecutive tool calls so LLM thinking never causes hide/re-pop flicker.
      waitSec = Math.max(MIN_MID_TASK_GRACE_SEC, baseSec * 3);
    }

    run.expireTimer = setTimeout(() => {
      run.expireTimer = null;
      if (!runs.has(run.runKey)) return;
      const recTarget = recordingController.getRecordingTarget();
      const isRecordingProtected =
        recordingController.isRecordingBusy() &&
        (displayedRunKey === run.runKey ||
          (recTarget.windowId && run.activeTarget?.windowId === recTarget.windowId));
      if ((displayedRunKey === run.runKey && helperController.isExpanded()) || isRecordingProtected) {
        // User is actively zoomed into or recording this preview; postpone expiration cleanly.
        scheduleRunExpiry(run, Math.max(waitSec, isRecordingProtected ? 10 : waitSec));
        return;
      }
      if (isRunInflight(run)) {
        scheduleRunExpiry(run);
        return;
      }
      const wasDisplayed = displayedRunKey === run.runKey;
      removeRun(run.runKey);
      if (wasDisplayed) {
        void reconcileDisplay();
      }
    }, waitSec * 1000);
    run.expireTimer.unref?.();
  }

  async function displayRun(run, { manual = false, resolvedBounds = null, resolvedAnchorRect = undefined } = {}) {
    if (destroyed || !run) return { shown: false, reason: 'destroyed' };
    const s = settingsStore.get();
    const url = buildPipUrl(run.activeTarget, { includeTarget: false });
    if (!url) return { shown: false, reason: 'server_not_ready' };

    const myEpoch = ++displayEpoch;
    const prevDisplayedRunKey = displayedRunKey;
    displayedRunKey = run.runKey;
    const restoreDisplayedRunKey = () => {
      if (myEpoch === displayEpoch && displayedRunKey === run.runKey) {
        displayedRunKey = prevDisplayedRunKey && runs.has(prevDisplayedRunKey) ? prevDisplayedRunKey : '';
      }
    };
    const isStaleDisplay = () =>
      destroyed ||
      myEpoch !== displayEpoch ||
      runs.get(run.runKey) !== run ||
      run.dismissed ||
      ((!manual || run.conversationBoundBy === 'explicit') &&
        !isRunEligibleForConversation(run, targetResolver.getActiveConversation()));

    const prewarm = binaryController.getPrewarmPromise();
    if (platform === 'darwin' && !binaryController.getHelperBin() && prewarm) {
      await prewarm;
      if (isStaleDisplay()) {
        restoreDisplayedRunKey();
        return { shown: false, reason: 'superseded', runKey: run.runKey };
      }
    }

    if (platform === 'darwin' && helperController.ensureHelperProcess()) {
      const [bounds, anchorRect] = await Promise.all([
        resolvedBounds
          ? Promise.resolve(resolvedBounds)
          : run.lastBounds
            ? Promise.resolve(run.lastBounds)
            : targetResolver.resolveTargetBounds(run.activeTarget),
        resolvedAnchorRect !== undefined
          ? Promise.resolve(resolvedAnchorRect)
          : targetResolver.resolveAnchorBounds({ force: manual }),
      ]);
      if (isStaleDisplay()) {
        restoreDisplayedRunKey();
        return { shown: false, reason: 'superseded', runKey: run.runKey };
      }
      if (bounds) run.lastBounds = bounds;
      const spec = buildPanelDisplaySpec(run, s, bounds, url);
      const showPayload = {
        cmd: 'show',
        url: spec.url,
        windowId: spec.windowId,
        fps: spec.fps,
        autoFps: spec.autoFps,
        onlyWhenHostActive: spec.onlyWhenHostActive,
        virtualCursor: spec.virtualCursor,
        pinned: helperController.isPinned(),
        hostBundleId: 'com.google.antigravity',
        corner: spec.corner,
        sizePreset: spec.sizePreset,
        width: spec.width,
        height: spec.height,
        anchorRect,
      };
      if (spec.sourceWidth > 0 && spec.sourceHeight > 0) {
        showPayload.sourceWidth = spec.sourceWidth;
        showPayload.sourceHeight = spec.sourceHeight;
      }
      if (!helperController.showPanel(showPayload, { runKey: spec.runKey, pid: spec.pid })) {
        restoreDisplayedRunKey();
        return { shown: false, reason: 'helper_write_failed', runKey: run.runKey };
      }
      return { shown: true, mode: 'native-nspanel', dims: spec.dims, anchorRect, runKey: run.runKey };
    }

    // Fallback Priority 1 (both auto & manual): open Antigravity's Right Split Console via CDP.
    // On auto-popup, trigger at most once per task run so manually collapsing the right pane is respected.
    if (typeof openAuxPaneFallback === 'function') {
      const shouldTryAux = manual || !run.auxFallbackOpened;
      if (shouldTryAux) {
        if (!manual) run.auxFallbackOpened = true;
        try {
          const auxRes = await openAuxPaneFallback();
          if (auxRes && auxRes.opened) {
            return { shown: true, mode: 'aux-pane-fallback', via: auxRes.via || 'cdp', runKey: run.runKey };
          }
        } catch {
          // Continue to standalone browser fallback if manual.
        }
      } else {
        restoreDisplayedRunKey();
        return { shown: false, reason: 'aux_fallback_already_opened', runKey: run.runKey };
      }
    }

    // Fallback Priority 2 (manual only when CDP / right pane is unavailable): open standalone HD window.
    if (manual && typeof fallbackLauncher === 'function') {
      const fallbackUrl = buildPipUrl(run.activeTarget, { includeTarget: true });
      const dims = computePipDimensions(s.pipSize, null);
      const res = fallbackLauncher(fallbackUrl, { width: dims.width, height: dims.height });
      return { shown: true, mode: res.mode || 'fallback-popout', dims, runKey: run.runKey };
    }

    restoreDisplayedRunKey();
    return { shown: false, reason: binaryController.getCompileError() || 'unsupported_platform', runKey: run.runKey };
  }

  async function reconcileDisplay() {
    if (destroyed) return { visible: false };
    const nextRun = selectBestRun(targetResolver.getActiveConversation());
    const currentlyVisible = helperController.isVisible();
    if (!nextRun) {
      if (currentlyVisible) {
        if (recordingController.isRecordingBusy()) {
          // Never hide helper or tear down SCStream while a recording is starting/active/stopping.
          return { visible: true, displayedRunKey, reason: 'recording_active' };
        }
        helperController.hideHelperOnly();
      } else {
        displayEpoch += 1;
        displayedRunKey = '';
      }
      return { visible: false, displayedRunKey: '' };
    }
    // If already showing the exact same run and visible, no need to re-animate unless switching runs.
    if (currentlyVisible && displayedRunKey === nextRun.runKey) {
      return { visible: true, displayedRunKey };
    }
    if (currentlyVisible && recordingController.isRecordingBusy()) {
      return { visible: true, displayedRunKey, reason: 'recording_active' };
    }
    const res = await displayRun(nextRun, { manual: nextRun.manual });
    return { visible: Boolean(res.shown && res.mode === 'native-nspanel'), displayedRunKey, ...res };
  }

  async function setActiveConversation(nextConvId) {
    const sync = targetResolver.syncActiveConversation(nextConvId);
    if (!sync.changed) {
      return { changed: false, conversationId: sync.conversationId, displayedRunKey };
    }
    let rec = { visible: helperController.isVisible() };
    if (!recordingController.isRecordingBusy()) {
      recordingController.setDeferredReconcile(false);
      displayEpoch += 1;
      rec = await reconcileDisplay();
    } else {
      recordingController.setDeferredReconcile(true);
    }
    emitLiveEvent('pip', getStatus());
    emitLiveEvent('state-hint', {
      reason: 'conversation_changed',
      conversationId: sync.conversationId || '',
    });
    return {
      changed: true,
      conversationId: sync.conversationId,
      displayedRunKey,
      visible: Boolean(rec.visible),
    };
  }

  function findExistingCoopAttentionRun(boundConv, reqPid, reqWid) {
    const numPid = Number(reqPid);
    const numWid = Number(reqWid);
    const hasPid = Number.isInteger(numPid) && numPid > 0;
    const hasWid = Number.isInteger(numWid) && numWid > 0;

    const candidates = [];
    for (const r of runs.values()) {
      if (r.actionEnded || r.manual || r.runKey.startsWith('coop:')) continue;
      if (boundConv) {
        if (r.conversationId !== boundConv) continue;
      } else if (hasPid || hasWid) {
        const exactWid = hasWid && r.activeTarget?.windowId === numWid;
        const exactPid = hasPid && r.activeTarget?.pid === numPid;
        if (!exactWid && !exactPid) continue;
      } else {
        continue;
      }
      candidates.push(r);
    }
    if (candidates.length === 0) return null;

    const targetMatchRank = (r) => {
      if (hasPid && hasWid && r.activeTarget?.pid === numPid && r.activeTarget?.windowId === numWid) return 3;
      if (hasWid && r.activeTarget?.windowId === numWid) return 2;
      if (hasPid && r.activeTarget?.pid === numPid) return 1;
      return 0;
    };

    candidates.sort((a, b) => {
      const rankDiff = targetMatchRank(b) - targetMatchRank(a);
      if (rankDiff !== 0) return rankDiff;
      const inflightDiff = Number(isRunInflight(b)) - Number(isRunInflight(a));
      if (inflightDiff !== 0) return inflightDiff;
      if (b.lastActivityAt !== a.lastActivityAt) return b.lastActivityAt - a.lastActivityAt;
      return (b.lastActivitySeq || 0) - (a.lastActivitySeq || 0);
    });
    return candidates[0];
  }

  async function show({
    pid = null,
    windowId = null,
    appName = '',
    manual = false,
    coopAttention = false,
    conversationId = '',
  } = {}) {
    if (destroyed) return { shown: false, reason: 'destroyed' };

    const explicitConv = String(conversationId || '').trim();
    const isCoopAttention = Boolean(coopAttention) && manual !== true;

    if (!manual && !isCoopAttention) {
      if (explicitConv) {
        await targetResolver.refreshConversationIfStale({ reconcileOnChange: false });
        if (destroyed) return { shown: false, reason: 'destroyed' };
        const activeConv = targetResolver.getActiveConversation();
        if (activeConv !== null && explicitConv !== activeConv) {
          return {
            shown: false,
            reason: 'background_conversation',
            conversationId: explicitConv,
          };
        }
        const scopedCur = selectBestRun(explicitConv);
        if (!scopedCur) return { shown: false, reason: 'no_active_run', conversationId: explicitConv };
        return displayRun(scopedCur, { manual: false });
      }
      const cur = runs.get(displayedRunKey) || selectBestRun(targetResolver.getActiveConversation());
      if (!cur) return { shown: false, reason: 'no_active_run' };
      return displayRun(cur, { manual: false });
    }

    let boundConvId = '';
    if (explicitConv) {
      await targetResolver.refreshConversationIfStale({ reconcileOnChange: false });
      if (destroyed) return { shown: false, reason: 'destroyed' };
      boundConvId = explicitConv;
    } else {
      const liveConv = await targetResolver.resolveLiveConversationId({ reconcileOnChange: false });
      if (destroyed) return { shown: false, reason: 'destroyed' };
      boundConvId = typeof liveConv === 'string' ? liveConv : targetResolver.getActiveConversation() || '';
    }

    const existingCoopRun = isCoopAttention ? findExistingCoopAttentionRun(boundConvId, pid, windowId) : null;
    const runKeyForShow = isCoopAttention
      ? existingCoopRun?.runKey || (boundConvId ? `coop:${boundConvId}` : 'coop:global')
      : boundConvId
        ? `manual:${boundConvId}`
        : 'manual:global';

    let run = existingCoopRun || runs.get(runKeyForShow);
    const displayedRun = runs.get(displayedRunKey);
    const canInheritDisplayed =
      displayedRun &&
      (explicitConv
        ? displayedRun.conversationId === explicitConv
        : !boundConvId || !displayedRun.conversationId || displayedRun.conversationId === boundConvId);
    const existingTarget = run?.activeTarget || (canInheritDisplayed ? displayedRun.activeTarget : null) || null;
    let resolvedBounds = null;
    let target = existingTarget;

    if (pid || windowId || appName) {
      const resolved = await targetResolver.resolveTargetFromDiscovery({ pid, windowId, app: appName });
      if (destroyed) return { shown: false, reason: 'destroyed' };
      if (resolved) {
        const changed = !target || target.pid !== resolved.pid || target.windowId !== resolved.windowId;
        target = {
          pid: resolved.pid,
          windowId: resolved.windowId,
          appName: resolved.appName || appName || target?.appName || '',
        };
        resolvedBounds = resolved.bounds;
        if (changed) targetResolver.invalidateDiscoveryWindows();
      }
    } else if (!target && discovery) {
      const fallback = await targetResolver.resolveFallbackRecommendedTarget();
      if (destroyed) return { shown: false, reason: 'destroyed' };
      if (fallback) {
        target = fallback.target;
        resolvedBounds = fallback.bounds;
      }
    }

    run = isCoopAttention
      ? (existingCoopRun && !existingCoopRun.actionEnded && runs.get(existingCoopRun.runKey) === existingCoopRun
          ? existingCoopRun
          : null) ||
        findExistingCoopAttentionRun(boundConvId, target?.pid ?? pid, target?.windowId ?? windowId) ||
        runs.get(boundConvId ? `coop:${boundConvId}` : 'coop:global')
      : runs.get(runKeyForShow);
    const boundBy = explicitConv ? 'explicit' : boundConvId ? 'heuristic' : 'none';
    const reusedAgentRun = Boolean(isCoopAttention && run && !run.runKey.startsWith('coop:'));
    if (!run) {
      const nextKey = isCoopAttention ? (boundConvId ? `coop:${boundConvId}` : 'coop:global') : runKeyForShow;
      run = createRunState({
        runKey: nextKey,
        conversationId: boundConvId,
        conversationBoundBy: boundBy,
        activeTarget: target,
        lastBounds: resolvedBounds || null,
        actionApp: target?.appName || '',
        directActivityAt: lastDirectActivityAt,
        source: isCoopAttention ? 'coop' : 'manual',
        manual: !isCoopAttention,
      });
      runs.set(nextKey, run);
      trimRunCapacity();
    } else {
      applyTargetToRun(run, target, resolvedBounds);
      if (explicitConv) run.conversationBoundBy = 'explicit';
      run.actionApp = target?.appName || run.actionApp;
      run.dismissed = false;
      run.auxFallbackOpened = false;
      run.lastActivityAt = Date.now();
      run.lastActivitySeq = ++activitySeq;
      if (!isCoopAttention) clearRunTimer(run);
    }

    if (isCoopAttention) {
      if (reusedAgentRun) {
        scheduleRunExpiry(run);
      } else {
        scheduleRunExpiry(run, Math.max(12, Number(settingsStore.get().pipAutoHideSec || 12)));
      }
    }

    // Conversation isolation: explicit background conversation registers/updates its run silently without stealing focus.
    if (explicitConv && !isRunEligibleForConversation(run, targetResolver.getActiveConversation())) {
      return {
        shown: false,
        reason: 'background_conversation',
        runKey: run.runKey,
        conversationId: run.conversationId,
      };
    }

    return displayRun(run, { manual: true, resolvedBounds });
  }

  function hide({ userDismissed = false } = {}) {
    displayEpoch += 1;
    const cur = runs.get(displayedRunKey);
    if (cur) {
      cursorEngine.cancelCursorSequence(cur);
      if (userDismissed) {
        if (cur.manual) {
          removeRun(cur.runKey);
        } else {
          cur.dismissed = true;
          clearRunTimer(cur);
        }
      } else if (cur.manual) {
        removeRun(cur.runKey);
      }
    }
    helperController.hidePanel({ userDismissed });
    displayedRunKey = '';
    emitLiveEvent('pip', getStatus());
    return { hidden: true };
  }

  function findRunForSession(cleanSession, confirmedConvId = '') {
    if (!cleanSession) return null;
    if (confirmedConvId) {
      const exact = runs.get(`sess:${confirmedConvId}:${cleanSession}`);
      if (exact) return exact;
      const legacy = runs.get(`sess:${cleanSession}`);
      if (
        legacy &&
        (!legacy.conversationId ||
          legacy.conversationId === confirmedConvId ||
          BOUND_RANK[legacy.conversationBoundBy || 'none'] < BOUND_RANK.transcript)
      ) {
        return legacy;
      }
      return null;
    }
    const direct = runs.get(`sess:${cleanSession}`);
    if (direct) return direct;
    const matches = [...runs.values()].filter((r) => r.session === cleanSession && !r.manual);
    if (matches.length === 1) return matches[0];
    const activeConv = targetResolver.getActiveConversation();
    if (matches.length > 1 && activeConv) {
      return matches.find((r) => r.conversationId === activeConv) || matches[0];
    }
    return null;
  }

  /**
   * Called automatically by the MCP proxy (or passive observer) whenever an Agent invokes a GUI tool.
   * Supports concurrent sessions bound to distinct Antigravity conversations + in-flight `start`/`finish` pairing.
   */
  async function reportActivity({
    pid = null,
    windowId = null,
    app = '',
    tool = '',
    session = '',
    conversationId = '',
    phase = 'instant',
    ended = false,
    source = 'mcp',
    cursor = null,
    cursorSteps = null,
    isError = false,
    errorCode = null,
    durationMs = null,
    foreground = false,
    stepSpec = null,
    screenshotSize = null,
  } = {}) {
    if (destroyed) return { autoPopped: false };
    const cleanSession = String(session || '').trim();
    const explicitConvId = String(conversationId || '').trim();
    const lockKey = cleanSession
      ? `sess:${cleanSession}`
      : explicitConvId
        ? `conv:${explicitConvId}`
        : '__nosession__';

    return withSessionLock(lockKey, async () => {
      if (destroyed) return { autoPopped: false };
      const now = Date.now();
      const isPassive = source === 'passive';

      // Never let generic passive daemon-session polling clobber recent direct MCP activity.
      if (isPassive && lastDirectActivityAt > 0 && now - lastDirectActivityAt < DIRECT_ACTIVITY_PROTECT_MS) {
        return { autoPopped: false, reason: 'direct_activity_recent' };
      }

      lastActivityAt = now;
      if (!isPassive) {
        lastDirectActivityAt = now;
      }

      const isEnd = Boolean(ended || phase === 'end' || tool === 'end_session');

      // Attribution priority:
      // 1. Explicit conversation_id (tool arg / _meta / UUID session prefix / proxy cache)
      // 2. Local Antigravity transcript tail attribution (deterministic even when old chats omit conversation_id)
      // 3. Heuristic active tab fallback (only if neither 1 nor 2 succeeded)
      let strongConvId = explicitConvId;
      let strongBoundBy = explicitConvId ? 'explicit' : 'none';

      if (phase === 'cursor' && settingsStore.get().pipVirtualCursor === false) {
        return { autoPopped: false, cursorUpdated: false, reason: 'virtual_cursor_disabled' };
      }

      const preExisting = cleanSession ? findRunForSession(cleanSession, '') : null;
      const skipCursorTranscriptLookup =
        phase === 'cursor' &&
        Boolean(preExisting?.conversationId) &&
        [...runs.values()].filter((r) => r.session === cleanSession && !r.manual).length === 1;
      if (!strongConvId && !isPassive && !skipCursorTranscriptLookup && targetResolver.hasTranscriptResolver()) {
        const allowRetry =
          !isEnd &&
          phase !== 'cursor' &&
          (!preExisting || BOUND_RANK[preExisting.conversationBoundBy || 'none'] < BOUND_RANK.transcript);
        const transcriptConv = await targetResolver.lookupTranscriptConversation(
          { tool, session: cleanSession, pid, windowId, app },
          { allowRetry },
        );
        if (destroyed) return { autoPopped: false };
        if (transcriptConv) {
          strongConvId = transcriptConv;
          strongBoundBy = 'transcript';
        }
      }

      // Resolve stable per-run key & lookup any existing RunState.
      let runKey = '';
      let run = null;
      if (cleanSession) {
        run = findRunForSession(cleanSession, strongConvId);
        runKey = run ? run.runKey : strongConvId ? `sess:${strongConvId}:${cleanSession}` : `sess:${cleanSession}`;
      } else if (strongConvId) {
        runKey = `conv:${strongConvId}`;
        run = runs.get(runKey) || null;
      } else {
        const knownConv = targetResolver.getActiveConversation();
        const liveConv = knownConv !== null ? knownConv : await targetResolver.resolveLiveConversationId();
        if (liveConv) {
          runKey = `conv:${liveConv}`;
          run = runs.get(runKey) || null;
        } else {
          // Reuse existing non-ended auto run within 60s window if present.
          const recentAuto = [...runs.values()].find(
            (r) => r.runKey.startsWith('auto:') && !r.actionEnded && now - r.lastActivityAt < 60_000,
          );
          runKey = recentAuto ? recentAuto.runKey : `auto:${Math.floor(now / 60_000)}`;
          run = runs.get(runKey) || null;
        }
      }

      if (phase === 'cursor') {
        if (!run || !cursor) {
          return { autoPopped: false, cursorUpdated: false, runKey: run?.runKey || runKey };
        }
        const normalized = await cursorEngine.resolveAndNormalizeCursor(run, cursor);
        if (!normalized) {
          return { autoPopped: false, cursorUpdated: false, runKey: run.runKey };
        }
        run.lastCursor = normalized;
        cursorEngine.pushCursorToHelper(run);
        cursorEngine.emitCursorForRun(run, normalized);
        return { autoPopped: false, cursorUpdated: true, cursor: normalized, runKey: run.runKey };
      }

      if (isEnd) {
        if (!run) {
          // If `end_session` arrived without matching key, close the currently displayed non-manual run if any.
          const fallback = runs.get(displayedRunKey);
          if (fallback && !fallback.manual && (!strongConvId || fallback.conversationId === strongConvId)) {
            run = fallback;
          }
        }
        if (run) {
          cursorEngine.cancelCursorSequence(run);
          run.actionEnded = true;
          run.inflightCount = 0;
          run.actionTool = 'end_session';
          run.actionApp = '';
          run.actionLabel = '任务已完成';
          run.lastActivityAt = now;
          activityStore.recordActivityLog({
            runKey: run.runKey,
            tool: 'end_session',
            app: run.activeTarget?.appName || '',
            session: run.session || cleanSession,
            conversationId: run.conversationId || strongConvId,
            pid: run.activeTarget?.pid || null,
            windowId: run.activeTarget?.windowId || null,
            phase: 'end',
            ended: true,
            source,
            now,
          });
          scheduleRunExpiry(run);
          emitLiveEvent('pip', getStatus());
          if (
            helperController.isVisible() &&
            displayedRunKey === run.runKey &&
            platform === 'darwin' &&
            helperController.hasProc()
          ) {
            // Refresh PiP badge immediately to show completion while preserving portrait/landscape dimensions.
            const url = buildPipUrl(run.activeTarget, { includeTarget: false });
            const s = settingsStore.get();
            const dims = computePipDimensions(s.pipSize, run.lastBounds || null);
            const { sourceWidth, sourceHeight } = extractSourceDims(run.lastBounds);
            const endPayload = {
              cmd: 'show',
              url,
              windowId: run.activeTarget?.windowId || 0,
              onlyWhenHostActive: s.pipOnlyWhenHostActive !== false,
              virtualCursor: s.pipVirtualCursor !== false,
              pinned: helperController.isPinned(),
              corner: s.pipCorner,
              width: dims.width,
              height: dims.height,
            };
            if (sourceWidth > 0 && sourceHeight > 0) {
              endPayload.sourceWidth = sourceWidth;
              endPayload.sourceHeight = sourceHeight;
            }
            helperController.sendHelper(endPayload);
          }
        }
        return { autoPopped: false, ended: true, runKey: run?.runKey || runKey };
      }

      if (!run) {
        // Bind brand-new run to strong attribution (explicit/transcript) if available; else fall back to active tab.
        let boundConvId = strongConvId;
        let boundBy = strongBoundBy;
        if (!boundConvId) {
          const liveConv = await targetResolver.resolveLiveConversationId();
          boundConvId = typeof liveConv === 'string' ? liveConv : targetResolver.getActiveConversation() || '';
          boundBy = boundConvId ? 'heuristic' : 'none';
        }
        run = createRunState({
          runKey,
          session: cleanSession,
          conversationId: boundConvId,
          conversationBoundBy: boundBy,
          now,
          directActivityAt: isPassive ? 0 : now,
          source: isPassive ? 'passive' : 'mcp',
          manual: false,
        });
        runs.set(runKey, run);
        trimRunCapacity();
      } else {
        // Stronger attribution (`explicit` > `transcript` > `heuristic`) always overrides weaker earlier guesses.
        const currentRank = BOUND_RANK[run.conversationBoundBy || 'none'] || 0;
        const nextRank = BOUND_RANK[strongBoundBy] || 0;
        if (strongConvId && (nextRank > currentRank || !run.conversationId)) {
          const prevConv = run.conversationId;
          run.conversationId = strongConvId;
          run.conversationBoundBy = strongBoundBy;
          if (cleanSession) {
            const scopedKey = `sess:${strongConvId}:${cleanSession}`;
            if (run.runKey !== scopedKey && !runs.has(scopedKey)) {
              runs.delete(run.runKey);
              if (displayedRunKey === run.runKey) displayedRunKey = scopedKey;
              helperController.renameSnapshotRunKey(run.runKey, scopedKey);
              run.runKey = scopedKey;
              runs.set(scopedKey, run);
            }
          }
          if (
            prevConv &&
            prevConv !== strongConvId &&
            displayedRunKey === run.runKey &&
            !isRunEligibleForConversation(run, targetResolver.getActiveConversation())
          ) {
            await reconcileDisplay();
          }
        }
        run.lastActivityAt = now;
        run.lastActivitySeq = ++activitySeq;
        if (!isPassive) {
          run.lastDirectActivityAt = now;
          run.source = 'mcp';
        }
      }

      run.actionEnded = false;
      if (phase === 'start') {
        run.inflightCount += 1;
        run.lastInflightStartAt = now;
      } else if (phase === 'finish') {
        run.inflightCount = Math.max(0, run.inflightCount - 1);
        cursorEngine.cancelCursorSequence(run);
      }

      let resolvedBounds = null;
      const incomingScreenshotSize = normalizeSizePair(screenshotSize);
      const numPid = Number(pid);
      const numWid = Number(windowId);
      const sameTargetFastPath =
        (phase === 'finish' || phase === 'cursor') &&
        tool !== 'launch_app' &&
        tool !== 'set_window_frame' &&
        Number.isInteger(numPid) &&
        numPid > 0 &&
        Number.isInteger(numWid) &&
        numWid > 0 &&
        run.activeTarget &&
        run.activeTarget.pid === numPid &&
        run.activeTarget.windowId === numWid &&
        Boolean(run.lastBounds) &&
        Boolean(run.activeTarget.appName || app);

      if (sameTargetFastPath) {
        if (app && !run.activeTarget.appName) {
          run.activeTarget = { ...run.activeTarget, appName: app };
        }
        resolvedBounds = run.lastBounds;
      } else if (pid || windowId || app) {
        const resolved = await targetResolver.resolveTargetFromDiscovery({
          pid,
          windowId,
          app,
          forceRefresh: tool === 'launch_app',
        });
        if (resolved) {
          resolvedBounds = resolved.bounds;
          applyTargetToRun(
            run,
            {
              pid: resolved.pid,
              windowId: resolved.windowId,
              appName: resolved.appName || app || run.activeTarget?.appName || '',
            },
            resolved.bounds,
            { invalidateOnChange: true },
          );
        }
      }
      if (incomingScreenshotSize) {
        run.lastScreenshotSize = incomingScreenshotSize;
      }

      const hasMultiStepSequence =
        phase === 'start' && Array.isArray(cursorSteps) && cursorSteps.length > 1;
      const hasLookupStepSequence =
        phase === 'start' &&
        Array.isArray(cursorSteps) &&
        cursorSteps.length > 0 &&
        cursorSteps.some((st) => st && (st.x === null || st.x === undefined || st.y === null || st.y === undefined));
      const hasSequence = hasMultiStepSequence || hasLookupStepSequence;

      if (cursor && !hasMultiStepSequence) {
        const normalized = await cursorEngine.resolveAndNormalizeCursor(run, cursor, {
          initialBounds: resolvedBounds,
        });
        if (normalized) {
          run.lastCursor = normalized;
          cursorEngine.emitCursorForRun(run, normalized, { pid, windowId });
        }
      }

      if (tool) {
        run.actionTool = tool;
        run.actionApp = run.activeTarget?.appName || app || '';
        run.actionLabel = formatActionLabel(tool, run.actionApp);
        activityStore.recordActivityLog({
          runKey: run.runKey,
          tool,
          app: run.actionApp,
          session: run.session || cleanSession,
          conversationId: run.conversationId,
          pid: run.activeTarget?.pid || pid || null,
          windowId: run.activeTarget?.windowId || windowId || null,
          phase,
          ended: false,
          source,
          isError,
          errorCode,
          durationMs,
          foreground,
          stepSpec,
          now,
        });
      }

      scheduleRunExpiry(run);

      const s = settingsStore.get();
      const virtualCursorEnabled = s.pipVirtualCursor !== false;

      // Keep active conversation fresh before gating cursor/SSE/display so fast tab switches stay isolated.
      await targetResolver.refreshConversationIfStale();

      const activeConv = targetResolver.getActiveConversation();
      const convMatched = isRunMatchesConversation(run, activeConv);

      // P1-3: Even when autoPip is disabled or floating PiP was dismissed, Aux Pane & /viewer still need
      // live `agentTarget` (via conversation-scoped SSE `pip`) and animated virtual cursor waypoints.
      // P2-9: Lazily spawn the helper (WITHOUT showing PiP) when Double-Esc pause is enabled so global
      // Double-Esc works reliably even when autoPip === false or the action runs inside a Virtual Display.
      if (!s.autoPip || run.dismissed) {
        if (platform === 'darwin' && s.doubleEscPause !== false) {
          helperController.ensureCoopMonitorHelper();
        }
        if (convMatched) {
          emitLiveEvent('pip', getStatus());
          if (hasSequence && virtualCursorEnabled) {
            cursorEngine.startCursorSequence(run, cursorSteps);
          }
        }
        return {
          autoPopped: false,
          reason: !s.autoPip ? 'auto_pip_disabled' : 'dismissed_for_run',
          runKey: run.runKey,
        };
      }

      // Conversation isolation: if the user switched to another conversation, track in background without popping!
      if (!isRunEligibleForConversation(run, activeConv)) {
        if (platform === 'darwin' && s.doubleEscPause !== false) {
          helperController.ensureCoopMonitorHelper();
        }
        return {
          autoPopped: false,
          reason: 'background_conversation',
          runKey: run.runKey,
          conversationId: run.conversationId,
          boundBy: run.conversationBoundBy,
        };
      }

      // If another run inside the SAME conversation currently has higher priority (e.g. actively in-flight),
      // keep that run displayed instead of ping-ponging back to a just-finished sibling run.
      const best = selectBestRun(activeConv);
      if (best && best.runKey !== run.runKey) {
        await reconcileDisplay();
        return {
          autoPopped: false,
          reason: 'superseded_by_active_run',
          runKey: run.runKey,
          conversationId: run.conversationId,
          boundBy: run.conversationBoundBy,
        };
      }

      const effectiveBounds = resolvedBounds || run.lastBounds || null;
      const expectedSnapshot = buildPanelDisplaySpec(run, s, effectiveBounds);
      const matchesDisplayed = () =>
        displayedRunKey === run.runKey && helperController.matchesDisplayedCore(expectedSnapshot);

      let prefetchedAnchorRect = undefined;
      if (matchesDisplayed()) {
        const preAnchorEpoch = displayEpoch;
        prefetchedAnchorRect = await targetResolver.resolveAnchorBounds();
        if (destroyed) return { autoPopped: false };
        const latestConv = targetResolver.getActiveConversation();
        if (
          runs.get(run.runKey) !== run ||
          run.dismissed ||
          !isRunEligibleForConversation(run, latestConv) ||
          (displayEpoch !== preAnchorEpoch && !helperController.isVisible())
        ) {
          return {
            autoPopped: false,
            reason: run.dismissed
              ? 'dismissed_for_run'
              : !isRunEligibleForConversation(run, latestConv)
                ? 'background_conversation'
                : 'superseded',
            runKey: run.runKey,
            conversationId: run.conversationId,
            boundBy: run.conversationBoundBy,
          };
        }
        const alreadyShowingUnchanged =
          matchesDisplayed() &&
          anchorRectsEqual(helperController.getLastShownSnapshot()?.anchorRect, prefetchedAnchorRect);
        if (alreadyShowingUnchanged) {
          syncRunCursorDisplay(run, { cursor, cursorSteps, hasSequence, virtualCursorEnabled });
          emitLiveEvent('pip', getStatus());
          return {
            autoPopped: true,
            shown: true,
            deduped: true,
            mode: 'native-nspanel',
            dims: expectedSnapshot.dims,
            anchorRect: prefetchedAnchorRect,
            runKey: run.runKey,
            conversationId: run.conversationId,
            boundBy: run.conversationBoundBy,
          };
        }
      }

      const res = await displayRun(run, {
        manual: false,
        resolvedBounds,
        resolvedAnchorRect: prefetchedAnchorRect,
      });
      syncRunCursorDisplay(run, { cursor, cursorSteps, hasSequence, virtualCursorEnabled });
      return {
        autoPopped: Boolean(res.shown),
        conversationId: run.conversationId,
        boundBy: run.conversationBoundBy,
        ...res,
      };
    });
  }

  function hasActiveRuns() {
    return runs.size > 0;
  }

  function hasActiveAgentRun() {
    for (const r of runs.values()) {
      if (!r.actionEnded && !r.manual && r.source !== 'coop') return true;
    }
    return false;
  }

  function getStatus({ conversationId = null } = {}) {
    const s = settingsStore.get();
    const activeConv = targetResolver.getActiveConversation();
    const queryConv =
      conversationId !== null && conversationId !== undefined && String(conversationId).trim() !== ''
        ? String(conversationId).trim()
        : activeConv;

    const scopedRun =
      (conversationId
        ? selectBestRun(queryConv, { includeAutoDisabled: true, includeDismissed: true })
        : runs.get(displayedRunKey) || selectBestRun(queryConv, { includeAutoDisabled: true, includeDismissed: true })) ||
      null;

    const activeRuns = [...runs.values()].map((r) => ({
      runKey: r.runKey,
      session: r.session,
      conversationId: r.conversationId,
      conversationBoundBy: r.conversationBoundBy || 'none',
      appName: r.activeTarget?.appName || r.actionApp || '',
      pid: r.activeTarget?.pid || null,
      windowId: r.activeTarget?.windowId || null,
      inflightCount: isRunInflight(r) ? r.inflightCount : 0,
      ended: r.actionEnded,
      dismissed: r.dismissed,
    }));

    return {
      supported: platform === 'darwin',
      autoPip: s.autoPip,
      corner: s.pipCorner,
      size: s.pipSize,
      autoHideSec: s.pipAutoHideSec,
      visible: helperController.isVisible(),
      expanded: helperController.isExpanded(),
      pinned: helperController.isPinned(),
      virtualCursorEnabled: s.pipVirtualCursor !== false,
      activeConversationId: activeConv,
      displayedRunKey,
      activeTarget: scopedRun?.activeTarget || null,
      activeTargetBounds: scopedRun?.lastBounds
        ? { width: Math.round(scopedRun.lastBounds.width), height: Math.round(scopedRun.lastBounds.height) }
        : null,
      cursor: s.pipVirtualCursor !== false ? scopedRun?.lastCursor || null : null,
      actionLabel: scopedRun?.actionLabel || '',
      actionTool: scopedRun?.actionTool || '',
      actionApp: scopedRun?.actionApp || '',
      actionEnded: Boolean(scopedRun?.actionEnded),
      inflightCount: scopedRun && isRunInflight(scopedRun) ? scopedRun.inflightCount : 0,
      lastActivityAt,
      lastDirectActivityAt,
      recentActivityCount: activityStore.getCount(),
      activeRuns,
      streamMode: helperController.getStreamMode(),
      nativeScreenCaptureAccess: binaryController.getNativeScreenCaptureAccess(),
      globalMonitorAvailable: helperController.getGlobalMonitorAvailable(),
      helperReady: Boolean(binaryController.getHelperBin() && helperController.isProcAlive()),
      error: binaryController.getCompileError() || null,
    };
  }

  function destroy() {
    destroyed = true;
    activityStore.destroy();
    helperController.failAllFrameGrabs();
    const wasRecording = recordingController.destroy();
    for (const run of runs.values()) {
      clearRunTimer(run);
      cursorEngine.cancelCursorSequence(run);
    }
    runs.clear();
    displayedRunKey = '';
    return helperController.destroyHelperProcess({ wasRecording });
  }

  function syncConfig() {
    if (destroyed || !helperController.isProcAlive()) return false;
    const s = settingsStore.get();
    if (s.pipVirtualCursor === false) {
      for (const run of runs.values()) {
        cursorEngine.cancelCursorSequence(run);
      }
    }
    return helperController.syncHelperConfig(s);
  }

  function refreshTargetStream({ pid = null, windowId = null, bounds = null } = {}) {
    if (destroyed || platform !== 'darwin') {
      return { refreshed: false, reason: 'unavailable' };
    }
    const numPid = Number(pid);
    const numWid = Number(windowId);
    const hasPid = Number.isInteger(numPid) && numPid > 0;
    const hasWid = Number.isInteger(numWid) && numWid > 0;

    if (bounds && Number(bounds.width) > 40 && Number(bounds.height) > 40) {
      const normalizedBounds = {
        x: Number.isFinite(Number(bounds.x)) ? Math.round(Number(bounds.x)) : 0,
        y: Number.isFinite(Number(bounds.y)) ? Math.round(Number(bounds.y)) : 0,
        width: Math.round(Number(bounds.width)),
        height: Math.round(Number(bounds.height)),
      };
      for (const run of runs.values()) {
        const matchesWid = hasWid && run.activeTarget?.windowId === numWid;
        const matchesPid = !hasWid && hasPid && run.activeTarget?.pid === numPid;
        if (matchesWid || matchesPid) {
          if (boundsDimensionsDiffer(normalizedBounds, run.lastBounds)) {
            run.lastScreenshotSize = null;
          }
          run.lastBounds = normalizedBounds;
        }
      }
    }

    if (!helperController.isProcRunning() || (!helperController.isVisible() && !recordingController.isRecordingBusy())) {
      return { refreshed: false, reason: 'helper_idle' };
    }

    const curRun = runs.get(displayedRunKey) || null;
    const recTarget = recordingController.getRecordingTarget();
    const activeWid = curRun?.activeTarget?.windowId || recTarget.windowId || 0;
    const activePid = curRun?.activeTarget?.pid || recTarget.pid || 0;
    if (hasWid && activeWid && numWid !== activeWid) {
      return { refreshed: false, reason: 'target_mismatch' };
    }
    if (!hasWid && hasPid && activePid && numPid !== activePid) {
      return { refreshed: false, reason: 'target_mismatch' };
    }

    const targetWid = hasWid ? numWid : activeWid;
    const ok = helperController.sendHelper({
      cmd: 'refreshStream',
      windowId: targetWid || 0,
      forceRebuild: true,
    });
    return { refreshed: ok, windowId: targetWid || 0 };
  }

  return {
    show,
    hide,
    setExpanded: helperController.setExpanded,
    setPinned: helperController.setPinned,
    reportActivity,
    recordGuardrailAudit: activityStore.recordGuardrailAudit,
    getActivityLog: activityStore.getActivityLog,
    clearActivityLog: activityStore.clearActivityLog,
    getThumbnail: activityStore.getThumbnail,
    grabNativeFrame: helperController.grabNativeFrame,
    startRecording: recordingController.startRecording,
    stopRecording: recordingController.stopRecording,
    getRecordingStatus: recordingController.getRecordingStatus,
    getRecordingDir: recordingController.getRecordingDir,
    setActiveConversation,
    hasActiveRuns,
    hasActiveAgentRun,
    syncConfig,
    syncCoopConfig: helperController.syncCoopConfig,
    showAnnotations: helperController.showAnnotations,
    clearAnnotations: helperController.clearAnnotations,
    refreshTargetStream,
    prewarmBinaryAsync: binaryController.prewarmBinaryAsync,
    probeNativeScreenCaptureAccess: binaryController.probeNativeScreenCaptureAccess,
    probeNativeScreenCaptureAccessAsync: binaryController.probeNativeScreenCaptureAccessAsync,
    requestNativeScreenCaptureAccess: helperController.requestNativeScreenCaptureAccess,
    requestNativeScreenCaptureAccessAsync: helperController.requestNativeScreenCaptureAccessAsync,
    getStatus,
    destroy,
  };
}

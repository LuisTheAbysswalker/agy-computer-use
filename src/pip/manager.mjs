// Cross-platform Always-on-Top Floating PiP Controller, Multi-Session Isolation & In-Flight Lifecycle (`src/pip/manager.mjs`).

import { spawn } from 'node:child_process';
import { NdjsonLineFramer } from '../shared/ndjson.mjs';
import { terminateChildProcess } from '../shared/process.mjs';
import { resolvePluginDataDir } from '../shared/settings.mjs';
import {
  createActivityStore,
  DEFAULT_THUMBNAIL_MIN_INTERVAL_MS,
  formatActionLabel,
  MAX_FILMSTRIP,
} from './activity-store.mjs';
import { buildAppMatchTokens } from './app-match.mjs';
import { boundsDimensionsDiffer, createCursorEngine, normalizeSizePair } from './cursor-engine.mjs';
import {
  buildRecordingFilename,
  computePipDimensions,
  createMacHelperBinaryController,
  ensureMacPipBinary,
  ensureMacPipBinaryAsync,
  resolveDefaultRecordingDir,
} from './mac-helper-build.mjs';
import { createRecordingController, DEFAULT_RECORDING_TIMEOUT_MS } from './recording-controller.mjs';

export {
  buildRecordingFilename,
  computePipDimensions,
  ensureMacPipBinary,
  ensureMacPipBinaryAsync,
  formatActionLabel,
  MAX_FILMSTRIP,
  resolveDefaultRecordingDir,
};

const MAX_TRACKED_RUNS = 24;
const INFLIGHT_STALE_MS = 120_000;
const DEFAULT_DESTROY_GRACE_MS = 3_000;
const MIN_MID_TASK_GRACE_SEC = 30;
const DIRECT_ACTIVITY_PROTECT_MS = 60_000;
const CONV_SYNC_FRESHNESS_MS = 250;
const ANCHOR_CACHE_TTL_MS = 4_000;
const DEFAULT_TRANSCRIPT_RETRY_DELAY_MS = 80;
const DISCOVERY_MISS_COOLDOWN_MS = 1_500;

const BOUND_RANK = Object.freeze({
  none: 0,
  heuristic: 1,
  transcript: 2,
  explicit: 3,
});

export function matchWindowByTarget(windows, { pid = null, windowId = null, app = '' } = {}) {
  const list = Array.isArray(windows) ? windows : [];
  const numPid = Number(pid);
  const numWid = Number(windowId);
  if (Number.isInteger(numPid) && numPid > 0 && Number.isInteger(numWid) && numWid > 0) {
    const exact = list.find((w) => w.pid === numPid && w.windowId === numWid);
    if (exact) return exact;
  }
  if (Number.isInteger(numPid) && numPid > 0) {
    const byPid = list.find((w) => w.pid === numPid);
    if (byPid) return byPid;
  }
  if (Number.isInteger(numWid) && numWid > 0) {
    const byWid = list.find((w) => w.windowId === numWid);
    if (byWid) return byWid;
  }
  const tokens = buildAppMatchTokens(app);
  if (tokens.length > 0) {
    const exactApp = list.find((w) => {
      const a = String(w.appName || '').trim().toLowerCase();
      return tokens.includes(a);
    });
    if (exactApp) return exactApp;
    const partial = list.find((w) => {
      const a = String(w.appName || '').trim().toLowerCase();
      const t = String(w.title || '').trim().toLowerCase();
      return tokens.some((tok) => tok.length >= 2 && (a.includes(tok) || t.includes(tok)));
    });
    if (partial) return partial;
  }
  return null;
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
  let proc = null;
  let framer = null;
  let visible = false;
  let expanded = false;
  let pinned = false;
  let destroyed = false;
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

  // Per-session isolated run table so concurrent Antigravity conversations never clobber each other.
  const runs = new Map(); // runKey -> RunState
  const sessionLocks = new Map(); // lockKey -> Promise chain
  const discoveryMissAt = new Map();

  let displayedRunKey = '';
  let lastShownSnapshot = null;
  // Monotonic display epoch invalidates stale in-flight `displayRun()` awaits after hide/chat switch.
  let displayEpoch = 0;
  // Monotonic activity sequence breaks same-millisecond timestamp ties deterministically.
  let activitySeq = 0;
  // null = host conversation context unknown (unit tests / no CDP); '' = non-conversation page; '<id>' = active chat.
  let activeConversationId = null;
  let lastConversationSyncAt = 0;
  let lastActivityAt = 0;
  let lastDirectActivityAt = 0;
  let cachedAnchorRect = null;
  let cachedAnchorAt = 0;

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

  function emitLiveEvent(type, payload, opts = {}) {
    if (destroyed || typeof onEvent !== 'function') return;
    try {
      onEvent(type, payload, opts);
    } catch {
      // Never disrupt PiP lifecycle on SSE broadcast errors.
    }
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

  const binaryController = createMacHelperBinaryController({
    platform,
    dataDir,
    ensureBinary,
    isDestroyed: () => destroyed,
    isHelperAlive: () => Boolean(proc && !proc.killed),
  });

  const recordingController = createRecordingController({
    platform,
    settingsStore,
    bridge,
    recordingDir,
    recordingTimeoutMs,
    isDestroyed: () => destroyed,
    isVisible: () => visible,
    isProcAlive: () => Boolean(proc && !proc.killed),
    sendHelper,
    show: (opts) => show(opts),
    getDisplayedRun: () => runs.get(displayedRunKey) || null,
    getBestRun: () => selectBestRun(activeConversationId, { includeAutoDisabled: true, includeDismissed: true }),
    scheduleRunExpiry: (run, overrideSec) => scheduleRunExpiry(run, overrideSec),
    reconcileDisplay: () => reconcileDisplay(),
    emitLiveEvent,
  });

  const activityStore = createActivityStore({
    isDestroyed: () => destroyed,
    captureThumbnail,
    thumbnailMinIntervalMs,
    getActiveConversationId: () => activeConversationId,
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
    resolveTargetBounds: (target) => resolveTargetBounds(target),
    resolveTargetSpace: (target, run) => resolveTargetSpace(target, run),
    getDisplayedRunKey: () => displayedRunKey,
    isVisible: () => visible,
    isHelperRunning: () => Boolean(proc),
    sendHelper,
    getActiveConversationId: () => activeConversationId,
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

  function selectBestRun(convId = activeConversationId, { includeAutoDisabled = false, includeDismissed = false } = {}) {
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

  function ensureHelperProcess() {
    if (destroyed || platform !== 'darwin') return false;
    if (proc && !proc.killed && proc.exitCode === null) return true;

    if (!binaryController.getHelperBin()) {
      const built = binaryController.ensureBinarySync();
      if (!built.available) return false;
    }

    const child = spawnFn(binaryController.getHelperBin(), [], {
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    proc = child;
    const childFramer = new NdjsonLineFramer({
      onLine(line) {
        if (proc !== child) return;
        try {
          const ev = JSON.parse(line);
          if (ev.event === 'closed') {
            visible = false;
            expanded = false;
            lastShownSnapshot = null;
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
            sendHelper({
              cmd: 'coopConfig',
              doubleEscPause: coopConfigState.doubleEscPause,
              humanOverrideOnMouseMove: coopConfigState.humanOverrideOnMouseMove,
              mainDisplayActionActive: coopConfigState.mainDisplayActionActive,
            });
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
            recordingController.handleRecordingHelperEvent(ev);
          } else if (ev.event === 'frameGrabbed') {
            const reqId = typeof ev.reqId === 'string' ? ev.reqId : '';
            const waiter = reqId ? pendingFrameGrabs.get(reqId) : null;
            if (waiter) {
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
      },
    });
    framer = childFramer;

    child.stdin?.on('error', () => {
      // Handled via exit/error events; avoids uncaught EPIPE crashes when helper exits mid-write.
    });
    child.stdout?.on('data', (chunk) => {
      if (proc !== child) return;
      childFramer.push(chunk);
    });
    child.once('exit', () => {
      if (proc === child) {
        proc = null;
        framer = null;
        visible = false;
        expanded = false;
        globalMonitorAvailable = null;
        lastShownSnapshot = null;
        failAllFrameGrabs();
        recordingController.abortActiveRecordingOnHelperDrop('PiP helper exited during recording');
        emitLiveEvent('pip', getStatus());
      }
    });
    child.once('error', (err) => {
      if (proc === child) {
        binaryController.setCompileError(err.message);
        proc = null;
        framer = null;
        visible = false;
        expanded = false;
        globalMonitorAvailable = null;
        lastShownSnapshot = null;
        failAllFrameGrabs();
        recordingController.abortActiveRecordingOnHelperDrop(`PiP helper error: ${err.message}`);
        emitLiveEvent('pip', getStatus());
      }
    });
    return true;
  }

  function hideHelperOnly() {
    displayEpoch += 1;
    if (proc && visible) {
      sendHelper({ cmd: 'hide', userDismissed: false });
    }
    visible = false;
    expanded = false;
    displayedRunKey = '';
    lastShownSnapshot = null;
    emitLiveEvent('pip', getStatus());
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
      if ((displayedRunKey === run.runKey && expanded) || isRecordingProtected) {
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

  async function resolveLiveConversationId({ reconcileOnChange = true } = {}) {
    if (typeof getActiveConversationId !== 'function') return null;
    try {
      const convId = await getActiveConversationId();
      if (typeof convId === 'string') {
        const changed = convId !== activeConversationId;
        activeConversationId = convId;
        lastConversationSyncAt = Date.now();
        if (changed && reconcileOnChange && (visible || runs.size > 0)) {
          displayEpoch += 1;
          await reconcileDisplay();
        }
        return convId;
      }
      return null;
    } catch {
      return null;
    }
  }

  async function lookupTranscriptConversation(query, { allowRetry = false } = {}) {
    if (typeof resolveCallerConversation !== 'function') return '';
    try {
      const first = String((await resolveCallerConversation(query)) || '').trim();
      if (first) return first;
      if (allowRetry && transcriptRetryDelayMs > 0 && !destroyed) {
        await new Promise((r) => setTimeout(r, transcriptRetryDelayMs));
        if (destroyed) return '';
        return String((await resolveCallerConversation(query)) || '').trim();
      }
      return '';
    } catch {
      return '';
    }
  }

  async function listWindowsFromDiscovery({ force = false } = {}) {
    if (!discovery) return [];
    if (typeof discovery.listWindowsOnly === 'function') {
      const snap = await discovery.listWindowsOnly({ force });
      return Array.isArray(snap?.windows) ? snap.windows : [];
    }
    if (typeof discovery.getSnapshot === 'function') {
      const snap = await discovery.getSnapshot({ force });
      return Array.isArray(snap?.windows) ? snap.windows : [];
    }
    return [];
  }

  async function resolveTargetFromDiscovery({ pid = null, windowId = null, app = '', forceRefresh = false } = {}) {
    const numPid = Number(pid);
    const numWid = Number(windowId);
    const hasPid = Number.isInteger(numPid) && numPid > 0;
    const hasWid = Number.isInteger(numWid) && numWid > 0;
    const cleanApp = String(app || '').trim();

    if (discovery && (hasPid || hasWid || cleanApp)) {
      const missKey = `${hasPid ? numPid : 0}:${hasWid ? numWid : 0}:${cleanApp.toLowerCase()}`;
      try {
        let windows = await listWindowsFromDiscovery({ force: forceRefresh });
        let hit = matchWindowByTarget(windows, {
          pid: hasPid ? numPid : null,
          windowId: hasWid ? numWid : null,
          app: cleanApp,
        });
        if (!hit && !forceRefresh) {
          const now = Date.now();
          const prevMiss = discoveryMissAt.get(missKey) || 0;
          if (now - prevMiss >= DISCOVERY_MISS_COOLDOWN_MS) {
            windows = await listWindowsFromDiscovery({ force: true });
            hit = matchWindowByTarget(windows, {
              pid: hasPid ? numPid : null,
              windowId: hasWid ? numWid : null,
              app: cleanApp,
            });
            if (!hit) {
              if (discoveryMissAt.size >= 32) {
                const oldest = discoveryMissAt.keys().next().value;
                if (oldest !== undefined) discoveryMissAt.delete(oldest);
              }
              discoveryMissAt.set(missKey, Date.now());
            }
          }
        }
        if (hit) {
          discoveryMissAt.delete(missKey);
          return {
            pid: hit.pid,
            windowId: hit.windowId,
            appName: hit.appName || cleanApp,
            bounds: hit.bounds || null,
          };
        }
      } catch {
        // Fall through to explicit target fields below.
      }
    }

    if (hasPid && hasWid) {
      return { pid: numPid, windowId: numWid, appName: cleanApp, bounds: null };
    }
    if (hasPid) {
      return { pid: numPid, windowId: null, appName: cleanApp, bounds: null };
    }
    return null;
  }

  async function resolveTargetBounds(target) {
    if (!target?.pid || !discovery) return null;
    try {
      let windows = await listWindowsFromDiscovery({ force: false });
      let hit = matchWindowByTarget(windows, { pid: target.pid, windowId: target.windowId });
      if (!hit) {
        windows = await listWindowsFromDiscovery({ force: true });
        hit = matchWindowByTarget(windows, { pid: target.pid, windowId: target.windowId });
      }
      if (hit && !target.windowId && hit.windowId) {
        target.windowId = hit.windowId;
        if (hit.appName) target.appName = hit.appName;
      }
      return hit?.bounds || null;
    } catch {
      return null;
    }
  }

  async function resolveTargetSpace(target, run = null) {
    let windowBounds = run?.lastBounds || null;
    let screenshotSize = normalizeSizePair(run?.lastScreenshotSize);

    if (target?.pid && !target?.windowId && discovery) {
      const discoveredBounds = await resolveTargetBounds(target);
      if (discoveredBounds && !windowBounds) {
        windowBounds = discoveredBounds;
      }
    }

    if (typeof resolveCoordinateSpace === 'function' && target?.pid && target?.windowId) {
      try {
        const space = await resolveCoordinateSpace({
          pid: target.pid,
          windowId: target.windowId,
        });
        if (space && typeof space === 'object') {
          const wb = space.windowBounds;
          if (
            wb &&
            Number.isFinite(Number(wb.width)) &&
            Number(wb.width) >= 16 &&
            Number.isFinite(Number(wb.height)) &&
            Number(wb.height) >= 16
          ) {
            windowBounds = {
              x: Number(wb.x || 0),
              y: Number(wb.y || 0),
              width: Number(wb.width),
              height: Number(wb.height),
            };
          }
          const nextShot = normalizeSizePair(space.screenshotSize);
          if (nextShot) {
            screenshotSize = nextShot;
          }
        }
      } catch {
        // Fall back to resolveTargetBounds / cached bounds below.
      }
    }

    if (!windowBounds) {
      windowBounds = await resolveTargetBounds(target);
    }
    if (run) {
      const sameTarget =
        !target ||
        (run.activeTarget?.pid === target.pid && run.activeTarget?.windowId === target.windowId);
      if (sameTarget) {
        if (windowBounds) run.lastBounds = windowBounds;
        if (screenshotSize) run.lastScreenshotSize = screenshotSize;
      }
    }
    return { windowBounds, screenshotSize };
  }

  async function resolveAnchorBounds({ force = false } = {}) {
    if (typeof getAnchorBounds !== 'function') return null;
    const now = Date.now();
    if (!force && anchorCacheTtlMs > 0 && cachedAnchorRect && now - cachedAnchorAt < anchorCacheTtlMs) {
      return cachedAnchorRect;
    }
    try {
      const rect = await getAnchorBounds();
      if (
        rect &&
        typeof rect === 'object' &&
        Number.isFinite(rect.x) &&
        Number.isFinite(rect.y) &&
        Number.isFinite(rect.width) &&
        Number.isFinite(rect.height) &&
        rect.width >= 260 &&
        rect.height >= 180
      ) {
        const normalized = {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        };
        cachedAnchorRect = normalized;
        cachedAnchorAt = Date.now();
        return normalized;
      }
      cachedAnchorRect = null;
      cachedAnchorAt = 0;
      return null;
    } catch {
      return null;
    }
  }

  function anchorRectsEqual(a, b) {
    if (a === b) return true;
    if (!a || !b) return false;
    return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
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
        !isRunEligibleForConversation(run, activeConversationId));

    const prewarm = binaryController.getPrewarmPromise();
    if (platform === 'darwin' && !binaryController.getHelperBin() && prewarm) {
      await prewarm;
      if (isStaleDisplay()) {
        restoreDisplayedRunKey();
        return { shown: false, reason: 'superseded', runKey: run.runKey };
      }
    }

    if (platform === 'darwin' && ensureHelperProcess()) {
      const [bounds, anchorRect] = await Promise.all([
        resolvedBounds
          ? Promise.resolve(resolvedBounds)
          : run.lastBounds
            ? Promise.resolve(run.lastBounds)
            : resolveTargetBounds(run.activeTarget),
        resolvedAnchorRect !== undefined
          ? Promise.resolve(resolvedAnchorRect)
          : resolveAnchorBounds({ force: manual }),
      ]);
      if (isStaleDisplay()) {
        restoreDisplayedRunKey();
        return { shown: false, reason: 'superseded', runKey: run.runKey };
      }
      if (bounds) run.lastBounds = bounds;
      const dims = computePipDimensions(s.pipSize, bounds);
      const isAutoFps = s.defaultFps === 'auto' || Number(s.defaultFps) === 0;
      const showPayload = {
        cmd: 'show',
        url,
        windowId: run.activeTarget?.windowId || 0,
        fps: isAutoFps ? 60 : Number(s.defaultFps) || 30,
        autoFps: isAutoFps,
        onlyWhenHostActive: s.pipOnlyWhenHostActive !== false,
        virtualCursor: s.pipVirtualCursor !== false,
        pinned,
        hostBundleId: 'com.google.antigravity',
        corner: s.pipCorner,
        sizePreset: s.pipSize,
        width: dims.width,
        height: dims.height,
        anchorRect,
      };
      if (bounds && Number(bounds.width) > 40 && Number(bounds.height) > 40) {
        showPayload.sourceWidth = Math.round(bounds.width);
        showPayload.sourceHeight = Math.round(bounds.height);
      }
      if (!sendHelper(showPayload)) {
        restoreDisplayedRunKey();
        return { shown: false, reason: 'helper_write_failed', runKey: run.runKey };
      }
      visible = true;
      lastShownSnapshot = {
        runKey: run.runKey,
        pid: run.activeTarget?.pid || null,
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
      return { shown: true, mode: 'native-nspanel', dims, anchorRect, runKey: run.runKey };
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
    const nextRun = selectBestRun(activeConversationId);
    if (!nextRun) {
      if (visible) {
        if (recordingController.isRecordingBusy()) {
          // Never hide helper or tear down SCStream while a recording is starting/active/stopping.
          return { visible: true, displayedRunKey, reason: 'recording_active' };
        }
        hideHelperOnly();
      } else {
        displayEpoch += 1;
        displayedRunKey = '';
      }
      return { visible: false, displayedRunKey: '' };
    }
    // If already showing the exact same run and visible, no need to re-animate unless switching runs.
    if (visible && displayedRunKey === nextRun.runKey) {
      return { visible: true, displayedRunKey };
    }
    if (visible && recordingController.isRecordingBusy()) {
      return { visible: true, displayedRunKey, reason: 'recording_active' };
    }
    const res = await displayRun(nextRun, { manual: nextRun.manual });
    return { visible: Boolean(res.shown && res.mode === 'native-nspanel'), displayedRunKey, ...res };
  }

  async function setActiveConversation(nextConvId) {
    const normalized =
      nextConvId === null || nextConvId === undefined ? null : String(nextConvId).trim();
    lastConversationSyncAt = Date.now();
    if (normalized === activeConversationId) {
      return { changed: false, conversationId: activeConversationId, displayedRunKey };
    }
    activeConversationId = normalized;
    cachedAnchorAt = 0;
    let rec = { visible };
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
      conversationId: activeConversationId || '',
    });
    return {
      changed: true,
      conversationId: activeConversationId,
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
        if (
          typeof getActiveConversationId === 'function' &&
          Date.now() - lastConversationSyncAt > CONV_SYNC_FRESHNESS_MS
        ) {
          await resolveLiveConversationId({ reconcileOnChange: false });
          if (destroyed) return { shown: false, reason: 'destroyed' };
        }
        if (activeConversationId !== null && explicitConv !== activeConversationId) {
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
      const cur = runs.get(displayedRunKey) || selectBestRun(activeConversationId);
      if (!cur) return { shown: false, reason: 'no_active_run' };
      return displayRun(cur, { manual: false });
    }

    let boundConvId = '';
    if (explicitConv) {
      if (
        typeof getActiveConversationId === 'function' &&
        Date.now() - lastConversationSyncAt > CONV_SYNC_FRESHNESS_MS
      ) {
        await resolveLiveConversationId({ reconcileOnChange: false });
        if (destroyed) return { shown: false, reason: 'destroyed' };
      }
      boundConvId = explicitConv;
    } else {
      const liveConv = await resolveLiveConversationId({ reconcileOnChange: false });
      if (destroyed) return { shown: false, reason: 'destroyed' };
      boundConvId = typeof liveConv === 'string' ? liveConv : activeConversationId || '';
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
      const resolved = await resolveTargetFromDiscovery({ pid, windowId, app: appName });
      if (destroyed) return { shown: false, reason: 'destroyed' };
      if (resolved) {
        const changed =
          !target || target.pid !== resolved.pid || target.windowId !== resolved.windowId;
        target = {
          pid: resolved.pid,
          windowId: resolved.windowId,
          appName: resolved.appName || appName || target?.appName || '',
        };
        resolvedBounds = resolved.bounds;
        if (changed) {
          if (typeof discovery?.invalidateWindows === 'function') discovery.invalidateWindows();
          else discovery?.invalidate?.();
        }
      }
    } else if (!target && discovery) {
      try {
        const snap = await discovery.getSnapshot();
        if (destroyed) return { shown: false, reason: 'destroyed' };
        const pick =
          (snap?.recommendedTarget &&
            snap.windows?.find(
              (w) =>
                w.pid === snap.recommendedTarget.pid &&
                w.windowId === snap.recommendedTarget.windowId,
            )) ||
          snap?.windows?.[0] ||
          null;
        if (pick && pick.pid && pick.windowId) {
          target = {
            pid: pick.pid,
            windowId: pick.windowId,
            appName: pick.appName || pick.title || '',
          };
          resolvedBounds = pick.bounds || null;
        }
      } catch {
        // Non-fatal; frontend pollState will still pick a window if discovery recovers.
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
      run = {
        runKey: nextKey,
        session: '',
        conversationId: boundConvId,
        conversationBoundBy: boundBy,
        activeTarget: target,
        lastBounds: resolvedBounds || null,
        lastScreenshotSize: null,
        actionLabel: '',
        actionTool: '',
        actionApp: target?.appName || '',
        actionEnded: false,
        inflightCount: 0,
        lastInflightStartAt: 0,
        lastActivityAt: Date.now(),
        lastActivitySeq: ++activitySeq,
        lastDirectActivityAt,
        source: isCoopAttention ? 'coop' : 'manual',
        dismissed: false,
        auxFallbackOpened: false,
        expireTimer: null,
        manual: !isCoopAttention,
      };
      runs.set(nextKey, run);
      trimRunCapacity();
    } else {
      const targetChanged = Boolean(
        target && (target.pid !== run.activeTarget?.pid || target.windowId !== run.activeTarget?.windowId),
      );
      const boundsResized = Boolean(resolvedBounds && boundsDimensionsDiffer(resolvedBounds, run.lastBounds));
      if (target) {
        run.activeTarget = target;
      }
      if (resolvedBounds) {
        run.lastBounds = resolvedBounds;
      } else if (targetChanged) {
        run.lastBounds = null;
      }
      if (targetChanged || boundsResized) {
        run.lastScreenshotSize = null;
      }
      if (explicitConv) run.conversationBoundBy = 'explicit';
      run.actionApp = target?.appName || run.actionApp;
      run.dismissed = false;
      run.auxFallbackOpened = false;
      run.lastActivityAt = Date.now();
      run.lastActivitySeq = ++activitySeq;
      if (!isCoopAttention) {
        clearRunTimer(run);
      }
    }

    if (isCoopAttention) {
      if (reusedAgentRun) {
        scheduleRunExpiry(run);
      } else {
        const coopHideSec = Math.max(12, Number(settingsStore.get().pipAutoHideSec || 12));
        scheduleRunExpiry(run, coopHideSec);
      }
    }

    // Conversation isolation: explicit background conversation registers/updates its run silently without stealing focus.
    if (explicitConv && !isRunEligibleForConversation(run, activeConversationId)) {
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
    if (proc) {
      sendHelper({ cmd: 'hide', userDismissed: Boolean(userDismissed) });
    }
    visible = false;
    expanded = false;
    displayedRunKey = '';
    lastShownSnapshot = null;
    emitLiveEvent('pip', getStatus());
    return { hidden: true };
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
    if (matches.length > 1 && activeConversationId) {
      return matches.find((r) => r.conversationId === activeConversationId) || matches[0];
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
      if (!strongConvId && !isPassive && !skipCursorTranscriptLookup && typeof resolveCallerConversation === 'function') {
        const allowRetry =
          !isEnd &&
          phase !== 'cursor' &&
          (!preExisting || BOUND_RANK[preExisting.conversationBoundBy || 'none'] < BOUND_RANK.transcript);
        const transcriptConv = await lookupTranscriptConversation(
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
        const liveConv = activeConversationId !== null ? activeConversationId : await resolveLiveConversationId();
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
          if (visible && displayedRunKey === run.runKey && platform === 'darwin' && proc) {
            // Refresh PiP badge immediately to show completion while preserving portrait/landscape dimensions.
            const url = buildPipUrl(run.activeTarget, { includeTarget: false });
            const s = settingsStore.get();
            const dims = computePipDimensions(s.pipSize, run.lastBounds || null);
            const endPayload = {
              cmd: 'show',
              url,
              windowId: run.activeTarget?.windowId || 0,
              onlyWhenHostActive: s.pipOnlyWhenHostActive !== false,
              virtualCursor: s.pipVirtualCursor !== false,
              pinned,
              corner: s.pipCorner,
              width: dims.width,
              height: dims.height,
            };
            if (run.lastBounds && Number(run.lastBounds.width) > 40 && Number(run.lastBounds.height) > 40) {
              endPayload.sourceWidth = Math.round(run.lastBounds.width);
              endPayload.sourceHeight = Math.round(run.lastBounds.height);
            }
            sendHelper(endPayload);
          }
        }
        return { autoPopped: false, ended: true, runKey: run?.runKey || runKey };
      }

      if (!run) {
        // Bind brand-new run to strong attribution (explicit/transcript) if available; else fall back to active tab.
        let boundConvId = strongConvId;
        let boundBy = strongBoundBy;
        if (!boundConvId) {
          const liveConv = await resolveLiveConversationId();
          boundConvId = typeof liveConv === 'string' ? liveConv : activeConversationId || '';
          boundBy = boundConvId ? 'heuristic' : 'none';
        }
        run = {
          runKey,
          session: cleanSession,
          conversationId: boundConvId,
          conversationBoundBy: boundBy,
          activeTarget: null,
          lastBounds: null,
          lastScreenshotSize: null,
          actionLabel: '',
          actionTool: '',
          actionApp: '',
          actionEnded: false,
          inflightCount: 0,
          lastInflightStartAt: 0,
          lastActivityAt: now,
          lastActivitySeq: ++activitySeq,
          lastDirectActivityAt: isPassive ? 0 : now,
          source: isPassive ? 'passive' : 'mcp',
          dismissed: false,
          auxFallbackOpened: false,
          expireTimer: null,
          manual: false,
        };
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
              if (lastShownSnapshot && lastShownSnapshot.runKey === run.runKey) {
                lastShownSnapshot.runKey = scopedKey;
              }
              run.runKey = scopedKey;
              runs.set(scopedKey, run);
            }
          }
          if (
            prevConv &&
            prevConv !== strongConvId &&
            displayedRunKey === run.runKey &&
            !isRunEligibleForConversation(run, activeConversationId)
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
        const resolved = await resolveTargetFromDiscovery({
          pid,
          windowId,
          app,
          forceRefresh: tool === 'launch_app',
        });
        if (resolved) {
          const changed =
            !run.activeTarget ||
            run.activeTarget.pid !== resolved.pid ||
            run.activeTarget.windowId !== resolved.windowId;
          const boundsResized = Boolean(resolved.bounds && boundsDimensionsDiffer(resolved.bounds, run.lastBounds));
          run.activeTarget = {
            pid: resolved.pid,
            windowId: resolved.windowId,
            appName: resolved.appName || app || run.activeTarget?.appName || '',
          };
          resolvedBounds = resolved.bounds;
          if (resolved.bounds) {
            run.lastBounds = resolved.bounds;
          } else if (changed) {
            run.lastBounds = null;
          }
          if (changed || boundsResized) {
            run.lastScreenshotSize = null;
          }
          if (changed) {
            if (typeof discovery?.invalidateWindows === 'function') discovery.invalidateWindows();
            else discovery?.invalidate?.();
          }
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

      // Keep active conversation fresh before gating cursor/SSE/display so fast tab switches stay isolated.
      if (typeof getActiveConversationId === 'function' && Date.now() - lastConversationSyncAt > CONV_SYNC_FRESHNESS_MS) {
        await resolveLiveConversationId();
      }

      const convMatched = isRunMatchesConversation(run, activeConversationId);

      // P1-3: Even when autoPip is disabled or floating PiP was dismissed, Aux Pane & /viewer still need
      // live `agentTarget` (via conversation-scoped SSE `pip`) and animated virtual cursor waypoints.
      // P2-9: Lazily spawn the helper (WITHOUT showing PiP) when Double-Esc pause is enabled so global
      // Double-Esc works reliably even when autoPip === false or the action runs inside a Virtual Display.
      if (!s.autoPip || run.dismissed) {
        if (platform === 'darwin' && s.doubleEscPause !== false) {
          ensureCoopMonitorHelper();
        }
        if (convMatched) {
          emitLiveEvent('pip', getStatus());
          if ((hasMultiStepSequence || hasLookupStepSequence) && s.pipVirtualCursor !== false) {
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
      if (!isRunEligibleForConversation(run, activeConversationId)) {
        if (platform === 'darwin' && s.doubleEscPause !== false) {
          ensureCoopMonitorHelper();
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
      const best = selectBestRun(activeConversationId);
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
      const effectiveDims = computePipDimensions(s.pipSize, effectiveBounds);
      const effectiveUrl = buildPipUrl(run.activeTarget, { includeTarget: false });
      const isAutoFps = s.defaultFps === 'auto' || Number(s.defaultFps) === 0;
      const effectiveFps = isAutoFps ? 60 : Number(s.defaultFps) || 30;
      const effectiveSrcW =
        effectiveBounds && Number(effectiveBounds.width) > 40 && Number(effectiveBounds.height) > 40
          ? Math.round(effectiveBounds.width)
          : 0;
      const effectiveSrcH =
        effectiveBounds && Number(effectiveBounds.width) > 40 && Number(effectiveBounds.height) > 40
          ? Math.round(effectiveBounds.height)
          : 0;
      const matchesDisplayedCore = () =>
        visible &&
        displayedRunKey === run.runKey &&
        platform === 'darwin' &&
        Boolean(proc && !proc.killed && proc.exitCode === null) &&
        Boolean(lastShownSnapshot) &&
        lastShownSnapshot.runKey === run.runKey &&
        lastShownSnapshot.pid === (run.activeTarget?.pid || null) &&
        lastShownSnapshot.windowId === (run.activeTarget?.windowId || 0) &&
        lastShownSnapshot.url === effectiveUrl &&
        lastShownSnapshot.fps === effectiveFps &&
        lastShownSnapshot.autoFps === isAutoFps &&
        lastShownSnapshot.onlyWhenHostActive === (s.pipOnlyWhenHostActive !== false) &&
        lastShownSnapshot.virtualCursor === (s.pipVirtualCursor !== false) &&
        lastShownSnapshot.pinned === pinned &&
        lastShownSnapshot.corner === s.pipCorner &&
        lastShownSnapshot.sizePreset === s.pipSize &&
        lastShownSnapshot.width === effectiveDims.width &&
        lastShownSnapshot.height === effectiveDims.height &&
        lastShownSnapshot.sourceWidth === effectiveSrcW &&
        lastShownSnapshot.sourceHeight === effectiveSrcH;

      let prefetchedAnchorRect = undefined;
      if (matchesDisplayedCore()) {
        const preAnchorEpoch = displayEpoch;
        prefetchedAnchorRect = await resolveAnchorBounds();
        if (destroyed) return { autoPopped: false };
        if (
          runs.get(run.runKey) !== run ||
          run.dismissed ||
          !isRunEligibleForConversation(run, activeConversationId) ||
          (displayEpoch !== preAnchorEpoch && !visible)
        ) {
          return {
            autoPopped: false,
            reason: run.dismissed
              ? 'dismissed_for_run'
              : !isRunEligibleForConversation(run, activeConversationId)
                ? 'background_conversation'
                : 'superseded',
            runKey: run.runKey,
            conversationId: run.conversationId,
            boundBy: run.conversationBoundBy,
          };
        }
        const alreadyShowingUnchanged =
          matchesDisplayedCore() && anchorRectsEqual(lastShownSnapshot.anchorRect, prefetchedAnchorRect);
        if (alreadyShowingUnchanged) {
          if ((hasMultiStepSequence || hasLookupStepSequence) && s.pipVirtualCursor !== false) {
            cursorEngine.startCursorSequence(run, cursorSteps);
          } else if (cursor && run.lastCursor) {
            cursorEngine.pushCursorToHelper(run);
          }
          emitLiveEvent('pip', getStatus());
          return {
            autoPopped: true,
            shown: true,
            deduped: true,
            mode: 'native-nspanel',
            dims: effectiveDims,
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
      if ((hasMultiStepSequence || hasLookupStepSequence) && s.pipVirtualCursor !== false) {
        cursorEngine.startCursorSequence(run, cursorSteps);
      } else if (cursor && run.lastCursor) {
        cursorEngine.pushCursorToHelper(run);
      }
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

  function getStatus({ conversationId = null } = {}) {
    const s = settingsStore.get();
    const queryConv =
      conversationId !== null && conversationId !== undefined && String(conversationId).trim() !== ''
        ? String(conversationId).trim()
        : activeConversationId;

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
      visible,
      expanded,
      pinned,
      virtualCursorEnabled: s.pipVirtualCursor !== false,
      activeConversationId,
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
      streamMode,
      nativeScreenCaptureAccess: binaryController.getNativeScreenCaptureAccess(),
      globalMonitorAvailable,
      helperReady: Boolean(binaryController.getHelperBin() && proc && !proc.killed),
      error: binaryController.getCompileError() || null,
    };
  }

  function grabNativeFrame({ windowId = null, maxDimension = 960, quality = 72, timeoutMs = 450 } = {}) {
    if (
      destroyed ||
      platform !== 'darwin' ||
      !proc ||
      proc.killed ||
      proc.exitCode !== null ||
      streamMode !== 'scstream'
    ) {
      return Promise.resolve(null);
    }
    const targetWid = Number(windowId);
    if (!Number.isInteger(targetWid) || targetWid <= 0) {
      return Promise.resolve(null);
    }
    const displayedWid =
      runs.get(displayedRunKey)?.activeTarget?.windowId ||
      lastShownSnapshot?.windowId ||
      recordingController.getRecordingTarget().windowId ||
      0;
    if (!displayedWid || displayedWid !== targetWid) {
      return Promise.resolve(null);
    }
    if (pendingFrameGrabs.size >= 4) {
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

  function destroy() {
    destroyed = true;
    activityStore.destroy();
    failAllFrameGrabs();
    const wasRecording = recordingController.destroy();
    for (const run of runs.values()) {
      clearRunTimer(run);
      cursorEngine.cancelCursorSequence(run);
    }
    runs.clear();
    displayedRunKey = '';
    lastShownSnapshot = null;
    visible = false;
    expanded = false;
    pinned = false;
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

  function syncConfig() {
    if (destroyed || !proc || proc.killed) return false;
    const s = settingsStore.get();
    if (s.pipVirtualCursor === false) {
      for (const run of runs.values()) {
        cursorEngine.cancelCursorSequence(run);
      }
    }
    if (lastShownSnapshot) {
      lastShownSnapshot.onlyWhenHostActive = s.pipOnlyWhenHostActive !== false;
      lastShownSnapshot.virtualCursor = s.pipVirtualCursor !== false;
    }
    sendHelper({
      cmd: 'config',
      onlyWhenHostActive: s.pipOnlyWhenHostActive !== false,
      virtualCursor: s.pipVirtualCursor !== false,
      hostBundleId: 'com.google.antigravity',
    });
    syncCoopConfig({
      doubleEscPause: s.doubleEscPause !== false,
      humanOverrideOnMouseMove: s.humanOverrideOnMouseMove === true,
    });
    return true;
  }

  function hasActiveAgentRun() {
    for (const r of runs.values()) {
      if (!r.actionEnded && !r.manual && r.source !== 'coop') return true;
    }
    return false;
  }

  function ensureCoopMonitorHelper() {
    if (destroyed || platform !== 'darwin') return false;
    const s = settingsStore.get();
    const wantDoubleEsc = s.doubleEscPause !== false;
    const wantMouseOverride = s.humanOverrideOnMouseMove === true;
    coopConfigState.doubleEscPause = wantDoubleEsc;
    coopConfigState.humanOverrideOnMouseMove = wantMouseOverride;
    if (!wantDoubleEsc && !(wantMouseOverride && coopConfigState.mainDisplayActionActive)) {
      return false;
    }
    if (proc && !proc.killed && proc.exitCode === null) {
      return true;
    }
    const prewarm = binaryController.getPrewarmPromise();
    if (!binaryController.getHelperBin() && prewarm) {
      void prewarm.then(() => {
        if (destroyed || (proc && !proc.killed && proc.exitCode === null)) return;
        const latest = settingsStore.get();
        const latestDoubleEsc = latest.doubleEscPause !== false;
        const latestMouse = latest.humanOverrideOnMouseMove === true;
        if (!latestDoubleEsc && !(latestMouse && coopConfigState.mainDisplayActionActive)) {
          return;
        }
        if (ensureHelperProcess()) {
          sendHelper({
            cmd: 'coopConfig',
            doubleEscPause: coopConfigState.doubleEscPause,
            humanOverrideOnMouseMove: coopConfigState.humanOverrideOnMouseMove,
            mainDisplayActionActive: coopConfigState.mainDisplayActionActive,
          });
        }
      });
      return false;
    }
    if (!ensureHelperProcess()) return false;
    sendHelper({
      cmd: 'coopConfig',
      doubleEscPause: coopConfigState.doubleEscPause,
      humanOverrideOnMouseMove: coopConfigState.humanOverrideOnMouseMove,
      mainDisplayActionActive: coopConfigState.mainDisplayActionActive,
    });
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
    if (destroyed || platform !== 'darwin') {
      return false;
    }
    if (!proc || proc.killed || proc.exitCode !== null) {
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
    return sendHelper({
      cmd: 'coopConfig',
      doubleEscPause: coopConfigState.doubleEscPause,
      humanOverrideOnMouseMove: coopConfigState.humanOverrideOnMouseMove,
      mainDisplayActionActive: coopConfigState.mainDisplayActionActive,
    });
  }

  function showAnnotations({ annotations = [], displayId = null, durationMs = 8_000 } = {}) {
    if (destroyed) {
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
    if (destroyed) return { ok: false, cleared: false };
    if (platform === 'darwin' && proc && !proc.killed && proc.exitCode === null) {
      sendHelper({ cmd: 'clearAnnotations' });
    }
    return { ok: true, cleared: true };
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

    if (!proc || proc.killed || proc.exitCode !== null || (!visible && !recordingController.isRecordingBusy())) {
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
    const ok = sendHelper({
      cmd: 'refreshStream',
      windowId: targetWid || 0,
      forceRebuild: true,
    });
    return { refreshed: ok, windowId: targetWid || 0 };
  }

  function requestNativeScreenCaptureAccess() {
    if (destroyed || platform !== 'darwin') {
      return { requested: false, nativeScreenCaptureAccess: binaryController.getNativeScreenCaptureAccess() };
    }
    if (!ensureHelperProcess()) {
      return { requested: false, nativeScreenCaptureAccess: binaryController.getNativeScreenCaptureAccess() };
    }
    sendHelper({ cmd: 'requestScreenCapture' });
    return { requested: true, nativeScreenCaptureAccess: binaryController.getNativeScreenCaptureAccess() };
  }

  async function requestNativeScreenCaptureAccessAsync() {
    if (destroyed || platform !== 'darwin') {
      return { requested: false, nativeScreenCaptureAccess: binaryController.getNativeScreenCaptureAccess() };
    }
    await binaryController.prewarmBinaryAsync();
    return requestNativeScreenCaptureAccess();
  }

  return {
    show,
    hide,
    setExpanded,
    setPinned,
    reportActivity,
    recordGuardrailAudit: activityStore.recordGuardrailAudit,
    getActivityLog: activityStore.getActivityLog,
    clearActivityLog: activityStore.clearActivityLog,
    getThumbnail: activityStore.getThumbnail,
    grabNativeFrame,
    startRecording: recordingController.startRecording,
    stopRecording: recordingController.stopRecording,
    getRecordingStatus: recordingController.getRecordingStatus,
    getRecordingDir: recordingController.getRecordingDir,
    setActiveConversation,
    hasActiveRuns,
    hasActiveAgentRun,
    syncConfig,
    syncCoopConfig,
    showAnnotations,
    clearAnnotations,
    refreshTargetStream,
    prewarmBinaryAsync: binaryController.prewarmBinaryAsync,
    probeNativeScreenCaptureAccess: binaryController.probeNativeScreenCaptureAccess,
    probeNativeScreenCaptureAccessAsync: binaryController.probeNativeScreenCaptureAccessAsync,
    requestNativeScreenCaptureAccess,
    requestNativeScreenCaptureAccessAsync,
    getStatus,
    destroy,
  };
}

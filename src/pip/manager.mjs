// Cross-platform Always-on-Top Floating PiP Controller, Multi-Session Isolation & In-Flight Lifecycle (`src/pip/manager.mjs`).

import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { CuaError } from '../cua/bridge.mjs';
import { NdjsonLineFramer } from '../shared/ndjson.mjs';
import { terminateChildProcess } from '../shared/process.mjs';
import { resolvePluginDataDir } from '../shared/settings.mjs';
import { buildAppMatchTokens } from './app-match.mjs';
import { sanitizeStepSpec } from './runtime-bridge.mjs';

const execFileAsync = promisify(execFile);

const __dirname = dirname(fileURLToPath(import.meta.url));
const SWIFT_SOURCE_PATH = join(__dirname, 'swift');

const MAX_TRACKED_RUNS = 24;
const MAX_ACTIVITY_LOG = 40;
export const MAX_FILMSTRIP = 16;
const INFLIGHT_STALE_MS = 120_000;
const DEFAULT_RECORDING_TIMEOUT_MS = 5_000;
const DEFAULT_DESTROY_GRACE_MS = 3_000;
const DEFAULT_THUMBNAIL_MIN_INTERVAL_MS = 1_000;
const SKIP_THUMBNAIL_TOOLS = new Set([
  'kill_app',
  'end_session',
  'clipboard_read',
  'clipboard_write',
  'get_window_state',
  'get_desktop_state',
  'screenshot',
  'zoom',
  'verify_state',
]);

export function resolveDefaultRecordingDir(home = homedir()) {
  return join(home, 'Movies', 'AGY Computer Use');
}

export function buildRecordingFilename(appName = '', now = new Date()) {
  const cleaned = String(appName || '')
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 40);
  const safeApp = cleaned || 'Window';
  const pad = (n, len = 2) => String(n).padStart(len, '0');
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}` +
    `-${pad(now.getMilliseconds(), 3)}`;
  const rand = randomBytes(2).toString('hex');
  return `${safeApp}-${stamp}-${rand}.mp4`;
}
const MIN_MID_TASK_GRACE_SEC = 30;
const DIRECT_ACTIVITY_PROTECT_MS = 60_000;
const CONV_SYNC_FRESHNESS_MS = 250;
const ANCHOR_CACHE_TTL_MS = 4_000;
const DEFAULT_TRANSCRIPT_RETRY_DELAY_MS = 80;
const MIN_PIP_EDGE = 96;
const DEFAULT_STEP_CADENCE_MS = 510;
const FAST_STEP_CADENCE_MS = 345;

const PIP_SIZE_PRESETS = Object.freeze({
  compact: { maxW: 224, maxH: 150, portraitW: 168, portraitH: 224 },
  medium: { maxW: 276, maxH: 184, portraitW: 196, portraitH: 264 },
  large: { maxW: 360, maxH: 240, portraitW: 252, portraitH: 336 },
});

const BOUND_RANK = Object.freeze({
  none: 0,
  heuristic: 1,
  transcript: 2,
  explicit: 3,
});

export function computePipDimensions(sizePreset = 'medium', targetBounds = null) {
  const spec = PIP_SIZE_PRESETS[sizePreset] || PIP_SIZE_PRESETS.medium;
  const bw = Number(targetBounds?.width || 0);
  const bh = Number(targetBounds?.height || 0);
  if (bw > 40 && bh > 40) {
    const isPortrait = bw < bh;
    const boxW = isPortrait ? spec.portraitW : spec.maxW;
    const boxH = isPortrait ? spec.portraitH : spec.maxH;
    // Exact proportional contain-fit within preset max bounds: never exceed boxW/boxH and keep true bw:bh aspect ratio.
    const scale = Math.min(boxW / bw, boxH / bh);
    const width = Math.max(MIN_PIP_EDGE, Math.min(boxW, Math.round(bw * scale)));
    const height = Math.max(MIN_PIP_EDGE, Math.min(boxH, Math.round(bh * scale)));
    return { width, height };
  }
  return { width: spec.maxW, height: spec.maxH };
}

function resolveSwiftBuildInputs(swiftSourcePath) {
  if (!swiftSourcePath || !existsSync(swiftSourcePath)) return [];
  try {
    const st = statSync(swiftSourcePath);
    if (st.isDirectory()) {
      return readdirSync(swiftSourcePath)
        .filter((name) => name.endsWith('.swift'))
        .sort()
        .map((name) => join(swiftSourcePath, name));
    }
    return [swiftSourcePath];
  } catch {
    return [];
  }
}

function prepareMacPipBuild({ dataDir, swiftSourcePath, platform }) {
  if (platform !== 'darwin') {
    return { done: { available: false, reason: 'macos_only', binaryPath: null } };
  }
  const sourceFiles = resolveSwiftBuildInputs(swiftSourcePath);
  if (sourceFiles.length === 0) {
    return { done: { available: false, reason: 'source_missing', binaryPath: null } };
  }

  const binDir = join(dataDir, 'bin');
  const binPath = join(binDir, 'agy-pip-helper');
  const hashPath = join(binDir, 'agy-pip-helper.sha256');
  const hash = createHash('sha256');
  for (const filePath of sourceFiles) {
    hash.update(basename(filePath));
    hash.update('\0');
    hash.update(readFileSync(filePath));
    hash.update('\0');
  }
  const sourceHash = hash.digest('hex').slice(0, 16);
  const existingHash = existsSync(hashPath) ? readFileSync(hashPath, 'utf8').trim() : '';

  if (existsSync(binPath) && existingHash === sourceHash) {
    return { done: { available: true, binaryPath: binPath, compiled: false } };
  }

  mkdirSync(binDir, { recursive: true });
  const tmpBinPath = `${binPath}.${process.pid}.${Date.now()}.tmp`;
  const sckFlags = [
    '-O',
    '-framework', 'Cocoa',
    '-framework', 'WebKit',
    '-framework', 'ScreenCaptureKit',
    '-framework', 'AVFoundation',
    '-framework', 'CoreImage',
    '-framework', 'CoreMedia',
    '-framework', 'CoreVideo',
    '-framework', 'IOSurface',
    ...sourceFiles,
    '-o', tmpBinPath,
  ];
  const baseFlags = ['-O', '-framework', 'Cocoa', '-framework', 'WebKit', ...sourceFiles, '-o', tmpBinPath];
  const commitBuilt = () => {
    if (existsSync(tmpBinPath)) {
      renameSync(tmpBinPath, binPath);
    }
    writeFileSync(hashPath, `${sourceHash}\n`, 'utf8');
    return { available: true, binaryPath: binPath, compiled: true };
  };
  return { tmpBinPath, sckFlags, baseFlags, commitBuilt };
}

export function ensureMacPipBinary({
  dataDir = resolvePluginDataDir(),
  swiftSourcePath = SWIFT_SOURCE_PATH,
  platform = process.platform,
  execSyncFn = execFileSync,
} = {}) {
  const plan = prepareMacPipBuild({ dataDir, swiftSourcePath, platform });
  if (plan.done) return plan.done;
  const { tmpBinPath, sckFlags, baseFlags, commitBuilt } = plan;
  try {
    execSyncFn('swiftc', sckFlags, { timeout: 45_000, stdio: ['ignore', 'pipe', 'pipe'] });
    return commitBuilt();
  } catch (sckErr) {
    rmSync(tmpBinPath, { force: true });
    try {
      execSyncFn('swiftc', baseFlags, { timeout: 45_000, stdio: ['ignore', 'pipe', 'pipe'] });
      return commitBuilt();
    } catch (err) {
      rmSync(tmpBinPath, { force: true });
      return {
        available: false,
        reason: `swiftc_failed: ${err?.stderr ? String(err.stderr).slice(0, 200) : err.message || sckErr.message}`,
        binaryPath: null,
      };
    }
  }
}

export async function ensureMacPipBinaryAsync({
  dataDir = resolvePluginDataDir(),
  swiftSourcePath = SWIFT_SOURCE_PATH,
  platform = process.platform,
  execAsyncFn = execFileAsync,
} = {}) {
  const plan = prepareMacPipBuild({ dataDir, swiftSourcePath, platform });
  if (plan.done) return plan.done;
  const { tmpBinPath, sckFlags, baseFlags, commitBuilt } = plan;
  try {
    await execAsyncFn('swiftc', sckFlags, { timeout: 45_000 });
    return commitBuilt();
  } catch (sckErr) {
    rmSync(tmpBinPath, { force: true });
    try {
      await execAsyncFn('swiftc', baseFlags, { timeout: 45_000 });
      return commitBuilt();
    } catch (err) {
      rmSync(tmpBinPath, { force: true });
      return {
        available: false,
        reason: `swiftc_failed: ${err?.stderr ? String(err.stderr).slice(0, 200) : err.message || sckErr.message}`,
        binaryPath: null,
      };
    }
  }
}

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
  let helperBin = null;
  let compileError = '';
  let visible = false;
  let expanded = false;
  let pinned = false;
  let destroyed = false;
  let streamMode = 'cua-jpeg';
  let nativeScreenCaptureAccess = null;
  let globalMonitorAvailable = null;
  let prewarmPromise = null;
  let probePromise = null;
  let coopConfigState = {
    doubleEscPause: settingsStore?.get?.()?.doubleEscPause !== false,
    humanOverrideOnMouseMove: settingsStore?.get?.()?.humanOverrideOnMouseMove === true,
    mainDisplayActionActive: false,
  };

  const resolvedRecordingDir = String(recordingDir || '').trim() || resolveDefaultRecordingDir();
  const safeRecordingTimeoutMs =
    Number.isFinite(Number(recordingTimeoutMs)) && Number(recordingTimeoutMs) > 0
      ? Number(recordingTimeoutMs)
      : DEFAULT_RECORDING_TIMEOUT_MS;
  const safeDestroyGraceMs =
    Number.isFinite(Number(destroyGraceMs)) && Number(destroyGraceMs) >= 0
      ? Number(destroyGraceMs)
      : DEFAULT_DESTROY_GRACE_MS;
  const safeThumbnailMinIntervalMs =
    Number.isFinite(Number(thumbnailMinIntervalMs)) && Number(thumbnailMinIntervalMs) >= 0
      ? Number(thumbnailMinIntervalMs)
      : DEFAULT_THUMBNAIL_MIN_INTERVAL_MS;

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
  const MAX_RECORDING_BOOKMARKS = 200;
  let activeRecordingBookmarks = [];
  const pendingFrameGrabs = new Map(); // reqId -> { resolve, timer }
  let frameGrabSeq = 0;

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
      guardrail: guardrail ? { decision: guardrail.decision, code: guardrail.code || '', reason: guardrail.reason || '' } : null,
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

  function emitLiveEvent(type, payload, opts = {}) {
    if (destroyed || typeof onEvent !== 'function') return;
    try {
      onEvent(type, payload, opts);
    } catch {
      // Never disrupt PiP lifecycle on SSE broadcast errors.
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

  // Per-session isolated run table so concurrent Antigravity conversations never clobber each other.
  const runs = new Map(); // runKey -> RunState
  const sessionLocks = new Map(); // lockKey -> Promise chain
  // Bounded privacy-safe activity timeline (metadata only: tool, app, timing, pid/windowId — zero text/pixels).
  const activityLog = [];
  const activeStepStarts = new Map(); // `${runKey}:${tool}` -> startedAt ms
  // Bounded in-memory filmstrip ring buffer (evicts oldest beyond MAX_FILMSTRIP, cleared on clear/destroy).
  const thumbnails = new Map(); // id -> { buffer, mimeType, ts, activityId }
  let activityLogSeq = 0;
  let activityLogGen = 0;
  let thumbnailSeq = 0;
  let lastThumbnailAt = 0;
  let cursorEventSeq = 0;

  function storeThumbnail({ buffer, mimeType = 'image/jpeg', activityId = null }) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) return null;
    while (thumbnails.size >= MAX_FILMSTRIP) {
      const oldestId = thumbnails.keys().next().value;
      if (oldestId === undefined) break;
      thumbnails.delete(oldestId);
      for (const row of activityLog) {
        if (row.thumbnailId === oldestId) {
          row.thumbnailId = null;
        }
      }
    }
    const id = `th_${Date.now().toString(36)}_${++thumbnailSeq}`;
    thumbnails.set(id, {
      buffer,
      mimeType: String(mimeType || 'image/jpeg'),
      ts: Date.now(),
      activityId,
    });
    return id;
  }

  function getThumbnail(id) {
    if (typeof id !== 'string' || !id) return null;
    const entry = thumbnails.get(id);
    if (!entry) return null;
    return { buffer: entry.buffer, mimeType: entry.mimeType };
  }

  function scheduleActivityThumbnail(row) {
    if (
      destroyed ||
      typeof captureThumbnail !== 'function' ||
      !row ||
      row.ended ||
      !row.pid ||
      !row.windowId ||
      SKIP_THUMBNAIL_TOOLS.has(row.tool)
    ) {
      return;
    }
    const now = Date.now();
    if (safeThumbnailMinIntervalMs > 0 && now - lastThumbnailAt < safeThumbnailMinIntervalMs) {
      return;
    }
    lastThumbnailAt = now;
    const gen = activityLogGen;
    const rowId = row.id;
    const pid = row.pid;
    const windowId = row.windowId;
    void (async () => {
      try {
        const res = await captureThumbnail({ pid, windowId, tool: row.tool });
        if (destroyed || gen !== activityLogGen) return;
        if (!res || !Buffer.isBuffer(res.buffer) || res.buffer.length === 0) return;
        const targetRow = activityLog.find((item) => item.id === rowId);
        if (!targetRow) return;
        const thumbId = storeThumbnail({
          buffer: res.buffer,
          mimeType: res.mimeType || 'image/jpeg',
          activityId: rowId,
        });
        if (!thumbId) return;
        targetRow.thumbnailId = thumbId;
        emitLiveEvent('activity', { ...targetRow }, { conversationId: targetRow.conversationId });
      } catch {
        // Non-blocking filmstrip capture must never disrupt MCP or PiP.
      }
    })();
  }

  function normalizeSizePair(size) {
    if (!size || typeof size !== 'object') return null;
    const w = Number(size.width);
    const h = Number(size.height);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w < 16 || h < 16) return null;
    return { width: Math.round(w), height: Math.round(h) };
  }

  function boundsDimensionsDiffer(a, b) {
    if (!a || !b) return false;
    return (
      Math.round(Number(a.width || 0)) !== Math.round(Number(b.width || 0)) ||
      Math.round(Number(a.height || 0)) !== Math.round(Number(b.height || 0))
    );
  }

  function normalizeCursorToWindow(rawCursor, bounds, screenshotSize = null) {
    if (!rawCursor || typeof rawCursor !== 'object') return null;
    const bw = bounds ? Number(bounds.width) : NaN;
    const bh = bounds ? Number(bounds.height) : NaN;
    const bx = bounds ? Number(bounds.x || 0) : 0;
    const by = bounds ? Number(bounds.y || 0) : 0;
    const hasBounds = Number.isFinite(bw) && Number.isFinite(bh) && bw >= 16 && bh >= 16;

    const sw = screenshotSize ? Number(screenshotSize.width) : NaN;
    const sh = screenshotSize ? Number(screenshotSize.height) : NaN;
    const hasScreenshot = Number.isFinite(sw) && Number.isFinite(sh) && sw >= 16 && sh >= 16;

    if (
      rawCursor.x === null ||
      rawCursor.x === undefined ||
      rawCursor.x === '' ||
      rawCursor.y === null ||
      rawCursor.y === undefined ||
      rawCursor.y === ''
    ) {
      return null;
    }
    const x = Number(rawCursor.x);
    const y = Number(rawCursor.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;

    const space = rawCursor.coordSpace === 'screen' ? 'screen' : 'window';
    let denW = NaN;
    let denH = NaN;
    let rawNx = NaN;
    let rawNy = NaN;
    if (space === 'screen') {
      if (!hasBounds) return null;
      denW = bw;
      denH = bh;
      rawNx = (x - bx) / bw;
      rawNy = (y - by) / bh;
    } else {
      if (hasScreenshot) {
        denW = sw;
        denH = sh;
      } else if (hasBounds) {
        denW = bw;
        denH = bh;
      } else {
        return null;
      }
      rawNx = x / denW;
      rawNy = y / denH;
    }
    if (!Number.isFinite(rawNx) || !Number.isFinite(rawNy)) return null;
    if (rawNx < -0.05 || rawNx > 1.05 || rawNy < -0.05 || rawNy > 1.05) return null;

    const nx = Math.round(Math.max(0, Math.min(1, rawNx)) * 10000) / 10000;
    const ny = Math.round(Math.max(0, Math.min(1, rawNy)) * 10000) / 10000;

    let fromNx = null;
    let fromNy = null;
    if (
      rawCursor.fromX !== null &&
      rawCursor.fromX !== undefined &&
      rawCursor.fromX !== '' &&
      rawCursor.fromY !== null &&
      rawCursor.fromY !== undefined &&
      rawCursor.fromY !== ''
    ) {
      const fx = Number(rawCursor.fromX);
      const fy = Number(rawCursor.fromY);
      if (Number.isFinite(fx) && Number.isFinite(fy)) {
        const fSpace =
          rawCursor.fromCoordSpace === 'screen'
            ? 'screen'
            : rawCursor.fromCoordSpace === 'window'
              ? 'window'
              : space;
        let rfx = NaN;
        let rfy = NaN;
        if (fSpace === 'screen') {
          if (hasBounds) {
            rfx = (fx - bx) / bw;
            rfy = (fy - by) / bh;
          }
        } else if (hasScreenshot) {
          rfx = fx / sw;
          rfy = fy / sh;
        } else if (hasBounds) {
          rfx = fx / bw;
          rfy = fy / bh;
        }
        if (Number.isFinite(rfx) && Number.isFinite(rfy) && rfx >= -0.05 && rfx <= 1.05 && rfy >= -0.05 && rfy <= 1.05) {
          fromNx = Math.round(Math.max(0, Math.min(1, rfx)) * 10000) / 10000;
          fromNy = Math.round(Math.max(0, Math.min(1, rfy)) * 10000) / 10000;
        }
      }
    }

    return {
      seq: ++cursorEventSeq,
      nx,
      ny,
      fromNx,
      fromNy,
      action: String(rawCursor.action || 'click'),
      button: String(rawCursor.button || 'left'),
      sourceWidth: Math.round(denW),
      sourceHeight: Math.round(denH),
      ts: Date.now(),
    };
  }

  function shouldEmitCursorForRun(run) {
    if (!run || destroyed) return false;
    if (displayedRunKey && displayedRunKey === run.runKey) return true;
    if (!isRunMatchesConversation(run, activeConversationId)) return false;
    const best = selectBestRun(activeConversationId, { includeAutoDisabled: true, includeDismissed: true });
    return Boolean(best && best.runKey === run.runKey);
  }

  function emitCursorForRun(run, normalized, fallbackTarget = null) {
    if (!shouldEmitCursorForRun(run)) return false;
    emitLiveEvent(
      'cursor',
      {
        cursor: normalized,
        pid: run.activeTarget?.pid || fallbackTarget?.pid || null,
        windowId: run.activeTarget?.windowId || fallbackTarget?.windowId || null,
        runKey: run.runKey,
      },
      { conversationId: run.conversationId },
    );
    return true;
  }

  function pushCursorToHelper(run) {
    if (destroyed || !run?.lastCursor || platform !== 'darwin' || !proc) return false;
    const s = settingsStore.get();
    if (s.pipVirtualCursor === false) return false;
    if (!visible || displayedRunKey !== run.runKey) return false;
    const c = run.lastCursor;
    return sendHelper({
      cmd: 'cursor',
      seq: c.seq,
      nx: c.nx,
      ny: c.ny,
      fromNx: c.fromNx,
      fromNy: c.fromNy,
      action: c.action,
      button: c.button,
      sourceWidth: c.sourceWidth,
      sourceHeight: c.sourceHeight,
      ts: c.ts,
    });
  }

  function cancelCursorSequence(run) {
    if (!run) return;
    run.cursorSeqEpoch = (run.cursorSeqEpoch || 0) + 1;
    if (Array.isArray(run.cursorSeqTimers) && run.cursorSeqTimers.length > 0) {
      for (const timer of run.cursorSeqTimers) {
        clearTimeout(timer);
      }
      run.cursorSeqTimers.length = 0;
    }
  }

  function matchStepToElement(step, elements) {
    if (!step || !Array.isArray(elements) || elements.length === 0) return null;
    const wantRole = String(step.role || '').trim().toLowerCase();
    const wantName = String(step.name || '').trim().toLowerCase();
    const nth = Number.isInteger(step.nth) && step.nth >= 0 ? step.nth : 0;

    const nameMatches = (el) => {
      if (!wantName) return false;
      return (
        String(el.label || '').trim().toLowerCase() === wantName ||
        String(el.title || '').trim().toLowerCase() === wantName ||
        String(el.description || '').trim().toLowerCase() === wantName
      );
    };
    const roleMatches = (el) => {
      if (!wantRole) return true;
      return String(el.role || '').trim().toLowerCase() === wantRole;
    };

    if (wantName && wantRole) {
      const exact = elements.filter((el) => roleMatches(el) && nameMatches(el));
      if (exact.length > 0) return exact[Math.min(nth, exact.length - 1)];
    }
    if (wantName) {
      const byName = elements.filter((el) => nameMatches(el));
      if (byName.length > 0) {
        const preferred = byName.filter((el) => /^(axbutton|axtextfield|axlink|axcheckbox|axradiobutton|axpopupbutton|axmenuitem)$/i.test(el.role || ''));
        const pool = preferred.length > 0 ? preferred : byName;
        return pool[Math.min(nth, pool.length - 1)];
      }
    }
    if (Number.isInteger(step.elementIndex) && step.elementIndex >= 0) {
      const byIdx = elements.find((el) => el.index === step.elementIndex && roleMatches(el)) ||
        elements.find((el) => el.index === step.elementIndex);
      if (byIdx) return byIdx;
    }
    return null;
  }

  function startCursorSequence(run, steps) {
    if (destroyed || !run || !Array.isArray(steps) || steps.length === 0) return;
    if (settingsStore.get().pipVirtualCursor === false) return;
    cancelCursorSequence(run);
    const myEpoch = run.cursorSeqEpoch;
    const startedAt = Date.now();
    const needsElementLookup = steps.some(
      (st) => st && (st.x === null || st.x === undefined || st.y === null || st.y === undefined),
    );

    void (async () => {
      let elements = null;
      if (needsElementLookup && typeof resolveWindowElements === 'function' && run.activeTarget?.pid && run.activeTarget?.windowId) {
        try {
          elements = await resolveWindowElements({
            pid: run.activeTarget.pid,
            windowId: run.activeTarget.windowId,
          });
        } catch {
          elements = null;
        }
      }
      if (
        destroyed ||
        run.cursorSeqEpoch !== myEpoch ||
        runs.get(run.runKey) !== run ||
        settingsStore.get().pipVirtualCursor === false
      ) {
        return;
      }

      const needsWindowSpace = steps.some(
        (st) =>
          st &&
          st.x !== null &&
          st.x !== undefined &&
          st.y !== null &&
          st.y !== undefined &&
          (st.coordSpace !== 'screen' || st.fromCoordSpace === 'window'),
      );
      let bounds = run.lastBounds || null;
      let screenshotSize = normalizeSizePair(run.lastScreenshotSize);
      if ((needsWindowSpace && !screenshotSize) || !bounds) {
        if (needsWindowSpace || !discovery) {
          const space = await resolveTargetSpace(run.activeTarget, run);
          bounds = space.windowBounds || bounds;
          screenshotSize = space.screenshotSize || screenshotSize;
        } else {
          bounds = await resolveTargetBounds(run.activeTarget);
          if (bounds) run.lastBounds = bounds;
        }
      }
      if (
        (!bounds && !(needsWindowSpace && screenshotSize)) ||
        destroyed ||
        run.cursorSeqEpoch !== myEpoch ||
        runs.get(run.runKey) !== run ||
        settingsStore.get().pipVirtualCursor === false
      ) {
        return;
      }
      if (bounds) run.lastBounds = bounds;
      if (screenshotSize) run.lastScreenshotSize = screenshotSize;

      const resolvedWaypoints = [];
      let cumulativeOffsetMs = 0;
      for (let i = 0; i < steps.length; i += 1) {
        const st = steps[i];
        if (!st || typeof st !== 'object') continue;
        let rawCursor = null;
        if (
          st.x !== null &&
          st.x !== undefined &&
          st.y !== null &&
          st.y !== undefined &&
          Number.isFinite(Number(st.x)) &&
          Number.isFinite(Number(st.y))
        ) {
          rawCursor = {
            coordSpace: st.coordSpace === 'screen' ? 'screen' : 'window',
            x: Number(st.x),
            y: Number(st.y),
            fromX: st.fromX ?? null,
            fromY: st.fromY ?? null,
            fromCoordSpace: st.fromCoordSpace || '',
            action: st.action || 'click',
            button: st.button || 'left',
          };
        } else if (elements) {
          const hit = matchStepToElement(st, elements);
          if (hit) {
            rawCursor = {
              coordSpace: 'screen',
              x: hit.cx,
              y: hit.cy,
              fromX: null,
              fromY: null,
              action: st.action || 'click',
              button: st.button || 'left',
            };
          }
        }
        if (rawCursor) {
          resolvedWaypoints.push({ rawCursor, offsetMs: cumulativeOffsetMs });
        }
        const baseStepMs = st.postActionWait === 'none' ? FAST_STEP_CADENCE_MS : DEFAULT_STEP_CADENCE_MS;
        cumulativeOffsetMs += baseStepMs + (Number(st.delayMs) || 0);
      }

      if (resolvedWaypoints.length === 0) return;

      const resolveElapsedMs = Math.max(0, Date.now() - startedAt);
      const emitWaypoint = (wp) => {
        if (
          destroyed ||
          run.cursorSeqEpoch !== myEpoch ||
          runs.get(run.runKey) !== run ||
          settingsStore.get().pipVirtualCursor === false ||
          !isRunInflight(run)
        ) {
          return;
        }
        const normalized = normalizeCursorToWindow(
          wp.rawCursor,
          run.lastBounds || bounds,
          run.lastScreenshotSize || screenshotSize,
        );
        if (!normalized) return;
        run.lastCursor = normalized;
        pushCursorToHelper(run);
        emitCursorForRun(run, normalized);
      };

      run.cursorSeqTimers = run.cursorSeqTimers || [];
      for (let i = 0; i < resolvedWaypoints.length; i += 1) {
        const wp = resolvedWaypoints[i];
        const delay = i === 0 ? 0 : Math.max(40, wp.offsetMs - resolveElapsedMs);
        if (delay === 0) {
          emitWaypoint(wp);
        } else {
          const timer = setTimeout(() => emitWaypoint(wp), delay);
          timer.unref?.();
          run.cursorSeqTimers.push(timer);
        }
      }
    })();
  }

  function normalizeIncomingStepSpec(tool, rawSpec) {
    if (!rawSpec || typeof rawSpec !== 'object') return null;
    const specTool = typeof rawSpec.tool === 'string' && rawSpec.tool.trim() ? rawSpec.tool.trim() : tool;
    const baseArgs = rawSpec.args && typeof rawSpec.args === 'object' ? rawSpec.args : rawSpec;
    if (specTool === 'run_steps' && Array.isArray(rawSpec.steps)) {
      return sanitizeStepSpec('run_steps', { ...baseArgs, steps: rawSpec.steps });
    }
    if (specTool === 'computer' && Array.isArray(rawSpec.actions)) {
      return sanitizeStepSpec('computer', { ...baseArgs, actions: rawSpec.actions });
    }
    return sanitizeStepSpec(specTool, baseArgs);
  }

  function recordActivityLog({
    runKey = '',
    tool = '',
    app = '',
    session = '',
    conversationId = '',
    pid = null,
    windowId = null,
    phase = 'instant',
    ended = false,
    source = 'mcp',
    isError = false,
    errorCode = null,
    durationMs: explicitDurationMs = null,
    foreground = false,
    stepSpec = null,
    now = Date.now(),
  }) {
    if (!tool && !ended) return null;
    const stepKey = `${runKey}:${tool}`;
    const cleanStepSpec = normalizeIncomingStepSpec(tool, stepSpec);
    const hasExplicitDur =
      explicitDurationMs !== null &&
      explicitDurationMs !== undefined &&
      Number.isFinite(Number(explicitDurationMs)) &&
      Number(explicitDurationMs) >= 0;
    const cleanErr = Boolean(isError);
    const cleanErrCode = cleanErr ? String(errorCode || 'TOOL_ERROR').trim().slice(0, 64) : null;
    let affectedRow = null;

    if (phase === 'start') {
      if (activeStepStarts.size >= 64) {
        const oldestKey = activeStepStarts.keys().next().value;
        if (oldestKey !== undefined) activeStepStarts.delete(oldestKey);
      }
      activeStepStarts.set(stepKey, now);
      affectedRow = {
        id: ++activityLogSeq,
        ts: now,
        tool: tool || 'action',
        app: String(app || ''),
        session: String(session || ''),
        conversationId: String(conversationId || ''),
        pid: pid || null,
        windowId: windowId || null,
        phase: 'start',
        durationMs: null,
        ended: false,
        source,
        isError: false,
        errorCode: null,
        foreground: Boolean(foreground),
        stepSpec: cleanStepSpec,
        thumbnailId: null,
      };
      activityLog.push(affectedRow);
    } else if (phase === 'finish') {
      const startedAt = activeStepStarts.get(stepKey);
      activeStepStarts.delete(stepKey);
      const computedDuration = hasExplicitDur
        ? Math.round(Number(explicitDurationMs))
        : startedAt
          ? Math.max(0, now - startedAt)
          : null;
      const cleanConv = String(conversationId || '');
      // Update matching in-flight entry in place when recent so timeline stays crisp (one row per tool invocation).
      let updated = false;
      for (let i = activityLog.length - 1; i >= 0; i -= 1) {
        const row = activityLog[i];
        const convMatches = !row.conversationId || !cleanConv || row.conversationId === cleanConv;
        if (row.phase === 'start' && row.tool === tool && row.session === String(session || '') && convMatches) {
          row.phase = 'finish';
          row.durationMs = computedDuration;
          row.isError = cleanErr;
          row.errorCode = cleanErrCode;
          row.foreground = Boolean(row.foreground || foreground);
          if (!row.stepSpec && cleanStepSpec) row.stepSpec = cleanStepSpec;
          if (pid && !row.pid) row.pid = pid;
          if (windowId && !row.windowId) row.windowId = windowId;
          if (app && !row.app) row.app = String(app);
          if (conversationId && !row.conversationId) row.conversationId = String(conversationId);
          affectedRow = row;
          updated = true;
          break;
        }
      }
      if (!updated) {
        affectedRow = {
          id: ++activityLogSeq,
          ts: now,
          tool: tool || 'action',
          app: String(app || ''),
          session: String(session || ''),
          conversationId: String(conversationId || ''),
          pid: pid || null,
          windowId: windowId || null,
          phase: 'finish',
          durationMs: computedDuration,
          ended: false,
          source,
          isError: cleanErr,
          errorCode: cleanErrCode,
          foreground: Boolean(foreground),
          stepSpec: cleanStepSpec,
          thumbnailId: null,
        };
        activityLog.push(affectedRow);
      }
    } else {
      affectedRow = {
        id: ++activityLogSeq,
        ts: now,
        tool: ended ? 'end_session' : tool || 'action',
        app: String(app || ''),
        session: String(session || ''),
        conversationId: String(conversationId || ''),
        pid: pid || null,
        windowId: windowId || null,
        phase: ended ? 'end' : phase,
        durationMs: hasExplicitDur ? Math.round(Number(explicitDurationMs)) : null,
        ended: Boolean(ended),
        source,
        isError: cleanErr,
        errorCode: cleanErrCode,
        foreground: Boolean(foreground),
        stepSpec: cleanStepSpec,
        thumbnailId: null,
      };
      activityLog.push(affectedRow);
    }
    while (activityLog.length > MAX_ACTIVITY_LOG) {
      activityLog.shift();
    }
    if (affectedRow) {
      emitLiveEvent('activity', { ...affectedRow }, { conversationId: affectedRow.conversationId });
      if (phase === 'finish' && !ended) {
        scheduleActivityThumbnail(affectedRow);
      }
      if ((phase === 'finish' || phase === 'instant') && !ended) {
        appendRecordingBookmark({
          tool: affectedRow.tool,
          app: affectedRow.app,
          isError: affectedRow.isError,
          guardrail: affectedRow.guardrailAudit || null,
          now,
        });
      }
    }
    return affectedRow;
  }

  function recordGuardrailAudit({
    tool = '',
    app = '',
    pid = null,
    windowId = null,
    conversationId = '',
    decision = 'allow',
    reason = '',
    summary = '',
    code = '',
    category = '',
    ts = Date.now(),
  } = {}) {
    if (destroyed || !tool) return null;
    const rawDecision = String(decision || '').trim().toLowerCase();
    const isAllowed =
      rawDecision === 'allow' ||
      rawDecision === 'allow_once' ||
      rawDecision === 'allow_session' ||
      rawDecision === 'allow_session_cached';
    const cleanDecision = isAllowed ? 'allow' : 'deny';
    const audit = {
      decision: cleanDecision,
      rawDecision: rawDecision || cleanDecision,
      reason: String(reason || summary || '').slice(0, 200),
      code: String(code || category || '').slice(0, 64),
      ts,
    };
    const cleanConv = String(conversationId || '');
    for (let i = activityLog.length - 1; i >= 0; i -= 1) {
      const row = activityLog[i];
      const convMatches = !row.conversationId || !cleanConv || row.conversationId === cleanConv;
      if (row.tool === tool && convMatches && Math.abs(ts - row.ts) <= 15_000) {
        row.guardrailAudit = audit;
        if (cleanDecision !== 'allow') {
          row.isError = true;
          row.errorCode = audit.code || 'GUARDRAIL_DENIED';
        }
        emitLiveEvent('activity', { ...row }, { conversationId: row.conversationId });
        appendRecordingBookmark({ tool, app: row.app || app, isError: cleanDecision !== 'allow', guardrail: audit, now: ts });
        return row;
      }
    }
    const row = {
      id: ++activityLogSeq,
      ts,
      tool: String(tool),
      app: String(app || ''),
      session: '',
      conversationId: cleanConv,
      pid: pid || null,
      windowId: windowId || null,
      phase: cleanDecision === 'allow' ? 'finish' : 'blocked',
      durationMs: 0,
      ended: false,
      source: 'guardrail',
      isError: cleanDecision !== 'allow',
      errorCode: cleanDecision !== 'allow' ? audit.code || 'GUARDRAIL_DENIED' : null,
      foreground: false,
      stepSpec: null,
      thumbnailId: null,
      guardrailAudit: audit,
    };
    activityLog.push(row);
    while (activityLog.length > MAX_ACTIVITY_LOG) {
      activityLog.shift();
    }
    emitLiveEvent('activity', { ...row }, { conversationId: row.conversationId });
    appendRecordingBookmark({ tool, app, isError: cleanDecision !== 'allow', guardrail: audit, now: ts });
    return row;
  }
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
    cancelCursorSequence(run);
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

    if (!helperBin) {
      const built = ensureBinary({ dataDir, platform });
      if (!built.available) {
        compileError = built.reason || 'pip_helper_unavailable';
        return false;
      }
      helperBin = built.binaryPath;
      compileError = '';
    }

    const child = spawnFn(helperBin, [], {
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
              nativeScreenCaptureAccess = ev.nativeScreenCaptureAccess;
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
              nativeScreenCaptureAccess = ev.nativeScreenCaptureAccess;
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
              nativeScreenCaptureAccess = ev.nativeScreenCaptureAccess;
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
              nativeScreenCaptureAccess = ev.nativeScreenCaptureAccess;
            }
            emitLiveEvent('pip', getStatus());
          } else if (ev.event === 'expanded') {
            expanded = Boolean(ev.expanded);
            emitLiveEvent('pip', getStatus());
          } else if (ev.event === 'recordingState') {
            handleRecordingHelperEvent(ev);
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
        abortActiveRecordingOnHelperDrop('PiP helper exited during recording');
        emitLiveEvent('pip', getStatus());
      }
    });
    child.once('error', (err) => {
      if (proc === child) {
        compileError = err.message;
        proc = null;
        framer = null;
        visible = false;
        expanded = false;
        globalMonitorAvailable = null;
        lastShownSnapshot = null;
        failAllFrameGrabs();
        abortActiveRecordingOnHelperDrop(`PiP helper error: ${err.message}`);
        emitLiveEvent('pip', getStatus());
      }
    });
    return true;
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
      const isRecordingProtected =
        isRecordingBusy() &&
        (displayedRunKey === run.runKey ||
          (recordingState.windowId && run.activeTarget?.windowId === recordingState.windowId));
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

  const discoveryMissAt = new Map();
  const DISCOVERY_MISS_COOLDOWN_MS = 1_500;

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

    if (platform === 'darwin' && !helperBin && prewarmPromise) {
      await prewarmPromise;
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
    return { shown: false, reason: compileError || 'unsupported_platform', runKey: run.runKey };
  }

  async function reconcileDisplay() {
    if (destroyed) return { visible: false };
    const nextRun = selectBestRun(activeConversationId);
    if (!nextRun) {
      if (visible) {
        if (isRecordingBusy()) {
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
    if (visible && isRecordingBusy()) {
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
    if (!isRecordingBusy()) {
      deferredReconcileAfterRecording = false;
      displayEpoch += 1;
      rec = await reconcileDisplay();
    } else {
      deferredReconcileAfterRecording = true;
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
        lastDirectActivityAt: lastDirectActivityAt,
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
      cancelCursorSequence(cur);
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

  function getActivityLog({ limit = 25, conversationId = '' } = {}) {
    const safeLimit = Math.max(1, Math.min(MAX_ACTIVITY_LOG, Math.round(Number(limit) || 25)));
    const explicitConv = String(conversationId || '').trim();
    const conv =
      explicitConv || (typeof activeConversationId === 'string' ? activeConversationId.trim() : '');
    const filtered = conv
      ? activityLog.filter((item) => !item.conversationId || item.conversationId === conv)
      : activityLog;
    return filtered.slice(-safeLimit).reverse().map((item) => ({ ...item }));
  }

  function clearActivityLog() {
    activityLogGen += 1;
    activityLog.length = 0;
    activeStepStarts.clear();
    thumbnails.clear();
    emitLiveEvent('activity', { cleared: true });
    emitLiveEvent('state-hint', { reason: 'activity_cleared' });
    return { cleared: true };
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
        const needsWindowSpace = cursor.coordSpace !== 'screen' || cursor.fromCoordSpace === 'window';
        let bounds = run.lastBounds || null;
        let screenshotSize = normalizeSizePair(run.lastScreenshotSize);
        if ((needsWindowSpace && !screenshotSize) || !bounds) {
          if (needsWindowSpace || !discovery) {
            const space = await resolveTargetSpace(run.activeTarget, run);
            bounds = space.windowBounds || bounds;
            screenshotSize = space.screenshotSize || screenshotSize;
          } else {
            bounds = await resolveTargetBounds(run.activeTarget);
            if (bounds) run.lastBounds = bounds;
          }
        }
        const normalized = normalizeCursorToWindow(cursor, bounds, screenshotSize);
        if (!normalized) {
          return { autoPopped: false, cursorUpdated: false, runKey: run.runKey };
        }
        run.lastCursor = normalized;
        pushCursorToHelper(run);
        emitCursorForRun(run, normalized);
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
          cancelCursorSequence(run);
          run.actionEnded = true;
          run.inflightCount = 0;
          run.actionTool = 'end_session';
          run.actionApp = '';
          run.actionLabel = '任务已完成';
          run.lastActivityAt = now;
          recordActivityLog({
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
        cancelCursorSequence(run);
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
        const needsWindowSpace = cursor.coordSpace !== 'screen' || cursor.fromCoordSpace === 'window';
        let cBounds = resolvedBounds || run.lastBounds || null;
        let cScreenshotSize = normalizeSizePair(run.lastScreenshotSize);
        if ((needsWindowSpace && !cScreenshotSize) || !cBounds) {
          if (needsWindowSpace || !discovery) {
            const space = await resolveTargetSpace(run.activeTarget, run);
            cBounds = space.windowBounds || cBounds;
            cScreenshotSize = space.screenshotSize || cScreenshotSize;
          } else {
            cBounds = await resolveTargetBounds(run.activeTarget);
            if (cBounds) run.lastBounds = cBounds;
          }
        }
        const normalized = normalizeCursorToWindow(cursor, cBounds, cScreenshotSize);
        if (normalized) {
          run.lastCursor = normalized;
          emitCursorForRun(run, normalized, { pid, windowId });
        }
      }

      if (tool) {
        run.actionTool = tool;
        run.actionApp = run.activeTarget?.appName || app || '';
        run.actionLabel = formatActionLabel(tool, run.actionApp);
        recordActivityLog({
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
            startCursorSequence(run, cursorSteps);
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
            startCursorSequence(run, cursorSteps);
          } else if (cursor && run.lastCursor) {
            pushCursorToHelper(run);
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
        startCursorSequence(run, cursorSteps);
      } else if (cursor && run.lastCursor) {
        pushCursorToHelper(run);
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
      recentActivityCount: activityLog.length,
      activeRuns,
      streamMode,
      nativeScreenCaptureAccess,
      globalMonitorAvailable,
      helperReady: Boolean(helperBin && proc && !proc.killed),
      error: compileError || null,
    };
  }

  async function startRecording({ pid = null, windowId = null, appName = '', fps = 60, codec: requestedCodec = '' } = {}) {
    if (destroyed) {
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
        const activeRun =
          runs.get(displayedRunKey) ||
          selectBestRun(activeConversationId, { includeAutoDisabled: true, includeDismissed: true });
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

      const currentRun = runs.get(displayedRunKey) || null;
      const targetDiffers =
        (hasPid && currentRun?.activeTarget?.pid !== numPid) ||
        (hasWid && currentRun?.activeTarget?.windowId !== numWid);

      if (!visible || !proc || proc.killed || targetDiffers) {
        const showRes = await show({
          pid: hasPid ? numPid : null,
          windowId: hasWid ? numWid : null,
          appName: typeof appName === 'string' ? appName : '',
          manual: true,
        });
        if (!showRes?.shown || !proc || proc.killed) {
          throw new CuaError(
            'RECORDING_UNAVAILABLE',
            showRes?.reason ? `Unable to start PiP stream for recording (${showRes.reason})` : 'Unable to start native PiP stream for recording',
          );
        }
      }

      if (destroyed) {
        throw new CuaError('DISCONNECTED', 'PiP manager has been destroyed');
      }

      const activeRun =
        runs.get(displayedRunKey) ||
        selectBestRun(activeConversationId, { includeAutoDisabled: true, includeDismissed: true });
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
    if (destroyed) {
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
        const durationMs = recordingState.startedAt ? Math.max(0, Date.now() - recordingState.startedAt) : recordingState.durationMs;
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
    if (!proc || proc.killed) {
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
      recordingState.windowId ||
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
    activityLogGen += 1;
    failAllFrameGrabs();
    const wasRecording = Boolean(
      recordingState.active || recordingState.starting || recordingState.stopping,
    );
    failRecordingWaiters(new CuaError('DISCONNECTED', 'PiP manager destroyed'));
    for (const run of runs.values()) {
      clearRunTimer(run);
      cancelCursorSequence(run);
    }
    runs.clear();
    activeStepStarts.clear();
    thumbnails.clear();
    displayedRunKey = '';
    lastShownSnapshot = null;
    recordingState = {
      ...recordingState,
      active: false,
      starting: false,
      stopping: false,
    };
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

  async function prewarmBinaryAsync() {
    if (destroyed || platform !== 'darwin' || helperBin) {
      return { available: Boolean(helperBin), binaryPath: helperBin };
    }
    if (prewarmPromise) return prewarmPromise;
    prewarmPromise = (async () => {
      const built =
        ensureBinary === ensureMacPipBinary
          ? await ensureMacPipBinaryAsync({ dataDir, platform })
          : ensureBinary({ dataDir, platform });
      if (destroyed) return built;
      if (built.available) {
        helperBin = built.binaryPath;
        compileError = '';
      } else {
        compileError = built.reason || 'pip_helper_unavailable';
      }
      return built;
    })().finally(() => {
      prewarmPromise = null;
    });
    return prewarmPromise;
  }

  async function probeNativeScreenCaptureAccessAsync({ force = false } = {}) {
    if (destroyed || platform !== 'darwin') {
      return nativeScreenCaptureAccess;
    }
    // Re-probe if forced, unknown, or previously denied while helper is idle (so newly granted TCC updates cleanly).
    const shouldSkip =
      !force &&
      (nativeScreenCaptureAccess === true ||
        (nativeScreenCaptureAccess === false && Boolean(proc && !proc.killed)));
    if (shouldSkip) {
      return nativeScreenCaptureAccess;
    }
    if (probePromise) return probePromise;
    probePromise = (async () => {
      try {
        const built = await prewarmBinaryAsync();
        if (!built?.available || !helperBin || destroyed) {
          return nativeScreenCaptureAccess;
        }
        const { stdout } = await execFileAsync(helperBin, ['--check-screen-access'], {
          encoding: 'utf8',
          timeout: 2_500,
        });
        const parsed = JSON.parse(String(stdout || '{}').trim() || '{}');
        if (typeof parsed.nativeScreenCaptureAccess === 'boolean') {
          nativeScreenCaptureAccess = parsed.nativeScreenCaptureAccess;
        }
      } catch {
        // Non-fatal; helper runtime events will still report access when spawned.
      }
      return nativeScreenCaptureAccess;
    })().finally(() => {
      probePromise = null;
    });
    return probePromise;
  }

  function probeNativeScreenCaptureAccess({ force = false } = {}) {
    if (destroyed || platform !== 'darwin') {
      return nativeScreenCaptureAccess;
    }
    if (!force && typeof nativeScreenCaptureAccess === 'boolean') {
      return nativeScreenCaptureAccess;
    }
    try {
      if (!helperBin) {
        const built = ensureBinary({ dataDir, platform });
        if (!built.available) {
          compileError = built.reason || 'pip_helper_unavailable';
          return nativeScreenCaptureAccess;
        }
        helperBin = built.binaryPath;
        compileError = '';
      }
      const out = execFileSync(helperBin, ['--check-screen-access'], {
        encoding: 'utf8',
        timeout: 2_500,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      const parsed = JSON.parse(out || '{}');
      if (typeof parsed.nativeScreenCaptureAccess === 'boolean') {
        nativeScreenCaptureAccess = parsed.nativeScreenCaptureAccess;
      }
    } catch {
      // Non-fatal; helper runtime events will still report access when spawned.
    }
    return nativeScreenCaptureAccess;
  }

  function syncConfig() {
    if (destroyed || !proc || proc.killed) return false;
    const s = settingsStore.get();
    if (s.pipVirtualCursor === false) {
      for (const run of runs.values()) {
        cancelCursorSequence(run);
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
    if (!helperBin && prewarmPromise) {
      void prewarmPromise.then(() => {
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
        reason: compileError || 'helper_unavailable',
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

    if (!proc || proc.killed || proc.exitCode !== null || (!visible && !isRecordingBusy())) {
      return { refreshed: false, reason: 'helper_idle' };
    }

    const curRun = runs.get(displayedRunKey) || null;
    const activeWid = curRun?.activeTarget?.windowId || recordingState.windowId || 0;
    const activePid = curRun?.activeTarget?.pid || recordingState.pid || 0;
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
      return { requested: false, nativeScreenCaptureAccess };
    }
    if (!ensureHelperProcess()) {
      return { requested: false, nativeScreenCaptureAccess };
    }
    sendHelper({ cmd: 'requestScreenCapture' });
    return { requested: true, nativeScreenCaptureAccess };
  }

  async function requestNativeScreenCaptureAccessAsync() {
    if (destroyed || platform !== 'darwin') {
      return { requested: false, nativeScreenCaptureAccess };
    }
    await prewarmBinaryAsync();
    return requestNativeScreenCaptureAccess();
  }

  return {
    show,
    hide,
    setExpanded,
    setPinned,
    reportActivity,
    recordGuardrailAudit,
    getActivityLog,
    clearActivityLog,
    getThumbnail,
    grabNativeFrame,
    startRecording,
    stopRecording,
    getRecordingStatus,
    getRecordingDir: () => resolvedRecordingDir,
    setActiveConversation,
    hasActiveRuns,
    hasActiveAgentRun,
    syncConfig,
    syncCoopConfig,
    showAnnotations,
    clearAnnotations,
    refreshTargetStream,
    prewarmBinaryAsync,
    probeNativeScreenCaptureAccess,
    probeNativeScreenCaptureAccessAsync,
    requestNativeScreenCaptureAccess,
    requestNativeScreenCaptureAccessAsync,
    getStatus,
    destroy,
  };
}

export function formatActionLabel(tool, app) {
  const map = {
    launch_app: '正在启动应用',
    kill_app: '正在关闭应用',
    bring_to_front: '正在置前窗口',
    clipboard_read: '正在读取剪贴板',
    clipboard_write: '正在写入剪贴板',
    get_window_state: '正在读取界面',
    get_desktop_state: '正在读取桌面',
    run_steps: '正在批量操作',
    run_script: '正在执行脚本',
    click: '正在点击',
    double_click: '正在双击',
    right_click: '正在右键',
    drag: '正在拖拽',
    move_cursor: '正在移动光标',
    type_text: '正在输入文本',
    press_key: '正在按键',
    hotkey: '正在执行快捷键',
    set_value: '正在设置控件值',
    scroll: '正在滚动',
    invoke_menu: '正在调用菜单',
    set_window_frame: '正在调整窗口',
    agent_display: '正在操作虚拟屏',
    verify_state: '正在校验状态',
    zoom: '正在放大查看',
    session_active: '正在后台操控',
    page: '正在操作页面',
    get_browser_state: '正在读取网页状态',
    browser_prepare: '正在准备浏览器',
    browser_navigate: '正在打开网页',
    browser_motion_policy: '正在设置动效策略',
    browser_click: '正在点击网页',
    browser_type: '正在输入网页文本',
    browser_select: '正在选择网页选项',
    browser_dialog: '正在处理网页弹窗',
    browser_set_input_files: '正在上传网页文件',
    browser_download: '正在下载网页文件',
    browser_pointer: '正在移动网页指针',
    annotate_screen: '正在标注屏幕',
    wait_for_user_step: '等待你的下一步',
    apps: '正在切换应用',
    computer: '正在操控窗口',
    browser: '正在操控浏览器',
    recording: '正在控制录制',
    parse_visual_regions: '正在解析视觉区域',
  };
  const verb = map[tool] || `正在执行 ${tool}`;
  return app ? `${verb} · ${app}` : verb;
}

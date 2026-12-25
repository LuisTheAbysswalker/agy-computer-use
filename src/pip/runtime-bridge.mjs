// Lightweight loopback discovery file + non-blocking activity notifier from MCP proxy to Sidecar (`src/pip/runtime-bridge.mjs`).

import { existsSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteJson, resolvePluginDataDir } from '../shared/settings.mjs';

export {
  BROWSER_VIEWPORT_CURSOR_TOOLS,
  CURSOR_ACTION_TOOLS,
  extractActivityFromToolCall,
  extractConversationIdFromSession,
  extractCursorHintFromToolArgs,
  extractCursorStepsFromToolArgs,
  extractSnapshotIdFromToken,
  GUI_ACTIVITY_TOOLS,
  INPUT_TEXT_PLACEHOLDER,
  isForegroundToolCall,
  parseElementsFromTreeMarkdown,
  parseRunStepItem,
  sanitizeStepSpec,
} from './tool-activity-parser.mjs';

export function resolveRuntimeFilePath(options = {}) {
  const env = options.env || process.env;
  if (env.AGY_CU_RUNTIME_PATH && env.AGY_CU_RUNTIME_PATH.trim()) {
    return env.AGY_CU_RUNTIME_PATH.trim();
  }
  return join(resolvePluginDataDir(options), 'runtime.json');
}

// Lightweight mtime+size cache keyed by filePath to avoid redundant sync file reads on MCP hot-path events.
const runtimeEndpointCache = new Map();
const MAX_RUNTIME_CACHE_ENTRIES = 8;

export function writeRuntimeEndpoint({ origin, port, token, pid = process.pid, filePath = resolveRuntimeFilePath() }) {
  try {
    atomicWriteJson(filePath, { origin, port, token, pid, updatedAt: Date.now() });
    runtimeEndpointCache.delete(filePath);
    return true;
  } catch {
    return false;
  }
}

export function clearRuntimeEndpoint({ pid = process.pid, filePath = resolveRuntimeFilePath() } = {}) {
  try {
    if (!existsSync(filePath)) {
      runtimeEndpointCache.delete(filePath);
      return;
    }
    const raw = JSON.parse(readFileSync(filePath, 'utf8'));
    if (raw?.pid && raw.pid !== pid) return;
    unlinkSync(filePath);
    runtimeEndpointCache.delete(filePath);
  } catch {
    // Ignore cleanup errors.
  }
}

export function readRuntimeEndpoint(filePath = resolveRuntimeFilePath()) {
  try {
    const st = statSync(filePath);
    if (!st.isFile()) {
      runtimeEndpointCache.delete(filePath);
      return null;
    }
    const cached = runtimeEndpointCache.get(filePath);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      return cached.value ? { ...cached.value } : null;
    }
    const raw = JSON.parse(readFileSync(filePath, 'utf8'));
    const value = raw?.origin && raw?.token ? raw : null;
    if (runtimeEndpointCache.size >= MAX_RUNTIME_CACHE_ENTRIES && !runtimeEndpointCache.has(filePath)) {
      const oldestKey = runtimeEndpointCache.keys().next().value;
      if (oldestKey !== undefined) runtimeEndpointCache.delete(oldestKey);
    }
    runtimeEndpointCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, value });
    return value ? { ...value } : null;
  } catch {
    runtimeEndpointCache.delete(filePath);
    return null;
  }
}

export const MAX_PENDING_ACTIVITY_NOTIFICATIONS = 64;
const activityNotifyQueues = new Map();

function dropOldestLowPriorityItem(queue) {
  const cursorIdx = queue.findIndex((item) => item?.payload?.phase === 'cursor');
  if (cursorIdx !== -1) {
    queue.splice(cursorIdx, 1);
    return;
  }
  const nonTerminalIdx = queue.findIndex(
    (item) => item?.payload?.phase !== 'finish' && item?.payload?.phase !== 'end' && !item?.payload?.ended,
  );
  if (nonTerminalIdx !== -1) {
    queue.splice(nonTerminalIdx, 1);
    return;
  }
  queue.shift();
}

async function drainActivityNotifyQueue(queueKey, state) {
  if (state.draining) return;
  state.draining = true;
  try {
    while (state.queue.length > 0) {
      const item = state.queue.shift();
      const endpoint = readRuntimeEndpoint(item.filePath);
      if (!endpoint) continue;
      try {
        await item.fetchFn(`${endpoint.origin}/api/pip/activity`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Sidecar-Token': endpoint.token,
          },
          body: JSON.stringify(item.payload),
          signal: AbortSignal.timeout(1_200),
        });
      } catch {
        // Never block or throw inside MCP hot path; continue draining subsequent events in FIFO order.
      }
    }
  } finally {
    state.draining = false;
    if (state.queue.length > 0) {
      void drainActivityNotifyQueue(queueKey, state);
    } else if (activityNotifyQueues.get(queueKey) === state) {
      activityNotifyQueues.delete(queueKey);
    }
  }
}

/**
 * Serialized, bounded FIFO fire-and-forget notification to the local Sidecar so floating PiP pops up
 * instantaneously without adding latency to the MCP tool call, while guaranteeing a fast tool's `finish`
 * POST can never overtake its own `start` POST.
 */
export function notifySidecarActivity(
  payload,
  { filePath = resolveRuntimeFilePath(), fetchFn = globalThis.fetch } = {},
) {
  if (!payload || typeof fetchFn !== 'function') return;
  const endpoint = readRuntimeEndpoint(filePath);
  if (!endpoint) return;
  try {
    const queueKey = String(filePath || '');
    let state = activityNotifyQueues.get(queueKey);
    if (!state) {
      state = { queue: [], draining: false };
      activityNotifyQueues.set(queueKey, state);
    }
    if (state.queue.length >= MAX_PENDING_ACTIVITY_NOTIFICATIONS) {
      dropOldestLowPriorityItem(state.queue);
    }
    state.queue.push({ payload, filePath, fetchFn });
    if (!state.draining) {
      void drainActivityNotifyQueue(queueKey, state);
    }
  } catch {
    // Never block or throw inside MCP hot path.
  }
}

async function postSidecarJson(
  pathname,
  payload,
  {
    filePath = resolveRuntimeFilePath(),
    fetchFn = globalThis.fetch,
    timeoutMs,
    defaultTimeoutMs,
    signal = null,
    includeOk = true,
    includeReachable = true,
    unavailableCode = 'SIDECAR_UNAVAILABLE',
    abortError,
    missingEndpointError,
    requestFailedError,
    onHttpError,
  },
) {
  const baseFail = (extra) => {
    const out = {};
    if (includeOk) out.ok = false;
    if (includeReachable) out.reachable = false;
    return { ...out, ...extra };
  };

  if (typeof fetchFn !== 'function') {
    return baseFail({ code: unavailableCode, error: 'Fetch implementation unavailable' });
  }
  if (signal?.aborted) {
    return baseFail({ aborted: true, code: 'CANCELLED', error: abortError });
  }
  const endpoint = readRuntimeEndpoint(filePath);
  if (!endpoint) {
    return baseFail({ code: unavailableCode, error: missingEndpointError });
  }
  const safeTimeout =
    Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : defaultTimeoutMs;
  const timeoutSignal = AbortSignal.timeout(safeTimeout);
  const combinedSignal =
    signal && typeof AbortSignal.any === 'function'
      ? AbortSignal.any([signal, timeoutSignal])
      : signal || timeoutSignal;
  try {
    const res = await fetchFn(`${endpoint.origin}${pathname}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sidecar-Token': endpoint.token,
      },
      body: JSON.stringify(payload || {}),
      signal: combinedSignal,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || typeof data !== 'object') {
      return onHttpError(res, data);
    }
    return includeReachable ? { reachable: true, ...data } : data;
  } catch (err) {
    if (signal?.aborted) {
      return baseFail({ aborted: true, code: 'CANCELLED', error: abortError });
    }
    return baseFail({
      code: unavailableCode,
      error: err?.message || requestFailedError,
    });
  }
}

/**
 * Synchronous-style (awaited) preflight check against local Sidecar `/api/agent/preflight`.
 * Returns `{ reachable: false, code: 'SIDECAR_UNAVAILABLE', error }` if Sidecar is offline or errors,
 * or `{ reachable: true, ...responseJson }` when Sidecar answered cleanly.
 */
export async function preflightSidecarAction(
  payload,
  { filePath = resolveRuntimeFilePath(), fetchFn = globalThis.fetch, timeoutMs = 185_000, signal = null } = {},
) {
  return postSidecarJson('/api/agent/preflight', payload, {
    filePath,
    fetchFn,
    timeoutMs,
    defaultTimeoutMs: 185_000,
    signal,
    includeOk: false,
    includeReachable: true,
    unavailableCode: 'SIDECAR_UNAVAILABLE',
    abortError: 'Preflight aborted by caller',
    missingEndpointError: 'Sidecar runtime endpoint not found',
    requestFailedError: 'Sidecar preflight request failed',
    onHttpError: (res, data) => ({
      reachable: false,
      code: 'SIDECAR_UNAVAILABLE',
      error: data?.error || `Sidecar preflight returned HTTP ${res.status}`,
    }),
  });
}

/**
 * Forward local synthetic `annotate_screen` MCP calls directly to Sidecar `POST /api/annotate`.
 */
export async function annotateSidecarScreen(
  payload,
  { filePath = resolveRuntimeFilePath(), fetchFn = globalThis.fetch, timeoutMs = 5_000, signal = null } = {},
) {
  return postSidecarJson('/api/annotate', payload, {
    filePath,
    fetchFn,
    timeoutMs,
    defaultTimeoutMs: 5_000,
    signal,
    includeOk: true,
    includeReachable: false,
    unavailableCode: 'SIDECAR_UNAVAILABLE',
    abortError: 'Annotate request aborted by caller',
    missingEndpointError: 'AGY Computer Use Sidecar is not running; cannot draw screen annotations.',
    requestFailedError: 'Sidecar /api/annotate request failed',
    onHttpError: (res, data) => ({
      ok: false,
      code: data?.code || 'ANNOTATE_FAILED',
      error: data?.error || `Sidecar /api/annotate returned HTTP ${res.status}`,
    }),
  });
}

/**
 * Forward local synthetic `wait_for_user_step` MCP calls directly to Sidecar `POST /api/coop/step/wait`.
 * Supports AbortSignal so `notifications/cancelled` aborts the long-poll cleanly without forwarding upstream.
 */
export async function waitForSidecarUserStep(
  payload,
  { filePath = resolveRuntimeFilePath(), fetchFn = globalThis.fetch, timeoutMs = 135_000, signal = null } = {},
) {
  return postSidecarJson('/api/coop/step/wait', payload, {
    filePath,
    fetchFn,
    timeoutMs,
    defaultTimeoutMs: 135_000,
    signal,
    includeOk: true,
    includeReachable: true,
    unavailableCode: 'GUIDED_STEP_SIDECAR_UNAVAILABLE',
    abortError: 'Guided step wait aborted by caller',
    missingEndpointError:
      'AGY Computer Use Sidecar is not running; cannot wait for user step [GUIDED_STEP_SIDECAR_UNAVAILABLE].',
    requestFailedError: 'Sidecar /api/coop/step/wait request failed',
    onHttpError: (res, data) => ({
      ok: false,
      reachable: Boolean(data?.code),
      code: data?.code || 'GUIDED_STEP_SIDECAR_UNAVAILABLE',
      error: data?.error || `Sidecar /api/coop/step/wait returned HTTP ${res.status}`,
    }),
  });
}

/**
 * Forward optional local synthetic `run_macro` MCP calls directly to Sidecar `POST /api/macros/run`.
 */
export async function runSidecarMacro(
  payload,
  { filePath = resolveRuntimeFilePath(), fetchFn = globalThis.fetch, timeoutMs = 120_000, signal = null } = {},
) {
  return postSidecarJson('/api/macros/run', payload, {
    filePath,
    fetchFn,
    timeoutMs,
    defaultTimeoutMs: 120_000,
    signal,
    includeOk: true,
    includeReachable: true,
    unavailableCode: 'SIDECAR_UNAVAILABLE',
    abortError: 'Macro run aborted by caller',
    missingEndpointError: 'AGY Computer Use Sidecar is not running; cannot execute desktop macro.',
    requestFailedError: 'Sidecar /api/macros/run request failed',
    onHttpError: (res, data) => ({
      ok: false,
      reachable: true,
      code: data?.code || 'MACRO_RUN_FAILED',
      error: data?.error || `Sidecar /api/macros/run returned HTTP ${res.status}`,
    }),
  });
}

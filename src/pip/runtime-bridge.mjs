// Lightweight loopback discovery file + non-blocking activity notifier from MCP proxy to Sidecar (`src/pip/runtime-bridge.mjs`).

import { existsSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteJson, resolvePluginDataDir } from '../shared/settings.mjs';

export const INPUT_TEXT_PLACEHOLDER = '<INPUT_TEXT>';

export const GUI_ACTIVITY_TOOLS = new Set([
  'launch_app',
  'kill_app',
  'bring_to_front',
  'clipboard_read',
  'clipboard_write',
  'get_window_state',
  'get_desktop_state',
  'run_steps',
  'run_script',
  'click',
  'double_click',
  'right_click',
  'drag',
  'type_text',
  'press_key',
  'hotkey',
  'set_value',
  'scroll',
  'invoke_menu',
  'set_window_frame',
  'agent_display',
  'verify_state',
  'zoom',
]);

const STRUCTURAL_NUMERIC_KEYS = Object.freeze([
  'pid',
  'window_id',
  'x',
  'y',
  'from_x',
  'from_y',
  'to_x',
  'to_y',
  'nth',
  'delta_x',
  'delta_y',
]);

const STRUCTURAL_STRING_KEYS = Object.freeze([
  'app',
  'button',
  'role',
  'name',
  'key',
  'direction',
]);

const STRUCTURAL_ARRAY_KEYS = Object.freeze(['keys', 'menu_path']);

function sanitizeStructuralArgs(args) {
  const out = {};
  if (!args || typeof args !== 'object') return out;

  for (const key of STRUCTURAL_NUMERIC_KEYS) {
    const raw = key === 'window_id' && args.window_id === undefined ? args.windowId : args[key];
    if (raw === null || raw === undefined || raw === '') continue;
    const num = Number(raw);
    if (!Number.isFinite(num)) continue;
    if (key === 'pid' || key === 'window_id') {
      if (Number.isInteger(num) && num > 0) out[key] = num;
    } else if (key === 'nth') {
      if (Number.isInteger(num) && num >= 0) out[key] = num;
    } else {
      out[key] = Math.round(num * 100) / 100;
    }
  }

  for (const key of STRUCTURAL_STRING_KEYS) {
    const raw = args[key];
    if (typeof raw !== 'string') continue;
    const clean = raw.trim().slice(0, 96);
    if (clean) out[key] = clean;
  }

  for (const key of STRUCTURAL_ARRAY_KEYS) {
    const raw = args[key];
    if (Array.isArray(raw)) {
      const cleaned = raw
        .filter((item) => typeof item === 'string' && item.trim())
        .slice(0, 12)
        .map((item) => item.trim().slice(0, 48));
      if (cleaned.length > 0) out[key] = cleaned;
    } else if (key === 'menu_path' && typeof raw === 'string' && raw.trim()) {
      out[key] = raw.trim().slice(0, 96);
    }
  }

  return out;
}

export function sanitizeStepSpec(toolName, args = {}, depth = 0) {
  const cleanTool = typeof toolName === 'string' ? toolName.trim().slice(0, 64) : '';
  if (!cleanTool) return null;

  const cleanArgs = sanitizeStructuralArgs(args);

  // Privacy invariant: NEVER store clipboard content, and ALWAYS redact input text/value.
  if (cleanTool === 'type_text') {
    cleanArgs.text = INPUT_TEXT_PLACEHOLDER;
  } else if (cleanTool === 'set_value') {
    cleanArgs.value = INPUT_TEXT_PLACEHOLDER;
  } else if (cleanTool === 'clipboard_read' || cleanTool === 'clipboard_write') {
    // Metadata only: keep at most structural target identifiers (pid/window_id/app), zero clipboard data.
    for (const k of Object.keys(cleanArgs)) {
      if (k !== 'pid' && k !== 'window_id' && k !== 'app') {
        delete cleanArgs[k];
      }
    }
    return { tool: cleanTool, args: cleanArgs };
  }

  if (cleanTool === 'run_steps' && depth === 0 && Array.isArray(args?.steps)) {
    const cleanSteps = [];
    for (const step of args.steps) {
      if (cleanSteps.length >= MAX_CURSOR_STEPS) break;
      if (!step || typeof step !== 'object') continue;
      const stepTool = String(step.tool || step.action || '').trim();
      if (!stepTool) continue;
      const stepArgs =
        (step.args && typeof step.args === 'object' && step.args) ||
        (step.arguments && typeof step.arguments === 'object' && step.arguments) ||
        step;
      const subSpec = sanitizeStepSpec(stepTool, stepArgs, depth + 1);
      if (subSpec) cleanSteps.push(subSpec);
    }
    return { tool: 'run_steps', args: cleanArgs, steps: cleanSteps };
  }

  return { tool: cleanTool, args: cleanArgs };
}

export function isForegroundToolCall(toolName, args = {}) {
  if (toolName === 'bring_to_front') return true;
  if (args && typeof args === 'object') {
    if (args.delivery_mode === 'foreground') return true;
    if (toolName === 'run_steps' && Array.isArray(args.steps)) {
      for (const step of args.steps) {
        if (!step || typeof step !== 'object') continue;
        const stepTool = String(step.tool || step.action || '').trim();
        const stepArgs =
          (step.args && typeof step.args === 'object' && step.args) ||
          (step.arguments && typeof step.arguments === 'object' && step.arguments) ||
          step;
        if (stepTool === 'bring_to_front' || stepArgs?.delivery_mode === 'foreground') {
          return true;
        }
      }
    }
  }
  return false;
}

export const CURSOR_ACTION_TOOLS = new Set([
  'click',
  'double_click',
  'right_click',
  'drag',
  'scroll',
  'type_text',
  'set_value',
  'run_steps',
]);

const MAX_CURSOR_STEPS = 32;

function parseFiniteCoord(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function parseElementTokenRow(token) {
  if (typeof token !== 'string') return { snapshotId: '', elementIndex: null };
  const m = token.trim().match(/^([a-z][0-9a-f]{4,}):(\d+)$/i);
  if (!m) return { snapshotId: '', elementIndex: null };
  const idx = Number(m[2]);
  return {
    snapshotId: m[1],
    elementIndex: Number.isInteger(idx) && idx >= 0 ? idx : null,
  };
}

function extractSingleCursorStep(toolName, args = {}, { resolveElement = null, defaultDelayMs = 0 } = {}) {
  if (!args || typeof args !== 'object') return null;
  if (!CURSOR_ACTION_TOOLS.has(toolName) || toolName === 'run_steps') return null;

  const scope = String(args.scope || args.target?.kind || 'window').toLowerCase();
  const coordSpace = scope === 'desktop' ? 'screen' : 'window';
  const button =
    toolName === 'right_click'
      ? 'right'
      : typeof args.button === 'string' && args.button
        ? args.button
        : 'left';
  const postActionWait =
    typeof args.post_action_wait === 'string' && args.post_action_wait
      ? args.post_action_wait.trim().toLowerCase()
      : 'default';
  const rawDelay = Number(args.delay_ms ?? defaultDelayMs);
  const delayMs = Number.isFinite(rawDelay) && rawDelay > 0 ? Math.min(2_000, Math.round(rawDelay)) : 0;

  if (args.from_zoom !== true) {
    if (toolName === 'drag') {
      const fromX = parseFiniteCoord(args.from_x);
      const fromY = parseFiniteCoord(args.from_y);
      const toX = parseFiniteCoord(args.to_x);
      const toY = parseFiniteCoord(args.to_y);
      if (toX !== null && toY !== null) {
        return {
          coordSpace,
          x: toX,
          y: toY,
          fromX,
          fromY,
          action: 'drag',
          button,
          postActionWait,
          delayMs,
        };
      }
    } else {
      const x = parseFiniteCoord(args.x);
      const y = parseFiniteCoord(args.y);
      if (x !== null && y !== null) {
        return {
          coordSpace,
          x,
          y,
          fromX: null,
          fromY: null,
          action: toolName,
          button,
          postActionWait,
          delayMs,
        };
      }
    }
  }

  const elementToken = typeof args.element_token === 'string' ? args.element_token.trim() : '';
  const parsedTok = parseElementTokenRow(elementToken);
  const resolvedEl =
    parsedTok.snapshotId && parsedTok.elementIndex !== null && typeof resolveElement === 'function'
      ? resolveElement(parsedTok.snapshotId, parsedTok.elementIndex)
      : null;

  const role = String(args.role || resolvedEl?.role || '').trim().slice(0, 48);
  const name = String(args.name || args.title || args.label || resolvedEl?.name || '').trim().slice(0, 64);
  const rawNth = args.nth !== undefined && args.nth !== null ? Number(args.nth) : null;
  const nth = Number.isInteger(rawNth) && rawNth >= 0 ? rawNth : null;

  if (parsedTok.elementIndex !== null || name || role) {
    return {
      coordSpace: 'screen',
      x: null,
      y: null,
      fromX: null,
      fromY: null,
      action: toolName,
      button,
      elementIndex: parsedTok.elementIndex,
      role,
      name,
      nth,
      postActionWait,
      delayMs,
    };
  }
  return null;
}

export function extractCursorStepsFromToolArgs(toolName, args = {}, { resolveElement = null } = {}) {
  if (!args || typeof args !== 'object') return [];
  if (toolName === 'run_steps' && Array.isArray(args.steps)) {
    const rawBatchDelay = Number(args.delay_ms);
    const batchDelayMs =
      Number.isFinite(rawBatchDelay) && rawBatchDelay > 0 ? Math.min(2_000, Math.round(rawBatchDelay)) : 0;
    const steps = [];
    for (const step of args.steps) {
      if (steps.length >= MAX_CURSOR_STEPS) break;
      if (!step || typeof step !== 'object') continue;
      const stepTool = String(step.tool || step.action || '').trim();
      const stepArgs =
        (step.args && typeof step.args === 'object' && step.args) ||
        (step.arguments && typeof step.arguments === 'object' && step.arguments) ||
        step;
      const extracted = extractSingleCursorStep(stepTool || 'click', stepArgs, {
        resolveElement,
        defaultDelayMs: batchDelayMs,
      });
      if (extracted) steps.push(extracted);
    }
    return steps;
  }
  const single = extractSingleCursorStep(toolName, args, { resolveElement });
  return single ? [single] : [];
}

export function extractCursorHintFromToolArgs(toolName, args = {}) {
  if (!args || typeof args !== 'object') return null;
  if (toolName === 'run_steps' && Array.isArray(args.steps)) {
    for (let i = args.steps.length - 1; i >= 0; i -= 1) {
      const step = args.steps[i];
      if (!step || typeof step !== 'object') continue;
      const stepTool = String(step.tool || step.action || step.name || '').trim();
      const stepArgs =
        (step.args && typeof step.args === 'object' && step.args) ||
        (step.arguments && typeof step.arguments === 'object' && step.arguments) ||
        step;
      const nested = extractCursorHintFromToolArgs(stepTool || 'click', stepArgs);
      if (nested) return nested;
    }
    return null;
  }
  if (!CURSOR_ACTION_TOOLS.has(toolName)) return null;
  // Coordinates inside a zoomed crop are not full-window points; let get_agent_cursor_state supply post-translation screen coords.
  if (args.from_zoom === true) return null;
  const scope = String(args.scope || args.target?.kind || 'window').toLowerCase();
  const coordSpace = scope === 'desktop' ? 'screen' : 'window';
  const button =
    toolName === 'right_click'
      ? 'right'
      : typeof args.button === 'string' && args.button
        ? args.button
        : 'left';

  if (toolName === 'drag') {
    const fromX = parseFiniteCoord(args.from_x);
    const fromY = parseFiniteCoord(args.from_y);
    const toX = parseFiniteCoord(args.to_x);
    const toY = parseFiniteCoord(args.to_y);
    if (toX !== null && toY !== null) {
      return {
        coordSpace,
        x: toX,
        y: toY,
        fromX,
        fromY,
        action: 'drag',
        button,
      };
    }
    return null;
  }

  const x = parseFiniteCoord(args.x);
  const y = parseFiniteCoord(args.y);
  if (x !== null && y !== null) {
    return {
      coordSpace,
      x,
      y,
      fromX: null,
      fromY: null,
      action: toolName,
      button,
    };
  }
  return null;
}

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

export function extractSnapshotIdFromToken(token) {
  if (typeof token !== 'string') return '';
  const m = token.trim().match(/^([a-z][0-9a-f]{4,}):\d+$/i);
  return m ? m[1] : '';
}

function readTargetFields(obj) {
  if (!obj || typeof obj !== 'object') {
    return { pid: null, windowId: null, app: '', elementToken: '' };
  }
  const rawPid = Number(obj.pid);
  const rawWid = Number(obj.window_id ?? obj.windowId);
  const app = String(obj.app || obj.name || obj.app_name || obj.bundle_id || '').trim();
  const elementToken = typeof obj.element_token === 'string' ? obj.element_token.trim() : '';
  return {
    pid: Number.isInteger(rawPid) && rawPid > 0 ? rawPid : null,
    windowId: Number.isInteger(rawWid) && rawWid > 0 ? rawWid : null,
    app,
    elementToken,
  };
}

export function extractConversationIdFromSession(session) {
  if (typeof session !== 'string') return '';
  const m = session
    .trim()
    .match(/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[:_-]|$)/i);
  return m ? m[1] : '';
}

export function parseElementsFromTreeMarkdown(markdown) {
  if (typeof markdown !== 'string' || !markdown) return null;
  const map = new Map();
  const lines = markdown.split('\n');
  for (const line of lines) {
    if (map.size >= 400) break;
    const m = line.match(/^\s*-\s*\[(\d+)\]\s+([A-Za-z][A-Za-z0-9_]*)(?:\s+(?:"([^"\n]{1,64})"|\(([^)\n]{1,64})\)))?/);
    if (!m) continue;
    const idx = Number(m[1]);
    if (!Number.isInteger(idx) || idx < 0) continue;
    const role = m[2];
    const name = String(m[3] || m[4] || '').trim();
    map.set(idx, { role, name });
  }
  return map.size > 0 ? map : null;
}

export function extractActivityFromToolCall(
  toolName,
  args = {},
  { resolveSnapshot = null, resolveElement = null, conversationId = '' } = {},
) {
  const session = typeof args?.session === 'string' ? args.session : '';
  let cleanConvId = String(
    conversationId ||
      args?.conversation_id ||
      args?._conversation_id ||
      extractConversationIdFromSession(session) ||
      '',
  ).trim();

  if (toolName === 'end_session') {
    return {
      tool: 'end_session',
      session,
      conversationId: cleanConvId,
      phase: 'end',
      ended: true,
    };
  }
  if (!GUI_ACTIVITY_TOOLS.has(toolName)) return null;

  const top = readTargetFields(args);
  let { pid, windowId, app, elementToken } = top;

  // For batched `run_steps`, also inspect nested steps and observe target if top-level omitted them.
  if (toolName === 'run_steps' && args && typeof args === 'object') {
    const nestedSources = [];
    if (Array.isArray(args.steps)) {
      for (const step of args.steps) {
        if (step && typeof step === 'object') {
          nestedSources.push(step);
          if (step.args && typeof step.args === 'object') nestedSources.push(step.args);
          if (step.arguments && typeof step.arguments === 'object') nestedSources.push(step.arguments);
        }
      }
    }
    if (args.observe && typeof args.observe === 'object') {
      nestedSources.push(args.observe);
    }
    for (const src of nestedSources) {
      const f = readTargetFields(src);
      if (!pid && f.pid) pid = f.pid;
      if (!windowId && f.windowId) windowId = f.windowId;
      if (!app && f.app) app = f.app;
      if (!elementToken && f.elementToken) elementToken = f.elementToken;
      if (pid && windowId) break;
    }
  }

  // Element tokens (`<snapshot_id>:<row>`) carry implicit target identity when pid/window_id are omitted.
  if (elementToken && typeof resolveSnapshot === 'function') {
    const snapId = extractSnapshotIdFromToken(elementToken);
    if (snapId) {
      const cached = resolveSnapshot(snapId);
      if (cached && typeof cached === 'object') {
        if (!pid && cached.pid) pid = cached.pid;
        if (!windowId && cached.windowId) windowId = cached.windowId;
        if (!app && cached.app) app = cached.app;
        if (!cleanConvId && cached.conversationId) cleanConvId = cached.conversationId;
      }
    }
  }

  const cursorHint = extractCursorHintFromToolArgs(toolName, args);
  const cursorSteps = extractCursorStepsFromToolArgs(toolName, args, { resolveElement });
  const foreground = isForegroundToolCall(toolName, args);
  const stepSpec = sanitizeStepSpec(toolName, args);
  const activity = {
    tool: toolName,
    pid,
    windowId,
    app,
    session,
    conversationId: cleanConvId,
    phase: 'start',
    ended: false,
    foreground,
    stepSpec,
  };
  if (cursorHint) {
    activity.cursor = cursorHint;
  }
  if (cursorSteps.length > 0) {
    activity.cursorSteps = cursorSteps;
  }
  return activity;
}

/**
 * Fire-and-forget notification to the local Sidecar so floating PiP pops up instantaneously
 * without adding latency to the MCP tool call.
 */
export function notifySidecarActivity(
  payload,
  { filePath = resolveRuntimeFilePath(), fetchFn = globalThis.fetch } = {},
) {
  if (!payload || typeof fetchFn !== 'function') return;
  const endpoint = readRuntimeEndpoint(filePath);
  if (!endpoint) return;
  try {
    void fetchFn(`${endpoint.origin}/api/pip/activity`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sidecar-Token': endpoint.token,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(1_200),
    }).catch(() => {});
  } catch {
    // Never block or throw inside MCP hot path.
  }
}

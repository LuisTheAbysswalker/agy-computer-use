// Lightweight loopback discovery file + non-blocking activity notifier from MCP proxy to Sidecar (`src/pip/runtime-bridge.mjs`).

import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteJson, resolvePluginDataDir } from '../shared/settings.mjs';

export const GUI_ACTIVITY_TOOLS = new Set([
  'launch_app',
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

function parseFiniteCoord(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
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

export function writeRuntimeEndpoint({ origin, port, token, pid = process.pid, filePath = resolveRuntimeFilePath() }) {
  try {
    atomicWriteJson(filePath, { origin, port, token, pid, updatedAt: Date.now() });
    return true;
  } catch {
    return false;
  }
}

export function clearRuntimeEndpoint({ pid = process.pid, filePath = resolveRuntimeFilePath() } = {}) {
  try {
    if (!existsSync(filePath)) return;
    const raw = JSON.parse(readFileSync(filePath, 'utf8'));
    if (raw?.pid && raw.pid !== pid) return;
    unlinkSync(filePath);
  } catch {
    // Ignore cleanup errors.
  }
}

export function readRuntimeEndpoint(filePath = resolveRuntimeFilePath()) {
  try {
    if (!existsSync(filePath)) return null;
    const raw = JSON.parse(readFileSync(filePath, 'utf8'));
    if (!raw?.origin || !raw?.token) return null;
    return raw;
  } catch {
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

export function extractActivityFromToolCall(
  toolName,
  args = {},
  { resolveSnapshot = null, conversationId = '' } = {},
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
  const activity = {
    tool: toolName,
    pid,
    windowId,
    app,
    session,
    conversationId: cleanConvId,
    phase: 'start',
    ended: false,
  };
  if (cursorHint) {
    activity.cursor = cursorHint;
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

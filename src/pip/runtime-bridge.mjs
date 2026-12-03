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

export function extractActivityFromToolCall(toolName, args = {}) {
  if (toolName === 'end_session') {
    return {
      tool: 'end_session',
      session: typeof args?.session === 'string' ? args.session : '',
      ended: true,
    };
  }
  if (!GUI_ACTIVITY_TOOLS.has(toolName)) return null;

  const pid = Number(args?.pid);
  const windowId = Number(args?.window_id ?? args?.windowId);
  const app = String(args?.app || args?.name || args?.bundle_id || '').trim();
  const session = typeof args?.session === 'string' ? args.session : '';

  return {
    tool: toolName,
    pid: Number.isInteger(pid) && pid > 0 ? pid : null,
    windowId: Number.isInteger(windowId) && windowId > 0 ? windowId : null,
    app,
    session,
    ended: false,
  };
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
      signal: AbortSignal.timeout(500),
    }).catch(() => {});
  } catch {
    // Never block or throw inside MCP hot path.
  }
}

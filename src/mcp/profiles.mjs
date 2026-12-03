// Curated MCP tool profiles to cut schema token overhead and avoid browser-tool conflicts (`src/mcp/profiles.mjs`).

export const DESKTOP_CORE_TOOLS = Object.freeze([
  // App & Window Management
  'list_apps',
  'list_windows',
  'launch_app',
  'kill_app',
  'bring_to_front',
  'set_window_frame',
  'agent_display',

  // Observation & Verification
  'get_window_state',
  'get_desktop_state',
  'verify_state',
  'zoom',
  'get_screen_size',

  // Batched & Direct Input + Native Menus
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

  // Clipboard
  'clipboard_read',
  'clipboard_write',

  // Session & Diagnostics
  'start_session',
  'end_session',
  'get_session',
  'list_sessions',
  'check_permissions',
  'health_report',
  'get_guide',
]);

export const MINIMAL_TOOLS = Object.freeze([
  'list_apps',
  'list_windows',
  'launch_app',
  'set_window_frame',
  'agent_display',
  'get_window_state',
  'verify_state',
  'run_steps',
  'run_script',
  'invoke_menu',
  'clipboard_read',
  'clipboard_write',
  'start_session',
  'end_session',
  'check_permissions',
  'get_guide',
]);

const DESKTOP_SET = new Set(DESKTOP_CORE_TOOLS);
const MINIMAL_SET = new Set(MINIMAL_TOOLS);

export function normalizeProfile(raw = process.env.AGY_CU_TOOL_PROFILE) {
  const val = String(raw || 'desktop').trim().toLowerCase();
  if (val === 'full' || val === 'minimal' || val === 'desktop') return val;
  return 'desktop';
}

export function isToolAllowed(toolName, profile = 'desktop') {
  const p = normalizeProfile(profile);
  if (p === 'full') return true;
  if (p === 'minimal') return MINIMAL_SET.has(toolName);
  return DESKTOP_SET.has(toolName);
}

export function filterToolList(tools, profile = 'desktop') {
  if (!Array.isArray(tools)) return [];
  const p = normalizeProfile(profile);
  if (p === 'full') return tools;
  return tools.filter((t) => t && typeof t.name === 'string' && isToolAllowed(t.name, p));
}

// Curated MCP tool profiles to cut schema token overhead and avoid browser-tool conflicts (`src/mcp/profiles.mjs`).

export const PACKED_CORE_TOOLS = Object.freeze([
  'apps',
  'computer',
  'annotate_screen',
  'wait_for_user_step',
]);

export const PACKED_BROWSER_TOOLS = Object.freeze([
  'apps',
  'computer',
  'browser',
  'annotate_screen',
  'wait_for_user_step',
]);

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
  'parse_visual_regions',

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

  // Local Synthetic Guidance & Interactive Coaching (AGY Computer Use v0.4.0 / v0.5.0)
  'annotate_screen',
  'wait_for_user_step',
]);

export const DESKTOP_BROWSER_TOOLS = Object.freeze([
  ...DESKTOP_CORE_TOOLS,
  // Curated Browser Tools (12 real cua-driver browser tools)
  'page',
  'get_browser_state',
  'browser_prepare',
  'browser_navigate',
  'browser_motion_policy',
  'browser_click',
  'browser_type',
  'browser_select',
  'browser_dialog',
  'browser_set_input_files',
  'browser_download',
  'browser_pointer',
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
  'annotate_screen',
  'wait_for_user_step',
]);

const PACKED_CORE_SET = new Set(PACKED_CORE_TOOLS);
const PACKED_BROWSER_SET = new Set(PACKED_BROWSER_TOOLS);
const DESKTOP_SET = new Set(DESKTOP_CORE_TOOLS);
const DESKTOP_BROWSER_SET = new Set(DESKTOP_BROWSER_TOOLS);
const MINIMAL_SET = new Set(MINIMAL_TOOLS);

export function normalizeProfile(raw = process.env.AGY_CU_TOOL_PROFILE) {
  const val = String(raw || 'desktop').trim().toLowerCase();
  if (
    val === 'packed' ||
    val === 'packed+browser' ||
    val === 'full' ||
    val === 'minimal' ||
    val === 'desktop' ||
    val === 'desktop+browser'
  ) {
    return val;
  }
  return 'desktop';
}

export function isPackedProfile(profile) {
  const p = normalizeProfile(profile);
  return p === 'packed' || p === 'packed+browser';
}

export function parseToolNameList(raw) {
  if (!raw) return [];
  const items = Array.isArray(raw) ? raw : String(raw).split(',');
  return items.map((s) => String(s || '').trim()).filter(Boolean);
}

/**
 * Create a tool-filtering policy supporting base profiles
 * (`packed`, `packed+browser`, `desktop`, `desktop+browser`, `minimal`, `full`)
 * plus optional `AGY_CU_EXTRA_TOOLS` / `AGY_CU_DISABLE_TOOLS` overrides.
 */
export function createToolPolicy({
  profile,
  extraTools,
  disableTools,
  env = process.env,
} = {}) {
  const resolvedProfile = normalizeProfile(profile ?? env.AGY_CU_TOOL_PROFILE);
  const extras = new Set(parseToolNameList(extraTools ?? env.AGY_CU_EXTRA_TOOLS));
  const disabled = new Set(parseToolNameList(disableTools ?? env.AGY_CU_DISABLE_TOOLS));

  const isAllowed = (toolName) => {
    if (typeof toolName !== 'string' || !toolName) return false;
    if (disabled.has(toolName)) return false;
    if (resolvedProfile === 'full') return true;
    if (extras.has(toolName)) return true;
    if (resolvedProfile === 'packed') return PACKED_CORE_SET.has(toolName);
    if (resolvedProfile === 'packed+browser') return PACKED_BROWSER_SET.has(toolName);
    if (resolvedProfile === 'minimal') return MINIMAL_SET.has(toolName);
    if (resolvedProfile === 'desktop+browser') return DESKTOP_BROWSER_SET.has(toolName);
    return DESKTOP_SET.has(toolName);
  };

  const filterTools = (tools) => {
    if (!Array.isArray(tools)) return [];
    if (resolvedProfile === 'full' && disabled.size === 0) return tools;
    return tools.filter((t) => t && typeof t.name === 'string' && isAllowed(t.name));
  };

  return {
    profile: resolvedProfile,
    extraTools: [...extras],
    disableTools: [...disabled],
    isAllowed,
    filterTools,
  };
}

export function isToolAllowed(toolName, profile = 'desktop') {
  if (typeof toolName !== 'string' || !toolName) return false;
  const p = normalizeProfile(profile);
  if (p === 'full') return true;
  if (p === 'packed') return PACKED_CORE_SET.has(toolName);
  if (p === 'packed+browser') return PACKED_BROWSER_SET.has(toolName);
  if (p === 'minimal') return MINIMAL_SET.has(toolName);
  if (p === 'desktop+browser') return DESKTOP_BROWSER_SET.has(toolName);
  return DESKTOP_SET.has(toolName);
}

export function filterToolList(tools, profile = 'desktop') {
  if (!Array.isArray(tools)) return [];
  const p = normalizeProfile(profile);
  if (p === 'full') return tools;
  return tools.filter((t) => t && typeof t.name === 'string' && isToolAllowed(t.name, p));
}

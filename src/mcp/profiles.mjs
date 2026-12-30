// Curated MCP tool profiles aligned strictly with `cua-driver >= 0.88.0` (verified on `0.88.2`) (`src/mcp/profiles.mjs`).

export const LOCAL_SYNTHETIC_TOOLS = Object.freeze([
  'annotate_screen',
  'wait_for_user_step',
]);

export const PACKED_CORE_TOOLS = Object.freeze([
  'apps',
  'computer',
  ...LOCAL_SYNTHETIC_TOOLS,
]);

export const PACKED_DESKTOP_TOOLS = PACKED_CORE_TOOLS;

export const PACKED_BROWSER_TOOLS = Object.freeze([
  'apps',
  'computer',
  'browser',
  ...LOCAL_SYNTHETIC_TOOLS,
]);

// Exact 3 browser tools exposed by `cua-driver 0.88.2 mcp --legacy-mcp`.
export const BROWSER_TOOLS = Object.freeze([
  'browser_prepare',
  'get_browser_state',
  'browser_cdp',
]);

// Exact 35 non-browser tools exposed by `cua-driver 0.88.2 mcp --legacy-mcp` + 2 local synthetic coaching tools.
export const DESKTOP_CORE_TOOLS = Object.freeze([
  // App & Window Management (7)
  'list_apps',
  'list_windows',
  'launch_app',
  'kill_app',
  'bring_to_front',
  'set_window_frame',
  'agent_display',

  // Observation & Perception (3)
  'get_window_state',
  'get_desktop_state',
  'parse_visual_regions',

  // Batched & Direct Input + Native Menus (9)
  'run_steps',
  'click',
  'hover',
  'drag',
  'scroll',
  'type_text',
  'press_key',
  'set_value',
  'invoke_menu',

  // Clipboard (2)
  'clipboard_read',
  'clipboard_write',

  // Session & Recording (7)
  'start_session',
  'end_session',
  'get_session',
  'list_sessions',
  'start_recording',
  'stop_recording',
  'get_recording_state',

  // Config, Agent Cursor & Diagnostics (7)
  'get_config',
  'set_config',
  'set_agent_cursor',
  'get_agent_cursor_state',
  'check_permissions',
  'health_report',
  'check_for_update',

  // Local Synthetic Guidance & Interactive Coaching (2)
  ...LOCAL_SYNTHETIC_TOOLS,
]);

// Exact 38 tools of `cua-driver 0.88.2 mcp --legacy-mcp` + 2 local synthetic coaching tools.
export const DESKTOP_BROWSER_TOOLS = Object.freeze([
  ...DESKTOP_CORE_TOOLS,
  ...BROWSER_TOOLS,
]);

// Clean 16-tool minimal subset of `cua-driver 0.88.2` + 2 local synthetic coaching tools.
export const MINIMAL_TOOLS = Object.freeze([
  'list_apps',
  'list_windows',
  'get_window_state',
  'get_desktop_state',
  'launch_app',
  'bring_to_front',
  'agent_display',
  'set_window_frame',
  'click',
  'hover',
  'drag',
  'scroll',
  'type_text',
  'press_key',
  'set_value',
  'run_steps',
  ...LOCAL_SYNTHETIC_TOOLS,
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

// Atomic persistent settings store shared by the Sidecar UI and MCP proxy (`src/shared/settings.mjs`).

import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  CAPTURE_TIMEOUT_MS,
  DEFAULT_COMPACT_DIMENSION,
  DEFAULT_EXPANDED_DIMENSION,
  DEFAULT_JPEG_QUALITY,
  DEFAULT_STREAM_FORMAT,
  DEFAULT_VIRTUAL_DISPLAY,
  MAX_FRAME_DIMENSION,
  MIN_FRAME_DIMENSION,
  PLUGIN_ID,
} from './constants.mjs';

const VALID_PROFILES = new Set(['packed', 'packed+browser', 'desktop', 'desktop+browser', 'minimal', 'full']);
const VALID_MCP_FOREGROUND_POLICIES = new Set(['background', 'allow-foreground', 'foreground']);
const VALID_FORMATS = new Set(['jpeg', 'png']);
const VALID_PIP_CORNERS = new Set(['top-right', 'bottom-right', 'top-left', 'bottom-left']);
const VALID_PIP_SIZES = new Set(['compact', 'medium', 'large']);
const VALID_LANGUAGES = new Set(['auto', 'zh-CN', 'en']);
const VALID_RECORDING_CODECS = new Set(['h264', 'hevc']);
const VALID_GUARDED_TOOLS = new Set([
  'kill_app',
  'run_script',
  'replay_trajectory',
  'clipboard_write',
  'browser_set_input_files',
]);
const TOOL_NAME_RE = /^[a-z][a-z0-9_]{0,63}$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

export const DEFAULT_SETTINGS = Object.freeze({
  schemaVersion: 3,
  // UI Language ('auto' | 'zh-CN' | 'en')
  language: 'auto',
  // MCP Tool Policy & cua-driver 0.88+ Runtime Flags
  toolProfile: 'desktop',
  extraTools: Object.freeze([]),
  disableTools: Object.freeze([]),
  mcpForegroundPolicy: 'background',
  mcpTextOnly: false,
  // Floating Always-on-Top PiP (Codex-style, ON by default, top-left corner, only while Antigravity is frontmost)
  autoPip: true,
  pipOnlyWhenHostActive: true,
  pipVirtualCursor: true,
  pipCorner: 'top-left',
  pipSize: 'medium',
  pipAutoHideSec: 8,
  // Live Preview Performance ('auto' starts at max speed and steps down smoothly under load or idle; or 1..60)
  defaultFps: 'auto',
  streamFormat: DEFAULT_STREAM_FORMAT,
  jpegQuality: DEFAULT_JPEG_QUALITY,
  compactDimension: DEFAULT_COMPACT_DIMENSION,
  expandedDimension: DEFAULT_EXPANDED_DIMENSION,
  captureTimeoutMs: CAPTURE_TIMEOUT_MS,
  autoFollow: true,
  // macOS Virtual Display defaults
  virtualDisplayWidth: DEFAULT_VIRTUAL_DISPLAY.width,
  virtualDisplayHeight: DEFAULT_VIRTUAL_DISPLAY.height,
  virtualDisplayName: DEFAULT_VIRTUAL_DISPLAY.name,
  // Host Integration & Runtime
  leftSidebarEntry: true,
  customDriverPath: '',
  // Updates (Powertools-style About controls: auto-check ON, idle auto-hot-update OFF by default)
  autoCheckUpdates: true,
  autoInstallUpdates: false,
  // Human-in-the-Loop Coop, Screen Annotations & Sensitive Action Guardrails (v0.4.0)
  annotateOnAction: false,
  doubleEscPause: true,
  humanOverrideOnMouseMove: false,
  guardrailsEnabled: true,
  guardrailsTimeoutSec: 20,
  guardrailsProtectedApps: Object.freeze([
    '1Password',
    'Keychain Access',
    'System Settings',
    'Bitwarden',
  ]),
  // Customizable Guardrail Policy Engine (v0.7.0)
  guardrailsSensitiveKeywords: Object.freeze([]),
  guardrailsGuardedTools: Object.freeze(['kill_app', 'replay_trajectory']),
  // Native Recording Codec ('h264' | 'hevc', v0.7.0)
  recordingCodec: 'h264',
  // Lightweight Background Watchdog (v0.5.0, zero external API keys)
  watchdogEnabled: true,
  watchdogStallSec: 25,
});

export function resolvePluginDataDir({ env = process.env, home = homedir() } = {}) {
  if (env.AGY_CU_DATA_DIR && env.AGY_CU_DATA_DIR.trim()) {
    return env.AGY_CU_DATA_DIR.trim();
  }
  if (env.ANTIGRAVITY_PLUGIN_DATA_DIR && env.ANTIGRAVITY_PLUGIN_DATA_DIR.trim()) {
    return env.ANTIGRAVITY_PLUGIN_DATA_DIR.trim();
  }
  const appDataDir =
    (env.ANTIGRAVITY_APP_DATA_DIR && env.ANTIGRAVITY_APP_DATA_DIR.trim()) ||
    join(home, '.gemini', 'antigravity');
  return join(appDataDir, 'plugin_data', PLUGIN_ID);
}

export function resolveSettingsPath(options = {}) {
  const env = options.env || process.env;
  if (env.AGY_CU_SETTINGS_PATH && env.AGY_CU_SETTINGS_PATH.trim()) {
    return env.AGY_CU_SETTINGS_PATH.trim();
  }
  return join(resolvePluginDataDir(options), 'settings.json');
}

let cachedPtLang = { path: '', mtimeMs: -1, value: '' };

/**
 * Read-only detection of Antigravity host UI language when agy-powertools localization is installed.
 * Cached by file mtime so polling endpoints incur zero extra JSON parsing overhead.
 */
export function detectAntigravityHostLanguage({
  home = homedir(),
  env = process.env,
  powertoolsSettingsPath = null,
} = {}) {
  const appDataDir =
    (env.ANTIGRAVITY_APP_DATA_DIR && env.ANTIGRAVITY_APP_DATA_DIR.trim()) ||
    join(home, '.gemini', 'antigravity');
  const filePath =
    powertoolsSettingsPath ||
    (env.AGY_POWERTOOLS_SETTINGS_PATH && env.AGY_POWERTOOLS_SETTINGS_PATH.trim()) ||
    join(appDataDir, 'plugin_data', 'agy-powertools', 'settings.json');
  try {
    if (!existsSync(filePath)) return '';
    const st = statSync(filePath);
    if (cachedPtLang.path === filePath && cachedPtLang.mtimeMs === st.mtimeMs) {
      return cachedPtLang.value;
    }
    const raw = JSON.parse(readFileSync(filePath, 'utf8'));
    let value = '';
    if (raw && typeof raw === 'object') {
      if (raw.enabled === false) {
        value = 'en';
      } else if (typeof raw.language === 'string' && raw.language.trim()) {
        value = raw.language.trim();
      }
    }
    cachedPtLang = { path: filePath, mtimeMs: st.mtimeMs, value };
    return value;
  } catch {
    return '';
  }
}

function clampInt(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function sanitizeToolArray(raw, fallback = []) {
  if (!Array.isArray(raw)) return [...fallback];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const name = String(item || '').trim();
    if (!TOOL_NAME_RE.test(name) || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
    if (out.length >= 100) break;
  }
  return out;
}

function sanitizeProtectedAppsArray(raw, fallback = DEFAULT_SETTINGS.guardrailsProtectedApps) {
  if (!Array.isArray(raw)) return [...fallback];
  const seenLower = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const clean = item.trim();
    if (!clean || CONTROL_CHAR_RE.test(clean)) continue;
    const bounded = clean.slice(0, 64);
    const key = bounded.toLowerCase();
    if (seenLower.has(key)) continue;
    seenLower.add(key);
    out.push(bounded);
    if (out.length >= 32) break;
  }
  return out;
}

function sanitizeGuardedToolsArray(raw, fallback = DEFAULT_SETTINGS.guardrailsGuardedTools) {
  if (!Array.isArray(raw)) return [...fallback];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const clean = String(item || '').trim().toLowerCase();
    if (!VALID_GUARDED_TOOLS.has(clean) || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function sanitizeCleanString(raw, maxLen, fallback) {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (CONTROL_CHAR_RE.test(trimmed)) return fallback;
  return trimmed.slice(0, maxLen);
}

function sanitizeDefaultFps(raw, fallback = DEFAULT_SETTINGS.defaultFps) {
  if (raw === 'auto' || raw === 0 || raw === '0') return 'auto';
  if (typeof raw === 'string' && raw.trim().toLowerCase() === 'auto') return 'auto';
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0) return clampInt(n, 1, 60, 30);
  return fallback;
}

export function sanitizeSettings(patch = {}, base = DEFAULT_SETTINGS) {
  const current = {
    ...DEFAULT_SETTINGS,
    ...(base && typeof base === 'object' ? base : {}),
  };
  const input = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};

  const rawProfile = String(input.toolProfile ?? current.toolProfile).trim().toLowerCase();
  const toolProfile = VALID_PROFILES.has(rawProfile)
    ? rawProfile
    : DEFAULT_SETTINGS.toolProfile;

  const rawFgPolicy = String(input.mcpForegroundPolicy ?? current.mcpForegroundPolicy)
    .trim()
    .toLowerCase();
  const mcpForegroundPolicy = VALID_MCP_FOREGROUND_POLICIES.has(rawFgPolicy)
    ? rawFgPolicy
    : DEFAULT_SETTINGS.mcpForegroundPolicy;

  const streamFormat = VALID_FORMATS.has(String(input.streamFormat ?? current.streamFormat))
    ? String(input.streamFormat ?? current.streamFormat)
    : DEFAULT_SETTINGS.streamFormat;

  const extraTools =
    input.extraTools !== undefined
      ? sanitizeToolArray(input.extraTools)
      : sanitizeToolArray(current.extraTools);

  const disableTools =
    input.disableTools !== undefined
      ? sanitizeToolArray(input.disableTools)
      : sanitizeToolArray(current.disableTools);

  // If a tool is placed in extraTools, ensure it isn't also in disableTools (and vice versa).
  const disableSet = new Set(disableTools);
  const cleanExtra = extraTools.filter((t) => !disableSet.has(t));

  const virtualDisplayName =
    sanitizeCleanString(
      input.virtualDisplayName !== undefined ? input.virtualDisplayName : current.virtualDisplayName,
      64,
      DEFAULT_SETTINGS.virtualDisplayName,
    ) || DEFAULT_SETTINGS.virtualDisplayName;

  const customDriverPath = sanitizeCleanString(
    input.customDriverPath !== undefined ? input.customDriverPath : current.customDriverPath,
    512,
    '',
  );

  const pipCorner = VALID_PIP_CORNERS.has(String(input.pipCorner ?? current.pipCorner))
    ? String(input.pipCorner ?? current.pipCorner)
    : DEFAULT_SETTINGS.pipCorner;

  const pipSize = VALID_PIP_SIZES.has(String(input.pipSize ?? current.pipSize))
    ? String(input.pipSize ?? current.pipSize)
    : DEFAULT_SETTINGS.pipSize;

  const language = VALID_LANGUAGES.has(String(input.language ?? current.language))
    ? String(input.language ?? current.language)
    : DEFAULT_SETTINGS.language;

  const rawFps =
    Number(input.schemaVersion) > 0 &&
    Number(input.schemaVersion) < 3 &&
    (input.defaultFps === 3 || input.defaultFps === 30)
      ? 'auto'
      : input.defaultFps !== undefined
        ? input.defaultFps
        : current.defaultFps;

  return {
    schemaVersion: 3,
    language,
    toolProfile,
    extraTools: cleanExtra,
    disableTools,
    mcpForegroundPolicy,
    mcpTextOnly:
      typeof input.mcpTextOnly === 'boolean'
        ? input.mcpTextOnly
        : Boolean(current.mcpTextOnly ?? DEFAULT_SETTINGS.mcpTextOnly),
    autoPip:
      typeof input.autoPip === 'boolean'
        ? input.autoPip
        : Boolean(current.autoPip ?? DEFAULT_SETTINGS.autoPip),
    pipOnlyWhenHostActive:
      typeof input.pipOnlyWhenHostActive === 'boolean'
        ? input.pipOnlyWhenHostActive
        : Boolean(current.pipOnlyWhenHostActive ?? DEFAULT_SETTINGS.pipOnlyWhenHostActive),
    pipVirtualCursor:
      typeof input.pipVirtualCursor === 'boolean'
        ? input.pipVirtualCursor
        : Boolean(current.pipVirtualCursor ?? DEFAULT_SETTINGS.pipVirtualCursor),
    pipCorner,
    pipSize,
    pipAutoHideSec: clampInt(
      input.pipAutoHideSec ?? current.pipAutoHideSec,
      0,
      120,
      DEFAULT_SETTINGS.pipAutoHideSec,
    ),
    defaultFps: sanitizeDefaultFps(rawFps, DEFAULT_SETTINGS.defaultFps),
    streamFormat,
    jpegQuality: clampInt(input.jpegQuality ?? current.jpegQuality, 40, 95, DEFAULT_SETTINGS.jpegQuality),
    compactDimension: clampInt(
      input.compactDimension ?? current.compactDimension,
      MIN_FRAME_DIMENSION,
      1280,
      DEFAULT_SETTINGS.compactDimension,
    ),
    expandedDimension: clampInt(
      input.expandedDimension ?? current.expandedDimension,
      640,
      MAX_FRAME_DIMENSION,
      DEFAULT_SETTINGS.expandedDimension,
    ),
    captureTimeoutMs: clampInt(
      (typeof input.captureTimeoutMs === 'string' && !input.captureTimeoutMs.trim()) ||
        typeof input.captureTimeoutMs === 'boolean'
        ? current.captureTimeoutMs
        : (input.captureTimeoutMs ?? current.captureTimeoutMs),
      500,
      30_000,
      DEFAULT_SETTINGS.captureTimeoutMs,
    ),
    autoFollow:
      typeof input.autoFollow === 'boolean'
        ? input.autoFollow
        : Boolean(current.autoFollow ?? DEFAULT_SETTINGS.autoFollow),
    virtualDisplayWidth: clampInt(
      input.virtualDisplayWidth ?? current.virtualDisplayWidth,
      360,
      2560,
      DEFAULT_SETTINGS.virtualDisplayWidth,
    ),
    virtualDisplayHeight: clampInt(
      input.virtualDisplayHeight ?? current.virtualDisplayHeight,
      600,
      1600,
      DEFAULT_SETTINGS.virtualDisplayHeight,
    ),
    virtualDisplayName,
    leftSidebarEntry:
      typeof input.leftSidebarEntry === 'boolean'
        ? input.leftSidebarEntry
        : Boolean(current.leftSidebarEntry ?? DEFAULT_SETTINGS.leftSidebarEntry),
    customDriverPath,
    autoCheckUpdates:
      typeof input.autoCheckUpdates === 'boolean'
        ? input.autoCheckUpdates
        : Boolean(current.autoCheckUpdates ?? DEFAULT_SETTINGS.autoCheckUpdates),
    autoInstallUpdates:
      typeof input.autoInstallUpdates === 'boolean'
        ? input.autoInstallUpdates
        : Boolean(current.autoInstallUpdates ?? DEFAULT_SETTINGS.autoInstallUpdates),
    annotateOnAction:
      typeof input.annotateOnAction === 'boolean'
        ? input.annotateOnAction
        : Boolean(current.annotateOnAction ?? DEFAULT_SETTINGS.annotateOnAction),
    doubleEscPause:
      typeof input.doubleEscPause === 'boolean'
        ? input.doubleEscPause
        : Boolean(current.doubleEscPause ?? DEFAULT_SETTINGS.doubleEscPause),
    humanOverrideOnMouseMove:
      typeof input.humanOverrideOnMouseMove === 'boolean'
        ? input.humanOverrideOnMouseMove
        : Boolean(current.humanOverrideOnMouseMove ?? DEFAULT_SETTINGS.humanOverrideOnMouseMove),
    guardrailsEnabled:
      typeof input.guardrailsEnabled === 'boolean'
        ? input.guardrailsEnabled
        : Boolean(current.guardrailsEnabled ?? DEFAULT_SETTINGS.guardrailsEnabled),
    guardrailsTimeoutSec: clampInt(
      input.guardrailsTimeoutSec ?? current.guardrailsTimeoutSec,
      5,
      60,
      DEFAULT_SETTINGS.guardrailsTimeoutSec,
    ),
    guardrailsProtectedApps:
      input.guardrailsProtectedApps !== undefined
        ? sanitizeProtectedAppsArray(input.guardrailsProtectedApps)
        : sanitizeProtectedAppsArray(current.guardrailsProtectedApps),
    guardrailsSensitiveKeywords:
      input.guardrailsSensitiveKeywords !== undefined
        ? sanitizeProtectedAppsArray(input.guardrailsSensitiveKeywords, [])
        : sanitizeProtectedAppsArray(current.guardrailsSensitiveKeywords, []),
    guardrailsGuardedTools:
      input.guardrailsGuardedTools !== undefined
        ? sanitizeGuardedToolsArray(input.guardrailsGuardedTools)
        : sanitizeGuardedToolsArray(current.guardrailsGuardedTools),
    recordingCodec: VALID_RECORDING_CODECS.has(String(input.recordingCodec ?? current.recordingCodec).trim().toLowerCase())
      ? String(input.recordingCodec ?? current.recordingCodec).trim().toLowerCase()
      : DEFAULT_SETTINGS.recordingCodec,
    watchdogEnabled:
      typeof input.watchdogEnabled === 'boolean'
        ? input.watchdogEnabled
        : Boolean(current.watchdogEnabled ?? DEFAULT_SETTINGS.watchdogEnabled),
    watchdogStallSec: clampInt(
      input.watchdogStallSec ?? current.watchdogStallSec,
      10,
      120,
      DEFAULT_SETTINGS.watchdogStallSec,
    ),
  };
}

export function atomicWriteJson(filePath, data) {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
  try {
    writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup errors.
    }
    throw err;
  }
}

export function createSettingsStore({ filePath = resolveSettingsPath() } = {}) {
  let cached = sanitizeSettings({}, DEFAULT_SETTINGS);
  let lastMtimeMs = -1;

  function readFromDiskIfChanged() {
    try {
      if (!existsSync(filePath)) {
        if (lastMtimeMs !== 0) {
          cached = sanitizeSettings({}, DEFAULT_SETTINGS);
          lastMtimeMs = 0;
        }
        return cached;
      }
      const st = statSync(filePath);
      if (st.mtimeMs === lastMtimeMs) {
        return cached;
      }
      const raw = readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw);
      cached = sanitizeSettings(parsed, DEFAULT_SETTINGS);
      lastMtimeMs = st.mtimeMs;
    } catch {
      // Keep last valid in-memory snapshot if file is momentarily corrupt or unreadable.
    }
    return cached;
  }

  function get() {
    const snap = readFromDiskIfChanged();
    return {
      ...snap,
      extraTools: [...snap.extraTools],
      disableTools: [...snap.disableTools],
      guardrailsProtectedApps: [...snap.guardrailsProtectedApps],
      guardrailsSensitiveKeywords: [...snap.guardrailsSensitiveKeywords],
      guardrailsGuardedTools: [...snap.guardrailsGuardedTools],
    };
  }

  function update(patch) {
    const current = readFromDiskIfChanged();
    const next = sanitizeSettings(patch, current);
    atomicWriteJson(filePath, next);
    try {
      lastMtimeMs = statSync(filePath).mtimeMs;
    } catch {
      lastMtimeMs = Date.now();
    }
    cached = next;
    return get();
  }

  function reset() {
    const fresh = sanitizeSettings({}, DEFAULT_SETTINGS);
    atomicWriteJson(filePath, fresh);
    try {
      lastMtimeMs = statSync(filePath).mtimeMs;
    } catch {
      lastMtimeMs = Date.now();
    }
    cached = fresh;
    return get();
  }

  return {
    filePath,
    get,
    update,
    reset,
  };
}

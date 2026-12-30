// Persistent JSON-RPC 2.0 stdio bridge directly to open-source `cua-driver mcp` (`trycua/cua`) (`src/cua/bridge.mjs`).

import { execFile, spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { promisify } from 'node:util';
import {
  MIN_SUPPORTED_CUA_DRIVER_VERSION,
  compareSemver,
  isDriverVersionSupported,
  parseCuaDriverManifestJson,
  probeCuaDriverManifest,
  resolveCuaDriverBinary,
  resolveCuaMcpArgs,
} from '../shared/binary.mjs';
import {
  MAX_RPC_LINE_BYTES,
  PLUGIN_VERSION,
  RPC_CALL_TIMEOUT_MS,
  RPC_INIT_TIMEOUT_MS,
} from '../shared/constants.mjs';
import { NdjsonLineFramer } from '../shared/ndjson.mjs';
import { terminateChildProcess } from '../shared/process.mjs';

const execFileAsync = promisify(execFile);
const SESSION_UNSAFE_RE = /[\u0000-\u0020\u007f\s]/;
const GRANT_SCOPE_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const BROWSER_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/i;
const VALID_ACCESSIBILITY_SCOPES = new Set(['all_apps', 'per_app']);

export const VALID_DRIVER_CHANNELS = Object.freeze(['stable', 'nightly']);
export const VALID_CURSOR_BADGES = Object.freeze(['minimal', 'verbose', 'off']);
export const VALID_IMAGE_FORMATS = Object.freeze(['png', 'jpeg', 'default']);

const ALLOWED_DRIVER_CONFIG_KEYS = new Set([
  'reset',
  'agentCursorEnabled',
  'agentCursor',
  'agent_cursor',
  'cursorBadges',
  'badges',
  'cursor',
  'imageFormat',
  'imageQuality',
  'image',
  'maxImageDimension',
  'max_image_dimension',
  'windowState',
  'getWindowState',
  'get_window_state',
  'maxElements',
  'maxDepth',
  'timeoutMs',
]);

const ALLOWED_AGENT_CURSOR_KEYS = new Set(['enabled']);
const ALLOWED_CURSOR_KEYS = new Set(['badges']);
const ALLOWED_IMAGE_KEYS = new Set(['format', 'quality']);
const ALLOWED_WINDOW_STATE_KEYS = new Set([
  'maxElements',
  'max_elements',
  'maxDepth',
  'max_depth',
  'timeoutMs',
  'timeout_ms',
]);

function safeParseJson(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  try {
    return JSON.parse(text.trim());
  } catch {
    return null;
  }
}

function assertPlainSubObject(val, label, allowedKeys) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) {
    throw new CuaError('INVALID_ARGUMENT', `${label} must be a JSON object`);
  }
  for (const key of Object.keys(val)) {
    if (!allowedKeys.has(key)) {
      throw new CuaError('INVALID_ARGUMENT', `Unknown ${label} config key "${key}"`);
    }
  }
}

function pickSinglePatchValue(label, candidates) {
  const present = candidates.filter((v) => v !== undefined);
  if (present.length === 0) return undefined;
  const first = present[0];
  for (let i = 1; i < present.length; i += 1) {
    if (present[i] !== first) {
      throw new CuaError('INVALID_ARGUMENT', `Conflicting values provided for ${label}`);
    }
  }
  return first;
}

function parseStrictConfigInt(raw, label, predicate) {
  if (
    typeof raw === 'boolean' ||
    raw === null ||
    raw === undefined ||
    (typeof raw === 'string' && !raw.trim())
  ) {
    throw new CuaError('INVALID_ARGUMENT', `Invalid ${label} value "${String(raw)}"`);
  }
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isInteger(num) || !predicate(num)) {
    throw new CuaError('INVALID_ARGUMENT', `Invalid ${label} value "${String(raw)}"`);
  }
  return num;
}

export function validateDriverChannel(channel) {
  if (typeof channel !== 'string' || !VALID_DRIVER_CHANNELS.includes(channel)) {
    throw new CuaError('INVALID_ARGUMENT', 'channel must be "stable" or "nightly"');
  }
  return channel;
}

/**
 * Validate and translate a `cua-driver >= 0.88.0` config patch into exact CLI argument arrays.
 * Supports `{ reset: true }` (`config reset`) and any combination of:
 * - `agent_cursor.enabled` (`true` | `false`)
 * - `cursor.badges` (`minimal` | `verbose` | `off`)
 * - `image.format` (`png` | `jpeg` | `default`)
 * - `image.quality` (`1..95` | `default`)
 * - `max_image_dimension` (`256..4096` | `default`)
 * - `get_window_state.max_elements` (`0..5000` | `default`)
 * - `get_window_state.max_depth` (`0..25` | `default`)
 * - `get_window_state.timeout_ms` (`0` or `100..120000` | `default`)
 */
export function buildDriverConfigCommands(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new CuaError('INVALID_ARGUMENT', 'driver config payload must be a JSON object');
  }

  for (const key of Object.keys(patch)) {
    if (!ALLOWED_DRIVER_CONFIG_KEYS.has(key)) {
      throw new CuaError('INVALID_ARGUMENT', `Unknown driver config key "${key}"`);
    }
  }

  if (patch.reset !== undefined) {
    if (typeof patch.reset !== 'boolean') {
      throw new CuaError('INVALID_ARGUMENT', 'reset must be a boolean');
    }
    if (patch.reset === true) {
      return [['config', 'reset']];
    }
  }

  if (patch.agentCursor !== undefined) {
    assertPlainSubObject(patch.agentCursor, 'agentCursor', ALLOWED_AGENT_CURSOR_KEYS);
  }
  if (patch.agent_cursor !== undefined) {
    assertPlainSubObject(patch.agent_cursor, 'agent_cursor', ALLOWED_AGENT_CURSOR_KEYS);
  }
  if (patch.cursor !== undefined) {
    assertPlainSubObject(patch.cursor, 'cursor', ALLOWED_CURSOR_KEYS);
  }
  if (patch.image !== undefined) {
    assertPlainSubObject(patch.image, 'image', ALLOWED_IMAGE_KEYS);
  }
  if (patch.windowState !== undefined) {
    assertPlainSubObject(patch.windowState, 'windowState', ALLOWED_WINDOW_STATE_KEYS);
  }
  if (patch.getWindowState !== undefined) {
    assertPlainSubObject(patch.getWindowState, 'getWindowState', ALLOWED_WINDOW_STATE_KEYS);
  }
  if (patch.get_window_state !== undefined) {
    assertPlainSubObject(patch.get_window_state, 'get_window_state', ALLOWED_WINDOW_STATE_KEYS);
  }

  const commands = [];

  const agentCursorEnabled = pickSinglePatchValue('agent_cursor.enabled', [
    patch.agentCursorEnabled,
    patch.agentCursor?.enabled,
    patch.agent_cursor?.enabled,
  ]);
  if (agentCursorEnabled !== undefined) {
    if (typeof agentCursorEnabled !== 'boolean') {
      throw new CuaError('INVALID_ARGUMENT', 'agent_cursor.enabled must be a boolean');
    }
    commands.push(['config', 'set', 'agent_cursor.enabled', agentCursorEnabled ? 'true' : 'false']);
  }

  const cursorBadges = pickSinglePatchValue('cursor.badges', [
    patch.cursorBadges,
    patch.badges,
    patch.cursor?.badges,
  ]);
  if (cursorBadges !== undefined) {
    if (typeof cursorBadges !== 'string' || !VALID_CURSOR_BADGES.includes(cursorBadges)) {
      throw new CuaError('INVALID_ARGUMENT', `Invalid cursor.badges value "${String(cursorBadges)}"`);
    }
    commands.push(['config', 'set', 'cursor.badges', cursorBadges]);
  }

  const imageFormat = pickSinglePatchValue('image.format', [
    patch.imageFormat,
    patch.image?.format,
  ]);
  if (imageFormat !== undefined) {
    if (typeof imageFormat !== 'string' || !VALID_IMAGE_FORMATS.includes(imageFormat)) {
      throw new CuaError('INVALID_ARGUMENT', `Invalid image.format value "${String(imageFormat)}"`);
    }
    commands.push(['config', 'set', 'image.format', imageFormat]);
  }

  const imageQuality = pickSinglePatchValue('image.quality', [
    patch.imageQuality,
    patch.image?.quality,
  ]);
  if (imageQuality !== undefined) {
    if (imageQuality === 'default') {
      commands.push(['config', 'set', 'image.quality', 'default']);
    } else {
      const q = parseStrictConfigInt(imageQuality, 'image.quality', (n) => n >= 1 && n <= 95);
      commands.push(['config', 'set', 'image.quality', String(q)]);
    }
  }

  const maxImageDimension = pickSinglePatchValue('max_image_dimension', [
    patch.maxImageDimension,
    patch.max_image_dimension,
  ]);
  if (maxImageDimension !== undefined) {
    if (maxImageDimension === 'default') {
      commands.push(['config', 'set', 'max_image_dimension', 'default']);
    } else {
      const dim = parseStrictConfigInt(maxImageDimension, 'max_image_dimension', (n) => n >= 256 && n <= 4096);
      commands.push(['config', 'set', 'max_image_dimension', String(dim)]);
    }
  }

  const maxElements = pickSinglePatchValue('get_window_state.max_elements', [
    patch.maxElements,
    patch.windowState?.maxElements,
    patch.windowState?.max_elements,
    patch.getWindowState?.maxElements,
    patch.getWindowState?.max_elements,
    patch.get_window_state?.maxElements,
    patch.get_window_state?.max_elements,
  ]);
  if (maxElements !== undefined) {
    if (maxElements === 'default') {
      commands.push(['config', 'set', 'get_window_state.max_elements', 'default']);
    } else {
      const val = parseStrictConfigInt(maxElements, 'get_window_state.max_elements', (n) => n >= 0 && n <= 5000);
      commands.push(['config', 'set', 'get_window_state.max_elements', String(val)]);
    }
  }

  const maxDepth = pickSinglePatchValue('get_window_state.max_depth', [
    patch.maxDepth,
    patch.windowState?.maxDepth,
    patch.windowState?.max_depth,
    patch.getWindowState?.maxDepth,
    patch.getWindowState?.max_depth,
    patch.get_window_state?.maxDepth,
    patch.get_window_state?.max_depth,
  ]);
  if (maxDepth !== undefined) {
    if (maxDepth === 'default') {
      commands.push(['config', 'set', 'get_window_state.max_depth', 'default']);
    } else {
      const val = parseStrictConfigInt(maxDepth, 'get_window_state.max_depth', (n) => n >= 0 && n <= 25);
      commands.push(['config', 'set', 'get_window_state.max_depth', String(val)]);
    }
  }

  const timeoutMs = pickSinglePatchValue('get_window_state.timeout_ms', [
    patch.timeoutMs,
    patch.windowState?.timeoutMs,
    patch.windowState?.timeout_ms,
    patch.getWindowState?.timeoutMs,
    patch.getWindowState?.timeout_ms,
    patch.get_window_state?.timeoutMs,
    patch.get_window_state?.timeout_ms,
  ]);
  if (timeoutMs !== undefined) {
    if (timeoutMs === 'default') {
      commands.push(['config', 'set', 'get_window_state.timeout_ms', 'default']);
    } else {
      const val = parseStrictConfigInt(
        timeoutMs,
        'get_window_state.timeout_ms',
        (n) => n === 0 || (n >= 100 && n <= 120_000),
      );
      commands.push(['config', 'set', 'get_window_state.timeout_ms', String(val)]);
    }
  }

  if (commands.length === 0) {
    throw new CuaError('INVALID_ARGUMENT', 'No valid driver config changes provided');
  }

  return commands;
}

export const validateCursorConfigPatch = buildDriverConfigCommands;

function parseBoundedConfigInt(raw, fallback, predicate) {
  if (raw === null || raw === undefined || typeof raw === 'boolean' || (typeof raw === 'string' && !raw.trim())) {
    return fallback;
  }
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  const rounded = Math.round(num);
  return predicate(rounded) ? rounded : fallback;
}

function parseOptionalInt(raw) {
  if (raw === null || raw === undefined || typeof raw === 'boolean' || (typeof raw === 'string' && !raw.trim())) {
    return null;
  }
  const num = Number(raw);
  return Number.isFinite(num) ? Math.round(num) : null;
}

export function normalizeDriverConfig(rawConfig) {
  const src = rawConfig && typeof rawConfig === 'object' && !Array.isArray(rawConfig) ? rawConfig : null;
  const rawAgentCursor =
    src?.agent_cursor && typeof src.agent_cursor === 'object'
      ? src.agent_cursor
      : src?.agentCursor && typeof src.agentCursor === 'object'
        ? src.agentCursor
        : {};
  const rawCursor = src?.cursor && typeof src.cursor === 'object' ? src.cursor : {};
  const rawImage = src?.image && typeof src.image === 'object' ? src.image : {};
  const rawWs =
    src?.get_window_state && typeof src.get_window_state === 'object'
      ? src.get_window_state
      : src?.getWindowState && typeof src.getWindowState === 'object'
        ? src.getWindowState
        : src?.windowState && typeof src.windowState === 'object'
          ? src.windowState
          : {};
  const rawSaved = rawWs.saved && typeof rawWs.saved === 'object' ? rawWs.saved : {};

  const agentCursorEnabled =
    typeof rawAgentCursor.enabled === 'boolean'
      ? rawAgentCursor.enabled
      : typeof src?.agentCursorEnabled === 'boolean'
        ? src.agentCursorEnabled
        : true;

  const rawBadges = rawCursor.badges ?? src?.cursorBadges;
  const cursorBadges =
    typeof rawBadges === 'string' && VALID_CURSOR_BADGES.includes(rawBadges)
      ? rawBadges
      : 'minimal';

  const rawFormat = String(rawImage.format ?? src?.imageFormat ?? '').trim().toLowerCase();
  const imageFormat = rawFormat === 'jpeg' || rawFormat === 'png' ? rawFormat : 'png';
  const imageQuality = parseBoundedConfigInt(
    rawImage.quality ?? src?.imageQuality,
    85,
    (n) => n >= 1 && n <= 95,
  );
  const maxImageDimension = parseBoundedConfigInt(
    src?.max_image_dimension ?? src?.maxImageDimension,
    1366,
    (n) => n >= 256 && n <= 4096,
  );

  const maxDepth = parseBoundedConfigInt(
    rawWs.max_depth ?? rawWs.maxDepth,
    25,
    (n) => n >= 0 && n <= 25,
  );
  const maxElements = parseBoundedConfigInt(
    rawWs.max_elements ?? rawWs.maxElements,
    250,
    (n) => n >= 0 && n <= 5000,
  );
  const timeoutMs = parseBoundedConfigInt(
    rawWs.timeout_ms ?? rawWs.timeoutMs,
    1000,
    (n) => n === 0 || (n >= 100 && n <= 120_000),
  );
  const saved = {
    maxDepth: parseOptionalInt(rawSaved.max_depth ?? rawSaved.maxDepth),
    maxElements: parseOptionalInt(rawSaved.max_elements ?? rawSaved.maxElements),
    timeoutMs: parseOptionalInt(rawSaved.timeout_ms ?? rawSaved.timeoutMs),
  };

  const windowState = {
    maxDepth,
    maxElements,
    timeoutMs,
    saved,
  };

  return {
    agentCursorEnabled,
    cursorBadges,
    imageFormat,
    imageQuality,
    maxImageDimension,
    windowState,
    agentCursor: { enabled: agentCursorEnabled },
    cursor: { badges: cursorBadges },
    image: { format: imageFormat, quality: imageQuality },
    getWindowState: {
      maxDepth,
      maxElements,
      timeoutMs,
      saved: { ...saved },
    },
    raw: src,
  };
}

/**
 * Parse text output from `cua-driver status` for daemon state and ScreenCaptureKit warm-up metrics.
 * Example lines:
 *   Cua Driver daemon is running
 *     pid: 48009
 *     capture_ready: true (warmup_ms=152)
 *     permission mode: standard (built_in_default)
 */
export function parseDriverStatusText(stdout) {
  const text = String(stdout || '');
  if (!text.trim()) {
    return {
      daemonRunning: false,
      captureReady: null,
      captureWarmupMs: null,
      pid: null,
      permissionMode: null,
    };
  }
  const daemonRunning =
    /daemon is running/i.test(text) && !/daemon is not running|not running/i.test(text);
  const captureMatch = /capture_ready:\s*(true|false)/i.exec(text);
  const captureReady = captureMatch ? captureMatch[1].toLowerCase() === 'true' : null;
  const warmupMatch = /warmup_ms\s*=\s*(\d+)/i.exec(text);
  const captureWarmupMs = warmupMatch ? Number.parseInt(warmupMatch[1], 10) : null;
  const pidMatch = /^\s*pid:\s*(\d+)/im.exec(text);
  const pid = pidMatch ? Number.parseInt(pidMatch[1], 10) : null;
  const permModeMatch = /^\s*permission mode:\s*([^\s(]+)/im.exec(text);
  const permissionMode = permModeMatch ? permModeMatch[1].trim() : null;

  return {
    daemonRunning,
    captureReady,
    captureWarmupMs: Number.isSafeInteger(captureWarmupMs) ? captureWarmupMs : null,
    pid: Number.isSafeInteger(pid) && pid > 0 ? pid : null,
    permissionMode,
  };
}

export function normalizeGrantStatus(raw, { daemonRunning = true, error = null } = {}) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  const activeGrants = Array.isArray(src?.active_grants)
    ? src.active_grants
    : Array.isArray(src?.activeGrants)
      ? src.activeGrants
      : [];
  const launchGrants = Array.isArray(src?.launch_grants)
    ? src.launch_grants
    : Array.isArray(src?.launchGrants)
      ? src.launchGrants
      : [];
  const rawMode = src?.permission_mode ?? src?.permissionMode;
  const permissionMode = typeof rawMode === 'string' && rawMode.trim() ? rawMode.trim() : null;

  return {
    ok: true,
    daemonRunning: Boolean(daemonRunning),
    activeGrants,
    launchGrants,
    permissionMode,
    ...(error ? { error } : {}),
    raw: src,
  };
}

function normalizeAccessibilityScope(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toLowerCase();
  return VALID_ACCESSIBILITY_SCOPES.has(cleaned) ? cleaned : null;
}

export function normalizeDriverExtensions(raw) {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray(raw.extensions)
      ? raw.extensions
      : [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.id || item.name || '').trim();
    if (!id) continue;
    const displayName = String(item.display_name || item.displayName || id).trim();
    const description = String(item.description || '').trim();
    const installed = Boolean(item.installed);
    const rawVer = item.active_version ?? item.activeVersion ?? item.version ?? null;
    const activeVersion = typeof rawVer === 'string' && rawVer.trim() ? rawVer.trim() : null;
    const healthy = typeof item.healthy === 'boolean' ? item.healthy : installed;
    const detail = String(item.detail || '').trim();
    out.push({
      id,
      displayName,
      description,
      installed,
      activeVersion,
      healthy,
      detail,
    });
  }
  return out;
}

export function validateSessionId(sessionId) {
  if (typeof sessionId !== 'string') {
    throw new CuaError('INVALID_ARGUMENT', 'session must be a non-empty string');
  }
  if (sessionId.length === 0 || sessionId.length > 128) {
    throw new CuaError('INVALID_ARGUMENT', 'session must be a non-empty string up to 128 characters');
  }
  if (SESSION_UNSAFE_RE.test(sessionId)) {
    throw new CuaError('INVALID_ARGUMENT', 'session must not contain whitespace or control characters');
  }
  if (sessionId.startsWith('-')) {
    throw new CuaError('INVALID_ARGUMENT', 'session must not start with "-"');
  }
  const lower = sessionId.toLowerCase();
  if (lower === '(implicit)' || lower === 'implicit') {
    throw new CuaError('INVALID_ARGUMENT', 'Implicit/anonymous sessions cannot be individually revoked');
  }
  return sessionId;
}

function isProcessAlive(proc) {
  if (!proc) return false;
  if (proc.exitCode !== undefined && proc.exitCode !== null) return false;
  if (proc.signalCode !== undefined && proc.signalCode !== null) return false;
  return !proc.killed;
}

export class CuaError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'CuaError';
    this.code = code;
    this.details = details;
  }
}

export class CuaMcpBridge {
  #explicitBinaryPath;
  #binaryPath;
  #resolveBinary;
  #spawnFn;
  #execFileFn;
  #probeManifest;
  #initTimeoutMs;
  #callTimeoutMs;
  #maxLineBytes;
  #onDisconnectCb;

  #proc = null;
  #framer = null;
  #readyPromise = null;
  #nextId = 1;
  #pending = new Map();
  #toolQueue = [];
  #toolDraining = false;
  #stderrTail = [];
  #destroyed = false;
  #consecutiveFailures = 0;
  #nextReconnectAt = 0;
  #serverInfo = null;

  constructor({
    binaryPath = null,
    resolveBinary = resolveCuaDriverBinary,
    spawnFn = spawn,
    execFileFn = execFileAsync,
    probeManifest = null,
    initTimeoutMs = RPC_INIT_TIMEOUT_MS,
    callTimeoutMs = RPC_CALL_TIMEOUT_MS,
    maxLineBytes = MAX_RPC_LINE_BYTES,
    onDisconnect = null,
  } = {}) {
    this.#explicitBinaryPath = binaryPath;
    this.#binaryPath = binaryPath;
    this.#resolveBinary = resolveBinary;
    this.#spawnFn = spawnFn;
    this.#execFileFn = execFileFn;
    this.#probeManifest =
      typeof probeManifest === 'function'
        ? probeManifest
        : spawnFn === spawn
          ? probeCuaDriverManifest
          : null;
    this.#initTimeoutMs = initTimeoutMs;
    this.#callTimeoutMs = callTimeoutMs;
    this.#maxLineBytes = maxLineBytes;
    this.#onDisconnectCb = typeof onDisconnect === 'function' ? onDisconnect : null;
  }

  getBinaryPath() {
    if (this.#explicitBinaryPath) {
      return this.#explicitBinaryPath;
    }
    if (!this.#binaryPath) {
      this.#binaryPath = this.#resolveBinary();
    }
    return this.#binaryPath;
  }

  setCustomBinaryPath(nextPath = '') {
    const cleaned = String(nextPath || '').trim() || null;
    if (cleaned === this.#explicitBinaryPath) return;
    this.#explicitBinaryPath = cleaned;
    this.#binaryPath = cleaned;
    this.#consecutiveFailures = 0;
    this.#nextReconnectAt = 0;
    this.#rejectAllPending(new CuaError('DISCONNECTED', 'cua-driver binary path changed'));
    this.#cleanupProcess();
  }

  reconnect(reason = 'cua-driver bridge reconnecting') {
    if (this.#destroyed) return false;
    this.#consecutiveFailures = 0;
    this.#nextReconnectAt = 0;
    if (!this.#explicitBinaryPath) {
      this.#binaryPath = null;
    }
    this.#rejectAllPending(new CuaError('DISCONNECTED', reason));
    this.#cleanupProcess();
    return true;
  }

  async listTools({ timeoutMs = this.#callTimeoutMs } = {}) {
    await this.ensureConnected();
    const res = await this.#sendRaw('tools/list', {}, timeoutMs);
    return Array.isArray(res?.tools) ? res.tools : [];
  }

  async runCli(args, { timeoutMs = 6_000, allowNonZeroExit = false } = {}) {
    const binaryPath = this.getBinaryPath();
    if (!binaryPath) {
      throw new CuaError('BINARY_MISSING', 'cua-driver binary not found');
    }
    try {
      const { stdout, stderr } = await this.#execFileFn(binaryPath, args, {
        timeout: timeoutMs,
        windowsHide: true,
      });
      return {
        stdout: String(stdout || '').trim(),
        stderr: String(stderr || '').trim(),
        exitCode: 0,
      };
    } catch (err) {
      if (allowNonZeroExit && typeof err?.code === 'number' && !err.killed) {
        return {
          stdout: String(err.stdout || '').trim(),
          stderr: String(err.stderr || '').trim(),
          exitCode: err.code,
        };
      }
      throw err;
    }
  }

  launchPermissionsGrant() {
    const binaryPath = this.getBinaryPath();
    if (!binaryPath) {
      throw new CuaError('BINARY_MISSING', 'cua-driver binary not found');
    }
    const child = this.#spawnFn(binaryPath, ['permissions', 'grant'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.on?.('error', () => {});
    child.unref?.();
    return { launched: true };
  }

  getStatus() {
    const binaryPath = this.getBinaryPath();
    return {
      binaryFound: Boolean(binaryPath),
      binaryPath,
      connected: Boolean(isProcessAlive(this.#proc) && this.#serverInfo),
      serverInfo: this.#serverInfo,
      consecutiveFailures: this.#consecutiveFailures,
      stderrTail: this.#stderrTail.slice(-5),
    };
  }

  async ensureConnected() {
    if (this.#destroyed) {
      throw new CuaError('DISCONNECTED', 'CuaMcpBridge has been shut down');
    }
    if (isProcessAlive(this.#proc) && this.#serverInfo) {
      return;
    }
    if (this.#readyPromise) {
      return this.#readyPromise;
    }

    const now = Date.now();
    if (now < this.#nextReconnectAt) {
      throw new CuaError(
        'BACKOFF',
        `Waiting ${Math.ceil((this.#nextReconnectAt - now) / 1000)}s before reconnecting to cua-driver`,
      );
    }

    const binaryPath = this.getBinaryPath();
    if (!binaryPath) {
      throw new CuaError(
        'BINARY_MISSING',
        'cua-driver binary not found. Install open-source cua-driver (https://github.com/trycua/cua) via https://cua.ai/driver/install.sh',
      );
    }

    this.#readyPromise = this.#connect(binaryPath).finally(() => {
      this.#readyPromise = null;
    });
    return this.#readyPromise;
  }

  async #connect(binaryPath) {
    this.#cleanupProcess();
    this.#stderrTail = [];

    const manifest = this.#probeManifest ? this.#probeManifest(binaryPath) : null;
    const mcpArgs = resolveCuaMcpArgs(binaryPath, { mode: 'legacy', manifest });
    const child = this.#spawnFn(binaryPath, mcpArgs, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.#proc = child;
    let failureRecorded = false;

    const recordFailureOnce = () => {
      if (failureRecorded || this.#destroyed) return;
      failureRecorded = true;
      this.#recordFailure();
    };

    const framer = new NdjsonLineFramer({
      maxLineBytes: this.#maxLineBytes,
      onLine: (line) => this.#handleJsonLine(line),
      onOverflow: () => {
        if (this.#proc !== child) return;
        recordFailureOnce();
        this.#cleanupProcess();
        this.#rejectAllPending(new CuaError('PROTOCOL_ERROR', 'MCP stdout frame exceeded maximum size limit'));
        this.#onDisconnectCb?.('protocol_overflow');
      },
    });
    this.#framer = framer;

    child.stdin?.on('error', () => {
      // Handled via exit/error events; avoids uncaught EPIPE crashes.
    });

    child.stdout.on('data', (chunk) => {
      if (this.#proc !== child) return;
      framer.push(chunk);
    });

    if (child.stderr) {
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => {
        if (this.#proc !== child) return;
        const lines = String(chunk)
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        for (const line of lines) {
          this.#stderrTail.push(line);
          if (this.#stderrTail.length > 20) this.#stderrTail.shift();
        }
      });
    }

    const handleDrop = (reason) => {
      if (this.#proc !== child) return;
      recordFailureOnce();
      this.#proc = null;
      this.#framer = null;
      this.#serverInfo = null;
      framer.reset();
      this.#rejectAllPending(new CuaError('DISCONNECTED', reason, { stderr: this.#stderrTail.slice(-5) }));
      this.#onDisconnectCb?.(reason);
    };

    child.once('error', (err) => {
      if (err?.code === 'ENOENT' && !this.#explicitBinaryPath) {
        this.#binaryPath = null;
      }
      handleDrop(`cua-driver process error: ${err.message}`);
    });

    child.once('exit', (code, signal) => {
      handleDrop(`cua-driver mcp exited (code=${code}, signal=${signal})`);
    });

    try {
      const initRes = await this.#sendRaw(
        'initialize',
        {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'agy-computer-use', version: PLUGIN_VERSION },
        },
        this.#initTimeoutMs,
      );
      if (this.#proc !== child || this.#destroyed) {
        throw new CuaError('DISCONNECTED', 'cua-driver disconnected during initialization');
      }
      this.#serverInfo = initRes?.serverInfo || { name: 'cua-driver', version: 'unknown' };
      this.#sendNotification('notifications/initialized');
      this.#consecutiveFailures = 0;
      this.#nextReconnectAt = 0;
    } catch (err) {
      if (this.#proc === child) {
        recordFailureOnce();
        this.#cleanupProcess();
      }
      throw err;
    }
  }

  #recordFailure() {
    this.#consecutiveFailures += 1;
    const delayMs = Math.min(5_000, 500 * 2 ** (this.#consecutiveFailures - 1));
    this.#nextReconnectAt = Date.now() + delayMs;
  }

  #handleJsonLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      // Ignore non-JSON diagnostic lines emitted on stdout before handshake.
      return;
    }
    if (msg.id === undefined || msg.method !== undefined || !this.#pending.has(msg.id)) return;
    const entry = this.#pending.get(msg.id);
    this.#pending.delete(msg.id);
    clearTimeout(entry.timer);

    if (msg.error) {
      entry.reject(
        new CuaError(
          'RPC_ERROR',
          msg.error.message || 'MCP JSON-RPC error',
          { rpcCode: msg.error.code, data: msg.error.data },
        ),
      );
    } else {
      entry.resolve(msg.result);
    }
  }

  #sendNotification(method, params = undefined) {
    if (!this.#proc || !this.#proc.stdin || this.#proc.stdin.destroyed) return;
    const payload = params === undefined ? { jsonrpc: '2.0', method } : { jsonrpc: '2.0', method, params };
    try {
      this.#proc.stdin.write(`${JSON.stringify(payload)}\n`);
    } catch {
      // Ignore write failures; exit handler will clean up.
    }
  }

  #sendRaw(method, params, timeoutMs) {
    if (!this.#proc || !this.#proc.stdin || this.#proc.stdin.destroyed) {
      return Promise.reject(new CuaError('DISCONNECTED', 'cua-driver stdin is not writable'));
    }

    const id = this.#nextId++;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params });

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        if (method !== 'initialize' && !this.#destroyed) {
          this.#sendNotification('notifications/cancelled', {
            requestId: id,
            reason: `MCP call ${method} timed out after ${timeoutMs}ms`,
          });
        }
        reject(new CuaError('TIMEOUT', `MCP call ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.#pending.set(id, { resolve, reject, timer });
      try {
        this.#proc.stdin.write(`${payload}\n`);
      } catch (err) {
        clearTimeout(timer);
        this.#pending.delete(id);
        reject(new CuaError('DISCONNECTED', `Failed writing to cua-driver: ${err.message}`));
      }
    });
  }

  /**
   * Invoke an MCP tool over the persistent stdio connection.
   * Calls are serialized FIFO per bridge connection because `cua-driver >= 0.88.0`
   * rejects overlapping `tools/call` RPCs on a single MCP session (`-32000: A call is in progress`).
   */
  callTool(name, args = {}, { timeoutMs = this.#callTimeoutMs } = {}) {
    if (this.#destroyed) {
      return Promise.reject(new CuaError('DISCONNECTED', 'CuaMcpBridge has been shut down'));
    }
    const safeTimeoutMs =
      Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
        ? Math.round(Number(timeoutMs))
        : this.#callTimeoutMs;
    const deadlineAt = Date.now() + safeTimeoutMs;

    return new Promise((resolve, reject) => {
      const entry = {
        name,
        args,
        deadlineAt,
        resolve,
        reject,
        settled: false,
        waitTimer: null,
      };
      entry.waitTimer = setTimeout(() => {
        if (entry.settled) return;
        entry.settled = true;
        const idx = this.#toolQueue.indexOf(entry);
        if (idx >= 0) this.#toolQueue.splice(idx, 1);
        reject(new CuaError('TIMEOUT', `MCP call tools/call timed out after ${safeTimeoutMs}ms`));
      }, safeTimeoutMs);

      this.#toolQueue.push(entry);
      if (!this.#toolDraining) {
        void this.#drainToolQueue();
      }
    });
  }

  async #drainToolQueue() {
    if (this.#toolDraining) return;
    this.#toolDraining = true;
    try {
      while (this.#toolQueue.length > 0) {
        const entry = this.#toolQueue.shift();
        if (!entry || entry.settled) continue;

        const clearEntryWaitTimer = () => {
          if (entry.waitTimer) {
            clearTimeout(entry.waitTimer);
            entry.waitTimer = null;
          }
        };

        if (this.#destroyed) {
          clearEntryWaitTimer();
          entry.settled = true;
          entry.reject(new CuaError('DISCONNECTED', 'CuaMcpBridge has been shut down'));
          continue;
        }

        const remainingMs = entry.deadlineAt - Date.now();
        if (remainingMs <= 0) {
          clearEntryWaitTimer();
          entry.settled = true;
          entry.reject(new CuaError('TIMEOUT', 'MCP call tools/call timed out waiting in queue'));
          continue;
        }

        try {
          await this.ensureConnected();
          clearEntryWaitTimer();

          if (entry.settled) {
            continue;
          }
          if (this.#destroyed) {
            entry.settled = true;
            entry.reject(new CuaError('DISCONNECTED', 'CuaMcpBridge has been shut down'));
            continue;
          }

          const postConnectRemainingMs = entry.deadlineAt - Date.now();
          if (postConnectRemainingMs <= 0) {
            entry.settled = true;
            entry.reject(new CuaError('TIMEOUT', 'MCP call tools/call timed out while connecting'));
            continue;
          }

          const result = await this.#sendRaw(
            'tools/call',
            { name: entry.name, arguments: entry.args },
            postConnectRemainingMs,
          );
          if (result?.isError) {
            const structured = result.structuredContent || null;
            const textMsg = (result.content || [])
              .filter((item) => item.type === 'text')
              .map((item) => item.text)
              .join('\n');
            throw new CuaError(
              structured?.code || 'TOOL_ERROR',
              structured?.message || structured?.hint || textMsg || `Tool ${entry.name} returned an error`,
              structured,
            );
          }
          if (!entry.settled) {
            entry.settled = true;
            entry.resolve(result);
          }
        } catch (err) {
          clearEntryWaitTimer();
          if (!entry.settled) {
            entry.settled = true;
            entry.reject(err);
          }
        }
      }
    } finally {
      this.#toolDraining = false;
      if (this.#toolQueue.length > 0 && !this.#destroyed) {
        void this.#drainToolQueue();
      }
    }
  }

  /**
   * Query daemon-wide active sessions across all MCP leases via `cua-driver sessions --json`.
   * Unlike MCP `list_sessions` (which is lease-scoped), the CLI subcommand reflects sessions
   * started by Antigravity's separate MCP proxy lease too.
   */
  async listDaemonSessions({ timeoutMs = 2_000 } = {}) {
    const binaryPath = this.getBinaryPath();
    if (!binaryPath) {
      throw new CuaError('BINARY_MISSING', 'cua-driver binary not found');
    }
    const { stdout } = await this.#execFileFn(binaryPath, ['sessions', '--json'], {
      timeout: timeoutMs,
      windowsHide: true,
    });
    const parsed = JSON.parse(String(stdout || '{}').trim() || '{}');
    if (Array.isArray(parsed)) return parsed;
    return Array.isArray(parsed?.sessions) ? parsed.sessions : [];
  }

  /**
   * Revoke a single named session via `cua-driver revoke --session <sessionId>`.
   * Strictly validates the session ID (fail-closed) to reject empty, anonymous/implicit,
   * flag-like (`-`-prefixed), or whitespace/control-character payloads.
   */
  async revokeSession(sessionId, { timeoutMs = 5_000 } = {}) {
    const cleanId = validateSessionId(sessionId);
    let resCli;
    try {
      resCli = await this.runCli(['revoke', '--session', cleanId], { timeoutMs });
    } catch (err) {
      if (err instanceof CuaError) throw err;
      if (err?.killed) {
        throw new CuaError('TIMEOUT', `Revoking session "${cleanId}" timed out after ${timeoutMs}ms`);
      }
      const detail = String(err?.stderr || err?.stdout || '').trim();
      throw new CuaError(
        'REVOKE_FAILED',
        detail || `Failed to revoke session "${cleanId}"`,
        typeof err?.code === 'number' ? { exitCode: err.code } : null,
      );
    }
    return {
      ok: true,
      revokedSession: cleanId,
      stdout: resCli.stdout,
      stderr: resCli.stderr,
      output: resCli.stdout || resCli.stderr,
    };
  }

  /**
   * Emergency revocation invokes the standalone CLI subcommand `cua-driver revoke --all`
   * so it succeeds even if the MCP transport is busy or degraded.
   */
  async revokeAll({ timeoutMs = 5_000 } = {}) {
    const binaryPath = this.getBinaryPath();
    if (!binaryPath) {
      throw new CuaError('BINARY_MISSING', 'cua-driver binary not found');
    }
    const { stdout, stderr } = await this.#execFileFn(binaryPath, ['revoke', '--all'], {
      timeout: timeoutMs,
      windowsHide: true,
    });
    return { ok: true, stdout: String(stdout || '').trim(), stderr: String(stderr || '').trim() };
  }

  #staticMetaCache = null; // { key: `${binaryPath}:${mtimeMs}:${size}`, parsedManifest }

  #readBinaryFingerprint(binaryPath) {
    if (!binaryPath) return '';
    try {
      const st = statSync(binaryPath);
      return `${binaryPath}:${Math.round(st.mtimeMs)}:${st.size}`;
    } catch {
      return '';
    }
  }

  /**
   * Inspect live browser grants (`cua-driver grant status --json`).
   * Fails gracefully when the daemon is stopped instead of throwing.
   */
  async getGrantStatus({ timeoutMs = 4_000 } = {}) {
    const binaryPath = this.getBinaryPath();
    if (!binaryPath) {
      return {
        ok: false,
        daemonRunning: false,
        activeGrants: [],
        launchGrants: [],
        permissionMode: null,
        error: 'cua-driver binary not found',
        raw: null,
      };
    }

    try {
      const resCli = await this.runCli(['grant', 'status', '--json'], {
        timeoutMs,
        allowNonZeroExit: true,
      });
      const parsed = safeParseJson(resCli.stdout);
      if (resCli.exitCode === 0 && parsed) {
        return normalizeGrantStatus(parsed, { daemonRunning: true });
      }
      const detail = String(resCli.stderr || resCli.stdout || '').trim();
      return normalizeGrantStatus(parsed, {
        daemonRunning: false,
        error: detail || 'daemon_stopped',
      });
    } catch (err) {
      const detail = String(err?.stderr || err?.stdout || err?.message || '').trim();
      return normalizeGrantStatus(null, {
        daemonRunning: false,
        error: detail || 'grant_status_unavailable',
      });
    }
  }

  /**
   * Revoke an active browser grant (`cua-driver revoke --grant <scope>` / fallback `cua-driver grant revoke <scope>`)
   * or revoke every active session & grant (`cua-driver revoke --all`), then refresh `getGrantStatus()`.
   */
  async revokeGrant({ scope = 'existing-profile', all = false, browsers = [], timeoutMs = 5_000 } = {}) {
    if (all !== undefined && typeof all !== 'boolean') {
      throw new CuaError('INVALID_ARGUMENT', 'all must be a boolean');
    }

    const revokeAllFlag = all === true;
    let cleanScope = 'existing-profile';
    const browserArgs = [];

    if (!revokeAllFlag) {
      const rawScope = scope === undefined || scope === null ? 'existing-profile' : scope;
      if (typeof rawScope !== 'string' || !GRANT_SCOPE_RE.test(rawScope.trim())) {
        throw new CuaError('INVALID_ARGUMENT', `Invalid grant scope "${String(rawScope)}"`);
      }
      cleanScope = rawScope.trim();

      if (browsers !== undefined && browsers !== null) {
        if (!Array.isArray(browsers)) {
          throw new CuaError('INVALID_ARGUMENT', 'browsers must be an array of browser names');
        }
        for (const b of browsers) {
          if (typeof b !== 'string' || !BROWSER_NAME_RE.test(b.trim())) {
            throw new CuaError('INVALID_ARGUMENT', `Invalid browser name "${String(b)}"`);
          }
          browserArgs.push('--browser', b.trim().toLowerCase());
        }
      }
    }

    let resCli;
    if (revokeAllFlag) {
      try {
        resCli = await this.runCli(['revoke', '--all'], { timeoutMs });
      } catch (err) {
        if (err instanceof CuaError) throw err;
        if (err?.killed) {
          throw new CuaError('TIMEOUT', `Revoking all grants timed out after ${timeoutMs}ms`);
        }
        const detail = String(err?.stderr || err?.stdout || '').trim();
        throw new CuaError('REVOKE_FAILED', detail || 'Failed to revoke all grants');
      }
    } else {
      try {
        resCli = await this.runCli(['revoke', '--grant', cleanScope, ...browserArgs], { timeoutMs });
      } catch (primaryErr) {
        if (primaryErr instanceof CuaError) throw primaryErr;
        if (primaryErr?.killed) {
          throw new CuaError('TIMEOUT', `Revoking grant "${cleanScope}" timed out after ${timeoutMs}ms`);
        }
        // Fallback to `cua-driver grant revoke <scope>` if `revoke --grant` failed.
        try {
          resCli = await this.runCli(['grant', 'revoke', cleanScope, ...browserArgs], { timeoutMs });
        } catch (fallbackErr) {
          if (fallbackErr instanceof CuaError) throw fallbackErr;
          if (fallbackErr?.killed) {
            throw new CuaError('TIMEOUT', `Revoking grant "${cleanScope}" timed out after ${timeoutMs}ms`);
          }
          const detail = String(
            fallbackErr?.stderr || fallbackErr?.stdout || primaryErr?.stderr || primaryErr?.stdout || '',
          ).trim();
          throw new CuaError('REVOKE_FAILED', detail || `Failed to revoke grant "${cleanScope}"`);
        }
      }
    }

    const grants = await this.getGrantStatus({ timeoutMs });
    return {
      ok: true,
      revokedAll: revokeAllFlag,
      scope: revokeAllFlag ? 'all' : cleanScope,
      stdout: resCli.stdout,
      stderr: resCli.stderr,
      output: resCli.stdout || resCli.stderr,
      grants,
      activeGrants: grants.activeGrants,
      launchGrants: grants.launchGrants,
      permissionMode: grants.permissionMode,
    };
  }

  async getDriverStatus({ force = false, timeoutMs = 5_000 } = {}) {
    const binaryPath = this.getBinaryPath();
    if (!binaryPath) {
      return {
        available: false,
        version: null,
        minSupportedVersion: MIN_SUPPORTED_CUA_DRIVER_VERSION,
        versionSupported: false,
        update: null,
        channel: null,
        permissions: null,
        accessibilityScope: null,
        captureReady: null,
        captureWarmupMs: null,
        daemonRunning: false,
        grants: {
          ok: false,
          daemonRunning: false,
          activeGrants: [],
          launchGrants: [],
          permissionMode: null,
        },
        doctor: null,
        doctorOk: null,
        doctorProbes: [],
        config: normalizeDriverConfig(null),
        extensions: [],
        capabilities: {
          packedMcp: false,
          legacyMcpFlag: false,
        },
      };
    }

    const binKey = this.#readBinaryFingerprint(binaryPath);
    const reuseStatic =
      !force && Boolean(binKey) && this.#staticMetaCache && this.#staticMetaCache.key === binKey;

    const checkUpdateArgs = force ? ['check-update', '--json', '--no-cache'] : ['check-update', '--json'];
    const doctorTimeoutMs = Math.max(timeoutMs, 10_000);
    const [updateRes, channelRes, permsRes, configRes, grantsRes, daemonStatusRes, doctorRes, manifestRes] =
      await Promise.allSettled([
        this.runCli(checkUpdateArgs, { timeoutMs }),
        this.runCli(['channel', 'status', '--json'], { timeoutMs }),
        this.runCli(['permissions', 'status', '--json'], { timeoutMs }),
        this.runCli(['config', 'show'], { timeoutMs }),
        this.getGrantStatus({ timeoutMs }),
        this.runCli(['status'], { timeoutMs, allowNonZeroExit: true }),
        this.runCli(['doctor', '--json'], { timeoutMs: doctorTimeoutMs, allowNonZeroExit: true }),
        reuseStatic
          ? Promise.resolve({ cached: true, parsedManifest: this.#staticMetaCache.parsedManifest })
          : this.runCli(['manifest'], { timeoutMs }),
      ]);

    const update = updateRes.status === 'fulfilled' ? safeParseJson(updateRes.value.stdout) : null;
    const channel = channelRes.status === 'fulfilled' ? safeParseJson(channelRes.value.stdout) : null;
    const permissions = permsRes.status === 'fulfilled' ? safeParseJson(permsRes.value.stdout) : null;
    const rawConfig = configRes.status === 'fulfilled' ? safeParseJson(configRes.value.stdout) : null;
    const grants =
      grantsRes.status === 'fulfilled'
        ? grantsRes.value
        : normalizeGrantStatus(null, { daemonRunning: false, error: 'grant_status_unavailable' });
    const daemonStatus =
      daemonStatusRes.status === 'fulfilled'
        ? parseDriverStatusText(daemonStatusRes.value.stdout || daemonStatusRes.value.stderr)
        : parseDriverStatusText('');
    const doctor = doctorRes.status === 'fulfilled' ? safeParseJson(doctorRes.value.stdout) : null;
    const doctorProbes = Array.isArray(doctor?.probes) ? doctor.probes : [];
    const doctorOk = typeof doctor?.ok === 'boolean' ? doctor.ok : null;
    const parsedManifest =
      manifestRes.status === 'fulfilled'
        ? manifestRes.value?.cached
          ? manifestRes.value.parsedManifest
          : parseCuaDriverManifestJson(manifestRes.value.stdout)
        : this.#probeManifest
          ? this.#probeManifest(binaryPath, { force })
          : parseCuaDriverManifestJson(null);

    if (binKey && !reuseStatic && manifestRes.status === 'fulfilled') {
      this.#staticMetaCache = { key: binKey, parsedManifest };
    }

    const version =
      channel?.current_version ||
      update?.current_version ||
      doctor?.build?.version ||
      rawConfig?.version ||
      parsedManifest?.binaryVersion ||
      this.#serverInfo?.version ||
      null;
    const versionStr = version ? String(version) : null;
    const versionSupported = isDriverVersionSupported(versionStr);
    const parsedMinCmp = compareSemver(versionStr, MIN_SUPPORTED_CUA_DRIVER_VERSION);
    const meetsModernVersion = parsedMinCmp !== null && parsedMinCmp >= 0;
    const accessibilityScope = normalizeAccessibilityScope(
      permissions?.accessibility_scope ?? permissions?.accessibilityScope ?? null,
    );

    return {
      available: true,
      version: versionStr,
      minSupportedVersion: MIN_SUPPORTED_CUA_DRIVER_VERSION,
      versionSupported,
      update,
      channel,
      permissions,
      accessibilityScope,
      captureReady: daemonStatus.captureReady,
      captureWarmupMs: daemonStatus.captureWarmupMs,
      daemonRunning: daemonStatus.daemonRunning || Boolean(permissions?.daemon_running) || Boolean(grants?.daemonRunning),
      grants,
      doctor,
      doctorOk,
      doctorProbes,
      config: normalizeDriverConfig(rawConfig),
      extensions: [],
      capabilities: {
        packedMcp: Boolean(parsedManifest?.supportsPackedMcp) || meetsModernVersion,
        legacyMcpFlag: Boolean(parsedManifest?.supportsLegacyMcpFlag) || meetsModernVersion,
      },
    };
  }

  async setDriverChannel(channel, { timeoutMs = 6_000 } = {}) {
    const cleanChannel = validateDriverChannel(channel);
    let resCli;
    try {
      resCli = await this.runCli(['channel', 'set', cleanChannel, '--json'], { timeoutMs });
    } catch (err) {
      if (err instanceof CuaError) throw err;
      if (err?.killed) {
        throw new CuaError('TIMEOUT', `Setting driver channel timed out after ${timeoutMs}ms`);
      }
      const detail = String(err?.stderr || err?.stdout || '').trim();
      throw new CuaError('DRIVER_CLI_FAILED', detail || `Failed to set channel "${cleanChannel}"`);
    }
    const parsed = safeParseJson(resCli.stdout);
    return {
      ok: true,
      channel: parsed || { selected_channel: cleanChannel },
      stdout: resCli.stdout,
    };
  }

  async updateDriver({ apply = false, timeoutMs = 60_000 } = {}) {
    const args = apply === true ? ['update', '--apply', '--json'] : ['update', '--json'];
    let resCli;
    try {
      resCli = await this.runCli(args, { timeoutMs });
    } catch (err) {
      if (err instanceof CuaError) throw err;
      if (err?.killed) {
        throw new CuaError('TIMEOUT', `cua-driver update timed out after ${timeoutMs}ms`);
      }
      const detail = String(err?.stderr || err?.stdout || '').trim();
      throw new CuaError('DRIVER_UPDATE_FAILED', detail || 'cua-driver update failed');
    }
    const parsed = safeParseJson(resCli.stdout);
    return {
      ok: true,
      applied: apply === true,
      result: parsed,
      stdout: resCli.stdout,
      stderr: resCli.stderr,
    };
  }

  async runDriverDiagnose({ timeoutMs = 15_000 } = {}) {
    let resCli;
    try {
      resCli = await this.runCli(['doctor', '--json'], { timeoutMs, allowNonZeroExit: true });
    } catch (err) {
      if (err instanceof CuaError) throw err;
      if (err?.killed) {
        throw new CuaError('TIMEOUT', `cua-driver doctor timed out after ${timeoutMs}ms`);
      }
      throw new CuaError('DRIVER_CLI_FAILED', 'cua-driver doctor failed');
    }
    const parsed = safeParseJson(resCli.stdout);
    const exitCode = Number.isInteger(resCli.exitCode) ? resCli.exitCode : 0;
    const probes = Array.isArray(parsed?.probes) ? parsed.probes : [];
    const passed = typeof parsed?.ok === 'boolean' ? parsed.ok : exitCode === 0;
    const reportLines = probes.map(
      (p) => `[${String(p?.status || 'unknown').toUpperCase()}] ${p?.label || 'probe'}: ${p?.message || ''}`.trim(),
    );
    return {
      ok: true,
      passed,
      doctorOk: passed,
      exitCode,
      build: parsed?.build || null,
      probes,
      result: parsed,
      stdout: resCli.stdout,
      stderr: resCli.stderr,
      report: reportLines.length > 0 ? reportLines.join('\n') : resCli.stdout || resCli.stderr,
      ranAt: Date.now(),
    };
  }

  async diagnoseDriver(opts = {}) {
    return this.runDriverDiagnose(opts);
  }

  async runDriverDoctorFix({ timeoutMs = 15_000 } = {}) {
    let resCli;
    try {
      resCli = await this.runCli(['doctor', '--fix', '--json'], { timeoutMs, allowNonZeroExit: true });
    } catch (err) {
      if (err instanceof CuaError) throw err;
      if (err?.killed) {
        throw new CuaError('TIMEOUT', `cua-driver doctor --fix timed out after ${timeoutMs}ms`);
      }
      throw new CuaError('DRIVER_CLI_FAILED', 'cua-driver doctor --fix failed');
    }
    const parsed = safeParseJson(resCli.stdout);
    const exitCode = Number.isInteger(resCli.exitCode) ? resCli.exitCode : 0;
    const probes = Array.isArray(parsed?.probes) ? parsed.probes : [];
    const passed = typeof parsed?.ok === 'boolean' ? parsed.ok : exitCode === 0;
    return {
      ok: true,
      fixed: true,
      passed,
      doctorOk: passed,
      exitCode,
      build: parsed?.build || null,
      probes,
      result: parsed,
      stdout: resCli.stdout,
      stderr: resCli.stderr,
      ranAt: Date.now(),
    };
  }

  async testDriver({ timeoutMs = 25_000 } = {}) {
    let resCli;
    try {
      resCli = await this.runCli(['test', '--json'], { timeoutMs, allowNonZeroExit: true });
    } catch (err) {
      if (err instanceof CuaError) throw err;
      if (err?.killed) {
        throw new CuaError('TIMEOUT', `cua-driver test timed out after ${timeoutMs}ms`);
      }
      throw new CuaError('DRIVER_CLI_FAILED', 'cua-driver test failed');
    }
    const parsed = safeParseJson(resCli.stdout);
    const exitCode = Number.isInteger(resCli.exitCode) ? resCli.exitCode : 0;
    const probes = Array.isArray(parsed?.probes) ? parsed.probes : [];
    return {
      ok: true,
      passed: typeof parsed?.ok === 'boolean' ? parsed.ok : exitCode === 0,
      exitCode,
      build: parsed?.build || null,
      probes,
      result: parsed,
      stdout: resCli.stdout,
      stderr: resCli.stderr,
      ranAt: Date.now(),
    };
  }

  async setDriverConfig(patch, { timeoutMs = 6_000 } = {}) {
    const commands = buildDriverConfigCommands(patch);
    for (const cmdArgs of commands) {
      try {
        await this.runCli(cmdArgs, { timeoutMs });
      } catch (err) {
        if (err instanceof CuaError) throw err;
        if (err?.killed) {
          throw new CuaError('TIMEOUT', `Updating driver config timed out after ${timeoutMs}ms`);
        }
        const detail = String(err?.stderr || err?.stdout || '').trim();
        throw new CuaError('DRIVER_CLI_FAILED', detail || `Failed to run cua-driver ${cmdArgs.join(' ')}`);
      }
    }
    let rawConfig = null;
    try {
      const showRes = await this.runCli(['config', 'show'], { timeoutMs });
      rawConfig = safeParseJson(showRes.stdout);
    } catch {
      rawConfig = null;
    }
    return {
      ok: true,
      config: rawConfig ? normalizeDriverConfig(rawConfig) : null,
    };
  }

  async setCursorConfig(patch, opts = {}) {
    return this.setDriverConfig(patch, opts);
  }

  #rejectAllPending(err) {
    for (const [, entry] of this.#pending) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.#pending.clear();
    while (this.#toolQueue.length > 0) {
      const queued = this.#toolQueue.shift();
      if (!queued || queued.settled) continue;
      clearTimeout(queued.waitTimer);
      queued.waitTimer = null;
      queued.settled = true;
      queued.reject(err);
    }
  }

  #cleanupProcess() {
    if (!this.#proc) return;
    const proc = this.#proc;
    this.#proc = null;
    this.#serverInfo = null;
    this.#framer?.reset();
    this.#framer = null;
    terminateChildProcess(proc);
  }

  destroy() {
    this.#destroyed = true;
    this.#rejectAllPending(new CuaError('DISCONNECTED', 'Bridge destroyed'));
    this.#cleanupProcess();
  }
}

export function extractStructuredContent(toolResult) {
  if (!toolResult) return null;
  if (toolResult.structuredContent && typeof toolResult.structuredContent === 'object') {
    return toolResult.structuredContent;
  }
  const textBlock = (toolResult.content || []).find((c) => c.type === 'text' && c.text);
  if (!textBlock) return null;
  try {
    return JSON.parse(textBlock.text);
  } catch {
    return { text: textBlock.text };
  }
}

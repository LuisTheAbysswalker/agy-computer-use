// Persistent JSON-RPC 2.0 stdio bridge directly to open-source `cua-driver mcp` (`trycua/cua`) (`src/cua/bridge.mjs`).

import { execFile, spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { promisify } from 'node:util';
import {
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

export const VALID_DRIVER_CHANNELS = Object.freeze(['stable', 'nightly']);
export const VALID_CURSOR_STYLES = Object.freeze([
  'signature_arc',
  'spring_settle',
  'magnetic',
  'comet_swoop',
  'adaptive',
  'classic',
  'default',
]);
export const VALID_CURSOR_TIMINGS = Object.freeze(['native', 'fitts', 'fixed', 'steady', 'default']);
export const VALID_CURSOR_EFFECT_KEYS = Object.freeze(['trail', 'glow', 'magnet', 'ripple', 'squish']);
export const VALID_CURSOR_EFFECT_VALUES = Object.freeze(['on', 'off', 'default']);
export const VALID_CURSOR_BADGES = Object.freeze(['minimal', 'verbose', 'off', 'default']);
export const VALID_CURSOR_TOGGLES = Object.freeze(['on', 'off', 'default']);
export const VALID_CURSOR_ROTATES = Object.freeze(['heading', 'lean', 'off', 'default']);

const ALLOWED_CURSOR_PATCH_KEYS = new Set([
  'reset',
  'style',
  'timing',
  'effects',
  'badges',
  'float',
  'halo',
  'rotate',
]);

function safeParseJson(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  try {
    return JSON.parse(text.trim());
  } catch {
    return null;
  }
}

export function validateDriverChannel(channel) {
  if (typeof channel !== 'string' || !VALID_DRIVER_CHANNELS.includes(channel)) {
    throw new CuaError('INVALID_ARGUMENT', 'channel must be "stable" or "nightly"');
  }
  return channel;
}

export function validateCursorConfigPatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new CuaError('INVALID_ARGUMENT', 'cursor config payload must be a JSON object');
  }

  for (const key of Object.keys(patch)) {
    if (!ALLOWED_CURSOR_PATCH_KEYS.has(key)) {
      throw new CuaError('INVALID_ARGUMENT', `Unknown cursor config key "${key}"`);
    }
  }

  if (patch.reset !== undefined) {
    if (typeof patch.reset !== 'boolean') {
      throw new CuaError('INVALID_ARGUMENT', 'reset must be a boolean');
    }
    if (patch.reset === true) {
      return [
        ['config', 'set', 'cursor.motion', 'default'],
        ['config', 'set', 'cursor.badges', 'default'],
        ['config', 'set', 'cursor.float', 'default'],
        ['config', 'set', 'cursor.halo', 'default'],
        ['config', 'set', 'cursor.rotate', 'default'],
      ];
    }
  }

  const commands = [];

  if (patch.style !== undefined) {
    if (typeof patch.style !== 'string' || !VALID_CURSOR_STYLES.includes(patch.style)) {
      throw new CuaError('INVALID_ARGUMENT', `Invalid cursor style "${String(patch.style)}"`);
    }
    commands.push(['config', 'set', 'cursor.motion.style', patch.style]);
  }

  if (patch.timing !== undefined) {
    if (typeof patch.timing !== 'string' || !VALID_CURSOR_TIMINGS.includes(patch.timing)) {
      throw new CuaError('INVALID_ARGUMENT', `Invalid cursor timing "${String(patch.timing)}"`);
    }
    const cliVal = patch.timing === 'steady' ? 'default' : patch.timing;
    commands.push(['config', 'set', 'cursor.motion.timing', cliVal]);
  }

  if (patch.effects !== undefined) {
    if (!patch.effects || typeof patch.effects !== 'object' || Array.isArray(patch.effects)) {
      throw new CuaError('INVALID_ARGUMENT', 'effects must be an object mapping effect keys to on|off|default');
    }
    for (const [ek, ev] of Object.entries(patch.effects)) {
      if (!VALID_CURSOR_EFFECT_KEYS.includes(ek)) {
        throw new CuaError('INVALID_ARGUMENT', `Unknown cursor effect key "${ek}"`);
      }
      if (typeof ev !== 'string' || !VALID_CURSOR_EFFECT_VALUES.includes(ev)) {
        throw new CuaError('INVALID_ARGUMENT', `Invalid cursor effect value "${String(ev)}" for "${ek}"`);
      }
      commands.push(['config', 'set', `cursor.motion.effects.${ek}`, ev]);
    }
  }

  if (patch.badges !== undefined) {
    if (typeof patch.badges !== 'string' || !VALID_CURSOR_BADGES.includes(patch.badges)) {
      throw new CuaError('INVALID_ARGUMENT', `Invalid cursor badges value "${String(patch.badges)}"`);
    }
    commands.push(['config', 'set', 'cursor.badges', patch.badges]);
  }

  if (patch.float !== undefined) {
    if (typeof patch.float !== 'string' || !VALID_CURSOR_TOGGLES.includes(patch.float)) {
      throw new CuaError('INVALID_ARGUMENT', `Invalid cursor float value "${String(patch.float)}"`);
    }
    commands.push(['config', 'set', 'cursor.float', patch.float]);
  }

  if (patch.halo !== undefined) {
    if (typeof patch.halo !== 'string' || !VALID_CURSOR_TOGGLES.includes(patch.halo)) {
      throw new CuaError('INVALID_ARGUMENT', `Invalid cursor halo value "${String(patch.halo)}"`);
    }
    commands.push(['config', 'set', 'cursor.halo', patch.halo]);
  }

  if (patch.rotate !== undefined) {
    if (typeof patch.rotate !== 'string' || !VALID_CURSOR_ROTATES.includes(patch.rotate)) {
      throw new CuaError('INVALID_ARGUMENT', `Invalid cursor rotate value "${String(patch.rotate)}"`);
    }
    commands.push(['config', 'set', 'cursor.rotate', patch.rotate]);
  }

  if (commands.length === 0) {
    throw new CuaError('INVALID_ARGUMENT', 'No valid cursor config changes provided');
  }

  return commands;
}

function normalizeTriState(val) {
  if (val === true || val === 'on' || val === 'true') return 'on';
  if (val === false || val === 'off' || val === 'false') return 'off';
  return 'default';
}

function normalizeOnOff(val, fallback = 'on') {
  if (val === true || val === 'on' || val === 'true') return 'on';
  if (val === false || val === 'off' || val === 'false') return 'off';
  return fallback;
}

export function normalizeDriverConfig(rawConfig) {
  const rawCursor = rawConfig?.cursor && typeof rawConfig.cursor === 'object' ? rawConfig.cursor : {};
  const rawMotion = rawCursor.motion && typeof rawCursor.motion === 'object' ? rawCursor.motion : {};
  const rawEffects = rawMotion.effects && typeof rawMotion.effects === 'object' ? rawMotion.effects : {};

  const style =
    typeof rawMotion.style === 'string' && VALID_CURSOR_STYLES.includes(rawMotion.style) && rawMotion.style !== 'default'
      ? rawMotion.style
      : 'signature_arc';
  const timing =
    typeof rawMotion.timing === 'string' && VALID_CURSOR_TIMINGS.includes(rawMotion.timing) && rawMotion.timing !== 'default'
      ? rawMotion.timing
      : 'steady';
  const badges =
    typeof rawCursor.badges === 'string' && VALID_CURSOR_BADGES.includes(rawCursor.badges) && rawCursor.badges !== 'default'
      ? rawCursor.badges
      : 'minimal';
  const rotate =
    typeof rawCursor.rotate === 'string' && VALID_CURSOR_ROTATES.includes(rawCursor.rotate) && rawCursor.rotate !== 'default'
      ? rawCursor.rotate
      : 'heading';

  return {
    cursor: {
      style,
      timing,
      effects: {
        trail: normalizeTriState(rawEffects.trail),
        glow: normalizeTriState(rawEffects.glow),
        magnet: normalizeTriState(rawEffects.magnet),
        ripple: normalizeTriState(rawEffects.ripple),
        squish: normalizeTriState(rawEffects.squish),
      },
      badges,
      float: normalizeOnOff(rawCursor.float, 'on'),
      halo: normalizeOnOff(rawCursor.halo, 'on'),
      rotate,
    },
  };
}

export function parseCursorThemes(stdout) {
  const text = String(stdout || '').trim();
  if (!text) return [];
  const parsed = safeParseJson(text);
  if (Array.isArray(parsed)) {
    return parsed
      .map((item) => (typeof item === 'string' ? item.trim() : String(item?.id || item?.name || '').trim()))
      .filter(Boolean);
  }
  if (parsed && Array.isArray(parsed.themes)) {
    return parsed.themes
      .map((item) => (typeof item === 'string' ? item.trim() : String(item?.id || item?.name || '').trim()))
      .filter(Boolean);
  }
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => Boolean(line) && !line.startsWith('#'));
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

  async callTool(name, args = {}, { timeoutMs = this.#callTimeoutMs } = {}) {
    await this.ensureConnected();
    const result = await this.#sendRaw('tools/call', { name, arguments: args }, timeoutMs);
    if (result?.isError) {
      const structured = result.structuredContent || null;
      const textMsg = (result.content || [])
        .filter((item) => item.type === 'text')
        .map((item) => item.text)
        .join('\n');
      throw new CuaError(
        structured?.code || 'TOOL_ERROR',
        structured?.message || structured?.hint || textMsg || `Tool ${name} returned an error`,
        structured,
      );
    }
    return result;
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

  #staticMetaCache = null; // { key: `${binaryPath}:${mtimeMs}:${size}`, themes, parsedManifest }

  #readBinaryFingerprint(binaryPath) {
    if (!binaryPath) return '';
    try {
      const st = statSync(binaryPath);
      return `${binaryPath}:${Math.round(st.mtimeMs)}:${st.size}`;
    } catch {
      return '';
    }
  }

  async getDriverStatus({ force = false, timeoutMs = 5_000 } = {}) {
    const binaryPath = this.getBinaryPath();
    if (!binaryPath) {
      return {
        available: false,
        version: null,
        update: null,
        channel: null,
        permissions: null,
        config: normalizeDriverConfig(null),
        themes: [],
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
    const [updateRes, channelRes, permsRes, configRes, themesRes, extRes, manifestRes] = await Promise.allSettled([
      this.runCli(checkUpdateArgs, { timeoutMs }),
      this.runCli(['channel', 'status', '--json'], { timeoutMs }),
      this.runCli(['permissions', 'status', '--json'], { timeoutMs }),
      this.runCli(['config', 'show'], { timeoutMs }),
      reuseStatic ? Promise.resolve({ cached: true, themes: this.#staticMetaCache.themes }) : this.runCli(['cursor-theme', 'list'], { timeoutMs }),
      this.runCli(['extension', 'list', '--json'], { timeoutMs }),
      reuseStatic ? Promise.resolve({ cached: true, parsedManifest: this.#staticMetaCache.parsedManifest }) : this.runCli(['manifest'], { timeoutMs }),
    ]);

    const update = updateRes.status === 'fulfilled' ? safeParseJson(updateRes.value.stdout) : null;
    const channel = channelRes.status === 'fulfilled' ? safeParseJson(channelRes.value.stdout) : null;
    const permissions = permsRes.status === 'fulfilled' ? safeParseJson(permsRes.value.stdout) : null;
    const rawConfig = configRes.status === 'fulfilled' ? safeParseJson(configRes.value.stdout) : null;
    const themes =
      themesRes.status === 'fulfilled'
        ? themesRes.value?.cached
          ? themesRes.value.themes
          : parseCursorThemes(themesRes.value.stdout)
        : [];
    const rawExtensions = extRes.status === 'fulfilled' ? safeParseJson(extRes.value.stdout) : null;
    const extensions = normalizeDriverExtensions(rawExtensions);
    const parsedManifest =
      manifestRes.status === 'fulfilled'
        ? manifestRes.value?.cached
          ? manifestRes.value.parsedManifest
          : parseCuaDriverManifestJson(manifestRes.value.stdout)
        : this.#probeManifest
          ? this.#probeManifest(binaryPath, { force })
          : parseCuaDriverManifestJson(null);

    if (binKey && !reuseStatic && themesRes.status === 'fulfilled' && manifestRes.status === 'fulfilled') {
      this.#staticMetaCache = { key: binKey, themes, parsedManifest };
    }

    const version =
      channel?.current_version ||
      update?.current_version ||
      rawConfig?.version ||
      parsedManifest?.binaryVersion ||
      this.#serverInfo?.version ||
      null;

    return {
      available: true,
      version: version ? String(version) : null,
      update,
      channel,
      permissions,
      config: normalizeDriverConfig(rawConfig),
      themes,
      extensions,
      capabilities: {
        packedMcp: Boolean(parsedManifest?.supportsPackedMcp),
        legacyMcpFlag: Boolean(parsedManifest?.supportsLegacyMcpFlag),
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

  async diagnoseDriver({ timeoutMs = 10_000 } = {}) {
    let resCli;
    try {
      resCli = await this.runCli(['diagnose'], { timeoutMs, allowNonZeroExit: true });
    } catch (err) {
      if (err instanceof CuaError) throw err;
      if (err?.killed) {
        throw new CuaError('TIMEOUT', `cua-driver diagnose timed out after ${timeoutMs}ms`);
      }
      throw new CuaError('DRIVER_CLI_FAILED', 'cua-driver diagnose failed');
    }
    return {
      ok: true,
      exitCode: Number.isInteger(resCli.exitCode) ? resCli.exitCode : 0,
      stdout: resCli.stdout,
      stderr: resCli.stderr,
      report: resCli.stdout || resCli.stderr,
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
    return {
      ok: true,
      passed: exitCode === 0,
      exitCode,
      result: parsed,
      stdout: resCli.stdout,
      stderr: resCli.stderr,
      ranAt: Date.now(),
    };
  }

  async setCursorConfig(patch, { timeoutMs = 6_000 } = {}) {
    const commands = validateCursorConfigPatch(patch);
    for (const cmdArgs of commands) {
      try {
        await this.runCli(cmdArgs, { timeoutMs });
      } catch (err) {
        if (err instanceof CuaError) throw err;
        if (err?.killed) {
          throw new CuaError('TIMEOUT', `Updating cursor config timed out after ${timeoutMs}ms`);
        }
        const detail = String(err?.stderr || err?.stdout || '').trim();
        throw new CuaError('DRIVER_CLI_FAILED', detail || `Failed to update ${cmdArgs[2]}`);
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

  #rejectAllPending(err) {
    for (const [, entry] of this.#pending) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.#pending.clear();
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

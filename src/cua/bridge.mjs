// Persistent JSON-RPC 2.0 stdio bridge directly to open-source `cua-driver mcp` (`trycua/cua`) (`src/cua/bridge.mjs`).

import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { resolveCuaDriverBinary } from '../shared/binary.mjs';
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

    const child = this.#spawnFn(binaryPath, ['mcp'], {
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

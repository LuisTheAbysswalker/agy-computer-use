// Persistent JSON-RPC 2.0 stdio bridge to `cua-driver mcp` (`src/cua/bridge.mjs`).

import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { resolveCuaDriverBinary } from '../shared/binary.mjs';
import {
  MAX_RPC_LINE_BYTES,
  PLUGIN_VERSION,
  RPC_CALL_TIMEOUT_MS,
  RPC_INIT_TIMEOUT_MS,
} from '../shared/constants.mjs';

const execFileAsync = promisify(execFile);

export class CuaError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'CuaError';
    this.code = code;
    this.details = details;
  }
}

export class CuaMcpBridge {
  #binaryPath;
  #resolveBinary;
  #spawnFn;
  #execFileFn;
  #initTimeoutMs;
  #callTimeoutMs;

  #proc = null;
  #readyPromise = null;
  #buffer = '';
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
  } = {}) {
    this.#binaryPath = binaryPath;
    this.#resolveBinary = resolveBinary;
    this.#spawnFn = spawnFn;
    this.#execFileFn = execFileFn;
    this.#initTimeoutMs = initTimeoutMs;
    this.#callTimeoutMs = callTimeoutMs;
  }

  getBinaryPath() {
    if (!this.#binaryPath) {
      this.#binaryPath = this.#resolveBinary();
    }
    return this.#binaryPath;
  }

  getStatus() {
    const binaryPath = this.getBinaryPath();
    return {
      binaryFound: Boolean(binaryPath),
      binaryPath,
      connected: Boolean(this.#proc && !this.#proc.killed && this.#serverInfo),
      serverInfo: this.#serverInfo,
      consecutiveFailures: this.#consecutiveFailures,
      stderrTail: this.#stderrTail.slice(-5),
    };
  }

  async ensureConnected() {
    if (this.#destroyed) {
      throw new CuaError('DISCONNECTED', 'CuaMcpBridge has been shut down');
    }
    if (this.#proc && !this.#proc.killed && this.#serverInfo) {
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
        'cua-driver binary not found. Install it via https://cua.ai/driver/install.sh',
      );
    }

    this.#readyPromise = this.#connect(binaryPath).finally(() => {
      this.#readyPromise = null;
    });
    return this.#readyPromise;
  }

  async #connect(binaryPath) {
    this.#cleanupProcess();
    this.#buffer = '';
    this.#stderrTail = [];

    const child = this.#spawnFn(binaryPath, ['mcp'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.#proc = child;

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => this.#onStdoutData(chunk));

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

    const onDisconnect = (reason) => {
      if (this.#proc !== child) return;
      this.#proc = null;
      this.#serverInfo = null;
      this.#buffer = '';
      this.#rejectAllPending(new CuaError('DISCONNECTED', reason, { stderr: this.#stderrTail.slice(-5) }));
    };

    child.once('error', (err) => {
      this.#recordFailure();
      onDisconnect(`cua-driver process error: ${err.message}`);
    });

    child.once('exit', (code, signal) => {
      if (!this.#destroyed) {
        this.#recordFailure();
      }
      onDisconnect(`cua-driver mcp exited (code=${code}, signal=${signal})`);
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
      this.#serverInfo = initRes?.serverInfo || { name: 'cua-driver', version: 'unknown' };
      this.#sendNotification('notifications/initialized');
      this.#consecutiveFailures = 0;
      this.#nextReconnectAt = 0;
    } catch (err) {
      this.#recordFailure();
      this.#cleanupProcess();
      throw err;
    }
  }

  #recordFailure() {
    this.#consecutiveFailures += 1;
    const delayMs = Math.min(5_000, 500 * 2 ** (this.#consecutiveFailures - 1));
    this.#nextReconnectAt = Date.now() + delayMs;
  }

  #onStdoutData(chunk) {
    this.#buffer += chunk;
    if (this.#buffer.length > MAX_RPC_LINE_BYTES) {
      const err = new CuaError('PROTOCOL_ERROR', 'MCP stdout frame exceeded maximum size limit');
      this.#buffer = '';
      this.#cleanupProcess();
      this.#rejectAllPending(err);
      return;
    }

    let nlIndex;
    while ((nlIndex = this.#buffer.indexOf('\n')) !== -1) {
      const line = this.#buffer.slice(0, nlIndex).trim();
      this.#buffer = this.#buffer.slice(nlIndex + 1);
      if (!line) continue;
      this.#handleJsonLine(line);
    }
  }

  #handleJsonLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      // Ignore non-JSON diagnostic lines emitted on stdout before handshake.
      return;
    }
    if (msg.id === undefined || !this.#pending.has(msg.id)) return;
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
    this.#proc.stdin.write(`${JSON.stringify(payload)}\n`);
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
    try {
      proc.kill('SIGTERM');
    } catch {
      // Process may already be gone.
    }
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

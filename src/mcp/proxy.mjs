// Lean stdio JSON-RPC 2.0 MCP filtering proxy directly over open-source `cua-driver` (`trycua/cua`) (`src/mcp/proxy.mjs`).

import { spawn } from 'node:child_process';
import { resolveCuaDriverBinary } from '../shared/binary.mjs';
import {
  MAX_RPC_LINE_BYTES,
  PLUGIN_VERSION,
  RPC_INIT_TIMEOUT_MS,
  SIDECAR_URI,
} from '../shared/constants.mjs';
import { NdjsonLineFramer } from '../shared/ndjson.mjs';
import { terminateChildProcess } from '../shared/process.mjs';
import { extractActivityFromToolCall } from '../pip/runtime-bridge.mjs';
import { createToolPolicy } from './profiles.mjs';

const PREVIEW_HINT =
  `\nLive Preview: an always-on-top floating PiP window opens automatically when auto-PiP is enabled, and you can also surface [${SIDECAR_URI}](${SIDECAR_URI}) for the Antigravity side pane.`;

const MISSING_BINARY_INSTRUCTIONS =
  'Open-source cua-driver (https://github.com/trycua/cua) runtime is not installed yet. Install it via: /bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)" -- --no-connect, then grant macOS Accessibility & Screen Recording permissions via ~/.local/bin/cua-driver permissions grant.';

function hasRequestId(msg) {
  return msg && msg.id !== undefined && msg.id !== null;
}

/**
 * Create a lightweight MCP stdio filtering proxy over `cua-driver mcp` that:
 * 1. Resolves `cua-driver` dynamically across macOS/Windows/Linux (re-checking if installed later).
 * 2. Strips browser-conflicting, deprecated, and vanity cursor/config tools per profile.
 * 3. Fails closed on stripped or malformed `tools/call` requests before touching upstream.
 * 4. Automatically re-handshakes upstream if `cua-driver mcp` restarts mid-session.
 * 5. Fails gracefully on missing binary without crash-looping the host MCP manager.
 */
export function createMcpFilterProxy({
  profile,
  extraTools,
  disableTools,
  settingsStore = null,
  env = process.env,
  binaryPath = null,
  resolveBinary = resolveCuaDriverBinary,
  spawnFn = spawn,
  initTimeoutMs = RPC_INIT_TIMEOUT_MS,
  maxLineBytes = MAX_RPC_LINE_BYTES,
  inStream = process.stdin,
  outStream = process.stdout,
  errStream = process.stderr,
  onToolActivity = null,
  onClose = null,
} = {}) {
  const staticPolicy = createToolPolicy({ profile, extraTools, disableTools, env });
  const getActivePolicy = () => {
    if (!settingsStore) return staticPolicy;
    const saved = settingsStore.get();
    return createToolPolicy({
      profile: profile ?? (env.AGY_CU_TOOL_PROFILE || saved.toolProfile),
      extraTools: extraTools ?? (env.AGY_CU_EXTRA_TOOLS !== undefined ? undefined : saved.extraTools),
      disableTools:
        disableTools ?? (env.AGY_CU_DISABLE_TOOLS !== undefined ? undefined : saved.disableTools),
      env,
    });
  };
  let resolvedBinary =
    binaryPath || resolveBinary({ customPath: settingsStore?.get().customDriverPath || '' });

  let upstream = null;
  let closed = false;
  let lastInitializeParams = null;
  let clientInitialized = false;
  let upstreamHandshaked = false;
  let reinitSeq = 0;
  let reinitState = null;

  // Map upstream request id -> metadata so we know how to post-process its response.
  const inflightMeta = new Map();

  function emitActivity(payload) {
    if (!payload || typeof onToolActivity !== 'function') return;
    try {
      onToolActivity(payload);
    } catch {
      // Never disrupt MCP JSON-RPC flow on PiP notification failures.
    }
  }

  function extractResultTarget(result) {
    let sc = result?.structuredContent;
    if (!sc && Array.isArray(result?.content)) {
      for (const item of result.content) {
        if (item?.type === 'text' && typeof item.text === 'string') {
          try {
            const parsed = JSON.parse(item.text);
            if (parsed && typeof parsed === 'object') {
              sc = parsed;
              break;
            }
          } catch {
            // Non-JSON text content.
          }
        }
      }
    }
    if (!sc || typeof sc !== 'object') return null;
    const pid = Number(sc.pid ?? sc.window?.pid ?? sc.windows?.[0]?.pid);
    const windowId = Number(
      sc.window_id ?? sc.windowId ?? sc.window?.window_id ?? sc.windows?.[0]?.window_id,
    );
    const app = String(sc.app_name ?? sc.app ?? sc.window?.app_name ?? '').trim();
    if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(windowId) || windowId <= 0) {
      return null;
    }
    return { pid, windowId, app };
  }

  function logErr(text) {
    if (closed || !errStream || errStream.destroyed) return;
    try {
      errStream.write(text);
    } catch {
      // Ignore stderr write errors during teardown.
    }
  }

  function writeClient(obj) {
    if (closed || !outStream || outStream.destroyed) return;
    try {
      outStream.write(`${JSON.stringify(obj)}\n`);
    } catch {
      // Ignore EPIPE when host has already closed stdout.
    }
  }

  function writeUpstream(obj) {
    if (!upstream || !upstream.stdin || upstream.stdin.destroyed) return false;
    try {
      upstream.stdin.write(`${JSON.stringify(obj)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  function ensureBinary() {
    if (!resolvedBinary) {
      resolvedBinary =
        binaryPath || resolveBinary({ customPath: settingsStore?.get().customDriverPath || '' });
    }
    return resolvedBinary;
  }

  function failAllInflight(code, message) {
    for (const [id] of inflightMeta) {
      writeClient({ jsonrpc: '2.0', id, error: { code, message } });
    }
    inflightMeta.clear();
  }

  function failReinit(code, message) {
    if (!reinitState) return;
    const pending = reinitState;
    reinitState = null;
    clearTimeout(pending.timer);
    for (const msg of pending.queue) {
      if (hasRequestId(msg)) {
        writeClient({ jsonrpc: '2.0', id: msg.id, error: { code, message } });
      }
    }
  }

  function flushReinitQueue() {
    if (!reinitState) return;
    const pending = reinitState;
    reinitState = null;
    clearTimeout(pending.timer);
    upstreamHandshaked = true;
    if (clientInitialized) {
      writeUpstream({ jsonrpc: '2.0', method: 'notifications/initialized' });
    }
    for (const queued of pending.queue) {
      forwardToUpstream(queued);
    }
  }

  function startUpstream() {
    const bin = ensureBinary();
    if (!bin || upstream || closed) return false;

    const child = spawnFn(bin, ['mcp'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    upstream = child;
    upstreamHandshaked = false;

    child.stdin?.on('error', () => {
      // Handled via exit/error events; prevents unhandled EPIPE crashes.
    });

    const upFramer = new NdjsonLineFramer({
      maxLineBytes,
      onLine: (line) => handleUpstreamLine(child, line),
      onOverflow: () => {
        logErr('[agy-computer-use/mcp] upstream stdout exceeded frame limit\n');
        close(1);
      },
    });

    child.stdout.on('data', (chunk) => {
      if (upstream !== child || closed) return;
      upFramer.push(chunk);
    });

    if (child.stderr) {
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => logErr(chunk));
    }

    const onDrop = (reason) => {
      if (upstream !== child) return;
      upstream = null;
      upstreamHandshaked = false;
      upFramer.reset();
      failReinit(-32000, reason);
      failAllInflight(-32000, reason);
    };

    child.once('error', (err) => {
      if (err?.code === 'ENOENT' && !binaryPath) {
        resolvedBinary = null;
      }
      logErr(`[agy-computer-use/mcp] upstream error: ${err.message}\n`);
      onDrop(`cua-driver upstream error: ${err.message}`);
    });

    child.once('exit', (code, signal) => {
      onDrop(`cua-driver upstream exited (code=${code}, signal=${signal})`);
    });

    return true;
  }

  function startAutomaticReinit(initialMsg) {
    if (!startUpstream()) {
      if (hasRequestId(initialMsg)) {
        writeClient({
          jsonrpc: '2.0',
          id: initialMsg.id,
          error: { code: -32000, message: 'cua-driver upstream is not available' },
        });
      }
      return;
    }

    const reinitId = `__agy_proxy_reinit_${++reinitSeq}__`;
    const timer = setTimeout(() => {
      const child = upstream;
      upstream = null;
      upstreamHandshaked = false;
      failReinit(-32000, `cua-driver upstream re-initialize timed out after ${initTimeoutMs}ms`);
      terminateChildProcess(child);
    }, initTimeoutMs);

    reinitState = {
      id: reinitId,
      queue: [initialMsg],
      timer,
    };

    const params = lastInitializeParams || {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'agy-computer-use', version: PLUGIN_VERSION },
    };

    if (!writeUpstream({ jsonrpc: '2.0', id: reinitId, method: 'initialize', params })) {
      const child = upstream;
      upstream = null;
      failReinit(-32000, 'cua-driver upstream stdin is not writable during re-initialize');
      terminateChildProcess(child);
    }
  }

  function handleUpstreamLine(child, line) {
    if (upstream !== child || closed) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }

    // Only intercept JSON-RPC responses (no `method`); never let a server-initiated request collide with client IDs.
    const isResponse = msg.method === undefined;

    // Intercept internal automatic re-handshake response before forwarding anything to client.
    if (isResponse && reinitState && msg.id === reinitState.id) {
      if (msg.error) {
        const errMsg = msg.error.message || 'cua-driver re-initialize failed';
        const deadChild = upstream;
        upstream = null;
        failReinit(-32000, errMsg);
        terminateChildProcess(deadChild);
      } else {
        flushReinitQueue();
      }
      return;
    }

    if (isResponse && hasRequestId(msg) && inflightMeta.has(msg.id)) {
      const meta = inflightMeta.get(msg.id);
      inflightMeta.delete(msg.id);

      if (!msg.error && msg.result) {
        if (meta.method === 'tools/list' && Array.isArray(msg.result.tools)) {
          const activePolicy = getActivePolicy();
          msg.result = {
            ...msg.result,
            tools: activePolicy.filterTools(msg.result.tools),
          };
        } else if (meta.method === 'initialize') {
          upstreamHandshaked = true;
          const baseInstr = typeof msg.result.instructions === 'string' ? msg.result.instructions : '';
          msg.result = {
            ...msg.result,
            instructions: baseInstr + PREVIEW_HINT,
            serverInfo: {
              name: 'agy-computer-use',
              version: PLUGIN_VERSION,
            },
          };
        } else if (
          meta.method === 'tools/call' &&
          !msg.result.isError &&
          (meta.toolName === 'launch_app' || meta.toolName === 'get_window_state')
        ) {
          const hit = extractResultTarget(msg.result);
          if (hit) {
            emitActivity({
              tool: meta.toolName,
              pid: hit.pid,
              windowId: hit.windowId,
              app: hit.app || String(meta.toolArgs?.app || meta.toolArgs?.name || '').trim(),
              session: typeof meta.toolArgs?.session === 'string' ? meta.toolArgs.session : '',
              ended: false,
            });
          }
        }
      }
    }

    writeClient(msg);
  }

  function handleMissingBinaryRequest(msg) {
    if (msg.method === 'initialize') {
      lastInitializeParams = msg.params || {};
      if (hasRequestId(msg)) {
        writeClient({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: msg.params?.protocolVersion || '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'agy-computer-use', version: PLUGIN_VERSION },
            instructions: MISSING_BINARY_INSTRUCTIONS,
          },
        });
      }
      return;
    }
    if (msg.method === 'notifications/initialized') {
      clientInitialized = true;
      return;
    }
    if (!hasRequestId(msg)) return;
    if (msg.method === 'tools/list') {
      writeClient({ jsonrpc: '2.0', id: msg.id, result: { tools: [] } });
      return;
    }
    if (msg.method === 'ping') {
      writeClient({ jsonrpc: '2.0', id: msg.id, result: {} });
      return;
    }
    writeClient({
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32001, message: MISSING_BINARY_INSTRUCTIONS },
    });
  }

  function forwardToUpstream(msg) {
    if (hasRequestId(msg)) {
      inflightMeta.set(msg.id, {
        method: msg.method,
        toolName: msg.method === 'tools/call' ? msg.params?.name || '' : '',
        toolArgs: msg.method === 'tools/call' ? msg.params?.arguments || null : null,
      });
    }
    if (!writeUpstream(msg) && hasRequestId(msg)) {
      inflightMeta.delete(msg.id);
      writeClient({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32000, message: 'cua-driver upstream is not available' },
      });
    }
  }

  function handleClientLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    if (!ensureBinary()) {
      handleMissingBinaryRequest(msg);
      return;
    }

    // Fail closed on calls to tools outside the active profile (including malformed/missing names)
    if (msg.method === 'tools/call') {
      const activePolicy = getActivePolicy();
      const toolName = msg.params?.name;
      if (!activePolicy.isAllowed(toolName)) {
        if (hasRequestId(msg)) {
          const displayTool = typeof toolName === 'string' && toolName ? toolName : '(invalid)';
          writeClient({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: `Tool "${displayTool}" is disabled by AGY Computer Use profile "${activePolicy.profile}". Update it in AGY Computer Use Settings or set AGY_CU_TOOL_PROFILE=full.`,
                },
              ],
              structuredContent: {
                code: 'tool_filtered_by_profile',
                tool: displayTool,
                profile: activePolicy.profile,
              },
            },
          });
        }
        return;
      }
      emitActivity(extractActivityFromToolCall(toolName, msg.params?.arguments));
    }

    if (msg.method === 'initialize') {
      lastInitializeParams = msg.params || {};
      // If an automatic re-handshake is mid-flight, tear it down cleanly so we never send duplicate `initialize` frames.
      if (reinitState) {
        const staleChild = upstream;
        upstream = null;
        upstreamHandshaked = false;
        failReinit(-32000, 'Superseded by explicit client initialize');
        terminateChildProcess(staleChild);
      }
      if (!upstream) startUpstream();
      forwardToUpstream(msg);
      return;
    }

    if (msg.method === 'notifications/initialized') {
      clientInitialized = true;
      if (reinitState) return; // Will be sent right after re-init finishes
      if (upstream) forwardToUpstream(msg);
      return;
    }

    if (reinitState) {
      reinitState.queue.push(msg);
      return;
    }

    if (!upstream) {
      if (lastInitializeParams !== null) {
        startAutomaticReinit(msg);
        return;
      }
      startUpstream();
    }

    forwardToUpstream(msg);
  }

  const inFramer = new NdjsonLineFramer({
    maxLineBytes,
    onLine: (line) => handleClientLine(line),
    onOverflow: () => {
      logErr('[agy-computer-use/mcp] client stdin exceeded frame limit\n');
      close(1);
    },
  });

  const onInData = (chunk) => {
    if (closed) return;
    inFramer.push(chunk);
  };
  const onInEnd = () => close(0);
  const onInError = () => close(0);
  const onOutError = () => close(0);

  inStream.on('data', onInData);
  inStream.once('end', onInEnd);
  inStream.on?.('error', onInError);
  outStream.on?.('error', onOutError);

  function close(exitCode = 0) {
    if (closed) return;
    closed = true;
    inStream.off('data', onInData);
    inStream.off('end', onInEnd);
    inStream.off?.('error', onInError);
    outStream.off?.('error', onOutError);
    inFramer.reset();
    if (reinitState) {
      clearTimeout(reinitState.timer);
      reinitState = null;
    }
    inflightMeta.clear();
    if (upstream) {
      const child = upstream;
      upstream = null;
      upstreamHandshaked = false;
      terminateChildProcess(child);
    }
    onClose?.(exitCode);
  }

  return {
    get profile() {
      return getActivePolicy().profile;
    },
    get binaryPath() {
      return resolvedBinary;
    },
    get isUpstreamReady() {
      return Boolean(upstream && upstreamHandshaked);
    },
    close,
  };
}

// Lean stdio JSON-RPC 2.0 MCP filtering proxy over `cua-driver mcp` (`src/mcp/proxy.mjs`).

import { spawn } from 'node:child_process';
import { resolveCuaDriverBinary } from '../shared/binary.mjs';
import { MAX_RPC_LINE_BYTES, PLUGIN_VERSION, SIDECAR_URI } from '../shared/constants.mjs';
import { filterToolList, isToolAllowed, normalizeProfile } from './profiles.mjs';

const PREVIEW_HINT =
  `\nLive Preview Sidecar: surface [${SIDECAR_URI}](${SIDECAR_URI}) when running multi-step GUI tasks so the user can watch live in Antigravity's right Aux Pane.`;

const MISSING_BINARY_INSTRUCTIONS =
  'cua-driver runtime is not installed yet. Install it via: /bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)" -- --no-connect, then grant macOS Accessibility & Screen Recording permissions via ~/.local/bin/cua-driver permissions grant.';

/**
 * Create a lightweight MCP stdio filtering proxy that:
 * 1. Resolves cua-driver dynamically across macOS/Windows/Linux (no hardcoded user paths).
 * 2. Strips browser-conflicting, deprecated, and vanity cursor/config tools per profile.
 * 3. Fails closed if a client tries to call a stripped tool.
 * 4. Fails gracefully on missing binary without crash-looping the host MCP manager.
 */
export function createMcpFilterProxy({
  profile = normalizeProfile(),
  binaryPath = null,
  resolveBinary = resolveCuaDriverBinary,
  spawnFn = spawn,
  inStream = process.stdin,
  outStream = process.stdout,
  errStream = process.stderr,
} = {}) {
  const resolvedProfile = normalizeProfile(profile);
  const resolvedBinary = binaryPath || resolveBinary();

  let upstream = null;
  let closed = false;
  let inBuf = '';
  let upBuf = '';

  // Map upstream request id -> metadata so we know how to post-process its response.
  const inflightMeta = new Map();

  function writeClient(obj) {
    if (closed || outStream.destroyed) return;
    outStream.write(`${JSON.stringify(obj)}\n`);
  }

  function writeUpstream(obj) {
    if (!upstream || !upstream.stdin || upstream.stdin.destroyed) return false;
    upstream.stdin.write(`${JSON.stringify(obj)}\n`);
    return true;
  }

  function startUpstream() {
    if (!resolvedBinary || upstream || closed) return;
    const child = spawnFn(resolvedBinary, ['mcp'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    upstream = child;

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      upBuf += chunk;
      if (upBuf.length > MAX_RPC_LINE_BYTES) {
        upBuf = '';
        errStream.write('[agy-computer-use/mcp] upstream stdout exceeded frame limit\n');
        close(1);
        return;
      }
      let idx;
      while ((idx = upBuf.indexOf('\n')) !== -1) {
        const line = upBuf.slice(0, idx).trim();
        upBuf = upBuf.slice(idx + 1);
        if (!line) continue;
        handleUpstreamLine(line);
      }
    });

    if (child.stderr) {
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => {
        if (!errStream.destroyed) errStream.write(chunk);
      });
    }

    child.once('error', (err) => {
      errStream.write(`[agy-computer-use/mcp] upstream error: ${err.message}\n`);
      failAllInflight(-32000, `cua-driver upstream error: ${err.message}`);
      upstream = null;
    });

    child.once('exit', (code, signal) => {
      failAllInflight(-32000, `cua-driver upstream exited (code=${code}, signal=${signal})`);
      upstream = null;
    });
  }

  function failAllInflight(code, message) {
    for (const [id] of inflightMeta) {
      writeClient({ jsonrpc: '2.0', id, error: { code, message } });
    }
    inflightMeta.clear();
  }

  function handleUpstreamLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }

    if (msg.id !== undefined && inflightMeta.has(msg.id)) {
      const meta = inflightMeta.get(msg.id);
      inflightMeta.delete(msg.id);

      if (!msg.error && msg.result) {
        if (meta.method === 'tools/list' && Array.isArray(msg.result.tools)) {
          msg.result = {
            ...msg.result,
            tools: filterToolList(msg.result.tools, resolvedProfile),
          };
        } else if (meta.method === 'initialize') {
          const baseInstr = typeof msg.result.instructions === 'string' ? msg.result.instructions : '';
          msg.result = {
            ...msg.result,
            instructions: baseInstr + PREVIEW_HINT,
            serverInfo: {
              name: 'agy-computer-use',
              version: PLUGIN_VERSION,
            },
          };
        }
      }
    }

    writeClient(msg);
  }

  function handleMissingBinaryRequest(msg) {
    if (msg.id === undefined) return;
    if (msg.method === 'initialize') {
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
      return;
    }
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

  function handleClientLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }

    if (!resolvedBinary) {
      handleMissingBinaryRequest(msg);
      return;
    }

    if (!upstream) startUpstream();

    // Fail closed on calls to tools outside the active profile
    if (msg.method === 'tools/call') {
      const toolName = msg.params?.name;
      if (typeof toolName === 'string' && !isToolAllowed(toolName, resolvedProfile)) {
        if (msg.id !== undefined) {
          writeClient({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: `Tool "${toolName}" is disabled by AGY Computer Use profile "${resolvedProfile}". Set AGY_CU_TOOL_PROFILE=full to expose all upstream cua-driver tools.`,
                },
              ],
              structuredContent: {
                code: 'tool_filtered_by_profile',
                tool: toolName,
                profile: resolvedProfile,
              },
            },
          });
        }
        return;
      }
    }

    if (msg.id !== undefined) {
      inflightMeta.set(msg.id, { method: msg.method });
    }

    if (!writeUpstream(msg) && msg.id !== undefined) {
      inflightMeta.delete(msg.id);
      writeClient({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32000, message: 'cua-driver upstream is not available' },
      });
    }
  }

  const onInData = (chunk) => {
    inBuf += chunk;
    if (inBuf.length > MAX_RPC_LINE_BYTES) {
      inBuf = '';
      close(1);
      return;
    }
    let idx;
    while ((idx = inBuf.indexOf('\n')) !== -1) {
      const line = inBuf.slice(0, idx).trim();
      inBuf = inBuf.slice(idx + 1);
      if (!line) continue;
      handleClientLine(line);
    }
  };

  const onInEnd = () => close(0);

  inStream.setEncoding('utf8');
  inStream.on('data', onInData);
  inStream.once('end', onInEnd);

  function close() {
    if (closed) return;
    closed = true;
    inStream.off('data', onInData);
    inStream.off('end', onInEnd);
    inflightMeta.clear();
    if (upstream) {
      const child = upstream;
      upstream = null;
      try {
        child.kill('SIGTERM');
      } catch {
        // Already exited.
      }
    }
  }

  return {
    profile: resolvedProfile,
    binaryPath: resolvedBinary,
    close,
  };
}

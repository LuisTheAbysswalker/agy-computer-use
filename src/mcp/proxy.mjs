// Lean stdio JSON-RPC 2.0 MCP filtering proxy directly over open-source `cua-driver` (`trycua/cua`) (`src/mcp/proxy.mjs`).

import { spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { basename, dirname } from 'node:path';
import { resolveCuaDriverBinary } from '../shared/binary.mjs';
import {
  MAX_RPC_LINE_BYTES,
  PLUGIN_VERSION,
  RPC_INIT_TIMEOUT_MS,
  SIDECAR_URI,
} from '../shared/constants.mjs';
import { NdjsonLineFramer } from '../shared/ndjson.mjs';
import { terminateChildProcess } from '../shared/process.mjs';
import {
  CURSOR_ACTION_TOOLS,
  GUI_ACTIVITY_TOOLS,
  extractActivityFromToolCall,
  extractCursorHintFromToolArgs,
  parseElementsFromTreeMarkdown,
} from '../pip/runtime-bridge.mjs';
import { createToolPolicy } from './profiles.mjs';

const PREVIEW_HINT =
  `\nLive Preview & Fast Execution: an always-on-top floating PiP window opens automatically when auto-PiP is enabled (or falls back to [${SIDECAR_URI}](${SIDECAR_URI})). Always pass \`conversation_id\` (from <user_information>) and a short unique \`session\` label on Computer Use calls for strict multi-chat PiP isolation. For fastest execution: pass \`include_screenshot: false\` on \`get_window_state\`, batch multi-step clicks in one \`run_steps\` call with \`delay_ms: 0\` and \`post_action_wait: "none"\` on intermediate steps (keeping default wait only on the final step or \`observe: { include_screenshot: false }\`), and disambiguate button targets with \`role: "AXButton"\` when clicking by \`name\`.`;

const CONVERSATION_ID_PROP_SCHEMA = Object.freeze({
  type: 'string',
  description:
    'Antigravity Conversation ID from <user_information> (scopes floating PiP strictly to this conversation so switching chats never cross-talks; stripped before forwarding to cua-driver).',
});

function augmentToolSchemasWithConversationId(tools) {
  return tools.map((tool) => {
    if (!tool || (!GUI_ACTIVITY_TOOLS.has(tool.name) && tool.name !== 'end_session')) {
      return tool;
    }
    const schema = tool.inputSchema;
    if (!schema || typeof schema !== 'object' || !schema.properties || typeof schema.properties !== 'object') {
      return tool;
    }
    if ('conversation_id' in schema.properties) return tool;
    return {
      ...tool,
      inputSchema: {
        ...schema,
        properties: {
          ...schema.properties,
          conversation_id: CONVERSATION_ID_PROP_SCHEMA,
        },
      },
    };
  });
}

function stripProxyOnlyArgs(msg) {
  const args = msg?.params?.arguments;
  if (!args || typeof args !== 'object') return msg;
  if (!('conversation_id' in args) && !('_conversation_id' in args)) return msg;
  const cleanedArgs = { ...args };
  delete cleanedArgs.conversation_id;
  delete cleanedArgs._conversation_id;
  return {
    ...msg,
    params: {
      ...msg.params,
      arguments: cleanedArgs,
    },
  };
}

const MISSING_BINARY_INSTRUCTIONS =
  process.platform === 'win32'
    ? 'Open-source cua-driver (https://github.com/trycua/cua) runtime is not installed yet. Install it in PowerShell via: irm https://cua.ai/driver/install.ps1 | iex'
    : 'Open-source cua-driver (https://github.com/trycua/cua) runtime is not installed yet. Install it via: /bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)" -- --no-connect, then on macOS grant Accessibility & Screen Recording permissions via ~/.local/bin/cua-driver permissions grant.';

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
  settingsPollIntervalMs = 1_000,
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

  function getPolicySignature() {
    const p = getActivePolicy();
    const extra = [...p.extraTools].sort().join(',');
    const disabled = [...p.disableTools].sort().join(',');
    return `${p.profile}|+${extra}|-${disabled}`;
  }

  function getCustomDriverPath() {
    return String(settingsStore?.get?.()?.customDriverPath || '').trim();
  }

  let lastPolicySig = getPolicySignature();
  let lastCustomDriverPath = getCustomDriverPath();
  let settingsWatcher = null;
  let settingsPollTimer = null;

  let upstream = null;
  let closed = false;
  let lastInitializeParams = null;
  let clientInitialized = false;
  let upstreamHandshaked = false;
  let reinitSeq = 0;
  let reinitState = null;
  let cursorProbeSeq = 0;
  // Internal fire-and-forget cursor probes sent on the same mcp_stdio connection (never forwarded to MCP client).
  const internalCursorProbes = new Map();

  function clearInternalCursorProbes() {
    for (const probe of internalCursorProbes.values()) {
      clearTimeout(probe.timer);
    }
    internalCursorProbes.clear();
  }

  function extractCursorPositionFromResult(result) {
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
            // Non-JSON text.
          }
        }
      }
    }
    const pos = sc?.position;
    if (!pos || typeof pos !== 'object') return null;
    if (pos.x === null || pos.x === undefined || pos.x === '' || pos.y === null || pos.y === undefined || pos.y === '') {
      return null;
    }
    const x = Number(pos.x);
    const y = Number(pos.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return {
      x,
      y,
      resolvedAction: String(sc?.visual_state?.resolved_action || ''),
    };
  }

  function probeAgentCursorState({ toolName, toolArgs, pid, windowId, app, session, conversationId }) {
    if (closed || !upstream || typeof onToolActivity !== 'function') return;
    if (!CURSOR_ACTION_TOOLS.has(toolName)) return;
    if (settingsStore && settingsStore.get().pipVirtualCursor === false) return;
    if (internalCursorProbes.size >= 8) return;

    const probeId = `__agy_proxy_cursor_${++cursorProbeSeq}__`;
    const fallbackHint = extractCursorHintFromToolArgs(toolName, toolArgs);
    const pointerAction =
      toolName === 'browser_pointer' && typeof toolArgs?.action === 'string' && toolArgs.action.trim()
        ? toolArgs.action.trim()
        : toolName;
    const button =
      fallbackHint?.button ||
      (toolName === 'right_click' || pointerAction === 'right_click'
        ? 'right'
        : typeof toolArgs?.button === 'string'
          ? toolArgs.button
          : 'left');
    const timer = setTimeout(() => {
      internalCursorProbes.delete(probeId);
    }, 2_500);
    timer.unref?.();

    internalCursorProbes.set(probeId, {
      timer,
      toolName,
      pointerAction,
      pid,
      windowId,
      app,
      session,
      conversationId,
      button,
      fallbackHint,
    });

    const ok = writeUpstream({
      jsonrpc: '2.0',
      id: probeId,
      method: 'tools/call',
      params: {
        name: 'get_agent_cursor_state',
        arguments: session ? { session } : {},
      },
    });
    if (!ok) {
      clearTimeout(timer);
      internalCursorProbes.delete(probeId);
    }
  }

  // Map upstream request id -> metadata so we know how to post-process its response.
  const inflightMeta = new Map();
  // Associate parsed request activity with JSON-RPC message objects without mutating wire payloads.
  const reqActivityMap = new WeakMap();
  // Bounded caches mapping `snapshot_id`, element role/name maps, `session`, and browser `target_id` -> target window identity.
  const MAX_TRACKED_TARGETS = 64;
  const snapshotTargets = new Map();
  const snapshotElements = new Map();
  const sessionTargets = new Map();
  const browserTargetMap = new Map();

  function rememberBounded(map, key, value) {
    if (!key || !value) return;
    if (map.has(key)) map.delete(key);
    map.set(key, value);
    while (map.size > MAX_TRACKED_TARGETS) {
      const oldest = map.keys().next().value;
      map.delete(oldest);
    }
  }

  function emitActivity(payload) {
    if (!payload || typeof onToolActivity !== 'function') return;
    try {
      onToolActivity(payload);
    } catch {
      // Never disrupt MCP JSON-RPC flow on PiP notification failures.
    }
  }

  function extractResultTarget(result, toolName = '') {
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
    const rawPid = Number(
      sc.pid ??
        sc.window?.pid ??
        sc.browser?.pid ??
        sc.target?.pid ??
        sc.binding?.pid ??
        sc.windows?.[0]?.pid ??
        sc.observe?.pid,
    );
    const rawWid = Number(
      sc.window_id ??
        sc.windowId ??
        sc.window?.window_id ??
        sc.window?.windowId ??
        sc.browser?.window_id ??
        sc.browser?.windowId ??
        sc.target?.window_id ??
        sc.target?.windowId ??
        sc.binding?.window_id ??
        sc.binding?.windowId ??
        sc.windows?.[0]?.window_id ??
        sc.windows?.[0]?.windowId ??
        sc.observe?.window_id ??
        sc.observe?.windowId,
    );
    const pid = Number.isInteger(rawPid) && rawPid > 0 ? rawPid : null;
    const windowId = Number.isInteger(rawWid) && rawWid > 0 ? rawWid : null;
    const app = String(
      sc.windows?.[0]?.app_name ||
        sc.window?.app_name ||
        sc.browser?.app_name ||
        sc.browser?.app ||
        sc.target?.app_name ||
        sc.target?.app ||
        sc.app_name ||
        sc.app ||
        sc.bundle_id ||
        (toolName === 'launch_app' ? sc.name : '') ||
        '',
    ).trim();
    const targetId = String(
      sc.target_id ??
        sc.targetId ??
        sc.target?.target_id ??
        sc.target?.targetId ??
        sc.browser?.target_id ??
        sc.browser?.targetId ??
        sc.binding?.target_id ??
        sc.binding?.targetId ??
        '',
    ).trim();
    const snapshotId = String(
      sc.snapshot_id ??
        sc.snapshotId ??
        sc.observe?.snapshot_id ??
        sc.observe?.snapshotId ??
        sc.observation?.snapshot_id ??
        sc.observation?.snapshotId ??
        '',
    ).trim();
    const treeMd =
      (typeof sc.tree_markdown === 'string' && sc.tree_markdown) ||
      (typeof sc.observation?.tree_markdown === 'string' && sc.observation.tree_markdown) ||
      (typeof sc.observe?.tree_markdown === 'string' && sc.observe.tree_markdown) ||
      (Array.isArray(result?.content)
        ? result.content.find((c) => c?.type === 'text' && typeof c.text === 'string' && c.text.includes('element_token for row'))?.text || ''
        : '');
    const elementsMap = snapshotId && treeMd ? parseElementsFromTreeMarkdown(treeMd) : null;
    if (!pid && !windowId && !snapshotId && !targetId) {
      return null;
    }
    return { pid, windowId, app, targetId, snapshotId, elementsMap };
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

  function extractErrorCode(msg) {
    if (msg?.error) {
      const code = msg.error.code;
      if (typeof code === 'string' && code.trim()) return code.trim();
      return 'RPC_ERROR';
    }
    if (msg?.result?.isError) {
      const scCode = msg.result?.structuredContent?.code;
      if (typeof scCode === 'string' && scCode.trim()) return scCode.trim();
      return 'TOOL_ERROR';
    }
    return null;
  }

  function failAllInflight(code, message) {
    const now = Date.now();
    for (const [id, meta] of inflightMeta) {
      if (meta?.reqActivity && !meta.reqActivity.ended) {
        emitActivity({
          ...meta.reqActivity,
          phase: 'finish',
          ended: false,
          isError: true,
          errorCode: 'RPC_ERROR',
          durationMs: meta.startedAt ? Math.max(0, now - meta.startedAt) : null,
        });
      }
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
      const reqActivity = reqActivityMap.get(msg);
      if (reqActivity && !reqActivity.ended) {
        emitActivity({
          ...reqActivity,
          phase: 'finish',
          ended: false,
          isError: true,
          errorCode: 'RPC_ERROR',
        });
      }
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
      clearInternalCursorProbes();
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

  function restartUpstreamForPathChange() {
    clearInternalCursorProbes();
    failReinit(-32000, 'cua-driver binary path changed');
    failAllInflight(-32000, 'cua-driver binary path changed');
    if (upstream) {
      const oldChild = upstream;
      upstream = null;
      upstreamHandshaked = false;
      terminateChildProcess(oldChild);
    }
    if (lastInitializeParams !== null && resolvedBinary) {
      startAutomaticReinit(null);
    }
  }

  function syncSettingsChanges() {
    if (closed || !settingsStore) return;
    let nextPolicySig;
    let nextCustomPath;
    try {
      nextPolicySig = getPolicySignature();
      nextCustomPath = getCustomDriverPath();
    } catch {
      return;
    }

    if (!binaryPath && nextCustomPath !== lastCustomDriverPath) {
      lastCustomDriverPath = nextCustomPath;
      resolvedBinary = resolveBinary({ customPath: nextCustomPath });
      restartUpstreamForPathChange();
    }

    if (nextPolicySig !== lastPolicySig) {
      lastPolicySig = nextPolicySig;
      if (lastInitializeParams !== null) {
        writeClient({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
      }
    }
  }

  function startAutomaticReinit(initialMsg = null) {
    if (!startUpstream()) {
      if (initialMsg) {
        const reqActivity = reqActivityMap.get(initialMsg);
        if (reqActivity && !reqActivity.ended) {
          emitActivity({
            ...reqActivity,
            phase: 'finish',
            ended: false,
            isError: true,
            errorCode: 'RPC_ERROR',
          });
        }
        if (hasRequestId(initialMsg)) {
          writeClient({
            jsonrpc: '2.0',
            id: initialMsg.id,
            error: { code: -32000, message: 'cua-driver upstream is not available' },
          });
        }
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
      queue: initialMsg ? [initialMsg] : [],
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

    // Intercept internal cursor state probes before forwarding anything to client.
    if (isResponse && hasRequestId(msg) && internalCursorProbes.has(msg.id)) {
      const probe = internalCursorProbes.get(msg.id);
      internalCursorProbes.delete(msg.id);
      clearTimeout(probe.timer);
      if (!msg.error && msg.result && !msg.result.isError) {
        const pos = extractCursorPositionFromResult(msg.result);
        if (pos) {
          emitActivity({
            tool: probe.toolName,
            pid: probe.pid,
            windowId: probe.windowId,
            app: probe.app,
            session: probe.session,
            conversationId: probe.conversationId,
            phase: 'cursor',
            ended: false,
            cursor: {
              coordSpace: 'screen',
              x: pos.x,
              y: pos.y,
              fromX:
                probe.fallbackHint?.fromX !== null && probe.fallbackHint?.fromX !== undefined
                  ? probe.fallbackHint.fromX
                  : null,
              fromY:
                probe.fallbackHint?.fromY !== null && probe.fallbackHint?.fromY !== undefined
                  ? probe.fallbackHint.fromY
                  : null,
              fromCoordSpace:
                probe.fallbackHint?.fromX !== null && probe.fallbackHint?.fromX !== undefined
                  ? probe.fallbackHint.coordSpace
                  : '',
              action: probe.fallbackHint?.action || probe.pointerAction || probe.toolName,
              button: probe.button,
            },
          });
        }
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
            tools: augmentToolSchemasWithConversationId(activePolicy.filterTools(msg.result.tools)),
          };
        } else if (meta.method === 'initialize') {
          upstreamHandshaked = true;
          const baseInstr = typeof msg.result.instructions === 'string' ? msg.result.instructions : '';
          const existingCaps =
            msg.result.capabilities && typeof msg.result.capabilities === 'object'
              ? msg.result.capabilities
              : {};
          const existingToolsCap =
            existingCaps.tools && typeof existingCaps.tools === 'object'
              ? existingCaps.tools
              : {};
          msg.result = {
            ...msg.result,
            capabilities: {
              ...existingCaps,
              tools: {
                ...existingToolsCap,
                listChanged: true,
              },
            },
            instructions: baseInstr + PREVIEW_HINT,
            serverInfo: {
              name: 'agy-computer-use',
              version: PLUGIN_VERSION,
            },
          };
        } else if (
          meta.method === 'tools/call' &&
          GUI_ACTIVITY_TOOLS.has(meta.toolName)
        ) {
          const session = typeof meta.toolArgs?.session === 'string' ? meta.toolArgs.session : '';
          let convId = meta.reqActivity?.conversationId || '';
          const hit = !msg.result.isError ? extractResultTarget(msg.result, meta.toolName) : null;
          const effectiveTargetId =
            hit?.targetId || String(meta.toolArgs?.target_id ?? meta.toolArgs?.targetId ?? '').trim();
          const prevBrowserTarget = effectiveTargetId ? browserTargetMap.get(effectiveTargetId) || null : null;
          const mergedPid = hit?.pid || meta.reqActivity?.pid || prevBrowserTarget?.pid || null;
          const mergedWid = hit?.windowId || meta.reqActivity?.windowId || prevBrowserTarget?.windowId || null;
          const mergedApp =
            hit?.app ||
            meta.reqActivity?.app ||
            prevBrowserTarget?.app ||
            String(
              meta.toolArgs?.app ||
                meta.toolArgs?.app_name ||
                meta.toolArgs?.bundle_id ||
                (meta.toolName === 'launch_app' ? meta.toolArgs?.name : '') ||
                '',
            ).trim();
          if (!convId && prevBrowserTarget?.conversationId) {
            convId = prevBrowserTarget.conversationId;
          }
          if (effectiveTargetId && (mergedPid || mergedWid || mergedApp || convId)) {
            rememberBounded(browserTargetMap, effectiveTargetId, {
              pid: mergedPid || prevBrowserTarget?.pid || null,
              windowId: mergedWid || prevBrowserTarget?.windowId || null,
              app: mergedApp || prevBrowserTarget?.app || '',
              conversationId: convId || prevBrowserTarget?.conversationId || '',
              session: session || prevBrowserTarget?.session || '',
            });
          }
          if (hit?.snapshotId && (mergedPid || mergedWid)) {
            rememberBounded(snapshotTargets, hit.snapshotId, {
              pid: mergedPid,
              windowId: mergedWid,
              app: mergedApp,
              conversationId: convId,
            });
          }
          if (hit?.snapshotId && hit?.elementsMap) {
            rememberBounded(snapshotElements, hit.snapshotId, hit.elementsMap);
          }
          if (session && (mergedPid || mergedWid || convId)) {
            const prevSess = sessionTargets.get(session) || {};
            rememberBounded(sessionTargets, session, {
              pid: mergedPid || prevSess.pid || null,
              windowId: mergedWid || prevSess.windowId || null,
              app: mergedApp || prevSess.app || '',
              conversationId: convId || prevSess.conversationId || '',
            });
          }
          // Always pair every `start` with a `finish` so in-flight PiP keep-alive never leaks.
          const isError = Boolean(msg.result.isError);
          const errorCode = isError ? extractErrorCode(msg) : null;
          const durationMs = meta.startedAt ? Math.max(0, Date.now() - meta.startedAt) : null;
          emitActivity({
            tool: meta.toolName,
            pid: mergedPid,
            windowId: mergedWid,
            app: mergedApp,
            session,
            conversationId: convId,
            phase: 'finish',
            ended: false,
            isError,
            errorCode,
            durationMs,
            foreground: Boolean(meta.reqActivity?.foreground),
            stepSpec: meta.reqActivity?.stepSpec || null,
          });
          if (!isError && CURSOR_ACTION_TOOLS.has(meta.toolName)) {
            writeClient(msg);
            probeAgentCursorState({
              toolName: meta.toolName,
              toolArgs: meta.toolArgs,
              pid: mergedPid,
              windowId: mergedWid,
              app: mergedApp,
              session,
              conversationId: convId,
            });
            return;
          }
        }
      } else if (msg.error && meta.method === 'tools/call' && meta.reqActivity && !meta.reqActivity.ended) {
        emitActivity({
          ...meta.reqActivity,
          phase: 'finish',
          ended: false,
          isError: true,
          errorCode: extractErrorCode(msg),
          durationMs: meta.startedAt ? Math.max(0, Date.now() - meta.startedAt) : null,
        });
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
            capabilities: { tools: { listChanged: true } },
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
    const reqActivity = reqActivityMap.get(msg) || null;
    const startedAt = Date.now();
    if (hasRequestId(msg)) {
      inflightMeta.set(msg.id, {
        method: msg.method,
        toolName: msg.method === 'tools/call' ? msg.params?.name || '' : '',
        toolArgs: msg.method === 'tools/call' ? msg.params?.arguments || null : null,
        reqActivity,
        startedAt,
      });
    }
    if (!writeUpstream(msg) && hasRequestId(msg)) {
      inflightMeta.delete(msg.id);
      if (reqActivity && !reqActivity.ended) {
        emitActivity({
          ...reqActivity,
          phase: 'finish',
          ended: false,
          isError: true,
          errorCode: 'RPC_ERROR',
          durationMs: Math.max(0, Date.now() - startedAt),
        });
      }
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

    syncSettingsChanges();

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
      const metaConvId = String(
        msg.params?._meta?.conversationId || msg.params?._meta?.conversation_id || '',
      ).trim();
      const reqTargetId = String(
        msg.params?.arguments?.target_id ?? msg.params?.arguments?.targetId ?? '',
      ).trim();
      const activity = extractActivityFromToolCall(toolName, msg.params?.arguments, {
        resolveSnapshot: (sid) => snapshotTargets.get(sid),
        resolveElement: (sid, rowIdx) => snapshotElements.get(sid)?.get(rowIdx) || null,
        resolveBrowserTarget: (tid) => browserTargetMap.get(tid),
        conversationId: metaConvId,
      });
      if (activity) {
        if (activity.ended) {
          if (activity.session) {
            const prevSess = sessionTargets.get(activity.session);
            if (!activity.conversationId && prevSess?.conversationId) {
              activity.conversationId = prevSess.conversationId;
            }
            sessionTargets.delete(activity.session);
            for (const [tid, entry] of [...browserTargetMap.entries()]) {
              if (entry?.session === activity.session) {
                browserTargetMap.delete(tid);
              }
            }
          }
        } else {
          if (activity.session && sessionTargets.has(activity.session)) {
            const cached = sessionTargets.get(activity.session);
            if (!activity.conversationId && cached.conversationId) {
              activity.conversationId = cached.conversationId;
            }
            if (!activity.pid && !activity.windowId) {
              const launchingDifferentApp =
                activity.tool === 'launch_app' &&
                activity.app &&
                cached.app &&
                !cached.app.toLowerCase().includes(activity.app.toLowerCase());
              if (!launchingDifferentApp) {
                activity.pid = cached.pid || null;
                activity.windowId = cached.windowId || null;
                if (!activity.app && cached.app) activity.app = cached.app;
              }
            }
          }
          if (reqTargetId && (activity.pid || activity.windowId || activity.app || activity.conversationId)) {
            const prevTarget = browserTargetMap.get(reqTargetId) || {};
            rememberBounded(browserTargetMap, reqTargetId, {
              pid: activity.pid || prevTarget.pid || null,
              windowId: activity.windowId || prevTarget.windowId || null,
              app: activity.app || prevTarget.app || '',
              conversationId: activity.conversationId || prevTarget.conversationId || '',
              session: activity.session || prevTarget.session || '',
            });
          }
          if (activity.session && (activity.pid || activity.windowId || activity.conversationId)) {
            const prevSess = sessionTargets.get(activity.session) || {};
            rememberBounded(sessionTargets, activity.session, {
              pid: activity.pid || prevSess.pid || null,
              windowId: activity.windowId || prevSess.windowId || null,
              app: activity.app || prevSess.app || '',
              conversationId: activity.conversationId || prevSess.conversationId || '',
            });
          }
        }
        emitActivity(activity);
      }
      msg = stripProxyOnlyArgs(msg);
      if (activity) reqActivityMap.set(msg, activity);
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

  if (settingsStore) {
    const settingsFile = typeof settingsStore.filePath === 'string' ? settingsStore.filePath.trim() : '';
    if (settingsFile) {
      const targetName = basename(settingsFile);
      try {
        settingsWatcher = watch(dirname(settingsFile), { persistent: false }, (_eventType, filename) => {
          if (closed) return;
          if (!filename || String(filename) === targetName) {
            syncSettingsChanges();
          }
        });
        settingsWatcher.on?.('error', () => {
          // Non-fatal: periodic poll timer remains active.
        });
      } catch {
        settingsWatcher = null;
      }
    }
    const pollMs = Number(settingsPollIntervalMs);
    if (Number.isFinite(pollMs) && pollMs > 0) {
      settingsPollTimer = setInterval(syncSettingsChanges, Math.max(25, pollMs));
      settingsPollTimer.unref?.();
    }
  }

  function close(exitCode = 0) {
    if (closed) return;
    closed = true;
    if (settingsWatcher) {
      try {
        settingsWatcher.close();
      } catch {
        // Ignore watcher teardown errors.
      }
      settingsWatcher = null;
    }
    if (settingsPollTimer) {
      clearInterval(settingsPollTimer);
      settingsPollTimer = null;
    }
    inStream.off('data', onInData);
    inStream.off('end', onInEnd);
    inStream.off?.('error', onInError);
    outStream.off?.('error', onOutError);
    inFramer.reset();
    if (reinitState) {
      clearTimeout(reinitState.timer);
      reinitState = null;
    }
    clearInternalCursorProbes();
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
    syncSettings: syncSettingsChanges,
    close,
  };
}

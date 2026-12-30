// Upstream `cua-driver` stdio MCP process lifecycle, NDJSON framing, re-handshake & cursor probes (`src/mcp/upstream-client.mjs`).

import { resolveCuaMcpArgs } from '../shared/binary.mjs';
import { PLUGIN_VERSION } from '../shared/constants.mjs';
import { NdjsonLineFramer } from '../shared/ndjson.mjs';
import { terminateChildProcess } from '../shared/process.mjs';
import { CURSOR_ACTION_TOOLS, extractCursorHintFromToolArgs } from '../pip/runtime-bridge.mjs';
import {
  MISSING_BINARY_INSTRUCTIONS,
  PACKED_PREVIEW_HINT,
  PREVIEW_HINT,
  augmentToolSchemasWithConversationId,
  extractCursorPositionFromResult,
  extractErrorCode,
  hasRequestId,
} from './protocol-utils.mjs';
import {
  ANNOTATE_SCREEN_TOOL,
  RUN_MACRO_TOOL,
  WAIT_FOR_USER_STEP_TOOL,
} from './synthetic-tools.mjs';

export function normalizeMcpForegroundPolicy(raw) {
  const val = String(raw || 'background').trim().toLowerCase();
  if (val === 'allow-foreground' || val === 'foreground') return val;
  return 'background';
}

export function shouldProbeCursorForTool(toolName, toolArgs = null) {
  if (typeof toolName !== 'string' || !toolName) return false;
  if (CURSOR_ACTION_TOOLS.has(toolName)) return true;
  if (toolName === 'press_key' && toolArgs && typeof toolArgs === 'object') {
    const hasModifiers =
      (Array.isArray(toolArgs.modifiers) && toolArgs.modifiers.some((m) => typeof m === 'string' && m.trim())) ||
      (typeof toolArgs.modifiers === 'string' && toolArgs.modifiers.trim().length > 0) ||
      (Array.isArray(toolArgs.modifier) && toolArgs.modifier.some((m) => typeof m === 'string' && m.trim())) ||
      (typeof toolArgs.modifier === 'string' && toolArgs.modifier.trim().length > 0) ||
      (typeof toolArgs.key === 'string' && toolArgs.key.includes('+') && toolArgs.key.trim().length > 1);
    const hasTargetPoint =
      (toolArgs.x !== undefined && toolArgs.x !== null && toolArgs.x !== '' &&
        toolArgs.y !== undefined && toolArgs.y !== null && toolArgs.y !== '') ||
      (typeof toolArgs.element_token === 'string' && toolArgs.element_token.trim().length > 0);
    return hasModifiers || hasTargetPoint;
  }
  return false;
}

/**
 * Create an upstream `cua-driver mcp` client controller (`cua-driver >= 0.88.0`) encapsulating
 * child process spawning, stdout NDJSON framing, automatic crash re-handshake, in-flight request
 * failure accounting, missing-binary fallback responses, client/upstream JSON-RPC writes, and
 * internal agent cursor state probes.
 */
export function createUpstreamClient({
  binaryPath = null,
  resolveBinary,
  settingsStore = null,
  spawnFn,
  initTimeoutMs,
  maxLineBytes,
  outStream,
  hasToolActivityHandler = false,
  isClosed = () => false,
  onCloseRequest = () => {},
  logErr = () => {},
  emitActivity = () => {},
  getActivePolicy,
  getDesiredUpstreamMode,
  getUpstreamLaunchOptions = null,
  reqActivityMap,
  reqResumeNoteMap,
  onUpstreamReset = () => {},
  onToolCallResult = null,
} = {}) {
  let resolvedBinary =
    binaryPath || resolveBinary({ customPath: settingsStore?.get().customDriverPath || '' });
  let activeUpstreamMode = getDesiredUpstreamMode();

  function readLaunchOptions() {
    if (typeof getUpstreamLaunchOptions === 'function') {
      const opts = getUpstreamLaunchOptions();
      return {
        foregroundPolicy: normalizeMcpForegroundPolicy(opts?.foregroundPolicy ?? opts?.mcpForegroundPolicy),
        textOnly: Boolean(opts?.textOnly ?? opts?.mcpTextOnly),
      };
    }
    const saved = settingsStore?.get?.() || null;
    return {
      foregroundPolicy: normalizeMcpForegroundPolicy(saved?.mcpForegroundPolicy),
      textOnly: Boolean(saved?.mcpTextOnly),
    };
  }

  let upstream = null;
  let lastInitializeParams = null;
  let clientInitialized = false;
  let upstreamHandshaked = false;
  let reinitSeq = 0;
  let reinitState = null;
  let cursorProbeSeq = 0;
  // Internal fire-and-forget cursor probes sent on the same mcp_stdio connection (never forwarded to MCP client).
  const internalCursorProbes = new Map();
  // Map upstream request id -> metadata so we know how to post-process its response.
  const inflightMeta = new Map();

  function writeClient(obj) {
    if (isClosed() || !outStream || outStream.destroyed) return;
    try {
      outStream.write(`${JSON.stringify(obj)}\n`);
    } catch {
      // Ignore EPIPE when host has already closed stdout.
    }
  }

  function writeClientRaw(rawLine) {
    if (isClosed() || !outStream || outStream.destroyed) return;
    try {
      outStream.write(`${rawLine}\n`);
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

  function setResolvedBinary(nextBinary) {
    resolvedBinary = nextBinary;
  }

  function clearInternalCursorProbes() {
    for (const probe of internalCursorProbes.values()) {
      clearTimeout(probe.timer);
    }
    internalCursorProbes.clear();
  }

  function probeAgentCursorState({ toolName, toolArgs, pid, windowId, app, session, conversationId }) {
    if (isClosed() || !upstream || !hasToolActivityHandler) return;
    if (!shouldProbeCursorForTool(toolName, toolArgs)) return;
    if (settingsStore && settingsStore.get().pipVirtualCursor === false) return;
    if (internalCursorProbes.size >= 8) return;

    const probeId = `__agy_proxy_cursor_${++cursorProbeSeq}__`;
    const fallbackHint = extractCursorHintFromToolArgs(toolName, toolArgs);
    const rawButton = typeof toolArgs?.button === 'string' ? toolArgs.button.trim().toLowerCase() : '';
    const button =
      fallbackHint?.button ||
      (toolName === 'right_click' || rawButton === 'right'
        ? 'right'
        : rawButton === 'middle'
          ? 'middle'
          : 'left');
    let pointerAction = fallbackHint?.action || toolName;
    if (!fallbackHint?.action) {
      if (toolName === 'click') {
        const count = Number(toolArgs?.count);
        const hold = typeof toolArgs?.hold === 'string' ? toolArgs.hold.trim().toLowerCase() : '';
        if (button === 'right') pointerAction = 'right_click';
        else if (button === 'middle') pointerAction = 'middle_click';
        else if (Number.isInteger(count) && count >= 2) pointerAction = 'double_click';
        else if (hold === 'down') pointerAction = 'mouse_down';
        else if (hold === 'up') pointerAction = 'mouse_up';
        else pointerAction = 'click';
      } else if (toolName === 'hover') {
        pointerAction = 'move_cursor';
      } else if (
        toolName === 'browser_pointer' &&
        typeof toolArgs?.action === 'string' &&
        toolArgs.action.trim()
      ) {
        pointerAction = toolArgs.action.trim();
      }
    }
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

  function emitRpcErrorFinish(reqActivity, { startedAt = null, errorCode = 'RPC_ERROR', includeDuration = false } = {}) {
    if (!reqActivity || reqActivity.ended) return;
    const payload = {
      ...reqActivity,
      phase: 'finish',
      ended: false,
      isError: true,
      errorCode,
    };
    if (includeDuration) {
      payload.durationMs = startedAt ? Math.max(0, Date.now() - startedAt) : null;
    }
    emitActivity(payload);
  }

  function failAllInflight(code, message) {
    for (const [id, meta] of inflightMeta) {
      emitRpcErrorFinish(meta?.reqActivity, { startedAt: meta?.startedAt, includeDuration: true });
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
      emitRpcErrorFinish(reqActivityMap.get(msg));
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

  function emitToolsListChanged() {
    if (lastInitializeParams !== null) {
      writeClient({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
    }
  }

  function startUpstream() {
    const bin = ensureBinary();
    if (!bin || upstream || isClosed()) return false;

    const activePolicy = getActivePolicy();
    const desiredMode = getDesiredUpstreamMode(activePolicy);
    activeUpstreamMode = desiredMode;
    const { foregroundPolicy, textOnly } = readLaunchOptions();

    const mcpArgs = resolveCuaMcpArgs(bin, {
      mode: desiredMode,
      foregroundPolicy,
      textOnly,
    });

    const child = spawnFn(bin, mcpArgs, {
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
        onCloseRequest(1);
      },
    });

    child.stdout.on('data', (chunk) => {
      if (upstream !== child || isClosed()) return;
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
      onUpstreamReset();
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

  function restartUpstream(reason = 'cua-driver upstream restarting') {
    clearInternalCursorProbes();
    onUpstreamReset();
    failReinit(-32000, reason);
    failAllInflight(-32000, reason);
    if (upstream) {
      const oldChild = upstream;
      upstream = null;
      upstreamHandshaked = false;
      terminateChildProcess(oldChild);
    }
    activeUpstreamMode = getDesiredUpstreamMode();
    if (lastInitializeParams !== null && resolvedBinary) {
      startAutomaticReinit(null);
    }
  }

  function startAutomaticReinit(initialMsg = null) {
    if (!startUpstream()) {
      if (initialMsg) {
        emitRpcErrorFinish(reqActivityMap.get(initialMsg));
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
    if (upstream !== child || isClosed()) return;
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

    let msgMutated = false;

    if (isResponse && hasRequestId(msg) && inflightMeta.has(msg.id)) {
      const meta = inflightMeta.get(msg.id);
      inflightMeta.delete(msg.id);

      if (!msg.error && msg.result) {
        if (meta.method === 'tools/list' && Array.isArray(msg.result.tools)) {
          const activePolicy = getActivePolicy();
          const filtered = augmentToolSchemasWithConversationId(
            activePolicy.filterTools(msg.result.tools),
          );
          const localToolsToInject = [ANNOTATE_SCREEN_TOOL, WAIT_FOR_USER_STEP_TOOL];
          if (
            Array.isArray(activePolicy.extraTools) &&
            activePolicy.extraTools.includes(RUN_MACRO_TOOL.name)
          ) {
            localToolsToInject.push(RUN_MACRO_TOOL);
          }
          for (const localTool of localToolsToInject) {
            if (
              activePolicy.isAllowed(localTool.name) &&
              !filtered.some((t) => t && t.name === localTool.name)
            ) {
              filtered.push(localTool);
            }
          }
          msg.result = {
            ...msg.result,
            tools: filtered,
          };
          msgMutated = true;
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
          const hint = activeUpstreamMode === 'packed' ? PACKED_PREVIEW_HINT : PREVIEW_HINT;
          msg.result = {
            ...msg.result,
            capabilities: {
              ...existingCaps,
              tools: {
                ...existingToolsCap,
                listChanged: true,
              },
            },
            instructions: baseInstr + hint,
            serverInfo: {
              name: 'agy-computer-use',
              version: PLUGIN_VERSION,
            },
          };
          msgMutated = true;
        } else if (meta.method === 'tools/call') {
          const outcome = onToolCallResult?.({
            msg,
            meta,
            canProbeCursor: activeUpstreamMode !== 'packed',
          });
          if (outcome?.msgMutated) {
            msgMutated = true;
          }
          if (outcome?.cursorProbePayload) {
            if (msgMutated) writeClient(msg);
            else writeClientRaw(line);
            probeAgentCursorState(outcome.cursorProbePayload);
            return;
          }
        }
      } else if (msg.error && meta.method === 'tools/call') {
        emitRpcErrorFinish(meta.reqActivity, {
          startedAt: meta.startedAt,
          errorCode: extractErrorCode(msg),
          includeDuration: true,
        });
      }
    }

    if (msgMutated) writeClient(msg);
    else writeClientRaw(line);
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
    const resumeNote = reqResumeNoteMap.get(msg) || '';
    const startedAt = Date.now();
    if (hasRequestId(msg)) {
      inflightMeta.set(msg.id, {
        method: msg.method,
        toolName: msg.method === 'tools/call' ? msg.params?.name || '' : '',
        toolArgs: msg.method === 'tools/call' ? msg.params?.arguments || null : null,
        reqActivity,
        resumeNote,
        startedAt,
      });
    }
    if (!writeUpstream(msg) && hasRequestId(msg)) {
      inflightMeta.delete(msg.id);
      emitRpcErrorFinish(reqActivity, { startedAt, includeDuration: true });
      writeClient({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32000, message: 'cua-driver upstream is not available' },
      });
    }
  }

  function dispatchToUpstream(msg) {
    if (isClosed()) return;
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

  function handleInitialize(msg) {
    lastInitializeParams = msg.params || {};
    if (reinitState) {
      const staleChild = upstream;
      upstream = null;
      upstreamHandshaked = false;
      failReinit(-32000, 'Superseded by explicit client initialize');
      terminateChildProcess(staleChild);
    }
    if (!upstream) startUpstream();
    forwardToUpstream(msg);
  }

  function handleClientInitialized(msg) {
    clientInitialized = true;
    if (reinitState) return; // Will be sent right after re-init finishes
    if (upstream) forwardToUpstream(msg);
  }

  function close() {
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
  }

  return {
    get binaryPath() {
      return resolvedBinary;
    },
    get isUpstreamReady() {
      return Boolean(upstream && upstreamHandshaked);
    },
    getActiveUpstreamMode: () => activeUpstreamMode,
    ensureBinary,
    setResolvedBinary,
    writeClient,
    writeClientRaw,
    writeUpstream,
    clearInternalCursorProbes,
    probeAgentCursorState,
    failAllInflight,
    failReinit,
    flushReinitQueue,
    emitToolsListChanged,
    startUpstream,
    restartUpstream,
    startAutomaticReinit,
    handleMissingBinaryRequest,
    forwardToUpstream,
    dispatchToUpstream,
    handleInitialize,
    handleClientInitialized,
    close,
  };
}

// Upstream `cua-driver` stdio MCP process lifecycle, NDJSON framing, re-handshake & cursor probes (`src/mcp/upstream-client.mjs`).

import { resolveCuaMcpArgs } from '../shared/binary.mjs';
import { PLUGIN_VERSION } from '../shared/constants.mjs';
import { NdjsonLineFramer } from '../shared/ndjson.mjs';
import { terminateChildProcess } from '../shared/process.mjs';
import { CURSOR_ACTION_TOOLS, extractCursorHintFromToolArgs } from '../pip/runtime-bridge.mjs';
import { isPackedProfile } from './profiles.mjs';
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

/**
 * Create an upstream `cua-driver mcp` client controller encapsulating child process spawning,
 * stdout NDJSON framing, capability downgrade tracking (`packedDowngradedToLegacy`), automatic
 * crash re-handshake, in-flight request failure accounting, missing-binary fallback responses,
 * client/upstream JSON-RPC writes, and internal agent cursor state probes.
 */
export function createUpstreamClient({
  binaryPath = null,
  resolveBinary,
  settingsStore = null,
  effectiveProbeManifest = null,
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
  getEffectivePolicy,
  getDesiredUpstreamMode,
  reqActivityMap,
  reqResumeNoteMap,
  onUpstreamReset = () => {},
  onToolCallResult = null,
} = {}) {
  let resolvedBinary =
    binaryPath || resolveBinary({ customPath: settingsStore?.get().customDriverPath || '' });
  let packedDowngradedToLegacy = false;
  let loggedPackedDowngrade = false;
  let activeUpstreamMode = getDesiredUpstreamMode();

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

  function logPackedDowngradeOnce(profileName) {
    if (loggedPackedDowngrade) return;
    loggedPackedDowngrade = true;
    const fallbackName = profileName === 'packed+browser' ? 'desktop+browser' : 'desktop';
    logErr(
      `[agy-computer-use/mcp] [FALLBACK-FIRED] severity=warn profile "${profileName}" requested on legacy cua-driver without packed tools; downgrading to "${fallbackName}"\n`,
    );
  }

  function resetPackedDowngrade() {
    packedDowngradedToLegacy = false;
    loggedPackedDowngrade = false;
  }

  function startUpstream({ emitOnDowngradeFlip = true } = {}) {
    const bin = ensureBinary();
    if (!bin || upstream || isClosed()) return false;

    const activePolicy = getActivePolicy();
    const desiredMode = getDesiredUpstreamMode(activePolicy);
    activeUpstreamMode = desiredMode;
    const manifest = effectiveProbeManifest ? effectiveProbeManifest(bin) : null;
    const prevDowngraded = packedDowngradedToLegacy;

    // Derive downgrade from manifest when available, and preserve an already-detected
    // runtime downgrade across crash/exit respawns of the same binary.
    if (desiredMode !== 'packed') {
      packedDowngradedToLegacy = false;
      loggedPackedDowngrade = false;
    } else if (manifest) {
      packedDowngradedToLegacy = manifest.supportsPackedMcp === false;
      if (packedDowngradedToLegacy) {
        logPackedDowngradeOnce(activePolicy.profile);
      } else {
        loggedPackedDowngrade = false;
      }
    }

    if (emitOnDowngradeFlip && packedDowngradedToLegacy !== prevDowngraded) {
      emitToolsListChanged();
    }

    const mcpArgs = resolveCuaMcpArgs(bin, { mode: desiredMode, manifest });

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

  function restartUpstream(
    reason = 'cua-driver upstream restarting',
    { resetDowngrade = false, suppressListChanged = false } = {},
  ) {
    clearInternalCursorProbes();
    onUpstreamReset();
    const prevDowngraded = packedDowngradedToLegacy;
    if (resetDowngrade) {
      packedDowngradedToLegacy = false;
      loggedPackedDowngrade = false;
    }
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
      startAutomaticReinit(null, { emitOnDowngradeFlip: false });
    }
    if (!suppressListChanged && packedDowngradedToLegacy !== prevDowngraded) {
      emitToolsListChanged();
    }
  }

  function startAutomaticReinit(initialMsg = null, { emitOnDowngradeFlip = true } = {}) {
    if (!startUpstream({ emitOnDowngradeFlip })) {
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
          const upstreamTools = msg.result.tools;
          const hasPackedTools = upstreamTools.some((t) => t && (t.name === 'apps' || t.name === 'computer'));
          const hasLegacyFlatTools = upstreamTools.some(
            (t) => t && (t.name === 'get_window_state' || t.name === 'list_windows' || t.name === 'click'),
          );

          if (isPackedProfile(activePolicy.profile) && !hasPackedTools && hasLegacyFlatTools) {
            packedDowngradedToLegacy = true;
            logPackedDowngradeOnce(activePolicy.profile);
          } else if (isPackedProfile(activePolicy.profile) && hasPackedTools) {
            packedDowngradedToLegacy = false;
            loggedPackedDowngrade = false;
          }

          const effectivePolicy = getEffectivePolicy();
          const filtered = augmentToolSchemasWithConversationId(effectivePolicy.filterTools(upstreamTools));
          const localToolsToInject = [ANNOTATE_SCREEN_TOOL, WAIT_FOR_USER_STEP_TOOL];
          if (
            Array.isArray(effectivePolicy.extraTools) &&
            effectivePolicy.extraTools.includes(RUN_MACRO_TOOL.name)
          ) {
            localToolsToInject.push(RUN_MACRO_TOOL);
          }
          for (const localTool of localToolsToInject) {
            if (
              effectivePolicy.isAllowed(localTool.name) &&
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
          const hint =
            activeUpstreamMode === 'packed' && !packedDowngradedToLegacy
              ? PACKED_PREVIEW_HINT
              : PREVIEW_HINT;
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
            canProbeCursor: activeUpstreamMode !== 'packed' || packedDowngradedToLegacy,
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
    isPackedDowngraded: () => packedDowngradedToLegacy,
    resetPackedDowngrade,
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

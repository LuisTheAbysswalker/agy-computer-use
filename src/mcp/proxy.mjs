// Lean stdio JSON-RPC 2.0 MCP filtering proxy directly over open-source `cua-driver` (`trycua/cua`) (`src/mcp/proxy.mjs`).

import { spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { basename, dirname } from 'node:path';
import { resolveCuaDriverBinary } from '../shared/binary.mjs';
import {
  MAX_RPC_LINE_BYTES,
  RPC_INIT_TIMEOUT_MS,
} from '../shared/constants.mjs';
import { NdjsonLineFramer } from '../shared/ndjson.mjs';
import { parsePositiveInt, readNonEmptyString } from '../shared/parse-utils.mjs';
import {
  GUI_ACTIVITY_TOOLS,
  extractActivityFromToolCall,
  notifySidecarActivity,
  resolveRuntimeFilePath,
} from '../pip/runtime-bridge.mjs';
import { DEFAULT_SETTINGS } from '../shared/settings.mjs';
import { classifyGuardrailAction, isWriteOrInteractiveTool } from '../shared/guardrail-rules.mjs';
import { createToolPolicy, isPackedProfile } from './profiles.mjs';
import {
  BYPASS_QUEUE_METHODS,
  DEFAULT_SHARD_KEY,
  EMPTY_PACKED_TARGET,
  MAX_PACKED_CONV_TARGETS,
  appendResumeNoteToResult,
  extractErrorCode,
  extractQueueShardKey,
  extractRequestConversationId,
  extractResultTarget,
  getNestedPackedArgs,
  hasRequestId,
  rememberBounded,
  stripProxyOnlyArgs,
} from './protocol-utils.mjs';
import {
  ANNOTATE_SCREEN_TOOL,
  RUN_MACRO_TOOL,
  WAIT_FOR_USER_STEP_TOOL,
  createSyntheticToolHandlers,
} from './synthetic-tools.mjs';
import {
  createUpstreamClient,
  normalizeMcpForegroundPolicy,
  shouldProbeCursorForTool,
} from './upstream-client.mjs';

export { ANNOTATE_SCREEN_TOOL, WAIT_FOR_USER_STEP_TOOL, RUN_MACRO_TOOL };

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
  onPreflight = null,
  onAnnotate = null,
  onWaitForUserStep = null,
  onRunMacro = null,
  runtimeFilePath = null,
  fetchFn = globalThis.fetch,
  preflightTimeoutMs = 185_000,
  onClose = null,
} = {}) {
  const staticPolicy = createToolPolicy({ profile, extraTools, disableTools, env });
  const buildPolicyFromSaved = (saved) => {
    if (!saved) return staticPolicy;
    return createToolPolicy({
      profile: profile ?? (env.AGY_CU_TOOL_PROFILE || saved.toolProfile),
      extraTools: extraTools ?? (env.AGY_CU_EXTRA_TOOLS !== undefined ? undefined : saved.extraTools),
      disableTools:
        disableTools ?? (env.AGY_CU_DISABLE_TOOLS !== undefined ? undefined : saved.disableTools),
      env,
    });
  };
  const getActivePolicy = () => {
    if (!settingsStore) return staticPolicy;
    return buildPolicyFromSaved(settingsStore.get());
  };
  const getDesiredUpstreamMode = (policy = getActivePolicy()) =>
    isPackedProfile(policy.profile) ? 'packed' : 'legacy';

  function getPolicySignature(policy = getActivePolicy()) {
    const extra = [...policy.extraTools].sort().join(',');
    const disabled = [...policy.disableTools].sort().join(',');
    return `${policy.profile}|+${extra}|-${disabled}`;
  }

  function getCustomDriverPath(saved = settingsStore?.get?.()) {
    return String(saved?.customDriverPath || '').trim();
  }

  function getUpstreamLaunchOptions(saved = settingsStore?.get?.()) {
    return {
      foregroundPolicy: normalizeMcpForegroundPolicy(saved?.mcpForegroundPolicy),
      textOnly: Boolean(saved?.mcpTextOnly),
    };
  }

  function getUpstreamLaunchSignature(saved = settingsStore?.get?.()) {
    const { foregroundPolicy, textOnly } = getUpstreamLaunchOptions(saved);
    return `${foregroundPolicy}|textOnly=${textOnly ? 1 : 0}`;
  }

  let lastPolicySig = getPolicySignature();
  let lastCustomDriverPath = getCustomDriverPath();
  let lastLaunchSig = getUpstreamLaunchSignature();
  let settingsWatcher = null;
  let settingsPollTimer = null;
  let closed = false;

  // Associate parsed request activity and resume notes with JSON-RPC message objects without mutating wire payloads.
  const reqActivityMap = new WeakMap();
  const reqResumeNoteMap = new WeakMap();
  // Sharded per-conversation/session FIFO dispatch queues & in-flight preflight cancellation registry.
  const preflightEntries = new Map(); // requestId -> { abortController, cancelled }
  const dispatchShards = new Map(); // shardKey -> { queue: Array<{ msg, preflightEntry }>, draining: boolean }
  const hasSidecarRuntime = Boolean(runtimeFilePath || onToolActivity === notifySidecarActivity);
  const getSidecarRuntimePath = () => runtimeFilePath || resolveRuntimeFilePath({ env });

  // Bounded caches mapping `snapshot_id`, element role/name maps, `session`, browser `target_id`, and per-conversation packed targets.
  const snapshotTargets = new Map();
  const snapshotElements = new Map();
  const sessionTargets = new Map();
  const browserTargetMap = new Map();
  const packedAppsByPid = new Map();
  const packedTargetsByConv = new Map(); // convId || '__default__' -> { pid, app, windowId, conversationId }

  function clearAllPackedTargets() {
    packedTargetsByConv.clear();
  }

  function resetPackedTargetState(convId = '') {
    const cleanConv = readNonEmptyString(convId);
    packedTargetsByConv.delete(cleanConv || DEFAULT_SHARD_KEY);
  }

  function getPackedTarget(convId = '') {
    const cleanConv = readNonEmptyString(convId);
    if (cleanConv) {
      return packedTargetsByConv.get(cleanConv) || EMPTY_PACKED_TARGET;
    }
    return packedTargetsByConv.get(DEFAULT_SHARD_KEY) || EMPTY_PACKED_TARGET;
  }

  function rememberPackedTarget({
    pid = null,
    app = '',
    windowId = null,
    conversationId = '',
    clearWindowOnPidChange = false,
    resetOnAppChange = false,
  } = {}) {
    const cleanPid = parsePositiveInt(pid);
    const cleanWid = parsePositiveInt(windowId);
    const cleanApp = readNonEmptyString(app);
    const cleanConv = readNonEmptyString(conversationId);
    const convKey = cleanConv || DEFAULT_SHARD_KEY;
    const prev = packedTargetsByConv.get(convKey) || EMPTY_PACKED_TARGET;
    const appChanged =
      resetOnAppChange &&
      cleanApp &&
      prev.app &&
      prev.app.toLowerCase() !== cleanApp.toLowerCase();
    const pidChanged = cleanPid !== null && prev.pid !== null && cleanPid !== prev.pid;
    const nextPid = cleanPid ?? (appChanged ? null : prev.pid);
    const nextApp =
      cleanApp ||
      (pidChanged ? packedAppsByPid.get(cleanPid) || '' : prev.app) ||
      (nextPid ? packedAppsByPid.get(nextPid) || '' : '');
    const nextWid =
      cleanWid ?? (appChanged || (clearWindowOnPidChange && pidChanged) ? null : prev.windowId);
    const nextConv = cleanConv || prev.conversationId;
    rememberBounded(
      packedTargetsByConv,
      convKey,
      {
        pid: nextPid,
        app: nextApp,
        windowId: nextWid,
        conversationId: nextConv,
      },
      MAX_PACKED_CONV_TARGETS,
    );
    if (nextPid && nextApp) {
      rememberBounded(packedAppsByPid, nextPid, nextApp);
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

  function logErr(text) {
    if (closed || !errStream || errStream.destroyed) return;
    try {
      errStream.write(text);
    } catch {
      // Ignore stderr write errors during teardown.
    }
  }

  function handleToolCallResult({ msg, meta, canProbeCursor }) {
    let msgMutated = false;
    let cursorProbePayload = null;
    if (GUI_ACTIVITY_TOOLS.has(meta.toolName) && !meta.reqActivity?.ended) {
      const nestedArgs = getNestedPackedArgs(meta.toolName, meta.toolArgs);
      const session =
        typeof meta.toolArgs?.session === 'string' && meta.toolArgs.session
          ? meta.toolArgs.session
          : typeof nestedArgs?.session === 'string' && nestedArgs.session
            ? nestedArgs.session
            : typeof meta.reqActivity?.session === 'string'
              ? meta.reqActivity.session
              : '';
      let convId = meta.reqActivity?.conversationId || '';
      const hit = !msg.result.isError
        ? extractResultTarget(msg.result, meta.toolName, {
            onDiscoveredApp: (p, a) => rememberBounded(packedAppsByPid, p, a),
          })
        : null;
      const effectiveTargetId =
        hit?.targetId ||
        String(
          meta.toolArgs?.target_id ??
            meta.toolArgs?.targetId ??
            nestedArgs?.target_id ??
            nestedArgs?.targetId ??
            '',
        ).trim();
      const prevBrowserTarget = effectiveTargetId ? browserTargetMap.get(effectiveTargetId) || null : null;
      if (!convId && prevBrowserTarget?.conversationId) {
        convId = prevBrowserTarget.conversationId;
      }
      const isPackedTargetTool = meta.toolName === 'apps' || meta.toolName === 'computer';
      const packedTarget = getPackedTarget(convId);
      if (!convId && (isPackedTargetTool || meta.toolName === 'browser') && packedTarget.conversationId) {
        convId = packedTarget.conversationId;
      }
      const mergedPid =
        hit?.pid ||
        meta.reqActivity?.pid ||
        prevBrowserTarget?.pid ||
        (meta.toolName === 'computer' || meta.toolName === 'browser' ? packedTarget.pid : null) ||
        null;
      const mergedWid =
        hit?.windowId ||
        meta.reqActivity?.windowId ||
        prevBrowserTarget?.windowId ||
        (meta.toolName === 'computer' || meta.toolName === 'browser' ? packedTarget.windowId : null) ||
        null;
      const mergedApp =
        hit?.app ||
        meta.reqActivity?.app ||
        prevBrowserTarget?.app ||
        (mergedPid && packedAppsByPid.get(mergedPid)) ||
        (meta.toolName === 'computer' || meta.toolName === 'browser' ? packedTarget.app : '') ||
        String(
          meta.toolArgs?.app ||
            meta.toolArgs?.app_name ||
            meta.toolArgs?.bundle_id ||
            (meta.toolName === 'launch_app' ? meta.toolArgs?.name : '') ||
            (meta.toolName === 'apps' ? meta.toolArgs?.launch : '') ||
            '',
        ).trim();
      if (!msg.result.isError && mergedPid && mergedApp) {
        rememberBounded(packedAppsByPid, mergedPid, mergedApp);
      }
      if (!msg.result.isError && isPackedTargetTool && (mergedPid || mergedWid || mergedApp)) {
        rememberPackedTarget({
          pid: mergedPid,
          app: mergedApp,
          windowId: mergedWid,
          conversationId: convId,
          clearWindowOnPidChange: meta.toolName === 'apps',
          resetOnAppChange: meta.toolName === 'apps' && Boolean(mergedApp) && !mergedPid,
        });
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
      const hasCustomMaxDim = Boolean(
        meta.toolArgs?.max_dimension || meta.toolArgs?.max_image_dimension,
      );
      const finishPayload = {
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
      };
      if (meta.reqActivity?.browserProfile) {
        finishPayload.browserProfile = meta.reqActivity.browserProfile;
      }
      if (Number.isInteger(meta.reqActivity?.stepCount)) {
        finishPayload.stepCount = meta.reqActivity.stepCount;
      }
      if (meta.reqActivity?.browserSummary) {
        finishPayload.browserSummary = meta.reqActivity.browserSummary;
      }
      if (!isError && !hasCustomMaxDim && hit?.screenshotSize) {
        finishPayload.screenshotSize = hit.screenshotSize;
      }
      emitActivity(finishPayload);
      if (!isError && shouldProbeCursorForTool(meta.toolName, meta.toolArgs) && canProbeCursor) {
        cursorProbePayload = {
          toolName: meta.toolName,
          toolArgs: meta.toolArgs,
          pid: mergedPid,
          windowId: mergedWid,
          app: mergedApp,
          session,
          conversationId: convId,
        };
      }
    } else if (meta.toolName === 'computer' && meta.reqActivity?.ended && !msg.result.isError) {
      resetPackedTargetState(meta.reqActivity.conversationId || '');
    }
    // Deliver user resume notes on ANY tools/call result (including isError such as stale_revision,
    // ended tools, or non-GUI tools) before sending to the client.
    if (meta.resumeNote && typeof msg.result === 'object') {
      const nextResult = appendResumeNoteToResult(msg.result, meta.resumeNote);
      if (nextResult !== msg.result) {
        msg.result = nextResult;
        msgMutated = true;
      }
    }
    return { msgMutated, cursorProbePayload };
  }

  const upstreamClient = createUpstreamClient({
    binaryPath,
    resolveBinary,
    settingsStore,
    spawnFn,
    initTimeoutMs,
    maxLineBytes,
    outStream,
    hasToolActivityHandler: typeof onToolActivity === 'function',
    isClosed: () => closed,
    onCloseRequest: (exitCode) => close(exitCode),
    logErr,
    emitActivity,
    getActivePolicy,
    getDesiredUpstreamMode,
    getUpstreamLaunchOptions,
    reqActivityMap,
    reqResumeNoteMap,
    onUpstreamReset: clearAllPackedTargets,
    onToolCallResult: handleToolCallResult,
  });

  function writeToolCallError(id, code, message, extra = {}) {
    if (id === undefined || id === null) return;
    upstreamClient.writeClient({
      jsonrpc: '2.0',
      id,
      result: {
        isError: true,
        content: [{ type: 'text', text: message }],
        structuredContent: {
          code,
          ...extra,
        },
      },
    });
  }

  const {
    invokeSidecarPreflight,
    handleSyntheticRunMacro,
    handleSyntheticAnnotateScreen,
    handleSyntheticWaitForUserStep,
  } = createSyntheticToolHandlers({
    onPreflight,
    onAnnotate,
    onWaitForUserStep,
    onRunMacro,
    hasSidecarRuntime,
    getSidecarRuntimePath,
    fetchFn,
    preflightTimeoutMs,
    preflightEntries,
    isClosed: () => closed,
    writeClient: upstreamClient.writeClient,
    writeToolCallError,
  });

  function syncSettingsChanges() {
    if (closed || !settingsStore) return;
    let nextPolicySig;
    let nextCustomPath;
    let nextLaunchSig;
    let nextMode;
    try {
      const saved = settingsStore.get();
      const nextPolicy = buildPolicyFromSaved(saved);
      nextPolicySig = getPolicySignature(nextPolicy);
      nextCustomPath = getCustomDriverPath(saved);
      nextLaunchSig = getUpstreamLaunchSignature(saved);
      nextMode = getDesiredUpstreamMode(nextPolicy);
    } catch {
      return;
    }

    let restarted = false;
    const policyChanged = nextPolicySig !== lastPolicySig;
    const launchSigChanged = nextLaunchSig !== lastLaunchSig;

    if (!binaryPath && nextCustomPath !== lastCustomDriverPath) {
      lastCustomDriverPath = nextCustomPath;
      lastLaunchSig = nextLaunchSig;
      upstreamClient.setResolvedBinary(resolveBinary({ customPath: nextCustomPath }));
      upstreamClient.restartUpstream('cua-driver binary path changed');
      restarted = true;
    } else if (launchSigChanged) {
      lastLaunchSig = nextLaunchSig;
      upstreamClient.restartUpstream('cua-driver MCP launch options changed');
      restarted = true;
    }

    if (policyChanged) {
      lastPolicySig = nextPolicySig;
      if (!restarted && nextMode !== upstreamClient.getActiveUpstreamMode()) {
        upstreamClient.restartUpstream('cua-driver MCP mode changed');
      }
      upstreamClient.emitToolsListChanged();
    }
  }

  function resolveAndHydrateActivity(toolName, rawArgs, metaConvId, reqTargetId) {
    const nestedArgs = getNestedPackedArgs(toolName, rawArgs);
    const reqSession = readNonEmptyString(rawArgs?.session) || readNonEmptyString(nestedArgs?.session);
    const reqConvId = extractRequestConversationId(toolName, rawArgs, metaConvId);
    const effectiveConvId =
      reqConvId ||
      (reqTargetId ? readNonEmptyString(browserTargetMap.get(reqTargetId)?.conversationId) : '') ||
      (reqSession ? readNonEmptyString(sessionTargets.get(reqSession)?.conversationId) : '');
    const activity = extractActivityFromToolCall(toolName, rawArgs, {
      resolveSnapshot: (sid) => snapshotTargets.get(sid),
      resolveElement: (sid, rowIdx) => snapshotElements.get(sid)?.get(rowIdx) || null,
      resolveBrowserTarget: (tid) => browserTargetMap.get(tid),
      resolvePackedTarget: () => getPackedTarget(effectiveConvId),
      conversationId: reqConvId || metaConvId,
    });
    if (!activity) return null;
    if (activity.pid && !activity.app && packedAppsByPid.has(activity.pid)) {
      activity.app = packedAppsByPid.get(activity.pid) || '';
    }
    if (!activity.ended && activity.session && sessionTargets.has(activity.session)) {
      const cached = sessionTargets.get(activity.session);
      if (!activity.conversationId && cached.conversationId) {
        activity.conversationId = cached.conversationId;
      }
      if (!activity.pid && !activity.windowId) {
        const launchingDifferentApp =
          (activity.tool === 'launch_app' || (activity.tool === 'apps' && typeof rawArgs?.launch === 'string' && rawArgs.launch.trim())) &&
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
    return activity;
  }

  function commitAndEmitActivity(activity, reqTargetId) {
    if (!activity) return;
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
      // Do NOT mutate `packedTargetsByConv` on the request path; only commit confirmed packed targets
      // when upstream returns a non-error response (`!msg.result.isError`).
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

  function getOrCreateShard(shardKey) {
    let shard = dispatchShards.get(shardKey);
    if (!shard) {
      shard = { queue: [], draining: false };
      dispatchShards.set(shardKey, shard);
    }
    return shard;
  }

  async function drainShardQueue(shardKey) {
    const shard = dispatchShards.get(shardKey);
    if (!shard || shard.draining) return;
    shard.draining = true;
    try {
      while (shard.queue.length > 0 && !closed) {
        const item = shard.queue.shift();
        if (item.preflightEntry?.cancelled) {
          if (hasRequestId(item.msg) && preflightEntries.get(item.msg.id) === item.preflightEntry) {
            preflightEntries.delete(item.msg.id);
          }
          continue;
        }
        try {
          await processSingleClientMessage(item.msg, item.preflightEntry);
        } catch (err) {
          logErr(`[agy-computer-use/mcp] shard dispatch error: ${err?.message || err}\n`);
        }
      }
    } finally {
      shard.draining = false;
      if (shard.queue.length > 0 && !closed) {
        void drainShardQueue(shardKey);
      } else if (dispatchShards.get(shardKey) === shard) {
        dispatchShards.delete(shardKey);
      }
    }
  }

  function processSingleClientMessage(msg, preflightEntry = null) {
    if (closed) return;
    if (preflightEntry?.cancelled) {
      if (hasRequestId(msg) && preflightEntries.get(msg.id) === preflightEntry) {
        preflightEntries.delete(msg.id);
      }
      return;
    }

    // Fail closed on calls to tools outside the active profile (including malformed/missing names)
    if (msg.method === 'tools/call') {
      const activePolicy = getActivePolicy();
      const toolName = msg.params?.name;
      if (!activePolicy.isAllowed(toolName)) {
        if (hasRequestId(msg)) {
          const displayTool = typeof toolName === 'string' && toolName ? toolName : '(invalid)';
          writeToolCallError(
            msg.id,
            'tool_filtered_by_profile',
            `Tool "${displayTool}" is disabled by AGY Computer Use profile "${activePolicy.profile}". Update it in AGY Computer Use Settings or set AGY_CU_TOOL_PROFILE=full.`,
            { tool: displayTool, profile: activePolicy.profile },
          );
        }
        return;
      }

      // Synthetic local tools: served directly by Sidecar without touching upstream.
      if (toolName === 'annotate_screen') {
        return handleSyntheticAnnotateScreen(msg, preflightEntry);
      }
      if (toolName === 'wait_for_user_step') {
        return handleSyntheticWaitForUserStep(msg, preflightEntry);
      }
      if (toolName === 'run_macro') {
        return handleSyntheticRunMacro(msg, preflightEntry);
      }

      const rawArgs = msg.params?.arguments && typeof msg.params.arguments === 'object' ? msg.params.arguments : {};
      const metaConvId = String(
        msg.params?._meta?.conversationId || msg.params?._meta?.conversation_id || '',
      ).trim();
      const reqConvId = extractRequestConversationId(toolName, rawArgs, metaConvId);
      const reqTargetId = String(
        rawArgs.target_id ?? rawArgs.targetId ?? rawArgs.arguments?.target_id ?? rawArgs.arguments?.targetId ?? '',
      ).trim();
      const activity = resolveAndHydrateActivity(toolName, rawArgs, metaConvId, reqTargetId);

      if (isWriteOrInteractiveTool(toolName, rawArgs)) {
        const currentSettings = settingsStore?.get?.() || null;
        const guardrailsEnabled = currentSettings ? currentSettings.guardrailsEnabled !== false : true;
        const protectedApps = currentSettings?.guardrailsProtectedApps || DEFAULT_SETTINGS.guardrailsProtectedApps;
        const sensitiveKeywords =
          currentSettings?.guardrailsSensitiveKeywords || DEFAULT_SETTINGS.guardrailsSensitiveKeywords;
        const guardedTools =
          currentSettings?.guardrailsGuardedTools || DEFAULT_SETTINGS.guardrailsGuardedTools;
        const localClass = guardrailsEnabled
          ? classifyGuardrailAction({
              tool: toolName,
              args: rawArgs,
              app: activity?.app || '',
              protectedApps,
              sensitiveKeywords,
              guardedTools,
            })
          : { highRisk: false, category: '', signature: '', summary: '' };

        const needsAsyncPreflight = typeof onPreflight === 'function' || hasSidecarRuntime;
        if (!needsAsyncPreflight) {
          if (guardrailsEnabled && localClass.highRisk) {
            if (hasRequestId(msg)) {
              writeToolCallError(
                msg.id,
                'GUARDRAIL_SIDECAR_UNAVAILABLE',
                `Blocked sensitive action (${localClass.summary}): AGY Computer Use Sidecar is unavailable for confirmation [GUARDRAIL_SIDECAR_UNAVAILABLE].`,
                {
                  tool: toolName,
                  category: localClass.category,
                  summary: localClass.summary,
                },
              );
            }
            return;
          }
          commitAndEmitActivity(activity, reqTargetId);
          msg = stripProxyOnlyArgs(msg);
          if (activity) reqActivityMap.set(msg, activity);
          upstreamClient.dispatchToUpstream(msg);
          return;
        }

        const preflightPayload = {
          tool: toolName,
          args: rawArgs,
          pid: activity?.pid || null,
          windowId: activity?.windowId || null,
          app: activity?.app || '',
          foreground: Boolean(activity?.foreground),
          conversationId: activity?.conversationId || reqConvId || metaConvId || '',
          session: activity?.session || '',
        };
        const entry =
          preflightEntry ||
          (() => {
            const created = { abortController: new AbortController(), cancelled: false };
            if (hasRequestId(msg)) preflightEntries.set(msg.id, created);
            return created;
          })();
        return (async () => {
          let preRes;
          try {
            preRes = await invokeSidecarPreflight(preflightPayload, {
              signal: entry.abortController.signal,
            });
          } finally {
            if (hasRequestId(msg) && preflightEntries.get(msg.id) === entry) {
              preflightEntries.delete(msg.id);
            }
          }
          if (closed || entry.cancelled || preRes?.aborted) {
            return;
          }
          if (!preRes || preRes.reachable === false) {
            if (guardrailsEnabled && localClass.highRisk) {
              if (hasRequestId(msg)) {
                writeToolCallError(
                  msg.id,
                  'GUARDRAIL_SIDECAR_UNAVAILABLE',
                  `Blocked sensitive action (${localClass.summary}): AGY Computer Use Sidecar is unavailable for confirmation [GUARDRAIL_SIDECAR_UNAVAILABLE].`,
                  {
                    tool: toolName,
                    category: localClass.category,
                    summary: localClass.summary,
                  },
                );
              }
              return;
            }
          } else if (preRes.allow === false) {
            if (hasRequestId(msg)) {
              const code = preRes.code || 'GUARDRAIL_DENIED';
              const reasonText =
                preRes.error || `Tool "${toolName}" was blocked by AGY Computer Use (${code}).`;
              writeToolCallError(msg.id, code, reasonText, {
                tool: toolName,
                category: preRes.category || localClass.category || '',
                summary: preRes.summary || localClass.summary || '',
                note: preRes.note || '',
              });
            }
            return;
          }

          commitAndEmitActivity(activity, reqTargetId);
          const cleanMsg = stripProxyOnlyArgs(msg);
          if (activity) reqActivityMap.set(cleanMsg, activity);
          if (preRes?.note) reqResumeNoteMap.set(cleanMsg, String(preRes.note));
          upstreamClient.dispatchToUpstream(cleanMsg);
        })();
      }

      commitAndEmitActivity(activity, reqTargetId);
      msg = stripProxyOnlyArgs(msg);
      if (activity) reqActivityMap.set(msg, activity);
    }

    if (preflightEntry && hasRequestId(msg) && preflightEntries.get(msg.id) === preflightEntry) {
      preflightEntries.delete(msg.id);
    }

    if (msg.method === 'notifications/initialized') {
      upstreamClient.handleClientInitialized(msg);
      return;
    }

    upstreamClient.dispatchToUpstream(msg);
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

    if (!upstreamClient.ensureBinary()) {
      upstreamClient.handleMissingBinaryRequest(msg);
      return;
    }

    // Explicit `initialize` supersedes any stalled re-init immediately.
    if (msg.method === 'initialize') {
      upstreamClient.handleInitialize(msg);
      return;
    }

    // Out-of-band `notifications/cancelled`: if the request is currently awaiting or queued for preflight,
    // abort the preflight immediately (tearing down any guardrail capsule on Sidecar) and drop without forwarding upstream.
    // Otherwise forward immediately to upstream so an already-running upstream tool can be cancelled without HoL blocking.
    if (msg.method === 'notifications/cancelled') {
      const reqId = msg.params?.requestId;
      if (reqId !== undefined && reqId !== null && preflightEntries.has(reqId)) {
        const entry = preflightEntries.get(reqId);
        entry.cancelled = true;
        preflightEntries.delete(reqId);
        try {
          entry.abortController.abort();
        } catch {
          // Ignore abort errors.
        }
        return;
      }
      upstreamClient.dispatchToUpstream(msg);
      return;
    }

    // Non-tool control/read-only MCP methods always bypass per-shard tool queueing.
    if (BYPASS_QUEUE_METHODS.has(msg.method)) {
      const maybePromise = processSingleClientMessage(msg, null);
      if (maybePromise && typeof maybePromise.catch === 'function') {
        void maybePromise.catch(() => {});
      }
      return;
    }

    const toolName = msg.method === 'tools/call' ? msg.params?.name : '';
    const rawToolArgs =
      msg.method === 'tools/call' && msg.params?.arguments && typeof msg.params.arguments === 'object'
        ? msg.params.arguments
        : null;
    const isAllowedToolCall = msg.method === 'tools/call' && getActivePolicy().isAllowed(toolName);
    const isSyntheticWaitStep = isAllowedToolCall && toolName === 'wait_for_user_step';
    const isSyntheticAnnotate = isAllowedToolCall && toolName === 'annotate_screen';
    const isSyntheticMacro = isAllowedToolCall && toolName === 'run_macro';
    const isAsyncWriteCall =
      isAllowedToolCall &&
      !isSyntheticAnnotate &&
      !isSyntheticWaitStep &&
      !isSyntheticMacro &&
      isWriteOrInteractiveTool(toolName, rawToolArgs) &&
      (typeof onPreflight === 'function' || hasSidecarRuntime);
    const isQueuedAsyncTool = isAsyncWriteCall || isSyntheticAnnotate || isSyntheticWaitStep || isSyntheticMacro;

    const shardKey = extractQueueShardKey(msg, { sessionTargets, browserTargetMap });
    const existingShard = dispatchShards.get(shardKey);
    const shardBusy = Boolean(existingShard && (existingShard.draining || existingShard.queue.length > 0));

    if (!shardBusy && !isQueuedAsyncTool) {
      const maybePromise = processSingleClientMessage(msg, null);
      if (maybePromise && typeof maybePromise.catch === 'function') {
        void maybePromise.catch(() => {});
      }
      return;
    }

    // Register a cancellable queue entry for EVERY request entering `shard.queue`
    // (write calls, annotate_screen, wait_for_user_step, and queued read calls) so
    // `notifications/cancelled` drops it locally without forwarding unknown request IDs upstream.
    const preflightEntry = { abortController: new AbortController(), cancelled: false };
    if (hasRequestId(msg)) {
      preflightEntries.set(msg.id, preflightEntry);
    }
    const shard = getOrCreateShard(shardKey);
    shard.queue.push({ msg, preflightEntry });
    void drainShardQueue(shardKey);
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
      // When fs.watch is active and caller didn't pass an explicit fast test poll interval (<1000ms),
      // relax the fallback poll interval to reduce idle timer wakeups.
      const effectivePollMs = settingsWatcher && pollMs >= 1_000 ? Math.max(12_000, pollMs) : Math.max(25, pollMs);
      settingsPollTimer = setInterval(syncSettingsChanges, effectivePollMs);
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
    for (const entry of preflightEntries.values()) {
      entry.cancelled = true;
      try {
        entry.abortController.abort();
      } catch {
        // Ignore abort errors on teardown.
      }
    }
    preflightEntries.clear();
    for (const shard of dispatchShards.values()) {
      shard.queue.length = 0;
      shard.draining = false;
    }
    dispatchShards.clear();
    clearAllPackedTargets();
    upstreamClient.close();
    onClose?.(exitCode);
  }

  return {
    get profile() {
      return getActivePolicy().profile;
    },
    get binaryPath() {
      return upstreamClient.binaryPath;
    },
    get isUpstreamReady() {
      return upstreamClient.isUpstreamReady;
    },
    syncSettings: syncSettingsChanges,
    close,
  };
}

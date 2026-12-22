// Lean stdio JSON-RPC 2.0 MCP filtering proxy directly over open-source `cua-driver` (`trycua/cua`) (`src/mcp/proxy.mjs`).

import { spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { basename, dirname } from 'node:path';
import { probeCuaDriverManifest, resolveCuaDriverBinary, resolveCuaMcpArgs } from '../shared/binary.mjs';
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
  annotateSidecarScreen,
  extractActivityFromToolCall,
  extractConversationIdFromSession,
  extractCursorHintFromToolArgs,
  notifySidecarActivity,
  parseElementsFromTreeMarkdown,
  preflightSidecarAction,
  resolveRuntimeFilePath,
  runSidecarMacro,
  waitForSidecarUserStep,
} from '../pip/runtime-bridge.mjs';
import { DEFAULT_SETTINGS } from '../shared/settings.mjs';
import { classifyGuardrailAction, isWriteOrInteractiveTool } from '../shared/guardrail-rules.mjs';
import { createToolPolicy, isPackedProfile } from './profiles.mjs';

const PREVIEW_HINT =
  `\nLive Preview & Fast Execution: an always-on-top floating PiP window opens automatically when auto-PiP is enabled (or falls back to [${SIDECAR_URI}](${SIDECAR_URI})). Always pass \`conversation_id\` (from <user_information>) and a short unique \`session\` label on Computer Use calls for strict multi-chat PiP isolation. For "show me / guide me" requests where the user wants visual pointers instead of clicks, call \`annotate_screen\` directly and pair with \`wait_for_user_step\` for interactive step-by-step coaching. For fastest execution: pass \`include_screenshot: false\` on \`get_window_state\`, batch multi-step clicks in one \`run_steps\` call with \`delay_ms: 0\` and \`post_action_wait: "none"\` on intermediate steps (keeping default wait only on the final step or \`observe: { include_screenshot: false }\`), and disambiguate button targets with \`role: "AXButton"\` when clicking by \`name\`.`;

const PACKED_PREVIEW_HINT =
  `\nLive Preview & Packed Surface: an always-on-top floating PiP window opens automatically when auto-PiP is enabled (or falls back to [${SIDECAR_URI}](${SIDECAR_URI})). Always pass \`conversation_id\` (from <user_information>) on \`apps\` and \`computer\` calls for strict multi-chat PiP isolation (stripped before forwarding to cua-driver; do not pass top-level \`session\`). Select an app with \`apps({ select: PID })\` or \`apps({ launch: "App" })\`, observe with \`computer({})\`, submit up to 12 batched actions with \`computer({ view, actions: [...] })\`, and end with \`computer({ stop: true })\`. For "show me / guide me" requests where the user wants visual pointers instead of clicks, call \`annotate_screen\` directly and pair with \`wait_for_user_step\` for interactive step-by-step coaching.`;

const PACKED_STRICT_TOOLS = new Set(['apps', 'computer', 'browser', 'recording']);

// Non-tool control/read-only MCP methods that MUST bypass per-shard tool queueing so a blocked
// `wait_for_user_step` or paused/guardrail preflight never causes Head-of-Line blocking for host RPCs.
const BYPASS_QUEUE_METHODS = new Set([
  'ping',
  'tools/list',
  'resources/list',
  'resources/read',
  'resources/templates/list',
  'prompts/list',
  'prompts/get',
  'logging/setLevel',
  'completion/complete',
  'notifications/initialized',
]);

const DEFAULT_SHARD_KEY = '__default__';
const EMPTY_PACKED_TARGET = Object.freeze({ pid: null, app: '', windowId: null, conversationId: '' });

const CONVERSATION_ID_PROP_SCHEMA = Object.freeze({
  type: 'string',
  description:
    'Antigravity Conversation ID from <user_information> (scopes floating PiP strictly to this conversation so switching chats never cross-talks; stripped before forwarding to cua-driver).',
});

export const ANNOTATE_SCREEN_TOOL = Object.freeze({
  name: 'annotate_screen',
  description:
    'Draw non-blocking visual guidance overlays (highlight boxes, pointing arrows, pulse dots, and step labels) on the screen or target window without clicking or taking control. Prefer this tool whenever the user asks to be shown where to click ("show me / guide me"). Use action="show" with up to 12 annotations (auto-fades in 1000..60000ms, default 8000ms) or action="clear" to dismiss immediately.',
  inputSchema: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['show', 'clear'],
        description: 'Overlay action: "show" to render annotations or "clear" to remove active overlays.',
      },
      annotations: {
        type: 'array',
        maxItems: 12,
        description:
          'Up to 12 overlay annotations. When pid/window_id is supplied, x/y/width/height/toX/toY are in the same window-local screenshot-pixel coordinate space as click and get_window_state (automatically mapped to screen points for the native overlay); otherwise global screen points.',
        items: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['box', 'arrow', 'dot', 'label'] },
            x: { type: 'number' },
            y: { type: 'number' },
            width: { type: 'number' },
            height: { type: 'number' },
            toX: { type: 'number' },
            toY: { type: 'number' },
            label: { type: 'string' },
            color: { type: 'string' },
            step: { type: 'integer' },
          },
          required: ['type', 'x', 'y'],
        },
      },
      pid: { type: 'integer', description: 'Optional target process ID for window-relative coordinate mapping.' },
      window_id: { type: 'integer', description: 'Optional target window ID for window-relative coordinate mapping.' },
      display_id: { type: 'integer', description: 'Optional macOS CGDirectDisplayID for multi-monitor overlays.' },
      duration_ms: {
        type: 'integer',
        minimum: 1000,
        maximum: 60000,
        description: 'Auto-fade duration in milliseconds (1000..60000, default 8000).',
      },
      conversation_id: CONVERSATION_ID_PROP_SCHEMA,
    },
  },
});

export const WAIT_FOR_USER_STEP_TOOL = Object.freeze({
  name: 'wait_for_user_step',
  description:
    'Pause for the user to complete a single guided manual step (e.g. clicking an annotated button, completing login/2FA/CAPTCHA, or confirming a step). Displays a 1-line Guided Step Capsule in PiP and Aux Pane and advances automatically on target window change (when detect_window_change=true and pid+window_id are provided) or manually when the user clicks Next / Skip / Cancel. Pair with annotate_screen for step-by-step coaching.',
  inputSchema: {
    type: 'object',
    properties: {
      instruction: {
        type: 'string',
        maxLength: 200,
        description: 'Concise 1-line instruction describing the step for the user (required, <= 200 chars).',
      },
      pid: {
        type: 'integer',
        description: 'Optional target process ID for automatic window-change detection and PiP surfacing.',
      },
      window_id: {
        type: 'integer',
        description: 'Optional target window ID for automatic window-change detection.',
      },
      step: {
        type: 'integer',
        minimum: 1,
        maximum: 20,
        description: 'Optional current step number (1..20).',
      },
      total_steps: {
        type: 'integer',
        minimum: 1,
        maximum: 20,
        description: 'Optional total number of steps in this guided flow (1..20).',
      },
      timeout_sec: {
        type: 'integer',
        minimum: 5,
        maximum: 120,
        default: 45,
        description: 'Maximum seconds to wait before timing out cleanly (5..120, default 45).',
      },
      detect_window_change: {
        type: 'boolean',
        default: true,
        description:
          'When true (default) with pid+window_id, polls lightweight get_window_state (no screenshot) to auto-advance on UI tree or title change.',
      },
      conversation_id: CONVERSATION_ID_PROP_SCHEMA,
    },
    required: ['instruction'],
  },
});

export const RUN_MACRO_TOOL = Object.freeze({
  name: 'run_macro',
  description:
    'Execute a saved AGY Computer Use desktop macro by ID or name through the local Sidecar with full Pause & Guardrail protection and optional parameter substitution.',
  inputSchema: {
    type: 'object',
    properties: {
      macro: {
        type: 'string',
        description: 'Saved macro ID or exact name.',
      },
      params: {
        type: 'object',
        description: 'Optional parameter map substituting <INPUT_TEXT> or {{param}} placeholders.',
        additionalProperties: { type: 'string' },
      },
      pid: { type: 'integer', description: 'Optional target process ID override.' },
      window_id: { type: 'integer', description: 'Optional target window ID override.' },
      conversation_id: CONVERSATION_ID_PROP_SCHEMA,
    },
    required: ['macro'],
  },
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

function readNonEmptyString(val) {
  return typeof val === 'string' && val.trim() ? val.trim() : '';
}

function parsePositiveInt(val) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return null;
  const num = Number(val);
  return Number.isInteger(num) && num > 0 ? num : null;
}

function getNestedPackedArgs(toolName, args) {
  if (!PACKED_STRICT_TOOLS.has(toolName)) return null;
  const nested = args?.arguments;
  return nested && typeof nested === 'object' && !Array.isArray(nested) ? nested : null;
}

function extractRequestConversationId(toolName, rawArgs, metaConvId = '') {
  const nestedArgs = getNestedPackedArgs(toolName, rawArgs);
  const session = readNonEmptyString(rawArgs?.session) || readNonEmptyString(nestedArgs?.session);
  return (
    readNonEmptyString(rawArgs?.conversation_id) ||
    readNonEmptyString(rawArgs?._conversation_id) ||
    readNonEmptyString(metaConvId) ||
    readNonEmptyString(nestedArgs?.conversation_id) ||
    readNonEmptyString(nestedArgs?._conversation_id) ||
    extractConversationIdFromSession(session) ||
    ''
  );
}

function appendResumeNoteToResult(result, resumeNote) {
  const cleanNote = readNonEmptyString(resumeNote);
  if (!cleanNote || !result || typeof result !== 'object') return result;
  const noteText = `[User note on resume]: ${cleanNote}`;
  const existingContent = Array.isArray(result.content) ? result.content : [];
  if (existingContent.some((item) => item?.type === 'text' && item.text === noteText)) {
    return result;
  }
  return {
    ...result,
    content: [
      ...existingContent,
      { type: 'text', text: noteText },
    ],
  };
}

function stripProxyOnlyArgs(msg) {
  const args = msg?.params?.arguments;
  if (!args || typeof args !== 'object') return msg;
  const toolName = msg?.params?.name;
  const isPackedStrict = PACKED_STRICT_TOOLS.has(toolName);
  const stripTopConv = 'conversation_id' in args || '_conversation_id' in args;
  const stripTopSession = isPackedStrict && 'session' in args;
  const nestedArgs = getNestedPackedArgs(toolName, args);
  const stripNestedConv = Boolean(
    nestedArgs && ('conversation_id' in nestedArgs || '_conversation_id' in nestedArgs),
  );
  if (!stripTopConv && !stripTopSession && !stripNestedConv) return msg;
  const cleanedArgs = { ...args };
  if (stripTopConv) {
    delete cleanedArgs.conversation_id;
    delete cleanedArgs._conversation_id;
  }
  if (stripTopSession) {
    delete cleanedArgs.session;
  }
  if (stripNestedConv) {
    const cleanedNested = { ...nestedArgs };
    delete cleanedNested.conversation_id;
    delete cleanedNested._conversation_id;
    cleanedArgs.arguments = cleanedNested;
  }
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
  probeManifest = null,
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
  const effectiveProbeManifest =
    typeof probeManifest === 'function'
      ? probeManifest
      : spawnFn === spawn
        ? probeCuaDriverManifest
        : null;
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
  let packedDowngradedToLegacy = false;
  let loggedPackedDowngrade = false;
  const getEffectivePolicy = () => {
    const active = getActivePolicy();
    if (packedDowngradedToLegacy && isPackedProfile(active.profile)) {
      const fallbackProfile = active.profile === 'packed+browser' ? 'desktop+browser' : 'desktop';
      return createToolPolicy({
        profile: fallbackProfile,
        extraTools: active.extraTools,
        disableTools: active.disableTools,
        env,
      });
    }
    return active;
  };
  const getDesiredUpstreamMode = (policy = getActivePolicy()) =>
    isPackedProfile(policy.profile) ? 'packed' : 'legacy';

  let resolvedBinary =
    binaryPath || resolveBinary({ customPath: settingsStore?.get().customDriverPath || '' });

  function getPolicySignature(policy = getActivePolicy()) {
    const extra = [...policy.extraTools].sort().join(',');
    const disabled = [...policy.disableTools].sort().join(',');
    return `${policy.profile}|+${extra}|-${disabled}`;
  }

  function getCustomDriverPath(saved = settingsStore?.get?.()) {
    return String(saved?.customDriverPath || '').trim();
  }

  let lastPolicySig = getPolicySignature();
  let lastCustomDriverPath = getCustomDriverPath();
  let activeUpstreamMode = getDesiredUpstreamMode();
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
  // Associate parsed request activity and resume notes with JSON-RPC message objects without mutating wire payloads.
  const reqActivityMap = new WeakMap();
  const reqResumeNoteMap = new WeakMap();
  // Sharded per-conversation/session FIFO dispatch queues & in-flight preflight cancellation registry.
  const preflightEntries = new Map(); // requestId -> { abortController, cancelled }
  const dispatchShards = new Map(); // shardKey -> { queue: Array<{ msg, preflightEntry }>, draining: boolean }
  const hasSidecarRuntime = Boolean(runtimeFilePath || onToolActivity === notifySidecarActivity);
  const getSidecarRuntimePath = () => runtimeFilePath || resolveRuntimeFilePath({ env });

  async function invokeSidecarPreflight(payload, { signal = null } = {}) {
    if (signal?.aborted) {
      return { reachable: false, aborted: true, code: 'CANCELLED', error: 'Preflight aborted by caller' };
    }
    if (typeof onPreflight === 'function') {
      try {
        const res = await onPreflight(payload, { signal });
        if (signal?.aborted) {
          return { reachable: false, aborted: true, code: 'CANCELLED', error: 'Preflight aborted by caller' };
        }
        if (!res || typeof res !== 'object') {
          return { reachable: false, code: 'SIDECAR_UNAVAILABLE', error: 'Invalid preflight response' };
        }
        return { reachable: res.reachable !== false, ...res };
      } catch (err) {
        if (signal?.aborted) {
          return { reachable: false, aborted: true, code: 'CANCELLED', error: 'Preflight aborted by caller' };
        }
        return {
          reachable: false,
          code: 'SIDECAR_UNAVAILABLE',
          error: err?.message || 'Preflight callback failed',
        };
      }
    }
    if (hasSidecarRuntime) {
      return preflightSidecarAction(payload, {
        filePath: getSidecarRuntimePath(),
        fetchFn,
        timeoutMs: preflightTimeoutMs,
        signal,
      });
    }
    return {
      reachable: false,
      code: 'SIDECAR_UNAVAILABLE',
      error: 'Sidecar runtime endpoint not configured',
    };
  }

  async function invokeSidecarAnnotate(payload, { signal = null } = {}) {
    if (signal?.aborted) {
      return { ok: false, aborted: true, code: 'CANCELLED', error: 'Annotate request aborted by caller' };
    }
    if (typeof onAnnotate === 'function') {
      try {
        const res = await onAnnotate(payload, { signal });
        if (signal?.aborted) {
          return { ok: false, aborted: true, code: 'CANCELLED', error: 'Annotate request aborted by caller' };
        }
        return res && typeof res === 'object' ? res : { ok: false, code: 'ANNOTATE_FAILED', error: 'Invalid response' };
      } catch (err) {
        if (signal?.aborted) {
          return { ok: false, aborted: true, code: 'CANCELLED', error: 'Annotate request aborted by caller' };
        }
        return { ok: false, code: 'ANNOTATE_FAILED', error: err?.message || 'Annotate handler failed' };
      }
    }
    return annotateSidecarScreen(payload, {
      filePath: getSidecarRuntimePath(),
      fetchFn,
      signal,
    });
  }

  async function invokeSidecarRunMacro(payload, { signal = null } = {}) {
    if (signal?.aborted) {
      return { ok: false, reachable: false, aborted: true, code: 'CANCELLED', error: 'Macro run aborted by caller' };
    }
    if (typeof onRunMacro === 'function') {
      try {
        const res = await onRunMacro(payload, { signal });
        return res && typeof res === 'object' ? { reachable: res.reachable !== false, ...res } : { ok: false, code: 'MACRO_RUN_FAILED', error: 'Invalid response' };
      } catch (err) {
        return { ok: false, code: 'MACRO_RUN_FAILED', error: err?.message || 'Macro handler failed' };
      }
    }
    return runSidecarMacro(payload, {
      filePath: getSidecarRuntimePath(),
      fetchFn,
      signal,
    });
  }

  async function invokeSidecarWaitForUserStep(payload, { signal = null } = {}) {
    if (signal?.aborted) {
      return {
        ok: false,
        reachable: false,
        aborted: true,
        code: 'CANCELLED',
        error: 'Guided step wait aborted by caller',
      };
    }
    if (typeof onWaitForUserStep === 'function') {
      try {
        const res = await onWaitForUserStep(payload, { signal });
        if (signal?.aborted) {
          return {
            ok: false,
            reachable: false,
            aborted: true,
            code: 'CANCELLED',
            error: 'Guided step wait aborted by caller',
          };
        }
        if (!res || typeof res !== 'object') {
          return {
            ok: false,
            reachable: false,
            code: 'GUIDED_STEP_SIDECAR_UNAVAILABLE',
            error: 'Invalid wait_for_user_step response',
          };
        }
        return { reachable: res.reachable !== false, ...res };
      } catch (err) {
        if (signal?.aborted) {
          return {
            ok: false,
            reachable: false,
            aborted: true,
            code: 'CANCELLED',
            error: 'Guided step wait aborted by caller',
          };
        }
        return {
          ok: false,
          reachable: false,
          code: 'GUIDED_STEP_SIDECAR_UNAVAILABLE',
          error: err?.message || 'wait_for_user_step handler failed',
        };
      }
    }
    if (!hasSidecarRuntime) {
      return {
        ok: false,
        reachable: false,
        code: 'GUIDED_STEP_SIDECAR_UNAVAILABLE',
        error: 'AGY Computer Use Sidecar is unavailable for wait_for_user_step [GUIDED_STEP_SIDECAR_UNAVAILABLE].',
      };
    }
    const rawTimeoutSec = Number(payload?.timeoutSec ?? 45);
    const waitMs =
      (Number.isFinite(rawTimeoutSec) ? Math.max(5, Math.min(120, Math.round(rawTimeoutSec))) : 45) * 1000 +
      10_000;
    return waitForSidecarUserStep(payload, {
      filePath: getSidecarRuntimePath(),
      fetchFn,
      timeoutMs: waitMs,
      signal,
    });
  }
  // Bounded caches mapping `snapshot_id`, element role/name maps, `session`, browser `target_id`, and per-conversation packed targets.
  const MAX_TRACKED_TARGETS = 64;
  const MAX_PACKED_CONV_TARGETS = 32;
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

  function rememberBounded(map, key, value, maxEntries = MAX_TRACKED_TARGETS) {
    if (!key || !value) return;
    if (map.has(key)) map.delete(key);
    map.set(key, value);
    while (map.size > maxEntries) {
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
    const textBlocks = Array.isArray(result?.content)
      ? result.content
          .filter((item) => item?.type === 'text' && typeof item.text === 'string')
          .map((item) => item.text)
      : [];
    const combinedText = textBlocks.join('\n');

    let sc = result?.structuredContent;
    if (!sc && textBlocks.length > 0) {
      for (const text of textBlocks) {
        try {
          const parsed = JSON.parse(text);
          if (parsed && typeof parsed === 'object') {
            sc = parsed;
            break;
          }
        } catch {
          // Non-JSON text content.
        }
      }
    }

    // Parse packed `apps` & `computer` text/meta outputs from cua-driver 0.77.1+
    let packedPid = null;
    let packedWid = null;
    let packedApp = '';
    if (toolName === 'apps' || toolName === 'computer' || toolName === 'browser' || toolName === 'recording') {
      const liveMeta = result?._meta?.['ai.cua/live'];
      const metaWid = Number(liveMeta?.window);
      if (Number.isInteger(metaWid) && metaWid > 0) {
        packedWid = metaWid;
      }
      if (toolName === 'apps' && combinedText) {
        // Parse frontmost app list JSON array embedded in `apps({})` response text.
        const listMatch = combinedText.match(/(\[\s*\{[\s\S]*?\}\s*\])/);
        if (listMatch) {
          try {
            const arr = JSON.parse(listMatch[1]);
            if (Array.isArray(arr)) {
              for (const item of arr) {
                const itemPid = Number(item?.pid);
                const itemApp = typeof item?.app === 'string' ? item.app.trim() : '';
                if (Number.isInteger(itemPid) && itemPid > 0 && itemApp) {
                  rememberBounded(packedAppsByPid, itemPid, itemApp);
                }
              }
            }
          } catch {
            // Ignore malformed embedded app array.
          }
        }
      }
      if (combinedText) {
        const selectedMatch = combinedText.match(
          /(?:Selected|Launched(?:\s+and\s+selected)?)\s+(.+?)\s*\(pid\s+(\d+)\)/i,
        );
        if (selectedMatch) {
          const p = Number(selectedMatch[2]);
          if (Number.isInteger(p) && p > 0) packedPid = p;
          const a = String(selectedMatch[1] || '').trim();
          if (a) packedApp = a;
        }
        const widEqMatch = combinedText.match(/\bwindow_id\s*=\s*(\d+)/i);
        if (!packedWid && widEqMatch) {
          const w = Number(widEqMatch[1]);
          if (Number.isInteger(w) && w > 0) packedWid = w;
        }
        const viewWidMatch = combinedText.match(/\bCurrent\s+view\s+\d+\s*[·•\-]\s*window\s+(\d+)/i);
        if (!packedWid && viewWidMatch) {
          const w = Number(viewWidMatch[1]);
          if (Number.isInteger(w) && w > 0) packedWid = w;
        }
        const pidEqMatch = combinedText.match(/\bpid\s*=\s*(\d+)/i);
        if (!packedPid && pidEqMatch) {
          const p = Number(pidEqMatch[1]);
          if (Number.isInteger(p) && p > 0) packedPid = p;
        }
      }
    }

    const safeSc = sc && typeof sc === 'object' ? sc : {};
    const rawPid = Number(
      safeSc.pid ??
        safeSc.window?.pid ??
        safeSc.browser?.pid ??
        safeSc.target?.pid ??
        safeSc.binding?.pid ??
        safeSc.windows?.[0]?.pid ??
        safeSc.observe?.pid ??
        packedPid,
    );
    const rawWid = Number(
      safeSc.window_id ??
        safeSc.windowId ??
        safeSc.window?.window_id ??
        safeSc.window?.windowId ??
        (typeof safeSc.window === 'number' ? safeSc.window : undefined) ??
        safeSc.browser?.window_id ??
        safeSc.browser?.windowId ??
        safeSc.target?.window_id ??
        safeSc.target?.windowId ??
        safeSc.binding?.window_id ??
        safeSc.binding?.windowId ??
        safeSc.windows?.[0]?.window_id ??
        safeSc.windows?.[0]?.windowId ??
        safeSc.observe?.window_id ??
        safeSc.observe?.windowId ??
        packedWid,
    );
    const pid = Number.isInteger(rawPid) && rawPid > 0 ? rawPid : null;
    const windowId = Number.isInteger(rawWid) && rawWid > 0 ? rawWid : null;
    const app = String(
      safeSc.windows?.[0]?.app_name ||
        safeSc.window?.app_name ||
        safeSc.browser?.app_name ||
        safeSc.browser?.app ||
        safeSc.target?.app_name ||
        safeSc.target?.app ||
        safeSc.app_name ||
        safeSc.app ||
        safeSc.bundle_id ||
        packedApp ||
        (toolName === 'launch_app' ? safeSc.name : '') ||
        '',
    ).trim();
    const targetId = String(
      safeSc.target_id ??
        safeSc.targetId ??
        safeSc.target?.target_id ??
        safeSc.target?.targetId ??
        safeSc.browser?.target_id ??
        safeSc.browser?.targetId ??
        safeSc.binding?.target_id ??
        safeSc.binding?.targetId ??
        '',
    ).trim();
    const snapshotId = String(
      safeSc.snapshot_id ??
        safeSc.snapshotId ??
        safeSc.observe?.snapshot_id ??
        safeSc.observe?.snapshotId ??
        safeSc.observation?.snapshot_id ??
        safeSc.observation?.snapshotId ??
        '',
    ).trim();
    const treeMd =
      (typeof safeSc.tree_markdown === 'string' && safeSc.tree_markdown) ||
      (typeof safeSc.observation?.tree_markdown === 'string' && safeSc.observation.tree_markdown) ||
      (typeof safeSc.observe?.tree_markdown === 'string' && safeSc.observe.tree_markdown) ||
      (Array.isArray(result?.content)
        ? result.content.find((c) => c?.type === 'text' && typeof c.text === 'string' && c.text.includes('element_token for row'))?.text || ''
        : '');
    if (Array.isArray(safeSc.windows)) {
      for (const w of safeSc.windows) {
        const wp = Number(w?.pid);
        const wa = typeof w?.app_name === 'string' ? w.app_name.trim() : '';
        if (Number.isInteger(wp) && wp > 0 && wa) {
          rememberBounded(packedAppsByPid, wp, wa);
        }
      }
    }
    const rawSw = Number(safeSc.screenshot_width ?? safeSc.observe?.screenshot_width ?? safeSc.observation?.screenshot_width);
    const rawSh = Number(safeSc.screenshot_height ?? safeSc.observe?.screenshot_height ?? safeSc.observation?.screenshot_height);
    const screenshotSize =
      Number.isFinite(rawSw) && rawSw > 0 && Number.isFinite(rawSh) && rawSh > 0
        ? { width: Math.round(rawSw), height: Math.round(rawSh) }
        : null;
    const elementsMap = snapshotId && treeMd ? parseElementsFromTreeMarkdown(treeMd) : null;
    if (!pid && !windowId && !app && !snapshotId && !targetId && !screenshotSize) {
      return null;
    }
    return { pid, windowId, app, targetId, snapshotId, elementsMap, screenshotSize };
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

  function writeClientRaw(rawLine) {
    if (closed || !outStream || outStream.destroyed) return;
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

  function startUpstream({ emitOnDowngradeFlip = true } = {}) {
    const bin = ensureBinary();
    if (!bin || upstream || closed) return false;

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
      clearAllPackedTargets();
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
    clearAllPackedTargets();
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

  function syncSettingsChanges() {
    if (closed || !settingsStore) return;
    let nextPolicySig;
    let nextCustomPath;
    let nextMode;
    try {
      const saved = settingsStore.get();
      const nextPolicy = buildPolicyFromSaved(saved);
      nextPolicySig = getPolicySignature(nextPolicy);
      nextCustomPath = getCustomDriverPath(saved);
      nextMode = getDesiredUpstreamMode(nextPolicy);
    } catch {
      return;
    }

    let restarted = false;
    let notifiedListChanged = false;
    const policyChanged = nextPolicySig !== lastPolicySig;
    if (!binaryPath && nextCustomPath !== lastCustomDriverPath) {
      lastCustomDriverPath = nextCustomPath;
      resolvedBinary = resolveBinary({ customPath: nextCustomPath });
      const beforeDowngrade = packedDowngradedToLegacy;
      restartUpstream('cua-driver binary path changed', {
        resetDowngrade: true,
        suppressListChanged: policyChanged,
      });
      restarted = true;
      if (!policyChanged && packedDowngradedToLegacy !== beforeDowngrade) {
        notifiedListChanged = true;
      }
    }

    if (policyChanged) {
      lastPolicySig = nextPolicySig;
      if (!restarted && nextMode !== activeUpstreamMode) {
        restartUpstream('cua-driver MCP mode changed', {
          resetDowngrade: true,
          suppressListChanged: true,
        });
      } else if (nextMode !== 'packed') {
        packedDowngradedToLegacy = false;
        loggedPackedDowngrade = false;
      }
      if (!notifiedListChanged) {
        emitToolsListChanged();
      }
    }
  }

  function startAutomaticReinit(initialMsg = null, { emitOnDowngradeFlip = true } = {}) {
    if (!startUpstream({ emitOnDowngradeFlip })) {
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
          let cursorProbePayload = null;
          if (GUI_ACTIVITY_TOOLS.has(meta.toolName) && !meta.reqActivity?.ended) {
            const nestedArgs =
              (meta.toolName === 'browser' || meta.toolName === 'recording') &&
              meta.toolArgs?.arguments &&
              typeof meta.toolArgs.arguments === 'object'
                ? meta.toolArgs.arguments
                : null;
            const session =
              typeof meta.toolArgs?.session === 'string'
                ? meta.toolArgs.session
                : typeof nestedArgs?.session === 'string'
                  ? nestedArgs.session
                  : '';
            let convId = meta.reqActivity?.conversationId || '';
            const hit = !msg.result.isError ? extractResultTarget(msg.result, meta.toolName) : null;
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
            if (!convId && isPackedTargetTool && packedTarget.conversationId) {
              convId = packedTarget.conversationId;
            }
            const mergedPid =
              hit?.pid ||
              meta.reqActivity?.pid ||
              prevBrowserTarget?.pid ||
              (meta.toolName === 'computer' ? packedTarget.pid : null) ||
              null;
            const mergedWid =
              hit?.windowId ||
              meta.reqActivity?.windowId ||
              prevBrowserTarget?.windowId ||
              (meta.toolName === 'computer' ? packedTarget.windowId : null) ||
              null;
            const mergedApp =
              hit?.app ||
              meta.reqActivity?.app ||
              prevBrowserTarget?.app ||
              (mergedPid && packedAppsByPid.get(mergedPid)) ||
              (meta.toolName === 'computer' ? packedTarget.app : '') ||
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
            if (!isError && !hasCustomMaxDim && hit?.screenshotSize) {
              finishPayload.screenshotSize = hit.screenshotSize;
            }
            emitActivity(finishPayload);
            if (
              !isError &&
              CURSOR_ACTION_TOOLS.has(meta.toolName) &&
              (activeUpstreamMode !== 'packed' || packedDowngradedToLegacy)
            ) {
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
          if (cursorProbePayload) {
            if (msgMutated) writeClient(msg);
            else writeClientRaw(line);
            probeAgentCursorState(cursorProbePayload);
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

  function writeToolCallError(id, code, message, extra = {}) {
    if (id === undefined || id === null) return;
    writeClient({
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

  function dispatchToUpstream(msg) {
    if (closed) return;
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

  async function handleSyntheticRunMacro(msg, preflightEntry = null) {
    const entry =
      preflightEntry ||
      (() => {
        const created = { abortController: new AbortController(), cancelled: false };
        if (hasRequestId(msg)) preflightEntries.set(msg.id, created);
        return created;
      })();
    const cleanupEntry = () => {
      if (hasRequestId(msg) && preflightEntries.get(msg.id) === entry) {
        preflightEntries.delete(msg.id);
      }
    };
    const args = msg.params?.arguments && typeof msg.params.arguments === 'object' ? msg.params.arguments : {};
    const macroRef = String(args.macro || args.id || args.name || '').trim();
    if (!macroRef) {
      cleanupEntry();
      if (!closed && !entry.cancelled && hasRequestId(msg)) {
        writeToolCallError(msg.id, 'INVALID_ARGUMENT', 'macro must be a non-empty macro ID or name', { tool: 'run_macro' });
      }
      return;
    }
    const payload = {
      id: macroRef,
      name: macroRef,
      paramValues: args.params && typeof args.params === 'object' ? args.params : {},
      conversationId: String(args.conversation_id || args._conversation_id || msg.params?._meta?.conversationId || '').trim(),
    };
    if (args.pid !== undefined) payload.pid = args.pid;
    if (args.window_id !== undefined || args.windowId !== undefined) payload.windowId = args.window_id ?? args.windowId;
    let res;
    try {
      res = await invokeSidecarRunMacro(payload, { signal: entry.abortController.signal });
    } finally {
      cleanupEntry();
    }
    if (closed || entry.cancelled || res?.aborted || !hasRequestId(msg)) return;
    if (!res?.ok) {
      writeToolCallError(msg.id, res?.code || 'MACRO_RUN_FAILED', res?.error || 'Desktop macro execution failed', {
        tool: 'run_macro',
        ...(res && typeof res === 'object' ? { completedSteps: res.completedSteps, totalSteps: res.totalSteps } : {}),
      });
      return;
    }
    writeClient({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        content: [
          {
            type: 'text',
            text: `Executed macro "${res.macroName || macroRef}" (${res.completedSteps ?? 0}/${res.totalSteps ?? 0} steps in ${res.durationMs ?? 0}ms).`,
          },
        ],
        structuredContent: res,
      },
    });
  }

  async function handleSyntheticAnnotateScreen(msg, preflightEntry = null) {
    const entry =
      preflightEntry ||
      (() => {
        const created = { abortController: new AbortController(), cancelled: false };
        if (hasRequestId(msg)) preflightEntries.set(msg.id, created);
        return created;
      })();
    const cleanupEntry = () => {
      if (hasRequestId(msg) && preflightEntries.get(msg.id) === entry) {
        preflightEntries.delete(msg.id);
      }
    };
    const args = msg.params?.arguments && typeof msg.params.arguments === 'object' ? msg.params.arguments : {};
    const payload = {
      action:
        typeof args.action === 'string' && args.action.trim()
          ? args.action.trim()
          : Array.isArray(args.annotations)
            ? 'show'
            : 'clear',
    };
    if (Array.isArray(args.annotations)) payload.annotations = args.annotations;
    if (args.pid !== undefined) payload.pid = args.pid;
    if (args.window_id !== undefined || args.windowId !== undefined) {
      payload.windowId = args.window_id ?? args.windowId;
    }
    if (args.display_id !== undefined || args.displayId !== undefined) {
      payload.displayId = args.display_id ?? args.displayId;
    }
    if (args.duration_ms !== undefined || args.durationMs !== undefined) {
      payload.durationMs = args.duration_ms ?? args.durationMs;
    }

    let res;
    try {
      res = await invokeSidecarAnnotate(payload, { signal: entry.abortController.signal });
    } finally {
      cleanupEntry();
    }
    if (closed || entry.cancelled || res?.aborted || !hasRequestId(msg)) return;
    if (!res?.ok) {
      writeToolCallError(
        msg.id,
        res?.code || 'ANNOTATE_FAILED',
        res?.error || 'Failed to render screen annotations',
        { tool: 'annotate_screen' },
      );
      return;
    }
    const summaryText =
      payload.action === 'clear'
        ? `Cleared screen annotations (mode=${res.mode || 'overlay'}).`
        : `Displayed ${res.count ?? payload.annotations?.length ?? 0} screen annotation(s) for ${res.durationMs ?? 8000}ms (mode=${res.mode || 'overlay'}).`;
    writeClient({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        content: [{ type: 'text', text: summaryText }],
        structuredContent: res,
      },
    });
  }

  async function handleSyntheticWaitForUserStep(msg, preflightEntry = null) {
    const args = msg.params?.arguments && typeof msg.params.arguments === 'object' ? msg.params.arguments : {};
    const entry =
      preflightEntry ||
      (() => {
        const created = { abortController: new AbortController(), cancelled: false };
        if (hasRequestId(msg)) preflightEntries.set(msg.id, created);
        return created;
      })();

    const cleanupEntry = () => {
      if (hasRequestId(msg) && preflightEntries.get(msg.id) === entry) {
        preflightEntries.delete(msg.id);
      }
    };

    const rawInstruction = typeof args.instruction === 'string' ? args.instruction.trim() : '';
    if (!rawInstruction || rawInstruction.length > 200) {
      cleanupEntry();
      if (!closed && !entry.cancelled && hasRequestId(msg)) {
        writeToolCallError(
          msg.id,
          'INVALID_ARGUMENT',
          'instruction must be a non-empty string (<= 200 chars)',
          { tool: 'wait_for_user_step' },
        );
      }
      return;
    }

    const metaConvId = String(
      args.conversation_id ||
        args._conversation_id ||
        msg.params?._meta?.conversationId ||
        msg.params?._meta?.conversation_id ||
        '',
    ).trim();

    const payload = {
      instruction: rawInstruction,
      detectWindowChange: args.detect_window_change !== false && args.detectWindowChange !== false,
    };
    if (args.pid !== undefined) payload.pid = args.pid;
    if (args.window_id !== undefined || args.windowId !== undefined) {
      payload.windowId = args.window_id ?? args.windowId;
    }
    if (args.step !== undefined) payload.step = args.step;
    if (args.total_steps !== undefined || args.totalSteps !== undefined) {
      payload.totalSteps = args.total_steps ?? args.totalSteps;
    }
    if (args.timeout_sec !== undefined || args.timeoutSec !== undefined) {
      payload.timeoutSec = args.timeout_sec ?? args.timeoutSec;
    }
    if (metaConvId) payload.conversationId = metaConvId;

    let res;
    try {
      res = await invokeSidecarWaitForUserStep(payload, {
        signal: entry.abortController.signal,
      });
    } finally {
      cleanupEntry();
    }

    if (closed || entry.cancelled || res?.aborted || !hasRequestId(msg)) {
      return;
    }

    if (!res || res.ok === false || res.reachable === false) {
      const code = res?.code || 'GUIDED_STEP_SIDECAR_UNAVAILABLE';
      const errText =
        res?.error ||
        `AGY Computer Use Sidecar is unavailable for wait_for_user_step [${code}].`;
      writeToolCallError(msg.id, code, errText, { tool: 'wait_for_user_step' });
      return;
    }

    const outcome = String(res.outcome || 'next');
    const noteSuffix = res.note ? ` Note: ${res.note}` : '';
    let summaryText;
    if (outcome === 'window_changed') {
      summaryText = `User completed step (target window changed; revisionChanged=${Boolean(res.revisionChanged)}, titleChanged=${Boolean(res.titleChanged)}).`;
    } else if (outcome === 'timeout') {
      summaryText = `Guided step timed out waiting for user action.`;
    } else if (outcome === 'skip') {
      summaryText = `User skipped this guided step.${noteSuffix}`;
    } else if (outcome === 'superseded') {
      summaryText = `Guided step was superseded by a newer guided step.`;
    } else if (outcome === 'cancel') {
      summaryText = `User cancelled the guided coaching flow.${noteSuffix}`;
    } else {
      summaryText = `User confirmed step complete (Next).${noteSuffix}`;
    }

    writeClient({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        content: [{ type: 'text', text: summaryText }],
        structuredContent: res,
      },
    });
  }

  function extractQueueShardKey(msg) {
    const rawArgs =
      msg?.params?.arguments && typeof msg.params.arguments === 'object'
        ? msg.params.arguments
        : null;
    const nestedArgs =
      rawArgs?.arguments && typeof rawArgs.arguments === 'object' && !Array.isArray(rawArgs.arguments)
        ? rawArgs.arguments
        : null;

    let convId =
      readNonEmptyString(rawArgs?.conversation_id) ||
      readNonEmptyString(rawArgs?._conversation_id) ||
      readNonEmptyString(msg?.params?._meta?.conversationId) ||
      readNonEmptyString(msg?.params?._meta?.conversation_id) ||
      readNonEmptyString(nestedArgs?.conversation_id) ||
      readNonEmptyString(nestedArgs?._conversation_id);

    let session =
      readNonEmptyString(rawArgs?.session) ||
      readNonEmptyString(nestedArgs?.session);

    if (!convId && session) {
      convId =
        readNonEmptyString(sessionTargets.get(session)?.conversationId) ||
        extractConversationIdFromSession(session);
    }

    if (!convId || !session) {
      const targetId = String(
        rawArgs?.target_id ?? rawArgs?.targetId ?? nestedArgs?.target_id ?? nestedArgs?.targetId ?? '',
      ).trim();
      if (targetId && browserTargetMap.has(targetId)) {
        const cachedTarget = browserTargetMap.get(targetId);
        if (!convId && cachedTarget?.conversationId) {
          convId = readNonEmptyString(cachedTarget.conversationId);
        }
        if (!session && cachedTarget?.session) {
          session = readNonEmptyString(cachedTarget.session);
        }
      }
    }

    return convId || session || DEFAULT_SHARD_KEY;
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
      const activePolicy = getEffectivePolicy();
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
          dispatchToUpstream(msg);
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
          dispatchToUpstream(cleanMsg);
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
      clientInitialized = true;
      if (reinitState) return; // Will be sent right after re-init finishes
      if (upstream) forwardToUpstream(msg);
      return;
    }

    dispatchToUpstream(msg);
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

    // Explicit `initialize` supersedes any stalled re-init immediately.
    if (msg.method === 'initialize') {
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
      dispatchToUpstream(msg);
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
    const isAllowedToolCall = msg.method === 'tools/call' && getEffectivePolicy().isAllowed(toolName);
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

    const shardKey = extractQueueShardKey(msg);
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
    if (reinitState) {
      clearTimeout(reinitState.timer);
      reinitState = null;
    }
    clearInternalCursorProbes();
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

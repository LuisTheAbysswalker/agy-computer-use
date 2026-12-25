// Synthetic local MCP tools (`annotate_screen`, `wait_for_user_step`, `run_macro`) and Sidecar HTTP RPC wrappers (`src/mcp/synthetic-tools.mjs`).

import {
  annotateSidecarScreen,
  preflightSidecarAction,
  runSidecarMacro,
  waitForSidecarUserStep,
} from '../pip/runtime-bridge.mjs';
import { CONVERSATION_ID_PROP_SCHEMA, hasRequestId } from './protocol-utils.mjs';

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

export function createSyntheticToolHandlers({
  onPreflight = null,
  onAnnotate = null,
  onWaitForUserStep = null,
  onRunMacro = null,
  hasSidecarRuntime = false,
  getSidecarRuntimePath,
  fetchFn = globalThis.fetch,
  preflightTimeoutMs = 185_000,
  preflightEntries,
  isClosed,
  writeClient,
  writeToolCallError,
}) {
  function acquirePreflightEntry(msg, preflightEntry) {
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
    return { entry, cleanupEntry };
  }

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
        return res && typeof res === 'object'
          ? { reachable: res.reachable !== false, ...res }
          : { ok: false, code: 'MACRO_RUN_FAILED', error: 'Invalid response' };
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

  async function handleSyntheticRunMacro(msg, preflightEntry = null) {
    const { entry, cleanupEntry } = acquirePreflightEntry(msg, preflightEntry);
    const args = msg.params?.arguments && typeof msg.params.arguments === 'object' ? msg.params.arguments : {};
    const macroRef = String(args.macro || args.id || args.name || '').trim();
    if (!macroRef) {
      cleanupEntry();
      if (!isClosed() && !entry.cancelled && hasRequestId(msg)) {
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
    if (isClosed() || entry.cancelled || res?.aborted || !hasRequestId(msg)) return;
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
    const { entry, cleanupEntry } = acquirePreflightEntry(msg, preflightEntry);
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
    if (isClosed() || entry.cancelled || res?.aborted || !hasRequestId(msg)) return;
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
    const { entry, cleanupEntry } = acquirePreflightEntry(msg, preflightEntry);

    const rawInstruction = typeof args.instruction === 'string' ? args.instruction.trim() : '';
    if (!rawInstruction || rawInstruction.length > 200) {
      cleanupEntry();
      if (!isClosed() && !entry.cancelled && hasRequestId(msg)) {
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

    if (isClosed() || entry.cancelled || res?.aborted || !hasRequestId(msg)) {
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

  return {
    invokeSidecarPreflight,
    invokeSidecarAnnotate,
    invokeSidecarRunMacro,
    invokeSidecarWaitForUserStep,
    handleSyntheticRunMacro,
    handleSyntheticAnnotateScreen,
    handleSyntheticWaitForUserStep,
  };
}

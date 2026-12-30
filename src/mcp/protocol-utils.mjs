// Pure stateless JSON-RPC 2.0 / MCP protocol helpers for AGY Computer Use proxy (`src/mcp/protocol-utils.mjs`).

import { SIDECAR_URI } from '../shared/constants.mjs';
import { readNonEmptyString } from '../shared/parse-utils.mjs';
import {
  GUI_ACTIVITY_TOOLS,
  extractConversationIdFromSession,
  parseElementsFromTreeMarkdown,
} from '../pip/runtime-bridge.mjs';

export const PREVIEW_HINT =
  `\nLive Preview & Fast Execution: an always-on-top floating PiP window opens automatically when auto-PiP is enabled (or falls back to [${SIDECAR_URI}](${SIDECAR_URI})). Always pass \`conversation_id\` (from <user_information>) and a short unique \`session\` label on Computer Use calls for strict multi-chat PiP isolation. For "show me / guide me" requests where the user wants visual pointers instead of clicks, call \`annotate_screen\` directly and pair with \`wait_for_user_step\` for interactive step-by-step coaching. For fastest execution: pass \`include_screenshot: false\` on \`get_window_state\`, batch multi-step clicks in one \`run_steps\` call with \`delay_ms: 0\` and \`post_action_wait: "none"\` on intermediate steps (keeping default wait only on the final step or \`observe: { include_screenshot: false }\`), and disambiguate button targets with \`role: "AXButton"\` when clicking by \`name\`.`;

export const PACKED_PREVIEW_HINT =
  `\nLive Preview & Packed Surface: an always-on-top floating PiP window opens automatically when auto-PiP is enabled (or falls back to [${SIDECAR_URI}](${SIDECAR_URI})). Always pass \`conversation_id\` (from <user_information>) on \`apps\`, \`computer\`, and \`browser\` calls for strict multi-chat PiP isolation (stripped before forwarding to cua-driver; do not pass top-level \`session\`). Select an app with \`apps({ select: PID })\` or \`apps({ launch: "App" })\`, observe with \`computer({})\`, submit up to 12 batched actions with \`computer({ view, actions: [...] })\`, drive browsers with \`browser({ app, pid, window_id, profile, steps })\`, and end with \`computer({ stop: true })\`. For "show me / guide me" requests where the user wants visual pointers instead of clicks, call \`annotate_screen\` directly and pair with \`wait_for_user_step\` for interactive step-by-step coaching.`;

export const MISSING_BINARY_INSTRUCTIONS =
  process.platform === 'win32'
    ? 'Open-source cua-driver (https://github.com/trycua/cua) runtime is not installed yet. Install it in PowerShell via: irm https://cua.ai/driver/install.ps1 | iex'
    : 'Open-source cua-driver (https://github.com/trycua/cua) runtime is not installed yet. Install it via: /bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)" -- --no-connect, then on macOS grant Accessibility & Screen Recording permissions via ~/.local/bin/cua-driver permissions grant.';

export const PACKED_STRICT_TOOLS = new Set(['apps', 'computer', 'browser']);

// Non-tool control/read-only MCP methods that MUST bypass per-shard tool queueing so a blocked
// `wait_for_user_step` or paused/guardrail preflight never causes Head-of-Line blocking for host RPCs.
export const BYPASS_QUEUE_METHODS = new Set([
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

export const DEFAULT_SHARD_KEY = '__default__';
export const EMPTY_PACKED_TARGET = Object.freeze({ pid: null, app: '', windowId: null, conversationId: '' });
export const MAX_TRACKED_TARGETS = 64;
export const MAX_PACKED_CONV_TARGETS = 32;

export const CONVERSATION_ID_PROP_SCHEMA = Object.freeze({
  type: 'string',
  description:
    'Antigravity Conversation ID from <user_information> (scopes floating PiP strictly to this conversation so switching chats never cross-talks; stripped before forwarding to cua-driver).',
});

export function augmentToolSchemasWithConversationId(tools) {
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

export function getNestedPackedArgs(toolName, args) {
  // In cua-driver >= 0.88.0, `apps`, `computer`, and `browser` all use top-level parameters
  // (no nested `arguments` wrapper). Return nested `arguments` only if an older caller passed one.
  if (!PACKED_STRICT_TOOLS.has(toolName)) return null;
  const nested = args?.arguments;
  return nested && typeof nested === 'object' && !Array.isArray(nested) ? nested : null;
}

export function extractRequestConversationId(toolName, rawArgs, metaConvId = '') {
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

export function appendResumeNoteToResult(result, resumeNote) {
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

export function stripProxyOnlyArgs(msg) {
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

export function hasRequestId(msg) {
  return msg && msg.id !== undefined && msg.id !== null;
}

export function rememberBounded(map, key, value, maxEntries = MAX_TRACKED_TARGETS) {
  if (!key || !value) return;
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
}

export function extractCursorPositionFromResult(result) {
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

export function extractResultTarget(result, toolName = '', { onDiscoveredApp = null } = {}) {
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

  // Parse packed `apps`, `computer`, and `browser` text/meta outputs from cua-driver >= 0.88.0.
  let packedPid = null;
  let packedWid = null;
  let packedApp = '';
  if (toolName === 'apps' || toolName === 'computer' || toolName === 'browser') {
    const liveMeta = result?._meta?.['ai.cua/live'];
    const metaWid = Number(liveMeta?.window ?? liveMeta?.window_id);
    if (Number.isInteger(metaWid) && metaWid > 0) {
      packedWid = metaWid;
    }
    const metaPid = Number(liveMeta?.pid);
    if (Number.isInteger(metaPid) && metaPid > 0) {
      packedPid = metaPid;
    }
    if (typeof liveMeta?.app === 'string' && liveMeta.app.trim()) {
      packedApp = liveMeta.app.trim();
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
                onDiscoveredApp?.(itemPid, itemApp);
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
        /(?:Selected|Launched(?:\s+and\s+selected)?|Attached(?:\s+to)?|Prepared)\s+(.+?)\s*\(pid\s+(\d+)\)/i,
      );
      if (selectedMatch) {
        const p = Number(selectedMatch[2]);
        if (Number.isInteger(p) && p > 0) packedPid = p;
        const a = String(selectedMatch[1] || '').trim();
        if (a) packedApp = a;
      }
      if (!packedPid && toolName === 'browser') {
        const browserPidMatch = combinedText.match(/\(pid\s+(\d+)\)/i);
        if (browserPidMatch) {
          const p = Number(browserPidMatch[1]);
          if (Number.isInteger(p) && p > 0) packedPid = p;
        }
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
        onDiscoveredApp?.(wp, wa);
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

export function extractQueueShardKey(msg, { sessionTargets = null, browserTargetMap = null } = {}) {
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
      readNonEmptyString(sessionTargets?.get(session)?.conversationId) ||
      extractConversationIdFromSession(session);
  }

  if (!convId || !session) {
    const targetId = String(
      rawArgs?.target_id ?? rawArgs?.targetId ?? nestedArgs?.target_id ?? nestedArgs?.targetId ?? '',
    ).trim();
    if (targetId && browserTargetMap?.has(targetId)) {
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

export function extractErrorCode(msg) {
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

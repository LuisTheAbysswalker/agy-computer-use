// Deterministic caller conversation attribution via local Antigravity conversation transcripts (`src/pip/transcript-attribution.mjs`).
//
// When a conversation invokes an `agy-computer-use` MCP tool without passing an explicit `conversation_id`
// (for example, a long-running chat opened before the schema hint or a model that omits optional args),
// Antigravity still records the exact `PLANNER_RESPONSE` tool call in:
//   `<appDataDir>/brain/<conversation-id>/.system_generated/logs/transcript.jsonl`
// Reading only the small tail of the few most recently modified transcripts takes <1ms and attributes
// the tool call to its exact calling conversation instead of guessing from whichever tab is focused.

import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { buildAppMatchTokens } from './app-match.mjs';

const CONV_DIR_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{7,127}$/;
const DEFAULT_MAX_AGE_MS = 120_000;
const DEFAULT_MAX_FILES = 8;
const DEFAULT_TAIL_BYTES = 64 * 1024;
const SESSION_MATCH_WINDOW_MS = 180_000;
const TARGET_MATCH_WINDOW_MS = 90_000;
const TOOL_ONLY_WINDOW_MS = 15_000;
const MAX_TAIL_CACHE_ENTRIES = 24;

// Bounded LRU cache of parsed MCP tool calls keyed by transcriptPath, validated by (size, mtimeMs, tailBytes).
const parsedTailCache = new Map();
// Short-lived directory listing index cache keyed by brainDir + directory mtimeMs, avoiding O(N) readdir+stat
// across hundreds/thousands of historical conversations during rapid tool bursts.
const dirIndexCache = new Map();
const DIR_INDEX_TTL_MS = 1_500;
const MAX_DIR_INDEX_CACHE = 4;

function getCachedTailEvents(cand, tailBytes) {
  const cached = parsedTailCache.get(cand.transcriptPath);
  if (
    cached &&
    cached.size === cand.size &&
    cached.mtimeMs === cand.mtimeMs &&
    cached.tailBytes === tailBytes
  ) {
    parsedTailCache.delete(cand.transcriptPath);
    parsedTailCache.set(cand.transcriptPath, cached);
    return cached.events;
  }

  const lines = readTailLines(cand.transcriptPath, cand.size, tailBytes);
  const events = [];
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line || !line.includes('PLANNER_RESPONSE') || !line.includes('agy-computer-use')) {
      continue;
    }
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const calls = extractMcpToolCalls(entry);
    if (calls.length === 0) continue;
    const parsedTs = Date.parse(entry.created_at || '');
    const eventTs = Number.isFinite(parsedTs) ? parsedTs : cand.mtimeMs;
    events.push({ eventTs, calls });
  }

  parsedTailCache.delete(cand.transcriptPath);
  parsedTailCache.set(cand.transcriptPath, {
    size: cand.size,
    mtimeMs: cand.mtimeMs,
    tailBytes,
    events,
  });
  while (parsedTailCache.size > MAX_TAIL_CACHE_ENTRIES) {
    const oldest = parsedTailCache.keys().next().value;
    parsedTailCache.delete(oldest);
  }
  return events;
}

export function clearTranscriptAttributionCache() {
  parsedTailCache.clear();
  dirIndexCache.clear();
}

export function resolveBrainDir({ home = homedir(), env = process.env } = {}) {
  if (env.AGY_CU_BRAIN_DIR && env.AGY_CU_BRAIN_DIR.trim()) {
    return env.AGY_CU_BRAIN_DIR.trim();
  }
  const appDataDir =
    (env.ANTIGRAVITY_APP_DATA_DIR && env.ANTIGRAVITY_APP_DATA_DIR.trim()) ||
    join(home, '.gemini', 'antigravity');
  return join(appDataDir, 'brain');
}

function unwrapJsonValue(raw) {
  if (typeof raw !== 'string') return raw;
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return raw;
    }
  }
  return raw;
}

function unwrapJsonString(raw) {
  const val = unwrapJsonValue(raw);
  return typeof val === 'string' ? val.trim() : '';
}

function unwrapJsonObject(raw) {
  const val = unwrapJsonValue(raw);
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    return val;
  }
  return null;
}

function readTailLines(filePath, fileSize, tailBytes) {
  const bytesToRead = Math.min(fileSize, Math.max(1024, tailBytes));
  const start = Math.max(0, fileSize - bytesToRead);
  const buf = Buffer.allocUnsafe(bytesToRead);
  let fd;
  try {
    fd = openSync(filePath, 'r');
    const bytesRead = readSync(fd, buf, 0, bytesToRead, start);
    const text = buf.subarray(0, bytesRead).toString('utf8');
    const lines = text.split('\n');
    // If we started mid-file, discard the truncated first fragment.
    return start > 0 ? lines.slice(1) : lines;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors.
      }
    }
  }
}

function extractMcpToolCalls(entry) {
  if (!entry || entry.type !== 'PLANNER_RESPONSE' || !Array.isArray(entry.tool_calls)) {
    return [];
  }
  const calls = [];
  for (const tc of entry.tool_calls) {
    if (!tc || typeof tc !== 'object') continue;
    if (tc.name === 'call_mcp_tool' && tc.args && typeof tc.args === 'object') {
      const serverName = unwrapJsonString(tc.args.ServerName || tc.args.server_name);
      if (!serverName || !serverName.toLowerCase().includes('agy-computer-use')) continue;
      const toolName = unwrapJsonString(tc.args.ToolName || tc.args.tool_name);
      if (!toolName) continue;
      const toolArgs = unwrapJsonObject(tc.args.Arguments || tc.args.arguments) || {};
      calls.push({ toolName, toolArgs });
      continue;
    }
    if (typeof tc.name === 'string' && tc.name.toLowerCase().includes('agy-computer-use')) {
      const m = tc.name.match(/agy-computer-use[_a-z0-9-]*?[_/]([a-z][a-z0-9_]+)$/i);
      if (!m) continue;
      const rawArgs = tc.args && typeof tc.args === 'object' ? tc.args : {};
      const toolArgs = {};
      for (const [k, v] of Object.entries(rawArgs)) {
        toolArgs[k] = unwrapJsonValue(v);
      }
      calls.push({ toolName: m[1], toolArgs });
    }
  }
  return calls;
}

function parsePositiveInt(val) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return null;
  const num = Number(val);
  return Number.isInteger(num) && num > 0 ? num : null;
}

export function extractArgIdentifiers(toolArgs, toolName = '') {
  const nestedPackedArgs =
    toolName === 'browser' || toolName === 'recording' ? unwrapJsonObject(toolArgs?.arguments) : null;

  let session = typeof toolArgs?.session === 'string' ? toolArgs.session.trim() : '';
  if (!session && typeof nestedPackedArgs?.session === 'string') {
    session = nestedPackedArgs.session.trim();
  }

  let pid =
    toolName === 'apps'
      ? parsePositiveInt(toolArgs?.select) ?? parsePositiveInt(toolArgs?.pid)
      : parsePositiveInt(toolArgs?.pid);
  if (!pid && nestedPackedArgs) {
    pid = parsePositiveInt(nestedPackedArgs.pid);
  }

  let windowId =
    toolName === 'computer'
      ? parsePositiveInt(toolArgs?.window) ?? parsePositiveInt(toolArgs?.window_id ?? toolArgs?.windowId)
      : parsePositiveInt(toolArgs?.window_id ?? toolArgs?.windowId);
  if (!windowId && nestedPackedArgs) {
    windowId = parsePositiveInt(nestedPackedArgs.window_id ?? nestedPackedArgs.windowId);
  }

  let app = String(
    toolArgs?.bundle_id ||
      toolArgs?.app ||
      toolArgs?.app_name ||
      (toolName === 'launch_app' && typeof toolArgs?.name === 'string' ? toolArgs.name : '') ||
      (toolName === 'apps' && typeof toolArgs?.launch === 'string' ? toolArgs.launch : '') ||
      '',
  ).trim();
  if (!app && nestedPackedArgs) {
    app = String(
      nestedPackedArgs.bundle_id ||
        nestedPackedArgs.app ||
        nestedPackedArgs.app_name ||
        '',
    ).trim();
  }

  // For batched `run_steps`, inspect nested observe/step targets if top-level omitted them.
  if ((!pid || !windowId || !app) && Array.isArray(toolArgs?.steps)) {
    for (const step of toolArgs.steps) {
      if (!step || typeof step !== 'object') continue;
      let stepTool = String(step.tool || step.action || '').trim();
      let src = step.args || step.arguments || step;
      if (!stepTool) {
        const objEntries = Object.entries(step).filter(
          ([, v]) => v && typeof v === 'object' && !Array.isArray(v),
        );
        if (objEntries.length === 1) {
          stepTool = objEntries[0][0];
          src = objEntries[0][1];
        }
      }
      if (!src || typeof src !== 'object') continue;
      if (!pid) {
        const p = parsePositiveInt(src.pid);
        if (p) pid = p;
      }
      if (!windowId) {
        const w = parsePositiveInt(src.window_id ?? src.windowId);
        if (w) windowId = w;
      }
      if (!app) {
        const a = String(
          src.bundle_id ||
            src.app ||
            src.app_name ||
            (stepTool === 'launch_app' && typeof src.name === 'string' ? src.name : '') ||
            '',
        ).trim();
        if (a) app = a;
      }
    }
  }
  if ((!pid || !windowId) && toolArgs?.observe && typeof toolArgs.observe === 'object') {
    if (!pid) {
      const p = parsePositiveInt(toolArgs.observe.pid);
      if (p) pid = p;
    }
    if (!windowId) {
      const w = parsePositiveInt(toolArgs.observe.window_id ?? toolArgs.observe.windowId);
      if (w) windowId = w;
    }
  }

  return { session, pid, windowId, app };
}

function appsCompatible(appA, appB) {
  const tokensA = buildAppMatchTokens(appA);
  const tokensB = buildAppMatchTokens(appB);
  if (tokensA.length === 0 || tokensB.length === 0) return false;
  const setB = new Set(tokensB);
  for (const tok of tokensA) {
    if (setB.has(tok)) return true;
  }
  for (const a of tokensA) {
    if (a.length < 3) continue;
    for (const b of tokensB) {
      if (b.length < 3) continue;
      if (a.includes(b) || b.includes(a)) return true;
    }
  }
  return false;
}

function scoreToolCallMatch(call, query, ageMs) {
  const sameTool = !query.tool || call.toolName === query.tool;
  const arg = extractArgIdentifiers(call.toolArgs, call.toolName);

  // Hard disqualifiers prevent false attribution across sibling conversations.
  if (query.session && arg.session && query.session !== arg.session) return -1;
  if (query.pid && arg.pid && query.pid !== arg.pid) return -1;
  if (query.windowId && arg.windowId && query.windowId !== arg.windowId) return -1;
  if (query.app && arg.app && !appsCompatible(query.app, arg.app)) return -1;

  let score = 0;
  const matchedSession = Boolean(query.session && arg.session && query.session === arg.session);
  // In packed mode (`apps` -> `computer` / `recording`), `apps` selects/launches the target while
  // follow-up `computer({})` calls inherit pid/app without repeating them in their own arguments.
  const isPackedTargetSeed =
    !sameTool && call.toolName === 'apps' && (query.tool === 'computer' || query.tool === 'recording');

  // Exact session match is the strongest signal and works even if the newest step hasn't flushed yet
  // (earlier steps from the same session are already on disk in that conversation's transcript).
  if (matchedSession) {
    if (ageMs > SESSION_MATCH_WINDOW_MS) return -1;
    score += sameTool ? 1200 : 900;
  } else if (!sameTool && !isPackedTargetSeed) {
    // Without an exact session match (or packed apps -> computer/recording seed), require the exact tool name.
    return -1;
  }

  if (query.pid && arg.pid && query.pid === arg.pid) {
    if (ageMs > TARGET_MATCH_WINDOW_MS) return -1;
    score += query.windowId && arg.windowId && query.windowId === arg.windowId ? 300 : 200;
  } else if (query.windowId && arg.windowId && query.windowId === arg.windowId) {
    if (ageMs > TARGET_MATCH_WINDOW_MS) return -1;
    score += 180;
  }

  if (query.app && arg.app && appsCompatible(query.app, arg.app)) {
    if (ageMs > TARGET_MATCH_WINDOW_MS) return -1;
    score += 150;
  }

  const hasIdentifyingQuery = Boolean(query.session || query.pid || query.windowId || query.app);
  if (score === 0) {
    // Tool-only fallback ONLY when the query itself carried zero identifiers and the call is very recent.
    if (!hasIdentifyingQuery && sameTool && ageMs <= TOOL_ONLY_WINDOW_MS) {
      return 50;
    }
    return -1;
  }

  // Exact tool matches outrank cross-tool packed `apps` seed matches on the same target.
  if (isPackedTargetSeed && !matchedSession) {
    score = Math.max(1, score - 25);
  }

  return score;
}

/**
 * Resolve the exact Antigravity `<conversation-id>` that initiated an `agy-computer-use` MCP tool call
 * by inspecting the tails of recently modified local `transcript.jsonl` files.
 *
 * Returns `''` if no unambiguous match is found (fail-safe; never throws).
 */
export function resolveCallerConversationFromTranscripts({
  tool = '',
  session = '',
  pid = null,
  windowId = null,
  app = '',
  brainDir = null,
  env = process.env,
  home = homedir(),
  now = Date.now(),
  maxAgeMs = DEFAULT_MAX_AGE_MS,
  maxFiles = DEFAULT_MAX_FILES,
  tailBytes = DEFAULT_TAIL_BYTES,
} = {}) {
  const dir = brainDir || resolveBrainDir({ env, home });
  if (!dir || !existsSync(dir)) return '';

  const numPid = Number(pid);
  const numWid = Number(windowId);
  const query = {
    tool: String(tool || '').trim(),
    session: String(session || '').trim(),
    pid: Number.isInteger(numPid) && numPid > 0 ? numPid : null,
    windowId: Number.isInteger(numWid) && numWid > 0 ? numWid : null,
    app: String(app || '').trim(),
  };

  if (!query.tool && !query.session && !query.pid && !query.windowId && !query.app) {
    return '';
  }

  let candidates = [];
  try {
    const dirStat = statSync(dir);
    const cachedDir = dirIndexCache.get(dir);
    const indexFresh =
      cachedDir &&
      cachedDir.dirMtimeMs === dirStat.mtimeMs &&
      now - cachedDir.scannedAt >= 0 &&
      now - cachedDir.scannedAt < DIR_INDEX_TTL_MS &&
      cachedDir.maxAgeMs >= maxAgeMs;

    if (indexFresh) {
      // Fast path: only re-stat the few recently active transcript files instead of scanning all O(N) directories.
      for (const item of cachedDir.recent) {
        try {
          const st = statSync(item.transcriptPath);
          if (!st.isFile() || st.size <= 0) continue;
          const mtimeAgeMs = Math.max(0, now - st.mtimeMs);
          if (mtimeAgeMs > maxAgeMs) continue;
          candidates.push({
            conversationId: item.conversationId,
            transcriptPath: item.transcriptPath,
            size: st.size,
            mtimeMs: st.mtimeMs,
          });
        } catch {
          // Skip disappeared file.
        }
      }
    } else {
      const entries = readdirSync(dir, { withFileTypes: true });
      const recent = [];
      for (const ent of entries) {
        if (!ent.isDirectory() || !CONV_DIR_RE.test(ent.name)) continue;
        const transcriptPath = join(dir, ent.name, '.system_generated', 'logs', 'transcript.jsonl');
        try {
          const st = statSync(transcriptPath);
          if (!st.isFile() || st.size <= 0) continue;
          const mtimeAgeMs = Math.max(0, now - st.mtimeMs);
          if (mtimeAgeMs <= Math.max(maxAgeMs, DEFAULT_MAX_AGE_MS * 2)) {
            recent.push({ conversationId: ent.name, transcriptPath, mtimeMs: st.mtimeMs });
          }
          if (mtimeAgeMs > maxAgeMs) continue;
          candidates.push({
            conversationId: ent.name,
            transcriptPath,
            size: st.size,
            mtimeMs: st.mtimeMs,
          });
        } catch {
          // Missing or unreadable transcript file; skip.
        }
      }
      recent.sort((a, b) => b.mtimeMs - a.mtimeMs);
      if (dirIndexCache.size >= MAX_DIR_INDEX_CACHE && !dirIndexCache.has(dir)) {
        const oldestDir = dirIndexCache.keys().next().value;
        if (oldestDir !== undefined) dirIndexCache.delete(oldestDir);
      }
      dirIndexCache.set(dir, {
        dirMtimeMs: dirStat.mtimeMs,
        scannedAt: now,
        maxAgeMs,
        recent: recent.slice(0, Math.max(16, maxFiles * 2)),
      });
    }
  } catch {
    return '';
  }

  if (candidates.length === 0) return '';

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  candidates = candidates.slice(0, Math.max(1, maxFiles));

  const perConversationBest = [];

  for (const cand of candidates) {
    let events;
    try {
      events = getCachedTailEvents(cand, tailBytes);
    } catch {
      continue;
    }

    let bestForConv = null;
    for (const ev of events) {
      const ageMs = Math.max(0, now - ev.eventTs);

      for (let j = ev.calls.length - 1; j >= 0; j -= 1) {
        const score = scoreToolCallMatch(ev.calls[j], query, ageMs);
        if (score <= 0) continue;
        if (
          !bestForConv ||
          score > bestForConv.score ||
          (score === bestForConv.score && ev.eventTs > bestForConv.eventTs)
        ) {
          bestForConv = {
            conversationId: cand.conversationId,
            score,
            eventTs: ev.eventTs,
          };
        }
      }
    }

    if (bestForConv) {
      perConversationBest.push(bestForConv);
    }
  }

  if (perConversationBest.length === 0) return '';

  perConversationBest.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.eventTs - a.eventTs;
  });

  const top = perConversationBest[0];
  const second = perConversationBest[1];

  // Fail closed on low-confidence tool-only ties across two active chats.
  if (second && second.score === top.score && top.score < 150 && Math.abs(top.eventTs - second.eventTs) < 2_000) {
    return '';
  }

  return top.conversationId;
}

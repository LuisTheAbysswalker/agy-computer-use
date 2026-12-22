// Human-in-the-Loop Coop coordinator, sensitive action guardrails & screen annotation state (`src/sidecar/coop.mjs`).

import { randomBytes } from 'node:crypto';
import { CuaError } from '../cua/bridge.mjs';
import { isForegroundToolCall } from '../pip/runtime-bridge.mjs';
import {
  GUARDED_SENSITIVE_TOOLS,
  PACKED_RECORDING_WRITE_ACTIONS,
  WRITE_OR_INTERACTIVE_TOOLS,
  classifyGuardrailAction,
  detectDestructiveHotkey,
  isWriteOrInteractiveTool,
  matchProtectedApp,
  matchSensitiveKeyword,
  normalizeKeyToken,
} from '../shared/guardrail-rules.mjs';
import { DEFAULT_SETTINGS } from '../shared/settings.mjs';

export {
  GUARDED_SENSITIVE_TOOLS,
  PACKED_RECORDING_WRITE_ACTIONS,
  WRITE_OR_INTERACTIVE_TOOLS,
  classifyGuardrailAction,
  detectDestructiveHotkey,
  isWriteOrInteractiveTool,
  matchProtectedApp,
  matchSensitiveKeyword,
  normalizeKeyToken,
};

export const DEFAULT_PAUSE_WAIT_TIMEOUT_MS = 120_000;
export const DEFAULT_MAIN_DISPLAY_IDLE_MS = 2_500;
export const DEFAULT_ANNOTATION_DURATION_MS = 8_000;
export const ACTION_BUBBLE_DURATION_MS = 1_800;
export const MIN_ANNOTATION_DURATION_MS = 1_000;
export const MAX_ANNOTATION_DURATION_MS = 60_000;
export const MAX_ANNOTATIONS = 12;
export const MAX_TAKEOVER_LOG = 24;
export const DEFAULT_GUIDED_STEP_TIMEOUT_SEC = 45;
export const MIN_GUIDED_STEP_TIMEOUT_SEC = 5;
export const MAX_GUIDED_STEP_TIMEOUT_SEC = 120;
export const DEFAULT_GUIDED_STEP_POLL_MS = 1_000;
export const PENDING_AGENT_NOTE_TTL_MS = 10 * 60_000;

const MAX_PAUSE_WAITERS = 32;
const MAX_GUARDRAIL_QUEUE = 16;
const MAX_SESSION_WHITELIST = 128;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/g;
const VALID_ANNOTATION_TYPES = new Set(['box', 'arrow', 'dot', 'label']);
const VALID_GUARDRAIL_DECISIONS = new Set(['allow_once', 'allow_session', 'deny']);
const VALID_GUIDED_STEP_ACTIONS = new Set(['next', 'skip', 'cancel']);
const VALID_TAKEOVER_LOG_ACTIONS = new Set([
  'click',
  'double_click',
  'right_click',
  'drag',
  'scroll',
  'type_text',
  'press_key',
  'hotkey',
]);

function cleanText(raw, maxLen = 160) {
  if (typeof raw !== 'string') return '';
  return raw.replace(CONTROL_CHAR_RE, ' ').trim().slice(0, maxLen);
}

export function clampAnnotationDurationMs(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_ANNOTATION_DURATION_MS;
  return Math.max(MIN_ANNOTATION_DURATION_MS, Math.min(MAX_ANNOTATION_DURATION_MS, Math.round(n)));
}

/**
 * Validate and normalize annotation items (1..12).
 * When `windowBounds` is provided (and item.coordSpace !== 'screen'), coordinates are interpreted in
 * `cua-driver`'s window-local screenshot-pixel space (`screenshotSize`, falling back to `windowBounds`
 * 1:1 when unavailable) and mapped cleanly to macOS global logical points (`x/y/width/height/toX/toY`)
 * for Swift while preserving normalized `rx/ry/rw/rh/toRx/toRy` (0..1) for UI fallback overlays.
 */
export function normalizeAnnotations(rawAnnotations, { windowBounds = null, screenshotSize = null } = {}) {
  if (!Array.isArray(rawAnnotations) || rawAnnotations.length === 0) {
    throw new CuaError('INVALID_ARGUMENT', 'annotations must be a non-empty array (1..12 items)');
  }
  if (rawAnnotations.length > MAX_ANNOTATIONS) {
    throw new CuaError('INVALID_ARGUMENT', `annotations exceeds maximum of ${MAX_ANNOTATIONS} items`);
  }

  const hasBounds =
    windowBounds &&
    Number.isFinite(Number(windowBounds.x)) &&
    Number.isFinite(Number(windowBounds.y)) &&
    Number.isFinite(Number(windowBounds.width)) &&
    Number.isFinite(Number(windowBounds.height)) &&
    Number(windowBounds.width) > 0 &&
    Number(windowBounds.height) > 0;
  const bx = hasBounds ? Number(windowBounds.x) : 0;
  const by = hasBounds ? Number(windowBounds.y) : 0;
  const bw = hasBounds ? Number(windowBounds.width) : 0;
  const bh = hasBounds ? Number(windowBounds.height) : 0;

  const hasShotSize =
    screenshotSize &&
    Number.isFinite(Number(screenshotSize.width)) &&
    Number.isFinite(Number(screenshotSize.height)) &&
    Number(screenshotSize.width) > 0 &&
    Number(screenshotSize.height) > 0;
  const srcW = hasShotSize ? Number(screenshotSize.width) : bw;
  const srcH = hasShotSize ? Number(screenshotSize.height) : bh;
  const scaleX = hasBounds && srcW > 0 ? bw / srcW : 1;
  const scaleY = hasBounds && srcH > 0 ? bh / srcH : 1;

  const out = [];
  for (let i = 0; i < rawAnnotations.length; i += 1) {
    const raw = rawAnnotations[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new CuaError('INVALID_ARGUMENT', `annotations[${i}] must be an object`);
    }
    const type = String(raw.type || '').trim().toLowerCase();
    if (!VALID_ANNOTATION_TYPES.has(type)) {
      throw new CuaError('INVALID_ARGUMENT', `annotations[${i}].type must be one of box, arrow, dot, label`);
    }
    const rawX = Number(raw.x);
    const rawY = Number(raw.y);
    if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) {
      throw new CuaError('INVALID_ARGUMENT', `annotations[${i}] requires finite numeric x and y`);
    }

    const isScreenSpace = raw.coordSpace === 'screen' || !hasBounds;
    const x = Math.round((isScreenSpace ? rawX : bx + rawX * scaleX) * 10) / 10;
    const y = Math.round((isScreenSpace ? rawY : by + rawY * scaleY) * 10) / 10;

    const item = { type, x, y };

    let rawW = null;
    if (raw.width !== undefined && raw.width !== null && raw.width !== '') {
      const w = Number(raw.width);
      if (!Number.isFinite(w) || w <= 0) {
        throw new CuaError('INVALID_ARGUMENT', `annotations[${i}].width must be a positive number`);
      }
      rawW = w;
      item.width = Math.round((isScreenSpace ? w : w * scaleX) * 10) / 10;
    } else if (type === 'box') {
      rawW = 80;
      item.width = Math.round((isScreenSpace ? 80 : 80 * scaleX) * 10) / 10;
    }

    let rawH = null;
    if (raw.height !== undefined && raw.height !== null && raw.height !== '') {
      const h = Number(raw.height);
      if (!Number.isFinite(h) || h <= 0) {
        throw new CuaError('INVALID_ARGUMENT', `annotations[${i}].height must be a positive number`);
      }
      rawH = h;
      item.height = Math.round((isScreenSpace ? h : h * scaleY) * 10) / 10;
    } else if (type === 'box') {
      rawH = 40;
      item.height = Math.round((isScreenSpace ? 40 : 40 * scaleY) * 10) / 10;
    }

    const rawToX = raw.toX ?? raw.to_x;
    const rawToY = raw.toY ?? raw.to_y;
    let parsedToX = null;
    let parsedToY = null;
    if (
      (rawToX !== undefined && rawToX !== null && rawToX !== '') ||
      (rawToY !== undefined && rawToY !== null && rawToY !== '')
    ) {
      const tx = Number(rawToX);
      const ty = Number(rawToY);
      if (!Number.isFinite(tx) || !Number.isFinite(ty)) {
        throw new CuaError('INVALID_ARGUMENT', `annotations[${i}].toX and toY must be finite numbers`);
      }
      parsedToX = tx;
      parsedToY = ty;
      item.toX = Math.round((isScreenSpace ? tx : bx + tx * scaleX) * 10) / 10;
      item.toY = Math.round((isScreenSpace ? ty : by + ty * scaleY) * 10) / 10;
    } else if (type === 'arrow') {
      item.toX = Math.round((x + 48) * 10) / 10;
      item.toY = y;
    }

    const label = cleanText(raw.label, 160);
    if (label) item.label = label;

    const color = cleanText(raw.color, 32);
    if (color) item.color = color;

    if (raw.step !== undefined && raw.step !== null && raw.step !== '') {
      const step = Number(raw.step);
      if (Number.isInteger(step) && step >= 1 && step <= 99) {
        item.step = step;
      }
    }

    if (hasBounds) {
      const nx = isScreenSpace ? (rawX - bx) / bw : rawX / srcW;
      const ny = isScreenSpace ? (rawY - by) / bh : rawY / srcH;
      item.rx = Math.round(Math.max(0, Math.min(1, nx)) * 10000) / 10000;
      item.ry = Math.round(Math.max(0, Math.min(1, ny)) * 10000) / 10000;
      if (rawW !== null) {
        const nw = isScreenSpace ? rawW / bw : rawW / srcW;
        item.rw = Math.round(Math.max(0, Math.min(1, nw)) * 10000) / 10000;
      }
      if (rawH !== null) {
        const nh = isScreenSpace ? rawH / bh : rawH / srcH;
        item.rh = Math.round(Math.max(0, Math.min(1, nh)) * 10000) / 10000;
      }
      if (item.toX !== undefined && item.toY !== undefined) {
        const toNx =
          parsedToX !== null && !isScreenSpace ? parsedToX / srcW : (item.toX - bx) / bw;
        const toNy =
          parsedToY !== null && !isScreenSpace ? parsedToY / srcH : (item.toY - by) / bh;
        item.toRx = Math.round(Math.max(0, Math.min(1, toNx)) * 10000) / 10000;
        item.toRy = Math.round(Math.max(0, Math.min(1, toNy)) * 10000) / 10000;
      }
    }

    out.push(item);
  }
  return out;
}

export function formatActionBubbleLabel(toolName, args = {}) {
  const cleanTool = String(toolName || '').trim();
  if (cleanTool === 'hotkey') {
    const keys = Array.isArray(args?.keys) ? args.keys.join('+') : '';
    return keys ? `Hotkey: ${keys}` : 'Hotkey';
  }
  if (cleanTool === 'press_key') {
    const key = typeof args?.key === 'string' ? args.key.trim() : '';
    return key ? `Key: ${key}` : 'Press key';
  }
  if (cleanTool === 'type_text' || cleanTool === 'browser_type') {
    return 'Typing text…';
  }
  if (cleanTool === 'click' || cleanTool === 'browser_click') {
    const target = cleanText(args?.name || args?.role, 32);
    return target ? `Click: ${target}` : 'Click';
  }
  if (cleanTool === 'double_click') return 'Double click';
  if (cleanTool === 'right_click') return 'Right click';
  if (cleanTool === 'scroll') {
    const dir = cleanText(args?.direction, 12);
    return dir ? `Scroll ${dir}` : 'Scroll';
  }
  if (cleanTool === 'drag') return 'Drag';
  if (cleanTool === 'apps') {
    if (typeof args?.launch === 'string' && args.launch.trim()) {
      return `Launch: ${cleanText(args.launch, 32)}`;
    }
    if (Number.isInteger(Number(args?.select)) && Number(args.select) > 0) {
      return `Select app #${Number(args.select)}`;
    }
    return 'Apps';
  }
  if (cleanTool === 'computer') {
    if (args?.stop === true) return 'Stop session';
    const actions = Array.isArray(args?.actions) ? args.actions : [];
    if (actions.length === 1 && actions[0] && typeof actions[0] === 'object') {
      const act = actions[0];
      if (act.click) {
        const target = cleanText(act.click.name || '', 32);
        return target ? `Click: ${target}` : 'Click';
      }
      if (act.double_click) return 'Double click';
      if (act.right_click) return 'Right click';
      if (act.drag) return 'Drag';
      if (act.scroll) {
        const dir = cleanText(act.scroll.direction, 12);
        return dir ? `Scroll ${dir}` : 'Scroll';
      }
      if (act.type || act.insert) return 'Typing text…';
      if (act.set) return 'Set value';
      if (typeof act.key === 'string' && act.key.trim()) return `Key: ${cleanText(act.key, 20)}`;
      if (typeof act.shortcut === 'string' && act.shortcut.trim()) {
        return `Shortcut: ${cleanText(act.shortcut, 20)}`;
      }
    }
    if (actions.length > 0) return `Run ${actions.length} actions`;
    return 'Observe window';
  }
  if (cleanTool === 'browser' && typeof args?.action === 'string' && args.action.trim()) {
    return formatActionBubbleLabel(args.action, args.arguments || {});
  }
  if (cleanTool === 'run_steps') {
    const n = Array.isArray(args?.steps) ? args.steps.length : 0;
    return n > 0 ? `Run ${n} steps` : 'Run steps';
  }
  return cleanTool || 'Action';
}

export function formatTakeoverSummaryText(items = [], userNote = '') {
  const cleanNote = cleanText(userNote, 180);
  const safeItems = Array.isArray(items) ? items : [];
  if (safeItems.length === 0) {
    return cleanNote || 'User handed control back to Agent';
  }

  const latest = safeItems[safeItems.length - 1] || {};
  const app = cleanText(latest.app || '', 48);
  const counts = new Map();
  let typedChars = 0;
  const hotkeys = [];

  for (const item of safeItems) {
    const act = String(item?.action || '').trim();
    if (!act) continue;
    counts.set(act, (counts.get(act) || 0) + 1);
    if (act === 'type_text') {
      const n = Number(item.charCount);
      if (Number.isFinite(n) && n > 0) typedChars += Math.round(n);
    } else if (act === 'hotkey' && Array.isArray(item.keys) && item.keys.length > 0 && hotkeys.length < 3) {
      hotkeys.push(item.keys.join('+'));
    }
  }

  const parts = [];
  for (const [act, count] of counts.entries()) {
    if (act === 'type_text') {
      parts.push(typedChars > 0 ? `type_text(${typedChars} chars)` : `type_text x${count}`);
    } else if (act === 'hotkey' && hotkeys.length > 0) {
      parts.push(`hotkey(${hotkeys.join(', ')})`);
    } else {
      parts.push(count > 1 ? `${act} x${count}` : act);
    }
  }

  const targetPart = app ? ` on ${app}` : '';
  const summary = `User performed ${safeItems.length} takeover action(s)${targetPart}: ${parts.join(', ')}`;
  const combined = cleanNote ? `${summary}. User note: ${cleanNote}` : summary;
  return cleanText(combined, 240);
}

export function createCoopCoordinator({
  settingsStore,
  onEvent = null,
  onSyncCoopConfig = null,
  onGuardrailRequested = null,
  onGuardrailAudited = null,
  onCoopAttention = null,
  onActionAnnotate = null,
  onClearAnnotations = null,
  hasActiveAgentRun = null,
  pauseWaitTimeoutMs = DEFAULT_PAUSE_WAIT_TIMEOUT_MS,
  mainDisplayIdleMs = DEFAULT_MAIN_DISPLAY_IDLE_MS,
  guardrailTimeoutOverrideMs = null,
  guidedStepPollIntervalMs = DEFAULT_GUIDED_STEP_POLL_MS,
  guidedStepTimeoutOverrideMs = null,
  pendingAgentNoteTtlMs = PENDING_AGENT_NOTE_TTL_MS,
  nowFn = () => Date.now(),
} = {}) {
  const safePauseTimeoutMs =
    Number.isFinite(Number(pauseWaitTimeoutMs)) && Number(pauseWaitTimeoutMs) > 0
      ? Number(pauseWaitTimeoutMs)
      : DEFAULT_PAUSE_WAIT_TIMEOUT_MS;
  const safeMainDisplayIdleMs =
    Number.isFinite(Number(mainDisplayIdleMs)) && Number(mainDisplayIdleMs) > 0
      ? Number(mainDisplayIdleMs)
      : DEFAULT_MAIN_DISPLAY_IDLE_MS;
  const overrideGuardrailMs =
    guardrailTimeoutOverrideMs !== null &&
    guardrailTimeoutOverrideMs !== undefined &&
    Number.isFinite(Number(guardrailTimeoutOverrideMs)) &&
    Number(guardrailTimeoutOverrideMs) > 0
      ? Number(guardrailTimeoutOverrideMs)
      : null;
  const safeGuidedPollMs =
    Number.isFinite(Number(guidedStepPollIntervalMs)) && Number(guidedStepPollIntervalMs) >= 20
      ? Math.round(Number(guidedStepPollIntervalMs))
      : DEFAULT_GUIDED_STEP_POLL_MS;
  const overrideGuidedTimeoutMs =
    guidedStepTimeoutOverrideMs !== null &&
    guidedStepTimeoutOverrideMs !== undefined &&
    Number.isFinite(Number(guidedStepTimeoutOverrideMs)) &&
    Number(guidedStepTimeoutOverrideMs) > 0
      ? Number(guidedStepTimeoutOverrideMs)
      : null;
  const safePendingNoteTtlMs =
    Number.isFinite(Number(pendingAgentNoteTtlMs)) && Number(pendingAgentNoteTtlMs) > 0
      ? Number(pendingAgentNoteTtlMs)
      : PENDING_AGENT_NOTE_TTL_MS;

  let destroyed = false;
  let paused = false;
  let pauseReason = '';
  let pausedAt = 0;
  let pauseNote = '';
  const GLOBAL_PENDING_NOTE_KEY = '__global__';
  const MAX_PENDING_NOTE_SCOPES = 32;
  const pendingAgentNotes = new Map(); // scopeKey -> { note, ts }

  let mainDisplayActionActive = false;
  let lastMainDisplayActionAt = 0;
  let mainDisplayTimer = null;

  let globalMonitorAvailable = null;

  const pauseWaiters = new Set(); // { resolve, timer, cleanupSignal, scopeKey }
  const guardrailQueue = []; // [{ id, ..., resolve, timer, cleanupSignal }]
  const sessionWhitelist = new Map(); // `${scopeKey}:${signature}` -> ts

  let activeAnnotations = null;
  let annotationTimer = null;

  let activeGuidedStep = null;
  let watchdogAlert = null;
  const takeoverLog = []; // bounded ring buffer (MAX_TAKEOVER_LOG), strictly privacy-safe (no typed text)

  function emit(type, payload) {
    if (destroyed || typeof onEvent !== 'function') return;
    try {
      onEvent(type, payload, { adminOnly: true });
    } catch {
      // Never crash coordinator on broadcast error.
    }
  }

  function syncHelperConfig() {
    if (destroyed || typeof onSyncCoopConfig !== 'function') return;
    const s = settingsStore?.get?.() || DEFAULT_SETTINGS;
    try {
      onSyncCoopConfig({
        doubleEscPause: s.doubleEscPause !== false,
        humanOverrideOnMouseMove: s.humanOverrideOnMouseMove === true,
        mainDisplayActionActive,
      });
    } catch {
      // Non-fatal helper sync error.
    }
  }

  function formatPublicGuardrail(entry) {
    if (!entry) return null;
    return {
      id: entry.id,
      tool: entry.tool,
      category: entry.category,
      signature: entry.signature,
      summary: entry.summary,
      app: entry.app,
      pid: entry.pid,
      windowId: entry.windowId,
      conversationId: entry.conversationId,
      createdAt: entry.createdAt,
      expiresAt: entry.expiresAt,
      timeoutSec: entry.timeoutSec,
      queueLength: guardrailQueue.length,
    };
  }

  function formatPublicGuidedStep(entry) {
    if (!entry) return null;
    return {
      id: entry.id,
      step: entry.step,
      totalSteps: entry.totalSteps,
      instruction: entry.instruction,
      pid: entry.pid,
      windowId: entry.windowId,
      conversationId: entry.conversationId,
      detectWindowChange: entry.detectWindowChange,
      createdAt: entry.createdAt,
      expiresAt: entry.expiresAt,
      timeoutSec: entry.timeoutSec,
    };
  }

  function getTakeoverSummary() {
    if (takeoverLog.length === 0) return null;
    const latest = takeoverLog[takeoverLog.length - 1];
    return {
      count: takeoverLog.length,
      lastActionAt: latest.ts,
      app: latest.app || '',
      pid: latest.pid || null,
      windowId: latest.windowId || null,
      items: takeoverLog.map((item) => ({
        ...item,
        ...(Array.isArray(item.keys) ? { keys: [...item.keys] } : {}),
        ...(Array.isArray(item.modifiers) ? { modifiers: [...item.modifiers] } : {}),
      })),
    };
  }

  function pruneExpiredPendingAgentNotes(now = Number(nowFn())) {
    for (const [k, entry] of pendingAgentNotes.entries()) {
      if (!entry?.note || (entry.ts > 0 && now - entry.ts > safePendingNoteTtlMs)) {
        pendingAgentNotes.delete(k);
      }
    }
  }

  function getActivePendingAgentNote(scopeKey = '', now = Number(nowFn())) {
    pruneExpiredPendingAgentNotes(now);
    const cleanScope = cleanText(scopeKey, 128);
    if (cleanScope) {
      const exact = pendingAgentNotes.get(cleanScope);
      if (exact?.note) return exact.note;
      return pendingAgentNotes.get(GLOBAL_PENDING_NOTE_KEY)?.note || '';
    }
    // Unscoped global state MUST ONLY return unscoped global notes — never leak a conversation-scoped note!
    return pendingAgentNotes.get(GLOBAL_PENDING_NOTE_KEY)?.note || '';
  }

  function storePendingAgentNote(note, scopeKey = '') {
    const clean = cleanText(note, 400);
    if (!clean) return;
    const now = Number(nowFn());
    pruneExpiredPendingAgentNotes(now);
    const key = cleanText(scopeKey, 128) || GLOBAL_PENDING_NOTE_KEY;
    const existing = pendingAgentNotes.get(key)?.note || '';
    let nextNote = clean;
    if (existing && existing !== clean) {
      const joined = `${existing} | ${clean}`;
      nextNote = joined.length <= 400 ? joined : clean;
    }
    pendingAgentNotes.delete(key);
    pendingAgentNotes.set(key, { note: nextNote, ts: now });
    while (pendingAgentNotes.size > MAX_PENDING_NOTE_SCOPES) {
      const oldestKey = pendingAgentNotes.keys().next().value;
      if (oldestKey === undefined) break;
      pendingAgentNotes.delete(oldestKey);
    }
  }

  function consumePendingAgentNote(scopeKey = '') {
    const now = Number(nowFn());
    pruneExpiredPendingAgentNotes(now);
    const cleanScope = cleanText(scopeKey, 128);
    if (cleanScope) {
      const exact = pendingAgentNotes.get(cleanScope);
      if (exact?.note) {
        pendingAgentNotes.delete(cleanScope);
        return exact.note;
      }
      // Unscoped global note (explicitly submitted without a conversationId) may be consumed once.
      const globalEntry = pendingAgentNotes.get(GLOBAL_PENDING_NOTE_KEY);
      if (globalEntry?.note) {
        pendingAgentNotes.delete(GLOBAL_PENDING_NOTE_KEY);
        return globalEntry.note;
      }
      return '';
    }
    // Unscoped preflight MUST ONLY consume unscoped global note — never steal another conversation's note!
    const globalEntry = pendingAgentNotes.get(GLOBAL_PENDING_NOTE_KEY);
    if (globalEntry?.note) {
      pendingAgentNotes.delete(GLOBAL_PENDING_NOTE_KEY);
      return globalEntry.note;
    }
    return '';
  }

  function notifyAttentionSurface(payload) {
    const cb = typeof onCoopAttention === 'function' ? onCoopAttention : onGuardrailRequested;
    if (typeof cb !== 'function' || destroyed) return;
    const normalized =
      payload && typeof payload === 'object'
        ? {
            ...payload,
            conversationId: cleanText(payload.conversationId || payload.item?.conversationId || '', 128),
          }
        : payload;
    try {
      void Promise.resolve(cb(normalized)).catch(() => {});
    } catch {
      // Best-effort non-activating PiP surface wake.
    }
  }

  function getState() {
    return {
      paused,
      reason: pauseReason,
      pausedAt,
      note: pauseNote,
      pendingAgentNote: getActivePendingAgentNote(),
      mainDisplayActionActive,
      globalMonitorAvailable,
      pendingGuardrail: formatPublicGuardrail(guardrailQueue[0] || null),
      activeAnnotations: activeAnnotations
        ? {
            ...activeAnnotations,
            annotations: activeAnnotations.annotations.map((item) => ({ ...item })),
          }
        : null,
      guidedStep: formatPublicGuidedStep(activeGuidedStep),
      watchdogAlert: watchdogAlert ? { ...watchdogAlert } : null,
      takeoverSummary: getTakeoverSummary(),
    };
  }

  function broadcastCoopState() {
    emit('coop', getState());
  }

  function clearMainDisplayActionTimer() {
    if (mainDisplayTimer) {
      clearTimeout(mainDisplayTimer);
      mainDisplayTimer = null;
    }
  }

  function setMainDisplayActionActive(active) {
    const next = Boolean(active);
    clearMainDisplayActionTimer();
    const changed = mainDisplayActionActive !== next;
    mainDisplayActionActive = next;
    if (next) {
      lastMainDisplayActionAt = Date.now();
      mainDisplayTimer = setTimeout(() => {
        mainDisplayTimer = null;
        if (destroyed) return;
        mainDisplayActionActive = false;
        syncHelperConfig();
      }, safeMainDisplayIdleMs);
      mainDisplayTimer.unref?.();
    }
    if (changed || next) {
      syncHelperConfig();
    }
  }

  function clearAnnotationTimer() {
    if (annotationTimer) {
      clearTimeout(annotationTimer);
      annotationTimer = null;
    }
  }

  function setAnnotations({
    annotations = [],
    pid = null,
    windowId = null,
    displayId = null,
    windowBounds = null,
    durationMs = DEFAULT_ANNOTATION_DURATION_MS,
    mode = 'ui-fallback',
  } = {}) {
    clearAnnotationTimer();
    const clampedDuration = clampAnnotationDurationMs(durationMs);
    const now = Date.now();
    activeAnnotations = {
      annotations: annotations.map((item) => ({ ...item })),
      pid: Number.isInteger(Number(pid)) && Number(pid) > 0 ? Number(pid) : null,
      windowId: Number.isInteger(Number(windowId)) && Number(windowId) > 0 ? Number(windowId) : null,
      displayId: Number.isInteger(Number(displayId)) && Number(displayId) > 0 ? Number(displayId) : null,
      windowBounds: windowBounds ? { ...windowBounds } : null,
      mode: String(mode || 'ui-fallback'),
      durationMs: clampedDuration,
      createdAt: now,
      expiresAt: now + clampedDuration,
    };

    annotationTimer = setTimeout(() => {
      annotationTimer = null;
      if (destroyed || !activeAnnotations) return;
      activeAnnotations = null;
      emit('annotations', { active: false, action: 'clear', cleared: true, reason: 'timeout', annotations: [] });
      broadcastCoopState();
    }, clampedDuration);
    annotationTimer.unref?.();

    emit('annotations', {
      active: true,
      action: 'show',
      cleared: false,
      ...activeAnnotations,
      annotations: activeAnnotations.annotations.map((item) => ({ ...item })),
    });
    broadcastCoopState();
    return activeAnnotations;
  }

  function clearAnnotations({ reason = 'cmd', skipHelper = false } = {}) {
    clearAnnotationTimer();
    const hadActive = Boolean(activeAnnotations);
    activeAnnotations = null;
    if (!skipHelper && typeof onClearAnnotations === 'function') {
      try {
        onClearAnnotations();
      } catch {
        // Ignore helper clear failure.
      }
    }
    if (hadActive || reason === 'cmd' || reason === 'esc') {
      emit('annotations', {
        active: false,
        action: 'clear',
        cleared: true,
        reason: String(reason || 'cmd'),
        annotations: [],
      });
      broadcastCoopState();
    }
    return { cleared: true, hadActive };
  }

  function rememberSessionWhitelist(key) {
    if (!key) return;
    if (sessionWhitelist.has(key)) sessionWhitelist.delete(key);
    sessionWhitelist.set(key, Date.now());
    while (sessionWhitelist.size > MAX_SESSION_WHITELIST) {
      const oldest = sessionWhitelist.keys().next().value;
      if (oldest === undefined) break;
      sessionWhitelist.delete(oldest);
    }
  }

  function settleGuardrailEntry(entry, outcome, broadcastAction = 'resolved') {
    const idx = guardrailQueue.indexOf(entry);
    if (idx !== -1) {
      guardrailQueue.splice(idx, 1);
    }
    clearTimeout(entry.timer);
    entry.cleanupSignal?.();
    entry.resolve(outcome);

    const nextPending = formatPublicGuardrail(guardrailQueue[0] || null);
    emit('guardrail', {
      action: broadcastAction,
      id: entry.id,
      decision: outcome.decision || outcome.code || 'deny',
      cleared: !nextPending,
      pendingGuardrail: nextPending,
      pending: nextPending,
    });
    broadcastCoopState();
  }

  function pause({ reason = 'manual', note = '', pid = null, windowId = null, app = '', conversationId = '' } = {}) {
    if (destroyed) return getState();
    const wasPaused = paused;
    const cleanReason = cleanText(reason, 64) || 'manual';
    const cleanNote = cleanText(note, 240);
    paused = true;
    pauseReason = cleanReason;
    pausedAt = Date.now();
    pauseNote = cleanNote;
    setMainDisplayActionActive(false);
    if (cleanReason === 'double_esc') {
      clearAnnotations({ reason: 'esc', skipHelper: true });
    }
    broadcastCoopState();
    if (!wasPaused) {
      notifyAttentionSurface({
        kind: 'paused',
        reason: cleanReason,
        pid: Number.isInteger(Number(pid)) && Number(pid) > 0 ? Number(pid) : null,
        windowId: Number.isInteger(Number(windowId)) && Number(windowId) > 0 ? Number(windowId) : null,
        app: cleanText(app || '', 96),
        conversationId: cleanText(conversationId || '', 128),
        item: { reason: cleanReason, pausedAt, conversationId: cleanText(conversationId || '', 128) },
      });
    }
    return getState();
  }

  function resume({ note = '', abort = false, conversationId = '' } = {}) {
    if (destroyed) return getState();
    const cleanNote = cleanText(note, 400);
    const cleanConv = cleanText(conversationId, 128);
    const shouldAbort = Boolean(abort);
    paused = false;
    pauseReason = '';
    pausedAt = 0;
    pauseNote = cleanNote;

    const waiters = [...pauseWaiters];
    pauseWaiters.clear();
    if (shouldAbort) {
      if (cleanConv) {
        pendingAgentNotes.delete(cleanConv);
      } else {
        pendingAgentNotes.clear();
      }
    }

    // Decide which paused waiter(s) may receive `cleanNote` so concurrent chats never cross-contaminate.
    let noteTargetWaiters = new Set();
    if (!shouldAbort && cleanNote && waiters.length > 0) {
      if (cleanConv) {
        for (const w of waiters) {
          if (w.scopeKey === cleanConv) noteTargetWaiters.add(w);
        }
      } else {
        const distinctScopes = new Set(waiters.map((w) => w.scopeKey || GLOBAL_PENDING_NOTE_KEY));
        if (distinctScopes.size <= 1) {
          noteTargetWaiters = new Set(waiters);
        } else {
          // Multiple distinct conversations waiting on an unscoped global resume: target active attention conv or latest waiter only.
          const preferredScope = cleanText(
            watchdogAlert?.conversationId || activeGuidedStep?.conversationId || guardrailQueue[0]?.conversationId || '',
            128,
          );
          const matchingPreferred = preferredScope
            ? waiters.filter((w) => w.scopeKey === preferredScope)
            : [];
          if (matchingPreferred.length > 0) {
            noteTargetWaiters = new Set(matchingPreferred);
          } else {
            noteTargetWaiters.add(waiters[waiters.length - 1]);
          }
        }
      }
    }

    if (!shouldAbort && cleanNote && noteTargetWaiters.size === 0) {
      storePendingAgentNote(cleanNote, cleanConv);
    }

    for (const w of waiters) {
      clearTimeout(w.timer);
      w.cleanupSignal?.();
      if (shouldAbort) {
        w.resolve({
          allow: false,
          code: 'PAUSED_BY_USER',
          error: cleanNote ? `Action aborted by user: ${cleanNote}` : 'Action aborted by user while paused',
          note: cleanNote,
        });
      } else {
        w.resolve({ allow: true, resumed: true, note: noteTargetWaiters.has(w) ? cleanNote : '' });
      }
    }

    if (shouldAbort && guardrailQueue.length > 0) {
      for (const entry of [...guardrailQueue]) {
        settleGuardrailEntry(
          entry,
          {
            allow: false,
            decision: 'abort',
            code: 'PAUSED_BY_USER',
            error: cleanNote ? `Action aborted by user: ${cleanNote}` : 'Action aborted by user while paused',
            note: cleanNote,
          },
          'aborted',
        );
      }
    }

    broadcastCoopState();
    return getState();
  }

  function waitWhilePaused(signal = null, scopeKey = '') {
    if (!paused) return Promise.resolve({ allow: true, resumed: false, note: '' });
    if (destroyed || pauseWaiters.size >= MAX_PAUSE_WAITERS) {
      return Promise.resolve({
        allow: false,
        code: 'PAUSED_BY_USER',
        error: 'Agent execution is paused by user',
        note: pauseNote,
      });
    }
    if (signal?.aborted) {
      return Promise.resolve({
        allow: false,
        code: 'PAUSED_BY_USER',
        error: 'Preflight request aborted while paused',
        note: pauseNote,
      });
    }

    return new Promise((resolvePromise) => {
      let settled = false;
      const finish = (outcome) => {
        if (settled) return;
        settled = true;
        clearTimeout(waiter.timer);
        waiter.cleanupSignal?.();
        pauseWaiters.delete(waiter);
        resolvePromise(outcome);
      };

      const onAbort = () => {
        finish({
          allow: false,
          code: 'PAUSED_BY_USER',
          error: 'Preflight request disconnected while paused',
          note: pauseNote,
        });
      };

      const timer = setTimeout(() => {
        const currentReason = pauseReason || 'manual';
        finish({
          allow: false,
          code: 'PAUSED_BY_USER',
          error: `Agent remained paused (${currentReason}) past ${Math.round(safePauseTimeoutMs / 1000)}s wait limit. Click Resume in AGY Computer Use PiP/panel to continue.`,
          note: pauseNote,
        });
        // Prevent automatic mouse-override pauses from becoming permanent zombie locks across future turns.
        if (paused && currentReason === 'human_mouse_override' && pauseWaiters.size === 0) {
          paused = false;
          pauseReason = '';
          pausedAt = 0;
          broadcastCoopState();
        }
      }, safePauseTimeoutMs);
      timer.unref?.();

      const waiter = {
        resolve: finish,
        timer,
        scopeKey: cleanText(scopeKey, 128),
        cleanupSignal: () => {
          signal?.removeEventListener?.('abort', onAbort);
        },
      };
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }
      pauseWaiters.add(waiter);
    });
  }

  function requestGuardrailApproval({
    tool,
    classification,
    app = '',
    pid = null,
    windowId = null,
    conversationId = '',
    scopeKey = '__default__',
    timeoutSec = 20,
    signal = null,
  }) {
    if (destroyed || guardrailQueue.length >= MAX_GUARDRAIL_QUEUE) {
      return Promise.resolve({
        allow: false,
        code: 'GUARDRAIL_DENIED',
        error: 'Guardrail approval queue unavailable',
      });
    }
    if (signal?.aborted) {
      return Promise.resolve({
        allow: false,
        code: 'GUARDRAIL_DENIED',
        error: 'Guardrail request aborted',
      });
    }

    const safeTimeoutSec = Math.max(5, Math.min(60, Math.round(Number(timeoutSec) || 20)));
    const effectiveTimeoutMs = overrideGuardrailMs !== null ? overrideGuardrailMs : safeTimeoutSec * 1000;
    const now = Date.now();
    const id = `gr_${now.toString(36)}_${randomBytes(4).toString('hex')}`;

    return new Promise((resolvePromise) => {
      let settled = false;
      const done = (outcome) => {
        if (settled) return;
        settled = true;
        resolvePromise(outcome);
      };

      const entry = {
        id,
        tool,
        category: classification.category,
        signature: classification.signature,
        summary: classification.summary,
        app: cleanText(app, 96),
        pid: Number.isInteger(Number(pid)) && Number(pid) > 0 ? Number(pid) : null,
        windowId: Number.isInteger(Number(windowId)) && Number(windowId) > 0 ? Number(windowId) : null,
        conversationId: cleanText(conversationId, 128),
        scopeKey,
        createdAt: now,
        expiresAt: now + effectiveTimeoutMs,
        timeoutSec: safeTimeoutSec,
        resolve: done,
        timer: null,
        cleanupSignal: null,
      };

      const onAbort = () => {
        settleGuardrailEntry(
          entry,
          {
            allow: false,
            decision: 'aborted',
            code: 'GUARDRAIL_DENIED',
            error: 'Guardrail confirmation aborted by caller disconnect',
          },
          'aborted',
        );
      };

      entry.timer = setTimeout(() => {
        settleGuardrailEntry(
          entry,
          {
            allow: false,
            decision: 'timeout',
            code: 'GUARDRAIL_TIMEOUT',
            error: `Sensitive action (${entry.summary}) timed out after ${safeTimeoutSec}s without user confirmation`,
          },
          'timeout',
        );
      }, effectiveTimeoutMs);
      entry.timer.unref?.();

      entry.cleanupSignal = () => {
        signal?.removeEventListener?.('abort', onAbort);
      };
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      guardrailQueue.push(entry);
      const publicItem = formatPublicGuardrail(entry);
      const nextPending = formatPublicGuardrail(guardrailQueue[0] || null);
      emit('guardrail', {
        action: 'requested',
        item: publicItem,
        cleared: false,
        pendingGuardrail: nextPending,
        pending: nextPending,
      });
      broadcastCoopState();

      if (typeof onGuardrailRequested === 'function') {
        try {
          void Promise.resolve(onGuardrailRequested(publicItem)).catch(() => {});
        } catch {
          // Best-effort PiP surface wake.
        }
      } else if (typeof onCoopAttention === 'function') {
        notifyAttentionSurface({
          kind: 'guardrail',
          pid: publicItem.pid,
          windowId: publicItem.windowId,
          app: publicItem.app,
          conversationId: publicItem.conversationId,
          item: publicItem,
        });
      }
    });
  }

  function resolveGuardrail({ id, decision } = {}) {
    const cleanId = typeof id === 'string' ? id.trim() : '';
    const cleanDecision = typeof decision === 'string' ? decision.trim() : '';
    if (!cleanId) {
      throw new CuaError('INVALID_ARGUMENT', 'guardrail id must be a non-empty string');
    }
    if (!VALID_GUARDRAIL_DECISIONS.has(cleanDecision)) {
      throw new CuaError('INVALID_ARGUMENT', 'decision must be one of allow_once, allow_session, deny');
    }

    const entry = guardrailQueue.find((item) => item.id === cleanId);
    if (!entry) {
      return { found: false, resolved: null, coop: getState() };
    }

    if (cleanDecision === 'allow_session') {
      rememberSessionWhitelist(`${entry.scopeKey}:${entry.signature}`);
    }

    const outcome =
      cleanDecision === 'deny'
        ? {
            allow: false,
            decision: 'deny',
            code: 'GUARDRAIL_DENIED',
            error: `Sensitive action (${entry.summary}) denied by user`,
          }
        : {
            allow: true,
            decision: cleanDecision,
            code: null,
            error: null,
          };

    settleGuardrailEntry(entry, outcome, 'resolved');

    return {
      found: true,
      resolved: {
        id: entry.id,
        decision: cleanDecision,
        tool: entry.tool,
        category: entry.category,
        signature: entry.signature,
      },
      coop: getState(),
    };
  }

  async function preflight({
    tool = '',
    args = {},
    pid = null,
    windowId = null,
    app = '',
    title = '',
    url = '',
    inVirtualDisplay = false,
    foreground = undefined,
    targetDisplayKnown = true,
    conversationId = '',
    session = '',
    signal = null,
  } = {}) {
    const cleanTool = String(tool || '').trim();
    if (!cleanTool) {
      throw new CuaError('INVALID_ARGUMENT', 'tool must be a non-empty string');
    }

    // 1. Atomic Pause Gate (suspends up to 120s waiting for user resume; fail-closed on abort/timeout).
    const noteScopeKey = cleanText(conversationId || session || '', 128);
    let resumeNote = '';
    if (paused) {
      const pauseOutcome = await waitWhilePaused(signal, noteScopeKey);
      if (!pauseOutcome.allow) {
        return {
          allow: false,
          code: pauseOutcome.code || 'PAUSED_BY_USER',
          error: pauseOutcome.error || 'Agent execution paused by user',
          note: pauseOutcome.note || '',
          coop: getState(),
        };
      }
      resumeNote = pauseOutcome.note || '';
      if (paused) {
        return {
          allow: false,
          code: 'PAUSED_BY_USER',
          error: 'Agent was paused again before action resumed',
          note: pauseNote,
          coop: getState(),
        };
      }
    }

    // 2. Sensitive Action Guardrails (fail-closed on timeout / deny / disconnect).
    const settings = settingsStore?.get?.() || DEFAULT_SETTINGS;
    let guardrailResult = null;
    const emitGuardrailAudit = (decision, classification) => {
      if (typeof onGuardrailAudited !== 'function') return;
      try {
        onGuardrailAudited({
          tool: cleanTool,
          app: cleanText(app, 96),
          pid: Number.isInteger(Number(pid)) && Number(pid) > 0 ? Number(pid) : null,
          windowId: Number.isInteger(Number(windowId)) && Number(windowId) > 0 ? Number(windowId) : null,
          category: classification?.category || '',
          summary: classification?.summary || cleanTool,
          decision,
          conversationId: cleanText(conversationId, 128),
          session: cleanText(session, 96),
        });
      } catch {
        // Non-fatal audit hook failure.
      }
    };
    if (settings.guardrailsEnabled !== false) {
      const classification = classifyGuardrailAction({
        tool: cleanTool,
        args,
        app,
        title,
        url,
        protectedApps: settings.guardrailsProtectedApps,
        sensitiveKeywords: settings.guardrailsSensitiveKeywords,
        guardedTools: settings.guardrailsGuardedTools,
      });
      if (classification.highRisk) {
        const scopeKey = cleanText(conversationId, 128) || cleanText(session, 96) || '__default__';
        const whitelistKey = `${scopeKey}:${classification.signature}`;
        if (sessionWhitelist.has(whitelistKey)) {
          guardrailResult = {
            decision: 'allow_session_cached',
            category: classification.category,
            signature: classification.signature,
          };
          emitGuardrailAudit('allow_session_cached', classification);
        } else {
          const decisionOutcome = await requestGuardrailApproval({
            tool: cleanTool,
            classification,
            app,
            pid,
            windowId,
            conversationId,
            scopeKey,
            timeoutSec: settings.guardrailsTimeoutSec,
            signal,
          });
          if (!decisionOutcome.allow) {
            emitGuardrailAudit(decisionOutcome.code === 'GUARDRAIL_TIMEOUT' ? 'timeout' : 'deny', classification);
            return {
              allow: false,
              code: decisionOutcome.code || 'GUARDRAIL_DENIED',
              error: decisionOutcome.error || 'Sensitive action blocked by guardrail',
              note: decisionOutcome.note || resumeNote,
              category: classification.category,
              summary: classification.summary,
              coop: getState(),
            };
          }
          emitGuardrailAudit(decisionOutcome.decision || 'allow_once', classification);
          guardrailResult = {
            decision: decisionOutcome.decision,
            category: classification.category,
            signature: classification.signature,
          };
          // Fail-closed pause re-check: if the user paused (e.g. double-Esc) while the capsule was open
          // and then clicked Allow, never let the action execute while paused.
          if (paused) {
            return {
              allow: false,
              code: 'PAUSED_BY_USER',
              error: 'Agent was paused while awaiting guardrail confirmation',
              note: pauseNote,
              coop: getState(),
            };
          }
        }
      }
    }

    // 3. Allowed post-hooks: foreground main-display human override window + optional single-bubble action annotation.
    // cua-driver operates in background by default without touching the physical mouse, so ONLY arm physical-mouse
    // override when the action explicitly operates in foreground on a confirmed main-display target.
    if (isWriteOrInteractiveTool(cleanTool, args)) {
      const isForeground = typeof foreground === 'boolean' ? foreground : isForegroundToolCall(cleanTool, args);
      if (isForeground && targetDisplayKnown && !inVirtualDisplay) {
        setMainDisplayActionActive(true);
      }
      if (settings.annotateOnAction === true && typeof onActionAnnotate === 'function') {
        try {
          void Promise.resolve(
            onActionAnnotate({
              tool: cleanTool,
              args,
              pid: Number.isInteger(Number(pid)) && Number(pid) > 0 ? Number(pid) : null,
              windowId: Number.isInteger(Number(windowId)) && Number(windowId) > 0 ? Number(windowId) : null,
              app: cleanText(app, 96),
              durationMs: ACTION_BUBBLE_DURATION_MS,
            }),
          ).catch(() => {});
        } catch {
          // Non-fatal optional bubble failure.
        }
      }
    }

    const consumedPendingNote = consumePendingAgentNote(noteScopeKey);
    if (consumedPendingNote) {
      broadcastCoopState();
    }
    const combinedNote =
      resumeNote && consumedPendingNote && resumeNote !== consumedPendingNote
        ? cleanText(`${consumedPendingNote} | ${resumeNote}`, 400)
        : resumeNote || consumedPendingNote || '';

    return {
      allow: true,
      note: combinedNote,
      guardrail: guardrailResult,
      coop: getState(),
    };
  }

  function handleHelperCoopEvent(ev) {
    if (destroyed || !ev || typeof ev !== 'object') return;
    const s = settingsStore?.get?.() || DEFAULT_SETTINGS;
    if (ev.event === 'doubleEscPause') {
      if (s.doubleEscPause === false) return;
      if (activeAnnotations) {
        clearAnnotations({ reason: 'esc', skipHelper: true });
      }
      if (paused) return;
      const agentActive =
        mainDisplayActionActive ||
        pauseWaiters.size > 0 ||
        guardrailQueue.length > 0 ||
        Boolean(activeGuidedStep) ||
        (typeof hasActiveAgentRun === 'function' ? Boolean(hasActiveAgentRun()) : true);
      if (!agentActive) return;
      pause({ reason: 'double_esc' });
      return;
    }
    if (ev.event === 'humanMouseOverride') {
      if (s.humanOverrideOnMouseMove !== true) return;
      const recentlyActiveMainDisplay =
        mainDisplayActionActive ||
        (lastMainDisplayActionAt > 0 && Date.now() - lastMainDisplayActionAt <= safeMainDisplayIdleMs + 500);
      if (!recentlyActiveMainDisplay) return;
      setMainDisplayActionActive(false);
      pause({ reason: 'human_mouse_override' });
      return;
    }
    if (ev.event === 'annotationsCleared') {
      clearAnnotations({ reason: String(ev.reason || 'timeout'), skipHelper: true });
      return;
    }
    if (ev.event === 'globalMonitorStatus') {
      if (typeof ev.available === 'boolean') {
        globalMonitorAvailable = ev.available;
        broadcastCoopState();
      }
    }
  }

  function settleGuidedStepEntry(entry, outcome) {
    if (!entry || entry.settled) return;
    entry.settled = true;
    if (entry.timeoutTimer) {
      clearTimeout(entry.timeoutTimer);
      entry.timeoutTimer = null;
    }
    if (entry.pollTimer) {
      clearTimeout(entry.pollTimer);
      entry.pollTimer = null;
    }
    entry.cleanupSignal?.();
    if (activeGuidedStep === entry) {
      activeGuidedStep = null;
      broadcastCoopState();
    }
    entry.resolve(outcome);
  }

  function extractSnapshotFingerprint(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const revRaw = raw.ui_tree_revision ?? raw.uiTreeRevision ?? raw.revision;
    const rev = Number.isFinite(Number(revRaw)) ? Number(revRaw) : null;
    const title = cleanText(String(raw.window_title ?? raw.title ?? ''), 160);
    const treeText = typeof raw.tree_markdown === 'string'
      ? raw.tree_markdown
      : typeof raw.treeMarkdown === 'string'
        ? raw.treeMarkdown
        : typeof raw.text === 'string'
          ? raw.text
          : '';
    return {
      revision: rev,
      title,
      length: treeText.length,
      text: treeText,
      snippet: treeText.slice(0, 600),
    };
  }

  function waitForUserStep({
    instruction = '',
    pid = null,
    windowId = null,
    step = null,
    totalSteps = null,
    timeoutSec = DEFAULT_GUIDED_STEP_TIMEOUT_SEC,
    detectWindowChange = true,
    conversationId = '',
    signal = null,
    readWindowSnapshot = null,
  } = {}) {
    const cleanInstruction = cleanText(instruction, 200);
    if (!cleanInstruction) {
      throw new CuaError('INVALID_ARGUMENT', 'instruction must be a non-empty string (<= 200 chars)');
    }

    let safeStep = null;
    if (step !== undefined && step !== null && step !== '') {
      const n = Number(step);
      if (!Number.isInteger(n) || n < 1 || n > 20) {
        throw new CuaError('INVALID_ARGUMENT', 'step must be an integer between 1 and 20');
      }
      safeStep = n;
    }

    let safeTotalSteps = null;
    if (totalSteps !== undefined && totalSteps !== null && totalSteps !== '') {
      const n = Number(totalSteps);
      if (!Number.isInteger(n) || n < 1 || n > 20) {
        throw new CuaError('INVALID_ARGUMENT', 'totalSteps must be an integer between 1 and 20');
      }
      safeTotalSteps = n;
    }

    const rawTimeout = timeoutSec === undefined || timeoutSec === null || timeoutSec === ''
      ? DEFAULT_GUIDED_STEP_TIMEOUT_SEC
      : Number(timeoutSec);
    const safeTimeoutSec = Number.isFinite(rawTimeout)
      ? Math.max(MIN_GUIDED_STEP_TIMEOUT_SEC, Math.min(MAX_GUIDED_STEP_TIMEOUT_SEC, Math.round(rawTimeout)))
      : DEFAULT_GUIDED_STEP_TIMEOUT_SEC;
    const effectiveTimeoutMs =
      overrideGuidedTimeoutMs !== null ? overrideGuidedTimeoutMs : safeTimeoutSec * 1000;

    const safePid = Number.isInteger(Number(pid)) && Number(pid) > 0 ? Number(pid) : null;
    const safeWid = Number.isInteger(Number(windowId)) && Number(windowId) > 0 ? Number(windowId) : null;
    const safeDetect = detectWindowChange !== false;
    const cleanConv = cleanText(conversationId, 128);

    if (destroyed) {
      return Promise.resolve({
        ok: false,
        code: 'GUIDED_STEP_CANCELLED',
        outcome: 'cancelled',
        error: 'Sidecar shutting down',
      });
    }
    if (signal?.aborted) {
      return Promise.resolve({
        ok: false,
        code: 'CANCELLED',
        outcome: 'cancelled',
        error: 'Guided step wait aborted by caller',
      });
    }

    // Supersede any lingering active step cleanly so only one step capsule is active at a time.
    if (activeGuidedStep) {
      settleGuidedStepEntry(activeGuidedStep, {
        ok: true,
        id: activeGuidedStep.id,
        outcome: 'superseded',
        action: 'superseded',
        reason: 'superseded',
        elapsedMs: Math.max(0, Date.now() - activeGuidedStep.createdAt),
      });
    }

    const now = Date.now();
    const id = `gs_${now.toString(36)}_${randomBytes(4).toString('hex')}`;

    return new Promise((resolvePromise) => {
      const entry = {
        id,
        step: safeStep,
        totalSteps: safeTotalSteps,
        instruction: cleanInstruction,
        pid: safePid,
        windowId: safeWid,
        conversationId: cleanConv,
        detectWindowChange: safeDetect,
        createdAt: now,
        expiresAt: now + effectiveTimeoutMs,
        timeoutSec: safeTimeoutSec,
        settled: false,
        timeoutTimer: null,
        pollTimer: null,
        cleanupSignal: null,
        resolve: resolvePromise,
      };

      const onAbort = () => {
        settleGuidedStepEntry(entry, {
          ok: false,
          id,
          outcome: 'cancelled',
          code: 'CANCELLED',
          error: 'Guided step wait aborted by caller disconnect',
          elapsedMs: Math.max(0, Date.now() - now),
        });
      };

      entry.timeoutTimer = setTimeout(() => {
        settleGuidedStepEntry(entry, {
          ok: true,
          id,
          outcome: 'timeout',
          elapsedMs: Math.max(0, Date.now() - now),
        });
      }, effectiveTimeoutMs);
      entry.timeoutTimer.unref?.();

      entry.cleanupSignal = () => {
        signal?.removeEventListener?.('abort', onAbort);
      };
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      activeGuidedStep = entry;
      const publicStep = formatPublicGuidedStep(entry);
      broadcastCoopState();
      notifyAttentionSurface({
        kind: 'guided_step',
        pid: safePid,
        windowId: safeWid,
        conversationId: cleanConv,
        item: publicStep,
      });

      if (safeDetect && safePid && safeWid && typeof readWindowSnapshot === 'function') {
        let baseline = null;

        const schedulePoll = () => {
          if (entry.settled || destroyed) return;
          entry.pollTimer = setTimeout(async () => {
            entry.pollTimer = null;
            if (entry.settled || destroyed) return;
            try {
              const currRaw = await readWindowSnapshot({ pid: safePid, windowId: safeWid });
              if (entry.settled || destroyed) return;
              const curr = extractSnapshotFingerprint(currRaw);
              if (curr) {
                if (!baseline) {
                  baseline = curr;
                } else {
                  const revisionChanged =
                    baseline.revision !== null &&
                    curr.revision !== null &&
                    curr.revision !== baseline.revision;
                  const titleChanged = Boolean(
                    (baseline.title || curr.title) && curr.title !== baseline.title,
                  );
                  const lengthChanged =
                    curr.length !== baseline.length ||
                    (baseline.revision === null && curr.text !== baseline.text);
                  if (revisionChanged || titleChanged || lengthChanged) {
                    settleGuidedStepEntry(entry, {
                      ok: true,
                      id,
                      outcome: 'window_changed',
                      revisionChanged,
                      titleChanged,
                      treeSnippet: curr.snippet,
                      elapsedMs: Math.max(0, Date.now() - now),
                    });
                    return;
                  }
                }
              }
            } catch {
              // Transient AX poll error: keep waiting until next tick or manual resolve.
            }
            schedulePoll();
          }, safeGuidedPollMs);
          entry.pollTimer.unref?.();
        };

        // Capture baseline snapshot before starting non-overlapping ~1000ms polls.
        void (async () => {
          try {
            const baseRaw = await readWindowSnapshot({ pid: safePid, windowId: safeWid });
            if (entry.settled || destroyed) return;
            baseline = extractSnapshotFingerprint(baseRaw);
          } catch {
            baseline = null;
          }
          schedulePoll();
        })();
      }
    });
  }

  function resolveUserStep({ id, action, note = '' } = {}) {
    const cleanId = typeof id === 'string' ? id.trim() : '';
    const cleanAction = typeof action === 'string' ? action.trim().toLowerCase() : '';
    if (!cleanId) {
      throw new CuaError('INVALID_ARGUMENT', 'guided step id must be a non-empty string');
    }
    if (!VALID_GUIDED_STEP_ACTIONS.has(cleanAction)) {
      throw new CuaError('INVALID_ARGUMENT', 'action must be one of next, skip, cancel');
    }
    if (!activeGuidedStep || activeGuidedStep.id !== cleanId) {
      return { found: false, resolved: null, coop: getState() };
    }

    const cleanNote = cleanText(note, 240);
    const entry = activeGuidedStep;
    if (cleanAction === 'skip' || cleanAction === 'cancel') {
      clearAnnotations({ reason: cleanAction });
    }
    settleGuidedStepEntry(entry, {
      ok: true,
      id: entry.id,
      outcome: cleanAction,
      action: cleanAction,
      note: cleanNote,
      elapsedMs: Math.max(0, Date.now() - entry.createdAt),
    });

    return {
      found: true,
      resolved: {
        id: entry.id,
        action: cleanAction,
        note: cleanNote,
      },
      coop: getState(),
    };
  }

  function setWatchdogAlert(alert, { surfacePip = false } = {}) {
    if (destroyed) return getState();
    const prevId = watchdogAlert?.id || '';
    watchdogAlert =
      alert && typeof alert === 'object'
        ? { ...alert, conversationId: cleanText(alert.conversationId || '', 128) }
        : null;
    const nextId = watchdogAlert?.id || '';
    if (prevId !== nextId || alert !== null) {
      broadcastCoopState();
    }
    if (watchdogAlert && surfacePip) {
      notifyAttentionSurface({
        kind: 'watchdog',
        pid: watchdogAlert.pid || null,
        windowId: watchdogAlert.windowId || null,
        app: watchdogAlert.app || '',
        conversationId: watchdogAlert.conversationId || '',
        item: { ...watchdogAlert },
      });
    }
    return getState();
  }

  function getWatchdogAlert() {
    return watchdogAlert ? { ...watchdogAlert } : null;
  }

  function recordTakeoverAction(input = {}) {
    if (destroyed || !input || typeof input !== 'object') return getTakeoverSummary();
    const action = typeof input.action === 'string' ? input.action.trim().toLowerCase() : '';
    if (!VALID_TAKEOVER_LOG_ACTIONS.has(action)) return getTakeoverSummary();

    const pid = Number.isInteger(Number(input.pid)) && Number(input.pid) > 0 ? Number(input.pid) : null;
    const windowId =
      Number.isInteger(Number(input.windowId)) && Number(input.windowId) > 0 ? Number(input.windowId) : null;
    const app = cleanText(input.app || '', 96);

    // Strictly privacy-safe record: NEVER store raw typed text!
    const record = {
      ts: Date.now(),
      action,
      pid,
      windowId,
      app,
    };

    if (action === 'type_text') {
      const n = Number(input.charCount);
      record.charCount = Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
    } else if (action === 'drag') {
      if (Number.isFinite(Number(input.fromX))) record.fromX = Math.round(Number(input.fromX));
      if (Number.isFinite(Number(input.fromY))) record.fromY = Math.round(Number(input.fromY));
      if (Number.isFinite(Number(input.toX))) record.toX = Math.round(Number(input.toX));
      if (Number.isFinite(Number(input.toY))) record.toY = Math.round(Number(input.toY));
      if (typeof input.button === 'string' && input.button) record.button = cleanText(input.button, 16);
      if (Array.isArray(input.modifiers) && input.modifiers.length > 0) {
        record.modifiers = input.modifiers.map((m) => cleanText(String(m), 16)).filter(Boolean).slice(0, 4);
      }
    } else if (action === 'hotkey') {
      if (Array.isArray(input.keys) && input.keys.length > 0) {
        record.keys = input.keys.map((k) => cleanText(String(k), 32)).filter(Boolean).slice(0, 5);
      }
    } else if (action === 'press_key') {
      if (typeof input.key === 'string' && input.key) record.key = cleanText(input.key, 32);
      if (Array.isArray(input.modifiers) && input.modifiers.length > 0) {
        record.modifiers = input.modifiers.map((m) => cleanText(String(m), 16)).filter(Boolean).slice(0, 4);
      }
    } else if (action === 'scroll') {
      if (typeof input.direction === 'string' && input.direction) record.direction = cleanText(input.direction, 16);
      if (Number.isFinite(Number(input.amount))) record.amount = Math.round(Number(input.amount));
    } else {
      if (Number.isFinite(Number(input.x))) record.x = Math.round(Number(input.x));
      if (Number.isFinite(Number(input.y))) record.y = Math.round(Number(input.y));
    }

    takeoverLog.push(record);
    while (takeoverLog.length > MAX_TAKEOVER_LOG) {
      takeoverLog.shift();
    }
    broadcastCoopState();
    return getTakeoverSummary();
  }

  function handbackTakeover({ note = '', resumeAgent = true, conversationId = '' } = {}) {
    if (destroyed) {
      return { ok: true, handbackNote: '', resumed: false, actionCount: 0, coop: getState() };
    }
    const cleanConv = cleanText(conversationId, 128);
    const items = takeoverLog.splice(0, takeoverLog.length);
    const handbackNote = formatTakeoverSummaryText(items, note);
    const shouldResume = resumeAgent !== false && paused;
    let state;
    if (shouldResume) {
      // Delivers directly to matching paused waiter(s) if any; otherwise resume() persists into pendingAgentNotes.
      state = resume({ note: handbackNote, abort: false, conversationId: cleanConv });
    } else {
      if (handbackNote) {
        storePendingAgentNote(handbackNote, cleanConv);
      }
      broadcastCoopState();
      state = getState();
    }
    return {
      ok: true,
      handbackNote,
      resumed: shouldResume,
      actionCount: items.length,
      coop: state,
    };
  }

  function destroy() {
    destroyed = true;
    clearMainDisplayActionTimer();
    clearAnnotationTimer();
    mainDisplayActionActive = false;
    activeAnnotations = null;
    watchdogAlert = null;
    pendingAgentNotes.clear();
    takeoverLog.length = 0;
    sessionWhitelist.clear();

    if (activeGuidedStep) {
      const stepEntry = activeGuidedStep;
      activeGuidedStep = null;
      if (stepEntry.timeoutTimer) clearTimeout(stepEntry.timeoutTimer);
      if (stepEntry.pollTimer) clearTimeout(stepEntry.pollTimer);
      stepEntry.cleanupSignal?.();
      if (!stepEntry.settled) {
        stepEntry.settled = true;
        stepEntry.resolve({
          ok: false,
          id: stepEntry.id,
          outcome: 'cancelled',
          code: 'GUIDED_STEP_CANCELLED',
          error: 'Sidecar shutting down',
        });
      }
    }

    for (const w of [...pauseWaiters]) {
      clearTimeout(w.timer);
      w.cleanupSignal?.();
      w.resolve({
        allow: false,
        code: 'PAUSED_BY_USER',
        error: 'Sidecar shutting down',
        note: '',
      });
    }
    pauseWaiters.clear();

    for (const entry of [...guardrailQueue]) {
      clearTimeout(entry.timer);
      entry.cleanupSignal?.();
      entry.resolve({
        allow: false,
        code: 'GUARDRAIL_DENIED',
        error: 'Sidecar shutting down',
      });
    }
    guardrailQueue.length = 0;
  }

  function handleDoubleEsc() {
    const wasPaused = paused;
    handleHelperCoopEvent({ event: 'doubleEscPause' });
    return { paused, triggered: !wasPaused && paused };
  }

  return {
    getState,
    pause,
    resume,
    preflight,
    resolveGuardrail,
    setAnnotations,
    clearAnnotations,
    waitForUserStep,
    resolveUserStep,
    setWatchdogAlert,
    getWatchdogAlert,
    recordTakeoverAction,
    getTakeoverSummary,
    handbackTakeover,
    handleDoubleEsc,
    handleHelperCoopEvent,
    syncHelperConfig,
    destroy,
  };
}

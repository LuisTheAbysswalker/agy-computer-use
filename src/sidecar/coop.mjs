// Human-in-the-Loop Coop coordinator, sensitive action guardrails & screen annotation state (`src/sidecar/coop.mjs`).

import { randomBytes } from 'node:crypto';
import { CuaError } from '../cua/bridge.mjs';
import { isForegroundToolCall } from '../pip/runtime-bridge.mjs';
import {
  classifyGuardrailAction,
  isWriteOrInteractiveTool,
} from '../shared/guardrail-rules.mjs';
import { DEFAULT_SETTINGS } from '../shared/settings.mjs';
import { cleanText, parsePositiveInt } from '../shared/parse-utils.mjs';
import {
  DEFAULT_ANNOTATION_DURATION_MS,
  clampAnnotationDurationMs,
} from './coop-format.mjs';
import {
  DEFAULT_GUIDED_STEP_POLL_MS,
  createGuidedAndTakeoverController,
} from './coop-guided-step.mjs';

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
} from '../shared/guardrail-rules.mjs';

export {
  DEFAULT_ANNOTATION_DURATION_MS,
  MIN_ANNOTATION_DURATION_MS,
  MAX_ANNOTATION_DURATION_MS,
  MAX_ANNOTATIONS,
  clampAnnotationDurationMs,
  normalizeAnnotations,
  formatActionBubbleLabel,
  formatTakeoverSummaryText,
  extractSnapshotFingerprint,
} from './coop-format.mjs';

export {
  MAX_TAKEOVER_LOG,
  DEFAULT_GUIDED_STEP_TIMEOUT_SEC,
  MIN_GUIDED_STEP_TIMEOUT_SEC,
  MAX_GUIDED_STEP_TIMEOUT_SEC,
  DEFAULT_GUIDED_STEP_POLL_MS,
} from './coop-guided-step.mjs';

export const DEFAULT_PAUSE_WAIT_TIMEOUT_MS = 120_000;
export const DEFAULT_MAIN_DISPLAY_IDLE_MS = 2_500;
export const ACTION_BUBBLE_DURATION_MS = 1_800;
export const PENDING_AGENT_NOTE_TTL_MS = 10 * 60_000;

const MAX_PAUSE_WAITERS = 32;
const MAX_GUARDRAIL_QUEUE = 16;
const MAX_SESSION_WHITELIST = 128;
const VALID_GUARDRAIL_DECISIONS = new Set(['allow_once', 'allow_session', 'deny']);

function resolvePositiveMs(raw, fallback) {
  if (raw === null || raw === undefined) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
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
  const safePauseTimeoutMs = resolvePositiveMs(pauseWaitTimeoutMs, DEFAULT_PAUSE_WAIT_TIMEOUT_MS);
  const safeMainDisplayIdleMs = resolvePositiveMs(mainDisplayIdleMs, DEFAULT_MAIN_DISPLAY_IDLE_MS);
  const overrideGuardrailMs = resolvePositiveMs(guardrailTimeoutOverrideMs, null);
  const safePendingNoteTtlMs = resolvePositiveMs(pendingAgentNoteTtlMs, PENDING_AGENT_NOTE_TTL_MS);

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

  let guidedAndTakeover = null;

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
      guidedStep: guidedAndTakeover ? guidedAndTakeover.getGuidedStep() : null,
      watchdogAlert: guidedAndTakeover ? guidedAndTakeover.getWatchdogAlert() : null,
      takeoverSummary: guidedAndTakeover ? guidedAndTakeover.getTakeoverSummary() : null,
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
      pid: parsePositiveInt(pid),
      windowId: parsePositiveInt(windowId),
      displayId: parsePositiveInt(displayId),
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
        pid: parsePositiveInt(pid),
        windowId: parsePositiveInt(windowId),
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
            guidedAndTakeover?.getWatchdogAlert()?.conversationId ||
              guidedAndTakeover?.getGuidedStep()?.conversationId ||
              guardrailQueue[0]?.conversationId ||
              '',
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
        pid: parsePositiveInt(pid),
        windowId: parsePositiveInt(windowId),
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
          pid: parsePositiveInt(pid),
          windowId: parsePositiveInt(windowId),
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
              pid: parsePositiveInt(pid),
              windowId: parsePositiveInt(windowId),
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
        Boolean(guidedAndTakeover?.hasActiveGuidedStep()) ||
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

  guidedAndTakeover = createGuidedAndTakeoverController({
    guidedStepPollIntervalMs,
    guidedStepTimeoutOverrideMs,
    isDestroyed: () => destroyed,
    isPaused: () => paused,
    getState,
    broadcastCoopState,
    notifyAttentionSurface,
    clearAnnotations,
    resume,
    storePendingAgentNote,
  });

  function destroy() {
    destroyed = true;
    clearMainDisplayActionTimer();
    clearAnnotationTimer();
    mainDisplayActionActive = false;
    activeAnnotations = null;
    pendingAgentNotes.clear();
    sessionWhitelist.clear();
    guidedAndTakeover.destroy();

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
    waitForUserStep: guidedAndTakeover.waitForUserStep,
    resolveUserStep: guidedAndTakeover.resolveUserStep,
    setWatchdogAlert: guidedAndTakeover.setWatchdogAlert,
    getWatchdogAlert: guidedAndTakeover.getWatchdogAlert,
    recordTakeoverAction: guidedAndTakeover.recordTakeoverAction,
    getTakeoverSummary: guidedAndTakeover.getTakeoverSummary,
    handbackTakeover: guidedAndTakeover.handbackTakeover,
    handleDoubleEsc,
    handleHelperCoopEvent,
    syncHelperConfig,
    destroy,
  };
}

// Guided coaching step, watchdog alert & privacy-safe takeover log controller for Coop (`src/sidecar/coop-guided-step.mjs`).

import { randomBytes } from 'node:crypto';
import { CuaError } from '../cua/bridge.mjs';
import { cleanText, parsePositiveInt } from '../shared/parse-utils.mjs';
import { extractSnapshotFingerprint, formatTakeoverSummaryText } from './coop-format.mjs';

export const MAX_TAKEOVER_LOG = 24;
export const DEFAULT_GUIDED_STEP_TIMEOUT_SEC = 45;
export const MIN_GUIDED_STEP_TIMEOUT_SEC = 5;
export const MAX_GUIDED_STEP_TIMEOUT_SEC = 120;
export const DEFAULT_GUIDED_STEP_POLL_MS = 1_000;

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

export function createGuidedAndTakeoverController({
  guidedStepPollIntervalMs = DEFAULT_GUIDED_STEP_POLL_MS,
  guidedStepTimeoutOverrideMs = null,
  isDestroyed = () => false,
  isPaused = () => false,
  getState,
  broadcastCoopState,
  notifyAttentionSurface,
  clearAnnotations,
  resume,
  storePendingAgentNote,
} = {}) {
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

  let activeGuidedStep = null;
  let watchdogAlert = null;
  const takeoverLog = []; // bounded ring buffer (MAX_TAKEOVER_LOG), strictly privacy-safe (no typed text)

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

    const rawTimeout =
      timeoutSec === undefined || timeoutSec === null || timeoutSec === ''
        ? DEFAULT_GUIDED_STEP_TIMEOUT_SEC
        : Number(timeoutSec);
    const safeTimeoutSec = Number.isFinite(rawTimeout)
      ? Math.max(MIN_GUIDED_STEP_TIMEOUT_SEC, Math.min(MAX_GUIDED_STEP_TIMEOUT_SEC, Math.round(rawTimeout)))
      : DEFAULT_GUIDED_STEP_TIMEOUT_SEC;
    const effectiveTimeoutMs =
      overrideGuidedTimeoutMs !== null ? overrideGuidedTimeoutMs : safeTimeoutSec * 1000;

    const safePid = parsePositiveInt(pid);
    const safeWid = parsePositiveInt(windowId);
    const safeDetect = detectWindowChange !== false;
    const cleanConv = cleanText(conversationId, 128);

    if (isDestroyed()) {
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
          if (entry.settled || isDestroyed()) return;
          entry.pollTimer = setTimeout(async () => {
            entry.pollTimer = null;
            if (entry.settled || isDestroyed()) return;
            try {
              const currRaw = await readWindowSnapshot({ pid: safePid, windowId: safeWid });
              if (entry.settled || isDestroyed()) return;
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
            if (entry.settled || isDestroyed()) return;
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
    if (isDestroyed()) return getState();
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
    if (isDestroyed() || !input || typeof input !== 'object') return getTakeoverSummary();
    const action = typeof input.action === 'string' ? input.action.trim().toLowerCase() : '';
    if (!VALID_TAKEOVER_LOG_ACTIONS.has(action)) return getTakeoverSummary();

    const pid = parsePositiveInt(input.pid);
    const windowId = parsePositiveInt(input.windowId);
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
    if (isDestroyed()) {
      return { ok: true, handbackNote: '', resumed: false, actionCount: 0, coop: getState() };
    }
    const cleanConv = cleanText(conversationId, 128);
    const items = takeoverLog.splice(0, takeoverLog.length);
    const handbackNote = formatTakeoverSummaryText(items, note);
    const shouldResume = resumeAgent !== false && isPaused();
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
    watchdogAlert = null;
    takeoverLog.length = 0;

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
  }

  return {
    formatPublicGuidedStep,
    getGuidedStep: () => formatPublicGuidedStep(activeGuidedStep),
    hasActiveGuidedStep: () => Boolean(activeGuidedStep),
    settleGuidedStepEntry,
    waitForUserStep,
    resolveUserStep,
    setWatchdogAlert,
    getWatchdogAlert,
    recordTakeoverAction,
    getTakeoverSummary,
    handbackTakeover,
    destroy,
  };
}

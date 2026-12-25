// Virtual cursor coordinate normalization, AX element matching & multi-step animation engine (`src/pip/cursor-engine.mjs`).

import { sanitizeStepSpec } from './tool-activity-parser.mjs';

const DEFAULT_STEP_CADENCE_MS = 510;
const FAST_STEP_CADENCE_MS = 345;

export function normalizeSizePair(size) {
  if (!size || typeof size !== 'object') return null;
  const w = Number(size.width);
  const h = Number(size.height);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 16 || h < 16) return null;
  return { width: Math.round(w), height: Math.round(h) };
}

export function boundsDimensionsDiffer(a, b) {
  if (!a || !b) return false;
  return (
    Math.round(Number(a.width || 0)) !== Math.round(Number(b.width || 0)) ||
    Math.round(Number(a.height || 0)) !== Math.round(Number(b.height || 0))
  );
}

export function matchStepToElement(step, elements) {
  if (!step || !Array.isArray(elements) || elements.length === 0) return null;
  const wantRole = String(step.role || '').trim().toLowerCase();
  const wantName = String(step.name || '').trim().toLowerCase();
  const nth = Number.isInteger(step.nth) && step.nth >= 0 ? step.nth : 0;

  const nameMatches = (el) => {
    if (!wantName) return false;
    return (
      String(el.label || '').trim().toLowerCase() === wantName ||
      String(el.title || '').trim().toLowerCase() === wantName ||
      String(el.description || '').trim().toLowerCase() === wantName
    );
  };
  const roleMatches = (el) => {
    if (!wantRole) return true;
    return String(el.role || '').trim().toLowerCase() === wantRole;
  };

  if (wantName && wantRole) {
    const exact = elements.filter((el) => roleMatches(el) && nameMatches(el));
    if (exact.length > 0) return exact[Math.min(nth, exact.length - 1)];
  }
  if (wantName) {
    const byName = elements.filter((el) => nameMatches(el));
    if (byName.length > 0) {
      const preferred = byName.filter((el) =>
        /^(axbutton|axtextfield|axlink|axcheckbox|axradiobutton|axpopupbutton|axmenuitem)$/i.test(el.role || ''),
      );
      const pool = preferred.length > 0 ? preferred : byName;
      return pool[Math.min(nth, pool.length - 1)];
    }
  }
  if (Number.isInteger(step.elementIndex) && step.elementIndex >= 0) {
    const byIdx =
      elements.find((el) => el.index === step.elementIndex && roleMatches(el)) ||
      elements.find((el) => el.index === step.elementIndex);
    if (byIdx) return byIdx;
  }
  return null;
}

export function normalizeIncomingStepSpec(tool, rawSpec) {
  if (!rawSpec || typeof rawSpec !== 'object') return null;
  const specTool = typeof rawSpec.tool === 'string' && rawSpec.tool.trim() ? rawSpec.tool.trim() : tool;
  const baseArgs = rawSpec.args && typeof rawSpec.args === 'object' ? rawSpec.args : rawSpec;
  if (specTool === 'run_steps' && Array.isArray(rawSpec.steps)) {
    return sanitizeStepSpec('run_steps', { ...baseArgs, steps: rawSpec.steps });
  }
  if (specTool === 'computer' && Array.isArray(rawSpec.actions)) {
    return sanitizeStepSpec('computer', { ...baseArgs, actions: rawSpec.actions });
  }
  return sanitizeStepSpec(specTool, baseArgs);
}

export function createCursorEngine({
  isDestroyed = () => false,
  platform = process.platform,
  settingsStore,
  runs,
  discovery = null,
  resolveWindowElements = null,
  resolveTargetBounds,
  resolveTargetSpace,
  getDisplayedRunKey,
  isVisible,
  isHelperRunning,
  sendHelper,
  getActiveConversationId,
  isRunMatchesConversation,
  isRunInflight,
  selectBestRun,
  emitLiveEvent,
}) {
  let cursorEventSeq = 0;

  function normalizeCursorToWindow(rawCursor, bounds, screenshotSize = null) {
    if (!rawCursor || typeof rawCursor !== 'object') return null;
    const bw = bounds ? Number(bounds.width) : NaN;
    const bh = bounds ? Number(bounds.height) : NaN;
    const bx = bounds ? Number(bounds.x || 0) : 0;
    const by = bounds ? Number(bounds.y || 0) : 0;
    const hasBounds = Number.isFinite(bw) && Number.isFinite(bh) && bw >= 16 && bh >= 16;

    const sw = screenshotSize ? Number(screenshotSize.width) : NaN;
    const sh = screenshotSize ? Number(screenshotSize.height) : NaN;
    const hasScreenshot = Number.isFinite(sw) && Number.isFinite(sh) && sw >= 16 && sh >= 16;

    if (
      rawCursor.x === null ||
      rawCursor.x === undefined ||
      rawCursor.x === '' ||
      rawCursor.y === null ||
      rawCursor.y === undefined ||
      rawCursor.y === ''
    ) {
      return null;
    }
    const x = Number(rawCursor.x);
    const y = Number(rawCursor.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;

    const space = rawCursor.coordSpace === 'screen' ? 'screen' : 'window';
    let denW = NaN;
    let denH = NaN;
    let rawNx = NaN;
    let rawNy = NaN;
    if (space === 'screen') {
      if (!hasBounds) return null;
      denW = bw;
      denH = bh;
      rawNx = (x - bx) / bw;
      rawNy = (y - by) / bh;
    } else {
      if (hasScreenshot) {
        denW = sw;
        denH = sh;
      } else if (hasBounds) {
        denW = bw;
        denH = bh;
      } else {
        return null;
      }
      rawNx = x / denW;
      rawNy = y / denH;
    }
    if (!Number.isFinite(rawNx) || !Number.isFinite(rawNy)) return null;
    if (rawNx < -0.05 || rawNx > 1.05 || rawNy < -0.05 || rawNy > 1.05) return null;

    const nx = Math.round(Math.max(0, Math.min(1, rawNx)) * 10000) / 10000;
    const ny = Math.round(Math.max(0, Math.min(1, rawNy)) * 10000) / 10000;

    let fromNx = null;
    let fromNy = null;
    if (
      rawCursor.fromX !== null &&
      rawCursor.fromX !== undefined &&
      rawCursor.fromX !== '' &&
      rawCursor.fromY !== null &&
      rawCursor.fromY !== undefined &&
      rawCursor.fromY !== ''
    ) {
      const fx = Number(rawCursor.fromX);
      const fy = Number(rawCursor.fromY);
      if (Number.isFinite(fx) && Number.isFinite(fy)) {
        const fSpace =
          rawCursor.fromCoordSpace === 'screen'
            ? 'screen'
            : rawCursor.fromCoordSpace === 'window'
              ? 'window'
              : space;
        let rfx = NaN;
        let rfy = NaN;
        if (fSpace === 'screen') {
          if (hasBounds) {
            rfx = (fx - bx) / bw;
            rfy = (fy - by) / bh;
          }
        } else if (hasScreenshot) {
          rfx = fx / sw;
          rfy = fy / sh;
        } else if (hasBounds) {
          rfx = fx / bw;
          rfy = fy / bh;
        }
        if (
          Number.isFinite(rfx) &&
          Number.isFinite(rfy) &&
          rfx >= -0.05 &&
          rfx <= 1.05 &&
          rfy >= -0.05 &&
          rfy <= 1.05
        ) {
          fromNx = Math.round(Math.max(0, Math.min(1, rfx)) * 10000) / 10000;
          fromNy = Math.round(Math.max(0, Math.min(1, rfy)) * 10000) / 10000;
        }
      }
    }

    return {
      seq: ++cursorEventSeq,
      nx,
      ny,
      fromNx,
      fromNy,
      action: String(rawCursor.action || 'click'),
      button: String(rawCursor.button || 'left'),
      sourceWidth: Math.round(denW),
      sourceHeight: Math.round(denH),
      ts: Date.now(),
    };
  }

  async function resolveAndNormalizeCursor(run, cursor, { initialBounds = null } = {}) {
    const needsWindowSpace = cursor.coordSpace !== 'screen' || cursor.fromCoordSpace === 'window';
    let bounds = initialBounds || run.lastBounds || null;
    let screenshotSize = normalizeSizePair(run.lastScreenshotSize);
    if ((needsWindowSpace && !screenshotSize) || !bounds) {
      if (needsWindowSpace || !discovery) {
        const space = await resolveTargetSpace(run.activeTarget, run);
        bounds = space.windowBounds || bounds;
        screenshotSize = space.screenshotSize || screenshotSize;
      } else {
        bounds = await resolveTargetBounds(run.activeTarget);
        if (bounds) run.lastBounds = bounds;
      }
    }
    return normalizeCursorToWindow(cursor, bounds, screenshotSize);
  }

  function shouldEmitCursorForRun(run) {
    if (!run || isDestroyed()) return false;
    const displayedRunKey = getDisplayedRunKey();
    if (displayedRunKey && displayedRunKey === run.runKey) return true;
    const activeConversationId = getActiveConversationId();
    if (!isRunMatchesConversation(run, activeConversationId)) return false;
    const best = selectBestRun(activeConversationId, { includeAutoDisabled: true, includeDismissed: true });
    return Boolean(best && best.runKey === run.runKey);
  }

  function emitCursorForRun(run, normalized, fallbackTarget = null) {
    if (!shouldEmitCursorForRun(run)) return false;
    emitLiveEvent(
      'cursor',
      {
        cursor: normalized,
        pid: run.activeTarget?.pid || fallbackTarget?.pid || null,
        windowId: run.activeTarget?.windowId || fallbackTarget?.windowId || null,
        runKey: run.runKey,
      },
      { conversationId: run.conversationId },
    );
    return true;
  }

  function pushCursorToHelper(run) {
    if (isDestroyed() || !run?.lastCursor || platform !== 'darwin' || !isHelperRunning()) return false;
    const s = settingsStore.get();
    if (s.pipVirtualCursor === false) return false;
    if (!isVisible() || getDisplayedRunKey() !== run.runKey) return false;
    const c = run.lastCursor;
    return sendHelper({
      cmd: 'cursor',
      seq: c.seq,
      nx: c.nx,
      ny: c.ny,
      fromNx: c.fromNx,
      fromNy: c.fromNy,
      action: c.action,
      button: c.button,
      sourceWidth: c.sourceWidth,
      sourceHeight: c.sourceHeight,
      ts: c.ts,
    });
  }

  function cancelCursorSequence(run) {
    if (!run) return;
    run.cursorSeqEpoch = (run.cursorSeqEpoch || 0) + 1;
    if (Array.isArray(run.cursorSeqTimers) && run.cursorSeqTimers.length > 0) {
      for (const timer of run.cursorSeqTimers) {
        clearTimeout(timer);
      }
      run.cursorSeqTimers.length = 0;
    }
  }

  function startCursorSequence(run, steps) {
    if (isDestroyed() || !run || !Array.isArray(steps) || steps.length === 0) return;
    if (settingsStore.get().pipVirtualCursor === false) return;
    cancelCursorSequence(run);
    const myEpoch = run.cursorSeqEpoch;
    const startedAt = Date.now();
    const needsElementLookup = steps.some(
      (st) => st && (st.x === null || st.x === undefined || st.y === null || st.y === undefined),
    );

    void (async () => {
      let elements = null;
      if (
        needsElementLookup &&
        typeof resolveWindowElements === 'function' &&
        run.activeTarget?.pid &&
        run.activeTarget?.windowId
      ) {
        try {
          elements = await resolveWindowElements({
            pid: run.activeTarget.pid,
            windowId: run.activeTarget.windowId,
          });
        } catch {
          elements = null;
        }
      }
      if (
        isDestroyed() ||
        run.cursorSeqEpoch !== myEpoch ||
        runs.get(run.runKey) !== run ||
        settingsStore.get().pipVirtualCursor === false
      ) {
        return;
      }

      const needsWindowSpace = steps.some(
        (st) =>
          st &&
          st.x !== null &&
          st.x !== undefined &&
          st.y !== null &&
          st.y !== undefined &&
          (st.coordSpace !== 'screen' || st.fromCoordSpace === 'window'),
      );
      let bounds = run.lastBounds || null;
      let screenshotSize = normalizeSizePair(run.lastScreenshotSize);
      if ((needsWindowSpace && !screenshotSize) || !bounds) {
        if (needsWindowSpace || !discovery) {
          const space = await resolveTargetSpace(run.activeTarget, run);
          bounds = space.windowBounds || bounds;
          screenshotSize = space.screenshotSize || screenshotSize;
        } else {
          bounds = await resolveTargetBounds(run.activeTarget);
          if (bounds) run.lastBounds = bounds;
        }
      }
      if (
        (!bounds && !(needsWindowSpace && screenshotSize)) ||
        isDestroyed() ||
        run.cursorSeqEpoch !== myEpoch ||
        runs.get(run.runKey) !== run ||
        settingsStore.get().pipVirtualCursor === false
      ) {
        return;
      }
      if (bounds) run.lastBounds = bounds;
      if (screenshotSize) run.lastScreenshotSize = screenshotSize;

      const resolvedWaypoints = [];
      let cumulativeOffsetMs = 0;
      for (let i = 0; i < steps.length; i += 1) {
        const st = steps[i];
        if (!st || typeof st !== 'object') continue;
        let rawCursor = null;
        if (
          st.x !== null &&
          st.x !== undefined &&
          st.y !== null &&
          st.y !== undefined &&
          Number.isFinite(Number(st.x)) &&
          Number.isFinite(Number(st.y))
        ) {
          rawCursor = {
            coordSpace: st.coordSpace === 'screen' ? 'screen' : 'window',
            x: Number(st.x),
            y: Number(st.y),
            fromX: st.fromX ?? null,
            fromY: st.fromY ?? null,
            fromCoordSpace: st.fromCoordSpace || '',
            action: st.action || 'click',
            button: st.button || 'left',
          };
        } else if (elements) {
          const hit = matchStepToElement(st, elements);
          if (hit) {
            rawCursor = {
              coordSpace: 'screen',
              x: hit.cx,
              y: hit.cy,
              fromX: null,
              fromY: null,
              action: st.action || 'click',
              button: st.button || 'left',
            };
          }
        }
        if (rawCursor) {
          resolvedWaypoints.push({ rawCursor, offsetMs: cumulativeOffsetMs });
        }
        const baseStepMs = st.postActionWait === 'none' ? FAST_STEP_CADENCE_MS : DEFAULT_STEP_CADENCE_MS;
        cumulativeOffsetMs += baseStepMs + (Number(st.delayMs) || 0);
      }

      if (resolvedWaypoints.length === 0) return;

      const resolveElapsedMs = Math.max(0, Date.now() - startedAt);
      const emitWaypoint = (wp) => {
        if (
          isDestroyed() ||
          run.cursorSeqEpoch !== myEpoch ||
          runs.get(run.runKey) !== run ||
          settingsStore.get().pipVirtualCursor === false ||
          !isRunInflight(run)
        ) {
          return;
        }
        const normalized = normalizeCursorToWindow(
          wp.rawCursor,
          run.lastBounds || bounds,
          run.lastScreenshotSize || screenshotSize,
        );
        if (!normalized) return;
        run.lastCursor = normalized;
        pushCursorToHelper(run);
        emitCursorForRun(run, normalized);
      };

      run.cursorSeqTimers = run.cursorSeqTimers || [];
      for (let i = 0; i < resolvedWaypoints.length; i += 1) {
        const wp = resolvedWaypoints[i];
        const delay = i === 0 ? 0 : Math.max(40, wp.offsetMs - resolveElapsedMs);
        if (delay === 0) {
          emitWaypoint(wp);
        } else {
          const timer = setTimeout(() => emitWaypoint(wp), delay);
          timer.unref?.();
          run.cursorSeqTimers.push(timer);
        }
      }
    })();
  }

  return {
    normalizeSizePair,
    boundsDimensionsDiffer,
    normalizeCursorToWindow,
    resolveAndNormalizeCursor,
    matchStepToElement,
    normalizeIncomingStepSpec,
    shouldEmitCursorForRun,
    emitCursorForRun,
    pushCursorToHelper,
    cancelCursorSequence,
    startCursorSequence,
  };
}

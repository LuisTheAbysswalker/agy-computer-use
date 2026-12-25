// Background passive PiP observer, active conversation watcher, coop attention surfacing & owned-display reconciliation (`src/sidecar/passive-poller.mjs`).

import { extractCursorHintFromToolArgs } from '../pip/runtime-bridge.mjs';
import { SESSION_LABEL } from '../shared/constants.mjs';
import { ACTION_BUBBLE_DURATION_MS } from './coop.mjs';
import { formatActionBubbleLabel, normalizeAnnotations } from './coop-format.mjs';

const DEFAULT_PASSIVE_POLL_BACKOFF_MS = Object.freeze([5_000, 15_000, 30_000, 60_000]);
const IDLE_CONV_SYNC_TTL_MS = 1_500;
const CONVERSATION_WATCH_INTERVAL_MS = 650;

function listLiveAgentRuns(pipStatus) {
  if (!Array.isArray(pipStatus?.activeRuns)) return [];
  return pipStatus.activeRuns.filter(
    (r) =>
      r &&
      !r.ended &&
      !r.dismissed &&
      !String(r.runKey || '').startsWith('manual:') &&
      !String(r.runKey || '').startsWith('coop:'),
  );
}

/**
 * Create a coordinator for Sidecar background observers and PiP/Coop runtime glue:
 * - `surfacePipForCoopAttention`: non-activating PiP pop when user attention is required.
 * - `hasActiveAgentRun` / `getWatchdogRunContext` / `listWatchdogWindows`: live run inspection.
 * - `handleActionAnnotate`: optional single-bubble action annotation overlay.
 * - `schedulePassivePoll` / `resetPassivePollBackoff` / `pollPassiveExternalSession`: adaptive daemon session observer.
 * - `syncConversationContextIfIdle` / `pollActiveConversation`: host CDP active conversation sync.
 * - `reconcileOwnedDisplays`: prune vanished virtual displays from `ownedDisplayIds`.
 * - `start()` / `destroy()`: lifecycle management for all background timers.
 */
export function createPassivePoller({
  pipManager = null,
  hostInjector = null,
  settingsStore,
  discovery,
  bridge,
  ownedDisplayIds,
  resolveWindowCoordinateSpace,
  getCoop = () => null,
  isClosing = () => false,
  passivePollBackoffMs = null,
  enablePassivePipObserver = true,
  enableConversationWatcher = true,
} = {}) {
  const passivePollBackoff =
    Array.isArray(passivePollBackoffMs) && passivePollBackoffMs.length > 0
      ? passivePollBackoffMs.map((v) => Math.max(10, Number(v))).filter((v) => Number.isFinite(v))
      : DEFAULT_PASSIVE_POLL_BACKOFF_MS;

  let destroyed = false;
  let passivePollStep = 0;
  let passivePipTimer = null;
  let passivePipChecking = false;
  let conversationWatchTimer = null;
  let conversationChecking = false;
  let lastIdleConvSyncAt = 0;
  let idleConvSyncInFlight = null;

  async function surfacePipForCoopAttention(item) {
    if (!pipManager || isClosing() || destroyed) return;
    try {
      if (!pipManager.getStatus().visible) {
        await pipManager.show({
          pid: item?.pid || null,
          windowId: item?.windowId || null,
          appName: item?.app || '',
          coopAttention: true,
          conversationId: item?.conversationId || '',
        });
      }
    } catch {
      // Best-effort non-activating PiP surface pop when user attention is needed.
    }
  }

  function hasActiveAgentRun() {
    if (!pipManager) return false;
    if (typeof pipManager.hasActiveAgentRun === 'function') {
      return Boolean(pipManager.hasActiveAgentRun());
    }
    return listLiveAgentRuns(pipManager.getStatus?.()).length > 0;
  }

  function getWatchdogRunContext() {
    if (!pipManager) return { active: false };
    const st = pipManager.getStatus();
    const liveAgentRuns = listLiveAgentRuns(st);
    if (liveAgentRuns.length === 0) {
      return { active: false };
    }
    const displayedAgentRun =
      liveAgentRuns.find((r) => r.runKey === st.displayedRunKey) ||
      liveAgentRuns.find((r) => Number(r.inflightCount) > 0) ||
      liveAgentRuns[0];
    const inflightCount = liveAgentRuns.reduce(
      (sum, r) => sum + Math.max(0, Number(r.inflightCount) || 0),
      0,
    );
    const activeTarget =
      displayedAgentRun && (displayedAgentRun.pid || displayedAgentRun.windowId || displayedAgentRun.appName)
        ? {
            pid: displayedAgentRun.pid || null,
            windowId: displayedAgentRun.windowId || null,
            appName: displayedAgentRun.appName || '',
            title:
              st.activeTarget &&
              st.activeTarget.pid === displayedAgentRun.pid &&
              (!displayedAgentRun.windowId || st.activeTarget.windowId === displayedAgentRun.windowId)
                ? st.activeTarget.title || ''
                : '',
          }
        : st.activeTarget || null;
    return {
      active: true,
      runKey: displayedAgentRun.runKey || 'active',
      inflightCount,
      lastActivityAt: st.lastActivityAt || 0,
      activeTarget,
      conversationId: displayedAgentRun.conversationId || st.activeConversationId || '',
    };
  }

  async function listWatchdogWindows() {
    if (typeof discovery?.listWindowsOnly === 'function') {
      const snap = await discovery.listWindowsOnly({ force: false }).catch(() => null);
      return Array.isArray(snap?.windows) ? snap.windows : [];
    }
    if (!discovery?.getSnapshot) return [];
    const snap = await discovery.getSnapshot({ force: false }).catch(() => null);
    return Array.isArray(snap?.windows) ? snap.windows : [];
  }

  async function handleActionAnnotate({ tool, args, pid, windowId, durationMs = ACTION_BUBBLE_DURATION_MS }) {
    if (isClosing() || destroyed) return;
    const space = await resolveWindowCoordinateSpace({ pid, windowId });
    const { windowBounds, screenshotSize, displayId } = space;
    const cursorHint =
      args?.x === undefined && args?.to_x === undefined ? extractCursorHintFromToolArgs(tool, args) : null;
    const rawX = Number(args?.x ?? args?.to_x ?? cursorHint?.x);
    const rawY = Number(args?.y ?? args?.to_y ?? cursorHint?.y);
    const hasCoords = Number.isFinite(rawX) && Number.isFinite(rawY);
    if (!hasCoords && !windowBounds) return;
    const srcW = screenshotSize?.width || windowBounds?.width || 0;
    const srcH = screenshotSize?.height || windowBounds?.height || 0;
    const bubble = {
      type: 'label',
      x: hasCoords ? rawX : Math.round(srcW * 0.5),
      y: hasCoords ? rawY : Math.min(48, Math.round(srcH * 0.2)),
      label: formatActionBubbleLabel(tool, args),
      color: '#3b82f6',
    };
    const normalized = normalizeAnnotations([bubble], { windowBounds, screenshotSize });
    const helperRes =
      typeof pipManager?.showAnnotations === 'function'
        ? pipManager.showAnnotations({ annotations: normalized, displayId, durationMs })
        : { ok: true, mode: 'ui-fallback' };
    getCoop()?.setAnnotations({
      annotations: normalized,
      pid,
      windowId,
      displayId,
      windowBounds,
      durationMs,
      mode: helperRes?.mode === 'overlay' ? 'overlay' : 'ui-fallback',
    });
  }

  function schedulePassivePoll() {
    if (isClosing() || destroyed || !pipManager || !enablePassivePipObserver) return;
    if (passivePipTimer) {
      clearTimeout(passivePipTimer);
      passivePipTimer = null;
    }
    const idx = Math.max(0, Math.min(passivePollBackoff.length - 1, passivePollStep));
    const waitMs = passivePollBackoff[idx];
    passivePipTimer = setTimeout(async () => {
      passivePipTimer = null;
      await pollPassiveExternalSession();
      schedulePassivePoll();
    }, waitMs);
    passivePipTimer.unref?.();
  }

  function resetPassivePollBackoff() {
    if (passivePollStep === 0) return;
    passivePollStep = 0;
    if (passivePipTimer) {
      schedulePassivePoll();
    }
  }

  async function syncConversationContextIfIdle({ conversationId = '' } = {}) {
    if (
      conversationId ||
      isClosing() ||
      destroyed ||
      !pipManager ||
      !hostInjector ||
      typeof hostInjector.getActiveConversationId !== 'function' ||
      typeof pipManager.setActiveConversation !== 'function'
    ) {
      return;
    }
    if (typeof pipManager.hasActiveRuns === 'function' && pipManager.hasActiveRuns()) {
      return;
    }
    const now = Date.now();
    if (now - lastIdleConvSyncAt < IDLE_CONV_SYNC_TTL_MS) {
      return;
    }
    if (idleConvSyncInFlight) {
      return idleConvSyncInFlight;
    }
    idleConvSyncInFlight = (async () => {
      try {
        const convId = await hostInjector.getActiveConversationId({ timeoutMs: 800 });
        lastIdleConvSyncAt = Date.now();
        if (convId !== null && !isClosing() && !destroyed) {
          await pipManager.setActiveConversation(convId);
        }
      } catch {
        lastIdleConvSyncAt = Date.now();
      } finally {
        idleConvSyncInFlight = null;
      }
    })();
    return idleConvSyncInFlight;
  }

  async function pollActiveConversation() {
    if (
      !pipManager ||
      !hostInjector ||
      typeof hostInjector.getActiveConversationId !== 'function' ||
      conversationChecking ||
      isClosing() ||
      destroyed
    ) {
      return;
    }
    // Zero background overhead when no Computer Use runs are active.
    if (typeof pipManager.hasActiveRuns === 'function' && !pipManager.hasActiveRuns()) {
      return;
    }
    conversationChecking = true;
    try {
      const convId = await hostInjector.getActiveConversationId({ timeoutMs: 800 });
      if (convId !== null && typeof pipManager.setActiveConversation === 'function') {
        await pipManager.setActiveConversation(convId);
      }
    } catch {
      // Never crash sidecar on transient CDP polling errors.
    } finally {
      conversationChecking = false;
    }
  }

  async function pollPassiveExternalSession() {
    if (!pipManager || passivePipChecking || isClosing() || destroyed) return;
    const s = settingsStore.get();
    if (!s.autoPip) {
      passivePollStep = Math.min(passivePollBackoff.length - 1, passivePollStep + 1);
      return;
    }
    const st = pipManager.getStatus();
    const now = Date.now();
    const hasActiveRuns =
      typeof pipManager.hasActiveRuns === 'function'
        ? pipManager.hasActiveRuns()
        : Array.isArray(st.activeRuns) && st.activeRuns.length > 0;
    // Never let passive daemon-session polling override recent direct MCP activity or visible PiP.
    if (
      st.visible ||
      hasActiveRuns ||
      now - st.lastActivityAt < 4_500 ||
      (st.lastDirectActivityAt > 0 && now - st.lastDirectActivityAt < 60_000)
    ) {
      passivePollStep = 0;
      return;
    }
    if (typeof discovery.listDaemonSessions !== 'function' && typeof bridge.listDaemonSessions !== 'function') {
      passivePollStep = Math.min(passivePollBackoff.length - 1, passivePollStep + 1);
      return;
    }

    passivePipChecking = true;
    try {
      const sessions =
        typeof discovery.listDaemonSessions === 'function'
          ? await discovery.listDaemonSessions()
          : await bridge.listDaemonSessions();
      const activeExt = (sessions || []).find(
        (sess) =>
          sess &&
          sess.state === 'active' &&
          sess.session &&
          sess.session !== SESSION_LABEL &&
          Number(sess.idle_seconds ?? 99) <= 10,
      );
      if (!activeExt) {
        passivePollStep = Math.min(passivePollBackoff.length - 1, passivePollStep + 1);
        return;
      }
      passivePollStep = 0;
      discovery.invalidateWindows?.();
      const snap = await discovery.getSnapshot({ force: false }).catch(() => null);
      const existingAlive =
        st.activeTarget &&
        snap?.windows?.find(
          (w) =>
            w.pid === st.activeTarget.pid &&
            (!st.activeTarget.windowId || w.windowId === st.activeTarget.windowId),
        );
      const target =
        snap?.windows?.find((w) => w.inVirtualDisplay && !w.isHostApp) ||
        existingAlive ||
        snap?.windows?.find((w) => !w.isHostApp) ||
        null;
      await pipManager.reportActivity({
        pid: target?.pid || null,
        windowId: target?.windowId || null,
        app: target?.appName || '',
        tool: 'session_active',
        session: String(activeExt.session || ''),
        source: 'passive',
      });
    } catch {
      passivePollStep = Math.min(passivePollBackoff.length - 1, passivePollStep + 1);
      // Passive observer must never crash sidecar.
    } finally {
      passivePipChecking = false;
    }
  }

  function reconcileOwnedDisplays(displays, displaysKnown = true) {
    if (!displaysKnown || !Array.isArray(displays) || ownedDisplayIds.size === 0) return;
    const liveIds = new Set(displays.map((d) => d.displayId));
    for (const id of [...ownedDisplayIds]) {
      if (!liveIds.has(id)) {
        ownedDisplayIds.delete(id);
      }
    }
  }

  function start() {
    if (isClosing() || destroyed) return;
    if (pipManager && enablePassivePipObserver) {
      schedulePassivePoll();
    }
    if (pipManager && hostInjector && enableConversationWatcher && !conversationWatchTimer) {
      conversationWatchTimer = setInterval(pollActiveConversation, CONVERSATION_WATCH_INTERVAL_MS);
      conversationWatchTimer.unref?.();
    }
  }

  function destroy() {
    destroyed = true;
    if (passivePipTimer) {
      clearTimeout(passivePipTimer);
      passivePipTimer = null;
    }
    if (conversationWatchTimer) {
      clearInterval(conversationWatchTimer);
      conversationWatchTimer = null;
    }
  }

  return {
    surfacePipForCoopAttention,
    hasActiveAgentRun,
    getWatchdogRunContext,
    listWatchdogWindows,
    handleActionAnnotate,
    schedulePassivePoll,
    resetPassivePollBackoff,
    syncConversationContextIfIdle,
    pollActiveConversation,
    pollPassiveExternalSession,
    reconcileOwnedDisplays,
    start,
    destroy,
  };
}

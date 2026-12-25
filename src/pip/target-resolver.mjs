// Target window discovery, miss cooldown caching, bounds/coordinate-space, host anchor & conversation resolution (`src/pip/target-resolver.mjs`).

import { buildAppMatchTokens } from './app-match.mjs';
import { normalizeSizePair } from './cursor-engine.mjs';

export const CONV_SYNC_FRESHNESS_MS = 250;
export const ANCHOR_CACHE_TTL_MS = 4_000;
export const DEFAULT_TRANSCRIPT_RETRY_DELAY_MS = 80;
export const DISCOVERY_MISS_COOLDOWN_MS = 1_500;
const MAX_DISCOVERY_MISS_ENTRIES = 32;

export function matchWindowByTarget(windows, { pid = null, windowId = null, app = '' } = {}) {
  const list = Array.isArray(windows) ? windows : [];
  const numPid = Number(pid);
  const numWid = Number(windowId);
  if (Number.isInteger(numPid) && numPid > 0 && Number.isInteger(numWid) && numWid > 0) {
    const exact = list.find((w) => w.pid === numPid && w.windowId === numWid);
    if (exact) return exact;
  }
  if (Number.isInteger(numPid) && numPid > 0) {
    const byPid = list.find((w) => w.pid === numPid);
    if (byPid) return byPid;
  }
  if (Number.isInteger(numWid) && numWid > 0) {
    const byWid = list.find((w) => w.windowId === numWid);
    if (byWid) return byWid;
  }
  const tokens = buildAppMatchTokens(app);
  if (tokens.length > 0) {
    const exactApp = list.find((w) => {
      const a = String(w.appName || '').trim().toLowerCase();
      return tokens.includes(a);
    });
    if (exactApp) return exactApp;
    const partial = list.find((w) => {
      const a = String(w.appName || '').trim().toLowerCase();
      const t = String(w.title || '').trim().toLowerCase();
      return tokens.some((tok) => tok.length >= 2 && (a.includes(tok) || t.includes(tok)));
    });
    if (partial) return partial;
  }
  return null;
}

export function anchorRectsEqual(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

export function createTargetResolver({
  discovery = null,
  resolveCoordinateSpace = null,
  getAnchorBounds = null,
  anchorCacheTtlMs = ANCHOR_CACHE_TTL_MS,
  getActiveConversationId = null,
  resolveCallerConversation = null,
  transcriptRetryDelayMs = DEFAULT_TRANSCRIPT_RETRY_DELAY_MS,
  isDestroyed = () => false,
  onConversationChanged = null,
} = {}) {
  const discoveryMissAt = new Map();
  // null = host conversation context unknown (unit tests / no CDP); '' = non-conversation page; '<id>' = active chat.
  let activeConversationId = null;
  let lastConversationSyncAt = 0;
  let cachedAnchorRect = null;
  let cachedAnchorAt = 0;

  function getActiveConversation() {
    return activeConversationId;
  }

  function syncActiveConversation(nextConvId) {
    const normalized =
      nextConvId === null || nextConvId === undefined ? null : String(nextConvId).trim();
    lastConversationSyncAt = Date.now();
    if (normalized === activeConversationId) {
      return { changed: false, conversationId: activeConversationId };
    }
    activeConversationId = normalized;
    cachedAnchorAt = 0;
    return { changed: true, conversationId: activeConversationId };
  }

  async function resolveLiveConversationId({ reconcileOnChange = true } = {}) {
    if (typeof getActiveConversationId !== 'function') return null;
    try {
      const convId = await getActiveConversationId();
      if (typeof convId === 'string') {
        const changed = convId !== activeConversationId;
        activeConversationId = convId;
        lastConversationSyncAt = Date.now();
        if (changed && reconcileOnChange && typeof onConversationChanged === 'function') {
          await onConversationChanged(convId);
        }
        return convId;
      }
      return null;
    } catch {
      return null;
    }
  }

  async function refreshConversationIfStale({ reconcileOnChange = true } = {}) {
    if (
      typeof getActiveConversationId !== 'function' ||
      Date.now() - lastConversationSyncAt <= CONV_SYNC_FRESHNESS_MS
    ) {
      return null;
    }
    return resolveLiveConversationId({ reconcileOnChange });
  }

  function hasTranscriptResolver() {
    return typeof resolveCallerConversation === 'function';
  }

  async function lookupTranscriptConversation(query, { allowRetry = false } = {}) {
    if (typeof resolveCallerConversation !== 'function') return '';
    try {
      const first = String((await resolveCallerConversation(query)) || '').trim();
      if (first) return first;
      if (allowRetry && transcriptRetryDelayMs > 0 && !isDestroyed()) {
        await new Promise((r) => setTimeout(r, transcriptRetryDelayMs));
        if (isDestroyed()) return '';
        return String((await resolveCallerConversation(query)) || '').trim();
      }
      return '';
    } catch {
      return '';
    }
  }

  function invalidateDiscoveryWindows() {
    if (typeof discovery?.invalidateWindows === 'function') {
      discovery.invalidateWindows();
    } else {
      discovery?.invalidate?.();
    }
  }

  async function listWindowsFromDiscovery({ force = false } = {}) {
    if (!discovery) return [];
    if (typeof discovery.listWindowsOnly === 'function') {
      const snap = await discovery.listWindowsOnly({ force });
      return Array.isArray(snap?.windows) ? snap.windows : [];
    }
    if (typeof discovery.getSnapshot === 'function') {
      const snap = await discovery.getSnapshot({ force });
      return Array.isArray(snap?.windows) ? snap.windows : [];
    }
    return [];
  }

  async function resolveTargetFromDiscovery({ pid = null, windowId = null, app = '', forceRefresh = false } = {}) {
    const numPid = Number(pid);
    const numWid = Number(windowId);
    const hasPid = Number.isInteger(numPid) && numPid > 0;
    const hasWid = Number.isInteger(numWid) && numWid > 0;
    const cleanApp = String(app || '').trim();

    if (discovery && (hasPid || hasWid || cleanApp)) {
      const missKey = `${hasPid ? numPid : 0}:${hasWid ? numWid : 0}:${cleanApp.toLowerCase()}`;
      try {
        let windows = await listWindowsFromDiscovery({ force: forceRefresh });
        let hit = matchWindowByTarget(windows, {
          pid: hasPid ? numPid : null,
          windowId: hasWid ? numWid : null,
          app: cleanApp,
        });
        if (!hit && !forceRefresh) {
          const now = Date.now();
          const prevMiss = discoveryMissAt.get(missKey) || 0;
          if (now - prevMiss >= DISCOVERY_MISS_COOLDOWN_MS) {
            windows = await listWindowsFromDiscovery({ force: true });
            hit = matchWindowByTarget(windows, {
              pid: hasPid ? numPid : null,
              windowId: hasWid ? numWid : null,
              app: cleanApp,
            });
            if (!hit) {
              if (discoveryMissAt.size >= MAX_DISCOVERY_MISS_ENTRIES) {
                const oldest = discoveryMissAt.keys().next().value;
                if (oldest !== undefined) discoveryMissAt.delete(oldest);
              }
              discoveryMissAt.set(missKey, Date.now());
            }
          }
        }
        if (hit) {
          discoveryMissAt.delete(missKey);
          return {
            pid: hit.pid,
            windowId: hit.windowId,
            appName: hit.appName || cleanApp,
            bounds: hit.bounds || null,
          };
        }
      } catch {
        // Fall through to explicit target fields below.
      }
    }

    if (hasPid && hasWid) {
      return { pid: numPid, windowId: numWid, appName: cleanApp, bounds: null };
    }
    if (hasPid) {
      return { pid: numPid, windowId: null, appName: cleanApp, bounds: null };
    }
    return null;
  }

  async function resolveFallbackRecommendedTarget() {
    if (!discovery || typeof discovery.getSnapshot !== 'function') return null;
    try {
      const snap = await discovery.getSnapshot();
      if (isDestroyed()) return null;
      const pick =
        (snap?.recommendedTarget &&
          snap.windows?.find(
            (w) =>
              w.pid === snap.recommendedTarget.pid &&
              w.windowId === snap.recommendedTarget.windowId,
          )) ||
        snap?.windows?.[0] ||
        null;
      if (pick && pick.pid && pick.windowId) {
        return {
          target: {
            pid: pick.pid,
            windowId: pick.windowId,
            appName: pick.appName || pick.title || '',
          },
          bounds: pick.bounds || null,
        };
      }
      return null;
    } catch {
      // Non-fatal; frontend pollState will still pick a window if discovery recovers.
      return null;
    }
  }

  async function resolveTargetBounds(target) {
    if (!target?.pid || !discovery) return null;
    try {
      let windows = await listWindowsFromDiscovery({ force: false });
      let hit = matchWindowByTarget(windows, { pid: target.pid, windowId: target.windowId });
      if (!hit) {
        windows = await listWindowsFromDiscovery({ force: true });
        hit = matchWindowByTarget(windows, { pid: target.pid, windowId: target.windowId });
      }
      if (hit && !target.windowId && hit.windowId) {
        target.windowId = hit.windowId;
        if (hit.appName) target.appName = hit.appName;
      }
      return hit?.bounds || null;
    } catch {
      return null;
    }
  }

  async function resolveTargetSpace(target, run = null) {
    let windowBounds = run?.lastBounds || null;
    let screenshotSize = normalizeSizePair(run?.lastScreenshotSize);

    if (target?.pid && !target?.windowId && discovery) {
      const discoveredBounds = await resolveTargetBounds(target);
      if (discoveredBounds && !windowBounds) {
        windowBounds = discoveredBounds;
      }
    }

    if (typeof resolveCoordinateSpace === 'function' && target?.pid && target?.windowId) {
      try {
        const space = await resolveCoordinateSpace({
          pid: target.pid,
          windowId: target.windowId,
        });
        if (space && typeof space === 'object') {
          const wb = space.windowBounds;
          if (
            wb &&
            Number.isFinite(Number(wb.width)) &&
            Number(wb.width) >= 16 &&
            Number.isFinite(Number(wb.height)) &&
            Number(wb.height) >= 16
          ) {
            windowBounds = {
              x: Number(wb.x || 0),
              y: Number(wb.y || 0),
              width: Number(wb.width),
              height: Number(wb.height),
            };
          }
          const nextShot = normalizeSizePair(space.screenshotSize);
          if (nextShot) {
            screenshotSize = nextShot;
          }
        }
      } catch {
        // Fall back to resolveTargetBounds / cached bounds below.
      }
    }

    if (!windowBounds) {
      windowBounds = await resolveTargetBounds(target);
    }
    if (run) {
      const sameTarget =
        !target ||
        (run.activeTarget?.pid === target.pid && run.activeTarget?.windowId === target.windowId);
      if (sameTarget) {
        if (windowBounds) run.lastBounds = windowBounds;
        if (screenshotSize) run.lastScreenshotSize = screenshotSize;
      }
    }
    return { windowBounds, screenshotSize };
  }

  async function resolveAnchorBounds({ force = false } = {}) {
    if (typeof getAnchorBounds !== 'function') return null;
    const now = Date.now();
    if (!force && anchorCacheTtlMs > 0 && cachedAnchorRect && now - cachedAnchorAt < anchorCacheTtlMs) {
      return cachedAnchorRect;
    }
    try {
      const rect = await getAnchorBounds();
      if (
        rect &&
        typeof rect === 'object' &&
        Number.isFinite(rect.x) &&
        Number.isFinite(rect.y) &&
        Number.isFinite(rect.width) &&
        Number.isFinite(rect.height) &&
        rect.width >= 260 &&
        rect.height >= 180
      ) {
        const normalized = {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        };
        cachedAnchorRect = normalized;
        cachedAnchorAt = Date.now();
        return normalized;
      }
      cachedAnchorRect = null;
      cachedAnchorAt = 0;
      return null;
    } catch {
      return null;
    }
  }

  return {
    getActiveConversation,
    syncActiveConversation,
    resolveLiveConversationId,
    refreshConversationIfStale,
    lookupTranscriptConversation,
    hasTranscriptResolver,
    invalidateDiscoveryWindows,
    listWindowsFromDiscovery,
    resolveTargetFromDiscovery,
    resolveFallbackRecommendedTarget,
    resolveTargetBounds,
    resolveTargetSpace,
    resolveAnchorBounds,
    anchorRectsEqual,
  };
}

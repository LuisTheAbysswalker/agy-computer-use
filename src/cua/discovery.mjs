// Window, virtual display, session & permission discovery (`src/cua/discovery.mjs`).

import { STATE_CACHE_TTL_MS } from '../shared/constants.mjs';
import { extractStructuredContent } from './bridge.mjs';

const IGNORED_TITLES = new Set(['Save Panel Accessory View']);
const IGNORED_APP_NAMES = new Set([
  'Window Server',
  'WindowManager',
  'Dock',
  'Control Center',
  'Notification Center',
  'SystemUIServer',
  'Spotlight',
  'Wallpaper',
  'ScreenSharing',
  'UniversalControl',
  '通用控制',
  'WebThumbnailExtension',
  'WebThumbnailExte',
  'WidgetConfigurationExtension',
  'agy-pip-helper',
]);

function findContainingDisplay(bounds, displays) {
  if (!bounds || !Array.isArray(displays) || displays.length === 0) return null;
  const x = Number(bounds.x);
  const y = Number(bounds.y);
  const w = Number(bounds.width);
  const h = Number(bounds.height);
  if (!Number.isFinite(x) || !Number.isFinite(y) || w <= 0 || h <= 0) return null;

  const cx = x + w / 2;
  const cy = y + h / 2;
  for (const d of displays) {
    if (cx >= d.x && cx <= d.x + d.width && cy >= d.y && cy <= d.y + d.height) {
      return d;
    }
  }

  // Fallback: oversized window with >50% of its area overlapping a virtual display.
  const area = w * h;
  let best = null;
  let bestRatio = 0.5;
  for (const d of displays) {
    const ox = Math.max(0, Math.min(x + w, d.x + d.width) - Math.max(x, d.x));
    const oy = Math.max(0, Math.min(y + h, d.y + d.height) - Math.max(y, d.y));
    const ratio = (ox * oy) / area;
    if (ratio > bestRatio) {
      bestRatio = ratio;
      best = d;
    }
  }
  return best;
}

function extractSessionDisplayIds(s) {
  const rawList = Array.isArray(s?.display_ids)
    ? s.display_ids
    : Array.isArray(s?.displayIds)
      ? s.displayIds
      : Array.isArray(s?.displays)
        ? s.displays.map((d) => (d && typeof d === 'object' ? (d.display_id ?? d.displayId ?? d.id) : d))
        : s?.display_id !== undefined && s?.display_id !== null
          ? [s.display_id]
          : s?.displayId !== undefined && s?.displayId !== null
            ? [s.displayId]
            : [];
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    const id = Number(item);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function normalizeSession(s) {
  const rawSession = typeof s?.session === 'string' ? s.session.trim() : '';
  const isSentinelImplicit = rawSession.toLowerCase() === '(implicit)';
  const session = isSentinelImplicit ? '' : rawSession;
  const implicitFlag = s?.implicit ?? s?.is_implicit ?? s?.isImplicit;
  const implicit = implicitFlag !== undefined ? Boolean(implicitFlag) || !session : !session;
  const ownerShortId = String(s?.owner_short_id ?? s?.ownerShortId ?? '').trim();
  const displayIds = extractSessionDisplayIds(s);
  const rawIdle = Number(s?.idle_seconds ?? s?.idleSeconds ?? 0);
  const idleSeconds = Number.isFinite(rawIdle) ? rawIdle : 0;

  return {
    session,
    implicit,
    ownerShortId,
    displayIds,
    clientKind: String(s?.client_kind ?? s?.clientKind ?? s?.transport ?? 'mcp'),
    idleSeconds,
    recordingActive: Boolean(s?.recording_active ?? s?.recordingActive),
    cursorVisible: Boolean(s?.cursor_visible ?? s?.cursorVisible),
  };
}

/**
 * Pure filtering, virtual-display matching, and auto-follow ranking.
 */
export function analyzeTargets({
  windows = [],
  displays = [],
  sessions = [],
  ownAppNames = ['Antigravity'],
} = {}) {
  const normalizedDisplays = (displays || []).map((d) => ({
    displayId: Number(d.display_id ?? d.displayId),
    name: String(d.name || 'Agent Desktop'),
    x: Number(d.x || 0),
    y: Number(d.y || 0),
    width: Number(d.width || 0),
    height: Number(d.height || 0),
  }));

  const cleanedWindows = [];
  for (const w of windows || []) {
    if (!w || !w.pid || !w.window_id) continue;
    if (w.kind === 'window_sharing_indicator') continue;
    if (IGNORED_TITLES.has(w.title)) continue;
    if (IGNORED_APP_NAMES.has(w.app_name)) continue;

    const bounds = w.bounds || {};
    const width = Number(bounds.width || 0);
    const height = Number(bounds.height || 0);
    if (width < 48 || height < 48) continue;

    const matchedDisplay = findContainingDisplay(bounds, normalizedDisplays);
    const onScreen = Boolean(w.is_on_screen);
    if (!onScreen && !matchedDisplay) continue;

    const appName = String(w.app_name || 'App');
    const title = String(w.title || appName);
    const isHostApp = ownAppNames.some((n) => appName.toLowerCase() === n.toLowerCase());

    cleanedWindows.push({
      pid: Number(w.pid),
      windowId: Number(w.window_id),
      appName,
      title,
      bounds: {
        x: Math.round(Number(bounds.x || 0)),
        y: Math.round(Number(bounds.y || 0)),
        width: Math.round(width),
        height: Math.round(height),
      },
      isOnScreen: onScreen,
      zIndex: typeof w.z_index === 'number' ? w.z_index : 999,
      inVirtualDisplay: Boolean(matchedDisplay),
      displayId: matchedDisplay ? matchedDisplay.displayId : null,
      isHostApp,
    });
  }

  // Sort: virtual-display windows first, then non-host apps, then frontmost z-index.
  cleanedWindows.sort((a, b) => {
    if (a.inVirtualDisplay !== b.inVirtualDisplay) return a.inVirtualDisplay ? -1 : 1;
    if (a.isHostApp !== b.isHostApp) return a.isHostApp ? 1 : -1;
    if (a.zIndex !== b.zIndex) return a.zIndex - b.zIndex;
    return a.appName.localeCompare(b.appName);
  });

  const displayIdsBySession = new Map();
  for (const d of displays || []) {
    if (!d || typeof d !== 'object') continue;
    const dispId = Number(d.display_id ?? d.displayId);
    if (!Number.isInteger(dispId) || dispId <= 0) continue;
    const ownerSession = typeof d.session === 'string' ? d.session.trim() : '';
    if (!ownerSession) continue;
    if (!displayIdsBySession.has(ownerSession)) displayIdsBySession.set(ownerSession, []);
    displayIdsBySession.get(ownerSession).push(dispId);
  }

  const activeSessions = (sessions || [])
    .filter((s) => s && s.state === 'active')
    .map((s) => {
      const normalized = normalizeSession(s);
      if (!normalized.implicit && normalized.session && displayIdsBySession.has(normalized.session)) {
        const merged = new Set(normalized.displayIds);
        for (const id of displayIdsBySession.get(normalized.session)) {
          merged.add(id);
        }
        normalized.displayIds = [...merged];
      }
      return normalized;
    });

  const recommendedTarget =
    cleanedWindows.find((w) => w.inVirtualDisplay && !w.isHostApp) ||
    cleanedWindows.find((w) => !w.isHostApp) ||
    cleanedWindows[0] ||
    null;

  return {
    windows: cleanedWindows,
    displays: normalizedDisplays,
    sessions: activeSessions,
    recommendedTarget: recommendedTarget
      ? { pid: recommendedTarget.pid, windowId: recommendedTarget.windowId }
      : null,
  };
}

export class DiscoveryService {
  #bridge;
  #cacheTtlMs;
  #permissionsTtlMs;
  #sessionsTtlMs;
  #displaysTtlMs;
  #cached = null;
  #cachedAt = 0;
  #cachedWindowsOnly = null;
  #cachedWindowsOnlyAt = 0;
  #cachedDisplays = null;
  #cachedDisplaysAt = 0;
  #cachedPermissions = null;
  #cachedPermissionsAt = 0;
  #cachedSessions = null;
  #cachedSessionsAt = 0;
  #inFlight = null;
  #inFlightGen = 0;
  #windowsOnlyInFlight = null;
  #windowsOnlyInFlightGen = 0;
  #sessionsInFlight = null;
  #generation = 0;
  #sessionsGen = 0;
  #permissionsGen = 0;

  constructor(
    bridge,
    {
      cacheTtlMs = STATE_CACHE_TTL_MS,
      permissionsTtlMs = 15_000,
      sessionsTtlMs = 3_000,
      displaysTtlMs = 5_000,
    } = {},
  ) {
    this.#bridge = bridge;
    this.#cacheTtlMs = cacheTtlMs;
    this.#permissionsTtlMs = permissionsTtlMs;
    this.#sessionsTtlMs = sessionsTtlMs;
    this.#displaysTtlMs = displaysTtlMs;
  }

  invalidate() {
    this.#generation += 1;
    this.#sessionsGen += 1;
    this.#permissionsGen += 1;
    this.#cached = null;
    this.#cachedAt = 0;
    this.#cachedWindowsOnly = null;
    this.#cachedWindowsOnlyAt = 0;
    this.#cachedDisplays = null;
    this.#cachedDisplaysAt = 0;
    this.#cachedPermissions = null;
    this.#cachedPermissionsAt = 0;
    this.#cachedSessions = null;
    this.#cachedSessionsAt = 0;
    this.#sessionsInFlight = null;
  }

  /**
   * Invalidate only window/display snapshot cache while preserving granted permissions
   * and recent daemon session polls within their TTLs.
   */
  invalidateWindows() {
    this.#generation += 1;
    this.#cached = null;
    this.#cachedAt = 0;
    this.#cachedWindowsOnly = null;
    this.#cachedWindowsOnlyAt = 0;
    this.#cachedDisplays = null;
    this.#cachedDisplaysAt = 0;
  }

  async listDaemonSessions({ force = false, fallbackToMcp = false } = {}) {
    const bridgeStatus = typeof this.#bridge.getStatus === 'function' ? this.#bridge.getStatus() : { binaryFound: true };
    if (bridgeStatus && bridgeStatus.binaryFound === false) {
      return [];
    }

    const now = Date.now();
    if (
      !force &&
      this.#sessionsTtlMs > 0 &&
      this.#cachedSessions !== null &&
      now - this.#cachedSessionsAt < this.#sessionsTtlMs
    ) {
      return this.#cachedSessions;
    }

    if (
      !force &&
      this.#sessionsInFlight &&
      this.#sessionsInFlight.gen === this.#sessionsGen &&
      (!fallbackToMcp || this.#sessionsInFlight.fallbackToMcp)
    ) {
      return this.#sessionsInFlight.promise;
    }

    const sGen = this.#sessionsGen;
    const promise = (async () => {
      let sessions;
      if (typeof this.#bridge.listDaemonSessions === 'function') {
        try {
          const daemonSessions = await this.#bridge.listDaemonSessions();
          if (Array.isArray(daemonSessions)) sessions = daemonSessions;
        } catch (err) {
          if (!fallbackToMcp) throw err;
          // Fall back to lease-scoped MCP list_sessions if CLI subcommand is unavailable.
        }
      }
      if (!sessions) {
        if (!fallbackToMcp) {
          return [];
        }
        const res = await this.#bridge.callTool('list_sessions', {});
        sessions = extractStructuredContent(res)?.sessions || [];
      }
      if (sGen === this.#sessionsGen) {
        this.#cachedSessions = sessions;
        this.#cachedSessionsAt = Date.now();
      }
      return sessions;
    })().finally(() => {
      if (this.#sessionsInFlight?.promise === promise) {
        this.#sessionsInFlight = null;
      }
    });

    this.#sessionsInFlight = { gen: sGen, fallbackToMcp: Boolean(fallbackToMcp), promise };
    return promise;
  }

  /**
   * Lightweight window + virtual-display lookup that avoids spawning `cua-driver sessions --json`
   * and skips `check_permissions`. Used by hot paths (preflight, PiP activity, Watchdog, X-Ray).
   */
  async listWindowsOnly({ force = false } = {}) {
    const now = Date.now();
    if (!force && this.#cached && now - this.#cachedAt < this.#cacheTtlMs) {
      return {
        windows: this.#cached.windows,
        displays: this.#cached.displays,
        displaysKnown: this.#cached.displaysKnown,
        updatedAt: this.#cached.updatedAt,
      };
    }
    if (!force && this.#cachedWindowsOnly && now - this.#cachedWindowsOnlyAt < this.#cacheTtlMs) {
      return this.#cachedWindowsOnly;
    }
    if (!force && this.#windowsOnlyInFlight && this.#windowsOnlyInFlightGen === this.#generation) {
      return this.#windowsOnlyInFlight;
    }

    const gen = this.#generation;
    const req = this.#fetchWindowsOnly(gen, { force }).finally(() => {
      if (this.#windowsOnlyInFlight === req) {
        this.#windowsOnlyInFlight = null;
      }
    });
    this.#windowsOnlyInFlight = req;
    this.#windowsOnlyInFlightGen = gen;
    return req;
  }

  async #fetchWindowsOnly(gen, { force = false } = {}) {
    const bridgeStatus = typeof this.#bridge.getStatus === 'function' ? this.#bridge.getStatus() : { binaryFound: true };
    if (bridgeStatus && bridgeStatus.binaryFound === false) {
      return {
        windows: [],
        displays: [],
        displaysKnown: false,
        updatedAt: Date.now(),
      };
    }

    const now = Date.now();
    const reuseDisplays =
      !force &&
      this.#displaysTtlMs > 0 &&
      this.#cachedDisplays !== null &&
      now - this.#cachedDisplaysAt < this.#displaysTtlMs;

    const [winRes, dispRes] = await Promise.allSettled([
      this.#bridge.callTool('list_windows', {}),
      reuseDisplays
        ? Promise.resolve({ reused: true, displays: this.#cachedDisplays })
        : this.#bridge.callTool('agent_display', { action: 'list' }),
    ]);

    if (winRes.status === 'rejected') {
      throw winRes.reason;
    }

    const windowsRaw = extractStructuredContent(winRes.value)?.windows || [];
    let displaysKnown = false;
    let displaysRaw = [];
    if (dispRes.status === 'fulfilled') {
      displaysKnown = true;
      if (dispRes.value?.reused) {
        displaysRaw = dispRes.value.displays;
      } else {
        displaysRaw = extractStructuredContent(dispRes.value)?.displays || [];
        if (gen === this.#generation) {
          this.#cachedDisplays = displaysRaw;
          this.#cachedDisplaysAt = Date.now();
        }
      }
    }

    const analyzed = analyzeTargets({
      windows: windowsRaw,
      displays: displaysRaw,
      sessions: [],
    });
    const result = {
      windows: analyzed.windows,
      displays: analyzed.displays,
      displaysKnown,
      updatedAt: Date.now(),
    };
    if (gen === this.#generation) {
      this.#cachedWindowsOnly = result;
      this.#cachedWindowsOnlyAt = Date.now();
    }
    return result;
  }

  async getSnapshot({ force = false } = {}) {
    const now = Date.now();
    if (!force && this.#cached && now - this.#cachedAt < this.#cacheTtlMs) {
      return this.#cached;
    }

    // Coalesce concurrent non-forced reads that belong to the current invalidation generation.
    if (!force && this.#inFlight && this.#inFlightGen === this.#generation) {
      return this.#inFlight;
    }

    const gen = this.#generation;
    const req = this.#fetchFresh(gen, { force }).finally(() => {
      if (this.#inFlight === req) {
        this.#inFlight = null;
      }
    });
    this.#inFlight = req;
    this.#inFlightGen = gen;
    return req;
  }

  async #fetchFresh(gen, { force = false } = {}) {
    const bridgeStatus = this.#bridge.getStatus();
    if (!bridgeStatus.binaryFound) {
      return {
        status: 'binary_missing',
        bridge: bridgeStatus,
        permissions: null,
        windows: [],
        displays: [],
        sessions: [],
        recommendedTarget: null,
        updatedAt: Date.now(),
      };
    }

    const now = Date.now();
    const permGen = this.#permissionsGen;
    const reusePerms =
      !force &&
      this.#permissionsTtlMs > 0 &&
      this.#cachedPermissions &&
      this.#cachedPermissions.accessibility &&
      this.#cachedPermissions.screenRecording &&
      now - this.#cachedPermissionsAt < this.#permissionsTtlMs;

    const fetchSessions = () => this.listDaemonSessions({ force, fallbackToMcp: true });

    const fetchPermissions = async () => {
      if (reusePerms) return { reused: true, permissions: this.#cachedPermissions };
      const res = await this.#bridge.callTool('check_permissions', {});
      const normalized = normalizePermissions(extractStructuredContent(res));
      if (permGen === this.#permissionsGen && normalized) {
        this.#cachedPermissions = normalized;
        this.#cachedPermissionsAt = Date.now();
      }
      return { reused: false, permissions: normalized };
    };

    const [winRes, dispRes, sessRes, permRes] = await Promise.allSettled([
      this.#bridge.callTool('list_windows', {}),
      this.#bridge.callTool('agent_display', { action: 'list' }),
      fetchSessions(),
      fetchPermissions(),
    ]);

    if (winRes.status === 'rejected') {
      throw winRes.reason;
    }

    const displaysKnown = dispRes.status === 'fulfilled';
    const windowsRaw = extractStructuredContent(winRes.value)?.windows || [];
    const displaysRaw = displaysKnown
      ? extractStructuredContent(dispRes.value)?.displays || []
      : [];
    const sessionsRaw = sessRes.status === 'fulfilled' && Array.isArray(sessRes.value)
      ? sessRes.value
      : [];
    const permissions =
      permRes.status === 'fulfilled'
        ? permRes.value.permissions
        : null;

    const analyzed = analyzeTargets({
      windows: windowsRaw,
      displays: displaysRaw,
      sessions: sessionsRaw,
    });

    const snapshot = {
      status:
        permissions && (!permissions.accessibility || !permissions.screenRecording)
          ? 'permissions_needed'
          : 'ready',
      bridge: this.#bridge.getStatus(),
      permissions,
      displaysKnown,
      ...analyzed,
      updatedAt: Date.now(),
    };

    // Only populate cache if no invalidation occurred while this request was in flight.
    if (gen === this.#generation) {
      const ts = Date.now();
      this.#cached = snapshot;
      this.#cachedAt = ts;
      this.#cachedWindowsOnly = {
        windows: snapshot.windows,
        displays: snapshot.displays,
        displaysKnown: snapshot.displaysKnown,
        updatedAt: snapshot.updatedAt,
      };
      this.#cachedWindowsOnlyAt = ts;
      if (displaysKnown) {
        this.#cachedDisplays = displaysRaw;
        this.#cachedDisplaysAt = ts;
      }
    }
    return snapshot;
  }
}

const VALID_ACCESSIBILITY_SCOPES = new Set(['all_apps', 'per_app']);

export function normalizePermissions(raw) {
  if (!raw || typeof raw !== 'object') return null;

  const acc =
    raw.accessibility ??
    raw.accessibility_granted ??
    raw.permissions?.accessibility;
  const scr =
    raw.screen_recording ??
    raw.screenRecording ??
    raw.screen_recording_granted ??
    raw.permissions?.screen_recording;

  // Fail closed: do not fabricate `true` if the payload has no recognized permission fields.
  if (acc === undefined && scr === undefined) return null;

  const scopeRaw =
    raw.accessibility_scope ??
    raw.accessibilityScope ??
    raw.permissions?.accessibility_scope ??
    raw.permissions?.accessibilityScope ??
    null;
  const accessibilityScope =
    typeof scopeRaw === 'string' && VALID_ACCESSIBILITY_SCOPES.has(scopeRaw.trim().toLowerCase())
      ? scopeRaw.trim().toLowerCase()
      : null;

  const inputMonitoringRaw =
    raw.input_monitoring ??
    raw.inputMonitoring ??
    raw.permissions?.input_monitoring;
  const secureInputRaw =
    raw.secure_event_input_enabled ??
    raw.secureEventInputEnabled ??
    raw.permissions?.secure_event_input_enabled;

  return {
    accessibility: Boolean(acc),
    screenRecording: Boolean(scr),
    ...(accessibilityScope !== null ? { accessibilityScope } : {}),
    ...(typeof inputMonitoringRaw === 'boolean' ? { inputMonitoring: inputMonitoringRaw } : {}),
    ...(typeof secureInputRaw === 'boolean' ? { secureEventInputEnabled: secureInputRaw } : {}),
    raw,
  };
}

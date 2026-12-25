// Modular loopback HTTP server for AGY Computer Use Sidecar (`src/sidecar/server.mjs`).

import { createServer } from 'node:http';
import { createHostSidebarInjector } from '../cdp/injector.mjs';
import { CuaError, CuaMcpBridge } from '../cua/bridge.mjs';
import { FrameCaptureService } from '../cua/capture.mjs';
import { DiscoveryService } from '../cua/discovery.mjs';
import {
  DESKTOP_BROWSER_TOOLS,
  DESKTOP_CORE_TOOLS,
  MINIMAL_TOOLS,
  PACKED_BROWSER_TOOLS,
  PACKED_CORE_TOOLS,
  createToolPolicy,
  isPackedProfile,
} from '../mcp/profiles.mjs';
import { ANNOTATE_SCREEN_TOOL, WAIT_FOR_USER_STEP_TOOL } from '../mcp/proxy.mjs';
import { createPipManager, resolveDefaultRecordingDir } from '../pip/manager.mjs';
import {
  clearRuntimeEndpoint,
  extractCursorHintFromToolArgs,
  writeRuntimeEndpoint,
} from '../pip/runtime-bridge.mjs';
import { resolveCallerConversationFromTranscripts } from '../pip/transcript-attribution.mjs';
import {
  DEFAULT_COMPACT_DIMENSION,
  DEFAULT_JPEG_QUALITY,
  DEFAULT_STREAM_FORMAT,
  PLUGIN_ID,
  PLUGIN_VERSION,
  SESSION_LABEL,
} from '../shared/constants.mjs';
import { DEFAULT_SETTINGS, createSettingsStore, detectAntigravityHostLanguage } from '../shared/settings.mjs';
import { createPluginUpdater } from '../shared/updater.mjs';
import {
  createAuthGuard,
  isAllowedOrigin,
  isLoopbackHost,
} from './auth.mjs';
import {
  FileCache,
  loadHostPreloadScript,
  mapErrorStatus,
  sendJson,
} from './http-utils.mjs';
import { createEventHub } from './events.mjs';
import {
  ACTION_BUBBLE_DURATION_MS,
  createCoopCoordinator,
  formatActionBubbleLabel,
  normalizeAnnotations,
} from './coop.mjs';
import { launchPopoutWindow } from './popout.mjs';
import { createControlRouteHandler } from './routes-control.mjs';
import { createDriverRouteHandler } from './routes-driver.mjs';
import { createStaticRouteHandler } from './static-routes.mjs';
import { createUpdateCoordinator } from './update-coordinator.mjs';
import { createCoopWatchdog } from './watchdog.mjs';
import { createMacroStore } from './macros.mjs';
import { createWindowInspector } from './window-inspector.mjs';

const PACKED_TOOL_UNIVERSE = Object.freeze([
  'apps',
  'computer',
  'browser',
  'recording',
  'annotate_screen',
  'wait_for_user_step',
]);

// Measured from live `cua-driver 0.77.1` packed `tools/list` schemas (approximate across versions).
const PACKED_TOOLS_CATALOG = Object.freeze([
  Object.freeze({
    name: 'apps',
    bytes: 487,
    summary: 'List apps with visible windows ({}), select one by PID ({select}), or launch and select ({launch}).',
  }),
  Object.freeze({
    name: 'computer',
    bytes: 4847,
    summary: 'Live observe/act loop on the app selected with apps: screenshot + numbered controls, up to 12 batched actions, or stop.',
  }),
  Object.freeze({
    name: 'browser',
    bytes: 1204,
    summary: 'Unified browser protocol dispatcher for cua-driver browser actions (page, navigate, click, type, select, dialog, pointer).',
  }),
  Object.freeze({
    name: 'recording',
    bytes: 706,
    summary: 'Unified session trajectory recording dispatcher (start_recording, stop_recording, get_recording_state).',
  }),
]);

function summarizeToolDescription(rawDesc) {
  const text = String(rawDesc || '').trim();
  if (!text) return '';
  const firstPara = text.split(/\r?\n\s*\r?\n/)[0].replace(/\s+/g, ' ').trim();
  const firstSentence = firstPara.split(/(?<=[.!?。！？])\s+/)[0] || firstPara;
  return firstSentence.length > 140 ? `${firstSentence.slice(0, 137)}…` : firstSentence;
}

function extractToolParams(inputSchema) {
  const props = inputSchema?.properties;
  if (!props || typeof props !== 'object') return [];
  const reqSet = new Set(Array.isArray(inputSchema?.required) ? inputSchema.required : []);
  return Object.entries(props)
    .slice(0, 32)
    .map(([name, spec]) => {
      const s = spec && typeof spec === 'object' ? spec : {};
      const type = Array.isArray(s.type)
        ? s.type.join(' | ')
        : String(s.type || (Array.isArray(s.enum) ? 'enum' : 'any'));
      return {
        name,
        type,
        required: reqSet.has(name),
        description: String(s.description || '').replace(/\s+/g, ' ').trim().slice(0, 320),
        enumValues: Array.isArray(s.enum) ? s.enum.slice(0, 12).map(String) : undefined,
      };
    });
}

export async function createLivePaneServer(options = {}) {
  const env = options.env || process.env;
  const fileCache = new FileCache();
  const settingsStore = options.settingsStore || createSettingsStore();
  let capture = null;
  let windowInspector = null;

  const initialSettings = settingsStore.get();
  const bridge =
    options.bridge ||
    new CuaMcpBridge({
      ...(options.bridgeOptions || {}),
      binaryPath: options.bridgeOptions?.binaryPath || initialSettings.customDriverPath || null,
      onDisconnect: () => {
        capture?.clearCache();
        capture?.resetDriverSchema?.();
        windowInspector?.invalidateWindowCoordCache?.();
      },
    });
  const discovery = options.discovery || new DiscoveryService(bridge);
  capture = options.capture || new FrameCaptureService(bridge);
  const macroStore = options.macroStore || createMacroStore({ dataDir: options.dataDir });
  const popoutLauncher = options.launchPopout || launchPopoutWindow;
  const pluginUpdater = options.pluginUpdater || createPluginUpdater();
  const onUpdateApplied = typeof options.onUpdateApplied === 'function' ? options.onUpdateApplied : null;
  const onReloadRequested = typeof options.onReloadRequested === 'function' ? options.onReloadRequested : onUpdateApplied;
  const auth = createAuthGuard({
    adminToken: options.adminToken,
    viewerToken: options.viewerToken,
    env,
  });
  const hostPreload = options.disableHostPreload ? '' : loadHostPreloadScript(env);

  const envPort = parseInt(
    env.ANTIGRAVITY_SIDECAR_WEB_PORT || env.ANTIGRAVITY_SIDECAR_PORT || env.PORT || '',
    10,
  );
  const listenPort =
    options.port !== undefined ? Number(options.port) : Number.isFinite(envPort) ? envPort : 0;

  // Track virtual displays created by this sidecar so we clean them up on shutdown.
  const ownedDisplayIds = new Set();
  let actualOrigin = 'http://127.0.0.1:0';
  let actualPort = 0;
  let closingPromise = null;
  let toolsCatalogCache = { tools: [], fetchedAt: 0 };
  let toolsCatalogInFlight = null;
  let toolsCatalogGen = 0;

  const hostInjector =
    options.hostInjector ||
    (options.enableHostInjector === true
      ? createHostSidebarInjector({
          enabled: initialSettings.leftSidebarEntry,
          getServerInfo: () => ({ port: actualPort, adminToken: auth.adminToken }),
          onHostEvent: (ev) => {
            if (!ev || typeof ev !== 'object' || closingPromise) return;
            if (ev.type === 'host_context' && typeof ev.conversationId === 'string') {
              const cleanConv = ev.conversationId.trim().slice(0, 128);
              if (pipManager && typeof pipManager.setActiveConversation === 'function') {
                void pipManager.setActiveConversation(cleanConv).catch(() => {});
              }
            } else if (ev.type === 'double_esc') {
              coop?.handleDoubleEsc?.();
            }
          },
        })
      : null);

  let pipManager = null;
  let coop = null;
  let watchdog = null;

  const eventHub = createEventHub({
    maxClients: options.maxSseClients,
    maxPluginClients: options.maxPluginSseClients,
    heartbeatMs: options.sseHeartbeatMs,
    getDefaultConversationId: () => pipManager?.getStatus?.().activeConversationId || '',
  });

  windowInspector = createWindowInspector({
    bridge,
    discovery,
    getPipStatus: () => pipManager?.getStatus?.() || null,
  });
  const {
    invalidateWindowCoordCache,
    warmWindowCoordinateSpace,
    findWindowByTarget,
    resolveWindowCoordinateSpace,
    resolveWindowElements,
    getWindowElements,
    getWindowVisualRegions,
  } = windowInspector;

  const defaultCaptureThumbnail =
    options.enableFilmstripCapture === false
      ? null
      : async ({ pid, windowId }) => {
          if (!capture || typeof capture.capture !== 'function') return null;
          const frame = await capture.capture({
            pid,
            windowId,
            maxDimension: 320,
            format: 'jpeg',
            quality: 65,
            bypassMicroCache: false,
          });
          if (!frame || !Buffer.isBuffer(frame.buffer)) return null;
          return { buffer: frame.buffer, mimeType: frame.mimeType || 'image/jpeg' };
        };

  pipManager =
    options.pipManager ||
    (options.enablePipManager === true
      ? createPipManager({
          getServerInfo: () => ({
            origin: actualOrigin,
            port: actualPort,
            adminToken: auth.adminToken,
          }),
          settingsStore,
          discovery,
          bridge,
          resolveWindowElements:
            typeof options.resolveWindowElements === 'function'
              ? options.resolveWindowElements
              : resolveWindowElements,
          resolveCoordinateSpace:
            typeof options.resolveCoordinateSpace === 'function'
              ? options.resolveCoordinateSpace
              : ({ pid, windowId }) => resolveWindowCoordinateSpace({ pid, windowId, groundInput: false }),
          captureThumbnail:
            options.captureThumbnail !== undefined ? options.captureThumbnail : defaultCaptureThumbnail,
          onEvent: (type, payload, opts) => {
            if (type === 'activity' || type === 'pip' || type === 'cursor') {
              resetPassivePollBackoff();
            }
            if (type === 'activity') {
              watchdog?.notifyActivity?.({ lastActivityAt: Date.now() });
            }
            if (type === 'pip') {
              eventHub.broadcast('pip', (client) => {
                const st = getPipStatus({ conversationId: client.conversationId || null });
                return client.isAdmin ? st : redactPipForViewer(st);
              });
              return;
            }
            eventHub.broadcast(type, payload, opts);
          },
          onCoopEvent: (ev) => {
            coop?.handleHelperCoopEvent?.(ev);
          },
          recordingDir: options.recordingDir || '',
          recordingTimeoutMs: options.recordingTimeoutMs,
          destroyGraceMs: options.destroyGraceMs,
          thumbnailMinIntervalMs: options.thumbnailMinIntervalMs,
          getAnchorBounds: () =>
            hostInjector && typeof hostInjector.getHostContentBounds === 'function'
              ? hostInjector.getHostContentBounds()
              : Promise.resolve(null),
          getActiveConversationId: () =>
            hostInjector && typeof hostInjector.getActiveConversationId === 'function'
              ? hostInjector.getActiveConversationId()
              : Promise.resolve(null),
          resolveCallerConversation:
            options.resolveCallerConversation !== undefined
              ? options.resolveCallerConversation
              : (query) => resolveCallerConversationFromTranscripts({ ...query, env }),
          openAuxPaneFallback: () =>
            hostInjector && typeof hostInjector.openAuxPaneInHost === 'function'
              ? hostInjector.openAuxPaneInHost()
              : Promise.resolve({ opened: false, reason: 'no_cdp' }),
          fallbackLauncher: popoutLauncher,
        })
      : null);

  if (pipManager && typeof pipManager.grabNativeFrame === 'function' && typeof capture.setNativeFrameProvider === 'function') {
    capture.setNativeFrameProvider((opts) => pipManager.grabNativeFrame(opts));
  }

  async function surfacePipForCoopAttention(item) {
    if (!pipManager || closingPromise) return;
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

  coop =
    options.coop ||
    createCoopCoordinator({
      settingsStore,
      pauseWaitTimeoutMs: options.pauseWaitTimeoutMs,
      mainDisplayIdleMs: options.mainDisplayIdleMs,
      guardrailTimeoutOverrideMs: options.guardrailTimeoutOverrideMs,
      guidedStepPollIntervalMs: options.guidedStepPollIntervalMs,
      guidedStepTimeoutOverrideMs: options.guidedStepTimeoutOverrideMs,
      onEvent: (type, payload, opts) => {
        eventHub.broadcast(type, payload, { ...(opts || {}), adminOnly: true });
      },
      onSyncCoopConfig: (cfg) => {
        pipManager?.syncCoopConfig?.(cfg);
      },
      onGuardrailRequested: surfacePipForCoopAttention,
      onGuardrailAudited: (ev) => {
        pipManager?.recordGuardrailAudit?.(ev);
      },
      onCoopAttention: surfacePipForCoopAttention,
      hasActiveAgentRun: () => {
        if (!pipManager) return false;
        if (typeof pipManager.hasActiveAgentRun === 'function') {
          return Boolean(pipManager.hasActiveAgentRun());
        }
        const st = pipManager.getStatus?.();
        return (
          Array.isArray(st?.activeRuns) &&
          st.activeRuns.some(
            (r) =>
              r &&
              !r.ended &&
              !r.dismissed &&
              !String(r.runKey || '').startsWith('manual:') &&
              !String(r.runKey || '').startsWith('coop:'),
          )
        );
      },
      onActionAnnotate: async ({ tool, args, pid, windowId, durationMs = ACTION_BUBBLE_DURATION_MS }) => {
        if (closingPromise) return;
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
        coop?.setAnnotations({
          annotations: normalized,
          pid,
          windowId,
          displayId,
          windowBounds,
          durationMs,
          mode: helperRes?.mode === 'overlay' ? 'overlay' : 'ui-fallback',
        });
      },
      onClearAnnotations: () => {
        pipManager?.clearAnnotations?.();
      },
    });

  watchdog =
    options.watchdog ||
    createCoopWatchdog({
      settingsStore,
      pollIntervalMs: options.watchdogPollIntervalMs,
      nowFn: options.watchdogNowFn,
      getRunContext: () => {
        if (!pipManager) return { active: false };
        const st = pipManager.getStatus();
        const liveAgentRuns = Array.isArray(st.activeRuns)
          ? st.activeRuns.filter(
              (r) =>
                r &&
                !r.ended &&
                !r.dismissed &&
                !String(r.runKey || '').startsWith('manual:') &&
                !String(r.runKey || '').startsWith('coop:'),
            )
          : [];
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
      },
      getCoopState: () => coop?.getState?.() || null,
      listWindows: async () => {
        if (typeof discovery?.listWindowsOnly === 'function') {
          const snap = await discovery.listWindowsOnly({ force: false }).catch(() => null);
          return Array.isArray(snap?.windows) ? snap.windows : [];
        }
        if (!discovery?.getSnapshot) return [];
        const snap = await discovery.getSnapshot({ force: false }).catch(() => null);
        return Array.isArray(snap?.windows) ? snap.windows : [];
      },
      onAlertChanged: (alert, meta) => {
        coop?.setWatchdogAlert?.(alert, { surfacePip: Boolean(meta?.newlyDetected) });
      },
    });

  const passivePollBackoff =
    Array.isArray(options.passivePollBackoffMs) && options.passivePollBackoffMs.length > 0
      ? options.passivePollBackoffMs
          .map((v) => Math.max(10, Number(v)))
          .filter((v) => Number.isFinite(v))
      : [5_000, 15_000, 30_000, 60_000];
  let passivePollStep = 0;
  let passivePipTimer = null;
  let passivePipChecking = false;
  let conversationWatchTimer = null;
  let conversationChecking = false;
  const IDLE_CONV_SYNC_TTL_MS = 1_500;
  let lastIdleConvSyncAt = 0;
  let idleConvSyncInFlight = null;

  function schedulePassivePoll() {
    if (closingPromise || !pipManager || options.enablePassivePipObserver === false) return;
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
      closingPromise ||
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
        if (convId !== null && !closingPromise) {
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

  const updateCoordinator = createUpdateCoordinator({
    pluginUpdater,
    settingsStore,
    hostInjector,
    pipManager,
    onUpdateApplied,
    isClosing: () => Boolean(closingPromise),
    startupDelayMs: Number.isFinite(Number(options.updateCheckStartupDelayMs))
      ? Number(options.updateCheckStartupDelayMs)
      : 15_000,
    periodicMs: Number.isFinite(Number(options.updateCheckIntervalMs))
      ? Number(options.updateCheckIntervalMs)
      : 12 * 3600_000,
    idleHotUpdateGraceMs: Number.isFinite(Number(options.idleHotUpdateGraceMs))
      ? Math.max(0, Number(options.idleHotUpdateGraceMs))
      : 30_000,
    idleHotUpdateRetryMs: Number.isFinite(Number(options.idleHotUpdateRetryMs))
      ? Math.max(50, Number(options.idleHotUpdateRetryMs))
      : 30_000,
  });

  const detectHostLang =
    typeof options.detectHostLanguage === 'function'
      ? options.detectHostLanguage
      : () => detectAntigravityHostLanguage({ env });

  function getRecordingStatus() {
    if (typeof pipManager?.getRecordingStatus === 'function') {
      return pipManager.getRecordingStatus();
    }
    return {
      supported: process.platform === 'darwin',
      active: false,
      starting: false,
      stopping: false,
      outputPath: '',
      filename: '',
      dir: String(options.recordingDir || '').trim() || resolveDefaultRecordingDir(),
      pid: null,
      windowId: null,
      appName: '',
      startedAt: 0,
      durationMs: 0,
      frameCount: 0,
      bytes: 0,
      error: null,
    };
  }

  function redactPipForViewer(pipStatus) {
    if (!pipStatus || typeof pipStatus !== 'object') return pipStatus;
    const {
      activeRuns: _omittedRuns,
      activeConversationId: _omittedConv,
      displayedRunKey: _omittedRunKey,
      ...safePip
    } = pipStatus;
    return safePip;
  }

  function getPipStatus(query = {}) {
    if (pipManager) return pipManager.getStatus(query);
    const s = settingsStore.get();
    return {
      supported: process.platform === 'darwin',
      autoPip: s.autoPip,
      corner: s.pipCorner,
      size: s.pipSize,
      autoHideSec: s.pipAutoHideSec,
      visible: false,
      expanded: false,
      pinned: false,
      virtualCursorEnabled: s.pipVirtualCursor !== false,
      activeConversationId: null,
      displayedRunKey: '',
      activeTarget: null,
      activeTargetBounds: null,
      cursor: null,
      actionLabel: '',
      actionTool: '',
      actionApp: '',
      actionEnded: false,
      inflightCount: 0,
      lastActivityAt: 0,
      lastDirectActivityAt: 0,
      recentActivityCount: 0,
      activeRuns: [],
      helperReady: false,
      error: null,
    };
  }

  async function pollActiveConversation() {
    if (
      !pipManager ||
      !hostInjector ||
      typeof hostInjector.getActiveConversationId !== 'function' ||
      conversationChecking ||
      closingPromise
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
    if (!pipManager || passivePipChecking || closingPromise) return;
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

  async function getToolsCatalog({ force = false } = {}) {
    const now = Date.now();
    if (!force && toolsCatalogCache.tools.length > 0 && now - toolsCatalogCache.fetchedAt < 30_000) {
      return toolsCatalogCache.tools;
    }
    if (typeof bridge.listTools !== 'function') {
      return toolsCatalogCache.tools;
    }
    if (!force && toolsCatalogInFlight && toolsCatalogInFlight.gen === toolsCatalogGen) {
      return toolsCatalogInFlight.promise;
    }
    const gen = toolsCatalogGen;
    const promise = (async () => {
      try {
        const rawTools = await bridge.listTools({ timeoutMs: 4_000 });
        const mergedTools = Array.isArray(rawTools) ? [...rawTools] : [];
        if (mergedTools.length > 0) {
          for (const localTool of [ANNOTATE_SCREEN_TOOL, WAIT_FOR_USER_STEP_TOOL]) {
            if (!mergedTools.some((t) => t?.name === localTool.name)) {
              mergedTools.push(localTool);
            }
          }
        }
        const catalog = mergedTools
          .filter((t) => t && typeof t.name === 'string')
          .map((t) => ({
            name: t.name,
            bytes: Buffer.byteLength(JSON.stringify(t)),
            summary: summarizeToolDescription(t.description),
            description: String(t.description || '').trim().slice(0, 2400),
            params: extractToolParams(t.inputSchema),
          }));
        if (gen === toolsCatalogGen) {
          toolsCatalogCache = { tools: catalog, fetchedAt: Date.now() };
        }
        return catalog;
      } catch {
        return toolsCatalogCache.tools;
      }
    })().finally(() => {
      if (toolsCatalogInFlight?.promise === promise) {
        toolsCatalogInFlight = null;
      }
    });
    toolsCatalogInFlight = { gen, promise };
    return promise;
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

  const clearToolsCatalogCache = () => {
    toolsCatalogGen += 1;
    toolsCatalogCache = { tools: [], fetchedAt: 0 };
    toolsCatalogInFlight = null;
  };

  const handleStaticOrPageGet = createStaticRouteHandler({
    fileCache,
    hostPreload,
    auth,
    settingsStore,
    getActualOrigin: () => actualOrigin,
    detectHostLang,
  });

  const driverRoutes = createDriverRouteHandler({
    options,
    bridge,
    discovery,
    capture,
    auth,
    pipManager,
    coop,
    eventHub,
    getPipStatus,
    redactPipForViewer,
    getRecordingStatus,
    getWindowElements,
    getWindowVisualRegions,
    macroStore,
    clearToolsCatalogCache,
    syncConversationContextIfIdle,
  });

  const handleMutatingApi = createControlRouteHandler({
    options,
    bridge,
    discovery,
    capture,
    settingsStore,
    auth,
    hostInjector,
    pipManager,
    coop,
    watchdog,
    macroStore,
    popoutLauncher,
    pluginUpdater,
    updateCoordinator,
    ownedDisplayIds,
    getActualOrigin: () => actualOrigin,
    getPipStatus,
    findWindowByTarget,
    resolveWindowCoordinateSpace,
    warmWindowCoordinateSpace,
    invalidateWindowCoordCache,
    clearToolsCatalogCache,
    invalidateDriverStatusCache: driverRoutes.invalidateDriverStatusCache,
    onStateMutated: (reason) => {
      if (
        reason === 'window_moved_to_display' ||
        reason === 'window_moved_to_main' ||
        reason === 'display_created' ||
        reason === 'display_removed' ||
        reason === 'window_brought_to_front'
      ) {
        invalidateWindowCoordCache();
      }
      eventHub.broadcast('state-hint', { reason });
    },
    onUpdateApplied,
    onReloadRequested,
  });

  const server = createServer(async (req, res) => {
    try {
      if (!isLoopbackHost(req.headers.host)) {
        sendJson(res, 403, { ok: false, code: 'FORBIDDEN_HOST', error: 'Loopback host required' });
        return;
      }
      if (!isAllowedOrigin(req.headers.origin)) {
        sendJson(res, 403, { ok: false, code: 'FORBIDDEN_ORIGIN', error: 'Origin not allowed' });
        return;
      }

      const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
      const pathname = url.pathname;
      const method = (req.method || 'GET').toUpperCase();

      if (method === 'GET' && (await handleStaticOrPageGet(req, res, url, pathname))) {
        return;
      }

      // API routes require at least read auth
      if (pathname.startsWith('/api/')) {
        if (!auth.canRead(req, url)) {
          sendJson(res, 401, { ok: false, code: 'UNAUTHORIZED', error: 'Invalid sidecar token' });
          return;
        }

        if (method === 'GET' && pathname === '/api/health') {
          sendJson(res, 200, {
            ok: true,
            pluginId: PLUGIN_ID,
            version: PLUGIN_VERSION,
            platform: process.platform,
            bridge: bridge.getStatus(),
            captureStats: capture.getStats(),
            ownedDisplayIds: [...ownedDisplayIds],
          });
          return;
        }

        if (method === 'GET' && pathname === '/api/settings') {
          const current = settingsStore.get();
          if (!auth.isAdmin(req, url)) {
            sendJson(res, 200, {
              ok: true,
              settings: {
                streamFormat: current.streamFormat,
                jpegQuality: current.jpegQuality,
                expandedDimension: current.expandedDimension,
                defaultFps: current.defaultFps,
                pipVirtualCursor: current.pipVirtualCursor,
                language: current.language,
              },
              hostLanguage: detectHostLang(),
            });
            return;
          }
          if (url.searchParams.get('compact') === '1') {
            sendJson(res, 200, {
              ok: true,
              settings: current,
              hostLanguage: detectHostLang(),
            });
            return;
          }
          const toolsCatalog = await getToolsCatalog();
          sendJson(res, 200, {
            ok: true,
            settings: current,
            hostLanguage: detectHostLang(),
            defaults: DEFAULT_SETTINGS,
            profileSets: {
              packed: [...PACKED_CORE_TOOLS],
              'packed+browser': [...PACKED_BROWSER_TOOLS],
              desktop: [...DESKTOP_CORE_TOOLS],
              'desktop+browser': [...DESKTOP_BROWSER_TOOLS],
              minimal: [...MINIMAL_TOOLS],
            },
            packedCatalog: PACKED_TOOLS_CATALOG,
            toolsCatalog,
          });
          return;
        }

        if (method === 'GET' && pathname === '/api/activity') {
          if (!auth.isAdmin(req, url)) {
            sendJson(res, 403, {
              ok: false,
              code: 'READ_ONLY_SCOPE',
              error: 'Activity timeline requires sidecar admin token',
            });
            return;
          }
          const limit = Number(url.searchParams.get('limit')) || 25;
          const conversationId = String(url.searchParams.get('conversationId') || '').trim();
          await syncConversationContextIfIdle({ conversationId });
          const items =
            typeof pipManager?.getActivityLog === 'function'
              ? pipManager.getActivityLog({ limit, conversationId })
              : [];
          sendJson(res, 200, { ok: true, items, total: items.length });
          return;
        }

        if (method === 'GET' && pathname === '/api/diagnostics') {
          if (!auth.isAdmin(req, url)) {
            sendJson(res, 403, {
              ok: false,
              code: 'READ_ONLY_SCOPE',
              error: 'Diagnostics require sidecar admin token',
            });
            return;
          }
          const current = settingsStore.get();
          const forceProbe = url.searchParams.get('force') === '1';
          const [snapRes, catalog, telemetryRes, versionRes] = await Promise.all([
            discovery.getSnapshot({ force: forceProbe }).catch(() => null),
            getToolsCatalog({ force: forceProbe }),
            typeof bridge.runCli === 'function'
              ? bridge.runCli(['telemetry', 'status'], { timeoutMs: 2_500 }).catch(() => null)
              : Promise.resolve(null),
            typeof bridge.runCli === 'function'
              ? bridge.runCli(['--version'], { timeoutMs: 2_500 }).catch(() => null)
              : Promise.resolve(null),
            process.platform === 'darwin' && typeof pipManager?.probeNativeScreenCaptureAccessAsync === 'function'
              ? pipManager.probeNativeScreenCaptureAccessAsync({ force: forceProbe }).catch(() => null)
              : Promise.resolve(null),
          ]);
          const policy = createToolPolicy({
            profile: current.toolProfile,
            extraTools: current.extraTools,
            disableTools: current.disableTools,
            env,
          });
          const packedProfile = isPackedProfile(policy.profile);
          const enabledCount = packedProfile
            ? PACKED_TOOL_UNIVERSE.filter((name) => policy.isAllowed(name)).length
            : catalog.filter((t) => policy.isAllowed(t.name)).length;
          const totalCount = packedProfile ? PACKED_TOOL_UNIVERSE.length : catalog.length;
          const teleOut = String(telemetryRes?.stdout || '').toLowerCase();
          const telemetryEnabled = telemetryRes
            ? /\benabled\b/.test(teleOut) && !/\bdisabled\b/.test(teleOut)
            : null;
          sendJson(res, 200, {
            ok: true,
            version: PLUGIN_VERSION,
            platform: process.platform,
            settingsPath: settingsStore.filePath,
            cliVersion: versionRes?.stdout || null,
            telemetryEnabled,
            bridge: bridge.getStatus(),
            permissions: snapRes?.permissions || null,
            captureStats: capture.getStats(),
            sse: {
              total: eventHub.getClientCount(),
              plugin: eventHub.getPluginClientCount(),
            },
            cdp: hostInjector ? hostInjector.getStatus() : { enabled: current.leftSidebarEntry, mounted: false },
            pip: getPipStatus(),
            updateNotice: updateCoordinator.getLatestNotice(),
            policySummary: {
              profile: policy.profile,
              enabledCount,
              totalCount,
            },
          });
          return;
        }

        if (method === 'GET' && pathname === '/api/state') {
          const isAdmin = auth.isAdmin(req, url);
          const force = url.searchParams.get('force') === '1';
          const conversationId = String(url.searchParams.get('conversationId') || '').trim();
          await syncConversationContextIfIdle({ conversationId });
          const snapshot = await discovery.getSnapshot({ force });
          reconcileOwnedDisplays(snapshot.displays, snapshot.displaysKnown);
          const recStatus = getRecordingStatus();
          if (!isAdmin) {
            const { sessions: _omittedSessions, ...viewerSnapshot } = snapshot;
            sendJson(res, 200, {
              ok: true,
              ...viewerSnapshot,
              ownedDisplayIds: [...ownedDisplayIds],
              captureStats: capture.getStats(),
              pip: redactPipForViewer(getPipStatus({ conversationId: conversationId || null })),
              recording: { active: Boolean(recStatus?.active) },
              language: settingsStore.get().language,
              hostLanguage: detectHostLang(),
            });
            return;
          }
          const recentActivity =
            typeof pipManager?.getActivityLog === 'function'
              ? pipManager.getActivityLog({ limit: 16, conversationId })
              : [];
          sendJson(res, 200, {
            ok: true,
            ...snapshot,
            ownedDisplayIds: [...ownedDisplayIds],
            captureStats: capture.getStats(),
            pip: getPipStatus({ conversationId: conversationId || null }),
            recording: recStatus,
            recentActivity,
            coop: coop.getState(),
            language: settingsStore.get().language,
            hostLanguage: detectHostLang(),
          });
          return;
        }

        if (method === 'GET' && (await driverRoutes.handleGet(req, res, url, pathname))) {
          return;
        }

        if (method === 'GET' && pathname === '/api/frame') {
          const pid = Number(url.searchParams.get('pid'));
          const windowId = Number(url.searchParams.get('window_id'));
          const dim = Number(url.searchParams.get('dim')) || DEFAULT_COMPACT_DIMENSION;
          const format = url.searchParams.get('format') || DEFAULT_STREAM_FORMAT;
          const quality = Number(url.searchParams.get('quality')) || DEFAULT_JPEG_QUALITY;
          const bypassMicroCache = url.searchParams.get('nocache') === '1';
          const ifNoneMatch = String(req.headers['if-none-match'] || '').trim();

          const frame = await capture.capture({
            pid,
            windowId,
            maxDimension: dim,
            format,
            quality,
            ifNoneMatch,
            bypassMicroCache,
          });

          const commonHeaders = {
            ETag: frame.etag,
            'Cache-Control': 'no-store',
            'X-Frame-Latency-Ms': String(frame.latencyMs),
            'X-Frame-Width': String(frame.width || 0),
            'X-Frame-Height': String(frame.height || 0),
            'X-Frame-Format': frame.format || 'jpeg',
            'X-Frame-Source': frame.source || 'driver',
            'X-Content-Type-Options': 'nosniff',
          };

          if (frame.notModified) {
            res.writeHead(304, commonHeaders);
            res.end();
            return;
          }

          res.writeHead(200, {
            'Content-Type': frame.mimeType || 'image/jpeg',
            'Content-Length': String(frame.buffer.length),
            ...commonHeaders,
          });
          res.end(frame.buffer);
          return;
        }

        // All mutating APIs strictly require admin token (viewer popout is read-only!)
        if (method === 'POST') {
          if (!auth.isAdmin(req, url)) {
            sendJson(res, 403, {
              ok: false,
              code: 'READ_ONLY_SCOPE',
              error: 'Control actions require sidecar admin token',
            });
            return;
          }
          if (await driverRoutes.handlePost(req, res, pathname)) {
            return;
          }
          if (pathname === '/api/pip/activity') {
            resetPassivePollBackoff();
            watchdog?.notifyActivity?.({ lastActivityAt: Date.now() });
          }
          await handleMutatingApi(req, res, pathname);
          return;
        }
      }

      sendJson(res, 404, { ok: false, error: 'Not found' });
    } catch (err) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const status = mapErrorStatus(err);
      sendJson(res, status, {
        ok: false,
        code: err instanceof CuaError ? err.code : 'INTERNAL_ERROR',
        error: err?.message || 'Unexpected sidecar error',
        details: err instanceof CuaError ? err.details : undefined,
      });
    }
  });

  if (options.listen !== false) {
    await new Promise((resolvePromise, rejectPromise) => {
      server.once('error', rejectPromise);
      server.listen(listenPort, '127.0.0.1', () => {
        server.off('error', rejectPromise);
        resolvePromise();
      });
    });
    const addr = server.address();
    actualPort = addr && typeof addr === 'object' ? addr.port : listenPort;
    actualOrigin = `http://127.0.0.1:${actualPort}`;
    if (options.enableRuntimeFile === true) {
      writeRuntimeEndpoint({
        origin: actualOrigin,
        port: actualPort,
        token: auth.adminToken,
        filePath: options.runtimeFilePath,
      });
    }
    if (pipManager && options.enablePassivePipObserver !== false) {
      schedulePassivePoll();
    }
    if (pipManager && hostInjector && options.enableConversationWatcher !== false) {
      conversationWatchTimer = setInterval(pollActiveConversation, 650);
      conversationWatchTimer.unref?.();
    }
    if (options.enableWatchdog !== false) {
      watchdog?.start?.();
    }
    if (options.enableAutoUpdateCheck !== false && pluginUpdater) {
      updateCoordinator.start();
    }
    // Non-blocking background prewarm of macOS PiP helper binary so first PiP pop is instantaneous.
    if (process.platform === 'darwin' && typeof pipManager?.prewarmBinaryAsync === 'function' && options.enablePipManager === true) {
      void pipManager.prewarmBinaryAsync().catch(() => {});
    }
    if (options.deferHostInjectorStart !== true) {
      hostInjector?.start();
    }
  }

  function close() {
    if (closingPromise) return closingPromise;
    closingPromise = (async () => {
      updateCoordinator.stop();
      if (passivePipTimer) {
        clearTimeout(passivePipTimer);
        passivePipTimer = null;
      }
      if (conversationWatchTimer) {
        clearInterval(conversationWatchTimer);
        conversationWatchTimer = null;
      }
      watchdog?.destroy?.();
      coop?.destroy?.();
      await pipManager?.destroy?.();
      eventHub.closeAll();
      if (options.enableRuntimeFile === true) {
        clearRuntimeEndpoint({ filePath: options.runtimeFilePath });
      }
      if (hostInjector) {
        try {
          await hostInjector.stop();
        } catch {
          // Best-effort CDP cleanup.
        }
      }
      for (const displayId of [...ownedDisplayIds]) {
        try {
          await bridge.callTool(
            'agent_display',
            { action: 'remove', display_id: displayId, session: SESSION_LABEL },
            { timeoutMs: 2_000 },
          );
        } catch {
          // Best-effort cleanup on shutdown.
        }
        ownedDisplayIds.delete(displayId);
      }
      capture.clearCache();
      fileCache.clear();
      bridge.destroy();
      if (server.listening) {
        server.closeIdleConnections?.();
        await new Promise((resolvePromise) => {
          server.close(() => resolvePromise());
          server.closeAllConnections?.();
        });
      }
    })();
    return closingPromise;
  }

  return {
    server,
    origin: actualOrigin,
    port: actualPort,
    adminToken: auth.adminToken,
    viewerToken: auth.viewerToken,
    bridge,
    discovery,
    capture,
    settingsStore,
    hostInjector,
    startHostInjector: () => hostInjector?.start?.(),
    pipManager,
    coop,
    watchdog,
    macroStore,
    eventHub,
    ownedDisplayIds,
    close,
  };
}

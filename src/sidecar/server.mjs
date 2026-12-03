// Modular loopback HTTP server for AGY Computer Use Sidecar (`src/sidecar/server.mjs`).

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHostSidebarInjector } from '../cdp/injector.mjs';
import { CuaError, CuaMcpBridge, extractStructuredContent } from '../cua/bridge.mjs';
import { FrameCaptureService } from '../cua/capture.mjs';
import { DiscoveryService } from '../cua/discovery.mjs';
import { DESKTOP_CORE_TOOLS, MINIMAL_TOOLS, createToolPolicy } from '../mcp/profiles.mjs';
import { createPipManager } from '../pip/manager.mjs';
import { clearRuntimeEndpoint, writeRuntimeEndpoint } from '../pip/runtime-bridge.mjs';
import { resolveCallerConversationFromTranscripts } from '../pip/transcript-attribution.mjs';
import {
  DEFAULT_COMPACT_DIMENSION,
  DEFAULT_JPEG_QUALITY,
  DEFAULT_STREAM_FORMAT,
  DEFAULT_VIRTUAL_DISPLAY,
  PLUGIN_DISPLAY_NAME,
  PLUGIN_ID,
  PLUGIN_VERSION,
  SESSION_LABEL,
} from '../shared/constants.mjs';
import { DEFAULT_SETTINGS, createSettingsStore, detectAntigravityHostLanguage } from '../shared/settings.mjs';
import { createPluginUpdater, isSameMajorVersion } from '../shared/updater.mjs';
import {
  ADMIN_PAGE_COOKIE,
  VIEWER_PAGE_COOKIE,
  buildPageSessionCookie,
  createAuthGuard,
  isAllowedOrigin,
  isLoopbackHost,
} from './auth.mjs';
import {
  FileCache,
  loadHostPreloadScript,
  mapErrorStatus,
  readJsonBody,
  renderHtmlPage,
  sendHtml,
  sendJson,
} from './http-utils.mjs';
import { launchPopoutWindow } from './popout.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');
const UI_DIR = join(__dirname, 'ui');
const ASSETS_DIR = join(REPO_ROOT, 'assets');

const STATIC_ALLOWLIST = new Map([
  ['/assets/styles.css', { path: join(UI_DIR, 'styles.css'), contentType: 'text/css; charset=utf-8' }],
  ['/assets/tool-docs-zh.js', { path: join(UI_DIR, 'tool-docs-zh.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/assets/i18n.js', { path: join(UI_DIR, 'i18n.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/assets/viewport.js', { path: join(UI_DIR, 'viewport.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/assets/app.js', { path: join(UI_DIR, 'app.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/assets/settings.css', { path: join(UI_DIR, 'settings.css'), contentType: 'text/css; charset=utf-8' }],
  ['/assets/settings.js', { path: join(UI_DIR, 'settings.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/assets/pip.css', { path: join(UI_DIR, 'pip.css'), contentType: 'text/css; charset=utf-8' }],
  ['/assets/pip.js', { path: join(UI_DIR, 'pip.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/assets/logo.svg', { path: join(ASSETS_DIR, 'logo.svg'), contentType: 'image/svg+xml' }],
  ['/assets/logo.png', { path: join(ASSETS_DIR, 'logo.png'), contentType: 'image/png' }],
]);

function resolveMacAppBundlePath(kind, bridgeStatus = null) {
  const home = homedir();
  const candidates = [];
  if (kind === 'cua') {
    const binPath = String(bridgeStatus?.binaryPath || '');
    const appIdx = binPath.indexOf('.app/');
    if (appIdx > 0) candidates.push(binPath.slice(0, appIdx + 4));
    candidates.push('/Applications/CuaDriver.app', join(home, 'Applications', 'CuaDriver.app'));
  } else if (kind === 'antigravity') {
    const execPath = String(process.execPath || '');
    const appIdx = execPath.indexOf('.app/');
    if (appIdx > 0) candidates.push(execPath.slice(0, appIdx + 4));
    candidates.push('/Applications/Antigravity.app', join(home, 'Applications', 'Antigravity.app'));
  }
  for (const p of candidates) {
    if (p && existsSync(p)) return p;
  }
  return candidates[0] || '';
}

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

function computeVirtualDisplayFrame(win, targetDisplay) {
  const pad = 40;
  const maxW = Math.max(320, targetDisplay.width - pad * 2);
  const maxH = Math.max(240, targetDisplay.height - pad * 2);
  const width = win ? Math.min(Math.max(win.bounds.width, 360), maxW) : Math.min(960, maxW);
  const height = win ? Math.min(Math.max(win.bounds.height, 300), maxH) : Math.min(680, maxH);
  const x = Math.round(targetDisplay.x + (targetDisplay.width - width) / 2);
  const y = Math.round(targetDisplay.y + (targetDisplay.height - height) / 2);
  return { x, y, width, height };
}

export async function createLivePaneServer(options = {}) {
  const env = options.env || process.env;
  const fileCache = new FileCache();
  const settingsStore = options.settingsStore || createSettingsStore();
  let capture = null;

  const initialSettings = settingsStore.get();
  const bridge =
    options.bridge ||
    new CuaMcpBridge({
      ...(options.bridgeOptions || {}),
      binaryPath: options.bridgeOptions?.binaryPath || initialSettings.customDriverPath || null,
      onDisconnect: () => {
        capture?.clearCache();
      },
    });
  const discovery = options.discovery || new DiscoveryService(bridge);
  capture = options.capture || new FrameCaptureService(bridge);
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

  const hostInjector =
    options.hostInjector ||
    (options.enableHostInjector === true
      ? createHostSidebarInjector({
          enabled: initialSettings.leftSidebarEntry,
          getServerInfo: () => ({ port: actualPort, adminToken: auth.adminToken }),
        })
      : null);

  const pipManager =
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

  let passivePipTimer = null;
  let passivePipChecking = false;
  let conversationWatchTimer = null;
  let conversationChecking = false;
  let latestUpdateNotice = null;
  let updateStartupTimer = null;
  let updatePeriodicTimer = null;
  let idleHotUpdateTimer = null;
  let backgroundUpdateInFlight = false;
  let autoInstallInFlight = false;
  let autoInstalledVersion = '';

  const idleHotUpdateGraceMs = Number.isFinite(Number(options.idleHotUpdateGraceMs))
    ? Math.max(0, Number(options.idleHotUpdateGraceMs))
    : 30_000;
  const idleHotUpdateRetryMs = Number.isFinite(Number(options.idleHotUpdateRetryMs))
    ? Math.max(50, Number(options.idleHotUpdateRetryMs))
    : 30_000;

  function clearIdleHotUpdateTimer() {
    if (idleHotUpdateTimer) {
      clearTimeout(idleHotUpdateTimer);
      idleHotUpdateTimer = null;
    }
  }

  function isSafeToAutoHotUpdate() {
    if (closingPromise || autoInstallInFlight) return false;
    const s = settingsStore.get();
    if (s.autoCheckUpdates === false || s.autoInstallUpdates !== true) return false;
    if (!latestUpdateNotice || !latestUpdateNotice.hasUpdate || latestUpdateNotice.dirty) return false;
    const targetVer = latestUpdateNotice.latestVersion;
    if (!targetVer || targetVer === autoInstalledVersion) return false;
    if (!isSameMajorVersion(latestUpdateNotice.currentVersion || PLUGIN_VERSION, targetVer)) return false;
    if (pipManager) {
      if (typeof pipManager.hasActiveRuns === 'function' && pipManager.hasActiveRuns()) return false;
      const pipSt = pipManager.getStatus();
      if (pipSt.visible || pipSt.expanded || pipSt.inflightCount > 0) return false;
      if (pipSt.lastActivityAt && Date.now() - pipSt.lastActivityAt < idleHotUpdateGraceMs) return false;
    }
    return true;
  }

  async function maybeAutoInstallUpdate() {
    clearIdleHotUpdateTimer();
    if (closingPromise || autoInstallInFlight || !pluginUpdater) return false;
    const s = settingsStore.get();
    if (s.autoCheckUpdates === false || s.autoInstallUpdates !== true) return false;
    if (!latestUpdateNotice || !latestUpdateNotice.hasUpdate || latestUpdateNotice.dirty) return false;
    const targetVer = latestUpdateNotice.latestVersion;
    if (!targetVer || targetVer === autoInstalledVersion) return false;
    if (!isSameMajorVersion(latestUpdateNotice.currentVersion || PLUGIN_VERSION, targetVer)) return false;

    if (!isSafeToAutoHotUpdate()) {
      idleHotUpdateTimer = setTimeout(() => {
        idleHotUpdateTimer = null;
        void maybeAutoInstallUpdate();
      }, idleHotUpdateRetryMs);
      idleHotUpdateTimer.unref?.();
      return false;
    }

    autoInstallInFlight = true;
    autoInstalledVersion = targetVer;
    try {
      const applyRes = await pluginUpdater.applyUpdate();
      if (applyRes?.updated || applyRes?.alreadyLatest) {
        publishUpdateNotice({
          hasUpdate: false,
          latestVersion: applyRes.newVersion || targetVer,
          currentVersion: applyRes.newVersion || targetVer,
        });
        if (applyRes.updated) {
          try {
            if (hostInjector && typeof hostInjector.reloadHostTargets === 'function') {
              await hostInjector.reloadHostTargets({ ignoreCache: true });
            }
          } catch {
            // Best-effort host refresh.
          }
          try {
            onUpdateApplied?.(applyRes);
          } catch {
            // Ignore shutdown callback errors.
          }
        }
        return true;
      }
      return false;
    } catch {
      // Fail closed; do not retry-loop on the same version.
      return false;
    } finally {
      autoInstallInFlight = false;
    }
  }

  function publishUpdateNotice(info) {
    if (!info || typeof info !== 'object') return null;
    latestUpdateNotice = {
      hasUpdate: Boolean(info.hasUpdate),
      latestVersion: String(info.latestVersion || ''),
      currentVersion: String(info.currentVersion || PLUGIN_VERSION),
      commitSha: String(info.commitSha || ''),
      commitMessage: String(info.commitMessage || ''),
      dirty: Boolean(info.dirty),
      installMode: String(info.installMode || ''),
      checkedAt: Number(info.checkedAt || Date.now()),
    };
    try {
      void hostInjector?.setUpdateNotice?.(latestUpdateNotice);
    } catch {
      // Best-effort sidebar badge push.
    }
    if (latestUpdateNotice.hasUpdate) {
      void maybeAutoInstallUpdate();
    } else {
      clearIdleHotUpdateTimer();
    }
    return latestUpdateNotice;
  }

  async function runBackgroundUpdateCheck() {
    if (backgroundUpdateInFlight || closingPromise || !pluginUpdater) return;
    if (settingsStore.get().autoCheckUpdates === false) return;
    backgroundUpdateInFlight = true;
    try {
      const checkRes = await pluginUpdater.checkForUpdate({ force: false });
      if (!closingPromise) publishUpdateNotice(checkRes);
    } catch {
      // Silent background check: ignore offline/rate-limit errors cleanly.
    } finally {
      backgroundUpdateInFlight = false;
    }
  }

  const detectHostLang =
    typeof options.detectHostLanguage === 'function'
      ? options.detectHostLanguage
      : () => detectAntigravityHostLanguage({ env });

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
      activeConversationId: null,
      displayedRunKey: '',
      activeTarget: null,
      actionLabel: '',
      actionTool: '',
      actionApp: '',
      actionEnded: false,
      inflightCount: 0,
      lastActivityAt: 0,
      lastDirectActivityAt: 0,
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
    if (!s.autoPip) return;
    const st = pipManager.getStatus();
    const now = Date.now();
    // Never let passive daemon-session polling override recent direct MCP activity or visible PiP.
    if (st.visible || now - st.lastActivityAt < 4_500 || (st.lastDirectActivityAt > 0 && now - st.lastDirectActivityAt < 60_000)) {
      return;
    }
    if (typeof bridge.listDaemonSessions !== 'function') return;

    passivePipChecking = true;
    try {
      const sessions = await bridge.listDaemonSessions();
      const activeExt = (sessions || []).find(
        (sess) =>
          sess &&
          sess.state === 'active' &&
          sess.session &&
          sess.session !== SESSION_LABEL &&
          Number(sess.idle_seconds ?? 99) <= 10,
      );
      if (!activeExt) return;
      const snap = await discovery.getSnapshot({ force: true }).catch(() => null);
      const existingAlive =
        st.activeTarget &&
        snap?.windows?.find(
          (w) =>
            w.pid === st.activeTarget.pid &&
            (!st.activeTarget.windowId || w.windowId === st.activeTarget.windowId),
        );
      // Prefer a virtual-display window (unambiguously agent-owned) or keep last explicit target;
      // only fall back to frontmost non-host window if nothing else is available.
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
    try {
      const rawTools = await bridge.listTools({ timeoutMs: 4_000 });
      const catalog = rawTools
        .filter((t) => t && typeof t.name === 'string')
        .map((t) => ({
          name: t.name,
          bytes: Buffer.byteLength(JSON.stringify(t)),
          summary: summarizeToolDescription(t.description),
          description: String(t.description || '').trim().slice(0, 2400),
          params: extractToolParams(t.inputSchema),
        }));
      toolsCatalogCache = { tools: catalog, fetchedAt: now };
      return catalog;
    } catch {
      return toolsCatalogCache.tools;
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

  async function handleStatic(req, res, pathname) {
    const asset = STATIC_ALLOWLIST.get(pathname);
    const entry = fileCache.readBuffer(asset.path);
    if (!entry) {
      sendJson(res, 404, { ok: false, error: 'Asset not found' });
      return;
    }

    const reqEtag = String(req.headers['if-none-match'] || '').trim();
    const headers = {
      'Content-Type': asset.contentType,
      'Cache-Control': 'no-cache',
      ETag: entry.etag,
      'X-Content-Type-Options': 'nosniff',
    };
    if (reqEtag && reqEtag === entry.etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }

    res.writeHead(200, {
      ...headers,
      'Content-Length': String(entry.buffer.length),
    });
    res.end(entry.buffer);
  }

  async function handleMutatingApi(req, res, pathname) {
    if (pathname === '/api/display/create') {
      if (process.platform !== 'darwin' && !options.allowNonMacDisplay) {
        sendJson(res, 400, {
          ok: false,
          code: 'UNSUPPORTED_PLATFORM',
          error: 'Virtual displays (agent_display) are supported on macOS only',
        });
        return;
      }
      const body = await readJsonBody(req);
      const width = Math.max(800, Math.min(2560, Math.round(Number(body.width) || DEFAULT_VIRTUAL_DISPLAY.width)));
      const height = Math.max(600, Math.min(1600, Math.round(Number(body.height) || DEFAULT_VIRTUAL_DISPLAY.height)));
      const name = String(body.name || DEFAULT_VIRTUAL_DISPLAY.name).slice(0, 64);

      const resTool = await bridge.callTool('agent_display', {
        action: 'create',
        session: SESSION_LABEL,
        width,
        height,
        name,
      });
      const data = extractStructuredContent(resTool) || {};
      const displayId = Number(data.display_id);
      if (Number.isInteger(displayId) && displayId > 0) ownedDisplayIds.add(displayId);
      discovery.invalidate();
      sendJson(res, 200, {
        ok: true,
        display: {
          displayId,
          name,
          x: Number(data.x || 0),
          y: Number(data.y || 0),
          width: Number(data.width || width),
          height: Number(data.height || height),
        },
      });
      return;
    }

    if (pathname === '/api/display/remove') {
      const body = await readJsonBody(req);
      const displayId = Number(body.displayId ?? body.display_id);
      if (!Number.isInteger(displayId) || displayId <= 0) {
        throw new CuaError('INVALID_ARGUMENT', 'displayId must be a positive integer');
      }
      await bridge.callTool('agent_display', {
        action: 'remove',
        display_id: displayId,
        session: SESSION_LABEL,
      });
      ownedDisplayIds.delete(displayId);
      discovery.invalidate();
      sendJson(res, 200, { ok: true, removedDisplayId: displayId });
      return;
    }

    if (pathname === '/api/window/move-to-display') {
      const body = await readJsonBody(req);
      const pid = Number(body.pid);
      const windowId = Number(body.windowId ?? body.window_id);
      if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(windowId) || windowId <= 0) {
        throw new CuaError('INVALID_TARGET', 'pid and windowId must be positive integers');
      }

      const rawDisplayId = body.displayId ?? body.display_id;
      const hasExplicitDisplayId =
        rawDisplayId !== undefined && rawDisplayId !== null && rawDisplayId !== '';
      let requestedDisplayId = null;
      if (hasExplicitDisplayId) {
        requestedDisplayId = Number(rawDisplayId);
        if (!Number.isInteger(requestedDisplayId) || requestedDisplayId <= 0) {
          throw new CuaError('INVALID_ARGUMENT', 'displayId must be a positive integer');
        }
      }

      const snap = await discovery.getSnapshot({ force: true });
      const targetDisplay = requestedDisplayId !== null
        ? snap.displays.find((d) => d.displayId === requestedDisplayId)
        : snap.displays[0];
      if (!targetDisplay) {
        sendJson(res, 404, {
          ok: false,
          code: 'NO_VIRTUAL_DISPLAY',
          error: 'No active virtual display found; create one first',
        });
        return;
      }

      const win = snap.windows.find((w) => w.pid === pid && w.windowId === windowId);
      const frame = computeVirtualDisplayFrame(win, targetDisplay);

      const moveRes = await bridge.callTool('set_window_frame', {
        pid,
        window_id: windowId,
        x: frame.x,
        y: frame.y,
        width: frame.width,
        height: frame.height,
        session: SESSION_LABEL,
      });
      discovery.invalidate();
      capture.clearCache();
      sendJson(res, 200, {
        ok: true,
        frame,
        result: extractStructuredContent(moveRes),
      });
      return;
    }

    if (pathname === '/api/window/bring-to-front') {
      const body = await readJsonBody(req);
      const pid = Number(body.pid);
      if (!Number.isInteger(pid) || pid <= 0) {
        throw new CuaError('INVALID_TARGET', 'pid must be a positive integer');
      }
      const args = { pid, session: SESSION_LABEL };
      const rawWid = body.windowId ?? body.window_id;
      if (rawWid !== undefined && rawWid !== null && rawWid !== '') {
        const wid = Number(rawWid);
        if (!Number.isInteger(wid) || wid <= 0) {
          throw new CuaError('INVALID_TARGET', 'windowId must be a positive integer');
        }
        args.window_id = wid;
      }
      const frontRes = await bridge.callTool('bring_to_front', args);
      discovery.invalidate();
      sendJson(res, 200, { ok: true, result: extractStructuredContent(frontRes) });
      return;
    }

    if (pathname === '/api/revoke') {
      const result = await bridge.revokeAll();
      discovery.invalidate();
      capture.clearCache();
      sendJson(res, 200, { ok: true, ...result });
      return;
    }

    if (pathname === '/api/popout') {
      const body = await readJsonBody(req);
      const rawPid = Number(body.pid);
      const rawWid = Number(body.windowId ?? body.window_id);
      const qs = new URLSearchParams({ viewerToken: auth.viewerToken });
      if (Number.isInteger(rawPid) && rawPid > 0) qs.set('pid', String(rawPid));
      if (Number.isInteger(rawWid) && rawWid > 0) qs.set('window_id', String(rawWid));
      const viewerUrl = `${actualOrigin}/viewer?${qs.toString()}`;
      const launch = popoutLauncher(viewerUrl);
      sendJson(res, 200, { ok: true, ...launch });
      return;
    }

    if (pathname === '/api/settings') {
      const body = await readJsonBody(req);
      const prev = settingsStore.get();
      const next = settingsStore.update(body);
      if (prev.customDriverPath !== next.customDriverPath && typeof bridge.setCustomBinaryPath === 'function') {
        bridge.setCustomBinaryPath(next.customDriverPath);
        discovery.invalidate();
        capture.clearCache();
        toolsCatalogCache = { tools: [], fetchedAt: 0 };
      }
      if (prev.leftSidebarEntry !== next.leftSidebarEntry && hostInjector) {
        await hostInjector.setEnabled(next.leftSidebarEntry);
      }
      if (pipManager && prev.pipOnlyWhenHostActive !== next.pipOnlyWhenHostActive) {
        pipManager.syncConfig?.();
      }
      if (
        pipManager &&
        pipManager.getStatus().visible &&
        (prev.pipCorner !== next.pipCorner ||
          prev.pipSize !== next.pipSize ||
          prev.defaultFps !== next.defaultFps ||
          prev.pipOnlyWhenHostActive !== next.pipOnlyWhenHostActive)
      ) {
        await pipManager.show({ manual: false });
      }
      if (prev.autoCheckUpdates !== next.autoCheckUpdates) {
        if (next.autoCheckUpdates) {
          void runBackgroundUpdateCheck();
        } else {
          clearIdleHotUpdateTimer();
        }
      }
      if (prev.autoInstallUpdates !== next.autoInstallUpdates) {
        if (next.autoInstallUpdates) {
          void maybeAutoInstallUpdate();
        } else {
          clearIdleHotUpdateTimer();
        }
      }
      sendJson(res, 200, { ok: true, settings: next, pip: getPipStatus() });
      return;
    }

    if (pathname === '/api/settings/reset') {
      const next = settingsStore.reset();
      if (typeof bridge.setCustomBinaryPath === 'function') {
        bridge.setCustomBinaryPath(next.customDriverPath);
      }
      if (hostInjector) {
        await hostInjector.setEnabled(next.leftSidebarEntry);
      }
      pipManager?.syncConfig?.();
      clearIdleHotUpdateTimer();
      discovery.invalidate();
      sendJson(res, 200, { ok: true, settings: next, pip: getPipStatus() });
      return;
    }

    if (pathname === '/api/pip/show') {
      const body = await readJsonBody(req);
      const pid = Number(body.pid);
      const windowId = Number(body.windowId ?? body.window_id);
      const appName = typeof body.appName === 'string' ? body.appName : typeof body.app === 'string' ? body.app : '';
      const manual = body.manual !== false;
      if (!pipManager) {
        sendJson(res, 200, { ok: true, shown: false, reason: 'pip_disabled', pip: getPipStatus() });
        return;
      }
      const result = await pipManager.show({
        pid: Number.isInteger(pid) && pid > 0 ? pid : null,
        windowId: Number.isInteger(windowId) && windowId > 0 ? windowId : null,
        appName,
        manual,
      });
      sendJson(res, 200, { ok: true, ...result, pip: getPipStatus() });
      return;
    }

    if (pathname === '/api/pip/hide') {
      const body = await readJsonBody(req);
      const userDismissed = Boolean(body.userDismissed);
      const result = pipManager ? pipManager.hide({ userDismissed }) : { hidden: true };
      sendJson(res, 200, { ok: true, ...result, pip: getPipStatus() });
      return;
    }

    if (pathname === '/api/pip/toggle') {
      const body = await readJsonBody(req);
      if (!pipManager) {
        sendJson(res, 200, { ok: true, visible: false, reason: 'pip_disabled', pip: getPipStatus() });
        return;
      }
      if (pipManager.getStatus().visible) {
        const result = pipManager.hide({ userDismissed: true });
        sendJson(res, 200, { ok: true, ...result, visible: false, pip: getPipStatus() });
        return;
      }
      const pid = Number(body.pid);
      const windowId = Number(body.windowId ?? body.window_id);
      const result = await pipManager.show({
        pid: Number.isInteger(pid) && pid > 0 ? pid : null,
        windowId: Number.isInteger(windowId) && windowId > 0 ? windowId : null,
        manual: true,
      });
      sendJson(res, 200, { ok: true, ...result, visible: Boolean(result.shown), pip: getPipStatus() });
      return;
    }

    if (pathname === '/api/pip/activity') {
      const body = await readJsonBody(req);
      if (!pipManager) {
        sendJson(res, 200, { ok: true, autoPopped: false, reason: 'pip_disabled', pip: getPipStatus() });
        return;
      }
      const pid = Number(body.pid);
      const windowId = Number(body.windowId ?? body.window_id);
      const result = await pipManager.reportActivity({
        pid: Number.isInteger(pid) && pid > 0 ? pid : null,
        windowId: Number.isInteger(windowId) && windowId > 0 ? windowId : null,
        app: typeof body.app === 'string' ? body.app : '',
        tool: typeof body.tool === 'string' ? body.tool : '',
        session: typeof body.session === 'string' ? body.session : '',
        conversationId: typeof body.conversationId === 'string' ? body.conversationId : '',
        phase: typeof body.phase === 'string' ? body.phase : 'instant',
        ended: Boolean(body.ended),
        source: body.source === 'passive' ? 'passive' : 'mcp',
      });
      sendJson(res, 200, { ok: true, ...result, pip: getPipStatus() });
      return;
    }

    if (pathname === '/api/host/context') {
      const body = await readJsonBody(req);
      const convId =
        body.conversationId === null || body.conversationId === undefined
          ? ''
          : String(body.conversationId).trim().slice(0, 128);
      const resCtx =
        pipManager && typeof pipManager.setActiveConversation === 'function'
          ? await pipManager.setActiveConversation(convId)
          : { changed: false, conversationId: convId };
      sendJson(res, 200, { ok: true, ...resCtx, pip: getPipStatus() });
      return;
    }

    if (pathname === '/api/telemetry') {
      const body = await readJsonBody(req);
      if (typeof body.enabled !== 'boolean') {
        throw new CuaError('INVALID_ARGUMENT', 'enabled must be a boolean');
      }
      if (typeof bridge.runCli !== 'function') {
        throw new CuaError('UNSUPPORTED', 'CLI runner unavailable');
      }
      const resCli = await bridge.runCli(['telemetry', body.enabled ? 'enable' : 'disable']);
      sendJson(res, 200, { ok: true, enabled: body.enabled, output: resCli.stdout });
      return;
    }

    if (pathname === '/api/permissions/grant') {
      if (process.platform !== 'darwin' && !options.allowNonMacDisplay) {
        sendJson(res, 400, {
          ok: false,
          code: 'UNSUPPORTED_PLATFORM',
          error: 'Permissions grant guide is macOS only',
        });
        return;
      }
      if (typeof bridge.launchPermissionsGrant !== 'function') {
        throw new CuaError('UNSUPPORTED', 'Permission grant launcher unavailable');
      }
      const resLaunch = bridge.launchPermissionsGrant();
      sendJson(res, 200, { ok: true, ...resLaunch });
      return;
    }

    if (pathname === '/api/permissions/open' || pathname === '/api/permissions/screen-recording') {
      if (process.platform !== 'darwin' && !options.allowNonMacDisplay) {
        sendJson(res, 400, {
          ok: false,
          code: 'UNSUPPORTED_PLATFORM',
          error: 'macOS privacy settings are macOS only',
        });
        return;
      }
      const body = pathname === '/api/permissions/screen-recording' ? { target: 'antigravity_screen_recording' } : await readJsonBody(req);
      const target = String(body.target || '').trim();
      const DEEP_LINKS = {
        accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
        screen_recording: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
        antigravity_screen_recording:
          'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
      };
      const isReveal = target === 'reveal_cua_app' || target === 'reveal_antigravity_app';
      if (!(target in DEEP_LINKS) && !isReveal) {
        sendJson(res, 400, { ok: false, code: 'INVALID_TARGET', error: 'Unknown permission target' });
        return;
      }
      if (typeof options.openPermissionTarget === 'function') {
        const customRes = await options.openPermissionTarget(target);
        sendJson(res, 200, { ok: true, target, ...customRes });
        return;
      }
      if (target in DEEP_LINKS) {
        let requested = false;
        if (target === 'antigravity_screen_recording') {
          try {
            requested = Boolean(pipManager?.requestNativeScreenCaptureAccess?.()?.requested);
          } catch {
            // Best-effort TCC registration before opening System Settings.
          }
        }
        const child = spawn('open', [DEEP_LINKS[target]], { detached: true, stdio: 'ignore' });
        child.unref?.();
        sendJson(res, 200, { ok: true, opened: true, target, requested });
        return;
      }
      if (isReveal) {
        const appPath = resolveMacAppBundlePath(
          target === 'reveal_cua_app' ? 'cua' : 'antigravity',
          bridge.getStatus(),
        );
        if (!appPath || !existsSync(appPath)) {
          sendJson(res, 404, {
            ok: false,
            code: 'APP_NOT_FOUND',
            error: `Application bundle not found (${appPath || target})`,
          });
          return;
        }
        const child = spawn('open', ['-R', appPath], { detached: true, stdio: 'ignore' });
        child.unref?.();
        sendJson(res, 200, { ok: true, revealed: true, target, path: appPath });
        return;
      }
      return;
    }

    if (pathname === '/api/host/open-repo') {
      const repoUrl = 'https://github.com/LuisTheAbysswalker/agy-computer-use';
      if (typeof options.openExternalUrl === 'function') {
        await options.openExternalUrl(repoUrl);
      } else {
        const cmd =
          process.platform === 'darwin'
            ? ['open', [repoUrl]]
            : process.platform === 'win32'
              ? ['cmd', ['/c', 'start', '', repoUrl]]
              : ['xdg-open', [repoUrl]];
        const child = spawn(cmd[0], cmd[1], { detached: true, stdio: 'ignore' });
        child.unref?.();
      }
      sendJson(res, 200, { ok: true, opened: true, url: repoUrl });
      return;
    }

    if (pathname === '/api/host/open-settings') {
      if (hostInjector) {
        const resOpen = await hostInjector.openSettingsInHost();
        if (resOpen.opened) {
          sendJson(res, 200, { ok: true, openedInHost: true });
          return;
        }
      }
      const settingsUrl = `${actualOrigin}/settings?token=${encodeURIComponent(auth.adminToken)}`;
      const launch = popoutLauncher(settingsUrl, { width: 980, height: 700 });
      sendJson(res, 200, { ok: true, openedInHost: false, ...launch });
      return;
    }

    if (pathname === '/api/host/reload') {
      if (!hostInjector || typeof hostInjector.reloadHostTargets !== 'function') {
        sendJson(res, 200, { ok: true, refreshed: false, reloadedCount: 0, reason: 'cdp_disabled' });
        return;
      }
      const resReload = await hostInjector.reloadHostTargets({ ignoreCache: true });
      sendJson(res, 200, { ok: true, ...resReload });
      return;
    }

    if (pathname === '/api/plugin/reload') {
      const body = await readJsonBody(req);
      const reloadHost = body.reloadHost !== false;
      discovery.invalidate();
      capture.clearCache();
      toolsCatalogCache = { tools: [], fetchedAt: 0 };
      try {
        pipManager?.hide?.({ userDismissed: false });
      } catch {
        // Best-effort PiP reset before reload.
      }
      const hostReloadCapable = Boolean(
        reloadHost &&
          hostInjector &&
          typeof hostInjector.reloadHostTargets === 'function' &&
          hostInjector.getStatus?.().portFileFound !== false,
      );
      sendJson(res, 200, {
        ok: true,
        reloading: true,
        hostReloadCapable,
        sidecarRestartScheduled: Boolean(onReloadRequested),
      });
      const timer = setTimeout(async () => {
        try {
          if (reloadHost && hostInjector && typeof hostInjector.reloadHostTargets === 'function') {
            await hostInjector.reloadHostTargets({ ignoreCache: true });
          }
        } catch {
          // Best-effort host refresh.
        }
        try {
          onReloadRequested?.({ reason: 'manual_reload' });
        } catch {
          // Ignore shutdown callback errors.
        }
      }, 400);
      timer.unref?.();
      return;
    }

    if (pathname === '/api/update/check') {
      const body = await readJsonBody(req);
      const force = Boolean(body.force);
      const checkRes = await pluginUpdater.checkForUpdate({ force });
      publishUpdateNotice(checkRes);
      sendJson(res, 200, { ok: true, ...checkRes });
      return;
    }

    if (pathname === '/api/update/apply') {
      const body = await readJsonBody(req);
      const autoRefresh = body.autoRefresh !== false;
      const applyRes = await pluginUpdater.applyUpdate();
      if (applyRes.updated || applyRes.alreadyLatest) {
        publishUpdateNotice({
          hasUpdate: false,
          latestVersion: applyRes.newVersion || PLUGIN_VERSION,
          currentVersion: applyRes.newVersion || PLUGIN_VERSION,
        });
      }
      const canReloadHost = Boolean(
        applyRes.updated &&
          autoRefresh &&
          hostInjector &&
          typeof hostInjector.reloadHostTargets === 'function' &&
          hostInjector.getStatus?.().portFileFound !== false,
      );
      sendJson(res, 200, {
        ok: true,
        ...applyRes,
        autoRefreshScheduled: Boolean(applyRes.updated && autoRefresh),
        hostReloadCapable: canReloadHost,
      });
      if (applyRes.updated && autoRefresh) {
        const timer = setTimeout(async () => {
          try {
            if (hostInjector && typeof hostInjector.reloadHostTargets === 'function') {
              await hostInjector.reloadHostTargets({ ignoreCache: true });
            }
          } catch {
            // Best-effort host refresh.
          }
          try {
            onUpdateApplied?.(applyRes);
          } catch {
            // Ignore shutdown callback errors.
          }
        }, 500);
        timer.unref?.();
      }
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
  }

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

      if (method === 'GET' && STATIC_ALLOWLIST.has(pathname)) {
        await handleStatic(req, res, pathname);
        return;
      }

      // Main Aux Pane HTML
      if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        const authenticatedAdmin = auth.isAdmin(req, url) || auth.hasAdminPageCookie(req);
        const exposedToken = !auth.hasHostToken || authenticatedAdmin ? auth.adminToken : '';
        const html = renderHtmlPage(fileCache, join(UI_DIR, 'index.html'), {
          hostPreload,
          bootPayload: {
            mode: 'auxpane',
            pluginId: PLUGIN_ID,
            displayName: PLUGIN_DISPLAY_NAME,
            version: PLUGIN_VERSION,
            token: exposedToken,
            platform: process.platform,
            origin: actualOrigin,
            language: settingsStore.get().language,
            hostLanguage: detectHostLang(),
          },
        });
        const extraHeaders = authenticatedAdmin
          ? { 'Set-Cookie': buildPageSessionCookie(ADMIN_PAGE_COOKIE, auth.adminToken, '/') }
          : {};
        sendHtml(res, html, extraHeaders);
        return;
      }

      // Full-Width Settings & Diagnostics Page (requires admin token or HttpOnly reload cookie)
      if (method === 'GET' && pathname === '/settings') {
        const authenticatedAdmin = auth.isAdmin(req, url) || auth.hasAdminPageCookie(req);
        if (auth.hasHostToken && !authenticatedAdmin) {
          res.writeHead(401, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Referrer-Policy': 'no-referrer',
          });
          res.end('Unauthorized settings token');
          return;
        }
        const html = renderHtmlPage(fileCache, join(UI_DIR, 'settings.html'), {
          hostPreload: '',
          bootPayload: {
            mode: 'settings',
            pluginId: PLUGIN_ID,
            displayName: PLUGIN_DISPLAY_NAME,
            version: PLUGIN_VERSION,
            token: auth.adminToken,
            platform: process.platform,
            origin: actualOrigin,
            language: settingsStore.get().language,
            hostLanguage: detectHostLang(),
          },
        });
        const extraHeaders = authenticatedAdmin
          ? { 'Set-Cookie': buildPageSessionCookie(ADMIN_PAGE_COOKIE, auth.adminToken, '/') }
          : {};
        sendHtml(res, html, extraHeaders);
        return;
      }

      // Always-on-Top Native Floating PiP HTML (requires admin token or HttpOnly reload cookie)
      if (method === 'GET' && pathname === '/pip') {
        const authenticatedAdmin = auth.isAdmin(req, url) || auth.hasAdminPageCookie(req);
        if (auth.hasHostToken && !authenticatedAdmin) {
          res.writeHead(401, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Referrer-Policy': 'no-referrer',
          });
          res.end('Unauthorized PiP token');
          return;
        }
        const html = renderHtmlPage(fileCache, join(UI_DIR, 'pip.html'), {
          hostPreload: '',
          bootPayload: {
            mode: 'pip',
            pluginId: PLUGIN_ID,
            displayName: PLUGIN_DISPLAY_NAME,
            version: PLUGIN_VERSION,
            token: auth.adminToken,
            platform: process.platform,
            origin: actualOrigin,
            language: settingsStore.get().language,
            hostLanguage: detectHostLang(),
            initialPid: Number(url.searchParams.get('pid')) || null,
            initialWindowId: Number(url.searchParams.get('window_id')) || null,
          },
        });
        const extraHeaders = authenticatedAdmin
          ? { 'Set-Cookie': buildPageSessionCookie(ADMIN_PAGE_COOKIE, auth.adminToken, '/') }
          : {};
        sendHtml(res, html, extraHeaders);
        return;
      }

      // Standalone HD Pop-out Viewer HTML (requires viewer or admin token, or HttpOnly reload cookie)
      if (method === 'GET' && pathname === '/viewer') {
        const authenticatedViewer =
          auth.canRead(req, url) || auth.hasViewerPageCookie(req) || auth.hasAdminPageCookie(req);
        if (!authenticatedViewer) {
          res.writeHead(401, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Referrer-Policy': 'no-referrer',
          });
          res.end('Unauthorized viewer token');
          return;
        }
        const html = renderHtmlPage(fileCache, join(UI_DIR, 'viewer.html'), {
          hostPreload: '',
          bootPayload: {
            mode: 'viewer',
            pluginId: PLUGIN_ID,
            displayName: PLUGIN_DISPLAY_NAME,
            version: PLUGIN_VERSION,
            token: auth.viewerToken,
            platform: process.platform,
            origin: actualOrigin,
            language: settingsStore.get().language,
            hostLanguage: detectHostLang(),
            initialPid: Number(url.searchParams.get('pid')) || null,
            initialWindowId: Number(url.searchParams.get('window_id')) || null,
          },
        });
        sendHtml(res, html, {
          'Set-Cookie': buildPageSessionCookie(VIEWER_PAGE_COOKIE, auth.viewerToken, '/viewer'),
        });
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
          const toolsCatalog = await getToolsCatalog();
          sendJson(res, 200, {
            ok: true,
            settings: current,
            hostLanguage: detectHostLang(),
            defaults: DEFAULT_SETTINGS,
            profileSets: {
              desktop: [...DESKTOP_CORE_TOOLS],
              minimal: [...MINIMAL_TOOLS],
            },
            toolsCatalog,
          });
          return;
        }

        if (method === 'GET' && pathname === '/api/diagnostics') {
          const current = settingsStore.get();
          const [snapRes, catalog, telemetryRes, versionRes] = await Promise.all([
            discovery.getSnapshot().catch(() => null),
            getToolsCatalog(),
            typeof bridge.runCli === 'function'
              ? bridge.runCli(['telemetry', 'status'], { timeoutMs: 2_500 }).catch(() => null)
              : Promise.resolve(null),
            typeof bridge.runCli === 'function'
              ? bridge.runCli(['--version'], { timeoutMs: 2_500 }).catch(() => null)
              : Promise.resolve(null),
          ]);
          const policy = createToolPolicy({
            profile: current.toolProfile,
            extraTools: current.extraTools,
            disableTools: current.disableTools,
            env,
          });
          const enabledCount = catalog.filter((t) => policy.isAllowed(t.name)).length;
          const teleOut = String(telemetryRes?.stdout || '').toLowerCase();
          const telemetryEnabled = telemetryRes
            ? /\benabled\b/.test(teleOut) && !/\bdisabled\b/.test(teleOut)
            : null;
          if (process.platform === 'darwin' && pipManager?.getStatus?.()?.nativeScreenCaptureAccess === null) {
            pipManager?.probeNativeScreenCaptureAccess?.();
          }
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
            cdp: hostInjector ? hostInjector.getStatus() : { enabled: current.leftSidebarEntry, mounted: false },
            pip: getPipStatus(),
            updateNotice: latestUpdateNotice,
            policySummary: {
              profile: policy.profile,
              enabledCount,
              totalCount: catalog.length,
            },
          });
          return;
        }

        if (method === 'GET' && pathname === '/api/state') {
          const force = url.searchParams.get('force') === '1';
          const conversationId = String(url.searchParams.get('conversationId') || '').trim();
          const snapshot = await discovery.getSnapshot({ force });
          reconcileOwnedDisplays(snapshot.displays, snapshot.displaysKnown);
          sendJson(res, 200, {
            ok: true,
            ...snapshot,
            ownedDisplayIds: [...ownedDisplayIds],
            captureStats: capture.getStats(),
            pip: getPipStatus({ conversationId: conversationId || null }),
            language: settingsStore.get().language,
            hostLanguage: detectHostLang(),
          });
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
      passivePipTimer = setInterval(pollPassiveExternalSession, 5_000);
      passivePipTimer.unref?.();
    }
    if (pipManager && hostInjector && options.enableConversationWatcher !== false) {
      conversationWatchTimer = setInterval(pollActiveConversation, 650);
      conversationWatchTimer.unref?.();
    }
    if (options.enableAutoUpdateCheck !== false && pluginUpdater) {
      const startupDelayMs = Number.isFinite(Number(options.updateCheckStartupDelayMs))
        ? Math.max(0, Number(options.updateCheckStartupDelayMs))
        : 15_000;
      const periodicMs = Number.isFinite(Number(options.updateCheckIntervalMs))
        ? Math.max(60_000, Number(options.updateCheckIntervalMs))
        : 12 * 3600_000;
      updateStartupTimer = setTimeout(() => {
        updateStartupTimer = null;
        void runBackgroundUpdateCheck();
      }, startupDelayMs);
      updateStartupTimer.unref?.();
      updatePeriodicTimer = setInterval(() => {
        void runBackgroundUpdateCheck();
      }, periodicMs);
      updatePeriodicTimer.unref?.();
    }
    hostInjector?.start();
  }

  function close() {
    if (closingPromise) return closingPromise;
    closingPromise = (async () => {
      clearIdleHotUpdateTimer();
      if (updateStartupTimer) {
        clearTimeout(updateStartupTimer);
        updateStartupTimer = null;
      }
      if (updatePeriodicTimer) {
        clearInterval(updatePeriodicTimer);
        updatePeriodicTimer = null;
      }
      if (passivePipTimer) {
        clearInterval(passivePipTimer);
        passivePipTimer = null;
      }
      if (conversationWatchTimer) {
        clearInterval(conversationWatchTimer);
        conversationWatchTimer = null;
      }
      pipManager?.destroy();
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
    pipManager,
    ownedDisplayIds,
    close,
  };
}

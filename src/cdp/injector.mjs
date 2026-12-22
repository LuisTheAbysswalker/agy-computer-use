// Zero-dependency CDP client that mounts the AGY Computer Use left-sidebar entry & Settings canvas (`src/cdp/injector.mjs`).

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { PLUGIN_DISPLAY_NAME, PLUGIN_ID, PLUGIN_VERSION, SIDECAR_ID } from '../shared/constants.mjs';
import {
  HOST_SCRIPT_REV,
  buildContentBoundsProbeScript,
  buildHostClientScript,
  buildOpenAuxPaneScript,
} from './client-script.mjs';

const HUB_TITLE_RE = /(?:Antigravity(?:\s*(?:\([^)]+\)|\[[^\]]+\]))?)$/;
const HUB_PATH_RE = /^\/(?:c\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}|powertools|customizations|automations)(?:\/|$)/;
const CONV_PATH_RE = /^\/c\/([a-zA-Z0-9][a-zA-Z0-9_-]{0,127})(?:\/|$)/;

export function extractConversationIdFromUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    const parsed = new URL(rawUrl);
    const m = CONV_PATH_RE.exec(parsed.pathname);
    return m ? m[1] : '';
  } catch {
    const m = CONV_PATH_RE.exec(rawUrl);
    return m ? m[1] : '';
  }
}

export function resolveDevToolsActivePortPath({
  platform = process.platform,
  home = homedir(),
  env = process.env,
} = {}) {
  if (env.AGY_CU_CDP_PORT_FILE && env.AGY_CU_CDP_PORT_FILE.trim()) {
    return env.AGY_CU_CDP_PORT_FILE.trim();
  }
  const candidates = [];
  if (platform === 'darwin') {
    candidates.push(join(home, 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort'));
  } else if (platform === 'win32') {
    const appData = env.APPDATA || join(home, 'AppData', 'Roaming');
    candidates.push(join(appData, 'Antigravity', 'DevToolsActivePort'));
  } else {
    const xdg = env.XDG_CONFIG_HOME || join(home, '.config');
    candidates.push(join(xdg, 'Antigravity', 'DevToolsActivePort'));
  }
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return candidates[0];
}

export function readCdpPort(portFilePath) {
  if (!portFilePath || !existsSync(portFilePath)) return null;
  try {
    const lines = readFileSync(portFilePath, 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const port = Number(lines[0]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { port, browserPath: lines[1] || '' };
  } catch {
    return null;
  }
}

export function isHubTarget(target) {
  if (!target || target.type !== 'page' || !target.webSocketDebuggerUrl) return false;
  try {
    const url = new URL(target.url);
    const isLoopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if (!isLoopback || (url.protocol !== 'https:' && url.protocol !== 'http:')) return false;
    return HUB_TITLE_RE.test(target.title || '') || HUB_PATH_RE.test(url.pathname);
  } catch {
    return false;
  }
}

export function createCdpClient(wsUrl, { WebSocketImpl = globalThis.WebSocket, timeoutMs = 4_000 } = {}) {
  if (typeof WebSocketImpl !== 'function') {
    return Promise.reject(new Error('Global WebSocket is unavailable in this Node runtime'));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    let seq = 0;
    const pending = new Map();
    const eventListeners = new Set();
    const closeListeners = new Set();
    const socket = new WebSocketImpl(wsUrl);

    const openTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { socket.close(); } catch {}
      reject(new Error('CDP WebSocket open timed out'));
    }, timeoutMs);
    openTimer.unref?.();

    const rejectAll = (reason) => {
      for (const [, p] of pending) {
        clearTimeout(p.timer);
        p.reject(new Error(reason));
      }
      pending.clear();
    };

    socket.addEventListener('error', () => {
      if (!settled) {
        settled = true;
        clearTimeout(openTimer);
        reject(new Error('CDP WebSocket connection error'));
      }
    });

    socket.addEventListener('close', () => {
      if (!settled) {
        settled = true;
        clearTimeout(openTimer);
        reject(new Error('CDP WebSocket closed before open'));
      }
      rejectAll('CDP WebSocket closed');
      for (const fn of [...closeListeners]) {
        try { fn(); } catch {}
      }
      closeListeners.clear();
    });

    socket.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (msg.id === undefined) {
        if (typeof msg.method === 'string' && eventListeners.size > 0) {
          for (const fn of [...eventListeners]) {
            try { fn(msg); } catch {}
          }
        }
        return;
      }
      if (!pending.has(msg.id)) return;
      const entry = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        entry.reject(new Error(msg.error.message || 'CDP error'));
      } else {
        entry.resolve(msg.result);
      }
    });

    socket.addEventListener('open', () => {
      if (settled) return;
      settled = true;
      clearTimeout(openTimer);
      resolve({
        supportsPersistence: true,
        isOpen: () => socket.readyState === 1,
        onEvent(fn) {
          if (typeof fn === 'function') eventListeners.add(fn);
          return () => eventListeners.delete(fn);
        },
        onClose(fn) {
          if (typeof fn === 'function') closeListeners.add(fn);
          return () => closeListeners.delete(fn);
        },
        send(method, params = {}, callTimeoutMs = 5_000) {
          if (socket.readyState !== 1) {
            return Promise.reject(new Error('CDP WebSocket is not open'));
          }
          const id = ++seq;
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              pending.delete(id);
              rej(new Error(`CDP ${method} timed out`));
            }, callTimeoutMs);
            timer.unref?.();
            pending.set(id, { resolve: res, reject: rej, timer });
            try {
              socket.send(JSON.stringify({ id, method, params }));
            } catch (err) {
              clearTimeout(timer);
              pending.delete(id);
              rej(err instanceof Error ? err : new Error(String(err)));
            }
          });
        },
        close() {
          eventListeners.clear();
          rejectAll('CDP client closed');
          try { socket.close(); } catch {}
        },
      });
    });
  });
}

export function createHostSidebarInjector({
  getServerInfo,
  enabled = true,
  portFilePath = null,
  pollIntervalMs = 8_000,
  fetchFn = globalThis.fetch,
  connectFn = createCdpClient,
  onHostEvent = null,
} = {}) {
  let isEnabled = Boolean(enabled);
  let stopped = false;
  let pollTimer = null;
  let startupRetryTimers = [];
  let inFlight = null;
  let currentUpdateNotice = null;
  let hasExplicitUpdateNotice = false;
  // Persistent CDP WebSocket pool keyed by webSocketDebuggerUrl (active when connectFn produces persistent clients).
  const wsPool = new Map(); // wsUrl -> { client, bindingReady }
  const wsConnecting = new Map(); // wsUrl -> Promise<entry>
  const CDP_BINDING_NAME = '__agyCuEvent';

  function evictPooledClient(wsUrl, expectedClient = null) {
    const entry = wsPool.get(wsUrl);
    if (!entry) return;
    if (expectedClient && entry.client !== expectedClient) return;
    wsPool.delete(wsUrl);
    try { entry.client?.close?.(); } catch {}
  }

  function closeAllPooledClients() {
    for (const [, entry] of wsPool) {
      try { entry.client?.close?.(); } catch {}
    }
    wsPool.clear();
  }

  function pruneStalePooledClients(liveHubs) {
    if (wsPool.size === 0) return;
    const liveUrls = new Set((liveHubs || []).map((h) => h?.webSocketDebuggerUrl).filter(Boolean));
    for (const [wsUrl] of [...wsPool.entries()]) {
      if (!liveUrls.has(wsUrl)) {
        evictPooledClient(wsUrl);
      }
    }
  }

  function handleBindingEvent(msg) {
    if (!msg || msg.method !== 'Runtime.bindingCalled') return;
    if (msg.params?.name !== CDP_BINDING_NAME) return;
    if (typeof onHostEvent !== 'function') return;
    let payload = null;
    try {
      payload = JSON.parse(String(msg.params?.payload || ''));
    } catch {
      return;
    }
    if (!payload || typeof payload !== 'object' || typeof payload.type !== 'string') return;
    try {
      onHostEvent(payload);
    } catch {
      // Never crash CDP listener on callback error.
    }
  }

  async function acquirePooledClient(wsUrl, { timeoutMs = 4_000 } = {}) {
    const existing = wsPool.get(wsUrl);
    if (existing && (typeof existing.client.isOpen !== 'function' || existing.client.isOpen())) {
      return { client: existing.client, pooled: true };
    }
    if (existing) {
      evictPooledClient(wsUrl, existing.client);
    }
    if (wsConnecting.has(wsUrl)) {
      return wsConnecting.get(wsUrl);
    }
    const p = (async () => {
      const client = await connectFn(wsUrl, { timeoutMs });
      if (!client || client.supportsPersistence !== true) {
        return { client, pooled: false };
      }
      if (stopped) {
        client.close?.();
        throw new Error('CDP injector stopped');
      }
      const entry = { client, bindingReady: false };
      client.onClose?.(() => {
        if (wsPool.get(wsUrl)?.client === client) {
          wsPool.delete(wsUrl);
        }
      });
      if (typeof client.onEvent === 'function' && typeof onHostEvent === 'function') {
        client.onEvent(handleBindingEvent);
        try {
          await client.send('Runtime.enable', {}, Math.min(timeoutMs, 2_000));
          await client.send('Runtime.addBinding', { name: CDP_BINDING_NAME }, Math.min(timeoutMs, 2_000));
          entry.bindingReady = true;
        } catch {
          // Non-fatal: HTTP/postMessage fallback remains active.
        }
      }
      wsPool.set(wsUrl, entry);
      return { client, pooled: true };
    })().finally(() => {
      if (wsConnecting.get(wsUrl) === p) {
        wsConnecting.delete(wsUrl);
      }
    });
    wsConnecting.set(wsUrl, p);
    return p;
  }

  const resolvedPortFile = portFilePath || resolveDevToolsActivePortPath();
  const initialPortInfo = readCdpPort(resolvedPortFile);
  const state = {
    enabled: isEnabled,
    portFilePath: resolvedPortFile,
    portFileFound: Boolean(initialPortInfo),
    cdpPort: initialPortInfo ? initialPortInfo.port : null,
    targetCount: 0,
    mounted: false,
    lastSyncAt: 0,
    lastError: '',
  };

  async function discoverHubTargets({ timeoutMs = 3_000, updateState = false } = {}) {
    const info = readCdpPort(state.portFilePath);
    if (updateState) {
      state.portFileFound = Boolean(info);
      state.cdpPort = info ? info.port : null;
    }
    if (!info) {
      if (updateState) {
        state.targetCount = 0;
        state.mounted = false;
        state.lastError = 'DevToolsActivePort not found (Antigravity not launched with --remote-debugging-port)';
      }
      return { info: null, hubs: [], reason: 'no_cdp_port' };
    }

    const res = await fetchFn(`http://127.0.0.1:${info.port}/json/list`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      if (updateState) throw new Error(`CDP /json/list HTTP ${res.status}`);
      return { info, hubs: [], reason: `cdp_http_${res.status}` };
    }
    const targets = await res.json();
    const hubs = (Array.isArray(targets) ? targets : []).filter(isHubTarget);
    pruneStalePooledClients(hubs);
    if (updateState) state.targetCount = hubs.length;
    return { info, hubs, reason: hubs.length > 0 ? '' : 'no_hub_target' };
  }

  async function withHubClient(hub, fn, { timeoutMs = 4_000 } = {}) {
    let acquired = null;
    try {
      acquired = await acquirePooledClient(hub.webSocketDebuggerUrl, { timeoutMs });
      return await fn(acquired.client);
    } catch (err) {
      if (acquired?.pooled) {
        evictPooledClient(hub.webSocketDebuggerUrl, acquired.client);
      }
      throw err;
    } finally {
      if (acquired && !acquired.pooled) {
        acquired.client?.close?.();
      }
    }
  }

  async function evaluateOnHubTargets(expression) {
    const { hubs } = await discoverHubTargets({ timeoutMs: 3_000, updateState: true });
    if (hubs.length === 0) return [];

    const results = [];
    let lastErr = null;
    for (const hub of hubs) {
      try {
        const value = await withHubClient(hub, async (client) => {
          const evalRes = await client.send('Runtime.evaluate', {
            expression,
            returnByValue: true,
          });
          return evalRes?.result?.value;
        });
        results.push({ target: hub.title, value });
      } catch (err) {
        lastErr = err;
      }
    }
    if (results.length === 0 && lastErr) {
      throw lastErr;
    }
    return results;
  }

  function buildHeartbeatScript(srv) {
    const check = JSON.stringify({
      rev: HOST_SCRIPT_REV,
      version: PLUGIN_VERSION,
      port: Number(srv.port),
      token: String(srv.adminToken || ''),
      hasNotice: hasExplicitUpdateNotice,
      updateNotice: currentUpdateNotice,
    });
    return `(() => {
      const c = ${check};
      const h = globalThis.__agyComputerUseHost;
      if (!h || h.rev !== c.rev || h.version !== c.version || h.port !== c.port || h.token !== c.token || !h.isAlive?.()) {
        return { status: 'needs_mount' };
      }
      h.ensureMounted?.();
      if (c.hasNotice) h.setUpdateNotice?.(c.updateNotice);
      return { status: 'already_mounted', version: c.version, rev: c.rev };
    })();`;
  }

  async function sync() {
    if (stopped) return getStatus();
    if (inFlight) return inFlight;

    inFlight = (async () => {
      try {
        if (!isEnabled) {
          await evaluateOnHubTargets('try { globalThis.__agyComputerUseHost?.dispose?.(); } catch {}');
          state.mounted = false;
          state.lastError = '';
          state.lastSyncAt = Date.now();
          return getStatus();
        }

        const srv = getServerInfo();
        if (!srv || !srv.port) return getStatus();

        const { hubs } = await discoverHubTargets({ timeoutMs: 3_000, updateState: true });
        if (hubs.length === 0) {
          state.mounted = false;
          state.lastError = state.portFileFound ? 'No Antigravity Hub target found' : state.lastError;
          state.lastSyncAt = Date.now();
          return getStatus();
        }

        const useHeartbeatFirst = state.mounted;
        let cachedFullScript = null;
        const getFullScript = () => {
          if (!cachedFullScript) {
            cachedFullScript = buildHostClientScript({
              port: srv.port,
              token: srv.adminToken,
              version: PLUGIN_VERSION,
              pluginId: PLUGIN_ID,
              sidecarId: SIDECAR_ID,
              displayName: PLUGIN_DISPLAY_NAME,
              updateNotice: currentUpdateNotice,
            });
          }
          return cachedFullScript;
        };

        const results = [];
        let lastHubErr = null;
        for (const hub of hubs) {
          try {
            const value = await withHubClient(hub, async (client) => {
              if (useHeartbeatFirst) {
                const probeRes = await client.send('Runtime.evaluate', {
                  expression: buildHeartbeatScript(srv),
                  returnByValue: true,
                });
                const probeVal = probeRes?.result?.value;
                if (probeVal?.status === 'already_mounted') {
                  return probeVal;
                }
              }
              const evalRes = await client.send('Runtime.evaluate', {
                expression: getFullScript(),
                returnByValue: true,
              });
              return evalRes?.result?.value;
            });
            results.push({ target: hub.title, value });
          } catch (err) {
            lastHubErr = err;
          }
        }

        state.mounted = results.some(
          (r) => r.value?.status === 'mounted' || r.value?.status === 'already_mounted',
        );
        state.lastError = state.mounted
          ? ''
          : lastHubErr
            ? lastHubErr?.message || String(lastHubErr)
            : results.length === 0 && state.portFileFound
              ? 'No Antigravity Hub target found'
              : '';
        state.lastSyncAt = Date.now();
      } catch (err) {
        state.mounted = false;
        state.lastError = err?.message || String(err);
      }
      return getStatus();
    })().finally(() => {
      inFlight = null;
    });

    return inFlight;
  }

  async function getHostContentBounds({ timeoutMs = 1_500 } = {}) {
    try {
      const { hubs } = await discoverHubTargets({ timeoutMs });
      if (hubs.length === 0) return null;

      const probeExpr = buildContentBoundsProbeScript();
      const candidates = [];
      for (const hub of hubs) {
        try {
          const val = await withHubClient(
            hub,
            async (client) => {
              const evalRes = await client.send(
                'Runtime.evaluate',
                { expression: probeExpr, returnByValue: true },
                timeoutMs,
              );
              return evalRes?.result?.value;
            },
            { timeoutMs },
          );
          if (
            val &&
            typeof val === 'object' &&
            Number.isFinite(val.x) &&
            Number.isFinite(val.y) &&
            Number.isFinite(val.width) &&
            Number.isFinite(val.height) &&
            val.width >= 300 &&
            val.height >= 180
          ) {
            candidates.push(val);
          }
        } catch {
          // Ignore individual target failures.
        }
      }
      if (candidates.length === 0) return null;
      const best =
        candidates.find((c) => c.visible && c.focused) ||
        candidates.find((c) => c.visible) ||
        candidates[0];
      return {
        x: Math.round(best.x),
        y: Math.round(best.y),
        width: Math.round(best.width),
        height: Math.round(best.height),
      };
    } catch {
      return null;
    }
  }

  async function getActiveConversationId({ timeoutMs = 1_000 } = {}) {
    try {
      const { hubs } = await discoverHubTargets({ timeoutMs });
      if (hubs.length === 0) return null;

      // Fast path (~15ms, zero WebSocket): single Antigravity Hub window.
      if (hubs.length === 1) {
        return extractConversationIdFromUrl(hubs[0].url);
      }

      // Multiple Hub windows: check which one currently has focus; fall back to first visible conversation.
      let fallbackConv = '';
      for (const hub of hubs) {
        const conv = extractConversationIdFromUrl(hub.url);
        if (!fallbackConv && conv) fallbackConv = conv;
        try {
          const focused = await withHubClient(
            hub,
            async (client) => {
              const evalRes = await client.send(
                'Runtime.evaluate',
                { expression: 'Boolean(document.hasFocus && document.hasFocus())', returnByValue: true },
                Math.min(timeoutMs, 800),
              );
              return evalRes?.result?.value === true;
            },
            { timeoutMs: Math.min(timeoutMs, 800) },
          );
          if (focused) return conv;
        } catch {
          // Try next hub window.
        }
      }
      return fallbackConv;
    } catch {
      return null;
    }
  }

  async function openAuxPaneInHost({ timeoutMs = 3_500 } = {}) {
    try {
      const { hubs, reason } = await discoverHubTargets({ timeoutMs: Math.min(timeoutMs, 2_000) });
      if (hubs.length === 0) return { opened: false, reason };

      const expr = buildOpenAuxPaneScript({
        pluginId: PLUGIN_ID,
        sidecarId: SIDECAR_ID,
        displayName: PLUGIN_DISPLAY_NAME,
      });
      for (const hub of hubs) {
        try {
          const val = await withHubClient(
            hub,
            async (client) => {
              const evalRes = await client.send(
                'Runtime.evaluate',
                { expression: expr, returnByValue: true, awaitPromise: true },
                timeoutMs,
              );
              return evalRes?.result?.value;
            },
            { timeoutMs: Math.min(timeoutMs, 2_000) },
          );
          if (val && val.opened === true) {
            return { opened: true, via: val.via || 'cdp' };
          }
        } catch {
          // Try next hub target if any.
        }
      }
      return { opened: false, reason: 'aux_pane_unavailable' };
    } catch {
      return { opened: false, reason: 'cdp_error' };
    }
  }

  async function openSettingsInHost() {
    if (!isEnabled) return { opened: false, reason: 'disabled' };
    await sync();
    if (!state.mounted) return { opened: false, reason: state.lastError || 'not_mounted' };
    const results = await evaluateOnHubTargets('Boolean(globalThis.__agyComputerUseHost?.openSettings?.())');
    const opened = results.some((r) => r.value === true);
    return { opened };
  }

  async function reloadHostTargets({ ignoreCache = true, timeoutMs = 3_000 } = {}) {
    try {
      const { hubs, reason } = await discoverHubTargets({ timeoutMs: Math.min(timeoutMs, 2_000) });
      if (hubs.length === 0) return { refreshed: false, reloadedCount: 0, reason };

      let reloadedCount = 0;
      for (const hub of hubs) {
        try {
          await withHubClient(
            hub,
            async (client) => {
              await client.send('Page.reload', { ignoreCache: Boolean(ignoreCache) }, timeoutMs);
            },
            { timeoutMs: Math.min(timeoutMs, 2_000) },
          );
          reloadedCount += 1;
        } catch {
          // Try next hub target if any.
        }
      }
      return {
        refreshed: reloadedCount > 0,
        reloadedCount,
        via: 'cdp_page_reload',
        reason: reloadedCount > 0 ? '' : 'reload_failed',
      };
    } catch {
      return { refreshed: false, reloadedCount: 0, reason: 'cdp_error' };
    }
  }

  async function setUpdateNotice(next) {
    hasExplicitUpdateNotice = true;
    if (!next || typeof next !== 'object') {
      currentUpdateNotice = null;
    } else {
      currentUpdateNotice = {
        hasUpdate: Boolean(next.hasUpdate),
        latestVersion: String(next.latestVersion || ''),
        currentVersion: String(next.currentVersion || PLUGIN_VERSION),
      };
    }
    if (stopped || !isEnabled) return { pushed: false, notice: currentUpdateNotice };
    try {
      const payload = JSON.stringify(currentUpdateNotice);
      const results = await evaluateOnHubTargets(
        `try { globalThis.__agyComputerUseHost?.setUpdateNotice?.(${payload}); } catch {}`,
      );
      return { pushed: results.length > 0, notice: currentUpdateNotice };
    } catch {
      return { pushed: false, notice: currentUpdateNotice };
    }
  }

  async function setEnabled(next) {
    isEnabled = Boolean(next);
    state.enabled = isEnabled;
    return sync();
  }

  function clearStartupRetryTimers() {
    for (const t of startupRetryTimers) clearTimeout(t);
    startupRetryTimers = [];
  }

  function start() {
    if (stopped) return;
    clearStartupRetryTimers();
    const initialSync = sync();
    if (pollIntervalMs > 0) {
      // Fast post-restart/post-reload mount ramp: if the first sync ran while Antigravity Hub was still
      // reloading after Page.reload or plugin respawn, retry quickly instead of waiting a full 8s poll tick.
      void initialSync.then((st) => {
        if (stopped || !isEnabled || st?.mounted) return;
        for (const delayMs of [550, 1400, 2800]) {
          const t = setTimeout(() => {
            if (!stopped && isEnabled && !state.mounted) void sync();
          }, delayMs);
          t.unref?.();
          startupRetryTimers.push(t);
        }
      });
    }
    if (!pollTimer && pollIntervalMs > 0) {
      pollTimer = setInterval(() => {
        if (!stopped && isEnabled) void sync();
      }, pollIntervalMs);
      pollTimer.unref?.();
    }
  }

  async function stop() {
    stopped = true;
    clearStartupRetryTimers();
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    try {
      await evaluateOnHubTargets('try { globalThis.__agyComputerUseHost?.dispose?.(); } catch {}');
    } catch {
      // Best-effort DOM cleanup on shutdown.
    }
    closeAllPooledClients();
    state.mounted = false;
  }

  async function prepareForReload() {
    // Pause polling and clear stale DOM/overlay bound to this dying sidecar port before triggering Page.reload,
    // preventing a dying process from re-injecting an obsolete port/update badge into the freshly reloading Hub.
    clearStartupRetryTimers();
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    try {
      await evaluateOnHubTargets('try { globalThis.__agyComputerUseHost?.dispose?.(); } catch {}');
    } catch {
      // Best-effort DOM cleanup before reload.
    }
    closeAllPooledClients();
    state.mounted = false;
  }

  function getStatus() {
    return { ...state };
  }

  return {
    start,
    stop,
    sync,
    setEnabled,
    setUpdateNotice,
    openSettingsInHost,
    openAuxPaneInHost,
    prepareForReload,
    reloadHostTargets,
    getHostContentBounds,
    getActiveConversationId,
    getStatus,
  };
}

// Zero-dependency CDP client that mounts the AGY Computer Use left-sidebar entry & Settings canvas (`src/cdp/injector.mjs`).

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { PLUGIN_DISPLAY_NAME, PLUGIN_ID, PLUGIN_VERSION, SIDECAR_ID } from '../shared/constants.mjs';
import {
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
    const socket = new WebSocketImpl(wsUrl);

    const openTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { socket.close(); } catch {}
      reject(new Error('CDP WebSocket open timed out'));
    }, timeoutMs);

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
      rejectAll('CDP WebSocket closed');
    });

    socket.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (msg.id === undefined || !pending.has(msg.id)) return;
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
            pending.set(id, { resolve: res, reject: rej, timer });
            socket.send(JSON.stringify({ id, method, params }));
          });
        },
        close() {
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
} = {}) {
  let isEnabled = Boolean(enabled);
  let stopped = false;
  let pollTimer = null;
  let inFlight = null;
  let currentUpdateNotice = null;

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

  async function evaluateOnHubTargets(expression) {
    const info = readCdpPort(state.portFilePath);
    state.portFileFound = Boolean(info);
    state.cdpPort = info ? info.port : null;
    if (!info) {
      state.targetCount = 0;
      state.mounted = false;
      state.lastError = 'DevToolsActivePort not found (Antigravity not launched with --remote-debugging-port)';
      return [];
    }

    const res = await fetchFn(`http://127.0.0.1:${info.port}/json/list`, {
      signal: AbortSignal.timeout(3_000),
    });
    if (!res.ok) {
      throw new Error(`CDP /json/list HTTP ${res.status}`);
    }
    const targets = await res.json();
    const hubs = (Array.isArray(targets) ? targets : []).filter(isHubTarget);
    state.targetCount = hubs.length;

    const results = [];
    for (const hub of hubs) {
      let client = null;
      try {
        client = await connectFn(hub.webSocketDebuggerUrl);
        const evalRes = await client.send('Runtime.evaluate', {
          expression,
          returnByValue: true,
        });
        results.push({ target: hub.title, value: evalRes?.result?.value });
      } finally {
        client?.close();
      }
    }
    return results;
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

        const script = buildHostClientScript({
          port: srv.port,
          token: srv.adminToken,
          version: PLUGIN_VERSION,
          pluginId: PLUGIN_ID,
          sidecarId: SIDECAR_ID,
          displayName: PLUGIN_DISPLAY_NAME,
          updateNotice: currentUpdateNotice,
        });

        const results = await evaluateOnHubTargets(script);
        state.mounted = results.some(
          (r) => r.value?.status === 'mounted' || r.value?.status === 'already_mounted',
        );
        state.lastError = results.length === 0 && state.portFileFound ? 'No Antigravity Hub target found' : '';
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
      const info = readCdpPort(state.portFilePath);
      if (!info) return null;
      const res = await fetchFn(`http://127.0.0.1:${info.port}/json/list`, {
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) return null;
      const targets = await res.json();
      const hubs = (Array.isArray(targets) ? targets : []).filter(isHubTarget);
      if (hubs.length === 0) return null;

      const probeExpr = buildContentBoundsProbeScript();
      const candidates = [];
      for (const hub of hubs) {
        let client = null;
        try {
          client = await connectFn(hub.webSocketDebuggerUrl, { timeoutMs });
          const evalRes = await client.send(
            'Runtime.evaluate',
            { expression: probeExpr, returnByValue: true },
            timeoutMs,
          );
          const val = evalRes?.result?.value;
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
        } finally {
          client?.close();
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
      const info = readCdpPort(state.portFilePath);
      if (!info) return null;
      const res = await fetchFn(`http://127.0.0.1:${info.port}/json/list`, {
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) return null;
      const targets = await res.json();
      const hubs = (Array.isArray(targets) ? targets : []).filter(isHubTarget);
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
        let client = null;
        try {
          client = await connectFn(hub.webSocketDebuggerUrl, { timeoutMs: Math.min(timeoutMs, 800) });
          const evalRes = await client.send(
            'Runtime.evaluate',
            { expression: 'Boolean(document.hasFocus && document.hasFocus())', returnByValue: true },
            Math.min(timeoutMs, 800),
          );
          if (evalRes?.result?.value === true) {
            return conv;
          }
        } catch {
          // Try next hub window.
        } finally {
          client?.close();
        }
      }
      return fallbackConv;
    } catch {
      return null;
    }
  }

  async function openAuxPaneInHost({ timeoutMs = 3_500 } = {}) {
    try {
      const info = readCdpPort(state.portFilePath);
      if (!info) return { opened: false, reason: 'no_cdp_port' };
      const res = await fetchFn(`http://127.0.0.1:${info.port}/json/list`, {
        signal: AbortSignal.timeout(Math.min(timeoutMs, 2_000)),
      });
      if (!res.ok) return { opened: false, reason: `cdp_http_${res.status}` };
      const targets = await res.json();
      const hubs = (Array.isArray(targets) ? targets : []).filter(isHubTarget);
      if (hubs.length === 0) return { opened: false, reason: 'no_hub_target' };

      const expr = buildOpenAuxPaneScript({
        pluginId: PLUGIN_ID,
        sidecarId: SIDECAR_ID,
        displayName: PLUGIN_DISPLAY_NAME,
      });
      for (const hub of hubs) {
        let client = null;
        try {
          client = await connectFn(hub.webSocketDebuggerUrl, { timeoutMs: Math.min(timeoutMs, 2_000) });
          const evalRes = await client.send(
            'Runtime.evaluate',
            { expression: expr, returnByValue: true, awaitPromise: true },
            timeoutMs,
          );
          const val = evalRes?.result?.value;
          if (val && val.opened === true) {
            return { opened: true, via: val.via || 'cdp' };
          }
        } catch {
          // Try next hub target if any.
        } finally {
          client?.close();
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
      const info = readCdpPort(state.portFilePath);
      if (!info) return { refreshed: false, reloadedCount: 0, reason: 'no_cdp_port' };
      const res = await fetchFn(`http://127.0.0.1:${info.port}/json/list`, {
        signal: AbortSignal.timeout(Math.min(timeoutMs, 2_000)),
      });
      if (!res.ok) return { refreshed: false, reloadedCount: 0, reason: `cdp_http_${res.status}` };
      const targets = await res.json();
      const hubs = (Array.isArray(targets) ? targets : []).filter(isHubTarget);
      if (hubs.length === 0) return { refreshed: false, reloadedCount: 0, reason: 'no_hub_target' };

      let reloadedCount = 0;
      for (const hub of hubs) {
        let client = null;
        try {
          client = await connectFn(hub.webSocketDebuggerUrl, { timeoutMs: Math.min(timeoutMs, 2_000) });
          await client.send('Page.reload', { ignoreCache: Boolean(ignoreCache) }, timeoutMs);
          reloadedCount += 1;
        } catch {
          // Try next hub target if any.
        } finally {
          client?.close();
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

  function start() {
    if (stopped) return;
    void sync();
    if (!pollTimer && pollIntervalMs > 0) {
      pollTimer = setInterval(() => {
        if (!stopped && isEnabled) void sync();
      }, pollIntervalMs);
      pollTimer.unref?.();
    }
  }

  async function stop() {
    stopped = true;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    try {
      await evaluateOnHubTargets('try { globalThis.__agyComputerUseHost?.dispose?.(); } catch {}');
    } catch {
      // Best-effort DOM cleanup on shutdown.
    }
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
    reloadHostTargets,
    getHostContentBounds,
    getActiveConversationId,
    getStatus,
  };
}

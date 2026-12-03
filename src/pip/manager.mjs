// Cross-platform Always-on-Top Floating PiP Controller & Auto-Popup Lifecycle (`src/pip/manager.mjs`).

import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NdjsonLineFramer } from '../shared/ndjson.mjs';
import { terminateChildProcess } from '../shared/process.mjs';
import { resolvePluginDataDir } from '../shared/settings.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SWIFT_SOURCE_PATH = join(__dirname, 'macos-pip.swift');

const PIP_SIZE_PRESETS = Object.freeze({
  compact: { maxW: 320, maxH: 220, portraitW: 230, portraitH: 310 },
  medium: { maxW: 380, maxH: 255, portraitW: 260, portraitH: 350 },
  large: { maxW: 460, maxH: 310, portraitW: 300, portraitH: 405 },
});

export function computePipDimensions(sizePreset = 'medium', targetBounds = null) {
  const spec = PIP_SIZE_PRESETS[sizePreset] || PIP_SIZE_PRESETS.medium;
  const bw = Number(targetBounds?.width || 0);
  const bh = Number(targetBounds?.height || 0);
  if (bw > 40 && bh > 40) {
    const aspect = bw / bh;
    if (aspect < 0.85) {
      // Portrait window (e.g. macOS Calculator): tall sleek card like Codex PiP
      const h = spec.portraitH;
      const w = Math.max(210, Math.min(spec.maxW, Math.round(h * Math.max(0.56, aspect))));
      return { width: w, height: h };
    }
    const w = spec.maxW;
    const h = Math.max(185, Math.min(spec.maxH + 30, Math.round(w / Math.min(1.9, aspect))));
    return { width: w, height: h };
  }
  return { width: spec.maxW, height: spec.maxH };
}

export function ensureMacPipBinary({
  dataDir = resolvePluginDataDir(),
  swiftSourcePath = SWIFT_SOURCE_PATH,
  platform = process.platform,
  execSyncFn = execFileSync,
} = {}) {
  if (platform !== 'darwin') {
    return { available: false, reason: 'macos_only', binaryPath: null };
  }
  if (!existsSync(swiftSourcePath)) {
    return { available: false, reason: 'source_missing', binaryPath: null };
  }

  const binDir = join(dataDir, 'bin');
  const binPath = join(binDir, 'agy-pip-helper');
  const hashPath = join(binDir, 'agy-pip-helper.sha256');

  const sourceHash = createHash('sha256').update(readFileSync(swiftSourcePath)).digest('hex').slice(0, 16);
  const existingHash = existsSync(hashPath) ? readFileSync(hashPath, 'utf8').trim() : '';

  if (existsSync(binPath) && existingHash === sourceHash) {
    return { available: true, binaryPath: binPath, compiled: false };
  }

  mkdirSync(binDir, { recursive: true });
  try {
    execSyncFn(
      'swiftc',
      ['-O', '-framework', 'Cocoa', '-framework', 'WebKit', swiftSourcePath, '-o', binPath],
      { timeout: 45_000, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    writeFileSync(hashPath, `${sourceHash}\n`, 'utf8');
    return { available: true, binaryPath: binPath, compiled: true };
  } catch (err) {
    return {
      available: false,
      reason: `swiftc_failed: ${err?.stderr ? String(err.stderr).slice(0, 200) : err.message}`,
      binaryPath: null,
    };
  }
}

const APP_NAME_ALIASES = Object.freeze({
  calculator: ['calculator', '计算器'],
  notes: ['notes', '备忘录'],
  finder: ['finder', '访达'],
  terminal: ['terminal', '终端'],
  textedit: ['textedit', '文本编辑'],
  calendar: ['calendar', '日历'],
  reminders: ['reminders', '提醒事项'],
  messages: ['messages', '信息'],
  music: ['music', '音乐'],
  photos: ['photos', '照片'],
  preview: ['preview', '预览'],
  safari: ['safari'],
  systempreferences: ['system settings', 'system preferences', '系统设置', '系统偏好设置'],
  systemsettings: ['system settings', 'system preferences', '系统设置', '系统偏好设置'],
  activitymonitor: ['activity monitor', '活动监视器'],
});

function buildAppMatchTokens(rawApp) {
  const clean = String(rawApp || '').trim().toLowerCase();
  if (!clean) return [];
  const tokens = new Set([clean]);
  // Handle macOS bundle IDs like `com.apple.calculator` or `.app` paths like `/System/Applications/Calculator.app`
  const fromPath = clean.replace(/\/+$/, '').split('/').pop().replace(/\.app$/i, '');
  if (fromPath) tokens.add(fromPath);
  if (clean.includes('.')) {
    const tail = clean.split('.').pop();
    if (tail && tail.length >= 2) tokens.add(tail);
  }
  for (const tok of [...tokens]) {
    const key = tok.replace(/[\s_-]+/g, '');
    const aliases = APP_NAME_ALIASES[key];
    if (aliases) {
      for (const a of aliases) tokens.add(a);
    }
  }
  return [...tokens];
}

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

export function createPipManager({
  getServerInfo,
  settingsStore,
  discovery = null,
  getAnchorBounds = null,
  openAuxPaneFallback = null,
  platform = process.platform,
  dataDir = resolvePluginDataDir(),
  ensureBinary = ensureMacPipBinary,
  spawnFn = spawn,
  fallbackLauncher = null,
} = {}) {
  let proc = null;
  let framer = null;
  let helperBin = null;
  let compileError = '';
  let visible = false;
  let expanded = false;
  let activeTarget = null; // { pid, windowId, appName }
  let actionLabel = '';
  let actionTool = '';
  let actionApp = '';
  let actionEnded = false;
  let activeRunKey = '';
  let dismissedRunKey = '';
  let auxFallbackRunKey = '';
  let lastActivityAt = 0;
  let lastDirectActivityAt = 0;
  let autoHideTimer = null;
  let destroyed = false;

  function buildPipUrl(target = null, { includeTarget = false } = {}) {
    const srv = getServerInfo();
    if (!srv || !srv.origin) return '';
    const qs = new URLSearchParams({ token: srv.adminToken });
    if (includeTarget && target?.pid) qs.set('pid', String(target.pid));
    if (includeTarget && target?.windowId) qs.set('window_id', String(target.windowId));
    return `${srv.origin}/pip?${qs.toString()}`;
  }

  function ensureHelperProcess() {
    if (destroyed || platform !== 'darwin') return false;
    if (proc && !proc.killed && proc.exitCode === null) return true;

    if (!helperBin) {
      const built = ensureBinary({ dataDir, platform });
      if (!built.available) {
        compileError = built.reason || 'pip_helper_unavailable';
        return false;
      }
      helperBin = built.binaryPath;
      compileError = '';
    }

    const child = spawnFn(helperBin, [], {
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    proc = child;
    framer = new NdjsonLineFramer({
      onLine(line) {
        try {
          const ev = JSON.parse(line);
          if (ev.event === 'closed') {
            visible = false;
            expanded = false;
            dismissedRunKey = activeRunKey || 'manual';
            clearAutoHide();
          } else if (ev.event === 'hidden') {
            visible = false;
            expanded = false;
          } else if (ev.event === 'shown') {
            visible = true;
            expanded = Boolean(ev.expanded);
          } else if (ev.event === 'expanded') {
            expanded = Boolean(ev.expanded);
          }
        } catch {
          // Ignore malformed stdout lines.
        }
      },
    });

    child.stdout?.on('data', (chunk) => framer?.push(chunk));
    child.once('exit', () => {
      if (proc === child) {
        proc = null;
        visible = false;
        expanded = false;
      }
    });
    child.once('error', (err) => {
      compileError = err.message;
      if (proc === child) {
        proc = null;
        visible = false;
      }
    });
    return true;
  }

  function sendHelper(obj) {
    if (!proc || !proc.stdin || proc.stdin.destroyed) return false;
    try {
      proc.stdin.write(`${JSON.stringify(obj)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  function clearAutoHide() {
    if (autoHideTimer) {
      clearTimeout(autoHideTimer);
      autoHideTimer = null;
    }
  }

  function scheduleAutoHide(overrideSec = null) {
    clearAutoHide();
    const s = settingsStore.get();
    const delaySec = overrideSec !== null ? overrideSec : Number(s.pipAutoHideSec || 0);
    if (delaySec <= 0 || expanded) return;
    autoHideTimer = setTimeout(() => {
      autoHideTimer = null;
      if (visible && !expanded) {
        actionLabel = '';
        actionTool = '';
        actionApp = '';
        actionEnded = false;
        hide({ userDismissed: false });
      }
    }, delaySec * 1000);
    autoHideTimer.unref?.();
  }

  async function resolveTargetFromDiscovery({ pid = null, windowId = null, app = '', forceRefresh = false } = {}) {
    const numPid = Number(pid);
    const numWid = Number(windowId);
    const hasPid = Number.isInteger(numPid) && numPid > 0;
    const hasWid = Number.isInteger(numWid) && numWid > 0;
    const cleanApp = String(app || '').trim();

    if (discovery && (hasPid || cleanApp)) {
      try {
        let snap = await discovery.getSnapshot({ force: forceRefresh });
        let hit = matchWindowByTarget(snap.windows, {
          pid: hasPid ? numPid : null,
          windowId: hasWid ? numWid : null,
          app: cleanApp,
        });
        if (!hit && !forceRefresh) {
          snap = await discovery.getSnapshot({ force: true });
          hit = matchWindowByTarget(snap.windows, {
            pid: hasPid ? numPid : null,
            windowId: hasWid ? numWid : null,
            app: cleanApp,
          });
        }
        if (hit) {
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

  async function resolveTargetBounds(target) {
    if (!target?.pid || !discovery) return null;
    try {
      let snap = await discovery.getSnapshot();
      let hit = matchWindowByTarget(snap.windows, { pid: target.pid, windowId: target.windowId });
      if (!hit) {
        snap = await discovery.getSnapshot({ force: true });
        hit = matchWindowByTarget(snap.windows, { pid: target.pid, windowId: target.windowId });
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

  async function resolveAnchorBounds() {
    if (typeof getAnchorBounds !== 'function') return null;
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
        return {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        };
      }
      return null;
    } catch {
      return null;
    }
  }

  async function show({ pid = null, windowId = null, appName = '', manual = false } = {}) {
    if (destroyed) return { shown: false, reason: 'destroyed' };
    const s = settingsStore.get();

    let resolvedBounds = null;
    if (pid || windowId || appName) {
      const resolved = await resolveTargetFromDiscovery({ pid, windowId, app: appName });
      if (resolved) {
        const targetChanged =
          !activeTarget ||
          activeTarget.pid !== resolved.pid ||
          activeTarget.windowId !== resolved.windowId;
        activeTarget = {
          pid: resolved.pid,
          windowId: resolved.windowId,
          appName: resolved.appName || appName || activeTarget?.appName || '',
        };
        resolvedBounds = resolved.bounds;
        if (targetChanged) discovery?.invalidate?.();
      }
    }
    if (manual) {
      dismissedRunKey = '';
      auxFallbackRunKey = '';
      clearAutoHide();
    }

    const url = buildPipUrl(activeTarget, { includeTarget: false });
    if (!url) return { shown: false, reason: 'server_not_ready' };

    if (platform === 'darwin' && ensureHelperProcess()) {
      const [bounds, anchorRect] = await Promise.all([
        resolvedBounds ? Promise.resolve(resolvedBounds) : resolveTargetBounds(activeTarget),
        resolveAnchorBounds(),
      ]);
      const dims = computePipDimensions(s.pipSize, bounds);
      sendHelper({
        cmd: 'show',
        url,
        corner: s.pipCorner,
        width: dims.width,
        height: dims.height,
        anchorRect,
      });
      visible = true;
      return { shown: true, mode: 'native-nspanel', dims, anchorRect };
    }

    // Fallback Priority 1 (both auto & manual): open Antigravity's Right Split Console via CDP.
    // On auto-popup, trigger at most once per task run so manually collapsing the right pane is respected.
    if (typeof openAuxPaneFallback === 'function') {
      const runKey = activeRunKey || 'auto';
      const shouldTryAux = manual || auxFallbackRunKey !== runKey;
      if (shouldTryAux) {
        if (!manual) auxFallbackRunKey = runKey;
        try {
          const auxRes = await openAuxPaneFallback();
          if (auxRes && auxRes.opened) {
            return { shown: true, mode: 'aux-pane-fallback', via: auxRes.via || 'cdp' };
          }
        } catch {
          // Continue to standalone browser fallback if manual.
        }
      } else {
        return { shown: false, reason: 'aux_fallback_already_opened' };
      }
    }

    // Fallback Priority 2 (manual only when CDP / right pane is unavailable): open standalone HD window.
    if (manual && typeof fallbackLauncher === 'function') {
      const fallbackUrl = buildPipUrl(activeTarget, { includeTarget: true });
      const dims = computePipDimensions(s.pipSize, null);
      const res = fallbackLauncher(fallbackUrl, { width: dims.width, height: dims.height });
      return { shown: true, mode: res.mode || 'fallback-popout', dims };
    }

    return { shown: false, reason: compileError || 'unsupported_platform' };
  }

  function hide({ userDismissed = false } = {}) {
    clearAutoHide();
    if (userDismissed) {
      dismissedRunKey = activeRunKey || 'manual';
    }
    if (proc) {
      sendHelper({ cmd: 'hide' });
    }
    visible = false;
    expanded = false;
    return { hidden: true };
  }

  function setExpanded(next) {
    expanded = Boolean(next);
    if (expanded) clearAutoHide();
    if (proc) {
      sendHelper({ cmd: 'expand', expanded });
    }
    return { expanded };
  }

  /**
   * Called automatically by the MCP proxy (or session observer) whenever an Agent invokes a GUI tool.
   */
  async function reportActivity({
    pid = null,
    windowId = null,
    app = '',
    tool = '',
    session = '',
    ended = false,
    source = 'mcp',
  } = {}) {
    if (destroyed) return { autoPopped: false };
    const now = Date.now();
    const isPassive = source === 'passive';

    // Never let generic passive daemon-session polling clobber a recent direct MCP target.
    if (isPassive && lastDirectActivityAt > 0 && now - lastDirectActivityAt < 60_000) {
      return { autoPopped: false, reason: 'direct_activity_recent' };
    }

    lastActivityAt = now;
    if (!isPassive) {
      lastDirectActivityAt = now;
    }

    if (ended) {
      actionLabel = '任务已完成';
      actionTool = 'end_session';
      actionApp = '';
      actionEnded = true;
      if (visible) scheduleAutoHide(Math.min(5, Math.max(2, Number(settingsStore.get().pipAutoHideSec || 5))));
      return { autoPopped: false, ended: true };
    }

    // Derive a run key so manual dismiss suppresses re-popping during the same task,
    // while a brand-new session or gap > 30s cleanly re-enables auto-popup.
    const nextRunKey = session ? `sess:${session}` : `auto:${Math.floor(now / 30_000)}`;
    if (nextRunKey !== activeRunKey) {
      activeRunKey = nextRunKey;
      if (dismissedRunKey && dismissedRunKey !== nextRunKey) {
        dismissedRunKey = '';
      }
    }

    actionEnded = false;
    if (pid || windowId || app) {
      const resolved = await resolveTargetFromDiscovery({
        pid,
        windowId,
        app,
        forceRefresh: tool === 'launch_app',
      });
      if (resolved) {
        const changed =
          !activeTarget ||
          activeTarget.pid !== resolved.pid ||
          activeTarget.windowId !== resolved.windowId;
        activeTarget = {
          pid: resolved.pid,
          windowId: resolved.windowId,
          appName: resolved.appName || app || activeTarget?.appName || '',
        };
        if (changed) discovery?.invalidate?.();
      }
    }

    if (tool) {
      actionTool = tool;
      actionApp = activeTarget?.appName || app || '';
      actionLabel = formatActionLabel(tool, actionApp);
    }

    const s = settingsStore.get();
    if (!s.autoPip) return { autoPopped: false, reason: 'auto_pip_disabled' };
    if (dismissedRunKey === activeRunKey) return { autoPopped: false, reason: 'dismissed_for_run' };

    const res = await show({
      pid: activeTarget?.pid || null,
      windowId: activeTarget?.windowId || null,
      appName: activeTarget?.appName || app,
      manual: false,
    });
    scheduleAutoHide();
    return { autoPopped: Boolean(res.shown), ...res };
  }

  function getStatus() {
    const s = settingsStore.get();
    return {
      supported: platform === 'darwin',
      autoPip: s.autoPip,
      corner: s.pipCorner,
      size: s.pipSize,
      autoHideSec: s.pipAutoHideSec,
      visible,
      expanded,
      activeTarget,
      actionLabel,
      actionTool,
      actionApp,
      actionEnded,
      lastActivityAt,
      lastDirectActivityAt,
      helperReady: Boolean(helperBin && proc && !proc.killed),
      error: compileError || null,
    };
  }

  function destroy() {
    destroyed = true;
    clearAutoHide();
    if (proc) {
      sendHelper({ cmd: 'quit' });
      const child = proc;
      proc = null;
      terminateChildProcess(child);
    }
    visible = false;
    expanded = false;
  }

  return {
    show,
    hide,
    setExpanded,
    reportActivity,
    getStatus,
    destroy,
  };
}

function formatActionLabel(tool, app) {
  const map = {
    launch_app: '正在启动应用',
    get_window_state: '正在读取界面',
    run_steps: '正在批量操作',
    run_script: '正在执行脚本',
    click: '正在点击',
    double_click: '正在双击',
    right_click: '正在右键',
    drag: '正在拖拽',
    type_text: '正在输入文本',
    press_key: '正在按键',
    hotkey: '正在执行快捷键',
    set_value: '正在设置控件值',
    scroll: '正在滚动',
    invoke_menu: '正在调用菜单',
    set_window_frame: '正在调整窗口',
    agent_display: '正在操作虚拟屏',
    verify_state: '正在校验状态',
    session_active: '正在后台操控',
  };
  const verb = map[tool] || `正在执行 ${tool}`;
  return app ? `${verb} · ${app}` : verb;
}

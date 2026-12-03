// Cross-platform Always-on-Top Floating PiP Controller, Multi-Session Isolation & In-Flight Lifecycle (`src/pip/manager.mjs`).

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

const MAX_TRACKED_RUNS = 24;
const INFLIGHT_STALE_MS = 120_000;
const MIN_MID_TASK_GRACE_SEC = 30;
const DIRECT_ACTIVITY_PROTECT_MS = 60_000;

const PIP_SIZE_PRESETS = Object.freeze({
  compact: { maxW: 320, maxH: 220, portraitW: 230, portraitH: 310 },
  medium: { maxW: 380, maxH: 255, portraitW: 260, portraitH: 350 },
  large: { maxW: 460, maxH: 310, portraitW: 300, portraitH: 405 },
});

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

function buildAppMatchTokens(rawApp) {
  const clean = String(rawApp || '').trim().toLowerCase();
  if (!clean) return [];
  const tokens = new Set([clean]);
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
  getActiveConversationId = null,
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
  let destroyed = false;

  // Per-session isolated run table so concurrent Antigravity conversations never clobber each other.
  const runs = new Map(); // runKey -> RunState
  let displayedRunKey = '';
  // null = host conversation context unknown (unit tests / no CDP); '' = non-conversation page; '<id>' = active chat.
  let activeConversationId = null;
  let lastActivityAt = 0;
  let lastDirectActivityAt = 0;

  function buildPipUrl(target = null, { includeTarget = false } = {}) {
    const srv = getServerInfo();
    if (!srv || !srv.origin) return '';
    const qs = new URLSearchParams({ token: srv.adminToken });
    if (includeTarget && target?.pid) qs.set('pid', String(target.pid));
    if (includeTarget && target?.windowId) qs.set('window_id', String(target.windowId));
    return `${srv.origin}/pip?${qs.toString()}`;
  }

  function clearRunTimer(run) {
    if (run && run.expireTimer) {
      clearTimeout(run.expireTimer);
      run.expireTimer = null;
    }
  }

  function removeRun(runKey) {
    const run = runs.get(runKey);
    if (!run) return;
    clearRunTimer(run);
    runs.delete(runKey);
    if (displayedRunKey === runKey) {
      displayedRunKey = '';
    }
  }

  function trimRunCapacity() {
    while (runs.size > MAX_TRACKED_RUNS) {
      let oldestKey = '';
      let oldestScore = Infinity;
      for (const [key, r] of runs) {
        if (key === displayedRunKey) continue;
        // Prefer evicting ended or dismissed runs before active ones.
        const score = (r.actionEnded || r.dismissed ? 0 : 1e15) + r.lastActivityAt;
        if (score < oldestScore) {
          oldestScore = score;
          oldestKey = key;
        }
      }
      if (!oldestKey) break;
      removeRun(oldestKey);
    }
  }

  function isRunInflight(run, now = Date.now()) {
    return Boolean(run && run.inflightCount > 0 && now - run.lastInflightStartAt < INFLIGHT_STALE_MS);
  }

  function isRunEligibleForConversation(run, convId) {
    if (!run || run.dismissed) return false;
    if (convId === null || convId === undefined) return true;
    if (!run.conversationId) return true; // Global/unbound run (e.g. manual without conversation or no CDP).
    return run.conversationId === convId;
  }

  function selectBestRun(convId = activeConversationId, { includeAutoDisabled = false } = {}) {
    const s = settingsStore.get();
    const now = Date.now();
    let best = null;
    for (const run of runs.values()) {
      if (!isRunEligibleForConversation(run, convId)) continue;
      if (!includeAutoDisabled && !run.manual && !s.autoPip) continue;
      if (!best) {
        best = run;
        continue;
      }
      const runInflight = isRunInflight(run, now);
      const bestInflight = isRunInflight(best, now);
      if (runInflight !== bestInflight) {
        if (runInflight) best = run;
        continue;
      }
      if (run.actionEnded !== best.actionEnded) {
        if (!run.actionEnded) best = run;
        continue;
      }
      if (run.lastActivityAt > best.lastActivityAt) {
        best = run;
      }
    }
    return best;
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
            const cur = runs.get(displayedRunKey);
            if (cur) {
              if (cur.manual) {
                removeRun(cur.runKey);
              } else {
                cur.dismissed = true;
                clearRunTimer(cur);
              }
            }
            displayedRunKey = '';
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

  function hideHelperOnly() {
    if (proc && visible) {
      sendHelper({ cmd: 'hide' });
    }
    visible = false;
    expanded = false;
    displayedRunKey = '';
  }

  function scheduleRunExpiry(run, overrideSec = null) {
    if (!run || destroyed) return;
    clearRunTimer(run);
    if (run.manual) return;

    const now = Date.now();
    // Never auto-hide while a tool call (e.g. a long `run_steps` batch) is still executing!
    if (isRunInflight(run, now)) {
      const remainingMs = Math.max(5_000, INFLIGHT_STALE_MS - (now - run.lastInflightStartAt));
      run.expireTimer = setTimeout(() => {
        run.expireTimer = null;
        if (!runs.has(run.runKey)) return;
        run.inflightCount = 0;
        scheduleRunExpiry(run);
      }, remainingMs);
      run.expireTimer.unref?.();
      return;
    }

    const s = settingsStore.get();
    const baseSec = Number(s.pipAutoHideSec || 0);
    if (baseSec <= 0 && overrideSec === null) return;

    let waitSec;
    if (overrideSec !== null) {
      waitSec = Math.max(1, overrideSec);
    } else if (run.actionEnded) {
      waitSec = Math.min(5, Math.max(2, baseSec));
    } else if (run.source === 'passive') {
      waitSec = Math.max(12, baseSec);
    } else {
      // Mid-task grace period between consecutive tool calls so LLM thinking never causes hide/re-pop flicker.
      waitSec = Math.max(MIN_MID_TASK_GRACE_SEC, baseSec * 3);
    }

    run.expireTimer = setTimeout(() => {
      run.expireTimer = null;
      if (!runs.has(run.runKey)) return;
      if (displayedRunKey === run.runKey && expanded) {
        // User is actively zoomed into this preview; postpone expiration cleanly.
        scheduleRunExpiry(run, waitSec);
        return;
      }
      if (isRunInflight(run)) {
        scheduleRunExpiry(run);
        return;
      }
      const wasDisplayed = displayedRunKey === run.runKey;
      removeRun(run.runKey);
      if (wasDisplayed) {
        void reconcileDisplay();
      }
    }, waitSec * 1000);
    run.expireTimer.unref?.();
  }

  async function resolveLiveConversationId() {
    if (typeof getActiveConversationId !== 'function') return null;
    try {
      const convId = await getActiveConversationId();
      if (typeof convId === 'string') {
        activeConversationId = convId;
        return convId;
      }
      return null;
    } catch {
      return null;
    }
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

  async function displayRun(run, { manual = false, resolvedBounds = null } = {}) {
    if (destroyed || !run) return { shown: false, reason: 'destroyed' };
    const s = settingsStore.get();
    const url = buildPipUrl(run.activeTarget, { includeTarget: false });
    if (!url) return { shown: false, reason: 'server_not_ready' };

    displayedRunKey = run.runKey;

    if (platform === 'darwin' && ensureHelperProcess()) {
      const [bounds, anchorRect] = await Promise.all([
        resolvedBounds
          ? Promise.resolve(resolvedBounds)
          : run.lastBounds
            ? Promise.resolve(run.lastBounds)
            : resolveTargetBounds(run.activeTarget),
        resolveAnchorBounds(),
      ]);
      if (bounds) run.lastBounds = bounds;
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
      return { shown: true, mode: 'native-nspanel', dims, anchorRect, runKey: run.runKey };
    }

    // Fallback Priority 1 (both auto & manual): open Antigravity's Right Split Console via CDP.
    // On auto-popup, trigger at most once per task run so manually collapsing the right pane is respected.
    if (typeof openAuxPaneFallback === 'function') {
      const shouldTryAux = manual || !run.auxFallbackOpened;
      if (shouldTryAux) {
        if (!manual) run.auxFallbackOpened = true;
        try {
          const auxRes = await openAuxPaneFallback();
          if (auxRes && auxRes.opened) {
            return { shown: true, mode: 'aux-pane-fallback', via: auxRes.via || 'cdp', runKey: run.runKey };
          }
        } catch {
          // Continue to standalone browser fallback if manual.
        }
      } else {
        return { shown: false, reason: 'aux_fallback_already_opened', runKey: run.runKey };
      }
    }

    // Fallback Priority 2 (manual only when CDP / right pane is unavailable): open standalone HD window.
    if (manual && typeof fallbackLauncher === 'function') {
      const fallbackUrl = buildPipUrl(run.activeTarget, { includeTarget: true });
      const dims = computePipDimensions(s.pipSize, null);
      const res = fallbackLauncher(fallbackUrl, { width: dims.width, height: dims.height });
      return { shown: true, mode: res.mode || 'fallback-popout', dims, runKey: run.runKey };
    }

    return { shown: false, reason: compileError || 'unsupported_platform', runKey: run.runKey };
  }

  async function reconcileDisplay() {
    if (destroyed) return { visible: false };
    const nextRun = selectBestRun(activeConversationId);
    if (!nextRun) {
      if (visible) {
        hideHelperOnly();
      } else {
        displayedRunKey = '';
      }
      return { visible: false, displayedRunKey: '' };
    }
    // If already showing the exact same run and visible, no need to re-animate unless switching runs.
    if (visible && displayedRunKey === nextRun.runKey) {
      return { visible: true, displayedRunKey };
    }
    const res = await displayRun(nextRun, { manual: nextRun.manual });
    return { visible: Boolean(res.shown && res.mode === 'native-nspanel'), displayedRunKey, ...res };
  }

  async function setActiveConversation(nextConvId) {
    const normalized =
      nextConvId === null || nextConvId === undefined ? null : String(nextConvId).trim();
    if (normalized === activeConversationId) {
      return { changed: false, conversationId: activeConversationId, displayedRunKey };
    }
    activeConversationId = normalized;
    const rec = await reconcileDisplay();
    return {
      changed: true,
      conversationId: activeConversationId,
      displayedRunKey,
      visible: Boolean(rec.visible),
    };
  }

  async function show({
    pid = null,
    windowId = null,
    appName = '',
    manual = false,
    conversationId = '',
  } = {}) {
    if (destroyed) return { shown: false, reason: 'destroyed' };

    if (!manual) {
      const cur = runs.get(displayedRunKey) || selectBestRun(activeConversationId);
      if (!cur) return { shown: false, reason: 'no_active_run' };
      return displayRun(cur, { manual: false });
    }

    const explicitConv = String(conversationId || '').trim();
    const liveConv = explicitConv || (await resolveLiveConversationId());
    const boundConvId = typeof liveConv === 'string' ? liveConv : activeConversationId || '';
    const manualKey = boundConvId ? `manual:${boundConvId}` : 'manual:global';

    let run = runs.get(manualKey);
    const existingTarget = run?.activeTarget || runs.get(displayedRunKey)?.activeTarget || null;
    let resolvedBounds = null;
    let target = existingTarget;

    if (pid || windowId || appName) {
      const resolved = await resolveTargetFromDiscovery({ pid, windowId, app: appName });
      if (resolved) {
        const changed =
          !target || target.pid !== resolved.pid || target.windowId !== resolved.windowId;
        target = {
          pid: resolved.pid,
          windowId: resolved.windowId,
          appName: resolved.appName || appName || target?.appName || '',
        };
        resolvedBounds = resolved.bounds;
        if (changed) discovery?.invalidate?.();
      }
    }

    if (!run) {
      run = {
        runKey: manualKey,
        session: '',
        conversationId: boundConvId,
        activeTarget: target,
        actionLabel: '',
        actionTool: '',
        actionApp: target?.appName || '',
        actionEnded: false,
        inflightCount: 0,
        lastInflightStartAt: 0,
        lastActivityAt: Date.now(),
        lastDirectActivityAt: lastDirectActivityAt,
        source: 'manual',
        dismissed: false,
        auxFallbackOpened: false,
        expireTimer: null,
        manual: true,
      };
      runs.set(manualKey, run);
      trimRunCapacity();
    } else {
      run.activeTarget = target;
      run.actionApp = target?.appName || run.actionApp;
      run.dismissed = false;
      run.auxFallbackOpened = false;
      run.lastActivityAt = Date.now();
      clearRunTimer(run);
    }

    return displayRun(run, { manual: true, resolvedBounds });
  }

  function hide({ userDismissed = false } = {}) {
    const cur = runs.get(displayedRunKey);
    if (cur) {
      if (userDismissed) {
        if (cur.manual) {
          removeRun(cur.runKey);
        } else {
          cur.dismissed = true;
          clearRunTimer(cur);
        }
      } else if (cur.manual) {
        removeRun(cur.runKey);
      }
    }
    if (proc) {
      sendHelper({ cmd: 'hide' });
    }
    visible = false;
    expanded = false;
    displayedRunKey = '';
    return { hidden: true };
  }

  function setExpanded(next) {
    expanded = Boolean(next);
    if (proc) {
      sendHelper({ cmd: 'expand', expanded });
    }
    return { expanded };
  }

  /**
   * Called automatically by the MCP proxy (or passive observer) whenever an Agent invokes a GUI tool.
   * Supports concurrent sessions bound to distinct Antigravity conversations + in-flight `start`/`finish` pairing.
   */
  async function reportActivity({
    pid = null,
    windowId = null,
    app = '',
    tool = '',
    session = '',
    conversationId = '',
    phase = 'instant',
    ended = false,
    source = 'mcp',
  } = {}) {
    if (destroyed) return { autoPopped: false };
    const now = Date.now();
    const isPassive = source === 'passive';

    // Never let generic passive daemon-session polling clobber recent direct MCP activity.
    if (isPassive && lastDirectActivityAt > 0 && now - lastDirectActivityAt < DIRECT_ACTIVITY_PROTECT_MS) {
      return { autoPopped: false, reason: 'direct_activity_recent' };
    }

    lastActivityAt = now;
    if (!isPassive) {
      lastDirectActivityAt = now;
    }

    const cleanSession = String(session || '').trim();
    const explicitConvId = String(conversationId || '').trim();

    // Determine stable per-run key.
    let runKey = '';
    if (cleanSession) {
      runKey = `sess:${cleanSession}`;
    } else if (explicitConvId) {
      runKey = `conv:${explicitConvId}`;
    } else {
      const liveConv = activeConversationId !== null ? activeConversationId : await resolveLiveConversationId();
      if (liveConv) {
        runKey = `conv:${liveConv}`;
      } else {
        // Reuse existing non-ended auto run within 60s window if present.
        const recentAuto = [...runs.values()].find(
          (r) => r.runKey.startsWith('auto:') && !r.actionEnded && now - r.lastActivityAt < 60_000,
        );
        runKey = recentAuto ? recentAuto.runKey : `auto:${Math.floor(now / 60_000)}`;
      }
    }

    let run = runs.get(runKey);
    const isEnd = Boolean(ended || phase === 'end' || tool === 'end_session');

    if (isEnd) {
      if (!run) {
        // If `end_session` arrived without matching key, close the currently displayed non-manual run if any.
        const fallback = runs.get(displayedRunKey);
        if (fallback && !fallback.manual) {
          run = fallback;
        }
      }
      if (run) {
        run.actionEnded = true;
        run.inflightCount = 0;
        run.actionTool = 'end_session';
        run.actionApp = '';
        run.actionLabel = '任务已完成';
        run.lastActivityAt = now;
        scheduleRunExpiry(run);
        if (visible && displayedRunKey === run.runKey && platform === 'darwin' && proc) {
          // Refresh PiP badge immediately to show completion while preserving portrait/landscape dimensions.
          const url = buildPipUrl(run.activeTarget, { includeTarget: false });
          const s = settingsStore.get();
          const dims = computePipDimensions(s.pipSize, run.lastBounds || null);
          sendHelper({
            cmd: 'show',
            url,
            corner: s.pipCorner,
            width: dims.width,
            height: dims.height,
          });
        }
      }
      return { autoPopped: false, ended: true, runKey: run?.runKey || runKey };
    }

    if (!run) {
      // Bind brand-new run strictly to explicit conversationId if provided; otherwise fall back to current active tab.
      const liveConv = explicitConvId || (await resolveLiveConversationId());
      const boundConvId = typeof liveConv === 'string' ? liveConv : activeConversationId || '';
      run = {
        runKey,
        session: cleanSession,
        conversationId: boundConvId,
        conversationBoundBy: explicitConvId ? 'explicit' : boundConvId ? 'heuristic' : 'none',
        activeTarget: null,
        lastBounds: null,
        actionLabel: '',
        actionTool: '',
        actionApp: '',
        actionEnded: false,
        inflightCount: 0,
        lastInflightStartAt: 0,
        lastActivityAt: now,
        lastDirectActivityAt: isPassive ? 0 : now,
        source: isPassive ? 'passive' : 'mcp',
        dismissed: false,
        auxFallbackOpened: false,
        expireTimer: null,
        manual: false,
      };
      runs.set(runKey, run);
      trimRunCapacity();
    } else {
      // Explicit conversationId always wins over an earlier heuristic guess; otherwise preserve existing binding.
      if (explicitConvId && (run.conversationBoundBy !== 'explicit' || !run.conversationId)) {
        const prevConv = run.conversationId;
        run.conversationId = explicitConvId;
        run.conversationBoundBy = 'explicit';
        if (prevConv && prevConv !== explicitConvId && displayedRunKey === run.runKey && !isRunEligibleForConversation(run, activeConversationId)) {
          await reconcileDisplay();
        }
      }
      run.lastActivityAt = now;
      if (!isPassive) {
        run.lastDirectActivityAt = now;
        run.source = 'mcp';
      }
    }

    run.actionEnded = false;
    if (phase === 'start') {
      run.inflightCount += 1;
      run.lastInflightStartAt = now;
    } else if (phase === 'finish') {
      run.inflightCount = Math.max(0, run.inflightCount - 1);
    }

    let resolvedBounds = null;
    if (pid || windowId || app) {
      const resolved = await resolveTargetFromDiscovery({
        pid,
        windowId,
        app,
        forceRefresh: tool === 'launch_app',
      });
      if (resolved) {
        const changed =
          !run.activeTarget ||
          run.activeTarget.pid !== resolved.pid ||
          run.activeTarget.windowId !== resolved.windowId;
        run.activeTarget = {
          pid: resolved.pid,
          windowId: resolved.windowId,
          appName: resolved.appName || app || run.activeTarget?.appName || '',
        };
        resolvedBounds = resolved.bounds;
        if (resolved.bounds) run.lastBounds = resolved.bounds;
        if (changed) discovery?.invalidate?.();
      }
    }

    if (tool) {
      run.actionTool = tool;
      run.actionApp = run.activeTarget?.appName || app || '';
      run.actionLabel = formatActionLabel(tool, run.actionApp);
    }

    scheduleRunExpiry(run);

    const s = settingsStore.get();
    if (!s.autoPip) return { autoPopped: false, reason: 'auto_pip_disabled', runKey: run.runKey };
    if (run.dismissed) return { autoPopped: false, reason: 'dismissed_for_run', runKey: run.runKey };

    // Conversation isolation: if the user switched to another conversation, track in background without popping!
    if (!isRunEligibleForConversation(run, activeConversationId)) {
      return {
        autoPopped: false,
        reason: 'background_conversation',
        runKey: run.runKey,
        conversationId: run.conversationId,
      };
    }

    const res = await displayRun(run, { manual: false, resolvedBounds });
    return {
      autoPopped: Boolean(res.shown),
      conversationId: run.conversationId,
      ...res,
    };
  }

  function hasActiveRuns() {
    return runs.size > 0;
  }

  function getStatus({ conversationId = null } = {}) {
    const s = settingsStore.get();
    const queryConv =
      conversationId !== null && conversationId !== undefined && String(conversationId).trim() !== ''
        ? String(conversationId).trim()
        : activeConversationId;

    const scopedRun =
      (conversationId
        ? selectBestRun(queryConv, { includeAutoDisabled: true })
        : runs.get(displayedRunKey) || selectBestRun(queryConv, { includeAutoDisabled: true })) ||
      null;

    const activeRuns = [...runs.values()].map((r) => ({
      runKey: r.runKey,
      session: r.session,
      conversationId: r.conversationId,
      appName: r.activeTarget?.appName || r.actionApp || '',
      pid: r.activeTarget?.pid || null,
      windowId: r.activeTarget?.windowId || null,
      inflightCount: isRunInflight(r) ? r.inflightCount : 0,
      ended: r.actionEnded,
      dismissed: r.dismissed,
    }));

    return {
      supported: platform === 'darwin',
      autoPip: s.autoPip,
      corner: s.pipCorner,
      size: s.pipSize,
      autoHideSec: s.pipAutoHideSec,
      visible,
      expanded,
      activeConversationId,
      displayedRunKey,
      activeTarget: scopedRun?.activeTarget || null,
      actionLabel: scopedRun?.actionLabel || '',
      actionTool: scopedRun?.actionTool || '',
      actionApp: scopedRun?.actionApp || '',
      actionEnded: Boolean(scopedRun?.actionEnded),
      inflightCount: scopedRun && isRunInflight(scopedRun) ? scopedRun.inflightCount : 0,
      lastActivityAt,
      lastDirectActivityAt,
      activeRuns,
      helperReady: Boolean(helperBin && proc && !proc.killed),
      error: compileError || null,
    };
  }

  function destroy() {
    destroyed = true;
    for (const run of runs.values()) {
      clearRunTimer(run);
    }
    runs.clear();
    displayedRunKey = '';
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
    setActiveConversation,
    hasActiveRuns,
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

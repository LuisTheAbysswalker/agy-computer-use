// Frontend controller for AGY Computer Use Aux Pane & Standalone HD Viewer (`src/sidecar/ui/app.js`).
(function () {
  const { createViewportController } = window.AgyCuViewport || {};

const BOOT = window.__AGY_CU_BOOT__ || {};
const IS_VIEWER = BOOT.mode === 'viewer';

function readAndScrubToken() {
  const url = new URL(window.location.href);
  const queryToken = url.searchParams.get('token') || url.searchParams.get('viewerToken') || '';
  if (url.searchParams.has('token') || url.searchParams.has('viewerToken')) {
    url.searchParams.delete('token');
    url.searchParams.delete('viewerToken');
    try {
      window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    } catch {
      // Ignore restricted history API inside sandboxed iframes.
    }
  }
  return queryToken || BOOT.token || '';
}

const TOKEN = readAndScrubToken();

const DEFAULT_COMPACT_DIM = 680;
const DEFAULT_EXPANDED_DIM = 1600;
const DEFAULT_STREAM_QUALITY = 82;
const STATE_POLL_MS = 2200;

const state = {
  windows: [],
  displays: [],
  sessions: [],
  ownedDisplayIds: [],
  permissions: null,
  status: 'loading',
  selected:
    BOOT.initialPid && BOOT.initialWindowId
      ? { pid: BOOT.initialPid, windowId: BOOT.initialWindowId }
      : null,
  autoFollow: !(BOOT.initialPid && BOOT.initialWindowId),
  paused: false,
  expanded: IS_VIEWER,
  fps: IS_VIEWER ? 4 : 3,
  streamFormat: 'jpeg',
  jpegQuality: DEFAULT_STREAM_QUALITY,
  compactDim: DEFAULT_COMPACT_DIM,
  expandedDim: DEFAULT_EXPANDED_DIM,
  vdispWidth: 1280,
  vdispHeight: 800,
  vdispName: 'Agent Desktop',
  lastEtag: '',
  lastLatencyMs: 0,
  lastSavedKb: 0,
  dedup304Count: 0,
  lastOptionsSignature: '',
  pendingOptionsRefresh: false,
  snapshotBusy: false,
  lastErrorPollAt: 0,
  pipVisible: false,
  pipSupported: BOOT.platform === 'darwin',
  revokeArmed: false,
  revokeTimer: null,
};

const el = {
  statusSub: document.getElementById('status-sub'),
  livePill: document.getElementById('live-pill'),
  livePillText: document.getElementById('live-pill-text'),
  statePanel: document.getElementById('state-panel'),
  previewCard: document.getElementById('preview-card'),
  stageWrap: document.getElementById('stage-wrap'),
  previewCanvas: document.getElementById('preview-canvas'),
  stageEmpty: document.getElementById('stage-empty'),
  stageEmptyText: document.getElementById('stage-empty-text'),
  captionApp: document.getElementById('caption-app'),
  captionVdisp: document.getElementById('caption-vdisp'),
  captionMeta: document.getElementById('caption-meta'),
  windowSelect: document.getElementById('window-select'),
  fpsSelect: document.getElementById('fps-select'),
  btnOpenSettings: document.getElementById('btn-open-settings'),
  btnPipToggle: document.getElementById('btn-pip-toggle'),
  pipToggleLabel: document.getElementById('pip-toggle-label'),
  btnPipStage: document.getElementById('btn-pip-stage'),
  btnRefresh: document.getElementById('btn-refresh'),
  btnAutoFollow: document.getElementById('btn-autofollow'),
  btnVdisp: document.getElementById('btn-vdisp'),
  vdispBtnLabel: document.getElementById('vdisp-btn-label'),
  btnMoveVdisp: document.getElementById('btn-move-vdisp'),
  btnPause: document.getElementById('btn-pause'),
  pauseIcon: document.getElementById('pause-icon'),
  btnSnapshot: document.getElementById('btn-snapshot'),
  btnPopout: document.getElementById('btn-popout'),
  btnPopoutRow: document.getElementById('btn-popout-row'),
  btnRevoke: document.getElementById('btn-revoke'),
  teleSessions: document.getElementById('tele-sessions'),
  teleVdisp: document.getElementById('tele-vdisp'),
  telePerf: document.getElementById('tele-perf'),
  viewerTitle: document.getElementById('viewer-title'),
  // Lightbox / Zoom stage
  lightbox: document.getElementById('lightbox'),
  lbViewport: document.getElementById('lb-viewport'),
  lbCanvas: document.getElementById('lb-canvas'),
  lbTitle: document.getElementById('lb-title'),
  lbDims: document.getElementById('lb-dims'),
  lbLiveDot: document.getElementById('lb-live-dot'),
  lbPerf: document.getElementById('lb-perf'),
  lbZoomIn: document.getElementById('lb-zoom-in'),
  lbZoomOut: document.getElementById('lb-zoom-out'),
  lbZoomReset: document.getElementById('lb-zoom-reset'),
  lbZoomLabel: document.getElementById('lb-zoom-label'),
  lbPopout: document.getElementById('lb-popout'),
  lbClose: document.getElementById('lb-close'),
  toast: document.getElementById('toast'),
};

const viewport = createViewportController({
  previewCanvas: el.previewCanvas,
  lbCanvas: el.lbCanvas,
  lbViewport: el.lbViewport,
  lbZoomLabel: el.lbZoomLabel,
  isViewer: IS_VIEWER,
  isExpanded: () => state.expanded,
});

let frameAbort = null;
let frameTimer = null;
let pollInterval = null;
let toastTimer = null;
let captureSeq = 0;

function showToast(msg) {
  if (!el.toast) return;
  el.toast.textContent = msg;
  el.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.add('hidden'), 2400);
}

async function apiFetch(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (TOKEN) headers.set('X-Sidecar-Token', TOKEN);
  if (options.body && typeof options.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(url, { ...options, headers });
}

function setPill(mode, text) {
  if (!el.livePill || !el.livePillText) return;
  el.livePill.className = `pill pill-${mode}`;
  el.livePillText.textContent = text;
  if (el.lbLiveDot) {
    el.lbLiveDot.className = mode === 'live' ? 'dot dot-live' : 'dot';
  }
}

function getSelectedWindow() {
  if (!state.selected) return null;
  return (
    state.windows.find(
      (w) => w.pid === state.selected.pid && w.windowId === state.selected.windowId,
    ) || null
  );
}

function renderOnboardingPanel(kind, message) {
  let title = '需要配置 cua-driver';
  let desc = message || '';
  let cmd = '';

  if (kind === 'binary_missing') {
    title = '未检测到开源 cua-driver 运行时';
    desc = '本插件基于开源 cua-driver (trycua/cua) 封装，请先在终端安装：';
    cmd = '/bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)" -- --no-connect';
  } else if (kind === 'permissions_needed') {
    title = '需要开启 macOS 系统权限';
    desc = '请在系统设置中为 Cua Driver 开启「辅助功能」和「屏幕录制」：';
    cmd = '~/.local/bin/cua-driver permissions grant';
  } else {
    title = '连接 cua-driver 异常';
    desc = message || '请检查 cua-driver 服务状态后点击刷新。';
    cmd = '~/.local/bin/cua-driver doctor';
  }

  // Standalone viewer has no #state-panel; surface error clearly in its stage empty overlay & footer.
  if (!el.statePanel) {
    if (el.stageEmptyText) el.stageEmptyText.textContent = `${title}：${desc}`;
    if (el.stageEmpty && (!viewport.hasFrame || kind === 'binary_missing' || kind === 'permissions_needed')) {
      el.stageEmpty.classList.remove('hidden');
    }
    if (el.captionMeta) el.captionMeta.textContent = title;
    return;
  }

  el.statePanel.classList.remove('hidden');
  el.statePanel.classList.toggle('state-error', kind === 'error' || kind === 'binary_missing');

  el.statePanel.innerHTML = '';
  const h = document.createElement('div');
  h.className = 'state-title';
  h.textContent = title;
  const p = document.createElement('p');
  p.className = 'state-desc';
  p.textContent = desc;
  el.statePanel.append(h, p);

  if (cmd) {
    const box = document.createElement('div');
    box.className = 'cmd-box';
    const code = document.createElement('code');
    code.textContent = cmd;
    const copyBtn = document.createElement('button');
    copyBtn.className = 'action-btn';
    copyBtn.textContent = '复制';
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(cmd);
        showToast('已复制命令到剪贴板');
      } catch {
        showToast('请手动选中命令复制');
      }
    });
    box.append(code, copyBtn);
    el.statePanel.append(box);
  }
}

function hideOnboardingPanel() {
  if (el.statePanel) el.statePanel.classList.add('hidden');
}

function computeWindowOptionsSignature(windows) {
  return windows
    .map((w) => `${w.pid}:${w.windowId}:${w.inVirtualDisplay ? 1 : 0}:${w.appName}:${w.title}`)
    .join('|');
}

function renderWindowOptions() {
  if (!el.windowSelect) return;
  const selectedKey = state.selected ? `${state.selected.pid}:${state.selected.windowId}` : '';
  const currentKey = state.autoFollow ? '__auto__' : selectedKey;
  const signature = `${state.autoFollow ? 'A' : 'M'}|${selectedKey}|${computeWindowOptionsSignature(state.windows)}`;

  // Never rebuild <select> children if unchanged or while the user has the dropdown actively focused.
  if (signature === state.lastOptionsSignature) {
    state.pendingOptionsRefresh = false;
    if (currentKey && el.windowSelect.value !== currentKey) {
      el.windowSelect.value = currentKey;
    }
    return;
  }
  if (document.activeElement === el.windowSelect) {
    state.pendingOptionsRefresh = true;
    return;
  }

  state.pendingOptionsRefresh = false;
  state.lastOptionsSignature = signature;
  el.windowSelect.innerHTML = '';

  if (!IS_VIEWER) {
    const autoOpt = document.createElement('option');
    autoOpt.value = '__auto__';
    const win = getSelectedWindow();
    autoOpt.textContent = win ? `✦ 自动跟随 · ${win.appName}` : '✦ 自动跟随活跃窗口';
    el.windowSelect.append(autoOpt);
  }

  if (state.windows.length === 0) {
    if (IS_VIEWER) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '暂无可监控窗口';
      el.windowSelect.append(opt);
    }
    return;
  }

  const vdispWins = state.windows.filter((w) => w.inVirtualDisplay);
  const normalWins = state.windows.filter((w) => !w.inVirtualDisplay);

  const appendGroup = (label, list) => {
    if (list.length === 0) return;
    const grp = document.createElement('optgroup');
    grp.label = label;
    for (const w of list) {
      const opt = document.createElement('option');
      opt.value = `${w.pid}:${w.windowId}`;
      const shortTitle = w.title && w.title !== w.appName ? ` — ${w.title}` : '';
      opt.textContent = `${w.inVirtualDisplay ? '[虚拟屏] ' : ''}${w.appName}${shortTitle}`.slice(0, 60);
      grp.append(opt);
    }
    el.windowSelect.append(grp);
  };

  appendGroup('虚拟屏幕窗口 (Agent Desktop)', vdispWins);
  appendGroup('桌面 / 后台窗口', normalWins);
  if (currentKey) {
    el.windowSelect.value = currentKey;
  }
}

function syncControlsUI() {
  const win = getSelectedWindow();
  const hasDisplay = state.displays.length > 0;

  if (el.captionApp) {
    el.captionApp.textContent = win
      ? `${win.appName}${win.title && win.title !== win.appName ? ` · ${win.title}` : ''}`
      : '未选择监控窗口';
  }
  if (el.viewerTitle && win) {
    el.viewerTitle.textContent = `${win.appName}${win.title && win.title !== win.appName ? ` — ${win.title}` : ''}`;
  }
  if (el.lbTitle) {
    el.lbTitle.textContent = win ? `${win.appName} — ${win.title}` : 'HD 实时预览';
  }

  if (el.captionVdisp) {
    if (win && win.inVirtualDisplay) {
      el.captionVdisp.textContent = `虚拟屏 #${win.displayId}`;
      el.captionVdisp.classList.remove('hidden');
    } else {
      el.captionVdisp.classList.add('hidden');
    }
  }

  if (el.btnAutoFollow) {
    el.btnAutoFollow.classList.toggle('active', state.autoFollow);
  }

  if (el.btnPipToggle) {
    el.btnPipToggle.classList.toggle('active', state.pipVisible);
    if (el.pipToggleLabel) {
      el.pipToggleLabel.textContent = state.pipVisible ? '悬浮中' : '悬浮 PiP';
    }
  }

  if (el.btnVdisp && el.vdispBtnLabel) {
    const isMac = BOOT.platform === 'darwin';
    el.btnVdisp.classList.toggle('hidden', !isMac);
    const ownedDisplay = state.displays.find((d) => state.ownedDisplayIds.includes(d.displayId));
    if (ownedDisplay) {
      el.btnVdisp.classList.add('active');
      el.btnVdisp.disabled = false;
      el.vdispBtnLabel.textContent = `收屏 #${ownedDisplay.displayId}`;
    } else if (hasDisplay) {
      el.btnVdisp.classList.add('active');
      el.btnVdisp.disabled = true;
      el.vdispBtnLabel.textContent = `虚拟屏 #${state.displays[0].displayId}`;
    } else {
      el.btnVdisp.classList.remove('active');
      el.btnVdisp.disabled = false;
      el.vdispBtnLabel.textContent = '＋ 虚拟屏';
    }
  }

  if (el.btnMoveVdisp) {
    const showMove = BOOT.platform === 'darwin' && hasDisplay && win && !win.inVirtualDisplay && !win.isHostApp;
    el.btnMoveVdisp.classList.toggle('hidden', !showMove);
  }

  if (el.pauseIcon) {
    el.pauseIcon.textContent = state.paused ? '▶' : '⏸';
  }

  if (el.teleSessions) {
    el.teleSessions.textContent = `会话: ${state.sessions.length}`;
  }
  if (el.teleVdisp) {
    el.teleVdisp.textContent = hasDisplay
      ? `虚拟屏: ${state.displays[0].width}×${state.displays[0].height}`
      : '虚拟屏: 0';
  }
  if (el.statusSub) {
    const ver = BOOT.version ? `v${BOOT.version}` : '';
    el.statusSub.textContent = hasDisplay
      ? `虚拟屏就绪 · 只读零打扰 ${ver}`
      : `后台只读围观 · 不抢焦点 ${ver}`;
  }
}

function openLightbox() {
  if (IS_VIEWER || !el.lightbox) return;
  if (!state.selected && !viewport.hasFrame) return;
  state.expanded = true;
  state.lastEtag = ''; // Force fresh HD frame immediately
  el.lightbox.classList.remove('hidden');
  viewport.resetZoom();
  scheduleNextFrame(10);
}

function closeLightbox() {
  if (IS_VIEWER || !el.lightbox) return;
  state.expanded = false;
  state.lastEtag = '';
  el.lightbox.classList.add('hidden');
  viewport.scheduleRender();
  scheduleNextFrame(10);
}

async function pollState({ force = false } = {}) {
  try {
    const res = await apiFetch(`/api/state${force ? '?force=1' : ''}`);
    const data = await res.json();
    if (!res.ok || !data.ok) {
      renderOnboardingPanel(data.code === 'BINARY_MISSING' ? 'binary_missing' : 'error', data.error);
      setPill('error', 'ERROR');
      return;
    }

    state.status = data.status;
    state.windows = data.windows || [];
    state.displays = data.displays || [];
    state.sessions = data.sessions || [];
    state.ownedDisplayIds = data.ownedDisplayIds || [];
    state.permissions = data.permissions;
    if (data.pip) {
      state.pipVisible = Boolean(data.pip.visible);
      state.pipSupported = Boolean(data.pip.supported);
    }

    if (data.status === 'binary_missing' || data.status === 'permissions_needed') {
      renderOnboardingPanel(data.status);
      setPill('error', data.status === 'binary_missing' ? 'NO DRIVER' : 'NO PERM');
    } else {
      hideOnboardingPanel();
    }

    // Reconcile target selection
    const stillAlive =
      state.selected &&
      state.windows.some((w) => w.pid === state.selected.pid && w.windowId === state.selected.windowId);

    if (state.autoFollow && data.recommendedTarget) {
      const changed =
        !state.selected ||
        state.selected.pid !== data.recommendedTarget.pid ||
        state.selected.windowId !== data.recommendedTarget.windowId;
      if (changed) {
        state.selected = { ...data.recommendedTarget };
        state.lastEtag = '';
      }
    } else if (!stillAlive) {
      state.selected = data.recommendedTarget ? { ...data.recommendedTarget } : null;
      state.lastEtag = '';
    }

    renderWindowOptions();
    syncControlsUI();

    if (!state.selected) {
      viewport.clearBitmap();
      if (el.stageEmpty) el.stageEmpty.classList.remove('hidden');
      if (el.stageEmptyText) el.stageEmptyText.textContent = '暂无可监控窗口，请打开目标 App 后刷新';
      setPill('idle', 'IDLE');
    }

    if (data.captureStats && el.telePerf) {
      state.lastSavedKb = Math.round((data.captureStats.bytesSaved || 0) / 1024);
      const lat =
        data.captureStats.totalCaptures > 0
          ? `${data.captureStats.lastLatencyMs}ms`
          : state.lastLatencyMs > 0
            ? `${state.lastLatencyMs}ms`
            : '--';
      el.telePerf.textContent = `延迟: ${lat} · 省流 ${state.lastSavedKb}KB`;
    }
  } catch (err) {
    renderOnboardingPanel('error', err.message);
    setPill('error', 'OFFLINE');
  }
}

function scheduleNextFrame(delayOverride = null) {
  clearTimeout(frameTimer);
  const intervalMs = delayOverride !== null ? delayOverride : Math.max(80, Math.round(1000 / state.fps));
  frameTimer = setTimeout(fetchFrameTick, intervalMs);
}

async function fetchFrameTick() {
  if (state.paused || document.hidden) {
    setPill('paused', document.hidden ? 'HIDDEN' : 'PAUSED');
    scheduleNextFrame(600);
    return;
  }
  if (!state.selected || state.status === 'binary_missing' || state.status === 'permissions_needed') {
    scheduleNextFrame(800);
    return;
  }

  if (frameAbort) frameAbort.abort();
  const controller = new AbortController();
  frameAbort = controller;
  const seq = ++captureSeq;

  const { pid, windowId } = state.selected;
  const dim = state.expanded ? state.expandedDim : state.compactDim;
  const headers = {};
  if (state.lastEtag) headers['If-None-Match'] = state.lastEtag;

  try {
    const res = await apiFetch(
      `/api/frame?pid=${pid}&window_id=${windowId}&dim=${dim}&format=${state.streamFormat}&quality=${state.jpegQuality}`,
      { headers, signal: controller.signal },
    );

    if (seq !== captureSeq) return;

    if (res.status === 404) {
      state.lastEtag = '';
      await pollState({ force: true });
      if (seq === captureSeq) scheduleNextFrame(350);
      return;
    }

    const latencyMs = Number(res.headers.get('X-Frame-Latency-Ms') || 0);
    const frameW = Number(res.headers.get('X-Frame-Width') || 0);
    const frameH = Number(res.headers.get('X-Frame-Height') || 0);
    state.lastLatencyMs = latencyMs;

    if (res.status === 304) {
      state.dedup304Count += 1;
      setPill('live', `LIVE · ${latencyMs}ms`);
      updateFrameMeta(frameW, frameH, latencyMs, true);
      scheduleNextFrame();
      return;
    }

    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      const errText = errJson.error || `截帧失败 (${res.status})`;
      setPill('error', 'ERR');
      if (el.stageEmptyText) el.stageEmptyText.textContent = errText;
      if (!viewport.hasFrame && el.stageEmpty) el.stageEmpty.classList.remove('hidden');
      if ((res.status === 401 || res.status === 503) && Date.now() - state.lastErrorPollAt > 3000) {
        state.lastErrorPollAt = Date.now();
        pollState({ force: true });
      }
      scheduleNextFrame(1000);
      return;
    }

    const etag = res.headers.get('ETag') || '';
    const blob = await res.blob();
    const bitmap = await createImageBitmap(blob);

    // Discard stale bitmap cleanly if another request superseded this one while decoding.
    if (seq !== captureSeq) {
      bitmap.close?.();
      return;
    }

    state.lastEtag = etag;
    viewport.setBitmap(bitmap);
    if (el.stageEmpty) el.stageEmpty.classList.add('hidden');
    setPill('live', `LIVE · ${latencyMs}ms`);
    updateFrameMeta(bitmap.width, bitmap.height, latencyMs, false);
  } catch (err) {
    if (err.name === 'AbortError' || seq !== captureSeq) {
      return;
    }
    setPill('error', 'RETRY');
  }

  if (seq === captureSeq) {
    scheduleNextFrame();
  }
}

function updateFrameMeta(w, h, latencyMs, was304) {
  const dims = w && h ? `${w}×${h}` : '';
  const suffix = was304 ? ' · 304' : '';
  if (el.captionMeta) {
    el.captionMeta.textContent = `${dims}${dims ? ' · ' : ''}${latencyMs}ms${suffix}`;
  }
  if (el.lbDims) {
    el.lbDims.textContent = dims;
  }
  if (el.lbPerf) {
    el.lbPerf.textContent = `${state.fps} fps · ${latencyMs}ms${was304 ? ' (无变化省流)' : ''}`;
  }
  if (el.telePerf) {
    el.telePerf.textContent = `延迟: ${latencyMs}ms · 省流 ${state.lastSavedKb}KB`;
  }
}

async function toggleFloatingPip() {
  try {
    const payload = state.selected ? { pid: state.selected.pid, windowId: state.selected.windowId } : {};
    const res = await apiFetch('/api/pip/toggle', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      showToast(data.error || '切换悬浮 PiP 失败');
      return;
    }
    state.pipVisible = Boolean(data.pip?.visible ?? data.visible);
    syncControlsUI();
    showToast(state.pipVisible ? '已弹出置顶悬浮 PiP 小窗（不抢焦点）' : '已收起悬浮 PiP 小窗');
  } catch (err) {
    showToast(`悬浮 PiP 失败: ${err.message}`);
  }
}

async function triggerPopout() {
  try {
    const payload = state.selected ? { pid: state.selected.pid, windowId: state.selected.windowId } : {};
    const res = await apiFetch('/api/popout', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      showToast(data.error || '弹出独立大窗失败');
      return;
    }
    showToast('已弹出独立高清监控大窗');
  } catch (err) {
    showToast(`弹出失败: ${err.message}`);
  }
}

function triggerBlobDownload(blob, filename) {
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 5_000);
}

async function downloadSnapshot() {
  if (state.snapshotBusy) return;
  if (!state.selected && !viewport.hasFrame) {
    showToast('暂无可保存画面');
    return;
  }
  state.snapshotBusy = true;
  if (el.btnSnapshot) el.btnSnapshot.disabled = true;
  try {
    const win = getSelectedWindow();
    const safeName = (win?.appName || 'agy-computer-use').replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]+/g, '-');
    const filename = `${safeName}-${Date.now()}.png`;

    // When paused on a frozen frame, export that exact frame rather than fetching a different live moment.
    if (state.paused && viewport.hasFrame) {
      const frozenBlob = await viewport.exportPngBlob();
      if (frozenBlob) {
        triggerBlobDownload(frozenBlob, filename);
        showToast('已下载当前暂停帧 PNG');
        return;
      }
    }

    // When streaming live, capture a fresh lossless HD PNG on demand; fall back to local bitmap if unavailable.
    if (state.selected) {
      try {
        const { pid, windowId } = state.selected;
        const res = await apiFetch(
          `/api/frame?pid=${pid}&window_id=${windowId}&dim=${state.expandedDim}&format=png&nocache=1`,
        );
        if (res.ok) {
          const blob = await res.blob();
          triggerBlobDownload(blob, filename);
          showToast('已下载无损高清 PNG 抓拍');
          return;
        }
      } catch {
        // Fall back to local canvas PNG below.
      }
    }

    const fallbackBlob = await viewport.exportPngBlob();
    if (!fallbackBlob) {
      showToast('暂无可保存画面');
      return;
    }
    triggerBlobDownload(fallbackBlob, filename);
    showToast('已下载当前画面 PNG');
  } finally {
    state.snapshotBusy = false;
    if (el.btnSnapshot) el.btnSnapshot.disabled = false;
  }
}

function wireEvents() {
  if (el.stageWrap) {
    el.stageWrap.addEventListener('click', (ev) => {
      if (ev.target.closest('button')) return;
      openLightbox();
    });
    el.stageWrap.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        openLightbox();
      }
    });
  }

  el.btnOpenSettings?.addEventListener('click', async () => {
    try {
      const res = await apiFetch('/api/host/open-settings', { method: 'POST', body: '{}' });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || '打开设置失败');
      if (!data.openedInHost) showToast('已在独立窗口打开设置页');
    } catch (err) {
      showToast(`打开设置失败: ${err.message}`);
    }
  });

  el.btnPipToggle?.addEventListener('click', toggleFloatingPip);
  el.btnPipStage?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    toggleFloatingPip();
  });

  el.livePill?.addEventListener('click', () => {
    if (IS_VIEWER) return;
    void loadUserSettings();
    pollState({ force: true });
    showToast('已刷新窗口与状态');
  });

  el.btnRefresh?.addEventListener('click', () => {
    void loadUserSettings();
    pollState({ force: true });
    showToast('已刷新窗口与状态');
  });

  el.windowSelect?.addEventListener('change', (ev) => {
    const val = ev.target.value;
    if (!val) return;
    if (val === '__auto__') {
      state.autoFollow = true;
      state.lastEtag = '';
      syncControlsUI();
      pollState({ force: true });
      showToast('已切换为自动跟随活跃窗口');
      el.windowSelect.blur();
      return;
    }
    const [pid, wid] = val.split(':').map(Number);
    state.selected = { pid, windowId: wid };
    state.autoFollow = false;
    state.lastEtag = '';
    syncControlsUI();
    scheduleNextFrame(10);
    // Release focus after selection so future background polls are not permanently blocked.
    el.windowSelect.blur();
  });

  el.windowSelect?.addEventListener('blur', () => {
    if (state.pendingOptionsRefresh) {
      renderWindowOptions();
    }
  });

  el.btnAutoFollow?.addEventListener('click', () => {
    state.autoFollow = !state.autoFollow;
    syncControlsUI();
    if (state.autoFollow) pollState({ force: true });
    showToast(state.autoFollow ? '已开启自动跟随虚拟屏/活跃窗口' : '已切换为手动锁定当前窗口');
  });

  el.fpsSelect?.addEventListener('change', (ev) => {
    state.fps = Math.max(1, Math.min(12, Number(ev.target.value) || 3));
    showToast(`刷新率已切换为 ${state.fps} fps`);
  });

  el.btnPause?.addEventListener('click', () => {
    state.paused = !state.paused;
    syncControlsUI();
    if (!state.paused) scheduleNextFrame(10);
    else setPill('paused', 'PAUSED');
  });

  el.btnSnapshot?.addEventListener('click', downloadSnapshot);
  el.btnPopout?.addEventListener('click', triggerPopout);
  el.btnPopoutRow?.addEventListener('click', triggerPopout);
  el.lbPopout?.addEventListener('click', triggerPopout);

  el.btnVdisp?.addEventListener('click', async () => {
    const owned = state.displays.find((d) => state.ownedDisplayIds.includes(d.displayId));
    el.btnVdisp.disabled = true;
    try {
      if (owned) {
        const res = await apiFetch('/api/display/remove', {
          method: 'POST',
          body: JSON.stringify({ displayId: owned.displayId }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || '移除失败');
        showToast(`已回收虚拟屏 #${owned.displayId}`);
      } else {
        const res = await apiFetch('/api/display/create', {
          method: 'POST',
          body: JSON.stringify({
            width: state.vdispWidth,
            height: state.vdispHeight,
            name: state.vdispName,
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || '创建失败');
        showToast(`已创建虚拟屏 #${data.display.displayId} (${data.display.width}×${data.display.height})`);
      }
      await pollState({ force: true });
    } catch (err) {
      showToast(err.message);
    } finally {
      syncControlsUI();
    }
  });

  el.btnMoveVdisp?.addEventListener('click', async () => {
    if (!state.selected || !state.displays[0]) return;
    el.btnMoveVdisp.disabled = true;
    try {
      const res = await apiFetch('/api/window/move-to-display', {
        method: 'POST',
        body: JSON.stringify({
          pid: state.selected.pid,
          windowId: state.selected.windowId,
          displayId: state.displays[0].displayId,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || '移入失败');
      showToast('已将窗口移入虚拟屏幕');
      state.lastEtag = '';
      await pollState({ force: true });
      scheduleNextFrame(100);
    } catch (err) {
      showToast(err.message);
    } finally {
      el.btnMoveVdisp.disabled = false;
    }
  });

  // Two-step safe arm/confirm Emergency Stop (Revoke)
  el.btnRevoke?.addEventListener('click', async () => {
    if (!state.revokeArmed) {
      state.revokeArmed = true;
      el.btnRevoke.classList.add('armed');
      el.btnRevoke.textContent = '确认急停?';
      clearTimeout(state.revokeTimer);
      state.revokeTimer = setTimeout(() => {
        state.revokeArmed = false;
        el.btnRevoke.classList.remove('armed');
        el.btnRevoke.textContent = '急停';
      }, 4000);
      return;
    }

    clearTimeout(state.revokeTimer);
    state.revokeArmed = false;
    el.btnRevoke.classList.remove('armed');
    el.btnRevoke.textContent = '急停';
    try {
      const res = await apiFetch('/api/revoke', { method: 'POST', body: '{}' });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || '急停失败');
      showToast('已急停并撤销所有活跃 Cua 会话');
      await pollState({ force: true });
    } catch (err) {
      showToast(err.message);
    }
  });

  // Lightbox / Viewer Zoom & Pan Controls
  el.lbClose?.addEventListener('click', closeLightbox);
  viewport.wireInteractions({
    lbZoomIn: el.lbZoomIn,
    lbZoomOut: el.lbZoomOut,
    lbZoomReset: el.lbZoomReset,
  });

  window.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && state.expanded && !IS_VIEWER) {
      closeLightbox();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !state.paused) {
      pollState();
      scheduleNextFrame(20);
    }
  });

  window.addEventListener('beforeunload', () => {
    clearTimeout(frameTimer);
    clearInterval(pollInterval);
    clearTimeout(toastTimer);
    clearTimeout(state.revokeTimer);
    frameAbort?.abort();
    viewport.destroy();
  });
}

async function loadUserSettings({ initial = false } = {}) {
  try {
    const res = await apiFetch('/api/settings');
    if (!res.ok) return;
    const data = await res.json();
    const s = data?.settings;
    if (!s) return;
    state.streamFormat = s.streamFormat || 'jpeg';
    state.jpegQuality = Number(s.jpegQuality) || DEFAULT_STREAM_QUALITY;
    state.compactDim = Number(s.compactDimension) || DEFAULT_COMPACT_DIM;
    state.expandedDim = Number(s.expandedDimension) || DEFAULT_EXPANDED_DIM;
    state.vdispWidth = Number(s.virtualDisplayWidth) || 1280;
    state.vdispHeight = Number(s.virtualDisplayHeight) || 800;
    state.vdispName = s.virtualDisplayName || 'Agent Desktop';
    if (initial) {
      if (!IS_VIEWER && Number.isFinite(Number(s.defaultFps))) {
        state.fps = Math.max(1, Math.min(12, Number(s.defaultFps)));
        if (el.fpsSelect && [...el.fpsSelect.options].some((o) => o.value === String(state.fps))) {
          el.fpsSelect.value = String(state.fps);
        }
      }
      if (!(BOOT.initialPid && BOOT.initialWindowId)) {
        state.autoFollow = Boolean(s.autoFollow);
      }
      syncControlsUI();
    }
  } catch {
    // Non-fatal: keep defaults.
  }
}

// Boot
wireEvents();
loadUserSettings({ initial: true }).then(() => pollState({ force: true })).then(() => scheduleNextFrame(30));
pollInterval = setInterval(() => {
  if (!document.hidden) pollState();
}, STATE_POLL_MS);
})();

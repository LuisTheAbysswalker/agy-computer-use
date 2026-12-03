// Frontend controller for AGY Computer Use Aux Pane & Standalone HD Viewer (`src/sidecar/ui/app.js`).

const BOOT = window.__AGY_CU_BOOT__ || {};
const IS_VIEWER = BOOT.mode === 'viewer';
const TOKEN = new URLSearchParams(window.location.search).get('token') ||
  new URLSearchParams(window.location.search).get('viewerToken') ||
  BOOT.token ||
  '';

const COMPACT_DIM = 680;
const EXPANDED_DIM = 1600;
const STATE_POLL_MS = 2200;

const state = {
  windows: [],
  displays: [],
  sessions: [],
  ownedDisplayIds: [],
  permissions: null,
  status: 'loading',
  selected: BOOT.initialPid && BOOT.initialWindowId
    ? { pid: BOOT.initialPid, windowId: BOOT.initialWindowId }
    : null,
  autoFollow: !(BOOT.initialPid && BOOT.initialWindowId),
  paused: false,
  expanded: IS_VIEWER,
  fps: IS_VIEWER ? 4 : 3,
  lastEtag: '',
  lastFrameBlobUrl: '',
  lastBitmap: null,
  lastFrameDims: { width: 0, height: 0 },
  lastLatencyMs: 0,
  dedup304Count: 0,
  revokeArmed: false,
  revokeTimer: null,
  zoom: 1,
  panX: 0,
  panY: 0,
  dragging: false,
  dragStart: { x: 0, y: 0, panX: 0, panY: 0 },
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

let frameAbort = null;
let frameTimer = null;
let toastTimer = null;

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
  if (!el.statePanel) return;
  el.statePanel.classList.remove('hidden');
  el.statePanel.classList.toggle('state-error', kind === 'error' || kind === 'binary_missing');

  let title = '需要配置 Cua Driver';
  let desc = message || '';
  let cmd = '';

  if (kind === 'binary_missing') {
    title = '未检测到 cua-driver 驱动';
    desc = '本插件依赖开源 cua-driver 提供零干扰后台截帧，请先在终端安装：';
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

function renderWindowOptions() {
  if (!el.windowSelect) return;
  const currentKey = state.selected ? `${state.selected.pid}:${state.selected.windowId}` : '';
  el.windowSelect.innerHTML = '';

  if (state.windows.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '暂无可监控窗口';
    el.windowSelect.append(opt);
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

  if (el.btnVdisp && el.vdispBtnLabel) {
    const isMac = BOOT.platform === 'darwin';
    el.btnVdisp.classList.toggle('hidden', !isMac);
    const ownedDisplay = state.displays.find((d) => state.ownedDisplayIds.includes(d.displayId));
    if (ownedDisplay) {
      el.btnVdisp.classList.add('active');
      el.btnVdisp.disabled = false;
      el.vdispBtnLabel.textContent = `收虚拟屏 (#${ownedDisplay.displayId})`;
    } else if (hasDisplay) {
      el.btnVdisp.classList.add('active');
      el.btnVdisp.disabled = true;
      el.vdispBtnLabel.textContent = `Agent 虚拟屏 (#${state.displays[0].displayId})`;
    } else {
      el.btnVdisp.classList.remove('active');
      el.btnVdisp.disabled = false;
      el.vdispBtnLabel.textContent = '＋ 建虚拟屏';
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
    if (hasDisplay) {
      el.statusSub.textContent = `虚拟屏就绪 · 只读零打扰 ${ver}`;
    } else {
      el.statusSub.textContent = `后台只读围观 · 不抢焦点 ${ver}`;
    }
  }
}

function drawBitmapToCanvas(canvas, bitmap, { applyTransform = false } = {}) {
  if (!canvas || !bitmap) return;
  const rect = canvas.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const targetW = Math.round(rect.width * dpr);
  const targetH = Math.round(rect.height * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, targetW, targetH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  const baseScale = Math.min(targetW / bitmap.width, targetH / bitmap.height);
  const scale = applyTransform ? baseScale * state.zoom : baseScale;
  const drawW = bitmap.width * scale;
  const drawH = bitmap.height * scale;
  const offsetX = (targetW - drawW) / 2 + (applyTransform ? state.panX * dpr : 0);
  const offsetY = (targetH - drawH) / 2 + (applyTransform ? state.panY * dpr : 0);

  ctx.drawImage(bitmap, offsetX, offsetY, drawW, drawH);
  ctx.restore();
}

function redrawCurrentFrame() {
  if (!state.lastBitmap) return;
  if (el.previewCanvas && !IS_VIEWER && !state.expanded) {
    drawBitmapToCanvas(el.previewCanvas, state.lastBitmap, { applyTransform: false });
  }
  if (el.lbCanvas && state.expanded) {
    drawBitmapToCanvas(el.lbCanvas, state.lastBitmap, { applyTransform: true });
  }
}

function updateZoomLabel() {
  if (!el.lbZoomLabel) return;
  el.lbZoomLabel.textContent = Math.abs(state.zoom - 1) < 0.02 ? 'Fit' : `${Math.round(state.zoom * 100)}%`;
}

function resetZoom() {
  state.zoom = 1;
  state.panX = 0;
  state.panY = 0;
  updateZoomLabel();
  redrawCurrentFrame();
}

function setZoom(nextZoom, pivotClientX = null, pivotClientY = null) {
  const clamped = Math.max(0.5, Math.min(5, nextZoom));
  if (pivotClientX !== null && pivotClientY !== null && el.lbViewport) {
    const rect = el.lbViewport.getBoundingClientRect();
    const cx = pivotClientX - rect.left - rect.width / 2;
    const cy = pivotClientY - rect.top - rect.height / 2;
    const ratio = clamped / state.zoom;
    state.panX = cx - (cx - state.panX) * ratio;
    state.panY = cy - (cy - state.panY) * ratio;
  }
  state.zoom = clamped;
  if (Math.abs(state.zoom - 1) < 0.02) {
    state.zoom = 1;
    state.panX = 0;
    state.panY = 0;
  }
  updateZoomLabel();
  redrawCurrentFrame();
}

function openLightbox() {
  if (IS_VIEWER || !el.lightbox) return;
  state.expanded = true;
  state.lastEtag = ''; // Force fresh HD frame immediately
  el.lightbox.classList.remove('hidden');
  resetZoom();
  scheduleNextFrame(10);
}

function closeLightbox() {
  if (IS_VIEWER || !el.lightbox) return;
  state.expanded = false;
  state.lastEtag = '';
  el.lightbox.classList.add('hidden');
  redrawCurrentFrame();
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

    if (data.status === 'binary_missing' || data.status === 'permissions_needed') {
      renderOnboardingPanel(data.status);
      setPill('error', data.status === 'binary_missing' ? 'NO DRIVER' : 'NO PERM');
    } else {
      hideOnboardingPanel();
    }

    // Reconcile target selection
    const stillAlive = state.selected && state.windows.some(
      (w) => w.pid === state.selected.pid && w.windowId === state.selected.windowId,
    );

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

    if (!state.selected && el.stageEmpty) {
      el.stageEmpty.classList.remove('hidden');
      if (el.stageEmptyText) el.stageEmptyText.textContent = '暂无可监控窗口，请打开目标 App 后刷新';
      setPill('idle', 'IDLE');
    }

    if (data.captureStats && el.telePerf) {
      const savedKb = Math.round((data.captureStats.bytesSaved || 0) / 1024);
      el.telePerf.textContent = `延迟: ${data.captureStats.lastLatencyMs || '--'}ms · 省流 ${savedKb}KB`;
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
  frameAbort = new AbortController();

  const { pid, windowId } = state.selected;
  const dim = state.expanded ? EXPANDED_DIM : COMPACT_DIM;
  const headers = {};
  if (state.lastEtag) headers['If-None-Match'] = state.lastEtag;

  try {
    const res = await apiFetch(`/api/frame?pid=${pid}&window_id=${windowId}&dim=${dim}`, {
      headers,
      signal: frameAbort.signal,
    });

    if (res.status === 404) {
      state.lastEtag = '';
      await pollState({ force: true });
      scheduleNextFrame(350);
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
      setPill('error', 'ERR');
      if (el.stageEmptyText) el.stageEmptyText.textContent = errJson.error || `截帧失败 (${res.status})`;
      scheduleNextFrame(1000);
      return;
    }

    const etag = res.headers.get('ETag') || '';
    const blob = await res.blob();
    const bitmap = await createImageBitmap(blob);

    if (state.lastBitmap && typeof state.lastBitmap.close === 'function') {
      state.lastBitmap.close();
    }
    if (state.lastFrameBlobUrl) {
      URL.revokeObjectURL(state.lastFrameBlobUrl);
    }

    state.lastEtag = etag;
    state.lastBitmap = bitmap;
    state.lastFrameBlobUrl = URL.createObjectURL(blob);
    state.lastFrameDims = { width: bitmap.width, height: bitmap.height };

    if (el.stageEmpty) el.stageEmpty.classList.add('hidden');
    redrawCurrentFrame();
    setPill('live', `LIVE · ${latencyMs}ms`);
    updateFrameMeta(bitmap.width, bitmap.height, latencyMs, false);
  } catch (err) {
    if (err.name !== 'AbortError') {
      setPill('error', 'RETRY');
    }
  }

  scheduleNextFrame();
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

function downloadSnapshot() {
  if (!state.lastFrameBlobUrl) {
    showToast('暂无可保存画面');
    return;
  }
  const win = getSelectedWindow();
  const safeName = (win?.appName || 'agy-computer-use').replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]+/g, '-');
  const a = document.createElement('a');
  a.href = state.lastFrameBlobUrl;
  a.download = `${safeName}-${Date.now()}.png`;
  document.body.append(a);
  a.click();
  a.remove();
  showToast('已下载当前画面 PNG');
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

  el.btnRefresh?.addEventListener('click', () => {
    pollState({ force: true });
    showToast('已刷新窗口与状态');
  });

  el.windowSelect?.addEventListener('change', (ev) => {
    const val = ev.target.value;
    if (!val) return;
    const [pid, wid] = val.split(':').map(Number);
    state.selected = { pid, windowId: wid };
    state.autoFollow = false;
    state.lastEtag = '';
    syncControlsUI();
    scheduleNextFrame(10);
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
          body: JSON.stringify({ width: 1280, height: 800, name: 'Agent Desktop' }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || '创建失败');
        showToast(`已创建虚拟屏 #${data.display.displayId} (1280×800)`);
      }
      await pollState({ force: true });
    } catch (err) {
      showToast(err.message);
    } finally {
      el.btnVdisp.disabled = false;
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
  el.lbZoomIn?.addEventListener('click', () => setZoom(state.zoom * 1.25));
  el.lbZoomOut?.addEventListener('click', () => setZoom(state.zoom / 1.25));
  el.lbZoomReset?.addEventListener('click', resetZoom);

  if (el.lbViewport) {
    el.lbViewport.addEventListener(
      'wheel',
      (ev) => {
        ev.preventDefault();
        const factor = ev.deltaY < 0 ? 1.15 : 1 / 1.15;
        setZoom(state.zoom * factor, ev.clientX, ev.clientY);
      },
      { passive: false },
    );

    el.lbViewport.addEventListener('dblclick', resetZoom);

    el.lbViewport.addEventListener('pointerdown', (ev) => {
      if (state.zoom <= 1) return;
      state.dragging = true;
      el.lbViewport.classList.add('dragging');
      el.lbViewport.setPointerCapture(ev.pointerId);
      state.dragStart = { x: ev.clientX, y: ev.clientY, panX: state.panX, panY: state.panY };
    });

    el.lbViewport.addEventListener('pointermove', (ev) => {
      if (!state.dragging) return;
      state.panX = state.dragStart.panX + (ev.clientX - state.dragStart.x);
      state.panY = state.dragStart.panY + (ev.clientY - state.dragStart.y);
      redrawCurrentFrame();
    });

    const endDrag = () => {
      state.dragging = false;
      el.lbViewport.classList.remove('dragging');
    };
    el.lbViewport.addEventListener('pointerup', endDrag);
    el.lbViewport.addEventListener('pointercancel', endDrag);
  }

  window.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && state.expanded && !IS_VIEWER) {
      closeLightbox();
    }
  });

  window.addEventListener('resize', () => redrawCurrentFrame());

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !state.paused) {
      pollState();
      scheduleNextFrame(20);
    }
  });
}

// Boot
wireEvents();
pollState({ force: true }).then(() => scheduleNextFrame(30));
setInterval(() => {
  if (!document.hidden) pollState();
}, STATE_POLL_MS);

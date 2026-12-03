// Frontend controller for AGY Computer Use Aux Pane & Standalone HD Viewer (`src/sidecar/ui/app.js`).
(function () {
  const { createViewportController } = window.AgyCuViewport || {};
  const I18N = window.AgyCuI18n;
  const t = (key, vars) => (I18N ? I18N.t(key, vars) : key);

const BOOT = window.__AGY_CU_BOOT__ || {};
const IS_VIEWER = BOOT.mode === 'viewer';
const FRAME_CONVERSATION_ID = new URLSearchParams(window.location.search).get('conversationId') || '';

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
  previewOpen: IS_VIEWER,
  userCollapsedPreview: false,
  agentTarget: null,
  agentActive: false,
  paused: false,
  expanded: IS_VIEWER,
  fpsMode: 'auto',
  fps: 30,
  effectiveFps: 30,
  ewmaLatencyMs: 0,
  hudLastFlushAt: 0,
  hudRenderedFrames: 0,
  hudWindowStart: 0,
  hudModeKey: '',
  consecutive304: 0,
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
  lastListSignature: '',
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
  standbyCard: document.getElementById('standby-card'),
  standbyDot: document.getElementById('standby-dot'),
  standbyTitle: document.getElementById('standby-title'),
  standbyDesc: document.getElementById('standby-desc'),
  btnStandbyPip: document.getElementById('btn-standby-pip'),
  previewCard: document.getElementById('preview-card'),
  btnCollapsePreview: document.getElementById('btn-collapse-preview'),
  stageWrap: document.getElementById('stage-wrap'),
  previewCanvas: document.getElementById('preview-canvas'),
  stageEmpty: document.getElementById('stage-empty'),
  stageEmptyText: document.getElementById('stage-empty-text'),
  captionApp: document.getElementById('caption-app'),
  captionVdisp: document.getElementById('caption-vdisp'),
  captionMeta: document.getElementById('caption-meta'),
  windowSelect: document.getElementById('window-select'),
  windowList: document.getElementById('window-list'),
  windowCountBadge: document.getElementById('window-count-badge'),
  fpsSelect: document.getElementById('fps-select'),
  btnOpenSettings: document.getElementById('btn-open-settings'),
  btnPipToggle: document.getElementById('btn-pip-toggle'),
  pipToggleLabel: document.getElementById('pip-toggle-label'),
  btnPipStage: document.getElementById('btn-pip-stage'),
  btnRefresh: document.getElementById('btn-refresh'),
  btnAutoFollow: document.getElementById('btn-autofollow'),
  btnVdisp: document.getElementById('btn-vdisp'),
  vdispBtnLabel: document.getElementById('vdisp-btn-label'),
  btnVdispInline: document.getElementById('btn-vdisp-inline'),
  vdispInlineLabel: document.getElementById('vdisp-inline-label'),
  btnMoveVdisp: document.getElementById('btn-move-vdisp'),
  btnPause: document.getElementById('btn-pause'),
  pauseIcon: document.getElementById('pause-icon'),
  btnSnapshot: document.getElementById('btn-snapshot'),
  btnPopout: document.getElementById('btn-popout'),
  btnPopoutRow: document.getElementById('btn-popout-row'),
  btnRevoke: document.getElementById('btn-revoke'),
  btnRevokeInline: document.getElementById('btn-revoke-inline'),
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
  let title = t('aux.onboard.err_title');
  let desc = message || '';
  let cmd = '';
  const isWin = BOOT.platform === 'win32';

  if (kind === 'binary_missing') {
    title = t('aux.onboard.missing_title');
    desc = isWin ? t('aux.onboard.missing_desc_win') : t('aux.onboard.missing_desc');
    cmd = isWin
      ? 'irm https://cua.ai/driver/install.ps1 | iex'
      : '/bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)" -- --no-connect';
  } else if (kind === 'permissions_needed') {
    title = t('aux.onboard.perm_title');
    desc = t('aux.onboard.perm_desc');
    cmd = '~/.local/bin/cua-driver permissions grant';
  } else {
    title = t('aux.onboard.err_title');
    desc = message || t('aux.onboard.err_desc');
    cmd = isWin ? 'cua-driver doctor' : '~/.local/bin/cua-driver doctor';
  }

  // Standalone viewer has no #state-panel; surface error clearly in its stage empty overlay & footer.
  if (!el.statePanel) {
    if (el.stageEmptyText) el.stageEmptyText.textContent = `${title}: ${desc}`;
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
    copyBtn.textContent = t('common.copy');
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(cmd);
        showToast(t('aux.toast.cmd_copied'));
      } catch {
        showToast(t('aux.toast.cmd_manual'));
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
  const langKey = I18N?.lang || 'zh-CN';
  const signature = `${langKey}|${state.autoFollow ? 'A' : 'M'}|${selectedKey}|${computeWindowOptionsSignature(state.windows)}`;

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
    autoOpt.textContent = win
      ? t('aux.auto_follow_app', { app: win.appName })
      : t('aux.auto_follow_opt');
    el.windowSelect.append(autoOpt);
  }

  if (state.windows.length === 0) {
    if (IS_VIEWER) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = t('aux.no_windows_opt');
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
      const prefix = w.inVirtualDisplay ? `[${t('aux.vdisp_tag', { id: w.displayId })}] ` : '';
      opt.textContent = `${prefix}${w.appName}${shortTitle}`.slice(0, 60);
      grp.append(opt);
    }
    el.windowSelect.append(grp);
  };

  appendGroup(t('aux.group_vdisp'), vdispWins);
  appendGroup(t('aux.group_normal'), normalWins);
  if (currentKey) {
    el.windowSelect.value = currentKey;
  }
}

function renderWindowList() {
  if (!el.windowList) return;
  if (el.windowCountBadge) {
    el.windowCountBadge.textContent = String(state.windows.length);
  }
  const activeKey =
    state.agentActive && state.agentTarget ? `${state.agentTarget.pid}:${state.agentTarget.windowId || ''}` : '';
  const selectedKey =
    state.previewOpen && state.selected ? `${state.selected.pid}:${state.selected.windowId}` : '';
  const langKey = I18N?.lang || 'zh-CN';
  const sig = `${langKey}|${activeKey}|${selectedKey}|${computeWindowOptionsSignature(state.windows)}`;
  if (sig === state.lastListSignature) return;
  state.lastListSignature = sig;

  el.windowList.innerHTML = '';
  if (state.windows.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'window-list-empty';
    empty.textContent = t('aux.windows.empty');
    el.windowList.append(empty);
    return;
  }

  for (const w of state.windows) {
    const isAgent = Boolean(
      state.agentActive &&
        state.agentTarget &&
        w.pid === state.agentTarget.pid &&
        (!state.agentTarget.windowId || w.windowId === state.agentTarget.windowId),
    );
    const isSelected = Boolean(
      state.previewOpen &&
        state.selected &&
        w.pid === state.selected.pid &&
        w.windowId === state.selected.windowId,
    );

    const row = document.createElement('div');
    row.className = `window-row${isSelected ? ' selected' : ''}${isAgent ? ' agent-active' : ''}`;
    row.setAttribute('role', 'listitem');
    row.tabIndex = 0;

    const dot = document.createElement('span');
    dot.className = 'window-row-dot';

    const info = document.createElement('div');
    info.className = 'window-row-info';

    const top = document.createElement('div');
    top.className = 'window-row-top';
    const appEl = document.createElement('span');
    appEl.className = 'window-row-app';
    appEl.textContent = w.appName;
    top.append(appEl);

    if (isAgent) {
      const badge = document.createElement('span');
      badge.className = 'window-row-badge badge-agent';
      badge.textContent = t('aux.windows.agent_tag');
      top.append(badge);
    } else if (w.inVirtualDisplay) {
      const badge = document.createElement('span');
      badge.className = 'window-row-badge badge-vdisp';
      badge.textContent = t('aux.vdisp_tag', { id: w.displayId });
      top.append(badge);
    }

    info.append(top);
    if (w.title && w.title !== w.appName) {
      const sub = document.createElement('span');
      sub.className = 'window-row-sub';
      sub.textContent = w.title;
      info.append(sub);
    }

    const dims = document.createElement('span');
    dims.className = 'window-row-dims';
    dims.textContent = `${w.bounds.width}×${w.bounds.height}`;

    const pipBtn = document.createElement('button');
    pipBtn.type = 'button';
    pipBtn.className = 'window-row-pip';
    pipBtn.textContent = state.pipSupported ? 'PiP' : t('aux.popout_btn_short');
    pipBtn.title = state.pipSupported ? t('aux.windows.pip_title') : t('aux.windows.popout_title');
    pipBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (state.pipSupported) {
        void openWindowInPip(w);
      } else {
        void triggerPopout({ pid: w.pid, windowId: w.windowId });
      }
    });

    const selectForInlinePreview = () => {
      state.selected = { pid: w.pid, windowId: w.windowId };
      state.autoFollow = false;
      state.previewOpen = true;
      state.userCollapsedPreview = false;
      state.lastEtag = '';
      renderWindowList();
      syncControlsUI();
      scheduleNextFrame(10);
    };

    row.addEventListener('click', selectForInlinePreview);
    row.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        selectForInlinePreview();
      }
    });

    row.append(dot, info, dims, pipBtn);
    el.windowList.append(row);
  }
}

function syncControlsUI() {
  const win = getSelectedWindow();
  const hasDisplay = state.displays.length > 0;

  if (!IS_VIEWER) {
    if (el.standbyCard) el.standbyCard.classList.toggle('hidden', state.previewOpen);
    if (el.previewCard) el.previewCard.classList.toggle('hidden', !state.previewOpen);
    if (el.standbyDot) el.standbyDot.classList.toggle('active', state.pipVisible || state.agentActive);
    if (el.standbyTitle) {
      if (state.pipSupported) {
        el.standbyTitle.textContent =
          state.pipVisible || state.agentActive ? t('aux.standby.title_active') : t('aux.standby.title');
      } else {
        el.standbyTitle.textContent = state.agentActive
          ? t('aux.standby.title_split_active')
          : t('aux.standby.title_split');
      }
    }
    if (el.standbyDesc) {
      el.standbyDesc.textContent = state.pipSupported ? t('aux.standby.desc') : t('aux.standby.desc_split');
    }
    if (el.btnStandbyPip) {
      if (state.pipSupported) {
        el.btnStandbyPip.textContent = state.pipVisible ? t('aux.standby.hide_pip') : t('aux.standby.pop_pip');
      } else {
        el.btnStandbyPip.textContent = t('aux.popout_btn');
      }
    }
    if (!state.previewOpen && state.status === 'ready') {
      setPill(state.pipVisible || state.agentActive ? 'live' : 'idle', t('aux.pill_standby'));
    }
  }

  if (el.captionApp) {
    el.captionApp.textContent = win
      ? `${win.appName}${win.title && win.title !== win.appName ? ` · ${win.title}` : ''}`
      : t('aux.stage_no_window');
  }
  if (el.viewerTitle && win) {
    el.viewerTitle.textContent = `${win.appName}${win.title && win.title !== win.appName ? ` — ${win.title}` : ''}`;
  }
  if (el.lbTitle) {
    el.lbTitle.textContent = win ? `${win.appName} — ${win.title}` : t('aux.lb_title_default');
  }

  if (el.captionVdisp) {
    if (win && win.inVirtualDisplay) {
      el.captionVdisp.textContent = t('aux.vdisp_tag', { id: win.displayId });
      el.captionVdisp.classList.remove('hidden');
    } else {
      el.captionVdisp.classList.add('hidden');
    }
  }

  if (el.btnPipToggle) {
    el.btnPipToggle.classList.toggle('active', state.pipSupported && state.pipVisible);
    if (el.pipToggleLabel) {
      el.pipToggleLabel.textContent = state.pipSupported
        ? state.pipVisible
          ? t('aux.pip_btn_active')
          : t('aux.pip_btn')
        : t('aux.popout_btn');
    }
  }

  if (el.btnAutoFollow) {
    el.btnAutoFollow.classList.toggle('active', state.autoFollow);
    el.btnAutoFollow.textContent = t('aux.follow_agent');
  }

  const vdispPairs = [
    [el.btnVdisp, el.vdispBtnLabel],
    [el.btnVdispInline, el.vdispInlineLabel],
  ];
  const isMac = BOOT.platform === 'darwin';
  const ownedDisplay = state.displays.find((d) => state.ownedDisplayIds.includes(d.displayId));
  for (const [btn, label] of vdispPairs) {
    if (!btn || !label) continue;
    btn.classList.toggle('hidden', !isMac);
    if (ownedDisplay) {
      btn.classList.add('active');
      btn.disabled = false;
      label.textContent = t('aux.vdisp_remove', { id: ownedDisplay.displayId });
    } else if (hasDisplay) {
      btn.classList.add('active');
      btn.disabled = true;
      label.textContent = t('aux.vdisp_agent', { id: state.displays[0].displayId });
    } else {
      btn.classList.remove('active');
      btn.disabled = false;
      label.textContent = t('aux.vdisp_add');
    }
  }

  for (const rBtn of [el.btnRevoke, el.btnRevokeInline]) {
    if (rBtn && !state.revokeArmed) {
      rBtn.textContent = t('aux.stop');
    }
  }

  if (el.pauseIcon) {
    el.pauseIcon.textContent = state.paused ? '▶' : '⏸';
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
    const qs = new URLSearchParams();
    if (force) qs.set('force', '1');
    if (FRAME_CONVERSATION_ID) qs.set('conversationId', FRAME_CONVERSATION_ID);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const res = await apiFetch(`/api/state${suffix}`);
    const data = await res.json();
    if (!res.ok || !data.ok) {
      renderOnboardingPanel(data.code === 'BINARY_MISSING' ? 'binary_missing' : 'error', data.error);
      setPill('error', 'ERROR');
      return;
    }

    if (typeof data.hostLanguage === 'string') {
      I18N?.setHostLang(data.hostLanguage);
    }
    if (data.language && I18N && data.language !== I18N.pref) {
      I18N.setLang(data.language);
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
      state.agentTarget = data.pip.activeTarget || null;
      const recentlyActive =
        Boolean(data.pip.activeTarget?.pid) &&
        !data.pip.actionEnded &&
        (Boolean(data.pip.visible) || Date.now() - Number(data.pip.lastDirectActivityAt || 0) < 20_000);
      if (recentlyActive && !state.agentActive && !state.userCollapsedPreview && !IS_VIEWER) {
        state.previewOpen = true;
      }
      state.agentActive = recentlyActive;
    }

    if (data.status === 'binary_missing' || data.status === 'permissions_needed') {
      renderOnboardingPanel(data.status);
      setPill('error', data.status === 'binary_missing' ? 'NO DRIVER' : 'NO PERM');
    } else {
      hideOnboardingPanel();
    }

    // Prefer active agent target before generic recommendedTarget so side pane & viewer follow the agent accurately.
    let agentPreferred = null;
    if (state.agentActive && state.agentTarget?.pid) {
      const hit =
        (state.agentTarget.windowId &&
          state.windows.find(
            (w) => w.pid === state.agentTarget.pid && w.windowId === state.agentTarget.windowId,
          )) ||
        state.windows.find((w) => w.pid === state.agentTarget.pid);
      if (hit) {
        agentPreferred = { pid: hit.pid, windowId: hit.windowId };
      } else if (state.agentTarget.windowId) {
        agentPreferred = { pid: state.agentTarget.pid, windowId: state.agentTarget.windowId };
      }
    }
    const autoTarget = agentPreferred || data.recommendedTarget || null;

    // Reconcile target selection
    const stillAlive =
      state.selected &&
      state.windows.some((w) => w.pid === state.selected.pid && w.windowId === state.selected.windowId);

    if (state.autoFollow && autoTarget) {
      const changed =
        !state.selected ||
        state.selected.pid !== autoTarget.pid ||
        state.selected.windowId !== autoTarget.windowId;
      if (changed) {
        state.selected = { ...autoTarget };
        state.lastEtag = '';
        if (state.previewOpen) scheduleNextFrame(10);
      }
    } else if (!stillAlive) {
      state.selected = autoTarget ? { ...autoTarget } : null;
      state.lastEtag = '';
    }

    renderWindowOptions();
    renderWindowList();
    syncControlsUI();

    if (!state.selected) {
      viewport.clearBitmap();
      if (el.stageEmpty) el.stageEmpty.classList.remove('hidden');
      if (el.stageEmptyText) el.stageEmptyText.textContent = t('aux.stage_empty_none');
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
      el.telePerf.textContent = t('aux.tele_perf', { lat, kb: state.lastSavedKb });
    }
  } catch (err) {
    renderOnboardingPanel('error', err.message);
    setPill('error', 'OFFLINE');
  }
}

function computeAdaptiveDelay(elapsedMs, wasStatic) {
  if (state.fpsMode !== 'auto') {
    const idleFps = wasStatic && state.consecutive304 >= 3 ? Math.min(state.fps, 3) : state.fps;
    state.effectiveFps = idleFps;
    return Math.max(0, Math.round(1000 / idleFps) - elapsedMs);
  }
  if (wasStatic && state.consecutive304 >= 3) {
    state.effectiveFps = state.consecutive304 >= 8 ? 2 : 3;
    return Math.max(0, Math.round(1000 / state.effectiveFps) - elapsedMs);
  }
  const avg = state.ewmaLatencyMs || elapsedMs || 95;
  if (avg <= 260) {
    state.effectiveFps = Math.max(4, Math.min(30, Math.round(1000 / Math.max(33, avg))));
    return Math.max(0, Math.round(1000 / 30) - elapsedMs);
  }
  state.effectiveFps = Math.max(2, Math.floor(850 / avg));
  return Math.max(35, Math.round(1000 / state.effectiveFps) - elapsedMs);
}

function scheduleNextFrame(delayOverride = null) {
  clearTimeout(frameTimer);
  const intervalMs =
    delayOverride !== null ? Math.max(0, Math.round(delayOverride)) : Math.max(16, Math.round(1000 / state.effectiveFps));
  frameTimer = setTimeout(fetchFrameTick, intervalMs);
}

async function fetchFrameTick() {
  if (!IS_VIEWER && !state.previewOpen) {
    scheduleNextFrame(900);
    return;
  }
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
  const startedAt = performance.now();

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

    const elapsed = performance.now() - startedAt;
    state.ewmaLatencyMs = state.ewmaLatencyMs ? state.ewmaLatencyMs * 0.78 + elapsed * 0.22 : elapsed;

    if (res.status === 304) {
      state.dedup304Count += 1;
      state.consecutive304 += 1;
      const nextDelay = computeAdaptiveDelay(elapsed, true);
      updateFrameMeta(frameW, frameH, latencyMs, state.consecutive304 >= 3);
      scheduleNextFrame(nextDelay);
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

    state.consecutive304 = 0;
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
    state.hudRenderedFrames += 1;
    const nextDelay = computeAdaptiveDelay(performance.now() - startedAt, false);
    updateFrameMeta(bitmap.width, bitmap.height, latencyMs, false);
    scheduleNextFrame(nextDelay);
    return;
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

function updateFrameMeta(w, h, latencyMs, isIdle) {
  const now = performance.now();
  const modeKey = `${isIdle ? 'idle' : 'live'}:${state.fpsMode}`;
  const modeChanged = modeKey !== state.hudModeKey;
  if (!modeChanged && state.hudLastFlushAt > 0 && now - state.hudLastFlushAt < 1000) {
    return;
  }
  const windowMs = state.hudWindowStart > 0 ? Math.max(250, now - state.hudWindowStart) : 0;
  const measuredFps =
    !isIdle && windowMs > 0 && state.hudRenderedFrames > 0
      ? Math.max(1, Math.min(60, Math.round((state.hudRenderedFrames * 1000) / windowMs)))
      : state.effectiveFps;
  state.hudLastFlushAt = now;
  state.hudWindowStart = now;
  state.hudRenderedFrames = 0;
  state.hudModeKey = modeKey;

  const smoothMs = Math.max(1, Math.round(state.ewmaLatencyMs || latencyMs || 0));
  setPill('live', `LIVE · ${smoothMs}ms`);
  const dims = w && h ? `${w}×${h}` : '';
  const fpsTag = state.fpsMode === 'auto' ? `Auto · ${measuredFps} fps` : `${measuredFps} fps`;
  if (el.captionMeta) {
    el.captionMeta.textContent = isIdle ? `${fpsTag} · idle` : `${fpsTag} · ${smoothMs}ms`;
  }
  if (el.lbDims) {
    el.lbDims.textContent = dims;
  }
  if (el.lbPerf) {
    el.lbPerf.textContent = t('aux.lb_perf', {
      fps: measuredFps,
      ms: smoothMs,
      dedup: isIdle ? t('aux.lb_dedup') : '',
    });
  }
  if (el.telePerf) {
    el.telePerf.textContent = t('aux.tele_perf', { lat: `${smoothMs}ms`, kb: state.lastSavedKb });
  }
}

async function openWindowInPip(win) {
  try {
    const res = await apiFetch('/api/pip/show', {
      method: 'POST',
      body: JSON.stringify({
        pid: win.pid,
        windowId: win.windowId,
        appName: win.appName,
        manual: true,
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      showToast(data.error || 'PiP error');
      return;
    }
    state.pipVisible = Boolean(data.pip?.visible ?? data.shown);
    syncControlsUI();
    showToast(t('aux.toast.pip_on'));
  } catch (err) {
    showToast(err.message);
  }
}

async function toggleFloatingPip() {
  if (!state.pipSupported) {
    await triggerPopout();
    return;
  }
  try {
    const payload = state.previewOpen && state.selected
      ? { pid: state.selected.pid, windowId: state.selected.windowId }
      : {};
    const res = await apiFetch('/api/pip/toggle', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      showToast(data.error || 'PiP error');
      return;
    }
    state.pipVisible = Boolean(data.pip?.visible ?? data.visible);
    syncControlsUI();
    showToast(state.pipVisible ? t('aux.toast.pip_on') : t('aux.toast.pip_off'));
  } catch (err) {
    showToast(err.message);
  }
}

async function triggerPopout(overrideTarget = null) {
  try {
    const target = overrideTarget || state.selected;
    const payload = target ? { pid: target.pid, windowId: target.windowId } : {};
    const res = await apiFetch('/api/popout', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      showToast(data.error || 'Popout error');
      return;
    }
    showToast(t('aux.toast.popout_ok'));
  } catch (err) {
    showToast(err.message);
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
    showToast(t('aux.toast.snap_none'));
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
        showToast(t('aux.toast.snap_paused'));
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
          showToast(t('aux.toast.snap_hd'));
          return;
        }
      } catch {
        // Fall back to local canvas PNG below.
      }
    }

    const fallbackBlob = await viewport.exportPngBlob();
    if (!fallbackBlob) {
      showToast(t('aux.toast.snap_none'));
      return;
    }
    triggerBlobDownload(fallbackBlob, filename);
    showToast(t('aux.toast.snap_ok'));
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
      if (!res.ok || !data.ok) throw new Error(data.error || 'failed');
      if (!data.openedInHost) showToast(t('aux.toast.settings_popout'));
    } catch (err) {
      showToast(err.message);
    }
  });

  el.btnPipToggle?.addEventListener('click', toggleFloatingPip);
  el.btnStandbyPip?.addEventListener('click', toggleFloatingPip);
  el.btnPipStage?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    toggleFloatingPip();
  });

  el.btnCollapsePreview?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    state.previewOpen = false;
    state.userCollapsedPreview = true;
    frameAbort?.abort();
    renderWindowList();
    syncControlsUI();
  });

  el.btnAutoFollow?.addEventListener('click', () => {
    state.autoFollow = !state.autoFollow;
    state.lastEtag = '';
    syncControlsUI();
    if (state.autoFollow) {
      pollState({ force: true });
      showToast(t('aux.toast.autofollow_on'));
    }
  });

  el.livePill?.addEventListener('click', () => {
    if (IS_VIEWER) return;
    void loadUserSettings();
    pollState({ force: true });
    showToast(t('aux.toast.refreshed'));
  });

  el.btnRefresh?.addEventListener('click', () => {
    void loadUserSettings();
    pollState({ force: true });
    showToast(t('aux.toast.refreshed'));
  });

  el.windowSelect?.addEventListener('change', (ev) => {
    const val = ev.target.value;
    if (!val) return;
    if (val === '__auto__') {
      state.autoFollow = true;
      state.lastEtag = '';
      syncControlsUI();
      pollState({ force: true });
      showToast(t('aux.toast.autofollow_on'));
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

  el.fpsSelect?.addEventListener('change', (ev) => {
    const raw = ev.target.value;
    if (raw === 'auto') {
      state.fpsMode = 'auto';
      state.fps = 30;
      showToast(t('aux.toast.fps_auto'));
    } else {
      state.fpsMode = 'manual';
      state.fps = Math.max(1, Math.min(60, Number(raw) || 30));
      state.effectiveFps = state.fps;
      showToast(t('aux.toast.fps_changed', { fps: state.fps }));
    }
    scheduleNextFrame(10);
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

  const onToggleVdisp = async () => {
    const owned = state.displays.find((d) => state.ownedDisplayIds.includes(d.displayId));
    if (el.btnVdisp) el.btnVdisp.disabled = true;
    if (el.btnVdispInline) el.btnVdispInline.disabled = true;
    try {
      if (owned) {
        const res = await apiFetch('/api/display/remove', {
          method: 'POST',
          body: JSON.stringify({ displayId: owned.displayId }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || 'failed');
        showToast(t('aux.toast.vdisp_removed', { id: owned.displayId }));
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
        if (!res.ok || !data.ok) throw new Error(data.error || 'failed');
        showToast(
          t('aux.toast.vdisp_created', {
            id: data.display.displayId,
            w: data.display.width,
            h: data.display.height,
          }),
        );
      }
      await pollState({ force: true });
    } catch (err) {
      showToast(err.message);
    } finally {
      syncControlsUI();
    }
  };
  el.btnVdisp?.addEventListener('click', onToggleVdisp);
  el.btnVdispInline?.addEventListener('click', onToggleVdisp);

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
  const setRevokeVisual = (armed) => {
    for (const rBtn of [el.btnRevoke, el.btnRevokeInline]) {
      if (!rBtn) continue;
      rBtn.classList.toggle('armed', armed);
      rBtn.textContent = armed ? t('aux.stop_confirm') : t('aux.stop');
    }
  };

  const onRevokeClick = async () => {
    if (!state.revokeArmed) {
      state.revokeArmed = true;
      setRevokeVisual(true);
      clearTimeout(state.revokeTimer);
      state.revokeTimer = setTimeout(() => {
        state.revokeArmed = false;
        setRevokeVisual(false);
      }, 4000);
      return;
    }

    clearTimeout(state.revokeTimer);
    state.revokeArmed = false;
    setRevokeVisual(false);
    try {
      const res = await apiFetch('/api/revoke', { method: 'POST', body: '{}' });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'failed');
      showToast(t('aux.toast.revoked'));
      await pollState({ force: true });
    } catch (err) {
      showToast(err.message);
    }
  };
  el.btnRevoke?.addEventListener('click', onRevokeClick);
  el.btnRevokeInline?.addEventListener('click', onRevokeClick);

  // Lightbox / Viewer Zoom & Pan Controls
  el.lbClose?.addEventListener('click', closeLightbox);
  viewport.wireInteractions({
    lbZoomIn: el.lbZoomIn,
    lbZoomOut: el.lbZoomOut,
    lbZoomReset: el.lbZoomReset,
  });

  window.addEventListener('message', (ev) => {
    if (!ev.data || typeof ev.data !== 'object') return;
    if (ev.data.type === 'agy-cu-host-context' && typeof ev.data.conversationId === 'string') {
      void apiFetch('/api/host/context', {
        method: 'POST',
        body: JSON.stringify({ conversationId: ev.data.conversationId }),
      }).catch(() => {});
    }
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
    if (s.language && I18N) {
      I18N.setLang(s.language);
    }
    state.streamFormat = s.streamFormat || 'jpeg';
    state.jpegQuality = Number(s.jpegQuality) || DEFAULT_STREAM_QUALITY;
    state.compactDim = Number(s.compactDimension) || DEFAULT_COMPACT_DIM;
    state.expandedDim = Number(s.expandedDimension) || DEFAULT_EXPANDED_DIM;
    state.vdispWidth = Number(s.virtualDisplayWidth) || 1280;
    state.vdispHeight = Number(s.virtualDisplayHeight) || 800;
    state.vdispName = s.virtualDisplayName || 'Agent Desktop';
    if (initial) {
      if (!IS_VIEWER) {
        if (s.defaultFps === 'auto' || Number(s.defaultFps) === 0) {
          state.fpsMode = 'auto';
          state.fps = 30;
          if (el.fpsSelect && [...el.fpsSelect.options].some((o) => o.value === 'auto')) {
            el.fpsSelect.value = 'auto';
          }
        } else if (Number.isFinite(Number(s.defaultFps))) {
          state.fpsMode = 'manual';
          state.fps = Math.max(1, Math.min(60, Number(s.defaultFps)));
          state.effectiveFps = state.fps;
          if (el.fpsSelect && [...el.fpsSelect.options].some((o) => o.value === String(state.fps))) {
            el.fpsSelect.value = String(state.fps);
          }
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
I18N?.applyDom();
I18N?.onChange(() => {
  renderWindowOptions();
  renderWindowList();
  syncControlsUI();
});
wireEvents();
loadUserSettings({ initial: true }).then(() => pollState({ force: true })).then(() => scheduleNextFrame(30));
pollInterval = setInterval(() => {
  if (!document.hidden) pollState();
}, STATE_POLL_MS);
})();

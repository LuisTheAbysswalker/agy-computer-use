// Frontend controller for AGY Computer Use Aux Pane & Standalone HD Viewer (`src/sidecar/ui/app.js`).
(function () {
  const { createViewportController } = window.AgyCuViewport || {};
  const SHARED = window.AgyCuShared;
  const I18N = window.AgyCuI18n;
  const t = (key, vars) => (I18N ? I18N.t(key, vars) : key);

  const BOOT = window.__AGY_CU_BOOT__ || {};
  const IS_VIEWER = BOOT.mode === 'viewer';
  const FRAME_CONVERSATION_ID = new URLSearchParams(window.location.search).get('conversationId') || '';

  const TOKEN = SHARED.readAndScrubToken(BOOT);
  const apiFetch = SHARED.createApiFetch(TOKEN);
  const hudMeter = SHARED.createHudMeter();
  const ICONS = SHARED.ICONS;

  const DEFAULT_COMPACT_DIM = 680;
  const DEFAULT_EXPANDED_DIM = 1600;
  const DEFAULT_STREAM_QUALITY = 82;
  const STATE_POLL_MS = 2200;

  const state = {
    windows: [],
    displays: [],
    sessions: [],
    ownedDisplayIds: [],
    recentActivity: [],
    activityOpen: false,
    windowFilter: '',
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
    lastActivitySignature: '',
    pendingOptionsRefresh: false,
    snapshotBusy: false,
    lastErrorPollAt: 0,
    pipVisible: false,
    pipSupported: BOOT.platform === 'darwin',
    revokeArmed: false,
    revokeTimer: null,
  };

  const el = {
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
    windowFilter: document.getElementById('window-filter'),
    windowList: document.getElementById('window-list'),
    windowCountBadge: document.getElementById('window-count-badge'),
    activityPanel: document.getElementById('activity-panel'),
    activityHead: document.getElementById('activity-head'),
    activityChevron: document.getElementById('activity-chevron'),
    activityCountBadge: document.getElementById('activity-count-badge'),
    activityList: document.getElementById('activity-list'),
    btnActivityClear: document.getElementById('btn-activity-clear'),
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
    moveVdispLabel: document.getElementById('move-vdisp-label'),
    btnPause: document.getElementById('btn-pause'),
    pauseIcon: document.getElementById('pause-icon'),
    btnCopySnap: document.getElementById('btn-copy-snap'),
    btnSnapshot: document.getElementById('btn-snapshot'),
    btnPopout: document.getElementById('btn-popout'),
    btnRevoke: document.getElementById('btn-revoke'),
    btnRevokeInline: document.getElementById('btn-revoke-inline'),
    telePerf: document.getElementById('tele-perf'),
    viewerTitle: document.getElementById('viewer-title'),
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
    lbCopySnap: document.getElementById('lb-copy-snap'),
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

  function selectWindowForInlinePreview(win) {
    if (!win?.pid || !win?.windowId) return;
    state.selected = { pid: win.pid, windowId: win.windowId };
    state.autoFollow = false;
    state.previewOpen = true;
    state.userCollapsedPreview = false;
    state.lastEtag = '';
    renderWindowList();
    syncControlsUI();
    scheduleNextFrame(10);
  }

  async function focusWindow(win) {
    try {
      const res = await apiFetch('/api/window/bring-to-front', {
        method: 'POST',
        body: JSON.stringify({ pid: win.pid, windowId: win.windowId }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'failed');
      showToast(t('aux.toast.focus_ok', { app: win.appName || 'App' }));
    } catch (err) {
      showToast(err.message);
    }
  }

  async function moveWindowToVirtualDisplay(win) {
    if (!win || !state.displays[0]) return;
    try {
      const res = await apiFetch('/api/window/move-to-display', {
        method: 'POST',
        body: JSON.stringify({
          pid: win.pid,
          windowId: win.windowId,
          displayId: state.displays[0].displayId,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || t('aux.toast.move_vdisp_fail'));
      showToast(t('aux.toast.move_vdisp_ok'));
      state.lastEtag = '';
      await pollState({ force: true });
      if (state.previewOpen) scheduleNextFrame(80);
    } catch (err) {
      showToast(err.message);
    }
  }

  async function moveWindowToMainDisplay(win) {
    if (!win) return;
    try {
      const res = await apiFetch('/api/window/move-to-main', {
        method: 'POST',
        body: JSON.stringify({
          pid: win.pid,
          windowId: win.windowId,
          focus: true,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || t('aux.toast.move_main_fail'));
      showToast(t('aux.toast.move_main_ok'));
      state.lastEtag = '';
      await pollState({ force: true });
      if (state.previewOpen) scheduleNextFrame(80);
    } catch (err) {
      showToast(err.message);
    }
  }

  function renderActivityTimeline() {
    if (!el.activityPanel || !el.activityList) return;
    const items = state.recentActivity || [];
    el.activityPanel.classList.toggle('hidden', items.length === 0);
    if (el.activityCountBadge) {
      el.activityCountBadge.textContent = String(items.length);
    }
    if (el.activityChevron) {
      el.activityChevron.classList.toggle('open', state.activityOpen);
    }
    if (el.activityHead) {
      el.activityHead.setAttribute('aria-expanded', state.activityOpen ? 'true' : 'false');
    }
    el.activityList.classList.toggle('hidden', !state.activityOpen);
    if (!state.activityOpen || items.length === 0) return;

    const langKey = I18N?.lang || 'zh-CN';
    const sig = `${langKey}|${items.map((x) => `${x.id}:${x.phase}:${x.durationMs ?? ''}`).join('|')}`;
    if (sig === state.lastActivitySignature) {
      // Keep relative timestamps fresh in place without rebuilding the DOM.
      el.activityList.querySelectorAll('.activity-meta[data-ts]').forEach((node) => {
        const dur = node.dataset.dur ? `${node.dataset.dur}ms · ` : '';
        node.textContent = `${dur}${SHARED.formatRelativeTime(Number(node.dataset.ts), langKey)}`;
      });
      return;
    }
    state.lastActivitySignature = sig;

    el.activityList.innerHTML = '';
    for (const item of items) {
      const row = document.createElement('div');
      const canJump = Boolean(item.pid && item.windowId);
      row.className = `activity-row${canJump ? ' clickable' : ''}`;
      row.setAttribute('role', 'listitem');

      const left = document.createElement('div');
      left.className = 'activity-row-main';

      const dot = document.createElement('span');
      dot.className = `activity-dot${item.phase === 'start' ? ' running' : item.ended ? ' done' : ''}`;

      const lbl = document.createElement('span');
      lbl.className = 'activity-label';
      lbl.textContent = I18N
        ? I18N.formatActionLabel(item.tool, item.app, item.ended)
        : `${item.tool}${item.app ? ` · ${item.app}` : ''}`;

      left.append(dot, lbl);

      const meta = document.createElement('span');
      meta.className = 'activity-meta';
      meta.dataset.ts = String(item.ts || Date.now());
      const hasDur = item.durationMs !== null && item.durationMs !== undefined;
      if (hasDur) meta.dataset.dur = String(item.durationMs);
      const dur = hasDur ? `${item.durationMs}ms · ` : '';
      meta.textContent = `${dur}${SHARED.formatRelativeTime(item.ts, langKey)}`;

      row.append(left, meta);
      if (canJump) {
        row.addEventListener('click', () => {
          selectWindowForInlinePreview({ pid: item.pid, windowId: item.windowId });
        });
      }
      el.activityList.append(row);
    }
  }

  function renderWindowList() {
    if (!el.windowList) return;
    const query = state.windowFilter.trim().toLowerCase();
    const showFilter = state.windows.length > 4 || query.length > 0;
    if (el.windowFilter) {
      el.windowFilter.classList.toggle('hidden', !showFilter);
    }

    const filtered = query
      ? state.windows.filter(
          (w) =>
            String(w.appName || '').toLowerCase().includes(query) ||
            String(w.title || '').toLowerCase().includes(query),
        )
      : state.windows;

    if (el.windowCountBadge) {
      el.windowCountBadge.textContent =
        query && filtered.length !== state.windows.length
          ? `${filtered.length}/${state.windows.length}`
          : String(state.windows.length);
    }

    const activeKey =
      state.agentActive && state.agentTarget ? `${state.agentTarget.pid}:${state.agentTarget.windowId || ''}` : '';
    const selectedKey =
      state.previewOpen && state.selected ? `${state.selected.pid}:${state.selected.windowId}` : '';
    const hasVdisp = state.displays.length > 0;
    const langKey = I18N?.lang || 'zh-CN';
    const sig = `${langKey}|${query}|${hasVdisp ? 1 : 0}|${activeKey}|${selectedKey}|${computeWindowOptionsSignature(filtered)}`;
    if (sig === state.lastListSignature) return;
    state.lastListSignature = sig;

    el.windowList.innerHTML = '';
    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'window-list-empty';
      empty.textContent = query ? t('aux.windows.empty_filter') : t('aux.windows.empty');
      el.windowList.append(empty);
      return;
    }

    for (const w of filtered) {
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

      const actions = document.createElement('div');
      actions.className = 'window-row-actions';

      // Quick Move to/from Virtual Display when applicable
      if (w.inVirtualDisplay) {
        const toMainBtn = document.createElement('button');
        toMainBtn.type = 'button';
        toMainBtn.className = 'window-row-act';
        toMainBtn.title = t('aux.windows.to_main_title');
        toMainBtn.setAttribute('aria-label', t('aux.windows.to_main_title'));
        toMainBtn.innerHTML = ICONS.toMain;
        toMainBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          void moveWindowToMainDisplay(w);
        });
        actions.append(toMainBtn);
      } else if (hasVdisp && !w.isHostApp) {
        const toVdispBtn = document.createElement('button');
        toVdispBtn.type = 'button';
        toVdispBtn.className = 'window-row-act';
        toVdispBtn.title = t('aux.windows.to_vdisp_title');
        toVdispBtn.setAttribute('aria-label', t('aux.windows.to_vdisp_title'));
        toVdispBtn.innerHTML = ICONS.toDisplay;
        toVdispBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          void moveWindowToVirtualDisplay(w);
        });
        actions.append(toVdispBtn);
      }

      const focusBtn = document.createElement('button');
      focusBtn.type = 'button';
      focusBtn.className = 'window-row-act';
      focusBtn.title = t('aux.windows.focus_title');
      focusBtn.setAttribute('aria-label', t('aux.windows.focus_title'));
      focusBtn.innerHTML = ICONS.focus;
      focusBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void focusWindow(w);
      });
      actions.append(focusBtn);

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
      actions.append(pipBtn);

      row.addEventListener('click', () => selectWindowForInlinePreview(w));
      row.addEventListener('keydown', (ev) => {
        if (ev.target !== row) return;
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          selectWindowForInlinePreview(w);
        }
      });

      row.append(dot, info, dims, actions);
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

    if (el.btnMoveVdisp && el.moveVdispLabel) {
      const canMoveToMain = Boolean(win && win.inVirtualDisplay);
      const canMoveToVdisp = Boolean(win && !win.inVirtualDisplay && hasDisplay && !win.isHostApp);
      el.btnMoveVdisp.classList.toggle('hidden', !canMoveToMain && !canMoveToVdisp);
      el.moveVdispLabel.textContent = canMoveToMain ? t('aux.move_to_main') : t('aux.move_to_vdisp');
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
      el.pauseIcon.innerHTML = state.paused ? ICONS.play : ICONS.pause;
    }
  }

  function openLightbox() {
    if (IS_VIEWER || !el.lightbox) return;
    if (!state.selected && !viewport.hasFrame) return;
    state.expanded = true;
    state.lastEtag = '';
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
      state.recentActivity = Array.isArray(data.recentActivity) ? data.recentActivity : [];
      state.permissions = data.permissions;
      if (data.pip) {
        state.pipVisible = Boolean(data.pip.visible);
        state.pipSupported = Boolean(data.pip.supported);
        state.agentTarget = data.pip.activeTarget || null;
        const lastDirect = Number(data.pip.lastDirectActivityAt || 0);
        const hasRecentDirectTool =
          Number(data.pip.inflightCount || 0) > 0 || (lastDirect > 0 && Date.now() - lastDirect < 20_000);
        const recentlyActive =
          Boolean(data.pip.activeTarget?.pid) && !data.pip.actionEnded && hasRecentDirectTool;
        if (state.agentActive && !recentlyActive) {
          // Reset manual collapse memory once an agent run finishes so future runs can auto-expand cleanly.
          state.userCollapsedPreview = false;
        }
        if (recentlyActive && !state.agentActive && !state.userCollapsedPreview && !IS_VIEWER) {
          state.previewOpen = true;
          scheduleNextFrame(15);
        }
        state.agentActive = recentlyActive;
      }

      if (data.status === 'binary_missing' || data.status === 'permissions_needed') {
        renderOnboardingPanel(data.status);
        setPill('error', data.status === 'binary_missing' ? 'NO DRIVER' : 'NO PERM');
      } else {
        hideOnboardingPanel();
      }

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
      renderActivityTimeline();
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

  function stopFrameLoop() {
    clearTimeout(frameTimer);
    frameTimer = null;
    frameAbort?.abort();
    frameAbort = null;
  }

  function scheduleNextFrame(delayOverride = null) {
    clearTimeout(frameTimer);
    frameTimer = null;
    // Zero timer churn while collapsed in standby mode!
    if (!IS_VIEWER && !state.previewOpen) return;
    const intervalMs =
      delayOverride !== null
        ? Math.max(0, Math.round(delayOverride))
        : Math.max(16, Math.round(1000 / state.effectiveFps));
    frameTimer = setTimeout(fetchFrameTick, intervalMs);
  }

  async function fetchFrameTick() {
    if (!IS_VIEWER && !state.previewOpen) return;
    if (state.paused || document.hidden) {
      setPill('paused', document.hidden ? 'HIDDEN' : 'PAUSED');
      if (!document.hidden) scheduleNextFrame(600);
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
        const nextDelay = SHARED.computeAdaptiveDelay(state, elapsed, true);
        updateFrameMeta(frameW, frameH, latencyMs, state.consecutive304 >= 3);
        scheduleNextFrame(nextDelay);
        return;
      }

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        const errText = errJson.error || t('aux.toast.frame_failed', { status: res.status });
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

      if (seq !== captureSeq) {
        bitmap.close?.();
        return;
      }

      state.lastEtag = etag;
      viewport.setBitmap(bitmap);
      if (el.stageEmpty) el.stageEmpty.classList.add('hidden');
      hudMeter.recordFrame();
      const nextDelay = SHARED.computeAdaptiveDelay(state, performance.now() - startedAt, false);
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
    const sample = hudMeter.sample({
      key: `${isIdle ? 'idle' : 'live'}:${state.fpsMode}`,
      isIdle,
      effectiveFps: state.effectiveFps,
    });
    if (!sample) return;

    const smoothMs = Math.max(1, Math.round(state.ewmaLatencyMs || latencyMs || 0));
    setPill('live', `LIVE · ${smoothMs}ms`);
    const dims = w && h ? `${w}×${h}` : '';
    const fpsTag = state.fpsMode === 'auto' ? `Auto · ${sample.measuredFps} fps` : `${sample.measuredFps} fps`;
    if (el.captionMeta) {
      el.captionMeta.textContent = isIdle ? `${fpsTag} · idle` : `${fpsTag} · ${smoothMs}ms`;
    }
    if (el.lbDims) {
      el.lbDims.textContent = dims;
    }
    if (el.lbPerf) {
      el.lbPerf.textContent = t('aux.lb_perf', {
        fps: sample.measuredFps,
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

  async function copySnapshotToClipboard() {
    if (state.snapshotBusy) return;
    if (!state.selected && !viewport.hasFrame) {
      showToast(t('aux.toast.snap_none'));
      return;
    }
    state.snapshotBusy = true;
    try {
      // On macOS Admin Aux Pane (non-paused), copy lossless PNG natively via Sidecar clipboard bridge.
      if (!IS_VIEWER && BOOT.platform === 'darwin' && !state.paused && state.selected) {
        try {
          const res = await apiFetch('/api/snapshot/copy', {
            method: 'POST',
            body: JSON.stringify({
              pid: state.selected.pid,
              windowId: state.selected.windowId,
              dim: state.expandedDim,
            }),
          });
          const data = await res.json();
          if (res.ok && data.ok) {
            showToast(t('aux.toast.copy_snap_ok'));
            return;
          }
        } catch {
          // Fall back to browser ClipboardItem API below.
        }
      }

      let pngBlob = null;
      if (state.paused && viewport.hasFrame) {
        pngBlob = await viewport.exportPngBlob();
      } else if (state.selected) {
        const { pid, windowId } = state.selected;
        try {
          const res = await apiFetch(
            `/api/frame?pid=${pid}&window_id=${windowId}&dim=${state.expandedDim}&format=png&nocache=1`,
          );
          if (res.ok) pngBlob = await res.blob();
        } catch {
          // Fall back to current viewport frame if available.
        }
      }
      if (!pngBlob) pngBlob = await viewport.exportPngBlob();
      const ok = await SHARED.copyPngBlobToBrowserClipboard(pngBlob);
      showToast(ok ? t('aux.toast.copy_snap_ok') : t('aux.toast.copy_snap_fail'));
    } catch {
      showToast(t('aux.toast.copy_snap_fail'));
    } finally {
      state.snapshotBusy = false;
    }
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

      if (state.paused && viewport.hasFrame) {
        const frozenBlob = await viewport.exportPngBlob();
        if (frozenBlob) {
          triggerBlobDownload(frozenBlob, filename);
          showToast(t('aux.toast.snap_paused'));
          return;
        }
      }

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
      stopFrameLoop();
      renderWindowList();
      syncControlsUI();
    });

    const toggleActivity = () => {
      state.activityOpen = !state.activityOpen;
      state.lastActivitySignature = '';
      renderActivityTimeline();
    };
    el.activityHead?.addEventListener('click', (ev) => {
      if (ev.target.closest('button')) return;
      toggleActivity();
    });
    el.activityHead?.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        toggleActivity();
      }
    });
    el.btnActivityClear?.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      try {
        await apiFetch('/api/activity/clear', { method: 'POST', body: '{}' });
        state.recentActivity = [];
        state.activityOpen = false;
        state.lastActivitySignature = '';
        renderActivityTimeline();
        showToast(t('aux.toast.activity_cleared'));
      } catch {
        // Ignore.
      }
    });

    const debouncedFilter = SHARED.debounce((val) => {
      state.windowFilter = val;
      renderWindowList();
    }, 60);
    el.windowFilter?.addEventListener('input', (ev) => {
      debouncedFilter(ev.target.value || '');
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

    el.btnPause?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      state.paused = !state.paused;
      syncControlsUI();
      if (!state.paused) scheduleNextFrame(10);
      else setPill('paused', 'PAUSED');
    });

    el.btnCopySnap?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void copySnapshotToClipboard();
    });
    el.lbCopySnap?.addEventListener('click', () => void copySnapshotToClipboard());
    el.btnSnapshot?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void downloadSnapshot();
    });
    el.btnPopout?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void triggerPopout();
    });
    el.lbPopout?.addEventListener('click', () => void triggerPopout());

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
      const win = getSelectedWindow();
      if (!win) return;
      el.btnMoveVdisp.disabled = true;
      try {
        if (win.inVirtualDisplay) {
          await moveWindowToMainDisplay(win);
        } else {
          await moveWindowToVirtualDisplay(win);
        }
      } finally {
        el.btnMoveVdisp.disabled = false;
      }
    });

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
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (ev.key === 'Escape' && state.expanded && !IS_VIEWER) {
        closeLightbox();
        return;
      }
      if (!state.expanded && !IS_VIEWER) return;
      if (ev.key === ' ') {
        ev.preventDefault();
        state.paused = !state.paused;
        syncControlsUI();
        if (!state.paused) scheduleNextFrame(10);
        else setPill('paused', 'PAUSED');
      } else if (ev.key === '+' || ev.key === '=') {
        el.lbZoomIn?.click();
      } else if (ev.key === '-') {
        el.lbZoomOut?.click();
      } else if (ev.key === '0') {
        viewport.resetZoom();
      } else if ((ev.key === 'c' || ev.key === 'C') && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
        ev.preventDefault();
        void copySnapshotToClipboard();
      } else if ((ev.key === 's' || ev.key === 'S') && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
        ev.preventDefault();
        void downloadSnapshot();
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && !state.paused) {
        pollState();
        if (IS_VIEWER || state.previewOpen) scheduleNextFrame(20);
      }
    });

    window.addEventListener('beforeunload', () => {
      stopFrameLoop();
      clearInterval(pollInterval);
      clearTimeout(toastTimer);
      clearTimeout(state.revokeTimer);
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
        if (s.defaultFps === 'auto' || Number(s.defaultFps) === 0) {
          state.fpsMode = 'auto';
          state.fps = 30;
          if (el.fpsSelect && [...el.fpsSelect.options].some((o) => o.value === 'auto')) {
            el.fpsSelect.value = 'auto';
          }
        } else if (Number.isFinite(Number(s.defaultFps))) {
          state.fpsMode = 'manual';
          state.fps = Math.max(1, Math.min(IS_VIEWER ? 30 : 60, Number(s.defaultFps)));
          state.effectiveFps = state.fps;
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
  I18N?.applyDom();
  I18N?.onChange(() => {
    renderWindowOptions();
    renderWindowList();
    renderActivityTimeline();
    syncControlsUI();
  });
  wireEvents();
  loadUserSettings({ initial: true })
    .then(() => pollState({ force: true }))
    .then(() => {
      if (IS_VIEWER || state.previewOpen) scheduleNextFrame(30);
    });
  pollInterval = setInterval(() => {
    if (!document.hidden) pollState();
  }, STATE_POLL_MS);
})();

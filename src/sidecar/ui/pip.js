// Ultra-clean Codex-style Floating PiP frontend controller (`src/sidecar/ui/pip.js`).
// Classic IIFE (zero ES module imports) so it runs identically in WKWebView, Electron, and Chromium.
(function () {
  const BOOT = window.__AGY_CU_BOOT__ || {};
  const SHARED = window.AgyCuShared || window.AGY_CU_SHARED;
  const COOP_CLIENT = window.AgyCuCoopClient;
  const PIP_NATIVE = window.AgyCuPipNative;
  const I18N = window.AgyCuI18n;
  const t = (key, vars) => (I18N ? I18N.t(key, vars) : key);
  const tf = (key, fallback, vars) => {
    const translated = I18N ? I18N.t(key, vars) : key;
    if (translated && translated !== key) return translated;
    if (!vars || typeof fallback !== 'string') return fallback;
    return fallback.replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : `{${k}}`));
  };

  const FALLBACK_FOCUS_SVG =
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 3.5h6v6M12.5 3.5l-8.5 8.5"/></svg>';
  const FALLBACK_TO_MAIN_SVG =
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2.8" width="12" height="8.4" rx="1.6"/><path d="M5.5 13.2h5M9.8 7H6.2M7.8 5.2L6 7l1.8 1.8"/></svg>';
  const FALLBACK_RECORD_SVG =
    '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="8" cy="8" r="4.5"/></svg>';
  const FALLBACK_STOP_RECORD_SVG =
    '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><rect x="4.4" y="4.4" width="7.2" height="7.2" rx="1.5"/></svg>';
  const GHOST_STORAGE_KEY = 'agy_cu_pip_ghost_mode';

  function readStoredGhostMode() {
    try {
      return window.localStorage?.getItem(GHOST_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  }

  function writeStoredGhostMode(enabled) {
    try {
      window.localStorage?.setItem(GHOST_STORAGE_KEY, enabled ? '1' : '0');
    } catch {
      // Ignore restricted storage in sandboxed webviews or test VMs.
    }
  }

  const TOKEN = SHARED.readAndScrubToken(BOOT);
  const apiFetch = SHARED.createApiFetch(TOKEN);
  const hudMeter = SHARED.createHudMeter();
  const ICONS = SHARED.ICONS;

  const state = {
    selected:
      BOOT.initialPid && BOOT.initialWindowId
        ? { pid: BOOT.initialPid, windowId: BOOT.initialWindowId }
        : null,
    selectedInVirtualDisplay: false,
    windows: [],
    lastManualSelectAt: 0,
    conversationId: '',
    appName: '',
    actionLabel: '',
    expanded: false,
    pinned: false,
    ghostMode: readStoredGhostMode(),
    virtualCursorEnabled: true,
    nativeCursorComposited: false,
    cursorSourceSize: null,
    paused: false,
    nativeStream: false,
    nativeFps: 60,
    nativeScreenAccess: null,
    fpsMode: 'auto',
    fps: 30,
    effectiveFps: 30,
    ewmaLatencyMs: 0,
    consecutive304: 0,
    streamFormat: 'jpeg',
    jpegQuality: 82,
    compactDim: 680,
    expandedDim: 1600,
    lastEtag: '',
    bitmap: null,
    zoom: 1,
    panX: 0,
    panY: 0,
    panning: false,
    panStart: { x: 0, y: 0, panX: 0, panY: 0 },
    snapBusy: false,
    focusBusy: false,
    recordingSupported: BOOT.platform === 'darwin',
    recordingBusy: false,
    recording: {
      active: false,
      outputPath: '',
      startedAt: 0,
      durationMs: 0,
      frameCount: 0,
      bytes: 0,
      error: null,
    },
    lastPinToggleAt: 0,
    stopArmed: false,
    stopTimer: null,
    coop: {
      paused: false,
      reason: '',
      pausedAt: 0,
      pendingGuardrail: null,
      activeAnnotations: null,
      guidedStep: null,
      watchdogAlert: null,
      takeoverSummary: null,
    },
    coopBusy: false,
    guardrailBusy: false,
    guidedStepBusy: false,
    watchdogBusy: false,
    handbackBusy: false,
    localTakeoverCount: 0,
    takeover: false,
    takeoverBusy: false,
  };

  const el = {
    shell: document.getElementById('pip-shell'),
    viewport: document.getElementById('pip-viewport'),
    canvas: document.getElementById('pip-canvas'),
    empty: document.getElementById('pip-empty'),
    emptyText: document.getElementById('pip-empty-text'),
    statusChip: document.getElementById('pip-status-chip'),
    peekDot: document.getElementById('pip-peek-dot'),
    peekLabel: document.getElementById('pip-peek-label'),
    recBadge: document.getElementById('pip-rec-badge'),
    recTime: document.getElementById('pip-rec-time'),
    topStatus:
      document.getElementById('pip-top-status') ||
      (typeof document.querySelector === 'function' ? document.querySelector('.pip-top-status') : null),
    switcherCaret: document.getElementById('pip-switcher-caret'),
    dot: document.getElementById('pip-dot'),
    label: document.getElementById('pip-label'),
    hint: document.getElementById('pip-hint'),
    meta: document.getElementById('pip-meta'),
    zoomBadge: document.getElementById('pip-zoom-badge'),
    toast: document.getElementById('pip-toast'),
    toastActionBtn: null,
    btnUnlockGpu: document.getElementById('pip-unlock-gpu'),
    btnPin: document.getElementById('pip-pin'),
    btnSnap: document.getElementById('pip-snap'),
    btnFocus: document.getElementById('pip-focus'),
    focusGlyph: document.getElementById('pip-focus-glyph'),
    btnExpand: document.getElementById('pip-expand'),
    expandGlyph: document.getElementById('pip-expand-glyph'),
    btnTakeover: document.getElementById('pip-takeover'),
    takeoverGlyph: document.getElementById('pip-takeover-glyph'),
    takeoverRipple: document.getElementById('pip-takeover-ripple'),
    btnPause: document.getElementById('pip-pause'),
    pauseGlyph: document.getElementById('pip-pause-glyph'),
    btnAgentPause: document.getElementById('pip-agent-pause'),
    agentPauseGlyph: document.getElementById('pip-agent-pause-glyph'),
    btnRecord: document.getElementById('pip-record'),
    recordGlyph: document.getElementById('pip-record-glyph'),
    btnStop: document.getElementById('pip-stop'),
    stopGlyph: document.getElementById('pip-stop-glyph'),
    btnClose: document.getElementById('pip-close'),
    resizeGrip: document.getElementById('pip-resize-grip'),
    agentCursorLayer: document.getElementById('pip-agent-cursor-layer'),
    agentCursor: document.getElementById('pip-agent-cursor'),
    agentRipple: document.getElementById('pip-agent-ripple'),
    agentTrail: document.getElementById('pip-agent-trail'),
    agentTrailLine: document.getElementById('pip-agent-trail-line'),
    guardrailCapsule: document.getElementById('pip-guardrail-capsule'),
    grIcon: document.getElementById('pip-gr-icon'),
    grSummary: document.getElementById('pip-gr-summary'),
    grTimer: document.getElementById('pip-gr-timer'),
    btnGrOnce: document.getElementById('pip-gr-once'),
    btnGrSession: document.getElementById('pip-gr-session'),
    btnGrDeny: document.getElementById('pip-gr-deny'),
    pausedBar: document.getElementById('pip-paused-bar'),
    pausedReason: document.getElementById('pip-paused-reason'),
    pausedNote: document.getElementById('pip-paused-note'),
    btnPausedResume: document.getElementById('pip-paused-resume'),
    btnPausedAbort: document.getElementById('pip-paused-abort'),
    guidedCapsule: document.getElementById('pip-guided-capsule'),
    guidedIcon: document.getElementById('pip-guided-icon'),
    guidedStepBadge: document.getElementById('pip-guided-step'),
    guidedText: document.getElementById('pip-guided-text'),
    btnGuidedNext: document.getElementById('pip-guided-next'),
    btnGuidedSkip: document.getElementById('pip-guided-skip'),
    btnGuidedCancel: document.getElementById('pip-guided-cancel'),
    watchdogCapsule: document.getElementById('pip-watchdog-capsule'),
    wdIcon: document.getElementById('pip-wd-icon'),
    wdSummary: document.getElementById('pip-wd-summary'),
    btnWdTakeover: document.getElementById('pip-wd-takeover'),
    btnWdPause: document.getElementById('pip-wd-pause'),
    btnWdDismiss: document.getElementById('pip-wd-dismiss'),
    handbackBar: document.getElementById('pip-handback-bar'),
    handbackNote: document.getElementById('pip-handback-note'),
    btnHandback: document.getElementById('pip-handback-btn'),
    handbackIcon: document.getElementById('pip-handback-icon'),
    handbackLabel: document.getElementById('pip-handback-label'),
  };

  let frameAbort = null;
  let frameTimer = null;
  let rafId = 0;
  let recTickTimer = null;
  let guardrailTickTimer = null;
  let takeoverClickTimer = null;
  let takeoverWheelTimer = null;
  let pendingTakeoverWheel = null;
  let pollIntervalTimer = null;
  let sseSource = null;
  let sseReconnectTimer = null;
  let sseConnected = false;
  let sseRetryMs = 1500;
  let pollTickCount = 0;
  let unloaded = false;
  let lastSurfacedRecError = '';
  let actionPeekTimer = null;
  let lastPeekActionLabel = '';
  let panelHidden = false;
  let takeoverDragTracker = null;

  const nativeBridge = PIP_NATIVE.createPipNativeBridge({
    state,
    el,
    shared: SHARED,
    tf,
    isPanelHidden: () => panelHidden,
    setPanelHidden: (next) => {
      panelHidden = Boolean(next);
    },
    callbacks: {
      clampPan,
      scheduleRender,
      sendTakeoverInput,
      selectTargetWindow,
      moveSelectedWindow,
      applyGhostMode,
      toggleRecording,
      openSettingsPage,
      resetZoom,
      applyAgentCursorEvent,
      hideAgentCursor,
      syncExpandedUi,
      syncPinnedUi,
      applyNativeStreamMode,
      applyPausedState,
      onPanelHidden: handlePanelHidden,
      onPanelShown: handlePanelShown,
      onPanelRefresh: handlePanelRefresh,
    },
  });

  const {
    postNative,
    updateControlTooltipsLayout,
    setHoveredInteractive,
    scheduleHitRegionsSync,
    isLocalInputFocused,
    syncNativeKeyInput,
    disableNativeKeyInput,
    openWindowSwitcherMenu,
    openContextMenu,
  } = nativeBridge;

  async function postApi(url, payload = {}, { requireOk = false } = {}) {
    try {
      const res = await apiFetch(url, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      const failed = requireOk ? !res.ok || !data?.ok : !res.ok || (data && data.ok === false);
      if (failed) {
        return { ok: false, error: data?.error || `HTTP ${res.status}`, data };
      }
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err?.message || 'network_error', data: null };
    }
  }

  const toastCtrl = SHARED.createToastController({
    getEl: () => {
      const node = el.toast;
      if (node && typeof node.append !== 'function' && typeof node.appendChild === 'function') {
        node.append = (...items) => {
          for (const item of items) node.appendChild(item);
        };
      }
      return node;
    },
    defaultMs: 1800,
    errorMs: 2600,
    actionMs: 5500,
    errorClass: 'error',
    actionClass: 'has-action',
    msgClass: 'pip-toast-text',
    btnClass: 'pip-toast-action',
    onShow: (node, { hasAction }) => {
      let btn = null;
      if (hasAction && node) {
        if (typeof node.querySelector === 'function') {
          btn = node.querySelector('.pip-toast-action');
        } else if (Array.isArray(node.children)) {
          for (let i = node.children.length - 1; i >= 0; i -= 1) {
            if (node.children[i]?.className === 'pip-toast-action') {
              btn = node.children[i];
              break;
            }
          }
        }
      }
      el.toastActionBtn = btn;
      scheduleHitRegionsSync();
    },
    onHide: () => {
      el.toastActionBtn = null;
      if (!unloaded) scheduleHitRegionsSync();
    },
  });

  function hideMiniToast() {
    toastCtrl.hide();
  }

  function showMiniToast(msg, opts = {}) {
    toastCtrl.show(String(msg || ''), opts);
  }

  function clearActionPeek() {
    clearTimeout(actionPeekTimer);
    actionPeekTimer = null;
    el.statusChip?.classList.remove('is-peeking');
  }

  function triggerActionPeek(text) {
    if (!el.statusChip || panelHidden || !text) return;
    if (el.peekLabel) el.peekLabel.textContent = text;
    el.statusChip.classList.add('is-peeking');
    clearTimeout(actionPeekTimer);
    actionPeekTimer = setTimeout(() => {
      actionPeekTimer = null;
      el.statusChip?.classList.remove('is-peeking');
    }, 2600);
  }

  function setDot(kind) {
    const cls = `pip-dot${kind ? ` ${kind}` : ''}`;
    if (el.dot) el.dot.className = cls;
    if (el.peekDot) el.peekDot.className = cls;
  }

  function createPipCursorLayerAdapter() {
    if (!el.agentCursorLayer && !el.agentCursor) return null;
    el.agentTrail?.classList?.add('vcursor-trail');
    el.agentTrailLine?.classList?.add('vcursor-trail-line');
    el.agentRipple?.classList?.add('vcursor-ripple');
    el.agentCursor?.classList?.add('vcursor-pointer');
    if (el.agentCursorLayer && typeof el.agentCursorLayer.querySelector === 'function') {
      return el.agentCursorLayer;
    }
    const existingNodes = {
      '.vcursor-trail': el.agentTrail || null,
      '.vcursor-trail-line': el.agentTrailLine || null,
      '.vcursor-ripple': el.agentRipple || null,
      '.vcursor-pointer': el.agentCursor || null,
    };
    return {
      ownerDocument: document,
      querySelector(sel) {
        return existingNodes[sel] || null;
      },
      appendChild(node) {
        return el.agentCursorLayer?.appendChild?.(node) ?? node;
      },
    };
  }

  const virtualCursor =
    typeof SHARED?.createVirtualCursorOverlay === 'function'
      ? SHARED.createVirtualCursorOverlay({
          layerEl: createPipCursorLayerAdapter(),
          viewportEl: el.viewport,
          getSourceSize: () => {
            const width = state.cursorSourceSize?.width || state.bitmap?.width || 0;
            const height = state.cursorSourceSize?.height || state.bitmap?.height || 0;
            return width > 0 && height > 0 ? { width, height } : null;
          },
          getTransform: () => ({
            zoom: state.expanded ? state.zoom : 1,
            panX: state.expanded ? state.panX : 0,
            panY: state.expanded ? state.panY : 0,
          }),
          fadeMs: 3_800,
          trailFadeMs: 900,
          clickPulseMs: 140,
          maxEventAgeMs: 4_500,
        })
      : null;

  function isVirtualCursorSuppressed() {
    return !state.virtualCursorEnabled || (state.nativeStream && state.nativeCursorComposited) || panelHidden;
  }

  function hideAgentCursor(opts) {
    virtualCursor?.hide(opts);
  }

  function repositionAgentCursor({ instant = true } = {}) {
    if (isVirtualCursorSuppressed()) return;
    virtualCursor?.reposition({ instant });
  }

  function applyAgentCursorEvent(payload) {
    if (panelHidden || !payload || typeof payload !== 'object') return;
    if (isVirtualCursorSuppressed()) {
      hideAgentCursor();
      return;
    }
    const sw = Number(payload.sourceWidth || 0);
    const sh = Number(payload.sourceHeight || 0);
    if (sw > 16 && sh > 16) {
      state.cursorSourceSize = { width: sw, height: sh };
    }
    virtualCursor?.apply(payload);
  }

  function clearTakeoverTimers() {
    clearTimeout(takeoverClickTimer);
    takeoverClickTimer = null;
    clearTimeout(takeoverWheelTimer);
    takeoverWheelTimer = null;
    pendingTakeoverWheel = null;
  }

  function syncOverlayLayoutClasses() {
    if (!el.shell) return;
    const hasBottomBars = Boolean(
      (el.pausedBar && !el.pausedBar.classList.contains('hidden')) ||
        (el.handbackBar && !el.handbackBar.classList.contains('hidden')),
    );
    const hasTopCapsules = Boolean(
      (el.guardrailCapsule && !el.guardrailCapsule.classList.contains('hidden')) ||
        (el.guidedCapsule && !el.guidedCapsule.classList.contains('hidden')) ||
        (el.watchdogCapsule && !el.watchdogCapsule.classList.contains('hidden')),
    );
    el.shell.classList.toggle('has-bottom-bars', hasBottomBars);
    el.shell.classList.toggle('has-top-capsules', hasTopCapsules);
  }

  function syncExpandedUi() {
    el.shell?.classList.toggle('expanded', state.expanded);
    if (el.expandGlyph) {
      el.expandGlyph.innerHTML = state.expanded ? ICONS.restore : ICONS.expand;
    }
    if (!state.expanded) {
      if (state.takeover) {
        setTakeoverMode(false, { silent: true });
      }
      if (isLocalInputFocused()) {
        document.activeElement?.blur?.();
      }
      disableNativeKeyInput();
    }
    syncAgentPauseUi();
    syncTakeoverUi();
    syncHandbackUi();
    syncOverlayLayoutClasses();
    updateHintText();
    syncZoomBadge();
    refreshControlTips();
    scheduleHitRegionsSync();
  }

  function syncPinnedUi() {
    el.btnPin?.classList.toggle('active', state.pinned);
    refreshControlTips();
  }

  function syncTopStatusUi() {
    if (el.topStatus) {
      const tip = tf('pip.ui.tip_switch_window', 'Switch window');
      el.topStatus.title = tip;
      el.topStatus.setAttribute?.('title', tip);
    }
    if (el.switcherCaret) {
      el.switcherCaret.classList.toggle('hidden', (state.windows || []).length <= 1);
    }
  }

  function applyGhostMode(nextEnabled, { notifyNative = true } = {}) {
    state.ghostMode = Boolean(nextEnabled);
    writeStoredGhostMode(state.ghostMode);
    el.shell?.classList?.toggle('ghost-mode', state.ghostMode);
    if (notifyNative) {
      postNative({ action: 'setGhostMode', enabled: state.ghostMode });
    }
  }

  function getFocusButtonTip() {
    const hasTarget = Boolean(state.selected && state.selected.pid);
    if (!hasTarget) return t('pip.ui.tip_focus_disabled');
    return state.selectedInVirtualDisplay
      ? tf('pip.ui.tip_focus_to_main', 'Move to Main Display & Focus')
      : t('pip.ui.tip_focus');
  }

  function syncFocusUi() {
    const hasTarget = Boolean(state.selected && state.selected.pid);
    const isVirtual = hasTarget && Boolean(state.selectedInVirtualDisplay);
    el.btnFocus?.classList?.toggle('is-disabled', !hasTarget);
    el.btnFocus?.classList?.toggle('is-busy', Boolean(state.focusBusy));
    el.btnFocus?.classList?.toggle('is-rescue', isVirtual);
    el.btnFocus?.setAttribute?.('aria-disabled', hasTarget && !state.focusBusy ? 'false' : 'true');
    if (el.focusGlyph) {
      const desiredSvg = isVirtual
        ? ICONS?.toMain || FALLBACK_TO_MAIN_SVG
        : ICONS?.focus || FALLBACK_FOCUS_SVG;
      if (el.focusGlyph.innerHTML !== desiredSvg) {
        el.focusGlyph.innerHTML = desiredSvg;
      }
    }
    if (el.btnFocus) {
      el.btnFocus.dataset.tip = getFocusButtonTip();
    }
    updateControlTooltipsLayout();
  }

  function applyPausedState(nextPaused, { notifyNative = true } = {}) {
    state.paused = Boolean(nextPaused);
    el.btnPause?.classList.toggle('paused', state.paused);
    if (el.pauseGlyph) el.pauseGlyph.innerHTML = state.paused ? ICONS.play : ICONS.pause;
    refreshControlTips();
    if (notifyNative) {
      postNative({ action: 'setPaused', paused: state.paused });
    }
    if (!state.paused) {
      setDot(state.nativeStream || state.selected ? 'live' : '');
      if (!state.nativeStream && !panelHidden) {
        scheduleNextFrame(10);
      }
    } else {
      setDot('paused');
      clearTimeout(frameTimer);
      if (frameAbort) frameAbort.abort();
    }
  }

  function syncZoomBadge() {
    if (!el.zoomBadge) return;
    const show = state.expanded && state.zoom > 1.02;
    el.zoomBadge.classList.toggle('hidden', !show);
    if (show) {
      el.zoomBadge.textContent = `${Math.round(state.zoom * 100)}%`;
    }
    scheduleHitRegionsSync();
  }

  function refreshControlTips() {
    if (el.btnPin) {
      el.btnPin.dataset.tip = state.pinned ? t('pip.ui.tip_unpin') : t('pip.ui.tip_pin');
    }
    if (el.btnSnap) {
      el.btnSnap.dataset.tip = t('pip.ui.tip_snap');
    }
    if (el.btnFocus) {
      el.btnFocus.dataset.tip = getFocusButtonTip();
    }
    syncTopStatusUi();
    if (el.btnExpand) {
      el.btnExpand.dataset.tip = state.expanded ? t('pip.ui.tip_restore') : t('pip.ui.tip_expand');
    }
    if (el.btnTakeover) {
      const hasTarget = Boolean(state.selected?.pid && state.selected?.windowId);
      el.btnTakeover.dataset.tip = !hasTarget
        ? tf('coop.takeover.tip_no_target', 'Select a target window first')
        : state.takeover
          ? tf('coop.takeover.tip_active', 'Exit takeover (Esc)')
          : tf('coop.takeover.tip', 'Direct takeover control');
    }
    if (el.btnPause) {
      el.btnPause.dataset.tip = state.paused ? t('pip.ui.tip_resume') : t('pip.ui.tip_pause');
    }
    if (el.btnAgentPause) {
      el.btnAgentPause.dataset.tip = state.coop.paused
        ? tf('coop.agent_resume_tip', 'Resume Agent')
        : tf('coop.agent_pause_tip', 'Pause Agent');
    }
    if (el.btnRecord) {
      el.btnRecord.dataset.tip = state.recording.active
        ? tf('pip.ui.tip_record_stop', 'Stop Recording')
        : !state.recordingSupported
          ? tf('aux.rec_macos_only', 'macOS 12.3+ only')
          : tf('pip.ui.tip_record_start', 'Start Recording');
    }
    if (el.recBadge) {
      const stopRecTip = tf('pip.ui.tip_record_stop', 'Stop Recording');
      el.recBadge.title = stopRecTip;
      el.recBadge.setAttribute?.('title', stopRecTip);
    }
    if (el.btnStop) {
      el.btnStop.dataset.tip = state.stopArmed ? t('pip.ui.tip_stop_confirm') : t('pip.ui.tip_stop');
    }
    if (el.btnClose) {
      el.btnClose.dataset.tip = t('pip.ui.tip_close');
    }
    updateControlTooltipsLayout();
  }

  function updateLabel() {
    const displayText = state.actionLabel || state.appName || 'Computer Use';
    if (el.label) el.label.textContent = displayText;
    if (el.peekLabel) el.peekLabel.textContent = displayText;
    if (state.actionLabel) {
      if (state.actionLabel !== lastPeekActionLabel) {
        lastPeekActionLabel = state.actionLabel;
        triggerActionPeek(state.actionLabel);
      }
    } else if (lastPeekActionLabel) {
      lastPeekActionLabel = '';
      clearActionPeek();
    }
  }

  function syncNativeTransform() {
    if (state.nativeStream) {
      postNative({
        action: 'setTransform',
        zoom: state.expanded ? state.zoom : 1,
        panX: state.expanded ? state.panX : 0,
        panY: state.expanded ? state.panY : 0,
      });
    }
  }

  function syncUnlockGpuButton() {
    if (!el.btnUnlockGpu) return;
    const showUnlock =
      BOOT.platform === 'darwin' && !state.nativeStream && state.nativeScreenAccess === false;
    el.btnUnlockGpu.classList.toggle('hidden', !showUnlock);
    scheduleHitRegionsSync();
  }

  function updateMetaHud({ force = false, idle = false } = {}) {
    if (!el.meta) return;
    if (state.nativeStream) {
      const prefix = state.fpsMode === 'auto' ? 'Auto · ' : '';
      el.meta.textContent = `${prefix}${state.nativeFps || state.fps} fps · GPU`;
      hudMeter.reset();
      return;
    }
    const sample = hudMeter.sample({
      key: `${idle ? 'idle' : 'active'}:${state.expanded ? 'exp' : 'cmp'}:${state.fpsMode}`,
      isIdle: idle,
      effectiveFps: state.effectiveFps,
      force,
    });
    if (!sample) return;

    const prefix = state.fpsMode === 'auto' ? 'Auto · ' : '';
    const smoothMs = Math.max(1, Math.round(state.ewmaLatencyMs || 0));
    if (idle) {
      el.meta.textContent = `${prefix}${state.effectiveFps} fps · idle`;
    } else if (state.expanded && smoothMs > 0) {
      el.meta.textContent = `${prefix}${sample.measuredFps} fps · ${smoothMs}ms`;
    } else {
      el.meta.textContent = `${prefix}${sample.measuredFps} fps`;
    }
  }

  function applyNativeStreamMode(active, fps = 0) {
    const next = Boolean(active);
    const changed = next !== state.nativeStream;
    state.nativeStream = next;
    if (fps > 0) state.nativeFps = fps;
    if (next) state.nativeScreenAccess = true;
    document.documentElement.classList.toggle('native-stream', next);
    el.shell?.classList.toggle('native-stream', next);
    syncUnlockGpuButton();
    if (next) {
      clearTimeout(frameTimer);
      if (frameAbort) frameAbort.abort();
      if (el.empty) {
        el.empty.classList.remove('is-error');
        el.empty.classList.add('hidden');
      }
      setDot(state.paused ? 'paused' : 'live');
      updateMetaHud({ force: true });
    } else if (changed && !panelHidden && !state.paused) {
      state.lastEtag = '';
      scheduleNextFrame(10);
    }
  }

  function scheduleRender() {
    syncNativeTransform();
    repositionAgentCursor({ instant: true });
    if (state.nativeStream) return;
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      renderCanvas();
    });
  }

  function renderCanvas() {
    const canvas = el.canvas;
    const bmp = state.bitmap;
    if (!canvas || !bmp) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(rect.width * dpr);
    const h = Math.round(rect.height * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    const baseScale = Math.min(w / bmp.width, h / bmp.height);
    const scale = state.expanded ? baseScale * state.zoom : baseScale;
    const drawW = bmp.width * scale;
    const drawH = bmp.height * scale;
    const ox = (w - drawW) / 2 + (state.expanded ? state.panX * dpr : 0);
    const oy = (h - drawH) / 2 + (state.expanded ? state.panY * dpr : 0);
    ctx.drawImage(bmp, ox, oy, drawW, drawH);
  }

  function clampPan() {
    if (!el.viewport || state.zoom <= 1.02) {
      state.panX = 0;
      state.panY = 0;
      return;
    }
    const rect = el.viewport.getBoundingClientRect();
    const maxPanX = Math.max(24, (rect.width * (state.zoom - 1)) / 2 + 24);
    const maxPanY = Math.max(24, (rect.height * (state.zoom - 1)) / 2 + 24);
    state.panX = Math.max(-maxPanX, Math.min(maxPanX, state.panX));
    state.panY = Math.max(-maxPanY, Math.min(maxPanY, state.panY));
  }

  function resetZoom() {
    state.zoom = 1;
    state.panX = 0;
    state.panY = 0;
    syncZoomBadge();
    scheduleRender();
  }

  function updateHintText() {
    if (el.hint) {
      if (state.expanded && state.takeover) {
        el.hint.textContent = tf('coop.takeover.hint', 'Takeover active · Esc to exit');
      } else {
        el.hint.textContent = state.expanded ? t('pip.ui.hint_expanded') : t('pip.ui.hint_compact');
      }
    }
  }

  function updateGuardrailCountdown() {
    const gr = state.coop.pendingGuardrail;
    if (!gr || !el.grTimer) return;
    const sec = COOP_CLIENT.computeGuardrailRemainingSec(gr, Date.now());
    el.grTimer.textContent = tf('coop.guardrail.countdown', '{sec}s', { sec });
  }

  function syncGuardrailUi() {
    const gr = state.coop.pendingGuardrail;
    const active = Boolean(gr && gr.id);
    if (el.grIcon && ICONS?.shield && !el.grIcon.innerHTML) {
      el.grIcon.innerHTML = ICONS.shield;
    }
    if (el.guardrailCapsule) {
      el.guardrailCapsule.classList.toggle('hidden', !active);
    }
    if (active) {
      if (el.grSummary) el.grSummary.textContent = COOP_CLIENT.formatGuardrailSummary(gr);
      updateGuardrailCountdown();
      if (!guardrailTickTimer && !unloaded) {
        guardrailTickTimer = setInterval(updateGuardrailCountdown, 500);
      }
    } else if (guardrailTickTimer) {
      clearInterval(guardrailTickTimer);
      guardrailTickTimer = null;
    }
    const busy = Boolean(state.guardrailBusy);
    for (const btn of [el.btnGrOnce, el.btnGrSession, el.btnGrDeny]) {
      if (!btn) continue;
      btn.disabled = !active || busy;
      btn.classList.toggle('is-busy', busy);
    }
    syncOverlayLayoutClasses();
    scheduleHitRegionsSync();
  }

  function syncAgentPauseUi() {
    const paused = Boolean(state.coop.paused);
    const busy = Boolean(state.coopBusy);
    if (el.btnAgentPause) {
      el.btnAgentPause.classList.toggle('is-agent-paused', paused);
      el.btnAgentPause.classList.toggle('is-busy', busy);
      el.btnAgentPause.disabled = busy;
      el.btnAgentPause.setAttribute?.('aria-pressed', paused ? 'true' : 'false');
      el.btnAgentPause.setAttribute?.('aria-disabled', busy ? 'true' : 'false');
    }
    if (el.agentPauseGlyph) {
      const svg = paused ? ICONS?.agentResume || ICONS?.play || '' : ICONS?.agentPause || ICONS?.pause || '';
      if (el.agentPauseGlyph.innerHTML !== svg) el.agentPauseGlyph.innerHTML = svg;
    }
    if (el.pausedBar) {
      el.pausedBar.classList.toggle('hidden', !paused);
    }
    if (el.pausedNote) {
      el.pausedNote.classList.toggle('hidden', !state.expanded);
    }
    if (el.pausedReason) {
      el.pausedReason.textContent = COOP_CLIENT.formatPauseReason(state.coop.reason, tf);
    }
    for (const btn of [el.btnPausedResume, el.btnPausedAbort]) {
      if (!btn) continue;
      btn.disabled = !paused || busy;
      btn.classList.toggle('is-busy', busy);
    }
    syncOverlayLayoutClasses();
    refreshControlTips();
    scheduleHitRegionsSync();
  }

  function getEffectiveTakeoverCount() {
    return Math.max(Number(state.coop.takeoverSummary?.count || 0), Number(state.localTakeoverCount || 0));
  }

  function syncGuidedStepUi() {
    const gs = state.coop.guidedStep;
    const active = Boolean(gs && gs.id);
    if (el.guidedIcon && ICONS?.stepNext && !el.guidedIcon.innerHTML) {
      el.guidedIcon.innerHTML = ICONS.stepNext;
    }
    if (el.guidedCapsule) {
      el.guidedCapsule.classList.toggle('hidden', !active);
    }
    if (active) {
      const stepNum = Number(gs.step || 0);
      const totalNum = Number(gs.totalSteps || 0);
      if (el.guidedStepBadge) {
        el.guidedStepBadge.textContent =
          stepNum > 0 && totalNum > 0
            ? tf('coop.step.badge', 'Step {step}/{total}', { step: stepNum, total: totalNum })
            : tf('coop.step.badge_single', 'Guided Step');
      }
      if (el.guidedText) {
        el.guidedText.textContent = String(gs.instruction || '').trim();
      }
    }
    const busy = Boolean(state.guidedStepBusy);
    for (const btn of [el.btnGuidedNext, el.btnGuidedSkip, el.btnGuidedCancel]) {
      if (!btn) continue;
      btn.disabled = !active || busy;
      btn.classList.toggle('is-busy', busy);
    }
    syncOverlayLayoutClasses();
    scheduleHitRegionsSync();
  }

  function syncWatchdogUi() {
    const wd = state.coop.watchdogAlert;
    const active = Boolean(wd && wd.id);
    if (el.wdIcon && ICONS?.watchdog && !el.wdIcon.innerHTML) {
      el.wdIcon.innerHTML = ICONS.watchdog;
    }
    if (el.watchdogCapsule) {
      el.watchdogCapsule.classList.toggle('hidden', !active);
    }
    if (active && el.wdSummary) {
      const summary = String(wd.summary || wd.title || '').trim();
      const badge =
        wd.kind === 'dialog'
          ? tf('coop.watchdog.badge_dialog', 'Dialog Alert')
          : tf('coop.watchdog.badge_stall', 'Stall Alert');
      el.wdSummary.textContent = summary || badge;
    }
    const busy = Boolean(state.watchdogBusy || state.coopBusy);
    for (const btn of [el.btnWdTakeover, el.btnWdPause, el.btnWdDismiss]) {
      if (!btn) continue;
      btn.disabled = !active || busy;
      btn.classList.toggle('is-busy', busy);
    }
    syncOverlayLayoutClasses();
    scheduleHitRegionsSync();
  }

  function syncHandbackUi() {
    const count = getEffectiveTakeoverCount();
    const show = Boolean((state.takeover && state.expanded) || count > 0);
    if (el.handbackBar) {
      el.handbackBar.classList.toggle('hidden', !show);
    }
    if (el.handbackNote) {
      el.handbackNote.classList.toggle('hidden', !state.expanded);
    }
    if (el.handbackIcon && ICONS?.handback && !el.handbackIcon.innerHTML) {
      el.handbackIcon.innerHTML = ICONS.handback;
    }
    if (el.handbackLabel) {
      el.handbackLabel.textContent =
        count > 0
          ? tf('coop.handback.btn_count', 'Hand Back ({count})', { count })
          : tf('coop.handback.btn', 'Hand Back to Agent');
    }
    const busy = Boolean(state.handbackBusy);
    if (el.btnHandback) {
      el.btnHandback.disabled = !show || busy;
      el.btnHandback.classList.toggle('is-busy', busy);
    }
    syncOverlayLayoutClasses();
    scheduleHitRegionsSync();
  }

  function syncTakeoverUi() {
    const hasTarget = Boolean(state.selected?.pid && state.selected?.windowId);
    if (state.takeover && (!state.expanded || !hasTarget)) {
      state.takeover = false;
      takeoverDragTracker?.cancel?.();
      clearTakeoverTimers();
    }
    el.shell?.classList?.toggle('is-takeover', Boolean(state.takeover && state.expanded));
    if (el.btnTakeover) {
      el.btnTakeover.classList.toggle('hidden', !state.expanded);
      el.btnTakeover.classList.toggle('active', Boolean(state.takeover));
      el.btnTakeover.classList.toggle('is-disabled', !hasTarget);
      el.btnTakeover.classList.toggle('is-busy', Boolean(state.takeoverBusy));
      el.btnTakeover.setAttribute?.('aria-pressed', state.takeover ? 'true' : 'false');
      el.btnTakeover.setAttribute?.('aria-disabled', !hasTarget ? 'true' : 'false');
    }
    if (el.takeoverGlyph && ICONS?.takeover && el.takeoverGlyph.innerHTML !== ICONS.takeover) {
      el.takeoverGlyph.innerHTML = ICONS.takeover;
    }
    syncNativeKeyInput();
    syncHandbackUi();
    updateHintText();
    refreshControlTips();
    scheduleHitRegionsSync();
  }

  function setTakeoverMode(nextActive, { silent = false } = {}) {
    const want = Boolean(nextActive);
    if (want) {
      if (!state.expanded) return false;
      if (!state.selected?.pid || !state.selected?.windowId) {
        if (!silent) {
          showMiniToast(tf('coop.takeover.toast_no_target', 'No target window selected'), { isError: true });
        }
        syncTakeoverUi();
        return false;
      }
    }
    const changed = state.takeover !== want;
    state.takeover = want;
    if (!want) {
      takeoverDragTracker?.cancel?.();
      clearTakeoverTimers();
    }
    syncTakeoverUi();
    if (changed && !silent) {
      showMiniToast(
        want
          ? tf('coop.takeover.toast_on', 'Takeover active (Esc to exit)')
          : tf('coop.takeover.toast_off', 'Exited takeover'),
      );
    }
    return state.takeover;
  }

  function applyCoopState(raw, { notifyReasonToast = false } = {}) {
    if (!raw || typeof raw !== 'object') return;
    const src = raw.coop && typeof raw.coop === 'object' ? raw.coop : raw;
    const wasPaused = Boolean(state.coop.paused);
    if (typeof src.paused === 'boolean') {
      state.coop.paused = src.paused;
    }
    if (src.reason !== undefined) {
      state.coop.reason = String(src.reason || '');
    }
    if (src.pausedAt !== undefined) {
      state.coop.pausedAt = Number(src.pausedAt || 0);
    }
    if (src.pendingGuardrail !== undefined) {
      state.coop.pendingGuardrail = src.pendingGuardrail && src.pendingGuardrail.id ? src.pendingGuardrail : null;
    }
    if (src.activeAnnotations !== undefined) {
      state.coop.activeAnnotations = src.activeAnnotations || null;
    }
    if (src.guidedStep !== undefined) {
      state.coop.guidedStep = src.guidedStep && src.guidedStep.id ? src.guidedStep : null;
    }
    if (src.watchdogAlert !== undefined) {
      state.coop.watchdogAlert = src.watchdogAlert && src.watchdogAlert.id ? src.watchdogAlert : null;
    }
    if (src.takeoverSummary !== undefined) {
      state.coop.takeoverSummary =
        src.takeoverSummary && Number(src.takeoverSummary.count || 0) > 0 ? src.takeoverSummary : null;
      if (!state.coop.takeoverSummary) {
        state.localTakeoverCount = 0;
      }
    }
    syncAgentPauseUi();
    syncGuardrailUi();
    syncGuidedStepUi();
    syncWatchdogUi();
    syncHandbackUi();
    if (notifyReasonToast && !wasPaused && state.coop.paused) {
      const r = String(state.coop.reason || '').toLowerCase();
      if (r === 'double_esc' || r === 'doubleesc' || r === 'esc') {
        showMiniToast(tf('coop.toast_paused_double_esc', 'Agent paused via Double-Esc'));
      } else if (r === 'mouse_override' || r === 'human_mouse_override' || r === 'humanmouseoverride') {
        showMiniToast(tf('coop.toast_paused_mouse', 'Physical mouse moved — Agent paused'));
      }
    }
  }

  const coopCtrl = COOP_CLIENT?.createCoopClient({
    apiFetch,
    state,
    isReadOnly: () => false,
    getConversationId: () => state.conversationId,
    applyCoopState,
    syncGuidedStep: syncGuidedStepUi,
    syncWatchdog: syncWatchdogUi,
    syncHandback: syncHandbackUi,
    syncGuardrail: syncGuardrailUi,
    syncAgentPause: syncAgentPauseUi,
    showToast: showMiniToast,
    formatMessage: tf,
    defaultErrorText: 'network_error',
    onHandbackCleared: () => {
      if (el.handbackNote) {
        el.handbackNote.value = '';
        el.handbackNote.blur?.();
      }
      setTakeoverMode(false, { silent: true });
      syncNativeKeyInput();
    },
    onResumeCleared: () => {
      if (el.pausedNote) el.pausedNote.value = '';
    },
  });

  async function triggerWatchdogTakeover() {
    if (state.watchdogBusy) return;
    const wd = state.coop.watchdogAlert;
    const wdId = wd?.id ? String(wd.id) : '';
    const wdPid = Number(wd?.pid || 0);
    let wdWid = Number(wd?.windowId || 0);
    if (wdPid > 0 && wdWid <= 0) {
      const match = (state.windows || []).find((w) => Number(w.pid) === wdPid && Number(w.windowId) > 0);
      if (match) wdWid = Number(match.windowId);
    }
    if (wdPid > 0 && wdWid > 0) {
      const changed = !state.selected || state.selected.pid !== wdPid || state.selected.windowId !== wdWid;
      state.selected = { pid: wdPid, windowId: wdWid };
      if (wd?.app) state.appName = String(wd.app);
      if (changed) {
        state.lastEtag = '';
        postNative({ action: 'setTarget', windowId: wdWid });
        syncFocusUi();
        updateLabel();
      }
    } else if (!state.selected && Array.isArray(state.windows) && state.windows[0]?.pid && state.windows[0]?.windowId) {
      const fallbackWin = state.windows[0];
      state.selected = { pid: Number(fallbackWin.pid), windowId: Number(fallbackWin.windowId) };
      state.appName = fallbackWin.appName || fallbackWin.title || state.appName;
      postNative({ action: 'setTarget', windowId: state.selected.windowId });
      syncFocusUi();
      updateLabel();
    }
    if (!state.expanded) {
      state.expanded = true;
      state.lastEtag = '';
      resetZoom();
      postNative({ action: 'setExpanded', expanded: true });
      syncExpandedUi();
      scheduleNextFrame(10);
    }
    setTakeoverMode(true);
    await coopCtrl?.commitWatchdogTakeover({ wdId });
  }

  async function handBackToAgent() {
    const note = String(el.handbackNote?.value || '').trim();
    return coopCtrl?.handBackToAgent({ note });
  }

  function triggerTakeoverRipple(vx, vy, { right = false } = {}) {
    if (!el.takeoverRipple) return;
    el.takeoverRipple.classList?.remove('active', 'right');
    el.takeoverRipple.style?.setProperty?.('--rx', `${vx}px`);
    el.takeoverRipple.style?.setProperty?.('--ry', `${vy}px`);
    if (right) el.takeoverRipple.classList?.add('right');
    void el.takeoverRipple.offsetWidth;
    el.takeoverRipple.classList?.add('active');
  }

  function mapPipClientPoint(clientX, clientY) {
    if (typeof SHARED?.mapClientPointToTarget !== 'function' || !el.viewport) return null;
    const rect = el.viewport.getBoundingClientRect?.();
    const selectedWin =
      (state.windows || []).find(
        (w) => state.selected && w.pid === state.selected.pid && w.windowId === state.selected.windowId,
      ) || null;
    const sourceSize =
      state.bitmap && state.bitmap.width > 16 && state.bitmap.height > 16
        ? { width: state.bitmap.width, height: state.bitmap.height }
        : state.cursorSourceSize?.width > 16 && state.cursorSourceSize?.height > 16
          ? state.cursorSourceSize
          : selectedWin?.bounds?.width > 16 && selectedWin?.bounds?.height > 16
            ? { width: selectedWin.bounds.width, height: selectedWin.bounds.height }
            : null;
    const targetBounds =
      selectedWin?.bounds?.width > 16 && selectedWin?.bounds?.height > 16
        ? selectedWin.bounds
        : state.cursorSourceSize?.width > 16 && state.cursorSourceSize?.height > 16
          ? state.cursorSourceSize
          : sourceSize;
    return SHARED.mapClientPointToTarget({
      clientX,
      clientY,
      viewportRect: rect,
      sourceSize,
      targetBounds,
      transform: {
        zoom: state.expanded ? state.zoom : 1,
        panX: state.expanded ? state.panX : 0,
        panY: state.expanded ? state.panY : 0,
      },
    });
  }

  async function sendTakeoverInput(inputPayload, ripplePt = null) {
    if (!state.selected?.pid || !state.selected?.windowId) {
      showMiniToast(tf('coop.takeover.toast_no_target', 'No target window selected'), { isError: true });
      return false;
    }
    if (ripplePt) {
      triggerTakeoverRipple(ripplePt.vx, ripplePt.vy, { right: inputPayload.action === 'right_click' });
    }
    state.takeoverBusy = true;
    syncTakeoverUi();
    try {
      const data = await COOP_CLIENT.postTakeoverInput(apiFetch, {
        pid: state.selected.pid,
        windowId: state.selected.windowId,
        inputPayload,
      });
      if (data?.coop) {
        applyCoopState(data.coop);
      } else if (data?.takeoverSummary) {
        applyCoopState({ takeoverSummary: data.takeoverSummary });
      } else {
        state.localTakeoverCount += 1;
        syncHandbackUi();
      }
      state.lastEtag = '';
      if (!state.nativeStream && !state.paused && !panelHidden) {
        scheduleNextFrame(35);
      }
      return true;
    } catch (err) {
      showMiniToast(tf('coop.takeover.toast_fail', 'Takeover failed: {err}', { err: err?.message || 'network_error' }), {
        isError: true,
      });
      return false;
    } finally {
      state.takeoverBusy = false;
      syncTakeoverUi();
    }
  }

  function toggleExpand() {
    setHoveredInteractive(null);
    state.expanded = !state.expanded;
    state.lastEtag = '';
    resetZoom();
    syncExpandedUi();
    scheduleHitRegionsSync({ delayed: true });
    updateMetaHud({ force: true });
    postNative({ action: 'setExpanded', expanded: state.expanded });
    scheduleNextFrame(10);
  }

  function togglePin() {
    state.pinned = !state.pinned;
    state.lastPinToggleAt = Date.now();
    syncPinnedUi();
    if (!postNative({ action: 'setPinned', pinned: state.pinned })) {
      void apiFetch('/api/pip/pin', {
        method: 'POST',
        body: JSON.stringify({ pinned: state.pinned }),
      }).catch(() => {});
    }
    showMiniToast(state.pinned ? t('pip.ui.toast_pinned') : t('pip.ui.toast_unpinned'));
  }

  async function moveSelectedWindow(destination, overrideTarget = null) {
    if (state.focusBusy) return;
    const pid = Number(overrideTarget?.pid ?? state.selected?.pid ?? 0);
    const windowId = Number(overrideTarget?.windowId ?? state.selected?.windowId ?? 0);
    if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(windowId) || windowId <= 0) {
      showMiniToast(t('pip.ui.toast_focus_none'));
      return;
    }
    const isMain = destination === 'main';
    const endpoint = isMain ? '/api/window/move-to-main' : '/api/window/move-to-display';
    const payload = isMain ? { pid, windowId, focus: true } : { pid, windowId };
    state.focusBusy = true;
    syncFocusUi();
    try {
      const result = await postApi(endpoint, payload, { requireOk: true });
      if (!result.ok) {
        showMiniToast(t('pip.ui.toast_focus_fail', { err: result.error }), { isError: true });
        return;
      }
      const nextInVirtual = !isMain;
      if (state.selected && state.selected.pid === pid && state.selected.windowId === windowId) {
        state.selectedInVirtualDisplay = nextInVirtual;
      }
      const cachedWin = (state.windows || []).find((w) => w.pid === pid && w.windowId === windowId);
      if (cachedWin) cachedWin.inVirtualDisplay = nextInVirtual;
      const app = cachedWin?.appName || state.appName || 'App';
      showMiniToast(
        isMain
          ? tf('pip.ui.toast_moved_main', 'Moved {app} to Main Display', { app })
          : tf('pip.ui.toast_moved_display', 'Moved {app} to Virtual Display', { app }),
      );
      void pollState();
    } finally {
      state.focusBusy = false;
      syncFocusUi();
    }
  }

  async function focusTargetApp() {
    if (state.focusBusy) return;
    if (!state.selected || !state.selected.pid) {
      showMiniToast(t('pip.ui.toast_focus_none'));
      return;
    }
    if (state.selectedInVirtualDisplay && state.selected.windowId) {
      await moveSelectedWindow('main', state.selected);
      return;
    }
    state.focusBusy = true;
    syncFocusUi();
    try {
      const payload = { pid: state.selected.pid };
      if (state.selected.windowId) payload.windowId = state.selected.windowId;
      const result = await postApi('/api/window/bring-to-front', payload, { requireOk: true });
      if (!result.ok) {
        showMiniToast(t('pip.ui.toast_focus_fail', { err: result.error }), { isError: true });
        return;
      }
      showMiniToast(t('pip.ui.toast_focus_ok', { app: state.appName || 'App' }));
    } finally {
      state.focusBusy = false;
      syncFocusUi();
    }
  }

  async function selectTargetWindow(pid, windowId) {
    const numPid = Number(pid);
    const numWid = Number(windowId);
    if (!Number.isInteger(numPid) || numPid <= 0 || !Number.isInteger(numWid) || numWid <= 0) return;
    const targetWin = (state.windows || []).find((w) => w.pid === numPid && w.windowId === numWid) || null;
    const switchedTarget =
      !state.selected || state.selected.pid !== numPid || state.selected.windowId !== numWid;
    if (switchedTarget) {
      hideAgentCursor({ resetSeq: true });
      setTakeoverMode(false, { silent: true });
      state.cursorSourceSize = null;
    }
    state.lastManualSelectAt = Date.now();
    state.selected = { pid: numPid, windowId: numWid };
    state.selectedInVirtualDisplay = Boolean(targetWin?.inVirtualDisplay);
    state.appName = targetWin?.appName || targetWin?.title || state.appName || 'Desktop';
    state.actionLabel = '';
    state.lastEtag = '';
    el.empty?.classList?.remove('is-error');
    if (!state.nativeStream && !state.bitmap && el.emptyText) {
      el.emptyText.textContent = t('pip.ui.connecting');
    }
    postNative({ action: 'setTarget', windowId: numWid });
    syncFocusUi();
    syncTopStatusUi();
    updateLabel();
    scheduleNextFrame(10);
    const result = await postApi('/api/pip/show', {
      pid: numPid,
      windowId: numWid,
      appName: targetWin?.appName || '',
      manual: true,
    });
    if (!result.ok) {
      showMiniToast(t('pip.ui.toast_focus_fail', { err: result.error }), { isError: true });
      return;
    }
    void pollState();
  }

  async function openSettingsPage() {
    const result = await postApi('/api/host/open-settings', {});
    if (!result.ok) {
      showMiniToast(t('pip.ui.toast_unlock_fail', { err: result.error }), { isError: true });
    }
  }

  function updateRecBadgeTimer() {
    if (!el.recTime) return;
    if (!state.recording.active) {
      el.recTime.textContent = SHARED.formatDurationMMSS(state.recording.durationMs || 0);
      return;
    }
    const elapsed =
      state.recording.startedAt > 0
        ? Math.max(0, Date.now() - state.recording.startedAt)
        : Math.max(0, state.recording.durationMs || 0);
    el.recTime.textContent = SHARED.formatDurationMMSS(elapsed);
  }

  function syncRecordingUi() {
    const active = Boolean(state.recording.active);
    const supported = Boolean(state.recordingSupported);
    const disabled = !active && !supported;
    el.shell?.classList?.toggle('is-recording', active);
    el.btnRecord?.classList?.toggle('is-recording', active);
    el.btnRecord?.classList?.toggle('is-busy', Boolean(state.recordingBusy));
    el.btnRecord?.classList?.toggle('is-disabled', disabled);
    el.btnRecord?.setAttribute?.('aria-disabled', disabled || state.recordingBusy ? 'true' : 'false');
    if (el.recordGlyph) {
      const desiredSvg = active
        ? ICONS?.stopRecord || FALLBACK_STOP_RECORD_SVG
        : ICONS?.record || FALLBACK_RECORD_SVG;
      if (el.recordGlyph.innerHTML !== desiredSvg) {
        el.recordGlyph.innerHTML = desiredSvg;
      }
    }
    if (el.recBadge) {
      el.recBadge.classList.toggle('hidden', !active);
    }
    if (active) {
      updateRecBadgeTimer();
      if (!recTickTimer) {
        recTickTimer = setInterval(updateRecBadgeTimer, 500);
      }
    } else if (recTickTimer) {
      clearInterval(recTickTimer);
      recTickTimer = null;
    }
    refreshControlTips();
    scheduleHitRegionsSync();
  }

  function applyRecordingState(rec, { silent = false } = {}) {
    if (!rec || typeof rec !== 'object') return;
    if (typeof rec.supported === 'boolean') {
      state.recordingSupported = rec.supported;
    }
    const wasActive = state.recording.active;
    const nextActive = Boolean(rec.active);
    const nextError = rec.error ? String(rec.error) : null;
    state.recording = {
      active: nextActive,
      outputPath: String(rec.outputPath || ''),
      startedAt: Number(rec.startedAt || 0),
      durationMs: Number(rec.durationMs || 0),
      frameCount: Number(rec.frameCount || 0),
      bytes: Number(rec.bytes || 0),
      error: nextError,
    };
    syncRecordingUi();
    if (!silent && wasActive && !nextActive && nextError) {
      const errSig = `${state.recording.startedAt}:${nextError}`;
      if (errSig !== lastSurfacedRecError) {
        lastSurfacedRecError = errSig;
        showMiniToast(tf('pip.ui.toast_rec_fail', 'Recording failed: {err}', { err: nextError }), { isError: true });
      }
    }
  }

  async function revealRecordingInFinder(outputPath) {
    const cleanPath = String(outputPath || '').trim();
    if (!cleanPath) return;
    try {
      const result = await SHARED.revealRecordingFile(apiFetch, cleanPath);
      if (!result.ok) {
        showMiniToast(tf('pip.ui.toast_rec_fail', 'Recording failed: {err}', { err: result.error }), { isError: true });
        return;
      }
      hideMiniToast();
    } catch (err) {
      showMiniToast(tf('pip.ui.toast_rec_fail', 'Recording failed: {err}', { err: err?.message || 'network_error' }), {
        isError: true,
      });
    }
  }

  async function toggleRecording() {
    if (state.recordingBusy) return;
    if (!state.recording.active && !state.recordingSupported) {
      showMiniToast(tf('aux.rec_macos_only', 'macOS 12.3+ only'), { isError: true });
      return;
    }
    const stopping = state.recording.active;
    state.recordingBusy = true;
    syncRecordingUi();
    try {
      const payload = stopping
        ? {}
        : {
            ...(state.selected?.pid ? { pid: state.selected.pid } : {}),
            ...(state.selected?.windowId ? { windowId: state.selected.windowId } : {}),
            ...(state.appName ? { appName: state.appName } : {}),
          };
      const result = await SHARED.requestRecordingToggle(apiFetch, { starting: !stopping, payload });
      if (!result.ok) {
        showMiniToast(tf('pip.ui.toast_rec_fail', 'Recording failed: {err}', { err: result.error }), { isError: true });
        return;
      }
      const rec = result.recording;
      applyRecordingState(rec, { silent: true });
      if (stopping) {
        if (rec.error) {
          showMiniToast(tf('pip.ui.toast_rec_fail', 'Recording failed: {err}', { err: rec.error }), { isError: true });
        } else {
          const savedPath = String(rec.outputPath || '').trim();
          showMiniToast(tf('pip.ui.toast_rec_stopped', 'Recording saved'), {
            actionLabel: savedPath ? tf('pip.ui.btn_reveal_finder', 'Reveal in Finder') : '',
            onAction: savedPath ? () => revealRecordingInFinder(savedPath) : null,
          });
        }
      } else {
        showMiniToast(tf('pip.ui.toast_rec_started', 'Recording started'));
      }
    } catch (err) {
      showMiniToast(tf('pip.ui.toast_rec_fail', 'Recording failed: {err}', { err: err?.message || 'network_error' }), {
        isError: true,
      });
    } finally {
      state.recordingBusy = false;
      syncRecordingUi();
    }
  }

  async function exportCanvasPngBlob() {
    if (state.nativeStream || !state.bitmap) return null;
    try {
      if (typeof document.createElement === 'function' && state.bitmap.width >= 2 && state.bitmap.height >= 2) {
        const off = document.createElement('canvas');
        off.width = state.bitmap.width;
        off.height = state.bitmap.height;
        const ctx = off.getContext?.('2d');
        if (ctx && typeof off.toBlob === 'function') {
          ctx.drawImage(state.bitmap, 0, 0);
          return await new Promise((resolve) => off.toBlob((blob) => resolve(blob || null), 'image/png'));
        }
      }
    } catch {
      // Fall back to viewport canvas below.
    }
    if (!el.canvas || el.canvas.width < 2 || el.canvas.height < 2) {
      return null;
    }
    return new Promise((resolve) => {
      try {
        el.canvas.toBlob((blob) => resolve(blob || null), 'image/png');
      } catch {
        resolve(null);
      }
    });
  }

  async function copySnapshotToClipboard() {
    if (state.snapBusy || !state.selected) return;
    state.snapBusy = true;
    try {
      const status = await SHARED.copyWindowSnapshot({
        apiFetch,
        platform: BOOT.platform,
        isViewer: false,
        paused: false,
        selected: state.selected,
        dim: state.expandedDim,
        hasFrame: Boolean(!state.nativeStream && state.bitmap),
        exportFallbackPngBlob: exportCanvasPngBlob,
      });
      showMiniToast(status === 'ok' ? t('pip.ui.toast_copied') : t('pip.ui.toast_copy_fail'));
    } catch {
      showMiniToast(t('pip.ui.toast_copy_fail'));
    } finally {
      state.snapBusy = false;
    }
  }

  function closePip() {
    setTakeoverMode(false, { silent: true });
    if (isLocalInputFocused()) document.activeElement?.blur?.();
    disableNativeKeyInput();
    if (!postNative({ action: 'close' })) {
      window.close();
    }
  }

  function handlePanelHidden() {
    clearTimeout(frameTimer);
    clearActionPeek();
    hideAgentCursor();
    setTakeoverMode(false, { silent: true });
    if (isLocalInputFocused()) document.activeElement?.blur?.();
    disableNativeKeyInput();
    if (frameAbort) frameAbort.abort();
    closeSse();
  }

  function handlePanelShown() {
    if (!sseSource && !unloaded) connectSse();
    void pollState();
    scheduleHitRegionsSync({ delayed: true });
    if (!state.nativeStream && !state.paused) {
      state.lastEtag = '';
      scheduleNextFrame(15);
    }
  }

  function handlePanelRefresh() {
    if (!sseSource && !unloaded) connectSse();
    syncSettings().then(() => pollState()).then(() => {
      if (!panelHidden && !state.nativeStream && !state.paused) scheduleNextFrame(15);
    });
  }

  async function syncSettings() {
    try {
      const res = await apiFetch('/api/settings?compact=1');
      if (!res.ok) return;
      const data = await res.json().catch(() => null);
      const s = data?.settings;
      if (!s) return;
      if (typeof data.hostLanguage === 'string') {
        I18N?.setHostLang(data.hostLanguage);
      }
      if (s.language && I18N && s.language !== I18N.pref) {
        I18N.setLang(s.language);
      }
      if (s.defaultFps === 'auto' || Number(s.defaultFps) === 0) {
        state.fpsMode = 'auto';
        state.fps = 30;
      } else {
        state.fpsMode = 'manual';
        state.fps = Math.max(1, Math.min(60, Number(s.defaultFps) || 30));
        state.effectiveFps = state.fps;
      }
      state.streamFormat = s.streamFormat || 'jpeg';
      state.jpegQuality = Number(s.jpegQuality) || 82;
      state.compactDim = Math.max(360, Number(s.compactDimension) || 680);
      state.expandedDim = Number(s.expandedDimension) || 1600;
      state.virtualCursorEnabled = s.pipVirtualCursor !== false;
      state.lastEtag = '';
      if (!state.virtualCursorEnabled) hideAgentCursor();
    } catch {
      // Keep defaults.
    }
  }

  async function pollState() {
    const startedAt = Date.now();
    try {
      const res = await apiFetch('/api/state');
      if (!res.ok) return;
      const data = await res.json().catch(() => ({}));
      if (!data.ok) return;
      if (data.coop && typeof data.coop === 'object') {
        applyCoopState(data.coop);
      }
      if (typeof data.hostLanguage === 'string') {
        I18N?.setHostLang(data.hostLanguage);
      }
      if (data.language && I18N && data.language !== I18N.pref) {
        I18N.setLang(data.language);
      }

      const pipSt = data.pip || {};
      const recSt = data.recording || pipSt.recording || null;
      if (recSt && typeof recSt === 'object') {
        applyRecordingState(recSt);
      }
      if (typeof pipSt.virtualCursorEnabled === 'boolean') {
        state.virtualCursorEnabled = pipSt.virtualCursorEnabled;
        if (!state.virtualCursorEnabled) hideAgentCursor();
      }
      if (typeof pipSt.nativeScreenCaptureAccess === 'boolean') {
        state.nativeScreenAccess = pipSt.nativeScreenCaptureAccess;
        syncUnlockGpuButton();
      }
      if (
        typeof pipSt.pinned === 'boolean' &&
        pipSt.pinned !== state.pinned &&
        startedAt > state.lastPinToggleAt + 500
      ) {
        state.pinned = pipSt.pinned;
        syncPinnedUi();
      }
      state.actionLabel =
        (I18N && (pipSt.actionTool || pipSt.actionEnded)
          ? I18N.formatActionLabel(pipSt.actionTool, pipSt.actionApp, pipSt.actionEnded)
          : pipSt.actionLabel) || '';

      const windows = Array.isArray(data.windows) ? data.windows : [];
      const prevWinCount = state.windows.length;
      state.windows = windows;
      const activeT = pipSt.activeTarget;
      const ignoreStaleActiveTarget = startedAt < state.lastManualSelectAt + 1200;
      let preferred = null;
      if (ignoreStaleActiveTarget && state.selected) {
        preferred =
          windows.find((w) => w.pid === state.selected.pid && w.windowId === state.selected.windowId) ||
          { pid: state.selected.pid, windowId: state.selected.windowId, appName: state.appName, inVirtualDisplay: state.selectedInVirtualDisplay };
      }
      if (!preferred && activeT && activeT.pid) {
        preferred =
          (activeT.windowId && windows.find((w) => w.pid === activeT.pid && w.windowId === activeT.windowId)) ||
          windows.find((w) => w.pid === activeT.pid) ||
          (activeT.windowId
            ? { pid: activeT.pid, windowId: activeT.windowId, appName: activeT.appName || '', inVirtualDisplay: false }
            : null);
      }
      if (!preferred) {
        preferred =
          (state.selected && windows.find((w) => w.pid === state.selected.pid && w.windowId === state.selected.windowId)) ||
          (data.recommendedTarget &&
            windows.find(
              (w) => w.pid === data.recommendedTarget.pid && w.windowId === data.recommendedTarget.windowId,
            )) ||
          windows[0] ||
          null;
      }

      if (preferred) {
        const hadPrev = Boolean(state.selected);
        const changed =
          !state.selected ||
          state.selected.pid !== preferred.pid ||
          state.selected.windowId !== preferred.windowId;
        if (changed) {
          if (hadPrev) {
            hideAgentCursor({ resetSeq: true });
            setTakeoverMode(false, { silent: true });
            state.cursorSourceSize = null;
          }
          state.selected = { pid: preferred.pid, windowId: preferred.windowId };
          state.lastEtag = '';
          el.empty?.classList?.remove('is-error');
          if (!state.nativeStream && !state.bitmap && el.emptyText) {
            el.emptyText.textContent = t('pip.ui.connecting');
          }
          if (preferred.windowId) {
            postNative({ action: 'setTarget', windowId: preferred.windowId });
          }
          scheduleNextFrame(10);
        }
        state.selectedInVirtualDisplay = Boolean(preferred.inVirtualDisplay);
        state.appName = preferred.appName || preferred.title || 'Desktop';
        const matchesPipTarget =
          !activeT ||
          !activeT.pid ||
          (Number(activeT.pid) === Number(state.selected.pid) &&
            (!activeT.windowId || Number(activeT.windowId) === Number(state.selected.windowId)));
        if (matchesPipTarget && pipSt.activeTargetBounds?.width > 16 && pipSt.activeTargetBounds?.height > 16) {
          state.cursorSourceSize = {
            width: pipSt.activeTargetBounds.width,
            height: pipSt.activeTargetBounds.height,
          };
        }
        if (matchesPipTarget && pipSt.cursor && state.virtualCursorEnabled) {
          applyAgentCursorEvent(pipSt.cursor);
        }
      } else {
        if (state.selected) {
          hideAgentCursor({ resetSeq: true });
          state.cursorSourceSize = null;
        }
        state.selected = null;
        state.selectedInVirtualDisplay = false;
        state.appName = '';
        if (el.empty) {
          el.empty.classList.remove('is-error');
          el.empty.classList.remove('hidden');
        }
        if (el.emptyText) el.emptyText.textContent = t('pip.ui.waiting');
        setDot('');
      }
      syncFocusUi();
      syncTakeoverUi();
      syncTopStatusUi();
      updateLabel();
      if (windows.length !== prevWinCount) {
        scheduleHitRegionsSync();
      }
    } catch {
      // Retry on next poll.
    }
  }

  function scheduleNextFrame(delayMs = null) {
    clearTimeout(frameTimer);
    if (state.nativeStream || panelHidden || state.paused) return;
    const ms = delayMs !== null ? Math.max(0, Math.round(delayMs)) : Math.max(16, Math.round(1000 / state.effectiveFps));
    frameTimer = setTimeout(fetchFrame, ms);
  }

  async function fetchFrame() {
    if (state.nativeStream || panelHidden) return;
    if (state.paused) {
      setDot('paused');
      return;
    }
    if (!state.selected) {
      scheduleNextFrame(600);
      return;
    }

    if (frameAbort) frameAbort.abort();
    const controller = new AbortController();
    frameAbort = controller;

    const { pid, windowId } = state.selected;
    const dim = state.expanded ? state.expandedDim : Math.min(state.compactDim, 480);
    const quality = state.expanded ? state.jpegQuality : Math.min(state.jpegQuality, 76);
    const headers = {};
    if (state.lastEtag) headers['If-None-Match'] = state.lastEtag;
    const startedAt = performance.now();

    try {
      const res = await apiFetch(
        `/api/frame?pid=${pid}&window_id=${windowId}&dim=${dim}&format=${state.streamFormat}&quality=${quality}`,
        { headers, signal: controller.signal },
      );

      if (state.nativeStream || panelHidden || state.paused || frameAbort !== controller) return;

      if (res.status === 404) {
        state.lastEtag = '';
        await pollState();
        scheduleNextFrame(250);
        return;
      }

      const elapsed = performance.now() - startedAt;
      state.ewmaLatencyMs = state.ewmaLatencyMs ? state.ewmaLatencyMs * 0.78 + elapsed * 0.22 : elapsed;
      if (res.status === 304) {
        state.consecutive304 += 1;
        setDot('live');
        const nextDelay = SHARED.computeAdaptiveDelay(state, elapsed, true);
        updateMetaHud({ idle: state.consecutive304 >= 3 });
        scheduleNextFrame(nextDelay);
        return;
      }

      if (!res.ok) {
        setDot('error');
        if (!state.bitmap && el.empty && el.emptyText) {
          el.empty.classList.add('is-error');
          el.empty.classList.remove('hidden');
          el.emptyText.textContent = res.status === 403 ? t('pip.ui.perm_error') : t('pip.ui.frame_error');
        }
        scheduleNextFrame(900);
        return;
      }

      state.consecutive304 = 0;
      const etag = res.headers.get('ETag') || '';
      const blob = await res.blob();
      const bmp = await createImageBitmap(blob);
      if (state.nativeStream || state.paused || panelHidden || frameAbort !== controller) {
        bmp.close?.();
        return;
      }
      if (state.bitmap && typeof state.bitmap.close === 'function') {
        state.bitmap.close();
      }
      state.bitmap = bmp;
      state.lastEtag = etag;
      if (el.empty) {
        el.empty.classList.remove('is-error');
        el.empty.classList.add('hidden');
      }
      setDot('live');
      hudMeter.recordFrame();
      const totalElapsed = performance.now() - startedAt;
      const nextDelay = SHARED.computeAdaptiveDelay(state, totalElapsed, false);
      updateMetaHud({ idle: false });
      scheduleRender();
      scheduleNextFrame(nextDelay);
      return;
    } catch (err) {
      if (err?.name === 'AbortError' || frameAbort !== controller) return;
      setDot('error');
      if (!state.bitmap && el.empty && el.emptyText) {
        el.empty.classList.add('is-error');
        el.empty.classList.remove('hidden');
        el.emptyText.textContent = t('pip.ui.frame_error');
      }
    }

    scheduleNextFrame();
  }

  function wire() {
    const stopProp = (ev) => ev.stopPropagation();
    const onClick = (node, fn) => {
      node?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        fn(ev);
      });
    };
    const bindNoteKeys = (node, onEnter) => {
      node?.addEventListener('keydown', (ev) => {
        ev.stopPropagation();
        if (ev.key === 'Enter') {
          ev.preventDefault();
          onEnter();
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          node?.blur?.();
          syncNativeKeyInput();
        }
      });
    };
    const disarmEmergencyStop = () => {
      state.stopArmed = false;
      el.btnStop?.classList.remove('armed');
      el.shell?.classList.remove('controls-pinned');
      if (el.stopGlyph) el.stopGlyph.innerHTML = ICONS.stop;
      refreshControlTips();
      scheduleHitRegionsSync();
    };

    el.topStatus?.addEventListener('pointerdown', stopProp);
    el.topStatus?.addEventListener('dblclick', stopProp);
    onClick(el.topStatus, openWindowSwitcherMenu);

    el.shell?.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (state.takeover && state.expanded) {
        const pt = mapPipClientPoint(ev.clientX, ev.clientY);
        if (pt) {
          void sendTakeoverInput({ action: 'right_click', nx: pt.nx, ny: pt.ny }, pt);
        }
        return;
      }
      openContextMenu();
    });

    onClick(el.btnUnlockGpu, async () => {
      const result = await postApi('/api/permissions/screen-recording', {});
      if (!result.ok) {
        showMiniToast(t('pip.ui.toast_unlock_fail', { err: result.error }), { isError: true });
        return;
      }
      showMiniToast(t('pip.ui.toast_unlock_ok'));
    });

    onClick(el.btnPin, togglePin);
    onClick(el.btnSnap, () => void copySnapshotToClipboard());
    onClick(el.btnFocus, () => void focusTargetApp());
    onClick(el.btnExpand, toggleExpand);
    onClick(el.btnTakeover, () => setTakeoverMode(!state.takeover));
    onClick(el.btnAgentPause, () => {
      if (state.coop.paused) {
        void coopCtrl?.resumeAgentExecution({ note: el.pausedNote?.value || '' });
      } else {
        void coopCtrl?.pauseAgentExecution('manual');
      }
    });

    for (const overlayEl of [
      el.guardrailCapsule,
      el.guidedCapsule,
      el.watchdogCapsule,
      el.pausedBar,
      el.handbackBar,
    ]) {
      overlayEl?.addEventListener('pointerdown', stopProp);
      overlayEl?.addEventListener('dblclick', stopProp);
      overlayEl?.addEventListener('click', stopProp);
    }
    onClick(el.btnGrOnce, () => void coopCtrl?.resolveGuardrailDecision('allow_once'));
    onClick(el.btnGrSession, () => void coopCtrl?.resolveGuardrailDecision('allow_session'));
    onClick(el.btnGrDeny, () => void coopCtrl?.resolveGuardrailDecision('deny'));
    onClick(el.btnGuidedNext, () => void coopCtrl?.resolveGuidedStep('next'));
    onClick(el.btnGuidedSkip, () => void coopCtrl?.resolveGuidedStep('skip'));
    onClick(el.btnGuidedCancel, () => void coopCtrl?.resolveGuidedStep('cancel'));
    onClick(el.btnWdTakeover, () => void triggerWatchdogTakeover());
    onClick(el.btnWdPause, () => void coopCtrl?.pauseAgentExecution('manual'));
    onClick(el.btnWdDismiss, () => void coopCtrl?.dismissWatchdogAlert());
    onClick(el.btnHandback, () => void handBackToAgent());
    onClick(el.btnPausedResume, () => void coopCtrl?.resumeAgentExecution({ note: el.pausedNote?.value || '' }));
    onClick(el.btnPausedAbort, () => void coopCtrl?.resumeAgentExecution({ abort: true }));

    nativeBridge.wireFocusListeners();

    bindNoteKeys(el.pausedNote, () => void coopCtrl?.resumeAgentExecution({ note: el.pausedNote?.value || '' }));
    bindNoteKeys(el.handbackNote, () => void handBackToAgent());

    onClick(el.zoomBadge, resetZoom);
    onClick(el.btnPause, () => applyPausedState(!state.paused));
    onClick(el.btnRecord, () => void toggleRecording());

    el.recBadge?.addEventListener('pointerdown', stopProp);
    el.recBadge?.addEventListener('dblclick', stopProp);
    onClick(el.recBadge, () => void toggleRecording());
    onClick(el.btnClose, closePip);

    onClick(el.btnStop, async () => {
      if (!state.stopArmed) {
        state.stopArmed = true;
        el.btnStop.classList.add('armed');
        el.shell?.classList.add('controls-pinned');
        if (el.stopGlyph) el.stopGlyph.textContent = t('pip.ui.stop_confirm');
        refreshControlTips();
        scheduleHitRegionsSync();
        clearTimeout(state.stopTimer);
        state.stopTimer = setTimeout(disarmEmergencyStop, 3500);
        return;
      }
      clearTimeout(state.stopTimer);
      disarmEmergencyStop();
      const result = await postApi('/api/revoke', {});
      if (!result.ok) {
        showMiniToast(t('pip.ui.toast_stop_fail', { err: result.error }), { isError: true });
        return;
      }
      state.actionLabel = t('pip.ui.stopped');
      updateLabel();
    });

    if (typeof SHARED?.createTakeoverDragTracker === 'function' && el.viewport) {
      takeoverDragTracker = SHARED.createTakeoverDragTracker({
        layerEl: el.viewport,
        mapPoint: mapPipClientPoint,
        isEnabled: () => Boolean(state.takeover && state.expanded),
        onClick(pt) {
          clearTimeout(takeoverClickTimer);
          takeoverClickTimer = setTimeout(() => {
            takeoverClickTimer = null;
            void sendTakeoverInput({ action: 'click', nx: pt.nx, ny: pt.ny }, pt);
          }, 180);
        },
        onDrag(drag) {
          clearTimeout(takeoverClickTimer);
          takeoverClickTimer = null;
          const payload = {
            action: 'drag',
            fromNx: drag.fromNx,
            fromNy: drag.fromNy,
            toNx: drag.toNx,
            toNy: drag.toNy,
            durationMs: drag.durationMs,
          };
          if (Array.isArray(drag.modifiers) && drag.modifiers.length > 0) {
            payload.modifiers = drag.modifiers;
          }
          void sendTakeoverInput(payload, drag.toPt);
        },
      });
    }

    el.viewport?.addEventListener('click', (ev) => {
      if (!state.takeover || !state.expanded) return;
      if (takeoverDragTracker?.wasRecentlyHandled?.()) return;
      if (ev.button !== undefined && ev.button !== 0) return;
      const pt = mapPipClientPoint(ev.clientX, ev.clientY);
      if (!pt) return;
      if (Number(ev.detail || 1) >= 2) {
        clearTimeout(takeoverClickTimer);
        takeoverClickTimer = null;
        return;
      }
      clearTimeout(takeoverClickTimer);
      takeoverClickTimer = setTimeout(() => {
        takeoverClickTimer = null;
        void sendTakeoverInput({ action: 'click', nx: pt.nx, ny: pt.ny }, pt);
      }, 180);
    });

    el.viewport?.addEventListener('dblclick', (ev) => {
      if (state.takeover && state.expanded) {
        takeoverDragTracker?.cancel?.();
        clearTimeout(takeoverClickTimer);
        takeoverClickTimer = null;
        const pt = mapPipClientPoint(ev.clientX, ev.clientY);
        if (pt) {
          void sendTakeoverInput({ action: 'double_click', nx: pt.nx, ny: pt.ny }, pt);
        }
        return;
      }
      if (state.expanded && state.zoom > 1.02) {
        resetZoom();
      } else {
        toggleExpand();
      }
    });

    // Cursor-pivot wheel zoom in expanded PiP mode (or scroll forwarding in Takeover mode)
    el.viewport?.addEventListener(
      'wheel',
      (ev) => {
        if (!state.expanded) return;
        ev.preventDefault();
        if (state.takeover) {
          const pt = mapPipClientPoint(ev.clientX, ev.clientY);
          if (!pt) return;
          const dx = Math.round(Number(ev.deltaX || 0));
          const dy = Math.round(Number(ev.deltaY || 0));
          if (!pendingTakeoverWheel) {
            pendingTakeoverWheel = { nx: pt.nx, ny: pt.ny, dx, dy };
          } else {
            pendingTakeoverWheel.nx = pt.nx;
            pendingTakeoverWheel.ny = pt.ny;
            pendingTakeoverWheel.dx += dx;
            pendingTakeoverWheel.dy += dy;
          }
          if (!takeoverWheelTimer) {
            takeoverWheelTimer = setTimeout(() => {
              takeoverWheelTimer = null;
              const batch = pendingTakeoverWheel;
              pendingTakeoverWheel = null;
              if (batch && (batch.dx !== 0 || batch.dy !== 0)) {
                void sendTakeoverInput({
                  action: 'scroll',
                  nx: batch.nx,
                  ny: batch.ny,
                  dx: batch.dx,
                  dy: batch.dy,
                });
              }
            }, 70);
          }
          return;
        }
        const factor = ev.deltaY < 0 ? 1.15 : 1 / 1.15;
        const nextZoom = Math.max(1, Math.min(4.5, state.zoom * factor));
        if (nextZoom <= 1.02) {
          resetZoom();
          return;
        }
        const rect = el.viewport.getBoundingClientRect();
        const cx = ev.clientX - rect.left - rect.width / 2;
        const cy = ev.clientY - rect.top - rect.height / 2;
        const ratio = nextZoom / state.zoom;
        state.panX = cx - (cx - state.panX) * ratio;
        state.panY = cy - (cy - state.panY) * ratio;
        state.zoom = nextZoom;
        clampPan();
        syncZoomBadge();
        scheduleRender();
      },
      { passive: false },
    );

    nativeBridge.wirePointerGestures();

    window.addEventListener('keydown', (ev) => {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (ev.key === 'Escape') {
        if (state.takeover) {
          ev.preventDefault?.();
          setTakeoverMode(false);
          return;
        }
        if (state.expanded) toggleExpand();
        else closePip();
        return;
      }
      if (state.takeover && state.expanded && typeof SHARED?.mapKeyboardEventToTakeover === 'function') {
        const mapped = SHARED.mapKeyboardEventToTakeover(ev);
        if (mapped) {
          ev.preventDefault?.();
          void sendTakeoverInput(mapped);
        }
      }
    });

    if (typeof ResizeObserver === 'function' && el.viewport) {
      new ResizeObserver(() => {
        scheduleRender();
        scheduleHitRegionsSync({ delayed: true });
      }).observe(el.viewport);
    }
    window.addEventListener('resize', () => {
      scheduleRender();
      scheduleHitRegionsSync({ delayed: true });
    });
  }

  function closeSse() {
    clearTimeout(sseReconnectTimer);
    sseReconnectTimer = null;
    sseConnected = false;
    if (sseSource) {
      try {
        sseSource.close?.();
      } catch {
        // Ignore close failures in test sandboxes.
      }
      sseSource = null;
    }
  }

  function scheduleSseReconnect() {
    if (unloaded || panelHidden || sseReconnectTimer || typeof EventSource !== 'function') return;
    const waitMs = sseRetryMs;
    sseRetryMs = Math.min(15_000, Math.round(sseRetryMs * 1.7));
    sseReconnectTimer = setTimeout(() => {
      sseReconnectTimer = null;
      connectSse();
    }, waitMs);
  }

  function connectSse() {
    if (unloaded || panelHidden || typeof EventSource !== 'function') return;
    closeSse();
    const url = TOKEN ? `/api/events?token=${encodeURIComponent(TOKEN)}` : '/api/events';
    let es = null;
    try {
      es = new EventSource(url);
    } catch {
      scheduleSseReconnect();
      return;
    }
    sseSource = es;

    const markConnected = () => {
      if (sseSource !== es) return;
      sseConnected = true;
      sseRetryMs = 1500;
    };

    es.addEventListener?.('open', markConnected);
    es.addEventListener?.('connected', (ev) => {
      markConnected();
      const payload = COOP_CLIENT.parseSseData(ev);
      if (typeof payload?.pip?.activeConversationId === 'string') {
        state.conversationId = payload.pip.activeConversationId.trim();
      }
      if (payload?.coop && typeof payload.coop === 'object') {
        applyCoopState(payload.coop);
      }
    });

    es.addEventListener?.('coop', (ev) => {
      if (sseSource !== es) return;
      const payload = COOP_CLIENT.parseSseData(ev);
      if (payload) applyCoopState(payload, { notifyReasonToast: true });
    });

    es.addEventListener?.('guardrail', (ev) => {
      if (sseSource !== es) return;
      const payload = COOP_CLIENT.parseSseData(ev);
      if (payload) coopCtrl?.applyGuardrailEvent(payload);
    });

    es.addEventListener?.('annotations', (ev) => {
      if (sseSource !== es) return;
      const payload = COOP_CLIENT.parseSseData(ev);
      if (payload) state.coop.activeAnnotations = payload;
    });

    es.addEventListener?.('recording', (ev) => {
      if (sseSource !== es) return;
      const payload = COOP_CLIENT.parseSseData(ev);
      if (payload) applyRecordingState(payload);
    });

    es.addEventListener?.('cursor', (ev) => {
      if (sseSource !== es) return;
      const payload = COOP_CLIENT.parseSseData(ev);
      if (!payload || typeof payload !== 'object' || !state.virtualCursorEnabled) return;
      const envPid = Number(payload.pid || 0);
      const envWid = Number(payload.windowId || 0);
      if (envPid > 0 || envWid > 0) {
        if (!state.selected) return;
        if (envPid > 0 && envPid !== Number(state.selected.pid)) return;
        if (envWid > 0 && envWid !== Number(state.selected.windowId)) return;
      }
      const cursorData = payload.cursor && typeof payload.cursor === 'object' ? payload.cursor : payload;
      applyAgentCursorEvent(cursorData);
    });

    es.addEventListener?.('pip', (ev) => {
      if (sseSource !== es) return;
      const payload = COOP_CLIENT.parseSseData(ev);
      if (!payload || typeof payload !== 'object') return;
      if (typeof payload.activeConversationId === 'string') {
        state.conversationId = payload.activeConversationId.trim();
      }
      if (typeof payload.virtualCursorEnabled === 'boolean') {
        state.virtualCursorEnabled = payload.virtualCursorEnabled;
        if (!state.virtualCursorEnabled) hideAgentCursor();
      }
      if (typeof payload.nativeScreenCaptureAccess === 'boolean') {
        state.nativeScreenAccess = payload.nativeScreenCaptureAccess;
        syncUnlockGpuButton();
      }
      if (typeof payload.pinned === 'boolean' && payload.pinned !== state.pinned && Date.now() > state.lastPinToggleAt + 500) {
        state.pinned = payload.pinned;
        syncPinnedUi();
      }
      if (payload.recording && typeof payload.recording === 'object') {
        applyRecordingState(payload.recording);
      }
      if (payload.actionTool || payload.actionEnded || typeof payload.actionLabel === 'string') {
        state.actionLabel =
          (I18N && (payload.actionTool || payload.actionEnded)
            ? I18N.formatActionLabel(payload.actionTool, payload.actionApp, payload.actionEnded)
            : payload.actionLabel) || '';
        updateLabel();
      }
      if (payload.activeTarget && (!state.selected || state.selected.pid !== payload.activeTarget.pid || state.selected.windowId !== payload.activeTarget.windowId)) {
        if (!panelHidden) void pollState();
      }
    });

    es.addEventListener?.('state-hint', (ev) => {
      if (sseSource !== es || unloaded) return;
      const payload = COOP_CLIENT.parseSseData(ev);
      const reason = typeof payload?.reason === 'string' ? payload.reason : '';
      if (reason === 'settings_updated' || reason === 'settings_reset') {
        void syncSettings();
      }
      if (panelHidden) return;
      void pollState();
    });

    es.addEventListener?.('error', () => {
      if (sseSource !== es) return;
      closeSse();
      scheduleSseReconnect();
    });
  }

  function cleanupOnUnload() {
    unloaded = true;
    closeSse();
    disableNativeKeyInput();
    nativeBridge.clearPendingTimers();
    clearActionPeek();
    toastCtrl.hide();
    takeoverDragTracker?.destroy?.();
    takeoverDragTracker = null;
    virtualCursor?.destroy?.();
    clearTimeout(frameTimer);
    clearTimeout(state.stopTimer);
    clearTakeoverTimers();
    if (guardrailTickTimer) {
      clearInterval(guardrailTickTimer);
      guardrailTickTimer = null;
    }
    if (recTickTimer) {
      clearInterval(recTickTimer);
      recTickTimer = null;
    }
    if (pollIntervalTimer) {
      clearInterval(pollIntervalTimer);
      pollIntervalTimer = null;
    }
    if (frameAbort) {
      try {
        frameAbort.abort();
      } catch {
        // Ignore abort errors on unload.
      }
    }
  }

  function syncAllUi() {
    syncExpandedUi();
    syncPinnedUi();
    syncFocusUi();
    syncTakeoverUi();
    syncAgentPauseUi();
    syncGuardrailUi();
    syncGuidedStepUi();
    syncWatchdogUi();
    syncHandbackUi();
    syncTopStatusUi();
    syncRecordingUi();
  }

  I18N?.applyDom();
  applyGhostMode(state.ghostMode, { notifyNative: false });
  syncAllUi();
  I18N?.onChange(() => {
    syncAllUi();
    updateLabel();
  });
  wire();
  window.addEventListener?.('beforeunload', cleanupOnUnload);
  connectSse();
  syncSettings().then(() => pollState()).then(() => scheduleNextFrame(15));
  pollIntervalTimer = setInterval(() => {
    if (panelHidden || unloaded) return;
    pollTickCount += 1;
    if (sseConnected && pollTickCount % 4 !== 0) return;
    pollState();
  }, 1600);
})();

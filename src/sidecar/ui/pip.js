// Ultra-clean Codex-style Floating PiP frontend controller (`src/sidecar/ui/pip.js`).
// Classic IIFE (zero ES module imports) so it runs identically in WKWebView, Electron, and Chromium.
(function () {
  const BOOT = window.__AGY_CU_BOOT__ || {};
  const SHARED = window.AgyCuShared || window.AGY_CU_SHARED;
  const COOP_CLIENT = window.AgyCuCoopClient;
  const PIP_NATIVE = window.AgyCuPipNative;
  const PIP_COOP = window.AgyCuPipCoop;
  const PIP_STREAM = window.AgyCuPipStream;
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

  let rafId = 0;
  let recTickTimer = null;
  let unloaded = false;
  let lastSurfacedRecError = '';
  let actionPeekTimer = null;
  let lastPeekActionLabel = '';
  let panelHidden = false;
  let pipCoop = null;
  let pipStream = null;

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
      sendTakeoverInput: (payload, ripplePt) => pipCoop.sendTakeoverInput(payload, ripplePt),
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

  pipCoop = PIP_COOP.createPipCoopController({
    state,
    el,
    apiFetch,
    shared: SHARED,
    coopClient: COOP_CLIENT,
    icons: ICONS,
    tf,
    isPanelHidden: () => panelHidden,
    isUnloaded: () => unloaded,
    postNative,
    syncNativeKeyInput,
    scheduleHitRegionsSync,
    showMiniToast,
    syncOverlayLayoutClasses,
    syncExpandedUi,
    syncFocusUi,
    updateLabel,
    updateHintText,
    refreshControlTips,
    resetZoom,
    scheduleNextFrame: (delayMs) => pipStream?.scheduleNextFrame(delayMs),
    onEscape: () => (state.expanded ? toggleExpand() : closePip()),
  });

  pipStream = PIP_STREAM.createPipStreamController({
    state,
    el,
    token: TOKEN,
    apiFetch,
    i18n: I18N,
    shared: SHARED,
    coopClient: COOP_CLIENT,
    hudMeter,
    t,
    isPanelHidden: () => panelHidden,
    isUnloaded: () => unloaded,
    postNative,
    scheduleHitRegionsSync,
    setDot,
    hideAgentCursor,
    applyAgentCursorEvent,
    applyRecordingState,
    applyCoopState: (raw, opts) => pipCoop.applyCoopState(raw, opts),
    applyGuardrailEvent: (raw) => pipCoop.applyGuardrailEvent(raw),
    setTakeoverMode: (next, opts) => pipCoop.setTakeoverMode(next, opts),
    syncUnlockGpuButton,
    syncPinnedUi,
    syncFocusUi,
    syncTakeoverUi: () => pipCoop.syncTakeoverUi(),
    syncTopStatusUi,
    updateLabel,
    updateMetaHud,
    scheduleRender,
  });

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
        pipCoop.setTakeoverMode(false, { silent: true });
      }
      if (isLocalInputFocused()) {
        document.activeElement?.blur?.();
      }
      disableNativeKeyInput();
    }
    pipCoop.syncAgentPauseUi();
    pipCoop.syncTakeoverUi();
    pipCoop.syncHandbackUi();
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
        pipStream.scheduleNextFrame(10);
      }
    } else {
      setDot('paused');
      pipStream.cancelPendingFrame();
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
      pipStream.cancelPendingFrame();
      if (el.empty) {
        el.empty.classList.remove('is-error');
        el.empty.classList.add('hidden');
      }
      setDot(state.paused ? 'paused' : 'live');
      updateMetaHud({ force: true });
    } else if (changed && !panelHidden && !state.paused) {
      state.lastEtag = '';
      pipStream.scheduleNextFrame(10);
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

  function toggleExpand() {
    setHoveredInteractive(null);
    state.expanded = !state.expanded;
    state.lastEtag = '';
    resetZoom();
    syncExpandedUi();
    scheduleHitRegionsSync({ delayed: true });
    updateMetaHud({ force: true });
    postNative({ action: 'setExpanded', expanded: state.expanded });
    pipStream.scheduleNextFrame(10);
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
      void pipStream.pollState();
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
      pipCoop.setTakeoverMode(false, { silent: true });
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
    pipStream.scheduleNextFrame(10);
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
    void pipStream.pollState();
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
    pipCoop.setTakeoverMode(false, { silent: true });
    if (isLocalInputFocused()) document.activeElement?.blur?.();
    disableNativeKeyInput();
    if (!postNative({ action: 'close' })) {
      window.close();
    }
  }

  function handlePanelHidden() {
    pipStream.cancelPendingFrame();
    clearActionPeek();
    hideAgentCursor();
    pipCoop.setTakeoverMode(false, { silent: true });
    if (isLocalInputFocused()) document.activeElement?.blur?.();
    disableNativeKeyInput();
    pipStream.closeSse();
  }

  function handlePanelShown() {
    pipStream.ensureSseConnected();
    void pipStream.pollState();
    scheduleHitRegionsSync({ delayed: true });
    if (!state.nativeStream && !state.paused) {
      state.lastEtag = '';
      pipStream.scheduleNextFrame(15);
    }
  }

  function handlePanelRefresh() {
    pipStream.ensureSseConnected();
    pipStream
      .syncSettings()
      .then(() => pipStream.pollState())
      .then(() => {
        if (!panelHidden && !state.nativeStream && !state.paused) pipStream.scheduleNextFrame(15);
      });
  }

  function wire() {
    const stopProp = (ev) => ev.stopPropagation();
    const onClick = (node, fn) => {
      node?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        fn(ev);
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
      if (pipCoop.handleContextMenu(ev)) return;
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

    pipCoop.wire();
    nativeBridge.wireFocusListeners();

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

    el.viewport?.addEventListener('dblclick', (ev) => {
      if (pipCoop.handleViewportDblClick(ev)) return;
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
        if (pipCoop.handleViewportWheel(ev)) return;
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

  function cleanupOnUnload() {
    unloaded = true;
    pipStream.destroy();
    disableNativeKeyInput();
    nativeBridge.clearPendingTimers();
    clearActionPeek();
    toastCtrl.hide();
    pipCoop.destroy();
    virtualCursor?.destroy?.();
    clearTimeout(state.stopTimer);
    if (recTickTimer) {
      clearInterval(recTickTimer);
      recTickTimer = null;
    }
  }

  function syncAllUi() {
    syncExpandedUi();
    syncPinnedUi();
    syncFocusUi();
    pipCoop.syncAll();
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
  pipStream.start();
})();

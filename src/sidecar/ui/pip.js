// Ultra-clean Codex-style Floating PiP frontend controller (`src/sidecar/ui/pip.js`).
// Classic IIFE (zero ES module imports) so it runs identically in WKWebView, Electron, and Chromium.
(function () {
  const BOOT = window.__AGY_CU_BOOT__ || {};
  const SHARED = window.AgyCuShared || window.AGY_CU_SHARED;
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
  const NATIVE_HOST = window.webkit?.messageHandlers?.pipHost || null;
  if (NATIVE_HOST) {
    document.documentElement?.classList?.add('native-host');
    document.getElementById('pip-shell')?.classList?.add('native-host');
  }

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
  let toastTimer = null;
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
  let lastNativeKeyInputEnabled = null;
  let lastNativeKeyInputIntercept = null;
  let takeoverDragTracker = null;

  function hideMiniToast() {
    clearTimeout(toastTimer);
    toastTimer = null;
    if (!el.toast) return;
    el.toastActionBtn = null;
    el.toast.classList.add('hidden');
    el.toast.classList.remove('error', 'has-action');
    scheduleHitRegionsSync();
  }

  function showMiniToast(msg, { isError = false, actionLabel = '', onAction = null, durationMs = 0 } = {}) {
    if (!el.toast) return;
    clearTimeout(toastTimer);
    const hadAction = Boolean(el.toastActionBtn);
    el.toastActionBtn = null;
    el.toast.classList.toggle('error', Boolean(isError));
    const hasInteractiveAction =
      Boolean(actionLabel) &&
      typeof onAction === 'function' &&
      typeof document.createElement === 'function' &&
      typeof el.toast.appendChild === 'function';
    if (hasInteractiveAction) {
      el.toast.textContent = '';
      el.toast.innerHTML = '';
      const textNode = document.createElement('span');
      textNode.className = 'pip-toast-text';
      textNode.textContent = String(msg || '');
      const actionBtn = document.createElement('button');
      actionBtn.type = 'button';
      actionBtn.className = 'pip-toast-action';
      actionBtn.textContent = String(actionLabel);
      actionBtn.addEventListener?.('click', (ev) => {
        ev?.stopPropagation?.();
        void onAction();
      });
      el.toast.appendChild(textNode);
      el.toast.appendChild(actionBtn);
      el.toastActionBtn = actionBtn;
      el.toast.classList.add('has-action');
    } else {
      el.toast.classList.remove('has-action');
      el.toast.textContent = String(msg || '');
    }
    el.toast.classList.remove('hidden');
    if (hasInteractiveAction || hadAction) {
      scheduleHitRegionsSync();
    }
    const timeoutMs = durationMs > 0 ? durationMs : hasInteractiveAction ? 5500 : isError ? 2600 : 1800;
    toastTimer = setTimeout(() => {
      hideMiniToast();
    }, timeoutMs);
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
    if (!payload || typeof payload !== 'object') return;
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

  let lastReportedCursor = '';
  function reportNativeCursor(kind) {
    if (!NATIVE_HOST || kind === lastReportedCursor) return;
    lastReportedCursor = kind;
    NATIVE_HOST.postMessage({ action: 'setCursor', kind });
  }

  let lastHitRegionsSig = '';
  let hitRegionTimer = null;
  let hoveredInteractiveEl = null;

  function getControlButtons() {
    const btnNodes =
      typeof document.querySelectorAll === 'function'
        ? Array.from(document.querySelectorAll('.pip-hover-controls .pip-btn'))
        : [];
    return btnNodes.length
      ? btnNodes
      : [
          el.btnPin,
          el.btnSnap,
          el.btnFocus,
          el.btnExpand,
          el.btnTakeover,
          el.btnPause,
          el.btnAgentPause,
          el.btnRecord,
          el.btnStop,
          el.btnClose,
        ].filter(Boolean);
  }

  function estimateTipWidth(text) {
    const s = String(text || '');
    if (!s) return 0;
    let w = 18;
    for (let i = 0; i < s.length; i += 1) {
      const code = s.charCodeAt(i);
      if (code > 0x2e7f) w += 10.5;
      else if (code >= 65 && code <= 90) w += 6.8;
      else w += 5.8;
    }
    return Math.ceil(w);
  }

  function updateControlTooltipsLayout() {
    const shellRect = el.shell?.getBoundingClientRect?.();
    const shellW =
      (shellRect && shellRect.width >= 40 ? shellRect.width : 0) ||
      el.shell?.clientWidth ||
      window.innerWidth ||
      0;
    if (shellW < 40) return;

    const pad = 6;
    const maxTipW = Math.max(24, shellW - pad * 2);
    const items = [];
    for (const btn of getControlButtons()) {
      if (!btn || btn.classList?.contains('hidden')) continue;
      if (typeof btn.getBoundingClientRect !== 'function') continue;
      const rect = btn.getBoundingClientRect();
      if (!rect || rect.width < 2 || rect.height < 2) continue;
      items.push({ btn, rect });
    }
    if (!items.length) return;

    const shellLeft = shellRect && Number.isFinite(shellRect.left) ? shellRect.left : 0;
    for (let i = 0; i < items.length; i += 1) {
      const { btn, rect } = items[i];
      const tip = btn.dataset?.tip || '';
      const tipW = Math.min(estimateTipWidth(tip), maxTipW);
      const relLeft = rect.left - shellLeft;
      const relRight = relLeft + rect.width;
      const relCenter = relLeft + rect.width / 2;

      let align = 'center';
      let shift = 0;
      if (i === 0) {
        align = 'left';
        const tipLeft = relLeft;
        const tipRight = relLeft + tipW;
        if (tipRight > shellW - pad) shift = shellW - pad - tipRight;
        if (tipLeft + shift < pad) shift = pad - tipLeft;
      } else if (i === items.length - 1) {
        align = 'right';
        const tipRight = relRight;
        const tipLeft = relRight - tipW;
        if (tipLeft < pad) shift = pad - tipLeft;
        if (tipRight + shift > shellW - pad) shift = shellW - pad - tipRight;
      } else {
        align = 'center';
        const tipLeft = relCenter - tipW / 2;
        const tipRight = relCenter + tipW / 2;
        if (tipLeft < pad) {
          shift = pad - tipLeft;
          if (tipRight + shift > shellW - pad) shift = shellW - pad - tipRight;
        } else if (tipRight > shellW - pad) {
          shift = shellW - pad - tipRight;
          if (tipLeft + shift < pad) shift = pad - tipLeft;
        }
      }

      if (btn.dataset) btn.dataset.tipAlign = align;
      btn.setAttribute?.('data-tip-align', align);
      btn.style?.setProperty?.('--tip-shift', `${Math.round(shift * 10) / 10}px`);
    }
  }

  function setHoveredInteractive(nextEl) {
    if (hoveredInteractiveEl === nextEl) return;
    if (hoveredInteractiveEl) {
      hoveredInteractiveEl.classList?.remove('is-hover');
    }
    hoveredInteractiveEl = nextEl || null;
    if (hoveredInteractiveEl) {
      if (hoveredInteractiveEl.classList?.contains('pip-btn') || hoveredInteractiveEl.dataset?.tip !== undefined) {
        updateControlTooltipsLayout();
      }
      hoveredInteractiveEl.classList?.add('is-hover');
    }
  }

  function collectRect(node, pad = 0) {
    if (!node || node.classList?.contains('hidden')) return null;
    if (typeof node.getBoundingClientRect !== 'function') return null;
    const r = node.getBoundingClientRect();
    if (!r || r.width < 2 || r.height < 2) return null;
    return {
      x: Math.round((r.left - pad) * 10) / 10,
      y: Math.round((r.top - pad) * 10) / 10,
      w: Math.round((r.width + pad * 2) * 10) / 10,
      h: Math.round((r.height + pad * 2) * 10) / 10,
    };
  }

  function syncHitRegions(force = false) {
    if (!panelHidden) updateControlTooltipsLayout();
    if (!NATIVE_HOST || panelHidden) return;
    const pointer = [];
    const visibleButtons = getControlButtons();
    for (const btn of visibleButtons) {
      const r = collectRect(btn, 1);
      if (r) pointer.push(r);
    }
    const zoomRect = collectRect(el.zoomBadge, 2);
    if (zoomRect) pointer.push(zoomRect);
    const unlockRect = collectRect(el.btnUnlockGpu, 2);
    if (unlockRect) pointer.push(unlockRect);
    const topStatusRect = collectRect(el.topStatus, 2);
    if (topStatusRect) pointer.push(topStatusRect);
    const recBadgeRect = collectRect(el.recBadge, 2);
    if (recBadgeRect) pointer.push(recBadgeRect);
    const toastActionRect = collectRect(el.toastActionBtn, 2);
    if (toastActionRect) pointer.push(toastActionRect);
    const expandedCoopInputs = state.expanded ? [el.pausedNote, el.handbackNote] : [];
    for (const coopBtn of [
      el.btnGrOnce,
      el.btnGrSession,
      el.btnGrDeny,
      el.btnGuidedNext,
      el.btnGuidedSkip,
      el.btnGuidedCancel,
      el.btnWdTakeover,
      el.btnWdPause,
      el.btnWdDismiss,
      el.btnPausedResume,
      el.btnPausedAbort,
      el.btnHandback,
      ...expandedCoopInputs,
    ]) {
      const cr = collectRect(coopBtn, 2);
      if (cr) pointer.push(cr);
    }

    const resize = [];
    const gripRect = collectRect(el.resizeGrip, 2);
    if (gripRect) resize.push(gripRect);

    const payload = { action: 'setHitRegions', pointer, resize };
    const sig = JSON.stringify(payload);
    if (!force && sig === lastHitRegionsSig) return;
    lastHitRegionsSig = sig;
    NATIVE_HOST.postMessage(payload);
  }

  function scheduleHitRegionsSync({ delayed = false } = {}) {
    if (panelHidden) return;
    if (!NATIVE_HOST) {
      updateControlTooltipsLayout();
      return;
    }
    syncHitRegions(false);
    if (delayed) {
      clearTimeout(hitRegionTimer);
      hitRegionTimer = setTimeout(() => syncHitRegions(false), 180);
    }
  }

  function isEditableElement(node) {
    if (!node || typeof node !== 'object') return false;
    if (node.isContentEditable) return true;
    const tag = String(node.tagName || '').toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  }

  function isLocalInputFocused(overrideActive) {
    const active = overrideActive !== undefined ? overrideActive : document.activeElement;
    return isEditableElement(active);
  }

  function syncNativeKeyInput({ force = false, disable = false, inputFocused } = {}) {
    if (!NATIVE_HOST) return;
    const localInput = typeof inputFocused === 'boolean' ? inputFocused : isLocalInputFocused();
    const wantEnabled = Boolean(!panelHidden && !disable && state.expanded && (state.takeover || localInput));
    const wantIntercept = Boolean(wantEnabled && state.takeover && !localInput);
    if (
      !force &&
      wantEnabled === lastNativeKeyInputEnabled &&
      wantIntercept === lastNativeKeyInputIntercept
    ) {
      return;
    }
    lastNativeKeyInputEnabled = wantEnabled;
    lastNativeKeyInputIntercept = wantIntercept;
    NATIVE_HOST.postMessage({
      action: 'setKeyInput',
      enabled: wantEnabled,
      interceptShortcuts: wantIntercept,
    });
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
      syncNativeKeyInput({
        force: lastNativeKeyInputEnabled === true || lastNativeKeyInputIntercept === true,
        disable: true,
      });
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
    if (notifyNative && NATIVE_HOST) {
      NATIVE_HOST.postMessage({ action: 'setGhostMode', enabled: state.ghostMode });
    }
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
      el.btnFocus.dataset.tip = !hasTarget
        ? t('pip.ui.tip_focus_disabled')
        : isVirtual
          ? tf('pip.ui.tip_focus_to_main', 'Move to Main Display & Focus')
          : t('pip.ui.tip_focus');
    }
    updateControlTooltipsLayout();
  }

  function applyPausedState(nextPaused, { notifyNative = true } = {}) {
    state.paused = Boolean(nextPaused);
    el.btnPause?.classList.toggle('paused', state.paused);
    if (el.pauseGlyph) el.pauseGlyph.innerHTML = state.paused ? ICONS.play : ICONS.pause;
    refreshControlTips();
    if (notifyNative && NATIVE_HOST) {
      NATIVE_HOST.postMessage({ action: 'setPaused', paused: state.paused });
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
      const hasTarget = Boolean(state.selected && state.selected.pid);
      const isVirtual = hasTarget && Boolean(state.selectedInVirtualDisplay);
      el.btnFocus.dataset.tip = !hasTarget
        ? t('pip.ui.tip_focus_disabled')
        : isVirtual
          ? tf('pip.ui.tip_focus_to_main', 'Move to Main Display & Focus')
          : t('pip.ui.tip_focus');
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
    if (state.nativeStream && NATIVE_HOST) {
      NATIVE_HOST.postMessage({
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

  function formatPauseReasonText(reason) {
    const raw = String(reason || '').trim().toLowerCase();
    if (!raw || raw === 'manual' || raw === 'user') return tf('coop.paused_reason_manual', 'Paused manually');
    if (raw === 'double_esc' || raw === 'doubleesc' || raw === 'esc') {
      return tf('coop.paused_reason_double_esc', 'Paused via Double-Esc');
    }
    if (raw === 'mouse_override' || raw === 'human_mouse_override' || raw === 'humanmouseoverride' || raw === 'mouse') {
      return tf('coop.paused_reason_mouse_override', 'Yielded to physical mouse');
    }
    if (raw === 'watchdog_takeover' || raw === 'watchdog') {
      return tf('coop.paused_reason_watchdog_takeover', 'Paused via Watchdog Takeover');
    }
    return tf('coop.paused_reason_generic', 'Agent paused');
  }

  function formatGuardrailSummaryText(gr) {
    if (!gr || typeof gr !== 'object') return '';
    if (typeof gr.summary === 'string' && gr.summary.trim()) return gr.summary.trim();
    if (typeof gr.description === 'string' && gr.description.trim()) return gr.description.trim();
    const tool = String(gr.tool || gr.action || 'Action').trim();
    const app = String(gr.app || gr.appName || '').trim();
    return app ? `${tool} · ${app}` : tool;
  }

  function updateGuardrailCountdown() {
    const gr = state.coop.pendingGuardrail;
    if (!gr || !el.grTimer) return;
    let remainingMs = 0;
    const expiresAt = Number(gr.expiresAt || gr.deadlineAt || 0);
    if (expiresAt > 0) {
      remainingMs = Math.max(0, expiresAt - Date.now());
    } else if (Number(gr.timeoutMs || 0) > 0 && Number(gr.createdAt || 0) > 0) {
      remainingMs = Math.max(0, Number(gr.createdAt) + Number(gr.timeoutMs) - Date.now());
    } else if (Number.isFinite(Number(gr.remainingMs))) {
      remainingMs = Math.max(0, Number(gr.remainingMs));
    }
    const sec = Math.max(0, Math.ceil(remainingMs / 1000));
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
      if (el.grSummary) el.grSummary.textContent = formatGuardrailSummaryText(gr);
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
      el.pausedReason.textContent = formatPauseReasonText(state.coop.reason);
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
      clearTimeout(takeoverClickTimer);
      takeoverClickTimer = null;
      clearTimeout(takeoverWheelTimer);
      takeoverWheelTimer = null;
      pendingTakeoverWheel = null;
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
      clearTimeout(takeoverClickTimer);
      takeoverClickTimer = null;
      clearTimeout(takeoverWheelTimer);
      takeoverWheelTimer = null;
      pendingTakeoverWheel = null;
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

  async function resolveGuidedStep(action) {
    const gs = state.coop.guidedStep;
    if (state.guidedStepBusy || !gs?.id) return;
    state.guidedStepBusy = true;
    syncGuidedStepUi();
    try {
      const res = await apiFetch('/api/coop/step/resolve', {
        method: 'POST',
        body: JSON.stringify({ id: gs.id, action }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.ok === false) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      if (data?.coop) {
        applyCoopState(data.coop);
      } else {
        state.coop.guidedStep = null;
        syncGuidedStepUi();
      }
      const toastKey =
        action === 'next'
          ? 'coop.step.toast_next'
          : action === 'skip'
            ? 'coop.step.toast_skip'
            : 'coop.step.toast_cancel';
      showMiniToast(tf(toastKey, action));
    } catch (err) {
      showMiniToast(tf('coop.step.toast_fail', 'Step failed: {err}', { err: err?.message || 'network_error' }), {
        isError: true,
      });
    } finally {
      state.guidedStepBusy = false;
      syncGuidedStepUi();
    }
  }

  async function dismissWatchdogAlert() {
    const wd = state.coop.watchdogAlert;
    if (state.watchdogBusy || !wd?.id) return;
    state.watchdogBusy = true;
    syncWatchdogUi();
    try {
      const res = await apiFetch('/api/coop/watchdog/dismiss', {
        method: 'POST',
        body: JSON.stringify({ id: wd.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.ok === false) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      if (data?.coop) {
        applyCoopState(data.coop);
      } else {
        state.coop.watchdogAlert = null;
        syncWatchdogUi();
      }
      showMiniToast(tf('coop.watchdog.toast_dismissed', 'Watchdog alert dismissed'));
    } catch (err) {
      showMiniToast(
        tf('coop.watchdog.toast_dismiss_fail', 'Dismiss failed: {err}', { err: err?.message || 'network_error' }),
        { isError: true },
      );
    } finally {
      state.watchdogBusy = false;
      syncWatchdogUi();
    }
  }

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
        if (NATIVE_HOST) NATIVE_HOST.postMessage({ action: 'setTarget', windowId: wdWid });
        syncFocusUi();
        updateLabel();
      }
    } else if (!state.selected && Array.isArray(state.windows) && state.windows[0]?.pid && state.windows[0]?.windowId) {
      const fallbackWin = state.windows[0];
      state.selected = { pid: Number(fallbackWin.pid), windowId: Number(fallbackWin.windowId) };
      state.appName = fallbackWin.appName || fallbackWin.title || state.appName;
      if (NATIVE_HOST) NATIVE_HOST.postMessage({ action: 'setTarget', windowId: state.selected.windowId });
      syncFocusUi();
      updateLabel();
    }
    if (!state.expanded) {
      state.expanded = true;
      state.lastEtag = '';
      resetZoom();
      if (NATIVE_HOST) NATIVE_HOST.postMessage({ action: 'setExpanded', expanded: true });
      syncExpandedUi();
      scheduleNextFrame(10);
    }
    setTakeoverMode(true);

    const needPause = !state.coop.paused;
    if (!needPause && !wdId) return;

    state.watchdogBusy = true;
    syncWatchdogUi();
    try {
      if (needPause) {
        try {
          const pauseRes = await apiFetch('/api/agent/pause', {
            method: 'POST',
            body: JSON.stringify({ reason: 'watchdog_takeover' }),
          });
          const pauseData = await pauseRes.json().catch(() => ({}));
          if (!pauseRes.ok || pauseData?.ok === false) {
            throw new Error(pauseData?.error || `HTTP ${pauseRes.status}`);
          }
          if (pauseData?.coop) {
            applyCoopState(pauseData.coop);
          } else {
            state.coop.paused = true;
            state.coop.reason = 'watchdog_takeover';
            syncAgentPauseUi();
          }
        } catch (err) {
          showMiniToast(
            tf('coop.toast_pause_fail', 'Pause failed: {err}', { err: err?.message || 'network_error' }),
            { isError: true },
          );
        }
      }
      if (wdId) {
        try {
          const disRes = await apiFetch('/api/coop/watchdog/dismiss', {
            method: 'POST',
            body: JSON.stringify({ id: wdId }),
          });
          const disData = await disRes.json().catch(() => ({}));
          if (!disRes.ok || disData?.ok === false) {
            throw new Error(disData?.error || `HTTP ${disRes.status}`);
          }
          if (disData?.coop) {
            applyCoopState(disData.coop);
          } else {
            state.coop.watchdogAlert = null;
            syncWatchdogUi();
          }
        } catch (err) {
          showMiniToast(
            tf('coop.watchdog.toast_dismiss_fail', 'Dismiss failed: {err}', { err: err?.message || 'network_error' }),
            { isError: true },
          );
        }
      }
    } finally {
      state.watchdogBusy = false;
      syncWatchdogUi();
    }
  }

  async function handBackToAgent() {
    if (state.handbackBusy) return;
    const note = String(el.handbackNote?.value || '').trim();
    state.handbackBusy = true;
    syncHandbackUi();
    try {
      const payload = { resumeAgent: true };
      if (note) payload.note = note;
      if (state.conversationId) payload.conversationId = state.conversationId;
      const res = await apiFetch('/api/takeover/handback', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.ok === false) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      if (el.handbackNote) {
        el.handbackNote.value = '';
        el.handbackNote.blur?.();
      }
      state.localTakeoverCount = 0;
      state.coop.takeoverSummary = null;
      if (data?.coop) {
        applyCoopState(data.coop);
      }
      setTakeoverMode(false, { silent: true });
      syncHandbackUi();
      syncNativeKeyInput();
      showMiniToast(
        data?.resumed
          ? tf('coop.handback.toast_ok_resumed', 'Handed back & resumed Agent')
          : tf('coop.handback.toast_ok', 'Handed control back to Agent'),
      );
    } catch (err) {
      showMiniToast(
        tf('coop.handback.toast_fail', 'Hand-back failed: {err}', { err: err?.message || 'network_error' }),
        { isError: true },
      );
    } finally {
      state.handbackBusy = false;
      syncHandbackUi();
    }
  }

  function applyGuardrailEvent(raw) {
    if (!raw || typeof raw !== 'object') return;
    if (raw.cleared === true || raw.resolved === true || raw.pendingGuardrail === null || raw.pending === null) {
      state.coop.pendingGuardrail = null;
    } else if (raw.pendingGuardrail && raw.pendingGuardrail.id) {
      state.coop.pendingGuardrail = raw.pendingGuardrail;
    } else if (raw.guardrail && raw.guardrail.id) {
      state.coop.pendingGuardrail = raw.guardrail;
    } else if (raw.id) {
      state.coop.pendingGuardrail = raw;
    } else {
      state.coop.pendingGuardrail = null;
    }
    syncGuardrailUi();
  }

  async function resolveGuardrailDecision(decision) {
    const gr = state.coop.pendingGuardrail;
    if (state.guardrailBusy || !gr?.id) return;
    state.guardrailBusy = true;
    syncGuardrailUi();
    try {
      const res = await apiFetch('/api/guardrail/resolve', {
        method: 'POST',
        body: JSON.stringify({ id: gr.id, decision }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.ok === false) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      if (data?.coop) {
        applyCoopState(data.coop);
      } else {
        state.coop.pendingGuardrail = null;
        syncGuardrailUi();
      }
      const msgKey =
        decision === 'allow_once'
          ? 'coop.guardrail.toast_allowed_once'
          : decision === 'allow_session'
            ? 'coop.guardrail.toast_allowed_session'
            : 'coop.guardrail.toast_denied';
      showMiniToast(tf(msgKey, decision));
    } catch (err) {
      showMiniToast(tf('coop.guardrail.toast_fail', 'Guardrail failed: {err}', { err: err?.message || 'network_error' }), {
        isError: true,
      });
    } finally {
      state.guardrailBusy = false;
      syncGuardrailUi();
    }
  }

  async function pauseAgentExecution(reason = 'manual') {
    if (state.coopBusy) return;
    state.coopBusy = true;
    syncAgentPauseUi();
    try {
      const res = await apiFetch('/api/agent/pause', {
        method: 'POST',
        body: JSON.stringify({ reason }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.ok === false) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      if (data?.coop) {
        applyCoopState(data.coop);
      } else {
        state.coop.paused = true;
        state.coop.reason = reason;
        syncAgentPauseUi();
      }
      showMiniToast(tf('coop.toast_paused', 'Agent paused'));
    } catch (err) {
      showMiniToast(tf('coop.toast_pause_fail', 'Pause failed: {err}', { err: err?.message || 'network_error' }), {
        isError: true,
      });
    } finally {
      state.coopBusy = false;
      syncAgentPauseUi();
    }
  }

  async function resumeAgentExecution({ abort = false, note = '' } = {}) {
    if (state.coopBusy) return;
    state.coopBusy = true;
    syncAgentPauseUi();
    try {
      const payload = abort ? { abort: true } : {};
      const cleanNote = String(note || '').trim();
      if (!abort && cleanNote) payload.note = cleanNote;
      if (state.conversationId) payload.conversationId = state.conversationId;
      const res = await apiFetch('/api/agent/resume', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.ok === false) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      if (el.pausedNote) el.pausedNote.value = '';
      if (data?.coop) {
        applyCoopState(data.coop);
      } else {
        state.coop.paused = false;
        state.coop.reason = '';
        syncAgentPauseUi();
      }
      showMiniToast(
        abort
          ? tf('coop.toast_aborted', 'Aborted pending action')
          : tf('coop.toast_resumed', 'Agent resumed'),
      );
    } catch (err) {
      showMiniToast(tf('coop.toast_resume_fail', 'Resume failed: {err}', { err: err?.message || 'network_error' }), {
        isError: true,
      });
    } finally {
      state.coopBusy = false;
      syncAgentPauseUi();
    }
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
      const res = await apiFetch('/api/takeover/input', {
        method: 'POST',
        body: JSON.stringify({
          pid: state.selected.pid,
          windowId: state.selected.windowId,
          ...inputPayload,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.ok === false) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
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
    if (NATIVE_HOST) {
      NATIVE_HOST.postMessage({ action: 'setExpanded', expanded: state.expanded });
    }
    scheduleNextFrame(10);
  }

  function togglePin() {
    state.pinned = !state.pinned;
    state.lastPinToggleAt = Date.now();
    syncPinnedUi();
    if (NATIVE_HOST) {
      NATIVE_HOST.postMessage({ action: 'setPinned', pinned: state.pinned });
    } else {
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
      const res = await apiFetch(endpoint, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      if (!res.ok || !data?.ok) {
        const reason = data?.error || `HTTP ${res.status}`;
        showMiniToast(t('pip.ui.toast_focus_fail', { err: reason }), { isError: true });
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
    } catch (err) {
      showMiniToast(t('pip.ui.toast_focus_fail', { err: err?.message || 'network_error' }), { isError: true });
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
      const res = await apiFetch('/api/window/bring-to-front', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      if (!res.ok || !data?.ok) {
        const reason = data?.error || `HTTP ${res.status}`;
        showMiniToast(t('pip.ui.toast_focus_fail', { err: reason }), { isError: true });
        return;
      }
      showMiniToast(t('pip.ui.toast_focus_ok', { app: state.appName || 'App' }));
    } catch (err) {
      showMiniToast(t('pip.ui.toast_focus_fail', { err: err?.message || 'network_error' }), { isError: true });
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
    if (NATIVE_HOST) {
      NATIVE_HOST.postMessage({ action: 'setTarget', windowId: numWid });
    }
    syncFocusUi();
    syncTopStatusUi();
    updateLabel();
    scheduleNextFrame(10);
    try {
      const res = await apiFetch('/api/pip/show', {
        method: 'POST',
        body: JSON.stringify({
          pid: numPid,
          windowId: numWid,
          appName: targetWin?.appName || '',
          manual: true,
        }),
      });
      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      if (!res.ok || (data && data.ok === false)) {
        const reason = data?.error || `HTTP ${res.status}`;
        showMiniToast(t('pip.ui.toast_focus_fail', { err: reason }), { isError: true });
        return;
      }
      void pollState();
    } catch (err) {
      showMiniToast(t('pip.ui.toast_focus_fail', { err: err?.message || 'network_error' }), { isError: true });
    }
  }

  async function openSettingsPage() {
    try {
      const res = await apiFetch('/api/host/open-settings', {
        method: 'POST',
        body: '{}',
      });
      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      if (!res.ok || (data && data.ok === false)) {
        const reason = data?.error || `HTTP ${res.status}`;
        showMiniToast(t('pip.ui.toast_unlock_fail', { err: reason }), { isError: true });
      }
    } catch (err) {
      showMiniToast(t('pip.ui.toast_unlock_fail', { err: err?.message || 'network_error' }), { isError: true });
    }
  }

  function buildWindowMenuItems() {
    const selPid = Number(state.selected?.pid || 0);
    const selWid = Number(state.selected?.windowId || 0);
    return (state.windows || [])
      .filter((w) => w && Number(w.pid) > 0 && Number(w.windowId) > 0)
      .map((w) => {
        const app = String(w.appName || '').trim();
        const winTitle = String(w.title || '').trim();
        const title = app || winTitle || `Window #${w.windowId}`;
        const subtitle = winTitle && winTitle !== title ? winTitle : '';
        return {
          pid: Number(w.pid),
          windowId: Number(w.windowId),
          title,
          subtitle,
          selected: Number(w.pid) === selPid && Number(w.windowId) === selWid,
          inVirtualDisplay: Boolean(w.inVirtualDisplay),
        };
      });
  }

  function openWindowSwitcherMenu() {
    if (!NATIVE_HOST) return false;
    const items = buildWindowMenuItems();
    const rect = typeof el.topStatus?.getBoundingClientRect === 'function' ? el.topStatus.getBoundingClientRect() : null;
    NATIVE_HOST.postMessage({
      action: 'showWindowMenu',
      items,
      selectedKey: state.selected ? `${state.selected.pid}:${state.selected.windowId}` : '',
      title: tf('pip.menu.switch_window', 'Switch Window'),
      emptyLabel: tf('pip.menu.no_windows', 'No windows available'),
      vdispTag: tf('aux.vdisp_short', 'Virtual'),
      anchorRect:
        rect && rect.width > 1 && rect.height > 1
          ? { x: rect.left, y: rect.top, width: rect.width, height: rect.height }
          : null,
    });
    return true;
  }

  function formatRecDuration(ms) {
    const totalSec = Math.max(0, Math.floor(Number(ms || 0) / 1000));
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  function updateRecBadgeTimer() {
    if (!el.recTime) return;
    if (!state.recording.active) {
      el.recTime.textContent = formatRecDuration(state.recording.durationMs || 0);
      return;
    }
    const elapsed = state.recording.startedAt > 0
      ? Math.max(0, Date.now() - state.recording.startedAt)
      : Math.max(0, state.recording.durationMs || 0);
    el.recTime.textContent = formatRecDuration(elapsed);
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
      const res = await apiFetch('/api/recording/reveal', {
        method: 'POST',
        body: JSON.stringify({ path: cleanPath }),
      });
      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      if (!res.ok || (data && data.ok === false)) {
        const reason = data?.error || `HTTP ${res.status}`;
        showMiniToast(tf('pip.ui.toast_rec_fail', 'Recording failed: {err}', { err: reason }), { isError: true });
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
      const endpoint = stopping ? '/api/recording/stop' : '/api/recording/start';
      const payload = stopping
        ? {}
        : {
            ...(state.selected?.pid ? { pid: state.selected.pid } : {}),
            ...(state.selected?.windowId ? { windowId: state.selected.windowId } : {}),
            ...(state.appName ? { appName: state.appName } : {}),
          };
      const res = await apiFetch(endpoint, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      if (!res.ok || (data && data.ok === false)) {
        const reason = data?.error || `HTTP ${res.status}`;
        showMiniToast(tf('pip.ui.toast_rec_fail', 'Recording failed: {err}', { err: reason }), { isError: true });
        return;
      }
      const rec = data?.recording || (stopping ? { active: false } : { active: true, startedAt: Date.now() });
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

  function openContextMenu() {
    if (!NATIVE_HOST) return false;
    const items = buildWindowMenuItems();
    NATIVE_HOST.postMessage({
      action: 'showContextMenu',
      items,
      selected: state.selected ? { pid: Number(state.selected.pid), windowId: Number(state.selected.windowId) } : null,
      inVirtualDisplay: Boolean(state.selected && state.selectedInVirtualDisplay),
      ghostMode: Boolean(state.ghostMode),
      recordingActive: Boolean(state.recording.active),
      recordingSupported: Boolean(state.recordingSupported),
      emptyLabel: tf('pip.menu.no_windows', 'No windows available'),
      vdispTag: tf('aux.vdisp_short', 'Virtual'),
      labels: {
        switchWindow: tf('pip.menu.switch_window', 'Switch Window'),
        resetLayout: tf('pip.menu.reset_layout', 'Reset Position & Size'),
        snapCorner: tf('pip.menu.snap_corner', 'Snap to Corner'),
        cornerTl: tf('pip.menu.corner_tl', 'Top Left'),
        cornerTr: tf('pip.menu.corner_tr', 'Top Right'),
        cornerBl: tf('pip.menu.corner_bl', 'Bottom Left'),
        cornerBr: tf('pip.menu.corner_br', 'Bottom Right'),
        moveToMain: tf('pip.menu.move_to_main', 'Move to Main Display'),
        moveToDisplay: tf('pip.menu.move_to_display', 'Move to Virtual Display'),
        startRecording: tf('pip.menu.start_recording', 'Start Recording'),
        stopRecording: tf('pip.menu.stop_recording', 'Stop Recording'),
        ghostMode: tf('pip.menu.ghost_mode', 'Resting Ghost Opacity'),
        openSettings: tf('pip.menu.open_settings', 'Open Settings'),
        noWindows: tf('pip.menu.no_windows', 'No windows available'),
      },
    });
    return true;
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
      if (BOOT.platform === 'darwin') {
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
            showMiniToast(t('pip.ui.toast_copied'));
            return;
          }
        } catch {
          // Fall back to browser ClipboardItem API below.
        }
      }

      let pngBlob = null;
      const { pid, windowId } = state.selected;
      try {
        const res = await apiFetch(
          `/api/frame?pid=${pid}&window_id=${windowId}&dim=${state.expandedDim}&format=png&nocache=1`,
        );
        if (res.ok) pngBlob = await res.blob();
      } catch {
        // Fall back to current canvas frame if available.
      }
      if (!pngBlob) pngBlob = await exportCanvasPngBlob();
      const ok = await SHARED.copyPngBlobToBrowserClipboard(pngBlob);
      showMiniToast(ok ? t('pip.ui.toast_copied') : t('pip.ui.toast_copy_fail'));
    } catch {
      showMiniToast(t('pip.ui.toast_copy_fail'));
    } finally {
      state.snapBusy = false;
    }
  }

  function closePip() {
    setTakeoverMode(false, { silent: true });
    if (isLocalInputFocused()) document.activeElement?.blur?.();
    syncNativeKeyInput({
      force: lastNativeKeyInputEnabled === true || lastNativeKeyInputIntercept === true,
      disable: true,
    });
    if (NATIVE_HOST) {
      NATIVE_HOST.postMessage({ action: 'close' });
    } else {
      window.close();
    }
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
          if (NATIVE_HOST && preferred.windowId) {
            NATIVE_HOST.postMessage({ action: 'setTarget', windowId: preferred.windowId });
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
    el.topStatus?.addEventListener('pointerdown', (ev) => {
      ev.stopPropagation();
    });
    el.topStatus?.addEventListener('dblclick', (ev) => {
      ev.stopPropagation();
    });
    el.topStatus?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      openWindowSwitcherMenu();
    });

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

    el.btnUnlockGpu?.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      try {
        const res = await apiFetch('/api/permissions/screen-recording', { method: 'POST', body: '{}' });
        let data = null;
        try {
          data = await res.json();
        } catch {
          data = null;
        }
        if (!res.ok || (data && data.ok === false)) {
          showMiniToast(t('pip.ui.toast_unlock_fail', { err: data?.error || `HTTP ${res.status}` }), { isError: true });
          return;
        }
        showMiniToast(t('pip.ui.toast_unlock_ok'));
      } catch (err) {
        showMiniToast(t('pip.ui.toast_unlock_fail', { err: err?.message || 'network_error' }), { isError: true });
      }
    });

    el.btnPin?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      togglePin();
    });

    el.btnSnap?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void copySnapshotToClipboard();
    });

    el.btnFocus?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void focusTargetApp();
    });

    el.btnExpand?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      toggleExpand();
    });

    el.btnTakeover?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      setTakeoverMode(!state.takeover);
    });

    el.btnAgentPause?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (state.coop.paused) {
        void resumeAgentExecution({ note: el.pausedNote?.value || '' });
      } else {
        void pauseAgentExecution('manual');
      }
    });

    for (const overlayEl of [
      el.guardrailCapsule,
      el.guidedCapsule,
      el.watchdogCapsule,
      el.pausedBar,
      el.handbackBar,
    ]) {
      overlayEl?.addEventListener('pointerdown', (ev) => ev.stopPropagation());
      overlayEl?.addEventListener('dblclick', (ev) => ev.stopPropagation());
      overlayEl?.addEventListener('click', (ev) => ev.stopPropagation());
    }
    el.btnGrOnce?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void resolveGuardrailDecision('allow_once');
    });
    el.btnGrSession?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void resolveGuardrailDecision('allow_session');
    });
    el.btnGrDeny?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void resolveGuardrailDecision('deny');
    });
    el.btnGuidedNext?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void resolveGuidedStep('next');
    });
    el.btnGuidedSkip?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void resolveGuidedStep('skip');
    });
    el.btnGuidedCancel?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void resolveGuidedStep('cancel');
    });
    el.btnWdTakeover?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void triggerWatchdogTakeover();
    });
    el.btnWdPause?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void pauseAgentExecution('manual');
    });
    el.btnWdDismiss?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void dismissWatchdogAlert();
    });
    el.btnHandback?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void handBackToAgent();
    });
    el.btnPausedResume?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void resumeAgentExecution({ note: el.pausedNote?.value || '' });
    });
    el.btnPausedAbort?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void resumeAgentExecution({ abort: true });
    });
    el.pausedNote?.addEventListener('focus', () => syncNativeKeyInput({ inputFocused: true }));
    el.pausedNote?.addEventListener('blur', (ev) =>
      syncNativeKeyInput(ev && 'relatedTarget' in ev ? { inputFocused: isEditableElement(ev.relatedTarget) } : {}),
    );
    el.pausedNote?.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Enter') {
        ev.preventDefault();
        void resumeAgentExecution({ note: el.pausedNote?.value || '' });
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        el.pausedNote?.blur?.();
        syncNativeKeyInput();
      }
    });
    el.handbackNote?.addEventListener('focus', () => syncNativeKeyInput({ inputFocused: true }));
    el.handbackNote?.addEventListener('blur', (ev) =>
      syncNativeKeyInput(ev && 'relatedTarget' in ev ? { inputFocused: isEditableElement(ev.relatedTarget) } : {}),
    );
    document.addEventListener?.('focusin', (ev) => {
      if (ev?.target && isEditableElement(ev.target)) {
        syncNativeKeyInput({ inputFocused: true });
      } else {
        syncNativeKeyInput();
      }
    });
    document.addEventListener?.('focusout', (ev) => {
      if (ev && 'relatedTarget' in ev) {
        syncNativeKeyInput({ inputFocused: isEditableElement(ev.relatedTarget) });
      } else {
        syncNativeKeyInput();
      }
    });
    el.handbackNote?.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Enter') {
        ev.preventDefault();
        void handBackToAgent();
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        el.handbackNote?.blur?.();
        syncNativeKeyInput();
      }
    });

    el.zoomBadge?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      resetZoom();
    });

    el.btnPause?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      applyPausedState(!state.paused);
    });

    el.btnRecord?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void toggleRecording();
    });

    el.recBadge?.addEventListener('pointerdown', (ev) => {
      ev.stopPropagation();
    });
    el.recBadge?.addEventListener('dblclick', (ev) => {
      ev.stopPropagation();
    });
    el.recBadge?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void toggleRecording();
    });

    el.btnClose?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      closePip();
    });

    el.btnStop?.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      if (!state.stopArmed) {
        state.stopArmed = true;
        el.btnStop.classList.add('armed');
        el.shell?.classList.add('controls-pinned');
        if (el.stopGlyph) el.stopGlyph.textContent = t('pip.ui.stop_confirm');
        refreshControlTips();
        scheduleHitRegionsSync();
        clearTimeout(state.stopTimer);
        state.stopTimer = setTimeout(() => {
          state.stopArmed = false;
          el.btnStop.classList.remove('armed');
          el.shell?.classList.remove('controls-pinned');
          if (el.stopGlyph) el.stopGlyph.innerHTML = ICONS.stop;
          refreshControlTips();
          scheduleHitRegionsSync();
        }, 3500);
        return;
      }
      clearTimeout(state.stopTimer);
      state.stopArmed = false;
      el.btnStop.classList.remove('armed');
      el.shell?.classList.remove('controls-pinned');
      if (el.stopGlyph) el.stopGlyph.innerHTML = ICONS.stop;
      refreshControlTips();
      scheduleHitRegionsSync();
      try {
        const res = await apiFetch('/api/revoke', { method: 'POST', body: '{}' });
        let data = null;
        try {
          data = await res.json();
        } catch {
          data = null;
        }
        if (!res.ok || (data && data.ok === false)) {
          showMiniToast(t('pip.ui.toast_stop_fail', { err: data?.error || `HTTP ${res.status}` }), { isError: true });
          return;
        }
        state.actionLabel = t('pip.ui.stopped');
        updateLabel();
      } catch (err) {
        showMiniToast(t('pip.ui.toast_stop_fail', { err: err?.message || 'network_error' }), { isError: true });
      }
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

    let windowDragging = false;
    let activeDragPointerId = null;

    el.viewport?.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      if (state.takeover && state.expanded) return;
      if (state.expanded && state.zoom > 1.02) {
        state.panning = true;
        el.viewport.classList.add('dragging');
        reportNativeCursor('grabbing');
        state.panStart = { x: ev.clientX, y: ev.clientY, panX: state.panX, panY: state.panY };
        try {
          el.viewport.setPointerCapture(ev.pointerId);
        } catch {
          // Ignore capture failures in unsupported webviews.
        }
      } else if (NATIVE_HOST) {
        windowDragging = true;
        activeDragPointerId = ev.pointerId;
        el.viewport.classList.add('dragging');
        reportNativeCursor('grabbing');
        try {
          el.viewport.setPointerCapture(ev.pointerId);
        } catch {
          // Ignore capture failures.
        }
        NATIVE_HOST.postMessage({ action: 'dragStart' });
      }
    });

    el.viewport?.addEventListener('pointermove', (ev) => {
      if (state.panning) {
        state.panX = state.panStart.panX + (ev.clientX - state.panStart.x);
        state.panY = state.panStart.panY + (ev.clientY - state.panStart.y);
        clampPan();
        scheduleRender();
        return;
      }
      if (windowDragging && NATIVE_HOST) {
        NATIVE_HOST.postMessage({ action: 'dragMove' });
      }
    });

    const endDragOrPan = (ev) => {
      if (state.panning) {
        state.panning = false;
        el.viewport?.classList.remove('dragging');
        lastReportedCursor = '';
        reportNativeCursor('grab');
      }
      if (windowDragging) {
        windowDragging = false;
        el.viewport?.classList.remove('dragging');
        lastReportedCursor = '';
        if (NATIVE_HOST) NATIVE_HOST.postMessage({ action: 'dragEnd' });
      }
      if (activeDragPointerId !== null && ev?.pointerId === activeDragPointerId) {
        try {
          el.viewport?.releasePointerCapture(activeDragPointerId);
        } catch {
          // Ignore.
        }
        activeDragPointerId = null;
      }
    };

    let windowResizing = false;
    let activeResizePointerId = null;

    el.resizeGrip?.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || !NATIVE_HOST) return;
      ev.preventDefault();
      ev.stopPropagation();
      windowResizing = true;
      activeResizePointerId = ev.pointerId;
      el.resizeGrip.classList.add('resizing');
      reportNativeCursor('nwse-resize');
      try {
        el.resizeGrip.setPointerCapture(ev.pointerId);
      } catch {
        // Ignore capture failures.
      }
      NATIVE_HOST.postMessage({ action: 'resizeStart' });
    });

    el.resizeGrip?.addEventListener('pointermove', (ev) => {
      if (!windowResizing || !NATIVE_HOST) return;
      ev.stopPropagation();
      NATIVE_HOST.postMessage({ action: 'resizeMove' });
    });

    const endResize = (ev) => {
      if (!windowResizing) return;
      windowResizing = false;
      el.resizeGrip?.classList.remove('resizing');
      lastReportedCursor = '';
      if (NATIVE_HOST) NATIVE_HOST.postMessage({ action: 'resizeEnd' });
      if (activeResizePointerId !== null && (!ev || ev.pointerId === activeResizePointerId)) {
        try {
          el.resizeGrip?.releasePointerCapture(activeResizePointerId);
        } catch {
          // Ignore.
        }
        activeResizePointerId = null;
      }
    };

    el.resizeGrip?.addEventListener('pointerup', endResize);
    el.resizeGrip?.addEventListener('pointercancel', endResize);
    el.resizeGrip?.addEventListener('dblclick', (ev) => ev.stopPropagation());

    el.viewport?.addEventListener('pointerup', endDragOrPan);
    el.viewport?.addEventListener('pointercancel', endDragOrPan);
    window.addEventListener('mouseup', () => {
      if (state.panning || windowDragging) endDragOrPan(null);
      if (windowResizing) endResize(null);
    });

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

    const syncHoverCursor = (ev) => {
      if (windowResizing) {
        reportNativeCursor('nwse-resize');
        return;
      }
      if (windowDragging || state.panning) {
        reportNativeCursor('grabbing');
        return;
      }
      const target = ev.target instanceof Element ? ev.target : null;
      if (target?.closest('#pip-resize-grip')) {
        setHoveredInteractive(el.resizeGrip);
        reportNativeCursor('nwse-resize');
      } else {
        const clickable =
          target?.closest(
            'button, input, .pip-btn, .pip-unlock-btn, .pip-zoom-pill, .pip-top-status, .pip-rec-badge, .pip-toast-action, .pip-gr-btn, .pip-paused-btn, .pip-paused-note, .pip-handback-btn, .pip-handback-note',
          ) || null;
        if (clickable) {
          setHoveredInteractive(clickable);
          reportNativeCursor('pointer');
        } else {
          setHoveredInteractive(null);
          reportNativeCursor(state.takeover && state.expanded ? 'pointer' : 'grab');
        }
      }
    };
    el.shell?.addEventListener('pointermove', syncHoverCursor);
    el.shell?.addEventListener('pointerover', syncHoverCursor);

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

  window.__agyPipPointerMove = function (x, y) {
    if (panelHidden || typeof document.elementFromPoint !== 'function') {
      setHoveredInteractive(null);
      return;
    }
    const hit = document.elementFromPoint(Number(x), Number(y));
    const interactive =
      hit && typeof hit.closest === 'function'
        ? hit.closest(
            '.pip-btn, .pip-resize-grip, .pip-zoom-pill, .pip-unlock-btn, .pip-top-status, .pip-rec-badge, .pip-toast-action, .pip-gr-btn, .pip-paused-btn, .pip-paused-note, .pip-handback-btn, .pip-handback-note',
          )
        : null;
    setHoveredInteractive(interactive);
  };

  window.__agyPipKeyEquivalent = function (ev) {
    if (!ev || typeof ev !== 'object') return false;
    if (isLocalInputFocused()) return false;
    if (!state.takeover || !state.expanded) return false;
    if (typeof SHARED?.mapKeyboardEventToTakeover !== 'function') return false;
    const mapped = SHARED.mapKeyboardEventToTakeover(ev);
    if (!mapped) return false;
    void sendTakeoverInput(mapped);
    return true;
  };

  window.__agyPipOpenContextMenu = function () {
    return openContextMenu();
  };

  window.__agyPipMenuAction = function (action, payload = {}) {
    switch (action) {
      case 'selectWindow':
        void selectTargetWindow(payload?.pid, payload?.windowId);
        break;
      case 'moveToMain':
        void moveSelectedWindow('main', payload);
        break;
      case 'moveToDisplay':
        void moveSelectedWindow('display', payload);
        break;
      case 'toggleGhostMode': {
        const hasExplicit = typeof payload?.enabled === 'boolean';
        applyGhostMode(hasExplicit ? payload.enabled : !state.ghostMode, { notifyNative: !hasExplicit });
        break;
      }
      case 'toggleRecording':
        void toggleRecording();
        break;
      case 'openSettings':
        void openSettingsPage();
        break;
      case 'resetLayout':
        resetZoom();
        scheduleHitRegionsSync({ delayed: true });
        break;
      case 'snapCorner':
        if (NATIVE_HOST && typeof payload?.corner === 'string') {
          NATIVE_HOST.postMessage({ action: 'snapToCorner', corner: payload.corner });
        }
        break;
      default:
        break;
    }
  };

  window.__agyPipHover = function (inside) {
    el.shell?.classList.toggle('is-hovered', Boolean(inside));
    if (inside) {
      scheduleHitRegionsSync({ delayed: true });
    } else {
      setHoveredInteractive(null);
      lastReportedCursor = '';
    }
  };

  window.__agyPipCursor = function (payload) {
    applyAgentCursorEvent(payload);
  };

  window.__agyPipSync = function (opts = {}) {
    let unhidden = false;
    if (typeof opts.hidden === 'boolean') {
      const wasHidden = panelHidden;
      panelHidden = opts.hidden;
      if (panelHidden) {
        clearTimeout(frameTimer);
        clearTimeout(hitRegionTimer);
        clearActionPeek();
        hideAgentCursor();
        setTakeoverMode(false, { silent: true });
        if (isLocalInputFocused()) document.activeElement?.blur?.();
        syncNativeKeyInput({
          force: lastNativeKeyInputEnabled === true || lastNativeKeyInputIntercept === true,
          disable: true,
        });
        if (frameAbort) frameAbort.abort();
      } else if (wasHidden) {
        unhidden = true;
      }
    }
    if (typeof opts.virtualCursor === 'boolean') {
      state.virtualCursorEnabled = opts.virtualCursor;
      if (!state.virtualCursorEnabled) hideAgentCursor();
    }
    if (typeof opts.nativeCursorComposited === 'boolean') {
      state.nativeCursorComposited = opts.nativeCursorComposited;
      if (state.nativeStream && state.nativeCursorComposited) hideAgentCursor();
    }
    if (typeof opts.expanded === 'boolean') {
      const changed = opts.expanded !== state.expanded;
      state.expanded = opts.expanded;
      if (changed) resetZoom();
      syncExpandedUi();
    }
    if (typeof opts.pinned === 'boolean') {
      state.pinned = opts.pinned;
      syncPinnedUi();
    }
    if (typeof opts.ghostMode === 'boolean') {
      applyGhostMode(opts.ghostMode, { notifyNative: false });
    }
    if (typeof opts.nativeStream === 'boolean') {
      if (!opts.nativeStream) state.nativeCursorComposited = false;
      applyNativeStreamMode(opts.nativeStream, Number(opts.nativeFps) || 0);
      if (state.nativeStream && state.nativeCursorComposited) hideAgentCursor();
    }
    if (typeof opts.paused === 'boolean') {
      applyPausedState(opts.paused, { notifyNative: false });
    }
    if (unhidden) {
      scheduleHitRegionsSync({ delayed: true });
      if (!state.nativeStream && !state.paused) {
        state.lastEtag = '';
        scheduleNextFrame(15);
      }
    }
  };

  window.__agyPipRefresh = function (opts = {}) {
    panelHidden = false;
    if (typeof opts.virtualCursor === 'boolean') {
      state.virtualCursorEnabled = opts.virtualCursor;
      if (!state.virtualCursorEnabled) hideAgentCursor();
    }
    if (typeof opts.nativeCursorComposited === 'boolean') {
      state.nativeCursorComposited = opts.nativeCursorComposited;
      if (state.nativeStream && state.nativeCursorComposited) hideAgentCursor();
    }
    if (typeof opts.expanded === 'boolean') {
      const changed = opts.expanded !== state.expanded;
      state.expanded = opts.expanded;
      if (changed) resetZoom();
      syncExpandedUi();
    }
    if (typeof opts.pinned === 'boolean') {
      state.pinned = opts.pinned;
      syncPinnedUi();
    }
    if (typeof opts.ghostMode === 'boolean') {
      applyGhostMode(opts.ghostMode, { notifyNative: false });
    }
    if (typeof opts.nativeStream === 'boolean') {
      if (!opts.nativeStream) state.nativeCursorComposited = false;
      applyNativeStreamMode(opts.nativeStream, Number(opts.nativeFps) || 0);
      if (state.nativeStream && state.nativeCursorComposited) hideAgentCursor();
    }
    if (typeof opts.paused === 'boolean') {
      applyPausedState(opts.paused, { notifyNative: false });
    }
    syncSettings().then(() => pollState()).then(() => {
      if (!panelHidden && !state.nativeStream && !state.paused) scheduleNextFrame(15);
    });
  };

  function parseSseData(ev) {
    try {
      return ev && typeof ev.data === 'string' ? JSON.parse(ev.data) : null;
    } catch {
      return null;
    }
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
    if (unloaded || sseReconnectTimer || typeof EventSource !== 'function') return;
    const waitMs = sseRetryMs;
    sseRetryMs = Math.min(15_000, Math.round(sseRetryMs * 1.7));
    sseReconnectTimer = setTimeout(() => {
      sseReconnectTimer = null;
      connectSse();
    }, waitMs);
  }

  function connectSse() {
    if (unloaded || typeof EventSource !== 'function') return;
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
      const payload = parseSseData(ev);
      if (typeof payload?.pip?.activeConversationId === 'string') {
        state.conversationId = payload.pip.activeConversationId.trim();
      }
      if (payload?.coop && typeof payload.coop === 'object') {
        applyCoopState(payload.coop);
      }
    });

    es.addEventListener?.('coop', (ev) => {
      if (sseSource !== es) return;
      const payload = parseSseData(ev);
      if (payload) applyCoopState(payload, { notifyReasonToast: true });
    });

    es.addEventListener?.('guardrail', (ev) => {
      if (sseSource !== es) return;
      const payload = parseSseData(ev);
      if (payload) applyGuardrailEvent(payload);
    });

    es.addEventListener?.('annotations', (ev) => {
      if (sseSource !== es) return;
      const payload = parseSseData(ev);
      if (payload) state.coop.activeAnnotations = payload;
    });

    es.addEventListener?.('recording', (ev) => {
      if (sseSource !== es) return;
      const payload = parseSseData(ev);
      if (payload) applyRecordingState(payload);
    });

    es.addEventListener?.('cursor', (ev) => {
      if (sseSource !== es) return;
      const payload = parseSseData(ev);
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
      const payload = parseSseData(ev);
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
      const payload = parseSseData(ev);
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
    syncNativeKeyInput({
      force: lastNativeKeyInputEnabled === true || lastNativeKeyInputIntercept === true,
      disable: true,
    });
    takeoverDragTracker?.destroy?.();
    takeoverDragTracker = null;
    virtualCursor?.destroy?.();
    clearTimeout(frameTimer);
    clearTimeout(hitRegionTimer);
    clearTimeout(toastTimer);
    clearTimeout(state.stopTimer);
    clearTimeout(takeoverClickTimer);
    takeoverClickTimer = null;
    clearTimeout(takeoverWheelTimer);
    takeoverWheelTimer = null;
    pendingTakeoverWheel = null;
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

  I18N?.applyDom();
  applyGhostMode(state.ghostMode, { notifyNative: false });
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
  I18N?.onChange(() => {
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

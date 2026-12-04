// Ultra-clean Codex-style Floating PiP frontend controller (`src/sidecar/ui/pip.js`).
// Classic IIFE (zero ES module imports) so it runs identically in WKWebView, Electron, and Chromium.
(function () {
  const BOOT = window.__AGY_CU_BOOT__ || {};
  const SHARED = window.AgyCuShared;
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
    appName: '',
    actionLabel: '',
    expanded: false,
    pinned: false,
    ghostMode: readStoredGhostMode(),
    virtualCursorEnabled: true,
    nativeCursorComposited: false,
    cursorSourceSize: null,
    agentCursor: null,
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
    btnPause: document.getElementById('pip-pause'),
    pauseGlyph: document.getElementById('pip-pause-glyph'),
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
  };

  let frameAbort = null;
  let frameTimer = null;
  let rafId = 0;
  let toastTimer = null;
  let recTickTimer = null;
  let pollIntervalTimer = null;
  let sseSource = null;
  let sseReconnectTimer = null;
  let sseConnected = false;
  let sseRetryMs = 1500;
  let pollTickCount = 0;
  let unloaded = false;
  let lastSurfacedRecError = '';
  let actionPeekTimer = null;
  let agentCursorFadeTimer = null;
  let agentCursorClickTimer = null;
  let agentTrailFadeTimer = null;
  let lastAgentCursorSeq = 0;
  let lastPeekActionLabel = '';
  let panelHidden = false;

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

  function hideAgentCursor() {
    clearTimeout(agentCursorFadeTimer);
    clearTimeout(agentCursorClickTimer);
    clearTimeout(agentTrailFadeTimer);
    agentCursorFadeTimer = null;
    agentCursorClickTimer = null;
    agentTrailFadeTimer = null;
    el.agentCursor?.classList?.remove('visible', 'clicking', 'instant');
    el.agentRipple?.classList?.remove('active', 'double', 'right', 'soft');
    el.agentTrail?.classList?.remove('visible');
  }

  function mapNormalizedCursorPoint(nx, ny) {
    const rect = el.viewport?.getBoundingClientRect?.();
    if (!rect || rect.width < 4 || rect.height < 4) return null;
    const boxW = rect.width;
    const boxH = rect.height;
    const srcW = state.cursorSourceSize?.width || state.bitmap?.width || 0;
    const srcH = state.cursorSourceSize?.height || state.bitmap?.height || 0;
    let vw = boxW;
    let vh = boxH;
    let vx = 0;
    let vy = 0;
    if (srcW > 0 && srcH > 0) {
      const srcAspect = srcW / srcH;
      const boxAspect = boxW / boxH;
      if (srcAspect > boxAspect) {
        vh = boxW / srcAspect;
        vy = (boxH - vh) / 2;
      } else {
        vw = boxH * srcAspect;
        vx = (boxW - vw) / 2;
      }
    }
    const rawX = vx + Math.max(0, Math.min(1, nx)) * vw;
    const rawY = vy + Math.max(0, Math.min(1, ny)) * vh;
    const zoom = state.expanded ? state.zoom : 1;
    const panX = state.expanded ? state.panX : 0;
    const panY = state.expanded ? state.panY : 0;
    return {
      x: Math.round((boxW / 2 + (rawX - boxW / 2) * zoom + panX) * 10) / 10,
      y: Math.round((boxH / 2 + (rawY - boxH / 2) * zoom + panY) * 10) / 10,
    };
  }

  function repositionAgentCursor({ instant = true } = {}) {
    if (!state.virtualCursorEnabled || panelHidden || !state.agentCursor || !el.agentCursor) return;
    if (!el.agentCursor.classList?.contains('visible')) return;
    const pt = mapNormalizedCursorPoint(state.agentCursor.nx, state.agentCursor.ny);
    if (!pt) return;
    if (instant) el.agentCursor.classList.add('instant');
    else el.agentCursor.classList.remove('instant');
    if (el.agentCursor.style) {
      el.agentCursor.style.transform = `translate3d(${pt.x}px, ${pt.y}px, 0)`;
    }
  }

  function applyAgentCursorEvent(payload) {
    if (!payload || typeof payload !== 'object') return;
    if (!state.virtualCursorEnabled || (state.nativeStream && state.nativeCursorComposited) || panelHidden || !el.agentCursor) {
      hideAgentCursor();
      return;
    }
    const seq = Number(payload.seq || 0);
    if (seq > 0 && seq <= lastAgentCursorSeq) return;
    const ts = Number(payload.ts || 0);
    if (ts > 0 && Date.now() - ts > 4_500) return;

    const nx = Number(payload.nx);
    const ny = Number(payload.ny);
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) return;

    if (seq > 0) lastAgentCursorSeq = seq;
    const sw = Number(payload.sourceWidth || 0);
    const sh = Number(payload.sourceHeight || 0);
    if (sw > 16 && sh > 16) {
      state.cursorSourceSize = { width: sw, height: sh };
    }
    const action = String(payload.action || 'click');
    const button = String(payload.button || 'left');
    const fromNx = payload.fromNx !== null && payload.fromNx !== undefined ? Number(payload.fromNx) : null;
    const fromNy = payload.fromNy !== null && payload.fromNy !== undefined ? Number(payload.fromNy) : null;
    const nowMs = Date.now();
    const prevCursor = state.agentCursor;
    const isNearDupRipple =
      Boolean(prevCursor) &&
      prevCursor.action === action &&
      nowMs - (prevCursor.at || 0) < 220 &&
      Math.hypot(nx - prevCursor.nx, ny - prevCursor.ny) < 0.015;
    state.agentCursor = { nx, ny, action, button, at: nowMs };

    const targetPt = mapNormalizedCursorPoint(nx, ny);
    if (!targetPt) return;

    const wasVisible = Boolean(el.agentCursor.classList?.contains('visible'));
    const hasDragFrom =
      action === 'drag' &&
      fromNx !== null &&
      fromNy !== null &&
      Number.isFinite(fromNx) &&
      Number.isFinite(fromNy);

    if (hasDragFrom) {
      const fromPt = mapNormalizedCursorPoint(fromNx, fromNy);
      if (fromPt && el.agentCursor.style) {
        el.agentCursor.classList.add('instant', 'visible');
        el.agentCursor.style.transform = `translate3d(${fromPt.x}px, ${fromPt.y}px, 0)`;
        if (el.agentTrailLine && el.agentTrail) {
          el.agentTrailLine.setAttribute?.('x1', String(fromPt.x));
          el.agentTrailLine.setAttribute?.('y1', String(fromPt.y));
          el.agentTrailLine.setAttribute?.('x2', String(targetPt.x));
          el.agentTrailLine.setAttribute?.('y2', String(targetPt.y));
          el.agentTrail.classList.add('visible');
          clearTimeout(agentTrailFadeTimer);
          agentTrailFadeTimer = setTimeout(() => el.agentTrail?.classList?.remove('visible'), 900);
        }
        requestAnimationFrame(() => {
          el.agentCursor?.classList?.remove('instant');
          if (el.agentCursor?.style) {
            el.agentCursor.style.transform = `translate3d(${targetPt.x}px, ${targetPt.y}px, 0)`;
          }
        });
      }
    } else {
      el.agentTrail?.classList?.remove('visible');
      if (!wasVisible) {
        el.agentCursor.classList.add('instant');
      } else {
        el.agentCursor.classList.remove('instant');
      }
      if (el.agentCursor.style) {
        el.agentCursor.style.transform = `translate3d(${targetPt.x}px, ${targetPt.y}px, 0)`;
      }
      el.agentCursor.classList.add('visible');
      if (!wasVisible) {
        requestAnimationFrame(() => el.agentCursor?.classList?.remove('instant'));
      }
    }

    // Tactile press & ripple effect (deduplicate when authoritative screen probe immediately confirms same point)
    if (!isNearDupRipple) {
      el.agentCursor.classList.add('clicking');
      clearTimeout(agentCursorClickTimer);
      agentCursorClickTimer = setTimeout(() => el.agentCursor?.classList?.remove('clicking'), 140);

      if (el.agentRipple) {
        el.agentRipple.classList.remove('active', 'double', 'right', 'soft');
        el.agentRipple.style?.setProperty?.('--rx', `${targetPt.x}px`);
        el.agentRipple.style?.setProperty?.('--ry', `${targetPt.y}px`);
        if (action === 'double_click') el.agentRipple.classList.add('double');
        if (action === 'right_click' || button === 'right') el.agentRipple.classList.add('right');
        if (action === 'scroll' || action === 'type_text' || action === 'set_value') {
          el.agentRipple.classList.add('soft');
        }
        void el.agentRipple.offsetWidth;
        el.agentRipple.classList.add('active');
      }
    }

    clearTimeout(agentCursorFadeTimer);
    agentCursorFadeTimer = setTimeout(() => {
      agentCursorFadeTimer = null;
      el.agentCursor?.classList?.remove('visible', 'clicking');
      el.agentTrail?.classList?.remove('visible');
    }, 3_800);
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
      : [el.btnPin, el.btnSnap, el.btnFocus, el.btnExpand, el.btnPause, el.btnRecord, el.btnStop, el.btnClose].filter(Boolean);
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

  function syncExpandedUi() {
    el.shell?.classList.toggle('expanded', state.expanded);
    if (el.expandGlyph) {
      el.expandGlyph.innerHTML = state.expanded ? ICONS.restore : ICONS.expand;
    }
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
    if (el.btnPause) {
      el.btnPause.dataset.tip = state.paused ? t('pip.ui.tip_resume') : t('pip.ui.tip_pause');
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
      el.hint.textContent = state.expanded ? t('pip.ui.hint_expanded') : t('pip.ui.hint_compact');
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
    if (NATIVE_HOST) {
      NATIVE_HOST.postMessage({ action: 'close' });
    } else {
      window.close();
    }
  }

  async function syncSettings() {
    try {
      const res = await apiFetch('/api/settings');
      if (!res.ok) return;
      const data = await res.json();
      const s = data?.settings;
      if (!s) return;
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
      const data = await res.json();
      if (!data.ok) return;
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
      if (pipSt.activeTargetBounds?.width > 16 && pipSt.activeTargetBounds?.height > 16) {
        state.cursorSourceSize = {
          width: pipSt.activeTargetBounds.width,
          height: pipSt.activeTargetBounds.height,
        };
      }
      if (pipSt.cursor && state.virtualCursorEnabled) {
        applyAgentCursorEvent(pipSt.cursor);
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
        const changed =
          !state.selected ||
          state.selected.pid !== preferred.pid ||
          state.selected.windowId !== preferred.windowId;
        if (changed) {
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
      } else {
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

    el.viewport?.addEventListener('dblclick', () => {
      if (state.expanded && state.zoom > 1.02) {
        resetZoom();
      } else {
        toggleExpand();
      }
    });

    // Cursor-pivot wheel zoom in expanded PiP mode
    el.viewport?.addEventListener(
      'wheel',
      (ev) => {
        if (!state.expanded) return;
        ev.preventDefault();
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
      if (ev.key === 'Escape') {
        if (state.expanded) toggleExpand();
        else closePip();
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
          target?.closest('button, .pip-btn, .pip-unlock-btn, .pip-zoom-pill, .pip-top-status, .pip-rec-badge, .pip-toast-action') ||
          null;
        if (clickable) {
          setHoveredInteractive(clickable);
          reportNativeCursor('pointer');
        } else {
          setHoveredInteractive(null);
          reportNativeCursor('grab');
        }
      }
    };
    el.shell?.addEventListener('pointermove', syncHoverCursor);
    el.shell?.addEventListener('pointerover', syncHoverCursor);
    el.shell?.addEventListener('mousemove', syncHoverCursor);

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
        ? hit.closest('.pip-btn, .pip-resize-grip, .pip-zoom-pill, .pip-unlock-btn, .pip-top-status, .pip-rec-badge, .pip-toast-action')
        : null;
    setHoveredInteractive(interactive);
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
    es.addEventListener?.('connected', markConnected);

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

    es.addEventListener?.('state-hint', () => {
      if (sseSource !== es || panelHidden) return;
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
    clearTimeout(frameTimer);
    clearTimeout(hitRegionTimer);
    clearTimeout(toastTimer);
    clearTimeout(state.stopTimer);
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
  syncTopStatusUi();
  syncRecordingUi();
  I18N?.onChange(() => {
    syncExpandedUi();
    syncPinnedUi();
    syncFocusUi();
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

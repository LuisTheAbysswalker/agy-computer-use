// macOS WKWebView native host bridge, hit-region/tooltip geometry, key-input arbitration,
// native NSMenu builders, pointer drag/resize gestures, and `window.__agyPip*` callbacks
// for Floating PiP (`src/sidecar/ui/pip-native.js`).
// Classic IIFE (zero ES module imports) so it runs identically in WKWebView, Electron, and Chromium.
(function (globalScope) {
  const SHELL_CLICKABLE_SELECTOR =
    'button, input, .pip-btn, .pip-unlock-btn, .pip-zoom-pill, .pip-top-status, .pip-rec-badge, .pip-toast-action, .pip-gr-btn, .pip-paused-btn, .pip-paused-note, .pip-handback-btn, .pip-handback-note';
  const NATIVE_POINTER_INTERACTIVE_SELECTOR =
    '.pip-btn, .pip-resize-grip, .pip-zoom-pill, .pip-unlock-btn, .pip-top-status, .pip-rec-badge, .pip-toast-action, .pip-gr-btn, .pip-paused-btn, .pip-paused-note, .pip-handback-btn, .pip-handback-note';

  function createPipNativeBridge({
    state,
    el,
    shared = null,
    tf = (_key, fallback) => fallback,
    nativeHost: nativeHostOverride,
    isPanelHidden = () => false,
    setPanelHidden = () => {},
    callbacks = {},
  } = {}) {
    const doc = globalScope.document;
    const nativeHost =
      nativeHostOverride !== undefined
        ? nativeHostOverride
        : globalScope.webkit?.messageHandlers?.pipHost || null;

    if (nativeHost) {
      doc?.documentElement?.classList?.add('native-host');
      (el?.shell || doc?.getElementById?.('pip-shell'))?.classList?.add('native-host');
    }

    let lastReportedCursor = '';
    let lastHitRegionsSig = '';
    let hitRegionTimer = null;
    let hoveredInteractiveEl = null;
    let lastNativeKeyInputEnabled = null;
    let lastNativeKeyInputIntercept = null;
    let windowDragging = false;
    let activeDragPointerId = null;
    let windowResizing = false;
    let activeResizePointerId = null;

    function postNative(payload) {
      if (!nativeHost) return false;
      nativeHost.postMessage(payload);
      return true;
    }

    function reportNativeCursor(kind) {
      if (!nativeHost || kind === lastReportedCursor) return;
      lastReportedCursor = kind;
      nativeHost.postMessage({ action: 'setCursor', kind });
    }

    function resetReportedCursor() {
      lastReportedCursor = '';
    }

    function clearPendingTimers() {
      clearTimeout(hitRegionTimer);
      hitRegionTimer = null;
    }

    function getControlButtons() {
      const btnNodes =
        typeof doc?.querySelectorAll === 'function'
          ? Array.from(doc.querySelectorAll('.pip-hover-controls .pip-btn'))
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
        globalScope.innerWidth ||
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
      if (!isPanelHidden()) updateControlTooltipsLayout();
      if (!nativeHost || isPanelHidden()) return;
      const pointer = [];
      for (const btn of getControlButtons()) {
        const r = collectRect(btn, 1);
        if (r) pointer.push(r);
      }
      const expandedCoopInputs = state.expanded ? [el.pausedNote, el.handbackNote] : [];
      for (const node of [
        el.zoomBadge,
        el.btnUnlockGpu,
        el.topStatus,
        el.recBadge,
        el.toastActionBtn,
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
        const r = collectRect(node, 2);
        if (r) pointer.push(r);
      }

      const resize = [];
      const gripRect = collectRect(el.resizeGrip, 2);
      if (gripRect) resize.push(gripRect);

      const payload = { action: 'setHitRegions', pointer, resize };
      const sig = JSON.stringify(payload);
      if (!force && sig === lastHitRegionsSig) return;
      lastHitRegionsSig = sig;
      nativeHost.postMessage(payload);
    }

    function scheduleHitRegionsSync({ delayed = false } = {}) {
      if (isPanelHidden()) return;
      if (!nativeHost) {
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
      const active = overrideActive !== undefined ? overrideActive : doc?.activeElement;
      return isEditableElement(active);
    }

    function syncNativeKeyInput({ force = false, disable = false, inputFocused } = {}) {
      if (!nativeHost) return;
      const localInput = typeof inputFocused === 'boolean' ? inputFocused : isLocalInputFocused();
      const wantEnabled = Boolean(!isPanelHidden() && !disable && state.expanded && (state.takeover || localInput));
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
      nativeHost.postMessage({
        action: 'setKeyInput',
        enabled: wantEnabled,
        interceptShortcuts: wantIntercept,
      });
    }

    function disableNativeKeyInput() {
      syncNativeKeyInput({
        force: lastNativeKeyInputEnabled === true || lastNativeKeyInputIntercept === true,
        disable: true,
      });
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
      if (!nativeHost) return false;
      const items = buildWindowMenuItems();
      const rect = typeof el.topStatus?.getBoundingClientRect === 'function' ? el.topStatus.getBoundingClientRect() : null;
      nativeHost.postMessage({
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

    function openContextMenu() {
      if (!nativeHost) return false;
      const items = buildWindowMenuItems();
      nativeHost.postMessage({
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

    function applySyncOptions(opts) {
      if (typeof opts.virtualCursor === 'boolean') {
        state.virtualCursorEnabled = opts.virtualCursor;
        if (!state.virtualCursorEnabled) callbacks.hideAgentCursor?.();
      }
      if (typeof opts.nativeCursorComposited === 'boolean') {
        state.nativeCursorComposited = opts.nativeCursorComposited;
        if (state.nativeStream && state.nativeCursorComposited) callbacks.hideAgentCursor?.();
      }
      if (typeof opts.expanded === 'boolean') {
        const changed = opts.expanded !== state.expanded;
        state.expanded = opts.expanded;
        if (changed) callbacks.resetZoom?.();
        callbacks.syncExpandedUi?.();
      }
      if (typeof opts.pinned === 'boolean') {
        state.pinned = opts.pinned;
        callbacks.syncPinnedUi?.();
      }
      if (typeof opts.ghostMode === 'boolean') {
        callbacks.applyGhostMode?.(opts.ghostMode, { notifyNative: false });
      }
      if (typeof opts.nativeStream === 'boolean') {
        if (!opts.nativeStream) state.nativeCursorComposited = false;
        callbacks.applyNativeStreamMode?.(opts.nativeStream, Number(opts.nativeFps) || 0);
        if (state.nativeStream && state.nativeCursorComposited) callbacks.hideAgentCursor?.();
      }
      if (typeof opts.paused === 'boolean') {
        callbacks.applyPausedState?.(opts.paused, { notifyNative: false });
      }
    }

    function wireFocusListeners() {
      for (const noteEl of [el.pausedNote, el.handbackNote]) {
        noteEl?.addEventListener('focus', () => syncNativeKeyInput({ inputFocused: true }));
        noteEl?.addEventListener('blur', (ev) =>
          syncNativeKeyInput(ev && 'relatedTarget' in ev ? { inputFocused: isEditableElement(ev.relatedTarget) } : {}),
        );
      }
      doc?.addEventListener?.('focusin', (ev) => {
        if (ev?.target && isEditableElement(ev.target)) {
          syncNativeKeyInput({ inputFocused: true });
        } else {
          syncNativeKeyInput();
        }
      });
      doc?.addEventListener?.('focusout', (ev) => {
        if (ev && 'relatedTarget' in ev) {
          syncNativeKeyInput({ inputFocused: isEditableElement(ev.relatedTarget) });
        } else {
          syncNativeKeyInput();
        }
      });
    }

    function wirePointerGestures() {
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
        } else if (nativeHost) {
          windowDragging = true;
          activeDragPointerId = ev.pointerId;
          el.viewport.classList.add('dragging');
          reportNativeCursor('grabbing');
          try {
            el.viewport.setPointerCapture(ev.pointerId);
          } catch {
            // Ignore capture failures.
          }
          nativeHost.postMessage({ action: 'dragStart' });
        }
      });

      el.viewport?.addEventListener('pointermove', (ev) => {
        if (state.panning) {
          state.panX = state.panStart.panX + (ev.clientX - state.panStart.x);
          state.panY = state.panStart.panY + (ev.clientY - state.panStart.y);
          callbacks.clampPan?.();
          callbacks.scheduleRender?.();
          return;
        }
        if (windowDragging && nativeHost) {
          nativeHost.postMessage({ action: 'dragMove' });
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
          if (nativeHost) nativeHost.postMessage({ action: 'dragEnd' });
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

      el.resizeGrip?.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0 || !nativeHost) return;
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
        nativeHost.postMessage({ action: 'resizeStart' });
      });

      el.resizeGrip?.addEventListener('pointermove', (ev) => {
        if (!windowResizing || !nativeHost) return;
        ev.stopPropagation();
        nativeHost.postMessage({ action: 'resizeMove' });
      });

      const endResize = (ev) => {
        if (!windowResizing) return;
        windowResizing = false;
        el.resizeGrip?.classList.remove('resizing');
        lastReportedCursor = '';
        if (nativeHost) nativeHost.postMessage({ action: 'resizeEnd' });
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
      globalScope.addEventListener?.('mouseup', () => {
        if (state.panning || windowDragging) endDragOrPan(null);
        if (windowResizing) endResize(null);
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
        const ElementCtor = globalScope.Element;
        const target = ElementCtor && ev.target instanceof ElementCtor ? ev.target : null;
        if (target?.closest('#pip-resize-grip')) {
          setHoveredInteractive(el.resizeGrip);
          reportNativeCursor('nwse-resize');
        } else {
          const clickable = target?.closest(SHELL_CLICKABLE_SELECTOR) || null;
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
    }

    function registerWindowCallbacks() {
      globalScope.__agyPipPointerMove = function (x, y) {
        if (isPanelHidden() || typeof doc?.elementFromPoint !== 'function') {
          setHoveredInteractive(null);
          return;
        }
        const hit = doc.elementFromPoint(Number(x), Number(y));
        const interactive =
          hit && typeof hit.closest === 'function'
            ? hit.closest(NATIVE_POINTER_INTERACTIVE_SELECTOR)
            : null;
        setHoveredInteractive(interactive);
      };

      globalScope.__agyPipKeyEquivalent = function (ev) {
        if (!ev || typeof ev !== 'object') return false;
        if (isLocalInputFocused()) return false;
        if (!state.takeover || !state.expanded) return false;
        if (typeof shared?.mapKeyboardEventToTakeover !== 'function') return false;
        const mapped = shared.mapKeyboardEventToTakeover(ev);
        if (!mapped) return false;
        void callbacks.sendTakeoverInput?.(mapped);
        return true;
      };

      globalScope.__agyPipOpenContextMenu = function () {
        return openContextMenu();
      };

      globalScope.__agyPipMenuAction = function (action, payload = {}) {
        switch (action) {
          case 'selectWindow':
            void callbacks.selectTargetWindow?.(payload?.pid, payload?.windowId);
            break;
          case 'moveToMain':
            void callbacks.moveSelectedWindow?.('main', payload);
            break;
          case 'moveToDisplay':
            void callbacks.moveSelectedWindow?.('display', payload);
            break;
          case 'toggleGhostMode': {
            const hasExplicit = typeof payload?.enabled === 'boolean';
            callbacks.applyGhostMode?.(hasExplicit ? payload.enabled : !state.ghostMode, {
              notifyNative: !hasExplicit,
            });
            break;
          }
          case 'toggleRecording':
            void callbacks.toggleRecording?.();
            break;
          case 'openSettings':
            void callbacks.openSettingsPage?.();
            break;
          case 'resetLayout':
            callbacks.resetZoom?.();
            scheduleHitRegionsSync({ delayed: true });
            break;
          case 'snapCorner':
            if (nativeHost && typeof payload?.corner === 'string') {
              nativeHost.postMessage({ action: 'snapToCorner', corner: payload.corner });
            }
            break;
          default:
            break;
        }
      };

      globalScope.__agyPipHover = function (inside) {
        el.shell?.classList.toggle('is-hovered', Boolean(inside));
        if (inside) {
          scheduleHitRegionsSync({ delayed: true });
        } else {
          setHoveredInteractive(null);
          lastReportedCursor = '';
        }
      };

      globalScope.__agyPipCursor = function (payload) {
        callbacks.applyAgentCursorEvent?.(payload);
      };

      globalScope.__agyPipSync = function (opts = {}) {
        const safeOpts = opts && typeof opts === 'object' ? opts : {};
        let unhidden = false;
        if (typeof safeOpts.hidden === 'boolean') {
          const wasHidden = isPanelHidden();
          setPanelHidden(safeOpts.hidden);
          if (safeOpts.hidden) {
            clearPendingTimers();
            callbacks.onPanelHidden?.();
          } else if (wasHidden) {
            unhidden = true;
          }
        }
        applySyncOptions(safeOpts);
        if (unhidden) {
          callbacks.onPanelShown?.();
        }
      };

      globalScope.__agyPipRefresh = function (opts = {}) {
        const safeOpts = opts && typeof opts === 'object' ? opts : {};
        setPanelHidden(false);
        applySyncOptions(safeOpts);
        callbacks.onPanelRefresh?.();
      };
    }

    registerWindowCallbacks();

    return {
      hasNativeHost: Boolean(nativeHost),
      postNative,
      reportNativeCursor,
      resetReportedCursor,
      clearPendingTimers,
      getControlButtons,
      estimateTipWidth,
      updateControlTooltipsLayout,
      setHoveredInteractive,
      collectRect,
      syncHitRegions,
      scheduleHitRegionsSync,
      isEditableElement,
      isLocalInputFocused,
      syncNativeKeyInput,
      disableNativeKeyInput,
      buildWindowMenuItems,
      openWindowSwitcherMenu,
      openContextMenu,
      wireFocusListeners,
      wirePointerGestures,
      registerWindowCallbacks,
    };
  }

  globalScope.AgyCuPipNative = {
    createPipNativeBridge,
  };
})(typeof window !== 'undefined' ? window : globalThis);

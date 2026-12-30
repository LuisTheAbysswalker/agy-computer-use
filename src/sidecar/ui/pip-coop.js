// Floating PiP Coop, Guardrail, Agent Pause, Guided Step, Watchdog, Hand-Back, and Takeover
// UI & interaction controller (`src/sidecar/ui/pip-coop.js`).
// Classic IIFE (zero ES module imports) so it runs identically in WKWebView, Electron, and Chromium.
(function (globalScope) {
  'use strict';

  function createPipCoopController({
    state,
    el,
    apiFetch,
    shared = null,
    coopClient = null,
    icons = null,
    tf = (_key, fallback) => fallback,
    isPanelHidden = () => false,
    isUnloaded = () => false,
    postNative = () => false,
    syncNativeKeyInput = () => {},
    scheduleHitRegionsSync = () => {},
    showMiniToast = () => {},
    syncOverlayLayoutClasses = () => {},
    syncExpandedUi = () => {},
    syncFocusUi = () => {},
    updateLabel = () => {},
    updateHintText = () => {},
    refreshControlTips = () => {},
    resetZoom = () => {},
    scheduleNextFrame = () => {},
    onEscape = () => {},
  } = {}) {
    let guardrailTickTimer = null;
    let takeoverClickTimer = null;
    let takeoverWheelTimer = null;
    let pendingTakeoverWheel = null;
    let takeoverDragTracker = null;
    let boundKeyDown = null;

    function clearTakeoverTimers() {
      clearTimeout(takeoverClickTimer);
      takeoverClickTimer = null;
      clearTimeout(takeoverWheelTimer);
      takeoverWheelTimer = null;
      pendingTakeoverWheel = null;
    }

    function setButtonsBusy(buttons, active, busy) {
      for (const btn of buttons) {
        if (!btn) continue;
        btn.disabled = !active || busy;
        btn.classList.toggle('is-busy', busy);
      }
    }

    function scheduleTakeoverClick(pt) {
      clearTimeout(takeoverClickTimer);
      takeoverClickTimer = setTimeout(() => {
        takeoverClickTimer = null;
        void sendTakeoverInput({ action: 'click', nx: pt.nx, ny: pt.ny }, pt);
      }, 180);
    }

    function updateGuardrailCountdown() {
      const gr = state.coop.pendingGuardrail;
      if (!gr || !el.grTimer || !coopClient) return;
      const sec = coopClient.computeGuardrailRemainingSec(gr, Date.now());
      el.grTimer.textContent = tf('coop.guardrail.countdown', '{sec}s', { sec });
    }

    function syncGuardrailUi() {
      const gr = state.coop.pendingGuardrail;
      const active = Boolean(gr && gr.id);
      if (el.grIcon && icons?.shield && !el.grIcon.innerHTML) {
        el.grIcon.innerHTML = icons.shield;
      }
      if (el.guardrailCapsule) {
        el.guardrailCapsule.classList.toggle('hidden', !active);
      }
      if (active) {
        if (el.grSummary && coopClient) {
          el.grSummary.textContent = coopClient.formatGuardrailSummary(gr);
        }
        updateGuardrailCountdown();
        if (!guardrailTickTimer && !isUnloaded()) {
          guardrailTickTimer = setInterval(updateGuardrailCountdown, 500);
        }
      } else if (guardrailTickTimer) {
        clearInterval(guardrailTickTimer);
        guardrailTickTimer = null;
      }
      setButtonsBusy([el.btnGrOnce, el.btnGrSession, el.btnGrDeny], active, Boolean(state.guardrailBusy));
      syncNativeKeyInput();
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
        const svg = paused
          ? icons?.agentResume || icons?.play || ''
          : icons?.agentPause || icons?.pause || '';
        if (el.agentPauseGlyph.innerHTML !== svg) el.agentPauseGlyph.innerHTML = svg;
      }
      if (el.pausedBar) {
        el.pausedBar.classList.toggle('hidden', !paused);
      }
      if (el.pausedNote) {
        el.pausedNote.classList.toggle('hidden', !state.expanded);
      }
      if (el.pausedReason && coopClient) {
        el.pausedReason.textContent = coopClient.formatPauseReason(state.coop.reason, tf);
      }
      setButtonsBusy([el.btnPausedResume, el.btnPausedAbort], paused, busy);
      syncNativeKeyInput();
      syncOverlayLayoutClasses();
      refreshControlTips();
      scheduleHitRegionsSync();
    }

    function syncGuidedStepUi() {
      const gs = state.coop.guidedStep;
      const active = Boolean(gs && gs.id);
      if (el.guidedIcon && icons?.stepNext && !el.guidedIcon.innerHTML) {
        el.guidedIcon.innerHTML = icons.stepNext;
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
      setButtonsBusy([el.btnGuidedNext, el.btnGuidedSkip, el.btnGuidedCancel], active, Boolean(state.guidedStepBusy));
      syncOverlayLayoutClasses();
      scheduleHitRegionsSync();
    }

    function syncWatchdogUi() {
      const wd = state.coop.watchdogAlert;
      const active = Boolean(wd && wd.id);
      if (el.wdIcon && icons?.watchdog && !el.wdIcon.innerHTML) {
        el.wdIcon.innerHTML = icons.watchdog;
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
      setButtonsBusy(
        [el.btnWdTakeover, el.btnWdPause, el.btnWdDismiss],
        active,
        Boolean(state.watchdogBusy || state.coopBusy),
      );
      syncOverlayLayoutClasses();
      scheduleHitRegionsSync();
    }

    function syncHandbackUi() {
      const count = coopClient ? coopClient.getEffectiveTakeoverCount(state) : 0;
      const show = Boolean((state.takeover && state.expanded) || count > 0);
      if (el.handbackBar) {
        el.handbackBar.classList.toggle('hidden', !show);
      }
      if (el.handbackNote) {
        el.handbackNote.classList.toggle('hidden', !state.expanded);
      }
      if (el.handbackIcon && icons?.handback && !el.handbackIcon.innerHTML) {
        el.handbackIcon.innerHTML = icons.handback;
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
      syncNativeKeyInput();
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
      if (el.takeoverGlyph && icons?.takeover && el.takeoverGlyph.innerHTML !== icons.takeover) {
        el.takeoverGlyph.innerHTML = icons.takeover;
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
      if (!coopClient || !raw || typeof raw !== 'object') return;
      const merged = coopClient.mergeCoopState(state, raw);
      if (!merged?.applied) return;
      syncAgentPauseUi();
      syncGuardrailUi();
      syncGuidedStepUi();
      syncWatchdogUi();
      syncHandbackUi();
      if (notifyReasonToast && merged.pauseToastKey) {
        showMiniToast(tf(merged.pauseToastKey, merged.pauseToastFallback));
      }
    }

    const coopCtrl = coopClient?.createCoopClient({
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
        if (el.pausedNote) {
          el.pausedNote.value = '';
          el.pausedNote.blur?.();
        }
        syncNativeKeyInput();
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
      } else if (
        !state.selected &&
        Array.isArray(state.windows) &&
        state.windows[0]?.pid &&
        state.windows[0]?.windowId
      ) {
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
      if (typeof shared?.mapClientPointToTarget !== 'function' || !el.viewport) return null;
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
      return shared.mapClientPointToTarget({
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
        const data = await coopClient.postTakeoverInput(apiFetch, {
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
        if (!state.nativeStream && !state.paused && !isPanelHidden()) {
          scheduleNextFrame(35);
        }
        return true;
      } catch (err) {
        showMiniToast(
          tf('coop.takeover.toast_fail', 'Takeover failed: {err}', { err: err?.message || 'network_error' }),
          { isError: true },
        );
        return false;
      } finally {
        state.takeoverBusy = false;
        syncTakeoverUi();
      }
    }

    function handleContextMenu(ev) {
      if (!state.takeover || !state.expanded) return false;
      const pt = mapPipClientPoint(ev.clientX, ev.clientY);
      if (pt) {
        void sendTakeoverInput({ action: 'right_click', nx: pt.nx, ny: pt.ny }, pt);
      }
      return true;
    }

    function handleViewportDblClick(ev) {
      if (!state.takeover || !state.expanded) return false;
      takeoverDragTracker?.cancel?.();
      clearTimeout(takeoverClickTimer);
      takeoverClickTimer = null;
      const pt = mapPipClientPoint(ev.clientX, ev.clientY);
      if (pt) {
        void sendTakeoverInput({ action: 'double_click', nx: pt.nx, ny: pt.ny }, pt);
      }
      return true;
    }

    function handleViewportWheel(ev) {
      if (!state.takeover) return false;
      const pt = mapPipClientPoint(ev.clientX, ev.clientY);
      if (!pt) return true;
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
      return true;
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

      bindNoteKeys(el.pausedNote, () => void coopCtrl?.resumeAgentExecution({ note: el.pausedNote?.value || '' }));
      bindNoteKeys(el.handbackNote, () => void handBackToAgent());

      if (typeof shared?.createTakeoverDragTracker === 'function' && el.viewport) {
        takeoverDragTracker = shared.createTakeoverDragTracker({
          layerEl: el.viewport,
          mapPoint: mapPipClientPoint,
          isEnabled: () => Boolean(state.takeover && state.expanded),
          onClick: scheduleTakeoverClick,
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
            if (Array.isArray(drag.path) && drag.path.length >= 3) {
              payload.path = drag.path;
            }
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
        scheduleTakeoverClick(pt);
      });

      boundKeyDown = (ev) => {
        const tag = globalScope.document?.activeElement?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        if (ev.key === 'Escape') {
          if (state.takeover) {
            ev.preventDefault?.();
            setTakeoverMode(false);
            return;
          }
          onEscape?.();
          return;
        }
        if (state.takeover && state.expanded && typeof shared?.mapKeyboardEventToTakeover === 'function') {
          const mapped = shared.mapKeyboardEventToTakeover(ev);
          if (mapped) {
            ev.preventDefault?.();
            void sendTakeoverInput(mapped);
          }
        }
      };
      globalScope.addEventListener?.('keydown', boundKeyDown);
    }

    function syncAll() {
      syncTakeoverUi();
      syncAgentPauseUi();
      syncGuardrailUi();
      syncGuidedStepUi();
      syncWatchdogUi();
      syncHandbackUi();
    }

    function destroy() {
      takeoverDragTracker?.destroy?.();
      takeoverDragTracker = null;
      clearTakeoverTimers();
      if (guardrailTickTimer) {
        clearInterval(guardrailTickTimer);
        guardrailTickTimer = null;
      }
      if (boundKeyDown) {
        globalScope.removeEventListener?.('keydown', boundKeyDown);
        boundKeyDown = null;
      }
    }

    return {
      clearTakeoverTimers,
      updateGuardrailCountdown,
      syncGuardrailUi,
      syncAgentPauseUi,
      syncGuidedStepUi,
      syncWatchdogUi,
      syncHandbackUi,
      syncTakeoverUi,
      syncAll,
      setTakeoverMode,
      applyCoopState,
      applyGuardrailEvent: (raw) => coopCtrl?.applyGuardrailEvent(raw),
      triggerWatchdogTakeover,
      handBackToAgent,
      triggerTakeoverRipple,
      mapPipClientPoint,
      sendTakeoverInput,
      handleContextMenu,
      handleViewportDblClick,
      handleViewportWheel,
      wire,
      destroy,
    };
  }

  globalScope.AgyCuPipCoop = {
    createPipCoopController,
  };
})(typeof window !== 'undefined' ? window : globalThis);

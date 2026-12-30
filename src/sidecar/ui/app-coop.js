// Admin Coop, Guardrail, Agent Pause, Guided Step, Watchdog, Handback & Lightbox Takeover (`src/sidecar/ui/app-coop.js`).
// Admin-only Aux Pane controller. Classic IIFE (zero ES module syntax) for Antigravity `plugin://`, WKWebView, and Chromium.
(function (globalScope) {
  'use strict';

  function createCoopUiController({
    state,
    el,
    isViewer = false,
    isUnloaded = () => false,
    apiFetch,
    viewport,
    shared,
    coopClient,
    getConversationId = () => '',
    t,
    getIcon,
    showToast,
    getSelectedWindow,
    getVirtualCursorSourceSize,
    applyAnnotationsState,
    renderMissionControl,
    selectWindowForInlinePreview,
    syncControlsUI,
    openLightbox,
    clearXrayOverlay,
    syncXrayUI,
    fetchXrayElements,
    scheduleNextFrame,
  }) {
    let guardrailTickTimer = null;
    let takeoverClickTimer = null;
    let takeoverWheelTimer = null;
    let pendingTakeoverWheel = null;
    let lbTakeoverDragTracker = null;
    let lbBarResizeObserver = null;
    let onWindowResize = null;

    function updateGuardrailCountdown() {
      if (isViewer) return;
      const gr = state.coop.pendingGuardrail;
      if (!gr || !el.grTimer) return;
      const sec = coopClient.computeGuardrailRemainingSec ? coopClient.computeGuardrailRemainingSec(gr) : 0;
      el.grTimer.textContent = t('coop.guardrail.countdown', { sec });
    }

    function syncOverLightboxLayout() {
      if (isViewer) return;
      const capsules = [
        el.agentPausedBar,
        el.guardrailCapsule,
        el.guidedStepCapsule,
        el.watchdogCapsule,
      ].filter(Boolean);

      if (!state.expanded) {
        for (const cap of capsules) {
          if (cap.style) cap.style.top = '';
        }
        return;
      }

      const lbBar =
        el.lightboxBar ||
        el.lightbox?.querySelector?.('.lightbox-bar') ||
        document.querySelector?.('.lightbox-bar') ||
        null;
      const measuredBarH =
        Number(lbBar?.offsetHeight || 0) || Number(lbBar?.getBoundingClientRect?.()?.height || 0);
      const barH = measuredBarH > 0 ? Math.round(measuredBarH) : 48;
      document.documentElement?.style?.setProperty?.('--lb-bar-h', `${barH}px`);
      if (el.lightbox?.style?.setProperty) {
        el.lightbox.style.setProperty('--lb-bar-h', `${barH}px`);
      }

      let curTop = barH + 6;
      for (const cap of capsules) {
        const isVisibleOver =
          cap.classList?.contains('over-lightbox') && !cap.classList?.contains('hidden');
        if (isVisibleOver) {
          if (cap.style) cap.style.top = `${curTop}px`;
          const measuredH =
            Number(cap.offsetHeight || 0) || Number(cap.getBoundingClientRect?.()?.height || 0);
          const capH = measuredH > 0 ? Math.round(measuredH) : 38;
          curTop += capH + 6;
        } else if (cap.style) {
          cap.style.top = '';
        }
      }
    }

    function syncGuardrailUI() {
      if (isViewer) return;
      const gr = state.coop.pendingGuardrail;
      const active = Boolean(gr && gr.id);
      if (el.grIcon && !el.grIcon.innerHTML) {
        el.grIcon.innerHTML = getIcon('shield');
      }
      if (el.guardrailCapsule) {
        el.guardrailCapsule.classList.toggle('hidden', !active);
        el.guardrailCapsule.classList.toggle('over-lightbox', active && state.expanded);
      }
      if (active) {
        if (el.grSummary) {
          el.grSummary.textContent = coopClient.formatGuardrailSummary ? coopClient.formatGuardrailSummary(gr) : '';
        }
        updateGuardrailCountdown();
        if (!guardrailTickTimer && !isUnloaded()) {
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
      syncOverLightboxLayout();
    }

    function syncAgentPauseUI() {
      if (isViewer) return;
      const paused = Boolean(state.coop.paused);
      const busy = Boolean(state.coopBusy);
      const labelText = paused ? t('coop.agent_resume') : t('coop.agent_pause');
      const tipText = paused ? t('coop.agent_resume_tip') : t('coop.agent_pause_tip');

      for (const [btn, lbl] of [
        [el.btnAgentPauseStandby, el.agentPauseStandbyLabel],
        [el.btnAgentPauseInline, el.agentPauseInlineLabel],
      ]) {
        if (!btn) continue;
        btn.disabled = busy;
        btn.classList.toggle('is-agent-paused', paused);
        btn.classList.toggle('is-busy', busy);
        btn.setAttribute('aria-pressed', paused ? 'true' : 'false');
        btn.title = tipText;
        if (lbl) lbl.textContent = labelText;
      }

      if (el.agentPausedBar) {
        el.agentPausedBar.classList.toggle('hidden', !paused);
        el.agentPausedBar.classList.toggle('over-lightbox', paused && state.expanded);
      }
      if (el.agentPausedReason) {
        el.agentPausedReason.textContent = coopClient.formatPauseReason
          ? coopClient.formatPauseReason(state.coop.reason, (key) => t(key))
          : t('coop.paused_reason_generic');
      }
      for (const btn of [el.btnAgentResume, el.btnAgentAbort]) {
        if (!btn) continue;
        btn.disabled = !paused || busy;
        btn.classList.toggle('is-busy', busy);
      }
      syncOverLightboxLayout();
    }

    function getEffectiveTakeoverCount() {
      if (typeof coopClient.getEffectiveTakeoverCount === 'function') {
        return coopClient.getEffectiveTakeoverCount(state);
      }
      return Math.max(Number(state.coop.takeoverSummary?.count || 0), Number(state.localTakeoverCount || 0));
    }

    function syncGuidedStepUI() {
      if (isViewer) return;
      const gs = state.coop.guidedStep;
      const active = Boolean(gs && gs.id);
      if (el.gsIcon && !el.gsIcon.innerHTML) {
        el.gsIcon.innerHTML = getIcon('stepNext');
      }
      if (el.guidedStepCapsule) {
        el.guidedStepCapsule.classList.toggle('hidden', !active);
        el.guidedStepCapsule.classList.toggle('over-lightbox', active && state.expanded);
      }
      if (active) {
        const stepNum = Number(gs.step || 0);
        const totalNum = Number(gs.totalSteps || 0);
        if (el.gsBadge) {
          el.gsBadge.textContent =
            stepNum > 0 && totalNum > 0
              ? t('coop.step.badge', { step: stepNum, total: totalNum })
              : t('coop.step.badge_single');
        }
        if (el.gsInstruction) {
          el.gsInstruction.textContent = String(gs.instruction || '').trim();
        }
      }
      const busy = Boolean(state.guidedStepBusy);
      for (const btn of [el.btnGsNext, el.btnGsSkip, el.btnGsCancel]) {
        if (!btn) continue;
        btn.disabled = !active || busy;
        btn.classList.toggle('is-busy', busy);
      }
      syncOverLightboxLayout();
    }

    function syncWatchdogUI() {
      if (isViewer) return;
      const wd = state.coop.watchdogAlert;
      const active = Boolean(wd && wd.id);
      if (el.wdIcon && !el.wdIcon.innerHTML) {
        el.wdIcon.innerHTML = getIcon('watchdog');
      }
      if (el.watchdogCapsule) {
        el.watchdogCapsule.classList.toggle('hidden', !active);
        el.watchdogCapsule.classList.toggle('over-lightbox', active && state.expanded);
      }
      if (active) {
        if (el.wdBadge) {
          el.wdBadge.textContent =
            wd.kind === 'dialog' ? t('coop.watchdog.badge_dialog') : t('coop.watchdog.badge_stall');
        }
        if (el.wdSummary) {
          el.wdSummary.textContent = String(wd.summary || wd.title || '').trim();
        }
      }
      const busy = Boolean(state.watchdogBusy || state.coopBusy);
      for (const btn of [el.btnWdTakeover, el.btnWdPause, el.btnWdDismiss]) {
        if (!btn) continue;
        btn.disabled = !active || busy;
        btn.classList.toggle('is-busy', busy);
      }
      syncOverLightboxLayout();
    }

    function syncHandbackUI() {
      if (isViewer) return;
      const count = getEffectiveTakeoverCount();
      const showInLightbox = Boolean(state.expanded && (state.takeover || count > 0 || state.coop.paused));
      const showInAux = Boolean(!state.expanded && count > 0);
      const labelText =
        count > 0 ? t('coop.handback.btn_count', { count }) : t('coop.handback.btn');
      const busy = Boolean(state.handbackBusy);

      if (el.handbackIcon && !el.handbackIcon.innerHTML) {
        el.handbackIcon.innerHTML = getIcon('handback');
      }
      if (el.lbHandbackIcon && !el.lbHandbackIcon.innerHTML) {
        el.lbHandbackIcon.innerHTML = getIcon('handback');
      }
      if (el.handbackBar) {
        el.handbackBar.classList.toggle('hidden', !showInAux);
      }
      if (el.handbackLabel) {
        el.handbackLabel.textContent = labelText;
      }
      if (el.btnHandback) {
        el.btnHandback.disabled = !showInAux || busy;
        el.btnHandback.classList.toggle('is-busy', busy);
      }
      if (el.lbHandbackBar) {
        el.lbHandbackBar.classList.toggle('hidden', !showInLightbox);
      }
      if (el.lbHandbackLabel) {
        el.lbHandbackLabel.textContent = labelText;
      }
      if (el.btnLbHandback) {
        el.btnLbHandback.disabled = !showInLightbox || busy;
        el.btnLbHandback.classList.toggle('is-busy', busy);
      }
    }

    function applyCoopState(raw, { notifyReasonToast = false } = {}) {
      if (isViewer || !raw || typeof raw !== 'object') return;
      const merged =
        typeof coopClient.mergeCoopState === 'function'
          ? coopClient.mergeCoopState(state, raw, { onAnnotations: applyAnnotationsState })
          : { applied: false, pauseToastKey: '', pauseToastFallback: '' };
      if (!merged.applied) return;

      syncAgentPauseUI();
      syncGuardrailUI();
      syncGuidedStepUI();
      syncWatchdogUI();
      syncHandbackUI();
      renderMissionControl();

      if (notifyReasonToast && merged.pauseToastKey) {
        showToast(t(merged.pauseToastKey));
      }
    }

    const coopCtrl = coopClient.createCoopClient?.({
      apiFetch,
      state,
      isReadOnly: () => isViewer,
      getConversationId,
      applyCoopState,
      syncGuidedStep: syncGuidedStepUI,
      syncWatchdog: syncWatchdogUI,
      syncHandback: syncHandbackUI,
      syncGuardrail: syncGuardrailUI,
      syncAgentPause: syncAgentPauseUI,
      showToast,
      formatMessage: (key, _fallback, vars) => t(key, vars),
      defaultErrorText: 'failed',
      onHandbackCleared: () => {
        if (el.handbackNote) el.handbackNote.value = '';
        if (el.lbHandbackNote) el.lbHandbackNote.value = '';
        setTakeoverMode(false, { silent: true });
      },
      onResumeCleared: () => {
        if (el.agentPausedNote) el.agentPausedNote.value = '';
      },
    });

    async function resolveGuidedStep(action) {
      return coopCtrl?.resolveGuidedStep(action);
    }

    async function dismissWatchdogAlert() {
      return coopCtrl?.dismissWatchdogAlert();
    }

    async function triggerWatchdogTakeover() {
      if (isViewer || state.watchdogBusy) return;
      const wd = state.coop.watchdogAlert;
      const wdId = wd?.id ? String(wd.id) : '';
      const wdPid = Number(wd?.pid || 0);
      let wdWid = Number(wd?.windowId || 0);
      if (wdPid > 0 && wdWid <= 0) {
        const match = (state.windows || []).find((w) => Number(w.pid) === wdPid && Number(w.windowId) > 0);
        if (match) wdWid = Number(match.windowId);
      }
      if (wdPid > 0 && wdWid > 0) {
        selectWindowForInlinePreview({ pid: wdPid, windowId: wdWid });
      } else if (state.selected) {
        state.previewOpen = true;
        syncControlsUI();
      } else if (Array.isArray(state.windows) && state.windows[0]?.pid && state.windows[0]?.windowId) {
        selectWindowForInlinePreview({ pid: state.windows[0].pid, windowId: state.windows[0].windowId });
      }
      if (!state.expanded) {
        openLightbox();
      }
      setTakeoverMode(true);
      await coopCtrl?.commitWatchdogTakeover({ wdId });
    }

    async function handBackToAgent(noteInputEl = null) {
      if (isViewer || state.handbackBusy) return;
      const sourceNote =
        noteInputEl?.value !== undefined
          ? noteInputEl.value
          : (state.expanded ? el.lbHandbackNote?.value : el.handbackNote?.value) || '';
      return coopCtrl?.handBackToAgent({ note: sourceNote });
    }

    function applyGuardrailEvent(raw) {
      coopCtrl?.applyGuardrailEvent(raw);
    }

    async function resolveGuardrailDecision(decision) {
      return coopCtrl?.resolveGuardrailDecision(decision);
    }

    async function pauseAgentExecution(reason = 'manual') {
      return coopCtrl?.pauseAgentExecution(reason);
    }

    async function resumeAgentExecution({ abort = false, note = '' } = {}) {
      return coopCtrl?.resumeAgentExecution({ abort, note });
    }

    function syncTakeoverUI() {
      if (isViewer) return;
      const hasTarget = Boolean(state.selected?.pid && state.selected?.windowId);
      if (state.takeover && (!state.expanded || !hasTarget)) {
        state.takeover = false;
        state.takeoverPausedXray = false;
        clearTimeout(takeoverClickTimer);
        takeoverClickTimer = null;
        clearTimeout(takeoverWheelTimer);
        takeoverWheelTimer = null;
        pendingTakeoverWheel = null;
      }
      const active = Boolean(state.takeover && state.expanded && hasTarget);
      if (el.lbTakeoverToggle) {
        el.lbTakeoverToggle.disabled = !hasTarget;
        el.lbTakeoverToggle.classList.toggle('active', active);
        el.lbTakeoverToggle.classList.toggle('is-disabled', !hasTarget);
        el.lbTakeoverToggle.classList.toggle('is-busy', Boolean(state.takeoverBusy));
        el.lbTakeoverToggle.setAttribute('aria-pressed', active ? 'true' : 'false');
        el.lbTakeoverToggle.setAttribute('aria-disabled', hasTarget ? 'false' : 'true');
        el.lbTakeoverToggle.title = !hasTarget
          ? t('coop.takeover.tip_no_target')
          : active
            ? t('coop.takeover.tip_active')
            : t('coop.takeover.tip');
      }
      if (el.lbTakeoverIcon && !el.lbTakeoverIcon.innerHTML) {
        el.lbTakeoverIcon.innerHTML = getIcon('takeover');
      }
      if (el.lbTakeoverLabel) {
        el.lbTakeoverLabel.textContent = active ? t('coop.takeover.active') : t('coop.takeover.toggle');
      }
      if (el.lbTakeoverBadge) {
        el.lbTakeoverBadge.textContent = t('coop.takeover.hint');
      }
      if (el.lbTakeoverLayer) {
        el.lbTakeoverLayer.classList.toggle('hidden', !active);
        el.lbTakeoverLayer.setAttribute('aria-hidden', active ? 'false' : 'true');
      }
      syncHandbackUI();
    }

    function setTakeoverMode(nextActive, { silent = false, restoreXray = true } = {}) {
      if (isViewer) return false;
      const want = Boolean(nextActive);
      if (want) {
        if (!state.expanded) return false;
        if (!state.selected?.pid || !state.selected?.windowId) {
          if (!silent) showToast(t('coop.takeover.toast_no_target'), { isError: true });
          syncTakeoverUI();
          return false;
        }
        if (state.xray.enabled) {
          state.takeoverPausedXray = true;
          clearXrayOverlay({ disable: true });
        }
        state.takeover = true;
        syncTakeoverUI();
        if (!silent) showToast(t('coop.takeover.toast_on'));
        return true;
      }

      const wasActive = state.takeover;
      const shouldRestoreXray = restoreXray && state.takeoverPausedXray && state.expanded;
      state.takeover = false;
      state.takeoverPausedXray = false;
      lbTakeoverDragTracker?.cancel?.();
      clearTimeout(takeoverClickTimer);
      takeoverClickTimer = null;
      clearTimeout(takeoverWheelTimer);
      takeoverWheelTimer = null;
      pendingTakeoverWheel = null;
      syncTakeoverUI();

      if (shouldRestoreXray) {
        state.xray.enabled = true;
        syncXrayUI();
        void fetchXrayElements({ force: false });
      }
      if (wasActive && !silent) {
        showToast(t('coop.takeover.toast_off'));
      }
      return false;
    }

    function triggerLbTakeoverRipple(vx, vy, { right = false } = {}) {
      if (!el.lbTakeoverRipple) return;
      el.lbTakeoverRipple.classList.remove('active', 'right');
      el.lbTakeoverRipple.style.setProperty('--rx', `${vx}px`);
      el.lbTakeoverRipple.style.setProperty('--ry', `${vy}px`);
      if (right) el.lbTakeoverRipple.classList.add('right');
      void el.lbTakeoverRipple.offsetWidth;
      el.lbTakeoverRipple.classList.add('active');
    }

    function mapLightboxClientPoint(clientX, clientY) {
      if (isViewer || typeof shared?.mapClientPointToTarget !== 'function' || !el.lbViewport) return null;
      const rect = el.lbViewport.getBoundingClientRect?.();
      const win = getSelectedWindow();
      const sourceSize = getVirtualCursorSourceSize();
      const targetBounds =
        win?.bounds?.width > 16 && win?.bounds?.height > 16
          ? win.bounds
          : state.activeTargetBounds?.width > 16 && state.activeTargetBounds?.height > 16
            ? state.activeTargetBounds
            : sourceSize;
      const tf = typeof viewport.getTransform === 'function' ? viewport.getTransform() : { zoom: 1, panX: 0, panY: 0 };
      return shared.mapClientPointToTarget({
        clientX,
        clientY,
        viewportRect: rect,
        sourceSize,
        targetBounds,
        transform: tf,
      });
    }

    async function sendTakeoverInput(inputPayload, ripplePt = null) {
      if (isViewer) return false;
      if (!state.selected?.pid || !state.selected?.windowId) {
        showToast(t('coop.takeover.toast_no_target'), { isError: true });
        return false;
      }
      if (ripplePt) {
        triggerLbTakeoverRipple(ripplePt.vx, ripplePt.vy, { right: inputPayload.action === 'right_click' });
      }
      state.takeoverBusy = true;
      syncTakeoverUI();
      try {
        if (typeof coopClient.postTakeoverInput !== 'function') {
          throw new Error('Takeover client unavailable');
        }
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
          syncHandbackUI();
        }
        state.lastEtag = '';
        if (!state.paused && (isViewer || state.previewOpen || state.expanded)) {
          scheduleNextFrame(35);
        }
        return true;
      } catch (err) {
        showToast(t('coop.takeover.toast_fail', { err: err?.message || 'failed' }), { isError: true });
        return false;
      } finally {
        state.takeoverBusy = false;
        syncTakeoverUI();
      }
    }

    function wireEvents() {
      if (isViewer) return;

      // v0.4.0 & v0.5.0 Admin-only Guardrail, Guided Step, Watchdog, Agent Pause/Resume, Hand-Back & Direct Takeover
      el.btnGrOnce?.addEventListener('click', () => void resolveGuardrailDecision('allow_once'));
      el.btnGrSession?.addEventListener('click', () => void resolveGuardrailDecision('allow_session'));
      el.btnGrDeny?.addEventListener('click', () => void resolveGuardrailDecision('deny'));

      el.btnGsNext?.addEventListener('click', () => void resolveGuidedStep('next'));
      el.btnGsSkip?.addEventListener('click', () => void resolveGuidedStep('skip'));
      el.btnGsCancel?.addEventListener('click', () => void resolveGuidedStep('cancel'));

      el.btnWdTakeover?.addEventListener('click', () => void triggerWatchdogTakeover());
      el.btnWdPause?.addEventListener('click', () => void pauseAgentExecution('manual'));
      el.btnWdDismiss?.addEventListener('click', () => void dismissWatchdogAlert());

      el.btnHandback?.addEventListener('click', () => void handBackToAgent(el.handbackNote));
      el.btnLbHandback?.addEventListener('click', () => void handBackToAgent(el.lbHandbackNote));
      el.handbackNote?.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          void handBackToAgent(el.handbackNote);
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          el.handbackNote?.blur?.();
        }
      });
      el.lbHandbackNote?.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          void handBackToAgent(el.lbHandbackNote);
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          el.lbHandbackNote?.blur?.();
        }
      });

      const onToggleAgentPause = () => {
        if (state.coop.paused) {
          void resumeAgentExecution({ note: el.agentPausedNote?.value || '' });
        } else {
          void pauseAgentExecution('manual');
        }
      };
      el.btnAgentPauseStandby?.addEventListener('click', onToggleAgentPause);
      el.btnAgentPauseInline?.addEventListener('click', onToggleAgentPause);
      el.btnAgentResume?.addEventListener('click', () => {
        void resumeAgentExecution({ note: el.agentPausedNote?.value || '' });
      });
      el.btnAgentAbort?.addEventListener('click', () => {
        void resumeAgentExecution({ abort: true });
      });
      el.agentPausedNote?.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          void resumeAgentExecution({ note: el.agentPausedNote?.value || '' });
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          el.agentPausedNote?.blur?.();
        }
      });

      el.lbTakeoverToggle?.addEventListener('click', () => {
        setTakeoverMode(!state.takeover);
      });

      if (el.lbTakeoverLayer) {
        if (typeof shared?.createTakeoverDragTracker === 'function') {
          lbTakeoverDragTracker = shared.createTakeoverDragTracker({
            layerEl: el.lbTakeoverLayer,
            mapPoint: mapLightboxClientPoint,
            isEnabled: () => Boolean(!isViewer && state.takeover && state.expanded),
            stopPropagation: true,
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
              if (Array.isArray(drag.path) && drag.path.length >= 3) {
                payload.path = drag.path;
              }
              if (Array.isArray(drag.modifiers) && drag.modifiers.length > 0) {
                payload.modifiers = drag.modifiers;
              }
              void sendTakeoverInput(payload, drag.toPt);
            },
          });
        } else {
          el.lbTakeoverLayer.addEventListener('pointerdown', (ev) => {
            if (!state.takeover || !state.expanded) return;
            ev.stopPropagation();
          });
        }
        el.lbTakeoverLayer.addEventListener('click', (ev) => {
          if (!state.takeover || !state.expanded) return;
          ev.stopPropagation();
          if (lbTakeoverDragTracker?.wasRecentlyHandled?.()) return;
          if (ev.button !== undefined && ev.button !== 0) return;
          const pt = mapLightboxClientPoint(ev.clientX, ev.clientY);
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
        el.lbTakeoverLayer.addEventListener('dblclick', (ev) => {
          if (!state.takeover || !state.expanded) return;
          ev.preventDefault();
          ev.stopPropagation();
          lbTakeoverDragTracker?.cancel?.();
          clearTimeout(takeoverClickTimer);
          takeoverClickTimer = null;
          const pt = mapLightboxClientPoint(ev.clientX, ev.clientY);
          if (pt) {
            void sendTakeoverInput({ action: 'double_click', nx: pt.nx, ny: pt.ny }, pt);
          }
        });
        el.lbTakeoverLayer.addEventListener('contextmenu', (ev) => {
          if (!state.takeover || !state.expanded) return;
          ev.preventDefault();
          ev.stopPropagation();
          const pt = mapLightboxClientPoint(ev.clientX, ev.clientY);
          if (pt) {
            void sendTakeoverInput({ action: 'right_click', nx: pt.nx, ny: pt.ny }, pt);
          }
        });
        el.lbTakeoverLayer.addEventListener(
          'wheel',
          (ev) => {
            if (!state.takeover || !state.expanded) return;
            ev.preventDefault();
            ev.stopPropagation();
            const pt = mapLightboxClientPoint(ev.clientX, ev.clientY);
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
          },
          { passive: false },
        );
      }

      onWindowResize = () => syncOverLightboxLayout();
      window.addEventListener('resize', onWindowResize);

      const lbBarForObs =
        el.lightboxBar ||
        el.lightbox?.querySelector?.('.lightbox-bar') ||
        document.querySelector?.('.lightbox-bar') ||
        null;
      if (typeof ResizeObserver === 'function' && lbBarForObs) {
        try {
          lbBarResizeObserver = new ResizeObserver(() => {
            syncOverLightboxLayout();
          });
          lbBarResizeObserver.observe(lbBarForObs);
          for (const cap of [el.agentPausedBar, el.guardrailCapsule, el.guidedStepCapsule, el.watchdogCapsule]) {
            if (cap) lbBarResizeObserver.observe(cap);
          }
        } catch {
          lbBarResizeObserver = null;
        }
      }
    }

    function destroy() {
      if (lbBarResizeObserver) {
        try {
          lbBarResizeObserver.disconnect();
        } catch {
          // Ignore teardown errors.
        }
        lbBarResizeObserver = null;
      }
      if (onWindowResize) {
        window.removeEventListener?.('resize', onWindowResize);
        onWindowResize = null;
      }
      clearInterval(guardrailTickTimer);
      guardrailTickTimer = null;
      clearTimeout(takeoverClickTimer);
      takeoverClickTimer = null;
      clearTimeout(takeoverWheelTimer);
      takeoverWheelTimer = null;
      pendingTakeoverWheel = null;
      lbTakeoverDragTracker?.destroy?.();
      lbTakeoverDragTracker = null;
    }

    return {
      updateGuardrailCountdown,
      syncOverLightboxLayout,
      syncGuardrailUI,
      syncAgentPauseUI,
      getEffectiveTakeoverCount,
      syncGuidedStepUI,
      syncWatchdogUI,
      syncHandbackUI,
      applyCoopState,
      resolveGuidedStep,
      dismissWatchdogAlert,
      triggerWatchdogTakeover,
      handBackToAgent,
      applyGuardrailEvent,
      resolveGuardrailDecision,
      pauseAgentExecution,
      resumeAgentExecution,
      syncTakeoverUI,
      setTakeoverMode,
      triggerLbTakeoverRipple,
      mapLightboxClientPoint,
      sendTakeoverInput,
      wireEvents,
      destroy,
    };
  }

  globalScope.AgyCuAppCoop = { createCoopUiController };
})(typeof window !== 'undefined' ? window : globalThis);

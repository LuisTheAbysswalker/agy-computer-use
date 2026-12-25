// Shared zero-build Coop HTTP & state controller for Aux Pane (`app.js`) and Floating PiP (`pip.js`).
// Classic IIFE (zero ES module imports) for 100% compatibility with Antigravity `plugin://` and WKWebView.
(function (globalScope) {
  function parseSseData(ev) {
    try {
      return ev && typeof ev.data === 'string' ? JSON.parse(ev.data) : null;
    } catch {
      return null;
    }
  }

  function normalizeGuardrailEvent(raw) {
    if (!raw || typeof raw !== 'object') return undefined;
    if (raw.cleared === true || raw.resolved === true || raw.pendingGuardrail === null || raw.pending === null) {
      return null;
    }
    if (raw.pendingGuardrail && raw.pendingGuardrail.id) {
      return raw.pendingGuardrail;
    }
    if (raw.guardrail && raw.guardrail.id) {
      return raw.guardrail;
    }
    if (raw.id) {
      return raw;
    }
    return null;
  }

  async function postJson(apiFetch, url, payload = {}) {
    const res = await apiFetch(url, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data?.ok === false) {
      const err = new Error(data?.error || `HTTP ${res.status}`);
      err.status = res.status;
      err.code = data?.code || '';
      err.data = data;
      throw err;
    }
    return data;
  }

  function createCoopClient({
    apiFetch,
    state,
    isReadOnly = () => false,
    getConversationId = () => '',
    applyCoopState,
    syncGuidedStep,
    syncWatchdog,
    syncHandback,
    syncGuardrail,
    syncAgentPause,
    showToast,
    formatMessage,
    defaultErrorText = 'failed',
    onHandbackCleared = null,
    onResumeCleared = null,
  }) {
    const msg = (key, fallback, vars) => formatMessage(key, fallback, vars);

    function applyGuardrailEvent(raw) {
      if (isReadOnly()) return;
      const normalized = normalizeGuardrailEvent(raw);
      if (normalized === undefined) return;
      state.coop.pendingGuardrail = normalized;
      syncGuardrail?.();
    }

    async function resolveGuidedStep(action) {
      if (isReadOnly() || state.guidedStepBusy) return;
      const gs = state.coop.guidedStep;
      if (!gs?.id) return;
      state.guidedStepBusy = true;
      syncGuidedStep?.();
      try {
        const data = await postJson(apiFetch, '/api/coop/step/resolve', { id: gs.id, action });
        if (data?.coop) {
          applyCoopState(data.coop);
        } else {
          state.coop.guidedStep = null;
          syncGuidedStep?.();
        }
        const toastKey =
          action === 'next'
            ? 'coop.step.toast_next'
            : action === 'skip'
              ? 'coop.step.toast_skip'
              : 'coop.step.toast_cancel';
        showToast(msg(toastKey, action));
      } catch (err) {
        showToast(msg('coop.step.toast_fail', 'Step failed: {err}', { err: err?.message || defaultErrorText }), {
          isError: true,
        });
      } finally {
        state.guidedStepBusy = false;
        syncGuidedStep?.();
      }
    }

    async function dismissWatchdogAlert() {
      if (isReadOnly() || state.watchdogBusy) return;
      const wd = state.coop.watchdogAlert;
      if (!wd?.id) return;
      state.watchdogBusy = true;
      syncWatchdog?.();
      try {
        const data = await postJson(apiFetch, '/api/coop/watchdog/dismiss', { id: wd.id });
        if (data?.coop) {
          applyCoopState(data.coop);
        } else {
          state.coop.watchdogAlert = null;
          syncWatchdog?.();
        }
        showToast(msg('coop.watchdog.toast_dismissed', 'Watchdog alert dismissed'));
      } catch (err) {
        showToast(
          msg('coop.watchdog.toast_dismiss_fail', 'Dismiss failed: {err}', { err: err?.message || defaultErrorText }),
          { isError: true },
        );
      } finally {
        state.watchdogBusy = false;
        syncWatchdog?.();
      }
    }

    async function commitWatchdogTakeover({ wdId = '' } = {}) {
      const needPause = !state.coop.paused;
      if (!needPause && !wdId) return;
      state.watchdogBusy = true;
      syncWatchdog?.();
      try {
        if (needPause) {
          try {
            const pauseData = await postJson(apiFetch, '/api/agent/pause', { reason: 'watchdog_takeover' });
            if (pauseData?.coop) {
              applyCoopState(pauseData.coop);
            } else {
              state.coop.paused = true;
              state.coop.reason = 'watchdog_takeover';
              syncAgentPause?.();
            }
          } catch (err) {
            showToast(
              msg('coop.toast_pause_fail', 'Pause failed: {err}', { err: err?.message || defaultErrorText }),
              { isError: true },
            );
          }
        }
        if (wdId) {
          try {
            const disData = await postJson(apiFetch, '/api/coop/watchdog/dismiss', { id: wdId });
            if (disData?.coop) {
              applyCoopState(disData.coop);
            } else {
              state.coop.watchdogAlert = null;
              syncWatchdog?.();
            }
          } catch (err) {
            showToast(
              msg('coop.watchdog.toast_dismiss_fail', 'Dismiss failed: {err}', { err: err?.message || defaultErrorText }),
              { isError: true },
            );
          }
        }
      } finally {
        state.watchdogBusy = false;
        syncWatchdog?.();
      }
    }

    async function handBackToAgent({ note = '' } = {}) {
      if (isReadOnly() || state.handbackBusy) return;
      const cleanNote = String(note || '').trim();
      state.handbackBusy = true;
      syncHandback?.();
      try {
        const payload = { resumeAgent: true };
        if (cleanNote) payload.note = cleanNote;
        const convId = getConversationId();
        if (convId) payload.conversationId = convId;
        const data = await postJson(apiFetch, '/api/takeover/handback', payload);
        state.localTakeoverCount = 0;
        state.coop.takeoverSummary = null;
        if (data?.coop) {
          applyCoopState(data.coop);
        }
        onHandbackCleared?.(data);
        syncHandback?.();
        showToast(
          data?.resumed
            ? msg('coop.handback.toast_ok_resumed', 'Handed back & resumed Agent')
            : msg('coop.handback.toast_ok', 'Handed control back to Agent'),
        );
      } catch (err) {
        showToast(
          msg('coop.handback.toast_fail', 'Hand-back failed: {err}', { err: err?.message || defaultErrorText }),
          { isError: true },
        );
      } finally {
        state.handbackBusy = false;
        syncHandback?.();
      }
    }

    async function resolveGuardrailDecision(decision) {
      if (isReadOnly() || state.guardrailBusy) return;
      const gr = state.coop.pendingGuardrail;
      if (!gr?.id) return;
      state.guardrailBusy = true;
      syncGuardrail?.();
      try {
        const data = await postJson(apiFetch, '/api/guardrail/resolve', { id: gr.id, decision });
        if (data?.coop) {
          applyCoopState(data.coop);
        } else {
          state.coop.pendingGuardrail = null;
          syncGuardrail?.();
        }
        const msgKey =
          decision === 'allow_once'
            ? 'coop.guardrail.toast_allowed_once'
            : decision === 'allow_session'
              ? 'coop.guardrail.toast_allowed_session'
              : 'coop.guardrail.toast_denied';
        showToast(msg(msgKey, decision));
      } catch (err) {
        showToast(
          msg('coop.guardrail.toast_fail', 'Guardrail failed: {err}', { err: err?.message || defaultErrorText }),
          { isError: true },
        );
      } finally {
        state.guardrailBusy = false;
        syncGuardrail?.();
      }
    }

    async function pauseAgentExecution(reason = 'manual') {
      if (isReadOnly() || state.coopBusy) return;
      state.coopBusy = true;
      syncAgentPause?.();
      try {
        const data = await postJson(apiFetch, '/api/agent/pause', { reason });
        if (data?.coop) {
          applyCoopState(data.coop);
        } else {
          state.coop.paused = true;
          state.coop.reason = reason;
          syncAgentPause?.();
        }
        showToast(msg('coop.toast_paused', 'Agent paused'));
      } catch (err) {
        showToast(msg('coop.toast_pause_fail', 'Pause failed: {err}', { err: err?.message || defaultErrorText }), {
          isError: true,
        });
      } finally {
        state.coopBusy = false;
        syncAgentPause?.();
      }
    }

    async function resumeAgentExecution({ abort = false, note = '' } = {}) {
      if (isReadOnly() || state.coopBusy) return;
      state.coopBusy = true;
      syncAgentPause?.();
      try {
        const payload = abort ? { abort: true } : {};
        const cleanNote = String(note || '').trim();
        if (!abort && cleanNote) payload.note = cleanNote;
        const convId = getConversationId();
        if (convId) payload.conversationId = convId;
        const data = await postJson(apiFetch, '/api/agent/resume', payload);
        onResumeCleared?.(data);
        if (data?.coop) {
          applyCoopState(data.coop);
        } else {
          state.coop.paused = false;
          state.coop.reason = '';
          syncAgentPause?.();
        }
        showToast(
          abort
            ? msg('coop.toast_aborted', 'Aborted pending action')
            : msg('coop.toast_resumed', 'Agent resumed'),
        );
      } catch (err) {
        showToast(msg('coop.toast_resume_fail', 'Resume failed: {err}', { err: err?.message || defaultErrorText }), {
          isError: true,
        });
      } finally {
        state.coopBusy = false;
        syncAgentPause?.();
      }
    }

    return {
      applyGuardrailEvent,
      resolveGuidedStep,
      dismissWatchdogAlert,
      commitWatchdogTakeover,
      handBackToAgent,
      resolveGuardrailDecision,
      pauseAgentExecution,
      resumeAgentExecution,
    };
  }

  function formatPauseReason(reason, translate) {
    const tr = (key, fallback) => {
      if (typeof translate === 'function') {
        const res = translate(key, fallback);
        if (res && res !== key) return res;
      }
      return fallback;
    };
    const raw = String(reason || '').trim().toLowerCase();
    if (!raw || raw === 'manual' || raw === 'user') return tr('coop.paused_reason_manual', 'Paused manually');
    if (raw === 'double_esc' || raw === 'doubleesc' || raw === 'esc') {
      return tr('coop.paused_reason_double_esc', 'Paused via Double-Esc');
    }
    if (raw === 'mouse_override' || raw === 'human_mouse_override' || raw === 'humanmouseoverride' || raw === 'mouse') {
      return tr('coop.paused_reason_mouse_override', 'Yielded to physical mouse');
    }
    if (raw === 'watchdog_takeover' || raw === 'watchdog') {
      return tr('coop.paused_reason_watchdog_takeover', 'Paused via Watchdog Takeover');
    }
    return tr('coop.paused_reason_generic', 'Agent paused');
  }

  function formatGuardrailSummary(gr) {
    if (!gr || typeof gr !== 'object') return '';
    if (typeof gr.summary === 'string' && gr.summary.trim()) return gr.summary.trim();
    if (typeof gr.description === 'string' && gr.description.trim()) return gr.description.trim();
    const tool = String(gr.tool || gr.action || 'Action').trim();
    const app = String(gr.app || gr.appName || '').trim();
    return app ? `${tool} · ${app}` : tool;
  }

  function computeGuardrailRemainingSec(gr, now = Date.now()) {
    if (!gr || typeof gr !== 'object') return 0;
    let remainingMs = 0;
    const expiresAt = Number(gr.expiresAt || gr.deadlineAt || 0);
    if (expiresAt > 0) {
      remainingMs = Math.max(0, expiresAt - now);
    } else if (Number(gr.timeoutMs) > 0 && Number(gr.createdAt) > 0) {
      remainingMs = Math.max(0, Number(gr.createdAt) + Number(gr.timeoutMs) - now);
    } else if (Number(gr.remainingMs) > 0) {
      remainingMs = Number(gr.remainingMs);
    }
    return Math.max(0, Math.ceil(remainingMs / 1000));
  }

  /**
   * Shared `/api/takeover/input` transport helper.
   */
  async function postTakeoverInput(apiFetch, { pid, windowId, inputPayload } = {}) {
    return postJson(apiFetch, '/api/takeover/input', {
      pid,
      windowId,
      ...(inputPayload || {}),
    });
  }

  /**
   * Merge an incoming Coop snapshot into `state.coop`, returning pause-transition toast info.
   */
  function mergeCoopState(state, raw, { onAnnotations = null } = {}) {
    if (!state?.coop || !raw || typeof raw !== 'object') {
      return { applied: false, pauseToastKey: '', pauseToastFallback: '' };
    }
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
      if (typeof onAnnotations === 'function') {
        onAnnotations(src.activeAnnotations);
      } else {
        state.coop.activeAnnotations = src.activeAnnotations || null;
      }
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
    let pauseToastKey = '';
    let pauseToastFallback = '';
    if (!wasPaused && state.coop.paused) {
      const r = String(state.coop.reason || '').toLowerCase();
      if (r === 'double_esc' || r === 'doubleesc' || r === 'esc') {
        pauseToastKey = 'coop.toast_paused_double_esc';
        pauseToastFallback = 'Agent paused via Double-Esc';
      } else if (r === 'mouse_override' || r === 'human_mouse_override' || r === 'humanmouseoverride') {
        pauseToastKey = 'coop.toast_paused_mouse';
        pauseToastFallback = 'Physical mouse moved — Agent paused';
      }
    }
    return { applied: true, pauseToastKey, pauseToastFallback };
  }

  function getEffectiveTakeoverCount(state) {
    const serverCount = Number(state?.coop?.takeoverSummary?.count || 0);
    return Math.max(serverCount, Number(state?.localTakeoverCount || 0));
  }

  globalScope.AgyCuCoopClient = {
    parseSseData,
    normalizeGuardrailEvent,
    postJson,
    formatPauseReason,
    formatGuardrailSummary,
    computeGuardrailRemainingSec,
    postTakeoverInput,
    mergeCoopState,
    getEffectiveTakeoverCount,
    createCoopClient,
  };
})(window);

// Floating PiP SSE event stream, state polling, settings sync, and adaptive frame fetch
// controller (`src/sidecar/ui/pip-stream.js`).
// Classic IIFE (zero ES module imports) so it runs identically in WKWebView, Electron, and Chromium.
(function (globalScope) {
  'use strict';

  function createPipStreamController({
    state,
    el,
    token = '',
    apiFetch,
    i18n = null,
    shared = null,
    coopClient = null,
    hudMeter = null,
    t = (key) => key,
    isPanelHidden = () => false,
    isUnloaded = () => false,
    postNative = () => false,
    scheduleHitRegionsSync = () => {},
    setDot = () => {},
    hideAgentCursor = () => {},
    applyAgentCursorEvent = () => {},
    applyRecordingState = () => {},
    applyCoopState = () => {},
    applyGuardrailEvent = () => {},
    setTakeoverMode = () => {},
    syncUnlockGpuButton = () => {},
    syncPinnedUi = () => {},
    syncFocusUi = () => {},
    syncTakeoverUi = () => {},
    syncTopStatusUi = () => {},
    updateLabel = () => {},
    updateMetaHud = () => {},
    scheduleRender = () => {},
  } = {}) {
    let frameAbort = null;
    let frameTimer = null;
    let pollIntervalTimer = null;
    let sseSource = null;
    let sseReconnectTimer = null;
    let sseConnected = false;
    let sseRetryMs = 1500;
    let pollTickCount = 0;

    function cancelPendingFrame() {
      clearTimeout(frameTimer);
      frameTimer = null;
      if (frameAbort) {
        try {
          frameAbort.abort();
        } catch {
          // Ignore abort errors on cancel/unload.
        }
        frameAbort = null;
      }
    }

    function applyPipMetaFields(pipSt, { timestamp, recOverride = null, clearMissingAction = false } = {}) {
      const recSt = recOverride || pipSt.recording || null;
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
        timestamp > state.lastPinToggleAt + 500
      ) {
        state.pinned = pipSt.pinned;
        syncPinnedUi();
      }
      const hasActionField = Boolean(
        pipSt.actionTool || pipSt.actionEnded || typeof pipSt.actionLabel === 'string',
      );
      if (clearMissingAction || hasActionField) {
        state.actionLabel =
          (i18n && (pipSt.actionTool || pipSt.actionEnded)
            ? i18n.formatActionLabel(pipSt.actionTool, pipSt.actionApp, pipSt.actionEnded)
            : pipSt.actionLabel) || '';
        return true;
      }
      return false;
    }

    function syncLanguageFromPayload(hostLanguage, language) {
      if (typeof hostLanguage === 'string') {
        i18n?.setHostLang(hostLanguage);
      }
      if (language && i18n && language !== i18n.pref) {
        i18n.setLang(language);
      }
    }

    function showFrameError(message) {
      setDot('error');
      if (!state.bitmap && el.empty && el.emptyText) {
        el.empty.classList.add('is-error');
        el.empty.classList.remove('hidden');
        el.emptyText.textContent = message;
      }
    }

    function resolvePreferredWindow(windows, activeT, recommendedTarget, startedAt) {
      const findWin = (pid, windowId) => windows.find((w) => w.pid === pid && w.windowId === windowId);
      if (startedAt < state.lastManualSelectAt + 1200 && state.selected) {
        return (
          findWin(state.selected.pid, state.selected.windowId) || {
            pid: state.selected.pid,
            windowId: state.selected.windowId,
            appName: state.appName,
            inVirtualDisplay: state.selectedInVirtualDisplay,
          }
        );
      }
      if (activeT && activeT.pid) {
        const matched =
          (activeT.windowId && findWin(activeT.pid, activeT.windowId)) ||
          windows.find((w) => w.pid === activeT.pid) ||
          (activeT.windowId
            ? { pid: activeT.pid, windowId: activeT.windowId, appName: activeT.appName || '', inVirtualDisplay: false }
            : null);
        if (matched) return matched;
      }
      return (
        (state.selected && findWin(state.selected.pid, state.selected.windowId)) ||
        (recommendedTarget && findWin(recommendedTarget.pid, recommendedTarget.windowId)) ||
        windows[0] ||
        null
      );
    }

    async function syncSettings() {
      try {
        const res = await apiFetch('/api/settings?compact=1');
        if (!res.ok) return;
        const data = await res.json().catch(() => null);
        const s = data?.settings;
        if (!s) return;
        syncLanguageFromPayload(data.hostLanguage, s.language);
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
        syncLanguageFromPayload(data.hostLanguage, data.language);

        const pipSt = data.pip || {};
        applyPipMetaFields(pipSt, {
          timestamp: startedAt,
          recOverride: data.recording || pipSt.recording || null,
          clearMissingAction: true,
        });

        const windows = Array.isArray(data.windows) ? data.windows : [];
        const prevWinCount = state.windows.length;
        state.windows = windows;
        const activeT = pipSt.activeTarget;
        const preferred = resolvePreferredWindow(windows, activeT, data.recommendedTarget, startedAt);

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
      if (state.nativeStream || isPanelHidden() || state.paused) return;
      const ms =
        delayMs !== null ? Math.max(0, Math.round(delayMs)) : Math.max(16, Math.round(1000 / state.effectiveFps));
      frameTimer = setTimeout(fetchFrame, ms);
    }

    async function fetchFrame() {
      if (state.nativeStream || isPanelHidden()) return;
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

        if (state.nativeStream || isPanelHidden() || state.paused || frameAbort !== controller) return;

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
          const nextDelay = shared.computeAdaptiveDelay(state, elapsed, true);
          updateMetaHud({ idle: state.consecutive304 >= 3 });
          scheduleNextFrame(nextDelay);
          return;
        }

        if (!res.ok) {
          showFrameError(res.status === 403 ? t('pip.ui.perm_error') : t('pip.ui.frame_error'));
          scheduleNextFrame(900);
          return;
        }

        state.consecutive304 = 0;
        const etag = res.headers.get('ETag') || '';
        const blob = await res.blob();
        const bmp = await createImageBitmap(blob);
        if (state.nativeStream || state.paused || isPanelHidden() || frameAbort !== controller) {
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
        hudMeter?.recordFrame();
        const totalElapsed = performance.now() - startedAt;
        const nextDelay = shared.computeAdaptiveDelay(state, totalElapsed, false);
        updateMetaHud({ idle: false });
        scheduleRender();
        scheduleNextFrame(nextDelay);
        return;
      } catch (err) {
        if (err?.name === 'AbortError' || frameAbort !== controller) return;
        showFrameError(t('pip.ui.frame_error'));
      }

      scheduleNextFrame();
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
      if (isUnloaded() || isPanelHidden() || sseReconnectTimer || typeof EventSource !== 'function') return;
      const waitMs = sseRetryMs;
      sseRetryMs = Math.min(15_000, Math.round(sseRetryMs * 1.7));
      sseReconnectTimer = setTimeout(() => {
        sseReconnectTimer = null;
        connectSse();
      }, waitMs);
    }

    function connectSse() {
      if (isUnloaded() || isPanelHidden() || typeof EventSource !== 'function') return;
      closeSse();
      const url = token ? `/api/events?token=${encodeURIComponent(token)}` : '/api/events';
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
      const onSseJson = (name, handler) => {
        es.addEventListener?.(name, (ev) => {
          if (sseSource !== es) return;
          const payload = coopClient.parseSseData(ev);
          if (payload) handler(payload);
        });
      };

      es.addEventListener?.('open', markConnected);
      es.addEventListener?.('connected', (ev) => {
        markConnected();
        const payload = coopClient.parseSseData(ev);
        if (typeof payload?.pip?.activeConversationId === 'string') {
          state.conversationId = payload.pip.activeConversationId.trim();
        }
        if (payload?.coop && typeof payload.coop === 'object') {
          applyCoopState(payload.coop);
        }
      });

      onSseJson('coop', (payload) => applyCoopState(payload, { notifyReasonToast: true }));
      onSseJson('guardrail', (payload) => applyGuardrailEvent(payload));
      onSseJson('annotations', (payload) => {
        state.coop.activeAnnotations = payload;
      });
      onSseJson('recording', (payload) => applyRecordingState(payload));

      onSseJson('cursor', (payload) => {
        if (typeof payload !== 'object' || !state.virtualCursorEnabled) return;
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

      onSseJson('pip', (payload) => {
        if (typeof payload !== 'object') return;
        if (typeof payload.activeConversationId === 'string') {
          state.conversationId = payload.activeConversationId.trim();
        }
        const actionUpdated = applyPipMetaFields(payload, {
          timestamp: Date.now(),
          recOverride: payload.recording,
          clearMissingAction: false,
        });
        if (actionUpdated) updateLabel();
        if (
          payload.activeTarget &&
          (!state.selected ||
            state.selected.pid !== payload.activeTarget.pid ||
            state.selected.windowId !== payload.activeTarget.windowId)
        ) {
          if (!isPanelHidden()) void pollState();
        }
      });

      es.addEventListener?.('state-hint', (ev) => {
        if (sseSource !== es || isUnloaded()) return;
        const payload = coopClient.parseSseData(ev);
        const reason = typeof payload?.reason === 'string' ? payload.reason : '';
        if (reason === 'settings_updated' || reason === 'settings_reset') {
          void syncSettings();
        }
        if (isPanelHidden()) return;
        void pollState();
      });

      es.addEventListener?.('error', () => {
        if (sseSource !== es) return;
        closeSse();
        scheduleSseReconnect();
      });
    }

    function ensureSseConnected() {
      if (!sseSource && !isUnloaded()) connectSse();
    }

    function start() {
      connectSse();
      syncSettings().then(() => pollState()).then(() => scheduleNextFrame(15));
      if (!pollIntervalTimer) {
        pollIntervalTimer = setInterval(() => {
          if (isPanelHidden() || isUnloaded()) return;
          pollTickCount += 1;
          if (sseConnected && pollTickCount % 4 !== 0) return;
          pollState();
        }, 1600);
      }
    }

    function destroy() {
      closeSse();
      cancelPendingFrame();
      if (pollIntervalTimer) {
        clearInterval(pollIntervalTimer);
        pollIntervalTimer = null;
      }
    }

    return {
      syncSettings,
      pollState,
      cancelPendingFrame,
      scheduleNextFrame,
      fetchFrame,
      closeSse,
      scheduleSseReconnect,
      connectSse,
      ensureSseConnected,
      start,
      destroy,
    };
  }

  globalScope.AgyCuPipStream = {
    createPipStreamController,
  };
})(typeof window !== 'undefined' ? window : globalThis);

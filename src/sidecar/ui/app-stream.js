// SSE Client, State Polling, Frame Streaming Loop & Pane Visibility Lifecycle (`src/sidecar/ui/app-stream.js`).
// Shared by Aux Pane and Standalone HD Viewer. Classic IIFE (zero ES module syntax) for Antigravity `plugin://`, WKWebView, and Chromium.
(function (globalScope) {
  'use strict';

  const STATE_POLL_MS = 2200;
  const STATE_POLL_ACTIVE_MS = 900;
  const STATE_POLL_SSE_MS = 6500;
  const SSE_RECONNECT_BASE_MS = 1000;
  const SSE_RECONNECT_MAX_MS = 15000;

  function createStreamController({
    state,
    el,
    isViewer = false,
    isPluginScheme = false,
    isUnloaded = () => false,
    token = '',
    apiFetch,
    hudMeter,
    viewport,
    shared,
    coopClient,
    i18n,
    getConversationId = () => '',
    t,
    showToast,
    setPill,
    getSelectedWindow,
    hideAllVirtualCursors,
    repositionActiveVirtualCursor,
    syncVirtualCursors,
    applyRecordingState,
    syncRecordingUI,
    renderOnboardingPanel,
    hideOnboardingPanel,
    renderWindowOptions,
    renderWindowList,
    renderActivityTimeline,
    renderSessionsPanel,
    syncControlsUI,
    setTakeoverMode,
    clearXrayOverlay,
    clearHdCrop = null,
    applyCoopState,
    applyGuardrailEvent,
    applyAnnotationsState,
    handleSseActivity,
    syncTakeoverUI,
    repositionAnnotationsOverlay,
    loadUserSettings,
    loadMacros,
    loadRecordings,
    requestHostContext,
    requestHostTheme,
  }) {
    let frameAbort = null;
    let frameTimer = null;
    let pollTimer = null;
    let sseSource = null;
    let sseReconnectTimer = null;
    let paneResizeObserver = null;
    let lastPaneVisible = true;
    let stateHintTimer = null;
    let lastSurfacedRecError = '';
    let captureSeq = 0;
    let onVisibilityChange = null;
    let onWindowResize = null;
    let onWindowFocus = null;

    function setLastSurfacedRecError(sig) {
      lastSurfacedRecError = String(sig || '');
    }

    function clearStateHintTimer() {
      clearTimeout(stateHintTimer);
      stateHintTimer = null;
    }

    function isSseOpen() {
      return Boolean(sseSource);
    }

    function hasSsePending() {
      return Boolean(sseSource || sseReconnectTimer);
    }

    function applyPipState(pip) {
      if (!pip || typeof pip !== 'object') return;
      if (typeof pip.visible === 'boolean') state.pipVisible = pip.visible;
      if (typeof pip.supported === 'boolean') state.pipSupported = pip.supported;
      if (pip.activeTarget !== undefined) {
        state.agentTarget = pip.activeTarget || null;
        state.pipCursorTarget = null;
      }
      if (typeof pip.virtualCursorEnabled === 'boolean') {
        state.virtualCursorEnabled = pip.virtualCursorEnabled;
      }
      if (pip.activeTargetBounds !== undefined) state.activeTargetBounds = pip.activeTargetBounds || null;
      if (pip.cursor !== undefined) state.pipCursor = pip.cursor || null;
      if (Array.isArray(pip.activeRuns)) state.activeRuns = pip.activeRuns;

      const lastDirect = Number(pip.lastDirectActivityAt || 0);
      const hasRecentDirectTool =
        Number(pip.inflightCount || 0) > 0 || (lastDirect > 0 && Date.now() - lastDirect < 20_000);
      const recentlyActive =
        Boolean(state.agentTarget?.pid) && !pip.actionEnded && hasRecentDirectTool;
      if (state.agentActive && !recentlyActive) {
        // Reset manual collapse memory once an agent run finishes so future runs can auto-expand cleanly.
        state.userCollapsedPreview = false;
      }
      if (recentlyActive && !state.agentActive && !state.userCollapsedPreview && !isViewer) {
        state.previewOpen = true;
        scheduleNextFrame(15);
      }
      state.agentActive = recentlyActive;
    }

    function isPaneLayoutVisible() {
      if (isUnloaded() || document.hidden) return false;
      if (!isViewer) {
        if (
          typeof window.innerWidth === 'number' &&
          typeof window.innerHeight === 'number' &&
          (window.innerWidth <= 0 || window.innerHeight <= 0)
        ) {
          return false;
        }
        const docEl = document.documentElement;
        if (
          docEl &&
          typeof docEl.clientWidth === 'number' &&
          typeof docEl.clientHeight === 'number' &&
          (docEl.clientWidth <= 0 || docEl.clientHeight <= 0)
        ) {
          return false;
        }
      }
      return true;
    }

    function buildEventsUrl() {
      const qs = new URLSearchParams();
      if (token) qs.set('token', token);
      const convId = getConversationId();
      if (convId) qs.set('conversationId', convId);
      if (isPluginScheme) qs.set('transport', 'plugin');
      const suffix = qs.toString();
      return suffix ? `/api/events?${suffix}` : '/api/events';
    }

    function syncSseIndicator() {
      if (!el.sseDot) return;
      const connected = Boolean(state.sseConnected);
      el.sseDot.classList.toggle('hidden', !connected);
      el.sseDot.classList.toggle('connected', connected);
      el.sseDot.title = t('aux.sse_live');
    }

    const parseSseData = (ev) => {
      if (typeof coopClient?.parseSseData === 'function') return coopClient.parseSseData(ev);
      try {
        return ev && typeof ev.data === 'string' ? JSON.parse(ev.data) : null;
      } catch {
        return null;
      }
    };

    function handleSsePip(payload) {
      const convId = getConversationId();
      if (
        convId &&
        payload?.conversationId &&
        String(payload.conversationId) !== convId
      ) {
        return;
      }
      const pip = payload?.pip || payload;
      if (!pip || typeof pip !== 'object') return;
      const prevTargetPid = Number(state.agentTarget?.pid || 0);
      const prevTargetWid = Number(state.agentTarget?.windowId || 0);
      applyPipState(pip);
      if (state.autoFollow && state.agentTarget?.pid) {
        const hit =
          (state.agentTarget.windowId &&
            state.windows.find(
              (w) => w.pid === state.agentTarget.pid && w.windowId === state.agentTarget.windowId,
            )) ||
          state.windows.find((w) => w.pid === state.agentTarget.pid);
        const nextTarget = hit
          ? { pid: hit.pid, windowId: hit.windowId }
          : state.agentTarget.windowId
            ? { pid: state.agentTarget.pid, windowId: state.agentTarget.windowId }
            : null;
        const agentTargetChanged =
          Number(state.agentTarget.pid || 0) !== prevTargetPid ||
          Number(state.agentTarget.windowId || 0) !== prevTargetWid;
        const selectedDiffers =
          nextTarget &&
          (!state.selected ||
            state.selected.pid !== nextTarget.pid ||
            state.selected.windowId !== nextTarget.windowId);
        if (selectedDiffers && (agentTargetChanged || state.agentActive)) {
          state.selected = { ...nextTarget };
          state.lastEtag = '';
          state.frameSize = null;
          state.lastFrameWidth = 0;
          state.lastFrameHeight = 0;
          state.lastFrameOriginalWidth = 0;
          state.lastFrameOriginalHeight = 0;
          clearHdCrop?.({ resumeStream: false });
          hideAllVirtualCursors({ resetSeq: true });
          setTakeoverMode(false, { silent: true, restoreXray: false });
          clearXrayOverlay({ disable: true });
          if (isViewer || state.previewOpen) scheduleNextFrame(10);
        }
      }
      renderWindowOptions();
      renderWindowList();
      syncControlsUI();
      syncVirtualCursors();
    }

    function handleSseCursor(payload) {
      if (!payload || typeof payload !== 'object') return;
      const convId = getConversationId();
      if (
        convId &&
        payload.conversationId &&
        String(payload.conversationId) !== convId
      ) {
        return;
      }
      const payloadPid = Number(payload.pid || payload.activeTarget?.pid || 0);
      const payloadWid = Number(payload.windowId || payload.activeTarget?.windowId || 0);
      if (payloadPid <= 0) return;

      let matchedBySelectedFallback = false;
      if (state.agentTarget?.pid) {
        if (payloadPid !== Number(state.agentTarget.pid)) return;
        if (
          payloadWid > 0 &&
          Number(state.agentTarget.windowId || 0) > 0 &&
          payloadWid !== Number(state.agentTarget.windowId)
        ) {
          return;
        }
      } else {
        const selWin = getSelectedWindow() || state.selected;
        if (!selWin?.pid || payloadPid !== Number(selWin.pid)) return;
        if (
          payloadWid > 0 &&
          Number(selWin.windowId || 0) > 0 &&
          payloadWid !== Number(selWin.windowId)
        ) {
          return;
        }
        matchedBySelectedFallback = true;
      }

      const cursor = payload.cursor || (payload.nx !== undefined && payload.ny !== undefined ? payload : null);
      if (payload.activeTargetBounds) state.activeTargetBounds = payload.activeTargetBounds;
      if (typeof payload.virtualCursorEnabled === 'boolean') {
        state.virtualCursorEnabled = payload.virtualCursorEnabled;
      }
      if (cursor) {
        state.pipCursor = cursor;
        if (matchedBySelectedFallback) {
          const selWin = getSelectedWindow() || state.selected;
          state.pipCursorTarget = {
            pid: payloadPid,
            windowId: payloadWid || Number(selWin?.windowId || 0) || null,
          };
        }
      }
      syncVirtualCursors();
    }

    function handleSseRecording(payload, { silent = false } = {}) {
      const rec = payload?.recording || payload;
      if (!rec || typeof rec !== 'object') return;
      applyRecordingState(rec);
      syncRecordingUI();
      if (state.recording.active && !state.recording.error) {
        lastSurfacedRecError = '';
        return;
      }
      if (!isViewer && state.recording.error) {
        const errSig = `${state.recording.startedAt || 0}:${state.recording.error}`;
        if (silent) {
          lastSurfacedRecError = errSig;
        } else if (errSig !== lastSurfacedRecError) {
          lastSurfacedRecError = errSig;
          showToast(t('aux.rec_fail', { err: state.recording.error }), { isError: true });
        }
      }
    }

    function handleSseStateHint(payload) {
      if (isUnloaded()) return;
      const reason = typeof payload?.reason === 'string' ? payload.reason : '';
      if (reason === 'settings_updated' || reason === 'settings_reset') {
        void loadUserSettings({ initial: false });
      }
      if (!isViewer && (reason === 'macros_updated' || reason === 'macro_executed')) {
        void loadMacros();
      }
      if (!isViewer && state.galleryOpen && reason === 'recordings_updated') {
        void loadRecordings();
      }
      clearTimeout(stateHintTimer);
      const force = Boolean(payload?.force);
      stateHintTimer = setTimeout(() => {
        stateHintTimer = null;
        if (!isUnloaded() && !document.hidden) {
          void pollState({ force });
        }
      }, 120);
    }

    function closeEventSource() {
      clearTimeout(sseReconnectTimer);
      sseReconnectTimer = null;
      if (sseSource) {
        try {
          sseSource.close?.();
        } catch {
          // Ignore close errors.
        }
        sseSource = null;
      }
      if (state.sseConnected) {
        state.sseConnected = false;
        syncSseIndicator();
      }
    }

    function scheduleSseReconnect() {
      clearTimeout(sseReconnectTimer);
      sseReconnectTimer = null;
      const ES = typeof EventSource === 'function' ? EventSource : window.EventSource;
      if (isUnloaded() || state.sseSuperseded || !isPaneLayoutVisible() || typeof ES !== 'function') return;
      const delay = Math.min(SSE_RECONNECT_MAX_MS, Math.max(SSE_RECONNECT_BASE_MS, state.sseBackoffMs));
      state.sseBackoffMs = Math.min(SSE_RECONNECT_MAX_MS, delay * 2);
      sseReconnectTimer = setTimeout(() => {
        sseReconnectTimer = null;
        if (!isUnloaded() && !state.sseSuperseded && isPaneLayoutVisible()) {
          connectEventSource();
        }
      }, delay);
    }

    function connectEventSource() {
      if (isUnloaded()) return;
      if (!isPaneLayoutVisible()) {
        closeEventSource();
        return;
      }
      const ES = typeof EventSource === 'function' ? EventSource : window.EventSource;
      if (typeof ES !== 'function') return;
      state.sseSuperseded = false;
      closeEventSource();

      let source = null;
      try {
        source = new ES(buildEventsUrl());
      } catch {
        scheduleSseReconnect();
        return;
      }
      sseSource = source;

      const markConnected = () => {
        if (sseSource !== source || isUnloaded()) return;
        state.sseSuperseded = false;
        state.sseConnected = true;
        state.sseBackoffMs = SSE_RECONNECT_BASE_MS;
        syncSseIndicator();
        scheduleStatePoll();
      };

      source.addEventListener?.('open', markConnected);
      source.addEventListener?.('connected', (ev) => {
        markConnected();
        const data = parseSseData(ev);
        if (data?.recording) handleSseRecording(data.recording, { silent: true });
        if (data?.pip) handleSsePip(data.pip);
        if (!isViewer && data?.coop && typeof data.coop === 'object') {
          applyCoopState(data.coop);
        }
      });
      source.addEventListener?.('coop', (ev) => {
        if (isViewer || sseSource !== source || isUnloaded()) return;
        const payload = parseSseData(ev);
        if (payload) applyCoopState(payload, { notifyReasonToast: true });
      });
      source.addEventListener?.('guardrail', (ev) => {
        if (isViewer || sseSource !== source || isUnloaded()) return;
        const payload = parseSseData(ev);
        if (payload) applyGuardrailEvent(payload);
      });
      source.addEventListener?.('annotations', (ev) => {
        if (isViewer || sseSource !== source || isUnloaded()) return;
        const payload = parseSseData(ev);
        if (payload) applyAnnotationsState(payload);
      });
      source.addEventListener?.('activity', (ev) => {
        if (sseSource !== source || isUnloaded()) return;
        handleSseActivity(parseSseData(ev));
      });
      source.addEventListener?.('pip', (ev) => {
        if (sseSource !== source || isUnloaded()) return;
        handleSsePip(parseSseData(ev));
      });
      source.addEventListener?.('cursor', (ev) => {
        if (sseSource !== source || isUnloaded()) return;
        handleSseCursor(parseSseData(ev));
      });
      source.addEventListener?.('recording', (ev) => {
        if (sseSource !== source || isUnloaded()) return;
        handleSseRecording(parseSseData(ev));
      });
      source.addEventListener?.('state-hint', (ev) => {
        if (sseSource !== source || isUnloaded()) return;
        handleSseStateHint(parseSseData(ev));
      });
      source.addEventListener?.('superseded', () => {
        if (sseSource !== source || isUnloaded()) return;
        // Another newer plugin:// pane reclaimed the limited HTTP/1.1 SSE slot; gracefully fall back to polling
        // without tight reconnect loops until this pane becomes actively focused/visible again.
        state.sseSuperseded = true;
        closeEventSource();
        scheduleStatePoll();
      });
      source.addEventListener?.('error', () => {
        if (sseSource !== source || isUnloaded()) return;
        closeEventSource();
        scheduleStatePoll();
        if (!state.sseSuperseded) {
          scheduleSseReconnect();
        }
      });
    }

    async function pollState({ force = false } = {}) {
      try {
        const qs = new URLSearchParams();
        if (force) qs.set('force', '1');
        const convId = getConversationId();
        if (convId) qs.set('conversationId', convId);
        const suffix = qs.toString() ? `?${qs.toString()}` : '';
        const res = await apiFetch(`/api/state${suffix}`);
        let data = null;
        try {
          data = await res.json();
        } catch {
          data = null;
        }
        if (!res.ok || !data?.ok) {
          const errMsg = data?.error || `HTTP ${res.status}`;
          state.sessionsLoaded = true;
          state.sessionsError = errMsg;
          renderSessionsPanel();
          renderOnboardingPanel(data?.code === 'BINARY_MISSING' ? 'binary_missing' : 'error', errMsg);
          setPill('error', 'ERROR');
          return;
        }

        if (typeof data.hostLanguage === 'string') {
          i18n?.setHostLang(data.hostLanguage);
        }
        if (data.language && i18n && data.language !== i18n.pref) {
          i18n.setLang(data.language);
        }
        state.status = data.status;
        state.windows = data.windows || [];
        state.displays = data.displays || [];
        state.sessions = data.sessions || [];
        state.sessionsLoaded = true;
        state.sessionsError =
          data.status === 'binary_missing'
            ? t('aux.onboard.missing_title')
            : data.status === 'permissions_needed'
              ? t('aux.onboard.perm_title')
              : '';
        state.ownedDisplayIds = data.ownedDisplayIds || [];
        const incomingActivity = Array.isArray(data.recentActivity) ? data.recentActivity : [];
        if (incomingActivity.length === 0) {
          state.recentActivity = [];
          state.activityFullLoaded = false;
        } else if (
          state.activityOpen &&
          state.activityFullLoaded &&
          state.recentActivity.length > incomingActivity.length
        ) {
          const seen = new Set(incomingActivity.map((x) => String(x?.id || '')));
          const tail = state.recentActivity.filter((x) => {
            const id = String(x?.id || '');
            return !id || !seen.has(id);
          });
          state.recentActivity = [...incomingActivity, ...tail].slice(0, 40);
        } else {
          state.recentActivity = incomingActivity;
        }
        state.permissions = data.permissions;
        if (data.recording) {
          applyRecordingState(data.recording);
        }
        if (data.pip) {
          applyPipState(data.pip);
        }
        if (!isViewer && data.coop && typeof data.coop === 'object') {
          applyCoopState(data.coop);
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
            state.frameSize = null;
            state.lastFrameWidth = 0;
            state.lastFrameHeight = 0;
            state.lastFrameOriginalWidth = 0;
            state.lastFrameOriginalHeight = 0;
            clearHdCrop?.({ resumeStream: false });
            hideAllVirtualCursors({ resetSeq: true });
            setTakeoverMode(false, { silent: true, restoreXray: false });
            clearXrayOverlay({ disable: true });
            if (state.previewOpen) scheduleNextFrame(10);
          }
        } else if (!stillAlive) {
          state.selected = autoTarget ? { ...autoTarget } : null;
          state.lastEtag = '';
          state.frameSize = null;
          state.lastFrameWidth = 0;
          state.lastFrameHeight = 0;
          state.lastFrameOriginalWidth = 0;
          state.lastFrameOriginalHeight = 0;
          clearHdCrop?.({ resumeStream: false });
          hideAllVirtualCursors({ resetSeq: true });
          setTakeoverMode(false, { silent: true, restoreXray: false });
          clearXrayOverlay({ disable: true });
        }

        renderWindowOptions();
        renderWindowList();
        renderActivityTimeline();
        renderSessionsPanel();
        syncControlsUI();
        if (!isViewer) {
          syncTakeoverUI();
          repositionAnnotationsOverlay();
        }

        if (!state.selected) {
          viewport.clearBitmap();
          state.frameSize = null;
          state.lastFrameWidth = 0;
          state.lastFrameHeight = 0;
          state.lastFrameOriginalWidth = 0;
          state.lastFrameOriginalHeight = 0;
          clearHdCrop?.({ resumeStream: false });
          hideAllVirtualCursors({ resetSeq: true });
          if (el.stageEmpty) el.stageEmpty.classList.remove('hidden');
          if (el.stageEmptyText) el.stageEmptyText.textContent = t('aux.stage_empty_none');
          setPill('idle', 'IDLE');
        } else {
          syncVirtualCursors();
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
        state.sessionsLoaded = true;
        state.sessionsError = err?.message || 'offline';
        renderSessionsPanel();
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
      // Zero timer churn while collapsed in standby mode or unloaded!
      if (isUnloaded() || (!isViewer && !state.previewOpen && !state.expanded)) return;
      const intervalMs =
        delayOverride !== null
          ? Math.max(0, Math.round(delayOverride))
          : Math.max(16, Math.round(1000 / state.effectiveFps));
      frameTimer = setTimeout(fetchFrameTick, intervalMs);
    }

    async function fetchFrameTick() {
      if (!isViewer && !state.previewOpen && !state.expanded) return;
      if (state.hdCropActive) {
        scheduleNextFrame(500);
        return;
      }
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

        if (seq !== captureSeq || state.hdCropActive) return;

        if (res.status === 404) {
          state.lastEtag = '';
          await pollState({ force: true });
          if (seq === captureSeq) scheduleNextFrame(350);
          return;
        }

        const latencyMs = Number(res.headers.get('X-Frame-Latency-Ms') || 0);
        const frameW = Number(res.headers.get('X-Frame-Width') || 0);
        const frameH = Number(res.headers.get('X-Frame-Height') || 0);
        const origW = Number(res.headers.get('X-Frame-Original-Width') || 0);
        const origH = Number(res.headers.get('X-Frame-Original-Height') || 0);
        if (frameW > 0 && frameH > 0) {
          state.lastFrameWidth = frameW;
          state.lastFrameHeight = frameH;
        }
        if (origW > 0 && origH > 0) {
          state.lastFrameOriginalWidth = origW;
          state.lastFrameOriginalHeight = origH;
        }
        state.lastLatencyMs = latencyMs;

        const elapsed = performance.now() - startedAt;
        state.ewmaLatencyMs = state.ewmaLatencyMs ? state.ewmaLatencyMs * 0.78 + elapsed * 0.22 : elapsed;

        if (res.status === 304) {
          state.dedup304Count += 1;
          state.consecutive304 += 1;
          const nextDelay = shared.computeAdaptiveDelay(state, elapsed, true);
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

        if (seq !== captureSeq || state.hdCropActive) {
          bitmap.close?.();
          return;
        }

        state.lastEtag = etag;
        state.frameSize =
          bitmap.width > 16 && bitmap.height > 16 ? { width: bitmap.width, height: bitmap.height } : null;
        if (bitmap.width > 0 && bitmap.height > 0) {
          state.lastFrameWidth = bitmap.width;
          state.lastFrameHeight = bitmap.height;
        }
        viewport.setBitmap(bitmap);
        repositionActiveVirtualCursor();
        if (el.stageEmpty) el.stageEmpty.classList.add('hidden');
        hudMeter.recordFrame();
        const nextDelay = shared.computeAdaptiveDelay(state, performance.now() - startedAt, false);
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

    function scheduleStatePoll() {
      clearTimeout(pollTimer);
      pollTimer = null;
      if (isUnloaded()) return;
      let delayMs;
      if (state.sseConnected) {
        delayMs = STATE_POLL_SSE_MS;
      } else {
        const fastCursorPoll =
          state.agentActive && (isViewer || state.previewOpen) && state.virtualCursorEnabled && !state.paused;
        delayMs = fastCursorPoll ? STATE_POLL_ACTIVE_MS : STATE_POLL_MS;
      }
      pollTimer = setTimeout(async () => {
        pollTimer = null;
        if (isUnloaded()) return;
        if (isPaneLayoutVisible()) {
          await pollState();
        }
        if (!isUnloaded()) scheduleStatePoll();
      }, delayMs);
    }

    function syncPaneVisibility({ forceReconnect = false } = {}) {
      if (isUnloaded()) return;
      const visible = isPaneLayoutVisible();
      const becameVisible = visible && !lastPaneVisible;
      lastPaneVisible = visible;
      if (visible) {
        if (becameVisible || forceReconnect) {
          state.sseSuperseded = false;
          void pollState();
          scheduleStatePoll();
          if (!state.sseConnected && !sseSource) {
            state.sseBackoffMs = SSE_RECONNECT_BASE_MS;
            connectEventSource();
          }
          requestHostContext();
          requestHostTheme();
          if (!state.paused && (isViewer || state.previewOpen)) {
            scheduleNextFrame(20);
          }
        }
      } else {
        closeEventSource();
        stopFrameLoop();
        hideAllVirtualCursors();
      }
    }

    function wireEvents() {
      lastPaneVisible = isPaneLayoutVisible();
      onVisibilityChange = () => {
        syncPaneVisibility({ forceReconnect: !document.hidden });
      };
      onWindowResize = () => {
        syncPaneVisibility();
      };
      onWindowFocus = () => {
        if (state.sseSuperseded && isPaneLayoutVisible() && !sseSource) {
          syncPaneVisibility({ forceReconnect: true });
        }
      };

      document.addEventListener('visibilitychange', onVisibilityChange);
      window.addEventListener('resize', onWindowResize);
      window.addEventListener('focus', onWindowFocus);

      if (!isViewer && typeof ResizeObserver === 'function' && document.documentElement) {
        try {
          paneResizeObserver = new ResizeObserver(() => {
            syncPaneVisibility();
          });
          paneResizeObserver.observe(document.documentElement);
        } catch {
          paneResizeObserver = null;
        }
      }
    }

    function destroy() {
      if (paneResizeObserver) {
        try {
          paneResizeObserver.disconnect();
        } catch {
          // Ignore teardown errors.
        }
        paneResizeObserver = null;
      }
      if (onVisibilityChange) {
        document.removeEventListener?.('visibilitychange', onVisibilityChange);
        onVisibilityChange = null;
      }
      if (onWindowResize) {
        window.removeEventListener?.('resize', onWindowResize);
        onWindowResize = null;
      }
      if (onWindowFocus) {
        window.removeEventListener?.('focus', onWindowFocus);
        onWindowFocus = null;
      }
      stopFrameLoop();
      closeEventSource();
      clearTimeout(pollTimer);
      pollTimer = null;
      clearTimeout(stateHintTimer);
      stateHintTimer = null;
    }

    return {
      applyPipState,
      isPaneLayoutVisible,
      buildEventsUrl,
      syncSseIndicator,
      handleSsePip,
      handleSseCursor,
      handleSseRecording,
      handleSseStateHint,
      closeEventSource,
      scheduleSseReconnect,
      connectEventSource,
      pollState,
      stopFrameLoop,
      scheduleNextFrame,
      fetchFrameTick,
      updateFrameMeta,
      scheduleStatePoll,
      syncPaneVisibility,
      setLastSurfacedRecError,
      clearStateHintTimer,
      isSseOpen,
      hasSsePending,
      wireEvents,
      destroy,
    };
  }

  globalScope.AgyCuAppStream = { createStreamController };
})(typeof window !== 'undefined' ? window : globalThis);

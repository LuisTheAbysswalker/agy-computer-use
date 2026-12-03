// Ultra-clean Codex-style Floating PiP frontend controller (`src/sidecar/ui/pip.js`).
// Classic IIFE (zero ES module imports) so it runs identically in WKWebView, Electron, and Chromium.
(function () {
  const BOOT = window.__AGY_CU_BOOT__ || {};
  const PARAMS = new URLSearchParams(window.location.search);
  const I18N = window.AgyCuI18n;
  const t = (key, vars) => (I18N ? I18N.t(key, vars) : key);

  function readToken() {
    const q = PARAMS.get('token') || PARAMS.get('viewerToken') || '';
    if (q) {
      try {
        const clean = new URL(window.location.href);
        clean.searchParams.delete('token');
        clean.searchParams.delete('viewerToken');
        window.history.replaceState(null, '', clean.pathname + clean.search);
      } catch {
        // Ignore history restrictions in embedded WKWebView.
      }
    }
    return q || BOOT.token || '';
  }

  const TOKEN = readToken();
  const NATIVE_HOST = window.webkit?.messageHandlers?.pipHost || null;

  const state = {
    selected:
      BOOT.initialPid && BOOT.initialWindowId
        ? { pid: BOOT.initialPid, windowId: BOOT.initialWindowId }
        : null,
    appName: '',
    actionLabel: '',
    expanded: false,
    paused: false,
    nativeStream: false,
    nativeFps: 60,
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
    stopArmed: false,
    stopTimer: null,
  };

  const el = {
    shell: document.getElementById('pip-shell'),
    viewport: document.getElementById('pip-viewport'),
    canvas: document.getElementById('pip-canvas'),
    empty: document.getElementById('pip-empty'),
    emptyText: document.getElementById('pip-empty-text'),
    dot: document.getElementById('pip-dot'),
    label: document.getElementById('pip-label'),
    hint: document.getElementById('pip-hint'),
    meta: document.getElementById('pip-meta'),
    btnExpand: document.getElementById('pip-expand'),
    btnPause: document.getElementById('pip-pause'),
    pauseGlyph: document.getElementById('pip-pause-glyph'),
    btnStop: document.getElementById('pip-stop'),
    stopGlyph: document.getElementById('pip-stop-glyph'),
    btnClose: document.getElementById('pip-close'),
  };

  let frameAbort = null;
  let frameTimer = null;
  let rafId = 0;
  let panelHidden = false;

  function apiFetch(url, options = {}) {
    const headers = new Headers(options.headers || {});
    if (TOKEN) headers.set('X-Sidecar-Token', TOKEN);
    if (options.body && typeof options.body === 'string' && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    return fetch(url, { ...options, headers });
  }

  function setDot(kind) {
    if (!el.dot) return;
    el.dot.className = `pip-dot${kind ? ` ${kind}` : ''}`;
  }

  function updateLabel() {
    if (!el.label) return;
    if (state.actionLabel) {
      el.label.textContent = state.actionLabel;
    } else if (state.appName) {
      el.label.textContent = state.appName;
    } else {
      el.label.textContent = 'Computer Use';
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

  function applyNativeStreamMode(active, fps = 0) {
    const next = Boolean(active);
    const changed = next !== state.nativeStream;
    state.nativeStream = next;
    if (fps > 0) state.nativeFps = fps;
    document.documentElement.classList.toggle('native-stream', next);
    el.shell?.classList.toggle('native-stream', next);
    if (next) {
      clearTimeout(frameTimer);
      if (frameAbort) frameAbort.abort();
      if (el.empty) el.empty.classList.add('hidden');
      setDot(state.paused ? 'paused' : 'live');
      if (el.meta) {
        const prefix = state.fpsMode === 'auto' ? 'Auto · ' : '';
        el.meta.textContent = `${prefix}${state.nativeFps || state.fps} fps · GPU`;
      }
    } else if (changed && !panelHidden && !state.paused) {
      state.lastEtag = '';
      scheduleNextFrame(10);
    }
  }

  function scheduleRender() {
    syncNativeTransform();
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

  function resetZoom() {
    state.zoom = 1;
    state.panX = 0;
    state.panY = 0;
    scheduleRender();
  }

  function updateHintText() {
    if (el.hint) {
      el.hint.textContent = state.expanded ? t('pip.ui.hint_expanded') : t('pip.ui.hint_compact');
    }
  }

  function toggleExpand() {
    state.expanded = !state.expanded;
    state.lastEtag = '';
    resetZoom();
    updateHintText();
    if (NATIVE_HOST) {
      NATIVE_HOST.postMessage({ action: 'setExpanded', expanded: state.expanded });
    }
    scheduleNextFrame(10);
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
    } catch {
      // Keep defaults.
    }
  }

  async function pollState() {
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
      state.actionLabel =
        (I18N && (pipSt.actionTool || pipSt.actionEnded)
          ? I18N.formatActionLabel(pipSt.actionTool, pipSt.actionApp, pipSt.actionEnded)
          : pipSt.actionLabel) || '';

      const windows = data.windows || [];
      const activeT = pipSt.activeTarget;
      let preferred = null;
      if (activeT && activeT.pid) {
        preferred =
          (activeT.windowId && windows.find((w) => w.pid === activeT.pid && w.windowId === activeT.windowId)) ||
          windows.find((w) => w.pid === activeT.pid) ||
          (activeT.windowId
            ? { pid: activeT.pid, windowId: activeT.windowId, appName: activeT.appName || '' }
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
          scheduleNextFrame(10);
        }
        state.appName = preferred.appName || preferred.title || 'Desktop';
      } else {
        state.selected = null;
        state.appName = '';
        if (el.empty) el.empty.classList.remove('hidden');
        if (el.emptyText) el.emptyText.textContent = t('pip.ui.waiting');
        setDot('');
      }
      updateLabel();
    } catch {
      // Retry on next poll.
    }
  }

  function computeAdaptiveDelay(elapsedMs, wasStatic) {
    if (state.fpsMode !== 'auto') {
      const idleFps = wasStatic && state.consecutive304 >= 3 ? Math.min(state.fps, 3) : state.fps;
      state.effectiveFps = idleFps;
      return Math.max(0, Math.round(1000 / idleFps) - elapsedMs);
    }
    if (wasStatic && state.consecutive304 >= 3) {
      state.effectiveFps = state.consecutive304 >= 8 ? 2 : 3;
      return Math.max(0, Math.round(1000 / state.effectiveFps) - elapsedMs);
    }
    const avg = state.ewmaLatencyMs || elapsedMs || 90;
    // Start at max sustainable rate; if host/driver slows down (>240ms), step down smoothly with breathing room.
    if (avg <= 160) {
      state.effectiveFps = Math.max(6, Math.min(30, Math.round(1000 / Math.max(33, avg))));
      return Math.max(0, Math.round(1000 / 30) - elapsedMs);
    }
    if (avg <= 260) {
      state.effectiveFps = Math.max(4, Math.round(900 / avg));
      return Math.max(20, Math.round(1000 / state.effectiveFps) - elapsedMs);
    }
    state.effectiveFps = Math.max(2, Math.floor(800 / avg));
    return Math.max(60, Math.round(1000 / state.effectiveFps) - elapsedMs);
  }

  function scheduleNextFrame(delayMs = null) {
    clearTimeout(frameTimer);
    if (state.nativeStream) return;
    const ms = delayMs !== null ? Math.max(0, Math.round(delayMs)) : Math.max(16, Math.round(1000 / state.effectiveFps));
    frameTimer = setTimeout(fetchFrame, ms);
  }

  async function fetchFrame() {
    if (state.nativeStream) return;
    if (panelHidden) {
      scheduleNextFrame(1200);
      return;
    }
    if (state.paused) {
      setDot('paused');
      scheduleNextFrame(500);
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
    const dim = state.expanded ? state.expandedDim : state.compactDim;
    const headers = {};
    if (state.lastEtag) headers['If-None-Match'] = state.lastEtag;
    const startedAt = performance.now();

    try {
      const res = await apiFetch(
        `/api/frame?pid=${pid}&window_id=${windowId}&dim=${dim}&format=${state.streamFormat}&quality=${state.jpegQuality}`,
        { headers, signal: controller.signal },
      );

      if (state.nativeStream) return;

      if (res.status === 404) {
        state.lastEtag = '';
        await pollState();
        scheduleNextFrame(250);
        return;
      }

      const latency = Number(res.headers.get('X-Frame-Latency-Ms') || 0);
      const elapsed = performance.now() - startedAt;
      state.ewmaLatencyMs = state.ewmaLatencyMs ? state.ewmaLatencyMs * 0.7 + elapsed * 0.3 : elapsed;
      if (res.status === 304) {
        state.consecutive304 += 1;
        setDot('live');
        const nextDelay = computeAdaptiveDelay(elapsed, true);
        if (el.meta) {
          const modeTag = state.fpsMode === 'auto' ? `Auto ${state.effectiveFps}fps · ` : '';
          el.meta.textContent = `${modeTag}${latency}ms · 304`;
        }
        scheduleNextFrame(nextDelay);
        return;
      }

      if (!res.ok) {
        setDot('error');
        scheduleNextFrame(900);
        return;
      }

      state.consecutive304 = 0;
      const etag = res.headers.get('ETag') || '';
      const blob = await res.blob();
      const bmp = await createImageBitmap(blob);
      if (state.nativeStream) {
        bmp.close?.();
        return;
      }
      if (state.bitmap && typeof state.bitmap.close === 'function') {
        state.bitmap.close();
      }
      state.bitmap = bmp;
      state.lastEtag = etag;
      if (el.empty) el.empty.classList.add('hidden');
      setDot('live');
      const totalElapsed = performance.now() - startedAt;
      const nextDelay = computeAdaptiveDelay(totalElapsed, false);
      if (el.meta) {
        const modeTag = state.fpsMode === 'auto' ? `Auto ~${state.effectiveFps}fps · ` : '';
        el.meta.textContent = `${modeTag}${bmp.width}×${bmp.height} · ${latency}ms`;
      }
      scheduleRender();
      scheduleNextFrame(nextDelay);
      return;
    } catch (err) {
      if (err.name !== 'AbortError') setDot('error');
    }

    scheduleNextFrame();
  }

  function wire() {
    el.btnExpand?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      toggleExpand();
    });

    el.btnPause?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      state.paused = !state.paused;
      if (el.pauseGlyph) el.pauseGlyph.textContent = state.paused ? '▶' : '⏸';
      if (NATIVE_HOST) {
        NATIVE_HOST.postMessage({ action: 'setPaused', paused: state.paused });
      }
      if (!state.paused) {
        setDot('live');
        if (!state.nativeStream) scheduleNextFrame(10);
      } else {
        setDot('paused');
      }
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
        clearTimeout(state.stopTimer);
        state.stopTimer = setTimeout(() => {
          state.stopArmed = false;
          el.btnStop.classList.remove('armed');
          el.shell?.classList.remove('controls-pinned');
          if (el.stopGlyph) el.stopGlyph.textContent = '■';
        }, 3500);
        return;
      }
      clearTimeout(state.stopTimer);
      state.stopArmed = false;
      el.btnStop.classList.remove('armed');
      el.shell?.classList.remove('controls-pinned');
      if (el.stopGlyph) el.stopGlyph.textContent = '■';
      try {
        await apiFetch('/api/revoke', { method: 'POST', body: '{}' });
        state.actionLabel = t('pip.ui.stopped');
        updateLabel();
      } catch {
        // Ignore.
      }
    });

    el.viewport?.addEventListener('dblclick', () => {
      if (state.expanded && state.zoom > 1.05) {
        resetZoom();
      } else {
        toggleExpand();
      }
    });

    el.viewport?.addEventListener(
      'wheel',
      (ev) => {
        if (!state.expanded) return;
        ev.preventDefault();
        const factor = ev.deltaY < 0 ? 1.15 : 1 / 1.15;
        state.zoom = Math.max(1, Math.min(4.5, state.zoom * factor));
        if (state.zoom <= 1.02) resetZoom();
        else scheduleRender();
      },
      { passive: false },
    );

    el.viewport?.addEventListener('mousedown', (ev) => {
      if (ev.button !== 0) return;
      if (state.expanded && state.zoom > 1.02) {
        state.panning = true;
        el.viewport.classList.add('dragging');
        state.panStart = { x: ev.clientX, y: ev.clientY, panX: state.panX, panY: state.panY };
      } else if (NATIVE_HOST) {
        NATIVE_HOST.postMessage({ action: 'drag' });
      }
    });

    window.addEventListener('mousemove', (ev) => {
      if (!state.panning) return;
      state.panX = state.panStart.panX + (ev.clientX - state.panStart.x);
      state.panY = state.panStart.panY + (ev.clientY - state.panStart.y);
      scheduleRender();
    });

    window.addEventListener('mouseup', () => {
      state.panning = false;
      el.viewport?.classList.remove('dragging');
    });

    window.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        if (state.expanded) toggleExpand();
        else closePip();
      }
    });

    if (typeof ResizeObserver === 'function' && el.viewport) {
      new ResizeObserver(() => scheduleRender()).observe(el.viewport);
    }
    window.addEventListener('resize', () => scheduleRender());
  }

  window.__agyPipSync = function (opts = {}) {
    if (typeof opts.expanded === 'boolean') {
      state.expanded = opts.expanded;
      updateHintText();
      resetZoom();
    }
    if (typeof opts.hidden === 'boolean') {
      panelHidden = opts.hidden;
      if (panelHidden && frameAbort) frameAbort.abort();
    }
    if (typeof opts.nativeStream === 'boolean') {
      applyNativeStreamMode(opts.nativeStream, Number(opts.nativeFps) || 0);
    }
  };

  window.__agyPipRefresh = function (opts = {}) {
    panelHidden = false;
    if (typeof opts.expanded === 'boolean') {
      state.expanded = opts.expanded;
      updateHintText();
      resetZoom();
    }
    if (typeof opts.nativeStream === 'boolean') {
      applyNativeStreamMode(opts.nativeStream, Number(opts.nativeFps) || 0);
    }
    syncSettings().then(() => pollState()).then(() => {
      if (!state.nativeStream) scheduleNextFrame(15);
    });
  };

  I18N?.applyDom();
  I18N?.onChange(() => {
    updateHintText();
    updateLabel();
  });
  wire();
  syncSettings().then(() => pollState()).then(() => scheduleNextFrame(15));
  setInterval(() => {
    if (!panelHidden) pollState();
  }, 1600);
})();

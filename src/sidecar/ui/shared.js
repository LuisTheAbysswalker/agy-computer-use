// Shared zero-dependency frontend utilities & vector icons (`src/sidecar/ui/shared.js`).
// Classic IIFE (zero ES module imports) so it runs identically in Electron plugin://, WKWebView, and Chromium.
(function (globalScope) {
  const ICONS = Object.freeze({
    pause:
      '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><rect x="4" y="3.2" width="2.8" height="9.6" rx="0.9"/><rect x="9.2" y="3.2" width="2.8" height="9.6" rx="0.9"/></svg>',
    play:
      '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M4.6 3.2l8.2 4.8-8.2 4.8V3.2z"/></svg>',
    stop:
      '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><rect x="4" y="4" width="8" height="8" rx="1.8"/></svg>',
    expand:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.8 2.6h3.6v3.6M6.2 13.4H2.6V9.8M13.2 2.8L9.2 6.8M2.8 13.2l4-4"/></svg>',
    restore:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.2 5.8h3.2M10.2 5.8V2.6M5.8 10.2H2.6M5.8 10.2v3.2M13.4 2.6L10.2 5.8M2.6 13.4l3.2-3.2"/></svg>',
    pin:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.7 2.4l3.9 3.9-1.4 1.4-1.3-.3-2.5 2.5.4 1.8-1.1 1.1-2.5-2.5-2.8 2.8m2.8-2.8L2.7 7.8l1.1-1.1 1.8.4 2.5-2.5-.3-1.3 1.9-.9z"/></svg>',
    camera:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.2 5.4a1.4 1.4 0 0 1 1.4-1.4h1.6l.9-1.3h3.8l.9 1.3h1.6a1.4 1.4 0 0 1 1.4 1.4v6.2a1.4 1.4 0 0 1-1.4 1.4H3.6a1.4 1.4 0 0 1-1.4-1.4V5.4z"/><circle cx="8" cy="8.5" r="2.3"/></svg>',
    copyImg:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5.2" y="5.2" width="8.2" height="8.2" rx="1.6"/><path d="M3.8 10.8h-.6a1.4 1.4 0 0 1-1.4-1.4V3.6a1.4 1.4 0 0 1 1.4-1.4h5.8a1.4 1.4 0 0 1 1.4 1.4v.6"/></svg>',
    popout:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 2.5h4v4M13.5 2.5L7.5 8.5M12 9.5v3a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3"/></svg>',
    close:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6"/></svg>',
    focus:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 3.5h6v6M12.5 3.5l-8.5 8.5"/></svg>',
    toDisplay:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2.8" width="12" height="8.4" rx="1.6"/><path d="M5.5 13.2h5M6.2 7h3.6M8.2 5.2L10 7 8.2 8.8"/></svg>',
    toMain:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2.8" width="12" height="8.4" rx="1.6"/><path d="M5.5 13.2h5M9.8 7H6.2M7.8 5.2L6 7l1.8 1.8"/></svg>',
    zoomIn:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9"/></svg>',
    zoomOut:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M3.5 8h9"/></svg>',
  });

  function readAndScrubToken(boot = null) {
    const bootObj = boot || globalScope.__AGY_CU_BOOT__ || {};
    let queryToken = '';
    try {
      const url = new URL(globalScope.location.href);
      queryToken = url.searchParams.get('token') || url.searchParams.get('viewerToken') || '';
      if (url.searchParams.has('token') || url.searchParams.has('viewerToken')) {
        url.searchParams.delete('token');
        url.searchParams.delete('viewerToken');
        try {
          globalScope.history?.replaceState?.(null, '', url.pathname + url.search + url.hash);
        } catch {
          // Ignore restricted history API inside sandboxed iframes or WKWebView.
        }
      }
    } catch {
      // Ignore non-browser test environments.
    }
    return queryToken || bootObj.token || '';
  }

  function createApiFetch(token) {
    return function apiFetch(url, options = {}) {
      const headers = new Headers(options.headers || {});
      if (token) headers.set('X-Sidecar-Token', token);
      if (options.body && typeof options.body === 'string' && !headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }
      return fetch(url, { ...options, headers });
    };
  }

  /**
   * Adaptive deadline-paced frame scheduler shared by Aux Pane, Viewer, and PiP fallback streams.
   * Updates `state.effectiveFps` and returns the next timeout delay in milliseconds.
   */
  function computeAdaptiveDelay(state, elapsedMs, wasStatic) {
    if (state.fpsMode !== 'auto') {
      const idleFps = wasStatic && state.consecutive304 >= 3 ? Math.min(state.fps, 3) : state.fps;
      state.effectiveFps = idleFps;
      return Math.max(0, Math.round(1000 / idleFps) - elapsedMs);
    }
    if (wasStatic && state.consecutive304 >= 3) {
      state.effectiveFps = state.consecutive304 >= 8 ? 2 : 3;
      return Math.max(0, Math.round(1000 / state.effectiveFps) - elapsedMs);
    }
    const avg = state.ewmaLatencyMs || elapsedMs || 95;
    if (avg <= 260) {
      state.effectiveFps = Math.max(4, Math.min(30, Math.round(1000 / Math.max(33, avg))));
      return Math.max(0, Math.round(1000 / 30) - elapsedMs);
    }
    state.effectiveFps = Math.max(2, Math.floor(850 / avg));
    return Math.max(35, Math.round(1000 / state.effectiveFps) - elapsedMs);
  }

  /**
   * Jitter-free 1-second windowed FPS & EWMA latency meter.
   */
  function createHudMeter() {
    let lastFlushAt = 0;
    let windowStart = 0;
    let renderedFrames = 0;
    let modeKey = '';

    return {
      recordFrame() {
        renderedFrames += 1;
      },
      reset() {
        lastFlushAt = 0;
        windowStart = 0;
        renderedFrames = 0;
        modeKey = '';
      },
      sample({ now = performance.now(), key = '', isIdle = false, effectiveFps = 30, force = false } = {}) {
        const modeChanged = key !== modeKey;
        if (!force && !modeChanged && lastFlushAt > 0 && now - lastFlushAt < 1000) {
          return null;
        }
        const windowMs = windowStart > 0 ? Math.max(250, now - windowStart) : 0;
        const measuredFps =
          !isIdle && windowMs > 0 && renderedFrames > 0
            ? Math.max(1, Math.min(60, Math.round((renderedFrames * 1000) / windowMs)))
            : effectiveFps;
        lastFlushAt = now;
        windowStart = now;
        renderedFrames = 0;
        modeKey = key;
        return { measuredFps, isIdle };
      },
    };
  }

  function formatRelativeTime(ts, lang = 'zh-CN') {
    const sec = Math.max(0, Math.floor((Date.now() - Number(ts || 0)) / 1000));
    const zh = String(lang || '').startsWith('zh');
    if (sec < 3) return zh ? '刚刚' : 'now';
    if (sec < 60) return zh ? `${sec}s 前` : `${sec}s`;
    const min = Math.floor(sec / 60);
    if (min < 60) return zh ? `${min}m 前` : `${min}m`;
    const hr = Math.floor(min / 60);
    return zh ? `${hr}h 前` : `${hr}h`;
  }

  function debounce(fn, waitMs = 80) {
    let timer = null;
    return function (...args) {
      clearTimeout(timer);
      timer = setTimeout(() => fn.apply(this, args), waitMs);
    };
  }

  async function copyPngBlobToBrowserClipboard(blob) {
    if (!blob || !navigator?.clipboard?.write || typeof ClipboardItem !== 'function') {
      return false;
    }
    try {
      let pngBlob = blob;
      if (blob.type && blob.type !== 'image/png') {
        if (typeof createImageBitmap !== 'function' || typeof document?.createElement !== 'function') {
          return false;
        }
        const bmp = await createImageBitmap(blob);
        try {
          const canvas = document.createElement('canvas');
          canvas.width = bmp.width;
          canvas.height = bmp.height;
          const ctx = canvas.getContext?.('2d');
          if (!ctx || typeof canvas.toBlob !== 'function') return false;
          ctx.drawImage(bmp, 0, 0);
          pngBlob = await new Promise((resolve) => canvas.toBlob((b) => resolve(b || null), 'image/png'));
          if (!pngBlob) return false;
        } finally {
          bmp.close?.();
        }
      }
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
      return true;
    } catch {
      return false;
    }
  }

  globalScope.AgyCuShared = {
    ICONS,
    readAndScrubToken,
    createApiFetch,
    computeAdaptiveDelay,
    createHudMeter,
    formatRelativeTime,
    debounce,
    copyPngBlobToBrowserClipboard,
  };
})(typeof window !== 'undefined' ? window : globalThis);

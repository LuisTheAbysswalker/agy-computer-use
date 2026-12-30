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
    record:
      '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="5.6" stroke="currentColor" stroke-width="1.4"/><circle cx="8" cy="8" r="3.1" fill="currentColor"/></svg>',
    stopRecord:
      '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="5.6" stroke="currentColor" stroke-width="1.4"/><rect x="5.4" y="5.4" width="5.2" height="5.2" rx="1.1" fill="currentColor"/></svg>',
    xray:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 5.2V3.8A1.3 1.3 0 0 1 3.8 2.5h1.4M10.8 2.5h1.4a1.3 1.3 0 0 1 1.3 1.3v1.4M13.5 10.8v1.4a1.3 1.3 0 0 1-1.3 1.3h-1.4M5.2 13.5H3.8a1.3 1.3 0 0 1-1.3-1.3v-1.4"/><rect x="5.2" y="5.2" width="5.6" height="5.6" rx="1"/></svg>',
    export:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.6v6.8M5.4 5.2L8 2.6l2.6 2.6M3 10.2v2.1a1.2 1.2 0 0 0 1.2 1.2h7.6a1.2 1.2 0 0 0 1.2-1.2v-2.1"/></svg>',
    finder:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.2 4.6a1.4 1.4 0 0 1 1.4-1.4h3l1.3 1.5h4.5a1.4 1.4 0 0 1 1.4 1.4v5.7a1.4 1.4 0 0 1-1.4 1.4H3.6a1.4 1.4 0 0 1-1.4-1.4V4.6z"/></svg>',
    sparkles:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.2l1.2 3.3 3.3 1.2-3.3 1.2L8 11.2 6.8 7.9 3.5 6.7l3.3-1.2L8 2.2zM12.3 10.4l.6 1.5 1.5.6-1.5.6-.6 1.5-.6-1.5-1.5-.6 1.5-.6.6-1.5z"/></svg>',
    refresh:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 1 1-1.35-3.6M13.5 2.5v2.9h-2.9"/></svg>',
    agentPause:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="5.8"/><path d="M6.4 5.8v4.4M9.6 5.8v4.4"/></svg>',
    agentResume:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="5.8"/><path d="M6.8 5.6l3.8 2.4-3.8 2.4V5.6z" fill="currentColor" stroke="none"/></svg>',
    takeover:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.2 2.6l8.2 4.1-3.6 1.2-1.3 3.6-3.3-8.9z"/><path d="M9.6 9.6l3.2 3.2"/></svg>',
    shield:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.1l4.8 1.9v3.6c0 3.1-2 5.4-4.8 6.3-2.8-.9-4.8-3.2-4.8-6.3V4L8 2.1z"/><path d="M8 5.4v2.9M8 10.6h.01"/></svg>',
    clearAnnotations:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.6" y="3.2" width="10.8" height="7.6" rx="1.5"/><path d="M5.6 13.2h4.8M6.2 5.4l3.6 3.2M9.8 5.4l-3.6 3.2"/></svg>',
    stepNext:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.2 3.6L9.4 8l-5.2 4.4M11.6 3.8v8.4"/></svg>',
    watchdog:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.4L14 13.2H2L8 2.4z"/><path d="M8 6.4v3.2M8 11.4h.01"/></svg>',
    handback:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.2 4.2L2.6 7.8l3.6 3.6"/><path d="M3 7.8h6.4a3.6 3.6 0 0 1 0 7.2H8"/></svg>',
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

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const VIRTUAL_CURSOR_SVG =
    '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
    '<path d="M4.2 3.2L19.4 10.6L12.6 12.8L10.1 19.6L4.2 3.2Z" ' +
    'fill="#ffffff" stroke="rgba(15, 23, 42, 0.92)" stroke-width="1.65" stroke-linejoin="round"/></svg>';

  function createSvgEl(doc, tag) {
    if (typeof doc?.createElementNS === 'function') {
      return doc.createElementNS(SVG_NS, tag);
    }
    return doc?.createElement?.(tag) || null;
  }

  /**
   * Computes aspect-fit (`contain` / `resizeAspect`) rectangle for a source media
   * inside a viewport container. Shared by both Virtual Cursor and X-Ray AX overlays.
   */
  function computeContainRect(viewportW, viewportH, sourceW, sourceH) {
    const vw = Number(viewportW);
    const vh = Number(viewportH);
    if (!Number.isFinite(vw) || !Number.isFinite(vh) || vw <= 0 || vh <= 0) {
      return { left: 0, top: 0, width: 0, height: 0, scale: 1 };
    }
    const sw = Number(sourceW);
    const sh = Number(sourceH);
    if (!Number.isFinite(sw) || !Number.isFinite(sh) || sw <= 0 || sh <= 0) {
      return { left: 0, top: 0, width: vw, height: vh, scale: 1 };
    }
    const srcAspect = sw / sh;
    const boxAspect = vw / vh;
    if (srcAspect > boxAspect) {
      const width = vw;
      const height = vw / srcAspect;
      return {
        left: 0,
        top: (vh - height) / 2,
        width,
        height,
        scale: width / sw,
      };
    }
    const height = vh;
    const width = vh * srcAspect;
    return {
      left: (vw - width) / 2,
      top: 0,
      width,
      height,
      scale: height / sh,
    };
  }

  /**
   * Reusable cross-platform virtual AI agent cursor overlay shared across
   * Aux Pane preview, Lightbox, and standalone HD `/viewer`.
   * Maps normalized window coordinates using contain/aspect-fit (`resizeAspect`)
   * plus optional `{ zoom, panX, panY }` transforms.
   */
  function createVirtualCursorOverlay({
    layerEl = null,
    viewportEl = null,
    getSourceSize = null,
    getTransform = null,
    fadeMs = 3_800,
    trailFadeMs = 900,
    clickPulseMs = 140,
    maxEventAgeMs = 4_500,
    nowFn = () => Date.now(),
    rafFn = null,
    cancelRafFn = null,
  } = {}) {
    let enabled = true;
    let visible = false;
    let destroyed = false;
    let lastSeq = 0;
    let sourceSize = null;
    let lastCursor = null;
    let fadeTimer = null;
    let clickTimer = null;
    let trailTimer = null;
    let pendingRafId = null;
    let rafGen = 0;
    let ownedNodes = [];

    let trailEl = layerEl?.querySelector?.('.vcursor-trail') || null;
    let trailLineEl = layerEl?.querySelector?.('.vcursor-trail-line') || null;
    let rippleEl = layerEl?.querySelector?.('.vcursor-ripple') || null;
    let pointerEl = layerEl?.querySelector?.('.vcursor-pointer') || null;

    if (layerEl && (!trailEl || !trailLineEl || !rippleEl || !pointerEl)) {
      const doc = layerEl.ownerDocument || (typeof document !== 'undefined' ? document : null);
      if (doc && typeof doc.createElement === 'function') {
        if (!trailEl) {
          trailEl = createSvgEl(doc, 'svg');
          if (trailEl) {
            trailEl.setAttribute?.('class', 'vcursor-trail');
            if (trailEl.classList?.add) trailEl.classList.add('vcursor-trail');
            trailLineEl = createSvgEl(doc, 'line');
            if (trailLineEl) {
              trailLineEl.setAttribute?.('class', 'vcursor-trail-line');
              if (trailLineEl.classList?.add) trailLineEl.classList.add('vcursor-trail-line');
              trailLineEl.setAttribute?.('x1', '0');
              trailLineEl.setAttribute?.('y1', '0');
              trailLineEl.setAttribute?.('x2', '0');
              trailLineEl.setAttribute?.('y2', '0');
              trailEl.appendChild?.(trailLineEl);
            }
            layerEl.appendChild?.(trailEl);
            ownedNodes.push(trailEl);
          }
        }
        if (!rippleEl) {
          rippleEl = doc.createElement('div');
          rippleEl.className = 'vcursor-ripple';
          layerEl.appendChild?.(rippleEl);
          ownedNodes.push(rippleEl);
        }
        if (!pointerEl) {
          pointerEl = doc.createElement('div');
          pointerEl.className = 'vcursor-pointer';
          pointerEl.innerHTML = VIRTUAL_CURSOR_SVG;
          layerEl.appendChild?.(pointerEl);
          ownedNodes.push(pointerEl);
        }
      }
    }

    function scheduleRaf(cb) {
      cancelPendingRaf();
      const gen = ++rafGen;
      const run = () => {
        pendingRafId = null;
        if (destroyed || gen !== rafGen) return;
        cb();
      };
      if (typeof rafFn === 'function') {
        pendingRafId = rafFn(run);
      } else if (typeof requestAnimationFrame === 'function') {
        pendingRafId = requestAnimationFrame(run);
      } else {
        run();
      }
    }

    function cancelPendingRaf() {
      rafGen += 1;
      if (pendingRafId !== null && pendingRafId !== undefined) {
        if (typeof cancelRafFn === 'function') {
          cancelRafFn(pendingRafId);
        } else if (typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(pendingRafId);
        }
        pendingRafId = null;
      }
    }

    function resolveAspectRatio(tf) {
      const explicitAspect = Number(tf?.resizeAspect);
      if (Number.isFinite(explicitAspect) && explicitAspect > 0) {
        return explicitAspect;
      }
      const dynamicSize = typeof getSourceSize === 'function' ? getSourceSize() : null;
      const dw = Number(dynamicSize?.width || 0);
      const dh = Number(dynamicSize?.height || 0);
      if (Number.isFinite(dw) && Number.isFinite(dh) && dw > 0 && dh > 0) {
        return dw / dh;
      }
      const tfW = Number(tf?.sourceWidth || 0);
      const tfH = Number(tf?.sourceHeight || 0);
      if (Number.isFinite(tfW) && Number.isFinite(tfH) && tfW > 0 && tfH > 0) {
        return tfW / tfH;
      }
      if (sourceSize && sourceSize.width > 0 && sourceSize.height > 0) {
        return sourceSize.width / sourceSize.height;
      }
      return 0;
    }

    function mapPoint(nx, ny) {
      const rect = viewportEl?.getBoundingClientRect?.();
      if (!rect || !Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width < 4 || rect.height < 4) {
        return null;
      }
      const boxW = rect.width;
      const boxH = rect.height;
      const tf = typeof getTransform === 'function' ? getTransform() || {} : {};
      const srcAspect = resolveAspectRatio(tf);
      const contain =
        srcAspect > 0
          ? computeContainRect(boxW, boxH, srcAspect, 1)
          : computeContainRect(boxW, boxH, 0, 0);

      const rawX = contain.left + Math.max(0, Math.min(1, Number(nx))) * contain.width;
      const rawY = contain.top + Math.max(0, Math.min(1, Number(ny))) * contain.height;
      const zoomRaw = Number(tf.zoom);
      const zoom = Number.isFinite(zoomRaw) && zoomRaw > 0 ? zoomRaw : 1;
      const panX = Number.isFinite(Number(tf.panX)) ? Number(tf.panX) : 0;
      const panY = Number.isFinite(Number(tf.panY)) ? Number(tf.panY) : 0;

      return {
        x: Math.round((boxW / 2 + (rawX - boxW / 2) * zoom + panX) * 10) / 10,
        y: Math.round((boxH / 2 + (rawY - boxH / 2) * zoom + panY) * 10) / 10,
      };
    }

    function clearVisualClasses() {
      pointerEl?.classList?.remove('visible', 'clicking', 'instant');
      rippleEl?.classList?.remove('active', 'double', 'right', 'soft');
      trailEl?.classList?.remove('visible');
    }

    function hide({ resetSeq = false } = {}) {
      clearTimeout(fadeTimer);
      clearTimeout(clickTimer);
      clearTimeout(trailTimer);
      fadeTimer = null;
      clickTimer = null;
      trailTimer = null;
      cancelPendingRaf();
      clearVisualClasses();
      visible = false;
      lastCursor = null;
      if (resetSeq) {
        lastSeq = 0;
      }
    }

    function setEnabled(nextEnabled) {
      enabled = Boolean(nextEnabled);
      if (!enabled) {
        hide();
      }
    }

    function setSourceSize(width, height) {
      const w = Number(width || 0);
      const h = Number(height || 0);
      if (Number.isFinite(w) && Number.isFinite(h) && w > 16 && h > 16) {
        sourceSize = { width: w, height: h };
        if (visible) reposition({ instant: true });
      }
    }

    function reposition({ instant = true } = {}) {
      if (destroyed || !enabled || !visible || !lastCursor || !pointerEl) return false;
      const pt = mapPoint(lastCursor.nx, lastCursor.ny);
      if (!pt) return false;
      if (instant) pointerEl.classList?.add('instant');
      else pointerEl.classList?.remove('instant');
      if (pointerEl.style) {
        pointerEl.style.transform = `translate3d(${pt.x}px, ${pt.y}px, 0)`;
      }
      if (
        trailEl?.classList?.contains?.('visible') &&
        trailLineEl &&
        lastCursor.fromNx !== null &&
        lastCursor.fromNy !== null
      ) {
        const fromPt = mapPoint(lastCursor.fromNx, lastCursor.fromNy);
        if (fromPt) {
          trailLineEl.setAttribute?.('x1', String(fromPt.x));
          trailLineEl.setAttribute?.('y1', String(fromPt.y));
          trailLineEl.setAttribute?.('x2', String(pt.x));
          trailLineEl.setAttribute?.('y2', String(pt.y));
        }
      }
      return true;
    }

    function apply(payload, { forceReplay = false } = {}) {
      if (destroyed) return false;
      if (!enabled) {
        hide();
        return false;
      }
      if (!payload || typeof payload !== 'object' || !pointerEl) return false;

      const seq = Number(payload.seq || 0);
      if (!forceReplay && seq > 0 && seq <= lastSeq) return false;
      const ts = Number(payload.ts || 0);
      const nowMs = nowFn();
      if (ts > 0 && nowMs - ts > maxEventAgeMs) return false;

      const nx = Number(payload.nx);
      const ny = Number(payload.ny);
      if (!Number.isFinite(nx) || !Number.isFinite(ny)) return false;

      const sw = Number(payload.sourceWidth || 0);
      const sh = Number(payload.sourceHeight || 0);
      if (sw > 16 && sh > 16) {
        sourceSize = { width: sw, height: sh };
      }

      const targetPt = mapPoint(nx, ny);
      if (!targetPt) return false;

      if (seq > 0) lastSeq = seq;

      const action = String(payload.action || 'click');
      const button = String(payload.button || 'left');
      const fromNx = payload.fromNx !== null && payload.fromNx !== undefined ? Number(payload.fromNx) : null;
      const fromNy = payload.fromNy !== null && payload.fromNy !== undefined ? Number(payload.fromNy) : null;
      const hasDragFrom =
        action === 'drag' &&
        fromNx !== null &&
        fromNy !== null &&
        Number.isFinite(fromNx) &&
        Number.isFinite(fromNy);

      const prevCursor = lastCursor;
      const isNearDupRipple =
        Boolean(prevCursor) &&
        prevCursor.action === action &&
        nowMs - (prevCursor.at || 0) < 220 &&
        Math.hypot(nx - prevCursor.nx, ny - prevCursor.ny) < 0.015;

      lastCursor = {
        nx,
        ny,
        fromNx: hasDragFrom ? fromNx : null,
        fromNy: hasDragFrom ? fromNy : null,
        action,
        button,
        at: nowMs,
      };

      const wasVisible = visible && Boolean(pointerEl.classList?.contains?.('visible'));
      visible = true;

      if (hasDragFrom) {
        const fromPt = mapPoint(fromNx, fromNy);
        if (fromPt && pointerEl.style) {
          pointerEl.classList?.add('instant', 'visible');
          pointerEl.style.transform = `translate3d(${fromPt.x}px, ${fromPt.y}px, 0)`;
          if (trailLineEl && trailEl) {
            trailLineEl.setAttribute?.('x1', String(fromPt.x));
            trailLineEl.setAttribute?.('y1', String(fromPt.y));
            trailLineEl.setAttribute?.('x2', String(targetPt.x));
            trailLineEl.setAttribute?.('y2', String(targetPt.y));
            trailEl.classList?.add('visible');
            clearTimeout(trailTimer);
            trailTimer = setTimeout(() => {
              trailTimer = null;
              trailEl?.classList?.remove('visible');
            }, trailFadeMs);
          }
          scheduleRaf(() => {
            if (!visible || !enabled || !pointerEl) return;
            pointerEl.classList?.remove('instant');
            const latestTarget = mapPoint(nx, ny) || targetPt;
            if (pointerEl.style) {
              pointerEl.style.transform = `translate3d(${latestTarget.x}px, ${latestTarget.y}px, 0)`;
            }
          });
        }
      } else {
        trailEl?.classList?.remove('visible');
        if (!wasVisible) {
          pointerEl.classList?.add('instant');
        } else {
          pointerEl.classList?.remove('instant');
        }
        if (pointerEl.style) {
          pointerEl.style.transform = `translate3d(${targetPt.x}px, ${targetPt.y}px, 0)`;
        }
        pointerEl.classList?.add('visible');
        if (!wasVisible) {
          scheduleRaf(() => {
            pointerEl?.classList?.remove('instant');
          });
        }
      }

      if (!isNearDupRipple) {
        pointerEl.classList?.add('clicking');
        clearTimeout(clickTimer);
        clickTimer = setTimeout(() => {
          clickTimer = null;
          pointerEl?.classList?.remove('clicking');
        }, clickPulseMs);

        if (rippleEl) {
          rippleEl.classList?.remove('active', 'double', 'right', 'soft');
          rippleEl.style?.setProperty?.('--rx', `${targetPt.x}px`);
          rippleEl.style?.setProperty?.('--ry', `${targetPt.y}px`);
          if (action === 'double_click') rippleEl.classList?.add('double');
          if (action === 'right_click' || button === 'right') rippleEl.classList?.add('right');
          if (action === 'scroll' || action === 'type_text' || action === 'set_value') {
            rippleEl.classList?.add('soft');
          }
          void rippleEl.offsetWidth;
          rippleEl.classList?.add('active');
        }
      }

      clearTimeout(fadeTimer);
      fadeTimer = setTimeout(() => {
        fadeTimer = null;
        visible = false;
        lastCursor = null;
        pointerEl?.classList?.remove('visible', 'clicking');
        trailEl?.classList?.remove('visible');
      }, fadeMs);

      return true;
    }

    function destroy() {
      destroyed = true;
      hide({ resetSeq: true });
      for (const node of ownedNodes) {
        node?.remove?.();
      }
      ownedNodes = [];
    }

    return {
      mapPoint,
      apply,
      reposition,
      hide,
      setEnabled,
      setSourceSize,
      destroy,
      get isVisible() {
        return visible;
      },
      get enabled() {
        return enabled;
      },
    };
  }

  /**
   * Inverse-maps a pointer client coordinate inside a zoomed/panned viewport back into
   * normalized `[0..1]` media coordinates `(nx, ny)` plus viewport-local ripple coordinates `(vx, vy)`.
   * Exact inverse of `createVirtualCursorOverlay.mapPoint`, reusing `computeContainRect`.
   * Backend `/api/takeover/input` maps `(nx, ny)` into the driver's screenshot pixel space.
   */
  function mapClientPointToTarget({
    clientX,
    clientY,
    viewportRect,
    sourceSize = null,
    transform = null,
    targetBounds = null,
  } = {}) {
    if (
      !viewportRect ||
      !Number.isFinite(Number(viewportRect.width)) ||
      !Number.isFinite(Number(viewportRect.height)) ||
      Number(viewportRect.width) < 4 ||
      Number(viewportRect.height) < 4
    ) {
      return null;
    }
    const boxW = Number(viewportRect.width);
    const boxH = Number(viewportRect.height);
    const sw = Number(sourceSize?.width || targetBounds?.width || 0);
    const sh = Number(sourceSize?.height || targetBounds?.height || 0);
    const contain = computeContainRect(boxW, boxH, sw, sh);
    if (contain.width < 2 || contain.height < 2) return null;

    const zoomRaw = Number(transform?.zoom);
    const zoom = Number.isFinite(zoomRaw) && zoomRaw > 0 ? zoomRaw : 1;
    const panX = Number.isFinite(Number(transform?.panX)) ? Number(transform.panX) : 0;
    const panY = Number.isFinite(Number(transform?.panY)) ? Number(transform.panY) : 0;

    const vx = Number(clientX) - Number(viewportRect.left || 0);
    const vy = Number(clientY) - Number(viewportRect.top || 0);
    if (!Number.isFinite(vx) || !Number.isFinite(vy)) return null;

    const rawX = boxW / 2 + (vx - boxW / 2 - panX) / zoom;
    const rawY = boxH / 2 + (vy - boxH / 2 - panY) / zoom;

    const nx = (rawX - contain.left) / contain.width;
    const ny = (rawY - contain.top) / contain.height;
    if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return null;

    return {
      nx: Math.round(nx * 10000) / 10000,
      ny: Math.round(ny * 10000) / 10000,
      vx: Math.round(vx * 10) / 10,
      vy: Math.round(vy * 10) / 10,
    };
  }

  const TAKEOVER_SPECIAL_KEYS = Object.freeze({
    Enter: 'Return',
    Return: 'Return',
    Backspace: 'Backspace',
    Delete: 'Delete',
    Tab: 'Tab',
    ArrowUp: 'Up',
    Up: 'Up',
    ArrowDown: 'Down',
    Down: 'Down',
    ArrowLeft: 'Left',
    Left: 'Left',
    ArrowRight: 'Right',
    Right: 'Right',
    Home: 'Home',
    End: 'End',
    PageUp: 'PageUp',
    PageDown: 'PageDown',
    ' ': 'Space',
    Space: 'Space',
  });

  const TAKEOVER_HOTKEY_KEY_NAMES = Object.freeze({
    Return: 'return',
    Backspace: 'backspace',
    Delete: 'delete',
    Tab: 'tab',
    Up: 'up',
    Down: 'down',
    Left: 'left',
    Right: 'right',
    Home: 'home',
    End: 'end',
    PageUp: 'pageup',
    PageDown: 'pagedown',
    Space: 'space',
  });

  const TAKEOVER_MODIFIER_ONLY = new Set([
    'Shift',
    'Control',
    'Alt',
    'Meta',
    'CapsLock',
    'Fn',
    'Escape',
    'Dead',
    'Process',
  ]);

  function extractPointerModifiers(ev) {
    const mods = [];
    if (ev?.metaKey || ev?.meta) mods.push('cmd');
    if (ev?.ctrlKey || ev?.ctrl) mods.push('ctrl');
    if (ev?.altKey || ev?.alt) mods.push('option');
    if (ev?.shiftKey || ev?.shift) mods.push('shift');
    return mods;
  }

  function resolveKeyFromCode(code) {
    if (typeof code !== 'string' || !code) return '';
    const keyMatch = /^Key([A-Z])$/.exec(code);
    if (keyMatch) return keyMatch[1].toLowerCase();
    const digitMatch = /^Digit([0-9])$/.exec(code);
    if (digitMatch) return digitMatch[1];
    return '';
  }

  /**
   * Translates a browser KeyboardEvent (or Swift performKeyEquivalent payload) into a
   * `/api/takeover/input` payload:
   * - `hotkey` (`{ action: 'hotkey', keys: [...] }`) for Cmd/Ctrl/Option modifier chords
   * - `type_text` for printable characters without command/ctrl/option modifiers
   * - `press_key` for single functional keys (with optional Shift)
   * Returns `null` for Escape (which exits Takeover) and modifier-only keys.
   */
  function mapKeyboardEventToTakeover(ev) {
    if (!ev || typeof ev.key !== 'string' || !ev.key) return null;
    const rawKey = ev.key;
    if (TAKEOVER_MODIFIER_ONLY.has(rawKey)) return null;

    const hasCmd = Boolean(ev.metaKey || ev.meta);
    const hasCtrl = Boolean(ev.ctrlKey || ev.ctrl);
    const hasAlt = Boolean(ev.altKey || ev.alt);
    const hasShift = Boolean(ev.shiftKey || ev.shift);
    const hasChordModifier = hasCmd || hasCtrl || hasAlt;

    const special = TAKEOVER_SPECIAL_KEYS[rawKey] || null;
    if (!special && rawKey.length === 1 && !hasChordModifier) {
      return { action: 'type_text', text: rawKey };
    }

    const modifiers = [];
    if (hasCmd) modifiers.push('cmd');
    if (hasCtrl) modifiers.push('ctrl');
    if (hasAlt) modifiers.push('option');
    if (hasShift) modifiers.push('shift');

    if (hasChordModifier) {
      let keyToken = '';
      if (special) {
        keyToken = TAKEOVER_HOTKEY_KEY_NAMES[special] || special.toLowerCase();
      } else if (/^F([1-9]|1[0-2])$/i.test(rawKey)) {
        keyToken = rawKey.toLowerCase();
      } else if (rawKey.length === 1) {
        const ascii = rawKey.charCodeAt(0) >= 32 && rawKey.charCodeAt(0) <= 126;
        keyToken = ascii ? rawKey.toLowerCase() : resolveKeyFromCode(ev.code) || rawKey.toLowerCase();
      } else {
        keyToken = resolveKeyFromCode(ev.code);
      }
      if (!keyToken) return null;
      return { action: 'hotkey', keys: [...modifiers, keyToken] };
    }

    if (special) {
      if (rawKey === ' ' && modifiers.length === 0) {
        return { action: 'type_text', text: ' ' };
      }
      return modifiers.length > 0
        ? { action: 'press_key', key: special, modifiers }
        : { action: 'press_key', key: special };
    }

    if (/^F([1-9]|1[0-2])$/.test(rawKey)) {
      return modifiers.length > 0
        ? { action: 'press_key', key: rawKey, modifiers }
        : { action: 'press_key', key: rawKey };
    }
    return null;
  }

  /**
   * Shared pointer click-vs-drag tracker for Expanded PiP and Lightbox Takeover.
   * Renders a subtle dashed drag preview polyline on `layerEl` once movement reaches
   * `thresholdPx`, sampling multi-point freehand waypoints (>= 10px apart, capped at 64),
   * invoking `onClick` (< threshold) or `onDrag` (>= threshold), and cleans up cleanly
   * on pointercancel / cancel / destroy.
   */
  function createTakeoverDragTracker({
    layerEl = null,
    mapPoint = null,
    onClick = null,
    onDrag = null,
    thresholdPx = 6,
    sampleDistancePx = 10,
    maxWaypoints = 64,
    isEnabled = null,
    stopPropagation = false,
  } = {}) {
    const threshold = Math.max(2, Number(thresholdPx) || 6);
    const sampleDistPx = Math.max(2, Number(sampleDistancePx) || 10);
    const waypointCap = Math.max(2, Math.min(200, Math.round(Number(maxWaypoints) || 64)));
    let active = null;
    let lastHandledAt = 0;
    let lastHandledKind = '';
    let destroyed = false;
    let previewSvg = null;
    let previewLine = null;
    let previewStartDot = null;
    let previewEndDot = null;

    function ensurePreviewNodes() {
      if (!layerEl) return false;
      if (previewSvg && previewLine) return true;
      const doc = layerEl.ownerDocument || (typeof document !== 'undefined' ? document : null);
      if (!doc) return false;
      previewSvg = createSvgEl(doc, 'svg');
      if (!previewSvg) return false;
      previewSvg.setAttribute?.('class', 'takeover-drag-preview');
      previewSvg.classList?.add('takeover-drag-preview');
      previewLine = createSvgEl(doc, 'polyline');
      if (previewLine) {
        previewLine.setAttribute?.('class', 'takeover-drag-line');
        previewLine.classList?.add('takeover-drag-line');
        previewLine.setAttribute?.('fill', 'none');
        previewLine.setAttribute?.('stroke-linejoin', 'round');
        previewSvg.appendChild?.(previewLine);
      }
      previewStartDot = createSvgEl(doc, 'circle');
      if (previewStartDot) {
        previewStartDot.setAttribute?.('class', 'takeover-drag-dot');
        previewStartDot.classList?.add('takeover-drag-dot');
        previewStartDot.setAttribute?.('r', '3.5');
        previewSvg.appendChild?.(previewStartDot);
      }
      previewEndDot = createSvgEl(doc, 'circle');
      if (previewEndDot) {
        previewEndDot.setAttribute?.('class', 'takeover-drag-dot takeover-drag-dot-end');
        previewEndDot.classList?.add('takeover-drag-dot', 'takeover-drag-dot-end');
        previewEndDot.setAttribute?.('r', '4');
        previewSvg.appendChild?.(previewEndDot);
      }
      layerEl.appendChild?.(previewSvg);
      return true;
    }

    function hidePreview() {
      if (previewSvg) {
        previewSvg.classList?.remove('visible');
      }
    }

    function updatePreview(waypoints, endPt) {
      if (!endPt || !ensurePreviewNodes()) return;
      const pts = Array.isArray(waypoints) && waypoints.length > 0 ? waypoints : [endPt];
      const startPt = pts[0];
      const coords = pts.map((pt) => `${pt.vx},${pt.vy}`);
      const last = pts[pts.length - 1];
      if (pts.length < 2 || last.vx !== endPt.vx || last.vy !== endPt.vy) {
        coords.push(`${endPt.vx},${endPt.vy}`);
      }
      previewLine?.setAttribute?.('points', coords.join(' '));
      previewStartDot?.setAttribute?.('cx', String(startPt.vx));
      previewStartDot?.setAttribute?.('cy', String(startPt.vy));
      previewEndDot?.setAttribute?.('cx', String(endPt.vx));
      previewEndDot?.setAttribute?.('cy', String(endPt.vy));
      previewSvg?.classList?.add('visible');
    }

    function buildFinalDragPath(waypoints, startPt, endPt) {
      const pts = Array.isArray(waypoints)
        ? waypoints.map((p) => ({ nx: p.nx, ny: p.ny }))
        : [];
      if (pts.length === 0) {
        pts.push({ nx: startPt.nx, ny: startPt.ny });
      }
      const last = pts[pts.length - 1];
      if (pts.length < 2 || last.nx !== endPt.nx || last.ny !== endPt.ny) {
        pts.push({ nx: endPt.nx, ny: endPt.ny });
      }
      if (pts.length <= waypointCap) {
        return pts;
      }
      const resampled = [];
      const lastIdx = pts.length - 1;
      for (let i = 0; i < waypointCap; i += 1) {
        const idx = Math.round((i * lastIdx) / (waypointCap - 1));
        resampled.push(pts[idx]);
      }
      resampled[0] = pts[0];
      resampled[waypointCap - 1] = pts[lastIdx];
      return resampled;
    }

    function releaseCapture(pointerId) {
      if (pointerId === undefined || pointerId === null) return;
      try {
        layerEl?.releasePointerCapture?.(pointerId);
      } catch {
        // Ignore unsupported or already-released pointer capture.
      }
    }

    function cancel() {
      if (active) {
        releaseCapture(active.pointerId);
        active = null;
      }
      hidePreview();
    }

    function handlePointerDown(ev) {
      if (destroyed) return;
      if (typeof isEnabled === 'function' && !isEnabled(ev)) return;
      if (ev.button !== undefined && ev.button !== 0) return;
      if (stopPropagation) {
        ev.stopPropagation?.();
      }
      if (typeof mapPoint !== 'function') return;
      const startPt = mapPoint(ev.clientX, ev.clientY);
      if (!startPt) return;
      const downX = Number(ev.clientX);
      const downY = Number(ev.clientY);
      active = {
        pointerId: ev.pointerId,
        downClientX: downX,
        downClientY: downY,
        lastSampleClientX: downX,
        lastSampleClientY: downY,
        startPt,
        lastPt: startPt,
        waypoints: [{ nx: startPt.nx, ny: startPt.ny, vx: startPt.vx, vy: startPt.vy }],
        startedAt: Date.now(),
        dragging: false,
      };
      if (ev.pointerId !== undefined && ev.pointerId !== null) {
        try {
          layerEl?.setPointerCapture?.(ev.pointerId);
        } catch {
          // Ignore unsupported pointer capture.
        }
      }
    }

    function handlePointerMove(ev) {
      if (destroyed || !active) return;
      if (active.pointerId !== undefined && ev.pointerId !== undefined && ev.pointerId !== active.pointerId) {
        return;
      }
      if (stopPropagation) {
        ev.stopPropagation?.();
      }
      const cx = Number(ev.clientX);
      const cy = Number(ev.clientY);
      const dist = Math.hypot(cx - active.downClientX, cy - active.downClientY);
      const curPt = typeof mapPoint === 'function' ? mapPoint(cx, cy) : null;
      if (curPt) active.lastPt = curPt;
      if (active.dragging || dist >= threshold) {
        active.dragging = true;
        const sampleDist = Math.hypot(cx - active.lastSampleClientX, cy - active.lastSampleClientY);
        if (curPt && sampleDist >= sampleDistPx) {
          active.waypoints.push({ nx: curPt.nx, ny: curPt.ny, vx: curPt.vx, vy: curPt.vy });
          active.lastSampleClientX = cx;
          active.lastSampleClientY = cy;
          // Bound in-flight memory on very long freehand drags while retaining start, shape, and tip.
          if (active.waypoints.length >= waypointCap * 4) {
            const compacted = [active.waypoints[0]];
            for (let i = 2; i < active.waypoints.length - 1; i += 2) {
              compacted.push(active.waypoints[i]);
            }
            compacted.push(active.waypoints[active.waypoints.length - 1]);
            active.waypoints = compacted;
          }
        }
        updatePreview(active.waypoints, curPt || active.lastPt);
      }
    }

    function handlePointerUp(ev) {
      if (destroyed || !active) return;
      if (active.pointerId !== undefined && ev.pointerId !== undefined && ev.pointerId !== active.pointerId) {
        return;
      }
      if (stopPropagation) {
        ev.stopPropagation?.();
      }
      const cur = active;
      active = null;
      releaseCapture(cur.pointerId);
      hidePreview();

      const cx = Number(ev.clientX);
      const cy = Number(ev.clientY);
      const dist =
        Number.isFinite(cx) && Number.isFinite(cy)
          ? Math.hypot(cx - cur.downClientX, cy - cur.downClientY)
          : 0;
      const modifiers = extractPointerModifiers(ev);
      const isDrag = cur.dragging || dist >= threshold;
      lastHandledAt = Date.now();
      lastHandledKind = isDrag ? 'drag' : 'click';

      if (isDrag) {
        const endPt = (typeof mapPoint === 'function' ? mapPoint(cx, cy) : null) || cur.lastPt;
        if (!endPt) return;
        const durationMs = Math.max(80, Math.min(2000, Date.now() - cur.startedAt));
        const path = buildFinalDragPath(cur.waypoints, cur.startPt, endPt);
        onDrag?.({
          from: { nx: cur.startPt.nx, ny: cur.startPt.ny },
          to: { nx: endPt.nx, ny: endPt.ny },
          fromNx: cur.startPt.nx,
          fromNy: cur.startPt.ny,
          toNx: endPt.nx,
          toNy: endPt.ny,
          path,
          durationMs,
          modifiers,
          fromPt: cur.startPt,
          toPt: endPt,
          event: ev,
        });
        return;
      }

      onClick?.({
        nx: cur.startPt.nx,
        ny: cur.startPt.ny,
        vx: cur.startPt.vx,
        vy: cur.startPt.vy,
        modifiers,
        event: ev,
      });
    }

    function handlePointerCancel(ev) {
      if (!active) return;
      if (active.pointerId !== undefined && ev?.pointerId !== undefined && ev.pointerId !== active.pointerId) {
        return;
      }
      cancel();
    }

    layerEl?.addEventListener?.('pointerdown', handlePointerDown);
    layerEl?.addEventListener?.('pointermove', handlePointerMove);
    layerEl?.addEventListener?.('pointerup', handlePointerUp);
    layerEl?.addEventListener?.('pointercancel', handlePointerCancel);

    return {
      cancel,
      isActive() {
        return Boolean(active);
      },
      isDragging() {
        return Boolean(active && active.dragging);
      },
      wasRecentlyHandled(windowMs = 280) {
        return lastHandledAt > 0 && Date.now() - lastHandledAt <= windowMs;
      },
      get lastHandledKind() {
        return lastHandledKind;
      },
      destroy() {
        destroyed = true;
        cancel();
        layerEl?.removeEventListener?.('pointerdown', handlePointerDown);
        layerEl?.removeEventListener?.('pointermove', handlePointerMove);
        layerEl?.removeEventListener?.('pointerup', handlePointerUp);
        layerEl?.removeEventListener?.('pointercancel', handlePointerCancel);
        previewSvg?.remove?.();
        previewSvg = null;
        previewLine = null;
        previewStartDot = null;
        previewEndDot = null;
      },
    };
  }

  /**
   * Parses comma/newline/semicolon separated protected app names with trimming,
   * case-insensitive deduplication, max 32 entries, max 64 chars per entry.
   */
  function parseProtectedAppsInput(rawText) {
    const parts = Array.isArray(rawText)
      ? rawText.map((x) => String(x || ''))
      : String(rawText || '').split(/[\n,;，；]+/);
    const seen = new Set();
    const out = [];
    for (const part of parts) {
      const clean = part.trim().replace(/\s+/g, ' ').slice(0, 64);
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
      if (out.length >= 32) break;
    }
    return out;
  }

  /**
   * Format milliseconds as `MM:SS` for recording badges and timelines.
   */
  function formatDurationMMSS(ms) {
    const totalSec = Math.max(0, Math.floor(Number(ms || 0) / 1000));
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  }

  async function copyTextToClipboard(text) {
    if (!text || typeof navigator?.clipboard?.writeText !== 'function') return false;
    try {
      await navigator.clipboard.writeText(String(text));
      return true;
    } catch {
      return false;
    }
  }

  const pendingBlobRevokes = new Map();

  function clearPendingBlobDownloads() {
    for (const [timerId, url] of pendingBlobRevokes) {
      clearTimeout(timerId);
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore teardown revoke errors.
      }
    }
    pendingBlobRevokes.clear();
  }

  if (typeof globalScope.addEventListener === 'function') {
    globalScope.addEventListener('beforeunload', clearPendingBlobDownloads);
  }

  function triggerBlobDownload(blob, filename) {
    if (!blob || typeof document === 'undefined' || typeof URL?.createObjectURL !== 'function') return false;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    const timerId = setTimeout(() => {
      pendingBlobRevokes.delete(timerId);
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore revoke errors.
      }
    }, 1000);
    pendingBlobRevokes.set(timerId, url);
    return true;
  }

  /**
   * Shared toast notification controller (supports error styling & optional single action button).
   */
  function createToastController({
    getEl = null,
    el = null,
    defaultMs = 2400,
    errorMs = 3200,
    actionMs = 6500,
    errorClass = 'error',
    actionClass = 'has-action',
    msgClass = 'toast-msg',
    btnClass = 'toast-action-btn',
    onShow = null,
    onHide = null,
  } = {}) {
    let timer = null;
    const resolveEl = () => (typeof getEl === 'function' ? getEl() : el);

    function hide() {
      clearTimeout(timer);
      timer = null;
      const node = resolveEl();
      if (!node) return;
      node.classList.add('hidden');
      node.classList.remove(errorClass, actionClass);
      if (typeof onHide === 'function') onHide(node);
    }

    function show(msg, { isError = false, error = false, actionLabel = '', onAction = null, durationMs = null } = {}) {
      const node = resolveEl();
      if (!node) return;
      const errFlag = Boolean(isError || error);
      node.classList.toggle(errorClass, errFlag);
      if (actionLabel && typeof onAction === 'function') {
        node.classList.add(actionClass);
        node.innerHTML = '';
        const span = document.createElement('span');
        span.className = msgClass;
        span.textContent = msg;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = btnClass;
        btn.textContent = actionLabel;
        btn.addEventListener('click', async (ev) => {
          ev.stopPropagation();
          if (btn.disabled) return;
          btn.disabled = true;
          try {
            await onAction(btn);
          } finally {
            btn.disabled = false;
          }
        });
        node.appendChild(span);
        node.appendChild(btn);
      } else {
        node.classList.remove(actionClass);
        node.textContent = msg;
      }
      node.classList.remove('hidden');
      clearTimeout(timer);
      const timeoutMs =
        Number.isFinite(Number(durationMs)) && Number(durationMs) > 0
          ? Number(durationMs)
          : actionLabel && typeof onAction === 'function'
            ? actionMs
            : errFlag
              ? errorMs
              : defaultMs;
      timer = setTimeout(() => {
        timer = null;
        node.classList.add('hidden');
        node.classList.remove(errorClass, actionClass);
        if (typeof onHide === 'function') onHide(node);
      }, timeoutMs);
      if (typeof onShow === 'function') onShow(node, { isError: errFlag, hasAction: Boolean(actionLabel && onAction) });
    }

    return { show, hide };
  }

  /**
   * Copy a target window snapshot to clipboard (macOS native Sidecar PNG bridge -> `/api/frame` PNG -> canvas fallback).
   * Returns `'ok' | 'fail'`.
   */
  async function copyWindowSnapshot({
    apiFetch,
    platform = '',
    isViewer = false,
    paused = false,
    selected = null,
    dim = 1600,
    hasFrame = false,
    exportFallbackPngBlob = null,
  } = {}) {
    if (!isViewer && platform === 'darwin' && !paused && selected) {
      try {
        const res = await apiFetch('/api/snapshot/copy', {
          method: 'POST',
          body: JSON.stringify({
            pid: selected.pid,
            windowId: selected.windowId,
            dim,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data?.ok) return 'ok';
      } catch {
        // Fall back to browser ClipboardItem API below.
      }
    }

    let pngBlob = null;
    if (paused && hasFrame && typeof exportFallbackPngBlob === 'function') {
      pngBlob = await exportFallbackPngBlob();
    } else if (selected) {
      try {
        const res = await apiFetch(
          `/api/frame?pid=${selected.pid}&window_id=${selected.windowId}&dim=${dim}&format=png&nocache=1`,
        );
        if (res.ok) pngBlob = await res.blob();
      } catch {
        // Fall back to current viewport/canvas frame if available.
      }
    }
    if (!pngBlob && typeof exportFallbackPngBlob === 'function') {
      pngBlob = await exportFallbackPngBlob();
    }
    const ok = await copyPngBlobToBrowserClipboard(pngBlob);
    return ok ? 'ok' : 'fail';
  }

  /**
   * Reveal a saved recording file in macOS Finder / OS file manager via Sidecar.
   */
  async function revealRecordingFile(apiFetch, outputPath) {
    const cleanPath = String(outputPath || '').trim();
    if (!cleanPath) return { ok: false, error: 'empty_path' };
    const res = await apiFetch('/api/recording/reveal', {
      method: 'POST',
      body: JSON.stringify({ path: cleanPath }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || data.ok === false) {
      return { ok: false, error: data?.error || `HTTP ${res.status}` };
    }
    return { ok: true, data };
  }

  /**
   * Start or stop screen recording via Sidecar `/api/recording/start|stop`.
   */
  async function requestRecordingToggle(apiFetch, { starting = true, payload = {} } = {}) {
    const endpoint = starting ? '/api/recording/start' : '/api/recording/stop';
    const res = await apiFetch(endpoint, {
      method: 'POST',
      body: JSON.stringify(starting ? payload || {} : {}),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || data.ok === false) {
      return { ok: false, error: data?.error || `HTTP ${res.status}`, data };
    }
    return {
      ok: true,
      recording: data.recording || (starting ? { active: true, startedAt: Date.now() } : { active: false }),
      data,
    };
  }

  function normalizeTriState(val) {
    if (val === true || val === 'on' || val === 'true') return 'on';
    if (val === false || val === 'off' || val === 'false') return 'off';
    return 'default';
  }

  function normalizeOnOff(val, fallback = 'on') {
    if (val === true || val === 'on' || val === 'true') return 'on';
    if (val === false || val === 'off' || val === 'false') return 'off';
    return fallback;
  }

  function extractSessionDisplayIds(sessionObj) {
    const rawList = Array.isArray(sessionObj?.displayIds)
      ? sessionObj.displayIds
      : Array.isArray(sessionObj?.display_ids)
        ? sessionObj.display_ids
        : Array.isArray(sessionObj?.displays)
          ? sessionObj.displays.map((d) => (d && typeof d === 'object' ? (d.displayId ?? d.display_id ?? d.id) : d))
          : sessionObj?.displayId != null
            ? [sessionObj.displayId]
            : sessionObj?.display_id != null
              ? [sessionObj.display_id]
              : [];
    const seen = new Set();
    const out = [];
    for (const item of rawList) {
      const id = Number(item);
      if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
    return out;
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
    computeContainRect,
    mapClientPointToTarget,
    mapKeyboardEventToTakeover,
    createTakeoverDragTracker,
    parseProtectedAppsInput,
    createVirtualCursorOverlay,
    formatDurationMMSS,
    copyTextToClipboard,
    triggerBlobDownload,
    createToastController,
    copyWindowSnapshot,
    revealRecordingFile,
    requestRecordingToggle,
    normalizeTriState,
    normalizeOnOff,
    extractSessionDisplayIds,
  };
})(typeof window !== 'undefined' ? window : globalThis);

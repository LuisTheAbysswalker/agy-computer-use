// rAF-throttled HiDPI canvas renderer & interactive zoom/pan controller (`src/sidecar/ui/viewport.js`).
// Classic IIFE (no ES module import/export) for 100% compatibility with Antigravity's `plugin://` scheme.
(function (globalScope) {
  function createViewportController({
  previewCanvas,
  lbCanvas,
  lbViewport,
  lbZoomLabel,
  isViewer,
  isExpanded,
  onRender = null,
}) {
  let bitmap = null;
  let zoom = 1;
  let panX = 0;
  let panY = 0;
  let dragging = false;
  let dragStart = { x: 0, y: 0, panX: 0, panY: 0 };
  let rafId = 0;
  let resizeObserver = null;

  function clearCanvas(canvas) {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }

  function syncPanCursor() {
    if (!lbViewport) return;
    lbViewport.classList.toggle('can-pan', zoom > 1.02);
  }

  function drawBitmapToCanvas(canvas, img, { applyTransform = false } = {}) {
    if (!canvas || !img) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.round(rect.width * dpr);
    const targetH = Math.round(rect.height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, targetW, targetH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    const baseScale = Math.min(targetW / img.width, targetH / img.height);
    const scale = applyTransform ? baseScale * zoom : baseScale;
    const drawW = img.width * scale;
    const drawH = img.height * scale;
    const offsetX = (targetW - drawW) / 2 + (applyTransform ? panX * dpr : 0);
    const offsetY = (targetH - drawH) / 2 + (applyTransform ? panY * dpr : 0);

    ctx.drawImage(img, offsetX, offsetY, drawW, drawH);
    ctx.restore();
  }

  function renderNow() {
    rafId = 0;
    if (!bitmap) return;
    const expanded = isExpanded();
    if (previewCanvas && !isViewer && !expanded) {
      drawBitmapToCanvas(previewCanvas, bitmap, { applyTransform: false });
    }
    if (lbCanvas && expanded) {
      drawBitmapToCanvas(lbCanvas, bitmap, { applyTransform: true });
    }
  }

  function scheduleRender() {
    if (typeof onRender === 'function') {
      onRender({ zoom, panX, panY });
    }
    if (rafId) return;
    rafId = requestAnimationFrame(renderNow);
  }

  function updateZoomLabel() {
    syncPanCursor();
    if (!lbZoomLabel) return;
    lbZoomLabel.textContent = Math.abs(zoom - 1) < 0.02 ? 'Fit' : `${Math.round(zoom * 100)}%`;
  }

  function resetZoom() {
    zoom = 1;
    panX = 0;
    panY = 0;
    updateZoomLabel();
    scheduleRender();
  }

  function setZoom(nextZoom, pivotClientX = null, pivotClientY = null) {
    const clamped = Math.max(0.5, Math.min(5, nextZoom));
    if (pivotClientX !== null && pivotClientY !== null && lbViewport) {
      const rect = lbViewport.getBoundingClientRect();
      const cx = pivotClientX - rect.left - rect.width / 2;
      const cy = pivotClientY - rect.top - rect.height / 2;
      const ratio = clamped / zoom;
      panX = cx - (cx - panX) * ratio;
      panY = cy - (cy - panY) * ratio;
    }
    zoom = clamped;
    if (Math.abs(zoom - 1) < 0.02) {
      zoom = 1;
      panX = 0;
      panY = 0;
    }
    updateZoomLabel();
    scheduleRender();
  }

  function setBitmap(nextBitmap) {
    if (bitmap && typeof bitmap.close === 'function') {
      bitmap.close();
    }
    bitmap = nextBitmap;
    scheduleRender();
  }

  function clearBitmap() {
    if (bitmap && typeof bitmap.close === 'function') {
      bitmap.close();
    }
    bitmap = null;
    clearCanvas(previewCanvas);
    clearCanvas(lbCanvas);
  }

  function exportPngBlob() {
    if (!bitmap) return Promise.resolve(null);
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return Promise.resolve(null);
    ctx.drawImage(bitmap, 0, 0);
    return new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/png'));
  }

  function wireInteractions({ lbZoomIn, lbZoomOut, lbZoomReset } = {}) {
    lbZoomIn?.addEventListener('click', () => setZoom(zoom * 1.25));
    lbZoomOut?.addEventListener('click', () => setZoom(zoom / 1.25));
    lbZoomReset?.addEventListener('click', resetZoom);

    if (lbViewport) {
      lbViewport.addEventListener(
        'wheel',
        (ev) => {
          ev.preventDefault();
          const factor = ev.deltaY < 0 ? 1.15 : 1 / 1.15;
          setZoom(zoom * factor, ev.clientX, ev.clientY);
        },
        { passive: false },
      );

      lbViewport.addEventListener('dblclick', resetZoom);

      lbViewport.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0 || zoom <= 1) return;
        dragging = true;
        lbViewport.classList.add('dragging');
        lbViewport.setPointerCapture?.(ev.pointerId);
        dragStart = { x: ev.clientX, y: ev.clientY, panX, panY };
      });

      lbViewport.addEventListener('pointermove', (ev) => {
        if (!dragging) return;
        panX = dragStart.panX + (ev.clientX - dragStart.x);
        panY = dragStart.panY + (ev.clientY - dragStart.y);
        scheduleRender();
      });

      const endDrag = (ev) => {
        if (!dragging) return;
        dragging = false;
        lbViewport.classList.remove('dragging');
        if (ev?.pointerId !== undefined) {
          try {
            lbViewport.releasePointerCapture?.(ev.pointerId);
          } catch {
            // Pointer capture already released by browser.
          }
        }
      };
      lbViewport.addEventListener('pointerup', endDrag);
      lbViewport.addEventListener('pointercancel', endDrag);
    }

    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(() => scheduleRender());
      if (previewCanvas) resizeObserver.observe(previewCanvas);
      if (lbViewport) resizeObserver.observe(lbViewport);
    }
    window.addEventListener('resize', scheduleRender);
    syncPanCursor();
  }

  function destroy() {
    window.removeEventListener('resize', scheduleRender);
    resizeObserver?.disconnect();
    resizeObserver = null;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (bitmap && typeof bitmap.close === 'function') {
      bitmap.close();
      bitmap = null;
    }
  }

  return {
    get hasFrame() {
      return Boolean(bitmap);
    },
    getTransform() {
      return { zoom, panX, panY };
    },
    setBitmap,
    clearBitmap,
    scheduleRender,
    resetZoom,
    setZoom,
    exportPngBlob,
    wireInteractions,
    destroy,
  };
  }

  globalScope.AgyCuViewport = { createViewportController };
})(window);

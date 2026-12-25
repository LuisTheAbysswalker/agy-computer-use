// Guided-coaching annotations overlay (`src/sidecar/ui/app-annotations.js`).
// Classic IIFE (zero ES module syntax) for Antigravity `plugin://`, WKWebView, and Chromium.
(function (globalScope) {
  'use strict';

  function createAnnotationsController({
    state,
    el,
    isViewer = false,
    isUnloaded = () => false,
    apiFetch,
    viewport,
    shared,
    t,
    getIcon,
    showToast,
    getSelectedWindow,
    getVirtualCursorSourceSize,
  }) {
    let annotationsExpiryTimer = null;

    function normalizeAnnotationItemCoord(val, axisStart, axisSpan, coordSpace, isScreenExplicit) {
      const n = Number(val);
      if (!Number.isFinite(n) || !Number.isFinite(axisSpan) || axisSpan <= 0) return null;
      let rel = n;
      if (isScreenExplicit || coordSpace === 'screen') {
        rel = n - axisStart;
      } else if (
        coordSpace !== 'window' &&
        axisStart > 0 &&
        n >= axisStart &&
        n <= axisStart + axisSpan &&
        n > axisSpan
      ) {
        rel = n - axisStart;
      }
      return Math.max(0, Math.min(1, rel / axisSpan));
    }

    function mapAnnotationPoint(item, viewportEl, transform) {
      const rect = viewportEl?.getBoundingClientRect?.();
      if (!rect || rect.width < 4 || rect.height < 4) return null;
      const src = getVirtualCursorSourceSize();
      const contain = shared.computeContainRect(rect.width, rect.height, src?.width || 0, src?.height || 0);
      if (contain.width < 2 || contain.height < 2) return null;

      const zoom = Number(transform?.zoom) > 0 ? Number(transform.zoom) : 1;
      const panX = Number.isFinite(Number(transform?.panX)) ? Number(transform.panX) : 0;
      const panY = Number.isFinite(Number(transform?.panY)) ? Number(transform.panY) : 0;

      const win = getSelectedWindow();
      const bounds = win?.bounds || state.activeTargetBounds || src || null;
      const bx = Number(bounds?.x || 0);
      const by = Number(bounds?.y || 0);
      const bw = Number(bounds?.width || src?.width || 0);
      const bh = Number(bounds?.height || src?.height || 0);
      const coordSpace = typeof item.coordSpace === 'string' ? item.coordSpace.toLowerCase() : '';
      const isScreen = item.global === true || coordSpace === 'screen';

      const hasNormNum = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
      const nx =
        hasNormNum(item.rx) && Number(item.rx) >= 0 && Number(item.rx) <= 1
          ? Number(item.rx)
          : normalizeAnnotationItemCoord(item.x, bx, bw, coordSpace, isScreen);
      const ny =
        hasNormNum(item.ry) && Number(item.ry) >= 0 && Number(item.ry) <= 1
          ? Number(item.ry)
          : normalizeAnnotationItemCoord(item.y, by, bh, coordSpace, isScreen);
      if (nx === null || ny === null) return null;

      const toPx = (u, v) => {
        const rawX = contain.left + u * contain.width;
        const rawY = contain.top + v * contain.height;
        return {
          x: Math.round((rect.width / 2 + (rawX - rect.width / 2) * zoom + panX) * 10) / 10,
          y: Math.round((rect.height / 2 + (rawY - rect.height / 2) * zoom + panY) * 10) / 10,
        };
      };

      const p0 = toPx(nx, ny);
      let p1 = null;
      if (hasNormNum(item.rw) && hasNormNum(item.rh)) {
        p1 = toPx(Math.min(1, nx + Number(item.rw)), Math.min(1, ny + Number(item.rh)));
      } else if (hasNormNum(item.width) && hasNormNum(item.height) && bw > 0 && bh > 0) {
        p1 = toPx(Math.min(1, nx + Number(item.width) / bw), Math.min(1, ny + Number(item.height) / bh));
      }

      let toPt = null;
      if (hasNormNum(item.toRx) && hasNormNum(item.toRy)) {
        toPt = toPx(Number(item.toRx), Number(item.toRy));
      } else if (hasNormNum(item.toX) && hasNormNum(item.toY)) {
        const tnx = normalizeAnnotationItemCoord(item.toX, bx, bw, coordSpace, isScreen);
        const tny = normalizeAnnotationItemCoord(item.toY, by, bh, coordSpace, isScreen);
        if (tnx !== null && tny !== null) toPt = toPx(tnx, tny);
      }

      return {
        x: p0.x,
        y: p0.y,
        width: p1 ? Math.max(8, p1.x - p0.x) : 0,
        height: p1 ? Math.max(8, p1.y - p0.y) : 0,
        toX: toPt ? toPt.x : null,
        toY: toPt ? toPt.y : null,
      };
    }

    function renderAnnotationsIntoLayer(layerEl, viewportEl, transform) {
      if (!layerEl || !viewportEl) return;
      const items = Array.isArray(state.annotations.items) ? state.annotations.items : [];
      layerEl.innerHTML = '';
      if (items.length === 0) {
        layerEl.classList.add('hidden');
        return;
      }
      layerEl.classList.remove('hidden');

      let svgEl = null;
      const ensureSvg = () => {
        if (svgEl) return svgEl;
        svgEl =
          typeof document.createElementNS === 'function'
            ? document.createElementNS('http://www.w3.org/2000/svg', 'svg')
            : document.createElement('svg');
        svgEl.setAttribute?.('class', 'ann-svg');
        if (svgEl.classList?.add) svgEl.classList.add('ann-svg');
        layerEl.append(svgEl);
        return svgEl;
      };

      for (const item of items.slice(0, 12)) {
        const pt = mapAnnotationPoint(item, viewportEl, transform);
        if (!pt) continue;
        const color =
          typeof item.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(item.color.trim())
            ? item.color.trim()
            : '#38bdf8';
        const type = String(item.type || 'box').toLowerCase();

        if (type === 'box') {
          const box = document.createElement('div');
          box.className = 'ann-box';
          box.style.left = `${pt.x}px`;
          box.style.top = `${pt.y}px`;
          box.style.width = `${Math.max(16, pt.width || 48)}px`;
          box.style.height = `${Math.max(16, pt.height || 32)}px`;
          box.style.setProperty?.('--ann-color', color);
          layerEl.append(box);
        } else if (type === 'dot') {
          const dot = document.createElement('div');
          dot.className = 'ann-dot';
          dot.style.left = `${pt.x}px`;
          dot.style.top = `${pt.y}px`;
          dot.style.setProperty?.('--ann-color', color);
          layerEl.append(dot);
        } else if (type === 'arrow' && pt.toX !== null && pt.toY !== null) {
          const svg = ensureSvg();
          const line =
            typeof document.createElementNS === 'function'
              ? document.createElementNS('http://www.w3.org/2000/svg', 'line')
              : document.createElement('line');
          line.setAttribute?.('x1', String(pt.x));
          line.setAttribute?.('y1', String(pt.y));
          line.setAttribute?.('x2', String(pt.toX));
          line.setAttribute?.('y2', String(pt.toY));
          line.setAttribute?.('stroke', color);
          line.setAttribute?.('stroke-width', '2.5');
          line.setAttribute?.('stroke-linecap', 'round');
          svg.append(line);
        }

        const labelText = [
          Number.isInteger(Number(item.step)) && Number(item.step) > 0 ? `${item.step}.` : '',
          typeof item.label === 'string' ? item.label.trim() : '',
        ]
          .filter(Boolean)
          .join(' ');
        if (labelText || type === 'label') {
          const bubble = document.createElement('div');
          bubble.className = 'ann-bubble';
          bubble.textContent = labelText || String(item.text || '');
          bubble.style.left = `${Math.max(6, pt.x)}px`;
          bubble.style.top = `${Math.max(6, pt.y - 26)}px`;
          bubble.style.setProperty?.('--ann-color', color);
          layerEl.append(bubble);
        }
      }
    }

    function syncAnnotationsButtons() {
      if (isViewer) return;
      const count = Array.isArray(state.annotations.items) ? state.annotations.items.length : 0;
      const hasAnn = count > 0;
      if (el.lbClearAnnIcon && !el.lbClearAnnIcon.innerHTML) {
        el.lbClearAnnIcon.innerHTML = getIcon('clearAnnotations');
      }
      if (el.lbClearAnnotations) {
        el.lbClearAnnotations.classList.toggle('hidden', !hasAnn);
        el.lbClearAnnotations.disabled = state.annotationsBusy;
        el.lbClearAnnotations.classList.toggle('is-busy', state.annotationsBusy);
      }
      if (el.lbClearAnnLabel) {
        el.lbClearAnnLabel.textContent = t('coop.annotations.clear');
      }
      if (el.btnClearAnnotations) {
        el.btnClearAnnotations.classList.toggle('hidden', !hasAnn);
        el.btnClearAnnotations.disabled = state.annotationsBusy;
        el.btnClearAnnotations.classList.toggle('is-busy', state.annotationsBusy);
        el.btnClearAnnotations.textContent = t('coop.annotations.clear');
      }
    }

    function repositionAnnotationsOverlay() {
      if (isViewer) return;
      const annMatchesSelected =
        !state.annotations.pid ||
        !state.selected?.pid ||
        (Number(state.annotations.pid) === Number(state.selected.pid) &&
          (!state.annotations.windowId ||
            !state.selected.windowId ||
            Number(state.annotations.windowId) === Number(state.selected.windowId)));
      if (annMatchesSelected && state.expanded && el.lbAnnotationsLayer && el.lbViewport) {
        const tf =
          typeof viewport.getTransform === 'function' ? viewport.getTransform() : { zoom: 1, panX: 0, panY: 0 };
        renderAnnotationsIntoLayer(el.lbAnnotationsLayer, el.lbViewport, tf);
      } else if (el.lbAnnotationsLayer) {
        el.lbAnnotationsLayer.innerHTML = '';
        el.lbAnnotationsLayer.classList.add('hidden');
      }
      if (annMatchesSelected && !state.expanded && state.previewOpen && el.stageAnnotationsLayer && el.stageWrap) {
        renderAnnotationsIntoLayer(el.stageAnnotationsLayer, el.stageWrap, { zoom: 1, panX: 0, panY: 0 });
      } else if (el.stageAnnotationsLayer) {
        el.stageAnnotationsLayer.innerHTML = '';
        el.stageAnnotationsLayer.classList.add('hidden');
      }
    }

    function applyAnnotationsState(raw) {
      if (isViewer) return;
      clearTimeout(annotationsExpiryTimer);
      annotationsExpiryTimer = null;
      if (!raw || raw.action === 'clear' || raw.cleared === true) {
        state.annotations = { items: [], pid: null, windowId: null, expiresAt: 0 };
        syncAnnotationsButtons();
        repositionAnnotationsOverlay();
        return;
      }
      const items = Array.isArray(raw)
        ? raw
        : Array.isArray(raw.annotations)
          ? raw.annotations
          : Array.isArray(raw.items)
            ? raw.items
            : [];
      const expiresAt = Number(raw.expiresAt || 0);
      state.annotations = {
        items: items.slice(0, 12),
        pid: Number(raw.pid || 0) || null,
        windowId: Number(raw.windowId || 0) || null,
        expiresAt,
      };
      if (state.annotations.items.length > 0 && expiresAt > Date.now() && !isUnloaded()) {
        const ttl = Math.max(200, Math.min(65_000, expiresAt - Date.now() + 80));
        annotationsExpiryTimer = setTimeout(() => {
          annotationsExpiryTimer = null;
          state.annotations = { items: [], pid: null, windowId: null, expiresAt: 0 };
          syncAnnotationsButtons();
          repositionAnnotationsOverlay();
        }, ttl);
      }
      syncAnnotationsButtons();
      repositionAnnotationsOverlay();
    }

    async function clearAnnotationsRemote() {
      if (isViewer || state.annotationsBusy) return;
      state.annotationsBusy = true;
      syncAnnotationsButtons();
      try {
        const res = await apiFetch('/api/annotate', {
          method: 'POST',
          body: JSON.stringify({ action: 'clear' }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data?.ok === false) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        applyAnnotationsState(null);
        showToast(t('coop.annotations.cleared'));
      } catch (err) {
        showToast(t('coop.annotations.clear_fail', { err: err?.message || 'failed' }), { isError: true });
      } finally {
        state.annotationsBusy = false;
        syncAnnotationsButtons();
      }
    }

    function wireEvents() {
      if (isViewer) return;
      el.btnClearAnnotations?.addEventListener('click', () => void clearAnnotationsRemote());
      el.lbClearAnnotations?.addEventListener('click', () => void clearAnnotationsRemote());
    }

    function destroy() {
      clearTimeout(annotationsExpiryTimer);
      annotationsExpiryTimer = null;
    }

    return {
      normalizeAnnotationItemCoord,
      mapAnnotationPoint,
      renderAnnotationsIntoLayer,
      syncAnnotationsButtons,
      repositionAnnotationsOverlay,
      applyAnnotationsState,
      clearAnnotationsRemote,
      wireEvents,
      destroy,
    };
  }

  globalScope.AgyCuAppAnnotations = { createAnnotationsController };
})(typeof window !== 'undefined' ? window : globalThis);

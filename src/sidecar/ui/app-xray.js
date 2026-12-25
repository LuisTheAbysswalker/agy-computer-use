// Dual-mode AX Tree + Vision X-Ray picker overlay (`src/sidecar/ui/app-xray.js`).
// Classic IIFE (zero ES module syntax) for Antigravity `plugin://`, WKWebView, and Chromium.
(function (globalScope) {
  'use strict';

  function createXrayController({
    state,
    el,
    isViewer = false,
    apiFetch,
    viewport,
    shared,
    coopClient,
    t,
    getIcon,
    showToast,
    getSelectedWindow,
    getVirtualCursorSourceSize,
    setTakeoverMode,
    applyCoopState,
    scheduleNextFrame,
  }) {
    let xrayPointerDown = null;
    let lastXrayPointerOutcome = null;
    const xrayFlashTimers = new Set();

    function escapePromptValue(str) {
      return String(str || '')
        .replace(/\\/g, '\\\\')
        .replace(/"/g, '\\"')
        .replace(/[\r\n\t]+/g, ' ')
        .trim();
    }

    function getXraySourceSize() {
      if (state.frameSize && state.frameSize.width > 16 && state.frameSize.height > 16) {
        return state.frameSize;
      }
      if (state.xray.windowBounds && state.xray.windowBounds.width > 16 && state.xray.windowBounds.height > 16) {
        return { width: state.xray.windowBounds.width, height: state.xray.windowBounds.height };
      }
      return getVirtualCursorSourceSize();
    }

    function clearXrayFlashTimers() {
      for (const tid of xrayFlashTimers) {
        clearTimeout(tid);
      }
      xrayFlashTimers.clear();
    }

    function syncXrayUI() {
      if (isViewer) return;
      const enabled = Boolean(state.xray.enabled && state.expanded);
      const loading = Boolean(state.xray.loading);
      if (el.lbXrayIcon) el.lbXrayIcon.innerHTML = getIcon('xray');
      if (el.lbXrayRefreshIcon) el.lbXrayRefreshIcon.innerHTML = getIcon('refresh');
      if (el.lbXrayLabel) el.lbXrayLabel.textContent = t('aux.xray.toggle');
      if (el.lbXrayToggle) {
        el.lbXrayToggle.classList.toggle('active', enabled);
        el.lbXrayToggle.setAttribute('aria-pressed', enabled ? 'true' : 'false');
        el.lbXrayToggle.title = t('aux.xray.toggle');
      }
      if (el.lbXrayModeWrap) {
        el.lbXrayModeWrap.classList.toggle('hidden', !enabled);
        el.lbXrayModeWrap.querySelectorAll('[data-xray-mode]').forEach((btn) => {
          const isActive = btn.dataset.xrayMode === state.xray.mode;
          btn.classList.toggle('active', isActive);
          btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
        });
      }
      if (el.lbXrayRefresh) {
        el.lbXrayRefresh.classList.toggle('hidden', !enabled);
        el.lbXrayRefresh.disabled = loading;
        el.lbXrayRefresh.title = t('aux.xray.refresh');
        el.lbXrayRefresh.setAttribute('aria-label', t('aux.xray.refresh'));
      }
      if (el.lbXrayLayer) {
        el.lbXrayLayer.classList.toggle('hidden', !enabled);
        el.lbXrayLayer.setAttribute('aria-hidden', enabled ? 'false' : 'true');
      }
    }

    function clearXrayOverlay({ disable = true } = {}) {
      state.xray.reqSeq += 1;
      xrayPointerDown = null;
      lastXrayPointerOutcome = null;
      clearXrayFlashTimers();
      if (disable) {
        state.xray.enabled = false;
      }
      state.xray.loading = false;
      state.xray.visionUnavailable = false;
      state.xray.error = '';
      state.xray.elements = [];
      state.xray.windowBounds = null;
      state.xray.targetKey = '';
      state.xray.selectedBox = null;
      if (el.lbXrayLayer) {
        el.lbXrayLayer.innerHTML = '';
        el.lbXrayLayer.classList.add('hidden');
        el.lbXrayLayer.setAttribute('aria-hidden', 'true');
      }
      syncXrayUI();
    }

    function positionXrayQuickBar() {
      if (!el.lbXrayLayer) return;
      const bar = el.lbXrayLayer.querySelector('.xray-quick-bar');
      const sel = state.xray.selectedBox;
      if (!bar || !sel?.box?._xrayRect) return;
      const vRect = el.lbViewport?.getBoundingClientRect?.() || { width: 420, height: 320 };
      const bRect = sel.box._xrayRect;
      const left = Math.max(8, Math.min(Math.max(8, vRect.width - 230), bRect.left));
      const top =
        bRect.top + bRect.height + 6 <= vRect.height - 34
          ? bRect.top + bRect.height + 6
          : Math.max(8, bRect.top - 34);
      bar.style.left = `${Math.round(left)}px`;
      bar.style.top = `${Math.round(top)}px`;
    }

    function repositionXrayOverlay() {
      if (isViewer || !state.xray.enabled || !state.expanded || !el.lbXrayLayer || !el.lbViewport) return;
      const rect = el.lbViewport.getBoundingClientRect?.();
      if (!rect || !Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width < 4 || rect.height < 4) {
        return;
      }
      const src = getXraySourceSize();
      const contain = shared.computeContainRect(rect.width, rect.height, src?.width || 0, src?.height || 0);
      const tf =
        typeof viewport.getTransform === 'function'
          ? viewport.getTransform()
          : { zoom: 1, panX: 0, panY: 0 };
      const zoomRaw = Number(tf?.zoom);
      const zoom = Number.isFinite(zoomRaw) && zoomRaw > 0 ? zoomRaw : 1;
      const panX = Number.isFinite(Number(tf?.panX)) ? Number(tf.panX) : 0;
      const panY = Number.isFinite(Number(tf?.panY)) ? Number(tf.panY) : 0;

      const drawW = contain.width * zoom;
      const drawH = contain.height * zoom;
      const originX = (rect.width - drawW) / 2 + panX;
      const originY = (rect.height - drawH) / 2 + panY;

      const boxes = el.lbXrayLayer.querySelectorAll('.xray-box');
      for (const box of boxes) {
        const item = box._xrayItem;
        if (!item) continue;
        const rx = Math.max(0, Math.min(1, Number(item.rx) || 0));
        const ry = Math.max(0, Math.min(1, Number(item.ry) || 0));
        const rw = Math.max(0, Math.min(1 - rx, Number(item.rw) || 0));
        const rh = Math.max(0, Math.min(1 - ry, Number(item.rh) || 0));
        const left = Math.round((originX + rx * drawW) * 10) / 10;
        const top = Math.round((originY + ry * drawH) * 10) / 10;
        const width = Math.max(4, Math.round(rw * drawW * 10) / 10);
        const height = Math.max(4, Math.round(rh * drawH * 10) / 10);
        box.style.left = `${left}px`;
        box.style.top = `${top}px`;
        box.style.width = `${width}px`;
        box.style.height = `${height}px`;
        box._xrayRect = { left, top, width, height };
      }
      positionXrayQuickBar();
    }

    async function xrayDirectClickItem(item, label) {
      if (isViewer || !item || !state.selected?.pid || !state.selected?.windowId) return;
      const nx = Math.max(0, Math.min(1, Number(item.rx || 0) + Number(item.rw || 0) / 2));
      const ny = Math.max(0, Math.min(1, Number(item.ry || 0) + Number(item.rh || 0) / 2));
      try {
        if (typeof coopClient?.postTakeoverInput !== 'function') {
          throw new Error('Takeover client unavailable');
        }
        await coopClient.postTakeoverInput(apiFetch, {
          pid: state.selected.pid,
          windowId: state.selected.windowId,
          inputPayload: { action: 'click', nx, ny },
        });
        showToast(t('aux.xray.click_ok', { label }));
        state.lastEtag = '';
        scheduleNextFrame(40);
      } catch (err) {
        showToast(t('aux.xray.click_fail', { err: err?.message || 'failed' }), { isError: true });
      }
    }

    async function xrayAnnotateItem(item, label) {
      if (isViewer || !item || !state.selected?.pid || !state.selected?.windowId) return;
      const wb = state.xray.windowBounds || getSelectedWindow()?.bounds || null;
      const ann = {
        type: 'box',
        label: String(label || item.role || 'Target').slice(0, 60),
        color: '#38bdf8',
      };
      if (wb && Number(wb.width) > 0 && Number(wb.height) > 0) {
        ann.coordSpace = 'screen';
        ann.x = Math.round(Number(wb.x || 0) + Number(item.rx || 0) * Number(wb.width));
        ann.y = Math.round(Number(wb.y || 0) + Number(item.ry || 0) * Number(wb.height));
        ann.width = Math.max(12, Math.round(Number(item.rw || 0) * Number(wb.width)));
        ann.height = Math.max(12, Math.round(Number(item.rh || 0) * Number(wb.height)));
      } else {
        const src = getXraySourceSize() || { width: 1000, height: 700 };
        ann.x = Math.round(Number(item.rx || 0) * Number(src.width));
        ann.y = Math.round(Number(item.ry || 0) * Number(src.height));
        ann.width = Math.max(12, Math.round(Number(item.rw || 0) * Number(src.width)));
        ann.height = Math.max(12, Math.round(Number(item.rh || 0) * Number(src.height)));
      }
      try {
        const res = await apiFetch('/api/annotate', {
          method: 'POST',
          body: JSON.stringify({
            action: 'show',
            pid: state.selected.pid,
            windowId: state.selected.windowId,
            durationMs: 8000,
            annotations: [ann],
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data?.ok === false) throw new Error(data?.error || `HTTP ${res.status}`);
        if (data?.coop) applyCoopState(data.coop);
        showToast(t('aux.xray.annotate_ok', { label }));
      } catch (err) {
        showToast(t('aux.xray.click_fail', { err: err?.message || 'failed' }), { isError: true });
      }
    }

    async function copyXrayPromptForBox(box, promptText, label) {
      if (!box || !promptText) return;
      const copied = await shared.copyTextToClipboard(promptText);
      if (!copied) {
        showToast(t('toast.copy_failed'), { isError: true });
        return;
      }
      box.classList.add('copied');
      const tid = setTimeout(() => {
        xrayFlashTimers.delete(tid);
        box.classList.remove('copied');
      }, 700);
      xrayFlashTimers.add(tid);
      showToast(t('aux.xray.copied', { label }));
    }

    function showXrayQuickBar(box, item, promptText, label) {
      if (isViewer || !el.lbXrayLayer || !box) return;
      el.lbXrayLayer.querySelector('.xray-quick-bar')?.remove?.();
      state.xray.selectedBox = { box, item, promptText, label };

      const bar = document.createElement('div');
      bar.className = 'xray-quick-bar';
      const stopAll = (ev) => ev.stopPropagation();
      bar.addEventListener('pointerdown', stopAll);
      bar.addEventListener('pointerup', stopAll);
      bar.addEventListener('click', stopAll);

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'xray-quick-btn';
      copyBtn.textContent = t('aux.xray.action_copy');
      copyBtn.addEventListener('click', () => void copyXrayPromptForBox(box, promptText, label));

      const clickBtn = document.createElement('button');
      clickBtn.type = 'button';
      clickBtn.className = 'xray-quick-btn xray-quick-accent';
      clickBtn.textContent = t('aux.xray.action_click');
      clickBtn.addEventListener('click', () => void xrayDirectClickItem(item, label));

      const annBtn = document.createElement('button');
      annBtn.type = 'button';
      annBtn.className = 'xray-quick-btn';
      annBtn.textContent = t('aux.xray.action_annotate');
      annBtn.addEventListener('click', () => void xrayAnnotateItem(item, label));

      bar.append(copyBtn, clickBtn, annBtn);
      el.lbXrayLayer.append(bar);
      positionXrayQuickBar();
    }

    function renderXrayBoxes() {
      if (isViewer || !el.lbXrayLayer) return;
      clearXrayFlashTimers();
      state.xray.selectedBox = null;
      el.lbXrayLayer.innerHTML = '';
      syncXrayUI();
      if (!state.xray.enabled || !state.expanded) return;

      const statusBadge = document.createElement('div');
      statusBadge.className = 'xray-status';

      if (state.xray.loading) {
        statusBadge.textContent = t('aux.xray.loading');
        el.lbXrayLayer.append(statusBadge);
        return;
      }

      if (state.xray.visionUnavailable) {
        statusBadge.textContent = t('aux.xray.vision_unavailable');
        el.lbXrayLayer.append(statusBadge);
        return;
      }

      if (state.xray.error) {
        statusBadge.classList.add('error');
        statusBadge.textContent = t('aux.xray.error', { err: state.xray.error });
        el.lbXrayLayer.append(statusBadge);
        return;
      }

      const rawElements = Array.isArray(state.xray.elements) ? state.xray.elements : [];
      const valid = rawElements.filter(
        (item) =>
          item &&
          typeof item === 'object' &&
          Number.isFinite(Number(item.rx)) &&
          Number.isFinite(Number(item.ry)) &&
          Number.isFinite(Number(item.rw)) &&
          Number.isFinite(Number(item.rh)) &&
          Number(item.rw) > 0 &&
          Number(item.rh) > 0,
      );
      const nonRoot = valid.filter((item) => item.role !== 'AXWindow');
      const filtered = nonRoot.length > 0 ? nonRoot : valid;

      if (filtered.length === 0) {
        statusBadge.textContent = t('aux.xray.empty');
        el.lbXrayLayer.append(statusBadge);
        return;
      }

      // Sort largest area first so smallest interactive controls are appended last with highest z-index on top.
      const sorted = [...filtered].sort((a, b) => Number(b.rw) * Number(b.rh) - Number(a.rw) * Number(a.rh));

      const tooltip = document.createElement('div');
      tooltip.className = 'xray-tooltip hidden';
      tooltip.setAttribute('role', 'tooltip');

      const pid = Number(state.selected?.pid || 0);
      const wid = Number(state.selected?.windowId || 0);

      const showTooltipForBox = (box, text) => {
        tooltip.textContent = text;
        tooltip.classList.remove('hidden');
        const vRect = el.lbViewport?.getBoundingClientRect?.() || { width: 400, height: 300 };
        const bRect = box._xrayRect || { left: 12, top: 36, width: 20, height: 20 };
        const tipLeft = Math.max(8, Math.min(Math.max(8, vRect.width - 180), bRect.left));
        const tipTop = bRect.top > 30 ? bRect.top - 26 : bRect.top + bRect.height + 6;
        tooltip.style.left = `${Math.round(tipLeft)}px`;
        tooltip.style.top = `${Math.round(Math.max(6, Math.min(Math.max(6, vRect.height - 28), tipTop)))}px`;
      };
      const hideTooltip = () => {
        tooltip.classList.add('hidden');
      };

      sorted.forEach((item, idx) => {
        const role = String(item.role || 'AXElement');
        const rawName = String(item.name || item.label || item.title || item.description || '').trim();
        const rawIdx = item.index ?? item.element_index;
        const elemIdx =
          rawIdx !== null &&
          rawIdx !== undefined &&
          rawIdx !== '' &&
          Number.isInteger(Number(rawIdx)) &&
          Number(rawIdx) >= 0
            ? Number(rawIdx)
            : null;
        let cx =
          item.cx !== null && item.cx !== undefined && item.cx !== '' && Number.isFinite(Number(item.cx))
            ? Math.round(Number(item.cx))
            : null;
        let cy =
          item.cy !== null && item.cy !== undefined && item.cy !== '' && Number.isFinite(Number(item.cy))
            ? Math.round(Number(item.cy))
            : null;
        if (cx === null || cy === null) {
          const ix = Number(item.x);
          const iy = Number(item.y);
          const iw = Number(item.w ?? item.width);
          const ih = Number(item.h ?? item.height);
          if (
            Number.isFinite(ix) &&
            Number.isFinite(iy) &&
            Number.isFinite(iw) &&
            Number.isFinite(ih) &&
            iw > 0 &&
            ih > 0
          ) {
            cx = Math.round(ix + iw / 2);
            cy = Math.round(iy + ih / 2);
          } else {
            const wb = state.xray.windowBounds || getSelectedWindow()?.bounds || null;
            if (wb && Number(wb.width) > 0 && Number(wb.height) > 0) {
              cx = Math.round(Number(wb.x || 0) + (Number(item.rx) + Number(item.rw) / 2) * Number(wb.width));
              cy = Math.round(Number(wb.y || 0) + (Number(item.ry) + Number(item.rh) / 2) * Number(wb.height));
            }
          }
        }

        const safeRole = escapePromptValue(role);
        let label;
        let promptText;
        if (rawName) {
          const safeName = escapePromptValue(rawName);
          label = `${role} · ${rawName}`;
          promptText = `Click ${role} "${safeName}" (pid=${pid}, window_id=${wid}, role="${safeRole}", name="${safeName}")`;
        } else {
          label =
            elemIdx !== null
              ? `${role} #${elemIdx}`
              : cx !== null && cy !== null
                ? `${role} (${cx}, ${cy})`
                : role;
          const headParts = [`Click ${role}`];
          if (elemIdx !== null) headParts.push(`[index=${elemIdx}]`);
          if (cx !== null && cy !== null) headParts.push(`at (${cx}, ${cy})`);
          const metaParts = [`pid=${pid}`, `window_id=${wid}`, `role="${safeRole}"`];
          if (elemIdx !== null) metaParts.push(`element_index=${elemIdx}`);
          if (cx !== null && cy !== null) metaParts.push(`x=${cx}`, `y=${cy}`);
          promptText = `${headParts.join(' ')} (${metaParts.join(', ')})`;
        }

        const box = document.createElement('button');
        box.type = 'button';
        box.className = 'xray-box';
        box.style.zIndex = String(10 + idx);
        box.dataset.role = role;
        box.dataset.name = rawName;
        box.setAttribute('aria-label', label);
        box._xrayItem = item;

        box.addEventListener('pointerdown', (ev) => {
          if (ev.button !== undefined && ev.button !== 0) return;
          lastXrayPointerOutcome = null;
          const px = Number(ev.clientX);
          const py = Number(ev.clientY);
          if (Number.isFinite(px) && Number.isFinite(py)) {
            xrayPointerDown = {
              box,
              promptText,
              label,
              x: px,
              y: py,
              moved: false,
              pointerId: ev.pointerId,
            };
          } else {
            xrayPointerDown = null;
          }
        });
        box.addEventListener('dblclick', (ev) => {
          ev.stopPropagation();
        });
        box.addEventListener('mouseenter', () => showTooltipForBox(box, label));
        box.addEventListener('focus', () => showTooltipForBox(box, label));
        box.addEventListener('mouseleave', hideTooltip);
        box.addEventListener('blur', hideTooltip);
        box.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const isKeyboardActivation = ev.detail === 0;
          if (!isKeyboardActivation && lastXrayPointerOutcome) {
            const recent = lastXrayPointerOutcome;
            if (recent.box === box && Date.now() - recent.at < 250) {
              lastXrayPointerOutcome = null;
              return;
            }
            lastXrayPointerOutcome = null;
          }
          const down = xrayPointerDown;
          xrayPointerDown = null;
          if (!isKeyboardActivation && down) {
            if (down.moved) return;
            const cxEv = Number(ev.clientX);
            const cyEv = Number(ev.clientY);
            if (Number.isFinite(cxEv) && Number.isFinite(cyEv) && Math.hypot(cxEv - down.x, cyEv - down.y) >= 5) {
              return;
            }
          }
          void copyXrayPromptForBox(box, promptText, label);
          showXrayQuickBar(box, item, promptText, label);
        });

        el.lbXrayLayer.append(box);
      });

      statusBadge.textContent = `${t('aux.xray.hint')} (${sorted.length})`;
      el.lbXrayLayer.append(statusBadge, tooltip);
      repositionXrayOverlay();
    }

    async function fetchXrayElements({ force = false } = {}) {
      if (isViewer || !state.xray.enabled || !state.expanded) return;
      if (!state.selected?.pid || !state.selected?.windowId) {
        state.xray.loading = false;
        state.xray.elements = [];
        state.xray.error = '';
        renderXrayBoxes();
        return;
      }
      const { pid, windowId } = state.selected;
      const seq = ++state.xray.reqSeq;
      state.xray.targetKey = `${pid}:${windowId}`;
      state.xray.loading = true;
      state.xray.visionUnavailable = false;
      state.xray.error = '';
      renderXrayBoxes();

      try {
        const endpoint =
          state.xray.mode === 'vision'
            ? `/api/window/visual-regions?pid=${encodeURIComponent(pid)}&window_id=${encodeURIComponent(windowId)}&force=${force ? '1' : '0'}`
            : `/api/window/elements?pid=${encodeURIComponent(pid)}&window_id=${encodeURIComponent(windowId)}&force=${force ? '1' : '0'}`;
        const res = await apiFetch(endpoint);
        let data = null;
        try {
          data = await res.json();
        } catch {
          data = null;
        }
        if (seq !== state.xray.reqSeq || !state.xray.enabled || !state.expanded) return;
        if (state.xray.mode === 'vision' && res.ok && data && data.available === false) {
          state.xray.loading = false;
          state.xray.visionUnavailable = true;
          state.xray.error = '';
          state.xray.windowBounds = data.windowBounds || null;
          state.xray.elements = [];
          renderXrayBoxes();
          return;
        }
        if (!res.ok || !data || data.ok === false) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        state.xray.loading = false;
        state.xray.visionUnavailable = false;
        state.xray.error = '';
        state.xray.windowBounds = data.windowBounds || null;
        state.xray.elements =
          state.xray.mode === 'vision'
            ? Array.isArray(data.regions)
              ? data.regions
              : Array.isArray(data.elements)
                ? data.elements
                : []
            : Array.isArray(data.elements)
              ? data.elements
              : [];
        renderXrayBoxes();
      } catch (err) {
        if (seq !== state.xray.reqSeq || !state.xray.enabled || !state.expanded) return;
        const errMsg = err?.message || 'failed';
        state.xray.loading = false;
        state.xray.error = errMsg;
        state.xray.elements = [];
        renderXrayBoxes();
        showToast(t('aux.xray.error', { err: errMsg }), { isError: true });
      }
    }

    function toggleXray() {
      if (isViewer || !state.expanded) return;
      if (state.xray.enabled) {
        clearXrayOverlay({ disable: true });
        return;
      }
      if (state.takeover) {
        setTakeoverMode(false, { silent: true, restoreXray: false });
      }
      state.xray.enabled = true;
      syncXrayUI();
      void fetchXrayElements({ force: false });
    }

    function wireEvents() {
      if (isViewer) return;

      el.lbXrayToggle?.addEventListener('click', () => {
        toggleXray();
      });
      el.lbXrayModeWrap?.querySelectorAll('[data-xray-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const nextMode = btn.dataset.xrayMode === 'vision' ? 'vision' : 'ax';
          if (state.xray.mode === nextMode) return;
          state.xray.mode = nextMode;
          state.xray.selectedBox = null;
          syncXrayUI();
          if (state.xray.enabled && state.expanded) {
            void fetchXrayElements({ force: false });
          }
        });
      });
      el.lbXrayRefresh?.addEventListener('click', () => {
        if (state.xray.enabled && state.expanded) {
          void fetchXrayElements({ force: true });
        }
      });

      // Preserve Chromium 136+ pointer capture click-loss guard at zoom > 1.
      if (el.lbViewport) {
        el.lbViewport.addEventListener('pointermove', (ev) => {
          if (!xrayPointerDown) return;
          if (
            xrayPointerDown.pointerId !== undefined &&
            ev.pointerId !== undefined &&
            ev.pointerId !== xrayPointerDown.pointerId
          ) {
            return;
          }
          const px = Number(ev.clientX);
          const py = Number(ev.clientY);
          if (Number.isFinite(px) && Number.isFinite(py) && Math.hypot(px - xrayPointerDown.x, py - xrayPointerDown.y) >= 5) {
            xrayPointerDown.moved = true;
          }
        });
        el.lbViewport.addEventListener('pointerup', (ev) => {
          const down = xrayPointerDown;
          if (!down) return;
          if (down.pointerId !== undefined && ev.pointerId !== undefined && ev.pointerId !== down.pointerId) {
            return;
          }
          xrayPointerDown = null;
          const px = Number(ev.clientX);
          const py = Number(ev.clientY);
          const dist = Number.isFinite(px) && Number.isFinite(py) ? Math.hypot(px - down.x, py - down.y) : 0;
          if (down.moved || dist >= 5) {
            lastXrayPointerOutcome = { box: down.box, kind: 'dragged', at: Date.now() };
            return;
          }
          // Fire copy directly on lbViewport pointerup so Chromium 136+ pointer capture at zoom > 1 still copies!
          lastXrayPointerOutcome = { box: down.box, kind: 'copied', at: Date.now() };
          void copyXrayPromptForBox(down.box, down.promptText, down.label);
          if (down.box?._xrayItem) {
            showXrayQuickBar(down.box, down.box._xrayItem, down.promptText, down.label);
          }
        });
        el.lbViewport.addEventListener('pointercancel', (ev) => {
          if (!xrayPointerDown) return;
          if (
            xrayPointerDown.pointerId !== undefined &&
            ev.pointerId !== undefined &&
            ev.pointerId !== xrayPointerDown.pointerId
          ) {
            return;
          }
          xrayPointerDown = null;
          lastXrayPointerOutcome = null;
        });
      }
    }

    function destroy() {
      clearXrayOverlay({ disable: true });
    }

    return {
      escapePromptValue,
      getXraySourceSize,
      clearXrayFlashTimers,
      syncXrayUI,
      clearXrayOverlay,
      repositionXrayOverlay,
      positionXrayQuickBar,
      xrayDirectClickItem,
      xrayAnnotateItem,
      showXrayQuickBar,
      copyXrayPromptForBox,
      renderXrayBoxes,
      fetchXrayElements,
      toggleXray,
      wireEvents,
      destroy,
    };
  }

  globalScope.AgyCuAppXray = { createXrayController };
})(typeof window !== 'undefined' ? window : globalThis);

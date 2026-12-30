// Driver Runtime Tuning & Cursor Badges controller for cua-driver >= 0.88.0 (`src/sidecar/ui/settings-cursor.js`).
// Classic non-module IIFE (zero ES module imports) so it runs identically in Electron plugin://, WKWebView, and Chromium.
(function (globalScope) {
  const CURSOR_BADGES = ['minimal', 'verbose', 'off'];
  const IMAGE_FORMATS = ['png', 'jpeg'];

  const DEFAULT_TUNING_CONFIG = Object.freeze({
    agentCursorEnabled: true,
    cursorBadges: 'minimal',
    imageFormat: 'png',
    imageQuality: 85,
    maxImageDimension: 1366,
    windowState: Object.freeze({
      maxDepth: 25,
      maxElements: 250,
      timeoutMs: 1000,
    }),
  });

  function parseBoundedInt(raw, fallback, predicate) {
    if (
      raw === null ||
      raw === undefined ||
      typeof raw === 'boolean' ||
      (typeof raw === 'string' && !raw.trim())
    ) {
      return fallback;
    }
    const n = Number(raw);
    if (!Number.isFinite(n)) return fallback;
    const rounded = Math.round(n);
    return predicate(rounded) ? rounded : fallback;
  }

  function cloneCursorConfig(cfg) {
    if (!cfg || typeof cfg !== 'object') return null;
    const ws = cfg.windowState && typeof cfg.windowState === 'object' ? cfg.windowState : {};
    return {
      agentCursorEnabled: Boolean(cfg.agentCursorEnabled),
      cursorBadges: cfg.cursorBadges,
      imageFormat: cfg.imageFormat,
      imageQuality: cfg.imageQuality,
      maxImageDimension: cfg.maxImageDimension,
      windowState: {
        maxDepth: ws.maxDepth,
        maxElements: ws.maxElements,
        timeoutMs: ws.timeoutMs,
      },
    };
  }

  function normalizeThemes(rawThemes) {
    if (!Array.isArray(rawThemes)) return [];
    const seen = new Set();
    const out = [];
    for (const item of rawThemes) {
      const label =
        typeof item === 'string'
          ? item.trim()
          : String(item?.id || item?.name || '').trim();
      if (label && !seen.has(label)) {
        seen.add(label);
        out.push(label);
      }
    }
    return out;
  }

  function createSettingsCursorController({
    state,
    $,
    t,
    apiFetch,
    showToast,
    flashSaved,
    isDriverAvailable,
  } = {}) {
    const checkDriverAvailable =
      typeof isDriverAvailable === 'function'
        ? isDriverAvailable
        : () => Boolean(state.driverStatus && state.driverStatus.available);

    function normalizeCursorConfig(raw) {
      const src =
        raw?.config && typeof raw.config === 'object' && !Array.isArray(raw.config)
          ? raw.config
          : raw && typeof raw === 'object' && !Array.isArray(raw)
            ? raw
            : {};

      const agentCursorObj =
        src.agentCursor && typeof src.agentCursor === 'object'
          ? src.agentCursor
          : src.agent_cursor && typeof src.agent_cursor === 'object'
            ? src.agent_cursor
            : {};
      const cursorObj = src.cursor && typeof src.cursor === 'object' ? src.cursor : {};
      const imageObj = src.image && typeof src.image === 'object' ? src.image : {};
      const wsObj =
        src.windowState && typeof src.windowState === 'object'
          ? src.windowState
          : src.getWindowState && typeof src.getWindowState === 'object'
            ? src.getWindowState
            : src.get_window_state && typeof src.get_window_state === 'object'
              ? src.get_window_state
              : {};

      const agentCursorEnabled =
        typeof src.agentCursorEnabled === 'boolean'
          ? src.agentCursorEnabled
          : typeof agentCursorObj.enabled === 'boolean'
            ? agentCursorObj.enabled
            : DEFAULT_TUNING_CONFIG.agentCursorEnabled;

      const rawBadges = String(src.cursorBadges ?? cursorObj.badges ?? '').trim().toLowerCase();
      const cursorBadges = CURSOR_BADGES.includes(rawBadges)
        ? rawBadges
        : DEFAULT_TUNING_CONFIG.cursorBadges;

      const rawFormat = String(src.imageFormat ?? imageObj.format ?? '').trim().toLowerCase();
      const imageFormat = IMAGE_FORMATS.includes(rawFormat)
        ? rawFormat
        : DEFAULT_TUNING_CONFIG.imageFormat;

      const imageQuality = parseBoundedInt(
        src.imageQuality ?? imageObj.quality,
        DEFAULT_TUNING_CONFIG.imageQuality,
        (n) => n >= 1 && n <= 95,
      );

      const maxImageDimension = parseBoundedInt(
        src.maxImageDimension ?? src.max_image_dimension,
        DEFAULT_TUNING_CONFIG.maxImageDimension,
        (n) => n >= 256 && n <= 4096,
      );

      const maxDepth = parseBoundedInt(
        wsObj.maxDepth ?? wsObj.max_depth,
        DEFAULT_TUNING_CONFIG.windowState.maxDepth,
        (n) => n >= 0 && n <= 25,
      );

      const maxElements = parseBoundedInt(
        wsObj.maxElements ?? wsObj.max_elements,
        DEFAULT_TUNING_CONFIG.windowState.maxElements,
        (n) => n >= 0 && n <= 5000,
      );

      const timeoutMs = parseBoundedInt(
        wsObj.timeoutMs ?? wsObj.timeout_ms,
        DEFAULT_TUNING_CONFIG.windowState.timeoutMs,
        (n) => n === 0 || (n >= 100 && n <= 120000),
      );

      return {
        agentCursorEnabled,
        cursorBadges,
        imageFormat,
        imageQuality,
        maxImageDimension,
        windowState: {
          maxDepth,
          maxElements,
          timeoutMs,
        },
      };
    }

    function mergeCommittedPatch(prevConfig, patch) {
      const merged = cloneCursorConfig(prevConfig || normalizeCursorConfig({}));
      if (!patch || typeof patch !== 'object') return normalizeCursorConfig(merged);

      if (typeof patch.agentCursorEnabled === 'boolean') {
        merged.agentCursorEnabled = patch.agentCursorEnabled;
      } else if (patch.agentCursor && typeof patch.agentCursor.enabled === 'boolean') {
        merged.agentCursorEnabled = patch.agentCursor.enabled;
      }

      const nextBadges = patch.cursorBadges ?? patch.badges ?? patch.cursor?.badges;
      if (typeof nextBadges === 'string' && CURSOR_BADGES.includes(nextBadges)) {
        merged.cursorBadges = nextBadges;
      }

      const nextFmt = patch.imageFormat ?? patch.image?.format;
      if (typeof nextFmt === 'string' && IMAGE_FORMATS.includes(nextFmt)) {
        merged.imageFormat = nextFmt;
      }

      const nextQuality = patch.imageQuality ?? patch.image?.quality;
      if (nextQuality !== undefined) {
        merged.imageQuality = nextQuality;
      }

      const nextDim = patch.maxImageDimension ?? patch.max_image_dimension;
      if (nextDim !== undefined) {
        merged.maxImageDimension = nextDim;
      }

      const wsPatch = patch.windowState || patch.getWindowState || patch.get_window_state || null;
      if (wsPatch && typeof wsPatch === 'object') {
        if (wsPatch.maxDepth !== undefined) merged.windowState.maxDepth = wsPatch.maxDepth;
        if (wsPatch.max_depth !== undefined) merged.windowState.maxDepth = wsPatch.max_depth;
        if (wsPatch.maxElements !== undefined) merged.windowState.maxElements = wsPatch.maxElements;
        if (wsPatch.max_elements !== undefined) merged.windowState.maxElements = wsPatch.max_elements;
        if (wsPatch.timeoutMs !== undefined) merged.windowState.timeoutMs = wsPatch.timeoutMs;
        if (wsPatch.timeout_ms !== undefined) merged.windowState.timeoutMs = wsPatch.timeout_ms;
      }

      return normalizeCursorConfig(merged);
    }

    function renderCursorWorkshop() {
      const card = $('card-cursor-workshop');
      if (!card) return;

      const loading = state.driverLoading;
      const available = checkDriverAvailable();
      const disabled = !available || loading || state.cursorBusy;
      const cfg = state.cursorConfig || normalizeCursorConfig({});

      const banner = $('cursor-workshop-banner');
      if (banner) {
        if (loading) {
          banner.textContent = t('settings.cursor_workshop.loading');
          banner.classList.remove('hidden', 'driver-banner-warn');
        } else if (!available) {
          banner.textContent = t('settings.cursor_workshop.offline');
          banner.classList.remove('hidden');
          banner.classList.add('driver-banner-warn');
        } else {
          banner.classList.add('hidden');
        }
      }

      const statusPill = $('cursor-workshop-status');
      if (statusPill) {
        if (!loading && !available) {
          statusPill.textContent = t('settings.driver.status_offline');
          statusPill.className = 'status-pill warn';
        } else if (available) {
          statusPill.textContent = `${cfg.imageFormat.toUpperCase()} · ${cfg.maxImageDimension}px`;
          statusPill.className = 'status-pill ok';
        } else {
          statusPill.className = 'status-pill hidden';
        }
      }

      card.classList.toggle('is-offline', !loading && !available);

      const resetBtn = $('btn-cursor-reset');
      if (resetBtn) {
        resetBtn.disabled = disabled;
        resetBtn.textContent = state.cursorBusy
          ? t('settings.cursor_workshop.resetting')
          : t('settings.cursor_workshop.reset');
      }

      const cursorToggle = $('tuning-cursor-enabled');
      if (cursorToggle) {
        cursorToggle.checked = Boolean(cfg.agentCursorEnabled);
        cursorToggle.disabled = disabled;
      }

      document.querySelectorAll('#cursor-badges-segmented [data-cursor-badges]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.cursorBadges === cfg.cursorBadges);
        btn.disabled = disabled;
      });

      document.querySelectorAll('#tuning-image-format [data-image-format]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.imageFormat === cfg.imageFormat);
        btn.disabled = disabled;
      });

      const isPng = cfg.imageFormat === 'png';
      const qualityEl = $('tuning-image-quality');
      const qualityValEl = $('tuning-image-quality-val');
      if (qualityEl) {
        qualityEl.value = String(cfg.imageQuality);
        qualityEl.disabled = disabled || isPng;
      }
      if (qualityValEl) {
        qualityValEl.textContent = String(cfg.imageQuality);
      }
      $('row-tuning-image-quality')?.classList.toggle('row-disabled', isPng);

      const maxDimEl = $('tuning-max-dim');
      if (maxDimEl) {
        maxDimEl.value = String(cfg.maxImageDimension);
        maxDimEl.disabled = disabled;
      }

      const maxElemEl = $('tuning-max-elements');
      if (maxElemEl) {
        maxElemEl.value = String(cfg.windowState.maxElements);
        maxElemEl.disabled = disabled;
      }

      const maxDepthEl = $('tuning-max-depth');
      if (maxDepthEl) {
        maxDepthEl.value = String(cfg.windowState.maxDepth);
        maxDepthEl.disabled = disabled;
      }

      const axTimeoutEl = $('tuning-ax-timeout');
      if (axTimeoutEl) {
        axTimeoutEl.value = String(cfg.windowState.timeoutMs);
        axTimeoutEl.disabled = disabled;
      }
    }

    async function mutateCursorConfig(patch, { isReset = false } = {}) {
      if (!checkDriverAvailable() || state.cursorBusy) return;
      const prevConfig = cloneCursorConfig(state.cursorConfig || normalizeCursorConfig({}));
      state.cursorBusy = true;
      renderCursorWorkshop();
      try {
        const res = await apiFetch('/api/driver/config', {
          method: 'POST',
          body: JSON.stringify(patch),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data?.ok === false) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        if (data.config && typeof data.config === 'object') {
          state.cursorConfig = normalizeCursorConfig(data.config);
        } else if (isReset) {
          state.cursorConfig = normalizeCursorConfig({});
        } else {
          state.cursorConfig = mergeCommittedPatch(prevConfig, patch);
        }
        flashSaved();
        showToast(isReset ? t('settings.tuning.reset_ok') : t('settings.tuning.saved'));
      } catch (err) {
        // Fail-closed rollback to previous confirmed driver config
        state.cursorConfig = prevConfig;
        showToast(t('settings.cursor_workshop.save_fail', { err: err.message || 'failed' }), { error: true });
      } finally {
        state.cursorBusy = false;
        renderCursorWorkshop();
      }
    }

    function wireNumberInput(id, { min, max, getCurrent, buildPatch }) {
      const el = $(id);
      if (!el) return;
      el.addEventListener('change', (ev) => {
        const raw = Number(ev.target.value);
        if (!Number.isFinite(raw)) {
          renderCursorWorkshop();
          return;
        }
        const clamped = Math.max(min, Math.min(max, Math.round(raw)));
        ev.target.value = String(clamped);
        if (getCurrent() === clamped) return;
        void mutateCursorConfig(buildPatch(clamped));
      });
    }

    function wireEvents() {
      $('tuning-cursor-enabled')?.addEventListener('change', (ev) => {
        const nextVal = Boolean(ev.target.checked);
        if (state.cursorConfig && state.cursorConfig.agentCursorEnabled === nextVal) return;
        void mutateCursorConfig({ agentCursorEnabled: nextVal });
      });

      document.querySelectorAll('#cursor-badges-segmented [data-cursor-badges]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const val = btn.dataset.cursorBadges;
          if (!val || state.cursorConfig?.cursorBadges === val) return;
          void mutateCursorConfig({ cursorBadges: val });
        });
      });

      document.querySelectorAll('#tuning-image-format [data-image-format]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const val = btn.dataset.imageFormat;
          if (!val || state.cursorConfig?.imageFormat === val) return;
          void mutateCursorConfig({ imageFormat: val });
        });
      });

      $('tuning-image-quality')?.addEventListener('input', (ev) => {
        const valEl = $('tuning-image-quality-val');
        if (valEl) valEl.textContent = String(ev.target.value);
      });
      wireNumberInput('tuning-image-quality', {
        min: 1,
        max: 95,
        getCurrent: () => state.cursorConfig?.imageQuality,
        buildPatch: (v) => ({ imageQuality: v }),
      });

      wireNumberInput('tuning-max-dim', {
        min: 256,
        max: 4096,
        getCurrent: () => state.cursorConfig?.maxImageDimension,
        buildPatch: (v) => ({ maxImageDimension: v }),
      });

      wireNumberInput('tuning-max-elements', {
        min: 50,
        max: 5000,
        getCurrent: () => state.cursorConfig?.windowState?.maxElements,
        buildPatch: (v) => ({ windowState: { maxElements: v } }),
      });

      wireNumberInput('tuning-max-depth', {
        min: 5,
        max: 25,
        getCurrent: () => state.cursorConfig?.windowState?.maxDepth,
        buildPatch: (v) => ({ windowState: { maxDepth: v } }),
      });

      wireNumberInput('tuning-ax-timeout', {
        min: 100,
        max: 120000,
        getCurrent: () => state.cursorConfig?.windowState?.timeoutMs,
        buildPatch: (v) => ({ windowState: { timeoutMs: v } }),
      });

      $('btn-cursor-reset')?.addEventListener('click', () => {
        void mutateCursorConfig({ reset: true }, { isReset: true });
      });
    }

    return {
      cloneCursorConfig,
      normalizeCursorConfig,
      normalizeThemes,
      renderCursorWorkshop,
      mutateCursorConfig,
      wireEvents,
    };
  }

  globalScope.AgyCuSettingsCursor = {
    createSettingsCursorController,
  };
})(typeof window !== 'undefined' ? window : globalThis);

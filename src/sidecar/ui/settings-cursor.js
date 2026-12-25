// Virtual Cursor Workshop controller (`src/sidecar/ui/settings-cursor.js`).
// Classic non-module IIFE (zero ES module imports) so it runs identically in Electron plugin://, WKWebView, and Chromium.
(function (globalScope) {
  const CURSOR_STYLES = ['signature_arc', 'spring_settle', 'magnetic', 'comet_swoop', 'adaptive', 'classic'];
  const CURSOR_TIMINGS = ['steady', 'native', 'fitts', 'fixed'];
  const CURSOR_EFFECTS = ['trail', 'glow', 'magnet', 'ripple', 'squish'];
  const CURSOR_BADGES = ['minimal', 'verbose', 'off'];
  const CURSOR_ROTATES = ['heading', 'lean', 'off'];

  function cloneCursorConfig(cfg) {
    if (!cfg) return null;
    return {
      style: cfg.style,
      timing: cfg.timing,
      effects: { ...(cfg.effects || {}) },
      badges: cfg.badges,
      rotate: cfg.rotate,
      float: cfg.float,
      halo: cfg.halo,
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
    SHARED,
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
      const cur = raw?.config?.cursor || raw?.cursor || raw || {};
      const motion = cur.motion && typeof cur.motion === 'object' ? cur.motion : {};
      const rawStyle = String(cur.style ?? motion.style ?? '').trim();
      const style = CURSOR_STYLES.includes(rawStyle) ? rawStyle : 'signature_arc';
      const rawTiming = String(cur.timing ?? motion.timing ?? '').trim();
      const timing =
        rawTiming === 'default' || !rawTiming
          ? 'steady'
          : CURSOR_TIMINGS.includes(rawTiming)
            ? rawTiming
            : 'steady';
      const rawEffects =
        cur.effects && typeof cur.effects === 'object'
          ? cur.effects
          : motion.effects && typeof motion.effects === 'object'
            ? motion.effects
            : {};
      const effects = {};
      for (const key of CURSOR_EFFECTS) {
        effects[key] = SHARED.normalizeTriState(rawEffects[key]);
      }
      const rawBadges = String(cur.badges ?? '').trim();
      const badges = CURSOR_BADGES.includes(rawBadges) ? rawBadges : 'minimal';
      const rawRotate = String(cur.rotate ?? '').trim();
      const rotate = CURSOR_ROTATES.includes(rawRotate) ? rawRotate : 'heading';
      const floatMode = SHARED.normalizeOnOff(cur.float, 'on');
      const haloMode = SHARED.normalizeOnOff(cur.halo, 'on');
      return { style, timing, effects, badges, rotate, float: floatMode, halo: haloMode };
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
          statusPill.textContent = cfg.style;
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

      document.querySelectorAll('#cursor-style-grid [data-cursor-style]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.cursorStyle === cfg.style);
        btn.disabled = disabled;
      });

      document.querySelectorAll('#cursor-timing-segmented [data-cursor-timing]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.cursorTiming === cfg.timing);
        btn.disabled = disabled;
      });

      document.querySelectorAll('#cursor-effects-list [data-cursor-effect]').forEach((btn) => {
        const eff = btn.dataset.cursorEffect;
        const val = btn.dataset.effectVal;
        const curVal = cfg.effects?.[eff] || 'default';
        btn.classList.toggle('active', val === curVal);
        btn.disabled = disabled;
      });

      document.querySelectorAll('#cursor-badges-segmented [data-cursor-badges]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.cursorBadges === cfg.badges);
        btn.disabled = disabled;
      });

      document.querySelectorAll('#cursor-rotate-segmented [data-cursor-rotate]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.cursorRotate === cfg.rotate);
        btn.disabled = disabled;
      });

      document.querySelectorAll('#cursor-float-segmented [data-cursor-float]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.cursorFloat === cfg.float);
        btn.disabled = disabled;
      });

      document.querySelectorAll('#cursor-halo-segmented [data-cursor-halo]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.cursorHalo === cfg.halo);
        btn.disabled = disabled;
      });

      const themesEl = $('cursor-themes-list');
      if (themesEl) {
        themesEl.innerHTML = '';
        if (state.cursorThemes.length === 0) {
          const emptyChip = document.createElement('span');
          emptyChip.className = 'theme-chip theme-chip-muted';
          emptyChip.textContent = t('settings.cursor_workshop.themes_empty');
          themesEl.append(emptyChip);
        } else {
          for (const themeName of state.cursorThemes) {
            const chip = document.createElement('span');
            chip.className = 'theme-chip';
            chip.textContent = themeName;
            themesEl.append(chip);
          }
        }
      }
    }

    async function mutateCursorConfig(patch, { isReset = false } = {}) {
      if (!checkDriverAvailable() || state.cursorBusy) return;
      const prevConfig = cloneCursorConfig(state.cursorConfig || normalizeCursorConfig({}));
      state.cursorBusy = true;
      renderCursorWorkshop();
      try {
        const res = await apiFetch('/api/driver/cursor-config', {
          method: 'POST',
          body: JSON.stringify(patch),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data?.ok === false) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        if (data.config || data.cursor) {
          state.cursorConfig = normalizeCursorConfig(data);
        } else if (isReset) {
          state.cursorConfig = normalizeCursorConfig({});
        } else {
          const merged = cloneCursorConfig(prevConfig);
          if (patch.style) merged.style = patch.style;
          if (patch.timing) merged.timing = patch.timing;
          if (patch.effects) merged.effects = { ...merged.effects, ...patch.effects };
          if (patch.badges) merged.badges = patch.badges;
          if (patch.rotate) merged.rotate = patch.rotate;
          if (patch.float) merged.float = patch.float;
          if (patch.halo) merged.halo = patch.halo;
          state.cursorConfig = normalizeCursorConfig(merged);
        }
        flashSaved();
        showToast(isReset ? t('settings.cursor_workshop.reset_ok') : t('settings.cursor_workshop.saved'));
      } catch (err) {
        // Fail-closed rollback to previous confirmed cursor config
        state.cursorConfig = prevConfig;
        showToast(t('settings.cursor_workshop.save_fail', { err: err.message || 'failed' }), { error: true });
      } finally {
        state.cursorBusy = false;
        renderCursorWorkshop();
      }
    }

    function wireEvents() {
      document.querySelectorAll('#cursor-style-grid [data-cursor-style]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const val = btn.dataset.cursorStyle;
          if (!val || state.cursorConfig?.style === val) return;
          void mutateCursorConfig({ style: val });
        });
      });
      document.querySelectorAll('#cursor-timing-segmented [data-cursor-timing]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const val = btn.dataset.cursorTiming;
          if (!val || state.cursorConfig?.timing === val) return;
          void mutateCursorConfig({ timing: val });
        });
      });
      document.querySelectorAll('#cursor-effects-list [data-cursor-effect]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const eff = btn.dataset.cursorEffect;
          const val = btn.dataset.effectVal;
          if (!eff || !val || state.cursorConfig?.effects?.[eff] === val) return;
          void mutateCursorConfig({ effects: { [eff]: val } });
        });
      });
      document.querySelectorAll('#cursor-badges-segmented [data-cursor-badges]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const val = btn.dataset.cursorBadges;
          if (!val || state.cursorConfig?.badges === val) return;
          void mutateCursorConfig({ badges: val });
        });
      });
      document.querySelectorAll('#cursor-rotate-segmented [data-cursor-rotate]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const val = btn.dataset.cursorRotate;
          if (!val || state.cursorConfig?.rotate === val) return;
          void mutateCursorConfig({ rotate: val });
        });
      });
      document.querySelectorAll('#cursor-float-segmented [data-cursor-float]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const val = btn.dataset.cursorFloat;
          if (!val || state.cursorConfig?.float === val) return;
          void mutateCursorConfig({ float: val });
        });
      });
      document.querySelectorAll('#cursor-halo-segmented [data-cursor-halo]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const val = btn.dataset.cursorHalo;
          if (!val || state.cursorConfig?.halo === val) return;
          void mutateCursorConfig({ halo: val });
        });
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

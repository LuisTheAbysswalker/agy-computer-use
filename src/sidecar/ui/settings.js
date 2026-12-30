// Controller for AGY Computer Use Full-Width Settings & Diagnostics page (`src/sidecar/ui/settings.js`).
// Classic non-module IIFE (zero ES module imports) so it runs seamlessly inside Antigravity plugin:// iframes.
(function () {
  const BOOT = window.__AGY_CU_BOOT__ || {};
  const PARAMS = new URLSearchParams(window.location.search);
  const IS_EMBEDDED_HOST = PARAMS.get('embed') === 'host';
  const SHARED = window.AgyCuShared;
  const I18N = window.AgyCuI18n;
  const t = (key, vars) => (I18N ? I18N.t(key, vars) : key);

  const TOKEN = SHARED.readAndScrubToken(BOOT);
  const apiFetch = SHARED.createApiFetch(TOKEN);

  const TAB_KEYS = ['overview', 'preview', 'mcp', 'host'];
  const TAB_STORAGE_KEY = 'agy-cu-settings-tab';

  const state = {
    tab: 'overview',
    settings: null,
    defaults: null,
    toolsCatalog: [],
    packedCatalog: [],
    profileSets: {
      desktop: [],
      'desktop+browser': [],
      packed: [],
      'packed+browser': [],
      minimal: [],
    },
    diagnostics: null,
    updateInfo: null,
    updateBusy: false,
    updateError: '',
    updateNotice: '',
    searchQuery: '',
    toolFilter: 'all',
    selectedToolName: '',
    resetArmed: false,
    resetTimer: null,
    permsCollapsed: false,
    permsUserToggled: false,
    driverCollapsed: true,
    driverUserToggled: false,
    opsCollapsed: true,
    cursorCollapsed: true,
    coopCollapsed: false,
    refreshBusy: false,
    // Section III #11: Driver Runtime Cockpit & Virtual Cursor Workshop
    driverStatus: null,
    driverLoading: true,
    driverError: '',
    driverChannelBusy: false,
    driverUpdateArmed: false,
    driverUpdateArmTimer: null,
    driverUpdateBusy: false,
    driverTestBusy: false,
    driverTestResult: null,
    driverDiagnoseBusy: false,
    driverDiagnoseText: '',
    driverGrantsBusy: false,
    driverDoctorFixBusy: false,
    cursorBusy: false,
    cursorConfig: null,
    cursorThemes: [],
  };

  const $ = (id) => document.getElementById(id);

  const toastCtrl = SHARED.createToastController({
    getEl: () => $('toast'),
    defaultMs: 2200,
    errorMs: 2800,
  });
  let saveBadgeTimer = null;

  function showToast(msg, opts) {
    toastCtrl.show(msg, opts);
  }

  function flashSaved(label) {
    const badge = $('save-badge');
    if (!badge) return;
    badge.textContent = label || t('common.save_badge');
    badge.classList.remove('hidden');
    clearTimeout(saveBadgeTimer);
    saveBadgeTimer = setTimeout(() => badge.classList.add('hidden'), 1800);
  }

  function updateSectionHeader() {
    document.title = t('settings.page_title');
  }

  function switchTab(nextTab, { preserveScroll = false, persist = true } = {}) {
    if (!TAB_KEYS.includes(nextTab)) return;
    const changed = state.tab !== nextTab;
    state.tab = nextTab;
    document.querySelectorAll('.nav-item').forEach((btn) => {
      const active = btn.dataset.tab === nextTab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('hidden', panel.id !== `tab-${nextTab}`);
    });
    if (persist) {
      try {
        window.sessionStorage?.setItem(TAB_STORAGE_KEY, nextTab);
      } catch {
        // Ignore storage restrictions.
      }
    }
    if (changed && !preserveScroll) {
      const scrollEl = $('main-scroll');
      if (scrollEl) scrollEl.scrollTop = 0;
    }
    updateSectionHeader();
  }

  function pulseHighlight(el) {
    if (!el) return;
    el.classList.remove('row-highlight');
    void el.offsetWidth;
    el.classList.add('row-highlight');
    setTimeout(() => el.classList.remove('row-highlight'), 1800);
  }

  function syncCollapsibleCard(cardId, btnId, labelId, collapsed, expandKey = 'common.expand', collapseKey = 'common.collapse') {
    const card = $(cardId);
    const toggleBtn = $(btnId);
    const toggleLabel = $(labelId);
    if (!card) return;
    card.classList.toggle('is-collapsed', Boolean(collapsed));
    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    if (toggleLabel) {
      toggleLabel.textContent = collapsed ? t(expandKey) : t(collapseKey);
    }
  }

  function renderPermissionsCollapse() {
    syncCollapsibleCard(
      'card-permissions',
      'btn-perm-toggle',
      'btn-perm-toggle-label',
      state.permsCollapsed,
      'perm.summary.expand',
      'perm.summary.collapse',
    );
  }

  function renderCollapsibleCards() {
    renderPermissionsCollapse();
    syncCollapsibleCard('card-driver-cockpit', 'btn-driver-toggle', 'btn-driver-toggle-label', state.driverCollapsed);
    syncCollapsibleCard('card-ops', 'btn-ops-toggle', 'btn-ops-toggle-label', state.opsCollapsed);
    syncCollapsibleCard('card-cursor-workshop', 'btn-cursor-toggle', 'btn-cursor-toggle-label', state.cursorCollapsed);
    syncCollapsibleCard('card-coop-guardrails', 'btn-coop-toggle', 'btn-coop-toggle-label', state.coopCollapsed);
  }

  const toolsCtrl = window.AgyCuSettingsTools.createSettingsToolsController({
    state,
    $,
    t,
    I18N,
    SHARED,
    savePatch,
  });
  state.profileSets = toolsCtrl.normalizeProfileSets({});

  const cursorCtrl = window.AgyCuSettingsCursor.createSettingsCursorController({
    state,
    $,
    t,
    SHARED,
    apiFetch,
    showToast,
    flashSaved,
  });

  const driverCtrl = window.AgyCuSettingsDriver.createSettingsDriverController({
    state,
    $,
    t,
    SHARED,
    apiFetch,
    showToast,
    flashSaved,
    syncCollapsibleCard,
    loadDiagnostics,
    renderDiagnostics: () => diagnosticsCtrl.renderDiagnostics(),
    cursorCtrl,
    renderToolsSection: () => toolsCtrl.renderToolsSection(),
    renderPackedGuideBanner: () => toolsCtrl.renderPackedGuideBanner(),
  });

  const diagnosticsCtrl = window.AgyCuSettingsDiagnostics.createSettingsDiagnosticsController({
    state,
    BOOT,
    IS_EMBEDDED_HOST,
    fallbackVersion: '0.8.0',
    $,
    t,
    SHARED,
    apiFetch,
    showToast,
    flashSaved,
    savePatch,
    switchTab,
    renderPermissionsCollapse,
    isPackedProfile: (profile) => toolsCtrl.isPackedProfile(profile),
    renderPerfSparkline: (cs, healthMeta) => toolsCtrl.renderPerfSparkline(cs, healthMeta),
    loadAll,
  });

  function renderLangControls(langPref) {
    const pref = langPref || 'auto';
    document.querySelectorAll('#header-lang-switch .lang-pill').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.lang === pref);
    });
  }

  function renderSettingsControls() {
    if (!state.settings) return;
    const s = state.settings;
    I18N?.setLang(s.language || 'auto');
    renderLangControls(s.language || 'auto');

    const autoPip = Boolean(s.autoPip);
    if ($('toggle-auto-pip-overview')) $('toggle-auto-pip-overview').checked = autoPip;
    if ($('set-auto-pip')) $('set-auto-pip').checked = autoPip;
    if ($('set-pip-only-host')) $('set-pip-only-host').checked = s.pipOnlyWhenHostActive !== false;
    if ($('set-pip-virtual-cursor')) $('set-pip-virtual-cursor').checked = s.pipVirtualCursor !== false;
    if ($('pip-hero-badge')) {
      $('pip-hero-badge').textContent = autoPip ? 'ON' : 'OFF';
      $('pip-hero-badge').classList.toggle('off', !autoPip);
    }
    if ($('set-pip-corner')) $('set-pip-corner').value = s.pipCorner || 'top-left';
    if ($('set-pip-size')) $('set-pip-size').value = s.pipSize || 'medium';
    if ($('set-pip-autohide')) {
      const val = String(s.pipAutoHideSec ?? 8);
      const sel = $('set-pip-autohide');
      if ([...sel.options].some((o) => o.value === val)) sel.value = val;
    }

    const fpsSel = $('set-fps');
    if (fpsSel) {
      const targetVal = s.defaultFps === 'auto' || Number(s.defaultFps) === 0 ? 'auto' : String(s.defaultFps);
      if ([...fpsSel.options].some((o) => o.value === targetVal)) {
        fpsSel.value = targetVal;
      } else {
        fpsSel.value = 'auto';
      }
    }
    $('set-format').value = s.streamFormat;
    if ($('set-recording-codec')) {
      $('set-recording-codec').value = s.recordingCodec === 'hevc' ? 'hevc' : 'h264';
    }
    $('set-quality').value = String(s.jpegQuality);
    $('set-quality-val').textContent = String(s.jpegQuality);
    const isPng = s.streamFormat === 'png';
    $('set-quality').disabled = isPng;
    $('row-jpeg-quality')?.classList.toggle('row-disabled', isPng);
    if ($('set-quality-desc')) {
      $('set-quality-desc').textContent = isPng ? t('stream.quality.png_hint') : t('stream.quality.desc');
    }
    $('set-compact-dim').value = String(s.compactDimension);
    $('set-expanded-dim').value = String(s.expandedDimension);
    $('set-autofollow').checked = Boolean(s.autoFollow);
    if ($('set-capture-timeout-ms')) {
      const capTimeout = Math.max(500, Math.min(30000, Math.round(Number(s.captureTimeoutMs ?? 5000) || 5000)));
      $('set-capture-timeout-ms').value = String(capTimeout);
    }

    const fgPolicy = ['background', 'allow-foreground', 'foreground'].includes(s.mcpForegroundPolicy)
      ? s.mcpForegroundPolicy
      : 'background';
    document.querySelectorAll('#set-mcp-fg-policy [data-fg-policy]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.fgPolicy === fgPolicy);
    });
    if ($('set-mcp-text-only')) {
      $('set-mcp-text-only').checked = Boolean(s.mcpTextOnly);
    }

    const presetVal = `${s.virtualDisplayWidth}x${s.virtualDisplayHeight}`;
    const presetSelect = $('set-vdisp-preset');
    if ([...presetSelect.options].some((o) => o.value === presetVal)) {
      presetSelect.value = presetVal;
    }
    $('set-vdisp-name').value = s.virtualDisplayName || 'Agent Desktop';
    $('set-left-sidebar').checked = Boolean(s.leftSidebarEntry);
    $('set-driver-path').value = s.customDriverPath || '';
    const autoCheck = s.autoCheckUpdates !== false;
    if ($('set-auto-check-updates')) $('set-auto-check-updates').checked = autoCheck;
    if ($('set-auto-install-updates')) $('set-auto-install-updates').checked = Boolean(s.autoInstallUpdates);
    if ($('row-auto-install-updates')) $('row-auto-install-updates').classList.toggle('hidden', !autoCheck);

    // v0.4.0 Coop & Safety Guardrails controls
    const doubleEsc = s.doubleEscPause !== false;
    const mouseOverride = s.humanOverrideOnMouseMove === true;
    const annotateOnAction = Boolean(s.annotateOnAction);
    const guardrailsEnabled = s.guardrailsEnabled !== false;
    const timeoutSec = Math.max(5, Math.min(60, Math.round(Number(s.guardrailsTimeoutSec ?? 20) || 20)));
    const protectedApps = Array.isArray(s.guardrailsProtectedApps)
      ? s.guardrailsProtectedApps
      : ['1Password', 'Keychain Access', 'System Settings', 'Bitwarden'];

    if ($('set-double-esc-pause')) $('set-double-esc-pause').checked = doubleEsc;
    if ($('set-human-override-mouse')) $('set-human-override-mouse').checked = mouseOverride;
    if ($('set-annotate-on-action')) $('set-annotate-on-action').checked = annotateOnAction;
    if ($('set-guardrails-enabled')) $('set-guardrails-enabled').checked = guardrailsEnabled;
    if ($('set-guardrails-timeout')) {
      $('set-guardrails-timeout').value = String(timeoutSec);
      $('set-guardrails-timeout').disabled = !guardrailsEnabled;
    }
    $('row-guardrails-timeout')?.classList.toggle('row-disabled', !guardrailsEnabled);
    if ($('set-guardrails-apps')) {
      $('set-guardrails-apps').value = protectedApps.join('\n');
    }
    if ($('guardrails-apps-count')) {
      $('guardrails-apps-count').textContent = t('settings.coop.apps_count', { count: protectedApps.length });
    }
    const sensitiveKeywords = Array.isArray(s.guardrailsSensitiveKeywords) ? s.guardrailsSensitiveKeywords : [];
    if ($('set-guardrails-keywords')) {
      $('set-guardrails-keywords').value = sensitiveKeywords.join(', ');
      $('set-guardrails-keywords').disabled = !guardrailsEnabled;
    }
    if ($('guardrails-keywords-count')) {
      $('guardrails-keywords-count').textContent = t('settings.coop.keywords_count', { count: sensitiveKeywords.length });
    }
    if ($('btn-save-guardrails-keywords')) {
      $('btn-save-guardrails-keywords').disabled = !guardrailsEnabled;
    }
    $('row-guardrails-keywords')?.classList.toggle('row-disabled', !guardrailsEnabled);

    const guardedToolsSet = new Set(
      Array.isArray(s.guardrailsGuardedTools) ? s.guardrailsGuardedTools : ['kill_app', 'replay_trajectory'],
    );
    document.querySelectorAll('#guardrails-tools-grid input[data-guardrail-tool]').forEach((cb) => {
      cb.checked = guardedToolsSet.has(cb.dataset.guardrailTool);
      cb.disabled = !guardrailsEnabled;
    });
    $('row-guardrails-tools')?.classList.toggle('row-disabled', !guardrailsEnabled);
    const watchdogEnabled = s.watchdogEnabled !== false;
    const watchdogStallSec = Math.max(10, Math.min(120, Math.round(Number(s.watchdogStallSec ?? 25) || 25)));
    if ($('set-watchdog-enabled')) $('set-watchdog-enabled').checked = watchdogEnabled;
    if ($('set-watchdog-stall-sec')) {
      $('set-watchdog-stall-sec').value = String(watchdogStallSec);
      $('set-watchdog-stall-sec').disabled = !watchdogEnabled;
    }
    $('row-watchdog-stall')?.classList.toggle('row-disabled', !watchdogEnabled);
    const coopPill = $('coop-status-pill');
    if (coopPill) {
      coopPill.textContent = guardrailsEnabled
        ? t('settings.coop.status_on', { sec: timeoutSec })
        : t('settings.coop.status_off');
      coopPill.className = `status-pill ${guardrailsEnabled ? 'ok' : ''}`;
    }

    $('kpi-profile').textContent = s.toolProfile;

    diagnosticsCtrl.renderDoubleEscMonitorHint();
    updateSectionHeader();
    toolsCtrl.renderToolsSection();
  }

  async function loadDiagnostics({ force = false } = {}) {
    try {
      const diagUrl = force ? '/api/diagnostics?force=1' : '/api/diagnostics';
      const diagRes = await apiFetch(diagUrl);
      const diagData = await diagRes.json().catch(() => ({}));
      if (diagRes.ok && diagData?.ok) {
        state.diagnostics = diagData;
        diagnosticsCtrl.renderDiagnostics();
        driverCtrl.renderDriverCockpit();
        cursorCtrl.renderCursorWorkshop();
      }
    } catch {
      // Non-fatal: keep existing diagnostics snapshot.
    }
  }

  async function loadAll({ force = false, awaitDriver = false } = {}) {
    const driverPromise = driverCtrl.loadDriverStatus({ force, silent: true });
    try {
      const diagUrl = force ? '/api/diagnostics?force=1' : '/api/diagnostics';
      const [setRes, diagRes] = await Promise.all([apiFetch('/api/settings'), apiFetch(diagUrl)]);
      const setData = await setRes.json().catch(() => ({}));
      const diagData = await diagRes.json().catch(() => ({}));

      if (setRes.ok && setData?.ok) {
        if (typeof setData.hostLanguage === 'string' && setData.hostLanguage) {
          I18N?.setHostLang(setData.hostLanguage);
        }
        state.settings = setData.settings;
        state.defaults = setData.defaults;
        state.toolsCatalog = setData.toolsCatalog || [];
        state.packedCatalog = Array.isArray(setData.packedCatalog) ? setData.packedCatalog : [];
        state.profileSets = toolsCtrl.normalizeProfileSets(setData.profileSets);
        renderSettingsControls();
      }
      if (diagRes.ok && diagData?.ok) {
        state.diagnostics = diagData;
        diagnosticsCtrl.renderDiagnostics();
        driverCtrl.renderDriverCockpit();
      }
    } catch (err) {
      showToast(t('toast.load_failed', { err: err.message }), { error: true });
    }
    if (awaitDriver || force) {
      await driverPromise;
    } else {
      void driverPromise.catch(() => {});
    }
  }

  async function savePatch(patch, toastMsg = '') {
    try {
      const res = await apiFetch('/api/settings', {
        method: 'POST',
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) throw new Error(data?.error || 'save_failed');
      state.settings = data.settings;
      if (data.pip && state.diagnostics) {
        state.diagnostics.pip = data.pip;
      }
      renderSettingsControls();
      diagnosticsCtrl.renderDiagnostics();
      flashSaved();
      if (toastMsg) showToast(toastMsg);
      if ('leftSidebarEntry' in patch || 'customDriverPath' in patch || 'toolProfile' in patch) {
        const diagRes = await apiFetch('/api/diagnostics');
        const diagData = await diagRes.json().catch(() => ({}));
        if (diagRes.ok && diagData?.ok) {
          state.diagnostics = diagData;
          diagnosticsCtrl.renderDiagnostics();
        }
        if ('customDriverPath' in patch) {
          await driverCtrl.loadDriverStatus({ force: true, silent: true });
        }
      }
    } catch (err) {
      renderSettingsControls();
      showToast(t('toast.save_failed', { err: err.message }), { error: true });
    }
  }

  function closeHostOverlay() {
    if (IS_EMBEDDED_HOST) {
      window.parent?.postMessage({ type: 'agy-cu-close-settings' }, '*');
    } else {
      window.close();
    }
  }

  function wireEvents() {
    // Subtle sticky header divider when scrolled
    const scrollEl = $('main-scroll');
    const headerWrap = $('page-header-wrap');
    if (scrollEl && headerWrap) {
      scrollEl.addEventListener('scroll', () => {
        headerWrap.dataset.scrolled = scrollEl.scrollTop > 4 ? '1' : '0';
      }, { passive: true });
    }

    if (IS_EMBEDDED_HOST) {
      $('btn-close-header')?.classList.remove('hidden');
      $('btn-close-header')?.addEventListener('click', closeHostOverlay);
    }

    // Keyboard shortcuts: Esc (modal -> clear search -> blur -> close host), Cmd/Ctrl+1..4 tabs, '/' MCP search
    window.addEventListener('keydown', (ev) => {
      const activeEl = document.activeElement;
      const activeTag = activeEl?.tagName;
      const isTyping = activeTag === 'INPUT' || activeTag === 'SELECT' || activeTag === 'TEXTAREA' || activeEl?.isContentEditable;

      if ((ev.metaKey || ev.ctrlKey) && !ev.altKey && !ev.shiftKey && ['1', '2', '3', '4'].includes(ev.key)) {
        const idx = Number(ev.key) - 1;
        if (TAB_KEYS[idx]) {
          ev.preventDefault();
          switchTab(TAB_KEYS[idx]);
          return;
        }
      }

      if (ev.key === '/' && !ev.metaKey && !ev.ctrlKey && !ev.altKey && !isTyping && state.tab === 'mcp') {
        const searchEl = $('tool-search');
        if (searchEl) {
          ev.preventDefault();
          searchEl.focus();
          return;
        }
      }

      if (ev.key !== 'Escape') return;
      if (state.selectedToolName) {
        toolsCtrl.closeToolModal();
        return;
      }
      if (activeEl && activeEl.id === 'tool-search' && activeEl.value) {
        activeEl.value = '';
        state.searchQuery = '';
        toolsCtrl.renderToolsSection();
        return;
      }
      if (IS_EMBEDDED_HOST) {
        if (isTyping) {
          activeEl.blur();
          return;
        }
        closeHostOverlay();
      }
    });

    toolsCtrl.wireEvents();
    cursorCtrl.wireEvents();
    driverCtrl.wireEvents();
    diagnosticsCtrl.wireEvents();

    $('btn-open-aux')?.addEventListener('click', () => {
      if (IS_EMBEDDED_HOST) {
        window.parent?.postMessage({ type: 'agy-cu-open-aux-pane' }, '*');
      } else {
        window.location.href = `/?token=${encodeURIComponent(TOKEN)}`;
      }
    });

    window.addEventListener('message', (ev) => {
      if (!ev.data || typeof ev.data !== 'object') return;
      if (ev.source && ev.source !== window.parent && ev.source !== window) return;
      if (ev.data.type === 'agy-cu-open-aux-result' && ev.data.opened === false) {
        showToast(t('toast.aux_unavailable'));
      } else if (ev.data.type === 'agy-cu-host-context' && typeof ev.data.conversationId === 'string') {
        void apiFetch('/api/host/context', {
          method: 'POST',
          body: JSON.stringify({ conversationId: ev.data.conversationId }),
        }).catch(() => {});
      } else if (ev.data.type === 'agy-cu-focus-update') {
        diagnosticsCtrl.focusUpdateSection();
      }
    });

    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    const onSelectLanguage = (langPref) => {
      I18N?.setLang(langPref);
      renderLangControls(langPref);
      savePatch({ language: langPref }, t('toast.lang_updated'));
    };

    document.querySelectorAll('#header-lang-switch .lang-pill').forEach((btn) => {
      btn.addEventListener('click', () => onSelectLanguage(btn.dataset.lang));
    });

    $('btn-refresh-diag')?.addEventListener('click', async () => {
      const btn = $('btn-refresh-diag');
      if (state.refreshBusy) return;
      state.refreshBusy = true;
      if (btn) {
        btn.disabled = true;
        btn.classList.add('is-spinning');
      }
      try {
        await loadAll({ force: true, awaitDriver: true });
        showToast(t('toast.refreshed'));
      } finally {
        state.refreshBusy = false;
        if (btn) {
          btn.disabled = false;
          btn.classList.remove('is-spinning');
        }
      }
    });

    $('btn-perm-toggle')?.addEventListener('click', () => {
      state.permsUserToggled = true;
      state.permsCollapsed = !state.permsCollapsed;
      renderPermissionsCollapse();
    });

    $('btn-driver-toggle')?.addEventListener('click', () => {
      state.driverUserToggled = true;
      state.driverCollapsed = !state.driverCollapsed;
      syncCollapsibleCard('card-driver-cockpit', 'btn-driver-toggle', 'btn-driver-toggle-label', state.driverCollapsed);
    });

    $('btn-ops-toggle')?.addEventListener('click', () => {
      state.opsCollapsed = !state.opsCollapsed;
      syncCollapsibleCard('card-ops', 'btn-ops-toggle', 'btn-ops-toggle-label', state.opsCollapsed);
    });

    $('btn-cursor-toggle')?.addEventListener('click', () => {
      state.cursorCollapsed = !state.cursorCollapsed;
      syncCollapsibleCard('card-cursor-workshop', 'btn-cursor-toggle', 'btn-cursor-toggle-label', state.cursorCollapsed);
    });

    $('btn-coop-toggle')?.addEventListener('click', () => {
      state.coopCollapsed = !state.coopCollapsed;
      syncCollapsibleCard('card-coop-guardrails', 'btn-coop-toggle', 'btn-coop-toggle-label', state.coopCollapsed);
    });

    // Clickable KPI quick-jump cards
    const handleKpiJump = (target) => {
      if (!target) return;
      if (target === 'mcp') {
        switchTab('mcp');
      } else if (target === 'preview') {
        switchTab('preview');
      } else if (target === 'overview:perms') {
        switchTab('overview', { preserveScroll: true });
        const permCard = $('card-permissions');
        if (permCard && !permCard.classList.contains('hidden')) {
          if (state.permsCollapsed) {
            state.permsUserToggled = true;
            state.permsCollapsed = false;
            renderPermissionsCollapse();
          }
          permCard.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
          pulseHighlight(permCard);
        }
      } else if (target === 'host:driver') {
        if (state.diagnostics?.bridge?.binaryFound) {
          switchTab('overview', { preserveScroll: true });
          const cockpit = $('card-driver-cockpit');
          if (state.driverCollapsed) {
            state.driverUserToggled = true;
            state.driverCollapsed = false;
            syncCollapsibleCard('card-driver-cockpit', 'btn-driver-toggle', 'btn-driver-toggle-label', false);
          }
          cockpit?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
          pulseHighlight(cockpit);
        } else {
          switchTab('host', { preserveScroll: true });
          const pathRow = $('row-driver-path');
          pathRow?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
          pulseHighlight(pathRow);
        }
      }
    };
    document.querySelectorAll('[data-kpi-jump]').forEach((card) => {
      card.addEventListener('click', () => handleKpiJump(card.dataset.kpiJump));
      card.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          handleKpiJump(card.dataset.kpiJump);
        }
      });
    });

    async function triggerPipShow() {
      try {
        const res = await apiFetch('/api/pip/show', {
          method: 'POST',
          body: JSON.stringify({ manual: true }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok || !data?.shown) {
          throw new Error(data?.error || data?.reason || `HTTP ${res.status}`);
        }
        if (data.mode === 'aux-pane-fallback') {
          showToast(t('toast.pip_fallback_aux'));
          if (IS_EMBEDDED_HOST) closeHostOverlay();
        } else if (data.mode === 'fallback-popout') {
          showToast(t('toast.pip_fallback_popout'));
        } else {
          showToast(t('toast.pip_shown'));
        }
        if (data.pip && state.diagnostics) {
          state.diagnostics.pip = data.pip;
          diagnosticsCtrl.renderDiagnostics();
        }
      } catch (err) {
        showToast(t('toast.pip_show_failed', { err: err.message }), { error: true });
      }
    }

    async function triggerPipHide() {
      try {
        const res = await apiFetch('/api/pip/hide', {
          method: 'POST',
          body: JSON.stringify({ userDismissed: true }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data?.ok === false) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        showToast(t('toast.pip_hidden'));
        if (data.pip && state.diagnostics) {
          state.diagnostics.pip = data.pip;
          diagnosticsCtrl.renderDiagnostics();
        }
      } catch (err) {
        showToast(t('toast.pip_hide_failed', { err: err.message }), { error: true });
      }
    }

    $('btn-overview-pip-test')?.addEventListener('click', triggerPipShow);
    $('btn-overview-pip-hide')?.addEventListener('click', triggerPipHide);
    $('btn-pip-test')?.addEventListener('click', triggerPipShow);
    $('btn-pip-hide')?.addEventListener('click', triggerPipHide);

    const onAutoPipChange = (ev) => {
      savePatch(
        { autoPip: ev.target.checked },
        ev.target.checked ? t('toast.auto_pip_on') : t('toast.auto_pip_off'),
      );
    };
    $('toggle-auto-pip-overview')?.addEventListener('change', onAutoPipChange);
    $('set-auto-pip')?.addEventListener('change', onAutoPipChange);
    $('set-pip-only-host')?.addEventListener('change', (ev) => {
      savePatch({ pipOnlyWhenHostActive: ev.target.checked });
    });
    $('set-pip-virtual-cursor')?.addEventListener('change', (ev) => {
      savePatch({ pipVirtualCursor: ev.target.checked });
    });
    $('set-pip-corner')?.addEventListener('change', (ev) => {
      savePatch({ pipCorner: ev.target.value }, t('toast.pip_corner_updated'));
    });
    $('set-pip-size')?.addEventListener('change', (ev) => {
      savePatch({ pipSize: ev.target.value }, t('toast.pip_size_updated'));
    });
    $('set-pip-autohide')?.addEventListener('change', (ev) => {
      savePatch({ pipAutoHideSec: Number(ev.target.value) });
    });

    // v0.4.0 Coop & Safety Guardrails settings listeners
    $('set-double-esc-pause')?.addEventListener('change', (ev) => {
      savePatch({ doubleEscPause: Boolean(ev.target.checked) });
    });
    $('set-human-override-mouse')?.addEventListener('change', (ev) => {
      savePatch({ humanOverrideOnMouseMove: Boolean(ev.target.checked) });
    });
    $('set-annotate-on-action')?.addEventListener('change', (ev) => {
      savePatch({ annotateOnAction: Boolean(ev.target.checked) });
    });
    $('set-guardrails-enabled')?.addEventListener('change', (ev) => {
      savePatch({ guardrailsEnabled: Boolean(ev.target.checked) });
    });
    $('set-guardrails-timeout')?.addEventListener('change', (ev) => {
      const raw = Number(ev.target.value);
      if (!Number.isFinite(raw)) {
        renderSettingsControls();
        showToast(t('settings.coop.apps_invalid'), { error: true });
        return;
      }
      const clamped = Math.max(5, Math.min(60, Math.round(raw)));
      ev.target.value = String(clamped);
      savePatch({ guardrailsTimeoutSec: clamped });
    });
    const saveProtectedApps = () => {
      const ta = $('set-guardrails-apps');
      if (!ta) return;
      const list =
        typeof SHARED?.parseProtectedAppsInput === 'function'
          ? SHARED.parseProtectedAppsInput(ta.value)
          : String(ta.value || '')
              .split(/[\n,;]+/)
              .map((x) => x.trim())
              .filter(Boolean)
              .slice(0, 32);
      savePatch({ guardrailsProtectedApps: list }, t('settings.coop.apps_saved', { count: list.length }));
    };
    $('btn-save-guardrails-apps')?.addEventListener('click', saveProtectedApps);
    const saveSensitiveKeywords = () => {
      const ta = $('set-guardrails-keywords');
      if (!ta) return;
      const list =
        typeof SHARED?.parseProtectedAppsInput === 'function'
          ? SHARED.parseProtectedAppsInput(ta.value)
          : String(ta.value || '')
              .split(/[\n,;]+/)
              .map((x) => x.trim())
              .filter(Boolean)
              .slice(0, 32);
      savePatch({ guardrailsSensitiveKeywords: list }, t('settings.coop.keywords_saved', { count: list.length }));
    };
    $('btn-save-guardrails-keywords')?.addEventListener('click', saveSensitiveKeywords);
    document.querySelectorAll('#guardrails-tools-grid input[data-guardrail-tool]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const checked = [];
        document.querySelectorAll('#guardrails-tools-grid input[data-guardrail-tool]').forEach((elCb) => {
          if (elCb.checked && elCb.dataset.guardrailTool) {
            checked.push(elCb.dataset.guardrailTool);
          }
        });
        savePatch({ guardrailsGuardedTools: checked });
      });
    });
    $('set-watchdog-enabled')?.addEventListener('change', (ev) => {
      savePatch({ watchdogEnabled: Boolean(ev.target.checked) });
    });
    $('set-watchdog-stall-sec')?.addEventListener('change', (ev) => {
      const raw = Number(ev.target.value);
      if (!Number.isFinite(raw)) {
        renderSettingsControls();
        showToast(t('settings.coop.watchdog_stall_invalid'), { error: true });
        return;
      }
      const clamped = Math.max(10, Math.min(120, Math.round(raw)));
      ev.target.value = String(clamped);
      savePatch({ watchdogStallSec: clamped });
    });

    $('set-fps')?.addEventListener('change', (ev) => {
      const v = ev.target.value;
      savePatch({ defaultFps: v === 'auto' ? 'auto' : Number(v) });
    });
    $('set-format')?.addEventListener('change', (ev) => {
      savePatch({ streamFormat: ev.target.value });
    });
    $('set-recording-codec')?.addEventListener('change', (ev) => {
      savePatch({ recordingCodec: ev.target.value });
    });
    $('set-quality')?.addEventListener('input', (ev) => {
      $('set-quality-val').textContent = ev.target.value;
    });
    $('set-quality')?.addEventListener('change', (ev) => {
      savePatch({ jpegQuality: Number(ev.target.value) });
    });
    $('set-compact-dim')?.addEventListener('change', (ev) => {
      savePatch({ compactDimension: Number(ev.target.value) });
    });
    $('set-expanded-dim')?.addEventListener('change', (ev) => {
      savePatch({ expandedDimension: Number(ev.target.value) });
    });
    $('set-autofollow')?.addEventListener('change', (ev) => {
      savePatch({ autoFollow: ev.target.checked });
    });
    $('set-capture-timeout-ms')?.addEventListener('change', (ev) => {
      const raw = Number(ev.target.value);
      if (!Number.isFinite(raw)) {
        renderSettingsControls();
        return;
      }
      const clamped = Math.max(500, Math.min(30000, Math.round(raw)));
      ev.target.value = String(clamped);
      savePatch({ captureTimeoutMs: clamped });
    });
    document.querySelectorAll('#set-mcp-fg-policy [data-fg-policy]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.dataset.fgPolicy;
        if (!val || state.settings?.mcpForegroundPolicy === val) return;
        savePatch({ mcpForegroundPolicy: val });
      });
    });
    $('set-mcp-text-only')?.addEventListener('change', (ev) => {
      savePatch({ mcpTextOnly: Boolean(ev.target.checked) });
    });

    $('set-vdisp-preset')?.addEventListener('change', (ev) => {
      const [w, h] = String(ev.target.value).split('x').map(Number);
      if (w && h) savePatch({ virtualDisplayWidth: w, virtualDisplayHeight: h });
    });
    $('set-vdisp-name')?.addEventListener('change', (ev) => {
      savePatch({ virtualDisplayName: ev.target.value });
    });
    $('set-left-sidebar')?.addEventListener('change', (ev) => {
      savePatch(
        { leftSidebarEntry: ev.target.checked },
        ev.target.checked ? t('toast.sidebar_on') : t('toast.sidebar_off'),
      );
    });
    $('btn-save-path')?.addEventListener('click', () => {
      savePatch({ customDriverPath: $('set-driver-path').value }, t('toast.driver_applied'));
    });

    $('btn-export-settings')?.addEventListener('click', () => {
      if (!state.settings) return;
      const blob = new Blob([`${JSON.stringify(state.settings, null, 2)}\n`], {
        type: 'application/json;charset=utf-8',
      });
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = `agy-computer-use-settings-v${BOOT.version || '0.8.0'}.json`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 5_000);
      showToast(t('toast.export_done'));
    });

    $('btn-import-settings')?.addEventListener('click', () => {
      $('input-import-settings')?.click();
    });

    $('input-import-settings')?.addEventListener('change', async (ev) => {
      const file = ev.target.files?.[0];
      ev.target.value = '';
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('invalid');
        }
        const candidate =
          parsed.settings && typeof parsed.settings === 'object' && !Array.isArray(parsed.settings)
            ? parsed.settings
            : parsed;
        const allowedKeys = new Set(Object.keys(state.defaults || state.settings || {}));
        allowedKeys.delete('schemaVersion');
        const recognized = Object.keys(candidate).filter((k) => allowedKeys.has(k));
        if (recognized.length === 0) {
          throw new Error('no_recognized_keys');
        }
        await savePatch(candidate, t('toast.import_done'));
      } catch {
        showToast(t('toast.import_invalid'), { error: true });
      }
    });

    $('btn-reset-all')?.addEventListener('click', async () => {
      const btn = $('btn-reset-all');
      if (!state.resetArmed) {
        state.resetArmed = true;
        btn?.classList.add('armed');
        if (btn) btn.textContent = t('host.reset.confirm');
        clearTimeout(state.resetTimer);
        state.resetTimer = setTimeout(() => {
          state.resetArmed = false;
          btn?.classList.remove('armed');
          if (btn) btn.textContent = t('host.reset.btn');
        }, 4000);
        return;
      }
      clearTimeout(state.resetTimer);
      state.resetArmed = false;
      btn?.classList.remove('armed');
      if (btn) btn.textContent = t('host.reset.btn');
      try {
        const res = await apiFetch('/api/settings/reset', { method: 'POST', body: '{}' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        state.settings = data.settings;
        renderSettingsControls();
        diagnosticsCtrl.renderDiagnostics();
        void driverCtrl.loadDriverStatus({ force: true, silent: true });
        void loadDiagnostics({ force: true });
        showToast(t('toast.reset_done'));
      } catch (err) {
        showToast(err.message, { error: true });
      }
    });
  }

  let renderingLang = false;
  I18N?.onChange(() => {
    if (renderingLang) return;
    renderingLang = true;
    try {
      updateSectionHeader();
      if (state.settings) {
        if ($('set-quality-desc')) {
          $('set-quality-desc').textContent =
            state.settings.streamFormat === 'png' ? t('stream.quality.png_hint') : t('stream.quality.desc');
        }
        const guardrailsOn = state.settings.guardrailsEnabled !== false;
        const timeoutSec = Math.max(5, Math.min(60, Math.round(Number(state.settings.guardrailsTimeoutSec ?? 20) || 20)));
        if ($('coop-status-pill')) {
          $('coop-status-pill').textContent = guardrailsOn
            ? t('settings.coop.status_on', { sec: timeoutSec })
            : t('settings.coop.status_off');
        }
        if ($('guardrails-apps-count') && Array.isArray(state.settings.guardrailsProtectedApps)) {
          $('guardrails-apps-count').textContent = t('settings.coop.apps_count', {
            count: state.settings.guardrailsProtectedApps.length,
          });
        }
        if ($('guardrails-keywords-count') && Array.isArray(state.settings.guardrailsSensitiveKeywords)) {
          $('guardrails-keywords-count').textContent = t('settings.coop.keywords_count', {
            count: state.settings.guardrailsSensitiveKeywords.length,
          });
        }
        toolsCtrl.renderToolsSection();
        toolsCtrl.renderPackedGuideBanner();
      }
      if (state.resetArmed && $('btn-reset-all')) {
        $('btn-reset-all').textContent = t('host.reset.confirm');
      }
      if (state.diagnostics) diagnosticsCtrl.renderDiagnostics();
      diagnosticsCtrl.renderDoubleEscMonitorHint();
      diagnosticsCtrl.renderUpdateState();
      driverCtrl.renderDriverCockpit();
      cursorCtrl.renderCursorWorkshop();
      renderCollapsibleCards();
    } finally {
      renderingLang = false;
    }
  });

  I18N?.applyDom();
  try {
    const savedTab = window.sessionStorage?.getItem(TAB_STORAGE_KEY);
    if (savedTab && TAB_KEYS.includes(savedTab)) {
      switchTab(savedTab, { preserveScroll: true, persist: false });
    }
  } catch {
    // Ignore storage restrictions.
  }
  updateSectionHeader();
  renderCollapsibleCards();
  wireEvents();
  if (IS_EMBEDDED_HOST) {
    try {
      window.parent?.postMessage(
        { type: 'agy-cu-settings-ready', version: String(BOOT.version || '') },
        '*',
      );
    } catch {
      // Ignore cross-frame messaging errors.
    }
  }
  loadAll().then(() => {
    if (state.settings?.autoCheckUpdates !== false) {
      void diagnosticsCtrl.runUpdateCheck({ force: false, silent: true });
    }
  });
})();

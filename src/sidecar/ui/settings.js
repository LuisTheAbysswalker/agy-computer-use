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
    renderToolsSection: () => toolsCtrl.renderToolsSection(),
    renderPackedGuideBanner: () => toolsCtrl.renderPackedGuideBanner(),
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

    renderDoubleEscMonitorHint();
    updateSectionHeader();
    toolsCtrl.renderToolsSection();
  }

  function renderDoubleEscMonitorHint() {
    const d = state.diagnostics;
    const s = state.settings;
    const globalMon =
      d?.pip?.globalMonitorAvailable !== undefined
        ? d.pip.globalMonitorAvailable
        : d?.coop?.globalMonitorAvailable;
    const shouldWarn = Boolean(
      d?.platform === 'darwin' &&
        globalMon === false &&
        s?.doubleEscPause !== false,
    );

    let hintEl = $('double-esc-monitor-hint');
    if (!hintEl && shouldWarn) {
      const toggle = $('set-double-esc-pause');
      const row = toggle?.closest?.('.row-item') || null;
      const rowInfo = row?.querySelector?.('.row-info') || null;
      const host = rowInfo || $('coop-guardrails-body') || $('card-coop-guardrails') || toggle?.parentNode || null;
      if (host && typeof document.createElement === 'function') {
        hintEl = document.createElement('div');
        hintEl.id = 'double-esc-monitor-hint';
        hintEl.className = 'driver-banner driver-banner-warn';
        hintEl.setAttribute('role', 'status');
        if (hintEl.style) {
          hintEl.style.margin = rowInfo ? '8px 0 0 0' : '8px 20px 4px';
          hintEl.style.padding = '8px 10px';
          hintEl.style.fontSize = '12px';
        }
        host.append(hintEl);
      }
    }
    if (!hintEl) return;
    hintEl.classList.toggle('hidden', !shouldWarn);
    if (shouldWarn) {
      hintEl.textContent = t('settings.coop.double_esc_monitor_warn');
    }
  }

  function renderDiagnostics() {
    const d = state.diagnostics;
    if (!d) return;

    const verText = `v${d.version || BOOT.version || '0.7.1'}`;
    if ($('nav-version')) $('nav-version').textContent = verText;
    if ($('about-version')) $('about-version').textContent = verText;

    // Driver KPI
    const drv = d.bridge || {};
    $('kpi-driver').textContent = drv.binaryFound
      ? drv.serverInfo?.version
        ? `v${drv.serverInfo.version}`
        : d.cliVersion || t('kpi.driver_installed')
      : t('kpi.driver_missing');
    $('kpi-driver-sub').textContent = drv.binaryPath || t('kpi.driver_not_found');
    if ($('kpi-driver-dot')) {
      $('kpi-driver-dot').className = `status-dot ${drv.binaryFound ? 'dot-ok' : 'dot-warn'}`;
    }

    // Permissions KPI + Quick-Jump Card
    const perms = d.permissions;
    const pip = d.pip || {};
    const permDot = $('kpi-perms-dot');
    const permCard = $('card-permissions');
    const setPermPill = (elId, stateKind, text) => {
      const el = $(elId);
      if (!el) return;
      el.textContent = text;
      el.className = `status-pill${stateKind ? ` ${stateKind}` : ''}`;
    };

    if (d.platform !== 'darwin') {
      $('kpi-perms').textContent = t('kpi.perms_not_needed');
      $('kpi-perms-sub').textContent = d.platform;
      if ($('btn-grant-perms')) $('btn-grant-perms').disabled = true;
      if (permCard) permCard.classList.add('hidden');
      if (permDot) permDot.className = 'status-dot dot-ok';
    } else {
      if (permCard) permCard.classList.remove('hidden');
      if (perms) {
        const bothOk = perms.accessibility && perms.screenRecording;
        $('kpi-perms').textContent = bothOk ? t('kpi.perms_ready') : t('kpi.perms_missing');
        $('kpi-perms-sub').textContent = t('kpi.perms_sub', {
          acc: perms.accessibility ? t('kpi.perms_on') : t('kpi.perms_off'),
          scr: perms.screenRecording ? t('kpi.perms_on') : t('kpi.perms_off'),
        });
        if (permDot) permDot.className = `status-dot ${bothOk ? 'dot-ok' : 'dot-warn'}`;
        setPermPill(
          'perm-acc-pill',
          perms.accessibility ? 'ok' : 'warn',
          perms.accessibility ? t('perm.status.granted') : t('perm.status.missing'),
        );
        setPermPill(
          'perm-scr-pill',
          perms.screenRecording ? 'ok' : 'warn',
          perms.screenRecording ? t('perm.status.granted') : t('perm.status.missing'),
        );
      } else {
        $('kpi-perms').textContent = t('common.unknown');
        $('kpi-perms-sub').textContent = t('kpi.perms_unconnected');
        if (permDot) permDot.className = 'status-dot';
        setPermPill('perm-acc-pill', '', t('perm.status.unknown'));
        setPermPill('perm-scr-pill', '', t('perm.status.unknown'));
      }
      if (pip.nativeScreenCaptureAccess === true) {
        setPermPill('perm-agy-pill', 'ok', t('perm.status.gpu_ready'));
      } else if (pip.nativeScreenCaptureAccess === false) {
        setPermPill('perm-agy-pill', 'warn', t('perm.status.missing'));
      } else {
        setPermPill('perm-agy-pill', '', t('perm.status.unknown'));
      }
      const btnPermAgy = $('btn-perm-agy');
      if (btnPermAgy) {
        btnPermAgy.className = pip.nativeScreenCaptureAccess === true ? 'btn-secondary' : 'btn-primary';
      }
      const allThreeReady = Boolean(perms?.accessibility && perms?.screenRecording && pip.nativeScreenCaptureAccess === true);
      const permSummaryPill = $('perm-summary-pill');
      if (permSummaryPill) {
        if (allThreeReady) {
          permSummaryPill.textContent = t('perm.summary.all_ready');
          permSummaryPill.className = 'status-pill ok';
        } else if (perms || typeof pip.nativeScreenCaptureAccess === 'boolean') {
          permSummaryPill.textContent = t('perm.summary.needs_attention');
          permSummaryPill.className = 'status-pill warn';
        } else {
          permSummaryPill.className = 'status-pill hidden';
        }
      }
      if (!state.permsUserToggled) {
        state.permsCollapsed = allThreeReady;
      } else if (!allThreeReady) {
        state.permsCollapsed = false;
      }
      renderPermissionsCollapse();
    }

    // Profile KPI (preserve packed surface counts once settings are loaded)
    if (!toolsCtrl.isPackedProfile(state.settings?.toolProfile)) {
      const enabledTools = d.policySummary?.enabledCount ?? '--';
      const totalTools = d.policySummary?.totalCount ?? '--';
      $('kpi-profile-sub').textContent = t('kpi.profile_sub', { enabled: enabledTools, total: totalTools });
    }

    // Perf KPI
    const cs = d.captureStats || {};
    const savedKb = Math.round((cs.bytesSaved || 0) / 1024);
    $('kpi-perf').textContent = cs.avgLatencyMs ? `${cs.avgLatencyMs} ms` : t('kpi.perf_idle');
    $('kpi-perf-sub').textContent = t('kpi.perf_sub', { kb: savedKb, hits: cs.coalescedHits || 0 });
    if ($('kpi-perf-dot')) {
      $('kpi-perf-dot').className = `status-dot ${cs.avgLatencyMs ? 'dot-ok' : 'dot-accent'}`;
    }
    toolsCtrl.renderPerfSparkline(cs);

    // Telemetry toggle
    if (typeof d.telemetryEnabled === 'boolean') {
      $('toggle-telemetry').checked = d.telemetryEnabled;
      $('telemetry-detail').textContent = d.telemetryEnabled ? t('ops.tele.on') : t('ops.tele.off');
    }

    // CDP status
    const cdp = d.cdp || {};
    const pill = $('cdp-pill');
    if (!cdp.enabled) {
      pill.textContent = t('ops.cdp.disabled');
      pill.className = 'status-pill';
      $('cdp-detail').textContent = t('ops.cdp.disabled_desc');
    } else if (cdp.mounted) {
      pill.textContent = t('ops.cdp.mounted', { port: cdp.cdpPort });
      pill.className = 'status-pill ok';
      $('cdp-detail').textContent = t('ops.cdp.mounted_desc', { port: cdp.cdpPort });
    } else {
      pill.textContent = t('ops.cdp.no_port');
      pill.className = 'status-pill warn';
      $('cdp-detail').textContent = cdp.lastError || t('ops.cdp.no_port_desc');
    }

    if (d.settingsPath) {
      $('settings-path-hint').textContent = t('host.reset.path', { path: d.settingsPath });
    }

    const isFloating = Boolean(pip.supported && pip.visible);
    if ($('btn-overview-pip-hide')) $('btn-overview-pip-hide').disabled = !isFloating;
    if ($('btn-pip-hide')) $('btn-pip-hide').disabled = !isFloating;

    const pipDetail = $('pip-status-detail');
    if (pipDetail) {
      if (!pip.supported) {
        pipDetail.textContent = t('pip.status.unsupported');
      } else if (pip.error) {
        pipDetail.textContent = t('pip.status.error', { err: pip.error });
      } else {
        const cornerKey = `pip.corner.${pip.corner || 'top-left'}`;
        pipDetail.textContent = t('pip.status.detail', {
          state: pip.visible ? t('pip.status.visible') : t('pip.status.standby'),
          corner: t(cornerKey),
          autohide: pip.autoHideSec
            ? t('pip.status.autohide_sec', { sec: pip.autoHideSec })
            : t('pip.status.autohide_manual'),
        });
      }
    }
    const nativeDetail = $('native-stream-detail');
    const screenRecBtn = $('btn-open-screen-rec');
    if (nativeDetail) {
      if (d.platform !== 'darwin') {
        nativeDetail.textContent = t('stream.native_gpu.unsupported');
        if (screenRecBtn) screenRecBtn.classList.add('hidden');
      } else if (pip.nativeScreenCaptureAccess === true) {
        nativeDetail.textContent = t('stream.native_gpu.ready');
        if (screenRecBtn) screenRecBtn.classList.add('hidden');
      } else if (pip.nativeScreenCaptureAccess === false) {
        nativeDetail.textContent = t('stream.native_gpu.fallback');
        if (screenRecBtn) screenRecBtn.classList.remove('hidden');
      } else {
        nativeDetail.textContent = t('stream.native_gpu.desc_checking');
        if (screenRecBtn) screenRecBtn.classList.remove('hidden');
      }
    }
    if (d.updateNotice && !state.updateInfo) {
      state.updateInfo = d.updateNotice;
    }
    renderDoubleEscMonitorHint();
    renderUpdateState();
  }

  function notifyHostUpdateNotice(info) {
    if (!IS_EMBEDDED_HOST) return;
    try {
      window.parent?.postMessage(
        {
          type: 'agy-cu-update-notice',
          notice: info
            ? {
                hasUpdate: Boolean(info.hasUpdate),
                latestVersion: String(info.latestVersion || ''),
                currentVersion: String(info.currentVersion || ''),
              }
            : null,
        },
        '*',
      );
    } catch {
      // Ignore cross-frame messaging errors.
    }
  }

  function renderUpdateState() {
    const detailEl = $('update-detail');
    const checkBtn = $('btn-check-update');
    const applyBtn = $('btn-apply-update');
    const navBadge = $('nav-update-pill');
    if (!detailEl || !checkBtn || !applyBtn) return;

    const info = state.updateInfo;
    if (state.updateBusy) {
      checkBtn.disabled = true;
      applyBtn.disabled = true;
      return;
    }

    checkBtn.disabled = false;
    const checkLabel = $('btn-check-update-label');
    if (checkLabel) checkLabel.textContent = t('ops.update.check');
    else checkBtn.textContent = t('ops.update.check');
    applyBtn.textContent = t('ops.update.apply');

    if (state.updateNotice) {
      detailEl.textContent = state.updateNotice;
      applyBtn.classList.add('hidden');
      navBadge?.classList.add('hidden');
      return;
    }

    if (state.updateError) {
      detailEl.textContent = t('ops.update.failed', { err: state.updateError });
      applyBtn.classList.add('hidden');
      navBadge?.classList.add('hidden');
      return;
    }

    if (!info) {
      detailEl.textContent = t('ops.update.idle');
      applyBtn.classList.add('hidden');
      navBadge?.classList.add('hidden');
      return;
    }

    if (info.hasUpdate) {
      if (navBadge) {
        navBadge.textContent = t('ops.update.badge', { ver: info.latestVersion });
        navBadge.classList.remove('hidden');
      }
      if (info.dirtyWorkingTree || info.dirty) {
        detailEl.textContent = t('ops.update.available_dirty', {
          latest: info.latestVersion,
          cur: info.currentVersion,
        });
        applyBtn.classList.remove('hidden');
        applyBtn.disabled = true;
      } else {
        const msgPart = info.commitMessage ? ` · ${info.commitMessage}` : '';
        detailEl.textContent = t('ops.update.available', {
          latest: info.latestVersion,
          cur: info.currentVersion,
          msg: msgPart,
        });
        applyBtn.classList.remove('hidden');
        applyBtn.disabled = false;
      }
      return;
    }

    navBadge?.classList.add('hidden');
    applyBtn.classList.add('hidden');
    const shaPart = info.commitSha ? ` (${info.commitSha})` : '';
    detailEl.textContent = t('ops.update.latest', {
      cur: info.currentVersion,
      sha: shaPart,
    });
  }

  async function runUpdateCheck({ force = false, silent = false } = {}) {
    if (state.updateBusy) return;
    state.updateBusy = true;
    state.updateError = '';
    state.updateNotice = '';
    const detailEl = $('update-detail');
    if (detailEl && !silent) detailEl.textContent = t('ops.update.checking');
    renderUpdateState();
    try {
      const res = await apiFetch('/api/update/check', {
        method: 'POST',
        body: JSON.stringify({ force: Boolean(force) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      state.updateInfo = data;
      notifyHostUpdateNotice(data);
      if (!silent) {
        if (data.hasUpdate) {
          showToast(t('ops.update.badge', { ver: data.latestVersion }));
        } else {
          showToast(t('ops.update.latest', { cur: data.currentVersion, sha: '' }));
        }
      }
    } catch (err) {
      if (!silent) {
        state.updateError = err.message || 'unknown';
        showToast(t('ops.update.failed', { err: state.updateError }), { error: true });
      }
    } finally {
      state.updateBusy = false;
      renderUpdateState();
    }
  }

  async function runApplyUpdate() {
    if (state.updateBusy) return;
    state.updateBusy = true;
    state.updateError = '';
    state.updateNotice = '';
    const applyBtn = $('btn-apply-update');
    const detailEl = $('update-detail');
    if (applyBtn) applyBtn.textContent = t('ops.update.updating');
    if (detailEl) detailEl.textContent = t('ops.update.updating');
    renderUpdateState();
    try {
      const res = await apiFetch('/api/update/apply', {
        method: 'POST',
        body: JSON.stringify({ autoRefresh: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      if (data.alreadyLatest) {
        state.updateInfo = { ...(state.updateInfo || {}), hasUpdate: false, currentVersion: data.newVersion };
        notifyHostUpdateNotice(state.updateInfo);
        showToast(t('ops.update.latest', { cur: data.newVersion, sha: '' }));
        return;
      }
      const msg = data.hostReloadCapable
        ? t('ops.update.applied_refresh', { ver: data.newVersion })
        : t('ops.update.applied_manual', { ver: data.newVersion });
      state.updateNotice = msg;
      showToast(msg);
      state.updateInfo = { ...(state.updateInfo || {}), hasUpdate: false, currentVersion: data.newVersion };
      notifyHostUpdateNotice(state.updateInfo);
      if ($('nav-version')) $('nav-version').textContent = `v${data.newVersion}`;
      if ($('about-version')) $('about-version').textContent = `v${data.newVersion}`;
      if (!data.hostReloadCapable) {
        setTimeout(() => window.location.reload(), 1600);
      }
    } catch (err) {
      state.updateError = err.message || 'update_failed';
      showToast(t('ops.update.failed', { err: state.updateError }), { error: true });
    } finally {
      state.updateBusy = false;
      renderUpdateState();
    }
  }

  async function loadDiagnostics({ force = false } = {}) {
    try {
      const diagUrl = force ? '/api/diagnostics?force=1' : '/api/diagnostics';
      const diagRes = await apiFetch(diagUrl);
      const diagData = await diagRes.json().catch(() => ({}));
      if (diagRes.ok && diagData?.ok) {
        state.diagnostics = diagData;
        renderDiagnostics();
        driverCtrl.renderDriverCockpit();
        driverCtrl.renderCursorWorkshop();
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
        renderDiagnostics();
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
      renderDiagnostics();
      flashSaved();
      if (toastMsg) showToast(toastMsg);
      if ('leftSidebarEntry' in patch || 'customDriverPath' in patch || 'toolProfile' in patch) {
        const diagRes = await apiFetch('/api/diagnostics');
        const diagData = await diagRes.json().catch(() => ({}));
        if (diagRes.ok && diagData?.ok) {
          state.diagnostics = diagData;
          renderDiagnostics();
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
    driverCtrl.wireEvents();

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

    $('btn-open-repo')?.addEventListener('click', async () => {
      try {
        await apiFetch('/api/host/open-repo', { method: 'POST', body: '{}' });
      } catch {
        window.open('https://github.com/LuisTheAbysswalker/agy-computer-use', '_blank', 'noopener,noreferrer');
      }
    });
    $('set-auto-check-updates')?.addEventListener('change', (ev) => {
      savePatch({ autoCheckUpdates: ev.target.checked });
    });
    $('set-auto-install-updates')?.addEventListener('change', (ev) => {
      savePatch({ autoInstallUpdates: ev.target.checked });
    });
    $('btn-check-update')?.addEventListener('click', () => {
      void runUpdateCheck({ force: true, silent: false });
    });

    $('btn-apply-update')?.addEventListener('click', () => {
      void runApplyUpdate();
    });

    $('nav-update-pill')?.addEventListener('click', () => {
      switchTab('overview');
      $('btn-apply-update')?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    });

    $('btn-reload-plugin')?.addEventListener('click', async () => {
      const btn = $('btn-reload-plugin');
      if (!btn || btn.disabled) return;
      btn.disabled = true;
      btn.textContent = t('ops.reload.busy');
      try {
        const res = await apiFetch('/api/plugin/reload', {
          method: 'POST',
          body: JSON.stringify({ reloadHost: true }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        showToast(data.hostReloadCapable ? t('ops.reload.ok_refresh') : t('ops.reload.ok_manual'));
        if (!data.hostReloadCapable) {
          setTimeout(() => window.location.reload(), 1600);
        } else {
          setTimeout(() => {
            btn.disabled = false;
            btn.textContent = t('ops.reload.btn');
          }, 4500);
        }
      } catch (err) {
        btn.disabled = false;
        btn.textContent = t('ops.reload.btn');
        showToast(t('ops.reload.failed', { err: err.message || 'failed' }), { error: true });
      }
    });

    async function openPermissionTarget(target, successToastKey) {
      try {
        const res = await apiFetch('/api/permissions/open', {
          method: 'POST',
          body: JSON.stringify({ target }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        showToast(t(successToastKey));
      } catch (err) {
        showToast(err.message, { error: true });
      }
    }

    $('btn-open-screen-rec')?.addEventListener('click', () => {
      void openPermissionTarget('antigravity_screen_recording', 'perm.toast.opened_agy');
    });
    $('btn-perm-acc')?.addEventListener('click', () => {
      void openPermissionTarget('accessibility', 'perm.toast.opened_acc');
    });
    $('btn-perm-scr')?.addEventListener('click', () => {
      void openPermissionTarget('screen_recording', 'perm.toast.opened_scr');
    });
    $('btn-perm-agy')?.addEventListener('click', () => {
      void openPermissionTarget('antigravity_screen_recording', 'perm.toast.opened_agy');
    });
    $('btn-reveal-cua')?.addEventListener('click', () => {
      void openPermissionTarget('reveal_cua_app', 'perm.toast.revealed');
    });
    $('btn-reveal-agy')?.addEventListener('click', () => {
      void openPermissionTarget('reveal_antigravity_app', 'perm.toast.revealed');
    });

    $('btn-grant-perms')?.addEventListener('click', async () => {
      try {
        const res = await apiFetch('/api/permissions/grant', { method: 'POST', body: '{}' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        showToast(t('toast.perms_launched'));
      } catch (err) {
        showToast(err.message, { error: true });
      }
    });

    $('toggle-telemetry')?.addEventListener('change', async (ev) => {
      const enabled = ev.target.checked;
      try {
        const res = await apiFetch('/api/telemetry', {
          method: 'POST',
          body: JSON.stringify({ enabled }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        flashSaved(enabled ? t('toast.tele_on') : t('toast.tele_off'));
        await loadAll();
      } catch (err) {
        ev.target.checked = !enabled;
        showToast(err.message, { error: true });
      }
    });

    $('btn-copy-diag')?.addEventListener('click', async () => {
      try {
        const text = JSON.stringify({ diagnostics: state.diagnostics, settings: state.settings }, null, 2);
        const copied = await SHARED.copyTextToClipboard(text);
        if (copied) {
          showToast(t('toast.diag_copied'));
        } else {
          showToast(t('toast.copy_failed'), { error: true });
        }
      } catch {
        showToast(t('toast.copy_failed'), { error: true });
      }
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
          renderDiagnostics();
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
          renderDiagnostics();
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
      a.download = `agy-computer-use-settings-v${BOOT.version || '0.7.1'}.json`;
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
        renderDiagnostics();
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
      if (state.diagnostics) renderDiagnostics();
      renderDoubleEscMonitorHint();
      renderUpdateState();
      driverCtrl.renderDriverCockpit();
      driverCtrl.renderCursorWorkshop();
      renderCollapsibleCards();
    } finally {
      renderingLang = false;
    }
  });

  function focusUpdateSection() {
    switchTab('overview');
    const row = $('row-update-section');
    if (row) {
      row.scrollIntoView({ behavior: 'smooth', block: 'center' });
      row.classList.add('row-highlight');
      setTimeout(() => row.classList.remove('row-highlight'), 1800);
    }
  }

  window.addEventListener('message', (ev) => {
    if (ev.source && ev.source !== window.parent && ev.source !== window) return;
    if (ev.data && ev.data.type === 'agy-cu-focus-update') {
      focusUpdateSection();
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
      void runUpdateCheck({ force: false, silent: true });
    }
  });
})();

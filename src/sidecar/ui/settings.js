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

  const state = {
    tab: 'overview',
    settings: null,
    defaults: null,
    toolsCatalog: [],
    profileSets: { desktop: [], 'desktop+browser': [], minimal: [] },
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
  };

  const $ = (id) => document.getElementById(id);

  let toastTimer = null;
  let saveBadgeTimer = null;

  function showToast(msg) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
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
    $('section-title').textContent = t(`settings.tab.${state.tab}.title`);
    $('section-desc').textContent = t(`settings.tab.${state.tab}.desc`);
    document.title = t('settings.page_title');
  }

  function switchTab(nextTab) {
    if (!TAB_KEYS.includes(nextTab)) return;
    state.tab = nextTab;
    document.querySelectorAll('.nav-item').forEach((btn) => {
      const active = btn.dataset.tab === nextTab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('hidden', panel.id !== `tab-${nextTab}`);
    });
    updateSectionHeader();
  }

  function classifyToolCategory(name) {
    if (/^(list_apps|list_windows|launch_app|kill_app|bring_to_front|set_window_frame|agent_display)$/.test(name)) {
      return t('mcp.cat.windows');
    }
    if (/^(get_window_state|get_desktop_state|verify_state|zoom|get_screen_size|get_accessibility_tree|parse_visual_regions)$/.test(name)) {
      return t('mcp.cat.observe');
    }
    if (/^(run_steps|run_script|click|double_click|right_click|drag|type_text|press_key|hotkey|set_value|scroll|invoke_menu|move_cursor|get_cursor_position)$/.test(name)) {
      return t('mcp.cat.input');
    }
    if (/^(clipboard_|start_session|end_session|get_session|list_sessions|check_permissions|health_report|get_guide)/.test(name)) {
      return t('mcp.cat.session');
    }
    if (/^(page|get_browser_state|browser_)/.test(name)) {
      return t('mcp.cat.browser');
    }
    if (/^(start_recording|stop_recording|get_recording_state|replay_trajectory|install_ffmpeg)/.test(name)) {
      return t('mcp.cat.recording');
    }
    return t('mcp.cat.misc');
  }

  function computeEffectiveToolSet(settings) {
    const desktopSet = new Set(state.profileSets.desktop || []);
    const desktopBrowserSet = new Set(state.profileSets['desktop+browser'] || []);
    const minimalSet = new Set(state.profileSets.minimal || []);
    const extraSet = new Set(settings.extraTools || []);
    const disableSet = new Set(settings.disableTools || []);

    const isBaseAllowed = (name) => {
      if (settings.toolProfile === 'full') return true;
      if (settings.toolProfile === 'minimal') return minimalSet.has(name);
      if (settings.toolProfile === 'desktop+browser') return desktopBrowserSet.has(name);
      return desktopSet.has(name);
    };

    return {
      isBaseAllowed,
      isEnabled(name) {
        if (disableSet.has(name)) return false;
        if (extraSet.has(name)) return true;
        return isBaseAllowed(name);
      },
      isOverridden(name) {
        return extraSet.has(name) || disableSet.has(name);
      },
    };
  }

  function renderToolsSection() {
    if (!state.settings) return;
    const s = state.settings;
    document.querySelectorAll('#profile-segmented .seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.profile === s.toolProfile);
    });

    const policy = computeEffectiveToolSet(s);
    const catalog = state.toolsCatalog || [];
    let totalBytes = 0;
    let enabledBytes = 0;
    let enabledCount = 0;
    let overriddenCount = 0;

    for (const item of catalog) {
      totalBytes += item.bytes || 0;
      if (policy.isEnabled(item.name)) {
        enabledCount += 1;
        enabledBytes += item.bytes || 0;
      }
      if (policy.isOverridden(item.name)) {
        overriddenCount += 1;
      }
    }
    const disabledCount = Math.max(0, catalog.length - enabledCount);

    // Keep Tab 1 KPI profile count synchronized instantaneously when toggling tools
    if ($('kpi-profile-sub') && catalog.length > 0) {
      $('kpi-profile-sub').textContent = t('kpi.profile_sub', { enabled: enabledCount, total: catalog.length });
    }
    if (state.diagnostics?.policySummary && catalog.length > 0) {
      state.diagnostics.policySummary.enabledCount = enabledCount;
      state.diagnostics.policySummary.totalCount = catalog.length;
    }

    // Update filter chip labels with live counts
    const chipCounts = {
      all: catalog.length,
      enabled: enabledCount,
      disabled: disabledCount,
      overridden: overriddenCount,
    };
    document.querySelectorAll('#tool-filter-chips .filter-chip').forEach((chip) => {
      const f = chip.dataset.filter || 'all';
      chip.classList.toggle('active', f === state.toolFilter);
      chip.textContent = t(`mcp.filter.${f}`, { n: chipCounts[f] ?? 0 });
    });
    if ($('btn-clear-overrides')) {
      $('btn-clear-overrides').disabled = overriddenCount === 0;
    }

    const ratio = totalBytes > 0 ? Math.round((enabledBytes / totalBytes) * 100) : 0;
    const savedPct = totalBytes > 0 ? Math.max(0, 100 - ratio) : 0;
    $('budget-summary').textContent = catalog.length
      ? t('mcp.budget.summary', {
          enabled: enabledCount,
          total: catalog.length,
          kb: (enabledBytes / 1024).toFixed(1),
        })
      : t('mcp.budget.waiting', { profile: s.toolProfile });
    $('budget-savings').textContent = totalBytes > 0 ? t('mcp.budget.savings', { pct: savedPct }) : '--';
    $('budget-fill').style.width = `${Math.max(6, Math.min(100, ratio))}%`;

    const container = $('tool-groups');
    container.innerHTML = '';
    if (catalog.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-note';
      empty.textContent = t('mcp.overrides.empty');
      container.append(empty);
      return;
    }

    const q = state.searchQuery.trim().toLowerCase();
    const grouped = new Map();
    for (const item of catalog) {
      const isEn = policy.isEnabled(item.name);
      const isOv = policy.isOverridden(item.name);
      if (state.toolFilter === 'enabled' && !isEn) continue;
      if (state.toolFilter === 'disabled' && isEn) continue;
      if (state.toolFilter === 'overridden' && !isOv) continue;
      const displaySummary = I18N?.toolSummary
        ? I18N.toolSummary(item.name, item.summary)
        : item.summary || '';
      const displayDesc = I18N?.toolDescription
        ? I18N.toolDescription(item.name, item.description)
        : item.description || '';
      if (
        q &&
        !item.name.toLowerCase().includes(q) &&
        !displaySummary.toLowerCase().includes(q) &&
        !displayDesc.toLowerCase().includes(q) &&
        !String(item.description || '').toLowerCase().includes(q)
      ) {
        continue;
      }
      const cat = classifyToolCategory(item.name);
      if (!grouped.has(cat)) grouped.set(cat, []);
      grouped.get(cat).push({ ...item, displaySummary });
    }

    if (grouped.size === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-note';
      empty.textContent = state.searchQuery.trim()
        ? t('mcp.overrides.no_match', { query: state.searchQuery.trim() })
        : t('mcp.overrides.no_match_filter');
      container.append(empty);
      return;
    }

    for (const [cat, list] of grouped) {
      const sec = document.createElement('div');
      const h = document.createElement('div');
      h.className = 'tool-group-title';
      h.textContent = `${cat} (${list.length})`;
      const grid = document.createElement('div');
      grid.className = 'tool-grid';

      for (const item of list) {
        const enabled = policy.isEnabled(item.name);
        const overridden = policy.isOverridden(item.name);
        const card = document.createElement('div');
        card.className = `tool-card${enabled ? ' enabled' : ''}${overridden ? ' overridden' : ''}`;
        card.setAttribute('role', 'button');
        card.tabIndex = 0;

        const main = document.createElement('div');
        main.className = 'tool-card-main';

        const head = document.createElement('div');
        head.className = 'tool-card-head';

        const nameEl = document.createElement('span');
        nameEl.className = 'tool-name';
        nameEl.textContent = item.name;
        head.append(nameEl);

        const kbEl = document.createElement('span');
        kbEl.className = 'tool-kb-pill';
        kbEl.textContent = `${((item.bytes || 0) / 1024).toFixed(1)} KB`;
        head.append(kbEl);

        if (overridden) {
          const ovEl = document.createElement('span');
          ovEl.className = 'tool-override-pill';
          ovEl.textContent = enabled ? t('common.custom_on') : t('common.custom_off');
          head.append(ovEl);
        }

        const sumEl = document.createElement('div');
        sumEl.className = 'tool-summary';
        sumEl.textContent = item.displaySummary || t('mcp.detail.no_desc');

        main.append(head, sumEl);

        const ctrl = document.createElement('div');
        ctrl.className = 'tool-card-ctrl';

        const swLabel = document.createElement('label');
        swLabel.className = 'switch switch-sm';
        swLabel.title = enabled ? t('common.enabled') : t('common.disabled');
        swLabel.addEventListener('click', (ev) => ev.stopPropagation());

        const swInput = document.createElement('input');
        swInput.type = 'checkbox';
        swInput.checked = enabled;
        swInput.setAttribute('aria-label', item.name);
        swInput.addEventListener('click', (ev) => ev.stopPropagation());
        swInput.addEventListener('change', (ev) => {
          ev.stopPropagation();
          void setSingleToolEnabled(item.name, swInput.checked);
        });

        const swSlider = document.createElement('span');
        swSlider.className = 'slider';
        swLabel.append(swInput, swSlider);

        const cue = document.createElement('span');
        cue.className = 'tool-detail-cue';
        cue.textContent = t('mcp.card.details');

        ctrl.append(swLabel, cue);
        card.append(main, ctrl);

        card.addEventListener('click', () => openToolModal(item.name));
        card.addEventListener('keydown', (ev) => {
          if (ev.target !== card) return;
          if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            openToolModal(item.name);
          }
        });
        grid.append(card);
      }

      sec.append(h, grid);
      container.append(sec);
    }

    if (state.selectedToolName) {
      renderToolModal();
    }
  }

  function openToolModal(toolName) {
    state.selectedToolName = toolName;
    renderToolModal();
    $('tool-modal-backdrop')?.classList.remove('hidden');
  }

  function closeToolModal() {
    state.selectedToolName = '';
    $('tool-modal-backdrop')?.classList.add('hidden');
  }

  function renderToolModal() {
    const backdrop = $('tool-modal-backdrop');
    if (!backdrop || !state.selectedToolName || !state.settings) return;
    const item = (state.toolsCatalog || []).find((x) => x.name === state.selectedToolName);
    if (!item) {
      closeToolModal();
      return;
    }
    const policy = computeEffectiveToolSet(state.settings);
    const enabled = policy.isEnabled(item.name);
    const baseAllowed = policy.isBaseAllowed(item.name);
    const overridden = policy.isOverridden(item.name);
    const cat = classifyToolCategory(item.name);

    $('tool-modal-name').textContent = item.name;
    $('tool-modal-size').textContent = `${((item.bytes || 0) / 1024).toFixed(1)} KB`;
    $('tool-modal-meta').textContent = `${cat} · ${
      baseAllowed ? t('mcp.detail.profile_default_on') : t('mcp.detail.profile_default_off')
    }`;

    const badge = $('tool-modal-badge');
    if (badge) {
      if (overridden) {
        badge.textContent = enabled ? t('common.custom_on') : t('common.custom_off');
        badge.classList.remove('hidden');
      } else {
        badge.classList.add('hidden');
      }
    }

    const sw = $('tool-modal-switch');
    if (sw) sw.checked = enabled;

    const resetBtn = $('tool-modal-reset');
    if (resetBtn) resetBtn.classList.toggle('hidden', !overridden);

    const summaryCallout = $('tool-modal-summary-callout');
    const localSummary = I18N?.toolSummary ? I18N.toolSummary(item.name, item.summary) : item.summary || '';
    const localDesc = I18N?.toolDescription
      ? I18N.toolDescription(item.name, item.description)
      : item.description || '';
    if (summaryCallout) {
      if (localSummary && localSummary !== localDesc) {
        summaryCallout.textContent = localSummary;
        summaryCallout.classList.remove('hidden');
      } else {
        summaryCallout.classList.add('hidden');
      }
    }

    $('tool-modal-desc').textContent = localDesc || localSummary || t('mcp.detail.no_desc');

    const rawWrap = $('tool-modal-raw-wrap');
    const rawDescEl = $('tool-modal-raw-desc');
    if (rawWrap && rawDescEl) {
      const upstreamRaw = String(item.description || '').trim();
      const showRawToggle = Boolean(upstreamRaw && I18N?.lang === 'zh-CN' && upstreamRaw !== localDesc);
      rawWrap.classList.toggle('hidden', !showRawToggle);
      rawWrap.open = false;
      rawDescEl.textContent = showRawToggle ? upstreamRaw : '';
    }

    const params = Array.isArray(item.params) ? item.params : [];
    $('tool-modal-params-title').textContent = t('mcp.detail.params_title', { count: params.length });
    const paramsEl = $('tool-modal-params');
    paramsEl.innerHTML = '';
    if (params.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-note';
      empty.textContent = t('mcp.detail.params_empty');
      paramsEl.append(empty);
    } else {
      for (const p of params) {
        const row = document.createElement('div');
        row.className = 'tool-param-item';

        const top = document.createElement('div');
        top.className = 'tool-param-top';

        const pn = document.createElement('span');
        pn.className = 'tool-param-name';
        pn.textContent = p.name;
        top.append(pn);

        const pt = document.createElement('span');
        pt.className = 'tool-param-type';
        pt.textContent = p.type || 'any';
        top.append(pt);

        if (p.required) {
          const req = document.createElement('span');
          req.className = 'tool-param-req';
          req.textContent = t('mcp.detail.required');
          top.append(req);
        }

        if (Array.isArray(p.enumValues) && p.enumValues.length > 0) {
          const en = document.createElement('span');
          en.className = 'tool-kb-pill';
          en.textContent = p.enumValues.join(' | ');
          top.append(en);
        }

        row.append(top);
        const paramDescText = I18N?.toolParamDesc
          ? I18N.toolParamDesc(p.name, p.description)
          : p.description || '';
        if (paramDescText) {
          const desc = document.createElement('div');
          desc.className = 'tool-param-desc';
          desc.textContent = paramDescText;
          row.append(desc);
        }
        paramsEl.append(row);
      }
    }
  }

  async function setSingleToolEnabled(toolName, wantEnabled) {
    if (!state.settings) return;
    const s = state.settings;
    const policy = computeEffectiveToolSet(s);
    const baseAllowed = policy.isBaseAllowed(toolName);

    const extra = new Set(s.extraTools || []);
    const disabled = new Set(s.disableTools || []);

    if (wantEnabled) {
      disabled.delete(toolName);
      if (!baseAllowed) extra.add(toolName);
    } else {
      extra.delete(toolName);
      if (baseAllowed) disabled.add(toolName);
    }

    await savePatch({
      extraTools: [...extra],
      disableTools: [...disabled],
    });
  }

  async function resetSingleToolOverride(toolName) {
    if (!state.settings) return;
    const extra = (state.settings.extraTools || []).filter((n) => n !== toolName);
    const disabled = (state.settings.disableTools || []).filter((n) => n !== toolName);
    await savePatch({ extraTools: extra, disableTools: disabled });
  }

  function renderLangControls(langPref) {
    const pref = langPref || 'auto';
    document.querySelectorAll('#header-lang-switch .lang-pill').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.lang === pref);
    });
    if ($('set-language')) {
      $('set-language').value = pref;
    }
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
    $('kpi-profile').textContent = s.toolProfile;

    updateSectionHeader();
    renderToolsSection();
  }

  function renderDiagnostics() {
    const d = state.diagnostics;
    if (!d) return;

    const verText = `v${d.version || BOOT.version || '0.3.19'}`;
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
    }

    // Profile KPI
    const enabledTools = d.policySummary?.enabledCount ?? '--';
    const totalTools = d.policySummary?.totalCount ?? '--';
    $('kpi-profile-sub').textContent = t('kpi.profile_sub', { enabled: enabledTools, total: totalTools });

    // Perf KPI
    const cs = d.captureStats || {};
    const savedKb = Math.round((cs.bytesSaved || 0) / 1024);
    $('kpi-perf').textContent = cs.avgLatencyMs ? `${cs.avgLatencyMs} ms` : t('kpi.perf_idle');
    $('kpi-perf-sub').textContent = t('kpi.perf_sub', { kb: savedKb, hits: cs.coalescedHits || 0 });
    if ($('kpi-perf-dot')) {
      $('kpi-perf-dot').className = `status-dot ${cs.avgLatencyMs ? 'dot-ok' : 'dot-accent'}`;
    }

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

    const navPipBtn = $('btn-nav-pip');
    if (navPipBtn) {
      const isFloating = Boolean(pip.supported && pip.visible);
      navPipBtn.classList.toggle('pip-active', isFloating);
      navPipBtn.textContent = isFloating ? t('settings.nav.pip_active') : t('settings.nav.pop_pip');
    }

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
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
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
        showToast(t('ops.update.failed', { err: state.updateError }));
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
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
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
      showToast(t('ops.update.failed', { err: state.updateError }));
    } finally {
      state.updateBusy = false;
      renderUpdateState();
    }
  }

  async function loadAll({ force = false } = {}) {
    try {
      const diagUrl = force ? '/api/diagnostics?force=1' : '/api/diagnostics';
      const [setRes, diagRes] = await Promise.all([apiFetch('/api/settings'), apiFetch(diagUrl)]);
      const setData = await setRes.json();
      const diagData = await diagRes.json();

      if (setData.ok) {
        if (typeof setData.hostLanguage === 'string' && setData.hostLanguage) {
          I18N?.setHostLang(setData.hostLanguage);
        }
        state.settings = setData.settings;
        state.defaults = setData.defaults;
        state.toolsCatalog = setData.toolsCatalog || [];
        state.profileSets = setData.profileSets || { desktop: [], 'desktop+browser': [], minimal: [] };
        renderSettingsControls();
      }
      if (diagData.ok) {
        state.diagnostics = diagData;
        renderDiagnostics();
      }
    } catch (err) {
      showToast(t('toast.load_failed', { err: err.message }));
    }
  }

  async function savePatch(patch, toastMsg = '') {
    try {
      const res = await apiFetch('/api/settings', {
        method: 'POST',
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'save_failed');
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
        const diagData = await diagRes.json();
        if (diagData.ok) {
          state.diagnostics = diagData;
          renderDiagnostics();
        }
      }
    } catch (err) {
      renderSettingsControls();
      showToast(t('toast.save_failed', { err: err.message }));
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
      $('btn-back-top')?.classList.remove('hidden');
      $('btn-close-header')?.classList.remove('hidden');
      $('btn-back-top')?.addEventListener('click', closeHostOverlay);
      $('btn-close-header')?.addEventListener('click', closeHostOverlay);
    }

    // Pressing Esc closes the Tool Detail Modal first, then closes embedded Settings cleanly!
    window.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape') return;
      if (state.selectedToolName) {
        closeToolModal();
        return;
      }
      if (IS_EMBEDDED_HOST) {
        const activeTag = document.activeElement?.tagName;
        if (activeTag === 'INPUT' || activeTag === 'SELECT' || activeTag === 'TEXTAREA') {
          document.activeElement.blur();
          return;
        }
        closeHostOverlay();
      }
    });

    $('tool-modal-close')?.addEventListener('click', closeToolModal);
    $('tool-modal-done')?.addEventListener('click', closeToolModal);
    $('tool-modal-backdrop')?.addEventListener('click', (ev) => {
      if (ev.target === $('tool-modal-backdrop')) closeToolModal();
    });
    $('tool-modal-switch')?.addEventListener('change', (ev) => {
      if (state.selectedToolName) {
        void setSingleToolEnabled(state.selectedToolName, ev.target.checked);
      }
    });
    $('tool-modal-reset')?.addEventListener('click', () => {
      if (state.selectedToolName) {
        void resetSingleToolOverride(state.selectedToolName);
      }
    });

    $('btn-open-aux')?.addEventListener('click', () => {
      if (IS_EMBEDDED_HOST) {
        window.parent?.postMessage({ type: 'agy-cu-open-aux-pane' }, '*');
      } else {
        window.location.href = `/?token=${encodeURIComponent(TOKEN)}`;
      }
    });

    window.addEventListener('message', (ev) => {
      if (!ev.data || typeof ev.data !== 'object') return;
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
    $('set-language')?.addEventListener('change', (ev) => onSelectLanguage(ev.target.value));

    $('btn-refresh-diag')?.addEventListener('click', async () => {
      await loadAll({ force: true });
      showToast(t('toast.refreshed'));
    });

    // Clickable KPI quick-jump cards
    const handleKpiJump = (target) => {
      if (!target) return;
      if (target === 'mcp') {
        switchTab('mcp');
      } else if (target === 'preview') {
        switchTab('preview');
      } else if (target === 'overview:perms') {
        switchTab('overview');
        const permCard = $('card-permissions');
        if (permCard && !permCard.classList.contains('hidden')) {
          permCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      } else if (target === 'host:driver') {
        switchTab('host');
        $('row-driver-path')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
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

    // On-demand `cua-driver doctor` health check
    $('btn-run-doctor')?.addEventListener('click', async () => {
      const btn = $('btn-run-doctor');
      const outEl = $('doctor-output');
      if (!btn || btn.disabled) return;
      btn.disabled = true;
      btn.textContent = t('ops.doctor.busy');
      try {
        const res = await apiFetch('/api/diagnostics/doctor', { method: 'POST', body: '{}' });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
        const text = [data.stdout, data.stderr].filter(Boolean).join('\n').trim() || 'OK';
        const healthy = data.healthy !== false && (!Number.isInteger(data.exitCode) || data.exitCode === 0);
        if (outEl) {
          outEl.textContent = text;
          outEl.classList.toggle('warn', !healthy);
          outEl.classList.remove('hidden');
        }
        if (!healthy) {
          showToast(t('ops.doctor.warn_exit', { code: data.exitCode ?? 1 }));
        }
      } catch (err) {
        if (outEl) {
          outEl.textContent = t('ops.doctor.failed', { err: err.message || 'failed' });
          outEl.classList.add('warn');
          outEl.classList.remove('hidden');
        }
        showToast(t('ops.doctor.failed', { err: err.message || 'failed' }));
      } finally {
        btn.disabled = false;
        btn.textContent = t('ops.doctor.btn');
      }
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
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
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
        showToast(t('ops.reload.failed', { err: err.message || 'failed' }));
      }
    });

    async function openPermissionTarget(target, successToastKey) {
      try {
        const res = await apiFetch('/api/permissions/open', {
          method: 'POST',
          body: JSON.stringify({ target }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || 'failed');
        showToast(t(successToastKey));
      } catch (err) {
        showToast(err.message);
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
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || 'failed');
        showToast(t('toast.perms_launched'));
      } catch (err) {
        showToast(err.message);
      }
    });

    $('toggle-telemetry')?.addEventListener('change', async (ev) => {
      const enabled = ev.target.checked;
      try {
        const res = await apiFetch('/api/telemetry', {
          method: 'POST',
          body: JSON.stringify({ enabled }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || 'failed');
        flashSaved(enabled ? t('toast.tele_on') : t('toast.tele_off'));
        await loadAll();
      } catch (err) {
        ev.target.checked = !enabled;
        showToast(err.message);
      }
    });

    $('btn-copy-diag')?.addEventListener('click', async () => {
      try {
        const text = JSON.stringify({ diagnostics: state.diagnostics, settings: state.settings }, null, 2);
        await navigator.clipboard.writeText(text);
        showToast(t('toast.diag_copied'));
      } catch {
        showToast(t('toast.copy_failed'));
      }
    });

    document.querySelectorAll('#profile-segmented .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        savePatch(
          { toolProfile: btn.dataset.profile },
          t('toast.profile_switched', { profile: btn.dataset.profile }),
        );
      });
    });

    const debouncedToolSearch = SHARED.debounce((val) => {
      state.searchQuery = val;
      renderToolsSection();
    }, 80);
    $('tool-search')?.addEventListener('input', (ev) => {
      debouncedToolSearch(ev.target.value || '');
    });

    document.querySelectorAll('#tool-filter-chips .filter-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        state.toolFilter = chip.dataset.filter || 'all';
        renderToolsSection();
      });
    });

    $('btn-clear-overrides')?.addEventListener('click', () => {
      savePatch({ extraTools: [], disableTools: [] }, t('toast.overrides_cleared'));
    });

    async function triggerPipShow() {
      try {
        const res = await apiFetch('/api/pip/show', {
          method: 'POST',
          body: JSON.stringify({ manual: true }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok || !data.shown) {
          throw new Error(data.error || data.reason || 'failed');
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
        showToast(t('toast.pip_show_failed', { err: err.message }));
      }
    }

    async function triggerPipHide() {
      try {
        const res = await apiFetch('/api/pip/hide', {
          method: 'POST',
          body: JSON.stringify({ userDismissed: true }),
        });
        const data = await res.json();
        showToast(t('toast.pip_hidden'));
        if (data.pip && state.diagnostics) {
          state.diagnostics.pip = data.pip;
          renderDiagnostics();
        }
      } catch (err) {
        showToast(t('toast.pip_hide_failed', { err: err.message }));
      }
    }

    $('btn-nav-pip')?.addEventListener('click', () => {
      if (state.diagnostics?.pip?.supported && state.diagnostics?.pip?.visible) {
        void triggerPipHide();
      } else {
        void triggerPipShow();
      }
    });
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

    $('set-fps')?.addEventListener('change', (ev) => {
      const v = ev.target.value;
      savePatch({ defaultFps: v === 'auto' ? 'auto' : Number(v) });
    });
    $('set-format')?.addEventListener('change', (ev) => {
      savePatch({ streamFormat: ev.target.value });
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
      a.download = `agy-computer-use-settings-v${BOOT.version || '0.3.19'}.json`;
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
        showToast(t('toast.import_invalid'));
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
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || 'reset_failed');
        state.settings = data.settings;
        renderSettingsControls();
        renderDiagnostics();
        showToast(t('toast.reset_done'));
      } catch (err) {
        showToast(err.message);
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
        renderToolsSection();
      }
      if (state.resetArmed && $('btn-reset-all')) {
        $('btn-reset-all').textContent = t('host.reset.confirm');
      }
      if (state.diagnostics) renderDiagnostics();
      renderUpdateState();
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
    if (ev.data && ev.data.type === 'agy-cu-focus-update') {
      focusUpdateSection();
    }
  });

  I18N?.applyDom();
  updateSectionHeader();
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

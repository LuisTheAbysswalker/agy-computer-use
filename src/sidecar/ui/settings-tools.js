// Tools Policy Catalog, Packed 96.6% Guide Banner, Perf Sparkline & Tool Detail Modal (`src/sidecar/ui/settings-tools.js`).
// Classic non-module IIFE (zero ES module imports) so it runs identically in Electron plugin://, WKWebView, and Chromium.
(function (globalScope) {
  const DEFAULT_PACKED_CORE_TOOLS = ['apps', 'computer', 'annotate_screen', 'wait_for_user_step'];
  const DEFAULT_PACKED_BROWSER_TOOLS = ['apps', 'computer', 'browser', 'annotate_screen', 'wait_for_user_step'];
  const PACKED_SURFACE_ORDER = ['apps', 'computer', 'browser', 'recording', 'annotate_screen', 'wait_for_user_step'];
  const PACKED_TOOL_FALLBACKS = {
    apps: {
      name: 'apps',
      bytes: 487,
      summary: 'List apps with visible windows ({}), select one by PID ({"select":PID}), or launch and select ({"launch":"name"}).',
      description: 'List the apps with visible windows ({}), or select one for computer ({"select":PID}). Launch and select one with {"launch":"name"}. Selecting an app ends the current view.',
      params: [
        { name: 'select', type: 'integer', required: false, description: 'Process ID (minimum 1) from the list; computer then acts on this app.' },
        { name: 'launch', type: 'string', required: false, description: 'App name to launch and select.' },
        { name: 'conversation_id', type: 'string', required: false, description: 'Antigravity conversation ID for PiP scoping (stripped before upstream).' },
      ],
    },
    computer: {
      name: 'computer',
      bytes: 4847,
      summary: 'Live observe/act loop on the selected app: screenshot + numbered controls, up to 12 ordered actions, or stop.',
      description: 'Live control of the app selected with apps. Observe with {} for a screenshot and numbered controls, submit up to 12 ordered actions (click, double_click, right_click, drag, scroll, type, insert, set, key, shortcut, expect) with a single-use view, or pass stop: true to end the session.',
      params: [
        { name: 'view', type: 'integer', required: false, description: 'Single-use view number required when submitting actions.' },
        { name: 'actions', type: 'array', required: false, description: 'Up to 12 ordered actions (click, double_click, right_click, drag, scroll, type, insert, set, key, shortcut, expect).' },
        { name: 'window', type: 'integer', required: false, description: 'Window ID to select in a separate observation.' },
        { name: 'query', type: 'string', required: false, description: 'Case-insensitive substring filter (supports a|b) for returned controls and text.' },
        { name: 'image_only', type: 'boolean', required: false, description: 'Return a screenshot without accessibility rows.' },
        { name: 'replay', type: 'boolean', required: false, description: 'Include recent distinct preview frames before the current view.' },
        { name: 'wait_for', type: 'string', required: false, enumValues: ['change', 'window'], description: 'Wait for a visual change or a window change (defaults to 1500ms).' },
        { name: 'wait_ms', type: 'integer', required: false, description: 'Wait up to 0–3000ms before returning the new view after actions.' },
        { name: 'stop', type: 'boolean', required: false, description: 'End this session and discard previews.' },
        { name: 'conversation_id', type: 'string', required: false, description: 'Antigravity conversation ID for PiP scoping (stripped before upstream).' },
      ],
    },
    browser: {
      name: 'browser',
      bytes: 1204,
      summary: 'Inspect and act on web pages via action + arguments (12 cua-driver browser tools).',
      description: 'Inspect and act on web pages through the browser protocol. Pass action (one of 12 browser tools) and arguments holding its input object. Filtered off in the default packed profile to avoid overlapping with Antigravity built-in browser tools.',
      params: [
        {
          name: 'action',
          type: 'string',
          required: true,
          enumValues: [
            'page',
            'get_browser_state',
            'browser_prepare',
            'browser_navigate',
            'browser_motion_policy',
            'browser_click',
            'browser_type',
            'browser_select',
            'browser_dialog',
            'browser_set_input_files',
            'browser_download',
            'browser_pointer',
          ],
          description: 'Name of the browser tool to invoke.',
        },
        { name: 'arguments', type: 'object', required: false, description: 'Input object for the selected browser tool.' },
        { name: 'conversation_id', type: 'string', required: false, description: 'Antigravity conversation ID for PiP scoping (stripped before upstream).' },
      ],
    },
    recording: {
      name: 'recording',
      bytes: 706,
      summary: 'Record session actions and screenshots via action + arguments (filtered by default).',
      description: 'Record this session actions and screenshots. Pass action (start_recording, stop_recording, or get_recording_state) and arguments holding its input object. Filtered off by default.',
      params: [
        {
          name: 'action',
          type: 'string',
          required: true,
          enumValues: ['start_recording', 'stop_recording', 'get_recording_state'],
          description: 'Name of the recording tool to invoke.',
        },
        { name: 'arguments', type: 'object', required: false, description: 'Input object for the selected recording tool.' },
        { name: 'conversation_id', type: 'string', required: false, description: 'Antigravity conversation ID for PiP scoping (stripped before upstream).' },
      ],
    },
    annotate_screen: {
      name: 'annotate_screen',
      bytes: 1126,
      summary: 'Draw non-blocking highlight boxes, arrows, dots, and step labels on screen without clicking.',
      description: 'Local AGY Sidecar synthetic tool for human-in-the-loop guidance overlays.',
      params: [
        { name: 'annotations', type: 'array', required: true, description: 'List of 1-12 screen annotations (box, arrow, dot, label).' },
        { name: 'duration_ms', type: 'number', required: false, description: 'Auto-fade duration in milliseconds (1000-60000).' },
      ],
    },
    wait_for_user_step: {
      name: 'wait_for_user_step',
      bytes: 1024,
      summary: 'Pause for interactive user guidance step with manual Next/Skip/Cancel or automatic window-change detection.',
      description: 'Local AGY Sidecar synthetic coaching tool for interactive walkthroughs.',
      params: [
        { name: 'instruction', type: 'string', required: true, description: 'Short instruction displayed to the user.' },
        { name: 'step', type: 'number', required: false, description: 'Current step number (1-20).' },
        { name: 'total_steps', type: 'number', required: false, description: 'Total steps in walkthrough (1-20).' },
        { name: 'timeout_sec', type: 'number', required: false, description: 'Timeout in seconds (5-120).' },
        { name: 'detect_window_change', type: 'boolean', required: false, description: 'Auto-advance when target window tree or title changes.' },
      ],
    },
  };

  function isPackedProfile(profile) {
    return profile === 'packed' || profile === 'packed+browser';
  }

  function normalizeProfileSets(raw) {
    const ps = raw && typeof raw === 'object' ? raw : {};
    return {
      desktop: Array.isArray(ps.desktop) ? ps.desktop : [],
      'desktop+browser': Array.isArray(ps['desktop+browser']) ? ps['desktop+browser'] : [],
      packed: Array.isArray(ps.packed) && ps.packed.length > 0 ? ps.packed : [...DEFAULT_PACKED_CORE_TOOLS],
      'packed+browser':
        Array.isArray(ps['packed+browser']) && ps['packed+browser'].length > 0
          ? ps['packed+browser']
          : [...DEFAULT_PACKED_BROWSER_TOOLS],
      minimal: Array.isArray(ps.minimal) ? ps.minimal : [],
    };
  }

  function createSettingsToolsController({
    state,
    $,
    t,
    I18N,
    SHARED,
    savePatch,
  } = {}) {
    function getActiveToolsCatalog(settings) {
      const legacy = Array.isArray(state.toolsCatalog) ? state.toolsCatalog : [];
      if (!isPackedProfile(settings?.toolProfile)) {
        return legacy;
      }
      const byName = new Map();
      for (const item of legacy) {
        if (item && typeof item.name === 'string') byName.set(item.name, item);
      }
      for (const item of Array.isArray(state.packedCatalog) ? state.packedCatalog : []) {
        if (item && typeof item.name === 'string') byName.set(item.name, item);
      }
      const orderedNames = new Set(PACKED_SURFACE_ORDER);
      for (const n of state.profileSets?.packed || []) orderedNames.add(n);
      for (const n of state.profileSets?.['packed+browser'] || []) orderedNames.add(n);
      for (const item of Array.isArray(state.packedCatalog) ? state.packedCatalog : []) {
        if (item?.name) orderedNames.add(item.name);
      }
      const result = [];
      for (const name of orderedNames) {
        const existing = byName.get(name);
        const fallback = PACKED_TOOL_FALLBACKS[name];
        if (existing && fallback) {
          result.push({
            ...fallback,
            ...existing,
            description: existing.description || fallback.description,
            params: Array.isArray(existing.params) && existing.params.length > 0 ? existing.params : fallback.params,
          });
        } else if (existing) {
          result.push(existing);
        } else if (fallback) {
          result.push(fallback);
        } else {
          result.push({ name, bytes: 1024, summary: '', description: '', params: [] });
        }
      }
      return result;
    }

    function classifyToolCategory(name) {
      if (/^(apps|list_apps|list_windows|launch_app|kill_app|bring_to_front|set_window_frame|agent_display)$/.test(name)) {
        return t('mcp.cat.windows');
      }
      if (/^(get_window_state|get_desktop_state|verify_state|zoom|get_screen_size|get_accessibility_tree|parse_visual_regions|annotate_screen|wait_for_user_step)$/.test(name)) {
        return t('mcp.cat.observe');
      }
      if (/^(computer|run_steps|run_script|click|double_click|right_click|drag|type_text|press_key|hotkey|set_value|scroll|invoke_menu|move_cursor|get_cursor_position)$/.test(name)) {
        return t('mcp.cat.input');
      }
      if (/^(clipboard_|start_session|end_session|get_session|list_sessions|check_permissions|health_report|get_guide)/.test(name)) {
        return t('mcp.cat.session');
      }
      if (/^(browser|page|get_browser_state|browser_)/.test(name)) {
        return t('mcp.cat.browser');
      }
      if (/^(recording|start_recording|stop_recording|get_recording_state|replay_trajectory|install_ffmpeg)/.test(name)) {
        return t('mcp.cat.recording');
      }
      return t('mcp.cat.misc');
    }

    function computeEffectiveToolSet(settings) {
      const desktopSet = new Set(state.profileSets.desktop || []);
      const desktopBrowserSet = new Set(state.profileSets['desktop+browser'] || []);
      const packedSet = new Set(
        Array.isArray(state.profileSets.packed) && state.profileSets.packed.length > 0
          ? state.profileSets.packed
          : DEFAULT_PACKED_CORE_TOOLS,
      );
      const packedBrowserSet = new Set(
        Array.isArray(state.profileSets['packed+browser']) && state.profileSets['packed+browser'].length > 0
          ? state.profileSets['packed+browser']
          : DEFAULT_PACKED_BROWSER_TOOLS,
      );
      const minimalSet = new Set(state.profileSets.minimal || []);
      const extraSet = new Set(settings.extraTools || []);
      const disableSet = new Set(settings.disableTools || []);

      const isBaseAllowed = (name) => {
        if (settings.toolProfile === 'full') return true;
        if (settings.toolProfile === 'packed') return packedSet.has(name);
        if (settings.toolProfile === 'packed+browser') return packedBrowserSet.has(name);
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

    function renderPackedGuideBanner() {
      const banner = $('packed-guide-banner');
      if (!banner) return;
      const show = Boolean(
        state.driverStatus?.available &&
          state.driverStatus?.capabilities?.packedMcp === true &&
          state.settings &&
          !isPackedProfile(state.settings.toolProfile),
      );
      banner.classList.toggle('hidden', !show);
    }

    function renderPerfSparkline(cs) {
      const p50El = $('perf-p50-val');
      const p95El = $('perf-p95-val');
      const savedEl = $('perf-saved-val');
      const scEl = $('perf-scstream-val');
      const svgEl = $('perf-sparkline-svg');
      const emptyEl = $('perf-sparkline-empty');
      if (!p50El && !svgEl) return;

      const stats = cs && typeof cs === 'object' ? cs : {};
      const savedKb = Math.round((Number(stats.bytesSaved) || 0) / 1024);
      if (p50El) p50El.textContent = stats.p50LatencyMs ? `${stats.p50LatencyMs} ms` : '--';
      if (p95El) p95El.textContent = stats.p95LatencyMs ? `${stats.p95LatencyMs} ms` : '--';
      if (savedEl) savedEl.textContent = `${savedKb} KB`;
      if (scEl) scEl.textContent = String(Number(stats.nativeStreamHits || 0));

      if (!svgEl) return;
      const samples = Array.isArray(stats.recentLatencies)
        ? stats.recentLatencies.map(Number).filter((n) => Number.isFinite(n) && n >= 0)
        : [];
      if (samples.length < 2) {
        svgEl.innerHTML = '';
        emptyEl?.classList.remove('hidden');
        return;
      }
      emptyEl?.classList.add('hidden');

      const W = 360;
      const H = 56;
      const padX = 4;
      const padY = 6;
      const maxVal = Math.max(10, ...samples);
      const minVal = Math.min(...samples);
      const span = Math.max(1, maxVal - minVal);
      const stepX = (W - padX * 2) / Math.max(1, samples.length - 1);

      const pts = samples.map((val, idx) => {
        const x = Math.round((padX + idx * stepX) * 10) / 10;
        const norm = (val - minVal) / span;
        const y = Math.round((H - padY - norm * (H - padY * 2)) * 10) / 10;
        return { x, y };
      });
      const linePts = pts.map((p) => `${p.x},${p.y}`).join(' ');
      const lastPt = pts[pts.length - 1];
      const firstPt = pts[0];
      const areaPts = `${firstPt.x},${H - 2} ${linePts} ${lastPt.x},${H - 2}`;

      svgEl.innerHTML =
        `<defs><linearGradient id="perf-spark-grad" x1="0" y1="0" x2="0" y2="1">` +
        `<stop offset="0%" stop-color="currentColor" stop-opacity="0.28"/>` +
        `<stop offset="100%" stop-color="currentColor" stop-opacity="0.02"/>` +
        `</linearGradient></defs>` +
        `<polygon class="perf-spark-area" points="${areaPts}" fill="url(#perf-spark-grad)"/>` +
        `<polyline class="perf-spark-line" points="${linePts}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>` +
        `<circle class="perf-spark-dot" cx="${lastPt.x}" cy="${lastPt.y}" r="3" fill="currentColor"/>`;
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
      const activeCatalog = getActiveToolsCatalog(state.settings);
      const item =
        activeCatalog.find((x) => x.name === state.selectedToolName) ||
        (state.toolsCatalog || []).find((x) => x.name === state.selectedToolName);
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

    function renderToolsSection() {
      if (!state.settings) return;
      const s = state.settings;
      const packedMode = isPackedProfile(s.toolProfile);

      document.querySelectorAll('#profile-segmented .seg-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.profile === s.toolProfile);
      });

      const policy = computeEffectiveToolSet(s);
      const catalog = getActiveToolsCatalog(s);
      let totalBytes = 0;
      let enabledBytes = 0;
      let enabledCount = 0;
      let overriddenCount = 0;
      const enabledNames = [];

      for (const item of catalog) {
        totalBytes += item.bytes || 0;
        if (policy.isEnabled(item.name)) {
          enabledCount += 1;
          enabledBytes += item.bytes || 0;
          enabledNames.push(item.name);
        }
        if (policy.isOverridden(item.name)) {
          overriddenCount += 1;
        }
      }
      const disabledCount = Math.max(0, catalog.length - enabledCount);

      // Packed MCP status & < 0.77 graceful fallback banner
      const packedBanner = $('mcp-packed-banner');
      const packedBannerTitle = $('mcp-packed-banner-title');
      const packedBannerDesc = $('mcp-packed-banner-desc');
      const surfaceBadge = $('mcp-surface-badge');
      if (surfaceBadge) {
        surfaceBadge.classList.toggle('hidden', !packedMode);
      }
      if (packedBanner) {
        packedBanner.classList.toggle('hidden', !packedMode);
        if (packedMode) {
          const driverCaps = state.driverStatus?.capabilities;
          const driverIncompatible = Boolean(
            state.driverStatus?.available && driverCaps && driverCaps.packedMcp === false,
          );
          const fallbackProfile = s.toolProfile === 'packed+browser' ? 'desktop+browser' : 'desktop';
          packedBanner.classList.toggle('driver-banner-warn', driverIncompatible);
          if (packedBannerTitle) {
            packedBannerTitle.textContent = driverIncompatible
              ? t('mcp.packed.compat_warn_title')
              : t('mcp.packed.banner_title', {
                  count: enabledCount,
                  kb: (enabledBytes / 1024).toFixed(1),
                });
          }
          if (packedBannerDesc) {
            packedBannerDesc.textContent = driverIncompatible
              ? t('mcp.packed.compat_warn_desc', { fallback: fallbackProfile })
              : t('mcp.packed.banner_desc', {
                  tools: enabledNames.join(', '),
                  fallback: fallbackProfile,
                });
          }
        }
      }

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
      const totalPersistedOverrides =
        (Array.isArray(s.extraTools) ? s.extraTools.length : 0) +
        (Array.isArray(s.disableTools) ? s.disableTools.length : 0);
      if ($('btn-clear-overrides')) {
        $('btn-clear-overrides').disabled = overriddenCount === 0 && totalPersistedOverrides === 0;
      }

      const legacyTotalBytes = (state.toolsCatalog || []).reduce((acc, it) => acc + (it?.bytes || 0), 0);
      const baselineBytes = packedMode
        ? legacyTotalBytes > 0
          ? Math.max(legacyTotalBytes, totalBytes)
          : totalBytes
        : totalBytes;
      const ratio = baselineBytes > 0 ? Math.round((enabledBytes / baselineBytes) * 100) : 0;
      const savedPct = baselineBytes > 0 ? Math.max(0, 100 - ratio) : 0;
      $('budget-summary').textContent = catalog.length
        ? t('mcp.budget.summary', {
            enabled: enabledCount,
            total: catalog.length,
            kb: (enabledBytes / 1024).toFixed(1),
          })
        : t('mcp.budget.waiting', { profile: s.toolProfile });
      $('budget-savings').textContent = baselineBytes > 0 ? t('mcp.budget.savings', { pct: savedPct }) : '--';
      $('budget-fill').style.width = `${Math.max(4, Math.min(100, ratio))}%`;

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
      renderPackedGuideBanner();
    }

    function wireEvents() {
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

      $('btn-switch-packed')?.addEventListener('click', () => {
        savePatch({ toolProfile: 'packed' }, t('toast.profile_switched', { profile: 'packed' }));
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
    }

    return {
      isPackedProfile,
      normalizeProfileSets,
      getActiveToolsCatalog,
      classifyToolCategory,
      computeEffectiveToolSet,
      renderToolsSection,
      renderPackedGuideBanner,
      renderPerfSparkline,
      openToolModal,
      closeToolModal,
      renderToolModal,
      setSingleToolEnabled,
      resetSingleToolOverride,
      wireEvents,
    };
  }

  globalScope.AgyCuSettingsTools = {
    createSettingsToolsController,
  };
})(typeof window !== 'undefined' ? window : globalThis);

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
  const CURSOR_STYLES = ['signature_arc', 'spring_settle', 'magnetic', 'comet_swoop', 'adaptive', 'classic'];
  const CURSOR_TIMINGS = ['steady', 'native', 'fitts', 'fixed'];
  const CURSOR_EFFECTS = ['trail', 'glow', 'magnet', 'ripple', 'squish'];
  const CURSOR_BADGES = ['minimal', 'verbose', 'off'];
  const CURSOR_ROTATES = ['heading', 'lean', 'off'];
  const DRIVER_CHECK_KEYS = ['permissions', 'screen', 'pointer', 'typing'];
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
      packed: [...DEFAULT_PACKED_CORE_TOOLS],
      'packed+browser': [...DEFAULT_PACKED_BROWSER_TOOLS],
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

  let toastTimer = null;
  let saveBadgeTimer = null;
  let driverLoadGen = 0;

  function showToast(msg, { error = false } = {}) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.toggle('error', Boolean(error));
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), error ? 3600 : 2600);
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

  function isPackedProfile(profile) {
    return profile === 'packed' || profile === 'packed+browser';
  }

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

  function renderToolsSection() {
    if (!state.settings) return;
    const s = state.settings;
    const packedMode = isPackedProfile(s.toolProfile);
    $('btn-switch-packed')?.addEventListener('click', () => {
      savePatch({ toolProfile: 'packed' }, t('toast.profile_switched', { profile: 'packed' }));
    });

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
    renderToolsSection();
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
    if (!isPackedProfile(state.settings?.toolProfile)) {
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
    renderPerfSparkline(cs);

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

  function formatVersionLabel(ver) {
    const clean = String(ver || '').trim().replace(/^v/i, '');
    return clean ? `v${clean}` : '--';
  }

  function normalizeTriState(val) {
    if (val === true || val === 'on') return 'on';
    if (val === false || val === 'off') return 'off';
    return 'default';
  }

  function normalizeOnOff(val, fallback = 'on') {
    if (val === false || val === 'off') return 'off';
    if (val === true || val === 'on') return 'on';
    return fallback;
  }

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

  function normalizeCursorConfig(raw) {
    const cur = raw?.config?.cursor || raw?.cursor || raw || {};
    const motion = cur.motion && typeof cur.motion === 'object' ? cur.motion : {};
    const rawStyle = String(cur.style ?? motion.style ?? '').trim();
    const style = CURSOR_STYLES.includes(rawStyle) ? rawStyle : 'signature_arc';
    const rawTiming = String(cur.timing ?? motion.timing ?? '').trim();
    const timing = rawTiming === 'default' || !rawTiming
      ? 'steady'
      : CURSOR_TIMINGS.includes(rawTiming)
        ? rawTiming
        : 'steady';
    const rawEffects = cur.effects && typeof cur.effects === 'object'
      ? cur.effects
      : motion.effects && typeof motion.effects === 'object'
        ? motion.effects
        : {};
    const effects = {};
    for (const key of CURSOR_EFFECTS) {
      effects[key] = normalizeTriState(rawEffects[key]);
    }
    const rawBadges = String(cur.badges ?? '').trim();
    const badges = CURSOR_BADGES.includes(rawBadges) ? rawBadges : 'minimal';
    const rawRotate = String(cur.rotate ?? '').trim();
    const rotate = CURSOR_ROTATES.includes(rawRotate) ? rawRotate : 'heading';
    const floatMode = normalizeOnOff(cur.float, 'on');
    const haloMode = normalizeOnOff(cur.halo, 'on');
    return { style, timing, effects, badges, rotate, float: floatMode, halo: haloMode };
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

  function normalizeExtensions(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const id = String(item.id || item.name || '').trim();
      if (!id) continue;
      out.push({
        id,
        displayName: String(item.displayName || item.display_name || id).trim(),
        description: String(item.description || '').trim(),
        installed: Boolean(item.installed),
        activeVersion: String(item.activeVersion || item.active_version || item.version || '').trim(),
        healthy: typeof item.healthy === 'boolean' ? item.healthy : null,
        detail: String(item.detail || '').trim(),
      });
    }
    return out;
  }

  function normalizeDriverStatus(data) {
    if (!data || typeof data !== 'object') {
      return {
        available: false,
        version: '',
        update: {},
        channel: {},
        permissions: null,
        config: null,
        themes: [],
        extensions: [],
        capabilities: null,
      };
    }
    const upd = data.update && typeof data.update === 'object' ? data.update : {};
    const ch = data.channel && typeof data.channel === 'object' ? data.channel : {};
    const version = String(
      data.version || upd.current_version || upd.currentVersion || ch.current_version || ch.currentVersion || '',
    ).trim();
    const available = data.available === false
      ? false
      : Boolean(data.available || version || data.config || data.channel || data.update);
    const currentChannel = String(
      ch.current_channel || ch.currentChannel || ch.channel || upd.current_channel || upd.currentChannel || 'stable',
    ).trim() || 'stable';
    const selectedChannel = String(
      ch.selected_channel || ch.selectedChannel || ch.channel || upd.selected_channel || upd.selectedChannel || currentChannel,
    ).trim() || currentChannel;
    const latestVersion = String(upd.latest_version || upd.latestVersion || version || '').trim();
    const hasUpdate = Boolean(upd.update_available ?? upd.hasUpdate ?? upd.updateAvailable);
    const permsRaw = data.permissions && typeof data.permissions === 'object' ? data.permissions : null;
    const permSrc = permsRaw?.source && typeof permsRaw.source === 'object' ? permsRaw.source : {};
    const permissions = permsRaw
      ? {
          accessibility: typeof permsRaw.accessibility === 'boolean' ? permsRaw.accessibility : null,
          screenRecording:
            typeof permsRaw.screenRecording === 'boolean'
              ? permsRaw.screenRecording
              : typeof permsRaw.screen_recording === 'boolean'
                ? permsRaw.screen_recording
                : null,
          daemonRunning:
            typeof permsRaw.daemonRunning === 'boolean'
              ? permsRaw.daemonRunning
              : typeof permsRaw.daemon_running === 'boolean'
                ? permsRaw.daemon_running
                : null,
          inputMonitoring:
            typeof permsRaw.inputMonitoring === 'boolean'
              ? permsRaw.inputMonitoring
              : typeof permsRaw.input_monitoring === 'boolean'
                ? permsRaw.input_monitoring
                : null,
          secureEventInputEnabled:
            typeof permsRaw.secureEventInputEnabled === 'boolean'
              ? permsRaw.secureEventInputEnabled
              : typeof permsRaw.secure_event_input_enabled === 'boolean'
                ? permsRaw.secure_event_input_enabled
                : null,
          bundleId: String(
            permSrc.bundle_id || permSrc.bundleId || permsRaw.bundleId || permsRaw.bundle_id || '',
          ).trim(),
          responsibleBundleId: String(
            permSrc.responsible_bundle_id ||
              permSrc.responsibleBundleId ||
              permsRaw.responsibleBundleId ||
              permsRaw.responsible_bundle_id ||
              '',
          ).trim(),
        }
      : null;

    const rawCap = data.capabilities && typeof data.capabilities === 'object' ? data.capabilities : null;
    const capabilities = rawCap
      ? {
          packedMcp: Boolean(rawCap.packedMcp ?? rawCap.packed_mcp),
          legacyMcpFlag: Boolean(rawCap.legacyMcpFlag ?? rawCap.legacy_mcp_flag),
        }
      : null;

    return {
      available,
      version,
      update: {
        hasUpdate,
        currentVersion: String(upd.current_version || upd.currentVersion || version || '').trim(),
        latestVersion,
        error: upd.error ? String(upd.error) : '',
      },
      channel: {
        current: currentChannel === 'nightly' ? 'nightly' : 'stable',
        selected: selectedChannel === 'nightly' ? 'nightly' : 'stable',
      },
      permissions,
      cursor: available ? normalizeCursorConfig(data) : null,
      themes: normalizeThemes(data.themes),
      extensions: normalizeExtensions(data.extensions),
      capabilities,
    };
  }

  function isDriverAvailable() {
    return Boolean(state.driverStatus && state.driverStatus.available);
  }

  function normalizeCheckEntryStatus(entry) {
    if (entry === true) return 'pass';
    if (entry === false) return 'fail';
    if (typeof entry === 'string') {
      const s = entry.toLowerCase();
      if (s === 'pass' || s === 'passed' || s === 'ok' || s === 'true') return 'pass';
      if (s === 'skip' || s === 'skipped' || s === 'n/a') return 'skip';
      if (s === 'fail' || s === 'failed' || s === 'error' || s === 'false') return 'fail';
      return 'idle';
    }
    if (!entry || typeof entry !== 'object') return 'idle';
    if (entry.skipped === true || String(entry.status || '').toLowerCase() === 'skipped' || String(entry.status || '').toLowerCase() === 'skip') {
      return 'skip';
    }
    if (typeof entry.passed === 'boolean') return entry.passed ? 'pass' : 'fail';
    if (typeof entry.ok === 'boolean') return entry.ok ? 'pass' : 'fail';
    if (typeof entry.status === 'string') return normalizeCheckEntryStatus(entry.status);
    return 'idle';
  }

  const CHECK_STATUS_RANK = Object.freeze({ idle: 0, pass: 1, skip: 2, fail: 3 });

  function mergeCheckStatus(current, next) {
    const curRank = CHECK_STATUS_RANK[current] ?? 0;
    const nextRank = CHECK_STATUS_RANK[next] ?? 0;
    return nextRank > curRank ? next : current;
  }

  function classifySelfTestKey(rawKey) {
    const keyRaw = String(rawKey || '').trim().toLowerCase();
    if (!keyRaw) return '';
    // Classify screen_recording / screen_rec / screen_capture permission checks BEFORE screen_read.
    if (
      keyRaw.includes('perm') ||
      keyRaw.includes('tcc') ||
      keyRaw.includes('access') ||
      /screen[_\s-]*(recording|rec|capture)/.test(keyRaw)
    ) {
      return 'permissions';
    }
    if (
      keyRaw.includes('screen_read') ||
      keyRaw.includes('screen') ||
      keyRaw.includes('capture') ||
      keyRaw.includes('display')
    ) {
      return 'screen';
    }
    if (keyRaw.includes('point') || keyRaw.includes('cursor') || keyRaw.includes('mouse')) {
      return 'pointer';
    }
    if (
      (keyRaw.includes('typ') && keyRaw !== 'type') ||
      keyRaw.includes('text') ||
      (keyRaw.includes('key') && keyRaw !== 'key')
    ) {
      return 'typing';
    }
    return '';
  }

  function normalizeSelfTestResult(data) {
    const checks = { permissions: 'idle', screen: 'idle', pointer: 'idle', typing: 'idle' };
    const sourceChecks =
      data?.checks ??
      data?.result?.checks ??
      data?.result?.steps ??
      data?.parsed?.checks ??
      (data?.result && typeof data.result === 'object' ? data.result : null);
    if (Array.isArray(sourceChecks)) {
      for (const item of sourceChecks) {
        const keyRaw = String(item?.id || item?.key || item?.name || item?.check || '').toLowerCase();
        const st = normalizeCheckEntryStatus(item);
        const bucket = classifySelfTestKey(keyRaw);
        if (bucket) {
          checks[bucket] = mergeCheckStatus(checks[bucket], st);
        }
      }
    } else if (sourceChecks && typeof sourceChecks === 'object') {
      for (const [k, v] of Object.entries(sourceChecks)) {
        const bucket = DRIVER_CHECK_KEYS.includes(k) ? k : classifySelfTestKey(k);
        if (bucket) {
          checks[bucket] = mergeCheckStatus(checks[bucket], normalizeCheckEntryStatus(v));
        }
      }
    }

    const vals = Object.values(checks);
    const hasStructured = vals.some((v) => v !== 'idle');
    const explicitPassed = typeof data?.passed === 'boolean'
      ? data.passed
      : typeof data?.result?.passed === 'boolean'
        ? data.result.passed
        : typeof data?.healthy === 'boolean'
          ? data.healthy
          : Number.isInteger(data?.exitCode)
            ? data.exitCode === 0
            : null;
    const passed = explicitPassed !== null
      ? explicitPassed && !vals.includes('fail')
      : hasStructured && !vals.includes('fail');

    const rawText = [data?.stdout, data?.stderr]
      .filter((x) => typeof x === 'string' && x.trim())
      .join('\n')
      .trim() ||
      (typeof data?.output === 'string' && data.output.trim() ? data.output.trim() : '') ||
      JSON.stringify(data?.result || data?.checks || data || {}, null, 2);

    return { passed, checks, rawText };
  }

  function disarmDriverUpdate() {
    clearTimeout(state.driverUpdateArmTimer);
    state.driverUpdateArmTimer = null;
    state.driverUpdateArmed = false;
  }

  function renderDriverCockpit() {
    const card = $('card-driver-cockpit');
    if (!card) return;

    const st = state.driverStatus;
    const loading = state.driverLoading;
    const available = isDriverAvailable();
    const versionEl = $('driver-cockpit-version');
    const pillEl = $('driver-update-pill');
    const packedCapPill = $('driver-packed-cap-pill');
    const extPillEl = $('driver-ext-status-pill');
    const extDescEl = $('driver-ext-desc');
    const extListEl = $('driver-ext-list');
    const loadBanner = $('driver-cockpit-loading');
    const offBanner = $('driver-cockpit-offline');
    const detailEl = $('driver-version-detail');
    const checkBtn = $('btn-driver-check-update');
    const applyBtn = $('btn-driver-apply-update');
    const refreshBtn = $('btn-driver-refresh');
    const channelDesc = $('driver-channel-desc');
    const testBtn = $('btn-driver-selftest');
    const diagBtn = $('btn-driver-diagnose');
    const diagCopyBtn = $('btn-driver-diagnose-copy');

    if (refreshBtn) {
      refreshBtn.disabled = loading;
      refreshBtn.classList.toggle('is-spinning', Boolean(loading));
    }
    loadBanner?.classList.toggle('hidden', !loading);
    offBanner?.classList.toggle('hidden', loading || available);
    card.classList.toggle('is-offline', !loading && !available);

    if (versionEl) {
      versionEl.textContent = available ? formatVersionLabel(st.version) : '--';
    }

    if (packedCapPill) {
      const showPackedCap = Boolean(available && !loading && st?.capabilities?.packedMcp === true);
      packedCapPill.classList.toggle('hidden', !showPackedCap);
      if (showPackedCap) {
        packedCapPill.textContent = t('settings.driver.cap_packed');
      }
    }

    if (pillEl) {
      if (loading) {
        pillEl.textContent = t('settings.driver.status_loading');
        pillEl.className = 'status-pill';
      } else if (!available) {
        pillEl.textContent = t('settings.driver.status_offline');
        pillEl.className = 'status-pill warn';
      } else if (st.update?.error) {
        pillEl.textContent = t('settings.driver.status_error');
        pillEl.className = 'status-pill warn';
      } else if (st.update?.hasUpdate) {
        pillEl.textContent = t('settings.driver.status_update_avail', {
          ver: String(st.update.latestVersion || '').replace(/^v/i, ''),
        });
        pillEl.className = 'status-pill ok';
      } else {
        pillEl.textContent = t('settings.driver.status_latest');
        pillEl.className = 'status-pill ok';
      }
    }

    const activeChannel = st?.channel?.selected || 'stable';
    const runningChannel = st?.channel?.current || activeChannel;
    const channelDiffers = available && activeChannel !== runningChannel;
    const showApply = available && (Boolean(st?.update?.hasUpdate) || channelDiffers);

    if (!state.driverUserToggled && !loading) {
      state.driverCollapsed = available && !showApply && !st?.update?.error;
    }
    syncCollapsibleCard('card-driver-cockpit', 'btn-driver-toggle', 'btn-driver-toggle-label', state.driverCollapsed);

    if (detailEl) {
      if (loading) {
        detailEl.textContent = t('settings.driver.loading');
      } else if (!available) {
        detailEl.textContent = state.driverError
          ? t('settings.driver.load_fail', { err: state.driverError })
          : t('settings.driver.offline_desc');
      } else if (st.update?.error) {
        detailEl.textContent = t('settings.driver.version_detail_err', { err: st.update.error });
      } else if (st.update?.hasUpdate) {
        detailEl.textContent = t('settings.driver.version_detail_update', {
          latest: String(st.update.latestVersion || '').replace(/^v/i, ''),
          cur: String(st.update.currentVersion || st.version || '').replace(/^v/i, ''),
          channel: activeChannel,
        });
      } else {
        detailEl.textContent = t('settings.driver.version_detail_latest', { channel: activeChannel });
      }
    }

    if (checkBtn) {
      checkBtn.disabled = !available || loading || state.driverUpdateBusy;
      checkBtn.textContent = loading ? t('settings.driver.checking') : t('settings.driver.check_update');
    }

    if (applyBtn) {
      applyBtn.classList.toggle('hidden', !showApply);
      applyBtn.disabled = !showApply || state.driverUpdateBusy || loading;
      applyBtn.classList.toggle('armed', state.driverUpdateArmed && !state.driverUpdateBusy);
      applyBtn.textContent = state.driverUpdateBusy
        ? t('settings.driver.applying')
        : state.driverUpdateArmed
          ? t('settings.driver.apply_confirm')
          : t('settings.driver.apply_update');
    }

    if (channelDesc) {
      channelDesc.textContent = channelDiffers
        ? t('settings.driver.channel_pending', { selected: activeChannel, current: runningChannel })
        : t('settings.driver.channel_desc');
    }

    document.querySelectorAll('#driver-channel-segmented .compact-seg-btn').forEach((btn) => {
      const chVal = btn.dataset.channel;
      btn.classList.toggle('active', available && chVal === activeChannel);
      btn.disabled = !available || loading || state.driverChannelBusy || state.driverUpdateBusy;
    });

    // Optional Extensions (read-only cua-perception status)
    if (extPillEl || extDescEl || extListEl) {
      const extensions = Array.isArray(st?.extensions) ? st.extensions : [];
      if (extListEl) {
        extListEl.innerHTML = '';
        extListEl.classList.add('hidden');
      }
      if (loading) {
        if (extPillEl) {
          extPillEl.textContent = t('settings.driver.status_loading');
          extPillEl.className = 'status-pill';
        }
        if (extDescEl) extDescEl.textContent = t('settings.driver.ext_desc_default');
      } else if (!available) {
        if (extPillEl) {
          extPillEl.textContent = t('settings.driver.status_offline');
          extPillEl.className = 'status-pill warn';
        }
        if (extDescEl) extDescEl.textContent = t('settings.driver.ext_desc_default');
      } else if (extensions.length === 0) {
        const supportsExtensions = st?.capabilities?.packedMcp === true;
        if (extPillEl) {
          extPillEl.textContent = supportsExtensions
            ? t('settings.driver.ext_not_installed')
            : t('settings.driver.ext_unsupported');
          extPillEl.className = 'status-pill';
        }
        if (extDescEl) {
          extDescEl.textContent = supportsExtensions
            ? t('settings.driver.ext_desc_default')
            : t('settings.driver.ext_desc_unsupported');
        }
      } else {
        const primary = extensions.find((e) => e.id === 'cua-perception') || extensions[0];
        if (primary.installed) {
          if (primary.healthy === false) {
            if (extPillEl) {
              extPillEl.textContent = t('settings.driver.ext_installed_warn');
              extPillEl.className = 'status-pill warn';
            }
          } else {
            if (extPillEl) {
              extPillEl.textContent = primary.activeVersion
                ? t('settings.driver.ext_installed_ver', { ver: formatVersionLabel(primary.activeVersion) })
                : t('settings.driver.ext_installed');
              extPillEl.className = 'status-pill ok';
            }
          }
          if (extDescEl) {
            const baseDesc =
              primary.healthy === false
                ? t('settings.driver.ext_desc_unhealthy')
                : t('settings.driver.ext_desc_installed');
            extDescEl.textContent = primary.detail ? `${baseDesc} (${primary.detail})` : baseDesc;
          }
        } else {
          if (extPillEl) {
            extPillEl.textContent = t('settings.driver.ext_not_installed');
            extPillEl.className = 'status-pill';
          }
          if (extDescEl) {
            extDescEl.textContent = t('settings.driver.ext_desc_default');
          }
        }
        if (extListEl && extensions.length > 1) {
          extListEl.classList.remove('hidden');
          for (const ext of extensions) {
            const chip = document.createElement('span');
            chip.className = `driver-ext-chip${
              ext.installed ? (ext.healthy === false ? ' is-warn' : ' is-installed') : ''
            }`;
            const statusTxt = ext.installed
              ? ext.activeVersion
                ? formatVersionLabel(ext.activeVersion)
                : t('settings.driver.ext_installed')
              : t('settings.driver.ext_not_installed');
            chip.textContent = `${ext.displayName || ext.id} · ${statusTxt}`;
            extListEl.append(chip);
          }
        }
      }
    }

    if (testBtn) {
      testBtn.disabled = !available || loading || state.driverTestBusy;
      testBtn.textContent = state.driverTestBusy
        ? t('settings.driver.selftest_busy')
        : t('settings.driver.selftest_run');
    }

    const testChecks = state.driverTestResult?.checks || {};
    for (const key of DRIVER_CHECK_KEYS) {
      const pill = $(`driver-check-${key}`);
      if (!pill) continue;
      const status = testChecks[key] || 'idle';
      pill.classList.remove('pass', 'fail', 'skip');
      if (status === 'pass' || status === 'fail' || status === 'skip') {
        pill.classList.add(status);
      }
      const stateSpan = pill.querySelector('.check-state');
      if (stateSpan) {
        stateSpan.textContent = t(`settings.driver.check_status_${status}`);
      }
    }

    const testDetails = $('driver-selftest-details');
    const testRawEl = $('driver-selftest-raw');
    if (testDetails && testRawEl) {
      const hasRaw = Boolean(state.driverTestResult?.rawText);
      testDetails.classList.toggle('hidden', !hasRaw);
      if (hasRaw) {
        testRawEl.textContent = state.driverTestResult.rawText;
        testRawEl.classList.toggle('warn', state.driverTestResult.passed === false);
      }
    }

    // Permissions attribution block
    const p = st?.permissions || null;
    if ($('driver-tcc-bundle')) {
      $('driver-tcc-bundle').textContent = p?.bundleId || '--';
    }
    if ($('driver-tcc-responsible')) {
      $('driver-tcc-responsible').textContent = p?.responsibleBundleId || '--';
    }
    if ($('driver-tcc-daemon')) {
      $('driver-tcc-daemon').textContent = p && typeof p.daemonRunning === 'boolean'
        ? p.daemonRunning
          ? t('settings.driver.tcc_daemon_up')
          : t('settings.driver.tcc_daemon_down')
        : '--';
    }
    if ($('driver-tcc-status')) {
      if (p && (typeof p.accessibility === 'boolean' || typeof p.screenRecording === 'boolean')) {
        $('driver-tcc-status').textContent = p.accessibility && p.screenRecording
          ? t('settings.driver.tcc_ok')
          : t('settings.driver.tcc_partial', {
              acc: p.accessibility ? '✓' : '✕',
              scr: p.screenRecording ? '✓' : '✕',
            });
      } else {
        $('driver-tcc-status').textContent = '--';
      }
    }
    const inputMonEl = $('driver-tcc-input-monitoring');
    if (inputMonEl) {
      if (p && typeof p.inputMonitoring === 'boolean') {
        inputMonEl.textContent = p.inputMonitoring
          ? t('settings.driver.tcc_input_mon_granted')
          : t('settings.driver.tcc_input_mon_optional');
      } else {
        inputMonEl.textContent = '--';
      }
    }
    const secureInputEl = $('driver-tcc-secure-input');
    if (secureInputEl) {
      if (p && typeof p.secureEventInputEnabled === 'boolean') {
        secureInputEl.textContent = p.secureEventInputEnabled
          ? t('settings.driver.tcc_secure_input_active')
          : t('settings.driver.tcc_secure_input_inactive');
        secureInputEl.classList.toggle('is-warn', p.secureEventInputEnabled === true);
      } else {
        secureInputEl.textContent = '--';
        secureInputEl.classList.remove('is-warn');
      }
    }

    if (diagBtn) {
      diagBtn.disabled = !available || loading || state.driverDiagnoseBusy;
      diagBtn.textContent = state.driverDiagnoseBusy
        ? t('settings.driver.diagnose_busy')
        : t('settings.driver.diagnose_run');
    }

    const hasDiagText = Boolean(state.driverDiagnoseText);
    if (diagCopyBtn) {
      diagCopyBtn.classList.toggle('hidden', !hasDiagText);
      diagCopyBtn.disabled = !hasDiagText;
    }
    const diagDetails = $('driver-diagnose-details');
    const diagOut = $('driver-diagnose-output');
    if (diagDetails && diagOut) {
      diagDetails.classList.toggle('hidden', !hasDiagText);
      if (hasDiagText) {
        diagOut.textContent = state.driverDiagnoseText;
      }
    }
    renderPackedGuideBanner();
  }

  function renderCursorWorkshop() {
    const card = $('card-cursor-workshop');
    if (!card) return;

    const loading = state.driverLoading;
    const available = isDriverAvailable();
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

  async function loadDriverStatus({ force = false, silent = true } = {}) {
    const gen = ++driverLoadGen;
    state.driverLoading = true;
    state.driverError = '';
    renderDriverCockpit();
    renderCursorWorkshop();
    try {
      const url = force ? '/api/driver/status?force=1' : '/api/driver/status';
      const res = await apiFetch(url);
      const data = await res.json().catch(() => ({}));
      if (gen !== driverLoadGen) return;
      if (!res.ok || data?.ok === false) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      const normalized = normalizeDriverStatus(data);
      state.driverStatus = normalized;
      if (normalized.cursor) {
        state.cursorConfig = normalized.cursor;
      }
      state.cursorThemes = normalized.themes || [];
      if (!silent) {
        if (!normalized.available) {
          showToast(t('settings.driver.offline_title'), { error: true });
        } else if (normalized.update?.error) {
          showToast(t('settings.driver.version_detail_err', { err: normalized.update.error }), { error: true });
        } else if (normalized.update?.hasUpdate) {
          showToast(t('settings.driver.status_update_avail', {
            ver: String(normalized.update.latestVersion || '').replace(/^v/i, ''),
          }));
        } else {
          showToast(t('settings.driver.status_latest'));
        }
      }
    } catch (err) {
      if (gen !== driverLoadGen) return;
      state.driverError = err.message || 'unavailable';
      state.driverStatus = normalizeDriverStatus({ available: false });
      state.cursorThemes = [];
      if (!silent) {
        showToast(t('settings.driver.load_fail', { err: state.driverError }), { error: true });
      }
    } finally {
      if (gen === driverLoadGen) {
        state.driverLoading = false;
        renderDriverCockpit();
        renderCursorWorkshop();
        if (state.settings) renderToolsSection();
      }
    }
  }

  async function switchDriverChannel(nextChannel) {
    if (!isDriverAvailable() || state.driverChannelBusy || state.driverUpdateBusy) return;
    if (nextChannel !== 'stable' && nextChannel !== 'nightly') return;
    if (state.driverStatus?.channel?.selected === nextChannel) return;

    state.driverChannelBusy = true;
    renderDriverCockpit();
    try {
      const res = await apiFetch('/api/driver/channel', {
        method: 'POST',
        body: JSON.stringify({ channel: nextChannel }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.ok === false) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      const chObj = data.channel && typeof data.channel === 'object' ? data.channel : {};
      const selected = String(chObj.selected_channel || chObj.selectedChannel || (typeof data.channel === 'string' ? data.channel : nextChannel));
      const current = String(chObj.current_channel || chObj.currentChannel || state.driverStatus.channel.current || 'stable');
      state.driverStatus.channel = {
        current: current === 'nightly' ? 'nightly' : 'stable',
        selected: selected === 'nightly' ? 'nightly' : 'stable',
      };
      disarmDriverUpdate();
      flashSaved();
      showToast(t('settings.driver.channel_switched', { channel: state.driverStatus.channel.selected }));
    } catch (err) {
      showToast(t('settings.driver.channel_fail', { err: err.message || 'failed' }), { error: true });
    } finally {
      state.driverChannelBusy = false;
      renderDriverCockpit();
    }
  }

  async function triggerDriverApplyUpdate() {
    if (!isDriverAvailable() || state.driverUpdateBusy) return;
    if (!state.driverUpdateArmed) {
      state.driverUpdateArmed = true;
      renderDriverCockpit();
      clearTimeout(state.driverUpdateArmTimer);
      state.driverUpdateArmTimer = setTimeout(() => {
        state.driverUpdateArmed = false;
        state.driverUpdateArmTimer = null;
        renderDriverCockpit();
      }, 4500);
      return;
    }

    disarmDriverUpdate();
    state.driverUpdateBusy = true;
    renderDriverCockpit();
    try {
      const res = await apiFetch('/api/driver/update', {
        method: 'POST',
        body: JSON.stringify({ apply: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.ok === false) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      const newVer =
        data.newVersion ||
        data.version ||
        data.latestVersion ||
        data.result?.new_version ||
        data.result?.latest_version ||
        data.result?.version ||
        data.result?.current_version ||
        state.driverStatus?.update?.latestVersion ||
        '';
      if (data.alreadyLatest || data.updated === false || data.result?.updated === false) {
        showToast(t('settings.driver.update_latest'));
      } else {
        showToast(t('settings.driver.update_ok', { ver: formatVersionLabel(newVer) }));
      }
      await loadDriverStatus({ force: true, silent: true });
      void loadDiagnostics({ force: true });
    } catch (err) {
      showToast(t('settings.driver.update_fail', { err: err.message || 'failed' }), { error: true });
    } finally {
      state.driverUpdateBusy = false;
      renderDriverCockpit();
    }
  }

  async function runDriverSelfTest() {
    if (!isDriverAvailable() || state.driverTestBusy) return;
    state.driverTestBusy = true;
    renderDriverCockpit();
    try {
      const res = await apiFetch('/api/driver/test', {
        method: 'POST',
        body: '{}',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.ok === false) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      state.driverTestResult = normalizeSelfTestResult(data);
      if (state.driverTestResult.passed) {
        showToast(t('settings.driver.selftest_pass'));
      } else {
        showToast(t('settings.driver.selftest_fail'), { error: true });
      }
    } catch (err) {
      state.driverTestResult = {
        passed: false,
        checks: { permissions: 'fail', screen: 'fail', pointer: 'fail', typing: 'fail' },
        rawText: t('settings.driver.selftest_err', { err: err.message || 'failed' }),
      };
      showToast(t('settings.driver.selftest_err', { err: err.message || 'failed' }), { error: true });
    } finally {
      state.driverTestBusy = false;
      renderDriverCockpit();
    }
  }

  async function runDriverDiagnose() {
    if (!isDriverAvailable() || state.driverDiagnoseBusy) return;
    state.driverDiagnoseBusy = true;
    renderDriverCockpit();
    try {
      const res = await apiFetch('/api/driver/diagnose', {
        method: 'POST',
        body: '{}',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.ok === false) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      const text =
        (typeof data.report === 'string' && data.report.trim()) ||
        (typeof data.output === 'string' && data.output.trim()) ||
        (typeof data.text === 'string' && data.text.trim()) ||
        [data.stdout, data.stderr].filter((s) => typeof s === 'string' && s.trim()).join('\n').trim() ||
        'OK';
      state.driverDiagnoseText = text;
      renderDriverCockpit();
      const detailsEl = $('driver-diagnose-details');
      if (detailsEl) detailsEl.open = true;
    } catch (err) {
      showToast(t('settings.driver.diagnose_fail', { err: err.message || 'failed' }), { error: true });
    } finally {
      state.driverDiagnoseBusy = false;
      renderDriverCockpit();
    }
  }

  async function mutateCursorConfig(patch, { isReset = false } = {}) {
    if (!isDriverAvailable() || state.cursorBusy) return;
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

  async function loadDiagnostics({ force = false } = {}) {
    try {
      const diagUrl = force ? '/api/diagnostics?force=1' : '/api/diagnostics';
      const diagRes = await apiFetch(diagUrl);
      const diagData = await diagRes.json().catch(() => ({}));
      if (diagRes.ok && diagData?.ok) {
        state.diagnostics = diagData;
        renderDiagnostics();
        renderDriverCockpit();
        renderCursorWorkshop();
      }
    } catch {
      // Non-fatal: keep existing diagnostics snapshot.
    }
  }

  async function loadAll({ force = false, awaitDriver = false } = {}) {
    const driverPromise = loadDriverStatus({ force, silent: true });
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
        const ps = setData.profileSets || {};
        state.profileSets = {
          desktop: ps.desktop || [],
          'desktop+browser': ps['desktop+browser'] || [],
          packed: Array.isArray(ps.packed) && ps.packed.length > 0 ? ps.packed : [...DEFAULT_PACKED_CORE_TOOLS],
          'packed+browser':
            Array.isArray(ps['packed+browser']) && ps['packed+browser'].length > 0
              ? ps['packed+browser']
              : [...DEFAULT_PACKED_BROWSER_TOOLS],
          minimal: ps.minimal || [],
        };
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
          await loadDriverStatus({ force: true, silent: true });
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
        closeToolModal();
        return;
      }
      if (activeEl && activeEl.id === 'tool-search' && activeEl.value) {
        activeEl.value = '';
        state.searchQuery = '';
        renderToolsSection();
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

    // Section III #11: cua-driver Runtime Cockpit events
    $('btn-driver-refresh')?.addEventListener('click', () => {
      void loadDriverStatus({ force: true, silent: false });
    });
    $('btn-driver-check-update')?.addEventListener('click', () => {
      void loadDriverStatus({ force: true, silent: false });
    });
    $('btn-driver-apply-update')?.addEventListener('click', () => {
      void triggerDriverApplyUpdate();
    });
    document.querySelectorAll('#driver-channel-segmented [data-channel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void switchDriverChannel(btn.dataset.channel);
      });
    });
    $('btn-driver-selftest')?.addEventListener('click', () => {
      void runDriverSelfTest();
    });
    $('btn-driver-diagnose')?.addEventListener('click', () => {
      void runDriverDiagnose();
    });
    $('btn-driver-diagnose-copy')?.addEventListener('click', async () => {
      if (!state.driverDiagnoseText) return;
      try {
        await navigator.clipboard.writeText(state.driverDiagnoseText);
        showToast(t('settings.driver.diagnose_copied'));
      } catch {
        showToast(t('toast.copy_failed'), { error: true });
      }
    });

    document.querySelectorAll('[data-copy-tcc]').forEach((cell) => {
      cell.addEventListener('click', async () => {
        const which = cell.dataset.copyTcc;
        const valEl = which === 'bundle' ? $('driver-tcc-bundle') : $('driver-tcc-responsible');
        const val = String(valEl?.textContent || '').trim();
        if (!val || val === '--') return;
        const label = which === 'bundle' ? t('settings.driver.tcc_bundle') : t('settings.driver.tcc_responsible');
        try {
          await navigator.clipboard.writeText(val);
          showToast(t('settings.driver.tcc_copied', { label, value: val }));
        } catch {
          showToast(t('toast.copy_failed'), { error: true });
        }
      });
    });

    // Section III #11: Virtual Cursor Workshop events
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

    // On-demand `cua-driver doctor` health check
    $('btn-run-doctor')?.addEventListener('click', async () => {
      const btn = $('btn-run-doctor');
      const outEl = $('doctor-output');
      if (!btn || btn.disabled) return;
      btn.disabled = true;
      btn.textContent = t('ops.doctor.busy');
      try {
        const res = await apiFetch('/api/diagnostics/doctor', { method: 'POST', body: '{}' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        const text = [data.stdout, data.stderr].filter(Boolean).join('\n').trim() || 'OK';
        const healthy = data.healthy !== false && (!Number.isInteger(data.exitCode) || data.exitCode === 0);
        if (outEl) {
          outEl.textContent = text;
          outEl.classList.toggle('warn', !healthy);
          outEl.classList.remove('hidden');
        }
        if (!healthy) {
          showToast(t('ops.doctor.warn_exit', { code: data.exitCode ?? 1 }), { error: true });
        }
      } catch (err) {
        if (outEl) {
          outEl.textContent = t('ops.doctor.failed', { err: err.message || 'failed' });
          outEl.classList.add('warn');
          outEl.classList.remove('hidden');
        }
        showToast(t('ops.doctor.failed', { err: err.message || 'failed' }), { error: true });
      } finally {
        btn.disabled = false;
        btn.textContent = t('settings.driver.doctor_btn');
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
        await navigator.clipboard.writeText(text);
        showToast(t('toast.diag_copied'));
      } catch {
        showToast(t('toast.copy_failed'), { error: true });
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
        void loadDriverStatus({ force: true, silent: true });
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
        renderToolsSection();
        renderPackedGuideBanner();
      }
      if (state.resetArmed && $('btn-reset-all')) {
        $('btn-reset-all').textContent = t('host.reset.confirm');
      }
      if (state.diagnostics) renderDiagnostics();
      renderDoubleEscMonitorHint();
      renderUpdateState();
      renderDriverCockpit();
      renderCursorWorkshop();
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

// Tools Policy Catalog, Packed Guide Banner, Perf Sparkline + Waterfall & Tool Detail Modal (`src/sidecar/ui/settings-tools.js`).
// Classic non-module IIFE (zero ES module imports) so it runs identically in Electron plugin://, WKWebView, and Chromium.
(function (globalScope) {
  const DEFAULT_PACKED_CORE_TOOLS = ['apps', 'computer', 'annotate_screen', 'wait_for_user_step'];
  const DEFAULT_PACKED_BROWSER_TOOLS = ['apps', 'computer', 'browser', 'annotate_screen', 'wait_for_user_step'];
  const PACKED_SURFACE_ORDER = ['apps', 'computer', 'browser', 'annotate_screen', 'wait_for_user_step'];

  // Exact cua-driver 0.88.2 legacy tool catalog (38 upstream tools + 2 local synthetic coaching tools).
  const FALLBACK_TOOLS = Object.freeze([
    // App & Window Management (7)
    { name: 'list_apps', bytes: 820, summary: 'List running desktop applications and process IDs.', description: '', params: [] },
    { name: 'list_windows', bytes: 1120, summary: 'List visible windows with PID, window ID, bounds, and title.', description: '', params: [] },
    { name: 'launch_app', bytes: 980, summary: 'Launch or activate an application by name or bundle ID.', description: '', params: [] },
    { name: 'kill_app', bytes: 760, summary: 'Terminate an application process by PID or name.', description: '', params: [] },
    { name: 'bring_to_front', bytes: 840, summary: 'Bring a target application or window to the foreground.', description: '', params: [] },
    { name: 'set_window_frame', bytes: 1240, summary: 'Move or resize a window to exact coordinates or display bounds.', description: '', params: [] },
    { name: 'agent_display', bytes: 1560, summary: 'Create, inspect, or remove isolated macOS virtual displays.', description: '', params: [] },

    // Observation & Perception (3)
    { name: 'get_window_state', bytes: 2950, summary: 'Capture window screenshot and structured accessibility tree with stage timings.', description: '', params: [] },
    { name: 'get_desktop_state', bytes: 1480, summary: 'Inspect active displays, screens, and top-level desktop windows.', description: '', params: [] },
    { name: 'parse_visual_regions', bytes: 1640, summary: 'Detect visual UI text and icon regions using cua-perception.', description: '', params: [] },

    // Batched & Direct Input + Native Menus (9)
    { name: 'run_steps', bytes: 3200, summary: 'Execute a batch of ordered UI actions with optional observation.', description: '', params: [] },
    { name: 'click', bytes: 1850, summary: 'Click a UI element or pixel coordinate (supports count, button, modifiers).', description: '', params: [] },
    { name: 'hover', bytes: 1120, summary: 'Hover the pointer over a UI element or coordinate.', description: '', params: [] },
    { name: 'drag', bytes: 1460, summary: 'Drag from a source point or element to a destination point.', description: '', params: [] },
    { name: 'scroll', bytes: 1280, summary: 'Scroll horizontally or vertically inside a target window.', description: '', params: [] },
    { name: 'type_text', bytes: 1160, summary: 'Type text into the focused field of a target window.', description: '', params: [] },
    { name: 'press_key', bytes: 1240, summary: 'Press a single key or modifier key chord in a target window.', description: '', params: [] },
    { name: 'set_value', bytes: 1180, summary: 'Set the accessibility value of an input control directly.', description: '', params: [] },
    { name: 'invoke_menu', bytes: 1320, summary: 'Invoke a native application menu bar item by menu path.', description: '', params: [] },

    // Clipboard (2)
    { name: 'clipboard_read', bytes: 680, summary: 'Read current text content from the system clipboard.', description: '', params: [] },
    { name: 'clipboard_write', bytes: 740, summary: 'Write text content to the system clipboard.', description: '', params: [] },

    // Session & Recording (7)
    { name: 'start_session', bytes: 1140, summary: 'Start a named background automation session.', description: '', params: [] },
    { name: 'end_session', bytes: 820, summary: 'End an automation session and release held resources.', description: '', params: [] },
    { name: 'get_session', bytes: 780, summary: 'Inspect metadata and status of an automation session.', description: '', params: [] },
    { name: 'list_sessions', bytes: 720, summary: 'List active automation sessions on the current lease.', description: '', params: [] },
    { name: 'start_recording', bytes: 1220, summary: 'Start recording a target window session to video.', description: '', params: [] },
    { name: 'stop_recording', bytes: 840, summary: 'Stop an active session recording and finalize output.', description: '', params: [] },
    { name: 'get_recording_state', bytes: 760, summary: 'Check whether session recording is currently active.', description: '', params: [] },

    // Config, Agent Cursor & Diagnostics (7)
    { name: 'get_config', bytes: 780, summary: 'Read persistent cua-driver runtime configuration.', description: '', params: [] },
    { name: 'set_config', bytes: 1360, summary: 'Update persistent cua-driver runtime configuration keys.', description: '', params: [] },
    { name: 'set_agent_cursor', bytes: 960, summary: 'Enable, disable, or configure the agent cursor overlay.', description: '', params: [] },
    { name: 'get_agent_cursor_state', bytes: 740, summary: 'Inspect current agent cursor state and badge setting.', description: '', params: [] },
    { name: 'check_permissions', bytes: 860, summary: 'Check Accessibility, Screen Recording, and TCC permission status.', description: '', params: [] },
    { name: 'health_report', bytes: 920, summary: 'Collect daemon health, capture readiness, and runtime telemetry.', description: '', params: [] },
    { name: 'check_for_update', bytes: 780, summary: 'Check whether a newer cua-driver release is available.', description: '', params: [] },

    // Browser (3)
    { name: 'browser_prepare', bytes: 1380, summary: 'Prepare a browser session or existing-profile grant for CDP control.', description: '', params: [] },
    { name: 'get_browser_state', bytes: 1420, summary: 'Inspect open browser tabs, active URL, and page accessibility tree.', description: '', params: [] },
    { name: 'browser_cdp', bytes: 1680, summary: 'Run structured Chrome DevTools Protocol actions on a prepared browser.', description: '', params: [] },

    // Local Synthetic Guidance & Interactive Coaching (2)
    { name: 'annotate_screen', bytes: 1126, summary: 'Draw non-blocking highlight boxes, arrows, dots, and step labels on screen without clicking.', description: '', params: [] },
    { name: 'wait_for_user_step', bytes: 1024, summary: 'Pause for interactive user guidance step with manual Next/Skip/Cancel or automatic window-change detection.', description: '', params: [] },
  ]);

  const FALLBACK_BROWSER_TOOLS = Object.freeze(['browser_prepare', 'get_browser_state', 'browser_cdp']);

  const FALLBACK_DESKTOP_TOOLS = Object.freeze([
    'list_apps',
    'list_windows',
    'launch_app',
    'kill_app',
    'bring_to_front',
    'set_window_frame',
    'agent_display',
    'get_window_state',
    'get_desktop_state',
    'parse_visual_regions',
    'run_steps',
    'click',
    'hover',
    'drag',
    'scroll',
    'type_text',
    'press_key',
    'set_value',
    'invoke_menu',
    'clipboard_read',
    'clipboard_write',
    'start_session',
    'end_session',
    'get_session',
    'list_sessions',
    'start_recording',
    'stop_recording',
    'get_recording_state',
    'get_config',
    'set_config',
    'set_agent_cursor',
    'get_agent_cursor_state',
    'check_permissions',
    'health_report',
    'check_for_update',
    'annotate_screen',
    'wait_for_user_step',
  ]);

  const FALLBACK_PROFILE_SETS = Object.freeze({
    packed: Object.freeze([...DEFAULT_PACKED_CORE_TOOLS]),
    'packed+browser': Object.freeze([...DEFAULT_PACKED_BROWSER_TOOLS]),
    minimal: Object.freeze([
      'list_apps',
      'list_windows',
      'get_window_state',
      'get_desktop_state',
      'launch_app',
      'bring_to_front',
      'agent_display',
      'set_window_frame',
      'click',
      'hover',
      'drag',
      'scroll',
      'type_text',
      'press_key',
      'set_value',
      'run_steps',
      'annotate_screen',
      'wait_for_user_step',
    ]),
    desktop: FALLBACK_DESKTOP_TOOLS,
    'desktop+browser': Object.freeze([...FALLBACK_DESKTOP_TOOLS, ...FALLBACK_BROWSER_TOOLS]),
  });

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
      description: 'Live control of the app selected with apps. Observe with {} for a screenshot and numbered controls, submit up to 12 ordered actions (click, hover, drag, scroll, type, insert, set, key, shortcut, expect) with a single-use view, or pass stop: true to end the session.',
      params: [
        { name: 'view', type: 'integer', required: false, description: 'Single-use view number required when submitting actions.' },
        { name: 'actions', type: 'array', required: false, description: 'Up to 12 ordered actions (click, hover, drag, scroll, type, insert, set, key, shortcut, expect).' },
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
      bytes: 1420,
      summary: 'Drive browser tabs and CDP steps via top-level app, pid, window_id, profile, and steps parameters.',
      description: 'Inspect and automate Chromium/browser tabs over CDP using cua-driver 0.88+ top-level parameters (app, pid, window_id, profile, steps). Filtered off in the default packed profile to avoid overlapping with Antigravity built-in browser tools.',
      params: [
        { name: 'app', type: 'string', required: false, description: 'Browser application name (e.g. Google Chrome, Arc, Brave).' },
        { name: 'pid', type: 'integer', required: false, description: 'Browser process ID.' },
        { name: 'window_id', type: 'integer', required: false, description: 'Target browser window ID.' },
        { name: 'profile', type: 'string', required: false, description: 'Browser profile mode (isolated or existing-profile with grant).' },
        { name: 'steps', type: 'array', required: false, description: 'Ordered browser CDP actions to run in one call.' },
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
      desktop: Array.isArray(ps.desktop) && ps.desktop.length > 0 ? ps.desktop : [...FALLBACK_PROFILE_SETS.desktop],
      'desktop+browser':
        Array.isArray(ps['desktop+browser']) && ps['desktop+browser'].length > 0
          ? ps['desktop+browser']
          : [...FALLBACK_PROFILE_SETS['desktop+browser']],
      packed:
        Array.isArray(ps.packed) && ps.packed.length > 0
          ? ps.packed
          : [...FALLBACK_PROFILE_SETS.packed],
      'packed+browser':
        Array.isArray(ps['packed+browser']) && ps['packed+browser'].length > 0
          ? ps['packed+browser']
          : [...FALLBACK_PROFILE_SETS['packed+browser']],
      minimal:
        Array.isArray(ps.minimal) && ps.minimal.length > 0
          ? ps.minimal
          : [...FALLBACK_PROFILE_SETS.minimal],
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
    function formatMetricLabel(key, ms) {
      const raw = t(key, { ms });
      return raw.includes(String(ms)) ? raw : `${raw} ${ms}ms`;
    }

    function formatCaptureReadyLabel(warmupMs) {
      const msVal = warmupMs !== null && warmupMs !== undefined && Number.isFinite(Number(warmupMs))
        ? Math.round(Number(warmupMs))
        : null;
      const raw = t('perf.card.capture_ready', {
        ms: msVal !== null ? msVal : '--',
        warmupMs: msVal !== null ? msVal : '--',
        warmup: msVal !== null ? msVal : '--',
      });
      if (msVal !== null && !raw.includes(String(msVal))) {
        return `${raw} · ${msVal}ms`;
      }
      return raw;
    }

    function formatBackendLabel(backend) {
      const raw = t('perf.card.waterfall_backend', { backend, name: backend });
      return raw.includes(backend) ? raw : `${raw}: ${backend}`;
    }

    function getActiveToolsCatalog(settings) {
      const legacy = Array.isArray(state.toolsCatalog) ? state.toolsCatalog : [];
      if (!isPackedProfile(settings?.toolProfile)) {
        return legacy.length > 0 ? legacy : [...FALLBACK_TOOLS];
      }
      const byName = new Map();
      for (const item of legacy) {
        if (item && typeof item.name === 'string') byName.set(item.name, item);
      }
      for (const item of Array.isArray(state.packedCatalog) ? state.packedCatalog : []) {
        if (item && typeof item.name === 'string' && PACKED_SURFACE_ORDER.includes(item.name)) {
          byName.set(item.name, item);
        }
      }
      const orderedNames = new Set(PACKED_SURFACE_ORDER);
      for (const n of state.profileSets?.packed || []) orderedNames.add(n);
      for (const n of state.profileSets?.['packed+browser'] || []) orderedNames.add(n);

      const result = [];
      for (const name of orderedNames) {
        const existing = byName.get(name);
        const fallback = PACKED_TOOL_FALLBACKS[name];
        if (existing && fallback) {
          const hasExistingParams = Array.isArray(existing.params) && existing.params.length > 0;
          result.push({
            ...fallback,
            ...existing,
            summary: hasExistingParams && existing.summary ? existing.summary : fallback.summary,
            description: hasExistingParams && existing.description ? existing.description : fallback.description,
            params: hasExistingParams ? existing.params : fallback.params,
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
      if (/^(get_window_state|get_desktop_state|parse_visual_regions|annotate_screen|wait_for_user_step)$/.test(name)) {
        return t('mcp.cat.observe');
      }
      if (/^(computer|run_steps|click|hover|drag|scroll|type_text|press_key|set_value|invoke_menu)$/.test(name)) {
        return t('mcp.cat.input');
      }
      if (/^(clipboard_|start_session|end_session|get_session|list_sessions|check_permissions|health_report|check_for_update)$/.test(name)) {
        return t('mcp.cat.session');
      }
      if (/^(browser|browser_prepare|get_browser_state|browser_cdp)$/.test(name)) {
        return t('mcp.cat.browser');
      }
      if (/^(start_recording|stop_recording|get_recording_state)$/.test(name)) {
        return t('mcp.cat.recording');
      }
      return t('mcp.cat.misc');
    }

    function computeEffectiveToolSet(settings) {
      const desktopSet = new Set(state.profileSets.desktop || FALLBACK_PROFILE_SETS.desktop);
      const desktopBrowserSet = new Set(
        state.profileSets['desktop+browser'] || FALLBACK_PROFILE_SETS['desktop+browser'],
      );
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
      const minimalSet = new Set(state.profileSets.minimal || FALLBACK_PROFILE_SETS.minimal);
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
          state.driverStatus?.versionSupported !== false &&
          (state.driverStatus?.versionSupported === true || state.driverStatus?.capabilities?.packedMcp === true) &&
          state.settings &&
          !isPackedProfile(state.settings.toolProfile),
      );
      banner.classList.toggle('hidden', !show);
    }

    function renderCaptureWaterfall(stats) {
      const wrapEl = $('perf-waterfall-wrap');
      const barEl = $('perf-waterfall-bar');
      const metaEl = $('perf-waterfall-meta');
      if (!wrapEl && !barEl && !metaEl) return;

      const timings = stats?.lastTimingsMs && typeof stats.lastTimingsMs === 'object' ? stats.lastTimingsMs : null;
      const backend =
        typeof stats?.lastCaptureBackend === 'string' && stats.lastCaptureBackend.trim()
          ? stats.lastCaptureBackend.trim()
          : '';
      const timedOut = Boolean(stats?.lastCaptureTimedOut);

      if (!timings && !timedOut) {
        wrapEl?.classList.add('hidden');
        if (barEl) barEl.innerHTML = '';
        if (metaEl) metaEl.innerHTML = '';
        return;
      }

      const axMs = Math.max(
        0,
        Math.round((Number(timings?.ax_walk) || 0) + (Number(timings?.ax_launch_wait) || 0)),
      );
      const capMs = Math.max(0, Math.round(Number(timings?.capture_total) || 0));
      const encMs = Math.max(0, Math.round(Number(timings?.encode) || 0));
      const segSum = axMs + capMs + encMs;

      wrapEl?.classList.remove('hidden');

      if (barEl) {
        barEl.innerHTML = '';
        if (segSum > 0) {
          const segments = [
            { cls: 'is-ax', ms: axMs },
            { cls: 'is-capture', ms: capMs },
            { cls: 'is-encode', ms: encMs },
          ];
          for (const seg of segments) {
            if (seg.ms <= 0) continue;
            const segEl = document.createElement('span');
            segEl.className = `perf-wf-seg ${seg.cls}`;
            const pct = Math.max(4, Math.round((seg.ms / segSum) * 1000) / 10);
            segEl.style.width = `${pct}%`;
            barEl.append(segEl);
          }
        }
      }

      if (metaEl) {
        metaEl.innerHTML = '';
        if (timings) {
          const items = [
            { cls: 'is-ax', text: formatMetricLabel('perf.card.waterfall_ax', axMs) },
            { cls: 'is-capture', text: formatMetricLabel('perf.card.waterfall_capture', capMs) },
            { cls: 'is-encode', text: formatMetricLabel('perf.card.waterfall_encode', encMs) },
          ];
          for (const item of items) {
            const chip = document.createElement('span');
            chip.className = `perf-wf-legend ${item.cls}`;
            const dot = document.createElement('span');
            dot.className = 'perf-wf-dot';
            const lbl = document.createElement('span');
            lbl.className = 'mono';
            lbl.textContent = item.text;
            chip.append(dot, lbl);
            metaEl.append(chip);
          }
        }
        if (backend) {
          const badge = document.createElement('span');
          badge.className = 'perf-wf-badge mono';
          badge.textContent = formatBackendLabel(backend);
          metaEl.append(badge);
        }
        if (timedOut) {
          const warnBadge = document.createElement('span');
          warnBadge.className = 'perf-wf-badge is-warn';
          warnBadge.textContent = t('perf.card.waterfall_timeout');
          metaEl.append(warnBadge);
        }
      }
    }

    function renderPerfSparkline(cs, healthMeta = null) {
      const p50El = $('perf-p50-val');
      const p95El = $('perf-p95-val');
      const savedEl = $('perf-saved-val');
      const scEl = $('perf-scstream-val');
      const svgEl = $('perf-sparkline-svg');
      const emptyEl = $('perf-sparkline-empty');
      const readyPill = $('perf-capture-ready-pill');
      if (!p50El && !svgEl && !readyPill && !$('perf-waterfall-bar')) return;

      if (readyPill) {
        const capReady =
          typeof healthMeta?.captureReady === 'boolean'
            ? healthMeta.captureReady
            : typeof state.diagnostics?.captureReady === 'boolean'
              ? state.diagnostics.captureReady
              : typeof state.driverStatus?.captureReady === 'boolean'
                ? state.driverStatus.captureReady
                : null;
        const warmupMs =
          healthMeta?.captureWarmupMs ??
          state.diagnostics?.captureWarmupMs ??
          state.driverStatus?.captureWarmupMs ??
          null;
        if (capReady === true) {
          readyPill.textContent = formatCaptureReadyLabel(warmupMs);
          readyPill.className = 'status-pill ok';
        } else if (capReady === false) {
          readyPill.textContent = t('perf.card.capture_warming');
          readyPill.className = 'status-pill warn';
        } else {
          readyPill.className = 'status-pill hidden';
          readyPill.textContent = '';
        }
      }

      const stats = cs && typeof cs === 'object' ? cs : {};
      const savedKb = Math.round((Number(stats.bytesSaved) || 0) / 1024);
      if (p50El) p50El.textContent = stats.p50LatencyMs ? `${stats.p50LatencyMs} ms` : '--';
      if (p95El) p95El.textContent = stats.p95LatencyMs ? `${stats.p95LatencyMs} ms` : '--';
      if (savedEl) savedEl.textContent = `${savedKb} KB`;
      if (scEl) scEl.textContent = String(Number(stats.nativeStreamHits || 0));

      renderCaptureWaterfall(stats);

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
        (state.toolsCatalog || []).find((x) => x.name === state.selectedToolName) ||
        FALLBACK_TOOLS.find((x) => x.name === state.selectedToolName);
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

      // Packed MCP status & unsupported version warning banner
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
            state.driverStatus?.available &&
              (state.driverStatus?.versionSupported === false || (driverCaps && driverCaps.packedMcp === false)),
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

      const legacyBaseList =
        Array.isArray(state.toolsCatalog) && state.toolsCatalog.length > 0 ? state.toolsCatalog : FALLBACK_TOOLS;
      const legacyTotalBytes = legacyBaseList.reduce((acc, it) => acc + (it?.bytes || 0), 0);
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
    PACKED_SURFACE_ORDER,
    FALLBACK_TOOLS,
    FALLBACK_PROFILE_SETS,
    createSettingsToolsController,
  };
})(typeof window !== 'undefined' ? window : globalThis);

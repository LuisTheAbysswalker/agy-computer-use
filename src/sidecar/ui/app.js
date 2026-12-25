// Frontend controller for AGY Computer Use Aux Pane & Standalone HD Viewer (`src/sidecar/ui/app.js`).
(function () {
  'use strict';
  const { createViewportController } = window.AgyCuViewport || {};
  const SHARED = window.AgyCuShared;
  const COOP_CLIENT = window.AgyCuCoopClient || {};
  const I18N = window.AgyCuI18n;
  const I18N_FALLBACKS = Object.freeze({
    'aux.rec_start': 'Record 60fps MP4',
    'aux.rec_stop': 'Stop recording',
    'aux.rec_macos_only': '60fps MP4 recording requires macOS',
    'aux.rec_reveal': 'Reveal in Finder',
    'aux.rec_saved': 'Recording saved',
    'aux.rec_fail': 'Recording failed: {err}',
    'aux.timeline.badge_fg': 'FG',
    'aux.timeline.badge_err': 'ERR',
    'aux.timeline.badge_clip': 'CLIPBOARD',
    'aux.timeline.badge_kill': 'KILL',
    'aux.timeline.export_steps': 'Steps',
    'aux.timeline.export_script': 'Script',
    'aux.timeline.export_copied': 'Exported & copied ({count} steps)',
    'aux.timeline.export_empty': 'No exportable steps yet',
    'aux.timeline.export_fail': 'Export failed: {err}',
    'aux.timeline.filmstrip_title': 'Filmstrip',
    'aux.sse_live': 'Real-time SSE connected',
    'aux.xray.toggle': 'X-Ray',
    'aux.xray.refresh': 'Refresh X-Ray elements',
    'aux.xray.loading': 'Scanning AX elements…',
    'aux.xray.empty': 'No interactive AX elements detected',
    'aux.xray.error': 'X-Ray scan failed: {err}',
    'aux.xray.copied': 'Copied: {label}',
    'aux.xray.hint': 'Click element to copy semantic prompt',
    'aux.xray.mode_ax': 'AX Tree',
    'aux.xray.mode_vision': 'Vision',
    'aux.xray.vision_unavailable': 'cua-perception extension not enabled',
    'aux.xray.action_copy': 'Copy Locator',
    'aux.xray.action_click': 'Direct Click',
    'aux.xray.action_annotate': 'Annotate',
    'aux.xray.click_ok': 'Clicked: {label}',
    'aux.xray.click_fail': 'Click failed: {err}',
    'aux.xray.annotate_ok': 'Annotated: {label}',
    'aux.timeline.replay': 'Replay',
    'aux.timeline.replaying': 'Replaying…',
    'aux.timeline.replay_ok': 'Replayed {count} steps ({ms}ms)',
    'aux.timeline.replay_fail': 'Replay failed: {err}',
    'aux.timeline.replay_blocked': 'Blocked by Guardrail: {err}',
    'aux.timeline.save_macro': 'Save Macro',
    'aux.timeline.badge_guard_allow': '🛡️ Allowed',
    'aux.timeline.badge_guard_deny': '🛡️ Denied',
    'aux.macros.title': 'Desktop Macros',
    'aux.macros.empty': 'No saved macros yet.',
    'aux.macros.run': 'Run',
    'aux.macros.running': 'Running…',
    'aux.macros.delete': 'Delete',
    'aux.macros.delete_confirm': 'Confirm?',
    'aux.macros.saved': 'Saved macro "{name}" ({count} steps)',
    'aux.macros.deleted': 'Macro deleted',
    'aux.macros.run_ok': 'Macro "{name}" finished ({count} steps)',
    'aux.macros.run_fail': 'Macro failed: {err}',
    'aux.macros.steps_count': '{count} steps',
    'aux.macros.params_title': 'Macro Parameters',
    'aux.macros.params_run': 'Run Now',
    'aux.macros.params_cancel': 'Cancel',
    'aux.gallery.btn': 'Recordings',
    'aux.gallery.title': 'Recording Gallery & Action Bookmarks',
    'aux.gallery.empty': 'No recordings saved yet.',
    'aux.gallery.bookmarks': 'Action Bookmarks',
    'aux.gallery.no_bookmarks': 'No bookmarks for this recording',
    'aux.gallery.delete': 'Delete',
    'aux.gallery.delete_confirm': 'Confirm Delete?',
    'aux.gallery.deleted': 'Recording deleted',
    'aux.gallery.reveal': 'Reveal in Finder',
    'aux.gallery.codec_hevc': 'HEVC',
    'aux.gallery.codec_h264': 'H.264',
    'aux.mission.btn': '{count} active',
    'aux.mission.title': 'Active Missions',
    'aux.mission.empty': 'No active background runs',
    'aux.mission.attention': 'Needs Attention',
    'aux.mission.running': 'Running',
    'aux.mission.idle': 'Standby',
  });
  const formatTemplate = (str, vars) => {
    if (!vars || typeof str !== 'string') return str;
    return str.replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : ''));
  };
  const t = (key, vars) => {
    const val = I18N ? I18N.t(key, vars) : key;
    if (val && val !== key) return val;
    const fallback = I18N_FALLBACKS[key];
    return fallback ? formatTemplate(fallback, vars) : key;
  };

  const BOOT = window.__AGY_CU_BOOT__ || {};
  const IS_VIEWER = BOOT.mode === 'viewer';
  const IS_PLUGIN_SCHEME =
    String(window.location?.protocol || '').toLowerCase() === 'plugin:' ||
    String(window.location?.href || '').toLowerCase().startsWith('plugin://');
  let activeConversationId = new URLSearchParams(window.location.search).get('conversationId') || '';

  const TOKEN = SHARED.readAndScrubToken(BOOT);
  const apiFetch = SHARED.createApiFetch(TOKEN);
  const hudMeter = SHARED.createHudMeter();
  const ICONS = SHARED.ICONS || {};
  const FALLBACK_ICONS = Object.freeze({
    record: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="8" cy="8" r="4.4"/></svg>',
    stopRecord: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><rect x="4" y="4" width="8" height="8" rx="1.6"/></svg>',
    xray: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="4.5"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2"/></svg>',
    export: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.5v7.5M5.2 5.3L8 2.5l2.8 2.8M3 10.5v2a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-2"/></svg>',
    finder: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.2 4.5a1.2 1.2 0 0 1 1.2-1.2h3l1.3 1.4h4.9a1.2 1.2 0 0 1 1.2 1.2v5.8a1.2 1.2 0 0 1-1.2 1.2H3.4a1.2 1.2 0 0 1-1.2-1.2V4.5z"/></svg>',
    refresh: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 1 1-1.35-3.6M13.5 2.5v2.9h-2.9"/></svg>',
  });
  const getIcon = (name) => ICONS[name] || FALLBACK_ICONS[name] || '';

  const DEFAULT_COMPACT_DIM = 680;
  const DEFAULT_EXPANDED_DIM = 1600;
  const DEFAULT_STREAM_QUALITY = 82;
  const STATE_POLL_MS = 2200;
  const STATE_POLL_ACTIVE_MS = 900;
  const STATE_POLL_SSE_MS = 6500;
  const SSE_RECONNECT_BASE_MS = 1000;
  const SSE_RECONNECT_MAX_MS = 15000;

  const state = {
    windows: [],
    displays: [],
    sessions: [],
    sessionsOpen: false,
    sessionsLoaded: false,
    sessionsError: '',
    lastSessionsSignature: '',
    sessionRevokeArmed: '',
    sessionRevokeTimer: null,
    sessionRevokeBusy: new Set(),
    ownedDisplayIds: [],
    recentActivity: [],
    activityOpen: false,
    activityFullLoaded: false,
    windowFilter: '',
    permissions: null,
    status: 'loading',
    selected:
      BOOT.initialPid && BOOT.initialWindowId
        ? { pid: BOOT.initialPid, windowId: BOOT.initialWindowId }
        : null,
    autoFollow: !(BOOT.initialPid && BOOT.initialWindowId),
    previewOpen: IS_VIEWER,
    userCollapsedPreview: false,
    agentTarget: null,
    agentActive: false,
    virtualCursorEnabled: true,
    activeTargetBounds: null,
    pipCursor: null,
    pipCursorTarget: null,
    frameSize: null,
    paused: false,
    expanded: IS_VIEWER,
    fpsMode: 'auto',
    fps: 30,
    effectiveFps: 30,
    ewmaLatencyMs: 0,
    consecutive304: 0,
    streamFormat: 'jpeg',
    jpegQuality: DEFAULT_STREAM_QUALITY,
    compactDim: DEFAULT_COMPACT_DIM,
    expandedDim: DEFAULT_EXPANDED_DIM,
    vdispWidth: 1280,
    vdispHeight: 800,
    vdispName: 'Agent Desktop',
    lastEtag: '',
    lastLatencyMs: 0,
    lastSavedKb: 0,
    dedup304Count: 0,
    lastOptionsSignature: '',
    lastListSignature: '',
    lastActivitySignature: '',
    pendingOptionsRefresh: false,
    snapshotBusy: false,
    lastErrorPollAt: 0,
    pipVisible: false,
    pipSupported: BOOT.platform === 'darwin',
    revokeArmed: false,
    revokeTimer: null,
    sseConnected: false,
    sseSuperseded: false,
    sseBackoffMs: SSE_RECONNECT_BASE_MS,
    recording: {
      active: false,
      supported: BOOT.platform === 'darwin',
      startedAt: 0,
      durationMs: 0,
      outputPath: '',
      appName: '',
      error: '',
    },
    recordingBusy: false,
    exportBusy: false,
    replayBusy: false,
    saveMacroOpen: false,
    saveMacroBusy: false,
    macros: [],
    macrosOpen: false,
    macrosLoaded: false,
    macroBusyIds: new Set(),
    macroDeleteArmed: '',
    macroDeleteTimer: null,
    macroPromptId: '',
    lastMacrosSignature: '',
    activeRuns: [],
    missionOpen: false,
    lastMissionSignature: '',
    galleryOpen: false,
    recordings: [],
    recordingsLoading: false,
    selectedRecordingPath: '',
    recordingDeleteArmed: '',
    recordingDeleteTimer: null,
    lastFilmstripSignature: '',
    focusedActivityId: '',
    previewFilmstripId: '',
    xray: {
      enabled: false,
      mode: 'ax',
      visionUnavailable: false,
      loading: false,
      error: '',
      elements: [],
      windowBounds: null,
      targetKey: '',
      reqSeq: 0,
      selectedBox: null,
    },
    coop: {
      paused: false,
      reason: '',
      pausedAt: 0,
      pendingGuardrail: null,
      guidedStep: null,
      watchdogAlert: null,
      takeoverSummary: null,
    },
    coopBusy: false,
    guardrailBusy: false,
    guidedStepBusy: false,
    watchdogBusy: false,
    handbackBusy: false,
    localTakeoverCount: 0,
    annotations: {
      items: [],
      pid: null,
      windowId: null,
      expiresAt: 0,
    },
    annotationsBusy: false,
    takeover: false,
    takeoverBusy: false,
    takeoverPausedXray: false,
  };

  const el = {
    livePill: document.getElementById('live-pill'),
    livePillText: document.getElementById('live-pill-text'),
    missionWrap: document.getElementById('mission-wrap'),
    btnMissionControl: document.getElementById('btn-mission-control'),
    missionAlertDot: document.getElementById('mission-alert-dot'),
    missionPillLabel: document.getElementById('mission-pill-label'),
    missionDropdown: document.getElementById('mission-dropdown'),
    missionList: document.getElementById('mission-list'),
    sseDot: document.getElementById('sse-dot'),
    guardrailCapsule: document.getElementById('guardrail-capsule'),
    grIcon: document.getElementById('gr-icon'),
    grSummary: document.getElementById('gr-summary'),
    grTimer: document.getElementById('gr-timer'),
    btnGrOnce: document.getElementById('btn-gr-once'),
    btnGrSession: document.getElementById('btn-gr-session'),
    btnGrDeny: document.getElementById('btn-gr-deny'),
    guidedStepCapsule: document.getElementById('guided-step-capsule'),
    gsIcon: document.getElementById('gs-icon'),
    gsBadge: document.getElementById('gs-badge'),
    gsInstruction: document.getElementById('gs-instruction'),
    btnGsNext: document.getElementById('btn-gs-next'),
    btnGsSkip: document.getElementById('btn-gs-skip'),
    btnGsCancel: document.getElementById('btn-gs-cancel'),
    watchdogCapsule: document.getElementById('watchdog-capsule'),
    wdIcon: document.getElementById('wd-icon'),
    wdBadge: document.getElementById('wd-badge'),
    wdSummary: document.getElementById('wd-summary'),
    btnWdTakeover: document.getElementById('btn-wd-takeover'),
    btnWdPause: document.getElementById('btn-wd-pause'),
    btnWdDismiss: document.getElementById('btn-wd-dismiss'),
    agentPausedBar: document.getElementById('agent-paused-bar'),
    agentPausedReason: document.getElementById('agent-paused-reason'),
    agentPausedNote: document.getElementById('agent-paused-note'),
    btnAgentResume: document.getElementById('btn-agent-resume'),
    btnAgentAbort: document.getElementById('btn-agent-abort'),
    handbackBar: document.getElementById('handback-bar'),
    handbackIcon: document.getElementById('handback-icon'),
    handbackNote: document.getElementById('handback-note'),
    btnHandback: document.getElementById('btn-handback'),
    handbackLabel: document.getElementById('handback-label'),
    lbHandbackBar: document.getElementById('lb-handback-bar'),
    lbHandbackIcon: document.getElementById('lb-handback-icon'),
    lbHandbackNote: document.getElementById('lb-handback-note'),
    btnLbHandback: document.getElementById('btn-lb-handback'),
    lbHandbackLabel: document.getElementById('lb-handback-label'),
    btnAgentPauseStandby: document.getElementById('btn-agent-pause-standby'),
    agentPauseStandbyLabel: document.getElementById('agent-pause-standby-label'),
    btnAgentPauseInline: document.getElementById('btn-agent-pause-inline'),
    agentPauseInlineLabel: document.getElementById('agent-pause-inline-label'),
    btnClearAnnotations: document.getElementById('btn-clear-annotations'),
    statePanel: document.getElementById('state-panel'),
    standbyCard: document.getElementById('standby-card'),
    standbyDot: document.getElementById('standby-dot'),
    standbyTitle: document.getElementById('standby-title'),
    standbyDesc: document.getElementById('standby-desc'),
    btnStandbyPip: document.getElementById('btn-standby-pip'),
    previewCard: document.getElementById('preview-card'),
    btnCollapsePreview: document.getElementById('btn-collapse-preview'),
    stageWrap: document.getElementById('stage-wrap'),
    stageHoverBar: document.getElementById('stage-hover-bar'),
    previewCanvas: document.getElementById('preview-canvas'),
    stageCursorLayer: document.getElementById('stage-cursor-layer'),
    stageAnnotationsLayer: document.getElementById('stage-annotations-layer'),
    stageEmpty: document.getElementById('stage-empty'),
    stageEmptyText: document.getElementById('stage-empty-text'),
    captionApp: document.getElementById('caption-app'),
    captionVdisp: document.getElementById('caption-vdisp'),
    captionMeta: document.getElementById('caption-meta'),
    windowSelect: document.getElementById('window-select'),
    windowFilter: document.getElementById('window-filter'),
    windowList: document.getElementById('window-list'),
    windowCountBadge: document.getElementById('window-count-badge'),
    activityPanel: document.getElementById('activity-panel'),
    activityHead: document.getElementById('activity-head'),
    activityChevron: document.getElementById('activity-chevron'),
    activityCountBadge: document.getElementById('activity-count-badge'),
    activityFilmstrip: document.getElementById('activity-filmstrip'),
    filmstripPreview: document.getElementById('filmstrip-preview'),
    activityList: document.getElementById('activity-list'),
    btnReplayTimeline: document.getElementById('btn-replay-timeline'),
    replayTimelineLabel: document.getElementById('replay-timeline-label'),
    btnSaveMacro: document.getElementById('btn-save-macro'),
    saveMacroLabel: document.getElementById('save-macro-label'),
    saveMacroBar: document.getElementById('save-macro-bar'),
    saveMacroName: document.getElementById('save-macro-name'),
    btnSaveMacroConfirm: document.getElementById('btn-save-macro-confirm'),
    btnSaveMacroCancel: document.getElementById('btn-save-macro-cancel'),
    btnExportSteps: document.getElementById('btn-export-steps'),
    btnExportScript: document.getElementById('btn-export-script'),
    exportStepsLabel: document.getElementById('export-steps-label'),
    exportScriptLabel: document.getElementById('export-script-label'),
    btnActivityClear: document.getElementById('btn-activity-clear'),
    macrosPanel: document.getElementById('macros-panel'),
    macrosHead: document.getElementById('macros-head'),
    macrosChevron: document.getElementById('macros-chevron'),
    macrosCountBadge: document.getElementById('macros-count-badge'),
    macrosList: document.getElementById('macros-list'),
    sessionsPanel: document.getElementById('sessions-panel'),
    sessionsHead: document.getElementById('sessions-head'),
    sessionsChevron: document.getElementById('sessions-chevron'),
    sessionsCountBadge: document.getElementById('sessions-count-badge'),
    sessionsList: document.getElementById('sessions-list'),
    fpsSelect: document.getElementById('fps-select'),
    btnOpenGallery: document.getElementById('btn-open-gallery'),
    btnOpenSettings: document.getElementById('btn-open-settings'),
    btnPipToggle: document.getElementById('btn-pip-toggle'),
    pipToggleLabel: document.getElementById('pip-toggle-label'),
    btnPipStage: document.getElementById('btn-pip-stage'),
    btnRecord: document.getElementById('btn-record'),
    recIcon: document.getElementById('rec-icon'),
    recDurationBadge: document.getElementById('rec-duration-badge'),
    btnRefresh: document.getElementById('btn-refresh'),
    btnAutoFollow: document.getElementById('btn-autofollow'),
    btnVdisp: document.getElementById('btn-vdisp'),
    vdispBtnLabel: document.getElementById('vdisp-btn-label'),
    btnVdispInline: document.getElementById('btn-vdisp-inline'),
    vdispInlineLabel: document.getElementById('vdisp-inline-label'),
    btnMoveVdisp: document.getElementById('btn-move-vdisp'),
    moveVdispLabel: document.getElementById('move-vdisp-label'),
    btnPause: document.getElementById('btn-pause'),
    pauseIcon: document.getElementById('pause-icon'),
    btnCopySnap: document.getElementById('btn-copy-snap'),
    btnSnapshot: document.getElementById('btn-snapshot'),
    btnPopout: document.getElementById('btn-popout'),
    btnRevoke: document.getElementById('btn-revoke'),
    btnRevokeInline: document.getElementById('btn-revoke-inline'),
    telePerf: document.getElementById('tele-perf'),
    viewerTitle: document.getElementById('viewer-title'),
    lightbox: document.getElementById('lightbox'),
    lightboxBar:
      document.querySelector?.('#lightbox .lightbox-bar') ||
      document.querySelector?.('.lightbox-bar') ||
      null,
    lbViewport: document.getElementById('lb-viewport'),
    lbCanvas: document.getElementById('lb-canvas'),
    lbCursorLayer: document.getElementById('lb-cursor-layer'),
    lbAnnotationsLayer: document.getElementById('lb-annotations-layer'),
    lbXrayLayer: document.getElementById('lb-xray-layer'),
    lbTakeoverLayer: document.getElementById('lb-takeover-layer'),
    lbTakeoverBadge: document.getElementById('lb-takeover-badge'),
    lbTakeoverRipple: document.getElementById('lb-takeover-ripple'),
    lbTakeoverToggle: document.getElementById('lb-takeover-toggle'),
    lbTakeoverIcon: document.getElementById('lb-takeover-icon'),
    lbTakeoverLabel: document.getElementById('lb-takeover-label'),
    lbClearAnnotations: document.getElementById('lb-clear-annotations'),
    lbClearAnnIcon: document.getElementById('lb-clear-ann-icon'),
    lbClearAnnLabel: document.getElementById('lb-clear-ann-label'),
    lbXrayToggle: document.getElementById('lb-xray-toggle'),
    lbXrayIcon: document.getElementById('lb-xray-icon'),
    lbXrayLabel: document.getElementById('lb-xray-label'),
    lbXrayModeWrap: document.getElementById('lb-xray-mode-wrap'),
    lbXrayRefresh: document.getElementById('lb-xray-refresh'),
    lbXrayRefreshIcon: document.getElementById('lb-xray-refresh-icon'),
    lbTitle: document.getElementById('lb-title'),
    lbDims: document.getElementById('lb-dims'),
    lbLiveDot: document.getElementById('lb-live-dot'),
    lbPerf: document.getElementById('lb-perf'),
    lbZoomIn: document.getElementById('lb-zoom-in'),
    lbZoomOut: document.getElementById('lb-zoom-out'),
    lbZoomReset: document.getElementById('lb-zoom-reset'),
    lbZoomLabel: document.getElementById('lb-zoom-label'),
    lbCopySnap: document.getElementById('lb-copy-snap'),
    lbPopout: document.getElementById('lb-popout'),
    lbClose: document.getElementById('lb-close'),
    galleryModal: document.getElementById('gallery-modal'),
    btnGalleryClose: document.getElementById('btn-gallery-close'),
    galleryPlayerWrap: document.getElementById('gallery-player-wrap'),
    galleryVideo: document.getElementById('gallery-video'),
    galleryActiveName: document.getElementById('gallery-active-name'),
    btnGalleryReveal: document.getElementById('btn-gallery-reveal'),
    btnGalleryDelete: document.getElementById('btn-gallery-delete'),
    galleryBookmarks: document.getElementById('gallery-bookmarks'),
    galleryList: document.getElementById('gallery-list'),
    toast: document.getElementById('toast'),
  };

  const viewport = createViewportController({
    previewCanvas: el.previewCanvas,
    lbCanvas: el.lbCanvas,
    lbViewport: el.lbViewport,
    lbZoomLabel: el.lbZoomLabel,
    isViewer: IS_VIEWER,
    isExpanded: () => state.expanded,
    onRender: () => {
      repositionActiveVirtualCursor();
      repositionXrayOverlay();
      repositionAnnotationsOverlay();
    },
  });

  let frameAbort = null;
  let frameTimer = null;
  let pollTimer = null;
  let sseSource = null;
  let sseReconnectTimer = null;
  let paneResizeObserver = null;
  let lbBarResizeObserver = null;
  let lastPaneVisible = true;
  let stateHintTimer = null;
  let recDurationTimer = null;
  let guardrailTickTimer = null;
  let takeoverClickTimer = null;
  let takeoverWheelTimer = null;
  let pendingTakeoverWheel = null;
  let lbTakeoverDragTracker = null;
  let lastSurfacedRecError = '';
  let captureSeq = 0;
  let unloaded = false;

  const toastCtrl = SHARED.createToastController({ getEl: () => el.toast });
  const showToast = (msg, opts) => toastCtrl.show(msg, opts);

  function getVirtualCursorSourceSize() {
    if (state.frameSize && state.frameSize.width > 16 && state.frameSize.height > 16) {
      return state.frameSize;
    }
    if (state.activeTargetBounds && state.activeTargetBounds.width > 16 && state.activeTargetBounds.height > 16) {
      return state.activeTargetBounds;
    }
    const win = getSelectedWindow();
    if (win?.bounds && win.bounds.width > 16 && win.bounds.height > 16) {
      return { width: win.bounds.width, height: win.bounds.height };
    }
    return null;
  }

  const stageCursorOverlay =
    !IS_VIEWER &&
    typeof SHARED.createVirtualCursorOverlay === 'function' &&
    el.stageCursorLayer &&
    el.stageWrap
      ? SHARED.createVirtualCursorOverlay({
          layerEl: el.stageCursorLayer,
          viewportEl: el.stageWrap,
          getSourceSize: getVirtualCursorSourceSize,
          getTransform: () => ({ zoom: 1, panX: 0, panY: 0 }),
        })
      : null;

  const lbCursorOverlay =
    typeof SHARED.createVirtualCursorOverlay === 'function' && el.lbCursorLayer && el.lbViewport
      ? SHARED.createVirtualCursorOverlay({
          layerEl: el.lbCursorLayer,
          viewportEl: el.lbViewport,
          getSourceSize: getVirtualCursorSourceSize,
          getTransform: () => (typeof viewport.getTransform === 'function' ? viewport.getTransform() : { zoom: 1, panX: 0, panY: 0 }),
        })
      : null;

  function isSelectedMatchingActiveTarget(selected, activeTarget) {
    if (!selected || !activeTarget) return false;
    const selPid = Number(selected.pid || 0);
    const actPid = Number(activeTarget.pid || 0);
    if (!selPid || !actPid || selPid !== actPid) return false;
    const selWid = Number(selected.windowId || 0);
    const actWid = Number(activeTarget.windowId || 0);
    if (actWid > 0 && selWid > 0) return selWid === actWid;
    return true;
  }

  function hideAllVirtualCursors({ resetSeq = false } = {}) {
    if (resetSeq) state.pipCursorTarget = null;
    stageCursorOverlay?.hide({ resetSeq });
    lbCursorOverlay?.hide({ resetSeq });
  }

  function repositionActiveVirtualCursor() {
    if (IS_VIEWER || state.expanded) {
      lbCursorOverlay?.reposition({ instant: true });
    } else if (state.previewOpen) {
      stageCursorOverlay?.reposition({ instant: true });
    }
  }

  function syncVirtualCursors() {
    const enabled = state.virtualCursorEnabled !== false;
    stageCursorOverlay?.setEnabled(enabled);
    lbCursorOverlay?.setEnabled(enabled);

    if (state.activeTargetBounds?.width > 16 && state.activeTargetBounds?.height > 16) {
      stageCursorOverlay?.setSourceSize(state.activeTargetBounds.width, state.activeTargetBounds.height);
      lbCursorOverlay?.setSourceSize(state.activeTargetBounds.width, state.activeTargetBounds.height);
    }

    const effectiveTarget = state.agentTarget?.pid ? state.agentTarget : state.pipCursorTarget;
    if (!enabled || state.paused || !isSelectedMatchingActiveTarget(state.selected, effectiveTarget)) {
      hideAllVirtualCursors();
      return;
    }

    if (IS_VIEWER) {
      if (state.pipCursor) lbCursorOverlay?.apply(state.pipCursor);
      return;
    }

    if (state.expanded) {
      stageCursorOverlay?.hide();
      if (state.pipCursor) lbCursorOverlay?.apply(state.pipCursor);
    } else if (state.previewOpen) {
      lbCursorOverlay?.hide();
      if (state.pipCursor) stageCursorOverlay?.apply(state.pipCursor);
    } else {
      hideAllVirtualCursors();
    }
  }

  function applyRecordingState(rec) {
    if (!rec || typeof rec !== 'object') return;
    if (typeof rec.supported === 'boolean') {
      state.recording.supported = rec.supported;
    }
    if (typeof rec.active === 'boolean') {
      state.recording.active = rec.active;
    }
    if (rec.startedAt !== undefined && rec.startedAt !== null) {
      state.recording.startedAt = Number(rec.startedAt) || 0;
    }
    if (rec.durationMs !== undefined && rec.durationMs !== null) {
      state.recording.durationMs = Math.max(0, Number(rec.durationMs) || 0);
    }
    if (typeof rec.outputPath === 'string') {
      state.recording.outputPath = rec.outputPath;
    }
    if (typeof rec.appName === 'string') {
      state.recording.appName = rec.appName;
    }
    if (rec.error !== undefined) {
      state.recording.error = rec.error ? String(rec.error) : '';
    }
  }

  function stopRecDurationTimer() {
    clearInterval(recDurationTimer);
    recDurationTimer = null;
  }

  function updateRecDurationBadge() {
    if (!el.recDurationBadge) return;
    if (!state.recording.active) {
      el.recDurationBadge.classList.add('hidden');
      return;
    }
    const elapsedMs =
      state.recording.startedAt > 0
        ? Math.max(0, Date.now() - state.recording.startedAt)
        : state.recording.durationMs;
    el.recDurationBadge.textContent = SHARED.formatDurationMMSS(elapsedMs);
    el.recDurationBadge.classList.remove('hidden');
  }

  function syncRecordingUI() {
    if (IS_VIEWER || !el.btnRecord) return;
    const supported = state.recording.supported !== false;
    const active = supported && Boolean(state.recording.active);
    const busy = Boolean(state.recordingBusy);

    el.btnRecord.disabled = !supported || busy;
    el.btnRecord.classList.toggle('is-disabled', !supported);
    el.btnRecord.classList.toggle('is-busy', busy);
    el.btnRecord.classList.toggle('is-recording', active);
    el.btnRecord.setAttribute('aria-disabled', !supported || busy ? 'true' : 'false');
    el.btnRecord.setAttribute('aria-pressed', active ? 'true' : 'false');

    const tip = !supported
      ? t('aux.rec_macos_only')
      : active
        ? t('aux.rec_stop')
        : t('aux.rec_start');
    el.btnRecord.title = tip;
    el.btnRecord.setAttribute('aria-label', tip);

    if (el.recIcon) {
      el.recIcon.innerHTML = active ? getIcon('stopRecord') : getIcon('record');
    }
    if (el.stageHoverBar) {
      el.stageHoverBar.classList.toggle('is-recording', active);
    }
    if (el.stageWrap) {
      el.stageWrap.classList.toggle('is-recording', active);
    }

    updateRecDurationBadge();
    if (active && !unloaded) {
      if (!recDurationTimer) {
        recDurationTimer = setInterval(updateRecDurationBadge, 1000);
      }
    } else {
      stopRecDurationTimer();
    }
  }

  async function revealRecordingInFinder(outputPath) {
    if (IS_VIEWER || !outputPath) return;
    try {
      const result = await SHARED.revealRecordingFile(apiFetch, outputPath);
      if (!result?.ok) {
        throw new Error(result?.error || 'failed');
      }
      toastCtrl.hide();
    } catch (err) {
      showToast(t('aux.rec_fail', { err: err?.message || 'failed' }), { isError: true });
    }
  }

  async function toggleRecording() {
    if (IS_VIEWER || state.recordingBusy) return;
    if (state.recording.supported === false) {
      showToast(t('aux.rec_macos_only'), { isError: true });
      return;
    }
    const starting = !state.recording.active;
    let payload = {};
    if (starting) {
      const startWin = getSelectedWindow() || (state.agentTarget?.pid ? state.agentTarget : null);
      if (!startWin?.pid) {
        showToast(t('aux.stage_no_window'), { isError: true });
        return;
      }
      payload = { pid: startWin.pid };
      if (startWin.windowId) payload.windowId = startWin.windowId;
      if (startWin.appName) payload.appName = startWin.appName;
    }
    state.recordingBusy = true;
    syncRecordingUI();
    try {
      const result = await SHARED.requestRecordingToggle(apiFetch, { starting, payload });
      if (!result?.ok) {
        throw new Error(result?.error || 'failed');
      }
      if (starting) {
        applyRecordingState(result.recording);
        lastSurfacedRecError = '';
      } else {
        const rec = result.recording || { active: false };
        applyRecordingState({ ...rec, active: false });
        const outputPath = rec.outputPath || state.recording.outputPath || '';
        if (outputPath) {
          showToast(t('aux.rec_saved'), {
            actionLabel: t('aux.rec_reveal'),
            onAction: () => revealRecordingInFinder(outputPath),
          });
        } else {
          showToast(t('aux.rec_saved'));
        }
      }
    } catch (err) {
      const errMsg = err?.message || 'failed';
      lastSurfacedRecError = `${state.recording.startedAt || 0}:${errMsg}`;
      showToast(t('aux.rec_fail', { err: errMsg }), { isError: true });
    } finally {
      state.recordingBusy = false;
      syncRecordingUI();
    }
  }

  function setPill(mode, text) {
    if (!el.livePill || !el.livePillText) return;
    el.livePill.className = `pill pill-${mode}`;
    el.livePillText.textContent = text;
    if (el.lbLiveDot) {
      el.lbLiveDot.className = mode === 'live' ? 'dot dot-live' : 'dot';
    }
  }

  function getSelectedWindow() {
    if (!state.selected) return null;
    return (
      state.windows.find(
        (w) => w.pid === state.selected.pid && w.windowId === state.selected.windowId,
      ) || null
    );
  }

  function renderOnboardingPanel(kind, message) {
    let title = t('aux.onboard.err_title');
    let desc = message || '';
    let cmd = '';
    const isWin = BOOT.platform === 'win32';

    if (kind === 'binary_missing') {
      title = t('aux.onboard.missing_title');
      desc = isWin ? t('aux.onboard.missing_desc_win') : t('aux.onboard.missing_desc');
      cmd = isWin
        ? 'irm https://cua.ai/driver/install.ps1 | iex'
        : '/bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)" -- --no-connect';
    } else if (kind === 'permissions_needed') {
      title = t('aux.onboard.perm_title');
      desc = t('aux.onboard.perm_desc');
      cmd = '~/.local/bin/cua-driver permissions grant';
    } else {
      title = t('aux.onboard.err_title');
      desc = message || t('aux.onboard.err_desc');
      cmd = isWin ? 'cua-driver doctor' : '~/.local/bin/cua-driver doctor';
    }

    if (!el.statePanel) {
      if (el.stageEmptyText) el.stageEmptyText.textContent = `${title}: ${desc}`;
      if (el.stageEmpty && (!viewport.hasFrame || kind === 'binary_missing' || kind === 'permissions_needed')) {
        el.stageEmpty.classList.remove('hidden');
      }
      if (el.captionMeta) el.captionMeta.textContent = title;
      return;
    }

    el.statePanel.classList.remove('hidden');
    el.statePanel.classList.toggle('state-error', kind === 'error' || kind === 'binary_missing');

    el.statePanel.innerHTML = '';
    const h = document.createElement('div');
    h.className = 'state-title';
    h.textContent = title;
    const p = document.createElement('p');
    p.className = 'state-desc';
    p.textContent = desc;
    el.statePanel.append(h, p);

    if (cmd) {
      const box = document.createElement('div');
      box.className = 'cmd-box';
      const code = document.createElement('code');
      code.textContent = cmd;
      const copyBtn = document.createElement('button');
      copyBtn.className = 'action-btn';
      copyBtn.textContent = t('common.copy');
      copyBtn.addEventListener('click', async () => {
        const ok = await SHARED.copyTextToClipboard(cmd);
        showToast(ok ? t('aux.toast.cmd_copied') : t('aux.toast.cmd_manual'));
      });
      box.append(code, copyBtn);
      el.statePanel.append(box);
    }
  }

  function hideOnboardingPanel() {
    if (el.statePanel) el.statePanel.classList.add('hidden');
  }

  function computeWindowOptionsSignature(windows) {
    return windows
      .map((w) => `${w.pid}:${w.windowId}:${w.inVirtualDisplay ? 1 : 0}:${w.appName}:${w.title}`)
      .join('|');
  }

  function renderWindowOptions() {
    if (!el.windowSelect) return;
    const selectedKey = state.selected ? `${state.selected.pid}:${state.selected.windowId}` : '';
    const currentKey = state.autoFollow ? '__auto__' : selectedKey;
    const langKey = I18N?.lang || 'zh-CN';
    const signature = `${langKey}|${state.autoFollow ? 'A' : 'M'}|${selectedKey}|${computeWindowOptionsSignature(state.windows)}`;

    if (signature === state.lastOptionsSignature) {
      state.pendingOptionsRefresh = false;
      if (currentKey && el.windowSelect.value !== currentKey) {
        el.windowSelect.value = currentKey;
      }
      return;
    }
    if (document.activeElement === el.windowSelect) {
      state.pendingOptionsRefresh = true;
      return;
    }

    state.pendingOptionsRefresh = false;
    state.lastOptionsSignature = signature;
    el.windowSelect.innerHTML = '';

    if (!IS_VIEWER) {
      const autoOpt = document.createElement('option');
      autoOpt.value = '__auto__';
      const win = getSelectedWindow();
      autoOpt.textContent = win
        ? t('aux.auto_follow_app', { app: win.appName })
        : t('aux.auto_follow_opt');
      el.windowSelect.append(autoOpt);
    }

    if (state.windows.length === 0) {
      if (IS_VIEWER) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = t('aux.no_windows_opt');
        el.windowSelect.append(opt);
      }
      return;
    }

    const vdispWins = state.windows.filter((w) => w.inVirtualDisplay);
    const normalWins = state.windows.filter((w) => !w.inVirtualDisplay);

    const appendGroup = (label, list) => {
      if (list.length === 0) return;
      const grp = document.createElement('optgroup');
      grp.label = label;
      for (const w of list) {
        const opt = document.createElement('option');
        opt.value = `${w.pid}:${w.windowId}`;
        const shortTitle = w.title && w.title !== w.appName ? ` — ${w.title}` : '';
        const prefix = w.inVirtualDisplay ? `[${t('aux.vdisp_tag', { id: w.displayId })}] ` : '';
        opt.textContent = `${prefix}${w.appName}${shortTitle}`.slice(0, 60);
        grp.append(opt);
      }
      el.windowSelect.append(grp);
    };

    appendGroup(t('aux.group_vdisp'), vdispWins);
    appendGroup(t('aux.group_normal'), normalWins);
    if (currentKey) {
      el.windowSelect.value = currentKey;
    }
  }

  function selectWindowForInlinePreview(win) {
    if (!win?.pid || !win?.windowId) return;
    const targetChanged =
      !state.selected || state.selected.pid !== win.pid || state.selected.windowId !== win.windowId;
    state.selected = { pid: win.pid, windowId: win.windowId };
    state.autoFollow = false;
    state.previewOpen = true;
    state.userCollapsedPreview = false;
    state.lastEtag = '';
    if (targetChanged) {
      state.frameSize = null;
      hideAllVirtualCursors({ resetSeq: true });
      setTakeoverMode(false, { silent: true, restoreXray: false });
      clearXrayOverlay({ disable: true });
    }
    renderWindowList();
    syncControlsUI();
    syncVirtualCursors();
    scheduleNextFrame(10);
  }

  async function focusWindow(win) {
    try {
      const res = await apiFetch('/api/window/bring-to-front', {
        method: 'POST',
        body: JSON.stringify({ pid: win.pid, windowId: win.windowId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      showToast(t('aux.toast.focus_ok', { app: win.appName || 'App' }));
    } catch (err) {
      showToast(err?.message || 'failed', { isError: true });
    }
  }

  async function moveWindowToVirtualDisplay(win) {
    if (!win || !state.displays[0]) return;
    try {
      const res = await apiFetch('/api/window/move-to-display', {
        method: 'POST',
        body: JSON.stringify({
          pid: win.pid,
          windowId: win.windowId,
          displayId: state.displays[0].displayId,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) throw new Error(data?.error || t('aux.toast.move_vdisp_fail'));
      showToast(t('aux.toast.move_vdisp_ok'));
      state.lastEtag = '';
      await pollState({ force: true });
      if (state.previewOpen) scheduleNextFrame(80);
    } catch (err) {
      showToast(err?.message || t('aux.toast.move_vdisp_fail'), { isError: true });
    }
  }

  async function moveWindowToMainDisplay(win) {
    if (!win) return;
    try {
      const res = await apiFetch('/api/window/move-to-main', {
        method: 'POST',
        body: JSON.stringify({
          pid: win.pid,
          windowId: win.windowId,
          focus: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) throw new Error(data?.error || t('aux.toast.move_main_fail'));
      showToast(t('aux.toast.move_main_ok'));
      state.lastEtag = '';
      await pollState({ force: true });
      if (state.previewOpen) scheduleNextFrame(80);
    } catch (err) {
      showToast(err?.message || t('aux.toast.move_main_fail'), { isError: true });
    }
  }

  function syncControlsUI() {
    const win = getSelectedWindow();
    const hasDisplay = state.displays.length > 0;

    if (!IS_VIEWER) {
      if (el.standbyCard) el.standbyCard.classList.toggle('hidden', state.previewOpen);
      if (el.previewCard) el.previewCard.classList.toggle('hidden', !state.previewOpen);
      if (el.standbyDot) el.standbyDot.classList.toggle('active', state.pipVisible || state.agentActive);
      if (el.standbyTitle) {
        if (state.pipSupported) {
          el.standbyTitle.textContent =
            state.pipVisible || state.agentActive ? t('aux.standby.title_active') : t('aux.standby.title');
        } else {
          el.standbyTitle.textContent = state.agentActive
            ? t('aux.standby.title_split_active')
            : t('aux.standby.title_split');
        }
      }
      if (el.standbyDesc) {
        el.standbyDesc.textContent = state.pipSupported ? t('aux.standby.desc') : t('aux.standby.desc_split');
      }
      if (el.btnStandbyPip) {
        if (state.pipSupported) {
          el.btnStandbyPip.textContent = state.pipVisible ? t('aux.standby.hide_pip') : t('aux.standby.pop_pip');
        } else {
          el.btnStandbyPip.textContent = t('aux.popout_btn');
        }
      }
      if (!state.previewOpen && state.status === 'ready') {
        setPill(state.pipVisible || state.agentActive ? 'live' : 'idle', t('aux.pill_standby'));
      }
    }

    if (el.captionApp) {
      el.captionApp.textContent = win
        ? `${win.appName}${win.title && win.title !== win.appName ? ` · ${win.title}` : ''}`
        : t('aux.stage_no_window');
    }
    if (el.viewerTitle && win) {
      el.viewerTitle.textContent = `${win.appName}${win.title && win.title !== win.appName ? ` — ${win.title}` : ''}`;
    }
    if (el.lbTitle) {
      el.lbTitle.textContent = win ? `${win.appName} — ${win.title}` : t('aux.lb_title_default');
    }

    if (el.captionVdisp) {
      if (win && win.inVirtualDisplay) {
        el.captionVdisp.textContent = t('aux.vdisp_tag', { id: win.displayId });
        el.captionVdisp.classList.remove('hidden');
      } else {
        el.captionVdisp.classList.add('hidden');
      }
    }

    if (el.btnMoveVdisp && el.moveVdispLabel) {
      const canMoveToMain = Boolean(win && win.inVirtualDisplay);
      const canMoveToVdisp = Boolean(win && !win.inVirtualDisplay && hasDisplay && !win.isHostApp);
      el.btnMoveVdisp.classList.toggle('hidden', !canMoveToMain && !canMoveToVdisp);
      el.moveVdispLabel.textContent = canMoveToMain ? t('aux.move_to_main') : t('aux.move_to_vdisp');
    }

    if (el.btnPipToggle) {
      el.btnPipToggle.classList.toggle('active', state.pipSupported && state.pipVisible);
      if (el.pipToggleLabel) {
        el.pipToggleLabel.textContent = state.pipSupported
          ? state.pipVisible
            ? t('aux.pip_btn_active')
            : t('aux.pip_btn')
          : t('aux.popout_btn');
      }
    }

    if (el.btnAutoFollow) {
      el.btnAutoFollow.classList.toggle('active', state.autoFollow);
      el.btnAutoFollow.textContent = t('aux.follow_agent');
    }

    const vdispPairs = [
      [el.btnVdisp, el.vdispBtnLabel],
      [el.btnVdispInline, el.vdispInlineLabel],
    ];
    const isMac = BOOT.platform === 'darwin';
    const ownedDisplay = state.displays.find((d) => state.ownedDisplayIds.includes(d.displayId));
    for (const [btn, label] of vdispPairs) {
      if (!btn || !label) continue;
      btn.classList.toggle('hidden', !isMac);
      if (ownedDisplay) {
        btn.classList.add('active');
        btn.disabled = false;
        label.textContent = t('aux.vdisp_remove', { id: ownedDisplay.displayId });
      } else if (hasDisplay) {
        btn.classList.add('active');
        btn.disabled = true;
        label.textContent = t('aux.vdisp_agent', { id: state.displays[0].displayId });
      } else {
        btn.classList.remove('active');
        btn.disabled = false;
        label.textContent = t('aux.vdisp_add');
      }
    }

    for (const rBtn of [el.btnRevoke, el.btnRevokeInline]) {
      if (rBtn && !state.revokeArmed) {
        rBtn.textContent = t('aux.stop');
      }
    }

    if (el.pauseIcon) {
      el.pauseIcon.innerHTML = state.paused ? ICONS.play : ICONS.pause;
    }

    syncRecordingUI();
    syncXrayUI();
    syncSseIndicator();
    renderMissionControl();
  }

  function updateGuardrailCountdown() {
    if (IS_VIEWER) return;
    const gr = state.coop.pendingGuardrail;
    if (!gr || !el.grTimer) return;
    const sec = COOP_CLIENT.computeGuardrailRemainingSec ? COOP_CLIENT.computeGuardrailRemainingSec(gr) : 0;
    el.grTimer.textContent = t('coop.guardrail.countdown', { sec });
  }

  function syncOverLightboxLayout() {
    if (IS_VIEWER) return;
    const capsules = [
      el.agentPausedBar,
      el.guardrailCapsule,
      el.guidedStepCapsule,
      el.watchdogCapsule,
    ].filter(Boolean);

    if (!state.expanded) {
      for (const cap of capsules) {
        if (cap.style) cap.style.top = '';
      }
      return;
    }

    const lbBar =
      el.lightboxBar ||
      el.lightbox?.querySelector?.('.lightbox-bar') ||
      document.querySelector?.('.lightbox-bar') ||
      null;
    const measuredBarH =
      Number(lbBar?.offsetHeight || 0) || Number(lbBar?.getBoundingClientRect?.()?.height || 0);
    const barH = measuredBarH > 0 ? Math.round(measuredBarH) : 48;
    document.documentElement?.style?.setProperty?.('--lb-bar-h', `${barH}px`);
    if (el.lightbox?.style?.setProperty) {
      el.lightbox.style.setProperty('--lb-bar-h', `${barH}px`);
    }

    let curTop = barH + 6;
    for (const cap of capsules) {
      const isVisibleOver =
        cap.classList?.contains('over-lightbox') && !cap.classList?.contains('hidden');
      if (isVisibleOver) {
        if (cap.style) cap.style.top = `${curTop}px`;
        const measuredH =
          Number(cap.offsetHeight || 0) || Number(cap.getBoundingClientRect?.()?.height || 0);
        const capH = measuredH > 0 ? Math.round(measuredH) : 38;
        curTop += capH + 6;
      } else if (cap.style) {
        cap.style.top = '';
      }
    }
  }

  function syncGuardrailUI() {
    if (IS_VIEWER) return;
    const gr = state.coop.pendingGuardrail;
    const active = Boolean(gr && gr.id);
    if (el.grIcon && !el.grIcon.innerHTML) {
      el.grIcon.innerHTML = getIcon('shield');
    }
    if (el.guardrailCapsule) {
      el.guardrailCapsule.classList.toggle('hidden', !active);
      el.guardrailCapsule.classList.toggle('over-lightbox', active && state.expanded);
    }
    if (active) {
      if (el.grSummary) el.grSummary.textContent = COOP_CLIENT.formatGuardrailSummary ? COOP_CLIENT.formatGuardrailSummary(gr) : '';
      updateGuardrailCountdown();
      if (!guardrailTickTimer && !unloaded) {
        guardrailTickTimer = setInterval(updateGuardrailCountdown, 500);
      }
    } else if (guardrailTickTimer) {
      clearInterval(guardrailTickTimer);
      guardrailTickTimer = null;
    }
    const busy = Boolean(state.guardrailBusy);
    for (const btn of [el.btnGrOnce, el.btnGrSession, el.btnGrDeny]) {
      if (!btn) continue;
      btn.disabled = !active || busy;
      btn.classList.toggle('is-busy', busy);
    }
    syncOverLightboxLayout();
  }

  function syncAgentPauseUI() {
    if (IS_VIEWER) return;
    const paused = Boolean(state.coop.paused);
    const busy = Boolean(state.coopBusy);
    const labelText = paused ? t('coop.agent_resume') : t('coop.agent_pause');
    const tipText = paused ? t('coop.agent_resume_tip') : t('coop.agent_pause_tip');

    for (const [btn, lbl] of [
      [el.btnAgentPauseStandby, el.agentPauseStandbyLabel],
      [el.btnAgentPauseInline, el.agentPauseInlineLabel],
    ]) {
      if (!btn) continue;
      btn.disabled = busy;
      btn.classList.toggle('is-agent-paused', paused);
      btn.classList.toggle('is-busy', busy);
      btn.setAttribute('aria-pressed', paused ? 'true' : 'false');
      btn.title = tipText;
      if (lbl) lbl.textContent = labelText;
    }

    if (el.agentPausedBar) {
      el.agentPausedBar.classList.toggle('hidden', !paused);
      el.agentPausedBar.classList.toggle('over-lightbox', paused && state.expanded);
    }
    if (el.agentPausedReason) {
      el.agentPausedReason.textContent = COOP_CLIENT.formatPauseReason
        ? COOP_CLIENT.formatPauseReason(state.coop.reason, (key) => t(key))
        : t('coop.paused_reason_generic');
    }
    for (const btn of [el.btnAgentResume, el.btnAgentAbort]) {
      if (!btn) continue;
      btn.disabled = !paused || busy;
      btn.classList.toggle('is-busy', busy);
    }
    syncOverLightboxLayout();
  }

  function getEffectiveTakeoverCount() {
    return Math.max(Number(state.coop.takeoverSummary?.count || 0), Number(state.localTakeoverCount || 0));
  }

  function syncGuidedStepUI() {
    if (IS_VIEWER) return;
    const gs = state.coop.guidedStep;
    const active = Boolean(gs && gs.id);
    if (el.gsIcon && !el.gsIcon.innerHTML) {
      el.gsIcon.innerHTML = getIcon('stepNext');
    }
    if (el.guidedStepCapsule) {
      el.guidedStepCapsule.classList.toggle('hidden', !active);
      el.guidedStepCapsule.classList.toggle('over-lightbox', active && state.expanded);
    }
    if (active) {
      const stepNum = Number(gs.step || 0);
      const totalNum = Number(gs.totalSteps || 0);
      if (el.gsBadge) {
        el.gsBadge.textContent =
          stepNum > 0 && totalNum > 0
            ? t('coop.step.badge', { step: stepNum, total: totalNum })
            : t('coop.step.badge_single');
      }
      if (el.gsInstruction) {
        el.gsInstruction.textContent = String(gs.instruction || '').trim();
      }
    }
    const busy = Boolean(state.guidedStepBusy);
    for (const btn of [el.btnGsNext, el.btnGsSkip, el.btnGsCancel]) {
      if (!btn) continue;
      btn.disabled = !active || busy;
      btn.classList.toggle('is-busy', busy);
    }
    syncOverLightboxLayout();
  }

  function syncWatchdogUI() {
    if (IS_VIEWER) return;
    const wd = state.coop.watchdogAlert;
    const active = Boolean(wd && wd.id);
    if (el.wdIcon && !el.wdIcon.innerHTML) {
      el.wdIcon.innerHTML = getIcon('watchdog');
    }
    if (el.watchdogCapsule) {
      el.watchdogCapsule.classList.toggle('hidden', !active);
      el.watchdogCapsule.classList.toggle('over-lightbox', active && state.expanded);
    }
    if (active) {
      if (el.wdBadge) {
        el.wdBadge.textContent =
          wd.kind === 'dialog' ? t('coop.watchdog.badge_dialog') : t('coop.watchdog.badge_stall');
      }
      if (el.wdSummary) {
        el.wdSummary.textContent = String(wd.summary || wd.title || '').trim();
      }
    }
    const busy = Boolean(state.watchdogBusy || state.coopBusy);
    for (const btn of [el.btnWdTakeover, el.btnWdPause, el.btnWdDismiss]) {
      if (!btn) continue;
      btn.disabled = !active || busy;
      btn.classList.toggle('is-busy', busy);
    }
    syncOverLightboxLayout();
  }

  function syncHandbackUI() {
    if (IS_VIEWER) return;
    const count = getEffectiveTakeoverCount();
    const showInLightbox = Boolean(state.expanded && (state.takeover || count > 0 || state.coop.paused));
    const showInAux = Boolean(!state.expanded && count > 0);
    const labelText =
      count > 0 ? t('coop.handback.btn_count', { count }) : t('coop.handback.btn');
    const busy = Boolean(state.handbackBusy);

    if (el.handbackIcon && !el.handbackIcon.innerHTML) {
      el.handbackIcon.innerHTML = getIcon('handback');
    }
    if (el.lbHandbackIcon && !el.lbHandbackIcon.innerHTML) {
      el.lbHandbackIcon.innerHTML = getIcon('handback');
    }
    if (el.handbackBar) {
      el.handbackBar.classList.toggle('hidden', !showInAux);
    }
    if (el.handbackLabel) {
      el.handbackLabel.textContent = labelText;
    }
    if (el.btnHandback) {
      el.btnHandback.disabled = !showInAux || busy;
      el.btnHandback.classList.toggle('is-busy', busy);
    }
    if (el.lbHandbackBar) {
      el.lbHandbackBar.classList.toggle('hidden', !showInLightbox);
    }
    if (el.lbHandbackLabel) {
      el.lbHandbackLabel.textContent = labelText;
    }
    if (el.btnLbHandback) {
      el.btnLbHandback.disabled = !showInLightbox || busy;
      el.btnLbHandback.classList.toggle('is-busy', busy);
    }
  }

  function applyCoopState(raw, { notifyReasonToast = false } = {}) {
    if (IS_VIEWER || !raw || typeof raw !== 'object') return;
    const src = raw.coop && typeof raw.coop === 'object' ? raw.coop : raw;
    const wasPaused = Boolean(state.coop.paused);
    if (typeof src.paused === 'boolean') {
      state.coop.paused = src.paused;
    }
    if (src.reason !== undefined) {
      state.coop.reason = String(src.reason || '');
    }
    if (src.pausedAt !== undefined) {
      state.coop.pausedAt = Number(src.pausedAt || 0);
    }
    if (src.pendingGuardrail !== undefined) {
      state.coop.pendingGuardrail = src.pendingGuardrail && src.pendingGuardrail.id ? src.pendingGuardrail : null;
    }
    if (src.activeAnnotations !== undefined) {
      applyAnnotationsState(src.activeAnnotations);
    }
    if (src.guidedStep !== undefined) {
      state.coop.guidedStep = src.guidedStep && src.guidedStep.id ? src.guidedStep : null;
    }
    if (src.watchdogAlert !== undefined) {
      state.coop.watchdogAlert = src.watchdogAlert && src.watchdogAlert.id ? src.watchdogAlert : null;
    }
    if (src.takeoverSummary !== undefined) {
      state.coop.takeoverSummary =
        src.takeoverSummary && Number(src.takeoverSummary.count || 0) > 0 ? src.takeoverSummary : null;
      if (!state.coop.takeoverSummary) {
        state.localTakeoverCount = 0;
      }
    }
    syncAgentPauseUI();
    syncGuardrailUI();
    syncGuidedStepUI();
    syncWatchdogUI();
    syncHandbackUI();
    renderMissionControl();

    if (notifyReasonToast && !wasPaused && state.coop.paused) {
      const r = String(state.coop.reason || '').toLowerCase();
      if (r === 'double_esc' || r === 'doubleesc' || r === 'esc') {
        showToast(t('coop.toast_paused_double_esc'));
      } else if (r === 'mouse_override' || r === 'human_mouse_override' || r === 'humanmouseoverride') {
        showToast(t('coop.toast_paused_mouse'));
      }
    }
  }

  const coopCtrl = COOP_CLIENT.createCoopClient?.({
    apiFetch,
    state,
    isReadOnly: () => IS_VIEWER,
    getConversationId: () => activeConversationId,
    applyCoopState,
    syncGuidedStep: syncGuidedStepUI,
    syncWatchdog: syncWatchdogUI,
    syncHandback: syncHandbackUI,
    syncGuardrail: syncGuardrailUI,
    syncAgentPause: syncAgentPauseUI,
    showToast,
    formatMessage: (key, _fallback, vars) => t(key, vars),
    defaultErrorText: 'failed',
    onHandbackCleared: () => {
      if (el.handbackNote) el.handbackNote.value = '';
      if (el.lbHandbackNote) el.lbHandbackNote.value = '';
      setTakeoverMode(false, { silent: true });
    },
    onResumeCleared: () => {
      if (el.agentPausedNote) el.agentPausedNote.value = '';
    },
  });

  async function resolveGuidedStep(action) {
    return coopCtrl?.resolveGuidedStep(action);
  }

  async function dismissWatchdogAlert() {
    return coopCtrl?.dismissWatchdogAlert();
  }

  async function triggerWatchdogTakeover() {
    if (IS_VIEWER || state.watchdogBusy) return;
    const wd = state.coop.watchdogAlert;
    const wdId = wd?.id ? String(wd.id) : '';
    const wdPid = Number(wd?.pid || 0);
    let wdWid = Number(wd?.windowId || 0);
    if (wdPid > 0 && wdWid <= 0) {
      const match = (state.windows || []).find((w) => Number(w.pid) === wdPid && Number(w.windowId) > 0);
      if (match) wdWid = Number(match.windowId);
    }
    if (wdPid > 0 && wdWid > 0) {
      selectWindowForInlinePreview({ pid: wdPid, windowId: wdWid });
    } else if (state.selected) {
      state.previewOpen = true;
      syncControlsUI();
    } else if (Array.isArray(state.windows) && state.windows[0]?.pid && state.windows[0]?.windowId) {
      selectWindowForInlinePreview({ pid: state.windows[0].pid, windowId: state.windows[0].windowId });
    }
    if (!state.expanded) {
      openLightbox();
    }
    setTakeoverMode(true);
    await coopCtrl?.commitWatchdogTakeover({ wdId });
  }

  async function handBackToAgent(noteInputEl = null) {
    if (IS_VIEWER || state.handbackBusy) return;
    const sourceNote =
      noteInputEl?.value !== undefined
        ? noteInputEl.value
        : (state.expanded ? el.lbHandbackNote?.value : el.handbackNote?.value) || '';
    return coopCtrl?.handBackToAgent({ note: sourceNote });
  }

  function applyGuardrailEvent(raw) {
    coopCtrl?.applyGuardrailEvent(raw);
  }

  async function resolveGuardrailDecision(decision) {
    return coopCtrl?.resolveGuardrailDecision(decision);
  }

  async function pauseAgentExecution(reason = 'manual') {
    return coopCtrl?.pauseAgentExecution(reason);
  }

  async function resumeAgentExecution({ abort = false, note = '' } = {}) {
    return coopCtrl?.resumeAgentExecution({ abort, note });
  }

  function syncTakeoverUI() {
    if (IS_VIEWER) return;
    const hasTarget = Boolean(state.selected?.pid && state.selected?.windowId);
    if (state.takeover && (!state.expanded || !hasTarget)) {
      state.takeover = false;
      state.takeoverPausedXray = false;
      clearTimeout(takeoverClickTimer);
      takeoverClickTimer = null;
      clearTimeout(takeoverWheelTimer);
      takeoverWheelTimer = null;
      pendingTakeoverWheel = null;
    }
    const active = Boolean(state.takeover && state.expanded && hasTarget);
    if (el.lbTakeoverToggle) {
      el.lbTakeoverToggle.disabled = !hasTarget;
      el.lbTakeoverToggle.classList.toggle('active', active);
      el.lbTakeoverToggle.classList.toggle('is-disabled', !hasTarget);
      el.lbTakeoverToggle.classList.toggle('is-busy', Boolean(state.takeoverBusy));
      el.lbTakeoverToggle.setAttribute('aria-pressed', active ? 'true' : 'false');
      el.lbTakeoverToggle.setAttribute('aria-disabled', hasTarget ? 'false' : 'true');
      el.lbTakeoverToggle.title = !hasTarget
        ? t('coop.takeover.tip_no_target')
        : active
          ? t('coop.takeover.tip_active')
          : t('coop.takeover.tip');
    }
    if (el.lbTakeoverIcon && !el.lbTakeoverIcon.innerHTML) {
      el.lbTakeoverIcon.innerHTML = getIcon('takeover');
    }
    if (el.lbTakeoverLabel) {
      el.lbTakeoverLabel.textContent = active ? t('coop.takeover.active') : t('coop.takeover.toggle');
    }
    if (el.lbTakeoverBadge) {
      el.lbTakeoverBadge.textContent = t('coop.takeover.hint');
    }
    if (el.lbTakeoverLayer) {
      el.lbTakeoverLayer.classList.toggle('hidden', !active);
      el.lbTakeoverLayer.setAttribute('aria-hidden', active ? 'false' : 'true');
    }
    syncHandbackUI();
  }

  function setTakeoverMode(nextActive, { silent = false, restoreXray = true } = {}) {
    if (IS_VIEWER) return false;
    const want = Boolean(nextActive);
    if (want) {
      if (!state.expanded) return false;
      if (!state.selected?.pid || !state.selected?.windowId) {
        if (!silent) showToast(t('coop.takeover.toast_no_target'), { isError: true });
        syncTakeoverUI();
        return false;
      }
      if (state.xray.enabled) {
        state.takeoverPausedXray = true;
        clearXrayOverlay({ disable: true });
      }
      state.takeover = true;
      syncTakeoverUI();
      if (!silent) showToast(t('coop.takeover.toast_on'));
      return true;
    }

    const wasActive = state.takeover;
    const shouldRestoreXray = restoreXray && state.takeoverPausedXray && state.expanded;
    state.takeover = false;
    state.takeoverPausedXray = false;
    lbTakeoverDragTracker?.cancel?.();
    clearTimeout(takeoverClickTimer);
    takeoverClickTimer = null;
    clearTimeout(takeoverWheelTimer);
    takeoverWheelTimer = null;
    pendingTakeoverWheel = null;
    syncTakeoverUI();

    if (shouldRestoreXray) {
      state.xray.enabled = true;
      syncXrayUI();
      void fetchXrayElements({ force: false });
    }
    if (wasActive && !silent) {
      showToast(t('coop.takeover.toast_off'));
    }
    return false;
  }

  function triggerLbTakeoverRipple(vx, vy, { right = false } = {}) {
    if (!el.lbTakeoverRipple) return;
    el.lbTakeoverRipple.classList.remove('active', 'right');
    el.lbTakeoverRipple.style.setProperty('--rx', `${vx}px`);
    el.lbTakeoverRipple.style.setProperty('--ry', `${vy}px`);
    if (right) el.lbTakeoverRipple.classList.add('right');
    void el.lbTakeoverRipple.offsetWidth;
    el.lbTakeoverRipple.classList.add('active');
  }

  function mapLightboxClientPoint(clientX, clientY) {
    if (IS_VIEWER || typeof SHARED?.mapClientPointToTarget !== 'function' || !el.lbViewport) return null;
    const rect = el.lbViewport.getBoundingClientRect?.();
    const win = getSelectedWindow();
    const sourceSize = getVirtualCursorSourceSize();
    const targetBounds =
      win?.bounds?.width > 16 && win?.bounds?.height > 16
        ? win.bounds
        : state.activeTargetBounds?.width > 16 && state.activeTargetBounds?.height > 16
          ? state.activeTargetBounds
          : sourceSize;
    const tf = typeof viewport.getTransform === 'function' ? viewport.getTransform() : { zoom: 1, panX: 0, panY: 0 };
    return SHARED.mapClientPointToTarget({
      clientX,
      clientY,
      viewportRect: rect,
      sourceSize,
      targetBounds,
      transform: tf,
    });
  }

  async function sendTakeoverInput(inputPayload, ripplePt = null) {
    if (IS_VIEWER) return false;
    if (!state.selected?.pid || !state.selected?.windowId) {
      showToast(t('coop.takeover.toast_no_target'), { isError: true });
      return false;
    }
    if (ripplePt) {
      triggerLbTakeoverRipple(ripplePt.vx, ripplePt.vy, { right: inputPayload.action === 'right_click' });
    }
    state.takeoverBusy = true;
    syncTakeoverUI();
    try {
      if (typeof COOP_CLIENT.postTakeoverInput !== 'function') {
        throw new Error('Takeover client unavailable');
      }
      const data = await COOP_CLIENT.postTakeoverInput(apiFetch, {
        pid: state.selected.pid,
        windowId: state.selected.windowId,
        inputPayload,
      });
      if (data?.coop) {
        applyCoopState(data.coop);
      } else if (data?.takeoverSummary) {
        applyCoopState({ takeoverSummary: data.takeoverSummary });
      } else {
        state.localTakeoverCount += 1;
        syncHandbackUI();
      }
      state.lastEtag = '';
      if (!state.paused && (IS_VIEWER || state.previewOpen || state.expanded)) {
        scheduleNextFrame(35);
      }
      return true;
    } catch (err) {
      showToast(t('coop.takeover.toast_fail', { err: err?.message || 'failed' }), { isError: true });
      return false;
    } finally {
      state.takeoverBusy = false;
      syncTakeoverUI();
    }
  }

  const NOOP = () => {};
  const makeStub = (names) => Object.fromEntries(names.map((n) => [n, NOOP]));

  const xrayCtrl =
    typeof window.AgyCuAppXray?.createXrayController === 'function'
      ? window.AgyCuAppXray.createXrayController({
          state,
          el,
          isViewer: IS_VIEWER,
          apiFetch,
          viewport,
          shared: SHARED,
          coopClient: COOP_CLIENT,
          t,
          getIcon,
          showToast,
          getSelectedWindow,
          getVirtualCursorSourceSize,
          setTakeoverMode,
          applyCoopState,
          scheduleNextFrame,
        })
      : makeStub(['syncXrayUI', 'clearXrayOverlay', 'repositionXrayOverlay', 'renderXrayBoxes', 'fetchXrayElements', 'toggleXray', 'wireEvents', 'destroy']);

  const annotationsCtrl =
    typeof window.AgyCuAppAnnotations?.createAnnotationsController === 'function'
      ? window.AgyCuAppAnnotations.createAnnotationsController({
          state,
          el,
          isViewer: IS_VIEWER,
          isUnloaded: () => unloaded,
          apiFetch,
          viewport,
          shared: SHARED,
          t,
          getIcon,
          showToast,
          getSelectedWindow,
          getVirtualCursorSourceSize,
        })
      : makeStub(['syncAnnotationsButtons', 'repositionAnnotationsOverlay', 'applyAnnotationsState', 'clearAnnotationsRemote', 'wireEvents', 'destroy']);

  const activityCtrl =
    !IS_VIEWER && typeof window.AgyCuAppActivity?.createActivityController === 'function'
      ? window.AgyCuAppActivity.createActivityController({
          state,
          el,
          isViewer: IS_VIEWER,
          isUnloaded: () => unloaded,
          token: TOKEN,
          apiFetch,
          shared: SHARED,
          i18n: I18N,
          icons: ICONS,
          getConversationId: () => activeConversationId,
          t,
          showToast,
          computeWindowOptionsSignature,
          selectWindowForInlinePreview,
          focusWindow,
          moveWindowToVirtualDisplay,
          moveWindowToMainDisplay,
          openWindowInPip,
          triggerPopout,
          pollState,
        })
      : makeStub(['syncExportButtonsUI', 'renderMissionControl', 'exportActivity', 'focusActivityRow', 'renderFilmstripPreview', 'renderActivityFilmstrip', 'renderActivityTimeline', 'loadFullActivityTimeline', 'handleSseActivity', 'disarmSessionRevoke', 'renderSessionsPanel', 'renderWindowList', 'wireEvents', 'destroy']);

  const macrosCtrl =
    !IS_VIEWER && typeof window.AgyCuAppMacros?.createMacrosController === 'function'
      ? window.AgyCuAppMacros.createMacrosController({
          state,
          el,
          isViewer: IS_VIEWER,
          isUnloaded: () => unloaded,
          apiFetch,
          getConversationId: () => activeConversationId,
          getLang: () => I18N?.lang || 'zh-CN',
          t,
          showToast,
          getSelectedWindow,
          syncExportButtonsUI: () => activityCtrl.syncExportButtonsUI(),
          scheduleNextFrame,
        })
      : makeStub(['replayTimeline', 'openSaveMacroBar', 'closeSaveMacroBar', 'confirmSaveMacro', 'loadMacros', 'disarmMacroDelete', 'runSavedMacro', 'handleMacroDeleteClick', 'renderMacrosPanel', 'wireEvents', 'destroy']);

  const recordingsCtrl =
    !IS_VIEWER && typeof window.AgyCuAppRecordings?.createRecordingsController === 'function'
      ? window.AgyCuAppRecordings.createRecordingsController({
          state,
          el,
          isViewer: IS_VIEWER,
          isUnloaded: () => unloaded,
          platform: BOOT.platform,
          token: TOKEN,
          apiFetch,
          shared: SHARED,
          getLang: () => I18N?.lang || 'zh-CN',
          t,
          showToast,
          revealRecordingInFinder,
        })
      : makeStub(['buildRecordingStreamUrl', 'formatFileSizeKb', 'disarmRecordingDelete', 'selectRecording', 'renderRecordingGalleryList', 'loadRecordings', 'openRecordingGallery', 'closeRecordingGallery', 'handleGalleryDeleteClick', 'wireEvents', 'destroy']);

  const { syncXrayUI, clearXrayOverlay, repositionXrayOverlay, renderXrayBoxes, fetchXrayElements } = xrayCtrl;
  const { syncAnnotationsButtons, repositionAnnotationsOverlay, applyAnnotationsState } = annotationsCtrl;
  const {
    renderMissionControl,
    renderActivityTimeline,
    loadFullActivityTimeline,
    handleSseActivity,
    renderSessionsPanel,
    renderWindowList,
  } = activityCtrl;
  const { loadMacros, renderMacrosPanel } = macrosCtrl;
  const { loadRecordings, closeRecordingGallery, renderRecordingGalleryList } = recordingsCtrl;

  function openLightbox() {
    if (IS_VIEWER || !el.lightbox) return;
    if (!state.selected && !viewport.hasFrame) return;
    state.expanded = true;
    state.lastEtag = '';
    stageCursorOverlay?.hide();
    el.lightbox.classList.remove('hidden');
    viewport.resetZoom();
    syncVirtualCursors();
    syncXrayUI();
    syncTakeoverUI();
    syncAgentPauseUI();
    syncGuardrailUI();
    syncGuidedStepUI();
    syncWatchdogUI();
    syncHandbackUI();
    renderMissionControl();
    syncOverLightboxLayout();
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => syncOverLightboxLayout());
    }
    repositionAnnotationsOverlay();
    scheduleNextFrame(10);
  }

  function closeLightbox() {
    if (IS_VIEWER || !el.lightbox) return;
    state.expanded = false;
    state.lastEtag = '';
    lbCursorOverlay?.hide();
    setTakeoverMode(false, { silent: true, restoreXray: false });
    clearXrayOverlay({ disable: true });
    el.lightbox.classList.add('hidden');
    viewport.scheduleRender();
    syncVirtualCursors();
    syncAgentPauseUI();
    syncGuardrailUI();
    syncGuidedStepUI();
    syncWatchdogUI();
    syncHandbackUI();
    renderMissionControl();
    syncOverLightboxLayout();
    repositionAnnotationsOverlay();
    scheduleNextFrame(10);
  }

  function applyPipState(pip) {
    if (!pip || typeof pip !== 'object') return;
    if (typeof pip.visible === 'boolean') state.pipVisible = pip.visible;
    if (typeof pip.supported === 'boolean') state.pipSupported = pip.supported;
    if (pip.activeTarget !== undefined) {
      state.agentTarget = pip.activeTarget || null;
      state.pipCursorTarget = null;
    }
    if (typeof pip.virtualCursorEnabled === 'boolean') {
      state.virtualCursorEnabled = pip.virtualCursorEnabled;
    }
    if (pip.activeTargetBounds !== undefined) state.activeTargetBounds = pip.activeTargetBounds || null;
    if (pip.cursor !== undefined) state.pipCursor = pip.cursor || null;
    if (Array.isArray(pip.activeRuns)) state.activeRuns = pip.activeRuns;

    const lastDirect = Number(pip.lastDirectActivityAt || 0);
    const hasRecentDirectTool =
      Number(pip.inflightCount || 0) > 0 || (lastDirect > 0 && Date.now() - lastDirect < 20_000);
    const recentlyActive =
      Boolean(state.agentTarget?.pid) && !pip.actionEnded && hasRecentDirectTool;
    if (state.agentActive && !recentlyActive) {
      // Reset manual collapse memory once an agent run finishes so future runs can auto-expand cleanly.
      state.userCollapsedPreview = false;
    }
    if (recentlyActive && !state.agentActive && !state.userCollapsedPreview && !IS_VIEWER) {
      state.previewOpen = true;
      scheduleNextFrame(15);
    }
    state.agentActive = recentlyActive;
  }

  function isPaneLayoutVisible() {
    if (unloaded || document.hidden) return false;
    if (!IS_VIEWER) {
      if (
        typeof window.innerWidth === 'number' &&
        typeof window.innerHeight === 'number' &&
        (window.innerWidth <= 0 || window.innerHeight <= 0)
      ) {
        return false;
      }
      const docEl = document.documentElement;
      if (
        docEl &&
        typeof docEl.clientWidth === 'number' &&
        typeof docEl.clientHeight === 'number' &&
        (docEl.clientWidth <= 0 || docEl.clientHeight <= 0)
      ) {
        return false;
      }
    }
    return true;
  }

  function buildEventsUrl() {
    const qs = new URLSearchParams();
    if (TOKEN) qs.set('token', TOKEN);
    if (activeConversationId) qs.set('conversationId', activeConversationId);
    if (IS_PLUGIN_SCHEME) qs.set('transport', 'plugin');
    const suffix = qs.toString();
    return suffix ? `/api/events?${suffix}` : '/api/events';
  }

  function syncSseIndicator() {
    if (!el.sseDot) return;
    const connected = Boolean(state.sseConnected);
    el.sseDot.classList.toggle('hidden', !connected);
    el.sseDot.classList.toggle('connected', connected);
    el.sseDot.title = t('aux.sse_live');
  }

  const parseSseData = (ev) => (COOP_CLIENT.parseSseData ? COOP_CLIENT.parseSseData(ev) : null);

  function handleSsePip(payload) {
    if (
      activeConversationId &&
      payload?.conversationId &&
      String(payload.conversationId) !== activeConversationId
    ) {
      return;
    }
    const pip = payload?.pip || payload;
    if (!pip || typeof pip !== 'object') return;
    const prevTargetPid = Number(state.agentTarget?.pid || 0);
    const prevTargetWid = Number(state.agentTarget?.windowId || 0);
    applyPipState(pip);
    if (state.autoFollow && state.agentTarget?.pid) {
      const hit =
        (state.agentTarget.windowId &&
          state.windows.find(
            (w) => w.pid === state.agentTarget.pid && w.windowId === state.agentTarget.windowId,
          )) ||
        state.windows.find((w) => w.pid === state.agentTarget.pid);
      const nextTarget = hit
        ? { pid: hit.pid, windowId: hit.windowId }
        : state.agentTarget.windowId
          ? { pid: state.agentTarget.pid, windowId: state.agentTarget.windowId }
          : null;
      const agentTargetChanged =
        Number(state.agentTarget.pid || 0) !== prevTargetPid ||
        Number(state.agentTarget.windowId || 0) !== prevTargetWid;
      const selectedDiffers =
        nextTarget &&
        (!state.selected ||
          state.selected.pid !== nextTarget.pid ||
          state.selected.windowId !== nextTarget.windowId);
      if (selectedDiffers && (agentTargetChanged || state.agentActive)) {
        state.selected = { ...nextTarget };
        state.lastEtag = '';
        state.frameSize = null;
        hideAllVirtualCursors({ resetSeq: true });
        setTakeoverMode(false, { silent: true, restoreXray: false });
        clearXrayOverlay({ disable: true });
        if (IS_VIEWER || state.previewOpen) scheduleNextFrame(10);
      }
    }
    renderWindowOptions();
    renderWindowList();
    syncControlsUI();
    syncVirtualCursors();
  }

  function handleSseCursor(payload) {
    if (!payload || typeof payload !== 'object') return;
    if (
      activeConversationId &&
      payload.conversationId &&
      String(payload.conversationId) !== activeConversationId
    ) {
      return;
    }
    const payloadPid = Number(payload.pid || payload.activeTarget?.pid || 0);
    const payloadWid = Number(payload.windowId || payload.activeTarget?.windowId || 0);
    if (payloadPid <= 0) return;

    let matchedBySelectedFallback = false;
    if (state.agentTarget?.pid) {
      if (payloadPid !== Number(state.agentTarget.pid)) return;
      if (
        payloadWid > 0 &&
        Number(state.agentTarget.windowId || 0) > 0 &&
        payloadWid !== Number(state.agentTarget.windowId)
      ) {
        return;
      }
    } else {
      const selWin = getSelectedWindow() || state.selected;
      if (!selWin?.pid || payloadPid !== Number(selWin.pid)) return;
      if (
        payloadWid > 0 &&
        Number(selWin.windowId || 0) > 0 &&
        payloadWid !== Number(selWin.windowId)
      ) {
        return;
      }
      matchedBySelectedFallback = true;
    }

    const cursor = payload.cursor || (payload.nx !== undefined && payload.ny !== undefined ? payload : null);
    if (payload.activeTargetBounds) state.activeTargetBounds = payload.activeTargetBounds;
    if (typeof payload.virtualCursorEnabled === 'boolean') {
      state.virtualCursorEnabled = payload.virtualCursorEnabled;
    }
    if (cursor) {
      state.pipCursor = cursor;
      if (matchedBySelectedFallback) {
        const selWin = getSelectedWindow() || state.selected;
        state.pipCursorTarget = {
          pid: payloadPid,
          windowId: payloadWid || Number(selWin?.windowId || 0) || null,
        };
      }
    }
    syncVirtualCursors();
  }

  function handleSseRecording(payload, { silent = false } = {}) {
    const rec = payload?.recording || payload;
    if (!rec || typeof rec !== 'object') return;
    applyRecordingState(rec);
    syncRecordingUI();
    if (state.recording.active && !state.recording.error) {
      lastSurfacedRecError = '';
      return;
    }
    if (!IS_VIEWER && state.recording.error) {
      const errSig = `${state.recording.startedAt || 0}:${state.recording.error}`;
      if (silent) {
        lastSurfacedRecError = errSig;
      } else if (errSig !== lastSurfacedRecError) {
        lastSurfacedRecError = errSig;
        showToast(t('aux.rec_fail', { err: state.recording.error }), { isError: true });
      }
    }
  }

  function handleSseStateHint(payload) {
    if (unloaded) return;
    const reason = typeof payload?.reason === 'string' ? payload.reason : '';
    if (reason === 'settings_updated' || reason === 'settings_reset') {
      void loadUserSettings({ initial: false });
    }
    if (!IS_VIEWER && (reason === 'macros_updated' || reason === 'macro_executed')) {
      void loadMacros();
    }
    if (!IS_VIEWER && state.galleryOpen && reason === 'recordings_updated') {
      void loadRecordings();
    }
    clearTimeout(stateHintTimer);
    const force = Boolean(payload?.force);
    stateHintTimer = setTimeout(() => {
      stateHintTimer = null;
      if (!unloaded && !document.hidden) {
        void pollState({ force });
      }
    }, 120);
  }

  function closeEventSource() {
    clearTimeout(sseReconnectTimer);
    sseReconnectTimer = null;
    if (sseSource) {
      try {
        sseSource.close?.();
      } catch {
        // Ignore close errors.
      }
      sseSource = null;
    }
    if (state.sseConnected) {
      state.sseConnected = false;
      syncSseIndicator();
    }
  }

  function scheduleSseReconnect() {
    clearTimeout(sseReconnectTimer);
    sseReconnectTimer = null;
    const ES = typeof EventSource === 'function' ? EventSource : window.EventSource;
    if (unloaded || state.sseSuperseded || !isPaneLayoutVisible() || typeof ES !== 'function') return;
    const delay = Math.min(SSE_RECONNECT_MAX_MS, Math.max(SSE_RECONNECT_BASE_MS, state.sseBackoffMs));
    state.sseBackoffMs = Math.min(SSE_RECONNECT_MAX_MS, delay * 2);
    sseReconnectTimer = setTimeout(() => {
      sseReconnectTimer = null;
      if (!unloaded && !state.sseSuperseded && isPaneLayoutVisible()) {
        connectEventSource();
      }
    }, delay);
  }

  function connectEventSource() {
    if (unloaded) return;
    if (!isPaneLayoutVisible()) {
      closeEventSource();
      return;
    }
    const ES = typeof EventSource === 'function' ? EventSource : window.EventSource;
    if (typeof ES !== 'function') return;
    state.sseSuperseded = false;
    closeEventSource();

    let source = null;
    try {
      source = new ES(buildEventsUrl());
    } catch {
      scheduleSseReconnect();
      return;
    }
    sseSource = source;

    const markConnected = () => {
      if (sseSource !== source || unloaded) return;
      state.sseSuperseded = false;
      state.sseConnected = true;
      state.sseBackoffMs = SSE_RECONNECT_BASE_MS;
      syncSseIndicator();
      scheduleStatePoll();
    };

    source.addEventListener?.('open', markConnected);
    source.addEventListener?.('connected', (ev) => {
      markConnected();
      const data = parseSseData(ev);
      if (data?.recording) handleSseRecording(data.recording, { silent: true });
      if (data?.pip) handleSsePip(data.pip);
      if (!IS_VIEWER && data?.coop && typeof data.coop === 'object') {
        applyCoopState(data.coop);
      }
    });
    source.addEventListener?.('coop', (ev) => {
      if (IS_VIEWER || sseSource !== source || unloaded) return;
      const payload = parseSseData(ev);
      if (payload) applyCoopState(payload, { notifyReasonToast: true });
    });
    source.addEventListener?.('guardrail', (ev) => {
      if (IS_VIEWER || sseSource !== source || unloaded) return;
      const payload = parseSseData(ev);
      if (payload) applyGuardrailEvent(payload);
    });
    source.addEventListener?.('annotations', (ev) => {
      if (IS_VIEWER || sseSource !== source || unloaded) return;
      const payload = parseSseData(ev);
      if (payload) applyAnnotationsState(payload);
    });
    source.addEventListener?.('activity', (ev) => {
      if (sseSource !== source || unloaded) return;
      handleSseActivity(parseSseData(ev));
    });
    source.addEventListener?.('pip', (ev) => {
      if (sseSource !== source || unloaded) return;
      handleSsePip(parseSseData(ev));
    });
    source.addEventListener?.('cursor', (ev) => {
      if (sseSource !== source || unloaded) return;
      handleSseCursor(parseSseData(ev));
    });
    source.addEventListener?.('recording', (ev) => {
      if (sseSource !== source || unloaded) return;
      handleSseRecording(parseSseData(ev));
    });
    source.addEventListener?.('state-hint', (ev) => {
      if (sseSource !== source || unloaded) return;
      handleSseStateHint(parseSseData(ev));
    });
    source.addEventListener?.('superseded', () => {
      if (sseSource !== source || unloaded) return;
      // Another newer plugin:// pane reclaimed the limited HTTP/1.1 SSE slot; gracefully fall back to polling
      // without tight reconnect loops until this pane becomes actively focused/visible again.
      state.sseSuperseded = true;
      closeEventSource();
      scheduleStatePoll();
    });
    source.addEventListener?.('error', () => {
      if (sseSource !== source || unloaded) return;
      closeEventSource();
      scheduleStatePoll();
      if (!state.sseSuperseded) {
        scheduleSseReconnect();
      }
    });
  }

  async function pollState({ force = false } = {}) {
    try {
      const qs = new URLSearchParams();
      if (force) qs.set('force', '1');
      if (activeConversationId) qs.set('conversationId', activeConversationId);
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      const res = await apiFetch(`/api/state${suffix}`);
      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      if (!res.ok || !data?.ok) {
        const errMsg = data?.error || `HTTP ${res.status}`;
        state.sessionsLoaded = true;
        state.sessionsError = errMsg;
        renderSessionsPanel();
        renderOnboardingPanel(data?.code === 'BINARY_MISSING' ? 'binary_missing' : 'error', errMsg);
        setPill('error', 'ERROR');
        return;
      }

      if (typeof data.hostLanguage === 'string') {
        I18N?.setHostLang(data.hostLanguage);
      }
      if (data.language && I18N && data.language !== I18N.pref) {
        I18N.setLang(data.language);
      }
      state.status = data.status;
      state.windows = data.windows || [];
      state.displays = data.displays || [];
      state.sessions = data.sessions || [];
      state.sessionsLoaded = true;
      state.sessionsError =
        data.status === 'binary_missing'
          ? t('aux.onboard.missing_title')
          : data.status === 'permissions_needed'
            ? t('aux.onboard.perm_title')
            : '';
      state.ownedDisplayIds = data.ownedDisplayIds || [];
      const incomingActivity = Array.isArray(data.recentActivity) ? data.recentActivity : [];
      if (incomingActivity.length === 0) {
        state.recentActivity = [];
        state.activityFullLoaded = false;
      } else if (
        state.activityOpen &&
        state.activityFullLoaded &&
        state.recentActivity.length > incomingActivity.length
      ) {
        const seen = new Set(incomingActivity.map((x) => String(x?.id || '')));
        const tail = state.recentActivity.filter((x) => {
          const id = String(x?.id || '');
          return !id || !seen.has(id);
        });
        state.recentActivity = [...incomingActivity, ...tail].slice(0, 40);
      } else {
        state.recentActivity = incomingActivity;
      }
      state.permissions = data.permissions;
      if (data.recording) {
        applyRecordingState(data.recording);
      }
      if (data.pip) {
        applyPipState(data.pip);
      }
      if (!IS_VIEWER && data.coop && typeof data.coop === 'object') {
        applyCoopState(data.coop);
      }

      if (data.status === 'binary_missing' || data.status === 'permissions_needed') {
        renderOnboardingPanel(data.status);
        setPill('error', data.status === 'binary_missing' ? 'NO DRIVER' : 'NO PERM');
      } else {
        hideOnboardingPanel();
      }

      let agentPreferred = null;
      if (state.agentActive && state.agentTarget?.pid) {
        const hit =
          (state.agentTarget.windowId &&
            state.windows.find(
              (w) => w.pid === state.agentTarget.pid && w.windowId === state.agentTarget.windowId,
            )) ||
          state.windows.find((w) => w.pid === state.agentTarget.pid);
        if (hit) {
          agentPreferred = { pid: hit.pid, windowId: hit.windowId };
        } else if (state.agentTarget.windowId) {
          agentPreferred = { pid: state.agentTarget.pid, windowId: state.agentTarget.windowId };
        }
      }
      const autoTarget = agentPreferred || data.recommendedTarget || null;

      const stillAlive =
        state.selected &&
        state.windows.some((w) => w.pid === state.selected.pid && w.windowId === state.selected.windowId);

      if (state.autoFollow && autoTarget) {
        const changed =
          !state.selected ||
          state.selected.pid !== autoTarget.pid ||
          state.selected.windowId !== autoTarget.windowId;
        if (changed) {
          state.selected = { ...autoTarget };
          state.lastEtag = '';
          state.frameSize = null;
          hideAllVirtualCursors({ resetSeq: true });
          setTakeoverMode(false, { silent: true, restoreXray: false });
          clearXrayOverlay({ disable: true });
          if (state.previewOpen) scheduleNextFrame(10);
        }
      } else if (!stillAlive) {
        state.selected = autoTarget ? { ...autoTarget } : null;
        state.lastEtag = '';
        state.frameSize = null;
        hideAllVirtualCursors({ resetSeq: true });
        setTakeoverMode(false, { silent: true, restoreXray: false });
        clearXrayOverlay({ disable: true });
      }

      renderWindowOptions();
      renderWindowList();
      renderActivityTimeline();
      renderSessionsPanel();
      syncControlsUI();
      if (!IS_VIEWER) {
        syncTakeoverUI();
        repositionAnnotationsOverlay();
      }

      if (!state.selected) {
        viewport.clearBitmap();
        state.frameSize = null;
        hideAllVirtualCursors({ resetSeq: true });
        if (el.stageEmpty) el.stageEmpty.classList.remove('hidden');
        if (el.stageEmptyText) el.stageEmptyText.textContent = t('aux.stage_empty_none');
        setPill('idle', 'IDLE');
      } else {
        syncVirtualCursors();
      }

      if (data.captureStats && el.telePerf) {
        state.lastSavedKb = Math.round((data.captureStats.bytesSaved || 0) / 1024);
        const lat =
          data.captureStats.totalCaptures > 0
            ? `${data.captureStats.lastLatencyMs}ms`
            : state.lastLatencyMs > 0
              ? `${state.lastLatencyMs}ms`
              : '--';
        el.telePerf.textContent = t('aux.tele_perf', { lat, kb: state.lastSavedKb });
      }
    } catch (err) {
      state.sessionsLoaded = true;
      state.sessionsError = err?.message || 'offline';
      renderSessionsPanel();
      renderOnboardingPanel('error', err.message);
      setPill('error', 'OFFLINE');
    }
  }

  function stopFrameLoop() {
    clearTimeout(frameTimer);
    frameTimer = null;
    frameAbort?.abort();
    frameAbort = null;
  }

  function scheduleNextFrame(delayOverride = null) {
    clearTimeout(frameTimer);
    frameTimer = null;
    // Zero timer churn while collapsed in standby mode or unloaded!
    if (unloaded || (!IS_VIEWER && !state.previewOpen)) return;
    const intervalMs =
      delayOverride !== null
        ? Math.max(0, Math.round(delayOverride))
        : Math.max(16, Math.round(1000 / state.effectiveFps));
    frameTimer = setTimeout(fetchFrameTick, intervalMs);
  }

  async function fetchFrameTick() {
    if (!IS_VIEWER && !state.previewOpen) return;
    if (state.paused || document.hidden) {
      setPill('paused', document.hidden ? 'HIDDEN' : 'PAUSED');
      if (!document.hidden) scheduleNextFrame(600);
      return;
    }
    if (!state.selected || state.status === 'binary_missing' || state.status === 'permissions_needed') {
      scheduleNextFrame(800);
      return;
    }

    if (frameAbort) frameAbort.abort();
    const controller = new AbortController();
    frameAbort = controller;
    const seq = ++captureSeq;

    const { pid, windowId } = state.selected;
    const dim = state.expanded ? state.expandedDim : state.compactDim;
    const headers = {};
    if (state.lastEtag) headers['If-None-Match'] = state.lastEtag;
    const startedAt = performance.now();

    try {
      const res = await apiFetch(
        `/api/frame?pid=${pid}&window_id=${windowId}&dim=${dim}&format=${state.streamFormat}&quality=${state.jpegQuality}`,
        { headers, signal: controller.signal },
      );

      if (seq !== captureSeq) return;

      if (res.status === 404) {
        state.lastEtag = '';
        await pollState({ force: true });
        if (seq === captureSeq) scheduleNextFrame(350);
        return;
      }

      const latencyMs = Number(res.headers.get('X-Frame-Latency-Ms') || 0);
      const frameW = Number(res.headers.get('X-Frame-Width') || 0);
      const frameH = Number(res.headers.get('X-Frame-Height') || 0);
      state.lastLatencyMs = latencyMs;

      const elapsed = performance.now() - startedAt;
      state.ewmaLatencyMs = state.ewmaLatencyMs ? state.ewmaLatencyMs * 0.78 + elapsed * 0.22 : elapsed;

      if (res.status === 304) {
        state.dedup304Count += 1;
        state.consecutive304 += 1;
        const nextDelay = SHARED.computeAdaptiveDelay(state, elapsed, true);
        updateFrameMeta(frameW, frameH, latencyMs, state.consecutive304 >= 3);
        scheduleNextFrame(nextDelay);
        return;
      }

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        const errText = errJson.error || t('aux.toast.frame_failed', { status: res.status });
        setPill('error', 'ERR');
        if (el.stageEmptyText) el.stageEmptyText.textContent = errText;
        if (!viewport.hasFrame && el.stageEmpty) el.stageEmpty.classList.remove('hidden');
        if ((res.status === 401 || res.status === 503) && Date.now() - state.lastErrorPollAt > 3000) {
          state.lastErrorPollAt = Date.now();
          pollState({ force: true });
        }
        scheduleNextFrame(1000);
        return;
      }

      state.consecutive304 = 0;
      const etag = res.headers.get('ETag') || '';
      const blob = await res.blob();
      const bitmap = await createImageBitmap(blob);

      if (seq !== captureSeq) {
        bitmap.close?.();
        return;
      }

      state.lastEtag = etag;
      state.frameSize =
        bitmap.width > 16 && bitmap.height > 16 ? { width: bitmap.width, height: bitmap.height } : null;
      viewport.setBitmap(bitmap);
      repositionActiveVirtualCursor();
      if (el.stageEmpty) el.stageEmpty.classList.add('hidden');
      hudMeter.recordFrame();
      const nextDelay = SHARED.computeAdaptiveDelay(state, performance.now() - startedAt, false);
      updateFrameMeta(bitmap.width, bitmap.height, latencyMs, false);
      scheduleNextFrame(nextDelay);
      return;
    } catch (err) {
      if (err.name === 'AbortError' || seq !== captureSeq) {
        return;
      }
      setPill('error', 'RETRY');
    }

    if (seq === captureSeq) {
      scheduleNextFrame();
    }
  }

  function updateFrameMeta(w, h, latencyMs, isIdle) {
    const sample = hudMeter.sample({
      key: `${isIdle ? 'idle' : 'live'}:${state.fpsMode}`,
      isIdle,
      effectiveFps: state.effectiveFps,
    });
    if (!sample) return;

    const smoothMs = Math.max(1, Math.round(state.ewmaLatencyMs || latencyMs || 0));
    setPill('live', `LIVE · ${smoothMs}ms`);
    const dims = w && h ? `${w}×${h}` : '';
    const fpsTag = state.fpsMode === 'auto' ? `Auto · ${sample.measuredFps} fps` : `${sample.measuredFps} fps`;
    if (el.captionMeta) {
      el.captionMeta.textContent = isIdle ? `${fpsTag} · idle` : `${fpsTag} · ${smoothMs}ms`;
    }
    if (el.lbDims) {
      el.lbDims.textContent = dims;
    }
    if (el.lbPerf) {
      el.lbPerf.textContent = t('aux.lb_perf', {
        fps: sample.measuredFps,
        ms: smoothMs,
        dedup: isIdle ? t('aux.lb_dedup') : '',
      });
    }
    if (el.telePerf) {
      el.telePerf.textContent = t('aux.tele_perf', { lat: `${smoothMs}ms`, kb: state.lastSavedKb });
    }
  }

  async function openWindowInPip(win) {
    try {
      const res = await apiFetch('/api/pip/show', {
        method: 'POST',
        body: JSON.stringify({
          pid: win.pid,
          windowId: win.windowId,
          appName: win.appName,
          manual: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        showToast(data?.error || 'PiP error', { isError: true });
        return;
      }
      state.pipVisible = Boolean(data.pip?.visible ?? data.shown);
      syncControlsUI();
      showToast(t('aux.toast.pip_on'));
    } catch (err) {
      showToast(err?.message || 'PiP error', { isError: true });
    }
  }

  async function toggleFloatingPip() {
    if (!state.pipSupported) {
      await triggerPopout();
      return;
    }
    try {
      const payload = state.previewOpen && state.selected
        ? { pid: state.selected.pid, windowId: state.selected.windowId }
        : {};
      const res = await apiFetch('/api/pip/toggle', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        showToast(data?.error || 'PiP error', { isError: true });
        return;
      }
      state.pipVisible = Boolean(data.pip?.visible ?? data.visible);
      syncControlsUI();
      showToast(state.pipVisible ? t('aux.toast.pip_on') : t('aux.toast.pip_off'));
    } catch (err) {
      showToast(err?.message || 'PiP error', { isError: true });
    }
  }

  async function triggerPopout(overrideTarget = null) {
    try {
      const target = overrideTarget || state.selected;
      const payload = target ? { pid: target.pid, windowId: target.windowId } : {};
      const res = await apiFetch('/api/popout', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        showToast(data?.error || 'Popout error', { isError: true });
        return;
      }
      showToast(t('aux.toast.popout_ok'));
    } catch (err) {
      showToast(err?.message || 'Popout error', { isError: true });
    }
  }

  async function copySnapshotToClipboard() {
    if (state.snapshotBusy) return;
    if (!state.selected && !viewport.hasFrame) {
      showToast(t('aux.toast.snap_none'));
      return;
    }
    state.snapshotBusy = true;
    try {
      const outcome = await SHARED.copyWindowSnapshot({
        apiFetch,
        platform: BOOT.platform,
        isViewer: IS_VIEWER,
        paused: state.paused,
        selected: state.selected,
        dim: state.expandedDim,
        hasFrame: viewport.hasFrame,
        exportFallbackPngBlob: () => viewport.exportPngBlob(),
      });
      const ok = outcome === 'ok';
      showToast(ok ? t('aux.toast.copy_snap_ok') : t('aux.toast.copy_snap_fail'), { isError: !ok });
    } catch {
      showToast(t('aux.toast.copy_snap_fail'), { isError: true });
    } finally {
      state.snapshotBusy = false;
    }
  }

  async function downloadSnapshot() {
    if (state.snapshotBusy) return;
    if (!state.selected && !viewport.hasFrame) {
      showToast(t('aux.toast.snap_none'));
      return;
    }
    state.snapshotBusy = true;
    if (el.btnSnapshot) el.btnSnapshot.disabled = true;
    try {
      const win = getSelectedWindow();
      const safeName = (win?.appName || 'agy-computer-use').replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]+/g, '-');
      const filename = `${safeName}-${Date.now()}.png`;

      if (state.paused && viewport.hasFrame) {
        const frozenBlob = await viewport.exportPngBlob();
        if (frozenBlob) {
          SHARED.triggerBlobDownload(frozenBlob, filename);
          showToast(t('aux.toast.snap_paused'));
          return;
        }
      }

      if (state.selected) {
        try {
          const { pid, windowId } = state.selected;
          const res = await apiFetch(
            `/api/frame?pid=${pid}&window_id=${windowId}&dim=${state.expandedDim}&format=png&nocache=1`,
          );
          if (res.ok) {
            const blob = await res.blob();
            SHARED.triggerBlobDownload(blob, filename);
            showToast(t('aux.toast.snap_hd'));
            return;
          }
        } catch {
          // Fall back to local canvas PNG below.
        }
      }

      const fallbackBlob = await viewport.exportPngBlob();
      if (!fallbackBlob) {
        showToast(t('aux.toast.snap_none'));
        return;
      }
      SHARED.triggerBlobDownload(fallbackBlob, filename);
      showToast(t('aux.toast.snap_ok'));
    } finally {
      state.snapshotBusy = false;
      if (el.btnSnapshot) el.btnSnapshot.disabled = false;
    }
  }

  function requestHostContext() {
    if (IS_VIEWER || !window.parent || window.parent === window) return;
    try {
      window.parent.postMessage({ type: 'agy-cu-request-host-context' }, '*');
    } catch {
      // Ignore cross-frame messaging errors.
    }
  }

  function requestHostTheme() {
    if (IS_VIEWER || !window.parent || window.parent === window) return;
    try {
      window.parent.postMessage({ type: 'agy-cu-request-theme' }, '*');
    } catch {
      // Ignore cross-frame messaging errors.
    }
  }

  function wireEvents() {
    if (el.stageWrap) {
      el.stageWrap.addEventListener('click', (ev) => {
        if (ev.target.closest('button')) return;
        openLightbox();
      });
      el.stageWrap.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          openLightbox();
        }
      });
    }

    el.btnOpenSettings?.addEventListener('click', async () => {
      try {
        const res = await apiFetch('/api/host/open-settings', { method: 'POST', body: '{}' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        if (!data.openedInHost) showToast(t('aux.toast.settings_popout'));
      } catch (err) {
        showToast(err?.message || 'failed', { isError: true });
      }
    });

    el.btnPipToggle?.addEventListener('click', toggleFloatingPip);
    el.btnStandbyPip?.addEventListener('click', toggleFloatingPip);
    el.btnPipStage?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      toggleFloatingPip();
    });

    if (!IS_VIEWER) {
      el.btnRecord?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void toggleRecording();
      });

      // v0.4.0 & v0.5.0 Admin-only Guardrail, Guided Step, Watchdog, Agent Pause/Resume, Hand-Back & Direct Takeover
      el.btnGrOnce?.addEventListener('click', () => void resolveGuardrailDecision('allow_once'));
      el.btnGrSession?.addEventListener('click', () => void resolveGuardrailDecision('allow_session'));
      el.btnGrDeny?.addEventListener('click', () => void resolveGuardrailDecision('deny'));

      el.btnGsNext?.addEventListener('click', () => void resolveGuidedStep('next'));
      el.btnGsSkip?.addEventListener('click', () => void resolveGuidedStep('skip'));
      el.btnGsCancel?.addEventListener('click', () => void resolveGuidedStep('cancel'));

      el.btnWdTakeover?.addEventListener('click', () => void triggerWatchdogTakeover());
      el.btnWdPause?.addEventListener('click', () => void pauseAgentExecution('manual'));
      el.btnWdDismiss?.addEventListener('click', () => void dismissWatchdogAlert());

      el.btnHandback?.addEventListener('click', () => void handBackToAgent(el.handbackNote));
      el.btnLbHandback?.addEventListener('click', () => void handBackToAgent(el.lbHandbackNote));
      el.handbackNote?.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          void handBackToAgent(el.handbackNote);
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          el.handbackNote?.blur?.();
        }
      });
      el.lbHandbackNote?.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          void handBackToAgent(el.lbHandbackNote);
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          el.lbHandbackNote?.blur?.();
        }
      });

      const onToggleAgentPause = () => {
        if (state.coop.paused) {
          void resumeAgentExecution({ note: el.agentPausedNote?.value || '' });
        } else {
          void pauseAgentExecution('manual');
        }
      };
      el.btnAgentPauseStandby?.addEventListener('click', onToggleAgentPause);
      el.btnAgentPauseInline?.addEventListener('click', onToggleAgentPause);
      el.btnAgentResume?.addEventListener('click', () => {
        void resumeAgentExecution({ note: el.agentPausedNote?.value || '' });
      });
      el.btnAgentAbort?.addEventListener('click', () => {
        void resumeAgentExecution({ abort: true });
      });
      el.agentPausedNote?.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          void resumeAgentExecution({ note: el.agentPausedNote?.value || '' });
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          el.agentPausedNote?.blur?.();
        }
      });

      el.lbTakeoverToggle?.addEventListener('click', () => {
        setTakeoverMode(!state.takeover);
      });

      if (el.lbTakeoverLayer) {
        if (typeof SHARED?.createTakeoverDragTracker === 'function') {
          lbTakeoverDragTracker = SHARED.createTakeoverDragTracker({
            layerEl: el.lbTakeoverLayer,
            mapPoint: mapLightboxClientPoint,
            isEnabled: () => Boolean(!IS_VIEWER && state.takeover && state.expanded),
            stopPropagation: true,
            onClick(pt) {
              clearTimeout(takeoverClickTimer);
              takeoverClickTimer = setTimeout(() => {
                takeoverClickTimer = null;
                void sendTakeoverInput({ action: 'click', nx: pt.nx, ny: pt.ny }, pt);
              }, 180);
            },
            onDrag(drag) {
              clearTimeout(takeoverClickTimer);
              takeoverClickTimer = null;
              const payload = {
                action: 'drag',
                fromNx: drag.fromNx,
                fromNy: drag.fromNy,
                toNx: drag.toNx,
                toNy: drag.toNy,
                durationMs: drag.durationMs,
              };
              if (Array.isArray(drag.modifiers) && drag.modifiers.length > 0) {
                payload.modifiers = drag.modifiers;
              }
              void sendTakeoverInput(payload, drag.toPt);
            },
          });
        } else {
          el.lbTakeoverLayer.addEventListener('pointerdown', (ev) => {
            if (!state.takeover || !state.expanded) return;
            ev.stopPropagation();
          });
        }
        el.lbTakeoverLayer.addEventListener('click', (ev) => {
          if (!state.takeover || !state.expanded) return;
          ev.stopPropagation();
          if (lbTakeoverDragTracker?.wasRecentlyHandled?.()) return;
          if (ev.button !== undefined && ev.button !== 0) return;
          const pt = mapLightboxClientPoint(ev.clientX, ev.clientY);
          if (!pt) return;
          if (Number(ev.detail || 1) >= 2) {
            clearTimeout(takeoverClickTimer);
            takeoverClickTimer = null;
            return;
          }
          clearTimeout(takeoverClickTimer);
          takeoverClickTimer = setTimeout(() => {
            takeoverClickTimer = null;
            void sendTakeoverInput({ action: 'click', nx: pt.nx, ny: pt.ny }, pt);
          }, 180);
        });
        el.lbTakeoverLayer.addEventListener('dblclick', (ev) => {
          if (!state.takeover || !state.expanded) return;
          ev.preventDefault();
          ev.stopPropagation();
          lbTakeoverDragTracker?.cancel?.();
          clearTimeout(takeoverClickTimer);
          takeoverClickTimer = null;
          const pt = mapLightboxClientPoint(ev.clientX, ev.clientY);
          if (pt) {
            void sendTakeoverInput({ action: 'double_click', nx: pt.nx, ny: pt.ny }, pt);
          }
        });
        el.lbTakeoverLayer.addEventListener('contextmenu', (ev) => {
          if (!state.takeover || !state.expanded) return;
          ev.preventDefault();
          ev.stopPropagation();
          const pt = mapLightboxClientPoint(ev.clientX, ev.clientY);
          if (pt) {
            void sendTakeoverInput({ action: 'right_click', nx: pt.nx, ny: pt.ny }, pt);
          }
        });
        el.lbTakeoverLayer.addEventListener(
          'wheel',
          (ev) => {
            if (!state.takeover || !state.expanded) return;
            ev.preventDefault();
            ev.stopPropagation();
            const pt = mapLightboxClientPoint(ev.clientX, ev.clientY);
            if (!pt) return;
            const dx = Math.round(Number(ev.deltaX || 0));
            const dy = Math.round(Number(ev.deltaY || 0));
            if (!pendingTakeoverWheel) {
              pendingTakeoverWheel = { nx: pt.nx, ny: pt.ny, dx, dy };
            } else {
              pendingTakeoverWheel.nx = pt.nx;
              pendingTakeoverWheel.ny = pt.ny;
              pendingTakeoverWheel.dx += dx;
              pendingTakeoverWheel.dy += dy;
            }
            if (!takeoverWheelTimer) {
              takeoverWheelTimer = setTimeout(() => {
                takeoverWheelTimer = null;
                const batch = pendingTakeoverWheel;
                pendingTakeoverWheel = null;
                if (batch && (batch.dx !== 0 || batch.dy !== 0)) {
                  void sendTakeoverInput({
                    action: 'scroll',
                    nx: batch.nx,
                    ny: batch.ny,
                    dx: batch.dx,
                    dy: batch.dy,
                  });
                }
              }, 70);
            }
          },
          { passive: false },
        );
      }
    }

    el.btnCollapsePreview?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      state.previewOpen = false;
      state.userCollapsedPreview = true;
      stopFrameLoop();
      hideAllVirtualCursors();
      renderWindowList();
      syncControlsUI();
    });

    xrayCtrl.wireEvents();
    annotationsCtrl.wireEvents();
    activityCtrl.wireEvents();
    macrosCtrl.wireEvents();
    recordingsCtrl.wireEvents();

    el.btnAutoFollow?.addEventListener('click', () => {
      state.autoFollow = !state.autoFollow;
      state.lastEtag = '';
      syncControlsUI();
      if (state.autoFollow) {
        pollState({ force: true });
        showToast(t('aux.toast.autofollow_on'));
      }
    });

    el.livePill?.addEventListener('click', () => {
      if (IS_VIEWER) return;
      void loadUserSettings();
      pollState({ force: true });
      showToast(t('aux.toast.refreshed'));
    });

    el.btnRefresh?.addEventListener('click', () => {
      void loadUserSettings();
      pollState({ force: true });
      showToast(t('aux.toast.refreshed'));
    });

    el.windowSelect?.addEventListener('change', (ev) => {
      const val = ev.target.value;
      if (!val) return;
      if (val === '__auto__') {
        state.autoFollow = true;
        state.lastEtag = '';
        syncControlsUI();
        pollState({ force: true });
        showToast(t('aux.toast.autofollow_on'));
        el.windowSelect.blur();
        return;
      }
      const [pid, wid] = val.split(':').map(Number);
      state.selected = { pid, windowId: wid };
      state.autoFollow = false;
      state.lastEtag = '';
      state.frameSize = null;
      hideAllVirtualCursors({ resetSeq: true });
      clearXrayOverlay({ disable: true });
      syncControlsUI();
      syncVirtualCursors();
      scheduleNextFrame(10);
      el.windowSelect.blur();
    });

    el.windowSelect?.addEventListener('blur', () => {
      if (state.pendingOptionsRefresh) {
        renderWindowOptions();
      }
    });

    el.fpsSelect?.addEventListener('change', (ev) => {
      const raw = ev.target.value;
      if (raw === 'auto') {
        state.fpsMode = 'auto';
        state.fps = 30;
        showToast(t('aux.toast.fps_auto'));
      } else {
        state.fpsMode = 'manual';
        state.fps = Math.max(1, Math.min(60, Number(raw) || 30));
        state.effectiveFps = state.fps;
        showToast(t('aux.toast.fps_changed', { fps: state.fps }));
      }
      scheduleNextFrame(10);
    });

    el.btnPause?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      state.paused = !state.paused;
      syncControlsUI();
      if (!state.paused) {
        syncVirtualCursors();
        scheduleNextFrame(10);
      } else {
        hideAllVirtualCursors();
        setPill('paused', 'PAUSED');
      }
    });

    el.btnCopySnap?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void copySnapshotToClipboard();
    });
    el.lbCopySnap?.addEventListener('click', () => void copySnapshotToClipboard());
    el.btnSnapshot?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void downloadSnapshot();
    });
    el.btnPopout?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void triggerPopout();
    });
    el.lbPopout?.addEventListener('click', () => void triggerPopout());

    const onToggleVdisp = async () => {
      const owned = state.displays.find((d) => state.ownedDisplayIds.includes(d.displayId));
      if (el.btnVdisp) el.btnVdisp.disabled = true;
      if (el.btnVdispInline) el.btnVdispInline.disabled = true;
      try {
        if (owned) {
          const res = await apiFetch('/api/display/remove', {
            method: 'POST',
            body: JSON.stringify({ displayId: owned.displayId }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
          showToast(t('aux.toast.vdisp_removed', { id: owned.displayId }));
        } else {
          const res = await apiFetch('/api/display/create', {
            method: 'POST',
            body: JSON.stringify({
              width: state.vdispWidth,
              height: state.vdispHeight,
              name: state.vdispName,
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
          showToast(
            t('aux.toast.vdisp_created', {
              id: data.display.displayId,
              w: data.display.width,
              h: data.display.height,
            }),
          );
        }
        await pollState({ force: true });
      } catch (err) {
        showToast(err?.message || 'failed', { isError: true });
      } finally {
        syncControlsUI();
      }
    };
    el.btnVdisp?.addEventListener('click', onToggleVdisp);
    el.btnVdispInline?.addEventListener('click', onToggleVdisp);

    el.btnMoveVdisp?.addEventListener('click', async () => {
      const win = getSelectedWindow();
      if (!win) return;
      el.btnMoveVdisp.disabled = true;
      try {
        if (win.inVirtualDisplay) {
          await moveWindowToMainDisplay(win);
        } else {
          await moveWindowToVirtualDisplay(win);
        }
      } finally {
        el.btnMoveVdisp.disabled = false;
      }
    });

    const setRevokeVisual = (armed) => {
      for (const rBtn of [el.btnRevoke, el.btnRevokeInline]) {
        if (!rBtn) continue;
        rBtn.classList.toggle('armed', armed);
        rBtn.textContent = armed ? t('aux.stop_confirm') : t('aux.stop');
      }
    };

    const onRevokeClick = async () => {
      if (!state.revokeArmed) {
        state.revokeArmed = true;
        setRevokeVisual(true);
        clearTimeout(state.revokeTimer);
        state.revokeTimer = setTimeout(() => {
          state.revokeArmed = false;
          setRevokeVisual(false);
        }, 4000);
        return;
      }

      clearTimeout(state.revokeTimer);
      state.revokeArmed = false;
      setRevokeVisual(false);
      try {
        const res = await apiFetch('/api/revoke', { method: 'POST', body: '{}' });
        let data = null;
        try {
          data = await res.json();
        } catch {
          data = null;
        }
        if (!res.ok || !data || data.ok === false) throw new Error(data?.error || `HTTP ${res.status}`);
        showToast(t('aux.toast.revoked'));
        await pollState({ force: true });
      } catch (err) {
        showToast(err.message || 'failed', { isError: true });
      }
    };
    el.btnRevoke?.addEventListener('click', onRevokeClick);
    el.btnRevokeInline?.addEventListener('click', onRevokeClick);

    el.lbClose?.addEventListener('click', closeLightbox);
    viewport.wireInteractions({
      lbZoomIn: el.lbZoomIn,
      lbZoomOut: el.lbZoomOut,
      lbZoomReset: el.lbZoomReset,
    });

    window.addEventListener('message', (ev) => {
      if (!ev.data || typeof ev.data !== 'object') return;
      if (ev.data.type === 'agy-cu-host-double-esc' && !IS_VIEWER) {
        if (ev.source && ev.source !== window.parent && ev.source !== window) return;
        void apiFetch('/api/coop/double-esc', { method: 'POST', body: JSON.stringify({}) }).catch(() => {});
        return;
      }
      if (ev.data.type === 'agy-cu-host-context' && typeof ev.data.conversationId === 'string') {
        if (ev.source && ev.source !== window.parent && ev.source !== window) return;
        const nextConvId = ev.data.conversationId.trim();
        const convChanged = nextConvId !== activeConversationId;
        activeConversationId = nextConvId;
        if (convChanged) {
          state.activityFullLoaded = false;
        }
        if (convChanged && !unloaded && (sseSource || sseReconnectTimer)) {
          connectEventSource();
        }
        void apiFetch('/api/host/context', {
          method: 'POST',
          body: JSON.stringify({ conversationId: nextConvId }),
        })
          .then((res) => {
            if (!convChanged && state.sseConnected && res?.ok) return;
            if (!unloaded && !document.hidden) {
              clearTimeout(stateHintTimer);
              stateHintTimer = null;
              void pollState({ force: true });
              if (convChanged && state.activityOpen && !IS_VIEWER) {
                void loadFullActivityTimeline();
              }
            }
          })
          .catch(() => {
            if (!unloaded && !document.hidden) {
              void pollState({ force: true });
            }
          });
      }
    });

    window.addEventListener('keydown', (ev) => {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (ev.key === 'Escape' && state.galleryOpen && !IS_VIEWER) {
        ev.preventDefault?.();
        closeRecordingGallery();
        return;
      }
      if (ev.key === 'Escape' && state.expanded && !IS_VIEWER) {
        if (state.takeover) {
          ev.preventDefault?.();
          setTakeoverMode(false);
          return;
        }
        closeLightbox();
        return;
      }
      if (!IS_VIEWER && state.expanded && state.takeover && typeof SHARED?.mapKeyboardEventToTakeover === 'function') {
        const mapped = SHARED.mapKeyboardEventToTakeover(ev);
        if (mapped) {
          ev.preventDefault?.();
          void sendTakeoverInput(mapped);
          return;
        }
      }
      if (!state.expanded && !IS_VIEWER) return;
      if (ev.key === ' ') {
        ev.preventDefault();
        state.paused = !state.paused;
        syncControlsUI();
        if (!state.paused) {
          syncVirtualCursors();
          scheduleNextFrame(10);
        } else {
          hideAllVirtualCursors();
          setPill('paused', 'PAUSED');
        }
      } else if (ev.key === '+' || ev.key === '=') {
        el.lbZoomIn?.click();
      } else if (ev.key === '-') {
        el.lbZoomOut?.click();
      } else if (ev.key === '0') {
        viewport.resetZoom();
      } else if ((ev.key === 'c' || ev.key === 'C') && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
        ev.preventDefault();
        void copySnapshotToClipboard();
      } else if ((ev.key === 's' || ev.key === 'S') && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
        ev.preventDefault();
        void downloadSnapshot();
      }
    });

    lastPaneVisible = isPaneLayoutVisible();
    const syncPaneVisibility = ({ forceReconnect = false } = {}) => {
      if (unloaded) return;
      const visible = isPaneLayoutVisible();
      const becameVisible = visible && !lastPaneVisible;
      lastPaneVisible = visible;
      if (visible) {
        if (becameVisible || forceReconnect) {
          state.sseSuperseded = false;
          void pollState();
          scheduleStatePoll();
          if (!state.sseConnected && !sseSource) {
            state.sseBackoffMs = SSE_RECONNECT_BASE_MS;
            connectEventSource();
          }
          requestHostContext();
          requestHostTheme();
          if (!state.paused && (IS_VIEWER || state.previewOpen)) {
            scheduleNextFrame(20);
          }
        }
      } else {
        closeEventSource();
        stopFrameLoop();
        hideAllVirtualCursors();
      }
    };

    document.addEventListener('visibilitychange', () => {
      syncPaneVisibility({ forceReconnect: !document.hidden });
    });

    window.addEventListener('resize', () => {
      syncPaneVisibility();
      syncOverLightboxLayout();
    });

    window.addEventListener('focus', () => {
      if (state.sseSuperseded && isPaneLayoutVisible() && !sseSource) {
        syncPaneVisibility({ forceReconnect: true });
      }
    });

    if (!IS_VIEWER && typeof ResizeObserver === 'function' && document.documentElement) {
      try {
        paneResizeObserver = new ResizeObserver(() => {
          syncPaneVisibility();
        });
        paneResizeObserver.observe(document.documentElement);
      } catch {
        paneResizeObserver = null;
      }
    }

    const lbBarForObs =
      el.lightboxBar || el.lightbox?.querySelector?.('.lightbox-bar') || document.querySelector?.('.lightbox-bar') || null;
    if (!IS_VIEWER && typeof ResizeObserver === 'function' && lbBarForObs) {
      try {
        lbBarResizeObserver = new ResizeObserver(() => {
          syncOverLightboxLayout();
        });
        lbBarResizeObserver.observe(lbBarForObs);
        for (const cap of [el.agentPausedBar, el.guardrailCapsule, el.guidedStepCapsule, el.watchdogCapsule]) {
          if (cap) lbBarResizeObserver.observe(cap);
        }
      } catch {
        lbBarResizeObserver = null;
      }
    }

    window.addEventListener('beforeunload', () => {
      unloaded = true;
      if (paneResizeObserver) {
        try {
          paneResizeObserver.disconnect();
        } catch {
          // Ignore teardown errors.
        }
        paneResizeObserver = null;
      }
      if (lbBarResizeObserver) {
        try {
          lbBarResizeObserver.disconnect();
        } catch {
          // Ignore teardown errors.
        }
        lbBarResizeObserver = null;
      }
      stopFrameLoop();
      closeEventSource();
      stopRecDurationTimer();
      clearInterval(guardrailTickTimer);
      guardrailTickTimer = null;
      clearTimeout(takeoverClickTimer);
      takeoverClickTimer = null;
      clearTimeout(takeoverWheelTimer);
      takeoverWheelTimer = null;
      pendingTakeoverWheel = null;
      lbTakeoverDragTracker?.destroy?.();
      lbTakeoverDragTracker = null;
      xrayCtrl.destroy();
      annotationsCtrl.destroy();
      activityCtrl.destroy();
      macrosCtrl.destroy();
      recordingsCtrl.destroy();
      clearTimeout(pollTimer);
      pollTimer = null;
      clearTimeout(stateHintTimer);
      stateHintTimer = null;
      toastCtrl.hide();
      clearTimeout(state.revokeTimer);
      stageCursorOverlay?.destroy();
      lbCursorOverlay?.destroy();
      viewport.destroy();
    });
  }

  function scheduleStatePoll() {
    clearTimeout(pollTimer);
    pollTimer = null;
    if (unloaded) return;
    let delayMs;
    if (state.sseConnected) {
      delayMs = STATE_POLL_SSE_MS;
    } else {
      const fastCursorPoll =
        state.agentActive && (IS_VIEWER || state.previewOpen) && state.virtualCursorEnabled && !state.paused;
      delayMs = fastCursorPoll ? STATE_POLL_ACTIVE_MS : STATE_POLL_MS;
    }
    pollTimer = setTimeout(async () => {
      pollTimer = null;
      if (unloaded) return;
      if (isPaneLayoutVisible()) {
        await pollState();
      }
      if (!unloaded) scheduleStatePoll();
    }, delayMs);
  }

  async function loadUserSettings({ initial = false } = {}) {
    try {
      const res = await apiFetch('/api/settings?compact=1');
      if (!res.ok) return;
      const data = await res.json().catch(() => ({}));
      const s = data?.settings;
      if (!s) return;
      if (typeof data.hostLanguage === 'string') {
        I18N?.setHostLang(data.hostLanguage);
      }
      if (s.language && I18N) {
        I18N.setLang(s.language);
      }
      if (typeof s.pipVirtualCursor === 'boolean') {
        state.virtualCursorEnabled = s.pipVirtualCursor;
        syncVirtualCursors();
      }
      state.streamFormat = s.streamFormat || 'jpeg';
      state.jpegQuality = Number(s.jpegQuality) || DEFAULT_STREAM_QUALITY;
      state.compactDim = Number(s.compactDimension) || DEFAULT_COMPACT_DIM;
      state.expandedDim = Number(s.expandedDimension) || DEFAULT_EXPANDED_DIM;
      state.vdispWidth = Number(s.virtualDisplayWidth) || 1280;
      state.vdispHeight = Number(s.virtualDisplayHeight) || 800;
      state.vdispName = s.virtualDisplayName || 'Agent Desktop';
      if (s.defaultFps !== undefined && s.defaultFps !== null && s.defaultFps !== '') {
        if (s.defaultFps === 'auto' || Number(s.defaultFps) === 0) {
          state.fpsMode = 'auto';
          state.fps = 30;
          state.effectiveFps = 30;
          if (el.fpsSelect && [...el.fpsSelect.options].some((o) => o.value === 'auto')) {
            el.fpsSelect.value = 'auto';
          }
        } else if (Number.isFinite(Number(s.defaultFps))) {
          state.fpsMode = 'manual';
          state.fps = Math.max(1, Math.min(IS_VIEWER ? 30 : 60, Number(s.defaultFps)));
          state.effectiveFps = state.fps;
          if (el.fpsSelect && [...el.fpsSelect.options].some((o) => o.value === String(state.fps))) {
            el.fpsSelect.value = String(state.fps);
          }
        }
      }
      if (initial && !(BOOT.initialPid && BOOT.initialWindowId)) {
        state.autoFollow = Boolean(s.autoFollow);
      }
      syncControlsUI();
      if (!initial) {
        state.lastEtag = '';
        if (!unloaded && !document.hidden && !state.paused && (IS_VIEWER || state.previewOpen)) {
          scheduleNextFrame(10);
        }
      }
    } catch {
      // Non-fatal: keep defaults.
    }
  }

  // Boot
  I18N?.applyDom();
  if (!IS_VIEWER) {
    syncAgentPauseUI();
    syncGuardrailUI();
    syncGuidedStepUI();
    syncWatchdogUI();
    syncHandbackUI();
    renderMissionControl();
    syncTakeoverUI();
    syncAnnotationsButtons();
  }
  I18N?.onChange(() => {
    renderWindowOptions();
    renderWindowList();
    renderActivityTimeline();
    renderSessionsPanel();
    syncControlsUI();
    if (!IS_VIEWER) {
      syncAgentPauseUI();
      syncGuardrailUI();
      syncGuidedStepUI();
      syncWatchdogUI();
      syncHandbackUI();
      syncTakeoverUI();
      syncAnnotationsButtons();
      state.lastMacrosSignature = '';
      renderMacrosPanel();
      state.lastMissionSignature = '';
      renderMissionControl();
      if (state.galleryOpen) renderRecordingGalleryList();
    }
    if (state.xray.enabled && state.expanded) renderXrayBoxes();
  });
  wireEvents();
  requestHostContext();
  requestHostTheme();
  if (!IS_VIEWER) {
    void loadMacros();
  }
  loadUserSettings({ initial: true })
    .then(() => (unloaded ? null : pollState({ force: true })))
    .then(() => {
      if (unloaded) return;
      if (!sseSource && !state.sseSuperseded) {
        connectEventSource();
      }
      if (IS_VIEWER || state.previewOpen) scheduleNextFrame(30);
      scheduleStatePoll();
    });
})();

// Frontend controller for AGY Computer Use Aux Pane & Standalone HD Viewer (`src/sidecar/ui/app.js`).
(function () {
  const { createViewportController } = window.AgyCuViewport || {};
  const SHARED = window.AgyCuShared;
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

  function computeContainRect(viewportW, viewportH, sourceW, sourceH) {
    if (typeof SHARED?.computeContainRect === 'function') {
      return SHARED.computeContainRect(viewportW, viewportH, sourceW, sourceH);
    }
    const vw = Number(viewportW) || 0;
    const vh = Number(viewportH) || 0;
    const sw = Number(sourceW) || 0;
    const sh = Number(sourceH) || 0;
    if (vw <= 0 || vh <= 0) return { left: 0, top: 0, width: 0, height: 0, scale: 1 };
    if (sw <= 0 || sh <= 0) return { left: 0, top: 0, width: vw, height: vh, scale: 1 };
    const scale = Math.min(vw / sw, vh / sh);
    const width = sw * scale;
    const height = sh * scale;
    return {
      left: (vw - width) / 2,
      top: (vh - height) / 2,
      width,
      height,
      scale,
    };
  }

  const DEFAULT_COMPACT_DIM = 680;
  const DEFAULT_EXPANDED_DIM = 1600;
  const DEFAULT_STREAM_QUALITY = 82;
  const STATE_POLL_MS = 2200;
  const STATE_POLL_ACTIVE_MS = 900;
  const STATE_POLL_SSE_MS = 6500;
  const SSE_RECONNECT_BASE_MS = 1000;
  const SSE_RECONNECT_MAX_MS = 15000;
  const SESSION_REVOKE_ARM_MS = 3500;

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
  let toastTimer = null;
  let sseSource = null;
  let sseReconnectTimer = null;
  let paneResizeObserver = null;
  let lbBarResizeObserver = null;
  let lastPaneVisible = true;
  let stateHintTimer = null;
  let recDurationTimer = null;
  let guardrailTickTimer = null;
  let annotationsExpiryTimer = null;
  let takeoverClickTimer = null;
  let takeoverWheelTimer = null;
  let pendingTakeoverWheel = null;
  let lbTakeoverDragTracker = null;
  let activityFocusTimer = null;
  let lastSurfacedRecError = '';
  let xrayPointerDown = null;
  let lastXrayPointerOutcome = null;
  const xrayFlashTimers = new Set();
  const blobRevokeTimers = new Map();
  let captureSeq = 0;
  let unloaded = false;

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

  function showToast(msg, { isError = false, actionLabel = '', onAction = null, durationMs = null } = {}) {
    if (!el.toast) return;
    el.toast.classList.toggle('error', Boolean(isError));
    if (actionLabel && typeof onAction === 'function') {
      el.toast.classList.add('has-action');
      el.toast.innerHTML = '';
      const span = document.createElement('span');
      span.className = 'toast-msg';
      span.textContent = msg;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toast-action-btn';
      btn.textContent = actionLabel;
      btn.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        if (btn.disabled) return;
        btn.disabled = true;
        try {
          await onAction(btn);
        } finally {
          btn.disabled = false;
        }
      });
      el.toast.append(span, btn);
    } else {
      el.toast.classList.remove('has-action');
      el.toast.textContent = msg;
    }
    el.toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    const timeoutMs =
      Number.isFinite(Number(durationMs)) && Number(durationMs) > 0
        ? Number(durationMs)
        : actionLabel && typeof onAction === 'function'
          ? 6500
          : isError
            ? 3200
            : 2400;
    toastTimer = setTimeout(() => {
      toastTimer = null;
      el.toast.classList.add('hidden');
      el.toast.classList.remove('error', 'has-action');
    }, timeoutMs);
  }

  async function copyTextToClipboard(text) {
    if (!text || typeof navigator?.clipboard?.writeText !== 'function') return false;
    try {
      await navigator.clipboard.writeText(String(text));
      return true;
    } catch {
      return false;
    }
  }

  function formatDurationMMSS(ms) {
    const totalSec = Math.max(0, Math.floor(Number(ms || 0) / 1000));
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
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
    el.recDurationBadge.textContent = formatDurationMMSS(elapsedMs);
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
      const res = await apiFetch('/api/recording/reveal', {
        method: 'POST',
        body: JSON.stringify({ path: outputPath }),
      });
      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      if (!res.ok || !data || data.ok === false) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      clearTimeout(toastTimer);
      toastTimer = null;
      el.toast?.classList.add('hidden');
      el.toast?.classList.remove('error', 'has-action');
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
    let startWin = null;
    if (starting) {
      startWin = getSelectedWindow() || (state.agentTarget?.pid ? state.agentTarget : null);
      if (!startWin?.pid) {
        showToast(t('aux.stage_no_window'), { isError: true });
        return;
      }
    }
    state.recordingBusy = true;
    syncRecordingUI();
    try {
      if (starting) {
        const payload = { pid: startWin.pid };
        if (startWin.windowId) payload.windowId = startWin.windowId;
        if (startWin.appName) payload.appName = startWin.appName;
        const res = await apiFetch('/api/recording/start', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        let data = null;
        try {
          data = await res.json();
        } catch {
          data = null;
        }
        if (!res.ok || !data || data.ok === false) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        applyRecordingState(data.recording || { active: true, startedAt: Date.now() });
        lastSurfacedRecError = '';
      } else {
        const res = await apiFetch('/api/recording/stop', {
          method: 'POST',
          body: '{}',
        });
        let data = null;
        try {
          data = await res.json();
        } catch {
          data = null;
        }
        if (!res.ok || !data || data.ok === false) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        const rec = data.recording || { active: false };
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
        try {
          await navigator.clipboard.writeText(cmd);
          showToast(t('aux.toast.cmd_copied'));
        } catch {
          showToast(t('aux.toast.cmd_manual'));
        }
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

  function buildThumbnailUrl(thumbnailId) {
    const qs = new URLSearchParams();
    qs.set('id', String(thumbnailId));
    if (TOKEN) qs.set('token', TOKEN);
    return `/api/activity/thumbnail?${qs.toString()}`;
  }

  function syncExportButtonsUI() {
    if (IS_VIEWER) return;
    const busy = Boolean(state.exportBusy);
    const replayBusy = Boolean(state.replayBusy);
    const saveBusy = Boolean(state.saveMacroBusy);
    const hasActivity = Array.isArray(state.recentActivity) && state.recentActivity.length > 0;
    if (el.replayTimelineLabel) {
      el.replayTimelineLabel.textContent = replayBusy ? t('aux.timeline.replaying') : t('aux.timeline.replay');
    }
    if (el.btnReplayTimeline) {
      el.btnReplayTimeline.disabled = replayBusy || !hasActivity;
      el.btnReplayTimeline.title = t('aux.timeline.replay');
      el.btnReplayTimeline.setAttribute('aria-busy', replayBusy ? 'true' : 'false');
    }
    if (el.saveMacroLabel) el.saveMacroLabel.textContent = t('aux.timeline.save_macro');
    if (el.btnSaveMacro) {
      el.btnSaveMacro.disabled = saveBusy || !hasActivity;
      el.btnSaveMacro.title = t('aux.timeline.save_macro');
      el.btnSaveMacro.classList.toggle('active', Boolean(state.saveMacroOpen));
    }
    if (el.saveMacroBar) {
      el.saveMacroBar.classList.toggle('hidden', !state.saveMacroOpen || !hasActivity);
    }
    if (el.btnSaveMacroConfirm) el.btnSaveMacroConfirm.disabled = saveBusy;
    if (el.exportStepsLabel) el.exportStepsLabel.textContent = t('aux.timeline.export_steps');
    if (el.exportScriptLabel) el.exportScriptLabel.textContent = t('aux.timeline.export_script');
    if (el.btnExportSteps) {
      el.btnExportSteps.disabled = busy;
      el.btnExportSteps.title = t('aux.timeline.export_steps');
      el.btnExportSteps.setAttribute('aria-busy', busy ? 'true' : 'false');
    }
    if (el.btnExportScript) {
      el.btnExportScript.disabled = busy;
      el.btnExportScript.title = t('aux.timeline.export_script');
      el.btnExportScript.setAttribute('aria-busy', busy ? 'true' : 'false');
    }
  }

  async function replayTimeline() {
    if (IS_VIEWER || state.replayBusy) return;
    state.replayBusy = true;
    syncExportButtonsUI();
    try {
      const payload = {};
      if (activeConversationId) payload.conversationId = activeConversationId;
      if (state.selected?.pid) payload.pid = state.selected.pid;
      if (state.selected?.windowId) payload.windowId = state.selected.windowId;
      const res = await apiFetch('/api/timeline/replay', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (data?.blockedByGuardrail) {
        showToast(t('aux.timeline.replay_blocked', { err: data.error || data.code || 'blocked' }), { isError: true });
        return;
      }
      if (!res.ok || data?.ok === false) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      showToast(
        t('aux.timeline.replay_ok', {
          count: Number(data.completedSteps || 0),
          ms: Number(data.durationMs || 0),
        }),
      );
      state.lastEtag = '';
      if (!state.paused && (state.previewOpen || state.expanded)) scheduleNextFrame(40);
    } catch (err) {
      showToast(t('aux.timeline.replay_fail', { err: err?.message || 'failed' }), { isError: true });
    } finally {
      state.replayBusy = false;
      syncExportButtonsUI();
    }
  }

  function openSaveMacroBar() {
    if (IS_VIEWER) return;
    state.saveMacroOpen = !state.saveMacroOpen;
    syncExportButtonsUI();
    if (state.saveMacroOpen && el.saveMacroName) {
      if (!el.saveMacroName.value.trim()) {
        const win = getSelectedWindow();
        el.saveMacroName.value = win?.appName ? `${win.appName} Macro` : '';
      }
      el.saveMacroName.focus?.();
      el.saveMacroName.select?.();
    }
  }

  function closeSaveMacroBar() {
    state.saveMacroOpen = false;
    syncExportButtonsUI();
  }

  async function confirmSaveMacro() {
    if (IS_VIEWER || state.saveMacroBusy) return;
    const name = String(el.saveMacroName?.value || '').trim();
    if (!name) {
      el.saveMacroName?.focus?.();
      return;
    }
    state.saveMacroBusy = true;
    syncExportButtonsUI();
    try {
      const res = await apiFetch('/api/macros/save', {
        method: 'POST',
        body: JSON.stringify({
          name,
          fromTimeline: true,
          conversationId: activeConversationId || '',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.ok === false) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      if (Array.isArray(data.macros)) {
        state.macros = data.macros;
        state.macrosLoaded = true;
      }
      if (el.saveMacroName) el.saveMacroName.value = '';
      state.saveMacroOpen = false;
      state.macrosOpen = true;
      state.lastMacrosSignature = '';
      renderMacrosPanel();
      showToast(
        t('aux.macros.saved', {
          name: data.macro?.name || name,
          count: Array.isArray(data.macro?.steps) ? data.macro.steps.length : 0,
        }),
      );
    } catch (err) {
      showToast(t('aux.macros.run_fail', { err: err?.message || 'failed' }), { isError: true });
    } finally {
      state.saveMacroBusy = false;
      syncExportButtonsUI();
    }
  }

  async function loadMacros() {
    if (IS_VIEWER || unloaded) return;
    try {
      const res = await apiFetch('/api/macros');
      if (!res?.ok) return;
      const data = await res.json().catch(() => null);
      if (unloaded || !data || data.ok === false) return;
      state.macros = Array.isArray(data.macros) ? data.macros : [];
      state.macrosLoaded = true;
      state.lastMacrosSignature = '';
      renderMacrosPanel();
    } catch {
      // Non-fatal: keep existing macro list.
    }
  }

  function disarmMacroDelete({ rerender = true } = {}) {
    clearTimeout(state.macroDeleteTimer);
    state.macroDeleteTimer = null;
    if (!state.macroDeleteArmed) return;
    state.macroDeleteArmed = '';
    if (rerender) {
      state.lastMacrosSignature = '';
      renderMacrosPanel();
    }
  }

  async function runSavedMacro(macro, paramValues = {}) {
    if (IS_VIEWER || !macro?.id || state.macroBusyIds.has(macro.id)) return;
    state.macroBusyIds.add(macro.id);
    state.macroPromptId = '';
    state.lastMacrosSignature = '';
    renderMacrosPanel();
    try {
      const payload = {
        id: macro.id,
        paramValues,
        conversationId: activeConversationId || '',
      };
      if (state.selected?.pid) payload.pid = state.selected.pid;
      if (state.selected?.windowId) payload.windowId = state.selected.windowId;
      const res = await apiFetch('/api/macros/run', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (data?.blockedByGuardrail) {
        showToast(t('aux.timeline.replay_blocked', { err: data.error || data.code || 'blocked' }), { isError: true });
        return;
      }
      if (!res.ok || data?.ok === false) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      showToast(
        t('aux.macros.run_ok', {
          name: macro.name,
          count: Number(data.completedSteps || 0),
        }),
      );
      state.lastEtag = '';
      if (!state.paused && (state.previewOpen || state.expanded)) scheduleNextFrame(40);
      void loadMacros();
    } catch (err) {
      showToast(t('aux.macros.run_fail', { err: err?.message || 'failed' }), { isError: true });
    } finally {
      state.macroBusyIds.delete(macro.id);
      state.lastMacrosSignature = '';
      renderMacrosPanel();
    }
  }

  async function handleMacroDeleteClick(macroId) {
    if (IS_VIEWER || !macroId || state.macroBusyIds.has(macroId)) return;
    if (state.macroDeleteArmed !== macroId) {
      clearTimeout(state.macroDeleteTimer);
      state.macroDeleteArmed = macroId;
      state.lastMacrosSignature = '';
      renderMacrosPanel();
      state.macroDeleteTimer = setTimeout(() => {
        state.macroDeleteTimer = null;
        if (state.macroDeleteArmed === macroId) {
          state.macroDeleteArmed = '';
          state.lastMacrosSignature = '';
          renderMacrosPanel();
        }
      }, 3500);
      return;
    }
    disarmMacroDelete({ rerender: false });
    state.macroBusyIds.add(macroId);
    state.lastMacrosSignature = '';
    renderMacrosPanel();
    try {
      const res = await apiFetch('/api/macros/delete', {
        method: 'POST',
        body: JSON.stringify({ id: macroId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.ok === false) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      state.macros = Array.isArray(data.macros)
        ? data.macros
        : state.macros.filter((m) => m.id !== macroId);
      if (state.macroPromptId === macroId) state.macroPromptId = '';
      showToast(t('aux.macros.deleted'));
    } catch (err) {
      showToast(t('aux.macros.run_fail', { err: err?.message || 'failed' }), { isError: true });
    } finally {
      state.macroBusyIds.delete(macroId);
      state.lastMacrosSignature = '';
      renderMacrosPanel();
    }
  }

  function renderMacrosPanel() {
    if (IS_VIEWER || !el.macrosPanel || !el.macrosList) return;
    const list = Array.isArray(state.macros) ? state.macros : [];
    if (el.macrosCountBadge) {
      el.macrosCountBadge.textContent = String(list.length);
      el.macrosCountBadge.classList.toggle('active', list.length > 0);
    }
    if (el.macrosChevron) {
      el.macrosChevron.classList.toggle('open', state.macrosOpen);
    }
    if (el.macrosHead) {
      el.macrosHead.setAttribute('aria-expanded', state.macrosOpen ? 'true' : 'false');
    }
    el.macrosList.classList.toggle('hidden', !state.macrosOpen);
    if (!state.macrosOpen) return;

    const langKey = I18N?.lang || 'zh-CN';
    const busySig = [...state.macroBusyIds].sort().join(',');
    const sig = `${langKey}|${state.macroDeleteArmed}|${state.macroPromptId}|${busySig}|${list
      .map((m) => `${m.id}:${m.name}:${m.steps?.length || 0}:${m.runCount || 0}:${m.params?.length || 0}`)
      .join('|')}`;
    if (sig === state.lastMacrosSignature) return;
    state.lastMacrosSignature = sig;

    el.macrosList.innerHTML = '';
    if (list.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'sessions-list-empty';
      empty.textContent = t('aux.macros.empty');
      el.macrosList.append(empty);
      return;
    }

    for (const macro of list) {
      const isBusy = state.macroBusyIds.has(macro.id);
      const isArmed = !isBusy && state.macroDeleteArmed === macro.id;
      const params = Array.isArray(macro.params) ? macro.params : [];
      const rowWrap = document.createElement('div');
      rowWrap.className = 'macro-item';
      rowWrap.setAttribute('role', 'listitem');

      const row = document.createElement('div');
      row.className = 'macro-row';

      const info = document.createElement('div');
      info.className = 'macro-info';
      const top = document.createElement('div');
      top.className = 'macro-top';
      const nameEl = document.createElement('span');
      nameEl.className = 'macro-name';
      nameEl.textContent = macro.name;
      top.append(nameEl);

      const stepBadge = document.createElement('span');
      stepBadge.className = 'window-row-badge badge-named';
      stepBadge.textContent = t('aux.macros.steps_count', { count: Array.isArray(macro.steps) ? macro.steps.length : 0 });
      top.append(stepBadge);

      if (macro.app) {
        const appBadge = document.createElement('span');
        appBadge.className = 'window-row-badge badge-implicit';
        appBadge.textContent = macro.app;
        top.append(appBadge);
      }
      info.append(top);

      const actions = document.createElement('div');
      actions.className = 'macro-actions';

      const runBtn = document.createElement('button');
      runBtn.type = 'button';
      runBtn.className = 'macro-run-btn';
      runBtn.disabled = isBusy;
      runBtn.textContent = isBusy ? t('aux.macros.running') : t('aux.macros.run');
      runBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (params.length > 0 && state.macroPromptId !== macro.id) {
          state.macroPromptId = macro.id;
          state.lastMacrosSignature = '';
          renderMacrosPanel();
          return;
        }
        if (params.length === 0) {
          void runSavedMacro(macro, {});
        }
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = `session-revoke-btn${isArmed ? ' armed' : ''}`;
      delBtn.disabled = isBusy;
      delBtn.textContent = isArmed ? t('aux.macros.delete_confirm') : t('aux.macros.delete');
      delBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void handleMacroDeleteClick(macro.id);
      });

      actions.append(runBtn, delBtn);
      row.append(info, actions);
      rowWrap.append(row);

      if (state.macroPromptId === macro.id && params.length > 0) {
        const box = document.createElement('div');
        box.className = 'macro-params-box';
        const title = document.createElement('div');
        title.className = 'macro-params-title';
        title.textContent = t('aux.macros.params_title');
        box.append(title);

        const inputs = new Map();
        for (const p of params) {
          const field = document.createElement('div');
          field.className = 'macro-param-field';
          const lbl = document.createElement('label');
          lbl.className = 'macro-param-label';
          lbl.textContent = p.label || p.name;
          const inp = document.createElement('input');
          inp.type = 'text';
          inp.className = 'agent-paused-note';
          inp.placeholder = p.placeholder || `{{${p.name}}}`;
          inp.value = p.defaultValue || '';
          inputs.set(p.name, inp);
          field.append(lbl, inp);
          box.append(field);
        }

        const foot = document.createElement('div');
        foot.className = 'macro-params-actions';
        const confirmBtn = document.createElement('button');
        confirmBtn.type = 'button';
        confirmBtn.className = 'console-btn console-btn-sm console-btn-primary';
        confirmBtn.textContent = t('aux.macros.params_run');
        confirmBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const vals = {};
          for (const [k, inp] of inputs.entries()) vals[k] = inp.value;
          void runSavedMacro(macro, vals);
        });
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'console-btn console-btn-sm';
        cancelBtn.textContent = t('aux.macros.params_cancel');
        cancelBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          state.macroPromptId = '';
          state.lastMacrosSignature = '';
          renderMacrosPanel();
        });
        foot.append(confirmBtn, cancelBtn);
        box.append(foot);
        rowWrap.append(box);
      }

      el.macrosList.append(rowWrap);
    }
  }

  function renderMissionControl() {
    if (IS_VIEWER || !el.missionWrap) return;
    const runs = Array.isArray(state.activeRuns) ? state.activeRuns.filter((r) => r && !r.dismissed) : [];
    const needsAttention = Boolean(state.coop.pendingGuardrail || state.coop.watchdogAlert);
    const show = runs.length > 0 || needsAttention;
    el.missionWrap.classList.toggle('hidden', !show);
    if (!show) {
      state.missionOpen = false;
      el.missionDropdown?.classList.add('hidden');
      el.btnMissionControl?.setAttribute('aria-expanded', 'false');
      return;
    }
    const count = Math.max(runs.length, needsAttention ? 1 : 0);
    if (el.missionAlertDot) {
      el.missionAlertDot.classList.toggle('hidden', !needsAttention);
    }
    if (el.missionPillLabel) {
      el.missionPillLabel.textContent = t('aux.mission.btn', { count });
    }
    if (el.btnMissionControl) {
      el.btnMissionControl.classList.toggle('has-alert', needsAttention);
      el.btnMissionControl.setAttribute('aria-expanded', state.missionOpen ? 'true' : 'false');
    }
    if (el.missionDropdown) {
      el.missionDropdown.classList.toggle('hidden', !state.missionOpen);
    }
    if (!state.missionOpen || !el.missionList) return;

    const langKey = I18N?.lang || 'zh-CN';
    const sig = `${langKey}|${needsAttention ? 1 : 0}|${runs
      .map((r) => `${r.runKey}:${r.appName}:${r.pid}:${r.windowId}:${r.inflightCount}:${r.ended ? 1 : 0}`)
      .join('|')}`;
    if (sig === state.lastMissionSignature) return;
    state.lastMissionSignature = sig;

    el.missionList.innerHTML = '';
    if (runs.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'mission-empty';
      empty.textContent = t('aux.mission.empty');
      el.missionList.append(empty);
      return;
    }

    for (const run of runs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mission-row';
      btn.setAttribute('role', 'menuitem');

      const isRunning = !run.ended && Number(run.inflightCount || 0) > 0;
      const dot = document.createElement('span');
      dot.className = `mission-row-dot${needsAttention ? ' alert' : isRunning ? ' running' : ''}`;

      const name = document.createElement('span');
      name.className = 'mission-row-name';
      name.textContent = run.appName || run.session || run.runKey || 'Agent';

      const status = document.createElement('span');
      status.className = `mission-row-status${needsAttention ? ' alert' : isRunning ? ' running' : ''}`;
      status.textContent = needsAttention
        ? t('aux.mission.attention')
        : isRunning
          ? t('aux.mission.running')
          : t('aux.mission.idle');

      btn.append(dot, name, status);
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        state.missionOpen = false;
        renderMissionControl();
        if (run.pid && run.windowId) {
          selectWindowForInlinePreview({ pid: run.pid, windowId: run.windowId });
        }
      });
      el.missionList.append(btn);
    }
  }

  function buildRecordingStreamUrl(filePath) {
    const qs = new URLSearchParams();
    qs.set('path', String(filePath || ''));
    if (TOKEN) qs.set('token', TOKEN);
    return `/api/recordings/stream?${qs.toString()}`;
  }

  function formatFileSizeKb(bytes) {
    const b = Number(bytes || 0);
    if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
    return `${Math.max(1, Math.round(b / 1024))} KB`;
  }

  function disarmRecordingDelete() {
    clearTimeout(state.recordingDeleteTimer);
    state.recordingDeleteTimer = null;
    state.recordingDeleteArmed = '';
    if (el.btnGalleryDelete) {
      el.btnGalleryDelete.classList.remove('armed');
      el.btnGalleryDelete.textContent = t('aux.gallery.delete');
    }
  }

  function selectRecording(rec) {
    if (IS_VIEWER) return;
    disarmRecordingDelete();
    if (!rec || !rec.path) {
      state.selectedRecordingPath = '';
      if (el.galleryPlayerWrap) el.galleryPlayerWrap.classList.add('hidden');
      if (el.galleryVideo) {
        el.galleryVideo.pause?.();
        el.galleryVideo.removeAttribute('src');
        el.galleryVideo.load?.();
      }
      return;
    }
    state.selectedRecordingPath = rec.path;
    if (el.galleryPlayerWrap) el.galleryPlayerWrap.classList.remove('hidden');
    if (el.galleryActiveName) {
      const codecTag = rec.codec === 'hevc' ? t('aux.gallery.codec_hevc') : t('aux.gallery.codec_h264');
      el.galleryActiveName.textContent = `${rec.appName || rec.filename} · ${codecTag} · ${formatFileSizeKb(rec.sizeBytes)}`;
    }
    if (el.btnGalleryReveal) {
      el.btnGalleryReveal.classList.toggle('hidden', BOOT.platform !== 'darwin');
    }
    if (el.galleryVideo) {
      const nextSrc = buildRecordingStreamUrl(rec.path);
      if (el.galleryVideo.getAttribute('src') !== nextSrc) {
        el.galleryVideo.setAttribute('src', nextSrc);
        el.galleryVideo.load?.();
      }
    }
    if (el.galleryBookmarks) {
      el.galleryBookmarks.innerHTML = '';
      const bms = Array.isArray(rec.bookmarks) ? rec.bookmarks : [];
      if (bms.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'gallery-bookmarks-empty';
        empty.textContent = t('aux.gallery.no_bookmarks');
        el.galleryBookmarks.append(empty);
      } else {
        for (const bm of bms) {
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = `gallery-bookmark-chip${bm.isError ? ' is-error' : ''}`;
          const timeStr = formatDurationMMSS(bm.tMs || 0);
          chip.textContent = `${timeStr} · ${bm.tool || 'action'}`;
          chip.addEventListener('click', () => {
            if (!el.galleryVideo) return;
            try {
              el.galleryVideo.currentTime = Math.max(0, Number(bm.tMs || 0) / 1000);
              const playRes = el.galleryVideo.play?.();
              if (playRes && typeof playRes.catch === 'function') playRes.catch(() => {});
            } catch {
              // Ignore seek errors before metadata loads.
            }
          });
          el.galleryBookmarks.append(chip);
        }
      }
    }
    renderRecordingGalleryList();
  }

  function renderRecordingGalleryList() {
    if (IS_VIEWER || !el.galleryList) return;
    el.galleryList.innerHTML = '';
    const list = Array.isArray(state.recordings) ? state.recordings : [];
    if (list.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'sessions-list-empty';
      empty.textContent = t('aux.gallery.empty');
      el.galleryList.append(empty);
      if (el.galleryPlayerWrap) el.galleryPlayerWrap.classList.add('hidden');
      return;
    }
    const langKey = I18N?.lang || 'zh-CN';
    for (const rec of list) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = `gallery-row${rec.path === state.selectedRecordingPath ? ' selected' : ''}`;
      row.setAttribute('role', 'listitem');

      const left = document.createElement('div');
      left.className = 'gallery-row-left';
      const title = document.createElement('span');
      title.className = 'gallery-row-title';
      title.textContent = rec.appName ? `${rec.appName} — ${rec.filename}` : rec.filename;
      const meta = document.createElement('span');
      meta.className = 'gallery-row-meta';
      const durPart = rec.durationMs > 0 ? `${formatDurationMMSS(rec.durationMs)} · ` : '';
      const bmPart = Array.isArray(rec.bookmarks) && rec.bookmarks.length > 0 ? ` · ${rec.bookmarks.length} 🔖` : '';
      meta.textContent = `${durPart}${formatFileSizeKb(rec.sizeBytes)} · ${SHARED.formatRelativeTime(rec.mtimeMs, langKey)}${bmPart}`;
      left.append(title, meta);

      const badge = document.createElement('span');
      badge.className = 'window-row-badge badge-named';
      badge.textContent = rec.codec === 'hevc' ? t('aux.gallery.codec_hevc') : t('aux.gallery.codec_h264');

      row.append(left, badge);
      row.addEventListener('click', () => selectRecording(rec));
      el.galleryList.append(row);
    }
  }

  async function loadRecordings() {
    if (IS_VIEWER || unloaded) return;
    state.recordingsLoading = true;
    try {
      const res = await apiFetch('/api/recordings');
      const data = await res.json().catch(() => ({}));
      if (unloaded || !res.ok || data?.ok === false) return;
      state.recordings = Array.isArray(data.recordings) ? data.recordings : [];
      const current = state.recordings.find((r) => r.path === state.selectedRecordingPath) || state.recordings[0] || null;
      selectRecording(current);
      renderRecordingGalleryList();
    } catch {
      renderRecordingGalleryList();
    } finally {
      state.recordingsLoading = false;
    }
  }

  function openRecordingGallery() {
    if (IS_VIEWER || !el.galleryModal) return;
    state.galleryOpen = true;
    el.galleryModal.classList.remove('hidden');
    void loadRecordings();
  }

  function closeRecordingGallery() {
    if (IS_VIEWER || !el.galleryModal) return;
    state.galleryOpen = false;
    disarmRecordingDelete();
    if (el.galleryVideo) {
      el.galleryVideo.pause?.();
      el.galleryVideo.removeAttribute('src');
      el.galleryVideo.load?.();
    }
    el.galleryModal.classList.add('hidden');
  }

  async function handleGalleryDeleteClick() {
    if (IS_VIEWER || !state.selectedRecordingPath) return;
    const targetPath = state.selectedRecordingPath;
    if (state.recordingDeleteArmed !== targetPath) {
      clearTimeout(state.recordingDeleteTimer);
      state.recordingDeleteArmed = targetPath;
      if (el.btnGalleryDelete) {
        el.btnGalleryDelete.classList.add('armed');
        el.btnGalleryDelete.textContent = t('aux.gallery.delete_confirm');
      }
      state.recordingDeleteTimer = setTimeout(() => {
        disarmRecordingDelete();
      }, 3500);
      return;
    }
    disarmRecordingDelete();
    try {
      const res = await apiFetch('/api/recordings/delete', {
        method: 'POST',
        body: JSON.stringify({ path: targetPath }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.ok === false) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      showToast(t('aux.gallery.deleted'));
      state.selectedRecordingPath = '';
      await loadRecordings();
    } catch (err) {
      showToast(t('aux.rec_fail', { err: err?.message || 'failed' }), { isError: true });
    }
  }

  async function exportActivity(format) {
    if (IS_VIEWER || state.exportBusy) return;
    const fmt = format === 'cua_script' || format === 'run_script' ? format : 'run_steps';
    state.exportBusy = true;
    syncExportButtonsUI();
    try {
      const qs = new URLSearchParams();
      qs.set('format', fmt);
      if (activeConversationId) qs.set('conversationId', activeConversationId);
      const res = await apiFetch(`/api/activity/export?${qs.toString()}`);
      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      if (!res.ok || !data || data.ok === false) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      const stepCount = Number(data.stepCount || 0);
      const content = typeof data.content === 'string' ? data.content : '';
      if (stepCount <= 0 || !content) {
        showToast(t('aux.timeline.export_empty'));
        return;
      }
      const copied = await copyTextToClipboard(content);
      if (copied) {
        showToast(t('aux.timeline.export_copied', { count: stepCount }));
        return;
      }
      if (typeof Blob === 'function' && typeof URL?.createObjectURL === 'function') {
        const mime = fmt === 'run_steps' ? 'application/json' : 'text/javascript';
        const fallbackName = fmt === 'run_steps' ? 'agy-steps.json' : 'agy-cua-script.js';
        const filename = data.filename || fallbackName;
        triggerBlobDownload(new Blob([content], { type: mime }), filename);
        const dlMsg =
          I18N?.lang === 'zh-CN'
            ? `已下载脱敏脚本 ${filename}（${stepCount} 步）`
            : `Downloaded ${filename} (${stepCount} steps)`;
        showToast(dlMsg);
        return;
      }
      showToast(t('aux.timeline.export_fail', { err: t('toast.copy_failed') }), { isError: true });
    } catch (err) {
      showToast(t('aux.timeline.export_fail', { err: err?.message || 'failed' }), { isError: true });
    } finally {
      state.exportBusy = false;
      syncExportButtonsUI();
    }
  }

  function focusActivityRow(activityId) {
    if (!activityId || !el.activityList) return;
    state.focusedActivityId = String(activityId);
    const rows = el.activityList.querySelectorAll('.activity-row');
    let matched = null;
    for (const row of rows) {
      const isMatch = row.dataset.activityId === state.focusedActivityId;
      row.classList.toggle('focused', isMatch);
      if (isMatch) matched = row;
    }
    matched?.scrollIntoView?.({ block: 'nearest' });
    clearTimeout(activityFocusTimer);
    activityFocusTimer = setTimeout(() => {
      activityFocusTimer = null;
      state.focusedActivityId = '';
      el.activityList?.querySelectorAll('.activity-row.focused').forEach((r) => r.classList.remove('focused'));
    }, 2400);
  }

  function renderFilmstripPreview() {
    if (!el.filmstripPreview) return;
    const previewId = state.previewFilmstripId;
    if (!state.activityOpen || !previewId) {
      el.filmstripPreview.classList.add('hidden');
      el.filmstripPreview.innerHTML = '';
      return;
    }
    const item = (state.recentActivity || []).find((x) => x.thumbnailId === previewId);
    if (!item) {
      state.previewFilmstripId = '';
      el.filmstripPreview.classList.add('hidden');
      el.filmstripPreview.innerHTML = '';
      return;
    }
    const langKey = I18N?.lang || 'zh-CN';
    el.filmstripPreview.classList.remove('hidden');
    el.filmstripPreview.innerHTML = '';

    const img = document.createElement('img');
    img.className = 'filmstrip-preview-img';
    img.src = buildThumbnailUrl(item.thumbnailId);
    img.alt = item.tool || 'Snapshot';

    const info = document.createElement('div');
    info.className = 'filmstrip-preview-info';
    const title = document.createElement('div');
    title.className = 'filmstrip-preview-title';
    title.textContent = I18N
      ? I18N.formatActionLabel(item.tool, item.app, item.ended)
      : `${item.tool || ''}${item.app ? ` · ${item.app}` : ''}`;
    const meta = document.createElement('div');
    meta.className = 'filmstrip-preview-meta';
    const dur = item.durationMs !== null && item.durationMs !== undefined ? `${item.durationMs}ms · ` : '';
    meta.textContent = `${dur}${SHARED.formatRelativeTime(item.ts, langKey)}`;
    info.append(title, meta);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'filmstrip-preview-close';
    closeBtn.setAttribute('aria-label', t('common.close'));
    closeBtn.innerHTML = ICONS.close || '✕';
    closeBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      state.previewFilmstripId = '';
      state.lastFilmstripSignature = '';
      renderActivityFilmstrip();
    });

    el.filmstripPreview.append(img, info, closeBtn);
  }

  function renderActivityFilmstrip() {
    if (IS_VIEWER || !el.activityFilmstrip) return;
    const items = (state.recentActivity || []).filter((x) => Boolean(x?.thumbnailId)).slice(0, 16);
    const show = state.activityOpen && items.length > 0;
    el.activityFilmstrip.classList.toggle('hidden', !show);
    if (!show) {
      if (state.previewFilmstripId) {
        state.previewFilmstripId = '';
      }
      if (items.length === 0) {
        el.activityFilmstrip.innerHTML = '';
        state.lastFilmstripSignature = '';
      }
      renderFilmstripPreview();
      return;
    }
    const langKey = I18N?.lang || 'zh-CN';
    const sig = `${langKey}|${state.previewFilmstripId}|${items.map((x) => `${x.id}:${x.thumbnailId}`).join('|')}`;
    if (sig === state.lastFilmstripSignature) {
      return;
    }
    state.lastFilmstripSignature = sig;

    el.activityFilmstrip.innerHTML = '';
    el.activityFilmstrip.setAttribute('aria-label', t('aux.timeline.filmstrip_title'));
    for (const item of items) {
      const tile = document.createElement('button');
      tile.type = 'button';
      tile.className = `filmstrip-item${state.previewFilmstripId === item.thumbnailId ? ' active' : ''}`;
      tile.setAttribute('role', 'listitem');
      tile.dataset.thumbnailId = String(item.thumbnailId);
      tile.dataset.activityId = String(item.id || '');
      const labelText = item.app ? `${item.tool} · ${item.app}` : String(item.tool || '');
      tile.title = labelText;

      const img = document.createElement('img');
      img.className = 'filmstrip-thumb';
      img.setAttribute('loading', 'lazy');
      img.src = buildThumbnailUrl(item.thumbnailId);
      img.alt = labelText;

      const lbl = document.createElement('span');
      lbl.className = 'filmstrip-label';
      lbl.textContent = item.tool || '';

      tile.append(img, lbl);
      tile.addEventListener('click', (ev) => {
        ev.stopPropagation();
        focusActivityRow(item.id);
        state.previewFilmstripId = state.previewFilmstripId === item.thumbnailId ? '' : item.thumbnailId;
        state.lastFilmstripSignature = '';
        renderActivityFilmstrip();
        if (item.pid && item.windowId) {
          selectWindowForInlinePreview({ pid: item.pid, windowId: item.windowId });
        }
      });
      el.activityFilmstrip.append(tile);
    }
    renderFilmstripPreview();
  }

  function buildActivityBadges(badgesEl, item) {
    badgesEl.innerHTML = '';
    if (item.isError) {
      const b = document.createElement('span');
      b.className = 'activity-badge badge-err';
      const base = t('aux.timeline.badge_err');
      b.textContent = item.errorCode ? `${base} ${item.errorCode}` : base;
      badgesEl.append(b);
    }
    if (item.foreground || item.tool === 'bring_to_front') {
      const b = document.createElement('span');
      b.className = 'activity-badge badge-fg';
      b.textContent = t('aux.timeline.badge_fg');
      badgesEl.append(b);
    }
    if (item.tool === 'clipboard_read' || item.tool === 'clipboard_write') {
      const b = document.createElement('span');
      b.className = 'activity-badge badge-clip';
      b.textContent = t('aux.timeline.badge_clip');
      badgesEl.append(b);
    }
    if (item.tool === 'kill_app') {
      const b = document.createElement('span');
      b.className = 'activity-badge badge-kill';
      b.textContent = t('aux.timeline.badge_kill');
      badgesEl.append(b);
    }
    if (item.guardrailAudit && typeof item.guardrailAudit === 'object') {
      const b = document.createElement('span');
      const allowed = item.guardrailAudit.decision === 'allow';
      b.className = `activity-badge ${allowed ? 'badge-guard-allow' : 'badge-guard-deny'}`;
      b.textContent = allowed ? t('aux.timeline.badge_guard_allow') : t('aux.timeline.badge_guard_deny');
      if (item.guardrailAudit.reason) b.title = item.guardrailAudit.reason;
      badgesEl.append(b);
    }
  }

  function updateActivityRowInPlace(row, item, langKey) {
    const canJump = Boolean(item.pid && item.windowId);
    row.classList.toggle('clickable', canJump);
    row.classList.toggle('is-error', Boolean(item.isError));
    row.classList.toggle('focused', Boolean(state.focusedActivityId && String(item.id || '') === state.focusedActivityId));
    row._activityTarget = canJump ? { pid: item.pid, windowId: item.windowId } : null;

    const dot = row.querySelector('.activity-dot');
    if (dot) {
      dot.className = `activity-dot${item.isError ? ' error' : item.phase === 'start' ? ' running' : item.ended ? ' done' : ''}`;
    }
    const lbl = row.querySelector('.activity-label');
    if (lbl) {
      lbl.textContent = I18N
        ? I18N.formatActionLabel(item.tool, item.app, item.ended)
        : `${item.tool}${item.app ? ` · ${item.app}` : ''}`;
    }
    const badgesEl = row.querySelector('.activity-badges');
    if (badgesEl) {
      const badgeSig = `${langKey}|${item.isError ? 1 : 0}|${item.errorCode || ''}|${item.foreground ? 1 : 0}|${item.tool || ''}|${item.guardrailAudit?.decision || ''}`;
      if (badgesEl.dataset.badgeSig !== badgeSig) {
        badgesEl.dataset.badgeSig = badgeSig;
        buildActivityBadges(badgesEl, item);
      }
    }
    const meta = row.querySelector('.activity-meta');
    if (meta) {
      meta.dataset.ts = String(item.ts || Date.now());
      const hasDur = item.durationMs !== null && item.durationMs !== undefined;
      if (hasDur) meta.dataset.dur = String(item.durationMs);
      else delete meta.dataset.dur;
      const dur = hasDur ? `${item.durationMs}ms · ` : '';
      meta.textContent = `${dur}${SHARED.formatRelativeTime(item.ts, langKey)}`;
    }
  }

  function createActivityRow(item, langKey) {
    const row = document.createElement('div');
    row.className = 'activity-row';
    row.setAttribute('role', 'listitem');
    row.dataset.activityId = String(item.id || '');

    const left = document.createElement('div');
    left.className = 'activity-row-main';

    const dot = document.createElement('span');
    dot.className = 'activity-dot';

    const lbl = document.createElement('span');
    lbl.className = 'activity-label';

    const badgesEl = document.createElement('span');
    badgesEl.className = 'activity-badges';

    left.append(dot, lbl, badgesEl);

    const meta = document.createElement('span');
    meta.className = 'activity-meta';

    row.append(left, meta);
    row.addEventListener('click', () => {
      if (row._activityTarget) {
        selectWindowForInlinePreview(row._activityTarget);
      }
    });

    updateActivityRowInPlace(row, item, langKey);
    return row;
  }

  function renderActivityTimeline() {
    if (!el.activityPanel || !el.activityList) return;
    const items = state.recentActivity || [];
    el.activityPanel.classList.toggle('hidden', items.length === 0);
    if (el.activityCountBadge) {
      el.activityCountBadge.textContent = String(items.length);
    }
    if (el.activityChevron) {
      el.activityChevron.classList.toggle('open', state.activityOpen);
    }
    if (el.activityHead) {
      el.activityHead.setAttribute('aria-expanded', state.activityOpen ? 'true' : 'false');
    }
    syncExportButtonsUI();
    el.activityList.classList.toggle('hidden', !state.activityOpen);
    renderActivityFilmstrip();
    if (items.length === 0) {
      el.activityList.innerHTML = '';
      state.lastActivitySignature = '';
      return;
    }
    if (!state.activityOpen) return;

    const langKey = I18N?.lang || 'zh-CN';
    const existingRows = [...el.activityList.querySelectorAll('.activity-row')];
    const existingIds = existingRows.map((r) => r.dataset.activityId || '');
    const nextIds = items.map((x, idx) => String(x.id ?? `row-${idx}`));

    // Fast path: exact same row order -> update every row strictly in-place so DOM nodes & clicks never clobber!
    const sameOrder =
      existingRows.length === items.length && existingIds.every((id, idx) => id === nextIds[idx]);
    if (sameOrder) {
      for (let i = 0; i < items.length; i += 1) {
        updateActivityRowInPlace(existingRows[i], items[i], langKey);
      }
      return;
    }

    // Reconcile by ID so existing rows preserve their DOM identity across SSE/polling insertions.
    const rowById = new Map();
    for (const row of existingRows) {
      if (row.dataset.activityId) rowById.set(row.dataset.activityId, row);
    }
    const nextIdSet = new Set(nextIds);
    for (const row of existingRows) {
      if (!nextIdSet.has(row.dataset.activityId || '')) {
        row.remove();
      }
    }

    const orderedNodes = items.map((item, idx) => {
      const id = nextIds[idx];
      const existing = rowById.get(id);
      if (existing) {
        updateActivityRowInPlace(existing, item, langKey);
        return existing;
      }
      const created = createActivityRow({ ...item, id }, langKey);
      return created;
    });

    if (typeof el.activityList.insertBefore === 'function') {
      for (let i = 0; i < orderedNodes.length; i += 1) {
        const node = orderedNodes[i];
        const currentAtIdx = el.activityList.children[i] || null;
        if (currentAtIdx !== node) {
          el.activityList.insertBefore(node, currentAtIdx);
        }
      }
    } else {
      // Fallback for minimal fake DOMs without insertBefore: rebuild child array reusing existing row instances.
      el.activityList.children.length = 0;
      for (const node of orderedNodes) {
        el.activityList.append(node);
      }
    }
    state.lastActivitySignature = `${langKey}|${nextIds.join('|')}`;
  }

  function isImplicitSession(sessionObj) {
    if (!sessionObj || typeof sessionObj !== 'object') return true;
    if (sessionObj.implicit === true) return true;
    const raw = typeof sessionObj.session === 'string' ? sessionObj.session.trim() : '';
    if (!raw || raw === '(implicit)' || raw === 'implicit') return true;
    return false;
  }

  function extractSessionDisplayIds(sessionObj) {
    if (!sessionObj || typeof sessionObj !== 'object') return [];
    const list = Array.isArray(sessionObj.displayIds)
      ? sessionObj.displayIds
      : Array.isArray(sessionObj.display_ids)
        ? sessionObj.display_ids
        : sessionObj.displayId !== undefined && sessionObj.displayId !== null
          ? [sessionObj.displayId]
          : [];
    const seen = new Set();
    const out = [];
    for (const raw of list) {
      const id = Number(raw);
      if (Number.isInteger(id) && id > 0 && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    return out;
  }

  function disarmSessionRevoke({ rerender = true } = {}) {
    clearTimeout(state.sessionRevokeTimer);
    state.sessionRevokeTimer = null;
    if (!state.sessionRevokeArmed) return;
    state.sessionRevokeArmed = '';
    if (rerender) renderSessionsPanel();
  }

  async function handleSessionRevokeClick(sessionId) {
    if (IS_VIEWER || !sessionId || state.sessionRevokeBusy.has(sessionId)) return;

    if (state.sessionRevokeArmed !== sessionId) {
      clearTimeout(state.sessionRevokeTimer);
      state.sessionRevokeArmed = sessionId;
      state.lastSessionsSignature = '';
      renderSessionsPanel();
      state.sessionRevokeTimer = setTimeout(() => {
        state.sessionRevokeTimer = null;
        if (state.sessionRevokeArmed === sessionId) {
          state.sessionRevokeArmed = '';
          state.lastSessionsSignature = '';
          renderSessionsPanel();
        }
      }, SESSION_REVOKE_ARM_MS);
      return;
    }

    clearTimeout(state.sessionRevokeTimer);
    state.sessionRevokeTimer = null;
    state.sessionRevokeArmed = '';
    state.sessionRevokeBusy.add(sessionId);
    state.lastSessionsSignature = '';
    renderSessionsPanel();

    try {
      const res = await apiFetch('/api/session/revoke', {
        method: 'POST',
        body: JSON.stringify({ session: sessionId }),
      });
      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      if (!res.ok || !data || data.ok === false) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      showToast(t('aux.sessions.revoke_ok', { session: data.revokedSession || sessionId }));
      await pollState({ force: true });
    } catch (err) {
      showToast(t('aux.sessions.revoke_fail', { err: err?.message || 'failed' }), { isError: true });
    } finally {
      state.sessionRevokeBusy.delete(sessionId);
      state.lastSessionsSignature = '';
      renderSessionsPanel();
    }
  }

  function renderSessionsPanel() {
    if (IS_VIEWER || !el.sessionsPanel || !el.sessionsList) return;
    const items = Array.isArray(state.sessions) ? state.sessions : [];

    if (
      state.sessionRevokeArmed &&
      !items.some((s) => !isImplicitSession(s) && String(s.session || '').trim() === state.sessionRevokeArmed)
    ) {
      disarmSessionRevoke({ rerender: false });
    }

    if (el.sessionsCountBadge) {
      el.sessionsCountBadge.textContent = String(items.length);
      el.sessionsCountBadge.classList.toggle('active', items.length > 0);
    }
    if (el.sessionsChevron) {
      el.sessionsChevron.classList.toggle('open', state.sessionsOpen);
    }
    if (el.sessionsHead) {
      el.sessionsHead.setAttribute('aria-expanded', state.sessionsOpen ? 'true' : 'false');
    }
    el.sessionsList.classList.toggle('hidden', !state.sessionsOpen);
    if (!state.sessionsOpen) return;

    const langKey = I18N?.lang || 'zh-CN';
    const busySig = [...state.sessionRevokeBusy].sort().join(',');
    const itemSig = items
      .map((s) => {
        const implicit = isImplicitSession(s) ? 1 : 0;
        const name = implicit ? '' : String(s.session || '').trim();
        const disp = extractSessionDisplayIds(s).join('.');
        const owner = String(s.ownerShortId || s.owner_short_id || '');
        return `${name}:${implicit}:${owner}:${disp}:${s.clientKind || ''}:${s.recordingActive ? 1 : 0}`;
      })
      .join('|');
    const sig = `${langKey}|${state.sessionsLoaded ? 1 : 0}|${state.sessionsError}|${state.sessionRevokeArmed}|${busySig}|${itemSig}`;
    if (sig === state.lastSessionsSignature) {
      // Update ticking idleSeconds and active dot in-place without destroying revoke button DOM nodes.
      const rows = el.sessionsList.querySelectorAll('.session-row');
      for (let i = 0; i < rows.length && i < items.length; i += 1) {
        const s = items[i];
        const idleSec = Math.max(0, Math.round(Number(s.idleSeconds ?? 0)));
        const dotEl = rows[i].querySelector('.session-dot');
        if (dotEl) dotEl.classList.toggle('active', idleSec < 15);
        const metaEl = rows[i].querySelector('.session-meta');
        if (metaEl) {
          const ownerShortId = String(s.ownerShortId || s.owner_short_id || '').trim();
          const metaParts = [
            String(s.clientKind || 'mcp'),
            ownerShortId ? `#${ownerShortId}` : '',
            t('aux.sessions.idle', { sec: idleSec }),
          ].filter(Boolean);
          metaEl.textContent = metaParts.join(' · ');
        }
      }
      return;
    }
    state.lastSessionsSignature = sig;

    el.sessionsList.innerHTML = '';

    if (!state.sessionsLoaded && !state.sessionsError) {
      const loading = document.createElement('div');
      loading.className = 'sessions-list-empty';
      loading.textContent = t('aux.sessions.loading');
      el.sessionsList.append(loading);
      return;
    }

    if (state.sessionsError) {
      const errNode = document.createElement('div');
      errNode.className = 'sessions-list-error';
      errNode.textContent = t('aux.sessions.load_error', { err: state.sessionsError });
      el.sessionsList.append(errNode);
      return;
    }

    if (items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'sessions-list-empty';
      empty.textContent = t('aux.sessions.empty');
      el.sessionsList.append(empty);
      return;
    }

    for (const s of items) {
      const implicit = isImplicitSession(s);
      const sessionId = implicit ? '' : String(s.session || '').trim();
      const displayIds = extractSessionDisplayIds(s);
      const ownerShortId = String(s.ownerShortId || s.owner_short_id || '').trim();
      const idleSec = Math.max(0, Math.round(Number(s.idleSeconds ?? 0)));

      const row = document.createElement('div');
      row.className = `session-row${implicit ? ' is-implicit' : ' is-named'}`;
      row.setAttribute('role', 'listitem');

      const left = document.createElement('div');
      left.className = 'session-row-left';

      const dot = document.createElement('span');
      dot.className = `session-dot${idleSec < 15 ? ' active' : ''}`;

      const info = document.createElement('div');
      info.className = 'session-info';

      const top = document.createElement('div');
      top.className = 'session-top';

      const nameEl = document.createElement('span');
      nameEl.className = `session-name${implicit ? ' implicit' : ''}`;
      nameEl.textContent = implicit ? t('aux.sessions.implicit_name') : sessionId;
      top.append(nameEl);

      const typeBadge = document.createElement('span');
      typeBadge.className = `window-row-badge ${implicit ? 'badge-implicit' : 'badge-named'}`;
      typeBadge.textContent = implicit ? t('aux.sessions.implicit_tag') : t('aux.sessions.named_tag');
      top.append(typeBadge);

      if (displayIds.length > 0) {
        const vdispBadge = document.createElement('span');
        vdispBadge.className = 'window-row-badge badge-vdisp';
        vdispBadge.textContent = t('aux.sessions.vdisp_owner', { ids: displayIds.join(', ') });
        top.append(vdispBadge);
      }

      if (s.recordingActive) {
        const recBadge = document.createElement('span');
        recBadge.className = 'window-row-badge badge-rec';
        recBadge.textContent = t('aux.sessions.recording');
        top.append(recBadge);
      }

      info.append(top);

      const metaParts = [
        String(s.clientKind || 'mcp'),
        ownerShortId ? `#${ownerShortId}` : '',
        t('aux.sessions.idle', { sec: idleSec }),
      ].filter(Boolean);
      const metaEl = document.createElement('div');
      metaEl.className = 'session-meta';
      metaEl.textContent = metaParts.join(' · ');
      info.append(metaEl);

      if (implicit) {
        const hintEl = document.createElement('div');
        hintEl.className = 'session-hint';
        hintEl.textContent = t('aux.sessions.implicit_hint');
        info.append(hintEl);
      }

      left.append(dot, info);

      const revokeBtn = document.createElement('button');
      revokeBtn.type = 'button';
      revokeBtn.className = 'session-revoke-btn';
      if (implicit) {
        revokeBtn.disabled = true;
        revokeBtn.classList.add('is-disabled');
        revokeBtn.setAttribute('aria-disabled', 'true');
        revokeBtn.title = t('aux.sessions.implicit_hint');
        revokeBtn.textContent = t('aux.sessions.revoke');
      } else {
        const isBusy = state.sessionRevokeBusy.has(sessionId);
        const isArmed = !isBusy && state.sessionRevokeArmed === sessionId;
        revokeBtn.disabled = isBusy;
        revokeBtn.classList.toggle('is-busy', isBusy);
        revokeBtn.classList.toggle('armed', isArmed);
        revokeBtn.setAttribute('aria-disabled', isBusy ? 'true' : 'false');
        revokeBtn.dataset.session = sessionId;
        revokeBtn.textContent = isBusy
          ? t('aux.sessions.revoking')
          : isArmed
            ? t('aux.sessions.revoke_confirm')
            : t('aux.sessions.revoke');
        revokeBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          void handleSessionRevokeClick(sessionId);
        });
      }

      row.append(left, revokeBtn);
      el.sessionsList.append(row);
    }
  }

  function renderWindowList() {
    if (!el.windowList) return;
    const query = state.windowFilter.trim().toLowerCase();
    const showFilter = state.windows.length > 4 || query.length > 0;
    if (el.windowFilter) {
      el.windowFilter.classList.toggle('hidden', !showFilter);
    }

    const filtered = query
      ? state.windows.filter(
          (w) =>
            String(w.appName || '').toLowerCase().includes(query) ||
            String(w.title || '').toLowerCase().includes(query),
        )
      : state.windows;

    if (el.windowCountBadge) {
      el.windowCountBadge.textContent =
        query && filtered.length !== state.windows.length
          ? `${filtered.length}/${state.windows.length}`
          : String(state.windows.length);
    }

    const activeKey =
      state.agentActive && state.agentTarget ? `${state.agentTarget.pid}:${state.agentTarget.windowId || ''}` : '';
    const selectedKey =
      state.previewOpen && state.selected ? `${state.selected.pid}:${state.selected.windowId}` : '';
    const hasVdisp = state.displays.length > 0;
    const langKey = I18N?.lang || 'zh-CN';
    const sig = `${langKey}|${query}|${hasVdisp ? 1 : 0}|${activeKey}|${selectedKey}|${computeWindowOptionsSignature(filtered)}`;
    if (sig === state.lastListSignature) return;
    state.lastListSignature = sig;

    el.windowList.innerHTML = '';
    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'window-list-empty';
      empty.textContent = query ? t('aux.windows.empty_filter') : t('aux.windows.empty');
      el.windowList.append(empty);
      return;
    }

    for (const w of filtered) {
      const isAgent = Boolean(
        state.agentActive &&
          state.agentTarget &&
          w.pid === state.agentTarget.pid &&
          (!state.agentTarget.windowId || w.windowId === state.agentTarget.windowId),
      );
      const isSelected = Boolean(
        state.previewOpen &&
          state.selected &&
          w.pid === state.selected.pid &&
          w.windowId === state.selected.windowId,
      );

      const row = document.createElement('div');
      row.className = `window-row${isSelected ? ' selected' : ''}${isAgent ? ' agent-active' : ''}`;
      row.setAttribute('role', 'listitem');
      row.tabIndex = 0;

      const dot = document.createElement('span');
      dot.className = 'window-row-dot';

      const info = document.createElement('div');
      info.className = 'window-row-info';

      const top = document.createElement('div');
      top.className = 'window-row-top';
      const appEl = document.createElement('span');
      appEl.className = 'window-row-app';
      appEl.textContent = w.appName;
      top.append(appEl);

      if (isAgent) {
        const badge = document.createElement('span');
        badge.className = 'window-row-badge badge-agent';
        badge.textContent = t('aux.windows.agent_tag');
        top.append(badge);
      } else if (w.inVirtualDisplay) {
        const badge = document.createElement('span');
        badge.className = 'window-row-badge badge-vdisp';
        badge.textContent = t('aux.vdisp_tag', { id: w.displayId });
        top.append(badge);
      }

      info.append(top);
      if (w.title && w.title !== w.appName) {
        const sub = document.createElement('span');
        sub.className = 'window-row-sub';
        sub.textContent = w.title;
        info.append(sub);
      }

      const dims = document.createElement('span');
      dims.className = 'window-row-dims';
      dims.textContent = `${w.bounds.width}×${w.bounds.height}`;

      const actions = document.createElement('div');
      actions.className = 'window-row-actions';

      // Quick Move to/from Virtual Display when applicable
      if (w.inVirtualDisplay) {
        const toMainBtn = document.createElement('button');
        toMainBtn.type = 'button';
        toMainBtn.className = 'window-row-act';
        toMainBtn.title = t('aux.windows.to_main_title');
        toMainBtn.setAttribute('aria-label', t('aux.windows.to_main_title'));
        toMainBtn.innerHTML = ICONS.toMain;
        toMainBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          void moveWindowToMainDisplay(w);
        });
        actions.append(toMainBtn);
      } else if (hasVdisp && !w.isHostApp) {
        const toVdispBtn = document.createElement('button');
        toVdispBtn.type = 'button';
        toVdispBtn.className = 'window-row-act';
        toVdispBtn.title = t('aux.windows.to_vdisp_title');
        toVdispBtn.setAttribute('aria-label', t('aux.windows.to_vdisp_title'));
        toVdispBtn.innerHTML = ICONS.toDisplay;
        toVdispBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          void moveWindowToVirtualDisplay(w);
        });
        actions.append(toVdispBtn);
      }

      const focusBtn = document.createElement('button');
      focusBtn.type = 'button';
      focusBtn.className = 'window-row-act';
      focusBtn.title = t('aux.windows.focus_title');
      focusBtn.setAttribute('aria-label', t('aux.windows.focus_title'));
      focusBtn.innerHTML = ICONS.focus;
      focusBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void focusWindow(w);
      });
      actions.append(focusBtn);

      const pipBtn = document.createElement('button');
      pipBtn.type = 'button';
      pipBtn.className = 'window-row-pip';
      pipBtn.textContent = state.pipSupported ? 'PiP' : t('aux.popout_btn_short');
      pipBtn.title = state.pipSupported ? t('aux.windows.pip_title') : t('aux.windows.popout_title');
      pipBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (state.pipSupported) {
          void openWindowInPip(w);
        } else {
          void triggerPopout({ pid: w.pid, windowId: w.windowId });
        }
      });
      actions.append(pipBtn);

      row.addEventListener('click', () => selectWindowForInlinePreview(w));
      row.addEventListener('keydown', (ev) => {
        if (ev.target !== row) return;
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          selectWindowForInlinePreview(w);
        }
      });

      row.append(dot, info, dims, actions);
      el.windowList.append(row);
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
    if (IS_VIEWER) return;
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

  function repositionXrayOverlay() {
    if (IS_VIEWER || !state.xray.enabled || !state.expanded || !el.lbXrayLayer || !el.lbViewport) return;
    const rect = el.lbViewport.getBoundingClientRect?.();
    if (!rect || !Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width < 4 || rect.height < 4) {
      return;
    }
    const src = getXraySourceSize();
    const contain = computeContainRect(rect.width, rect.height, src?.width || 0, src?.height || 0);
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

  function positionXrayQuickBar() {
    if (!el.lbXrayLayer) return;
    const bar = el.lbXrayLayer.querySelector('.xray-quick-bar');
    const sel = state.xray.selectedBox;
    if (!bar || !sel?.box?._xrayRect) return;
    const vRect = el.lbViewport?.getBoundingClientRect?.() || { width: 420, height: 320 };
    const bRect = sel.box._xrayRect;
    const left = Math.max(8, Math.min(Math.max(8, vRect.width - 230), bRect.left));
    const top = bRect.top + bRect.height + 6 <= vRect.height - 34 ? bRect.top + bRect.height + 6 : Math.max(8, bRect.top - 34);
    bar.style.left = `${Math.round(left)}px`;
    bar.style.top = `${Math.round(top)}px`;
  }

  async function xrayDirectClickItem(item, label) {
    if (IS_VIEWER || !item || !state.selected?.pid || !state.selected?.windowId) return;
    const nx = Math.max(0, Math.min(1, Number(item.rx || 0) + Number(item.rw || 0) / 2));
    const ny = Math.max(0, Math.min(1, Number(item.ry || 0) + Number(item.rh || 0) / 2));
    try {
      const res = await apiFetch('/api/takeover/input', {
        method: 'POST',
        body: JSON.stringify({
          pid: state.selected.pid,
          windowId: state.selected.windowId,
          action: 'click',
          nx,
          ny,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.ok === false) throw new Error(data?.error || `HTTP ${res.status}`);
      showToast(t('aux.xray.click_ok', { label }));
      state.lastEtag = '';
      scheduleNextFrame(40);
    } catch (err) {
      showToast(t('aux.xray.click_fail', { err: err?.message || 'failed' }), { isError: true });
    }
  }

  async function xrayAnnotateItem(item, label) {
    if (IS_VIEWER || !item || !state.selected?.pid || !state.selected?.windowId) return;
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

  function showXrayQuickBar(box, item, promptText, label) {
    if (IS_VIEWER || !el.lbXrayLayer || !box) return;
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

  async function copyXrayPromptForBox(box, promptText, label) {
    if (!box || !promptText) return;
    const copied = await copyTextToClipboard(promptText);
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

  function renderXrayBoxes() {
    if (IS_VIEWER || !el.lbXrayLayer) return;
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
        rawIdx !== null && rawIdx !== undefined && rawIdx !== '' && Number.isInteger(Number(rawIdx)) && Number(rawIdx) >= 0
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
        if (Number.isFinite(ix) && Number.isFinite(iy) && Number.isFinite(iw) && Number.isFinite(ih) && iw > 0 && ih > 0) {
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
    if (IS_VIEWER || !state.xray.enabled || !state.expanded) return;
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
    if (IS_VIEWER || !state.expanded) return;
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

  function formatPauseReason(reason) {
    const raw = String(reason || '').trim().toLowerCase();
    if (!raw || raw === 'manual' || raw === 'user') return t('coop.paused_reason_manual');
    if (raw === 'double_esc' || raw === 'doubleesc' || raw === 'esc') {
      return t('coop.paused_reason_double_esc');
    }
    if (raw === 'mouse_override' || raw === 'human_mouse_override' || raw === 'humanmouseoverride' || raw === 'mouse') {
      return t('coop.paused_reason_mouse_override');
    }
    if (raw === 'watchdog_takeover' || raw === 'watchdog') {
      return t('coop.paused_reason_watchdog_takeover');
    }
    return t('coop.paused_reason_generic');
  }

  function formatGuardrailSummary(gr) {
    if (!gr || typeof gr !== 'object') return '';
    if (typeof gr.summary === 'string' && gr.summary.trim()) return gr.summary.trim();
    if (typeof gr.description === 'string' && gr.description.trim()) return gr.description.trim();
    const tool = String(gr.tool || gr.action || 'Action').trim();
    const app = String(gr.app || gr.appName || '').trim();
    return app ? `${tool} · ${app}` : tool;
  }

  function updateGuardrailCountdown() {
    if (IS_VIEWER) return;
    const gr = state.coop.pendingGuardrail;
    if (!gr || !el.grTimer) return;
    let remainingMs = 0;
    const expiresAt = Number(gr.expiresAt || gr.deadlineAt || 0);
    if (expiresAt > 0) {
      remainingMs = Math.max(0, expiresAt - Date.now());
    } else if (Number(gr.timeoutMs || 0) > 0 && Number(gr.createdAt || 0) > 0) {
      remainingMs = Math.max(0, Number(gr.createdAt) + Number(gr.timeoutMs) - Date.now());
    } else if (Number.isFinite(Number(gr.remainingMs))) {
      remainingMs = Math.max(0, Number(gr.remainingMs));
    }
    const sec = Math.max(0, Math.ceil(remainingMs / 1000));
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
      if (el.grSummary) el.grSummary.textContent = formatGuardrailSummary(gr);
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
      el.agentPausedReason.textContent = formatPauseReason(state.coop.reason);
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

  const COOP_CLIENT = window.AgyCuCoopClient;
  const coopCtrl = COOP_CLIENT?.createCoopClient({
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
      const res = await apiFetch('/api/takeover/input', {
        method: 'POST',
        body: JSON.stringify({
          pid: state.selected.pid,
          windowId: state.selected.windowId,
          ...inputPayload,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.ok === false) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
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

  function normalizeAnnotationItemCoord(val, axisStart, axisSpan, coordSpace, isScreenExplicit) {
    const n = Number(val);
    if (!Number.isFinite(n) || !Number.isFinite(axisSpan) || axisSpan <= 0) return null;
    let rel = n;
    if (isScreenExplicit || coordSpace === 'screen') {
      rel = n - axisStart;
    } else if (coordSpace !== 'window' && axisStart > 0 && n >= axisStart && n <= axisStart + axisSpan && n > axisSpan) {
      rel = n - axisStart;
    }
    return Math.max(0, Math.min(1, rel / axisSpan));
  }

  function mapAnnotationPoint(item, viewportEl, transform) {
    const rect = viewportEl?.getBoundingClientRect?.();
    if (!rect || rect.width < 4 || rect.height < 4) return null;
    const src = getVirtualCursorSourceSize();
    const contain = computeContainRect(rect.width, rect.height, src?.width || 0, src?.height || 0);
    if (contain.width < 2 || contain.height < 2) return null;

    const zoom = Number(transform?.zoom) > 0 ? Number(transform.zoom) : 1;
    const panX = Number.isFinite(Number(transform?.panX)) ? Number(transform.panX) : 0;
    const panY = Number.isFinite(Number(transform?.panY)) ? Number(transform.panY) : 0;

    const win = getSelectedWindow();
    const bounds = win?.bounds || state.activeTargetBounds || src || null;
    const bx = Number(bounds?.x || 0);
    const by = Number(bounds?.y || 0);
    const bw = Number(bounds?.width || src?.width || 0);
    const bh = Number(bounds?.height || src?.height || 0);
    const coordSpace = typeof item.coordSpace === 'string' ? item.coordSpace.toLowerCase() : '';
    const isScreen = item.global === true || coordSpace === 'screen';

    const hasNormNum = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
    const nx =
      hasNormNum(item.rx) && Number(item.rx) >= 0 && Number(item.rx) <= 1
        ? Number(item.rx)
        : normalizeAnnotationItemCoord(item.x, bx, bw, coordSpace, isScreen);
    const ny =
      hasNormNum(item.ry) && Number(item.ry) >= 0 && Number(item.ry) <= 1
        ? Number(item.ry)
        : normalizeAnnotationItemCoord(item.y, by, bh, coordSpace, isScreen);
    if (nx === null || ny === null) return null;

    const toPx = (u, v) => {
      const rawX = contain.left + u * contain.width;
      const rawY = contain.top + v * contain.height;
      return {
        x: Math.round((rect.width / 2 + (rawX - rect.width / 2) * zoom + panX) * 10) / 10,
        y: Math.round((rect.height / 2 + (rawY - rect.height / 2) * zoom + panY) * 10) / 10,
      };
    };

    const p0 = toPx(nx, ny);
    let p1 = null;
    if (hasNormNum(item.rw) && hasNormNum(item.rh)) {
      p1 = toPx(Math.min(1, nx + Number(item.rw)), Math.min(1, ny + Number(item.rh)));
    } else if (hasNormNum(item.width) && hasNormNum(item.height) && bw > 0 && bh > 0) {
      p1 = toPx(Math.min(1, nx + Number(item.width) / bw), Math.min(1, ny + Number(item.height) / bh));
    }

    let toPt = null;
    if (hasNormNum(item.toRx) && hasNormNum(item.toRy)) {
      toPt = toPx(Number(item.toRx), Number(item.toRy));
    } else if (hasNormNum(item.toX) && hasNormNum(item.toY)) {
      const tnx = normalizeAnnotationItemCoord(item.toX, bx, bw, coordSpace, isScreen);
      const tny = normalizeAnnotationItemCoord(item.toY, by, bh, coordSpace, isScreen);
      if (tnx !== null && tny !== null) toPt = toPx(tnx, tny);
    }

    return {
      x: p0.x,
      y: p0.y,
      width: p1 ? Math.max(8, p1.x - p0.x) : 0,
      height: p1 ? Math.max(8, p1.y - p0.y) : 0,
      toX: toPt ? toPt.x : null,
      toY: toPt ? toPt.y : null,
    };
  }

  function renderAnnotationsIntoLayer(layerEl, viewportEl, transform) {
    if (!layerEl || !viewportEl) return;
    const items = Array.isArray(state.annotations.items) ? state.annotations.items : [];
    layerEl.innerHTML = '';
    if (items.length === 0) {
      layerEl.classList.add('hidden');
      return;
    }
    layerEl.classList.remove('hidden');

    let svgEl = null;
    const ensureSvg = () => {
      if (svgEl) return svgEl;
      svgEl =
        typeof document.createElementNS === 'function'
          ? document.createElementNS('http://www.w3.org/2000/svg', 'svg')
          : document.createElement('svg');
      svgEl.setAttribute?.('class', 'ann-svg');
      if (svgEl.classList?.add) svgEl.classList.add('ann-svg');
      layerEl.append(svgEl);
      return svgEl;
    };

    for (const item of items.slice(0, 12)) {
      const pt = mapAnnotationPoint(item, viewportEl, transform);
      if (!pt) continue;
      const color = typeof item.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(item.color.trim())
        ? item.color.trim()
        : '#38bdf8';
      const type = String(item.type || 'box').toLowerCase();

      if (type === 'box') {
        const box = document.createElement('div');
        box.className = 'ann-box';
        box.style.left = `${pt.x}px`;
        box.style.top = `${pt.y}px`;
        box.style.width = `${Math.max(16, pt.width || 48)}px`;
        box.style.height = `${Math.max(16, pt.height || 32)}px`;
        box.style.setProperty?.('--ann-color', color);
        layerEl.append(box);
      } else if (type === 'dot') {
        const dot = document.createElement('div');
        dot.className = 'ann-dot';
        dot.style.left = `${pt.x}px`;
        dot.style.top = `${pt.y}px`;
        dot.style.setProperty?.('--ann-color', color);
        layerEl.append(dot);
      } else if (type === 'arrow' && pt.toX !== null && pt.toY !== null) {
        const svg = ensureSvg();
        const line =
          typeof document.createElementNS === 'function'
            ? document.createElementNS('http://www.w3.org/2000/svg', 'line')
            : document.createElement('line');
        line.setAttribute?.('x1', String(pt.x));
        line.setAttribute?.('y1', String(pt.y));
        line.setAttribute?.('x2', String(pt.toX));
        line.setAttribute?.('y2', String(pt.toY));
        line.setAttribute?.('stroke', color);
        line.setAttribute?.('stroke-width', '2.5');
        line.setAttribute?.('stroke-linecap', 'round');
        svg.append(line);
      }

      const labelText = [
        Number.isInteger(Number(item.step)) && Number(item.step) > 0 ? `${item.step}.` : '',
        typeof item.label === 'string' ? item.label.trim() : '',
      ]
        .filter(Boolean)
        .join(' ');
      if (labelText || type === 'label') {
        const bubble = document.createElement('div');
        bubble.className = 'ann-bubble';
        bubble.textContent = labelText || String(item.text || '');
        bubble.style.left = `${Math.max(6, pt.x)}px`;
        bubble.style.top = `${Math.max(6, pt.y - 26)}px`;
        bubble.style.setProperty?.('--ann-color', color);
        layerEl.append(bubble);
      }
    }
  }

  function syncAnnotationsButtons() {
    if (IS_VIEWER) return;
    const count = Array.isArray(state.annotations.items) ? state.annotations.items.length : 0;
    const hasAnn = count > 0;
    if (el.lbClearAnnIcon && !el.lbClearAnnIcon.innerHTML) {
      el.lbClearAnnIcon.innerHTML = getIcon('clearAnnotations');
    }
    if (el.lbClearAnnotations) {
      el.lbClearAnnotations.classList.toggle('hidden', !hasAnn);
      el.lbClearAnnotations.disabled = state.annotationsBusy;
      el.lbClearAnnotations.classList.toggle('is-busy', state.annotationsBusy);
    }
    if (el.lbClearAnnLabel) {
      el.lbClearAnnLabel.textContent = t('coop.annotations.clear');
    }
    if (el.btnClearAnnotations) {
      el.btnClearAnnotations.classList.toggle('hidden', !hasAnn);
      el.btnClearAnnotations.disabled = state.annotationsBusy;
      el.btnClearAnnotations.classList.toggle('is-busy', state.annotationsBusy);
      el.btnClearAnnotations.textContent = t('coop.annotations.clear');
    }
  }

  function repositionAnnotationsOverlay() {
    if (IS_VIEWER) return;
    const annMatchesSelected =
      !state.annotations.pid ||
      !state.selected?.pid ||
      (Number(state.annotations.pid) === Number(state.selected.pid) &&
        (!state.annotations.windowId ||
          !state.selected.windowId ||
          Number(state.annotations.windowId) === Number(state.selected.windowId)));
    if (annMatchesSelected && state.expanded && el.lbAnnotationsLayer && el.lbViewport) {
      const tf = typeof viewport.getTransform === 'function' ? viewport.getTransform() : { zoom: 1, panX: 0, panY: 0 };
      renderAnnotationsIntoLayer(el.lbAnnotationsLayer, el.lbViewport, tf);
    } else if (el.lbAnnotationsLayer) {
      el.lbAnnotationsLayer.innerHTML = '';
      el.lbAnnotationsLayer.classList.add('hidden');
    }
    if (annMatchesSelected && !state.expanded && state.previewOpen && el.stageAnnotationsLayer && el.stageWrap) {
      renderAnnotationsIntoLayer(el.stageAnnotationsLayer, el.stageWrap, { zoom: 1, panX: 0, panY: 0 });
    } else if (el.stageAnnotationsLayer) {
      el.stageAnnotationsLayer.innerHTML = '';
      el.stageAnnotationsLayer.classList.add('hidden');
    }
  }

  function applyAnnotationsState(raw) {
    if (IS_VIEWER) return;
    clearTimeout(annotationsExpiryTimer);
    annotationsExpiryTimer = null;
    if (!raw || raw.action === 'clear' || raw.cleared === true) {
      state.annotations = { items: [], pid: null, windowId: null, expiresAt: 0 };
      syncAnnotationsButtons();
      repositionAnnotationsOverlay();
      return;
    }
    const items = Array.isArray(raw)
      ? raw
      : Array.isArray(raw.annotations)
        ? raw.annotations
        : Array.isArray(raw.items)
          ? raw.items
          : [];
    const expiresAt = Number(raw.expiresAt || 0);
    state.annotations = {
      items: items.slice(0, 12),
      pid: Number(raw.pid || 0) || null,
      windowId: Number(raw.windowId || 0) || null,
      expiresAt,
    };
    if (state.annotations.items.length > 0 && expiresAt > Date.now() && !unloaded) {
      const ttl = Math.max(200, Math.min(65_000, expiresAt - Date.now() + 80));
      annotationsExpiryTimer = setTimeout(() => {
        annotationsExpiryTimer = null;
        state.annotations = { items: [], pid: null, windowId: null, expiresAt: 0 };
        syncAnnotationsButtons();
        repositionAnnotationsOverlay();
      }, ttl);
    }
    syncAnnotationsButtons();
    repositionAnnotationsOverlay();
  }

  async function clearAnnotationsRemote() {
    if (IS_VIEWER || state.annotationsBusy) return;
    state.annotationsBusy = true;
    syncAnnotationsButtons();
    try {
      const res = await apiFetch('/api/annotate', {
        method: 'POST',
        body: JSON.stringify({ action: 'clear' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.ok === false) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      applyAnnotationsState(null);
      showToast(t('coop.annotations.cleared'));
    } catch (err) {
      showToast(t('coop.annotations.clear_fail', { err: err?.message || 'failed' }), { isError: true });
    } finally {
      state.annotationsBusy = false;
      syncAnnotationsButtons();
    }
  }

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

  function parseSseData(ev) {
    if (!ev || ev.data === undefined || ev.data === null || ev.data === '') return null;
    if (typeof ev.data === 'object') return ev.data;
    try {
      return JSON.parse(String(ev.data));
    } catch {
      return null;
    }
  }

  async function loadFullActivityTimeline() {
    if (IS_VIEWER || unloaded || !state.activityOpen) return;
    const reqConv = activeConversationId;
    try {
      const qs = new URLSearchParams({ limit: '40' });
      if (reqConv) qs.set('conversationId', reqConv);
      const res = await apiFetch(`/api/activity?${qs.toString()}`);
      if (!res?.ok || typeof res.json !== 'function') return;
      const data = await res.json().catch(() => null);
      if (unloaded || !state.activityOpen || activeConversationId !== reqConv) return;
      if (data?.ok !== false && Array.isArray(data?.items)) {
        state.recentActivity = data.items.slice(0, 40);
        state.activityFullLoaded = true;
        renderActivityTimeline();
      }
    } catch {
      // Graceful fallback: keep existing state.recentActivity.
    }
  }

  function handleSseActivity(payload) {
    if (!payload || typeof payload !== 'object') return;
    if (payload.cleared === true) {
      state.recentActivity = [];
      state.activityFullLoaded = false;
      state.previewFilmstripId = '';
      renderActivityTimeline();
      return;
    }
    if (Array.isArray(payload.recentActivity)) {
      state.recentActivity = payload.recentActivity;
      renderActivityTimeline();
      return;
    }
    if (Array.isArray(payload.items)) {
      state.recentActivity = payload.items;
      renderActivityTimeline();
      return;
    }
    const entry = payload.entry || payload.activity || (payload.tool || payload.id ? payload : null);
    if (!entry) return;
    const list = Array.isArray(state.recentActivity) ? [...state.recentActivity] : [];
    const entryId = entry.id !== undefined && entry.id !== null ? String(entry.id) : '';
    const existingIdx = entryId ? list.findIndex((x) => String(x?.id || '') === entryId) : -1;
    if (existingIdx >= 0) {
      list[existingIdx] = { ...list[existingIdx], ...entry };
    } else {
      list.unshift(entry);
      const maxItems = state.activityOpen ? 40 : 16;
      if (list.length > maxItems) list.length = maxItems;
    }
    state.recentActivity = list;
    renderActivityTimeline();
  }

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

  function triggerBlobDownload(blob, filename) {
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
    const tid = setTimeout(() => {
      blobRevokeTimers.delete(tid);
      URL.revokeObjectURL(blobUrl);
    }, 5_000);
    blobRevokeTimers.set(tid, blobUrl);
  }

  async function copySnapshotToClipboard() {
    if (state.snapshotBusy) return;
    if (!state.selected && !viewport.hasFrame) {
      showToast(t('aux.toast.snap_none'));
      return;
    }
    state.snapshotBusy = true;
    try {
      // On macOS Admin Aux Pane (non-paused), copy lossless PNG natively via Sidecar clipboard bridge.
      if (!IS_VIEWER && BOOT.platform === 'darwin' && !state.paused && state.selected) {
        try {
          const res = await apiFetch('/api/snapshot/copy', {
            method: 'POST',
            body: JSON.stringify({
              pid: state.selected.pid,
              windowId: state.selected.windowId,
              dim: state.expandedDim,
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (res.ok && data?.ok) {
            showToast(t('aux.toast.copy_snap_ok'));
            return;
          }
        } catch {
          // Fall back to browser ClipboardItem API below.
        }
      }

      let pngBlob = null;
      if (state.paused && viewport.hasFrame) {
        pngBlob = await viewport.exportPngBlob();
      } else if (state.selected) {
        const { pid, windowId } = state.selected;
        try {
          const res = await apiFetch(
            `/api/frame?pid=${pid}&window_id=${windowId}&dim=${state.expandedDim}&format=png&nocache=1`,
          );
          if (res.ok) pngBlob = await res.blob();
        } catch {
          // Fall back to current viewport frame if available.
        }
      }
      if (!pngBlob) pngBlob = await viewport.exportPngBlob();
      const ok = await SHARED.copyPngBlobToBrowserClipboard(pngBlob);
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
          triggerBlobDownload(frozenBlob, filename);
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
            triggerBlobDownload(blob, filename);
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
      triggerBlobDownload(fallbackBlob, filename);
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
      el.btnOpenGallery?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openRecordingGallery();
      });
      el.btnGalleryClose?.addEventListener('click', closeRecordingGallery);
      el.galleryModal?.addEventListener('click', (ev) => {
        if (ev.target === el.galleryModal) closeRecordingGallery();
      });
      el.btnGalleryReveal?.addEventListener('click', () => {
        if (state.selectedRecordingPath) void revealRecordingInFinder(state.selectedRecordingPath);
      });
      el.btnGalleryDelete?.addEventListener('click', () => void handleGalleryDeleteClick());

      el.btnMissionControl?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        state.missionOpen = !state.missionOpen;
        state.lastMissionSignature = '';
        renderMissionControl();
      });
      document.addEventListener('click', (ev) => {
        if (state.missionOpen && el.missionWrap && !el.missionWrap.contains?.(ev.target)) {
          state.missionOpen = false;
          renderMissionControl();
        }
      });

      el.btnReplayTimeline?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void replayTimeline();
      });
      el.btnSaveMacro?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openSaveMacroBar();
      });
      el.btnSaveMacroConfirm?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void confirmSaveMacro();
      });
      el.btnSaveMacroCancel?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        closeSaveMacroBar();
      });
      el.saveMacroName?.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          void confirmSaveMacro();
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          closeSaveMacroBar();
        }
      });

      const toggleMacros = () => {
        state.macrosOpen = !state.macrosOpen;
        if (!state.macrosOpen) {
          disarmMacroDelete({ rerender: false });
          state.macroPromptId = '';
        } else if (!state.macrosLoaded) {
          void loadMacros();
        }
        state.lastMacrosSignature = '';
        renderMacrosPanel();
      };
      el.macrosHead?.addEventListener('click', (ev) => {
        if (ev.target.closest('button')) return;
        toggleMacros();
      });
      el.macrosHead?.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          toggleMacros();
        }
      });

      el.btnExportSteps?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void exportActivity('run_steps');
      });
      el.btnExportScript?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void exportActivity('cua_script');
      });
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

      el.btnClearAnnotations?.addEventListener('click', () => void clearAnnotationsRemote());
      el.lbClearAnnotations?.addEventListener('click', () => void clearAnnotationsRemote());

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

    const toggleActivity = () => {
      state.activityOpen = !state.activityOpen;
      state.lastActivitySignature = '';
      renderActivityTimeline();
      if (state.activityOpen && !IS_VIEWER) {
        void loadFullActivityTimeline();
      } else if (!state.activityOpen) {
        state.activityFullLoaded = false;
      }
    };
    el.activityHead?.addEventListener('click', (ev) => {
      if (ev.target.closest('button')) return;
      toggleActivity();
    });
    el.activityHead?.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        toggleActivity();
      }
    });
    el.btnActivityClear?.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      try {
        const res = await apiFetch('/api/activity/clear', { method: 'POST', body: '{}' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        state.recentActivity = [];
        state.activityOpen = false;
        state.activityFullLoaded = false;
        state.previewFilmstripId = '';
        state.lastFilmstripSignature = '';
        state.lastActivitySignature = '';
        renderActivityTimeline();
        showToast(t('aux.toast.activity_cleared'));
      } catch (err) {
        showToast(err?.message || 'failed', { isError: true });
      }
    });

    if (!IS_VIEWER) {
      const toggleSessions = () => {
        state.sessionsOpen = !state.sessionsOpen;
        if (!state.sessionsOpen) disarmSessionRevoke({ rerender: false });
        state.lastSessionsSignature = '';
        renderSessionsPanel();
      };
      el.sessionsHead?.addEventListener('click', (ev) => {
        if (ev.target.closest('button')) return;
        toggleSessions();
      });
      el.sessionsHead?.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          toggleSessions();
        }
      });
    }

    const debouncedFilter = SHARED.debounce((val) => {
      state.windowFilter = val;
      renderWindowList();
    }, 60);
    el.windowFilter?.addEventListener('input', (ev) => {
      debouncedFilter(ev.target.value || '');
    });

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

    if (!IS_VIEWER && el.lbViewport) {
      el.lbViewport.addEventListener('pointermove', (ev) => {
        if (!xrayPointerDown) return;
        if (xrayPointerDown.pointerId !== undefined && ev.pointerId !== undefined && ev.pointerId !== xrayPointerDown.pointerId) {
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
        if (xrayPointerDown.pointerId !== undefined && ev.pointerId !== undefined && ev.pointerId !== xrayPointerDown.pointerId) {
          return;
        }
        xrayPointerDown = null;
        lastXrayPointerOutcome = null;
      });
    }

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
      clearTimeout(annotationsExpiryTimer);
      annotationsExpiryTimer = null;
      clearTimeout(takeoverClickTimer);
      takeoverClickTimer = null;
      clearTimeout(takeoverWheelTimer);
      takeoverWheelTimer = null;
      pendingTakeoverWheel = null;
      lbTakeoverDragTracker?.destroy?.();
      lbTakeoverDragTracker = null;
      clearXrayOverlay({ disable: true });
      clearTimeout(pollTimer);
      pollTimer = null;
      clearTimeout(stateHintTimer);
      stateHintTimer = null;
      clearTimeout(toastTimer);
      toastTimer = null;
      clearTimeout(activityFocusTimer);
      activityFocusTimer = null;
      for (const [tid, blobUrl] of blobRevokeTimers.entries()) {
        clearTimeout(tid);
        try {
          URL.revokeObjectURL(blobUrl);
        } catch {
          // Ignore revoke errors during unload.
        }
      }
      blobRevokeTimers.clear();
      clearTimeout(state.revokeTimer);
      clearTimeout(state.sessionRevokeTimer);
      clearTimeout(state.macroDeleteTimer);
      clearTimeout(state.recordingDeleteTimer);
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

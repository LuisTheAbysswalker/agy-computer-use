// Frontend shell & orchestrator for AGY Computer Use Aux Pane & Standalone HD Viewer (`src/sidecar/ui/app.js`).
// Classic IIFE (zero ES module syntax) for Antigravity `plugin://`, WKWebView, and Chromium.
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
    'aux.lb_hd_crop': 'HD Crop',
    'aux.lb_hd_crop_tip': 'Load native HD pre-resize region crop for current viewport',
    'aux.lb_hd_crop_active': 'Native HD crop active',
    'aux.lb_hd_crop_fail': 'HD crop failed: {err}',
    'aux.act_browser_isolated': 'Isolated',
    'aux.act_browser_steps': '{n} steps',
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
    lastFrameWidth: 0,
    lastFrameHeight: 0,
    lastFrameOriginalWidth: 0,
    lastFrameOriginalHeight: 0,
    hdCropActive: false,
    hdCropBusy: false,
    hdCropReqSeq: 0,
    hdCropTargetKey: '',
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
    sseBackoffMs: 1000,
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
    btnLbHdCrop: document.getElementById('btn-lb-hd-crop'),
    lbHdCropLabel: document.getElementById('lb-hd-crop-label'),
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

  let hdCropBitmap = null;
  let hdCropNormRect = null;
  let hdCropRepaintRafId = 0;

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
      syncHdCropUI();
      if (state.hdCropActive && hdCropBitmap) {
        scheduleHdCropRepaint();
      }
    },
  });

  let recDurationTimer = null;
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
    if (resetSeq) {
      state.pipCursorTarget = null;
      state.lastFrameWidth = 0;
      state.lastFrameHeight = 0;
      state.lastFrameOriginalWidth = 0;
      state.lastFrameOriginalHeight = 0;
      clearHdCrop({ resumeStream: false });
    }
    stageCursorOverlay?.hide({ resetSeq });
    lbCursorOverlay?.hide({ resetSeq });
  }

  function cancelHdCropRepaint() {
    if (hdCropRepaintRafId) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(hdCropRepaintRafId);
      }
      hdCropRepaintRafId = 0;
    }
  }

  function computeHdCropRect() {
    if (!el.lbViewport) return null;
    const rect = el.lbViewport.getBoundingClientRect?.();
    if (!rect || !Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width < 4 || rect.height < 4) {
      return null;
    }
    const win = getSelectedWindow();
    const baseW = Number(
      state.lastFrameOriginalWidth > 16
        ? state.lastFrameOriginalWidth
        : win?.bounds?.width > 16
          ? win.bounds.width
          : state.activeTargetBounds?.width > 16
            ? state.activeTargetBounds.width
            : state.lastFrameWidth > 16
              ? state.lastFrameWidth
              : state.frameSize?.width || 0,
    );
    const baseH = Number(
      state.lastFrameOriginalHeight > 16
        ? state.lastFrameOriginalHeight
        : win?.bounds?.height > 16
          ? win.bounds.height
          : state.activeTargetBounds?.height > 16
            ? state.activeTargetBounds.height
            : state.lastFrameHeight > 16
              ? state.lastFrameHeight
              : state.frameSize?.height || 0,
    );
    if (!Number.isFinite(baseW) || !Number.isFinite(baseH) || baseW < 16 || baseH < 16) {
      return null;
    }

    const origW = Math.round(baseW);
    const origH = Math.round(baseH);
    const boxW = Number(rect.width);
    const boxH = Number(rect.height);
    const contain = SHARED.computeContainRect(boxW, boxH, origW, origH);
    if (contain.width < 2 || contain.height < 2) return null;

    const tf = typeof viewport.getTransform === 'function' ? viewport.getTransform() : { zoom: 1, panX: 0, panY: 0 };
    const zoomRaw = Number(tf?.zoom);
    const zoom = Number.isFinite(zoomRaw) && zoomRaw > 0 ? zoomRaw : 1;
    const panX = Number.isFinite(Number(tf?.panX)) ? Number(tf.panX) : 0;
    const panY = Number.isFinite(Number(tf?.panY)) ? Number(tf.panY) : 0;

    const rawLeft = boxW / 2 + (0 - boxW / 2 - panX) / zoom;
    const rawRight = boxW / 2 + (boxW - boxW / 2 - panX) / zoom;
    const rawTop = boxH / 2 + (0 - boxH / 2 - panY) / zoom;
    const rawBottom = boxH / 2 + (boxH - boxH / 2 - panY) / zoom;

    const nx0 = Math.max(0, Math.min(1, (rawLeft - contain.left) / contain.width));
    const nx1 = Math.max(0, Math.min(1, (rawRight - contain.left) / contain.width));
    const ny0 = Math.max(0, Math.min(1, (rawTop - contain.top) / contain.height));
    const ny1 = Math.max(0, Math.min(1, (rawBottom - contain.top) / contain.height));

    let x = Math.round(nx0 * origW);
    let y = Math.round(ny0 * origH);
    let width = Math.round((nx1 - nx0) * origW);
    let height = Math.round((ny1 - ny0) * origH);

    if (width < 16) width = Math.min(origW, 16);
    if (height < 16) height = Math.min(origH, 16);
    x = Math.max(0, Math.min(origW - width, x));
    y = Math.max(0, Math.min(origH - height, y));
    width = Math.max(16, Math.min(origW - x, width));
    height = Math.max(16, Math.min(origH - y, height));

    return {
      x,
      y,
      width,
      height,
      origW,
      origH,
      u0: x / origW,
      v0: y / origH,
      u1: (x + width) / origW,
      v1: (y + height) / origH,
    };
  }

  function drawHdCropToCanvas({ clear = true } = {}) {
    if (!state.hdCropActive || !hdCropBitmap || !el.lbCanvas) return;
    const canvasRect = el.lbCanvas.getBoundingClientRect?.();
    const vpRect = el.lbViewport?.getBoundingClientRect?.();
    const rect =
      canvasRect && Number.isFinite(canvasRect.width) && canvasRect.width >= 2 && canvasRect.height >= 2
        ? canvasRect
        : vpRect;
    if (!rect || !Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width < 2 || rect.height < 2) {
      return;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.round(rect.width * dpr);
    const targetH = Math.round(rect.height * dpr);
    if (el.lbCanvas.width !== targetW || el.lbCanvas.height !== targetH) {
      el.lbCanvas.width = targetW;
      el.lbCanvas.height = targetH;
    }
    const ctx = el.lbCanvas.getContext?.('2d');
    if (!ctx) return;

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (clear) {
      ctx.clearRect(0, 0, targetW, targetH);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    if (hdCropNormRect) {
      const boxW = Number(rect.width);
      const boxH = Number(rect.height);
      const srcW = hdCropNormRect.baseW || hdCropBitmap.width;
      const srcH = hdCropNormRect.baseH || hdCropBitmap.height;
      const contain = SHARED.computeContainRect(boxW, boxH, srcW, srcH);
      const tf = typeof viewport.getTransform === 'function' ? viewport.getTransform() : { zoom: 1, panX: 0, panY: 0 };
      const zoomRaw = Number(tf?.zoom);
      const zoom = Number.isFinite(zoomRaw) && zoomRaw > 0 ? zoomRaw : 1;
      const panX = Number.isFinite(Number(tf?.panX)) ? Number(tf.panX) : 0;
      const panY = Number.isFinite(Number(tf?.panY)) ? Number(tf.panY) : 0;

      const drawW = contain.width * zoom;
      const drawH = contain.height * zoom;
      const originX = (boxW - drawW) / 2 + panX;
      const originY = (boxH - drawH) / 2 + panY;

      const dx = (originX + hdCropNormRect.u0 * drawW) * dpr;
      const dy = (originY + hdCropNormRect.v0 * drawH) * dpr;
      const dw = (hdCropNormRect.u1 - hdCropNormRect.u0) * drawW * dpr;
      const dh = (hdCropNormRect.v1 - hdCropNormRect.v0) * drawH * dpr;
      if (dw >= 1 && dh >= 1) {
        ctx.drawImage(hdCropBitmap, dx, dy, dw, dh);
      }
    } else {
      const baseScale = Math.min(targetW / hdCropBitmap.width, targetH / hdCropBitmap.height);
      const dw = hdCropBitmap.width * baseScale;
      const dh = hdCropBitmap.height * baseScale;
      ctx.drawImage(hdCropBitmap, (targetW - dw) / 2, (targetH - dh) / 2, dw, dh);
    }
    ctx.restore();
  }

  function scheduleHdCropRepaint() {
    if (!state.hdCropActive || !hdCropBitmap || unloaded) return;
    cancelHdCropRepaint();
    const run = () => {
      hdCropRepaintRafId = 0;
      if (state.hdCropActive && hdCropBitmap && !unloaded) {
        drawHdCropToCanvas({ clear: false });
      }
    };
    Promise.resolve().then(() => {
      if (!state.hdCropActive || !hdCropBitmap || unloaded) return;
      if (typeof requestAnimationFrame === 'function') {
        hdCropRepaintRafId = requestAnimationFrame(run);
      } else {
        run();
      }
    });
  }

  function clearHdCrop({ resumeStream = false } = {}) {
    const wasActive = Boolean(state.hdCropActive || state.hdCropBusy || hdCropBitmap);
    state.hdCropReqSeq += 1;
    state.hdCropActive = false;
    state.hdCropBusy = false;
    state.hdCropTargetKey = '';
    cancelHdCropRepaint();
    if (hdCropBitmap) {
      hdCropBitmap.close?.();
      hdCropBitmap = null;
    }
    hdCropNormRect = null;
    if (el.btnLbHdCrop) {
      const tf = typeof viewport.getTransform === 'function' ? viewport.getTransform() : { zoom: 1, panX: 0, panY: 0 };
      const isOpen = Boolean(state.expanded || IS_VIEWER);
      const show = Boolean(isOpen && Number(tf?.zoom || 1) >= 1.5);
      el.btnLbHdCrop.classList.toggle('hidden', !show);
      el.btnLbHdCrop.classList.remove('active', 'is-busy');
      el.btnLbHdCrop.disabled = !Boolean(state.selected?.pid && state.selected?.windowId);
      el.btnLbHdCrop.setAttribute('aria-pressed', 'false');
    }
    if (wasActive) {
      state.lastEtag = '';
      if (state.expanded || IS_VIEWER) {
        viewport.scheduleRender();
      }
      if (resumeStream && !state.paused && (IS_VIEWER || state.previewOpen || state.expanded)) {
        scheduleNextFrame(10);
      }
    }
  }

  function syncHdCropUI() {
    if (!el.btnLbHdCrop) return;
    const tf = typeof viewport.getTransform === 'function' ? viewport.getTransform() : { zoom: 1, panX: 0, panY: 0 };
    const zoom = Number(tf?.zoom || 1);
    const isOpen = Boolean(state.expanded || IS_VIEWER);
    const hasTarget = Boolean(state.selected?.pid && state.selected?.windowId);
    const curTargetKey = hasTarget ? `${state.selected.pid}:${state.selected.windowId}` : '';

    if (
      state.hdCropActive &&
      (!isOpen || zoom < 1.5 || !hasTarget || (state.hdCropTargetKey && curTargetKey !== state.hdCropTargetKey))
    ) {
      clearHdCrop({ resumeStream: isOpen && hasTarget });
      return;
    }

    const show = Boolean(isOpen && zoom >= 1.5);
    el.btnLbHdCrop.classList.toggle('hidden', !show);
    el.btnLbHdCrop.classList.toggle('active', Boolean(state.hdCropActive));
    el.btnLbHdCrop.classList.toggle('is-busy', Boolean(state.hdCropBusy));
    el.btnLbHdCrop.disabled = Boolean(state.hdCropBusy || !hasTarget);
    el.btnLbHdCrop.setAttribute('aria-pressed', state.hdCropActive ? 'true' : 'false');
    el.btnLbHdCrop.title = t('aux.lb_hd_crop_tip');
    if (el.lbHdCropLabel) {
      el.lbHdCropLabel.textContent = t('aux.lb_hd_crop');
    }
  }

  async function toggleHdCrop() {
    if (state.hdCropBusy) return;
    if (state.hdCropActive) {
      clearHdCrop({ resumeStream: true });
      return;
    }
    if (!state.selected?.pid || !state.selected?.windowId) {
      showToast(t('aux.lb_hd_crop_fail', { err: t('aux.stage_no_window') }), { isError: true });
      return;
    }
    const crop = computeHdCropRect();
    if (!crop) {
      showToast(t('aux.lb_hd_crop_fail', { err: 'invalid_region' }), { isError: true });
      return;
    }

    const { pid, windowId } = state.selected;
    const reqSeq = ++state.hdCropReqSeq;
    state.hdCropActive = true;
    state.hdCropBusy = true;
    state.hdCropTargetKey = `${pid}:${windowId}`;
    syncHdCropUI();

    try {
      const url = `/api/frame?pid=${pid}&window_id=${windowId}&dim=1600&format=png&nocache=1&region=${crop.x},${crop.y},${crop.width},${crop.height}`;
      const res = await apiFetch(url);
      if (reqSeq !== state.hdCropReqSeq || !state.hdCropActive || unloaded) return;
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson?.error || `HTTP ${res.status}`);
      }
      const blob = await res.blob();
      if (reqSeq !== state.hdCropReqSeq || !state.hdCropActive || unloaded) return;
      const bitmap = await createImageBitmap(blob);
      if (reqSeq !== state.hdCropReqSeq || !state.hdCropActive || unloaded) {
        bitmap.close?.();
        return;
      }
      if (hdCropBitmap) {
        hdCropBitmap.close?.();
      }
      hdCropBitmap = bitmap;
      hdCropNormRect = {
        u0: crop.u0,
        v0: crop.v0,
        u1: crop.u1,
        v1: crop.v1,
        baseW: crop.origW,
        baseH: crop.origH,
      };
      state.hdCropBusy = false;
      stopFrameLoop();
      drawHdCropToCanvas({ clear: true });
      if (el.stageEmpty) el.stageEmpty.classList.add('hidden');
      syncHdCropUI();
      showToast(t('aux.lb_hd_crop_active'));
    } catch (err) {
      if (reqSeq !== state.hdCropReqSeq || unloaded) return;
      clearHdCrop({ resumeStream: true });
      showToast(t('aux.lb_hd_crop_fail', { err: err?.message || 'failed' }), { isError: true });
    }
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
        streamCtrl.setLastSurfacedRecError('');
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
      streamCtrl.setLastSurfacedRecError(`${state.recording.startedAt || 0}:${errMsg}`);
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
    syncHdCropUI();
    syncSseIndicator();
    renderMissionControl();
  }

  // Viewer-safe fallbacks when Admin-only `app-windows.js` is not loaded (e.g. `viewer.html`).
  function renderOnboardingPanelFallback(kind, message) {
    let title = t('aux.onboard.err_title');
    let desc = message || '';
    const isWin = BOOT.platform === 'win32';
    if (kind === 'binary_missing') {
      title = t('aux.onboard.missing_title');
      desc = isWin ? t('aux.onboard.missing_desc_win') : t('aux.onboard.missing_desc');
    } else if (kind === 'permissions_needed') {
      title = t('aux.onboard.perm_title');
      desc = t('aux.onboard.perm_desc');
    } else {
      desc = message || t('aux.onboard.err_desc');
    }
    if (el.stageEmptyText) el.stageEmptyText.textContent = `${title}: ${desc}`;
    if (el.stageEmpty && (!viewport.hasFrame || kind === 'binary_missing' || kind === 'permissions_needed')) {
      el.stageEmpty.classList.remove('hidden');
    }
    if (el.captionMeta) el.captionMeta.textContent = title;
  }

  function hideOnboardingPanelFallback() {
    if (el.statePanel) el.statePanel.classList.add('hidden');
  }

  function renderWindowOptionsFallback() {
    if (!el.windowSelect) return;
    const selectedKey = state.selected ? `${state.selected.pid}:${state.selected.windowId}` : '';
    const langKey = I18N?.lang || 'zh-CN';
    const winSig = state.windows
      .map((w) => `${w.pid}:${w.windowId}:${w.inVirtualDisplay ? 1 : 0}:${w.appName}:${w.title}`)
      .join('|');
    const signature = `${langKey}|${state.autoFollow ? 'A' : 'M'}|${selectedKey}|${winSig}`;
    if (signature === state.lastOptionsSignature) {
      state.pendingOptionsRefresh = false;
      if (selectedKey && el.windowSelect.value !== selectedKey) el.windowSelect.value = selectedKey;
      return;
    }
    if (document.activeElement === el.windowSelect) {
      state.pendingOptionsRefresh = true;
      return;
    }
    state.pendingOptionsRefresh = false;
    state.lastOptionsSignature = signature;
    el.windowSelect.innerHTML = '';
    if (state.windows.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = t('aux.no_windows_opt');
      el.windowSelect.append(opt);
      return;
    }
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
    appendGroup(t('aux.group_vdisp'), state.windows.filter((w) => w.inVirtualDisplay));
    appendGroup(t('aux.group_normal'), state.windows.filter((w) => !w.inVirtualDisplay));
    if (selectedKey) el.windowSelect.value = selectedKey;
  }

  const NOOP = () => {};
  const makeStub = (names, overrides = {}) => ({
    ...Object.fromEntries(names.map((n) => [n, NOOP])),
    ...overrides,
  });

  const baseDeps = {
    state,
    el,
    isViewer: IS_VIEWER,
    isUnloaded: () => unloaded,
    apiFetch,
    shared: SHARED,
    t,
    showToast,
  };

  const xrayCtrl =
    typeof window.AgyCuAppXray?.createXrayController === 'function'
      ? window.AgyCuAppXray.createXrayController({
          ...baseDeps,
          viewport,
          coopClient: COOP_CLIENT,
          getIcon,
          getSelectedWindow,
          getVirtualCursorSourceSize,
          setTakeoverMode: (...args) => coopUiCtrl.setTakeoverMode(...args),
          applyCoopState: (...args) => coopUiCtrl.applyCoopState(...args),
          scheduleNextFrame: (...args) => streamCtrl.scheduleNextFrame(...args),
        })
      : makeStub(['syncXrayUI', 'clearXrayOverlay', 'repositionXrayOverlay', 'renderXrayBoxes', 'fetchXrayElements', 'toggleXray', 'wireEvents', 'destroy']);

  const annotationsCtrl =
    typeof window.AgyCuAppAnnotations?.createAnnotationsController === 'function'
      ? window.AgyCuAppAnnotations.createAnnotationsController({
          ...baseDeps,
          viewport,
          getIcon,
          getSelectedWindow,
          getVirtualCursorSourceSize,
        })
      : makeStub(['syncAnnotationsButtons', 'repositionAnnotationsOverlay', 'applyAnnotationsState', 'clearAnnotationsRemote', 'wireEvents', 'destroy']);

  const activityCtrl =
    !IS_VIEWER && typeof window.AgyCuAppActivity?.createActivityController === 'function'
      ? window.AgyCuAppActivity.createActivityController({
          ...baseDeps,
          token: TOKEN,
          i18n: I18N,
          icons: ICONS,
          getConversationId: () => activeConversationId,
          selectWindowForInlinePreview: (...args) => windowsCtrl.selectWindowForInlinePreview(...args),
        })
      : makeStub(['syncExportButtonsUI', 'renderMissionControl', 'exportActivity', 'focusActivityRow', 'renderFilmstripPreview', 'renderActivityFilmstrip', 'renderActivityTimeline', 'loadFullActivityTimeline', 'handleSseActivity', 'wireEvents', 'destroy']);

  const windowsCtrl =
    !IS_VIEWER && typeof window.AgyCuAppWindows?.createWindowsController === 'function'
      ? window.AgyCuAppWindows.createWindowsController({
          ...baseDeps,
          platform: BOOT.platform,
          i18n: I18N,
          icons: ICONS,
          viewport,
          getSelectedWindow,
          hideAllVirtualCursors,
          setTakeoverMode: (...args) => coopUiCtrl.setTakeoverMode(...args),
          clearXrayOverlay: (...args) => xrayCtrl.clearXrayOverlay(...args),
          syncControlsUI,
          syncVirtualCursors,
          scheduleNextFrame: (...args) => streamCtrl.scheduleNextFrame(...args),
          openWindowInPip,
          triggerPopout,
          pollState: (...args) => streamCtrl.pollState(...args),
        })
      : makeStub(
          ['computeWindowOptionsSignature', 'selectWindowForInlinePreview', 'focusWindow', 'moveWindowToVirtualDisplay', 'moveWindowToMainDisplay', 'disarmSessionRevoke', 'renderSessionsPanel', 'renderWindowList', 'wireEvents', 'destroy'],
          {
            renderOnboardingPanel: renderOnboardingPanelFallback,
            hideOnboardingPanel: hideOnboardingPanelFallback,
            renderWindowOptions: renderWindowOptionsFallback,
          },
        );

  const coopUiCtrl =
    !IS_VIEWER && typeof window.AgyCuAppCoop?.createCoopUiController === 'function'
      ? window.AgyCuAppCoop.createCoopUiController({
          ...baseDeps,
          viewport,
          coopClient: COOP_CLIENT,
          getConversationId: () => activeConversationId,
          getIcon,
          getSelectedWindow,
          getVirtualCursorSourceSize,
          applyAnnotationsState: (...args) => annotationsCtrl.applyAnnotationsState(...args),
          renderMissionControl: (...args) => activityCtrl.renderMissionControl(...args),
          selectWindowForInlinePreview: (...args) => windowsCtrl.selectWindowForInlinePreview(...args),
          syncControlsUI,
          openLightbox,
          clearXrayOverlay: (...args) => xrayCtrl.clearXrayOverlay(...args),
          syncXrayUI: (...args) => xrayCtrl.syncXrayUI(...args),
          fetchXrayElements: (...args) => xrayCtrl.fetchXrayElements(...args),
          scheduleNextFrame: (...args) => streamCtrl.scheduleNextFrame(...args),
        })
      : makeStub(
          ['updateGuardrailCountdown', 'syncOverLightboxLayout', 'syncGuardrailUI', 'syncAgentPauseUI', 'syncGuidedStepUI', 'syncWatchdogUI', 'syncHandbackUI', 'applyCoopState', 'resolveGuidedStep', 'dismissWatchdogAlert', 'triggerWatchdogTakeover', 'handBackToAgent', 'applyGuardrailEvent', 'resolveGuardrailDecision', 'pauseAgentExecution', 'resumeAgentExecution', 'syncTakeoverUI', 'triggerLbTakeoverRipple', 'mapLightboxClientPoint', 'wireEvents', 'destroy'],
          { setTakeoverMode: () => false, sendTakeoverInput: async () => false },
        );

  const macrosCtrl =
    !IS_VIEWER && typeof window.AgyCuAppMacros?.createMacrosController === 'function'
      ? window.AgyCuAppMacros.createMacrosController({
          ...baseDeps,
          getConversationId: () => activeConversationId,
          getLang: () => I18N?.lang || 'zh-CN',
          getSelectedWindow,
          syncExportButtonsUI: () => activityCtrl.syncExportButtonsUI(),
          scheduleNextFrame: (...args) => streamCtrl.scheduleNextFrame(...args),
        })
      : makeStub(['replayTimeline', 'openSaveMacroBar', 'closeSaveMacroBar', 'confirmSaveMacro', 'loadMacros', 'disarmMacroDelete', 'runSavedMacro', 'handleMacroDeleteClick', 'renderMacrosPanel', 'wireEvents', 'destroy']);

  const recordingsCtrl =
    !IS_VIEWER && typeof window.AgyCuAppRecordings?.createRecordingsController === 'function'
      ? window.AgyCuAppRecordings.createRecordingsController({
          ...baseDeps,
          platform: BOOT.platform,
          token: TOKEN,
          getLang: () => I18N?.lang || 'zh-CN',
          revealRecordingInFinder,
        })
      : makeStub(['buildRecordingStreamUrl', 'formatFileSizeKb', 'disarmRecordingDelete', 'selectRecording', 'renderRecordingGalleryList', 'loadRecordings', 'openRecordingGallery', 'closeRecordingGallery', 'handleGalleryDeleteClick', 'wireEvents', 'destroy']);

  const streamCtrl =
    typeof window.AgyCuAppStream?.createStreamController === 'function'
      ? window.AgyCuAppStream.createStreamController({
          ...baseDeps,
          isPluginScheme: IS_PLUGIN_SCHEME,
          token: TOKEN,
          hudMeter,
          viewport,
          coopClient: COOP_CLIENT,
          i18n: I18N,
          getConversationId: () => activeConversationId,
          setPill,
          getSelectedWindow,
          hideAllVirtualCursors,
          repositionActiveVirtualCursor,
          syncVirtualCursors,
          applyRecordingState,
          syncRecordingUI,
          renderOnboardingPanel: (...args) => windowsCtrl.renderOnboardingPanel(...args),
          hideOnboardingPanel: (...args) => windowsCtrl.hideOnboardingPanel(...args),
          renderWindowOptions: (...args) => windowsCtrl.renderWindowOptions(...args),
          renderWindowList: (...args) => windowsCtrl.renderWindowList(...args),
          renderActivityTimeline: (...args) => activityCtrl.renderActivityTimeline(...args),
          renderSessionsPanel: (...args) => windowsCtrl.renderSessionsPanel(...args),
          syncControlsUI,
          setTakeoverMode: (...args) => coopUiCtrl.setTakeoverMode(...args),
          clearXrayOverlay: (...args) => xrayCtrl.clearXrayOverlay(...args),
          clearHdCrop,
          applyCoopState: (...args) => coopUiCtrl.applyCoopState(...args),
          applyGuardrailEvent: (...args) => coopUiCtrl.applyGuardrailEvent(...args),
          applyAnnotationsState: (...args) => annotationsCtrl.applyAnnotationsState(...args),
          handleSseActivity: (...args) => activityCtrl.handleSseActivity(...args),
          syncTakeoverUI: (...args) => coopUiCtrl.syncTakeoverUI(...args),
          repositionAnnotationsOverlay: (...args) => annotationsCtrl.repositionAnnotationsOverlay(...args),
          loadUserSettings,
          loadMacros: (...args) => macrosCtrl.loadMacros(...args),
          loadRecordings: (...args) => recordingsCtrl.loadRecordings(...args),
          requestHostContext,
          requestHostTheme,
        })
      : makeStub(
          ['applyPipState', 'syncSseIndicator', 'closeEventSource', 'connectEventSource', 'stopFrameLoop', 'scheduleNextFrame', 'scheduleStatePoll', 'syncPaneVisibility', 'setLastSurfacedRecError', 'clearStateHintTimer', 'wireEvents', 'destroy'],
          { pollState: async () => {}, isPaneLayoutVisible: () => true, isSseOpen: () => false, hasSsePending: () => false },
        );

  const { syncXrayUI, clearXrayOverlay, repositionXrayOverlay, renderXrayBoxes } = xrayCtrl;
  const { syncAnnotationsButtons, repositionAnnotationsOverlay } = annotationsCtrl;
  const { renderMissionControl, renderActivityTimeline, loadFullActivityTimeline } = activityCtrl;
  const { renderWindowOptions, renderSessionsPanel, renderWindowList } = windowsCtrl;
  const {
    syncOverLightboxLayout,
    syncGuardrailUI,
    syncAgentPauseUI,
    syncGuidedStepUI,
    syncWatchdogUI,
    syncHandbackUI,
    syncTakeoverUI,
    setTakeoverMode,
    sendTakeoverInput,
  } = coopUiCtrl;
  const { loadMacros, renderMacrosPanel } = macrosCtrl;
  const { closeRecordingGallery, renderRecordingGalleryList } = recordingsCtrl;
  const { syncSseIndicator, connectEventSource, pollState, stopFrameLoop, scheduleNextFrame, scheduleStatePoll } = streamCtrl;

  function openLightbox() {
    if (IS_VIEWER || !el.lightbox) return;
    if (!state.selected && !viewport.hasFrame) return;
    clearHdCrop({ resumeStream: false });
    state.expanded = true;
    state.lastEtag = '';
    stageCursorOverlay?.hide();
    el.lightbox.classList.remove('hidden');
    viewport.resetZoom();
    syncVirtualCursors();
    syncXrayUI();
    syncHdCropUI();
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
    clearHdCrop({ resumeStream: false });
    lbCursorOverlay?.hide();
    setTakeoverMode(false, { silent: true, restoreXray: false });
    clearXrayOverlay({ disable: true });
    el.lightbox.classList.add('hidden');
    viewport.scheduleRender();
    syncVirtualCursors();
    syncHdCropUI();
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
    windowsCtrl.wireEvents();
    coopUiCtrl.wireEvents();
    macrosCtrl.wireEvents();
    recordingsCtrl.wireEvents();
    streamCtrl.wireEvents();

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
    el.btnLbHdCrop?.addEventListener('click', () => void toggleHdCrop());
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
        if (convChanged && !unloaded && streamCtrl.hasSsePending()) {
          connectEventSource();
        }
        void apiFetch('/api/host/context', {
          method: 'POST',
          body: JSON.stringify({ conversationId: nextConvId }),
        })
          .then((res) => {
            if (!convChanged && state.sseConnected && res?.ok) return;
            if (!unloaded && !document.hidden) {
              streamCtrl.clearStateHintTimer();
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

    window.addEventListener('beforeunload', () => {
      unloaded = true;
      streamCtrl.destroy();
      coopUiCtrl.destroy();
      windowsCtrl.destroy();
      xrayCtrl.destroy();
      annotationsCtrl.destroy();
      activityCtrl.destroy();
      macrosCtrl.destroy();
      recordingsCtrl.destroy();
      stopRecDurationTimer();
      clearHdCrop({ resumeStream: false });
      toastCtrl.hide();
      clearTimeout(state.revokeTimer);
      state.revokeTimer = null;
      stageCursorOverlay?.destroy();
      lbCursorOverlay?.destroy();
      viewport.destroy();
    });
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
  syncHdCropUI();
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
    syncHdCropUI();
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
      if (!streamCtrl.isSseOpen() && !state.sseSuperseded) {
        connectEventSource();
      }
      if (IS_VIEWER || state.previewOpen) scheduleNextFrame(30);
      scheduleStatePoll();
    });
})();

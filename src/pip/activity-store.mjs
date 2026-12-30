// Privacy-safe activity timeline ring buffer, guardrail audit records, filmstrip thumbnails & action labels (`src/pip/activity-store.mjs`).

import { normalizeIncomingStepSpec } from './cursor-engine.mjs';

export const MAX_ACTIVITY_LOG = 40;
export const MAX_FILMSTRIP = 16;
export const DEFAULT_THUMBNAIL_MIN_INTERVAL_MS = 1_000;

export const SKIP_THUMBNAIL_TOOLS = new Set([
  'kill_app',
  'end_session',
  'clipboard_read',
  'clipboard_write',
  'get_window_state',
  'get_desktop_state',
  'get_agent_cursor_state',
  'set_agent_cursor',
  'get_config',
  'set_config',
  'check_permissions',
  'health_report',
  'check_for_update',
  'get_recording_state',
  'screenshot',
]);

export function formatActionLabel(tool, app = '', meta = null) {
  const map = {
    launch_app: '正在启动应用',
    kill_app: '正在关闭应用',
    bring_to_front: '正在置前窗口',
    clipboard_read: '正在读取剪贴板',
    clipboard_write: '正在写入剪贴板',
    get_window_state: '正在读取界面',
    get_desktop_state: '正在读取桌面',
    run_steps: '正在批量操作',
    run_script: '正在执行脚本',
    click: '正在点击',
    hover: '正在悬停光标',
    double_click: '正在双击',
    right_click: '正在右键',
    drag: '正在拖拽',
    move_cursor: '正在移动光标',
    type_text: '正在输入文本',
    press_key: '正在按键',
    hotkey: '正在执行快捷键',
    set_value: '正在设置控件值',
    scroll: '正在滚动',
    invoke_menu: '正在调用菜单',
    set_window_frame: '正在调整窗口',
    agent_display: '正在操作虚拟屏',
    set_agent_cursor: '正在设置代理光标',
    get_agent_cursor_state: '正在读取代理光标',
    start_recording: '正在开始录制',
    stop_recording: '正在停止录制',
    get_recording_state: '正在读取录制状态',
    get_config: '正在读取配置',
    set_config: '正在更新配置',
    check_permissions: '正在检查权限',
    health_report: '正在检查健康状态',
    check_for_update: '正在检查驱动更新',
    session_active: '正在后台操控',
    get_browser_state: '正在读取网页状态',
    browser_prepare: '正在准备浏览器',
    browser_cdp: '正在执行浏览器 CDP',
    annotate_screen: '正在标注屏幕',
    wait_for_user_step: '等待你的下一步',
    apps: '正在切换应用',
    computer: '正在操控窗口',
    browser: '正在操控浏览器',
    recording: '正在控制录制',
    parse_visual_regions: '正在解析视觉区域',
  };
  let verb = map[tool] || `正在执行 ${tool}`;
  if (tool === 'browser' && meta && typeof meta === 'object') {
    const rawProfile = String(
      meta.browserProfile || meta.profile || meta.stepSpec?.args?.profile || '',
    )
      .trim()
      .toLowerCase();
    const isIsolated = rawProfile === 'isolated' || rawProfile.startsWith('isolated:');
    const stepCount = Number.isInteger(meta.stepCount)
      ? meta.stepCount
      : Array.isArray(meta.steps)
        ? meta.steps.length
        : Array.isArray(meta.stepSpec?.args?.steps)
          ? meta.stepSpec.args.steps.length
          : 0;
    const detailParts = [];
    if (isIsolated) detailParts.push('隔离模式');
    if (stepCount > 0) detailParts.push(`${stepCount}步`);
    if (detailParts.length > 0) {
      verb = `${verb}（${detailParts.join('·')}）`;
    }
  }
  return app ? `${verb} · ${app}` : verb;
}

export function createActivityStore({
  isDestroyed = () => false,
  captureThumbnail = null,
  thumbnailMinIntervalMs = DEFAULT_THUMBNAIL_MIN_INTERVAL_MS,
  getActiveConversationId = () => null,
  emitLiveEvent = () => {},
  appendRecordingBookmark = () => {},
} = {}) {
  const safeThumbnailMinIntervalMs =
    Number.isFinite(Number(thumbnailMinIntervalMs)) && Number(thumbnailMinIntervalMs) >= 0
      ? Number(thumbnailMinIntervalMs)
      : DEFAULT_THUMBNAIL_MIN_INTERVAL_MS;

  // Bounded privacy-safe activity timeline (metadata only: tool, app, timing, pid/windowId — zero text/pixels).
  const activityLog = [];
  const activeStepStarts = new Map(); // `${runKey}:${tool}` -> startedAt ms
  // Bounded in-memory filmstrip ring buffer (evicts oldest beyond MAX_FILMSTRIP, cleared on clear/destroy).
  const thumbnails = new Map(); // id -> { buffer, mimeType, ts, activityId }
  let activityLogSeq = 0;
  let activityLogGen = 0;
  let thumbnailSeq = 0;
  let lastThumbnailAt = 0;

  function storeThumbnail({ buffer, mimeType = 'image/jpeg', activityId = null }) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) return null;
    while (thumbnails.size >= MAX_FILMSTRIP) {
      const oldestId = thumbnails.keys().next().value;
      if (oldestId === undefined) break;
      thumbnails.delete(oldestId);
      for (const row of activityLog) {
        if (row.thumbnailId === oldestId) {
          row.thumbnailId = null;
        }
      }
    }
    const id = `th_${Date.now().toString(36)}_${++thumbnailSeq}`;
    thumbnails.set(id, {
      buffer,
      mimeType: String(mimeType || 'image/jpeg'),
      ts: Date.now(),
      activityId,
    });
    return id;
  }

  function getThumbnail(id) {
    if (typeof id !== 'string' || !id) return null;
    const entry = thumbnails.get(id);
    if (!entry) return null;
    return { buffer: entry.buffer, mimeType: entry.mimeType };
  }

  function scheduleActivityThumbnail(row) {
    if (
      isDestroyed() ||
      typeof captureThumbnail !== 'function' ||
      !row ||
      row.ended ||
      !row.pid ||
      !row.windowId ||
      SKIP_THUMBNAIL_TOOLS.has(row.tool)
    ) {
      return;
    }
    const now = Date.now();
    if (safeThumbnailMinIntervalMs > 0 && now - lastThumbnailAt < safeThumbnailMinIntervalMs) {
      return;
    }
    lastThumbnailAt = now;
    const gen = activityLogGen;
    const rowId = row.id;
    const pid = row.pid;
    const windowId = row.windowId;
    void (async () => {
      try {
        const res = await captureThumbnail({ pid, windowId, tool: row.tool });
        if (isDestroyed() || gen !== activityLogGen) return;
        if (!res || !Buffer.isBuffer(res.buffer) || res.buffer.length === 0) return;
        const targetRow = activityLog.find((item) => item.id === rowId);
        if (!targetRow) return;
        const thumbId = storeThumbnail({
          buffer: res.buffer,
          mimeType: res.mimeType || 'image/jpeg',
          activityId: rowId,
        });
        if (!thumbId) return;
        targetRow.thumbnailId = thumbId;
        emitLiveEvent('activity', { ...targetRow }, { conversationId: targetRow.conversationId });
      } catch {
        // Non-blocking filmstrip capture must never disrupt MCP or PiP.
      }
    })();
  }

  function recordActivityLog({
    runKey = '',
    tool = '',
    app = '',
    session = '',
    conversationId = '',
    pid = null,
    windowId = null,
    phase = 'instant',
    ended = false,
    source = 'mcp',
    isError = false,
    errorCode = null,
    durationMs: explicitDurationMs = null,
    foreground = false,
    stepSpec = null,
    browserProfile = '',
    stepCount = null,
    browserSummary = '',
    now = Date.now(),
  }) {
    if (!tool && !ended) return null;
    const stepKey = `${runKey}:${tool}`;
    const cleanStepSpec = normalizeIncomingStepSpec(tool, stepSpec);
    const cleanBrowserProfile = typeof browserProfile === 'string' ? browserProfile.trim() : '';
    const cleanStepCount = Number.isInteger(stepCount) && stepCount >= 0 ? stepCount : null;
    const cleanBrowserSummary = typeof browserSummary === 'string' ? browserSummary.trim().slice(0, 120) : '';
    const attachBrowserMeta = (row) => {
      if (cleanBrowserProfile) row.browserProfile = cleanBrowserProfile;
      if (cleanStepCount !== null) row.stepCount = cleanStepCount;
      if (cleanBrowserSummary) row.browserSummary = cleanBrowserSummary;
      return row;
    };
    const hasExplicitDur =
      explicitDurationMs !== null &&
      explicitDurationMs !== undefined &&
      Number.isFinite(Number(explicitDurationMs)) &&
      Number(explicitDurationMs) >= 0;
    const cleanErr = Boolean(isError);
    const cleanErrCode = cleanErr ? String(errorCode || 'TOOL_ERROR').trim().slice(0, 64) : null;
    let affectedRow = null;

    if (phase === 'start') {
      if (activeStepStarts.size >= 64) {
        const oldestKey = activeStepStarts.keys().next().value;
        if (oldestKey !== undefined) activeStepStarts.delete(oldestKey);
      }
      activeStepStarts.set(stepKey, now);
      affectedRow = attachBrowserMeta({
        id: ++activityLogSeq,
        ts: now,
        tool: tool || 'action',
        app: String(app || ''),
        session: String(session || ''),
        conversationId: String(conversationId || ''),
        pid: pid || null,
        windowId: windowId || null,
        phase: 'start',
        durationMs: null,
        ended: false,
        source,
        isError: false,
        errorCode: null,
        foreground: Boolean(foreground),
        stepSpec: cleanStepSpec,
        thumbnailId: null,
      });
      activityLog.push(affectedRow);
    } else if (phase === 'finish') {
      const startedAt = activeStepStarts.get(stepKey);
      activeStepStarts.delete(stepKey);
      const computedDuration = hasExplicitDur
        ? Math.round(Number(explicitDurationMs))
        : startedAt
          ? Math.max(0, now - startedAt)
          : null;
      const cleanConv = String(conversationId || '');
      // Update matching in-flight entry in place when recent so timeline stays crisp (one row per tool invocation).
      let updated = false;
      for (let i = activityLog.length - 1; i >= 0; i -= 1) {
        const row = activityLog[i];
        const convMatches = !row.conversationId || !cleanConv || row.conversationId === cleanConv;
        if (row.phase === 'start' && row.tool === tool && row.session === String(session || '') && convMatches) {
          row.phase = 'finish';
          row.durationMs = computedDuration;
          row.isError = cleanErr;
          row.errorCode = cleanErrCode;
          row.foreground = Boolean(row.foreground || foreground);
          if (!row.stepSpec && cleanStepSpec) row.stepSpec = cleanStepSpec;
          if (!row.browserProfile && cleanBrowserProfile) row.browserProfile = cleanBrowserProfile;
          if (row.stepCount === undefined && cleanStepCount !== null) row.stepCount = cleanStepCount;
          if (!row.browserSummary && cleanBrowserSummary) row.browserSummary = cleanBrowserSummary;
          if (pid && !row.pid) row.pid = pid;
          if (windowId && !row.windowId) row.windowId = windowId;
          if (app && !row.app) row.app = String(app);
          if (conversationId && !row.conversationId) row.conversationId = String(conversationId);
          affectedRow = row;
          updated = true;
          break;
        }
      }
      if (!updated) {
        affectedRow = attachBrowserMeta({
          id: ++activityLogSeq,
          ts: now,
          tool: tool || 'action',
          app: String(app || ''),
          session: String(session || ''),
          conversationId: String(conversationId || ''),
          pid: pid || null,
          windowId: windowId || null,
          phase: 'finish',
          durationMs: computedDuration,
          ended: false,
          source,
          isError: cleanErr,
          errorCode: cleanErrCode,
          foreground: Boolean(foreground),
          stepSpec: cleanStepSpec,
          thumbnailId: null,
        });
        activityLog.push(affectedRow);
      }
    } else {
      affectedRow = attachBrowserMeta({
        id: ++activityLogSeq,
        ts: now,
        tool: ended ? 'end_session' : tool || 'action',
        app: String(app || ''),
        session: String(session || ''),
        conversationId: String(conversationId || ''),
        pid: pid || null,
        windowId: windowId || null,
        phase: ended ? 'end' : phase,
        durationMs: hasExplicitDur ? Math.round(Number(explicitDurationMs)) : null,
        ended: Boolean(ended),
        source,
        isError: cleanErr,
        errorCode: cleanErrCode,
        foreground: Boolean(foreground),
        stepSpec: cleanStepSpec,
        thumbnailId: null,
      });
      activityLog.push(affectedRow);
    }
    while (activityLog.length > MAX_ACTIVITY_LOG) {
      activityLog.shift();
    }
    if (affectedRow) {
      emitLiveEvent('activity', { ...affectedRow }, { conversationId: affectedRow.conversationId });
      if (phase === 'finish' && !ended) {
        scheduleActivityThumbnail(affectedRow);
      }
      if ((phase === 'finish' || phase === 'instant') && !ended) {
        appendRecordingBookmark({
          tool: affectedRow.tool,
          app: affectedRow.app,
          isError: affectedRow.isError,
          guardrail: affectedRow.guardrailAudit || null,
          now,
        });
      }
    }
    return affectedRow;
  }

  function recordGuardrailAudit({
    tool = '',
    app = '',
    pid = null,
    windowId = null,
    conversationId = '',
    decision = 'allow',
    reason = '',
    summary = '',
    code = '',
    category = '',
    ts = Date.now(),
  } = {}) {
    if (isDestroyed() || !tool) return null;
    const rawDecision = String(decision || '').trim().toLowerCase();
    const isAllowed =
      rawDecision === 'allow' ||
      rawDecision === 'allow_once' ||
      rawDecision === 'allow_session' ||
      rawDecision === 'allow_session_cached';
    const cleanDecision = isAllowed ? 'allow' : 'deny';
    const audit = {
      decision: cleanDecision,
      rawDecision: rawDecision || cleanDecision,
      reason: String(reason || summary || '').slice(0, 200),
      code: String(code || category || '').slice(0, 64),
      ts,
    };
    const cleanConv = String(conversationId || '');
    for (let i = activityLog.length - 1; i >= 0; i -= 1) {
      const row = activityLog[i];
      const convMatches = !row.conversationId || !cleanConv || row.conversationId === cleanConv;
      if (row.tool === tool && convMatches && Math.abs(ts - row.ts) <= 15_000) {
        row.guardrailAudit = audit;
        if (cleanDecision !== 'allow') {
          row.isError = true;
          row.errorCode = audit.code || 'GUARDRAIL_DENIED';
        }
        emitLiveEvent('activity', { ...row }, { conversationId: row.conversationId });
        appendRecordingBookmark({
          tool,
          app: row.app || app,
          isError: cleanDecision !== 'allow',
          guardrail: audit,
          now: ts,
        });
        return row;
      }
    }
    const row = {
      id: ++activityLogSeq,
      ts,
      tool: String(tool),
      app: String(app || ''),
      session: '',
      conversationId: cleanConv,
      pid: pid || null,
      windowId: windowId || null,
      phase: cleanDecision === 'allow' ? 'finish' : 'blocked',
      durationMs: 0,
      ended: false,
      source: 'guardrail',
      isError: cleanDecision !== 'allow',
      errorCode: cleanDecision !== 'allow' ? audit.code || 'GUARDRAIL_DENIED' : null,
      foreground: false,
      stepSpec: null,
      thumbnailId: null,
      guardrailAudit: audit,
    };
    activityLog.push(row);
    while (activityLog.length > MAX_ACTIVITY_LOG) {
      activityLog.shift();
    }
    emitLiveEvent('activity', { ...row }, { conversationId: row.conversationId });
    appendRecordingBookmark({ tool, app, isError: cleanDecision !== 'allow', guardrail: audit, now: ts });
    return row;
  }

  function getActivityLog({ limit = 25, conversationId = '' } = {}) {
    const safeLimit = Math.max(1, Math.min(MAX_ACTIVITY_LOG, Math.round(Number(limit) || 25)));
    const explicitConv = String(conversationId || '').trim();
    const activeConv = getActiveConversationId();
    const conv =
      explicitConv || (typeof activeConv === 'string' ? activeConv.trim() : '');
    const filtered = conv
      ? activityLog.filter((item) => !item.conversationId || item.conversationId === conv)
      : activityLog;
    return filtered.slice(-safeLimit).reverse().map((item) => ({ ...item }));
  }

  function clearActivityLog() {
    activityLogGen += 1;
    activityLog.length = 0;
    activeStepStarts.clear();
    thumbnails.clear();
    emitLiveEvent('activity', { cleared: true });
    emitLiveEvent('state-hint', { reason: 'activity_cleared' });
    return { cleared: true };
  }

  function destroy() {
    activityLogGen += 1;
    activeStepStarts.clear();
    thumbnails.clear();
  }

  return {
    storeThumbnail,
    getThumbnail,
    scheduleActivityThumbnail,
    recordActivityLog,
    recordGuardrailAudit,
    getActivityLog,
    clearActivityLog,
    getCount: () => activityLog.length,
    destroy,
  };
}

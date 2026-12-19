// Lightweight deterministic background Coop Watchdog (`src/sidecar/watchdog.mjs`).
// Zero screenshots, zero LLM calls, zero external API keys: detects newly appeared blocking
// auth/permission/captcha dialogs and Agent activity stalls while a run is active.

import { randomBytes } from 'node:crypto';
import { DEFAULT_SETTINGS } from '../shared/settings.mjs';

export const SYSTEM_AUTH_DIALOG_APPS = Object.freeze([
  'SecurityAgent',
  'CoreServicesUIAgent',
  'UserNotificationCenter',
  'universalAccessAuthWarn',
]);

const SYSTEM_AUTH_APPS_LOWER = Object.freeze(SYSTEM_AUTH_DIALOG_APPS.map((name) => name.toLowerCase()));

export const BLOCKING_DIALOG_TITLE_RE =
  /(sign[\s-]?in|log[\s-]?in|two[\s-]?factor|2fa|captcha|verify\s+you\s+are\s+human|human\s+verification|verification\s+code|authentication|authenticate|passkey|touch\s*id|keychain|permission|allow\s+access|authorize|authorization|enter\s+(?:your\s+)?password|wants\s+to\s+(?:use|access|control)|登录|登陆|验证码|人机验证|双重认证|二次验证|身份验证|授权|权限|允许访问|钥匙串|输入密码)/i;

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/g;

function cleanText(raw, maxLen = 140) {
  if (typeof raw !== 'string') return '';
  return raw.replace(CONTROL_CHAR_RE, ' ').trim().slice(0, maxLen);
}

export function buildWindowKey(win) {
  if (!win || typeof win !== 'object') return '';
  const pid = Number(win.pid);
  const wid = Number(win.windowId ?? win.window_id);
  if (Number.isInteger(pid) && pid > 0 && Number.isInteger(wid) && wid > 0) {
    return `${pid}:${wid}`;
  }
  const app = cleanText(win.appName ?? win.app_name ?? '', 64).toLowerCase();
  const title = cleanText(win.title ?? '', 64).toLowerCase();
  return app || title ? `${app}::${title}` : '';
}

export function isSystemAuthDialogApp(appName) {
  const lower = cleanText(appName, 96).toLowerCase();
  if (!lower) return false;
  return SYSTEM_AUTH_APPS_LOWER.some((target) => lower === target || lower.includes(target));
}

/**
 * Pure deterministic detector for newly appeared system auth/permission dialogs or
 * blocking login/captcha/2FA/permission windows while an Agent run is active.
 */
export function detectBlockingDialog(windows = [], baselineWindowKeys = new Set(), activeTarget = null) {
  if (!Array.isArray(windows) || windows.length === 0) return null;
  const baseline = baselineWindowKeys instanceof Set ? baselineWindowKeys : new Set();
  const activePid = Number(activeTarget?.pid);
  const hasActivePid = Number.isInteger(activePid) && activePid > 0;

  let bestMatch = null;
  let bestScore = -1;

  for (const win of windows) {
    if (!win || typeof win !== 'object') continue;
    if (win.isHostApp === true) continue;

    const key = buildWindowKey(win);
    if (!key) continue;
    if (baseline.has(key)) continue;

    const pid = Number(win.pid);
    const windowId = Number(win.windowId ?? win.window_id);
    const safePid = Number.isInteger(pid) && pid > 0 ? pid : null;
    const safeWid = Number.isInteger(windowId) && windowId > 0 ? windowId : null;
    const app = cleanText(win.appName ?? win.app_name ?? '', 96);
    const title = cleanText(win.title ?? '', 120);

    const isSysAuth = isSystemAuthDialogApp(app);
    const isTitleBlocked = !isSysAuth && Boolean(title) && BLOCKING_DIALOG_TITLE_RE.test(title);
    if (!isSysAuth && !isTitleBlocked) continue;

    const score = (isSysAuth ? 100 : 50) + (hasActivePid && safePid === activePid ? 20 : 0);
    if (score <= bestScore) continue;
    bestScore = score;

    const displayTitle = title && title.toLowerCase() !== app.toLowerCase() ? title : '';
    const summary = isSysAuth
      ? displayTitle
        ? `System prompt (${app}): ${displayTitle}`
        : `System prompt (${app}) requires attention`
      : app
        ? `Blocking dialog in ${app}: ${title}`
        : `Blocking dialog: ${title}`;

    bestMatch = {
      kind: 'dialog',
      alertKey: `dialog:${key}`,
      severity: 'warning',
      app,
      pid: safePid,
      windowId: safeWid,
      title: title || app,
      summary: cleanText(summary, 160),
      suggestedAction: 'takeover',
      reason: isSysAuth ? 'system_auth_dialog' : 'blocking_dialog_title',
    };
  }

  return bestMatch;
}

export function createCoopWatchdog({
  settingsStore = null,
  getRunContext = null,
  getCoopState = null,
  listWindows = null,
  onAlertChanged = null,
  pollIntervalMs = 2_000,
  nowFn = () => Date.now(),
} = {}) {
  const safePollMs =
    Number.isFinite(Number(pollIntervalMs)) && Number(pollIntervalMs) >= 20
      ? Math.round(Number(pollIntervalMs))
      : 2_000;

  let started = false;
  let destroyed = false;
  let timer = null;
  let checking = false;

  let currentRunKey = '';
  let runStartedAt = 0;
  let lastSeenActivityAt = 0;
  let lastUnblockedAt = 0;
  let wasSuppressed = false;
  let wasInflight = false;
  let seenIdleTick = false;
  let inflightSince = 0;
  let baselineWindowKeys = null;

  const dismissedKeys = new Set();
  let activeAlert = null;
  let activeAlertKey = '';

  function readSettings() {
    const s = settingsStore?.get?.() || DEFAULT_SETTINGS;
    const rawStall = Number(s.watchdogStallSec ?? DEFAULT_SETTINGS.watchdogStallSec);
    const stallSec = Number.isFinite(rawStall)
      ? Math.max(10, Math.min(120, Math.round(rawStall)))
      : DEFAULT_SETTINGS.watchdogStallSec;
    return {
      enabled: s.watchdogEnabled !== false,
      stallSec,
    };
  }

  function clonePublicAlert(alert) {
    return alert ? { ...alert, conversationId: cleanText(alert.conversationId || '', 128) } : null;
  }

  function setAlert(nextAlert, nextKey = '', { newlyDetected = false } = {}) {
    const prevId = activeAlert?.id || '';
    const nextId = nextAlert?.id || '';
    const changed = prevId !== nextId || activeAlertKey !== nextKey;
    activeAlert = nextAlert ? { ...nextAlert } : null;
    activeAlertKey = nextAlert ? String(nextKey || '') : '';
    if (changed && typeof onAlertChanged === 'function') {
      try {
        onAlertChanged(clonePublicAlert(activeAlert), { newlyDetected: Boolean(newlyDetected && activeAlert) });
      } catch {
        // Never crash watchdog loop on listener errors.
      }
    }
  }

  function clearAlert() {
    if (!activeAlert && !activeAlertKey) return;
    setAlert(null, '', { newlyDetected: false });
  }

  function resetRunState() {
    currentRunKey = '';
    runStartedAt = 0;
    lastSeenActivityAt = 0;
    lastUnblockedAt = 0;
    wasSuppressed = false;
    wasInflight = false;
    seenIdleTick = false;
    inflightSince = 0;
    baselineWindowKeys = null;
    dismissedKeys.clear();
    clearAlert();
  }

  function isSuppressedByCoop(coopState) {
    if (!coopState || typeof coopState !== 'object') return false;
    return Boolean(coopState.paused || coopState.pendingGuardrail || coopState.guidedStep);
  }

  async function checkOnce() {
    if (destroyed || checking) return clonePublicAlert(activeAlert);
    checking = true;
    try {
      const cfg = readSettings();
      if (!cfg.enabled) {
        clearAlert();
        return null;
      }

      const ctx = typeof getRunContext === 'function' ? getRunContext() : null;
      if (!ctx || !ctx.active) {
        if (currentRunKey || activeAlert) {
          resetRunState();
        }
        return null;
      }

      const now = Number(nowFn());
      const runKey = String(ctx.runKey || 'active');
      const conversationId = cleanText(ctx.conversationId || '', 128);
      if (runKey !== currentRunKey) {
        currentRunKey = runKey;
        const ctxActivity = Number(ctx.lastActivityAt) > 0 ? Number(ctx.lastActivityAt) : now;
        runStartedAt = Math.min(now, ctxActivity);
        lastSeenActivityAt = ctxActivity;
        lastUnblockedAt = runStartedAt;
        wasSuppressed = false;
        wasInflight = false;
        seenIdleTick = false;
        inflightSince = 0;
        baselineWindowKeys = null;
        dismissedKeys.clear();
        clearAlert();
      } else if (Number(ctx.lastActivityAt) > lastSeenActivityAt) {
        lastSeenActivityAt = Number(ctx.lastActivityAt);
        if (activeAlert?.kind === 'stall') {
          clearAlert();
        }
      }

      const coopState = typeof getCoopState === 'function' ? getCoopState() : null;
      if (isSuppressedByCoop(coopState)) {
        wasSuppressed = true;
        if (activeAlert?.kind === 'stall') {
          clearAlert();
        }
        return clonePublicAlert(activeAlert);
      }

      if (wasSuppressed) {
        wasSuppressed = false;
        lastUnblockedAt = now;
      }

      // 1. Deterministic dialog check (zero screenshots: inspects window metadata list only).
      let windows = null;
      if (typeof listWindows === 'function') {
        try {
          const raw = await listWindows();
          if (Array.isArray(raw)) windows = raw;
        } catch {
          windows = null;
        }
      }
      if (destroyed) return null;

      if (Array.isArray(windows)) {
        if (!baselineWindowKeys) {
          baselineWindowKeys = new Set();
          for (const w of windows) {
            if (!w || typeof w !== 'object') continue;
            const k = buildWindowKey(w);
            if (k) baselineWindowKeys.add(k);
          }
        }

        const detected = detectBlockingDialog(windows, baselineWindowKeys, ctx.activeTarget || null);
        if (detected) {
          if (!dismissedKeys.has(detected.alertKey)) {
            if (activeAlertKey !== detected.alertKey) {
              const id = `wd_${now.toString(36)}_${randomBytes(4).toString('hex')}`;
              setAlert(
                {
                  id,
                  kind: detected.kind,
                  severity: detected.severity,
                  app: detected.app,
                  pid: detected.pid,
                  windowId: detected.windowId,
                  title: detected.title,
                  summary: detected.summary,
                  detectedAt: now,
                  suggestedAction: detected.suggestedAction,
                  conversationId,
                },
                detected.alertKey,
                { newlyDetected: true },
              );
            }
            return clonePublicAlert(activeAlert);
          }
        } else if (activeAlert?.kind === 'dialog') {
          // Dialog disappeared on its own -> auto-clear immediately.
          clearAlert();
        }
      }

      // 2. Deterministic activity stall check: ONLY while a non-manual run has an in-flight tool call.
      const inflightCount = Math.max(0, Number(ctx.inflightCount) || 0);
      if (inflightCount <= 0) {
        wasInflight = false;
        seenIdleTick = true;
        inflightSince = 0;
        if (activeAlert?.kind === 'stall') {
          clearAlert();
        }
        return clonePublicAlert(activeAlert);
      }
      if (!wasInflight) {
        wasInflight = true;
        inflightSince = seenIdleTick ? now : Math.min(now, lastSeenActivityAt || now);
        seenIdleTick = false;
      }

      const stallMs = cfg.stallSec * 1000;
      const referenceTs = Math.max(lastSeenActivityAt, runStartedAt, lastUnblockedAt, inflightSince);
      const elapsedMs = Math.max(0, now - referenceTs);
      if (elapsedMs >= stallMs) {
        const target = ctx.activeTarget || {};
        const pid = Number.isInteger(Number(target.pid)) && Number(target.pid) > 0 ? Number(target.pid) : null;
        const wid =
          Number.isInteger(Number(target.windowId ?? target.window_id)) &&
          Number(target.windowId ?? target.window_id) > 0
            ? Number(target.windowId ?? target.window_id)
            : null;
        const app = cleanText(target.appName ?? target.app ?? '', 96);
        const title = cleanText(target.title ?? '', 120);
        const stallKey = `stall:${currentRunKey}:${pid || 0}:${wid || 0}`;
        if (!dismissedKeys.has(stallKey) && activeAlertKey !== stallKey) {
          const id = `wd_${now.toString(36)}_${randomBytes(4).toString('hex')}`;
          const elapsedSec = Math.max(cfg.stallSec, Math.round(elapsedMs / 1000));
          const summary = app
            ? `No progress on ${app} for ${elapsedSec}s`
            : `No Agent activity for ${elapsedSec}s`;
          setAlert(
            {
              id,
              kind: 'stall',
              severity: 'warning',
              app,
              pid,
              windowId: wid,
              title: title || app,
              summary,
              detectedAt: now,
              suggestedAction: 'takeover',
              conversationId,
            },
            stallKey,
            { newlyDetected: true },
          );
        }
      } else if (activeAlert?.kind === 'stall') {
        clearAlert();
      }

      return clonePublicAlert(activeAlert);
    } finally {
      checking = false;
    }
  }

  function scheduleNext() {
    if (!started || destroyed) return;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    timer = setTimeout(async () => {
      timer = null;
      if (!started || destroyed) return;
      await checkOnce();
      scheduleNext();
    }, safePollMs);
    timer.unref?.();
  }

  function start() {
    if (destroyed || started) return;
    started = true;
    scheduleNext();
  }

  function stop() {
    started = false;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function destroy() {
    destroyed = true;
    stop();
    dismissedKeys.clear();
    activeAlert = null;
    activeAlertKey = '';
  }

  function notifyActivity({ lastActivityAt = null } = {}) {
    if (destroyed) return;
    const ts = Number(lastActivityAt) > 0 ? Number(lastActivityAt) : Number(nowFn());
    if (ts > lastSeenActivityAt) {
      lastSeenActivityAt = ts;
    }
    if (activeAlert?.kind === 'stall') {
      clearAlert();
    }
  }

  function onSettingsChanged() {
    if (destroyed) return;
    const cfg = readSettings();
    if (!cfg.enabled) {
      clearAlert();
    }
  }

  function dismiss(id) {
    const cleanId = typeof id === 'string' ? id.trim() : '';
    if (!cleanId || !activeAlert || activeAlert.id !== cleanId) {
      return { found: false, alert: clonePublicAlert(activeAlert) };
    }
    if (activeAlertKey) {
      dismissedKeys.add(activeAlertKey);
    }
    const dismissedId = activeAlert.id;
    clearAlert();
    return { found: true, dismissedId };
  }

  return {
    start,
    stop,
    destroy,
    checkOnce,
    dismiss,
    notifyActivity,
    onSettingsChanged,
    getAlert: () => clonePublicAlert(activeAlert),
  };
}

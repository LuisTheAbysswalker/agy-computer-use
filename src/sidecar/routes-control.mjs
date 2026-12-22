// Admin-scoped POST control route handlers for AGY Computer Use Sidecar (`src/sidecar/routes-control.mjs`).

import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { CuaError, extractStructuredContent, validateSessionId } from '../cua/bridge.mjs';
import {
  DEFAULT_EXPANDED_DIMENSION,
  DEFAULT_VIRTUAL_DISPLAY,
  PLUGIN_VERSION,
  SESSION_LABEL,
} from '../shared/constants.mjs';
import { readJsonBody, sendJson } from './http-utils.mjs';
import { clampAnnotationDurationMs, normalizeAnnotations, normalizeKeyToken } from './coop.mjs';
import { generateActivityExport } from './exporter.mjs';
import { executeStepsWithPreflight } from './macros.mjs';
import { isForegroundToolCall } from '../pip/runtime-bridge.mjs';

const TAKEOVER_ACTIONS = new Set([
  'click',
  'double_click',
  'right_click',
  'drag',
  'scroll',
  'type_text',
  'press_key',
  'hotkey',
]);
const TAKEOVER_MODIFIERS = new Set(['cmd', 'command', 'ctrl', 'control', 'alt', 'option', 'shift', 'meta', 'fn']);
const DRAG_MODIFIERS = new Set(['cmd', 'ctrl', 'option', 'shift']);
const DRAG_BUTTONS = new Set(['left', 'right', 'middle']);
const HOTKEY_MODIFIERS = new Set(['cmd', 'ctrl', 'option', 'shift']);
const SCROLL_DIRECTIONS = new Set(['up', 'down', 'left', 'right']);
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

function canonicalizeCuaKey(raw) {
  const norm = normalizeKeyToken(raw);
  if (!norm) return '';
  return norm === 'alt' ? 'option' : norm;
}

function parsePositiveInt(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function parseTakeoverCoord(raw, name) {
  if (raw === null || raw === undefined || raw === '') {
    throw new CuaError('INVALID_ARGUMENT', `${name} must be a finite coordinate between 0 and 16384`);
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 16384) {
    throw new CuaError('INVALID_ARGUMENT', `${name} must be a finite coordinate between 0 and 16384`);
  }
  return Math.round(n);
}

function parseNormalizedUnitCoord(raw, name) {
  if (raw === null || raw === undefined || raw === '') {
    throw new CuaError('INVALID_ARGUMENT', `${name} must be a finite normalized coordinate between 0 and 1`);
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 1) {
    throw new CuaError('INVALID_ARGUMENT', `${name} must be a finite normalized coordinate between 0 and 1`);
  }
  return n;
}

const execFileAsync = promisify(execFile);

export function resolveMacAppBundlePath(kind, bridgeStatus = null) {
  const home = homedir();
  const candidates = [];
  if (kind === 'cua') {
    const binPath = String(bridgeStatus?.binaryPath || '');
    const appIdx = binPath.indexOf('.app/');
    if (appIdx > 0) candidates.push(binPath.slice(0, appIdx + 4));
    candidates.push('/Applications/CuaDriver.app', join(home, 'Applications', 'CuaDriver.app'));
  } else if (kind === 'antigravity') {
    const execPath = String(process.execPath || '');
    const appIdx = execPath.indexOf('.app/');
    if (appIdx > 0) candidates.push(execPath.slice(0, appIdx + 4));
    candidates.push('/Applications/Antigravity.app', join(home, 'Applications', 'Antigravity.app'));
  }
  for (const p of candidates) {
    if (p && existsSync(p)) return p;
  }
  return candidates[0] || '';
}

export function computeVirtualDisplayFrame(win, targetDisplay) {
  const pad = 40;
  const maxW = Math.max(320, targetDisplay.width - pad * 2);
  const maxH = Math.max(240, targetDisplay.height - pad * 2);
  const width = win ? Math.min(Math.max(win.bounds.width, 360), maxW) : Math.min(960, maxW);
  const height = win ? Math.min(Math.max(win.bounds.height, 300), maxH) : Math.min(680, maxH);
  const x = Math.round(targetDisplay.x + (targetDisplay.width - width) / 2);
  const y = Math.round(targetDisplay.y + (targetDisplay.height - height) / 2);
  return { x, y, width, height };
}

export function computeMainDisplayFrame(win, screenSize) {
  const screenW = Math.max(800, Number(screenSize?.width || 1440));
  const screenH = Math.max(600, Number(screenSize?.height || 900));
  const padX = 64;
  const padTop = 72;
  const maxW = Math.max(360, screenW - padX * 2);
  const maxH = Math.max(300, screenH - padTop - 64);
  const width = win ? Math.min(Math.max(win.bounds.width, 360), maxW) : Math.min(960, maxW);
  const height = win ? Math.min(Math.max(win.bounds.height, 300), maxH) : Math.min(680, maxH);
  const x = Math.round((screenW - width) / 2);
  const y = Math.round(padTop + Math.max(0, (screenH - padTop - 64 - height) / 2));
  return { x, y, width, height };
}

async function defaultCopyPngToClipboard(imageBuffer, format = 'png') {
  if (process.platform !== 'darwin') {
    throw new CuaError('UNSUPPORTED_PLATFORM', 'Server-side clipboard PNG copy is supported on macOS only');
  }
  const isJpeg = String(format || 'png').toLowerCase() === 'jpeg';
  const stageDir = mkdtempSync(join(tmpdir(), 'agy-cu-clip-'));
  const imgPath = join(stageDir, isJpeg ? 'snapshot.jpg' : 'snapshot.png');
  const appleClass = isJpeg ? 'JPEG picture' : '«class PNGf»';
  try {
    writeFileSync(imgPath, imageBuffer, { mode: 0o600 });
    await execFileAsync(
      'osascript',
      [
        '-e', 'on run argv',
        '-e', `set the clipboard to (read POSIX file (item 1 of argv) as ${appleClass})`,
        '-e', 'end run',
        '--',
        imgPath,
      ],
      { timeout: 4_000 },
    );
    return { copied: true, bytes: imageBuffer.length };
  } finally {
    rmSync(stageDir, { recursive: true, force: true });
  }
}

export function createControlRouteHandler({
  options = {},
  bridge,
  discovery,
  capture,
  settingsStore,
  auth,
  hostInjector,
  pipManager,
  coop = null,
  watchdog = null,
  macroStore = null,
  popoutLauncher,
  pluginUpdater,
  updateCoordinator,
  ownedDisplayIds,
  getActualOrigin,
  getPipStatus,
  findWindowByTarget = null,
  resolveWindowCoordinateSpace = null,
  warmWindowCoordinateSpace = null,
  invalidateWindowCoordCache = null,
  clearToolsCatalogCache,
  invalidateDriverStatusCache = null,
  onStateMutated = null,
  onUpdateApplied,
  onReloadRequested,
}) {
  const copyPngToClipboard =
    typeof options.copyPngToClipboard === 'function' ? options.copyPngToClipboard : defaultCopyPngToClipboard;

  return async function handleMutatingApi(req, res, pathname) {
    if (pathname === '/api/display/create') {
      if (process.platform !== 'darwin' && !options.allowNonMacDisplay) {
        sendJson(res, 400, {
          ok: false,
          code: 'UNSUPPORTED_PLATFORM',
          error: 'Virtual displays (agent_display) are supported on macOS only',
        });
        return;
      }
      const body = await readJsonBody(req);
      const width = Math.max(360, Math.min(2560, Math.round(Number(body.width) || DEFAULT_VIRTUAL_DISPLAY.width)));
      const height = Math.max(480, Math.min(1600, Math.round(Number(body.height) || DEFAULT_VIRTUAL_DISPLAY.height)));
      const name = String(body.name || DEFAULT_VIRTUAL_DISPLAY.name).slice(0, 64);

      const resTool = await bridge.callTool('agent_display', {
        action: 'create',
        session: SESSION_LABEL,
        width,
        height,
        name,
      });
      const data = extractStructuredContent(resTool) || {};
      const displayId = Number(data.display_id);
      if (Number.isInteger(displayId) && displayId > 0) ownedDisplayIds.add(displayId);
      discovery.invalidate();
      onStateMutated?.('display_created');
      sendJson(res, 200, {
        ok: true,
        display: {
          displayId,
          name,
          x: Number(data.x || 0),
          y: Number(data.y || 0),
          width: Number(data.width || width),
          height: Number(data.height || height),
        },
      });
      return;
    }

    if (pathname === '/api/display/remove') {
      const body = await readJsonBody(req);
      const displayId = Number(body.displayId ?? body.display_id);
      if (!Number.isInteger(displayId) || displayId <= 0) {
        throw new CuaError('INVALID_ARGUMENT', 'displayId must be a positive integer');
      }
      await bridge.callTool('agent_display', {
        action: 'remove',
        display_id: displayId,
        session: SESSION_LABEL,
      });
      ownedDisplayIds.delete(displayId);
      discovery.invalidate();
      onStateMutated?.('display_removed');
      sendJson(res, 200, { ok: true, removedDisplayId: displayId });
      return;
    }

    if (pathname === '/api/window/move-to-display') {
      const body = await readJsonBody(req);
      const pid = Number(body.pid);
      const windowId = Number(body.windowId ?? body.window_id);
      if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(windowId) || windowId <= 0) {
        throw new CuaError('INVALID_TARGET', 'pid and windowId must be positive integers');
      }

      const rawDisplayId = body.displayId ?? body.display_id;
      const hasExplicitDisplayId =
        rawDisplayId !== undefined && rawDisplayId !== null && rawDisplayId !== '';
      let requestedDisplayId = null;
      if (hasExplicitDisplayId) {
        requestedDisplayId = Number(rawDisplayId);
        if (!Number.isInteger(requestedDisplayId) || requestedDisplayId <= 0) {
          throw new CuaError('INVALID_ARGUMENT', 'displayId must be a positive integer');
        }
      }

      const snap = await discovery.getSnapshot({ force: true });
      const targetDisplay = requestedDisplayId !== null
        ? snap.displays.find((d) => d.displayId === requestedDisplayId)
        : snap.displays[0];
      if (!targetDisplay) {
        sendJson(res, 404, {
          ok: false,
          code: 'NO_VIRTUAL_DISPLAY',
          error: 'No active virtual display found; create one first',
        });
        return;
      }

      const win = snap.windows.find((w) => w.pid === pid && w.windowId === windowId);
      const frame = computeVirtualDisplayFrame(win, targetDisplay);

      const moveRes = await bridge.callTool('set_window_frame', {
        pid,
        window_id: windowId,
        x: frame.x,
        y: frame.y,
        width: frame.width,
        height: frame.height,
        session: SESSION_LABEL,
      });
      discovery.invalidate();
      capture.clearCache();
      pipManager?.refreshTargetStream?.({ pid, windowId, bounds: frame });
      onStateMutated?.('window_moved_to_display');
      sendJson(res, 200, {
        ok: true,
        frame,
        result: extractStructuredContent(moveRes),
      });
      return;
    }

    if (pathname === '/api/window/move-to-main') {
      const body = await readJsonBody(req);
      const pid = Number(body.pid);
      const windowId = Number(body.windowId ?? body.window_id);
      if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(windowId) || windowId <= 0) {
        throw new CuaError('INVALID_TARGET', 'pid and windowId must be positive integers');
      }
      const [snap, screenRes] = await Promise.all([
        discovery.getSnapshot({ force: true }),
        bridge.callTool('get_screen_size', {}).catch(() => null),
      ]);
      const screenSize = extractStructuredContent(screenRes) || { width: 1440, height: 900 };
      const win = snap.windows.find((w) => w.pid === pid && w.windowId === windowId);
      const frame = computeMainDisplayFrame(win, screenSize);

      const moveRes = await bridge.callTool('set_window_frame', {
        pid,
        window_id: windowId,
        x: frame.x,
        y: frame.y,
        width: frame.width,
        height: frame.height,
        session: SESSION_LABEL,
      });
      if (body.focus !== false) {
        await bridge.callTool('bring_to_front', { pid, window_id: windowId, session: SESSION_LABEL }).catch(() => {});
      }
      discovery.invalidate();
      capture.clearCache();
      pipManager?.refreshTargetStream?.({ pid, windowId, bounds: frame });
      onStateMutated?.('window_moved_to_main');
      sendJson(res, 200, {
        ok: true,
        frame,
        result: extractStructuredContent(moveRes),
      });
      return;
    }

    if (pathname === '/api/window/bring-to-front') {
      const body = await readJsonBody(req);
      const pid = Number(body.pid);
      if (!Number.isInteger(pid) || pid <= 0) {
        throw new CuaError('INVALID_TARGET', 'pid must be a positive integer');
      }
      const args = { pid, session: SESSION_LABEL };
      const rawWid = body.windowId ?? body.window_id;
      if (rawWid !== undefined && rawWid !== null && rawWid !== '') {
        const wid = Number(rawWid);
        if (!Number.isInteger(wid) || wid <= 0) {
          throw new CuaError('INVALID_TARGET', 'windowId must be a positive integer');
        }
        args.window_id = wid;
      }
      const frontRes = await bridge.callTool('bring_to_front', args);
      discovery.invalidate();
      onStateMutated?.('window_brought_to_front');
      sendJson(res, 200, { ok: true, result: extractStructuredContent(frontRes) });
      return;
    }

    if (pathname === '/api/snapshot/copy') {
      const body = await readJsonBody(req);
      const pid = Number(body.pid);
      const windowId = Number(body.windowId ?? body.window_id);
      if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(windowId) || windowId <= 0) {
        throw new CuaError('INVALID_TARGET', 'pid and windowId must be positive integers');
      }
      const dim = Number(body.dim) || settingsStore.get().expandedDimension || DEFAULT_EXPANDED_DIMENSION;
      const frame = await capture.capture({
        pid,
        windowId,
        maxDimension: dim,
        format: 'png',
        bypassMicroCache: true,
      });
      const copyRes = await copyPngToClipboard(frame.buffer, frame.format);
      sendJson(res, 200, {
        ok: true,
        width: frame.width,
        height: frame.height,
        format: frame.format,
        ...copyRes,
      });
      return;
    }

    if (pathname === '/api/revoke') {
      let result;
      try {
        result = await bridge.revokeAll();
      } finally {
        discovery.invalidate();
        capture.clearCache();
        onStateMutated?.('sessions_revoked');
      }
      sendJson(res, 200, { ok: true, ...result });
      return;
    }

    if (pathname === '/api/session/revoke') {
      const body = await readJsonBody(req);
      const sessionId = validateSessionId(body.session);
      if (typeof bridge.revokeSession !== 'function') {
        throw new CuaError('UNSUPPORTED', 'Single-session revoke unavailable');
      }
      let result;
      try {
        result = await bridge.revokeSession(sessionId);
      } finally {
        discovery.invalidate();
        capture.clearCache();
        onStateMutated?.('session_revoked');
      }
      sendJson(res, 200, {
        ok: true,
        revokedSession: result?.revokedSession || sessionId,
        output: result?.output ?? result?.stdout ?? '',
      });
      return;
    }

    if (pathname === '/api/popout') {
      const body = await readJsonBody(req);
      const rawPid = Number(body.pid);
      const rawWid = Number(body.windowId ?? body.window_id);
      const qs = new URLSearchParams({ viewerToken: auth.viewerToken });
      if (Number.isInteger(rawPid) && rawPid > 0) qs.set('pid', String(rawPid));
      if (Number.isInteger(rawWid) && rawWid > 0) qs.set('window_id', String(rawWid));
      const viewerUrl = `${getActualOrigin()}/viewer?${qs.toString()}`;
      const launch = popoutLauncher(viewerUrl);
      sendJson(res, 200, { ok: true, ...launch });
      return;
    }

    if (pathname === '/api/settings') {
      const body = await readJsonBody(req);
      const prev = settingsStore.get();
      const next = settingsStore.update(body);
      if (prev.customDriverPath !== next.customDriverPath && typeof bridge.setCustomBinaryPath === 'function') {
        bridge.setCustomBinaryPath(next.customDriverPath);
        discovery.invalidate();
        capture.clearCache();
        capture.resetDriverSchema?.();
        invalidateWindowCoordCache?.();
        clearToolsCatalogCache();
        invalidateDriverStatusCache?.();
      }
      if (prev.leftSidebarEntry !== next.leftSidebarEntry && hostInjector) {
        await hostInjector.setEnabled(next.leftSidebarEntry);
      }
      if (
        pipManager &&
        (prev.pipOnlyWhenHostActive !== next.pipOnlyWhenHostActive ||
          prev.pipVirtualCursor !== next.pipVirtualCursor)
      ) {
        pipManager.syncConfig?.();
      }
      if (
        prev.doubleEscPause !== next.doubleEscPause ||
        prev.humanOverrideOnMouseMove !== next.humanOverrideOnMouseMove
      ) {
        pipManager?.syncCoopConfig?.({
          doubleEscPause: next.doubleEscPause,
          humanOverrideOnMouseMove: next.humanOverrideOnMouseMove,
        });
      }
      if (
        pipManager &&
        pipManager.getStatus().visible &&
        (prev.pipCorner !== next.pipCorner ||
          prev.pipSize !== next.pipSize ||
          prev.defaultFps !== next.defaultFps ||
          prev.pipOnlyWhenHostActive !== next.pipOnlyWhenHostActive)
      ) {
        await pipManager.show({ manual: false });
      }
      if (prev.autoCheckUpdates !== next.autoCheckUpdates) {
        if (next.autoCheckUpdates) {
          void updateCoordinator.runBackgroundUpdateCheck();
        } else {
          updateCoordinator.clearIdleHotUpdateTimer();
        }
      }
      if (prev.autoInstallUpdates !== next.autoInstallUpdates) {
        if (next.autoInstallUpdates) {
          void updateCoordinator.maybeAutoInstallUpdate();
        } else {
          updateCoordinator.clearIdleHotUpdateTimer();
        }
      }
      if (prev.watchdogEnabled !== next.watchdogEnabled || prev.watchdogStallSec !== next.watchdogStallSec) {
        watchdog?.onSettingsChanged?.();
      }
      onStateMutated?.('settings_updated');
      sendJson(res, 200, { ok: true, settings: next, pip: getPipStatus() });
      return;
    }

    if (pathname === '/api/settings/reset') {
      const next = settingsStore.reset();
      if (typeof bridge.setCustomBinaryPath === 'function') {
        bridge.setCustomBinaryPath(next.customDriverPath);
      }
      if (hostInjector) {
        await hostInjector.setEnabled(next.leftSidebarEntry);
      }
      pipManager?.syncConfig?.();
      pipManager?.syncCoopConfig?.({
        doubleEscPause: next.doubleEscPause,
        humanOverrideOnMouseMove: next.humanOverrideOnMouseMove,
      });
      if (pipManager?.getStatus?.().visible) {
        await pipManager.show({ manual: false });
      }
      updateCoordinator.clearIdleHotUpdateTimer();
      discovery.invalidate();
      capture.clearCache();
      capture.resetDriverSchema?.();
      invalidateWindowCoordCache?.();
      clearToolsCatalogCache();
      invalidateDriverStatusCache?.();
      watchdog?.onSettingsChanged?.();
      onStateMutated?.('settings_reset');
      sendJson(res, 200, { ok: true, settings: next, pip: getPipStatus() });
      return;
    }

    if (pathname === '/api/pip/show') {
      const body = await readJsonBody(req);
      const pid = Number(body.pid);
      const windowId = Number(body.windowId ?? body.window_id);
      const appName = typeof body.appName === 'string' ? body.appName : typeof body.app === 'string' ? body.app : '';
      const manual = body.manual !== false;
      const rawConv =
        typeof body.conversationId === 'string'
          ? body.conversationId
          : typeof body.conversation_id === 'string'
            ? body.conversation_id
            : '';
      const conversationId = rawConv.trim().slice(0, 128);
      if (!pipManager) {
        sendJson(res, 200, { ok: true, shown: false, reason: 'pip_disabled', pip: getPipStatus() });
        return;
      }
      const result = await pipManager.show({
        pid: Number.isInteger(pid) && pid > 0 ? pid : null,
        windowId: Number.isInteger(windowId) && windowId > 0 ? windowId : null,
        appName,
        manual,
        conversationId,
      });
      sendJson(res, 200, { ok: true, ...result, pip: getPipStatus() });
      return;
    }

    if (pathname === '/api/pip/hide') {
      const body = await readJsonBody(req);
      const userDismissed = Boolean(body.userDismissed);
      const result = pipManager ? pipManager.hide({ userDismissed }) : { hidden: true };
      sendJson(res, 200, { ok: true, ...result, pip: getPipStatus() });
      return;
    }

    if (pathname === '/api/pip/pin') {
      const body = await readJsonBody(req);
      if (!pipManager || typeof pipManager.setPinned !== 'function') {
        sendJson(res, 200, { ok: true, pinned: false, pip: getPipStatus() });
        return;
      }
      const currentPinned = Boolean(pipManager.getStatus().pinned);
      const nextPinned = typeof body.pinned === 'boolean' ? body.pinned : !currentPinned;
      const result = pipManager.setPinned(nextPinned);
      sendJson(res, 200, { ok: true, ...result, pip: getPipStatus() });
      return;
    }

    if (pathname === '/api/pip/toggle') {
      const body = await readJsonBody(req);
      if (!pipManager) {
        sendJson(res, 200, { ok: true, visible: false, reason: 'pip_disabled', pip: getPipStatus() });
        return;
      }
      if (pipManager.getStatus().visible) {
        const result = pipManager.hide({ userDismissed: true });
        sendJson(res, 200, { ok: true, ...result, visible: false, pip: getPipStatus() });
        return;
      }
      const pid = Number(body.pid);
      const windowId = Number(body.windowId ?? body.window_id);
      const result = await pipManager.show({
        pid: Number.isInteger(pid) && pid > 0 ? pid : null,
        windowId: Number.isInteger(windowId) && windowId > 0 ? windowId : null,
        manual: true,
      });
      sendJson(res, 200, { ok: true, ...result, visible: Boolean(result.shown), pip: getPipStatus() });
      return;
    }

    if (pathname === '/api/pip/activity') {
      const body = await readJsonBody(req);
      if (!pipManager) {
        sendJson(res, 200, { ok: true, autoPopped: false, reason: 'pip_disabled', pip: getPipStatus() });
        return;
      }
      const pid = Number(body.pid);
      const windowId = Number(body.windowId ?? body.window_id);
      const safePid = Number.isInteger(pid) && pid > 0 ? pid : null;
      const safeWid = Number.isInteger(windowId) && windowId > 0 ? windowId : null;
      const toolName = typeof body.tool === 'string' ? body.tool : '';
      const screenshotSize =
        body.screenshotSize &&
        typeof body.screenshotSize === 'object' &&
        Number.isFinite(Number(body.screenshotSize.width)) &&
        Number(body.screenshotSize.width) > 0 &&
        Number.isFinite(Number(body.screenshotSize.height)) &&
        Number(body.screenshotSize.height) > 0
          ? { width: Math.round(Number(body.screenshotSize.width)), height: Math.round(Number(body.screenshotSize.height)) }
          : null;
      if (toolName === 'launch_app' || toolName === 'kill_app' || toolName === 'set_window_frame') {
        invalidateWindowCoordCache?.();
      }
      if (safePid && safeWid && screenshotSize) {
        warmWindowCoordinateSpace?.({
          pid: safePid,
          windowId: safeWid,
          screenshotSize,
        });
      }
      const result = await pipManager.reportActivity({
        pid: safePid,
        windowId: safeWid,
        app: typeof body.app === 'string' ? body.app : '',
        tool: toolName,
        session: typeof body.session === 'string' ? body.session : '',
        conversationId: typeof body.conversationId === 'string' ? body.conversationId : '',
        phase: typeof body.phase === 'string' ? body.phase : 'instant',
        ended: Boolean(body.ended),
        source: body.source === 'passive' ? 'passive' : 'mcp',
        cursor: body.cursor && typeof body.cursor === 'object' ? body.cursor : null,
        cursorSteps: Array.isArray(body.cursorSteps) ? body.cursorSteps.slice(0, 32) : null,
        isError: Boolean(body.isError),
        errorCode: typeof body.errorCode === 'string' ? body.errorCode : null,
        durationMs: body.durationMs ?? null,
        foreground: Boolean(body.foreground),
        stepSpec: body.stepSpec && typeof body.stepSpec === 'object' ? body.stepSpec : null,
        screenshotSize,
      });
      sendJson(res, 200, { ok: true, ...result, pip: getPipStatus() });
      return;
    }

    if (pathname === '/api/activity/clear') {
      const cleared = pipManager?.clearActivityLog?.() || { cleared: true };
      if (!pipManager) {
        onStateMutated?.('activity_cleared');
      }
      sendJson(res, 200, { ok: true, ...cleared });
      return;
    }

    if (pathname === '/api/diagnostics/doctor') {
      if (typeof bridge.runCli !== 'function') {
        throw new CuaError('UNSUPPORTED', 'CLI runner unavailable');
      }
      let out;
      try {
        out = await bridge.runCli(['doctor'], { timeoutMs: 8_000, allowNonZeroExit: true });
      } catch (err) {
        if (typeof err?.code === 'number' && !err.killed && (err.stdout || err.stderr)) {
          out = {
            stdout: String(err.stdout || '').trim(),
            stderr: String(err.stderr || '').trim(),
            exitCode: err.code,
          };
        } else {
          throw err;
        }
      }
      const exitCode = Number.isInteger(out?.exitCode) ? out.exitCode : 0;
      sendJson(res, 200, {
        ok: true,
        healthy: exitCode === 0,
        exitCode,
        stdout: out?.stdout || '',
        stderr: out?.stderr || '',
        ranAt: Date.now(),
      });
      return;
    }

    if (pathname === '/api/host/context') {
      const body = await readJsonBody(req);
      const convId =
        body.conversationId === null || body.conversationId === undefined
          ? ''
          : String(body.conversationId).trim().slice(0, 128);
      const resCtx =
        pipManager && typeof pipManager.setActiveConversation === 'function'
          ? await pipManager.setActiveConversation(convId)
          : { changed: false, conversationId: convId };
      sendJson(res, 200, { ok: true, ...resCtx, pip: getPipStatus() });
      return;
    }

    if (pathname === '/api/telemetry') {
      const body = await readJsonBody(req);
      if (typeof body.enabled !== 'boolean') {
        throw new CuaError('INVALID_ARGUMENT', 'enabled must be a boolean');
      }
      if (typeof bridge.runCli !== 'function') {
        throw new CuaError('UNSUPPORTED', 'CLI runner unavailable');
      }
      const resCli = await bridge.runCli(['telemetry', body.enabled ? 'enable' : 'disable']);
      sendJson(res, 200, { ok: true, enabled: body.enabled, output: resCli.stdout });
      return;
    }

    if (pathname === '/api/permissions/grant') {
      if (process.platform !== 'darwin' && !options.allowNonMacDisplay) {
        sendJson(res, 400, {
          ok: false,
          code: 'UNSUPPORTED_PLATFORM',
          error: 'Permissions grant guide is macOS only',
        });
        return;
      }
      if (typeof bridge.launchPermissionsGrant !== 'function') {
        throw new CuaError('UNSUPPORTED', 'Permission grant launcher unavailable');
      }
      const resLaunch = bridge.launchPermissionsGrant();
      sendJson(res, 200, { ok: true, ...resLaunch });
      return;
    }

    if (pathname === '/api/permissions/open' || pathname === '/api/permissions/screen-recording') {
      if (process.platform !== 'darwin' && !options.allowNonMacDisplay) {
        sendJson(res, 400, {
          ok: false,
          code: 'UNSUPPORTED_PLATFORM',
          error: 'macOS privacy settings are macOS only',
        });
        return;
      }
      const body = pathname === '/api/permissions/screen-recording' ? { target: 'antigravity_screen_recording' } : await readJsonBody(req);
      const target = String(body.target || '').trim();
      const DEEP_LINKS = {
        accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
        screen_recording: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
        antigravity_screen_recording:
          'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
      };
      const isReveal = target === 'reveal_cua_app' || target === 'reveal_antigravity_app';
      if (!(target in DEEP_LINKS) && !isReveal) {
        sendJson(res, 400, { ok: false, code: 'INVALID_TARGET', error: 'Unknown permission target' });
        return;
      }
      if (typeof options.openPermissionTarget === 'function') {
        const customRes = await options.openPermissionTarget(target);
        sendJson(res, 200, { ok: true, target, ...customRes });
        return;
      }
      if (target in DEEP_LINKS) {
        let requested = false;
        if (target === 'antigravity_screen_recording') {
          try {
            const reqRes =
              typeof pipManager?.requestNativeScreenCaptureAccessAsync === 'function'
                ? await pipManager.requestNativeScreenCaptureAccessAsync()
                : pipManager?.requestNativeScreenCaptureAccess?.();
            requested = Boolean(reqRes?.requested);
          } catch {
            // Best-effort TCC registration before opening System Settings.
          }
        }
        const child = spawn('open', [DEEP_LINKS[target]], { detached: true, stdio: 'ignore' });
        child.on?.('error', () => {});
        child.unref?.();
        sendJson(res, 200, { ok: true, opened: true, target, requested });
        return;
      }
      if (isReveal) {
        const appPath = resolveMacAppBundlePath(
          target === 'reveal_cua_app' ? 'cua' : 'antigravity',
          bridge.getStatus(),
        );
        if (!appPath || !existsSync(appPath)) {
          sendJson(res, 404, {
            ok: false,
            code: 'APP_NOT_FOUND',
            error: `Application bundle not found (${appPath || target})`,
          });
          return;
        }
        const child = spawn('open', ['-R', appPath], { detached: true, stdio: 'ignore' });
        child.on?.('error', () => {});
        child.unref?.();
        sendJson(res, 200, { ok: true, revealed: true, target, path: appPath });
        return;
      }
      return;
    }

    if (pathname === '/api/host/open-repo') {
      const repoUrl = 'https://github.com/LuisTheAbysswalker/agy-computer-use';
      if (typeof options.openExternalUrl === 'function') {
        await options.openExternalUrl(repoUrl);
      } else {
        const cmd =
          process.platform === 'darwin'
            ? ['open', [repoUrl]]
            : process.platform === 'win32'
              ? ['cmd', ['/c', 'start', '', repoUrl]]
              : ['xdg-open', [repoUrl]];
        const child = spawn(cmd[0], cmd[1], { detached: true, stdio: 'ignore' });
        child.on?.('error', () => {});
        child.unref?.();
      }
      sendJson(res, 200, { ok: true, opened: true, url: repoUrl });
      return;
    }

    if (pathname === '/api/host/open-settings') {
      if (hostInjector) {
        const resOpen = await hostInjector.openSettingsInHost();
        if (resOpen.opened) {
          sendJson(res, 200, { ok: true, openedInHost: true });
          return;
        }
      }
      const settingsUrl = `${getActualOrigin()}/settings?token=${encodeURIComponent(auth.adminToken)}`;
      const launch = popoutLauncher(settingsUrl, { width: 980, height: 700 });
      sendJson(res, 200, { ok: true, openedInHost: false, ...launch });
      return;
    }

    if (pathname === '/api/host/reload') {
      if (!hostInjector || typeof hostInjector.reloadHostTargets !== 'function') {
        sendJson(res, 200, { ok: true, refreshed: false, reloadedCount: 0, reason: 'cdp_disabled' });
        return;
      }
      const resReload = await hostInjector.reloadHostTargets({ ignoreCache: true });
      sendJson(res, 200, { ok: true, ...resReload });
      return;
    }

    if (pathname === '/api/plugin/reload') {
      const body = await readJsonBody(req);
      const reloadHost = body.reloadHost !== false;
      discovery.invalidate();
      capture.clearCache();
      capture.resetDriverSchema?.();
      invalidateWindowCoordCache?.();
      clearToolsCatalogCache();
      try {
        pipManager?.hide?.({ userDismissed: false });
      } catch {
        // Best-effort PiP reset before reload.
      }
      const hostReloadCapable = Boolean(
        reloadHost &&
          hostInjector &&
          typeof hostInjector.reloadHostTargets === 'function' &&
          hostInjector.getStatus?.().portFileFound !== false,
      );
      sendJson(res, 200, {
        ok: true,
        reloading: true,
        hostReloadCapable,
        sidecarRestartScheduled: Boolean(onReloadRequested),
      });
      const timer = setTimeout(async () => {
        try {
          if (hostInjector && typeof hostInjector.prepareForReload === 'function') {
            await hostInjector.prepareForReload();
          }
        } catch {
          // Best-effort cleanup of stale port DOM before reload.
        }
        try {
          if (reloadHost && hostInjector && typeof hostInjector.reloadHostTargets === 'function') {
            await hostInjector.reloadHostTargets({ ignoreCache: true });
          }
        } catch {
          // Best-effort host refresh.
        }
        try {
          onReloadRequested?.({ reason: 'manual_reload' });
        } catch {
          // Ignore shutdown callback errors.
        }
      }, 300);
      timer.unref?.();
      return;
    }

    if (pathname === '/api/update/check') {
      const body = await readJsonBody(req);
      const force = Boolean(body.force);
      const checkRes = await pluginUpdater.checkForUpdate({ force });
      updateCoordinator.publishUpdateNotice(checkRes);
      sendJson(res, 200, { ok: true, ...checkRes });
      return;
    }

    if (pathname === '/api/update/apply') {
      const body = await readJsonBody(req);
      const autoRefresh = body.autoRefresh !== false;
      const applyRes = await pluginUpdater.applyUpdate();
      if (applyRes.updated || applyRes.alreadyLatest) {
        updateCoordinator.publishUpdateNotice({
          hasUpdate: false,
          latestVersion: applyRes.newVersion || PLUGIN_VERSION,
          currentVersion: applyRes.newVersion || PLUGIN_VERSION,
        });
      }
      const canReloadHost = Boolean(
        applyRes.updated &&
          autoRefresh &&
          hostInjector &&
          typeof hostInjector.reloadHostTargets === 'function' &&
          hostInjector.getStatus?.().portFileFound !== false,
      );
      sendJson(res, 200, {
        ok: true,
        ...applyRes,
        autoRefreshScheduled: Boolean(applyRes.updated && autoRefresh),
        hostReloadCapable: canReloadHost,
      });
      if (applyRes.updated && autoRefresh) {
        const timer = setTimeout(async () => {
          try {
            if (hostInjector && typeof hostInjector.prepareForReload === 'function') {
              await hostInjector.prepareForReload();
            }
          } catch {
            // Best-effort cleanup of stale port DOM before reload.
          }
          try {
            if (hostInjector && typeof hostInjector.reloadHostTargets === 'function') {
              await hostInjector.reloadHostTargets({ ignoreCache: true });
            }
          } catch {
            // Best-effort host refresh.
          }
          try {
            onUpdateApplied?.(applyRes);
          } catch {
            // Ignore shutdown callback errors.
          }
        }, 350);
        timer.unref?.();
      }
      return;
    }

    if (pathname === '/api/coop/double-esc') {
      if (!coop) {
        throw new CuaError('UNSUPPORTED', 'Coop coordinator unavailable');
      }
      const resEsc = coop.handleDoubleEsc();
      sendJson(res, 200, { ok: true, ...resEsc, coop: coop.getState() });
      return;
    }

    if (pathname === '/api/agent/pause') {
      if (!coop) {
        throw new CuaError('UNSUPPORTED', 'Coop coordinator unavailable');
      }
      const body = await readJsonBody(req);
      const state = coop.pause({
        reason: typeof body.reason === 'string' ? body.reason : 'manual',
        note: typeof body.note === 'string' ? body.note : '',
      });
      sendJson(res, 200, { ok: true, coop: state });
      return;
    }

    if (pathname === '/api/agent/resume') {
      if (!coop) {
        throw new CuaError('UNSUPPORTED', 'Coop coordinator unavailable');
      }
      const body = await readJsonBody(req);
      const state = coop.resume({
        note: typeof body.note === 'string' ? body.note : '',
        abort: Boolean(body.abort),
        conversationId: typeof body.conversationId === 'string' ? body.conversationId : '',
      });
      sendJson(res, 200, { ok: true, coop: state });
      return;
    }

    if (pathname === '/api/agent/preflight') {
      if (!coop) {
        throw new CuaError('UNSUPPORTED', 'Coop coordinator unavailable');
      }
      const body = await readJsonBody(req);
      const tool = typeof body.tool === 'string' ? body.tool.trim() : '';
      if (!tool) {
        throw new CuaError('INVALID_ARGUMENT', 'tool must be a non-empty string');
      }
      const args = body.args && typeof body.args === 'object' && !Array.isArray(body.args) ? body.args : {};
      const pid = parsePositiveInt(body.pid);
      const windowId = parsePositiveInt(body.windowId ?? body.window_id);
      let app = typeof body.app === 'string' ? body.app.trim() : '';
      const foreground =
        typeof body.foreground === 'boolean' ? body.foreground : isForegroundToolCall(tool, args);
      let inVirtualDisplay =
        typeof body.inVirtualDisplay === 'boolean' ? body.inVirtualDisplay : undefined;
      let matchedWin = null;
      let title = typeof body.title === 'string' ? body.title.trim() : '';
      const url = typeof body.url === 'string' ? body.url.trim() : '';

      if ((pid || windowId) && (!app || !title || inVirtualDisplay === undefined)) {
        matchedWin =
          typeof findWindowByTarget === 'function'
            ? await findWindowByTarget({ pid, windowId, force: false })
            : null;
        if (matchedWin) {
          if (!app && matchedWin.appName) app = String(matchedWin.appName);
          if (!title && matchedWin.title) title = String(matchedWin.title);
          if (inVirtualDisplay === undefined) inVirtualDisplay = Boolean(matchedWin.inVirtualDisplay);
        }
      }

      const ac = new AbortController();
      const onDisconnect = () => {
        if (!res.writableEnded) ac.abort();
      };
      res.once('close', onDisconnect);
      req.socket?.once('close', onDisconnect);
      try {
        const targetDisplayKnown = Boolean(matchedWin) || (typeof body.inVirtualDisplay === 'boolean' && Boolean(pid || windowId));
        const resolvedInVirtual = Boolean(inVirtualDisplay);
        const result = await coop.preflight({
          tool,
          args,
          pid,
          windowId,
          app,
          title,
          url,
          foreground,
          targetDisplayKnown,
          inVirtualDisplay: resolvedInVirtual,
          conversationId:
            typeof body.conversationId === 'string'
              ? body.conversationId
              : typeof body.conversation_id === 'string'
                ? body.conversation_id
                : '',
          session: typeof body.session === 'string' ? body.session : '',
          signal: ac.signal,
        });
        sendJson(res, 200, { ok: true, inVirtualDisplay: resolvedInVirtual, foreground, app, ...result });
      } finally {
        res.off?.('close', onDisconnect);
        req.socket?.off?.('close', onDisconnect);
      }
      return;
    }

    if (pathname === '/api/guardrail/resolve') {
      if (!coop) {
        throw new CuaError('UNSUPPORTED', 'Coop coordinator unavailable');
      }
      const body = await readJsonBody(req);
      const resolvedRes = coop.resolveGuardrail({
        id: body.id,
        decision: body.decision,
      });
      if (!resolvedRes.found) {
        sendJson(res, 404, {
          ok: false,
          code: 'GUARDRAIL_NOT_FOUND',
          error: 'Pending guardrail not found or already resolved',
          coop: resolvedRes.coop,
        });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        resolved: resolvedRes.resolved,
        coop: resolvedRes.coop,
      });
      return;
    }

    if (pathname === '/api/annotate') {
      if (!coop) {
        throw new CuaError('UNSUPPORTED', 'Coop coordinator unavailable');
      }
      const body = await readJsonBody(req);
      const rawAction =
        typeof body.action === 'string' && body.action.trim()
          ? body.action.trim().toLowerCase()
          : Array.isArray(body.annotations)
            ? 'show'
            : '';
      if (rawAction !== 'show' && rawAction !== 'clear') {
        throw new CuaError('INVALID_ARGUMENT', 'action must be "show" or "clear"');
      }

      if (rawAction === 'clear') {
        coop.clearAnnotations({ reason: 'cmd' });
        const mode = process.platform === 'darwin' && pipManager ? 'overlay' : 'ui-fallback';
        sendJson(res, 200, {
          ok: true,
          action: 'clear',
          mode,
          coop: coop.getState(),
        });
        return;
      }

      const pid = parsePositiveInt(body.pid);
      const windowId = parsePositiveInt(body.windowId ?? body.window_id);
      const explicitDisplayId = parsePositiveInt(body.displayId ?? body.display_id);
      const durationMs = clampAnnotationDurationMs(body.durationMs ?? body.duration_ms);

      const space =
        (pid || windowId) && typeof resolveWindowCoordinateSpace === 'function'
          ? await resolveWindowCoordinateSpace({ pid, windowId })
          : { windowBounds: null, screenshotSize: null, displayId: null };
      const windowBounds = space.windowBounds || null;
      const screenshotSize = space.screenshotSize || null;
      const resolvedDisplayId = explicitDisplayId || space.displayId || null;

      const normalized = normalizeAnnotations(body.annotations, { windowBounds, screenshotSize });
      const helperRes =
        typeof pipManager?.showAnnotations === 'function'
          ? pipManager.showAnnotations({
              annotations: normalized,
              displayId: resolvedDisplayId,
              durationMs,
            })
          : { ok: true, mode: 'ui-fallback', count: normalized.length, durationMs };
      const mode = helperRes?.mode === 'overlay' ? 'overlay' : 'ui-fallback';

      coop.setAnnotations({
        annotations: normalized,
        pid,
        windowId,
        displayId: resolvedDisplayId,
        windowBounds,
        durationMs,
        mode,
      });

      sendJson(res, 200, {
        ok: true,
        action: 'show',
        mode,
        count: normalized.length,
        durationMs,
        annotations: normalized,
        coop: coop.getState(),
      });
      return;
    }

    if (pathname === '/api/coop/step/wait') {
      if (!coop) {
        throw new CuaError('UNSUPPORTED', 'Coop coordinator unavailable');
      }
      const body = await readJsonBody(req);
      const instruction = typeof body.instruction === 'string' ? body.instruction : '';
      const pid = parsePositiveInt(body.pid);
      const windowId = parsePositiveInt(body.windowId ?? body.window_id);
      const step = body.step;
      const totalSteps = body.totalSteps ?? body.total_steps;
      const timeoutSec = body.timeoutSec ?? body.timeout_sec;
      const detectWindowChange =
        body.detectWindowChange !== undefined
          ? body.detectWindowChange !== false
          : body.detect_window_change !== false;
      const conversationId =
        typeof body.conversationId === 'string'
          ? body.conversationId
          : typeof body.conversation_id === 'string'
            ? body.conversation_id
            : '';

      const readWindowSnapshot =
        pid && windowId && bridge && typeof bridge.callTool === 'function'
          ? async ({ pid: targetPid, windowId: targetWid }) => {
              const stateRes = await bridge.callTool(
                'get_window_state',
                {
                  pid: targetPid,
                  window_id: targetWid,
                  include_screenshot: false,
                  tree_format: 'markdown',
                  timeout_ms: 800,
                },
                { timeoutMs: 1_200 },
              );
              const sc = extractStructuredContent(stateRes) || {};
              let treeMarkdown = typeof sc.tree_markdown === 'string' ? sc.tree_markdown : '';
              if (!treeMarkdown && Array.isArray(stateRes?.content)) {
                const textItem = stateRes.content.find((c) => c?.type === 'text' && typeof c.text === 'string');
                if (textItem) treeMarkdown = textItem.text;
              }
              return {
                ui_tree_revision: sc.ui_tree_revision,
                window_title: sc.window_title ?? sc.title ?? '',
                tree_markdown: treeMarkdown,
              };
            }
          : null;

      const ac = new AbortController();
      const onDisconnect = () => {
        if (!res.writableEnded) ac.abort();
      };
      res.once('close', onDisconnect);
      req.socket?.once('close', onDisconnect);
      try {
        const result = await coop.waitForUserStep({
          instruction,
          pid,
          windowId,
          step,
          totalSteps,
          timeoutSec,
          detectWindowChange,
          conversationId,
          signal: ac.signal,
          readWindowSnapshot,
        });
        sendJson(res, 200, { ...result, coop: coop.getState() });
      } finally {
        res.off?.('close', onDisconnect);
        req.socket?.off?.('close', onDisconnect);
      }
      return;
    }

    if (pathname === '/api/coop/step/resolve') {
      if (!coop) {
        throw new CuaError('UNSUPPORTED', 'Coop coordinator unavailable');
      }
      const body = await readJsonBody(req);
      const resolvedRes = coop.resolveUserStep({
        id: body.id,
        action: body.action,
        note: typeof body.note === 'string' ? body.note : '',
      });
      if (!resolvedRes.found) {
        sendJson(res, 404, {
          ok: false,
          code: 'GUIDED_STEP_NOT_FOUND',
          error: 'Active guided step not found or already resolved',
          coop: resolvedRes.coop,
        });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        resolved: resolvedRes.resolved,
        coop: resolvedRes.coop,
      });
      return;
    }

    if (pathname === '/api/coop/watchdog/dismiss') {
      if (!coop) {
        throw new CuaError('UNSUPPORTED', 'Coop coordinator unavailable');
      }
      const body = await readJsonBody(req);
      const cleanId = typeof body.id === 'string' ? body.id.trim() : '';
      if (!cleanId) {
        throw new CuaError('INVALID_ARGUMENT', 'watchdog alert id must be a non-empty string');
      }
      let dismissRes;
      if (watchdog && typeof watchdog.dismiss === 'function') {
        dismissRes = watchdog.dismiss(cleanId);
      } else {
        const current = coop.getWatchdogAlert?.();
        if (current && current.id === cleanId) {
          coop.setWatchdogAlert?.(null);
          dismissRes = { found: true, dismissedId: cleanId };
        } else {
          dismissRes = { found: false };
        }
      }
      if (!dismissRes?.found) {
        sendJson(res, 404, {
          ok: false,
          code: 'WATCHDOG_ALERT_NOT_FOUND',
          error: 'Active watchdog alert not found or already dismissed',
          coop: coop.getState(),
        });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        dismissedId: dismissRes.dismissedId || cleanId,
        coop: coop.getState(),
      });
      return;
    }

    if (pathname === '/api/takeover/handback') {
      if (!coop) {
        throw new CuaError('UNSUPPORTED', 'Coop coordinator unavailable');
      }
      const body = await readJsonBody(req);
      const hb = coop.handbackTakeover({
        note: typeof body.note === 'string' ? body.note : '',
        resumeAgent: body.resumeAgent !== false,
        conversationId: typeof body.conversationId === 'string' ? body.conversationId : '',
      });
      sendJson(res, 200, {
        ok: true,
        handbackNote: hb.handbackNote,
        resumed: hb.resumed,
        actionCount: hb.actionCount,
        coop: hb.coop,
      });
      return;
    }

    if (pathname === '/api/takeover/input') {
      const body = await readJsonBody(req);
      const pid = parsePositiveInt(body.pid);
      const windowId = parsePositiveInt(body.windowId ?? body.window_id);
      if (!pid || !windowId) {
        throw new CuaError('INVALID_TARGET', 'pid and windowId must be positive integers');
      }
      const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
      if (!TAKEOVER_ACTIONS.has(action)) {
        throw new CuaError(
          'INVALID_ARGUMENT',
          'action must be one of click, double_click, right_click, drag, scroll, type_text, press_key, hotkey',
        );
      }

      let toolName = action;
      let toolArgs = {
        pid,
        window_id: windowId,
        delivery_mode: 'background',
        session: SESSION_LABEL,
      };

      const hasNorm =
        (body.nx !== undefined && body.nx !== null && body.nx !== '') ||
        (body.ny !== undefined && body.ny !== null && body.ny !== '');
      const hasRawXY =
        (body.x !== undefined && body.x !== null && body.x !== '') ||
        (body.y !== undefined && body.y !== null && body.y !== '');
      const hasDragNorm =
        (body.fromNx !== undefined && body.fromNx !== null && body.fromNx !== '') ||
        (body.fromNy !== undefined && body.fromNy !== null && body.fromNy !== '') ||
        (body.toNx !== undefined && body.toNx !== null && body.toNx !== '') ||
        (body.toNy !== undefined && body.toNy !== null && body.toNy !== '');
      const rawFromX = body.fromX ?? body.from_x;
      const rawFromY = body.fromY ?? body.from_y;
      const rawToX = body.toX ?? body.to_x;
      const rawToY = body.toY ?? body.to_y;
      const hasDragRaw =
        (rawFromX !== undefined && rawFromX !== null && rawFromX !== '') ||
        (rawFromY !== undefined && rawFromY !== null && rawFromY !== '') ||
        (rawToX !== undefined && rawToX !== null && rawToX !== '') ||
        (rawToY !== undefined && rawToY !== null && rawToY !== '');

      const isScreenshotContextMissingError = (err) => {
        if (!err || typeof err !== 'object') return false;
        const code = String(err.code || err.details?.code || err.details?.refusal?.code || '').toLowerCase();
        if (code === 'screenshot_context_missing') return true;
        const msg = String(err.message || err.details?.message || err.details?.refusal?.message || '');
        return /screenshot_context_missing/i.test(msg);
      };

      const resolveTakeoverPoint = async ({ force = false } = {}) => {
        if (hasNorm) {
          const nx = parseNormalizedUnitCoord(body.nx, 'nx');
          const ny = parseNormalizedUnitCoord(body.ny, 'ny');
          const space =
            typeof resolveWindowCoordinateSpace === 'function'
              ? await resolveWindowCoordinateSpace({ pid, windowId, force, groundInput: true })
              : null;
          const sw = Number(space?.screenshotSize?.width || 0);
          const sh = Number(space?.screenshotSize?.height || 0);
          if (!Number.isFinite(sw) || sw <= 0 || !Number.isFinite(sh) || sh <= 0) {
            throw new CuaError(
              'INVALID_TARGET',
              'Unable to map normalized takeover coordinates: target window screenshot dimensions unavailable',
            );
          }
          return {
            x: Math.max(0, Math.min(sw, Math.round(nx * sw))),
            y: Math.max(0, Math.min(sh, Math.round(ny * sh))),
          };
        }
        if (force && typeof resolveWindowCoordinateSpace === 'function') {
          await resolveWindowCoordinateSpace({ pid, windowId, force: true, groundInput: true });
        }
        return {
          x: parseTakeoverCoord(body.x, 'x'),
          y: parseTakeoverCoord(body.y, 'y'),
        };
      };

      const resolveTakeoverDrag = async ({ force = false } = {}) => {
        if (hasDragNorm) {
          const fromNx = parseNormalizedUnitCoord(body.fromNx, 'fromNx');
          const fromNy = parseNormalizedUnitCoord(body.fromNy, 'fromNy');
          const toNx = parseNormalizedUnitCoord(body.toNx, 'toNx');
          const toNy = parseNormalizedUnitCoord(body.toNy, 'toNy');
          const space =
            typeof resolveWindowCoordinateSpace === 'function'
              ? await resolveWindowCoordinateSpace({ pid, windowId, force, groundInput: true })
              : null;
          const sw = Number(space?.screenshotSize?.width || 0);
          const sh = Number(space?.screenshotSize?.height || 0);
          if (!Number.isFinite(sw) || sw <= 0 || !Number.isFinite(sh) || sh <= 0) {
            throw new CuaError(
              'INVALID_TARGET',
              'Unable to map normalized takeover drag coordinates: target window screenshot dimensions unavailable',
            );
          }
          return {
            from_x: Math.max(0, Math.min(sw, Math.round(fromNx * sw))),
            from_y: Math.max(0, Math.min(sh, Math.round(fromNy * sh))),
            to_x: Math.max(0, Math.min(sw, Math.round(toNx * sw))),
            to_y: Math.max(0, Math.min(sh, Math.round(toNy * sh))),
          };
        }
        if (force && typeof resolveWindowCoordinateSpace === 'function') {
          await resolveWindowCoordinateSpace({ pid, windowId, force: true, groundInput: true });
        }
        return {
          from_x: parseTakeoverCoord(rawFromX, 'fromX'),
          from_y: parseTakeoverCoord(rawFromY, 'fromY'),
          to_x: parseTakeoverCoord(rawToX, 'toX'),
          to_y: parseTakeoverCoord(rawToY, 'toY'),
        };
      };

      if (action === 'click' || action === 'double_click' || action === 'right_click') {
        const pt = await resolveTakeoverPoint();
        toolArgs.x = pt.x;
        toolArgs.y = pt.y;
      } else if (action === 'drag') {
        if (!hasDragNorm && !hasDragRaw) {
          throw new CuaError(
            'INVALID_ARGUMENT',
            'drag requires normalized (fromNx/fromNy/toNx/toNy) or raw (fromX/fromY/toX/toY) coordinates',
          );
        }
        const coords = await resolveTakeoverDrag();
        toolArgs.from_x = coords.from_x;
        toolArgs.from_y = coords.from_y;
        toolArgs.to_x = coords.to_x;
        toolArgs.to_y = coords.to_y;

        if (body.button !== undefined && body.button !== null && body.button !== '') {
          const btn = typeof body.button === 'string' ? body.button.trim().toLowerCase() : '';
          if (!DRAG_BUTTONS.has(btn)) {
            throw new CuaError('INVALID_ARGUMENT', 'drag button must be one of left, right, middle');
          }
          toolArgs.button = btn;
        }

        const rawDuration = body.durationMs ?? body.duration_ms;
        if (rawDuration !== undefined && rawDuration !== null && rawDuration !== '') {
          const dur = Number(rawDuration);
          if (!Number.isFinite(dur) || dur < 0) {
            throw new CuaError('INVALID_ARGUMENT', 'durationMs must be a finite non-negative number');
          }
          toolArgs.duration_ms = Math.max(50, Math.min(3000, Math.round(dur)));
        } else {
          toolArgs.duration_ms = 320;
        }

        const rawMods = body.modifiers !== undefined ? body.modifiers : body.modifier;
        if (rawMods !== undefined && rawMods !== null) {
          if (!Array.isArray(rawMods) || rawMods.length > 4) {
            throw new CuaError('INVALID_ARGUMENT', 'modifiers must be an array of up to 4 modifier names');
          }
          const cleanMods = [];
          for (const m of rawMods) {
            const canonical = typeof m === 'string' ? canonicalizeCuaKey(m) : '';
            if (!DRAG_MODIFIERS.has(canonical)) {
              throw new CuaError('INVALID_ARGUMENT', `Invalid drag modifier: ${String(m)}`);
            }
            if (!cleanMods.includes(canonical)) cleanMods.push(canonical);
          }
          if (cleanMods.length > 0) {
            // Matches real cua-driver `drag` schema: array field named `modifier` (NOT `modifiers`).
            toolArgs.modifier = cleanMods;
          }
        }
      } else if (action === 'scroll') {
        let direction = '';
        let amount = 3;
        if (typeof body.direction === 'string' && body.direction.trim()) {
          const dir = body.direction.trim().toLowerCase();
          if (!SCROLL_DIRECTIONS.has(dir)) {
            throw new CuaError('INVALID_ARGUMENT', 'direction must be one of up, down, left, right');
          }
          direction = dir;
          if (body.amount !== undefined && body.amount !== null && body.amount !== '') {
            const rawAmt = Number(body.amount);
            if (!Number.isFinite(rawAmt) || rawAmt < 1 || rawAmt > 50) {
              throw new CuaError('INVALID_ARGUMENT', 'amount must be between 1 and 50');
            }
            amount = Math.round(rawAmt);
          }
        } else {
          const dx = body.dx === undefined || body.dx === null || body.dx === '' ? 0 : Number(body.dx);
          const dy = body.dy === undefined || body.dy === null || body.dy === '' ? 0 : Number(body.dy);
          if (!Number.isFinite(dx) || !Number.isFinite(dy) || Math.abs(dx) > 5000 || Math.abs(dy) > 5000) {
            throw new CuaError('INVALID_ARGUMENT', 'dx and dy must be finite numbers within -5000..5000');
          }
          if (dx === 0 && dy === 0) {
            throw new CuaError('INVALID_ARGUMENT', 'scroll requires non-zero dx/dy or explicit direction');
          }
          if (Math.abs(dy) >= Math.abs(dx)) {
            direction = dy > 0 ? 'down' : 'up';
            amount = Math.max(1, Math.min(50, Math.round(Math.abs(dy) / 40) || 1));
          } else {
            direction = dx > 0 ? 'right' : 'left';
            amount = Math.max(1, Math.min(50, Math.round(Math.abs(dx) / 40) || 1));
          }
        }
        toolArgs.direction = direction;
        toolArgs.amount = amount;
        if (hasNorm || hasRawXY) {
          const pt = await resolveTakeoverPoint();
          toolArgs.x = pt.x;
          toolArgs.y = pt.y;
        }
      } else if (action === 'type_text') {
        if (typeof body.text !== 'string' || body.text.length === 0 || body.text.length > 2000 || body.text.includes('\0')) {
          throw new CuaError('INVALID_ARGUMENT', 'text must be a non-empty string (<= 2000 chars) without NUL');
        }
        toolArgs.text = body.text;
        if (hasNorm || hasRawXY) {
          const pt = await resolveTakeoverPoint();
          toolArgs.x = pt.x;
          toolArgs.y = pt.y;
        }
      } else if (action === 'press_key') {
        if (typeof body.key !== 'string') {
          throw new CuaError('INVALID_ARGUMENT', 'key must be a non-empty string');
        }
        const key = body.key.trim();
        if (!key || key.length > 32 || CONTROL_CHAR_RE.test(key)) {
          throw new CuaError('INVALID_ARGUMENT', 'key must be 1..32 non-control characters');
        }
        toolArgs.key = key;
        if (body.modifiers !== undefined && body.modifiers !== null) {
          if (!Array.isArray(body.modifiers) || body.modifiers.length > 4) {
            throw new CuaError('INVALID_ARGUMENT', 'modifiers must be an array of up to 4 modifier names');
          }
          const cleanMods = [];
          for (const m of body.modifiers) {
            const norm = typeof m === 'string' ? m.trim().toLowerCase() : '';
            if (!TAKEOVER_MODIFIERS.has(norm)) {
              throw new CuaError('INVALID_ARGUMENT', `Invalid modifier: ${String(m)}`);
            }
            const canonical =
              norm === 'command' || norm === 'meta'
                ? 'cmd'
                : norm === 'control'
                  ? 'ctrl'
                  : norm === 'alt'
                    ? 'option'
                    : norm;
            if (!cleanMods.includes(canonical)) cleanMods.push(canonical);
          }
          if (cleanMods.length > 0) {
            toolArgs.modifiers = cleanMods;
          }
        }
      } else if (action === 'hotkey') {
        if (!Array.isArray(body.keys) || body.keys.length < 2 || body.keys.length > 5) {
          throw new CuaError('INVALID_ARGUMENT', 'hotkey keys must be an array of 2..5 key tokens');
        }
        const cleanKeys = [];
        let nonModifierCount = 0;
        for (const rawKey of body.keys) {
          if (typeof rawKey !== 'string') {
            throw new CuaError('INVALID_ARGUMENT', 'hotkey keys must be non-empty strings');
          }
          const trimmed = rawKey.trim();
          if (!trimmed || trimmed.length > 32 || CONTROL_CHAR_RE.test(trimmed)) {
            throw new CuaError('INVALID_ARGUMENT', 'each hotkey token must be 1..32 non-control characters');
          }
          const canonical = canonicalizeCuaKey(trimmed);
          if (!canonical) {
            throw new CuaError('INVALID_ARGUMENT', 'hotkey token cannot be empty');
          }
          if (HOTKEY_MODIFIERS.has(canonical)) {
            if (!cleanKeys.includes(canonical)) cleanKeys.push(canonical);
          } else {
            nonModifierCount += 1;
            cleanKeys.push(canonical);
          }
        }
        if (cleanKeys.length < 2 || cleanKeys.length > 5 || nonModifierCount < 1) {
          throw new CuaError(
            'INVALID_ARGUMENT',
            'hotkey requires 2..5 key tokens including at least one non-modifier key',
          );
        }
        toolArgs.keys = cleanKeys;
        if (hasNorm || hasRawXY) {
          const pt = await resolveTakeoverPoint();
          toolArgs.x = pt.x;
          toolArgs.y = pt.y;
        }
      }

      let toolRes;
      try {
        toolRes = await bridge.callTool(toolName, toolArgs);
      } catch (err) {
        if (action === 'drag' && (hasDragNorm || hasDragRaw) && isScreenshotContextMissingError(err)) {
          const coords = await resolveTakeoverDrag({ force: true });
          toolArgs.from_x = coords.from_x;
          toolArgs.from_y = coords.from_y;
          toolArgs.to_x = coords.to_x;
          toolArgs.to_y = coords.to_y;
          toolRes = await bridge.callTool(toolName, toolArgs);
        } else if (action !== 'drag' && (hasNorm || hasRawXY) && isScreenshotContextMissingError(err)) {
          const pt = await resolveTakeoverPoint({ force: true });
          toolArgs.x = pt.x;
          toolArgs.y = pt.y;
          toolRes = await bridge.callTool(toolName, toolArgs);
        } else {
          throw err;
        }
      }
      capture.clearCache();

      let targetApp = '';
      if (typeof findWindowByTarget === 'function') {
        const win = await findWindowByTarget({ pid, windowId, force: false }).catch(() => null);
        if (win?.appName) targetApp = String(win.appName);
      }
      const takeoverSummary =
        coop?.recordTakeoverAction?.({
          action,
          pid,
          windowId,
          app: targetApp,
          ...(action === 'type_text'
            ? { charCount: body.text.length }
            : action === 'drag'
              ? {
                  fromX: toolArgs.from_x,
                  fromY: toolArgs.from_y,
                  toX: toolArgs.to_x,
                  toY: toolArgs.to_y,
                  button: toolArgs.button,
                  modifiers: toolArgs.modifier,
                }
              : action === 'hotkey'
                ? { keys: toolArgs.keys }
                : action === 'press_key'
                  ? { key: toolArgs.key, modifiers: toolArgs.modifiers }
                  : action === 'scroll'
                    ? { direction: toolArgs.direction, amount: toolArgs.amount }
                    : { x: toolArgs.x, y: toolArgs.y }),
        }) ?? null;

      sendJson(res, 200, {
        ok: true,
        action,
        pid,
        windowId,
        result: extractStructuredContent(toolRes),
        takeoverSummary,
      });
      return;
    }

    if (pathname === '/api/timeline/replay') {
      const body = await readJsonBody(req);
      const conversationId = typeof body.conversationId === 'string' ? body.conversationId.trim() : '';
      let steps = Array.isArray(body.steps) ? body.steps : null;
      if (!steps) {
        const entries =
          typeof pipManager?.getActivityLog === 'function'
            ? pipManager.getActivityLog({ limit: 40, conversationId })
            : [];
        const exported = generateActivityExport(entries, { format: 'run_steps' });
        steps = Array.isArray(exported?.payload?.steps) ? exported.payload.steps : [];
      }
      if (!steps || steps.length === 0) {
        sendJson(res, 400, {
          ok: false,
          code: 'NO_REPLAYABLE_STEPS',
          error: 'No replayable action steps found in the current timeline',
        });
        return;
      }
      const pipSt = getPipStatus?.() || {};
      const pid = parsePositiveInt(body.pid) || pipSt.activeTarget?.pid || null;
      const windowId = parsePositiveInt(body.windowId ?? body.window_id) || pipSt.activeTarget?.windowId || null;
      const matchedWin =
        (pid || windowId) && typeof findWindowByTarget === 'function'
          ? await findWindowByTarget({ pid, windowId, force: false }).catch(() => null)
          : null;
      const ac = new AbortController();
      const onDisconnect = () => {
        if (!res.writableEnded) ac.abort();
      };
      res.once('close', onDisconnect);
      req.socket?.once('close', onDisconnect);
      try {
        const replayRes = await executeStepsWithPreflight({
          steps,
          paramValues: body.paramValues || body.params || {},
          pid,
          windowId,
          app: typeof body.app === 'string' && body.app ? body.app : matchedWin?.appName || pipSt.activeTarget?.appName || '',
          title: matchedWin?.title || '',
          inVirtualDisplay: Boolean(matchedWin?.inVirtualDisplay),
          targetDisplayKnown: Boolean(matchedWin),
          bridge,
          coop,
          conversationId,
          session: SESSION_LABEL,
          signal: ac.signal,
        });
        capture.clearCache();
        onStateMutated?.('timeline_replayed');
        sendJson(res, 200, replayRes);
      } finally {
        res.off?.('close', onDisconnect);
        req.socket?.off?.('close', onDisconnect);
      }
      return;
    }

    if (pathname === '/api/macros/save') {
      if (!macroStore) {
        throw new CuaError('UNSUPPORTED', 'Macro store unavailable');
      }
      const body = await readJsonBody(req);
      let steps = Array.isArray(body.steps) ? body.steps : null;
      let app = typeof body.app === 'string' ? body.app.trim() : '';
      if (!steps || body.fromTimeline === true) {
        const conversationId = typeof body.conversationId === 'string' ? body.conversationId.trim() : '';
        const entries =
          typeof pipManager?.getActivityLog === 'function'
            ? pipManager.getActivityLog({ limit: 40, conversationId })
            : [];
        const exported = generateActivityExport(entries, { format: 'run_steps' });
        steps = Array.isArray(exported?.payload?.steps) ? exported.payload.steps : [];
        if (!app && entries.length > 0) {
          const lastWithApp = [...entries].reverse().find((e) => e.app);
          if (lastWithApp?.app) app = lastWithApp.app;
        }
      }
      const macro = macroStore.save({
        id: body.id || '',
        name: body.name || '',
        description: body.description || '',
        app,
        steps: steps || [],
      });
      onStateMutated?.('macros_updated');
      sendJson(res, 200, { ok: true, macro, macros: macroStore.list() });
      return;
    }

    if (pathname === '/api/macros/delete') {
      if (!macroStore) {
        throw new CuaError('UNSUPPORTED', 'Macro store unavailable');
      }
      const body = await readJsonBody(req);
      const delRes = macroStore.remove(body.id);
      if (!delRes.deleted) {
        sendJson(res, 404, { ok: false, code: 'MACRO_NOT_FOUND', error: 'Macro not found' });
        return;
      }
      onStateMutated?.('macros_updated');
      sendJson(res, 200, { ok: true, deleted: true, id: delRes.id, macros: macroStore.list() });
      return;
    }

    if (pathname === '/api/macros/run') {
      if (!macroStore) {
        throw new CuaError('UNSUPPORTED', 'Macro store unavailable');
      }
      const body = await readJsonBody(req);
      const macro = macroStore.findByIdOrName(body.id || body.name || '');
      if (!macro) {
        sendJson(res, 404, { ok: false, code: 'MACRO_NOT_FOUND', error: 'Saved macro not found' });
        return;
      }
      const pipSt = getPipStatus?.() || {};
      const pid = parsePositiveInt(body.pid) || pipSt.activeTarget?.pid || null;
      const windowId = parsePositiveInt(body.windowId ?? body.window_id) || pipSt.activeTarget?.windowId || null;
      const matchedWin =
        (pid || windowId) && typeof findWindowByTarget === 'function'
          ? await findWindowByTarget({ pid, windowId, force: false }).catch(() => null)
          : null;
      const ac = new AbortController();
      const onDisconnect = () => {
        if (!res.writableEnded) ac.abort();
      };
      res.once('close', onDisconnect);
      req.socket?.once('close', onDisconnect);
      try {
        const runRes = await executeStepsWithPreflight({
          steps: macro.steps,
          paramValues: body.paramValues || body.params || {},
          pid,
          windowId,
          app: matchedWin?.appName || macro.app || pipSt.activeTarget?.appName || '',
          title: matchedWin?.title || '',
          inVirtualDisplay: Boolean(matchedWin?.inVirtualDisplay),
          targetDisplayKnown: Boolean(matchedWin),
          bridge,
          coop,
          conversationId: typeof body.conversationId === 'string' ? body.conversationId : '',
          session: SESSION_LABEL,
          signal: ac.signal,
        });
        if (runRes.ok) {
          macroStore.recordRun(macro.id);
        }
        capture.clearCache();
        onStateMutated?.('macro_executed');
        sendJson(res, 200, {
          ...runRes,
          macro: macroStore.get(macro.id) || macro,
        });
      } finally {
        res.off?.('close', onDisconnect);
        req.socket?.off?.('close', onDisconnect);
      }
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
  };
}

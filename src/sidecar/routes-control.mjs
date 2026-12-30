// Admin-scoped POST control route handlers for AGY Computer Use Sidecar (`src/sidecar/routes-control.mjs`).

import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { CuaError, extractStructuredContent, validateSessionId } from '../cua/bridge.mjs';
import {
  DEFAULT_EXPANDED_DIMENSION,
  DEFAULT_VIRTUAL_DISPLAY,
  SESSION_LABEL,
} from '../shared/constants.mjs';
import { readJsonBody, sendJson } from './http-utils.mjs';
import { createAdminRouteHandler, resolveMacAppBundlePath } from './routes-admin.mjs';
import { createCoopRouteHandler } from './routes-coop.mjs';

export { resolveMacAppBundlePath };

const execFileAsync = promisify(execFile);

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
  const display =
    screenSize && typeof screenSize === 'object' && screenSize.display && typeof screenSize.display === 'object'
      ? screenSize.display
      : screenSize;
  const rawW = Number(display?.width ?? display?.screen_width);
  const rawH = Number(display?.height ?? display?.screen_height);
  const screenW = Math.max(800, Number.isFinite(rawW) && rawW > 0 ? rawW : 1440);
  const screenH = Math.max(600, Number.isFinite(rawH) && rawH > 0 ? rawH : 900);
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

  const handleAdminRoute = createAdminRouteHandler({
    options,
    bridge,
    discovery,
    capture,
    settingsStore,
    auth,
    hostInjector,
    pipManager,
    watchdog,
    popoutLauncher,
    pluginUpdater,
    updateCoordinator,
    getActualOrigin,
    getPipStatus,
    invalidateWindowCoordCache,
    clearToolsCatalogCache,
    invalidateDriverStatusCache,
    onStateMutated,
    onUpdateApplied,
    onReloadRequested,
  });

  const handleCoopRoute = createCoopRouteHandler({
    bridge,
    capture,
    pipManager,
    coop,
    watchdog,
    macroStore,
    getPipStatus,
    findWindowByTarget,
    resolveWindowCoordinateSpace,
    onStateMutated,
  });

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
        bridge.callTool('get_desktop_state', { metadata_only: 'display' }).catch(() => null),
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

    if (await handleAdminRoute(req, res, pathname)) {
      return;
    }

    if (await handleCoopRoute(req, res, pathname)) {
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
  };
}

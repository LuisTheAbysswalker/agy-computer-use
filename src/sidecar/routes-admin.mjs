// Admin-scoped Settings, Diagnostics, Permissions, Host & Update POST routes (`src/sidecar/routes-admin.mjs`).

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CuaError } from '../cua/bridge.mjs';
import { PLUGIN_VERSION } from '../shared/constants.mjs';
import { readJsonBody, sendJson } from './http-utils.mjs';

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

function scheduleDeferredHostReload({ delayMs, reloadHost, hostInjector, onDone }) {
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
      onDone?.();
    } catch {
      // Ignore shutdown callback errors.
    }
  }, delayMs);
  timer.unref?.();
}

export function createAdminRouteHandler({
  options = {},
  bridge,
  discovery,
  capture,
  settingsStore,
  auth,
  hostInjector,
  pipManager,
  watchdog = null,
  popoutLauncher,
  pluginUpdater,
  updateCoordinator,
  getActualOrigin,
  getPipStatus,
  invalidateWindowCoordCache = null,
  clearToolsCatalogCache,
  invalidateDriverStatusCache = null,
  onStateMutated = null,
  onUpdateApplied,
  onReloadRequested,
}) {
  return async function handleAdminRoute(req, res, pathname) {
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
      return true;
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
      return true;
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
      return true;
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
      return true;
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
      return true;
    }

    if (pathname === '/api/permissions/grant') {
      if (process.platform !== 'darwin' && !options.allowNonMacDisplay) {
        sendJson(res, 400, {
          ok: false,
          code: 'UNSUPPORTED_PLATFORM',
          error: 'Permissions grant guide is macOS only',
        });
        return true;
      }
      if (typeof bridge.launchPermissionsGrant !== 'function') {
        throw new CuaError('UNSUPPORTED', 'Permission grant launcher unavailable');
      }
      const resLaunch = bridge.launchPermissionsGrant();
      sendJson(res, 200, { ok: true, ...resLaunch });
      return true;
    }

    if (pathname === '/api/permissions/open' || pathname === '/api/permissions/screen-recording') {
      if (process.platform !== 'darwin' && !options.allowNonMacDisplay) {
        sendJson(res, 400, {
          ok: false,
          code: 'UNSUPPORTED_PLATFORM',
          error: 'macOS privacy settings are macOS only',
        });
        return true;
      }
      const body =
        pathname === '/api/permissions/screen-recording'
          ? { target: 'antigravity_screen_recording' }
          : await readJsonBody(req);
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
        return true;
      }
      if (typeof options.openPermissionTarget === 'function') {
        const customRes = await options.openPermissionTarget(target);
        sendJson(res, 200, { ok: true, target, ...customRes });
        return true;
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
        return true;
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
          return true;
        }
        const child = spawn('open', ['-R', appPath], { detached: true, stdio: 'ignore' });
        child.on?.('error', () => {});
        child.unref?.();
        sendJson(res, 200, { ok: true, revealed: true, target, path: appPath });
        return true;
      }
      return true;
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
      return true;
    }

    if (pathname === '/api/host/open-settings') {
      if (hostInjector) {
        const resOpen = await hostInjector.openSettingsInHost();
        if (resOpen.opened) {
          sendJson(res, 200, { ok: true, openedInHost: true });
          return true;
        }
      }
      const settingsUrl = `${getActualOrigin()}/settings?token=${encodeURIComponent(auth.adminToken)}`;
      const launch = popoutLauncher(settingsUrl, { width: 980, height: 700 });
      sendJson(res, 200, { ok: true, openedInHost: false, ...launch });
      return true;
    }

    if (pathname === '/api/host/reload') {
      if (!hostInjector || typeof hostInjector.reloadHostTargets !== 'function') {
        sendJson(res, 200, { ok: true, refreshed: false, reloadedCount: 0, reason: 'cdp_disabled' });
        return true;
      }
      const resReload = await hostInjector.reloadHostTargets({ ignoreCache: true });
      sendJson(res, 200, { ok: true, ...resReload });
      return true;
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
      scheduleDeferredHostReload({
        delayMs: 300,
        reloadHost,
        hostInjector,
        onDone: () => onReloadRequested?.({ reason: 'manual_reload' }),
      });
      return true;
    }

    if (pathname === '/api/update/check') {
      const body = await readJsonBody(req);
      const force = Boolean(body.force);
      const checkRes = await pluginUpdater.checkForUpdate({ force });
      updateCoordinator.publishUpdateNotice(checkRes);
      sendJson(res, 200, { ok: true, ...checkRes });
      return true;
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
        scheduleDeferredHostReload({
          delayMs: 350,
          reloadHost: true,
          hostInjector,
          onDone: () => onUpdateApplied?.(applyRes),
        });
      }
      return true;
    }

    return false;
  };
}

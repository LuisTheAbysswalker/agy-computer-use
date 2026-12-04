// Background update check, sidebar notice publishing, and idle auto-hot-update coordinator (`src/sidecar/update-coordinator.mjs`).

import { PLUGIN_VERSION } from '../shared/constants.mjs';
import { isSameMajorVersion } from '../shared/updater.mjs';

export function createUpdateCoordinator({
  pluginUpdater = null,
  settingsStore,
  hostInjector = null,
  pipManager = null,
  onUpdateApplied = null,
  isClosing = () => false,
  startupDelayMs = 15_000,
  periodicMs = 12 * 3600_000,
  idleHotUpdateGraceMs = 30_000,
  idleHotUpdateRetryMs = 30_000,
} = {}) {
  let latestUpdateNotice = null;
  let updateStartupTimer = null;
  let updatePeriodicTimer = null;
  let idleHotUpdateTimer = null;
  let backgroundUpdateInFlight = false;
  let autoInstallInFlight = false;
  let autoInstalledVersion = '';

  function clearIdleHotUpdateTimer() {
    if (idleHotUpdateTimer) {
      clearTimeout(idleHotUpdateTimer);
      idleHotUpdateTimer = null;
    }
  }

  function isSafeToAutoHotUpdate() {
    if (isClosing() || autoInstallInFlight) return false;
    const s = settingsStore.get();
    if (s.autoCheckUpdates === false || s.autoInstallUpdates !== true) return false;
    if (!latestUpdateNotice || !latestUpdateNotice.hasUpdate || latestUpdateNotice.dirtyWorkingTree) {
      return false;
    }
    const targetVer = latestUpdateNotice.latestVersion;
    if (!targetVer || targetVer === autoInstalledVersion) return false;
    if (!isSameMajorVersion(latestUpdateNotice.currentVersion || PLUGIN_VERSION, targetVer)) return false;
    if (pipManager) {
      if (typeof pipManager.hasActiveRuns === 'function' && pipManager.hasActiveRuns()) return false;
      if (typeof pipManager.getRecordingStatus === 'function') {
        const recSt = pipManager.getRecordingStatus();
        if (recSt && (recSt.active || recSt.starting || recSt.stopping)) return false;
      }
      const pipSt = pipManager.getStatus();
      if (pipSt.visible || pipSt.expanded || pipSt.inflightCount > 0) return false;
      if (pipSt.lastActivityAt && Date.now() - pipSt.lastActivityAt < idleHotUpdateGraceMs) return false;
    }
    return true;
  }

  async function maybeAutoInstallUpdate() {
    clearIdleHotUpdateTimer();
    if (isClosing() || autoInstallInFlight || !pluginUpdater) return false;
    const s = settingsStore.get();
    if (s.autoCheckUpdates === false || s.autoInstallUpdates !== true) return false;
    if (!latestUpdateNotice || !latestUpdateNotice.hasUpdate || latestUpdateNotice.dirtyWorkingTree) {
      return false;
    }
    const targetVer = latestUpdateNotice.latestVersion;
    if (!targetVer || targetVer === autoInstalledVersion) return false;
    if (!isSameMajorVersion(latestUpdateNotice.currentVersion || PLUGIN_VERSION, targetVer)) return false;

    if (!isSafeToAutoHotUpdate()) {
      idleHotUpdateTimer = setTimeout(() => {
        idleHotUpdateTimer = null;
        void maybeAutoInstallUpdate();
      }, idleHotUpdateRetryMs);
      idleHotUpdateTimer.unref?.();
      return false;
    }

    autoInstallInFlight = true;
    autoInstalledVersion = targetVer;
    try {
      const applyRes = await pluginUpdater.applyUpdate();
      if (applyRes?.updated || applyRes?.alreadyLatest) {
        publishUpdateNotice({
          hasUpdate: false,
          latestVersion: applyRes.newVersion || targetVer,
          currentVersion: applyRes.newVersion || targetVer,
        });
        if (applyRes.updated) {
          try {
            if (hostInjector && typeof hostInjector.prepareForReload === 'function') {
              await hostInjector.prepareForReload();
            }
          } catch {
            // Best-effort stale DOM cleanup before reload.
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
        }
        return true;
      }
      return false;
    } catch {
      // Fail closed; do not retry-loop on the same version.
      return false;
    } finally {
      autoInstallInFlight = false;
    }
  }

  function publishUpdateNotice(info) {
    if (!info || typeof info !== 'object') return null;
    const isDirty = Boolean(info.dirtyWorkingTree ?? info.dirty) || info.gitStateAvailable === false;
    latestUpdateNotice = {
      hasUpdate: Boolean(info.hasUpdate),
      latestVersion: String(info.latestVersion || ''),
      currentVersion: String(info.currentVersion || PLUGIN_VERSION),
      commitSha: String(info.commitSha || ''),
      commitMessage: String(info.commitMessage || ''),
      dirty: isDirty,
      dirtyWorkingTree: isDirty,
      installMode: String(info.installMode || ''),
      checkedAt: Number(info.checkedAt || Date.now()),
    };
    try {
      void hostInjector?.setUpdateNotice?.(latestUpdateNotice);
    } catch {
      // Best-effort sidebar badge push.
    }
    if (latestUpdateNotice.hasUpdate) {
      void maybeAutoInstallUpdate();
    } else {
      clearIdleHotUpdateTimer();
    }
    return latestUpdateNotice;
  }

  async function runBackgroundUpdateCheck() {
    if (backgroundUpdateInFlight || isClosing() || !pluginUpdater) return;
    if (settingsStore.get().autoCheckUpdates === false) return;
    backgroundUpdateInFlight = true;
    try {
      const checkRes = await pluginUpdater.checkForUpdate({ force: false });
      if (!isClosing()) publishUpdateNotice(checkRes);
    } catch {
      // Silent background check: ignore offline/rate-limit errors cleanly.
    } finally {
      backgroundUpdateInFlight = false;
    }
  }

  function start() {
    if (!pluginUpdater) return;
    updateStartupTimer = setTimeout(() => {
      updateStartupTimer = null;
      void runBackgroundUpdateCheck();
    }, Math.max(0, Number(startupDelayMs) || 0));
    updateStartupTimer.unref?.();

    updatePeriodicTimer = setInterval(() => {
      void runBackgroundUpdateCheck();
    }, Math.max(60_000, Number(periodicMs) || 12 * 3600_000));
    updatePeriodicTimer.unref?.();
  }

  function stop() {
    clearIdleHotUpdateTimer();
    if (updateStartupTimer) {
      clearTimeout(updateStartupTimer);
      updateStartupTimer = null;
    }
    if (updatePeriodicTimer) {
      clearInterval(updatePeriodicTimer);
      updatePeriodicTimer = null;
    }
  }

  function getLatestNotice() {
    return latestUpdateNotice;
  }

  return {
    start,
    stop,
    publishUpdateNotice,
    runBackgroundUpdateCheck,
    maybeAutoInstallUpdate,
    clearIdleHotUpdateTimer,
    getLatestNotice,
  };
}

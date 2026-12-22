#!/usr/bin/env node
// Sidecar entrypoint (`sidecars/live_pane/main.mjs`).

import { readdirSync, realpathSync, statSync } from 'node:fs';
import { stat as statAsync } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLivePaneServer } from '../../src/sidecar/server.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');
const WATCH_EXT_RE = /\.(?:mjs|swift)$/i;
const DISK_POLL_MS = 4_000;
const DEFER_RECHECK_MS = 2_000;
const STABLE_QUIET_CHECKS = 2;
const SHUTDOWN_DEADLINE_MS = 4_000;

function collectRuntimeWatchFiles(rootDir) {
  const files = [fileURLToPath(import.meta.url), resolve(rootDir, 'package.json')];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = join(dir, ent.name);
      if (ent.isDirectory()) {
        // UI static files are already hot-served via mtime FileCache; skip ui/ to avoid unnecessary process respawns.
        if (ent.name === 'ui' || ent.name === 'node_modules' || ent.name === '.git') continue;
        walk(full);
      } else if (ent.isFile() && WATCH_EXT_RE.test(ent.name)) {
        files.push(full);
      }
    }
  };
  walk(resolve(rootDir, 'src'));
  return [...new Set(files)].sort();
}

const WATCH_FILES = collectRuntimeWatchFiles(REPO_ROOT);

function readMtimeStamp() {
  return WATCH_FILES.map((p) => {
    try {
      return `${p}:${statSync(p).mtimeMs}`;
    } catch {
      return `${p}:0`;
    }
  }).join('|');
}

async function readMtimeStampAsync() {
  const parts = await Promise.all(
    WATCH_FILES.map(async (p) => {
      try {
        const st = await statAsync(p);
        return `${p}:${st.mtimeMs}`;
      } catch {
        return `${p}:0`;
      }
    }),
  );
  return parts.join('|');
}

export function isLivePaneBusyForReload(pipManager) {
  if (!pipManager) return false;
  try {
    const rec = pipManager.getRecordingStatus?.();
    if (rec?.active || rec?.starting || rec?.stopping) return true;
  } catch {
    // Fail closed: defer reload rather than risk truncating an active recording.
    return true;
  }
  try {
    if (pipManager.hasActiveRuns?.()) return true;
  } catch {
    return true;
  }
  return false;
}

export function createDiskReloadWatcher({
  readStamp = readMtimeStamp,
  bootStamp = readStamp(),
  getPipManager = () => null,
  onRestart,
  pollMs = DISK_POLL_MS,
  deferRecheckMs = DEFER_RECHECK_MS,
  stableQuietChecks = STABLE_QUIET_CHECKS,
  log = console.log,
} = {}) {
  let stopped = false;
  let restartTriggered = false;
  let pendingStamp = '';
  let stableCount = 0;
  let watchTimer = null;
  let deferTimer = null;

  const clearDeferTimer = () => {
    if (deferTimer) {
      clearInterval(deferTimer);
      deferTimer = null;
    }
  };

  const stop = () => {
    stopped = true;
    if (watchTimer) {
      clearInterval(watchTimer);
      watchTimer = null;
    }
    clearDeferTimer();
  };

  const triggerRestart = (message) => {
    if (stopped || restartTriggered) return;
    restartTriggered = true;
    stop();
    log(message);
    onRestart?.();
  };

  let polling = false;
  let deferChecking = false;

  const scheduleDeferredRestart = () => {
    if (stopped || restartTriggered || deferTimer) return;
    log('[agy-computer-use/live_pane] on-disk update detected; deferring reload while recording or PiP run is active');
    deferTimer = setInterval(async () => {
      if (stopped || restartTriggered) {
        clearDeferTimer();
        return;
      }
      if (deferChecking) return;
      deferChecking = true;
      try {
        const current = await readStamp();
        if (stopped || restartTriggered) return;
        if (current === bootStamp) {
          pendingStamp = '';
          stableCount = 0;
          clearDeferTimer();
          return;
        }
        if (current !== pendingStamp) {
          pendingStamp = current;
          stableCount = 0;
          clearDeferTimer();
          return;
        }
        if (isLivePaneBusyForReload(getPipManager())) {
          return;
        }
        triggerRestart('[agy-computer-use/live_pane] active recording/run finished; exiting cleanly for host reload');
      } finally {
        deferChecking = false;
      }
    }, deferRecheckMs);
    deferTimer.unref?.();
  };

  const pollTick = async () => {
    if (stopped || restartTriggered || polling) return;
    polling = true;
    try {
      const current = await readStamp();
      if (stopped || restartTriggered) return;
      if (current === bootStamp) {
        pendingStamp = '';
        stableCount = 0;
        clearDeferTimer();
        return;
      }
      if (current !== pendingStamp) {
        pendingStamp = current;
        stableCount = 0;
        clearDeferTimer();
        return;
      }
      stableCount += 1;
      if (stableCount >= stableQuietChecks) {
        if (isLivePaneBusyForReload(getPipManager())) {
          scheduleDeferredRestart();
          return;
        }
        triggerRestart('[agy-computer-use/live_pane] detected stable on-disk update; exiting cleanly for host reload');
      }
    } finally {
      polling = false;
    }
  };

  watchTimer = setInterval(pollTick, pollMs);
  watchTimer.unref?.();

  return {
    stop,
    isDeferred: () => Boolean(deferTimer),
  };
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return fileURLToPath(import.meta.url) === process.argv[1];
  }
}

if (isDirectRun()) {
  const bootStamp = readMtimeStamp();
  let shuttingDown = false;
  let reloadWatcher = null;
  let instance = null;
  const shutdown = (code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (reloadWatcher) {
      reloadWatcher.stop();
      reloadWatcher = null;
    }
    if (!instance) {
      process.exit(code);
      return;
    }
    const hardExit = setTimeout(() => process.exit(code), SHUTDOWN_DEADLINE_MS);
    hardExit.unref?.();
    instance.close().finally(() => {
      clearTimeout(hardExit);
      process.exit(code);
    });
  };

  instance = await createLivePaneServer({
    enableHostInjector: true,
    deferHostInjectorStart: true,
    enablePipManager: true,
    enableRuntimeFile: true,
    onUpdateApplied: () => {
      console.log('[agy-computer-use/live_pane] update applied; exiting cleanly for Antigravity reload');
      setTimeout(() => shutdown(1), 50).unref?.();
    },
    onReloadRequested: () => {
      console.log('[agy-computer-use/live_pane] manual plugin reload requested; exiting cleanly for Antigravity respawn');
      setTimeout(() => shutdown(1), 50).unref?.();
    },
  });
  console.log(`[agy-computer-use/live_pane] listening on ${instance.origin} (pid=${process.pid})`);
  // Start CDP sidebar injection shortly AFTER emitting the listening line so Antigravity registers the
  // new plugin:// sidecar port before the sidebar button points to it.
  setTimeout(() => {
    if (!shuttingDown) instance?.startHostInjector?.();
  }, 180).unref?.();

  reloadWatcher = createDiskReloadWatcher({
    bootStamp,
    readStamp: readMtimeStampAsync,
    getPipManager: () => instance?.pipManager,
    onRestart: () => shutdown(1),
  });

  process.once('SIGINT', () => shutdown(0));
  process.once('SIGTERM', () => shutdown(0));
}

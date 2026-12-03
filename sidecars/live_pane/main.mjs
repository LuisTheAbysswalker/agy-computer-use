#!/usr/bin/env node
// Sidecar entrypoint (`sidecars/live_pane/main.mjs`).

import { realpathSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLivePaneServer } from '../../src/sidecar/server.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');
const WATCH_FILES = [
  fileURLToPath(import.meta.url),
  resolve(REPO_ROOT, 'package.json'),
  resolve(REPO_ROOT, 'src', 'sidecar', 'server.mjs'),
  resolve(REPO_ROOT, 'src', 'shared', 'constants.mjs'),
  resolve(REPO_ROOT, 'src', 'shared', 'settings.mjs'),
  resolve(REPO_ROOT, 'src', 'shared', 'updater.mjs'),
  resolve(REPO_ROOT, 'src', 'cdp', 'injector.mjs'),
  resolve(REPO_ROOT, 'src', 'cdp', 'client-script.mjs'),
  resolve(REPO_ROOT, 'src', 'pip', 'manager.mjs'),
  resolve(REPO_ROOT, 'src', 'pip', 'transcript-attribution.mjs'),
  resolve(REPO_ROOT, 'src', 'pip', 'macos-pip.swift'),
  resolve(REPO_ROOT, 'src', 'pip', 'runtime-bridge.mjs'),
];
const DISK_POLL_MS = 4_000;
const STABLE_QUIET_CHECKS = 2;

function readMtimeStamp() {
  return WATCH_FILES.map((p) => {
    try {
      return `${p}:${statSync(p).mtimeMs}`;
    } catch {
      return `${p}:0`;
    }
  }).join('|');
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
  let watchTimer = null;
  let instance = null;
  const shutdown = (code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (watchTimer) {
      clearInterval(watchTimer);
      watchTimer = null;
    }
    if (!instance) {
      process.exit(code);
      return;
    }
    instance.close().finally(() => process.exit(code));
  };

  instance = await createLivePaneServer({
    enableHostInjector: true,
    enablePipManager: true,
    enableRuntimeFile: true,
    onUpdateApplied: () => {
      console.log('[agy-computer-use/live_pane] update applied; exiting cleanly for Antigravity reload');
      setTimeout(() => shutdown(1), 250).unref?.();
    },
    onReloadRequested: () => {
      console.log('[agy-computer-use/live_pane] manual plugin reload requested; exiting cleanly for Antigravity respawn');
      setTimeout(() => shutdown(1), 250).unref?.();
    },
  });
  console.log(`[agy-computer-use/live_pane] listening on ${instance.origin} (pid=${process.pid})`);

  let pendingStamp = '';
  let stableCount = 0;
  watchTimer = setInterval(() => {
    if (shuttingDown) return;
    const current = readMtimeStamp();
    if (current === bootStamp) {
      pendingStamp = '';
      stableCount = 0;
      return;
    }
    if (current !== pendingStamp) {
      pendingStamp = current;
      stableCount = 0;
      return;
    }
    stableCount += 1;
    if (stableCount >= STABLE_QUIET_CHECKS) {
      console.log('[agy-computer-use/live_pane] detected stable on-disk update; exiting cleanly for host reload');
      shutdown(1);
    }
  }, DISK_POLL_MS);
  watchTimer.unref?.();

  process.once('SIGINT', () => shutdown(0));
  process.once('SIGTERM', () => shutdown(0));
}

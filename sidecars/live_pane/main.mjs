#!/usr/bin/env node
// Sidecar entrypoint (`sidecars/live_pane/main.mjs`).

import { readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLivePaneServer } from '../../src/sidecar/server.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');
const WATCH_EXT_RE = /\.(?:mjs|swift)$/i;
const DISK_POLL_MS = 4_000;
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

#!/usr/bin/env node
// Sidecar entrypoint (`sidecars/live_pane/main.mjs`).

import { realpathSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLivePaneServer } from '../../src/sidecar/server.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');
const WATCH_FILES = [
  resolve(REPO_ROOT, 'package.json'),
  resolve(REPO_ROOT, 'src', 'sidecar', 'server.mjs'),
  resolve(REPO_ROOT, 'src', 'cdp', 'injector.mjs'),
  resolve(REPO_ROOT, 'src', 'cdp', 'client-script.mjs'),
];
const DISK_POLL_MS = 3_000;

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
  const instance = await createLivePaneServer({ enableHostInjector: true });
  console.log(`[agy-computer-use/live_pane] listening on ${instance.origin} (pid=${process.pid})`);

  let shuttingDown = false;
  let watchTimer = null;
  const shutdown = (code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (watchTimer) {
      clearInterval(watchTimer);
      watchTimer = null;
    }
    instance.close().finally(() => process.exit(code));
  };

  watchTimer = setInterval(() => {
    if (shuttingDown) return;
    if (readMtimeStamp() !== bootStamp) {
      console.log('[agy-computer-use/live_pane] detected on-disk update; exiting cleanly for host reload');
      shutdown(1);
    }
  }, DISK_POLL_MS);
  watchTimer.unref?.();

  process.once('SIGINT', () => shutdown(0));
  process.once('SIGTERM', () => shutdown(0));
}

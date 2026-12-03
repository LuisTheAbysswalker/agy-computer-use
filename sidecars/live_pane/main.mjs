#!/usr/bin/env node
// Sidecar entrypoint (`sidecars/live_pane/main.mjs`).

import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createLivePaneServer } from '../../src/sidecar/server.mjs';

function isDirectRun() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return fileURLToPath(import.meta.url) === process.argv[1];
  }
}

if (isDirectRun()) {
  const instance = await createLivePaneServer();
  console.log(`[agy-computer-use/live_pane] listening on ${instance.origin} (pid=${process.pid})`);

  let shuttingDown = false;
  const shutdown = (code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    instance.close().finally(() => process.exit(code));
  };

  process.once('SIGINT', () => shutdown(0));
  process.once('SIGTERM', () => shutdown(0));
}

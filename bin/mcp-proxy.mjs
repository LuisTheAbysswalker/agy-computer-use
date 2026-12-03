#!/usr/bin/env node
// Executable entrypoint for the bundled lean MCP filtering proxy (`bin/mcp-proxy.mjs`).

import { createMcpFilterProxy } from '../src/mcp/proxy.mjs';
import { notifySidecarActivity } from '../src/pip/runtime-bridge.mjs';
import { createSettingsStore } from '../src/shared/settings.mjs';

const settingsStore = createSettingsStore();
let exiting = false;

const proxy = createMcpFilterProxy({
  settingsStore,
  onToolActivity: notifySidecarActivity,
  onClose(code = 0) {
    if (exiting) return;
    exiting = true;
    process.exit(code);
  },
});

const shutdown = (code = 0) => {
  if (exiting) return;
  exiting = true;
  proxy.close(code);
  process.exit(code);
};

process.once('SIGINT', () => shutdown(0));
process.once('SIGTERM', () => shutdown(0));

#!/usr/bin/env node
// Executable entrypoint for the bundled lean MCP filtering proxy (`bin/mcp-proxy.mjs`).

import { createMcpFilterProxy } from '../src/mcp/proxy.mjs';

let exiting = false;
const finish = (code = 0) => {
  if (exiting) return;
  exiting = true;
  process.exit(code);
};

const proxy = createMcpFilterProxy({
  onClose: (code) => finish(code),
});

process.once('SIGINT', () => proxy.close(0));
process.once('SIGTERM', () => proxy.close(0));

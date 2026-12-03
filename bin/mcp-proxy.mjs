#!/usr/bin/env node
// Executable entrypoint for the bundled lean MCP filtering proxy (`bin/mcp-proxy.mjs`).

import { createMcpFilterProxy } from '../src/mcp/proxy.mjs';

const proxy = createMcpFilterProxy();

const shutdown = () => {
  proxy.close();
  process.exit(0);
};

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);

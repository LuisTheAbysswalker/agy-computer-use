import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { filterToolList, isToolAllowed, normalizeProfile } from '../src/mcp/profiles.mjs';
import { createMcpFilterProxy } from '../src/mcp/proxy.mjs';

function createFakeUpstream(onRequest) {
  const proc = new EventEmitter();
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.killed = false;
  proc.kill = () => {
    proc.killed = true;
    proc.emit('exit', 0, 'SIGTERM');
  };
  let buf = '';
  proc.stdin.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      onRequest(JSON.parse(line), proc);
    }
  });
  return proc;
}

function createRpcClient(proxyOptions) {
  const clientIn = new PassThrough();
  const clientOut = new PassThrough();
  const clientErr = new PassThrough();
  const proxy = createMcpFilterProxy({
    ...proxyOptions,
    inStream: clientIn,
    outStream: clientOut,
    errStream: clientErr,
  });

  const waiters = new Map();
  let buf = '';
  clientOut.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && waiters.has(msg.id)) {
        const fn = waiters.get(msg.id);
        waiters.delete(msg.id);
        fn(msg);
      }
    }
  });

  let nextId = 1;
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const id = nextId++;
      waiters.set(id, resolve);
      clientIn.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  return { proxy, send, close: () => proxy.close() };
}

test('profiles filter browser/deprecated/cursor tools in desktop & minimal profiles', () => {
  assert.equal(normalizeProfile('unknown'), 'desktop');
  assert.equal(normalizeProfile('minimal'), 'minimal');
  assert.equal(normalizeProfile('full'), 'full');

  const sample = [
    { name: 'get_window_state' },
    { name: 'run_steps' },
    { name: 'agent_display' },
    { name: 'click' },
    { name: 'browser_click' },
    { name: 'get_accessibility_tree' },
    { name: 'install_ffmpeg' },
    { name: 'set_agent_cursor_motion' },
  ];

  assert.deepEqual(
    filterToolList(sample, 'desktop').map((t) => t.name),
    ['get_window_state', 'run_steps', 'agent_display', 'click'],
  );
  assert.deepEqual(
    filterToolList(sample, 'minimal').map((t) => t.name),
    ['get_window_state', 'run_steps', 'agent_display'],
  );
  assert.equal(filterToolList(sample, 'full').length, sample.length);
  assert.equal(isToolAllowed('browser_click', 'desktop'), false);
  assert.equal(isToolAllowed('browser_click', 'full'), true);
});

test('MCP proxy filters tools/list, appends sidecar hint, and fails closed on stripped tool calls', async () => {
  const upstreamCalls = [];
  const client = createRpcClient({
    profile: 'desktop',
    binaryPath: '/fake/cua-driver',
    spawnFn: () =>
      createFakeUpstream((msg, proc) => {
        upstreamCalls.push(msg);
        if (msg.method === 'initialize') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                protocolVersion: '2025-06-18',
                capabilities: { tools: {} },
                instructions: 'Base instructions.',
                serverInfo: { name: 'cua-driver', version: '0.73.0' },
              },
            })}\n`,
          );
        } else if (msg.method === 'tools/list') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                tools: [
                  { name: 'list_windows' },
                  { name: 'run_steps' },
                  { name: 'browser_navigate' },
                  { name: 'install_ffmpeg' },
                ],
              },
            })}\n`,
          );
        } else if (msg.method === 'tools/call') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { structuredContent: { ok: true, tool: msg.params.name } },
            })}\n`,
          );
        }
      }),
  });

  try {
    const init = await client.send('initialize', { protocolVersion: '2024-11-05' });
    assert.equal(init.result.serverInfo.name, 'agy-computer-use');
    assert.ok(init.result.instructions.includes('sidecar://agy-computer-use/live_pane/'));

    const list = await client.send('tools/list');
    assert.deepEqual(
      list.result.tools.map((t) => t.name),
      ['list_windows', 'run_steps'],
    );

    // Stripped tool fails closed and is NEVER forwarded to upstream
    const blocked = await client.send('tools/call', { name: 'browser_navigate', arguments: {} });
    assert.equal(blocked.result.isError, true);
    assert.equal(blocked.result.structuredContent.code, 'tool_filtered_by_profile');
    assert.equal(
      upstreamCalls.some((c) => c.method === 'tools/call' && c.params?.name === 'browser_navigate'),
      false,
    );

    // Allowed tool forwards cleanly
    const allowed = await client.send('tools/call', { name: 'list_windows', arguments: {} });
    assert.equal(allowed.result.structuredContent.ok, true);
  } finally {
    client.close();
  }
});

test('MCP proxy responds gracefully when cua-driver binary is missing', async () => {
  const client = createRpcClient({
    resolveBinary: () => null,
  });

  try {
    const init = await client.send('initialize', { protocolVersion: '2024-11-05' });
    assert.equal(init.result.serverInfo.name, 'agy-computer-use');
    assert.ok(init.result.instructions.includes('install.sh'));

    const list = await client.send('tools/list');
    assert.deepEqual(list.result.tools, []);

    const call = await client.send('tools/call', { name: 'list_windows', arguments: {} });
    assert.equal(call.error.code, -32001);
  } finally {
    client.close();
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createToolPolicy, filterToolList, isToolAllowed, normalizeProfile } from '../src/mcp/profiles.mjs';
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
  const serverRequests = [];
  let buf = '';
  clientOut.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.method !== undefined && msg.id !== undefined) {
        serverRequests.push(msg);
        continue;
      }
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

  return { proxy, send, serverRequests, close: () => proxy.close() };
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
    { name: 'invoke_menu' },
    { name: 'browser_cdp' },
    { name: 'browser_click' },
    { name: 'get_accessibility_tree' },
    { name: 'install_ffmpeg' },
    { name: 'set_agent_cursor_motion' },
  ];

  assert.deepEqual(
    filterToolList(sample, 'desktop').map((t) => t.name),
    ['get_window_state', 'run_steps', 'agent_display', 'click', 'invoke_menu'],
  );
  assert.deepEqual(
    filterToolList(sample, 'minimal').map((t) => t.name),
    ['get_window_state', 'run_steps', 'agent_display', 'click'],
  );
  assert.equal(filterToolList(sample, 'full').length, sample.length);
  assert.equal(isToolAllowed('browser_cdp', 'desktop'), false);
  assert.equal(isToolAllowed('browser_cdp', 'desktop+browser'), true);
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
      ['list_windows', 'run_steps', 'annotate_screen', 'wait_for_user_step'],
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

test('createToolPolicy supports AGY_CU_EXTRA_TOOLS and AGY_CU_DISABLE_TOOLS overrides', () => {
  const policy = createToolPolicy({
    profile: 'desktop',
    extraTools: 'move_cursor, parse_visual_regions',
    disableTools: 'kill_app',
  });
  assert.equal(policy.isAllowed('move_cursor'), true);
  assert.equal(policy.isAllowed('parse_visual_regions'), true);
  assert.equal(policy.isAllowed('kill_app'), false);
  assert.equal(policy.isAllowed('browser_click'), false);
  assert.equal(policy.isAllowed(''), false);
  assert.equal(policy.isAllowed(null), false);
});

test('MCP proxy automatically re-handshakes upstream after unexpected crash and fails closed on malformed tools/call', async () => {
  let spawnCount = 0;
  let currentProc = null;
  const initCountPerSpawn = [];

  const client = createRpcClient({
    profile: 'desktop',
    binaryPath: '/fake/cua-driver',
    spawnFn: () => {
      const idx = spawnCount++;
      initCountPerSpawn[idx] = 0;
      currentProc = createFakeUpstream((msg, proc) => {
        if (msg.method === 'initialize') {
          initCountPerSpawn[idx] += 1;
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                protocolVersion: '2025-06-18',
                capabilities: { tools: {} },
                instructions: 'Base.',
                serverInfo: { name: 'cua-driver', version: '0.73.0' },
              },
            })}\n`,
          );
        } else if (msg.method === 'tools/call') {
          // Verify upstream always received initialize BEFORE tools/call!
          assert.equal(initCountPerSpawn[idx], 1, 'upstream must be initialized before tools/call');
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { structuredContent: { spawnIdx: idx, tool: msg.params.name } },
            })}\n`,
          );
        }
      });
      return currentProc;
    },
  });

  try {
    await client.send('initialize', { protocolVersion: '2024-11-05' });
    const first = await client.send('tools/call', { name: 'list_windows', arguments: {} });
    assert.equal(first.result.structuredContent.spawnIdx, 0);

    // Malformed tools/call without string name fails closed before upstream.
    const malformed = await client.send('tools/call', {});
    assert.equal(malformed.result.isError, true);
    assert.equal(malformed.result.structuredContent.code, 'tool_filtered_by_profile');

    // Simulate upstream crash mid-session.
    currentProc.emit('exit', 137, null);

    // Next tools/call should transparently spawn a new upstream, replay initialize, and succeed!
    const recovered = await client.send('tools/call', { name: 'list_windows', arguments: {} });
    assert.equal(spawnCount, 2);
    assert.equal(recovered.result.structuredContent.spawnIdx, 1);
  } finally {
    client.close();
  }
});

test('MCP proxy lazily discovers cua-driver if installed after initial startup', async () => {
  let installed = false;
  const client = createRpcClient({
    resolveBinary: () => (installed ? '/fake/cua-driver' : null),
    spawnFn: () =>
      createFakeUpstream((msg, proc) => {
        if (msg.method === 'initialize') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { capabilities: { tools: {} }, serverInfo: { name: 'cua-driver', version: '0.73.0' } },
            })}\n`,
          );
        } else if (msg.method === 'tools/list') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { tools: [{ name: 'list_windows' }, { name: 'browser_click' }] },
            })}\n`,
          );
        }
      }),
  });

  try {
    const init = await client.send('initialize', { protocolVersion: '2024-11-05' });
    assert.ok(init.result.instructions.includes('install.sh'));
    const emptyList = await client.send('tools/list');
    assert.deepEqual(emptyList.result.tools, []);

    // Binary becomes available later without restarting proxy.
    installed = true;
    const liveList = await client.send('tools/list');
    assert.deepEqual(
      liveList.result.tools.map((t) => t.name),
      ['list_windows', 'annotate_screen', 'wait_for_user_step'],
    );
  } finally {
    client.close();
  }
});

test('MCP proxy ignores server-initiated requests with colliding IDs and handles explicit initialize during reinit', async () => {
  let spawnCount = 0;
  const procs = [];
  const initIdsPerSpawn = [];

  const client = createRpcClient({
    profile: 'desktop',
    binaryPath: '/fake/cua-driver',
    spawnFn: () => {
      const idx = spawnCount++;
      initIdsPerSpawn[idx] = [];
      const proc = createFakeUpstream((msg, p) => {
        if (msg.method === 'initialize') {
          initIdsPerSpawn[idx].push(msg.id);
          // Second spawn intentionally stalls re-init so we can test explicit initialize superseding it
          if (idx === 1) return;
          p.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { capabilities: { tools: {} }, serverInfo: { name: 'cua-driver', version: '0.73.0' } },
            })}\n`,
          );
        } else if (msg.method === 'tools/list') {
          // Emit a server-initiated request with the EXACT SAME numeric ID before replying to tools/list!
          p.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, method: 'ping', params: {} })}\n`);
          p.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { tools: [{ name: 'list_windows' }, { name: 'browser_click' }] },
            })}\n`,
          );
        }
      });
      procs.push(proc);
      return proc;
    },
  });

  try {
    await client.send('initialize', { protocolVersion: '2024-11-05' });

    // Server-initiated ping with same ID MUST be forwarded AND MUST NOT bypass tools/list filtering!
    const list = await client.send('tools/list');
    assert.equal(client.serverRequests.length, 1);
    assert.equal(client.serverRequests[0].method, 'ping');
    assert.deepEqual(
      list.result.tools.map((t) => t.name),
      ['list_windows', 'annotate_screen', 'wait_for_user_step'],
    );

    // Crash upstream #0, queue two concurrent calls during stalled re-init on upstream #1,
    // then send explicit initialize which must cleanly fail queued calls and spawn fresh upstream #2.
    procs[0].emit('exit', 1, null);
    const queued1 = client.send('tools/list');
    const queued2 = client.send('tools/call', { name: 'list_windows', arguments: {} });
    const reInit = client.send('initialize', { protocolVersion: '2024-11-05' });

    const [q1Res, q2Res, reInitRes] = await Promise.all([queued1, queued2, reInit]);
    assert.equal(q1Res.error.code, -32000);
    assert.equal(q2Res.error.code, -32000);
    assert.equal(reInitRes.result.serverInfo.name, 'agy-computer-use');
    assert.equal(spawnCount, 3);
    // Upstream #1 must NEVER receive a second duplicate initialize!
    assert.equal(initIdsPerSpawn[1].length, 1);
    assert.equal(initIdsPerSpawn[2].length, 1);
  } finally {
    client.close();
  }
});

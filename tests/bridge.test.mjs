import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { CuaError, CuaMcpBridge } from '../src/cua/bridge.mjs';

function createFakeProcess(onRequest) {
  const proc = new EventEmitter();
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.killed = false;
  proc.kill = () => {
    proc.killed = true;
    proc.emit('exit', 0, 'SIGTERM');
  };

  let inBuf = '';
  proc.stdin.on('data', (chunk) => {
    inBuf += chunk.toString('utf8');
    let idx;
    while ((idx = inBuf.indexOf('\n')) !== -1) {
      const line = inBuf.slice(0, idx).trim();
      inBuf = inBuf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      onRequest(msg, proc);
    }
  });
  return proc;
}

test('CuaMcpBridge handles split stdout chunks, ignores noise lines, and propagates tool errors', async () => {
  const bridge = new CuaMcpBridge({
    binaryPath: '/fake/cua-driver',
    spawnFn: () =>
      createFakeProcess((msg, proc) => {
        if (msg.method === 'initialize') {
          proc.stdout.write('diagnostic noise before json\n');
          const raw = JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: { serverInfo: { name: 'cua-driver', version: '0.73.0' } },
          });
          // Deliver across two partial chunks
          proc.stdout.write(raw.slice(0, 20));
          setTimeout(() => proc.stdout.write(`${raw.slice(20)}\n`), 10);
        } else if (msg.method === 'tools/call' && msg.params.name === 'list_windows') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { structuredContent: { windows: [{ pid: 1, window_id: 2 }] } },
            })}\n`,
          );
        } else if (msg.method === 'tools/call' && msg.params.name === 'broken_tool') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                isError: true,
                structuredContent: { code: 'window_id_not_found', message: 'gone' },
              },
            })}\n`,
          );
        }
      }),
  });

  const res = await bridge.callTool('list_windows', {});
  assert.equal(res.structuredContent.windows.length, 1);
  assert.equal(bridge.getStatus().connected, true);

  await assert.rejects(
    () => bridge.callTool('broken_tool', {}),
    (err) => err instanceof CuaError && err.code === 'window_id_not_found',
  );

  bridge.destroy();
});

test('CuaMcpBridge fails closed on missing binary, timeout, and sudden child exit', async () => {
  const missingBridge = new CuaMcpBridge({ resolveBinary: () => null });
  await assert.rejects(
    () => missingBridge.callTool('list_windows', {}),
    (err) => err instanceof CuaError && err.code === 'BINARY_MISSING',
  );

  const timeoutBridge = new CuaMcpBridge({
    binaryPath: '/fake/cua-driver',
    callTimeoutMs: 60,
    spawnFn: () =>
      createFakeProcess((msg, proc) => {
        if (msg.method === 'initialize') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { serverInfo: { name: 'cua-driver', version: '0.73.0' } },
            })}\n`,
          );
        }
        // Intentionally never respond to slow_tool
      }),
  });

  await assert.rejects(
    () => timeoutBridge.callTool('slow_tool', {}),
    (err) => err instanceof CuaError && err.code === 'TIMEOUT',
  );
  timeoutBridge.destroy();

  let spawnedProc;
  const crashBridge = new CuaMcpBridge({
    binaryPath: '/fake/cua-driver',
    spawnFn: () => {
      spawnedProc = createFakeProcess((msg, proc) => {
        if (msg.method === 'initialize') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { serverInfo: { name: 'cua-driver', version: '0.73.0' } },
            })}\n`,
          );
        } else if (msg.method === 'tools/call') {
          setTimeout(() => proc.emit('exit', 137, null), 10);
        }
      });
      return spawnedProc;
    },
  });

  await assert.rejects(
    () => crashBridge.callTool('list_windows', {}),
    (err) => err instanceof CuaError && err.code === 'DISCONNECTED',
  );
  crashBridge.destroy();
});

test('CuaMcpBridge records failure exactly once on spawn error and fires onDisconnect callback', async () => {
  const disconnects = [];
  const bridge = new CuaMcpBridge({
    binaryPath: '/fake/cua-driver',
    onDisconnect: (reason) => disconnects.push(reason),
    spawnFn: () => {
      const proc = createFakeProcess(() => {});
      setImmediate(() => proc.emit('error', Object.assign(new Error('ENOENT'), { code: 'ENOENT' })));
      return proc;
    },
  });

  await assert.rejects(
    () => bridge.callTool('list_windows', {}),
    (err) => err instanceof CuaError && err.code === 'DISCONNECTED',
  );
  assert.equal(bridge.getStatus().consecutiveFailures, 1);
  assert.equal(disconnects.length, 1);
  bridge.destroy();
});

test('CuaMcpBridge ignores server-initiated colliding IDs and lists daemon-wide sessions via CLI', async () => {
  const bridge = new CuaMcpBridge({
    binaryPath: '/fake/cua-driver',
    execFileFn: async (bin, args) => {
      assert.equal(bin, '/fake/cua-driver');
      assert.deepEqual(args, ['sessions', '--json']);
      return {
        stdout: JSON.stringify({
          count: 1,
          sessions: [{ session: 'agent-lease', state: 'active', client_kind: 'mcp', idle_seconds: 1 }],
        }),
        stderr: '',
      };
    },
    spawnFn: () =>
      createFakeProcess((msg, proc) => {
        if (msg.method === 'initialize') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { serverInfo: { name: 'cua-driver', version: '0.73.0' } },
            })}\n`,
          );
        } else if (msg.method === 'tools/call') {
          // Server-initiated request with same numeric ID must NOT resolve our pending call!
          proc.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, method: 'ping', params: {} })}\n`);
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { structuredContent: { ok: true } },
            })}\n`,
          );
        }
      }),
  });

  try {
    const res = await bridge.callTool('list_windows', {});
    assert.equal(res.structuredContent.ok, true);

    const sessions = await bridge.listDaemonSessions();
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].session, 'agent-lease');
  } finally {
    bridge.destroy();
  }
});

test('CuaMcpBridge runCli supports allowNonZeroExit for diagnostics while still failing closed on timeouts/spawn errors', async () => {
  const bridge = new CuaMcpBridge({
    binaryPath: '/fake/cua-driver',
    execFileFn: async (_bin, args) => {
      if (args[0] === 'doctor') {
        const err = new Error('Command failed: doctor');
        err.code = 1;
        err.stdout = '[warn] accessibility missing\n';
        err.stderr = '';
        throw err;
      }
      if (args[0] === 'timeout') {
        const err = new Error('Timed out');
        err.code = 143;
        err.killed = true;
        throw err;
      }
      const err = new Error('ENOENT');
      err.code = 'ENOENT';
      throw err;
    },
  });

  // Default behavior still rejects on non-zero exit
  await assert.rejects(() => bridge.runCli(['doctor']));

  // With allowNonZeroExit, diagnostic output and numeric exitCode are preserved
  const doc = await bridge.runCli(['doctor'], { allowNonZeroExit: true });
  assert.equal(doc.exitCode, 1);
  assert.match(doc.stdout, /accessibility missing/);

  // Timeouts (killed) and spawn errors (string code) still fail closed
  await assert.rejects(() => bridge.runCli(['timeout'], { allowNonZeroExit: true }));
  await assert.rejects(() => bridge.runCli(['enoent'], { allowNonZeroExit: true }));
  bridge.destroy();
});

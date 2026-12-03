import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isExecutableFile, resolveCuaDriverBinary } from '../src/shared/binary.mjs';
import { NdjsonLineFramer } from '../src/shared/ndjson.mjs';
import { isLoopbackHost } from '../src/sidecar/auth.mjs';

test('NdjsonLineFramer handles multi-chunk frames, split multi-byte UTF-8, and byte-exact overflow', () => {
  const lines = [];
  let overflowBytes = 0;
  const framer = new NdjsonLineFramer({
    maxLineBytes: 64,
    onLine: (line) => lines.push(line),
    onOverflow: (limit) => {
      overflowBytes = limit;
    },
  });

  // Split a multi-byte UTF-8 JSON line ("你好🚀") right in the middle of a UTF-8 codepoint.
  const payload = Buffer.from('{"msg":"你好🚀"}\n{"n":2}\n\n', 'utf8');
  assert.equal(framer.push(payload.subarray(0, 10)), true);
  assert.equal(lines.length, 0);
  assert.equal(framer.push(payload.subarray(10)), true);
  assert.deepEqual(lines, ['{"msg":"你好🚀"}', '{"n":2}']);

  // Overflow over exact byte cap resets buffer and fires onOverflow.
  assert.equal(framer.push(Buffer.alloc(65, 0x61)), false);
  assert.equal(overflowBytes, 64);
  assert.equal(framer.bufferedBytes, 0);

  // Framer recovers cleanly after reset.
  assert.equal(framer.push('{"ok":true}\n'), true);
  assert.deepEqual(lines[2], '{"ok":true}');
});

test('isExecutableFile rejects directories with +x permission and resolveCuaDriverBinary picks executable files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-cu-bin-test-'));
  try {
    // Directories have +x on POSIX; must NOT be treated as executable binaries!
    assert.equal(isExecutableFile(dir, 'darwin'), false);

    const nonExecFile = join(dir, 'not-exec');
    writeFileSync(nonExecFile, '#!/bin/sh\necho hi\n');
    chmodSync(nonExecFile, 0o644);
    if (process.platform !== 'win32') {
      assert.equal(isExecutableFile(nonExecFile, 'darwin'), false);
    }

    const execFile = join(dir, 'cua-driver');
    writeFileSync(execFile, '#!/bin/sh\necho ok\n');
    chmodSync(execFile, 0o755);
    assert.equal(isExecutableFile(execFile, 'darwin'), true);

    // Explicit CUA_DRIVER_PATH pointing to a directory must NOT match; falls through to PATH executable.
    const resolved = resolveCuaDriverBinary({
      env: { CUA_DRIVER_PATH: dir, PATH: dir },
      home: join(dir, 'empty-home'),
      platform: 'darwin',
      checkExecutable: (p, plat) => p.startsWith(dir) && isExecutableFile(p, plat),
    });
    assert.equal(resolved, execFile);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('isLoopbackHost enforces valid port bounds (1..65535) and loopback hostnames', () => {
  assert.equal(isLoopbackHost('127.0.0.1'), true);
  assert.equal(isLoopbackHost('127.0.0.1:47321'), true);
  assert.equal(isLoopbackHost('localhost:80'), true);
  assert.equal(isLoopbackHost('[::1]:65535'), true);

  assert.equal(isLoopbackHost('127.0.0.1:0'), false);
  assert.equal(isLoopbackHost('127.0.0.1:99999'), false);
  assert.equal(isLoopbackHost('127.0.0.1:65536'), false);
  assert.equal(isLoopbackHost('evil.example:47321'), false);
  assert.equal(isLoopbackHost('127.0.0.2:47321'), false);
});

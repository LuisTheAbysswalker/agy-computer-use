import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CuaMcpBridge } from '../src/cua/bridge.mjs';
import { buildHostClientScript } from '../src/cdp/client-script.mjs';
import { createHostSidebarInjector } from '../src/cdp/injector.mjs';
import { ensureMacPipBinary } from '../src/pip/manager.mjs';
import { REPO_ROOT, ensureCompiledPipHelper, readAllSwiftSource, resolveSwiftSourceFiles } from './helpers/swift-fixture.mjs';

function makeTempDir(prefix = 'agy-cu-v065-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

test('Phase 2 DAG: proxy.mjs depends on shared/guardrail-rules.mjs with zero reverse import of sidecar/coop.mjs', () => {
  const proxySrc = readFileSync(join(REPO_ROOT, 'src/mcp/proxy.mjs'), 'utf8');
  assert.ok(proxySrc.includes('../shared/guardrail-rules.mjs'));
  assert.ok(!proxySrc.includes('../sidecar/coop.mjs'), 'proxy.mjs must not reverse-import sidecar/coop.mjs');
});

test('Phase 2 Swift split & backpressure: multi-file src/pip/swift/*.swift compiles cleanly with single-slot coalescing, background bounds probe, and cached CGColorSpace', () => {
  assert.equal(existsSync(join(REPO_ROOT, 'src/pip/macos-pip.swift')), false, 'legacy monolith macos-pip.swift must be removed');
  const files = resolveSwiftSourceFiles(REPO_ROOT);
  assert.ok(files.length >= 6, `expected split swift modules, found ${files.length}`);
  assert.ok(files.some((f) => f.endsWith('/main.swift')), 'multi-file Swift build requires main.swift');

  const src = readAllSwiftSource(REPO_ROOT);
  assert.ok(src.includes('private struct PendingMainFrame'));
  assert.ok(src.includes('private var mainCommitScheduled: Bool = false'));
  assert.ok(src.includes('private let windowBoundsQueue = DispatchQueue'));
  assert.ok(src.includes('private static let sharedRgbColorSpace: CGColorSpace = CGColorSpaceCreateDeviceRGB()'));

  // Verify manager.mjs ensureMacPipBinary passes all split .swift files to swiftc
  const dir = makeTempDir();
  try {
    let seenArgs = null;
    const res = ensureMacPipBinary({
      dataDir: dir,
      platform: 'darwin',
      execSyncFn: (_bin, args) => {
        seenArgs = args;
        const outIdx = args.indexOf('-o');
        writeFileSync(args[outIdx + 1], 'stub-bin');
      },
    });
    assert.equal(res.available, true);
    assert.equal(res.compiled, true);
    assert.ok(seenArgs.some((a) => String(a).endsWith('/main.swift')));
    assert.ok(seenArgs.filter((a) => String(a).endsWith('.swift')).length >= 6);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  if (process.platform === 'darwin') {
    const bin = ensureCompiledPipHelper();
    assert.ok(existsSync(bin));
  }
});

test('Phase 2 CDP pool & Runtime.addBinding: reuses persistent WS across syncs, pushes host_context & double_esc, and closes on stop()', async () => {
  const dir = makeTempDir();
  const portFile = join(dir, 'DevToolsActivePort');
  writeFileSync(portFile, '50099\n/devtools/browser/test\n', 'utf8');

  let connectCalls = 0;
  let closeCalls = 0;
  const sentMethods = [];
  const listeners = new Set();
  const hostEvents = [];

  const injector = createHostSidebarInjector({
    portFilePath: portFile,
    pollIntervalMs: 0,
    getServerInfo: () => ({ port: 54000, adminToken: 'tok-p2' }),
    onHostEvent: (ev) => hostEvents.push(ev),
    fetchFn: async () => ({
      ok: true,
      json: async () => [
        {
          type: 'page',
          title: 'Chat - Antigravity',
          url: 'https://127.0.0.1:50015/c/conv-xyz',
          webSocketDebuggerUrl: 'ws://127.0.0.1:50099/devtools/page/1',
        },
      ],
    }),
    connectFn: async () => {
      connectCalls += 1;
      let open = true;
      return {
        supportsPersistence: true,
        isOpen: () => open,
        onEvent: (fn) => listeners.add(fn),
        onClose: () => {},
        async send(method, params) {
          sentMethods.push(method);
          if (method === 'Runtime.evaluate') {
            if (String(params?.expression || '').includes('needs_mount')) {
              return { result: { value: { status: 'already_mounted' } } };
            }
            return { result: { value: { status: 'mounted' } } };
          }
          return {};
        },
        close() {
          open = false;
          closeCalls += 1;
        },
      };
    },
  });

  try {
    await injector.sync();
    await injector.sync();
    assert.equal(connectCalls, 1, 'persistent WS pool must reuse connection across repeated syncs');
    assert.ok(sentMethods.includes('Runtime.enable'));
    assert.ok(sentMethods.includes('Runtime.addBinding'));

    // Simulate CDP Runtime.bindingCalled events from Antigravity host page
    for (const fn of listeners) {
      fn({
        method: 'Runtime.bindingCalled',
        params: { name: '__agyCuEvent', payload: JSON.stringify({ type: 'host_context', conversationId: 'conv-xyz' }) },
      });
      fn({
        method: 'Runtime.bindingCalled',
        params: { name: '__agyCuEvent', payload: JSON.stringify({ type: 'double_esc' }) },
      });
    }
    assert.equal(hostEvents.length, 2);
    assert.equal(hostEvents[0].type, 'host_context');
    assert.equal(hostEvents[0].conversationId, 'conv-xyz');
    assert.equal(hostEvents[1].type, 'double_esc');
  } finally {
    await injector.stop();
    rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(closeCalls, 1, 'stop() must close all pooled CDP sockets');
});

test('Phase 2 client-script narrows MutationObserver after mount and wires cross-platform host Double-Esc', () => {
  const script = buildHostClientScript({ port: 54000, token: 'tok' });
  assert.ok(script.includes('function syncDomObserverScope()'));
  assert.ok(script.includes('domObserver.observe(desiredTarget, { childList: true })'));
  assert.ok(script.includes("pushCdpHostEvent({ type: 'double_esc' })"));
  assert.ok(script.includes("type: 'agy-cu-host-double-esc'"));
});

test('Phase 2 CuaMcpBridge caches static manifest by binary fingerprint across getDriverStatus calls without spawning dropped cursor-theme/extension CLIs', async () => {
  const dir = makeTempDir();
  try {
    const fakeBin = join(dir, 'cua-driver');
    writeFileSync(fakeBin, '#!/bin/sh\necho ok\n', 'utf8');
    const cliCalls = [];
    const bridge = new CuaMcpBridge({
      binaryPath: fakeBin,
      execFileFn: async (_bin, args) => {
        cliCalls.push(args.join(' '));
        if (args[0] === 'manifest') {
          return {
            stdout: JSON.stringify({
              binary_version: '0.88.2',
              mcp_invocation: { args: ['mcp', '--legacy-mcp'] },
              subcommands: [{ name: 'mcp', args: [{ name: '--legacy-mcp' }] }],
            }),
            stderr: '',
          };
        }
        if (args[0] === 'doctor') return { stdout: JSON.stringify({ ok: true, probes: [] }), stderr: '' };
        if (args[0] === 'status') return { stdout: 'Cua Driver daemon is running\n  capture_ready: true (warmup_ms=95)\n', stderr: '' };
        return { stdout: '{}', stderr: '' };
      },
    });

    const s1 = await bridge.getDriverStatus();
    assert.equal(s1.available, true);
    assert.equal(s1.version, '0.88.2');
    assert.equal(s1.versionSupported, true);
    assert.equal(s1.capabilities.packedMcp, true);
    assert.equal(s1.captureReady, true);
    assert.equal(s1.captureWarmupMs, 95);
    assert.equal(cliCalls.filter((c) => c.startsWith('cursor-theme')).length, 0, 'cursor-theme CLI must no longer be spawned');
    assert.equal(cliCalls.filter((c) => c.startsWith('extension')).length, 0, 'extension CLI must no longer be spawned');
    assert.ok(cliCalls.includes('doctor --json'));
    assert.ok(cliCalls.includes('permissions status --json'));
    assert.ok(cliCalls.includes('grant status --json'));
    assert.ok(cliCalls.includes('config show'));
    assert.ok(cliCalls.includes('status'));
    assert.equal(cliCalls.filter((c) => c.startsWith('manifest')).length, 1);

    // Second non-forced call with unchanged binary fingerprint reuses cached manifest
    await bridge.getDriverStatus();
    assert.equal(cliCalls.filter((c) => c.startsWith('manifest')).length, 1);

    // Forced call refreshes static manifest metadata
    await bridge.getDriverStatus({ force: true });
    assert.equal(cliCalls.filter((c) => c.startsWith('manifest')).length, 2);

    // Binary change (new size) invalidates fingerprint cache automatically
    writeFileSync(fakeBin, '#!/bin/sh\necho ok-updated\n', 'utf8');
    await bridge.getDriverStatus();
    assert.equal(cliCalls.filter((c) => c.startsWith('manifest')).length, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

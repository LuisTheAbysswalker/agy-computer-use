import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { DiscoveryService } from '../src/cua/discovery.mjs';
import { FrameCaptureService } from '../src/cua/capture.mjs';
import { classifyGuardrailAction, isWriteOrInteractiveTool } from '../src/sidecar/coop.mjs';
import { createMcpFilterProxy } from '../src/mcp/proxy.mjs';
import { createPipManager } from '../src/pip/manager.mjs';
import { createLivePaneServer } from '../src/sidecar/server.mjs';
import { createSettingsStore } from '../src/shared/settings.mjs';
import { createPluginUpdater } from '../src/shared/updater.mjs';

function makeTempDir(prefix = 'agy-cu-v064-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

function createFakeUpstream() {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.killed = false;
  child.kill = () => {
    child.killed = true;
  };
  const received = [];
  let buf = '';
  child.stdin.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) received.push(JSON.parse(line));
    }
  });
  return { child, received };
}

test('Phase 1: DiscoveryService.listWindowsOnly skips sessions/permissions, caches displays, and coalesces concurrent calls', async () => {
  let listWinCalls = 0;
  let dispCalls = 0;
  let permCalls = 0;
  let sessCalls = 0;
  const bridge = {
    getStatus: () => ({ binaryFound: true }),
    listDaemonSessions: async () => {
      sessCalls += 1;
      return [];
    },
    callTool: async (name) => {
      if (name === 'list_windows') {
        listWinCalls += 1;
        await new Promise((r) => setTimeout(r, 15));
        return {
          structuredContent: {
            windows: [
              { pid: 101, window_id: 201, app_name: 'Notes', title: 'Notes', is_on_screen: true, bounds: { x: 2000, y: 0, width: 800, height: 600 } },
            ],
          },
        };
      }
      if (name === 'agent_display') {
        dispCalls += 1;
        return {
          structuredContent: {
            displays: [{ display_id: 9, name: 'Agent', x: 1920, y: 0, width: 1440, height: 900 }],
          },
        };
      }
      if (name === 'check_permissions') {
        permCalls += 1;
        return { structuredContent: { accessibility: true, screen_recording: true } };
      }
      return { structuredContent: {} };
    },
  };

  const svc = new DiscoveryService(bridge, { cacheTtlMs: 50, displaysTtlMs: 5_000 });
  const [a, b] = await Promise.all([svc.listWindowsOnly(), svc.listWindowsOnly()]);
  assert.equal(listWinCalls, 1, 'concurrent listWindowsOnly must coalesce');
  assert.equal(dispCalls, 1);
  assert.equal(sessCalls, 0, 'listWindowsOnly must NEVER spawn sessions CLI');
  assert.equal(permCalls, 0, 'listWindowsOnly must NEVER call check_permissions');
  assert.equal(a.windows[0].inVirtualDisplay, true);
  assert.equal(b.windows[0].displayId, 9);

  // Wait for windows TTL to expire while displaysTtlMs is still fresh
  await new Promise((r) => setTimeout(r, 65));
  await svc.listWindowsOnly();
  assert.equal(listWinCalls, 2);
  assert.equal(dispCalls, 1, 'displays must be reused within displaysTtlMs');

  // invalidateWindows clears both windows and displays
  svc.invalidateWindows();
  await svc.listWindowsOnly();
  assert.equal(listWinCalls, 3);
  assert.equal(dispCalls, 2);
});

test('Phase 1: FrameCaptureService forwards 0.88.2 capture_timeout_ms & region, bypasses microCache for region, and evicts on clearCache', async () => {
  const calls = [];
  const jpegB64 = Buffer.from('fake-jpeg-bytes').toString('base64');
  const bridge = {
    callTool: async (_tool, args) => {
      calls.push({ ...args });
      return {
        content: [{ type: 'image', data: jpegB64, mimeType: 'image/jpeg' }],
        structuredContent: {
          screenshot_width: args.region ? args.region.width : 800,
          screenshot_height: args.region ? args.region.height : 600,
          capture_backend: 'sck',
          capture_timed_out: false,
          timings_ms: { capture_total: 12, encode: 4 },
        },
      };
    },
  };
  const cap = new FrameCaptureService(bridge, { microCacheTtlMs: 5_000 });

  // First full-window capture clamps capture_timeout_ms (500..30000) and populates micro-cache
  const f1 = await cap.capture({ pid: 1, windowId: 2, format: 'jpeg', captureTimeoutMs: 100 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].max_image_dimension, 680);
  assert.equal(calls[0].screenshot_format, 'jpeg');
  assert.equal(calls[0].capture_timeout_ms, 500, 'capture_timeout_ms below 500 must clamp to 500');
  assert.equal('region' in calls[0], false);
  assert.equal(f1.captureBackend, 'sck');
  assert.deepEqual(f1.timingsMs, { capture_total: 12, encode: 4 });

  // Identical full-window request hits micro-cache without calling bridge
  await cap.capture({ pid: 1, windowId: 2, format: 'jpeg', captureTimeoutMs: 100 });
  assert.equal(calls.length, 1, 'warm full-window frame must be served from micro-cache');

  // Native pre-resize region crop bypasses micro-cache and forwards region + clamped timeout
  const region = { x: 10, y: 20, width: 300, height: 200 };
  const fRegion = await cap.capture({ pid: 1, windowId: 2, format: 'jpeg', region, captureTimeoutMs: 99_999 });
  assert.equal(calls.length, 2, 'region crop must bypass full-window micro-cache');
  assert.deepEqual(calls[1].region, region);
  assert.equal(calls[1].capture_timeout_ms, 30_000, 'capture_timeout_ms above 30000 must clamp to 30000');
  assert.equal(fRegion.width, 300);
  assert.equal(fRegion.height, 200);

  // clearCache evicts cached full-window frames; resetDriverSchema stays a safe no-op hook
  cap.clearCache();
  cap.resetDriverSchema();
  await cap.capture({ pid: 1, windowId: 2, format: 'jpeg', captureTimeoutMs: 2_500 });
  assert.equal(calls.length, 3, 'clearCache must evict cached frames so next capture re-fetches');
  assert.equal(calls[2].capture_timeout_ms, 2_500);
});

test('Phase 1: coop guards replay_trajectory and packed recording write actions', () => {
  assert.equal(isWriteOrInteractiveTool('replay_trajectory', {}), true);
  assert.equal(isWriteOrInteractiveTool('recording', { action: 'replay_trajectory' }), true);
  assert.equal(isWriteOrInteractiveTool('recording', { action: 'start_recording' }), true);
  assert.equal(isWriteOrInteractiveTool('recording', { action: 'stop_recording' }), true);
  assert.equal(isWriteOrInteractiveTool('recording', { action: 'install_ffmpeg' }), true);
  assert.equal(isWriteOrInteractiveTool('recording', { action: 'list_recordings' }), false);

  const flatRisk = classifyGuardrailAction({ tool: 'replay_trajectory', args: {} });
  assert.equal(flatRisk.highRisk, true);
  assert.equal(flatRisk.category, 'replay_trajectory');

  const packedRisk = classifyGuardrailAction({
    tool: 'recording',
    args: { action: 'replay_trajectory', arguments: { path: '/tmp/t.json' } },
  });
  assert.equal(packedRisk.highRisk, true);
  assert.equal(packedRisk.category, 'replay_trajectory');
});

test('Phase 1: proxy cancels queued read & annotate_screen without forwarding upstream, probes cursor on desktop profile, and preserves raw response line', async () => {
  const { child, received } = createFakeUpstream();
  const inStream = new PassThrough();
  const outStream = new PassThrough();
  const errStream = new PassThrough();
  const clientLines = [];
  let outBuf = '';
  outStream.on('data', (c) => {
    outBuf += c.toString('utf8');
    let idx;
    while ((idx = outBuf.indexOf('\n')) >= 0) {
      const l = outBuf.slice(0, idx);
      outBuf = outBuf.slice(idx + 1);
      if (l.trim()) clientLines.push(l);
    }
  });

  let releasePreflight = null;
  let annotateCalled = 0;
  const proxy = createMcpFilterProxy({
    inStream,
    outStream,
    errStream,
    profile: 'desktop',
    binaryPath: '/fake/cua-driver',
    spawnFn: () => child,
    onPreflight: () =>
      new Promise((resolve) => {
        releasePreflight = () => resolve({ reachable: true, allow: true });
      }),
    onAnnotate: async () => {
      annotateCalled += 1;
      return { ok: true, mode: 'overlay', count: 1, durationMs: 5000 };
    },
    onToolActivity: () => {},
  });

  inStream.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
  await new Promise((r) => setTimeout(r, 15));
  child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2024-11-05', capabilities: {}, instructions: '' } })}\n`);
  await new Promise((r) => setTimeout(r, 15));

  // Send a blocking write call (id: 10), followed by queued annotate_screen (id: 11) and queued read get_window_state (id: 12)
  inStream.write(`${JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'click', arguments: { pid: 50, window_id: 60, x: 10, y: 20 } } })}\n`);
  inStream.write(`${JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'annotate_screen', arguments: { annotations: [{ type: 'box', x: 1, y: 1, width: 10, height: 10 }] } } })}\n`);
  inStream.write(`${JSON.stringify({ jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'get_window_state', arguments: { pid: 50, window_id: 60 } } })}\n`);
  await new Promise((r) => setTimeout(r, 20));

  // Cancel both queued items BEFORE preflight completes
  inStream.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 11 } })}\n`);
  inStream.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 12 } })}\n`);
  await new Promise((r) => setTimeout(r, 15));

  // Neither cancellation must have been forwarded upstream
  assert.equal(received.some((m) => m.method === 'notifications/cancelled'), false);

  // Release write preflight -> id 10 goes upstream, id 11 & id 12 MUST be dropped silently
  releasePreflight();
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(annotateCalled, 0, 'cancelled queued annotate_screen must not execute');
  assert.equal(received.some((m) => m.id === 12), false, 'cancelled queued read call must not forward upstream');
  assert.equal(received.some((m) => m.id === 10), true, 'write call 10 must dispatch upstream');

  // Verify raw passthrough + cursor probe on desktop profile!
  const rawUpstreamLine = '{"jsonrpc":"2.0","id":10,"result":{"content":[{"type":"text","text":"ok"}],"structuredContent":{"ok":true,"extraSpace":  1}}}';
  child.stdout.write(`${rawUpstreamLine}\n`);
  await new Promise((r) => setTimeout(r, 30));

  assert.ok(clientLines.includes(rawUpstreamLine), 'unmodified upstream JSON line must pass through byte-exact without re-serialization');
  assert.ok(
    received.some((m) => m.method === 'tools/call' && m.params?.name === 'get_agent_cursor_state'),
    'desktop profile click must fire classic get_agent_cursor_state cursor probe',
  );

  proxy.close();
});

test('Phase 1: pipManager skips redundant discovery on same target, resolves windowId-only targets, and cools down misses', async () => {
  const dir = makeTempDir();
  try {
    const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
    let listCalls = 0;
    const windows = [
      { pid: 70, windowId: 700, appName: 'Calculator', bounds: { x: 100, y: 100, width: 320, height: 480 } },
    ];
    const mgr = createPipManager({
      getServerInfo: () => ({ origin: 'http://127.0.0.1:55555', port: 55555, adminToken: 'adm' }),
      settingsStore,
      discovery: {
        listWindowsOnly: async () => {
          listCalls += 1;
          return { windows };
        },
        invalidateWindows: () => {},
      },
      platform: 'linux',
    });

    // windowId-only resolution
    await mgr.reportActivity({ tool: 'click', windowId: 700, session: 's1', phase: 'start' });
    assert.equal(mgr.getStatus().activeTarget?.pid, 70);
    assert.equal(mgr.getStatus().activeTarget?.appName, 'Calculator');
    assert.equal(listCalls, 1);

    // Same target follow-up finish & cursor skip redundant discovery completely
    await mgr.reportActivity({ tool: 'click', pid: 70, windowId: 700, app: 'Calculator', session: 's1', phase: 'finish' });
    await mgr.reportActivity({ tool: 'click', pid: 70, windowId: 700, app: 'Calculator', session: 's1', phase: 'cursor', cursor: { coordSpace: 'window', x: 50, y: 50 } });
    assert.equal(listCalls, 1, 'same-target finish/cursor with cached bounds must skip redundant discovery');

    // Missing target: first attempt checks cached + force (2 calls), immediate retry respects miss cooldown (1 call, no force)
    await mgr.reportActivity({ tool: 'click', pid: 999, windowId: 9999, session: 's2', phase: 'start' });
    const afterFirstMiss = listCalls;
    assert.equal(afterFirstMiss, 3);
    await mgr.reportActivity({ tool: 'click', pid: 999, windowId: 9999, session: 's2', phase: 'finish' });
    assert.equal(listCalls, afterFirstMiss + 1, 'second miss within cooldown must NOT double-fetch force:true');

    await mgr.destroy();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Phase 1: server caches negative window lookups, coalesces resolveWindowCoordinateSpace, and warms from activity screenshotSize', async () => {
  const dir = makeTempDir();
  let listWinCalls = 0;
  let getWinStateCalls = 0;
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  const srv = await createLivePaneServer({
    port: 0,
    settingsStore,
    enableHostInjector: false,
    enablePassivePipObserver: false,
    discovery: {
      listWindowsOnly: async () => {
        listWinCalls += 1;
        return {
          windows: [
            { pid: 88, windowId: 880, appName: 'TextEdit', bounds: { x: 10, y: 10, width: 600, height: 400 }, inVirtualDisplay: false },
          ],
          displays: [],
          displaysKnown: true,
        };
      },
      getSnapshot: async () => ({ windows: [], displays: [], sessions: [], permissions: { accessibility: true, screenRecording: true } }),
      invalidateWindows: () => {},
      invalidate: () => {},
    },
    bridge: {
      getStatus: () => ({ binaryFound: true, connected: true }),
      callTool: async (tool) => {
        if (tool === 'get_window_state') {
          getWinStateCalls += 1;
          await new Promise((r) => setTimeout(r, 20));
          return { structuredContent: { screenshot_width: 1200, screenshot_height: 800 } };
        }
        return { structuredContent: {} };
      },
      destroy: () => {},
    },
  });

  try {
    const hdrs = { 'Content-Type': 'application/json', 'X-Sidecar-Token': srv.adminToken };

    // 1. Concurrent /api/annotate calls coalesce into a single get_window_state RPC
    const [r1, r2] = await Promise.all([
      fetch(`${srv.origin}/api/annotate`, {
        method: 'POST',
        headers: hdrs,
        body: JSON.stringify({ action: 'show', pid: 88, windowId: 880, annotations: [{ type: 'dot', x: 100, y: 100 }] }),
      }),
      fetch(`${srv.origin}/api/annotate`, {
        method: 'POST',
        headers: hdrs,
        body: JSON.stringify({ action: 'show', pid: 88, windowId: 880, annotations: [{ type: 'dot', x: 120, y: 120 }] }),
      }),
    ]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(getWinStateCalls, 1, 'concurrent resolveWindowCoordinateSpace must coalesce single-flight');

    // 2. Negative lookup caches misses within WINDOW_META_TTL_MS
    const beforeNeg = listWinCalls;
    await fetch(`${srv.origin}/api/agent/preflight`, {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({ tool: 'click', pid: 9999, windowId: 9999 }),
    });
    await fetch(`${srv.origin}/api/agent/preflight`, {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({ tool: 'click', pid: 9999, windowId: 9999 }),
    });
    assert.equal(listWinCalls, beforeNeg, 'fresh windowMetaCache must serve negative misses without re-querying discovery');

    // 3. Warming via /api/pip/activity screenshotSize populates coord cache without calling get_window_state
    await fetch(`${srv.origin}/api/pip/activity`, {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({
        tool: 'get_window_state',
        pid: 88,
        windowId: 880,
        app: 'TextEdit',
        phase: 'finish',
        screenshotSize: { width: 1400, height: 900 },
      }),
    });
    const r3 = await fetch(`${srv.origin}/api/annotate`, {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({ action: 'show', pid: 88, windowId: 880, annotations: [{ type: 'dot', x: 700, y: 450 }] }),
    });
    assert.equal(r3.status, 200);
    assert.equal(getWinStateCalls, 1, 'warmed screenshotSize must prevent extra get_window_state RPC');
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Phase 1: updater coalesces concurrent checkForUpdate and skips GitHub commits API when already up-to-date', async () => {
  const dir = makeTempDir();
  try {
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({
        name: 'agy-computer-use',
        version: '0.6.4',
        repository: { url: 'https://github.com/LuisTheAbysswalker/agy-computer-use.git' },
      }),
    );
    const urls = [];
    const updater = createPluginUpdater({
      repoRoot: dir,
      fetchFn: async (url) => {
        urls.push(String(url));
        await new Promise((r) => setTimeout(r, 20));
        return {
          ok: true,
          status: 200,
          url: String(url),
          json: async () => ({ version: '0.6.4' }),
        };
      },
    });
    const [a, b] = await Promise.all([updater.checkForUpdate(), updater.checkForUpdate()]);
    assert.equal(a.hasUpdate, false);
    assert.equal(b.hasUpdate, false);
    assert.equal(urls.length, 1, 'concurrent up-to-date checkForUpdate must coalesce into 1 package.json fetch and 0 commits API fetches');
    assert.ok(urls[0].includes('package.json'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

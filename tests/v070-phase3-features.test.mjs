import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { FrameCaptureService } from '../src/cua/capture.mjs';
import { createMcpFilterProxy } from '../src/mcp/proxy.mjs';
import { createPipManager } from '../src/pip/manager.mjs';
import { createSettingsStore } from '../src/shared/settings.mjs';
import { classifyGuardrailAction, createCoopCoordinator } from '../src/sidecar/coop.mjs';
import { applyMacroParams, createMacroStore } from '../src/sidecar/macros.mjs';
import { createLivePaneServer } from '../src/sidecar/server.mjs';

function makeTempDir(prefix = 'agy-v070-p3-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

function createFakePipProc(onCmd = null) {
  const proc = new EventEmitter();
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.killed = false;
  proc.exitCode = null;
  proc.cmds = [];
  let buf = '';
  proc.emitEvent = (obj) => {
    proc.stdout.write(`${JSON.stringify(obj)}\n`);
  };
  proc.stdin.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) {
        try {
          const parsed = JSON.parse(line);
          proc.cmds.push(parsed);
          onCmd?.(parsed, proc);
        } catch {
          // Ignore malformed test input.
        }
      }
    }
  });
  proc.kill = () => {
    if (proc.killed) return;
    proc.killed = true;
    proc.exitCode = 0;
    proc.emit('exit', 0, 'SIGTERM');
  };
  return proc;
}

async function createMockServer({
  tempDir,
  windows = [
    {
      pid: 700,
      windowId: 800,
      appName: 'Notes',
      title: 'Production Billing Dashboard',
      bounds: { x: 100, y: 80, width: 1200, height: 800 },
      inVirtualDisplay: false,
      displayId: 1,
      isHostApp: false,
    },
  ],
  onCallTool = null,
  pipManagerOverride = null,
  captureOverride = null,
  allowNonMacDisplay = true,
} = {}) {
  const settingsStore = createSettingsStore({ filePath: join(tempDir, 'settings.json') });
  const toolCalls = [];
  const bridge = {
    getStatus: () => ({ binaryFound: true, binaryPath: '/fake/cua-driver', connected: true }),
    listTools: async () => [
      { name: 'click', description: 'Click', inputSchema: { type: 'object', properties: {} } },
      { name: 'type_text', description: 'Type', inputSchema: { type: 'object', properties: {} } },
      { name: 'agent_display', description: 'VDisplay', inputSchema: { type: 'object', properties: {} } },
      { name: 'parse_visual_regions', description: 'Vision', inputSchema: { type: 'object', properties: {} } },
    ],
    callTool: async (name, args, opts) => {
      toolCalls.push({ name, args });
      if (typeof onCallTool === 'function') {
        const res = await onCallTool(name, args, opts);
        if (res !== undefined) return res;
      }
      if (name === 'agent_display' && args?.action === 'create') {
        return {
          structuredContent: {
            display_id: 99,
            width: args.width,
            height: args.height,
            name: args.name || 'Agent Desktop',
          },
        };
      }
      if (name === 'get_window_state') {
        return {
          structuredContent: {
            screenshot_width: 1200,
            screenshot_height: 800,
            window_bounds: { x: 100, y: 80, width: 1200, height: 800 },
          },
        };
      }
      return { structuredContent: { ok: true, tool: name, args } };
    },
    runCli: async () => ({ stdout: '0.77.1', stderr: '', exitCode: 0 }),
    destroy: () => {},
  };

  const discovery = {
    getSnapshot: async () => ({
      windows: windows.map((w) => ({ ...w })),
      displays: [],
      displaysKnown: true,
      sessions: [],
      permissions: { accessibility: true, screenRecording: true },
    }),
    listWindowsOnly: async () => ({
      windows: windows.map((w) => ({ ...w })),
      displays: [],
    }),
    invalidate: () => {},
    invalidateWindows: () => {},
  };

  const recordingDir = join(tempDir, 'recordings');
  mkdirSync(recordingDir, { recursive: true });

  const srv = await createLivePaneServer({
    port: 0,
    dataDir: tempDir,
    settingsStore,
    bridge,
    discovery,
    capture: captureOverride || undefined,
    pipManager: pipManagerOverride || undefined,
    recordingDir,
    allowNonMacDisplay,
    enableHostInjector: false,
    enableUpdateCheck: false,
    enableWatchdog: false,
  });

  return { srv, bridge, settingsStore, toolCalls, recordingDir };
}

test('F1 & F7: pipManager.grabNativeFrame NDJSON roundtrip feeds FrameCaptureService Tier-0 scstream + P50/P95 stats', async () => {
  const dir = makeTempDir('agy-v070-f1-');
  const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
  let autoRespondGrab = true;
  const fakeProc = createFakePipProc((cmd, proc) => {
    if (cmd.cmd === 'grabFrame' && autoRespondGrab) {
      queueMicrotask(() => {
        proc.emitEvent({
          event: 'frameGrabbed',
          reqId: cmd.reqId,
          ok: true,
          width: 960,
          height: 600,
          data: fakeJpeg.toString('base64'),
        });
      });
    }
  });
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });

  const pip = createPipManager({
    getServerInfo: () => ({ origin: 'http://127.0.0.1:0', token: 'tok' }),
    settingsStore,
    platform: 'darwin',
    dataDir: dir,
    ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
    spawnFn: () => fakeProc,
  });

  try {
    await pip.show({ pid: 700, windowId: 800, appName: 'Notes', manual: true });
    fakeProc.emitEvent({ event: 'ready' });
    fakeProc.emitEvent({ event: 'streamMode', mode: 'scstream', nativeScreenCaptureAccess: true });

    let bridgeCalls = 0;
    const mockBridge = {
      callTool: async () => {
        bridgeCalls += 1;
        return {
          content: [{ type: 'image', data: fakeJpeg.toString('base64'), mimeType: 'image/jpeg' }],
          structuredContent: { screenshot_width: 640, screenshot_height: 400 },
        };
      },
    };
    const capture = new FrameCaptureService(mockBridge, {
      microCacheTtlMs: 0,
      nativeFrameProvider: (opts) => pip.grabNativeFrame(opts),
    });

    const f1 = await capture.capture({
      pid: 700,
      windowId: 800,
      format: 'jpeg',
      maxDimension: 960,
      quality: 82,
    });
    assert.equal(f1.source, 'scstream');
    assert.equal(f1.width, 960);
    assert.equal(f1.height, 600);
    assert.equal(bridgeCalls, 0, 'Tier-0 SCStream hit must bypass cua-driver bridge completely');

    // Requesting PNG must skip SCStream JPEG fast-path and fall back to bridge
    const f2 = await capture.capture({
      pid: 700,
      windowId: 800,
      format: 'png',
      maxDimension: 960,
    });
    assert.equal(f2.source, 'driver');
    assert.equal(bridgeCalls, 1);

    // Requesting a different windowId not streamed by PiP must gracefully fall back to bridge
    const f3 = await capture.capture({
      pid: 700,
      windowId: 999,
      format: 'jpeg',
      maxDimension: 960,
    });
    assert.equal(f3.source, 'driver');
    assert.equal(bridgeCalls, 2);

    const stats = capture.getStats();
    assert.equal(stats.nativeStreamHits, 1);
    assert.equal(stats.totalCaptures, 3);
    assert.ok(Array.isArray(stats.recentLatencies) && stats.recentLatencies.length === 3);
    assert.ok(Number.isFinite(stats.p50LatencyMs) && stats.p50LatencyMs >= 0);
    assert.ok(Number.isFinite(stats.p95LatencyMs) && stats.p95LatencyMs >= stats.p50LatencyMs);

    // Helper sudden exit must settle pending grabNativeFrame waiters cleanly to null (no hang)
    autoRespondGrab = false;
    const pendingGrab = pip.grabNativeFrame({ windowId: 800, timeoutMs: 1500 });
    fakeProc.kill();
    const exitedRes = await pendingGrab;
    assert.equal(exitedRes, null);
  } finally {
    await pip.destroy();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('F2: Macro store CRUD, param substitution, /api/timeline/replay, /api/macros/*, Guardrail block & Viewer 403', async () => {
  const dir = makeTempDir('agy-v070-f2-');
  const store = createMacroStore({ dataDir: dir });

  const saved = store.save({
    name: 'Login Flow',
    app: 'Notes',
    steps: [
      { tool: 'click', args: { x: 120, y: 240 } },
      { tool: 'type_text', args: { text: '<INPUT_TEXT>' } },
      { tool: 'type_text', args: { text: 'Hello {{username}}' } },
    ],
  });
  assert.ok(saved.id.startsWith('mac_'));
  assert.equal(saved.params.length, 2);
  assert.deepEqual(
    saved.params.map((p) => p.name),
    ['input_text', 'username'],
  );

  const hydrated = applyMacroParams(saved.steps, { input_text: 'secret123', username: 'Ada' });
  assert.equal(hydrated[1].args.text, 'secret123');
  assert.equal(hydrated[2].args.text, 'Hello Ada');
  assert.equal(saved.steps[1].args.text, '<INPUT_TEXT>');

  const reloaded = createMacroStore({ dataDir: dir });
  assert.equal(reloaded.list().length, 1);
  assert.equal(reloaded.findByIdOrName('login flow')?.id, saved.id);

  const { srv, toolCalls } = await createMockServer({ tempDir: dir });
  try {
    const adminH = { Authorization: `Bearer ${srv.adminToken}`, 'Content-Type': 'application/json' };
    const viewerH = { Authorization: `Bearer ${srv.viewerToken}`, 'Content-Type': 'application/json' };

    const vMacros = await fetch(`${srv.origin}/api/macros`, { headers: viewerH });
    assert.equal(vMacros.status, 403);
    const vReplay = await fetch(`${srv.origin}/api/timeline/replay`, {
      method: 'POST',
      headers: viewerH,
      body: JSON.stringify({ steps: [{ tool: 'click', args: { x: 10, y: 10 } }] }),
    });
    assert.equal(vReplay.status, 403);

    const saveRes = await fetch(`${srv.origin}/api/macros/save`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        name: 'Quick Note',
        app: 'Notes',
        steps: [
          { tool: 'click', args: { x: 50, y: 60 } },
          { tool: 'type_text', args: { text: 'Note: {{topic}}' } },
        ],
      }),
    });
    const saveData = await saveRes.json();
    assert.equal(saveRes.status, 200);
    assert.equal(saveData.ok, true);
    assert.equal(saveData.macro.params.length, 1);

    const listRes = await fetch(`${srv.origin}/api/macros`, { headers: adminH });
    const listData = await listRes.json();
    assert.equal(listRes.status, 200);
    assert.ok(listData.macros.some((m) => m.id === saveData.macro.id));

    const runRes = await fetch(`${srv.origin}/api/macros/run`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        id: saveData.macro.id,
        pid: 700,
        windowId: 800,
        paramValues: { topic: 'v0.7.0 launch' },
      }),
    });
    const runData = await runRes.json();
    assert.equal(runRes.status, 200);
    assert.equal(runData.ok, true);
    assert.equal(runData.completedSteps, 2);
    assert.ok(
      toolCalls.some((c) => c.name === 'type_text' && c.args.text === 'Note: v0.7.0 launch'),
      'macro param substitution must reach cua-driver bridge',
    );

    // Replay blocked by Guardrail when targeting protected app (1Password)
    const replayBlockedPromise = fetch(`${srv.origin}/api/timeline/replay`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        pid: 700,
        windowId: 800,
        app: '1Password',
        steps: [{ tool: 'click', args: { x: 10, y: 10 } }],
      }),
    });
    await new Promise((r) => setTimeout(r, 60));
    const stData = await (await fetch(`${srv.origin}/api/state`, { headers: adminH })).json();
    assert.ok(stData.coop?.pendingGuardrail?.id, 'replay on protected app must trigger Guardrail confirmation');
    await fetch(`${srv.origin}/api/guardrail/resolve`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ id: stData.coop.pendingGuardrail.id, decision: 'deny' }),
    });
    const replayBlocked = await (await replayBlockedPromise).json();
    assert.equal(replayBlocked.ok, false);
    assert.equal(replayBlocked.blockedByGuardrail, true);

    const delRes = await fetch(`${srv.origin}/api/macros/delete`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ id: saveData.macro.id }),
    });
    const delData = await delRes.json();
    assert.equal(delRes.status, 200);
    assert.equal(delData.deleted, true);

    // Malformed partial replay batch must fail closed (400 INVALID_ARGUMENT) without executing any step
    const prevCalls = toolCalls.length;
    const badBatchRes = await fetch(`${srv.origin}/api/timeline/replay`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        pid: 700,
        windowId: 800,
        steps: [
          { tool: 'click', args: { x: 10, y: 10 } },
          { tool: 'kill_app', args: { pid: 700 } },
        ],
      }),
    });
    assert.equal(badBatchRes.status, 400);
    assert.equal(toolCalls.length, prevCalls, 'malformed batch must never execute partial steps');

    // Missing required step arguments must also fail closed (400 INVALID_ARGUMENT)
    const missingArgRes = await fetch(`${srv.origin}/api/timeline/replay`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        pid: 700,
        windowId: 800,
        steps: [{ tool: 'click', args: {} }],
      }),
    });
    assert.equal(missingArgRes.status, 400);
    assert.equal(toolCalls.length, prevCalls);
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('F2 (MCP opt-in): run_macro tool is absent by default and injected ONLY when extraTools includes run_macro', async () => {
  const dir = makeTempDir('agy-v070-f2-mcp-');
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });

  const clientIn = new PassThrough();
  const clientOut = new PassThrough();
  const clientErr = new PassThrough();
  const waiters = new Map();
  let outBuf = '';
  clientOut.on('data', (chunk) => {
    outBuf += chunk.toString('utf8');
    let idx;
    while ((idx = outBuf.indexOf('\n')) !== -1) {
      const line = outBuf.slice(0, idx).trim();
      outBuf = outBuf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && waiters.has(msg.id)) {
        const resolveFn = waiters.get(msg.id);
        waiters.delete(msg.id);
        resolveFn(msg);
      }
    }
  });

  const upstreamProc = new EventEmitter();
  upstreamProc.stdin = new PassThrough();
  upstreamProc.stdout = new PassThrough();
  upstreamProc.stderr = new PassThrough();
  upstreamProc.killed = false;
  upstreamProc.kill = () => {
    upstreamProc.killed = true;
    upstreamProc.emit('exit', 0, 'SIGTERM');
  };
  let upBuf = '';
  upstreamProc.stdin.on('data', (chunk) => {
    upBuf += chunk.toString('utf8');
    let idx;
    while ((idx = upBuf.indexOf('\n')) !== -1) {
      const line = upBuf.slice(0, idx).trim();
      upBuf = upBuf.slice(idx + 1);
      if (!line) continue;
      const req = JSON.parse(line);
      if (req.method === 'initialize') {
        upstreamProc.stdout.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: req.id,
            result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'mock', version: '0.77.1' } },
          })}\n`,
        );
      } else if (req.method === 'tools/list') {
        upstreamProc.stdout.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: req.id,
            result: {
              tools: [{ name: 'click', description: 'Click', inputSchema: { type: 'object', properties: {} } }],
            },
          })}\n`,
        );
      }
    }
  });

  let calledWith = null;
  const proxy = createMcpFilterProxy({
    inStream: clientIn,
    outStream: clientOut,
    errStream: clientErr,
    settingsStore,
    settingsPollIntervalMs: 0,
    spawnFn: () => upstreamProc,
    resolveBinaryFn: () => '/fake/cua-driver',
    onRunMacro: async (args) => {
      calledWith = args;
      return { ok: true, completedSteps: 3, totalSteps: 3, durationMs: 42 };
    },
  });

  let seq = 1;
  const send = (method, params = {}) =>
    new Promise((resolveFn) => {
      const id = seq++;
      waiters.set(id, resolveFn);
      clientIn.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  try {
    await send('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } });

    const listDefault = await send('tools/list');
    const namesDefault = listDefault.result.tools.map((t) => t.name);
    assert.equal(namesDefault.includes('run_macro'), false, 'run_macro must be strictly opt-in');

    settingsStore.update({ extraTools: ['run_macro'] });
    proxy.syncSettings();
    const listOptIn = await send('tools/list');
    const namesOptIn = listOptIn.result.tools.map((t) => t.name);
    assert.equal(namesOptIn.includes('run_macro'), true, 'run_macro must appear when opted in via extraTools');

    const callRes = await send('tools/call', {
      name: 'run_macro',
      arguments: { name: 'Quick Note', params: { topic: 'Hello' }, pid: 700, window_id: 800 },
    });
    assert.notEqual(callRes.result.isError, true);
    assert.equal(calledWith.name, 'Quick Note');
    assert.deepEqual(calledWith.paramValues, { topic: 'Hello' });
  } finally {
    proxy.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('F3: GET /api/window/visual-regions normalizes regions, handles PERCEPTION_UNAVAILABLE, and enforces Viewer 403', async () => {
  const dir = makeTempDir('agy-v070-f3-');
  let perceptionEnabled = true;

  const { srv } = await createMockServer({
    tempDir: dir,
    onCallTool: async (name) => {
      if (name !== 'parse_visual_regions') return undefined;
      if (!perceptionEnabled) {
        const err = new Error('cua-perception extension is not installed');
        err.code = 'UNSUPPORTED';
        throw err;
      }
      return {
        structuredContent: {
          image_width: 1200,
          image_height: 800,
          regions: [
            { id: 'r1', label: 'Submit Button', kind: 'button', x: 600, y: 400, width: 120, height: 40, confidence: 0.96 },
          ],
        },
      };
    },
  });

  try {
    const adminH = { Authorization: `Bearer ${srv.adminToken}` };
    const viewerH = { Authorization: `Bearer ${srv.viewerToken}` };

    const vRes = await fetch(`${srv.origin}/api/window/visual-regions?pid=700&window_id=800`, { headers: viewerH });
    assert.equal(vRes.status, 403);

    const okRes = await fetch(`${srv.origin}/api/window/visual-regions?pid=700&window_id=800`, { headers: adminH });
    const okData = await okRes.json();
    assert.equal(okRes.status, 200);
    assert.equal(okData.ok, true);
    assert.equal(okData.available, true);
    assert.equal(okData.regions.length, 1);
    assert.equal(okData.regions[0].rx, 0.5);
    assert.equal(okData.regions[0].ry, 0.5);
    assert.equal(okData.regions[0].rw, 0.1);
    assert.equal(okData.regions[0].rh, 0.05);

    perceptionEnabled = false;
    const unavailRes = await fetch(`${srv.origin}/api/window/visual-regions?pid=700&window_id=800&force=1`, {
      headers: adminH,
    });
    const unavailData = await unavailRes.json();
    assert.equal(unavailRes.status, 200);
    assert.equal(unavailData.available, false);
    assert.equal(unavailData.code, 'PERCEPTION_UNAVAILABLE');
    assert.deepEqual(unavailData.regions, []);
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('F4: HEVC codec forwarding, .events.json bookmark sidecar, Range 206 streaming, path traversal block, delete & cross-platform driver bridge', async () => {
  const dir = makeTempDir('agy-v070-f4-');
  const recDir = join(dir, 'recordings');
  mkdirSync(recDir, { recursive: true });
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  settingsStore.update({ recordingCodec: 'hevc' });

  let recOutPath = '';
  const fakeProc = createFakePipProc((cmd, proc) => {
    if (cmd.cmd === 'startRecording') {
      recOutPath = cmd.outputPath;
      writeFileSync(recOutPath, Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'));
      queueMicrotask(() => proc.emitEvent({ event: 'recordingState', active: true, outputPath: recOutPath }));
    } else if (cmd.cmd === 'stopRecording') {
      queueMicrotask(() =>
        proc.emitEvent({
          event: 'recordingState',
          active: false,
          outputPath: recOutPath,
          durationMs: 2500,
          frameCount: 150,
          bytes: 36,
        }),
      );
    }
  });

  const pipMac = createPipManager({
    getServerInfo: () => ({ origin: 'http://127.0.0.1:0', token: 'tok' }),
    settingsStore,
    platform: 'darwin',
    dataDir: dir,
    recordingDir: recDir,
    ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
    spawnFn: () => fakeProc,
  });

  try {
    await pipMac.startRecording({ pid: 700, windowId: 800, appName: 'Notes' });
    const startCmd = fakeProc.cmds.find((c) => c.cmd === 'startRecording');
    assert.equal(startCmd.codec, 'hevc', 'HEVC codec setting must be forwarded to Swift helper');

    await pipMac.reportActivity({
      pid: 700,
      windowId: 800,
      app: 'Notes',
      tool: 'click',
      phase: 'finish',
    });
    const stopped = await pipMac.stopRecording();
    assert.equal(stopped.active, false);
    const sidecarPath = recOutPath.replace(/\.mp4$/i, '.events.json');
    assert.equal(existsSync(sidecarPath), true, '.events.json bookmark sidecar must be persisted');
    const sidecarJson = JSON.parse(readFileSync(sidecarPath, 'utf8'));
    assert.equal(sidecarJson.codec, 'hevc');
    assert.ok(sidecarJson.bookmarks.some((b) => b.tool === 'click'));

    // Cross-platform non-macOS recording via cua-driver start_recording / stop_recording
    const driverRecCalls = [];
    const pipWin = createPipManager({
      getServerInfo: () => ({ origin: 'http://127.0.0.1:0', token: 'tok' }),
      settingsStore,
      bridge: {
        callTool: async (name, args) => {
          driverRecCalls.push({ name, args });
          if (name === 'start_recording' && args?.output_path) {
            writeFileSync(args.output_path, Buffer.from('WIN_MP4_DATA'));
          }
          return { structuredContent: { ok: true } };
        },
      },
      platform: 'win32',
      dataDir: dir,
      recordingDir: recDir,
    });
    assert.equal(pipWin.getRecordingStatus().supported, true);
    assert.equal(pipWin.getRecordingStatus().backend, 'driver');
    await pipWin.startRecording({ pid: 700, windowId: 800, appName: 'Calc' });
    await pipWin.stopRecording();
    assert.deepEqual(
      driverRecCalls.map((c) => c.name),
      ['start_recording', 'stop_recording'],
    );
    await pipWin.destroy();

    const { srv } = await createMockServer({ tempDir: dir, pipManagerOverride: pipMac });
    try {
      const adminH = { Authorization: `Bearer ${srv.adminToken}`, 'Content-Type': 'application/json' };
      const viewerH = { Authorization: `Bearer ${srv.viewerToken}`, 'Content-Type': 'application/json' };

      assert.equal((await fetch(`${srv.origin}/api/recordings`, { headers: viewerH })).status, 403);
      assert.equal(
        (await fetch(`${srv.origin}/api/recordings/stream?path=${encodeURIComponent(recOutPath)}`, { headers: viewerH }))
          .status,
        403,
      );
      assert.equal(
        (
          await fetch(`${srv.origin}/api/recordings/delete`, {
            method: 'POST',
            headers: viewerH,
            body: JSON.stringify({ path: recOutPath }),
          })
        ).status,
        403,
      );

      const listRes = await fetch(`${srv.origin}/api/recordings`, { headers: adminH });
      const listData = await listRes.json();
      assert.equal(listRes.status, 200);
      const hit = listData.recordings.find((r) => r.path === recOutPath);
      assert.ok(hit, 'saved recording must appear in /api/recordings');
      assert.equal(hit.codec, 'hevc');
      assert.ok(hit.bookmarks.length >= 1);

      const fullRes = await fetch(`${srv.origin}/api/recordings/stream?path=${encodeURIComponent(recOutPath)}`, {
        headers: adminH,
      });
      assert.equal(fullRes.status, 200);
      assert.equal(await fullRes.text(), '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ');

      const rangeRes = await fetch(`${srv.origin}/api/recordings/stream?path=${encodeURIComponent(recOutPath)}`, {
        headers: { ...adminH, Range: 'bytes=10-15' },
      });
      assert.equal(rangeRes.status, 206);
      assert.equal(rangeRes.headers.get('content-range'), 'bytes 10-15/36');
      assert.equal(await rangeRes.text(), 'ABCDEF');

      const badRangeRes = await fetch(`${srv.origin}/api/recordings/stream?path=${encodeURIComponent(recOutPath)}`, {
        headers: { ...adminH, Range: 'bytes=999-1200' },
      });
      assert.equal(badRangeRes.status, 416);

      const outsideFile = join(dir, 'secret.mp4');
      writeFileSync(outsideFile, Buffer.from('SECRET'));
      const symLinkPath = join(recDir, 'escape.mp4');
      symlinkSync(outsideFile, symLinkPath);
      assert.equal(
        (await fetch(`${srv.origin}/api/recordings/stream?path=${encodeURIComponent(outsideFile)}`, { headers: adminH }))
          .status,
        403,
      );
      assert.equal(
        (await fetch(`${srv.origin}/api/recordings/stream?path=${encodeURIComponent(symLinkPath)}`, { headers: adminH }))
          .status,
        403,
      );

      const delRes = await fetch(`${srv.origin}/api/recordings/delete`, {
        method: 'POST',
        headers: adminH,
        body: JSON.stringify({ path: recOutPath }),
      });
      assert.equal(delRes.status, 200);
      assert.equal(existsSync(recOutPath), false);
      assert.equal(existsSync(sidecarPath), false);
    } finally {
      await srv.close();
    }
  } finally {
    await pipMac.destroy();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('F5: Guardrail sensitive window title/URL keywords, per-tool switches & timeline audit badges', async () => {
  const dir = makeTempDir('agy-v070-f5-');
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  settingsStore.update({
    guardrailsSensitiveKeywords: ['Billing', 'prod.internal'],
    guardrailsGuardedTools: ['kill_app', 'run_script', 'clipboard_write'],
  });

  const matchTitle = classifyGuardrailAction({
    tool: 'click',
    app: 'Safari',
    title: 'Stripe Billing Checkout',
    sensitiveKeywords: ['Billing'],
    guardedTools: ['kill_app'],
  });
  assert.equal(matchTitle.highRisk, true);
  assert.equal(matchTitle.category, 'sensitive_keyword');

  const matchUrl = classifyGuardrailAction({
    tool: 'click',
    app: 'Chrome',
    url: 'https://prod.internal/admin',
    sensitiveKeywords: ['prod.internal'],
    guardedTools: ['kill_app'],
  });
  assert.equal(matchUrl.highRisk, true);
  assert.equal(matchUrl.category, 'sensitive_keyword');

  const matchToolOn = classifyGuardrailAction({
    tool: 'clipboard_write',
    app: 'Notes',
    guardedTools: ['clipboard_write'],
  });
  assert.equal(matchToolOn.highRisk, true);
  const matchToolOff = classifyGuardrailAction({
    tool: 'clipboard_write',
    app: 'Notes',
    guardedTools: ['kill_app'],
  });
  assert.equal(matchToolOff.highRisk, false);

  const audits = [];
  const fakeProc = createFakePipProc();
  const pip = createPipManager({
    getServerInfo: () => ({ origin: 'http://127.0.0.1:0', token: 'tok' }),
    settingsStore,
    platform: 'darwin',
    dataDir: dir,
    ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
    spawnFn: () => fakeProc,
  });
  const coop = createCoopCoordinator({
    settingsStore,
    onGuardrailAudited: (ev) => {
      audits.push(ev);
      pip.recordGuardrailAudit(ev);
    },
  });
  try {
    const prePromise = coop.preflight({
      tool: 'clipboard_write',
      args: { text: 'hello' },
      app: 'Notes',
      pid: 700,
      windowId: 800,
    });
    const pending = coop.getState().pendingGuardrail;
    assert.ok(pending?.id);
    coop.resolveGuardrail({ id: pending.id, decision: 'allow_once' });
    const pre = await prePromise;
    assert.equal(pre.allow, true);
    assert.equal(audits.length, 1);
    assert.equal(audits[0].decision, 'allow_once');
    assert.equal(audits[0].tool, 'clipboard_write');
    // End-to-end check: allow_once must normalize to guardrailAudit.decision === 'allow' on timeline
    const logAfterAllow = pip.getActivityLog();
    assert.equal(logAfterAllow[0]?.guardrailAudit?.decision, 'allow');
    assert.equal(logAfterAllow[0]?.isError, false);

    // Verify deny normalizes to guardrailAudit.decision === 'deny' and marks row isError: true
    const denyPromise = coop.preflight({
      tool: 'kill_app',
      args: { pid: 700 },
      app: 'Notes',
      pid: 700,
      windowId: 800,
    });
    const pendingDeny = coop.getState().pendingGuardrail;
    assert.ok(pendingDeny?.id);
    coop.resolveGuardrail({ id: pendingDeny.id, decision: 'deny' });
    const denyRes = await denyPromise;
    assert.equal(denyRes.allow, false);
    const logAfterDeny = pip.getActivityLog();
    assert.equal(logAfterDeny[0]?.guardrailAudit?.decision, 'deny');
    assert.equal(logAfterDeny[0]?.isError, true);
  } finally {
    coop.destroy();
    await pip.destroy();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('F6 & F8: 390x844 mobile virtual display, Mission Control Viewer redaction, and cross-platform /api/coop/double-esc', async () => {
  const dir = makeTempDir('agy-v070-f6-f8-');
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  const fakeProc = createFakePipProc();
  const pip = createPipManager({
    getServerInfo: () => ({ origin: 'http://127.0.0.1:0', token: 'tok' }),
    settingsStore,
    platform: 'darwin',
    dataDir: dir,
    ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
    spawnFn: () => fakeProc,
  });
  const { srv } = await createMockServer({ tempDir: dir, pipManagerOverride: pip });
  try {
    const adminH = { Authorization: `Bearer ${srv.adminToken}`, 'Content-Type': 'application/json' };
    const viewerH = { Authorization: `Bearer ${srv.viewerToken}`, 'Content-Type': 'application/json' };

    const vdispOk = await fetch(`${srv.origin}/api/display/create`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ width: 390, height: 844, name: 'Mobile Preview' }),
    });
    const vdispData = await vdispOk.json();
    assert.equal(vdispOk.status, 200);
    assert.equal(vdispData.display.width, 390);
    assert.equal(vdispData.display.height, 844);

    const vdispClamp = await fetch(`${srv.origin}/api/display/create`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ width: 200, height: 844 }),
    });
    const vdispClampData = await vdispClamp.json();
    assert.equal(vdispClamp.status, 200);
    assert.equal(vdispClampData.display.width, 360, 'width below 360 must clamp safely to 360');

    const idleEsc = await fetch(`${srv.origin}/api/coop/double-esc`, {
      method: 'POST',
      headers: adminH,
      body: '{}',
    });
    const idleEscData = await idleEsc.json();
    assert.equal(idleEsc.status, 200);
    assert.equal(idleEscData.paused, false, 'double-esc while idle must not pre-lock paused');

    await fetch(`${srv.origin}/api/pip/activity`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        pid: 700,
        windowId: 800,
        app: 'Notes',
        tool: 'click',
        phase: 'start',
        conversationId: 'conv-mission-1',
      }),
    });

    const adminState = await (await fetch(`${srv.origin}/api/state`, { headers: adminH })).json();
    assert.ok(Array.isArray(adminState.pip.activeRuns) && adminState.pip.activeRuns.length >= 1);

    const viewerState = await (await fetch(`${srv.origin}/api/state`, { headers: viewerH })).json();
    assert.equal(viewerState.pip.activeRuns, undefined, 'Viewer must never receive admin activeRuns metadata');

    const activeEsc = await fetch(`${srv.origin}/api/coop/double-esc`, {
      method: 'POST',
      headers: adminH,
      body: '{}',
    });
    const activeEscData = await activeEsc.json();
    assert.equal(activeEsc.status, 200);
    assert.equal(activeEscData.paused, true);
    assert.equal(activeEscData.coop.paused, true);
    assert.equal(activeEscData.coop.reason, 'double_esc');
  } finally {
    await srv.close();
    await pip.destroy();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Phase 3 UI static invariants: 4-Tab Settings preserved, Viewer HTML untouched, zero ESM, Phase 3 DOM IDs present', () => {
  const root = new URL('..', import.meta.url).pathname;
  const settingsHtml = readFileSync(join(root, 'src/sidecar/ui/settings.html'), 'utf8');
  const indexHtml = readFileSync(join(root, 'src/sidecar/ui/index.html'), 'utf8');
  const viewerHtml = readFileSync(join(root, 'src/sidecar/ui/viewer.html'), 'utf8');

  const tabMatches = settingsHtml.match(/class="nav-item[^"]*"/g) || [];
  assert.equal(tabMatches.length, 4, 'Settings page must preserve strict 4-Tab layout');

  for (const id of [
    'packed-guide-banner',
    'btn-switch-packed',
    'card-perf-sparkline',
    'perf-sparkline-svg',
    'set-recording-codec',
    'set-guardrails-keywords',
    'guardrails-tools-grid',
    '390x844',
  ]) {
    assert.ok(settingsHtml.includes(id), `settings.html missing Phase 3 element: ${id}`);
  }

  for (const id of [
    'mission-wrap',
    'btn-open-gallery',
    'btn-replay-timeline',
    'btn-save-macro',
    'macros-panel',
    'lb-xray-mode-wrap',
    'gallery-modal',
  ]) {
    assert.ok(indexHtml.includes(id), `index.html missing Phase 3 element: ${id}`);
    assert.equal(viewerHtml.includes(id), false, `viewer.html must NOT leak admin element: ${id}`);
  }

  // Producer/consumer contract: Swift frameGrabbed MUST emit canonical "data" field consumed by manager.mjs
  const pipSwift = readFileSync(join(root, 'src/pip/swift/05-PipController.swift'), 'utf8');
  assert.ok(pipSwift.includes('"event": "frameGrabbed"'), '05-PipController.swift must emit frameGrabbed');
  assert.ok(
    pipSwift.includes('"data": jpeg.base64EncodedString()'),
    '05-PipController.swift must emit canonical "data" key matching manager.mjs',
  );
});

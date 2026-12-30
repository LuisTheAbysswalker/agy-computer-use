import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import {
  CuaError,
  CuaMcpBridge,
  normalizeDriverConfig,
  validateCursorConfigPatch,
  validateDriverChannel,
} from '../src/cua/bridge.mjs';
import { createMcpFilterProxy } from '../src/mcp/proxy.mjs';
import { MAX_FILMSTRIP, createPipManager } from '../src/pip/manager.mjs';
import {
  GUI_ACTIVITY_TOOLS,
  INPUT_TEXT_PLACEHOLDER,
  extractActivityFromToolCall,
  sanitizeStepSpec,
} from '../src/pip/runtime-bridge.mjs';
import { generateActivityExport } from '../src/sidecar/exporter.mjs';
import { createLivePaneServer } from '../src/sidecar/server.mjs';
import { createSettingsStore } from '../src/shared/settings.mjs';

function createFakeProcess(onCmd) {
  const proc = new EventEmitter();
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.killed = false;
  proc.exitCode = null;
  proc.commands = [];
  proc.kill = () => {
    proc.killed = true;
    proc.exitCode = 0;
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
      const msg = JSON.parse(line);
      proc.commands.push(msg);
      onCmd?.(msg, proc);
    }
  });
  return proc;
}

function createTempSettingsStore() {
  const dir = mkdtempSync(join(tmpdir(), 'agy-s3-settings-'));
  return {
    dir,
    store: createSettingsStore({ filePath: join(dir, 'settings.json') }),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

async function readSseEventsUntil(res, predicate, timeoutMs = 2_000) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const events = [];
  let buffer = '';
  let timer;

  const parseFrames = () => {
    let splitIdx;
    while ((splitIdx = buffer.indexOf('\n\n')) !== -1) {
      const rawBlock = buffer.slice(0, splitIdx);
      buffer = buffer.slice(splitIdx + 2);
      const lines = rawBlock.split('\n');
      let event = 'message';
      let dataLines = [];
      for (const line of lines) {
        if (line.startsWith(':')) continue;
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
      }
      if (dataLines.length > 0) {
        let parsed = dataLines.join('\n');
        try {
          parsed = JSON.parse(parsed);
        } catch {
          // Keep raw text.
        }
        events.push({ event, data: parsed });
      }
    }
  };

  try {
    await Promise.race([
      (async () => {
        while (!predicate(events)) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          parseFrames();
        }
      })(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('SSE read timeout')), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
  return events;
}

function createSection3MockBridge({ elements = null, windows = null, cliHandler = null } = {}) {
  const defaultWindows = windows ?? [
    {
      pid: 42,
      window_id: 99,
      app_name: 'Calculator',
      title: 'Calculator',
      is_on_screen: true,
      z_index: 0,
      bounds: { x: 100, y: 80, width: 400, height: 500 },
    },
  ];
  const defaultElements = elements ?? [
    // Global macOS menu bar outside window bounds -> MUST be filtered out!
    { element_index: 0, role: 'AXMenuBar', title: 'Menu Bar', frame: { x: 0, y: 0, w: 1440, h: 24 } },
    { element_index: 1, role: 'AXMenuBarItem', title: 'Apple', frame: { x: 10, y: 0, w: 30, h: 24 } },
    // Window root
    { element_index: 2, role: 'AXWindow', title: 'Calculator', frame: { x: 100, y: 80, w: 400, h: 500 } },
    // Interactive buttons inside window
    { element_index: 3, role: 'AXButton', label: 'AC', frame: { x: 120, y: 180, w: 80, h: 50 } },
    { element_index: 4, role: 'AXButton', description: 'Equals', frame: { x: 400, y: 500, w: 80, h: 60 } },
  ];

  const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
  const bridge = new CuaMcpBridge({
    binaryPath: '/mock/cua-driver',
    execFileFn: async (bin, args) => {
      if (cliHandler) return cliHandler(bin, args);
      return { stdout: '{}', stderr: '' };
    },
  });

  bridge.callTool = async (name, args) => {
    if (name === 'list_windows') {
      return { structuredContent: { windows: defaultWindows } };
    }
    if (name === 'agent_display' && args.action === 'list') {
      return { structuredContent: { displays: [] } };
    }
    if (name === 'list_sessions') {
      return { structuredContent: { sessions: [] } };
    }
    if (name === 'check_permissions') {
      return { structuredContent: { accessibility: true, screen_recording: true } };
    }
    if (name === 'get_window_state') {
      if (args.include_screenshot === false) {
        return { structuredContent: { elements: defaultElements } };
      }
      return {
        content: [{ type: 'image', mimeType: 'image/jpeg', data: jpegBytes.toString('base64') }],
        structuredContent: { screenshot_width: 320, screenshot_height: 400 },
      };
    }
    return { structuredContent: {} };
  };

  return bridge;
}

// ============================================================================
// 1. #9 SSE Hub + GET /api/events (auth, broadcast, conversation scope, limit, teardown)
// ============================================================================

test('#9 SSE /api/events enforces auth, broadcasts scoped events, enforces client cap (503), and closes cleanly without hanging', async () => {
  const mockBridge = createSection3MockBridge();
  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 's3-admin',
    viewerToken: 's3-viewer',
    bridge: mockBridge,
    disableHostPreload: true,
    maxSseClients: 2,
    sseHeartbeatMs: 60_000,
  });

  const ac1 = new AbortController();
  const ac2 = new AbortController();
  try {
    // Unauthenticated -> 401
    const unauth = await fetch(`${srv.origin}/api/events`);
    assert.equal(unauth.status, 401);

    // Viewer token allowed, conversationId scoped to conv-A
    const res1 = await fetch(`${srv.origin}/api/events?conversationId=conv-A`, {
      headers: { 'X-Sidecar-Token': 's3-viewer' },
      signal: ac1.signal,
    });
    assert.equal(res1.status, 200);
    assert.match(res1.headers.get('content-type') || '', /text\/event-stream/);
    assert.equal(res1.headers.get('cache-control'), 'no-cache, no-transform');
    assert.equal(res1.headers.get('x-accel-buffering'), 'no');

    // Admin token allowed (second client fills cap=2)
    const res2 = await fetch(`${srv.origin}/api/events?conversationId=conv-B`, {
      headers: { 'X-Sidecar-Token': 's3-admin' },
      signal: ac2.signal,
    });
    assert.equal(res2.status, 200);

    // Third client exceeds maxSseClients=2 -> fail-closed 503 TOO_MANY_STREAMS
    const res3 = await fetch(`${srv.origin}/api/events`, {
      headers: { 'X-Sidecar-Token': 's3-admin' },
    });
    assert.equal(res3.status, 503);
    const body3 = await res3.json();
    assert.equal(body3.code, 'TOO_MANY_STREAMS');

    // Broadcast conv-B activity (should NOT reach conv-A) followed by global state-hint + sensitive scrub test
    setTimeout(() => {
      srv.eventHub.broadcast(
        'activity',
        { tool: 'click', token: 'LEAK_TOKEN', clipboardText: 'LEAK_CLIP', pid: 42 },
        { conversationId: 'conv-B' },
      );
      srv.eventHub.broadcast('state-hint', { reason: 'refresh', adminToken: 'LEAK_ADMIN' });
    }, 20);

    const evsA = await readSseEventsUntil(res1, (list) => list.some((e) => e.event === 'state-hint'));
    const evsB = await readSseEventsUntil(res2, (list) => list.some((e) => e.event === 'state-hint'));

    assert.equal(evsA[0].event, 'connected');
    assert.equal(evsA.some((e) => e.event === 'activity'), false, 'conv-A must not receive conv-B activity');
    assert.equal(evsB.some((e) => e.event === 'activity'), true, 'conv-B must receive conv-B activity');

    // Verify sensitive keys were scrubbed
    const rawSerialized = JSON.stringify({ evsA, evsB });
    assert.equal(rawSerialized.includes('LEAK_TOKEN'), false);
    assert.equal(rawSerialized.includes('LEAK_CLIP'), false);
    assert.equal(rawSerialized.includes('LEAK_ADMIN'), false);

    // Leave res1/res2 open when calling srv.close() to prove eventHub.closeAll() prevents hang!
  } finally {
    await srv.close();
    ac1.abort();
    ac2.abort();
  }
  assert.equal(srv.eventHub.getClientCount(), 0);
});

// ============================================================================
// 2. #9 Runtime-Bridge & MCP Proxy Audit Enrichment (zero clipboard/text leak)
// ============================================================================

test('#9 runtime-bridge tracks kill_app/bring_to_front/clipboard_*, detects foreground, and redacts sensitive inputs', () => {
  for (const t of ['kill_app', 'bring_to_front', 'clipboard_read', 'clipboard_write']) {
    assert.equal(GUI_ACTIVITY_TOOLS.has(t), true, `${t} must be in GUI_ACTIVITY_TOOLS`);
  }

  const fgClick = extractActivityFromToolCall('click', {
    pid: 42,
    window_id: 99,
    x: 120,
    y: 240,
    delivery_mode: 'foreground',
  });
  assert.equal(fgClick.foreground, true);
  assert.deepEqual(fgClick.stepSpec, {
    tool: 'click',
    args: { pid: 42, window_id: 99, x: 120, y: 240 },
  });

  const front = extractActivityFromToolCall('bring_to_front', { pid: 42, window_id: 99 });
  assert.equal(front.foreground, true);

  const typed = extractActivityFromToolCall('type_text', {
    pid: 42,
    window_id: 99,
    text: 'SuperSecretPassword123!',
    role: 'AXTextField',
    name: 'Password',
  });
  assert.equal(typed.stepSpec.args.text, INPUT_TEXT_PLACEHOLDER);
  assert.equal(JSON.stringify(typed).includes('SuperSecretPassword123!'), false);

  const setVal = extractActivityFromToolCall('set_value', {
    pid: 42,
    window_id: 99,
    value: 'TOP_SECRET_API_KEY',
    name: 'Token',
  });
  assert.equal(setVal.stepSpec.args.value, INPUT_TEXT_PLACEHOLDER);
  assert.equal(JSON.stringify(setVal).includes('TOP_SECRET_API_KEY'), false);

  const clipWrite = extractActivityFromToolCall('clipboard_write', {
    text: 'PRIVATE_CLIPBOARD_DATA',
    content: 'MORE_PRIVATE_DATA',
  });
  assert.equal(clipWrite.tool, 'clipboard_write');
  assert.equal(JSON.stringify(clipWrite).includes('PRIVATE_CLIPBOARD_DATA'), false);
  assert.equal(JSON.stringify(clipWrite).includes('MORE_PRIVATE_DATA'), false);
  assert.deepEqual(clipWrite.stepSpec, { tool: 'clipboard_write', args: {} });

  // Nested run_steps must also redact type_text & set_value
  const batch = sanitizeStepSpec('run_steps', {
    pid: 42,
    steps: [
      { tool: 'click', args: { x: 10, y: 20 } },
      { tool: 'type_text', args: { text: 'NESTED_SECRET' } },
      { tool: 'set_value', args: { value: 'NESTED_VALUE' } },
    ],
  });
  assert.equal(batch.steps.length, 3);
  assert.equal(batch.steps[1].args.text, INPUT_TEXT_PLACEHOLDER);
  assert.equal(batch.steps[2].args.value, INPUT_TEXT_PLACEHOLDER);
  assert.equal(JSON.stringify(batch).includes('NESTED_SECRET'), false);
  assert.equal(JSON.stringify(batch).includes('NESTED_VALUE'), false);
});

test('#9 MCP proxy emits isError, errorCode, and durationMs on tool errors and RPC errors', async () => {
  const activities = [];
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
      if (waiters.has(msg.id)) {
        const fn = waiters.get(msg.id);
        waiters.delete(msg.id);
        fn(msg);
      }
    }
  });

  const proxy = createMcpFilterProxy({
    profile: 'desktop',
    binaryPath: '/fake/cua-driver',
    inStream: clientIn,
    outStream: clientOut,
    errStream: clientErr,
    onToolActivity: (ev) => activities.push(ev),
    onPreflight: async () => ({ allow: true }),
    spawnFn: () =>
      createFakeProcess((msg, proc) => {
        if (msg.method === 'initialize') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'cua-driver', version: '0.73.0' } },
            })}\n`,
          );
        } else if (msg.method === 'tools/call' && msg.params.name === 'click') {
          setTimeout(() => {
            proc.stdout.write(
              `${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: {
                  isError: true,
                  structuredContent: { code: 'element_not_found', message: 'missing' },
                },
              })}\n`,
            );
          }, 10);
        } else if (msg.method === 'tools/call' && msg.params.name === 'kill_app') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              error: { code: -32603, message: 'internal failure' },
            })}\n`,
          );
        }
      }),
  });

  let seq = 1;
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const id = seq++;
      waiters.set(id, resolve);
      clientIn.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  try {
    await send('initialize', {});
    await send('tools/call', { name: 'click', arguments: { pid: 42, window_id: 99, x: 10, y: 20 } });
    await send('tools/call', { name: 'kill_app', arguments: { pid: 42 } });

    const clickFinish = activities.find((a) => a.tool === 'click' && a.phase === 'finish');
    assert.ok(clickFinish);
    assert.equal(clickFinish.isError, true);
    assert.equal(clickFinish.errorCode, 'element_not_found');
    assert.equal(typeof clickFinish.durationMs, 'number');
    assert.ok(clickFinish.durationMs >= 0);

    const killFinish = activities.find((a) => a.tool === 'kill_app' && a.phase === 'finish');
    assert.ok(killFinish);
    assert.equal(killFinish.isError, true);
    assert.equal(killFinish.errorCode, 'RPC_ERROR');
  } finally {
    proxy.close();
  }
});

// ============================================================================
// 3. #9 Filmstrip Ring Buffer + Eviction + Exporter + Admin-Only Scope
// ============================================================================

test('#9 filmstrip ring buffer enforces MAX_FILMSTRIP=16 eviction, serves /api/activity/thumbnail, and clears on clearActivityLog/destroy', async () => {
  const { store, cleanup } = createTempSettingsStore();
  store.update({ autoPip: false });
  let thumbCounter = 0;
  const mockBridge = createSection3MockBridge();
  const pipManager = createPipManager({
    getServerInfo: () => ({ origin: 'http://127.0.0.1:1', port: 1, adminToken: 'adm' }),
    settingsStore: store,
    platform: 'linux',
    resolveCallerConversation: null,
    thumbnailMinIntervalMs: 0,
    captureThumbnail: async () => {
      const idx = ++thumbCounter;
      return { buffer: Buffer.from(`JPEG_FRAME_${idx}`), mimeType: 'image/jpeg' };
    },
  });
  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm',
    viewerToken: 'vwr',
    bridge: mockBridge,
    settingsStore: store,
    pipManager,
    disableHostPreload: true,
  });

  try {
    // Report 18 finished click actions (exceeds MAX_FILMSTRIP = 16)
    for (let i = 1; i <= MAX_FILMSTRIP + 2; i += 1) {
      await srv.pipManager.reportActivity({
        tool: 'click',
        pid: 42,
        windowId: 99,
        app: 'Calculator',
        phase: 'start',
        stepSpec: { tool: 'click', args: { x: i * 10, y: 20 } },
      });
      await srv.pipManager.reportActivity({
        tool: 'click',
        pid: 42,
        windowId: 99,
        app: 'Calculator',
        phase: 'finish',
        durationMs: 12,
      });
    }
    // Wait for non-blocking background thumbnail captures to finish
    await new Promise((r) => setTimeout(r, 40));

    const log = srv.pipManager.getActivityLog({ limit: 40 });
    const withThumbs = log.filter((item) => Boolean(item.thumbnailId));
    assert.equal(withThumbs.length, MAX_FILMSTRIP, `must retain at most ${MAX_FILMSTRIP} thumbnails`);

    // Viewer token MUST get 403 READ_ONLY_SCOPE on /api/activity/thumbnail (P2-1)
    const latestThumbId = withThumbs[0].thumbnailId;
    const viewerThumb = await fetch(`${srv.origin}/api/activity/thumbnail?id=${encodeURIComponent(latestThumbId)}`, {
      headers: { 'X-Sidecar-Token': 'vwr' },
    });
    assert.equal(viewerThumb.status, 403);

    // Latest thumbnail returns 200 image/jpeg with no-store for Admin
    const tRes = await fetch(`${srv.origin}/api/activity/thumbnail?id=${encodeURIComponent(latestThumbId)}`, {
      headers: { 'X-Sidecar-Token': 'adm' },
    });
    assert.equal(tRes.status, 200);
    assert.equal(tRes.headers.get('content-type'), 'image/jpeg');
    assert.equal(tRes.headers.get('cache-control'), 'no-store');
    const tBytes = Buffer.from(await tRes.arrayBuffer()).toString('utf8');
    assert.match(tBytes, /^JPEG_FRAME_/);

    // Unknown thumbnail -> 404 for Admin
    const missRes = await fetch(`${srv.origin}/api/activity/thumbnail?id=th_missing_999`, {
      headers: { 'X-Sidecar-Token': 'adm' },
    });
    assert.equal(missRes.status, 404);

    // Clear activity log evicts all thumbnails immediately
    const clearRes = await fetch(`${srv.origin}/api/activity/clear`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm', 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(clearRes.status, 200);
    assert.equal(srv.pipManager.getThumbnail(latestThumbId), null);
  } finally {
    await srv.close();
    cleanup();
  }
});

test('#9 /api/activity/export is Admin-only (viewer -> 403) and produces redacted run_steps & run_script without clipboard leakage', async () => {
  const { store, cleanup } = createTempSettingsStore();
  store.update({ autoPip: false });
  const mockBridge = createSection3MockBridge();
  const pipManager = createPipManager({
    getServerInfo: () => ({ origin: 'http://127.0.0.1:1', port: 1, adminToken: 'adm' }),
    settingsStore: store,
    platform: 'linux',
    resolveCallerConversation: null,
  });
  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm',
    viewerToken: 'vwr',
    bridge: mockBridge,
    settingsStore: store,
    pipManager,
    disableHostPreload: true,
  });

  try {
    // Seed activity via HTTP POST /api/pip/activity including adversarial secret payloads
    const postAct = (body) =>
      fetch(`${srv.origin}/api/pip/activity`, {
        method: 'POST',
        headers: { 'X-Sidecar-Token': 'adm', 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

    await postAct({
      tool: 'click',
      pid: 42,
      windowId: 99,
      app: 'Calculator',
      phase: 'finish',
      foreground: true,
      stepSpec: { tool: 'click', args: { x: 55, y: 66, role: 'AXButton', name: 'AC' } },
    });
    await postAct({
      tool: 'type_text',
      pid: 42,
      windowId: 99,
      app: 'Calculator',
      phase: 'finish',
      stepSpec: { tool: 'type_text', args: { text: 'SECRET_PASSWORD_999' } },
    });
    await postAct({
      tool: 'clipboard_write',
      pid: 42,
      windowId: 99,
      app: 'Calculator',
      phase: 'finish',
      stepSpec: { tool: 'clipboard_write', args: { text: 'SECRET_CLIPBOARD_XYZ' } },
    });

    // Viewer token MUST get 403 READ_ONLY_SCOPE
    const viewerExp = await fetch(`${srv.origin}/api/activity/export?format=run_steps`, {
      headers: { 'X-Sidecar-Token': 'vwr' },
    });
    assert.equal(viewerExp.status, 403);
    const viewerJson = await viewerExp.json();
    assert.equal(viewerJson.code, 'READ_ONLY_SCOPE');

    // Invalid format -> 400
    const badFmt = await fetch(`${srv.origin}/api/activity/export?format=shell`, {
      headers: { 'X-Sidecar-Token': 'adm' },
    });
    assert.equal(badFmt.status, 400);

    // Admin run_steps export
    const stepsRes = await fetch(`${srv.origin}/api/activity/export?format=run_steps`, {
      headers: { 'X-Sidecar-Token': 'adm' },
    });
    assert.equal(stepsRes.status, 200);
    const stepsData = await stepsRes.json();
    assert.equal(stepsData.ok, true);
    assert.equal(stepsData.format, 'run_steps');
    assert.equal(stepsData.stepCount, 2); // click + type_text (clipboard_write excluded)
    assert.match(stepsData.filename, /^agy-steps-\d{8}-\d{6}\.json$/);
    assert.equal(stepsData.content.includes('SECRET_PASSWORD_999'), false);
    assert.equal(stepsData.content.includes('SECRET_CLIPBOARD_XYZ'), false);
    const parsed = JSON.parse(stepsData.content);
    assert.equal(parsed.steps[0].tool, 'click');
    assert.equal(parsed.steps[0].x, 55);
    assert.equal(parsed.steps[1].tool, 'type_text');
    assert.equal(parsed.steps[1].text, INPUT_TEXT_PLACEHOLDER);

    // Admin run_script export
    const scriptRes = await fetch(`${srv.origin}/api/activity/export?format=run_script`, {
      headers: { 'X-Sidecar-Token': 'adm' },
    });
    assert.equal(scriptRes.status, 200);
    const scriptData = await scriptRes.json();
    assert.equal(scriptData.ok, true);
    assert.equal(scriptData.format, 'run_script');
    assert.equal(scriptData.stepCount, 2);
    assert.match(scriptData.filename, /^agy-script-\d{8}-\d{6}\.mjs$/);
    assert.ok(scriptData.content.includes('run_steps'));
    assert.ok(scriptData.content.includes(INPUT_TEXT_PLACEHOLDER));
    assert.equal(scriptData.content.includes('SECRET_PASSWORD_999'), false);
    assert.equal(scriptData.content.includes('SECRET_CLIPBOARD_XYZ'), false);

    // Direct pure unit check on generateActivityExport
    const direct = generateActivityExport(
      [{ id: 1, ts: 1000, tool: 'set_value', pid: 42, windowId: 99, stepSpec: { tool: 'set_value', args: { value: 'RAW_VAL' } } }],
      { format: 'run_steps' },
    );
    assert.equal(JSON.parse(direct.content).steps[0].value, INPUT_TEXT_PLACEHOLDER);
    assert.equal(direct.content.includes('RAW_VAL'), false);
  } finally {
    await srv.close();
    cleanup();
  }
});

// ============================================================================
// 4. #8 Recording Orchestration (start/stop/state/SSE/reveal path-traversal)
// ============================================================================

test('#8 recording start/stop auto-shows PiP, emits SSE recording events, exposes state, and strictly blocks reveal path traversal/symlinks', async () => {
  const { store, cleanup } = createTempSettingsStore();
  const recDir = mkdtempSync(join(tmpdir(), 'agy-s3-rec-'));
  const outsideDir = mkdtempSync(join(tmpdir(), 'agy-s3-outside-'));
  const outsideFile = join(outsideDir, 'secret.mp4');
  writeFileSync(outsideFile, 'not-a-real-mp4');
  const symlinkEscape = join(recDir, 'escape.mp4');
  symlinkSync(outsideFile, symlinkEscape);

  let fakeHelper = null;
  const revealedPaths = [];
  const sseRecordingEvents = [];
  const mockBridge = createSection3MockBridge();

  let serverOrigin = '';
  const pipManager = createPipManager({
    getServerInfo: () => ({ origin: serverOrigin || 'http://127.0.0.1:1', port: 1, adminToken: 'adm' }),
    settingsStore: store,
    platform: 'darwin',
    recordingDir: recDir,
    recordingTimeoutMs: 1_500,
    ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
    spawnFn: () => {
      fakeHelper = createFakeProcess((cmd, proc) => {
        if (cmd.cmd === 'startRecording') {
          writeFileSync(cmd.outputPath, 'FAKE_MP4_DATA');
          proc.stdout.write(
            `${JSON.stringify({
              event: 'recordingState',
              active: true,
              outputPath: cmd.outputPath,
              startedAt: Date.now(),
              durationMs: 0,
              frameCount: 1,
              bytes: 13,
              error: null,
            })}\n`,
          );
        } else if (cmd.cmd === 'stopRecording') {
          proc.stdout.write(
            `${JSON.stringify({
              event: 'recordingState',
              active: false,
              outputPath: pipManager.getRecordingStatus().outputPath,
              startedAt: pipManager.getRecordingStatus().startedAt,
              durationMs: 2500,
              frameCount: 150,
              bytes: 102400,
              error: null,
            })}\n`,
          );
        }
      });
      return fakeHelper;
    },
    onEvent: (type, payload) => {
      if (type === 'recording') sseRecordingEvents.push(payload);
    },
  });

  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm',
    viewerToken: 'vwr',
    bridge: mockBridge,
    settingsStore: store,
    pipManager,
    recordingDir: recDir,
    allowNonMacDisplay: true,
    disableHostPreload: true,
    revealRecordingPath: (p) => revealedPaths.push(p),
  });
  serverOrigin = srv.origin;

  try {
    // Viewer token cannot start recording -> 403
    const viewerStart = await fetch(`${srv.origin}/api/recording/start`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'vwr', 'Content-Type': 'application/json' },
      body: JSON.stringify({ pid: 42, windowId: 99, appName: 'Calculator' }),
    });
    assert.equal(viewerStart.status, 403);

    // Admin starts recording (auto-shows PiP because not yet visible!)
    const startRes = await fetch(`${srv.origin}/api/recording/start`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm', 'Content-Type': 'application/json' },
      body: JSON.stringify({ pid: 42, windowId: 99, appName: 'My Calc / 2026' }),
    });
    assert.equal(startRes.status, 200);
    const startJson = await startRes.json();
    assert.equal(startJson.ok, true);
    assert.equal(startJson.recording.active, true);
    assert.match(startJson.recording.filename, /^My-Calc-2026-\d{8}-\d{6}-\d{3}-[0-9a-f]{4}\.mp4$/);
    assert.ok(startJson.recording.outputPath.startsWith(recDir));
    assert.ok(fakeHelper.commands.some((c) => c.cmd === 'show'), 'must auto-show PiP before recording');
    assert.ok(fakeHelper.commands.some((c) => c.cmd === 'startRecording'));

    // Concurrent start -> 409 RECORDING_ALREADY_ACTIVE
    const dupStart = await fetch(`${srv.origin}/api/recording/start`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm', 'Content-Type': 'application/json' },
      body: JSON.stringify({ pid: 42, windowId: 99 }),
    });
    assert.equal(dupStart.status, 409);

    // GET /api/state includes active recording status
    const stateRes = await fetch(`${srv.origin}/api/state`, {
      headers: { 'X-Sidecar-Token': 'adm' },
    });
    const stateJson = await stateRes.json();
    assert.equal(stateJson.recording.active, true);
    assert.equal(stateJson.recording.filename, startJson.recording.filename);

    // Admin stops recording
    const stopRes = await fetch(`${srv.origin}/api/recording/stop`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm', 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(stopRes.status, 200);
    const stopJson = await stopRes.json();
    assert.equal(stopJson.recording.active, false);
    assert.equal(stopJson.recording.frameCount, 150);
    assert.equal(stopJson.recording.bytes, 102400);
    assert.ok(sseRecordingEvents.length >= 2, 'must emit SSE recording events on start & stop');

    // Reveal valid recording inside recDir -> 200
    const revealOk = await fetch(`${srv.origin}/api/recording/reveal`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm', 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: startJson.recording.outputPath }),
    });
    assert.equal(revealOk.status, 200);
    assert.equal(revealedPaths.length, 1);

    // Reveal path traversal -> 403 FORBIDDEN_PATH
    const revealTraversal = await fetch(`${srv.origin}/api/recording/reveal`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm', 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: join(recDir, '..', 'outside', 'secret.mp4') }),
    });
    assert.equal(revealTraversal.status, 403);
    assert.equal((await revealTraversal.json()).code, 'FORBIDDEN_PATH');

    // Reveal symlink escaping recordingDir -> 403 FORBIDDEN_PATH
    const revealSymlink = await fetch(`${srv.origin}/api/recording/reveal`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm', 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: symlinkEscape }),
    });
    assert.equal(revealSymlink.status, 403);
    assert.equal((await revealSymlink.json()).code, 'FORBIDDEN_PATH');

    // Reveal arbitrary system file -> 403
    const revealEtc = await fetch(`${srv.origin}/api/recording/reveal`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm', 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: '/etc/passwd' }),
    });
    assert.equal(revealEtc.status, 403);

    // Reveal missing file inside recDir -> 404
    const revealMissing = await fetch(`${srv.origin}/api/recording/reveal`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm', 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: join(recDir, 'does-not-exist.mp4') }),
    });
    assert.equal(revealMissing.status, 404);
    assert.equal(revealedPaths.length, 1, 'blocked reveal paths must never spawn Finder');
  } finally {
    await srv.close();
    rmSync(recDir, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
    cleanup();
  }
});

// ============================================================================
// 5. #10 AX Window-Relative Elements API (GET /api/window/elements)
// ============================================================================

test('#10 GET /api/window/elements normalizes global screen coordinates to window-relative rx/ry/rw/rh and filters AXMenuBar', async () => {
  const mockBridge = createSection3MockBridge();
  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm',
    viewerToken: 'vwr',
    bridge: mockBridge,
    disableHostPreload: true,
  });

  try {
    // Invalid pid/wid -> 400
    const bad = await fetch(`${srv.origin}/api/window/elements?pid=0&window_id=99`, {
      headers: { 'X-Sidecar-Token': 'adm' },
    });
    assert.equal(bad.status, 400);

    const res = await fetch(`${srv.origin}/api/window/elements?pid=42&window_id=99&force=1`, {
      headers: { 'X-Sidecar-Token': 'adm' },
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.pid, 42);
    assert.equal(data.windowId, 99);
    assert.deepEqual(data.windowBounds, { x: 100, y: 80, width: 400, height: 500 });

    // AXMenuBar and AXMenuBarItem (outside window bounds) MUST be filtered out
    assert.equal(
      data.elements.some((el) => el.role === 'AXMenuBar' || el.role === 'AXMenuBarItem'),
      false,
    );

    const acBtn = data.elements.find((el) => el.name === 'AC');
    assert.ok(acBtn);
    assert.equal(acBtn.x, 120);
    assert.equal(acBtn.y, 180);
    assert.equal(acBtn.w, 80);
    assert.equal(acBtn.h, 50);
    assert.equal(acBtn.cx, 160);
    assert.equal(acBtn.cy, 205);
    // (120-100)/400 = 0.05, (180-80)/500 = 0.2, 80/400 = 0.2, 50/500 = 0.1
    assert.equal(acBtn.rx, 0.05);
    assert.equal(acBtn.ry, 0.2);
    assert.equal(acBtn.rw, 0.2);
    assert.equal(acBtn.rh, 0.1);

    const eqBtn = data.elements.find((el) => el.name === 'Equals');
    assert.ok(eqBtn);
    assert.equal(eqBtn.rx, 0.75);
    assert.equal(eqBtn.ry, 0.84);
  } finally {
    await srv.close();
  }
});

// ============================================================================
// 6. #11 cua-driver 0.88+ Cockpit & Runtime Config (allowlists & CLI orchestration)
// ============================================================================

test('#11 driver cockpit & 0.88+ driver config enforce strict allowlists, tolerate partial status failure, and protect admin scope', async () => {
  const cliCalls = [];
  let failCheckUpdate = false;
  const makeDefaultDriverConfig = () => ({
    version: '0.88.2',
    agent_cursor: { enabled: true },
    cursor: { badges: 'minimal' },
    image: { format: 'png', quality: 85 },
    max_image_dimension: 1366,
    get_window_state: { max_elements: 250, max_depth: 25, timeout_ms: 1000 },
  });
  let driverConfigState = makeDefaultDriverConfig();

  const mockBridge = createSection3MockBridge({
    cliHandler: async (_bin, args) => {
      cliCalls.push(args);
      if (args[0] === 'check-update') {
        if (failCheckUpdate) throw new Error('network offline');
        return {
          stdout: JSON.stringify({
            current_version: '0.88.2',
            latest_version: '0.89.0',
            update_available: true,
            selected_channel: 'stable',
          }),
          stderr: '',
        };
      }
      if (args[0] === 'channel' && args[1] === 'status') {
        return {
          stdout: JSON.stringify({ current_channel: 'stable', current_version: '0.88.2', selected_channel: 'stable' }),
          stderr: '',
        };
      }
      if (args[0] === 'channel' && args[1] === 'set') {
        return {
          stdout: JSON.stringify({ current_channel: 'stable', selected_channel: args[2] }),
          stderr: '',
        };
      }
      if (args[0] === 'permissions' && args[1] === 'status') {
        return {
          stdout: JSON.stringify({
            accessibility: true,
            accessibility_scope: 'all_apps',
            screen_recording: true,
            daemon_running: true,
          }),
          stderr: '',
        };
      }
      if (args[0] === 'status') {
        return {
          stdout: 'Cua Driver daemon is running\n  capture_ready: true (warmup_ms=42)\n  permission mode: standard\n',
          stderr: '',
        };
      }
      if (args[0] === 'grant' && args[1] === 'status') {
        return {
          stdout: JSON.stringify({ active_grants: [], launch_grants: [], permission_mode: 'standard' }),
          stderr: '',
        };
      }
      if (args[0] === 'manifest') {
        return {
          stdout: JSON.stringify({
            version: '0.88.2',
            capabilities: { packed_mcp: true, legacy_mcp_flag: true },
          }),
          stderr: '',
        };
      }
      if (args[0] === 'config' && args[1] === 'show') {
        return { stdout: JSON.stringify(driverConfigState), stderr: '' };
      }
      if (args[0] === 'config' && args[1] === 'reset') {
        driverConfigState = makeDefaultDriverConfig();
        return { stdout: 'ok', stderr: '' };
      }
      if (args[0] === 'config' && args[1] === 'set') {
        const [, , key, val] = args;
        if (key === 'agent_cursor.enabled') driverConfigState.agent_cursor.enabled = val === 'true';
        if (key === 'cursor.badges') driverConfigState.cursor.badges = val;
        if (key === 'image.format') driverConfigState.image.format = val === 'default' ? 'png' : val;
        if (key === 'image.quality') driverConfigState.image.quality = val === 'default' ? 85 : Number(val);
        if (key === 'max_image_dimension') driverConfigState.max_image_dimension = val === 'default' ? 1366 : Number(val);
        if (key === 'get_window_state.max_elements') {
          driverConfigState.get_window_state.max_elements = val === 'default' ? 250 : Number(val);
        }
        if (key === 'get_window_state.max_depth') {
          driverConfigState.get_window_state.max_depth = val === 'default' ? 25 : Number(val);
        }
        if (key === 'get_window_state.timeout_ms') {
          driverConfigState.get_window_state.timeout_ms = val === 'default' ? 1000 : Number(val);
        }
        return { stdout: 'ok', stderr: '' };
      }
      if (args[0] === 'doctor') {
        return {
          stdout: JSON.stringify({
            ok: true,
            build: { version: '0.88.2' },
            probes: [{ label: 'bundle', status: 'pass', message: 'com.trycua.driver' }],
          }),
          stderr: '',
        };
      }
      if (args[0] === 'test') {
        const err = new Error('test exited 1');
        err.code = 1;
        err.stdout = JSON.stringify({
          checks: [
            { name: 'permissions', ok: true },
            { name: 'typing', ok: false },
          ],
        });
        err.stderr = '';
        throw err;
      }
      if (args[0] === 'update') {
        return { stdout: JSON.stringify({ updated: true, latest_version: '0.89.0' }), stderr: '' };
      }
      return { stdout: '{}', stderr: '' };
    },
  });

  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm',
    viewerToken: 'vwr',
    bridge: mockBridge,
    disableHostPreload: true,
  });

  try {
    // 1. GET /api/driver/status (partial-failure tolerance)
    failCheckUpdate = true;
    const st1 = await fetch(`${srv.origin}/api/driver/status`, { headers: { 'X-Sidecar-Token': 'adm' } });
    assert.equal(st1.status, 200);
    const st1Json = await st1.json();
    assert.equal(st1Json.ok, true);
    assert.equal(st1Json.available, true);
    assert.equal(st1Json.version, '0.88.2');
    assert.equal(st1Json.versionSupported, true);
    assert.equal(st1Json.update, null); // failed check-update tolerated gracefully
    assert.equal(st1Json.channel.selected_channel, 'stable');
    assert.equal(st1Json.captureReady, true);
    assert.equal(st1Json.captureWarmupMs, 42);
    assert.equal(st1Json.config.agentCursorEnabled, true);
    assert.equal(st1Json.config.cursorBadges, 'minimal');
    assert.equal(st1Json.config.imageFormat, 'png');
    assert.equal(st1Json.config.imageQuality, 85);
    assert.equal(st1Json.config.maxImageDimension, 1366);
    assert.equal(st1Json.config.windowState.maxElements, 250);
    assert.equal(st1Json.config.windowState.maxDepth, 25);
    assert.equal(st1Json.config.windowState.timeoutMs, 1000);

    // ?force=1 refreshes cache and picks up check-update recovery
    failCheckUpdate = false;
    const st2 = await fetch(`${srv.origin}/api/driver/status?force=1`, { headers: { 'X-Sidecar-Token': 'adm' } });
    const st2Json = await st2.json();
    assert.equal(st2Json.update.update_available, true);

    // 2. Viewer token rejected on all mutating driver routes (403)
    for (const path of [
      '/api/driver/channel',
      '/api/driver/update',
      '/api/driver/diagnose',
      '/api/driver/test',
      '/api/driver/config',
      '/api/driver/cursor',
      '/api/driver/cursor-config',
    ]) {
      const r = await fetch(`${srv.origin}${path}`, {
        method: 'POST',
        headers: { 'X-Sidecar-Token': 'vwr', 'Content-Type': 'application/json' },
        body: '{}',
      });
      assert.equal(r.status, 403, `${path} must reject viewer token`);
    }

    // 3. Channel allowlist validation (fail-closed)
    const badCh = await fetch(`${srv.origin}/api/driver/channel`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm', 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'nightly; rm -rf /' }),
    });
    assert.equal(badCh.status, 400);

    const okCh = await fetch(`${srv.origin}/api/driver/channel`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm', 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'nightly' }),
    });
    assert.equal(okCh.status, 200);
    assert.deepEqual(cliCalls.at(-1), ['channel', 'set', 'nightly', '--json']);

    // 4. Driver config strict allowlist fail-closed checks (ZERO CLI calls on invalid or obsolete pre-0.88 payloads)
    const beforeInvalidCount = cliCalls.length;
    for (const badPayload of [
      {},
      { unknownKey: 'on' },
      { style: 'classic' },
      { timing: 'steady' },
      { effects: { trail: 'on' } },
      { float: 'on' },
      { halo: 'on' },
      { rotate: 'heading' },
      { agentCursorEnabled: 'true' },
      { cursorBadges: 'full' },
      { cursorBadges: 'off', badges: 'verbose' },
      { imageFormat: 'webp' },
      { imageQuality: 0 },
      { imageQuality: 96 },
      { maxImageDimension: 128 },
      { windowState: { maxDepth: 99 } },
      { windowState: { maxElements: 9999 } },
      { windowState: { timeoutMs: 50 } },
      { reset: 'true' },
    ]) {
      const r = await fetch(`${srv.origin}/api/driver/config`, {
        method: 'POST',
        headers: { 'X-Sidecar-Token': 'adm', 'Content-Type': 'application/json' },
        body: JSON.stringify(badPayload),
      });
      assert.equal(r.status, 400, `must reject invalid driver config ${JSON.stringify(badPayload)}`);
    }
    assert.equal(cliCalls.length, beforeInvalidCount, 'invalid driver config must never invoke cua-driver CLI');

    // 5. Valid 0.88+ driver config update via /api/driver/config
    const okCfg = await fetch(`${srv.origin}/api/driver/config`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentCursorEnabled: false,
        cursorBadges: 'verbose',
        imageFormat: 'jpeg',
        imageQuality: 78,
        maxImageDimension: 1600,
        windowState: { maxElements: 400, maxDepth: 15, timeoutMs: 2500 },
      }),
    });
    assert.equal(okCfg.status, 200);
    const okCfgJson = await okCfg.json();
    assert.equal(okCfgJson.config.agentCursorEnabled, false);
    assert.equal(okCfgJson.config.cursorBadges, 'verbose');
    assert.equal(okCfgJson.config.imageFormat, 'jpeg');
    assert.equal(okCfgJson.config.imageQuality, 78);
    assert.equal(okCfgJson.config.maxImageDimension, 1600);
    assert.equal(okCfgJson.config.windowState.maxElements, 400);
    assert.equal(okCfgJson.config.windowState.maxDepth, 15);
    assert.equal(okCfgJson.config.windowState.timeoutMs, 2500);
    assert.ok(cliCalls.some((c) => c.join(' ') === 'config set agent_cursor.enabled false'));
    assert.ok(cliCalls.some((c) => c.join(' ') === 'config set cursor.badges verbose'));
    assert.ok(cliCalls.some((c) => c.join(' ') === 'config set image.format jpeg'));
    assert.ok(cliCalls.some((c) => c.join(' ') === 'config set max_image_dimension 1600'));
    assert.ok(cliCalls.some((c) => c.join(' ') === 'config set get_window_state.timeout_ms 2500'));

    // Alias /api/driver/cursor also works cleanly
    const aliasRes = await fetch(`${srv.origin}/api/driver/cursor`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm', 'Content-Type': 'application/json' },
      body: JSON.stringify({ cursorBadges: 'off' }),
    });
    assert.equal(aliasRes.status, 200);
    assert.equal((await aliasRes.json()).config.cursorBadges, 'off');

    // 6. Reset defaults via config reset
    const resetRes = await fetch(`${srv.origin}/api/driver/config`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm', 'Content-Type': 'application/json' },
      body: JSON.stringify({ reset: true }),
    });
    assert.equal(resetRes.status, 200);
    const resetJson = await resetRes.json();
    assert.equal(resetJson.config.agentCursorEnabled, true);
    assert.equal(resetJson.config.cursorBadges, 'minimal');
    assert.equal(resetJson.config.imageFormat, 'png');
    assert.equal(resetJson.config.maxImageDimension, 1366);
    assert.ok(cliCalls.some((c) => c.join(' ') === 'config reset'));

    // 7. Diagnose (`doctor --json`), Test (non-zero JSON preserved), and Update (--apply)
    const diagRes = await fetch(`${srv.origin}/api/driver/diagnose`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm', 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(diagRes.status, 200);
    assert.match((await diagRes.json()).report, /com\.trycua\.driver/);

    const testRes = await fetch(`${srv.origin}/api/driver/test`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm', 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(testRes.status, 200);
    const testJson = await testRes.json();
    assert.equal(testJson.passed, false);
    assert.equal(testJson.exitCode, 1);
    assert.equal(testJson.result.checks.length, 2);

    const updRes = await fetch(`${srv.origin}/api/driver/update`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm', 'Content-Type': 'application/json' },
      body: JSON.stringify({ apply: true }),
    });
    assert.equal(updRes.status, 200);
    assert.ok(cliCalls.some((c) => c.join(' ') === 'update --apply --json'));

    // Direct validator checks
    assert.equal(validateDriverChannel('stable'), 'stable');
    assert.throws(() => validateDriverChannel('canary'), (err) => err instanceof CuaError && err.code === 'INVALID_ARGUMENT');
    assert.deepEqual(validateCursorConfigPatch({ reset: true }), [['config', 'reset']]);
    const defaultNorm = normalizeDriverConfig(null);
    assert.equal(defaultNorm.agentCursorEnabled, true);
    assert.equal(defaultNorm.cursorBadges, 'minimal');
    assert.equal(defaultNorm.imageFormat, 'png');
    assert.equal(defaultNorm.maxImageDimension, 1366);

    // Verify m3: non-force used ['check-update', '--json'] while ?force=1 used ['check-update', '--json', '--no-cache']
    assert.ok(
      cliCalls.some((c) => c.join(' ') === 'check-update --json'),
      'initial status should call check-update --json',
    );
    assert.ok(
      cliCalls.some((c) => c.join(' ') === 'check-update --json --no-cache'),
      'force=1 status must pass --no-cache to check-update',
    );
  } finally {
    await srv.close();
  }
});

// ============================================================================
// 7. Round 2 Regression Tests (M1, M2, m4, m5, Exporter Nits)
// ============================================================================

test('Round 2 [M1]: destroy() while recording waits for graceful helper exit before SIGTERM, and kills after grace timeout if hung', async () => {
  const { store, cleanup } = createTempSettingsStore();
  const recDir = mkdtempSync(join(tmpdir(), 'agy-s3-m1-'));

  try {
    // Case A: Helper finalizes and exits within grace window -> kill() must NOT be called prematurely!
    let killCountA = 0;
    const pmA = createPipManager({
      getServerInfo: () => ({ origin: 'http://127.0.0.1:1', port: 1, adminToken: 'adm' }),
      settingsStore: store,
      platform: 'darwin',
      recordingDir: recDir,
      destroyGraceMs: 500,
      ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
      spawnFn: () => {
        const p = createFakeProcess((cmd, proc) => {
          if (cmd.cmd === 'startRecording') {
            proc.stdout.write(
              `${JSON.stringify({ event: 'recordingState', active: true, outputPath: cmd.outputPath, startedAt: Date.now(), durationMs: 0, frameCount: 1, bytes: 0, error: null })}\n`,
            );
          } else if (cmd.cmd === 'quit') {
            setTimeout(() => {
              proc.exitCode = 0;
              proc.emit('exit', 0, null);
            }, 35);
          }
        });
        const origKill = p.kill;
        p.kill = () => {
          killCountA += 1;
          origKill();
        };
        return p;
      },
    });
    await pmA.startRecording({ pid: 42, windowId: 99, appName: 'Calc' });
    const t0 = Date.now();
    await pmA.destroy();
    const elapsedA = Date.now() - t0;
    assert.equal(killCountA, 0, 'must NOT SIGTERM while helper exits gracefully within grace window');
    assert.ok(elapsedA >= 25, 'destroy() must await helper exit before returning');

    // Case B: Helper hangs on quit -> force-terminated after destroyGraceMs
    let killCountB = 0;
    const pmB = createPipManager({
      getServerInfo: () => ({ origin: 'http://127.0.0.1:1', port: 1, adminToken: 'adm' }),
      settingsStore: store,
      platform: 'darwin',
      recordingDir: recDir,
      destroyGraceMs: 60,
      ensureBinary: () => ({ available: true, binaryPath: '/fake/agy-pip-helper' }),
      spawnFn: () => {
        const p = createFakeProcess((cmd, proc) => {
          if (cmd.cmd === 'startRecording') {
            proc.stdout.write(
              `${JSON.stringify({ event: 'recordingState', active: true, outputPath: cmd.outputPath, startedAt: Date.now(), durationMs: 0, frameCount: 1, bytes: 0, error: null })}\n`,
            );
          }
        });
        const origKill = p.kill;
        p.kill = () => {
          killCountB += 1;
          origKill();
        };
        return p;
      },
    });
    await pmB.startRecording({ pid: 42, windowId: 99, appName: 'Calc' });
    await pmB.destroy();
    assert.equal(killCountB, 1, 'hung helper must be terminated after destroyGraceMs');
  } finally {
    rmSync(recDir, { recursive: true, force: true });
    cleanup();
  }
});

test('Round 2 [M2]: SSE isolates pip & cursor events across concurrent conversations (including unbound Aux clients)', async () => {
  const { store, cleanup } = createTempSettingsStore();
  store.update({ autoPip: false });
  const mockBridge = createSection3MockBridge({
    windows: [
      { pid: 101, window_id: 1001, app_name: 'AppA', title: 'AppA', is_on_screen: true, z_index: 0, bounds: { x: 0, y: 0, width: 400, height: 400 } },
      { pid: 202, window_id: 2002, app_name: 'AppB', title: 'AppB', is_on_screen: true, z_index: 1, bounds: { x: 0, y: 0, width: 400, height: 400 } },
    ],
  });

  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm',
    viewerToken: 'vwr',
    bridge: mockBridge,
    settingsStore: store,
    enablePipManager: true,
    enableFilmstripCapture: false,
    resolveCallerConversation: null,
    disableHostPreload: true,
  });

  const acUnbound = new AbortController();
  const acConvB = new AbortController();
  try {
    // Active host conversation is conv-A
    await srv.pipManager.setActiveConversation('conv-A');

    // Register run in conv-A (pid 101)
    await srv.pipManager.reportActivity({
      tool: 'click',
      pid: 101,
      windowId: 1001,
      app: 'AppA',
      session: 'sess-a',
      conversationId: 'conv-A',
      phase: 'start',
    });

    // Connect unbound Aux SSE client (no ?conversationId) and explicit conv-B SSE client
    const resUnbound = await fetch(`${srv.origin}/api/events`, {
      headers: { 'X-Sidecar-Token': 'adm' },
      signal: acUnbound.signal,
    });
    const resConvB = await fetch(`${srv.origin}/api/events?conversationId=conv-B`, {
      headers: { 'X-Sidecar-Token': 'adm' },
      signal: acConvB.signal,
    });

    // Background conv-B emits click + cursor, then switch conversation to trigger per-client `pip` broadcast
    setTimeout(async () => {
      await srv.pipManager.reportActivity({
        tool: 'click',
        pid: 202,
        windowId: 2002,
        app: 'AppB',
        session: 'sess-b',
        conversationId: 'conv-B',
        phase: 'start',
        cursor: { coordSpace: 'window', x: 50, y: 50, action: 'click', button: 'left' },
      });
      await srv.pipManager.reportActivity({
        tool: 'click',
        pid: 202,
        windowId: 2002,
        app: 'AppB',
        session: 'sess-b',
        conversationId: 'conv-B',
        phase: 'cursor',
        cursor: { coordSpace: 'window', x: 80, y: 80, action: 'click', button: 'left' },
      });
      srv.eventHub.broadcast('pip', (client) =>
        srv.pipManager.getStatus({ conversationId: client.conversationId || null }),
      );
      srv.eventHub.broadcast('state-hint', { reason: 'done' });
    }, 25);

    const evsUnbound = await readSseEventsUntil(resUnbound, (list) => list.some((e) => e.event === 'state-hint'));
    const evsConvB = await readSseEventsUntil(resConvB, (list) => list.some((e) => e.event === 'state-hint'));

    // Unbound Aux (viewing active conv-A) must NOT receive conv-B cursor or conv-B activity!
    assert.equal(
      evsUnbound.some((e) => e.event === 'cursor' && e.data?.pid === 202),
      false,
      'background conv-B cursor must not leak to active conv-A unbound client',
    );
    assert.equal(
      evsUnbound.some((e) => e.event === 'activity' && e.data?.conversationId === 'conv-B'),
      false,
      'background conv-B activity must not leak to active conv-A unbound client',
    );

    // Per-client `pip` broadcast must compute scoped activeTarget per client!
    const pipUnbound = evsUnbound.find((e) => e.event === 'pip');
    const pipConvB = evsConvB.find((e) => e.event === 'pip');
    assert.equal(pipUnbound?.data?.activeTarget?.pid, 101);
    assert.equal(pipConvB?.data?.activeTarget?.pid, 202);
  } finally {
    await srv.close();
    acUnbound.abort();
    acConvB.abort();
  }
  cleanup();
});

test('Round 2 [m4/m5/Nits]: cursor-config returns null on config-show failure, thumbnails skip read-only tools & throttle 1/s, exporter excludes errors/read-only & caps at 64', async () => {
  // m4: setCursorConfig returns config: null when config show fails transiently
  const bridge = new CuaMcpBridge({
    binaryPath: '/mock/cua-driver',
    execFileFn: async (_bin, args) => {
      if (args[0] === 'config' && args[1] === 'set') return { stdout: 'ok', stderr: '' };
      if (args[0] === 'config' && args[1] === 'show') throw new Error('transient read error');
      return { stdout: '{}', stderr: '' };
    },
  });
  const cfgRes = await bridge.setCursorConfig({ cursorBadges: 'verbose' });
  assert.equal(cfgRes.ok, true);
  assert.equal(cfgRes.config, null, 'must return null instead of default config when config show fails');
  bridge.destroy();

  // m5: read-only tools skip thumbnail capture + 1/sec rate limit on action tools
  const { store, cleanup } = createTempSettingsStore();
  store.update({ autoPip: false });
  let thumbCalls = 0;
  const pm = createPipManager({
    getServerInfo: () => ({ origin: 'http://127.0.0.1:1', port: 1, adminToken: 'adm' }),
    settingsStore: store,
    platform: 'linux',
    resolveCallerConversation: null,
    thumbnailMinIntervalMs: 1_000,
    captureThumbnail: async () => {
      thumbCalls += 1;
      return { buffer: Buffer.from(`IMG_${thumbCalls}`), mimeType: 'image/jpeg' };
    },
  });
  try {
    for (const roTool of ['get_window_state', 'get_desktop_state', 'get_agent_cursor_state', 'check_permissions']) {
      await pm.reportActivity({ tool: roTool, pid: 42, windowId: 99, phase: 'finish' });
    }
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(thumbCalls, 0, 'read-only tools must not trigger thumbnail capture');

    // Rapid consecutive clicks within 1s -> throttled to 1 capture
    await pm.reportActivity({ tool: 'click', pid: 42, windowId: 99, phase: 'finish' });
    await pm.reportActivity({ tool: 'click', pid: 42, windowId: 99, phase: 'finish' });
    await pm.reportActivity({ tool: 'click', pid: 42, windowId: 99, phase: 'finish' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(thumbCalls, 1, 'rapid actions within 1s must throttle thumbnail capture to at most 1/sec');
  } finally {
    await pm.destroy();
    cleanup();
  }

  // Nits: exporter excludes isError=true and read-only tools, and caps at 64 steps
  const synthetic = [
    { id: 1, ts: 1, tool: 'get_window_state', pid: 42, windowId: 99, isError: false },
    { id: 2, ts: 2, tool: 'click', pid: 42, windowId: 99, isError: true, stepSpec: { tool: 'click', args: { x: 1, y: 1 } } },
  ];
  for (let i = 3; i <= 80; i += 1) {
    synthetic.push({ id: i, ts: i, tool: 'click', pid: 42, windowId: 99, isError: false, stepSpec: { tool: 'click', args: { x: i, y: i } } });
  }
  const exp = generateActivityExport(synthetic, { format: 'run_steps' });
  assert.equal(exp.stepCount, 64, 'exporter must cap steps at 64');
  const steps = JSON.parse(exp.content).steps;
  assert.equal(steps.some((s) => s.tool === 'get_window_state'), false);
  assert.equal(steps[0].x, 3, 'failed click (x=1) must be excluded');
});

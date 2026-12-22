import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { createMcpFilterProxy } from '../src/mcp/proxy.mjs';
import { DESKTOP_BROWSER_TOOLS, DESKTOP_CORE_TOOLS, MINIMAL_TOOLS } from '../src/mcp/profiles.mjs';
import { createPipManager } from '../src/pip/manager.mjs';
import { DEFAULT_SETTINGS, createSettingsStore, sanitizeSettings } from '../src/shared/settings.mjs';
import { classifyGuardrailAction, detectDestructiveHotkey } from '../src/sidecar/coop.mjs';
import { createLivePaneServer } from '../src/sidecar/server.mjs';

function makeTempDir() {
  return mkdtempSync(join(tmpdir(), 'agy-cu-v040-'));
}

function createFakeUpstream(onRequest) {
  const proc = new EventEmitter();
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.killed = false;
  proc.exitCode = null;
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

function createMockPipHelper() {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.killed = false;
  child.exitCode = null;
  child.sent = [];
  let buf = '';
  child.stdin.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) child.sent.push(JSON.parse(line));
    }
  });
  child.kill = () => {
    child.killed = true;
    child.exitCode = 0;
    child.emit('exit', 0, 'SIGTERM');
  };
  child.emitHelperEvent = (obj) => {
    child.stdout.write(`${JSON.stringify(obj)}\n`);
  };
  return child;
}

function createMockServerDeps({ windows = [] } = {}) {
  const bridgeCalls = [];
  let clearCacheCount = 0;

  const bridge = {
    getStatus: () => ({
      binaryFound: true,
      binaryPath: '/mock/cua-driver',
      connected: true,
      serverInfo: { name: 'cua-driver', version: '0.73.0' },
      consecutiveFailures: 0,
      stderrTail: [],
    }),
    setCustomBinaryPath() {},
    async listTools() {
      return [{ name: 'click', description: 'Click target', inputSchema: { type: 'object', properties: { pid: { type: 'integer' } } } }];
    },
    async callTool(name, args) {
      bridgeCalls.push({ name, args });
      if (name === 'list_windows') return { structuredContent: { windows } };
      if (name === 'agent_display') return { structuredContent: { displays: [] } };
      if (name === 'list_sessions') return { structuredContent: { sessions: [] } };
      if (name === 'check_permissions') return { structuredContent: { accessibility: true, screen_recording: true } };
      return { structuredContent: { ok: true, tool: name, args } };
    },
    destroy() {},
  };

  const discovery = {
    invalidate() {},
    invalidateWindows() {},
    async getSnapshot() {
      return {
        windows,
        displays: [],
        displaysKnown: true,
        sessions: [],
        permissions: { accessibility: true, screen_recording: true },
        recommendedTarget: windows[0] ? { pid: windows[0].pid, windowId: windows[0].windowId } : null,
      };
    },
  };

  const capture = {
    clearCache() {
      clearCacheCount += 1;
    },
    getStats() {
      return { hits: 0, misses: 0 };
    },
  };

  return {
    bridge,
    discovery,
    capture,
    bridgeCalls,
    getClearCacheCount: () => clearCacheCount,
  };
}

function createSseReader(url) {
  const ac = new AbortController();
  const events = [];
  let readyResolve;
  const ready = new Promise((r) => {
    readyResolve = r;
  });

  const task = (async () => {
    const res = await fetch(url, { signal: ac.signal });
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let sep;
        while ((sep = buf.indexOf('\n\n')) !== -1) {
          const block = buf.slice(0, sep);
          buf = buf.slice(sep + 2);
          let eventType = 'message';
          let dataRaw = '';
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) eventType = line.slice(6).trim();
            else if (line.startsWith('data:')) dataRaw += line.slice(5).trim();
          }
          if (dataRaw) {
            let parsed = dataRaw;
            try {
              parsed = JSON.parse(dataRaw);
            } catch {
              // raw string
            }
            events.push({ event: eventType, data: parsed });
            if (eventType === 'connected') readyResolve();
          }
        }
      }
    } catch {
      // Aborted on close.
    }
  })();

  return {
    events,
    ready,
    close() {
      ac.abort();
      return task.catch(() => {});
    },
  };
}

test('1. Settings store validates 6 new coop/guardrail fields and Viewer /api/settings strips them', async () => {
  const dir = makeTempDir();
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  const deps = createMockServerDeps();
  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm-1',
    viewerToken: 'view-1',
    settingsStore,
    bridge: deps.bridge,
    discovery: deps.discovery,
    capture: deps.capture,
    disableHostPreload: true,
    enableAutoUpdateCheck: false,
  });

  try {
    const def = settingsStore.get();
    assert.equal(def.annotateOnAction, false);
    assert.equal(def.doubleEscPause, true);
    assert.equal(def.humanOverrideOnMouseMove, false);
    assert.equal(def.guardrailsEnabled, true);
    assert.equal(def.guardrailsTimeoutSec, 20);
    assert.deepEqual(def.guardrailsProtectedApps, [
      '1Password',
      'Keychain Access',
      'System Settings',
      'Bitwarden',
    ]);

    // Clamping, deduplication, control-char rejection, and 32-item cap
    const manyApps = Array.from({ length: 40 }, (_, i) => `App-${i}`);
    const sanitized = sanitizeSettings({
      annotateOnAction: true,
      doubleEscPause: false,
      humanOverrideOnMouseMove: false,
      guardrailsEnabled: false,
      guardrailsTimeoutSec: 999,
      guardrailsProtectedApps: ['1Password', ' 1password ', 'Bad\x00App', '  ', ...manyApps],
    });
    assert.equal(sanitized.annotateOnAction, true);
    assert.equal(sanitized.doubleEscPause, false);
    assert.equal(sanitized.humanOverrideOnMouseMove, false);
    assert.equal(sanitized.guardrailsEnabled, false);
    assert.equal(sanitized.guardrailsTimeoutSec, 60);
    assert.equal(sanitized.guardrailsProtectedApps.length, 32);
    assert.equal(sanitized.guardrailsProtectedApps[0], '1Password');
    assert.equal(sanitized.guardrailsProtectedApps.includes('Bad\x00App'), false);
    assert.equal(sanitizeSettings({ guardrailsTimeoutSec: 1 }).guardrailsTimeoutSec, 5);

    // Viewer /api/settings MUST strip all 6 coop/guardrail fields
    const viewerRes = await fetch(`${srv.origin}/api/settings`, {
      headers: { 'X-Sidecar-Token': 'view-1' },
    }).then((r) => r.json());
    assert.equal(viewerRes.ok, true);
    for (const key of [
      'annotateOnAction',
      'doubleEscPause',
      'humanOverrideOnMouseMove',
      'guardrailsEnabled',
      'guardrailsTimeoutSec',
      'guardrailsProtectedApps',
    ]) {
      assert.equal(key in viewerRes.settings, false, `Viewer /api/settings must strip ${key}`);
    }

    // Profiles include annotate_screen and Admin /api/settings toolsCatalog merges local annotate_screen
    assert.ok(DESKTOP_CORE_TOOLS.includes('annotate_screen'));
    assert.ok(DESKTOP_BROWSER_TOOLS.includes('annotate_screen'));
    assert.ok(MINIMAL_TOOLS.includes('annotate_screen'));
    const adminSet = await fetch(`${srv.origin}/api/settings`, {
      headers: { 'X-Sidecar-Token': 'adm-1' },
    }).then((r) => r.json());
    const annTool = adminSet.toolsCatalog.find((t) => t.name === 'annotate_screen');
    assert.ok(annTool, 'Admin /api/settings toolsCatalog must include synthetic annotate_screen');
    assert.ok(Array.isArray(annTool.params) && annTool.params.some((p) => p.name === 'annotations'));
    const diagRes = await fetch(`${srv.origin}/api/diagnostics`, {
      headers: { 'X-Sidecar-Token': 'adm-1' },
    }).then((r) => r.json());
    assert.equal(diagRes.policySummary.enabledCount, 3);
    assert.equal(diagRes.policySummary.totalCount, 3);
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('2. Pause suspends preflight until resume (forwarding note), and abort=true rejects all waiters with PAUSED_BY_USER', async () => {
  const dir = makeTempDir();
  const runtimeFilePath = join(dir, 'runtime.json');
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  const deps = createMockServerDeps();
  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm-2',
    viewerToken: 'view-2',
    settingsStore,
    bridge: deps.bridge,
    discovery: deps.discovery,
    capture: deps.capture,
    enableRuntimeFile: true,
    runtimeFilePath,
    pauseWaitTimeoutMs: 4_000,
    disableHostPreload: true,
    enableAutoUpdateCheck: false,
  });

  const upstreamCalls = [];
  const client = createRpcClient({
    profile: 'desktop',
    settingsStore,
    runtimeFilePath,
    binaryPath: '/fake/cua-driver',
    spawnFn: () =>
      createFakeUpstream((msg, proc) => {
        upstreamCalls.push(msg);
        if (msg.method === 'initialize') {
          proc.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { capabilities: { tools: {} } } })}\n`);
        } else if (msg.method === 'tools/call') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { content: [{ type: 'text', text: 'clicked ok' }], structuredContent: { ok: true } },
            })}\n`,
          );
        }
      }),
  });

  try {
    await client.send('initialize', {});

    // Pause agent
    const pauseRes = await fetch(`${srv.origin}/api/agent/pause`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-2' },
      body: JSON.stringify({ reason: 'manual', note: 'Hold on' }),
    }).then((r) => r.json());
    assert.equal(pauseRes.ok, true);
    assert.equal(pauseRes.coop.paused, true);
    assert.equal(pauseRes.coop.reason, 'manual');

    // Start click while paused -> must suspend before hitting upstream!
    const clickPromise = client.send('tools/call', {
      name: 'click',
      arguments: { pid: 100, window_id: 200, x: 10, y: 20 },
    });
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(
      upstreamCalls.some((c) => c.method === 'tools/call' && c.params?.name === 'click'),
      false,
      'click must not execute while paused',
    );

    // Resume with steering note -> click executes and returns note to LLM
    const resumeRes = await fetch(`${srv.origin}/api/agent/resume`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-2' },
      body: JSON.stringify({ note: 'Click the Save button instead' }),
    }).then((r) => r.json());
    assert.equal(resumeRes.ok, true);
    assert.equal(resumeRes.coop.paused, false);

    const clickOut = await clickPromise;
    assert.equal(clickOut.result.isError, undefined);
    assert.equal(clickOut.result.structuredContent.ok, true);
    assert.ok(
      clickOut.result.content.some((c) => c.text && c.text.includes('Click the Save button instead')),
      'resume note must be surfaced to model response',
    );

    // Pause again and abort=true -> fails closed with PAUSED_BY_USER and NEVER reaches upstream
    await fetch(`${srv.origin}/api/agent/pause`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-2' },
      body: JSON.stringify({ reason: 'manual' }),
    });
    const prevClickCount = upstreamCalls.filter((c) => c.method === 'tools/call').length;
    const abortedCall = client.send('tools/call', {
      name: 'type_text',
      arguments: { pid: 100, window_id: 200, text: 'secret' },
    });
    await new Promise((r) => setTimeout(r, 60));

    await fetch(`${srv.origin}/api/agent/resume`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-2' },
      body: JSON.stringify({ abort: true, note: 'Stop this step' }),
    });

    const abortedOut = await abortedCall;
    assert.equal(abortedOut.result.isError, true);
    assert.equal(abortedOut.result.structuredContent.code, 'PAUSED_BY_USER');
    assert.equal(
      upstreamCalls.filter((c) => c.method === 'tools/call').length,
      prevClickCount,
      'aborted call must never execute upstream',
    );
  } finally {
    client.close();
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('3. Guardrails intercept kill_app, destructive hotkeys (incl. nested run_steps), and protected apps with allow_once / allow_session / deny / timeout fail-closed + PiP auto-pop', async () => {
  const dir = makeTempDir();
  const runtimeFilePath = join(dir, 'runtime.json');
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  const deps = createMockServerDeps({
    windows: [
      {
        pid: 777,
        windowId: 888,
        appName: '1Password',
        title: 'Vault',
        bounds: { x: 100, y: 100, width: 800, height: 600 },
        inVirtualDisplay: false,
      },
    ],
  });

  let pipShowCalls = 0;
  const mockPipManager = {
    getStatus: () => ({ visible: false, activeConversationId: '' }),
    async show(opts) {
      pipShowCalls += 1;
      return { shown: true, opts };
    },
    syncCoopConfig() {},
    showAnnotations() {
      return { ok: true, mode: 'ui-fallback' };
    },
    clearAnnotations() {},
    async destroy() {},
  };

  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm-3',
    viewerToken: 'view-3',
    settingsStore,
    bridge: deps.bridge,
    discovery: deps.discovery,
    capture: deps.capture,
    pipManager: mockPipManager,
    enableRuntimeFile: true,
    runtimeFilePath,
    guardrailTimeoutOverrideMs: 220,
    disableHostPreload: true,
    enableAutoUpdateCheck: false,
  });

  const upstreamCalls = [];
  const client = createRpcClient({
    profile: 'desktop',
    settingsStore,
    runtimeFilePath,
    binaryPath: '/fake/cua-driver',
    spawnFn: () =>
      createFakeUpstream((msg, proc) => {
        upstreamCalls.push(msg);
        if (msg.method === 'initialize') {
          proc.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { capabilities: { tools: {} } } })}\n`);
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

  const waitForPendingGuardrail = async () => {
    for (let i = 0; i < 40; i += 1) {
      const st = srv.coop.getState();
      if (st.pendingGuardrail) return st.pendingGuardrail;
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error('Timed out waiting for pendingGuardrail');
  };

  try {
    await client.send('initialize', {});

    // Static detector sanity for all destructive shortcuts
    assert.ok(detectDestructiveHotkey('hotkey', { keys: ['cmd', 'backspace'] }));
    assert.ok(detectDestructiveHotkey('hotkey', { keys: ['cmd', 'shift', 'backspace'] }));
    assert.ok(detectDestructiveHotkey('hotkey', { keys: ['command', 'q'] }));
    assert.ok(detectDestructiveHotkey('hotkey', { keys: ['cmd', 'option', 'esc'] }));
    assert.ok(detectDestructiveHotkey('hotkey', { keys: ['ctrl', 'alt', 'del'] }));
    assert.equal(detectDestructiveHotkey('hotkey', { keys: ['cmd', 'c'] }), null);

    // 3a. kill_app -> allow_once (also triggers hidden PiP pop!)
    const killCall1 = client.send('tools/call', {
      name: 'kill_app',
      arguments: { pid: 500, conversation_id: 'conv-A' },
    });
    const pending1 = await waitForPendingGuardrail();
    assert.equal(pending1.category, 'kill_app');
    assert.ok(pipShowCalls >= 1, 'Hidden PiP must silently pop when guardrail approval is requested');

    const res1 = await fetch(`${srv.origin}/api/guardrail/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-3' },
      body: JSON.stringify({ id: pending1.id, decision: 'allow_once' }),
    }).then((r) => r.json());
    assert.equal(res1.ok, true);
    assert.equal(res1.resolved.decision, 'allow_once');
    const killOut1 = await killCall1;
    assert.equal(killOut1.result.structuredContent.ok, true);

    // 3b. Nested run_steps with destructive hotkey Cmd+Shift+Backspace -> deny (fail-closed!)
    const nestedCall = client.send('tools/call', {
      name: 'run_steps',
      arguments: {
        pid: 500,
        conversation_id: 'conv-A',
        steps: [
          { click: { x: 10, y: 10 } },
          { hotkey: { keys: ['cmd', 'shift', 'backspace'] } },
        ],
      },
    });
    const pending2 = await waitForPendingGuardrail();
    assert.equal(pending2.category, 'destructive_hotkey');
    await fetch(`${srv.origin}/api/guardrail/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-3' },
      body: JSON.stringify({ id: pending2.id, decision: 'deny' }),
    });
    const nestedOut = await nestedCall;
    assert.equal(nestedOut.result.isError, true);
    assert.equal(nestedOut.result.structuredContent.code, 'GUARDRAIL_DENIED');
    assert.equal(
      upstreamCalls.some((c) => c.method === 'tools/call' && c.params?.name === 'run_steps'),
      false,
      'Denied nested run_steps must NEVER reach upstream',
    );

    // 3c. Protected app resolved via discovery (pid=777 -> 1Password) -> allow_session skips subsequent prompts in conv-A
    const protCall1 = client.send('tools/call', {
      name: 'click',
      arguments: { pid: 777, window_id: 888, x: 40, y: 40, conversation_id: 'conv-A' },
    });
    const pending3 = await waitForPendingGuardrail();
    assert.equal(pending3.category, 'protected_app');
    await fetch(`${srv.origin}/api/guardrail/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-3' },
      body: JSON.stringify({ id: pending3.id, decision: 'allow_session' }),
    });
    const protOut1 = await protCall1;
    assert.equal(protOut1.result.structuredContent.ok, true);

    // Second click on 1Password in SAME conversation -> immediately allowed without prompting!
    const protOut2 = await client.send('tools/call', {
      name: 'click',
      arguments: { pid: 777, window_id: 888, x: 50, y: 50, conversation_id: 'conv-A' },
    });
    assert.equal(protOut2.result.structuredContent.ok, true);

    // 3d. Timeout fail-closed (in a different conversation conv-B, no approval given -> GUARDRAIL_TIMEOUT)
    const timeoutOut = await client.send('tools/call', {
      name: 'kill_app',
      arguments: { pid: 999, conversation_id: 'conv-B' },
    });
    assert.equal(timeoutOut.result.isError, true);
    assert.equal(timeoutOut.result.structuredContent.code, 'GUARDRAIL_TIMEOUT');
    assert.equal(
      upstreamCalls.filter((c) => c.method === 'tools/call' && c.params?.name === 'kill_app').length,
      1,
      'Timed-out kill_app must NEVER reach upstream',
    );
  } finally {
    client.close();
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('4. Sidecar offline fails CLOSED on high-risk actions (GUARDRAIL_SIDECAR_UNAVAILABLE) while non-high-risk degrades gracefully', async () => {
  const dir = makeTempDir();
  const nonexistentRuntime = join(dir, 'missing-runtime.json');
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  const upstreamCalls = [];

  const client = createRpcClient({
    profile: 'desktop',
    settingsStore,
    runtimeFilePath: nonexistentRuntime,
    binaryPath: '/fake/cua-driver',
    spawnFn: () =>
      createFakeUpstream((msg, proc) => {
        upstreamCalls.push(msg);
        if (msg.method === 'initialize') {
          proc.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { capabilities: { tools: {} } } })}\n`);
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
    await client.send('initialize', {});

    // High-risk calls MUST fail closed with GUARDRAIL_SIDECAR_UNAVAILABLE
    const killBlocked = await client.send('tools/call', {
      name: 'kill_app',
      arguments: { pid: 123 },
    });
    assert.equal(killBlocked.result.isError, true);
    assert.equal(killBlocked.result.structuredContent.code, 'GUARDRAIL_SIDECAR_UNAVAILABLE');

    const hotkeyBlocked = await client.send('tools/call', {
      name: 'run_steps',
      arguments: {
        steps: [{ tool: 'hotkey', args: { keys: ['cmd', 'q'] } }],
      },
    });
    assert.equal(hotkeyBlocked.result.isError, true);
    assert.equal(hotkeyBlocked.result.structuredContent.code, 'GUARDRAIL_SIDECAR_UNAVAILABLE');

    const appBlocked = await client.send('tools/call', {
      name: 'click',
      arguments: { app: '1Password', x: 10, y: 10 },
    });
    assert.equal(appBlocked.result.isError, true);
    assert.equal(appBlocked.result.structuredContent.code, 'GUARDRAIL_SIDECAR_UNAVAILABLE');

    assert.equal(
      upstreamCalls.some((c) => c.method === 'tools/call'),
      false,
      'Zero high-risk actions may touch upstream when Sidecar is offline',
    );

    // Non-high-risk tool degrades gracefully when Sidecar is offline
    const normalClick = await client.send('tools/call', {
      name: 'click',
      arguments: { app: 'Calculator', x: 10, y: 10 },
    });
    assert.equal(normalClick.result.isError, undefined);
    assert.equal(normalClick.result.structuredContent.ok, true);
  } finally {
    client.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('5. annotate_screen synthetic MCP tool, window-relative coordinate mapping, non-macOS fallback, and annotateOnAction bubble', async () => {
  const dir = makeTempDir();
  const runtimeFilePath = join(dir, 'runtime.json');
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  settingsStore.update({ annotateOnAction: true });

  const deps = createMockServerDeps({
    windows: [
      {
        pid: 42,
        windowId: 99,
        appName: 'Calculator',
        title: 'Calculator',
        bounds: { x: 200, y: 150, width: 400, height: 500 },
        displayId: 2,
        inVirtualDisplay: false,
      },
    ],
  });

  const helper = createMockPipHelper();
  const pipManager = createPipManager({
    getServerInfo: () => ({ origin: 'http://127.0.0.1:12345', port: 12345, adminToken: 'adm-5' }),
    settingsStore,
    discovery: deps.discovery,
    platform: 'darwin',
    ensureBinary: () => ({ available: true, binaryPath: '/mock/agy-pip-helper' }),
    spawnFn: () => helper,
  });

  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm-5',
    viewerToken: 'view-5',
    settingsStore,
    bridge: deps.bridge,
    discovery: deps.discovery,
    capture: deps.capture,
    pipManager,
    enableRuntimeFile: true,
    runtimeFilePath,
    disableHostPreload: true,
    enableAutoUpdateCheck: false,
  });

  const upstreamCalls = [];
  const client = createRpcClient({
    profile: 'desktop',
    settingsStore,
    runtimeFilePath,
    binaryPath: '/fake/cua-driver',
    spawnFn: () =>
      createFakeUpstream((msg, proc) => {
        upstreamCalls.push(msg);
        if (msg.method === 'initialize') {
          proc.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { capabilities: { tools: {} } } })}\n`);
        } else if (msg.method === 'tools/list') {
          proc.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'click' }] } })}\n`);
        } else if (msg.method === 'tools/call') {
          proc.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { structuredContent: { ok: true } } })}\n`);
        }
      }),
  });

  try {
    await client.send('initialize', {});
    const list = await client.send('tools/list');
    assert.ok(list.result.tools.some((t) => t.name === 'annotate_screen'));

    // Call annotate_screen -> maps window-relative (10, 20) + windowBounds(200, 150) => global (210, 170)
    const showRes = await client.send('tools/call', {
      name: 'annotate_screen',
      arguments: {
        action: 'show',
        pid: 42,
        window_id: 99,
        duration_ms: 5000,
        annotations: [
          { type: 'box', x: 10, y: 20, width: 80, height: 40, label: 'Click 7', step: 1 },
          { type: 'arrow', x: 100, y: 100, toX: 50, toY: 40 },
        ],
      },
    });
    assert.equal(showRes.result.isError, undefined);
    assert.equal(showRes.result.structuredContent.mode, 'overlay');
    assert.equal(showRes.result.structuredContent.count, 2);
    assert.equal(showRes.result.structuredContent.annotations[0].x, 210);
    assert.equal(showRes.result.structuredContent.annotations[0].y, 170);
    assert.equal(showRes.result.structuredContent.annotations[0].rx, 0.025);
    assert.equal(showRes.result.structuredContent.annotations[1].toX, 250);
    assert.equal(showRes.result.structuredContent.annotations[1].toY, 190);
    assert.equal(
      upstreamCalls.some((c) => c.method === 'tools/call' && c.params?.name === 'annotate_screen'),
      false,
      'annotate_screen must NEVER forward to upstream cua-driver',
    );

    const annotateCmd = helper.sent.find((c) => c.cmd === 'annotate');
    assert.ok(annotateCmd);
    assert.equal(annotateCmd.displayId, 2);
    assert.equal(annotateCmd.durationMs, 5000);
    assert.equal(annotateCmd.annotations[0].x, 210);

    // Clear annotations
    const clearRes = await client.send('tools/call', {
      name: 'annotate_screen',
      arguments: { action: 'clear' },
    });
    assert.equal(clearRes.result.structuredContent.action, 'clear');
    assert.ok(helper.sent.some((c) => c.cmd === 'clearAnnotations'));
    assert.equal(srv.coop.getState().activeAnnotations, null);

    // Reject >12 annotations with 400 INVALID_ARGUMENT
    const tooMany = await fetch(`${srv.origin}/api/annotate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-5' },
      body: JSON.stringify({
        action: 'show',
        annotations: Array.from({ length: 13 }, (_, i) => ({ type: 'dot', x: i, y: i })),
      }),
    });
    assert.equal(tooMany.status, 400);

    // annotateOnAction emits single-bubble (1800ms) on allowed write action
    await client.send('tools/call', {
      name: 'click',
      arguments: { pid: 42, window_id: 99, x: 30, y: 40 },
    });
    await new Promise((r) => setTimeout(r, 30));
    const bubbleState = srv.coop.getState().activeAnnotations;
    assert.ok(bubbleState);
    assert.equal(bubbleState.durationMs, 1800);
    assert.equal(bubbleState.annotations.length, 1);

    // Non-macOS fallback check via manager directly
    const winPip = createPipManager({
      getServerInfo: () => ({ origin: 'http://127.0.0.1:1', port: 1, adminToken: 'a' }),
      settingsStore,
      platform: 'win32',
    });
    const fallbackRes = winPip.showAnnotations({ annotations: [{ type: 'dot', x: 10, y: 10 }], durationMs: 3000 });
    assert.equal(fallbackRes.ok, true);
    assert.equal(fallbackRes.mode, 'ui-fallback');
    await winPip.destroy();

    // Disable annotate_screen via disableTools
    settingsStore.update({ disableTools: ['annotate_screen'] });
    const listDisabled = await client.send('tools/list');
    assert.equal(listDisabled.result.tools.some((t) => t.name === 'annotate_screen'), false);
    const callDisabled = await client.send('tools/call', { name: 'annotate_screen', arguments: { action: 'clear' } });
    assert.equal(callDisabled.result.isError, true);
    assert.equal(callDisabled.result.structuredContent.code, 'tool_filtered_by_profile');
  } finally {
    client.close();
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('6. Swift stdout coop events (doubleEscPause, humanMouseOverride, annotationsCleared) and virtual-display isolation', async () => {
  const dir = makeTempDir();
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  const deps = createMockServerDeps({
    windows: [
      { pid: 10, windowId: 11, appName: 'Notes', inVirtualDisplay: true, bounds: { x: 2000, y: 0, width: 800, height: 600 } },
      { pid: 20, windowId: 21, appName: 'TextEdit', inVirtualDisplay: false, bounds: { x: 100, y: 100, width: 800, height: 600 } },
    ],
  });

  const helper = createMockPipHelper();
  let coopHandler = null;
  const pipManager = createPipManager({
    getServerInfo: () => ({ origin: 'http://127.0.0.1:12345', port: 12345, adminToken: 'adm-6' }),
    settingsStore,
    discovery: deps.discovery,
    platform: 'darwin',
    ensureBinary: () => ({ available: true, binaryPath: '/mock/agy-pip-helper' }),
    spawnFn: () => helper,
    onCoopEvent: (ev) => coopHandler?.(ev),
  });

  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm-6',
    viewerToken: 'view-6',
    settingsStore,
    bridge: deps.bridge,
    discovery: deps.discovery,
    capture: deps.capture,
    pipManager,
    mainDisplayIdleMs: 120,
    disableHostPreload: true,
    enableAutoUpdateCheck: false,
  });
  coopHandler = (ev) => srv.coop.handleHelperCoopEvent(ev);

  try {
    // Opt in to physical mouse override to test foreground main-display handoff & virtual-display isolation
    settingsStore.update({ humanOverrideOnMouseMove: true });

    // Spawn helper via showAnnotations
    pipManager.showAnnotations({ annotations: [{ type: 'dot', x: 50, y: 50 }], durationMs: 4000 });
    srv.coop.setAnnotations({ annotations: [{ type: 'dot', x: 50, y: 50 }], durationMs: 4000, mode: 'overlay' });

    // Virtual display action MUST NOT activate mainDisplayActionActive or pause on humanMouseOverride
    const vPre = await fetch(`${srv.origin}/api/agent/preflight`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-6' },
      body: JSON.stringify({ tool: 'click', pid: 10, windowId: 11, args: { x: 10, y: 10 } }),
    }).then((r) => r.json());
    assert.equal(vPre.allow, true);
    assert.equal(srv.coop.getState().mainDisplayActionActive, false);

    helper.emitHelperEvent({ event: 'humanMouseOverride', distance: 42, ts: Date.now() });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(srv.coop.getState().paused, false, 'Virtual display action must NEVER pause on physical mouse move');

    // Default BACKGROUND main-display click (cua-driver does NOT move real physical mouse!) MUST NOT arm mouse override
    const bgMainPre = await fetch(`${srv.origin}/api/agent/preflight`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-6' },
      body: JSON.stringify({ tool: 'click', pid: 20, windowId: 21, args: { x: 10, y: 10 } }),
    }).then((r) => r.json());
    assert.equal(bgMainPre.allow, true);
    assert.equal(srv.coop.getState().mainDisplayActionActive, false);

    // Explicit FOREGROUND main-display action activates mainDisplayActionActive -> humanMouseOverride pauses!
    const mPre = await fetch(`${srv.origin}/api/agent/preflight`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-6' },
      body: JSON.stringify({
        tool: 'click',
        pid: 20,
        windowId: 21,
        args: { x: 10, y: 10, delivery_mode: 'foreground' },
      }),
    }).then((r) => r.json());
    assert.equal(mPre.allow, true);
    assert.equal(srv.coop.getState().mainDisplayActionActive, true);
    assert.ok(helper.sent.some((c) => c.cmd === 'coopConfig' && c.mainDisplayActionActive === true));

    helper.emitHelperEvent({ event: 'humanMouseOverride', distance: 35, ts: Date.now() });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(srv.coop.getState().paused, true);
    assert.equal(srv.coop.getState().reason, 'human_mouse_override');

    // Resume, then verify IDLE doubleEscPause clears annotations WITHOUT pre-locking paused=true
    srv.coop.resume();
    srv.coop.setAnnotations({ annotations: [{ type: 'dot', x: 50, y: 50 }], durationMs: 4000, mode: 'overlay' });
    helper.emitHelperEvent({ event: 'doubleEscPause', ts: Date.now() });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(srv.coop.getState().activeAnnotations, null, 'Idle double-Esc still clears annotations');
    assert.equal(srv.coop.getState().paused, false, 'Idle double-Esc must NOT pre-lock paused=true');

    // When an Agent run IS active, doubleEscPause clears annotations + pauses!
    await pipManager.reportActivity({ tool: 'click', pid: 20, windowId: 21, app: 'TextEdit', phase: 'start' });
    srv.coop.setAnnotations({ annotations: [{ type: 'dot', x: 50, y: 50 }], durationMs: 4000, mode: 'overlay' });
    helper.emitHelperEvent({ event: 'doubleEscPause', ts: Date.now() });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(srv.coop.getState().paused, true);
    assert.equal(srv.coop.getState().reason, 'double_esc');
    assert.equal(srv.coop.getState().activeAnnotations, null);

    // annotationsCleared from Swift clears state
    srv.coop.setAnnotations({ annotations: [{ type: 'dot', x: 50, y: 50 }], durationMs: 4000, mode: 'overlay' });
    helper.emitHelperEvent({ event: 'annotationsCleared', reason: 'esc' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(srv.coop.getState().activeAnnotations, null);
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('7. Takeover input validation, background forwarding, cache invalidation & strict Viewer 403 / SSE / /api/state isolation', async () => {
  const dir = makeTempDir();
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  const deps = createMockServerDeps();
  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm-7',
    viewerToken: 'view-7',
    settingsStore,
    bridge: deps.bridge,
    discovery: deps.discovery,
    capture: deps.capture,
    disableHostPreload: true,
    enableAutoUpdateCheck: false,
  });

  const adminSse = createSseReader(`${srv.origin}/api/events?token=adm-7`);
  const viewerSse = createSseReader(`${srv.origin}/api/events?token=view-7`);

  try {
    await Promise.all([adminSse.ready, viewerSse.ready]);

    // 7a. Valid takeover inputs forward with delivery_mode='background' (never bring_to_front) and clear capture cache
    const clickRes = await fetch(`${srv.origin}/api/takeover/input`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-7' },
      body: JSON.stringify({ pid: 42, windowId: 99, action: 'click', x: 120.4, y: 240.6 }),
    }).then((r) => r.json());
    assert.equal(clickRes.ok, true);
    assert.equal(deps.bridgeCalls.at(-1).name, 'click');
    assert.equal(deps.bridgeCalls.at(-1).args.delivery_mode, 'background');
    assert.equal(deps.bridgeCalls.at(-1).args.x, 120);
    assert.equal(deps.bridgeCalls.at(-1).args.y, 241);

    const scrollRes = await fetch(`${srv.origin}/api/takeover/input`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-7' },
      body: JSON.stringify({ pid: 42, windowId: 99, action: 'scroll', x: 100, y: 100, dx: 0, dy: 120 }),
    }).then((r) => r.json());
    assert.equal(scrollRes.ok, true);
    assert.equal(deps.bridgeCalls.at(-1).name, 'scroll');
    assert.equal(deps.bridgeCalls.at(-1).args.direction, 'down');
    assert.equal(deps.bridgeCalls.at(-1).args.amount, 3);

    const keyRes = await fetch(`${srv.origin}/api/takeover/input`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-7' },
      body: JSON.stringify({ pid: 42, windowId: 99, action: 'press_key', key: 'Return', modifiers: ['command', 'shift'] }),
    }).then((r) => r.json());
    assert.equal(keyRes.ok, true);
    assert.equal(deps.bridgeCalls.at(-1).name, 'press_key');
    assert.deepEqual(deps.bridgeCalls.at(-1).args.modifiers, ['cmd', 'shift']);

    const typeRes = await fetch(`${srv.origin}/api/takeover/input`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-7' },
      body: JSON.stringify({ pid: 42, windowId: 99, action: 'type_text', text: 'hello' }),
    }).then((r) => r.json());
    assert.equal(typeRes.ok, true);
    assert.equal(deps.getClearCacheCount(), 4);
    assert.equal(deps.bridgeCalls.some((c) => c.name === 'bring_to_front'), false);

    // 7b. Malformed takeover inputs rejected with 400
    for (const badBody of [
      { pid: 42, windowId: 99, action: 'kill_app' },
      { pid: 0, windowId: 99, action: 'click', x: 1, y: 1 },
      { pid: 42, windowId: 99, action: 'click', x: -5, y: 10 },
      { pid: 42, windowId: 99, action: 'scroll', dx: 0, dy: 0 },
      { pid: 42, windowId: 99, action: 'type_text', text: '' },
      { pid: 42, windowId: 99, action: 'press_key', key: 'a', modifiers: ['badmod'] },
    ]) {
      const r = await fetch(`${srv.origin}/api/takeover/input`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-7' },
        body: JSON.stringify(badBody),
      });
      assert.equal(r.status, 400, `Expected 400 for ${JSON.stringify(badBody)}`);
    }

    // 7c. Viewer gets 403 READ_ONLY_SCOPE on ALL 6 new Admin routes
    for (const path of [
      '/api/agent/pause',
      '/api/agent/resume',
      '/api/agent/preflight',
      '/api/guardrail/resolve',
      '/api/annotate',
      '/api/takeover/input',
    ]) {
      const vr = await fetch(`${srv.origin}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'view-7' },
        body: JSON.stringify({}),
      });
      assert.equal(vr.status, 403, `Viewer must get 403 on ${path}`);
      const vj = await vr.json();
      assert.equal(vj.code, 'READ_ONLY_SCOPE');
    }

    // 7d. GET /api/state includes coop for Admin and completely omits coop for Viewer
    const adminState = await fetch(`${srv.origin}/api/state`, {
      headers: { 'X-Sidecar-Token': 'adm-7' },
    }).then((r) => r.json());
    assert.ok(adminState.coop && typeof adminState.coop === 'object');
    assert.equal(adminState.coop.paused, false);

    const viewerState = await fetch(`${srv.origin}/api/state`, {
      headers: { 'X-Sidecar-Token': 'view-7' },
    }).then((r) => r.json());
    assert.equal('coop' in viewerState, false, 'Viewer /api/state MUST omit coop completely');

    // 7e. SSE coop / guardrail / annotations delivered ONLY to Admin, NEVER to Viewer
    await fetch(`${srv.origin}/api/agent/pause`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-7' },
      body: JSON.stringify({ reason: 'manual' }),
    });
    await fetch(`${srv.origin}/api/annotate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-7' },
      body: JSON.stringify({ action: 'show', annotations: [{ type: 'dot', x: 10, y: 10 }] }),
    });
    await fetch(`${srv.origin}/api/agent/resume`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-7' },
      body: JSON.stringify({}),
    });
    const pendingPreflight = fetch(`${srv.origin}/api/agent/preflight`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-7' },
      body: JSON.stringify({ tool: 'kill_app', pid: 42 }),
    });
    await new Promise((r) => setTimeout(r, 60));
    const pg = srv.coop.getState().pendingGuardrail;
    assert.ok(pg);
    await fetch(`${srv.origin}/api/guardrail/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-7' },
      body: JSON.stringify({ id: pg.id, decision: 'deny' }),
    });
    await pendingPreflight;
    await new Promise((r) => setTimeout(r, 50));

    assert.ok(adminSse.events.some((e) => e.event === 'coop'), 'Admin SSE must receive coop events');
    assert.ok(adminSse.events.some((e) => e.event === 'annotations'), 'Admin SSE must receive annotations events');
    assert.ok(adminSse.events.some((e) => e.event === 'guardrail'), 'Admin SSE must receive guardrail events');

    for (const forbidden of ['coop', 'annotations', 'guardrail']) {
      assert.equal(
        viewerSse.events.some((e) => e.event === forbidden),
        false,
        `Viewer SSE MUST NEVER receive ${forbidden} events`,
      );
    }

    // Static classifier edge cases
    assert.equal(
      classifyGuardrailAction({
        tool: 'click',
        app: 'System Preferences',
        protectedApps: DEFAULT_SETTINGS.guardrailsProtectedApps,
      }).category,
      'protected_app',
    );
  } finally {
    await Promise.all([adminSse.close(), viewerSse.close()]);
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('8. [Major-2] Unified screenshot-pixel vs window-point resolver maps Takeover (nx/ny), /api/annotate, and annotateOnAction accurately', async () => {
  const dir = makeTempDir();
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  settingsStore.update({ annotateOnAction: true });

  // Exact real cua-driver Retina sample: window bounds 1728x1003 pt, get_window_state PNG 1366x793 px
  const windows = [
    {
      pid: 53587,
      windowId: 126703,
      appName: 'Antigravity',
      title: 'Workspace',
      bounds: { x: 0, y: 33, width: 1728, height: 1003 },
      displayId: 1,
      inVirtualDisplay: false,
    },
  ];
  const deps = createMockServerDeps({ windows });
  const origCallTool = deps.bridge.callTool.bind(deps.bridge);
  deps.bridge.callTool = async (name, args) => {
    if (name === 'get_window_state') {
      deps.bridgeCalls.push({ name, args });
      return {
        structuredContent: {
          pid: 53587,
          window_id: 126703,
          screenshot_width: 1366,
          screenshot_height: 793,
          screenshot_scale: 2,
          window_bounds: { x: 0, y: 33, width: 1728, height: 1003 },
        },
      };
    }
    return origCallTool(name, args);
  };

  const helper = createMockPipHelper();
  const pipManager = createPipManager({
    getServerInfo: () => ({ origin: 'http://127.0.0.1:12345', port: 12345, adminToken: 'adm-8' }),
    settingsStore,
    discovery: deps.discovery,
    platform: 'darwin',
    ensureBinary: () => ({ available: true, binaryPath: '/mock/agy-pip-helper' }),
    spawnFn: () => helper,
  });

  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm-8',
    viewerToken: 'view-8',
    settingsStore,
    bridge: deps.bridge,
    discovery: deps.discovery,
    capture: deps.capture,
    pipManager,
    disableHostPreload: true,
    enableAutoUpdateCheck: false,
  });

  try {
    // 8a. Takeover with normalized nx/ny -> grounds session with display_only=false + maps to cua-driver screenshot pixels (1366x793), NOT window points (1728x1003)!
    const midRes = await fetch(`${srv.origin}/api/takeover/input`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-8' },
      body: JSON.stringify({ pid: 53587, windowId: 126703, action: 'click', nx: 0.5, ny: 0.5 }),
    }).then((r) => r.json());
    assert.equal(midRes.ok, true);
    const groundCall = deps.bridgeCalls.find((c) => c.name === 'get_window_state');
    assert.ok(groundCall, 'Takeover must resolve screenshot dimensions via get_window_state');
    assert.equal(groundCall.args.display_only, false, 'Takeover grounding MUST use display_only: false so cua-driver accepts pixel input on this session');
    assert.equal(groundCall.args.session, 'agy-cu-monitor');
    const clickCall = deps.bridgeCalls.at(-1);
    assert.equal(clickCall.name, 'click');
    assert.equal(clickCall.args.x, 683);
    assert.equal(clickCall.args.y, 397);

    // 8a-2. If cua-driver returns screenshot_context_missing (e.g. another session took a snapshot), Takeover re-grounds once and retries transparently!
    const origCallTool = deps.bridge.callTool;
    let failOnce = true;
    let regroundCalls = 0;
    deps.bridge.callTool = async (name, args, opts) => {
      if (name === 'get_window_state' && args?.display_only === false) {
        regroundCalls += 1;
      }
      if (name === 'click' && failOnce) {
        failOnce = false;
        const err = new Error('The current screenshot belongs to another session');
        err.code = 'screenshot_context_missing';
        throw err;
      }
      return origCallTool(name, args, opts);
    };
    const retryRes = await fetch(`${srv.origin}/api/takeover/input`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-8' },
      body: JSON.stringify({ pid: 53587, windowId: 126703, action: 'click', nx: 0.25, ny: 0.25 }),
    }).then((r) => r.json());
    deps.bridge.callTool = origCallTool;
    assert.equal(retryRes.ok, true, 'Takeover must recover automatically on screenshot_context_missing');
    assert.equal(regroundCalls, 1, 'Takeover must re-ground exactly once on screenshot_context_missing');
    assert.equal(deps.bridgeCalls.at(-1).args.x, 342);
    assert.equal(deps.bridgeCalls.at(-1).args.y, 198);

    // Right edge nx=1.0, ny=1.0 stays cleanly inside 1366x793 screenshot image
    await fetch(`${srv.origin}/api/takeover/input`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-8' },
      body: JSON.stringify({ pid: 53587, windowId: 126703, action: 'right_click', nx: 1, ny: 1 }),
    });
    const edgeCall = deps.bridgeCalls.at(-1);
    assert.equal(edgeCall.args.x, 1366);
    assert.equal(edgeCall.args.y, 793);

    // Out-of-bounds nx/ny rejected with 400
    const badNorm = await fetch(`${srv.origin}/api/takeover/input`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-8' },
      body: JSON.stringify({ pid: 53587, windowId: 126703, action: 'click', nx: 1.2, ny: 0.5 }),
    });
    assert.equal(badNorm.status, 400);

    // 8b. /api/annotate with screenshot-pixel coords (683, 396.5, 136.6x79.3) -> Swift global points (864, 534.5, 172.8x100.3) + rx=0.5, ry=0.5
    const annRes = await fetch(`${srv.origin}/api/annotate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-8' },
      body: JSON.stringify({
        action: 'show',
        pid: 53587,
        windowId: 126703,
        annotations: [
          { type: 'box', x: 683, y: 396.5, width: 136.6, height: 79.3, label: 'Center' },
        ],
      }),
    }).then((r) => r.json());
    assert.equal(annRes.ok, true);
    const ann = annRes.annotations[0];
    assert.equal(ann.x, 864);
    assert.equal(ann.y, 534.5);
    assert.equal(ann.width, 172.8);
    assert.equal(ann.height, 100.3);
    assert.equal(ann.rx, 0.5);
    assert.equal(ann.ry, 0.5);
    assert.equal(ann.rw, 0.1);
    assert.equal(ann.rh, 0.1);

    // 8c. annotateOnAction bubble from click(x: 683, y: 396.5) also converts screenshot pixels -> global points (864, 534.5)
    const preRes = await fetch(`${srv.origin}/api/agent/preflight`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'adm-8' },
      body: JSON.stringify({
        tool: 'click',
        pid: 53587,
        windowId: 126703,
        args: { x: 683, y: 396.5, name: 'Submit' },
      }),
    }).then((r) => r.json());
    assert.equal(preRes.allow, true);
    await new Promise((r) => setTimeout(r, 30));
    const bubble = srv.coop.getState().activeAnnotations?.annotations?.[0];
    assert.ok(bubble);
    assert.equal(bubble.x, 864);
    assert.equal(bubble.y, 534.5);
    assert.equal(bubble.rx, 0.5);
    assert.equal(bubble.ry, 0.5);
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('9. [Major-3 & Nit] MCP proxy enforces FIFO ordering across pipelined writes/reads, aborts guardrail on notifications/cancelled, and re-checks pause after guardrail approval', async () => {
  const dir = makeTempDir();
  const runtimeFilePath = join(dir, 'runtime.json');
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  const deps = createMockServerDeps();

  // Part A: Pipelined FIFO ordering (slow click -> fast type_text -> read get_window_state)
  const upstreamOrder = [];
  let releaseFirstPreflight;
  const firstPreflightGate = new Promise((r) => {
    releaseFirstPreflight = r;
  });
  let preflightCount = 0;

  const clientIn1 = new PassThrough();
  const clientOut1 = new PassThrough();
  const proxy1 = createMcpFilterProxy({
    profile: 'desktop',
    binaryPath: '/fake/cua-driver',
    inStream: clientIn1,
    outStream: clientOut1,
    errStream: new PassThrough(),
    onPreflight: async (payload) => {
      preflightCount += 1;
      if (payload.tool === 'click') {
        await firstPreflightGate;
      }
      return { allow: true };
    },
    spawnFn: () =>
      createFakeUpstream((msg, proc) => {
        if (msg.method === 'initialize') {
          proc.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { capabilities: { tools: {} } } })}\n`);
        } else if (msg.method === 'tools/call') {
          upstreamOrder.push(`${msg.id}:${msg.params.name}`);
          proc.stdout.write(
            `${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { structuredContent: { ok: true } } })}\n`,
          );
        }
      }),
  });

  const replies1 = new Map();
  let buf1 = '';
  clientOut1.on('data', (chunk) => {
    buf1 += chunk.toString('utf8');
    let idx;
    while ((idx = buf1.indexOf('\n')) !== -1) {
      const line = buf1.slice(0, idx).trim();
      buf1 = buf1.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined) replies1.set(msg.id, msg);
    }
  });

  try {
    clientIn1.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
    await new Promise((r) => setTimeout(r, 20));

    // Pipeline click(2), type_text(3), get_window_state(4) simultaneously while click preflight is blocked!
    clientIn1.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'click', arguments: { x: 1, y: 1 } } })}\n`);
    clientIn1.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'type_text', arguments: { text: 'abc' } } })}\n`);
    clientIn1.write(`${JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_window_state', arguments: { pid: 1, window_id: 2 } } })}\n`);
    await new Promise((r) => setTimeout(r, 40));

    assert.deepEqual(upstreamOrder, [], 'Neither type_text nor get_window_state may overtake blocked click');
    assert.equal(preflightCount, 1, 'Second write must wait in FIFO queue until first completes');

    releaseFirstPreflight();
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(upstreamOrder, ['2:click', '3:type_text', '4:get_window_state']);
  } finally {
    proxy1.close();
  }

  // Part B: notifications/cancelled aborts in-flight Sidecar guardrail fetch, withdraws capsule, and never runs upstream;
  // AND Nit: double-Esc pause while guardrail capsule is open blocks execution even if user clicks allow_once!
  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm-9',
    viewerToken: 'view-9',
    settingsStore,
    bridge: deps.bridge,
    discovery: deps.discovery,
    capture: deps.capture,
    enableRuntimeFile: true,
    runtimeFilePath,
    disableHostPreload: true,
    enableAutoUpdateCheck: false,
  });

  const upstreamMsgs = [];
  const clientIn2 = new PassThrough();
  const clientOut2 = new PassThrough();
  const proxy2 = createMcpFilterProxy({
    profile: 'desktop',
    settingsStore,
    runtimeFilePath,
    binaryPath: '/fake/cua-driver',
    inStream: clientIn2,
    outStream: clientOut2,
    errStream: new PassThrough(),
    spawnFn: () =>
      createFakeUpstream((msg, proc) => {
        upstreamMsgs.push(msg);
        if (msg.method === 'initialize') {
          proc.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { capabilities: { tools: {} } } })}\n`);
        } else if (msg.method === 'tools/call') {
          proc.stdout.write(
            `${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { structuredContent: { ok: true } } })}\n`,
          );
        }
      }),
  });

  const replies2 = new Map();
  let buf2 = '';
  clientOut2.on('data', (chunk) => {
    buf2 += chunk.toString('utf8');
    let idx;
    while ((idx = buf2.indexOf('\n')) !== -1) {
      const line = buf2.slice(0, idx).trim();
      buf2 = buf2.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined) replies2.set(msg.id, msg);
    }
  });

  try {
    clientIn2.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
    await new Promise((r) => setTimeout(r, 20));

    // Trigger guardrail with kill_app (id: 10)
    clientIn2.write(`${JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'kill_app', arguments: { pid: 999 } } })}\n`);
    for (let i = 0; i < 40; i += 1) {
      if (srv.coop.getState().pendingGuardrail) break;
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.ok(srv.coop.getState().pendingGuardrail, 'Guardrail capsule must be active');

    // Client sends notifications/cancelled -> must abort preflight fetch, withdraw capsule, NOT forward cancel or kill_app upstream!
    clientIn2.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 10, reason: 'User cancelled' } })}\n`);
    for (let i = 0; i < 40; i += 1) {
      if (!srv.coop.getState().pendingGuardrail) break;
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.equal(srv.coop.getState().pendingGuardrail, null, 'Sidecar must withdraw guardrail capsule on client cancel');
    assert.equal(
      upstreamMsgs.some((m) => m.method === 'notifications/cancelled'),
      false,
      'Proxy must NOT forward notifications/cancelled for unforwarded request',
    );
    assert.equal(
      upstreamMsgs.some((m) => m.method === 'tools/call' && m.params?.name === 'kill_app'),
      false,
      'Cancelled kill_app must NEVER run upstream',
    );

    // Nit check: trigger kill_app (id: 11), pause while capsule is open, then click allow_once -> MUST fail closed as PAUSED_BY_USER!
    clientIn2.write(`${JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'kill_app', arguments: { pid: 888 } } })}\n`);
    for (let i = 0; i < 40; i += 1) {
      if (srv.coop.getState().pendingGuardrail) break;
      await new Promise((r) => setTimeout(r, 15));
    }
    const pg = srv.coop.getState().pendingGuardrail;
    assert.ok(pg);
    srv.coop.pause({ reason: 'double_esc' });
    srv.coop.resolveGuardrail({ id: pg.id, decision: 'allow_once' });

    for (let i = 0; i < 40; i += 1) {
      if (replies2.has(11)) break;
      await new Promise((r) => setTimeout(r, 15));
    }
    const rep11 = replies2.get(11);
    assert.ok(rep11);
    assert.equal(rep11.result.isError, true);
    assert.equal(rep11.result.structuredContent.code, 'PAUSED_BY_USER');
    assert.equal(
      upstreamMsgs.some((m) => m.method === 'tools/call' && m.params?.name === 'kill_app'),
      false,
      'Paused action must NEVER run even after clicking allow_once on open capsule',
    );
  } finally {
    proxy2.close();
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

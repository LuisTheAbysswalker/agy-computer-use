import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { CuaError, CuaMcpBridge, validateSessionId } from '../src/cua/bridge.mjs';
import { DiscoveryService, analyzeTargets, normalizeSession } from '../src/cua/discovery.mjs';
import {
  BROWSER_TOOLS,
  DESKTOP_BROWSER_TOOLS,
  DESKTOP_CORE_TOOLS,
  MINIMAL_TOOLS,
  createToolPolicy,
  filterToolList,
  isToolAllowed,
  normalizeProfile,
} from '../src/mcp/profiles.mjs';
import { createMcpFilterProxy } from '../src/mcp/proxy.mjs';
import { createSettingsStore, sanitizeSettings } from '../src/shared/settings.mjs';
import { createLivePaneServer } from '../src/sidecar/server.mjs';

const EXPECTED_BROWSER_TOOLS = [
  'browser_prepare',
  'get_browser_state',
  'browser_cdp',
];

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

test('DESKTOP_BROWSER_TOOLS composes DESKTOP_CORE_TOOLS + 3 canonical 0.88.2 browser tools with zero duplicates and full policy support', () => {
  assert.deepEqual(BROWSER_TOOLS, EXPECTED_BROWSER_TOOLS);
  assert.deepEqual(DESKTOP_BROWSER_TOOLS, [...DESKTOP_CORE_TOOLS, ...EXPECTED_BROWSER_TOOLS]);
  assert.equal(new Set(DESKTOP_BROWSER_TOOLS).size, DESKTOP_BROWSER_TOOLS.length);
  assert.equal(DESKTOP_CORE_TOOLS.length, 37);
  assert.equal(DESKTOP_BROWSER_TOOLS.length, DESKTOP_CORE_TOOLS.length + 3);

  assert.equal(normalizeProfile('desktop+browser'), 'desktop+browser');
  assert.equal(normalizeProfile('  DESKTOP+BROWSER '), 'desktop+browser');
  assert.equal(normalizeProfile('invalid-profile'), 'desktop');

  for (const name of EXPECTED_BROWSER_TOOLS) {
    assert.equal(isToolAllowed(name, 'desktop'), false, `${name} must be filtered in desktop`);
    assert.equal(isToolAllowed(name, 'minimal'), false, `${name} must be filtered in minimal`);
    assert.equal(isToolAllowed(name, 'desktop+browser'), true, `${name} must be allowed in desktop+browser`);
    assert.equal(isToolAllowed(name, 'full'), true, `${name} must be allowed in full`);
  }

  for (const excluded of [
    'install_ffmpeg',
    'get_accessibility_tree',
    'replay_trajectory',
    'set_agent_cursor_motion',
    'zoom',
    'move_cursor',
    'double_click',
    'right_click',
    'hotkey',
    'page',
    'browser_navigate',
    'browser_click',
    'browser_pointer',
  ]) {
    assert.equal(isToolAllowed(excluded, 'desktop+browser'), false, `${excluded} must remain excluded`);
  }

  const sample = [
    { name: 'list_windows' },
    { name: 'click' },
    { name: 'browser_prepare' },
    { name: 'get_browser_state' },
    { name: 'browser_cdp' },
    { name: 'page' },
    { name: 'browser_navigate' },
    { name: 'install_ffmpeg' },
    { name: 'set_agent_cursor_motion' },
  ];
  assert.deepEqual(
    filterToolList(sample, 'desktop+browser').map((t) => t.name),
    ['list_windows', 'click', 'browser_prepare', 'get_browser_state', 'browser_cdp'],
  );

  const policy = createToolPolicy({
    profile: 'desktop+browser',
    extraTools: 'run_macro',
    disableTools: 'browser_cdp',
  });
  assert.equal(policy.profile, 'desktop+browser');
  assert.equal(policy.isAllowed('browser_prepare'), true);
  assert.equal(policy.isAllowed('get_browser_state'), true);
  assert.equal(policy.isAllowed('browser_cdp'), false);
  assert.equal(policy.isAllowed('run_macro'), true);
  assert.equal(policy.isAllowed('install_ffmpeg'), false);
});

test('settings store sanitizes, persists, and reloads desktop+browser toolProfile', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-cu-prof-'));
  try {
    const filePath = join(dir, 'settings.json');
    const store = createSettingsStore({ filePath });
    assert.equal(sanitizeSettings({ toolProfile: 'desktop+browser' }).toolProfile, 'desktop+browser');
    assert.equal(sanitizeSettings({ toolProfile: ' DESKTOP+BROWSER ' }).toolProfile, 'desktop+browser');
    assert.equal(sanitizeSettings({ toolProfile: 'desktop+unknown' }).toolProfile, 'desktop');

    const saved = store.update({ toolProfile: 'desktop+browser' });
    assert.equal(saved.toolProfile, 'desktop+browser');

    const reader = createSettingsStore({ filePath });
    assert.equal(reader.get().toolProfile, 'desktop+browser');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP proxy with desktop+browser profile allows browser tools while failing closed on deprecated/cursor tools', async () => {
  const upstreamCalls = [];
  const clientIn = new PassThrough();
  const clientOut = new PassThrough();
  const clientErr = new PassThrough();

  const proxy = createMcpFilterProxy({
    profile: 'desktop+browser',
    binaryPath: '/fake/cua-driver',
    inStream: clientIn,
    outStream: clientOut,
    errStream: clientErr,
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
                instructions: 'Base.',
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
                  { name: 'browser_prepare' },
                  { name: 'get_browser_state' },
                  { name: 'browser_cdp' },
                  { name: 'page' },
                  { name: 'browser_navigate' },
                  { name: 'install_ffmpeg' },
                  { name: 'set_agent_cursor_motion' },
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

  try {
    await send('initialize', { protocolVersion: '2024-11-05' });
    const list = await send('tools/list');
    assert.deepEqual(
      list.result.tools.map((t) => t.name),
      ['list_windows', 'browser_prepare', 'get_browser_state', 'browser_cdp', 'annotate_screen', 'wait_for_user_step'],
    );

    const okBrowser = await send('tools/call', {
      name: 'browser_cdp',
      arguments: { target_id: 'tgt_1', tab_id: 'tab_1', method: 'Page.navigate', params: { url: 'https://example.com' } },
    });
    assert.equal(okBrowser.result.structuredContent.ok, true);

    const blocked = await send('tools/call', { name: 'install_ffmpeg', arguments: {} });
    assert.equal(blocked.result.isError, true);
    assert.equal(blocked.result.structuredContent.code, 'tool_filtered_by_profile');
    assert.equal(
      upstreamCalls.some((c) => c.method === 'tools/call' && c.params?.name === 'install_ffmpeg'),
      false,
    );

    const blockedLegacyBrowser = await send('tools/call', { name: 'browser_navigate', arguments: {} });
    assert.equal(blockedLegacyBrowser.result.isError, true);
    assert.equal(blockedLegacyBrowser.result.structuredContent.code, 'tool_filtered_by_profile');
    assert.equal(
      upstreamCalls.some((c) => c.method === 'tools/call' && c.params?.name === 'browser_navigate'),
      false,
    );
  } finally {
    proxy.close();
  }
});

test('validateSessionId and CuaMcpBridge.revokeSession enforce fail-closed validation and invoke runCli', async () => {
  const cliCalls = [];
  const bridge = new CuaMcpBridge({
    binaryPath: '/fake/secret-path/cua-driver',
    execFileFn: async (bin, args, opts) => {
      cliCalls.push({ bin, args, opts });
      if (args[2] === 'fail-exit') {
        const err = new Error(`Command failed: ${bin} revoke --session fail-exit`);
        err.code = 1;
        err.stderr = 'session not found';
        throw err;
      }
      if (args[2] === 'fail-timeout') {
        const err = new Error('Timed out');
        err.code = 143;
        err.killed = true;
        throw err;
      }
      return { stdout: `revoked ${args[2]}\n`, stderr: '' };
    },
  });

  const invalidIds = [
    undefined,
    null,
    123,
    {},
    [],
    true,
    '',
    '   ',
    ' agent-1',
    'agent-1 ',
    'agent 1',
    'agent\t1',
    'agent\n1',
    'agent\r1',
    'agent\0',
    'agent\x7f',
    '-',
    '-h',
    '--all',
    '--session',
    '(implicit)',
    'implicit',
    'IMPLICIT',
    '(IMPLICIT)',
    'x'.repeat(129),
  ];

  for (const bad of invalidIds) {
    assert.throws(
      () => validateSessionId(bad),
      (err) => err instanceof CuaError && err.code === 'INVALID_ARGUMENT',
      `validateSessionId must reject ${JSON.stringify(bad)}`,
    );
    await assert.rejects(
      () => bridge.revokeSession(bad),
      (err) => err instanceof CuaError && err.code === 'INVALID_ARGUMENT',
      `bridge.revokeSession must reject ${JSON.stringify(bad)}`,
    );
  }
  assert.equal(cliCalls.length, 0, 'Invalid session IDs must fail closed before invoking CLI');

  const okRes = await bridge.revokeSession('agent_1:beta.2');
  assert.deepEqual(okRes, {
    ok: true,
    revokedSession: 'agent_1:beta.2',
    stdout: 'revoked agent_1:beta.2',
    stderr: '',
    output: 'revoked agent_1:beta.2',
  });
  assert.deepEqual(cliCalls[0].args, ['revoke', '--session', 'agent_1:beta.2']);

  await assert.rejects(
    () => bridge.revokeSession('fail-exit'),
    (err) =>
      err instanceof CuaError &&
      err.code === 'REVOKE_FAILED' &&
      err.message === 'session not found' &&
      !err.message.includes('/fake/secret-path/'),
  );

  await assert.rejects(
    () => bridge.revokeSession('fail-timeout'),
    (err) => err instanceof CuaError && err.code === 'TIMEOUT',
  );

  const missingBridge = new CuaMcpBridge({ resolveBinary: () => null });
  await assert.rejects(
    () => missingBridge.revokeSession('valid-id'),
    (err) => err instanceof CuaError && err.code === 'BINARY_MISSING',
  );

  const arrayBridge = new CuaMcpBridge({
    binaryPath: '/fake/cua-driver',
    execFileFn: async () => ({
      stdout: JSON.stringify([{ session: 'arr-1', state: 'active', implicit: false }]),
      stderr: '',
    }),
  });
  const arrSessions = await arrayBridge.listDaemonSessions();
  assert.equal(arrSessions.length, 1);
  assert.equal(arrSessions[0].session, 'arr-1');

  bridge.destroy();
  missingBridge.destroy();
  arrayBridge.destroy();
});

test('discovery normalizeSession and analyzeTargets normalize snake_case, camelCase, implicit, ownerShortId, and displayIds', () => {
  // Real cua-driver sessions --json implicit payload
  const implicitNorm = normalizeSession({
    client_kind: 'mcp',
    cursor_visible: false,
    expires_in_seconds: 298,
    idle_seconds: 1,
    implicit: true,
    owner_short_id: '77593000',
    recording_active: false,
    session: null,
    started_seconds_ago: 2587,
    state: 'active',
    transport: 'mcp_stdio',
  });
  assert.deepEqual(implicitNorm, {
    session: '',
    implicit: true,
    ownerShortId: '77593000',
    displayIds: [],
    clientKind: 'mcp',
    idleSeconds: 1,
    recordingActive: false,
    cursorVisible: false,
  });

  // Legacy sentinel '(implicit)' without explicit implicit boolean
  const sentinelNorm = normalizeSession({ session: '(implicit)', state: 'active', transport: 'mcp_stdio' });
  assert.equal(sentinelNorm.session, '');
  assert.equal(sentinelNorm.implicit, true);

  // Explicit camelCase payload
  const camelNorm = normalizeSession({
    session: 'task-camel',
    implicit: false,
    ownerShortId: 'deadbeef',
    displayIds: [11, 12, 11, -3, 0],
    clientKind: 'cli',
    idleSeconds: 4,
    recordingActive: true,
    cursorVisible: true,
    state: 'active',
  });
  assert.deepEqual(camelNorm, {
    session: 'task-camel',
    implicit: false,
    ownerShortId: 'deadbeef',
    displayIds: [11, 12],
    clientKind: 'cli',
    idleSeconds: 4,
    recordingActive: true,
    cursorVisible: true,
  });

  // analyzeTargets combines session display_ids with display-level session attribution and filters non-active
  const analyzed = analyzeTargets({
    displays: [
      { display_id: 8, name: 'Agent Desktop', x: -1280, y: 0, width: 1280, height: 800, session: 'agent-1' },
      { display_id: 9, name: 'Other Desktop', x: -2560, y: 0, width: 1280, height: 800 },
    ],
    sessions: [
      {
        session: 'agent-1',
        implicit: false,
        owner_short_id: 'abcd1234',
        display_ids: [9],
        client_kind: 'mcp',
        state: 'active',
        idle_seconds: 2,
      },
      {
        session: null,
        implicit: true,
        owner_short_id: '77593000',
        client_kind: 'mcp',
        state: 'active',
        idle_seconds: 0,
      },
      {
        session: 'ended-sess',
        state: 'ended',
        idle_seconds: 99,
      },
    ],
  });

  assert.equal(analyzed.sessions.length, 2);
  assert.deepEqual(analyzed.sessions[0], {
    session: 'agent-1',
    implicit: false,
    ownerShortId: 'abcd1234',
    displayIds: [9, 8],
    clientKind: 'mcp',
    idleSeconds: 2,
    recordingActive: false,
    cursorVisible: false,
  });
  assert.deepEqual(analyzed.sessions[1], {
    session: '',
    implicit: true,
    ownerShortId: '77593000',
    displayIds: [],
    clientKind: 'mcp',
    idleSeconds: 0,
    recordingActive: false,
    cursorVisible: false,
  });
});

test('Sidecar HTTP server exposes desktop+browser in /api/settings + /api/diagnostics and enforces admin-only /api/session/revoke with cache invalidation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-cu-srv-sess-'));
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

  let activeSessions = [
    {
      session: 'agent-1',
      implicit: false,
      owner_short_id: 'aa11bb22',
      display_ids: [7],
      client_kind: 'mcp',
      state: 'active',
      idle_seconds: 1,
    },
    {
      session: null,
      implicit: true,
      owner_short_id: '77593000',
      client_kind: 'mcp',
      state: 'active',
      idle_seconds: 0,
    },
  ];
  const revokedCalls = [];
  let shouldFailRevoke = false;
  let listWindowsCalls = 0;
  let captureCalls = 0;

  const mockBridge = {
    getStatus: () => ({
      binaryFound: true,
      binaryPath: '/mock/cua-driver',
      connected: true,
      serverInfo: { name: 'cua-driver', version: '0.73.0' },
      consecutiveFailures: 0,
      stderrTail: [],
    }),
    async listTools() {
      return [
        { name: 'list_windows', description: 'List windows', inputSchema: {} },
        { name: 'browser_prepare', description: 'Prepare browser session', inputSchema: {} },
        { name: 'browser_cdp', description: 'Send browser CDP command', inputSchema: {} },
        { name: 'install_ffmpeg', description: 'Deprecated', inputSchema: {} },
      ];
    },
    async listDaemonSessions() {
      return activeSessions;
    },
    async revokeSession(sessionId) {
      revokedCalls.push(sessionId);
      if (shouldFailRevoke) {
        throw new CuaError('REVOKE_FAILED', 'daemon rejected session');
      }
      activeSessions = activeSessions.filter((s) => s.session !== sessionId);
      return { ok: true, revokedSession: sessionId, stdout: `revoked ${sessionId}`, stderr: '', output: `revoked ${sessionId}` };
    },
    async callTool(name) {
      if (name === 'list_windows') {
        listWindowsCalls += 1;
        return {
          structuredContent: {
            windows: [
              {
                pid: 42,
                window_id: 99,
                app_name: 'Calculator',
                title: 'Calculator',
                is_on_screen: true,
                bounds: { x: 100, y: 100, width: 240, height: 420 },
              },
            ],
          },
        };
      }
      if (name === 'agent_display') return { structuredContent: { displays: [] } };
      if (name === 'check_permissions') return { structuredContent: { accessibility: true, screen_recording: true } };
      if (name === 'get_window_state') {
        captureCalls += 1;
        return {
          content: [{ type: 'image', mimeType: 'image/png', data: png.toString('base64') }],
          structuredContent: { screenshot_width: 240, screenshot_height: 420 },
        };
      }
      return { structuredContent: {} };
    },
    destroy() {},
  };

  const discovery = new DiscoveryService(mockBridge, {
    cacheTtlMs: 60_000,
    permissionsTtlMs: 60_000,
    sessionsTtlMs: 60_000,
  });

  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm-sec2',
    viewerToken: 'view-sec2',
    settingsStore,
    bridge: mockBridge,
    discovery,
    disableHostPreload: true,
    enableAutoUpdateCheck: false,
  });

  try {
    // 1. GET /api/settings returns desktop, desktop+browser, minimal profileSets
    const settingsRes = await fetch(`${srv.origin}/api/settings`, {
      headers: { 'X-Sidecar-Token': 'adm-sec2' },
    }).then((r) => r.json());
    assert.equal(settingsRes.ok, true);
    assert.deepEqual(settingsRes.profileSets.desktop, [...DESKTOP_CORE_TOOLS]);
    assert.deepEqual(settingsRes.profileSets['desktop+browser'], [...DESKTOP_BROWSER_TOOLS]);
    assert.deepEqual(settingsRes.profileSets.minimal, [...MINIMAL_TOOLS]);

    // 2. POST /api/settings accepts desktop+browser and /api/diagnostics counts browser tools
    const updateRes = await fetch(`${srv.origin}/api/settings`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-sec2', 'Content-Type': 'application/json' },
      body: JSON.stringify({ toolProfile: 'desktop+browser' }),
    }).then((r) => r.json());
    assert.equal(updateRes.ok, true);
    assert.equal(updateRes.settings.toolProfile, 'desktop+browser');

    const diagRes = await fetch(`${srv.origin}/api/diagnostics`, {
      headers: { 'X-Sidecar-Token': 'adm-sec2' },
    }).then((r) => r.json());
    assert.equal(diagRes.ok, true);
    assert.equal(diagRes.policySummary.profile, 'desktop+browser');
    assert.equal(diagRes.policySummary.enabledCount, 5);
    assert.equal(diagRes.policySummary.totalCount, 6);

    // 3. GET /api/state returns normalized sessions & warms both discovery and capture caches
    const state1 = await fetch(`${srv.origin}/api/state`, {
      headers: { 'X-Sidecar-Token': 'adm-sec2' },
    }).then((r) => r.json());
    assert.equal(state1.sessions.length, 2);
    assert.deepEqual(state1.sessions[0].displayIds, [7]);
    assert.equal(state1.sessions[0].ownerShortId, 'aa11bb22');
    assert.equal(state1.sessions[0].implicit, false);
    assert.equal(state1.sessions[1].session, '');
    assert.equal(state1.sessions[1].implicit, true);
    assert.equal(state1.sessions[1].ownerShortId, '77593000');

    // Warm capture cache
    const frameBefore = await fetch(`${srv.origin}/api/frame?pid=42&window_id=99&dim=680`, {
      headers: { 'X-Sidecar-Token': 'adm-sec2' },
    });
    assert.equal(frameBefore.status, 200);
    const listCountBefore = listWindowsCalls;
    const captureCountBefore = captureCalls;

    // 4. Unauthenticated -> 401; Viewer -> 403
    const unauth = await fetch(`${srv.origin}/api/session/revoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session: 'agent-1' }),
    });
    assert.equal(unauth.status, 401);

    const viewer = await fetch(`${srv.origin}/api/session/revoke`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'view-sec2', 'Content-Type': 'application/json' },
      body: JSON.stringify({ session: 'agent-1' }),
    });
    assert.equal(viewer.status, 403);
    const viewerJson = await viewer.json();
    assert.equal(viewerJson.code, 'READ_ONLY_SCOPE');

    // 5. Invalid/anonymous/flag-like payloads -> 400 INVALID_ARGUMENT (never calls bridge)
    for (const payload of [
      {},
      { session: '' },
      { session: '(implicit)' },
      { session: 'implicit' },
      { session: '--all' },
      { session: 'bad id' },
      { session: 'bad\nid' },
    ]) {
      const badRes = await fetch(`${srv.origin}/api/session/revoke`, {
        method: 'POST',
        headers: { 'X-Sidecar-Token': 'adm-sec2', 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      assert.equal(badRes.status, 400, `Expected 400 for ${JSON.stringify(payload)}`);
      const badJson = await badRes.json();
      assert.equal(badJson.ok, false);
      assert.equal(badJson.code, 'INVALID_ARGUMENT');
    }
    assert.equal(revokedCalls.length, 0);

    // 6. Valid Admin revoke succeeds and invalidates BOTH discovery and capture caches
    const okRevoke = await fetch(`${srv.origin}/api/session/revoke`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-sec2', 'Content-Type': 'application/json' },
      body: JSON.stringify({ session: 'agent-1' }),
    });
    assert.equal(okRevoke.status, 200);
    const okJson = await okRevoke.json();
    assert.deepEqual(okJson, {
      ok: true,
      revokedSession: 'agent-1',
      output: 'revoked agent-1',
    });
    assert.deepEqual(revokedCalls, ['agent-1']);

    // Next non-forced /api/state must re-fetch (cache was invalidated) and reflect removed session
    const stateAfter = await fetch(`${srv.origin}/api/state`, {
      headers: { 'X-Sidecar-Token': 'adm-sec2' },
    }).then((r) => r.json());
    assert.equal(listWindowsCalls, listCountBefore + 1);
    assert.equal(stateAfter.sessions.length, 1);
    assert.equal(stateAfter.sessions[0].implicit, true);

    // Next /api/frame must re-capture because capture cache was cleared
    const frameAfter = await fetch(`${srv.origin}/api/frame?pid=42&window_id=99&dim=680`, {
      headers: { 'X-Sidecar-Token': 'adm-sec2' },
    });
    assert.equal(frameAfter.status, 200);
    assert.equal(captureCalls, captureCountBefore + 1);

    // 7. Failed revoke still returns fail-closed error AND invalidates discovery + capture caches
    shouldFailRevoke = true;
    const listBeforeFail = listWindowsCalls;
    const captureBeforeFail = captureCalls;
    const failRes = await fetch(`${srv.origin}/api/session/revoke`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-sec2', 'Content-Type': 'application/json' },
      body: JSON.stringify({ session: 'stale-session' }),
    });
    assert.equal(failRes.status, 502);
    const failJson = await failRes.json();
    assert.equal(failJson.ok, false);
    assert.equal(failJson.code, 'REVOKE_FAILED');

    await fetch(`${srv.origin}/api/state`, {
      headers: { 'X-Sidecar-Token': 'adm-sec2' },
    });
    assert.equal(listWindowsCalls, listBeforeFail + 1, 'discovery cache must be invalidated even on revoke failure');

    await fetch(`${srv.origin}/api/frame?pid=42&window_id=99&dim=680`, {
      headers: { 'X-Sidecar-Token': 'adm-sec2' },
    });
    assert.equal(captureCalls, captureBeforeFail + 1, 'capture cache must be invalidated even on revoke failure');
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  parseCuaDriverManifestJson,
  probeCuaDriverManifest,
  resolveCuaMcpArgs,
} from '../src/shared/binary.mjs';
import { PLUGIN_VERSION } from '../src/shared/constants.mjs';
import { DEFAULT_SETTINGS, createSettingsStore, sanitizeSettings } from '../src/shared/settings.mjs';
import { CuaMcpBridge, normalizeDriverExtensions } from '../src/cua/bridge.mjs';
import {
  DESKTOP_BROWSER_TOOLS,
  DESKTOP_CORE_TOOLS,
  MINIMAL_TOOLS,
  PACKED_BROWSER_TOOLS,
  PACKED_CORE_TOOLS,
  createToolPolicy,
  isPackedProfile,
  isToolAllowed,
  normalizeProfile,
} from '../src/mcp/profiles.mjs';
import { createMcpFilterProxy } from '../src/mcp/proxy.mjs';
import {
  INPUT_TEXT_PLACEHOLDER,
  extractActivityFromToolCall,
  extractCursorHintFromToolArgs,
  extractCursorStepsFromToolArgs,
  sanitizeStepSpec,
} from '../src/pip/runtime-bridge.mjs';
import {
  classifyGuardrailAction,
  createCoopCoordinator,
  formatActionBubbleLabel,
  isWriteOrInteractiveTool,
} from '../src/sidecar/coop.mjs';
import { createLivePaneServer } from '../src/sidecar/server.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');

function makeTempDir(prefix = 'agy-cu-v060-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

function createFakeUpstream(onRequest) {
  const proc = new EventEmitter();
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.killed = false;
  proc.kill = () => {
    if (proc.killed) return;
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

function createProxyHarness(proxyOptions = {}) {
  const clientIn = new PassThrough();
  const clientOut = new PassThrough();
  const clientErr = new PassThrough();
  const waiters = new Map();
  const notifications = [];
  let stderrText = '';

  clientErr.on('data', (chunk) => {
    stderrText += chunk.toString('utf8');
  });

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
      } else if (msg.method) {
        notifications.push(msg);
      }
    }
  });

  const proxy = createMcpFilterProxy({
    inStream: clientIn,
    outStream: clientOut,
    errStream: clientErr,
    settingsPollIntervalMs: 0,
    ...proxyOptions,
  });

  let nextId = 1;
  const send = (method, params = {}) =>
    new Promise((resolveFn) => {
      const id = nextId++;
      waiters.set(id, resolveFn);
      clientIn.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  return {
    proxy,
    send,
    notifications,
    getStderr: () => stderrText,
  };
}

const SAMPLE_077_MANIFEST = JSON.stringify({
  binary_path: '/usr/local/bin/cua-driver',
  binary_version: '0.77.1',
  mcp_invocation: {
    command: '/usr/local/bin/cua-driver',
    args: ['mcp', '--legacy-mcp'],
  },
  subcommands: [
    {
      name: 'mcp',
      args: [
        { name: '--foreground', type: 'flag' },
        { name: '--legacy-mcp', type: 'flag' },
      ],
    },
  ],
});

const SAMPLE_PACKED_TOOLS = [
  {
    name: 'apps',
    description: 'List or select apps',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        select: { type: 'integer' },
        launch: { type: 'string' },
      },
    },
  },
  {
    name: 'computer',
    description: 'Observe and act on selected app',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        view: { type: 'integer' },
        window: { type: 'integer' },
        actions: { type: 'array' },
        stop: { type: 'boolean' },
      },
    },
  },
  {
    name: 'browser',
    description: 'Unified browser tool',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string' },
        arguments: { type: 'object' },
      },
      required: ['action'],
    },
  },
  {
    name: 'recording',
    description: 'Unified recording tool',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string' },
        arguments: { type: 'object' },
      },
      required: ['action'],
    },
  },
];

const SAMPLE_LEGACY_TOOLS = [
  { name: 'list_windows', description: 'List windows', inputSchema: { type: 'object', properties: {} } },
  { name: 'get_window_state', description: 'Get state', inputSchema: { type: 'object', properties: {} } },
  { name: 'click', description: 'Click', inputSchema: { type: 'object', properties: {} } },
  { name: 'parse_visual_regions', description: 'Parse visual regions', inputSchema: { type: 'object', properties: {} } },
  { name: 'browser_navigate', description: 'Browser navigate', inputSchema: { type: 'object', properties: {} } },
  { name: 'install_ffmpeg', description: 'Install ffmpeg', inputSchema: { type: 'object', properties: {} } },
];

test('1. M1 manifest probing caches by binaryPath:mtimeMs:size, handles <=0.76/missing safely, and resolves argv', () => {
  let execCalls = 0;
  let currentStat = { isFile: () => true, mtimeMs: 1000, size: 5000 };
  const execMock = (_bin, args) => {
    execCalls += 1;
    assert.deepEqual(args, ['manifest']);
    return SAMPLE_077_MANIFEST;
  };
  const statMock = () => currentStat;

  // First probe executes and parses 0.77.1 manifest
  const m1 = probeCuaDriverManifest('/fake/cua-driver-077', {
    execFileSyncFn: execMock,
    statSyncFn: statMock,
  });
  assert.equal(execCalls, 1);
  assert.equal(m1.binaryVersion, '0.77.1');
  assert.equal(m1.supportsLegacyMcpFlag, true);
  assert.equal(m1.supportsPackedMcp, true);
  assert.deepEqual(m1.mcpInvocationArgs, ['mcp', '--legacy-mcp']);

  // Second probe hits cache when mtimeMs & size match
  const m2 = probeCuaDriverManifest('/fake/cua-driver-077', {
    execFileSyncFn: execMock,
    statSyncFn: statMock,
  });
  assert.equal(execCalls, 1, 'identical mtimeMs+size must hit cache');
  assert.equal(m2.supportsLegacyMcpFlag, true);

  // Mutating returned object must NOT corrupt cache
  m2.mcpInvocationArgs.push('--mutated');
  const m2b = probeCuaDriverManifest('/fake/cua-driver-077', {
    execFileSyncFn: execMock,
    statSyncFn: statMock,
  });
  assert.deepEqual(m2b.mcpInvocationArgs, ['mcp', '--legacy-mcp']);

  // Changing mtimeMs invalidates cache
  currentStat = { isFile: () => true, mtimeMs: 2000, size: 5000 };
  probeCuaDriverManifest('/fake/cua-driver-077', {
    execFileSyncFn: execMock,
    statSyncFn: statMock,
  });
  assert.equal(execCalls, 2);

  // force: true bypasses cache
  probeCuaDriverManifest('/fake/cua-driver-077', {
    execFileSyncFn: execMock,
    statSyncFn: statMock,
    force: true,
  });
  assert.equal(execCalls, 3);

  // Missing binary on disk returns safe fallback immediately without spawning
  const missing = probeCuaDriverManifest('/nonexistent/path/to/cua-driver-v060-test');
  assert.deepEqual(missing, {
    binaryVersion: null,
    mcpInvocationArgs: ['mcp'],
    supportsLegacyMcpFlag: false,
    supportsPackedMcp: false,
  });

  // Legacy <= 0.76 CLI failing `manifest` returns safe fallback
  const legacyFallback = probeCuaDriverManifest('/fake/cua-driver-076', {
    execFileSyncFn: () => {
      throw new Error('unknown subcommand manifest');
    },
    statSyncFn: () => ({ isFile: () => true, mtimeMs: 1, size: 1 }),
  });
  assert.equal(legacyFallback.supportsLegacyMcpFlag, false);
  assert.equal(legacyFallback.supportsPackedMcp, false);

  // resolveCuaMcpArgs selection rules
  assert.deepEqual(resolveCuaMcpArgs('/fake/bin', { mode: 'legacy', manifest: m1 }), ['mcp', '--legacy-mcp']);
  assert.deepEqual(resolveCuaMcpArgs('/fake/bin', { mode: 'packed', manifest: m1 }), ['mcp']);
  assert.deepEqual(resolveCuaMcpArgs('/fake/bin', { mode: 'legacy', manifest: legacyFallback }), ['mcp']);
  assert.deepEqual(resolveCuaMcpArgs('/fake/bin', { mode: 'legacy', manifest: null }), ['mcp']);
  assert.equal(parseCuaDriverManifestJson('not-json').supportsLegacyMcpFlag, false);
});

test('2. CuaMcpBridge spawns --legacy-mcp on 0.77.1+, keeps [mcp] on mock/<=0.76, and getDriverStatus exposes extensions & capabilities', async () => {
  const spawnLog077 = [];
  const bridge077 = new CuaMcpBridge({
    binaryPath: '/fake/cua-driver-077',
    probeManifest: () => ({
      binaryVersion: '0.77.1',
      mcpInvocationArgs: ['mcp', '--legacy-mcp'],
      supportsLegacyMcpFlag: true,
      supportsPackedMcp: true,
    }),
    spawnFn: (bin, args) => {
      spawnLog077.push({ bin, args });
      return createFakeUpstream((msg, proc) => {
        if (msg.method === 'initialize') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { serverInfo: { name: 'cua-driver', version: '0.77.1' }, capabilities: {} },
            })}\n`,
          );
        }
      });
    },
    execFileFn: async (_bin, args) => {
      if (args[0] === 'extension' && args[1] === 'list') {
        return {
          stdout: JSON.stringify([
            {
              id: 'cua-perception',
              display_name: 'Cua Perception',
              description: 'Optional signed perception worker and target-specific model bundle.',
              installed: false,
              active_version: null,
              healthy: true,
              detail: 'not installed (healthy)',
            },
          ]),
          stderr: '',
        };
      }
      if (args[0] === 'manifest') {
        return { stdout: SAMPLE_077_MANIFEST, stderr: '' };
      }
      if (args[0] === 'channel') {
        return { stdout: JSON.stringify({ current_version: '0.77.1', selected_channel: 'stable' }), stderr: '' };
      }
      return { stdout: '{}', stderr: '' };
    },
  });

  try {
    await bridge077.ensureConnected();
    assert.deepEqual(spawnLog077[0].args, ['mcp', '--legacy-mcp']);

    const status077 = await bridge077.getDriverStatus();
    assert.equal(status077.available, true);
    assert.equal(status077.version, '0.77.1');
    assert.deepEqual(status077.capabilities, { packedMcp: true, legacyMcpFlag: true });
    assert.equal(status077.extensions.length, 1);
    assert.deepEqual(status077.extensions[0], {
      id: 'cua-perception',
      displayName: 'Cua Perception',
      description: 'Optional signed perception worker and target-specific model bundle.',
      installed: false,
      activeVersion: null,
      healthy: true,
      detail: 'not installed (healthy)',
    });
  } finally {
    bridge077.destroy();
  }

  // Mock spawnFn without probeManifest MUST default to ['mcp'] and gracefully tolerate <=0.76 CLI failures
  const spawnLogLegacy = [];
  const bridgeLegacy = new CuaMcpBridge({
    binaryPath: '/fake/cua-driver-076',
    spawnFn: (bin, args) => {
      spawnLogLegacy.push({ bin, args });
      return createFakeUpstream((msg, proc) => {
        if (msg.method === 'initialize') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { serverInfo: { name: 'cua-driver', version: '0.76.0' }, capabilities: {} },
            })}\n`,
          );
        }
      });
    },
    execFileFn: async (_bin, args) => {
      if (args[0] === 'extension' || args[0] === 'manifest') {
        const err = new Error('unknown subcommand');
        err.code = 2;
        throw err;
      }
      if (args[0] === 'channel') {
        return { stdout: JSON.stringify({ current_version: '0.76.0', selected_channel: 'stable' }), stderr: '' };
      }
      return { stdout: '{}', stderr: '' };
    },
  });

  try {
    await bridgeLegacy.ensureConnected();
    assert.deepEqual(spawnLogLegacy[0].args, ['mcp']);

    const statusLegacy = await bridgeLegacy.getDriverStatus();
    assert.equal(statusLegacy.available, true);
    assert.equal(statusLegacy.version, '0.76.0');
    assert.deepEqual(statusLegacy.extensions, []);
    assert.deepEqual(statusLegacy.capabilities, { packedMcp: false, legacyMcpFlag: false });
  } finally {
    bridgeLegacy.destroy();
  }

  // Missing binary returns safe empty extensions & capabilities
  const bridgeMissing = new CuaMcpBridge({ resolveBinary: () => null });
  const missingStatus = await bridgeMissing.getDriverStatus();
  assert.equal(missingStatus.available, false);
  assert.deepEqual(missingStatus.extensions, []);
  assert.deepEqual(missingStatus.capabilities, { packedMcp: false, legacyMcpFlag: false });
  assert.deepEqual(normalizeDriverExtensions(null), []);
  bridgeMissing.destroy();
});

test('3. M2/M3 profiles (4/5/36/48/18), settings persistence, Admin /api/settings + /api/driver/status & Viewer isolation', async () => {
  assert.deepEqual(PACKED_CORE_TOOLS, ['apps', 'computer', 'annotate_screen', 'wait_for_user_step']);
  assert.deepEqual(PACKED_BROWSER_TOOLS, ['apps', 'computer', 'browser', 'annotate_screen', 'wait_for_user_step']);
  assert.equal(DESKTOP_CORE_TOOLS.length, 36);
  assert.equal(DESKTOP_BROWSER_TOOLS.length, 48);
  assert.equal(MINIMAL_TOOLS.length, 18);
  assert.ok(DESKTOP_CORE_TOOLS.includes('parse_visual_regions'));
  assert.ok(DESKTOP_BROWSER_TOOLS.includes('parse_visual_regions'));

  assert.equal(normalizeProfile('packed'), 'packed');
  assert.equal(normalizeProfile('PACKED+BROWSER'), 'packed+browser');
  assert.equal(normalizeProfile('unknown'), 'desktop');
  assert.equal(isPackedProfile('packed'), true);
  assert.equal(isPackedProfile('packed+browser'), true);
  assert.equal(isPackedProfile('desktop'), false);

  assert.equal(isToolAllowed('apps', 'packed'), true);
  assert.equal(isToolAllowed('computer', 'packed'), true);
  assert.equal(isToolAllowed('browser', 'packed'), false);
  assert.equal(isToolAllowed('browser', 'packed+browser'), true);
  assert.equal(isToolAllowed('recording', 'packed'), false);
  assert.equal(createToolPolicy({ profile: 'packed', extraTools: 'recording' }).isAllowed('recording'), true);

  assert.equal(DEFAULT_SETTINGS.toolProfile, 'desktop');
  assert.equal(sanitizeSettings({ toolProfile: 'packed' }).toolProfile, 'packed');
  assert.equal(sanitizeSettings({ toolProfile: 'packed+browser' }).toolProfile, 'packed+browser');

  const dir = makeTempDir();
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  const mockUpstreamTools = [
    ...DESKTOP_CORE_TOOLS.filter((n) => n !== 'annotate_screen' && n !== 'wait_for_user_step'),
    ...DESKTOP_BROWSER_TOOLS.filter((n) => !DESKTOP_CORE_TOOLS.includes(n)),
    ...Array.from({ length: 17 }, (_, i) => `extra_legacy_${i + 1}`),
  ].map((name) => ({ name, description: `Legacy ${name}`, inputSchema: { type: 'object', properties: {} } }));

  const mockBridge = {
    getStatus: () => ({ binaryFound: true, binaryPath: '/fake/cua-driver', connected: true }),
    listTools: async () => mockUpstreamTools,
    getDriverStatus: async () => ({
      available: true,
      version: '0.77.1',
      update: null,
      channel: { current_version: '0.77.1', selected_channel: 'stable' },
      permissions: { accessibility: true, screen_recording: true },
      config: { cursor: { style: 'signature_arc' } },
      themes: [],
      extensions: [
        {
          id: 'cua-perception',
          displayName: 'Cua Perception',
          description: 'Optional signed perception worker.',
          installed: false,
          activeVersion: null,
          healthy: true,
          detail: 'not installed (healthy)',
        },
      ],
      capabilities: { packedMcp: true, legacyMcpFlag: true },
    }),
    runCli: async () => ({ stdout: 'cua-driver 0.77.1', stderr: '', exitCode: 0 }),
    destroy: () => {},
  };
  const mockDiscovery = {
    getSnapshot: async () => ({
      windows: [],
      displays: [],
      displaysKnown: true,
      sessions: [],
      permissions: { accessibility: true, screenRecording: true },
    }),
    invalidate: () => {},
    invalidateWindows: () => {},
  };

  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm-060',
    viewerToken: 'vwr-060',
    settingsStore,
    bridge: mockBridge,
    discovery: mockDiscovery,
    enablePipManager: false,
    enableAutoUpdateCheck: false,
    enableWatchdog: false,
    disableHostPreload: true,
  });

  try {
    // Admin /api/settings returns packed + packed+browser profileSets & full 65 toolsCatalog
    const admSet = await fetch(`${srv.origin}/api/settings`, {
      headers: { 'X-Sidecar-Token': 'adm-060' },
    }).then((r) => r.json());
    assert.deepEqual(admSet.profileSets.packed, [...PACKED_CORE_TOOLS]);
    assert.deepEqual(admSet.profileSets['packed+browser'], [...PACKED_BROWSER_TOOLS]);
    assert.equal(admSet.profileSets.desktop.length, 36);
    assert.equal(admSet.profileSets['desktop+browser'].length, 48);
    assert.equal(admSet.toolsCatalog.length, 65);
    assert.ok(Array.isArray(admSet.packedCatalog) && admSet.packedCatalog.some((t) => t.name === 'computer'));

    // Switching to packed updates /api/diagnostics enabledCount cleanly to 4 (and 5 for packed+browser)
    settingsStore.update({ toolProfile: 'packed' });
    const diagPacked = await fetch(`${srv.origin}/api/diagnostics`, {
      headers: { 'X-Sidecar-Token': 'adm-060' },
    }).then((r) => r.json());
    assert.equal(diagPacked.policySummary.profile, 'packed');
    assert.equal(diagPacked.policySummary.enabledCount, 4);
    assert.equal(diagPacked.policySummary.totalCount, 6);

    settingsStore.update({ toolProfile: 'packed+browser' });
    const diagPackedBrowser = await fetch(`${srv.origin}/api/diagnostics`, {
      headers: { 'X-Sidecar-Token': 'adm-060' },
    }).then((r) => r.json());
    assert.equal(diagPackedBrowser.policySummary.profile, 'packed+browser');
    assert.equal(diagPackedBrowser.policySummary.enabledCount, 5);
    assert.equal(diagPackedBrowser.policySummary.totalCount, 6);

    // Admin /api/driver/status exposes extensions & capabilities
    const drv = await fetch(`${srv.origin}/api/driver/status`, {
      headers: { 'X-Sidecar-Token': 'adm-060' },
    }).then((r) => r.json());
    assert.equal(drv.ok, true);
    assert.deepEqual(drv.capabilities, { packedMcp: true, legacyMcpFlag: true });
    assert.equal(drv.extensions[0].id, 'cua-perception');

    // Viewer strictly isolated on /api/settings & /api/driver/status
    const vwrSet = await fetch(`${srv.origin}/api/settings`, {
      headers: { 'X-Sidecar-Token': 'vwr-060' },
    }).then((r) => r.json());
    assert.equal('toolProfile' in vwrSet.settings, false);
    assert.equal('profileSets' in vwrSet, false);
    assert.equal('packedCatalog' in vwrSet, false);
    assert.equal('toolsCatalog' in vwrSet, false);

    const vwrDrv = await fetch(`${srv.origin}/api/driver/status`, {
      headers: { 'X-Sidecar-Token': 'vwr-060' },
    });
    assert.equal(vwrDrv.status, 403);
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('4. MCP proxy hot-switches desktop <-> packed (restarting upstream with new argv + list_changed) and degrades cleanly on <=0.76', async () => {
  const dir = makeTempDir();
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  const spawnArgsHistory = [];

  const h = createProxyHarness({
    binaryPath: '/fake/cua-driver-077',
    settingsStore,
    probeManifest: () => ({
      binaryVersion: '0.77.1',
      mcpInvocationArgs: ['mcp', '--legacy-mcp'],
      supportsLegacyMcpFlag: true,
      supportsPackedMcp: true,
    }),
    spawnFn: (_bin, args) => {
      spawnArgsHistory.push([...args]);
      const isLegacy = args.includes('--legacy-mcp');
      return createFakeUpstream((msg, proc) => {
        if (msg.method === 'initialize') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                protocolVersion: '2024-11-05',
                capabilities: { tools: {} },
                serverInfo: { name: 'cua-driver', version: '0.77.1' },
              },
            })}\n`,
          );
        } else if (msg.method === 'tools/list') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { tools: isLegacy ? SAMPLE_LEGACY_TOOLS : SAMPLE_PACKED_TOOLS },
            })}\n`,
          );
        }
      });
    },
  });

  try {
    await h.send('initialize', { protocolVersion: '2024-11-05' });
    const list1 = await h.send('tools/list');
    assert.deepEqual(spawnArgsHistory[0], ['mcp', '--legacy-mcp']);
    assert.ok(list1.result.tools.some((t) => t.name === 'parse_visual_regions'));
    assert.equal(list1.result.tools.some((t) => t.name === 'apps'), false);

    // Hot-switch desktop -> packed
    settingsStore.update({ toolProfile: 'packed' });
    h.proxy.syncSettings();
    assert.equal(
      h.notifications.some((n) => n.method === 'notifications/tools/list_changed'),
      true,
      'switching desktop -> packed must emit notifications/tools/list_changed',
    );
    const list2 = await h.send('tools/list');
    assert.deepEqual(spawnArgsHistory[1], ['mcp']);
    assert.deepEqual(
      list2.result.tools.map((t) => t.name),
      ['apps', 'computer', 'annotate_screen', 'wait_for_user_step'],
    );
    // Verify conversation_id augmented onto apps & computer schemas
    const appsSchema = list2.result.tools.find((t) => t.name === 'apps').inputSchema;
    const compSchema = list2.result.tools.find((t) => t.name === 'computer').inputSchema;
    assert.ok('conversation_id' in appsSchema.properties);
    assert.ok('conversation_id' in compSchema.properties);

    // Hot-switch packed -> desktop
    const prevNotifCount = h.notifications.length;
    settingsStore.update({ toolProfile: 'desktop' });
    h.proxy.syncSettings();
    assert.equal(h.notifications.length, prevNotifCount + 1);
    const list3 = await h.send('tools/list');
    assert.deepEqual(spawnArgsHistory[2], ['mcp', '--legacy-mcp']);
    assert.ok(list3.result.tools.some((t) => t.name === 'list_windows'));
    assert.equal(list3.result.tools.some((t) => t.name === 'apps'), false);
  } finally {
    h.proxy.close();
    rmSync(dir, { recursive: true, force: true });
  }

  // Graceful downgrade on <= 0.76: persists across upstream exit -> auto-reinit respawn AND notifies on custom path switch
  const legacyCalls = [];
  let activeLegacyProc = null;
  const hOld = createProxyHarness({
    profile: 'packed+browser',
    binaryPath: '/fake/cua-driver-076',
    probeManifest: () => ({
      binaryVersion: '0.76.0',
      mcpInvocationArgs: ['mcp'],
      supportsLegacyMcpFlag: false,
      supportsPackedMcp: false,
    }),
    spawnFn: () => {
      activeLegacyProc = createFakeUpstream((msg, proc) => {
        if (msg.method === 'initialize') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                protocolVersion: '2024-11-05',
                capabilities: { tools: {} },
                instructions: 'Base.',
                serverInfo: { name: 'cua-driver', version: '0.76.0' },
              },
            })}\n`,
          );
        } else if (msg.method === 'tools/list') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { tools: SAMPLE_LEGACY_TOOLS },
            })}\n`,
          );
        } else if (msg.method === 'tools/call') {
          legacyCalls.push(msg.params);
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { structuredContent: { ok: true, callNum: legacyCalls.length } },
            })}\n`,
          );
        }
      });
      return activeLegacyProc;
    },
  });

  try {
    const initOld = await hOld.send('initialize', { protocolVersion: '2024-11-05' });
    // Downgraded <=0.76 receives legacy PREVIEW_HINT (not packed hint)
    assert.match(initOld.result.instructions, /get_window_state/);
    const downgradedList = await hOld.send('tools/list');
    const names = downgradedList.result.tools.map((t) => t.name);
    assert.ok(names.includes('list_windows'));
    assert.ok(names.includes('browser_navigate'), 'packed+browser must downgrade to desktop+browser');
    assert.equal(names.includes('install_ffmpeg'), false);
    assert.match(hOld.getStderr(), /\[FALLBACK-FIRED\]/);

    // Call #1 before crash succeeds
    const call1 = await hOld.send('tools/call', { name: 'list_windows', arguments: {} });
    assert.equal(call1.result.structuredContent.ok, true);

    // Simulate upstream crash/exit -> automatic respawn -> calls #2 AND #3 MUST remain allowed!
    activeLegacyProc.emit('exit', 1, null);
    const call2 = await hOld.send('tools/call', { name: 'list_windows', arguments: {} });
    assert.equal(call2.result.structuredContent.ok, true, 'call #2 after respawn must succeed');
    const call3 = await hOld.send('tools/call', { name: 'list_windows', arguments: {} });
    assert.equal(call3.result.structuredContent.ok, true, 'call #3 after respawn must remain allowed (no reset)');
    assert.equal(legacyCalls.length, 3);
  } finally {
    hOld.proxy.close();
  }

  // Also verify downgrade persists across crash/respawn when probeManifest is NOT injected (tools/list fallback path)
  let activeNoProbeProc = null;
  const hOldNoProbe = createProxyHarness({
    profile: 'packed',
    binaryPath: '/fake/cua-driver-076-noprobe',
    spawnFn: () => {
      activeNoProbeProc = createFakeUpstream((msg, proc) => {
        if (msg.method === 'initialize') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'cua-driver', version: '0.76.0' } },
            })}\n`,
          );
        } else if (msg.method === 'tools/list') {
          proc.stdout.write(
            `${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: SAMPLE_LEGACY_TOOLS } })}\n`,
          );
        } else if (msg.method === 'tools/call') {
          proc.stdout.write(
            `${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { structuredContent: { ok: true } } })}\n`,
          );
        }
      });
      return activeNoProbeProc;
    },
  });
  try {
    await hOldNoProbe.send('initialize', { protocolVersion: '2024-11-05' });
    await hOldNoProbe.send('tools/list');
    assert.equal((await hOldNoProbe.send('tools/call', { name: 'list_windows', arguments: {} })).result.structuredContent.ok, true);
    activeNoProbeProc.emit('exit', 1, null);
    assert.equal((await hOldNoProbe.send('tools/call', { name: 'list_windows', arguments: {} })).result.structuredContent.ok, true);
    assert.equal((await hOldNoProbe.send('tools/call', { name: 'list_windows', arguments: {} })).result.structuredContent.ok, true);
  } finally {
    hOldNoProbe.proxy.close();
  }

  // Custom binary path change between <=0.76 and 0.77.1+ while in packed profile flips downgrade and emits list_changed once
  const dirPathSwitch = makeTempDir();
  const pathStore = createSettingsStore({ filePath: join(dirPathSwitch, 'settings.json') });
  pathStore.update({ toolProfile: 'packed', customDriverPath: '/fake/cua-driver-076' });
  const hPathSwitch = createProxyHarness({
    settingsStore: pathStore,
    resolveBinary: ({ customPath }) => customPath || '/fake/cua-driver-076',
    probeManifest: (bin) =>
      bin.includes('077')
        ? { binaryVersion: '0.77.1', mcpInvocationArgs: ['mcp', '--legacy-mcp'], supportsLegacyMcpFlag: true, supportsPackedMcp: true }
        : { binaryVersion: '0.76.0', mcpInvocationArgs: ['mcp'], supportsLegacyMcpFlag: false, supportsPackedMcp: false },
    spawnFn: (bin) =>
      createFakeUpstream((msg, proc) => {
        if (msg.method === 'initialize') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'cua-driver', version: bin.includes('077') ? '0.77.1' : '0.76.0' } },
            })}\n`,
          );
        } else if (msg.method === 'tools/list') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { tools: bin.includes('077') ? SAMPLE_PACKED_TOOLS : SAMPLE_LEGACY_TOOLS },
            })}\n`,
          );
        }
      }),
  });
  try {
    await hPathSwitch.send('initialize', { protocolVersion: '2024-11-05' });
    const beforeSwitch = await hPathSwitch.send('tools/list');
    assert.ok(beforeSwitch.result.tools.some((t) => t.name === 'list_windows'));

    const notifBefore = hPathSwitch.notifications.filter((n) => n.method === 'notifications/tools/list_changed').length;
    pathStore.update({ customDriverPath: '/fake/cua-driver-077' });
    hPathSwitch.proxy.syncSettings();
    const notifAfterUp = hPathSwitch.notifications.filter((n) => n.method === 'notifications/tools/list_changed').length;
    assert.equal(notifAfterUp, notifBefore + 1, 'upgrading binary 0.76 -> 0.77 in packed mode must emit list_changed once');
    const afterUp = await hPathSwitch.send('tools/list');
    assert.deepEqual(afterUp.result.tools.map((t) => t.name), ['apps', 'computer', 'annotate_screen', 'wait_for_user_step']);

    pathStore.update({ customDriverPath: '/fake/cua-driver-076' });
    hPathSwitch.proxy.syncSettings();
    const notifAfterDown = hPathSwitch.notifications.filter((n) => n.method === 'notifications/tools/list_changed').length;
    assert.equal(notifAfterDown, notifAfterUp + 1, 'downgrading binary 0.77 -> 0.76 in packed mode must emit list_changed once');
    const afterDown = await hPathSwitch.send('tools/list');
    assert.ok(afterDown.result.tools.some((t) => t.name === 'list_windows'));
  } finally {
    hPathSwitch.proxy.close();
    rmSync(dirPathSwitch, { recursive: true, force: true });
  }
});

test('5. Packed apps+computer+browser: strict conversation_id stripping, target tracking, cursor extraction, stop->end & guardrails', async () => {
  const upstreamToolCalls = [];
  const activities = [];
  const preflights = [];

  const h = createProxyHarness({
    profile: 'packed+browser',
    binaryPath: '/fake/cua-driver-077',
    onToolActivity: (ev) => activities.push(ev),
    onPreflight: async (payload) => {
      preflights.push(payload);
      return { reachable: true, allow: true };
    },
    spawnFn: () =>
      createFakeUpstream((msg, proc) => {
        if (msg.method === 'initialize') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                protocolVersion: '2024-11-05',
                capabilities: { tools: {} },
                serverInfo: { name: 'cua-driver', version: '0.77.1' },
              },
            })}\n`,
          );
        } else if (msg.method === 'tools/call') {
          // Enforce cua-driver 0.77.1 `additionalProperties: false`!
          const args = msg.params?.arguments || {};
          assert.equal('conversation_id' in args, false, 'conversation_id MUST be stripped before upstream');
          assert.equal('_conversation_id' in args, false, '_conversation_id MUST be stripped before upstream');
          assert.equal('session' in args, false, 'top-level session MUST be stripped on packed tools before upstream');
          upstreamToolCalls.push(msg.params);

          if (msg.params.name === 'apps' && args.select === 5001) {
            proc.stdout.write(
              `${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: {
                  content: [{ type: 'text', text: 'Selected Calculator (pid 5001). Observe it with computer({}).' }],
                  isError: false,
                },
              })}\n`,
            );
            return;
          }
          if (msg.params.name === 'apps' && args.select === 6001) {
            proc.stdout.write(
              `${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: {
                  content: [{ type: 'text', text: 'Selected 1Password (pid 6001). Observe it with computer({}).' }],
                  isError: false,
                },
              })}\n`,
            );
            return;
          }
          if (msg.params.name === 'computer' && args.stop === true) {
            proc.stdout.write(
              `${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: {
                  content: [{ type: 'text', text: 'Stopped. No actions sent.' }],
                  isError: false,
                },
              })}\n`,
            );
            return;
          }
          if (msg.params.name === 'computer') {
            proc.stdout.write(
              `${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: {
                  _meta: { 'ai.cua/live': { window: 9001 } },
                  content: [{ type: 'text', text: 'Current view 1 · window 9001. window_id=9001 pid=5001' }],
                  isError: false,
                },
              })}\n`,
            );
            return;
          }
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { content: [{ type: 'text', text: 'ok' }], isError: false },
            })}\n`,
          );
        }
      }),
  });

  try {
    const initPacked = await h.send('initialize', { protocolVersion: '2024-11-05' });
    // Packed initialize instructions must be packed-aware and never tell agents to pass get_window_state / run_steps / AXButton
    assert.match(initPacked.result.instructions, /`apps`/);
    assert.match(initPacked.result.instructions, /`computer`/);
    assert.match(initPacked.result.instructions, /`conversation_id`/);
    assert.doesNotMatch(initPacked.result.instructions, /get_window_state|run_steps|AXButton/);

    // 1. Read-only apps({}) and apps({ select }) MUST NOT invoke preflight; top-level session is stripped upstream but visible to PiP
    await h.send('tools/call', { name: 'apps', arguments: { conversation_id: 'conv-packed-1', session: 'cached-sess-1' } });
    assert.equal(activities[0].session, 'cached-sess-1', 'PiP activity still receives session before upstream strip');
    await h.send('tools/call', {
      name: 'apps',
      arguments: { select: 5001, conversation_id: 'conv-packed-1', session: 'cached-sess-1' },
    });
    // 2. Read-only computer({}) MUST NOT invoke preflight, and learns windowId=9001
    await h.send('tools/call', {
      name: 'computer',
      arguments: { conversation_id: 'conv-packed-1' },
    });
    // 3. Read-only browser({ action: 'get_browser_state' }) MUST NOT invoke preflight
    await h.send('tools/call', {
      name: 'browser',
      arguments: { action: 'get_browser_state', arguments: {}, conversation_id: 'conv-packed-1' },
    });
    assert.equal(preflights.length, 0, 'read-only packed calls must remain non-blocking');

    // 4. Mutating computer({ view, actions }) enters preflight with tracked pid/app/windowId and emits cursor steps
    await h.send('tools/call', {
      name: 'computer',
      arguments: {
        view: 1,
        actions: [
          { click: { point: [120, 240] } },
          { drag: [10, 20, 300, 400] },
          { scroll: { x: 50, y: 60, direction: 'down', amount: 3 } },
          { type: { point: [80, 90], value: 'super-secret-password' } },
        ],
        conversation_id: 'conv-packed-1',
      },
    });
    assert.equal(preflights.length, 1);
    assert.equal(preflights[0].tool, 'computer');
    assert.equal(preflights[0].pid, 5001);
    assert.equal(preflights[0].windowId, 9001);
    assert.equal(preflights[0].app, 'Calculator');
    assert.equal(preflights[0].conversationId, 'conv-packed-1');

    const compStart = activities.find(
      (ev) => ev.tool === 'computer' && ev.phase === 'start' && Array.isArray(ev.cursorSteps),
    );
    assert.ok(compStart, 'computer with actions must emit cursorSteps');
    assert.equal(compStart.pid, 5001);
    assert.equal(compStart.windowId, 9001);
    assert.equal(compStart.app, 'Calculator');
    assert.equal(compStart.cursorSteps.length, 4);
    assert.deepEqual(
      { x: compStart.cursorSteps[0].x, y: compStart.cursorSteps[0].y, action: compStart.cursorSteps[0].action },
      { x: 120, y: 240, action: 'click' },
    );
    assert.deepEqual(
      {
        fromX: compStart.cursorSteps[1].fromX,
        fromY: compStart.cursorSteps[1].fromY,
        x: compStart.cursorSteps[1].x,
        y: compStart.cursorSteps[1].y,
        action: compStart.cursorSteps[1].action,
      },
      { fromX: 10, fromY: 20, x: 300, y: 400, action: 'drag' },
    );
    assert.deepEqual(
      { x: compStart.cursorSteps[2].x, y: compStart.cursorSteps[2].y, action: compStart.cursorSteps[2].action },
      { x: 50, y: 60, action: 'scroll' },
    );
    // Privacy invariant: typed text redacted to <INPUT_TEXT>
    assert.equal(JSON.stringify(compStart.stepSpec).includes('super-secret-password'), false);
    assert.equal(compStart.stepSpec.actions[3].type.value, INPUT_TEXT_PLACEHOLDER);

    // 5. Mutating browser({ action: 'browser_click' }) enters preflight
    await h.send('tools/call', {
      name: 'browser',
      arguments: { action: 'browser_click', arguments: { target_id: 't1', tab_id: 'tab1' }, conversation_id: 'conv-packed-1' },
    });
    assert.equal(preflights.length, 2);
    assert.equal(preflights[1].tool, 'browser');

    // 6. computer({ stop: true }) emits phase: 'end', ended: true (and NO trailing finish!)
    const beforeStopLen = activities.length;
    await h.send('tools/call', {
      name: 'computer',
      arguments: { stop: true, conversation_id: 'conv-packed-1' },
    });
    const stopEvents = activities.slice(beforeStopLen);
    assert.equal(stopEvents.length, 1);
    assert.equal(stopEvents[0].phase, 'end');
    assert.equal(stopEvents[0].ended, true);
    assert.equal(stopEvents[0].pid, 5001);
    assert.equal(stopEvents[0].windowId, 9001);

    // 7. Select protected app 1Password -> mutating computer call passes tracked app='1Password' to preflight
    await h.send('tools/call', { name: 'apps', arguments: { select: 6001, conversation_id: 'conv-packed-2' } });
    await h.send('tools/call', {
      name: 'computer',
      arguments: { view: 2, actions: [{ click: { point: [40, 40] } }], conversation_id: 'conv-packed-2' },
    });
    assert.equal(preflights.at(-1).app, '1Password');
    assert.equal(preflights.at(-1).pid, 6001);
  } finally {
    h.proxy.close();
  }

  // 8. Fail-closed guardrail checks when Sidecar is unreachable
  const offlineUpstreamCalls = [];
  const hOffline = createProxyHarness({
    profile: 'packed',
    binaryPath: '/fake/cua-driver-077',
    spawnFn: () =>
      createFakeUpstream((msg, proc) => {
        if (msg.method === 'initialize') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'cua-driver', version: '0.77.1' } },
            })}\n`,
          );
        } else if (msg.method === 'tools/call') {
          offlineUpstreamCalls.push(msg.params);
          if (msg.params.name === 'apps' && msg.params.arguments?.select === 7001) {
            proc.stdout.write(
              `${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: { content: [{ type: 'text', text: 'Selected 1Password (pid 7001).' }], isError: false },
              })}\n`,
            );
            return;
          }
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { content: [{ type: 'text', text: 'ok' }], isError: false },
            })}\n`,
          );
        }
      }),
  });

  try {
    await hOffline.send('initialize', { protocolVersion: '2024-11-05' });

    // apps({ launch: '1Password' }) fails closed!
    const blockedLaunch = await hOffline.send('tools/call', {
      name: 'apps',
      arguments: { launch: '1Password', conversation_id: 'c1' },
    });
    assert.equal(blockedLaunch.result.isError, true);
    assert.equal(blockedLaunch.result.structuredContent.code, 'GUARDRAIL_SIDECAR_UNAVAILABLE');

    // Read-only select + observe on 1Password succeeds (non-blocking)
    await hOffline.send('tools/call', { name: 'apps', arguments: { select: 7001 } });
    const readObs = await hOffline.send('tools/call', { name: 'computer', arguments: {} });
    assert.equal(readObs.result.isError, false);

    // Mutating computer action on tracked 1Password fails closed!
    const blockedWrite = await hOffline.send('tools/call', {
      name: 'computer',
      arguments: { view: 1, actions: [{ click: { point: [20, 20] } }] },
    });
    assert.equal(blockedWrite.result.isError, true);
    assert.equal(blockedWrite.result.structuredContent.code, 'GUARDRAIL_SIDECAR_UNAVAILABLE');
    assert.equal(offlineUpstreamCalls.length, 2, 'blocked mutating calls must never reach upstream');
  } finally {
    hOffline.proxy.close();
  }
});

test('6. Unit checks: coop classification, runtime-bridge packed helpers & 0.6.0 backend/manifest version lockstep', () => {
  // isWriteOrInteractiveTool
  assert.equal(isWriteOrInteractiveTool('apps', {}), false);
  assert.equal(isWriteOrInteractiveTool('apps', { select: 123 }), false);
  assert.equal(isWriteOrInteractiveTool('apps', { launch: 'Calculator' }), true);
  assert.equal(isWriteOrInteractiveTool('computer', {}), false);
  assert.equal(isWriteOrInteractiveTool('computer', { stop: true }), false);
  assert.equal(isWriteOrInteractiveTool('computer', { actions: [] }), false);
  assert.equal(isWriteOrInteractiveTool('computer', { actions: [{ click: { row: 1 } }] }), true);
  assert.equal(isWriteOrInteractiveTool('browser', { action: 'get_browser_state' }), false);
  assert.equal(isWriteOrInteractiveTool('browser', { action: 'browser_click', arguments: {} }), true);

  // classifyGuardrailAction for packed tools
  assert.equal(classifyGuardrailAction({ tool: 'apps', args: { select: 1 }, app: '1Password' }).highRisk, false);
  assert.equal(classifyGuardrailAction({ tool: 'apps', args: { launch: '1Password' } }).category, 'protected_app');
  assert.equal(classifyGuardrailAction({ tool: 'computer', args: {}, app: '1Password' }).highRisk, false);
  assert.equal(
    classifyGuardrailAction({ tool: 'computer', args: { actions: [{ click: { row: 0 } }] }, app: '1Password' }).category,
    'protected_app',
  );
  // Localized zh-CN macOS protected app names also match cleanly
  assert.equal(
    classifyGuardrailAction({ tool: 'computer', args: { actions: [{ click: { row: 0 } }] }, app: '系统设置' }).category,
    'protected_app',
  );
  assert.equal(
    classifyGuardrailAction({ tool: 'apps', args: { launch: '钥匙串访问' } }).category,
    'protected_app',
  );
  assert.equal(
    classifyGuardrailAction({ tool: 'computer', args: { actions: [{ key: 'cmd+q' }] }, app: 'Calculator' }).category,
    'destructive_hotkey',
  );

  // formatActionBubbleLabel
  assert.equal(formatActionBubbleLabel('apps', { launch: 'Notes' }), 'Launch: Notes');
  assert.equal(formatActionBubbleLabel('computer', { stop: true }), 'Stop session');
  assert.equal(formatActionBubbleLabel('computer', { actions: [{ drag: [1, 2, 3, 4] }] }), 'Drag');
  assert.equal(formatActionBubbleLabel('browser', { action: 'browser_click', arguments: { name: 'Go' } }), 'Click: Go');

  // Cursor & step helpers
  const hint = extractCursorHintFromToolArgs('computer', { actions: [{ scroll: { x: 11, y: 22, direction: 'up', amount: 2 } }] });
  assert.deepEqual(hint, { coordSpace: 'window', x: 11, y: 22, fromX: null, fromY: null, action: 'scroll', button: 'left' });
  const steps = extractCursorStepsFromToolArgs('computer', { actions: [{ right_click: { point: [7, 8] } }] });
  assert.equal(steps[0].button, 'right');
  const redactedBrowser = sanitizeStepSpec('browser', { action: 'browser_type', arguments: { text: 'my-secret' } });
  assert.equal(redactedBrowser.args.arguments.text, INPUT_TEXT_PLACEHOLDER);
  const stopAct = extractActivityFromToolCall('computer', { stop: true }, { resolvePackedTarget: () => ({ pid: 88, windowId: 99, app: 'Notes' }) });
  assert.equal(stopAct.phase, 'end');
  assert.equal(stopAct.pid, 88);

  // Coop coordinator smoke: read-only computer({}) does not trigger mainDisplayActionActive
  const coop = createCoopCoordinator({});
  assert.equal(coop.getState().mainDisplayActionActive, false);
  coop.destroy();

  // Backend/manifest version lockstep across all 4 backend files
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
  const manifest = JSON.parse(readFileSync(join(REPO_ROOT, 'plugin.json'), 'utf8'));
  const constantsSrc = readFileSync(join(REPO_ROOT, 'src/shared/constants.mjs'), 'utf8');
  const clientScriptSrc = readFileSync(join(REPO_ROOT, 'src/cdp/client-script.mjs'), 'utf8');
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.equal(manifest.version, pkg.version);
  assert.equal(PLUGIN_VERSION, pkg.version);
  assert.ok(constantsSrc.includes(`'${pkg.version}'`));
  assert.ok(clientScriptSrc.includes(`'${pkg.version}'`));
});

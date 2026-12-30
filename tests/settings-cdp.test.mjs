import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import vm from 'node:vm';
import {
  HOST_SCRIPT_REV,
  buildContentBoundsProbeScript,
  buildHostClientScript,
  buildOpenAuxPaneScript,
} from '../src/cdp/client-script.mjs';
import {
  createHostSidebarInjector,
  extractConversationIdFromUrl,
  isHubTarget,
  readCdpPort,
} from '../src/cdp/injector.mjs';
import { createMcpFilterProxy } from '../src/mcp/proxy.mjs';
import {
  DEFAULT_SETTINGS,
  createSettingsStore,
  detectAntigravityHostLanguage,
  sanitizeSettings,
} from '../src/shared/settings.mjs';
import { isAllowedOrigin } from '../src/sidecar/auth.mjs';
import { createLivePaneServer } from '../src/sidecar/server.mjs';

test('settings store persists atomically, sanitizes bounds, and resolves extra/disable conflicts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-cu-set-'));
  try {
    const filePath = join(dir, 'settings.json');
    const store = createSettingsStore({ filePath });
    assert.deepEqual(store.get(), {
      ...DEFAULT_SETTINGS,
      extraTools: [],
      disableTools: [],
    });

    const updated = store.update({
      toolProfile: 'minimal',
      extraTools: ['click', 'bad tool!', 'browser_click'],
      disableTools: ['browser_click', 'kill_app'],
      defaultFps: 99,
      jpegQuality: 10,
      compactDimension: 100,
      expandedDimension: 99999,
      virtualDisplayWidth: 1440,
      virtualDisplayHeight: 900,
      virtualDisplayName: 'My Screen',
      leftSidebarEntry: false,
    });

    assert.equal(updated.toolProfile, 'minimal');
    assert.deepEqual(updated.extraTools, ['click']); // browser_click removed because also in disableTools
    assert.deepEqual(updated.disableTools, ['browser_click', 'kill_app']);
    assert.equal(updated.defaultFps, 60);
    assert.equal(updated.jpegQuality, 40);
    assert.equal(updated.compactDimension, 240);
    assert.equal(updated.expandedDimension, 2560);
    assert.equal(updated.leftSidebarEntry, false);

    // Second independent store reads the same file cleanly
    const reader = createSettingsStore({ filePath });
    assert.equal(reader.get().toolProfile, 'minimal');
    assert.equal(reader.get().virtualDisplayName, 'My Screen');

    const reset = store.reset();
    assert.equal(reset.toolProfile, 'desktop');
    assert.equal(reset.leftSidebarEntry, true);

    const sanitizedInvalid = sanitizeSettings({ toolProfile: 'bogus', streamFormat: 'bmp' });
    assert.equal(sanitizedInvalid.toolProfile, 'desktop');
    assert.equal(sanitizedInvalid.streamFormat, 'jpeg');

    // Schema v1/v2 legacy defaultFps migrates cleanly to v3 'auto', while explicit custom choices are preserved
    const migratedV1 = sanitizeSettings({ schemaVersion: 1, defaultFps: 3 });
    assert.equal(migratedV1.schemaVersion, 3);
    assert.equal(migratedV1.defaultFps, 'auto');
    const migratedV2 = sanitizeSettings({ schemaVersion: 2, defaultFps: 30 });
    assert.equal(migratedV2.defaultFps, 'auto');
    const preservedCustom = sanitizeSettings({ schemaVersion: 2, defaultFps: 6 });
    assert.equal(preservedCustom.defaultFps, 6);
    assert.equal(sanitizeSettings({ defaultFps: 'auto' }).defaultFps, 'auto');
    assert.equal(sanitizeSettings({ defaultFps: 0 }).defaultFps, 'auto');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP proxy hot-reloads tool profile changes from shared settingsStore without restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-cu-proxy-set-'));
  const filePath = join(dir, 'settings.json');
  const settingsStore = createSettingsStore({ filePath });

  const clientIn = new PassThrough();
  const clientOut = new PassThrough();
  const clientErr = new PassThrough();

  const proxy = createMcpFilterProxy({
    settingsStore,
    env: {},
    binaryPath: '/fake/cua-driver',
    inStream: clientIn,
    outStream: clientOut,
    errStream: clientErr,
    spawnFn: () => {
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
          const msg = JSON.parse(line);
          if (msg.method === 'initialize') {
            proc.stdout.write(
              `${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: { serverInfo: { name: 'cua-driver', version: '0.73.0' }, capabilities: { tools: {} } },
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
                    { name: 'click' },
                    { name: 'invoke_menu' },
                    { name: 'browser_cdp' },
                  ],
                },
              })}\n`,
            );
          }
        }
      });
      return proc;
    },
  });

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
        waiters.get(msg.id)(msg);
        waiters.delete(msg.id);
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
    const list1 = await send('tools/list');
    assert.deepEqual(
      list1.result.tools.map((t) => t.name),
      ['list_windows', 'click', 'invoke_menu', 'annotate_screen', 'wait_for_user_step'],
    );

    // Mutate settings on disk to enable `browser_cdp` via extraTools
    settingsStore.update({ extraTools: ['browser_cdp'] });
    const list2 = await send('tools/list');
    assert.deepEqual(
      list2.result.tools.map((t) => t.name),
      ['list_windows', 'click', 'invoke_menu', 'browser_cdp', 'annotate_screen', 'wait_for_user_step'],
    );

    // Switch to minimal profile -> strips invoke_menu and browser_cdp
    settingsStore.update({ toolProfile: 'minimal', extraTools: [] });
    const list3 = await send('tools/list');
    assert.deepEqual(
      list3.result.tools.map((t) => t.name),
      ['list_windows', 'click', 'annotate_screen', 'wait_for_user_step'],
    );
  } finally {
    proxy.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('isAllowedOrigin accepts own Antigravity plugin:// origin and rejects foreign plugin/web origins', () => {
  assert.equal(isAllowedOrigin('plugin://agy-computer-use--live_pane-54267'), true);
  assert.equal(isAllowedOrigin('vscode-webview://abc123'), true);
  assert.equal(isAllowedOrigin('http://127.0.0.1:47321'), true);
  assert.equal(isAllowedOrigin('plugin://other-plugin--pane-12345'), false);
  assert.equal(isAllowedOrigin('https://evil.example'), false);
});

test('Sidecar exposes /settings, /api/settings, /api/diagnostics, /api/telemetry, and CDP open-settings with strict scopes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-cu-srv-set-'));
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  let cdpEnabled = true;
  let cdpOpened = 0;
  let telemetryState = 'enabled';

  const mockInjector = {
    start() {},
    async stop() {},
    async setEnabled(v) {
      cdpEnabled = Boolean(v);
      return this.getStatus();
    },
    async openSettingsInHost() {
      cdpOpened += 1;
      return { opened: cdpEnabled };
    },
    getStatus() {
      return { enabled: cdpEnabled, mounted: cdpEnabled, cdpPort: 50011, lastError: '' };
    },
  };

  const mockBridge = {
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
      return [
        {
          name: 'list_windows',
          description: 'List visible desktop windows.\n\nReturns PIDs, titles, and frames.',
          inputSchema: {
            type: 'object',
            required: ['scope'],
            properties: {
              scope: { type: 'string', enum: ['all', 'visible'], description: 'Window scope filter' },
              pid: { type: 'integer', description: 'Optional process ID' },
            },
          },
        },
        { name: 'browser_click', description: 'Click an element in browser.', inputSchema: {} },
      ];
    },
    async runCli(args) {
      if (args[0] === 'telemetry' && args[1] === 'status') {
        return { stdout: `telemetry is ${telemetryState}`, stderr: '' };
      }
      if (args[0] === 'telemetry' && args[1] === 'disable') {
        telemetryState = 'disabled';
        return { stdout: 'disabled', stderr: '' };
      }
      if (args[0] === '--version') return { stdout: 'cua-driver 0.73.0', stderr: '' };
      return { stdout: '', stderr: '' };
    },
    async callTool(name) {
      if (name === 'list_windows') return { structuredContent: { windows: [] } };
      if (name === 'agent_display') return { structuredContent: { displays: [] } };
      if (name === 'list_sessions') return { structuredContent: { sessions: [] } };
      if (name === 'check_permissions') return { structuredContent: { accessibility: true, screen_recording: true } };
      return { structuredContent: {} };
    },
    destroy() {},
  };

  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'admin-tok',
    viewerToken: 'viewer-tok',
    settingsStore,
    bridge: mockBridge,
    hostInjector: mockInjector,
    disableHostPreload: true,
  });

  try {
    // /settings requires admin token
    const unauthSettings = await fetch(`${srv.origin}/settings`);
    assert.equal(unauthSettings.status, 401);

    const authSettings = await fetch(`${srv.origin}/settings?token=admin-tok`);
    assert.equal(authSettings.status, 200);
    assert.ok((await authSettings.text()).includes('AGY Computer Use'));
    const cookie = (authSettings.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(cookie.startsWith('agy_cu_admin='));

    // Reload /settings using HttpOnly cookie
    const reloadSettings = await fetch(`${srv.origin}/settings`, { headers: { Cookie: cookie } });
    assert.equal(reloadSettings.status, 200);

    // GET /api/settings + /api/diagnostics
    const getSet = await fetch(`${srv.origin}/api/settings`, {
      headers: { 'X-Sidecar-Token': 'admin-tok', Origin: 'plugin://agy-computer-use--live_pane-54267' },
    }).then((r) => r.json());
    assert.equal(getSet.ok, true);
    assert.equal(getSet.toolsCatalog.length, 4);
    assert.ok(getSet.toolsCatalog.some((t) => t.name === 'annotate_screen'));
    assert.ok(getSet.toolsCatalog.some((t) => t.name === 'wait_for_user_step'));
    const listWinTool = getSet.toolsCatalog.find((t) => t.name === 'list_windows');
    assert.equal(listWinTool.summary, 'List visible desktop windows.');
    assert.match(listWinTool.description, /Returns PIDs/);
    assert.equal(listWinTool.params.length, 2);
    assert.deepEqual(listWinTool.params[0], {
      name: 'scope',
      type: 'string',
      required: true,
      description: 'Window scope filter',
      enumValues: ['all', 'visible'],
    });

    const diag = await fetch(`${srv.origin}/api/diagnostics`, {
      headers: { 'X-Sidecar-Token': 'admin-tok' },
    }).then((r) => r.json());
    assert.equal(diag.ok, true);
    assert.equal(diag.telemetryEnabled, true);
    assert.equal(diag.cdp.mounted, true);

    // Viewer token cannot mutate settings
    const viewerMutate = await fetch(`${srv.origin}/api/settings`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'viewer-tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ toolProfile: 'full' }),
    });
    assert.equal(viewerMutate.status, 403);

    // Admin updates settings -> updates CDP injector live
    const postSet = await fetch(`${srv.origin}/api/settings`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'admin-tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ toolProfile: 'minimal', leftSidebarEntry: false }),
    }).then((r) => r.json());
    assert.equal(postSet.ok, true);
    assert.equal(postSet.settings.toolProfile, 'minimal');
    assert.equal(cdpEnabled, false);

    // Admin toggles telemetry off
    const teleOff = await fetch(`${srv.origin}/api/telemetry`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'admin-tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    }).then((r) => r.json());
    assert.equal(teleOff.ok, true);
    assert.equal(telemetryState, 'disabled');

    // Re-enable sidebar & openSettingsInHost via API
    await fetch(`${srv.origin}/api/settings`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'admin-tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ leftSidebarEntry: true }),
    });
    const openHost = await fetch(`${srv.origin}/api/host/open-settings`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'admin-tok', 'Content-Type': 'application/json' },
      body: '{}',
    }).then((r) => r.json());
    assert.equal(openHost.ok, true);
    assert.equal(openHost.openedInHost, true);
    assert.equal(cdpOpened, 1);
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CDP host injector reads DevToolsActivePort, mounts hub targets, opens settings, and disposes cleanly', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-cu-cdp-'));
  const portFile = join(dir, 'DevToolsActivePort');
  writeFileSync(portFile, '50011\n/devtools/browser/fake\n', 'utf8');

  assert.deepEqual(readCdpPort(portFile), { port: 50011, browserPath: '/devtools/browser/fake' });
  assert.equal(
    extractConversationIdFromUrl('https://127.0.0.1:50015/c/b98f560e-72ad-4040-93d0-1fc5a41fe9ef?project=foo'),
    'b98f560e-72ad-4040-93d0-1fc5a41fe9ef',
  );
  assert.equal(extractConversationIdFromUrl('https://127.0.0.1:50015/customizations'), '');
  assert.equal(
    isHubTarget({
      type: 'page',
      title: 'My Task - Antigravity',
      url: 'https://127.0.0.1:50015/c/abc',
      webSocketDebuggerUrl: 'ws://127.0.0.1:50011/devtools/page/1',
    }),
    true,
  );
  assert.equal(
    isHubTarget({
      type: 'iframe',
      title: 'Sidecar',
      url: 'plugin://agy-computer-use--live_pane-54267/',
      webSocketDebuggerUrl: 'ws://127.0.0.1:50011/devtools/page/2',
    }),
    false,
  );

  const evals = [];
  const injector = createHostSidebarInjector({
    portFilePath: portFile,
    pollIntervalMs: 0,
    getServerInfo: () => ({ port: 54267, adminToken: 'secret-tok' }),
    fetchFn: async () => ({
      ok: true,
      async json() {
        return [
          {
            type: 'page',
            title: 'Task - Antigravity',
            url: 'https://127.0.0.1:50015/c/123',
            webSocketDebuggerUrl: 'ws://127.0.0.1:50011/devtools/page/1',
          },
        ];
      },
    }),
    connectFn: async () => ({
      async send(method, params) {
        evals.push({ method, expression: params.expression });
        if (params.expression.includes('openSettings?.()')) {
          return { result: { value: true } };
        }
        if (params.awaitPromise && params.expression.includes('openAuxPane')) {
          return { result: { value: { opened: true, via: 'plugins_submenu' } } };
        }
        if (params.expression.includes('getContentScreenBounds?.()')) {
          return {
            result: {
              value: { x: 257, y: 73, width: 1471, height: 963, focused: true, visible: true },
            },
          };
        }
        return { result: { value: { status: 'mounted', version: '0.1.0' } } };
      },
      close() {},
    }),
  });

  try {
    const st = await injector.sync();
    assert.equal(st.mounted, true);
    assert.equal(st.cdpPort, 50011);

    const bounds = await injector.getHostContentBounds();
    assert.deepEqual(bounds, { x: 257, y: 73, width: 1471, height: 963 });

    const openRes = await injector.openSettingsInHost();
    assert.equal(openRes.opened, true);

    const openAuxRes = await injector.openAuxPaneInHost();
    assert.deepEqual(openAuxRes, { opened: true, via: 'plugins_submenu' });

    const activeConv = await injector.getActiveConversationId();
    assert.equal(activeConv, '123');

    // Sidebar update badge push via CDP
    const updPush = await injector.setUpdateNotice({ hasUpdate: true, latestVersion: '0.9.0', currentVersion: '0.2.2' });
    assert.equal(updPush.pushed, true);
    assert.ok(evals.some((e) => e.expression.includes('setUpdateNotice') && e.expression.includes('0.9.0')));

    await injector.setEnabled(false);
    assert.equal(injector.getStatus().mounted, false);
    assert.ok(evals.some((e) => e.expression.includes('dispose?.()')));

    // Verify injected host script uses native monochrome currentColor icon, plugin-agnostic structural ordering,
    // Powertools-harmonious sidebar update badge, content-area bounds reporting, and aria-expanded Aux Pane activation.
    const mountScript = evals.find((e) => e.expression.includes('data-agy-cu-root'))?.expression || '';
    assert.match(mountScript, /viewBox=\\"0 -960 960 960\\"/);
    assert.match(mountScript, /fill=\\"currentColor\\"/);
    assert.match(mountScript, /:not\(:has\(a\[href="\/customizations"\]\)\):has\(> section, > div, > ul, > nav\)/);
    assert.match(mountScript, /agy-cu-sidebar-update-pill/);
    assert.doesNotMatch(mountScript, /data-agy-powertools-root/);
    assert.match(mountScript, /isOverlayActuallyVisible/);
    assert.match(mountScript, /getContentScreenBounds/);
    assert.match(mountScript, /aria-expanded/);
    assert.match(mountScript, /new-tab-card-extensions/);
    assert.match(mountScript, /plugins-submenu-item/);

    // Guard against template-literal escape regressions across all generated CDP scripts.
    assert.doesNotThrow(
      () =>
        new Function(
          buildHostClientScript({
            port: 54267,
            token: 'secret',
            version: '0.2.2',
            updateNotice: { hasUpdate: true, latestVersion: '0.9.0' },
          }),
        ),
    );
    assert.doesNotThrow(() => new Function(buildOpenAuxPaneScript()));
    assert.doesNotThrow(() => new Function(buildContentBoundsProbeScript()));
  } finally {
    await injector.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('settings language sanitization and clean UI without trycua/cua noise', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-cu-lang-'));
  const store = createSettingsStore({ filePath: join(dir, 'settings.json') });
  try {
    assert.equal(store.get().language, 'auto');
    assert.equal(store.update({ language: 'en' }).language, 'en');
    assert.equal(store.update({ language: 'zh-CN' }).language, 'zh-CN');
    assert.equal(store.update({ language: 'fr-FR' }).language, 'auto');

    const srv = await createLivePaneServer({
      port: 0,
      adminToken: 'adm',
      viewerToken: 'view',
      env: { ANTIGRAVITY_SIDECAR_TOKEN: 'adm' },
      settingsStore: store,
      bridge: {
        getStatus: () => ({ binaryFound: true, binaryPath: '/fake/cua-driver', running: true }),
        listTools: async () => [],
        callTool: async () => ({ structuredContent: {} }),
        destroy: () => {},
      },
      enablePassivePipObserver: false,
      disableHostPreload: true,
    });
    try {
      const i18nRes = await fetch(`${srv.origin}/assets/i18n.js`);
      assert.equal(i18nRes.status, 200);
      const toolDocsRes = await fetch(`${srv.origin}/assets/tool-docs-zh.js`);
      assert.equal(toolDocsRes.status, 200);
      const toolDocsSrc = await toolDocsRes.text();
      const fakeWin = {};
      new Function('window', toolDocsSrc)(fakeWin);
      assert.equal(Object.keys(fakeWin.AgyCuToolDocsZh.tools).length, 44);
      assert.ok(fakeWin.AgyCuToolDocsZh.tools.annotate_screen);
      assert.ok(fakeWin.AgyCuToolDocsZh.tools.wait_for_user_step);
      assert.ok(fakeWin.AgyCuToolDocsZh.tools.run_macro);
      assert.ok(fakeWin.AgyCuToolDocsZh.tools.apps);
      assert.ok(fakeWin.AgyCuToolDocsZh.tools.computer);
      assert.ok(fakeWin.AgyCuToolDocsZh.tools.browser);
      assert.ok(fakeWin.AgyCuToolDocsZh.tools.hover);
      assert.ok(fakeWin.AgyCuToolDocsZh.tools.browser_prepare);
      assert.ok(fakeWin.AgyCuToolDocsZh.tools.get_browser_state);
      assert.ok(fakeWin.AgyCuToolDocsZh.tools.browser_cdp);
      assert.ok(fakeWin.AgyCuToolDocsZh.tools.get_window_state.description.length > 40);
      assert.ok(fakeWin.AgyCuToolDocsZh.params.element_token.length > 10);

      const html = await (await fetch(`${srv.origin}/settings?token=adm`)).text();
      assert.doesNotMatch(html, /id="btn-back-top"/);
      assert.match(html, /id="btn-close-header"/);
      assert.match(html, /id="header-lang-switch"/);
      assert.match(html, /src="\/assets\/tool-docs-zh\.js"/);
      assert.match(html, /src="\/assets\/i18n\.js"/);
      assert.match(html, /id="card-permissions"/);
      assert.match(html, /id="btn-perm-acc"/);
      assert.match(html, /id="btn-perm-scr"/);
      assert.match(html, /id="btn-perm-agy"/);
      assert.doesNotMatch(html, /trycua\/cua/i);
    } finally {
      await srv.close();
    }

    // Powertools host language auto-sync detection
    const ptPath = join(dir, 'pt-settings.json');
    assert.equal(detectAntigravityHostLanguage({ powertoolsSettingsPath: ptPath }), '');
    writeFileSync(ptPath, JSON.stringify({ enabled: true, language: 'en' }), 'utf8');
    assert.equal(detectAntigravityHostLanguage({ powertoolsSettingsPath: ptPath }), 'en');
    // Touch mtime / change content to zh-CN
    await new Promise((r) => setTimeout(r, 15));
    writeFileSync(ptPath, JSON.stringify({ enabled: true, language: 'zh-CN' }), 'utf8');
    assert.equal(detectAntigravityHostLanguage({ powertoolsSettingsPath: ptPath }), 'zh-CN');
    // Disabled Powertools -> Antigravity falls back to native English
    await new Promise((r) => setTimeout(r, 15));
    writeFileSync(ptPath, JSON.stringify({ enabled: false, language: 'zh-CN' }), 'utf8');
    assert.equal(detectAntigravityHostLanguage({ powertoolsSettingsPath: ptPath }), 'en');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Sidecar /api/permissions/open dispatches allowlisted targets and auto-update check pushes sidebar notice', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-cu-perm-upd-'));
  const store = createSettingsStore({ filePath: join(dir, 'settings.json') });
  const openedTargets = [];
  const pushedNotices = [];

  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm',
    viewerToken: 'view',
    settingsStore: store,
    allowNonMacDisplay: true,
    enablePassivePipObserver: false,
    enableConversationWatcher: false,
    disableHostPreload: true,
    updateCheckStartupDelayMs: 25,
    bridge: {
      getStatus: () => ({ binaryFound: true, binaryPath: '/Applications/CuaDriver.app/Contents/MacOS/cua-driver' }),
      listTools: async () => [],
      callTool: async () => ({ structuredContent: {} }),
      destroy: () => {},
    },
    hostInjector: {
      start() {},
      async stop() {},
      getStatus: () => ({ enabled: true, mounted: true, cdpPort: 50011, lastError: '' }),
      async setUpdateNotice(n) {
        pushedNotices.push(n);
        return { pushed: true, notice: n };
      },
    },
    pluginUpdater: {
      async checkForUpdate() {
        return {
          hasUpdate: true,
          currentVersion: '0.2.2',
          latestVersion: '0.3.0',
          commitSha: 'abc1234',
          commitMessage: 'New features',
          dirty: false,
          installMode: 'git',
        };
      },
      async applyUpdate() {
        return { updated: true, newVersion: '0.3.0' };
      },
    },
    openPermissionTarget: async (target) => {
      openedTargets.push(target);
      return { opened: true };
    },
  });

  try {
    // Wait briefly for startup background update check (25ms)
    await new Promise((r) => setTimeout(r, 90));
    assert.ok(pushedNotices.length >= 1);
    assert.equal(pushedNotices[0].hasUpdate, true);
    assert.equal(pushedNotices[0].latestVersion, '0.3.0');

    const diag = await fetch(`${srv.origin}/api/diagnostics`, {
      headers: { 'X-Sidecar-Token': 'adm' },
    }).then((r) => r.json());
    assert.equal(diag.updateNotice?.hasUpdate, true);
    assert.equal(diag.updateNotice?.latestVersion, '0.3.0');

    // Valid permission quick-jump targets
    for (const target of [
      'accessibility',
      'screen_recording',
      'antigravity_screen_recording',
      'reveal_cua_app',
      'reveal_antigravity_app',
    ]) {
      const res = await fetch(`${srv.origin}/api/permissions/open`, {
        method: 'POST',
        headers: { 'X-Sidecar-Token': 'adm', 'Content-Type': 'application/json' },
        body: JSON.stringify({ target }),
      });
      assert.equal(res.status, 200);
    }
    assert.deepEqual(openedTargets, [
      'accessibility',
      'screen_recording',
      'antigravity_screen_recording',
      'reveal_cua_app',
      'reveal_antigravity_app',
    ]);

    const badPerm = await fetch(`${srv.origin}/api/permissions/open`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm', 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'bogus_target' }),
    });
    assert.equal(badPerm.status, 400);
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('idle auto-hot-update respects same-major, opt-in default OFF, and active-run idle guards', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-cu-hot-upd-'));
  const store = createSettingsStore({ filePath: join(dir, 'settings.json') });
  let applyCount = 0;
  let reloadCount = 0;
  let appliedCb = 0;
  let activeRuns = true;
  let latestVer = '0.9.0';
  let openedRepo = '';

  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm',
    viewerToken: 'view',
    settingsStore: store,
    enablePassivePipObserver: false,
    enableConversationWatcher: false,
    disableHostPreload: true,
    updateCheckStartupDelayMs: 15,
    idleHotUpdateGraceMs: 0,
    idleHotUpdateRetryMs: 40,
    openExternalUrl: async (url) => {
      openedRepo = url;
    },
    onUpdateApplied: () => {
      appliedCb += 1;
    },
    bridge: {
      getStatus: () => ({ binaryFound: true, binaryPath: '/fake/cua-driver' }),
      listTools: async () => [],
      callTool: async () => ({ structuredContent: {} }),
      destroy: () => {},
    },
    pipManager: {
      hasActiveRuns: () => activeRuns,
      getStatus: () => ({ visible: activeRuns, expanded: false, inflightCount: activeRuns ? 1 : 0, lastActivityAt: 0 }),
      syncConfig: () => true,
      destroy: () => {},
    },
    hostInjector: {
      start() {},
      async stop() {},
      getStatus: () => ({ enabled: true, mounted: true, cdpPort: 50011, lastError: '' }),
      async setUpdateNotice() {
        return { pushed: true };
      },
      async reloadHostTargets() {
        reloadCount += 1;
        return { refreshed: true, reloadedCount: 1 };
      },
    },
    pluginUpdater: {
      async checkForUpdate() {
        return {
          hasUpdate: true,
          currentVersion: '0.2.4',
          latestVersion: latestVer,
          dirty: false,
          installMode: 'git',
        };
      },
      async applyUpdate() {
        applyCount += 1;
        return { updated: true, newVersion: latestVer };
      },
    },
  });

  try {
    // 1. Default autoInstallUpdates=false -> never auto-installs
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(applyCount, 0);

    // 2. Enable autoInstallUpdates while task is still active -> defers cleanly
    await fetch(`${srv.origin}/api/settings`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm', 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoInstallUpdates: true }),
    });
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(applyCount, 0);

    // 3. Cross-major jump (1.0.0) -> refused even when idle
    latestVer = '1.0.0';
    activeRuns = false;
    await fetch(`${srv.origin}/api/update/check`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm', 'Content-Type': 'application/json' },
      body: JSON.stringify({ force: true }),
    });
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(applyCount, 0);

    // 4. Same-major update (0.9.0) + idle -> auto-hot-installs once and triggers host reload
    latestVer = '0.9.0';
    await fetch(`${srv.origin}/api/update/check`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm', 'Content-Type': 'application/json' },
      body: JSON.stringify({ force: true }),
    });
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(applyCount, 1);
    assert.equal(reloadCount, 1);
    assert.equal(appliedCb, 1);

    // 5. Open GitHub repo endpoint works cleanly
    const repoRes = await fetch(`${srv.origin}/api/host/open-repo`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm', 'Content-Type': 'application/json' },
      body: '{}',
    }).then((r) => r.json());
    assert.equal(repoRes.ok, true);
    assert.match(openedRepo, /github\.com\/LuisTheAbysswalker\/agy-computer-use/);
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('dirtyWorkingTree from updater blocks idle auto-hot-update and propagates to /api/diagnostics', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-cu-dirty-upd-'));
  const store = createSettingsStore({ filePath: join(dir, 'settings.json') });
  store.update({ autoInstallUpdates: true });
  let applyCount = 0;

  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm',
    viewerToken: 'view',
    settingsStore: store,
    enablePassivePipObserver: false,
    enableConversationWatcher: false,
    disableHostPreload: true,
    updateCheckStartupDelayMs: 15,
    idleHotUpdateGraceMs: 0,
    idleHotUpdateRetryMs: 40,
    bridge: {
      getStatus: () => ({ binaryFound: true, binaryPath: '/fake/cua-driver' }),
      listTools: async () => [],
      callTool: async () => ({ structuredContent: {} }),
      destroy: () => {},
    },
    pluginUpdater: {
      async checkForUpdate() {
        return {
          hasUpdate: true,
          currentVersion: '0.3.0',
          latestVersion: '0.3.1',
          dirtyWorkingTree: true,
          installMode: 'git',
        };
      },
      async applyUpdate() {
        applyCount += 1;
        return { updated: true, newVersion: '0.3.1' };
      },
    },
  });

  try {
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(applyCount, 0, 'dirtyWorkingTree:true MUST block idle auto-hot-update even without legacy dirty key');
    const diag = await fetch(`${srv.origin}/api/diagnostics`, {
      headers: { 'X-Sidecar-Token': 'adm' },
    }).then((r) => r.json());
    assert.equal(diag.updateNotice?.dirtyWorkingTree, true);
    assert.equal(diag.updateNotice?.dirty, true);
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CDP host injector uses lightweight heartbeat on steady-state syncs and re-mounts on needs_mount', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-cu-cdp-hb-'));
  const portFile = join(dir, 'DevToolsActivePort');
  writeFileSync(portFile, '50022\n/devtools/browser/test\n', 'utf8');

  const evalExprs = [];
  let hostAlive = true;

  const injector = createHostSidebarInjector({
    portFilePath: portFile,
    pollIntervalMs: 0,
    getServerInfo: () => ({ port: 54321, adminToken: 'tok-hb' }),
    fetchFn: async () => ({
      ok: true,
      json: async () => [
        {
          type: 'page',
          title: 'Task - Antigravity',
          url: 'https://127.0.0.1:50015/c/abc',
          webSocketDebuggerUrl: 'ws://127.0.0.1:50022/devtools/page/1',
        },
      ],
    }),
    connectFn: async () => ({
      async send(method, params) {
        evalExprs.push(params.expression);
        if (params.expression.includes('needs_mount')) {
          return { result: { value: { status: hostAlive ? 'already_mounted' : 'needs_mount' } } };
        }
        return { result: { value: { status: 'mounted' } } };
      },
      close() {},
    }),
  });

  try {
    // 1st sync: injects full host script
    const s1 = await injector.sync();
    assert.equal(s1.mounted, true);
    assert.equal(evalExprs.length, 1);
    assert.ok(evalExprs[0].length > 5000, 'First mount must evaluate full host script');

    // 2nd sync while alive: sends tiny heartbeat only (< 1 KB)
    const s2 = await injector.sync();
    assert.equal(s2.mounted, true);
    assert.equal(evalExprs.length, 2);
    assert.ok(evalExprs[1].length < 800, 'Steady-state sync must use compact heartbeat check');

    // 3rd sync after page reload (hostAlive = false): heartbeat triggers full re-mount
    hostAlive = false;
    const s3 = await injector.sync();
    assert.equal(s3.mounted, true);
    assert.equal(evalExprs.length, 4);
    assert.ok(evalExprs[3].length > 5000, 'needs_mount heartbeat must trigger full script re-injection');

    // Explicit setUpdateNotice(null) propagates hasNotice:true with null payload on next heartbeat
    hostAlive = true;
    await injector.setUpdateNotice(null);
    const s4 = await injector.sync();
    assert.equal(s4.mounted, true);
    const lastExpr = evalExprs[evalExprs.length - 1];
    assert.ok(lastExpr.includes('"hasNotice":true') && lastExpr.includes('"updateNotice":null'));
  } finally {
    await injector.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildHostClientScript mounts into vertical sidebar-navigation-items and skips Antigravity 2.38+ horizontal plugin-row wrappers', () => {
  function runMountScenario({ withNavTestId, wrapHorizontal }) {
    const headChildren = [];
    const makeNode = (tag, { testid = '', href = '', display = 'block', flexDirection = 'row', textContent = '' } = {}) => {
      const node = {
        tagName: tag.toUpperCase(),
        parentElement: null,
        children: [],
        dataset: {},
        style: {},
        className: '',
        textContent,
        innerHTML: '',
        _display: display,
        _flexDirection: flexDirection,
        _testid: testid,
        _href: href,
        get isConnected() {
          return Boolean(this.parentElement);
        },
        appendChild(child) {
          child.parentElement = this;
          this.children.push(child);
          return child;
        },
        remove() {
          if (this.parentElement) {
            this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
            this.parentElement = null;
          }
        },
        setAttribute() {},
        getAttribute(name) {
          if (name === 'data-testid') return this._testid || null;
          if (name === 'href') return this._href || null;
          return null;
        },
        addEventListener() {},
        removeEventListener() {},
        getBoundingClientRect: () => ({ left: 8, top: 120, width: 240, height: 35 }),
        querySelector() {
          return null;
        },
        closest(sel) {
          let cur = this;
          while (cur) {
            if (sel === '[data-testid="sidebar-navigation-items"]' && cur._testid === 'sidebar-navigation-items') {
              return cur;
            }
            cur = cur.parentElement;
          }
          return null;
        },
      };
      return node;
    };

    const sidebarRoot = makeNode('div', { display: 'flex', flexDirection: 'column' });
    const navList = makeNode('div', {
      testid: withNavTestId ? 'sidebar-navigation-items' : '',
      display: 'flex',
      flexDirection: 'column',
    });
    sidebarRoot.appendChild(navList);

    const customLink = makeNode('a', { href: '/customizations', display: 'flex', flexDirection: 'row', textContent: '插件' });
    let pluginRow = null;
    if (wrapHorizontal) {
      pluginRow = makeNode('div', { display: 'flex', flexDirection: 'row' });
      pluginRow.appendChild(customLink);
      navList.appendChild(pluginRow);
    } else {
      navList.appendChild(customLink);
    }

    const head = {
      appendChild(el) {
        headChildren.push(el);
        return el;
      },
    };
    const docEl = { className: 'dark', lang: 'zh-CN', getAttribute: () => 'dark' };
    const intervals = [];
    const sandbox = {
      location: { pathname: '/c/test', search: '', protocol: 'https:' },
      navigator: { language: 'zh-CN', languages: ['zh-CN'] },
      localStorage: { getItem: () => null },
      Element: function Element() {},
      MutationObserver: class {
        observe() {}
        disconnect() {}
      },
      getComputedStyle: (el) => ({
        display: el?._display || 'block',
        flexDirection: el?._flexDirection || 'row',
        position: 'static',
        backgroundColor: 'rgb(20, 22, 30)',
        getPropertyValue: () => '',
      }),
      document: {
        documentElement: docEl,
        head,
        body: sidebarRoot,
        visibilityState: 'visible',
        createElement: (tag) => makeNode(tag),
        querySelector: (sel) => {
          if (sel === 'a[href="/customizations"]') return customLink;
          if (sel === '[data-testid="sidebar-navigation-items"]') return withNavTestId ? navList : null;
          if (sel.startsWith('style[data-agy-cu-root=')) return headChildren[0] || null;
          return null;
        },
        querySelectorAll: () => [],
        addEventListener() {},
        removeEventListener() {},
      },
      addEventListener() {},
      removeEventListener() {},
      requestAnimationFrame: () => 0,
      cancelAnimationFrame() {},
      setTimeout: () => 0,
      clearTimeout() {},
      setInterval: (fn) => {
        intervals.push(fn);
        return intervals.length;
      },
      clearInterval() {},
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;

    const script = buildHostClientScript({ port: 54321, token: 'tok', version: '0.3.9' });
    const res = vm.runInContext(script, vm.createContext(sandbox));
    const mountedNode = navList.children.find((c) => c.dataset?.agyCuRoot === 'sidebar-nav') || null;
    const leakedIntoRow = pluginRow ? pluginRow.children.some((c) => c.dataset?.agyCuRoot === 'sidebar-nav') : false;
    sandbox.__agyComputerUseHost?.dispose?.();
    return { res, mountedInNavList: Boolean(mountedNode), leakedIntoRow, styleText: headChildren[0]?.textContent || '' };
  }

  // 1. Antigravity 2.38.0+: horizontal group/plugin-row inside [data-testid="sidebar-navigation-items"]
  const r238 = runMountScenario({ withNavTestId: true, wrapHorizontal: true });
  assert.equal(r238.res.status, 'mounted');
  assert.equal(r238.mountedInNavList, true, 'Computer Use must mount inside vertical sidebar-navigation-items');
  assert.equal(r238.leakedIntoRow, false, 'Computer Use must NEVER mount inside horizontal group/plugin-row wrapper');
  assert.match(r238.styleText, /:not\(:has\(a\[href="\/customizations"\]\)\)/);
  assert.match(
    r238.styleText,
    /\[data-agy-cu-root="sidebar-nav"\]\{order:5\}/,
    'Sidebar nav entry must declare declarative CSS flex order:5 (between native order:0 items and lower order:10 sections) so React hydration order never jumps it to the top',
  );

  // 2. Fallback layout without data-testid: walks up past horizontal flex-row wrapper to vertical parent
  const rFallback = runMountScenario({ withNavTestId: false, wrapHorizontal: true });
  assert.equal(rFallback.res.status, 'mounted');
  assert.equal(rFallback.mountedInNavList, true, 'Fallback walker must skip horizontal flex-row wrapper');
  assert.equal(rFallback.leakedIntoRow, false);

  // 3. Legacy Antigravity <= 2.37.0: direct child of vertical container
  const r237 = runMountScenario({ withNavTestId: true, wrapHorizontal: false });
  assert.equal(r237.res.status, 'mounted');
  assert.equal(r237.mountedInNavList, true);
});

test('buildHostClientScript self-heals white 404 settings iframe, handshakes ready, and reopens seamlessly on port change', () => {
  const headChildren = [];
  const winListeners = new Map();
  const scheduled = [];
  let timerSeq = 0;

  const makeNode = (tag, { href = '', testid = '', rect = { top: 44, width: 800, height: 600 }, display = 'flex', flexDirection = 'column' } = {}) => {
    const children = [];
    const attrs = {};
    const listeners = new Map();
    if (href) attrs.href = href;
    if (testid) attrs['data-testid'] = testid;
    const node = {
      tagName: tag.toUpperCase(),
      children,
      parentElement: null,
      isConnected: true,
      dataset: {},
      style: {},
      className: '',
      textContent: '',
      innerHTML: '',
      contentWindow: { postMessage() {} },
      _display: display,
      _flexDirection: flexDirection,
      _listeners: listeners,
      getAttribute: (k) => attrs[k] ?? null,
      setAttribute: (k, v) => {
        attrs[k] = String(v);
      },
      getBoundingClientRect: () => rect,
      appendChild(child) {
        child.parentElement = node;
        child.isConnected = true;
        children.push(child);
        return child;
      },
      remove() {
        node.isConnected = false;
        if (node.parentElement) {
          const idx = node.parentElement.children.indexOf(node);
          if (idx >= 0) node.parentElement.children.splice(idx, 1);
        }
      },
      closest() {
        return null;
      },
      querySelector() {
        return null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener() {},
    };
    return node;
  };

  const navList = makeNode('div', { testid: 'sidebar-navigation-items' });
  const customLink = makeNode('a', { href: '/customizations', rect: { top: 60, width: 180, height: 28 } });
  navList.appendChild(customLink);
  const mainHost = makeNode('main', { rect: { top: 44, width: 960, height: 720 } });
  const body = makeNode('body');
  body.appendChild(navList);
  body.appendChild(mainHost);

  const sandbox = {
    location: { pathname: '/c/conv-1', search: '', protocol: 'https:' },
    navigator: { language: 'zh-CN', languages: ['zh-CN'] },
    localStorage: { getItem: () => null },
    Element: function Element() {},
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    getComputedStyle: (el) => ({
      display: el?._display || 'block',
      flexDirection: el?._flexDirection || 'column',
      position: 'static',
      colorScheme: 'dark',
      backgroundColor: 'rgb(36, 39, 58)',
      getPropertyValue: (prop) =>
        ({
          '--background': '#24273A',
          '--foreground': '#CAD3F5',
          '--primary': '#C6A0F6',
          '--primary-foreground': '#24273A',
          '--card-border': 'rgb(255 255 255 / 0.13)',
          '--success': '#7aae66',
          '--warning': '#f3c949',
          '--error': '#de5555',
        })[prop] || '',
    }),
    document: {
      documentElement: { className: 'dark', lang: 'zh-CN', getAttribute: () => 'dark' },
      head: { appendChild: (el) => (headChildren.push(el), el) },
      body,
      visibilityState: 'visible',
      createElement: (tag) => makeNode(tag),
      querySelector: (sel) => {
        if (sel === 'a[href="/customizations"]') return customLink;
        if (sel === '[data-testid="sidebar-navigation-items"]') return navList;
        if (sel.startsWith('style[data-agy-cu-root=')) return headChildren[0] || null;
        return null;
      },
      querySelectorAll: (sel) => {
        if (sel === 'main') return [mainHost];
        return [];
      },
      addEventListener() {},
      removeEventListener() {},
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
    setTimeout: (fn, ms) => {
      const id = ++timerSeq;
      scheduled.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearTimeout: (id) => {
      const t = scheduled.find((item) => item.id === id);
      if (t) t.cleared = true;
    },
    setInterval: () => 1,
    clearInterval() {},
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);

  // 1. Open settings on old port: iframe MUST remain opacity:0 under dark status shell until agy-cu-settings-ready
  vm.runInContext(buildHostClientScript({ port: 50001, token: 'tok-old', version: '0.3.16' }), ctx);
  assert.equal(sandbox.__agyComputerUseHost.openSettings(), true);
  const overlay1 = mainHost.children.find((c) => c.dataset?.agyCuRoot === 'settings-overlay');
  assert.ok(overlay1);
  const iframe1 = overlay1.children.find((c) => c.tagName === 'IFRAME');
  const status1 = overlay1.children.find((c) => c.dataset?.agyCuOverlayStatus === '1');
  assert.ok(iframe1 && status1);
  assert.match(iframe1.src, /plugin:\/\/agy-computer-use--live_pane-50001\/settings\?token=tok-old/);
  assert.equal(iframe1.style.opacity, '0', 'iframe must stay hidden while loading so 0-byte 404 never flashes pure white');
  assert.equal(status1.style.display, 'flex');

  // 2. Simulate Electron 0-byte 404 load without settings-ready handshake -> triggers automatic retry with _r=1
  for (const fn of iframe1._listeners.get('load') || []) fn();
  const activeTimers = scheduled.filter((t) => !t.cleared);
  assert.ok(activeTimers.length > 0, 'load without settings-ready must schedule self-healing retry check');
  activeTimers[activeTimers.length - 1].fn(); // fires grace watchdog -> schedules retry #1
  const retryTimer = scheduled.filter((t) => !t.cleared).at(-1);
  assert.ok(retryTimer, 'watchdog must schedule automatic retry attempt #1');
  retryTimer.fn();
  assert.match(iframe1.src, /&_r=1_/, 'retry #1 must reload iframe with cache-busting query');

  // 3. New Sidecar mounts on new port 50002 while overlay is still open -> seamlessly reopens on new port!
  vm.runInContext(buildHostClientScript({ port: 50002, token: 'tok-new', version: '0.3.17' }), ctx);
  assert.equal(sandbox.__agyComputerUseHost.isOpen(), true, 'new Sidecar mount must seamlessly reopen open Settings overlay');
  const overlay2 = mainHost.children.find((c) => c.dataset?.agyCuRoot === 'settings-overlay');
  const iframe2 = overlay2.children.find((c) => c.tagName === 'IFRAME');
  const status2 = overlay2.children.find((c) => c.dataset?.agyCuOverlayStatus === '1');
  assert.match(iframe2.src, /plugin:\/\/agy-computer-use--live_pane-50002\/settings\?token=tok-new/);

  // 4. settings.js posts agy-cu-settings-ready -> reveals iframe and hides loading shell
  for (const fn of winListeners.get('message') || []) {
    fn({ data: { type: 'agy-cu-settings-ready', version: '0.3.17' }, source: iframe2.contentWindow });
  }
  assert.equal(iframe2.style.opacity, '1', 'iframe must become visible once settings-ready handshake arrives');
  assert.equal(status2.style.display, 'none', 'loading shell must hide once settings-ready handshake arrives');

  sandbox.__agyComputerUseHost?.dispose?.();
});

test('P1-4/P2-4 HOST_SCRIPT_REV=18 validates postMessage ev.source, syncs host theme to all own iframes, and replies to host-context & theme requests', () => {
  assert.equal(HOST_SCRIPT_REV, 18);

  const headChildren = [];
  const winListeners = new Map();
  const auxMessages = [];
  const evilMessages = [];
  const settingsMessages = [];

  const makeNode = (tag, { href = '', testid = '', src = '', rect = { top: 44, width: 800, height: 600 }, display = 'flex', flexDirection = 'column', postSink = null } = {}) => {
    const children = [];
    const attrs = {};
    const listeners = new Map();
    if (href) attrs.href = href;
    if (testid) attrs['data-testid'] = testid;
    if (src) attrs.src = src;
    const node = {
      tagName: tag.toUpperCase(),
      children,
      parentElement: null,
      isConnected: true,
      dataset: {},
      style: {},
      className: '',
      textContent: '',
      innerHTML: '',
      contentWindow: {
        postMessage(msg) {
          if (postSink) postSink.push(msg);
          else if (tag.toUpperCase() === 'IFRAME') settingsMessages.push(msg);
        },
      },
      _display: display,
      _flexDirection: flexDirection,
      _listeners: listeners,
      getAttribute: (k) => attrs[k] ?? null,
      setAttribute: (k, v) => {
        attrs[k] = String(v);
      },
      getBoundingClientRect: () => rect,
      appendChild(child) {
        child.parentElement = node;
        child.isConnected = true;
        children.push(child);
        return child;
      },
      remove() {
        node.isConnected = false;
        if (node.parentElement) {
          const idx = node.parentElement.children.indexOf(node);
          if (idx >= 0) node.parentElement.children.splice(idx, 1);
        }
      },
      closest() {
        return null;
      },
      querySelector() {
        return null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener() {},
    };
    return node;
  };

  const navList = makeNode('div', { testid: 'sidebar-navigation-items' });
  const customLink = makeNode('a', { href: '/customizations', rect: { top: 60, width: 180, height: 28 } });
  navList.appendChild(customLink);
  const mainHost = makeNode('main', { rect: { top: 44, width: 960, height: 720 } });
  const auxIframe = makeNode('iframe', {
    src: 'plugin://agy-computer-use--live_pane-50002/',
    postSink: auxMessages,
  });
  const evilIframe = makeNode('iframe', {
    src: 'https://evil.example/?agy-computer-use--live_pane',
    postSink: evilMessages,
  });
  const body = makeNode('body');
  body.appendChild(navList);
  body.appendChild(mainHost);
  body.appendChild(auxIframe);
  body.appendChild(evilIframe);

  const sandbox = {
    location: { pathname: '/c/conv-initial', search: '', protocol: 'https:' },
    navigator: { language: 'en', languages: ['en'] },
    localStorage: { getItem: () => null },
    Element: function Element() {},
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    getComputedStyle: (el) => ({
      display: el?._display || 'block',
      flexDirection: el?._flexDirection || 'column',
      position: 'static',
      colorScheme: 'dark',
      backgroundColor: 'rgb(36, 39, 58)',
      getPropertyValue: (prop) =>
        ({
          '--background': '#24273A',
          '--foreground': '#CAD3F5',
          '--primary': '#C6A0F6',
          '--primary-foreground': '#24273A',
          '--card-border': 'rgb(255 255 255 / 0.13)',
          '--success': '#7aae66',
          '--warning': '#f3c949',
          '--error': '#de5555',
        })[prop] || '',
    }),
    document: {
      documentElement: { className: 'dark', lang: 'en', getAttribute: () => 'dark' },
      head: { appendChild: (el) => (headChildren.push(el), el) },
      body,
      visibilityState: 'visible',
      createElement: (tag) => makeNode(tag),
      querySelector: (sel) => {
        if (sel === 'a[href="/customizations"]') return customLink;
        if (sel === '[data-testid="sidebar-navigation-items"]') return navList;
        if (sel.startsWith('style[data-agy-cu-root=')) return headChildren[0] || null;
        return null;
      },
      querySelectorAll: (sel) => {
        if (sel === 'main') return [mainHost];
        if (sel === 'iframe') {
          const frames = [auxIframe, evilIframe];
          const ov = mainHost.children.find((c) => c.dataset?.agyCuRoot === 'settings-overlay');
          const sf = ov?.children.find((c) => c.tagName === 'IFRAME');
          if (sf) frames.push(sf);
          return frames;
        }
        return [];
      },
      addEventListener() {},
      removeEventListener() {},
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  const dispatchMsg = (ev) => {
    for (const fn of winListeners.get('message') || []) fn(ev);
  };

  const ctx = vm.createContext(sandbox);
  const mountRes = vm.runInContext(buildHostClientScript({ port: 50002, token: 'tok', version: '0.3.23' }), ctx);
  assert.equal(mountRes.rev, 18);
  assert.ok(
    auxMessages.some(
      (m) =>
        m.type === 'theme-change' &&
        m.payload?.theme === 'dark' &&
        m.payload?.cssVariables?.['--primary'] === '#C6A0F6' &&
        m.payload?.cssVariables?.['--card-border'] === 'rgb(255 255 255 / 0.13)' &&
        m.payload?.cssVariables?.['--success'] === '#7aae66' &&
        m.payload?.cssVariables?.['--error'] === '#de5555',
    ),
    'mount must broadcast full host theme CSS variables to own Aux Pane iframe',
  );
  assert.equal(sandbox.__agyComputerUseHost.openSettings(), true);
  assert.equal(sandbox.__agyComputerUseHost.isOpen(), true);

  const overlay = mainHost.children.find((c) => c.dataset?.agyCuRoot === 'settings-overlay');
  const settingsIframe = overlay.children.find((c) => c.tagName === 'IFRAME');

  // 1. Foreign / null sources MUST be rejected for close, update-notice, open-aux-pane, request-theme, and request-host-context
  evilMessages.length = 0;
  for (const badSource of [null, undefined, {}, evilIframe.contentWindow]) {
    dispatchMsg({ source: badSource, data: { type: 'agy-cu-close-settings' } });
    dispatchMsg({ source: badSource, data: { type: 'agy-cu-update-notice', notice: { hasUpdate: true, latestVersion: '9.9.9' } } });
    dispatchMsg({ source: badSource, data: { type: 'agy-cu-open-aux-pane' } });
    dispatchMsg({ source: badSource, data: { type: 'agy-cu-request-theme' } });
    dispatchMsg({ source: badSource, data: { type: 'agy-cu-request-host-context' } });
  }
  assert.equal(sandbox.__agyComputerUseHost.isOpen(), true, 'untrusted sources must not close settings overlay');
  assert.equal(evilMessages.length, 0, 'untrusted iframe must never receive host context, theme, or aux results');

  // 2. Aux Pane iframe requesting host context after route change immediately receives fresh conversationId
  auxMessages.length = 0;
  sandbox.location.pathname = '/c/conv-fresh-99';
  dispatchMsg({ source: auxIframe.contentWindow, data: { type: 'agy-cu-request-host-context' } });
  assert.deepEqual(auxMessages.map((m) => ({ ...m })), [
    { type: 'agy-cu-host-context', conversationId: 'conv-fresh-99', path: '/c/conv-fresh-99' },
  ]);

  // 2b. Aux Pane iframe requesting host theme receives live theme variables
  auxMessages.length = 0;
  dispatchMsg({ source: auxIframe.contentWindow, data: { type: 'agy-cu-request-theme' } });
  assert.equal(auxMessages.length, 1);
  assert.equal(auxMessages[0].type, 'theme-change');
  assert.equal(auxMessages[0].payload?.cssVariables?.['--primary'], '#C6A0F6');
  assert.equal(auxMessages[0].payload?.cssVariables?.['--warning'], '#f3c949');

  // 3. Trusted settings iframe can close overlay cleanly
  dispatchMsg({ source: settingsIframe.contentWindow, data: { type: 'agy-cu-close-settings' } });
  assert.equal(sandbox.__agyComputerUseHost.isOpen(), false);

  sandbox.__agyComputerUseHost?.dispose?.();
});

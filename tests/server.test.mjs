import test from 'node:test';
import assert from 'node:assert/strict';
import { createLivePaneServer } from '../src/sidecar/server.mjs';

function createMockBridge() {
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const calls = [];
  let displays = [];
  let revoked = false;

  return {
    calls,
    isRevoked: () => revoked,
    getStatus: () => ({
      binaryFound: true,
      binaryPath: '/mock/cua-driver',
      connected: true,
      serverInfo: { name: 'cua-driver', version: '0.73.0' },
      consecutiveFailures: 0,
      stderrTail: [],
    }),
    async callTool(name, args) {
      calls.push({ name, args });
      if (name === 'list_windows') {
        return {
          structuredContent: {
            windows: [
              {
                pid: 42,
                window_id: 99,
                app_name: 'Calculator',
                title: 'Calculator',
                is_on_screen: true,
                z_index: 0,
                bounds: { x: 100, y: 100, width: 240, height: 420 },
              },
            ],
          },
        };
      }
      if (name === 'agent_display' && args.action === 'list') {
        return { structuredContent: { displays } };
      }
      if (name === 'agent_display' && args.action === 'create') {
        const d = { display_id: 7, name: args.name, x: -1280, y: 0, width: args.width, height: args.height };
        displays = [d];
        return { structuredContent: d };
      }
      if (name === 'agent_display' && args.action === 'remove') {
        displays = displays.filter((d) => d.display_id !== args.display_id);
        return { structuredContent: { display_id: args.display_id } };
      }
      if (name === 'list_sessions') {
        return { structuredContent: { sessions: [] } };
      }
      if (name === 'check_permissions') {
        return { structuredContent: { accessibility: true, screen_recording: true } };
      }
      if (name === 'get_window_state') {
        return {
          content: [{ type: 'image', mimeType: 'image/png', data: png.toString('base64') }],
          structuredContent: { screenshot_width: 240, screenshot_height: 420 },
        };
      }
      if (name === 'set_window_frame') {
        return { structuredContent: { effect: 'confirmed' } };
      }
      return { structuredContent: {} };
    },
    async revokeAll() {
      revoked = true;
      return { ok: true, stdout: 'revoked', stderr: '' };
    },
    destroy() {},
  };
}

test('Sidecar HTTP server enforces auth scopes, ETag 304 frame dedup, virtual display lifecycle, and popout', async () => {
  const mockBridge = createMockBridge();
  let lastPopoutUrl = '';
  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'test-admin-secret',
    viewerToken: 'test-viewer-secret',
    bridge: mockBridge,
    allowNonMacDisplay: true,
    disableHostPreload: true,
    launchPopout: (url) => {
      lastPopoutUrl = url;
      return { launched: true, mode: 'test', url };
    },
  });

  try {
    // 0. Unauthenticated GET / must NOT leak adminToken into boot payload
    const unauthHtml = await fetch(`${srv.origin}/`).then((r) => r.text());
    assert.equal(unauthHtml.includes('test-admin-secret'), false);

    // 1. Unauthenticated /api/state -> 401
    const unauth = await fetch(`${srv.origin}/api/state`);
    assert.equal(unauth.status, 401);

    // 2. Disallowed Origin -> 403
    const badOrigin = await fetch(`${srv.origin}/api/state`, {
      headers: { Origin: 'https://evil.example', 'X-Sidecar-Token': 'test-admin-secret' },
    });
    assert.equal(badOrigin.status, 403);

    // 3. Viewer token can read /api/state and /api/frame (200 -> 304)
    const stateRes = await fetch(`${srv.origin}/api/state`, {
      headers: { 'X-Sidecar-Token': 'test-viewer-secret' },
    });
    assert.equal(stateRes.status, 200);
    const stateJson = await stateRes.json();
    assert.equal(stateJson.windows.length, 1);

    const frame1 = await fetch(`${srv.origin}/api/frame?pid=42&window_id=99&dim=680`, {
      headers: { 'X-Sidecar-Token': 'test-viewer-secret' },
    });
    assert.equal(frame1.status, 200);
    const etag = frame1.headers.get('etag');
    assert.ok(etag && etag.startsWith('"sha1:'));

    const frame2 = await fetch(`${srv.origin}/api/frame?pid=42&window_id=99&dim=680`, {
      headers: { 'X-Sidecar-Token': 'test-viewer-secret', 'If-None-Match': etag },
    });
    assert.equal(frame2.status, 304);

    // 4. Viewer token CANNOT call mutating endpoints (403 READ_ONLY_SCOPE)
    const viewerRevoke = await fetch(`${srv.origin}/api/revoke`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'test-viewer-secret', 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(viewerRevoke.status, 403);
    assert.equal(mockBridge.isRevoked(), false);

    // 5. Admin token creates virtual display, moves window, pops out viewer, and revokes
    const createDisp = await fetch(`${srv.origin}/api/display/create`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'test-admin-secret', 'Content-Type': 'application/json' },
      body: JSON.stringify({ width: 1280, height: 800 }),
    });
    assert.equal(createDisp.status, 200);
    assert.equal(srv.ownedDisplayIds.has(7), true);

    const moveRes = await fetch(`${srv.origin}/api/window/move-to-display`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'test-admin-secret', 'Content-Type': 'application/json' },
      body: JSON.stringify({ pid: 42, windowId: 99, displayId: 7 }),
    });
    assert.equal(moveRes.status, 200);

    const popRes = await fetch(`${srv.origin}/api/popout`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'test-admin-secret', 'Content-Type': 'application/json' },
      body: JSON.stringify({ pid: 42, windowId: 99 }),
    });
    assert.equal(popRes.status, 200);
    assert.ok(lastPopoutUrl.includes('viewerToken=test-viewer-secret'));
    assert.ok(lastPopoutUrl.includes('pid=42'));

    const adminRevoke = await fetch(`${srv.origin}/api/revoke`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'test-admin-secret', 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(adminRevoke.status, 200);
    assert.equal(mockBridge.isRevoked(), true);
  } finally {
    await srv.close();
  }

  // Owned virtual display #7 must be cleaned up on close()
  assert.ok(mockBridge.calls.some((c) => c.name === 'agent_display' && c.args.action === 'remove' && c.args.display_id === 7));
});

test('Sidecar HTTP server serves cached static assets with ETag 304, validates displayId cleanly, and passes format/window_id', async () => {
  const mockBridge = createMockBridge();
  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'admin-tok',
    viewerToken: 'viewer-tok',
    bridge: mockBridge,
    allowNonMacDisplay: true,
    disableHostPreload: true,
  });

  try {
    // Static assets support ETag 304 and include modular viewport.js & updated logos
    for (const assetPath of ['/assets/viewport.js', '/assets/app.js', '/assets/logo.svg', '/assets/logo.png']) {
      const r1 = await fetch(`${srv.origin}${assetPath}`);
      assert.equal(r1.status, 200, `${assetPath} should return 200`);
      const etag = r1.headers.get('etag');
      assert.ok(etag, `${assetPath} should include ETag`);
      const r2 = await fetch(`${srv.origin}${assetPath}`, { headers: { 'If-None-Match': etag } });
      assert.equal(r2.status, 304, `${assetPath} should return 304 with matching ETag`);
    }

    // Create display, then test move-to-display with displayId: null (falls back to first display) and displayId: 0 (400)
    await fetch(`${srv.origin}/api/display/create`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'admin-tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ width: 1280, height: 800, name: '中文虚拟屏' }),
    });

    const moveNull = await fetch(`${srv.origin}/api/window/move-to-display`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'admin-tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ pid: 42, windowId: 99, displayId: null }),
    });
    assert.equal(moveNull.status, 200);

    const moveZero = await fetch(`${srv.origin}/api/window/move-to-display`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'admin-tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ pid: 42, windowId: 99, displayId: 0 }),
    });
    assert.equal(moveZero.status, 400);

    // /api/window/bring-to-front forwards optional window_id
    const front = await fetch(`${srv.origin}/api/window/bring-to-front`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'admin-tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ pid: 42, windowId: 99 }),
    });
    assert.equal(front.status, 200);
    assert.ok(
      mockBridge.calls.some((c) => c.name === 'bring_to_front' && c.args.pid === 42 && c.args.window_id === 99),
    );

    // /api/frame supports explicit format=png&nocache=1
    const pngRes = await fetch(`${srv.origin}/api/frame?pid=42&window_id=99&dim=1600&format=png&nocache=1`, {
      headers: { 'X-Sidecar-Token': 'viewer-tok' },
    });
    assert.equal(pngRes.status, 200);
    assert.equal(pngRes.headers.get('x-frame-format'), 'png');
  } finally {
    await srv.close();
  }
});

test('Sidecar HTTP server issues HttpOnly reload cookies without enabling API CSRF and preserves ownedDisplayIds on transient display errors', async () => {
  let failDisplayList = false;
  const baseBridge = createMockBridge();
  const flakyBridge = {
    ...baseBridge,
    async callTool(name, args) {
      if (name === 'agent_display' && args.action === 'list' && failDisplayList) {
        throw new Error('temporary display query failure');
      }
      return baseBridge.callTool(name, args);
    },
  };

  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'admin-reload-tok',
    viewerToken: 'viewer-reload-tok',
    bridge: flakyBridge,
    allowNonMacDisplay: true,
    disableHostPreload: true,
  });

  try {
    // 1. Unauthenticated GET / sets NO cookie and leaks NO token
    const unauthPage = await fetch(`${srv.origin}/`);
    assert.equal(unauthPage.headers.get('set-cookie'), null);
    assert.equal((await unauthPage.text()).includes('admin-reload-tok'), false);

    // 2. Authenticated GET /?token=... sets HttpOnly SameSite=Strict cookie; reload WITHOUT query param stays authenticated
    const authPage = await fetch(`${srv.origin}/?token=admin-reload-tok`);
    const adminCookie = authPage.headers.get('set-cookie');
    assert.ok(adminCookie && adminCookie.includes('agy_cu_admin=') && adminCookie.includes('HttpOnly') && adminCookie.includes('SameSite=Strict'));

    const reloadedPage = await fetch(`${srv.origin}/`, {
      headers: { Cookie: adminCookie.split(';')[0] },
    });
    assert.equal(reloadedPage.status, 200);
    assert.equal((await reloadedPage.text()).includes('admin-reload-tok'), true);

    // 3. Authenticated GET /viewer?viewerToken=... sets viewer cookie; reload WITHOUT query param stays 200
    const viewerPage = await fetch(`${srv.origin}/viewer?viewerToken=viewer-reload-tok`);
    assert.equal(viewerPage.status, 200);
    const viewerCookie = viewerPage.headers.get('set-cookie');
    assert.ok(viewerCookie && viewerCookie.includes('agy_cu_viewer=') && viewerCookie.includes('HttpOnly'));

    const reloadedViewer = await fetch(`${srv.origin}/viewer`, {
      headers: { Cookie: viewerCookie.split(';')[0] },
    });
    assert.equal(reloadedViewer.status, 200);

    // 4. Zero-CSRF check: cookies alone MUST NOT authenticate /api/* (neither GET nor POST)!
    const cookieApiGet = await fetch(`${srv.origin}/api/state`, {
      headers: { Cookie: adminCookie.split(';')[0] },
    });
    assert.equal(cookieApiGet.status, 401);

    const cookieApiPost = await fetch(`${srv.origin}/api/revoke`, {
      method: 'POST',
      headers: { Cookie: adminCookie.split(';')[0], 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(cookieApiPost.status, 401);

    // 5. Transient agent_display list failure MUST NOT drop ownedDisplayIds!
    await fetch(`${srv.origin}/api/display/create`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'admin-reload-tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ width: 1280, height: 800 }),
    });
    assert.equal(srv.ownedDisplayIds.has(7), true);

    failDisplayList = true;
    const stateWhileFlaky = await fetch(`${srv.origin}/api/state?force=1`, {
      headers: { 'X-Sidecar-Token': 'admin-reload-tok' },
    }).then((r) => r.json());
    assert.equal(stateWhileFlaky.displaysKnown, false);
    assert.equal(srv.ownedDisplayIds.has(7), true);
  } finally {
    // 6. Concurrent close() calls must be idempotent and remove display #7 exactly once
    await Promise.all([srv.close(), srv.close()]);
  }

  const removeCalls = baseBridge.calls.filter(
    (c) => c.name === 'agent_display' && c.args.action === 'remove' && c.args.display_id === 7,
  );
  assert.equal(removeCalls.length, 1);
});

test('Sidecar v0.3.0 endpoints (move-to-main, snapshot/copy, diagnostics/doctor, shared.js) enforce admin auth and validation', async () => {
  const baseBridge = createMockBridge();
  const extendedBridge = {
    ...baseBridge,
    async callTool(name, args) {
      if (name === 'get_screen_size') {
        baseBridge.calls.push({ name, args });
        return { structuredContent: { width: 1512, height: 982 } };
      }
      return baseBridge.callTool(name, args);
    },
    async runCli(args) {
      if (args[0] === 'doctor') {
        return { stdout: 'cua-driver doctor: all checks passed', stderr: '' };
      }
      return { stdout: '', stderr: '' };
    },
  };

  let copiedBytes = 0;
  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm-v3',
    viewerToken: 'view-v3',
    bridge: extendedBridge,
    allowNonMacDisplay: true,
    disableHostPreload: true,
    copyPngToClipboard: async (buf) => {
      copiedBytes = buf.length;
      return { copied: true, bytes: buf.length };
    },
  });

  try {
    // 1. /assets/shared.js serves cleanly and runs adaptive FPS + HUD meter without DOM
    const sharedRes = await fetch(`${srv.origin}/assets/shared.js`);
    assert.equal(sharedRes.status, 200);
    const sharedSrc = await sharedRes.text();
    const sandbox = { performance: { now: () => 1000 } };
    new Function('window', 'performance', sharedSrc)(sandbox, sandbox.performance);
    assert.ok(sandbox.AgyCuShared && typeof sandbox.AgyCuShared.computeAdaptiveDelay === 'function');
    const st = { fpsMode: 'auto', fps: 30, effectiveFps: 30, ewmaLatencyMs: 80, consecutive304: 0 };
    const delayActive = sandbox.AgyCuShared.computeAdaptiveDelay(st, 80, false);
    assert.equal(delayActive, 0);
    assert.ok(st.effectiveFps >= 10);
    st.consecutive304 = 9;
    sandbox.AgyCuShared.computeAdaptiveDelay(st, 40, true);
    assert.equal(st.effectiveFps, 2);

    // 2. Viewer token MUST be rejected on all new mutating endpoints (403)
    for (const path of ['/api/window/move-to-main', '/api/snapshot/copy', '/api/diagnostics/doctor', '/api/activity/clear', '/api/pip/pin']) {
      const r = await fetch(`${srv.origin}${path}`, {
        method: 'POST',
        headers: { 'X-Sidecar-Token': 'view-v3', 'Content-Type': 'application/json' },
        body: '{}',
      });
      assert.equal(r.status, 403, `${path} must reject read-only viewer token`);
    }

    // 3. Invalid pid/windowId fail closed with 400
    const badMove = await fetch(`${srv.origin}/api/window/move-to-main`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-v3', 'Content-Type': 'application/json' },
      body: JSON.stringify({ pid: -1, windowId: 99 }),
    });
    assert.equal(badMove.status, 400);

    const badCopy = await fetch(`${srv.origin}/api/snapshot/copy`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-v3', 'Content-Type': 'application/json' },
      body: JSON.stringify({ pid: 42 }),
    });
    assert.equal(badCopy.status, 400);

    // 4. Valid move-to-main centers window on primary screen and focuses it
    const okMove = await fetch(`${srv.origin}/api/window/move-to-main`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-v3', 'Content-Type': 'application/json' },
      body: JSON.stringify({ pid: 42, windowId: 99 }),
    }).then((r) => r.json());
    assert.equal(okMove.ok, true);
    assert.ok(okMove.frame.x > 0 && okMove.frame.y >= 72);
    assert.ok(extendedBridge.calls.some((c) => c.name === 'set_window_frame' && c.args.pid === 42));
    assert.ok(extendedBridge.calls.some((c) => c.name === 'bring_to_front' && c.args.pid === 42));

    // 5. Valid snapshot/copy captures lossless PNG and invokes clipboard bridge
    const okCopy = await fetch(`${srv.origin}/api/snapshot/copy`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-v3', 'Content-Type': 'application/json' },
      body: JSON.stringify({ pid: 42, windowId: 99 }),
    }).then((r) => r.json());
    assert.equal(okCopy.ok, true);
    assert.equal(okCopy.copied, true);
    assert.ok(copiedBytes > 0);

    // 6. Valid diagnostics/doctor returns doctor output
    const okDoc = await fetch(`${srv.origin}/api/diagnostics/doctor`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-v3', 'Content-Type': 'application/json' },
      body: '{}',
    }).then((r) => r.json());
    assert.equal(okDoc.ok, true);
    assert.equal(okDoc.healthy, true);
    assert.equal(okDoc.exitCode, 0);
    assert.match(okDoc.stdout, /all checks passed/);
  } finally {
    await srv.close();
  }
});

test('Sidecar preserves non-zero doctor output, coalesces concurrent listTools, and verifies UI i18n/CSS invariants', async () => {
  let listToolsCalls = 0;
  const baseBridge = createMockBridge();
  const bridge = {
    ...baseBridge,
    async listTools() {
      listToolsCalls += 1;
      await new Promise((r) => setTimeout(r, 25));
      return [{ name: 'list_windows', description: 'List windows', inputSchema: { type: 'object', properties: {} } }];
    },
    async runCli(args, opts = {}) {
      if (args[0] === 'doctor') {
        if (opts.allowNonZeroExit) {
          return { stdout: '[fail] screen recording missing', stderr: 'grant TCC', exitCode: 1 };
        }
        const err = new Error('exit 1');
        err.code = 1;
        err.stdout = '[fail] screen recording missing';
        throw err;
      }
      return { stdout: '', stderr: '', exitCode: 0 };
    },
  };

  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm-coal',
    viewerToken: 'view-coal',
    bridge,
    disableHostPreload: true,
    enableAutoUpdateCheck: false,
  });

  try {
    // 1. Concurrent /api/settings + /api/diagnostics on cold cache coalesce into ONE bridge.listTools() call
    const [setRes, diagRes] = await Promise.all([
      fetch(`${srv.origin}/api/settings`, { headers: { 'X-Sidecar-Token': 'adm-coal' } }).then((r) => r.json()),
      fetch(`${srv.origin}/api/diagnostics`, { headers: { 'X-Sidecar-Token': 'adm-coal' } }).then((r) => r.json()),
    ]);
    assert.equal(setRes.ok, true);
    assert.equal(diagRes.ok, true);
    assert.equal(listToolsCalls, 1, 'Concurrent /api/settings + /api/diagnostics must coalesce cold listTools RPC');

    // 2. Non-zero doctor exit returns healthy:false with full diagnostic output instead of HTTP 500
    const docRes = await fetch(`${srv.origin}/api/diagnostics/doctor`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-coal', 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(docRes.status, 200);
    const docJson = await docRes.json();
    assert.equal(docJson.ok, true);
    assert.equal(docJson.healthy, false);
    assert.equal(docJson.exitCode, 1);
    assert.match(docJson.stdout, /screen recording missing/);

    // 3. Static CSS & i18n integrity checks (prevent cascade and missing-key regressions)
    const [pipCss, i18nJs, appJs, pipJs, settingsJs, indexHtml, viewerHtml, pipHtml, settingsHtml] = await Promise.all([
      fetch(`${srv.origin}/assets/pip.css`).then((r) => r.text()),
      fetch(`${srv.origin}/assets/i18n.js`).then((r) => r.text()),
      fetch(`${srv.origin}/assets/app.js`).then((r) => r.text()),
      fetch(`${srv.origin}/assets/pip.js`).then((r) => r.text()),
      fetch(`${srv.origin}/assets/settings.js`).then((r) => r.text()),
      fetch(`${srv.origin}/?token=adm-coal`).then((r) => r.text()),
      fetch(`${srv.origin}/viewer?viewerToken=view-coal`).then((r) => r.text()),
      fetch(`${srv.origin}/pip?token=adm-coal`).then((r) => r.text()),
      fetch(`${srv.origin}/settings?token=adm-coal`).then((r) => r.text()),
    ]);

    const pipBtnIdx = pipCss.indexOf('.pip-btn {');
    const pipMediaIdx = pipCss.indexOf('@media (max-width: 248px)');
    assert.ok(pipBtnIdx > 0 && pipMediaIdx > pipBtnIdx, 'pip.css @media (max-width: 248px) MUST appear after .pip-btn');

    const zhBlock = i18nJs.slice(i18nJs.indexOf("'zh-CN': {"), i18nJs.indexOf('en: {'));
    const enBlock = i18nJs.slice(i18nJs.indexOf('en: {'), i18nJs.indexOf('let currentPref'));
    const getKeys = (b) => new Set([...b.matchAll(/'([a-z0-9_.-]+)'\s*:/g)].map((m) => m[1]));
    const zhKeys = getKeys(zhBlock);
    const enKeys = getKeys(enBlock);
    assert.equal(zhKeys.size, enKeys.size, 'zh-CN and en dictionaries must have exact key parity');
    for (const k of zhKeys) assert.ok(enKeys.has(k), `Missing en key: ${k}`);

    for (const src of [appJs, pipJs, settingsJs, indexHtml, viewerHtml, pipHtml, settingsHtml]) {
      assert.doesNotMatch(src, /powertools/i, 'User-facing UI assets must not mention third-party Powertools');
      for (const m of src.matchAll(/\bt\(\s*'([a-z0-9_.-]+)'/g)) {
        assert.ok(zhKeys.has(m[1]) && enKeys.has(m[1]), `Missing i18n key in JS: ${m[1]}`);
      }
      for (const m of src.matchAll(/data-(?:i18n|i18n-title|i18n-placeholder|i18n-aria|tip-key)="([a-z0-9_.-]+)"/g)) {
        assert.ok(zhKeys.has(m[1]) && enKeys.has(m[1]), `Missing i18n key in HTML: ${m[1]}`);
      }
    }
    assert.doesNotMatch(i18nJs, /powertools/i, 'i18n copy must not mention third-party Powertools');
  } finally {
    await srv.close();
  }
});

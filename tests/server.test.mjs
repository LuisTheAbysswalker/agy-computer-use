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

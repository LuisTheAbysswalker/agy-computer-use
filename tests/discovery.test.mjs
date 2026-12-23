import test from 'node:test';
import assert from 'node:assert/strict';
import { DiscoveryService, analyzeTargets, normalizePermissions } from '../src/cua/discovery.mjs';

test('analyzeTargets filters noise, detects virtual display membership, and prioritizes virtual-display windows', () => {
  const res = analyzeTargets({
    displays: [{ display_id: 8, name: 'Agent Desktop', x: -1280, y: 0, width: 1280, height: 800 }],
    windows: [
      // Noise: sharing indicator
      {
        pid: 10,
        window_id: 1,
        app_name: 'Calculator',
        title: 'Window',
        kind: 'window_sharing_indicator',
        is_on_screen: true,
        bounds: { x: 100, y: 100, width: 66, height: 20 },
      },
      // Noise: off-screen non-virtual window
      {
        pid: 11,
        window_id: 2,
        app_name: 'TextEdit',
        title: 'Save Panel Accessory View',
        is_on_screen: false,
        bounds: { x: 500, y: 500, width: 700, height: 64 },
      },
      // Host app on primary screen
      {
        pid: 20,
        window_id: 3,
        app_name: 'Antigravity',
        title: 'Main IDE',
        is_on_screen: true,
        z_index: 0,
        bounds: { x: 100, y: 100, width: 1400, height: 900 },
      },
      // Normal background app on primary screen
      {
        pid: 30,
        window_id: 4,
        app_name: 'Calculator',
        title: 'Calculator',
        is_on_screen: true,
        z_index: 1,
        bounds: { x: 200, y: 200, width: 230, height: 408 },
      },
      // App running inside virtual display #8
      {
        pid: 40,
        window_id: 5,
        app_name: 'TextEdit',
        title: 'Untitled',
        is_on_screen: true,
        z_index: 2,
        bounds: { x: -1200, y: 60, width: 800, height: 600 },
      },
    ],
    sessions: [
      { session: 'agent-1', client_kind: 'mcp', state: 'active', idle_seconds: 2 },
      { session: 'old', client_kind: 'cli', state: 'ended', idle_seconds: 99 },
    ],
  });

  assert.equal(res.windows.length, 3);
  assert.equal(res.windows[0].appName, 'TextEdit');
  assert.equal(res.windows[0].inVirtualDisplay, true);
  assert.equal(res.windows[0].displayId, 8);
  assert.equal(res.windows[1].appName, 'Calculator');
  assert.equal(res.windows[2].appName, 'Antigravity');
  assert.deepEqual(res.recommendedTarget, { pid: 40, windowId: 5 });
  assert.equal(res.sessions.length, 1);
  assert.equal(res.sessions[0].session, 'agent-1');
});

test('normalizePermissions handles snake_case and camelCase payloads and fails closed on empty/unknown', () => {
  assert.deepEqual(
    normalizePermissions({ accessibility: true, screen_recording: false }),
    { accessibility: true, screenRecording: false, raw: { accessibility: true, screen_recording: false } },
  );
  // cua-driver 0.84.1+ optional probes are preserved when boolean and omitted when absent/null
  const raw0841 = {
    accessibility: true,
    screen_recording: true,
    input_monitoring: false,
    secure_event_input_enabled: true,
  };
  assert.deepEqual(normalizePermissions(raw0841), {
    accessibility: true,
    screenRecording: true,
    inputMonitoring: false,
    secureEventInputEnabled: true,
    raw: raw0841,
  });
  const rawUnknownSecure = {
    accessibility: true,
    screen_recording: true,
    input_monitoring: true,
    secure_event_input_enabled: null,
  };
  assert.deepEqual(normalizePermissions(rawUnknownSecure), {
    accessibility: true,
    screenRecording: true,
    inputMonitoring: true,
    raw: rawUnknownSecure,
  });
  // Fail closed: unrecognized payloads must NOT fabricate accessibility:true / screenRecording:true
  assert.equal(normalizePermissions({}), null);
  assert.equal(normalizePermissions({ unrelated: 'x' }), null);
  assert.equal(normalizePermissions(null), null);
});

test('DiscoveryService invalidation prevents stale in-flight poll from poisoning cache', async () => {
  let resolveFirst;
  let listCalls = 0;
  const mockBridge = {
    getStatus: () => ({ binaryFound: true, connected: true }),
    async callTool(name) {
      if (name === 'list_windows') {
        listCalls += 1;
        if (listCalls === 1) {
          return new Promise((r) => {
            resolveFirst = () =>
              r({
                structuredContent: {
                  windows: [
                    { pid: 1, window_id: 1, app_name: 'OldApp', title: 'Old', is_on_screen: true, bounds: { x: 0, y: 0, width: 300, height: 300 } },
                  ],
                },
              });
          });
        }
        return {
          structuredContent: {
            windows: [
              { pid: 2, window_id: 2, app_name: 'NewApp', title: 'New', is_on_screen: true, bounds: { x: 0, y: 0, width: 300, height: 300 } },
            ],
          },
        };
      }
      if (name === 'agent_display') return { structuredContent: { displays: [] } };
      if (name === 'list_sessions') return { structuredContent: { sessions: [] } };
      if (name === 'check_permissions') return { structuredContent: { accessibility: true, screen_recording: true } };
      return { structuredContent: {} };
    },
  };

  const svc = new DiscoveryService(mockBridge, { cacheTtlMs: 5_000 });
  const stalePromise = svc.getSnapshot();
  // Mutation invalidates while first fetch is still in flight
  svc.invalidate();
  const freshSnap = await svc.getSnapshot({ force: true });
  assert.equal(freshSnap.windows[0].appName, 'NewApp');

  // Now the older in-flight response finishes — it MUST NOT overwrite the fresh cache!
  resolveFirst();
  await stalePromise;

  const cachedSnap = await svc.getSnapshot();
  assert.equal(cachedSnap.windows[0].appName, 'NewApp');
});

test('DiscoveryService prefers cross-lease daemon sessions and flags displaysKnown=false on display query failure', async () => {
  const mockBridge = {
    getStatus: () => ({ binaryFound: true, connected: true }),
    async listDaemonSessions() {
      return [{ session: 'external-agent', state: 'active', client_kind: 'mcp', idle_seconds: 0 }];
    },
    async callTool(name) {
      if (name === 'list_windows') return { structuredContent: { windows: [] } };
      if (name === 'agent_display') throw new Error('transient display timeout');
      if (name === 'check_permissions') return { structuredContent: { accessibility: true, screen_recording: true } };
      return { structuredContent: {} };
    },
  };

  const svc = new DiscoveryService(mockBridge, { cacheTtlMs: 0 });
  const snap = await svc.getSnapshot();
  assert.equal(snap.displaysKnown, false);
  assert.equal(snap.sessions.length, 1);
  assert.equal(snap.sessions[0].session, 'external-agent');
});

test('DiscoveryService caches granted permissions and daemon sessions within TTL, but never caches missing permissions', async () => {
  let permCalls = 0;
  let sessionCalls = 0;
  let grantPerms = true;
  const mockBridge = {
    getStatus: () => ({ binaryFound: true, connected: true }),
    async listDaemonSessions() {
      sessionCalls += 1;
      return [{ session: 's1', state: 'active', idle_seconds: 1 }];
    },
    async callTool(name) {
      if (name === 'list_windows') return { structuredContent: { windows: [] } };
      if (name === 'agent_display') return { structuredContent: { displays: [] } };
      if (name === 'check_permissions') {
        permCalls += 1;
        return { structuredContent: { accessibility: grantPerms, screen_recording: true } };
      }
      return { structuredContent: {} };
    },
  };

  const svc = new DiscoveryService(mockBridge, {
    cacheTtlMs: 0,
    permissionsTtlMs: 10_000,
    sessionsTtlMs: 10_000,
  });

  await svc.getSnapshot();
  await svc.getSnapshot();
  assert.equal(permCalls, 1, 'Granted permissions should be reused across non-forced snapshots');
  assert.equal(sessionCalls, 1, 'Daemon sessions should be reused within sessionsTtlMs');

  // Force refresh bypasses both caches
  await svc.getSnapshot({ force: true });
  assert.equal(permCalls, 2);
  assert.equal(sessionCalls, 2);

  // Missing permission must NEVER be cached
  grantPerms = false;
  svc.invalidate();
  await svc.getSnapshot();
  await svc.getSnapshot();
  assert.equal(permCalls, 4, 'Missing permissions must be re-checked on every snapshot');
});

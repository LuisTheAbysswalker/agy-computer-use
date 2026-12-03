import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeTargets, normalizePermissions } from '../src/cua/discovery.mjs';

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

test('normalizePermissions handles snake_case and camelCase payloads', () => {
  assert.deepEqual(
    normalizePermissions({ accessibility: true, screen_recording: false }),
    { accessibility: true, screenRecording: false, raw: { accessibility: true, screen_recording: false } },
  );
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { FrameCaptureService, clampDimension } from '../src/cua/capture.mjs';
import { CuaError } from '../src/cua/bridge.mjs';

test('clampDimension enforces safe pixel bounds', () => {
  assert.equal(clampDimension(10), 240);
  assert.equal(clampDimension(99999), 2560);
  assert.equal(clampDimension('bad', 680), 680);
  assert.equal(clampDimension(1200), 1200);
});

test('FrameCaptureService coalesces concurrent requests and deduplicates identical frames via ETag', async () => {
  const fakePng = Buffer.from('fake-png-frame-bytes-1234567890');
  let callCount = 0;
  let lastArgs = null;

  const mockBridge = {
    async callTool(name, args) {
      callCount += 1;
      lastArgs = { name, args };
      await new Promise((r) => setTimeout(r, 25));
      return {
        content: [{ type: 'image', mimeType: 'image/png', data: fakePng.toString('base64') }],
        structuredContent: { screenshot_width: 640, screenshot_height: 400 },
      };
    },
  };

  const svc = new FrameCaptureService(mockBridge);

  // Two simultaneous captures for the same target should coalesce into 1 bridge call
  const [f1, f2] = await Promise.all([
    svc.capture({ pid: 100, windowId: 200, maxDimension: 680 }),
    svc.capture({ pid: 100, windowId: 200, maxDimension: 680 }),
  ]);

  assert.equal(callCount, 1);
  assert.equal(lastArgs.name, 'get_window_state');
  assert.equal(lastArgs.args.display_only, true);
  assert.equal(lastArgs.args.include_accessibility_tree, false);
  assert.equal(lastArgs.args.include_screenshot, true);
  assert.equal(f1.notModified, false);
  assert.equal(f1.etag, f2.etag);
  assert.deepEqual(f1.buffer, fakePng);

  // Next capture with matching If-None-Match returns notModified: true and records bytesSaved
  const f3 = await svc.capture({
    pid: 100,
    windowId: 200,
    maxDimension: 680,
    ifNoneMatch: f1.etag,
  });
  assert.equal(f3.notModified, true);
  assert.equal(f3.etag, f1.etag);

  const stats = svc.getStats();
  assert.equal(stats.coalescedHits, 1);
  assert.equal(stats.dedup304Hits, 1);
  assert.equal(stats.bytesSaved, fakePng.length);
});

test('FrameCaptureService rejects invalid pid/windowId fail-closed', async () => {
  const svc = new FrameCaptureService({ callTool: async () => ({}) });
  await assert.rejects(
    () => svc.capture({ pid: 0, windowId: 10 }),
    (err) => err instanceof CuaError && err.code === 'INVALID_TARGET',
  );
});

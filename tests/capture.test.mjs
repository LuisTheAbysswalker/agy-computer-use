import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FrameCaptureService,
  clampDimension,
  clampJpegQuality,
  normalizeFrameFormat,
} from '../src/cua/capture.mjs';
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

test('FrameCaptureService streams JPEG with max_image_dimension, supports lossless PNG, and uses micro-cache cleanly', async () => {
  const seenCalls = [];
  const mockBridge = {
    async callTool(name, args) {
      seenCalls.push({ name, args });
      const payload = Buffer.from(`frame-${seenCalls.length}-${args.screenshot_format}`);
      return {
        content: [
          {
            type: 'image',
            mimeType: args.screenshot_format === 'png' ? 'image/png' : 'image/jpeg',
            data: payload.toString('base64'),
          },
        ],
        structuredContent: { screenshot_width: args.max_image_dimension || args.max_dimension, screenshot_height: 900 },
      };
    },
  };

  assert.equal(normalizeFrameFormat('PNG'), 'png');
  assert.equal(normalizeFrameFormat('webp'), 'jpeg');
  assert.equal(clampJpegQuality(10), 30);
  assert.equal(clampJpegQuality(999), 95);

  const svc = new FrameCaptureService(mockBridge, { microCacheTtlMs: 250 });

  // Default live stream uses JPEG + max_image_dimension + screenshot_quality (no removed legacy max_dimension)
  const f1 = await svc.capture({ pid: 10, windowId: 20, maxDimension: 1600 });
  assert.equal(seenCalls.length, 1);
  assert.equal(seenCalls[0].args.screenshot_format, 'jpeg');
  assert.equal(seenCalls[0].args.screenshot_quality, 82);
  assert.equal('max_dimension' in seenCalls[0].args, false, 'modernArgs must omit removed max_dimension for cua-driver 0.82+ compatibility');
  assert.equal(seenCalls[0].args.max_image_dimension, 1600);
  assert.equal(f1.format, 'jpeg');

  // Immediate second caller hits micro-cache without calling bridge again
  const f2 = await svc.capture({ pid: 10, windowId: 20, maxDimension: 1600 });
  assert.equal(seenCalls.length, 1);
  assert.equal(svc.getStats().microCacheHits, 1);
  assert.equal(f2.etag, f1.etag);

  // bypassMicroCache or PNG snapshot triggers a fresh capture without screenshot_quality
  const fPng = await svc.capture({
    pid: 10,
    windowId: 20,
    maxDimension: 1600,
    format: 'png',
    bypassMicroCache: true,
  });
  assert.equal(seenCalls.length, 2);
  assert.equal(seenCalls[1].args.screenshot_format, 'png');
  assert.equal('screenshot_quality' in seenCalls[1].args, false);
  assert.equal(fPng.mimeType, 'image/png');

  // clearCache forces fresh fetch on next identical request
  svc.clearCache();
  await svc.capture({ pid: 10, windowId: 20, maxDimension: 1600 });
  assert.equal(seenCalls.length, 3);
});

test('FrameCaptureService fails closed on legacy pre-0.88 schemas, reports truthful format, and forwards capture_timeout_ms & region', async () => {
  const seenCalls = [];
  const legacyBridge = {
    async callTool(name, args) {
      seenCalls.push(args);
      if ('screenshot_format' in args || 'max_image_dimension' in args) {
        throw new CuaError('INVALID_ARGUMENT', 'unknown field `screenshot_format` (additionalProperties: false)');
      }
      return { content: [] };
    },
  };

  // Legacy <= 0.81 max_dimension fallback was intentionally dropped in v0.8.0 (cua-driver >= 0.88.0):
  // incompatible schemas must fail closed without retrying legacy max_dimension.
  const legacySvc = new FrameCaptureService(legacyBridge, { microCacheTtlMs: 0 });
  await assert.rejects(
    () => legacySvc.capture({ pid: 5, windowId: 6, maxDimension: 680, format: 'jpeg' }),
    (err) => err instanceof CuaError && err.code === 'INVALID_ARGUMENT',
  );
  assert.equal(seenCalls.length, 1);
  assert.equal('max_dimension' in seenCalls[0], false);
  assert.equal(seenCalls[0].max_image_dimension, 680);
  assert.equal(seenCalls[0].screenshot_format, 'jpeg');
  assert.ok(Number.isInteger(seenCalls[0].capture_timeout_ms) && seenCalls[0].capture_timeout_ms >= 500);

  // Truthful format reporting + optional region crop (bypasses micro-cache) & capture_timeout_ms
  const modernCalls = [];
  const fakePng = Buffer.from('truthful-png-bytes');
  const modernBridge = {
    async callTool(name, args) {
      modernCalls.push(args);
      return {
        content: [{ type: 'image', mimeType: 'image/png', data: fakePng.toString('base64') }],
        structuredContent: {
          screenshot_width: 320,
          screenshot_height: 200,
          ...(args.region ? { screenshot_region: args.region } : {}),
        },
      };
    },
  };

  const svc = new FrameCaptureService(modernBridge, { microCacheTtlMs: 250 });
  const frame1 = await svc.capture({
    pid: 5,
    windowId: 6,
    maxDimension: 680,
    format: 'jpeg',
    captureTimeoutMs: 2400,
  });
  assert.equal(modernCalls.length, 1);
  assert.equal(modernCalls[0].screenshot_format, 'jpeg');
  assert.equal(modernCalls[0].capture_timeout_ms, 2400);
  assert.equal('region' in modernCalls[0], false);
  assert.equal(frame1.mimeType, 'image/png');
  assert.equal(frame1.format, 'png');

  const cropRegion = { x: 10, y: 20, width: 320, height: 200 };
  const frameCrop1 = await svc.capture({
    pid: 5,
    windowId: 6,
    maxDimension: 680,
    format: 'png',
    region: cropRegion,
    captureTimeoutMs: 3100,
  });
  const frameCrop2 = await svc.capture({
    pid: 5,
    windowId: 6,
    maxDimension: 680,
    format: 'png',
    region: cropRegion,
    captureTimeoutMs: 3100,
  });
  assert.equal(modernCalls.length, 3, 'region crops must bypass micro-cache');
  assert.deepEqual(modernCalls[1].region, cropRegion);
  assert.equal(modernCalls[1].capture_timeout_ms, 3100);
  assert.deepEqual(frameCrop1.region, cropRegion);
  assert.deepEqual(frameCrop2.region, cropRegion);
});

test('FrameCaptureService succeeds on strict cua-driver 0.82+ schema that rejects legacy max_dimension', async () => {
  const seenCalls = [];
  const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const strictV084Bridge = {
    async callTool(name, args) {
      seenCalls.push(args);
      if ('max_dimension' in args) {
        throw new CuaError('INVALID_ARGUMENT', 'unknown field `max_dimension` (additionalProperties: false)');
      }
      return {
        content: [{ type: 'image', mimeType: 'image/jpeg', data: fakeJpeg.toString('base64') }],
        structuredContent: { screenshot_width: args.max_image_dimension, screenshot_height: 600 },
      };
    },
  };
  const svc = new FrameCaptureService(strictV084Bridge, { microCacheTtlMs: 0 });
  const frame = await svc.capture({ pid: 42, windowId: 99, maxDimension: 960, format: 'jpeg', quality: 80 });
  assert.equal(seenCalls.length, 1);
  assert.equal(seenCalls[0].max_image_dimension, 960);
  assert.equal('max_dimension' in seenCalls[0], false);
  assert.equal(frame.format, 'jpeg');
});

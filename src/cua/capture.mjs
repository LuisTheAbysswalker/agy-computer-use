// Coalesced, ETag-deduplicated zero-interference window frame capture (`src/cua/capture.mjs`).

import { createHash } from 'node:crypto';
import {
  CAPTURE_TIMEOUT_MS,
  DEFAULT_COMPACT_DIMENSION,
  MAX_FRAME_CACHE_ENTRIES,
  MAX_FRAME_DIMENSION,
  MIN_FRAME_DIMENSION,
} from '../shared/constants.mjs';
import { CuaError, extractStructuredContent } from './bridge.mjs';

export function clampDimension(value, fallback = DEFAULT_COMPACT_DIMENSION) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.max(MIN_FRAME_DIMENSION, Math.min(MAX_FRAME_DIMENSION, Math.round(n)));
}

export class FrameCaptureService {
  #bridge;
  #timeoutMs;
  #inFlight = new Map();
  #cache = new Map();
  #stats = {
    totalRequests: 0,
    totalCaptures: 0,
    coalescedHits: 0,
    dedup304Hits: 0,
    bytesSaved: 0,
    lastLatencyMs: 0,
    latencySamples: [],
  };

  constructor(bridge, { timeoutMs = CAPTURE_TIMEOUT_MS } = {}) {
    this.#bridge = bridge;
    this.#timeoutMs = timeoutMs;
  }

  getStats() {
    const samples = this.#stats.latencySamples;
    const avgLatencyMs =
      samples.length > 0
        ? Math.round(samples.reduce((sum, x) => sum + x, 0) / samples.length)
        : 0;
    return {
      totalRequests: this.#stats.totalRequests,
      totalCaptures: this.#stats.totalCaptures,
      coalescedHits: this.#stats.coalescedHits,
      dedup304Hits: this.#stats.dedup304Hits,
      bytesSaved: this.#stats.bytesSaved,
      lastLatencyMs: Math.round(this.#stats.lastLatencyMs),
      avgLatencyMs,
    };
  }

  /**
   * Capture a window frame using `display_only: true` and `include_accessibility_tree: false`.
   * Coalesces concurrent requests for the same (pid, windowId, maxDimension) and returns
   * `notModified: true` when the frame hash matches `ifNoneMatch`.
   */
  async capture({ pid, windowId, maxDimension = DEFAULT_COMPACT_DIMENSION, ifNoneMatch = '' }) {
    const numPid = Number(pid);
    const numWid = Number(windowId);
    if (!Number.isInteger(numPid) || numPid <= 0 || !Number.isInteger(numWid) || numWid <= 0) {
      throw new CuaError('INVALID_TARGET', 'pid and windowId must be positive integers');
    }

    const dim = clampDimension(maxDimension);
    const key = `${numPid}:${numWid}:${dim}`;
    this.#stats.totalRequests += 1;

    let capturePromise = this.#inFlight.get(key);
    if (capturePromise) {
      this.#stats.coalescedHits += 1;
    } else {
      capturePromise = this.#performCapture(numPid, numWid, dim).finally(() => {
        this.#inFlight.delete(key);
      });
      this.#inFlight.set(key, capturePromise);
    }

    const frame = await capturePromise;
    if (ifNoneMatch && normalizeEtag(ifNoneMatch) === frame.etag) {
      this.#stats.dedup304Hits += 1;
      this.#stats.bytesSaved += frame.buffer.length;
      return {
        notModified: true,
        etag: frame.etag,
        width: frame.width,
        height: frame.height,
        mimeType: frame.mimeType,
        latencyMs: frame.latencyMs,
        capturedAt: frame.capturedAt,
      };
    }

    return {
      notModified: false,
      ...frame,
    };
  }

  async #performCapture(pid, windowId, maxDimension) {
    const startedAt = performance.now();
    const res = await this.#bridge.callTool(
      'get_window_state',
      {
        pid,
        window_id: windowId,
        include_accessibility_tree: false,
        include_screenshot: true,
        display_only: true,
        max_dimension: maxDimension,
      },
      { timeoutMs: this.#timeoutMs },
    );
    const latencyMs = performance.now() - startedAt;

    const imgBlock = (res?.content || []).find((c) => c.type === 'image' && c.data);
    const meta = extractStructuredContent(res) || {};
    const b64 = imgBlock?.data || meta.screenshot_png_b64 || '';
    if (!b64) {
      throw new CuaError(
        'EMPTY_FRAME',
        'cua-driver returned no image payload (check Screen Recording permission or window visibility)',
      );
    }

    const buffer = Buffer.from(b64, 'base64');
    const mimeType = imgBlock?.mimeType || meta.screenshot_mime_type || 'image/png';
    const digest = createHash('sha1').update(buffer).digest('hex').slice(0, 16);
    const etag = `"sha1:${digest}"`;

    this.#stats.totalCaptures += 1;
    this.#stats.lastLatencyMs = latencyMs;
    this.#stats.latencySamples.push(latencyMs);
    if (this.#stats.latencySamples.length > 24) {
      this.#stats.latencySamples.shift();
    }

    const frame = {
      buffer,
      mimeType,
      etag,
      width: Number(meta.screenshot_width || 0),
      height: Number(meta.screenshot_height || 0),
      latencyMs: Math.round(latencyMs),
      capturedAt: Date.now(),
    };

    const cacheKey = `${pid}:${windowId}:${maxDimension}`;
    this.#cache.delete(cacheKey);
    this.#cache.set(cacheKey, frame);
    while (this.#cache.size > MAX_FRAME_CACHE_ENTRIES) {
      const oldest = this.#cache.keys().next().value;
      this.#cache.delete(oldest);
    }

    return frame;
  }
}

function normalizeEtag(headerVal) {
  return String(headerVal || '')
    .trim()
    .replace(/^W\//i, '');
}

// Coalesced, micro-cached, ETag-deduplicated zero-interference window frame capture (`src/cua/capture.mjs`).

import { createHash } from 'node:crypto';
import {
  CAPTURE_TIMEOUT_MS,
  DEFAULT_COMPACT_DIMENSION,
  DEFAULT_JPEG_QUALITY,
  DEFAULT_STREAM_FORMAT,
  FRAME_MICRO_CACHE_TTL_MS,
  MAX_FRAME_CACHE_ENTRIES,
  MAX_FRAME_DIMENSION,
  MAX_JPEG_QUALITY,
  MIN_FRAME_DIMENSION,
  MIN_JPEG_QUALITY,
} from '../shared/constants.mjs';
import { CuaError, extractStructuredContent } from './bridge.mjs';

export const MIN_CAPTURE_TIMEOUT_MS = 500;
export const MAX_CAPTURE_TIMEOUT_MS = 30_000;

export function clampDimension(value, fallback = DEFAULT_COMPACT_DIMENSION) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.max(MIN_FRAME_DIMENSION, Math.min(MAX_FRAME_DIMENSION, Math.round(n)));
}

export function normalizeFrameFormat(raw = DEFAULT_STREAM_FORMAT) {
  const val = String(raw || DEFAULT_STREAM_FORMAT).trim().toLowerCase();
  if (val === 'png') return 'png';
  return 'jpeg';
}

export function clampJpegQuality(value, fallback = DEFAULT_JPEG_QUALITY) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.max(MIN_JPEG_QUALITY, Math.min(MAX_JPEG_QUALITY, Math.round(n)));
}

export function clampCaptureTimeoutMs(value, fallback = CAPTURE_TIMEOUT_MS) {
  if (
    value === null ||
    value === undefined ||
    typeof value === 'boolean' ||
    (typeof value === 'string' && !value.trim())
  ) {
    return fallback;
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.max(MIN_CAPTURE_TIMEOUT_MS, Math.min(MAX_CAPTURE_TIMEOUT_MS, Math.round(n)));
}

export function normalizeCaptureRegion(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const fields = [raw.x, raw.y, raw.width, raw.height];
  for (const v of fields) {
    if (v === null || v === undefined || typeof v === 'boolean' || (typeof v === 'string' && !v.trim())) {
      return null;
    }
  }
  const x = Number(raw.x);
  const y = Number(raw.y);
  const width = Number(raw.width);
  const height = Number(raw.height);
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    x < 0 ||
    y < 0 ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  return { x, y, width, height };
}

export class FrameCaptureService {
  #bridge;
  #timeoutMs;
  #microCacheTtlMs;
  #nativeFrameProvider = null;
  #cacheGen = 0;
  #inFlight = new Map();
  #cache = new Map();
  #stats = {
    totalRequests: 0,
    totalCaptures: 0,
    nativeStreamHits: 0,
    coalescedHits: 0,
    microCacheHits: 0,
    dedup304Hits: 0,
    bytesSaved: 0,
    lastLatencyMs: 0,
    latencySamples: [],
    lastTimingsMs: null,
    lastCaptureBackend: null,
    lastCaptureTimedOut: false,
  };

  constructor(
    bridge,
    { timeoutMs = CAPTURE_TIMEOUT_MS, microCacheTtlMs = FRAME_MICRO_CACHE_TTL_MS, nativeFrameProvider = null } = {},
  ) {
    this.#bridge = bridge;
    this.#timeoutMs = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Math.round(Number(timeoutMs)) : CAPTURE_TIMEOUT_MS;
    this.#microCacheTtlMs = Math.max(0, Number(microCacheTtlMs) || 0);
    this.#nativeFrameProvider = typeof nativeFrameProvider === 'function' ? nativeFrameProvider : null;
  }

  setNativeFrameProvider(providerFn) {
    this.#nativeFrameProvider = typeof providerFn === 'function' ? providerFn : null;
  }

  clearCache() {
    this.#cacheGen += 1;
    this.#cache.clear();
    this.#inFlight.clear();
  }

  /**
   * Retained as a no-op compatibility hook for bridge reconnect listeners
   * (`cua-driver >= 0.88.0` always uses the modern `max_image_dimension` schema).
   */
  resetDriverSchema() {}

  getStats() {
    const samples = this.#stats.latencySamples;
    const avgLatencyMs =
      samples.length > 0
        ? Math.round(samples.reduce((sum, x) => sum + x, 0) / samples.length)
        : 0;
    let p50LatencyMs = 0;
    let p95LatencyMs = 0;
    if (samples.length > 0) {
      const sorted = [...samples].sort((a, b) => a - b);
      p50LatencyMs = Math.round(sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * 0.5))]);
      p95LatencyMs = Math.round(sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * 0.95))]);
    }
    return {
      totalRequests: this.#stats.totalRequests,
      totalCaptures: this.#stats.totalCaptures,
      nativeStreamHits: this.#stats.nativeStreamHits,
      coalescedHits: this.#stats.coalescedHits,
      microCacheHits: this.#stats.microCacheHits,
      dedup304Hits: this.#stats.dedup304Hits,
      bytesSaved: this.#stats.bytesSaved,
      lastLatencyMs: Math.round(this.#stats.lastLatencyMs),
      avgLatencyMs,
      p50LatencyMs,
      p95LatencyMs,
      recentLatencies: samples.map((x) => Math.round(x)),
      lastTimingsMs: this.#stats.lastTimingsMs ? structuredClone(this.#stats.lastTimingsMs) : null,
      lastCaptureBackend: this.#stats.lastCaptureBackend,
      lastCaptureTimedOut: this.#stats.lastCaptureTimedOut,
    };
  }

  /**
   * Capture a window frame using `cua-driver >= 0.88.0` `get_window_state` (`display_only: true`,
   * `include_accessibility_tree: false`, `max_image_dimension`, `screenshot_format`, `capture_timeout_ms`,
   * and optional pre-resize native `region` crop).
   * - Defaults to JPEG (3.5x-4.3x smaller payloads for smooth live streaming) and supports lossless PNG for snapshots.
   * - Coalesces concurrent requests + micro-caches fresh full-window frames across Aux Pane and Pop-out viewers.
   * - Bypasses micro-cache and Tier-0 SCStream when `region` is provided so native pre-resize crop runs cleanly.
   * - Returns `notModified: true` when the frame SHA-1 ETag matches `ifNoneMatch`.
   */
  async capture({
    pid,
    windowId,
    maxDimension = DEFAULT_COMPACT_DIMENSION,
    format = DEFAULT_STREAM_FORMAT,
    quality = DEFAULT_JPEG_QUALITY,
    ifNoneMatch = '',
    bypassMicroCache = false,
    region = null,
    captureTimeoutMs = null,
  }) {
    const numPid = Number(pid);
    const numWid = Number(windowId);
    if (!Number.isInteger(numPid) || numPid <= 0 || !Number.isInteger(numWid) || numWid <= 0) {
      throw new CuaError('INVALID_TARGET', 'pid and windowId must be positive integers');
    }

    const dim = clampDimension(maxDimension);
    const fmt = normalizeFrameFormat(format);
    const safeQuality = fmt === 'jpeg' ? clampJpegQuality(quality) : 0;
    const validRegion = normalizeCaptureRegion(region);
    const defaultCaptureTimeout = clampCaptureTimeoutMs(this.#timeoutMs, CAPTURE_TIMEOUT_MS);
    const effectiveCaptureTimeoutMs =
      captureTimeoutMs !== undefined && captureTimeoutMs !== null
        ? clampCaptureTimeoutMs(captureTimeoutMs, defaultCaptureTimeout)
        : defaultCaptureTimeout;
    const regionSuffix = validRegion
      ? `:r:${validRegion.x},${validRegion.y},${validRegion.width},${validRegion.height}`
      : '';
    const key = `${numPid}:${numWid}:${dim}:${fmt}:${safeQuality}${regionSuffix}`;
    this.#stats.totalRequests += 1;

    const useMicroCache = !bypassMicroCache && !validRegion && this.#microCacheTtlMs > 0;
    let frame;
    const cached = useMicroCache ? this.#cache.get(key) : null;
    if (cached && Date.now() - cached.capturedAt <= this.#microCacheTtlMs) {
      this.#stats.microCacheHits += 1;
      frame = cached;
    } else {
      let capturePromise = this.#inFlight.get(key);
      if (capturePromise) {
        this.#stats.coalescedHits += 1;
      } else {
        const captureGen = this.#cacheGen;
        capturePromise = this.#performCapture({
          pid: numPid,
          windowId: numWid,
          maxDimension: dim,
          format: fmt,
          quality: safeQuality,
          validRegion,
          captureTimeoutMs: effectiveCaptureTimeoutMs,
          cacheKey: key,
          captureGen,
        }).finally(() => {
          if (this.#inFlight.get(key) === capturePromise) {
            this.#inFlight.delete(key);
          }
        });
        this.#inFlight.set(key, capturePromise);
      }
      frame = await capturePromise;
    }

    if (ifNoneMatch && normalizeEtag(ifNoneMatch) === frame.etag) {
      this.#stats.dedup304Hits += 1;
      this.#stats.bytesSaved += frame.buffer.length;
      return {
        notModified: true,
        etag: frame.etag,
        width: frame.width,
        height: frame.height,
        mimeType: frame.mimeType,
        format: frame.format,
        source: frame.source || 'driver',
        latencyMs: frame.latencyMs,
        capturedAt: frame.capturedAt,
        timingsMs: frame.timingsMs ?? null,
        captureBackend: frame.captureBackend ?? null,
        captureTimedOut: Boolean(frame.captureTimedOut),
      };
    }

    return {
      notModified: false,
      ...frame,
    };
  }

  captureFrame(opts) {
    return this.capture(opts);
  }

  async #performCapture({
    pid,
    windowId,
    maxDimension,
    format,
    quality,
    validRegion,
    captureTimeoutMs,
    cacheKey,
    captureGen,
  }) {
    const startedAt = performance.now();

    // Tier-0 fast path (macOS SCStream hardware JPEG bridge): <10ms zero-cua-driver-RPC capture
    // when the native PiP helper is actively streaming this exact windowId.
    // Bypassed when `region` is provided so native driver pre-resize pixel crop runs cleanly.
    if (!validRegion && format === 'jpeg' && typeof this.#nativeFrameProvider === 'function') {
      try {
        const native = await this.#nativeFrameProvider({ pid, windowId, maxDimension, quality });
        if (native && Buffer.isBuffer(native.buffer) && native.buffer.length > 0) {
          const latencyMs = performance.now() - startedAt;
          const digest = createHash('sha1').update(native.buffer).digest('hex').slice(0, 16);
          const etag = `"sha1:${digest}"`;
          this.#stats.totalCaptures += 1;
          this.#stats.nativeStreamHits += 1;
          this.#stats.lastLatencyMs = latencyMs;
          this.#stats.lastCaptureBackend = 'scstream';
          this.#stats.lastCaptureTimedOut = false;
          this.#stats.lastTimingsMs = null;
          this.#stats.latencySamples.push(latencyMs);
          if (this.#stats.latencySamples.length > 24) {
            this.#stats.latencySamples.shift();
          }
          const frame = {
            buffer: native.buffer,
            mimeType: 'image/jpeg',
            format: 'jpeg',
            source: 'scstream',
            etag,
            width: Number(native.width || 0),
            height: Number(native.height || 0),
            latencyMs: Math.round(latencyMs),
            capturedAt: Date.now(),
            timingsMs: null,
            captureBackend: 'scstream',
            captureTimedOut: false,
          };
          if (this.#microCacheTtlMs > 0 && captureGen === this.#cacheGen) {
            this.#cache.delete(cacheKey);
            this.#cache.set(cacheKey, frame);
            while (this.#cache.size > MAX_FRAME_CACHE_ENTRIES) {
              const oldest = this.#cache.keys().next().value;
              this.#cache.delete(oldest);
            }
          }
          return frame;
        }
      } catch {
        // Fall through cleanly to cua-driver get_window_state.
      }
    }

    const args = {
      pid,
      window_id: windowId,
      include_accessibility_tree: false,
      include_screenshot: true,
      display_only: true,
      max_image_dimension: maxDimension,
      screenshot_format: format,
      ...(format === 'jpeg' ? { screenshot_quality: quality } : {}),
      capture_timeout_ms: captureTimeoutMs,
      ...(validRegion ? { region: validRegion } : {}),
    };

    const rpcTimeoutMs = Math.max(this.#timeoutMs, captureTimeoutMs + 1_500);
    const res = await this.#bridge.callTool('get_window_state', args, { timeoutMs: rpcTimeoutMs });
    const latencyMs = performance.now() - startedAt;

    const imgBlock = (res?.content || []).find((c) => c.type === 'image' && c.data);
    const meta = extractStructuredContent(res) || {};
    const timingsMs =
      meta.timings_ms && typeof meta.timings_ms === 'object' && !Array.isArray(meta.timings_ms)
        ? meta.timings_ms
        : null;
    const captureBackend =
      typeof meta.capture_backend === 'string' && meta.capture_backend.trim()
        ? meta.capture_backend.trim()
        : null;
    const captureTimedOut = Boolean(meta.capture_timed_out);

    this.#stats.lastTimingsMs = timingsMs;
    this.#stats.lastCaptureBackend = captureBackend;
    this.#stats.lastCaptureTimedOut = captureTimedOut;

    const b64 = imgBlock?.data || meta.screenshot_png_b64 || '';
    if (!b64) {
      const message = captureTimedOut
        ? `cua-driver screenshot capture timed out after ${captureTimeoutMs}ms`
        : 'cua-driver returned no image payload (check Screen Recording permission or window visibility)';
      throw new CuaError('EMPTY_FRAME', message, {
        captureTimedOut,
        captureBackend,
        timingsMs,
        screenshotError: meta.screenshot_error || null,
      });
    }

    const buffer = Buffer.from(b64, 'base64');
    const mimeType =
      imgBlock?.mimeType ||
      meta.screenshot_mime_type ||
      (format === 'png' ? 'image/png' : 'image/jpeg');
    const actualFormat = mimeType.toLowerCase().includes('png') ? 'png' : 'jpeg';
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
      format: actualFormat,
      source: 'driver',
      etag,
      width: Number(meta.screenshot_width || 0),
      height: Number(meta.screenshot_height || 0),
      latencyMs: Math.round(latencyMs),
      capturedAt: Date.now(),
      timingsMs,
      captureBackend,
      captureTimedOut,
      ...(meta.screenshot_region && typeof meta.screenshot_region === 'object'
        ? { region: meta.screenshot_region }
        : {}),
    };

    if (!validRegion && this.#microCacheTtlMs > 0 && captureGen === this.#cacheGen) {
      this.#cache.delete(cacheKey);
      this.#cache.set(cacheKey, frame);
      while (this.#cache.size > MAX_FRAME_CACHE_ENTRIES) {
        const oldest = this.#cache.keys().next().value;
        this.#cache.delete(oldest);
      }
    }

    return frame;
  }
}

function normalizeEtag(headerVal) {
  return String(headerVal || '')
    .trim()
    .replace(/^W\//i, '');
}

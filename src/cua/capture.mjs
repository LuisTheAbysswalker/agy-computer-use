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

export class FrameCaptureService {
  #bridge;
  #timeoutMs;
  #microCacheTtlMs;
  #nativeFrameProvider = null;
  #legacyCaptureSchema = false;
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
  };

  constructor(
    bridge,
    { timeoutMs = CAPTURE_TIMEOUT_MS, microCacheTtlMs = FRAME_MICRO_CACHE_TTL_MS, nativeFrameProvider = null } = {},
  ) {
    this.#bridge = bridge;
    this.#timeoutMs = timeoutMs;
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
   * Reset detected driver capture schema compatibility (call only when bridge reconnects
   * or the cua-driver binary changes, not on routine frame cache invalidation).
   */
  resetDriverSchema() {
    this.#legacyCaptureSchema = false;
  }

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
    };
  }

  /**
   * Capture a window frame using `display_only: true` and `include_accessibility_tree: false`.
   * - Defaults to JPEG (3.5x-4.3x smaller payloads for smooth live streaming) and supports lossless PNG for snapshots.
   * - Sends `max_image_dimension` on modern cua-driver (0.77+/0.82+, where legacy `max_dimension` was removed),
   *   falling back cleanly to legacy `max_dimension` only on older cua-driver builds.
   * - Coalesces concurrent requests + micro-caches fresh frames across Aux Pane and Pop-out viewers.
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
  }) {
    const numPid = Number(pid);
    const numWid = Number(windowId);
    if (!Number.isInteger(numPid) || numPid <= 0 || !Number.isInteger(numWid) || numWid <= 0) {
      throw new CuaError('INVALID_TARGET', 'pid and windowId must be positive integers');
    }

    const dim = clampDimension(maxDimension);
    const fmt = normalizeFrameFormat(format);
    const safeQuality = fmt === 'jpeg' ? clampJpegQuality(quality) : 0;
    const key = `${numPid}:${numWid}:${dim}:${fmt}:${safeQuality}`;
    this.#stats.totalRequests += 1;

    let frame;
    const cached = !bypassMicroCache && this.#microCacheTtlMs > 0 ? this.#cache.get(key) : null;
    if (cached && Date.now() - cached.capturedAt <= this.#microCacheTtlMs) {
      this.#stats.microCacheHits += 1;
      frame = cached;
    } else {
      let capturePromise = this.#inFlight.get(key);
      if (capturePromise) {
        this.#stats.coalescedHits += 1;
      } else {
        const captureGen = this.#cacheGen;
        capturePromise = this.#performCapture(numPid, numWid, dim, fmt, safeQuality, key, captureGen).finally(() => {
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
      };
    }

    return {
      notModified: false,
      ...frame,
    };
  }

  async #performCapture(pid, windowId, maxDimension, format, quality, cacheKey, captureGen) {
    const startedAt = performance.now();

    // Tier-0 fast path (macOS SCStream hardware JPEG bridge): <10ms zero-cua-driver-RPC capture
    // when the native PiP helper is actively streaming this exact windowId.
    if (format === 'jpeg' && typeof this.#nativeFrameProvider === 'function') {
      try {
        const native = await this.#nativeFrameProvider({ pid, windowId, maxDimension, quality });
        if (native && Buffer.isBuffer(native.buffer) && native.buffer.length > 0) {
          const latencyMs = performance.now() - startedAt;
          const digest = createHash('sha1').update(native.buffer).digest('hex').slice(0, 16);
          const etag = `"sha1:${digest}"`;
          this.#stats.totalCaptures += 1;
          this.#stats.nativeStreamHits += 1;
          this.#stats.lastLatencyMs = latencyMs;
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

    const commonArgs = {
      pid,
      window_id: windowId,
      include_accessibility_tree: false,
      include_screenshot: true,
      display_only: true,
    };
    const legacyArgs = {
      ...commonArgs,
      max_dimension: maxDimension,
    };

    let res;
    if (this.#legacyCaptureSchema) {
      res = await this.#bridge.callTool('get_window_state', legacyArgs, { timeoutMs: this.#timeoutMs });
    } else {
      const modernArgs = {
        ...commonArgs,
        max_image_dimension: maxDimension,
        screenshot_format: format,
      };
      if (format === 'jpeg') {
        modernArgs.screenshot_quality = quality;
      }
      try {
        res = await this.#bridge.callTool('get_window_state', modernArgs, { timeoutMs: this.#timeoutMs });
      } catch (err) {
        if (!isUnsupportedCaptureSchemaError(err)) throw err;
        // Older cua-driver releases reject modern screenshot_format/max_image_dimension fields; fall back cleanly.
        if (captureGen === this.#cacheGen) {
          this.#legacyCaptureSchema = true;
        }
        res = await this.#bridge.callTool('get_window_state', legacyArgs, { timeoutMs: this.#timeoutMs });
      }
    }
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
    const mimeType =
      imgBlock?.mimeType ||
      meta.screenshot_mime_type ||
      (this.#legacyCaptureSchema || format === 'png' ? 'image/png' : 'image/jpeg');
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
}

function isUnsupportedCaptureSchemaError(err) {
  if (!(err instanceof CuaError)) return false;
  const isValidationCode =
    err.code === 'INVALID_ARGUMENT' ||
    (err.code === 'RPC_ERROR' && err.details?.rpcCode === -32602);
  if (!isValidationCode) return false;
  const text = `${err.message || ''} ${JSON.stringify(err.details || '')}`.toLowerCase();
  return (
    text.includes('additionalproperties') ||
    text.includes('unknown field') ||
    text.includes('unexpected property') ||
    text.includes('screenshot_format') ||
    text.includes('screenshot_quality') ||
    text.includes('max_image_dimension')
  );
}

function normalizeEtag(headerVal) {
  return String(headerVal || '')
    .trim()
    .replace(/^W\//i, '');
}

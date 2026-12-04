// HTTP helpers, mtime-aware static/template cache, and UTF-8 safe JSON body reader (`src/sidecar/http-utils.mjs`).

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CuaError } from '../cua/bridge.mjs';
import { MAX_JSON_BODY_BYTES } from '../shared/constants.mjs';

export const FALLBACK_THEME_SHIM = `(function(){
  if (window.__AGY_CU_SHIM__) return;
  window.__AGY_CU_SHIM__ = true;
  window.addEventListener('message', function(ev) {
    if (ev.source && ev.source !== window.parent && ev.source !== window) return;
    if (!ev.data || typeof ev.data !== 'object') return;
    if (ev.data.type === 'theme-change' && ev.data.payload) {
      var vars = ev.data.payload.cssVariables || {};
      Object.keys(vars).forEach(function(k) {
        document.documentElement.style.setProperty(k, vars[k]);
      });
      if (ev.data.payload.theme) {
        document.documentElement.setAttribute('data-theme', ev.data.payload.theme);
      }
    }
  });
})();`;

export function loadHostPreloadScript(env = process.env) {
  const candidates = [
    env.ANTIGRAVITY_APP_DATA_DIR &&
      join(env.ANTIGRAVITY_APP_DATA_DIR, 'lib', 'node_modules', 'sidecar_sdk', 'preload.js'),
    join(homedir(), '.gemini', 'antigravity', 'lib', 'node_modules', 'sidecar_sdk', 'preload.js'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      try {
        return readFileSync(candidate, 'utf8');
      } catch {
        // Ignore unreadable optional preload.
      }
    }
  }
  return '';
}

/**
 * Mtime-aware in-memory cache for static assets and HTML templates.
 * Avoids blocking synchronous file reads on repeated requests while picking up live edits during development.
 */
export class FileCache {
  #entries = new Map();

  readBuffer(filePath) {
    let mtimeMs;
    try {
      const stat = statSync(filePath);
      if (!stat.isFile()) return null;
      mtimeMs = stat.mtimeMs;
    } catch {
      this.#entries.delete(filePath);
      return null;
    }

    const existing = this.#entries.get(filePath);
    if (existing && existing.mtimeMs === mtimeMs) {
      return existing;
    }

    const buffer = readFileSync(filePath);
    const etag = `"${createHash('sha1').update(buffer).digest('hex').slice(0, 16)}"`;
    const entry = { buffer, text: null, etag, mtimeMs };
    this.#entries.set(filePath, entry);
    return entry;
  }

  readText(filePath) {
    const entry = this.readBuffer(filePath);
    if (!entry) return null;
    if (entry.text === null) {
      entry.text = entry.buffer.toString('utf8');
    }
    return entry.text;
  }

  clear() {
    this.#entries.clear();
  }
}

export function renderHtmlPage(fileCache, htmlPath, { bootPayload, hostPreload }) {
  const rawHtml = fileCache.readText(htmlPath);
  if (rawHtml === null) {
    throw new CuaError('INTERNAL_ERROR', `Missing UI template: ${htmlPath}`);
  }
  const safeBoot = JSON.stringify(bootPayload).replace(/</g, '\\u003c');
  const scripts = [
    `<script>window.__AGY_CU_BOOT__=${safeBoot};</script>`,
    hostPreload ? `<script>${hostPreload}</script>` : '',
    `<script>${FALLBACK_THEME_SHIM}</script>`,
  ]
    .filter(Boolean)
    .join('\n');
  return rawHtml.replace('<!--__SIDECAR_BOOT__-->', scripts);
}

export function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.headersSent || res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...extraHeaders,
  });
  res.end(body);
}

export const HTML_CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'self' plugin: http://127.0.0.1:* https://127.0.0.1:* http://localhost:* https://localhost:*";

export function sendHtml(res, html, extraHeaders = {}) {
  if (res.headersSent || res.writableEnded || res.destroyed) return;
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': HTML_CONTENT_SECURITY_POLICY,
    ...extraHeaders,
  });
  res.end(html);
}

export function readJsonBody(req, maxBytes = MAX_JSON_BODY_BYTES) {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks = [];
    let received = 0;
    let settled = false;

    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      if (err) rejectPromise(err);
      else resolvePromise(val);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      received += buf.length;
      if (received > maxBytes) {
        finish(new CuaError('BODY_TOO_LARGE', `Request body exceeds ${Math.round(maxBytes / 1024)}KB limit`));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (settled) return;
      const raw = chunks.length > 0 ? Buffer.concat(chunks, received).toString('utf8') : '';
      if (!raw.trim()) {
        finish(null, {});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          finish(new CuaError('INVALID_JSON', 'Expected JSON object body'));
          return;
        }
        finish(null, parsed);
      } catch {
        finish(new CuaError('INVALID_JSON', 'Malformed JSON request body'));
      }
    });

    req.once('error', (err) => finish(err));

    req.once('aborted', () => {
      finish(new CuaError('REQUEST_ABORTED', 'Request aborted before body completed'));
    });

    req.once('close', () => {
      if (!settled && !req.complete) {
        finish(new CuaError('REQUEST_ABORTED', 'Client closed connection before body completed'));
      }
    });
  });
}

export function mapErrorStatus(err) {
  if (!(err instanceof CuaError)) return 500;
  switch (err.code) {
    case 'INVALID_TARGET':
    case 'INVALID_JSON':
    case 'INVALID_ARGUMENT':
      return 400;
    case 'REQUEST_ABORTED':
      return 408;
    case 'RECORDING_ALREADY_ACTIVE':
    case 'RECORDING_STOPPING':
      return 409;
    case 'BODY_TOO_LARGE':
      return 413;
    case 'BINARY_MISSING':
    case 'DISCONNECTED':
    case 'BACKOFF':
      return 503;
    case 'TIMEOUT':
      return 504;
    case 'window_id_not_found':
      return 404;
    default:
      return 502;
  }
}

// Modular loopback HTTP server for AGY Computer Use Sidecar (`src/sidecar/server.mjs`).

import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CuaError, CuaMcpBridge, extractStructuredContent } from '../cua/bridge.mjs';
import { FrameCaptureService } from '../cua/capture.mjs';
import { DiscoveryService } from '../cua/discovery.mjs';
import {
  DEFAULT_COMPACT_DIMENSION,
  DEFAULT_VIRTUAL_DISPLAY,
  MAX_JSON_BODY_BYTES,
  PLUGIN_DISPLAY_NAME,
  PLUGIN_ID,
  PLUGIN_VERSION,
  SESSION_LABEL,
} from '../shared/constants.mjs';
import { createAuthGuard, isAllowedOrigin, isLoopbackHost } from './auth.mjs';
import { launchPopoutWindow } from './popout.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');
const UI_DIR = join(__dirname, 'ui');
const ASSETS_DIR = join(REPO_ROOT, 'assets');

const STATIC_ALLOWLIST = new Map([
  ['/assets/styles.css', { path: join(UI_DIR, 'styles.css'), contentType: 'text/css; charset=utf-8' }],
  ['/assets/app.js', { path: join(UI_DIR, 'app.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/assets/logo.svg', { path: join(ASSETS_DIR, 'logo.svg'), contentType: 'image/svg+xml' }],
  ['/assets/logo.png', { path: join(ASSETS_DIR, 'logo.png'), contentType: 'image/png' }],
]);

const FALLBACK_THEME_SHIM = `(function(){
  if (window.__AGY_CU_SHIM__) return;
  window.__AGY_CU_SHIM__ = true;
  window.addEventListener('message', function(ev) {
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

function loadHostPreloadScript(env = process.env) {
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

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = MAX_JSON_BODY_BYTES) {
  return new Promise((resolvePromise, rejectPromise) => {
    let raw = '';
    let received = 0;
    req.on('data', (chunk) => {
      received += chunk.length;
      if (received > maxBytes) {
        req.destroy();
        rejectPromise(new CuaError('BODY_TOO_LARGE', 'Request body exceeds 64KB limit'));
        return;
      }
      raw += chunk.toString('utf8');
    });
    req.on('end', () => {
      if (!raw.trim()) {
        resolvePromise({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          rejectPromise(new CuaError('INVALID_JSON', 'Expected JSON object body'));
          return;
        }
        resolvePromise(parsed);
      } catch {
        rejectPromise(new CuaError('INVALID_JSON', 'Malformed JSON request body'));
      }
    });
    req.on('error', (err) => rejectPromise(err));
  });
}

function renderHtmlPage(templateName, { bootPayload, hostPreload }) {
  const htmlPath = join(UI_DIR, templateName);
  const rawHtml = readFileSync(htmlPath, 'utf8');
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

function mapErrorStatus(err) {
  if (!(err instanceof CuaError)) return 500;
  switch (err.code) {
    case 'INVALID_TARGET':
    case 'INVALID_JSON':
    case 'INVALID_ARGUMENT':
      return 400;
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

export async function createLivePaneServer(options = {}) {
  const env = options.env || process.env;
  const bridge = options.bridge || new CuaMcpBridge(options.bridgeOptions);
  const discovery = options.discovery || new DiscoveryService(bridge);
  const capture = options.capture || new FrameCaptureService(bridge);
  const popoutLauncher = options.launchPopout || launchPopoutWindow;
  const auth = createAuthGuard({
    adminToken: options.adminToken,
    viewerToken: options.viewerToken,
    env,
  });
  const hostPreload = options.disableHostPreload ? '' : loadHostPreloadScript(env);

  const envPort = parseInt(
    env.ANTIGRAVITY_SIDECAR_WEB_PORT || env.ANTIGRAVITY_SIDECAR_PORT || env.PORT || '',
    10,
  );
  const listenPort =
    options.port !== undefined ? Number(options.port) : Number.isFinite(envPort) ? envPort : 0;

  // Track virtual displays created by this sidecar so we clean them up on shutdown.
  const ownedDisplayIds = new Set();
  let actualOrigin = 'http://127.0.0.1:0';

  const server = createServer(async (req, res) => {
    try {
      if (!isLoopbackHost(req.headers.host)) {
        sendJson(res, 403, { ok: false, code: 'FORBIDDEN_HOST', error: 'Loopback host required' });
        return;
      }
      if (!isAllowedOrigin(req.headers.origin)) {
        sendJson(res, 403, { ok: false, code: 'FORBIDDEN_ORIGIN', error: 'Origin not allowed' });
        return;
      }

      const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
      const pathname = url.pathname;
      const method = (req.method || 'GET').toUpperCase();

      // Static allowlisted assets
      if (method === 'GET' && STATIC_ALLOWLIST.has(pathname)) {
        const asset = STATIC_ALLOWLIST.get(pathname);
        if (!existsSync(asset.path)) {
          sendJson(res, 404, { ok: false, error: 'Asset not found' });
          return;
        }
        const buf = readFileSync(asset.path);
        res.writeHead(200, {
          'Content-Type': asset.contentType,
          'Cache-Control': 'no-cache',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(buf);
        return;
      }

      // Main Aux Pane HTML
      if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        const exposedToken = !auth.hasHostToken || auth.isAdmin(req, url) ? auth.adminToken : '';
        const html = renderHtmlPage('index.html', {
          hostPreload,
          bootPayload: {
            mode: 'auxpane',
            pluginId: PLUGIN_ID,
            displayName: PLUGIN_DISPLAY_NAME,
            version: PLUGIN_VERSION,
            token: exposedToken,
            platform: process.platform,
            origin: actualOrigin,
          },
        });
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(html);
        return;
      }

      // Standalone HD Pop-out Viewer HTML (requires viewer or admin token)
      if (method === 'GET' && pathname === '/viewer') {
        if (!auth.canRead(req, url)) {
          res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Unauthorized viewer token');
          return;
        }
        const html = renderHtmlPage('viewer.html', {
          hostPreload: '',
          bootPayload: {
            mode: 'viewer',
            pluginId: PLUGIN_ID,
            displayName: PLUGIN_DISPLAY_NAME,
            version: PLUGIN_VERSION,
            token: auth.viewerToken,
            platform: process.platform,
            origin: actualOrigin,
            initialPid: Number(url.searchParams.get('pid')) || null,
            initialWindowId: Number(url.searchParams.get('window_id')) || null,
          },
        });
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(html);
        return;
      }

      // API routes require at least read auth
      if (pathname.startsWith('/api/')) {
        if (!auth.canRead(req, url)) {
          sendJson(res, 401, { ok: false, code: 'UNAUTHORIZED', error: 'Invalid sidecar token' });
          return;
        }

        if (method === 'GET' && pathname === '/api/health') {
          sendJson(res, 200, {
            ok: true,
            pluginId: PLUGIN_ID,
            version: PLUGIN_VERSION,
            platform: process.platform,
            bridge: bridge.getStatus(),
            captureStats: capture.getStats(),
            ownedDisplayIds: [...ownedDisplayIds],
          });
          return;
        }

        if (method === 'GET' && pathname === '/api/state') {
          const force = url.searchParams.get('force') === '1';
          const snapshot = await discovery.getSnapshot({ force });
          sendJson(res, 200, {
            ok: true,
            ...snapshot,
            ownedDisplayIds: [...ownedDisplayIds],
            captureStats: capture.getStats(),
          });
          return;
        }

        if (method === 'GET' && pathname === '/api/frame') {
          const pid = Number(url.searchParams.get('pid'));
          const windowId = Number(url.searchParams.get('window_id'));
          const dim = Number(url.searchParams.get('dim')) || DEFAULT_COMPACT_DIMENSION;
          const ifNoneMatch = String(req.headers['if-none-match'] || '').trim();

          const frame = await capture.capture({
            pid,
            windowId,
            maxDimension: dim,
            ifNoneMatch,
          });

          const commonHeaders = {
            ETag: frame.etag,
            'Cache-Control': 'no-store',
            'X-Frame-Latency-Ms': String(frame.latencyMs),
            'X-Frame-Width': String(frame.width || 0),
            'X-Frame-Height': String(frame.height || 0),
            'X-Content-Type-Options': 'nosniff',
          };

          if (frame.notModified) {
            res.writeHead(304, commonHeaders);
            res.end();
            return;
          }

          res.writeHead(200, {
            'Content-Type': frame.mimeType || 'image/png',
            'Content-Length': String(frame.buffer.length),
            ...commonHeaders,
          });
          res.end(frame.buffer);
          return;
        }

        // All mutating APIs strictly require admin token (viewer popout is read-only!)
        if (method === 'POST') {
          if (!auth.isAdmin(req, url)) {
            sendJson(res, 403, {
              ok: false,
              code: 'READ_ONLY_SCOPE',
              error: 'Control actions require sidecar admin token',
            });
            return;
          }

          if (pathname === '/api/display/create') {
            if (process.platform !== 'darwin' && !options.allowNonMacDisplay) {
              sendJson(res, 400, {
                ok: false,
                code: 'UNSUPPORTED_PLATFORM',
                error: 'Virtual displays (agent_display) are supported on macOS only',
              });
              return;
            }
            const body = await readJsonBody(req);
            const width = Math.max(800, Math.min(2560, Math.round(Number(body.width) || DEFAULT_VIRTUAL_DISPLAY.width)));
            const height = Math.max(600, Math.min(1600, Math.round(Number(body.height) || DEFAULT_VIRTUAL_DISPLAY.height)));
            const name = String(body.name || DEFAULT_VIRTUAL_DISPLAY.name).slice(0, 64);

            const resTool = await bridge.callTool('agent_display', {
              action: 'create',
              session: SESSION_LABEL,
              width,
              height,
              name,
            });
            const data = extractStructuredContent(resTool) || {};
            const displayId = Number(data.display_id);
            if (Number.isInteger(displayId)) ownedDisplayIds.add(displayId);
            discovery.invalidate();
            sendJson(res, 200, {
              ok: true,
              display: {
                displayId,
                name,
                x: Number(data.x || 0),
                y: Number(data.y || 0),
                width: Number(data.width || width),
                height: Number(data.height || height),
              },
            });
            return;
          }

          if (pathname === '/api/display/remove') {
            const body = await readJsonBody(req);
            const displayId = Number(body.displayId ?? body.display_id);
            if (!Number.isInteger(displayId) || displayId <= 0) {
              throw new CuaError('INVALID_ARGUMENT', 'displayId must be a positive integer');
            }
            await bridge.callTool('agent_display', {
              action: 'remove',
              display_id: displayId,
              session: SESSION_LABEL,
            });
            ownedDisplayIds.delete(displayId);
            discovery.invalidate();
            sendJson(res, 200, { ok: true, removedDisplayId: displayId });
            return;
          }

          if (pathname === '/api/window/move-to-display') {
            const body = await readJsonBody(req);
            const pid = Number(body.pid);
            const windowId = Number(body.windowId ?? body.window_id);
            const displayId = Number(body.displayId ?? body.display_id);
            if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(windowId) || windowId <= 0) {
              throw new CuaError('INVALID_TARGET', 'pid and windowId must be positive integers');
            }

            const snap = await discovery.getSnapshot({ force: true });
            const targetDisplay = Number.isInteger(displayId)
              ? snap.displays.find((d) => d.displayId === displayId)
              : snap.displays[0];
            if (!targetDisplay) {
              sendJson(res, 404, {
                ok: false,
                code: 'NO_VIRTUAL_DISPLAY',
                error: 'No active virtual display found; create one first',
              });
              return;
            }

            const win = snap.windows.find((w) => w.pid === pid && w.windowId === windowId);
            const pad = 40;
            const maxW = Math.max(320, targetDisplay.width - pad * 2);
            const maxH = Math.max(240, targetDisplay.height - pad * 2);
            const targetW = win ? Math.min(Math.max(win.bounds.width, 360), maxW) : Math.min(960, maxW);
            const targetH = win ? Math.min(Math.max(win.bounds.height, 300), maxH) : Math.min(680, maxH);
            const targetX = Math.round(targetDisplay.x + (targetDisplay.width - targetW) / 2);
            const targetY = Math.round(targetDisplay.y + (targetDisplay.height - targetH) / 2);

            const moveRes = await bridge.callTool('set_window_frame', {
              pid,
              window_id: windowId,
              x: targetX,
              y: targetY,
              width: targetW,
              height: targetH,
              session: SESSION_LABEL,
            });
            discovery.invalidate();
            sendJson(res, 200, {
              ok: true,
              frame: { x: targetX, y: targetY, width: targetW, height: targetH },
              result: extractStructuredContent(moveRes),
            });
            return;
          }

          if (pathname === '/api/window/bring-to-front') {
            const body = await readJsonBody(req);
            const pid = Number(body.pid);
            if (!Number.isInteger(pid) || pid <= 0) {
              throw new CuaError('INVALID_TARGET', 'pid must be a positive integer');
            }
            const frontRes = await bridge.callTool('bring_to_front', {
              pid,
              session: SESSION_LABEL,
            });
            discovery.invalidate();
            sendJson(res, 200, { ok: true, result: extractStructuredContent(frontRes) });
            return;
          }

          if (pathname === '/api/revoke') {
            const result = await bridge.revokeAll();
            discovery.invalidate();
            sendJson(res, 200, { ok: true, ...result });
            return;
          }

          if (pathname === '/api/popout') {
            const body = await readJsonBody(req);
            const pid = Number(body.pid) || '';
            const windowId = Number(body.windowId ?? body.window_id) || '';
            const qs = new URLSearchParams({ viewerToken: auth.viewerToken });
            if (pid) qs.set('pid', String(pid));
            if (windowId) qs.set('window_id', String(windowId));
            const viewerUrl = `${actualOrigin}/viewer?${qs.toString()}`;
            const launch = popoutLauncher(viewerUrl);
            sendJson(res, 200, { ok: true, ...launch });
            return;
          }
        }
      }

      sendJson(res, 404, { ok: false, error: 'Not found' });
    } catch (err) {
      const status = mapErrorStatus(err);
      sendJson(res, status, {
        ok: false,
        code: err instanceof CuaError ? err.code : 'INTERNAL_ERROR',
        error: err?.message || 'Unexpected sidecar error',
        details: err instanceof CuaError ? err.details : undefined,
      });
    }
  });

  if (options.listen !== false) {
    await new Promise((resolvePromise, rejectPromise) => {
      server.once('error', rejectPromise);
      server.listen(listenPort, '127.0.0.1', () => {
        server.off('error', rejectPromise);
        resolvePromise();
      });
    });
    const addr = server.address();
    const port = addr && typeof addr === 'object' ? addr.port : listenPort;
    actualOrigin = `http://127.0.0.1:${port}`;
  }

  async function close() {
    for (const displayId of [...ownedDisplayIds]) {
      try {
        await bridge.callTool(
          'agent_display',
          { action: 'remove', display_id: displayId, session: SESSION_LABEL },
          { timeoutMs: 2_000 },
        );
      } catch {
        // Best-effort cleanup on shutdown.
      }
      ownedDisplayIds.delete(displayId);
    }
    bridge.destroy();
    if (server.listening) {
      await new Promise((resolvePromise) => server.close(() => resolvePromise()));
    }
  }

  return {
    server,
    origin: actualOrigin,
    adminToken: auth.adminToken,
    viewerToken: auth.viewerToken,
    bridge,
    discovery,
    capture,
    ownedDisplayIds,
    close,
  };
}

// Static UI assets and HTML page routes for AGY Computer Use Sidecar (`src/sidecar/static-routes.mjs`).

import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PLUGIN_DISPLAY_NAME,
  PLUGIN_ID,
  PLUGIN_VERSION,
} from '../shared/constants.mjs';
import {
  ADMIN_PAGE_COOKIE,
  VIEWER_PAGE_COOKIE,
  buildPageSessionCookie,
} from './auth.mjs';
import { renderHtmlPage, sendHtml, sendJson } from './http-utils.mjs';

export { renderHtmlPage };

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');
const UI_DIR = join(__dirname, 'ui');
const ASSETS_DIR = join(REPO_ROOT, 'assets');

export const STATIC_ASSETS = new Map([
  ['/assets/common.css', { path: join(UI_DIR, 'common.css'), contentType: 'text/css; charset=utf-8' }],
  ['/assets/styles.css', { path: join(UI_DIR, 'styles.css'), contentType: 'text/css; charset=utf-8' }],
  ['/assets/styles-panels.css', { path: join(UI_DIR, 'styles-panels.css'), contentType: 'text/css; charset=utf-8' }],
  ['/assets/shared.js', { path: join(UI_DIR, 'shared.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/assets/coop-client.js', { path: join(UI_DIR, 'coop-client.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/assets/tool-docs-zh.js', { path: join(UI_DIR, 'tool-docs-zh.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/assets/i18n.js', { path: join(UI_DIR, 'i18n.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/assets/viewport.js', { path: join(UI_DIR, 'viewport.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/assets/app-xray.js', { path: join(UI_DIR, 'app-xray.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/assets/app-annotations.js', { path: join(UI_DIR, 'app-annotations.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/assets/app-macros.js', { path: join(UI_DIR, 'app-macros.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/assets/app-recordings.js', { path: join(UI_DIR, 'app-recordings.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/assets/app-activity.js', { path: join(UI_DIR, 'app-activity.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/assets/app-windows.js', { path: join(UI_DIR, 'app-windows.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/assets/app-coop.js', { path: join(UI_DIR, 'app-coop.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/assets/app-stream.js', { path: join(UI_DIR, 'app-stream.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/assets/app.js', { path: join(UI_DIR, 'app.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/assets/settings.css', { path: join(UI_DIR, 'settings.css'), contentType: 'text/css; charset=utf-8' }],
  ['/assets/settings-panels.css', { path: join(UI_DIR, 'settings-panels.css'), contentType: 'text/css; charset=utf-8' }],
  ['/assets/settings-tools.js', { path: join(UI_DIR, 'settings-tools.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/assets/settings-cursor.js', { path: join(UI_DIR, 'settings-cursor.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/assets/settings-driver.js', { path: join(UI_DIR, 'settings-driver.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/assets/settings-diagnostics.js', { path: join(UI_DIR, 'settings-diagnostics.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/assets/settings.js', { path: join(UI_DIR, 'settings.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/assets/pip.css', { path: join(UI_DIR, 'pip.css'), contentType: 'text/css; charset=utf-8' }],
  ['/assets/pip-native.js', { path: join(UI_DIR, 'pip-native.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/assets/pip-coop.js', { path: join(UI_DIR, 'pip-coop.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/assets/pip-stream.js', { path: join(UI_DIR, 'pip-stream.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/assets/pip.js', { path: join(UI_DIR, 'pip.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/assets/logo.svg', { path: join(ASSETS_DIR, 'logo.svg'), contentType: 'image/svg+xml' }],
  ['/assets/logo.png', { path: join(ASSETS_DIR, 'logo.png'), contentType: 'image/png' }],
]);

export function buildBaseBootPayload(mode, token, { origin = '', language = '', hostLanguage = '', extra = {} } = {}) {
  return {
    mode,
    pluginId: PLUGIN_ID,
    displayName: PLUGIN_DISPLAY_NAME,
    version: PLUGIN_VERSION,
    token,
    platform: process.platform,
    origin,
    language,
    hostLanguage,
    ...extra,
  };
}

export async function handleStatic(req, res, pathname, { fileCache, assets = STATIC_ASSETS } = {}) {
  const asset = assets.get(pathname);
  const entry = asset ? fileCache.readBuffer(asset.path) : null;
  if (!entry) {
    sendJson(res, 404, { ok: false, error: 'Asset not found' });
    return;
  }

  const reqEtag = String(req.headers['if-none-match'] || '').trim();
  const headers = {
    'Content-Type': asset.contentType,
    'Cache-Control': 'no-cache',
    ETag: entry.etag,
    'X-Content-Type-Options': 'nosniff',
  };
  if (reqEtag && reqEtag === entry.etag) {
    res.writeHead(304, headers);
    res.end();
    return;
  }

  res.writeHead(200, {
    ...headers,
    'Content-Length': String(entry.buffer.length),
  });
  res.end(entry.buffer);
}

export function createStaticRouteHandler({
  fileCache,
  hostPreload = '',
  auth,
  settingsStore,
  getActualOrigin,
  detectHostLang,
}) {
  const makeBootPayload = (mode, token, extra = {}) =>
    buildBaseBootPayload(mode, token, {
      origin: getActualOrigin(),
      language: settingsStore.get().language,
      hostLanguage: detectHostLang(),
      extra,
    });

  return async function handleStaticOrPageGet(req, res, url, pathname) {
    if (STATIC_ASSETS.has(pathname)) {
      await handleStatic(req, res, pathname, { fileCache });
      return true;
    }

    // Main Aux Pane HTML
    if (pathname === '/' || pathname === '/index.html') {
      const authenticatedAdmin = auth.isAdmin(req, url) || auth.hasAdminPageCookie(req);
      const exposedToken = !auth.hasHostToken || authenticatedAdmin ? auth.adminToken : '';
      const html = renderHtmlPage(fileCache, join(UI_DIR, 'index.html'), {
        hostPreload,
        bootPayload: makeBootPayload('auxpane', exposedToken),
      });
      const extraHeaders = authenticatedAdmin
        ? { 'Set-Cookie': buildPageSessionCookie(ADMIN_PAGE_COOKIE, auth.adminToken, '/') }
        : {};
      sendHtml(res, html, extraHeaders);
      return true;
    }

    // Full-Width Settings & Diagnostics Page (requires admin token or HttpOnly reload cookie)
    if (pathname === '/settings') {
      const authenticatedAdmin = auth.isAdmin(req, url) || auth.hasAdminPageCookie(req);
      if (auth.hasHostToken && !authenticatedAdmin) {
        res.writeHead(401, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Referrer-Policy': 'no-referrer',
        });
        res.end('Unauthorized settings token');
        return true;
      }
      const html = renderHtmlPage(fileCache, join(UI_DIR, 'settings.html'), {
        hostPreload: '',
        bootPayload: makeBootPayload('settings', auth.adminToken),
      });
      const extraHeaders = authenticatedAdmin
        ? { 'Set-Cookie': buildPageSessionCookie(ADMIN_PAGE_COOKIE, auth.adminToken, '/') }
        : {};
      sendHtml(res, html, extraHeaders);
      return true;
    }

    // Always-on-Top Native Floating PiP HTML (requires admin token or HttpOnly reload cookie)
    if (pathname === '/pip') {
      const authenticatedAdmin = auth.isAdmin(req, url) || auth.hasAdminPageCookie(req);
      if (auth.hasHostToken && !authenticatedAdmin) {
        res.writeHead(401, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Referrer-Policy': 'no-referrer',
        });
        res.end('Unauthorized PiP token');
        return true;
      }
      const html = renderHtmlPage(fileCache, join(UI_DIR, 'pip.html'), {
        hostPreload: '',
        bootPayload: makeBootPayload('pip', auth.adminToken, {
          initialPid: Number(url.searchParams.get('pid')) || null,
          initialWindowId: Number(url.searchParams.get('window_id')) || null,
        }),
      });
      const extraHeaders = authenticatedAdmin
        ? { 'Set-Cookie': buildPageSessionCookie(ADMIN_PAGE_COOKIE, auth.adminToken, '/') }
        : {};
      sendHtml(res, html, extraHeaders);
      return true;
    }

    // Standalone HD Pop-out Viewer HTML (requires viewer or admin token, or HttpOnly reload cookie)
    if (pathname === '/viewer') {
      const authenticatedViewer =
        auth.canRead(req, url) || auth.hasViewerPageCookie(req) || auth.hasAdminPageCookie(req);
      if (!authenticatedViewer) {
        res.writeHead(401, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Referrer-Policy': 'no-referrer',
        });
        res.end('Unauthorized viewer token');
        return true;
      }
      const html = renderHtmlPage(fileCache, join(UI_DIR, 'viewer.html'), {
        hostPreload: '',
        bootPayload: makeBootPayload('viewer', auth.viewerToken, {
          initialPid: Number(url.searchParams.get('pid')) || null,
          initialWindowId: Number(url.searchParams.get('window_id')) || null,
        }),
      });
      sendHtml(res, html, {
        'Set-Cookie': buildPageSessionCookie(VIEWER_PAGE_COOKIE, auth.viewerToken, '/viewer'),
      });
      return true;
    }

    return false;
  };
}

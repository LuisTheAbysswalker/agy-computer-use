// Loopback Host/Origin validation and two-tier timing-safe token auth (`src/sidecar/auth.mjs`).

import { randomBytes, timingSafeEqual } from 'node:crypto';

const LOOPBACK_HOST_RE = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i;

export function safeEqual(a, b) {
  if (!a || !b) return false;
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function isLoopbackHost(hostHeader) {
  return LOOPBACK_HOST_RE.test(String(hostHeader || '').trim());
}

export function isAllowedOrigin(originHeader) {
  if (originHeader === undefined || originHeader === '') return true;
  const trimmed = String(originHeader).trim();
  if (trimmed === 'null') return true;
  try {
    const parsed = new URL(trimmed);
    const isHttp = parsed.protocol === 'http:' || parsed.protocol === 'https:';
    const isLoopback =
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === 'localhost' ||
      parsed.hostname === '::1';
    return isHttp && isLoopback;
  } catch {
    return false;
  }
}

/**
 * Create a two-tier authenticator:
 * - adminTokens: full read + control (virtual display, move window, popout, revoke)
 * - viewerToken: read-only scope for standalone HD pop-out windows
 */
export function createAuthGuard({ adminToken = '', viewerToken = '', env = process.env } = {}) {
  const hostToken = String(
    adminToken ||
      env.ANTIGRAVITY_SIDECAR_UI_TOKEN ||
      env.ANTIGRAVITY_SIDECAR_AUTH_TOKEN ||
      env.ANTIGRAVITY_SIDECAR_WEB_TOKEN ||
      '',
  ).trim();

  const generatedAdmin = randomBytes(32).toString('hex');
  const primaryAdminToken = hostToken || generatedAdmin;
  const validAdminTokens = hostToken ? [hostToken, generatedAdmin] : [generatedAdmin];
  const scopedViewerToken = String(viewerToken || randomBytes(32).toString('hex')).trim();

  function extractToken(req, url) {
    const headerToken = String(req.headers['x-sidecar-token'] || '').trim();
    if (headerToken) return headerToken;
    const authHeader = String(req.headers.authorization || '').trim();
    if (authHeader.toLowerCase().startsWith('bearer ')) {
      return authHeader.slice(7).trim();
    }
    return String(url.searchParams.get('token') || url.searchParams.get('viewerToken') || '').trim();
  }

  function classify(req, url) {
    const candidate = extractToken(req, url);
    if (!candidate) return 'none';
    for (const valid of validAdminTokens) {
      if (safeEqual(candidate, valid)) return 'admin';
    }
    if (safeEqual(candidate, scopedViewerToken)) return 'viewer';
    return 'none';
  }

  return {
    hasHostToken: Boolean(hostToken),
    adminToken: primaryAdminToken,
    viewerToken: scopedViewerToken,
    classify,
    isAdmin(req, url) {
      return classify(req, url) === 'admin';
    },
    canRead(req, url) {
      const role = classify(req, url);
      return role === 'admin' || role === 'viewer';
    },
  };
}

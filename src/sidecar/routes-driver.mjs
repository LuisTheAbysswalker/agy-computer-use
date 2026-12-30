// Section III route handlers: SSE events, activity filmstrip/export, recording orchestration, AX elements, and cua-driver cockpit (`src/sidecar/routes-driver.mjs`).

import { spawn } from 'node:child_process';
import {
  closeSync,
  constants as fsConstants,
  createReadStream,
  existsSync,
  fstatSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { CuaError, normalizeDriverConfig } from '../cua/bridge.mjs';
import { resolveDefaultRecordingDir } from '../pip/manager.mjs';
import { MIN_SUPPORTED_CUA_DRIVER_VERSION, isDriverVersionSupported } from '../shared/binary.mjs';
import { generateActivityExport } from './exporter.mjs';
import { readJsonBody, sendJson } from './http-utils.mjs';

const DRIVER_STATUS_TTL_MS = 5_000;
const THUMB_ID_RE = /^[a-z0-9_-]{2,64}$/i;

function isPathStrictlyInsideDir(targetPath, baseDir) {
  const rel = relative(baseDir, targetPath);
  if (!rel || rel === '.') return false;
  if (rel.startsWith('..') || isAbsolute(rel)) return false;
  return true;
}

export function verifyRecordingRevealPath(rawPath, recordingDir) {
  if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0')) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_ARGUMENT',
      error: 'Recording path must be a non-empty string',
    };
  }
  const trimmed = rawPath.trim();
  if (!isAbsolute(trimmed)) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN_PATH',
      error: 'Recording path must be an absolute path inside the recordings directory',
    };
  }

  const baseDir = resolve(recordingDir);
  const candidate = resolve(trimmed);
  if (!isPathStrictlyInsideDir(candidate, baseDir) || !candidate.toLowerCase().endsWith('.mp4')) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN_PATH',
      error: 'Recording path must be an .mp4 file inside the recordings directory',
    };
  }

  if (!existsSync(candidate)) {
    return {
      ok: false,
      status: 404,
      code: 'RECORDING_NOT_FOUND',
      error: 'Recording file not found',
    };
  }

  let realBase;
  let realTarget;
  try {
    realBase = realpathSync(baseDir);
    realTarget = realpathSync(candidate);
  } catch {
    return {
      ok: false,
      status: 404,
      code: 'RECORDING_NOT_FOUND',
      error: 'Recording file or directory could not be resolved',
    };
  }

  if (!isPathStrictlyInsideDir(realTarget, realBase) || !realTarget.toLowerCase().endsWith('.mp4')) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN_PATH',
      error: 'Recording path resolves outside the recordings directory',
    };
  }

  let st;
  try {
    st = statSync(realTarget);
  } catch {
    return {
      ok: false,
      status: 404,
      code: 'RECORDING_NOT_FOUND',
      error: 'Recording file not found',
    };
  }
  if (!st.isFile()) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN_PATH',
      error: 'Recording path must point to a regular .mp4 file',
    };
  }

  return { ok: true, path: realTarget };
}

export function createDriverRouteHandler({
  options = {},
  bridge,
  discovery,
  capture,
  auth,
  pipManager,
  coop = null,
  eventHub,
  getPipStatus,
  redactPipForViewer = null,
  getRecordingStatus,
  getWindowElements,
  getWindowVisualRegions = null,
  macroStore = null,
  clearToolsCatalogCache,
  syncConversationContextIfIdle = null,
}) {
  let driverStatusCache = null;
  let driverStatusFetchedAt = 0;
  let driverStatusInFlight = null;
  let driverStatusGen = 0;

  function invalidateDriverStatusCache() {
    driverStatusGen += 1;
    driverStatusCache = null;
    driverStatusFetchedAt = 0;
    driverStatusInFlight = null;
  }

  function resolveRecordingDir() {
    if (typeof pipManager?.getRecordingDir === 'function') {
      return pipManager.getRecordingDir();
    }
    return String(options.recordingDir || '').trim() || resolveDefaultRecordingDir();
  }

  async function fetchDriverStatus({ force = false } = {}) {
    const now = Date.now();
    if (!force && driverStatusCache && now - driverStatusFetchedAt < DRIVER_STATUS_TTL_MS) {
      return driverStatusCache;
    }
    if (!force && driverStatusInFlight && driverStatusInFlight.gen === driverStatusGen) {
      return driverStatusInFlight.promise;
    }

    const gen = driverStatusGen;
    const promise = (async () => {
      let status;
      if (typeof bridge.getDriverStatus === 'function') {
        status = await bridge.getDriverStatus({ force });
      } else {
        const bStatus = bridge.getStatus?.() || {};
        const fallbackVersion = bStatus.serverInfo?.version || null;
        status = {
          available: Boolean(bStatus.binaryFound),
          version: fallbackVersion,
          minSupportedVersion: MIN_SUPPORTED_CUA_DRIVER_VERSION,
          versionSupported: Boolean(bStatus.binaryFound) && isDriverVersionSupported(fallbackVersion),
          update: null,
          channel: null,
          permissions: null,
          accessibilityScope: null,
          captureReady: null,
          captureWarmupMs: null,
          daemonRunning: Boolean(bStatus.connected),
          grants: {
            ok: false,
            daemonRunning: false,
            activeGrants: [],
            launchGrants: [],
            permissionMode: null,
          },
          doctor: null,
          doctorOk: null,
          doctorProbes: [],
          config: normalizeDriverConfig(null),
          extensions: [],
          capabilities: {
            packedMcp: false,
            legacyMcpFlag: false,
          },
        };
      }
      if (gen === driverStatusGen) {
        driverStatusCache = status;
        driverStatusFetchedAt = Date.now();
      }
      return status;
    })().finally(() => {
      if (driverStatusInFlight?.promise === promise) {
        driverStatusInFlight = null;
      }
    });

    driverStatusInFlight = { gen, promise };
    return promise;
  }

  function detectSseTransport(req, url) {
    const param = String(url?.searchParams?.get('transport') || '').trim().toLowerCase();
    if (param === 'plugin') return 'plugin';
    if (param === 'http') return 'http';
    const origin = String(req?.headers?.origin || '').trim().toLowerCase();
    const referer = String(req?.headers?.referer || '').trim().toLowerCase();
    if (origin.startsWith('plugin://') || referer.startsWith('plugin://')) {
      return 'plugin';
    }
    return 'http';
  }

  async function handleGet(req, res, url, pathname) {
    if (pathname === '/api/events') {
      const isAdmin = auth.isAdmin(req, url);
      const conversationId = String(url.searchParams.get('conversationId') || '').trim().slice(0, 128);
      const transport = detectSseTransport(req, url);
      const recStatus = getRecordingStatus();
      const pipStatus = getPipStatus({ conversationId: conversationId || null });
      const attached = eventHub.attach(req, res, {
        conversationId,
        isAdmin,
        transport,
        initialPayload: {
          pip: isAdmin || typeof redactPipForViewer !== 'function' ? pipStatus : redactPipForViewer(pipStatus),
          recording: isAdmin ? recStatus : { active: Boolean(recStatus?.active) },
          ...(isAdmin && coop && typeof coop.getState === 'function' ? { coop: coop.getState() } : {}),
        },
      });
      if (!attached.accepted && !res.headersSent) {
        sendJson(res, attached.status || 503, {
          ok: false,
          code: attached.code || 'TOO_MANY_STREAMS',
          error: attached.error || 'Too many active SSE streams',
        });
      }
      return true;
    }

    if (pathname === '/api/activity/thumbnail') {
      if (!auth.isAdmin(req, url)) {
        sendJson(res, 403, {
          ok: false,
          code: 'READ_ONLY_SCOPE',
          error: 'Activity thumbnails require sidecar admin token',
        });
        return true;
      }
      const thumbId = String(url.searchParams.get('id') || '').trim();
      if (!THUMB_ID_RE.test(thumbId)) {
        sendJson(res, 400, { ok: false, code: 'INVALID_ARGUMENT', error: 'Invalid thumbnail id' });
        return true;
      }
      const thumb = typeof pipManager?.getThumbnail === 'function' ? pipManager.getThumbnail(thumbId) : null;
      if (!thumb || !Buffer.isBuffer(thumb.buffer)) {
        sendJson(res, 404, { ok: false, code: 'THUMBNAIL_NOT_FOUND', error: 'Thumbnail not found' });
        return true;
      }
      if (!res.headersSent && !res.writableEnded && !res.destroyed) {
        res.writeHead(200, {
          'Content-Type': thumb.mimeType || 'image/jpeg',
          'Content-Length': String(thumb.buffer.length),
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
        });
        res.end(thumb.buffer);
      }
      return true;
    }

    if (pathname === '/api/activity/export') {
      if (!auth.isAdmin(req, url)) {
        sendJson(res, 403, {
          ok: false,
          code: 'READ_ONLY_SCOPE',
          error: 'Activity export requires sidecar admin token',
        });
        return true;
      }
      const format = String(url.searchParams.get('format') || 'run_steps').trim();
      const conversationId = String(url.searchParams.get('conversationId') || '').trim();
      if (!conversationId && typeof syncConversationContextIfIdle === 'function') {
        await syncConversationContextIfIdle({ conversationId });
      }
      const entries =
        typeof pipManager?.getActivityLog === 'function'
          ? pipManager.getActivityLog({ limit: 40, conversationId })
          : [];
      const payload = generateActivityExport(entries, { format });
      sendJson(res, 200, payload);
      return true;
    }

    if (pathname === '/api/window/elements') {
      if (!auth.isAdmin(req, url)) {
        sendJson(res, 403, {
          ok: false,
          code: 'READ_ONLY_SCOPE',
          error: 'Window element inspection requires sidecar admin token',
        });
        return true;
      }
      const pid = Number(url.searchParams.get('pid'));
      const windowId = Number(url.searchParams.get('window_id') ?? url.searchParams.get('windowId'));
      const force = url.searchParams.get('force') === '1';
      const result = await getWindowElements({ pid, windowId, force });
      sendJson(res, 200, {
        ok: true,
        pid: result.pid,
        windowId: result.windowId,
        windowBounds: result.windowBounds,
        elements: result.elements,
      });
      return true;
    }

    if (pathname === '/api/window/visual-regions') {
      if (!auth.isAdmin(req, url)) {
        sendJson(res, 403, {
          ok: false,
          code: 'READ_ONLY_SCOPE',
          error: 'Visual region inspection requires sidecar admin token',
        });
        return true;
      }
      if (typeof getWindowVisualRegions !== 'function') {
        sendJson(res, 200, {
          ok: false,
          available: false,
          code: 'PERCEPTION_UNAVAILABLE',
          error: 'Visual perception bridge unavailable',
          regions: [],
        });
        return true;
      }
      const pid = Number(url.searchParams.get('pid'));
      const windowId = Number(url.searchParams.get('window_id') ?? url.searchParams.get('windowId'));
      const force = url.searchParams.get('force') === '1';
      const result = await getWindowVisualRegions({ pid, windowId, force });
      sendJson(res, 200, result);
      return true;
    }

    if (pathname === '/api/macros') {
      if (!auth.isAdmin(req, url)) {
        sendJson(res, 403, {
          ok: false,
          code: 'READ_ONLY_SCOPE',
          error: 'Macro library requires sidecar admin token',
        });
        return true;
      }
      sendJson(res, 200, {
        ok: true,
        macros: macroStore ? macroStore.list() : [],
      });
      return true;
    }

    if (pathname === '/api/recordings') {
      if (!auth.isAdmin(req, url)) {
        sendJson(res, 403, {
          ok: false,
          code: 'READ_ONLY_SCOPE',
          error: 'Recording gallery requires sidecar admin token',
        });
        return true;
      }
      const dir = resolveRecordingDir();
      const items = [];
      try {
        if (existsSync(dir)) {
          const names = readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.mp4'));
          for (const name of names) {
            const fullPath = join(dir, name);
            let st;
            try {
              st = statSync(fullPath);
            } catch {
              continue;
            }
            if (!st.isFile()) continue;
            let meta = null;
            const sidecarPath = fullPath.replace(/\.mp4$/i, '.events.json');
            try {
              if (existsSync(sidecarPath)) {
                const sst = statSync(sidecarPath);
                if (sst.isFile() && sst.size <= 512 * 1024) {
                  meta = JSON.parse(readFileSync(sidecarPath, 'utf8'));
                }
              }
            } catch {
              meta = null;
            }
            items.push({
              filename: name,
              path: fullPath,
              sizeBytes: st.size,
              mtimeMs: Math.round(st.mtimeMs),
              appName: typeof meta?.appName === 'string' ? meta.appName : '',
              codec: typeof meta?.codec === 'string' ? meta.codec : 'h264',
              durationMs: Number.isFinite(Number(meta?.durationMs)) ? Number(meta.durationMs) : 0,
              bookmarks: Array.isArray(meta?.bookmarks) ? meta.bookmarks.slice(0, 200) : [],
            });
          }
        }
      } catch {
        // Return empty list if recordings dir cannot be read.
      }
      items.sort((a, b) => b.mtimeMs - a.mtimeMs);
      sendJson(res, 200, { ok: true, dir, recordings: items.slice(0, 100) });
      return true;
    }

    if (pathname === '/api/recordings/stream') {
      if (!auth.isAdmin(req, url)) {
        sendJson(res, 403, {
          ok: false,
          code: 'READ_ONLY_SCOPE',
          error: 'Recording playback requires sidecar admin token',
        });
        return true;
      }
      const rawPath = url.searchParams.get('path') || '';
      const check = verifyRecordingRevealPath(rawPath, resolveRecordingDir());
      if (!check.ok) {
        sendJson(res, check.status, { ok: false, code: check.code, error: check.error });
        return true;
      }
      let fd = -1;
      let st;
      try {
        const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0);
        fd = openSync(check.path, flags);
        st = fstatSync(fd);
        if (!st.isFile()) {
          closeSync(fd);
          fd = -1;
          sendJson(res, 403, {
            ok: false,
            code: 'FORBIDDEN_PATH',
            error: 'Recording target must be a regular file',
          });
          return true;
        }
      } catch (err) {
        if (fd >= 0) {
          try {
            closeSync(fd);
          } catch {
            // Ignore close failure.
          }
        }
        const status =
          err?.code === 'ELOOP' || err?.code === 'EACCES'
            ? 403
            : err?.code === 'ENOENT'
              ? 404
              : 500;
        sendJson(res, status, {
          ok: false,
          code: status === 403 ? 'FORBIDDEN_PATH' : status === 404 ? 'NOT_FOUND' : 'IO_ERROR',
          error:
            status === 403
              ? 'Recording target symlink or access rejected'
              : 'Recording file is unavailable',
        });
        return true;
      }

      const closeFdSafe = () => {
        if (fd >= 0) {
          const toClose = fd;
          fd = -1;
          try {
            closeSync(toClose);
          } catch {
            // Ignore close error.
          }
        }
      };

      const total = st.size;
      const rangeHeader = String(req.headers.range || '').trim();
      const baseHeaders = {
        'Content-Type': 'video/mp4',
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      };
      if (rangeHeader) {
        const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader);
        if (!m || total <= 0) {
          closeFdSafe();
          res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${total}` });
          res.end();
          return true;
        }
        let start = m[1] === '' ? 0 : Number.parseInt(m[1], 10);
        let end = m[2] === '' ? total - 1 : Number.parseInt(m[2], 10);
        if (m[1] === '' && m[2] !== '') {
          const suffix = Number.parseInt(m[2], 10);
          start = Math.max(0, total - suffix);
          end = total - 1;
        }
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
          closeFdSafe();
          res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${total}` });
          res.end();
          return true;
        }
        end = Math.min(end, total - 1);
        const chunkLen = end - start + 1;
        res.writeHead(206, {
          ...baseHeaders,
          'Content-Range': `bytes ${start}-${end}/${total}`,
          'Content-Length': String(chunkLen),
        });
        const streamFd = fd;
        fd = -1;
        const stream = createReadStream(null, { fd: streamFd, autoClose: true, start, end });
        stream.on('error', () => {
          if (!res.writableEnded) res.destroy();
        });
        res.once('close', () => stream.destroy());
        stream.pipe(res);
        return true;
      }
      res.writeHead(200, {
        ...baseHeaders,
        'Content-Length': String(total),
      });
      if (total === 0) {
        closeFdSafe();
        res.end();
        return true;
      }
      const streamFd = fd;
      fd = -1;
      const stream = createReadStream(null, { fd: streamFd, autoClose: true });
      stream.on('error', () => {
        if (!res.writableEnded) res.destroy();
      });
      res.once('close', () => stream.destroy());
      stream.pipe(res);
      return true;
    }

    if (pathname === '/api/driver/status') {
      if (!auth.isAdmin(req, url)) {
        sendJson(res, 403, {
          ok: false,
          code: 'READ_ONLY_SCOPE',
          error: 'Driver status requires sidecar admin token',
        });
        return true;
      }
      const force = url.searchParams.get('force') === '1';
      const status = await fetchDriverStatus({ force });
      sendJson(res, 200, { ok: true, ...status });
      return true;
    }

    if (pathname === '/api/driver/grants') {
      if (!auth.isAdmin(req, url)) {
        sendJson(res, 403, {
          ok: false,
          code: 'READ_ONLY_SCOPE',
          error: 'Driver grants require sidecar admin token',
        });
        return true;
      }
      if (typeof bridge.getGrantStatus !== 'function') {
        sendJson(res, 200, {
          ok: true,
          daemonRunning: false,
          activeGrants: [],
          launchGrants: [],
          permissionMode: null,
        });
        return true;
      }
      const grants = await bridge.getGrantStatus();
      sendJson(res, 200, { ok: true, ...grants });
      return true;
    }

    return false;
  }

  async function handlePost(req, res, pathname) {
    if (pathname === '/api/recording/start') {
      const recSupported = Boolean(getRecordingStatus?.()?.supported);
      if (process.platform !== 'darwin' && !options.allowNonMacDisplay && !recSupported) {
        sendJson(res, 400, {
          ok: false,
          code: 'UNSUPPORTED_PLATFORM',
          error: 'Window recording is supported on macOS only',
        });
        return true;
      }
      if (!pipManager || typeof pipManager.startRecording !== 'function') {
        sendJson(res, 503, {
          ok: false,
          code: 'RECORDING_UNAVAILABLE',
          error: 'PiP recording controller is unavailable',
        });
        return true;
      }
      const body = await readJsonBody(req);
      const rawPid = Number(body.pid);
      const rawWid = Number(body.windowId ?? body.window_id);
      const appName = typeof body.appName === 'string' ? body.appName : typeof body.app === 'string' ? body.app : '';
      try {
        const recording = await pipManager.startRecording({
          pid: Number.isInteger(rawPid) && rawPid > 0 ? rawPid : null,
          windowId: Number.isInteger(rawWid) && rawWid > 0 ? rawWid : null,
          appName,
          fps: body.fps,
        });
        sendJson(res, 200, { ok: true, recording });
      } catch (err) {
        if (err instanceof CuaError) {
          if (err.code === 'UNSUPPORTED_PLATFORM') {
            sendJson(res, 400, { ok: false, code: err.code, error: err.message });
            return true;
          }
          if (err.code === 'RECORDING_ALREADY_ACTIVE' || err.code === 'RECORDING_STOPPING') {
            sendJson(res, 409, { ok: false, code: err.code, error: err.message });
            return true;
          }
          if (err.code === 'RECORDING_UNAVAILABLE') {
            sendJson(res, 503, { ok: false, code: err.code, error: err.message });
            return true;
          }
        }
        throw err;
      }
      return true;
    }

    if (pathname === '/api/recording/stop') {
      if (!pipManager || typeof pipManager.stopRecording !== 'function') {
        sendJson(res, 503, {
          ok: false,
          code: 'RECORDING_UNAVAILABLE',
          error: 'PiP recording controller is unavailable',
        });
        return true;
      }
      await readJsonBody(req);
      const recording = await pipManager.stopRecording();
      sendJson(res, 200, { ok: true, recording });
      return true;
    }

    if (pathname === '/api/recording/reveal') {
      if (process.platform !== 'darwin' && !options.allowNonMacDisplay) {
        sendJson(res, 400, {
          ok: false,
          code: 'UNSUPPORTED_PLATFORM',
          error: 'Finder reveal is supported on macOS only',
        });
        return true;
      }
      const body = await readJsonBody(req);
      const check = verifyRecordingRevealPath(body.path, resolveRecordingDir());
      if (!check.ok) {
        sendJson(res, check.status, {
          ok: false,
          code: check.code,
          error: check.error,
        });
        return true;
      }
      if (typeof options.revealRecordingPath === 'function') {
        await options.revealRecordingPath(check.path);
      } else {
        const child = spawn('open', ['-R', check.path], { detached: true, stdio: 'ignore' });
        child.on?.('error', () => {});
        child.unref?.();
      }
      sendJson(res, 200, { ok: true, revealed: true, path: check.path });
      return true;
    }

    if (pathname === '/api/recordings/delete') {
      const body = await readJsonBody(req);
      const check = verifyRecordingRevealPath(body.path, resolveRecordingDir());
      if (!check.ok) {
        sendJson(res, check.status, { ok: false, code: check.code, error: check.error });
        return true;
      }
      rmSync(check.path, { force: true });
      const sidecarPath = check.path.replace(/\.mp4$/i, '.events.json');
      if (existsSync(sidecarPath)) {
        try {
          rmSync(sidecarPath, { force: true });
        } catch {
          // Non-fatal sidecar cleanup.
        }
      }
      eventHub?.broadcast('state-hint', { reason: 'recordings_updated' });
      sendJson(res, 200, { ok: true, deleted: true, path: check.path });
      return true;
    }

    if (pathname === '/api/driver/channel') {
      const body = await readJsonBody(req);
      if (typeof bridge.setDriverChannel !== 'function') {
        throw new CuaError('UNSUPPORTED', 'Driver channel configuration unavailable');
      }
      const result = await bridge.setDriverChannel(body.channel);
      invalidateDriverStatusCache();
      eventHub?.broadcast('state-hint', { reason: 'driver_channel_changed' });
      sendJson(res, 200, { ok: true, ...result });
      return true;
    }

    if (pathname === '/api/driver/update') {
      const body = await readJsonBody(req);
      if (typeof bridge.updateDriver !== 'function') {
        throw new CuaError('UNSUPPORTED', 'Driver update runner unavailable');
      }
      const applied = body.apply === true;
      const result = await bridge.updateDriver({ apply: applied });
      if (applied) {
        bridge.reconnect?.('cua-driver upgraded');
      }
      invalidateDriverStatusCache();
      discovery.invalidate?.();
      capture.clearCache();
      clearToolsCatalogCache?.();
      eventHub?.broadcast('state-hint', { reason: 'driver_updated' });
      sendJson(res, 200, { ok: true, ...result });
      return true;
    }

    if (pathname === '/api/driver/diagnose') {
      await readJsonBody(req);
      const runDiagnose =
        typeof bridge.runDriverDiagnose === 'function'
          ? () => bridge.runDriverDiagnose()
          : typeof bridge.diagnoseDriver === 'function'
            ? () => bridge.diagnoseDriver()
            : null;
      if (!runDiagnose) {
        throw new CuaError('UNSUPPORTED', 'Driver diagnose runner unavailable');
      }
      const result = await runDiagnose();
      sendJson(res, 200, { ok: true, ...result });
      return true;
    }

    if (pathname === '/api/driver/doctor-fix') {
      await readJsonBody(req);
      if (typeof bridge.runDriverDoctorFix !== 'function') {
        throw new CuaError('UNSUPPORTED', 'Driver doctor fix runner unavailable');
      }
      const result = await bridge.runDriverDoctorFix();
      invalidateDriverStatusCache();
      discovery.invalidate?.();
      eventHub?.broadcast('state-hint', { reason: 'driver-doctor-fix' });
      sendJson(res, 200, { ok: true, ...result });
      return true;
    }

    if (pathname === '/api/driver/grants/revoke') {
      const body = await readJsonBody(req);
      if (typeof bridge.revokeGrant !== 'function') {
        throw new CuaError('UNSUPPORTED', 'Driver grant revocation unavailable');
      }
      const result = await bridge.revokeGrant({
        scope: body.scope,
        all: body.all,
        browsers: body.browsers,
      });
      invalidateDriverStatusCache();
      eventHub?.broadcast('state-hint', { reason: 'driver-grants' });
      sendJson(res, 200, { ok: true, ...result });
      return true;
    }

    if (pathname === '/api/driver/test') {
      await readJsonBody(req);
      if (typeof bridge.testDriver !== 'function') {
        throw new CuaError('UNSUPPORTED', 'Driver self-test runner unavailable');
      }
      const result = await bridge.testDriver();
      sendJson(res, 200, { ok: true, ...result });
      return true;
    }

    if (
      pathname === '/api/driver/config' ||
      pathname === '/api/driver/cursor' ||
      pathname === '/api/driver/cursor-config'
    ) {
      const body = await readJsonBody(req);
      const applyConfig =
        typeof bridge.setDriverConfig === 'function'
          ? () => bridge.setDriverConfig(body)
          : typeof bridge.setCursorConfig === 'function'
            ? () => bridge.setCursorConfig(body)
            : null;
      if (!applyConfig) {
        throw new CuaError('UNSUPPORTED', 'Driver config unavailable');
      }
      const result = await applyConfig();
      invalidateDriverStatusCache();
      eventHub?.broadcast('state-hint', { reason: 'driver-config' });
      sendJson(res, 200, { ok: true, config: result.config });
      return true;
    }

    return false;
  }

  return {
    handleGet,
    handlePost,
    invalidateDriverStatusCache,
  };
}

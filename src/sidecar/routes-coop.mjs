// Admin-scoped Coop, Guardrail, Annotation, Guided Step, Takeover, Replay & Macro POST routes (`src/sidecar/routes-coop.mjs`).

import { CuaError, extractStructuredContent } from '../cua/bridge.mjs';
import { isForegroundToolCall } from '../pip/runtime-bridge.mjs';
import { SESSION_LABEL } from '../shared/constants.mjs';
import { parsePositiveInt } from '../shared/parse-utils.mjs';
import { clampAnnotationDurationMs, normalizeAnnotations, normalizeKeyToken } from './coop.mjs';
import {
  generateActivityExport,
  normalizePressKeyModifier,
  splitHotkeyTokens,
} from './exporter.mjs';
import { readJsonBody, sendJson } from './http-utils.mjs';
import { executeStepsWithPreflight } from './macros.mjs';

const TAKEOVER_ACTIONS = new Set([
  'click',
  'double_click',
  'right_click',
  'hover',
  'drag',
  'scroll',
  'type_text',
  'press_key',
  'hotkey',
]);
const DRAG_MODIFIERS = new Set(['cmd', 'ctrl', 'option', 'shift']);
const DRAG_BUTTONS = new Set(['left', 'right', 'middle']);
const SCROLL_DIRECTIONS = new Set(['up', 'down', 'left', 'right']);
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

export function canonicalizeCuaKey(raw) {
  const norm = normalizeKeyToken(raw);
  if (!norm) return '';
  return norm === 'alt' ? 'option' : norm;
}

export function parseTakeoverCoord(raw, name) {
  if (raw === null || raw === undefined || raw === '') {
    throw new CuaError('INVALID_ARGUMENT', `${name} must be a finite coordinate between 0 and 16384`);
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 16384) {
    throw new CuaError('INVALID_ARGUMENT', `${name} must be a finite coordinate between 0 and 16384`);
  }
  return Math.round(n);
}

export function parseNormalizedUnitCoord(raw, name) {
  if (raw === null || raw === undefined || raw === '') {
    throw new CuaError('INVALID_ARGUMENT', `${name} must be a finite normalized coordinate between 0 and 1`);
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 1) {
    throw new CuaError('INVALID_ARGUMENT', `${name} must be a finite normalized coordinate between 0 and 1`);
  }
  return n;
}

function createDisconnectAbortController(req, res) {
  const ac = new AbortController();
  const onDisconnect = () => {
    if (!res.writableEnded) ac.abort();
  };
  res.once('close', onDisconnect);
  req.socket?.once('close', onDisconnect);
  return {
    signal: ac.signal,
    cleanup() {
      res.off?.('close', onDisconnect);
      req.socket?.off?.('close', onDisconnect);
    },
  };
}

function isScreenshotContextMissingError(err) {
  if (!err || typeof err !== 'object') return false;
  const code = String(err.code || err.details?.code || err.details?.refusal?.code || '').toLowerCase();
  if (code === 'screenshot_context_missing') return true;
  const msg = String(err.message || err.details?.message || err.details?.refusal?.message || '');
  return /screenshot_context_missing/i.test(msg);
}

export function createCoopRouteHandler({
  bridge,
  capture,
  pipManager,
  coop = null,
  watchdog = null,
  macroStore = null,
  getPipStatus,
  findWindowByTarget = null,
  resolveWindowCoordinateSpace = null,
  onStateMutated = null,
}) {
  return async function handleCoopRoute(req, res, pathname) {
    if (pathname === '/api/coop/double-esc') {
      if (!coop) {
        throw new CuaError('UNSUPPORTED', 'Coop coordinator unavailable');
      }
      const resEsc = coop.handleDoubleEsc();
      sendJson(res, 200, { ok: true, ...resEsc, coop: coop.getState() });
      return true;
    }

    if (pathname === '/api/agent/pause') {
      if (!coop) {
        throw new CuaError('UNSUPPORTED', 'Coop coordinator unavailable');
      }
      const body = await readJsonBody(req);
      const state = coop.pause({
        reason: typeof body.reason === 'string' ? body.reason : 'manual',
        note: typeof body.note === 'string' ? body.note : '',
      });
      sendJson(res, 200, { ok: true, coop: state });
      return true;
    }

    if (pathname === '/api/agent/resume') {
      if (!coop) {
        throw new CuaError('UNSUPPORTED', 'Coop coordinator unavailable');
      }
      const body = await readJsonBody(req);
      const state = coop.resume({
        note: typeof body.note === 'string' ? body.note : '',
        abort: Boolean(body.abort),
        conversationId: typeof body.conversationId === 'string' ? body.conversationId : '',
      });
      sendJson(res, 200, { ok: true, coop: state });
      return true;
    }

    if (pathname === '/api/agent/preflight') {
      if (!coop) {
        throw new CuaError('UNSUPPORTED', 'Coop coordinator unavailable');
      }
      const body = await readJsonBody(req);
      const tool = typeof body.tool === 'string' ? body.tool.trim() : '';
      if (!tool) {
        throw new CuaError('INVALID_ARGUMENT', 'tool must be a non-empty string');
      }
      const args = body.args && typeof body.args === 'object' && !Array.isArray(body.args) ? body.args : {};
      const pid = parsePositiveInt(body.pid);
      const windowId = parsePositiveInt(body.windowId ?? body.window_id);
      let app = typeof body.app === 'string' ? body.app.trim() : '';
      const foreground =
        typeof body.foreground === 'boolean' ? body.foreground : isForegroundToolCall(tool, args);
      let inVirtualDisplay =
        typeof body.inVirtualDisplay === 'boolean' ? body.inVirtualDisplay : undefined;
      let matchedWin = null;
      let title = typeof body.title === 'string' ? body.title.trim() : '';
      const url = typeof body.url === 'string' ? body.url.trim() : '';

      if ((pid || windowId) && (!app || !title || inVirtualDisplay === undefined)) {
        matchedWin =
          typeof findWindowByTarget === 'function'
            ? await findWindowByTarget({ pid, windowId, force: false })
            : null;
        if (matchedWin) {
          if (!app && matchedWin.appName) app = String(matchedWin.appName);
          if (!title && matchedWin.title) title = String(matchedWin.title);
          if (inVirtualDisplay === undefined) inVirtualDisplay = Boolean(matchedWin.inVirtualDisplay);
        }
      }

      const disconnect = createDisconnectAbortController(req, res);
      try {
        const targetDisplayKnown =
          Boolean(matchedWin) || (typeof body.inVirtualDisplay === 'boolean' && Boolean(pid || windowId));
        const resolvedInVirtual = Boolean(inVirtualDisplay);
        const result = await coop.preflight({
          tool,
          args,
          pid,
          windowId,
          app,
          title,
          url,
          foreground,
          targetDisplayKnown,
          inVirtualDisplay: resolvedInVirtual,
          conversationId:
            typeof body.conversationId === 'string'
              ? body.conversationId
              : typeof body.conversation_id === 'string'
                ? body.conversation_id
                : '',
          session: typeof body.session === 'string' ? body.session : '',
          signal: disconnect.signal,
        });
        sendJson(res, 200, { ok: true, inVirtualDisplay: resolvedInVirtual, foreground, app, ...result });
      } finally {
        disconnect.cleanup();
      }
      return true;
    }

    if (pathname === '/api/guardrail/resolve') {
      if (!coop) {
        throw new CuaError('UNSUPPORTED', 'Coop coordinator unavailable');
      }
      const body = await readJsonBody(req);
      const resolvedRes = coop.resolveGuardrail({
        id: body.id,
        decision: body.decision,
      });
      if (!resolvedRes.found) {
        sendJson(res, 404, {
          ok: false,
          code: 'GUARDRAIL_NOT_FOUND',
          error: 'Pending guardrail not found or already resolved',
          coop: resolvedRes.coop,
        });
        return true;
      }
      sendJson(res, 200, {
        ok: true,
        resolved: resolvedRes.resolved,
        coop: resolvedRes.coop,
      });
      return true;
    }

    if (pathname === '/api/annotate') {
      if (!coop) {
        throw new CuaError('UNSUPPORTED', 'Coop coordinator unavailable');
      }
      const body = await readJsonBody(req);
      const rawAction =
        typeof body.action === 'string' && body.action.trim()
          ? body.action.trim().toLowerCase()
          : Array.isArray(body.annotations)
            ? 'show'
            : '';
      if (rawAction !== 'show' && rawAction !== 'clear') {
        throw new CuaError('INVALID_ARGUMENT', 'action must be "show" or "clear"');
      }

      if (rawAction === 'clear') {
        coop.clearAnnotations({ reason: 'cmd' });
        const mode = process.platform === 'darwin' && pipManager ? 'overlay' : 'ui-fallback';
        sendJson(res, 200, {
          ok: true,
          action: 'clear',
          mode,
          coop: coop.getState(),
        });
        return true;
      }

      const pid = parsePositiveInt(body.pid);
      const windowId = parsePositiveInt(body.windowId ?? body.window_id);
      const explicitDisplayId = parsePositiveInt(body.displayId ?? body.display_id);
      const durationMs = clampAnnotationDurationMs(body.durationMs ?? body.duration_ms);

      const space =
        (pid || windowId) && typeof resolveWindowCoordinateSpace === 'function'
          ? await resolveWindowCoordinateSpace({ pid, windowId })
          : { windowBounds: null, screenshotSize: null, displayId: null };
      const windowBounds = space.windowBounds || null;
      const screenshotSize = space.screenshotSize || null;
      const resolvedDisplayId = explicitDisplayId || space.displayId || null;

      const normalized = normalizeAnnotations(body.annotations, { windowBounds, screenshotSize });
      const helperRes =
        typeof pipManager?.showAnnotations === 'function'
          ? pipManager.showAnnotations({
              annotations: normalized,
              displayId: resolvedDisplayId,
              durationMs,
            })
          : { ok: true, mode: 'ui-fallback', count: normalized.length, durationMs };
      const mode = helperRes?.mode === 'overlay' ? 'overlay' : 'ui-fallback';

      coop.setAnnotations({
        annotations: normalized,
        pid,
        windowId,
        displayId: resolvedDisplayId,
        windowBounds,
        durationMs,
        mode,
      });

      sendJson(res, 200, {
        ok: true,
        action: 'show',
        mode,
        count: normalized.length,
        durationMs,
        annotations: normalized,
        coop: coop.getState(),
      });
      return true;
    }

    if (pathname === '/api/coop/step/wait') {
      if (!coop) {
        throw new CuaError('UNSUPPORTED', 'Coop coordinator unavailable');
      }
      const body = await readJsonBody(req);
      const instruction = typeof body.instruction === 'string' ? body.instruction : '';
      const pid = parsePositiveInt(body.pid);
      const windowId = parsePositiveInt(body.windowId ?? body.window_id);
      const step = body.step;
      const totalSteps = body.totalSteps ?? body.total_steps;
      const timeoutSec = body.timeoutSec ?? body.timeout_sec;
      const detectWindowChange =
        body.detectWindowChange !== undefined
          ? body.detectWindowChange !== false
          : body.detect_window_change !== false;
      const conversationId =
        typeof body.conversationId === 'string'
          ? body.conversationId
          : typeof body.conversation_id === 'string'
            ? body.conversation_id
            : '';

      const readWindowSnapshot =
        pid && windowId && bridge && typeof bridge.callTool === 'function'
          ? async ({ pid: targetPid, windowId: targetWid }) => {
              const stateRes = await bridge.callTool(
                'get_window_state',
                {
                  pid: targetPid,
                  window_id: targetWid,
                  include_screenshot: false,
                  tree_format: 'markdown',
                  timeout_ms: 800,
                },
                { timeoutMs: 1_200 },
              );
              const sc = extractStructuredContent(stateRes) || {};
              let treeMarkdown = typeof sc.tree_markdown === 'string' ? sc.tree_markdown : '';
              if (!treeMarkdown && Array.isArray(stateRes?.content)) {
                const textItem = stateRes.content.find((c) => c?.type === 'text' && typeof c.text === 'string');
                if (textItem) treeMarkdown = textItem.text;
              }
              return {
                ui_tree_revision: sc.ui_tree_revision,
                window_title: sc.window_title ?? sc.title ?? '',
                tree_markdown: treeMarkdown,
              };
            }
          : null;

      const disconnect = createDisconnectAbortController(req, res);
      try {
        const result = await coop.waitForUserStep({
          instruction,
          pid,
          windowId,
          step,
          totalSteps,
          timeoutSec,
          detectWindowChange,
          conversationId,
          signal: disconnect.signal,
          readWindowSnapshot,
        });
        sendJson(res, 200, { ...result, coop: coop.getState() });
      } finally {
        disconnect.cleanup();
      }
      return true;
    }

    if (pathname === '/api/coop/step/resolve') {
      if (!coop) {
        throw new CuaError('UNSUPPORTED', 'Coop coordinator unavailable');
      }
      const body = await readJsonBody(req);
      const resolvedRes = coop.resolveUserStep({
        id: body.id,
        action: body.action,
        note: typeof body.note === 'string' ? body.note : '',
      });
      if (!resolvedRes.found) {
        sendJson(res, 404, {
          ok: false,
          code: 'GUIDED_STEP_NOT_FOUND',
          error: 'Active guided step not found or already resolved',
          coop: resolvedRes.coop,
        });
        return true;
      }
      sendJson(res, 200, {
        ok: true,
        resolved: resolvedRes.resolved,
        coop: resolvedRes.coop,
      });
      return true;
    }

    if (pathname === '/api/coop/watchdog/dismiss') {
      if (!coop) {
        throw new CuaError('UNSUPPORTED', 'Coop coordinator unavailable');
      }
      const body = await readJsonBody(req);
      const cleanId = typeof body.id === 'string' ? body.id.trim() : '';
      if (!cleanId) {
        throw new CuaError('INVALID_ARGUMENT', 'watchdog alert id must be a non-empty string');
      }
      let dismissRes;
      if (watchdog && typeof watchdog.dismiss === 'function') {
        dismissRes = watchdog.dismiss(cleanId);
      } else {
        const current = coop.getWatchdogAlert?.();
        if (current && current.id === cleanId) {
          coop.setWatchdogAlert?.(null);
          dismissRes = { found: true, dismissedId: cleanId };
        } else {
          dismissRes = { found: false };
        }
      }
      if (!dismissRes?.found) {
        sendJson(res, 404, {
          ok: false,
          code: 'WATCHDOG_ALERT_NOT_FOUND',
          error: 'Active watchdog alert not found or already dismissed',
          coop: coop.getState(),
        });
        return true;
      }
      sendJson(res, 200, {
        ok: true,
        dismissedId: dismissRes.dismissedId || cleanId,
        coop: coop.getState(),
      });
      return true;
    }

    if (pathname === '/api/takeover/handback') {
      if (!coop) {
        throw new CuaError('UNSUPPORTED', 'Coop coordinator unavailable');
      }
      const body = await readJsonBody(req);
      const hb = coop.handbackTakeover({
        note: typeof body.note === 'string' ? body.note : '',
        resumeAgent: body.resumeAgent !== false,
        conversationId: typeof body.conversationId === 'string' ? body.conversationId : '',
      });
      sendJson(res, 200, {
        ok: true,
        handbackNote: hb.handbackNote,
        resumed: hb.resumed,
        actionCount: hb.actionCount,
        coop: hb.coop,
      });
      return true;
    }

    if (pathname === '/api/takeover/input') {
      const body = await readJsonBody(req);
      const pid = parsePositiveInt(body.pid);
      const windowId = parsePositiveInt(body.windowId ?? body.window_id);
      if (!pid || !windowId) {
        throw new CuaError('INVALID_TARGET', 'pid and windowId must be positive integers');
      }
      const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
      if (!TAKEOVER_ACTIONS.has(action)) {
        throw new CuaError(
          'INVALID_ARGUMENT',
          'action must be one of click, double_click, right_click, hover, drag, scroll, type_text, press_key, hotkey',
        );
      }

      let toolName = action;
      const toolArgs = {
        pid,
        window_id: windowId,
        delivery_mode: 'background',
        session: SESSION_LABEL,
      };

      const hasNorm =
        (body.nx !== undefined && body.nx !== null && body.nx !== '') ||
        (body.ny !== undefined && body.ny !== null && body.ny !== '');
      const hasRawXY =
        (body.x !== undefined && body.x !== null && body.x !== '') ||
        (body.y !== undefined && body.y !== null && body.y !== '');
      const hasDragPath = body.path !== undefined && body.path !== null;
      const hasDragNorm =
        (body.fromNx !== undefined && body.fromNx !== null && body.fromNx !== '') ||
        (body.fromNy !== undefined && body.fromNy !== null && body.fromNy !== '') ||
        (body.toNx !== undefined && body.toNx !== null && body.toNx !== '') ||
        (body.toNy !== undefined && body.toNy !== null && body.toNy !== '');
      const rawFromX = body.fromX ?? body.from_x;
      const rawFromY = body.fromY ?? body.from_y;
      const rawToX = body.toX ?? body.to_x;
      const rawToY = body.toY ?? body.to_y;
      const hasDragRaw =
        (rawFromX !== undefined && rawFromX !== null && rawFromX !== '') ||
        (rawFromY !== undefined && rawFromY !== null && rawFromY !== '') ||
        (rawToX !== undefined && rawToX !== null && rawToX !== '') ||
        (rawToY !== undefined && rawToY !== null && rawToY !== '');

      const resolveTakeoverPoint = async ({ force = false } = {}) => {
        if (hasNorm) {
          const nx = parseNormalizedUnitCoord(body.nx, 'nx');
          const ny = parseNormalizedUnitCoord(body.ny, 'ny');
          const space =
            typeof resolveWindowCoordinateSpace === 'function'
              ? await resolveWindowCoordinateSpace({ pid, windowId, force, groundInput: true })
              : null;
          const sw = Number(space?.screenshotSize?.width || 0);
          const sh = Number(space?.screenshotSize?.height || 0);
          if (!Number.isFinite(sw) || sw <= 0 || !Number.isFinite(sh) || sh <= 0) {
            throw new CuaError(
              'INVALID_TARGET',
              'Unable to map normalized takeover coordinates: target window screenshot dimensions unavailable',
            );
          }
          return {
            x: Math.max(0, Math.min(sw, Math.round(nx * sw))),
            y: Math.max(0, Math.min(sh, Math.round(ny * sh))),
          };
        }
        if (force && typeof resolveWindowCoordinateSpace === 'function') {
          await resolveWindowCoordinateSpace({ pid, windowId, force: true, groundInput: true });
        }
        return {
          x: parseTakeoverCoord(body.x, 'x'),
          y: parseTakeoverCoord(body.y, 'y'),
        };
      };

      const resolveTakeoverDrag = async ({ force = false } = {}) => {
        if (hasDragNorm) {
          const fromNx = parseNormalizedUnitCoord(body.fromNx, 'fromNx');
          const fromNy = parseNormalizedUnitCoord(body.fromNy, 'fromNy');
          const toNx = parseNormalizedUnitCoord(body.toNx, 'toNx');
          const toNy = parseNormalizedUnitCoord(body.toNy, 'toNy');
          const space =
            typeof resolveWindowCoordinateSpace === 'function'
              ? await resolveWindowCoordinateSpace({ pid, windowId, force, groundInput: true })
              : null;
          const sw = Number(space?.screenshotSize?.width || 0);
          const sh = Number(space?.screenshotSize?.height || 0);
          if (!Number.isFinite(sw) || sw <= 0 || !Number.isFinite(sh) || sh <= 0) {
            throw new CuaError(
              'INVALID_TARGET',
              'Unable to map normalized takeover drag coordinates: target window screenshot dimensions unavailable',
            );
          }
          return {
            from_x: Math.max(0, Math.min(sw, Math.round(fromNx * sw))),
            from_y: Math.max(0, Math.min(sh, Math.round(fromNy * sh))),
            to_x: Math.max(0, Math.min(sw, Math.round(toNx * sw))),
            to_y: Math.max(0, Math.min(sh, Math.round(toNy * sh))),
          };
        }
        if (force && typeof resolveWindowCoordinateSpace === 'function') {
          await resolveWindowCoordinateSpace({ pid, windowId, force: true, groundInput: true });
        }
        return {
          from_x: parseTakeoverCoord(rawFromX, 'fromX'),
          from_y: parseTakeoverCoord(rawFromY, 'fromY'),
          to_x: parseTakeoverCoord(rawToX, 'toX'),
          to_y: parseTakeoverCoord(rawToY, 'toY'),
        };
      };

      const resolveTakeoverDragPath = async ({ force = false } = {}) => {
        if (!Array.isArray(body.path) || body.path.length < 2 || body.path.length > 200) {
          throw new CuaError('INVALID_ARGUMENT', 'drag path must be an array of 2..200 waypoints');
        }
        const usesNormalized = body.path.some(
          (pt) =>
            pt &&
            typeof pt === 'object' &&
            !Array.isArray(pt) &&
            (pt.nx !== undefined || pt.ny !== undefined),
        );
        let sw = 0;
        let sh = 0;
        if (usesNormalized) {
          const space =
            typeof resolveWindowCoordinateSpace === 'function'
              ? await resolveWindowCoordinateSpace({ pid, windowId, force, groundInput: true })
              : null;
          sw = Number(space?.screenshotSize?.width || 0);
          sh = Number(space?.screenshotSize?.height || 0);
          if (!Number.isFinite(sw) || sw <= 0 || !Number.isFinite(sh) || sh <= 0) {
            throw new CuaError(
              'INVALID_TARGET',
              'Unable to map normalized takeover drag path: target window screenshot dimensions unavailable',
            );
          }
        } else if (force && typeof resolveWindowCoordinateSpace === 'function') {
          await resolveWindowCoordinateSpace({ pid, windowId, force: true, groundInput: true });
        }

        const resolved = [];
        for (let i = 0; i < body.path.length; i += 1) {
          const pt = body.path[i];
          if (Array.isArray(pt) && pt.length === 2) {
            resolved.push([
              parseTakeoverCoord(pt[0], `path[${i}][0]`),
              parseTakeoverCoord(pt[1], `path[${i}][1]`),
            ]);
            continue;
          }
          if (pt && typeof pt === 'object' && !Array.isArray(pt)) {
            if (pt.nx !== undefined || pt.ny !== undefined) {
              const nx = parseNormalizedUnitCoord(pt.nx, `path[${i}].nx`);
              const ny = parseNormalizedUnitCoord(pt.ny, `path[${i}].ny`);
              resolved.push([
                Math.max(0, Math.min(sw, Math.round(nx * sw))),
                Math.max(0, Math.min(sh, Math.round(ny * sh))),
              ]);
              continue;
            }
            if (pt.x !== undefined || pt.y !== undefined) {
              resolved.push([
                parseTakeoverCoord(pt.x, `path[${i}].x`),
                parseTakeoverCoord(pt.y, `path[${i}].y`),
              ]);
              continue;
            }
          }
          throw new CuaError('INVALID_ARGUMENT', `drag path[${i}] must be { nx, ny } or [x, y]`);
        }
        return resolved;
      };

      if (action === 'click' || action === 'double_click' || action === 'right_click') {
        const pt = await resolveTakeoverPoint();
        toolName = 'click';
        toolArgs.x = pt.x;
        toolArgs.y = pt.y;
        toolArgs.button = action === 'right_click' ? 'right' : 'left';
        toolArgs.count = action === 'double_click' ? 2 : 1;
      } else if (action === 'hover') {
        const pt = await resolveTakeoverPoint();
        toolName = 'hover';
        toolArgs.x = pt.x;
        toolArgs.y = pt.y;
      } else if (action === 'drag') {
        if (hasDragPath) {
          toolArgs.path = await resolveTakeoverDragPath();
        } else {
          if (!hasDragNorm && !hasDragRaw) {
            throw new CuaError(
              'INVALID_ARGUMENT',
              'drag requires path, normalized (fromNx/fromNy/toNx/toNy), or raw (fromX/fromY/toX/toY) coordinates',
            );
          }
          const coords = await resolveTakeoverDrag();
          toolArgs.from_x = coords.from_x;
          toolArgs.from_y = coords.from_y;
          toolArgs.to_x = coords.to_x;
          toolArgs.to_y = coords.to_y;
        }

        if (body.button !== undefined && body.button !== null && body.button !== '') {
          const btn = typeof body.button === 'string' ? body.button.trim().toLowerCase() : '';
          if (!DRAG_BUTTONS.has(btn)) {
            throw new CuaError('INVALID_ARGUMENT', 'drag button must be one of left, right, middle');
          }
          toolArgs.button = btn;
        }

        const rawDuration = body.durationMs ?? body.duration_ms;
        if (rawDuration !== undefined && rawDuration !== null && rawDuration !== '') {
          const dur = Number(rawDuration);
          if (!Number.isFinite(dur) || dur < 0) {
            throw new CuaError('INVALID_ARGUMENT', 'durationMs must be a finite non-negative number');
          }
          toolArgs.duration_ms = Math.max(0, Math.min(10_000, Math.round(dur)));
        }

        const rawMods = body.modifiers !== undefined ? body.modifiers : body.modifier;
        if (rawMods !== undefined && rawMods !== null) {
          if (!Array.isArray(rawMods) || rawMods.length > 4) {
            throw new CuaError('INVALID_ARGUMENT', 'modifiers must be an array of up to 4 modifier names');
          }
          const cleanMods = [];
          for (const m of rawMods) {
            const canonical = typeof m === 'string' ? canonicalizeCuaKey(m) : '';
            if (!DRAG_MODIFIERS.has(canonical)) {
              throw new CuaError('INVALID_ARGUMENT', `Invalid drag modifier: ${String(m)}`);
            }
            if (!cleanMods.includes(canonical)) cleanMods.push(canonical);
          }
          if (cleanMods.length > 0) {
            // Matches real cua-driver `drag` schema: array field named `modifier` (NOT `modifiers`).
            toolArgs.modifier = cleanMods;
          }
        }
      } else if (action === 'scroll') {
        let direction = '';
        let amount = 3;
        if (typeof body.direction === 'string' && body.direction.trim()) {
          const dir = body.direction.trim().toLowerCase();
          if (!SCROLL_DIRECTIONS.has(dir)) {
            throw new CuaError('INVALID_ARGUMENT', 'direction must be one of up, down, left, right');
          }
          direction = dir;
          if (body.amount !== undefined && body.amount !== null && body.amount !== '') {
            const rawAmt = Number(body.amount);
            if (!Number.isFinite(rawAmt) || rawAmt < 1 || rawAmt > 50) {
              throw new CuaError('INVALID_ARGUMENT', 'amount must be between 1 and 50');
            }
            amount = Math.round(rawAmt);
          }
        } else {
          const dx = body.dx === undefined || body.dx === null || body.dx === '' ? 0 : Number(body.dx);
          const dy = body.dy === undefined || body.dy === null || body.dy === '' ? 0 : Number(body.dy);
          if (!Number.isFinite(dx) || !Number.isFinite(dy) || Math.abs(dx) > 5000 || Math.abs(dy) > 5000) {
            throw new CuaError('INVALID_ARGUMENT', 'dx and dy must be finite numbers within -5000..5000');
          }
          if (dx === 0 && dy === 0) {
            throw new CuaError('INVALID_ARGUMENT', 'scroll requires non-zero dx/dy or explicit direction');
          }
          if (Math.abs(dy) >= Math.abs(dx)) {
            direction = dy > 0 ? 'down' : 'up';
            amount = Math.max(1, Math.min(50, Math.round(Math.abs(dy) / 40) || 1));
          } else {
            direction = dx > 0 ? 'right' : 'left';
            amount = Math.max(1, Math.min(50, Math.round(Math.abs(dx) / 40) || 1));
          }
        }
        toolArgs.direction = direction;
        toolArgs.amount = amount;
        if (hasNorm || hasRawXY) {
          const pt = await resolveTakeoverPoint();
          toolArgs.x = pt.x;
          toolArgs.y = pt.y;
        }
      } else if (action === 'type_text') {
        if (typeof body.text !== 'string' || body.text.length === 0 || body.text.length > 2000 || body.text.includes('\0')) {
          throw new CuaError('INVALID_ARGUMENT', 'text must be a non-empty string (<= 2000 chars) without NUL');
        }
        toolArgs.text = body.text;
        if (hasNorm || hasRawXY) {
          const pt = await resolveTakeoverPoint();
          toolArgs.x = pt.x;
          toolArgs.y = pt.y;
        }
      } else if (action === 'press_key') {
        if (typeof body.key !== 'string') {
          throw new CuaError('INVALID_ARGUMENT', 'key must be a non-empty string');
        }
        const key = body.key.trim();
        if (!key || key.length > 32 || CONTROL_CHAR_RE.test(key)) {
          throw new CuaError('INVALID_ARGUMENT', 'key must be 1..32 non-control characters');
        }
        toolArgs.key = key;
        if (body.modifiers !== undefined && body.modifiers !== null) {
          if (!Array.isArray(body.modifiers) || body.modifiers.length > 4) {
            throw new CuaError('INVALID_ARGUMENT', 'modifiers must be an array of up to 4 modifier names');
          }
          const cleanMods = [];
          for (const m of body.modifiers) {
            const canonical = normalizePressKeyModifier(m);
            if (!canonical) {
              throw new CuaError('INVALID_ARGUMENT', `Invalid modifier: ${String(m)}`);
            }
            if (!cleanMods.includes(canonical)) cleanMods.push(canonical);
          }
          if (cleanMods.length > 0) {
            toolArgs.modifiers = cleanMods;
          }
        }
      } else if (action === 'hotkey') {
        if (!Array.isArray(body.keys) || body.keys.length < 2 || body.keys.length > 5) {
          throw new CuaError('INVALID_ARGUMENT', 'hotkey keys must be an array of 2..5 key tokens');
        }
        const parsed = splitHotkeyTokens(body.keys, { allowPlusSplit: false });
        if (!parsed.ok) {
          throw new CuaError('INVALID_ARGUMENT', 'each hotkey token must be 1..32 non-control characters');
        }
        if (
          parsed.totalCount < 2 ||
          parsed.totalCount > 5 ||
          parsed.nonModifierCount !== 1 ||
          parsed.modifiers.length === 0
        ) {
          throw new CuaError(
            'INVALID_ARGUMENT',
            'hotkey requires 2..5 key tokens including modifiers and one non-modifier key',
          );
        }
        toolName = 'press_key';
        toolArgs.key = parsed.key;
        toolArgs.modifiers = parsed.modifiers;
        if (hasNorm || hasRawXY) {
          const pt = await resolveTakeoverPoint();
          toolArgs.x = pt.x;
          toolArgs.y = pt.y;
        }
      }

      let toolRes;
      try {
        toolRes = await bridge.callTool(toolName, toolArgs);
      } catch (err) {
        if (action === 'drag' && hasDragPath && isScreenshotContextMissingError(err)) {
          toolArgs.path = await resolveTakeoverDragPath({ force: true });
          toolRes = await bridge.callTool(toolName, toolArgs);
        } else if (action === 'drag' && (hasDragNorm || hasDragRaw) && isScreenshotContextMissingError(err)) {
          const coords = await resolveTakeoverDrag({ force: true });
          toolArgs.from_x = coords.from_x;
          toolArgs.from_y = coords.from_y;
          toolArgs.to_x = coords.to_x;
          toolArgs.to_y = coords.to_y;
          toolRes = await bridge.callTool(toolName, toolArgs);
        } else if (action !== 'drag' && (hasNorm || hasRawXY) && isScreenshotContextMissingError(err)) {
          const pt = await resolveTakeoverPoint({ force: true });
          toolArgs.x = pt.x;
          toolArgs.y = pt.y;
          toolRes = await bridge.callTool(toolName, toolArgs);
        } else {
          throw err;
        }
      }
      capture.clearCache();

      let targetApp = '';
      if (typeof findWindowByTarget === 'function') {
        const win = await findWindowByTarget({ pid, windowId, force: false }).catch(() => null);
        if (win?.appName) targetApp = String(win.appName);
      }
      const takeoverSummary =
        coop?.recordTakeoverAction?.({
          action,
          pid,
          windowId,
          app: targetApp,
          ...(action === 'type_text'
            ? { charCount: body.text.length }
            : action === 'drag'
              ? {
                  fromX: hasDragPath ? toolArgs.path[0][0] : toolArgs.from_x,
                  fromY: hasDragPath ? toolArgs.path[0][1] : toolArgs.from_y,
                  toX: hasDragPath ? toolArgs.path[toolArgs.path.length - 1][0] : toolArgs.to_x,
                  toY: hasDragPath ? toolArgs.path[toolArgs.path.length - 1][1] : toolArgs.to_y,
                  button: toolArgs.button,
                  modifiers: toolArgs.modifier,
                }
              : action === 'hotkey'
                ? { keys: [...toolArgs.modifiers, toolArgs.key] }
                : action === 'press_key'
                  ? { key: toolArgs.key, modifiers: toolArgs.modifiers }
                  : action === 'scroll'
                    ? { direction: toolArgs.direction, amount: toolArgs.amount }
                    : { x: toolArgs.x, y: toolArgs.y }),
        }) ?? null;

      sendJson(res, 200, {
        ok: true,
        action,
        pid,
        windowId,
        result: extractStructuredContent(toolRes),
        takeoverSummary,
      });
      return true;
    }

    if (pathname === '/api/timeline/replay') {
      const body = await readJsonBody(req);
      const conversationId = typeof body.conversationId === 'string' ? body.conversationId.trim() : '';
      let steps = Array.isArray(body.steps) ? body.steps : null;
      if (!steps) {
        const entries =
          typeof pipManager?.getActivityLog === 'function'
            ? pipManager.getActivityLog({ limit: 40, conversationId })
            : [];
        const exported = generateActivityExport(entries, { format: 'run_steps' });
        steps = Array.isArray(exported?.payload?.steps) ? exported.payload.steps : [];
      }
      if (!steps || steps.length === 0) {
        sendJson(res, 400, {
          ok: false,
          code: 'NO_REPLAYABLE_STEPS',
          error: 'No replayable action steps found in the current timeline',
        });
        return true;
      }
      const pipSt = getPipStatus?.() || {};
      const pid = parsePositiveInt(body.pid) || pipSt.activeTarget?.pid || null;
      const windowId = parsePositiveInt(body.windowId ?? body.window_id) || pipSt.activeTarget?.windowId || null;
      const matchedWin =
        (pid || windowId) && typeof findWindowByTarget === 'function'
          ? await findWindowByTarget({ pid, windowId, force: false }).catch(() => null)
          : null;
      const disconnect = createDisconnectAbortController(req, res);
      try {
        const replayRes = await executeStepsWithPreflight({
          steps,
          paramValues: body.paramValues || body.params || {},
          pid,
          windowId,
          app: typeof body.app === 'string' && body.app ? body.app : matchedWin?.appName || pipSt.activeTarget?.appName || '',
          title: matchedWin?.title || '',
          inVirtualDisplay: Boolean(matchedWin?.inVirtualDisplay),
          targetDisplayKnown: Boolean(matchedWin),
          bridge,
          coop,
          conversationId,
          session: SESSION_LABEL,
          signal: disconnect.signal,
        });
        capture.clearCache();
        onStateMutated?.('timeline_replayed');
        sendJson(res, 200, replayRes);
      } finally {
        disconnect.cleanup();
      }
      return true;
    }

    if (pathname === '/api/macros/save') {
      if (!macroStore) {
        throw new CuaError('UNSUPPORTED', 'Macro store unavailable');
      }
      const body = await readJsonBody(req);
      let steps = Array.isArray(body.steps) ? body.steps : null;
      let app = typeof body.app === 'string' ? body.app.trim() : '';
      if (!steps || body.fromTimeline === true) {
        const conversationId = typeof body.conversationId === 'string' ? body.conversationId.trim() : '';
        const entries =
          typeof pipManager?.getActivityLog === 'function'
            ? pipManager.getActivityLog({ limit: 40, conversationId })
            : [];
        const exported = generateActivityExport(entries, { format: 'run_steps' });
        steps = Array.isArray(exported?.payload?.steps) ? exported.payload.steps : [];
        if (!app && entries.length > 0) {
          const lastWithApp = [...entries].reverse().find((e) => e.app);
          if (lastWithApp?.app) app = lastWithApp.app;
        }
      }
      const macro = macroStore.save({
        id: body.id || '',
        name: body.name || '',
        description: body.description || '',
        app,
        steps: steps || [],
      });
      onStateMutated?.('macros_updated');
      sendJson(res, 200, { ok: true, macro, macros: macroStore.list() });
      return true;
    }

    if (pathname === '/api/macros/delete') {
      if (!macroStore) {
        throw new CuaError('UNSUPPORTED', 'Macro store unavailable');
      }
      const body = await readJsonBody(req);
      const delRes = macroStore.remove(body.id);
      if (!delRes.deleted) {
        sendJson(res, 404, { ok: false, code: 'MACRO_NOT_FOUND', error: 'Macro not found' });
        return true;
      }
      onStateMutated?.('macros_updated');
      sendJson(res, 200, { ok: true, deleted: true, id: delRes.id, macros: macroStore.list() });
      return true;
    }

    if (pathname === '/api/macros/run') {
      if (!macroStore) {
        throw new CuaError('UNSUPPORTED', 'Macro store unavailable');
      }
      const body = await readJsonBody(req);
      const macro = macroStore.findByIdOrName(body.id || body.name || '');
      if (!macro) {
        sendJson(res, 404, { ok: false, code: 'MACRO_NOT_FOUND', error: 'Saved macro not found' });
        return true;
      }
      const pipSt = getPipStatus?.() || {};
      const pid = parsePositiveInt(body.pid) || pipSt.activeTarget?.pid || null;
      const windowId = parsePositiveInt(body.windowId ?? body.window_id) || pipSt.activeTarget?.windowId || null;
      const matchedWin =
        (pid || windowId) && typeof findWindowByTarget === 'function'
          ? await findWindowByTarget({ pid, windowId, force: false }).catch(() => null)
          : null;
      const disconnect = createDisconnectAbortController(req, res);
      try {
        const runRes = await executeStepsWithPreflight({
          steps: macro.steps,
          paramValues: body.paramValues || body.params || {},
          pid,
          windowId,
          app: matchedWin?.appName || macro.app || pipSt.activeTarget?.appName || '',
          title: matchedWin?.title || '',
          inVirtualDisplay: Boolean(matchedWin?.inVirtualDisplay),
          targetDisplayKnown: Boolean(matchedWin),
          bridge,
          coop,
          conversationId: typeof body.conversationId === 'string' ? body.conversationId : '',
          session: SESSION_LABEL,
          signal: disconnect.signal,
        });
        if (runRes.ok) {
          macroStore.recordRun(macro.id);
        }
        capture.clearCache();
        onStateMutated?.('macro_executed');
        sendJson(res, 200, {
          ...runRes,
          macro: macroStore.get(macro.id) || macro,
        });
      } finally {
        disconnect.cleanup();
      }
      return true;
    }

    return false;
  };
}

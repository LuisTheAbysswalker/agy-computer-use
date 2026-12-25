// Window coordinate space grounding, AX element inspection, and visual region parsing with TTL caches (`src/sidecar/window-inspector.mjs`).

import { CuaError, extractStructuredContent } from '../cua/bridge.mjs';
import { SESSION_LABEL } from '../shared/constants.mjs';

const WINDOW_ELEMENTS_TTL_MS = 2_500;
const WINDOW_VISUAL_REGIONS_TTL_MS = 5_000;
const WINDOW_META_TTL_MS = 3_000;
const WINDOW_COORD_SPACE_DISPLAY_TTL_MS = 45_000;
const WINDOW_COORD_SPACE_GROUNDED_TTL_MS = 2_500;

export function createWindowInspector({ bridge, discovery, getPipStatus = null } = {}) {
  const windowElementsCache = new Map();
  const windowElementsInflight = new Map();
  const windowVisualRegionsCache = new Map();
  const windowVisualRegionsInflight = new Map();
  let windowMetaCache = { windows: [], fetchedAt: 0 };
  const windowCoordSpaceCache = new Map();
  const windowCoordSpaceInflight = new Map();

  function invalidateWindowCoordCache() {
    windowMetaCache = { windows: [], fetchedAt: 0 };
    windowCoordSpaceCache.clear();
  }

  function warmWindowCoordinateSpace({ pid = null, windowId = null, screenshotSize = null, windowBounds = null } = {}) {
    const numPid = Number(pid);
    const numWid = Number(windowId);
    const sw = Number(screenshotSize?.width);
    const sh = Number(screenshotSize?.height);
    if (
      !Number.isInteger(numPid) ||
      numPid <= 0 ||
      !Number.isInteger(numWid) ||
      numWid <= 0 ||
      !Number.isFinite(sw) ||
      sw <= 0 ||
      !Number.isFinite(sh) ||
      sh <= 0
    ) {
      return;
    }
    const key = `${numPid}:${numWid}`;
    const existing = windowCoordSpaceCache.get(key);
    const now = Date.now();
    // Preserve a fresh grounded entry for Takeover input safety.
    if (existing?.grounded && now - existing.ts < WINDOW_COORD_SPACE_GROUNDED_TTL_MS) {
      return;
    }
    const cachedWin = windowMetaCache.windows.find((w) => w.pid === numPid && w.windowId === numWid) || null;
    const pipStatus = typeof getPipStatus === 'function' ? getPipStatus() : null;
    const pipBounds =
      pipStatus?.activeTarget?.pid === numPid && pipStatus?.activeTarget?.windowId === numWid
        ? pipStatus.activeTargetBounds
        : null;
    const inferredBounds = windowBounds || cachedWin?.bounds || pipBounds || existing?.windowBounds || null;
    const safeBounds =
      inferredBounds && Number(inferredBounds.width) > 0 && Number(inferredBounds.height) > 0
        ? {
            x: Number(inferredBounds.x || 0),
            y: Number(inferredBounds.y || 0),
            width: Number(inferredBounds.width),
            height: Number(inferredBounds.height),
          }
        : null;
    if (!safeBounds) {
      // Never cache screenshotSize without reference windowBounds, or a subsequent resize would bypass boundsStillMatch.
      return;
    }
    if (windowCoordSpaceCache.size >= 16 && !windowCoordSpaceCache.has(key)) {
      const oldestKey = windowCoordSpaceCache.keys().next().value;
      if (oldestKey !== undefined) windowCoordSpaceCache.delete(oldestKey);
    }
    windowCoordSpaceCache.set(key, {
      windowBounds: safeBounds,
      screenshotSize: { width: Math.round(sw), height: Math.round(sh) },
      displayId: existing?.displayId ?? null,
      grounded: false,
      ts: now,
    });
  }

  async function findWindowByTarget({ pid = null, windowId = null, force = false } = {}) {
    const numPid = Number(pid);
    const numWid = Number(windowId);
    const hasPid = Number.isInteger(numPid) && numPid > 0;
    const hasWid = Number.isInteger(numWid) && numWid > 0;
    if (!hasPid && !hasWid) return null;

    const matchWin = (list) =>
      (hasPid && hasWid ? list.find((w) => w.pid === numPid && w.windowId === numWid) : null) ||
      (hasPid ? list.find((w) => w.pid === numPid) : null) ||
      (hasWid ? list.find((w) => w.windowId === numWid) : null) ||
      null;

    const now = Date.now();
    if (!force && windowMetaCache.fetchedAt > 0 && now - windowMetaCache.fetchedAt < WINDOW_META_TTL_MS) {
      return matchWin(windowMetaCache.windows);
    }

    const fetchWindows =
      typeof discovery?.listWindowsOnly === 'function'
        ? () => discovery.listWindowsOnly({ force })
        : typeof discovery?.getSnapshot === 'function'
          ? () => discovery.getSnapshot({ force })
          : null;
    if (!fetchWindows) return null;
    try {
      const snap = await fetchWindows();
      const list = Array.isArray(snap?.windows) ? snap.windows : [];
      windowMetaCache = { windows: list, fetchedAt: Date.now() };
      return matchWin(list);
    } catch {
      return null;
    }
  }

  async function resolveWindowCoordinateSpace({
    pid = null,
    windowId = null,
    force = false,
    groundInput = false,
  } = {}) {
    const numPid = Number(pid);
    const numWid = Number(windowId);
    const hasPid = Number.isInteger(numPid) && numPid > 0;
    const hasWid = Number.isInteger(numWid) && numWid > 0;
    if (!hasPid && !hasWid) {
      return { win: null, windowBounds: null, screenshotSize: null, displayId: null };
    }

    const win = await findWindowByTarget({
      pid: hasPid ? numPid : null,
      windowId: hasWid ? numWid : null,
      force,
    });
    const resolvedPid = win?.pid || (hasPid ? numPid : null);
    const resolvedWid = win?.windowId || (hasWid ? numWid : null);
    let windowBounds =
      win?.bounds && Number(win.bounds.width) > 0 && Number(win.bounds.height) > 0
        ? {
            x: Number(win.bounds.x || 0),
            y: Number(win.bounds.y || 0),
            width: Number(win.bounds.width),
            height: Number(win.bounds.height),
          }
        : null;
    const displayId =
      Number.isInteger(Number(win?.displayId)) && Number(win.displayId) > 0 ? Number(win.displayId) : null;

    if (!resolvedPid || !resolvedWid) {
      return {
        win,
        windowBounds,
        screenshotSize: windowBounds
          ? { width: Math.round(windowBounds.width), height: Math.round(windowBounds.height) }
          : null,
        displayId,
      };
    }

    const key = `${resolvedPid}:${resolvedWid}`;
    const ttlMs = groundInput ? WINDOW_COORD_SPACE_GROUNDED_TTL_MS : WINDOW_COORD_SPACE_DISPLAY_TTL_MS;
    const now = Date.now();
    const cached = !force ? windowCoordSpaceCache.get(key) : null;
    const boundsStillMatch =
      !windowBounds ||
      !cached?.windowBounds ||
      (cached.windowBounds.x === windowBounds.x &&
        cached.windowBounds.y === windowBounds.y &&
        cached.windowBounds.width === windowBounds.width &&
        cached.windowBounds.height === windowBounds.height);
    if (
      cached &&
      now - cached.ts < ttlMs &&
      boundsStillMatch &&
      (!groundInput || cached.grounded === true)
    ) {
      return {
        win,
        windowBounds: windowBounds || cached.windowBounds,
        screenshotSize: cached.screenshotSize,
        displayId: displayId ?? cached.displayId,
        grounded: Boolean(cached.grounded),
      };
    }

    const inflightKey = `${key}:${groundInput ? 'g' : 'd'}`;
    if (!force && windowCoordSpaceInflight.has(inflightKey)) {
      return windowCoordSpaceInflight.get(inflightKey);
    }

    const reqPromise = (async () => {
      let screenshotSize = null;
      let grounded = false;
      if (bridge && typeof bridge.callTool === 'function') {
        try {
          const baseArgs = {
            pid: resolvedPid,
            window_id: resolvedWid,
            include_screenshot: true,
            include_accessibility_tree: false,
            display_only: !groundInput,
          };
          if (groundInput) {
            baseArgs.session = SESSION_LABEL;
          }
          let stateRes;
          try {
            stateRes = await bridge.callTool(
              'get_window_state',
              {
                ...baseArgs,
                screenshot_format: 'jpeg',
                screenshot_quality: 50,
              },
              { timeoutMs: 2_500 },
            );
          } catch {
            stateRes = await bridge.callTool('get_window_state', baseArgs, { timeoutMs: 2_500 });
          }
          const sc = extractStructuredContent(stateRes) || {};
          const sw = Number(sc.screenshot_width);
          const sh = Number(sc.screenshot_height);
          if (Number.isFinite(sw) && sw > 0 && Number.isFinite(sh) && sh > 0) {
            screenshotSize = { width: Math.round(sw), height: Math.round(sh) };
            if (groundInput) grounded = true;
          }
          const wb = sc.window_bounds;
          if (
            !windowBounds &&
            wb &&
            Number.isFinite(Number(wb.width)) &&
            Number(wb.width) > 0 &&
            Number.isFinite(Number(wb.height)) &&
            Number(wb.height) > 0
          ) {
            windowBounds = {
              x: Number(wb.x || 0),
              y: Number(wb.y || 0),
              width: Number(wb.width),
              height: Number(wb.height),
            };
          }
        } catch (err) {
          // Fall back to windowBounds below when driver omits screenshot metadata.
          if (windowBounds) {
            process.stderr.write(
              `[agy-computer-use/sidecar] [FALLBACK-FIRED] severity=warn resolveWindowCoordinateSpace fallback to windowBounds (${windowBounds.width}x${windowBounds.height}): ${err?.message || 'get_window_state failed'}\n`,
            );
          }
        }
      }

      if (!screenshotSize && windowBounds) {
        screenshotSize = { width: Math.round(windowBounds.width), height: Math.round(windowBounds.height) };
      }

      if (screenshotSize) {
        if (windowCoordSpaceCache.size >= 16 && !windowCoordSpaceCache.has(key)) {
          const oldestKey = windowCoordSpaceCache.keys().next().value;
          if (oldestKey !== undefined) windowCoordSpaceCache.delete(oldestKey);
        }
        windowCoordSpaceCache.set(key, {
          windowBounds,
          screenshotSize,
          displayId,
          grounded,
          ts: Date.now(),
        });
      }

      return { win, windowBounds, screenshotSize, displayId, grounded };
    })().finally(() => {
      if (windowCoordSpaceInflight.get(inflightKey) === reqPromise) {
        windowCoordSpaceInflight.delete(inflightKey);
      }
    });

    windowCoordSpaceInflight.set(inflightKey, reqPromise);
    return reqPromise;
  }

  async function resolveWindowElements({ pid, windowId, force = false, throwOnError = false } = {}) {
    const numPid = Number(pid);
    const numWid = Number(windowId);
    if (!Number.isInteger(numPid) || numPid <= 0 || !Number.isInteger(numWid) || numWid <= 0) {
      if (throwOnError) {
        throw new CuaError('INVALID_TARGET', 'pid and window_id must be positive integers');
      }
      return null;
    }
    if (!bridge || typeof bridge.callTool !== 'function') {
      if (throwOnError) {
        throw new CuaError('DISCONNECTED', 'cua-driver bridge is unavailable');
      }
      return null;
    }
    const key = `${numPid}:${numWid}`;
    const now = Date.now();
    const cached = windowElementsCache.get(key);
    if (!force && cached && now - cached.ts < WINDOW_ELEMENTS_TTL_MS) {
      return cached.elements;
    }
    if (!force && windowElementsInflight.has(key)) {
      return windowElementsInflight.get(key);
    }
    const p = (async () => {
      try {
        const res = await bridge.callTool('get_window_state', {
          pid: numPid,
          window_id: numWid,
          include_screenshot: false,
          tree_format: 'elements',
          full_output: true,
          max_elements: 250,
          timeout_ms: 800,
        });
        const sc = extractStructuredContent(res);
        const raw = Array.isArray(sc?.elements) ? sc.elements : [];
        const elements = [];
        for (const item of raw) {
          const f = item?.frame;
          if (!f || typeof f !== 'object') continue;
          const x = Number(f.x);
          const y = Number(f.y);
          const w = Number(f.w ?? f.width);
          const h = Number(f.h ?? f.height);
          if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
            continue;
          }
          const idx = Number(item.element_index);
          const label = String(item.label || '').trim();
          const title = String(item.title || '').trim();
          const description = String(item.description || '').trim();
          const name = label || title || description;
          elements.push({
            index: Number.isInteger(idx) && idx >= 0 ? idx : null,
            role: String(item.role || '').trim(),
            label,
            title,
            description,
            name,
            x: Math.round(x * 10) / 10,
            y: Math.round(y * 10) / 10,
            w: Math.round(w * 10) / 10,
            h: Math.round(h * 10) / 10,
            cx: Math.round((x + w / 2) * 10) / 10,
            cy: Math.round((y + h / 2) * 10) / 10,
          });
        }
        if (windowElementsCache.size >= 16) {
          const oldestKey = windowElementsCache.keys().next().value;
          if (oldestKey !== undefined) windowElementsCache.delete(oldestKey);
        }
        windowElementsCache.set(key, { ts: Date.now(), elements });
        return elements;
      } catch (err) {
        if (throwOnError) throw err;
        if (err instanceof ReferenceError || err instanceof TypeError || err instanceof SyntaxError) {
          process.stderr.write(`[agy-computer-use/sidecar] resolveWindowElements error: ${err.message}\n`);
        }
        return null;
      } finally {
        if (windowElementsInflight.get(key) === p) {
          windowElementsInflight.delete(key);
        }
      }
    })();
    windowElementsInflight.set(key, p);
    return p;
  }

  async function getWindowElements({ pid, windowId, force = false } = {}) {
    const numPid = Number(pid);
    const numWid = Number(windowId);
    if (!Number.isInteger(numPid) || numPid <= 0 || !Number.isInteger(numWid) || numWid <= 0) {
      throw new CuaError('INVALID_TARGET', 'pid and window_id must be positive integers');
    }

    const [rawElements, snap] = await Promise.all([
      resolveWindowElements({ pid: numPid, windowId: numWid, force, throwOnError: true }),
      typeof discovery?.listWindowsOnly === 'function'
        ? discovery.listWindowsOnly({ force }).catch(() => null)
        : discovery?.getSnapshot
          ? discovery.getSnapshot({ force }).catch(() => null)
          : Promise.resolve(null),
    ]);

    const list = Array.isArray(rawElements) ? rawElements : [];
    const matchedWin = snap?.windows?.find((w) => w.pid === numPid && w.windowId === numWid) || null;
    let windowBounds =
      matchedWin?.bounds && Number(matchedWin.bounds.width) > 0 && Number(matchedWin.bounds.height) > 0
        ? {
            x: Number(matchedWin.bounds.x || 0),
            y: Number(matchedWin.bounds.y || 0),
            width: Number(matchedWin.bounds.width),
            height: Number(matchedWin.bounds.height),
          }
        : null;

    if (!windowBounds) {
      const axWin = list.find((el) => el.role === 'AXWindow' && el.w > 0 && el.h > 0);
      if (axWin) {
        windowBounds = { x: axWin.x, y: axWin.y, width: axWin.w, height: axWin.h };
      }
    }

    if (!windowBounds) {
      return { pid: numPid, windowId: numWid, windowBounds: null, elements: [] };
    }

    const winLeft = windowBounds.x;
    const winTop = windowBounds.y;
    const winRight = winLeft + windowBounds.width;
    const winBottom = winTop + windowBounds.height;
    const winW = windowBounds.width;
    const winH = windowBounds.height;

    const normalized = [];
    for (const el of list) {
      // Filter global menu bar elements or any off-window element whose center falls outside target window bounds.
      const centerInside =
        el.cx >= winLeft - 1 &&
        el.cx <= winRight + 1 &&
        el.cy >= winTop - 1 &&
        el.cy <= winBottom + 1;
      if (!centerInside) continue;
      if ((el.role === 'AXMenuBar' || el.role === 'AXMenuBarItem') && (el.y < winTop || el.w > winW + 4)) {
        continue;
      }

      const rawRx = (el.x - winLeft) / winW;
      const rawRy = (el.y - winTop) / winH;
      const rawRx2 = (el.x + el.w - winLeft) / winW;
      const rawRy2 = (el.y + el.h - winTop) / winH;

      const rx = Math.round(Math.max(0, Math.min(1, rawRx)) * 10000) / 10000;
      const ry = Math.round(Math.max(0, Math.min(1, rawRy)) * 10000) / 10000;
      const rx2 = Math.round(Math.max(0, Math.min(1, rawRx2)) * 10000) / 10000;
      const ry2 = Math.round(Math.max(0, Math.min(1, rawRy2)) * 10000) / 10000;
      const rw = Math.round(Math.max(0, rx2 - rx) * 10000) / 10000;
      const rh = Math.round(Math.max(0, ry2 - ry) * 10000) / 10000;
      if (rw <= 0 || rh <= 0) continue;

      normalized.push({
        ...el,
        rx,
        ry,
        rw,
        rh,
      });
    }

    return {
      pid: numPid,
      windowId: numWid,
      windowBounds,
      elements: normalized,
    };
  }

  async function getWindowVisualRegions({ pid, windowId, force = false } = {}) {
    const numPid = Number(pid);
    const numWid = Number(windowId);
    if (!Number.isInteger(numPid) || numPid <= 0 || !Number.isInteger(numWid) || numWid <= 0) {
      throw new CuaError('INVALID_TARGET', 'pid and window_id must be positive integers');
    }
    if (!bridge || typeof bridge.callTool !== 'function') {
      return {
        ok: false,
        available: false,
        code: 'DISCONNECTED',
        error: 'cua-driver bridge is unavailable',
        pid: numPid,
        windowId: numWid,
        windowBounds: null,
        regions: [],
      };
    }
    const key = `${numPid}:${numWid}`;
    const now = Date.now();
    const cached = !force ? windowVisualRegionsCache.get(key) : null;
    if (cached && now - cached.ts < WINDOW_VISUAL_REGIONS_TTL_MS) {
      return cached.result;
    }
    if (!force && windowVisualRegionsInflight.has(key)) {
      return windowVisualRegionsInflight.get(key);
    }
    const reqPromise = (async () => {
      try {
        const [toolRes, win] = await Promise.all([
          bridge.callTool(
            'parse_visual_regions',
            { pid: numPid, window_id: numWid },
            { timeoutMs: 8_000 },
          ),
          findWindowByTarget({ pid: numPid, windowId: numWid, force: false }).catch(() => null),
        ]);
        const sc = extractStructuredContent(toolRes) || {};
        const rawList = Array.isArray(sc.regions)
          ? sc.regions
          : Array.isArray(sc.elements)
            ? sc.elements
            : Array.isArray(sc.boxes)
              ? sc.boxes
              : [];
        const imgW = Number(sc.image_width ?? sc.screenshot_width ?? sc.width ?? win?.bounds?.width ?? 0);
        const imgH = Number(sc.image_height ?? sc.screenshot_height ?? sc.height ?? win?.bounds?.height ?? 0);
        const windowBounds =
          win?.bounds && Number(win.bounds.width) > 0 && Number(win.bounds.height) > 0
            ? {
                x: Number(win.bounds.x || 0),
                y: Number(win.bounds.y || 0),
                width: Number(win.bounds.width),
                height: Number(win.bounds.height),
              }
            : null;
        const regions = [];
        for (let i = 0; i < rawList.length; i += 1) {
          const item = rawList[i];
          if (!item || typeof item !== 'object') continue;
          const b = item.bbox || item.bounds || item.frame || item.rect || item;
          let rx;
          let ry;
          let rw;
          let rh;
          if (Array.isArray(b) && b.length >= 4) {
            const [a, c, d, e] = b.map(Number);
            if (![a, c, d, e].every(Number.isFinite)) continue;
            const isNorm = a <= 1.01 && c <= 1.01 && d <= 1.01 && e <= 1.01;
            if (isNorm) {
              rx = a;
              ry = c;
              rw = d > a ? d - a : d;
              rh = e > c ? e - c : e;
            } else if (imgW > 0 && imgH > 0) {
              rx = a / imgW;
              ry = c / imgH;
              rw = (d > a ? d - a : d) / imgW;
              rh = (e > c ? e - c : e) / imgH;
            } else {
              continue;
            }
          } else {
            const x = Number(b.x ?? b.left ?? b.rx);
            const y = Number(b.y ?? b.top ?? b.ry);
            const w = Number(b.w ?? b.width ?? b.rw ?? (Number.isFinite(Number(b.right)) ? Number(b.right) - x : NaN));
            const h = Number(b.h ?? b.height ?? b.rh ?? (Number.isFinite(Number(b.bottom)) ? Number(b.bottom) - y : NaN));
            if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) continue;
            const isNorm =
              b.rx !== undefined || (x >= 0 && x <= 1.01 && y >= 0 && y <= 1.01 && w <= 1.01 && h <= 1.01);
            if (isNorm) {
              rx = x;
              ry = y;
              rw = w;
              rh = h;
            } else if (imgW > 0 && imgH > 0) {
              rx = x / imgW;
              ry = y / imgH;
              rw = w / imgW;
              rh = h / imgH;
            } else {
              continue;
            }
          }
          rx = Math.round(Math.max(0, Math.min(1, rx)) * 10000) / 10000;
          ry = Math.round(Math.max(0, Math.min(1, ry)) * 10000) / 10000;
          rw = Math.round(Math.max(0, Math.min(1 - rx, rw)) * 10000) / 10000;
          rh = Math.round(Math.max(0, Math.min(1 - ry, rh)) * 10000) / 10000;
          if (rw <= 0 || rh <= 0) continue;
          const label = String(item.label || item.text || item.name || item.description || '').trim().slice(0, 120);
          const role = String(item.role || item.kind || item.type || 'VisualRegion').trim().slice(0, 48);
          const confidence = Number.isFinite(Number(item.confidence ?? item.score))
            ? Math.round(Number(item.confidence ?? item.score) * 1000) / 1000
            : null;
          regions.push({
            index: Number.isInteger(Number(item.index ?? item.id)) ? Number(item.index ?? item.id) : i,
            id: String(item.id || `vr_${i}`),
            role,
            label,
            name: label || role,
            confidence,
            rx,
            ry,
            rw,
            rh,
          });
        }
        const result = {
          ok: true,
          available: true,
          schema: String(sc.schema || 'cua.visual_regions_v1'),
          pid: numPid,
          windowId: numWid,
          windowBounds,
          regions,
        };
        if (windowVisualRegionsCache.size >= 12) {
          const oldest = windowVisualRegionsCache.keys().next().value;
          if (oldest !== undefined) windowVisualRegionsCache.delete(oldest);
        }
        windowVisualRegionsCache.set(key, { ts: Date.now(), result });
        return result;
      } catch (err) {
        return {
          ok: false,
          available: false,
          code: 'PERCEPTION_UNAVAILABLE',
          error: err?.message || 'parse_visual_regions is unavailable (install cua-perception extension)',
          pid: numPid,
          windowId: numWid,
          windowBounds: null,
          regions: [],
        };
      } finally {
        if (windowVisualRegionsInflight.get(key) === reqPromise) {
          windowVisualRegionsInflight.delete(key);
        }
      }
    })();
    windowVisualRegionsInflight.set(key, reqPromise);
    return reqPromise;
  }

  return {
    invalidateWindowCoordCache,
    warmWindowCoordinateSpace,
    findWindowByTarget,
    resolveWindowCoordinateSpace,
    resolveWindowElements,
    getWindowElements,
    getWindowVisualRegions,
  };
}

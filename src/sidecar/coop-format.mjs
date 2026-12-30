// Pure formatting, coordinate normalization, and snapshot fingerprinting helpers for Coop (`src/sidecar/coop-format.mjs`).

import { CuaError } from '../cua/bridge.mjs';
import { cleanText } from '../shared/parse-utils.mjs';

export const DEFAULT_ANNOTATION_DURATION_MS = 8_000;
export const MIN_ANNOTATION_DURATION_MS = 1_000;
export const MAX_ANNOTATION_DURATION_MS = 60_000;
export const MAX_ANNOTATIONS = 12;

const VALID_ANNOTATION_TYPES = new Set(['box', 'arrow', 'dot', 'label']);

export function clampAnnotationDurationMs(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_ANNOTATION_DURATION_MS;
  return Math.max(MIN_ANNOTATION_DURATION_MS, Math.min(MAX_ANNOTATION_DURATION_MS, Math.round(n)));
}

/**
 * Validate and normalize annotation items (1..12).
 * When `windowBounds` is provided (and item.coordSpace !== 'screen'), coordinates are interpreted in
 * `cua-driver`'s window-local screenshot-pixel space (`screenshotSize`, falling back to `windowBounds`
 * 1:1 when unavailable) and mapped cleanly to macOS global logical points (`x/y/width/height/toX/toY`)
 * for Swift while preserving normalized `rx/ry/rw/rh/toRx/toRy` (0..1) for UI fallback overlays.
 */
export function normalizeAnnotations(rawAnnotations, { windowBounds = null, screenshotSize = null } = {}) {
  if (!Array.isArray(rawAnnotations) || rawAnnotations.length === 0) {
    throw new CuaError('INVALID_ARGUMENT', 'annotations must be a non-empty array (1..12 items)');
  }
  if (rawAnnotations.length > MAX_ANNOTATIONS) {
    throw new CuaError('INVALID_ARGUMENT', `annotations exceeds maximum of ${MAX_ANNOTATIONS} items`);
  }

  const hasBounds =
    windowBounds &&
    Number.isFinite(Number(windowBounds.x)) &&
    Number.isFinite(Number(windowBounds.y)) &&
    Number.isFinite(Number(windowBounds.width)) &&
    Number.isFinite(Number(windowBounds.height)) &&
    Number(windowBounds.width) > 0 &&
    Number(windowBounds.height) > 0;
  const bx = hasBounds ? Number(windowBounds.x) : 0;
  const by = hasBounds ? Number(windowBounds.y) : 0;
  const bw = hasBounds ? Number(windowBounds.width) : 0;
  const bh = hasBounds ? Number(windowBounds.height) : 0;

  const hasShotSize =
    screenshotSize &&
    Number.isFinite(Number(screenshotSize.width)) &&
    Number.isFinite(Number(screenshotSize.height)) &&
    Number(screenshotSize.width) > 0 &&
    Number(screenshotSize.height) > 0;
  const srcW = hasShotSize ? Number(screenshotSize.width) : bw;
  const srcH = hasShotSize ? Number(screenshotSize.height) : bh;
  const scaleX = hasBounds && srcW > 0 ? bw / srcW : 1;
  const scaleY = hasBounds && srcH > 0 ? bh / srcH : 1;

  const out = [];
  for (let i = 0; i < rawAnnotations.length; i += 1) {
    const raw = rawAnnotations[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new CuaError('INVALID_ARGUMENT', `annotations[${i}] must be an object`);
    }
    const type = String(raw.type || '').trim().toLowerCase();
    if (!VALID_ANNOTATION_TYPES.has(type)) {
      throw new CuaError('INVALID_ARGUMENT', `annotations[${i}].type must be one of box, arrow, dot, label`);
    }
    const rawX = Number(raw.x);
    const rawY = Number(raw.y);
    if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) {
      throw new CuaError('INVALID_ARGUMENT', `annotations[${i}] requires finite numeric x and y`);
    }

    const isScreenSpace = raw.coordSpace === 'screen' || !hasBounds;
    const x = Math.round((isScreenSpace ? rawX : bx + rawX * scaleX) * 10) / 10;
    const y = Math.round((isScreenSpace ? rawY : by + rawY * scaleY) * 10) / 10;

    const item = { type, x, y };

    let rawW = null;
    if (raw.width !== undefined && raw.width !== null && raw.width !== '') {
      const w = Number(raw.width);
      if (!Number.isFinite(w) || w <= 0) {
        throw new CuaError('INVALID_ARGUMENT', `annotations[${i}].width must be a positive number`);
      }
      rawW = w;
      item.width = Math.round((isScreenSpace ? w : w * scaleX) * 10) / 10;
    } else if (type === 'box') {
      rawW = 80;
      item.width = Math.round((isScreenSpace ? 80 : 80 * scaleX) * 10) / 10;
    }

    let rawH = null;
    if (raw.height !== undefined && raw.height !== null && raw.height !== '') {
      const h = Number(raw.height);
      if (!Number.isFinite(h) || h <= 0) {
        throw new CuaError('INVALID_ARGUMENT', `annotations[${i}].height must be a positive number`);
      }
      rawH = h;
      item.height = Math.round((isScreenSpace ? h : h * scaleY) * 10) / 10;
    } else if (type === 'box') {
      rawH = 40;
      item.height = Math.round((isScreenSpace ? 40 : 40 * scaleY) * 10) / 10;
    }

    const rawToX = raw.toX ?? raw.to_x;
    const rawToY = raw.toY ?? raw.to_y;
    let parsedToX = null;
    let parsedToY = null;
    if (
      (rawToX !== undefined && rawToX !== null && rawToX !== '') ||
      (rawToY !== undefined && rawToY !== null && rawToY !== '')
    ) {
      const tx = Number(rawToX);
      const ty = Number(rawToY);
      if (!Number.isFinite(tx) || !Number.isFinite(ty)) {
        throw new CuaError('INVALID_ARGUMENT', `annotations[${i}].toX and toY must be finite numbers`);
      }
      parsedToX = tx;
      parsedToY = ty;
      item.toX = Math.round((isScreenSpace ? tx : bx + tx * scaleX) * 10) / 10;
      item.toY = Math.round((isScreenSpace ? ty : by + ty * scaleY) * 10) / 10;
    } else if (type === 'arrow') {
      item.toX = Math.round((x + 48) * 10) / 10;
      item.toY = y;
    }

    const label = cleanText(raw.label, 160);
    if (label) item.label = label;

    const color = cleanText(raw.color, 32);
    if (color) item.color = color;

    if (raw.step !== undefined && raw.step !== null && raw.step !== '') {
      const step = Number(raw.step);
      if (Number.isInteger(step) && step >= 1 && step <= 99) {
        item.step = step;
      }
    }

    if (hasBounds) {
      const nx = isScreenSpace ? (rawX - bx) / bw : rawX / srcW;
      const ny = isScreenSpace ? (rawY - by) / bh : rawY / srcH;
      item.rx = Math.round(Math.max(0, Math.min(1, nx)) * 10000) / 10000;
      item.ry = Math.round(Math.max(0, Math.min(1, ny)) * 10000) / 10000;
      if (rawW !== null) {
        const nw = isScreenSpace ? rawW / bw : rawW / srcW;
        item.rw = Math.round(Math.max(0, Math.min(1, nw)) * 10000) / 10000;
      }
      if (rawH !== null) {
        const nh = isScreenSpace ? rawH / bh : rawH / srcH;
        item.rh = Math.round(Math.max(0, Math.min(1, nh)) * 10000) / 10000;
      }
      if (item.toX !== undefined && item.toY !== undefined) {
        const toNx =
          parsedToX !== null && !isScreenSpace ? parsedToX / srcW : (item.toX - bx) / bw;
        const toNy =
          parsedToY !== null && !isScreenSpace ? parsedToY / srcH : (item.toY - by) / bh;
        item.toRx = Math.round(Math.max(0, Math.min(1, toNx)) * 10000) / 10000;
        item.toRy = Math.round(Math.max(0, Math.min(1, toNy)) * 10000) / 10000;
      }
    }

    out.push(item);
  }
  return out;
}

export function formatActionBubbleLabel(toolName, args = {}) {
  const cleanTool = String(toolName || '').trim();
  if (cleanTool === 'hotkey') {
    const keys = Array.isArray(args?.keys)
      ? args.keys.map((k) => cleanText(String(k), 12)).filter(Boolean).join('+')
      : '';
    return keys ? `Hotkey: ${keys}` : 'Hotkey';
  }
  if (cleanTool === 'press_key') {
    const key = cleanText(args?.key || '', 24);
    const mods = Array.isArray(args?.modifiers)
      ? args.modifiers.map((m) => cleanText(String(m), 12)).filter(Boolean)
      : [];
    if (mods.length > 0 && key) {
      return `Key: ${[...mods, key].join('+')}`;
    }
    return key ? `Key: ${key}` : 'Press key';
  }
  if (cleanTool === 'type_text' || cleanTool === 'browser_type') {
    return 'Typing text…';
  }
  if (cleanTool === 'click' || cleanTool === 'browser_click') {
    const target = cleanText(args?.name || args?.role, 32);
    const hold = typeof args?.hold === 'string' ? args.hold.trim().toLowerCase() : '';
    const button = typeof args?.button === 'string' ? args.button.trim().toLowerCase() : '';
    const count = Number(args?.count);
    if (hold === 'down') return target ? `Hold down: ${target}` : 'Hold down';
    if (hold === 'up') return target ? `Release hold: ${target}` : 'Release hold';
    if (button === 'right') return target ? `Right click: ${target}` : 'Right click';
    if (button === 'middle') return target ? `Middle click: ${target}` : 'Middle click';
    if (count === 2) return target ? `Double click: ${target}` : 'Double click';
    if (count === 3) return target ? `Triple click: ${target}` : 'Triple click';
    return target ? `Click: ${target}` : 'Click';
  }
  if (cleanTool === 'double_click') return 'Double click';
  if (cleanTool === 'right_click') return 'Right click';
  if (cleanTool === 'hover' || cleanTool === 'move_cursor') {
    const target = cleanText(args?.name || args?.role, 32);
    return target ? `Hover: ${target}` : 'Hover';
  }
  if (cleanTool === 'scroll') {
    const dir = cleanText(args?.direction, 12);
    return dir ? `Scroll ${dir}` : 'Scroll';
  }
  if (cleanTool === 'drag') {
    if (Array.isArray(args?.path) && args.path.length >= 2) {
      return `Drag (${args.path.length} pts)`;
    }
    return 'Drag';
  }
  if (cleanTool === 'set_agent_cursor') {
    if (args?.enabled === false) return 'Hide cursor';
    if (args?.enabled === true) return 'Show cursor';
    if (args?.badge && typeof args.badge === 'object') {
      if (args.badge.show_session_label === false) return 'Cursor badge off';
      if (args.badge.show_session_label === true) return 'Cursor badge on';
    }
    return 'Agent cursor';
  }
  if (cleanTool === 'browser_cdp') {
    const method = cleanText(args?.method || '', 40);
    return method ? `CDP: ${method}` : 'Browser CDP';
  }
  if (cleanTool === 'get_browser_state') {
    if (args?.include_screenshot === true) return 'Browser snapshot';
    const query = cleanText(args?.query || '', 28);
    if (query) return `Browser query: ${query}`;
    return 'Browser state';
  }
  if (cleanTool === 'apps') {
    if (typeof args?.launch === 'string' && args.launch.trim()) {
      return `Launch: ${cleanText(args.launch, 32)}`;
    }
    if (Number.isInteger(Number(args?.select)) && Number(args.select) > 0) {
      return `Select app #${Number(args.select)}`;
    }
    return 'Apps';
  }
  if (cleanTool === 'computer') {
    if (args?.stop === true) return 'Stop session';
    const actions = Array.isArray(args?.actions) ? args.actions : [];
    if (actions.length === 1 && actions[0] && typeof actions[0] === 'object') {
      const act = actions[0];
      if (act.click) {
        const target = cleanText(act.click.name || '', 32);
        return target ? `Click: ${target}` : 'Click';
      }
      if (act.double_click) return 'Double click';
      if (act.right_click) return 'Right click';
      if (act.hover) return 'Hover';
      if (act.drag) {
        if (Array.isArray(act.drag?.path) && act.drag.path.length >= 2) {
          return `Drag (${act.drag.path.length} pts)`;
        }
        return 'Drag';
      }
      if (act.scroll) {
        const dir = cleanText(act.scroll.direction, 12);
        return dir ? `Scroll ${dir}` : 'Scroll';
      }
      if (act.type || act.insert) return 'Typing text…';
      if (act.set) return 'Set value';
      if (typeof act.key === 'string' && act.key.trim()) return `Key: ${cleanText(act.key, 20)}`;
      if (typeof act.shortcut === 'string' && act.shortcut.trim()) {
        return `Shortcut: ${cleanText(act.shortcut, 20)}`;
      }
    }
    if (actions.length > 0) return `Run ${actions.length} actions`;
    return 'Observe window';
  }
  if (cleanTool === 'browser') {
    if (typeof args?.action === 'string' && args.action.trim()) {
      return formatActionBubbleLabel(args.action, args.arguments || {});
    }
    const profile = cleanText(args?.profile || '', 32);
    const stepCount = Array.isArray(args?.steps) ? args.steps.length : 0;
    if (profile && stepCount > 0) {
      return `Browser (${profile}, ${stepCount} step${stepCount === 1 ? '' : 's'})`;
    }
    if (stepCount > 0) {
      return `Browser (${stepCount} step${stepCount === 1 ? '' : 's'})`;
    }
    if (profile) {
      return `Browser (${profile})`;
    }
    return 'Browser';
  }
  if (cleanTool === 'run_steps') {
    const n = Array.isArray(args?.steps) ? args.steps.length : 0;
    return n > 0 ? `Run ${n} steps` : 'Run steps';
  }
  return cleanTool || 'Action';
}

export function formatTakeoverSummaryText(items = [], userNote = '') {
  const cleanNote = cleanText(userNote, 180);
  const safeItems = Array.isArray(items) ? items : [];
  if (safeItems.length === 0) {
    return cleanNote || 'User handed control back to Agent';
  }

  const latest = safeItems[safeItems.length - 1] || {};
  const app = cleanText(latest.app || '', 48);
  const counts = new Map();
  let typedChars = 0;
  const hotkeys = [];

  for (const item of safeItems) {
    const act = String(item?.action || '').trim();
    if (!act) continue;
    counts.set(act, (counts.get(act) || 0) + 1);
    if (act === 'type_text') {
      const n = Number(item.charCount);
      if (Number.isFinite(n) && n > 0) typedChars += Math.round(n);
    } else if (act === 'hotkey' && Array.isArray(item.keys) && item.keys.length > 0 && hotkeys.length < 3) {
      hotkeys.push(item.keys.join('+'));
    }
  }

  const parts = [];
  for (const [act, count] of counts.entries()) {
    if (act === 'type_text') {
      parts.push(typedChars > 0 ? `type_text(${typedChars} chars)` : `type_text x${count}`);
    } else if (act === 'hotkey' && hotkeys.length > 0) {
      parts.push(`hotkey(${hotkeys.join(', ')})`);
    } else {
      parts.push(count > 1 ? `${act} x${count}` : act);
    }
  }

  const targetPart = app ? ` on ${app}` : '';
  const summary = `User performed ${safeItems.length} takeover action(s)${targetPart}: ${parts.join(', ')}`;
  const combined = cleanNote ? `${summary}. User note: ${cleanNote}` : summary;
  return cleanText(combined, 240);
}

export function extractSnapshotFingerprint(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const revRaw = raw.ui_tree_revision ?? raw.uiTreeRevision ?? raw.revision;
  const rev = Number.isFinite(Number(revRaw)) ? Number(revRaw) : null;
  const title = cleanText(String(raw.window_title ?? raw.title ?? ''), 160);
  const treeText = typeof raw.tree_markdown === 'string'
    ? raw.tree_markdown
    : typeof raw.treeMarkdown === 'string'
      ? raw.treeMarkdown
      : typeof raw.text === 'string'
        ? raw.text
        : '';
  return {
    revision: rev,
    title,
    length: treeText.length,
    text: treeText,
    snippet: treeText.slice(0, 600),
  };
}

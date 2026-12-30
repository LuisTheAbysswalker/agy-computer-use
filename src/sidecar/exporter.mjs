// Privacy-redacted replay exporter (`run_steps` JSON, `run_script` JS, & `cua_script` sandbox JS) for activity timeline (`src/sidecar/exporter.mjs`).

import { CuaError } from '../cua/bridge.mjs';
import { INPUT_TEXT_PLACEHOLDER, parseRunStepItem, sanitizeStepSpec } from '../pip/runtime-bridge.mjs';

export const VALID_EXPORT_FORMATS = Object.freeze(['run_steps', 'run_script', 'cua_script']);
export const MAX_EXPORT_STEPS = 64;

// Canonical `cua-driver >= 0.88.0` tools emitted by `run_steps` / `run_script` exports.
export const RUN_STEPS_ALLOWED_TOOLS = new Set([
  'click',
  'hover',
  'set_value',
  'type_text',
  'press_key',
  'scroll',
  'drag',
  'browser',
]);

// Canonical `cua-driver >= 0.88.0` tools allowed inside exported `cua_script` scripts (`cua.call(tool, args)`).
export const CUA_SCRIPT_ALLOWED_TOOLS = new Set([
  'click',
  'hover',
  'set_value',
  'type_text',
  'press_key',
  'scroll',
  'drag',
  'launch_app',
  'list_apps',
  'list_windows',
  'get_window_state',
  'get_desktop_state',
  'browser',
]);

export const PRESS_KEY_MODIFIER_MAP = Object.freeze({
  cmd: 'cmd',
  command: 'cmd',
  meta: 'cmd',
  ctrl: 'ctrl',
  control: 'ctrl',
  alt: 'alt',
  option: 'alt',
  opt: 'alt',
  shift: 'shift',
  fn: 'fn',
});

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const POINTER_TARGET_TOOLS = new Set(['click', 'hover']);
const CLICK_BUTTONS = new Set(['left', 'right', 'middle']);
const CLICK_HOLDS = new Set(['down', 'up']);
const BROWSER_SCROLL_DIRECTIONS = new Set(['up', 'down', 'left', 'right']);
const BROWSER_PROFILE_RE = /^(?:existing|isolated|isolated:[A-Za-z0-9_-]{1,64})$/;
const WINDOW_SCOPED_SCRIPT_TOOLS = new Set([
  'click',
  'hover',
  'set_value',
  'type_text',
  'press_key',
  'scroll',
  'drag',
  'get_window_state',
  'browser',
]);

const PACKED_SHORTCUT_KEYS = Object.freeze({
  find: { key: 'f', modifiers: ['cmd'] },
  select_all: { key: 'a', modifiers: ['cmd'] },
  save: { key: 's', modifiers: ['cmd'] },
  undo: { key: 'z', modifiers: ['cmd'] },
  redo: { key: 'z', modifiers: ['cmd', 'shift'] },
  copy: { key: 'c', modifiers: ['cmd'] },
  paste: { key: 'v', modifiers: ['cmd'] },
  cut: { key: 'x', modifiers: ['cmd'] },
  new: { key: 'n', modifiers: ['cmd'] },
  open: { key: 'o', modifiers: ['cmd'] },
  close: { key: 'w', modifiers: ['cmd'] },
  print: { key: 'p', modifiers: ['cmd'] },
  refresh: { key: 'r', modifiers: ['cmd'] },
  reload: { key: 'r', modifiers: ['cmd'] },
});

export function normalizePressKeyModifier(raw) {
  if (typeof raw !== 'string') return '';
  const lower = raw.trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(PRESS_KEY_MODIFIER_MAP, lower)
    ? PRESS_KEY_MODIFIER_MAP[lower]
    : '';
}

/**
 * Split a hotkey token list or `+`-delimited shortcut string into canonical `press_key`
 * `{ key, modifiers }` parts for `cua-driver >= 0.88.0`.
 */
export function splitHotkeyTokens(rawTokens, { allowPlusSplit = true } = {}) {
  const list = Array.isArray(rawTokens)
    ? rawTokens
    : typeof rawTokens === 'string'
      ? [rawTokens]
      : null;
  if (!list || list.length === 0) {
    return { ok: false, reason: 'empty', modifiers: [], nonModifiers: [], key: '', nonModifierCount: 0, totalCount: 0 };
  }

  const tokens = [];
  for (const item of list) {
    if (typeof item !== 'string') {
      return { ok: false, reason: 'non_string', modifiers: [], nonModifiers: [], key: '', nonModifierCount: 0, totalCount: 0 };
    }
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > 32 || CONTROL_CHAR_RE.test(trimmed)) {
      return { ok: false, reason: 'invalid_token', modifiers: [], nonModifiers: [], key: '', nonModifierCount: 0, totalCount: 0 };
    }
    if (allowPlusSplit && trimmed.includes('+') && trimmed.length > 1) {
      for (const part of trimmed.split('+')) {
        const cleanPart = part.trim();
        if (!cleanPart || cleanPart.length > 32 || CONTROL_CHAR_RE.test(cleanPart)) {
          return { ok: false, reason: 'invalid_token', modifiers: [], nonModifiers: [], key: '', nonModifierCount: 0, totalCount: 0 };
        }
        tokens.push(cleanPart);
      }
    } else {
      tokens.push(trimmed);
    }
  }

  const modifiers = [];
  const nonModifiers = [];
  for (const tok of tokens) {
    const mod = normalizePressKeyModifier(tok);
    if (mod) {
      if (!modifiers.includes(mod)) modifiers.push(mod);
    } else {
      nonModifiers.push(tok.toLowerCase());
    }
  }
  return {
    ok: true,
    modifiers,
    nonModifiers,
    key: nonModifiers.length > 0 ? nonModifiers[nonModifiers.length - 1] : '',
    nonModifierCount: nonModifiers.length,
    totalCount: modifiers.length + nonModifiers.length,
  };
}

/**
 * Validate and normalize a multi-point drag `path` (`[[x, y], ...]`, 2..maxPoints finite pairs).
 * Returns `null` (fail-closed) if the array has fewer than 2 points or contains any invalid point.
 */
export function sanitizeDragPath(rawPath, { maxPoints = 400 } = {}) {
  if (!Array.isArray(rawPath) || rawPath.length < 2 || rawPath.length > maxPoints) return null;
  const out = [];
  for (const pt of rawPath) {
    let rawX;
    let rawY;
    if (Array.isArray(pt) && pt.length === 2) {
      [rawX, rawY] = pt;
    } else if (pt && typeof pt === 'object' && !Array.isArray(pt)) {
      rawX = pt.x;
      rawY = pt.y;
    } else {
      return null;
    }
    if (
      typeof rawX !== 'number' ||
      !Number.isFinite(rawX) ||
      typeof rawY !== 'number' ||
      !Number.isFinite(rawY)
    ) {
      return null;
    }
    out.push([Math.round(rawX * 100) / 100, Math.round(rawY * 100) / 100]);
  }
  return out;
}

/**
 * Sanitize `cua-driver 0.88+` declarative `browser.steps` (`navigate`, `click`, `type`, `scroll`, `tab`).
 * When `redactText: true` (export boundary), `type.text` is unconditionally replaced with `<INPUT_TEXT>`.
 */
export function sanitizeBrowserDeclarativeSteps(rawSteps, { redactText = true, strict = false, maxSteps = 20 } = {}) {
  if (!Array.isArray(rawSteps)) return null;
  if (strict && (rawSteps.length === 0 || rawSteps.length > maxSteps)) return null;
  const out = [];
  for (const step of rawSteps) {
    if (out.length >= maxSteps) break;
    if (!step || typeof step !== 'object' || Array.isArray(step)) {
      if (strict) return null;
      continue;
    }

    if (typeof step.navigate === 'string' && step.navigate.trim()) {
      const url = step.navigate.trim().slice(0, 2048);
      if (CONTROL_CHAR_RE.test(url)) {
        if (strict) return null;
        continue;
      }
      out.push({ navigate: url });
      continue;
    }

    if (step.click && typeof step.click === 'object' && !Array.isArray(step.click)) {
      if (typeof step.click.selector === 'string' && step.click.selector.trim()) {
        out.push({ click: { selector: step.click.selector.trim().slice(0, 1024) } });
        continue;
      }
      const cx = Number(step.click.x);
      const cy = Number(step.click.y);
      if (
        step.click.x !== undefined &&
        step.click.x !== null &&
        step.click.x !== '' &&
        step.click.y !== undefined &&
        step.click.y !== null &&
        step.click.y !== '' &&
        Number.isFinite(cx) &&
        Number.isFinite(cy) &&
        cx >= 0 &&
        cy >= 0
      ) {
        out.push({ click: { x: Math.round(cx * 100) / 100, y: Math.round(cy * 100) / 100 } });
        continue;
      }
      if (strict) return null;
      continue;
    }

    if (step.type && typeof step.type === 'object' && !Array.isArray(step.type)) {
      const hasText = typeof step.type.text === 'string';
      if (!hasText && strict) return null;
      const typeSpec = {};
      if (typeof step.type.selector === 'string' && step.type.selector.trim()) {
        typeSpec.selector = step.type.selector.trim().slice(0, 1024);
      }
      typeSpec.text = redactText ? INPUT_TEXT_PLACEHOLDER : (hasText ? step.type.text.slice(0, 2048) : INPUT_TEXT_PLACEHOLDER);
      if (typeof step.type.replace === 'boolean') {
        typeSpec.replace = step.type.replace;
      }
      out.push({ type: typeSpec });
      continue;
    }

    if (step.scroll && typeof step.scroll === 'object' && !Array.isArray(step.scroll)) {
      const dir = typeof step.scroll.direction === 'string' ? step.scroll.direction.trim().toLowerCase() : '';
      if (!BROWSER_SCROLL_DIRECTIONS.has(dir)) {
        if (strict) return null;
        continue;
      }
      const scrollSpec = { direction: dir };
      if (step.scroll.amount !== undefined && step.scroll.amount !== null && step.scroll.amount !== '') {
        const amt = Number(step.scroll.amount);
        if (!Number.isFinite(amt) || amt <= 0 || amt > 50_000) {
          if (strict) return null;
        } else {
          scrollSpec.amount = Math.round(amt * 100) / 100;
        }
      }
      if (
        step.scroll.x !== undefined &&
        step.scroll.x !== null &&
        step.scroll.x !== '' &&
        step.scroll.y !== undefined &&
        step.scroll.y !== null &&
        step.scroll.y !== ''
      ) {
        const sx = Number(step.scroll.x);
        const sy = Number(step.scroll.y);
        if (Number.isFinite(sx) && Number.isFinite(sy) && sx >= 0 && sy >= 0) {
          scrollSpec.x = Math.round(sx * 100) / 100;
          scrollSpec.y = Math.round(sy * 100) / 100;
        } else if (strict) {
          return null;
        }
      }
      out.push({ scroll: scrollSpec });
      continue;
    }

    if (typeof step.tab === 'string' && step.tab.trim()) {
      out.push({ tab: step.tab.trim().slice(0, 128) });
      continue;
    }

    if (strict) return null;
  }
  return out.length > 0 ? out : null;
}

function extractPackedTargetArgs(target) {
  const args = {};
  if (Array.isArray(target) && target.length === 2) {
    const px = Number(target[0]);
    const py = Number(target[1]);
    if (Number.isFinite(px) && Number.isFinite(py)) {
      args.x = Math.round(px * 100) / 100;
      args.y = Math.round(py * 100) / 100;
    }
    return args;
  }
  if (!target || typeof target !== 'object' || Array.isArray(target)) return args;
  if (Array.isArray(target.point) && target.point.length === 2) {
    const px = Number(target.point[0]);
    const py = Number(target.point[1]);
    if (Number.isFinite(px) && Number.isFinite(py)) {
      args.x = Math.round(px * 100) / 100;
      args.y = Math.round(py * 100) / 100;
    }
  } else if (
    target.x !== undefined &&
    target.x !== null &&
    target.x !== '' &&
    target.y !== undefined &&
    target.y !== null &&
    target.y !== ''
  ) {
    const px = Number(target.x);
    const py = Number(target.y);
    if (Number.isFinite(px) && Number.isFinite(py)) {
      args.x = Math.round(px * 100) / 100;
      args.y = Math.round(py * 100) / 100;
    }
  }
  if (typeof target.name === 'string' && target.name.trim()) {
    args.name = target.name.trim().slice(0, 96);
  }
  if (typeof target.role === 'string' && target.role.trim()) {
    args.role = target.role.trim().slice(0, 96);
  }
  return args;
}

function mapPackedShortcutToStep(rawShortcut) {
  if (typeof rawShortcut !== 'string') return null;
  const trimmed = rawShortcut.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(PACKED_SHORTCUT_KEYS, lower)) {
    const mapped = PACKED_SHORTCUT_KEYS[lower];
    return { tool: 'press_key', args: { key: mapped.key, modifiers: [...mapped.modifiers] } };
  }
  if (trimmed.includes('+') && trimmed.length > 1) {
    const parsed = splitHotkeyTokens([trimmed], { allowPlusSplit: true });
    if (parsed.ok && parsed.nonModifierCount === 1) {
      return {
        tool: 'press_key',
        args: {
          key: parsed.key,
          ...(parsed.modifiers.length > 0 ? { modifiers: parsed.modifiers } : {}),
        },
      };
    }
    return null;
  }
  return { tool: 'press_key', args: { key: trimmed.slice(0, 32) } };
}

function mapPackedScrollToArgs(scrollSpec) {
  if (!scrollSpec || typeof scrollSpec !== 'object' || Array.isArray(scrollSpec)) return null;
  const args = extractPackedTargetArgs(scrollSpec);
  if (typeof scrollSpec.direction === 'string' && scrollSpec.direction.trim()) {
    args.direction = scrollSpec.direction.trim().toLowerCase().slice(0, 16);
    const amt = Number(scrollSpec.amount);
    if (Number.isFinite(amt) && amt > 0) {
      args.amount = Math.round(amt);
    }
  } else {
    const dx = scrollSpec.dx === undefined || scrollSpec.dx === null || scrollSpec.dx === '' ? 0 : Number(scrollSpec.dx);
    const dy = scrollSpec.dy === undefined || scrollSpec.dy === null || scrollSpec.dy === '' ? 0 : Number(scrollSpec.dy);
    if (Number.isFinite(dx) && Number.isFinite(dy) && (dx !== 0 || dy !== 0)) {
      if (Math.abs(dy) >= Math.abs(dx)) {
        args.direction = dy > 0 ? 'down' : 'up';
        args.amount = Math.max(1, Math.min(50, Math.round(Math.abs(dy) / 40) || 1));
      } else {
        args.direction = dx > 0 ? 'right' : 'left';
        args.amount = Math.max(1, Math.min(50, Math.round(Math.abs(dx) / 40) || 1));
      }
    }
  }
  if (!args.direction && args.x === undefined && args.y === undefined) return null;
  return args;
}

function mapPackedDragToArgs(dragSpec) {
  if (Array.isArray(dragSpec)) {
    if (dragSpec.length >= 2 && (Array.isArray(dragSpec[0]) || (dragSpec[0] && typeof dragSpec[0] === 'object'))) {
      const path = sanitizeDragPath(dragSpec);
      return path ? { path } : null;
    }
    if (dragSpec.length === 4) {
      const nums = dragSpec.map((v) => Number(v));
      if (nums.every((n) => Number.isFinite(n))) {
        return {
          from_x: Math.round(nums[0] * 100) / 100,
          from_y: Math.round(nums[1] * 100) / 100,
          to_x: Math.round(nums[2] * 100) / 100,
          to_y: Math.round(nums[3] * 100) / 100,
        };
      }
    }
    return null;
  }
  if (dragSpec && typeof dragSpec === 'object') {
    if (Array.isArray(dragSpec.path)) {
      const path = sanitizeDragPath(dragSpec.path);
      return path ? { path } : null;
    }
    const fromX = Array.isArray(dragSpec.from) ? Number(dragSpec.from[0]) : Number(dragSpec.from_x ?? dragSpec.x1);
    const fromY = Array.isArray(dragSpec.from) ? Number(dragSpec.from[1]) : Number(dragSpec.from_y ?? dragSpec.y1);
    const toX = Array.isArray(dragSpec.to) ? Number(dragSpec.to[0]) : Number(dragSpec.to_x ?? dragSpec.x2);
    const toY = Array.isArray(dragSpec.to) ? Number(dragSpec.to[1]) : Number(dragSpec.to_y ?? dragSpec.y2);
    if ([fromX, fromY, toX, toY].every((n) => Number.isFinite(n))) {
      return {
        from_x: Math.round(fromX * 100) / 100,
        from_y: Math.round(fromY * 100) / 100,
        to_x: Math.round(toX * 100) / 100,
        to_y: Math.round(toY * 100) / 100,
      };
    }
  }
  return null;
}

function normalizeCanonicalStep(tool, rawArgs = {}) {
  const safeTool = String(tool || '').trim();
  const safeArgs = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? { ...rawArgs } : {};
  if (!safeTool) return null;

  if (safeTool === 'double_click') {
    return { tool: 'click', args: { ...safeArgs, button: 'left', count: 2 } };
  }
  if (safeTool === 'right_click') {
    return { tool: 'click', args: { ...safeArgs, button: 'right' } };
  }
  if (safeTool === 'move_cursor' || safeTool === 'move') {
    return { tool: 'hover', args: safeArgs };
  }
  if (safeTool === 'hotkey' || safeTool === 'shortcut') {
    const { keys, shortcut, ...rest } = safeArgs;
    if (Array.isArray(keys)) {
      const parsed = splitHotkeyTokens(keys, { allowPlusSplit: true });
      if (!parsed.ok || parsed.nonModifierCount !== 1) return null;
      return {
        tool: 'press_key',
        args: {
          ...rest,
          key: parsed.key,
          ...(parsed.modifiers.length > 0 ? { modifiers: parsed.modifiers } : {}),
        },
      };
    }
    if (typeof shortcut === 'string' && shortcut.trim()) {
      const mapped = mapPackedShortcutToStep(shortcut);
      if (!mapped) return null;
      return { tool: 'press_key', args: { ...rest, ...mapped.args } };
    }
    return null;
  }
  return { tool: safeTool, args: safeArgs };
}

export function mapPackedComputerAction(act) {
  if (!act || typeof act !== 'object' || Array.isArray(act)) return null;

  // Flat tagged `{ type | action: 'click' | 'hover' | 'move' | 'drag' | ... }` format (distinct from canonical object `act.type`).
  const flatKind =
    typeof act.action === 'string' && act.action.trim()
      ? act.action.trim().toLowerCase()
      : typeof act.type === 'string' && act.type.trim()
        ? act.type.trim().toLowerCase()
        : '';
  if (flatKind) {
    if (flatKind === 'click') {
      return { tool: 'click', args: extractPackedTargetArgs(act) };
    }
    if (flatKind === 'double_click') {
      return { tool: 'click', args: { ...extractPackedTargetArgs(act), button: 'left', count: 2 } };
    }
    if (flatKind === 'right_click') {
      return { tool: 'click', args: { ...extractPackedTargetArgs(act), button: 'right' } };
    }
    if (flatKind === 'hover' || flatKind === 'move' || flatKind === 'move_cursor') {
      return { tool: 'hover', args: extractPackedTargetArgs(act) };
    }
    if (flatKind === 'triple_click') {
      return { tool: 'click', args: { ...extractPackedTargetArgs(act), button: 'left', count: 3 } };
    }
    if (flatKind === 'middle_click') {
      return { tool: 'click', args: { ...extractPackedTargetArgs(act), button: 'middle' } };
    }
    if (flatKind === 'drag') {
      const dragArgs = mapPackedDragToArgs(act);
      return dragArgs ? { tool: 'drag', args: dragArgs } : null;
    }
    if (flatKind === 'scroll') {
      const scrollArgs = mapPackedScrollToArgs(act);
      return scrollArgs ? { tool: 'scroll', args: scrollArgs } : null;
    }
    if (flatKind === 'type' || flatKind === 'type_text' || flatKind === 'insert') {
      return { tool: 'type_text', args: { ...extractPackedTargetArgs(act), text: INPUT_TEXT_PLACEHOLDER } };
    }
    if (flatKind === 'set' || flatKind === 'set_value') {
      return { tool: 'set_value', args: { ...extractPackedTargetArgs(act), value: INPUT_TEXT_PLACEHOLDER } };
    }
    if (flatKind === 'key' || flatKind === 'press_key') {
      if (typeof act.key === 'string' && act.key.trim()) {
        const trimmedKey = act.key.trim();
        if (!Array.isArray(act.modifiers) && trimmedKey.includes('+') && trimmedKey.length > 1) {
          return mapPackedShortcutToStep(trimmedKey);
        }
        const keyArgs = { key: trimmedKey.slice(0, 32) };
        if (Array.isArray(act.modifiers) && act.modifiers.length > 0) {
          const cleanMods = [];
          for (const m of act.modifiers) {
            const norm = normalizePressKeyModifier(m);
            if (norm && !cleanMods.includes(norm)) cleanMods.push(norm);
          }
          if (cleanMods.length > 0) keyArgs.modifiers = cleanMods;
        }
        return { tool: 'press_key', args: keyArgs };
      }
      return null;
    }
    if (flatKind === 'hotkey' || flatKind === 'shortcut') {
      if (Array.isArray(act.keys) && act.keys.length > 0) {
        const parsed = splitHotkeyTokens(act.keys, { allowPlusSplit: true });
        if (!parsed.ok || parsed.nonModifierCount !== 1) return null;
        return {
          tool: 'press_key',
          args: {
            key: parsed.key,
            ...(parsed.modifiers.length > 0 ? { modifiers: parsed.modifiers } : {}),
          },
        };
      }
      if (typeof act.shortcut === 'string' && act.shortcut.trim()) {
        return mapPackedShortcutToStep(act.shortcut);
      }
      return null;
    }
    return null;
  }

  // Canonical `cua-driver 0.88+` key-discriminated actions (from `sanitizePackedComputerAction`).
  if (act.click !== undefined && act.click !== null && typeof act.click === 'object') {
    return { tool: 'click', args: extractPackedTargetArgs(act.click) };
  }
  if (act.double_click !== undefined && act.double_click !== null && typeof act.double_click === 'object') {
    return { tool: 'click', args: { ...extractPackedTargetArgs(act.double_click), button: 'left', count: 2 } };
  }
  if (act.right_click !== undefined && act.right_click !== null && typeof act.right_click === 'object') {
    return { tool: 'click', args: { ...extractPackedTargetArgs(act.right_click), button: 'right' } };
  }
  if (act.triple_click !== undefined && act.triple_click !== null && typeof act.triple_click === 'object') {
    return { tool: 'click', args: { ...extractPackedTargetArgs(act.triple_click), button: 'left', count: 3 } };
  }
  if (act.middle_click !== undefined && act.middle_click !== null && typeof act.middle_click === 'object') {
    return { tool: 'click', args: { ...extractPackedTargetArgs(act.middle_click), button: 'middle' } };
  }
  if (act.hover !== undefined && act.hover !== null && typeof act.hover === 'object') {
    return { tool: 'hover', args: extractPackedTargetArgs(act.hover) };
  }
  if (act.move !== undefined && act.move !== null && typeof act.move === 'object') {
    return { tool: 'hover', args: extractPackedTargetArgs(act.move) };
  }
  if (act.move_cursor !== undefined && act.move_cursor !== null && typeof act.move_cursor === 'object') {
    return { tool: 'hover', args: extractPackedTargetArgs(act.move_cursor) };
  }
  if (act.drag !== undefined) {
    const dragArgs = mapPackedDragToArgs(act.drag);
    return dragArgs ? { tool: 'drag', args: dragArgs } : null;
  }
  if (act.scroll && typeof act.scroll === 'object' && !Array.isArray(act.scroll)) {
    const scrollArgs = mapPackedScrollToArgs(act.scroll);
    return scrollArgs ? { tool: 'scroll', args: scrollArgs } : null;
  }
  // Privacy invariant: NEVER forward raw typed/set/inserted text.
  if (act.type && typeof act.type === 'object' && !Array.isArray(act.type)) {
    return { tool: 'type_text', args: { ...extractPackedTargetArgs(act.type), text: INPUT_TEXT_PLACEHOLDER } };
  }
  if (act.set && typeof act.set === 'object' && !Array.isArray(act.set)) {
    return { tool: 'set_value', args: { ...extractPackedTargetArgs(act.set), value: INPUT_TEXT_PLACEHOLDER } };
  }
  if (typeof act.insert === 'string') {
    return { tool: 'type_text', args: { text: INPUT_TEXT_PLACEHOLDER } };
  }
  if (typeof act.key === 'string' && act.key.trim()) {
    const trimmed = act.key.trim();
    if (trimmed.includes('+') && trimmed.length > 1) {
      return mapPackedShortcutToStep(trimmed);
    }
    return { tool: 'press_key', args: { key: trimmed.slice(0, 32) } };
  }
  if (typeof act.shortcut === 'string' && act.shortcut.trim()) {
    return mapPackedShortcutToStep(act.shortcut);
  }
  return null;
}

function resolvePackedComputerMeta(spec, fallbackMeta) {
  const compWinId = Number(spec?.args?.window);
  if (!fallbackMeta.windowId && Number.isInteger(compWinId) && compWinId > 0) {
    return { ...fallbackMeta, windowId: compWinId };
  }
  return fallbackMeta;
}

function formatExportTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

function buildSanitizedBrowserArgs(rawArgs, fallbackMeta = {}) {
  const cleanSteps = sanitizeBrowserDeclarativeSteps(rawArgs?.steps, { redactText: true });
  if (!cleanSteps) return null;

  const args = {};
  if (typeof rawArgs?.profile === 'string' && BROWSER_PROFILE_RE.test(rawArgs.profile.trim())) {
    args.profile = rawArgs.profile.trim();
  }
  if (typeof rawArgs?.app === 'string' && rawArgs.app.trim()) {
    args.app = rawArgs.app.trim().slice(0, 96);
  } else if (fallbackMeta.app && !args.profile) {
    args.app = fallbackMeta.app;
  }
  if (typeof rawArgs?.tab === 'string' && rawArgs.tab.trim()) {
    args.tab = rawArgs.tab.trim().slice(0, 128);
  }
  const rawPid = Number(rawArgs?.pid);
  if (Number.isInteger(rawPid) && rawPid > 0) {
    args.pid = rawPid;
  } else if (fallbackMeta.pid && !args.profile) {
    args.pid = fallbackMeta.pid;
  }
  const rawWid = Number(rawArgs?.window_id ?? rawArgs?.windowId);
  if (Number.isInteger(rawWid) && rawWid > 0) {
    args.window_id = rawWid;
  } else if (fallbackMeta.windowId && !args.profile) {
    args.window_id = fallbackMeta.windowId;
  }
  args.steps = cleanSteps;
  return args;
}

function buildCanonicalExportArgs(tool, rawArgs, allowedSet, fallbackMeta = {}, { scopeWindowOnly = false } = {}) {
  const canonical = normalizeCanonicalStep(tool, rawArgs);
  if (!canonical || !allowedSet.has(canonical.tool)) return null;

  if (canonical.tool === 'browser') {
    const browserArgs = buildSanitizedBrowserArgs(canonical.args, fallbackMeta);
    return browserArgs ? { tool: 'browser', args: browserArgs } : null;
  }

  const spec = sanitizeStepSpec(canonical.tool, canonical.args);
  if (!spec || !allowedSet.has(spec.tool)) return null;

  const args = { ...(spec.args || {}) };

  if (spec.tool === 'click') {
    if (typeof canonical.args.button === 'string' && CLICK_BUTTONS.has(canonical.args.button.trim().toLowerCase())) {
      args.button = canonical.args.button.trim().toLowerCase();
    }
    if (Number.isInteger(canonical.args.count) && canonical.args.count >= 1 && canonical.args.count <= 3) {
      args.count = canonical.args.count;
    }
    if (typeof canonical.args.hold === 'string' && CLICK_HOLDS.has(canonical.args.hold.trim().toLowerCase())) {
      args.hold = canonical.args.hold.trim().toLowerCase();
    }
  }

  if (spec.tool === 'press_key') {
    if (typeof args.key !== 'string' || !args.key.trim()) return null;
    if (Array.isArray(canonical.args.modifiers) && canonical.args.modifiers.length > 0) {
      const cleanMods = [];
      for (const m of canonical.args.modifiers) {
        const norm = normalizePressKeyModifier(m);
        if (norm && !cleanMods.includes(norm)) cleanMods.push(norm);
      }
      if (cleanMods.length > 0) args.modifiers = cleanMods;
      else delete args.modifiers;
    }
  }

  // Validate required target fields so exported steps are replayable by cua-driver >= 0.88.0.
  if (POINTER_TARGET_TOOLS.has(spec.tool)) {
    const hasCoords = Number.isFinite(args.x) && Number.isFinite(args.y);
    const hasSelector = Boolean(args.role || args.name);
    if (!hasCoords && !hasSelector) return null;
  } else if (spec.tool === 'drag') {
    const cleanPath = sanitizeDragPath(canonical.args.path);
    if (cleanPath) {
      args.path = cleanPath;
      delete args.from_x;
      delete args.from_y;
      delete args.to_x;
      delete args.to_y;
    } else {
      delete args.path;
      const hasAllCoords =
        Number.isFinite(args.from_x) &&
        Number.isFinite(args.from_y) &&
        Number.isFinite(args.to_x) &&
        Number.isFinite(args.to_y);
      if (!hasAllCoords) return null;
    }
  } else if (spec.tool === 'launch_app') {
    if (!args.name && !args.bundle_id && fallbackMeta.app) {
      args.name = fallbackMeta.app;
    }
    if (!args.name && !args.bundle_id) return null;
  }

  if (!scopeWindowOnly || WINDOW_SCOPED_SCRIPT_TOOLS.has(spec.tool)) {
    if (fallbackMeta.pid && args.pid === undefined) args.pid = fallbackMeta.pid;
    if (fallbackMeta.windowId && args.window_id === undefined) args.window_id = fallbackMeta.windowId;
  }

  // Enforce redaction invariants unconditionally at export boundary.
  if (spec.tool === 'type_text') {
    args.text = INPUT_TEXT_PLACEHOLDER;
  } else if (spec.tool === 'set_value') {
    args.value = INPUT_TEXT_PLACEHOLDER;
  }

  return { tool: spec.tool, args };
}

function buildStepObject(tool, rawArgs, fallbackMeta = {}) {
  const built = buildCanonicalExportArgs(tool, rawArgs, RUN_STEPS_ALLOWED_TOOLS, fallbackMeta);
  if (!built) return null;
  return { tool: built.tool, ...built.args };
}

function readEntryStepArgs(spec) {
  const baseArgs = spec?.args && typeof spec.args === 'object' && !Array.isArray(spec.args) ? spec.args : {};
  if (Array.isArray(spec?.steps) && !Array.isArray(baseArgs.steps)) {
    return { ...baseArgs, steps: spec.steps };
  }
  return baseArgs;
}

function walkExportableEntries(entries, onStep) {
  if (!Array.isArray(entries) || entries.length === 0) return;

  // Sort chronologically (oldest first) so exported steps replay in execution order.
  const ordered = [...entries].sort((a, b) => {
    const dt = Number(a?.ts || 0) - Number(b?.ts || 0);
    if (dt !== 0) return dt;
    return Number(a?.id || 0) - Number(b?.id || 0);
  });

  let emitted = 0;
  const emit = (tool, rawArgs, fallbackMeta) => {
    if (emitted >= MAX_EXPORT_STEPS) return false;
    if (onStep(tool, rawArgs, fallbackMeta)) {
      emitted += 1;
    }
    return emitted < MAX_EXPORT_STEPS;
  };

  for (const entry of ordered) {
    if (emitted >= MAX_EXPORT_STEPS) break;
    if (!entry || typeof entry !== 'object') continue;
    if (entry.isError === true) continue;
    // Skip incomplete in-flight rows; allow finished, instant, or legacy unit-test entries without `phase`.
    if (entry.phase === 'start') continue;
    const tool = String(entry.tool || '').trim();
    if (!tool) continue;

    const fallbackMeta = {
      pid: Number.isInteger(Number(entry.pid)) && Number(entry.pid) > 0 ? Number(entry.pid) : null,
      windowId: Number.isInteger(Number(entry.windowId)) && Number(entry.windowId) > 0 ? Number(entry.windowId) : null,
      app: typeof entry.app === 'string' && entry.app.trim() ? entry.app.trim().slice(0, 96) : '',
    };

    const spec = entry.stepSpec && typeof entry.stepSpec === 'object' ? entry.stepSpec : null;
    if (tool === 'run_steps') {
      if (Array.isArray(spec?.steps) && spec.steps.length > 0) {
        for (const nested of spec.steps) {
          if (emitted >= MAX_EXPORT_STEPS) break;
          if (!nested || typeof nested !== 'object') continue;
          const parsed = parseRunStepItem(nested);
          const nestedTool = parsed ? parsed.tool : String(nested.tool || '').trim();
          const nestedArgs = parsed
            ? parsed.args
            : nested.args && typeof nested.args === 'object'
              ? nested.args
              : nested;
          emit(nestedTool, nestedArgs, fallbackMeta);
        }
      }
      // Never fall through and emit a nested `{ tool: 'run_steps' }` item.
      continue;
    }

    if (tool === 'computer') {
      if (Array.isArray(spec?.actions) && spec.actions.length > 0) {
        const compMeta = resolvePackedComputerMeta(spec, fallbackMeta);
        for (const act of spec.actions) {
          if (emitted >= MAX_EXPORT_STEPS) break;
          const mapped = mapPackedComputerAction(act);
          if (!mapped) continue;
          emit(mapped.tool, mapped.args, compMeta);
        }
      }
      // Never fall through and emit `{ tool: 'computer' }`.
      continue;
    }

    emit(tool, readEntryStepArgs(spec), fallbackMeta);
  }
}

export function extractExportableSteps(entries = []) {
  const steps = [];
  walkExportableEntries(entries, (tool, rawArgs, fallbackMeta) => {
    const stepObj = buildStepObject(tool, rawArgs, fallbackMeta);
    if (!stepObj) return false;
    steps.push(stepObj);
    return true;
  });
  return steps;
}

function buildCuaScriptCall(tool, rawArgs, fallbackMeta = {}) {
  const built = buildCanonicalExportArgs(tool, rawArgs, CUA_SCRIPT_ALLOWED_TOOLS, fallbackMeta, {
    scopeWindowOnly: true,
  });
  if (!built) return null;
  return { skipped: false, tool: built.tool, args: built.args };
}

export function extractCuaScriptItems(entries = []) {
  const items = [];
  walkExportableEntries(entries, (tool, rawArgs, fallbackMeta) => {
    const call = buildCuaScriptCall(tool, rawArgs, fallbackMeta);
    if (!call) return false;
    items.push(call);
    return true;
  });
  return items;
}

export function generateActivityExport(entries = [], { format = 'run_steps', now = new Date() } = {}) {
  const cleanFormat = String(format || '').trim();
  if (!VALID_EXPORT_FORMATS.includes(cleanFormat)) {
    throw new CuaError('INVALID_ARGUMENT', 'format must be "run_steps", "run_script", or "cua_script"');
  }

  const stamp = formatExportTimestamp(now);

  if (cleanFormat === 'cua_script') {
    const items = extractCuaScriptItems(entries);
    const callCount = items.filter((item) => !item.skipped).length;
    const skippedCount = items.length - callCount;
    const lines = [
      `// AGY Computer Use exported cua-driver canonical script (${callCount} step${callCount === 1 ? '' : 's'})`,
      '// Uses canonical cua-driver >= 0.88.0 MCP tool invocations via `cua.call(tool, args)`.',
      `// Privacy notice: text/value inputs are redacted as "${INPUT_TEXT_PLACEHOLDER}" and clipboard contents are excluded.`,
    ];
    for (const item of items) {
      if (item.skipped) {
        lines.push(item.comment);
      } else {
        lines.push(`await cua.call(${JSON.stringify(item.tool)}, ${JSON.stringify(item.args)});`);
      }
    }
    lines.push(`return { ok: true, stepCount: ${callCount} };`);
    lines.push('');

    return {
      ok: true,
      format: 'cua_script',
      stepCount: callCount,
      skippedCount,
      content: lines.join('\n'),
      filename: `agy-cua-script-${stamp}.js`,
    };
  }

  const steps = extractExportableSteps(entries);

  if (cleanFormat === 'run_steps') {
    const content = JSON.stringify({ steps }, null, 2);
    return {
      ok: true,
      format: 'run_steps',
      stepCount: steps.length,
      content,
      filename: `agy-steps-${stamp}.json`,
    };
  }

  const stepsJson = JSON.stringify(steps, null, 2);
  const content = [
    `// AGY Computer Use exported replay script (${steps.length} step${steps.length === 1 ? '' : 's'})`,
    `// Privacy notice: text/value inputs are redacted as "${INPUT_TEXT_PLACEHOLDER}" and clipboard contents are excluded.`,
    `const steps = ${stepsJson};`,
    '',
    'export async function replaySteps(callTool) {',
    '  if (typeof callTool !== "function") {',
    '    throw new TypeError("callTool(name, args) function is required");',
    '  }',
    '  if (steps.length === 0) {',
    '    return { ok: true, stepCount: 0, steps: [] };',
    '  }',
    '  return callTool("run_steps", { steps });',
    '}',
    '',
    'export default steps;',
    '',
  ].join('\n');

  return {
    ok: true,
    format: 'run_script',
    stepCount: steps.length,
    content,
    filename: `agy-script-${stamp}.mjs`,
  };
}

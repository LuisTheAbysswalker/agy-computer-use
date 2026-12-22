// Lightweight loopback discovery file + non-blocking activity notifier from MCP proxy to Sidecar (`src/pip/runtime-bridge.mjs`).

import { existsSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteJson, resolvePluginDataDir } from '../shared/settings.mjs';

export const INPUT_TEXT_PLACEHOLDER = '<INPUT_TEXT>';

export const GUI_ACTIVITY_TOOLS = new Set([
  'launch_app',
  'kill_app',
  'bring_to_front',
  'clipboard_read',
  'clipboard_write',
  'get_window_state',
  'get_desktop_state',
  'run_steps',
  'run_script',
  'click',
  'double_click',
  'right_click',
  'drag',
  'move_cursor',
  'type_text',
  'press_key',
  'hotkey',
  'set_value',
  'scroll',
  'invoke_menu',
  'set_window_frame',
  'agent_display',
  'verify_state',
  'zoom',
  // Curated desktop+browser tools (12 real cua-driver browser tools)
  'page',
  'get_browser_state',
  'browser_prepare',
  'browser_navigate',
  'browser_motion_policy',
  'browser_click',
  'browser_type',
  'browser_select',
  'browser_dialog',
  'browser_set_input_files',
  'browser_download',
  'browser_pointer',
  // Packed cua-driver 0.77.1+ ultra-lean tools
  'apps',
  'computer',
  'browser',
  'recording',
]);

const STRUCTURAL_NUMERIC_KEYS = Object.freeze([
  'pid',
  'window_id',
  'x',
  'y',
  'from_x',
  'from_y',
  'to_x',
  'to_y',
  'nth',
  'delta_x',
  'delta_y',
  'amount',
  'count',
]);

const STRUCTURAL_STRING_KEYS = Object.freeze([
  'app',
  'window',
  'button',
  'role',
  'name',
  'key',
  'direction',
  'by',
  'bundle_id',
]);

const STRUCTURAL_ARRAY_KEYS = Object.freeze(['keys', 'modifier', 'modifiers', 'path', 'menu_path']);

const SHORTHAND_STEP_TOOLS = new Set([
  'click',
  'double_click',
  'right_click',
  'set_value',
  'type_text',
  'press_key',
  'hotkey',
  'scroll',
  'drag',
  'move_cursor',
  'invoke_menu',
  'launch_app',
  'bring_to_front',
  'kill_app',
  'set_window_frame',
  'wait',
]);

export function parseRunStepItem(step) {
  if (!step || typeof step !== 'object' || Array.isArray(step)) return null;
  const explicitTool =
    typeof step.tool === 'string' && step.tool.trim()
      ? step.tool.trim()
      : typeof step.action === 'string' && step.action.trim()
        ? step.action.trim()
        : '';
  if (explicitTool) {
    const stepArgs =
      (step.args && typeof step.args === 'object' && !Array.isArray(step.args) && step.args) ||
      (step.arguments && typeof step.arguments === 'object' && !Array.isArray(step.arguments) && step.arguments) ||
      step;
    return { tool: explicitTool, args: stepArgs };
  }
  // Support cua-driver shorthand step objects: `{ click: { x: 10, y: 20 } }`
  for (const [k, v] of Object.entries(step)) {
    if (
      k !== 'run_steps' &&
      (SHORTHAND_STEP_TOOLS.has(k) || GUI_ACTIVITY_TOOLS.has(k)) &&
      v &&
      typeof v === 'object' &&
      !Array.isArray(v)
    ) {
      const merged = { ...v };
      if (step.delay_ms !== undefined && merged.delay_ms === undefined) merged.delay_ms = step.delay_ms;
      if (step.post_action_wait !== undefined && merged.post_action_wait === undefined) {
        merged.post_action_wait = step.post_action_wait;
      }
      return { tool: k, args: merged };
    }
  }
  return null;
}

function sanitizeStructuralArgs(args) {
  const out = {};
  if (!args || typeof args !== 'object') return out;

  for (const key of STRUCTURAL_NUMERIC_KEYS) {
    const raw = key === 'window_id' && args.window_id === undefined ? args.windowId : args[key];
    if (raw === null || raw === undefined || raw === '') continue;
    const num = Number(raw);
    if (!Number.isFinite(num)) continue;
    if (key === 'pid' || key === 'window_id') {
      if (Number.isInteger(num) && num > 0) out[key] = num;
    } else if (key === 'nth') {
      if (Number.isInteger(num) && num >= 0) out[key] = num;
    } else if (key === 'count') {
      if (Number.isInteger(num) && num > 0 && num <= 20) out[key] = num;
    } else {
      out[key] = Math.round(num * 100) / 100;
    }
  }

  for (const key of STRUCTURAL_STRING_KEYS) {
    const raw = args[key];
    if (typeof raw !== 'string') continue;
    const clean = raw.trim().slice(0, 96);
    if (clean) out[key] = clean;
  }

  for (const key of STRUCTURAL_ARRAY_KEYS) {
    const raw = args[key];
    if (Array.isArray(raw)) {
      const cleaned = raw
        .filter((item) => typeof item === 'string' && item.trim())
        .slice(0, 12)
        .map((item) => item.trim().slice(0, 48));
      if (cleaned.length > 0) out[key] = cleaned;
    } else if (
      (key === 'menu_path' || key === 'path' || key === 'modifier' || key === 'modifiers') &&
      typeof raw === 'string' &&
      raw.trim()
    ) {
      out[key] = raw.trim().slice(0, 96);
    }
  }

  return out;
}

export function sanitizeStepSpec(toolName, args = {}, optionsOrDepth = {}) {
  const opts =
    typeof optionsOrDepth === 'number'
      ? { depth: optionsOrDepth, resolveElement: null }
      : optionsOrDepth && typeof optionsOrDepth === 'object'
        ? optionsOrDepth
        : {};
  const depth = Number.isInteger(opts.depth) ? opts.depth : 0;
  const resolveElement = typeof opts.resolveElement === 'function' ? opts.resolveElement : null;

  const cleanTool = typeof toolName === 'string' ? toolName.trim().slice(0, 64) : '';
  if (!cleanTool) return null;

  const cleanArgs = sanitizeStructuralArgs(args);

  // Resolve ephemeral `element_token` into stable `{ role, name }` when missing so exported steps stay replayable.
  if (resolveElement && typeof args?.element_token === 'string' && args.element_token.trim()) {
    const parsedTok = parseElementTokenRow(args.element_token);
    if (parsedTok.snapshotId && parsedTok.elementIndex !== null) {
      const resolvedEl = resolveElement(parsedTok.snapshotId, parsedTok.elementIndex);
      if (resolvedEl && typeof resolvedEl === 'object') {
        if (!cleanArgs.role && typeof resolvedEl.role === 'string' && resolvedEl.role.trim()) {
          cleanArgs.role = resolvedEl.role.trim().slice(0, 96);
        }
        if (!cleanArgs.name && typeof resolvedEl.name === 'string' && resolvedEl.name.trim()) {
          cleanArgs.name = resolvedEl.name.trim().slice(0, 96);
        }
      }
    }
  }

  // Privacy invariant: NEVER store clipboard content, and ALWAYS redact input text/value.
  if (cleanTool === 'type_text' || cleanTool === 'browser_type') {
    cleanArgs.text = INPUT_TEXT_PLACEHOLDER;
  } else if (cleanTool === 'set_value') {
    cleanArgs.value = INPUT_TEXT_PLACEHOLDER;
  } else if (cleanTool === 'clipboard_read' || cleanTool === 'clipboard_write') {
    // Metadata only: keep at most structural target identifiers (pid/window_id/app), zero clipboard data.
    for (const k of Object.keys(cleanArgs)) {
      if (k !== 'pid' && k !== 'window_id' && k !== 'app') {
        delete cleanArgs[k];
      }
    }
    return { tool: cleanTool, args: cleanArgs };
  }

  if (cleanTool === 'apps') {
    const packedArgs = { ...cleanArgs };
    const selPid = Number(args?.select);
    if (Number.isInteger(selPid) && selPid > 0) packedArgs.select = selPid;
    if (typeof args?.launch === 'string' && args.launch.trim()) {
      packedArgs.launch = args.launch.trim().slice(0, 96);
    }
    return { tool: 'apps', args: packedArgs };
  }

  if (cleanTool === 'browser' && depth === 0) {
    const innerAction = typeof args?.action === 'string' ? args.action.trim().slice(0, 64) : '';
    const innerArgs =
      args?.arguments && typeof args.arguments === 'object' && !Array.isArray(args.arguments)
        ? args.arguments
        : {};
    const innerSpec = innerAction
      ? sanitizeStepSpec(innerAction, innerArgs, { depth: depth + 1, resolveElement })
      : null;
    return {
      tool: 'browser',
      args: innerAction ? { action: innerAction, ...(innerSpec?.args ? { arguments: innerSpec.args } : {}) } : {},
    };
  }

  if (cleanTool === 'recording' && depth === 0) {
    const innerAction = typeof args?.action === 'string' ? args.action.trim().slice(0, 64) : '';
    return { tool: 'recording', args: innerAction ? { action: innerAction } : {} };
  }

  if (cleanTool === 'computer' && depth === 0) {
    const compArgs = { ...cleanArgs };
    const winId = Number(args?.window);
    if (Number.isInteger(winId) && winId > 0) compArgs.window = winId;
    if (args?.stop === true) compArgs.stop = true;
    const cleanActions = [];
    if (Array.isArray(args?.actions)) {
      for (const act of args.actions) {
        if (cleanActions.length >= MAX_CURSOR_STEPS) break;
        if (!act || typeof act !== 'object' || Array.isArray(act)) continue;
        const sanitizedAct = sanitizePackedComputerAction(act);
        if (sanitizedAct) cleanActions.push(sanitizedAct);
      }
    }
    return cleanActions.length > 0
      ? { tool: 'computer', args: compArgs, actions: cleanActions }
      : { tool: 'computer', args: compArgs };
  }

  if (cleanTool === 'run_steps' && depth === 0 && Array.isArray(args?.steps)) {
    const cleanSteps = [];
    for (const step of args.steps) {
      if (cleanSteps.length >= MAX_CURSOR_STEPS) break;
      const parsed = parseRunStepItem(step);
      if (!parsed) continue;
      const subSpec = sanitizeStepSpec(parsed.tool, parsed.args, { depth: depth + 1, resolveElement });
      if (subSpec) cleanSteps.push(subSpec);
    }
    return { tool: 'run_steps', args: cleanArgs, steps: cleanSteps };
  }

  return { tool: cleanTool, args: cleanArgs };
}

export function isForegroundToolCall(toolName, args = {}, depth = 0) {
  if (toolName === 'bring_to_front') return true;
  if (args && typeof args === 'object') {
    if (args.delivery_mode === 'foreground' || args.foreground === true) return true;
    if (toolName === 'browser' && args.arguments && typeof args.arguments === 'object') {
      if (args.arguments.delivery_mode === 'foreground' || args.arguments.foreground === true) {
        return true;
      }
    }
    if (toolName === 'run_steps' && depth < 2 && Array.isArray(args.steps)) {
      for (const step of args.steps) {
        const parsed = parseRunStepItem(step);
        if (!parsed) continue;
        if (isForegroundToolCall(parsed.tool, parsed.args, depth + 1)) {
          return true;
        }
      }
    }
  }
  return false;
}

export const BROWSER_VIEWPORT_CURSOR_TOOLS = new Set([
  'browser_click',
  'browser_pointer',
  'browser',
]);

export const CURSOR_ACTION_TOOLS = new Set([
  'click',
  'double_click',
  'right_click',
  'drag',
  'move_cursor',
  'scroll',
  'type_text',
  'set_value',
  'run_steps',
  'browser_click',
  'browser_pointer',
  'computer',
  'browser',
]);

function sanitizePackedTargetSpec(target) {
  if (Array.isArray(target) && target.length === 2) {
    const px = parseFiniteCoord(target[0]);
    const py = parseFiniteCoord(target[1]);
    if (px !== null && py !== null) {
      return { point: [Math.round(px * 100) / 100, Math.round(py * 100) / 100] };
    }
    return {};
  }
  if (!target || typeof target !== 'object' || Array.isArray(target)) return {};
  const out = {};
  if (typeof target.name === 'string' && target.name.trim()) {
    out.name = target.name.trim().slice(0, 96);
  }
  const row = Number(target.row);
  if (Number.isInteger(row) && row >= 0) out.row = row;
  if (Array.isArray(target.point) && target.point.length === 2) {
    const px = parseFiniteCoord(target.point[0]);
    const py = parseFiniteCoord(target.point[1]);
    if (px !== null && py !== null) {
      out.point = [Math.round(px * 100) / 100, Math.round(py * 100) / 100];
    }
  } else {
    const px = parseFiniteCoord(target.x);
    const py = parseFiniteCoord(target.y);
    if (px !== null && py !== null) {
      out.point = [Math.round(px * 100) / 100, Math.round(py * 100) / 100];
    }
  }
  return out;
}

function parsePackedDragCoords(rawDrag) {
  if (Array.isArray(rawDrag) && rawDrag.length === 4) {
    const x1 = parseFiniteCoord(rawDrag[0]);
    const y1 = parseFiniteCoord(rawDrag[1]);
    const x2 = parseFiniteCoord(rawDrag[2]);
    const y2 = parseFiniteCoord(rawDrag[3]);
    if (x2 !== null && y2 !== null) return { x1, y1, x2, y2 };
    return null;
  }
  if (rawDrag && typeof rawDrag === 'object' && !Array.isArray(rawDrag)) {
    const fromPt = Array.isArray(rawDrag.from)
      ? rawDrag.from
      : Array.isArray(rawDrag.start)
        ? rawDrag.start
        : Array.isArray(rawDrag.from?.point)
          ? rawDrag.from.point
          : null;
    const toPt = Array.isArray(rawDrag.to)
      ? rawDrag.to
      : Array.isArray(rawDrag.end)
        ? rawDrag.end
        : Array.isArray(rawDrag.to?.point)
          ? rawDrag.to.point
          : null;
    const x1 = parseFiniteCoord(rawDrag.from_x ?? rawDrag.x1 ?? fromPt?.[0]);
    const y1 = parseFiniteCoord(rawDrag.from_y ?? rawDrag.y1 ?? fromPt?.[1]);
    const x2 = parseFiniteCoord(rawDrag.to_x ?? rawDrag.x2 ?? toPt?.[0]);
    const y2 = parseFiniteCoord(rawDrag.to_y ?? rawDrag.y2 ?? toPt?.[1]);
    if (x2 !== null && y2 !== null) return { x1, y1, x2, y2 };
  }
  return null;
}

function sanitizePackedComputerAction(act) {
  if (!act || typeof act !== 'object' || Array.isArray(act)) return null;
  if (act.click !== undefined && act.click !== null && typeof act.click === 'object') {
    return { click: sanitizePackedTargetSpec(act.click) };
  }
  if (act.double_click !== undefined && act.double_click !== null && typeof act.double_click === 'object') {
    return { double_click: sanitizePackedTargetSpec(act.double_click) };
  }
  if (act.right_click !== undefined && act.right_click !== null && typeof act.right_click === 'object') {
    return { right_click: sanitizePackedTargetSpec(act.right_click) };
  }
  if (act.triple_click !== undefined && act.triple_click !== null && typeof act.triple_click === 'object') {
    return { triple_click: sanitizePackedTargetSpec(act.triple_click) };
  }
  if (act.middle_click !== undefined && act.middle_click !== null && typeof act.middle_click === 'object') {
    return { middle_click: sanitizePackedTargetSpec(act.middle_click) };
  }
  if (act.move !== undefined && act.move !== null && typeof act.move === 'object') {
    return { move: sanitizePackedTargetSpec(act.move) };
  }
  if (act.move_cursor !== undefined && act.move_cursor !== null && typeof act.move_cursor === 'object') {
    return { move: sanitizePackedTargetSpec(act.move_cursor) };
  }
  if (act.drag !== undefined && act.drag !== null) {
    const d = parsePackedDragCoords(act.drag);
    if (d && d.x1 !== null && d.y1 !== null && d.x2 !== null && d.y2 !== null) {
      return {
        drag: [
          Math.round(d.x1 * 100) / 100,
          Math.round(d.y1 * 100) / 100,
          Math.round(d.x2 * 100) / 100,
          Math.round(d.y2 * 100) / 100,
        ],
      };
    }
  }
  if (act.scroll && typeof act.scroll === 'object' && !Array.isArray(act.scroll)) {
    const pt = Array.isArray(act.scroll.point) && act.scroll.point.length === 2 ? act.scroll.point : null;
    const sx = parseFiniteCoord(act.scroll.x ?? pt?.[0]);
    const sy = parseFiniteCoord(act.scroll.y ?? pt?.[1]);
    const out = {};
    if (sx !== null) out.x = Math.round(sx * 100) / 100;
    if (sy !== null) out.y = Math.round(sy * 100) / 100;
    if (typeof act.scroll.direction === 'string' && act.scroll.direction.trim()) {
      out.direction = act.scroll.direction.trim().slice(0, 16);
    }
    const amt = Number(act.scroll.amount);
    if (Number.isFinite(amt)) out.amount = Math.round(amt);
    return { scroll: out };
  }
  // Privacy invariant: NEVER store typed/set/inserted text in activity logs.
  if (act.type && typeof act.type === 'object') {
    return { type: { ...sanitizePackedTargetSpec(act.type), value: INPUT_TEXT_PLACEHOLDER } };
  }
  if (act.set && typeof act.set === 'object') {
    return { set: { ...sanitizePackedTargetSpec(act.set), value: INPUT_TEXT_PLACEHOLDER } };
  }
  if (typeof act.insert === 'string') {
    return { insert: INPUT_TEXT_PLACEHOLDER };
  }
  if (typeof act.key === 'string' && act.key.trim()) {
    return { key: act.key.trim().slice(0, 32) };
  }
  if (typeof act.shortcut === 'string' && act.shortcut.trim()) {
    return { shortcut: act.shortcut.trim().slice(0, 32) };
  }
  if (typeof act.expect === 'string' && act.expect.trim()) {
    return { expect: act.expect.trim().slice(0, 64) };
  }
  // Support flat `{ action: 'click' | 'move' | 'drag' | 'scroll' | ... }` format cleanly as canonical shorthand.
  const flatKind =
    typeof act.action === 'string' && act.action.trim()
      ? act.action.trim().toLowerCase()
      : typeof act.type === 'string' && act.type.trim()
        ? act.type.trim().toLowerCase()
        : '';
  if (flatKind) {
    if (
      flatKind === 'click' ||
      flatKind === 'double_click' ||
      flatKind === 'right_click' ||
      flatKind === 'triple_click' ||
      flatKind === 'middle_click'
    ) {
      return { [flatKind]: sanitizePackedTargetSpec(act) };
    }
    if (flatKind === 'move' || flatKind === 'move_cursor') {
      return { move: sanitizePackedTargetSpec(act) };
    }
    if (flatKind === 'drag') {
      const d = parsePackedDragCoords(act);
      if (d && d.x1 !== null && d.y1 !== null && d.x2 !== null && d.y2 !== null) {
        return {
          drag: [
            Math.round(d.x1 * 100) / 100,
            Math.round(d.y1 * 100) / 100,
            Math.round(d.x2 * 100) / 100,
            Math.round(d.y2 * 100) / 100,
          ],
        };
      }
    }
    if (flatKind === 'scroll') {
      return sanitizePackedComputerAction({ scroll: act });
    }
    if (flatKind === 'type' || flatKind === 'type_text') {
      return { type: { ...sanitizePackedTargetSpec(act), value: INPUT_TEXT_PLACEHOLDER } };
    }
    if (flatKind === 'set' || flatKind === 'set_value') {
      return { set: { ...sanitizePackedTargetSpec(act), value: INPUT_TEXT_PLACEHOLDER } };
    }
  }
  return null;
}

function extractPackedComputerActionCursorStep(act) {
  if (!act || typeof act !== 'object' || Array.isArray(act)) return null;

  const extractTargetAction = (actionName, target, button = 'left') => {
    if (Array.isArray(target) && target.length === 2) {
      const px = parseFiniteCoord(target[0]);
      const py = parseFiniteCoord(target[1]);
      if (px !== null && py !== null) {
        return {
          coordSpace: 'window',
          x: px,
          y: py,
          fromX: null,
          fromY: null,
          action: actionName,
          button,
          postActionWait: 'default',
          delayMs: 0,
        };
      }
      return null;
    }
    if (!target || typeof target !== 'object' || Array.isArray(target)) return null;
    const rawPt = Array.isArray(target.point) && target.point.length === 2 ? target.point : null;
    const px = parseFiniteCoord(rawPt ? rawPt[0] : target.x);
    const py = parseFiniteCoord(rawPt ? rawPt[1] : target.y);
    if (px !== null && py !== null) {
      return {
        coordSpace: 'window',
        x: px,
        y: py,
        fromX: null,
        fromY: null,
        action: actionName,
        button,
        postActionWait: 'default',
        delayMs: 0,
      };
    }
    const rawRow = target.row !== undefined && target.row !== null ? Number(target.row) : null;
    const elementIndex = Number.isInteger(rawRow) && rawRow >= 0 ? rawRow : null;
    const name = typeof target.name === 'string' ? target.name.trim().slice(0, 64) : '';
    if (elementIndex !== null || name) {
      return {
        coordSpace: 'screen',
        x: null,
        y: null,
        fromX: null,
        fromY: null,
        action: actionName,
        button,
        elementIndex,
        role: '',
        name,
        nth: null,
        postActionWait: 'default',
        delayMs: 0,
      };
    }
    return null;
  };

  if (act.click !== undefined && act.click !== null) return extractTargetAction('click', act.click, 'left');
  if (act.double_click !== undefined && act.double_click !== null) {
    return extractTargetAction('double_click', act.double_click, 'left');
  }
  if (act.right_click !== undefined && act.right_click !== null) {
    return extractTargetAction('right_click', act.right_click, 'right');
  }
  if (act.triple_click !== undefined && act.triple_click !== null) {
    return extractTargetAction('triple_click', act.triple_click, 'left');
  }
  if (act.middle_click !== undefined && act.middle_click !== null) {
    return extractTargetAction('middle_click', act.middle_click, 'middle');
  }
  if (act.move !== undefined && act.move !== null) {
    return extractTargetAction('move_cursor', act.move, 'left');
  }
  if (act.move_cursor !== undefined && act.move_cursor !== null) {
    return extractTargetAction('move_cursor', act.move_cursor, 'left');
  }
  if (act.type && typeof act.type === 'object') return extractTargetAction('type_text', act.type, 'left');
  if (act.set && typeof act.set === 'object') return extractTargetAction('set_value', act.set, 'left');

  if (act.drag !== undefined && act.drag !== null) {
    const d = parsePackedDragCoords(act.drag);
    if (d) {
      return {
        coordSpace: 'window',
        x: d.x2,
        y: d.y2,
        fromX: d.x1,
        fromY: d.y1,
        action: 'drag',
        button: 'left',
        postActionWait: 'default',
        delayMs: 0,
      };
    }
  }

  if (act.scroll && typeof act.scroll === 'object' && !Array.isArray(act.scroll)) {
    const pt = Array.isArray(act.scroll.point) && act.scroll.point.length === 2 ? act.scroll.point : null;
    const sx = parseFiniteCoord(act.scroll.x ?? pt?.[0]);
    const sy = parseFiniteCoord(act.scroll.y ?? pt?.[1]);
    if (sx !== null && sy !== null) {
      return {
        coordSpace: 'window',
        x: sx,
        y: sy,
        fromX: null,
        fromY: null,
        action: 'scroll',
        button: 'left',
        postActionWait: 'default',
        delayMs: 0,
      };
    }
  }

  // Also support flat `{ action: 'click' | 'double_click' | 'right_click' | 'triple_click' | 'middle_click' | 'move' | 'drag' | 'scroll', ... }`
  const flatKind =
    typeof act.action === 'string' && act.action.trim()
      ? act.action.trim().toLowerCase()
      : typeof act.type === 'string' && act.type.trim()
        ? act.type.trim().toLowerCase()
        : '';
  if (flatKind) {
    if (flatKind === 'click') {
      const btn = typeof act.button === 'string' && act.button ? act.button : 'left';
      return extractTargetAction('click', act, btn);
    }
    if (flatKind === 'double_click') return extractTargetAction('double_click', act, 'left');
    if (flatKind === 'right_click') return extractTargetAction('right_click', act, 'right');
    if (flatKind === 'triple_click') return extractTargetAction('triple_click', act, 'left');
    if (flatKind === 'middle_click') return extractTargetAction('middle_click', act, 'middle');
    if (flatKind === 'move' || flatKind === 'move_cursor') return extractTargetAction('move_cursor', act, 'left');
    if (flatKind === 'drag') {
      const d = parsePackedDragCoords(act);
      if (d) {
        return {
          coordSpace: 'window',
          x: d.x2,
          y: d.y2,
          fromX: d.x1,
          fromY: d.y1,
          action: 'drag',
          button: 'left',
          postActionWait: 'default',
          delayMs: 0,
        };
      }
    }
    if (flatKind === 'scroll') {
      const pt = Array.isArray(act.point) && act.point.length === 2 ? act.point : null;
      const sx = parseFiniteCoord(act.x ?? pt?.[0]);
      const sy = parseFiniteCoord(act.y ?? pt?.[1]);
      if (sx !== null && sy !== null) {
        return {
          coordSpace: 'window',
          x: sx,
          y: sy,
          fromX: null,
          fromY: null,
          action: 'scroll',
          button: 'left',
          postActionWait: 'default',
          delayMs: 0,
        };
      }
    }
  }

  return null;
}

const MAX_CURSOR_STEPS = 32;

function parseFiniteCoord(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function parseElementTokenRow(token) {
  if (typeof token !== 'string') return { snapshotId: '', elementIndex: null };
  const m = token.trim().match(/^([a-z][0-9a-f]{4,}):(\d+)$/i);
  if (!m) return { snapshotId: '', elementIndex: null };
  const idx = Number(m[2]);
  return {
    snapshotId: m[1],
    elementIndex: Number.isInteger(idx) && idx >= 0 ? idx : null,
  };
}

function extractSingleCursorStep(toolName, args = {}, { resolveElement = null, defaultDelayMs = 0 } = {}) {
  if (!args || typeof args !== 'object') return null;
  if (!CURSOR_ACTION_TOOLS.has(toolName) || toolName === 'run_steps') return null;
  // Browser tool coordinates are viewport-relative, NOT native window pixels; rely only on screen-space get_agent_cursor_state.
  if (BROWSER_VIEWPORT_CURSOR_TOOLS.has(toolName)) return null;

  const scope = String(args.scope || args.target?.kind || 'window').toLowerCase();
  const coordSpace = scope === 'desktop' ? 'screen' : 'window';
  const button =
    toolName === 'right_click'
      ? 'right'
      : typeof args.button === 'string' && args.button
        ? args.button
        : 'left';
  const postActionWait =
    typeof args.post_action_wait === 'string' && args.post_action_wait
      ? args.post_action_wait.trim().toLowerCase()
      : 'default';
  const rawDelay = Number(args.delay_ms ?? defaultDelayMs);
  const delayMs = Number.isFinite(rawDelay) && rawDelay > 0 ? Math.min(2_000, Math.round(rawDelay)) : 0;

  if (args.from_zoom !== true) {
    if (toolName === 'drag') {
      const fromX = parseFiniteCoord(args.from_x);
      const fromY = parseFiniteCoord(args.from_y);
      const toX = parseFiniteCoord(args.to_x);
      const toY = parseFiniteCoord(args.to_y);
      if (toX !== null && toY !== null) {
        return {
          coordSpace,
          x: toX,
          y: toY,
          fromX,
          fromY,
          action: 'drag',
          button,
          postActionWait,
          delayMs,
        };
      }
    } else {
      const x = parseFiniteCoord(args.x);
      const y = parseFiniteCoord(args.y);
      if (x !== null && y !== null) {
        return {
          coordSpace,
          x,
          y,
          fromX: null,
          fromY: null,
          action: toolName,
          button,
          postActionWait,
          delayMs,
        };
      }
    }
  }

  const elementToken = typeof args.element_token === 'string' ? args.element_token.trim() : '';
  const parsedTok = parseElementTokenRow(elementToken);
  const resolvedEl =
    parsedTok.snapshotId && parsedTok.elementIndex !== null && typeof resolveElement === 'function'
      ? resolveElement(parsedTok.snapshotId, parsedTok.elementIndex)
      : null;

  const role = String(args.role || resolvedEl?.role || '').trim().slice(0, 48);
  const name = String(args.name || args.title || args.label || resolvedEl?.name || '').trim().slice(0, 64);
  const rawNth = args.nth !== undefined && args.nth !== null ? Number(args.nth) : null;
  const nth = Number.isInteger(rawNth) && rawNth >= 0 ? rawNth : null;

  if (parsedTok.elementIndex !== null || name || role) {
    return {
      coordSpace: 'screen',
      x: null,
      y: null,
      fromX: null,
      fromY: null,
      action: toolName,
      button,
      elementIndex: parsedTok.elementIndex,
      role,
      name,
      nth,
      postActionWait,
      delayMs,
    };
  }
  return null;
}

export function extractCursorStepsFromToolArgs(toolName, args = {}, { resolveElement = null } = {}) {
  if (!args || typeof args !== 'object') return [];
  if (toolName === 'computer' && Array.isArray(args.actions)) {
    const steps = [];
    for (const act of args.actions) {
      if (steps.length >= MAX_CURSOR_STEPS) break;
      const extracted = extractPackedComputerActionCursorStep(act);
      if (extracted) steps.push(extracted);
    }
    return steps;
  }
  if (toolName === 'run_steps' && Array.isArray(args.steps)) {
    const rawBatchDelay = Number(args.delay_ms);
    const batchDelayMs =
      Number.isFinite(rawBatchDelay) && rawBatchDelay > 0 ? Math.min(2_000, Math.round(rawBatchDelay)) : 0;
    const steps = [];
    for (const step of args.steps) {
      if (steps.length >= MAX_CURSOR_STEPS) break;
      if (!step || typeof step !== 'object') continue;
      const parsed = parseRunStepItem(step);
      const stepTool = parsed ? parsed.tool : String(step.tool || step.action || '').trim();
      const stepArgs = parsed
        ? parsed.args
        : (step.args && typeof step.args === 'object' && step.args) ||
          (step.arguments && typeof step.arguments === 'object' && step.arguments) ||
          step;
      const extracted = extractSingleCursorStep(stepTool || 'click', stepArgs, {
        resolveElement,
        defaultDelayMs: batchDelayMs,
      });
      if (extracted) steps.push(extracted);
    }
    return steps;
  }
  const single = extractSingleCursorStep(toolName, args, { resolveElement });
  return single ? [single] : [];
}

export function extractCursorHintFromToolArgs(toolName, args = {}) {
  if (!args || typeof args !== 'object') return null;
  if (toolName === 'computer' && Array.isArray(args.actions)) {
    for (let i = args.actions.length - 1; i >= 0; i -= 1) {
      const step = extractPackedComputerActionCursorStep(args.actions[i]);
      if (step && step.x !== null && step.y !== null) {
        return {
          coordSpace: step.coordSpace,
          x: step.x,
          y: step.y,
          fromX: step.fromX,
          fromY: step.fromY,
          action: step.action,
          button: step.button,
        };
      }
    }
    return null;
  }
  if (toolName === 'run_steps' && Array.isArray(args.steps)) {
    for (let i = args.steps.length - 1; i >= 0; i -= 1) {
      const step = args.steps[i];
      if (!step || typeof step !== 'object') continue;
      const parsed = parseRunStepItem(step);
      const stepTool = parsed ? parsed.tool : String(step.tool || step.action || step.name || '').trim();
      const stepArgs = parsed
        ? parsed.args
        : (step.args && typeof step.args === 'object' && step.args) ||
          (step.arguments && typeof step.arguments === 'object' && step.arguments) ||
          step;
      const nested = extractCursorHintFromToolArgs(stepTool || 'click', stepArgs);
      if (nested) return nested;
    }
    return null;
  }
  if (!CURSOR_ACTION_TOOLS.has(toolName)) return null;
  // Browser tool coordinates are viewport-relative, NOT native window pixels; rely only on screen-space get_agent_cursor_state.
  if (BROWSER_VIEWPORT_CURSOR_TOOLS.has(toolName)) return null;
  // Coordinates inside a zoomed crop are not full-window points; let get_agent_cursor_state supply post-translation screen coords.
  if (args.from_zoom === true) return null;
  const scope = String(args.scope || args.target?.kind || 'window').toLowerCase();
  const coordSpace = scope === 'desktop' ? 'screen' : 'window';
  const button =
    toolName === 'right_click'
      ? 'right'
      : typeof args.button === 'string' && args.button
        ? args.button
        : 'left';

  if (toolName === 'drag') {
    const fromX = parseFiniteCoord(args.from_x);
    const fromY = parseFiniteCoord(args.from_y);
    const toX = parseFiniteCoord(args.to_x);
    const toY = parseFiniteCoord(args.to_y);
    if (toX !== null && toY !== null) {
      return {
        coordSpace,
        x: toX,
        y: toY,
        fromX,
        fromY,
        action: 'drag',
        button,
      };
    }
    return null;
  }

  const x = parseFiniteCoord(args.x);
  const y = parseFiniteCoord(args.y);
  if (x !== null && y !== null) {
    return {
      coordSpace,
      x,
      y,
      fromX: null,
      fromY: null,
      action: toolName,
      button,
    };
  }
  return null;
}

export function resolveRuntimeFilePath(options = {}) {
  const env = options.env || process.env;
  if (env.AGY_CU_RUNTIME_PATH && env.AGY_CU_RUNTIME_PATH.trim()) {
    return env.AGY_CU_RUNTIME_PATH.trim();
  }
  return join(resolvePluginDataDir(options), 'runtime.json');
}

// Lightweight mtime+size cache keyed by filePath to avoid redundant sync file reads on MCP hot-path events.
const runtimeEndpointCache = new Map();
const MAX_RUNTIME_CACHE_ENTRIES = 8;

export function writeRuntimeEndpoint({ origin, port, token, pid = process.pid, filePath = resolveRuntimeFilePath() }) {
  try {
    atomicWriteJson(filePath, { origin, port, token, pid, updatedAt: Date.now() });
    runtimeEndpointCache.delete(filePath);
    return true;
  } catch {
    return false;
  }
}

export function clearRuntimeEndpoint({ pid = process.pid, filePath = resolveRuntimeFilePath() } = {}) {
  try {
    if (!existsSync(filePath)) {
      runtimeEndpointCache.delete(filePath);
      return;
    }
    const raw = JSON.parse(readFileSync(filePath, 'utf8'));
    if (raw?.pid && raw.pid !== pid) return;
    unlinkSync(filePath);
    runtimeEndpointCache.delete(filePath);
  } catch {
    // Ignore cleanup errors.
  }
}

export function readRuntimeEndpoint(filePath = resolveRuntimeFilePath()) {
  try {
    const st = statSync(filePath);
    if (!st.isFile()) {
      runtimeEndpointCache.delete(filePath);
      return null;
    }
    const cached = runtimeEndpointCache.get(filePath);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      return cached.value ? { ...cached.value } : null;
    }
    const raw = JSON.parse(readFileSync(filePath, 'utf8'));
    const value = raw?.origin && raw?.token ? raw : null;
    if (runtimeEndpointCache.size >= MAX_RUNTIME_CACHE_ENTRIES && !runtimeEndpointCache.has(filePath)) {
      const oldestKey = runtimeEndpointCache.keys().next().value;
      if (oldestKey !== undefined) runtimeEndpointCache.delete(oldestKey);
    }
    runtimeEndpointCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, value });
    return value ? { ...value } : null;
  } catch {
    runtimeEndpointCache.delete(filePath);
    return null;
  }
}

export function extractSnapshotIdFromToken(token) {
  if (typeof token !== 'string') return '';
  const m = token.trim().match(/^([a-z][0-9a-f]{4,}):\d+$/i);
  return m ? m[1] : '';
}

function readTargetFields(obj, toolName = '') {
  if (!obj || typeof obj !== 'object') {
    return { pid: null, windowId: null, app: '', elementToken: '' };
  }
  const rawPid = Number(toolName === 'apps' ? obj.select ?? obj.pid : obj.pid);
  const rawWid = Number(
    toolName === 'computer' ? obj.window ?? obj.window_id ?? obj.windowId : obj.window_id ?? obj.windowId,
  );
  const app = String(
    obj.app ||
      obj.app_name ||
      obj.bundle_id ||
      (toolName === 'launch_app' ? obj.name : '') ||
      (toolName === 'apps' ? obj.launch : '') ||
      '',
  ).trim();
  const elementToken = typeof obj.element_token === 'string' ? obj.element_token.trim() : '';
  return {
    pid: Number.isInteger(rawPid) && rawPid > 0 ? rawPid : null,
    windowId: Number.isInteger(rawWid) && rawWid > 0 ? rawWid : null,
    app,
    elementToken,
  };
}

export function extractConversationIdFromSession(session) {
  if (typeof session !== 'string') return '';
  const m = session
    .trim()
    .match(/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[:_-]|$)/i);
  return m ? m[1] : '';
}

export function parseElementsFromTreeMarkdown(markdown) {
  if (typeof markdown !== 'string' || !markdown) return null;
  const map = new Map();
  const lines = markdown.split('\n');
  for (const line of lines) {
    if (map.size >= 400) break;
    const m = line.match(/^\s*-\s*\[(\d+)\]\s+([A-Za-z][A-Za-z0-9_]*)(?:\s+(?:"([^"\n]{1,64})"|\(([^)\n]{1,64})\)))?/);
    if (!m) continue;
    const idx = Number(m[1]);
    if (!Number.isInteger(idx) || idx < 0) continue;
    const role = m[2];
    const name = String(m[3] || m[4] || '').trim();
    map.set(idx, { role, name });
  }
  return map.size > 0 ? map : null;
}

export function extractActivityFromToolCall(
  toolName,
  args = {},
  {
    resolveSnapshot = null,
    resolveElement = null,
    resolveBrowserTarget = null,
    resolvePackedTarget = null,
    conversationId = '',
  } = {},
) {
  const nestedPackedArgs =
    (toolName === 'browser' || toolName === 'recording') &&
    args?.arguments &&
    typeof args.arguments === 'object' &&
    !Array.isArray(args.arguments)
      ? args.arguments
      : null;
  const session =
    typeof args?.session === 'string'
      ? args.session
      : typeof nestedPackedArgs?.session === 'string'
        ? nestedPackedArgs.session
        : '';
  let cleanConvId = String(
    conversationId ||
      args?.conversation_id ||
      args?._conversation_id ||
      nestedPackedArgs?.conversation_id ||
      nestedPackedArgs?._conversation_id ||
      extractConversationIdFromSession(session) ||
      '',
  ).trim();

  if (toolName === 'end_session') {
    return {
      tool: 'end_session',
      session,
      conversationId: cleanConvId,
      phase: 'end',
      ended: true,
    };
  }
  if (!GUI_ACTIVITY_TOOLS.has(toolName)) return null;

  const top = readTargetFields(args, toolName);
  let { pid, windowId, app, elementToken } = top;

  if (nestedPackedArgs) {
    const innerAction = typeof args?.action === 'string' ? args.action.trim() : '';
    const innerFields = readTargetFields(nestedPackedArgs, innerAction);
    if (!pid && innerFields.pid) pid = innerFields.pid;
    if (!windowId && innerFields.windowId) windowId = innerFields.windowId;
    if (!app && innerFields.app) app = innerFields.app;
    if (!elementToken && innerFields.elementToken) elementToken = innerFields.elementToken;
  }

  // For batched `run_steps`, also inspect nested steps and observe target if top-level omitted them.
  if (toolName === 'run_steps' && args && typeof args === 'object') {
    const nestedSources = [];
    if (Array.isArray(args.steps)) {
      for (const step of args.steps) {
        if (step && typeof step === 'object') {
          const parsed = parseRunStepItem(step);
          const stepTool = parsed ? parsed.tool : String(step.tool || step.action || '').trim();
          nestedSources.push({ src: step, tool: stepTool });
          if (parsed && parsed.args !== step) nestedSources.push({ src: parsed.args, tool: stepTool });
          if (step.args && typeof step.args === 'object') nestedSources.push({ src: step.args, tool: stepTool });
          if (step.arguments && typeof step.arguments === 'object') nestedSources.push({ src: step.arguments, tool: stepTool });
        }
      }
    }
    if (args.observe && typeof args.observe === 'object') {
      nestedSources.push({ src: args.observe, tool: '' });
    }
    for (const item of nestedSources) {
      const f = readTargetFields(item.src, item.tool);
      if (!pid && f.pid) pid = f.pid;
      if (!windowId && f.windowId) windowId = f.windowId;
      if (!app && f.app) app = f.app;
      if (!elementToken && f.elementToken) elementToken = f.elementToken;
      if (pid && windowId) break;
    }
  }

  // Browser target_id carries bound window & conversation identity for desktop+browser & packed browser tools.
  const targetId = String(
    args?.target_id ?? args?.targetId ?? nestedPackedArgs?.target_id ?? nestedPackedArgs?.targetId ?? '',
  ).trim();
  if (targetId && typeof resolveBrowserTarget === 'function') {
    const cachedTarget = resolveBrowserTarget(targetId);
    if (cachedTarget && typeof cachedTarget === 'object') {
      if (!pid && cachedTarget.pid) pid = cachedTarget.pid;
      if (!windowId && cachedTarget.windowId) windowId = cachedTarget.windowId;
      if (!app && cachedTarget.app) app = cachedTarget.app;
      if (!cleanConvId && cachedTarget.conversationId) cleanConvId = cachedTarget.conversationId;
    }
  }

  // Element tokens (`<snapshot_id>:<row>`) carry implicit target identity when pid/window_id are omitted.
  if (elementToken && typeof resolveSnapshot === 'function') {
    const snapId = extractSnapshotIdFromToken(elementToken);
    if (snapId) {
      const cached = resolveSnapshot(snapId);
      if (cached && typeof cached === 'object') {
        if (!pid && cached.pid) pid = cached.pid;
        if (!windowId && cached.windowId) windowId = cached.windowId;
        if (!app && cached.app) app = cached.app;
        if (!cleanConvId && cached.conversationId) cleanConvId = cached.conversationId;
      }
    }
  }

  // Packed target state (`apps` select/launch -> `computer` / `recording` / `browser`) fills omitted target identity.
  if (
    typeof resolvePackedTarget === 'function' &&
    (toolName === 'computer' || toolName === 'recording' || toolName === 'browser')
  ) {
    const packed = resolvePackedTarget({ toolName, args, pid, windowId, app });
    if (packed && typeof packed === 'object') {
      if (!pid && packed.pid) pid = packed.pid;
      if (!windowId && packed.windowId) windowId = packed.windowId;
      if (!app && packed.app) app = packed.app;
      if (!cleanConvId && packed.conversationId) cleanConvId = packed.conversationId;
    }
  }

  if (toolName === 'computer' && args?.stop === true) {
    return {
      tool: 'computer',
      pid,
      windowId,
      app,
      session,
      conversationId: cleanConvId,
      phase: 'end',
      ended: true,
      foreground: false,
      stepSpec: sanitizeStepSpec(toolName, args, { resolveElement }),
    };
  }

  const cursorHint = extractCursorHintFromToolArgs(toolName, args);
  const cursorSteps = extractCursorStepsFromToolArgs(toolName, args, { resolveElement });
  const foreground = isForegroundToolCall(toolName, args);
  const stepSpec = sanitizeStepSpec(toolName, args, { resolveElement });
  const activity = {
    tool: toolName,
    pid,
    windowId,
    app,
    session,
    conversationId: cleanConvId,
    phase: 'start',
    ended: false,
    foreground,
    stepSpec,
  };
  if (cursorHint) {
    activity.cursor = cursorHint;
  }
  if (cursorSteps.length > 0) {
    activity.cursorSteps = cursorSteps;
  }
  return activity;
}

export const MAX_PENDING_ACTIVITY_NOTIFICATIONS = 64;
const activityNotifyQueues = new Map();

function dropOldestLowPriorityItem(queue) {
  const cursorIdx = queue.findIndex((item) => item?.payload?.phase === 'cursor');
  if (cursorIdx !== -1) {
    queue.splice(cursorIdx, 1);
    return;
  }
  const nonTerminalIdx = queue.findIndex(
    (item) => item?.payload?.phase !== 'finish' && item?.payload?.phase !== 'end' && !item?.payload?.ended,
  );
  if (nonTerminalIdx !== -1) {
    queue.splice(nonTerminalIdx, 1);
    return;
  }
  queue.shift();
}

async function drainActivityNotifyQueue(queueKey, state) {
  if (state.draining) return;
  state.draining = true;
  try {
    while (state.queue.length > 0) {
      const item = state.queue.shift();
      const endpoint = readRuntimeEndpoint(item.filePath);
      if (!endpoint) continue;
      try {
        await item.fetchFn(`${endpoint.origin}/api/pip/activity`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Sidecar-Token': endpoint.token,
          },
          body: JSON.stringify(item.payload),
          signal: AbortSignal.timeout(1_200),
        });
      } catch {
        // Never block or throw inside MCP hot path; continue draining subsequent events in FIFO order.
      }
    }
  } finally {
    state.draining = false;
    if (state.queue.length > 0) {
      void drainActivityNotifyQueue(queueKey, state);
    } else if (activityNotifyQueues.get(queueKey) === state) {
      activityNotifyQueues.delete(queueKey);
    }
  }
}

/**
 * Serialized, bounded FIFO fire-and-forget notification to the local Sidecar so floating PiP pops up
 * instantaneously without adding latency to the MCP tool call, while guaranteeing a fast tool's `finish`
 * POST can never overtake its own `start` POST.
 */
export function notifySidecarActivity(
  payload,
  { filePath = resolveRuntimeFilePath(), fetchFn = globalThis.fetch } = {},
) {
  if (!payload || typeof fetchFn !== 'function') return;
  const endpoint = readRuntimeEndpoint(filePath);
  if (!endpoint) return;
  try {
    const queueKey = String(filePath || '');
    let state = activityNotifyQueues.get(queueKey);
    if (!state) {
      state = { queue: [], draining: false };
      activityNotifyQueues.set(queueKey, state);
    }
    if (state.queue.length >= MAX_PENDING_ACTIVITY_NOTIFICATIONS) {
      dropOldestLowPriorityItem(state.queue);
    }
    state.queue.push({ payload, filePath, fetchFn });
    if (!state.draining) {
      void drainActivityNotifyQueue(queueKey, state);
    }
  } catch {
    // Never block or throw inside MCP hot path.
  }
}

/**
 * Synchronous-style (awaited) preflight check against local Sidecar `/api/agent/preflight`.
 * Returns `{ reachable: false, code: 'SIDECAR_UNAVAILABLE', error }` if Sidecar is offline or errors,
 * or `{ reachable: true, ...responseJson }` when Sidecar answered cleanly.
 */
export async function preflightSidecarAction(
  payload,
  { filePath = resolveRuntimeFilePath(), fetchFn = globalThis.fetch, timeoutMs = 185_000, signal = null } = {},
) {
  if (typeof fetchFn !== 'function') {
    return { reachable: false, code: 'SIDECAR_UNAVAILABLE', error: 'Fetch implementation unavailable' };
  }
  if (signal?.aborted) {
    return { reachable: false, aborted: true, code: 'CANCELLED', error: 'Preflight aborted by caller' };
  }
  const endpoint = readRuntimeEndpoint(filePath);
  if (!endpoint) {
    return { reachable: false, code: 'SIDECAR_UNAVAILABLE', error: 'Sidecar runtime endpoint not found' };
  }
  const safeTimeout =
    Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : 185_000;
  const timeoutSignal = AbortSignal.timeout(safeTimeout);
  const combinedSignal =
    signal && typeof AbortSignal.any === 'function'
      ? AbortSignal.any([signal, timeoutSignal])
      : signal || timeoutSignal;
  try {
    const res = await fetchFn(`${endpoint.origin}/api/agent/preflight`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sidecar-Token': endpoint.token,
      },
      body: JSON.stringify(payload || {}),
      signal: combinedSignal,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || typeof data !== 'object') {
      return {
        reachable: false,
        code: 'SIDECAR_UNAVAILABLE',
        error: data?.error || `Sidecar preflight returned HTTP ${res.status}`,
      };
    }
    return { reachable: true, ...data };
  } catch (err) {
    if (signal?.aborted) {
      return { reachable: false, aborted: true, code: 'CANCELLED', error: 'Preflight aborted by caller' };
    }
    return {
      reachable: false,
      code: 'SIDECAR_UNAVAILABLE',
      error: err?.message || 'Sidecar preflight request failed',
    };
  }
}

/**
 * Forward local synthetic `annotate_screen` MCP calls directly to Sidecar `POST /api/annotate`.
 */
export async function annotateSidecarScreen(
  payload,
  { filePath = resolveRuntimeFilePath(), fetchFn = globalThis.fetch, timeoutMs = 5_000, signal = null } = {},
) {
  if (typeof fetchFn !== 'function') {
    return { ok: false, code: 'SIDECAR_UNAVAILABLE', error: 'Fetch implementation unavailable' };
  }
  if (signal?.aborted) {
    return { ok: false, aborted: true, code: 'CANCELLED', error: 'Annotate request aborted by caller' };
  }
  const endpoint = readRuntimeEndpoint(filePath);
  if (!endpoint) {
    return {
      ok: false,
      code: 'SIDECAR_UNAVAILABLE',
      error: 'AGY Computer Use Sidecar is not running; cannot draw screen annotations.',
    };
  }
  const safeTimeout =
    Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : 5_000;
  const timeoutSignal = AbortSignal.timeout(safeTimeout);
  const combinedSignal =
    signal && typeof AbortSignal.any === 'function'
      ? AbortSignal.any([signal, timeoutSignal])
      : signal || timeoutSignal;
  try {
    const res = await fetchFn(`${endpoint.origin}/api/annotate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sidecar-Token': endpoint.token,
      },
      body: JSON.stringify(payload || {}),
      signal: combinedSignal,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || typeof data !== 'object') {
      return {
        ok: false,
        code: data?.code || 'ANNOTATE_FAILED',
        error: data?.error || `Sidecar /api/annotate returned HTTP ${res.status}`,
      };
    }
    return data;
  } catch (err) {
    if (signal?.aborted) {
      return { ok: false, aborted: true, code: 'CANCELLED', error: 'Annotate request aborted by caller' };
    }
    return {
      ok: false,
      code: 'SIDECAR_UNAVAILABLE',
      error: err?.message || 'Sidecar /api/annotate request failed',
    };
  }
}

/**
 * Forward local synthetic `wait_for_user_step` MCP calls directly to Sidecar `POST /api/coop/step/wait`.
 * Supports AbortSignal so `notifications/cancelled` aborts the long-poll cleanly without forwarding upstream.
 */
export async function waitForSidecarUserStep(
  payload,
  { filePath = resolveRuntimeFilePath(), fetchFn = globalThis.fetch, timeoutMs = 135_000, signal = null } = {},
) {
  if (typeof fetchFn !== 'function') {
    return {
      ok: false,
      reachable: false,
      code: 'GUIDED_STEP_SIDECAR_UNAVAILABLE',
      error: 'Fetch implementation unavailable',
    };
  }
  if (signal?.aborted) {
    return {
      ok: false,
      reachable: false,
      aborted: true,
      code: 'CANCELLED',
      error: 'Guided step wait aborted by caller',
    };
  }
  const endpoint = readRuntimeEndpoint(filePath);
  if (!endpoint) {
    return {
      ok: false,
      reachable: false,
      code: 'GUIDED_STEP_SIDECAR_UNAVAILABLE',
      error: 'AGY Computer Use Sidecar is not running; cannot wait for user step [GUIDED_STEP_SIDECAR_UNAVAILABLE].',
    };
  }
  const safeTimeout =
    Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : 135_000;
  const timeoutSignal = AbortSignal.timeout(safeTimeout);
  const combinedSignal =
    signal && typeof AbortSignal.any === 'function'
      ? AbortSignal.any([signal, timeoutSignal])
      : signal || timeoutSignal;
  try {
    const res = await fetchFn(`${endpoint.origin}/api/coop/step/wait`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sidecar-Token': endpoint.token,
      },
      body: JSON.stringify(payload || {}),
      signal: combinedSignal,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || typeof data !== 'object') {
      const code = data?.code || 'GUIDED_STEP_SIDECAR_UNAVAILABLE';
      return {
        ok: false,
        reachable: Boolean(data?.code),
        code,
        error: data?.error || `Sidecar /api/coop/step/wait returned HTTP ${res.status}`,
      };
    }
    return { reachable: true, ...data };
  } catch (err) {
    if (signal?.aborted) {
      return {
        ok: false,
        reachable: false,
        aborted: true,
        code: 'CANCELLED',
        error: 'Guided step wait aborted by caller',
      };
    }
    return {
      ok: false,
      reachable: false,
      code: 'GUIDED_STEP_SIDECAR_UNAVAILABLE',
      error: err?.message || 'Sidecar /api/coop/step/wait request failed',
    };
  }
}

/**
 * Forward optional local synthetic `run_macro` MCP calls directly to Sidecar `POST /api/macros/run`.
 */
export async function runSidecarMacro(
  payload,
  { filePath = resolveRuntimeFilePath(), fetchFn = globalThis.fetch, timeoutMs = 120_000, signal = null } = {},
) {
  if (typeof fetchFn !== 'function') {
    return { ok: false, reachable: false, code: 'SIDECAR_UNAVAILABLE', error: 'Fetch implementation unavailable' };
  }
  if (signal?.aborted) {
    return { ok: false, reachable: false, aborted: true, code: 'CANCELLED', error: 'Macro run aborted by caller' };
  }
  const endpoint = readRuntimeEndpoint(filePath);
  if (!endpoint) {
    return {
      ok: false,
      reachable: false,
      code: 'SIDECAR_UNAVAILABLE',
      error: 'AGY Computer Use Sidecar is not running; cannot execute desktop macro.',
    };
  }
  const safeTimeout =
    Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : 120_000;
  const timeoutSignal = AbortSignal.timeout(safeTimeout);
  const combinedSignal =
    signal && typeof AbortSignal.any === 'function'
      ? AbortSignal.any([signal, timeoutSignal])
      : signal || timeoutSignal;
  try {
    const res = await fetchFn(`${endpoint.origin}/api/macros/run`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sidecar-Token': endpoint.token,
      },
      body: JSON.stringify(payload || {}),
      signal: combinedSignal,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || typeof data !== 'object') {
      return {
        ok: false,
        reachable: true,
        code: data?.code || 'MACRO_RUN_FAILED',
        error: data?.error || `Sidecar /api/macros/run returned HTTP ${res.status}`,
      };
    }
    return { reachable: true, ...data };
  } catch (err) {
    if (signal?.aborted) {
      return { ok: false, reachable: false, aborted: true, code: 'CANCELLED', error: 'Macro run aborted by caller' };
    }
    return {
      ok: false,
      reachable: false,
      code: 'SIDECAR_UNAVAILABLE',
      error: err?.message || 'Sidecar /api/macros/run request failed',
    };
  }
}

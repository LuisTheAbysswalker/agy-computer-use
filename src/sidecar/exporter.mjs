// Privacy-redacted replay exporter (`run_steps` JSON, `run_script` JS, & `cua_script` sandbox JS) for activity timeline (`src/sidecar/exporter.mjs`).

import { CuaError } from '../cua/bridge.mjs';
import { INPUT_TEXT_PLACEHOLDER, parseRunStepItem, sanitizeStepSpec } from '../pip/runtime-bridge.mjs';

export const VALID_EXPORT_FORMATS = Object.freeze(['run_steps', 'run_script', 'cua_script']);
export const MAX_EXPORT_STEPS = 64;

export const RUN_STEPS_ALLOWED_TOOLS = new Set([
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
]);

// Exact 15-tool allowlist enforced by cua-driver 0.73.0 `run_script` sandbox (`cua.call(tool, args)`).
// Note: `move_cursor` is intentionally disallowed inside `run_script` and emitted as an inline skipped comment.
export const CUA_SCRIPT_ALLOWED_TOOLS = new Set([
  'click',
  'double_click',
  'right_click',
  'set_value',
  'type_text',
  'press_key',
  'hotkey',
  'scroll',
  'drag',
  'launch_app',
  'list_apps',
  'list_windows',
  'get_window_state',
  'verify_state',
  'zoom',
]);

const POINTER_TARGET_TOOLS = new Set(['click', 'double_click', 'right_click', 'move_cursor']);
const WINDOW_SCOPED_SCRIPT_TOOLS = new Set([
  'click',
  'double_click',
  'right_click',
  'set_value',
  'type_text',
  'press_key',
  'hotkey',
  'scroll',
  'drag',
  'get_window_state',
  'verify_state',
  'zoom',
]);

const PACKED_SHORTCUT_KEYS = Object.freeze({
  find: ['cmd', 'f'],
  select_all: ['cmd', 'a'],
  save: ['cmd', 's'],
  undo: ['cmd', 'z'],
  redo: ['cmd', 'shift', 'z'],
  copy: ['cmd', 'c'],
  paste: ['cmd', 'v'],
  cut: ['cmd', 'x'],
  new: ['cmd', 'n'],
  open: ['cmd', 'o'],
  close: ['cmd', 'w'],
  print: ['cmd', 'p'],
  refresh: ['cmd', 'r'],
  reload: ['cmd', 'r'],
});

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
    return { tool: 'hotkey', args: { keys: [...PACKED_SHORTCUT_KEYS[lower]] } };
  }
  if (trimmed.includes('+') && trimmed.length > 1) {
    const parts = trimmed
      .split('+')
      .map((p) => p.trim())
      .filter(Boolean)
      .slice(0, 6);
    if (parts.length >= 2) {
      return { tool: 'hotkey', args: { keys: parts } };
    }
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
  if (Array.isArray(dragSpec) && dragSpec.length === 4) {
    const nums = dragSpec.map((v) => Number(v));
    if (nums.every((n) => Number.isFinite(n))) {
      return {
        from_x: Math.round(nums[0] * 100) / 100,
        from_y: Math.round(nums[1] * 100) / 100,
        to_x: Math.round(nums[2] * 100) / 100,
        to_y: Math.round(nums[3] * 100) / 100,
      };
    }
    return null;
  }
  if (dragSpec && typeof dragSpec === 'object' && !Array.isArray(dragSpec)) {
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

export function mapPackedComputerAction(act) {
  if (!act || typeof act !== 'object' || Array.isArray(act)) return null;

  // Flat tagged `{ type | action: 'click' | 'move' | 'drag' | ... }` format (distinct from canonical object `act.type`).
  const flatKind =
    typeof act.action === 'string' && act.action.trim()
      ? act.action.trim().toLowerCase()
      : typeof act.type === 'string' && act.type.trim()
        ? act.type.trim().toLowerCase()
        : '';
  if (flatKind) {
    if (flatKind === 'click' || flatKind === 'double_click' || flatKind === 'right_click' || flatKind === 'move_cursor') {
      return { tool: flatKind, args: extractPackedTargetArgs(act) };
    }
    if (flatKind === 'move') {
      return { tool: 'move_cursor', args: extractPackedTargetArgs(act) };
    }
    if (flatKind === 'triple_click') {
      return { tool: 'click', args: { ...extractPackedTargetArgs(act), count: 3 } };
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
        const keyArgs = { key: act.key.trim().slice(0, 32) };
        if (Array.isArray(act.modifiers) && act.modifiers.length > 0) keyArgs.modifiers = act.modifiers;
        return { tool: 'press_key', args: keyArgs };
      }
      return null;
    }
    if (flatKind === 'hotkey' || flatKind === 'shortcut') {
      if (Array.isArray(act.keys) && act.keys.length > 0) {
        return { tool: 'hotkey', args: { keys: act.keys } };
      }
      if (typeof act.shortcut === 'string' && act.shortcut.trim()) {
        return mapPackedShortcutToStep(act.shortcut);
      }
      return null;
    }
    return null;
  }

  // Canonical `cua-driver 0.77+` key-discriminated actions (from `sanitizePackedComputerAction`).
  if (act.click !== undefined && act.click !== null && typeof act.click === 'object') {
    return { tool: 'click', args: extractPackedTargetArgs(act.click) };
  }
  if (act.double_click !== undefined && act.double_click !== null && typeof act.double_click === 'object') {
    return { tool: 'double_click', args: extractPackedTargetArgs(act.double_click) };
  }
  if (act.right_click !== undefined && act.right_click !== null && typeof act.right_click === 'object') {
    return { tool: 'right_click', args: extractPackedTargetArgs(act.right_click) };
  }
  if (act.triple_click !== undefined && act.triple_click !== null && typeof act.triple_click === 'object') {
    return { tool: 'click', args: { ...extractPackedTargetArgs(act.triple_click), count: 3 } };
  }
  if (act.middle_click !== undefined && act.middle_click !== null && typeof act.middle_click === 'object') {
    return { tool: 'click', args: { ...extractPackedTargetArgs(act.middle_click), button: 'middle' } };
  }
  if (act.move !== undefined && act.move !== null && typeof act.move === 'object') {
    return { tool: 'move_cursor', args: extractPackedTargetArgs(act.move) };
  }
  if (act.move_cursor !== undefined && act.move_cursor !== null && typeof act.move_cursor === 'object') {
    return { tool: 'move_cursor', args: extractPackedTargetArgs(act.move_cursor) };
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

function buildStepObject(tool, rawArgs, fallbackMeta = {}) {
  const spec = sanitizeStepSpec(tool, rawArgs);
  if (!spec || !RUN_STEPS_ALLOWED_TOOLS.has(spec.tool)) return null;

  const args = { ...(spec.args || {}) };

  // Validate required target fields so exported steps are actually replayable by cua-driver `run_steps`.
  if (POINTER_TARGET_TOOLS.has(spec.tool)) {
    const hasCoords = Number.isFinite(args.x) && Number.isFinite(args.y);
    const hasSelector = Boolean(args.role || args.name);
    if (!hasCoords && !hasSelector) return null;
  } else if (spec.tool === 'drag') {
    const hasAllCoords =
      Number.isFinite(args.from_x) &&
      Number.isFinite(args.from_y) &&
      Number.isFinite(args.to_x) &&
      Number.isFinite(args.to_y);
    if (!hasAllCoords) return null;
  }

  if (fallbackMeta.pid && args.pid === undefined) args.pid = fallbackMeta.pid;
  if (fallbackMeta.windowId && args.window_id === undefined) args.window_id = fallbackMeta.windowId;

  // Enforce redaction invariants unconditionally at export boundary.
  if (spec.tool === 'type_text') {
    args.text = INPUT_TEXT_PLACEHOLDER;
  } else if (spec.tool === 'set_value') {
    args.value = INPUT_TEXT_PLACEHOLDER;
  }

  return { tool: spec.tool, ...args };
}

export function extractExportableSteps(entries = []) {
  if (!Array.isArray(entries) || entries.length === 0) return [];

  // Sort chronologically (oldest first) so exported steps replay in execution order.
  const ordered = [...entries].sort((a, b) => {
    const dt = Number(a?.ts || 0) - Number(b?.ts || 0);
    if (dt !== 0) return dt;
    return Number(a?.id || 0) - Number(b?.id || 0);
  });

  const steps = [];
  for (const entry of ordered) {
    if (steps.length >= MAX_EXPORT_STEPS) break;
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
          if (steps.length >= MAX_EXPORT_STEPS) break;
          if (!nested || typeof nested !== 'object') continue;
          const parsed = parseRunStepItem(nested);
          const nestedTool = parsed ? parsed.tool : String(nested.tool || '').trim();
          const nestedArgs = parsed
            ? parsed.args
            : nested.args && typeof nested.args === 'object'
              ? nested.args
              : nested;
          const stepObj = buildStepObject(nestedTool, nestedArgs, fallbackMeta);
          if (stepObj) steps.push(stepObj);
        }
      }
      // Never fall through and emit a nested `{ tool: 'run_steps' }` item.
      continue;
    }

    if (tool === 'computer') {
      if (Array.isArray(spec?.actions) && spec.actions.length > 0) {
        const compMeta = resolvePackedComputerMeta(spec, fallbackMeta);
        for (const act of spec.actions) {
          if (steps.length >= MAX_EXPORT_STEPS) break;
          const mapped = mapPackedComputerAction(act);
          if (!mapped) continue;
          const stepObj = buildStepObject(mapped.tool, mapped.args, compMeta);
          if (stepObj) steps.push(stepObj);
        }
      }
      // Never fall through and emit `{ tool: 'computer' }`.
      continue;
    }

    if (!RUN_STEPS_ALLOWED_TOOLS.has(tool)) continue;

    const stepObj = buildStepObject(tool, spec?.args || {}, fallbackMeta);
    if (stepObj) steps.push(stepObj);
  }
  return steps;
}

function buildCuaScriptCall(tool, rawArgs, fallbackMeta = {}) {
  const spec = sanitizeStepSpec(tool, rawArgs);
  if (!spec || !CUA_SCRIPT_ALLOWED_TOOLS.has(spec.tool)) return null;

  const args = { ...(spec.args || {}) };

  if (spec.tool === 'click' || spec.tool === 'double_click' || spec.tool === 'right_click') {
    const hasCoords = Number.isFinite(args.x) && Number.isFinite(args.y);
    const hasSelector = Boolean(args.role || args.name);
    if (!hasCoords && !hasSelector) return null;
  } else if (spec.tool === 'drag') {
    const hasAllCoords =
      Number.isFinite(args.from_x) &&
      Number.isFinite(args.from_y) &&
      Number.isFinite(args.to_x) &&
      Number.isFinite(args.to_y);
    if (!hasAllCoords) return null;
  } else if (spec.tool === 'launch_app') {
    if (!args.name && !args.bundle_id && fallbackMeta.app) {
      args.name = fallbackMeta.app;
    }
    if (!args.name && !args.bundle_id) return null;
  }

  if (WINDOW_SCOPED_SCRIPT_TOOLS.has(spec.tool)) {
    if (fallbackMeta.pid && args.pid === undefined) args.pid = fallbackMeta.pid;
    if (fallbackMeta.windowId && args.window_id === undefined) args.window_id = fallbackMeta.windowId;
  }

  if (spec.tool === 'type_text') {
    args.text = INPUT_TEXT_PLACEHOLDER;
  } else if (spec.tool === 'set_value') {
    args.value = INPUT_TEXT_PLACEHOLDER;
  }

  return { skipped: false, tool: spec.tool, args };
}

export function extractCuaScriptItems(entries = []) {
  if (!Array.isArray(entries) || entries.length === 0) return [];

  const ordered = [...entries].sort((a, b) => {
    const dt = Number(a?.ts || 0) - Number(b?.ts || 0);
    if (dt !== 0) return dt;
    return Number(a?.id || 0) - Number(b?.id || 0);
  });

  const items = [];
  let emittedCalls = 0;

  const pushOne = (tool, rawArgs, fallbackMeta) => {
    if (emittedCalls >= MAX_EXPORT_STEPS) return;
    if (tool === 'move_cursor') {
      items.push({
        skipped: true,
        tool: 'move_cursor',
        comment: '// skipped: move_cursor is disallowed inside cua-driver run_script sandbox',
      });
      return;
    }
    if (!CUA_SCRIPT_ALLOWED_TOOLS.has(tool)) return;
    const call = buildCuaScriptCall(tool, rawArgs, fallbackMeta);
    if (call) {
      items.push(call);
      emittedCalls += 1;
    }
  };

  for (const entry of ordered) {
    if (emittedCalls >= MAX_EXPORT_STEPS) break;
    if (!entry || typeof entry !== 'object') continue;
    if (entry.isError === true) continue;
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
          if (emittedCalls >= MAX_EXPORT_STEPS) break;
          if (!nested || typeof nested !== 'object') continue;
          const parsed = parseRunStepItem(nested);
          const nestedTool = parsed ? parsed.tool : String(nested.tool || '').trim();
          const nestedArgs = parsed
            ? parsed.args
            : nested.args && typeof nested.args === 'object'
              ? nested.args
              : nested;
          pushOne(nestedTool, nestedArgs, fallbackMeta);
        }
      }
      continue;
    }

    if (tool === 'computer') {
      if (Array.isArray(spec?.actions) && spec.actions.length > 0) {
        const compMeta = resolvePackedComputerMeta(spec, fallbackMeta);
        for (const act of spec.actions) {
          if (emittedCalls >= MAX_EXPORT_STEPS) break;
          const mapped = mapPackedComputerAction(act);
          if (!mapped) continue;
          pushOne(mapped.tool, mapped.args, compMeta);
        }
      }
      continue;
    }

    pushOne(tool, spec?.args || {}, fallbackMeta);
  }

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
      `// AGY Computer Use exported cua-driver run_script sandbox script (${callCount} step${callCount === 1 ? '' : 's'})`,
      '// Pass directly as the `script` argument to MCP tool `run_script` (cua-driver 0.73.0+).',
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

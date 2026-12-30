// Pure stateless MCP tool/step/activity parsers & sanitizers (`src/pip/tool-activity-parser.mjs`).

import {
  BROWSER_VIEWPORT_CURSOR_TOOLS,
  CURSOR_ACTION_TOOLS,
  extractCursorHintFromToolArgs,
  extractCursorStepsFromToolArgs,
  GUI_ACTIVITY_TOOLS,
  MAX_CURSOR_STEPS,
  parseDragPathPoints,
  parseElementTokenRow,
  parseFiniteCoord,
  parsePackedDragCoords,
  parseRunStepItem,
} from './cursor-step-parser.mjs';

export {
  BROWSER_VIEWPORT_CURSOR_TOOLS,
  CURSOR_ACTION_TOOLS,
  extractCursorHintFromToolArgs,
  extractCursorStepsFromToolArgs,
  GUI_ACTIVITY_TOOLS,
  parseRunStepItem,
};

export const INPUT_TEXT_PLACEHOLDER = '<INPUT_TEXT>';
export const EVAL_SCRIPT_PLACEHOLDER = '<EVAL_SCRIPT>';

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
  'hold',
  'role',
  'name',
  'key',
  'direction',
  'by',
  'bundle_id',
]);

const STRUCTURAL_ARRAY_KEYS = Object.freeze(['keys', 'modifier', 'modifiers', 'path', 'menu_path']);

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
      if (key === 'path' && raw.length >= 2 && (Array.isArray(raw[0]) || (raw[0] && typeof raw[0] === 'object'))) {
        const pts = parseDragPathPoints(raw);
        if (pts.length >= 2) {
          out.path = pts.slice(0, 64).map((p) => [
            Math.round(p.x * 100) / 100,
            Math.round(p.y * 100) / 100,
          ]);
        }
        continue;
      }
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
  if (act.hover !== undefined && act.hover !== null && typeof act.hover === 'object') {
    return { hover: sanitizePackedTargetSpec(act.hover) };
  }
  if (act.move !== undefined && act.move !== null && typeof act.move === 'object') {
    return { move: sanitizePackedTargetSpec(act.move) };
  }
  if (act.move_cursor !== undefined && act.move_cursor !== null && typeof act.move_cursor === 'object') {
    return { move: sanitizePackedTargetSpec(act.move_cursor) };
  }
  if (Array.isArray(act.menu)) {
    const cleanMenu = act.menu
      .filter((item) => typeof item === 'string' && item.trim())
      .slice(0, 16)
      .map((item) => item.trim().slice(0, 64));
    if (cleanMenu.length > 0) return { menu: cleanMenu };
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
    if (flatKind === 'hover') {
      return { hover: sanitizePackedTargetSpec(act) };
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

function normalizeBrowserProfile(rawProfile) {
  const clean = typeof rawProfile === 'string' ? rawProfile.trim().toLowerCase() : '';
  return clean === 'isolated' || clean.startsWith('isolated:') ? 'isolated' : 'existing';
}

function sanitizeUrlForActivity(rawUrl) {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      const path = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '';
      return `${parsed.protocol}//${parsed.host}${path}`.slice(0, 160);
    }
    return `${parsed.protocol}//`.slice(0, 64);
  } catch {
    const noQuery = trimmed.split(/[?#]/)[0];
    return noQuery.slice(0, 128);
  }
}

function sanitizePackedBrowserStep(step) {
  if (!step || typeof step !== 'object' || Array.isArray(step)) return null;
  if (typeof step.navigate === 'string' && step.navigate.trim()) {
    return { navigate: sanitizeUrlForActivity(step.navigate) };
  }
  if (step.click && typeof step.click === 'object' && !Array.isArray(step.click)) {
    if (typeof step.click.selector === 'string' && step.click.selector.trim()) {
      return { click: { selector: step.click.selector.trim().slice(0, 96) } };
    }
    const x = parseFiniteCoord(step.click.x);
    const y = parseFiniteCoord(step.click.y);
    if (x !== null && y !== null) {
      return { click: { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 } };
    }
    return { click: {} };
  }
  if (step.type && typeof step.type === 'object' && !Array.isArray(step.type)) {
    // Privacy invariant: NEVER store typed text in activity logs.
    const out = { text: INPUT_TEXT_PLACEHOLDER };
    if (typeof step.type.selector === 'string' && step.type.selector.trim()) {
      out.selector = step.type.selector.trim().slice(0, 96);
    }
    if (typeof step.type.replace === 'boolean') {
      out.replace = step.type.replace;
    }
    return { type: out };
  }
  if (step.scroll && typeof step.scroll === 'object' && !Array.isArray(step.scroll)) {
    const out = {};
    if (typeof step.scroll.direction === 'string' && step.scroll.direction.trim()) {
      out.direction = step.scroll.direction.trim().slice(0, 16);
    }
    const amt = Number(step.scroll.amount);
    if (Number.isFinite(amt) && amt > 0) out.amount = Math.round(amt * 100) / 100;
    const x = parseFiniteCoord(step.scroll.x);
    const y = parseFiniteCoord(step.scroll.y);
    if (x !== null) out.x = Math.round(x * 100) / 100;
    if (y !== null) out.y = Math.round(y * 100) / 100;
    return { scroll: out };
  }
  if (typeof step.tab === 'string' && step.tab.trim()) {
    return { tab: step.tab.trim().slice(0, 64) };
  }
  if (typeof step.eval === 'string' && step.eval.trim()) {
    // Privacy invariant: redact raw JS eval body.
    return { eval: EVAL_SCRIPT_PLACEHOLDER };
  }
  if (typeof step.cdp === 'string' && step.cdp.trim()) {
    // Privacy invariant: retain CDP method name only, never raw params.
    return { cdp: step.cdp.trim().slice(0, 96) };
  }
  return null;
}

function summarizePackedBrowserCall(args = {}) {
  const browserProfile = normalizeBrowserProfile(args?.profile);
  const steps = Array.isArray(args?.steps) ? args.steps : [];
  const stepCount = steps.length;
  const verbs = [];
  for (const step of steps) {
    if (verbs.length >= 4) break;
    if (!step || typeof step !== 'object' || Array.isArray(step)) continue;
    if (typeof step.navigate === 'string') verbs.push('navigate');
    else if (step.click !== undefined) verbs.push('click');
    else if (step.type !== undefined) verbs.push('type');
    else if (step.scroll !== undefined) verbs.push('scroll');
    else if (typeof step.eval === 'string') verbs.push('eval');
    else if (typeof step.cdp === 'string') verbs.push(`cdp:${step.cdp.trim().slice(0, 32)}`);
    else if (typeof step.tab === 'string') verbs.push('tab');
  }
  const parts = [];
  if (browserProfile === 'isolated') parts.push('isolated');
  if (stepCount > 0) {
    const label = `${stepCount} ${stepCount === 1 ? 'step' : 'steps'}`;
    parts.push(verbs.length > 0 ? `${label} (${verbs.join(', ')})` : label);
  }
  const browserSummary = parts.length > 0 ? parts.join(' · ') : 'observe';
  return { browserProfile, stepCount, browserSummary };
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
    if (args?.focus === true) packedArgs.focus = true;
    return { tool: 'apps', args: packedArgs };
  }

  if (cleanTool === 'browser_cdp') {
    const cdpArgs = { ...cleanArgs };
    const method =
      typeof args?.method === 'string' && args.method.trim()
        ? args.method.trim().slice(0, 96)
        : typeof args?.cdp === 'string' && args.cdp.trim()
          ? args.cdp.trim().slice(0, 96)
          : '';
    if (method) cdpArgs.method = method;
    if (typeof args?.tab_id === 'string' && args.tab_id.trim()) {
      cdpArgs.tab_id = args.tab_id.trim().slice(0, 64);
    }
    if (typeof args?.target_id === 'string' && args.target_id.trim()) {
      cdpArgs.target_id = args.target_id.trim().slice(0, 64);
    }
    return { tool: 'browser_cdp', args: cdpArgs };
  }

  if (cleanTool === 'browser' && depth === 0) {
    // Legacy wrapped shape `{ action, arguments }` kept safe if invoked.
    const innerAction = typeof args?.action === 'string' ? args.action.trim().slice(0, 64) : '';
    if (innerAction) {
      const innerArgs =
        args?.arguments && typeof args.arguments === 'object' && !Array.isArray(args.arguments)
          ? args.arguments
          : {};
      const innerSpec = sanitizeStepSpec(innerAction, innerArgs, { depth: depth + 1, resolveElement });
      return {
        tool: 'browser',
        args: { action: innerAction, ...(innerSpec?.args ? { arguments: innerSpec.args } : {}) },
      };
    }
    // cua-driver >= 0.88.0 declarative packed `browser({ app, pid, window_id, profile, tab, steps })`.
    const browserArgs = { ...cleanArgs };
    if (typeof args?.profile === 'string' && args.profile.trim()) {
      browserArgs.profile = args.profile.trim().slice(0, 73);
    }
    if (typeof args?.tab === 'string' && args.tab.trim()) {
      browserArgs.tab = args.tab.trim().slice(0, 64);
    }
    if (Array.isArray(args?.steps)) {
      const cleanSteps = [];
      for (const step of args.steps) {
        if (cleanSteps.length >= MAX_CURSOR_STEPS) break;
        const sanitized = sanitizePackedBrowserStep(step);
        if (sanitized) cleanSteps.push(sanitized);
      }
      if (cleanSteps.length > 0) browserArgs.steps = cleanSteps;
    }
    return { tool: 'browser', args: browserArgs };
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
    if (toolName === 'apps' && args.focus === true) return true;
    if (toolName === 'click') {
      const hasModifier =
        (Array.isArray(args.modifier) && args.modifier.some((m) => typeof m === 'string' && m.trim())) ||
        (typeof args.modifier === 'string' && args.modifier.trim().length > 0) ||
        (Array.isArray(args.modifiers) && args.modifiers.some((m) => typeof m === 'string' && m.trim())) ||
        (typeof args.modifiers === 'string' && args.modifiers.trim().length > 0);
      if (hasModifier) return true;
    }
    if (toolName === 'computer' && Array.isArray(args.actions)) {
      for (const act of args.actions) {
        if (act && typeof act === 'object' && !Array.isArray(act)) {
          if (act.hover !== undefined || String(act.action || '').trim().toLowerCase() === 'hover') {
            return true;
          }
        }
      }
    }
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

export function extractSnapshotIdFromToken(token) {
  return parseElementTokenRow(token).snapshotId;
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
  if (toolName === 'browser') {
    const { browserProfile, stepCount, browserSummary } = summarizePackedBrowserCall(args);
    activity.browserProfile = browserProfile;
    activity.stepCount = stepCount;
    activity.browserSummary = browserSummary;
  }
  if (cursorHint) {
    activity.cursor = cursorHint;
  }
  if (cursorSteps.length > 0) {
    activity.cursorSteps = cursorSteps;
  }
  return activity;
}

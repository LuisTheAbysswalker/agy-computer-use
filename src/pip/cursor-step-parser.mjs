// Pure stateless cursor & packed-action step parsers for MCP tool calls (`cua-driver >= 0.88.0`) (`src/pip/cursor-step-parser.mjs`).

export const GUI_ACTIVITY_TOOLS = new Set([
  // cua-driver >= 0.88.0 desktop & window tools
  'launch_app',
  'kill_app',
  'bring_to_front',
  'clipboard_read',
  'clipboard_write',
  'get_window_state',
  'get_desktop_state',
  'parse_visual_regions',
  'run_steps',
  'click',
  'hover',
  'drag',
  'type_text',
  'press_key',
  'set_value',
  'scroll',
  'invoke_menu',
  'set_window_frame',
  'agent_display',
  'set_agent_cursor',
  'start_recording',
  'stop_recording',
  // cua-driver >= 0.88.0 legacy browser tools
  'get_browser_state',
  'browser_prepare',
  'browser_cdp',
  // cua-driver >= 0.88.0 packed MCP tools
  'apps',
  'computer',
  'browser',
  // Tolerated legacy macro tools
  'double_click',
  'right_click',
  'move_cursor',
  'hotkey',
  'run_script',
]);

const SHORTHAND_STEP_TOOLS = new Set([
  'click',
  'hover',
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

export const BROWSER_VIEWPORT_CURSOR_TOOLS = new Set([
  'browser_click',
  'browser_pointer',
]);

export const CURSOR_ACTION_TOOLS = new Set([
  'click',
  'hover',
  'drag',
  'scroll',
  'type_text',
  'set_value',
  'run_steps',
  'computer',
  'browser',
  // Tolerated legacy cursor aliases
  'double_click',
  'right_click',
  'move_cursor',
]);

export const MAX_CURSOR_STEPS = 32;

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

export function parseFiniteCoord(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

export function parseElementTokenRow(token) {
  if (typeof token !== 'string') return { snapshotId: '', elementIndex: null };
  const m = token.trim().match(/^([a-z][0-9a-f]{4,}):(\d+)$/i);
  if (!m) return { snapshotId: '', elementIndex: null };
  const idx = Number(m[2]);
  return {
    snapshotId: m[1],
    elementIndex: Number.isInteger(idx) && idx >= 0 ? idx : null,
  };
}

export function parseDragPathPoints(rawPath) {
  if (!Array.isArray(rawPath) || rawPath.length < 2) return [];
  const pts = [];
  const limit = Math.min(rawPath.length, 400);
  for (let i = 0; i < limit; i += 1) {
    const item = rawPath[i];
    if (Array.isArray(item) && item.length >= 2) {
      const x = parseFiniteCoord(item[0]);
      const y = parseFiniteCoord(item[1]);
      if (x !== null && y !== null) pts.push({ x, y });
    } else if (item && typeof item === 'object' && !Array.isArray(item)) {
      const x = parseFiniteCoord(item.x);
      const y = parseFiniteCoord(item.y);
      if (x !== null && y !== null) pts.push({ x, y });
    }
  }
  return pts.length >= 2 ? pts : [];
}

function resolvePointerActionAndButton(toolName, args = {}) {
  const rawButton = typeof args?.button === 'string' ? args.button.trim().toLowerCase() : '';
  const button =
    toolName === 'right_click' || rawButton === 'right'
      ? 'right'
      : rawButton === 'middle'
        ? 'middle'
        : 'left';
  const rawHold = typeof args?.hold === 'string' ? args.hold.trim().toLowerCase() : '';
  const hold = rawHold === 'down' || rawHold === 'up' ? rawHold : '';
  const rawCount = Number(args?.count);
  const count = Number.isInteger(rawCount) && rawCount >= 1 ? rawCount : 1;

  let action = toolName;
  if (toolName === 'hover') {
    action = 'move_cursor';
  } else if (toolName === 'click') {
    if (button === 'right') action = 'right_click';
    else if (button === 'middle') action = 'middle_click';
    else if (count >= 2) action = 'double_click';
    else if (hold === 'down') action = 'mouse_down';
    else if (hold === 'up') action = 'mouse_up';
    else action = 'click';
  }
  return { action, button, hold };
}

function extractDragPathCursorSteps(args, { coordSpace, button, postActionWait, delayMs }) {
  const pts = parseDragPathPoints(args?.path);
  if (pts.length < 2) return [];
  const start = pts[0];
  const end = pts[pts.length - 1];
  if (pts.length === 2) {
    return [
      {
        coordSpace,
        x: end.x,
        y: end.y,
        fromX: start.x,
        fromY: start.y,
        action: 'drag',
        button,
        postActionWait,
        delayMs,
      },
    ];
  }
  const mid = pts[Math.floor((pts.length - 1) / 2)];
  return [
    {
      coordSpace,
      x: start.x,
      y: start.y,
      fromX: null,
      fromY: null,
      action: 'move_cursor',
      button,
      postActionWait: 'none',
      delayMs: 0,
    },
    {
      coordSpace,
      x: mid.x,
      y: mid.y,
      fromX: start.x,
      fromY: start.y,
      action: 'drag',
      button,
      postActionWait: 'none',
      delayMs: 0,
    },
    {
      coordSpace,
      x: end.x,
      y: end.y,
      fromX: mid.x,
      fromY: mid.y,
      action: 'drag',
      button,
      postActionWait,
      delayMs,
    },
  ];
}

export function extractPackedBrowserStepCursorStep(step) {
  if (!step || typeof step !== 'object' || Array.isArray(step)) return null;
  if (step.click && typeof step.click === 'object' && !Array.isArray(step.click)) {
    const x = parseFiniteCoord(step.click.x);
    const y = parseFiniteCoord(step.click.y);
    if (x !== null && y !== null) {
      return {
        coordSpace: 'window',
        x,
        y,
        fromX: null,
        fromY: null,
        action: 'click',
        button: 'left',
        postActionWait: 'default',
        delayMs: 0,
      };
    }
  }
  if (step.scroll && typeof step.scroll === 'object' && !Array.isArray(step.scroll)) {
    const x = parseFiniteCoord(step.scroll.x);
    const y = parseFiniteCoord(step.scroll.y);
    if (x !== null && y !== null) {
      return {
        coordSpace: 'window',
        x,
        y,
        fromX: null,
        fromY: null,
        action: 'scroll',
        button: 'left',
        postActionWait: 'default',
        delayMs: 0,
      };
    }
  }
  return null;
}

export function parsePackedDragCoords(rawDrag) {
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

export function extractPackedComputerActionCursorStep(act) {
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
  if (act.hover !== undefined && act.hover !== null) {
    return extractTargetAction('move_cursor', act.hover, 'left');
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
    if (flatKind === 'hover' || flatKind === 'move' || flatKind === 'move_cursor') {
      return extractTargetAction('move_cursor', act, 'left');
    }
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

export function extractSingleCursorStep(toolName, args = {}, { resolveElement = null, defaultDelayMs = 0 } = {}) {
  if (!args || typeof args !== 'object') return null;
  if (!CURSOR_ACTION_TOOLS.has(toolName) || toolName === 'run_steps' || toolName === 'browser') return null;
  // Legacy browser tool coordinates are viewport-relative, NOT native window pixels.
  if (BROWSER_VIEWPORT_CURSOR_TOOLS.has(toolName)) return null;

  const scope = String(args.scope || args.target?.kind || 'window').toLowerCase();
  const coordSpace = scope === 'desktop' ? 'screen' : 'window';
  const { action, button, hold } = resolvePointerActionAndButton(toolName, args);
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
      const pathPts = parseDragPathPoints(args.path);
      if (pathPts.length >= 2) {
        const start = pathPts[0];
        const end = pathPts[pathPts.length - 1];
        return {
          coordSpace,
          x: end.x,
          y: end.y,
          fromX: start.x,
          fromY: start.y,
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
        const step = {
          coordSpace,
          x,
          y,
          fromX: null,
          fromY: null,
          action,
          button,
          postActionWait,
          delayMs,
        };
        if (hold) step.hold = hold;
        return step;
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
    const step = {
      coordSpace: 'screen',
      x: null,
      y: null,
      fromX: null,
      fromY: null,
      action,
      button,
      elementIndex: parsedTok.elementIndex,
      role,
      name,
      nth,
      postActionWait,
      delayMs,
    };
    if (hold) step.hold = hold;
    return step;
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
  if (toolName === 'browser' && Array.isArray(args.steps)) {
    const steps = [];
    for (const step of args.steps) {
      if (steps.length >= MAX_CURSOR_STEPS) break;
      const extracted = extractPackedBrowserStepCursorStep(step);
      if (extracted) steps.push(extracted);
    }
    return steps;
  }
  if (toolName === 'drag' && args.from_zoom !== true && Array.isArray(args.path)) {
    const scope = String(args.scope || args.target?.kind || 'window').toLowerCase();
    const coordSpace = scope === 'desktop' ? 'screen' : 'window';
    const { button } = resolvePointerActionAndButton('drag', args);
    const postActionWait =
      typeof args.post_action_wait === 'string' && args.post_action_wait
        ? args.post_action_wait.trim().toLowerCase()
        : 'default';
    const rawDelay = Number(args.delay_ms ?? 0);
    const delayMs = Number.isFinite(rawDelay) && rawDelay > 0 ? Math.min(2_000, Math.round(rawDelay)) : 0;
    const pathSteps = extractDragPathCursorSteps(args, { coordSpace, button, postActionWait, delayMs });
    if (pathSteps.length > 0) return pathSteps;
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
      if ((stepTool || 'click') === 'drag' && stepArgs?.from_zoom !== true && Array.isArray(stepArgs?.path)) {
        const scope = String(stepArgs.scope || stepArgs.target?.kind || 'window').toLowerCase();
        const coordSpace = scope === 'desktop' ? 'screen' : 'window';
        const { button } = resolvePointerActionAndButton('drag', stepArgs);
        const postActionWait =
          typeof stepArgs.post_action_wait === 'string' && stepArgs.post_action_wait
            ? stepArgs.post_action_wait.trim().toLowerCase()
            : 'default';
        const rawDelay = Number(stepArgs.delay_ms ?? batchDelayMs);
        const delayMs = Number.isFinite(rawDelay) && rawDelay > 0 ? Math.min(2_000, Math.round(rawDelay)) : 0;
        for (const ps of extractDragPathCursorSteps(stepArgs, { coordSpace, button, postActionWait, delayMs })) {
          if (steps.length >= MAX_CURSOR_STEPS) break;
          steps.push(ps);
        }
        continue;
      }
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
  if (toolName === 'browser' && Array.isArray(args.steps)) {
    for (let i = args.steps.length - 1; i >= 0; i -= 1) {
      const step = extractPackedBrowserStepCursorStep(args.steps[i]);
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
  if (!CURSOR_ACTION_TOOLS.has(toolName) || toolName === 'browser') return null;
  // Legacy browser tool coordinates are viewport-relative, NOT native window pixels.
  if (BROWSER_VIEWPORT_CURSOR_TOOLS.has(toolName)) return null;
  // Coordinates inside a zoomed crop are not full-window points; let get_agent_cursor_state supply post-translation screen coords.
  if (args.from_zoom === true) return null;
  const scope = String(args.scope || args.target?.kind || 'window').toLowerCase();
  const coordSpace = scope === 'desktop' ? 'screen' : 'window';
  const { action, button, hold } = resolvePointerActionAndButton(toolName, args);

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
    const pathPts = parseDragPathPoints(args.path);
    if (pathPts.length >= 2) {
      const start = pathPts[0];
      const end = pathPts[pathPts.length - 1];
      return {
        coordSpace,
        x: end.x,
        y: end.y,
        fromX: start.x,
        fromY: start.y,
        action: 'drag',
        button,
      };
    }
    return null;
  }

  const x = parseFiniteCoord(args.x);
  const y = parseFiniteCoord(args.y);
  if (x !== null && y !== null) {
    const hint = {
      coordSpace,
      x,
      y,
      fromX: null,
      fromY: null,
      action,
      button,
    };
    if (hold) hint.hold = hold;
    return hint;
  }
  return null;
}

// Privacy-redacted replay exporter (`run_steps` JSON & `run_script` JS) for activity timeline (`src/sidecar/exporter.mjs`).

import { CuaError } from '../cua/bridge.mjs';
import { INPUT_TEXT_PLACEHOLDER, parseRunStepItem, sanitizeStepSpec } from '../pip/runtime-bridge.mjs';

export const VALID_EXPORT_FORMATS = Object.freeze(['run_steps', 'run_script']);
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

const POINTER_TARGET_TOOLS = new Set(['click', 'double_click', 'right_click', 'move_cursor']);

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

    if (!RUN_STEPS_ALLOWED_TOOLS.has(tool)) continue;

    const stepObj = buildStepObject(tool, spec?.args || {}, fallbackMeta);
    if (stepObj) steps.push(stepObj);
  }
  return steps;
}

export function generateActivityExport(entries = [], { format = 'run_steps', now = new Date() } = {}) {
  const cleanFormat = String(format || '').trim();
  if (!VALID_EXPORT_FORMATS.includes(cleanFormat)) {
    throw new CuaError('INVALID_ARGUMENT', 'format must be "run_steps" or "run_script"');
  }

  const steps = extractExportableSteps(entries);
  const stamp = formatExportTimestamp(now);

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

// Privacy-redacted replay exporter (`run_steps` JSON & `run_script` JS) for activity timeline (`src/sidecar/exporter.mjs`).

import { CuaError } from '../cua/bridge.mjs';
import { INPUT_TEXT_PLACEHOLDER, sanitizeStepSpec } from '../pip/runtime-bridge.mjs';

export const VALID_EXPORT_FORMATS = Object.freeze(['run_steps', 'run_script']);
export const MAX_EXPORT_STEPS = 64;

const NON_EXPORTABLE_TOOLS = new Set([
  'end_session',
  'session_active',
  'clipboard_read',
  'clipboard_write',
  'get_window_state',
  'get_desktop_state',
  'verify_state',
  'zoom',
  'screenshot',
]);

function formatExportTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

function buildStepObject(tool, rawArgs, fallbackMeta = {}) {
  const spec = sanitizeStepSpec(tool, rawArgs);
  if (!spec) return null;
  if (NON_EXPORTABLE_TOOLS.has(spec.tool)) return null;

  const args = { ...(spec.args || {}) };
  if (fallbackMeta.pid && args.pid === undefined) args.pid = fallbackMeta.pid;
  if (fallbackMeta.windowId && args.window_id === undefined) args.window_id = fallbackMeta.windowId;
  if (fallbackMeta.app && args.app === undefined && spec.tool === 'launch_app') args.app = fallbackMeta.app;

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
    const tool = String(entry.tool || '').trim();
    if (!tool || NON_EXPORTABLE_TOOLS.has(tool)) continue;

    const fallbackMeta = {
      pid: Number.isInteger(Number(entry.pid)) && Number(entry.pid) > 0 ? Number(entry.pid) : null,
      windowId: Number.isInteger(Number(entry.windowId)) && Number(entry.windowId) > 0 ? Number(entry.windowId) : null,
      app: typeof entry.app === 'string' && entry.app.trim() ? entry.app.trim().slice(0, 96) : '',
    };

    const spec = entry.stepSpec && typeof entry.stepSpec === 'object' ? entry.stepSpec : null;
    if (tool === 'run_steps' && Array.isArray(spec?.steps) && spec.steps.length > 0) {
      for (const nested of spec.steps) {
        if (steps.length >= MAX_EXPORT_STEPS) break;
        if (!nested || typeof nested !== 'object') continue;
        const nestedTool = String(nested.tool || '').trim();
        const nestedArgs = nested.args && typeof nested.args === 'object' ? nested.args : nested;
        const stepObj = buildStepObject(nestedTool, nestedArgs, fallbackMeta);
        if (stepObj) steps.push(stepObj);
      }
      continue;
    }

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

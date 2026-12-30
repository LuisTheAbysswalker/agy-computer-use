// Parameterized desktop macro store & preflight-guarded `run_steps` timeline replay engine (`src/sidecar/macros.mjs`).

import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CuaError } from '../cua/bridge.mjs';
import { INPUT_TEXT_PLACEHOLDER } from '../pip/runtime-bridge.mjs';
import { atomicWriteJson, resolvePluginDataDir } from '../shared/settings.mjs';
import {
  normalizePressKeyModifier,
  sanitizeBrowserDeclarativeSteps,
  sanitizeDragPath,
  splitHotkeyTokens,
} from './exporter.mjs';

export const MAX_SAVED_MACROS = 64;
export const MAX_MACRO_STEPS = 32;

// Canonical `cua-driver >= 0.88.0` tools permitted inside saved macros and replay batches.
export const ALLOWED_MACRO_TOOLS = new Set([
  'click',
  'hover',
  'drag',
  'scroll',
  'type_text',
  'set_value',
  'press_key',
  'invoke_menu',
  'bring_to_front',
  'launch_app',
  'browser',
]);

const CLICK_BUTTONS = new Set(['left', 'right', 'middle']);
const CLICK_HOLDS = new Set(['down', 'up']);
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/g;
const TEMPLATE_PARAM_RE = /\{\{([a-zA-Z0-9_.-]{1,40})\}\}/g;

function cleanLabel(raw, maxLen = 80) {
  if (typeof raw !== 'string') return '';
  return raw.replace(CONTROL_CHAR_RE, ' ').trim().slice(0, maxLen);
}

function cloneStepArgs(args) {
  if (!args || typeof args !== 'object') return {};
  return structuredClone(args);
}

function validateRequiredStepArgs(tool, args) {
  const hasNum = (k) => typeof args[k] === 'number' && Number.isFinite(args[k]);
  const hasStr = (k) => typeof args[k] === 'string' && args[k].trim().length > 0;
  const hasTargetRef = () =>
    hasStr('element_token') ||
    hasStr('target') ||
    hasStr('name') ||
    hasStr('label') ||
    hasNum('element_index') ||
    hasNum('index');

  if (tool === 'click') {
    if (!(hasNum('x') && hasNum('y')) && !hasTargetRef()) {
      return 'click requires numeric (x, y) or a target element reference';
    }
    if (args.button !== undefined && !CLICK_BUTTONS.has(String(args.button).trim().toLowerCase())) {
      return 'click button must be one of left, right, middle';
    }
    if (args.count !== undefined && (!Number.isInteger(args.count) || args.count < 1 || args.count > 3)) {
      return 'click count must be an integer between 1 and 3';
    }
    if (args.hold !== undefined && !CLICK_HOLDS.has(String(args.hold).trim().toLowerCase())) {
      return 'click hold must be "down" or "up"';
    }
    return '';
  }
  if (tool === 'hover') {
    if (!(hasNum('x') && hasNum('y'))) {
      return 'hover requires numeric (x, y) coordinates';
    }
    return '';
  }
  if (tool === 'drag') {
    const hasCoords = hasNum('from_x') && hasNum('from_y') && hasNum('to_x') && hasNum('to_y');
    const hasPath = Array.isArray(args.path) && args.path.length >= 2;
    const hasElems = hasStr('from_element') && hasStr('to_element');
    if (!hasCoords && !hasPath && !hasElems) {
      return 'drag requires numeric (from_x, from_y, to_x, to_y), path (>= 2 [x, y] pairs), or (from_element, to_element)';
    }
    return '';
  }
  if (tool === 'type_text') {
    if (typeof args.text !== 'string') {
      return 'type_text requires a string text argument';
    }
    return '';
  }
  if (tool === 'press_key') {
    if (!hasStr('key')) {
      return 'press_key requires a non-empty key string';
    }
    if (args.modifiers !== undefined && !Array.isArray(args.modifiers)) {
      return 'press_key modifiers must be an array of modifier names';
    }
    return '';
  }
  if (tool === 'set_value') {
    if (args.value === undefined) {
      return 'set_value requires a value argument';
    }
    return '';
  }
  if (tool === 'scroll') {
    const hasDir =
      hasStr('direction') ||
      hasNum('dx') ||
      hasNum('dy') ||
      hasNum('delta_x') ||
      hasNum('delta_y') ||
      hasNum('amount');
    if (!hasDir) {
      return 'scroll requires a direction or numeric scroll delta';
    }
    return '';
  }
  if (tool === 'invoke_menu') {
    const hasMenu =
      hasStr('path') ||
      hasStr('menu') ||
      hasStr('item') ||
      (Array.isArray(args.path) && args.path.length > 0) ||
      (Array.isArray(args.menu_path) && args.menu_path.length > 0);
    if (!hasMenu) {
      return 'invoke_menu requires a menu path or item';
    }
    return '';
  }
  if (tool === 'launch_app') {
    if (!hasStr('name') && !hasStr('bundle_id') && !hasStr('app')) {
      return 'launch_app requires a name, bundle_id, or app string';
    }
    return '';
  }
  if (tool === 'browser') {
    if (!Array.isArray(args.steps) || args.steps.length === 0) {
      return 'browser requires a non-empty steps array';
    }
    return '';
  }
  return '';
}

function normalizeLegacyMacroStep(rawTool, rawArgs, index, strict) {
  if (rawTool === 'double_click') {
    return { tool: 'click', rawArgs: { ...rawArgs, button: 'left', count: 2 } };
  }
  if (rawTool === 'right_click') {
    return { tool: 'click', rawArgs: { ...rawArgs, button: 'right' } };
  }
  if (rawTool === 'move_cursor') {
    return { tool: 'hover', rawArgs: { ...rawArgs } };
  }
  if (rawTool === 'hotkey') {
    if (!Array.isArray(rawArgs.keys) || rawArgs.keys.length === 0) {
      if (strict) throw new CuaError('INVALID_ARGUMENT', `steps[${index}]: hotkey requires a non-empty keys array`);
      return null;
    }
    const parsed = splitHotkeyTokens(rawArgs.keys, { allowPlusSplit: true });
    if (!parsed.ok || parsed.nonModifierCount !== 1) {
      if (strict) {
        throw new CuaError(
          'INVALID_ARGUMENT',
          `steps[${index}]: hotkey requires valid modifier tokens and one main non-modifier key`,
        );
      }
      return null;
    }
    const { keys: _omittedKeys, ...rest } = rawArgs;
    return {
      tool: 'press_key',
      rawArgs: {
        ...rest,
        key: parsed.key,
        ...(parsed.modifiers.length > 0 ? { modifiers: parsed.modifiers } : {}),
      },
    };
  }
  return { tool: rawTool, rawArgs };
}

/**
 * Validate and normalize an array of canonical `cua-driver >= 0.88.0` macro/replay steps.
 * Legacy steps (`double_click`, `right_click`, `hotkey`, `move_cursor`) are normalized seamlessly.
 * When `strict: true` (for caller-provided batches), any malformed step, disallowed tool,
 * missing required argument, or batch > MAX_MACRO_STEPS throws fail-closed instead of silently skipping.
 */
export function sanitizeMacroSteps(rawSteps, { strict = false } = {}) {
  if (!Array.isArray(rawSteps)) {
    if (strict) throw new CuaError('INVALID_ARGUMENT', 'steps must be a non-empty array');
    return [];
  }
  if (strict && rawSteps.length === 0) {
    throw new CuaError('INVALID_ARGUMENT', 'steps must contain at least one replayable step');
  }
  if (strict && rawSteps.length > MAX_MACRO_STEPS) {
    throw new CuaError('INVALID_ARGUMENT', `steps exceeds maximum of ${MAX_MACRO_STEPS} items`);
  }
  const out = [];
  for (let i = 0; i < rawSteps.length; i += 1) {
    const item = rawSteps[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      if (strict) throw new CuaError('INVALID_ARGUMENT', `steps[${i}] must be a step object`);
      continue;
    }
    const rawTool = typeof item.tool === 'string' ? item.tool.trim() : '';
    if (strict && item.args !== undefined && (!item.args || typeof item.args !== 'object' || Array.isArray(item.args))) {
      throw new CuaError('INVALID_ARGUMENT', `steps[${i}].args must be an object`);
    }
    const baseRawArgs = item.args && typeof item.args === 'object' && !Array.isArray(item.args) ? item.args : {};
    const normalized = normalizeLegacyMacroStep(rawTool, baseRawArgs, i, strict);
    if (!normalized) continue;

    const { tool, rawArgs } = normalized;
    if (!tool || !ALLOWED_MACRO_TOOLS.has(tool)) {
      if (strict) {
        throw new CuaError('INVALID_ARGUMENT', `steps[${i}].tool "${rawTool || '(empty)'}" is not an allowed replay tool`);
      }
      continue;
    }

    const args = {};
    for (const [k, v] of Object.entries(rawArgs)) {
      if (v === undefined) continue;
      if (tool === 'drag' && k === 'path') {
        const cleanPath = sanitizeDragPath(v);
        if (!cleanPath) {
          if (strict) {
            throw new CuaError('INVALID_ARGUMENT', `steps[${i}].args.path must be an array of >= 2 finite [x, y] pairs`);
          }
          continue;
        }
        args.path = cleanPath;
        continue;
      }
      if (tool === 'browser' && k === 'steps') {
        const cleanBrowserSteps = sanitizeBrowserDeclarativeSteps(v, { redactText: false, strict });
        if (!cleanBrowserSteps) {
          if (strict) {
            throw new CuaError('INVALID_ARGUMENT', `steps[${i}].args.steps must be a non-empty array of valid browser steps`);
          }
          continue;
        }
        args.steps = cleanBrowserSteps;
        continue;
      }
      if (tool === 'press_key' && k === 'modifiers') {
        if (!Array.isArray(v) || v.length > 4) {
          if (strict) {
            throw new CuaError('INVALID_ARGUMENT', `steps[${i}].args.modifiers must be an array of up to 4 modifiers`);
          }
          continue;
        }
        const cleanMods = [];
        for (const m of v) {
          const norm = normalizePressKeyModifier(m);
          if (!norm) {
            if (strict) {
              throw new CuaError('INVALID_ARGUMENT', `steps[${i}].args.modifiers contains invalid modifier "${String(m)}"`);
            }
            continue;
          }
          if (!cleanMods.includes(norm)) cleanMods.push(norm);
        }
        if (cleanMods.length > 0) args.modifiers = cleanMods;
        continue;
      }
      if (typeof v === 'string') {
        args[k] = v.slice(0, 512);
      } else if (typeof v === 'number' && Number.isFinite(v)) {
        args[k] = v;
      } else if (typeof v === 'boolean') {
        args[k] = v;
      } else if (Array.isArray(v)) {
        args[k] = v
          .filter((el) => typeof el === 'string' || typeof el === 'number' || typeof el === 'boolean')
          .slice(0, 16);
      } else if (strict) {
        throw new CuaError('INVALID_ARGUMENT', `steps[${i}].args.${k} has unsupported value type`);
      }
    }

    if (tool === 'click') {
      if (typeof args.button === 'string') args.button = args.button.trim().toLowerCase();
      if (typeof args.hold === 'string') args.hold = args.hold.trim().toLowerCase();
    }

    const reqErr = validateRequiredStepArgs(tool, args);
    if (reqErr) {
      if (strict) throw new CuaError('INVALID_ARGUMENT', `steps[${i}]: ${reqErr}`);
      continue;
    }
    const step = { tool, args };
    if (item.delay_ms !== undefined) {
      const delayNum = Number(item.delay_ms);
      if (Number.isFinite(delayNum) && delayNum >= 0) {
        step.delay_ms = Math.min(5_000, Math.round(delayNum));
      } else if (strict) {
        throw new CuaError('INVALID_ARGUMENT', `steps[${i}].delay_ms must be a non-negative number`);
      }
    }
    out.push(step);
    if (out.length >= MAX_MACRO_STEPS) break;
  }
  return out;
}

/**
 * Discover parameter placeholders (`<INPUT_TEXT>` or `{{paramName}}`) inside macro steps.
 */
export function extractMacroParams(steps = []) {
  const seen = new Set();
  const params = [];
  let inputCounter = 0;

  const visitString = (val, stepIdx, key) => {
    if (typeof val !== 'string') return;
    if (val.includes(INPUT_TEXT_PLACEHOLDER)) {
      inputCounter += 1;
      const name = inputCounter === 1 ? 'input_text' : `input_text_${inputCounter}`;
      if (!seen.has(name)) {
        seen.add(name);
        params.push({
          name,
          placeholder: INPUT_TEXT_PLACEHOLDER,
          label: `Step ${stepIdx + 1} (${key})`,
          defaultValue: '',
        });
      }
    }
    TEMPLATE_PARAM_RE.lastIndex = 0;
    let m;
    while ((m = TEMPLATE_PARAM_RE.exec(val)) !== null) {
      const name = m[1];
      if (!seen.has(name)) {
        seen.add(name);
        params.push({
          name,
          placeholder: `{{${name}}}`,
          label: name,
          defaultValue: '',
        });
      }
    }
  };

  const visitValue = (val, stepIdx, key) => {
    if (typeof val === 'string') {
      visitString(val, stepIdx, key);
    } else if (Array.isArray(val)) {
      for (const el of val) visitValue(el, stepIdx, key);
    } else if (val && typeof val === 'object') {
      for (const [ck, cv] of Object.entries(val)) visitValue(cv, stepIdx, ck);
    }
  };

  for (let i = 0; i < steps.length; i += 1) {
    const args = steps[i]?.args;
    if (!args || typeof args !== 'object') continue;
    for (const [k, v] of Object.entries(args)) {
      visitValue(v, i, k);
    }
  }
  return params;
}

/**
 * Substitute `<INPUT_TEXT>` and `{{paramName}}` placeholders cleanly without mutating original steps.
 */
export function applyMacroParams(steps = [], paramValues = {}) {
  const values = paramValues && typeof paramValues === 'object' && !Array.isArray(paramValues) ? paramValues : {};
  let inputCounter = 0;

  const replaceString = (v) => {
    let out = v;
    if (out.includes(INPUT_TEXT_PLACEHOLDER)) {
      inputCounter += 1;
      const indexedKey = inputCounter === 1 ? 'input_text' : `input_text_${inputCounter}`;
      const replacement =
        values[indexedKey] !== undefined
          ? String(values[indexedKey])
          : values[INPUT_TEXT_PLACEHOLDER] !== undefined
            ? String(values[INPUT_TEXT_PLACEHOLDER])
            : values.input_text !== undefined
              ? String(values.input_text)
              : '';
      out = out.split(INPUT_TEXT_PLACEHOLDER).join(replacement);
    }
    return out.replace(TEMPLATE_PARAM_RE, (full, name) =>
      values[name] !== undefined ? String(values[name]) : full,
    );
  };

  const hydrateValue = (v) => {
    if (typeof v === 'string') return replaceString(v);
    if (Array.isArray(v)) return v.map((el) => hydrateValue(el));
    if (v && typeof v === 'object') {
      const next = {};
      for (const [ck, cv] of Object.entries(v)) {
        next[ck] = hydrateValue(cv);
      }
      return next;
    }
    return v;
  };

  return steps.map((step) => ({
    ...step,
    args: hydrateValue(step.args || {}),
  }));
}

export function createMacroStore({ filePath = null, dataDir = null } = {}) {
  const resolvedPath =
    typeof filePath === 'string' && filePath.trim()
      ? filePath.trim()
      : join(dataDir || resolvePluginDataDir(), 'macros.json');

  let macros = [];

  function loadFromDisk() {
    try {
      if (!existsSync(resolvedPath)) {
        macros = [];
        return macros;
      }
      const raw = JSON.parse(readFileSync(resolvedPath, 'utf8'));
      const list = Array.isArray(raw?.macros) ? raw.macros : Array.isArray(raw) ? raw : [];
      macros = list
        .filter((m) => m && typeof m === 'object' && typeof m.id === 'string' && m.id.trim())
        .map((m) => {
          const steps = sanitizeMacroSteps(m.steps);
          return {
            id: m.id.trim().slice(0, 64),
            name: cleanLabel(m.name, 80) || 'Untitled Macro',
            description: cleanLabel(m.description || '', 200),
            app: cleanLabel(m.app || '', 80),
            steps,
            params: extractMacroParams(steps),
            createdAt: Number(m.createdAt) || Date.now(),
            updatedAt: Number(m.updatedAt) || Date.now(),
            runCount: Math.max(0, Number(m.runCount) || 0),
            lastRunAt: Number(m.lastRunAt) || 0,
          };
        })
        .filter((m) => m.steps.length > 0)
        .slice(0, MAX_SAVED_MACROS);
    } catch {
      macros = [];
    }
    return macros;
  }

  function persist() {
    atomicWriteJson(resolvedPath, { version: 1, macros });
  }

  loadFromDisk();

  function list() {
    return macros.map((m) => ({
      ...m,
      steps: m.steps.map((s) => ({ ...s, args: cloneStepArgs(s.args) })),
      params: m.params.map((p) => ({ ...p })),
    }));
  }

  function get(id) {
    const cleanId = String(id || '').trim();
    if (!cleanId) return null;
    const hit = macros.find((m) => m.id === cleanId);
    if (!hit) return null;
    return {
      ...hit,
      steps: hit.steps.map((s) => ({ ...s, args: cloneStepArgs(s.args) })),
      params: hit.params.map((p) => ({ ...p })),
    };
  }

  function findByIdOrName(query) {
    const q = String(query || '').trim();
    if (!q) return null;
    const byId = get(q);
    if (byId) return byId;
    const lower = q.toLowerCase();
    const byName = macros.find((m) => m.name.toLowerCase() === lower);
    return byName ? get(byName.id) : null;
  }

  function save({ id = '', name = '', description = '', app = '', steps = [] } = {}) {
    const cleanName = cleanLabel(name, 80);
    if (!cleanName) {
      throw new CuaError('INVALID_ARGUMENT', 'Macro name must be a non-empty string');
    }
    const cleanSteps = sanitizeMacroSteps(steps, { strict: true });
    if (cleanSteps.length === 0) {
      throw new CuaError('INVALID_ARGUMENT', 'Macro must contain at least one replayable step');
    }
    const now = Date.now();
    const cleanId = String(id || '').trim().slice(0, 64);
    const existingIdx = cleanId ? macros.findIndex((m) => m.id === cleanId) : -1;

    if (existingIdx >= 0) {
      const prev = macros[existingIdx];
      macros[existingIdx] = {
        ...prev,
        name: cleanName,
        description: cleanLabel(description, 200),
        app: cleanLabel(app || prev.app, 80),
        steps: cleanSteps,
        params: extractMacroParams(cleanSteps),
        updatedAt: now,
      };
      persist();
      return get(prev.id);
    }

    if (macros.length >= MAX_SAVED_MACROS) {
      throw new CuaError('MACRO_LIMIT_REACHED', `Maximum of ${MAX_SAVED_MACROS} saved macros reached`);
    }
    const nextId = `mac_${now.toString(36)}_${randomBytes(3).toString('hex')}`;
    macros.unshift({
      id: nextId,
      name: cleanName,
      description: cleanLabel(description, 200),
      app: cleanLabel(app, 80),
      steps: cleanSteps,
      params: extractMacroParams(cleanSteps),
      createdAt: now,
      updatedAt: now,
      runCount: 0,
      lastRunAt: 0,
    });
    persist();
    return get(nextId);
  }

  function remove(id) {
    const cleanId = String(id || '').trim();
    if (!cleanId) return { deleted: false };
    const idx = macros.findIndex((m) => m.id === cleanId);
    if (idx < 0) return { deleted: false };
    macros.splice(idx, 1);
    persist();
    return { deleted: true, id: cleanId };
  }

  function recordRun(id) {
    const idx = macros.findIndex((m) => m.id === id);
    if (idx < 0) return;
    macros[idx].runCount = (macros[idx].runCount || 0) + 1;
    macros[idx].lastRunAt = Date.now();
    persist();
  }

  return {
    filePath: resolvedPath,
    list,
    get,
    findByIdOrName,
    save,
    remove,
    recordRun,
  };
}

/**
 * Execute an array of replay steps safely through `coop.preflight` and `bridge.callTool`.
 * Fail-closed: stops immediately if any step is blocked by Guardrails, paused/aborted, or errors.
 */
export async function executeStepsWithPreflight({
  steps = [],
  paramValues = {},
  pid = null,
  windowId = null,
  app = '',
  title = '',
  inVirtualDisplay = false,
  targetDisplayKnown = false,
  bridge,
  coop = null,
  conversationId = '',
  session = '',
  signal = null,
} = {}) {
  const cleanSteps = sanitizeMacroSteps(steps, { strict: true });
  if (cleanSteps.length === 0) {
    throw new CuaError('INVALID_ARGUMENT', 'No valid replayable steps to execute');
  }
  if (!bridge || typeof bridge.callTool !== 'function') {
    throw new CuaError('DISCONNECTED', 'cua-driver bridge is unavailable');
  }

  const hydratedSteps = applyMacroParams(cleanSteps, paramValues);
  const startedAt = Date.now();
  const stepResults = [];
  let completedSteps = 0;

  for (let i = 0; i < hydratedSteps.length; i += 1) {
    if (signal?.aborted) {
      return {
        ok: false,
        aborted: true,
        code: 'CANCELLED',
        error: 'Replay aborted by caller',
        completedSteps,
        totalSteps: hydratedSteps.length,
        durationMs: Math.max(0, Date.now() - startedAt),
        results: stepResults,
      };
    }

    const step = hydratedSteps[i];
    const stepArgs = cloneStepArgs(step.args);
    const isIsolatedBrowser =
      step.tool === 'browser' &&
      typeof stepArgs.profile === 'string' &&
      stepArgs.profile.startsWith('isolated');
    if (pid && !stepArgs.pid && step.tool !== 'launch_app' && !isIsolatedBrowser) stepArgs.pid = pid;
    if (windowId && !stepArgs.window_id && step.tool !== 'launch_app' && !isIsolatedBrowser) stepArgs.window_id = windowId;
    if (session && !stepArgs.session && step.tool !== 'browser') stepArgs.session = session;

    if (coop && typeof coop.preflight === 'function') {
      const pre = await coop.preflight({
        tool: step.tool,
        args: stepArgs,
        pid,
        windowId,
        app,
        title,
        foreground: stepArgs.delivery_mode === 'foreground',
        targetDisplayKnown,
        inVirtualDisplay,
        conversationId,
        session,
        signal,
      });
      if (!pre || pre.allow === false) {
        return {
          ok: false,
          blockedByGuardrail: true,
          code: pre?.code || 'GUARDRAIL_DENIED',
          error: pre?.error || `Step ${i + 1} (${step.tool}) blocked by guardrail`,
          failedStepIndex: i,
          completedSteps,
          totalSteps: hydratedSteps.length,
          durationMs: Math.max(0, Date.now() - startedAt),
          results: stepResults,
        };
      }
    }

    const stepStart = Date.now();
    try {
      await bridge.callTool(step.tool, stepArgs, { timeoutMs: 12_000 });
      completedSteps += 1;
      stepResults.push({
        index: i,
        tool: step.tool,
        ok: true,
        durationMs: Math.max(0, Date.now() - stepStart),
      });
    } catch (err) {
      stepResults.push({
        index: i,
        tool: step.tool,
        ok: false,
        error: err?.message || 'Step execution failed',
        durationMs: Math.max(0, Date.now() - stepStart),
      });
      return {
        ok: false,
        code: err?.code || 'REPLAY_STEP_FAILED',
        error: `Step ${i + 1} (${step.tool}) failed: ${err?.message || 'unknown error'}`,
        failedStepIndex: i,
        completedSteps,
        totalSteps: hydratedSteps.length,
        durationMs: Math.max(0, Date.now() - startedAt),
        results: stepResults,
      };
    }

    if (step.delay_ms > 0 && i < hydratedSteps.length - 1) {
      await new Promise((r) => setTimeout(r, step.delay_ms));
    }
  }

  return {
    ok: true,
    completedSteps,
    totalSteps: hydratedSteps.length,
    durationMs: Math.max(0, Date.now() - startedAt),
    results: stepResults,
  };
}

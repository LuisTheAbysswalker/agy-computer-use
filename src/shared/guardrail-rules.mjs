// Pure deterministic guardrail classification, write-tool predicates & run_script static scanner (`src/shared/guardrail-rules.mjs`).
// Shared by MCP proxy (offline fail-closed gate) and Sidecar Coop coordinator without cross-layer reverse dependencies.

import { parseRunStepItem } from '../pip/runtime-bridge.mjs';
import { DEFAULT_SETTINGS } from './settings.mjs';

export const WRITE_OR_INTERACTIVE_TOOLS = new Set([
  // cua-driver >= 0.88.0 desktop write & interactive tools
  'click',
  'hover',
  'drag',
  'scroll',
  'type_text',
  'press_key',
  'set_value',
  'invoke_menu',
  'run_steps',
  'kill_app',
  'launch_app',
  'bring_to_front',
  'set_window_frame',
  'clipboard_write',
  'agent_display',
  'set_config',
  'set_agent_cursor',
  'start_recording',
  'stop_recording',
  // cua-driver >= 0.88.0 packed & browser tools
  'apps',
  'computer',
  'browser',
  'browser_prepare',
  'browser_cdp',
  // Tolerated legacy macro tools
  'hotkey',
  'double_click',
  'right_click',
  'run_script',
  'replay_trajectory',
]);

export const PACKED_RECORDING_WRITE_ACTIONS = new Set([
  'replay_trajectory',
  'install_ffmpeg',
  'start_recording',
  'stop_recording',
]);

export const GUARDED_SENSITIVE_TOOLS = Object.freeze([
  'kill_app',
  'clipboard_write',
  'browser_cdp',
  'set_config',
  'run_script',
  'replay_trajectory',
]);

const PROTECTED_APP_ALIASES = Object.freeze({
  'system settings': ['system preferences', 'systempreferences', 'com.apple.systempreferences', '系统设置', '系统偏好设置'],
  'system preferences': ['system settings', 'systemsettings', 'com.apple.systempreferences', '系统设置', '系统偏好设置'],
  'keychain access': ['keychainaccess', 'com.apple.keychainaccess', '钥匙串访问'],
  '1password': ['onepassword', 'com.agilebits.onepassword', 'com.1password.1password'],
  bitwarden: ['com.bitwarden.desktop'],
});

export function isWriteOrInteractiveTool(toolName, args = null) {
  if (typeof toolName !== 'string') return false;
  const cleanTool = toolName.trim();
  if (!cleanTool) return false;
  if (cleanTool === 'apps') {
    if (!args || typeof args !== 'object') return false;
    return Boolean(
      (typeof args.launch === 'string' && args.launch.trim()) ||
      args.focus === true,
    );
  }
  if (cleanTool === 'computer') {
    return Boolean(args && typeof args === 'object' && Array.isArray(args.actions) && args.actions.length > 0);
  }
  if (cleanTool === 'browser') {
    if (!args || typeof args !== 'object') return false;
    if (Array.isArray(args.steps) && args.steps.length > 0) return true;
    if (typeof args.profile === 'string' && args.profile.trim().toLowerCase().startsWith('isolated')) {
      return true;
    }
    if (typeof args.action === 'string' && args.action.trim()) {
      return isWriteOrInteractiveTool(args.action, args.arguments || null);
    }
    return false;
  }
  if (cleanTool === 'recording') {
    if (!args || typeof args !== 'object' || typeof args.action !== 'string') return false;
    return PACKED_RECORDING_WRITE_ACTIONS.has(args.action.trim());
  }
  return WRITE_OR_INTERACTIVE_TOOLS.has(cleanTool);
}

export function normalizeKeyToken(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return '';
  if (s === 'command' || s === 'cmd' || s === 'meta' || s === 'super' || s === 'win' || s === '⌘') return 'cmd';
  if (s === 'shift' || s === '⇧') return 'shift';
  if (s === 'option' || s === 'opt' || s === 'alt' || s === '⌥') return 'alt';
  if (s === 'control' || s === 'ctrl' || s === '⌃') return 'ctrl';
  if (s === 'backspace' || s === 'back_space' || s === 'bksp' || s === '⌫') return 'backspace';
  if (s === 'delete' || s === 'del' || s === 'forwarddelete' || s === 'forward_delete' || s === '⌦') return 'delete';
  if (s === 'escape' || s === 'esc' || s === '⎋') return 'esc';
  return s;
}

function extractKeyTokens(toolName, args = {}) {
  const tokens = [];
  if (!args || typeof args !== 'object') return tokens;

  const pushParts = (val) => {
    if (Array.isArray(val)) {
      for (const item of val) pushParts(item);
      return;
    }
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (!trimmed) return;
      if (trimmed.includes('+') && trimmed.length > 1) {
        for (const part of trimmed.split('+')) {
          const norm = normalizeKeyToken(part);
          if (norm) tokens.push(norm);
        }
      } else {
        const norm = normalizeKeyToken(trimmed);
        if (norm) tokens.push(norm);
      }
    }
  };

  if (toolName === 'hotkey' || toolName === 'press_key') {
    pushParts(args.keys);
    pushParts(args.modifiers);
    pushParts(args.modifier);
    pushParts(args.key);
  }
  return tokens;
}

export function detectDestructiveHotkey(toolName, args = {}) {
  const cleanTool = String(toolName || '').trim();
  if (cleanTool !== 'hotkey' && cleanTool !== 'press_key') return null;

  const tokens = extractKeyTokens(cleanTool, args);
  if (tokens.length < 2) return null;
  const set = new Set(tokens);

  if (set.has('cmd') && set.has('shift') && (set.has('backspace') || set.has('delete'))) {
    return { comboKey: 'cmd+shift+backspace', label: 'Cmd+Shift+Backspace' };
  }
  if (set.has('cmd') && (set.has('backspace') || set.has('delete'))) {
    return { comboKey: 'cmd+backspace', label: 'Cmd+Backspace' };
  }
  if (set.has('cmd') && set.has('shift') && set.has('q')) {
    return { comboKey: 'cmd+shift+q', label: 'Cmd+Shift+Q' };
  }
  if (set.has('cmd') && set.has('q')) {
    return { comboKey: 'cmd+q', label: 'Cmd+Q' };
  }
  if (set.has('cmd') && set.has('w')) {
    return { comboKey: 'cmd+w', label: 'Cmd+W' };
  }
  if (set.has('cmd') && set.has('alt') && set.has('esc')) {
    return { comboKey: 'cmd+option+esc', label: 'Cmd+Option+Esc' };
  }
  if (set.has('alt') && set.has('f4')) {
    return { comboKey: 'alt+f4', label: 'Alt+F4' };
  }
  if (set.has('ctrl') && set.has('alt') && (set.has('delete') || set.has('backspace'))) {
    return { comboKey: 'ctrl+alt+del', label: 'Ctrl+Alt+Del' };
  }
  return null;
}

function compactToken(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/\.app$/i, '')
    .replace(/[^a-z0-9]+/g, '');
}

function extractCandidateApps(toolName, args = {}, explicitApp = '') {
  const candidates = [];
  const push = (v) => {
    if (typeof v !== 'string') return;
    const trimmed = v.trim();
    if (trimmed) candidates.push(trimmed);
  };
  push(explicitApp);
  if (args && typeof args === 'object') {
    push(args.app);
    push(args.app_name);
    push(args.bundle_id);
    if (toolName === 'launch_app') {
      push(args.name);
    }
    if (toolName === 'apps') {
      push(args.launch);
    }
    if (toolName === 'browser' && args.arguments && typeof args.arguments === 'object') {
      push(args.arguments.app);
      push(args.arguments.app_name);
      push(args.arguments.bundle_id);
    }
  }
  return candidates;
}

export function matchProtectedApp(candidates, protectedApps = DEFAULT_SETTINGS.guardrailsProtectedApps) {
  if (!Array.isArray(protectedApps) || protectedApps.length === 0) return null;
  const list = Array.isArray(candidates) ? candidates : [candidates];
  const cleanCandidates = list
    .filter((v) => typeof v === 'string' && v.trim())
    .map((v) => ({
      raw: v.trim(),
      lower: v.trim().toLowerCase().replace(/\.app$/i, ''),
      compact: compactToken(v),
    }));
  if (cleanCandidates.length === 0) return null;

  for (const protectedItem of protectedApps) {
    if (typeof protectedItem !== 'string' || !protectedItem.trim()) continue;
    const pRaw = protectedItem.trim();
    const pLower = pRaw.toLowerCase().replace(/\.app$/i, '');
    const pCompact = compactToken(pRaw);
    if (pLower.length < 2) continue;
    const aliases = PROTECTED_APP_ALIASES[pLower] || [];

    for (const c of cleanCandidates) {
      if (
        c.lower === pLower ||
        c.lower.includes(pLower) ||
        (pCompact.length >= 4 && c.compact.includes(pCompact))
      ) {
        return pRaw;
      }
      for (const alias of aliases) {
        const aLower = alias.toLowerCase();
        const aCompact = compactToken(alias);
        if (c.lower.includes(aLower) || (aCompact.length >= 4 && c.compact.includes(aCompact))) {
          return pRaw;
        }
      }
    }
  }
  return null;
}

export function matchSensitiveKeyword(candidates, keywords = []) {
  if (!Array.isArray(keywords) || keywords.length === 0) return null;
  const list = (Array.isArray(candidates) ? candidates : [candidates])
    .filter((v) => typeof v === 'string' && v.trim())
    .map((v) => v.trim().toLowerCase());
  if (list.length === 0) return null;

  for (const rawKw of keywords) {
    if (typeof rawKw !== 'string') continue;
    const kw = rawKw.trim();
    const lowerKw = kw.toLowerCase();
    if (lowerKw.length < 2) continue;
    for (const text of list) {
      if (text.includes(lowerKw)) return kw;
    }
  }
  return null;
}

const SCRIPT_KILL_RE = /\bkill_app\b|\.\s*(?:kill|quit|terminate)\s*\(/i;
const SCRIPT_HOTKEY_CALL_NAMES = new Set(['hotkey', 'presskey', 'press_key', 'call']);
const SCRIPT_NON_KEY_OBJECT_PROPS = new Set([
  'app',
  'app_name',
  'bundle_id',
  'window',
  'window_id',
  'pid',
  'session',
  'delivery_mode',
  'name',
  'role',
  'label',
  'title',
  'note',
  'reason',
  'scope',
]);
const MAX_SCRIPT_CALL_ARGS_LEN = 512;
const MAX_SCRIPT_HOTKEY_CALLS = 128;

function isIdentStart(code) {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 36;
}

function isIdentPart(code) {
  return isIdentStart(code) || (code >= 48 && code <= 57);
}

function decodeQuotedLiteral(raw, startIdx, quoteChar) {
  const len = raw.length;
  let i = startIdx + 1;
  let out = '';
  while (i < len) {
    const ch = raw[i];
    if (ch === '\\') {
      if (i + 1 < len) {
        const next = raw[i + 1];
        if (next === 'n') out += '\n';
        else if (next === 'r') out += '\r';
        else if (next === 't') out += '\t';
        else out += next;
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }
    if (ch === quoteChar) {
      return { value: out, nextIndex: i + 1 };
    }
    if (out.length < 256) out += ch;
    i += 1;
  }
  return { value: out, nextIndex: len };
}

function peekBalancedCallArgs(script, openParenIdx) {
  const len = script.length;
  const maxEnd = Math.min(len, openParenIdx + 1 + MAX_SCRIPT_CALL_ARGS_LEN);
  let depth = 1;
  let i = openParenIdx + 1;
  while (i < maxEnd && depth > 0) {
    const ch = script[i];
    const next = i + 1 < maxEnd ? script[i + 1] : '';
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < maxEnd && script[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i + 1 < maxEnd && !(script[i] === '*' && script[i + 1] === '/')) i += 1;
      i = Math.min(maxEnd, i + 2);
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const lit = decodeQuotedLiteral(script, i, ch);
      i = Math.min(maxEnd, lit.nextIndex);
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) break;
    }
    i += 1;
  }
  return script.slice(openParenIdx + 1, i);
}

function scanScriptForGuardrail(script) {
  const len = script.length;
  const codeParts = [];
  const stringLiterals = new Set();
  const calls = [];
  const templateBraceDepths = [];
  let braceDepth = 0;

  const pushLiteral = (val) => {
    const trimmed = typeof val === 'string' ? val.trim() : '';
    if (trimmed && trimmed.length <= 200) {
      stringLiterals.add(trimmed);
    }
  };

  let i = 0;
  let chunkStart = 0;
  while (i < len) {
    const ch = script[i];
    const next = i + 1 < len ? script[i + 1] : '';

    if (ch === '/' && next === '/') {
      if (i > chunkStart) codeParts.push(script.slice(chunkStart, i));
      codeParts.push(' ');
      i += 2;
      while (i < len && script[i] !== '\n') i += 1;
      chunkStart = i;
      continue;
    }

    if (ch === '/' && next === '*') {
      if (i > chunkStart) codeParts.push(script.slice(chunkStart, i));
      codeParts.push(' ');
      i += 2;
      while (i + 1 < len && !(script[i] === '*' && script[i + 1] === '/')) i += 1;
      i = Math.min(len, i + 2);
      chunkStart = i;
      continue;
    }

    if (ch === "'" || ch === '"') {
      if (i > chunkStart) codeParts.push(script.slice(chunkStart, i));
      codeParts.push(' ');
      const lit = decodeQuotedLiteral(script, i, ch);
      pushLiteral(lit.value);
      i = lit.nextIndex;
      chunkStart = i;
      continue;
    }

    if (ch === '`') {
      if (i > chunkStart) codeParts.push(script.slice(chunkStart, i));
      codeParts.push(' ');
      let j = i + 1;
      let seg = '';
      while (j < len) {
        const tc = script[j];
        if (tc === '\\') {
          if (j + 1 < len) {
            if (seg.length < 256) seg += script[j + 1];
            j += 2;
          } else {
            j += 1;
          }
          continue;
        }
        if (tc === '`') {
          pushLiteral(seg);
          j += 1;
          break;
        }
        if (tc === '$' && j + 1 < len && script[j + 1] === '{') {
          pushLiteral(seg);
          braceDepth += 1;
          templateBraceDepths.push(braceDepth);
          j += 2;
          break;
        }
        if (seg.length < 256) seg += tc;
        j += 1;
      }
      i = j;
      chunkStart = i;
      continue;
    }

    if (ch === '{') {
      braceDepth += 1;
      i += 1;
      continue;
    }

    if (ch === '}') {
      if (templateBraceDepths.length > 0 && templateBraceDepths[templateBraceDepths.length - 1] === braceDepth) {
        if (i > chunkStart) codeParts.push(script.slice(chunkStart, i));
        codeParts.push(' ');
        templateBraceDepths.pop();
        braceDepth = Math.max(0, braceDepth - 1);
        let j = i + 1;
        let seg = '';
        while (j < len) {
          const tc = script[j];
          if (tc === '\\') {
            if (j + 1 < len) {
              if (seg.length < 256) seg += script[j + 1];
              j += 2;
            } else {
              j += 1;
            }
            continue;
          }
          if (tc === '`') {
            pushLiteral(seg);
            j += 1;
            break;
          }
          if (tc === '$' && j + 1 < len && script[j + 1] === '{') {
            pushLiteral(seg);
            braceDepth += 1;
            templateBraceDepths.push(braceDepth);
            j += 2;
            break;
          }
          if (seg.length < 256) seg += tc;
          j += 1;
        }
        i = j;
        chunkStart = i;
        continue;
      }
      braceDepth = Math.max(0, braceDepth - 1);
      i += 1;
      continue;
    }

    const code = script.charCodeAt(i);
    if (isIdentStart(code)) {
      let end = i + 1;
      while (end < len && isIdentPart(script.charCodeAt(end))) end += 1;
      const identLower = script.slice(i, end).toLowerCase();
      if (calls.length < MAX_SCRIPT_HOTKEY_CALLS && SCRIPT_HOTKEY_CALL_NAMES.has(identLower)) {
        let look = end;
        while (look < len && (script[look] === ' ' || script[look] === '\t' || script[look] === '\n' || script[look] === '\r')) {
          look += 1;
        }
        if (look < len && script[look] === '(') {
          let receiverLower = '';
          let back = i - 1;
          while (back >= 0 && (script[back] === ' ' || script[back] === '\t' || script[back] === '\n' || script[back] === '\r')) {
            back -= 1;
          }
          if (back >= 0 && script[back] === '.') {
            back -= 1;
            while (back >= 0 && (script[back] === ' ' || script[back] === '\t' || script[back] === '\n' || script[back] === '\r')) {
              back -= 1;
            }
            const recEnd = back + 1;
            while (back >= 0 && isIdentPart(script.charCodeAt(back))) back -= 1;
            receiverLower = script.slice(back + 1, recEnd).toLowerCase();
          }
          calls.push({ name: identLower, receiver: receiverLower, argsText: peekBalancedCallArgs(script, look) });
        }
      }
      i = end;
      continue;
    }

    i += 1;
  }

  if (chunkStart < len) codeParts.push(script.slice(chunkStart));
  return {
    codeWithoutComments: codeParts.join(''),
    stringLiterals: [...stringLiterals],
    calls,
  };
}

function inspectScriptCallForRisk(call) {
  const callName = call.name;
  const argsText = call.argsText || '';
  const tokens = [];
  const len = argsText.length;
  let i = 0;
  while (i < len) {
    const ch = argsText[i];
    const next = i + 1 < len ? argsText[i + 1] : '';
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && argsText[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i + 1 < len && !(argsText[i] === '*' && argsText[i + 1] === '/')) i += 1;
      i = Math.min(len, i + 2);
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      if (ch === '`') {
        const inner = argsText.slice(i + 1);
        const endBacktick = inner.indexOf('`');
        const templateBody = endBacktick >= 0 ? inner.slice(0, endBacktick) : inner;
        if (templateBody.includes('${')) {
          tokens.push({ type: 'dynamic', value: '`' });
          i = endBacktick >= 0 ? i + 1 + endBacktick + 1 : len;
          continue;
        }
      }
      const lit = decodeQuotedLiteral(argsText, i, ch);
      tokens.push({ type: 'string', value: lit.value });
      i = lit.nextIndex;
      continue;
    }
    const code = argsText.charCodeAt(i);
    if (isIdentStart(code)) {
      let end = i + 1;
      while (end < len && isIdentPart(argsText.charCodeAt(end))) end += 1;
      tokens.push({ type: 'ident', value: argsText.slice(i, end) });
      i = end;
      continue;
    }
    if (ch === ',' || ch === ':' || ch === '{' || ch === '}' || ch === '[' || ch === ']' || ch === '(' || ch === ')') {
      tokens.push({ type: 'punct', value: ch });
    } else if (ch === '+' || ch === '?' || ch === '.') {
      tokens.push({ type: 'op', value: ch });
    }
    i += 1;
  }

  let startIdx = 0;
  let isHotkeyOrPressCall = callName === 'hotkey' || callName === 'presskey' || callName === 'press_key';
  if (callName === 'call') {
    if (call.receiver && call.receiver !== 'cua') {
      return { kind: 'none', keys: [] };
    }
    let depth = 0;
    let firstCommaIdx = -1;
    for (let idx = 0; idx < tokens.length; idx += 1) {
      const t = tokens[idx];
      if (t.type === 'punct') {
        if (t.value === '{' || t.value === '[' || t.value === '(') depth += 1;
        else if (t.value === '}' || t.value === ']' || t.value === ')') depth = Math.max(0, depth - 1);
        else if (t.value === ',' && depth === 0) {
          firstCommaIdx = idx;
          break;
        }
      }
    }
    const firstArgTokens = firstCommaIdx >= 0 ? tokens.slice(0, firstCommaIdx) : tokens;
    if (firstArgTokens.length === 0) return { kind: 'none', keys: [] };
    if (firstArgTokens.length !== 1 || firstArgTokens[0].type !== 'string') {
      return { kind: 'dynamic_call', keys: [] };
    }
    const targetTool = firstArgTokens[0].value.trim().toLowerCase();
    if (targetTool === 'kill_app') {
      return { kind: 'kill_app', keys: [] };
    }
    if (targetTool !== 'hotkey' && targetTool !== 'press_key') {
      return { kind: 'none', keys: [] };
    }
    if (firstCommaIdx < 0) return { kind: 'dynamic_hotkey', keys: [] };
    startIdx = firstCommaIdx + 1;
    isHotkeyOrPressCall = true;
  }

  const keyStrings = [];
  const stack = [];
  let hasDynamicArgExpr = false;
  for (let idx = startIdx; idx < tokens.length; idx += 1) {
    const tok = tokens[idx];
    const nextTok = idx + 1 < tokens.length ? tokens[idx + 1] : null;
    const top = stack.length > 0 ? stack[stack.length - 1] : null;

    if (tok.type === 'punct') {
      if (tok.value === '{') stack.push({ kind: 'obj', prop: '' });
      else if (tok.value === '[') stack.push({ kind: 'arr', prop: top?.prop || '' });
      else if (tok.value === '(') stack.push({ kind: 'paren', prop: top?.prop || '' });
      else if (tok.value === '}' || tok.value === ']' || tok.value === ')') stack.pop();
      else if (tok.value === ',' && top?.kind === 'obj') top.prop = '';
      continue;
    }

    if ((tok.type === 'ident' || tok.type === 'string') && nextTok?.type === 'punct' && nextTok.value === ':') {
      if (top?.kind === 'obj') {
        top.prop = tok.value.trim().toLowerCase();
      }
      idx += 1;
      continue;
    }

    if (tok.type === 'string') {
      const activeProp = top?.prop || '';
      if (activeProp && SCRIPT_NON_KEY_OBJECT_PROPS.has(activeProp)) {
        continue;
      }
      const trimmed = tok.value.trim();
      if (trimmed) keyStrings.push(trimmed);
    } else if (tok.type === 'ident' || tok.type === 'dynamic') {
      const activeProp = top?.prop || '';
      const lowerVal = String(tok.value || '').toLowerCase();
      const isLiteralKeyword = lowerVal === 'true' || lowerVal === 'false' || lowerVal === 'null' || lowerVal === 'undefined';
      if (!isLiteralKeyword && (!activeProp || !SCRIPT_NON_KEY_OBJECT_PROPS.has(activeProp))) {
        hasDynamicArgExpr = true;
      }
    }
  }
  if (isHotkeyOrPressCall && keyStrings.length === 0 && hasDynamicArgExpr) {
    return { kind: 'dynamic_hotkey', keys: [] };
  }
  return { kind: 'keys', keys: keyStrings };
}

function inspectRunScriptRisk(script, protectedApps, displayApp) {
  const { codeWithoutComments, stringLiterals, calls } = scanScriptForGuardrail(script);

  if (SCRIPT_KILL_RE.test(codeWithoutComments)) {
    return {
      highRisk: true,
      category: 'kill_app',
      signature: 'kill_app',
      summary: displayApp ? `run_script -> kill_app (${displayApp})` : 'run_script -> kill_app',
      matchedApp: displayApp || null,
    };
  }

  if (
    /\bcua\s*\[/i.test(codeWithoutComments) ||
    /\]\s*\(/.test(codeWithoutComments) ||
    /\b(?:eval|Function)\s*\(/.test(codeWithoutComments)
  ) {
    return {
      highRisk: true,
      category: 'dynamic_call',
      signature: 'run_script:dynamic_call',
      summary: displayApp ? `run_script -> dynamic dispatch (${displayApp})` : 'run_script -> dynamic dispatch',
      matchedApp: displayApp || null,
    };
  }

  for (const call of calls) {
    const inspected = inspectScriptCallForRisk(call);
    if (inspected.kind === 'kill_app') {
      return {
        highRisk: true,
        category: 'kill_app',
        signature: 'kill_app',
        summary: displayApp ? `run_script -> kill_app (${displayApp})` : 'run_script -> kill_app',
        matchedApp: displayApp || null,
      };
    }
    if (inspected.kind === 'dynamic_call') {
      return {
        highRisk: true,
        category: 'dynamic_call',
        signature: 'run_script:dynamic_call',
        summary: displayApp ? `run_script -> dynamic cua.call (${displayApp})` : 'run_script -> dynamic cua.call',
        matchedApp: displayApp || null,
      };
    }
    if (inspected.kind === 'dynamic_hotkey') {
      return {
        highRisk: true,
        category: 'destructive_hotkey',
        signature: 'hotkey:dynamic',
        summary: displayApp ? `run_script -> dynamic hotkey (${displayApp})` : 'run_script -> dynamic hotkey',
        matchedApp: displayApp || null,
      };
    }
    if (inspected.keys.length === 0) continue;
    const hk = detectDestructiveHotkey('hotkey', { keys: inspected.keys });
    if (hk) {
      return {
        highRisk: true,
        category: 'destructive_hotkey',
        signature: `hotkey:${hk.comboKey}`,
        summary: displayApp ? `run_script -> ${hk.label} (${displayApp})` : `run_script -> ${hk.label}`,
        matchedCombo: hk.label,
        matchedApp: displayApp || null,
      };
    }
  }

  if (stringLiterals.length > 0) {
    const matchedProtected = matchProtectedApp(stringLiterals, protectedApps);
    if (matchedProtected) {
      return {
        highRisk: true,
        category: 'protected_app',
        signature: `protected_app:${matchedProtected.toLowerCase()}`,
        summary: `run_script -> protected app ${matchedProtected}`,
        matchedApp: matchedProtected,
      };
    }
  }

  return null;
}

const BROWSER_SENSITIVE_URL_RE =
  /(?:^|[^a-z0-9])(banking|onlinebank|bank(?:of|[.\-_/:]|$)|oauth2?|auth(?:enticat\w*|oriz\w*|n)?(?=$|[^a-z0-9])|sso(?=$|[^a-z0-9])|login|log-in|signin|sign-in|password|passwd|passkey|credential|2fa(?=$|[^a-z0-9])|mfa(?=$|[^a-z0-9])|totp(?=$|[^a-z0-9])|checkout|payment|billing|wallet|wire-?transfer|keychain|vault(?=$|[^a-z0-9]))/i;

const BROWSER_SENSITIVE_SELECTOR_RE =
  /(?:^|[^a-z0-9])(password|passwd|passcode|passkey|otp|totp|2fa|mfa|cvv|cvc|card[-_]?num(?:ber)?|credit[-_]?card|ssn|secret|api[-_]?key|private[-_]?key|pin[-_]?code|auth[-_]?token)(?:$|[^a-z0-9])/i;

const BROWSER_EVAL_RISK_PATTERNS = Object.freeze([
  { key: 'document.cookie', label: 'document.cookie', re: /\bdocument\s*(?:\.\s*cookie|\[\s*['"`]cookie['"`]\s*\])/i },
  { key: 'localStorage', label: 'localStorage', re: /\blocalStorage\b|\[\s*['"`]localStorage['"`]\s*\]/i },
  { key: 'sessionStorage', label: 'sessionStorage', re: /\bsessionStorage\b|\[\s*['"`]sessionStorage['"`]\s*\]/i },
  { key: 'indexedDB', label: 'indexedDB', re: /\bindexedDB\b/i },
  { key: 'fetch', label: 'fetch()', re: /\bfetch\s*\(/i },
  { key: 'XMLHttpRequest', label: 'XMLHttpRequest', re: /\bXMLHttpRequest\b/i },
  { key: 'sendBeacon', label: 'sendBeacon()', re: /\bsendBeacon\s*\(/i },
  { key: 'WebSocket', label: 'WebSocket', re: /\bnew\s+WebSocket\s*\(/i },
  { key: 'window.close', label: 'window.close()', re: /\bwindow\s*(?:\.\s*close|\[\s*['"`]close['"`]\s*\])\s*\(/i },
  { key: 'delete', label: 'delete', re: /\bdelete\b|\.\s*delete\s*\(/i },
  { key: 'dynamic_eval', label: 'eval/Function', re: /\b(?:eval|Function)\s*\(/i },
]);

const HIGH_RISK_CDP_METHODS = new Map([
  ['network.getcookies', 'Network.getCookies'],
  ['network.getallcookies', 'Network.getAllCookies'],
  ['network.setcookie', 'Network.setCookie'],
  ['network.setcookies', 'Network.setCookies'],
  ['network.deletecookies', 'Network.deleteCookies'],
  ['network.clearbrowsercookies', 'Network.clearBrowserCookies'],
  ['storage.getcookies', 'Storage.getCookies'],
  ['storage.setcookies', 'Storage.setCookies'],
  ['storage.clearcookies', 'Storage.clearCookies'],
  ['storage.cleardatafororigin', 'Storage.clearDataForOrigin'],
  ['runtime.evaluate', 'Runtime.evaluate'],
  ['runtime.callfunctionon', 'Runtime.callFunctionOn'],
  ['browser.close', 'Browser.close'],
  ['dom.setfileinputfiles', 'DOM.setFileInputFiles'],
  ['page.addscripttoevaluateonnewdocument', 'Page.addScriptToEvaluateOnNewDocument'],
]);

function inspectBrowserNavigateRisk(rawUrl, sensitiveKeywords, displayApp, sourceLabel = 'browser navigate') {
  const urlStr = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!urlStr) return null;
  if (/^\s*javascript\s*:/i.test(urlStr)) {
    return {
      highRisk: true,
      category: 'browser_eval',
      signature: 'browser_navigate:javascript_url',
      summary: displayApp ? `${sourceLabel} javascript: URL (${displayApp})` : `${sourceLabel} javascript: URL`,
      matchedApp: displayApp || null,
    };
  }
  const userKw = matchSensitiveKeyword([urlStr], sensitiveKeywords);
  if (userKw) {
    return {
      highRisk: true,
      category: 'sensitive_keyword',
      signature: `sensitive_keyword:${userKw.toLowerCase()}`,
      summary: displayApp
        ? `${sourceLabel} on sensitive context "${userKw}" (${displayApp})`
        : `${sourceLabel} on sensitive context "${userKw}"`,
      matchedKeyword: userKw,
      matchedApp: displayApp || null,
    };
  }
  const builtInMatch = urlStr.match(BROWSER_SENSITIVE_URL_RE);
  if (builtInMatch) {
    const matchedTerm = String(builtInMatch[1] || '').replace(/[.\-_/:]+$/, '').toLowerCase();
    return {
      highRisk: true,
      category: 'sensitive_keyword',
      signature: `sensitive_url:${matchedTerm}`,
      summary: displayApp
        ? `${sourceLabel} to sensitive URL "${matchedTerm}" (${displayApp})`
        : `${sourceLabel} to sensitive URL "${matchedTerm}"`,
      matchedKeyword: matchedTerm,
      matchedApp: displayApp || null,
    };
  }
  return null;
}

function inspectBrowserEvalRisk(rawCode, sensitiveKeywords, displayApp) {
  const code = typeof rawCode === 'string' ? rawCode.trim() : '';
  if (!code) return null;
  for (const pat of BROWSER_EVAL_RISK_PATTERNS) {
    if (pat.re.test(code)) {
      return {
        highRisk: true,
        category: 'browser_eval',
        signature: `browser_eval:${pat.key}`,
        summary: displayApp
          ? `browser eval (${pat.label}) (${displayApp})`
          : `browser eval (${pat.label})`,
        matchedApp: displayApp || null,
      };
    }
  }
  const userKw = matchSensitiveKeyword([code], sensitiveKeywords);
  if (userKw) {
    return {
      highRisk: true,
      category: 'sensitive_keyword',
      signature: `sensitive_keyword:${userKw.toLowerCase()}`,
      summary: displayApp
        ? `browser eval on sensitive context "${userKw}" (${displayApp})`
        : `browser eval on sensitive context "${userKw}"`,
      matchedKeyword: userKw,
      matchedApp: displayApp || null,
    };
  }
  return null;
}

function inspectBrowserCdpRisk(rawMethod, params, sensitiveKeywords, displayApp, sourceLabel = 'browser_cdp') {
  const method = typeof rawMethod === 'string' ? rawMethod.trim() : '';
  if (!method) return null;
  const methodLower = method.toLowerCase();
  const canonicalHighRisk = HIGH_RISK_CDP_METHODS.get(methodLower);
  if (canonicalHighRisk) {
    return {
      highRisk: true,
      category: 'browser_cdp',
      signature: `browser_cdp:${canonicalHighRisk.toLowerCase()}`,
      summary: displayApp
        ? `${sourceLabel} ${canonicalHighRisk} (${displayApp})`
        : `${sourceLabel} ${canonicalHighRisk}`,
      matchedMethod: canonicalHighRisk,
      matchedApp: displayApp || null,
    };
  }
  if (methodLower === 'page.navigate' || methodLower === 'target.createtarget') {
    const navUrl = params && typeof params === 'object' ? params.url : '';
    const navRisk = inspectBrowserNavigateRisk(
      navUrl,
      sensitiveKeywords,
      displayApp,
      `${sourceLabel} ${method}`,
    );
    if (navRisk) return navRisk;
  }
  return null;
}

function inspectBrowserTypeStepRisk(typeStep, sensitiveKeywords, displayApp) {
  if (!typeStep || typeof typeStep !== 'object' || Array.isArray(typeStep)) return null;
  const selector = typeof typeStep.selector === 'string' ? typeStep.selector.trim() : '';
  const text = typeof typeStep.text === 'string' ? typeStep.text : '';
  // Privacy invariant: NEVER embed raw typed `text` into guardrail summary or signature.
  const userKw = matchSensitiveKeyword([selector, text], sensitiveKeywords);
  if (userKw) {
    return {
      highRisk: true,
      category: 'sensitive_keyword',
      signature: `sensitive_keyword:${userKw.toLowerCase()}`,
      summary: displayApp
        ? `browser type on sensitive context "${userKw}" (${displayApp})`
        : `browser type on sensitive context "${userKw}"`,
      matchedKeyword: userKw,
      matchedApp: displayApp || null,
    };
  }
  if (selector) {
    const selMatch = selector.match(BROWSER_SENSITIVE_SELECTOR_RE);
    if (selMatch) {
      const matchedField = String(selMatch[1] || '').toLowerCase();
      return {
        highRisk: true,
        category: 'sensitive_keyword',
        signature: `sensitive_input:${matchedField}`,
        summary: displayApp
          ? `browser type into sensitive field "${matchedField}" (${displayApp})`
          : `browser type into sensitive field "${matchedField}"`,
        matchedKeyword: matchedField,
        matchedApp: displayApp || null,
      };
    }
  }
  return null;
}

function inspectBrowserStepsRisk(steps, sensitiveKeywords, displayApp) {
  if (!Array.isArray(steps)) return null;
  for (const step of steps) {
    if (!step || typeof step !== 'object' || Array.isArray(step)) continue;
    if (typeof step.navigate === 'string') {
      const navRisk = inspectBrowserNavigateRisk(step.navigate, sensitiveKeywords, displayApp, 'browser -> navigate');
      if (navRisk) return navRisk;
    }
    if (typeof step.eval === 'string') {
      const evalRisk = inspectBrowserEvalRisk(step.eval, sensitiveKeywords, displayApp);
      if (evalRisk) return evalRisk;
    }
    if (typeof step.cdp === 'string') {
      const cdpRisk = inspectBrowserCdpRisk(step.cdp, step.params, sensitiveKeywords, displayApp, 'browser -> cdp');
      if (cdpRisk) return cdpRisk;
    }
    if (step.type && typeof step.type === 'object') {
      const typeRisk = inspectBrowserTypeStepRisk(step.type, sensitiveKeywords, displayApp);
      if (typeRisk) return typeRisk;
    }
  }
  return null;
}

/**
 * Pure deterministic static classifier shared by Sidecar `/api/agent/preflight` and MCP proxy
 * (so MCP proxy can fail-closed when Sidecar is offline!).
 */
export function classifyGuardrailAction({
  tool = '',
  args = {},
  app = '',
  title = '',
  url = '',
  protectedApps = DEFAULT_SETTINGS.guardrailsProtectedApps,
  sensitiveKeywords = DEFAULT_SETTINGS.guardrailsSensitiveKeywords || [],
  guardedTools = DEFAULT_SETTINGS.guardrailsGuardedTools || null,
  depth = 0,
} = {}) {
  const cleanTool = String(tool || '').trim();
  const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  const candidateApps = extractCandidateApps(cleanTool, safeArgs, app);
  const displayApp = candidateApps[0] || '';
  const guardedSet = Array.isArray(guardedTools)
    ? new Set(guardedTools.map((t) => String(t || '').trim().toLowerCase()).filter(Boolean))
    : null;
  const isToolExplicitlyGuarded = (name) => Boolean(guardedSet && guardedSet.has(name));

  if (cleanTool === 'kill_app') {
    if (!guardedSet || guardedSet.has('kill_app')) {
      return {
        highRisk: true,
        category: 'kill_app',
        signature: 'kill_app',
        summary: displayApp ? `kill_app (${displayApp})` : 'kill_app',
        matchedApp: displayApp || null,
      };
    }
  }

  if (
    cleanTool === 'replay_trajectory' ||
    (cleanTool === 'recording' && String(safeArgs.action || '').trim() === 'replay_trajectory')
  ) {
    if (!guardedSet || guardedSet.has('replay_trajectory')) {
      return {
        highRisk: true,
        category: 'replay_trajectory',
        signature: 'replay_trajectory',
        summary: displayApp ? `replay_trajectory (${displayApp})` : 'replay_trajectory',
        matchedApp: displayApp || null,
      };
    }
  }

  if (cleanTool === 'clipboard_write' && isToolExplicitlyGuarded('clipboard_write')) {
    return {
      highRisk: true,
      category: 'sensitive_tool',
      signature: 'tool:clipboard_write',
      summary: displayApp ? `clipboard_write (${displayApp})` : 'clipboard_write',
      matchedApp: displayApp || null,
    };
  }

  if (cleanTool === 'set_config' && isToolExplicitlyGuarded('set_config')) {
    return {
      highRisk: true,
      category: 'sensitive_tool',
      signature: 'tool:set_config',
      summary: displayApp ? `set_config (${displayApp})` : 'set_config',
      matchedApp: displayApp || null,
    };
  }

  if (cleanTool === 'browser_cdp') {
    const cdpRisk = inspectBrowserCdpRisk(
      safeArgs.method ?? safeArgs.cdp,
      safeArgs.params,
      sensitiveKeywords,
      displayApp,
      'browser_cdp',
    );
    if (cdpRisk) return cdpRisk;
    if (isToolExplicitlyGuarded('browser_cdp')) {
      return {
        highRisk: true,
        category: 'sensitive_tool',
        signature: 'tool:browser_cdp',
        summary: displayApp ? `browser_cdp (${displayApp})` : 'browser_cdp',
        matchedApp: displayApp || null,
      };
    }
  }

  if (cleanTool === 'browser_set_input_files' && isToolExplicitlyGuarded('browser_set_input_files')) {
    return {
      highRisk: true,
      category: 'sensitive_tool',
      signature: 'tool:browser_set_input_files',
      summary: displayApp ? `browser_set_input_files (${displayApp})` : 'browser_set_input_files',
      matchedApp: displayApp || null,
    };
  }

  const badHotkey = detectDestructiveHotkey(cleanTool, safeArgs);
  if (badHotkey) {
    return {
      highRisk: true,
      category: 'destructive_hotkey',
      signature: `hotkey:${badHotkey.comboKey}`,
      summary: displayApp
        ? `${cleanTool} ${badHotkey.label} (${displayApp})`
        : `${cleanTool} ${badHotkey.label}`,
      matchedCombo: badHotkey.label,
      matchedApp: displayApp || null,
    };
  }

  if (cleanTool === 'run_steps' && depth < 4 && Array.isArray(safeArgs.steps)) {
    for (const step of safeArgs.steps) {
      const parsed = parseRunStepItem(step);
      if (!parsed) continue;
      const nested = classifyGuardrailAction({
        tool: parsed.tool,
        args: parsed.args,
        app: displayApp,
        title,
        url,
        protectedApps,
        sensitiveKeywords,
        guardedTools,
        depth: depth + 1,
      });
      if (nested.highRisk) {
        return {
          ...nested,
          summary: `run_steps -> ${nested.summary}`,
        };
      }
    }
  }

  if (cleanTool === 'run_script' && typeof safeArgs.script === 'string') {
    const scriptRisk = inspectRunScriptRisk(safeArgs.script, protectedApps, displayApp);
    if (scriptRisk) return scriptRisk;
    if (isToolExplicitlyGuarded('run_script')) {
      return {
        highRisk: true,
        category: 'sensitive_tool',
        signature: 'tool:run_script',
        summary: displayApp ? `run_script (${displayApp})` : 'run_script',
        matchedApp: displayApp || null,
      };
    }
  }

  if (cleanTool === 'computer' && Array.isArray(safeArgs.actions)) {
    for (const act of safeArgs.actions) {
      if (!act || typeof act !== 'object' || Array.isArray(act)) continue;
      if (typeof act.shortcut === 'string' && act.shortcut.trim()) {
        const hk = detectDestructiveHotkey('hotkey', { keys: act.shortcut });
        if (hk) {
          return {
            highRisk: true,
            category: 'destructive_hotkey',
            signature: `hotkey:${hk.comboKey}`,
            summary: displayApp
              ? `computer -> shortcut ${hk.label} (${displayApp})`
              : `computer -> shortcut ${hk.label}`,
            matchedCombo: hk.label,
            matchedApp: displayApp || null,
          };
        }
      }
      if (act.key !== undefined) {
        const keyArgs =
          act.key && typeof act.key === 'object' && !Array.isArray(act.key)
            ? act.key
            : { key: String(act.key) };
        const hk = detectDestructiveHotkey('press_key', keyArgs);
        if (hk) {
          return {
            highRisk: true,
            category: 'destructive_hotkey',
            signature: `hotkey:${hk.comboKey}`,
            summary: displayApp
              ? `computer -> key ${hk.label} (${displayApp})`
              : `computer -> key ${hk.label}`,
            matchedCombo: hk.label,
            matchedApp: displayApp || null,
          };
        }
      }
    }
  }

  if (cleanTool === 'browser' && Array.isArray(safeArgs.steps) && safeArgs.steps.length > 0) {
    const matchedBrowserApp = matchProtectedApp(candidateApps, protectedApps);
    if (matchedBrowserApp) {
      return {
        highRisk: true,
        category: 'protected_app',
        signature: `protected_app:${matchedBrowserApp.toLowerCase()}`,
        summary: `browser on protected app ${matchedBrowserApp}`,
        matchedApp: matchedBrowserApp,
      };
    }
    const browserStepsRisk = inspectBrowserStepsRisk(safeArgs.steps, sensitiveKeywords, displayApp);
    if (browserStepsRisk) return browserStepsRisk;
  }

  if (cleanTool === 'browser' && depth < 4 && typeof safeArgs.action === 'string' && safeArgs.action.trim()) {
    const nested = classifyGuardrailAction({
      tool: safeArgs.action.trim(),
      args: safeArgs.arguments && typeof safeArgs.arguments === 'object' ? safeArgs.arguments : {},
      app: displayApp,
      title,
      url: url || String(safeArgs.arguments?.url || ''),
      protectedApps,
      sensitiveKeywords,
      guardedTools,
      depth: depth + 1,
    });
    if (nested.highRisk) {
      return {
        ...nested,
        summary: `browser -> ${nested.summary}`,
      };
    }
  }

  if (isWriteOrInteractiveTool(cleanTool, safeArgs)) {
    const matched = matchProtectedApp(candidateApps, protectedApps);
    if (matched) {
      return {
        highRisk: true,
        category: 'protected_app',
        signature: `protected_app:${matched.toLowerCase()}`,
        summary: `${cleanTool} on protected app ${matched}`,
        matchedApp: matched,
      };
    }

    const contextStrings = [
      title,
      url,
      typeof safeArgs.url === 'string' ? safeArgs.url : '',
      typeof safeArgs.title === 'string' ? safeArgs.title : '',
      typeof safeArgs.arguments?.url === 'string' ? safeArgs.arguments.url : '',
    ].filter(Boolean);
    const matchedKw = matchSensitiveKeyword(contextStrings, sensitiveKeywords);
    if (matchedKw) {
      return {
        highRisk: true,
        category: 'sensitive_keyword',
        signature: `sensitive_keyword:${matchedKw.toLowerCase()}`,
        summary: displayApp
          ? `${cleanTool} on sensitive context "${matchedKw}" (${displayApp})`
          : `${cleanTool} on sensitive context "${matchedKw}"`,
        matchedKeyword: matchedKw,
        matchedApp: displayApp || null,
      };
    }
  }

  return {
    highRisk: false,
    category: '',
    signature: '',
    summary: '',
  };
}

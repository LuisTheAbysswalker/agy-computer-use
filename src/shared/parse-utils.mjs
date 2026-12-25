// Shared zero-dependency primitive parsing, sanitization, and normalization helpers (`src/shared/parse-utils.mjs`)

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/g;

/**
 * Return trimmed non-empty string or empty string.
 */
export function readNonEmptyString(val) {
  return typeof val === 'string' && val.trim() ? val.trim() : '';
}

/**
 * Parse a strict positive integer (> 0), rejecting booleans, empty strings, and non-integers.
 */
export function parsePositiveInt(val) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return null;
  const num = Number(val);
  return Number.isInteger(num) && num > 0 ? num : null;
}

/**
 * Strip ASCII control characters, trim, and bound string length.
 */
export function cleanText(raw, maxLen = 160) {
  if (typeof raw !== 'string') return '';
  return raw.replace(CONTROL_CHAR_RE, ' ').trim().slice(0, maxLen);
}

/**
 * Normalize a tri-state toggle value into `'on' | 'off' | 'default'`.
 */
export function normalizeTriState(val) {
  if (val === true || val === 'on' || val === 'true') return 'on';
  if (val === false || val === 'off' || val === 'false') return 'off';
  return 'default';
}

/**
 * Normalize a binary toggle value into `'on' | 'off'` with explicit fallback.
 */
export function normalizeOnOff(val, fallback = 'on') {
  if (val === true || val === 'on' || val === 'true') return 'on';
  if (val === false || val === 'off' || val === 'false') return 'off';
  return fallback;
}

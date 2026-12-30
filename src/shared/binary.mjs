// Cross-platform discovery of the open-source `cua-driver` (`trycua/cua`) executable (`src/shared/binary.mjs`).

import { execFileSync } from 'node:child_process';
import { accessSync, constants as fsConstants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

const MAX_MANIFEST_CACHE_ENTRIES = 16;
const manifestCachesByExec = new WeakMap();
const SEMVER_RE = /(?:^|[^0-9.])v?(\d+)\.(\d+)\.(\d+)(?=$|[^0-9.])/;

export const MIN_SUPPORTED_CUA_DRIVER_VERSION = '0.88.0';

/**
 * Parse a SemVer major.minor.patch tuple from version strings such as
 * `"0.88.2"`, `"v0.88.0"`, `"cua-driver 0.88.2"`, or `"0.88.0-nightly.1"`.
 * Returns `null` when input is empty or unparseable.
 */
export function parseSemver(rawVersion) {
  if (typeof rawVersion !== 'string') return null;
  const trimmed = rawVersion.trim();
  if (!trimmed) return null;
  const match = SEMVER_RE.exec(trimmed);
  if (!match) return null;
  const major = Number.parseInt(match[1], 10);
  const minor = Number.parseInt(match[2], 10);
  const patch = Number.parseInt(match[3], 10);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  return { major, minor, patch };
}

/**
 * Compare two SemVer strings (`a` vs `b`) by `major.minor.patch`.
 * Returns `-1` when `a < b`, `0` when equal, `1` when `a > b`, or `null` if either is unparseable.
 */
export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;
  return 0;
}

/**
 * Return whether `rawVersion` meets `minVersion` (default `0.88.0`).
 * Returns `false` when the parsed version is strictly `< minVersion`.
 * When `rawVersion` is unknown/unparseable, returns `true` unless `{ strict: true }`.
 */
export function isDriverVersionSupported(
  rawVersion,
  minVersion = MIN_SUPPORTED_CUA_DRIVER_VERSION,
  { strict = false } = {},
) {
  const cmp = compareSemver(rawVersion, minVersion);
  if (cmp === null) return !strict;
  return cmp >= 0;
}

function createFallbackManifest() {
  return {
    binaryVersion: null,
    mcpInvocationArgs: ['mcp'],
    supportsLegacyMcpFlag: false,
    supportsPackedMcp: false,
  };
}

/**
 * Parse raw JSON output from `cua-driver manifest` into a normalized capability record.
 * Safe on empty/invalid JSON or older `cua-driver <= 0.76` output.
 */
export function parseCuaDriverManifestJson(rawJson) {
  let parsed = rawJson;
  if (typeof rawJson === 'string') {
    const trimmed = rawJson.trim();
    if (!trimmed) return createFallbackManifest();
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return createFallbackManifest();
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return createFallbackManifest();
  }

  const binaryVersion =
    typeof parsed.binary_version === 'string' && parsed.binary_version.trim()
      ? parsed.binary_version.trim()
      : null;

  const rawArgs = parsed.mcp_invocation?.args;
  const mcpInvocationArgs =
    Array.isArray(rawArgs) &&
    rawArgs.length > 0 &&
    rawArgs.every((arg) => typeof arg === 'string' && arg.trim().length > 0)
      ? rawArgs.map((arg) => arg.trim())
      : ['mcp'];

  const mcpSubcmd = Array.isArray(parsed.subcommands)
    ? parsed.subcommands.find((sub) => sub && typeof sub === 'object' && sub.name === 'mcp')
    : null;
  const hasLegacyFlagInSubcmd = Boolean(
    mcpSubcmd &&
      Array.isArray(mcpSubcmd.args) &&
      mcpSubcmd.args.some((arg) => arg && typeof arg === 'object' && arg.name === '--legacy-mcp'),
  );
  const hasLegacyFlagInInvocation = mcpInvocationArgs.includes('--legacy-mcp');
  const supportsLegacyMcpFlag = Boolean(hasLegacyFlagInSubcmd || hasLegacyFlagInInvocation);
  const supportsPackedMcp = supportsLegacyMcpFlag;

  return {
    binaryVersion,
    mcpInvocationArgs,
    supportsLegacyMcpFlag,
    supportsPackedMcp,
  };
}

function getCacheMapForExec(execFn) {
  let map = manifestCachesByExec.get(execFn);
  if (!map) {
    map = new Map();
    manifestCachesByExec.set(execFn, map);
  }
  return map;
}

function cloneManifest(entry) {
  return {
    binaryVersion: entry.binaryVersion,
    mcpInvocationArgs: [...entry.mcpInvocationArgs],
    supportsLegacyMcpFlag: Boolean(entry.supportsLegacyMcpFlag),
    supportsPackedMcp: Boolean(entry.supportsPackedMcp),
  };
}

/**
 * Probe `cua-driver manifest` (cached by `binaryPath:mtimeMs:size`) to detect `0.77.1+`
 * `--legacy-mcp` and packed MCP surface support. Always returns a safe fallback on
 * missing binary, older `<= 0.76` binaries without `manifest`, timeout, or malformed JSON.
 */
export function probeCuaDriverManifest(
  binaryPath,
  { execFileSyncFn = execFileSync, statSyncFn = statSync, force = false, timeoutMs = 2_000 } = {},
) {
  if (typeof binaryPath !== 'string' || !binaryPath.trim()) {
    return createFallbackManifest();
  }
  const cleanPath = binaryPath.trim();

  let cacheKey = '';
  let statOk = false;
  try {
    const st = statSyncFn(cleanPath);
    if (!st || (typeof st.isFile === 'function' && !st.isFile())) {
      return createFallbackManifest();
    }
    const mtimeMs = Number.isFinite(Number(st.mtimeMs)) ? Number(st.mtimeMs) : 0;
    const size = Number.isFinite(Number(st.size)) ? Number(st.size) : 0;
    cacheKey = `${cleanPath}:${mtimeMs}:${size}`;
    statOk = true;
  } catch {
    // Missing binary on disk or explicit failing statSync mock: fail fast without spawning.
    if (execFileSyncFn === execFileSync || statSyncFn !== statSync) {
      return createFallbackManifest();
    }
  }

  const cacheMap = statOk && typeof execFileSyncFn === 'function' ? getCacheMapForExec(execFileSyncFn) : null;
  if (!force && cacheMap && cacheKey && cacheMap.has(cacheKey)) {
    return cloneManifest(cacheMap.get(cacheKey));
  }

  const safeTimeout = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Math.round(Number(timeoutMs)) : 2_000;
  let result;
  try {
    const stdout = execFileSyncFn(cleanPath, ['manifest'], {
      encoding: 'utf8',
      timeout: safeTimeout,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    result = parseCuaDriverManifestJson(typeof stdout === 'string' ? stdout : String(stdout || ''));
  } catch {
    result = createFallbackManifest();
  }

  if (cacheMap && cacheKey) {
    if (cacheMap.size >= MAX_MANIFEST_CACHE_ENTRIES && !cacheMap.has(cacheKey)) {
      const oldestKey = cacheMap.keys().next().value;
      if (oldestKey !== undefined) cacheMap.delete(oldestKey);
    }
    cacheMap.set(cacheKey, result);
  }

  return cloneManifest(result);
}

/**
 * Resolve argv for launching `cua-driver >= 0.88.0` MCP stdio server.
 * - `mode: 'packed'` starts with `['mcp']`.
 * - `mode: 'legacy'` (default) starts with `['mcp', '--legacy-mcp']`.
 * - `foregroundPolicy: 'allow-foreground'` appends `'--allow-foreground'`;
 *   `'foreground'` appends `'--foreground'`; `'background'` (default) appends nothing.
 * - `textOnly: true` appends `'--text-only'`.
 */
export function resolveCuaMcpArgs(
  _binaryPath,
  { mode = 'legacy', foregroundPolicy = 'background', textOnly = false } = {},
) {
  const cleanMode = String(mode || 'legacy').trim().toLowerCase();
  const args = cleanMode === 'packed' ? ['mcp'] : ['mcp', '--legacy-mcp'];

  const cleanPolicy = String(foregroundPolicy || 'background').trim().toLowerCase();
  if (cleanPolicy === 'allow-foreground') {
    args.push('--allow-foreground');
  } else if (cleanPolicy === 'foreground') {
    args.push('--foreground');
  }

  if (textOnly === true) {
    args.push('--text-only');
  }

  return args;
}

export function isExecutableFile(filePath, platform = process.platform) {
  if (!filePath) return false;
  try {
    const stat = statSync(filePath);
    if (!stat.isFile()) return false;
    if (platform === 'win32') return true;
    accessSync(filePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve the installed `cua-driver` binary without spawning a shell.
 * Priority: explicit override -> standard user install dir -> macOS .app bundle -> PATH.
 */
export function resolveCuaDriverBinary({
  env = process.env,
  home = homedir(),
  platform = process.platform,
  customPath = '',
  checkExecutable = isExecutableFile,
} = {}) {
  const exeName = platform === 'win32' ? 'cua-driver.exe' : 'cua-driver';
  const candidates = [];

  if (customPath && String(customPath).trim()) {
    candidates.push(String(customPath).trim());
  }

  if (env.CUA_DRIVER_PATH && env.CUA_DRIVER_PATH.trim()) {
    candidates.push(env.CUA_DRIVER_PATH.trim());
  }

  candidates.push(join(home, '.local', 'bin', exeName));

  if (platform === 'darwin') {
    candidates.push('/Applications/CuaDriver.app/Contents/MacOS/cua-driver');
    candidates.push(join(home, 'Applications', 'CuaDriver.app', 'Contents', 'MacOS', 'cua-driver'));
    candidates.push('/opt/homebrew/bin/cua-driver');
    candidates.push('/usr/local/bin/cua-driver');
  } else if (platform === 'win32') {
    if (env.LOCALAPPDATA) {
      candidates.push(join(env.LOCALAPPDATA, 'cua-driver', exeName));
      candidates.push(join(env.LOCALAPPDATA, 'Programs', 'cua-driver', exeName));
    }
  } else {
    candidates.push('/usr/local/bin/cua-driver');
    candidates.push('/usr/bin/cua-driver');
  }

  const pathEntries = String(env.PATH || '')
    .split(delimiter)
    .map((dir) => dir.trim())
    .filter(Boolean);
  for (const dir of pathEntries) {
    candidates.push(join(dir, exeName));
  }

  const seen = new Set();
  for (const rawCandidate of candidates) {
    const candidate = platform === 'win32' ? rawCandidate : resolve(rawCandidate);
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    if (checkExecutable(candidate, platform)) {
      return candidate;
    }
  }
  return null;
}

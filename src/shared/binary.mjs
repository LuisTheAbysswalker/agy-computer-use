// Cross-platform discovery of the open-source `cua-driver` (`trycua/cua`) executable (`src/shared/binary.mjs`).

import { execFileSync } from 'node:child_process';
import { accessSync, constants as fsConstants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

const MAX_MANIFEST_CACHE_ENTRIES = 16;
const manifestCachesByExec = new WeakMap();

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
 * Resolve argv for launching `cua-driver` MCP stdio server.
 * - `mode: 'legacy'` returns `['mcp', '--legacy-mcp']` on `cua-driver 0.77.1+`, else `['mcp']`.
 * - `mode: 'packed'` always returns `['mcp']`.
 */
export function resolveCuaMcpArgs(
  binaryPath,
  { mode = 'legacy', manifest = null, probeManifest = null } = {},
) {
  const cleanMode = String(mode || 'legacy').trim().toLowerCase();
  if (cleanMode === 'packed') {
    return ['mcp'];
  }
  const resolvedManifest =
    manifest && typeof manifest === 'object'
      ? manifest
      : typeof probeManifest === 'function' && binaryPath
        ? probeManifest(binaryPath)
        : null;
  if (resolvedManifest?.supportsLegacyMcpFlag) {
    if (
      Array.isArray(resolvedManifest.mcpInvocationArgs) &&
      resolvedManifest.mcpInvocationArgs.length > 0 &&
      resolvedManifest.mcpInvocationArgs[0] === 'mcp' &&
      resolvedManifest.mcpInvocationArgs.includes('--legacy-mcp')
    ) {
      return [...resolvedManifest.mcpInvocationArgs];
    }
    return ['mcp', '--legacy-mcp'];
  }
  return ['mcp'];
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

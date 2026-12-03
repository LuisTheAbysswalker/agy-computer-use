// Cross-platform discovery of the open-source `cua-driver` (`trycua/cua`) executable (`src/shared/binary.mjs`).

import { accessSync, constants as fsConstants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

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

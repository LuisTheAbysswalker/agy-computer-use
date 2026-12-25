// macOS PiP Swift helper build/hash caching, dimension math, recording path helpers & screen-access probing (`src/pip/mac-helper-build.mjs`).

import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { resolvePluginDataDir } from '../shared/settings.mjs';

const execFileAsync = promisify(execFile);

const __dirname = dirname(fileURLToPath(import.meta.url));
export const SWIFT_SOURCE_PATH = join(__dirname, 'swift');

const MIN_PIP_EDGE = 96;

const PIP_SIZE_PRESETS = Object.freeze({
  compact: { maxW: 224, maxH: 150, portraitW: 168, portraitH: 224 },
  medium: { maxW: 276, maxH: 184, portraitW: 196, portraitH: 264 },
  large: { maxW: 360, maxH: 240, portraitW: 252, portraitH: 336 },
});

export function resolveDefaultRecordingDir(home = homedir()) {
  return join(home, 'Movies', 'AGY Computer Use');
}

export function buildRecordingFilename(appName = '', now = new Date()) {
  const cleaned = String(appName || '')
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 40);
  const safeApp = cleaned || 'Window';
  const pad = (n, len = 2) => String(n).padStart(len, '0');
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}` +
    `-${pad(now.getMilliseconds(), 3)}`;
  const rand = randomBytes(2).toString('hex');
  return `${safeApp}-${stamp}-${rand}.mp4`;
}

export function computePipDimensions(sizePreset = 'medium', targetBounds = null) {
  const spec = PIP_SIZE_PRESETS[sizePreset] || PIP_SIZE_PRESETS.medium;
  const bw = Number(targetBounds?.width || 0);
  const bh = Number(targetBounds?.height || 0);
  if (bw > 40 && bh > 40) {
    const isPortrait = bw < bh;
    const boxW = isPortrait ? spec.portraitW : spec.maxW;
    const boxH = isPortrait ? spec.portraitH : spec.maxH;
    // Exact proportional contain-fit within preset max bounds: never exceed boxW/boxH and keep true bw:bh aspect ratio.
    const scale = Math.min(boxW / bw, boxH / bh);
    const width = Math.max(MIN_PIP_EDGE, Math.min(boxW, Math.round(bw * scale)));
    const height = Math.max(MIN_PIP_EDGE, Math.min(boxH, Math.round(bh * scale)));
    return { width, height };
  }
  return { width: spec.maxW, height: spec.maxH };
}

export function resolveSwiftBuildInputs(swiftSourcePath) {
  if (!swiftSourcePath || !existsSync(swiftSourcePath)) return [];
  try {
    const st = statSync(swiftSourcePath);
    if (st.isDirectory()) {
      return readdirSync(swiftSourcePath)
        .filter((name) => name.endsWith('.swift'))
        .sort()
        .map((name) => join(swiftSourcePath, name));
    }
    return [swiftSourcePath];
  } catch {
    return [];
  }
}

export function prepareMacPipBuild({ dataDir, swiftSourcePath, platform }) {
  if (platform !== 'darwin') {
    return { done: { available: false, reason: 'macos_only', binaryPath: null } };
  }
  const sourceFiles = resolveSwiftBuildInputs(swiftSourcePath);
  if (sourceFiles.length === 0) {
    return { done: { available: false, reason: 'source_missing', binaryPath: null } };
  }

  const binDir = join(dataDir, 'bin');
  const binPath = join(binDir, 'agy-pip-helper');
  const hashPath = join(binDir, 'agy-pip-helper.sha256');
  const hash = createHash('sha256');
  for (const filePath of sourceFiles) {
    hash.update(basename(filePath));
    hash.update('\0');
    hash.update(readFileSync(filePath));
    hash.update('\0');
  }
  const sourceHash = hash.digest('hex').slice(0, 16);
  const existingHash = existsSync(hashPath) ? readFileSync(hashPath, 'utf8').trim() : '';

  if (existsSync(binPath) && existingHash === sourceHash) {
    return { done: { available: true, binaryPath: binPath, compiled: false } };
  }

  mkdirSync(binDir, { recursive: true });
  const tmpBinPath = `${binPath}.${process.pid}.${Date.now()}.tmp`;
  const sckFlags = [
    '-O',
    '-framework', 'Cocoa',
    '-framework', 'WebKit',
    '-framework', 'ScreenCaptureKit',
    '-framework', 'AVFoundation',
    '-framework', 'CoreImage',
    '-framework', 'CoreMedia',
    '-framework', 'CoreVideo',
    '-framework', 'IOSurface',
    ...sourceFiles,
    '-o', tmpBinPath,
  ];
  const baseFlags = ['-O', '-framework', 'Cocoa', '-framework', 'WebKit', ...sourceFiles, '-o', tmpBinPath];
  const commitBuilt = () => {
    if (existsSync(tmpBinPath)) {
      renameSync(tmpBinPath, binPath);
    }
    writeFileSync(hashPath, `${sourceHash}\n`, 'utf8');
    return { available: true, binaryPath: binPath, compiled: true };
  };
  return { tmpBinPath, sckFlags, baseFlags, commitBuilt };
}

export function ensureMacPipBinary({
  dataDir = resolvePluginDataDir(),
  swiftSourcePath = SWIFT_SOURCE_PATH,
  platform = process.platform,
  execSyncFn = execFileSync,
} = {}) {
  const plan = prepareMacPipBuild({ dataDir, swiftSourcePath, platform });
  if (plan.done) return plan.done;
  const { tmpBinPath, sckFlags, baseFlags, commitBuilt } = plan;
  try {
    execSyncFn('swiftc', sckFlags, { timeout: 45_000, stdio: ['ignore', 'pipe', 'pipe'] });
    return commitBuilt();
  } catch (sckErr) {
    rmSync(tmpBinPath, { force: true });
    try {
      execSyncFn('swiftc', baseFlags, { timeout: 45_000, stdio: ['ignore', 'pipe', 'pipe'] });
      return commitBuilt();
    } catch (err) {
      rmSync(tmpBinPath, { force: true });
      return {
        available: false,
        reason: `swiftc_failed: ${err?.stderr ? String(err.stderr).slice(0, 200) : err.message || sckErr.message}`,
        binaryPath: null,
      };
    }
  }
}

export async function ensureMacPipBinaryAsync({
  dataDir = resolvePluginDataDir(),
  swiftSourcePath = SWIFT_SOURCE_PATH,
  platform = process.platform,
  execAsyncFn = execFileAsync,
} = {}) {
  const plan = prepareMacPipBuild({ dataDir, swiftSourcePath, platform });
  if (plan.done) return plan.done;
  const { tmpBinPath, sckFlags, baseFlags, commitBuilt } = plan;
  try {
    await execAsyncFn('swiftc', sckFlags, { timeout: 45_000 });
    return commitBuilt();
  } catch (sckErr) {
    rmSync(tmpBinPath, { force: true });
    try {
      await execAsyncFn('swiftc', baseFlags, { timeout: 45_000 });
      return commitBuilt();
    } catch (err) {
      rmSync(tmpBinPath, { force: true });
      return {
        available: false,
        reason: `swiftc_failed: ${err?.stderr ? String(err.stderr).slice(0, 200) : err.message || sckErr.message}`,
        binaryPath: null,
      };
    }
  }
}

export function createMacHelperBinaryController({
  platform = process.platform,
  dataDir = resolvePluginDataDir(),
  ensureBinary = ensureMacPipBinary,
  isDestroyed = () => false,
  isHelperAlive = () => false,
  execFileAsyncFn = execFileAsync,
  execFileSyncFn = execFileSync,
} = {}) {
  let helperBin = null;
  let compileError = '';
  let nativeScreenCaptureAccess = null;
  let prewarmPromise = null;
  let probePromise = null;

  function ensureBinarySync() {
    if (helperBin) {
      return { available: true, binaryPath: helperBin };
    }
    const built = ensureBinary({ dataDir, platform });
    if (!built.available) {
      compileError = built.reason || 'pip_helper_unavailable';
      return built;
    }
    helperBin = built.binaryPath;
    compileError = '';
    return built;
  }

  async function prewarmBinaryAsync() {
    if (isDestroyed() || platform !== 'darwin' || helperBin) {
      return { available: Boolean(helperBin), binaryPath: helperBin };
    }
    if (prewarmPromise) return prewarmPromise;
    prewarmPromise = (async () => {
      const built =
        ensureBinary === ensureMacPipBinary
          ? await ensureMacPipBinaryAsync({ dataDir, platform })
          : ensureBinary({ dataDir, platform });
      if (isDestroyed()) return built;
      if (built.available) {
        helperBin = built.binaryPath;
        compileError = '';
      } else {
        compileError = built.reason || 'pip_helper_unavailable';
      }
      return built;
    })().finally(() => {
      prewarmPromise = null;
    });
    return prewarmPromise;
  }

  async function probeNativeScreenCaptureAccessAsync({ force = false } = {}) {
    if (isDestroyed() || platform !== 'darwin') {
      return nativeScreenCaptureAccess;
    }
    // Re-probe if forced, unknown, or previously denied while helper is idle (so newly granted TCC updates cleanly).
    const shouldSkip =
      !force &&
      (nativeScreenCaptureAccess === true ||
        (nativeScreenCaptureAccess === false && isHelperAlive()));
    if (shouldSkip) {
      return nativeScreenCaptureAccess;
    }
    if (probePromise) return probePromise;
    probePromise = (async () => {
      try {
        const built = await prewarmBinaryAsync();
        if (!built?.available || !helperBin || isDestroyed()) {
          return nativeScreenCaptureAccess;
        }
        const { stdout } = await execFileAsyncFn(helperBin, ['--check-screen-access'], {
          encoding: 'utf8',
          timeout: 2_500,
        });
        const parsed = JSON.parse(String(stdout || '{}').trim() || '{}');
        if (typeof parsed.nativeScreenCaptureAccess === 'boolean') {
          nativeScreenCaptureAccess = parsed.nativeScreenCaptureAccess;
        }
      } catch {
        // Non-fatal; helper runtime events will still report access when spawned.
      }
      return nativeScreenCaptureAccess;
    })().finally(() => {
      probePromise = null;
    });
    return probePromise;
  }

  function probeNativeScreenCaptureAccess({ force = false } = {}) {
    if (isDestroyed() || platform !== 'darwin') {
      return nativeScreenCaptureAccess;
    }
    if (!force && typeof nativeScreenCaptureAccess === 'boolean') {
      return nativeScreenCaptureAccess;
    }
    try {
      if (!helperBin) {
        const built = ensureBinarySync();
        if (!built.available) {
          return nativeScreenCaptureAccess;
        }
      }
      const out = execFileSyncFn(helperBin, ['--check-screen-access'], {
        encoding: 'utf8',
        timeout: 2_500,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      const parsed = JSON.parse(out || '{}');
      if (typeof parsed.nativeScreenCaptureAccess === 'boolean') {
        nativeScreenCaptureAccess = parsed.nativeScreenCaptureAccess;
      }
    } catch {
      // Non-fatal; helper runtime events will still report access when spawned.
    }
    return nativeScreenCaptureAccess;
  }

  return {
    getHelperBin: () => helperBin,
    getCompileError: () => compileError,
    setCompileError: (err) => {
      compileError = String(err || '');
    },
    getNativeScreenCaptureAccess: () => nativeScreenCaptureAccess,
    setNativeScreenCaptureAccess: (val) => {
      nativeScreenCaptureAccess = val;
    },
    getPrewarmPromise: () => prewarmPromise,
    ensureBinarySync,
    prewarmBinaryAsync,
    probeNativeScreenCaptureAccessAsync,
    probeNativeScreenCaptureAccess,
  };
}

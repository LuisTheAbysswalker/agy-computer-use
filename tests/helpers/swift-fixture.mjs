// Shared SHA-256 cached Swift helper source reader & compiler for test suites.
// Supports both single-file `src/pip/macos-pip.swift` and multi-file `src/pip/swift/*.swift` layouts.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(__dirname, '..', '..');

const CACHE_ROOT = join(tmpdir(), 'agy-cu-swift-test-cache');
const SWIFT_FRAMEWORKS = [
  '-framework', 'Cocoa',
  '-framework', 'WebKit',
  '-framework', 'ScreenCaptureKit',
  '-framework', 'CoreMedia',
  '-framework', 'CoreVideo',
  '-framework', 'IOSurface',
  '-framework', 'AVFoundation',
  '-framework', 'CoreImage',
  '-framework', 'VideoToolbox',
];

export function resolveSwiftSourceFiles(repoRoot = REPO_ROOT) {
  const splitDir = join(repoRoot, 'src', 'pip', 'swift');
  if (existsSync(splitDir)) {
    const files = readdirSync(splitDir)
      .filter((name) => name.endsWith('.swift'))
      .sort()
      .map((name) => join(splitDir, name));
    if (files.length > 0) return files;
  }
  return [join(repoRoot, 'src', 'pip', 'macos-pip.swift')];
}

export function readAllSwiftSource(repoRoot = REPO_ROOT) {
  const files = resolveSwiftSourceFiles(repoRoot);
  return files.map((filePath) => readFileSync(filePath, 'utf8')).join('\n');
}

function sleepSync(ms) {
  const buf = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(buf, 0, 0, ms);
}

/**
 * Compile the macOS Swift PiP helper once per SHA-256 content hash across parallel test workers.
 * Returns the path to the cached compiled executable.
 */
export function ensureCompiledPipHelper({
  repoRoot = REPO_ROOT,
  optFlag = '-O',
  warningsAsErrors = true,
  timeoutMs = 60_000,
} = {}) {
  const files = resolveSwiftSourceFiles(repoRoot);
  const hash = createHash('sha256');
  hash.update(`swift-fixture:v1:${optFlag}:${warningsAsErrors ? 'werr' : 'w'}:`);
  for (const filePath of files) {
    hash.update(filePath);
    hash.update('\0');
    hash.update(readFileSync(filePath));
    hash.update('\0');
  }
  const digest = hash.digest('hex').slice(0, 20);
  mkdirSync(CACHE_ROOT, { recursive: true });

  const outBin = join(CACHE_ROOT, `agy-pip-helper-${digest}`);
  if (existsSync(outBin)) {
    return outBin;
  }

  const lockPath = `${outBin}.lock`;
  const deadline = Date.now() + timeoutMs;
  let lockFd = null;

  while (lockFd === null) {
    if (existsSync(outBin)) return outBin;
    try {
      lockFd = openSync(lockPath, 'wx');
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      // Clear stale lock left behind by a crashed test worker (>90s old).
      try {
        const st = statSync(lockPath);
        if (Date.now() - st.mtimeMs > 90_000) {
          unlinkSync(lockPath);
          continue;
        }
      } catch {
        // Lock disappeared; retry immediately.
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for Swift test compile lock: ${lockPath}`);
      }
      sleepSync(80);
    }
  }

  const tmpBin = `${outBin}.tmp.${process.pid}`;
  try {
    if (existsSync(outBin)) return outBin;
    const args = [optFlag];
    if (warningsAsErrors) args.push('-warnings-as-errors');
    args.push(...SWIFT_FRAMEWORKS, ...files, '-o', tmpBin);
    execFileSync('swiftc', args, { timeout: timeoutMs, stdio: ['ignore', 'pipe', 'pipe'] });
    renameSync(tmpBin, outBin);
    return outBin;
  } finally {
    try {
      if (existsSync(tmpBin)) rmSync(tmpBin, { force: true });
    } catch {
      // Ignore cleanup error.
    }
    try {
      closeSync(lockFd);
    } catch {
      // Ignore close error.
    }
    try {
      unlinkSync(lockPath);
    } catch {
      // Ignore lock removal error.
    }
  }
}

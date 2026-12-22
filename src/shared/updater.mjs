// Self-update checker and safe updater for AGY Computer Use (`src/shared/updater.mjs`).
// Supports both git-cloned installs (clean fast-forward pull) and tarball/AGY-Market installs
// (HTTPS tarball download + manifest validation + atomic copy preserving receipts & user data).

import { execFile } from 'node:child_process';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { PLUGIN_ID } from './constants.mjs';

const execFileAsyncDefault = promisify(execFile);

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = resolve(__dirname, '..', '..');

const DEFAULT_OWNER = 'LuisTheAbysswalker';
const DEFAULT_REPO = 'agy-computer-use';
const DEFAULT_BRANCH = 'main';
const CHECK_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_TARBALL_BYTES = 24 * 1024 * 1024;
const ALLOWED_GITHUB_HOSTS = new Set([
  'raw.githubusercontent.com',
  'api.github.com',
  'github.com',
  'codeload.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);
const PRESERVE_LOCAL_FILES = new Set([
  '.git',
  'node_modules',
  '.agents',
  '.agy-market-receipt.json',
  '.agy-install.json',
]);

async function readBoundedResponseBuffer(res, maxBytes) {
  const contentLenHeader = res.headers?.get?.('content-length');
  if (contentLenHeader !== null && contentLenHeader !== undefined && contentLenHeader !== '') {
    const declared = Number(contentLenHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      try {
        await res.body?.cancel?.();
      } catch {
        // Ignore stream cancellation errors.
      }
      throw new Error(`Invalid update archive size (${declared} bytes exceeds ${maxBytes} limit)`);
    }
  }

  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            // Ignore stream cancellation errors.
          }
          throw new Error(`Invalid update archive size (${total} bytes exceeds ${maxBytes} limit)`);
        }
        chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // Ignore lock release errors.
      }
    }
    return Buffer.concat(chunks, total);
  }

  if (res.body && typeof res.body[Symbol.asyncIterator] === 'function') {
    const chunks = [];
    let total = 0;
    for await (const chunk of res.body) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        throw new Error(`Invalid update archive size (${total} bytes exceeds ${maxBytes} limit)`);
      }
      chunks.push(buf);
    }
    return Buffer.concat(chunks, total);
  }

  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) {
    throw new Error(`Invalid update archive size (${buf.length} bytes exceeds ${maxBytes} limit)`);
  }
  return buf;
}

function createSymlinkError(entryPath) {
  const err = new Error(`Update archive contains disallowed symbolic link: ${entryPath}`);
  err.code = 'SYMLINK_REJECTED';
  return err;
}

function safeLstat(targetPath) {
  try {
    return lstatSync(targetPath);
  } catch {
    return null;
  }
}

function assertNoSymlinks(srcDir, isRoot = false) {
  const rootStat = lstatSync(srcDir);
  if (rootStat.isSymbolicLink()) {
    throw createSymlinkError(srcDir);
  }
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    if (isRoot && PRESERVE_LOCAL_FILES.has(entry.name)) continue;
    const srcPath = join(srcDir, entry.name);
    const st = lstatSync(srcPath);
    if (entry.isSymbolicLink() || st.isSymbolicLink()) {
      throw createSymlinkError(entry.name);
    }
    if (st.isDirectory()) {
      assertNoSymlinks(srcPath, false);
    }
  }
}

function syncExtractedTree(srcDir, destDir, isRoot = false) {
  mkdirSync(destDir, { recursive: true });
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    if (isRoot && PRESERVE_LOCAL_FILES.has(entry.name)) continue;
    const srcPath = join(srcDir, entry.name);
    const destPath = join(destDir, entry.name);
    const srcStat = lstatSync(srcPath);
    if (entry.isSymbolicLink() || srcStat.isSymbolicLink()) {
      throw createSymlinkError(entry.name);
    }
    const destStat = safeLstat(destPath);
    if (srcStat.isDirectory()) {
      if (destStat && (!destStat.isDirectory() || destStat.isSymbolicLink())) {
        rmSync(destPath, { recursive: true, force: true });
      }
      syncExtractedTree(srcPath, destPath, false);
    } else {
      if (destStat && (destStat.isDirectory() || destStat.isSymbolicLink())) {
        rmSync(destPath, { recursive: true, force: true });
      }
      cpSync(srcPath, destPath, { force: true });
    }
  }
}

function pruneObsoleteEntries(destDir, srcDir, isRoot = false) {
  const srcNames = new Set(readdirSync(srcDir));
  for (const entry of readdirSync(destDir, { withFileTypes: true })) {
    if (isRoot && PRESERVE_LOCAL_FILES.has(entry.name)) continue;
    const destPath = join(destDir, entry.name);
    const srcPath = join(srcDir, entry.name);
    if (!srcNames.has(entry.name)) {
      rmSync(destPath, { recursive: true, force: true });
      continue;
    }
    if (entry.isDirectory()) {
      let srcStat;
      try {
        srcStat = lstatSync(srcPath);
      } catch {
        continue;
      }
      if (srcStat.isDirectory()) {
        pruneObsoleteEntries(destPath, srcPath, false);
      }
    }
  }
}

export function parseSemver(raw) {
  const clean = String(raw || '').trim().replace(/^v/i, '');
  const m = clean.match(/^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/);
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), raw: `${m[1]}.${m[2]}.${m[3]}` };
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
  return 0;
}

export function isSameMajorVersion(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return false;
  return pa.major === pb.major;
}

export function parseGithubRepo(repoUrl) {
  const raw = String(repoUrl || '').trim();
  const m = raw.match(/github\.com[:/]([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+?)(?:\.git|\/|$)/i);
  if (m) return { owner: m[1], repo: m[2] };
  return { owner: DEFAULT_OWNER, repo: DEFAULT_REPO };
}

function assertAllowedGithubUrl(rawUrl) {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' || !ALLOWED_GITHUB_HOSTS.has(parsed.hostname) || parsed.username || parsed.password) {
    throw new Error(`Disallowed update URL host: ${parsed.hostname}`);
  }
  return parsed.toString();
}

async function assertSafeResponseUrl(res) {
  const finalUrl = typeof res?.url === 'string' ? res.url.trim() : '';
  if (!finalUrl) return;
  try {
    assertAllowedGithubUrl(finalUrl);
  } catch (err) {
    try {
      await res.body?.cancel?.();
    } catch {
      // Ignore stream cancellation errors.
    }
    err.code = 'DISALLOWED_REDIRECT';
    throw err;
  }
}

function readLocalPackage(repoRoot) {
  const pkgPath = join(repoRoot, 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const version = typeof pkg.version === 'string' && pkg.version.trim() ? pkg.version.trim() : '0.0.0';
  const repoUrl = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url || '';
  const { owner, repo } = parseGithubRepo(repoUrl);
  return { version, owner, repo };
}

function resolveRealRoot(repoRoot) {
  try {
    return realpathSync(repoRoot);
  } catch {
    return resolve(repoRoot);
  }
}

export function detectInstallMode(repoRoot = DEFAULT_REPO_ROOT) {
  const realRoot = resolveRealRoot(repoRoot);
  return existsSync(join(realRoot, '.git')) ? 'git' : 'tarball';
}

async function inspectGitState(realRoot, runCmd) {
  try {
    const [sha, porcelain, branch] = await Promise.all([
      runCmd('git', ['rev-parse', '--short', 'HEAD'], { cwd: realRoot, timeout: 5_000 }),
      runCmd('git', ['status', '--porcelain'], { cwd: realRoot, timeout: 5_000 }),
      runCmd('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: realRoot, timeout: 5_000 }),
    ]);
    return {
      available: true,
      localSha: sha.trim(),
      branch: branch.trim(),
      dirtyWorkingTree: porcelain.trim().length > 0,
    };
  } catch {
    // Fail closed: if git status cannot be verified (timeout / broken repo / missing git),
    // treat working tree as dirty so automatic fast-forward merge never proceeds blindly.
    return { available: false, localSha: '', branch: '', dirtyWorkingTree: true };
  }
}

export function createPluginUpdater({
  repoRoot = DEFAULT_REPO_ROOT,
  branch = DEFAULT_BRANCH,
  maxTarballBytes = MAX_TARBALL_BYTES,
  fetchFn = globalThis.fetch,
  execFileFn = null,
  execFileSyncFn = null,
  nowFn = () => Date.now(),
} = {}) {
  const safeMaxTarballBytes =
    Number.isFinite(Number(maxTarballBytes)) && Number(maxTarballBytes) > 0
      ? Number(maxTarballBytes)
      : MAX_TARBALL_BYTES;
  let cachedCheck = null;
  let checkInFlight = null;
  let updateInFlight = false;

  async function runCmd(cmd, args, { cwd, timeout = 15_000 } = {}) {
    if (typeof execFileSyncFn === 'function') {
      return String(
        execFileSyncFn(cmd, args, {
          cwd,
          timeout,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        }) ?? '',
      );
    }
    const runner = typeof execFileFn === 'function' ? execFileFn : execFileAsyncDefault;
    const res = await runner(cmd, args, {
      cwd,
      timeout,
      encoding: 'utf8',
      windowsHide: true,
    });
    if (typeof res === 'string') return res;
    return String(res?.stdout ?? '');
  }

  async function checkForUpdate({ force = false } = {}) {
    const now = nowFn();
    const realRoot = resolveRealRoot(repoRoot);
    const local = readLocalPackage(realRoot);
    const installMode = detectInstallMode(realRoot);

    if (
      !force &&
      cachedCheck &&
      cachedCheck.currentVersion === local.version &&
      now - cachedCheck.checkedAt < CHECK_CACHE_TTL_MS
    ) {
      return { ...cachedCheck, cached: true };
    }

    if (!force && checkInFlight) {
      const shared = await checkInFlight;
      return { ...shared };
    }

    const req = (async () => {
      const rawPkgUrl = assertAllowedGithubUrl(
        `https://raw.githubusercontent.com/${local.owner}/${local.repo}/${branch}/package.json`,
      );
      const pkgRes = await fetchFn(rawPkgUrl, {
        headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
        signal: AbortSignal.timeout(8_000),
      });
      await assertSafeResponseUrl(pkgRes);
      if (!pkgRes.ok) {
        throw new Error(`Failed to fetch remote version (HTTP ${pkgRes.status})`);
      }
      const remotePkg = await pkgRes.json();
      const latestVersion = parseSemver(remotePkg?.version)?.raw;
      if (!latestVersion) {
        throw new Error('Remote package.json does not contain a valid SemVer version');
      }

      const hasUpdate = compareSemver(latestVersion, local.version) > 0;

      // Best-effort commit metadata from GitHub API only when an update is actually available
      // (avoids burning unauthenticated GitHub API rate-limits on up-to-date checks).
      let commitSha = '';
      let commitMessage = '';
      let publishedAt = '';
      if (hasUpdate) {
        try {
          const apiUrl = assertAllowedGithubUrl(
            `https://api.github.com/repos/${local.owner}/${local.repo}/commits/${branch}`,
          );
          const apiRes = await fetchFn(apiUrl, {
            headers: {
              Accept: 'application/vnd.github+json',
              'User-Agent': `${PLUGIN_ID}/${local.version}`,
            },
            signal: AbortSignal.timeout(5_000),
          });
          await assertSafeResponseUrl(apiRes);
          if (apiRes.ok) {
            const commitData = await apiRes.json();
            commitSha = String(commitData?.sha || '').slice(0, 7);
            commitMessage = String(commitData?.commit?.message || '').split('\n')[0].trim().slice(0, 140);
            publishedAt = String(commitData?.commit?.committer?.date || '');
          }
        } catch {
          // Non-fatal metadata enrichment.
        }
      }

      const gitInfo = installMode === 'git' ? await inspectGitState(realRoot, runCmd) : null;
      const result = {
        currentVersion: local.version,
        latestVersion,
        hasUpdate,
        installMode,
        gitStateAvailable: installMode === 'git' ? Boolean(gitInfo?.available) : true,
        dirtyWorkingTree: installMode === 'git' ? !gitInfo?.available || Boolean(gitInfo?.dirtyWorkingTree) : false,
        localSha: gitInfo?.localSha || '',
        localBranch: gitInfo?.branch || '',
        commitSha,
        commitMessage,
        publishedAt,
        repoUrl: `https://github.com/${local.owner}/${local.repo}`,
        commitsUrl: `https://github.com/${local.owner}/${local.repo}/commits/${branch}`,
        checkedAt: now,
        cached: false,
      };

      cachedCheck = result;
      return result;
    })().finally(() => {
      if (checkInFlight === req) {
        checkInFlight = null;
      }
    });

    checkInFlight = req;
    const res = await req;
    return { ...res };
  }

  async function applyTarballUpdate(realRoot, local) {
    const tarballUrl = assertAllowedGithubUrl(
      `https://codeload.github.com/${local.owner}/${local.repo}/tar.gz/refs/heads/${branch}`,
    );
    const res = await fetchFn(tarballUrl, {
      headers: { 'User-Agent': `${PLUGIN_ID}/${local.version}` },
      signal: AbortSignal.timeout(30_000),
    });
    await assertSafeResponseUrl(res);
    if (!res.ok) {
      throw new Error(`Failed to download update archive (HTTP ${res.status})`);
    }
    const buf = await readBoundedResponseBuffer(res, safeMaxTarballBytes);
    if (buf.length === 0) {
      throw new Error('Invalid update archive size (0 bytes)');
    }

    const stageDir = mkdtempSync(join(tmpdir(), 'agy-cu-update-'));
    try {
      const archivePath = join(stageDir, 'release.tar.gz');
      const extractDir = join(stageDir, 'extract');
      mkdirSync(extractDir, { recursive: true });
      writeFileSync(archivePath, buf);

      await runCmd('tar', ['-xzf', archivePath, '-C', extractDir], {
        timeout: 20_000,
      });

      const topDirs = readdirSync(extractDir, { withFileTypes: true }).filter((d) => d.isDirectory());
      if (topDirs.length !== 1) {
        throw new Error('Unexpected archive directory layout');
      }
      const extractedRoot = join(extractDir, topDirs[0].name);

      // Verify manifest identity and SemVer before touching installed files.
      const manifestPath = join(extractedRoot, 'plugin.json');
      const pkgPath = join(extractedRoot, 'package.json');
      if (!existsSync(manifestPath) || !existsSync(pkgPath)) {
        throw new Error('Downloaded archive is missing plugin.json or package.json');
      }
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
      if (manifest?.name !== PLUGIN_ID || !parseSemver(pkg?.version)) {
        throw new Error('Downloaded archive failed plugin identity verification');
      }

      // Fail closed on any symbolic links anywhere inside extracted archive before mutating realRoot.
      assertNoSymlinks(extractedRoot, true);
      syncExtractedTree(extractedRoot, realRoot, true);
      pruneObsoleteEntries(realRoot, extractedRoot, true);

      // Keep optional AGY Market receipt version in sync when present.
      const receiptPath = join(realRoot, '.agy-market-receipt.json');
      if (existsSync(receiptPath)) {
        try {
          const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
          if (receipt && typeof receipt === 'object') {
            receipt.version = pkg.version;
            receipt.updatedAt = new Date().toISOString();
            writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
          }
        } catch {
          // Non-fatal receipt update.
        }
      }

      return pkg.version;
    } finally {
      rmSync(stageDir, { recursive: true, force: true });
    }
  }

  async function applyUpdate() {
    if (updateInFlight) {
      throw new Error('An update is already in progress');
    }
    updateInFlight = true;
    try {
      const check = await checkForUpdate({ force: true });
      const realRoot = resolveRealRoot(repoRoot);
      const local = readLocalPackage(realRoot);

      if (!check.hasUpdate) {
        return {
          updated: false,
          alreadyLatest: true,
          previousVersion: check.currentVersion,
          newVersion: check.currentVersion,
          installMode: check.installMode,
        };
      }

      if (check.installMode === 'git') {
        if (check.gitStateAvailable === false) {
          const err = new Error(
            'Unable to verify local git working tree status; refusing automatic git update',
          );
          err.code = 'GIT_STATE_UNAVAILABLE';
          throw err;
        }
        if (check.dirtyWorkingTree) {
          const err = new Error(
            'Local plugin directory has uncommitted changes; commit or stash them before auto-updating',
          );
          err.code = 'DIRTY_WORKTREE';
          throw err;
        }
        if (!check.localBranch || check.localBranch !== branch) {
          const err = new Error(
            `Local git checkout is on branch "${check.localBranch || 'detached'}" instead of "${branch}"; refusing automatic git update`,
          );
          err.code = 'BRANCH_MISMATCH';
          throw err;
        }
        await runCmd('git', ['fetch', 'origin', branch], {
          cwd: realRoot,
          timeout: 25_000,
        });
        await runCmd('git', ['merge', '--ff-only', `origin/${branch}`], {
          cwd: realRoot,
          timeout: 15_000,
        });
        const after = readLocalPackage(realRoot);
        cachedCheck = null;
        return {
          updated: true,
          alreadyLatest: false,
          previousVersion: check.currentVersion,
          newVersion: after.version,
          installMode: 'git',
          commitSha: check.commitSha,
        };
      }

      const newVersion = await applyTarballUpdate(realRoot, local);
      cachedCheck = null;
      return {
        updated: true,
        alreadyLatest: false,
        previousVersion: check.currentVersion,
        newVersion,
        installMode: 'tarball',
        commitSha: check.commitSha,
      };
    } finally {
      updateInFlight = false;
    }
  }

  return {
    checkForUpdate,
    applyUpdate,
  };
}

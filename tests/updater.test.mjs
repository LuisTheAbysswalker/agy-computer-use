import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHostSidebarInjector } from '../src/cdp/injector.mjs';
import { createSettingsStore } from '../src/shared/settings.mjs';
import { compareSemver, createPluginUpdater, parseGithubRepo } from '../src/shared/updater.mjs';
import { createLivePaneServer } from '../src/sidecar/server.mjs';

function makeTempDir(prefix = 'agy-cu-upd-test-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

test('compareSemver and parseGithubRepo handle edge cases cleanly', () => {
  assert.equal(compareSemver('0.1.2', '0.1.1'), 1);
  assert.equal(compareSemver('v1.0.0', '0.9.9'), 1);
  assert.equal(compareSemver('0.1.2', '0.1.2'), 0);
  assert.equal(compareSemver('0.1.1', '0.1.2'), -1);
  assert.equal(compareSemver('invalid', '0.1.2'), 0);

  assert.deepEqual(
    parseGithubRepo('git+https://github.com/LuisTheAbysswalker/agy-computer-use.git'),
    { owner: 'LuisTheAbysswalker', repo: 'agy-computer-use' },
  );
  assert.deepEqual(
    parseGithubRepo('git@github.com:ExampleOrg/custom-fork.git'),
    { owner: 'ExampleOrg', repo: 'custom-fork' },
  );
});

test('createPluginUpdater checks updates, caches 10m, degrades on API 403, and protects dirty git trees', async () => {
  const dir = makeTempDir();
  try {
    mkdirSync(join(dir, '.git'), { recursive: true });
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'agy-computer-use', version: '0.1.2', repository: { url: 'https://github.com/LuisTheAbysswalker/agy-computer-use.git' } }),
    );

    let fetchCount = 0;
    let dirty = true;
    const gitCalls = [];
    const updater = createPluginUpdater({
      repoRoot: dir,
      fetchFn: async (url) => {
        fetchCount += 1;
        if (url.includes('raw.githubusercontent.com')) {
          return { ok: true, status: 200, json: async () => ({ version: '0.1.3' }) };
        }
        // Simulate GitHub API 403 rate limit — check must still succeed!
        return { ok: false, status: 403, json: async () => ({ message: 'rate limit' }) };
      },
      execFileSyncFn: (cmd, args) => {
        gitCalls.push([cmd, ...args]);
        if (args[0] === 'rev-parse' && args[1] === '--short') return 'abc1234\n';
        if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return 'main\n';
        if (args[0] === 'status') return dirty ? ' M src/pip/manager.mjs\n' : '';
        if (args[0] === 'merge') {
          writeFileSync(
            join(dir, 'package.json'),
            JSON.stringify({ name: 'agy-computer-use', version: '0.1.3', repository: { url: 'https://github.com/LuisTheAbysswalker/agy-computer-use.git' } }),
          );
          return 'Updating abc1234..def5678\n';
        }
        return '';
      },
    });

    const first = await updater.checkForUpdate();
    assert.equal(first.currentVersion, '0.1.2');
    assert.equal(first.latestVersion, '0.1.3');
    assert.equal(first.hasUpdate, true);
    assert.equal(first.installMode, 'git');
    assert.equal(first.dirtyWorkingTree, true);
    assert.equal(first.cached, false);

    // Cached check skips extra network fetches
    const callsAfterFirst = fetchCount;
    const cached = await updater.checkForUpdate();
    assert.equal(cached.cached, true);
    assert.equal(fetchCount, callsAfterFirst);

    // Dirty working tree MUST fail closed on applyUpdate
    await assert.rejects(() => updater.applyUpdate(), (err) => err.code === 'DIRTY_WORKTREE');

    // Clean working tree performs fetch + fast-forward merge only
    dirty = false;
    const applied = await updater.applyUpdate();
    assert.equal(applied.updated, true);
    assert.equal(applied.previousVersion, '0.1.2');
    assert.equal(applied.newVersion, '0.1.3');
    assert.equal(applied.installMode, 'git');
    assert.ok(gitCalls.some((c) => c[1] === 'merge' && c[2] === '--ff-only'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createPluginUpdater applies verified tarball update preserving receipts and rejects mismatched plugin manifests', async () => {
  const dir = makeTempDir();
  try {
    const installDir = join(dir, 'installed');
    const stageGood = join(dir, 'stage-good', 'agy-computer-use-main');
    const stageBad = join(dir, 'stage-bad', 'evil-plugin-main');
    mkdirSync(installDir, { recursive: true });
    mkdirSync(stageGood, { recursive: true });
    mkdirSync(stageBad, { recursive: true });

    writeFileSync(join(installDir, 'package.json'), JSON.stringify({ name: 'agy-computer-use', version: '0.1.2' }));
    writeFileSync(join(installDir, 'plugin.json'), JSON.stringify({ name: 'agy-computer-use', version: '0.1.2' }));
    writeFileSync(join(installDir, '.agy-market-receipt.json'), JSON.stringify({ id: 'agy-computer-use', version: '0.1.2' }));

    writeFileSync(join(stageGood, 'package.json'), JSON.stringify({ name: 'agy-computer-use', version: '0.1.4' }));
    writeFileSync(join(stageGood, 'plugin.json'), JSON.stringify({ name: 'agy-computer-use', version: '0.1.4' }));
    writeFileSync(join(stageGood, 'README.md'), 'Updated v0.1.4\n');

    writeFileSync(join(stageBad, 'package.json'), JSON.stringify({ name: 'wrong-plugin', version: '0.1.4' }));
    writeFileSync(join(stageBad, 'plugin.json'), JSON.stringify({ name: 'wrong-plugin', version: '0.1.4' }));

    const goodTar = join(dir, 'good.tar.gz');
    const badTar = join(dir, 'bad.tar.gz');
    execFileSync('tar', ['-czf', goodTar, '-C', join(dir, 'stage-good'), 'agy-computer-use-main']);
    execFileSync('tar', ['-czf', badTar, '-C', join(dir, 'stage-bad'), 'evil-plugin-main']);

    let serveBad = true;
    const updater = createPluginUpdater({
      repoRoot: installDir,
      fetchFn: async (url) => {
        if (url.includes('raw.githubusercontent.com')) {
          return { ok: true, status: 200, json: async () => ({ version: '0.1.4' }) };
        }
        if (url.includes('codeload.github.com')) {
          const buf = readFileSync(serveBad ? badTar : goodTar);
          return { ok: true, status: 200, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });

    // Spoofed/wrong manifest fails closed without modifying installed version
    await assert.rejects(() => updater.applyUpdate(), /identity verification/i);
    assert.equal(JSON.parse(readFileSync(join(installDir, 'package.json'), 'utf8')).version, '0.1.2');

    // Valid archive updates cleanly & keeps .agy-market-receipt.json updated
    serveBad = false;
    const res = await updater.applyUpdate();
    assert.equal(res.updated, true);
    assert.equal(res.installMode, 'tarball');
    assert.equal(res.newVersion, '0.1.4');
    assert.equal(JSON.parse(readFileSync(join(installDir, 'package.json'), 'utf8')).version, '0.1.4');
    assert.equal(JSON.parse(readFileSync(join(installDir, '.agy-market-receipt.json'), 'utf8')).version, '0.1.4');
    assert.equal(readFileSync(join(installDir, 'README.md'), 'utf8'), 'Updated v0.1.4\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CDP reloadHostTargets invokes Page.reload and Sidecar /api/update/* enforces admin auth + auto-refresh', async () => {
  const dir = makeTempDir();
  let srv;
  try {
    const portFile = join(dir, 'DevToolsActivePort');
    writeFileSync(portFile, '9222\n/devtools/browser/test\n', 'utf8');
    const cdpCalls = [];
    const injector = createHostSidebarInjector({
      portFilePath: portFile,
      getServerInfo: () => ({ port: srv?.port || 55555, adminToken: 'adm-secret' }),
      fetchFn: async () => ({
        ok: true,
        json: async () => [
          { type: 'page', title: 'Antigravity', url: 'https://127.0.0.1:4444/c/demo-1', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/page/1' },
        ],
      }),
      connectFn: async () => ({
        send: async (method, params) => {
          cdpCalls.push({ method, params });
          return { result: { value: { status: 'mounted' } } };
        },
        close() {},
      }),
    });

    const reloadRes = await injector.reloadHostTargets();
    assert.equal(reloadRes.refreshed, true);
    assert.equal(reloadRes.reloadedCount, 1);
    assert.equal(cdpCalls[0].method, 'Page.reload');
    assert.equal(cdpCalls[0].params.ignoreCache, true);

    let onAppliedCalled = false;
    let onReloadCalled = false;
    let pipHiddenCalled = false;
    const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
    const fakeBridge = {
      getStatus: () => ({ binaryFound: true, binaryPath: '/fake/cua-driver', running: true }),
      listTools: async () => [],
      callTool: async () => ({ structuredContent: {} }),
      destroy: () => {},
    };

    srv = await createLivePaneServer({
      port: 0,
      adminToken: 'adm-secret',
      viewerToken: 'view-secret',
      env: { ANTIGRAVITY_SIDECAR_TOKEN: 'adm-secret' },
      bridge: fakeBridge,
      settingsStore,
      hostInjector: injector,
      pipManager: {
        hide: () => {
          pipHiddenCalled = true;
          return { hidden: true };
        },
        getStatus: () => ({ visible: false, activeRuns: [] }),
        destroy: () => {},
      },
      pluginUpdater: {
        checkForUpdate: async () => ({
          currentVersion: '0.1.3',
          latestVersion: '0.1.4',
          hasUpdate: true,
          installMode: 'git',
          dirtyWorkingTree: false,
        }),
        applyUpdate: async () => ({
          updated: true,
          alreadyLatest: false,
          previousVersion: '0.1.3',
          newVersion: '0.1.4',
          installMode: 'git',
        }),
      },
      onUpdateApplied: () => {
        onAppliedCalled = true;
      },
      onReloadRequested: () => {
        onReloadCalled = true;
      },
    });

    // Viewer token MUST be forbidden on /api/update/check and /api/update/apply
    const forbiddenCheck = await fetch(`${srv.origin}/api/update/check`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'view-secret', 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(forbiddenCheck.status, 403);

    // Admin token succeeds on check
    const checkRes = await fetch(`${srv.origin}/api/update/check`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-secret', 'Content-Type': 'application/json' },
      body: JSON.stringify({ force: true }),
    });
    assert.equal(checkRes.status, 200);
    const checkBody = await checkRes.json();
    assert.equal(checkBody.hasUpdate, true);
    assert.equal(checkBody.latestVersion, '0.1.4');

    // Admin token succeeds on apply + schedules CDP reload & Sidecar restart callback
    cdpCalls.length = 0;
    const applyRes = await fetch(`${srv.origin}/api/update/apply`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-secret', 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoRefresh: true }),
    });
    assert.equal(applyRes.status, 200);
    const applyBody = await applyRes.json();
    assert.equal(applyBody.updated, true);
    assert.equal(applyBody.autoRefreshScheduled, true);
    assert.equal(applyBody.hostReloadCapable, true);

    await new Promise((r) => setTimeout(r, 650));
    assert.ok(cdpCalls.some((c) => c.method === 'Page.reload'), 'Update apply must trigger CDP Page.reload on Antigravity');
    assert.equal(onAppliedCalled, true, 'Update apply must invoke onUpdateApplied callback');

    // Viewer token MUST be forbidden on /api/plugin/reload
    const forbiddenReload = await fetch(`${srv.origin}/api/plugin/reload`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'view-secret', 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(forbiddenReload.status, 403);

    // Admin token succeeds on /api/plugin/reload: hides PiP, reloads Antigravity via CDP, schedules Sidecar respawn
    cdpCalls.length = 0;
    const pluginReloadRes = await fetch(`${srv.origin}/api/plugin/reload`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'adm-secret', 'Content-Type': 'application/json' },
      body: JSON.stringify({ reloadHost: true }),
    });
    assert.equal(pluginReloadRes.status, 200);
    const pluginReloadBody = await pluginReloadRes.json();
    assert.equal(pluginReloadBody.reloading, true);
    assert.equal(pluginReloadBody.hostReloadCapable, true);
    assert.equal(pluginReloadBody.sidecarRestartScheduled, true);
    assert.equal(pipHiddenCalled, true, 'Manual reload must hide active PiP before respawn');

    await new Promise((r) => setTimeout(r, 550));
    assert.ok(cdpCalls.some((c) => c.method === 'Page.reload'), 'Manual reload must refresh Antigravity via CDP');
    assert.equal(onReloadCalled, true, 'Manual reload must invoke onReloadRequested callback');
  } finally {
    if (srv) await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

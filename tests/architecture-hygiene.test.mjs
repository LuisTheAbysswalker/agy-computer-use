import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import {
  cleanText,
  normalizeOnOff,
  normalizeTriState,
  parsePositiveInt,
  readNonEmptyString,
} from '../src/shared/parse-utils.mjs';
import { STATIC_ASSETS } from '../src/sidecar/static-routes.mjs';
import {
  listAllUiScripts,
  listAllUiStylesheets,
  parseHtmlScriptAssets,
  parseHtmlStylesheetAssets,
  readUiFile,
} from './helpers/ui-loader.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const SRC_DIR = join(REPO_ROOT, 'src');

function walkMjs(dir, out = []) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, ent.name);
    if (ent.isDirectory()) walkMjs(full, out);
    else if (ent.name.endsWith('.mjs')) out.push(full);
  }
  return out;
}

test('shared/parse-utils enforces strict positive int, text sanitization, and toggle normalization', () => {
  assert.equal(readNonEmptyString('  ok  '), 'ok');
  assert.equal(readNonEmptyString('   '), '');
  assert.equal(readNonEmptyString(null), '');

  assert.equal(parsePositiveInt(42), 42);
  assert.equal(parsePositiveInt('7'), 7);
  assert.equal(parsePositiveInt(0), null);
  assert.equal(parsePositiveInt(-3), null);
  assert.equal(parsePositiveInt(1.5), null);
  assert.equal(parsePositiveInt(true), null);
  assert.equal(parsePositiveInt(false), null);
  assert.equal(parsePositiveInt(''), null);
  assert.equal(parsePositiveInt(null), null);

  assert.equal(cleanText('hello\u0000world\u0007', 20), 'hello world');
  assert.equal(cleanText('abcdef', 3), 'abc');
  assert.equal(cleanText(123), '');

  assert.equal(normalizeTriState(true), 'on');
  assert.equal(normalizeTriState('off'), 'off');
  assert.equal(normalizeTriState('auto'), 'default');

  assert.equal(normalizeOnOff(false, 'on'), 'off');
  assert.equal(normalizeOnOff('unknown', 'off'), 'off');
  assert.equal(normalizeOnOff('true', 'off'), 'on');
});

test('backend ESM module graph is strictly acyclic and src/mcp never imports src/sidecar', () => {
  const files = walkMjs(SRC_DIR);
  const edges = new Map();
  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    const deps = [];
    for (const match of src.matchAll(/\b(?:import|export)\b[^'"]*?\bfrom\s*['"](\.[^'"]+)['"]/g)) {
      const target = resolve(dirname(file), match[1]);
      assert.ok(existsSync(target), `Missing relative import target ${match[1]} from ${file}`);
      deps.push(target);
      if (file.includes('/src/mcp/')) {
        assert.ok(!target.includes('/src/sidecar/'), `src/mcp module must never import src/sidecar: ${file} -> ${match[1]}`);
      }
    }
    edges.set(file, deps);
  }

  const visited = new Set();
  const stack = new Set();
  function dfs(node, trail) {
    if (stack.has(node)) {
      assert.fail(`Circular ESM import detected: ${[...trail, node].join(' -> ')}`);
    }
    if (visited.has(node)) return;
    visited.add(node);
    stack.add(node);
    for (const next of edges.get(node) || []) {
      dfs(next, [...trail, node]);
    }
    stack.delete(node);
  }
  for (const file of files) dfs(file, []);
});

test('HTML pages, STATIC_ASSETS, Viewer script isolation, and zero-ESM UI invariants stay synchronized', () => {
  const htmlPages = ['index.html', 'viewer.html', 'settings.html', 'pip.html'];
  for (const page of htmlPages) {
    const scripts = parseHtmlScriptAssets(page);
    const styles = parseHtmlStylesheetAssets(page);
    assert.ok(scripts.length >= 2, `${page} must declare UI scripts`);
    assert.ok(styles.includes('common.css'), `${page} must load shared common.css`);

    for (const name of [...scripts, ...styles]) {
      const route = `/assets/${name}`;
      const asset = STATIC_ASSETS.get(route);
      assert.ok(asset, `${page} references ${route}, which must be registered in STATIC_ASSETS`);
      assert.ok(existsSync(asset.path), `Registered asset ${route} missing on disk: ${asset.path}`);
    }
  }

  const viewerScripts = parseHtmlScriptAssets('viewer.html');
  for (const forbidden of ['app-macros.js', 'app-recordings.js', 'app-activity.js', 'app-windows.js', 'app-coop.js']) {
    assert.equal(viewerScripts.includes(forbidden), false, `viewer.html must NOT load admin script ${forbidden}`);
  }

  for (const jsFile of listAllUiScripts()) {
    const src = readUiFile(jsFile);
    assert.doesNotThrow(() => new vm.Script(src, { filename: jsFile }), `${jsFile} must parse as classic script`);
    assert.doesNotMatch(src, /^\s*(import|export)\s/m, `${jsFile} must remain zero-ESM classic IIFE`);
    assert.ok(STATIC_ASSETS.has(`/assets/${jsFile}`), `UI script ${jsFile} must be registered in STATIC_ASSETS`);
  }
  for (const cssFile of listAllUiStylesheets()) {
    assert.ok(STATIC_ASSETS.has(`/assets/${cssFile}`), `UI stylesheet ${cssFile} must be registered in STATIC_ASSETS`);
  }
});

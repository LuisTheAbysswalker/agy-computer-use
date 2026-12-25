// Shared zero-drift HTML script/asset loader for UI VM test suites (`tests/helpers/ui-loader.mjs`)

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(__dirname, '..', '..');
export const UI_DIR = join(REPO_ROOT, 'src', 'sidecar', 'ui');

export function readUiFile(name) {
  return readFileSync(join(UI_DIR, name), 'utf8');
}

export function listAllUiScripts() {
  return readdirSync(UI_DIR)
    .filter((name) => name.endsWith('.js'))
    .sort();
}

export function listAllUiStylesheets() {
  return readdirSync(UI_DIR)
    .filter((name) => name.endsWith('.css'))
    .sort();
}

/**
 * Extract ordered `<script ... src="/assets/...">` filenames from an HTML page.
 */
export function parseHtmlScriptAssets(htmlName) {
  const html = readUiFile(htmlName);
  const out = [];
  for (const match of html.matchAll(/<script\b[^>]*\bsrc="\/assets\/([^"]+\.js)"[^>]*>/gi)) {
    out.push(match[1]);
  }
  return out;
}

/**
 * Extract ordered `<link rel="stylesheet" href="/assets/...">` filenames from an HTML page.
 */
export function parseHtmlStylesheetAssets(htmlName) {
  const html = readUiFile(htmlName);
  const out = [];
  for (const match of html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*href="\/assets\/([^"]+\.css)"[^>]*>/gi)) {
    out.push(match[1]);
  }
  return out;
}

/**
 * Evaluate every script declared by `htmlName` in exact page load order inside `sandbox`.
 */
export function runPageScripts(htmlName, sandbox) {
  const scripts = parseHtmlScriptAssets(htmlName);
  for (const name of scripts) {
    vm.runInContext(readUiFile(name), sandbox, { filename: name });
  }
  return scripts;
}

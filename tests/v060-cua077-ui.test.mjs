import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { listAllUiScripts, runPageScripts } from './helpers/ui-loader.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const UI_DIR = path.join(ROOT, 'src', 'sidecar', 'ui');

function readUi(name) {
  return fs.readFileSync(path.join(UI_DIR, name), 'utf8');
}

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

function createFakeClassList(el) {
  const set = new Set();
  const sync = () => {
    el._className = [...set].join(' ');
  };
  return {
    add(...names) {
      for (const n of names) if (n) set.add(n);
      sync();
    },
    remove(...names) {
      for (const n of names) set.delete(n);
      sync();
    },
    toggle(name, force) {
      if (force === undefined) {
        if (set.has(name)) set.delete(name);
        else set.add(name);
      } else if (force) {
        set.add(name);
      } else {
        set.delete(name);
      }
      sync();
      return set.has(name);
    },
    contains(name) {
      return set.has(name);
    },
    setFromString(str) {
      set.clear();
      for (const tok of String(str || '').split(/\s+/)) {
        if (tok) set.add(tok);
      }
      sync();
    },
  };
}

function matchesSimpleSelector(el, sel) {
  const s = sel.trim();
  if (!s) return false;
  if (s.includes(' ')) {
    const parts = s.split(/\s+/);
    const leaf = parts[parts.length - 1];
    if (!matchesSimpleSelector(el, leaf)) return false;
    let parent = el.parentNode;
    for (let i = parts.length - 2; i >= 0; i -= 1) {
      let found = false;
      while (parent) {
        if (matchesSimpleSelector(parent, parts[i])) {
          found = true;
          parent = parent.parentNode;
          break;
        }
        parent = parent.parentNode;
      }
      if (!found) return false;
    }
    return true;
  }
  const attrRe = /\[([^=\]]+)(?:="([^"]*)")?\]/g;
  if (s.includes('[')) {
    const prefix = s.slice(0, s.indexOf('['));
    if (prefix && !matchesSimpleSelector(el, prefix)) return false;
    let matchedAny = false;
    let m;
    while ((m = attrRe.exec(s)) !== null) {
      matchedAny = true;
      const [, attrName, attrVal] = m;
      const got = el.getAttribute(attrName);
      if (got === null) return false;
      if (attrVal !== undefined && got !== attrVal) return false;
    }
    return matchedAny;
  }
  if (s.startsWith('#')) return el.id === s.slice(1);
  if (s.startsWith('.')) {
    const classes = s.slice(1).split('.');
    return classes.every((c) => el.classList.contains(c));
  }
  return el.tagName.toLowerCase() === s.toLowerCase();
}

function queryElements(root, selector) {
  const out = [];
  const walk = (node) => {
    for (const child of node.children || []) {
      if (matchesSimpleSelector(child, selector)) out.push(child);
      walk(child);
    }
  };
  walk(root);
  return out;
}

function createFakeElement(tagName, doc, { id = '', className = '', attrs = {} } = {}) {
  const listeners = new Map();
  const attrMap = new Map();
  const el = {
    tagName: String(tagName || 'div').toUpperCase(),
    id,
    _className: '',
    ownerDocument: doc,
    parentNode: null,
    children: [],
    dataset: {},
    disabled: false,
    checked: false,
    open: false,
    value: '',
    options: [],
    tabIndex: -1,
    _textContent: '',
    _innerHTML: '',
    style: { width: '' },
    get className() {
      return this._className;
    },
    set className(val) {
      this.classList.setFromString(val);
    },
    get textContent() {
      if (this._textContent) return this._textContent;
      return this.children.map((c) => c.textContent).join('');
    },
    set textContent(val) {
      this._textContent = String(val ?? '');
      this.children = [];
    },
    get innerHTML() {
      return this._innerHTML;
    },
    set innerHTML(val) {
      this._innerHTML = String(val ?? '');
      if (this._innerHTML === '') {
        this.children = [];
        this._textContent = '';
      }
    },
    setAttribute(k, v) {
      const sv = String(v);
      attrMap.set(k, sv);
      if (k === 'class') this.classList.setFromString(sv);
      if (k === 'id') {
        this.id = sv;
        doc._byId.set(sv, this);
      }
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = sv;
      }
    },
    getAttribute(k) {
      if (k === 'class') return this._className;
      return attrMap.has(k) ? attrMap.get(k) : null;
    },
    append(...nodes) {
      for (const node of nodes) {
        if (!node) continue;
        node.parentNode = this;
        this.children.push(node);
      }
    },
    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(type, ev = {}) {
      const event = {
        type,
        target: this,
        currentTarget: this,
        preventDefault() {},
        stopPropagation() {},
        ...ev,
      };
      for (const fn of [...(listeners.get(type) || [])]) {
        fn(event);
      }
      return event;
    },
    click() {
      if (this.disabled) return;
      return this.dispatchEvent('click');
    },
    scrollIntoView() {},
    blur() {},
    querySelectorAll(sel) {
      return queryElements(this, sel);
    },
    querySelector(sel) {
      return queryElements(this, sel)[0] || null;
    },
  };
  el.classList = createFakeClassList(el);
  if (className) el.className = className;
  if (id) doc._byId.set(id, el);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, v);
  }
  return el;
}

function createFakeDocument() {
  const doc = {
    _byId: new Map(),
    title: '',
    activeElement: null,
    documentElement: { lang: 'zh-CN' },
    body: null,
    createElement(tag) {
      return createFakeElement(tag, doc);
    },
    getElementById(id) {
      return doc._byId.get(id) || null;
    },
    querySelectorAll(sel) {
      return queryElements(doc.body, sel);
    },
    querySelector(sel) {
      return queryElements(doc.body, sel)[0] || null;
    },
  };
  doc.body = createFakeElement('body', doc);
  return doc;
}

function createSettingsHarness({ fetchHandler, lang = 'zh-CN' }) {
  const doc = createFakeDocument();
  const winListeners = new Map();
  const make = (tag, id = '', className = '', attrs = {}, parent = doc.body) => {
    const el = createFakeElement(tag, doc, { id, className, attrs });
    parent.append(el);
    return el;
  };

  make('header', 'page-header-wrap');
  make('main', 'main-scroll');
  make('span', 'nav-version');
  make('span', 'about-version');
  make('button', 'nav-update-pill', 'hidden');
  make('span', 'save-badge', 'save-badge hidden');
  make('div', 'toast', 'toast hidden');

  const tabsNav = make('nav', '', 'cu-tabs');
  for (const tabKey of ['overview', 'preview', 'mcp', 'host']) {
    make('button', '', `nav-item${tabKey === 'overview' ? ' active' : ''}`, { 'data-tab': tabKey }, tabsNav);
    make('section', `tab-${tabKey}`, `tab-panel${tabKey === 'overview' ? '' : ' hidden'}`);
  }

  for (const id of [
    'kpi-driver', 'kpi-driver-sub', 'kpi-driver-dot',
    'kpi-perms', 'kpi-perms-sub', 'kpi-perms-dot',
    'kpi-profile', 'kpi-profile-sub',
    'kpi-perf', 'kpi-perf-sub', 'kpi-perf-dot',
    'pip-hero-badge', 'pip-status-detail',
    'telemetry-detail', 'cdp-pill', 'cdp-detail',
    'settings-path-hint', 'native-stream-detail', 'btn-open-screen-rec',
    'update-detail', 'btn-check-update', 'btn-check-update-label', 'btn-apply-update',
    'budget-summary', 'budget-savings', 'budget-fill', 'tool-groups',
    'set-quality-val', 'set-quality-desc', 'row-jpeg-quality',
    'btn-clear-overrides', 'mcp-surface-badge',
    'tool-modal-backdrop', 'tool-modal-name', 'tool-modal-size', 'tool-modal-meta',
    'tool-modal-badge', 'tool-modal-summary-callout', 'tool-modal-desc',
    'tool-modal-raw-wrap', 'tool-modal-raw-desc', 'tool-modal-params-title', 'tool-modal-params',
    'tool-modal-reset', 'tool-modal-close', 'tool-modal-done',
  ]) {
    make('div', id, id === 'tool-modal-backdrop' || id === 'mcp-surface-badge' ? 'hidden' : '');
  }
  make('input', 'tool-modal-switch');

  const tabMcp = doc.getElementById('tab-mcp');
  const profSeg = make('div', 'profile-segmented', 'segmented', {}, tabMcp);
  for (const prof of ['packed', 'packed+browser', 'minimal', 'desktop', 'desktop+browser', 'full']) {
    make('button', '', `seg-btn${prof === 'desktop' ? ' active' : ''}`, { 'data-profile': prof }, profSeg);
  }
  const packedBanner = make('div', 'mcp-packed-banner', 'driver-banner mcp-packed-banner hidden', {}, tabMcp);
  make('strong', 'mcp-packed-banner-title', '', {}, packedBanner);
  make('span', 'mcp-packed-banner-desc', '', {}, packedBanner);

  const filterChips = make('div', 'tool-filter-chips', 'tool-filter-chips', {}, tabMcp);
  for (const f of ['all', 'enabled', 'disabled', 'overridden']) {
    make('button', '', `filter-chip${f === 'all' ? ' active' : ''}`, { 'data-filter': f }, filterChips);
  }

  for (const id of [
    'toggle-auto-pip-overview', 'set-auto-pip', 'set-pip-only-host', 'set-pip-virtual-cursor',
    'set-autofollow', 'set-left-sidebar', 'set-auto-check-updates', 'set-auto-install-updates',
    'toggle-telemetry', 'set-double-esc-pause', 'set-human-override-mouse', 'set-annotate-on-action',
    'set-guardrails-enabled', 'set-guardrails-timeout', 'set-watchdog-enabled', 'set-watchdog-stall-sec',
  ]) {
    make('input', id);
  }
  make('textarea', 'set-guardrails-apps');
  for (const id of [
    'set-pip-corner', 'set-pip-size', 'set-pip-autohide', 'set-fps', 'set-format', 'set-quality',
    'set-compact-dim', 'set-expanded-dim', 'set-vdisp-preset', 'set-vdisp-name', 'set-driver-path',
  ]) {
    const sel = make('select', id);
    sel.options = [];
  }

  // Driver Cockpit DOM inside #tab-overview (including v0.6.0 packed cap pill & extensions row)
  const tabOverview = doc.getElementById('tab-overview');
  const cockpitCard = make('div', 'card-driver-cockpit', 'card', {}, tabOverview);
  make('span', 'driver-cockpit-version', 'about-ver-pill', {}, cockpitCard);
  make('span', 'driver-update-pill', 'status-pill', {}, cockpitCard);
  make('span', 'driver-packed-cap-pill', 'pill-badge hidden', {}, cockpitCard);
  make('button', 'btn-driver-refresh', 'btn-icon', {}, cockpitCard);
  make('div', 'driver-cockpit-loading', 'driver-banner hidden', {}, cockpitCard);
  make('div', 'driver-cockpit-offline', 'driver-banner driver-banner-warn hidden', {}, cockpitCard);
  make('div', 'driver-version-detail', 'row-desc', {}, cockpitCard);
  make('button', 'btn-driver-check-update', 'btn-secondary', {}, cockpitCard);
  make('button', 'btn-driver-apply-update', 'btn-primary hidden', {}, cockpitCard);
  make('div', 'driver-channel-desc', 'row-desc', {}, cockpitCard);
  const chSeg = make('div', 'driver-channel-segmented', 'compact-segmented', {}, cockpitCard);
  make('button', '', 'compact-seg-btn active', { 'data-channel': 'stable' }, chSeg);
  make('button', '', 'compact-seg-btn', { 'data-channel': 'nightly' }, chSeg);

  const extRow = make('div', 'row-driver-extensions', 'row-item', {}, cockpitCard);
  make('span', 'driver-ext-status-pill', 'status-pill', {}, extRow);
  make('div', 'driver-ext-desc', 'row-desc', {}, extRow);
  make('div', 'driver-ext-list', 'driver-ext-list hidden', {}, extRow);

  const sandbox = {
    window: null,
    parent: { postMessage() {} },
    document: doc,
    navigator: { language: lang, clipboard: { writeText: async () => {} } },
    URL,
    URLSearchParams,
    Headers,
    Blob,
    setTimeout,
    clearTimeout,
    fetch: fetchHandler,
    console,
    __AGY_CU_BOOT__: { mode: 'settings', token: 'admin-tok', language: lang, version: '0.6.0' },
    location: { href: 'http://127.0.0.1:54267/settings', search: '' },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener() {},
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  vm.createContext(sandbox);
  runPageScripts('settings.html', sandbox);
  return { sandbox, doc };
}

test('v0.6.0 UI invariants: zero ESM, 0.6.0 lockstep, 4-tab layout, viewer.html untouched, no fake extension install button', () => {
  for (const file of listAllUiScripts()) {
    const src = readUi(file);
    assert.doesNotMatch(src, /^\s*(import|export)\s/m, `${file} must remain classic zero-build IIFE`);
    assert.doesNotMatch(src, /\/Users\/lu|Powertools/, `${file} must not leak personal paths or forbidden brand text`);
  }
  for (const file of ['settings.html', 'settings.css']) {
    const src = readUi(file);
    assert.doesNotMatch(src, /\/Users\/lu|Powertools/, `${file} must not leak personal paths`);
  }

  const settingsHtml = readUi('settings.html');
  const settingsJs = readUi('settings.js');

  // Version lockstep in settings.html (x2) and settings.js (x2) matches package.json
  const pkgVer = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
  const escapedVer = pkgVer.replace(/\./g, '\\.');
  assert.match(settingsHtml, new RegExp(`id="nav-version"[^>]*>v${escapedVer}<`));
  assert.match(settingsHtml, new RegExp(`id="about-version"[^>]*>v${escapedVer}<`));
  assert.equal(
    (settingsJs.match(new RegExp(`'${escapedVer}'`, 'g')) || []).length,
    2,
    `settings.js must lockstep ${pkgVer} in both fallback places`,
  );
  assert.doesNotMatch(settingsHtml, /0\.5\.1/, 'settings.html must not contain stale 0.5.1');
  assert.doesNotMatch(settingsJs, /0\.5\.1/, 'settings.js must not contain stale 0.5.1');

  // Strict 4-Tab Settings invariant
  const tabMatches = [...settingsHtml.matchAll(/class="nav-item[^"]*"\s+data-tab="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(tabMatches, ['overview', 'preview', 'mcp', 'host']);
  const panelMatches = [...settingsHtml.matchAll(/<section\s+id="tab-([^"]+)"\s+class="tab-panel/g)].map((m) => m[1]);
  assert.deepEqual(panelMatches, ['overview', 'preview', 'mcp', 'host']);

  // All 6 profiles present inside #profile-segmented
  const profileMatches = [...settingsHtml.matchAll(/class="seg-btn[^"]*"\s+data-profile="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(profileMatches, ['packed', 'packed+browser', 'minimal', 'desktop', 'desktop+browser', 'full']);

  // Truthful read-only cua-perception extension row inside #card-driver-cockpit (zero fake install button)
  const cockpitStart = settingsHtml.indexOf('id="card-driver-cockpit"');
  const opsStart = settingsHtml.indexOf('id="card-ops"');
  const cockpitSlice = settingsHtml.slice(cockpitStart, opsStart);
  assert.match(cockpitSlice, /id="driver-packed-cap-pill"/);
  assert.match(cockpitSlice, /id="row-driver-extensions"/);
  assert.match(cockpitSlice, /id="driver-ext-status-pill"/);
  const extStart = cockpitSlice.indexOf('id="row-driver-extensions"');
  const selftestRowStart = cockpitSlice.indexOf('data-i18n="settings.driver.selftest_title"');
  assert.ok(extStart > 0 && selftestRowStart > extStart);
  const extRowSlice = cockpitSlice.slice(extStart, selftestRowStart);
  assert.doesNotMatch(extRowSlice, /<button\b/i, 'Extension row must be read-only with zero fake 1-click install button');

  // Every res.json() in settings.js is guarded with .catch(
  const unguardedJson = settingsJs.match(/\.json\(\)(?!\s*\.catch\()/g) || [];
  assert.equal(unguardedJson.length, 0, 'Every res.json() in settings.js must be guarded with .catch()');

  // viewer.html strictly untouched / isolated
  const viewerHtml = readUi('viewer.html');
  for (const forbidden of ['row-driver-extensions', 'mcp-packed-banner', 'driver-packed-cap-pill', 'card-driver-cockpit']) {
    assert.ok(!viewerHtml.includes(forbidden), `viewer.html must NOT include ${forbidden}`);
  }
});

test('v0.6.0 i18n 100% zh-CN/en key parity & tool-docs-zh.js coverage for packed + parse_visual_regions tools', () => {
  const src = readUi('i18n.js');
  const extractKeys = (block) => {
    const keys = [];
    for (const m of block.matchAll(/^\s*'([^']+)'\s*:\s*'([^']*)'/gm)) {
      keys.push([m[1], m[2]]);
    }
    return keys;
  };
  const enSplit = src.indexOf('\n    en: {');
  assert.ok(enSplit > 0);
  const zhEntries = extractKeys(src.slice(0, enSplit));
  const enEntries = extractKeys(src.slice(enSplit));
  const zhKeys = new Set(zhEntries.map(([k]) => k));
  const enKeys = new Set(enEntries.map(([k]) => k));

  assert.equal(zhEntries.length, zhKeys.size, 'zh-CN must have no duplicate keys');
  assert.equal(enEntries.length, enKeys.size, 'en must have no duplicate keys');
  assert.deepEqual([...zhKeys].filter((k) => !enKeys.has(k)), [], 'Every zh-CN key must exist in en');
  assert.deepEqual([...enKeys].filter((k) => !zhKeys.has(k)), [], 'Every en key must exist in zh-CN');
  for (const [k, v] of [...zhEntries, ...enEntries]) {
    assert.ok(v.length > 0, `i18n value for ${k} must be non-empty`);
  }

  const requiredKeys = [
    'mcp.profile.packed.name',
    'mcp.profile.packed.badge',
    'mcp.profile.packed.meta',
    'mcp.profile.packed_browser.name',
    'mcp.profile.packed_browser.badge',
    'mcp.profile.packed_browser.meta',
    'mcp.packed.banner_title',
    'mcp.packed.banner_desc',
    'mcp.packed.compat_warn_title',
    'mcp.packed.compat_warn_desc',
    'mcp.packed.surface_note',
    'settings.driver.cap_packed',
    'settings.driver.cap_modern',
    'settings.driver.ext_title',
    'settings.driver.ext_installed',
    'settings.driver.ext_installed_ver',
    'settings.driver.ext_installed_warn',
    'settings.driver.ext_not_installed',
    'settings.driver.ext_unsupported',
    'settings.driver.ext_desc_default',
    'settings.driver.ext_desc_installed',
    'settings.driver.ext_desc_unsupported',
    'pip.act.apps',
    'pip.act.computer',
    'pip.act.browser',
    'pip.act.recording',
    'pip.act.parse_visual_regions',
  ];
  for (const k of requiredKeys) {
    assert.ok(zhKeys.has(k), `Missing required v0.6.0 i18n key: ${k}`);
  }

  // Runtime verification of formatActionLabel & tool-docs-zh.js
  const doc = createFakeDocument();
  const sandbox = {
    window: null,
    globalThis: null,
    document: doc,
    navigator: { language: 'zh-CN' },
    URL,
    URLSearchParams,
    addEventListener() {},
    location: { search: '' },
    __AGY_CU_BOOT__: { language: 'zh-CN' },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readUi('tool-docs-zh.js'), sandbox);
  vm.runInContext(readUi('i18n.js'), sandbox);

  const I18N = sandbox.AgyCuI18n;
  const zhDocs = sandbox.AgyCuToolDocsZh;
  assert.equal(Object.keys(zhDocs.tools).length, 44, 'tool-docs-zh.js must cover exact 44 0.88.2 + synthetic tools');
  assert.equal(zhDocs.tools.recording, undefined, 'recording was removed from packed MCP and tool-docs-zh.js');
  for (const tool of ['apps', 'computer', 'browser', 'parse_visual_regions']) {
    assert.ok(zhDocs.tools[tool]?.summary?.length > 10, `tool-docs-zh.js missing summary for ${tool}`);
    assert.ok(zhDocs.tools[tool]?.description?.length > 20, `tool-docs-zh.js missing description for ${tool}`);

    I18N.setLang('zh-CN');
    const zhLabel = I18N.formatActionLabel(tool, 'Calculator', false);
    const zhFallback = `${I18N.t('pip.act.fallback', { tool })} · Calculator`;
    assert.equal(zhLabel, `${I18N.t(`pip.act.${tool}`)} · Calculator`);
    assert.notEqual(zhLabel, zhFallback, `zh-CN formatActionLabel must not use fallback for ${tool}`);
    assert.equal(I18N.toolSummary(tool, ''), zhDocs.tools[tool].summary);

    I18N.setLang('en');
    const enLabel = I18N.formatActionLabel(tool, 'Calculator', false);
    const enFallback = `${I18N.t('pip.act.fallback', { tool })} · Calculator`;
    assert.equal(enLabel, `${I18N.t(`pip.act.${tool}`)} · Calculator`);
    assert.notEqual(enLabel, enFallback, `en formatActionLabel must not use fallback for ${tool}`);
  }
});

test('Settings #tab-mcp renders & saves packed / packed+browser profiles, classifies tools, handles save error & < 0.77 compat hint', async () => {
  let currentSettings = {
    language: 'zh-CN',
    autoPip: true,
    defaultFps: 'auto',
    streamFormat: 'jpeg',
    jpegQuality: 82,
    compactDimension: 680,
    expandedDimension: 1600,
    autoFollow: true,
    virtualDisplayWidth: 1280,
    virtualDisplayHeight: 800,
    virtualDisplayName: 'Agent Desktop',
    leftSidebarEntry: true,
    customDriverPath: '',
    autoCheckUpdates: false,
    toolProfile: 'desktop',
    extraTools: [],
    disableTools: [],
  };

  let driverStatusPayload = {
    ok: true,
    available: true,
    version: '0.88.2',
    minSupportedVersion: '0.88.0',
    versionSupported: true,
    update: { current_version: '0.88.2', latest_version: '0.88.2', update_available: false },
    channel: { current_channel: 'stable', selected_channel: 'stable' },
    capabilities: { packedMcp: true, legacyMcpFlag: true },
    extensions: [
      {
        id: 'cua-perception',
        displayName: 'cua-perception',
        description: 'Local visual region parser',
        installed: false,
        activeVersion: '',
        healthy: false,
        detail: '',
      },
    ],
  };

  let failNextSave = false;
  const savedPatches = [];

  const legacyToolsCatalog = [
    { name: 'list_apps', bytes: 2048, summary: 'List apps', description: 'List apps', params: [] },
    { name: 'click', bytes: 4096, summary: 'Click', description: 'Click', params: [] },
    { name: 'parse_visual_regions', bytes: 3072, summary: 'Parse visual regions', description: 'Parse', params: [] },
    { name: 'annotate_screen', bytes: 1126, summary: 'Annotate screen', description: 'Annotate', params: [] },
    { name: 'wait_for_user_step', bytes: 1024, summary: 'Wait for user step', description: 'Wait', params: [] },
    // Add padding tool representing remaining legacy catalog (~220 KB)
    { name: 'get_window_state', bytes: 220000, summary: 'Window state', description: 'Window state', params: [] },
  ];

  const { doc, sandbox } = createSettingsHarness({
    lang: 'zh-CN',
    fetchHandler: async (url, opts = {}) => {
      const method = (opts.method || 'GET').toUpperCase();
      const body = opts.body ? JSON.parse(opts.body) : null;

      if (url === '/api/settings' && method === 'GET') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            settings: structuredClone(currentSettings),
            defaults: structuredClone(currentSettings),
            toolsCatalog: legacyToolsCatalog,
            profileSets: {
              desktop: ['list_apps', 'click', 'parse_visual_regions', 'annotate_screen', 'wait_for_user_step', 'get_window_state'],
              'desktop+browser': ['list_apps', 'click', 'parse_visual_regions', 'annotate_screen', 'wait_for_user_step', 'get_window_state'],
              packed: ['apps', 'computer', 'annotate_screen', 'wait_for_user_step'],
              'packed+browser': ['apps', 'computer', 'browser', 'annotate_screen', 'wait_for_user_step'],
              minimal: ['list_apps', 'annotate_screen', 'wait_for_user_step'],
            },
          }),
        };
      }
      if (url === '/api/settings' && method === 'POST') {
        savedPatches.push(body);
        if (failNextSave) {
          failNextSave = false;
          return { ok: false, status: 500, json: async () => ({ ok: false, error: 'disk_full' }) };
        }
        currentSettings = { ...currentSettings, ...body };
        return { ok: true, status: 200, json: async () => ({ ok: true, settings: structuredClone(currentSettings) }) };
      }
      if (url.startsWith('/api/diagnostics')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            version: '0.6.0',
            platform: 'darwin',
            bridge: { binaryFound: true, binaryPath: '/usr/local/bin/cua-driver', serverInfo: { version: '0.77.1' } },
            permissions: { accessibility: true, screenRecording: true },
            pip: { supported: true, visible: false, nativeScreenCaptureAccess: true },
            policySummary: { enabledCount: 6, totalCount: 6 },
            cdp: { enabled: true, mounted: true, cdpPort: 50011 },
          }),
        };
      }
      if (url.startsWith('/api/driver/status')) {
        return { ok: true, status: 200, json: async () => structuredClone(driverStatusPayload) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });

  await flushMicrotasks();
  await flushMicrotasks();

  // Initial desktop profile: packed banner hidden
  assert.equal(doc.getElementById('mcp-packed-banner').classList.contains('hidden'), true);
  assert.equal(doc.getElementById('mcp-surface-badge').classList.contains('hidden'), true);

  // Switch to `packed`
  const packedBtn = doc.querySelector('#profile-segmented [data-profile="packed"]');
  assert.ok(packedBtn);
  packedBtn.click();
  await flushMicrotasks();
  await flushMicrotasks();

  assert.deepEqual(savedPatches.at(-1), { toolProfile: 'packed' });
  assert.equal(packedBtn.classList.contains('active'), true);
  assert.equal(doc.getElementById('kpi-profile').textContent, 'packed');
  assert.equal(doc.getElementById('kpi-profile-sub').textContent, '4 / 5 工具启用');
  assert.equal(doc.getElementById('mcp-packed-banner').classList.contains('hidden'), false);
  assert.equal(doc.getElementById('mcp-packed-banner').classList.contains('driver-banner-warn'), false);
  assert.equal(doc.getElementById('mcp-surface-badge').classList.contains('hidden'), false);
  assert.match(doc.getElementById('mcp-packed-banner-title').textContent, /4 工具/);
  assert.match(doc.getElementById('mcp-packed-banner-desc').textContent, /apps, computer, annotate_screen, wait_for_user_step/);
  assert.match(doc.getElementById('mcp-packed-banner-desc').textContent, /0\.77/);
  assert.match(doc.getElementById('budget-savings').textContent, /96%|95%|97%/);

  // Verify packed tool cards rendered & classified cleanly (5 packed+synthetic tools, no recording)
  const toolCards = doc.querySelectorAll('#tool-groups .tool-card');
  assert.equal(toolCards.length, 5, 'Packed surface should render exact 5 packed+synthetic tools (no recording)');
  assert.equal(toolCards.some((c) => c.querySelector('.tool-name')?.textContent === 'recording'), false);
  const enabledCards = toolCards.filter((c) => c.classList.contains('enabled'));
  assert.equal(enabledCards.length, 4);
  const groupTitles = doc.querySelectorAll('#tool-groups .tool-group-title').map((h) => h.textContent);
  assert.ok(groupTitles.some((t) => t.startsWith('窗口与虚拟屏')), `apps should classify under windows: ${groupTitles}`);
  assert.ok(groupTitles.some((t) => t.startsWith('键鼠与菜单操控')), `computer should classify under input: ${groupTitles}`);
  assert.ok(groupTitles.some((t) => t.startsWith('浏览器')), `browser should classify under browser: ${groupTitles}`);
  assert.ok(groupTitles.some((t) => t.startsWith('观察与校验')), `synthetic tools should classify under observe: ${groupTitles}`);

  // Clicking a packed tool card opens the detail modal with localized Chinese doc & schema-true params
  const computerCard = toolCards.find((c) => c.querySelector('.tool-name')?.textContent === 'computer');
  assert.ok(computerCard);
  computerCard.click();
  assert.equal(doc.getElementById('tool-modal-backdrop').classList.contains('hidden'), false);
  assert.equal(doc.getElementById('tool-modal-name').textContent, 'computer');
  assert.match(doc.getElementById('tool-modal-desc').textContent, /极速聚合/);
  const computerParamNames = doc.querySelectorAll('#tool-modal-params .tool-param-name').map((n) => n.textContent);
  assert.ok(computerParamNames.includes('view') && computerParamNames.includes('actions') && computerParamNames.includes('wait_for'));
  assert.ok(!computerParamNames.includes('since'), 'computer schema must not invent nonexistent since param');

  // Verify browser & apps modal params match live 0.88.2 schema
  const browserCard = toolCards.find((c) => c.querySelector('.tool-name')?.textContent === 'browser');
  assert.ok(browserCard);
  browserCard.click();
  const browserParamNames = doc.querySelectorAll('#tool-modal-params .tool-param-name').map((n) => n.textContent);
  assert.deepEqual(browserParamNames, ['app', 'pid', 'window_id', 'profile', 'steps', 'conversation_id']);

  const appsCard = toolCards.find((c) => c.querySelector('.tool-name')?.textContent === 'apps');
  assert.ok(appsCard);
  appsCard.click();
  const appsParamNames = doc.querySelectorAll('#tool-modal-params .tool-param-name').map((n) => n.textContent);
  const appsParamTypes = doc.querySelectorAll('#tool-modal-params .tool-param-type').map((n) => n.textContent);
  assert.deepEqual(appsParamNames, ['select', 'launch', 'conversation_id']);
  assert.equal(appsParamTypes[0], 'integer', 'apps.select must be typed as integer PID');

  // Ensure no magic 230400 baseline remains in settings.js
  assert.doesNotMatch(readUi('settings.js'), /230400/);

  // Switch to `packed+browser`
  const packedBrowserBtn = doc.querySelector('#profile-segmented [data-profile="packed+browser"]');
  packedBrowserBtn.click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.deepEqual(savedPatches.at(-1), { toolProfile: 'packed+browser' });
  assert.equal(doc.getElementById('kpi-profile-sub').textContent, '5 / 5 工具启用');
  assert.match(doc.getElementById('mcp-packed-banner-desc').textContent, /browser/);

  // Save failure rolls back and shows explicit .toast.error
  failNextSave = true;
  const minimalBtn = doc.querySelector('#profile-segmented [data-profile="minimal"]');
  minimalBtn.click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(packedBrowserBtn.classList.contains('active'), true, 'Failed save must preserve previous active profile');
  assert.equal(doc.getElementById('toast').classList.contains('error'), true);
  assert.equal(doc.getElementById('toast').classList.contains('hidden'), false);

  // Older driver (< 0.77, capabilities.packedMcp === false) triggers gentle warning banner
  driverStatusPayload = {
    ok: true,
    available: true,
    version: '0.76.0',
    update: { current_version: '0.76.0', latest_version: '0.77.1', update_available: true },
    channel: { current_channel: 'stable', selected_channel: 'stable' },
    capabilities: { packedMcp: false, legacyMcpFlag: false },
    extensions: [],
  };
  doc.getElementById('btn-driver-refresh').click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(doc.getElementById('mcp-packed-banner').classList.contains('driver-banner-warn'), true);
  assert.match(doc.getElementById('mcp-packed-banner-desc').textContent, /desktop\+browser/);

  // Switching language updates packed warning text live
  sandbox.AgyCuI18n.setLang('en');
  assert.match(doc.getElementById('mcp-packed-banner-title').textContent, /does not support 0\.77\+ Packed MCP/i);
});

test('Settings #card-driver-cockpit renders truthful cua-perception extension status (not installed, installed vX.Y, unhealthy, <= 0.76) & packedMcp capability pill', async () => {
  let driverPayload = {
    ok: true,
    available: true,
    version: '0.88.2',
    minSupportedVersion: '0.88.0',
    versionSupported: true,
    update: { current_version: '0.88.2', latest_version: '0.88.2', update_available: false },
    channel: { current_channel: 'stable', selected_channel: 'stable' },
    capabilities: { packedMcp: true, legacyMcpFlag: true },
    extensions: [
      {
        id: 'cua-perception',
        displayName: 'cua-perception',
        description: 'Local visual region parsing',
        installed: false,
        activeVersion: '',
        healthy: false,
        detail: '',
      },
    ],
  };

  const { doc, sandbox } = createSettingsHarness({
    lang: 'zh-CN',
    fetchHandler: async (url) => {
      if (url === '/api/settings') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            settings: {
              language: 'zh-CN',
              autoPip: true,
              defaultFps: 'auto',
              streamFormat: 'jpeg',
              jpegQuality: 82,
              compactDimension: 680,
              expandedDimension: 1600,
              autoFollow: true,
              virtualDisplayWidth: 1280,
              virtualDisplayHeight: 800,
              virtualDisplayName: 'Agent Desktop',
              leftSidebarEntry: true,
              customDriverPath: '',
              autoCheckUpdates: false,
              toolProfile: 'desktop',
              extraTools: [],
              disableTools: [],
            },
            defaults: {},
            toolsCatalog: [],
            profileSets: {
              desktop: [],
              'desktop+browser': [],
              packed: ['apps', 'computer', 'annotate_screen', 'wait_for_user_step'],
              'packed+browser': ['apps', 'computer', 'browser', 'annotate_screen', 'wait_for_user_step'],
              minimal: [],
            },
          }),
        };
      }
      if (url.startsWith('/api/diagnostics')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            version: '0.6.0',
            platform: 'darwin',
            bridge: { binaryFound: true, binaryPath: '/usr/local/bin/cua-driver', serverInfo: { version: '0.77.1' } },
            permissions: { accessibility: true, screenRecording: true },
            pip: { supported: true, visible: false, nativeScreenCaptureAccess: true },
            cdp: { enabled: true, mounted: true, cdpPort: 50011 },
          }),
        };
      }
      if (url.startsWith('/api/driver/status')) {
        return { ok: true, status: 200, json: async () => structuredClone(driverPayload) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });

  await flushMicrotasks();
  await flushMicrotasks();

  // Case 1: 0.88.2 + cua-perception not installed
  assert.equal(doc.getElementById('driver-packed-cap-pill').classList.contains('hidden'), false);
  assert.equal(doc.getElementById('driver-packed-cap-pill').textContent, '0.88+ 协议就绪');
  assert.equal(doc.getElementById('driver-ext-status-pill').textContent, '未安装');
  assert.equal(doc.getElementById('driver-ext-status-pill').classList.contains('ok'), false);
  assert.match(doc.getElementById('driver-ext-desc').textContent, /CUA_DRIVER_PERCEPTION_CATALOG/);
  assert.match(doc.getElementById('driver-ext-desc').textContent, /parse_visual_regions/);

  // Case 2: cua-perception installed & healthy (v0.2.1)
  driverPayload = {
    ...driverPayload,
    extensions: [
      {
        id: 'cua-perception',
        displayName: 'cua-perception',
        description: 'Local visual region parsing',
        installed: true,
        activeVersion: '0.2.1',
        healthy: true,
        detail: '',
      },
    ],
  };
  doc.getElementById('btn-driver-refresh').click();
  await flushMicrotasks();
  await flushMicrotasks();

  assert.equal(doc.getElementById('driver-ext-status-pill').textContent, '已安装 v0.2.1');
  assert.equal(doc.getElementById('driver-ext-status-pill').classList.contains('ok'), true);
  assert.match(doc.getElementById('driver-ext-desc').textContent, /已就绪/);

  // English switch updates installed pill & modern capability pill cleanly
  sandbox.AgyCuI18n.setLang('en');
  assert.equal(doc.getElementById('driver-packed-cap-pill').textContent, '0.88+ Ready');
  assert.equal(doc.getElementById('driver-ext-status-pill').textContent, 'Installed v0.2.1');
  assert.match(doc.getElementById('driver-ext-desc').textContent, /parse_visual_regions/);

  // Case 3: installed but unhealthy
  driverPayload = {
    ...driverPayload,
    extensions: [
      {
        id: 'cua-perception',
        displayName: 'cua-perception',
        description: 'Local visual region parsing',
        installed: true,
        activeVersion: '0.2.1',
        healthy: false,
        detail: 'helper missing',
      },
    ],
  };
  doc.getElementById('btn-driver-refresh').click();
  await flushMicrotasks();
  await flushMicrotasks();

  assert.equal(doc.getElementById('driver-ext-status-pill').textContent, 'Installed (Unhealthy)');
  assert.equal(doc.getElementById('driver-ext-status-pill').classList.contains('warn'), true);
  assert.match(doc.getElementById('driver-ext-desc').textContent, /helper missing/);

  // Case 4: older driver <= 0.76 (extensions empty, versionSupported: false, capabilities.packedMcp === false)
  driverPayload = {
    ...driverPayload,
    version: '0.76.0',
    versionSupported: false,
    capabilities: { packedMcp: false, legacyMcpFlag: false },
    extensions: [],
  };
  doc.getElementById('btn-driver-refresh').click();
  await flushMicrotasks();
  await flushMicrotasks();

  assert.equal(doc.getElementById('driver-packed-cap-pill').classList.contains('hidden'), true);
  assert.equal(doc.getElementById('driver-ext-status-pill').textContent, 'Requires 0.77+');
  assert.match(doc.getElementById('driver-ext-desc').textContent, /0\.77\+/);

  sandbox.AgyCuI18n.setLang('zh-CN');
  assert.equal(doc.getElementById('driver-ext-status-pill').textContent, '不支持（需 0.77+）');
});

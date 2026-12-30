import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { runPageScripts } from './helpers/ui-loader.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, '..');
const UI_DIR = join(REPO_ROOT, 'src', 'sidecar', 'ui');

function readUi(name) {
  return readFileSync(join(UI_DIR, name), 'utf8');
}

function createFakeClassList(el) {
  const set = new Set();
  const sync = () => {
    el._className = [...set].join(' ');
  };
  return {
    add(...names) {
      for (const n of names) {
        if (n) set.add(n);
      }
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
    toArray() {
      return [...set];
    },
  };
}

function createFakeElement(tagName, doc, { id = '', className = '', attrs = {} } = {}) {
  const listeners = new Map();
  const attrMap = new Map();
  const styleProps = new Map();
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
    style: {
      setProperty(k, v) {
        styleProps.set(k, String(v));
        this[k] = String(v);
      },
      getPropertyValue(k) {
        return styleProps.get(k) || '';
      },
      transform: '',
      width: '',
    },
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
    appendChild(node) {
      if (node) {
        node.parentNode = this;
        this.children.push(node);
      }
      return node;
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
    removeEventListener(type, fn) {
      const arr = listeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatchEvent(type, ev = {}) {
      const event = {
        type,
        target: this,
        currentTarget: this,
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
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
    querySelectorAll(selector) {
      return queryElements(this, selector);
    },
    querySelector(selector) {
      return queryElements(this, selector)[0] || null;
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
    createElementNS(_ns, tag) {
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

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

function loadSharedAndI18n({ lang = 'zh-CN' } = {}) {
  const doc = createFakeDocument();
  const sandbox = {
    window: null,
    document: doc,
    navigator: { language: lang },
    URL,
    URLSearchParams,
    Headers,
    performance: { now: () => Date.now() },
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (cb) => cb(),
    cancelAnimationFrame: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    console,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.location = { href: 'http://127.0.0.1:54267/settings', search: '' };
  sandbox.__AGY_CU_BOOT__ = { language: lang, version: '0.3.19', token: 'admin-tok' };
  vm.createContext(sandbox);
  vm.runInContext(readUi('shared.js'), sandbox);
  vm.runInContext(readUi('i18n.js'), sandbox);
  return { sandbox, doc };
}

function createSettingsHarness({ fetchHandler, lang = 'zh-CN' }) {
  const doc = createFakeDocument();
  const clipboardWrites = [];
  const winListeners = new Map();

  const make = (tag, id = '', className = '', attrs = {}, parent = doc.body) => {
    const el = createFakeElement(tag, doc, { id, className, attrs });
    parent.append(el);
    return el;
  };

  // Header & 4-tab nav
  make('header', 'page-header-wrap');
  make('main', 'main-scroll');
  make('h2', 'section-title');
  make('p', 'section-desc');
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

  // Minimal required base settings DOM nodes
  for (const id of [
    'kpi-driver', 'kpi-driver-sub', 'kpi-driver-dot',
    'kpi-perms', 'kpi-perms-sub', 'kpi-perms-dot',
    'kpi-profile', 'kpi-profile-sub',
    'kpi-perf', 'kpi-perf-sub', 'kpi-perf-dot',
    'pip-hero-badge', 'pip-status-detail', 'btn-nav-pip',
    'telemetry-detail', 'cdp-pill', 'cdp-detail',
    'settings-path-hint', 'native-stream-detail', 'btn-open-screen-rec',
    'update-detail', 'btn-check-update', 'btn-check-update-label', 'btn-apply-update',
    'budget-summary', 'budget-savings', 'budget-fill', 'tool-groups',
    'set-quality-val', 'set-quality-desc', 'row-jpeg-quality',
  ]) {
    make('div', id);
  }
  for (const id of [
    'toggle-auto-pip-overview', 'set-auto-pip', 'set-pip-only-host', 'set-pip-virtual-cursor',
    'set-autofollow', 'set-left-sidebar', 'set-auto-check-updates', 'set-auto-install-updates',
    'toggle-telemetry',
  ]) {
    make('input', id);
  }
  for (const id of [
    'set-pip-corner', 'set-pip-size', 'set-pip-autohide', 'set-fps',
    'set-format', 'set-quality', 'set-compact-dim', 'set-expanded-dim',
    'set-vdisp-preset', 'set-vdisp-name', 'set-driver-path', 'set-language',
  ]) {
    const el = make('select', id);
    el.options = [];
  }

  // Section III #11: Collapsible Permissions & Driver Runtime Cockpit DOM inside #tab-overview
  const tabOverview = doc.getElementById('tab-overview');
  make('button', 'btn-overview-pip-hide', 'btn-secondary', {}, tabOverview);
  make('button', 'btn-pip-hide', 'btn-secondary', {}, doc.getElementById('tab-preview'));
  const permCard = make('div', 'card-permissions', 'card', {}, tabOverview);
  make('span', 'perm-summary-pill', 'status-pill hidden', {}, permCard);
  const permToggle = make('button', 'btn-perm-toggle', 'btn-ghost perm-toggle-btn', {}, permCard);
  make('span', 'btn-perm-toggle-label', '', {}, permToggle);
  const cockpitCard = make('div', 'card-driver-cockpit', 'card', {}, tabOverview);
  make('span', 'driver-cockpit-version', 'about-ver-pill', {}, cockpitCard);
  make('span', 'driver-update-pill', 'status-pill', {}, cockpitCard);
  make('button', 'btn-driver-refresh', 'btn-secondary', {}, cockpitCard);
  make('div', 'driver-cockpit-loading', 'driver-banner hidden', {}, cockpitCard);
  make('div', 'driver-cockpit-offline', 'driver-banner driver-banner-warn hidden', {}, cockpitCard);
  make('div', 'driver-version-detail', 'row-desc', {}, cockpitCard);
  make('button', 'btn-driver-check-update', 'btn-secondary', {}, cockpitCard);
  make('button', 'btn-driver-apply-update', 'btn-primary hidden', {}, cockpitCard);
  make('div', 'driver-channel-desc', 'row-desc', {}, cockpitCard);

  const chSeg = make('div', 'driver-channel-segmented', 'compact-segmented', {}, cockpitCard);
  make('button', '', 'compact-seg-btn active', { 'data-channel': 'stable' }, chSeg);
  make('button', '', 'compact-seg-btn', { 'data-channel': 'nightly' }, chSeg);

  make('button', 'btn-driver-selftest', 'btn-secondary', {}, cockpitCard);
  const checksGrid = make('div', 'driver-checks-grid', 'driver-checks-grid', {}, cockpitCard);
  for (const checkKey of ['permissions', 'screen', 'pointer', 'typing']) {
    const pill = make('div', `driver-check-${checkKey}`, 'driver-check-pill', { 'data-check': checkKey }, checksGrid);
    make('span', '', 'check-dot', {}, pill);
    make('span', '', 'check-label', {}, pill);
    make('span', '', 'check-state', {}, pill);
  }
  const testDetails = make('details', 'driver-selftest-details', 'driver-details hidden', {}, cockpitCard);
  make('pre', 'driver-selftest-raw', 'doctor-output driver-pre', {}, testDetails);

  make('button', 'btn-driver-diagnose', 'btn-secondary', {}, cockpitCard);
  make('button', 'btn-driver-diagnose-copy', 'btn-ghost hidden', {}, cockpitCard);
  const tccBundleBtn = make('button', '', 'driver-tcc-cell is-copyable', { 'data-copy-tcc': 'bundle' }, cockpitCard);
  make('span', 'driver-tcc-bundle', 'tcc-v mono', {}, tccBundleBtn);
  const tccRespBtn = make('button', '', 'driver-tcc-cell is-copyable', { 'data-copy-tcc': 'responsible' }, cockpitCard);
  make('span', 'driver-tcc-responsible', 'tcc-v mono', {}, tccRespBtn);
  make('span', 'driver-tcc-daemon', 'tcc-v mono', {}, cockpitCard);
  make('span', 'driver-tcc-status', 'tcc-v mono', {}, cockpitCard);
  make('span', 'driver-tcc-input-monitoring', 'tcc-v mono', {}, cockpitCard);
  make('span', 'driver-tcc-secure-input', 'tcc-v mono', {}, cockpitCard);
  const diagDetails = make('details', 'driver-diagnose-details', 'driver-details hidden', {}, cockpitCard);
  make('pre', 'driver-diagnose-output', 'doctor-output driver-pre', {}, diagDetails);

  // Section III #11: Driver Runtime Tuning & Cursor Badges (0.88+) DOM inside #tab-preview
  const tabPreview = doc.getElementById('tab-preview');
  const workshopCard = make('div', 'card-cursor-workshop', 'card', {}, tabPreview);
  make('span', 'cursor-workshop-status', 'status-pill hidden', {}, workshopCard);
  make('button', 'btn-cursor-reset', 'btn-secondary', {}, workshopCard);
  make('div', 'cursor-workshop-banner', 'driver-banner hidden', {}, workshopCard);

  make('input', 'tuning-cursor-enabled', '', { type: 'checkbox' }, workshopCard);

  const badgesSeg = make('div', 'cursor-badges-segmented', 'compact-segmented', {}, workshopCard);
  for (const b of ['minimal', 'verbose', 'off']) {
    make('button', '', 'compact-seg-btn', { 'data-cursor-badges': b }, badgesSeg);
  }

  const imgFmtSeg = make('div', 'tuning-image-format', 'compact-segmented', {}, workshopCard);
  for (const fmt of ['png', 'jpeg']) {
    make('button', '', 'compact-seg-btn', { 'data-image-format': fmt }, imgFmtSeg);
  }

  const qualityRow = make('div', 'row-tuning-image-quality', 'row-item', {}, workshopCard);
  make('input', 'tuning-image-quality', '', { type: 'range', min: '1', max: '95', value: '85' }, qualityRow);
  make('span', 'tuning-image-quality-val', 'mono range-val', {}, qualityRow);

  make('input', 'tuning-max-dim', 'text-input tuning-num-input mono', { type: 'number', value: '1366' }, workshopCard);
  make('input', 'tuning-max-elements', 'text-input tuning-num-input mono', { type: 'number', value: '250' }, workshopCard);
  make('input', 'tuning-max-depth', 'text-input tuning-num-input mono', { type: 'number', value: '25' }, workshopCard);
  make('input', 'tuning-ax-timeout', 'text-input tuning-num-input mono', { type: 'number', value: '1000' }, workshopCard);

  const sandbox = {
    window: null,
    document: doc,
    navigator: {
      language: lang,
      clipboard: {
        async writeText(text) {
          clipboardWrites.push(String(text));
        },
      },
    },
    URL,
    URLSearchParams,
    Headers,
    Blob,
    performance: { now: () => Date.now() },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    requestAnimationFrame: (cb) => cb(),
    cancelAnimationFrame: () => {},
    fetch: fetchHandler,
    console,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.location = { href: 'http://127.0.0.1:54267/settings', search: '' };
  sandbox.__AGY_CU_BOOT__ = { language: lang, version: '0.3.19', token: 'admin-tok' };
  sandbox.addEventListener = (type, fn) => {
    if (!winListeners.has(type)) winListeners.set(type, []);
    winListeners.get(type).push(fn);
  };
  sandbox.removeEventListener = () => {};

  vm.createContext(sandbox);
  runPageScripts('settings.html', sandbox);

  return { sandbox, doc, clipboardWrites, winListeners };
}

test('SHARED.computeContainRect computes exact contain geometry and handles edge cases safely', () => {
  const { sandbox } = loadSharedAndI18n();
  const { computeContainRect } = sandbox.AgyCuShared;
  assert.equal(typeof computeContainRect, 'function');

  // Wide source inside 400x300 viewport -> 400x200 centered vertically
  assert.deepEqual({ ...computeContainRect(400, 300, 1600, 800) }, {
    left: 0,
    top: 50,
    width: 400,
    height: 200,
    scale: 0.25,
  });

  // Tall source inside 400x300 viewport -> 150x300 centered horizontally
  assert.deepEqual({ ...computeContainRect(400, 300, 400, 800) }, {
    left: 125,
    top: 0,
    width: 150,
    height: 300,
    scale: 0.375,
  });

  // Exact aspect match -> fills viewport with no letterboxing
  assert.deepEqual({ ...computeContainRect(400, 300, 800, 600) }, {
    left: 0,
    top: 0,
    width: 400,
    height: 300,
    scale: 0.5,
  });

  // Invalid/zero viewport -> safe zero box (no NaN / Infinity)
  assert.deepEqual({ ...computeContainRect(0, 300, 800, 600) }, {
    left: 0,
    top: 0,
    width: 0,
    height: 0,
    scale: 1,
  });
  assert.deepEqual({ ...computeContainRect(NaN, -10, 800, 600) }, {
    left: 0,
    top: 0,
    width: 0,
    height: 0,
    scale: 1,
  });

  // Missing source dims -> fills viewport with scale=1
  assert.deepEqual({ ...computeContainRect(400, 300, 0, 0) }, {
    left: 0,
    top: 0,
    width: 400,
    height: 300,
    scale: 1,
  });

  // Verify shared.js reuses computeContainRect inside createVirtualCursorOverlay
  const sharedSrc = readUi('shared.js');
  assert.match(sharedSrc, /computeContainRect\(boxW,\s*boxH,/);
});

test('SHARED.ICONS exposes all 7 Section III icons while preserving all existing icons', () => {
  const { sandbox } = loadSharedAndI18n();
  const { ICONS } = sandbox.AgyCuShared;

  const existingIcons = [
    'pause', 'play', 'stop', 'expand', 'restore', 'pin', 'camera',
    'copyImg', 'popout', 'close', 'focus', 'toDisplay', 'toMain', 'zoomIn', 'zoomOut',
  ];
  const newIcons = ['record', 'stopRecord', 'xray', 'export', 'finder', 'sparkles', 'refresh'];

  for (const name of [...existingIcons, ...newIcons]) {
    assert.equal(typeof ICONS[name], 'string', `Expected SHARED.ICONS.${name} to be a string`);
    assert.match(ICONS[name], /^<svg\s[\s\S]*<\/svg>$/, `SHARED.ICONS.${name} must be a valid SVG markup string`);
  }
});

test('i18n.js has 100% zh-CN/en parity across all Section III (#8/#9/#10/#11) keys and preserves UI hygiene', () => {
  const i18nSrc = readUi('i18n.js');
  const { sandbox } = loadSharedAndI18n({ lang: 'zh-CN' });
  const I18N = sandbox.AgyCuI18n;

  const dictMatch = i18nSrc.match(/'zh-CN':\s*\{([\s\S]*?)\n    \},\n\n    en:\s*\{([\s\S]*?)\n    \},\n  \};/);
  assert.ok(dictMatch, 'Expected zh-CN and en dictionaries in i18n.js');
  const extractKeys = (block) => [...block.matchAll(/^\s*'([^']+)':/gm)].map((m) => m[1]);
  const zhKeys = extractKeys(dictMatch[1]);
  const enKeys = extractKeys(dictMatch[2]);
  const zhSet = new Set(zhKeys);
  const enSet = new Set(enKeys);

  assert.equal(zhKeys.length, zhSet.size, 'zh-CN dictionary must have no duplicate keys');
  assert.equal(enKeys.length, enSet.size, 'en dictionary must have no duplicate keys');
  assert.deepEqual(zhKeys.filter((k) => !enSet.has(k)), [], 'Every zh-CN key must exist in en');
  assert.deepEqual(enKeys.filter((k) => !zhSet.has(k)), [], 'Every en key must exist in zh-CN');

  const requiredSection3Keys = [
    // #8
    'pip.ui.tip_record_start', 'pip.ui.tip_record_stop', 'pip.ui.toast_rec_started',
    'pip.ui.toast_rec_stopped', 'pip.ui.toast_rec_fail', 'pip.ui.btn_reveal_finder',
    'pip.menu.start_recording', 'pip.menu.stop_recording', 'aux.rec_start', 'aux.rec_stop',
    'aux.rec_macos_only', 'aux.rec_reveal', 'aux.rec_saved', 'aux.rec_fail',
    // #9
    'aux.timeline.badge_fg', 'aux.timeline.badge_err', 'aux.timeline.badge_clip',
    'aux.timeline.badge_kill', 'aux.timeline.export_steps', 'aux.timeline.export_script',
    'aux.timeline.export_copied', 'aux.timeline.export_empty', 'aux.timeline.export_fail',
    'aux.timeline.filmstrip_title', 'aux.sse_live',
    // #10
    'aux.xray.toggle', 'aux.xray.refresh', 'aux.xray.loading', 'aux.xray.empty',
    'aux.xray.error', 'aux.xray.copied', 'aux.xray.hint',
    // #11
    'settings.driver.title', 'settings.driver.sub', 'settings.driver.refresh',
    'settings.driver.offline_title', 'settings.driver.channel_title',
    'settings.driver.apply_update', 'settings.driver.apply_confirm',
    'settings.driver.selftest_run', 'settings.driver.diagnose_run',
    'settings.cursor_workshop.title', 'settings.cursor_workshop.style_signature_arc',
    'settings.cursor_workshop.timing_steady', 'settings.cursor_workshop.effect_trail',
    'settings.cursor_workshop.reset',
    // P3 missing pip.act.* bilingual keys (+ move_cursor)
    'pip.act.kill_app', 'pip.act.bring_to_front', 'pip.act.clipboard_read',
    'pip.act.clipboard_write', 'pip.act.get_desktop_state', 'pip.act.zoom',
    'pip.act.move_cursor',
  ];

  for (const key of requiredSection3Keys) {
    I18N.setLang('zh-CN');
    const zhVal = I18N.t(key);
    assert.ok(zhVal && zhVal !== key, `Missing zh-CN translation for ${key}`);
    I18N.setLang('en');
    const enVal = I18N.t(key);
    assert.ok(enVal && enVal !== key, `Missing en translation for ${key}`);
  }

  for (const tool of ['kill_app', 'bring_to_front', 'clipboard_read', 'clipboard_write', 'get_desktop_state', 'zoom', 'move_cursor']) {
    I18N.setLang('zh-CN');
    const zhLabel = I18N.formatActionLabel(tool, 'Notes', false);
    assert.ok(zhLabel.includes('Notes') && !zhLabel.includes(tool), `zh-CN formatActionLabel must localize ${tool}`);
    I18N.setLang('en');
    const enLabel = I18N.formatActionLabel(tool, 'Notes', false);
    assert.ok(enLabel.includes('Notes') && !enLabel.includes(tool), `en formatActionLabel must localize ${tool}`);
  }

  // Zero ES module syntax & zero forbidden strings in owned files
  for (const file of ['shared.js', 'i18n.js', 'settings.js']) {
    const src = readUi(file);
    assert.doesNotMatch(src, /^\s*(import|export)\s+/m, `${file} must remain classic IIFE`);
    assert.doesNotMatch(src, /\/Users\/lu|Powertools/, `${file} must not contain private paths or forbidden brand text`);
  }
  for (const file of ['settings.html', 'settings.css']) {
    const src = readUi(file);
    assert.doesNotMatch(src, /\/Users\/lu|Powertools/, `${file} must not contain private paths or forbidden brand text`);
  }
});

test('Settings HTML preserves strict 4-tab invariant and package.json version lockstep', () => {
  const html = readUi('settings.html');
  const settingsJs = readUi('settings.js');
  const pkgVersion = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).version;
  const escapedVer = pkgVersion.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  const tabMatches = [...html.matchAll(/class="nav-item[^"]*"\s+data-tab="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(tabMatches, ['overview', 'preview', 'mcp', 'host'], 'Settings must strictly retain the existing 4 tabs');

  const panelMatches = [...html.matchAll(/<section\s+id="tab-([^"]+)"\s+class="tab-panel/g)].map((m) => m[1]);
  assert.deepEqual(panelMatches, ['overview', 'preview', 'mcp', 'host']);

  // Verify #card-driver-cockpit is inside #tab-overview and #card-cursor-workshop is inside #tab-preview
  const overviewStart = html.indexOf('id="tab-overview"');
  const previewStart = html.indexOf('id="tab-preview"');
  const mcpStart = html.indexOf('id="tab-mcp"');
  const cockpitPos = html.indexOf('id="card-driver-cockpit"');
  const workshopPos = html.indexOf('id="card-cursor-workshop"');
  assert.ok(cockpitPos > overviewStart && cockpitPos < previewStart, '#card-driver-cockpit must live inside #tab-overview');
  assert.ok(workshopPos > previewStart && workshopPos < mcpStart, '#card-cursor-workshop must live inside #tab-preview');

  // Version literals stay in lockstep with package.json
  assert.match(html, new RegExp(`id="nav-version"[^>]*>v${escapedVer}<`));
  assert.match(html, new RegExp(`id="about-version"[^>]*>v${escapedVer}<`));
  assert.match(settingsJs, new RegExp(`'${escapedVer}'`));
});

test('Driver Runtime Cockpit hydrates, switches channel, enforces 2-step update, runs manual 4-check self-test & diagnose + copy', async () => {
  const calls = [];
  let driverPayload = {
    ok: true,
    available: true,
    version: '0.73.0',
    update: {
      current_version: '0.73.0',
      latest_version: '0.74.0',
      update_available: true,
      current_channel: 'stable',
      selected_channel: 'stable',
      error: null,
    },
    channel: { current_channel: 'stable', selected_channel: 'stable' },
    permissions: {
      accessibility: true,
      screen_recording: true,
      daemon_running: true,
      source: {
        bundle_id: 'com.trycua.driver',
        responsible_bundle_id: 'com.trycua.driver',
      },
    },
    config: {
      cursor: {
        style: 'signature_arc',
        timing: 'steady',
        effects: { trail: 'default', glow: 'on', magnet: 'default', ripple: 'default', squish: 'off' },
        badges: 'minimal',
        rotate: 'heading',
        float: 'on',
        halo: 'on',
      },
    },
    themes: ['cua.default', 'cua.neon'],
  };

  const { doc, clipboardWrites } = createSettingsHarness({
    fetchHandler: async (url, opts = {}) => {
      const method = (opts.method || 'GET').toUpperCase();
      const body = opts.body ? JSON.parse(opts.body) : null;
      calls.push({ method, url, body });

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
            profileSets: { desktop: [], 'desktop+browser': [], minimal: [] },
          }),
        };
      }
      if (url.startsWith('/api/diagnostics')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            version: '0.3.19',
            platform: 'darwin',
            bridge: { binaryFound: true, binaryPath: '/usr/local/bin/cua-driver', serverInfo: { version: '0.73.0' } },
            permissions: { accessibility: true, screenRecording: true },
            pip: { supported: true, visible: false, nativeScreenCaptureAccess: true },
            cdp: { enabled: true, mounted: true, cdpPort: 50011 },
          }),
        };
      }
      if (url.startsWith('/api/driver/status')) {
        return { ok: true, status: 200, json: async () => structuredClone(driverPayload) };
      }
      if (url === '/api/driver/channel') {
        driverPayload.channel.selected_channel = body.channel;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            channel: { current_channel: 'stable', selected_channel: body.channel },
          }),
        };
      }
      if (url === '/api/driver/update') {
        driverPayload.version = '0.74.0';
        driverPayload.update.current_version = '0.74.0';
        driverPayload.update.update_available = false;
        driverPayload.channel.current_channel = driverPayload.channel.selected_channel;
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, updated: true, newVersion: '0.74.0' }),
        };
      }
      if (url === '/api/driver/test') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            passed: false,
            exitCode: 1,
            result: {
              checks: [
                { name: 'permissions', passed: true },
                { name: 'screen', passed: true },
                { name: 'pointer', passed: true },
                { name: 'typing', passed: false, detail: 'TextEdit timed out' },
              ],
            },
            stdout: 'permissions: PASS\nscreen: PASS\npointer: PASS\ntyping: FAIL',
          }),
        };
      }
      if (url === '/api/driver/diagnose') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            exitCode: 0,
            report: 'cua-driver diagnose report\ndaemon=running\nbundle=com.trycua.driver',
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });

  await flushMicrotasks();
  await flushMicrotasks();

  // 1. Hydrated cleanly and NEVER auto-ran POST /api/driver/test
  assert.equal(doc.getElementById('driver-cockpit-version').textContent, 'v0.73.0');
  assert.equal(doc.getElementById('driver-tcc-bundle').textContent, 'com.trycua.driver');
  assert.equal(doc.getElementById('driver-tcc-responsible').textContent, 'com.trycua.driver');
  assert.equal(doc.getElementById('btn-driver-apply-update').classList.contains('hidden'), false);
  assert.equal(calls.some((c) => c.url === '/api/driver/test'), false, 'Self-test MUST NOT auto-run on page open');

  // 2. Refresh button hits /api/driver/status?force=1
  doc.getElementById('btn-driver-refresh').click();
  await flushMicrotasks();
  assert.equal(calls.some((c) => c.url === '/api/driver/status?force=1'), true);

  // 3. Switch channel stable -> nightly
  const nightlyBtn = doc.querySelector('#driver-channel-segmented [data-channel="nightly"]');
  nightlyBtn.click();
  await flushMicrotasks();
  const channelCall = calls.find((c) => c.url === '/api/driver/channel');
  assert.deepEqual(channelCall?.body, { channel: 'nightly' });
  assert.equal(nightlyBtn.classList.contains('active'), true);

  // 4. 2-step confirm Apply Upgrade: click 1 arms, click 2 posts { apply: true }
  const applyBtn = doc.getElementById('btn-driver-apply-update');
  applyBtn.click();
  assert.equal(applyBtn.classList.contains('armed'), true);
  assert.equal(calls.some((c) => c.url === '/api/driver/update'), false, 'First click must only arm confirmation');

  applyBtn.click();
  await flushMicrotasks();
  await flushMicrotasks();
  const updateCall = calls.find((c) => c.url === '/api/driver/update');
  assert.deepEqual(updateCall?.body, { apply: true });
  assert.equal(doc.getElementById('driver-cockpit-version').textContent, 'v0.74.0');
  assert.equal(applyBtn.classList.contains('hidden'), true);

  // 5. Manual 4-check self-test renders structured pass/fail pills + raw details
  doc.getElementById('btn-driver-selftest').click();
  await flushMicrotasks();
  assert.equal(doc.getElementById('driver-check-permissions').classList.contains('pass'), true);
  assert.equal(doc.getElementById('driver-check-screen').classList.contains('pass'), true);
  assert.equal(doc.getElementById('driver-check-pointer').classList.contains('pass'), true);
  assert.equal(doc.getElementById('driver-check-typing').classList.contains('fail'), true);
  assert.equal(doc.getElementById('driver-selftest-details').classList.contains('hidden'), false);
  assert.match(doc.getElementById('driver-selftest-raw').textContent, /typing: FAIL/);

  // 6. Deep Diagnose + Copy
  doc.getElementById('btn-driver-diagnose').click();
  await flushMicrotasks();
  assert.equal(doc.getElementById('driver-diagnose-details').classList.contains('hidden'), false);
  assert.equal(doc.getElementById('driver-diagnose-details').open, true);
  assert.match(doc.getElementById('driver-diagnose-output').textContent, /cua-driver diagnose report/);
  const copyBtn = doc.getElementById('btn-driver-diagnose-copy');
  assert.equal(copyBtn.classList.contains('hidden'), false);
  copyBtn.click();
  await flushMicrotasks();
  assert.equal(clipboardWrites.length, 1);
  assert.match(clipboardWrites[0], /bundle=com\.trycua\.driver/);
});

test('Driver Cockpit & Virtual Cursor Workshop enter clean offline state when cua-driver is unavailable', async () => {
  const { doc } = createSettingsHarness({
    fetchHandler: async (url) => {
      if (url === '/api/settings') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            settings: {
              language: 'en',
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
            profileSets: { desktop: [], 'desktop+browser': [], minimal: [] },
          }),
        };
      }
      if (url.startsWith('/api/diagnostics')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, version: '0.3.19', platform: 'darwin', bridge: { binaryFound: false } }) };
      }
      if (url.startsWith('/api/driver/status')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, available: false }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });

  await flushMicrotasks();
  await flushMicrotasks();

  assert.equal(doc.getElementById('driver-cockpit-offline').classList.contains('hidden'), false);
  assert.equal(doc.getElementById('cursor-workshop-banner').classList.contains('hidden'), false);
  assert.equal(doc.getElementById('btn-driver-refresh').disabled, false, 'Refresh must stay enabled to recover');
  assert.equal(doc.getElementById('btn-driver-check-update').disabled, true);
  assert.equal(doc.getElementById('btn-driver-selftest').disabled, true);
  assert.equal(doc.getElementById('btn-driver-diagnose').disabled, true);
  assert.equal(doc.getElementById('btn-cursor-reset').disabled, true);
  assert.equal(doc.getElementById('tuning-cursor-enabled').disabled, true);
  assert.equal(doc.getElementById('tuning-image-quality').disabled, true);
  assert.equal(doc.getElementById('tuning-max-dim').disabled, true);
  assert.equal(doc.getElementById('tuning-max-elements').disabled, true);
  assert.equal(doc.getElementById('tuning-max-depth').disabled, true);
  assert.equal(doc.getElementById('tuning-ax-timeout').disabled, true);
  for (const btn of doc.querySelectorAll('#driver-channel-segmented .compact-seg-btn')) {
    assert.equal(btn.disabled, true);
  }
  for (const btn of doc.querySelectorAll('#cursor-badges-segmented [data-cursor-badges]')) {
    assert.equal(btn.disabled, true);
  }
  for (const btn of doc.querySelectorAll('#tuning-image-format [data-image-format]')) {
    assert.equal(btn.disabled, true);
  }
});

test('Driver Runtime Tuning & Cursor Badges mutates 0.88+ config via /api/driver/config, resets defaults, and rolls back fail-closed on API error', async () => {
  const posted = [];
  let failNext = false;
  const makeDefaultTuning = () => ({
    agentCursorEnabled: true,
    cursorBadges: 'minimal',
    imageFormat: 'png',
    imageQuality: 85,
    maxImageDimension: 1366,
    windowState: { maxDepth: 25, maxElements: 250, timeoutMs: 1000 },
  });
  let tuningState = makeDefaultTuning();

  const { doc } = createSettingsHarness({
    fetchHandler: async (url, opts = {}) => {
      const body = opts.body ? JSON.parse(opts.body) : null;
      if (url === '/api/settings') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            settings: {
              language: 'en',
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
            profileSets: { desktop: [], 'desktop+browser': [], minimal: [] },
          }),
        };
      }
      if (url.startsWith('/api/diagnostics')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, version: '0.8.0', platform: 'darwin', bridge: { binaryFound: true } }) };
      }
      if (url.startsWith('/api/driver/status')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            available: true,
            version: '0.88.2',
            versionSupported: true,
            update: { update_available: false, current_version: '0.88.2', latest_version: '0.88.2' },
            channel: { current_channel: 'stable', selected_channel: 'stable' },
            config: structuredClone(tuningState),
          }),
        };
      }
      if (url === '/api/driver/config') {
        posted.push(body);
        if (failNext) {
          failNext = false;
          return { ok: false, status: 400, json: async () => ({ ok: false, error: 'INVALID_DRIVER_CONFIG' }) };
        }
        if (body.reset) {
          tuningState = makeDefaultTuning();
        } else {
          if (typeof body.agentCursorEnabled === 'boolean') tuningState.agentCursorEnabled = body.agentCursorEnabled;
          if (body.cursorBadges) tuningState.cursorBadges = body.cursorBadges;
          if (body.imageFormat) tuningState.imageFormat = body.imageFormat;
          if (body.imageQuality !== undefined) tuningState.imageQuality = body.imageQuality;
          if (body.maxImageDimension !== undefined) tuningState.maxImageDimension = body.maxImageDimension;
          if (body.windowState) tuningState.windowState = { ...tuningState.windowState, ...body.windowState };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true, config: structuredClone(tuningState) }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });

  await flushMicrotasks();
  await flushMicrotasks();

  // Initial hydration: PNG disables JPEG quality slider and status pill shows format + max dimension
  assert.equal(doc.getElementById('cursor-workshop-status').textContent, 'PNG · 1366px');
  assert.equal(doc.getElementById('tuning-cursor-enabled').checked, true);
  assert.equal(doc.getElementById('tuning-image-quality').disabled, true);
  assert.equal(doc.getElementById('row-tuning-image-quality').classList.contains('row-disabled'), true);

  // agentCursorEnabled -> false
  const cursorToggle = doc.getElementById('tuning-cursor-enabled');
  cursorToggle.checked = false;
  cursorToggle.dispatchEvent('change');
  await flushMicrotasks();
  assert.deepEqual(posted.at(-1), { agentCursorEnabled: false });
  assert.equal(cursorToggle.checked, false);

  // cursorBadges -> verbose
  const verboseBtn = doc.querySelector('#cursor-badges-segmented [data-cursor-badges="verbose"]');
  verboseBtn.click();
  await flushMicrotasks();
  assert.deepEqual(posted.at(-1), { cursorBadges: 'verbose' });
  assert.equal(verboseBtn.classList.contains('active'), true);

  // imageFormat -> jpeg (unlocks imageQuality slider)
  const jpegBtn = doc.querySelector('#tuning-image-format [data-image-format="jpeg"]');
  jpegBtn.click();
  await flushMicrotasks();
  assert.deepEqual(posted.at(-1), { imageFormat: 'jpeg' });
  assert.equal(jpegBtn.classList.contains('active'), true);
  assert.equal(doc.getElementById('tuning-image-quality').disabled, false);
  assert.equal(doc.getElementById('row-tuning-image-quality').classList.contains('row-disabled'), false);

  // imageQuality -> 78
  const qualityEl = doc.getElementById('tuning-image-quality');
  qualityEl.value = '78';
  qualityEl.dispatchEvent('input');
  assert.equal(doc.getElementById('tuning-image-quality-val').textContent, '78');
  qualityEl.dispatchEvent('change');
  await flushMicrotasks();
  assert.deepEqual(posted.at(-1), { imageQuality: 78 });

  // maxImageDimension -> 1600
  const maxDimEl = doc.getElementById('tuning-max-dim');
  maxDimEl.value = '1600';
  maxDimEl.dispatchEvent('change');
  await flushMicrotasks();
  assert.deepEqual(posted.at(-1), { maxImageDimension: 1600 });
  assert.equal(doc.getElementById('cursor-workshop-status').textContent, 'JPEG · 1600px');

  // windowState.maxElements / maxDepth / timeoutMs
  const maxElemEl = doc.getElementById('tuning-max-elements');
  maxElemEl.value = '400';
  maxElemEl.dispatchEvent('change');
  await flushMicrotasks();
  assert.deepEqual(posted.at(-1), { windowState: { maxElements: 400 } });

  const maxDepthEl = doc.getElementById('tuning-max-depth');
  maxDepthEl.value = '15';
  maxDepthEl.dispatchEvent('change');
  await flushMicrotasks();
  assert.deepEqual(posted.at(-1), { windowState: { maxDepth: 15 } });

  const axTimeoutEl = doc.getElementById('tuning-ax-timeout');
  axTimeoutEl.value = '2500';
  axTimeoutEl.dispatchEvent('change');
  await flushMicrotasks();
  assert.deepEqual(posted.at(-1), { windowState: { timeoutMs: 2500 } });

  // Fail-closed rollback when server rejects a mutation
  failNext = true;
  const offBtn = doc.querySelector('#cursor-badges-segmented [data-cursor-badges="off"]');
  offBtn.click();
  await flushMicrotasks();
  assert.equal(verboseBtn.classList.contains('active'), true, 'Active cursorBadges must roll back to verbose');
  assert.equal(offBtn.classList.contains('active'), false);
  assert.equal(doc.getElementById('toast').classList.contains('error'), true);
  assert.match(doc.getElementById('toast').textContent, /INVALID_DRIVER_CONFIG/);

  // Reset Defaults
  doc.getElementById('btn-cursor-reset').click();
  await flushMicrotasks();
  assert.deepEqual(posted.at(-1), { reset: true });
  assert.equal(doc.getElementById('tuning-cursor-enabled').checked, true);
  assert.equal(
    doc.querySelector('#cursor-badges-segmented [data-cursor-badges="minimal"]').classList.contains('active'),
    true,
  );
  assert.equal(
    doc.querySelector('#tuning-image-format [data-image-format="png"]').classList.contains('active'),
    true,
  );
  assert.equal(doc.getElementById('tuning-max-dim').value, '1366');
  assert.equal(doc.getElementById('tuning-max-elements').value, '250');
  assert.equal(doc.getElementById('tuning-max-depth').value, '25');
  assert.equal(doc.getElementById('tuning-ax-timeout').value, '1000');
});

test('P2-3/P2-4 normalizeSelfTestResult classifies screen_recording/rec/capture under permissions before screen_read with fail-closed aggregation, and guards non-JSON responses', async () => {
  let testCase = 'recording_fail';
  const { doc } = createSettingsHarness({
    lang: 'en',
    fetchHandler: async (url) => {
      if (url === '/api/settings') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            settings: {
              language: 'en',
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
            profileSets: { desktop: [], 'desktop+browser': [], minimal: [] },
          }),
        };
      }
      if (url.startsWith('/api/diagnostics')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, version: '0.3.20', platform: 'darwin', bridge: { binaryFound: true } }) };
      }
      if (url.startsWith('/api/driver/status')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            available: true,
            version: '0.73.0',
            update: { update_available: false, current_version: '0.73.0', latest_version: '0.73.0' },
            channel: { current_channel: 'stable', selected_channel: 'stable' },
            config: { cursor: { style: 'signature_arc', timing: 'steady' } },
          }),
        };
      }
      if (url === '/api/driver/test') {
        if (testCase === 'recording_fail') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              passed: false,
              exitCode: 1,
              result: {
                checks: [
                  { name: 'accessibility', passed: true },
                  { name: 'screen_recording', passed: false },
                  { name: 'screen_read', passed: true },
                  { name: 'pointer_probe', status: 'skipped' },
                  { name: 'pointer_click', passed: true },
                  { name: 'typing', passed: true },
                ],
              },
            }),
          };
        }
        if (testCase === 'rec_capture_obj') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              passed: false,
              exitCode: 1,
              checks: {
                accessibility: 'pass',
                screen_rec: 'skip',
                screen_capture: 'fail',
                screen_read: 'pass',
                pointer: 'pass',
                typing: 'skip',
              },
            }),
          };
        }
        // Malformed non-JSON 502 error response
        return {
          ok: false,
          status: 502,
          json: async () => {
            throw new SyntaxError('Unexpected token <');
          },
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });

  await flushMicrotasks();
  await flushMicrotasks();

  // Case 1: Array checks — screen_recording fails under permissions (NOT screen), screen_read passes, skip beats pass on pointer
  doc.getElementById('btn-driver-selftest').click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(doc.getElementById('driver-check-permissions').classList.contains('fail'), true, 'screen_recording fail must aggregate into permissions');
  assert.equal(doc.getElementById('driver-check-screen').classList.contains('pass'), true, 'screen_read pass must remain intact on screen pill');
  assert.equal(doc.getElementById('driver-check-pointer').classList.contains('skip'), true, 'skip must beat pass on fail-closed aggregation');
  assert.equal(doc.getElementById('driver-check-typing').classList.contains('pass'), true);

  // Case 2: Object checks — screen_rec (skip) + screen_capture (fail) + accessibility (pass) -> permissions fail, screen_read -> screen pass
  testCase = 'rec_capture_obj';
  doc.getElementById('btn-driver-selftest').click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(doc.getElementById('driver-check-permissions').classList.contains('fail'), true, 'fail must beat skip and pass on permissions');
  assert.equal(doc.getElementById('driver-check-screen').classList.contains('pass'), true);
  assert.equal(doc.getElementById('driver-check-pointer').classList.contains('pass'), true);
  assert.equal(doc.getElementById('driver-check-typing').classList.contains('skip'), true);

  // Case 3: Non-JSON 502 response handled cleanly via .json().catch(() => ({})) -> HTTP 502 error toast
  testCase = 'bad_json_502';
  doc.getElementById('btn-driver-selftest').click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(doc.getElementById('toast').classList.contains('error'), true);
  assert.match(doc.getElementById('toast').textContent, /HTTP 502/);
});

test('Settings UI/UX polish: no split dividers before subpanels, recessed well tokens, 2-col effects/pair grids, consolidated doctor, no duplicate language row', () => {
  const html = readUi('settings.html');
  const css = readUi('settings.css');

  // 1. Both subpanels in #card-driver-cockpit must be preceded by .row-item.row-has-subpanel (zero split divider)
  const hasSubpanelMatches = [...html.matchAll(/class="row-item row-has-subpanel"/g)];
  assert.equal(hasSubpanelMatches.length, 2, 'self-test and diagnose header rows must both use .row-has-subpanel');
  assert.match(css, /\.row-item\.row-has-subpanel\s*\{[^}]*border-bottom:\s*0/);
  assert.match(css, /\.driver-subpanel\s*\{[^}]*padding:\s*2px 20px 17px/);

  // 2. Recessed --s-well tokens and 2-column grids for effects + float/halo pair
  assert.match(css, /--s-well:/);
  assert.match(css, /\.cursor-effects-list\s*\{[^}]*grid-template-columns:\s*repeat\(2,/);
  assert.match(css, /\.cursor-pair-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,/);

  // 3. Doctor consolidated inside #card-driver-cockpit and duplicate Tab 4 #set-language select removed
  const cockpitStart = html.indexOf('id="card-driver-cockpit"');
  const previewStart = html.indexOf('id="tab-preview"');
  const doctorPos = html.indexOf('id="btn-run-doctor"');
  assert.ok(doctorPos > cockpitStart && doctorPos < previewStart, '#btn-run-doctor must live inside #card-driver-cockpit');
  assert.equal(html.includes('id="set-language"'), false, 'duplicate Tab 4 language select must be removed');

  // 4. Collapsible permissions card & copyable TCC cells present
  assert.match(html, /id="perm-summary-pill"/);
  assert.match(html, /id="btn-perm-toggle"/);
  assert.match(html, /data-copy-tcc="bundle"/);
  assert.match(html, /data-copy-tcc="responsible"/);
  assert.match(html, /id="driver-tcc-input-monitoring"/);
  assert.match(html, /id="driver-tcc-secure-input"/);

  // 5. All new i18n keys present in both zh-CN and en
  const i18nSrc = readUi('i18n.js');
  for (const key of [
    'perm.summary.all_ready',
    'perm.summary.needs_attention',
    'perm.summary.expand',
    'perm.summary.collapse',
    'settings.driver.doctor_btn',
    'settings.driver.tcc_copied',
    'settings.driver.tcc_copy_tip',
    'settings.driver.tcc_input_mon',
    'settings.driver.tcc_input_mon_tip',
    'settings.driver.tcc_input_mon_granted',
    'settings.driver.tcc_input_mon_optional',
    'settings.driver.tcc_secure_input',
    'settings.driver.tcc_secure_input_tip',
    'settings.driver.tcc_secure_input_inactive',
    'settings.driver.tcc_secure_input_active',
    'settings.cursor_workshop.motion_toggles_title',
    'settings.cursor_workshop.motion_toggles_desc',
  ]) {
    const matches = [...i18nSrc.matchAll(new RegExp(`'${key.replace(/\./g, '\\.')}'`, 'g'))];
    assert.equal(matches.length, 2, `i18n key ${key} must appear in both zh-CN and en`);
  }
});

test('Settings UX behavior: auto-collapses permissions when 3/3 ready, non-blocking driver load, smart KPI jump, keyboard shortcuts & TCC click-to-copy', async () => {
  let resolveDriverStatus;
  let updateCheckCalled = false;

  const { doc, clipboardWrites, winListeners } = createSettingsHarness({
    fetchHandler: async (url) => {
      if (url.startsWith('/api/settings')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            hostLanguage: 'zh-CN',
            settings: {
              language: 'zh-CN',
              toolProfile: 'desktop',
              extraTools: [],
              disableTools: [],
              autoPip: true,
              streamFormat: 'jpeg',
              jpegQuality: 82,
              compactDimension: 680,
              expandedDimension: 1600,
              defaultFps: 'auto',
              autoFollow: true,
              virtualDisplayWidth: 1280,
              virtualDisplayHeight: 800,
              virtualDisplayName: 'Agent Desktop',
              leftSidebarEntry: true,
              autoCheckUpdates: true,
            },
            defaults: {},
            toolsCatalog: [],
            profileSets: { desktop: [], 'desktop+browser': [], minimal: [] },
          }),
        };
      }
      if (url.startsWith('/api/diagnostics')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            version: '0.3.22',
            platform: 'darwin',
            bridge: { binaryFound: true, binaryPath: '/usr/local/bin/cua-driver', serverInfo: { version: '0.73.0' } },
            permissions: { accessibility: true, screenRecording: true },
            pip: { supported: true, visible: false, nativeScreenCaptureAccess: true },
            cdp: { enabled: true, mounted: true, cdpPort: 50011 },
          }),
        };
      }
      if (url.startsWith('/api/driver/status')) {
        return new Promise((resolve) => {
          resolveDriverStatus = () =>
            resolve({
              ok: true,
              status: 200,
              json: async () => ({
                ok: true,
                available: true,
                version: '0.73.0',
                channel: { current_channel: 'stable', selected_channel: 'stable' },
                permissions: {
                  accessibility: true,
                  screen_recording: true,
                  daemon_running: true,
                  source: { bundle_id: 'com.trycua.driver', responsible_bundle_id: 'com.trycua.driver' },
                },
                config: { cursor: { style: 'signature_arc', timing: 'steady', effects: {} } },
                themes: ['cua.default'],
              }),
            });
        });
      }
      if (url.startsWith('/api/update/check')) {
        updateCheckCalled = true;
        return { ok: true, status: 200, json: async () => ({ ok: true, hasUpdate: false, currentVersion: '0.3.22' }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });

  const permCard = doc.getElementById('card-permissions');

  await flushMicrotasks();
  await flushMicrotasks();
  await flushMicrotasks();

  // 1. Non-blocking startup: /api/update/check must fire BEFORE slow /api/driver/status finishes!
  assert.equal(updateCheckCalled, true, 'plugin update check must not be blocked by slow /api/driver/status');
  // 2. Permissions auto-collapsed when 3/3 ready, manual toggle expands, and PiP hide buttons disabled when not visible
  assert.equal(permCard.classList.contains('is-collapsed'), true, '3/3 ready permissions must auto-collapse');
  doc.getElementById('btn-perm-toggle').click();
  assert.equal(permCard.classList.contains('is-collapsed'), false, 'manual toggle must expand permissions card');
  assert.equal(doc.getElementById('btn-overview-pip-hide').disabled, true, 'Hide PiP button must be disabled when PiP not visible');

  // Resolve slow driver status
  resolveDriverStatus();
  await flushMicrotasks();
  await flushMicrotasks();

  // 3. Clicking copyable TCC Bundle ID copies to clipboard
  doc.querySelector('[data-copy-tcc="bundle"]').click();
  await flushMicrotasks();
  assert.deepEqual(clipboardWrites, ['com.trycua.driver']);

  // 4. Keyboard shortcut Cmd+2 switches to preview tab
  const keyListeners = winListeners.get('keydown') || [];
  let prevented = false;
  for (const fn of keyListeners) {
    fn({ key: '2', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, preventDefault: () => { prevented = true; } });
  }
  assert.equal(prevented, true);
  assert.equal(doc.getElementById('tab-preview').classList.contains('hidden'), false, 'Cmd+2 must switch to preview tab');
  assert.equal(doc.getElementById('tab-overview').classList.contains('hidden'), true);
});

test('v0.3.23 host theme alignment: Settings & Aux Pane CSS inherit Antigravity --primary/--card-border/--success/--warning/--error without hardcoded blue overrides', () => {
  const settingsCss = readUi('settings.css');
  const stylesCss = readUi('styles.css');

  // Settings CSS must bind primary accent, foreground, borders, and semantic tones to host variables
  assert.match(settingsCss, /--s-accent:\s*var\(--primary,/);
  assert.match(settingsCss, /--s-accent-fg:\s*var\(--primary-foreground,/);
  assert.match(settingsCss, /--s-border:\s*var\(--card-border,\s*var\(--border,/);
  assert.match(settingsCss, /--s-live:\s*var\(--success,/);
  assert.match(settingsCss, /--s-warn:\s*var\(--warning,/);
  assert.match(settingsCss, /--s-danger:\s*var\(--error,\s*var\(--destructive,/);

  // Aux Pane / Viewer CSS must match the exact same Antigravity host token inheritance
  assert.match(stylesCss, /--cu-accent:\s*var\(--primary,/);
  assert.match(stylesCss, /--cu-accent-fg:\s*var\(--primary-foreground,/);
  assert.match(stylesCss, /--cu-border:\s*var\(--card-border,\s*var\(--border,/);
  assert.match(stylesCss, /--cu-live:\s*var\(--success,/);
  assert.match(stylesCss, /--cu-warn:\s*var\(--warning,/);
  assert.match(stylesCss, /--cu-danger:\s*var\(--error,\s*var\(--destructive,/);

  // Strip :root fallback declarations and ensure zero hardcoded cyan/sky-blue overrides leak into Settings components
  const settingsWithoutRoot = settingsCss.replace(/:root(?:\[data-theme="light"\])?\s*\{[\s\S]*?\}/g, '');
  assert.doesNotMatch(settingsWithoutRoot, /#38bdf8|#0284c7|#7dd3fc|#0369a1|rgba\(56,\s*189,\s*248/i);
  assert.doesNotMatch(settingsWithoutRoot, /rgba\(52,\s*211,\s*153|rgba\(251,\s*191,\s*36|rgba\(248,\s*113,\s*113/i);
});

test('v0.3.24 Settings header simplification, typography scale, and progressive disclosure', () => {
  const html = readUi('settings.html');
  const css = readUi('settings.css');

  // 1. Streamlined borderless header: no duplicate Back button, no header PiP button, no duplicate section intro
  assert.equal(html.includes('id="btn-back-top"'), false, 'duplicate back button must be removed');
  assert.equal(html.includes('id="btn-nav-pip"'), false, 'duplicate header PiP button must be removed');
  assert.equal(html.includes('class="cu-section-intro"'), false, 'duplicate section title header must be removed');
  assert.match(html, /id="btn-close-header"[^>]*btn-close-icon/);

  // Language switcher relocated into Tab 4 (#tab-host) instead of crowding the sticky header
  const headerHtml = html.slice(0, html.indexOf('</header>'));
  const tabHostHtml = html.slice(html.indexOf('id="tab-host"'));
  assert.equal(headerHtml.includes('id="header-lang-switch"'), false, 'language switcher must not crowd top header');
  assert.equal(tabHostHtml.includes('id="header-lang-switch"'), true, 'language switcher must live cleanly in Tab 4');

  // 2. Upgraded readable typography scale aligned with Antigravity host (16px native shell)
  assert.match(css, /html,\s*body\s*\{[\s\S]*?font-size:\s*15px;/);
  assert.match(css, /\.row-title\s*\{[\s\S]*?font-size:\s*15px;/);
  assert.match(css, /\.row-desc\s*\{[\s\S]*?font-size:\s*14px;/);
  assert.match(css, /\.card-title\s*\{[\s\S]*?font-size:\s*16px;/);
  assert.match(css, /\.nav-item\s*\{[\s\S]*?font-size:\s*15px;/);

  // 3. Progressive disclosure: power-user cards default-collapsed & stream expert knobs folded
  assert.match(html, /id="card-driver-cockpit"\s+class="card is-collapsed"/);
  assert.match(html, /id="card-ops"\s+class="card is-collapsed"/);
  assert.match(html, /id="card-cursor-workshop"\s+class="card is-collapsed"/);
  assert.match(html, /<details id="stream-advanced-fold"/);
});

test('cua-driver 0.84.1 probes: renders optional input_monitoring and secure_event_input_enabled without degrading required TCC status', async () => {
  let permsPayload = {
    accessibility: true,
    screen_recording: true,
    daemon_running: true,
    input_monitoring: true,
    secure_event_input_enabled: false,
    source: { bundle_id: 'com.trycua.driver', responsible_bundle_id: 'com.trycua.driver' },
  };

  const { doc } = createSettingsHarness({
    fetchHandler: async (url) => {
      if (url.startsWith('/api/settings')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            hostLanguage: 'zh-CN',
            settings: { language: 'zh-CN', toolProfile: 'desktop', extraTools: [] },
          }),
        };
      }
      if (url.startsWith('/api/driver/status')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            available: true,
            version: '0.84.1',
            channel: { current_channel: 'stable', selected_channel: 'stable', current_version: '0.84.1' },
            update: { current_version: '0.84.1', latest_version: '0.84.1', update_available: false },
            permissions: permsPayload,
            config: { cursor: { style: 'signature_arc' } },
            themes: [],
            extensions: [],
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });

  await flushMicrotasks();
  await flushMicrotasks();

  // Case 1: input_monitoring=true, secure_event_input_enabled=false
  assert.equal(doc.getElementById('driver-tcc-status').textContent, '辅助功能 ✓ · 录屏 ✓');
  assert.equal(doc.getElementById('driver-tcc-input-monitoring').textContent, '已授权（可选）');
  assert.equal(doc.getElementById('driver-tcc-secure-input').textContent, '未激活');
  assert.equal(doc.getElementById('driver-tcc-secure-input').classList.contains('is-warn'), false);

  // Case 2: input_monitoring=false (optional) + secure_event_input_enabled=true (password field focused)
  // Required TCC status MUST remain green/OK, while secure input highlights with is-warn.
  permsPayload = {
    accessibility: true,
    screen_recording: true,
    daemon_running: true,
    input_monitoring: false,
    secure_event_input_enabled: true,
    source: { bundle_id: 'com.trycua.driver', responsible_bundle_id: 'com.trycua.driver' },
  };
  doc.getElementById('btn-driver-refresh').click();
  await flushMicrotasks();
  await flushMicrotasks();

  assert.equal(doc.getElementById('driver-tcc-status').textContent, '辅助功能 ✓ · 录屏 ✓');
  assert.equal(doc.getElementById('driver-tcc-input-monitoring').textContent, '未授权（可选）');
  assert.equal(doc.getElementById('driver-tcc-secure-input').textContent, '活跃（密码框）');
  assert.equal(doc.getElementById('driver-tcc-secure-input').classList.contains('is-warn'), true);

  // Case 3: Legacy driver (<=0.84.0) omitting both fields or returning null -> degrades cleanly to '--'
  permsPayload = {
    accessibility: true,
    screen_recording: true,
    daemon_running: true,
    secure_event_input_enabled: null,
    source: { bundle_id: 'com.trycua.driver', responsible_bundle_id: 'com.trycua.driver' },
  };
  doc.getElementById('btn-driver-refresh').click();
  await flushMicrotasks();
  await flushMicrotasks();

  assert.equal(doc.getElementById('driver-tcc-input-monitoring').textContent, '--');
  assert.equal(doc.getElementById('driver-tcc-secure-input').textContent, '--');
  assert.equal(doc.getElementById('driver-tcc-secure-input').classList.contains('is-warn'), false);
});

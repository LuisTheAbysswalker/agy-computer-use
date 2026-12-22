import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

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

function createFakeElement(tagName, doc, { id = '', className = '', rect = { left: 0, top: 0, width: 0, height: 0 } } = {}) {
  const listeners = new Map();
  const attrs = new Map();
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
    value: '',
    options: [],
    tabIndex: -1,
    offsetWidth: 10,
    _textContent: '',
    _innerHTML: '',
    _rect: { ...rect },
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
      attrs.set(k, sv);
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
      return attrs.has(k) ? attrs.get(k) : null;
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
      if (!event.target.closest) {
        event.target.closest = (sel) => {
          if (sel === 'button' && event.target.tagName === 'BUTTON') return event.target;
          return null;
        };
      }
      for (const fn of [...(listeners.get(type) || [])]) {
        fn(event);
      }
      return event;
    },
    click() {
      if (this.disabled) return;
      return this.dispatchEvent('click');
    },
    blur() {},
    scrollIntoView() {},
    setPointerCapture() {},
    releasePointerCapture() {},
    getBoundingClientRect() {
      return { ...this._rect };
    },
    getContext() {
      return {
        save() {},
        restore() {},
        setTransform() {},
        clearRect() {},
        drawImage() {},
      };
    },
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
  const attrMatch = s.match(/^([^[\]]*)\[([^=\]]+)(?:="([^"]*)")?\]$/);
  if (attrMatch) {
    const [, prefix, attrName, attrVal] = attrMatch;
    if (prefix && !matchesSimpleSelector(el, prefix)) return false;
    const got = el.getAttribute(attrName);
    if (got === null) return false;
    return attrVal === undefined ? true : got === attrVal;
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
  const docListeners = new Map();
  const doc = {
    _byId: new Map(),
    hidden: false,
    activeElement: null,
    documentElement: { lang: 'zh-CN', classList: { add() {}, remove() {}, toggle() {} } },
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
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatchEvent(type, ev = {}) {
      for (const fn of [...(docListeners.get(type) || [])]) {
        fn({ type, ...ev });
      }
    },
  };
  doc.body = createFakeElement('body', doc);
  return doc;
}

function createFakeTimerHarness() {
  let now = 1_000_000;
  let nextId = 1;
  const timers = new Map();
  const rafs = new Map();

  function setTimeoutFn(fn, ms = 0) {
    const id = nextId++;
    timers.set(id, { fn, at: now + Math.max(0, Number(ms) || 0), interval: null });
    return id;
  }
  function clearTimeoutFn(id) {
    timers.delete(id);
  }
  function setIntervalFn(fn, ms = 0) {
    const id = nextId++;
    const step = Math.max(1, Number(ms) || 1);
    timers.set(id, { fn, at: now + step, interval: step });
    return id;
  }
  function clearIntervalFn(id) {
    timers.delete(id);
  }
  function rafFn(fn) {
    const id = nextId++;
    rafs.set(id, fn);
    return id;
  }
  function cancelRafFn(id) {
    rafs.delete(id);
  }
  function flushRaf() {
    const batch = [...rafs.entries()];
    rafs.clear();
    for (const [, fn] of batch) fn(now);
  }
  async function advance(ms) {
    const target = now + ms;
    while (true) {
      let nextEntry = null;
      let nextKey = null;
      for (const [id, t] of timers.entries()) {
        if (t.at <= target && (!nextEntry || t.at < nextEntry.at)) {
          nextEntry = t;
          nextKey = id;
        }
      }
      if (!nextEntry) break;
      now = nextEntry.at;
      if (nextEntry.interval !== null) {
        nextEntry.at = now + nextEntry.interval;
      } else {
        timers.delete(nextKey);
      }
      nextEntry.fn();
      await Promise.resolve();
      await Promise.resolve();
    }
    now = target;
  }

  return {
    now: () => now,
    setTimeout: setTimeoutFn,
    clearTimeout: clearTimeoutFn,
    setInterval: setIntervalFn,
    clearInterval: clearIntervalFn,
    requestAnimationFrame: rafFn,
    cancelAnimationFrame: cancelRafFn,
    flushRaf,
    advance,
    activeTimerCount: () => timers.size,
  };
}

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

function loadSharedAndI18n({ lang = 'zh-CN', search = '' } = {}) {
  const doc = createFakeDocument();
  const winListeners = new Map();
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
    setInterval,
    clearInterval,
    requestAnimationFrame: (cb) => cb(),
    cancelAnimationFrame: () => {},
    console,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.location = { href: `http://127.0.0.1:54267/${search}`, search };
  sandbox.__AGY_CU_BOOT__ = { language: lang };
  sandbox.addEventListener = (type, fn) => {
    if (!winListeners.has(type)) winListeners.set(type, []);
    winListeners.get(type).push(fn);
  };
  sandbox.removeEventListener = () => {};
  vm.createContext(sandbox);
  vm.runInContext(readUi('shared.js'), sandbox);
  vm.runInContext(readUi('coop-client.js'), sandbox);
  vm.runInContext(readUi('i18n.js'), sandbox);
  return { sandbox, doc };
}

test('i18n.js maintains strict zh-CN/en parity across #4, #5, #6, #7 keys and UI hygiene rules', () => {
  const i18nSrc = readUi('i18n.js');
  const { sandbox } = loadSharedAndI18n({ lang: 'zh-CN' });
  const I18N = sandbox.AgyCuI18n;

  // Parse DICT keys directly by evaluating the dictionary block in an isolated context
  const zhMatch = i18nSrc.match(/'zh-CN':\s*\{([\s\S]*?)\n    \},\n\n    en:\s*\{([\s\S]*?)\n    \},\n  \};/);
  assert.ok(zhMatch, 'Expected zh-CN and en dictionaries in i18n.js');
  const extractKeys = (block) => [...block.matchAll(/^\s*'([^']+)':/gm)].map((m) => m[1]);
  const zhKeys = extractKeys(zhMatch[1]);
  const enKeys = extractKeys(zhMatch[2]);
  const zhSet = new Set(zhKeys);
  const enSet = new Set(enKeys);

  assert.equal(zhKeys.length, zhSet.size, 'zh-CN dictionary must have no duplicate keys');
  assert.equal(enKeys.length, enSet.size, 'en dictionary must have no duplicate keys');
  assert.deepEqual(
    zhKeys.filter((k) => !enSet.has(k)),
    [],
    'Every zh-CN key must exist in en dictionary',
  );
  assert.deepEqual(
    enKeys.filter((k) => !zhSet.has(k)),
    [],
    'Every en key must exist in zh-CN dictionary',
  );

  // All 16 required #4 contract keys
  const requiredPipKeys = [
    'pip.ui.tip_focus_to_main',
    'pip.ui.toast_moved_main',
    'pip.ui.toast_moved_display',
    'pip.ui.tip_switch_window',
    'pip.menu.switch_window',
    'pip.menu.reset_layout',
    'pip.menu.snap_corner',
    'pip.menu.corner_tl',
    'pip.menu.corner_tr',
    'pip.menu.corner_bl',
    'pip.menu.corner_br',
    'pip.menu.move_to_main',
    'pip.menu.move_to_display',
    'pip.menu.ghost_mode',
    'pip.menu.open_settings',
    'pip.menu.no_windows',
  ];
  const requiredSection2Keys = [
    ...requiredPipKeys,
    'aux.sessions.title',
    'aux.sessions.loading',
    'aux.sessions.empty',
    'aux.sessions.load_error',
    'aux.sessions.implicit_name',
    'aux.sessions.implicit_tag',
    'aux.sessions.named_tag',
    'aux.sessions.vdisp_owner',
    'aux.sessions.idle',
    'aux.sessions.recording',
    'aux.sessions.revoke',
    'aux.sessions.revoke_confirm',
    'aux.sessions.revoking',
    'aux.sessions.implicit_hint',
    'aux.sessions.revoke_ok',
    'aux.sessions.revoke_fail',
    'mcp.profile.desktop_browser.name',
    'mcp.profile.desktop_browser.meta',
  ];

  for (const key of requiredSection2Keys) {
    I18N.setLang('zh-CN');
    const zhVal = I18N.t(key);
    assert.ok(zhVal && zhVal !== key, `Missing zh-CN translation for ${key}`);
    I18N.setLang('en');
    const enVal = I18N.t(key);
    assert.ok(enVal && enVal !== key, `Missing en translation for ${key}`);
  }

  // Zero ES Module imports/exports and zero forbidden private strings in modified UI files
  for (const file of ['i18n.js', 'shared.js', 'viewport.js', 'app.js', 'settings.js']) {
    const src = readUi(file);
    assert.doesNotMatch(src, /^\s*(import|export)\s+/m, `${file} must remain classic zero-build IIFE`);
    assert.doesNotMatch(src, /\/Users\/lu|Powertools/, `${file} must not contain private paths or forbidden brand text`);
  }
  for (const file of ['index.html', 'viewer.html', 'settings.html', 'styles.css', 'settings.css']) {
    const src = readUi(file);
    assert.doesNotMatch(src, /\/Users\/lu|Powertools/, `${file} must not contain private paths or forbidden brand text`);
  }

  // HTML structure guards: Active Sessions only in Aux Pane, never in read-only Viewer
  const indexHtml = readUi('index.html');
  const viewerHtml = readUi('viewer.html');
  const settingsHtml = readUi('settings.html');
  assert.match(indexHtml, /id="sessions-panel"/);
  assert.match(indexHtml, /id="stage-cursor-layer"/);
  assert.match(indexHtml, /id="lb-cursor-layer"/);
  assert.match(viewerHtml, /id="lb-cursor-layer"/);
  assert.doesNotMatch(viewerHtml, /sessions-panel|session-revoke|\/api\/session\/revoke/);
  assert.match(settingsHtml, /data-profile="desktop\+browser"/);
});

test('#7 SHARED.createVirtualCursorOverlay maps resizeAspect + zoom/pan, renders drag trails/ripples, fades at 3.8s, and hides immediately on toggle-off', async () => {
  const timers = createFakeTimerHarness();
  const doc = createFakeDocument();
  const sandbox = {
    window: null,
    document: doc,
    URL,
    URLSearchParams,
    Headers,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    requestAnimationFrame: timers.requestAnimationFrame,
    cancelAnimationFrame: timers.cancelAnimationFrame,
    console,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readUi('shared.js'), sandbox);
  vm.runInContext(readUi('coop-client.js'), sandbox);

  const viewportEl = createFakeElement('div', doc, { rect: { left: 0, top: 0, width: 400, height: 300 } });
  const layerEl = createFakeElement('div', doc);
  viewportEl.append(layerEl);

  let transform = { zoom: 1, panX: 0, panY: 0 };
  let sourceSize = { width: 1600, height: 800 }; // 2:1 aspect -> fitted 400x200 at vy=50

  const overlay = sandbox.AgyCuShared.createVirtualCursorOverlay({
    layerEl,
    viewportEl,
    getSourceSize: () => sourceSize,
    getTransform: () => transform,
    nowFn: timers.now,
    rafFn: timers.requestAnimationFrame,
    cancelRafFn: timers.cancelAnimationFrame,
  });

  // Auto-created pointer, ripple, and drag trail inside layerEl
  const pointerEl = layerEl.querySelector('.vcursor-pointer');
  const rippleEl = layerEl.querySelector('.vcursor-ripple');
  const trailEl = layerEl.querySelector('.vcursor-trail');
  const trailLineEl = layerEl.querySelector('.vcursor-trail-line');
  assert.ok(pointerEl && rippleEl && trailEl && trailLineEl);

  // 1. Wide aspect-fit mapping (1600x800 in 400x300 -> vx=0, vy=50, vw=400, vh=200)
  assert.deepEqual({ ...overlay.mapPoint(0, 0) }, { x: 0, y: 50 });
  assert.deepEqual({ ...overlay.mapPoint(0.5, 0.5) }, { x: 200, y: 150 });
  assert.deepEqual({ ...overlay.mapPoint(1, 1) }, { x: 400, y: 250 });

  // 2. Tall aspect-fit mapping (400x800 in 400x300 -> vx=125, vy=0, vw=150, vh=300)
  sourceSize = { width: 400, height: 800 };
  assert.deepEqual({ ...overlay.mapPoint(0, 0) }, { x: 125, y: 0 });
  assert.deepEqual({ ...overlay.mapPoint(1, 1) }, { x: 275, y: 300 });

  // 3. Explicit resizeAspect override + Zoom + Pan mapping (2:1 aspect at zoom=2, panX=10, panY=-20)
  sourceSize = null;
  transform = { resizeAspect: 2, zoom: 2, panX: 10, panY: -20 };
  assert.deepEqual({ ...overlay.mapPoint(1, 1) }, { x: 610, y: 330 });
  sourceSize = { width: 1600, height: 800 };

  // 4. Hidden 0x0 viewport does not consume seq
  viewportEl._rect = { left: 0, top: 0, width: 0, height: 0 };
  assert.equal(
    overlay.apply({ seq: 1, nx: 0.25, ny: 0.5, action: 'right_click', ts: timers.now() }),
    false,
  );
  assert.equal(overlay.isVisible, false);

  // Once viewport becomes visible, seq: 1 applies cleanly with right-click ripple
  viewportEl._rect = { left: 0, top: 0, width: 400, height: 300 };
  transform = { zoom: 1, panX: 0, panY: 0 };
  assert.equal(
    overlay.apply({ seq: 1, nx: 0.25, ny: 0.5, action: 'right_click', ts: timers.now() }),
    true,
  );
  assert.equal(overlay.isVisible, true);
  assert.equal(pointerEl.style.transform, 'translate3d(100px, 150px, 0)');
  assert.equal(pointerEl.classList.contains('visible'), true);
  assert.equal(rippleEl.classList.contains('active'), true);
  assert.equal(rippleEl.classList.contains('right'), true);
  assert.equal(rippleEl.style.getPropertyValue('--rx'), '100px');
  assert.equal(rippleEl.style.getPropertyValue('--ry'), '150px');

  // 5. Drag action renders dashed trail and animates from start to target on rAF
  assert.equal(
    overlay.apply({
      seq: 2,
      action: 'drag',
      fromNx: 0.1,
      fromNy: 0.2,
      nx: 0.9,
      ny: 0.8,
      ts: timers.now(),
    }),
    true,
  );
  assert.equal(trailEl.classList.contains('visible'), true);
  assert.equal(trailLineEl.getAttribute('x1'), '40');
  assert.equal(trailLineEl.getAttribute('y1'), '90');
  assert.equal(trailLineEl.getAttribute('x2'), '360');
  assert.equal(trailLineEl.getAttribute('y2'), '210');
  assert.equal(pointerEl.style.transform, 'translate3d(40px, 90px, 0)');
  timers.flushRaf();
  assert.equal(pointerEl.style.transform, 'translate3d(360px, 210px, 0)');

  // Reposition updates both pointer and visible trail endpoints on zoom/pan
  transform = { zoom: 2, panX: 20, panY: 0 };
  overlay.reposition({ instant: true });
  assert.equal(pointerEl.style.transform, 'translate3d(540px, 270px, 0)');
  assert.equal(trailLineEl.getAttribute('x2'), '540');

  // 6. Auto fade-out at 3.8s
  await timers.advance(3799);
  assert.equal(overlay.isVisible, true);
  await timers.advance(2);
  assert.equal(overlay.isVisible, false);
  assert.equal(pointerEl.classList.contains('visible'), false);
  assert.equal(trailEl.classList.contains('visible'), false);

  // 7. Toggle off hides immediately & blocks further applies
  transform = { zoom: 1, panX: 0, panY: 0 };
  assert.equal(overlay.apply({ seq: 3, nx: 0.5, ny: 0.5, action: 'double_click', ts: timers.now() }), true);
  assert.equal(overlay.isVisible, true);
  assert.equal(rippleEl.classList.contains('double'), true);
  overlay.setEnabled(false);
  assert.equal(overlay.isVisible, false);
  assert.equal(pointerEl.classList.contains('visible'), false);
  assert.equal(overlay.apply({ seq: 4, nx: 0.5, ny: 0.5, action: 'click', ts: timers.now() }), false);

  overlay.destroy();
  assert.equal(timers.activeTimerCount(), 0);
  assert.equal(layerEl.children.length, 0);
});

function createAppHarness({ mode = 'auxpane', fetchHandler }) {
  const timers = createFakeTimerHarness();
  const doc = createFakeDocument();
  const winListeners = new Map();

  const make = (tag, id, className = '', rect = { left: 0, top: 0, width: 320, height: 240 }) => {
    const node = createFakeElement(tag, doc, { id, className, rect });
    doc.body.append(node);
    return node;
  };

  make('span', 'live-pill', 'pill pill-idle');
  make('span', 'live-pill-text');
  make('section', 'state-panel', 'state-card hidden');
  make('section', 'standby-card', 'standby-card');
  make('span', 'standby-dot', 'standby-dot');
  make('div', 'standby-title', 'standby-title');
  make('p', 'standby-desc', 'standby-desc');
  make('button', 'btn-standby-pip');
  make('section', 'preview-card', 'preview-card hidden');
  make('button', 'btn-collapse-preview');

  const stageWrap = make('div', 'stage-wrap', 'stage-wrap', { left: 0, top: 0, width: 400, height: 200 });
  const previewCanvas = createFakeElement('canvas', doc, {
    id: 'preview-canvas',
    rect: { left: 0, top: 0, width: 400, height: 200 },
  });
  const stageCursorLayer = createFakeElement('div', doc, { id: 'stage-cursor-layer', className: 'vcursor-layer' });
  stageWrap.append(previewCanvas, stageCursorLayer);

  make('div', 'stage-empty', 'stage-empty');
  make('p', 'stage-empty-text');
  make('span', 'caption-app');
  make('span', 'caption-vdisp', 'vdisp-tag hidden');
  make('span', 'caption-meta');
  make('select', 'window-select');
  make('input', 'window-filter', 'window-filter-input hidden');
  make('div', 'window-list');
  make('span', 'window-count-badge');
  make('section', 'activity-panel', 'activity-panel hidden');
  make('div', 'activity-head');
  make('span', 'activity-chevron');
  make('span', 'activity-count-badge');
  make('div', 'activity-list', 'activity-list hidden');
  make('button', 'btn-activity-clear');

  if (mode !== 'viewer') {
    const sessionsPanel = make('section', 'sessions-panel', 'sessions-panel');
    const sessionsHead = createFakeElement('div', doc, { id: 'sessions-head', className: 'sessions-head' });
    const sessionsChevron = createFakeElement('span', doc, { id: 'sessions-chevron', className: 'activity-chevron' });
    const sessionsCountBadge = createFakeElement('span', doc, { id: 'sessions-count-badge', className: 'count-badge' });
    const sessionsList = createFakeElement('div', doc, { id: 'sessions-list', className: 'sessions-list hidden' });
    sessionsHead.append(sessionsChevron, sessionsCountBadge);
    sessionsPanel.append(sessionsHead, sessionsList);
  }

  make('select', 'fps-select');
  make('button', 'btn-open-settings');
  make('button', 'btn-pip-toggle');
  make('span', 'pip-toggle-label');
  make('button', 'btn-pip-stage');
  make('button', 'btn-refresh');
  make('button', 'btn-autofollow');
  make('button', 'btn-vdisp');
  make('span', 'vdisp-btn-label');
  make('button', 'btn-vdisp-inline');
  make('span', 'vdisp-inline-label');
  make('button', 'btn-move-vdisp', 'hidden');
  make('span', 'move-vdisp-label');
  make('button', 'btn-pause');
  make('span', 'pause-icon');
  make('button', 'btn-copy-snap');
  make('button', 'btn-snapshot');
  make('button', 'btn-popout');
  make('button', 'btn-revoke');
  make('button', 'btn-revoke-inline');
  make('span', 'tele-perf');
  make('span', 'viewer-title');

  const lightbox = make('div', 'lightbox', mode === 'viewer' ? '' : 'lightbox hidden');
  const lbViewport = createFakeElement('div', doc, {
    id: 'lb-viewport',
    className: mode === 'viewer' ? 'viewer-stage' : 'lb-viewport',
    rect: mode === 'viewer' ? { left: 0, top: 0, width: 800, height: 400 } : { left: 0, top: 0, width: 0, height: 0 },
  });
  const lbCanvas = createFakeElement('canvas', doc, {
    id: 'lb-canvas',
    rect: mode === 'viewer' ? { left: 0, top: 0, width: 800, height: 400 } : { left: 0, top: 0, width: 0, height: 0 },
  });
  const lbCursorLayer = createFakeElement('div', doc, { id: 'lb-cursor-layer', className: 'vcursor-layer' });
  lbViewport.append(lbCanvas, lbCursorLayer);
  lightbox.append(lbViewport);

  make('span', 'lb-title');
  make('span', 'lb-dims');
  make('span', 'lb-live-dot');
  make('span', 'lb-perf');
  make('button', 'lb-zoom-in');
  make('button', 'lb-zoom-out');
  make('button', 'lb-zoom-reset');
  make('span', 'lb-zoom-label');
  make('button', 'lb-copy-snap');
  make('button', 'lb-popout');
  make('button', 'lb-close');
  make('div', 'toast', 'toast hidden');

  const sandbox = {
    window: null,
    document: doc,
    navigator: { language: 'zh-CN' },
    URL,
    URLSearchParams,
    Headers,
    AbortController,
    Date: {
      now: timers.now,
    },
    performance: { now: timers.now },
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    requestAnimationFrame: timers.requestAnimationFrame,
    cancelAnimationFrame: timers.cancelAnimationFrame,
    createImageBitmap: async () => ({ width: 800, height: 400, close() {} }),
    fetch: fetchHandler,
    console,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.location = { href: 'http://127.0.0.1:54267/', search: '' };
  sandbox.__AGY_CU_BOOT__ = {
    mode,
    token: mode === 'viewer' ? 'viewer-tok' : 'admin-tok',
    platform: 'darwin',
    language: 'zh-CN',
  };
  sandbox.addEventListener = (type, fn) => {
    if (!winListeners.has(type)) winListeners.set(type, []);
    winListeners.get(type).push(fn);
  };
  sandbox.removeEventListener = (type, fn) => {
    const arr = winListeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  };
  sandbox.dispatchWindowEvent = (type, ev = {}) => {
    for (const fn of [...(winListeners.get(type) || [])]) fn({ type, ...ev });
  };

  vm.createContext(sandbox);
  vm.runInContext(readUi('shared.js'), sandbox);
  vm.runInContext(readUi('coop-client.js'), sandbox);
  vm.runInContext(readUi('i18n.js'), sandbox);
  vm.runInContext(readUi('viewport.js'), sandbox);
  vm.runInContext(readUi('app.js'), sandbox);

  return { sandbox, doc, timers, lbViewport, stageWrap };
}

test('#5 Aux Pane Active Sessions renders loading/empty/error/normal states, enforces 2-step 3.5s confirm + busy guard, and disables implicit revoke', async () => {
  let resolveInitialState;
  let statePayload = null;
  let stateStatus = 200;
  let revokeResolvers = [];
  const revokeCalls = [];

  const fetchHandler = async (url, options = {}) => {
    if (url.startsWith('/api/settings')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return { ok: true, settings: { language: 'zh-CN', pipVirtualCursor: true, autoFollow: true } };
        },
      };
    }
    if (url.startsWith('/api/state')) {
      if (!statePayload) {
        await new Promise((resolve) => {
          resolveInitialState = resolve;
        });
      }
      return {
        ok: stateStatus >= 200 && stateStatus < 300,
        status: stateStatus,
        async json() {
          return statePayload;
        },
      };
    }
    if (url === '/api/session/revoke') {
      const body = JSON.parse(options.body || '{}');
      revokeCalls.push(body);
      return new Promise((resolve) => {
        revokeResolvers.push(resolve);
      });
    }
    if (url.startsWith('/api/frame')) {
      return { ok: true, status: 304, headers: new Headers() };
    }
    return { ok: true, status: 200, async json() { return { ok: true }; } };
  };

  const { sandbox, doc, timers } = createAppHarness({ mode: 'auxpane', fetchHandler });
  await flushMicrotasks();

  // 1. Loading state: expand sessions panel before initial /api/state resolves
  const head = doc.getElementById('sessions-head');
  const list = doc.getElementById('sessions-list');
  const badge = doc.getElementById('sessions-count-badge');
  head.click();
  assert.equal(list.classList.contains('hidden'), false);
  assert.match(list.textContent, /正在读取活跃会话/);

  // 2. Empty state
  statePayload = { ok: true, status: 'ready', windows: [], displays: [], sessions: [], pip: { supported: true, visible: false, virtualCursorEnabled: true } };
  resolveInitialState();
  await flushMicrotasks();
  assert.equal(badge.textContent, '0');
  assert.match(list.textContent, /当前暂无活跃 Cua 会话/);

  // 3. Error state
  stateStatus = 500;
  statePayload = { ok: false, error: 'daemon_offline' };
  doc.getElementById('btn-refresh').click();
  await flushMicrotasks();
  assert.match(list.textContent, /无法获取活跃会话：daemon_offline/);

  // 4. Normal state: 1 named session with virtual display + 1 implicit session
  stateStatus = 200;
  statePayload = {
    ok: true,
    status: 'ready',
    windows: [],
    displays: [{ displayId: 42, width: 1280, height: 800, name: 'Agent Desktop' }],
    sessions: [
      { session: 'agent-run-1', implicit: false, ownerShortId: 'ab12', displayIds: [42], clientKind: 'mcp', idleSeconds: 4 },
      { session: '', implicit: true, clientKind: 'mcp', idleSeconds: 20 },
    ],
    pip: { supported: true, visible: false, virtualCursorEnabled: true },
  };
  doc.getElementById('btn-refresh').click();
  await flushMicrotasks();
  assert.equal(badge.textContent, '2');
  assert.equal(badge.classList.contains('active'), true);

  const rows = list.querySelectorAll('.session-row');
  assert.equal(rows.length, 2);
  assert.match(rows[0].textContent, /agent-run-1/);
  assert.match(rows[0].textContent, /虚拟屏 #42/);
  assert.match(rows[1].textContent, /匿名会话/);
  assert.match(rows[1].textContent, /匿名会话仅支持全局急停/);

  // Implicit session button is disabled and never triggers API
  const implicitBtn = rows[1].querySelector('.session-revoke-btn');
  assert.equal(implicitBtn.disabled, true);
  assert.equal(implicitBtn.getAttribute('aria-disabled'), 'true');
  implicitBtn.click();
  assert.equal(revokeCalls.length, 0);

  // Ticking idleSeconds updates .session-meta in-place WITHOUT recreating the revoke button DOM node
  const btnRefBeforeIdleTick = rows[0].querySelector('.session-revoke-btn');
  statePayload = {
    ...statePayload,
    sessions: [
      { ...statePayload.sessions[0], idleSeconds: 19 },
      { ...statePayload.sessions[1], idleSeconds: 35 },
    ],
  };
  doc.getElementById('btn-refresh').click();
  await flushMicrotasks();
  const rowsAfterIdleTick = list.querySelectorAll('.session-row');
  assert.equal(rowsAfterIdleTick[0].querySelector('.session-revoke-btn'), btnRefBeforeIdleTick);
  assert.match(rowsAfterIdleTick[0].querySelector('.session-meta').textContent, /空闲 19s/);
  assert.equal(rowsAfterIdleTick[0].querySelector('.session-dot').classList.contains('active'), false);

  // Named session step 1: first click arms confirmation, resets after 3.5s
  let namedBtn = rows[0].querySelector('.session-revoke-btn');
  namedBtn.click();
  namedBtn = list.querySelectorAll('.session-row')[0].querySelector('.session-revoke-btn');
  assert.equal(namedBtn.classList.contains('armed'), true);
  assert.equal(namedBtn.textContent, '确认撤销?');
  assert.equal(revokeCalls.length, 0);

  await timers.advance(3500);
  namedBtn = list.querySelectorAll('.session-row')[0].querySelector('.session-revoke-btn');
  assert.equal(namedBtn.classList.contains('armed'), false);
  assert.equal(namedBtn.textContent, '撤销');

  // Named session step 2: arm -> confirm -> enters busy (blocks duplicate clicks) -> success toast & refresh
  namedBtn.click();
  namedBtn = list.querySelectorAll('.session-row')[0].querySelector('.session-revoke-btn');
  namedBtn.click();
  assert.equal(revokeCalls.length, 1);
  assert.deepEqual(revokeCalls[0], { session: 'agent-run-1' });

  // While in-flight, button is busy/disabled and extra click is blocked
  namedBtn = list.querySelectorAll('.session-row')[0].querySelector('.session-revoke-btn');
  assert.equal(namedBtn.disabled, true);
  assert.equal(namedBtn.classList.contains('is-busy'), true);
  assert.equal(namedBtn.textContent, '撤销中…');
  namedBtn.click();
  assert.equal(revokeCalls.length, 1);

  // Resolve revoke OK and remove session from refreshed state
  statePayload = {
    ...statePayload,
    sessions: [{ session: '', implicit: true, clientKind: 'mcp', idleSeconds: 22 }],
  };
  revokeResolvers.shift()({
    ok: true,
    status: 200,
    async json() {
      return { ok: true, revokedSession: 'agent-run-1' };
    },
  });
  await flushMicrotasks();
  await flushMicrotasks();
  const toast = doc.getElementById('toast');
  assert.match(toast.textContent, /已撤销会话 agent-run-1/);
  assert.equal(toast.classList.contains('error'), false);
  assert.equal(badge.textContent, '1');

  // Failure path: API returns ok:false -> explicit error toast
  statePayload = {
    ...statePayload,
    sessions: [{ session: 'stuck-sess', implicit: false, clientKind: 'mcp', idleSeconds: 1 }],
  };
  doc.getElementById('btn-refresh').click();
  await flushMicrotasks();
  let stuckBtn = list.querySelectorAll('.session-row')[0].querySelector('.session-revoke-btn');
  stuckBtn.click();
  stuckBtn = list.querySelectorAll('.session-row')[0].querySelector('.session-revoke-btn');
  stuckBtn.click();
  revokeResolvers.shift()({
    ok: false,
    status: 400,
    async json() {
      return { ok: false, error: 'SESSION_LOCKED' };
    },
  });
  await flushMicrotasks();
  await flushMicrotasks();
  assert.match(toast.textContent, /SESSION_LOCKED/);
  assert.equal(toast.classList.contains('error'), true);
  stuckBtn = list.querySelectorAll('.session-row')[0].querySelector('.session-revoke-btn');
  assert.equal(stuckBtn.disabled, false);

  sandbox.dispatchWindowEvent('beforeunload');
  assert.equal(timers.activeTimerCount(), 0);
});

test('#7 Virtual cursor synchronizes in Aux Pane stage, Lightbox (with zoom/pan), and read-only /viewer, hiding on window switch or toggle-off', async () => {
  let activeCursor = null;
  let cursorEnabled = true;
  const winA = { pid: 101, windowId: 1001, appName: 'Notes', title: 'Doc', bounds: { x: 0, y: 0, width: 800, height: 400 }, inVirtualDisplay: true, displayId: 2 };
  const winB = { pid: 202, windowId: 2002, appName: 'Finder', title: 'Home', bounds: { x: 0, y: 0, width: 800, height: 400 }, inVirtualDisplay: false, displayId: null };

  const makeFetch = (nowFn) => async (url) => {
    if (url.startsWith('/api/settings')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return { ok: true, settings: { language: 'zh-CN', pipVirtualCursor: cursorEnabled, autoFollow: true } };
        },
      };
    }
    if (url.startsWith('/api/state')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            ok: true,
            status: 'ready',
            windows: [winA, winB],
            displays: [],
            sessions: [],
            recommendedTarget: { pid: winA.pid, windowId: winA.windowId },
            pip: {
              supported: true,
              visible: false,
              virtualCursorEnabled: cursorEnabled,
              activeTarget: { pid: winA.pid, windowId: winA.windowId, appName: 'Notes' },
              activeTargetBounds: { width: 800, height: 400 },
              cursor: cursorEnabled ? activeCursor : null,
              inflightCount: 1,
              actionEnded: false,
              lastDirectActivityAt: nowFn(),
            },
          };
        },
      };
    }
    if (url.startsWith('/api/frame')) {
      return { ok: true, status: 304, headers: new Headers() };
    }
    return { ok: true, status: 200, async json() { return { ok: true }; } };
  };

  // --- Part A: Aux Pane stage + Lightbox ---
  let auxTimers;
  const aux = createAppHarness({
    mode: 'auxpane',
    fetchHandler: (...args) => makeFetch(auxTimers.now)(...args),
  });
  auxTimers = aux.timers;
  activeCursor = { seq: 10, nx: 0.5, ny: 0.5, action: 'click', button: 'left', sourceWidth: 800, sourceHeight: 400, ts: auxTimers.now() };
  await flushMicrotasks();
  await flushMicrotasks();

  // Agent auto-expanded preview and matched winA -> stage virtual cursor visible at center of 400x200 stage
  const stagePtr = aux.doc.getElementById('stage-cursor-layer').querySelector('.vcursor-pointer');
  const lbPtr = aux.doc.getElementById('lb-cursor-layer').querySelector('.vcursor-pointer');
  assert.equal(stagePtr.classList.contains('visible'), true);
  assert.equal(stagePtr.style.transform, 'translate3d(200px, 100px, 0)');
  assert.equal(lbPtr.classList.contains('visible'), false);

  // Open Lightbox -> stage cursor hides, Lightbox cursor renders and tracks zoom
  aux.lbViewport._rect = { left: 0, top: 0, width: 800, height: 400 };
  activeCursor = { seq: 11, nx: 0.75, ny: 0.5, action: 'click', button: 'left', sourceWidth: 800, sourceHeight: 400, ts: auxTimers.now() };
  aux.stageWrap.click();
  aux.doc.getElementById('btn-refresh').click();
  await flushMicrotasks();
  assert.equal(stagePtr.classList.contains('visible'), false);
  assert.equal(lbPtr.classList.contains('visible'), true);
  assert.equal(lbPtr.style.transform, 'translate3d(600px, 200px, 0)');

  // Zoom in (1.25x around center 400,200 -> 400 + (600-400)*1.25 = 650)
  aux.doc.getElementById('lb-zoom-in').click();
  assert.equal(lbPtr.style.transform, 'translate3d(650px, 200px, 0)');

  // Drag pan (+30, -15) while zoomed in -> (680, 185)
  aux.lbViewport.dispatchEvent('pointerdown', { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
  aux.lbViewport.dispatchEvent('pointermove', { button: 0, clientX: 130, clientY: 85, pointerId: 1 });
  aux.lbViewport.dispatchEvent('pointerup', { button: 0, clientX: 130, clientY: 85, pointerId: 1 });
  assert.equal(lbPtr.style.transform, 'translate3d(680px, 185px, 0)');

  // Reset zoom returns to (600, 200)
  aux.doc.getElementById('lb-zoom-reset').click();
  assert.equal(lbPtr.style.transform, 'translate3d(600px, 200px, 0)');

  // Wheel zoom around off-center pivot (600, 200) keeps cursor anchored at (600, 200) via viewport.getTransform()
  aux.lbViewport.dispatchEvent('wheel', { deltaY: -100, clientX: 600, clientY: 200 });
  assert.equal(lbPtr.style.transform, 'translate3d(600px, 200px, 0)');
  aux.doc.getElementById('lb-zoom-reset').click();

  // Close Lightbox & switch to non-matching window winB -> cursor immediately hides
  aux.doc.getElementById('lb-close').click();
  const winRows = aux.doc.getElementById('window-list').querySelectorAll('.window-row');
  assert.equal(winRows.length, 2);
  winRows[1].click(); // select winB
  assert.equal(stagePtr.classList.contains('visible'), false);
  assert.equal(lbPtr.classList.contains('visible'), false);

  // Switch back to winA and turn off virtualCursorEnabled -> immediately hides
  winRows[0].click();
  activeCursor = { seq: 12, nx: 0.25, ny: 0.5, action: 'click', button: 'left', sourceWidth: 800, sourceHeight: 400, ts: auxTimers.now() };
  aux.doc.getElementById('btn-refresh').click();
  await flushMicrotasks();
  assert.equal(stagePtr.classList.contains('visible'), true);

  cursorEnabled = false;
  aux.doc.getElementById('btn-refresh').click();
  await flushMicrotasks();
  assert.equal(stagePtr.classList.contains('visible'), false);
  aux.sandbox.dispatchWindowEvent('beforeunload');

  // --- Part B: Standalone read-only /viewer ---
  cursorEnabled = true;
  let viewerTimers;
  const viewer = createAppHarness({
    mode: 'viewer',
    fetchHandler: (...args) => makeFetch(viewerTimers.now)(...args),
  });
  viewerTimers = viewer.timers;
  activeCursor = { seq: 20, nx: 0.25, ny: 0.5, action: 'click', button: 'left', sourceWidth: 800, sourceHeight: 400, ts: viewerTimers.now() };
  await flushMicrotasks();
  await flushMicrotasks();

  // No sessions panel in viewer mode
  assert.equal(viewer.doc.getElementById('sessions-panel'), null);
  const viewerPtr = viewer.doc.getElementById('lb-cursor-layer').querySelector('.vcursor-pointer');
  assert.equal(viewerPtr.classList.contains('visible'), true);
  assert.equal(viewerPtr.style.transform, 'translate3d(200px, 200px, 0)');

  // Switch viewer select to non-matching window winB -> cursor hides immediately
  const sel = viewer.doc.getElementById('window-select');
  sel.value = `${winB.pid}:${winB.windowId}`;
  sel.dispatchEvent('change');
  assert.equal(viewerPtr.classList.contains('visible'), false);

  viewer.sandbox.dispatchWindowEvent('beforeunload');
});

test('#6 Settings page renders 4th desktop+browser profile, computes effective toolset, and persists selection', async () => {
  const doc = createFakeDocument();
  const make = (tag, id, className = '') => {
    const node = createFakeElement(tag, doc, { id, className });
    doc.body.append(node);
    return node;
  };

  make('header', 'page-header-wrap');
  make('main', 'main-scroll');
  make('h2', 'section-title');
  make('p', 'section-desc');
  make('span', 'save-badge', 'hidden');
  make('span', 'nav-version');
  make('span', 'about-version');
  make('button', 'nav-update-pill', 'hidden');
  make('button', 'btn-nav-pip');
  make('div', 'kpi-driver');
  make('div', 'kpi-driver-sub');
  make('span', 'kpi-driver-dot');
  make('div', 'kpi-perms');
  make('div', 'kpi-perms-sub');
  make('span', 'kpi-perms-dot');
  make('div', 'kpi-profile');
  make('div', 'kpi-profile-sub');
  make('div', 'kpi-perf');
  make('div', 'kpi-perf-sub');
  make('span', 'kpi-perf-dot');
  make('div', 'card-permissions');
  make('span', 'perm-acc-pill');
  make('span', 'perm-scr-pill');
  make('span', 'perm-agy-pill');
  make('button', 'btn-perm-agy');
  make('input', 'toggle-auto-pip-overview');
  make('input', 'set-auto-pip');
  make('input', 'set-pip-only-host');
  make('input', 'set-pip-virtual-cursor');
  make('span', 'pip-hero-badge');
  make('div', 'pip-status-detail');
  make('div', 'native-stream-detail');
  make('button', 'btn-open-screen-rec');
  make('select', 'set-pip-corner');
  make('select', 'set-pip-size');
  make('select', 'set-pip-autohide');
  make('select', 'set-fps');
  make('select', 'set-format');
  make('input', 'set-quality');
  make('span', 'set-quality-val');
  make('div', 'row-jpeg-quality');
  make('div', 'set-quality-desc');
  make('select', 'set-compact-dim');
  make('select', 'set-expanded-dim');
  make('input', 'set-autofollow');
  make('select', 'set-vdisp-preset');
  make('input', 'set-vdisp-name');
  make('input', 'set-left-sidebar');
  make('input', 'set-driver-path');
  make('input', 'set-auto-check-updates');
  make('input', 'set-auto-install-updates');
  make('div', 'row-auto-install-updates');
  make('input', 'toggle-telemetry');
  make('div', 'telemetry-detail');
  make('span', 'cdp-pill');
  make('div', 'cdp-detail');
  make('div', 'settings-path-hint');
  make('div', 'update-detail');
  make('button', 'btn-check-update');
  make('button', 'btn-apply-update', 'hidden');
  make('select', 'set-language');
  make('div', 'toast', 'toast hidden');

  const segWrap = make('div', 'profile-segmented', 'segmented');
  for (const prof of ['minimal', 'desktop', 'desktop+browser', 'full']) {
    const btn = createFakeElement('button', doc, { className: 'seg-btn' });
    btn.setAttribute('data-profile', prof);
    segWrap.append(btn);
  }
  const chipsWrap = make('div', 'tool-filter-chips');
  for (const filter of ['all', 'enabled', 'disabled', 'overridden']) {
    const chip = createFakeElement('button', doc, { className: 'filter-chip' });
    chip.setAttribute('data-filter', filter);
    chipsWrap.append(chip);
  }
  make('button', 'btn-clear-overrides');
  make('span', 'budget-summary');
  make('span', 'budget-savings');
  make('div', 'budget-fill');
  make('div', 'tool-groups');

  let currentSettings = {
    language: 'zh-CN',
    toolProfile: 'desktop',
    extraTools: [],
    disableTools: [],
    autoPip: true,
    pipOnlyWhenHostActive: true,
    pipVirtualCursor: true,
    pipCorner: 'top-left',
    pipSize: 'medium',
    pipAutoHideSec: 8,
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
    autoInstallUpdates: false,
  };
  const postedPatches = [];

  const desktopTools = ['list_windows', 'click'];
  const browserTools = ['page', 'browser_navigate', 'browser_click'];
  const catalog = [
    { name: 'list_windows', summary: 'List windows', description: 'List windows', bytes: 512, params: [] },
    { name: 'click', summary: 'Click', description: 'Click', bytes: 512, params: [] },
    { name: 'page', summary: 'Browser page', description: 'Browser page', bytes: 512, params: [] },
    { name: 'browser_navigate', summary: 'Navigate', description: 'Navigate', bytes: 512, params: [] },
    { name: 'browser_click', summary: 'Browser click', description: 'Browser click', bytes: 512, params: [] },
    { name: 'start_recording', summary: 'Record', description: 'Record', bytes: 1024, params: [] },
  ];

  const fetchHandler = async (url, options = {}) => {
    if (url === '/api/settings' && (!options.method || options.method === 'GET')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            ok: true,
            settings: { ...currentSettings },
            defaults: { ...currentSettings },
            profileSets: {
              minimal: ['list_windows'],
              desktop: desktopTools,
              'desktop+browser': [...desktopTools, ...browserTools],
            },
            toolsCatalog: catalog,
          };
        },
      };
    }
    if (url === '/api/settings' && options.method === 'POST') {
      const patch = JSON.parse(options.body || '{}');
      postedPatches.push(patch);
      currentSettings = { ...currentSettings, ...patch };
      return {
        ok: true,
        status: 200,
        async json() {
          return { ok: true, settings: { ...currentSettings } };
        },
      };
    }
    if (url.startsWith('/api/diagnostics')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            ok: true,
            version: '0.3.18',
            platform: 'darwin',
            bridge: { binaryFound: true, binaryPath: '/mock/cua-driver' },
            permissions: { accessibility: true, screenRecording: true },
            captureStats: { bytesSaved: 0, coalescedHits: 0, avgLatencyMs: 0 },
            cdp: { enabled: true, mounted: true, cdpPort: 50011 },
            pip: { supported: true, visible: false, corner: 'top-left', autoHideSec: 8 },
            policySummary: { profile: currentSettings.toolProfile, enabledCount: 2, totalCount: catalog.length },
          };
        },
      };
    }
    return { ok: true, status: 200, async json() { return { ok: true }; } };
  };

  const sandbox = {
    window: null,
    document: doc,
    navigator: { language: 'zh-CN' },
    URL,
    URLSearchParams,
    Headers,
    setTimeout,
    clearTimeout,
    fetch: fetchHandler,
    console,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.location = { href: 'http://127.0.0.1:54267/settings', search: '' };
  sandbox.__AGY_CU_BOOT__ = { mode: 'settings', token: 'admin-tok', language: 'zh-CN', version: '0.3.18' };
  sandbox.addEventListener = () => {};

  vm.createContext(sandbox);
  vm.runInContext(readUi('shared.js'), sandbox);
  vm.runInContext(readUi('coop-client.js'), sandbox);
  vm.runInContext(readUi('i18n.js'), sandbox);
  vm.runInContext(readUi('settings.js'), sandbox);
  await flushMicrotasks();
  await flushMicrotasks();

  // Initially on 'desktop': 2 / 6 tools enabled
  assert.equal(doc.getElementById('kpi-profile').textContent, 'desktop');
  assert.match(doc.getElementById('budget-summary').textContent, /2 \/ 6/);

  // Click 4th segment button: desktop+browser
  const dbBtn = segWrap.querySelector('[data-profile="desktop+browser"]');
  assert.ok(dbBtn);
  dbBtn.click();
  await flushMicrotasks();
  await flushMicrotasks();

  assert.deepEqual(postedPatches[0], { toolProfile: 'desktop+browser' });
  assert.equal(dbBtn.classList.contains('active'), true);
  assert.equal(doc.getElementById('kpi-profile').textContent, 'desktop+browser');
  // 2 desktop + 3 browser = 5 / 6 enabled, start_recording stays disabled
  assert.match(doc.getElementById('budget-summary').textContent, /5 \/ 6/);
  const enabledChip = chipsWrap.querySelector('[data-filter="enabled"]');
  const disabledChip = chipsWrap.querySelector('[data-filter="disabled"]');
  assert.match(enabledChip.textContent, /\(5\)/);
  assert.match(disabledChip.textContent, /\(1\)/);
});

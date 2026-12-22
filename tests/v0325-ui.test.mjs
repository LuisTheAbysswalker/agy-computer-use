import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function readUi(name) {
  return fs.readFileSync(path.join(ROOT, 'src', 'sidecar', 'ui', name), 'utf8');
}

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

function createFakeTimers(startMs = 2_000_000) {
  let now = startMs;
  let nextId = 1;
  const tasks = new Map();

  const setTimeoutFn = (fn, delay = 0) => {
    const id = nextId++;
    tasks.set(id, { fn, at: now + Math.max(0, Number(delay) || 0), interval: null });
    return id;
  };
  const clearTimeoutFn = (id) => {
    tasks.delete(id);
  };
  const setIntervalFn = (fn, interval = 0) => {
    const id = nextId++;
    const step = Math.max(1, Number(interval) || 1);
    tasks.set(id, { fn, at: now + step, interval: step });
    return id;
  };
  const clearIntervalFn = (id) => {
    tasks.delete(id);
  };
  const rafFn = (fn) => setTimeoutFn(() => fn(now), 16);

  async function advance(ms) {
    const target = now + ms;
    let guard = 0;
    while (guard < 2000) {
      guard += 1;
      let next = null;
      for (const [id, task] of tasks.entries()) {
        if (task.at <= target && (!next || task.at < next.task.at)) {
          next = { id, task };
        }
      }
      if (!next) break;
      now = next.task.at;
      if (next.task.interval !== null) {
        next.task.at = now + next.task.interval;
      } else {
        tasks.delete(next.id);
      }
      next.task.fn();
      await flushMicrotasks();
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
    advance,
    activeTimerCount: () => tasks.size,
  };
}

class FakeClassList {
  constructor(initial = '') {
    this._set = new Set(String(initial || '').split(/\s+/).filter(Boolean));
  }
  add(...names) {
    for (const n of names) if (n) this._set.add(n);
  }
  remove(...names) {
    for (const n of names) this._set.delete(n);
  }
  toggle(name, force) {
    if (force === undefined) {
      if (this._set.has(name)) {
        this._set.delete(name);
        return false;
      }
      this._set.add(name);
      return true;
    }
    if (force) this._set.add(name);
    else this._set.delete(name);
    return Boolean(force);
  }
  contains(name) {
    return this._set.has(name);
  }
  toString() {
    return [...this._set].join(' ');
  }
}

function matchesSelector(el, selector) {
  const parts = selector.split(',').map((s) => s.trim()).filter(Boolean);
  for (const part of parts) {
    if (part.startsWith('#') && el.id === part.slice(1)) return true;
    if (part.startsWith('.') && el.classList.contains(part.slice(1))) return true;
    if (part.startsWith('[') && part.endsWith(']')) {
      const inner = part.slice(1, -1);
      const eqIdx = inner.indexOf('=');
      if (eqIdx === -1) {
        if (el.getAttribute(inner) !== null) return true;
      } else {
        const attr = inner.slice(0, eqIdx).trim();
        const val = inner.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
        if (el.getAttribute(attr) === val) return true;
      }
    }
    if (/^[a-z0-9-]+$/i.test(part) && el.tagName.toLowerCase() === part.toLowerCase()) return true;
  }
  return false;
}

function createFakeElement(tagName, doc, { id = '', className = '', rect = null } = {}) {
  const listeners = new Map();
  const attrs = new Map();
  const styleProps = new Map();
  const el = {
    tagName: String(tagName || 'DIV').toUpperCase(),
    id,
    classList: new FakeClassList(className),
    dataset: {},
    style: {
      setProperty(k, v) {
        styleProps.set(k, String(v));
      },
      getPropertyValue(k) {
        return styleProps.get(k) || '';
      },
    },
    children: [],
    parentNode: null,
    textContent: '',
    value: '',
    checked: false,
    disabled: false,
    title: '',
    type: '',
    src: '',
    alt: '',
    options: [],
    width: 0,
    height: 0,
    scrollTop: 0,
    offsetWidth: 28,
    _rect: rect || { left: 0, top: 0, width: 400, height: 220 },
    _listeners: listeners,
    get className() {
      return this.classList.toString();
    },
    set className(v) {
      this.classList = new FakeClassList(v);
    },
    get innerHTML() {
      return this._innerHTML || '';
    },
    set innerHTML(v) {
      this._innerHTML = String(v || '');
      if (!this._innerHTML) this.children = [];
    },
    append(...nodes) {
      for (const n of nodes) {
        if (!n || typeof n !== 'object') continue;
        if (n.parentNode && Array.isArray(n.parentNode.children)) {
          const idx = n.parentNode.children.indexOf(n);
          if (idx >= 0) n.parentNode.children.splice(idx, 1);
        }
        n.parentNode = this;
        this.children.push(n);
        if (n.id) doc._byId.set(n.id, n);
      }
    },
    appendChild(n) {
      this.append(n);
      return n;
    },
    insertBefore(node, ref) {
      if (node.parentNode && Array.isArray(node.parentNode.children)) {
        const oldIdx = node.parentNode.children.indexOf(node);
        if (oldIdx >= 0) node.parentNode.children.splice(oldIdx, 1);
      }
      node.parentNode = this;
      if (!ref) {
        this.children.push(node);
      } else {
        const idx = this.children.indexOf(ref);
        if (idx >= 0) this.children.splice(idx, 0, node);
        else this.children.push(node);
      }
      return node;
    },
    remove() {
      if (this.parentNode && Array.isArray(this.parentNode.children)) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
      }
      this.parentNode = null;
    },
    setAttribute(k, v) {
      attrs.set(String(k), String(v));
      if (k === 'id') {
        this.id = String(v);
        doc._byId.set(this.id, this);
      }
    },
    getAttribute(k) {
      if (k === 'id') return this.id || null;
      if (k === 'class') return this.className || null;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        if (this.dataset[camel] !== undefined) return String(this.dataset[camel]);
      }
      return attrs.has(String(k)) ? attrs.get(String(k)) : null;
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
        stopPropagation() {},
        preventDefault() {},
        ...ev,
      };
      for (const fn of listeners.get(type) || []) fn(event);
    },
    click() {
      if (this.disabled) return;
      this.dispatchEvent('click', { detail: 1 });
    },
    closest(sel) {
      let cur = this;
      while (cur) {
        if (matchesSelector(cur, sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const c of node.children || []) {
          if (matchesSelector(c, sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    },
    getBoundingClientRect() {
      return { ...this._rect };
    },
    getContext() {
      return {
        setTransform() {},
        clearRect() {},
        drawImage() {},
        fillRect() {},
        save() {},
        restore() {},
        translate() {},
        scale() {},
      };
    },
    scrollIntoView() {},
    focus() {},
    blur() {},
  };
  if (id) doc._byId.set(id, el);
  return el;
}

function createFakeDoc() {
  const doc = {
    _byId: new Map(),
    _listeners: new Map(),
    hidden: false,
    title: '',
    activeElement: null,
    documentElement: null,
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
      return doc.body.querySelectorAll(sel);
    },
    querySelector(sel) {
      return doc.body.querySelector(sel);
    },
    addEventListener(type, fn) {
      if (!doc._listeners.has(type)) doc._listeners.set(type, []);
      doc._listeners.get(type).push(fn);
    },
    dispatchEvent(type, ev = {}) {
      for (const fn of doc._listeners.get(type) || []) fn(ev);
    },
  };
  doc.documentElement = createFakeElement('html', doc);
  doc.body = createFakeElement('body', doc);
  return doc;
}

function createFakeEventSourceClass(instances) {
  return class FakeEventSource {
    constructor(url) {
      this.url = url;
      this.closed = false;
      this._listeners = new Map();
      instances.push(this);
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    }
    emit(type, payload) {
      const ev =
        payload === undefined
          ? { type }
          : { type, data: typeof payload === 'string' ? payload : JSON.stringify(payload) };
      for (const fn of this._listeners.get(type) || []) fn(ev);
    }
    close() {
      this.closed = true;
    }
  };
}

function createAuxHarness({
  mode = 'auxpane',
  search = '',
  fetchHandler,
  parentPostMessage = null,
} = {}) {
  const timers = createFakeTimers();
  const doc = createFakeDoc();
  const esInstances = [];
  const winListeners = new Map();
  const make = (tag, id, cls = '', rect = null) => {
    const node = createFakeElement(tag, doc, { id, className: cls, rect });
    doc.body.append(node);
    return node;
  };

  make('span', 'live-pill');
  make('span', 'pill-text');
  make('span', 'sse-dot', 'hidden');
  make('div', 'onboarding-panel', 'hidden');
  make('div', 'onboard-title');
  make('div', 'onboard-desc');
  make('div', 'onboard-actions');
  make('div', 'standby-card');
  make('div', 'standby-title');
  make('p', 'standby-desc');
  make('button', 'btn-standby-pip');
  make('section', 'preview-section', mode === 'viewer' ? '' : 'hidden');
  const stageWrap = make('div', 'stage-wrap', 'stage-wrap', { left: 0, top: 0, width: 400, height: 200 });
  const stageCanvas = createFakeElement('canvas', doc, { id: 'stage-canvas', rect: { left: 0, top: 0, width: 400, height: 200 } });
  const stageCursorLayer = createFakeElement('div', doc, { id: 'stage-cursor-layer', className: 'vcursor-layer' });
  stageWrap.append(stageCanvas, stageCursorLayer);
  make('div', 'stage-empty');
  make('p', 'stage-empty-text');
  make('span', 'caption-app');
  make('span', 'caption-sub');
  make('span', 'caption-meta');
  make('button', 'btn-collapse-preview');
  make('button', 'btn-record');
  make('span', 'rec-duration-badge', 'hidden');
  make('select', 'window-select');
  make('div', 'window-list');
  make('span', 'window-count-badge');
  make('input', 'window-filter');

  const actPanel = make('section', 'activity-panel', 'hidden');
  const actHead = createFakeElement('div', doc, { id: 'activity-head' });
  const actChevron = createFakeElement('span', doc, { id: 'activity-chevron' });
  const actCount = createFakeElement('span', doc, { id: 'activity-count-badge' });
  const btnExportSteps = createFakeElement('button', doc, { id: 'btn-export-steps' });
  btnExportSteps.append(createFakeElement('span', doc, { id: 'export-steps-label' }));
  const btnExportScript = createFakeElement('button', doc, { id: 'btn-export-script' });
  btnExportScript.append(createFakeElement('span', doc, { id: 'export-script-label' }));
  const btnActClear = createFakeElement('button', doc, { id: 'btn-activity-clear' });
  actHead.append(actChevron, actCount, btnExportSteps, btnExportScript, btnActClear);
  const filmstrip = createFakeElement('div', doc, { id: 'activity-filmstrip', className: 'hidden' });
  const filmPreview = createFakeElement('div', doc, { id: 'filmstrip-preview', className: 'hidden' });
  const actList = createFakeElement('div', doc, { id: 'activity-list', className: 'hidden' });
  actPanel.append(actHead, filmstrip, filmPreview, actList);

  const sessionsPanel = make('section', 'sessions-panel');
  const sessionsHead = createFakeElement('div', doc, { id: 'sessions-head' });
  sessionsHead.append(
    createFakeElement('span', doc, { id: 'sessions-chevron' }),
    createFakeElement('span', doc, { id: 'sessions-count-badge' }),
  );
  sessionsPanel.append(sessionsHead, createFakeElement('div', doc, { id: 'sessions-list', className: 'hidden' }));

  const fpsSelect = make('select', 'fps-select');
  fpsSelect.options = ['auto', '3', '6', '10', '15', '30', '60'].map((v) => ({ value: v }));
  fpsSelect.value = 'auto';

  for (const id of [
    'btn-open-settings', 'btn-pip-toggle', 'pip-toggle-label', 'btn-pip-stage', 'btn-refresh',
    'btn-autofollow', 'btn-vdisp', 'vdisp-btn-label', 'btn-vdisp-inline', 'vdisp-inline-label',
    'btn-move-vdisp', 'move-vdisp-label', 'btn-pause', 'pause-icon', 'btn-copy-snap',
    'btn-snapshot', 'btn-popout', 'btn-revoke', 'btn-revoke-inline', 'tele-perf', 'viewer-title',
    'lb-title', 'lb-dims', 'lb-live-dot', 'lb-perf', 'lb-zoom-in', 'lb-zoom-out', 'lb-zoom-reset',
    'lb-zoom-label', 'lb-copy-snap', 'lb-popout', 'lb-close', 'toast',
  ]) {
    make('div', id);
  }
  const lb = make('div', 'lightbox', mode === 'viewer' ? '' : 'hidden');
  const lbVp = createFakeElement('div', doc, { id: 'lb-viewport', rect: { left: 0, top: 0, width: 800, height: 400 } });
  lbVp.append(
    createFakeElement('canvas', doc, { id: 'lb-canvas', rect: { left: 0, top: 0, width: 800, height: 400 } }),
    createFakeElement('div', doc, { id: 'lb-cursor-layer', className: 'vcursor-layer' }),
    createFakeElement('div', doc, { id: 'lb-xray-layer', className: 'hidden' }),
  );
  lb.append(lbVp);

  const parentObj = { postMessage: parentPostMessage || (() => {}) };
  const sandbox = {
    window: null,
    parent: parentObj,
    document: doc,
    navigator: { language: 'en', clipboard: { writeText: async () => {} } },
    URL,
    URLSearchParams,
    Headers,
    Blob,
    AbortController,
    Date: { now: timers.now },
    performance: { now: timers.now },
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    requestAnimationFrame: timers.requestAnimationFrame,
    cancelAnimationFrame: timers.clearTimeout,
    EventSource: createFakeEventSourceClass(esInstances),
    createImageBitmap: async () => ({ width: 800, height: 400, close() {} }),
    fetch: fetchHandler,
    console,
    devicePixelRatio: 1,
    __AGY_CU_BOOT__: { mode, token: 'admin-tok', language: 'en', platform: 'darwin' },
    location: { href: `http://127.0.0.1:54267/${search}`, search },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchWindowEvent(type, ev = {}) {
      for (const fn of winListeners.get(type) || []) fn(ev);
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  vm.createContext(sandbox);
  vm.runInContext(readUi('shared.js'), sandbox);
  vm.runInContext(readUi('coop-client.js'), sandbox);
  vm.runInContext(readUi('i18n.js'), sandbox);
  vm.runInContext(readUi('viewport.js'), sandbox);
  vm.runInContext(readUi('app.js'), sandbox);
  return { sandbox, doc, timers, esInstances, parentObj };
}

function createPipHarness({ fetchHandler } = {}) {
  const timers = createFakeTimers();
  const doc = createFakeDoc();
  const esInstances = [];
  const winListeners = new Map();
  for (const id of [
    'pip-shell', 'pip-viewport', 'pip-canvas', 'pip-agent-cursor-layer', 'pip-agent-cursor',
    'pip-agent-ripple', 'pip-agent-trail', 'pip-agent-trail-line', 'pip-empty', 'pip-empty-text',
    'pip-status-chip', 'pip-peek-dot', 'pip-peek-label', 'pip-rec-badge', 'pip-rec-time',
    'pip-top-status', 'pip-switcher-caret', 'pip-dot', 'pip-label', 'pip-hint', 'pip-meta',
    'pip-zoom-badge', 'pip-toast', 'pip-unlock-gpu', 'pip-pin', 'pip-snap', 'pip-focus',
    'pip-focus-glyph', 'pip-expand', 'pip-expand-glyph', 'pip-pause', 'pip-pause-glyph',
    'pip-record', 'pip-record-glyph', 'pip-stop', 'pip-stop-glyph', 'pip-close', 'pip-resize-grip',
  ]) {
    doc.body.append(createFakeElement('div', doc, { id }));
  }

  const sandbox = {
    window: null,
    document: doc,
    navigator: { language: 'en', clipboard: { write: async () => {} } },
    URL,
    URLSearchParams,
    Headers,
    Blob,
    AbortController,
    Element: Object,
    Date: { now: timers.now },
    performance: { now: timers.now },
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    requestAnimationFrame: timers.requestAnimationFrame,
    cancelAnimationFrame: timers.clearTimeout,
    EventSource: createFakeEventSourceClass(esInstances),
    createImageBitmap: async () => ({ width: 800, height: 400, close() {} }),
    fetch: fetchHandler,
    console,
    devicePixelRatio: 1,
    __AGY_CU_BOOT__: {
      mode: 'pip',
      token: 'admin-tok',
      language: 'en',
      platform: 'darwin',
      initialPid: 101,
      initialWindowId: 1001,
    },
    location: { href: 'http://127.0.0.1:54267/pip', search: '' },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchWindowEvent(type, ev = {}) {
      for (const fn of winListeners.get(type) || []) fn(ev);
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  vm.createContext(sandbox);
  vm.runInContext(readUi('shared.js'), sandbox);
  vm.runInContext(readUi('coop-client.js'), sandbox);
  vm.runInContext(readUi('i18n.js'), sandbox);
  vm.runInContext(readUi('pip.js'), sandbox);
  return { sandbox, doc, timers, esInstances };
}

function createSettingsHarness({ fetchHandler } = {}) {
  const doc = createFakeDoc();
  const winListeners = new Map();
  const make = (tag, id, cls = '') => {
    const node = createFakeElement(tag, doc, { id, className: cls });
    doc.body.append(node);
    return node;
  };
  for (const id of [
    'page-header-wrap', 'main-scroll', 'nav-version', 'about-version', 'nav-update-pill',
    'save-badge', 'btn-refresh-diag', 'btn-open-aux', 'btn-close-header', 'toast',
    'kpi-driver', 'kpi-driver-sub', 'kpi-driver-dot', 'kpi-perms', 'kpi-perms-sub', 'kpi-perms-dot',
    'kpi-profile', 'kpi-profile-sub', 'kpi-perf', 'kpi-perf-sub', 'kpi-perf-dot',
    'pip-hero-badge', 'pip-status-detail', 'telemetry-detail', 'cdp-pill', 'cdp-detail',
    'settings-path-hint', 'native-stream-detail', 'btn-open-screen-rec', 'update-detail',
    'btn-check-update', 'btn-check-update-label', 'btn-apply-update', 'btn-reload-plugin',
    'btn-reload-plugin-label', 'btn-run-doctor', 'doctor-output', 'btn-grant-perms',
    'btn-copy-diag', 'btn-overview-pip-test', 'btn-overview-pip-hide', 'btn-pip-test', 'btn-pip-hide',
    'btn-apply-driver', 'btn-reset-all', 'btn-export-settings', 'btn-import-settings',
    'input-import-settings', 'row-update-section', 'card-driver-cockpit',
    'driver-status-pill', 'driver-ver-badge', 'driver-channel-pill', 'driver-update-hint',
    'btn-driver-refresh', 'btn-driver-check-update', 'btn-driver-apply-update', 'btn-driver-selftest', 'btn-driver-diagnose',
    'btn-driver-diagnose-copy', 'driver-selftest-grid', 'driver-selftest-raw', 'driver-diagnose-out',
    'driver-tcc-meta', 'driver-tcc-bin', 'driver-tcc-bundle', 'driver-tcc-version', 'driver-tcc-daemon',
    'driver-channel-segmented', 'driver-offline-banner', 'driver-online-body',
    'card-cursor-workshop', 'cursor-status-pill', 'cursor-style-grid', 'cursor-timing-segmented',
    'cursor-scale-range', 'cursor-scale-val', 'cursor-opacity-range', 'cursor-opacity-val',
    'cursor-halo-segmented', 'btn-cursor-reset', 'cursor-offline-banner', 'cursor-online-body',
    'set-quality-val', 'set-quality-desc', 'row-jpeg-quality', 'row-auto-install-updates',
    'budget-summary', 'budget-savings', 'budget-fill', 'budget-note', 'btn-clear-overrides',
    'tool-search', 'tool-groups', 'tools-accordion', 'profile-segmented', 'filter-chips', 'tool-modal', 'tool-modal-title',
    'tool-modal-cat', 'tool-modal-status', 'tool-modal-desc', 'tool-modal-params',
    'tool-modal-toggle', 'tool-modal-reset', 'tool-modal-close', 'tool-modal-done',
  ]) {
    make('div', id);
  }
  for (const id of [
    'toggle-auto-pip-overview', 'set-auto-pip', 'set-pip-only-host', 'set-pip-virtual-cursor',
    'set-autofollow', 'set-left-sidebar', 'toggle-telemetry', 'set-auto-check-updates',
    'set-auto-install-updates', 'set-cursor-trail', 'set-cursor-ripple', 'set-cursor-highlight',
    'set-cursor-drag-line', 'set-cursor-scroll-chevrons', 'set-cursor-badge-click',
    'set-cursor-badge-keys', 'set-cursor-badge-text', 'set-cursor-badge-scroll',
    'set-cursor-rotate', 'set-cursor-float',
  ]) {
    make('input', id);
  }
  for (const id of [
    'set-pip-corner', 'set-pip-size', 'set-pip-autohide', 'set-fps', 'set-format', 'set-quality',
    'set-compact-dim', 'set-expanded-dim', 'set-vdisp-preset', 'set-vdisp-name', 'set-driver-path',
  ]) {
    make('select', id);
  }
  for (const tab of ['overview', 'preview', 'mcp', 'host']) {
    const navBtn = make('button', `nav-${tab}`, 'nav-item');
    navBtn.dataset.tab = tab;
    make('section', `tab-${tab}`, 'tab-panel');
  }

  const parentObj = { postMessage: () => {} };
  const sandbox = {
    window: null,
    parent: parentObj,
    document: doc,
    navigator: { language: 'en', clipboard: { writeText: async () => {} } },
    URL,
    URLSearchParams,
    Headers,
    Blob,
    setTimeout,
    clearTimeout,
    fetch: fetchHandler,
    console,
    __AGY_CU_BOOT__: { mode: 'settings', token: 'admin-tok', language: 'en', version: '0.3.25', embeddedHost: true },
    location: { href: 'http://127.0.0.1:54267/settings', search: '' },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchWindowEvent(type, ev = {}) {
      for (const fn of winListeners.get(type) || []) fn(ev);
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  vm.createContext(sandbox);
  vm.runInContext(readUi('shared.js'), sandbox);
  vm.runInContext(readUi('coop-client.js'), sandbox);
  vm.runInContext(readUi('i18n.js'), sandbox);
  vm.runInContext(readUi('settings.js'), sandbox);
  return { sandbox, doc, parentObj };
}

test('app.js uses /api/settings?compact=1, hot-syncs on settings_updated/settings_reset, updates defaultFps & schedules fresh frame without stale ETag', async () => {
  const settingsUrls = [];
  const frameCalls = [];
  let currentSettings = {
    language: 'en',
    autoFollow: true,
    defaultFps: 'auto',
    streamFormat: 'jpeg',
    jpegQuality: 80,
    compactDimension: 680,
    expandedDimension: 1600,
    pipVirtualCursor: true,
  };

  const fetchHandler = async (url, options = {}) => {
    if (url.startsWith('/api/settings')) {
      settingsUrls.push(url);
      return { ok: true, status: 200, async json() { return { ok: true, settings: { ...currentSettings } }; } };
    }
    if (url.startsWith('/api/state')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            ok: true,
            status: 'ready',
            windows: [{ pid: 101, windowId: 1001, appName: 'Notes', title: 'Doc', bounds: { x: 0, y: 0, width: 800, height: 400 } }],
            displays: [],
            sessions: [],
            recentActivity: [],
            recommendedTarget: { pid: 101, windowId: 1001 },
            pip: { supported: true, visible: false },
          };
        },
      };
    }
    if (url.startsWith('/api/frame')) {
      frameCalls.push({ url, ifNoneMatch: options.headers?.['If-None-Match'] || '' });
      return {
        ok: true,
        status: 200,
        headers: new Headers({ etag: `"etag-${frameCalls.length}"` }),
        async blob() { return new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }); },
      };
    }
    return { ok: true, status: 200, async json() { return { ok: true }; } };
  };

  const aux = createAuxHarness({ mode: 'viewer', fetchHandler });
  await flushMicrotasks();
  await flushMicrotasks();

  assert.equal(settingsUrls[0], '/api/settings?compact=1', 'initial boot must fetch compact settings');
  const es = aux.esInstances[0];
  es.emit('open');

  // Let initial frame capture populate state.lastEtag
  await aux.timers.advance(50);
  assert.ok(frameCalls.length >= 1, 'initial frame capture should run');
  assert.match(frameCalls[0].url, /format=jpeg/);
  assert.match(frameCalls[0].url, /quality=80/);

  // Non-settings state-hint must NOT re-fetch /api/settings?compact=1
  const settingsBefore = settingsUrls.length;
  es.emit('state-hint', { reason: 'window_moved', force: false });
  await flushMicrotasks();
  assert.equal(settingsUrls.length, settingsBefore);

  // Live Settings update via SSE state-hint (settings_updated)
  currentSettings = { ...currentSettings, defaultFps: 15, streamFormat: 'png', jpegQuality: 92, expandedDimension: 1200 };
  const framesBefore = frameCalls.length;
  es.emit('state-hint', { reason: 'settings_updated', force: false });
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(settingsUrls.length, settingsBefore + 1);
  assert.equal(settingsUrls.at(-1), '/api/settings?compact=1');
  assert.equal(aux.doc.getElementById('fps-select').value, '15', 'defaultFps must hot-sync #fps-select');

  // Scheduled fresh frame should drop stale ETag and pick up new format/maxDim
  await aux.timers.advance(25);
  assert.ok(frameCalls.length > framesBefore, 'settings_updated must schedule a fresh frame');
  const latestFrame = frameCalls.at(-1);
  assert.equal(latestFrame.ifNoneMatch, '', 'state.lastEtag must be cleared on live settings reload');
  assert.match(latestFrame.url, /format=png/);
  assert.match(latestFrame.url, /dim=1200/);

  // settings_reset also triggers hot-sync back to auto
  currentSettings = { ...currentSettings, defaultFps: 'auto', streamFormat: 'jpeg' };
  es.emit('state-hint', { reason: 'settings_reset', force: true });
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(settingsUrls.length, settingsBefore + 2);
  assert.equal(aux.doc.getElementById('fps-select').value, 'auto');

  aux.sandbox.dispatchWindowEvent('beforeunload');
});

test('app.js handleSsePip switches autoFollow target immediately without 6.5s poll lag and respects conversationId isolation', async () => {
  const frameUrls = [];
  const fetchHandler = async (url) => {
    if (url.startsWith('/api/settings')) {
      return { ok: true, status: 200, async json() { return { ok: true, settings: { language: 'en', autoFollow: true } }; } };
    }
    if (url.startsWith('/api/state')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            ok: true,
            status: 'ready',
            windows: [
              { pid: 101, windowId: 1001, appName: 'Notes', title: 'Doc', bounds: { x: 0, y: 0, width: 800, height: 400 } },
              { pid: 202, windowId: 2002, appName: 'Safari', title: 'Web', bounds: { x: 0, y: 0, width: 1000, height: 600 } },
            ],
            displays: [],
            sessions: [],
            recentActivity: [],
            recommendedTarget: { pid: 101, windowId: 1001 },
            pip: { supported: true, visible: false },
          };
        },
      };
    }
    if (url.startsWith('/api/frame')) {
      frameUrls.push(url);
      return {
        ok: true,
        status: 200,
        headers: new Headers({ etag: '"e1"' }),
        async blob() { return new Blob([new Uint8Array([1, 2])], { type: 'image/jpeg' }); },
      };
    }
    return { ok: true, status: 200, async json() { return { ok: true }; } };
  };

  const aux = createAuxHarness({ mode: 'auxpane', search: '?conversationId=conv-A', fetchHandler });
  await flushMicrotasks();
  await flushMicrotasks();
  const es = aux.esInstances[0];
  es.emit('open');

  // Foreign conversation pip event must be ignored (PITFALLS [sidecar/sse-conversation-scope])
  es.emit('pip', {
    conversationId: 'conv-OTHER',
    pip: {
      visible: true,
      supported: true,
      activeTarget: { pid: 202, windowId: 2002, appName: 'Safari' },
      inflightCount: 1,
      actionEnded: false,
      lastDirectActivityAt: aux.timers.now(),
    },
  });
  await aux.timers.advance(50);
  assert.equal(frameUrls.filter((u) => u.includes('pid=202')).length, 0, 'foreign conversation pip must not switch target');

  // Matching conversation pip event with new target switches immediately (within 25ms, no 6.5s poll wait!)
  es.emit('pip', {
    conversationId: 'conv-A',
    pip: {
      visible: true,
      supported: true,
      activeTarget: { pid: 202, windowId: 2002, appName: 'Safari' },
      inflightCount: 1,
      actionEnded: false,
      lastDirectActivityAt: aux.timers.now(),
    },
  });
  await aux.timers.advance(25);
  assert.ok(
    frameUrls.some((u) => u.includes('pid=202') && u.includes('window_id=2002')),
    'autoFollow must switch selected target and capture frame immediately on SSE pip',
  );

  aux.sandbox.dispatchWindowEvent('beforeunload');
});

test('app.js avoids redundant pollState on same-conversation agy-cu-host-context when SSE is connected', async () => {
  const stateUrls = [];
  const fetchHandler = async (url) => {
    if (url.startsWith('/api/settings')) {
      return { ok: true, status: 200, async json() { return { ok: true, settings: { language: 'en', autoFollow: true } }; } };
    }
    if (url.startsWith('/api/state')) {
      stateUrls.push(url);
      return { ok: true, status: 200, async json() { return { ok: true, status: 'ready', windows: [], displays: [], sessions: [], recentActivity: [], pip: { supported: true, visible: false } }; } };
    }
    if (url.startsWith('/api/host/context')) {
      return { ok: true, status: 200, async json() { return { ok: true, changed: false }; } };
    }
    return { ok: true, status: 200, async json() { return { ok: true }; } };
  };

  const aux = createAuxHarness({ mode: 'auxpane', search: '?conversationId=conv-1', fetchHandler });
  await flushMicrotasks();
  await flushMicrotasks();
  aux.esInstances[0].emit('open');

  const countBeforeSame = stateUrls.length;
  aux.sandbox.dispatchWindowEvent('message', {
    source: aux.parentObj,
    data: { type: 'agy-cu-host-context', conversationId: 'conv-1' },
  });
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(stateUrls.length, countBeforeSame, 'same-conversation host context while SSE connected must skip redundant pollState');

  // Actual conversation switch still triggers single force pollState
  aux.sandbox.dispatchWindowEvent('message', {
    source: aux.parentObj,
    data: { type: 'agy-cu-host-context', conversationId: 'conv-2' },
  });
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(stateUrls.length, countBeforeSame + 1);
  assert.equal(stateUrls.at(-1), '/api/state?force=1&conversationId=conv-2');

  aux.sandbox.dispatchWindowEvent('beforeunload');
});

test('app.js expands Activity Timeline via GET /api/activity?limit=40, caps filmstrip at 16, handles fallback gracefully, and exports format=cua_script', async () => {
  const activityUrls = [];
  const exportUrls = [];
  const fullItems = Array.from({ length: 40 }, (_, i) => ({
    id: `item-${i + 1}`,
    tool: 'click',
    app: 'Notes',
    phase: 'finish',
    ts: 1_999_000 - i * 1000,
    thumbnailId: i < 20 ? `thumb-${i + 1}` : null,
  }));
  let failActivityFetch = false;

  const fetchHandler = async (url) => {
    if (url.startsWith('/api/settings')) {
      return { ok: true, status: 200, async json() { return { ok: true, settings: { language: 'en', autoFollow: true } }; } };
    }
    if (url.startsWith('/api/state')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            ok: true,
            status: 'ready',
            windows: [],
            displays: [],
            sessions: [],
            recentActivity: fullItems.slice(0, 16),
            pip: { supported: true, visible: false },
          };
        },
      };
    }
    if (url.startsWith('/api/activity/export')) {
      exportUrls.push(url);
      return {
        ok: true,
        status: 200,
        async json() {
          return { ok: true, format: 'cua_script', stepCount: 2, content: 'await cua.call("click", { x: 10, y: 20 });', filename: 'agy-cua-script.js' };
        },
      };
    }
    if (url.startsWith('/api/activity?')) {
      activityUrls.push(url);
      if (failActivityFetch) {
        return { ok: false, status: 500, async json() { return { ok: false, error: 'boom' }; } };
      }
      return { ok: true, status: 200, async json() { return { ok: true, items: fullItems, total: fullItems.length }; } };
    }
    return { ok: true, status: 200, async json() { return { ok: true }; } };
  };

  const aux = createAuxHarness({ mode: 'auxpane', search: '?conversationId=conv-40', fetchHandler });
  await flushMicrotasks();
  await flushMicrotasks();

  // Collapsed state shows 16 items from /api/state
  assert.equal(aux.doc.getElementById('activity-count-badge').textContent, '16');

  // Expand timeline -> fetches GET /api/activity?limit=40&conversationId=conv-40
  aux.doc.getElementById('activity-head').click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(activityUrls[0], '/api/activity?limit=40&conversationId=conv-40');
  assert.equal(aux.doc.getElementById('activity-list').querySelectorAll('.activity-row').length, 40);
  // Filmstrip is capped at 16 thumbnails even though 20 items have thumbnailId
  assert.equal(aux.doc.getElementById('activity-filmstrip').querySelectorAll('.filmstrip-item').length, 16);

  // Subsequent pollState (returning only 16 items) preserves expanded 40-item history
  aux.esInstances[0].emit('state-hint', { force: false });
  await aux.timers.advance(150);
  assert.equal(aux.doc.getElementById('activity-list').querySelectorAll('.activity-row').length, 40);

  // Script export button requests format=cua_script
  aux.doc.getElementById('btn-export-script').click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(exportUrls[0], '/api/activity/export?format=cua_script&conversationId=conv-40');

  // Collapse and re-expand with failing /api/activity -> graceful fallback preserves existing items
  aux.doc.getElementById('activity-head').click();
  failActivityFetch = true;
  aux.doc.getElementById('activity-head').click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.ok(aux.doc.getElementById('activity-list').querySelectorAll('.activity-row').length >= 16);

  aux.sandbox.dispatchWindowEvent('beforeunload');
});

test('pip.js fetches /api/settings?compact=1, hot-syncs on SSE state-hint settings_updated/settings_reset, and drops duplicate mousemove listener', async () => {
  const settingsUrls = [];
  let pipSettings = { defaultFps: 'auto', streamFormat: 'jpeg', jpegQuality: 82, pipVirtualCursor: true };

  const fetchHandler = async (url) => {
    if (url.startsWith('/api/settings')) {
      settingsUrls.push(url);
      return { ok: true, status: 200, async json() { return { ok: true, settings: { ...pipSettings } }; } };
    }
    if (url.startsWith('/api/state')) {
      return { ok: true, status: 200, async json() { return { ok: true, windows: [], pip: { supported: true, visible: true } }; } };
    }
    return { ok: true, status: 304, headers: new Headers() };
  };

  const pip = createPipHarness({ fetchHandler });
  await flushMicrotasks();
  await flushMicrotasks();

  assert.equal(settingsUrls[0], '/api/settings?compact=1', 'pip.js must boot with compact settings');
  const shell = pip.doc.getElementById('pip-shell');
  assert.ok((shell._listeners.get('pointermove') || []).length >= 1);
  assert.ok((shell._listeners.get('pointerover') || []).length >= 1);
  assert.equal((shell._listeners.get('mousemove') || []).length, 0, 'duplicate mousemove listener must be removed');

  const es = pip.esInstances[0];
  assert.ok(es, 'pip.js should open SSE stream');
  const countBefore = settingsUrls.length;

  es.emit('state-hint', { reason: 'window_moved' });
  await flushMicrotasks();
  assert.equal(settingsUrls.length, countBefore, 'non-settings state-hint must not trigger syncSettings');

  pipSettings = { ...pipSettings, defaultFps: 30, streamFormat: 'png' };
  es.emit('state-hint', { reason: 'settings_updated' });
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(settingsUrls.length, countBefore + 1);
  assert.equal(settingsUrls.at(-1), '/api/settings?compact=1');

  es.emit('state-hint', { reason: 'settings_reset' });
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(settingsUrls.length, countBefore + 2);

  pip.sandbox.dispatchWindowEvent('beforeunload');
});

test('settings.js refreshes diagnostics after driver update & reset-all, enforces ev.source postMessage guards (with i18n.js), and removes dead DOM/CSS code', async () => {
  const diagUrls = [];
  const hostContextPosts = [];
  let driverVersion = '0.72.0';

  const baseSettings = {
    language: 'en',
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

  const fetchHandler = async (url, options = {}) => {
    if (url === '/api/settings' && (!options.method || options.method === 'GET')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            ok: true,
            settings: { ...baseSettings },
            defaults: { ...baseSettings },
            profileSets: { minimal: [], desktop: [], 'desktop+browser': [] },
            toolsCatalog: [],
          };
        },
      };
    }
    if (url.startsWith('/api/diagnostics')) {
      diagUrls.push(url);
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            ok: true,
            version: '0.3.25',
            platform: 'darwin',
            cliVersion: `v${driverVersion}`,
            bridge: { binaryFound: true, binaryPath: '/usr/local/bin/cua-driver', serverInfo: { version: driverVersion } },
            permissions: { accessibility: true, screenRecording: true },
            captureStats: { bytesSaved: 0, coalescedHits: 0, avgLatencyMs: 0 },
            cdp: { enabled: true, mounted: true, cdpPort: 9222 },
            pip: { supported: true, visible: false, corner: 'top-left', autoHideSec: 8 },
            policySummary: { profile: 'desktop', enabledCount: 10, totalCount: 63 },
          };
        },
      };
    }
    if (url.startsWith('/api/driver/status')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            ok: true,
            available: true,
            version: driverVersion,
            channel: 'stable',
            update: { updateAvailable: true, currentVersion: driverVersion, latestVersion: '0.73.0' },
          };
        },
      };
    }
    if (url === '/api/driver/update' && options.method === 'POST') {
      driverVersion = '0.73.0';
      return { ok: true, status: 200, async json() { return { ok: true, updated: true, newVersion: '0.73.0' }; } };
    }
    if (url === '/api/settings/reset' && options.method === 'POST') {
      return { ok: true, status: 200, async json() { return { ok: true, settings: { ...baseSettings } }; } };
    }
    if (url === '/api/host/context' && options.method === 'POST') {
      hostContextPosts.push(JSON.parse(options.body || '{}'));
      return { ok: true, status: 200, async json() { return { ok: true }; } };
    }
    return { ok: true, status: 200, async json() { return { ok: true }; } };
  };

  const s = createSettingsHarness({ fetchHandler });
  await flushMicrotasks();
  await flushMicrotasks();
  assert.match(s.doc.getElementById('kpi-driver').textContent, /0\.72\.0/);

  // 1. Driver update --apply refreshes diagnostics so Driver Engine KPI updates immediately
  const diagBeforeUpdate = diagUrls.length;
  const btnUpdate = s.doc.getElementById('btn-driver-apply-update');
  btnUpdate.click(); // arm 2-step confirm
  btnUpdate.click(); // confirm apply
  await flushMicrotasks();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.ok(diagUrls.length > diagBeforeUpdate, 'driver update must trigger loadDiagnostics');
  assert.equal(diagUrls.at(-1), '/api/diagnostics?force=1');
  assert.match(s.doc.getElementById('kpi-driver').textContent, /0\.73\.0/);

  // 2. btn-reset-all refreshes diagnostics after reset succeeds
  const diagBeforeReset = diagUrls.length;
  const btnReset = s.doc.getElementById('btn-reset-all');
  btnReset.click(); // arm
  btnReset.click(); // confirm
  await flushMicrotasks();
  await flushMicrotasks();
  assert.ok(diagUrls.length > diagBeforeReset, 'btn-reset-all must trigger loadDiagnostics');
  assert.equal(diagUrls.at(-1), '/api/diagnostics?force=1');

  // 3. postMessage ev.source guards in settings.js AND i18n.js reject foreign sources
  const foreignSource = { foreign: true };
  s.doc.getElementById('toast').classList.add('hidden');
  s.sandbox.dispatchWindowEvent('message', {
    source: foreignSource,
    data: { type: 'agy-cu-open-aux-result', opened: false },
  });
  assert.equal(s.doc.getElementById('toast').classList.contains('hidden'), true, 'foreign open-aux-result must be ignored');

  s.sandbox.dispatchWindowEvent('message', {
    source: foreignSource,
    data: { type: 'agy-cu-host-context', conversationId: 'evil-conv' },
  });
  await flushMicrotasks();
  assert.equal(hostContextPosts.length, 0, 'foreign host-context must be ignored');

  const rowUpdate = s.doc.getElementById('row-update-section');
  s.sandbox.dispatchWindowEvent('message', {
    source: foreignSource,
    data: { type: 'agy-cu-focus-update' },
  });
  assert.equal(rowUpdate.classList.contains('row-highlight'), false, 'foreign focus-update must be ignored');

  // i18n.js agy-cu-host-lang guard
  s.sandbox.AgyCuI18n.setLang('auto');
  s.sandbox.AgyCuI18n.setHostLang('en');
  assert.equal(s.sandbox.AgyCuI18n.lang, 'en');
  s.sandbox.dispatchWindowEvent('message', {
    source: foreignSource,
    data: { type: 'agy-cu-host-lang', lang: 'zh-CN' },
  });
  assert.equal(s.sandbox.AgyCuI18n.lang, 'en', 'foreign agy-cu-host-lang must be ignored');

  // Valid parent source is accepted for both settings.js and i18n.js
  s.sandbox.dispatchWindowEvent('message', {
    source: s.parentObj,
    data: { type: 'agy-cu-host-context', conversationId: 'valid-conv' },
  });
  s.sandbox.dispatchWindowEvent('message', {
    source: s.parentObj,
    data: { type: 'agy-cu-focus-update' },
  });
  s.sandbox.dispatchWindowEvent('message', {
    source: s.parentObj,
    data: { type: 'agy-cu-host-lang', lang: 'zh-CN' },
  });
  await flushMicrotasks();
  assert.deepEqual(hostContextPosts, [{ conversationId: 'valid-conv' }]);
  assert.equal(rowUpdate.classList.contains('row-highlight'), true);
  assert.equal(s.sandbox.AgyCuI18n.lang, 'zh-CN');

  // 4. Dead DOM ID references & dead CSS rule removed
  const settingsJs = readUi('settings.js');
  for (const deadId of ['section-title', 'section-desc', 'set-language', 'btn-nav-pip', 'btn-back-top']) {
    assert.equal(settingsJs.includes(deadId), false, `dead DOM ID ${deadId} must be removed from settings.js`);
  }
  const settingsCss = readUi('settings.css');
  assert.equal(settingsCss.includes('.about-section-label'), false, 'dead .about-section-label rule must be removed from settings.css');
});

test('i18n.js provides bilingual pip.act.* labels for all 12 browser tools with 100% zh-CN/en parity and strict UI hygiene', () => {
  const i18nSrc = readUi('i18n.js');
  const dictMatch = i18nSrc.match(/'zh-CN':\s*\{([\s\S]*?)\n    \},\n\n    en:\s*\{([\s\S]*?)\n    \},\n  \};/);
  assert.ok(dictMatch, 'zh-CN and en dictionaries must exist');
  const extractKeys = (block) => [...block.matchAll(/^\s*'([^']+)':/gm)].map((m) => m[1]);
  const zhKeys = extractKeys(dictMatch[1]);
  const enKeys = extractKeys(dictMatch[2]);
  assert.equal(zhKeys.length, new Set(zhKeys).size, 'no duplicate zh-CN keys');
  assert.equal(enKeys.length, new Set(enKeys).size, 'no duplicate en keys');
  assert.deepEqual(zhKeys.filter((k) => !new Set(enKeys).has(k)), [], 'zh-CN/en parity');
  assert.deepEqual(enKeys.filter((k) => !new Set(zhKeys).has(k)), [], 'en/zh-CN parity');

  const doc = createFakeDoc();
  const sandbox = {
    window: null,
    document: doc,
    navigator: { language: 'zh-CN' },
    URLSearchParams,
    location: { search: '' },
    __AGY_CU_BOOT__: { language: 'zh-CN' },
    addEventListener() {},
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(i18nSrc, sandbox);
  const I18N = sandbox.AgyCuI18n;

  const browserTools = [
    'page',
    'get_browser_state',
    'browser_prepare',
    'browser_navigate',
    'browser_motion_policy',
    'browser_click',
    'browser_type',
    'browser_select',
    'browser_dialog',
    'browser_set_input_files',
    'browser_download',
    'browser_pointer',
  ];

  for (const tool of browserTools) {
    I18N.setLang('zh-CN');
    const zh = I18N.formatActionLabel(tool, 'Chrome', false);
    assert.ok(zh.includes('Chrome') && !zh.includes(tool), `zh-CN must localize ${tool}, got: ${zh}`);
    I18N.setLang('en');
    const en = I18N.formatActionLabel(tool, 'Chrome', false);
    assert.ok(en.includes('Chrome') && !en.includes(tool), `en must localize ${tool}, got: ${en}`);
  }

  for (const f of ['app.js', 'pip.js', 'settings.js', 'i18n.js']) {
    const src = readUi(f);
    assert.doesNotMatch(src, /^\s*(import|export)\s+/m, `${f} must remain classic IIFE`);
    assert.doesNotMatch(src, /\/Users\/lu|Powertools/, `${f} hygiene check`);
  }
  assert.doesNotMatch(readUi('settings.css'), /\/Users\/lu|Powertools/);
});

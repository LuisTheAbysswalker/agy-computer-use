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

function createPipHarness({ fetchHandler, nativeMessages = [] } = {}) {
  const timers = createFakeTimers();
  const doc = createFakeDoc();
  const esInstances = [];
  const winListeners = new Map();

  for (const id of [
    'pip-shell', 'pip-viewport', 'pip-canvas', 'pip-agent-cursor-layer', 'pip-agent-cursor',
    'pip-agent-ripple', 'pip-agent-trail', 'pip-agent-trail-line', 'pip-takeover-ripple',
    'pip-empty', 'pip-empty-text', 'pip-status-chip', 'pip-peek-dot', 'pip-peek-label',
    'pip-rec-badge', 'pip-rec-time', 'pip-top-status', 'pip-switcher-caret', 'pip-dot',
    'pip-label', 'pip-hint', 'pip-meta', 'pip-zoom-badge', 'pip-toast', 'pip-unlock-gpu',
    'pip-pin', 'pip-snap', 'pip-focus', 'pip-focus-glyph', 'pip-expand', 'pip-expand-glyph',
    'pip-takeover', 'pip-takeover-glyph', 'pip-pause', 'pip-pause-glyph',
    'pip-agent-pause', 'pip-agent-pause-glyph', 'pip-record', 'pip-record-glyph',
    'pip-stop', 'pip-stop-glyph', 'pip-close', 'pip-resize-grip',
    'pip-guardrail-capsule', 'pip-gr-icon', 'pip-gr-summary', 'pip-gr-timer',
    'pip-gr-once', 'pip-gr-session', 'pip-gr-deny',
    'pip-paused-bar', 'pip-paused-reason', 'pip-paused-note', 'pip-paused-resume', 'pip-paused-abort',
  ]) {
    const tag = id.includes('note') ? 'input' : id.includes('gr-once') || id.includes('gr-session') || id.includes('gr-deny') || id.includes('resume') || id.includes('abort') ? 'button' : 'div';
    const rect = id === 'pip-viewport' ? { left: 0, top: 0, width: 800, height: 600 } : { left: 10, top: 10, width: 28, height: 28 };
    const cls =
      id === 'pip-guardrail-capsule' || id === 'pip-paused-bar' || id === 'pip-takeover' || id === 'pip-toast'
        ? 'hidden'
        : '';
    doc.body.append(createFakeElement(tag, doc, { id, className: cls, rect }));
  }

  const sandbox = {
    window: null,
    document: doc,
    navigator: { language: 'en', clipboard: { write: async () => {} } },
    webkit: {
      messageHandlers: {
        pipHost: {
          postMessage(msg) {
            nativeMessages.push(msg);
          },
        },
      },
    },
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

function createAuxHarness({ mode = 'auxpane', fetchHandler } = {}) {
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
  make('span', 'live-pill-text');
  make('span', 'sse-dot', 'hidden');
  make('section', 'state-panel', 'hidden');
  make('section', 'standby-card');
  make('span', 'standby-dot');
  make('div', 'standby-title');
  make('p', 'standby-desc');
  make('button', 'btn-standby-pip');
  make('section', 'preview-card', mode === 'viewer' ? '' : 'hidden');
  const stageWrap = make('div', 'stage-wrap', 'stage-wrap', { left: 0, top: 0, width: 400, height: 200 });
  stageWrap.append(
    createFakeElement('canvas', doc, { id: 'preview-canvas', rect: { left: 0, top: 0, width: 400, height: 200 } }),
    createFakeElement('div', doc, { id: 'stage-cursor-layer', className: 'vcursor-layer' }),
    createFakeElement('div', doc, { id: 'stage-annotations-layer', className: 'annotations-layer hidden' }),
  );
  make('div', 'stage-empty');
  make('p', 'stage-empty-text');
  make('span', 'caption-app');
  make('span', 'caption-vdisp', 'hidden');
  make('span', 'caption-meta');
  make('button', 'btn-collapse-preview');
  make('button', 'btn-record');
  make('span', 'rec-icon');
  make('span', 'rec-duration-badge', 'hidden');
  make('select', 'window-select');
  make('div', 'window-list');
  make('span', 'window-count-badge');
  make('input', 'window-filter');
  make('section', 'activity-panel', 'hidden');
  make('div', 'activity-head');
  make('span', 'activity-chevron');
  make('span', 'activity-count-badge');
  make('button', 'btn-export-steps');
  make('span', 'export-steps-label');
  make('button', 'btn-export-script');
  make('span', 'export-script-label');
  make('button', 'btn-activity-clear');
  make('div', 'activity-filmstrip', 'hidden');
  make('div', 'filmstrip-preview', 'hidden');
  make('div', 'activity-list', 'hidden');
  make('section', 'sessions-panel');
  make('div', 'sessions-head');
  make('span', 'sessions-chevron');
  make('span', 'sessions-count-badge');
  make('div', 'sessions-list', 'hidden');
  const fpsSelect = make('select', 'fps-select');
  fpsSelect.options = ['auto', '3', '6', '10', '15', '30'].map((v) => ({ value: v }));
  fpsSelect.value = 'auto';

  for (const id of [
    'btn-open-settings', 'btn-pip-toggle', 'pip-toggle-label', 'btn-pip-stage', 'btn-refresh',
    'btn-autofollow', 'btn-vdisp', 'vdisp-btn-label', 'btn-vdisp-inline', 'vdisp-inline-label',
    'btn-move-vdisp', 'move-vdisp-label', 'btn-pause', 'pause-icon', 'btn-copy-snap',
    'btn-snapshot', 'btn-popout', 'btn-revoke', 'btn-revoke-inline', 'tele-perf', 'viewer-title',
    'lb-title', 'lb-dims', 'lb-live-dot', 'lb-perf', 'lb-zoom-in', 'lb-zoom-out', 'lb-zoom-reset',
    'lb-zoom-label', 'lb-copy-snap', 'lb-popout', 'lb-close', 'toast',
  ]) {
    make('div', id, id === 'toast' ? 'hidden' : '');
  }

  if (mode !== 'viewer') {
    make('section', 'guardrail-capsule', 'hidden');
    make('span', 'gr-icon');
    make('span', 'gr-summary');
    make('span', 'gr-timer');
    make('button', 'btn-gr-once');
    make('button', 'btn-gr-session');
    make('button', 'btn-gr-deny');
    make('section', 'agent-paused-bar', 'hidden');
    make('span', 'agent-paused-reason');
    make('input', 'agent-paused-note');
    make('button', 'btn-agent-resume');
    make('button', 'btn-agent-abort');
    make('button', 'btn-agent-pause-standby');
    make('span', 'agent-pause-standby-label');
    make('button', 'btn-agent-pause-inline');
    make('span', 'agent-pause-inline-label');
    make('button', 'btn-clear-annotations', 'hidden');
    make('button', 'lb-takeover-toggle');
    make('span', 'lb-takeover-icon');
    make('span', 'lb-takeover-label');
    make('button', 'lb-clear-annotations', 'hidden');
    make('span', 'lb-clear-ann-icon');
    make('span', 'lb-clear-ann-label');
    make('button', 'lb-xray-toggle');
    make('span', 'lb-xray-icon');
    make('span', 'lb-xray-label');
    make('button', 'lb-xray-refresh', 'hidden');
    make('span', 'lb-xray-refresh-icon');
  }

  const lb = make('div', 'lightbox', mode === 'viewer' ? '' : 'hidden');
  const lbVp = createFakeElement('div', doc, { id: 'lb-viewport', rect: { left: 0, top: 0, width: 800, height: 600 } });
  lbVp.append(
    createFakeElement('canvas', doc, { id: 'lb-canvas', rect: { left: 0, top: 0, width: 800, height: 600 } }),
    createFakeElement('div', doc, { id: 'lb-cursor-layer', className: 'vcursor-layer' }),
  );
  if (mode !== 'viewer') {
    lbVp.append(
      createFakeElement('div', doc, { id: 'lb-annotations-layer', className: 'annotations-layer hidden' }),
      createFakeElement('div', doc, { id: 'lb-xray-layer', className: 'xray-layer hidden' }),
    );
    const tkLayer = createFakeElement('div', doc, { id: 'lb-takeover-layer', className: 'takeover-layer hidden' });
    tkLayer.append(
      createFakeElement('div', doc, { id: 'lb-takeover-badge' }),
      createFakeElement('div', doc, { id: 'lb-takeover-ripple' }),
    );
    lbVp.append(tkLayer);
  }
  lb.append(lbVp);

  const sandbox = {
    window: null,
    parent: { postMessage() {} },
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
    __AGY_CU_BOOT__: { mode, token: mode === 'viewer' ? 'viewer-tok' : 'admin-tok', language: 'en', platform: 'linux' },
    location: { href: `http://127.0.0.1:54267/${mode === 'viewer' ? 'viewer' : ''}`, search: '' },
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
    'btn-run-doctor', 'doctor-output', 'btn-grant-perms', 'btn-copy-diag',
    'btn-overview-pip-test', 'btn-overview-pip-hide', 'btn-pip-test', 'btn-pip-hide',
    'btn-reset-all', 'btn-export-settings', 'btn-import-settings', 'input-import-settings',
    'row-update-section', 'card-driver-cockpit', 'card-cursor-workshop', 'card-coop-guardrails',
    'btn-coop-toggle', 'btn-coop-toggle-label', 'coop-status-pill',
    'row-guardrails-timeout', 'row-guardrails-apps', 'guardrails-apps-count', 'btn-save-guardrails-apps',
    'set-quality-val', 'set-quality-desc', 'row-jpeg-quality', 'row-auto-install-updates',
    'budget-summary', 'budget-savings', 'budget-fill', 'btn-clear-overrides',
    'tool-search', 'tool-groups', 'profile-segmented', 'tool-filter-chips',
  ]) {
    make('div', id);
  }
  for (const id of [
    'toggle-auto-pip-overview', 'set-auto-pip', 'set-pip-only-host', 'set-pip-virtual-cursor',
    'set-autofollow', 'set-left-sidebar', 'toggle-telemetry', 'set-auto-check-updates',
    'set-auto-install-updates', 'set-double-esc-pause', 'set-human-override-mouse',
    'set-annotate-on-action', 'set-guardrails-enabled', 'set-guardrails-timeout',
  ]) {
    make('input', id);
  }
  make('textarea', 'set-guardrails-apps');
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

  const sandbox = {
    window: null,
    parent: { postMessage() {} },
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
    __AGY_CU_BOOT__: { mode: 'settings', token: 'admin-tok', language: 'en', version: '0.4.0', embeddedHost: true },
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
  vm.runInContext(readUi('tool-docs-zh.js'), sandbox);
  vm.runInContext(readUi('i18n.js'), sandbox);
  vm.runInContext(readUi('settings.js'), sandbox);
  return { sandbox, doc };
}

test('zero ES module syntax, v0.4.0 version lockstep, 4-tab settings invariant, and viewer.html admin isolation', () => {
  const uiJsFiles = ['shared.js', 'coop-client.js', 'i18n.js', 'tool-docs-zh.js', 'pip.js', 'app.js', 'settings.js'];
  for (const file of uiJsFiles) {
    const src = readUi(file);
    assert.doesNotMatch(src, /^\s*(import|export)\s/m, `${file} must be zero-build classic IIFE without ES module syntax`);
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const ver = pkg.version;
  const escapedVer = ver.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const settingsHtml = readUi('settings.html');
  const settingsJs = readUi('settings.js');
  assert.match(settingsHtml, new RegExp(`id="nav-version"[^>]*>v${escapedVer}<`), `settings.html nav-version must be v${ver}`);
  assert.match(settingsHtml, new RegExp(`id="about-version"[^>]*>v${escapedVer}<`), `settings.html about-version must be v${ver}`);
  assert.equal((settingsJs.match(new RegExp(`'${escapedVer}'`, 'g')) || []).length, 2, `settings.js must lockstep ${ver} in both fallback places`);
  assert.doesNotMatch(settingsHtml, /0\.3\.27/, 'settings.html must not contain stale 0.3.27');
  assert.doesNotMatch(settingsJs, /0\.3\.27/, 'settings.js must not contain stale 0.3.27');

  const tabMatches = settingsHtml.match(/role="tab"/g) || [];
  assert.equal(tabMatches.length, 4, 'settings.html must maintain strictly 4 tabs');
  assert.match(settingsHtml, /id="card-coop-guardrails"/, 'settings.html must include coop & guardrails card');

  const viewerHtml = readUi('viewer.html');
  for (const forbidden of [
    'guardrail-capsule',
    'agent-paused-bar',
    'btn-agent-pause',
    'lb-takeover',
    'lb-annotations-layer',
    'lb-clear-annotations',
  ]) {
    assert.ok(!viewerHtml.includes(forbidden), `viewer.html must NOT expose admin element ${forbidden}`);
  }
});

test('i18n.js has 100% zh-CN / en key alignment and annotate_screen localization is present', () => {
  const src = readUi('i18n.js');
  const extractKeys = (block) => {
    const keys = [];
    for (const m of block.matchAll(/^\s*'([^']+)'\s*:\s*'([^']*)'/gm)) {
      keys.push([m[1], m[2]]);
    }
    return keys;
  };
  const enSplit = src.indexOf('\n    en: {');
  assert.ok(enSplit > 0, 'en dictionary section must exist');
  const zhBlock = src.slice(0, enSplit);
  const enBlock = src.slice(enSplit);
  const zhEntries = extractKeys(zhBlock);
  const enEntries = extractKeys(enBlock);
  const zhKeys = new Set(zhEntries.map(([k]) => k));
  const enKeys = new Set(enEntries.map(([k]) => k));

  const missingInEn = [...zhKeys].filter((k) => !enKeys.has(k));
  const missingInZh = [...enKeys].filter((k) => !zhKeys.has(k));
  assert.deepEqual(missingInEn, [], `Keys missing in en: ${missingInEn.join(', ')}`);
  assert.deepEqual(missingInZh, [], `Keys missing in zh-CN: ${missingInZh.join(', ')}`);
  for (const [k, v] of [...zhEntries, ...enEntries]) {
    assert.ok(v.length > 0, `i18n value for ${k} must be non-empty`);
  }
  assert.ok(zhKeys.has('pip.act.annotate_screen'));
  assert.ok(zhKeys.has('coop.guardrail.allow_once'));
  assert.ok(zhKeys.has('coop.takeover.toggle'));
  assert.ok(zhKeys.has('settings.coop.title'));

  const toolDocsSrc = readUi('tool-docs-zh.js');
  assert.match(toolDocsSrc, /\bannotate_screen\s*:/, 'tool-docs-zh.js must document annotate_screen');
});

test('SHARED.mapClientPointToTarget round-trips createVirtualCursorOverlay.mapPoint with zoom/pan and validates keyboard/app helpers', () => {
  const sandbox = { window: null, globalThis: null };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readUi('shared.js'), sandbox);
  vm.runInContext(readUi('coop-client.js'), sandbox);
  const S = sandbox.AgyCuShared;

  // Viewport 800x600 showing a 1600x800 (2:1) source -> letterboxed top=100, height=400, width=800
  const viewportRect = { left: 50, top: 20, width: 800, height: 600 };
  const sourceSize = { width: 1600, height: 800 };
  const targetBounds = { x: 100, y: 80, width: 1280, height: 640 };
  const transform = { zoom: 2, panX: 30, panY: -20 };

  const fakeViewportEl = { getBoundingClientRect: () => viewportRect };
  const cursor = S.createVirtualCursorOverlay({
    viewportEl: fakeViewportEl,
    getSourceSize: () => sourceSize,
    getTransform: () => transform,
  });

  // Forward map (nx=0.25, ny=0.75) -> viewport coords -> inverse map back
  const fwd = cursor.mapPoint(0.25, 0.75);
  assert.ok(fwd);
  const inv = S.mapClientPointToTarget({
    clientX: viewportRect.left + fwd.x,
    clientY: viewportRect.top + fwd.y,
    viewportRect,
    sourceSize,
    targetBounds,
    transform,
  });
  assert.ok(inv);
  assert.ok(Math.abs(inv.nx - 0.25) < 0.002, `expected nx~0.25, got ${inv.nx}`);
  assert.ok(Math.abs(inv.ny - 0.75) < 0.002, `expected ny~0.75, got ${inv.ny}`);
  assert.equal(inv.x, undefined, 'must not emit window-point x');
  assert.equal(inv.y, undefined, 'must not emit window-point y');

  // Clicking inside letterbox bar (outside [0..1] media area) returns null
  const outOfBounds = S.mapClientPointToTarget({
    clientX: viewportRect.left + 400,
    clientY: viewportRect.top + 10,
    viewportRect,
    sourceSize,
    targetBounds,
    transform: { zoom: 1, panX: 0, panY: 0 },
  });
  assert.equal(outOfBounds, null);

  // Keyboard mapping (normalize cross-realm VM objects via JSON clone)
  const plain = (v) => (v === null || v === undefined ? v : JSON.parse(JSON.stringify(v)));
  assert.deepEqual(plain(S.mapKeyboardEventToTakeover({ key: 'a' })), { action: 'type_text', text: 'a' });
  assert.deepEqual(plain(S.mapKeyboardEventToTakeover({ key: 'Enter' })), { action: 'press_key', key: 'Return' });
  assert.deepEqual(plain(S.mapKeyboardEventToTakeover({ key: 'Backspace' })), { action: 'press_key', key: 'Backspace' });
  assert.deepEqual(plain(S.mapKeyboardEventToTakeover({ key: 'ArrowDown', shiftKey: true })), {
    action: 'press_key',
    key: 'Down',
    modifiers: ['shift'],
  });
  assert.deepEqual(plain(S.mapKeyboardEventToTakeover({ key: 'v', metaKey: true })), {
    action: 'hotkey',
    keys: ['cmd', 'v'],
  });
  assert.equal(S.mapKeyboardEventToTakeover({ key: 'Escape' }), null);
  assert.equal(S.mapKeyboardEventToTakeover({ key: 'Shift' }), null);

  // Protected apps parser
  assert.deepEqual(
    plain(S.parseProtectedAppsInput(' 1Password,\nKeychain Access; 1password\n\nBitwarden ')),
    ['1Password', 'Keychain Access', 'Bitwarden'],
  );
  const many = Array.from({ length: 40 }, (_, i) => `App${i}`).join(',');
  assert.equal(S.parseProtectedAppsInput(many).length, 32);
});

test('PiP: guardrail 3-way resolve + busy/error, agent pause/resume/abort distinct from preview pause, and expanded takeover', async () => {
  const requests = [];
  const nativeMessages = [];
  let failNextGuardrail = false;

  const fetchHandler = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null;
    requests.push({ url, method: options.method || 'GET', body });
    if (url.startsWith('/api/settings')) {
      return { ok: true, status: 200, async json() { return { ok: true, settings: { language: 'en' } }; } };
    }
    if (url.startsWith('/api/state')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            ok: true,
            windows: [{ pid: 101, windowId: 1001, appName: 'Notes', title: 'Doc', bounds: { x: 0, y: 0, width: 1200, height: 600 } }],
            pip: { supported: true, visible: true },
            coop: { paused: false, reason: '', pausedAt: 0, pendingGuardrail: null, activeAnnotations: null },
          };
        },
      };
    }
    if (url === '/api/guardrail/resolve') {
      if (failNextGuardrail) {
        failNextGuardrail = false;
        return { ok: false, status: 500, async json() { return { ok: false, error: 'resolve_failed' }; } };
      }
      return {
        ok: true,
        status: 200,
        async json() {
          return { ok: true, resolved: true, coop: { paused: false, pendingGuardrail: null } };
        },
      };
    }
    if (url === '/api/agent/pause') {
      return { ok: true, status: 200, async json() { return { ok: true, coop: { paused: true, reason: 'manual' } }; } };
    }
    if (url === '/api/agent/resume') {
      return { ok: true, status: 200, async json() { return { ok: true, coop: { paused: false, reason: '' } }; } };
    }
    if (url === '/api/takeover/input') {
      return { ok: true, status: 200, async json() { return { ok: true }; } };
    }
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      async blob() { return new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }); },
      async json() { return { ok: true }; },
    };
  };

  const pip = createPipHarness({ fetchHandler, nativeMessages });
  await flushMicrotasks();
  await flushMicrotasks();

  const es = pip.esInstances[0];
  es.emit('open');

  // 1. Guardrail SSE -> capsule visible -> error toast -> allow_once / allow_session / deny
  const now = pip.timers.now();
  es.emit('guardrail', { id: 'gr-1', tool: 'kill_app', app: '1Password', summary: 'kill_app · 1Password', expiresAt: now + 15000 });
  assert.equal(pip.doc.getElementById('pip-guardrail-capsule').classList.contains('hidden'), false);
  assert.equal(pip.doc.getElementById('pip-gr-summary').textContent, 'kill_app · 1Password');
  assert.equal(pip.doc.getElementById('pip-gr-timer').textContent, '15s');

  failNextGuardrail = true;
  pip.doc.getElementById('pip-gr-once').click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(pip.doc.getElementById('pip-toast').classList.contains('error'), true);
  assert.equal(pip.doc.getElementById('pip-guardrail-capsule').classList.contains('hidden'), false, 'capsule stays visible on error');

  pip.doc.getElementById('pip-gr-session').click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.deepEqual(requests.at(-1).body, { id: 'gr-1', decision: 'allow_session' });
  assert.equal(pip.doc.getElementById('pip-guardrail-capsule').classList.contains('hidden'), true);

  es.emit('guardrail', { id: 'gr-2', tool: 'hotkey', summary: 'Cmd+Q', expiresAt: pip.timers.now() + 10000 });
  pip.doc.getElementById('pip-gr-deny').click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.deepEqual(requests.at(-1).body, { id: 'gr-2', decision: 'deny' });

  // 2. Preview pause (#pip-pause) must NOT call /api/agent/pause
  const countBeforePreviewPause = requests.length;
  pip.doc.getElementById('pip-pause').click();
  await flushMicrotasks();
  assert.equal(requests.length, countBeforePreviewPause, '#pip-pause only pauses preview, not Agent');

  // 3. Agent pause (#pip-agent-pause) -> paused bar -> resume with note -> double_esc SSE -> abort
  pip.doc.getElementById('pip-agent-pause').click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(requests.at(-1).url, '/api/agent/pause');
  assert.equal(pip.doc.getElementById('pip-paused-bar').classList.contains('hidden'), false);

  pip.doc.getElementById('pip-paused-note').value = 'Click Cancel instead';
  pip.doc.getElementById('pip-paused-resume').click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(requests.at(-1).url, '/api/agent/resume');
  assert.deepEqual(requests.at(-1).body, { note: 'Click Cancel instead' });
  assert.equal(pip.doc.getElementById('pip-paused-bar').classList.contains('hidden'), true);

  es.emit('coop', { paused: true, reason: 'double_esc' });
  assert.match(pip.doc.getElementById('pip-toast').textContent, /Double-Esc/i);
  pip.doc.getElementById('pip-paused-abort').click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.deepEqual(requests.at(-1).body, { abort: true });

  // 4. Expanded PiP Takeover: toggle on, click + right-click + keydown, Esc exits takeover (keeps expanded)
  pip.doc.getElementById('pip-expand').click();
  assert.equal(pip.doc.getElementById('pip-takeover').classList.contains('hidden'), false);
  pip.doc.getElementById('pip-takeover').click();
  assert.equal(pip.doc.getElementById('pip-shell').classList.contains('is-takeover'), true);

  // Viewport is 800x600, window bounds 1200x600 (2:1) -> contain top=100, height=400, width=800
  // Click at center (400, 300) -> normalized (nx=0.5, ny=0.5) (NO point x/y!)
  pip.doc.getElementById('pip-viewport').dispatchEvent('click', { button: 0, detail: 1, clientX: 400, clientY: 300 });
  await pip.timers.advance(200);
  const clickReq = requests.find((r) => r.url === '/api/takeover/input' && r.body.action === 'click');
  assert.ok(clickReq, 'click should forward to /api/takeover/input');
  assert.deepEqual(clickReq.body, { pid: 101, windowId: 1001, action: 'click', nx: 0.5, ny: 0.5 });
  assert.equal('x' in clickReq.body, false, 'PiP takeover must not send window points x');
  assert.equal('y' in clickReq.body, false, 'PiP takeover must not send window points y');

  pip.doc.getElementById('pip-shell').dispatchEvent('contextmenu', { clientX: 200, clientY: 200 });
  await flushMicrotasks();
  const rclickReq = requests.find((r) => r.url === '/api/takeover/input' && r.body.action === 'right_click');
  assert.ok(rclickReq);
  assert.deepEqual(rclickReq.body, { pid: 101, windowId: 1001, action: 'right_click', nx: 0.25, ny: 0.25 });

  pip.doc.getElementById('pip-viewport').dispatchEvent('wheel', { clientX: 600, clientY: 300, deltaX: 0, deltaY: 120 });
  await pip.timers.advance(100);
  const wheelReq = requests.find((r) => r.url === '/api/takeover/input' && r.body.action === 'scroll');
  assert.ok(wheelReq);
  assert.deepEqual(wheelReq.body, { pid: 101, windowId: 1001, action: 'scroll', nx: 0.75, ny: 0.5, dx: 0, dy: 120 });

  pip.sandbox.dispatchWindowEvent('keydown', { key: 'x', preventDefault() {} });
  await flushMicrotasks();
  const typeReq = requests.find((r) => r.url === '/api/takeover/input' && r.body.action === 'type_text');
  assert.deepEqual(typeReq.body, { pid: 101, windowId: 1001, action: 'type_text', text: 'x' });

  // Esc exits takeover first without collapsing expanded PiP
  pip.sandbox.dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} });
  assert.equal(pip.doc.getElementById('pip-shell').classList.contains('is-takeover'), false);
  assert.equal(pip.doc.getElementById('pip-shell').classList.contains('expanded'), true);

  pip.sandbox.dispatchWindowEvent('beforeunload');
});

test('Aux Pane: Admin guardrail/pause/takeover (X-Ray mutual exclusion) + annotation fallback overlay & strict Viewer isolation', async () => {
  const adminReqs = [];
  const adminFetch = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null;
    adminReqs.push({ url, method: options.method || 'GET', body });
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
            windows: [{ pid: 202, windowId: 2002, appName: 'Safari', title: 'Home', bounds: { x: 0, y: 0, width: 1000, height: 500 } }],
            displays: [],
            sessions: [],
            recentActivity: [],
            recommendedTarget: { pid: 202, windowId: 2002 },
            pip: { supported: false, visible: false },
            coop: { paused: false, reason: '', pausedAt: 0, pendingGuardrail: null, activeAnnotations: null },
          };
        },
      };
    }
    if (url.startsWith('/api/window/elements')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            ok: true,
            windowBounds: { x: 0, y: 0, width: 1000, height: 500 },
            elements: [{ role: 'AXButton', name: 'Submit', rx: 0.1, ry: 0.2, rw: 0.1, rh: 0.1 }],
          };
        },
      };
    }
    if (url.startsWith('/api/frame')) {
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        async blob() { return new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }); },
      };
    }
    return { ok: true, status: 200, async json() { return { ok: true, coop: { paused: false, pendingGuardrail: null } }; } };
  };

  const aux = createAuxHarness({ mode: 'auxpane', fetchHandler: adminFetch });
  await flushMicrotasks();
  await flushMicrotasks();

  const es = aux.esInstances[0];
  es.emit('open');

  // Guardrail capsule in Admin Aux Pane
  es.emit('guardrail', { id: 'gr-aux-1', tool: 'kill_app', summary: 'kill_app · Keychain', expiresAt: aux.timers.now() + 18000 });
  assert.equal(aux.doc.getElementById('guardrail-capsule').classList.contains('hidden'), false);
  aux.doc.getElementById('btn-gr-once').click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.ok(adminReqs.some((r) => r.url === '/api/guardrail/resolve' && r.body.id === 'gr-aux-1' && r.body.decision === 'allow_once'));

  // Open Lightbox -> enable X-Ray -> enable Takeover (pauses X-Ray) -> click & key -> Esc exits Takeover & restores X-Ray
  aux.doc.getElementById('stage-wrap').dispatchEvent('click', { target: aux.doc.getElementById('stage-wrap') });
  await flushMicrotasks();
  assert.equal(aux.doc.getElementById('lightbox').classList.contains('hidden'), false);

  aux.doc.getElementById('lb-xray-toggle').click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(aux.doc.getElementById('lb-xray-toggle').getAttribute('aria-pressed'), 'true');

  aux.doc.getElementById('lb-takeover-toggle').click();
  assert.equal(aux.doc.getElementById('lb-takeover-toggle').getAttribute('aria-pressed'), 'true');
  assert.equal(aux.doc.getElementById('lb-xray-toggle').getAttribute('aria-pressed'), 'false', 'Takeover must pause X-Ray');
  assert.equal(aux.doc.getElementById('lb-takeover-layer').classList.contains('hidden'), false);

  // Double click in Lightbox takeover layer -> (400, 300) center of 800x600 viewport -> normalized (nx=0.5, ny=0.5)
  aux.doc.getElementById('lb-takeover-layer').dispatchEvent('dblclick', { clientX: 400, clientY: 300 });
  await flushMicrotasks();
  const dblReq = adminReqs.find((r) => r.url === '/api/takeover/input' && r.body.action === 'double_click');
  assert.ok(dblReq);
  assert.deepEqual(dblReq.body, { pid: 202, windowId: 2002, action: 'double_click', nx: 0.5, ny: 0.5 });
  assert.equal('x' in dblReq.body, false, 'Lightbox takeover must not send window points x');
  assert.equal('y' in dblReq.body, false, 'Lightbox takeover must not send window points y');

  // Esc exits Takeover first, keeps Lightbox open, and restores X-Ray
  aux.sandbox.dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} });
  await flushMicrotasks();
  assert.equal(aux.doc.getElementById('lb-takeover-toggle').getAttribute('aria-pressed'), 'false');
  assert.equal(aux.doc.getElementById('lightbox').classList.contains('hidden'), false);
  assert.equal(aux.doc.getElementById('lb-xray-toggle').getAttribute('aria-pressed'), 'true', 'Exiting Takeover must restore paused X-Ray');

  // Annotation fallback overlay in Lightbox + Clear button
  es.emit('annotations', {
    annotations: [
      { type: 'box', x: 100, y: 50, width: 200, height: 100, label: 'Click Save', step: 1, color: '#38bdf8' },
      { type: 'dot', x: 400, y: 250 },
    ],
    expiresAt: aux.timers.now() + 8000,
  });
  const annLayer = aux.doc.getElementById('lb-annotations-layer');
  assert.equal(annLayer.classList.contains('hidden'), false);
  assert.ok(annLayer.querySelector('.ann-box'), 'must render annotation box');
  assert.ok(annLayer.querySelector('.ann-dot'), 'must render annotation dot');
  assert.ok(annLayer.querySelector('.ann-bubble'), 'must render annotation bubble');
  assert.equal(aux.doc.getElementById('lb-clear-annotations').classList.contains('hidden'), false);

  aux.doc.getElementById('lb-clear-annotations').click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.ok(adminReqs.some((r) => r.url === '/api/annotate' && r.body.action === 'clear'));
  assert.equal(annLayer.classList.contains('hidden'), true);

  aux.sandbox.dispatchWindowEvent('beforeunload');

  // Strict Viewer isolation test
  const viewerReqs = [];
  const viewer = createAuxHarness({
    mode: 'viewer',
    fetchHandler: async (url, options = {}) => {
      viewerReqs.push({ url, method: options.method || 'GET' });
      if (url.startsWith('/api/settings')) {
        return { ok: true, status: 200, async json() { return { ok: true, settings: { language: 'en' } }; } };
      }
      if (url.startsWith('/api/state')) {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              ok: true,
              status: 'ready',
              windows: [{ pid: 202, windowId: 2002, appName: 'Safari', title: 'Home', bounds: { x: 0, y: 0, width: 1000, height: 500 } }],
              recommendedTarget: { pid: 202, windowId: 2002 },
              coop: { paused: true, pendingGuardrail: { id: 'leaked', tool: 'kill_app' } },
            };
          },
        };
      }
      return { ok: true, status: 200, headers: new Headers(), async blob() { return new Blob([new Uint8Array([1])]); }, async json() { return { ok: true }; } };
    },
  });
  await flushMicrotasks();
  await flushMicrotasks();
  const ves = viewer.esInstances[0];
  ves.emit('open');
  ves.emit('coop', { paused: true, reason: 'double_esc' });
  ves.emit('guardrail', { id: 'gr-v', tool: 'kill_app' });
  ves.emit('annotations', { annotations: [{ type: 'box', x: 10, y: 10, width: 50, height: 50 }] });
  viewer.sandbox.dispatchWindowEvent('keydown', { key: 'a', preventDefault() {} });
  await flushMicrotasks();

  assert.equal(viewer.doc.getElementById('guardrail-capsule'), null);
  assert.equal(viewer.doc.getElementById('lb-takeover-toggle'), null);
  assert.equal(
    viewerReqs.some((r) => /\/api\/(takeover|agent|guardrail|annotate)/.test(r.url)),
    false,
    'Viewer must NEVER call admin coop/guardrail/takeover/annotate endpoints',
  );
  viewer.sandbox.dispatchWindowEvent('beforeunload');
});

test('Settings: renders & saves all 6 v0.4.0 coop/guardrail settings, clamps timeout 5..60, and classifies annotate_screen', async () => {
  const patches = [];
  let settingsState = {
    language: 'en',
    toolProfile: 'desktop',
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
    doubleEscPause: true,
    humanOverrideOnMouseMove: true,
    annotateOnAction: false,
    guardrailsEnabled: true,
    guardrailsTimeoutSec: 20,
    guardrailsProtectedApps: ['1Password', 'Keychain Access', 'System Settings', 'Bitwarden'],
    extraTools: [],
    disableTools: [],
  };

  const fetchHandler = async (url, options = {}) => {
    if (url === '/api/settings' && (!options.method || options.method === 'GET')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            ok: true,
            settings: { ...settingsState },
            defaults: { ...settingsState },
            toolsCatalog: [{ name: 'annotate_screen', summary: 'Annotate screen', bytes: 512, params: [] }],
            profileSets: { desktop: ['annotate_screen'], 'desktop+browser': ['annotate_screen'], minimal: ['annotate_screen'] },
          };
        },
      };
    }
    if (url === '/api/settings' && options.method === 'POST') {
      const patch = JSON.parse(options.body);
      patches.push(patch);
      settingsState = { ...settingsState, ...patch };
      return { ok: true, status: 200, async json() { return { ok: true, settings: { ...settingsState } }; } };
    }
    if (url.startsWith('/api/diagnostics')) {
      return { ok: true, status: 200, async json() { return { ok: true, version: '0.4.0', platform: 'darwin', pip: {} }; } };
    }
    if (url.startsWith('/api/driver/status')) {
      return { ok: true, status: 200, async json() { return { ok: true, available: false }; } };
    }
    return { ok: true, status: 200, async json() { return { ok: true }; } };
  };

  const { doc } = createSettingsHarness({ fetchHandler });
  await flushMicrotasks();
  await flushMicrotasks();

  // Initial render check
  assert.equal(doc.getElementById('set-double-esc-pause').checked, true);
  assert.equal(doc.getElementById('set-human-override-mouse').checked, true);
  assert.equal(doc.getElementById('set-annotate-on-action').checked, false);
  assert.equal(doc.getElementById('set-guardrails-enabled').checked, true);
  assert.equal(doc.getElementById('set-guardrails-timeout').value, '20');
  assert.match(doc.getElementById('set-guardrails-apps').value, /1Password/);

  // Toggle annotateOnAction & doubleEscPause
  const annToggle = doc.getElementById('set-annotate-on-action');
  annToggle.checked = true;
  annToggle.dispatchEvent('change');
  await flushMicrotasks();
  assert.deepEqual(patches.at(-1), { annotateOnAction: true });

  const escToggle = doc.getElementById('set-double-esc-pause');
  escToggle.checked = false;
  escToggle.dispatchEvent('change');
  await flushMicrotasks();
  assert.deepEqual(patches.at(-1), { doubleEscPause: false });

  // Timeout clamping (99 -> 60, 2 -> 5)
  const timeoutEl = doc.getElementById('set-guardrails-timeout');
  timeoutEl.value = '99';
  timeoutEl.dispatchEvent('change');
  await flushMicrotasks();
  assert.deepEqual(patches.at(-1), { guardrailsTimeoutSec: 60 });

  timeoutEl.value = '2';
  timeoutEl.dispatchEvent('change');
  await flushMicrotasks();
  assert.deepEqual(patches.at(-1), { guardrailsTimeoutSec: 5 });

  // Protected apps textarea save
  doc.getElementById('set-guardrails-apps').value = '1Password, Terminal\nSystem Settings\nterminal';
  doc.getElementById('btn-save-guardrails-apps').click();
  await flushMicrotasks();
  assert.deepEqual(patches.at(-1), { guardrailsProtectedApps: ['1Password', 'Terminal', 'System Settings'] });

  // Guardrails off disables timeout input
  const grToggle = doc.getElementById('set-guardrails-enabled');
  grToggle.checked = false;
  grToggle.dispatchEvent('change');
  await flushMicrotasks();
  assert.deepEqual(patches.at(-1), { guardrailsEnabled: false });
  assert.equal(doc.getElementById('set-guardrails-timeout').disabled, true);
});

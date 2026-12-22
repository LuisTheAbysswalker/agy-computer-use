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

function createFakeTimers(startMs = 3_000_000) {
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
    ownerDocument: doc,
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
      if (k === 'class') {
        this.classList = new FakeClassList(v);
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
    removeEventListener(type, fn) {
      const arr = listeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatchEvent(type, ev = {}, { bubble = false } = {}) {
      let stopped = false;
      const event = {
        type,
        target: this,
        currentTarget: this,
        stopPropagation() {
          stopped = true;
        },
        preventDefault() {},
        ...ev,
      };
      let cur = this;
      while (cur) {
        event.currentTarget = cur;
        for (const fn of [...(cur._listeners.get(type) || [])]) fn(event);
        if (!bubble || stopped) break;
        cur = cur.parentNode;
      }
      return event;
    },
    click() {
      if (this.disabled) return;
      this.dispatchEvent('click', { detail: 1 });
    },
    focus() {
      doc.activeElement = this;
      this.dispatchEvent('focus');
    },
    blur() {
      if (doc.activeElement === this) doc.activeElement = null;
      this.dispatchEvent('blur');
    },
    setPointerCapture() {},
    releasePointerCapture() {},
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
    'pip-guided-capsule', 'pip-guided-icon', 'pip-guided-step', 'pip-guided-text',
    'pip-guided-next', 'pip-guided-skip', 'pip-guided-cancel',
    'pip-watchdog-capsule', 'pip-wd-icon', 'pip-wd-summary',
    'pip-wd-takeover', 'pip-wd-pause', 'pip-wd-dismiss',
    'pip-paused-bar', 'pip-paused-reason', 'pip-paused-note', 'pip-paused-resume', 'pip-paused-abort',
    'pip-handback-bar', 'pip-handback-note', 'pip-handback-btn', 'pip-handback-icon', 'pip-handback-label',
  ]) {
    const tag = id.includes('note')
      ? 'input'
      : id.includes('btn') || id.includes('gr-once') || id.includes('gr-session') || id.includes('gr-deny') ||
          id.includes('guided-next') || id.includes('guided-skip') || id.includes('guided-cancel') ||
          id.includes('wd-takeover') || id.includes('wd-pause') || id.includes('wd-dismiss') ||
          id.includes('resume') || id.includes('abort')
        ? 'button'
        : 'div';
    const rect = id === 'pip-viewport'
      ? { left: 0, top: 0, width: 800, height: 600 }
      : { left: 10, top: 10, width: 28, height: 28 };
    const cls = [
      'pip-guardrail-capsule', 'pip-guided-capsule', 'pip-watchdog-capsule',
      'pip-paused-bar', 'pip-handback-bar', 'pip-takeover', 'pip-toast',
    ].includes(id)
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
    make('section', 'guided-step-capsule', 'hidden');
    make('span', 'gs-icon');
    make('span', 'gs-badge');
    make('span', 'gs-instruction');
    make('button', 'btn-gs-next');
    make('button', 'btn-gs-skip');
    make('button', 'btn-gs-cancel');
    make('section', 'watchdog-capsule', 'hidden');
    make('span', 'wd-icon');
    make('span', 'wd-badge');
    make('span', 'wd-summary');
    make('button', 'btn-wd-takeover');
    make('button', 'btn-wd-pause');
    make('button', 'btn-wd-dismiss');
    make('section', 'agent-paused-bar', 'hidden');
    make('span', 'agent-paused-reason');
    make('input', 'agent-paused-note');
    make('button', 'btn-agent-resume');
    make('button', 'btn-agent-abort');
    make('section', 'handback-bar', 'hidden');
    make('span', 'handback-icon');
    make('input', 'handback-note');
    make('button', 'btn-handback');
    make('span', 'handback-label');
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
    make('div', 'lb-handback-bar', 'hidden');
    make('span', 'lb-handback-icon');
    make('input', 'lb-handback-note');
    make('button', 'btn-lb-handback');
    make('span', 'lb-handback-label');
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
    const tkLayer = createFakeElement('div', doc, {
      id: 'lb-takeover-layer',
      className: 'takeover-layer hidden',
      rect: { left: 0, top: 0, width: 800, height: 600 },
    });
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
    'row-watchdog-stall',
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
    'set-watchdog-enabled', 'set-watchdog-stall-sec',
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
    __AGY_CU_BOOT__: { mode: 'settings', token: 'admin-tok', language: 'en', version: '0.5.0', embeddedHost: true },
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

test('v0.5.0 UI invariants: zero ESM, 0.5.0 lockstep, 4-tab settings, viewer.html isolated, zero private paths', () => {
  const uiJsFiles = ['shared.js', 'coop-client.js', 'i18n.js', 'tool-docs-zh.js', 'pip.js', 'app.js', 'settings.js'];
  for (const file of uiJsFiles) {
    const src = readUi(file);
    assert.doesNotMatch(src, /^\s*(import|export)\s/m, `${file} must remain zero-build classic IIFE`);
    assert.doesNotMatch(src, /\/Users\/lu|Powertools/, `${file} must not leak personal paths`);
  }
  for (const file of ['pip.html', 'pip.css', 'index.html', 'styles.css', 'settings.html', 'settings.css']) {
    const src = readUi(file);
    assert.doesNotMatch(src, /\/Users\/lu|Powertools/, `${file} must not leak personal paths`);
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const ver = pkg.version;
  const escapedVer = ver.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const settingsHtml = readUi('settings.html');
  const settingsJs = readUi('settings.js');
  assert.match(settingsHtml, new RegExp(`id="nav-version"[^>]*>v${escapedVer}<`), `settings.html nav-version must be v${ver}`);
  assert.match(settingsHtml, new RegExp(`id="about-version"[^>]*>v${escapedVer}<`), `settings.html about-version must be v${ver}`);
  assert.equal((settingsJs.match(new RegExp(`'${escapedVer}'`, 'g')) || []).length, 2, `settings.js must lockstep ${ver} in both fallback places`);
  assert.doesNotMatch(settingsHtml, /0\.4\.1/, 'settings.html must not contain stale 0.4.1');
  assert.doesNotMatch(settingsJs, /0\.4\.1/, 'settings.js must not contain stale 0.4.1');

  const tabMatches = settingsHtml.match(/role="tab"/g) || [];
  assert.equal(tabMatches.length, 4, 'settings.html must preserve strictly 4 tabs');
  const coopCardStart = settingsHtml.indexOf('id="card-coop-guardrails"');
  const cursorCardStart = settingsHtml.indexOf('id="card-cursor-workshop"');
  const coopCardSlice = settingsHtml.slice(coopCardStart, cursorCardStart);
  assert.match(coopCardSlice, /id="set-watchdog-enabled"/, 'watchdogEnabled must live inside #card-coop-guardrails');
  assert.match(coopCardSlice, /id="set-watchdog-stall-sec"/, 'watchdogStallSec must live inside #card-coop-guardrails');

  const viewerHtml = readUi('viewer.html');
  for (const forbidden of [
    'guided-step-capsule',
    'watchdog-capsule',
    'handback-bar',
    'lb-handback-bar',
    'lb-takeover',
    'guardrail-capsule',
  ]) {
    assert.ok(!viewerHtml.includes(forbidden), `viewer.html must NOT include admin element ${forbidden}`);
  }
});

test('v0.5.0 i18n parity (zh-CN / en 100% aligned) and wait_for_user_step localization', () => {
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

  assert.deepEqual([...zhKeys].filter((k) => !enKeys.has(k)), [], 'No zh-CN keys missing in en');
  assert.deepEqual([...enKeys].filter((k) => !zhKeys.has(k)), [], 'No en keys missing in zh-CN');
  for (const [k, v] of [...zhEntries, ...enEntries]) {
    assert.ok(v.length > 0, `i18n value for ${k} must be non-empty`);
  }

  for (const key of [
    'pip.act.wait_for_user_step',
    'coop.step.badge',
    'coop.step.next',
    'coop.step.skip',
    'coop.step.cancel',
    'coop.watchdog.takeover',
    'coop.watchdog.pause',
    'coop.watchdog.dismiss',
    'coop.handback.btn',
    'coop.handback.btn_count',
    'settings.coop.watchdog_title',
    'settings.coop.watchdog_stall_title',
  ]) {
    assert.ok(zhKeys.has(key), `Missing required v0.5.0 i18n key: ${key}`);
  }

  const toolDocsSrc = readUi('tool-docs-zh.js');
  assert.match(toolDocsSrc, /\bwait_for_user_step\s*:/, 'tool-docs-zh.js must document wait_for_user_step');
  assert.match(toolDocsSrc, /\bdetect_window_change\s*:/, 'tool-docs-zh.js must document detect_window_change param');
});

test('SHARED.mapKeyboardEventToTakeover emits hotkey chords & SHARED.createTakeoverDragTracker splits click vs drag + cancel', () => {
  const doc = createFakeDoc();
  const sandbox = { window: null, globalThis: null, document: doc };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readUi('shared.js'), sandbox);
  vm.runInContext(readUi('coop-client.js'), sandbox);
  const S = sandbox.AgyCuShared;
  const plain = (v) => (v === null || v === undefined ? v : JSON.parse(JSON.stringify(v)));

  // New icons are valid SVGs
  for (const iconName of ['stepNext', 'watchdog', 'handback']) {
    assert.match(S.ICONS[iconName], /^<svg\s[\s\S]*<\/svg>$/);
  }

  // Hotkey chords (DOM KeyboardEvent & Swift bridge shorthand)
  assert.deepEqual(plain(S.mapKeyboardEventToTakeover({ key: 'c', metaKey: true })), { action: 'hotkey', keys: ['cmd', 'c'] });
  assert.deepEqual(plain(S.mapKeyboardEventToTakeover({ key: 'v', metaKey: true })), { action: 'hotkey', keys: ['cmd', 'v'] });
  assert.deepEqual(plain(S.mapKeyboardEventToTakeover({ key: 'z', metaKey: true })), { action: 'hotkey', keys: ['cmd', 'z'] });
  assert.deepEqual(plain(S.mapKeyboardEventToTakeover({ key: 'a', metaKey: true })), { action: 'hotkey', keys: ['cmd', 'a'] });
  assert.deepEqual(plain(S.mapKeyboardEventToTakeover({ key: 'Z', metaKey: true, shiftKey: true })), { action: 'hotkey', keys: ['cmd', 'shift', 'z'] });
  assert.deepEqual(plain(S.mapKeyboardEventToTakeover({ key: 'Tab', ctrlKey: true })), { action: 'hotkey', keys: ['ctrl', 'tab'] });
  assert.deepEqual(plain(S.mapKeyboardEventToTakeover({ key: 'ArrowLeft', altKey: true })), { action: 'hotkey', keys: ['option', 'left'] });
  assert.deepEqual(plain(S.mapKeyboardEventToTakeover({ key: 'c', meta: true })), { action: 'hotkey', keys: ['cmd', 'c'] });

  // Preserved single keys, printable text, and Escape=null
  assert.deepEqual(plain(S.mapKeyboardEventToTakeover({ key: 'x' })), { action: 'type_text', text: 'x' });
  assert.deepEqual(plain(S.mapKeyboardEventToTakeover({ key: ' ' })), { action: 'type_text', text: ' ' });
  assert.deepEqual(plain(S.mapKeyboardEventToTakeover({ key: 'Enter' })), { action: 'press_key', key: 'Return' });
  assert.deepEqual(plain(S.mapKeyboardEventToTakeover({ key: 'ArrowDown', shiftKey: true })), {
    action: 'press_key',
    key: 'Down',
    modifiers: ['shift'],
  });
  assert.equal(S.mapKeyboardEventToTakeover({ key: 'Escape' }), null);
  assert.equal(S.mapKeyboardEventToTakeover({ key: 'Meta' }), null);

  // Drag tracker click-vs-drag threshold & preview cleanup
  const layerEl = createFakeElement('div', doc, { id: 'tk', rect: { left: 0, top: 0, width: 400, height: 200 } });
  const clicks = [];
  const drags = [];
  const tracker = S.createTakeoverDragTracker({
    layerEl,
    mapPoint: (cx, cy) => ({ nx: cx / 400, ny: cy / 200, vx: cx, vy: cy }),
    onClick: (pt) => clicks.push(pt),
    onDrag: (d) => drags.push(d),
    thresholdPx: 6,
  });

  // 1) Small movement (< 6px) -> onClick only, no drag preview visible
  layerEl.dispatchEvent('pointerdown', { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
  layerEl.dispatchEvent('pointermove', { pointerId: 1, clientX: 103, clientY: 102 });
  assert.equal(layerEl.querySelector('.takeover-drag-preview'), null);
  layerEl.dispatchEvent('pointerup', { pointerId: 1, clientX: 103, clientY: 102 });
  assert.equal(clicks.length, 1);
  assert.equal(drags.length, 0);
  assert.equal(clicks[0].nx, 0.25);
  assert.equal(clicks[0].ny, 0.5);

  // 2) Drag (>= 6px) -> renders visible dashed preview during move, fires onDrag on up, hides preview
  layerEl.dispatchEvent('pointerdown', { button: 0, pointerId: 2, clientX: 80, clientY: 50 });
  layerEl.dispatchEvent('pointermove', { pointerId: 2, clientX: 200, clientY: 150 });
  const svg = layerEl.querySelector('.takeover-drag-preview');
  assert.ok(svg, 'drag preview svg should be rendered on layerEl');
  assert.equal(svg.classList.contains('visible'), true);
  layerEl.dispatchEvent('pointerup', { pointerId: 2, clientX: 200, clientY: 150, shiftKey: true });
  assert.equal(svg.classList.contains('visible'), false, 'drag preview must hide on pointerup');
  assert.equal(drags.length, 1);
  assert.equal(drags[0].fromNx, 0.2);
  assert.equal(drags[0].fromNy, 0.25);
  assert.equal(drags[0].toNx, 0.5);
  assert.equal(drags[0].toNy, 0.75);
  assert.deepEqual(plain(drags[0].modifiers), ['shift']);

  // 3) pointercancel cleans up preview without calling onClick or onDrag
  layerEl.dispatchEvent('pointerdown', { button: 0, pointerId: 3, clientX: 40, clientY: 40 });
  layerEl.dispatchEvent('pointermove', { pointerId: 3, clientX: 160, clientY: 140 });
  assert.equal(svg.classList.contains('visible'), true);
  layerEl.dispatchEvent('pointercancel', { pointerId: 3 });
  assert.equal(svg.classList.contains('visible'), false);
  assert.equal(clicks.length, 1);
  assert.equal(drags.length, 1);

  tracker.destroy();
});

test('PiP: Guided Step, Watchdog 1-click Takeover, Drag + Swift __agyPipKeyEquivalent + setKeyInput, and Hand-Back Bar', async () => {
  const requests = [];
  const nativeMessages = [];
  let failNextStep = false;
  let failNextHandback = false;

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
            windows: [
              { pid: 101, windowId: 1001, appName: 'Notes', title: 'Doc', bounds: { x: 0, y: 0, width: 1200, height: 600 } },
              { pid: 303, windowId: 3003, appName: 'SecurityAgent', title: 'Auth', bounds: { x: 0, y: 0, width: 800, height: 400 } },
            ],
            pip: { supported: true, visible: true },
            coop: {
              paused: false,
              pendingGuardrail: null,
              guidedStep: null,
              watchdogAlert: null,
              takeoverSummary: null,
            },
          };
        },
      };
    }
    if (url === '/api/coop/step/resolve') {
      if (failNextStep) {
        failNextStep = false;
        return { ok: false, status: 500, async json() { return { ok: false, error: 'step_error' }; } };
      }
      return { ok: true, status: 200, async json() { return { ok: true, coop: { guidedStep: null } }; } };
    }
    if (url === '/api/coop/watchdog/dismiss') {
      return { ok: true, status: 200, async json() { return { ok: true, coop: { watchdogAlert: null } }; } };
    }
    if (url === '/api/takeover/input') {
      return {
        ok: true,
        status: 200,
        async json() {
          return { ok: true, takeoverSummary: { count: 2, pid: 303, windowId: 3003 } };
        },
      };
    }
    if (url === '/api/takeover/handback') {
      if (failNextHandback) {
        failNextHandback = false;
        return { ok: false, status: 502, async json() { return { ok: false, error: 'handback_err' }; } };
      }
      return {
        ok: true,
        status: 200,
        async json() {
          return { ok: true, resumed: true, handbackNote: 'Done', coop: { paused: false, takeoverSummary: null } };
        },
      };
    }
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      async blob() { return new Blob([new Uint8Array([1, 2])], { type: 'image/jpeg' }); },
      async json() { return { ok: true }; },
    };
  };

  const pip = createPipHarness({ fetchHandler, nativeMessages });
  await flushMicrotasks();
  await flushMicrotasks();

  const es = pip.esInstances[0];
  es.emit('open');

  // 1. Guided Step capsule: render, error feedback, resolve next/skip/cancel
  es.emit('coop', {
    guidedStep: { id: 'gs-1', step: 2, totalSteps: 4, instruction: 'Click Allow in dialog' },
  });
  assert.equal(pip.doc.getElementById('pip-guided-capsule').classList.contains('hidden'), false);
  assert.equal(pip.doc.getElementById('pip-guided-step').textContent, 'Step 2/4');
  assert.equal(pip.doc.getElementById('pip-guided-text').textContent, 'Click Allow in dialog');

  failNextStep = true;
  pip.doc.getElementById('pip-guided-next').click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(pip.doc.getElementById('pip-toast').classList.contains('error'), true);
  assert.equal(pip.doc.getElementById('pip-guided-capsule').classList.contains('hidden'), false);

  pip.doc.getElementById('pip-guided-skip').click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.deepEqual(requests.at(-1).body, { id: 'gs-1', action: 'skip' });
  assert.equal(pip.doc.getElementById('pip-guided-capsule').classList.contains('hidden'), true);

  // 2. Watchdog capsule: dismiss works, and 1-click Takeover expands PiP & enters Takeover on alert target + enables Swift setKeyInput
  es.emit('coop', {
    watchdogAlert: {
      id: 'wd-1',
      kind: 'dialog',
      app: 'SecurityAgent',
      pid: 303,
      windowId: 3003,
      summary: 'Auth dialog detected',
    },
  });
  assert.equal(pip.doc.getElementById('pip-watchdog-capsule').classList.contains('hidden'), false);
  assert.equal(pip.doc.getElementById('pip-wd-summary').textContent, 'Auth dialog detected');

  pip.doc.getElementById('pip-wd-takeover').click();
  await flushMicrotasks();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(pip.doc.getElementById('pip-shell').classList.contains('expanded'), true, 'Watchdog Takeover must expand compact PiP');
  assert.equal(pip.doc.getElementById('pip-shell').classList.contains('is-takeover'), true, 'Watchdog Takeover must activate takeover');
  assert.ok(
    requests.some((r) => r.url === '/api/agent/pause' && r.body?.reason === 'watchdog_takeover'),
    'Watchdog Takeover must pause Agent via /api/agent/pause',
  );
  assert.ok(
    requests.some((r) => r.url === '/api/coop/watchdog/dismiss' && r.body?.id === 'wd-1'),
    'Watchdog Takeover must auto-dismiss the active watchdog alert',
  );
  assert.equal(pip.doc.getElementById('pip-watchdog-capsule').classList.contains('hidden'), true);
  assert.ok(
    nativeMessages.some((m) => m.action === 'setTarget' && m.windowId === 3003),
    'Watchdog Takeover must target the alert window',
  );
  assert.ok(
    nativeMessages.some((m) => m.action === 'setKeyInput' && m.enabled === true),
    'Entering Takeover must enable Swift setKeyInput',
  );

  // 3. Takeover Drag on expanded PiP viewport (800x600 viewport, 800x400 window -> contain top=100, height=400, width=800)
  const vp = pip.doc.getElementById('pip-viewport');
  vp.dispatchEvent('pointerdown', { button: 0, pointerId: 10, clientX: 200, clientY: 200 });
  vp.dispatchEvent('pointermove', { pointerId: 10, clientX: 600, clientY: 400 });
  vp.dispatchEvent('pointerup', { pointerId: 10, clientX: 600, clientY: 400 });
  await flushMicrotasks();
  await flushMicrotasks();
  const dragReq = requests.find((r) => r.url === '/api/takeover/input' && r.body.action === 'drag');
  assert.ok(dragReq, 'PiP Takeover drag must POST drag action');
  assert.equal(dragReq.body.pid, 303);
  assert.equal(dragReq.body.windowId, 3003);
  assert.equal(dragReq.body.fromNx, 0.25);
  assert.equal(dragReq.body.fromNy, 0.25);
  assert.equal(dragReq.body.toNx, 0.75);
  assert.equal(dragReq.body.toNy, 0.75);

  // 4. Swift __agyPipKeyEquivalent forwards Cmd+C hotkey, but ignores when local PiP <input> is focused!
  const handled = pip.sandbox.__agyPipKeyEquivalent({ key: 'c', meta: true });
  assert.equal(handled, true);
  await flushMicrotasks();
  const hotkeyReq = requests.find((r) => r.url === '/api/takeover/input' && r.body.action === 'hotkey');
  assert.ok(hotkeyReq);
  assert.deepEqual(hotkeyReq.body, { pid: 303, windowId: 3003, action: 'hotkey', keys: ['cmd', 'c'] });

  const countBeforeInputFocus = requests.length;
  const hbNote = pip.doc.getElementById('pip-handback-note');
  hbNote.focus();
  const ignoredWhileFocused = pip.sandbox.__agyPipKeyEquivalent({ key: 'v', meta: true });
  assert.equal(ignoredWhileFocused, false, '__agyPipKeyEquivalent must ignore chords when local PiP input is focused');
  await flushMicrotasks();
  assert.equal(requests.length, countBeforeInputFocus);

  // 5. Hand-Back bar shows count, surfaces error on failure, and hands back cleanly on success + disables setKeyInput
  assert.equal(pip.doc.getElementById('pip-handback-bar').classList.contains('hidden'), false);
  assert.match(pip.doc.getElementById('pip-handback-label').textContent, /Hand Back \(2\)/);

  hbNote.value = 'Signed in via 2FA';
  failNextHandback = true;
  pip.doc.getElementById('pip-handback-btn').click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(pip.doc.getElementById('pip-toast').classList.contains('error'), true);

  pip.doc.getElementById('pip-handback-btn').click();
  await flushMicrotasks();
  await flushMicrotasks();
  const hbReq = requests.find((r) => r.url === '/api/takeover/handback' && r.body.note === 'Signed in via 2FA');
  assert.ok(hbReq);
  assert.equal(hbReq.body.resumeAgent, true);
  assert.equal(pip.doc.getElementById('pip-shell').classList.contains('is-takeover'), false);
  assert.equal(pip.doc.getElementById('pip-handback-bar').classList.contains('hidden'), true);
  const lastKeyMsg = [...nativeMessages].reverse().find((m) => m.action === 'setKeyInput');
  assert.equal(lastKeyMsg?.enabled, false, 'Exiting Takeover/Hand-Back must disable Swift setKeyInput');

  // 5b. Compact PiP hides note inputs, omits them from hit regions, and NEVER requests setKeyInput:true while compact
  es.emit('coop', { paused: true, reason: 'manual', takeoverSummary: { count: 2 } });
  const pausedNote = pip.doc.getElementById('pip-paused-note');
  pausedNote._rect = { left: 111, top: 222, width: 140, height: 22 };
  hbNote._rect = { left: 133, top: 244, width: 140, height: 22 };

  // Expanded: inputs visible; focusing handback note enables setKeyInput
  assert.equal(pausedNote.classList.contains('hidden'), false);
  assert.equal(hbNote.classList.contains('hidden'), false);
  nativeMessages.length = 0;
  hbNote.focus();
  assert.ok(
    nativeMessages.some((m) => m.action === 'setKeyInput' && m.enabled === true),
    'Focusing note input in expanded PiP must enable setKeyInput',
  );

  // Collapse PiP -> note inputs hidden, setKeyInput disabled, buttons still visible, hit regions omit hidden inputs
  nativeMessages.length = 0;
  pip.doc.getElementById('pip-expand').click();
  assert.equal(pip.doc.getElementById('pip-shell').classList.contains('expanded'), false);
  assert.equal(pausedNote.classList.contains('hidden'), true, 'Compact PiP must hide #pip-paused-note');
  assert.equal(hbNote.classList.contains('hidden'), true, 'Compact PiP must hide #pip-handback-note');
  assert.equal(pip.doc.getElementById('pip-paused-bar').classList.contains('hidden'), false, 'Compact PiP keeps Resume bar');
  assert.equal(pip.doc.getElementById('pip-handback-bar').classList.contains('hidden'), false, 'Compact PiP keeps Hand-Back button');
  assert.ok(
    nativeMessages.some((m) => m.action === 'setKeyInput' && m.enabled === false),
    'Collapsing PiP must disable setKeyInput',
  );
  const lastHitMsg = [...nativeMessages].reverse().find((m) => m.action === 'setHitRegions');
  assert.ok(lastHitMsg, 'setHitRegions should be posted on collapse');
  assert.equal(
    lastHitMsg.pointer.some((r) => (r.x === 109 && r.y === 220) || (r.x === 131 && r.y === 242)),
    false,
    'Compact PiP hit regions must exclude hidden pausedNote & handbackNote inputs',
  );

  // Focusing hidden inputs while compact must NEVER request setKeyInput:true (stays aligned with Swift gate)
  nativeMessages.length = 0;
  pausedNote.focus();
  hbNote.focus();
  assert.equal(
    nativeMessages.some((m) => m.action === 'setKeyInput' && m.enabled === true),
    false,
    'Compact PiP must NEVER request setKeyInput:true when note inputs focus',
  );

  // Manual dismiss on a subsequent watchdog alert
  es.emit('coop', {
    watchdogAlert: {
      id: 'wd-2',
      kind: 'stall',
      app: 'Notes',
      pid: 101,
      windowId: 1001,
      summary: 'No progress',
    },
  });
  assert.equal(pip.doc.getElementById('pip-watchdog-capsule').classList.contains('hidden'), false);
  pip.doc.getElementById('pip-wd-dismiss').click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.deepEqual(requests.at(-1).body, { id: 'wd-2' });
  assert.equal(pip.doc.getElementById('pip-watchdog-capsule').classList.contains('hidden'), true);

  pip.sandbox.dispatchWindowEvent('beforeunload');
});

test('Aux Pane & Lightbox: Guided Step, Watchdog 1-click Takeover, Drag isolated from viewport pan, Hotkey, Hand-Back & Viewer isolation', async () => {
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
            windows: [{ pid: 202, windowId: 2002, appName: 'Safari', title: 'Login', bounds: { x: 0, y: 0, width: 800, height: 400 } }],
            displays: [],
            sessions: [],
            recentActivity: [],
            recommendedTarget: { pid: 202, windowId: 2002 },
            pip: { supported: false, visible: false },
            coop: { paused: false, pendingGuardrail: null, guidedStep: null, watchdogAlert: null, takeoverSummary: null },
          };
        },
      };
    }
    if (url === '/api/coop/step/resolve') {
      return { ok: true, status: 200, async json() { return { ok: true, coop: { guidedStep: null } }; } };
    }
    if (url === '/api/coop/watchdog/dismiss') {
      return { ok: true, status: 200, async json() { return { ok: true, coop: { watchdogAlert: null } }; } };
    }
    if (url === '/api/takeover/input') {
      return { ok: true, status: 200, async json() { return { ok: true, takeoverSummary: { count: 1 } }; } };
    }
    if (url === '/api/takeover/handback') {
      return { ok: true, status: 200, async json() { return { ok: true, resumed: false, coop: { takeoverSummary: null } }; } };
    }
    if (url.startsWith('/api/frame')) {
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        async blob() { return new Blob([new Uint8Array([1, 2])], { type: 'image/jpeg' }); },
      };
    }
    return { ok: true, status: 200, async json() { return { ok: true }; } };
  };

  const aux = createAuxHarness({ mode: 'auxpane', fetchHandler: adminFetch });
  await flushMicrotasks();
  await flushMicrotasks();
  const es = aux.esInstances[0];
  es.emit('open');

  // 1. Guided Step in Aux Pane
  es.emit('coop', { guidedStep: { id: 'gs-aux', step: 1, totalSteps: 2, instruction: 'Approve passkey' } });
  assert.equal(aux.doc.getElementById('guided-step-capsule').classList.contains('hidden'), false);
  assert.equal(aux.doc.getElementById('gs-badge').textContent, 'Step 1/2');
  aux.doc.getElementById('btn-gs-next').click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.ok(adminReqs.some((r) => r.url === '/api/coop/step/resolve' && r.body.id === 'gs-aux' && r.body.action === 'next'));
  assert.equal(aux.doc.getElementById('guided-step-capsule').classList.contains('hidden'), true);

  // 2. Watchdog 1-click Takeover opens Lightbox in Takeover mode
  es.emit('coop', {
    watchdogAlert: { id: 'wd-aux', kind: 'stall', pid: 202, windowId: 2002, summary: 'No progress for 25s' },
  });
  assert.equal(aux.doc.getElementById('watchdog-capsule').classList.contains('hidden'), false);
  aux.doc.getElementById('btn-wd-takeover').click();
  await flushMicrotasks();
  assert.equal(aux.doc.getElementById('lightbox').classList.contains('hidden'), false, 'Watchdog Takeover must open Lightbox');
  assert.equal(aux.doc.getElementById('lb-takeover-toggle').getAttribute('aria-pressed'), 'true');
  assert.equal(aux.doc.getElementById('lb-handback-bar').classList.contains('hidden'), false);

  // 3. Zoom in Lightbox, then drag on #lb-takeover-layer: MUST stop propagation so #lb-viewport does NOT pan!
  aux.doc.getElementById('lb-zoom-in').click();
  const lbVp = aux.doc.getElementById('lb-viewport');
  const tkLayer = aux.doc.getElementById('lb-takeover-layer');
  let vpSawPointerDown = false;
  lbVp.addEventListener('pointerdown', () => {
    vpSawPointerDown = true;
  });
  tkLayer.dispatchEvent('pointerdown', { button: 0, pointerId: 7, clientX: 300, clientY: 250 }, { bubble: true });
  tkLayer.dispatchEvent('pointermove', { pointerId: 7, clientX: 500, clientY: 350 }, { bubble: true });
  tkLayer.dispatchEvent('pointerup', { pointerId: 7, clientX: 500, clientY: 350 }, { bubble: true });
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(vpSawPointerDown, false, 'Lightbox Takeover pointerdown must stop propagation to viewport.js drag-pan');
  const lbDragReq = adminReqs.find((r) => r.url === '/api/takeover/input' && r.body.action === 'drag');
  assert.ok(lbDragReq, 'Lightbox Takeover drag must POST drag payload');
  assert.ok(lbDragReq.body.fromNx >= 0 && lbDragReq.body.fromNx <= 1);
  assert.ok(lbDragReq.body.toNx >= 0 && lbDragReq.body.toNx <= 1);

  // 4. Lightbox Hotkey chord -> action: 'hotkey'
  aux.sandbox.dispatchWindowEvent('keydown', { key: 'z', metaKey: true, shiftKey: true, preventDefault() {} });
  await flushMicrotasks();
  const lbHotkeyReq = adminReqs.find((r) => r.url === '/api/takeover/input' && r.body.action === 'hotkey');
  assert.deepEqual(lbHotkeyReq.body, { pid: 202, windowId: 2002, action: 'hotkey', keys: ['cmd', 'shift', 'z'] });

  // 5. Lightbox Hand-Back bar posts /api/takeover/handback and exits Takeover
  aux.doc.getElementById('lb-handback-note').value = 'Captcha solved';
  aux.doc.getElementById('btn-lb-handback').click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.ok(
    adminReqs.some((r) => r.url === '/api/takeover/handback' && r.body.note === 'Captcha solved' && r.body.resumeAgent === true),
  );
  assert.equal(aux.doc.getElementById('lb-takeover-toggle').getAttribute('aria-pressed'), 'false');

  aux.sandbox.dispatchWindowEvent('beforeunload');

  // 6. Strict Viewer isolation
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
              windows: [{ pid: 202, windowId: 2002, appName: 'Safari', title: 'Login', bounds: { x: 0, y: 0, width: 800, height: 400 } }],
              recommendedTarget: { pid: 202, windowId: 2002 },
              coop: {
                guidedStep: { id: 'leaked-gs', instruction: 'Leaked' },
                watchdogAlert: { id: 'leaked-wd', summary: 'Leaked' },
                takeoverSummary: { count: 3 },
              },
            };
          },
        };
      }
      return { ok: true, status: 200, headers: new Headers(), async blob() { return new Blob([new Uint8Array([1])]); }, async json() { return { ok: true }; } };
    },
  });
  await flushMicrotasks();
  await flushMicrotasks();
  viewer.esInstances[0].emit('coop', { guidedStep: { id: 'x' }, watchdogAlert: { id: 'y' }, takeoverSummary: { count: 2 } });
  assert.equal(viewer.doc.getElementById('guided-step-capsule'), null);
  assert.equal(viewer.doc.getElementById('watchdog-capsule'), null);
  assert.equal(viewer.doc.getElementById('handback-bar'), null);
  assert.equal(
    viewerReqs.some((r) => /\/api\/(coop|takeover)/.test(r.url)),
    false,
    'Viewer must NEVER call admin coop/takeover routes',
  );
  viewer.sandbox.dispatchWindowEvent('beforeunload');
});

test('Settings: renders & saves watchdogEnabled / watchdogStallSec (clamped 10..120) and classifies wait_for_user_step', async () => {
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
    guardrailsProtectedApps: ['1Password'],
    watchdogEnabled: true,
    watchdogStallSec: 25,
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
            toolsCatalog: [
              { name: 'annotate_screen', summary: 'Annotate screen', bytes: 512, params: [] },
              { name: 'wait_for_user_step', summary: 'Wait for user step', bytes: 512, params: [] },
            ],
            profileSets: {
              desktop: ['annotate_screen', 'wait_for_user_step'],
              'desktop+browser': ['annotate_screen', 'wait_for_user_step'],
              minimal: ['annotate_screen', 'wait_for_user_step'],
            },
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
      return { ok: true, status: 200, async json() { return { ok: true, version: '0.5.0', platform: 'darwin', pip: {} }; } };
    }
    if (url.startsWith('/api/driver/status')) {
      return { ok: true, status: 200, async json() { return { ok: true, available: false }; } };
    }
    return { ok: true, status: 200, async json() { return { ok: true }; } };
  };

  const { doc } = createSettingsHarness({ fetchHandler });
  await flushMicrotasks();
  await flushMicrotasks();

  // Initial watchdog render
  assert.equal(doc.getElementById('set-watchdog-enabled').checked, true);
  assert.equal(doc.getElementById('set-watchdog-stall-sec').value, '25');
  assert.equal(doc.getElementById('set-watchdog-stall-sec').disabled, false);

  // wait_for_user_step classified into Inspection & Verification (mcp.cat.observe) alongside annotate_screen
  const groupTitle = doc.getElementById('tool-groups').querySelector('.tool-group-title');
  assert.ok(groupTitle);
  assert.match(groupTitle.textContent, /Inspection & Verification \(2\)/);

  // Stall clamping: 4 -> 10, 999 -> 120, NaN -> error toast without saving
  const stallEl = doc.getElementById('set-watchdog-stall-sec');
  stallEl.value = '4';
  stallEl.dispatchEvent('change');
  await flushMicrotasks();
  assert.deepEqual(patches.at(-1), { watchdogStallSec: 10 });

  stallEl.value = '999';
  stallEl.dispatchEvent('change');
  await flushMicrotasks();
  assert.deepEqual(patches.at(-1), { watchdogStallSec: 120 });

  const countBeforeNaN = patches.length;
  stallEl.value = 'abc';
  stallEl.dispatchEvent('change');
  await flushMicrotasks();
  assert.equal(patches.length, countBeforeNaN, 'NaN stall threshold must not save');
  assert.equal(doc.getElementById('toast').classList.contains('error'), true);

  // Toggle watchdogEnabled off disables stall input
  const wdToggle = doc.getElementById('set-watchdog-enabled');
  wdToggle.checked = false;
  wdToggle.dispatchEvent('change');
  await flushMicrotasks();
  assert.deepEqual(patches.at(-1), { watchdogEnabled: false });
  assert.equal(doc.getElementById('set-watchdog-stall-sec').disabled, true);
  assert.equal(doc.getElementById('row-watchdog-stall').classList.contains('row-disabled'), true);
});

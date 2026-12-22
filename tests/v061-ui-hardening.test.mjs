import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const UI_DIR = path.join(ROOT, 'src', 'sidecar', 'ui');

function readUi(name) {
  return fs.readFileSync(path.join(UI_DIR, name), 'utf8');
}

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

function createFakeTimers(startMs = 4_000_000) {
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

  return {
    now: () => now,
    setTimeout: setTimeoutFn,
    clearTimeout: clearTimeoutFn,
    setInterval: setIntervalFn,
    clearInterval: clearIntervalFn,
    requestAnimationFrame: rafFn,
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
  const groups = selector.split(',').map((s) => s.trim()).filter(Boolean);
  for (const group of groups) {
    if (group.includes(' ')) {
      const parts = group.split(/\s+/);
      const leaf = parts[parts.length - 1];
      if (!matchesSelector(el, leaf)) continue;
      let parent = el.parentNode;
      let ok = true;
      for (let i = parts.length - 2; i >= 0; i -= 1) {
        let found = false;
        while (parent) {
          if (matchesSelector(parent, parts[i])) {
            found = true;
            parent = parent.parentNode;
            break;
          }
          parent = parent.parentNode;
        }
        if (!found) {
          ok = false;
          break;
        }
      }
      if (ok) return true;
      continue;
    }
    if (group.includes('[')) {
      const prefix = group.slice(0, group.indexOf('['));
      if (prefix && !matchesSelector(el, prefix)) continue;
      const attrRe = /\[([^=\]]+)(?:="([^"]*)")?\]/g;
      let matched = true;
      let any = false;
      let m;
      while ((m = attrRe.exec(group)) !== null) {
        any = true;
        const got = el.getAttribute(m[1]);
        if (got === null || (m[2] !== undefined && got !== m[2])) {
          matched = false;
          break;
        }
      }
      if (any && matched) return true;
      continue;
    }
    if (group.startsWith('#') && el.id === group.slice(1)) return true;
    if (group.startsWith('.')) {
      const classes = group.slice(1).split('.');
      if (classes.every((c) => el.classList.contains(c))) return true;
    }
    if (/^[a-z0-9-]+$/i.test(group) && el.tagName.toLowerCase() === group.toLowerCase()) return true;
  }
  return false;
}

function createFakeElement(tagName, doc, { id = '', className = '', rect = null, attrs = {} } = {}) {
  const listeners = new Map();
  const attrMap = new Map();
  const styleProps = new Map();
  const el = {
    tagName: String(tagName || 'DIV').toUpperCase(),
    ownerDocument: doc,
    id,
    classList: new FakeClassList(className),
    dataset: {},
    style: {
      top: '',
      width: '',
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
    offsetHeight: 0,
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
      const sv = String(v);
      attrMap.set(String(k), sv);
      if (k === 'id') {
        this.id = sv;
        doc._byId.set(sv, this);
      }
      if (k === 'class') this.classList = new FakeClassList(sv);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = sv;
      }
    },
    getAttribute(k) {
      if (k === 'id') return this.id || null;
      if (k === 'class') return this.className || null;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        if (this.dataset[camel] !== undefined) return String(this.dataset[camel]);
      }
      return attrMap.has(String(k)) ? attrMap.get(String(k)) : null;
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
        stopPropagation() {},
        preventDefault() {},
        ...ev,
      };
      for (const fn of [...(listeners.get(type) || [])]) fn(event);
      return event;
    },
    click() {
      if (this.disabled) return;
      this.dispatchEvent('click', { detail: 1 });
    },
    focus() {
      doc.activeElement = this;
      this.dispatchEvent('focus');
      doc.dispatchEvent('focusin', { target: this });
    },
    blur(relatedTarget = null) {
      if (doc.activeElement === this) doc.activeElement = relatedTarget;
      this.dispatchEvent('blur', { relatedTarget });
      doc.dispatchEvent('focusout', { target: this, relatedTarget });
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
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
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
      for (const fn of [...(doc._listeners.get(type) || [])]) fn(ev);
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
  const resizeObservers = [];

  class FakeResizeObserver {
    constructor(cb) {
      this._cb = cb;
      this.targets = [];
      this.disconnected = false;
      resizeObservers.push(this);
    }
    observe(target) {
      this.targets.push(target);
    }
    disconnect() {
      this.disconnected = true;
    }
    trigger() {
      if (!this.disconnected) this._cb([]);
    }
  }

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
    make('section', 'guardrail-capsule', 'guardrail-capsule hidden');
    make('span', 'gr-icon');
    make('span', 'gr-summary');
    make('span', 'gr-timer');
    make('button', 'btn-gr-once');
    make('button', 'btn-gr-session');
    make('button', 'btn-gr-deny');
    make('section', 'guided-step-capsule', 'guided-step-capsule hidden');
    make('span', 'gs-icon');
    make('span', 'gs-badge');
    make('span', 'gs-instruction');
    make('button', 'btn-gs-next');
    make('button', 'btn-gs-skip');
    make('button', 'btn-gs-cancel');
    make('section', 'watchdog-capsule', 'watchdog-capsule hidden');
    make('span', 'wd-icon');
    make('span', 'wd-badge');
    make('span', 'wd-summary');
    make('button', 'btn-wd-takeover');
    make('button', 'btn-wd-pause');
    make('button', 'btn-wd-dismiss');
    make('section', 'agent-paused-bar', 'agent-paused-bar hidden');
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

  const lb = make('div', 'lightbox', mode === 'viewer' ? 'lightbox' : 'lightbox hidden');
  const lbBar = createFakeElement('div', doc, { className: 'lightbox-bar' });
  lbBar.offsetHeight = 48;
  lb.append(lbBar);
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
    ResizeObserver: FakeResizeObserver,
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
    __AGY_CU_BOOT__: { mode, token: mode === 'viewer' ? 'viewer-tok' : 'admin-tok', language: 'en', platform: 'darwin' },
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
  return { sandbox, doc, timers, esInstances, lbBar, resizeObservers };
}

function createSettingsHarness({ fetchHandler, lang = 'en' }) {
  const doc = createFakeDoc();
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
  make('button', 'btn-refresh-diag');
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

  // Realistic Double-Esc row structure inside #card-coop-guardrails
  const tabPreview = doc.getElementById('tab-preview');
  const coopCard = make('div', 'card-coop-guardrails', 'card', {}, tabPreview);
  const coopBody = make('div', 'coop-guardrails-body', 'card-collapsible-body', {}, coopCard);
  const doubleEscRow = make('div', '', 'row-item', {}, coopBody);
  const doubleEscInfo = make('div', '', 'row-info', {}, doubleEscRow);
  make('div', '', 'row-title', {}, doubleEscInfo);
  make('div', '', 'row-desc', {}, doubleEscInfo);
  const doubleEscSwitch = make('label', '', 'switch', {}, doubleEscRow);
  make('input', 'set-double-esc-pause', '', {}, doubleEscSwitch);

  for (const id of [
    'toggle-auto-pip-overview', 'set-auto-pip', 'set-pip-only-host', 'set-pip-virtual-cursor',
    'set-autofollow', 'set-left-sidebar', 'set-auto-check-updates', 'set-auto-install-updates',
    'toggle-telemetry', 'set-human-override-mouse', 'set-annotate-on-action',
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
  vm.runInContext(readUi('shared.js'), sandbox);
  vm.runInContext(readUi('coop-client.js'), sandbox);
  vm.runInContext(readUi('tool-docs-zh.js'), sandbox);
  vm.runInContext(readUi('i18n.js'), sandbox);
  vm.runInContext(readUi('settings.js'), sandbox);
  return { sandbox, doc, doubleEscInfo };
}

test('v0.6.1 UI static invariants: JS syntax valid, zero ESM, zero redundant ternary, i18n 100% parity & schema % sync', () => {
  const uiScripts = ['shared.js', 'coop-client.js', 'i18n.js', 'tool-docs-zh.js', 'viewport.js', 'pip.js', 'app.js', 'settings.js'];
  for (const file of uiScripts) {
    const src = readUi(file);
    assert.doesNotThrow(() => new vm.Script(src, { filename: file }), `${file} must parse cleanly as classic JS`);
    assert.doesNotMatch(src, /^\s*(import|export)\s/m, `${file} must remain zero-ESM classic IIFE`);
    assert.doesNotMatch(src, /\/Users\/[a-z]+\//i, `${file} must not leak personal filesystem paths`);
  }

  // P3-3: redundant ternary in app.js removed
  const appSrc = readUi('app.js');
  assert.doesNotMatch(
    appSrc,
    /hasAnn\s*\?\s*t\('coop\.annotations\.clear'\)\s*:\s*t\('coop\.annotations\.clear'\)/,
    'Redundant identical-branch ternary in app.js must be removed',
  );

  // i18n parity + new v0.6.1 keys
  const i18nSrc = readUi('i18n.js');
  const enSplit = i18nSrc.indexOf('\n    en: {');
  assert.ok(enSplit > 0);
  const extractKeys = (block) => [...block.matchAll(/^\s*'([^']+)'\s*:\s*'([^']*)'/gm)].map((m) => m[1]);
  const zhKeys = new Set(extractKeys(i18nSrc.slice(0, enSplit)));
  const enKeys = new Set(extractKeys(i18nSrc.slice(enSplit)));
  assert.deepEqual([...zhKeys].filter((k) => !enKeys.has(k)), [], 'Every zh-CN key must exist in en');
  assert.deepEqual([...enKeys].filter((k) => !zhKeys.has(k)), [], 'Every en key must exist in zh-CN');
  for (const key of [
    'settings.driver.ext_desc_unhealthy',
    'settings.coop.double_esc_monitor_warn',
    'coop.paused_reason_watchdog_takeover',
  ]) {
    assert.ok(zhKeys.has(key), `Missing v0.6.1 i18n key: ${key}`);
  }

  // P3-4: plugin.json, README.md, README.zh-CN.md schema reduction figures synced to live cua-driver 0.77.1
  const pluginJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin.json'), 'utf8'));
  const pkgJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pluginJson.version, pkgJson.version, 'plugin.json and package.json versions must stay in lockstep');
  assert.match(pluginJson.version, /^\d+\.\d+\.\d+$/, 'valid semver version');
  assert.match(pluginJson.description, /-34\.4% to -95\.8%/);
  assert.doesNotMatch(pluginJson.description, /-38%|-96%/);

  const readmeEn = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const readmeZh = fs.readFileSync(path.join(ROOT, 'README.zh-CN.md'), 'utf8');
  for (const [label, docText] of [
    ['README.md', readmeEn],
    ['README.zh-CN.md', readmeZh],
  ]) {
    for (const expected of ['9.6 KB', '95.8%', '11.1 KB', '95.1%', '69.5%', '34.4%', '18.0%', '228 KB']) {
      assert.ok(docText.includes(expected), `${label} must include live 0.77.1 figure "${expected}"`);
    }
    for (const stale of ['212 KB', '138 KB', '-36%', '-96%', '省 36%–96%']) {
      assert.ok(!docText.includes(stale), `${label} must not retain stale figure "${stale}"`);
    }
  }
});

test('P1-5 (UI half): PiP setKeyInput sends enabled + interceptShortcuts, releases Cmd+A/C/V/X/Z while local input/textarea focused', async () => {
  const nativeMessages = [];
  const requests = [];
  const pip = createPipHarness({
    nativeMessages,
    fetchHandler: async (url, opts = {}) => {
      requests.push({ url, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
      if (url.startsWith('/api/settings')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, settings: { language: 'en' } }) };
      }
      if (url.startsWith('/api/state')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            windows: [{ pid: 101, windowId: 1001, appName: 'Notes', title: 'Doc', bounds: { x: 0, y: 0, width: 800, height: 400 } }],
            pip: { supported: true, visible: true },
            coop: { paused: true, reason: 'manual', takeoverSummary: { count: 1 } },
          }),
        };
      }
      return { ok: true, status: 200, headers: new Headers(), blob: async () => new Blob([]), json: async () => ({ ok: true }) };
    },
  });
  await flushMicrotasks();
  await flushMicrotasks();

  const keyMsgs = () =>
    nativeMessages.filter((m) => m.action === 'setKeyInput').map((m) => JSON.parse(JSON.stringify(m)));

  // 1. Compact PiP: focusing note input keeps enabled:false, interceptShortcuts:false
  nativeMessages.length = 0;
  const pausedNote = pip.doc.getElementById('pip-paused-note');
  pausedNote.focus();
  assert.equal(keyMsgs().some((m) => m.enabled === true || m.interceptShortcuts === true), false);
  pausedNote.blur(null);

  // 2. Expand PiP & enter Takeover -> enabled:true, interceptShortcuts:true
  nativeMessages.length = 0;
  pip.doc.getElementById('pip-expand').click();
  pip.doc.getElementById('pip-takeover').click();
  assert.deepEqual(keyMsgs().at(-1), {
    action: 'setKeyInput',
    enabled: true,
    interceptShortcuts: true,
  });

  // 3. Focus #pip-handback-note while in Takeover -> enabled:true, interceptShortcuts:false (Cmd+A/C/V/X/Z work natively!)
  nativeMessages.length = 0;
  const hbNote = pip.doc.getElementById('pip-handback-note');
  hbNote.focus();
  assert.deepEqual(keyMsgs().at(-1), {
    action: 'setKeyInput',
    enabled: true,
    interceptShortcuts: false,
  });

  // Defense in depth: __agyPipKeyEquivalent ignores Cmd+A/C/V/X/Z while local input is focused
  const reqCountBefore = requests.length;
  for (const k of ['a', 'c', 'v', 'x', 'z']) {
    assert.equal(pip.sandbox.__agyPipKeyEquivalent({ key: k, meta: true }), false);
  }
  assert.equal(requests.length, reqCountBefore);

  // 4. Blur input while still in Takeover -> interceptShortcuts flips right back to true
  nativeMessages.length = 0;
  hbNote.blur(null);
  assert.deepEqual(keyMsgs().at(-1), {
    action: 'setKeyInput',
    enabled: true,
    interceptShortcuts: true,
  });

  // 5. Dynamic <textarea> inside Expanded PiP triggers document focusin/focusout cleanly
  const ta = pip.doc.createElement('textarea');
  pip.doc.body.append(ta);
  nativeMessages.length = 0;
  ta.focus();
  assert.deepEqual(keyMsgs().at(-1), {
    action: 'setKeyInput',
    enabled: true,
    interceptShortcuts: false,
  });
  assert.equal(pip.sandbox.__agyPipKeyEquivalent({ key: 'c', meta: true }), false);

  nativeMessages.length = 0;
  ta.blur(null);
  assert.deepEqual(keyMsgs().at(-1), {
    action: 'setKeyInput',
    enabled: true,
    interceptShortcuts: true,
  });

  // 6. Takeover OFF + focus input -> enabled:true, interceptShortcuts:false; blur -> enabled:false, interceptShortcuts:false
  pip.doc.getElementById('pip-takeover').click();
  assert.deepEqual(keyMsgs().at(-1), {
    action: 'setKeyInput',
    enabled: false,
    interceptShortcuts: false,
  });
  nativeMessages.length = 0;
  pausedNote.focus();
  assert.deepEqual(keyMsgs().at(-1), {
    action: 'setKeyInput',
    enabled: true,
    interceptShortcuts: false,
  });
  nativeMessages.length = 0;
  pausedNote.blur(null);
  assert.deepEqual(keyMsgs().at(-1), {
    action: 'setKeyInput',
    enabled: false,
    interceptShortcuts: false,
  });

  pip.sandbox.dispatchWindowEvent('beforeunload');
});

test('P2-8: Watchdog 1-Click Takeover pauses Agent (/api/agent/pause) + dismisses alert (/api/coop/watchdog/dismiss) with busy guard & error toasts in PiP and Aux Pane', async () => {
  // --- A. PiP ---
  const pipReqs = [];
  let failPause = false;
  let failDismiss = false;
  let resolveSlowPause = null;

  const pip = createPipHarness({
    fetchHandler: async (url, opts = {}) => {
      const body = opts.body ? JSON.parse(opts.body) : null;
      pipReqs.push({ url, method: opts.method || 'GET', body });
      if (url.startsWith('/api/settings')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, settings: { language: 'en' } }) };
      }
      if (url.startsWith('/api/state')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            windows: [{ pid: 303, windowId: 3003, appName: 'SecurityAgent', title: 'Auth', bounds: { x: 0, y: 0, width: 800, height: 400 } }],
            pip: { supported: true, visible: true },
            coop: { paused: false, watchdogAlert: null },
          }),
        };
      }
      if (url === '/api/agent/pause') {
        if (resolveSlowPause) {
          await new Promise((r) => {
            resolveSlowPause = r;
          });
        }
        if (failPause) {
          return { ok: false, status: 500, json: async () => ({ ok: false, error: 'pause_boom' }) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true, coop: { paused: true, reason: 'watchdog_takeover' } }) };
      }
      if (url === '/api/coop/watchdog/dismiss') {
        if (failDismiss) {
          return { ok: false, status: 500, json: async () => ({ ok: false, error: 'dismiss_boom' }) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true, coop: { watchdogAlert: null } }) };
      }
      return { ok: true, status: 200, headers: new Headers(), blob: async () => new Blob([]), json: async () => ({ ok: true }) };
    },
  });
  await flushMicrotasks();
  await flushMicrotasks();

  const pipEs = pip.esInstances[0];
  pipEs.emit('open');
  pipEs.emit('coop', {
    paused: false,
    watchdogAlert: { id: 'wd-10', kind: 'dialog', app: 'SecurityAgent', pid: 303, windowId: 3003, summary: 'Auth prompt' },
  });

  // Double-click guard while pause is in-flight
  resolveSlowPause = () => {};
  const wdBtn = pip.doc.getElementById('pip-wd-takeover');
  wdBtn.click();
  wdBtn.click(); // ignored because watchdogBusy disabled the button & function guards re-entry
  assert.equal(pip.doc.getElementById('pip-shell').classList.contains('expanded'), true);
  assert.equal(pip.doc.getElementById('pip-shell').classList.contains('is-takeover'), true);
  assert.equal(wdBtn.disabled, true);
  const finishPause = resolveSlowPause;
  resolveSlowPause = null;
  finishPause();
  await flushMicrotasks();
  await flushMicrotasks();
  await flushMicrotasks();

  assert.equal(pipReqs.filter((r) => r.url === '/api/agent/pause').length, 1);
  assert.deepEqual(pipReqs.find((r) => r.url === '/api/agent/pause').body, { reason: 'watchdog_takeover' });
  assert.equal(pipReqs.filter((r) => r.url === '/api/coop/watchdog/dismiss').length, 1);
  assert.deepEqual(pipReqs.find((r) => r.url === '/api/coop/watchdog/dismiss').body, { id: 'wd-10' });
  assert.equal(pip.doc.getElementById('pip-paused-bar').classList.contains('hidden'), false);
  assert.match(pip.doc.getElementById('pip-paused-reason').textContent, /Watchdog Takeover/i);
  assert.equal(pip.doc.getElementById('pip-watchdog-capsule').classList.contains('hidden'), true);

  // Error path surfaces explicit error toast when pause fails
  failPause = true;
  pipEs.emit('coop', {
    paused: false,
    watchdogAlert: { id: 'wd-11', kind: 'stall', pid: 303, windowId: 3003, summary: 'Stalled' },
  });
  pip.doc.getElementById('pip-wd-takeover').click();
  await flushMicrotasks();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(pip.doc.getElementById('pip-toast').classList.contains('error'), true);
  assert.match(pip.doc.getElementById('pip-toast').textContent, /pause_boom/);
  pip.sandbox.dispatchWindowEvent('beforeunload');

  // --- B. Aux Pane / Lightbox ---
  const auxReqs = [];
  let auxFailDismiss = false;
  const aux = createAuxHarness({
    mode: 'auxpane',
    fetchHandler: async (url, opts = {}) => {
      const body = opts.body ? JSON.parse(opts.body) : null;
      auxReqs.push({ url, method: opts.method || 'GET', body });
      if (url.startsWith('/api/settings')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, settings: { language: 'en', autoFollow: true } }) };
      }
      if (url.startsWith('/api/state')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            status: 'ready',
            windows: [{ pid: 202, windowId: 2002, appName: 'Safari', title: 'Login', bounds: { x: 0, y: 0, width: 800, height: 400 } }],
            displays: [],
            sessions: [],
            recentActivity: [],
            recommendedTarget: { pid: 202, windowId: 2002 },
            pip: { supported: false, visible: false },
            coop: { paused: false, watchdogAlert: null },
          }),
        };
      }
      if (url === '/api/agent/pause') {
        return { ok: true, status: 200, json: async () => ({ ok: true, coop: { paused: true, reason: 'watchdog_takeover' } }) };
      }
      if (url === '/api/coop/watchdog/dismiss') {
        if (auxFailDismiss) {
          return { ok: false, status: 502, json: async () => ({ ok: false, error: 'dismiss_502' }) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true, coop: { watchdogAlert: null } }) };
      }
      return { ok: true, status: 200, headers: new Headers(), blob: async () => new Blob([]), json: async () => ({ ok: true }) };
    },
  });
  await flushMicrotasks();
  await flushMicrotasks();

  const auxEs = aux.esInstances[0];
  auxEs.emit('open');
  auxEs.emit('coop', {
    paused: false,
    watchdogAlert: { id: 'wd-aux-1', kind: 'dialog', pid: 202, windowId: 2002, summary: 'Keychain prompt' },
  });
  aux.doc.getElementById('btn-wd-takeover').click();
  await flushMicrotasks();
  await flushMicrotasks();
  await flushMicrotasks();

  assert.equal(aux.doc.getElementById('lightbox').classList.contains('hidden'), false);
  assert.equal(aux.doc.getElementById('lb-takeover-toggle').getAttribute('aria-pressed'), 'true');
  assert.ok(auxReqs.some((r) => r.url === '/api/agent/pause' && r.body?.reason === 'watchdog_takeover'));
  assert.ok(auxReqs.some((r) => r.url === '/api/coop/watchdog/dismiss' && r.body?.id === 'wd-aux-1'));
  assert.equal(aux.doc.getElementById('watchdog-capsule').classList.contains('hidden'), true);
  assert.equal(aux.doc.getElementById('agent-paused-bar').classList.contains('over-lightbox'), true);

  // Dismiss error surfaces explicit .toast.error while already paused skips redundant pause
  auxFailDismiss = true;
  const pauseCountBefore = auxReqs.filter((r) => r.url === '/api/agent/pause').length;
  auxEs.emit('coop', {
    paused: true,
    watchdogAlert: { id: 'wd-aux-2', kind: 'stall', pid: 202, windowId: 2002, summary: 'Still stalled' },
  });
  aux.doc.getElementById('btn-wd-takeover').click();
  await flushMicrotasks();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(auxReqs.filter((r) => r.url === '/api/agent/pause').length, pauseCountBefore, 'Already paused skips duplicate pause');
  assert.equal(aux.doc.getElementById('toast').classList.contains('error'), true);
  assert.match(aux.doc.getElementById('toast').textContent, /dismiss_502/);
  aux.sandbox.dispatchWindowEvent('beforeunload');
});

test('P2-3: #agent-paused-bar.over-lightbox z-index, dynamic wrapped .lightbox-bar layout stacking, and compact PiP toast/wrapping CSS & classes', async () => {
  const stylesCss = readUi('styles.css');
  assert.match(stylesCss, /#agent-paused-bar\.over-lightbox[\s\S]*?position:\s*fixed;[\s\S]*?z-index:\s*63;/);
  assert.match(stylesCss, /\.guardrail-capsule\.over-lightbox[\s\S]*?calc\(var\(--lb-bar-h,\s*48px\)\s*\+\s*6px\)/);

  const pipCss = readUi('pip.css');
  assert.match(pipCss, /\.pip-shell\.has-bottom-bars\s+\.pip-toast[\s\S]*?top:\s*36px;[\s\S]*?bottom:\s*auto;/);
  assert.match(pipCss, /\.pip-shell:not\(\.expanded\)\s+\.pip-guardrail-capsule[\s\S]*?flex-wrap:\s*wrap;/);
  assert.match(pipCss, /\.pip-shell:not\(\.expanded\)\s+\.pip-gr-actions[\s\S]*?flex-wrap:\s*wrap;/);
  assert.match(pipCss, /\.pip-shell:not\(\.expanded\)\s+\.pip-paused-controls[\s\S]*?flex-wrap:\s*wrap;/);
  assert.match(pipCss, /\.pip-shell:not\(\.expanded\)\s+\.pip-gr-btn[\s\S]*?padding:\s*2px\s+6px;/);

  // Runtime test of syncOverLightboxLayout in app.js
  const aux = createAuxHarness({
    mode: 'auxpane',
    fetchHandler: async (url) => {
      if (url.startsWith('/api/settings')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, settings: { language: 'en' } }) };
      }
      if (url.startsWith('/api/state')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            status: 'ready',
            windows: [{ pid: 202, windowId: 2002, appName: 'Safari', title: 'Home', bounds: { x: 0, y: 0, width: 800, height: 400 } }],
            displays: [],
            sessions: [],
            recentActivity: [],
            recommendedTarget: { pid: 202, windowId: 2002 },
            pip: { supported: false, visible: false },
            coop: { paused: false },
          }),
        };
      }
      return { ok: true, status: 200, headers: new Headers(), blob: async () => new Blob([]), json: async () => ({ ok: true }) };
    },
  });
  await flushMicrotasks();
  await flushMicrotasks();

  const pausedBar = aux.doc.getElementById('agent-paused-bar');
  const grCap = aux.doc.getElementById('guardrail-capsule');
  const gsCap = aux.doc.getElementById('guided-step-capsule');
  const wdCap = aux.doc.getElementById('watchdog-capsule');
  pausedBar.offsetHeight = 64;
  grCap.offsetHeight = 40;
  gsCap.offsetHeight = 36;
  wdCap.offsetHeight = 36;
  // Simulate 2-row wrapped .lightbox-bar
  aux.lbBar.offsetHeight = 84;

  const es = aux.esInstances[0];
  es.emit('open');
  es.emit('coop', {
    paused: true,
    reason: 'manual',
    pendingGuardrail: { id: 'gr-1', tool: 'kill_app', summary: 'kill_app', expiresAt: aux.timers.now() + 15_000 },
    guidedStep: null,
    watchdogAlert: { id: 'wd-1', kind: 'stall', summary: 'Stalled' },
  });

  // Closed Lightbox: no .over-lightbox, inline top empty
  assert.equal(pausedBar.classList.contains('over-lightbox'), false);
  assert.equal(pausedBar.style.top, '');

  // Open Lightbox -> #agent-paused-bar gets .over-lightbox and all visible capsules stack below 84px bar without gaps
  aux.doc.getElementById('stage-wrap').dispatchEvent('click', { target: aux.doc.getElementById('stage-wrap') });
  assert.equal(aux.doc.getElementById('lightbox').classList.contains('hidden'), false);
  assert.equal(aux.doc.documentElement.style.getPropertyValue('--lb-bar-h'), '84px');
  assert.equal(pausedBar.classList.contains('over-lightbox'), true);
  assert.equal(pausedBar.style.top, '90px');
  assert.equal(grCap.style.top, '160px');
  assert.equal(gsCap.style.top, '');
  assert.equal(wdCap.style.top, '206px');

  // ResizeObserver on .lightbox-bar updates layout when bar unwraps to 1 row (46px)
  const lbBarObs = aux.resizeObservers.find((o) => o.targets.includes(aux.lbBar));
  assert.ok(lbBarObs, 'ResizeObserver must observe .lightbox-bar');
  aux.lbBar.offsetHeight = 46;
  lbBarObs.trigger();
  assert.equal(aux.doc.documentElement.style.getPropertyValue('--lb-bar-h'), '46px');
  assert.equal(pausedBar.style.top, '52px');
  assert.equal(grCap.style.top, '122px');
  assert.equal(wdCap.style.top, '168px');

  // Closing Lightbox removes .over-lightbox and clears inline top
  aux.doc.getElementById('lb-close').click();
  assert.equal(pausedBar.classList.contains('over-lightbox'), false);
  assert.equal(pausedBar.style.top, '');
  assert.equal(grCap.style.top, '');
  assert.equal(wdCap.style.top, '');
  aux.sandbox.dispatchWindowEvent('beforeunload');

  // Runtime test of .has-bottom-bars and .has-top-capsules in pip.js
  const pip = createPipHarness({
    fetchHandler: async (url) => {
      if (url.startsWith('/api/settings')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, settings: { language: 'en' } }) };
      }
      if (url.startsWith('/api/state')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, windows: [], pip: {}, coop: { paused: false } }) };
      }
      return { ok: true, status: 200, headers: new Headers(), blob: async () => new Blob([]), json: async () => ({ ok: true }) };
    },
  });
  await flushMicrotasks();
  await flushMicrotasks();
  const shell = pip.doc.getElementById('pip-shell');
  assert.equal(shell.classList.contains('has-bottom-bars'), false);
  assert.equal(shell.classList.contains('has-top-capsules'), false);
  pip.esInstances[0].emit('coop', {
    paused: true,
    watchdogAlert: { id: 'wd-compact', kind: 'dialog', summary: 'Auth' },
  });
  assert.equal(shell.classList.contains('has-bottom-bars'), true);
  assert.equal(shell.classList.contains('has-top-capsules'), true);
  pip.esInstances[0].emit('coop', { paused: false, watchdogAlert: null });
  assert.equal(shell.classList.contains('has-bottom-bars'), false);
  assert.equal(shell.classList.contains('has-top-capsules'), false);
  pip.sandbox.dispatchWindowEvent('beforeunload');
});

test('P2-7, P2-9, P3-1: Settings Clear Overrides in packed mode, globalMonitorAvailable===false hint, and cua-perception unhealthy copy', async () => {
  let settingsState = {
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
    doubleEscPause: true,
    toolProfile: 'packed',
    extraTools: [],
    disableTools: ['click'], // Legacy override outside packed 6-tool catalog!
  };

  let diagPayload = {
    ok: true,
    version: '0.6.0',
    platform: 'darwin',
    bridge: { binaryFound: true, binaryPath: '/usr/local/bin/cua-driver', serverInfo: { version: '0.77.1' } },
    permissions: { accessibility: true, screenRecording: true },
    pip: { supported: true, visible: false, nativeScreenCaptureAccess: true, globalMonitorAvailable: false },
    policySummary: { enabledCount: 4, totalCount: 6 },
    cdp: { enabled: true, mounted: true, cdpPort: 50011 },
  };

  const patches = [];
  const { doc, sandbox, doubleEscInfo } = createSettingsHarness({
    lang: 'en',
    fetchHandler: async (url, opts = {}) => {
      const method = (opts.method || 'GET').toUpperCase();
      if (url === '/api/settings' && method === 'GET') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            settings: structuredClone(settingsState),
            defaults: structuredClone(settingsState),
            toolsCatalog: [
              { name: 'click', bytes: 4096, summary: 'Click', params: [] },
              { name: 'annotate_screen', bytes: 1024, summary: 'Annotate', params: [] },
              { name: 'wait_for_user_step', bytes: 1024, summary: 'Wait', params: [] },
            ],
            profileSets: {
              packed: ['apps', 'computer', 'annotate_screen', 'wait_for_user_step'],
              'packed+browser': ['apps', 'computer', 'browser', 'annotate_screen', 'wait_for_user_step'],
              desktop: ['click', 'annotate_screen', 'wait_for_user_step'],
              'desktop+browser': ['click', 'annotate_screen', 'wait_for_user_step'],
              minimal: ['click'],
            },
          }),
        };
      }
      if (url === '/api/settings' && method === 'POST') {
        const patch = JSON.parse(opts.body);
        patches.push(patch);
        settingsState = { ...settingsState, ...patch };
        return { ok: true, status: 200, json: async () => ({ ok: true, settings: structuredClone(settingsState) }) };
      }
      if (url.startsWith('/api/diagnostics')) {
        return { ok: true, status: 200, json: async () => structuredClone(diagPayload) };
      }
      if (url.startsWith('/api/driver/status')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            available: true,
            version: '0.77.1',
            update: { current_version: '0.77.1', latest_version: '0.77.1', update_available: false },
            channel: { current_channel: 'stable', selected_channel: 'stable' },
            capabilities: { packedMcp: true, legacyMcpFlag: true },
            extensions: [
              {
                id: 'cua-perception',
                displayName: 'cua-perception',
                installed: true,
                activeVersion: '0.2.1',
                healthy: false,
                detail: 'model checksum mismatch',
              },
            ],
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });

  await flushMicrotasks();
  await flushMicrotasks();

  // P2-7: #btn-clear-overrides stays enabled in packed profile when legacy disableTools exists
  const clearBtn = doc.getElementById('btn-clear-overrides');
  assert.equal(clearBtn.disabled, false, 'Clear Overrides must be enabled when legacy overrides persist under packed profile');
  clearBtn.click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.deepEqual(patches.at(-1), { extraTools: [], disableTools: [] });
  assert.equal(clearBtn.disabled, true, 'Clear Overrides disables once extraTools & disableTools are empty');

  // P3-1: cua-perception unhealthy renders dedicated degraded copy, NOT "installed and ready"
  const extDesc = doc.getElementById('driver-ext-desc').textContent;
  assert.match(extDesc, /unhealthy|degraded/i);
  assert.match(extDesc, /model checksum mismatch/);
  assert.doesNotMatch(extDesc, /installed and ready/i);

  // P2-9: globalMonitorAvailable === false surfaces warning hint inside Double-Esc row-info
  const hintEl = doc.getElementById('double-esc-monitor-hint');
  assert.ok(hintEl, 'Expected #double-esc-monitor-hint element when globalMonitorAvailable === false on darwin');
  assert.equal(hintEl.parentNode, doubleEscInfo);
  assert.equal(hintEl.classList.contains('hidden'), false);
  assert.match(hintEl.textContent, /Accessibility/i);

  // Language switch updates both P3-1 and P2-9 copy live to zh-CN
  sandbox.AgyCuI18n.setLang('zh-CN');
  assert.match(doc.getElementById('driver-ext-desc').textContent, /异常|降级/);
  assert.doesNotMatch(doc.getElementById('driver-ext-desc').textContent, /已就绪/);
  assert.match(hintEl.textContent, /辅助功能/);

  // Turning off doubleEscPause hides the monitor hint
  const escToggle = doc.getElementById('set-double-esc-pause');
  escToggle.checked = false;
  escToggle.dispatchEvent('change');
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(hintEl.classList.contains('hidden'), true, 'Disabling doubleEscPause must hide monitor hint');

  // Re-enabling doubleEscPause shows hint again while globalMonitorAvailable === false
  escToggle.checked = true;
  escToggle.dispatchEvent('change');
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(hintEl.classList.contains('hidden'), false);

  // Diagnostics updating to globalMonitorAvailable: true hides the hint
  diagPayload = { ...diagPayload, pip: { ...diagPayload.pip, globalMonitorAvailable: true } };
  doc.getElementById('btn-refresh-diag').click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(hintEl.classList.contains('hidden'), true, 'globalMonitorAvailable:true must hide monitor hint');

  // Diagnostics updating to globalMonitorAvailable: null also keeps hint hidden
  diagPayload = { ...diagPayload, pip: { ...diagPayload.pip, globalMonitorAvailable: null } };
  doc.getElementById('btn-refresh-diag').click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(hintEl.classList.contains('hidden'), true, 'globalMonitorAvailable:null must keep monitor hint hidden');
});

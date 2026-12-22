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
    src: '',
    alt: '',
    title: '',
    href: '',
    download: '',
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
      left: '',
      top: '',
      width: '',
      height: '',
      zIndex: '',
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
    insertBefore(node, refNode) {
      if (!node) return node;
      const oldIdx = this.children.indexOf(node);
      if (oldIdx >= 0) this.children.splice(oldIdx, 1);
      node.parentNode = this;
      if (!refNode) {
        this.children.push(node);
      } else {
        const refIdx = this.children.indexOf(refNode);
        if (refIdx < 0) this.children.push(node);
        else this.children.splice(refIdx, 0, node);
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
        stopped: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {
          this.stopped = true;
        },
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
  let now = 2_000_000;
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
    advance,
    activeTimerCount: () => timers.size,
  };
}

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

function createFakeEventSourceFactory() {
  const instances = [];
  class FakeEventSource {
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
      if (this.closed) return;
      const ev = {
        type,
        data: payload === undefined ? '' : typeof payload === 'string' ? payload : JSON.stringify(payload),
      };
      for (const fn of [...(this._listeners.get(type) || [])]) {
        fn(ev);
      }
    }
    close() {
      this.closed = true;
    }
  }
  return { FakeEventSource, instances };
}

function createSection3AppHarness({
  mode = 'auxpane',
  platform = 'darwin',
  search = '',
  fetchHandler,
  withEventSource = true,
  clipboardWriteText = null,
  parentPostMessage = null,
} = {}) {
  const timers = createFakeTimerHarness();
  const doc = createFakeDocument();
  const winListeners = new Map();
  const esFactory = createFakeEventSourceFactory();
  const copiedTexts = [];
  const downloadedBlobs = [];

  const make = (tag, id, className = '', rect = { left: 0, top: 0, width: 320, height: 240 }) => {
    const node = createFakeElement(tag, doc, { id, className, rect });
    doc.body.append(node);
    return node;
  };

  make('span', 'live-pill', 'pill pill-idle');
  make('span', 'live-pill-text');
  make('span', 'sse-dot', 'sse-dot hidden');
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

  if (mode !== 'viewer') {
    const stageHoverBar = createFakeElement('div', doc, { id: 'stage-hover-bar', className: 'stage-hover-bar' });
    const btnRecord = createFakeElement('button', doc, { id: 'btn-record', className: 'glass-btn glass-btn-rec' });
    const recIcon = createFakeElement('span', doc, { id: 'rec-icon', className: 'svg-glyph' });
    const recDurationBadge = createFakeElement('span', doc, {
      id: 'rec-duration-badge',
      className: 'rec-duration-badge hidden',
    });
    btnRecord.append(recIcon, recDurationBadge);
    stageHoverBar.append(btnRecord);
    stageWrap.append(stageHoverBar);
  }

  make('div', 'stage-empty', 'stage-empty');
  make('p', 'stage-empty-text');
  make('span', 'caption-app');
  make('span', 'caption-vdisp', 'vdisp-tag hidden');
  make('span', 'caption-meta');
  make('select', 'window-select');
  make('input', 'window-filter', 'window-filter-input hidden');
  make('div', 'window-list');
  make('span', 'window-count-badge');

  if (mode !== 'viewer') {
    const actPanel = make('section', 'activity-panel', 'activity-panel hidden');
    const actHead = createFakeElement('div', doc, { id: 'activity-head', className: 'activity-head' });
    const actChevron = createFakeElement('span', doc, { id: 'activity-chevron' });
    const actCount = createFakeElement('span', doc, { id: 'activity-count-badge' });
    const btnSteps = createFakeElement('button', doc, { id: 'btn-export-steps', className: 'activity-action-btn' });
    const stepsLbl = createFakeElement('span', doc, { id: 'export-steps-label' });
    btnSteps.append(stepsLbl);
    const btnScript = createFakeElement('button', doc, { id: 'btn-export-script', className: 'activity-action-btn' });
    const scriptLbl = createFakeElement('span', doc, { id: 'export-script-label' });
    btnScript.append(scriptLbl);
    const btnClear = createFakeElement('button', doc, { id: 'btn-activity-clear' });
    actHead.append(actChevron, actCount, btnSteps, btnScript, btnClear);
    const filmstrip = createFakeElement('div', doc, { id: 'activity-filmstrip', className: 'activity-filmstrip hidden' });
    const filmPreview = createFakeElement('div', doc, { id: 'filmstrip-preview', className: 'filmstrip-preview hidden' });
    const actList = createFakeElement('div', doc, { id: 'activity-list', className: 'activity-list hidden' });
    actPanel.append(actHead, filmstrip, filmPreview, actList);

    const sessionsPanel = make('section', 'sessions-panel', 'sessions-panel');
    const sessionsHead = createFakeElement('div', doc, { id: 'sessions-head', className: 'sessions-head' });
    const sessionsChevron = createFakeElement('span', doc, { id: 'sessions-chevron' });
    const sessionsCountBadge = createFakeElement('span', doc, { id: 'sessions-count-badge' });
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
  if (mode !== 'viewer') {
    const lbXrayLayer = createFakeElement('div', doc, { id: 'lb-xray-layer', className: 'xray-layer hidden' });
    lbViewport.append(lbXrayLayer);
  }
  lightbox.append(lbViewport);

  make('span', 'lb-title');
  make('span', 'lb-dims');
  make('span', 'lb-live-dot');
  make('span', 'lb-perf');
  make('button', 'lb-zoom-in');
  make('button', 'lb-zoom-out');
  make('button', 'lb-zoom-reset');
  make('span', 'lb-zoom-label');
  if (mode !== 'viewer') {
    const btnXray = make('button', 'lb-xray-toggle', 'glass-btn glass-btn-xray');
    btnXray.append(
      createFakeElement('span', doc, { id: 'lb-xray-icon' }),
      createFakeElement('span', doc, { id: 'lb-xray-label' }),
    );
    const btnXrayRefresh = make('button', 'lb-xray-refresh', 'glass-btn glass-btn-icon hidden');
    btnXrayRefresh.append(createFakeElement('span', doc, { id: 'lb-xray-refresh-icon' }));
  }
  make('button', 'lb-copy-snap');
  make('button', 'lb-popout');
  make('button', 'lb-close');
  make('div', 'toast', 'toast hidden');

  const urlShim = Object.assign(function FakeURL(u, b) { return new URL(u, b); }, {
    createObjectURL(blob) {
      downloadedBlobs.push(blob);
      return `blob:mock-${downloadedBlobs.length}`;
    },
    revokeObjectURL() {},
  });

  const sandbox = {
    window: null,
    document: doc,
    navigator: {
      language: 'zh-CN',
      clipboard: {
        writeText: clipboardWriteText || (async (txt) => {
          copiedTexts.push(txt);
        }),
      },
    },
    URL: urlShim,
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
    cancelAnimationFrame: timers.cancelAnimationFrame,
    createImageBitmap: async () => ({ width: 800, height: 400, close() {} }),
    fetch: fetchHandler,
    console,
  };
  if (withEventSource) {
    sandbox.EventSource = esFactory.FakeEventSource;
  }
  sandbox.window = sandbox;
  sandbox.parent = parentPostMessage ? { postMessage: parentPostMessage } : sandbox;
  sandbox.globalThis = sandbox;
  sandbox.location = { href: `http://127.0.0.1:54267/${search}`, search };
  sandbox.__AGY_CU_BOOT__ = {
    mode,
    token: mode === 'viewer' ? 'viewer-tok' : 'admin-tok',
    platform,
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

  return {
    sandbox,
    doc,
    timers,
    lbViewport,
    stageWrap,
    esInstances: esFactory.instances,
    copiedTexts,
    downloadedBlobs,
  };
}

test('Section III HTML/CSS/JS hygiene and strict read-only viewer isolation', () => {
  const indexHtml = readUi('index.html');
  const viewerHtml = readUi('viewer.html');
  const appJs = readUi('app.js');
  const stylesCss = readUi('styles.css');

  // Aux Pane admin controls exist in index.html
  for (const id of [
    'sse-dot',
    'btn-record',
    'rec-duration-badge',
    'btn-export-steps',
    'btn-export-script',
    'activity-filmstrip',
    'lb-xray-toggle',
    'lb-xray-refresh',
    'lb-xray-layer',
  ]) {
    assert.match(indexHtml, new RegExp(`id="${id}"`), `index.html missing #${id}`);
  }

  // Viewer has read-only SSE dot and ZERO admin controls
  assert.match(viewerHtml, /id="sse-dot"/);
  assert.doesNotMatch(
    viewerHtml,
    /btn-record|rec-duration-badge|btn-export-steps|btn-export-script|activity-filmstrip|lb-xray-toggle|lb-xray-refresh|lb-xray-layer|sessions-panel|\/api\/recording|\/api\/activity\/export|\/api\/window\/elements/,
    'viewer.html must never contain admin recording, export, sessions, or X-Ray controls',
  );

  // Classic IIFE & zero private paths / forbidden names
  assert.doesNotMatch(appJs, /^\s*(import|export)\s+/m, 'app.js must remain classic zero-build IIFE');
  for (const [name, src] of [
    ['index.html', indexHtml],
    ['viewer.html', viewerHtml],
    ['app.js', appJs],
    ['styles.css', stylesCss],
  ]) {
    assert.doesNotMatch(src, /\/Users\/lu|Powertools/, `${name} must not contain private paths or forbidden names`);
  }

  // Single-source viewport transform: app.js reads viewport.getTransform() and hooks onRender
  assert.match(appJs, /viewport\.getTransform\(/);
  assert.match(appJs, /onRender:\s*\(\)\s*=>\s*\{[\s\S]*repositionXrayOverlay\(\)/);
});

test('#9 SSE real-time client delivers instant activity/pip/cursor/recording/state-hint updates, relaxes polling, backs off on error, and cleans up on unload', async () => {
  let statePolls = 0;
  const winA = {
    pid: 101,
    windowId: 1001,
    appName: 'Notes',
    title: 'Doc',
    bounds: { x: 0, y: 0, width: 800, height: 400 },
    inVirtualDisplay: false,
    displayId: null,
  };

  const makeFetch = () => async (url) => {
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
      statePolls += 1;
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            ok: true,
            status: 'ready',
            windows: [winA],
            displays: [],
            sessions: [],
            recommendedTarget: { pid: winA.pid, windowId: winA.windowId },
            recording: { active: false, supported: true },
            pip: { supported: true, visible: false, virtualCursorEnabled: true },
          };
        },
      };
    }
    if (url.startsWith('/api/frame')) {
      return { ok: true, status: 304, headers: new Headers() };
    }
    return { ok: true, status: 200, async json() { return { ok: true }; } };
  };

  const aux = createSection3AppHarness({
    mode: 'auxpane',
    search: '?conversationId=conv-42',
    fetchHandler: makeFetch(),
  });
  await flushMicrotasks();
  await flushMicrotasks();

  // Connects EventSource with token & conversationId
  assert.equal(aux.esInstances.length, 1);
  const es1 = aux.esInstances[0];
  assert.equal(es1.url, '/api/events?token=admin-tok&conversationId=conv-42');
  const sseDot = aux.doc.getElementById('sse-dot');
  assert.equal(sseDot.classList.contains('hidden'), true);

  // On open -> shows subtle SSE dot & relaxes state polling (no poll at 3s, polls at 6.5s)
  es1.emit('open');
  assert.equal(sseDot.classList.contains('hidden'), false);
  assert.equal(sseDot.classList.contains('connected'), true);

  const pollsAfterConnect = statePolls;
  await aux.timers.advance(3000);
  assert.equal(statePolls, pollsAfterConnect, 'SSE connected should relax polling beyond 2200ms');

  // Instant activity event renders immediately without waiting for poll
  es1.emit('activity', {
    entry: {
      id: 'act-1',
      tool: 'click',
      app: 'Notes',
      phase: 'start',
      ts: aux.timers.now(),
      pid: 101,
      windowId: 1001,
    },
  });
  assert.equal(aux.doc.getElementById('activity-count-badge').textContent, '1');
  assert.equal(aux.doc.getElementById('activity-panel').classList.contains('hidden'), false);

  // Instant pip + cursor events update stage cursor immediately
  es1.emit('pip', {
    visible: true,
    supported: true,
    activeTarget: { pid: 101, windowId: 1001, appName: 'Notes' },
    activeTargetBounds: { width: 800, height: 400 },
    inflightCount: 1,
    actionEnded: false,
    lastDirectActivityAt: aux.timers.now(),
  });
  assert.equal(aux.doc.getElementById('btn-pip-toggle').classList.contains('active'), true);

  // Cursor event from a DIFFERENT background session/window MUST be ignored (never overwrites agentTarget or moves cursor)
  es1.emit('cursor', {
    pid: 999,
    windowId: 9999,
    cursor: {
      seq: 4,
      nx: 0.1,
      ny: 0.1,
      action: 'click',
      sourceWidth: 800,
      sourceHeight: 400,
      ts: aux.timers.now(),
    },
  });
  const stagePtr = aux.doc.getElementById('stage-cursor-layer').querySelector('.vcursor-pointer');
  assert.equal(stagePtr.classList.contains('visible'), false, 'foreign session cursor must not appear');

  // Matching session cursor applies immediately
  es1.emit('cursor', {
    pid: 101,
    windowId: 1001,
    cursor: {
      seq: 5,
      nx: 0.5,
      ny: 0.5,
      action: 'click',
      sourceWidth: 800,
      sourceHeight: 400,
      ts: aux.timers.now(),
    },
  });
  assert.equal(stagePtr.classList.contains('visible'), true);
  assert.equal(stagePtr.style.transform, 'translate3d(200px, 100px, 0)');

  // Another foreign session cursor still cannot hijack the visible cursor
  es1.emit('cursor', {
    pid: 888,
    windowId: 8888,
    cursor: {
      seq: 6,
      nx: 0.9,
      ny: 0.9,
      action: 'click',
      sourceWidth: 800,
      sourceHeight: 400,
      ts: aux.timers.now(),
    },
  });
  assert.equal(stagePtr.style.transform, 'translate3d(200px, 100px, 0)', 'foreign cursor must not hijack active pointer');

  // SSE activity list stays capped at 16 when collapsed (matching /api/state & MAX_FILMSTRIP = 16)
  for (let i = 2; i <= 20; i += 1) {
    es1.emit('activity', { entry: { id: `act-${i}`, tool: 'click', app: 'Notes', phase: 'finish', ts: aux.timers.now() } });
  }
  assert.equal(aux.doc.getElementById('activity-count-badge').textContent, '16');

  // Instant recording SSE event toggles Aux record button live badge
  es1.emit('recording', {
    active: true,
    supported: true,
    startedAt: aux.timers.now() - 5000,
  });
  assert.equal(aux.doc.getElementById('btn-record').classList.contains('is-recording'), true);
  assert.equal(aux.doc.getElementById('rec-duration-badge').textContent, '00:05');

  // state-hint triggers coalesced poll after 120ms
  const pollsBeforeHint = statePolls;
  es1.emit('state-hint', { force: true });
  es1.emit('state-hint', { force: true });
  await aux.timers.advance(150);
  assert.equal(statePolls, pollsBeforeHint + 1, 'burst state-hint events coalesce to single poll');

  // Error falls back to polling & reconnects with exponential backoff (1s -> 2s)
  es1.emit('error');
  assert.equal(es1.closed, true);
  assert.equal(sseDot.classList.contains('hidden'), true);
  await aux.timers.advance(1000);
  assert.equal(aux.esInstances.length, 2);
  aux.esInstances[1].emit('error');
  await aux.timers.advance(1500);
  assert.equal(aux.esInstances.length, 2, 'second reconnect waits 2s backoff');
  await aux.timers.advance(600);
  assert.equal(aux.esInstances.length, 3);

  // Cleanup on beforeunload closes EventSource & leaves zero leaked timers
  aux.sandbox.dispatchWindowEvent('beforeunload');
  assert.equal(aux.esInstances[2].closed, true);
  assert.equal(aux.timers.activeTimerCount(), 0);

  // Graceful degradation when EventSource is unavailable (read-only viewer)
  const viewerNoEs = createSection3AppHarness({
    mode: 'viewer',
    withEventSource: false,
    fetchHandler: makeFetch(),
  });
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(viewerNoEs.esInstances.length, 0);
  assert.equal(viewerNoEs.doc.getElementById('sse-dot').classList.contains('hidden'), true);
  viewerNoEs.sandbox.dispatchWindowEvent('beforeunload');
  assert.equal(viewerNoEs.timers.activeTimerCount(), 0);
});

test('#8 Aux Pane recording toggle enforces macOS guard, busy lock, live MM:SS badge, Finder reveal toast, and fail-closed errors', async () => {
  const calls = [];
  let startResolver = null;
  let stopResponse = {
    ok: true,
    recording: {
      active: false,
      supported: true,
      outputPath: '/mock/Movies/AGY Computer Use/Notes-20261204-120000.mp4',
      durationMs: 4200,
    },
  };
  let revealResponse = { ok: true };

  const winA = {
    pid: 101,
    windowId: 1001,
    appName: 'Notes',
    title: 'Doc',
    bounds: { x: 0, y: 0, width: 800, height: 400 },
  };

  const makeFetch = ({ supported = true } = {}) => async (url, options = {}) => {
    if (url.startsWith('/api/settings')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return { ok: true, settings: { language: 'en', autoFollow: true } };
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
            windows: [winA],
            displays: [],
            sessions: [],
            recommendedTarget: { pid: winA.pid, windowId: winA.windowId },
            recording: { active: false, supported },
            pip: { supported, visible: false },
          };
        },
      };
    }
    if (url === '/api/recording/start') {
      calls.push({ url, body: JSON.parse(options.body || '{}') });
      return new Promise((resolve) => {
        startResolver = resolve;
      });
    }
    if (url === '/api/recording/stop') {
      calls.push({ url, body: JSON.parse(options.body || '{}') });
      return {
        ok: stopResponse.ok !== false,
        status: stopResponse.ok !== false ? 200 : 500,
        async json() {
          return stopResponse;
        },
      };
    }
    if (url === '/api/recording/reveal') {
      calls.push({ url, body: JSON.parse(options.body || '{}') });
      return {
        ok: revealResponse.ok !== false,
        status: revealResponse.ok !== false ? 200 : 403,
        async json() {
          return revealResponse;
        },
      };
    }
    return { ok: true, status: 304, headers: new Headers() };
  };

  // Part A: Non-macOS disables #btn-record cleanly
  const nonMac = createSection3AppHarness({
    mode: 'auxpane',
    platform: 'linux',
    withEventSource: false,
    fetchHandler: makeFetch({ supported: false }),
  });
  await flushMicrotasks();
  await flushMicrotasks();
  const nonMacBtn = nonMac.doc.getElementById('btn-record');
  assert.equal(nonMacBtn.disabled, true);
  assert.equal(nonMacBtn.classList.contains('is-disabled'), true);
  assert.match(nonMacBtn.title, /macOS/i);
  nonMacBtn.click();
  assert.equal(calls.length, 0);
  nonMac.sandbox.dispatchWindowEvent('beforeunload');

  // Part A2: macOS with NO selected window & NO agentTarget refuses to record state.windows[0]
  const macNoSel = createSection3AppHarness({
    mode: 'auxpane',
    platform: 'darwin',
    withEventSource: false,
    fetchHandler: async (url, options = {}) => {
      if (url.startsWith('/api/settings')) {
        return { ok: true, status: 200, async json() { return { ok: true, settings: { language: 'en', autoFollow: false } }; } };
      }
      if (url.startsWith('/api/state')) {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              ok: true,
              status: 'ready',
              windows: [winA],
              displays: [],
              sessions: [],
              recommendedTarget: null,
              recording: { active: false, supported: true },
              pip: { supported: true, visible: false, activeTarget: null },
            };
          },
        };
      }
      return makeFetch({ supported: true })(url, options);
    },
  });
  await flushMicrotasks();
  await flushMicrotasks();
  macNoSel.doc.getElementById('btn-record').click();
  assert.equal(calls.length, 0, 'Must not fall back to state.windows[0] when no window is selected');
  assert.equal(macNoSel.doc.getElementById('toast').classList.contains('error'), true);
  assert.match(macNoSel.doc.getElementById('toast').textContent, /No window selected/i);
  macNoSel.sandbox.dispatchWindowEvent('beforeunload');

  // Part B: macOS start (with busy guard) -> live MM:SS tick -> stop -> Reveal in Finder toast
  const mac = createSection3AppHarness({
    mode: 'auxpane',
    platform: 'darwin',
    withEventSource: false,
    fetchHandler: makeFetch({ supported: true }),
  });
  await flushMicrotasks();
  await flushMicrotasks();

  const recBtn = mac.doc.getElementById('btn-record');
  const recBadge = mac.doc.getElementById('rec-duration-badge');
  assert.equal(recBtn.disabled, false);

  recBtn.click();
  assert.equal(recBtn.disabled, true, 'busy lock disables button while start is in-flight');
  assert.equal(recBtn.classList.contains('is-busy'), true);
  recBtn.click(); // duplicate click blocked
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    url: '/api/recording/start',
    body: { pid: 101, windowId: 1001, appName: 'Notes' },
  });

  startResolver({
    ok: true,
    status: 200,
    async json() {
      return {
        ok: true,
        recording: { active: true, supported: true, startedAt: mac.timers.now() },
      };
    },
  });
  await flushMicrotasks();
  await flushMicrotasks();

  assert.equal(recBtn.disabled, false);
  assert.equal(recBtn.classList.contains('is-recording'), true);
  assert.equal(recBadge.classList.contains('hidden'), false);
  assert.equal(recBadge.textContent, '00:00');

  await mac.timers.advance(3000);
  assert.equal(recBadge.textContent, '00:03');

  // Stop recording -> shows Toast with clickable Reveal in Finder action button
  recBtn.click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(calls[1].url, '/api/recording/stop');
  assert.equal(recBtn.classList.contains('is-recording'), false);
  assert.equal(recBadge.classList.contains('hidden'), true);

  const toast = mac.doc.getElementById('toast');
  assert.equal(toast.classList.contains('hidden'), false);
  assert.equal(toast.classList.contains('has-action'), true);
  const revealBtn = toast.querySelector('.toast-action-btn');
  assert.ok(revealBtn, 'Stop toast must include clickable Reveal in Finder button');
  revealBtn.click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.deepEqual(calls[2], {
    url: '/api/recording/reveal',
    body: { path: '/mock/Movies/AGY Computer Use/Notes-20261204-120000.mp4' },
  });

  // Fail-closed error toast on failed start
  recBtn.click();
  startResolver({
    ok: false,
    status: 500,
    async json() {
      return { ok: false, error: 'HELPER_EXITED' };
    },
  });
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(toast.classList.contains('error'), true);
  assert.match(toast.textContent, /HELPER_EXITED/);

  mac.sandbox.dispatchWindowEvent('beforeunload');
  assert.equal(mac.timers.activeTimerCount(), 0);
});

test('#9 Audit timeline renders enriched badges, preserves DOM identity across updates, shows lazy filmstrip, and exports run_steps/run_script', async () => {
  const exportRequests = [];
  let exportMode = 'ok';
  let clipboardShouldFail = false;

  let activities = [
    {
      id: 'e1',
      tool: 'click',
      app: 'Notes',
      phase: 'finish',
      ended: true,
      isError: true,
      errorCode: 'TIMEOUT',
      foreground: true,
      durationMs: 120,
      thumbnailId: 'thumb-1',
      pid: 101,
      windowId: 1001,
      ts: 2_000_000,
    },
    {
      id: 'e2',
      tool: 'clipboard_read',
      app: 'Notes',
      phase: 'finish',
      ended: true,
      durationMs: 12,
      ts: 1_999_000,
    },
    {
      id: 'e3',
      tool: 'kill_app',
      app: 'Calc',
      phase: 'finish',
      ended: true,
      durationMs: 45,
      ts: 1_998_000,
    },
  ];

  const fetchHandler = async (url) => {
    if (url.startsWith('/api/settings')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return { ok: true, settings: { language: 'en', autoFollow: true } };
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
            windows: [{ pid: 101, windowId: 1001, appName: 'Notes', title: 'Doc', bounds: { x: 0, y: 0, width: 800, height: 400 } }],
            displays: [],
            sessions: [],
            recentActivity: activities,
            pip: { supported: true, visible: false },
          };
        },
      };
    }
    if (url.startsWith('/api/activity/export')) {
      exportRequests.push(url);
      if (exportMode === 'empty') {
        return {
          ok: true,
          status: 200,
          async json() {
            return { ok: true, format: 'run_steps', stepCount: 0, content: '{"steps":[]}', filename: 'steps.json' };
          },
        };
      }
      if (exportMode === 'error') {
        return {
          ok: false,
          status: 500,
          async json() {
            return { ok: false, error: 'EXPORT_BOOM' };
          },
        };
      }
      const isScript = url.includes('format=cua_script') || url.includes('format=run_script');
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            ok: true,
            format: isScript ? 'cua_script' : 'run_steps',
            stepCount: 3,
            content: isScript ? 'await cua.call("click", { x: 1, y: 2 });' : '{"steps":[{"tool":"click"}]}',
            filename: isScript ? 'agy-cua-script.js' : 'agy-steps.json',
          };
        },
      };
    }
    return { ok: true, status: 304, headers: new Headers() };
  };

  const aux = createSection3AppHarness({
    mode: 'auxpane',
    search: '?conversationId=conv-9',
    withEventSource: true,
    fetchHandler,
    clipboardWriteText: async (txt) => {
      if (clipboardShouldFail) throw new Error('denied');
      aux.copiedTexts.push(txt);
    },
  });
  await flushMicrotasks();
  await flushMicrotasks();

  // Open timeline accordion
  aux.doc.getElementById('activity-head').click();
  const list = aux.doc.getElementById('activity-list');
  const rows = list.querySelectorAll('.activity-row');
  assert.equal(rows.length, 3);

  // Badges: error + errorCode, foreground, clipboard, kill_app
  assert.ok(rows[0].querySelector('.badge-err'));
  assert.match(rows[0].querySelector('.badge-err').textContent, /TIMEOUT/);
  assert.ok(rows[0].querySelector('.badge-fg'));
  assert.ok(rows[1].querySelector('.badge-clip'));
  assert.ok(rows[2].querySelector('.badge-kill'));

  // DOM stability: SSE update modifying durationMs + prepending new item preserves existing row DOM references!
  const rowE1Ref = rows[0];
  const rowE2Ref = rows[1];
  aux.esInstances[0].emit('activity', {
    entry: { ...activities[0], durationMs: 250 },
  });
  assert.equal(list.querySelectorAll('.activity-row')[0], rowE1Ref, 'in-place update must keep exact DOM node');
  assert.match(rowE1Ref.querySelector('.activity-meta').textContent, /250ms/);

  aux.esInstances[0].emit('activity', {
    entry: { id: 'e0', tool: 'click', app: 'Notes', phase: 'start', ts: aux.timers.now() },
  });
  const rowsAfterPrepend = list.querySelectorAll('.activity-row');
  assert.equal(rowsAfterPrepend.length, 4);
  assert.equal(rowsAfterPrepend[1], rowE1Ref, 'prepending new step must keep existing row DOM nodes intact');
  assert.equal(rowsAfterPrepend[2], rowE2Ref);

  // Filmstrip renders lazy thumbnail with auth token & click opens preview + focuses row
  const filmstrip = aux.doc.getElementById('activity-filmstrip');
  assert.equal(filmstrip.classList.contains('hidden'), false);
  const thumbs = filmstrip.querySelectorAll('.filmstrip-item');
  assert.equal(thumbs.length, 1);
  const thumbImg = thumbs[0].querySelector('img');
  assert.equal(thumbImg.getAttribute('loading'), 'lazy');
  assert.equal(thumbImg.src, '/api/activity/thumbnail?id=thumb-1&token=admin-tok');

  thumbs[0].click();
  assert.equal(aux.doc.getElementById('filmstrip-preview').classList.contains('hidden'), false);
  assert.equal(rowE1Ref.classList.contains('focused'), true);

  // One-click export: run_steps copies to clipboard
  aux.doc.getElementById('btn-export-steps').click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(exportRequests[0], '/api/activity/export?format=run_steps&conversationId=conv-9');
  assert.equal(aux.copiedTexts[0], '{"steps":[{"tool":"click"}]}');

  // One-click export: cua_script falls back to Blob download when clipboard fails & reports download (not "Copied")
  clipboardShouldFail = true;
  aux.doc.getElementById('btn-export-script').click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(exportRequests[1], '/api/activity/export?format=cua_script&conversationId=conv-9');
  assert.equal(aux.downloadedBlobs.length, 1);
  assert.match(aux.doc.getElementById('toast').textContent, /Downloaded agy-cua-script\.js/i);
  assert.doesNotMatch(aux.doc.getElementById('toast').textContent, /Copied/i);

  // Empty export state
  exportMode = 'empty';
  aux.doc.getElementById('btn-export-steps').click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(aux.doc.getElementById('toast').classList.contains('error'), false);

  // Error export state
  exportMode = 'error';
  aux.doc.getElementById('btn-export-steps').click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(aux.doc.getElementById('toast').classList.contains('error'), true);
  assert.match(aux.doc.getElementById('toast').textContent, /EXPORT_BOOM/);

  aux.sandbox.dispatchWindowEvent('beforeunload');
  assert.equal(aux.timers.activeTimerCount(), 0);
});

test('#10 Semantic X-Ray AX Picker maps coordinates via viewport.getTransform() + computeContainRect, sorts smallest on top, copies prompt, and clears on off/switch/close', async () => {
  const elementCalls = [];
  let elementsMode = 'normal';
  let pendingResolve = null;

  const winA = { pid: 101, windowId: 1001, appName: 'Notes', title: 'Draft', bounds: { x: 100, y: 50, width: 1600, height: 800 } };
  const winB = { pid: 202, windowId: 2002, appName: 'Finder', title: 'Home', bounds: { x: 0, y: 0, width: 800, height: 400 } };

  const fetchHandler = async (url) => {
    if (url.startsWith('/api/settings')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return { ok: true, settings: { language: 'en', autoFollow: true } };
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
            pip: { supported: true, visible: false },
          };
        },
      };
    }
    if (url.startsWith('/api/window/elements')) {
      elementCalls.push(url);
      if (elementsMode === 'pending') {
        return new Promise((resolve) => {
          pendingResolve = resolve;
        });
      }
      if (elementsMode === 'empty') {
        return {
          ok: true,
          status: 200,
          async json() {
            return { ok: true, pid: 101, windowId: 1001, windowBounds: winA.bounds, elements: [] };
          },
        };
      }
      if (elementsMode === 'error') {
        return {
          ok: false,
          status: 500,
          async json() {
            return { ok: false, error: 'AX_UNAVAILABLE' };
          },
        };
      }
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            ok: true,
            pid: 101,
            windowId: 1001,
            windowBounds: winA.bounds,
            elements: [
              // Outer AXWindow root (should be skipped because children exist)
              { role: 'AXWindow', name: 'Draft', rx: 0, ry: 0, rw: 1, rh: 1 },
              // Small button (should be placed ON TOP with higher zIndex than AXGroup)
              { role: 'AXButton', name: 'Save "Draft"', rx: 0.25, ry: 0.5, rw: 0.1, rh: 0.2 },
              // Large container group
              { role: 'AXGroup', name: 'Toolbar', rx: 0, ry: 0, rw: 1, rh: 0.8 },
            ],
          };
        },
      };
    }
    return { ok: true, status: 304, headers: new Headers() };
  };

  let xrayClipboardFail = false;
  const aux = createSection3AppHarness({
    mode: 'auxpane',
    withEventSource: false,
    fetchHandler,
    clipboardWriteText: async (txt) => {
      if (xrayClipboardFail) throw new Error('clipboard denied');
      aux.copiedTexts.push(txt);
    },
  });
  await flushMicrotasks();
  await flushMicrotasks();

  // Open Lightbox on winA (1600x800 aspect 2:1 inside 400x300 viewport -> letterboxed contain rect: left=0, top=50, width=400, height=200)
  aux.lbViewport._rect = { left: 0, top: 0, width: 400, height: 300 };
  aux.stageWrap.click();

  const toggleBtn = aux.doc.getElementById('lb-xray-toggle');
  const refreshBtn = aux.doc.getElementById('lb-xray-refresh');
  const xrayLayer = aux.doc.getElementById('lb-xray-layer');
  assert.equal(xrayLayer.classList.contains('hidden'), true);

  // Loading state while request is pending
  elementsMode = 'pending';
  toggleBtn.click();
  assert.equal(toggleBtn.classList.contains('active'), true);
  assert.equal(xrayLayer.classList.contains('hidden'), false);
  assert.equal(refreshBtn.classList.contains('hidden'), false);
  assert.ok(xrayLayer.querySelector('.xray-status'));
  assert.equal(elementCalls[0], '/api/window/elements?pid=101&window_id=1001&force=0');

  // Resolve with elements (AXWindow filtered, AXButton sorted on top of AXGroup)
  pendingResolve({
    ok: true,
    status: 200,
    async json() {
      return {
        ok: true,
        pid: 101,
        windowId: 1001,
        windowBounds: winA.bounds,
        elements: [
          { role: 'AXWindow', name: 'Draft', rx: 0, ry: 0, rw: 1, rh: 1 },
          { role: 'AXButton', name: 'Save "Draft"', rx: 0.25, ry: 0.5, rw: 0.1, rh: 0.2 },
          { role: 'AXGroup', name: 'Toolbar', rx: 0, ry: 0, rw: 1, rh: 0.8 },
        ],
      };
    },
  });
  await flushMicrotasks();
  await flushMicrotasks();

  const boxes = xrayLayer.querySelectorAll('.xray-box');
  assert.equal(boxes.length, 2, 'AXWindow root skipped when child elements exist');
  assert.equal(boxes[0].dataset.role, 'AXGroup');
  assert.equal(boxes[1].dataset.role, 'AXButton');
  assert.ok(Number(boxes[1].style.zIndex) > Number(boxes[0].style.zIndex), 'Smallest element sits on top');

  // At zoom=1, pan=0 inside 400x300 (contain 400x200 @ y=50):
  // AXButton (rx=0.25, ry=0.5, rw=0.1, rh=0.2) -> left=100px, top=150px, width=40px, height=40px
  const btnBox = boxes[1];
  assert.equal(btnBox.style.left, '100px');
  assert.equal(btnBox.style.top, '150px');
  assert.equal(btnBox.style.width, '40px');
  assert.equal(btnBox.style.height, '40px');

  // Zoom in (1.25x around viewport center 200,150) via viewport.js -> onRender repositions X-Ray boxes automatically!
  // drawW=500, drawH=250, originX=-50, originY=25 -> left = -50 + 0.25*500 = 75px, top = 25 + 0.5*250 = 150px, width=50px, height=50px
  aux.doc.getElementById('lb-zoom-in').click();
  assert.equal(btnBox.style.left, '75px');
  assert.equal(btnBox.style.top, '150px');
  assert.equal(btnBox.style.width, '50px');
  assert.equal(btnBox.style.height, '50px');

  // Drag pan (+30, -15) while zoomed in -> left=105px, top=135px
  aux.lbViewport.dispatchEvent('pointerdown', { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
  aux.lbViewport.dispatchEvent('pointermove', { button: 0, clientX: 130, clientY: 85, pointerId: 1 });
  aux.lbViewport.dispatchEvent('pointerup', { button: 0, clientX: 130, clientY: 85, pointerId: 1 });
  assert.equal(btnBox.style.left, '105px');
  assert.equal(btnBox.style.top, '135px');

  // Hover shows tooltip badge `role · name`
  btnBox.dispatchEvent('mouseenter');
  const tip = xrayLayer.querySelector('.xray-tooltip');
  assert.equal(tip.classList.contains('hidden'), false);
  assert.equal(tip.textContent, 'AXButton · Save "Draft"');
  btnBox.dispatchEvent('mouseleave');
  assert.equal(tip.classList.contains('hidden'), true);

  // Click copies exact escaped semantic prompt, flashes .copied, shows Toast
  btnBox.click();
  await flushMicrotasks();
  assert.equal(
    aux.copiedTexts[0],
    'Click AXButton "Save \\"Draft\\"" (pid=101, window_id=1001, role="AXButton", name="Save \\"Draft\\"")',
  );
  assert.equal(btnBox.classList.contains('copied'), true);
  assert.equal(aux.doc.getElementById('toast').classList.contains('hidden'), false);
  assert.equal(aux.doc.getElementById('toast').classList.contains('error'), false);

  // When clipboard copy fails -> does NOT flash .copied and shows error toast (no silent swallow)
  await aux.timers.advance(800);
  assert.equal(btnBox.classList.contains('copied'), false);
  xrayClipboardFail = true;
  btnBox.click();
  await flushMicrotasks();
  assert.equal(btnBox.classList.contains('copied'), false);
  assert.equal(aux.doc.getElementById('toast').classList.contains('error'), true);
  assert.match(aux.doc.getElementById('toast').textContent, /Copy failed/i);
  xrayClipboardFail = false;

  // Refresh button fetches with force=1 -> empty state
  elementsMode = 'empty';
  refreshBtn.click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(elementCalls[1], '/api/window/elements?pid=101&window_id=1001&force=1');
  assert.equal(xrayLayer.querySelectorAll('.xray-box').length, 0);
  assert.ok(xrayLayer.querySelector('.xray-status'));

  // Error state shows error status & error toast
  elementsMode = 'error';
  refreshBtn.click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.ok(xrayLayer.querySelector('.xray-status.error'));
  assert.equal(aux.doc.getElementById('toast').classList.contains('error'), true);
  assert.match(aux.doc.getElementById('toast').textContent, /AX_UNAVAILABLE/);

  // Toggle OFF clears immediately
  toggleBtn.click();
  assert.equal(toggleBtn.classList.contains('active'), false);
  assert.equal(xrayLayer.classList.contains('hidden'), true);
  assert.equal(xrayLayer.children.length, 0);

  // Toggle ON again, then close Lightbox -> clears immediately
  elementsMode = 'normal';
  toggleBtn.click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(xrayLayer.querySelectorAll('.xray-box').length, 2);

  aux.doc.getElementById('lb-close').click();
  assert.equal(toggleBtn.classList.contains('active'), false);
  assert.equal(xrayLayer.classList.contains('hidden'), true);
  assert.equal(xrayLayer.children.length, 0);

  // Reopen Lightbox, enable X-Ray, then switch window -> clears immediately
  aux.stageWrap.click();
  toggleBtn.click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(xrayLayer.querySelectorAll('.xray-box').length, 2);

  const winRows = aux.doc.getElementById('window-list').querySelectorAll('.window-row');
  winRows[1].click(); // switch to winB
  assert.equal(toggleBtn.classList.contains('active'), false);
  assert.equal(xrayLayer.classList.contains('hidden'), true);
  assert.equal(xrayLayer.children.length, 0);

  aux.sandbox.dispatchWindowEvent('beforeunload');
  assert.equal(aux.timers.activeTimerCount(), 0);
});

test('P1-3/P1-4/P2-4 Hardening: first-action SSE cursor fallback, host context sync, paused SSE reconnect, async rec error dedup, X-Ray unlabeled + drag-pan, and res.json guards', async () => {
  const winA = {
    pid: 101,
    windowId: 1001,
    appName: 'Notes',
    title: 'Draft',
    bounds: { x: 100, y: 50, width: 1600, height: 800 },
  };
  const postedToParent = [];
  const stateUrls = [];
  const hostContextPosts = [];
  let frameRequests = 0;

  const fetchHandler = async (url, opts = {}) => {
    if (url.startsWith('/api/settings')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return { ok: true, settings: { language: 'en', pipVirtualCursor: true, autoFollow: true } };
        },
      };
    }
    if (url.startsWith('/api/state')) {
      stateUrls.push(url);
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            ok: true,
            status: 'ready',
            windows: [winA],
            displays: [],
            sessions: [],
            recommendedTarget: { pid: winA.pid, windowId: winA.windowId },
            recording: { active: false, supported: true },
            // Note: NO activeTarget yet (simulating first live action before pip SSE arrives!)
            pip: { supported: true, visible: false, virtualCursorEnabled: true, activeTarget: null },
          };
        },
      };
    }
    if (url === '/api/host/context') {
      hostContextPosts.push(JSON.parse(opts.body || '{}'));
      return { ok: true, status: 200, async json() { return { ok: true }; } };
    }
    if (url.startsWith('/api/window/elements')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            ok: true,
            pid: 101,
            windowId: 1001,
            windowBounds: winA.bounds,
            elements: [
              // Unlabeled control with element index & center coordinates
              { role: 'AXTextField', name: '', index: 12, cx: 420, cy: 310, rx: 0.2, ry: 0.3, rw: 0.15, rh: 0.1 },
            ],
          };
        },
      };
    }
    if (url === '/api/pip/toggle') {
      // Simulate non-JSON 502 gateway response where res.json() rejects
      return {
        ok: false,
        status: 502,
        async json() {
          throw new SyntaxError('Unexpected token <');
        },
      };
    }
    if (url.startsWith('/api/frame')) {
      frameRequests += 1;
      return { ok: true, status: 304, headers: new Headers() };
    }
    return { ok: true, status: 200, async json() { return { ok: true }; } };
  };

  const aux = createSection3AppHarness({
    mode: 'auxpane',
    search: '?conversationId=conv-1',
    withEventSource: true,
    fetchHandler,
    parentPostMessage: (msg) => postedToParent.push(msg),
  });
  await flushMicrotasks();
  await flushMicrotasks();

  // 1. P1-4: Aux Pane boot inside iframe posts agy-cu-request-host-context + agy-cu-request-theme to parent
  assert.deepEqual(postedToParent.map((m) => ({ ...m })), [
    { type: 'agy-cu-request-host-context' },
    { type: 'agy-cu-request-theme' },
  ]);
  assert.equal(aux.esInstances.length, 1);
  assert.equal(aux.esInstances[0].url, '/api/events?token=admin-tok&conversationId=conv-1');

  // 2. P1-4: Receiving agy-cu-host-context updates conversation scope, reconnects SSE, posts /api/host/context, and forces pollState
  const pollsBeforeSwitch = stateUrls.length;
  aux.sandbox.dispatchWindowEvent('message', {
    source: aux.sandbox.parent,
    data: { type: 'agy-cu-host-context', conversationId: 'conv-2' },
  });
  await flushMicrotasks();
  await flushMicrotasks();
  assert.deepEqual(hostContextPosts, [{ conversationId: 'conv-2' }]);
  assert.equal(aux.esInstances.length, 2, 'SSE must reconnect with updated conversationId');
  assert.equal(aux.esInstances[0].closed, true);
  assert.equal(aux.esInstances[1].url, '/api/events?token=admin-tok&conversationId=conv-2');
  assert.ok(stateUrls.length > pollsBeforeSwitch, 'pollState must trigger after host context switch');
  assert.equal(stateUrls.at(-1), '/api/state?force=1&conversationId=conv-2');

  const es = aux.esInstances[1];
  es.emit('open');

  // 3. P1-3: First live action SSE cursor arrives BEFORE state.agentTarget is populated
  // Open inline preview by clicking winA row (state.agentTarget is still null!)
  aux.doc.getElementById('window-list').querySelector('.window-row').click();
  const stagePtr = aux.doc.getElementById('stage-cursor-layer').querySelector('.vcursor-pointer');

  // Foreign PID cursor must still be ignored
  es.emit('cursor', {
    pid: 999,
    windowId: 9999,
    cursor: { seq: 1, nx: 0.1, ny: 0.1, action: 'click', sourceWidth: 1600, sourceHeight: 800, ts: aux.timers.now() },
  });
  assert.equal(stagePtr.classList.contains('visible'), false, 'foreign cursor must stay hidden when agentTarget is null');

  // Matching selected window cursor MUST render immediately without waiting for pip/state poll!
  es.emit('cursor', {
    pid: 101,
    windowId: 1001,
    cursor: { seq: 2, nx: 0.5, ny: 0.5, action: 'click', sourceWidth: 1600, sourceHeight: 800, ts: aux.timers.now() },
  });
  assert.equal(stagePtr.classList.contains('visible'), true, 'first-action cursor matching selected window must render immediately');

  // 4. P2-4: Async SSE recording error surfaces .toast.error and deduplicates identical repeats
  const toast = aux.doc.getElementById('toast');
  es.emit('recording', { active: false, startedAt: 5000, error: 'SCSTREAM_FAILED' });
  assert.equal(toast.classList.contains('hidden'), false);
  assert.equal(toast.classList.contains('error'), true);
  assert.match(toast.textContent, /SCSTREAM_FAILED/);

  // Hide toast and re-emit identical error -> deduplicated!
  toast.classList.add('hidden');
  toast.classList.remove('error');
  es.emit('recording', { active: false, startedAt: 5000, error: 'SCSTREAM_FAILED' });
  assert.equal(toast.classList.contains('hidden'), true, 'identical async recording error must be deduplicated');

  // New error surfaces again
  es.emit('recording', { active: false, startedAt: 6000, error: 'DISK_FULL' });
  assert.equal(toast.classList.contains('hidden'), false);
  assert.equal(toast.classList.contains('error'), true);
  assert.match(toast.textContent, /DISK_FULL/);

  // 5. P2-4: visibilitychange while paused STILL reconnects SSE, without resuming frame polling
  aux.doc.getElementById('btn-pause').click();
  aux.doc.hidden = true;
  es.emit('error');
  assert.equal(es.closed, true);
  const esCountWhileHidden = aux.esInstances.length;
  const framesBeforeWake = frameRequests;
  aux.doc.hidden = false;
  aux.doc.dispatchEvent('visibilitychange');
  assert.equal(aux.esInstances.length, esCountWhileHidden + 1, 'SSE must reconnect on visibilitychange even while paused');
  await aux.timers.advance(200);
  assert.equal(frameRequests, framesBeforeWake, 'frame polling must remain paused after visibilitychange');

  // 6. P2-4: X-Ray unlabeled fallback prompt + drag-pan vs clean click (< 5px) disambiguation
  aux.lbViewport._rect = { left: 0, top: 0, width: 400, height: 300 };
  aux.stageWrap.click(); // open lightbox
  aux.doc.getElementById('lb-zoom-in').click(); // zoom > 100%
  aux.doc.getElementById('lb-xray-toggle').click();
  await flushMicrotasks();
  await flushMicrotasks();

  const xrayBox = aux.doc.getElementById('lb-xray-layer').querySelector('.xray-box');
  assert.ok(xrayBox);

  // Dragging over .xray-box: pointerdown MUST NOT stopPropagation, and >=5px move suppresses click-to-copy
  const pdDrag = xrayBox.dispatchEvent('pointerdown', { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
  assert.equal(pdDrag.stopped, false, 'pointerdown on .xray-box must not call stopPropagation so drag-pan works');
  aux.lbViewport.dispatchEvent('pointermove', { button: 0, clientX: 118, clientY: 100, pointerId: 1 });
  aux.lbViewport.dispatchEvent('pointerup', { button: 0, clientX: 118, clientY: 100, pointerId: 1 });
  xrayBox.dispatchEvent('click', { clientX: 118, clientY: 100 });
  await flushMicrotasks();
  assert.equal(aux.copiedTexts.length, 0, 'drag >= 5px over X-Ray box must not trigger click-to-copy');

  // Clean click (< 5px movement) at zoom > 1 copies directly on lbViewport pointerup (Chromium 136+ pointer-capture spec, even with NO box click event!)
  xrayBox.dispatchEvent('pointerdown', { button: 0, clientX: 100, clientY: 100, pointerId: 2 });
  aux.lbViewport.dispatchEvent('pointermove', { button: 0, clientX: 102, clientY: 102, pointerId: 2 });
  aux.lbViewport.dispatchEvent('pointerup', { button: 0, clientX: 102, clientY: 102, pointerId: 2 });
  await flushMicrotasks();
  assert.equal(aux.copiedTexts.length, 1, 'clean click at zoom > 1 must copy on lbViewport pointerup without needing box click');
  assert.match(aux.copiedTexts[0], /Click AXTextField \[index=12\] at \(420, 310\)/);
  assert.match(aux.copiedTexts[0], /pid=101, window_id=1001, role="AXTextField"/);
  assert.doesNotMatch(aux.copiedTexts[0], /name=""/);

  // Trailing synthetic/non-captured click right after pointerup must NOT double-copy
  xrayBox.dispatchEvent('click', { clientX: 102, clientY: 102, detail: 1 });
  await flushMicrotasks();
  assert.equal(aux.copiedTexts.length, 1, 'trailing click after pointerup must not double-copy');

  // Keyboard activation (detail === 0) on focused .xray-box still copies cleanly
  xrayBox.dispatchEvent('click', { detail: 0 });
  await flushMicrotasks();
  assert.equal(aux.copiedTexts.length, 2, 'keyboard activation (detail=0) must still copy');

  // 7. P2-4: Unguarded res.json() non-JSON 502 error surfaces .toast.error cleanly
  aux.doc.getElementById('btn-pip-toggle').click();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(toast.classList.contains('error'), true);
  assert.match(toast.textContent, /PiP error/);

  aux.sandbox.dispatchWindowEvent('beforeunload');
  assert.equal(aux.timers.activeTimerCount(), 0);

  // 8. P1-3 in /viewer mode: first-action cursor renders immediately before agentTarget arrives
  const viewer = createSection3AppHarness({
    mode: 'viewer',
    withEventSource: true,
    fetchHandler,
  });
  await flushMicrotasks();
  await flushMicrotasks();
  const viewerPtr = viewer.doc.getElementById('lb-cursor-layer').querySelector('.vcursor-pointer');
  viewer.esInstances[0].emit('cursor', {
    pid: 101,
    windowId: 1001,
    cursor: { seq: 1, nx: 0.5, ny: 0.5, action: 'click', sourceWidth: 1600, sourceHeight: 800, ts: viewer.timers.now() },
  });
  assert.equal(viewerPtr.classList.contains('visible'), true, '/viewer must render first-action cursor before agentTarget arrives');
  viewer.sandbox.dispatchWindowEvent('beforeunload');
  assert.equal(viewer.timers.activeTimerCount(), 0);
});

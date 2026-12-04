import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { createLivePaneServer } from '../src/sidecar/server.mjs';
import { MAX_PLUGIN_SSE_CLIENTS } from '../src/sidecar/events.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, '..');
const UI_DIR = join(REPO_ROOT, 'src', 'sidecar', 'ui');

function createMockBridge() {
  return {
    getStatus: () => ({ binaryFound: true, binaryPath: '/usr/local/bin/cua-driver', connected: true }),
    callTool: async (name) => {
      if (name === 'list_windows') return { windows: [] };
      if (name === 'list_apps') return { apps: [] };
      if (name === 'get_screen_size') return { displays: [] };
      if (name === 'check_permissions') return { accessibility: true, screen_recording: true };
      return {};
    },
    listDaemonSessions: async () => [],
    runCli: async () => ({ ok: true, stdout: '0.73.0', stderr: '' }),
    destroy: async () => {},
  };
}

async function readAllSseEvents(res, timeoutMs = 1500) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  const events = [];
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const remaining = Math.max(20, deadline - Date.now());
    const chunk = await Promise.race([
      reader.read(),
      new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), remaining)),
    ]);
    if (chunk.timeout || chunk.done) break;
    buf += decoder.decode(chunk.value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n\n')) !== -1) {
      const raw = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      let event = 'message';
      const dataLines = [];
      for (const line of raw.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
      }
      if (dataLines.length > 0) {
        let data = dataLines.join('\n');
        try {
          data = JSON.parse(data);
        } catch {}
        events.push({ event, data });
      }
    }
  }
  try {
    await reader.cancel();
  } catch {}
  return events;
}

test('v0.3.27 server enforces plugin:// SSE pool cap (default 2) with same-conv replacement & FIFO eviction without starving /settings', async () => {
  assert.equal(MAX_PLUGIN_SSE_CLIENTS, 2);
  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm-v27',
    viewerToken: 'vwr-v27',
    bridge: createMockBridge(),
    disableHostPreload: true,
    sseHeartbeatMs: 60_000,
  });

  const controllers = [];
  const openSse = (qs = '', extraHeaders = {}) => {
    const ac = new AbortController();
    controllers.push(ac);
    return fetch(`${srv.origin}/api/events${qs}`, {
      headers: { 'X-Sidecar-Token': 'adm-v27', ...extraHeaders },
      signal: ac.signal,
    });
  };

  try {
    // 1. Open 1 http (non-plugin, e.g. PiP WKWebView) SSE stream — must NOT be evicted by plugin:// churn
    const pipRes = await openSse('');
    assert.equal(pipRes.status, 200);
    assert.equal(srv.eventHub.getClientCount(), 1);
    assert.equal(srv.eventHub.getPluginClientCount(), 0);

    // 2. Open 2 plugin:// SSE streams (conv-1 & conv-2)
    const p1 = await openSse('?conversationId=conv-1&transport=plugin');
    const p2 = await openSse('?conversationId=conv-2&transport=plugin');
    assert.equal(p1.status, 200);
    assert.equal(p2.status, 200);
    assert.equal(srv.eventHub.getPluginClientCount(), 2);
    assert.equal(srv.eventHub.getClientCount(), 3);

    // 3. Same-conversationId reconnect (conv-1) replaces p1 cleanly WITHOUT evicting p2
    const p1Reload = await openSse('?conversationId=conv-1&transport=plugin');
    assert.equal(p1Reload.status, 200);
    const p1Events = await readAllSseEvents(p1);
    assert.equal(
      p1Events.some((e) => e.event === 'superseded' && e.data?.reason === 'replaced'),
      true,
      'previous conv-1 stream must receive superseded(replaced) and close cleanly',
    );
    assert.equal(srv.eventHub.getPluginClientCount(), 2);

    // 4. Open 4 more plugin:// streams (simulating 6+ hidden/switched conversation tabs, including header-based detection)
    const p3 = await openSse('?conversationId=conv-3', { Origin: 'plugin://agy-computer-use--live_pane-12345' });
    assert.equal(p3.status, 200);
    // p2 was oldest plugin stream -> FIFO evicted
    const p2Events = await readAllSseEvents(p2);
    assert.equal(
      p2Events.some((e) => e.event === 'superseded' && e.data?.reason === 'plugin_pool_cap'),
      true,
      'oldest plugin stream must be FIFO-evicted with superseded(plugin_pool_cap)',
    );

    const p4 = await openSse('?conversationId=conv-4', { Referer: 'plugin://agy-computer-use--live_pane-12345/' });
    const p5 = await openSse('?conversationId=conv-5&transport=plugin');
    const p6 = await openSse('?conversationId=conv-6&transport=plugin');
    assert.equal(p4.status, 200);
    assert.equal(p5.status, 200);
    assert.equal(p6.status, 200);

    // Strictly capped at 2 plugin streams + 1 PiP http stream = 3 total!
    assert.equal(srv.eventHub.getPluginClientCount(), 2);
    assert.equal(srv.eventHub.getClientCount(), 3);

    // 5. /settings and /api/diagnostics remain instantly responsive and report sse counts
    const settingsRes = await fetch(`${srv.origin}/settings?token=adm-v27`);
    assert.equal(settingsRes.status, 200);
    const diagRes = await fetch(`${srv.origin}/api/diagnostics?token=adm-v27`);
    assert.equal(diagRes.status, 200);
    const diag = await diagRes.json();
    assert.deepEqual(diag.sse, { total: 3, plugin: 2 });
  } finally {
    await srv.close();
    for (const ac of controllers) ac.abort();
  }
  assert.equal(srv.eventHub.getClientCount(), 0);
  assert.equal(srv.eventHub.getPluginClientCount(), 0);
});

function bootPluginAuxSandbox({ initialWidth = 0, initialHeight = 0 } = {}) {
  const esInstances = [];
  const timers = [];
  let nextTid = 1;
  let now = 10_000;
  let resizeObserverCb = null;

  const winListeners = new Map();
  const docListeners = new Map();
  const elements = new Map();

  const makeEl = (id) => {
    const classSet = new Set();
    const el = {
      id,
      value: '',
      textContent: '',
      innerHTML: '',
      title: '',
      disabled: false,
      checked: false,
      options: [],
      dataset: {},
      style: { setProperty() {}, removeProperty() {} },
      classList: {
        add: (...n) => n.forEach((x) => x && classSet.add(x)),
        remove: (...n) => n.forEach((x) => classSet.delete(x)),
        toggle: (n, f) => (f === undefined ? (classSet.has(n) ? classSet.delete(n) : classSet.add(n)) : f ? classSet.add(n) : classSet.delete(n)),
        contains: (n) => classSet.has(n),
      },
      addEventListener() {},
      removeEventListener() {},
      querySelector: () => null,
      querySelectorAll: () => [],
      append() {},
      appendChild() {},
      replaceChildren() {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 320, height: 240 }),
      setAttribute() {},
      removeAttribute() {},
    };
    elements.set(id, el);
    return el;
  };

  class FakeEventSource {
    constructor(url) {
      this.url = url;
      this.closed = false;
      this.listeners = new Map();
      esInstances.push(this);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    emit(type, payload) {
      const fns = this.listeners.get(type);
      if (!fns) return;
      const ev = payload === undefined ? {} : { data: typeof payload === 'string' ? payload : JSON.stringify(payload) };
      for (const fn of [...fns]) fn(ev);
    }
    close() {
      this.closed = true;
    }
  }

  class FakeResizeObserver {
    constructor(cb) {
      resizeObserverCb = cb;
    }
    observe() {}
    disconnect() {
      resizeObserverCb = null;
    }
  }

  const docEl = {
    lang: 'zh-CN',
    clientWidth: initialWidth,
    clientHeight: initialHeight,
    classList: { add() {}, remove() {}, toggle() {} },
    style: { setProperty() {}, removeProperty() {} },
  };

  const doc = {
    hidden: false,
    documentElement: docEl,
    body: makeEl('body'),
    getElementById: (id) => elements.get(id) || makeEl(id),
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => makeEl(tag),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    dispatchEvent(type) {
      for (const fn of [...(docListeners.get(type) || [])]) fn({});
    },
  };

  const sandbox = {
    console,
    Date: { now: () => now },
    URL,
    URLSearchParams,
    EventSource: FakeEventSource,
    ResizeObserver: FakeResizeObserver,
    document: doc,
    innerWidth: initialWidth,
    innerHeight: initialHeight,
    location: {
      protocol: 'plugin:',
      href: 'plugin://agy-computer-use--live_pane-57853/?token=tok-p&conversationId=conv-p1',
      search: '?token=tok-p&conversationId=conv-p1',
    },
    history: { replaceState() {} },
    navigator: { clipboard: { writeText: async () => {} } },
    parent: { postMessage() {} },
    __AGY_CU_BOOT__: { mode: 'aux', token: 'tok-p', platform: 'darwin', version: '0.3.27' },
    AgyCuViewport: {
      createViewportController: () => ({
        resetZoom() {},
        zoomBy() {},
        destroy() {},
        wireInteractions() {},
        syncLayout() {},
        setFrameSize() {},
        setSourceSize() {},
        getTransform: () => ({ zoom: 1, panX: 0, panY: 0 }),
      }),
    },
    AgyCuShared: {
      readAndScrubToken: (b) => b.token,
      createApiFetch: () => async (path) => {
        if (path.startsWith('/api/settings')) {
          return { ok: true, json: async () => ({ ok: true, settings: { language: 'zh-CN', autoFollow: true } }) };
        }
        return {
          ok: true,
          json: async () => ({
            ok: true,
            windows: [],
            displays: [],
            pip: { supported: true, visible: false },
            recording: { active: false, supported: true },
            recentActivity: [],
          }),
        };
      },
      createHudMeter: () => ({ reset() {}, recordFrame() {}, getText: () => '' }),
      ICONS: {},
    },
    AgyCuI18n: {
      t: (k) => k,
      applyDom() {},
      onChange() {},
      setHostLang() {},
      setLang() {},
    },
    setTimeout(fn, ms = 0) {
      const id = nextTid++;
      timers.push({ id, fn, at: now + Math.max(0, Number(ms) || 0), cleared: false });
      return id;
    },
    clearTimeout(id) {
      const t = timers.find((x) => x.id === id);
      if (t) t.cleared = true;
    },
    requestAnimationFrame: (fn) => fn(),
    cancelAnimationFrame() {},
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchWindow(type) {
      for (const fn of [...(winListeners.get(type) || [])]) fn({});
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  const src = readFileSync(join(UI_DIR, 'app.js'), 'utf8');
  const sharedSrc = readFileSync(join(UI_DIR, 'shared.js'), 'utf8');
  vm.runInNewContext(sharedSrc, sandbox, { filename: 'shared.js' });
  sandbox.AgyCuShared = {
    ...sandbox.AgyCuShared,
    readAndScrubToken: (b) => b.token,
    createApiFetch: () => async (path) => {
      if (path.startsWith('/api/settings')) {
        return { ok: true, json: async () => ({ ok: true, settings: { language: 'zh-CN', autoFollow: true } }) };
      }
      return {
        ok: true,
        json: async () => ({
          ok: true,
          windows: [],
          displays: [],
          pip: { supported: true, visible: false },
          recording: { active: false, supported: true },
          recentActivity: [],
        }),
      };
    },
    createHudMeter: () => ({ reset() {}, recordFrame() {}, getText: () => '' }),
  };
  vm.runInNewContext(src, sandbox, { filename: 'app.js' });

  const flush = async () => {
    for (let i = 0; i < 16; i++) await Promise.resolve();
  };
  const advance = async (ms) => {
    now += ms;
    for (const t of [...timers]) {
      if (!t.cleared && t.at <= now) {
        t.cleared = true;
        t.fn();
      }
    }
    await flush();
  };
  const setSize = (w, h) => {
    sandbox.innerWidth = w;
    sandbox.innerHeight = h;
    docEl.clientWidth = w;
    docEl.clientHeight = h;
    if (resizeObserverCb) resizeObserverCb();
    sandbox.dispatchWindow('resize');
  };

  return { sandbox, doc, esInstances, flush, advance, setSize };
}

test('v0.3.27 app.js on plugin:// skips SSE when 0x0 hidden, passes transport=plugin when visible, closes on hide, and avoids superseded reconnect storms', async () => {
  const aux = bootPluginAuxSandbox({ initialWidth: 0, initialHeight: 0 });
  await aux.flush();

  // 1. Hidden 0x0 Aux Pane iframe MUST open 0 EventSource streams on boot!
  assert.equal(aux.esInstances.length, 0, 'hidden 0x0 plugin:// iframe must not open EventSource on boot');

  // 2. Expanding the pane triggers immediate SSE attach with transport=plugin
  aux.setSize(380, 720);
  await aux.flush();
  assert.equal(aux.esInstances.length, 1);
  assert.equal(aux.esInstances[0].url, '/api/events?token=tok-p&conversationId=conv-p1&transport=plugin');
  assert.equal(aux.esInstances[0].closed, false);

  // 3. Server eviction (event: superseded) closes EventSource WITHOUT reconnect ping-pong
  aux.esInstances[0].emit('connected', { ok: true });
  aux.esInstances[0].emit('superseded', { reason: 'plugin_pool_cap' });
  aux.esInstances[0].emit('error');
  assert.equal(aux.esInstances[0].closed, true);
  await aux.advance(30_000);
  assert.equal(aux.esInstances.length, 1, 'superseded pane must NOT start an eviction reconnect storm');

  // 4. Focusing the visible pane cleanly re-attaches SSE
  aux.sandbox.dispatchWindow('focus');
  await aux.flush();
  assert.equal(aux.esInstances.length, 2);
  assert.equal(aux.esInstances[1].closed, false);

  // 5. Collapsing pane back to 0x0 immediately closes SSE
  aux.setSize(0, 0);
  await aux.flush();
  assert.equal(aux.esInstances[1].closed, true);

  // 6. Becoming visible again reconnects cleanly; document.hidden closes immediately
  aux.setSize(400, 760);
  await aux.flush();
  assert.equal(aux.esInstances.length, 3);
  assert.equal(aux.esInstances[2].closed, false);

  aux.doc.hidden = true;
  aux.doc.dispatchEvent('visibilitychange');
  assert.equal(aux.esInstances[2].closed, true, 'hiding document must close plugin:// SSE immediately');
});

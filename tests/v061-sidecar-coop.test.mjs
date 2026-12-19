import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  DESKTOP_BROWSER_TOOLS,
  DESKTOP_CORE_TOOLS,
} from '../src/mcp/profiles.mjs';
import { INPUT_TEXT_PLACEHOLDER, sanitizeStepSpec } from '../src/pip/runtime-bridge.mjs';
import { createSettingsStore } from '../src/shared/settings.mjs';
import {
  PENDING_AGENT_NOTE_TTL_MS,
  classifyGuardrailAction,
  createCoopCoordinator,
} from '../src/sidecar/coop.mjs';
import {
  CUA_SCRIPT_ALLOWED_TOOLS,
  extractExportableSteps,
  generateActivityExport,
} from '../src/sidecar/exporter.mjs';
import { createLivePaneServer } from '../src/sidecar/server.mjs';
import { createCoopWatchdog } from '../src/sidecar/watchdog.mjs';

function makeTempDir(prefix = 'agy-v061-sidecar-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

function createMockServerDeps({
  windows = [
    {
      pid: 700,
      windowId: 800,
      appName: 'Notes',
      title: 'Meeting Notes',
      bounds: { x: 0, y: 33, width: 1200, height: 800 },
      inVirtualDisplay: false,
      displayId: 1,
      isHostApp: false,
    },
  ],
  upstreamTools = null,
} = {}) {
  const currentWindows = [...windows];
  const toolList =
    upstreamTools ||
    [
      ...DESKTOP_CORE_TOOLS.filter((n) => n !== 'annotate_screen' && n !== 'wait_for_user_step'),
      ...DESKTOP_BROWSER_TOOLS.filter((n) => !DESKTOP_CORE_TOOLS.includes(n)),
      ...Array.from({ length: 17 }, (_, i) => `extra_upstream_tool_${i + 1}`),
    ].map((name) => ({
      name,
      description: `Upstream tool ${name}`,
      inputSchema: { type: 'object', properties: {} },
    }));

  const bridge = {
    getStatus: () => ({ binaryFound: true, binaryPath: '/fake/cua-driver', connected: true }),
    listTools: async () => toolList,
    callTool: async (name, args) => {
      if (name === 'get_window_state') {
        return {
          structuredContent: {
            screenshot_width: 1200,
            screenshot_height: 800,
            window_bounds: { x: 0, y: 33, width: 1200, height: 800 },
          },
        };
      }
      return { structuredContent: { ok: true, tool: name, args } };
    },
    runCli: async () => ({ stdout: '0.77.1', stderr: '', exitCode: 0 }),
    destroy: () => {},
  };

  const discovery = {
    getSnapshot: async () => ({
      windows: currentWindows.map((w) => ({ ...w })),
      displays: [],
      displaysKnown: true,
      sessions: [],
      permissions: { accessibility: true, screenRecording: true },
    }),
    invalidate: () => {},
    invalidateWindows: () => {},
  };

  const capture = {
    getStats: () => ({ hits: 0, misses: 0 }),
    clearCache: () => {},
  };

  return { bridge, discovery, capture, currentWindows };
}

function createSseReader(url) {
  const ac = new AbortController();
  const events = [];
  let readyResolve;
  const ready = new Promise((r) => {
    readyResolve = r;
  });

  const task = (async () => {
    const res = await fetch(url, { signal: ac.signal });
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let sep;
        while ((sep = buf.indexOf('\n\n')) !== -1) {
          const block = buf.slice(0, sep);
          buf = buf.slice(sep + 2);
          let eventType = 'message';
          let dataRaw = '';
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) eventType = line.slice(6).trim();
            else if (line.startsWith('data:')) dataRaw += line.slice(5).trim();
          }
          if (dataRaw) {
            let parsed = dataRaw;
            try {
              parsed = JSON.parse(dataRaw);
            } catch {
              // raw text
            }
            events.push({ event: eventType, data: parsed });
            if (eventType === 'connected') readyResolve(parsed);
          }
        }
      }
    } catch {
      // Aborted on close.
    }
  })();

  return {
    events,
    ready,
    close() {
      ac.abort();
      return task.catch(() => {});
    },
  };
}

// ============================================================================
// 1. P1-4: One-shot pendingAgentNote persistence in coop.mjs
// ============================================================================

test('1. P1-4: pendingAgentNote persists across unpaused handback, 0-waiter resume, guardrail denial, TTL expiry, abort & never double-delivers', async () => {
  const dir = makeTempDir();
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  let fakeNow = 1_000_000;

  const coop = createCoopCoordinator({
    settingsStore,
    nowFn: () => fakeNow,
    pendingAgentNoteTtlMs: PENDING_AGENT_NOTE_TTL_MS,
    guardrailTimeoutOverrideMs: 500,
  });

  try {
    // 1a. Unpaused handbackTakeover stores privacy-safe summary + user note and delivers once on next preflight
    coop.recordTakeoverAction({ action: 'click', pid: 700, windowId: 800, app: 'Notes', x: 10, y: 20 });
    coop.recordTakeoverAction({ action: 'type_text', pid: 700, windowId: 800, app: 'Notes', charCount: 12 });
    const hbUnpaused = coop.handbackTakeover({ note: 'Finished 2FA prompt' });
    assert.equal(hbUnpaused.ok, true);
    assert.equal(hbUnpaused.resumed, false);
    assert.match(hbUnpaused.handbackNote, /2 takeover action\(s\) on Notes/);
    assert.match(hbUnpaused.handbackNote, /type_text\(12 chars\)/);
    assert.match(hbUnpaused.handbackNote, /Finished 2FA prompt/);
    assert.equal(coop.getState().pendingAgentNote, hbUnpaused.handbackNote);

    // Denied guardrail preflight MUST NOT consume pendingAgentNote
    const deniedP = coop.preflight({ tool: 'kill_app', pid: 700, app: 'Notes' });
    const pg = coop.getState().pendingGuardrail;
    assert.ok(pg);
    coop.resolveGuardrail({ id: pg.id, decision: 'deny' });
    const deniedRes = await deniedP;
    assert.equal(deniedRes.allow, false);
    assert.equal(
      coop.getState().pendingAgentNote,
      hbUnpaused.handbackNote,
      'pendingAgentNote must survive an unrelated guardrail denial',
    );

    // Next allowed preflight consumes pendingAgentNote once
    const firstAllowed = await coop.preflight({ tool: 'click', pid: 700, windowId: 800, app: 'Notes', args: { x: 5, y: 5 } });
    assert.equal(firstAllowed.allow, true);
    assert.equal(firstAllowed.note, hbUnpaused.handbackNote);
    assert.equal(coop.getState().pendingAgentNote, '');

    // Subsequent allowed preflight gets empty note (one-shot!)
    const secondAllowed = await coop.preflight({ tool: 'click', pid: 700, windowId: 800, app: 'Notes', args: { x: 6, y: 6 } });
    assert.equal(secondAllowed.allow, true);
    assert.equal(secondAllowed.note, '');

    // 1b. Paused resume with 0 waiters stores steering note for the next preflight
    coop.pause({ reason: 'manual' });
    coop.resume({ note: 'Use the dark theme tab instead' });
    assert.equal(coop.getState().pendingAgentNote, 'Use the dark theme tab instead');
    const afterZeroWaiterResume = await coop.preflight({ tool: 'click', pid: 700, app: 'Notes', args: { x: 1, y: 1 } });
    assert.equal(afterZeroWaiterResume.allow, true);
    assert.equal(afterZeroWaiterResume.note, 'Use the dark theme tab instead');
    assert.equal((await coop.preflight({ tool: 'click', pid: 700, app: 'Notes', args: { x: 2, y: 2 } })).note, '');

    // 1c. Paused handbackTakeover with 0 waiters stores handback note for next preflight
    coop.pause({ reason: 'manual' });
    coop.recordTakeoverAction({ action: 'click', pid: 700, windowId: 800, app: 'Notes', x: 30, y: 40 });
    const hbPausedNoWaiters = coop.handbackTakeover({ note: 'Dismissed modal' });
    assert.equal(hbPausedNoWaiters.resumed, true);
    assert.equal(coop.getState().paused, false);
    assert.match(coop.getState().pendingAgentNote, /Dismissed modal/);
    const afterPausedNoWaiterHb = await coop.preflight({ tool: 'click', pid: 700, app: 'Notes', args: { x: 3, y: 3 } });
    assert.equal(afterPausedNoWaiterHb.allow, true);
    assert.match(afterPausedNoWaiterHb.note, /Dismissed modal/);
    assert.equal((await coop.preflight({ tool: 'click', pid: 700, app: 'Notes', args: { x: 4, y: 4 } })).note, '');

    // 1d. Paused handbackTakeover WITH active waiter delivers directly to waiter & NEVER double-delivers
    coop.pause({ reason: 'manual' });
    const waiterP = coop.preflight({ tool: 'click', pid: 700, app: 'Notes', args: { x: 10, y: 10 } });
    coop.recordTakeoverAction({ action: 'click', pid: 700, windowId: 800, app: 'Notes', x: 50, y: 60 });
    const hbWithWaiter = coop.handbackTakeover({ note: 'Clicked Continue' });
    assert.equal(hbWithWaiter.resumed, true);
    assert.equal(
      coop.getState().pendingAgentNote,
      '',
      'pendingAgentNote must remain empty when paused waiter directly received the handback note',
    );
    const waiterRes = await waiterP;
    assert.equal(waiterRes.allow, true);
    assert.match(waiterRes.note, /Clicked Continue/);
    const nextAfterWaiter = await coop.preflight({ tool: 'click', pid: 700, app: 'Notes', args: { x: 11, y: 11 } });
    assert.equal(nextAfterWaiter.note, '', 'must not double-deliver handback note after paused waiter received it');

    // 1e. Combining pre-existing pendingAgentNote with pause-waiter resumeNote joins with " | "
    coop.handbackTakeover({ note: 'Pre-existing takeover note', resumeAgent: false });
    coop.pause({ reason: 'manual' });
    const combinedWaiterP = coop.preflight({ tool: 'click', pid: 700, app: 'Notes', args: { x: 12, y: 12 } });
    coop.resume({ note: 'Extra steering note' });
    const combinedRes = await combinedWaiterP;
    assert.equal(combinedRes.allow, true);
    assert.equal(combinedRes.note, 'Pre-existing takeover note | Extra steering note');
    assert.equal(coop.getState().pendingAgentNote, '');

    // 1f. resume({ abort: true }) clears pendingAgentNote
    coop.handbackTakeover({ note: 'Will be cleared on abort' });
    assert.equal(coop.getState().pendingAgentNote, 'Will be cleared on abort');
    coop.resume({ abort: true, note: 'Aborting' });
    assert.equal(coop.getState().pendingAgentNote, '');
    assert.equal((await coop.preflight({ tool: 'click', pid: 700, app: 'Notes', args: { x: 1, y: 1 } })).note, '');

    // 1g. TTL expiration drops stale pendingAgentNote after PENDING_AGENT_NOTE_TTL_MS
    coop.handbackTakeover({ note: 'Will expire after TTL' });
    assert.equal(coop.getState().pendingAgentNote, 'Will expire after TTL');
    fakeNow += PENDING_AGENT_NOTE_TTL_MS + 1;
    assert.equal(coop.getState().pendingAgentNote, '');
    assert.equal((await coop.preflight({ tool: 'click', pid: 700, app: 'Notes', args: { x: 1, y: 1 } })).note, '');

    // 1h. Cross-conversation isolation for scoped pendingAgentNotes AND paused waiters!
    coop.handbackTakeover({ note: 'Secret note for conv-A only', conversationId: 'conv-A' });
    assert.equal(
      coop.getState().pendingAgentNote,
      '',
      'global getState().pendingAgentNote must NEVER leak a conversation-scoped note',
    );
    const convBPreflight = await coop.preflight({
      tool: 'click',
      pid: 700,
      app: 'Notes',
      conversationId: 'conv-B',
      args: { x: 1, y: 1 },
    });
    assert.equal(convBPreflight.note, '', 'conv-B must NEVER consume conv-A scoped handback note');
    const unscopedPreflight = await coop.preflight({
      tool: 'click',
      pid: 700,
      app: 'Notes',
      args: { x: 2, y: 2 },
    });
    assert.equal(unscopedPreflight.note, '', 'unscoped preflight must NEVER steal conv-A scoped note');
    const convAPreflight = await coop.preflight({
      tool: 'click',
      pid: 700,
      app: 'Notes',
      conversationId: 'conv-A',
      args: { x: 3, y: 3 },
    });
    assert.equal(convAPreflight.note, 'Secret note for conv-A only', 'conv-A consumes its own scoped note');

    // Concurrent paused waiters across conv-A and conv-B: scoped resume delivers ONLY to conv-A
    coop.pause({ reason: 'manual' });
    const wA = coop.preflight({ tool: 'click', pid: 700, app: 'Notes', conversationId: 'conv-A', args: { x: 4, y: 4 } });
    const wB = coop.preflight({ tool: 'click', pid: 700, app: 'Notes', conversationId: 'conv-B', args: { x: 5, y: 5 } });
    coop.resume({ note: 'Resume steering for conv-A', conversationId: 'conv-A' });
    const [rA, rB] = await Promise.all([wA, wB]);
    assert.equal(rA.note, 'Resume steering for conv-A');
    assert.equal(rB.note, '', 'conv-B paused waiter must NOT receive conv-A steering note');
  } finally {
    coop.destroy();
    assert.equal(coop.getState().pendingAgentNote, '');
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// 2. P1-7: Exporter supports packed computer.actions in run_steps & cua_script
// ============================================================================

test('2. P1-7: exporter expands packed computer.actions into replayable run_steps, run_script & sandbox-valid cua_script with full redaction', async () => {
  const packedSpec = sanitizeStepSpec('computer', {
    window: 9001,
    view: 1,
    actions: [
      { click: { point: [120, 240] } },
      { click: { row: 3 } }, // ephemeral row-only target with no coords/name -> safely skipped
      { double_click: { name: 'Total' } },
      { right_click: { point: [50, 60] } },
      { triple_click: { point: [70, 75] } },
      { middle_click: { point: [72, 78] } },
      { move: { point: [14, 18] } },
      { drag: [10, 20, 300, 400] },
      { scroll: { x: 80, y: 90, direction: 'down', amount: 4 } },
      { type: { point: [85, 95], value: 'TopSecretPassword!123' } },
      { set: { name: 'Email', value: 'secret@example.com' } },
      { insert: 'AnotherSecretText' },
      { key: 'Return' },
      { shortcut: 'save' },
      { shortcut: 'cmd+shift+p' },
      { expect: 'Document Saved' },
    ],
  });

  const entries = [
    { id: 1, ts: 100, tool: 'computer', phase: 'start', pid: 5001, stepSpec: packedSpec }, // in-flight start skipped
    { id: 2, ts: 200, tool: 'computer', phase: 'finish', pid: 5001, windowId: null, stepSpec: packedSpec },
    { id: 3, ts: 300, tool: 'computer', phase: 'finish', pid: 5001, windowId: 9001, stepSpec: sanitizeStepSpec('computer', { stop: true }) },
    // Defensive check: flat tagged move_cursor & raw text passed directly still redact & emit skipped comment in cua_script
    {
      id: 4,
      ts: 400,
      tool: 'computer',
      phase: 'finish',
      pid: 5001,
      windowId: 9001,
      stepSpec: {
        tool: 'computer',
        args: {},
        actions: [
          { type: 'move_cursor', point: [15, 25] },
          { type: 'type_text', point: [30, 40], text: 'RAW_UNREDACTED_SECRET' },
        ],
      },
    },
  ];

  // 2a. run_steps export
  const steps = extractExportableSteps(entries);
  assert.equal(steps.length, 16);
  assert.equal(steps.some((s) => s.tool === 'computer'), false, 'must never emit raw computer step');
  assert.deepEqual(steps[0], { tool: 'click', x: 120, y: 240, pid: 5001, window_id: 9001 });
  assert.deepEqual(steps[1], { tool: 'double_click', name: 'Total', pid: 5001, window_id: 9001 });
  assert.deepEqual(steps[2], { tool: 'right_click', x: 50, y: 60, pid: 5001, window_id: 9001 });
  assert.deepEqual(steps[3], { tool: 'click', x: 70, y: 75, count: 3, pid: 5001, window_id: 9001 });
  assert.deepEqual(steps[4], { tool: 'click', x: 72, y: 78, button: 'middle', pid: 5001, window_id: 9001 });
  assert.deepEqual(steps[5], { tool: 'move_cursor', x: 14, y: 18, pid: 5001, window_id: 9001 });
  assert.deepEqual(steps[6], { tool: 'drag', from_x: 10, from_y: 20, to_x: 300, to_y: 400, pid: 5001, window_id: 9001 });
  assert.deepEqual(steps[7], { tool: 'scroll', x: 80, y: 90, direction: 'down', amount: 4, pid: 5001, window_id: 9001 });
  assert.deepEqual(steps[8], { tool: 'type_text', x: 85, y: 95, text: INPUT_TEXT_PLACEHOLDER, pid: 5001, window_id: 9001 });
  assert.deepEqual(steps[9], { tool: 'set_value', name: 'Email', value: INPUT_TEXT_PLACEHOLDER, pid: 5001, window_id: 9001 });
  assert.deepEqual(steps[10], { tool: 'type_text', text: INPUT_TEXT_PLACEHOLDER, pid: 5001, window_id: 9001 });
  assert.deepEqual(steps[11], { tool: 'press_key', key: 'Return', pid: 5001, window_id: 9001 });
  assert.deepEqual(steps[12], { tool: 'hotkey', keys: ['cmd', 's'], pid: 5001, window_id: 9001 });
  assert.deepEqual(steps[13], { tool: 'hotkey', keys: ['cmd', 'shift', 'p'], pid: 5001, window_id: 9001 });
  assert.deepEqual(steps[14], { tool: 'move_cursor', x: 15, y: 25, pid: 5001, window_id: 9001 });
  assert.deepEqual(steps[15], { tool: 'type_text', x: 30, y: 40, text: INPUT_TEXT_PLACEHOLDER, pid: 5001, window_id: 9001 });

  const jsonExport = generateActivityExport(entries, { format: 'run_steps' });
  assert.equal(jsonExport.ok, true);
  assert.equal(jsonExport.stepCount, 16);
  for (const secret of ['TopSecretPassword!123', 'secret@example.com', 'AnotherSecretText', 'RAW_UNREDACTED_SECRET']) {
    assert.equal(jsonExport.content.includes(secret), false, `run_steps export leaked secret: ${secret}`);
  }

  // 2b. cua_script export executes cleanly in sandbox with ONLY 15-tool allowlist methods
  const scriptExport = generateActivityExport(entries, { format: 'cua_script' });
  assert.equal(scriptExport.ok, true);
  assert.equal(scriptExport.stepCount, 14);
  assert.equal(scriptExport.skippedCount, 2);
  assert.ok(scriptExport.content.includes('// skipped: move_cursor is disallowed inside cua-driver run_script sandbox'));
  assert.equal(scriptExport.content.includes('cua.call("computer"'), false);
  for (const secret of ['TopSecretPassword!123', 'secret@example.com', 'AnotherSecretText', 'RAW_UNREDACTED_SECRET']) {
    assert.equal(scriptExport.content.includes(secret), false, `cua_script export leaked secret: ${secret}`);
  }

  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const calls = [];
  const fn = new AsyncFunction('cua', scriptExport.content);
  const ret = await fn({
    call: async (tool, args) => {
      assert.equal(CUA_SCRIPT_ALLOWED_TOOLS.has(tool), true, `disallowed sandbox tool: ${tool}`);
      calls.push({ tool, args });
      return { ok: true };
    },
  });
  assert.deepEqual(ret, { ok: true, stepCount: 14 });
  assert.deepEqual(
    calls.map((c) => c.tool),
    [
      'click',
      'double_click',
      'right_click',
      'click',
      'click',
      'drag',
      'scroll',
      'type_text',
      'set_value',
      'type_text',
      'press_key',
      'hotkey',
      'hotkey',
      'type_text',
    ],
  );
  assert.equal(calls.filter((c) => c.tool === 'type_text').every((c) => c.args.text === INPUT_TEXT_PLACEHOLDER), true);
  assert.equal(calls.find((c) => c.tool === 'set_value').args.value, INPUT_TEXT_PLACEHOLDER);
});

// ============================================================================
// 3. P2-1: Hardened run_script guardrail classification
// ============================================================================

test('3. P2-1: run_script guardrail blocks kill/quit/terminate, protected app literals, and destructive hotkeys with zero false positives', () => {
  // 3a. Kill / quit / terminate patterns
  for (const script of [
    'await cua.call("kill_app", { pid: 123 });',
    'const app = cua.getApp("Notes"); app.kill();',
    'const app = cua.getApp("Notes"); app.quit();',
    'const app = cua.getApp("Notes"); app.terminate();',
  ]) {
    const res = classifyGuardrailAction({ tool: 'run_script', args: { script } });
    assert.equal(res.highRisk, true, `expected highRisk for: ${script}`);
    assert.equal(res.category, 'kill_app', `expected kill_app for: ${script}`);
  }

  // 3b. Protected app literals (single quotes, double quotes, template literals, aliases & zh-CN)
  for (const [script, expectedApp] of [
    ['const app = cua.getApp("1Password");', '1Password'],
    ["const app = cua.getApp('Keychain Access');", 'Keychain Access'],
    ['const app = cua.getApp(`System Settings`);', 'System Settings'],
    ['await cua.call("launch_app", { bundle_id: "com.agilebits.onepassword" });', '1Password'],
    ['const target = `Open ${"Bitwarden"} vault`;', 'Bitwarden'],
    ['await cua.call("launch_app", { name: "系统设置" });', 'System Settings'],
  ]) {
    const res = classifyGuardrailAction({ tool: 'run_script', args: { script } });
    assert.equal(res.highRisk, true, `expected protected_app for: ${script}`);
    assert.equal(res.category, 'protected_app');
    assert.equal(res.matchedApp, expectedApp);
    assert.equal(res.signature, `protected_app:${expectedApp.toLowerCase()}`);
    assert.match(res.summary, /^run_script -> /);
  }

  // 3c. Destructive hotkeys inside run_script (all syntax variants)
  for (const [script, expectedSig] of [
    ['await cua.hotkey(["cmd", "q"]);', 'hotkey:cmd+q'],
    ["await cua.hotkey(['command', 'shift', 'delete']);", 'hotkey:cmd+shift+backspace'],
    ['await hotkey("cmd+q");', 'hotkey:cmd+q'],
    ['await cua.hotkey("cmd", "q");', 'hotkey:cmd+q'],
    ['await cua.pressKey("q", { modifiers: ["cmd"] });', 'hotkey:cmd+q'],
    ['await cua.press_key("delete", ["cmd", "shift"]);', 'hotkey:cmd+shift+backspace'],
    ['await cua.call("hotkey", { keys: ["cmd", "backspace"] });', 'hotkey:cmd+backspace'],
    ['await cua.call("press_key", { key: "q", modifiers: ["cmd"] });', 'hotkey:cmd+q'],
    ['await cua.hotkey(["ctrl", "alt", "del"]);', 'hotkey:ctrl+alt+del'],
  ]) {
    const res = classifyGuardrailAction({ tool: 'run_script', args: { script } });
    assert.equal(res.highRisk, true, `expected destructive_hotkey for: ${script}`);
    assert.equal(res.category, 'destructive_hotkey');
    assert.equal(res.signature, expectedSig);
    assert.match(res.summary, /^run_script -> /);
  }

  // 3c-2. Dynamic cua.call(...), computed bracket dispatch & dynamic hotkey(...) MUST fail closed; static cua.call("kill_app", ...) blocked
  for (const [script, expectedCat] of [
    ['const tool = "hotkey"; await cua.call(tool, { keys: ["cmd", "q"] });', 'dynamic_call'],
    ['await cua.call("hot" + "key", { keys: ["cmd", "q"] });', 'dynamic_call'],
    ['await cua.call(`hot${"key"}`, { keys: ["cmd", "q"] });', 'dynamic_call'],
    ['await cua["call"]("kill_app", {});', 'dynamic_call'],
    ['await cua[\'hotkey\'](["cmd", "q"]);', 'dynamic_call'],
    ['await app["quit"]();', 'dynamic_call'],
    ['eval("app.quit()");', 'dynamic_call'],
    ['await cua.call("kill_app", { pid: 123 });', 'kill_app'],
    ['const combo = ["cmd", "q"]; await app.hotkey(combo);', 'destructive_hotkey'],
    ['const args = { keys: ["cmd", "q"] }; await cua.call("hotkey", args);', 'destructive_hotkey'],
  ]) {
    const res = classifyGuardrailAction({ tool: 'run_script', args: { script } });
    assert.equal(res.highRisk, true, `expected fail-closed highRisk for: ${script}`);
    assert.equal(res.category, expectedCat, `unexpected category for: ${script}`);
  }

  // 3d. Benign scripts MUST have zero false positives (including string literals containing kill_app / .quit() and normal array indexing)
  for (const script of [
    'const app = cua.getApp("Calculator"); await app.click({ name: "7" });',
    'await cua.call("hotkey", { keys: ["cmd", "c"] }); await cua.call("press_key", { key: "Return" });',
    'await cua.call("type_text", { text: "cmd+q" });',
    'await cua.call("press_key", { key: "a", modifiers: ["cmd"], app: "q" });',
    '// Never call app.quit() or open "1Password"\nconst n = "Calculator"; await hotkey(/* "q" */ "cmd", "c");',
    'const label = "kill_switch"; const note = "I quit early";',
    'const label = "kill_app"; await cua.call("type_text", { text: ".quit()" });',
    'const copy = Array.prototype.slice.call(items, 0); await elements[0].click();',
  ]) {
    const res = classifyGuardrailAction({ tool: 'run_script', args: { script } });
    assert.equal(res.highRisk, false, `unexpected false positive for benign script: ${script} -> ${JSON.stringify(res)}`);
  }

  // 3e. Linear-time ReDoS safety on large pathological script
  const startMs = Date.now();
  const hugeBenign = `${'hotkey("cmd", "c"); '.repeat(2500)}const a = "${'x'.repeat(2000)}";`;
  const hugeRes = classifyGuardrailAction({ tool: 'run_script', args: { script: hugeBenign } });
  const elapsedMs = Date.now() - startMs;
  assert.equal(hugeRes.highRisk, false);
  assert.ok(elapsedMs < 250, `run_script scan must stay linear-time (took ${elapsedMs}ms)`);
});

// ============================================================================
// 4. P2-2 + P2-4: Watchdog conversationId propagation, coopAttention (no manual:true), and coop: runKey exclusion
// ============================================================================

test('4. P2-2 & P2-4: Watchdog propagates conversationId on dialog/stall alerts, surfaces PiP with coopAttention:true (without manual:true), and excludes coop: runs', async () => {
  const dir = makeTempDir();
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  settingsStore.update({ watchdogEnabled: true, watchdogStallSec: 15 });

  // 4a. Unit test watchdog conversationId on BOTH dialog and stall alerts
  let fakeNow = 200_000;
  let windows = [{ pid: 700, windowId: 800, appName: 'Notes', title: 'Notes', isHostApp: false }];
  const runCtx = {
    active: true,
    runKey: 'session:agent-1',
    inflightCount: 1,
    lastActivityAt: 200_000,
    conversationId: 'conv-wd-alpha',
    activeTarget: { pid: 700, windowId: 800, appName: 'Notes', title: 'Notes' },
  };
  const wd = createCoopWatchdog({
    settingsStore,
    nowFn: () => fakeNow,
    getRunContext: () => runCtx,
    getCoopState: () => ({ paused: false, pendingGuardrail: null, guidedStep: null }),
    listWindows: async () => windows,
  });

  try {
    assert.equal(await wd.checkOnce(), null); // baseline
    windows = [
      ...windows,
      { pid: 901, windowId: 902, appName: 'SecurityAgent', title: 'Authenticate', isHostApp: false },
    ];
    const dialogAlert = await wd.checkOnce();
    assert.equal(dialogAlert.kind, 'dialog');
    assert.equal(dialogAlert.conversationId, 'conv-wd-alpha');
    assert.equal(wd.getAlert().conversationId, 'conv-wd-alpha');

    // Clear dialog and trigger stall alert -> also carries conversationId
    windows = [windows[0]];
    await wd.checkOnce(); // clears dialog
    fakeNow = 220_000;
    const stallAlert = await wd.checkOnce();
    assert.equal(stallAlert.kind, 'stall');
    assert.equal(stallAlert.conversationId, 'conv-wd-alpha');
    assert.equal(wd.getAlert().conversationId, 'conv-wd-alpha');
  } finally {
    wd.destroy();
  }

  // 4b. Server integration: Watchdog, Guardrail & Guided Step ALL pass coopAttention:true + conversationId (and NEVER manual:true), and coop: runKey is excluded from watchdog
  const deps = createMockServerDeps();
  let serverNow = 500_000;
  let pipStatusState = {
    visible: false,
    displayedRunKey: 'coop:conv-coop-only',
    actionEnded: false,
    lastActivityAt: 500_000,
    inflightCount: 1,
    activeTarget: { pid: 700, windowId: 800, appName: 'Notes', title: 'Meeting Notes' },
    activeConversationId: 'conv-coop-only',
    activeRuns: [
      {
        runKey: 'coop:conv-coop-only',
        appName: 'Notes',
        pid: 700,
        windowId: 800,
        inflightCount: 1,
        ended: false,
        dismissed: false,
        conversationId: 'conv-coop-only',
      },
    ],
  };
  const showCalls = [];
  const mockPipManager = {
    hasActiveRuns: () => pipStatusState.activeRuns.length > 0,
    getStatus: () => pipStatusState,
    show: async (opts) => {
      showCalls.push(opts);
      return { shown: true };
    },
    syncCoopConfig: () => {},
    clearAnnotations: () => {},
    destroy: async () => {},
  };

  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm-wd-v061',
    viewerToken: 'vwr-wd-v061',
    settingsStore,
    bridge: deps.bridge,
    discovery: deps.discovery,
    capture: deps.capture,
    pipManager: mockPipManager,
    watchdogNowFn: () => serverNow,
    enableAutoUpdateCheck: false,
    enableWatchdog: false,
    disableHostPreload: true,
  });

  try {
    // coop:* run MUST be excluded from watchdog just like manual:*
    await srv.watchdog.checkOnce();
    deps.currentWindows.push({
      pid: 901,
      windowId: 902,
      appName: 'SecurityAgent',
      title: 'Authentication',
      bounds: { x: 100, y: 100, width: 420, height: 240 },
      isHostApp: false,
    });
    serverNow = 530_000;
    await srv.watchdog.checkOnce();
    assert.equal(srv.coop.getState().watchdogAlert, null, 'coop: prefixed runs must NEVER trigger watchdog alerts');
    assert.equal(showCalls.length, 0);

    // Real agent run triggers dialog alert -> propagates conversationId & calls pipManager.show with coopAttention:true and NO manual:true
    deps.currentWindows.pop();
    serverNow = 600_000;
    pipStatusState = {
      ...pipStatusState,
      displayedRunKey: 'session:real-agent',
      lastActivityAt: 600_000,
      activeConversationId: 'conv-wd-live',
      activeRuns: [
        {
          runKey: 'session:real-agent',
          appName: 'Notes',
          pid: 700,
          windowId: 800,
          inflightCount: 1,
          ended: false,
          dismissed: false,
          conversationId: 'conv-wd-live',
        },
      ],
    };
    await srv.watchdog.checkOnce(); // baseline
    deps.currentWindows.push({
      pid: 901,
      windowId: 902,
      appName: 'SecurityAgent',
      title: 'Authentication',
      bounds: { x: 100, y: 100, width: 420, height: 240 },
      isHostApp: false,
    });
    await srv.watchdog.checkOnce();
    assert.equal(srv.coop.getState().watchdogAlert?.conversationId, 'conv-wd-live');
    assert.equal(showCalls.length, 1);
    assert.equal(showCalls[0].coopAttention, true);
    assert.equal('manual' in showCalls[0], false, 'surfacePipForCoopAttention must NOT pass manual:true');
    assert.equal(showCalls[0].conversationId, 'conv-wd-live');

    // Guardrail attention -> coopAttention:true, conversationId preserved, NO manual:true
    const grP = srv.coop.preflight({ tool: 'kill_app', pid: 700, windowId: 800, app: 'Notes', conversationId: 'conv-gr-1' });
    const pg = srv.coop.getState().pendingGuardrail;
    assert.ok(pg);
    srv.coop.resolveGuardrail({ id: pg.id, decision: 'deny' });
    await grP;
    assert.equal(showCalls.length, 2);
    assert.equal(showCalls[1].coopAttention, true);
    assert.equal('manual' in showCalls[1], false);
    assert.equal(showCalls[1].conversationId, 'conv-gr-1');

    // Guided step attention -> coopAttention:true, conversationId preserved, NO manual:true
    const stepP = srv.coop.waitForUserStep({
      instruction: 'Click OK',
      pid: 700,
      windowId: 800,
      conversationId: 'conv-gs-1',
      detectWindowChange: false,
    });
    const gs = srv.coop.getState().guidedStep;
    assert.ok(gs);
    srv.coop.resolveUserStep({ id: gs.id, action: 'next' });
    await stepP;
    assert.equal(showCalls.length, 3);
    assert.equal(showCalls[2].coopAttention, true);
    assert.equal('manual' in showCalls[2], false);
    assert.equal(showCalls[2].conversationId, 'conv-gs-1');
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// 5. P2-6 & P2-7: SSE /api/events connected includes coop (Admin ONLY) & /api/diagnostics packed totalCount
// ============================================================================

test('5. P2-6 & P2-7: SSE /api/events connected includes coop for Admin only (strictly omitted for Viewer) & /api/diagnostics reports accurate totalCount for packed vs desktop', async () => {
  const dir = makeTempDir();
  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  const deps = createMockServerDeps();

  const srv = await createLivePaneServer({
    port: 0,
    adminToken: 'adm-sse-diag',
    viewerToken: 'vwr-sse-diag',
    settingsStore,
    bridge: deps.bridge,
    discovery: deps.discovery,
    capture: deps.capture,
    enablePipManager: false,
    enableAutoUpdateCheck: false,
    enableWatchdog: false,
    disableHostPreload: true,
  });

  // Put coop into a distinctive state BEFORE SSE clients connect
  srv.coop.pause({ reason: 'manual', note: 'Paused before connect' });

  const adminSse = createSseReader(`${srv.origin}/api/events?token=adm-sse-diag`);
  const viewerSse = createSseReader(`${srv.origin}/api/events?token=vwr-sse-diag`);

  try {
    const [adminConnected, viewerConnected] = await Promise.all([adminSse.ready, viewerSse.ready]);

    // P2-6: Admin connected payload includes full coop snapshot
    assert.ok(adminConnected.coop && typeof adminConnected.coop === 'object', 'Admin SSE connected event must include coop');
    assert.equal(adminConnected.coop.paused, true);
    assert.equal(adminConnected.coop.reason, 'manual');
    assert.equal(adminConnected.coop.note, 'Paused before connect');

    // CRITICAL SECURITY INVARIANT: Viewer connected payload MUST NEVER include coop!
    assert.equal('coop' in viewerConnected, false, 'Viewer SSE connected event MUST omit coop completely');

    // P2-7: /api/diagnostics policySummary.totalCount accurately reflects PACKED_TOOL_UNIVERSE.length (6) vs desktop catalog.length (65)
    settingsStore.update({ toolProfile: 'packed' });
    const diagPacked = await fetch(`${srv.origin}/api/diagnostics`, {
      headers: { 'X-Sidecar-Token': 'adm-sse-diag' },
    }).then((r) => r.json());
    assert.deepEqual(diagPacked.policySummary, {
      profile: 'packed',
      enabledCount: 4,
      totalCount: 6,
    });

    settingsStore.update({ toolProfile: 'packed+browser' });
    const diagPackedBrowser = await fetch(`${srv.origin}/api/diagnostics`, {
      headers: { 'X-Sidecar-Token': 'adm-sse-diag' },
    }).then((r) => r.json());
    assert.deepEqual(diagPackedBrowser.policySummary, {
      profile: 'packed+browser',
      enabledCount: 5,
      totalCount: 6,
    });

    settingsStore.update({ toolProfile: 'desktop' });
    const diagDesktop = await fetch(`${srv.origin}/api/diagnostics`, {
      headers: { 'X-Sidecar-Token': 'adm-sse-diag' },
    }).then((r) => r.json());
    assert.equal(diagDesktop.policySummary.profile, 'desktop');
    assert.equal(diagDesktop.policySummary.enabledCount, 36);
    assert.equal(diagDesktop.policySummary.totalCount, 65);
  } finally {
    await Promise.all([adminSse.close(), viewerSse.close()]);
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

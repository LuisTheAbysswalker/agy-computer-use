import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { createMcpFilterProxy } from '../src/mcp/proxy.mjs';
import {
  clearTranscriptAttributionCache,
  extractArgIdentifiers,
  resolveCallerConversationFromTranscripts,
} from '../src/pip/transcript-attribution.mjs';

function makeTempDir(prefix = 'agy-cu-v061-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

function createFakeUpstream(onRequest) {
  const proc = new EventEmitter();
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.killed = false;
  proc.kill = () => {
    if (proc.killed) return;
    proc.killed = true;
    proc.emit('exit', 0, 'SIGTERM');
  };
  let buf = '';
  proc.stdin.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      onRequest(JSON.parse(line), proc);
    }
  });
  return proc;
}

function createProxyHarness(proxyOptions = {}) {
  const clientIn = new PassThrough();
  const clientOut = new PassThrough();
  const clientErr = new PassThrough();
  const waiters = new Map();
  const notifications = [];
  let stderrText = '';

  clientErr.on('data', (chunk) => {
    stderrText += chunk.toString('utf8');
  });

  let outBuf = '';
  clientOut.on('data', (chunk) => {
    outBuf += chunk.toString('utf8');
    let idx;
    while ((idx = outBuf.indexOf('\n')) !== -1) {
      const line = outBuf.slice(0, idx).trim();
      outBuf = outBuf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && waiters.has(msg.id)) {
        const resolveFn = waiters.get(msg.id);
        waiters.delete(msg.id);
        resolveFn(msg);
      } else if (msg.method) {
        notifications.push(msg);
      }
    }
  });

  const proxy = createMcpFilterProxy({
    inStream: clientIn,
    outStream: clientOut,
    errStream: clientErr,
    settingsPollIntervalMs: 0,
    ...proxyOptions,
  });

  let nextId = 1;
  const sendWithId = (id, method, params = {}) =>
    new Promise((resolveFn) => {
      waiters.set(id, resolveFn);
      clientIn.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  const send = (method, params = {}) => sendWithId(nextId++, method, params);

  const notify = (method, params = {}) => {
    clientIn.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  };

  return {
    proxy,
    send,
    sendWithId,
    notify,
    notifications,
    getStderr: () => stderrText,
  };
}

function writeTranscriptLines(brainDir, convId, lines, mtimeDate = new Date()) {
  const filePath = join(brainDir, convId, '.system_generated', 'logs', 'transcript.jsonl');
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${lines.join('\n')}\n`, 'utf8');
  utimesSync(filePath, mtimeDate, mtimeDate);
  return filePath;
}

test('1. P1-1: non-tool control/read-only MCP methods and upstream notifications/cancelled bypass blocked shards immediately', async () => {
  const upstreamMsgs = [];
  let releaseWaitStep;
  let waitStepAborted = false;
  let releasePreflight;
  let preflightAborted = false;

  const h = createProxyHarness({
    profile: 'desktop',
    binaryPath: '/fake/cua-driver',
    onWaitForUserStep: (_payload, { signal }) =>
      new Promise((resolve) => {
        signal?.addEventListener('abort', () => {
          waitStepAborted = true;
          resolve({ ok: false, aborted: true, code: 'CANCELLED' });
        });
        releaseWaitStep = () => resolve({ ok: true, outcome: 'next' });
      }),
    onPreflight: (_payload, { signal }) =>
      new Promise((resolve) => {
        signal?.addEventListener('abort', () => {
          preflightAborted = true;
          resolve({ reachable: false, aborted: true, code: 'CANCELLED' });
        });
        releasePreflight = () => resolve({ reachable: true, allow: true });
      }),
    spawnFn: () =>
      createFakeUpstream((msg, proc) => {
        upstreamMsgs.push(msg);
        if (msg.method === 'initialize') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'cua-driver', version: '0.77.1' } },
            })}\n`,
          );
          return;
        }
        if (msg.method === 'tools/list') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { tools: [{ name: 'click' }, { name: 'get_window_state' }] },
            })}\n`,
          );
          return;
        }
        if (msg.method === 'notifications/cancelled') {
          return;
        }
        if (msg.method === 'tools/call' && msg.id === 50) {
          // Intentionally keep upstream call 50 pending so client can cancel it out-of-band.
          return;
        }
        if (msg.id !== undefined) {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { echoMethod: msg.method, ok: true },
            })}\n`,
          );
        }
      }),
  });

  try {
    await h.send('initialize', { protocolVersion: '2024-11-05' });

    // Start an upstream read call (id 50) that hangs on upstream so it's in inflightMeta, NOT preflightEntries.
    void h.sendWithId(50, 'tools/call', { name: 'get_window_state', arguments: { pid: 10, window_id: 20 } });
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(upstreamMsgs.some((m) => m.id === 50), 'call 50 must already be upstream');

    // Block shard 'conv-a' on wait_for_user_step (id 100) AND block '__default__' shard on click preflight (id 101).
    const pWait = h.sendWithId(100, 'tools/call', {
      name: 'wait_for_user_step',
      arguments: { instruction: 'Complete step', conversation_id: 'conv-a' },
    });
    const pDefaultClick = h.sendWithId(101, 'tools/call', {
      name: 'click',
      arguments: { x: 10, y: 10 },
    });
    await new Promise((r) => setTimeout(r, 20));

    // ALL 9 non-tool control/read-only MCP methods MUST bypass blocked queues and respond immediately!
    const bypassMethods = [
      ['ping', {}],
      ['tools/list', {}],
      ['resources/list', {}],
      ['resources/read', { uri: 'file:///demo' }],
      ['resources/templates/list', {}],
      ['prompts/list', {}],
      ['prompts/get', { name: 'demo' }],
      ['logging/setLevel', { level: 'info' }],
      ['completion/complete', { ref: { type: 'ref/prompt', name: 'demo' }, argument: { name: 'x', value: 'a' } }],
    ];

    for (const [method, params] of bypassMethods) {
      const res = await Promise.race([
        h.send(method, params),
        new Promise((_, reject) => setTimeout(() => reject(new Error(`${method} was HoL-blocked`)), 400)),
      ]);
      assert.ok(res.result, `${method} must return a result immediately while shards are blocked`);
      if (method === 'tools/list') {
        assert.ok(res.result.tools.some((t) => t.name === 'click'));
      } else {
        assert.equal(res.result.echoMethod, method);
      }
    }

    // notifications/cancelled for upstream-in-flight id 50 MUST dispatch upstream IMMEDIATELY (not queued!)
    h.notify('notifications/cancelled', { requestId: 50, reason: 'Cancel upstream read' });
    await new Promise((r) => setTimeout(r, 20));
    const forwardedCancel50 = upstreamMsgs.filter(
      (m) => m.method === 'notifications/cancelled' && m.params?.requestId === 50,
    );
    assert.equal(forwardedCancel50.length, 1, 'cancel for upstream request must forward immediately');

    // notifications/cancelled for in-preflight id 101 aborts locally and MUST NOT forward upstream!
    h.notify('notifications/cancelled', { requestId: 101, reason: 'Cancel preflight click' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(preflightAborted, true, 'in-flight preflight must abort immediately');
    assert.equal(
      upstreamMsgs.some((m) => m.method === 'notifications/cancelled' && m.params?.requestId === 101),
      false,
      'cancel for preflight request must NOT forward upstream',
    );
    void pDefaultClick;

    // notifications/cancelled for in-wait_for_user_step id 100 aborts locally and MUST NOT forward upstream!
    h.notify('notifications/cancelled', { requestId: 100, reason: 'Cancel guided step' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(waitStepAborted, true, 'in-flight wait_for_user_step must abort immediately');
    assert.equal(
      upstreamMsgs.some((m) => m.method === 'notifications/cancelled' && m.params?.requestId === 100),
      false,
      'cancel for wait_for_user_step must NOT forward upstream',
    );
    void pWait;
    releaseWaitStep?.();
    releasePreflight?.();
  } finally {
    h.proxy.close();
  }
});

test('2. P1-1: dispatchShards isolates concurrent conversations/sessions while preserving strict per-shard FIFO ordering', async () => {
  const upstreamOrder = [];
  let releaseChatAWait;
  let releaseChatGPreflight;

  const h = createProxyHarness({
    profile: 'desktop+browser',
    extraTools: 'browser',
    binaryPath: '/fake/cua-driver',
    onWaitForUserStep: (payload) =>
      new Promise((resolve) => {
        if (payload.conversationId === 'conv-a') {
          releaseChatAWait = () => resolve({ ok: true, outcome: 'next' });
          return;
        }
        resolve({ ok: true, outcome: 'next' });
      }),
    onPreflight: async (payload) => {
      if (payload.conversationId === 'conv-g') {
        await new Promise((resolve) => {
          releaseChatGPreflight = resolve;
        });
      }
      return { reachable: true, allow: true };
    },
    spawnFn: () =>
      createFakeUpstream((msg, proc) => {
        if (msg.method === 'initialize') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'cua-driver', version: '0.77.1' } },
            })}\n`,
          );
          return;
        }
        if (msg.method === 'tools/call') {
          upstreamOrder.push(`${msg.id}:${msg.params.name}`);
          const sc =
            msg.params.name === 'get_browser_state'
              ? { ok: true, target_id: 'target-f', pid: 400, window_id: 500 }
              : { ok: true, id: msg.id };
          proc.stdout.write(
            `${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { structuredContent: sc } })}\n`,
          );
        }
      }),
  });

  try {
    await h.send('initialize', { protocolVersion: '2024-11-05' });

    // Seed browserTargetMap for conv-f and sessionTargets for conv-g before blocking Chat A.
    await h.sendWithId(10, 'tools/call', {
      name: 'get_browser_state',
      arguments: { pid: 400, window_id: 500, conversation_id: 'conv-f' },
    });
    await h.sendWithId(11, 'tools/call', {
      name: 'get_window_state',
      arguments: { pid: 701, window_id: 801, session: 'sess-g', conversation_id: 'conv-g' },
    });
    upstreamOrder.length = 0;

    // 1. Block Chat A on wait_for_user_step (id 20) and pipeline a click (id 21) + read (id 22) behind it in Chat A!
    const pAWait = h.sendWithId(20, 'tools/call', {
      name: 'wait_for_user_step',
      arguments: { instruction: 'Wait in Chat A', conversation_id: 'conv-a' },
    });
    const pAClick = h.sendWithId(21, 'tools/call', {
      name: 'click',
      arguments: { x: 1, y: 1, conversation_id: 'conv-a' },
    });
    const pARead = h.sendWithId(22, 'tools/call', {
      name: 'get_window_state',
      arguments: { pid: 1, window_id: 2, conversation_id: 'conv-a' },
    });
    await new Promise((r) => setTimeout(r, 25));

    // 2. Concurrent chats on DIFFERENT shards MUST NOT be blocked by Chat A!
    const pB = h.sendWithId(30, 'tools/call', {
      name: 'click',
      arguments: { x: 5, y: 5, conversation_id: 'conv-b' },
    });
    const pC = h.sendWithId(31, 'tools/call', {
      name: 'click',
      arguments: { x: 6, y: 6, session: 'sess-c' },
    });
    const pD = h.sendWithId(32, 'tools/call', {
      name: 'click',
      arguments: { x: 7, y: 7 },
      _meta: { conversationId: 'conv-d' },
    });
    const pE = h.sendWithId(33, 'tools/call', {
      name: 'browser',
      arguments: { action: 'browser_cdp', arguments: { conversation_id: 'conv-e', target_id: 't-e', method: 'Page.reload' } },
    });
    // Chat F omits conversation_id and uses only target_id cached in browserTargetMap -> resolves to conv-f!
    const pF = h.sendWithId(34, 'tools/call', {
      name: 'browser_cdp',
      arguments: { target_id: 'target-f', tab_id: 'tab-1', method: 'Page.reload' },
    });

    const [rB, rC, rD, rE, rF] = await Promise.race([
      Promise.all([pB, pC, pD, pE, pF]),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Other shards were HoL-blocked by Chat A')), 500)),
    ]);
    assert.equal(rB.result.structuredContent.ok, true);
    assert.equal(rC.result.structuredContent.ok, true);
    assert.equal(rD.result.structuredContent.ok, true);
    assert.equal(rE.result.structuredContent.ok, true);
    assert.equal(rF.result.structuredContent.ok, true);

    // Chat A's queued calls (21, 22) MUST STILL be waiting behind wait_for_user_step (20)!
    assert.equal(upstreamOrder.includes('21:click'), false, 'Chat A click must stay queued behind Chat A wait_for_user_step');
    assert.equal(upstreamOrder.includes('22:get_window_state'), false, 'Chat A read must stay queued behind Chat A click');

    // 3. Session-to-conversation shard affinity: Chat G blocks on conv-g; follow-up with ONLY session:'sess-g'
    // maps to the SAME shard 'conv-g' and waits in strict FIFO order!
    const pGWrite = h.sendWithId(40, 'tools/call', {
      name: 'click',
      arguments: { x: 9, y: 9, conversation_id: 'conv-g' },
    });
    const pGReadBySession = h.sendWithId(41, 'tools/call', {
      name: 'get_window_state',
      arguments: { session: 'sess-g' },
    });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(
      upstreamOrder.includes('41:get_window_state'),
      false,
      'follow-up call using cached session must stay FIFO behind its conversation shard write',
    );
    releaseChatGPreflight();
    await Promise.all([pGWrite, pGReadBySession]);
    assert.ok(
      upstreamOrder.indexOf('40:click') < upstreamOrder.indexOf('41:get_window_state'),
      'Chat G write must execute before Chat G session-mapped read',
    );

    // 4. Release Chat A -> queued click (21) then read (22) execute in exact FIFO order!
    releaseChatAWait();
    const [rAWait, rAClick, rARead] = await Promise.all([pAWait, pAClick, pARead]);
    assert.equal(rAWait.result.structuredContent.outcome, 'next');
    assert.equal(rAClick.result.structuredContent.ok, true);
    assert.equal(rARead.result.structuredContent.ok, true);
    assert.ok(
      upstreamOrder.indexOf('21:click') < upstreamOrder.indexOf('22:get_window_state'),
      'Chat A click must execute strictly before Chat A get_window_state',
    );
  } finally {
    h.proxy.close();
  }
});

test('3. P1-2: transcript-attribution extracts packed apps/computer/browser/recording identifiers and resolves callers accurately', () => {
  // 3a. Direct unit checks on extractArgIdentifiers for packed tools
  assert.deepEqual(extractArgIdentifiers({ select: 5001 }, 'apps'), {
    session: '',
    pid: 5001,
    windowId: null,
    app: '',
  });
  assert.deepEqual(extractArgIdentifiers({ launch: 'Calculator' }, 'apps'), {
    session: '',
    pid: null,
    windowId: null,
    app: 'Calculator',
  });
  assert.deepEqual(extractArgIdentifiers({ select: 0, launch: '   ' }, 'apps'), {
    session: '',
    pid: null,
    windowId: null,
    app: '',
  });
  assert.deepEqual(extractArgIdentifiers({ select: true }, 'apps'), {
    session: '',
    pid: null,
    windowId: null,
    app: '',
  });
  assert.deepEqual(extractArgIdentifiers({ window: 9001 }, 'computer'), {
    session: '',
    pid: null,
    windowId: 9001,
    app: '',
  });
  assert.deepEqual(
    extractArgIdentifiers(
      {
        action: 'browser_click',
        arguments: { session: 'web-a', pid: 4001, window_id: 8001, bundle_id: 'com.google.Chrome' },
      },
      'browser',
    ),
    {
      session: 'web-a',
      pid: 4001,
      windowId: 8001,
      app: 'com.google.Chrome',
    },
  );
  assert.deepEqual(
    extractArgIdentifiers(
      {
        action: 'start',
        arguments: { session: 'rec-b', pid: 4002, windowId: 8002, app_name: 'Notes' },
      },
      'recording',
    ),
    {
      session: 'rec-b',
      pid: 4002,
      windowId: 8002,
      app: 'Notes',
    },
  );
  assert.deepEqual(
    extractArgIdentifiers(
      {
        action: 'browser_navigate',
        arguments: JSON.stringify({ session: 'web-json', app: 'Safari' }),
      },
      'browser',
    ),
    {
      session: 'web-json',
      pid: null,
      windowId: null,
      app: 'Safari',
    },
  );

  // 3b. Full resolveCallerConversationFromTranscripts across competing packed transcripts
  const dir = makeTempDir();
  clearTranscriptAttributionCache();
  try {
    const brainDir = join(dir, 'brain');
    const now = Date.now();
    const convA = '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const convB = '22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const convC = '33333333-cccc-4ccc-8ccc-cccccccccccc';

    writeTranscriptLines(
      brainDir,
      convA,
      [
        JSON.stringify({
          step_index: 10,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(now - 3_000).toISOString(),
          tool_calls: [
            {
              name: 'call_mcp_tool',
              args: {
                ServerName: '"agy-computer-use"',
                ToolName: '"apps"',
                Arguments: JSON.stringify({ select: 5001 }),
              },
            },
          ],
        }),
        JSON.stringify({
          step_index: 11,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(now - 2_000).toISOString(),
          tool_calls: [
            {
              name: 'call_mcp_tool',
              args: {
                ServerName: '"agy-computer-use"',
                ToolName: '"computer"',
                Arguments: JSON.stringify({ window: 9001 }),
              },
            },
          ],
        }),
        JSON.stringify({
          step_index: 12,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(now - 1_500).toISOString(),
          tool_calls: [
            {
              name: 'call_mcp_tool',
              args: {
                ServerName: '"agy-computer-use"',
                ToolName: '"browser"',
                Arguments: JSON.stringify({
                  action: 'browser_navigate',
                  arguments: { session: 'web-alpha', pid: 3001, bundle_id: 'com.google.Chrome' },
                }),
              },
            },
          ],
        }),
      ],
      new Date(now - 1_500),
    );

    writeTranscriptLines(
      brainDir,
      convB,
      [
        JSON.stringify({
          step_index: 20,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(now - 1_000).toISOString(),
          tool_calls: [
            {
              name: 'mcp_agy-computer-use_apps',
              args: { launch: '"com.apple.calculator"' },
            },
          ],
        }),
        JSON.stringify({
          step_index: 21,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(now - 800).toISOString(),
          tool_calls: [
            {
              name: 'mcp_agy-computer-use_recording',
              args: {
                action: '"start"',
                arguments: JSON.stringify({ session: 'rec-beta', window_id: 7777, app_name: 'Finder' }),
              },
            },
          ],
        }),
      ],
      new Date(now - 800),
    );

    writeTranscriptLines(
      brainDir,
      convC,
      [
        JSON.stringify({
          step_index: 30,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(now - 500).toISOString(),
          tool_calls: [
            {
              name: 'call_mcp_tool',
              args: {
                ServerName: '"agy-computer-use"',
                ToolName: '"apps"',
                Arguments: JSON.stringify({ select: 6001 }),
              },
            },
          ],
        }),
      ],
      new Date(now - 500),
    );

    // apps({ select: 5001 }) -> convA (not newer convC with select: 6001)
    assert.equal(
      resolveCallerConversationFromTranscripts({ tool: 'apps', pid: 5001, brainDir, now }),
      convA,
    );
    // apps({ select: 6001 }) -> convC
    assert.equal(
      resolveCallerConversationFromTranscripts({ tool: 'apps', pid: 6001, brainDir, now }),
      convC,
    );
    // apps({ launch: 'com.apple.calculator' }) matches localized app query '计算器' -> convB
    assert.equal(
      resolveCallerConversationFromTranscripts({ tool: 'apps', app: '计算器', brainDir, now }),
      convB,
    );
    // computer({ window: 9001 }) -> convA
    assert.equal(
      resolveCallerConversationFromTranscripts({ tool: 'computer', windowId: 9001, brainDir, now }),
      convA,
    );
    // Follow-up computer({}) carrying inherited pid=6001 resolves via packed `apps({ select: 6001 })` seed -> convC!
    assert.equal(
      resolveCallerConversationFromTranscripts({ tool: 'computer', pid: 6001, brainDir, now }),
      convC,
    );
    // Follow-up computer({}) carrying inherited app='计算器' resolves via `apps({ launch })` seed -> convB!
    assert.equal(
      resolveCallerConversationFromTranscripts({ tool: 'computer', app: '计算器', brainDir, now }),
      convB,
    );
    // browser nested session/app/pid -> convA
    assert.equal(
      resolveCallerConversationFromTranscripts({ tool: 'browser', session: 'web-alpha', brainDir, now }),
      convA,
    );
    assert.equal(
      resolveCallerConversationFromTranscripts({ tool: 'browser', pid: 3001, app: 'Google Chrome', brainDir, now }),
      convA,
    );
    // recording nested session & windowId -> convB
    assert.equal(
      resolveCallerConversationFromTranscripts({ tool: 'recording', session: 'rec-beta', brainDir, now }),
      convB,
    );
    assert.equal(
      resolveCallerConversationFromTranscripts({ tool: 'recording', windowId: 7777, app: 'Finder', brainDir, now }),
      convB,
    );
  } finally {
    clearTranscriptAttributionCache();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('4. P1-4 (Proxy half): meta.resumeNote is delivered on isError, ended, and cursor-probe paths without duplication', async () => {
  // 4a. Legacy mode: isError:true (stale_revision), isError:false with cursor probe (no duplication!), and missing content array
  let cursorProbesSent = 0;
  let nextMode = 'stale_error';
  const hLegacy = createProxyHarness({
    profile: 'desktop',
    binaryPath: '/fake/cua-driver',
    onToolActivity: () => {},
    onPreflight: async () => ({ reachable: true, allow: true, note: 'Completed 2FA manually' }),
    spawnFn: () =>
      createFakeUpstream((msg, proc) => {
        if (msg.method === 'initialize') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'cua-driver', version: '0.76.0' } },
            })}\n`,
          );
          return;
        }
        if (msg.method === 'tools/call') {
          if (msg.params.name === 'get_agent_cursor_state') {
            cursorProbesSent += 1;
            proc.stdout.write(
              `${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: { structuredContent: { position: { x: 100, y: 200 } } },
              })}\n`,
            );
            return;
          }
          if (nextMode === 'stale_error') {
            proc.stdout.write(
              `${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: {
                  isError: true,
                  content: [{ type: 'text', text: 'stale_revision: window mutated during takeover' }],
                  structuredContent: { code: 'stale_revision' },
                },
              })}\n`,
            );
            return;
          }
          if (nextMode === 'cursor_ok') {
            proc.stdout.write(
              `${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: {
                  isError: false,
                  content: [{ type: 'text', text: 'clicked ok' }],
                },
              })}\n`,
            );
            return;
          }
          // Missing content array (structuredContent only) + isError: true
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                isError: true,
                structuredContent: { code: 'ELEMENT_NOT_FOUND' },
              },
            })}\n`,
          );
        }
      }),
  });

  try {
    await hLegacy.send('initialize', { protocolVersion: '2024-11-05' });

    // Case A: isError: true (stale_revision after Takeover) STILL receives [User note on resume]!
    nextMode = 'stale_error';
    const errRes = await hLegacy.send('tools/call', {
      name: 'click',
      arguments: { pid: 10, window_id: 20, x: 50, y: 50 },
    });
    assert.equal(errRes.result.isError, true);
    assert.equal(errRes.result.structuredContent.code, 'stale_revision');
    const errNotes = errRes.result.content.filter((c) => c.text === '[User note on resume]: Completed 2FA manually');
    assert.equal(errNotes.length, 1, 'isError response must receive [User note on resume] exactly once');

    // Case B: CURSOR_ACTION_TOOLS early-return probeAgentCursorState branch delivers note ONCE and still probes cursor!
    nextMode = 'cursor_ok';
    const okRes = await hLegacy.send('tools/call', {
      name: 'click',
      arguments: { pid: 10, window_id: 20, x: 50, y: 50 },
    });
    assert.equal(okRes.result.isError, false);
    const okNotes = okRes.result.content.filter((c) => c.text === '[User note on resume]: Completed 2FA manually');
    assert.equal(okNotes.length, 1, 'cursor-probe early-return branch must deliver note exactly once');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(cursorProbesSent, 1, 'cursor probe must still fire on early-return branch');

    // Case C: Missing content array creates content with resume note cleanly
    nextMode = 'no_content_err';
    const noContentRes = await hLegacy.send('tools/call', {
      name: 'type_text',
      arguments: { pid: 10, window_id: 20, text: 'hello' },
    });
    assert.equal(noContentRes.result.isError, true);
    assert.deepEqual(noContentRes.result.content, [
      { type: 'text', text: '[User note on resume]: Completed 2FA manually' },
    ]);
  } finally {
    hLegacy.proxy.close();
  }

  // 4b. Packed mode: ended:true tool call (computer with stop:true + actions) ALSO receives [User note on resume]!
  const hPacked = createProxyHarness({
    profile: 'packed',
    binaryPath: '/fake/cua-driver-077',
    onPreflight: async () => ({ reachable: true, allow: true, note: 'All set, wrap up' }),
    spawnFn: () =>
      createFakeUpstream((msg, proc) => {
        if (msg.method === 'initialize') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'cua-driver', version: '0.77.1' } },
            })}\n`,
          );
          return;
        }
        if (msg.method === 'tools/call') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { isError: false, content: [{ type: 'text', text: 'Stopped.' }] },
            })}\n`,
          );
        }
      }),
  });

  try {
    await hPacked.send('initialize', { protocolVersion: '2024-11-05' });
    const endedRes = await hPacked.send('tools/call', {
      name: 'computer',
      arguments: { stop: true, actions: [{ click: { point: [10, 10] } }], conversation_id: 'conv-end' },
    });
    const endedNotes = endedRes.result.content.filter((c) => c.text === '[User note on resume]: All set, wrap up');
    assert.equal(endedNotes.length, 1, 'ended tools/call response must still receive [User note on resume]');
  } finally {
    hPacked.proxy.close();
  }
});

test('5. P1-6: strips top-level & nested conversation_id/_conversation_id and top-level session on packed browser while preserving arguments.session and attributing before strip', async () => {
  const upstreamCalls = [];
  const activities = [];
  const preflights = [];

  const h = createProxyHarness({
    profile: 'packed+browser',
    binaryPath: '/fake/cua-driver-088',
    onToolActivity: (ev) => activities.push(ev),
    onPreflight: async (payload) => {
      preflights.push(payload);
      return { reachable: true, allow: true };
    },
    spawnFn: () =>
      createFakeUpstream((msg, proc) => {
        if (msg.method === 'initialize') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'cua-driver', version: '0.88.2' } },
            })}\n`,
          );
          return;
        }
        if (msg.method === 'tools/call') {
          upstreamCalls.push(msg.params);
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { isError: false, content: [{ type: 'text', text: 'ok' }] },
            })}\n`,
          );
        }
      }),
  });

  try {
    await h.send('initialize', { protocolVersion: '2024-11-05' });

    // 1. browser with nested conversation_id + _conversation_id + session, and top-level session + conversation_id
    await h.send('tools/call', {
      name: 'browser',
      arguments: {
        action: 'browser_cdp',
        conversation_id: 'conv-top',
        session: 'top-strip-me',
        arguments: {
          conversation_id: 'conv-nested',
          _conversation_id: 'conv-nested-2',
          session: 'keep-browser-session',
          target_id: 'tab-1',
          method: 'Page.reload',
        },
      },
    });

    assert.equal(upstreamCalls.length, 1);
    assert.deepEqual(upstreamCalls[0], {
      name: 'browser',
      arguments: {
        action: 'browser_cdp',
        arguments: {
          session: 'keep-browser-session',
          target_id: 'tab-1',
          method: 'Page.reload',
        },
      },
    });

    // 2. browser with ONLY nested arguments.conversation_id (no top-level conversation_id) -> extracted BEFORE stripping!
    await h.send('tools/call', {
      name: 'browser',
      arguments: {
        action: 'browser_cdp',
        arguments: {
          conversation_id: 'conv-nested-only',
          session: 'keep-browser-session-2',
          target_id: 'tab-2',
          method: 'Page.reload',
        },
      },
    });

    assert.deepEqual(upstreamCalls[1], {
      name: 'browser',
      arguments: {
        action: 'browser_cdp',
        arguments: {
          session: 'keep-browser-session-2',
          target_id: 'tab-2',
          method: 'Page.reload',
        },
      },
    });
    assert.equal(preflights[1].conversationId, 'conv-nested-only');
    assert.equal(preflights[1].session, 'keep-browser-session-2');
    const nestedStart = activities.find((a) => a.tool === 'browser' && a.phase === 'start' && a.session === 'keep-browser-session-2');
    const nestedFinish = activities.find((a) => a.tool === 'browser' && a.phase === 'finish' && a.session === 'keep-browser-session-2');
    assert.equal(nestedStart?.conversationId, 'conv-nested-only');
    assert.equal(nestedFinish?.conversationId, 'conv-nested-only');

    // 3. Modern 0.88.2 top-level declarative packed browser with _conversation_id + session -> strips both before upstream and attributes before strip!
    await h.send('tools/call', {
      name: 'browser',
      arguments: {
        app: 'Google Chrome',
        pid: 5555,
        window_id: 9002,
        _conversation_id: 'conv-browser-top',
        session: 'top-browser-session',
        steps: [{ click: { selector: '#go' } }],
      },
    });

    assert.deepEqual(upstreamCalls[2], {
      name: 'browser',
      arguments: {
        app: 'Google Chrome',
        pid: 5555,
        window_id: 9002,
        steps: [{ click: { selector: '#go' } }],
      },
    });
    assert.equal(preflights[2].conversationId, 'conv-browser-top');
    assert.equal(preflights[2].session, 'top-browser-session');
    const topStart = activities.find((a) => a.tool === 'browser' && a.phase === 'start' && a.pid === 5555 && a.windowId === 9002);
    const topFinish = activities.find((a) => a.tool === 'browser' && a.phase === 'finish' && a.pid === 5555 && a.windowId === 9002);
    assert.equal(topStart?.conversationId, 'conv-browser-top');
    assert.equal(topStart?.session, 'top-browser-session');
    assert.equal(topFinish?.conversationId, 'conv-browser-top');
  } finally {
    h.proxy.close();
  }
});

test('6. P2-5: packedTargetsByConv scopes per conversation, isolates multi-chat targets, bounds at 32, and commits ONLY on non-error upstream response', async () => {
  const preflights = [];
  let failSelectPid = null;
  let failStopConv = false;
  let allowPreflight = true;

  const h = createProxyHarness({
    profile: 'packed',
    binaryPath: '/fake/cua-driver-077',
    onPreflight: async (payload) => {
      preflights.push(payload);
      if (!allowPreflight) {
        return { reachable: true, allow: false, code: 'GUARDRAIL_DENIED', error: 'Denied by user' };
      }
      return { reachable: true, allow: true };
    },
    spawnFn: () =>
      createFakeUpstream((msg, proc) => {
        if (msg.method === 'initialize') {
          proc.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'cua-driver', version: '0.77.1' } },
            })}\n`,
          );
          return;
        }
        if (msg.method === 'tools/call') {
          const args = msg.params.arguments || {};
          if (msg.params.name === 'apps' && args.select === failSelectPid) {
            proc.stdout.write(
              `${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: { isError: true, content: [{ type: 'text', text: `PID ${args.select} not found` }] },
              })}\n`,
            );
            return;
          }
          if (msg.params.name === 'apps' && Number.isInteger(args.select)) {
            const name =
              args.select === 5001
                ? 'Calculator'
                : args.select === 6001
                  ? '1Password'
                  : `App${args.select}`;
            proc.stdout.write(
              `${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: { isError: false, content: [{ type: 'text', text: `Selected ${name} (pid ${args.select}).` }] },
              })}\n`,
            );
            return;
          }
          if (msg.params.name === 'computer' && args.stop === true) {
            proc.stdout.write(
              `${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: { isError: failStopConv, content: [{ type: 'text', text: failStopConv ? 'stop failed' : 'Stopped.' }] },
              })}\n`,
            );
            return;
          }
          if (msg.params.name === 'computer') {
            const wid = args.window || 0;
            proc.stdout.write(
              `${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: {
                  ...(wid ? { _meta: { 'ai.cua/live': { window: wid } } } : {}),
                  isError: false,
                  content: [{ type: 'text', text: wid ? `Current view 1 · window ${wid}` : 'ok' }],
                },
              })}\n`,
            );
            return;
          }
          proc.stdout.write(
            `${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { isError: false, content: [{ type: 'text', text: 'ok' }] } })}\n`,
          );
        }
      }),
  });

  try {
    await h.send('initialize', { protocolVersion: '2024-11-05' });

    // 1. Strict conversation isolation: explicit conv-a MUST NOT inherit '__default__' target,
    // and unscoped calls MUST NOT inherit a conversation-scoped entry!
    await h.send('tools/call', { name: 'apps', arguments: { select: 5001 } });
    await h.send('tools/call', {
      name: 'computer',
      arguments: { view: 1, window: 9001, actions: [{ click: { point: [10, 10] } }], conversation_id: 'conv-a' },
    });
    assert.equal(preflights.at(-1).pid, null, 'explicit conv-a must never inherit __default__ target');
    assert.equal(preflights.at(-1).app, '');

    // Explicitly select Calculator (pid 5001) inside conv-a, and verify conv-c remains isolated
    await h.send('tools/call', { name: 'apps', arguments: { select: 5001, conversation_id: 'conv-a' } });
    await h.send('tools/call', { name: 'computer', arguments: { window: 9001, conversation_id: 'conv-a' } });
    await h.send('tools/call', {
      name: 'computer',
      arguments: { view: 1, actions: [{ click: { point: [11, 11] } }], conversation_id: 'conv-c' },
    });
    assert.equal(preflights.at(-1).pid, null, 'new conv-c must never inherit __default__ or conv-a');
    assert.equal(preflights.at(-1).app, '');

    // 2. Chat B selects 1Password (pid 6001); Chat A remains Calculator (pid 5001, windowId 9001)!
    await h.send('tools/call', { name: 'apps', arguments: { select: 6001, conversation_id: 'conv-b' } });
    await h.send('tools/call', { name: 'computer', arguments: { window: 9002, conversation_id: 'conv-b' } });

    await h.send('tools/call', {
      name: 'computer',
      arguments: { view: 1, actions: [{ click: { point: [20, 20] } }], conversation_id: 'conv-a' },
    });
    assert.equal(preflights.at(-1).pid, 5001);
    assert.equal(preflights.at(-1).app, 'Calculator');
    assert.equal(preflights.at(-1).windowId, 9001);

    await h.send('tools/call', {
      name: 'computer',
      arguments: { view: 1, actions: [{ click: { point: [30, 30] } }], conversation_id: 'conv-b' },
    });
    assert.equal(preflights.at(-1).pid, 6001);
    assert.equal(preflights.at(-1).app, '1Password');
    assert.equal(preflights.at(-1).windowId, 9002);

    // 3. Failed upstream apps({ select: 9999 }) MUST NOT overwrite Chat A's confirmed Calculator target!
    failSelectPid = 9999;
    const failedSelect = await h.send('tools/call', {
      name: 'apps',
      arguments: { select: 9999, conversation_id: 'conv-a' },
    });
    assert.equal(failedSelect.result.isError, true);
    failSelectPid = null;

    await h.send('tools/call', {
      name: 'computer',
      arguments: { view: 1, actions: [{ click: { point: [21, 21] } }], conversation_id: 'conv-a' },
    });
    assert.equal(preflights.at(-1).pid, 5001, 'failed apps select must not clobber confirmed pid');
    assert.equal(preflights.at(-1).app, 'Calculator');
    assert.equal(preflights.at(-1).windowId, 9001);

    // 4. Denied guardrail apps({ launch: '1Password' }) MUST NOT poison Chat A's confirmed Calculator target!
    allowPreflight = false;
    const deniedLaunch = await h.send('tools/call', {
      name: 'apps',
      arguments: { launch: '1Password', conversation_id: 'conv-a' },
    });
    assert.equal(deniedLaunch.result.isError, true);
    assert.equal(deniedLaunch.result.structuredContent.code, 'GUARDRAIL_DENIED');
    allowPreflight = true;

    await h.send('tools/call', {
      name: 'computer',
      arguments: { view: 1, actions: [{ click: { point: [22, 22] } }], conversation_id: 'conv-a' },
    });
    assert.equal(preflights.at(-1).pid, 5001, 'denied launch must not clobber confirmed target');
    assert.equal(preflights.at(-1).app, 'Calculator');

    // 5. Failed computer({ stop: true }) MUST NOT clear Chat A; successful stop clears ONLY Chat A (not Chat B!)
    failStopConv = true;
    const failedStop = await h.send('tools/call', {
      name: 'computer',
      arguments: { stop: true, conversation_id: 'conv-a' },
    });
    assert.equal(failedStop.result.isError, true);
    await h.send('tools/call', {
      name: 'computer',
      arguments: { view: 1, actions: [{ click: { point: [23, 23] } }], conversation_id: 'conv-a' },
    });
    assert.equal(preflights.at(-1).pid, 5001, 'failed stop must not clear Chat A target');

    failStopConv = false;
    await h.send('tools/call', {
      name: 'computer',
      arguments: { stop: true, conversation_id: 'conv-a' },
    });
    await h.send('tools/call', {
      name: 'computer',
      arguments: { view: 1, actions: [{ click: { point: [24, 24] } }], conversation_id: 'conv-a' },
    });
    assert.equal(preflights.at(-1).pid, null, 'successful stop must clear Chat A target');
    assert.equal(preflights.at(-1).app, '');
    await h.send('tools/call', {
      name: 'computer',
      arguments: { view: 1, actions: [{ click: { point: [31, 31] } }], conversation_id: 'conv-b' },
    });
    assert.equal(preflights.at(-1).pid, 6001, 'stopping Chat A must NOT clear Chat B target');
    assert.equal(preflights.at(-1).app, '1Password');

    // 6. Bounded map (max 32 entries): adding 35 conversations evicts oldest cleanly
    for (let i = 1; i <= 35; i += 1) {
      await h.send('tools/call', {
        name: 'apps',
        arguments: { select: 10000 + i, conversation_id: `conv-lru-${i}` },
      });
    }
    await h.send('tools/call', {
      name: 'computer',
      arguments: { view: 1, actions: [{ click: { point: [1, 1] } }], conversation_id: 'conv-lru-35' },
    });
    assert.equal(preflights.at(-1).pid, 10035, 'newest conversation must be retained');
    await h.send('tools/call', {
      name: 'computer',
      arguments: { view: 1, actions: [{ click: { point: [1, 1] } }], conversation_id: 'conv-lru-1' },
    });
    assert.equal(preflights.at(-1).pid, null, 'evicted oldest conversation must return empty target');
  } finally {
    h.proxy.close();
  }
});

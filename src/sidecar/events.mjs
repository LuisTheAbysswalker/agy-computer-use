// Authenticated Server-Sent Events (SSE) broadcast hub for real-time Sidecar updates (`src/sidecar/events.mjs`).

export const MAX_SSE_CLIENTS = 24;
export const MAX_PLUGIN_SSE_CLIENTS = 2;
export const RESERVED_ADMIN_SSE_SLOTS = 4;
export const SSE_HEARTBEAT_MS = 15_000;
export const MAX_CONSECUTIVE_SSE_DROPS = 32;

const SAFE_EVENT_RE = /^[a-z][a-z0-9_-]{0,47}$/i;
const ADMIN_ONLY_EVENTS = new Set(['activity', 'coop', 'guardrail', 'annotations']);
const SENSITIVE_KEYS = new Set([
  'token',
  'adminToken',
  'viewerToken',
  'clipboard',
  'clipboardText',
  'clipboard_text',
  'password',
  'secret',
]);

function scrubSensitivePayload(value, depth = 0) {
  if (depth > 6 || value === null || value === undefined) return value;
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => scrubSensitivePayload(item, depth + 1));
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_KEYS.has(k)) continue;
    out[k] = scrubSensitivePayload(v, depth + 1);
  }
  return out;
}

export function createEventHub({
  maxClients = MAX_SSE_CLIENTS,
  maxPluginClients = MAX_PLUGIN_SSE_CLIENTS,
  adminReservedSlots = null,
  heartbeatMs = SSE_HEARTBEAT_MS,
  maxConsecutiveDrops = MAX_CONSECUTIVE_SSE_DROPS,
  getDefaultConversationId = null,
} = {}) {
  const safeMaxClients =
    Number.isInteger(Number(maxClients)) && Number(maxClients) > 0
      ? Number(maxClients)
      : MAX_SSE_CLIENTS;
  const safeMaxPluginClients =
    Number.isInteger(Number(maxPluginClients)) && Number(maxPluginClients) > 0
      ? Math.min(safeMaxClients, Number(maxPluginClients))
      : Math.min(safeMaxClients, MAX_PLUGIN_SSE_CLIENTS);
  const safeMaxDrops =
    Number.isInteger(Number(maxConsecutiveDrops)) && Number(maxConsecutiveDrops) > 0
      ? Number(maxConsecutiveDrops)
      : MAX_CONSECUTIVE_SSE_DROPS;
  const reservedAdmin =
    adminReservedSlots !== null &&
    adminReservedSlots !== undefined &&
    Number.isInteger(Number(adminReservedSlots)) &&
    Number(adminReservedSlots) >= 0
      ? Math.min(safeMaxClients, Number(adminReservedSlots))
      : safeMaxClients > RESERVED_ADMIN_SSE_SLOTS
        ? RESERVED_ADMIN_SSE_SLOTS
        : Math.floor(safeMaxClients / 2);
  const maxViewerClients = Math.max(0, safeMaxClients - reservedAdmin);

  const clients = new Set();
  let heartbeatTimer = null;
  let eventSeq = 0;
  let closed = false;

  function stopHeartbeatIfIdle() {
    if (clients.size === 0 && heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function removeClient(client) {
    if (!client || client.closed) return;
    client.closed = true;
    client.draining = false;
    if (client.onDrain) {
      client.res?.off?.('drain', client.onDrain);
      client.res?.removeListener?.('drain', client.onDrain);
    }
    clients.delete(client);
    stopHeartbeatIfIdle();
  }

  function destroyClient(client) {
    removeClient(client);
    try {
      client.res?.destroy?.();
    } catch {
      // Ignore teardown errors.
    }
  }

  function evictClient(client, reason = 'superseded') {
    if (!client || client.closed) return;
    const res = client.res;
    try {
      if (!client.draining && res && !res.writableEnded && !res.destroyed) {
        const frame = `id: ${++eventSeq}\nevent: superseded\ndata: ${JSON.stringify({ reason })}\n\n`;
        res.write(frame);
      }
    } catch {
      // Ignore write failures while evicting a stale client.
    }
    removeClient(client);
    try {
      if (res && !res.writableEnded && !res.destroyed) {
        res.end();
      }
    } catch {
      // Ignore teardown errors.
    }
    // Guarantee socket release even if an intermediate proxy (e.g. plugin://) stalls half-open.
    const forceCloseTimer = setTimeout(() => {
      try {
        if (res && !res.destroyed) res.destroy();
      } catch {
        // Ignore teardown errors.
      }
    }, 50);
    forceCloseTimer.unref?.();
  }

  function getPluginClients() {
    const list = [];
    for (const c of clients) {
      if (c.transport === 'plugin') list.push(c);
    }
    return list;
  }

  function writeClientChunk(client, chunk) {
    const res = client?.res;
    if (!client || client.closed || !res || res.writableEnded || res.destroyed) {
      destroyClient(client);
      return false;
    }
    if (client.draining) {
      client.consecutiveDrops += 1;
      if (client.consecutiveDrops >= safeMaxDrops) {
        destroyClient(client);
      }
      return false;
    }
    try {
      const ok = res.write(chunk);
      client.consecutiveDrops = 0;
      if (ok === false) {
        client.draining = true;
        res.once?.('drain', client.onDrain);
      }
      return true;
    } catch {
      destroyClient(client);
      return false;
    }
  }

  function ensureHeartbeat() {
    if (heartbeatTimer || closed || heartbeatMs <= 0) return;
    heartbeatTimer = setInterval(() => {
      for (const client of [...clients]) {
        writeClientChunk(client, ': ping\n\n');
      }
    }, heartbeatMs);
    heartbeatTimer.unref?.();
  }

  function attach(req, res, { conversationId = '', isAdmin = true, transport = 'http', initialPayload = null } = {}) {
    if (closed) {
      return {
        accepted: false,
        status: 503,
        code: 'TOO_MANY_STREAMS',
        error: 'Too many active SSE streams',
      };
    }

    const cleanConvId = String(conversationId || '').trim().slice(0, 128);
    const clientTransport = transport === 'plugin' ? 'plugin' : 'http';

    // Chromium limits HTTP/1.1 connections per origin (including Antigravity's plugin:// scheme) to 6.
    // Enforce a strict cap (default 2) on plugin:// SSE streams with same-conversation replacement + FIFO
    // eviction so stale/leaked proxy sockets can never starve /settings or normal API requests.
    if (clientTransport === 'plugin') {
      if (cleanConvId) {
        for (const existing of getPluginClients()) {
          if (existing.conversationId === cleanConvId) {
            evictClient(existing, 'replaced');
          }
        }
      }
      const remainingPlugin = getPluginClients();
      while (remainingPlugin.length >= safeMaxPluginClients) {
        const oldest = remainingPlugin.shift();
        evictClient(oldest, 'plugin_pool_cap');
      }
    }

    if (clients.size >= safeMaxClients) {
      return {
        accepted: false,
        status: 503,
        code: 'TOO_MANY_STREAMS',
        error: 'Too many active SSE streams',
      };
    }

    const adminClient = Boolean(isAdmin);
    if (!adminClient) {
      let viewerCount = 0;
      for (const c of clients) {
        if (!c.isAdmin) viewerCount += 1;
      }
      if (viewerCount >= maxViewerClients) {
        return {
          accepted: false,
          status: 503,
          code: 'TOO_MANY_STREAMS',
          error: 'Too many active viewer SSE streams',
        };
      }
    }

    res.socket?.setNoDelay?.(true);
    res.socket?.setTimeout?.(0);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    res.flushHeaders?.();

    const client = {
      req,
      res,
      conversationId: cleanConvId,
      isAdmin: adminClient,
      transport: clientTransport,
      closed: false,
      draining: false,
      consecutiveDrops: 0,
      onDrain: null,
    };
    client.onDrain = () => {
      if (client.closed) return;
      client.draining = false;
      client.consecutiveDrops = 0;
    };
    clients.add(client);

    const onDisconnect = () => {
      removeClient(client);
    };
    req.once?.('close', onDisconnect);
    res.once?.('close', onDisconnect);
    res.once?.('error', onDisconnect);

    ensureHeartbeat();

    const connectedData = scrubSensitivePayload({
      ok: true,
      ts: Date.now(),
      conversationId: cleanConvId,
      ...(initialPayload && typeof initialPayload === 'object' ? initialPayload : {}),
    });
    const initFrame = `retry: 2500\nid: ${++eventSeq}\nevent: connected\ndata: ${JSON.stringify(connectedData)}\n\n`;
    if (!writeClientChunk(client, initFrame)) {
      return {
        accepted: false,
        status: 503,
        code: 'STREAM_WRITE_FAILED',
        error: 'Failed writing initial SSE frame',
      };
    }

    return { accepted: true };
  }

  function broadcast(eventType, payloadOrFn = {}, { conversationId = '', adminOnly = false } = {}) {
    if (closed || clients.size === 0) return 0;
    const type = String(eventType || '').trim();
    if (!SAFE_EVENT_RE.test(type)) return 0;

    const targetConvId = String(conversationId || '').trim();
    const isDynamic = typeof payloadOrFn === 'function';
    const restrictToAdmin = Boolean(adminOnly) || ADMIN_ONLY_EVENTS.has(type);
    const defaultConvId =
      typeof getDefaultConversationId === 'function' ? String(getDefaultConversationId() || '').trim() : '';

    let staticAdminFrame = '';
    let staticViewerFrame = '';
    if (!isDynamic) {
      const safePayload = scrubSensitivePayload(payloadOrFn ?? {});
      staticAdminFrame = `id: ${++eventSeq}\nevent: ${type}\ndata: ${JSON.stringify(safePayload)}\n\n`;
      if (type === 'recording') {
        const viewerRec = { active: Boolean(payloadOrFn?.active) };
        staticViewerFrame = `id: ${++eventSeq}\nevent: ${type}\ndata: ${JSON.stringify(viewerRec)}\n\n`;
      } else {
        staticViewerFrame = staticAdminFrame;
      }
    }

    let delivered = 0;
    for (const client of [...clients]) {
      if (restrictToAdmin && !client.isAdmin) continue;
      const effectiveClientConv = client.conversationId || defaultConvId;
      if (targetConvId && effectiveClientConv && targetConvId !== effectiveClientConv) {
        continue;
      }
      if (client.draining) {
        client.consecutiveDrops += 1;
        if (client.consecutiveDrops >= safeMaxDrops) {
          destroyClient(client);
        }
        continue;
      }
      let frame = client.isAdmin ? staticAdminFrame : staticViewerFrame;
      if (isDynamic) {
        let clientPayload;
        try {
          clientPayload = payloadOrFn({ conversationId: client.conversationId, isAdmin: client.isAdmin });
        } catch {
          continue;
        }
        if (clientPayload === null || clientPayload === undefined) continue;
        const shaped =
          type === 'recording' && !client.isAdmin
            ? { active: Boolean(clientPayload?.active) }
            : scrubSensitivePayload(clientPayload);
        frame = `id: ${++eventSeq}\nevent: ${type}\ndata: ${JSON.stringify(shaped)}\n\n`;
      }
      if (writeClientChunk(client, frame)) {
        delivered += 1;
      }
    }
    return delivered;
  }

  function closeAll() {
    closed = true;
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    for (const client of [...clients]) {
      client.closed = true;
      client.draining = false;
      if (client.onDrain) {
        client.res?.off?.('drain', client.onDrain);
        client.res?.removeListener?.('drain', client.onDrain);
      }
      clients.delete(client);
      try {
        if (!client.res.writableEnded && !client.res.destroyed) {
          client.res.end();
        }
      } catch {
        // Ignore teardown errors.
      }
      try {
        client.res.destroy();
      } catch {
        // Ignore teardown errors.
      }
    }
  }

  function getClientCount() {
    return clients.size;
  }

  function getPluginClientCount() {
    let n = 0;
    for (const c of clients) {
      if (c.transport === 'plugin') n += 1;
    }
    return n;
  }

  return {
    attach,
    broadcast,
    closeAll,
    getClientCount,
    getPluginClientCount,
  };
}

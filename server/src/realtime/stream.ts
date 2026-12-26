import { onCommentary, type Commentary } from "../ai/commentary.js";
import { onSummary } from "../ai/summary.js";
import { onChat } from "../modules/chat/router.js";
import { ipKeyGenerator } from "express-rate-limit";
import { env } from "../config/env.js";
import type { Server } from "node:http";
import WebSocket, { WebSocketServer } from "ws";
import { prisma } from "../db/prisma.js";
import { onDelivery, replay, type DeliveryEvent } from "../modules/matches/service.js";
import type { EventBus } from "./bus.js";

function subscription(url: string) {
  if (!url.startsWith("/ws?") || url.length > 1024) return null;
  const query = new URLSearchParams(url.slice(4));
  const id = query.get("matchId") ?? "";
  const since = query.get("since") ?? "0";
  if (!/^[\w-]{1,128}$/.test(id) || !/^[0-9]{1,10}$/.test(since) || Number(since) > 2147483647 ||
      query.size !== (query.has("since") ? 2 : 1)) return null;
  return { id, since: Number(since) };
}

const frames = new WeakMap<DeliveryEvent, string>();
function frame(event: DeliveryEvent, isReplay = false) {
  if (isReplay) {
    const { ball, match, matchId, type } = event;
    const { currentInnings, currentOver, targetRuns, nextOpenOver } = match;
    return JSON.stringify({ type, matchId, ...ball, currentInnings, currentOver, targetRuns, nextOpenOver, match, replayed: true });
  }
  const cached = frames.get(event);
  if (cached) return cached;
  const { ball, match, matchId, type } = event;
  const { currentInnings, currentOver, targetRuns, nextOpenOver } = match;
  const publishedAtMs = Date.now();
  const data = JSON.stringify({ type, matchId, ...ball, currentInnings, currentOver, targetRuns, nextOpenOver, match, publishedAtMs });
  frames.set(event, data);
  return data;
}
const commentaryFrames = new WeakMap<Commentary, string>();
export function serializeCommentary(event: Commentary) {
  const cached = commentaryFrames.get(event);
  if (cached) return cached;
  const data = JSON.stringify(event);
  commentaryFrames.set(event, data);
  return data;
}

export function attachStream(server: Server, heartbeatMs = 30000, maxBytes = 1024 * 1024, bus?: EventBus) {
  const subDelivery = bus ? bus.onDelivery : onDelivery;
  const subCommentary = bus ? bus.onCommentary : onCommentary;
  const subSummary = bus ? bus.onSummary : onSummary;
  const subChat = bus ? bus.onChat : onChat;
  let stopping = false;
  let windowEnd = 0;
  let attempts = 0;
  const peerAttempts = new Map<string, number>();
  const wss = new WebSocketServer({
    server, path: "/ws", maxPayload: 1024, perMessageDeflate: false,
    verifyClient: ({ req }, accept) => {
      const now = performance.now();
      if (now >= windowEnd) {
        windowEnd = now + 60_000;
        attempts = 0;
        peerAttempts.clear();
      }
      const peer = ipKeyGenerator((req.socket.remoteAddress ?? "").replace(/^::ffff:(?=\d)/i, ""));
      const count = peerAttempts.get(peer) ?? 0;
      if (count >= env.WS_ATTEMPTS_PER_PEER || attempts >= env.WS_ATTEMPTS_GLOBAL) {
        return accept(false, 429, "Too Many Requests");
      }
      attempts++;
      peerAttempts.set(peer, count + 1);
      if (req.headers.origin !== undefined && !env.corsOrigins.includes(req.headers.origin)) {
        return accept(false, 403, "Forbidden");
      }
      if (stopping || wss.clients.size >= env.WS_MAX_CONNECTIONS) {
        return accept(false, 503, "Service Unavailable");
      }
      accept(true);
    },
  });

  // At most one queue entry per admitted socket. Keep the slot until its current DB work returns.
  let activeReplays = 0;
  const replayQueue = new Set<() => void>();
  function drainReplays() {
    while (!stopping && activeReplays < env.WS_MAX_REPLAYS) {
      const start = replayQueue.values().next().value;
      if (!start) return;
      replayQueue.delete(start);
      start();
    }
  }
  const waiting = new WeakSet<WebSocket>();
  const heartbeat = setInterval(() => {
    for (const socket of wss.clients) {
      if (waiting.has(socket)) socket.terminate();
      else if (socket.readyState === WebSocket.OPEN) {
        waiting.add(socket);
        socket.ping();
      }
    }
  }, heartbeatMs);

  wss.on("connection", (socket, request) => {
    socket.on("error", () => socket.terminate());
    socket.on("pong", () => waiting.delete(socket));
    socket.on("message", () => socket.close(1008, "Read only"));
    const params = subscription(request.url ?? "");
    if (!params) return socket.close(4400, "Invalid subscription");
    const { id, since } = params;
    let cursor = since;
    let replaying = true;
    const pending = new Map<number, DeliveryEvent>();
    const open = () => socket.readyState === WebSocket.OPEN;
    const updates = new Map<number,string>();
    function sendUpdate(data:string) {
      if (socket.bufferedAmount+Buffer.byteLength(data)>maxBytes) socket.close(1013,"Commentary backlog");
      else socket.send(data);
    }
    socket.once("close",subCommentary(event=>{
      if (!open() || event.matchId!==id) return;
      const data = serializeCommentary(event);
      if (event.seq<=cursor) sendUpdate(data);
      else updates.set(event.seq,data);
      if (updates.size>512) socket.close(1013,"Commentary overflow");
    }));
    socket.once("close",subSummary(event=>{
      if (!open() || event.matchId!==id || replaying) return;
      const data = JSON.stringify(event);
      if (socket.bufferedAmount+Buffer.byteLength(data)>maxBytes) socket.close(1013,"Summary backlog");
      else socket.send(data);
    }));
    function send(event: DeliveryEvent, isReplay = false) {
      if (event.seq !== cursor + 1) throw new Error("Sequence gap");
      const data = frame(event, isReplay);
      const board = event.settlement && JSON.stringify(event.settlement);
      if (socket.bufferedAmount + Buffer.byteLength(data) + Buffer.byteLength(board ?? "") > maxBytes) {
        socket.close(1013, "Reconnect from last received sequence");
        return;
      }
      socket.send(data);
      cursor = event.seq;
      pending.delete(cursor);
      if (board) socket.send(board);
      const update = updates.get(cursor);
      if (update) sendUpdate(update);
      updates.delete(cursor);
    }

    // Register before the first await, including the match lookup.
    const unsubscribe = subDelivery(event => {
      if (!open() || event.matchId !== id || event.seq <= cursor) return;
      if (!replaying && event.seq === cursor + 1) return send(event);
      pending.set(event.seq, event);
      if (pending.size > 512) return socket.close(1013, "Replay overflow");
      // Concurrent transaction callbacks can arrive in reverse commit order.
      if (!replaying) queueReplay();
    });
    socket.once("close", unsubscribe);
    if (bus) {
      socket.once("close", bus.onReconnect(() => {
        if (open() && !replaying) queueReplay();
      }));
    }
    // The browser reloads the latest chat window on ready, covering replay.
    socket.once("close", subChat((matchId, data) => {
      if (matchId !== id || !open() || replaying) return;
      if (socket.bufferedAmount + Buffer.byteLength(data) > maxBytes) {
        socket.close(1013, "Chat backlog");
        return;
      }
      socket.send(data);
    }));

    const startReplay = () => {
      activeReplays++;
      void catchUp().finally(() => {
        activeReplays--;
        drainReplays();
      });
    };
    socket.once("close", () => {
      replayQueue.delete(startReplay);
      pending.clear();
      updates.clear();
    });

    function queueReplay() {
      if (stopping || !open()) return;
      replaying = true;
      replayQueue.add(startReplay);
      drainReplays();
    }

    async function catchUp() {
      try {
        const match = await prisma.match.findUnique({ where: { id } });
        if (!open()) return;
        if (!match) return socket.close(4404, "Match not found");
        if (cursor > match.lastSeq) return socket.close(4400, "Future sequence");
        for await (const event of replay(match, cursor, open)) {
          if (!open()) return;
          const liveEvent = pending.get(event.seq);
          send(liveEvent ?? event, !liveEvent);
          if (!open()) return;
        }
        if (!open()) return;
        // No await between draining the sorted buffer and switching to live.
        for (const seq of [...pending.keys()].sort((a, b) => a - b)) {
          if (seq <= cursor) continue;
          if (seq !== cursor + 1) {
            // A commit after the snapshot may arrive before its predecessor's callback.
            replayQueue.add(startReplay);
            return;
          }
          send(pending.get(seq)!);
          if (!open()) return;
        }
        pending.clear();
        replaying = false;
        socket.send(JSON.stringify({ type: "match_state", event: "ready", matchId: id, lastSeq: cursor }));
      } catch {
        socket.close(1011, "Replay unavailable");
      }
    }
    queueReplay();
  });

  return () => new Promise<void>(resolve => {
    stopping = true;
    replayQueue.clear();
    peerAttempts.clear();
    clearInterval(heartbeat);
    const deadline = setTimeout(() => {
      for (const socket of wss.clients) socket.terminate();
    }, 1500);
    wss.close(() => { clearTimeout(deadline); resolve(); });
    for (const socket of wss.clients) socket.close(1001, "Server stopping");
  });
}

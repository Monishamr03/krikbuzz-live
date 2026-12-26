import { randomUUID } from "node:crypto";
import { createClient } from "redis";
import type { Commentary } from "../ai/commentary.js";
import type { SummaryEvent } from "../ai/summary.js";
import type { DeliveryEvent } from "../modules/matches/service.js";
import { diagnostic, safeError } from "../runtime/monitor.js";

export type BusStatus = {
  mode: "local" | "redis";
  connected: boolean;
  reconnecting: boolean;
  droppedMessages: number;
  instanceId: string;
};

export type BusEnvelope =
  | { origin: string; kind: "delivery"; matchId: string; event: DeliveryEvent }
  | { origin: string; kind: "commentary"; matchId: string; event: Commentary }
  | { origin: string; kind: "summary"; matchId: string; event: SummaryEvent }
  | { origin: string; kind: "chat"; matchId: string; frame: string };

export interface PubSubClient {
  isOpen?: boolean;
  isReady?: boolean;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  connect(): Promise<unknown>;
  quit(): Promise<unknown>;
  publish(channel: string, message: string): Promise<unknown>;
  pSubscribe(pattern: string, listener: (message: string, channel: string) => void): Promise<unknown>;
  pUnsubscribe(pattern: string): Promise<unknown>;
}

export interface EventBus {
  readonly instanceId: string;
  readonly mode: "local" | "redis";
  onDelivery(listener: (event: DeliveryEvent) => void): () => void;
  onCommentary(listener: (event: Commentary) => void): () => void;
  onSummary(listener: (event: SummaryEvent) => void): () => void;
  onChat(listener: (matchId: string, frame: string) => void): () => void;
  onReconnect(listener: () => void): () => void;
  publishDelivery(event: DeliveryEvent, fromLocal?: boolean): void;
  publishCommentary(event: Commentary, fromLocal?: boolean): void;
  publishSummary(event: SummaryEvent, fromLocal?: boolean): void;
  publishChat(matchId: string, frame: string, fromLocal?: boolean): void;
  status(): BusStatus;
  close(): Promise<void>;
}

const channelPrefix = "krikbuzz:match:";
const channelPattern = `${channelPrefix}*`;
const maxQueueSize = 512;

export function channelForMatch(matchId: string) {
  return `${channelPrefix}${matchId}`;
}

export function createEventBus(options?: {
  redisUrl?: string;
  instanceId?: string;
  createClients?: (url: string) => { pub: PubSubClient; sub: PubSubClient };
}): EventBus {
  const instanceId = options?.instanceId ?? randomUUID();
  const redisUrl = options?.redisUrl?.trim() || undefined;
  const mode: "local" | "redis" = redisUrl ? "redis" : "local";

  const deliveryListeners = new Set<(event: DeliveryEvent) => void>();
  const commentaryListeners = new Set<(event: Commentary) => void>();
  const summaryListeners = new Set<(event: SummaryEvent) => void>();
  const chatListeners = new Set<(matchId: string, frame: string) => void>();
  const reconnectListeners = new Set<() => void>();
  let hasConnectedOnce = false;

  // Lightweight local dedupe cache keyed per match to suppress duplicate
  // remote deliveries if a broker replays the same frame during reconnect.
  const seenDeliveries = new Map<string, Set<number>>();
  function markDeliverySeen(matchId: string, seq: number): boolean {
    let set = seenDeliveries.get(matchId);
    if (!set) {
      set = new Set<number>();
      seenDeliveries.set(matchId, set);
    }
    if (set.has(seq)) return false;
    set.add(seq);
    if (set.size > 512) {
      const oldest = set.values().next().value;
      if (oldest !== undefined) set.delete(oldest);
    }
    return true;
  }

  let connected = mode === "local";
  let reconnecting = false;
  let pubReady = false;
  let subReady = false;
  let closed = false;
  let droppedMessages = 0;
  let draining = false;
  const queue: { channel: string; payload: string }[] = [];

  let pub: PubSubClient | undefined;
  let sub: PubSubClient | undefined;

  function updateConnected() {
    connected = mode === "local" ? true : pubReady && subReady;
  }

  function dispatchLocal(env: BusEnvelope) {
    if (env.kind === "delivery") {
      if (!markDeliverySeen(env.matchId, env.event.seq)) return;
      for (const listener of deliveryListeners) {
        try { listener(env.event); } catch (error) {
          diagnostic("Bus delivery listener failed", { stage: "bus.delivery_notify", matchId: env.matchId, seq: env.event.seq, ...safeError(error) });
        }
      }
      return;
    }
    if (env.kind === "commentary") {
      for (const listener of commentaryListeners) {
        try { listener(env.event); } catch (error) {
          diagnostic("Bus commentary listener failed", { stage: "bus.commentary_notify", matchId: env.matchId, seq: env.event.seq, ...safeError(error) });
        }
      }
      return;
    }
    if (env.kind === "summary") {
      for (const listener of summaryListeners) {
        try { listener(env.event); } catch (error) {
          diagnostic("Bus summary listener failed", { stage: "bus.summary_notify", matchId: env.matchId, ...safeError(error) });
        }
      }
      return;
    }
    for (const listener of chatListeners) {
      try { listener(env.matchId, env.frame); } catch (error) {
        diagnostic("Bus chat listener failed", { stage: "bus.chat_notify", matchId: env.matchId, ...safeError(error) });
      }
    }
  }

  async function drain() {
    if (draining || !pub || closed) return;
    draining = true;
    try {
      while (queue.length && !closed && pubReady) {
        const item = queue.shift()!;
        try {
          await pub.publish(item.channel, item.payload);
        } catch (error) {
          droppedMessages++;
          diagnostic("Redis publish failed", { stage: "bus.redis_publish", ...safeError(error) });
          break;
        }
      }
    } finally {
      draining = false;
    }
  }

  function enqueueRemote(envelope: BusEnvelope) {
    if (mode !== "redis" || closed) return;
    if (queue.length >= maxQueueSize) {
      queue.shift();
      droppedMessages++;
      diagnostic("Redis publish queue overflow; dropped oldest event", { stage: "bus.queue_overflow", matchId: envelope.matchId });
    }
    queue.push({ channel: channelForMatch(envelope.matchId), payload: JSON.stringify(envelope) });
    if (pubReady) void drain();
  }

  function handleIncoming(message: string, channel: string) {
    if (closed || !channel.startsWith(channelPrefix)) return;
    const channelMatchId = channel.slice(channelPrefix.length);
    let envelope: BusEnvelope;
    try {
      envelope = JSON.parse(message) as BusEnvelope;
    } catch {
      return;
    }
    if (!envelope || typeof envelope !== "object") return;
    // Loop prevention: ignore messages published by this same instance.
    if (envelope.origin === instanceId) return;
    // Match isolation: reject mismatched channel/payload matchId.
    if (envelope.matchId !== channelMatchId) return;
    dispatchLocal(envelope);
  }

  if (redisUrl) {
    const factory = options?.createClients ?? ((url: string) => {
      const base = createClient({
        url,
        socket: {
          tls: url.toLowerCase().startsWith("rediss://") ? true : undefined,
          reconnectStrategy: (retries: number) => Math.min(retries * 200, 5000),
        },
      });
      const dup = base.duplicate();
      return { pub: base as unknown as PubSubClient, sub: dup as unknown as PubSubClient };
    });

    const clients = factory(redisUrl);
    pub = clients.pub;
    sub = clients.sub;

    pub.on("ready", () => { pubReady = true; reconnecting = false; updateConnected(); void drain(); });
    pub.on("end", () => { pubReady = false; updateConnected(); });
    pub.on("reconnecting", () => { pubReady = false; reconnecting = true; updateConnected(); });
    pub.on("error", (err) => {
      pubReady = false;
      updateConnected();
      diagnostic("Redis publisher error", { stage: "bus.redis_pub_error", ...safeError(err) });
    });

    sub.on("ready", () => {
      const isReconnect = hasConnectedOnce;
      hasConnectedOnce = true;
      subReady = true;
      reconnecting = false;
      updateConnected();
      if (isReconnect) {
        for (const listener of reconnectListeners) {
          try { listener(); } catch (error) {
            diagnostic("Bus reconnect listener failed", { stage: "bus.reconnect_notify", ...safeError(error) });
          }
        }
      }
    });
    sub.on("end", () => { subReady = false; updateConnected(); });
    sub.on("reconnecting", () => { subReady = false; reconnecting = true; updateConnected(); });
    sub.on("error", (err) => {
      subReady = false;
      updateConnected();
      diagnostic("Redis subscriber error", { stage: "bus.redis_sub_error", ...safeError(err) });
    });

    // Connect asynchronously so startup/simulator is never blocked by Redis.
    void (async () => {
      try {
        await Promise.all([pub!.connect(), sub!.connect()]);
        if (closed) return;
        await sub!.pSubscribe(channelPattern, handleIncoming);
        pubReady = true;
        subReady = true;
        reconnecting = false;
        updateConnected();
        void drain();
      } catch (err) {
        updateConnected();
        diagnostic("Redis initial connection failed", { stage: "bus.redis_connect", ...safeError(err) });
      }
    })();
  }

  function register<T>(set: Set<T>, listener: T) {
    set.add(listener);
    return () => set.delete(listener);
  }

  return {
    instanceId,
    mode,
    onDelivery: listener => register(deliveryListeners, listener),
    onCommentary: listener => register(commentaryListeners, listener),
    onSummary: listener => register(summaryListeners, listener),
    onChat: listener => register(chatListeners, listener),
    onReconnect: listener => register(reconnectListeners, listener),
    publishDelivery(event, fromLocal = true) {
      const envelope: BusEnvelope = { origin: instanceId, kind: "delivery", matchId: event.matchId, event };
      if (fromLocal) dispatchLocal(envelope);
      enqueueRemote(envelope);
    },
    publishCommentary(event, fromLocal = true) {
      const envelope: BusEnvelope = { origin: instanceId, kind: "commentary", matchId: event.matchId, event };
      if (fromLocal) dispatchLocal(envelope);
      enqueueRemote(envelope);
    },
    publishSummary(event, fromLocal = true) {
      const envelope: BusEnvelope = { origin: instanceId, kind: "summary", matchId: event.matchId, event };
      if (fromLocal) dispatchLocal(envelope);
      enqueueRemote(envelope);
    },
    publishChat(matchId, frame, fromLocal = true) {
      const envelope: BusEnvelope = { origin: instanceId, kind: "chat", matchId, frame };
      if (fromLocal) dispatchLocal(envelope);
      enqueueRemote(envelope);
    },
    status() {
      return { mode, connected, reconnecting, droppedMessages, instanceId };
    },
    async close() {
      if (closed) return;
      closed = true;
      queue.length = 0;
      pubReady = false;
      subReady = false;
      updateConnected();
      const tasks: Promise<unknown>[] = [];
      if (sub) {
        tasks.push(sub.pUnsubscribe(channelPattern).catch(() => {}).finally(() => sub?.quit().catch(() => {})));
      }
      if (pub) {
        tasks.push(pub.quit().catch(() => {}));
      }
      await Promise.race([
        Promise.all(tasks),
        new Promise(resolve => setTimeout(resolve, 2000).unref()),
      ]);
    },
  };
}

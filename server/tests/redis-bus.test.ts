import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { once } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import request from "supertest";
import WebSocket from "ws";
import { createApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import { createEventBus, type PubSubClient } from "../src/realtime/bus.js";
import { attachStream } from "../src/realtime/stream.js";
import { createReadiness } from "../src/runtime/readiness.js";
import type { DeliveryEvent } from "../src/modules/matches/service.js";
import type { Commentary } from "../src/ai/commentary.js";
import type { SummaryEvent } from "../src/ai/summary.js";

const mock = vi.hoisted(() => ({
  findMatch: vi.fn(),
  findUniqueOrThrow: vi.fn(),
  findManyBalls: vi.fn(),
}));

vi.mock("../src/db/prisma.js", () => ({
  prisma: {
    match: { findUnique: mock.findMatch },
    ball: { findUniqueOrThrow: mock.findUniqueOrThrow, findMany: mock.findManyBalls },
  },
}));

// Lightweight in-memory Redis Pub/Sub broker for deterministic multi-instance tests.
function createMockBroker() {
  const subs = new Set<(message: string, channel: string) => void>();
  const clients: MockRedisClient[] = [];

  class MockRedisClient extends EventEmitter implements PubSubClient {
    isOpen = false;
    isReady = false;
    private handler?: (message: string, channel: string) => void;
    async connect() {
      this.isOpen = true;
      this.isReady = true;
      this.emit("ready");
    }
    async quit() {
      this.isOpen = false;
      this.isReady = false;
      if (this.handler) subs.delete(this.handler);
      this.emit("end");
    }
    async publish(channel: string, message: string) {
      if (!this.isReady) throw new Error("Disconnected");
      for (const listener of [...subs]) listener(message, channel);
      return subs.size;
    }
    async pSubscribe(_pattern: string, listener: (message: string, channel: string) => void) {
      this.handler = listener;
      subs.add(listener);
    }
    async pUnsubscribe() {
      if (this.handler) subs.delete(this.handler);
      this.handler = undefined;
    }
    simulateDisconnect() {
      this.isReady = false;
      this.emit("reconnecting");
    }
    simulateReconnect() {
      this.isReady = true;
      this.emit("ready");
    }
  }

  function createClients() {
    const pub = new MockRedisClient();
    const sub = new MockRedisClient();
    clients.push(pub, sub);
    return { pub, sub };
  }

  return { createClients, clients, publishRaw: (ch: string, msg: string) => { for (const l of subs) l(msg, ch); } };
}

function makeDelivery(matchId: string, seq: number): DeliveryEvent {
  const now = new Date();
  return {
    type: "ball",
    matchId,
    seq,
    ball: {
      seq, cycle: 1, innings: 1, over: 1, legalBallInOver: seq, overLabel: `0.${seq}`,
      isLegal: true, extraType: "NONE", batterRuns: 1, extraRuns: 0, totalRuns: 1,
      isWicket: false, wicketType: null, batterName: "A. Mehta", bowlerName: "R. Khan",
      inningsRuns: seq, inningsWickets: 0, legalBallsBowled: seq,
      overs: `0.${seq}`, runRate: 6, commentary: null, commentarySource: "pending", createdAt: now,
    },
    match: {
      id: matchId, title: "Demo", teamA: "A", teamB: "B", battingTeam: "A", bowlingTeam: "B",
      maxOversPerInnings: 4, status: "LIVE", cycle: 1, lastSeq: seq, currentInnings: 1, currentOver: 1,
      runs: seq, wickets: 0, legalBallsBowled: seq, firstInningsRuns: null, targetRuns: null,
      isAutoLive: true, createdAt: now, updatedAt: now, overs: `0.${seq}`, runRate: 6,
      result: null, nextOpenOver: 2, striker: "A. Mehta", nonStriker: "R. Patil", bowler: "R. Khan",
    },
    settlement: seq === 6 ? {
      type: "leaderboard", matchId, cycle: 1, asOfSeq: 6, scoredInnings: 1, scoredOver: 1,
      actualRuns: 6, actualBucket: "6-10", leaderboard: [],
    } : undefined,
  };
}

afterEach(() => {
  vi.clearAllMocks();
});

it("supports local Redis-disabled mode and validates REDIS_URL and ENABLE_SIMULATOR", async () => {
  const bus = createEventBus();
  expect(bus.status()).toMatchObject({ mode: "local", connected: true, reconnecting: false, droppedMessages: 0 });
  const received: number[] = [];
  bus.onDelivery(e => received.push(e.seq));
  bus.publishDelivery(makeDelivery("demo", 1));
  expect(received).toEqual([1]);
  await bus.close();

  const valid = parseEnv({
    JWT_SECRET: "a".repeat(64),
    REDIS_URL: "rediss://default:pass@sg.upstash.io:6379",
    ENABLE_SIMULATOR: "false",
  });
  expect(valid.REDIS_URL).toContain("rediss://");
  expect(valid.ENABLE_SIMULATOR).toBe(false);

  expect(() => parseEnv({ JWT_SECRET: "a".repeat(64), REDIS_URL: "https://not-redis.example" })).toThrow();
});

it("propagates delivery, commentary, chat, leaderboard, and summary across two instances with loop prevention, dedupe, and match isolation", async () => {
  const broker = createMockBroker();
  const busA = createEventBus({ redisUrl: "redis://mock:6379", instanceId: "inst-a", createClients: broker.createClients });
  const busB = createEventBus({ redisUrl: "redis://mock:6379", instanceId: "inst-b", createClients: broker.createClients });
  await new Promise(r => setTimeout(r, 20));

  const aDeliveries: number[] = [];
  const bDeliveries: number[] = [];
  const bCommentary: Commentary[] = [];
  const bSummaries: SummaryEvent[] = [];
  const bChats: { matchId: string; frame: string }[] = [];

  busA.onDelivery(e => aDeliveries.push(e.seq));
  busB.onDelivery(e => { if (e.matchId === "demo") bDeliveries.push(e.seq); });
  busB.onCommentary(e => bCommentary.push(e));
  busB.onSummary(e => bSummaries.push(e));
  busB.onChat((matchId, frame) => bChats.push({ matchId, frame }));

  // Publish from A -> B receives once, A receives once (no loopback echo!)
  const d1 = makeDelivery("demo", 1);
  busA.publishDelivery(d1);
  await new Promise(r => setTimeout(r, 20));
  expect(aDeliveries).toEqual([1]);
  expect(bDeliveries).toEqual([1]);

  // Duplicate delivery replay from broker -> suppressed by dedupe cache
  broker.publishRaw("krikbuzz:match:demo", JSON.stringify({ origin: "inst-a", kind: "delivery", matchId: "demo", event: d1 }));
  await new Promise(r => setTimeout(r, 10));
  expect(bDeliveries).toEqual([1]);

  // Mismatched channel vs payload matchId -> dropped (match isolation)
  broker.publishRaw("krikbuzz:match:other", JSON.stringify({ origin: "inst-a", kind: "delivery", matchId: "demo", event: makeDelivery("demo", 99) }));
  await new Promise(r => setTimeout(r, 10));
  expect(bDeliveries).toEqual([1]);

  // Commentary, summary, and chat propagation
  const commentary: Commentary = { type: "commentary", matchId: "demo", seq: 1, text: "Single.", source: "ai" };
  busA.publishCommentary(commentary);
  const summary: SummaryEvent = {
    type: "summary", matchId: "demo", cycle: 1, innings: 1, source: "fallback",
    headline: "A posted 14/1 in 1.0 overs.",
    highlights: [
      { category: "batting", title: "Top", detail: "Scored 10 runs." },
      { category: "bowling", title: "Bowl", detail: "Conceded 14 runs." },
      { category: "over", title: "Over", detail: "Over 1 yielded 14 runs." },
    ],
    facts: {} as SummaryEvent["facts"], asOfSeq: 7, updatedAt: new Date().toISOString(),
  };
  busA.publishSummary(summary);
  busA.publishChat("demo", JSON.stringify({ type: "chat", matchId: "demo", message: { text: "Hello!" } }));
  await new Promise(r => setTimeout(r, 20));

  expect(bCommentary).toEqual([commentary]);
  expect(bSummaries).toHaveLength(1);
  expect(bChats).toHaveLength(1);

  await busA.close();
  await busB.close();
});

it("reports readiness 503 truthfully when Redis is disconnected and recovers on reconnect", async () => {
  const broker = createMockBroker();
  const bus = createEventBus({ redisUrl: "redis://mock:6379", instanceId: "inst-r", createClients: broker.createClients });
  await new Promise(r => setTimeout(r, 20));
  const ready = createReadiness(async () => true, () => true, () => bus.status().connected);
  const app = createApp(undefined, ready);

  await request(app).get("/api/ready").expect(200, { status: "ready" });

  broker.clients[0]!.simulateDisconnect();
  expect(bus.status().connected).toBe(false);
  await request(app).get("/api/ready").expect(503, { status: "not_ready" });

  broker.clients[0]!.simulateReconnect();
  await request(app).get("/api/ready").expect(200, { status: "ready" });

  await bus.close();
});

it("distributes ordered balls to 50 simultaneous WebSocket clients across two separate instances (25 + 25)", async () => {
  const broker = createMockBroker();
  const busA = createEventBus({ redisUrl: "redis://mock:6379", instanceId: "writer", createClients: broker.createClients });
  const busB = createEventBus({ redisUrl: "redis://mock:6379", instanceId: "replica", createClients: broker.createClients });
  await new Promise(r => setTimeout(r, 20));

  const now = new Date();
  mock.findMatch.mockResolvedValue({
    id: "demo", title: "Demo", teamA: "A", teamB: "B", battingTeam: "A", bowlingTeam: "B",
    maxOversPerInnings: 4, status: "LIVE", cycle: 1, lastSeq: 0, currentInnings: 1, currentOver: 1,
    runs: 0, wickets: 0, legalBallsBowled: 0, firstInningsRuns: null, targetRuns: null,
    isAutoLive: true, createdAt: now, updatedAt: now,
  });

  const serverA = createServer(createApp());
  const serverB = createServer(createApp());
  const closeA = attachStream(serverA, undefined, undefined, busA);
  const closeB = attachStream(serverB, undefined, undefined, busB);
  serverA.listen(0, "127.0.0.1");
  serverB.listen(0, "127.0.0.1");
  await Promise.all([once(serverA, "listening"), once(serverB, "listening")]);

  const portA = (serverA.address() as { port: number }).port;
  const portB = (serverB.address() as { port: number }).port;

  const receivedPerClient: number[][] = [];
  let readyCount = 0;
  const sockets: WebSocket[] = [];
  for (let i = 0; i < 50; i++) {
    const port = i < 25 ? portA : portB;
    const list: number[] = [];
    receivedPerClient.push(list);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
    sockets.push(ws);
    ws.on("message", raw => {
      const msg = JSON.parse(String(raw));
      if (msg.event === "ready") readyCount++;
      if (msg.type === "ball") list.push(msg.seq);
    });
  }

  for (let i = 0; i < 100 && readyCount < 50; i++) await new Promise(r => setTimeout(r, 20));
  expect(readyCount).toBe(50);

  // Writer instance publishes 6 ordered balls (including over-ending leaderboard settlement).
  for (let seq = 1; seq <= 6; seq++) {
    busA.publishDelivery(makeDelivery("demo", seq));
  }

  for (let i = 0; i < 100 && receivedPerClient.some(l => l.length < 6); i++) {
    await new Promise(r => setTimeout(r, 20));
  }

  for (const list of receivedPerClient) {
    expect(list).toEqual([1, 2, 3, 4, 5, 6]);
  }

  for (const ws of sockets) ws.close();
  await Promise.all([closeA(), closeB(), busA.close(), busB.close()]);
  serverA.close();
  serverB.close();
});

it("triggers automatic PostgreSQL replay on existing WS clients when Redis reconnects (no manual refresh)", async () => {
  const broker = createMockBroker();
  const bus = createEventBus({ redisUrl: "redis://mock:6379", instanceId: "replica-auto", createClients: broker.createClients });
  await new Promise(r => setTimeout(r, 20));

  const now = new Date();
  let dbMatch = {
    id: "demo", title: "Demo", teamA: "A", teamB: "B", battingTeam: "A", bowlingTeam: "B",
    maxOversPerInnings: 4, status: "LIVE", cycle: 1, lastSeq: 0, currentInnings: 1, currentOver: 1,
    runs: 0, wickets: 0, legalBallsBowled: 0, firstInningsRuns: null, targetRuns: null,
    isAutoLive: true, createdAt: now, updatedAt: now,
  };
  mock.findMatch.mockImplementation(async () => ({ ...dbMatch }));

  const server = createServer(createApp());
  const close = attachStream(server, undefined, undefined, bus);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;

  const received: number[] = [];
  let readyEvents = 0;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
  ws.on("message", raw => {
    const msg = JSON.parse(String(raw));
    if (msg.event === "ready") readyEvents++;
    if (msg.type === "ball") received.push(msg.seq);
  });
  for (let i = 0; i < 50 && readyEvents < 1; i++) await new Promise(r => setTimeout(r, 20));
  expect(readyEvents).toBe(1);

  // Deliver seq 1 normally.
  dbMatch = { ...dbMatch, lastSeq: 1, runs: 1, legalBallsBowled: 1 };
  broker.publishRaw("krikbuzz:match:demo", JSON.stringify({ origin: "writer", kind: "delivery", matchId: "demo", event: makeDelivery("demo", 1) }));
  for (let i = 0; i < 50 && received.length < 1; i++) await new Promise(r => setTimeout(r, 20));
  expect(received).toEqual([1]);

  // Simulate Redis disconnect while seq 2 is committed in Postgres only.
  broker.clients[1]!.simulateDisconnect();
  dbMatch = { ...dbMatch, lastSeq: 2, runs: 2, legalBallsBowled: 2 };
  const ball2Row = {
    id: "b2", matchId: "demo", seq: 2, cycle: 1, innings: 1, over: 1, legalBallInOver: 2,
    isLegal: true, extraType: "NONE", batterRuns: 1, extraRuns: 0, totalRuns: 1,
    isWicket: false, wicketType: null, batterName: "A. Mehta", bowlerName: "R. Khan",
    inningsRuns: 2, inningsWickets: 0, legalBallsBowled: 2, commentary: null,
    commentarySource: "PENDING", commentaryAttempts: 0, commentaryRetryAt: null, createdAt: now,
  };
  mock.findUniqueOrThrow.mockResolvedValueOnce({ cycle: 1 });
  mock.findManyBalls.mockResolvedValueOnce([
    { ...ball2Row, id: "b1", seq: 1, legalBallInOver: 1, inningsRuns: 1, legalBallsBowled: 1 },
    ball2Row,
  ]);

  // Reconnect Redis -> existing WS client MUST automatically replay seq 2 from Postgres!
  broker.clients[1]!.simulateReconnect();
  for (let i = 0; i < 100 && received.length < 2; i++) await new Promise(r => setTimeout(r, 20));
  expect(received).toEqual([1, 2]);
  expect(readyEvents).toBeGreaterThanOrEqual(2);

  ws.close();
  await Promise.all([close(), bus.close()]);
  server.close();
});

it("blocks POST /api/matches/demo/simulate with 409 READ_ONLY_REPLICA when ENABLE_SIMULATOR is false", async () => {
  const { env } = await import("../src/config/env.js");
  const { issueToken } = await import("../src/middleware/auth.js");
  const orig = env.ENABLE_SIMULATOR;
  const prismaMod = await import("../src/db/prisma.js");
  (prismaMod.prisma as unknown as { user?: { findUnique: ReturnType<typeof vi.fn> } }).user = {
    findUnique: vi.fn().mockResolvedValue({ id: "admin-1", email: "a@example.com", name: "Admin", role: "ADMIN" }),
  };
  (env as { ENABLE_SIMULATOR: boolean }).ENABLE_SIMULATOR = false;
  try {
    const token = await issueToken("admin-1");
    await request(createApp())
      .post("/api/matches/demo/simulate")
      .set("Authorization", `Bearer ${token}`)
      .send({})
      .expect(409, { error: "Demo simulation is disabled on read-only replicas.", code: "READ_ONLY_REPLICA" });
  } finally {
    (env as { ENABLE_SIMULATOR: boolean }).ENABLE_SIMULATOR = orig;
  }
});

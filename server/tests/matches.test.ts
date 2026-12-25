import { afterEach, beforeEach, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { issueToken } from "../src/middleware/auth.js";
import { onDelivery, recordDelivery } from "../src/modules/matches/service.js";
import { startSimulator } from "../src/modules/matches/simulator.js";
import { runtimeStatus } from "../src/runtime/monitor.js";
import { startCommentary } from "../src/ai/commentary.js";
import { generation } from "../src/ai/generation.js";
import { env } from "../src/config/env.js";
import { mockAccounting } from "./quota-fixture.js";

const mock = vi.hoisted(() => ({
  transaction: vi.fn(), findMatch: vi.fn(), findBalls: vi.fn(), findUniqueOrThrow: vi.fn(), findUser: vi.fn(), updateBalls: vi.fn(),
}));
vi.mock("../src/db/prisma.js", () => ({
  prisma: {
    $transaction: mock.transaction, user: { findUnique: mock.findUser },
    match: { findUnique: mock.findMatch }, ball: { findMany: mock.findBalls, findUniqueOrThrow: mock.findUniqueOrThrow, updateMany: mock.updateBalls },
  },
}));
const app = createApp();
const route = "/api/matches/demo";
const match = {
  id: "demo", currentInnings: 1, cycle: 1, battingTeam: "A", teamA: "A", lastSeq: 0,
  runs: 0, wickets: 0, legalBallsBowled: 0, maxOversPerInnings: 4, targetRuns: null,
  dbNow: new Date(), updatedAt: new Date(), isAutoLive: true,
};
const tx = {
  $queryRaw: vi.fn(), match: { findMany: async () => [match], update: vi.fn() },
  ball: { create: vi.fn() },
};
beforeEach(() => {
  mock.transaction.mockImplementation(fn => fn(tx));
  tx.$queryRaw.mockResolvedValue([match]);
  tx.match.update.mockImplementation(({ data }) => ({ id: "demo", ...data }));
  tx.ball.create.mockImplementation(({ data }) => ({ ...data, commentarySource: "PENDING" }));
  mock.findUser.mockResolvedValue({ id: "admin", role: "ADMIN" });
});
afterEach(() => { vi.useRealTimers(); });

it("lists the persisted score publicly", async () => {
  const res = await request(app).get("/api/matches").expect(200);
  expect(res.body.matches[0]).toMatchObject({ id: "demo", nextOpenOver: 1, overs: "0.0" });
});
it("asks for strictly newer rows in ascending sequence order", async () => {
  mock.findMatch.mockResolvedValue({ id: "demo" });
  mock.findBalls.mockResolvedValue([4, 5].map(seq => ({
    seq, inningsRuns: 3, legalBallsBowled: seq, commentarySource: "PENDING", over: 1, legalBallInOver: seq,
  })));
  const res = await request(app).get(route + "/balls?since=3").expect(200);
  expect(mock.findBalls).toHaveBeenCalledWith({
    where: { matchId: "demo", seq: { gt: 3 } }, orderBy: { seq: "asc" },
  });
  expect(res.body.balls.map((b: {seq:number}) => b.seq)).toEqual([4, 5]);
});
it.each(["-1", "1.5", "x", "", "1&since=2", "2147483648"])("rejects bad since %s", async value => {
  await request(app).get(route + "/balls?since=" + value).expect(400);
});
it("returns 404 on missing match for reads and writes", async () => {
  mock.findMatch.mockResolvedValue(null);
  tx.$queryRaw.mockResolvedValue([]);
  await request(app).get(route + "/balls").expect(404);
  await request(app).post(route + "/simulate").set("Authorization", "Bearer " + await issueToken("admin")).send({}).expect(404);
});
it("saves a controlled delivery for an authenticated admin", async () => {
  const res = await request(app).post(route + "/simulate")
    .set("Authorization", "Bearer " + await issueToken("admin")).send({ batterRuns: 4 }).expect(201);
  expect(res.body.ball).toMatchObject({ seq: 1, totalRuns: 4, overLabel: "0.1" });
  expect(res.body.match.runs).toBe(4);
});
it("rejects invalid extras and client sequence assignment", async () => {
  const token = "Bearer " + await issueToken("admin");
  for (const body of [{ extraType: "WIDE", batterRuns: 4 }, { seq: 8 }, { isWicket: true, batterRuns: 1 }]) {
    await request(app).post(route + "/simulate").set("Authorization", token).send(body).expect(400);
  }
  expect(mock.transaction).not.toHaveBeenCalled();
});
it("publishes only after commit and never on duplicate sequence rejection", async () => {
  const listener = vi.fn();
  const off = onDelivery(listener);
  try {
    mock.transaction.mockImplementationOnce(async fn => {
      const saved = await fn(tx);
      expect(listener).not.toHaveBeenCalled();
      return saved;
    });
    await recordDelivery("demo");
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ seq: 1, type: "ball" }));
    tx.ball.create.mockRejectedValueOnce(Object.assign(new Error(), { code: "P2002" }));
    await expect(recordDelivery("demo")).rejects.toMatchObject({ code: "P2002" });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(tx.match.update).toHaveBeenCalledTimes(1);
  } finally { off(); }
});
it("skips a second automatic tick under the persisted time guard", async () => {
  expect(await recordDelivery("demo", undefined, 1700)).toBeNull();
  expect(tx.ball.create).not.toHaveBeenCalled();
});
it("runs a singleton without overlapping writes and drains on stop", async () => {
  vi.useFakeTimers();
  let finish!: () => void;
  const write = vi.fn(() => new Promise<null>(resolve => { finish = () => resolve(null); }));
  const stop = startSimulator(write);
  expect(startSimulator(write)).toBe(stop);
  await vi.advanceTimersByTimeAsync(8000);
  expect(write).toHaveBeenCalledTimes(1);
  const drained = stop();
  finish();
  await drained;
  await vi.advanceTimersByTimeAsync(5000);
  expect(write).toHaveBeenCalledTimes(1);
});

it("publishes successive simulator deliveries while AI reservation and reconciliation are pending", async () => {
  vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const blocked = Promise.withResolvers<void>();
  const accounting = mockAccounting();
  const reserve = vi.fn(accounting.reserve).mockImplementationOnce(async (...args) => {
    await blocked.promise;
    return accounting.reserve(...args);
  });
  const finish = vi.fn(async () => blocked.promise);
  const transport = vi.fn(async () => Response.json({ success: true, result: {
    choices: [{ finish_reason: "stop", message: { content: "One run." } }],
    usage: { prompt_tokens: 20, completion_tokens: 3 },
  } }));
  const ai = generation({ ...env, COMMENTARY_PROVIDER: "cloudflare",
    CLOUDFLARE_ACCOUNT_ID: "1".repeat(32), CLOUDFLARE_API_TOKEN: "fixture" },
  transport, 8500, { reserve, finish });
  let persisted = { ...match, updatedAt: new Date(Date.now() - 3000) };
  const history: unknown[] = [];
  tx.$queryRaw.mockImplementation(async () => [{ ...persisted, dbNow: new Date() }]);
  tx.match.update.mockImplementation(async ({ data }) => (persisted = { ...persisted, ...data }));
  tx.ball.create.mockImplementation(async ({ data }) => {
    const ball = { ...data, commentarySource: "PENDING" };
    history.push(ball);
    return ball;
  });
  mock.transaction.mockImplementation(fn => fn({ ...tx, ball: { ...tx.ball, findMany: async () => history } }));
  mock.findBalls.mockResolvedValue([]);
  mock.updateBalls.mockResolvedValue({ count: 1 });
  const published: number[] = [];
  const off = onDelivery(({ seq }) => published.push(seq));
  const stopCommentary = startCommentary(ai.generate, "demo");
  const stop = startSimulator((id, _, gap) => recordDelivery(id, {
    batterRuns: 1, extraType: "NONE", additionalRuns: 0, isWicket: false,
  }, gap));
  try {
    await vi.advanceTimersByTimeAsync(4800);
    expect(published).toEqual([1, 2, 3]);
    expect(reserve).toHaveBeenCalledTimes(2);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(finish).toHaveBeenCalledTimes(1);
    expect(runtimeStatus()).toMatchObject({ fresh: true, lastPublishedSeq: 3 });
  } finally {
    blocked.resolve();
    await stop();
    await stopCommentary();
    off();
  }
});

it("recovers from failed commit and ambiguous completion without publishing or allocating duplicate sequences", async () => {
  vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  let persisted = { ...match, updatedAt: new Date(Date.now() - 3000) };
  const published: number[] = [];
  const committed: number[] = [];
  const saved = new Map<number, { seq: number }>();
  let attempts = 0;
  mock.findUniqueOrThrow.mockResolvedValue({ cycle: 1 });
  mock.findBalls.mockImplementation(async (args?: { where?: { seq?: { gt?: number; lte?: number } } }) =>
    [...saved.values()].filter((b) =>
      b.seq > (args?.where?.seq?.gt ?? 0) && b.seq <= (args?.where?.seq?.lte ?? Infinity),
    ),
  );
  const off = onDelivery(({ seq }) => published.push(seq));
  mock.transaction.mockImplementation(async fn => {
    const attempt = ++attempts;
    let next = persisted;
    const dbNow = new Date();
    const result = await fn({
      $queryRaw: async () => [{ ...persisted, dbNow }],
      match: { update: async ({ data }: { data: typeof persisted }) => (next = { ...persisted, ...data }) },
      ball: {
        findMany: async () => [...saved.values()],
        create: async ({ data }: { data: { seq: number } }) => ({ ...data, commentarySource: "PENDING" }),
      },
    });
    const failure = Object.assign(Error("private password and connection URL"), { code: "P1001", meta: "private key" });
    if (attempt === 1) throw failure; // Rolled back before commit.
    if (result) {
      expect(committed).not.toContain(result.ball.seq);
      persisted = next;
      committed.push(result.ball.seq);
      saved.set(result.ball.seq, result.ball);
    }
    if (attempt === 3) throw failure; // The commit succeeded but its response was lost.
    return result;
  });
  const stop = startSimulator((id, _, gap) => recordDelivery(id, {
    batterRuns: 1, extraType: "NONE", additionalRuns: 0, isWicket: false,
  }, gap));
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(published).toEqual([]);
    expect(runtimeStatus()).toMatchObject({ fresh: false, consecutiveFailures: 1 });
    expect(warn).toHaveBeenCalledWith("Demo tick failed. Retrying.", expect.objectContaining({
      stage: "delivery.commit", matchId: "demo", seq: 1, code: "P1001", errorClass: "Error",
      transactionDurationMs: expect.any(Number), timestamp: expect.any(String), consecutiveFailures: 1,
    }));
    expect(JSON.stringify(warn.mock.calls)).not.toContain("private");
    await vi.advanceTimersByTimeAsync(500);
    expect(published).toEqual([1]);
    expect(runtimeStatus()).toMatchObject({ fresh: true, consecutiveFailures: 0 });
    expect(runtimeStatus(performance.now() + 3001).fresh).toBe(false);
    await vi.advanceTimersByTimeAsync(5500);
    expect(committed).toEqual([1, 2, 3]);
    expect(published).toEqual([1, 2, 3]);
    expect(runtimeStatus()).toMatchObject({ fresh: true, lastPublishedSeq: 3, consecutiveFailures: 0 });
    expect(warn).toHaveBeenCalledWith("Demo publication gap exceeded deadline", expect.objectContaining({ seq: 2 }));
  } finally { await stop(); off(); }
  expect(runtimeStatus().fresh).toBe(false);
});

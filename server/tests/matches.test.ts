import { afterEach, beforeEach, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { issueToken } from "../src/middleware/auth.js";
import { onDelivery, recordDelivery } from "../src/modules/matches/service.js";
import { startSimulator } from "../src/modules/matches/simulator.js";

const mock = vi.hoisted(() => ({
  transaction: vi.fn(), findMatch: vi.fn(), findBalls: vi.fn(), findUser: vi.fn(),
}));
vi.mock("../src/db/prisma.js", () => ({
  prisma: {
    $transaction: mock.transaction, user: { findUnique: mock.findUser },
    match: { findUnique: mock.findMatch }, ball: { findMany: mock.findBalls },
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

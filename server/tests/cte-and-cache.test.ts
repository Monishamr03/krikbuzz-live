import { beforeEach, expect, it, vi } from "vitest";
import type { Ball, Match, Prisma } from "@prisma/client";
import { clearHistoryCache, onDelivery, persistWithCte, recordDelivery } from "../src/modules/matches/service.js";
import { score } from "../src/modules/matches/engine.js";

const mock = vi.hoisted(() => ({
  transaction: vi.fn(),
  queryRaw: vi.fn(),
  findMany: vi.fn(),
  findUniqueOrThrow: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  executeRaw: vi.fn(),
  aggregate: vi.fn(),
}));

vi.mock("../src/db/prisma.js", () => ({
  prisma: {
    $transaction: mock.transaction,
    ball: { findUniqueOrThrow: mock.findUniqueOrThrow, findMany: mock.findMany },
  },
}));

const dbNow = new Date("2026-12-26T01:00:00.000Z");
const baseMatch: Match = {
  id: "demo",
  title: "Demo Match",
  teamA: "Bengaluru Blazers",
  teamB: "Mumbai Meteors",
  battingTeam: "Bengaluru Blazers",
  bowlingTeam: "Mumbai Meteors",
  maxOversPerInnings: 1,
  status: "LIVE",
  cycle: 1,
  lastSeq: 0,
  currentInnings: 1,
  currentOver: 1,
  runs: 0,
  wickets: 0,
  legalBallsBowled: 0,
  firstInningsRuns: null,
  targetRuns: null,
  isAutoLive: true,
  createdAt: dbNow,
  updatedAt: dbNow,
};

function makeTx() {
  return {
    $queryRaw: mock.queryRaw,
    $executeRaw: mock.executeRaw,
    ball: { findMany: mock.findMany, create: mock.create, aggregate: mock.aggregate },
    match: { update: mock.update },
  } as unknown as Prisma.TransactionClient;
}

beforeEach(() => {
  clearHistoryCache();
  vi.restoreAllMocks();
  mock.transaction.mockReset().mockImplementation((fn) => fn(makeTx()));
  mock.queryRaw.mockReset();
  mock.findMany.mockReset().mockResolvedValue([]);
  mock.findUniqueOrThrow.mockReset();
  mock.create.mockReset();
  mock.update.mockReset();
  mock.executeRaw.mockReset().mockResolvedValue(0);
  mock.aggregate.mockReset().mockResolvedValue({ _sum: { totalRuns: 0 } });
});

it("persistWithCte executes one parameterized CTE with enum casts and rejects empty results", async () => {
  const { match, ball } = score(baseMatch, [], {
    batterRuns: 0, extraType: "WIDE", additionalRuns: 1, isWicket: false,
  });
  const { id, createdAt, updatedAt, ...state } = match;
  const savedBall = { ...ball, id: "b1", commentary: null, commentarySource: "PENDING" as const, commentaryAttempts: 0, commentaryRetryAt: null, createdAt: dbNow };
  const updatedMatch = { ...match, updatedAt: dbNow };

  mock.queryRaw.mockResolvedValueOnce([{ ball: savedBall, match: updatedMatch }]);
  const result = await persistWithCte(makeTx(), ball, state, id, dbNow, createdAt);
  expect(mock.queryRaw).toHaveBeenCalledTimes(1);
  const sql = mock.queryRaw.mock.calls[0]![0].join("?");
  expect(sql).toContain('WITH inserted AS');
  expect(sql).toContain('INSERT INTO "Ball"');
  expect(sql).toContain('UPDATE "Match"');
  expect(sql).toContain('::"ExtraType"');
  expect(sql).toContain('::"MatchStatus"');
  expect(sql).toContain('to_jsonb(inserted.*)');
  expect(result.saved.createdAt).toBe(dbNow);
  expect(result.snapshot.updatedAt).toBe(dbNow);

  mock.queryRaw.mockResolvedValueOnce([]);
  await expect(persistWithCte(makeTx(), ball, state, id, dbNow, createdAt))
    .rejects.toThrow("Delivery persistence returned empty result");
});

it("caches innings history on commit, skips findMany on consecutive hits, and invalidates on failure/restart", async () => {
  let state: Match = { ...baseMatch };
  const savedBalls: Ball[] = [];
  const published: number[] = [];
  const off = onDelivery((e) => published.push(e.seq));

  mock.queryRaw.mockImplementation(async () => [{ ...state, dbNow }]);
  mock.create.mockImplementation(async ({ data }) => {
    const b = { ...data, id: `b${data.seq}`, commentary: null, commentarySource: "PENDING" as const, commentaryAttempts: 0, commentaryRetryAt: null };
    return b;
  });
  mock.update.mockImplementation(async ({ data }) => ({ ...state, ...data }));

  try {
    // Ball 1 (lastSeq === 0 -> no findMany)
    await recordDelivery("demo", { batterRuns: 1, extraType: "NONE", additionalRuns: 0, isWicket: false });
    state = { ...state, lastSeq: 1, runs: 1, legalBallsBowled: 1 };
    savedBalls.push({ seq: 1, cycle: 1, innings: 1, over: 1, isLegal: true, legalBallsBowled: 1, isWicket: false, totalRuns: 1, inningsWickets: 0 } as Ball);
    expect(mock.findMany).toHaveBeenCalledTimes(0);

    // Ball 2 (cache hit on cycle=1, innings=1, lastSeq=1 -> NO findMany!)
    await recordDelivery("demo", { batterRuns: 4, extraType: "NONE", additionalRuns: 0, isWicket: false });
    state = { ...state, lastSeq: 2, runs: 5, legalBallsBowled: 2 };
    savedBalls.push({ seq: 2, cycle: 1, innings: 1, over: 1, isLegal: true, legalBallsBowled: 2, isWicket: false, totalRuns: 4, inningsWickets: 0 } as Ball);
    expect(mock.findMany).toHaveBeenCalledTimes(0);

    // Ball 3 fails inside transaction -> cache invalidated, NO publication!
    mock.create.mockRejectedValueOnce(Object.assign(new Error("boom"), { code: "P2028" }));
    await expect(recordDelivery("demo", { batterRuns: 2, extraType: "NONE", additionalRuns: 0, isWicket: false }))
      .rejects.toMatchObject({ code: "P2028", stage: "delivery.ball_insert" });
    expect(published).toEqual([1, 2]);

    // Retry Ball 3 -> cache was invalidated, so findMany MUST run to recover truth from DB
    mock.findMany.mockResolvedValueOnce([...savedBalls]);
    await recordDelivery("demo", { batterRuns: 2, extraType: "NONE", additionalRuns: 0, isWicket: false });
    state = { ...state, lastSeq: 3, runs: 7, legalBallsBowled: 3 };
    savedBalls.push({ seq: 3, cycle: 1, innings: 1, over: 1, isLegal: true, legalBallsBowled: 3, isWicket: false, totalRuns: 2, inningsWickets: 0 } as Ball);
    expect(mock.findMany).toHaveBeenCalledTimes(1);

    // Restart simulation (clearHistoryCache) -> next ball must re-read DB
    clearHistoryCache();
    mock.findMany.mockResolvedValueOnce([...savedBalls]);
    await recordDelivery("demo", { batterRuns: 0, extraType: "NO_BALL", additionalRuns: 0, isWicket: false });
    state = { ...state, lastSeq: 4, runs: 8, legalBallsBowled: 3 };
    savedBalls.push({ seq: 4, cycle: 1, innings: 1, over: 1, isLegal: false, legalBallsBowled: 3, isWicket: false, totalRuns: 1, inningsWickets: 0 } as Ball);
    expect(mock.findMany).toHaveBeenCalledTimes(2);

    // External writer mismatch (lastSeq jumped to 5) -> cache mismatch triggers DB re-read
    state = { ...state, lastSeq: 5 };
    mock.findMany.mockResolvedValueOnce([...savedBalls]);
    await recordDelivery("demo", { batterRuns: 0, extraType: "NONE", additionalRuns: 0, isWicket: true });
    expect(mock.findMany).toHaveBeenCalledTimes(3);
    expect(published).toEqual([1, 2, 3, 4, 6]);
  } finally {
    off();
  }
});

it("recovers and broadcasts ambiguously committed deliveries in ascending seq order before later live deliveries", async () => {
  let state: Match = { ...baseMatch };
  const persisted: Ball[] = [];
  const published: number[] = [];
  const off = onDelivery((e) => published.push(e.seq));

  mock.queryRaw.mockImplementation(async () => [{ ...state, dbNow }]);
  mock.create.mockImplementation(async ({ data }) => {
    const b = {
      ...data, id: `b${data.seq}`, commentary: null,
      commentarySource: "PENDING" as const, commentaryAttempts: 0, commentaryRetryAt: null,
    };
    persisted.push(b);
    return b;
  });
  mock.update.mockImplementation(async ({ data }) => {
    state = { ...state, ...data };
    return state;
  });

  try {
    // Ball 1 commits and publishes normally
    await recordDelivery("demo", { batterRuns: 1, extraType: "NONE", additionalRuns: 0, isWicket: false });
    expect(published).toEqual([1]);

    // Ball 2 commits inside PostgreSQL (persisted & state.lastSeq=2), but commit ACK is lost
    mock.transaction.mockImplementationOnce(async (fn) => {
      await fn(makeTx());
      throw Object.assign(new Error("Connection terminated unexpectedly"), { code: "P1017" });
    });
    await expect(recordDelivery("demo", { batterRuns: 4, extraType: "NONE", additionalRuns: 0, isWicket: false }))
      .rejects.toMatchObject({ code: "P1017" });
    expect(state.lastSeq).toBe(2);
    expect(published).toEqual([1]); // Not published yet!

    // Ball 3 runs next: must NOT retry seq=2, must score seq=3, and must publish 2 then 3 in order
    mock.findMany
      .mockResolvedValueOnce([...persisted]) // tx innings_read after cache invalidation
      .mockResolvedValueOnce([...persisted]); // replay() reading committed balls 1..2
    mock.findUniqueOrThrow.mockResolvedValueOnce({ cycle: 1 });
    await recordDelivery("demo", { batterRuns: 2, extraType: "NONE", additionalRuns: 0, isWicket: false });

    expect(state.lastSeq).toBe(3);
    expect(persisted.map((b) => b.seq)).toEqual([1, 2, 3]);
    expect(published).toEqual([1, 2, 3]);
  } finally {
    off();
  }
});

it("preserves unpublishedFloor across repeated recovery failures until all committed balls are published", async () => {
  let state: Match = { ...baseMatch };
  const persisted: Ball[] = [];
  const published: number[] = [];
  const off = onDelivery((e) => published.push(e.seq));

  mock.queryRaw.mockImplementation(async () => [{ ...state, dbNow }]);
  mock.create.mockImplementation(async ({ data }) => {
    const b = {
      ...data, id: `b${data.seq}`, commentary: null,
      commentarySource: "PENDING" as const, commentaryAttempts: 0, commentaryRetryAt: null,
    };
    persisted.push(b);
    return b;
  });
  mock.update.mockImplementation(async ({ data }) => {
    state = { ...state, ...data };
    return state;
  });

  try {
    // Ball 1 succeeds
    await recordDelivery("demo", { batterRuns: 1, extraType: "NONE", additionalRuns: 0, isWicket: false });
    expect(published).toEqual([1]);

    // Ball 2 commits in DB, ACK lost
    mock.transaction.mockImplementationOnce(async (fn) => {
      await fn(makeTx());
      throw Object.assign(new Error("Connection reset"), { code: "P1017" });
    });
    await expect(recordDelivery("demo", { batterRuns: 2, extraType: "NONE", additionalRuns: 0, isWicket: false }))
      .rejects.toMatchObject({ code: "P1017" });

    // Ball 3 commits in DB, ACK ALSO lost -> floor must remain 2, not overwrite with 3!
    mock.findMany.mockResolvedValueOnce([...persisted]);
    mock.transaction.mockImplementationOnce(async (fn) => {
      await fn(makeTx());
      throw Object.assign(new Error("Connection reset"), { code: "P1017" });
    });
    await expect(recordDelivery("demo", { batterRuns: 4, extraType: "NONE", additionalRuns: 0, isWicket: false }))
      .rejects.toMatchObject({ code: "P1017" });
    expect(published).toEqual([1]);

    // Ball 4 commits, but replay() fails once mid-recovery -> unpublishedFloor must NOT be cleared!
    mock.findMany.mockResolvedValueOnce([...persisted]);
    mock.findUniqueOrThrow.mockRejectedValueOnce(Object.assign(new Error("Replay timeout"), { code: "P1008" }));
    await expect(recordDelivery("demo", { batterRuns: 1, extraType: "NONE", additionalRuns: 0, isWicket: false }))
      .rejects.toMatchObject({ code: "P1008" });
    expect(published).toEqual([1]);

    // Ball 5 commits and replay() succeeds -> recovers 2, 3, 4 before 5 in strict ascending order
    mock.findMany
      .mockResolvedValueOnce([...persisted]) // tx innings_read
      .mockImplementationOnce(async (args?: { where?: { seq?: { gt?: number; lte?: number } } }) =>
        persisted.filter((b) =>
          b.seq > (args?.where?.seq?.gt ?? 0) && b.seq <= (args?.where?.seq?.lte ?? Infinity),
        ),
      );
    mock.findUniqueOrThrow.mockResolvedValueOnce({ cycle: 1 });
    await recordDelivery("demo", { batterRuns: 6, extraType: "NONE", additionalRuns: 0, isWicket: false });

    expect(state.lastSeq).toBe(5);
    expect(persisted.map((b) => b.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(published).toEqual([1, 2, 3, 4, 5]);
  } finally {
    off();
  }
});

it("maintains cache accuracy across innings and cycle transitions with wides, no-balls, wickets, and over settlement", async () => {
  let state: Match = { ...baseMatch, maxOversPerInnings: 1 };
  const listener = vi.fn();
  const off = onDelivery(listener);
  mock.queryRaw.mockImplementation(async () => [{ ...state, dbNow }]);
  mock.create.mockImplementation(async ({ data }) => ({
    ...data, id: `b${data.seq}`, commentary: null, commentarySource: "PENDING" as const, commentaryAttempts: 0, commentaryRetryAt: null,
  }));
  mock.update.mockImplementation(async ({ data }) => {
    state = { ...state, ...data };
    return state;
  });

  try {
    // 5 legal balls + 1 wide + 6th legal ball (triggers innings 1 -> 2 transition & settlement)
    const inputs = [
      { batterRuns: 1, extraType: "NONE", additionalRuns: 0, isWicket: false },
      { batterRuns: 0, extraType: "WIDE", additionalRuns: 0, isWicket: false },
      { batterRuns: 4, extraType: "NONE", additionalRuns: 0, isWicket: false },
      { batterRuns: 0, extraType: "NONE", additionalRuns: 0, isWicket: true },
      { batterRuns: 0, extraType: "NO_BALL", additionalRuns: 0, isWicket: false },
      { batterRuns: 2, extraType: "NONE", additionalRuns: 0, isWicket: false },
      { batterRuns: 1, extraType: "NONE", additionalRuns: 0, isWicket: false },
      { batterRuns: 0, extraType: "NONE", additionalRuns: 0, isWicket: false }, // 6th legal ball -> settles over 1 (9 runs: 1+1+4+0+1+2+1+0 = 10)
    ] as const;

    for (const input of inputs) {
      await recordDelivery("demo", input);
    }

    // Because every delivery hit the cache cleanly, NO findMany AND NO aggregate needed!
    expect(mock.findMany).not.toHaveBeenCalled();
    expect(mock.aggregate).not.toHaveBeenCalled();
    expect(mock.executeRaw).toHaveBeenCalledTimes(1);
    expect(state.currentInnings).toBe(2);
    expect(state.runs).toBe(0);
    expect(state.targetRuns).toBe(11);

    // First ball of innings 2 uses clean empty innings cache (no stale innings-1 balls)
    await recordDelivery("demo", { batterRuns: 6, extraType: "NONE", additionalRuns: 0, isWicket: false });
    expect(state.runs).toBe(6);
    expect(state.currentInnings).toBe(2);
    expect(mock.findMany).not.toHaveBeenCalled();
  } finally {
    off();
  }
});

it("recovers and broadcasts ambiguously committed deliveries in ascending seq order before later live deliveries", async () => {
  let state: Match = { ...baseMatch };
  const persisted: Ball[] = [];
  const published: number[] = [];
  const off = onDelivery((e) => published.push(e.seq));

  mock.queryRaw.mockImplementation(async () => [{ ...state, dbNow }]);
  mock.create.mockImplementation(async ({ data }) => {
    const b = {
      ...data, id: `b${data.seq}`, commentary: null,
      commentarySource: "PENDING" as const, commentaryAttempts: 0, commentaryRetryAt: null,
    };
    persisted.push(b);
    return b;
  });
  mock.update.mockImplementation(async ({ data }) => {
    state = { ...state, ...data };
    return state;
  });

  try {
    // Ball 1 commits and publishes normally
    await recordDelivery("demo", { batterRuns: 1, extraType: "NONE", additionalRuns: 0, isWicket: false });
    expect(published).toEqual([1]);

    // Ball 2 commits inside PostgreSQL (persisted & state.lastSeq=2), but commit ACK is lost
    mock.transaction.mockImplementationOnce(async (fn) => {
      await fn(makeTx());
      throw Object.assign(new Error("Connection terminated unexpectedly"), { code: "P1017" });
    });
    await expect(recordDelivery("demo", { batterRuns: 4, extraType: "NONE", additionalRuns: 0, isWicket: false }))
      .rejects.toMatchObject({ code: "P1017" });
    expect(state.lastSeq).toBe(2);
    expect(published).toEqual([1]); // Not published yet!

    // Ball 3 runs next: must NOT retry seq=2, must score seq=3, and must publish 2 then 3 in order
    mock.findMany
      .mockResolvedValueOnce([...persisted]) // tx innings_read after cache invalidation
      .mockResolvedValueOnce([...persisted]); // replay() reading committed balls 1..2
    mock.findUniqueOrThrow.mockResolvedValueOnce({ cycle: 1 });
    await recordDelivery("demo", { batterRuns: 2, extraType: "NONE", additionalRuns: 0, isWicket: false });

    expect(state.lastSeq).toBe(3);
    expect(persisted.map((b) => b.seq)).toEqual([1, 2, 3]);
    expect(published).toEqual([1, 2, 3]);
  } finally {
    off();
  }
});

it("preserves unpublishedFloor across repeated recovery failures until all committed balls are published", async () => {
  let state: Match = { ...baseMatch };
  const persisted: Ball[] = [];
  const published: number[] = [];
  const off = onDelivery((e) => published.push(e.seq));

  mock.queryRaw.mockImplementation(async () => [{ ...state, dbNow }]);
  mock.create.mockImplementation(async ({ data }) => {
    const b = {
      ...data, id: `b${data.seq}`, commentary: null,
      commentarySource: "PENDING" as const, commentaryAttempts: 0, commentaryRetryAt: null,
    };
    persisted.push(b);
    return b;
  });
  mock.update.mockImplementation(async ({ data }) => {
    state = { ...state, ...data };
    return state;
  });

  try {
    // Ball 1 succeeds
    await recordDelivery("demo", { batterRuns: 1, extraType: "NONE", additionalRuns: 0, isWicket: false });
    expect(published).toEqual([1]);

    // Ball 2 commits in DB, ACK lost
    mock.transaction.mockImplementationOnce(async (fn) => {
      await fn(makeTx());
      throw Object.assign(new Error("Connection reset"), { code: "P1017" });
    });
    await expect(recordDelivery("demo", { batterRuns: 2, extraType: "NONE", additionalRuns: 0, isWicket: false }))
      .rejects.toMatchObject({ code: "P1017" });

    // Ball 3 commits in DB, ACK ALSO lost -> floor must remain 2, not overwrite with 3!
    mock.findMany.mockResolvedValueOnce([...persisted]);
    mock.transaction.mockImplementationOnce(async (fn) => {
      await fn(makeTx());
      throw Object.assign(new Error("Connection reset"), { code: "P1017" });
    });
    await expect(recordDelivery("demo", { batterRuns: 4, extraType: "NONE", additionalRuns: 0, isWicket: false }))
      .rejects.toMatchObject({ code: "P1017" });
    expect(published).toEqual([1]);

    // Ball 4 commits, but replay() fails once mid-recovery -> unpublishedFloor must NOT be cleared!
    mock.findMany.mockResolvedValueOnce([...persisted]);
    mock.findUniqueOrThrow.mockRejectedValueOnce(Object.assign(new Error("Replay timeout"), { code: "P1008" }));
    await expect(recordDelivery("demo", { batterRuns: 1, extraType: "NONE", additionalRuns: 0, isWicket: false }))
      .rejects.toMatchObject({ code: "P1008" });
    expect(published).toEqual([1]);

    // Ball 5 commits and replay() succeeds -> recovers 2, 3, 4 before 5 in strict ascending order
    mock.findMany
      .mockResolvedValueOnce([...persisted]) // tx innings_read
      .mockImplementationOnce(async (args?: { where?: { seq?: { gt?: number; lte?: number } } }) =>
        persisted.filter((b) =>
          b.seq > (args?.where?.seq?.gt ?? 0) && b.seq <= (args?.where?.seq?.lte ?? Infinity),
        ),
      );
    mock.findUniqueOrThrow.mockResolvedValueOnce({ cycle: 1 });
    await recordDelivery("demo", { batterRuns: 6, extraType: "NONE", additionalRuns: 0, isWicket: false });

    expect(state.lastSeq).toBe(5);
    expect(persisted.map((b) => b.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(published).toEqual([1, 2, 3, 4, 5]);
  } finally {
    off();
  }
});

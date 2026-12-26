import { expect, it, vi } from "vitest";
import { coverageCounts } from "../src/ai/coverage.js";
import { createQuota, quotaDay, QuotaExceeded } from "../src/ai/quota.js";
import { quotaFixture } from "./quota-fixture.js";

it("serializes reservations across instances, retains uncertainty and separates estimates from reported tokens", async () => {
  const now = Date.parse("2026-12-25T23:00:00Z");
  const db = quotaFixture(() => now);
  const limits = { perMinute: 60, dailyUsage: 2 };
  const attempts = await Promise.allSettled(Array.from({ length: 6 }, () => db.open().reserve("cloudflare", "commentary", 1, limits)));
  const approved = attempts.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
  expect(approved).toHaveLength(2);
  expect(attempts.filter(result => result.status === "rejected")).toHaveLength(4);
  await db.open().finish(approved[0]!, { usage: { input: 12, output: 2, cost: .25 } });
  await db.open().finish(approved[1]!, { failure: true, cooldownUntil: new Date(now + 120_000) });
  await expect(db.open().reserve("cloudflare", "ask", .1, limits)).rejects.toBeInstanceOf(QuotaExceeded);
  expect(db.days.get("cloudflare:commentary:2026-12-25")).toMatchObject({
    requests: 2, estimatedUsage: 1.25, reportedInput: 12, reportedOutput: 2,
  });
  expect(db.days.get("cloudflare:commentary:2026-12-25")).toMatchObject({ reportedCalls: 1, failures: 1, exhausted: 4 });
});

it("uses UTC for Cloudflare, Pacific midnight with DST for Gemini and a rolling Groq day", async () => {
  let now = Date.parse("2026-07-01T23:59:30Z");
  const db = quotaFixture(() => now);
  const limits = { perMinute: 2, perDay: 1 };
  await db.open().reserve("cloudflare", "ask", 1, limits);
  await db.open().reserve("gemini", "ask", 1, limits);
  await db.open().reserve("groq", "moderation", 1, limits);
  now += 60_000;
  await db.open().reserve("cloudflare", "ask", 1, limits);
  expect(quotaDay("gemini", now)).toBe("2026-07-01");
  await expect(db.open().reserve("gemini", "ask", 1, limits)).rejects.toBeInstanceOf(QuotaExceeded);
  await expect(db.open().reserve("groq", "moderation", 1, limits)).rejects.toBeInstanceOf(QuotaExceeded);
  now = Date.parse("2026-07-02T07:00:00Z");
  await db.open().reserve("gemini", "ask", 1, limits);
  now = Date.parse("2026-07-02T23:59:30Z");
  await db.open().reserve("groq", "moderation", 1, limits);
});

it("keeps a provider cooldown across a daily reset and a new accounting instance", async () => {
  let now = Date.parse("2026-12-25T23:59:30Z");
  const db = quotaFixture(() => now);
  const limits = { perMinute: 5, perDay: 1 };
  const reservation = await db.open().reserve("cloudflare", "commentary", .2, limits);
  await db.open().finish(reservation, { failure: true, rateLimited: true, cooldownUntil: new Date(now + 120_000) });
  now += 60_000;
  await expect(db.open().reserve("cloudflare", "ask", .2, limits)).rejects.toMatchObject({retryAfter:60});
  now += 60_000;
  await db.open().reserve("cloudflare", "ask", .2, limits);
  expect(db.days.get("cloudflare:commentary:2026-12-25")).toMatchObject({ exhausted: 1, failures: 1 });
});

it("does not retry an ambiguous transaction failure and backs off admission", async () => {
  vi.useFakeTimers({ toFake: ["performance"] });
  try {
    const failure = Object.assign(Error("ambiguous completion"), { code: "P2028" });
    const transaction = vi.fn().mockRejectedValue(failure);
    const quota = createQuota({ $transaction: transaction } as unknown as Parameters<typeof createQuota>[0]);
    const reserve = () => quota.reserve("cloudflare", "commentary", 1, { perMinute: 10 });
    await expect(reserve()).rejects.toBe(failure);
    await expect(reserve()).rejects.toThrow("AI unavailable");
    expect(transaction).toHaveBeenCalledExactlyOnceWith(expect.any(Function), { maxWait: 2000, timeout: 4000 });
    await expect(quota.reserve("groq", "moderation", 1, { perMinute: 10 })).rejects.toBe(failure);
    vi.advanceTimersByTime(10_000);
    await expect(reserve()).rejects.toBe(failure);
    expect(transaction).toHaveBeenCalledTimes(3);
  } finally { vi.useRealTimers(); }
});

it("rejects repeated exhaustion locally and bounds concurrent database admissions", async () => {
  const db = quotaFixture(Date.now);
  const quota = db.open();
  const day = quotaDay("cloudflare", Date.now());
  const reserve = () => quota.reserve("cloudflare", "ask", 1, { perMinute: 1 });
  const attempts = await Promise.allSettled([reserve(), reserve(), reserve(), reserve()]);
  expect(attempts.filter(attempt => attempt.status === "fulfilled")).toHaveLength(1);
  for (let i = 0; i < 3; i++) await expect(reserve()).rejects.toBeInstanceOf(QuotaExceeded);
  expect(db.days.get("cloudflare:ask:" + day)).toMatchObject({ requests: 1, exhausted: 1 });
});

it("includes pending and fallback in coverage and distinguishes an empty window", () => {
  expect(coverageCounts([
    { commentarySource: "AI", _count: { _all: 2 } },
    { commentarySource: "FALLBACK", _count: { _all: 3 } },
    { commentarySource: "PENDING", _count: { _all: 1 } },
  ])).toEqual({ total: 6, ai: 2, fallback: 3, pending: 1, genuinePercent: 33.33 });
  expect(coverageCounts([]).genuinePercent).toBeNull();
});

it("enforces a shared cross-task daily neuron ceiling atomically across restarts and reconciliation", async () => {
  const now = Date.parse("2026-12-26T12:00:00Z");
  const db = quotaFixture(() => now);
  const shared = { perMinute: 60, dailyUsage: 5, sharedDailyUsage: 6 };

  // Concurrent cross-task calls sum to at most 6 neurons even though each task allows 5.
  const results = await Promise.allSettled([
    db.open().reserve("cloudflare", "commentary", 3, shared),
    db.open().reserve("cloudflare", "summary", 3, shared),
    db.open().reserve("cloudflare", "ask", 3, shared),
  ]);
  const approved = results.flatMap(r => r.status === "fulfilled" ? [r.value] : []);
  expect(approved).toHaveLength(2);
  expect(results.filter(r => r.status === "rejected")).toHaveLength(1);

  // Fresh instance (simulating restart) sees the persisted combined total and rejects another call.
  await expect(db.open().reserve("cloudflare", "ask", 1, shared)).rejects.toBeInstanceOf(QuotaExceeded);

  // Reconciling actual reported usage down frees headroom for a subsequent task.
  await db.open().finish(approved[0]!, { usage: { input: 100, output: 10, cost: 1 } });
  const third = await db.open().reserve("cloudflare", "ask", 2, shared);
  expect(third.task).toBe("ask");
});

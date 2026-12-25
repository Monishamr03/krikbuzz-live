import { afterEach, expect, it, vi } from "vitest";
import { classifyError, deliveryPublished, isLiveDegraded, publicationStats, simulatorFailed, simulatorStarted, simulatorStopped, simulatorSucceeded } from "../src/runtime/monitor.js";
import { createQuota } from "../src/ai/quota.js";
import { settle } from "../src/modules/predictions/service.js";
import type { Ball, Prisma } from "@prisma/client";

afterEach(() => {
  simulatorStopped();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("classifies Prisma error codes into sanitized categories", () => {
  expect(classifyError("P2028")).toBe("pool_or_tx_timeout");
  expect(classifyError("P2024")).toBe("pool_or_tx_timeout");
  expect(classifyError("P1001")).toBe("connection_unreachable");
  expect(classifyError("P1017")).toBe("connection_unreachable");
  expect(classifyError("P2002")).toBe("unique_conflict");
  expect(classifyError("P2025")).toBe("db_error");
  expect(classifyError(undefined)).toBe("unknown");
});

it("tracks publication intervals and logs every gap exceeding 3000ms without throttling", () => {
  vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const before = publicationStats().gapsOverDeadline;

  deliveryPublished(1001, { lockMs: 5, readMs: 10, writeMs: 15, settleMs: 0 });
  vi.advanceTimersByTime(3500);
  deliveryPublished(1002, { lockMs: 120, readMs: 40, writeMs: 80, settleMs: 0 });
  vi.advanceTimersByTime(4200);
  deliveryPublished(1003, { lockMs: 250, readMs: 60, writeMs: 90, settleMs: 100 });

  const stats = publicationStats();
  expect(stats.count).toBeGreaterThanOrEqual(2);
  expect(stats.maxMs).toBeGreaterThanOrEqual(4200);
  expect(stats.gapsOverDeadline).toBe(before + 2);

  // Flush microtasks where diagnostic logs are emitted.
  return Promise.resolve().then(() => {
    const gapLogs = warn.mock.calls.filter(([msg]) => msg === "Demo publication gap exceeded deadline");
    expect(gapLogs.length).toBeGreaterThanOrEqual(2);
    expect(gapLogs.at(-1)?.[1]).toMatchObject({
      stage: "delivery.publish",
      seq: 1003,
      lockMs: 250,
      settleMs: 100,
    });
  });
});

it("marks live path degraded on simulator failure and clears on recovery", () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  simulatorStarted();
  simulatorSucceeded(1);
  expect(isLiveDegraded()).toBe(false);
  simulatorFailed({ stage: "delivery.ball_insert", code: "P2028" });
  expect(isLiveDegraded()).toBe(true);
  simulatorSucceeded(2);
  expect(isLiveDegraded()).toBe(false);
});

it("updates quota day directly without opening a transaction when no cooldown is set", async () => {
  const $transaction = vi.fn();
  const update = vi.fn().mockResolvedValue({});
  const q = createQuota({ $transaction, aiQuotaDay: { update } } as unknown as Parameters<typeof createQuota>[0]);
  await q.finish({ provider: "cloudflare", task: "commentary", day: "2026-12-26", estimate: 0.1 }, {
    usage: { input: 20, output: 3, cost: 0.06 },
  });
  expect($transaction).not.toHaveBeenCalled();
  expect(update).toHaveBeenCalledTimes(1);
});

it("skips redundant ball.aggregate when recordDelivery passes precomputed over runs", async () => {
  const aggregate = vi.fn();
  const $executeRaw = vi.fn().mockResolvedValue(0);
  const tx = { ball: { aggregate }, $executeRaw } as unknown as Prisma.TransactionClient;
  const ball = { matchId: "demo", cycle: 1, innings: 1, over: 1, isLegal: true, legalBallInOver: 6, seq: 6 } as Ball;
  await settle(tx, ball, 9);
  expect(aggregate).not.toHaveBeenCalled();
  expect($executeRaw).toHaveBeenCalledTimes(1);
});

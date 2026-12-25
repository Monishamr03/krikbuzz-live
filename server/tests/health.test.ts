import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { createReadiness } from "../src/runtime/readiness.js";

const db = vi.hoisted(() => ({ transaction: vi.fn(), findDemo: vi.fn() }));
vi.mock("../src/db/prisma.js", () => ({ prisma: { $transaction: db.transaction } }));

describe("GET /api/health", () => {
  const app = createApp();

  it("returns 200 with { status: 'ok' }", async () => {
    const res = await request(app).get("/api/health");

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/application\/json/);
    expect(res.body).toEqual({ status: "ok" });
  });

  it("returns 404 JSON for unknown routes", async () => {
    const res = await request(app).get("/api/does-not-exist");

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Not found", code: "NOT_FOUND" });
  });
});

it("requires a reachable, auto-live demo and fresh simulator for readiness", async () => {
  db.transaction.mockImplementation(fn => fn({ match: { findUnique: db.findDemo } }));
  db.findDemo.mockResolvedValue({ isAutoLive: true });
  let fresh = true;
  const app = createApp(undefined, createReadiness(undefined, () => fresh));
  await request(app).get("/api/ready").expect("Cache-Control", "no-store").expect(200, { status: "ready" });
  fresh = false;
  await request(app).get("/api/ready").expect(503, { status: "not_ready" });
  expect(db.findDemo).toHaveBeenCalledTimes(1);
  expect(db.findDemo).toHaveBeenCalledWith({ where: { id: "demo" }, select: { isAutoLive: true } });
  db.findDemo.mockResolvedValue(null);
  await request(createApp(undefined, createReadiness(undefined, () => true)))
    .get("/api/ready").expect(503, { status: "not_ready" });
  db.findDemo.mockRejectedValue(Error("private connection details"));
  await request(createApp(undefined, createReadiness(undefined, () => true)))
    .get("/api/ready").expect(503, { status: "not_ready" });
  await request(app).get("/api/health").expect(200, { status: "ok" });
});

it("bounds readiness latency, coalesces slow probes and recovers after the probe settles", async () => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  try {
    let finish!: (value: boolean) => void;
    const probe = vi.fn(() => new Promise<boolean>(resolve => { finish = resolve; }));
    const ready = createReadiness(probe, () => true);
    const responses = [ready(), ready()];
    await vi.advanceTimersByTimeAsync(1000);
    expect(await Promise.all(responses)).toEqual([false, false]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await ready()).toBe(false);
    expect(probe).toHaveBeenCalledTimes(1);
    finish(true);
    await vi.advanceTimersByTimeAsync(2001);
    probe.mockResolvedValueOnce(true);
    expect(await ready()).toBe(true);
    expect(probe).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});

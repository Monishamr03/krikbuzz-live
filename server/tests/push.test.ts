import { beforeEach, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { issueToken } from "../src/middleware/auth.js";
import {
  buildWicketPayload,
  isValidPushEndpoint,
  startPushDispatcher,
} from "../src/modules/push/service.js";
import { onDelivery } from "../src/modules/matches/service.js";

const mock = vi.hoisted(() => ({
  findUser: vi.fn(),
  findMatch: vi.fn(),
  countSub: vi.fn(),
  upsertSub: vi.fn(),
  findManySub: vi.fn(),
  deleteManySub: vi.fn(),
}));

vi.mock("../src/db/prisma.js", () => ({
  prisma: {
    user: { findUnique: mock.findUser },
    match: { findUnique: mock.findMatch },
    pushSubscription: {
      count: mock.countSub,
      upsert: mock.upsertSub,
      findMany: mock.findManySub,
      deleteMany: mock.deleteManySub,
    },
  },
}));

const deliveryListeners = new Set<(event: unknown) => void>();
vi.mock("../src/modules/matches/service.js", async () => {
  const actual = await vi.importActual<typeof import("../src/modules/matches/service.js")>("../src/modules/matches/service.js");
  return {
    ...actual,
    onDelivery: (listener: (event: unknown) => void) => {
      deliveryListeners.add(listener);
      return () => deliveryListeners.delete(listener);
    },
  };
});

const validEndpoint = "https://fcm.googleapis.com/fcm/send/test-token-123";
const validSub = {
  endpoint: validEndpoint,
  keys: {
    p256dh: "BOr4d8kZ0uK8xF3gT9wL1mN2pQ5rS7tU9vW1xY3zA5bC7dE9fG",
    auth: "aBcDeFgHiJkLmNoPqRsTuVwX",
  },
};

beforeEach(() => {
  vi.resetAllMocks();
  deliveryListeners.clear();
  mock.findUser.mockResolvedValue({ id: "fan-1", email: "fan@example.com", name: "Fan", role: "FAN" });
  mock.findMatch.mockResolvedValue({ id: "demo" });
  mock.upsertSub.mockResolvedValue({ id: "sub-1", matchId: "demo", createdAt: new Date() });
  mock.deleteManySub.mockResolvedValue({ count: 1 });
});

it("blocks SSRF endpoints, private IPs, localhost, and non-HTTPS URLs in all environments", () => {
  expect(isValidPushEndpoint(validEndpoint)).toBe(true);
  expect(isValidPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/abc")).toBe(true);
  expect(isValidPushEndpoint("http://127.0.0.1:4000/hook")).toBe(false);
  expect(isValidPushEndpoint("http://localhost:9999/test")).toBe(false);
  expect(isValidPushEndpoint("http://169.254.169.254/latest/meta-data")).toBe(false);
  expect(isValidPushEndpoint("https://evil.example.com/collect")).toBe(false);
  expect(isValidPushEndpoint("https://fcm.googleapis.com.evil.example/send")).toBe(false);
  expect(isValidPushEndpoint("https://user:pass@fcm.googleapis.com/send")).toBe(false);
});

it("enforces auth, validates payloads, upserts idempotently, and checks ownership on unsubscribe", async () => {
  const origPub = env.VAPID_PUBLIC_KEY;
  const origPriv = env.VAPID_PRIVATE_KEY;
  const origSub = env.VAPID_SUBJECT;
  const mutableEnv = env as { VAPID_PUBLIC_KEY?: string; VAPID_PRIVATE_KEY?: string; VAPID_SUBJECT?: string };
  mutableEnv.VAPID_PUBLIC_KEY = "public-test-key";
  mutableEnv.VAPID_PRIVATE_KEY = "private-test-key";
  mutableEnv.VAPID_SUBJECT = "mailto:test@example.com";

  try {
    const app = createApp();
    const token = await issueToken("fan-1");

    // Public config reports enabled + public key only (never private key!)
    const cfg = await request(app).get("/api/push/config").expect(200);
    expect(cfg.body).toEqual({ enabled: true, publicKey: "public-test-key" });
    expect(JSON.stringify(cfg.body)).not.toContain("private-test-key");

    // Unauthenticated subscribe/unsubscribe rejected
    await request(app).post("/api/push/matches/demo/subscribe").send(validSub).expect(401);
    await request(app).post("/api/push/matches/demo/unsubscribe").send({ endpoint: validEndpoint }).expect(401);

    // Unsafe endpoint rejected (SSRF protection)
    await request(app)
      .post("/api/push/matches/demo/subscribe")
      .set("Authorization", `Bearer ${token}`)
      .send({ ...validSub, endpoint: "http://169.254.169.254/latest/meta-data" })
      .expect(400);

    // Valid subscribe upserts cleanly (prevents duplicates)
    await request(app)
      .post("/api/push/matches/demo/subscribe")
      .set("Authorization", `Bearer ${token}`)
      .send(validSub)
      .expect(201);
    expect(mock.upsertSub).toHaveBeenCalledTimes(1);

    // Unsubscribe enforces authenticated userId ownership
    await request(app)
      .post("/api/push/matches/demo/unsubscribe")
      .set("Authorization", `Bearer ${token}`)
      .send({ endpoint: validEndpoint })
      .expect(200, { removed: 1 });
    expect(mock.deleteManySub).toHaveBeenCalledWith({
      where: { userId: "fan-1", matchId: "demo", endpoint: validEndpoint },
    });
  } finally {
    mutableEnv.VAPID_PUBLIC_KEY = origPub;
    mutableEnv.VAPID_PRIVATE_KEY = origPriv;
    mutableEnv.VAPID_SUBJECT = origSub;
  }
});

it("dispatches wicket-only notifications, deduplicates seq, prunes 404/410 expired endpoints, and never throws", async () => {
  mock.findManySub.mockResolvedValue([
    { id: "s1", endpoint: validEndpoint, p256dh: validSub.keys.p256dh, auth: validSub.keys.auth },
    { id: "s1-other-user", endpoint: validEndpoint, p256dh: validSub.keys.p256dh, auth: validSub.keys.auth },
    { id: "s2", endpoint: "https://fcm.googleapis.com/fcm/send/expired-410", p256dh: validSub.keys.p256dh, auth: validSub.keys.auth },
  ]);

  const send = vi.fn().mockImplementation(async (sub: { endpoint: string }) => {
    if (sub.endpoint.includes("expired-410")) {
      throw Object.assign(new Error("Gone"), { statusCode: 410 });
    }
    return {};
  });

  const stop = startPushDispatcher({ send });
  expect(onDelivery).toBeDefined();

  const baseMatch = { title: "Demo Match" };
  // Non-wicket ball -> zero push notifications
  for (const l of deliveryListeners) {
    l({ matchId: "demo", match: baseMatch, ball: { seq: 1, isWicket: false, batterName: "A. Mehta", inningsRuns: 4, inningsWickets: 0, overs: "0.1" } });
  }
  await new Promise(r => setTimeout(r, 20));
  expect(send).not.toHaveBeenCalled();

  // Wicket ball -> sent once per subscriber; duplicate emission ignored
  const wicketEvent = {
    matchId: "demo", match: baseMatch,
    ball: { seq: 2, isWicket: true, batterName: "A. Mehta", inningsRuns: 4, inningsWickets: 1, overs: "0.2" },
  };
  for (const l of deliveryListeners) {
    l(wicketEvent);
    l(wicketEvent); // duplicate!
  }
  await new Promise(r => setTimeout(r, 40));

  expect(send).toHaveBeenCalledTimes(2);
  expect(JSON.parse(send.mock.calls[0]![1])).toEqual(
    buildWicketPayload("demo", "Demo Match", 2, "A. Mehta", 4, 1, "0.2"),
  );
  // 410 expired subscription pruned cleanly
  expect(mock.deleteManySub).toHaveBeenCalledWith({
    where: { endpoint: "https://fcm.googleapis.com/fcm/send/expired-410" },
  });

  await stop();
});

it("gracefully disables push config when VAPID credentials are absent", async () => {
  const mutableEnv = env as { VAPID_PUBLIC_KEY?: string; VAPID_PRIVATE_KEY?: string; VAPID_SUBJECT?: string };
  const orig = { pub: mutableEnv.VAPID_PUBLIC_KEY, priv: mutableEnv.VAPID_PRIVATE_KEY, sub: mutableEnv.VAPID_SUBJECT };
  mutableEnv.VAPID_PUBLIC_KEY = undefined;
  mutableEnv.VAPID_PRIVATE_KEY = undefined;
  mutableEnv.VAPID_SUBJECT = undefined;
  try {
    const app = createApp();
    const res = await request(app).get("/api/push/config").expect(200);
    expect(res.body).toEqual({ enabled: false, publicKey: null });
  } finally {
    mutableEnv.VAPID_PUBLIC_KEY = orig.pub;
    mutableEnv.VAPID_PRIVATE_KEY = orig.priv;
    mutableEnv.VAPID_SUBJECT = orig.sub;
  }
});

import { randomUUID } from "node:crypto";
import type { User } from "@prisma/client";
import bcrypt from "bcrypt";
import express from "express";
import { decodeJwt } from "jose";
import request from "supertest";
import { beforeEach, expect, it, vi } from "vitest";
import { env, parseEnv } from "../src/config/env.js";
import { createApp } from "../src/app.js";
import { requireAuth, requireRole } from "../src/middleware/auth.js";

const rows = new Map<string, User>();
vi.mock("../src/db/prisma.js", () => ({
  prisma: { user: {
    create({ data }: { data: Omit<User, "id" | "createdAt"> }) {
      if (rows.has(data.email)) throw Object.assign(new Error(), { code: "P2002" });
      const row = { ...data, id: randomUUID(), createdAt: new Date() };
      rows.set(data.email, row);
      const { id, email, name, role } = row;
      return { id, email, name, role };
    },
    findUnique({ where, select }: { where: Partial<User>, select: Record<string, boolean> }) {
      const row = [...rows.values()].find(u => u.id === where.id || u.email === where.email);
      return row && Object.fromEntries(Object.entries(row).filter(([key]) => select[key]));
    },
  } },
}));

const email = "fan@example.org";
const password = randomUUID();
const signup = { email: " FAN@example.org ", password, name: " Mira " };
const login = { email, password };
const simulate = "/api/matches/demo/simulate";
let app: ReturnType<typeof createApp>;
beforeEach(() => {
  rows.clear();
  app = createApp();
});
const register = () => request(app).post("/api/auth/signup").send(signup).expect(201);
const signIn = (body: object) => request(app).post("/api/auth/login").send(body);

it("normalizes signup, hashes at cost 10 and returns only public fields", async () => {
  const { body } = await register();
  const row = rows.get(email)!;
  expect(body).toEqual({ token: expect.any(String), user: { id: row.id, email, name: "Mira", role: "FAN" } });
  expect(bcrypt.getRounds(row.passwordHash)).toBe(10);
  expect(await bcrypt.compare(password, row.passwordHash)).toBe(true);
  expect(decodeJwt(body.token)).toMatchObject({ sub: row.id, exp: expect.any(Number) });
});
it("logs in and restores a session without exposing the hash", async () => {
  const { body } = await register();
  const result = await signIn({ ...login, email: signup.email }).expect(200);
  expect(result.body).toEqual({ token: expect.any(String), user: body.user });
  await request(app).get("/api/auth/me").set("Authorization", "Bearer " + result.body.token)
    .expect(200, { user: body.user });
});
it("handles duplicate normalized emails", async () => {
  await register();
  await request(app).post("/api/auth/signup").send({ ...signup, email }).expect(409);
});
it.each([{ email: "bad" }, { password: randomUUID().slice(0, 7) }, { password: password.repeat(4) },
  { name: " " }, { name: 42 }])("rejects invalid registration %#", async invalid => {
  await request(app).post("/api/auth/signup").send({ ...signup, ...invalid }).expect(400);
  expect(rows.size).toBe(0);
});
it("rejects malformed JSON without echoing it", async () => {
  const result = await signInMalformed();
  expect(result.body).toEqual({ error: "Invalid request body." });
});
function signInMalformed() {
  return request(app).post("/api/auth/login").type("json").send("{").expect(400);
}
it("uses identical failures for unknown accounts and wrong passwords", async () => {
  await register();
  const wrong = await signIn({ email, password: randomUUID() }).expect(401);
  const missing = await signIn({ email: "missing@example.org", password }).expect(401);
  expect(wrong.body).toEqual(missing.body);
});
it("checks password bytes beyond bcrypt's cutoff", async () => {
  const prefix = password.repeat(2);
  await request(app).post("/api/auth/signup").send({ ...signup, password: prefix + password }).expect(201);
  await signIn({ email, password: prefix + password }).expect(200);
  await signIn({ email, password: prefix + randomUUID() }).expect(401);
});
it("rejects a multibyte suffix that would match a legacy bcrypt hash after truncation", async () => {
  const legacy = "\u00e9".repeat(36);
  await request(app).post("/api/auth/signup").send({ ...signup, password: legacy }).expect(201);
  await signIn({ email, password: legacy + "x" }).expect(401);
  await signIn({ email, password: legacy }).expect(200);
});

it("requires a token", async () => {
  await request(app).post(simulate).expect(401);
});
it("rejects invalid tokens", async () => {
  await request(app).post(simulate).set("Authorization", "Bearer invalid").expect(401);
});
it("rejects modified signatures", async () => {
  const { body } = await register();
  await request(app).post(simulate).set("Authorization", "Bearer " + body.token + "x").expect(401);
});
it("rejects expired tokens", async () => {
  const { body } = await register();
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(Date.now() + 3601_000);
    await request(app).post(simulate).set("Authorization", "Bearer " + body.token).expect(401);
  } finally { vi.useRealTimers(); }
});
it("ignores submitted roles and denies fan access", async () => {
  const result = await request(app).post("/api/auth/signup").send({ ...signup, role: "ADMIN" }).expect(201);
  expect(result.body.user.role).toBe("FAN");
  await request(app).post(simulate).set("Authorization", "Bearer " + result.body.token).expect(403);
});
it("admits a current admin and respects a later demotion", async () => {
  const probe = express();
  probe.post(simulate, requireAuth, requireRole("ADMIN"), (_req, res) => res.sendStatus(204));
  await register();
  const row = rows.get(email)!;
  row.role = "ADMIN";
  const { body } = await signIn(login).expect(200);
  const hit = () => request(probe).post(simulate).set("Authorization", "Bearer " + body.token);
  await hit().expect(204);
  row.role = "FAN";
  await hit().expect(403);
});
it("limits repeated requests across login and signup", async () => {
  for (let i = 0; i < 10; i++) await signIn({}).expect(400);
  await request(app).post("/api/auth/signup").send(signup).expect(429).expect("Retry-After", /\d+/);
});


it("sets security headers, preserves CORS, and rejects bodies over 64 KB", async () => {
  const response = await request(app).get("/api/health").set("Origin", env.corsOrigins[0]!).expect(200)
    .expect("X-Content-Type-Options", "nosniff").expect("X-Frame-Options", "DENY")
    .expect("Content-Security-Policy", /frame-ancestors 'none'/)
    .expect("Access-Control-Allow-Origin", env.corsOrigins[0]!);
  expect(response.headers).not.toHaveProperty("x-powered-by");
  await signIn({ password: "x".repeat(65536) }).expect(413, { error: "Invalid request body." });
});

it("requires explicit HTTPS origins and rejects weak secrets and unsafe proxy settings in production", () => {
  const production = { NODE_ENV: "production", JWT_SECRET: env.JWT_SECRET, CORS_ORIGIN: "https://example.org" };
  expect(parseEnv({ ...production, TRUST_PROXY: "127.0.0.1, 10.1.0.0/24" }).trustedProxies)
    .toEqual(["127.0.0.1", "10.1.0.0/24"]);
  expect(() => parseEnv({ ...production, CORS_ORIGIN: undefined })).toThrow(/CORS_ORIGIN/);
  expect(() => parseEnv({ ...production, CORS_ORIGIN: "https://example.org/path,*" })).toThrow(/CORS_ORIGIN/);
  expect(() => parseEnv({ ...production, JWT_SECRET: "x".repeat(64) })).toThrow(/JWT_SECRET/);
  expect(() => parseEnv({ ...production, TRUST_PROXY: "true" })).toThrow(/TRUST_PROXY/);
});

it.each([false, true])("enforces auth and Ask IP limits with trusted proxy set to %s", async trusted => {
  const previous = env.trustedProxies;
  env.trustedProxies = trusted ? ["127.0.0.1"] : [];
  try {
    const proxied = createApp();
    const hit = (path: string, ip: string, forged: string) => request(proxied).post(path)
      .set("X-Forwarded-For", forged + ", " + ip).send({});
    for (let i = 0; i < 10; i++) {
      await hit("/api/auth/login", "192.0.2.1", "198.51.100." + i).expect(400);
      await hit("/api/matches/demo/ask", "192.0.2.1", "198.51.100." + i).expect(400);
    }
    await hit("/api/auth/signup", "192.0.2.1", "198.51.100.30").expect(429);
    await hit("/api/matches/demo/ask", "192.0.2.1", "198.51.100.30").expect(429);
    await hit("/api/auth/login", "192.0.2.2", "198.51.100.30").expect(trusted ? 400 : 429);
    await hit("/api/matches/demo/ask", "192.0.2.2", "198.51.100.30").expect(trusted ? 400 : 429);
  } finally {
    env.trustedProxies = previous;
  }
});

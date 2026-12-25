import { randomBytes } from "node:crypto";
import bcrypt from "bcrypt";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { prisma } from "../../db/prisma.js";
import { issueToken, publicFields, requireAuth } from "../../middleware/auth.js";

import { hashPassword, matchesPassword, passwordSchema } from "./password.js";

const dummyHash = bcrypt.hash(randomBytes(32), 10);
const credentials = z.object({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  password: passwordSchema,
});
const registration = credentials.extend({
  name: z.string().trim().min(2).max(60).refine(value => !/[\uD800-\uDFFF]/u.test(value) && !value.includes("\0")),
});

export function authRouter() {
  const router = Router();
  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  router.get("/me", requireAuth, (_req, res) => {
    res.json({ user: res.locals.user });
  });
  router.use(rateLimit({
    validate: { xForwardedForHeader: false }, // An untrusted proxy header is ignored by Express.
    windowMs: 60_000, limit: 10, standardHeaders: "draft-7", legacyHeaders: false,
    message: { error: "Too many attempts. Try again in a minute." },
  }));

  router.post("/signup", async (req, res) => {
    const input = registration.safeParse(req.body);
    if (!input.success) {
      res.status(400).json({ error: "Use a valid email, a 2–60 character name and an 8–128 character password." });
      return;
    }
    const { email, name, password } = input.data;
    const passwordHash = await hashPassword(password);
    try {
      const user = await prisma.user.create({
        data: { email, name, passwordHash, role: "FAN" }, select: publicFields,
      });
      res.status(201).json({ token: await issueToken(user.id), user });
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "P2002") {
        res.status(409).json({ error: "Email already registered. Please log in." });
        return;
      }
      throw error;
    }
  });

  router.post("/login", async (req, res) => {
    const input = credentials.safeParse(req.body);
    if (!input.success) {
      res.status(400).json({ error: "Use a valid email and an 8–128 character password." });
      return;
    }
    const { email, password } = input.data;
    const account = await prisma.user.findUnique({
      where: { email }, select: { ...publicFields, passwordHash: true },
    });
    const valid = await matchesPassword(password, account?.passwordHash ?? await dummyHash);
    if (!account || !valid) {
      res.status(401).json({ error: "Incorrect email or password." });
      return;
    }
    const { id, name, role } = account;
    res.json({ token: await issueToken(id), user: { id, name, email, role } });
  });
  return router;
}

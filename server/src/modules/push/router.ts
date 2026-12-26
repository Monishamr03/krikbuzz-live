import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { env } from "../../config/env.js";
import { prisma } from "../../db/prisma.js";
import { requireAuth } from "../../middleware/auth.js";
import { isPushConfigured, isValidPushEndpoint } from "./service.js";

const matchIdSchema = z.string().trim().min(1).max(128).regex(/^[\w-]+$/);
const subscribeSchema = z.strictObject({
  endpoint: z.string().trim().min(10).max(512).refine(
    value => isValidPushEndpoint(value),
    "Unsupported or unsafe push subscription endpoint.",
  ),
  keys: z.strictObject({
    p256dh: z.string().trim().min(16).max(200).regex(/^[A-Za-z0-9+/=_-]+$/),
    auth: z.string().trim().min(8).max(100).regex(/^[A-Za-z0-9+/=_-]+$/),
  }),
});
const unsubscribeSchema = z.strictObject({
  endpoint: z.string().trim().min(10).max(512),
});

export function pushRouter() {
  const router = Router();
  const limiter = rateLimit({
    windowMs: 60_000,
    limit: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many notification requests. Please wait a minute." },
  });

  // Public VAPID key & availability check so the UI can show supported/disabled state safely.
  router.get("/config", (_req, res) => {
    if (!isPushConfigured(env)) {
      res.json({ enabled: false, publicKey: null });
      return;
    }
    res.json({ enabled: true, publicKey: env.VAPID_PUBLIC_KEY! });
  });

  router.get("/matches/:id/status", requireAuth, async (req, res) => {
    const id = matchIdSchema.safeParse(req.params.id);
    if (!id.success) {
      res.status(400).json({ error: "Invalid match ID." });
      return;
    }
    const count = await prisma.pushSubscription.count({
      where: { userId: res.locals.user.id, matchId: id.data },
    });
    res.json({ subscribed: count > 0, count });
  });

  router.post("/matches/:id/subscribe", limiter, requireAuth, async (req, res) => {
    if (!isPushConfigured(env)) {
      res.status(503).json({ error: "Push notifications are not configured on this server.", code: "PUSH_DISABLED" });
      return;
    }
    const id = matchIdSchema.safeParse(req.params.id);
    const body = subscribeSchema.safeParse(req.body);
    if (!id.success || !body.success) {
      res.status(400).json({ error: "Invalid push subscription payload." });
      return;
    }
    const match = await prisma.match.findUnique({ where: { id: id.data }, select: { id: true } });
    if (!match) {
      res.status(404).json({ error: "Match not found." });
      return;
    }

    const userId: string = res.locals.user.id;
    const { endpoint, keys } = body.data;
    const record = await prisma.pushSubscription.upsert({
      where: { userId_matchId_endpoint: { userId, matchId: id.data, endpoint } },
      create: { userId, matchId: id.data, endpoint, p256dh: keys.p256dh, auth: keys.auth },
      update: { p256dh: keys.p256dh, auth: keys.auth },
      select: { id: true, matchId: true, createdAt: true },
    });
    res.status(201).json({ subscription: record });
  });

  router.post("/matches/:id/unsubscribe", limiter, requireAuth, async (req, res) => {
    const id = matchIdSchema.safeParse(req.params.id);
    const body = unsubscribeSchema.safeParse(req.body);
    if (!id.success || !body.success) {
      res.status(400).json({ error: "Invalid unsubscribe request." });
      return;
    }
    const deleted = await prisma.pushSubscription.deleteMany({
      where: {
        userId: res.locals.user.id,
        matchId: id.data,
        endpoint: body.data.endpoint,
      },
    });
    res.json({ removed: deleted.count });
  });

  return router;
}

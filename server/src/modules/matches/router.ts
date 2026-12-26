import { Router } from "express";
import { z } from "zod";
import { requireAuth, requireRole } from "../../middleware/auth.js";
import { env } from "../../config/env.js";
import { listMatches, missedBalls, recordDelivery } from "./service.js";
import { buckets, personal, standings, submit } from "../predictions/service.js";
import { listSummaries } from "../../ai/summary.js";
import { prisma } from "../../db/prisma.js";

const matchId = z.string().trim().min(1).max(128).regex(/^[\w-]+$/);
const query = z.strictObject({
  since: z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(0).max(2147483647)).optional(),
});
const controlled = z.strictObject({
  batterRuns: z.int().min(0).max(6).default(0),
  extraType: z.enum(["NONE", "WIDE", "NO_BALL"]).default("NONE"),
  additionalRuns: z.int().min(0).max(4).default(0),
  isWicket: z.boolean().default(false),
}).refine(d => !(d.isWicket && (d.extraType !== "NONE" || d.batterRuns)) &&
  (d.extraType === "WIDE" ? !d.batterRuns : !d.additionalRuns));

export const matches = Router();
const pick = z.strictObject({
  innings: z.int().min(1).max(2), over: z.int().positive().max(2147483647), bucket: z.enum(buckets),
});
const cycle = z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(z.int().max(2147483647)).optional();
matches.post("/:id/predictions", requireAuth, requireRole("FAN"), async (req, res) => {
  const id = matchId.safeParse(req.params.id);
  const body = pick.safeParse(req.body);
  const expected = cycle.safeParse(req.get("X-Match-Cycle"));
  if (!id.success || !body.success || !expected.success || Object.keys(req.query).length) {
    res.status(400).json({ error: "Invalid prediction." });
    return;
  }
  const result = await submit(id.data, res.locals.user.id, body.data, expected.data);
  res.status(result.status).json(result.body);
});
matches.get("/:id/predictions/me", requireAuth, requireRole("FAN"), async (req, res) => {
  const id = matchId.safeParse(req.params.id);
  if (!id.success || Object.keys(req.query).length) {
    res.status(400).json({ error: "Invalid request." });
    return;
  }
  const data = await personal(id.data, res.locals.user.id);
  res.set("Cache-Control", "private, no-store");
  if (!data) res.status(404).json({ error: "Match not found." });
  else res.json(data);
});
matches.get("/:id/leaderboard", async (req, res) => {
  const id = matchId.safeParse(req.params.id);
  if (!id.success || Object.keys(req.query).length) {
    res.status(400).json({ error: "Invalid request." });
    return;
  }
  if (!await prisma.match.findUnique({ where: { id: id.data }, select: { id: true } })) {
    res.status(404).json({ error: "Match not found." });
    return;
  }
  res.json({ matchId: id.data, leaderboard: await standings(prisma, id.data) });
});
const summaryQuery = z.strictObject({
  cycle: z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(z.int().max(2147483647)).optional(),
});
matches.get("/:id/summaries", async (req, res) => {
  const id = matchId.safeParse(req.params.id);
  const params = summaryQuery.safeParse(req.query);
  if (!id.success || !params.success) {
    res.status(400).json({ error: "Invalid match ID or cycle." });
    return;
  }
  const result = await listSummaries(id.data, params.data.cycle);
  if (!result) res.status(404).json({ error: "Match not found." });
  else res.json(result);
});
matches.get("/", async (_req, res) => {
  res.json({ matches: await listMatches() });
});
matches.get("/:id/balls", async (req, res) => {
  const id = matchId.safeParse(req.params.id);
  const params = query.safeParse(req.query);
  if (!id.success || !params.success) {
    res.status(400).json({ error: "Invalid match ID or sequence." });
    return;
  }
  const balls = await missedBalls(id.data, params.data.since ?? 0);
  if (!balls) res.status(404).json({ error: "Match not found." });
  else res.json({ balls });
});
matches.post("/:id/simulate", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const id = matchId.safeParse(req.params.id);
  const body = req.body === undefined ? {} : req.body;
  const input = controlled.safeParse(body);
  if (!id.success || !input.success) {
    res.status(400).json({ error: "Invalid match ID or delivery." });
    return;
  }
  if (id.data === "demo" && !env.ENABLE_SIMULATOR) {
    res.status(409).json({
      error: "Demo simulation is disabled on read-only replicas.",
      code: "READ_ONLY_REPLICA",
    });
    return;
  }
  const saved = await recordDelivery(id.data, Object.keys(body).length ? input.data : undefined);
  if (!saved) res.status(404).json({ error: "Match not found." });
  else res.status(201).json(saved);
});

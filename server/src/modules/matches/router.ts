import { Router } from "express";
import { z } from "zod";
import { requireAuth, requireRole } from "../../middleware/auth.js";
import { listMatches, missedBalls, recordDelivery } from "./service.js";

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
  const saved = await recordDelivery(id.data, Object.keys(body).length ? input.data : undefined);
  if (!saved) res.status(404).json({ error: "Match not found." });
  else res.status(201).json(saved);
});

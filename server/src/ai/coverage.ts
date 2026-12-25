import type { CommentarySource } from "@prisma/client";
import { prisma } from "../db/prisma.js";
import { quotaDay, type Provider } from "./quota.js";

const windowMs = 3_600_000;
const backlogLimit = 10_000;
export function coverageCounts(groups: { commentarySource: CommentarySource; _count: { _all: number } }[]) {
  const count = (source: CommentarySource) => groups.find(group => group.commentarySource === source)?._count._all ?? 0;
  const ai = count("AI"), fallback = count("FALLBACK"), pending = count("PENDING");
  const total = ai + fallback + pending;
  return { total, ai, fallback, pending, genuinePercent: total ? Math.round(10_000 * ai / total) / 100 : null };
}

export async function aiHealth(now = Date.now()) {
  const matchId = "demo";
  const end = new Date(now);
  const start = new Date(now - windowMs);
  const pending = { matchId, commentarySource: "PENDING" as const };
  const providers: Provider[] = ["cloudflare", "gemini", "groq"];
  const [groups, backlog, match, daily] = await Promise.all([
    prisma.ball.groupBy({
      by: ["commentarySource"], where: { matchId, createdAt: { gte: start, lt: end } }, _count: { _all: true },
    }),
    prisma.$queryRaw<{ count: number; oldest: Date | null }[]>`
      SELECT COUNT(*)::int AS count, MIN("createdAt") AS oldest
      FROM (SELECT "createdAt" FROM "Ball"
        WHERE "matchId" = ${pending.matchId} AND "commentarySource" = 'PENDING'
        ORDER BY "createdAt" LIMIT ${backlogLimit + 1}) AS backlog`,
    prisma.match.findUnique({ where: { id: matchId }, select: { lastSeq: true } }),
    prisma.aiQuotaDay.findMany({ where: { OR: providers.map(provider => ({ provider, day: quotaDay(provider, now) })) } }),
  ]);
  const { count = 0, oldest = null } = backlog[0] ?? {};
  return {
    matchId, totalRecorded: match?.lastSeq ?? null, window: { start, end, ...coverageCounts(groups) },
    backlog: Math.min(count, backlogLimit), backlogCapped: count > backlogLimit,
    oldestPendingAgeMs: oldest ? Math.max(0, now - oldest.getTime()) : null,
    daily: daily.map(entry => ({ ...entry, estimatedUnit: entry.provider === "cloudflare" ? "neurons" : "tokens" })),
  };
}

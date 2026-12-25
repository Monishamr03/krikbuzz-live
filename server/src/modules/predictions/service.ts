import type { Ball, Match, Prediction, PredictionBucket, Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma.js";

export const buckets = ["0-5", "6-10", "11+"] as const;
type Bucket = typeof buckets[number];
const codes = { "0-5": "ZERO_FIVE", "6-10": "SIX_TEN", "11+": "ELEVEN_PLUS" } as const;
const labels: Record<PredictionBucket, Bucket> = {
  ZERO_FIVE: "0-5", SIX_TEN: "6-10", ELEVEN_PLUS: "11+",
};

export function points(pick: Bucket, actual: Bucket) {
  return [10, 3, 0][Math.abs(buckets.indexOf(pick) - buckets.indexOf(actual))]!;
}

export function nextOver(m: Match, started: boolean) {
  const next = started ? m.currentOver + 1 : 1;
  return m.status === "COMPLETED" || next > m.maxOversPerInnings ? null : next;
}

function view(p: Prediction) {
  const { id, matchId, cycle, innings, over, bucket, status, pointsAwarded, createdAt } = p;
  return { id, matchId, cycle, innings, over, bucket: labels[bucket], status, pointsAwarded, createdAt };
}

type PickInput = { innings: number; over: number; bucket: Bucket };
export async function submit(id: string, userId: string, input: PickInput, expectedCycle?: number) {
  try {
    return await prisma.$transaction(async tx => {
      const [m] = await tx.$queryRaw<Match[]>`SELECT * FROM "Match" WHERE id = ${id} FOR UPDATE`;
      if (!m) return { status: 404, body: { error: "Match not found." } };
      if (input.over > m.maxOversPerInnings) return { status: 400, body: { error: "Invalid over." } };
      // Even an opening wide or no-ball starts the over.
      const started = m.legalBallsBowled > 0 || !!await tx.ball.findFirst({
        where: { matchId: id, cycle: m.cycle, innings: m.currentInnings }, select: { seq: true },
      });
      if ((expectedCycle !== undefined && m.cycle !== expectedCycle) ||
          input.innings !== m.currentInnings || input.over !== nextOver(m, started)) {
        return { status: 409, body: { error: "That prediction window is closed." } };
      }
      const prediction = await tx.prediction.create({
        data: { ...input, matchId: id, userId, cycle: m.cycle, bucket: codes[input.bucket] },
      });
      return { status: 201, body: { prediction: view(prediction) } };
    });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "P2002")
      return { status: 409, body: { error: "You already predicted this over." } };
    throw error;
  }
}

export function personal(id: string, userId: string) {
  return prisma.$transaction(async tx => {
    const m = await tx.match.findUnique({ where: { id } });
    if (!m) return null;
    const rows = await tx.prediction.findMany({
      where: { matchId: id, userId, cycle: m.cycle },
      orderBy: [{ innings: "desc" }, { over: "desc" }],
    });
    return { cycle: m.cycle, predictions: rows.map(p => ({
      ...view(p), actualRuns: p.actualRuns, actualBucket: p.actualBucket && labels[p.actualBucket],
      unscored: p.status === "OPEN" && (p.innings < m.currentInnings || m.status === "COMPLETED"),
    })) };
  }, { isolationLevel: "RepeatableRead" });
}

type Standing = {
  userId: string; name: string; points: number; exactHits: number; adjacentHits: number; scoredCount: number;
};
export async function standings(tx: Prisma.TransactionClient, id: string) {
  const rows = await tx.$queryRaw<Standing[]>`
    SELECT p."userId", u.name, SUM(p."pointsAwarded")::int AS points,
      (COUNT(*) FILTER (WHERE p."pointsAwarded" = 10))::int AS "exactHits",
      (COUNT(*) FILTER (WHERE p."pointsAwarded" = 3))::int AS "adjacentHits",
      COUNT(*)::int AS "scoredCount"
    FROM "Prediction" p JOIN "User" u ON u.id = p."userId"
    WHERE p."matchId" = ${id} AND p.status = 'SCORED'
    GROUP BY p."userId", u.name
    ORDER BY points DESC, "exactHits" DESC, u.name ASC, p."userId" ASC`;
  return rows.map((row, i) => ({
    ...row, rank: i + 1, accuracy: Math.round(10000 * row.exactHits / row.scoredCount) / 100,
  }));
}

export async function settle(tx: Prisma.TransactionClient, ball: Ball, precomputedRuns?: number) {
  if (!ball.isLegal || ball.legalBallInOver !== 6) return;
  const { matchId, cycle, innings, over, seq } = ball;
  let actualRuns: number | null;
  if (precomputedRuns !== undefined) {
    actualRuns = precomputedRuns;
  } else {
    const { _sum } = await tx.ball.aggregate({
      where: { matchId, cycle, innings, over }, _sum: { totalRuns: true },
    });
    actualRuns = _sum.totalRuns;
  }
  if (actualRuns === null) throw new Error("Missing over");
  const actualBucket = actualRuns <= 5 ? "0-5" : actualRuns <= 10 ? "6-10" : "11+";
  // One conditional write for all fans. A retry sees no remaining OPEN rows.
  const changed = await tx.$executeRaw`
    UPDATE "Prediction" SET status = 'SCORED', "scoredAt" = CURRENT_TIMESTAMP,
      "actualRuns" = ${actualRuns}, "actualBucket" = ${codes[actualBucket]}::"PredictionBucket",
      "pointsAwarded" = CASE bucket
        WHEN 'ZERO_FIVE' THEN ${points("0-5", actualBucket)}::int
        WHEN 'SIX_TEN' THEN ${points("6-10", actualBucket)}::int
        ELSE ${points("11+", actualBucket)}::int END
    WHERE "matchId" = ${matchId} AND cycle = ${cycle} AND innings = ${innings}
      AND "over" = ${over} AND status = 'OPEN'`;
  if (!changed) return;
  return {
    type: "leaderboard" as const, matchId, cycle, asOfSeq: seq, scoredInnings: innings,
    scoredOver: over, actualRuns, actualBucket, leaderboard: await standings(tx, matchId),
  };
}

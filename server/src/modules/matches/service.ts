import type { Ball, Match, Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma.js";
import { figures, players, randomDelivery, result, score, type Delivery } from "./engine.js";

export function ballView(ball: Ball) {
  const { id, matchId, commentarySource, ...fields } = ball;
  const numbers = figures(ball.inningsRuns, ball.legalBallsBowled);
  const position = ball.legalBallInOver ?? (ball.legalBallsBowled % 6 + 1);
  return {
    ...fields, ...numbers, overLabel: (ball.over - 1) + "." + position,
    commentarySource: commentarySource.toLowerCase(),
  };
}

async function innings(tx: Prisma.TransactionClient, m: Match) {
  if (m.status === "COMPLETED" || m.lastSeq === 0) return [];
  return tx.ball.findMany({
    where: { matchId: m.id, cycle: m.cycle, innings: m.currentInnings },
    select: { isLegal: true, legalBallsBowled: true, isWicket: true, totalRuns: true, inningsWickets: true },
    orderBy: { seq: "asc" },
  });
}

function matchView(m: Match, history: Awaited<ReturnType<typeof innings>>) {
  const complete = m.status === "COMPLETED";
  const next = history.length ? m.currentOver + 1 : 1;
  return {
    ...m, ...figures(m.runs, m.legalBallsBowled), result: result(m),
    nextOpenOver: complete || next > m.maxOversPerInnings ? null : next,
    ...complete ? { striker: null, nonStriker: null, bowler: null } : players(m, history),
  };
}

// Polling can skip the short COMPLETED state. Recover the preceding result
// from the final snapshot of each innings, including after a browser reload.
async function previousResult(tx: Prisma.TransactionClient, m: Match) {
  if (m.cycle <= 1) return null;
  const [first, chase] = await tx.$queryRaw<Pick<Ball, "inningsRuns" | "inningsWickets">[]>`
    SELECT DISTINCT ON (innings) "inningsRuns", "inningsWickets"
    FROM "Ball" WHERE "matchId" = ${m.id} AND cycle = ${m.cycle - 1}
    ORDER BY innings, seq DESC`;
  if (!first || !chase) return null;
  return result({
    ...m, status: "COMPLETED", battingTeam: m.teamB, bowlingTeam: m.teamA,
    firstInningsRuns: first.inningsRuns, runs: chase.inningsRuns, wickets: chase.inningsWickets,
  });
}

export function listMatches() {
  return prisma.$transaction(async tx => {
    const rows = await tx.match.findMany({ orderBy: { id: "asc" } });
    return Promise.all(rows.map(async m => ({
      ...matchView(m, await innings(tx, m)),
      previousResult: await previousResult(tx, m),
    })));
  }, { isolationLevel: "RepeatableRead" });
}

export async function missedBalls(matchId: string, since: number) {
  if (!await prisma.match.findUnique({ where: { id: matchId }, select: { id: true } })) return null;
  const balls = await prisma.ball.findMany({
    where: { matchId, seq: { gt: since } }, orderBy: { seq: "asc" },
  });
  return balls.map(ballView);
}

export type DeliveryEvent = {
  type: "ball"; matchId: string; seq: number;
  ball: ReturnType<typeof ballView>; match: ReturnType<typeof matchView>;
};
const subscribers = new Set<(event: DeliveryEvent) => void>();
export function onDelivery(listener: (event: DeliveryEvent) => void) {
  subscribers.add(listener);
  return () => subscribers.delete(listener);
}

export async function recordDelivery(id: string, input?: Delivery, minimumGapMs = 0) {
  const committed = await prisma.$transaction(async tx => {
    // Every writer locks the same row before reading the score or allocating seq.
    const [row] = await tx.$queryRaw<(Match & { dbNow: Date })[]>`
      SELECT *, clock_timestamp() AT TIME ZONE 'UTC' AS "dbNow"
      FROM "Match" WHERE id = ${id} FOR UPDATE`;
    if (!row) return null;
    const { dbNow, ...current } = row;
    if (minimumGapMs && (!current.isAutoLive ||
        dbNow.getTime() - current.updatedAt.getTime() < minimumGapMs)) return null;
    const history = await innings(tx, current);
    const { match, ball } = score(current, history, input ?? randomDelivery());
    const { id: matchId, createdAt, updatedAt, ...state } = match;
    const saved = await tx.ball.create({ data: { ...ball, createdAt: dbNow } });
    const snapshot = await tx.match.update({
      where: { id: matchId }, data: { ...state, updatedAt: dbNow },
    });
    const sameInnings = ball.innings === snapshot.currentInnings;
    return { ball: ballView(saved), match: matchView(snapshot, sameInnings ? [...history, saved] : []) };
  });

  if (committed) {
    const event: DeliveryEvent = { ...committed, seq: committed.ball.seq, matchId: id, type: "ball" };
    for (const notify of subscribers) {
      try { notify(event); } catch { console.error("Delivery listener failed"); }
    }
  }
  return committed;
}

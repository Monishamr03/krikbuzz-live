import type { Ball, Match, Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma.js";
import { nextOver, settle } from "../predictions/service.js";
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
  return {
    ...m, ...figures(m.runs, m.legalBallsBowled), result: result(m),
    nextOpenOver: nextOver(m, history.length > 0),
    ...complete ? { striker: null, nonStriker: null, bowler: null } : players(m, history),
  };
}

// A reload can skip the short COMPLETED state. Recover the preceding result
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
  settlement?: Awaited<ReturnType<typeof settle>>;
  type: "ball"; matchId: string; seq: number;
  ball: ReturnType<typeof ballView>; match: ReturnType<typeof matchView>;
};

// Start at the first ball of the affected cycle to recover strike and target.
// Read only up to a fixed high-water mark. New commits are buffered by the socket.
export async function* replay(match: Match, since: number) {
  if (since >= match.lastSeq) return;
  const first = await prisma.ball.findUniqueOrThrow({
    where: { matchId_seq: { matchId: match.id, seq: since + 1 } },
    select: { cycle: true },
  });
  let state: Match = { ...match, status: "COMPLETED", cycle: first.cycle - 1 };
  let history: Ball[] = [];
  let cursor = 0;
  while (cursor < match.lastSeq) {
    const rows = await prisma.ball.findMany({
      where: { matchId: match.id, cycle: { gte: first.cycle }, seq: { gt: cursor, lte: match.lastSeq } },
      orderBy: { seq: "asc" }, take: 128,
    });
    if (!rows.length) throw new Error("Incomplete replay");
    for (const row of rows) {
      if (!cursor) state.lastSeq = row.seq - 1;
      if (row.seq !== state.lastSeq + 1) throw new Error("Missing delivery");
      if (row.extraType !== "NONE" && row.extraType !== "WIDE" && row.extraType !== "NO_BALL")
        throw new Error("Unsupported historical extra");
      state = score(state, history, {
        batterRuns: row.batterRuns, extraType: row.extraType, isWicket: row.isWicket,
        additionalRuns: Math.max(0, row.extraRuns - 1),
      }).match;
      state.updatedAt = row.createdAt;
      cursor = row.seq;
      if (state.currentInnings !== row.innings || state.status === "COMPLETED") history = [];
      else history.push(row);
      if (cursor > since) yield {
        type: "ball" as const, matchId: match.id, seq: cursor,
        ball: ballView(row), match: matchView(state, history),
      };
    }
  }
}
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
    return { ball: ballView(saved), match: matchView(snapshot, sameInnings ? [...history, saved] : []),
      settlement: await settle(tx, saved) };
  });

  if (committed) {
    const event: DeliveryEvent = { ...committed, seq: committed.ball.seq, matchId: id, type: "ball" };
    for (const notify of subscribers) {
      try { notify(event); } catch { console.error("Delivery listener failed"); }
    }
  }
  return committed && { ball: committed.ball, match: committed.match };
}

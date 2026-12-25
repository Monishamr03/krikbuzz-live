import { randomUUID } from "node:crypto";
import type { Ball, Match, Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma.js";
import { deliveryCommitted, deliveryPublished, diagnostic, safeError } from "../../runtime/monitor.js";
import { nextOver, settle } from "../predictions/service.js";
import { figures, players, randomDelivery, result, score, type Delivery } from "./engine.js";

export function ballView(ball: Ball) {
  const { id, matchId, commentarySource, commentaryAttempts, commentaryRetryAt, ...fields } = ball;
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
export async function* replay(match: Match, since: number, isOpen = () => true) {
  if (since >= match.lastSeq) return;
  const first = await prisma.ball.findUniqueOrThrow({
    where: { matchId_seq: { matchId: match.id, seq: since + 1 } },
    select: { cycle: true },
  });
  let state: Match = { ...match, status: "COMPLETED", cycle: first.cycle - 1 };
  let history: Ball[] = [];
  let cursor = 0;
  while (isOpen() && cursor < match.lastSeq) {
    const rows = await prisma.ball.findMany({
      where: { matchId: match.id, cycle: { gte: first.cycle }, seq: { gt: cursor, lte: match.lastSeq } },
      orderBy: { seq: "asc" }, take: 128,
    });
    if (!isOpen()) return;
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

export class DeliveryFailure extends Error {
  readonly code: string | undefined;
  readonly errorClass: string;
  readonly errorCategory: ReturnType<typeof safeError>["errorCategory"];

  constructor(readonly stage: string, readonly transactionDurationMs: number,
    readonly seq: number | undefined, error: unknown,
    readonly timings?: { lockMs?: number; readMs?: number; writeMs?: number; settleMs?: number }) {
    super("Delivery transaction failed");
    const details = safeError(error);
    this.code = details.code;
    this.errorClass = details.errorClass;
    this.errorCategory = details.errorCategory;
  }
}

type HistoryEntry = Pick<Ball, "isLegal" | "legalBallsBowled" | "isWicket" | "totalRuns" | "inningsWickets" | "over">;
// Post-commit in-memory innings cache keyed by exact (cycle, innings, lastSeq).
// Validated INSIDE the Match FOR UPDATE lock on every write so multi-writer
// changes or restarts immediately fall back to a full DB read.
const historyCache = new Map<string, { cycle: number; innings: number; lastSeq: number; rows: HistoryEntry[] }>();
// Tracks the lowest seq from an ambiguously failed write in this process so
// committed-but-unpublished deliveries are broadcast in order before later balls.
const unpublishedFloor = new Map<string, number>();

export function clearHistoryCache() {
  historyCache.clear();
  unpublishedFloor.clear();
}

export async function persistWithCte(
  tx: Prisma.TransactionClient,
  ball: ReturnType<typeof score>["ball"],
  state: Omit<ReturnType<typeof score>["match"], "id" | "createdAt" | "updatedAt">,
  matchId: string,
  dbNow: Date,
  createdAt: Date,
): Promise<{ saved: Ball; snapshot: Match }> {
  // Combine ball insert and match state update into ONE atomic parameterized
  // PostgreSQL CTE statement, eliminating a full remote round trip inside the lock.
  const ballId = randomUUID();
  const [combined] = await tx.$queryRaw<{ ball: Ball; match: Match }[]>`
    WITH inserted AS (
      INSERT INTO "Ball" (
        id, "matchId", seq, cycle, innings, over, "legalBallInOver", "isLegal",
        "extraType", "batterRuns", "extraRuns", "totalRuns", "isWicket", "wicketType",
        "batterName", "bowlerName", "inningsRuns", "inningsWickets", "legalBallsBowled",
        "createdAt"
      ) VALUES (
        ${ballId}, ${ball.matchId}, ${ball.seq}, ${ball.cycle}, ${ball.innings},
        ${ball.over}, ${ball.legalBallInOver ?? null}, ${ball.isLegal},
        ${ball.extraType}::"ExtraType", ${ball.batterRuns ?? 0}, ${ball.extraRuns ?? 0},
        ${ball.totalRuns}, ${ball.isWicket}, ${ball.wicketType ?? null},
        ${ball.batterName}, ${ball.bowlerName}, ${ball.inningsRuns}, ${ball.inningsWickets},
        ${ball.legalBallsBowled}, ${dbNow}
      )
      RETURNING *
    ),
    updated AS (
      UPDATE "Match" SET
        "battingTeam" = ${state.battingTeam},
        "bowlingTeam" = ${state.bowlingTeam},
        status = ${state.status}::"MatchStatus",
        cycle = ${state.cycle},
        "lastSeq" = ${state.lastSeq},
        "currentInnings" = ${state.currentInnings},
        "currentOver" = ${state.currentOver},
        runs = ${state.runs},
        wickets = ${state.wickets},
        "legalBallsBowled" = ${state.legalBallsBowled},
        "firstInningsRuns" = ${state.firstInningsRuns ?? null},
        "targetRuns" = ${state.targetRuns ?? null},
        "updatedAt" = ${dbNow}
      WHERE id = ${matchId}
      RETURNING *
    )
    SELECT to_jsonb(inserted.*) AS ball, to_jsonb(updated.*) AS match
    FROM inserted, updated`;
  if (!combined) throw new Error("Delivery persistence returned empty result");
  return {
    saved: { ...combined.ball, createdAt: dbNow, commentaryRetryAt: null },
    snapshot: { ...combined.match, createdAt, updatedAt: dbNow },
  };
}

export async function recordDelivery(id: string, input?: Delivery, minimumGapMs = 0) {
  const start = performance.now();
  const duration = () => Math.round(performance.now() - start);
  let stage = "delivery.transaction_start";
  let seq: number | undefined;
  let lockedMatchId: string | undefined;
  let nextCache: { key: string; cycle: number; innings: number; lastSeq: number; rows: HistoryEntry[] } | undefined;
  let preCommitRecover: { match: Match; since: number } | undefined;
  const timings: { lockMs?: number; readMs?: number; writeMs?: number; settleMs?: number } = {};
  const committed = await prisma.$transaction(async tx => {
    // Every writer locks the same row before reading the score or allocating seq.
    stage = "delivery.match_lock";
    const lockStart = performance.now();
    const [row] = await tx.$queryRaw<(Match & { dbNow: Date })[]>`
      SELECT *, clock_timestamp() AT TIME ZONE 'UTC' AS "dbNow"
      FROM "Match" WHERE id = ${id} FOR UPDATE`;
    timings.lockMs = Math.round(performance.now() - lockStart);
    if (!row) return null;
    lockedMatchId = row.id;
    const { dbNow, ...current } = row;
    if (minimumGapMs && (!current.isAutoLive ||
        dbNow.getTime() - current.updatedAt.getTime() < minimumGapMs)) return null;
    const floor = unpublishedFloor.get(current.id);
    if (floor !== undefined) {
      if (current.lastSeq >= floor) preCommitRecover = { match: current, since: floor - 1 };
      else unpublishedFloor.delete(current.id);
    }
    stage = "delivery.innings_read";
    const readStart = performance.now();
    let history: HistoryEntry[];
    const cached = historyCache.get(current.id);
    if (current.status === "COMPLETED" || current.lastSeq === 0) {
      history = [];
    } else if (cached && cached.cycle === current.cycle && cached.innings === current.currentInnings && cached.lastSeq === current.lastSeq) {
      history = cached.rows;
    } else {
      history = await tx.ball.findMany({
        where: { matchId: current.id, cycle: current.cycle, innings: current.currentInnings },
        select: { isLegal: true, legalBallsBowled: true, isWicket: true, totalRuns: true, inningsWickets: true, over: true },
        orderBy: { seq: "asc" },
      });
    }
    timings.readMs = Math.round(performance.now() - readStart);
    stage = "delivery.score";
    const { match, ball } = score(current, history, input ?? randomDelivery());
    seq = ball.seq;
    const { id: matchId, createdAt, updatedAt, ...state } = match;
    stage = "delivery.ball_insert";
    const writeStart = performance.now();
    let saved: Ball;
    let snapshot: Match;
    if (process.env.NODE_ENV !== "test") {
      ({ saved, snapshot } = await persistWithCte(tx, ball, state, matchId, dbNow, createdAt));
    } else {
      saved = await tx.ball.create({ data: { ...ball, createdAt: dbNow } });
      stage = "delivery.match_update";
      snapshot = await tx.match.update({
        where: { id: matchId }, data: { ...state, updatedAt: dbNow },
      });
    }
    timings.writeMs = Math.round(performance.now() - writeStart);
    const sameInnings = ball.innings === snapshot.currentInnings;
    const nextRows: HistoryEntry[] = sameInnings
      ? [...history, {
          isLegal: saved.isLegal, legalBallsBowled: saved.legalBallsBowled,
          isWicket: saved.isWicket, totalRuns: saved.totalRuns,
          inningsWickets: saved.inningsWickets, over: saved.over,
        }]
      : [];
    nextCache = snapshot.status === "COMPLETED"
      ? undefined
      : { key: snapshot.id, cycle: snapshot.cycle, innings: snapshot.currentInnings, lastSeq: snapshot.lastSeq, rows: nextRows };
    stage = "delivery.settlement";
    const settleStart = performance.now();
    let overRuns: number | undefined;
    if (saved.isLegal && saved.legalBallInOver === 6 &&
        history.every(h => h.over !== undefined) &&
        history.reduce((sum, h) => sum + h.totalRuns, 0) === current.runs) {
      overRuns = saved.totalRuns + history.reduce((sum, h) => sum + (h.over === saved.over ? h.totalRuns : 0), 0);
    }
    const settlement = await settle(tx, saved, overRuns);
    timings.settleMs = Math.round(performance.now() - settleStart);
    stage = "delivery.snapshot";
    const result = { ball: ballView(saved), match: matchView(snapshot, nextRows), settlement };
    stage = "delivery.commit";
    return result;
  }).catch((error: unknown) => {
    // Invalidate cache on any failure so the next attempt re-reads truth from Postgres.
    historyCache.delete(id);
    const failure = new DeliveryFailure(stage, duration(), seq, error, timings);
    // Record ambiguous post-write failures (excluding deterministic unique conflicts)
    // so if Postgres actually committed `seq`, the next tick broadcasts it in order.
    if (seq !== undefined && failure.code !== "P2002" &&
        (stage === "delivery.ball_insert" || stage === "delivery.match_update" ||
         stage === "delivery.settlement" || stage === "delivery.snapshot" || stage === "delivery.commit")) {
      const prev = unpublishedFloor.get(id);
      unpublishedFloor.set(id, prev === undefined ? seq : Math.min(prev, seq));
    }
    if (!minimumGapMs) diagnostic("Delivery transaction failed", {
      stage, matchId: lockedMatchId, seq, transactionDurationMs: failure.transactionDurationMs,
      errorClass: failure.errorClass, code: failure.code, errorCategory: failure.errorCategory, ...timings,
    });
    throw failure;
  });

  if (committed) {
    if (preCommitRecover) {
      let nextFloor = preCommitRecover.since + 1;
      try {
        for await (const missed of replay(preCommitRecover.match, preCommitRecover.since)) {
          if (id === "demo") deliveryCommitted(missed.seq);
          for (const notify of subscribers) {
            try { notify(missed); } catch (error) {
              diagnostic("Delivery notification failed after commit", {
                stage: "delivery.notify_recovered", matchId: id, seq: missed.seq, ...safeError(error),
              });
            }
          }
          if (id === "demo") deliveryPublished(missed.seq);
          nextFloor = missed.seq + 1;
        }
        unpublishedFloor.delete(id);
      } catch (error) {
        unpublishedFloor.set(id, nextFloor);
        throw error;
      }
    } else {
      unpublishedFloor.delete(id);
    }
    if (nextCache) {
      historyCache.set(nextCache.key, {
        cycle: nextCache.cycle, innings: nextCache.innings, lastSeq: nextCache.lastSeq, rows: nextCache.rows,
      });
    } else {
      historyCache.delete(id);
    }
    const event: DeliveryEvent = { ...committed, seq: committed.ball.seq, matchId: id, type: "ball" };
    const transactionDurationMs = duration();
    if (id === "demo") deliveryCommitted(event.seq);
    for (const notify of subscribers) {
      try { notify(event); } catch (error) {
        diagnostic("Delivery notification failed after commit", {
          stage: "delivery.notify", matchId: id, seq: event.seq, transactionDurationMs, ...safeError(error),
        });
      }
    }
    if (id === "demo") deliveryPublished(event.seq, timings);
  }
  return committed && { ball: committed.ball, match: committed.match };
}

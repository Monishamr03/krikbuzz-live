import type { Ball } from "@prisma/client";
import { prisma } from "../db/prisma.js";
import { onDelivery } from "../modules/matches/service.js";
import { commentaryRecovered, diagnostic, isLiveDegraded, msUntilNextTick, safeError } from "../runtime/monitor.js";
import type { Generate } from "./provider.js";

type Play = Pick<Ball,"matchId"|"seq"|"isWicket"|"extraType"|"totalRuns">;
export type Commentary = {type:"commentary"; matchId:string; seq:number; text:string; source:"ai"|"fallback"};
const listeners = new Set<(event:Commentary)=>void>();
export function onCommentary(listener:(event:Commentary)=>void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const calls = ["dot ball, no runs","one run","two runs","three runs","four runs","five runs","six runs"];
function outcome(b:Play) {
  if (b.isWicket) return "wicket falls";
  if (b.extraType==="NONE") return calls[b.totalRuns]!;
  const kind = b.extraType.toLowerCase().replace("_","-");
  return kind+", "+b.totalRuns+(b.totalRuns===1?" run":" runs");
}
export function commentaryPrompt(b:Play) {
  if (b.isWicket || b.extraType==="WIDE" || b.extraType==="NO_BALL")
    return "Cricket umpire call. Say wicket, wide or no-ball only. Event: "+outcome(b);
  return "Live cricket. Announce this outcome in 2-4 words only: "+outcome(b);
}

// Accept complete event phrases only. A keyword/number check would also accept
// fabricated field positions, named batters and contradictory clauses.
export function validCall(b:Play, line:string) {
  const value = line.toLowerCase().trim().replace(/[.!]$/,"");
  if (value===outcome(b)) return true;
  if (b.isWicket) return /^(a wicket falls|wicket|out)$/.test(value);
  if (b.extraType==="NO_BALL") return value==="no-ball";
  if (b.extraType==="WIDE") return value==="wide";
  if (b.extraType!=="NONE") return false;
  const aliases = [["dot ball","no runs","no run","no score"],["single","a single"],["two"],["three"],["four"],["five"],["six"]];
  return aliases[b.totalRuns]?.includes(value) || (b.totalRuns>0 && value===outcome(b)+" scored");
}

export async function callBall(b:Play, generate:Generate | undefined, signal:AbortSignal):Promise<Commentary> {
  const event = {type:"commentary" as const,matchId:b.matchId,seq:b.seq};
  if (generate) {
    try {
      const text = await generate("commentary",commentaryPrompt(b),signal);
      if (validCall(b,text)) return {...event,text,source:"ai"};
    } catch { /* unavailable, timed out or quota exhausted */ }
  }
  const fact = outcome(b);
  return {...event,text:fact.charAt(0).toUpperCase()+fact.slice(1)+".",source:"fallback"};
}

async function persist(event:Commentary, lease: Date) {
  const {matchId,seq,text,source} = event;
  const saved = await prisma.ball.updateMany({
    where:{matchId,seq,commentarySource:"PENDING",commentaryRetryAt:lease},
    data:{commentary:text,commentarySource:source==="ai"?"AI":"FALLBACK",commentaryRetryAt:null},
  });
  if (saved.count===1) for (const notify of listeners) {
    try { notify(event); } catch (error) {
      diagnostic("Commentary notification failed after commit", {
        stage: "commentary.notify", matchId, seq, ...safeError(error),
      });
    }
  }
  return saved.count === 1;
}

type PendingPlay = Play & Pick<Ball, "commentaryAttempts" | "commentaryRetryAt">;
// Leave headroom under the commentary minute budget for the live 2.4s clock.
const recoveryBatch = 2;
const maximumAttempts = 3;

// Leases and attempts live on the pending delivery. Recovery never depends on
// an in-memory cursor, and a stale worker cannot overwrite a newer claim.
export function startCommentary(generate?:Generate, onlyMatch?:string) {
  const stop = new AbortController();
  const live: PendingPlay[] = [];
  const backlog: PendingPlay[] = [];
  const pending = new Set<string>();
  const completed = new Set<string>();
  const unsaved = new Map<string,Commentary>();
  const jobs = new Set<Promise<void>>();
  let consecutiveLive = 0;
  let persistenceFailures = 0;
  let recoveryFailures = 0;

  async function process(ball: PendingPlay, key: string) {
    const start = performance.now();
    let stage = "commentary.claim";
    const attempt = ball.commentaryAttempts;
    const exhausted = attempt >= maximumAttempts;
    const lease = new Date(Date.now() + (exhausted ? 300_000 : 30_000 * 2 ** attempt));
    try {
      const claimed = await prisma.ball.updateMany({
        where: {
          matchId: ball.matchId, seq: ball.seq, commentarySource: "PENDING",
          commentaryAttempts: attempt, commentaryRetryAt: ball.commentaryRetryAt,
        },
        data: {
          commentaryRetryAt: lease,
          ...(exhausted ? {} : { commentaryAttempts: { increment: 1 } }),
        },
      });
      if (!claimed.count || stop.signal.aborted) return;
      stage = "commentary.prepare";
      let inferenceFailed = false;
      const attemptGeneration: Generate | undefined = !exhausted && generate ? async (...args) => {
        try { return await generate(...args); }
        catch (error) { inferenceFailed = true; throw error; }
      } : undefined;
      const event = unsaved.get(key) ?? await callBall(ball, attemptGeneration, stop.signal);
      if (stop.signal.aborted) return;
      if (inferenceFailed && attempt < maximumAttempts - 1) return;
      unsaved.set(key,event);
      if (unsaved.size > 64) unsaved.delete(unsaved.keys().next().value!);
      stage = "commentary.ball_update";
      const saved = await persist(event, lease);
      unsaved.delete(key);
      persistenceFailures = 0;
      if (saved) completed.add(key);
      if (completed.size > 256) completed.delete(completed.values().next().value!);
    } catch (error) {
      persistenceFailures++;
      diagnostic(stage === "commentary.prepare" ? "Commentary processing failed" : "Commentary persistence unavailable", {
        stage, matchId: ball.matchId, seq: ball.seq,
        durationMs: Math.round(performance.now() - start), consecutiveFailures: persistenceFailures, ...safeError(error),
      });
    }
  }

  let deferTimer: NodeJS.Timeout | undefined;
  function schedulePump(ms: number) {
    if (stop.signal.aborted || deferTimer) return;
    deferTimer = setTimeout(() => {
      deferTimer = undefined;
      pump();
    }, ms);
    deferTimer.unref();
  }

  function pump() {
    while (!stop.signal.aborted && (live.length || backlog.length)) {
      const tickGap = msUntilNextTick();
      const nearTick = tickGap < 450;
      // Cap background-only backlog recovery to 1 DB worker, and yield
      // background/extra workers right before an upcoming simulator tick.
      const limit = nearTick ? (live.length > 0 ? 1 : 0) : (live.length > 0 ? 2 : 1);
      if (jobs.size >= limit) {
        if (nearTick && (live.length || backlog.length)) schedulePump(tickGap + 150);
        return;
      }
      const yieldToBacklog = backlog.length > 0 && !isLiveDegraded() && !nearTick && consecutiveLive >= 4;
      const fromBacklog = yieldToBacklog || !live.length;
      if (fromBacklog && nearTick) {
        schedulePump(tickGap + 150);
        return;
      }
      const ball = (fromBacklog ? backlog.shift() : live.shift())!;
      consecutiveLive = fromBacklog ? 0 : consecutiveLive + 1;
      const key = ball.matchId + ":" + ball.seq;
      const job = process(ball, key).finally(() => {
        pending.delete(key);
        jobs.delete(job);
        pump();
      });
      jobs.add(job);
    }
  }

  function enqueue(ball: PendingPlay, queue: PendingPlay[], capacity: number) {
    const key = ball.matchId + ":" + ball.seq;
    if (stop.signal.aborted || pending.has(key) || completed.has(key) || queue.length >= capacity) return;
    pending.add(key);
    queue.push(ball);
    pump();
  }

  const off = onDelivery(({matchId,ball}) => {
    if (!onlyMatch || onlyMatch === matchId) {
      queueMicrotask(() => enqueue({...ball, matchId, commentaryAttempts: 0, commentaryRetryAt: null}, live, 32));
    }
  });

  async function recover() {
    if (backlog.length || isLiveDegraded() || msUntilNextTick() < 450) return;
    const start = performance.now();
    try {
      const query = {
        select: {
          matchId: true, seq: true, isWicket: true, extraType: true, totalRuns: true,
          commentaryAttempts: true, commentaryRetryAt: true,
        },
        orderBy: [{ commentaryRetryAt: "asc" }, { createdAt: "asc" }, { matchId: "asc" }, { seq: "asc" }],
      } as const;
      const scope = { matchId: onlyMatch, commentarySource: "PENDING" as const };
      const due = await prisma.ball.findMany({
        ...query, orderBy: [...query.orderBy], where: { ...scope, commentaryRetryAt: { lte: new Date() } }, take: recoveryBatch - 1,
      });
      if (stop.signal.aborted) return;
      const unclaimed = await prisma.ball.findMany({
        ...query, orderBy: [...query.orderBy], where: { ...scope, commentaryRetryAt: null }, take: recoveryBatch - due.length,
      });
      // Keep at least one slot for older, never-claimed rows per sweep.
      for (const ball of [...due, ...unclaimed]) enqueue(ball, backlog, recoveryBatch);
      if (!stop.signal.aborted) {
        commentaryRecovered();
        recoveryFailures = 0;
      }
    } catch (error) {
      recoveryFailures++;
      diagnostic("Commentary recovery unavailable", {
        stage: "commentary.recovery_ball_read", matchId: onlyMatch, durationMs: Math.round(performance.now() - start),
        consecutiveFailures: recoveryFailures, ...safeError(error),
      });
    }
  }
  let recovering: Promise<void> | undefined;
  function sweep() {
    recovering ??= recover().finally(() => { recovering = undefined; });
  }
  sweep();
  const timer = setInterval(sweep, 15_000);
  return async () => {
    off();
    clearInterval(timer);
    clearTimeout(deferTimer);
    stop.abort();
    await Promise.all([recovering, ...jobs]);
  };
}

import type { Ball } from "@prisma/client";
import { prisma } from "../db/prisma.js";
import { onDelivery } from "../modules/matches/service.js";
import { commentaryRecovered, diagnostic, safeError } from "../runtime/monitor.js";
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
  const aliases = [["dot ball","no runs","no run"],["single","a single"],["two"],["three"],["four"],["five"],["six"]];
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

async function persist(event:Commentary) {
  const {matchId,seq,text,source} = event;
  const saved = await prisma.ball.updateMany({
    where:{matchId,seq,commentarySource:"PENDING"},
    data:{commentary:text,commentarySource:source==="ai"?"AI":"FALLBACK"},
  });
  if (saved.count===1) for (const notify of listeners) {
    try { notify(event); } catch (error) {
      diagnostic("Commentary notification failed after commit", {
        stage: "commentary.notify", matchId, seq, ...safeError(error),
      });
    }
  }
}

// The database remains the durable queue. Scan only recent live rows, never
// spend provider quota walking old pre-M6 cycles. One worker per server.
export function startCommentary(generate?:Generate, onlyMatch?:string) {
  const stop = new AbortController();
  const queue:Play[] = [];
  const pending = new Set<string>();
  const completed = new Set<string>();
  const unsaved = new Map<string,Commentary>();
  let persistenceFailures = 0;
  let recoveryFailures = 0;
  // An overload or failed write leaves its row pending. Remember the earliest
  // affected sequence until a sweep catches up, even beyond the startup window.
  const missed = new Map<string,number>();
  function defer(ball:Play) {
    missed.set(ball.matchId,Math.min(missed.get(ball.matchId)??ball.seq,ball.seq));
  }
  const jobs = new Set<Promise<void>>();
  function pump() {
    while (!stop.signal.aborted && jobs.size<2 && queue.length) {
      const ball = queue.shift()!;
      const key = ball.matchId+":"+ball.seq;
      const cached = unsaved.get(key);
      const next = cached ? Promise.resolve(cached) : callBall(ball,generate,stop.signal);
      const job = next.then(async event=>{
        if (stop.signal.aborted) return;
        // Retry only the database write on a later sweep, without paying for
        // another inference when a transient database failure interrupts it.
        unsaved.set(key,event);
        if (unsaved.size>64) unsaved.delete(unsaved.keys().next().value!);
        const start = performance.now();
        try {
          await persist(event);
          persistenceFailures = 0;
        } catch (error) {
          defer(ball);
          persistenceFailures++;
          diagnostic("Commentary persistence unavailable", {
            stage: "commentary.ball_update", matchId: ball.matchId, seq: ball.seq,
            durationMs: Math.round(performance.now() - start), consecutiveFailures: persistenceFailures, ...safeError(error),
          });
          return;
        }
        unsaved.delete(key);
        completed.add(key);
        if (completed.size>256) completed.delete(completed.values().next().value!);
      }).catch((error: unknown)=>{
        defer(ball);
        diagnostic("Commentary processing failed", {
          stage: "commentary.prepare", matchId: ball.matchId, seq: ball.seq, ...safeError(error),
        });
      }).finally(()=>{
        pending.delete(key);
        jobs.delete(job);
        pump();
      });
      jobs.add(job);
    }
  }
  function enqueue(ball:Play) {
    const key = ball.matchId+":"+ball.seq;
    if (stop.signal.aborted || pending.has(key) || completed.has(key)) return;
    if (queue.length>=32) return defer(ball);
    pending.add(key);
    queue.push(ball);
    pump();
  }
  const off = onDelivery(({matchId,ball})=>{
    if (!onlyMatch || onlyMatch===matchId) queueMicrotask(()=>enqueue({...ball,matchId}));
  });
  async function recover() {
    const start = performance.now();
    let stage = "commentary.recovery_match_read";
    let matchId = onlyMatch;
    let seq: number | undefined;
    try {
      const matches = await prisma.match.findMany({where:{id:onlyMatch},select:{id:true,lastSeq:true}});
      for (const m of matches) {
        if (stop.signal.aborted || queue.length>=16) return;
        matchId = m.id;
        seq = m.lastSeq;
        stage = "commentary.recovery_ball_read";
        const since = missed.get(m.id);
        const recent = await prisma.ball.findMany({
          where:{matchId:m.id,seq:{gt:since===undefined ? Math.max(0,m.lastSeq-32) : since-1, lte:m.lastSeq},commentarySource:"PENDING"},
          orderBy:{seq:since===undefined?"desc":"asc"},take:8,
        });
        if (since!==undefined && !recent.length && missed.get(m.id)===since) missed.delete(m.id);
        if (since!==undefined && recent.length && missed.get(m.id)===since) missed.set(m.id,recent[0]!.seq);
        for (const row of recent) enqueue(row);
      }
      if (!stop.signal.aborted) {
        commentaryRecovered();
        recoveryFailures = 0;
      }
    } catch (error) {
      recoveryFailures++;
      diagnostic("Commentary recovery unavailable", {
        stage, matchId, seq, durationMs: Math.round(performance.now() - start),
        consecutiveFailures: recoveryFailures, ...safeError(error),
      });
    }
  }
  let recovering:Promise<void>|undefined;
  function sweep() {
    recovering ??= recover().finally(()=>{recovering=undefined;});
  }
  sweep();
  const timer = setInterval(sweep,15000);
  return async () => {
    off();
    clearInterval(timer);
    stop.abort();
    await Promise.all([recovering,...jobs]);
  };
}

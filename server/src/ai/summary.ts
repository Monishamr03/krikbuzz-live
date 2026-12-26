import { z } from "zod";
import type { Ball, InningsSummary, Prisma } from "@prisma/client";
import { prisma } from "../db/prisma.js";
import { figures } from "../modules/matches/engine.js";
import { onDelivery } from "../modules/matches/service.js";
import { diagnostic, isLiveDegraded, msUntilNextTick, safeError } from "../runtime/monitor.js";
import type { Generate } from "./provider.js";

export type SummaryHighlight = {
  category: "batting" | "bowling" | "over" | "team" | "boundaries";
  title: string;
  detail: string;
};

export type InningsFacts = {
  matchId: string;
  cycle: number;
  innings: number;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBallsBowled: number;
  overs: string;
  runRate: string;
  fours: number;
  sixes: number;
  extras: number;
  wides: number;
  noBalls: number;
  targetRuns: number | null;
  topBatter: { name: string; runs: number; balls: number; fours: number; sixes: number; strikeRate: string } | null;
  bestBowler: { name: string; wickets: number; runs: number; legalBalls: number; overs: string; economy: string } | null;
  decisiveOver: { over: number; runs: number; wickets: number } | null;
  allPlayers: string[];
};

export type SummaryCandidate = {
  id: string;
  category: SummaryHighlight["category"];
  fact: string;
};

export type TemplateStyle = "balanced" | "concise" | "analytical";

export type AiSelection = {
  selectedIds: [string, string, string];
  templateStyle: TemplateStyle;
};

export type SummaryEvent = {
  type: "summary";
  matchId: string;
  cycle: number;
  innings: number;
  source: "pending" | "ai" | "fallback";
  headline: string;
  highlights: [SummaryHighlight, SummaryHighlight, SummaryHighlight];
  facts: InningsFacts;
  asOfSeq: number;
  updatedAt: string;
};

const listeners = new Set<(event: SummaryEvent) => void>();
export function onSummary(listener: (event: SummaryEvent) => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const selectionSchema = z.strictObject({
  selectedIds: z.tuple([
    z.string().trim().min(1).max(32),
    z.string().trim().min(1).max(32),
    z.string().trim().min(1).max(32),
  ]),
  templateStyle: z.enum(["balanced", "concise", "analytical"]).default("balanced"),
});

export type SummaryBall = Pick<
  Ball,
  | "seq" | "over" | "isLegal" | "extraType" | "batterRuns" | "extraRuns"
  | "totalRuns" | "isWicket" | "batterName" | "bowlerName" | "inningsRuns"
  | "inningsWickets" | "legalBallsBowled"
>;

function plural(n: number, singular: string, pluralForm = singular + "s") {
  return `${n} ${n === 1 ? singular : pluralForm}`;
}

export function computeInningsFacts(
  matchId: string,
  cycle: number,
  innings: number,
  battingTeam: string,
  bowlingTeam: string,
  targetRuns: number | null,
  balls: SummaryBall[],
): InningsFacts {
  const last = balls.at(-1);
  const runs = last?.inningsRuns ?? 0;
  const wickets = last?.inningsWickets ?? 0;
  const legalBallsBowled = last?.legalBallsBowled ?? 0;
  const { overs, runRate } = figures(runs, legalBallsBowled);

  let fours = 0;
  let sixes = 0;
  let extras = 0;
  let wides = 0;
  let noBalls = 0;

  const batters = new Map<string, { runs: number; balls: number; fours: number; sixes: number }>();
  const bowlers = new Map<string, { wickets: number; runs: number; legalBalls: number }>();
  const oversMap = new Map<number, { runs: number; wickets: number }>();

  for (const b of balls) {
    if (b.batterRuns === 4) fours++;
    if (b.batterRuns === 6) sixes++;
    extras += b.extraRuns;
    if (b.extraType === "WIDE") wides += b.extraRuns;
    if (b.extraType === "NO_BALL") noBalls += b.extraRuns;

    const bat = batters.get(b.batterName) ?? { runs: 0, balls: 0, fours: 0, sixes: 0 };
    bat.runs += b.batterRuns;
    if (b.extraType !== "WIDE") bat.balls++;
    if (b.batterRuns === 4) bat.fours++;
    if (b.batterRuns === 6) bat.sixes++;
    batters.set(b.batterName, bat);

    const bowl = bowlers.get(b.bowlerName) ?? { wickets: 0, runs: 0, legalBalls: 0 };
    bowl.runs += b.totalRuns;
    if (b.isLegal) bowl.legalBalls++;
    if (b.isWicket) bowl.wickets++;
    bowlers.set(b.bowlerName, bowl);

    const ov = oversMap.get(b.over) ?? { runs: 0, wickets: 0 };
    ov.runs += b.totalRuns;
    if (b.isWicket) ov.wickets++;
    oversMap.set(b.over, ov);
  }

  let topBatter: InningsFacts["topBatter"] = null;
  for (const [name, s] of batters) {
    if (!topBatter || s.runs > topBatter.runs || (s.runs === topBatter.runs && s.balls < topBatter.balls)) {
      const sr = s.balls > 0 ? ((s.runs * 100) / s.balls).toFixed(1) : "0.0";
      topBatter = { name, runs: s.runs, balls: s.balls, fours: s.fours, sixes: s.sixes, strikeRate: sr };
    }
  }

  let bestBowler: InningsFacts["bestBowler"] = null;
  for (const [name, s] of bowlers) {
    const better = !bestBowler
      || s.wickets > bestBowler.wickets
      || (s.wickets === bestBowler.wickets && s.runs < bestBowler.runs);
    if (better) {
      const econ = s.legalBalls > 0 ? ((s.runs * 6) / s.legalBalls).toFixed(2) : "0.00";
      const bowlOvers = `${Math.floor(s.legalBalls / 6)}.${s.legalBalls % 6}`;
      bestBowler = { name, wickets: s.wickets, runs: s.runs, legalBalls: s.legalBalls, overs: bowlOvers, economy: econ };
    }
  }

  let decisiveOver: InningsFacts["decisiveOver"] = null;
  for (const [over, s] of oversMap) {
    if (!decisiveOver || s.runs > decisiveOver.runs || (s.runs === decisiveOver.runs && s.wickets > decisiveOver.wickets)) {
      decisiveOver = { over, runs: s.runs, wickets: s.wickets };
    }
  }

  const allPlayers = [...new Set([...batters.keys(), ...bowlers.keys()])];

  return {
    matchId, cycle, innings, battingTeam, bowlingTeam,
    runs, wickets, legalBallsBowled, overs,
    runRate: runRate.toFixed(2),
    fours, sixes, extras, wides, noBalls, targetRuns,
    topBatter, bestBowler, decisiveOver, allPlayers,
  };
}

export function buildCandidates(facts: InningsFacts): SummaryCandidate[] {
  const candidates: SummaryCandidate[] = [];
  if (facts.topBatter) {
    candidates.push({
      id: "top_batter",
      category: "batting",
      fact: `${facts.topBatter.name} scored ${plural(facts.topBatter.runs, "run")} off ${plural(facts.topBatter.balls, "ball")} (${plural(facts.topBatter.fours, "four")}, ${plural(facts.topBatter.sixes, "six", "sixes")}, SR ${facts.topBatter.strikeRate}).`,
    });
  }
  if (facts.bestBowler) {
    candidates.push({
      id: "best_bowler",
      category: "bowling",
      fact: `${facts.bestBowler.name} took ${plural(facts.bestBowler.wickets, "wicket")} and conceded ${plural(facts.bestBowler.runs, "run")} in ${facts.bestBowler.overs} overs (Econ ${facts.bestBowler.economy}).`,
    });
  }
  if (facts.decisiveOver) {
    candidates.push({
      id: "decisive_over",
      category: "over",
      fact: `Over ${facts.decisiveOver.over} produced ${plural(facts.decisiveOver.runs, "run")} with ${facts.battingTeam} losing ${plural(facts.decisiveOver.wickets, "wicket")}.`,
    });
  }
  candidates.push({
    id: "boundaries",
    category: "boundaries",
    fact: `${facts.battingTeam} hit ${plural(facts.fours, "four")} and ${plural(facts.sixes, "six", "sixes")} in the innings.`,
  });
  candidates.push({
    id: "team_total",
    category: "team",
    fact: `${facts.battingTeam} finished on ${facts.runs}/${facts.wickets} in ${facts.overs} overs (RR ${facts.runRate}).`,
  });
  candidates.push({
    id: "extras",
    category: "team",
    fact: `${facts.bowlingTeam} conceded ${plural(facts.extras, "extra")} (${plural(facts.wides, "wide")}, ${plural(facts.noBalls, "no-ball")}).`,
  });
  return candidates;
}

function outcomeHeadline(facts: InningsFacts): string {
  const base = `${facts.battingTeam} posted ${facts.runs}/${facts.wickets} in ${facts.overs} overs (RR ${facts.runRate}).`;
  if (facts.innings === 2 && facts.targetRuns !== null) {
    if (facts.runs >= facts.targetRuns) {
      const wicketsLeft = Math.max(0, 10 - facts.wickets);
      return `${facts.battingTeam} chased ${facts.targetRuns} (${facts.runs}/${facts.wickets}) with ${plural(wicketsLeft, "wicket")} in hand.`;
    }
    if (facts.runs === facts.targetRuns - 1) {
      return `Match tied: ${facts.battingTeam} finished on ${facts.runs}/${facts.wickets} chasing ${facts.targetRuns}.`;
    }
    const shortBy = facts.targetRuns - 1 - facts.runs;
    return `${facts.bowlingTeam} defended ${facts.targetRuns - 1} by ${plural(shortBy, "run")}; ${facts.battingTeam} finished ${facts.runs}/${facts.wickets}.`;
  }
  return base;
}

function renderHighlight(facts: InningsFacts, id: string, style: TemplateStyle): SummaryHighlight {
  if (id === "top_batter" && facts.topBatter) {
    const b = facts.topBatter;
    return {
      category: "batting",
      title: style === "concise" ? `Top batter: ${b.name}` : `Top scorer: ${b.name}`,
      detail: style === "analytical"
        ? `Scored ${plural(b.runs, "run")} from ${plural(b.balls, "ball")} at SR ${b.strikeRate} (${plural(b.fours, "four")}, ${plural(b.sixes, "six", "sixes")}).`
        : style === "concise"
          ? `${plural(b.runs, "run")} (${plural(b.balls, "ball")}), SR ${b.strikeRate}.`
          : `Scored ${plural(b.runs, "run")} off ${plural(b.balls, "ball")} (${plural(b.fours, "four")}, ${plural(b.sixes, "six", "sixes")}, SR ${b.strikeRate}).`,
    };
  }
  if (id === "best_bowler" && facts.bestBowler) {
    const bw = facts.bestBowler;
    return {
      category: "bowling",
      title: style === "concise" ? `Top bowler: ${bw.name}` : `Best bowler: ${bw.name}`,
      detail: style === "analytical"
        ? `Took ${plural(bw.wickets, "wicket")} and conceded ${plural(bw.runs, "run")} across ${bw.overs} overs (Econ ${bw.economy}).`
        : style === "concise"
          ? `${bw.wickets}/${bw.runs} in ${bw.overs} overs (Econ ${bw.economy}).`
          : `Took ${plural(bw.wickets, "wicket")}, conceding ${plural(bw.runs, "run")} in ${bw.overs} overs (Econ ${bw.economy}).`,
    };
  }
  if (id === "decisive_over" && facts.decisiveOver) {
    const ov = facts.decisiveOver;
    return {
      category: "over",
      title: `Decisive over: Over ${ov.over}`,
      detail: style === "concise"
        ? `${plural(ov.runs, "run")}, ${facts.battingTeam} lost ${plural(ov.wickets, "wicket")}.`
        : `Highest-scoring over yielded ${plural(ov.runs, "run")}; ${facts.battingTeam} lost ${plural(ov.wickets, "wicket")}.`,
    };
  }
  if (id === "boundaries") {
    return {
      category: "boundaries",
      title: "Boundary tally",
      detail: `${facts.battingTeam} hit ${plural(facts.fours, "four")} and ${plural(facts.sixes, "six", "sixes")} in the innings.`,
    };
  }
  if (id === "extras") {
    return {
      category: "team",
      title: "Extras conceded",
      detail: `${facts.bowlingTeam} conceded ${plural(facts.extras, "extra")} (${plural(facts.wides, "wide")}, ${plural(facts.noBalls, "no-ball")}).`,
    };
  }
  return {
    category: "team",
    title: "Innings total",
    detail: `${facts.battingTeam} finished on ${facts.runs}/${facts.wickets} in ${facts.overs} overs (RR ${facts.runRate}).`,
  };
}

export function renderSelectedSummary(
  facts: InningsFacts,
  selection: AiSelection,
): {
  headline: string;
  highlights: [SummaryHighlight, SummaryHighlight, SummaryHighlight];
} {
  return {
    headline: outcomeHeadline(facts),
    highlights: [
      renderHighlight(facts, selection.selectedIds[0], selection.templateStyle),
      renderHighlight(facts, selection.selectedIds[1], selection.templateStyle),
      renderHighlight(facts, selection.selectedIds[2], selection.templateStyle),
    ],
  };
}

export function buildFallbackSummary(facts: InningsFacts): {
  headline: string;
  highlights: [SummaryHighlight, SummaryHighlight, SummaryHighlight];
} {
  const ids = buildCandidates(facts).slice(0, 3).map(c => c.id) as [string, string, string];
  return renderSelectedSummary(facts, { selectedIds: ids, templateStyle: "balanced" });
}

export function validateAiSelection(raw: string, candidates: SummaryCandidate[]): AiSelection | null {
  let parsedJson: unknown;
  try {
    const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    parsedJson = JSON.parse(cleaned);
  } catch {
    return null;
  }
  const result = selectionSchema.safeParse(parsedJson);
  if (!result.success) return null;

  const validIds = new Set(candidates.map(c => c.id));
  const [a, b, c] = result.data.selectedIds;
  // Require all 3 IDs to exist and be strictly distinct (no duplicates).
  if (!validIds.has(a) || !validIds.has(b) || !validIds.has(c)) return null;
  if (a === b || b === c || a === c) return null;
  return result.data;
}

export function summaryPrompt(facts: InningsFacts): string {
  const candidates = buildCandidates(facts).map(c => ({ id: c.id, category: c.category, fact: c.fact }));
  return `Pick and rank the 3 most meaningful unique highlight IDs from the list below and choose a templateStyle ("balanced", "concise", or "analytical"). Return ONLY strict JSON: {"selectedIds":["id1","id2","id3"],"templateStyle":"balanced"}. Candidates: ${JSON.stringify(candidates)}`;
}

export function summaryView(row: InningsSummary): SummaryEvent | null {
  const facts = row.facts as InningsFacts | null;
  const highlights = row.highlights as [SummaryHighlight, SummaryHighlight, SummaryHighlight] | null;
  if (!facts) return null;
  const fallback = buildFallbackSummary(facts);
  return {
    type: "summary",
    matchId: row.matchId,
    cycle: row.cycle,
    innings: row.innings,
    source: row.source.toLowerCase() as "pending" | "ai" | "fallback",
    headline: row.headline ?? fallback.headline,
    highlights: Array.isArray(highlights) && highlights.length === 3 ? highlights : fallback.highlights,
    facts,
    asOfSeq: row.asOfSeq,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listSummaries(matchId: string, cycle?: number) {
  const match = await prisma.match.findUnique({ where: { id: matchId }, select: { id: true, cycle: true } });
  if (!match) return null;
  const targetCycle = cycle ?? match.cycle;
  const rows = await prisma.inningsSummary.findMany({
    where: { matchId, cycle: targetCycle },
    orderBy: [{ innings: "asc" }],
  });
  return {
    matchId,
    cycle: targetCycle,
    summaries: rows.map(summaryView).filter((s): s is SummaryEvent => s !== null),
  };
}

type Job = {
  matchId: string;
  cycle: number;
  innings: number;
  battingTeam: string;
  bowlingTeam: string;
  targetRuns: number | null;
  asOfSeq: number;
};

const maximumAttempts = 3;

export function startSummaries(generate?: Generate, onlyMatch?: string) {
  const stop = new AbortController();
  const queue: Job[] = [];
  const inQueue = new Set<string>();
  const completed = new Set<string>();
  const jobs = new Set<Promise<void>>();
  let deferTimer: NodeJS.Timeout | undefined;
  let recovering: Promise<void> | undefined;

  function emit(event: SummaryEvent) {
    for (const notify of listeners) {
      try { notify(event); } catch (error) {
        diagnostic("Summary notification failed after commit", {
          stage: "summary.notify", matchId: event.matchId, seq: event.asOfSeq, ...safeError(error),
        });
      }
    }
  }

  function schedulePump(ms: number) {
    if (stop.signal.aborted || deferTimer) return;
    deferTimer = setTimeout(() => {
      deferTimer = undefined;
      pump();
    }, ms);
    deferTimer.unref();
  }

  async function runJob(job: Job, key: string) {
    const start = performance.now();
    try {
      const balls = await prisma.ball.findMany({
        where: { matchId: job.matchId, cycle: job.cycle, innings: job.innings, seq: { lte: job.asOfSeq } },
        select: {
          seq: true, over: true, isLegal: true, extraType: true, batterRuns: true, extraRuns: true,
          totalRuns: true, isWicket: true, batterName: true, bowlerName: true, inningsRuns: true,
          inningsWickets: true, legalBallsBowled: true,
        },
        orderBy: { seq: "asc" },
      });
      if (!balls.length || stop.signal.aborted) return;

      const facts = computeInningsFacts(
        job.matchId, job.cycle, job.innings, job.battingTeam, job.bowlingTeam, job.targetRuns, balls,
      );
      const actualAsOfSeq = balls.at(-1)!.seq;
      const candidates = buildCandidates(facts);
      const fallback = buildFallbackSummary(facts);

      // Ensure unique PENDING row exists (idempotent across retries/restarts).
      try {
        await prisma.inningsSummary.create({
          data: {
            matchId: job.matchId, cycle: job.cycle, innings: job.innings,
            source: "PENDING", asOfSeq: actualAsOfSeq,
            headline: null, highlights: undefined, facts: facts as unknown as Prisma.InputJsonValue,
          },
        });
      } catch (err) {
        const code = (err as { code?: string })?.code;
        if (code !== "P2002") throw err;
      }

      const existing = await prisma.inningsSummary.findUnique({
        where: { matchId_cycle_innings: { matchId: job.matchId, cycle: job.cycle, innings: job.innings } },
      });
      if (!existing || existing.source !== "PENDING") {
        completed.add(key);
        return;
      }

      const attempt = existing.attempts;
      const exhausted = attempt >= maximumAttempts;
      const lease = new Date(Date.now() + (exhausted ? 300_000 : 30_000 * 2 ** attempt));

      const claimed = await prisma.inningsSummary.updateMany({
        where: {
          id: existing.id, source: "PENDING", attempts: attempt, retryAt: existing.retryAt,
        },
        data: {
          retryAt: lease,
          ...(exhausted ? {} : { attempts: { increment: 1 } }),
        },
      });
      if (!claimed.count || stop.signal.aborted) return;

      let chosen = fallback;
      let source: "AI" | "FALLBACK" = "FALLBACK";

      if (!exhausted && generate) {
        try {
          const text = await generate("summary", summaryPrompt(facts), AbortSignal.any([stop.signal, AbortSignal.timeout(10500)]));
          const selection = validateAiSelection(text, candidates);
          if (selection) {
            chosen = renderSelectedSummary(facts, selection);
            source = "AI";
          }
        } catch {
          // Honest fallback on timeout, quota exhaustion, or provider error.
        }
      }

      if (stop.signal.aborted) return;

      const updated = await prisma.inningsSummary.updateMany({
        where: { id: existing.id, source: "PENDING", retryAt: lease },
        data: {
          source, headline: chosen.headline,
          highlights: chosen.highlights as unknown as Prisma.InputJsonValue,
          facts: facts as unknown as Prisma.InputJsonValue,
          retryAt: null,
        },
      });

      if (updated.count === 1) {
        completed.add(key);
        if (completed.size > 128) completed.delete(completed.values().next().value!);
        emit({
          type: "summary",
          matchId: job.matchId,
          cycle: job.cycle,
          innings: job.innings,
          source: source === "AI" ? "ai" : "fallback",
          headline: chosen.headline,
          highlights: chosen.highlights,
          facts,
          asOfSeq: actualAsOfSeq,
          updatedAt: new Date().toISOString(),
        });
      }
    } catch (error) {
      diagnostic("Innings summary job failed", {
        stage: "summary.process", matchId: job.matchId, seq: job.asOfSeq,
        durationMs: Math.round(performance.now() - start), ...safeError(error),
      });
    }
  }

  function pump() {
    while (!stop.signal.aborted && queue.length && jobs.size < 1) {
      const tickGap = msUntilNextTick();
      if (isLiveDegraded() || tickGap < 550) {
        schedulePump(Math.max(250, tickGap + 200));
        return;
      }
      const job = queue.shift()!;
      const key = `${job.matchId}:${job.cycle}:${job.innings}`;
      const promise = runJob(job, key).finally(() => {
        inQueue.delete(key);
        jobs.delete(promise);
        pump();
      });
      jobs.add(promise);
    }
  }

  function enqueue(job: Job) {
    const key = `${job.matchId}:${job.cycle}:${job.innings}`;
    if (stop.signal.aborted || inQueue.has(key) || completed.has(key)) return;
    inQueue.add(key);
    queue.push(job);
    pump();
  }

  const off = onDelivery(({ matchId, ball, match }) => {
    if (onlyMatch && onlyMatch !== matchId) return;
    const endedFirst = ball.innings === 1 && match.currentInnings === 2;
    const endedSecond = match.status === "COMPLETED";
    if (!endedFirst && !endedSecond) return;

    const battingTeam = endedFirst ? match.teamA : match.teamB;
    const bowlingTeam = endedFirst ? match.teamB : match.teamA;
    enqueue({
      matchId,
      cycle: ball.cycle,
      innings: ball.innings,
      battingTeam,
      bowlingTeam,
      targetRuns: endedFirst ? null : match.targetRuns,
      asOfSeq: ball.seq,
    });
  });

  // Bounded startup reconciliation: resume unfinished PENDING rows AND reconcile
  // missing completed innings ONLY for the current and immediately preceding cycle.
  async function recover() {
    if (stop.signal.aborted || isLiveDegraded() || msUntilNextTick() < 550) return;
    try {
      const pendingRows = await prisma.inningsSummary.findMany({
        where: {
          ...(onlyMatch ? { matchId: onlyMatch } : {}),
          source: "PENDING",
          OR: [{ retryAt: null }, { retryAt: { lte: new Date() } }],
        },
        include: { match: { select: { teamA: true, teamB: true } } },
        orderBy: { createdAt: "asc" },
        take: 2,
      });
      for (const row of pendingRows) {
        const storedFacts = row.facts as InningsFacts | null;
        enqueue({
          matchId: row.matchId,
          cycle: row.cycle,
          innings: row.innings,
          battingTeam: storedFacts?.battingTeam ?? (row.innings === 1 ? row.match.teamA : row.match.teamB),
          bowlingTeam: storedFacts?.bowlingTeam ?? (row.innings === 1 ? row.match.teamB : row.match.teamA),
          targetRuns: storedFacts?.targetRuns ?? null,
          asOfSeq: row.asOfSeq,
        });
      }

      // Close the crash window between committing an innings-ending ball and
      // creating the PENDING row without backfilling older historical cycles.
      const matchId = onlyMatch ?? "demo";
      const match = await prisma.match.findUnique({
        where: { id: matchId },
        select: { id: true, cycle: true, currentInnings: true, status: true, teamA: true, teamB: true, targetRuns: true, lastSeq: true },
      });
      if (!match || stop.signal.aborted) return;

      const candidatesToCheck: { cycle: number; innings: number }[] = [];
      if (match.cycle > 1) {
        candidatesToCheck.push({ cycle: match.cycle - 1, innings: 1 });
        candidatesToCheck.push({ cycle: match.cycle - 1, innings: 2 });
      }
      if (match.currentInnings === 2 || match.status === "COMPLETED") {
        candidatesToCheck.push({ cycle: match.cycle, innings: 1 });
      }
      if (match.status === "COMPLETED") {
        candidatesToCheck.push({ cycle: match.cycle, innings: 2 });
      }
      if (!candidatesToCheck.length) return;

      const existingRows = await prisma.inningsSummary.findMany({
        where: { matchId, cycle: { in: [match.cycle - 1, match.cycle] } },
        select: { cycle: true, innings: true },
      });
      const existingSet = new Set(existingRows.map(r => `${r.cycle}:${r.innings}`));

      for (const item of candidatesToCheck) {
        if (existingSet.has(`${item.cycle}:${item.innings}`)) continue;
        enqueue({
          matchId,
          cycle: item.cycle,
          innings: item.innings,
          battingTeam: item.innings === 1 ? match.teamA : match.teamB,
          bowlingTeam: item.innings === 1 ? match.teamB : match.teamA,
          targetRuns: item.innings === 2 && item.cycle === match.cycle ? match.targetRuns : null,
          asOfSeq: match.lastSeq,
        });
      }
    } catch (error) {
      diagnostic("Summary recovery unavailable", { stage: "summary.recovery", ...safeError(error) });
    }
  }

  function sweep() {
    recovering ??= recover().finally(() => { recovering = undefined; });
  }

  sweep();
  const timer = setInterval(sweep, 30_000);
  timer.unref();

  return async () => {
    off();
    clearInterval(timer);
    clearTimeout(deferTimer);
    stop.abort();
    await Promise.all([recovering, ...jobs]);
  };
}

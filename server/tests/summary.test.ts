import { afterEach, beforeEach, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import {
  buildCandidates,
  buildFallbackSummary,
  computeInningsFacts,
  onSummary,
  renderSelectedSummary,
  startSummaries,
  validateAiSelection,
  type SummaryBall,
} from "../src/ai/summary.js";
import { generation, neurons } from "../src/ai/generation.js";
import { env } from "../src/config/env.js";
import { simulatorScheduled, simulatorStarted, simulatorStopped } from "../src/runtime/monitor.js";

const mock = vi.hoisted(() => ({
  findMatch: vi.fn(),
  findBalls: vi.fn(),
  createSummary: vi.fn(),
  findUniqueSummary: vi.fn(),
  findManySummary: vi.fn(),
  updateManySummary: vi.fn(),
}));

vi.mock("../src/db/prisma.js", () => ({
  prisma: {
    match: { findUnique: mock.findMatch },
    ball: { findMany: mock.findBalls },
    inningsSummary: {
      create: mock.createSummary,
      findUnique: mock.findUniqueSummary,
      findMany: mock.findManySummary,
      updateMany: mock.updateManySummary,
    },
  },
}));

const sampleBalls: SummaryBall[] = [
  { seq: 1, over: 1, isLegal: true, extraType: "NONE", batterRuns: 4, extraRuns: 0, totalRuns: 4, isWicket: false, batterName: "A. Verma", bowlerName: "R. Khan", inningsRuns: 4, inningsWickets: 0, legalBallsBowled: 1 },
  { seq: 2, over: 1, isLegal: false, extraType: "WIDE", batterRuns: 0, extraRuns: 1, totalRuns: 1, isWicket: false, batterName: "A. Verma", bowlerName: "R. Khan", inningsRuns: 5, inningsWickets: 0, legalBallsBowled: 1 },
  { seq: 3, over: 1, isLegal: true, extraType: "NONE", batterRuns: 6, extraRuns: 0, totalRuns: 6, isWicket: false, batterName: "A. Verma", bowlerName: "R. Khan", inningsRuns: 11, inningsWickets: 0, legalBallsBowled: 2 },
  { seq: 4, over: 1, isLegal: true, extraType: "NONE", batterRuns: 0, extraRuns: 0, totalRuns: 0, isWicket: true, batterName: "A. Verma", bowlerName: "R. Khan", inningsRuns: 11, inningsWickets: 1, legalBallsBowled: 3 },
  { seq: 5, over: 1, isLegal: true, extraType: "NONE", batterRuns: 1, extraRuns: 0, totalRuns: 1, isWicket: false, batterName: "S. Patel", bowlerName: "R. Khan", inningsRuns: 12, inningsWickets: 1, legalBallsBowled: 4 },
  { seq: 6, over: 1, isLegal: true, extraType: "NONE", batterRuns: 2, extraRuns: 0, totalRuns: 2, isWicket: false, batterName: "V. Iyer", bowlerName: "R. Khan", inningsRuns: 14, inningsWickets: 1, legalBallsBowled: 5 },
  { seq: 7, over: 1, isLegal: true, extraType: "NONE", batterRuns: 0, extraRuns: 0, totalRuns: 0, isWicket: false, batterName: "V. Iyer", bowlerName: "R. Khan", inningsRuns: 14, inningsWickets: 1, legalBallsBowled: 6 },
];

beforeEach(() => {
  vi.resetAllMocks();
  mock.findManySummary.mockResolvedValue([]);
  mock.findMatch.mockResolvedValue(null);
});

afterEach(() => {
  simulatorStopped();
  vi.useRealTimers();
});

it("computes accurate innings facts and renders deterministic cricket semantics (scored vs conceded, took vs lost, correct winner)", () => {
  const inn1Facts = computeInningsFacts("demo", 1, 1, "Team A", "Team B", null, sampleBalls);
  const candidates = buildCandidates(inn1Facts);
  const rendered = renderSelectedSummary(inn1Facts, {
    selectedIds: ["top_batter", "best_bowler", "decisive_over"],
    templateStyle: "analytical",
  });

  // Batter scored; bowler conceded & took; batting team lost wickets (no semantic inversion).
  expect(rendered.highlights[0].detail).toContain("Scored 10 runs from 3 balls");
  expect(rendered.highlights[1].detail).toContain("Took 1 wicket and conceded 14 runs");
  expect(rendered.highlights[2].detail).toContain("Team A lost 1 wicket");
  expect(candidates.some(c => c.id === "boundaries")).toBe(true);

  // Innings 2 chase short of target: bowling team MUST be declared winner, not batting team!
  const chaseShortFacts = computeInningsFacts("demo", 215, 2, "Bengaluru Blazers", "Mumbai Mavericks", 44, sampleBalls);
  const shortRendered = renderSelectedSummary(chaseShortFacts, {
    selectedIds: ["top_batter", "best_bowler", "decisive_over"],
    templateStyle: "concise",
  });
  expect(shortRendered.headline).toContain("Mumbai Mavericks defended 43 by 29 runs");
  expect(shortRendered.headline).not.toContain("Bengaluru Blazers Triumph");
  // Innings stats are never attributed to a single over.
  expect(shortRendered.highlights[0].detail).not.toContain("in the decisive over");
  // Singular/plural grammar check.
  expect(buildFallbackSummary(inn1Facts).highlights[0].detail).toContain("1 four, 1 six");
  expect(buildFallbackSummary(inn1Facts).highlights[1].detail).toContain("1 wicket");
  expect(buildFallbackSummary(inn1Facts).highlights[2].detail).toContain("1 wicket");
});

it("validates structured AI highlight selection and rejects duplicates, unknown IDs, free-form prose, and swapped player fields", () => {
  const facts = computeInningsFacts("demo", 1, 1, "Team A", "Team B", null, sampleBalls);
  const candidates = buildCandidates(facts);

  // Valid AI ranking & template selection
  const valid = validateAiSelection(
    JSON.stringify({ selectedIds: ["decisive_over", "boundaries", "best_bowler"], templateStyle: "concise" }),
    candidates,
  );
  expect(valid).toEqual({
    selectedIds: ["decisive_over", "boundaries", "best_bowler"],
    templateStyle: "concise",
  });

  // Duplicate IDs rejected
  expect(validateAiSelection(JSON.stringify({ selectedIds: ["top_batter", "top_batter", "best_bowler"] }), candidates)).toBeNull();
  // Unknown ID rejected
  expect(validateAiSelection(JSON.stringify({ selectedIds: ["top_batter", "ghost_id", "best_bowler"] }), candidates)).toBeNull();
  // Free-form prose / extra keys rejected
  expect(validateAiSelection(JSON.stringify({ selectedIds: ["top_batter", "best_bowler", "decisive_over"], extra: "swapped stats" }), candidates)).toBeNull();
  expect(validateAiSelection("Team A scored 99 runs in 1 over", candidates)).toBeNull();
  // Wrong count rejected
  expect(validateAiSelection(JSON.stringify({ selectedIds: ["top_batter", "best_bowler"] }), candidates)).toBeNull();
});

it("serves GET /api/matches/:id/summaries with validation and 404 handling", async () => {
  const app = createApp();
  await request(app).get("/api/matches/demo/summaries?cycle=abc").expect(400);
  await request(app).get("/api/matches/bad!id/summaries").expect(400);

  mock.findMatch.mockResolvedValueOnce(null);
  await request(app).get("/api/matches/missing/summaries").expect(404);

  const facts = computeInningsFacts("demo", 2, 1, "Team A", "Team B", null, sampleBalls);
  const fb = buildFallbackSummary(facts);
  mock.findMatch.mockResolvedValueOnce({ id: "demo", cycle: 2 });
  mock.findManySummary.mockResolvedValueOnce([{
    id: "sum1", matchId: "demo", cycle: 2, innings: 1, source: "FALLBACK",
    headline: fb.headline, highlights: fb.highlights, facts, asOfSeq: 7,
    attempts: 1, retryAt: null, createdAt: new Date(), updatedAt: new Date(),
  }]);

  const res = await request(app).get("/api/matches/demo/summaries").expect(200);
  expect(res.body.matchId).toBe("demo");
  expect(res.body.cycle).toBe(2);
  expect(res.body.summaries).toHaveLength(1);
  expect(res.body.summaries[0]).toMatchObject({ type: "summary", source: "fallback", cycle: 2, innings: 1 });
  expect(res.body.summaries[0].highlights).toHaveLength(3);
});

it("recovers unfinished PENDING rows AND reconciles missing completed innings only for current and previous cycle", async () => {
  // Simulate crash window: cycle 4 inn 1 completed, no PENDING row exists yet.
  mock.findManySummary
    .mockResolvedValueOnce([]) // no PENDING rows
    .mockResolvedValueOnce([
      { cycle: 3, innings: 1 },
      { cycle: 3, innings: 2 },
    ]); // cycle 4 inn 1 is missing!
  mock.findMatch.mockResolvedValueOnce({
    id: "demo", cycle: 4, currentInnings: 2, status: "LIVE",
    teamA: "Team A", teamB: "Team B", targetRuns: 15, lastSeq: 12,
  });
  mock.findBalls.mockResolvedValueOnce(sampleBalls);
  mock.createSummary.mockResolvedValueOnce({ id: "reconciled-1" });
  mock.findUniqueSummary.mockResolvedValueOnce({
    id: "reconciled-1", matchId: "demo", cycle: 4, innings: 1, source: "PENDING",
    attempts: 0, retryAt: null,
  });
  mock.updateManySummary
    .mockResolvedValueOnce({ count: 1 })
    .mockResolvedValueOnce({ count: 1 });

  const emitted: { source: string; cycle: number; innings: number; asOfSeq: number }[] = [];
  const off = onSummary(e => emitted.push({ source: e.source, cycle: e.cycle, innings: e.innings, asOfSeq: e.asOfSeq }));

  const gen = vi.fn().mockResolvedValue(JSON.stringify({
    selectedIds: ["best_bowler", "top_batter", "boundaries"],
    templateStyle: "concise",
  }));
  const stop = startSummaries(gen, "demo");
  await new Promise(r => setTimeout(r, 30));
  await stop();
  off();

  // Reconciliation checked ONLY [cycle-1, cycle] = [3, 4], never older historical cycles.
  expect(mock.findManySummary).toHaveBeenCalledWith(expect.objectContaining({
    where: { matchId: "demo", cycle: { in: [3, 4] } },
  }));
  expect(gen).toHaveBeenCalledTimes(1);
  expect(emitted).toEqual([{ source: "ai", cycle: 4, innings: 1, asOfSeq: 7 }]);
});

it("respects deadline-aware scheduling when tickGap < 550ms", async () => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  simulatorStarted();
  simulatorScheduled(performance.now() + 100);

  const stop = startSummaries(async () => { throw new Error("timeout"); }, "demo");
  await vi.advanceTimersByTimeAsync(10);
  expect(mock.findManySummary).not.toHaveBeenCalled();
  await stop();
});

it("uses the updated 300-token output ceiling when reserving Cloudflare summary quota", async () => {
  const reserve = vi.fn().mockRejectedValue(new Error("stop"));
  const finish = vi.fn();
  const prompt = "x".repeat(100);
  const ai = generation(
    {
      ...env,
      SUMMARY_PROVIDER: "cloudflare",
      CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
      CLOUDFLARE_API_TOKEN: "mock-token",
      CLOUDFLARE_MODEL: "@cf/ibm-granite/granite-4.0-h-micro",
    },
    vi.fn(),
    9500,
    { reserve, finish },
  );

  await expect(ai.generate("summary", prompt, AbortSignal.timeout(1000))).rejects.toThrow("stop");
  expect(reserve).toHaveBeenCalledTimes(1);
  const [provider, task, estimate, limits] = reserve.mock.calls[0]!;
  expect(provider).toBe("cloudflare");
  expect(task).toBe("summary");
  expect(estimate).toBeCloseTo(neurons(164, 300), 6);
  expect(limits).toEqual({ perMinute: 10, perDay: 2200, dailyUsage: 2000, sharedDailyUsage: 9500 });
});

it("does not let in-flight commentary starve summary concurrency while still capping summary at 1", async () => {
  let releaseCommentary!: () => void;
  let releaseSummary!: () => void;
  const commentaryGate = new Promise<void>(r => { releaseCommentary = r; });
  const summaryGate = new Promise<void>(r => { releaseSummary = r; });
  const transport = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const body = String(init?.body ?? "");
    if (body.includes("commentary-prompt")) await commentaryGate;
    else await summaryGate;
    return new Response(JSON.stringify({
      success: true,
      result: {
        choices: [{ finish_reason: "stop", message: { content: "ok" } }],
        usage: { prompt_tokens: 10, completion_tokens: 2 },
      },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  const accounting = {
    reserve: vi.fn().mockResolvedValue({ provider: "cloudflare" as const, task: "summary" as const, day: "2026-12-26", estimate: 1 }),
    finish: vi.fn().mockResolvedValue(undefined),
  };
  const ai = generation({
    ...env,
    COMMENTARY_PROVIDER: "cloudflare",
    SUMMARY_PROVIDER: "cloudflare",
    CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
    CLOUDFLARE_API_TOKEN: "mock-token",
    CLOUDFLARE_MODEL: "@cf/ibm-granite/granite-4.0-h-micro",
  }, transport as typeof fetch, 8500, accounting);

  const cPromise = ai.generate("commentary", "commentary-prompt", AbortSignal.timeout(2000));
  await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(1));

  // Summary must proceed even while commentary is active.
  const s1Promise = ai.generate("summary", "summary-prompt", AbortSignal.timeout(2000));
  await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(2));

  // A second concurrent summary must still be rejected by maxActive = 1.
  await expect(ai.generate("summary", "summary-prompt-2", AbortSignal.timeout(2000))).rejects.toThrow("AI unavailable");

  releaseCommentary();
  releaseSummary();
  expect(await cPromise).toBe("ok");
  expect(await s1Promise).toBe("ok");
});

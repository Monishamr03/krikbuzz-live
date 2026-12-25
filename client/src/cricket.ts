export type Match = {
  nextOpenOver: number | null; currentOver: number;
  id: string; title: string; cycle: number; currentInnings: number; lastSeq: number;
  battingTeam: string; bowlingTeam: string; maxOversPerInnings: number;
  runs: number; wickets: number; overs: string; runRate: number; legalBallsBowled: number;
  targetRuns: number | null; result: string | null; previousResult: string | null;
  striker: string | null; nonStriker: string | null; bowler: string | null;
};
export type Ball = {
  commentary?: string | null; commentarySource?: "pending" | "ai" | "fallback";
  seq: number; cycle: number; innings: number; overLabel: string;
  batterRuns?: number; over?: number;
  extraType: string; totalRuns: number; isWicket: boolean;
  batterName: string; bowlerName: string; inningsRuns: number; inningsWickets: number;
};

export function chase(m: Match) {
  if (m.targetRuns === null || m.result) return null;
  const need = m.targetRuns - m.runs;
  const left = m.maxOversPerInnings * 6 - m.legalBallsBowled;
  return { need, left, rate: left > 0 ? (need * 6 / left).toFixed(2) : "—" };
}

export function label(b: Ball) {
  if (b.isWicket) return "W";
  if (b.extraType === "WIDE") return b.totalRuns + "wd";
  if (b.extraType === "NO_BALL") return b.totalRuns + "nb";
  return String(b.totalRuns);
}

export function describe(b: Ball) {
  if (b.isWicket) return "Bowled";
  if (b.extraType === "WIDE") return "Wide";
  if (b.extraType === "NO_BALL") return "No-ball";
  return ["Dot ball", "Single", "Two runs", "Three runs", "Four", "Five runs", "Six"][b.totalRuns] ?? `${b.totalRuns} runs`;
}

export function summarize(balls: Ball[]) {
  const batters = new Map<string, { runs: number; faced: number; fours: number; sixes: number }>();
  const bowlers = new Map<string, { runs: number; legal: number; wickets: number }>();
  for (const ball of balls) {
    const bat = batters.get(ball.batterName) ?? { runs: 0, faced: 0, fours: 0, sixes: 0 };
    bat.runs += ball.batterRuns ?? 0;
    bat.faced += Number(ball.extraType !== "WIDE");
    bat.fours += Number(ball.batterRuns === 4);
    bat.sixes += Number(ball.batterRuns === 6);
    batters.set(ball.batterName, bat);
    const bowl = bowlers.get(ball.bowlerName) ?? { runs: 0, legal: 0, wickets: 0 };
    bowl.runs += ball.totalRuns;
    bowl.legal += Number(ball.extraType === "NONE");
    bowl.wickets += Number(ball.isWicket);
    bowlers.set(ball.bowlerName, bowl);
  }
  return { batters, bowlers };
}

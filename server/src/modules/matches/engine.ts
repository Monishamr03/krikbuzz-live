import type { Ball, Match } from "@prisma/client";

export type Delivery = {
  extraType: "NONE" | "WIDE" | "NO_BALL";
  batterRuns: number;
  additionalRuns: number;
  isWicket: boolean;
};

const outcomes: [number, Partial<Delivery>][] = [
  [30, {}], [34, { batterRuns: 1 }], [10, { batterRuns: 2 }],
  [1, { batterRuns: 3 }], [11, { batterRuns: 4 }], [5, { batterRuns: 6 }],
  [5, { isWicket: true }], [3, { extraType: "WIDE" }],
  [1, { extraType: "NO_BALL" }],
];

export function randomDelivery(random = Math.random): Delivery {
  let roll = random() * 100;
  for (const [weight, outcome] of outcomes) {
    roll -= weight;
    if (roll < 0) return { extraType: "NONE", batterRuns: 0, additionalRuns: 0, isWicket: false, ...outcome };
  }
  throw new RangeError("Random source must return a number in [0, 1)");
}

export function figures(runs: number, legal: number) {
  return {
    overs: Math.floor(legal / 6) + "." + legal % 6,
    runRate: legal ? Number((6 * runs / legal).toFixed(2)) : 0,
  };
}

type Play = Pick<Ball, "isLegal" | "legalBallsBowled" | "isWicket" | "totalRuns" | "inningsWickets">;
const squads = [
  ["A. Mehta", "R. Patil", "S. Naik", "K. Joshi", "D. Rao", "V. Singh", "M. Shah", "A. Khan", "P. Das", "Y. Jain", "N. Kulkarni"],
  ["K. Ravi", "V. Kumar", "S. Reddy", "N. Iyer", "A. Nair", "R. Sen", "T. Roy", "J. Ali", "D. Menon", "B. Gowda", "M. Dev"],
] as const;

// Rebuild the pair from this innings only. The penalty run never changes ends.
export function players(m: Match, history: Play[]) {
  let striker = 0, partner = 1;
  for (const ball of history) {
    if (ball.isWicket) striker = ball.inningsWickets + 1;
    const crossed = (ball.totalRuns - Number(!ball.isLegal)) % 2 === 1;
    const end = ball.isLegal && ball.legalBallsBowled % 6 === 0;
    if (crossed !== end) [striker, partner] = [partner, striker];
  }
  const home = m.battingTeam === m.teamA;
  const batting = squads[home ? 0 : 1];
  return {
    striker: batting[striker] ?? null, nonStriker: batting[partner] ?? null,
    bowler: squads[home ? 1 : 0][10 - Math.floor(m.legalBallsBowled / 6) % 5]!,
  };
}

export function result(m: Match) {
  if (m.status !== "COMPLETED") return null;
  const margin = m.firstInningsRuns! - m.runs;
  if (!margin) return "Match tied";
  if (margin > 0) return m.bowlingTeam + " won by " + margin + (margin === 1 ? " run" : " runs");
  return m.battingTeam + " won by " + (10 - m.wickets) + (m.wickets === 9 ? " wicket" : " wickets");
}

function startInnings(m: Match, chase: boolean): Match {
  return {
    ...m, status: "LIVE", cycle: m.cycle + Number(!chase),
    currentInnings: chase ? 2 : 1, currentOver: 1,
    battingTeam: chase ? m.bowlingTeam : m.teamA, bowlingTeam: chase ? m.battingTeam : m.teamB,
    runs: 0, wickets: 0, legalBallsBowled: 0,
    firstInningsRuns: chase ? m.runs : null, targetRuns: chase ? m.runs + 1 : null,
  };
}

export function score(previous: Match, history: Play[], delivery: Delivery) {
  const restart = previous.status === "COMPLETED";
  const m = restart ? startInnings(previous, false) : previous;
  const { striker, bowler } = players(m, restart ? [] : history);
  const { batterRuns, extraType, isWicket, additionalRuns } = delivery;
  const isLegal = extraType === "NONE";
  const extraRuns = isLegal ? 0 : 1 + additionalRuns;
  const totalRuns = batterRuns + extraRuns;
  const over = Math.floor(m.legalBallsBowled / 6) + 1;
  const legalBallsBowled = m.legalBallsBowled + Number(isLegal);
  const runs = m.runs + totalRuns, wickets = m.wickets + Number(isWicket);
  const seq = m.lastSeq + 1;
  const ball = {
    matchId: m.id, seq, cycle: m.cycle, innings: m.currentInnings, over,
    legalBallInOver: isLegal ? m.legalBallsBowled % 6 + 1 : null,
    isLegal, extraType, batterRuns, extraRuns, totalRuns, isWicket,
    wicketType: isWicket ? "BOWLED" : null, batterName: striker!, bowlerName: bowler,
    inningsRuns: runs, inningsWickets: wickets, legalBallsBowled,
  };
  let match: Match = { ...m, lastSeq: seq, currentOver: over, runs, wickets, legalBallsBowled };
  if (wickets >= 10 || legalBallsBowled >= m.maxOversPerInnings * 6 ||
      (m.targetRuns !== null && runs >= m.targetRuns)) {
    if (m.currentInnings === 1) match = startInnings(match, true);
    else match.status = "COMPLETED";
  }
  return { match, ball };
}

import type { Match } from "@prisma/client";
import { expect, it } from "vitest";
import { figures, players, randomDelivery, result, score, type Delivery } from "../src/modules/matches/engine.js";

const initial: Match = {
  id: "demo", title: "Test", teamA: "A", teamB: "B", battingTeam: "A", bowlingTeam: "B",
  currentInnings: 1, currentOver: 1, cycle: 1, maxOversPerInnings: 2, lastSeq: 0, runs: 0,
  wickets: 0, legalBallsBowled: 0, targetRuns: null, firstInningsRuns: null,
  status: "LIVE", isAutoLive: true, createdAt: new Date(), updatedAt: new Date(),
};
function game(match = initial) {
  let history: ReturnType<typeof score>["ball"][] = [];
  return (input: Partial<Delivery> = {}) => {
    const next = score(match, history, { ...randomDelivery(() => 0), ...input });
    match = next.match;
    if (history.at(-1)?.cycle !== match.cycle) history = [];
    history = next.ball.innings === match.currentInnings ? [...history, next.ball] : [];
    return next;
  };
}

it.each([0, 1, 2, 3, 4, 6])("scores %i and counts a legal ball", batterRuns => {
  const { match, ball } = game()({ batterRuns });
  expect(match.runs).toBe(batterRuns);
  expect(ball.legalBallInOver).toBe(1);
  expect(ball.isLegal).toBe(true);
});
it("rotates strike for singles and replaces a dismissed batter", () => {
  const play = game();
  const first = play({ batterRuns: 1 });
  const second = play({ isWicket: true });
  expect(second.match.wickets).toBe(1);
  expect(second.ball.batterName).not.toBe(first.ball.batterName);
  expect(play().ball.batterName).not.toBe(second.ball.batterName);
});
it("adds wide extras and no-ball runs without consuming a legal ball", () => {
  const play = game();
  const wide = play({ extraType: "WIDE", additionalRuns: 1 });
  expect(wide.ball).toMatchObject({ totalRuns: 2, extraRuns: 2, legalBallInOver: null });
  const free = play({ extraType: "NO_BALL", batterRuns: 4 });
  expect(free.ball.batterName).not.toBe(wide.ball.batterName);
  expect(free.match).toMatchObject({ runs: 7, legalBallsBowled: 0 });
  expect(play().ball.legalBallInOver).toBe(1);
});
it("changes ends and bowlers after six legal balls", () => {
  const play = game();
  const first = play();
  for (let i = 0; i < 4; i++) play();
  play({ extraType: "WIDE" });
  expect(play().ball.legalBallInOver).toBe(6);
  const next = play();
  expect(next.ball.over).toBe(2);
  expect(next.ball.bowlerName).not.toBe(first.ball.bowlerName);
  expect(next.ball.batterName).not.toBe(first.ball.batterName);
});
it("uses legal balls for overs and run rate", () => {
  expect(figures(31, 14)).toEqual({ overs: "2.2", runRate: 13.29 });
  expect(figures(5, 0).runRate).toBe(0);
});
it("changes innings at ten wickets", () => {
  const play = game();
  for (let i = 0; i < 9; i++) play({ isWicket: true });
  const end = play({ isWicket: true });
  expect(end.ball.inningsWickets).toBe(10);
  expect(end.match).toMatchObject({ currentInnings: 2, wickets: 0, targetRuns: 1 });
});
it("preserves final snapshot, chases on an extra and restarts without resetting seq", () => {
  const play = game({ ...initial, maxOversPerInnings: 1 });
  for (let i = 0; i < 5; i++) play();
  const sixth = play({ batterRuns: 4 });
  expect(sixth.ball.inningsRuns).toBe(4);
  expect(sixth.match).toMatchObject({ targetRuns: 5, runs: 0, battingTeam: "B", legalBallsBowled: 0 });
  play({ batterRuns: 4 });
  const win = play({ extraType: "WIDE" });
  expect(result(win.match)).toBe("B won by 10 wickets");
  const restart = play();
  expect(restart.match).toMatchObject({ cycle: 2, lastSeq: 9, currentInnings: 1, targetRuns: null, status: "LIVE" });
  expect(restart.ball).toMatchObject({ seq: 9, cycle: 2, legalBallInOver: 1 });
});
it.each([[0, "A won by 2 runs"], [2, "Match tied"]])("resolves a completed defence with %i chase runs", (runs, text) => {
  const play = game({ ...initial, maxOversPerInnings: 1 });
  play({ batterRuns: 2 });
  for (let i = 0; i < 10; i++) play();
  expect(result(play({ batterRuns: Number(runs) }).match)).toBe(text);
});
it("recovers score, strike and seq from serialized match and innings rows", () => {
  const play = game();
  const first = play({ batterRuns: 1 });
  const second = play({ extraType: "WIDE" });
  const saved = JSON.parse(JSON.stringify([first.ball, second.ball]));
  const state = structuredClone(second.match);
  expect(players(state, saved).striker).toBe(second.ball.batterName);
  expect(score(state, saved, randomDelivery(() => 0)).ball).toEqual(play().ball);
});
it("injects deterministic probability samples", () => {
  expect(randomDelivery(() => .8).batterRuns).toBe(4);
  expect(randomDelivery(() => .99).extraType).toBe("NO_BALL");
});

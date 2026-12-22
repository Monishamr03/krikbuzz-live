import { expect, it } from "vitest";
import { chase, label, type Match, type Ball } from "./cricket";

it("uses balls remaining for required rate", () => {
  const m = { targetRuns: 41, runs: 21, maxOversPerInnings: 4, legalBallsBowled: 15 } as Match;
  expect(chase(m)).toEqual({ need: 20, left: 9, rate: "13.33" });
  expect(chase({ ...m, result: "Match tied" })).toBeNull();
  expect(chase({ ...m, targetRuns: null })).toBeNull();
});
it("distinguishes wides, no-balls and wickets from runs", () => {
  expect(label({ totalRuns: 2, extraType: "WIDE" } as Ball)).toBe("2wd");
  expect(label({ totalRuns: 7, extraType: "NO_BALL" } as Ball)).toBe("7nb");
  expect(label({ isWicket: true } as Ball)).toBe("W");
});

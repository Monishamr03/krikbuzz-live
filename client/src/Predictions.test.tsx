import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Match } from "./cricket";
import Predictions, { windowState } from "./Predictions";

const match = {cycle:2,currentInnings:1,currentOver:1,nextOpenOver:2} as Match;
const pick = {cycle:2,innings:1,over:2,bucket:"6-10",status:"OPEN" as const,
  pointsAwarded:null,actualRuns:null,unscored:false};

it("offers three radio choices and a login prompt to visitors",()=>{
  const html = renderToStaticMarkup(<Predictions match={match} session={null} sync={{}} status="Live"/>);
  expect(html.match(/type="radio"/g)).toHaveLength(3);
  expect(html).toContain('href="#login"');
  expect(html).toContain("Innings 1 · Over 2");
});
it("distinguishes submitted, locked and settled picks across windows",()=>{
  expect(windowState(match,[pick]).submitted).toBe(pick);
  expect(windowState({...match,currentOver:2,nextOpenOver:3},[pick]).locked).toBe(pick);
  const scored = {...pick,status:"SCORED" as const,pointsAwarded:0,actualRuns:12,bucket:"0-5"};
  expect(windowState({...match,currentInnings:2},[scored]).result).toBe(scored);
  expect(windowState({...match,cycle:3},[pick]).submitted).toBeUndefined();
});
it("does not present incomplete overs as settled",()=>{
  const state = windowState({...match,currentInnings:2},[{...pick,unscored:true}]);
  expect(state.incomplete).toBe(true);
  expect(state.result).toBeUndefined();
});

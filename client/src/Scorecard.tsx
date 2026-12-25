import { memo, useMemo, useState } from "react";
import { Indicator } from "./Arena";
import { chase, summarize, type Ball, type Match } from "./cricket";

const intelligenceViews = ["Match Intelligence", "Scorecard", "Run Progression"] as const;

function rate(numerator: number, denominator: number) {
  return denominator ? (numerator / denominator).toFixed(2) : "—";
}

function Progression({ balls }: { balls: Ball[] }) {
  const first = balls[0];
  if (!first) return null;
  const max = Math.max(1, ...balls.map(ball => ball.inningsRuns));
  const points = balls.map((ball, index) => [
    36 + index * 312 / Math.max(1, balls.length - 1),
    89 - ball.inningsRuns / max * 72,
  ]);
  const last = points.at(-1);
  return <figure className="progression">
    <figcaption>Run progression <span>Deliveries #{first.seq}&ndash;#{balls.at(-1)?.seq}</span></figcaption>
    <svg viewBox="0 0 360 105" role="img" aria-label={`Recorded cumulative score from ${first.inningsRuns} to ${balls.at(-1)?.inningsRuns} runs`}>
      <path d="M36 17H350 M36 53H350 M36 89H350" className="chart-grid"/>
      <text x="4" y="21">{max}</text><text x="4" y="93">0</text>
      <polyline points={points.map(point => point.join(",")).join(" ")} className="chart-line"/>
      {points.length <= 40
        ? points.map(([x, y], index) => <circle key={index} cx={x} cy={y} r="2.5"/>)
        : last && <circle cx={last[0]} cy={last[1]} r="3.5"/>}
    </svg>
  </figure>;
}

const Scorecard = memo(function Scorecard({ balls, match, overview }: { balls: Ball[]; match: Match; overview: boolean }) {
  const { cycle } = match;
  const pursuit = chase(match);
  const [dashboardView, setDashboardView] = useState<typeof intelligenceViews[number]>("Match Intelligence");
  const [selection, setSelection] = useState<{ cycle: number; innings: number }>();
  const { innings, active, sample, batters, bowlers } = useMemo(() => {
    const cycleBalls = balls.filter(ball => ball.cycle === cycle);
    const inningsList = [...new Set(cycleBalls.map(ball => ball.innings))];
    const activeInnings = selection?.cycle === cycle && inningsList.includes(selection.innings) ? selection.innings : inningsList.at(-1);
    const inningsSample = cycleBalls.filter(ball => ball.innings === activeInnings);
    const summary = summarize(inningsSample);
    return { innings: inningsList, active: activeInnings, sample: inningsSample, ...summary };
  }, [balls, cycle, selection]);
  return <section className="scorecard" aria-labelledby="scorecard-title">
    {overview && <div className="panel-switch" role="group" aria-label="Match intelligence view">
      {intelligenceViews.map(name =>
        <button key={name} aria-pressed={dashboardView === name} onClick={() => setDashboardView(name)}>{name}</button>)}
    </div>}
    <div className="panel-content">
    <h2 id="scorecard-title" className={overview ? "sr-only" : undefined}>
      {overview ? "Match intelligence" : "Scorecard and run progression"}
    </h2>
    {overview && dashboardView === "Match Intelligence" && <div className="insight-grid">
      {sample.length > 0 && <Progression balls={sample}/>}
      <div className="insights"><h3>Key insights</h3>
        {pursuit && <p><b>{pursuit.need} runs from {pursuit.left} balls</b><br/>Required rate {pursuit.rate}</p>}
        <p>Current run rate <b>{match.runRate.toFixed(2)}</b></p>
        <p>Wickets lost <b>{match.wickets}</b></p>
        {match.result && <p>{match.result}</p>}
      </div>
    </div>}
    {!sample.length ? <p>Statistics appear after the first delivery.</p> : <>
      {innings.length > 1 && <div className="innings-select" aria-label="Select innings" role="group">
        {innings.map(value => <button key={value} aria-pressed={active === value}
          onClick={() => setSelection({ cycle, innings: value })}>Innings {value}</button>)}
      </div>}
      {(!overview || dashboardView === "Run Progression") && <Progression balls={sample}/>}
      {(!overview || dashboardView === "Scorecard") && <div className="analytics-figures"><p>Player totals cover the {sample.length} recorded deliveries shown for this innings.</p>

      <div className="sample-pattern"><span>Recent scoring pattern</span><div className="recent">{sample.slice(-6).map(ball => <Indicator key={ball.seq} ball={ball}/>)}</div></div>
      <h3>Batting scorecard</h3>
      {sample.some(ball => ball.batterRuns === undefined) ? <p>Batting figures unavailable for this sample.</p> :
        <table aria-label="Recorded batting figures">
          <thead><tr><th scope="col">Batter</th><th scope="col">Runs</th><th scope="col">Balls</th><th scope="col">4s</th><th scope="col">6s</th><th scope="col">SR</th></tr></thead>
          <tbody>{[...batters].map(([name, bat]) => <tr key={name}>
            <th scope="row">{name}</th><td>{bat.runs}</td><td>{bat.faced}</td><td>{bat.fours}</td><td>{bat.sixes}</td><td>{rate(bat.runs * 100, bat.faced)}</td>
          </tr>)}</tbody>
        </table>}
      <h3>Bowling scorecard</h3>
      <table aria-label="Recorded bowling figures">
        <thead><tr><th scope="col">Bowler</th><th scope="col">Overs</th><th scope="col">Runs</th><th scope="col">Wkts</th><th scope="col">Econ</th></tr></thead>
        <tbody>{[...bowlers].map(([name, bowl]) => <tr key={name}>
          <th scope="row">{name}</th><td>{Math.floor(bowl.legal / 6)}.{bowl.legal % 6}</td><td>{bowl.runs}</td><td>{bowl.wickets}</td><td>{rate(bowl.runs * 6, bowl.legal)}</td>
        </tr>)}</tbody>
      </table>
      </div>}
    </>}
    </div>
  </section>;
});
export default Scorecard;

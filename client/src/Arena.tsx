import { memo, useMemo } from "react";
import { Crest } from "./Identity";
import { chase, describe, label, summarize, type Ball, type Match } from "./cricket";
import type { Status } from "./stream";

export function ballTone(ball: Ball) {
  if (ball.isWicket) return "wicket";
  if (ball.batterRuns === 6) return "six";
  if (ball.batterRuns === 4) return "four";
  if (ball.extraType !== "NONE") return "extra";
  return ball.totalRuns ? "runs" : "dot";
}

export function Indicator({ ball }: { ball: Ball }) {
  return <b className="marker" role="img" data-tone={ballTone(ball)} aria-label={`${label(ball)}: ${describe(ball)}`}>{label(ball)}</b>;
}

function Team({ name, role }: { name: string; role: string }) {
  return <div className="arena-team" data-team={name.toLowerCase().includes("bengaluru") ? "orange" : "blue"}>
    <Crest team={name}/><b>{name}</b><span>{role}</span>
  </div>;
}

const Arena = memo(function Arena({ match: m, balls, status, liveSeq }: {
  match: Match; balls: Ball[]; status: Status; liveSeq?: number;
}) {
  const { innings, complete, batters, bowlers, battingKnown } = useMemo(() => {
    const filtered = balls.filter(ball => ball.cycle === m.cycle && ball.innings === m.currentInnings);
    const isComplete = filtered.length > 0
      && filtered.filter(ball => ball.extraType === "NONE").length === m.legalBallsBowled
      && filtered.filter(ball => ball.isWicket).length === m.wickets
      && filtered.reduce((runs, ball) => runs + ball.totalRuns, 0) === m.runs;
    const summary = summarize(filtered);
    return {
      innings: filtered,
      complete: isComplete,
      batters: summary.batters,
      bowlers: summary.bowlers,
      battingKnown: isComplete && filtered.every(ball => ball.batterRuns !== undefined),
    };
  }, [balls, m.cycle, m.currentInnings, m.legalBallsBowled, m.wickets, m.runs]);
  const latest = innings.at(-1);
  const fresh = !!latest && status === "Live" && latest.seq === liveSeq;
  const event = latest && ballTone(latest);
  const callout = fresh && event && ["four", "six", "wicket"].includes(event);
  const pursuit = chase(m);
  const ballsLeft = Math.max(0, m.maxOversPerInnings * 6 - m.legalBallsBowled);
  const bowler = complete && m.bowler ? bowlers.get(m.bowler) : undefined;
  const inOver = Math.min(6, Math.max(0, m.legalBallsBowled - (Math.max(1, m.currentOver) - 1) * 6));
  const telemetry = [
    ["◴", "Run rate", m.runRate.toFixed(2)], ["Ⅲ", "Wickets", m.wickets],
    ["◷", "Balls left", m.result ? "—" : ballsLeft], ["⚑", "Target", m.targetRuns ?? "—"],
    ["◇", "Runs needed", pursuit?.need ?? "—"],
  ];

  return <>
    <section className="arena" aria-labelledby="arena-title">
      <h1 id="arena-title" className="sr-only">The Intelligent Cricket Arena</h1>
      <div className="arena-matchup">
        <Team name={m.battingTeam} role="Batting"/>
        <div className="arena-score">
          <svg className="score-frame" viewBox="0 0 440 168" preserveAspectRatio="none" aria-hidden="true">
            <defs>
              <linearGradient id="score-edge" x2="0.6" y2="1"><stop stopColor="#FFD191"/><stop offset=".48" stopColor="#52647C"/><stop offset="1" stopColor="#FF981A"/></linearGradient>
            </defs>
            <path d="M56 2H384Q402 2 407 21L438 143Q444 166 420 166H20Q-3 166 2 143L33 21Q38 2 56 2Z"/>
          </svg>
          <div className="score-meta">
            <span>Demo {m.cycle} · Innings {m.currentInnings}</span>
            <span data-status={status}>{status === "Live" ? "Live" : `${status} · #${m.lastSeq}`}</span>
          </div>
          <div className="score" key={m.lastSeq} data-fresh={fresh || undefined}>{m.runs}<span>/{m.wickets}</span></div>
          <p>{m.overs} <span>overs</span> <i aria-hidden="true"/> <span>RR</span> {m.runRate.toFixed(2)}</p>
        </div>
        <Team name={m.bowlingTeam} role="Bowling"/>
      </div>
      <div className="arena-foot">
        {pursuit ? <><b>Target {m.targetRuns}</b><span>Need {pursuit.need} from {pursuit.left} balls</span><b>RRR {pursuit.rate}</b></>
          : <span>{m.result ?? `${m.battingTeam} batting first`}</span>}
      </div>
      <div className="pitch-module">
        <dl className="role-card batting">
          {([["On strike", m.striker], ["Non-striker", m.nonStriker]] as const).map(([role, name]) => {
            const stats = name && battingKnown ? batters.get(name) : undefined;
            return <div className="role-row" key={role}><dt>{role}</dt><dd>{m.result ? "—" : name ?? "—"}
              {!m.result && stats && <b>{stats.runs} ({stats.faced})</b>}</dd></div>;
          })}
        </dl>
        <details className="pitch-note">
          <summary>Pitch schematic</summary>
          <p>Over {m.currentOver || 1} · {inOver}/6 legal balls</p>
        </details>
        <dl className="role-card bowling">
          <div className="role-row"><dt>Bowling</dt><dd>{m.result ? "—" : m.bowler ?? "—"}
            {!m.result && bowler && <b>{Math.floor(bowler.legal / 6)}.{bowler.legal % 6} – {bowler.runs} – {bowler.wickets}</b>}</dd></div>
          <div className="last-ball"><dt>Last ball</dt><dd>{latest ? describe(latest) : "Awaiting play"}</dd></div>
        </dl>
      </div>
      {callout && latest && <span key={latest.seq} className="arena-impact" data-tone={event}>{event === "wicket" ? "Wicket" : event === "six" ? "Six" : "Four"}</span>}
    </section>
    <section className="telemetry" aria-labelledby="telemetry-title">
      <h2 id="telemetry-title" className="sr-only">Live telemetry</h2>
      <dl>{telemetry.map(([icon, name, value]) => <div key={name}><span aria-hidden="true">{icon}</span><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
      <div className="telemetry-recent"><span>Last six deliveries</span><div className="recent">
        {innings.length ? innings.slice(-6).map(ball => <Indicator key={ball.seq} ball={ball}/>) : "Awaiting play"}
      </div></div>
    </section>
  </>;
});
export default Arena;

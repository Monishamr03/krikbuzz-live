import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { base, type Session } from "./auth";
import { chase, describe, type Match } from "./cricket";
import { followDemo, type Snapshot, type Status, type Standing } from "./stream";
import Ask from "./Ask";
import Chat, { useChat } from "./Chat";
import Predictions from "./Predictions";
import Arena, { ballTone, Indicator } from "./Arena";
import Scorecard from "./Scorecard";
import "./match.css";

const endpoint = base + "/api/matches";

export const matchViews = [
  { id: "match", hash: "#match", label: "Match Centre" },
  { id: "commentary", hash: "#commentary", label: "Commentary" },
  { id: "analytics", hash: "#analytics", label: "Analytics" },
  { id: "ask", hash: "#ask", label: "Ask" },
  { id: "predictions", hash: "#predictions", label: "Predictions" },
  { id: "fan-zone", hash: "#fan-zone", label: "Fan Zone" },
] as const;
type View = typeof matchViews[number]["id"];

function Controls({ token }: { token: string }) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  async function simulate(body: object) {
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch(endpoint + "/demo/simulate", {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) { setNotice("Could not simulate. Check your account and connection."); return; }
      const { ball } = await response.json();
      setNotice("Recorded delivery #" + ball.seq);
    } catch { setNotice("No confirmation. Check the feed before retrying."); }
    finally { setBusy(false); }
  }
  return <fieldset disabled={busy} className="controls">
    <legend>Admin · Simulate delivery</legend>
    <button onClick={() => simulate({})}>Random</button>
    <button onClick={() => simulate({ batterRuns: 4 })}>Four</button>
    <button onClick={() => simulate({ isWicket: true })}>Wicket</button>
    <button onClick={() => simulate({ extraType: "WIDE" })}>Wide</button>
    <button onClick={() => simulate({ extraType: "NO_BALL" })}>No-ball</button>
    <p role="status">{busy ? "Recording…" : notice}</p>
  </fieldset>;
}

export default function MatchCentre({ view, session, onStatus }: {
  view: View; session: Session | null; onStatus: (value: Status) => void;
}) {
  const [data, setData] = useState<Snapshot>();
  const [status, setStatus] = useState<Status>("Connecting");
  const [sync, setSync] = useState<{ rows?: Standing[] }>({});
  const chat = useChat(status);
  const lastLiveSeq = useRef<number | undefined>(undefined);
  const [highlightSeq, setHighlightSeq] = useState<number>();
  const overview = view === "match";
  const liveSeq = status === "Live" ? data?.liveSeq : undefined;
  useLayoutEffect(() => {
    setHighlightSeq(lastLiveSeq.current === liveSeq ? undefined : liveSeq);
    lastLiveSeq.current = liveSeq;
  }, [view, liveSeq]);
  useEffect(() => followDemo(setData, value => { setStatus(value); onStatus(value); }, rows => setSync({ rows }), chat.merge), [chat.merge, onStatus]);
  if (!data) return <div className="centre" role="status">{status} · {status === "Connecting" ? "Loading match centre…" : "Score unavailable"}</div>;
  const { match: m, balls } = data;
  const pursuit = chase(m);
  const showChat = overview || view === "fan-zone";
  return <div className="centre" data-view={view}>
    {overview ? <Arena match={m} balls={balls} status={status} liveSeq={highlightSeq}/>
      : <CompactScore match={m}/>}
    {!overview && <h1 className="view-heading">{matchViews.find(tab => tab.id === view)?.label}</h1>}
    <div className="view-content">
      <div className="coverage-panel" hidden={!overview && view !== "commentary"}><Timeline balls={balls} freshSeq={highlightSeq}/></div>
      <div className="analytics-panel" hidden={!overview && view !== "analytics"}><Scorecard balls={balls} match={m} overview={overview}/></div>
      <div className="assistant-panel" hidden={!overview && view !== "ask"}><Ask chasing={!!pursuit}/></div>
      {session?.user.role === "ADMIN" && <div className="admin-panel" hidden={!overview}><Controls token={session.token}/></div>}
      <Predictions key={session?.user.id ?? "guest"} match={m} session={session} sync={sync} status={status}
        showPicks={overview || view === "predictions"} showLeaderboard={showChat || view === "predictions"}>
        <div className="fan-zone-chat" hidden={!showChat}><Chat session={session} status={status} {...chat}
          visible={showChat}/></div>
      </Predictions>
    </div>
    <footer className="match-footer">{m.previousResult && <span>Previous match · {m.previousResult}</span>}<span>Demo match · Cycle {m.cycle}</span></footer>
  </div>;
}

function CompactScore({ match }: { match: Match }) {
  return <section className="compact-score" aria-label="Live scoreboard" aria-live="polite" aria-atomic="true">
    <span className="compact-team">{match.battingTeam} <small>Batting</small></span>
    <strong>{match.runs}<span>/{match.wickets}</span></strong>
    <span className="compact-team">{match.bowlingTeam} <small>Bowling</small></span>
    <p>Innings {match.currentInnings} · {match.overs} overs · RR {match.runRate.toFixed(2)}
      {match.result ? ` · ${match.result}` : match.targetRuns !== null ? ` · Target ${match.targetRuns}` : ""}</p>
  </section>;
}

function Timeline({ balls, freshSeq }: { balls: Snapshot["balls"]; freshSeq?: number }) {
  const [commentary, setCommentary] = useState(true);
  return <section className="timeline" aria-label="Match coverage">
    <div className="panel-switch" role="group" aria-label="Coverage view">
      <button aria-pressed={commentary} onClick={() => setCommentary(true)}>Live Commentary</button>
      <button aria-pressed={!commentary} onClick={() => setCommentary(false)}>Over Timeline</button>
    </div>
    <div className="timeline-feed" tabIndex={0} aria-label="Recent deliveries">
        {!balls.length && <p>Waiting for play to begin.</p>}
        <ol>{balls.slice().reverse().map((b, index, reversed) => <li key={b.seq} data-tone={ballTone(b)} data-fresh={b.seq === freshSeq || undefined}>
          {(reversed[index - 1]?.over !== b.over || reversed[index - 1]?.innings !== b.innings) &&
            <div className="over-marker">Innings {b.innings} &middot; Over {b.over ?? Number(b.overLabel.split(".")[0]) + 1}</div>}
          <span>{b.overLabel}</span><Indicator ball={b}/>
          <div><b>{b.bowlerName} to {b.batterName}</b>{(!commentary || !b.commentary) && <p>{describe(b)}</p>}</div>
          <strong>{b.inningsRuns}/{b.inningsWickets}</strong>
          {commentary && <div className="call" data-source={b.commentarySource}>
            {b.commentary ? <><small>{b.commentarySource==="ai"?"AI commentary":"Template fallback"}</small>{b.commentary}</>
              : <small>Commentary pending...</small>}
          </div>}
        </li>)}</ol>
    </div>
  </section>;
}

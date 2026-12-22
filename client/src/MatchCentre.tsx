import { useEffect, useState } from "react";
import { base, type Session } from "./auth";
import { chase, describe, label, type Ball, type Match } from "./cricket";
import "./match.css";

const endpoint = base + "/api/matches";
const initials = (team: string) => team.split(/\s+/).map(word => word[0]).join("").toUpperCase();

async function read(path: string, signal: AbortSignal) {
  const response = await fetch(endpoint + path, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]), cache: "no-store",
  });
  if (!response.ok) throw new Error();
  return response.json();
}

// Temporary Phase 3 polling. Phase 4 will stream events from the same cursor.
function useDemo() {
  const [data, setData] = useState<{ match: Match; balls: Ball[] }>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    let cursor = 0;
    let recent: Ball[] = [];

    async function poll() {
      const { signal } = controller;
      try {
        const { matches }: { matches: Match[] } = await read("", signal);
        const match = matches.find(m => m.id === "demo");
        if (!match) {
          setError("No demo match available. Checking again…");
          return;
        }
        if (match.lastSeq > cursor) {
          const since = Math.max(cursor, match.lastSeq - 30);
          const { balls }: { balls: Ball[] } = await read("/demo/balls?since=" + since, signal);
          // A delivery can commit between these requests. Defer it to the next snapshot.
          recent = recent.concat(balls.filter(b => b.seq <= match.lastSeq)).slice(-30);
          if (recent.at(-1)?.seq !== match.lastSeq) throw new Error();
          cursor = match.lastSeq;
        }
        if (signal.aborted) return;

        setData({ match, balls: recent.filter(b => b.cycle === match.cycle) });
        setError("");
      } catch {
        if (!signal.aborted) setError("Score unavailable. Retrying…");
      } finally {
        if (!signal.aborted) timer = window.setTimeout(poll, 1000);
      }
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, []);
  return { data, error };
}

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

function Indicator({ ball }: { ball: Ball }) {
  return <b className="marker" data-value={label(ball)}>{label(ball)}</b>;
}

export default function MatchCentre({ session }: { session: Session | null }) {
  const { data, error } = useDemo();
  if (!data) return <div className="centre" role="status">{error || "Loading match centre…"}</div>;
  const { match: m, balls } = data;
  const pursuit = chase(m);
  const recent = balls.filter(b => b.innings === m.currentInnings).slice(-6);
  return <div className="centre">
    <div className="mast">
      <h1>{m.title}</h1>
      <span role="status">{error || (m.result ? "Full time" : "● Live")}</span>
    </div>
    <div className="scoreboard">
      <div className="score-top">Demo {m.cycle}　/　Innings {m.currentInnings}　/　{m.maxOversPerInnings} overs</div>
      <div className="teams">
        <div><strong>{initials(m.battingTeam)}</strong>{m.battingTeam}</div>
        <span>vs</span>
        <div><strong>{initials(m.bowlingTeam)}</strong>{m.bowlingTeam}</div>
      </div>
      <div className="scoreline" aria-live="polite" aria-atomic="true">
        <div className="score">{m.runs}<span>/{m.wickets}</span></div>
        <div>Overs<b>{m.overs}</b></div>
        <div>Run rate<b>{m.runRate.toFixed(2)}</b></div>
        {m.targetRuns !== null && <div>Target<b>{m.targetRuns}</b></div>}
      </div>
      {m.result ? <p className="verdict">{m.result}</p> : pursuit ?
        <p className="verdict">Need {pursuit.need} from {pursuit.left} balls · Required rate {pursuit.rate}</p> :
        <p className="verdict">{m.battingTeam} batting first</p>}
    </div>
    {m.previousResult && !m.result && <p className="previous">Previous result · {m.previousResult}</p>}
    <div className="columns">
      <div className="lineup">
        <h2>Last six deliveries</h2>
        <div className="recent">{recent.length ? recent.map(ball => <Indicator key={ball.seq} ball={ball}/>) : "Awaiting the first delivery"}</div>
        {!m.result && <dl>
          <dt>On strike</dt><dd>{m.striker} *</dd>
          <dt>Non-striker</dt><dd>{m.nonStriker}</dd>
          <dt>Bowling</dt><dd>{m.bowler}</dd>
        </dl>}
        {session?.user.role === "ADMIN" && <Controls token={session.token}/>}
      </div>
      <div className="timeline">
        <h2>Ball by ball</h2>
        {!balls.length && <p>Waiting for play to begin.</p>}
        <ol>{balls.slice().reverse().map(b => <li key={b.seq}>
          <span>{b.overLabel}</span><Indicator ball={b}/>
          <div><b>{describe(b)}</b><p>{b.bowlerName} to {b.batterName} · Inn {b.innings}</p></div>
          <strong>{b.inningsRuns}/{b.inningsWickets}</strong>
        </li>)}</ol>
      </div>
    </div>
  </div>;
}

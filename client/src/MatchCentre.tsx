import { useEffect, useState } from "react";
import { base, type Session } from "./auth";
import { chase, describe, label, type Ball } from "./cricket";
import { followDemo, type Snapshot, type Status, type Standing } from "./stream";
import Ask from "./Ask";
import Chat, { useChat } from "./Chat";
import Predictions from "./Predictions";
import "./match.css";

const endpoint = base + "/api/matches";
const initials = (team: string) => team.split(/\s+/).map(word => word[0]).join("").toUpperCase();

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
  const [data, setData] = useState<Snapshot>();
  const [status, setStatus] = useState<Status>("Connecting");
  const [sync, setSync] = useState<{ rows?: Standing[] }>({});
  const chat = useChat(status);
  useEffect(() => followDemo(setData, setStatus, rows => setSync({ rows }), chat.merge), [chat.merge]);
  if (!data) return <div className="centre" role="status">{status} · {status === "Connecting" ? "Loading match centre…" : "Score unavailable"}</div>;
  const { match: m, balls } = data;
  const pursuit = chase(m);
  const recent = balls.filter(b => b.innings === m.currentInnings).slice(-6);
  return <div className="centre">
    <div className="mast">
      <h1>{m.title}</h1>
      <span role="status" aria-atomic="true" data-status={status}>
        <span aria-hidden="true">● </span>{status}{status !== "Live" && " · #" + m.lastSeq}
      </span>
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
        <Ask chasing={!!pursuit}/>
        <Chat key={"chat-" + (session?.user.id ?? "guest")} session={session} status={status} {...chat}/>
        <Predictions key={session?.user.id ?? "guest"} match={m} session={session} sync={sync} status={status}/>
      </div>
      <div className="timeline">
        <h2>Ball by ball</h2>
        {!balls.length && <p>Waiting for play to begin.</p>}
        <ol>{balls.slice().reverse().map(b => <li key={b.seq}>
          <span>{b.overLabel}</span><Indicator ball={b}/>
          <div><b>{describe(b)}</b><p>{b.bowlerName} to {b.batterName} · Inn {b.innings}</p></div>
          <strong>{b.inningsRuns}/{b.inningsWickets}</strong>
          <div className="call" data-source={b.commentarySource}>
            {b.commentary ? <><small>{b.commentarySource==="ai"?"AI":"Fallback"}</small>{b.commentary}</>
              : <small>Commentary pending...</small>}
          </div>
        </li>)}</ol>
      </div>
    </div>
  </div>;
}

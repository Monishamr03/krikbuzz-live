import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { base, type Session } from "./auth";
import { chase, describe, type Match } from "./cricket";
import { followDemo, type InningsSummaryData, type Snapshot, type Status, type Standing } from "./stream";
import Ask from "./Ask";
import Chat, { useChat } from "./Chat";
import Predictions from "./Predictions";
import Arena, { ballTone, Indicator } from "./Arena";
import Scorecard from "./Scorecard";
import InningsSummary from "./InningsSummary";
import PushAlerts from "./PushAlerts";
import { formatSyncTime, loadOfflineSnapshot, saveOfflineSnapshot } from "./offline";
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

const Controls = memo(function Controls({ token }: { token: string }) {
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
});

export default function MatchCentre({ view, session, onStatus }: {
  view: View; session: Session | null; onStatus: (value: Status) => void;
}) {
  const [data, setData] = useState<Snapshot>();
  const [syncedAt, setSyncedAt] = useState<string>();
  const [isCachedFallback, setIsCachedFallback] = useState(false);
  const [status, setStatus] = useState<Status>("Connecting");
  const [sync, setSync] = useState<{ rows?: Standing[] }>({});
  const [liveSummary, setLiveSummary] = useState<InningsSummaryData>();
  const [retryKey, setRetryKey] = useState(0);
  const chat = useChat(status);
  const lastLiveSeq = useRef<number | undefined>(undefined);
  const [highlightSeq, setHighlightSeq] = useState<number>();
  const overview = view === "match";
  const liveSeq = status === "Live" ? data?.liveSeq : undefined;
  useLayoutEffect(() => {
    setHighlightSeq(lastLiveSeq.current === liveSeq ? undefined : liveSeq);
    lastLiveSeq.current = liveSeq;
  }, [view, liveSeq]);
  useEffect(() => {
    const cached = loadOfflineSnapshot();
    if (cached && !navigator.onLine) {
      setData({ match: cached.match, balls: cached.balls });
      setSyncedAt(cached.syncedAt);
      setIsCachedFallback(true);
    }
    return followDemo(
      (snapshot) => {
        setData(snapshot);
        setIsCachedFallback(false);
        const now = new Date();
        setSyncedAt(now.toISOString());
        saveOfflineSnapshot(snapshot, now);
      },
      (value) => {
        setStatus(value);
        onStatus(value);
        if (value === "Offline") {
          const fallback = loadOfflineSnapshot();
          if (fallback) {
            setData((prev) => prev ?? { match: fallback.match, balls: fallback.balls });
            setSyncedAt((prev) => prev ?? fallback.syncedAt);
            setIsCachedFallback(true);
          }
        }
      },
      rows => setSync({ rows }),
      chat.merge,
      setLiveSummary,
    );
  }, [chat.merge, onStatus, retryKey]);
  if (!data) return <div className="centre initial-state" role={status === "Connecting" ? "status" : "alert"}>
    <p>{status === "Connecting" ? "Loading match centre…"
      : status === "Offline" ? "You are offline. Check your connection to load the live match."
      : "Score feed unavailable right now. Reconnecting automatically…"}</p>
    {status !== "Connecting" && <button className="retry-btn" onClick={() => setRetryKey(n => n + 1)}>Retry now</button>}
  </div>;
  const { match: m, balls } = data;
  const pursuit = chase(m);
  const showChat = overview || view === "fan-zone";
  const offline = status === "Offline" || isCachedFallback;
  return <div className="centre" data-view={view} data-offline={offline || undefined}>
    {offline && <div className="offline-banner" role="status">
      <strong>Offline — Cached Scorecard</strong>
      <span>
        Showing last synchronized snapshot{syncedAt ? ` from ${formatSyncTime(syncedAt)}` : ""} (Cycle {m.cycle}, #{m.lastSeq}).
        Live updates, predictions, chat, and Ask resume automatically when online.
      </span>
    </div>}
    {overview ? <Arena match={m} balls={balls} status={status} liveSeq={highlightSeq}/>
      : <CompactScore match={m} status={status}/>}
    {!overview && <h1 className="view-heading">{matchViews.find(tab => tab.id === view)?.label}</h1>}
    <div className="view-content">
      <div className="coverage-panel" hidden={!overview && view !== "commentary"}><Timeline balls={balls} freshSeq={highlightSeq}/></div>
      <div className="analytics-panel" hidden={!overview && view !== "analytics"}>
        <Scorecard balls={balls} match={m} overview={overview}/>
        <InningsSummary matchId={m.id} cycle={m.cycle} liveSummary={liveSummary}/>
      </div>
      <div className="assistant-panel" hidden={!overview && view !== "ask"}>
        <fieldset className="offline-guard" disabled={offline} style={{ border: 0, margin: 0, padding: 0, display: "contents" }}>
          <Ask chasing={!!pursuit} offline={offline}/>
        </fieldset>
      </div>
      {session?.user.role === "ADMIN" && <div className="admin-panel" hidden={!overview}>
        <fieldset className="offline-guard" disabled={offline} style={{ border: 0, margin: 0, padding: 0, display: "contents" }}>
          <Controls token={session.token}/>
        </fieldset>
      </div>}
      <fieldset className="offline-guard" disabled={offline} style={{ border: 0, margin: 0, padding: 0, display: "contents" }}>
        <Predictions key={session?.user.id ?? "guest"} match={m} session={session} sync={sync} status={status}
          showPicks={overview || view === "predictions"} showLeaderboard={showChat || view === "predictions"}>
          <div className="fan-zone-chat" hidden={!showChat}><Chat session={session} status={status} {...chat}
            visible={showChat}/></div>
        </Predictions>
      </fieldset>
    </div>
    <footer className="match-footer">
      <PushAlerts matchId={m.id} session={session}/>
      {m.previousResult && <span>Previous match · {m.previousResult}</span>}
      <span>Demo match · Cycle {m.cycle} · Last delivery #{m.lastSeq}</span>
    </footer>
  </div>;
}

export function CompactScore({ match, status }: { match: Match; status: Status }) {
  return <section className="compact-score" aria-label="Match scoreboard">
    <span className="compact-team">{match.battingTeam} <small>Batting</small></span>
    <strong>{match.runs}<span>/{match.wickets}</span></strong>
    <span className="compact-team">{match.bowlingTeam} <small>Bowling</small></span>
    <p>Innings {match.currentInnings} · {match.overs} overs · RR {match.runRate.toFixed(2)}
      {match.result ? ` · ${match.result}` : match.targetRuns !== null ? ` · Target ${match.targetRuns}` : ""}
      {" · "}<span className="compact-status" data-status={status}>{status === "Live" ? `Live · #${match.lastSeq}` : `${status} · Last #${match.lastSeq}`}</span></p>
  </section>;
}

const Timeline = memo(function Timeline({ balls, freshSeq }: { balls: Snapshot["balls"]; freshSeq?: number }) {
  const [commentary, setCommentary] = useState(true);
  const reversed = useMemo(() => balls.slice().reverse(), [balls]);
  return <section className="timeline" aria-labelledby="timeline-heading">
    <h2 id="timeline-heading" className="sr-only">Match coverage</h2>
    <div className="panel-switch" role="group" aria-label="Coverage view">
      <button aria-pressed={commentary} onClick={() => setCommentary(true)}>Live Commentary</button>
      <button aria-pressed={!commentary} onClick={() => setCommentary(false)}>Over Timeline</button>
    </div>
    <div className="timeline-feed" tabIndex={0} aria-label="Recent deliveries">
        {!reversed.length && <p>Waiting for play to begin.</p>}
        <ol>{reversed.map((b, index) => <li key={b.seq} data-tone={ballTone(b)} data-fresh={b.seq === freshSeq || undefined}>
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
});

import { useEffect, useState, type ReactNode } from "react";
import { base, type Session } from "./auth";
import type { Match } from "./cricket";
import type { Standing, Status } from "./stream";

const endpoint = base + "/api/matches/demo";
const buckets = ["0-5", "6-10", "11+"] as const;
type Pick = {
  cycle: number; innings: number; over: number; bucket: string;
  status: "OPEN" | "SCORED"; pointsAwarded: number | null; actualRuns: number | null; unscored: boolean;
};
type Props = {
  match: Match; session: Session | null; status: Status; sync: { rows?: Standing[] }; children?: ReactNode;
  showPicks?: boolean; showLeaderboard?: boolean;
};

export function windowState(m: Match, picks: Pick[]) {
  const current = picks.filter(p => p.cycle === m.cycle);
  return {
    submitted: current.find(p => p.innings === m.currentInnings && p.over === m.nextOpenOver),
    locked: current.find(p => p.status === "OPEN" && !p.unscored && !m.result &&
      p.innings === m.currentInnings && p.over === m.currentOver && p.over !== m.nextOpenOver),
    result: current.find(p => p.status === "SCORED"),
    incomplete: current.some(p => p.unscored),
  };
}

async function read(path: string, signal: AbortSignal, token?: string) {
  const response = await fetch(endpoint + path, {
    headers: token ? { Authorization: "Bearer " + token } : {},
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]), cache: "no-store",
  });
  if (!response.ok) throw new Error();
  return response.json();
}

export default function Predictions({match: m, session, status, sync, children, showPicks = true, showLeaderboard = true}: Props) {
  const token = session?.user.role === "FAN" ? session.token : undefined;
  const [rows, setRows] = useState<Standing[]>();
  const [picks, setPicks] = useState<Pick[]>([]);
  const [loading, setLoading] = useState(true);
  const [boardError, setBoardError] = useState(false);
  const [pickError, setPickError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [choice, setChoice] = useState({ key: "", value: "" });
  const key = [m.cycle, m.currentInnings, m.nextOpenOver].join("/");
  const { submitted, locked, result, incomplete } = windowState(m, picks);
  const selection = submitted?.bucket ?? (choice.key === key ? choice.value : "");
  const live = status === "Live";

  useEffect(() => {
    if (!live) return;
    const controller = new AbortController();
    const { signal } = controller;
    setBoardError(false);
    if (sync.rows) setRows(sync.rows);
    else read("/leaderboard", signal)
      .then(data => { if (!signal.aborted) setRows(data.leaderboard); })
      .catch(() => { if (!signal.aborted) setBoardError(true); });
    return () => controller.abort();
  }, [sync, live, retry]);

  useEffect(() => {
    if (!live || !token) return;
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setPickError(false);
    read("/predictions/me", signal, token)
      .then(data => { if (!signal.aborted) setPicks(data.predictions); })
      .catch(() => { if (!signal.aborted) setPickError(true); })
      .finally(() => { if (!signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [sync, live, token, retry, m.cycle, m.currentInnings, m.result]);

  useEffect(() => setNotice(""), [key]);
  const disabled = !live || !token || !m.nextOpenOver || !!submitted || busy || loading || pickError;
  async function submit() {
    if (disabled || !selection) return;
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch(endpoint + "/predictions", {
        method: "POST", signal: AbortSignal.timeout(10000),
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json",
          "X-Match-Cycle": String(m.cycle) },
        body: JSON.stringify({ innings: m.currentInnings, over: m.nextOpenOver, bucket: selection }),
      });
      const data = await response.json();
      if (!response.ok) setNotice(data.error || "Prediction unavailable.");
      else {
        setPicks(old => [data.prediction, ...old]);
        setNotice(`Prediction submitted for Over ${m.nextOpenOver} (${selection} runs).`);
      }
    } catch { setNotice("No confirmation. Checking your prediction…"); }
    finally { setBusy(false); setRetry(n => n+1); }
  }

  const rank = rows?.find(row => row.userId === session?.user.id)?.rank;
  return <>
    <section className="fan-play" hidden={!showPicks}>
    <h2>Predict the Next Over</h2>
    <p>{m.nextOpenOver ? "Innings " + m.currentInnings + " · Over " + m.nextOpenOver :
      "Predictions locked · " + (m.result ? "Full time" : "Final over")}</p>
    <fieldset disabled={disabled} className="run-picks">
      <legend className="sr-only">Total runs including extras</legend>
      {buckets.map(bucket => <label key={bucket}>
        <input type="radio" name="runs" value={bucket} checked={selection === bucket}
          onChange={() => setChoice({key, value: bucket})}/>
        <span>{bucket.replace("-", "\u2013")}<small>runs</small></span>
      </label>)}
    </fieldset>
    {!session ? <a href="#login">Log in to predict →</a> : !token ? <p>Fan accounts can predict.</p> :
      <button className="pick-submit" disabled={disabled || !selection} onClick={submit}>
        {busy ? "Submitting…" : submitted ? "Submitted · " + submitted.bucket + " runs" :
          !live ? status : loading ? "Checking picks…" : !m.nextOpenOver ? "Locked" : "Submit prediction"}
      </button>}
    <p className="pick-rule">Exact +10 · Adjacent +3 · Extras count</p>
    <div role="status">
      {locked && <p>Over {locked.over} locked · You picked {locked.bucket} runs</p>}
      {result && <p className="pick-result">Inn {result.innings} · Over {result.over} · {result.actualRuns} runs
        <br/>Your pick {result.bucket} · <b>+{result.pointsAwarded} pts</b></p>}
      {incomplete && <p>Unfinished or unplayed overs earn no points.</p>}
      {notice && <p>{notice}</p>}
    </div>
    {pickError && <p role="alert">Couldn’t load your picks. <button onClick={() => setRetry(n=>n+1)}>Retry</button></p>}
    </section>
    <div className="fan-column" hidden={!showLeaderboard}>
    {children}
    <section className="leaderboard" id="leaderboard" tabIndex={0} aria-label="Live leaderboard">
    <h2>Live Leaderboard</h2>
    {rank !== undefined && <p className="your-rank">Your rank &middot; #{rank}</p>}
    {boardError && <p role="alert">Standings unavailable. <button onClick={() => setRetry(n=>n+1)}>Retry</button></p>}
    {!rows ? !boardError && <p role="status">{live ? "Loading standings…" : status}</p> :
      !rows.length ? <p>Standings appear after the first scored prediction.</p> :
      <table aria-label="Fan standings across all cycles">
        <thead><tr><th>Rank</th><th>Fan</th><th>Exact</th><th>Pts</th></tr></thead>
        <tbody>{rows.map(row => {
          const me = session?.user.id === row.userId;
          return <tr key={row.userId} aria-current={me || undefined}>
            <td>{row.rank}</td><th scope="row">{row.name}{me && " (you)"}</th>
            <td>{row.exactHits}/{row.scoredCount}</td><td>{row.points}</td>
          </tr>;
        })}</tbody>
      </table>}
    </section>
    </div>
  </>;
}

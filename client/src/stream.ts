import { base } from "./auth";
import type { Match, Ball } from "./cricket";

export type Message = {
  id: string; matchId: string; userId: string; userName: string; text: string; createdAt: string;
};
export type SummaryHighlight = {
  category: "batting" | "bowling" | "over" | "team" | "boundaries";
  title: string;
  detail: string;
};
export type InningsSummaryData = {
  type: "summary";
  matchId: string;
  cycle: number;
  innings: number;
  source: "pending" | "ai" | "fallback";
  headline: string;
  highlights: [SummaryHighlight, SummaryHighlight, SummaryHighlight];
  asOfSeq: number;
  updatedAt: string;
};
export type Snapshot = { match: Match; balls: Ball[]; liveSeq?: number };
export type Status = "Connecting" | "Live" | "Reconnecting" | "Offline";

async function initial(signal: AbortSignal): Promise<Snapshot> {
  async function read(path: string) {
    const response = await fetch(base + "/api/matches" + path, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]), cache: "no-store",
    });
    if (!response.ok) throw new Error();
    return response.json();
  }
  const { matches }: { matches: Match[] } = await read("");
  const match = matches.find(m => m.id === "demo");
  if (!match) throw new Error();
  if (!match.lastSeq) return { match, balls: [] };
  // Budget for both innings and extras. Only widen when the snapshot still
  // starts inside the active cycle, which can happen with many extras.
  let span = Math.max(30, (match.maxOversPerInnings || 0) * 12 + 12);
  while (true) {
    const since = Math.max(0, match.lastSeq - span);
    const { balls }: { balls: Ball[] } = await read("/demo/balls?since=" + since);
    // Anything newer belongs to the WebSocket replay, even if HTTP already saw it.
    const recent = balls.filter(b => b.seq <= match.lastSeq);
    if (recent.length !== match.lastSeq - since || recent.some((b,i) => b.seq !== since+i+1)) throw new Error();
    if (since === 0 || recent[0]?.cycle !== match.cycle) {
      return { match, balls: recent.filter(b => b.cycle === match.cycle) };
    }
    span *= 2;
  }
}

export type Standing = {
  userId: string; rank: number; name: string; points: number; scoredCount: number;
  exactHits: number; accuracy: number;
};
export function followDemo(update: (data: Snapshot) => void, status: (value: Status) => void,
  refresh?: (rows?: Standing[]) => void, chat?: (message: Message) => void,
  summary?: (item: InningsSummaryData) => void) {
  let data: Snapshot | undefined;
  let failures = 0;
  let timer: number | undefined;
  let commentaryTimer: number | undefined;
  let reconciling = false;
  let controller: AbortController | undefined;
  let socket: WebSocket | undefined;

  function merge(seq:number,text:string,source:Ball["commentarySource"]) {
    if (!data || typeof text!=="string" || !text || (source!=="ai" && source!=="fallback")) return;
    const ball = data.balls.find(b=>b.seq===seq);
    if (!ball || ball.commentary) return;
    data = {...data,balls:data.balls.map(b=>b===ball ? {...b,commentary:text,commentarySource:source} : b)};
    update(data);
  }
  // A delivery cursor cannot detect commentary committed while disconnected.
  // Once subscribed refresh only missing annotations, never replace the score.
  async function reconcile(signal:AbortSignal, attempt = 0) {
    if (reconciling || signal.aborted) return;
    const first = data?.balls.find(b=>b.commentarySource==="pending");
    if (!first) return;
    reconciling = true;
    try {
      const response = await fetch(base+"/api/matches/demo/balls?since="+(first.seq-1),{
        signal:AbortSignal.any([signal,AbortSignal.timeout(8000)]),cache:"no-store",
      });
      if (!response.ok) throw Error();
      const {balls}:{balls:Ball[]} = await response.json();
      if (!signal.aborted) for (const b of balls) if (b.commentary) merge(b.seq,b.commentary,b.commentarySource);
    } catch {
      if (!signal.aborted && attempt < 5) {
        commentaryTimer = window.setTimeout(() => void reconcile(signal, attempt + 1), Math.min(15000, 1000 * 2 ** attempt));
      }
    } finally {
      if (!signal.aborted) reconciling = false;
    }
  }
  function cancel() {
    window.clearTimeout(timer);
    window.clearTimeout(commentaryTimer);
    reconciling = false;
    controller?.abort();
    socket?.close();
    socket = undefined;
  }
  function retry() {
    cancel();
    if (!navigator.onLine) return status("Offline");
    status("Reconnecting");
    const delay = Math.min(15000, 500 * 2 ** Math.min(failures++, 5));
    timer = window.setTimeout(connect, delay * (0.5 + Math.random() * 0.5));
  }
  async function connect() {
    cancel();
    if (data?.liveSeq !== undefined) {
      data = { match: data.match, balls: data.balls };
      update(data);
    }
    if (!navigator.onLine) return status("Offline");
    status(data || failures ? "Reconnecting" : "Connecting");
    controller = new AbortController();
    const { signal } = controller;
    try {
      if (!data) {
        const snapshot = await initial(signal);
        if (signal.aborted) return;
        data = snapshot;
        update(data);
      }
      const url = new URL(base + "/ws", window.location.href);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      url.search = "?matchId=demo&since=" + data.match.lastSeq;
      const ws = socket = new WebSocket(url);
      let ready = false;
      // A broken network may leave a browser socket half-open.
      function watchdog() {
        window.clearTimeout(timer);
        timer = window.setTimeout(retry, 15000);
      }
      watchdog();
      ws.onclose = ws.onerror = () => { if (!signal.aborted) retry(); };
      ws.onmessage = ({ data: raw }) => {
        if (signal.aborted || !data) return;
        try {
          const event = JSON.parse(raw);
          if (event.matchId !== "demo") return retry();
          const old = data.match;
          if (event.type === "match_state" && event.event === "ready") {
            if (event.lastSeq !== old.lastSeq) return retry();
            failures = 0;
            ready = true;
            status("Live");
            refresh?.();
            window.clearTimeout(commentaryTimer);
            void reconcile(signal);
            watchdog();
            return;
          }
          if (event.type === "commentary") {
            merge(event.seq,event.text,event.source);
            return;
          }
          if (event.type === "summary") {
            if (Array.isArray(event.highlights) && event.highlights.length === 3) summary?.(event as InningsSummaryData);
            return;
          }
          if (event.type === "chat") {
            if (event.message?.matchId === "demo") chat?.(event.message);
            return;
          }
          if (event.type === "leaderboard") {
            if (event.asOfSeq === old.lastSeq && Array.isArray(event.leaderboard)) refresh?.(event.leaderboard);
            return;
          }
          if (event.type !== "ball") return;
          const { match, seq, type, matchId, ...ball } = event;
          if (!Number.isInteger(seq)) return retry();
          if (seq <= old.lastSeq) return;
          if (seq !== old.lastSeq + 1 || match?.lastSeq !== seq || match.id !== "demo" ||
              match.cycle !== ball.cycle || !Number.isFinite(match.runRate)) return retry();
          match.previousResult = old.cycle === match.cycle ? old.previousResult : old.result;
          const recent = old.cycle === match.cycle ? data.balls : [];
          data = { match, balls: [...recent, { ...ball, seq }], ...(ready && { liveSeq: seq }) };
          update(data);
          watchdog();
        } catch { retry(); }
      };
    } catch { if (!signal.aborted) retry(); }
  }
  window.addEventListener("online", connect);
  window.addEventListener("offline", retry);
  void connect();
  return () => {
    cancel();
    window.removeEventListener("online", connect);
    window.removeEventListener("offline", retry);
  };
}

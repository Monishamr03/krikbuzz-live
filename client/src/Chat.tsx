import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { base, type Session } from "./auth";
import type { Message, Status } from "./stream";

const url = base + "/api/matches/demo/chat";
export function mergeRecent(current: Message[], incoming: Message[]) {
  const unique = new Map([...current, ...incoming].map(m => [m.id, m]));
  return [...unique.values()].sort((a,b) =>
    a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)).slice(-50);
}

export function useChat(status: Status) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [history, setHistory] = useState<"loading" | "ready" | "error">("loading");
  const [attempt, setAttempt] = useState(0);
  const merge = useCallback((...items: Message[]) => {
    setMessages(old => mergeRecent(old, items));
  }, []);
  useEffect(() => {
    if (status !== "Live") return;
    const controller = new AbortController();
    const { signal } = controller;
    setHistory("loading");
    async function recover() {
      try {
        const response = await fetch(url + "?limit=50", {
          signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]), cache: "no-store",
        });
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (signal.aborted) return;
        merge(...data.messages);
        setHistory("ready");
      } catch { if (!signal.aborted) setHistory("error"); }
    }
    void recover();
    return () => controller.abort();
  }, [status, attempt, merge]);
  const retry = useCallback(() => setAttempt(n => n + 1), []);
  return useMemo(() => ({ messages, merge, history, retry }), [messages, merge, history, retry]);
}

export async function sendChat(token: string, text: string): Promise<Message> {
  const response = await fetch(url, {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ text: text.trim() }), signal: AbortSignal.timeout(10000),
  }).catch(() => null);
  if (response?.status === 429) {
    throw new Error("Slow down. Try again in " + (response.headers.get("Retry-After") || 10) + " seconds.");
  }
  if (response?.status === 401) throw new Error("Please log in again.");
  const data = await response?.json().catch(() => null);
  if (response?.ok && data?.message) return data.message;
  if (response && [400,422,503].includes(response.status) && data?.error)
    throw new Error(data.reason || data.error);
  throw new Error("No confirmation. Check chat before retrying.");
}

type Props = ReturnType<typeof useChat> & { session: Session | null; status: Status; visible?: boolean };
const Chat = memo(function Chat({ messages, merge, history, retry, session, status, visible = true }: Props) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState("");
  const log = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  useLayoutEffect(() => {
    if (visible && pinned.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [messages, visible]);

  const live = status === "Live";
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!session || !live || sending || !draft.trim()) return;
    setSending(true);
    setNotice("");
    try {
      merge(await sendChat(session.token, draft));
      setDraft("");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not send.");
    } finally { setSending(false); }
  }
  return <section className="fan-chat" aria-labelledby="chat-title">
    <h2 id="chat-title">Live Fan Chat <span>{status}</span></h2>
    <div ref={log} role="log" aria-label="Recent messages" tabIndex={0} onScroll={({currentTarget: el}) => {
      pinned.current = el.scrollHeight - el.clientHeight - el.scrollTop < 48;
    }}>
      {messages.map(m => <article key={m.id}>
        <span className="avatar" aria-hidden="true">{m.userName.trim().slice(0, 1).toUpperCase()}</span>
        <bdi>{m.userName}</bdi>
        <time dateTime={m.createdAt}>{new Date(m.createdAt).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"})}</time>
        <p dir="auto">{m.text}</p>
      </article>)}
      {!messages.length && history === "ready" && <p>No messages yet. Start the conversation.</p>}
    </div>
    {live && history === "loading" && <p role="status">Loading recent chat…</p>}
    {live && history === "error" && <p role="alert">History unavailable. <button onClick={retry}>Retry</button></p>}
    {session ? <form onSubmit={submit}>
      <label htmlFor="fan-message">Message <span>{draft.length}/280</span></label>
      <div><input id="fan-message" placeholder="Talk about the match" autoComplete="off"
        maxLength={280} value={draft} readOnly={sending} onChange={e => setDraft(e.target.value)}/>
        <button disabled={!live || sending || !draft.trim()}>{sending ? "Sending…" : "Send"}</button>
      </div>
      <p role="status">{sending ? "Checking message…" : notice}</p>
    </form> : <p><a href="#login">Log in</a> to join the chat.</p>}
  </section>;
});
export default Chat;

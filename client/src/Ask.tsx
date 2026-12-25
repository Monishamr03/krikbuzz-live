import { memo, useEffect, useRef, useState } from "react";
import { base } from "./auth";

type Reply = {answer:string; grounded:boolean; source:string; asOfSeq:number; cycle:number};

const Ask = memo(function Ask({chasing}:{chasing:boolean}) {
  const [question,setQuestion] = useState("");
  const [reply,setReply] = useState<Reply>();
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(()=>()=>active.current?.abort(),[]);
  async function ask(text:string) {
    if (!text.trim() || busy) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setReply(undefined);
    setError("");
    setQuestion(text);
    try {
      const response = await fetch(base+"/api/matches/demo/ask",{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({question:text.trim()}),
        signal:AbortSignal.any([controller.signal,AbortSignal.timeout(9000)]),
      });
      if (response.status===429) return setError("Question limit reached. Try again in a minute.");
      if (!response.ok) throw Error();
      const data:Reply = await response.json();
      if (!data.answer) throw Error();
      setReply(data);
    } catch { if (!controller.signal.aborted) setError("Match answers are unavailable. Try again shortly."); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  const suggestions = [chasing?"Runs needed to win?":"Current run rate?","Leading batter?","Recent deliveries?"];
  return <section className="ask" aria-labelledby="ask-heading">
    <div className="command-heading"><h2 id="ask-heading"><span aria-hidden="true">✦ </span>AI Match Assistant</h2></div>
    <p className="assistant-intro">Match assistant &middot; Answers from recorded play</p>
    <div className="command-controls"><div className="suggestions">{suggestions.map(q=>
      <button key={q} disabled={busy} onClick={()=>void ask(q)}>{q}</button>)}</div>
    <form onSubmit={e=>{e.preventDefault();void ask(question);}}>
      <input aria-label="Question about this match" placeholder="How many sixes?" maxLength={240}
        value={question} disabled={busy} onChange={e=>setQuestion(e.target.value)}/>
      <button disabled={busy || !question.trim()}>Ask</button>
    </form></div>
    <div className="command-response" role="status" aria-atomic="true">
      {busy ? "Checking recorded deliveries…" : error || (reply && <>
        <p>{reply.answer}</p>
        <small>{!reply.grounded?"Unsupported question":reply.source==="ai"?"AI · verified facts":
          "Recorded facts · AI unavailable or not used"} · Demo {reply.cycle} · #{reply.asOfSeq}</small>
      </>)}
    </div>
  </section>;
});
export default Ask;

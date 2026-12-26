import { memo, useCallback, useEffect, useRef, useState } from "react";
import { base } from "./auth";

type Reply = {answer:string; grounded:boolean; source:string; asOfSeq:number; cycle:number};

export type VoiceState =
  | "ready"
  | "listening"
  | "processing"
  | "denied"
  | "unsupported"
  | "no-speech"
  | "error";

export interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  continuous: boolean;
  onstart: (() => void) | null;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

export function getSpeechRecognitionCtor(
  win: object | undefined = typeof window === "undefined" ? undefined : window,
): SpeechRecognitionCtor | null {
  if (!win) return null;
  const candidate = win as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return candidate.SpeechRecognition ?? candidate.webkitSpeechRecognition ?? null;
}

export function mapSpeechError(code: string): VoiceState {
  if (code === "not-allowed" || code === "service-not-allowed") return "denied";
  if (code === "no-speech") return "no-speech";
  return "error";
}

export const voiceStatusText: Record<VoiceState, string> = {
  ready: "",
  listening: "Listening… speak your match question.",
  processing: "Processing speech…",
  denied: "Microphone permission denied. You can still type your question.",
  unsupported: "Voice input is not supported in this browser. Type your question instead.",
  "no-speech": "No speech detected. Try again or type your question.",
  error: "Speech recognition failed. Try again or type your question.",
};

export function createVoiceController(
  ctor: SpeechRecognitionCtor,
  callbacks: {
    onState: (state: VoiceState) => void;
    onTranscript: (text: string) => void;
  },
) {
  let instance: SpeechRecognitionLike | null = null;

  function stop(abort = false) {
    const active = instance;
    instance = null;
    if (!active) return;
    try {
      if (abort) active.abort();
      else active.stop();
    } catch {
      // Ignore already-stopped recognition errors.
    }
  }

  function start(): boolean {
    // Prevent duplicate concurrent recognition sessions.
    if (instance) return false;
    let rec: SpeechRecognitionLike;
    try {
      rec = new ctor();
    } catch {
      callbacks.onState("error");
      return false;
    }
    rec.lang = "en-IN";
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.continuous = false;

    let gotResult = false;
    let hadError = false;

    rec.onstart = () => callbacks.onState("listening");
    rec.onresult = (event) => {
      const text = event.results?.[0]?.[0]?.transcript?.trim() ?? "";
      if (text) {
        gotResult = true;
        callbacks.onState("processing");
        callbacks.onTranscript(text.slice(0, 240));
      }
    };
    rec.onerror = (event) => {
      hadError = true;
      callbacks.onState(mapSpeechError(event.error));
    };
    rec.onend = () => {
      if (instance === rec) instance = null;
      if (!hadError) {
        callbacks.onState(gotResult ? "ready" : "no-speech");
      }
    };

    instance = rec;
    try {
      rec.start();
      return true;
    } catch {
      instance = null;
      callbacks.onState("error");
      return false;
    }
  }

  return { start, stop, isActive: () => instance !== null };
}

export function VoiceMicButton({
  state,
  disabled,
  onToggle,
}: {
  state: VoiceState;
  disabled: boolean;
  onToggle: () => void;
}) {
  const listening = state === "listening" || state === "processing";
  const unsupported = state === "unsupported";
  return (
    <button
      type="button"
      className="voice-btn"
      data-state={state}
      aria-label={listening ? "Stop voice input" : "Ask by voice"}
      aria-pressed={listening}
      title={unsupported ? "Voice input unsupported in this browser" : listening ? "Stop listening" : "Ask by voice"}
      disabled={disabled || unsupported}
      onClick={onToggle}
    >
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
        <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
        <line x1="12" y1="19" x2="12" y2="23" />
        <line x1="8" y1="23" x2="16" y2="23" />
      </svg>
    </button>
  );
}

const Ask = memo(function Ask({chasing, offline = false}:{chasing:boolean; offline?:boolean}) {
  const [question,setQuestion] = useState("");
  const [reply,setReply] = useState<Reply>();
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const [voiceState,setVoiceState] = useState<VoiceState>(() =>
    getSpeechRecognitionCtor() ? "ready" : "unsupported",
  );
  const active = useRef<AbortController | null>(null);
  const voiceRef = useRef<ReturnType<typeof createVoiceController> | null>(null);

  const stopVoice = useCallback((abort = true) => {
    voiceRef.current?.stop(abort);
  }, []);

  useEffect(() => {
    const ctor = getSpeechRecognitionCtor();
    if (!ctor) {
      setVoiceState("unsupported");
      return;
    }
    voiceRef.current = createVoiceController(ctor, {
      onState: setVoiceState,
      onTranscript: (text) => setQuestion(text),
    });
    const onStop = () => {
      voiceRef.current?.stop(true);
      setVoiceState("ready");
    };
    window.addEventListener("hashchange", onStop);
    window.addEventListener("offline", onStop);
    return () => {
      window.removeEventListener("hashchange", onStop);
      window.removeEventListener("offline", onStop);
      voiceRef.current?.stop(true);
      voiceRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (offline) stopVoice(true);
  }, [offline, stopVoice]);

  useEffect(() => () => {
    active.current?.abort();
    voiceRef.current?.stop(true);
  }, []);

  async function ask(text:string) {
    if (!text.trim() || busy || offline) return;
    stopVoice(true);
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

  function toggleVoice() {
    if (offline || busy || !voiceRef.current) return;
    if (voiceRef.current.isActive()) {
      voiceRef.current.stop(false);
      return;
    }
    setError("");
    voiceRef.current.start();
  }

  const statusMessage = offline
    ? "Voice and Ask are paused while offline."
    : voiceStatusText[voiceState];
  const suggestions = [chasing?"Runs needed to win?":"Current run rate?","Leading batter?","Recent deliveries?"];

  return <section className="ask" aria-labelledby="ask-heading">
    <div className="command-heading"><h2 id="ask-heading"><span aria-hidden="true">✦ </span>AI Match Assistant</h2></div>
    <p className="assistant-intro">Match assistant &middot; Answers from recorded play</p>
    <div className="command-controls"><div className="suggestions">{suggestions.map(q=>
      <button key={q} disabled={busy || offline} onClick={()=>void ask(q)}>{q}</button>)}</div>
    <form onSubmit={e=>{e.preventDefault();void ask(question);}}>
      <input aria-label="Question about this match" placeholder="How many sixes?" maxLength={240}
        value={question} disabled={busy || offline} onChange={e=>setQuestion(e.target.value)}/>
      <VoiceMicButton state={voiceState} disabled={busy || offline} onToggle={toggleVoice}/>
      <button disabled={busy || offline || !question.trim()}>Ask</button>
    </form>
    {statusMessage && <p className="voice-status" data-state={voiceState} role="status" aria-live="polite">{statusMessage}</p>}
    <p className="voice-note">Voice input may use your browser&rsquo;s online speech service. Audio is never stored by Krikbuzz.</p>
    </div>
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

import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import Ask, {
  createVoiceController,
  getSpeechRecognitionCtor,
  mapSpeechError,
  VoiceMicButton,
  type SpeechRecognitionLike,
} from "./Ask";

it("offers match-specific suggestions, a labelled guest question field, and voice disclosure", () => {
  const opening = renderToStaticMarkup(<Ask chasing={false} />);
  expect(opening).toContain("Current run rate?");
  expect(opening).toContain('aria-label="Question about this match"');
  expect(opening).toContain('role="status"');
  expect(opening).toContain('disabled=""');
  expect(opening).toContain("online speech service");
  expect(opening).toContain("Audio is never stored");
  const chase = renderToStaticMarkup(<Ask chasing />);
  expect(chase).toContain("Runs needed to win?");
});

it("detects SpeechRecognition and webkitSpeechRecognition and handles unsupported browsers", () => {
  const fakeCtor = function () {} as unknown as new () => SpeechRecognitionLike;
  expect(getSpeechRecognitionCtor({} as Window)).toBeNull();
  expect(getSpeechRecognitionCtor({ SpeechRecognition: fakeCtor } as unknown as Window)).toBe(fakeCtor);
  expect(getSpeechRecognitionCtor({ webkitSpeechRecognition: fakeCtor } as unknown as Window)).toBe(fakeCtor);
});

it("maps browser speech recognition error codes to clear UI states", () => {
  expect(mapSpeechError("not-allowed")).toBe("denied");
  expect(mapSpeechError("service-not-allowed")).toBe("denied");
  expect(mapSpeechError("no-speech")).toBe("no-speech");
  expect(mapSpeechError("network")).toBe("error");
  expect(mapSpeechError("audio-capture")).toBe("error");
});

it("handles transcript delivery, duplicate-session prevention, errors, and cancellation", () => {
  const instances: FakeRec[] = [];
  class FakeRec implements SpeechRecognitionLike {
    lang = "";
    interimResults = false;
    maxAlternatives = 1;
    continuous = false;
    onstart: (() => void) | null = null;
    onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null = null;
    onerror: ((event: { error: string }) => void) | null = null;
    onend: (() => void) | null = null;
    start = vi.fn(() => { this.onstart?.(); });
    stop = vi.fn(() => { this.onend?.(); });
    abort = vi.fn(() => { this.onend?.(); });
    constructor() { instances.push(this); }
  }

  const states: string[] = [];
  const transcripts: string[] = [];
  const controller = createVoiceController(FakeRec, {
    onState: (s) => states.push(s),
    onTranscript: (t) => transcripts.push(t),
  });

  // Start first session; second call while active must NOT start a duplicate session.
  expect(controller.start()).toBe(true);
  expect(controller.isActive()).toBe(true);
  expect(controller.start()).toBe(false);
  expect(instances).toHaveLength(1);

  // Simulate speech result + end
  instances[0]!.onresult?.({ results: [[{ transcript: "  Who is the leading batter?  " }]] });
  instances[0]!.onend?.();
  expect(transcripts).toEqual(["Who is the leading batter?"]);
  expect(states).toEqual(["listening", "processing", "ready"]);
  expect(controller.isActive()).toBe(false);

  // Start again and simulate permission denial
  expect(controller.start()).toBe(true);
  instances[1]!.onerror?.({ error: "not-allowed" });
  instances[1]!.onend?.();
  expect(states.at(-1)).toBe("denied");

  // Start again and abort (unmount/offline/navigation cancellation)
  expect(controller.start()).toBe(true);
  controller.stop(true);
  expect(instances[2]!.abort).toHaveBeenCalledTimes(1);
  expect(controller.isActive()).toBe(false);
});

it("renders accessible microphone button states and disables Ask/Voice while offline", () => {
  expect(renderToStaticMarkup(<VoiceMicButton state="ready" disabled={false} onToggle={() => {}} />))
    .toContain('aria-label="Ask by voice"');
  expect(renderToStaticMarkup(<VoiceMicButton state="listening" disabled={false} onToggle={() => {}} />))
    .toContain('aria-label="Stop voice input"');
  expect(renderToStaticMarkup(<VoiceMicButton state="unsupported" disabled={false} onToggle={() => {}} />))
    .toContain('disabled=""');

  const offlineHtml = renderToStaticMarkup(<Ask chasing={false} offline />);
  expect(offlineHtml).toContain("paused while offline");
});

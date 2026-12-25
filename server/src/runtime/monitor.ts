import { Prisma } from "@prisma/client";

export const deliveryDeadlineMs = 3000;
const logIntervalMs = 30_000;

export function safeError(error: unknown) {
  const errorClass =
    error instanceof Prisma.PrismaClientKnownRequestError ? "PrismaClientKnownRequestError" :
    error instanceof Prisma.PrismaClientInitializationError ? "PrismaClientInitializationError" :
    error instanceof Prisma.PrismaClientUnknownRequestError ? "PrismaClientUnknownRequestError" :
    error instanceof Prisma.PrismaClientRustPanicError ? "PrismaClientRustPanicError" :
    error instanceof Prisma.PrismaClientValidationError ? "PrismaClientValidationError" :
    error instanceof TypeError ? "TypeError" :
    error instanceof RangeError ? "RangeError" :
    error instanceof Error ? "Error" : "UnknownError";
  const code = error instanceof Prisma.PrismaClientInitializationError ? error.errorCode :
    error instanceof Error && "code" in error ? error.code : undefined;
  return { errorClass, code: typeof code === "string" && /^P\d{4}$/.test(code) ? code : undefined };
}

type Context = {
  stage: string;
  matchId?: string;
  seq?: number;
  durationMs?: number;
  transactionDurationMs?: number;
  consecutiveFailures?: number;
  publicationGapMs?: number;
  gapsOverDeadline?: number;
  errorClass?: string;
  code?: string;
};

const lastLog = new Map<string, number>();
export function diagnostic(event: string, context: Context, immediate = false) {
  const now = performance.now();
  if (!immediate && now - (lastLog.get(event) ?? -Infinity) < logIntervalMs) return;
  lastLog.set(event, now);
  const fields = {
    ...context,
    matchId: context.matchId && /^[\w-]{1,128}$/.test(context.matchId) ? context.matchId : undefined,
    timestamp: new Date().toISOString(),
    sinceLastPublicationMs: elapsed(lastPublication, now),
  };
  queueMicrotask(() => console.warn(event, fields));
}

type Mark = { timestamp: number; monotonic: number; seq: number };
function mark(seq: number): Mark {
  return { timestamp: Date.now(), monotonic: performance.now(), seq };
}
function elapsed(entry: Mark | undefined, now = performance.now()) {
  return entry && Math.round(Math.max(0, now - entry.monotonic));
}

let simulatorStartedAt: number | undefined;
let lastAutomaticDelivery: Mark | undefined;
let lastCommit: Mark | undefined;
let lastPublication: Mark | undefined;
let lastCommentaryRecoveryAt: number | undefined;
let consecutiveFailures = 0;
let gapsOverDeadline = 0;

export function simulatorStarted() {
  simulatorStartedAt = performance.now();
  lastAutomaticDelivery = undefined;
  consecutiveFailures = 0;
}
export function simulatorStopped() { simulatorStartedAt = undefined; }

export function simulatorFailed(context: Context) {
  consecutiveFailures++;
  diagnostic("Demo tick failed. Retrying.", { ...context, consecutiveFailures }, consecutiveFailures === 1);
}
export function simulatorSucceeded(seq: number) {
  lastAutomaticDelivery = mark(seq);
  if (consecutiveFailures) {
    diagnostic("Demo simulator recovered", { stage: "simulator.tick", matchId: "demo", seq, consecutiveFailures }, true);
    consecutiveFailures = 0;
  }
}
export function simulatorSkipped() {
  if (simulatorStartedAt !== undefined &&
      performance.now() - (lastAutomaticDelivery?.monotonic ?? simulatorStartedAt) > deliveryDeadlineMs) {
    diagnostic("Demo simulator is stale", { stage: "simulator.no_delivery", matchId: "demo", consecutiveFailures });
  }
}

export function deliveryCommitted(seq: number) { lastCommit = mark(seq); }
export function deliveryPublished(seq: number) {
  const published = mark(seq);
  const gap = lastPublication && published.monotonic - lastPublication.monotonic;
  lastPublication = published;
  if (gap !== undefined && gap > deliveryDeadlineMs) {
    gapsOverDeadline++;
    diagnostic("Demo publication gap exceeded deadline", {
      stage: "delivery.publish", matchId: "demo", seq, publicationGapMs: Math.round(gap), gapsOverDeadline,
    });
  }
}
export function commentaryRecovered() { lastCommentaryRecoveryAt = Date.now(); }

export function runtimeStatus(now = performance.now()) {
  return {
    fresh: simulatorStartedAt !== undefined &&
      !!lastAutomaticDelivery && now - lastAutomaticDelivery.monotonic <= deliveryDeadlineMs &&
      !!lastPublication && now - lastPublication.monotonic <= deliveryDeadlineMs,
    lastCommittedAt: lastCommit?.timestamp,
    lastCommittedSeq: lastCommit?.seq,
    lastPublishedAt: lastPublication?.timestamp,
    lastPublishedSeq: lastPublication?.seq,
    lastCommentaryRecoveryAt,
    consecutiveFailures,
    gapsOverDeadline,
  };
}

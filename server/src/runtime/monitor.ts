import { Prisma } from "@prisma/client";

export const deliveryDeadlineMs = 3000;
const logIntervalMs = 30_000;
const maxGapSamples = 1000;

export type ErrorCategory =
  | "pool_or_tx_timeout"
  | "connection_unreachable"
  | "unique_conflict"
  | "db_error"
  | "unknown";

export function classifyError(code?: string): ErrorCategory {
  if (code === "P2028" || code === "P2024") return "pool_or_tx_timeout";
  if (code === "P1001" || code === "P1002" || code === "P1008" || code === "P1017") return "connection_unreachable";
  if (code === "P2002") return "unique_conflict";
  if (code && /^P\d{4}$/.test(code)) return "db_error";
  return "unknown";
}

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
  const rawCode = error instanceof Prisma.PrismaClientInitializationError ? error.errorCode :
    error instanceof Error && "code" in error ? error.code : undefined;
  const code = typeof rawCode === "string" && /^P\d{4}$/.test(rawCode) ? rawCode : undefined;
  return { errorClass, code, errorCategory: classifyError(code) };
}

type StageTimings = {
  lockMs?: number;
  readMs?: number;
  writeMs?: number;
  settleMs?: number;
};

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
  errorCategory?: ErrorCategory;
  method?: string;
  path?: string;
} & StageTimings;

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
let nextTickAt: number | undefined;
let lastAutomaticDelivery: Mark | undefined;
let lastCommit: Mark | undefined;
let lastPublication: Mark | undefined;
let lastCommentaryRecoveryAt: number | undefined;
let consecutiveFailures = 0;
let gapsOverDeadline = 0;
const gapSamples: number[] = [];

export function publicationStats() {
  if (!gapSamples.length) {
    return { count: 0, minMs: null, avgMs: null, p95Ms: null, p99Ms: null, maxMs: null, gapsOverDeadline };
  }
  const sorted = gapSamples.slice().sort((a, b) => a - b);
  const sum = sorted.reduce((acc, value) => acc + value, 0);
  const pick = (p: number) => sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)]!;
  return {
    count: sorted.length,
    minMs: Math.round(sorted[0]!),
    avgMs: Math.round(sum / sorted.length),
    p95Ms: Math.round(pick(0.95)),
    p99Ms: Math.round(pick(0.99)),
    maxMs: Math.round(sorted.at(-1)!),
    gapsOverDeadline,
  };
}

export function isLiveDegraded(now = performance.now()) {
  if (consecutiveFailures > 0) return true;
  if (simulatorStartedAt !== undefined &&
      now - (lastPublication?.monotonic ?? simulatorStartedAt) > deliveryDeadlineMs) return true;
  return false;
}

export function simulatorStarted() {
  simulatorStartedAt = performance.now();
  nextTickAt = undefined;
  lastAutomaticDelivery = undefined;
  consecutiveFailures = 0;
}
export function simulatorScheduled(at: number) { nextTickAt = at; }
export function msUntilNextTick(now = performance.now()) {
  return nextTickAt === undefined ? Infinity : Math.max(0, nextTickAt - now);
}
export function simulatorStopped() {
  simulatorStartedAt = undefined;
  nextTickAt = undefined;
}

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
export function deliveryPublished(seq: number, timings?: StageTimings) {
  const published = mark(seq);
  const gap = lastPublication && published.monotonic - lastPublication.monotonic;
  lastPublication = published;
  if (gap !== undefined) {
    gapSamples.push(gap);
    if (gapSamples.length > maxGapSamples) gapSamples.shift();
    if (gap > deliveryDeadlineMs) {
      gapsOverDeadline++;
      // Never throttle deadline-exceeded publication gaps so none are hidden.
      diagnostic("Demo publication gap exceeded deadline", {
        stage: "delivery.publish", matchId: "demo", seq, publicationGapMs: Math.round(gap), gapsOverDeadline,
        ...timings,
      }, true);
    }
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
    publication: publicationStats(),
  };
}

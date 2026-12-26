import { createServer } from "node:http";
import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { prisma } from "./db/prisma.js";
import { onDelivery } from "./modules/matches/service.js";
import { startSimulator } from "./modules/matches/simulator.js";
import { startPushDispatcher } from "./modules/push/service.js";
import { onChat } from "./modules/chat/router.js";
import { attachStream } from "./realtime/stream.js";
import { createEventBus } from "./realtime/bus.js";
import { createReadiness } from "./runtime/readiness.js";

import { generation } from "./ai/generation.js";
import { createProvider } from "./ai/provider.js";
import { onCommentary, startCommentary } from "./ai/commentary.js";
import { onSummary, startSummaries } from "./ai/summary.js";
import { deliveryDeadlineMs, diagnostic, runtimeStatus, safeError } from "./runtime/monitor.js";
import { aiHealth } from "./ai/coverage.js";

const bus = createEventBus({ redisUrl: env.REDIS_URL, instanceId: env.INSTANCE_ID });

// Bridge local domain emitters to the event bus (non-blocking, bounded queue).
const unbridge = [
  onDelivery(event => bus.publishDelivery(event)),
  onCommentary(event => bus.publishCommentary(event)),
  onSummary(event => bus.publishSummary(event)),
  onChat((matchId, frame) => bus.publishChat(matchId, frame)),
];

// Track last demo delivery seen via bus so WS/API-only replicas (ENABLE_SIMULATOR=false)
// can truthfully verify live event flow in /api/ready.
let lastRemoteDemoAt: number | undefined;
const offRemoteFresh = bus.onDelivery(event => {
  if (event.matchId === "demo") lastRemoteDemoAt = performance.now();
});

const ready = createReadiness(
  undefined,
  () => env.ENABLE_SIMULATOR
    ? runtimeStatus().fresh
    : lastRemoteDemoAt !== undefined && performance.now() - lastRemoteDemoAt <= deliveryDeadlineMs,
  () => bus.mode === "local" || bus.status().connected,
);

const ai = generation();
let reporting: Promise<void> | undefined;
const monitor = setInterval(() => {
  console.log("Runtime health", { ...runtimeStatus(), bus: bus.status(), simulatorEnabled: env.ENABLE_SIMULATOR });
  reporting ??= aiHealth().then(report => console.log("AI health", report))
    .catch(error => diagnostic("AI health unavailable", { stage: "ai.health", ...safeError(error) }))
    .finally(() => { reporting = undefined; });
}, 300000);
monitor.unref();

const server = createServer(createApp({ ...createProvider(), generate: ai.generate }, ready));
const closeStream = attachStream(server, undefined, undefined, bus);
let stopCommentary: (() => Promise<void>) | undefined;
let stopSummaries: (() => Promise<void>) | undefined;
let stopPush: (() => Promise<void>) | undefined;
let stop: (() => Promise<void>) | undefined;

server.listen(env.PORT, () => {
  console.log(`Krikbuzz Live server listening on http://localhost:${env.PORT}`, {
    instanceId: bus.instanceId,
    busMode: bus.mode,
    simulatorEnabled: env.ENABLE_SIMULATOR,
  });
  if (env.NODE_ENV !== "test" && env.ENABLE_SIMULATOR) {
    stopCommentary = startCommentary(env.COMMENTARY_PROVIDER === "disabled" ? undefined : ai.generate);
    stopSummaries = startSummaries(env.SUMMARY_PROVIDER === "disabled" ? undefined : ai.generate);
    stopPush = startPushDispatcher();
    stop = startSimulator();
  }
});

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  clearInterval(monitor);
  for (const off of unbridge) off();
  offRemoteFresh();
  const stopped = new Promise<void>(resolve => server.close(() => resolve()));
  await stop?.();
  await stopCommentary?.();
  await stopSummaries?.();
  await stopPush?.();
  await closeStream();
  await bus.close();
  await stopped;
  await reporting;
  await prisma.$disconnect();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

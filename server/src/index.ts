import { createServer } from "node:http";
import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { prisma } from "./db/prisma.js";
import { startSimulator } from "./modules/matches/simulator.js";
import { attachStream } from "./realtime/stream.js";

import { generation } from "./ai/generation.js";
import { createProvider } from "./ai/provider.js";
import { startCommentary } from "./ai/commentary.js";
import { startSummaries } from "./ai/summary.js";
import { diagnostic, runtimeStatus, safeError } from "./runtime/monitor.js";
import { aiHealth } from "./ai/coverage.js";

const ai = generation();
let reporting: Promise<void> | undefined;
const monitor = setInterval(() => {
  console.log("Runtime health", runtimeStatus());
  reporting ??= aiHealth().then(report => console.log("AI health", report))
    .catch(error => diagnostic("AI health unavailable", { stage: "ai.health", ...safeError(error) }))
    .finally(() => { reporting = undefined; });
}, 300000);
monitor.unref();
const server = createServer(createApp({...createProvider(),generate:ai.generate}));
const closeStream = attachStream(server);
let stopCommentary: (() => Promise<void>) | undefined;
let stopSummaries: (() => Promise<void>) | undefined;
let stop: (() => Promise<void>) | undefined;

server.listen(env.PORT, () => {
  console.log(`Krikbuzz Live server listening on http://localhost:${env.PORT}`);
  if (env.NODE_ENV !== "test") {
    stopCommentary = startCommentary(env.COMMENTARY_PROVIDER==="disabled" ? undefined : ai.generate);
    stopSummaries = startSummaries(env.SUMMARY_PROVIDER==="disabled" ? undefined : ai.generate);
    stop = startSimulator();
  }
});

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  clearInterval(monitor);
  const stopped = new Promise<void>(resolve => server.close(() => resolve()));
  await stop?.();
  await stopCommentary?.();
  await stopSummaries?.();
  await closeStream();
  await stopped;
  await reporting;
  await prisma.$disconnect();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

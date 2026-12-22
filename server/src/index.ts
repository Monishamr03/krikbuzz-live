import { createServer } from "node:http";
import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { prisma } from "./db/prisma.js";
import { startSimulator } from "./modules/matches/simulator.js";
import { attachStream } from "./realtime/stream.js";

const server = createServer(createApp());
const closeStream = attachStream(server);
let stop: (() => Promise<void>) | undefined;

server.listen(env.PORT, () => {
  console.log(`Krikbuzz Live server listening on http://localhost:${env.PORT}`);
  if (env.NODE_ENV !== "test") stop = startSimulator();
});

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  const stopped = new Promise<void>(resolve => server.close(() => resolve()));
  await stop?.();
  await closeStream();
  await stopped;
  await prisma.$disconnect();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

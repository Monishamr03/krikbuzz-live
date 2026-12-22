// Run alone against the configured demo. Only normal simulator ticks write data.
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import WebSocket from "ws";

process.env.NODE_ENV = "production";
const { createApp } = await import("../dist/app.js");
const { prisma } = await import("../dist/db/prisma.js");
const { onDelivery } = await import("../dist/modules/matches/service.js");
const { startSimulator } = await import("../dist/modules/matches/simulator.js");
const { attachStream } = await import("../dist/realtime/stream.js");
const server = createServer(createApp());
const clients = [], published = new Map(), timestamps = [], latency = [];
const count = 50, deliveries = 32;
const off = onDelivery(event => {
  if (published.size < deliveries) {
    published.set(event.seq, performance.now());
    timestamps.push(event.ball.createdAt.getTime());
  }
});
const close = attachStream(server);
let stop;
async function until(check, ms) {
  const deadline = performance.now() + ms;
  while (!check()) {
    if (performance.now() > deadline) return false;
    await sleep(20);
  }
  return true;
}
function stats(values) {
  const sorted = [...values].sort((a,b) => a-b);
  const percentile = p => sorted[Math.ceil(sorted.length*p)-1];
  return { average: sorted.reduce((a,b) => a+b,0)/sorted.length, p50: percentile(.5),
    p95: percentile(.95), p99: percentile(.99), max: sorted.at(-1), over3000: sorted.filter(n => n>3000).length };
}
const intervals = times => times.slice(1).map((t,i) => t-times[i]);
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const host = "127.0.0.1:" + server.address().port;
  const health = await fetch("http://" + host + "/api/health");
  console.log("Health", health.status, await health.json());
  const { lastSeq } = await prisma.match.findUniqueOrThrow({ where: { id: "demo" } });
  // Verify persisted history from an earlier process before measuring fresh publications.
  let cursor = Math.max(0, lastSeq - 160);
  const start = cursor;
  const probe = new WebSocket("ws://" + host + "/ws?matchId=demo&since=" + cursor);
  const cycles = new Set();
  let syncedHistory = false, invalid = false;
  probe.on("error", () => invalid = true);
  probe.on("message", raw => {
    const e = JSON.parse(raw);
    if (e.type === "ball") {
      if (e.seq !== ++cursor || e.match.lastSeq !== cursor ||
          (e.innings === e.match.currentInnings && e.inningsRuns !== e.match.runs)) invalid = true;
      cycles.add(e.cycle);
    } else if (e.event === "ready") syncedHistory = true;
  });
  await until(() => syncedHistory || invalid, 15000);
  probe.close();
  if (!syncedHistory || invalid || cursor !== lastSeq) throw new Error("Historical replay failed");
  console.log({replayed: cursor-start, cycles: [...cycles]});
  let connected = 0, ready = 0, received = 0, duplicates = 0, unordered = 0, errors = 0;
  for (let i = 0; i < count; i++) {
    const socket = new WebSocket("ws://" + host + "/ws?matchId=demo&since=" + lastSeq);
    const seen = new Set();
    clients.push({socket, seen});
    let last = lastSeq, synced = false;
    socket.on("open", () => connected++);
    socket.on("error", () => errors++);
    socket.on("message", raw => {
      const at = performance.now();
      const event = JSON.parse(raw);
      if (event.event === "ready" && !synced) { ready++; synced = true; }
      if (event.type !== "ball") return;
      const seq = event.seq;
      received++;
      if (seen.has(seq)) duplicates++;
      if (seq < last) unordered++;
      last = seq;
      seen.add(seq);
      if (published.has(seq)) latency.push(at - published.get(seq));
      else errors++;
    });
  }
  await until(() => ready === count, 30000);
  console.log({connected,ready,lastSeq});
  if (ready !== count) throw new Error("Clients failed to sync");
  stop = startSimulator();
  const finished = await until(() => published.size === deliveries, deliveries*4000);
  await stop();
  await sleep(1200);
  const keys = [...published.keys()];
  const missing = clients.reduce((n,c) => n + keys.filter(k => !c.seen.has(k)).length, 0);
  const active = clients.filter(c => c.socket.readyState === WebSocket.OPEN).length;
  const publicationMs = stats(intervals([...published.values()]));
  const databaseMs = stats(intervals(timestamps));
  const receiptMs = stats(latency);
  console.log({active, first: keys[0], last: keys.at(-1), expected: deliveries*count, received,
    missing, duplicates, unordered, errors, receiptMs, publicationMs, databaseMs});
  if (!finished || active !== count || received !== deliveries*count || missing || duplicates || unordered ||
      errors || keys.some((k,i) => k !== lastSeq+i+1) || receiptMs.max >= 1000 ||
      publicationMs.over3000 || databaseMs.over3000) process.exitCode = 1;
} catch {
  console.error("Run failed. Check database connectivity and that demo is seeded.");
  process.exitCode = 1;
} finally {
  await stop?.();
  off();
  await close();
  server.close();
  await prisma.$disconnect();
}

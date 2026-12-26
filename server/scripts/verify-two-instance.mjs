// Two-instance verification harness for real Redis Pub/Sub.
// Loads credentials safely from server/.env via dotenv/config (never paste secrets into shell history).
import "dotenv/config";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import WebSocket from "ws";

if (!process.env.REDIS_URL) {
  console.error("REDIS_URL is required in server/.env (or environment) to run verify-two-instance.mjs");
  process.exit(1);
}

const portA = Number(process.env.PORT_A ?? 4101);
const portB = Number(process.env.PORT_B ?? 4102);
const durationMs = Number(process.env.VERIFY_MS ?? 30_000);
const baseEnv = { ...process.env, NODE_ENV: "production", CORS_ORIGIN: "https://krikbuzz.example" };

const instA = spawn(process.execPath, ["dist/index.js"], {
  env: { ...baseEnv, PORT: String(portA), ENABLE_SIMULATOR: "true", INSTANCE_ID: "verify-writer" },
  stdio: "inherit",
});
const instB = spawn(process.execPath, ["dist/index.js"], {
  env: { ...baseEnv, PORT: String(portB), ENABLE_SIMULATOR: "false", INSTANCE_ID: "verify-replica" },
  stdio: "inherit",
});

const sockets = [];
try {
  await sleep(3500);
  const res = await fetch(`http://127.0.0.1:${portA}/api/matches`);
  const { matches } = await res.json();
  const startSeq = matches.find((m) => m.id === "demo").lastSeq;

  const seen = Array.from({ length: 50 }, () => new Set());
  const lastPerClient = Array(50).fill(startSeq);
  const allSeqs = new Set();
  const eventCounts = { ball: 0, commentary: 0, leaderboard: 0, chat: 0, summary: 0 };
  let ready = 0;
  let duplicates = 0;
  let unordered = 0;
  let errors = 0;

  for (let i = 0; i < 50; i++) {
    const port = i < 25 ? portA : portB;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=${startSeq}`);
    sockets.push(ws);
    ws.on("error", () => errors++);
    ws.on("message", (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.event === "ready") { ready++; return; }
      if (msg.type in eventCounts) eventCounts[msg.type]++;
      if (msg.type === "ball" && msg.seq > startSeq) {
        if (seen[i].has(msg.seq)) duplicates++;
        if (msg.seq < lastPerClient[i]) unordered++;
        lastPerClient[i] = msg.seq;
        seen[i].add(msg.seq);
        allSeqs.add(msg.seq);
      }
    });
  }

  await sleep(durationMs);

  const sorted = [...allSeqs].sort((a, b) => a - b);
  const contiguous = sorted.every((s, idx) => s === sorted[0] + idx);
  const missing = seen.reduce((acc, s) => acc + sorted.filter((k) => !s.has(k)).length, 0);
  console.log("TWO-INSTANCE SUMMARY:", JSON.stringify({
    ready,
    deliveries: sorted.length,
    contiguous,
    missing,
    duplicates,
    unordered,
    errors,
    eventCounts,
    readyA: (await fetch(`http://127.0.0.1:${portA}/api/ready`)).status,
    readyB: (await fetch(`http://127.0.0.1:${portB}/api/ready`)).status,
  }, null, 2));
} finally {
  for (const ws of sockets) ws.close();
  instA.kill("SIGTERM");
  instB.kill("SIGTERM");
}

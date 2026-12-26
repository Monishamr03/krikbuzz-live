import { prisma } from "../db/prisma.js";
import { diagnostic, runtimeStatus, safeError } from "./monitor.js";

const probeTimeoutMs = 1000;
const probeCacheMs = 2000;

async function probeDemo() {
  const demo = await prisma.match.findUnique({ where: { id: "demo" }, select: { isAutoLive: true } });
  return demo?.isAutoLive === true;
}

export function createReadiness(
  probe = probeDemo,
  isFresh = () => runtimeStatus().fresh,
  isBusReady = () => true,
) {
  let cached: { available: boolean; expires: number } | undefined;
  let inFlight: Promise<boolean> | undefined;

  function checkDatabase() {
    if (cached && performance.now() < cached.expires) return Promise.resolve(cached.available);
    if (inFlight) return inFlight;

    inFlight = new Promise<boolean>(resolve => {
      const start = performance.now();
      let finished = false;
      function finish(available: boolean, reason?: string, error?: unknown) {
        if (finished) return;
        finished = true;
        if (reason) diagnostic("Readiness " + reason, {
          stage: "readiness." + reason, matchId: "demo",
          durationMs: Math.round(performance.now() - start),
          ...(reason === "database_error" ? safeError(error) : {}),
        });
        cached = { available, expires: performance.now() + probeCacheMs };
        resolve(available);
      }
      const timeout = () => finish(false, "database_timeout");
      const timer = setTimeout(timeout, probeTimeoutMs);
      // Keep one slot until the driver settles, even after the HTTP deadline.
      void Promise.resolve().then(probe).then(
        available => {
          if (performance.now() - start >= probeTimeoutMs) timeout();
          else finish(available, available ? undefined : "demo_unavailable");
        },
        error => {
          if (performance.now() - start >= probeTimeoutMs) timeout();
          else finish(false, "database_error", error);
        },
      ).finally(() => {
        clearTimeout(timer);
        inFlight = undefined;
      });
    });
    return inFlight;
  }

  return async () => {
    const available = await checkDatabase();
    const fresh = isFresh();
    if (!fresh) diagnostic("Readiness simulator_stale", { stage: "readiness.simulator_stale", matchId: "demo" });
    const busReady = isBusReady();
    if (!busReady) diagnostic("Readiness redis_disconnected", { stage: "readiness.redis_disconnected", matchId: "demo" });
    return available && fresh && busReady;
  };
}

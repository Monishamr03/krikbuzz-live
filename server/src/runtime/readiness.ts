import { prisma } from "../db/prisma.js";
import { runtimeStatus } from "./monitor.js";

const probeTimeoutMs = 1000;
const probeCacheMs = 2000;

async function probeDemo() {
  // One indexed read checks both connectivity and demo configuration.
  return prisma.$transaction(async tx => {
    const demo = await tx.match.findUnique({ where: { id: "demo" }, select: { isAutoLive: true } });
    return demo?.isAutoLive === true;
  }, { maxWait: 350, timeout: 650 });
}

export function createReadiness(probe = probeDemo, isFresh = () => runtimeStatus().fresh) {
  let cached: { available: boolean; expires: number } | undefined;
  let inFlight: Promise<boolean> | undefined;

  function checkDatabase() {
    if (cached && performance.now() < cached.expires) return Promise.resolve(cached.available);
    if (inFlight) return inFlight;

    inFlight = new Promise<boolean>(resolve => {
      const deadline = performance.now() + probeTimeoutMs;
      function finish(available: boolean) {
        cached = { available, expires: performance.now() + probeCacheMs };
        resolve(available);
      }
      const timer = setTimeout(() => finish(false), probeTimeoutMs);
      // Keep one slot until the driver settles, even after the HTTP deadline.
      void Promise.resolve().then(probe).catch(() => false).then(available => {
        if (performance.now() < deadline) finish(available);
        else finish(false);
        clearTimeout(timer);
        inFlight = undefined;
      });
    });
    return inFlight;
  }

  return async () => await checkDatabase() && isFresh();
}

import { env } from "../../config/env.js";
import { safeError, simulatorFailed, simulatorScheduled, simulatorSkipped, simulatorStarted, simulatorStopped, simulatorSucceeded } from "../../runtime/monitor.js";
import { DeliveryFailure, recordDelivery } from "./service.js";

let active: (() => Promise<void>) | undefined;

export function startSimulator(write = recordDelivery) {
  if (active) return active;
  // Leave room within the three-second budget for network and commit latency.
  const interval = Math.min(env.DEMO_TICK_MS, 2400);
  simulatorStarted();
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  async function tick() {
    const start = performance.now();
    let delay = interval;
    try {
      // Also suppress competing processes under the database row lock.
      const result = await write("demo", undefined, Math.floor(interval * 0.85));
      if (result) simulatorSucceeded(result.ball.seq);
      else {
        simulatorSkipped();
        delay = 300;
      }
    } catch (error) {
      simulatorFailed({
        matchId: "demo", durationMs: Math.round(performance.now() - start),
        ...(error instanceof DeliveryFailure ? {
          stage: error.stage, seq: error.seq, transactionDurationMs: error.transactionDurationMs,
          code: error.code, errorClass: error.errorClass,
        } : { stage: "simulator.tick", ...safeError(error) }),
      });
      delay = 500;
    }
    if (!stopped) {
      const waitMs = Math.max(50, delay - (performance.now() - start));
      simulatorScheduled(performance.now() + waitMs);
      timer = setTimeout(() => { current = tick(); }, waitMs);
    }
  }
  let current = tick();
  active = async () => {
    stopped = true;
    simulatorStopped();
    clearTimeout(timer);
    await current;
    active = undefined;
  };
  return active;
}

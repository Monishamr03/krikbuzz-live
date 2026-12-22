import { env } from "../../config/env.js";
import { recordDelivery } from "./service.js";

let active: (() => Promise<void>) | undefined;

export function startSimulator(write = recordDelivery) {
  if (active) return active;
  // Leave room within the three-second budget for network and commit latency.
  const interval = Math.min(env.DEMO_TICK_MS, 2000);
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  async function tick() {
    const start = performance.now();
    let delay = interval;
    try {
      // Also suppress competing processes under the database row lock.
      if (!await write("demo", undefined, Math.floor(interval * 0.85))) delay = 300;
    } catch {
      console.error("Demo tick failed. Retrying.");
      delay = 500;
    }
    if (!stopped) timer = setTimeout(() => { current = tick(); },
      Math.max(50, delay - (performance.now() - start)));
  }
  let current = tick();
  active = async () => {
    stopped = true;
    clearTimeout(timer);
    await current;
    active = undefined;
  };
  return active;
}

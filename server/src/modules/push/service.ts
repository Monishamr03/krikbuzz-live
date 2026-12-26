import { isIP } from "node:net";
import { setVapidDetails, sendNotification } from "web-push";
import { env } from "../../config/env.js";
import { prisma } from "../../db/prisma.js";
import { onDelivery } from "../matches/service.js";
import { diagnostic, isLiveDegraded, msUntilNextTick, safeError } from "../../runtime/monitor.js";

export type PushPayload = {
  id: string;
  title: string;
  body: string;
  matchId: string;
  seq: number;
  url: string;
};

export type PushSender = {
  send(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options: { timeout: number; TTL: number },
  ): Promise<unknown>;
};

// Allowlist well-known browser push service hosts to prevent SSRF via arbitrary endpoints.
const allowedPushHosts = [
  "fcm.googleapis.com",
  "android.googleapis.com",
  "updates.push.services.mozilla.com",
  "push.services.mozilla.com",
  "web.push.apple.com",
  "wns.windows.com",
  "notify.windows.com",
];

function isPrivateOrLocalHost(hostname: string) {
  const lower = hostname.toLowerCase();
  if (lower === "localhost" || lower === "::1" || lower.endsWith(".local") || lower.endsWith(".internal")) {
    return true;
  }
  const ip = isIP(lower);
  if (ip === 4) {
    const [a = 0, b = 0] = lower.split(".").map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  if (ip === 6 && (lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe80"))) {
    return true;
  }
  return false;
}

export function isValidPushEndpoint(raw: string): boolean {
  if (!raw || raw.length > 512) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:") return false;
  if (isPrivateOrLocalHost(host)) return false;
  return allowedPushHosts.some(allowed => host === allowed || host.endsWith("." + allowed));
}

export function isPushConfigured(config = env): boolean {
  return Boolean(config.VAPID_PUBLIC_KEY && config.VAPID_PRIVATE_KEY && config.VAPID_SUBJECT);
}

export function createWebPushSender(config = env): PushSender | null {
  if (!isPushConfigured(config)) return null;
  setVapidDetails(config.VAPID_SUBJECT!, config.VAPID_PUBLIC_KEY!, config.VAPID_PRIVATE_KEY!);
  return {
    send(subscription, payload, options) {
      return sendNotification(subscription, payload, options);
    },
  };
}

export function buildWicketPayload(
  matchId: string,
  matchTitle: string,
  seq: number,
  batterName: string,
  inningsRuns: number,
  inningsWickets: number,
  overs: string,
): PushPayload {
  return {
    id: `${matchId}:${seq}`,
    title: `WICKET! ${matchTitle}`,
    body: `${batterName} dismissed — ${inningsRuns}/${inningsWickets} (${overs} ov)`,
    matchId,
    seq,
    url: `/#match`,
  };
}

type Job = PushPayload;
const maxQueueSize = 64;
const maxConcurrency = 4;

export function startPushDispatcher(sender: PushSender | null = createWebPushSender()) {
  const stop = new AbortController();
  const queue: Job[] = [];
  const seenIds = new Set<string>();
  const active = new Set<Promise<void>>();
  let deferTimer: NodeJS.Timeout | undefined;

  function schedulePump(ms: number) {
    if (stop.signal.aborted || deferTimer) return;
    deferTimer = setTimeout(() => {
      deferTimer = undefined;
      pump();
    }, ms);
    deferTimer.unref();
  }

  async function sendOne(
    sub: { id: string; endpoint: string; p256dh: string; auth: string },
    body: string,
    seq: number,
  ) {
    if (!sender || stop.signal.aborted) return;
    const start = performance.now();
    try {
      const res = await sender.send(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        body,
        { timeout: 4000, TTL: 60 },
      ) as { statusCode?: number } | undefined;
      if (env.NODE_ENV !== "test") {
        console.log("Push notification accepted by push service", {
          stage: "push.send",
          seq,
          statusCode: res?.statusCode,
          durationMs: Math.round(performance.now() - start),
        });
      }
    } catch (error) {
      const statusCode = (error as { statusCode?: number })?.statusCode;
      if (statusCode === 404 || statusCode === 410) {
        // Expired or unsubscribed endpoint: prune cleanly.
        await prisma.pushSubscription.deleteMany({ where: { endpoint: sub.endpoint } }).catch(() => {});
        diagnostic("Push subscription expired and removed", {
          stage: "push.pruned",
          seq,
          durationMs: Math.round(performance.now() - start),
          ...safeError(error),
        }, true);
      } else {
        if (env.NODE_ENV !== "test") {
          console.warn("Push delivery failed", {
            stage: "push.send",
            seq,
            statusCode,
            durationMs: Math.round(performance.now() - start),
            ...safeError(error),
          });
        }
      }
    }
  }

  async function dispatch(job: Job) {
    if (!sender || stop.signal.aborted) return;
    try {
      const subs = await prisma.pushSubscription.findMany({
        where: { matchId: job.matchId },
        select: { id: true, endpoint: true, p256dh: true, auth: true },
        take: 256,
      });
      if (!subs.length || stop.signal.aborted) return;
      // Deduplicate by endpoint so multiple accounts sharing one browser receive at most one alert per wicket.
      const uniqueByEndpoint = new Map<string, typeof subs[number]>();
      for (const sub of subs) {
        if (!uniqueByEndpoint.has(sub.endpoint)) uniqueByEndpoint.set(sub.endpoint, sub);
      }
      const targets = [...uniqueByEndpoint.values()];
      const body = JSON.stringify(job);
      if (env.NODE_ENV !== "test") {
        console.log("Dispatching wicket push alert", {
          stage: "push.dispatch",
          matchId: job.matchId,
          seq: job.seq,
          targetCount: targets.length,
          queueRemaining: queue.length,
        });
      }

      // Dispatch with bounded concurrency so slow push endpoints never stall the server.
      let index = 0;
      const workers = Array.from({ length: Math.min(maxConcurrency, targets.length) }, async () => {
        while (index < targets.length && !stop.signal.aborted) {
          const current = targets[index++]!;
          await sendOne(current, body, job.seq);
        }
      });
      await Promise.all(workers);
    } catch (error) {
      diagnostic("Push dispatch failed", {
        stage: "push.dispatch",
        matchId: job.matchId,
        seq: job.seq,
        ...safeError(error),
      });
    }
  }

  function pump() {
    while (!stop.signal.aborted && queue.length && active.size < 1) {
      const tickGap = msUntilNextTick();
      const degraded = isLiveDegraded();
      if (degraded || tickGap < 400) {
        const delayMs = degraded ? 500 : Math.max(200, tickGap + 150);
        schedulePump(delayMs);
        return;
      }
      const job = queue.shift()!;
      const promise = dispatch(job).finally(() => {
        active.delete(promise);
        pump();
      });
      active.add(promise);
    }
  }

  // Subscribe only to committed live deliveries on the single writer instance.
  // Never triggered by WS replay or reconnect.
  const off = onDelivery(({ matchId, ball, match }) => {
    if (!sender || !ball.isWicket) return;
    const dedupeId = `${matchId}:${ball.seq}`;
    if (seenIds.has(dedupeId)) return;
    seenIds.add(dedupeId);
    if (seenIds.size > 256) {
      const oldest = seenIds.values().next().value;
      if (oldest !== undefined) seenIds.delete(oldest);
    }
    if (queue.length >= maxQueueSize) {
      queue.shift();
      diagnostic("Push queue overflow; dropped oldest wicket alert", { stage: "push.queue_overflow", matchId, seq: ball.seq });
    }
    queue.push(
      buildWicketPayload(matchId, match.title, ball.seq, ball.batterName, ball.inningsRuns, ball.inningsWickets, ball.overs),
    );
    pump();
  });

  return async () => {
    off();
    clearTimeout(deferTimer);
    stop.abort();
    await Promise.all(active);
  };
}

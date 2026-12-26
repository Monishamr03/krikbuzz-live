import { z } from "zod";
import { prisma } from "../db/prisma.js";

export type Provider = "cloudflare" | "gemini" | "groq";
export type Task = "commentary" | "ask" | "moderation" | "summary";
type Limits = { perMinute: number; perDay?: number; dailyUsage?: number; sharedDailyUsage?: number };
type Reservation = { provider: Provider; task: Task; day: string; estimate: number };
export type Usage = { input: number; output: number; cost?: number };
type Outcome = { usage?: Usage; failure?: boolean; rateLimited?: boolean; cooldownUntil?: Date; allow?: boolean };
export interface QuotaAccounting {
  reserve(provider: Provider, task: Task, estimate: number, limits: Limits): Promise<Reservation>;
  finish(reservation: Reservation, outcome: Outcome): Promise<void>;
}

const minute = 60_000;
const dayMs = 86_400_000;
const hour = 3_600_000;
const pacificDay = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles",
  year: "numeric", month: "2-digit", day: "2-digit" });
export function quotaDay(provider: Provider, now: number) {
  return provider === "gemini" ? pacificDay.format(now) : new Date(now).toISOString().slice(0, 10);
}
function nextDay(provider: Provider, now: number) {
  if (provider !== "gemini") return (Math.floor(now / dayMs) + 1) * dayMs;
  const today = quotaDay(provider, now);
  let next = (Math.floor(now / hour) + 1) * hour;
  while (quotaDay(provider, next) === today) next += hour;
  return next;
}

export class QuotaExceeded extends Error {
  constructor(readonly retryAfter: number) { super("AI quota unavailable"); }
}

const recentSchema = z.array(z.object({
  task: z.enum(["commentary", "ask", "moderation", "summary"]), at: z.number().int().nonnegative(),
}));
type State = { recent: unknown; cooldownUntil: Date | null; now: Date };
// Bound pool acquisition separately from the lock, remote statements and commit.
const txOptions = { maxWait: 2000, timeout: 4000 };
const failureBackoffMs = 10_000;
const exhaustionCacheMs = 15_000;

export function createQuota(db = prisma): QuotaAccounting {
  const unavailableUntil = new Map<Provider, number>();
  const reservationsInFlight = new Map<Provider, number>();
  const exhausted = new Map<string, { until: number; policy: string; estimate: number }>();

  async function reserveInDatabase(provider: Provider, task: Task, estimate: number, limits: Limits) {
    return db.$transaction(async tx => {
      // The materialized row is locked before the outer projection takes the admission timestamp.
      const lock = () => tx.$queryRaw<State[]>`WITH locked AS MATERIALIZED (
        SELECT recent, "cooldownUntil" FROM "AiQuotaState" WHERE provider = ${provider} FOR UPDATE
      ) SELECT *, clock_timestamp() AT TIME ZONE 'UTC' AS now FROM locked`;
      let [state] = await lock();
      if (!state) {
        await tx.$executeRaw`INSERT INTO "AiQuotaState" (provider, recent)
          VALUES (${provider}, '[]'::jsonb) ON CONFLICT (provider) DO NOTHING`;
        [state] = await lock();
      }
      if (!state) throw Error("AI quota state unavailable");
      const now = state.now.getTime();
      const day = quotaDay(provider, now);
      const key = { provider, task, day };
      const where = { provider_task_day: key };
      const rollingDay = provider === "groq";
      const recent = recentSchema.parse(state.recent).filter(call => call.at > now - (rollingDay ? dayMs : minute));
      const own = recent.filter(call => call.task === task);
      const lastMinute = own.filter(call => call.at > now - minute);
      const needsDaily = limits.dailyUsage !== undefined || limits.sharedDailyUsage !== undefined || (!rollingDay && limits.perDay !== undefined);
      const dayRows = needsDaily
        ? await tx.aiQuotaDay.findMany({
            where: { provider, day },
            select: { task: true, estimatedUsage: true, requests: true },
          })
        : [];
      const daily = dayRows.find(row => row.task === task) ?? null;
      const sharedUsage = dayRows.reduce((sum, row) => sum + row.estimatedUsage, 0);
      const dailyRequests = rollingDay ? own.length : daily?.requests ?? 0;
      const retryAt = Math.max(
        state.cooldownUntil?.getTime() ?? 0,
        lastMinute.length >= limits.perMinute ? (lastMinute.at(-limits.perMinute)?.at ?? now) + minute : 0,
        limits.perDay !== undefined && dailyRequests >= limits.perDay
          ? rollingDay ? (own.at(-limits.perDay)?.at ?? now) + dayMs : nextDay(provider, now) : 0,
        limits.dailyUsage !== undefined && (daily?.estimatedUsage ?? 0) + estimate > limits.dailyUsage
          ? nextDay(provider, now) : 0,
        limits.sharedDailyUsage !== undefined && sharedUsage + estimate > limits.sharedDailyUsage
          ? nextDay(provider, now) : 0,
      );
      if (retryAt > now) {
        await tx.aiQuotaDay.upsert({ where, create: { ...key, exhausted: 1 }, update: { exhausted: { increment: 1 } } });
        return Math.ceil((retryAt - now) / 1000);
      }
      await tx.aiQuotaState.update({ where: { provider }, data: { recent: [...recent, { task, at: now }] } });
      await tx.aiQuotaDay.upsert({ where, create: { ...key, requests: 1, estimatedUsage: estimate },
        update: { requests: { increment: 1 }, estimatedUsage: { increment: estimate } } });
      return { ...key, estimate };
    }, txOptions);
  }

  function backOff(provider: Provider, delay = failureBackoffMs) {
    unavailableUntil.set(provider, Math.max(unavailableUntil.get(provider) ?? 0, performance.now() + delay));
  }

  return {
    async reserve(provider, task, estimate, limits) {
      const now = performance.now();
      if ((unavailableUntil.get(provider) ?? 0) > now) throw Error("AI unavailable");
      if (limits.perMinute === 0 || limits.perDay === 0) throw new QuotaExceeded(60);
      const cacheKey = provider + ":" + task;
      const policy = JSON.stringify([limits.perMinute, limits.perDay, limits.dailyUsage, limits.sharedDailyUsage]);
      const cached = exhausted.get(cacheKey);
      if (cached && cached.until > now && cached.policy === policy && estimate >= cached.estimate) {
        throw new QuotaExceeded(Math.ceil((cached.until - now) / 1000));
      }
      const active = reservationsInFlight.get(provider) ?? 0;
      if (active >= 2) throw new QuotaExceeded(1);
      reservationsInFlight.set(provider, active + 1);
      let result: Awaited<ReturnType<typeof reserveInDatabase>>;
      try {
        result = await reserveInDatabase(provider, task, estimate, limits);
      } catch (error) {
        // A failed commit can be ambiguous. Keep any charge and never replay this reservation.
        backOff(provider);
        throw error;
      } finally {
        reservationsInFlight.set(provider, (reservationsInFlight.get(provider) ?? 1) - 1);
      }
      if (typeof result !== "number") return result;
      exhausted.set(cacheKey, { until: now + Math.min(result * 1000, exhaustionCacheMs), policy, estimate });
      throw new QuotaExceeded(result);
    },
    async finish({ provider, task, day, estimate }, outcome) {
      const { cooldownUntil, failure, rateLimited, allow, usage } = outcome;
      const dayData = {
        ...(failure ? { failures: { increment: 1 } } : {}),
        ...(rateLimited ? { exhausted: { increment: 1 } } : {}),
        ...(allow === true ? { approvals: { increment: 1 } } : {}),
        ...(allow === false ? { rejections: { increment: 1 } } : {}),
        ...(usage ? {
          reportedCalls: { increment: 1 }, reportedInput: { increment: usage.input },
          reportedOutput: { increment: usage.output },
          estimatedUsage: { increment: (usage.cost ?? usage.input + usage.output) - estimate },
        } : {}),
      };
      try {
        if (!cooldownUntil) {
          // Single-statement update avoids an interactive transaction and AiQuotaState
          // lock contention on every normal (non-cooldown) completion.
          await db.aiQuotaDay.update({
            where: { provider_task_day: { provider, task, day } },
            data: dayData,
          });
        } else {
          await db.$transaction(async tx => {
            // Serialize reconciliation with new reservations when persisting a cooldown.
            await tx.$executeRaw`UPDATE "AiQuotaState"
              SET "cooldownUntil" = GREATEST("cooldownUntil", ${cooldownUntil}::timestamp) WHERE provider = ${provider}`;
            await tx.aiQuotaDay.update({
              where: { provider_task_day: { provider, task, day } },
              data: dayData,
            });
          }, txOptions);
        }
        exhausted.delete(provider + ":" + task);
      } catch (error) {
        // Respect a known upstream cooldown even if its persistence is uncertain.
        backOff(provider, Math.max(failureBackoffMs, (cooldownUntil?.getTime() ?? 0) - Date.now()));
        throw error;
      }
    },
  };
}

export function cooldown(response?: Response) {
  const now = Date.now();
  const retry = response?.headers.get("retry-after") ?? "";
  const deadline = /^\d+$/.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry);
  const minimum = !response || response.ok ? 10_000 : response.status === 429 ? 60_000 : 30_000;
  const reset = response?.status === 429 && response.headers.get("x-ratelimit-remaining-requests") === "0"
    ? response.headers.get("x-ratelimit-reset-requests") ?? "" : "";
  const duration = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?$/.exec(reset);
  const requestReset = duration ? Number(duration[1] ?? 0) * hour + Number(duration[2] ?? 0) * minute +
    Number(duration[3] ?? 0) * 1000 : 0;
  return new Date(Math.max(now + minimum, Number.isFinite(deadline) ? deadline : 0, now + requestReset));
}

export const quota = createQuota();

import { createQuota, type QuotaAccounting } from "../src/ai/quota.js";

export function mockAccounting(): QuotaAccounting {
  return {
    reserve: async (provider, task, estimate) => ({ provider, task, estimate, day: "2026-12-25" }),
    finish: async () => {},
  };
}

type Row = Record<string, number>;
type DayKey = { provider: string; task: string; day: string };
type Data = Record<string, number | { increment: number }>;
export function quotaFixture(now: () => number) {
  const states = new Map<string, { recent: unknown; cooldownUntil: Date | null }>();
  const days = new Map<string, Row>();
  const key = ({ provider, task, day }: DayKey) => [provider, task, day].join(":");
  function change(where: DayKey, data: Data) {
    const row = days.get(key(where)) ?? {};
    for (const [name, value] of Object.entries(data)) {
      row[name] = typeof value === "number" ? value : (row[name] ?? 0) + value.increment;
    }
    days.set(key(where), row);
  }
  const tx = {
    $executeRaw: async (sql: TemplateStringsArray, first: string | Date | null, second?: string) => {
      if (sql[0]!.includes("INSERT")) {
        const provider = String(first);
        if (!states.has(provider)) states.set(provider, { recent: [], cooldownUntil: null });
      } else {
        const state = states.get(second!)!;
        if (first instanceof Date && (!state.cooldownUntil || state.cooldownUntil < first)) state.cooldownUntil = first;
      }
    },
    $queryRaw: async (sql: TemplateStringsArray, provider: string) => {
      if (!sql.join("").includes("FOR UPDATE")) throw Error("Missing quota row lock");
      const state = states.get(provider);
      return state ? [{ ...state, now: new Date(now()) }] : [];
    },
    aiQuotaState: { update: async ({ where, data }: { where: { provider: string }; data: { recent: unknown } }) =>
      Object.assign(states.get(where.provider)!, data) },
    aiQuotaDay: {
      findUnique: async ({ where }: { where: { provider_task_day: DayKey } }) => days.get(key(where.provider_task_day)),
      findMany: async ({ where }: { where: { provider: string; day: string } }) =>
        [...days.entries()]
          .filter(([k]) => k.startsWith(where.provider + ":") && k.endsWith(":" + where.day))
          .map(([k, v]) => ({ task: k.split(":")[1]!, estimatedUsage: v.estimatedUsage ?? 0, requests: v.requests ?? 0 })),
      upsert: async ({ where, create, update }: { where: { provider_task_day: DayKey }; create: DayKey & Data; update: Data }) => {
        const { provider, task, day, ...data } = create;
        change(where.provider_task_day, days.has(key(where.provider_task_day)) ? update : data);
      },
      update: async ({ where, data }: { where: { provider_task_day: DayKey }; data: Data }) =>
        change(where.provider_task_day, data),
    },
  };
  // Model PostgreSQL row-lock serialization while exercising the production quota decisions.
  let tail = Promise.resolve();
  const db = {
    aiQuotaDay: tx.aiQuotaDay,
    $transaction<T>(fn: (connection: typeof tx) => Promise<T>) {
      const next = tail.then(() => fn(tx));
      tail = next.then(() => {}, () => {});
      return next;
    },
  };
  return { open: () => createQuota(db as unknown as Parameters<typeof createQuota>[0]), days };
}

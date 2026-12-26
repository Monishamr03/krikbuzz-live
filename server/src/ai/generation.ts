import { z } from "zod";
import { env, type Env } from "../config/env.js";
import type { Generate } from "./provider.js";
import { cooldown, quota, QuotaExceeded, type QuotaAccounting, type Usage } from "./quota.js";
import { diagnostic, safeError } from "../runtime/monitor.js";

const choice = z.object({
  finish_reason: z.literal("stop"),
  message: z.object({content: z.string().trim().min(1).max(1200)}),
});
const cloud = z.object({
  success: z.literal(true),
  result: z.object({
    choices: z.tuple([choice]),
    usage: z.object({prompt_tokens:z.int().nonnegative(),completion_tokens:z.int().nonnegative()}),
  }),
});
const google = z.object({candidates:z.tuple([z.object({
  finishReason:z.literal("STOP"), content:z.object({parts:z.tuple([z.object({text:z.string().trim().min(1).max(1200)})])}),
})]), usageMetadata: z.object({promptTokenCount:z.int().nonnegative(), candidatesTokenCount:z.int().nonnegative().optional(), thoughtsTokenCount:z.int().nonnegative().optional()}).optional()});

export function neurons(input:number, output:number) {
  return (1542 * input + 10158 * output) / 1e6;
}

export function generation(config: Env = env, transport = fetch, ceiling = 9500, accounting: QuotaAccounting = quota) {
  const active = { commentary: 0, ask: 0, summary: 0 };
  const askBudget = Math.min(500, ceiling / 2);
  const summaryBudget = Math.min(2000, ceiling / 2);
  const commentaryBudget = Math.min(5500, Math.max(0, ceiling - askBudget));
  const generate: Generate = async (task, prompt, signal) => {
    const ask = task === "ask";
    const summary = task === "summary";
    const provider = summary ? config.SUMMARY_PROVIDER : ask ? config.ASK_AI_PROVIDER : config.COMMENTARY_PROVIDER;
    const cf = provider === "cloudflare";
    const key = cf ? config.CLOUDFLARE_API_TOKEN : config.GEMINI_API_KEY;
    const model = cf ? config.CLOUDFLARE_MODEL : config.GEMINI_MODEL;
    const maxPrompt = summary ? 1400 : 600;
    const maxActive = summary ? 1 : ask ? 4 : 5;
    if (provider === "disabled" || !key || !model || (cf && !config.CLOUDFLARE_ACCOUNT_ID)
        || active[task] >= maxActive || prompt.length > maxPrompt || signal.aborted) throw Error("AI unavailable");

    const max = summary ? 300 : ask ? 96 : 12;
    const timeoutMs = summary ? 10000 : 4500;
    const inputEstimate = Buffer.byteLength(prompt) + 64;
    const estimate = cf ? neurons(inputEstimate, max) : inputEstimate + max;
    active[task]++;
    try {
      const reservation = await accounting.reserve(provider, task, estimate, {
        perMinute: summary ? 10 : ask ? 20 : 40,
        perDay: summary ? 2200 : ask ? 250 : undefined,
        dailyUsage: cf ? (summary ? summaryBudget : ask ? askBudget : commentaryBudget) : undefined,
        sharedDailyUsage: cf ? ceiling : undefined,
      });
      if (signal.aborted) throw Error("AI unavailable");
      let response: Response | undefined;
      let usage: Usage | undefined;
      let text: string;
      try {
        const url = cf
          ? "https://api.cloudflare.com/client/v4/accounts/" + config.CLOUDFLARE_ACCOUNT_ID + "/ai/run/" + model
          : "https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent";
        response = await transport(url, {
          method: "POST", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
          headers: {"Content-Type":"application/json", ...(cf ? {Authorization:"Bearer "+key} : {"x-goog-api-key":key})},
          body: JSON.stringify(cf
            ? {messages:[{role:"user",content:prompt}],max_tokens:max,temperature:0.1}
            : {contents:[{parts:[{text:prompt}]}],generationConfig:{temperature:0,maxOutputTokens:max,thinkingConfig:{thinkingLevel:"minimal"}}}),
        });
        if (!response.ok) {
          void response.body?.cancel().catch(() => {});
          throw Error("AI unavailable");
        }
        const data: unknown = await response.json();
        if (cf) {
          const { choices, usage: tokens } = cloud.parse(data).result;
          usage = { input: tokens.prompt_tokens, output: tokens.completion_tokens,
            cost: neurons(tokens.prompt_tokens, tokens.completion_tokens) };
          text = choices[0].message.content;
        } else {
          const parsed = google.parse(data);
          const tokens = parsed.usageMetadata;
          if (tokens) usage = { input: tokens.promptTokenCount,
            output: (tokens.candidatesTokenCount ?? 0) + (tokens.thoughtsTokenCount ?? 0) };
          text = parsed.candidates[0].content.parts[0].text;
        }
      } catch {
        await finish(accounting, reservation, { failure: true, rateLimited: response?.status === 429,
          cooldownUntil: cooldown(response) });
        throw Error("AI unavailable");
      }
      await finish(accounting, reservation, { usage });
      return text;
    } catch (error) {
      if (!(error instanceof QuotaExceeded) && (!(error instanceof Error) || error.message !== "AI unavailable")) {
        diagnostic("AI quota reservation unavailable", { stage: "ai.generation_reservation", ...safeError(error) });
      }
      throw error;
    } finally { active[task]--; }
  };
  return { generate };
}

async function finish(accounting: QuotaAccounting, reservation: Awaited<ReturnType<QuotaAccounting["reserve"]>>,
  outcome: Parameters<QuotaAccounting["finish"]>[1]) {
  try { await accounting.finish(reservation, outcome); }
  catch (error) { diagnostic("AI accounting update unavailable", { stage: "ai.generation_accounting", ...safeError(error) }); }
}

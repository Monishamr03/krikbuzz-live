import { z } from "zod";
import { env, type Env } from "../config/env.js";
import type { Generate } from "./provider.js";

const choice = z.object({
  finish_reason: z.literal("stop"),
  message: z.object({content: z.string().trim().min(1).max(500)}),
});
const cloud = z.object({
  success: z.literal(true),
  result: z.object({
    choices: z.tuple([choice]),
    usage: z.object({prompt_tokens:z.int().nonnegative(),completion_tokens:z.int().nonnegative()}),
  }),
});
const google = z.object({candidates:z.tuple([z.object({
  finishReason:z.literal("STOP"), content:z.object({parts:z.tuple([z.object({text:z.string().trim().min(1).max(500)})])}),
})])});

export function neurons(input:number, output:number) {
  return (1542 * input + 10158 * output) / 1e6;
}

// One shared provider budget for both tasks in this single Node process.
// Reserve before dispatch so simultaneous requests cannot spend the same headroom.
export function generation(config:Env = env, transport = fetch, ceiling = 8500) {
  const paused = {cloudflare:0, gemini:0};
  const today = () => Math.floor(Date.now()/86400000);
  let usage = {day:today(), neurons:0, asks:0};
  let active = 0;
  let calls:number[] = [];
  const generate:Generate = async (task,prompt,signal) => {
    const ask = task === "ask";
    const provider = ask ? config.ASK_AI_PROVIDER : config.COMMENTARY_PROVIDER;
    const cf = provider === "cloudflare";
    const key = cf ? config.CLOUDFLARE_API_TOKEN : config.GEMINI_API_KEY;
    const model = cf ? config.CLOUDFLARE_MODEL : config.GEMINI_MODEL;
    if (provider === "disabled" || !key || !model || (cf && !config.CLOUDFLARE_ACCOUNT_ID)
        || paused[provider] > Date.now() || active >= 5 || prompt.length>600 || signal.aborted)
      throw Error("AI unavailable");
    calls = calls.filter(t=>t>Date.now()-60000);
    if (calls.length>=60) throw Error("Local minute budget reached");
    if (usage.day !== today()) usage = {day:today(),neurons:0,asks:0};
    const ledger = usage;
    const max = ask ? 96 : 12;
    const reserve = cf ? neurons(Buffer.byteLength(prompt)+64,max) : 0;
    if ((cf && ledger.neurons+reserve>ceiling) || (ask && ledger.asks>=250))
      throw Error("Local budget reached");
    if (ask) ledger.asks++;
    ledger.neurons += reserve;
    active++;
    calls.push(Date.now());
    try {
      const url = cf
        ? "https://api.cloudflare.com/client/v4/accounts/"+config.CLOUDFLARE_ACCOUNT_ID+"/ai/run/"+model
        : "https://generativelanguage.googleapis.com/v1beta/models/"+model+":generateContent";
      const response = await transport(url,{
        method:"POST", redirect:"error", signal:AbortSignal.any([signal,AbortSignal.timeout(4500)]),
        headers:{"Content-Type":"application/json",...(cf?{Authorization:"Bearer "+key}:{"x-goog-api-key":key})},
        body:JSON.stringify(cf
          ? {messages:[{role:"user",content:prompt}],max_tokens:max,temperature:0.1}
          : {contents:[{parts:[{text:prompt}]}],generationConfig:{temperature:0,maxOutputTokens:max,thinkingConfig:{thinkingLevel:"minimal"}}}),
      });
      if (!response.ok) {
        void response.body?.cancel().catch(()=>{});
        const retry = response.headers.get("retry-after") ?? "";
        const until = /^\d+$/.test(retry) ? Date.now()+Number(retry)*1000 : Date.parse(retry);
        paused[provider] = Math.max(paused[provider], until || 0, Date.now()+(response.status===429?60000:30000));
        throw Error("AI unavailable");
      }
      const data:unknown = await response.json();
      if (!cf) return google.parse(data).candidates[0].content.parts[0].text;
      const {choices,usage:tokens} = cloud.parse(data).result;
      ledger.neurons += neurons(tokens.prompt_tokens,tokens.completion_tokens)-reserve;
      return choices[0].message.content;
    } catch {
      // No immediate retries. Unknown usage keeps its conservative reservation.
      paused[provider] = Math.max(paused[provider], Date.now()+10000);
      throw Error("AI unavailable");
    } finally { active--; }
  };
  return {generate, status:()=>({...usage,active,pausedUntil:{...paused}})};
}

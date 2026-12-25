import { expect,it,vi } from "vitest";
import { env } from "../src/config/env.js";
import { generation,neurons } from "../src/ai/generation.js";
import { validCall,callBall,startCommentary,onCommentary } from "../src/ai/commentary.js";
import type { DeliveryEvent } from "../src/modules/matches/service.js";
import { runtimeStatus } from "../src/runtime/monitor.js";

const mock = vi.hoisted(()=>({
  list:vi.fn(),recent:vi.fn(),save:vi.fn(),listener:vi.fn(),
}));
vi.mock("../src/db/prisma.js",()=>({prisma:{
  match:{findMany:mock.list},ball:{findMany:mock.recent,updateMany:mock.save},
}}));
vi.mock("../src/modules/matches/service.js",()=>({onDelivery:(fn:typeof mock.listener)=>{
  mock.listener=fn;return ()=>{};
}}));
const b={matchId:"demo",seq:1,extraType:"NONE" as const,isWicket:false,totalRuns:4};
const config={...env,CLOUDFLARE_ACCOUNT_ID:"1".repeat(32),CLOUDFLARE_API_TOKEN:"fixture",
  COMMENTARY_PROVIDER:"cloudflare" as const,ASK_AI_PROVIDER:"gemini" as const,
  GEMINI_MODEL:"gemini-3.1-flash-lite",GEMINI_API_KEY:"fixture"};
const signal=new AbortController().signal;
function cloud(){
  return Response.json({success:true,result:{choices:[{finish_reason:"stop",message:{content:"Four runs!"}}],
    usage:{prompt_tokens:47,completion_tokens:3}}});
}
it("routes generation separately from moderation and accounts for neurons",async()=>{
  const send=vi.fn().mockResolvedValueOnce(cloud()).mockResolvedValueOnce(Response.json({
    candidates:[{finishReason:"STOP",content:{parts:[{text:"Four."}]}}],
  }));
  const ai=generation(config,send);
  expect(await callBall(b,ai.generate,signal)).toMatchObject({text:"Four runs!",source:"ai"});
  expect(await ai.generate("ask","Score",signal)).toBe("Four.");
  expect(send.mock.calls[0][0]).toContain("https://api.cloudflare.com/");
  expect(send.mock.calls[1][0]).toContain("generativelanguage.googleapis.com");
  expect(ai.status().neurons).toBeCloseTo(neurons(47,3));
});
it.each(["Wicket!","Four runs, 45/2","Ravi hits four","Four through cover","No-ball","Six runs","Four runs\nOut!"])("rejects extra or incorrect claims %s",text=>{
  expect(validCall(b,text)).toBe(false);
});
it("checks wicket and extra type independently of runs",()=>{
  expect(validCall({...b,isWicket:true,totalRuns:0},"Wicket falls!")).toBe(true);
  expect(validCall({...b,extraType:"WIDE",totalRuns:1},"Wide, 1 run.")).toBe(true);
  expect(validCall({...b,extraType:"NO_BALL",totalRuns:1},"Single")).toBe(false);
});
it("honours 429 Retry-After without an immediate retry",async()=>{
  const send=vi.fn().mockResolvedValue(new Response(null,{status:429,headers:{"Retry-After":"180"}}));
  const ai=generation(config,send);
  const start=Date.now();
  for(let i=0;i<2;i++) expect((await callBall(b,ai.generate,signal)).source).toBe("fallback");
  expect(send).toHaveBeenCalledTimes(1);
  expect(ai.status().pausedUntil.cloudflare).toBeGreaterThanOrEqual(start+180000);
});
it("does not call on missing credentials, disabled provider or insufficient budget",async()=>{
  const send=vi.fn();
  for (const ai of [generation(config,send,0),generation({...config,CLOUDFLARE_API_TOKEN:""},send),
    generation({...config,COMMENTARY_PROVIDER:"disabled"},send)])
    expect((await callBall(b,ai.generate,signal)).source).toBe("fallback");
  expect(send).not.toHaveBeenCalled();
});
it.each([()=>Response.json({}),()=>new Response("broken"),()=>{throw Error("network")}])("fails closed on unusable inference %#",async reply=>{
  expect((await callBall(b,generation(config,async()=>reply()).generate,signal)).source).toBe("fallback");
});
it("cancels the transport and uses honest fallback",async()=>{
  const controller=new AbortController();
  const ai=generation(config,(_,init)=>new Promise((_,reject)=>{
    init!.signal!.addEventListener("abort",()=>reject(Error("timeout")));
  }));
  const pending=callBall(b,ai.generate,controller.signal);
  controller.abort();
  expect(await pending).toMatchObject({source:"fallback",text:"Four runs."});
});
function live(seq:number) {
  mock.listener({matchId:"demo",ball:{...b,seq}} as unknown as DeliveryEvent);
}
it("recovers recent pending rows with zero sockets and deduplicates overlapping live calls",async()=>{
  mock.list.mockResolvedValue([{id:"demo",lastSeq:100}]);
  mock.recent.mockResolvedValue([{...b,seq:100}]);
  mock.save.mockResolvedValue({count:1});
  const generate=vi.fn().mockResolvedValue("Four runs");
  const stop=startCommentary(generate);
  try {
    await vi.waitFor(()=>expect(mock.save).toHaveBeenCalledTimes(1));
    live(100);live(101);live(101);
    await vi.waitFor(()=>expect(mock.save).toHaveBeenCalledTimes(2));
    expect(mock.recent).toHaveBeenCalledWith(expect.objectContaining({take:8,where:{matchId:"demo",seq:{gt:68,lte:100},commentarySource:"PENDING"}}));
    expect(mock.save).toHaveBeenCalledWith({where:{matchId:"demo",seq:101,commentarySource:"PENDING"},data:{commentary:"Four runs",commentarySource:"AI"}});
    expect(generate).toHaveBeenCalledTimes(2);
  } finally {await stop();}
});
it("bounds active calls while new balls arrive and never emits a lost conditional write",async()=>{
  mock.list.mockResolvedValue([]);
  mock.save.mockResolvedValue({count:0});
  const received=vi.fn(),off=onCommentary(received);
  let finish!:()=>void;
  const held=new Promise<void>(resolve=>{finish=resolve;});
  const generate=vi.fn(async()=>{await held;throw Error("timeout");});
  const stop=startCommentary(generate);
  try {
    for(let i=1;i<=40;i++)live(i);
    await Promise.resolve();
    expect(generate).toHaveBeenCalledTimes(2);
    finish();
    await vi.waitFor(()=>expect(mock.save).toHaveBeenCalledTimes(34));
    expect(received).not.toHaveBeenCalled();
  } finally {finish();off();await stop();}
});

it("distinguishes sanitized recovery and write failures from post-commit notification failures", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const secret = Object.assign(new TypeError("private credential"), { code: "private-code" });
  mock.list.mockRejectedValueOnce(secret);
  mock.save.mockRejectedValueOnce(secret).mockResolvedValue({ count: 1 });
  const bad = onCommentary(() => { throw secret; });
  const received = vi.fn();
  const good = onCommentary(received);
  const stop = startCommentary();
  try {
    live(101);
    live(102);
    await vi.waitFor(() => expect(received).toHaveBeenCalledWith(expect.objectContaining({ seq: 102 })));
    for (const [message, stage] of [
      ["Commentary recovery unavailable", "commentary.recovery_match_read"],
      ["Commentary persistence unavailable", "commentary.ball_update"],
      ["Commentary notification failed after commit", "commentary.notify"],
    ]) expect(warn).toHaveBeenCalledWith(message, expect.objectContaining({ stage, errorClass: "TypeError", code: undefined }));
    expect(JSON.stringify(warn.mock.calls)).not.toContain("private");
  } finally { bad(); good(); await stop(); }
  mock.list.mockResolvedValue([]);
  const started = Date.now();
  const active = startCommentary();
  try { await vi.waitFor(() => expect(runtimeStatus().lastCommentaryRecoveryAt).toBeGreaterThanOrEqual(started)); }
  finally { await active(); }
});

it("accepts the short recorded calls for each event class",()=>{
  for(const [totalRuns,text] of ["No Runs","Single","Two Runs","Three Runs","Four Runs","Five Runs","Six Runs"].entries())
    expect(validCall({...b,totalRuns},text)).toBe(true);
  expect(validCall({...b,extraType:"NO_BALL",totalRuns:1},"No-ball")).toBe(true);
  expect(validCall({...b,extraType:"WIDE",totalRuns:1},"Wide")).toBe(true);
  expect(validCall({...b,totalRuns:0,isWicket:true},"Wicket")).toBe(true);
  expect(validCall({...b,extraType:"NO_BALL",totalRuns:1},"Boundary, Run")).toBe(false);
});

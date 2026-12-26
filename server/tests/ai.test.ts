import { beforeEach,expect,it,vi } from "vitest";
import { env } from "../src/config/env.js";
import { generation,neurons } from "../src/ai/generation.js";
import { validCall,callBall,startCommentary,onCommentary } from "../src/ai/commentary.js";
import type { DeliveryEvent } from "../src/modules/matches/service.js";
import { runtimeStatus } from "../src/runtime/monitor.js";
import { mockAccounting, quotaFixture } from "./quota-fixture.js";

const mock = vi.hoisted(()=>({
  recent:vi.fn(),claim:vi.fn(),save:vi.fn(),listener:vi.fn(),
}));
vi.mock("../src/db/prisma.js",()=>({prisma:{
  ball:{findMany:mock.recent,updateMany:(input: {data: {commentary?: string}}) =>
    input.data.commentary === undefined ? mock.claim(input) : mock.save(input)},
}}));
vi.mock("../src/modules/matches/service.js",()=>({onDelivery:(fn:typeof mock.listener)=>{
  mock.listener=fn;return ()=>{};
}}));
const b={matchId:"demo",seq:1,extraType:"NONE" as const,isWicket:false,totalRuns:4};
const config={...env,CLOUDFLARE_ACCOUNT_ID:"1".repeat(32),CLOUDFLARE_API_TOKEN:"fixture",
  COMMENTARY_PROVIDER:"cloudflare" as const,ASK_AI_PROVIDER:"gemini" as const,
  GEMINI_MODEL:"gemini-3.1-flash-lite",GEMINI_API_KEY:"fixture"};
const signal=new AbortController().signal;
beforeEach(() => {
  mock.recent.mockReset().mockResolvedValue([]);
  mock.claim.mockReset().mockResolvedValue({count:1});
  mock.save.mockReset().mockResolvedValue({count:1});
});
function cloud(){
  return Response.json({success:true,result:{choices:[{finish_reason:"stop",message:{content:"Four runs!"}}],
    usage:{prompt_tokens:47,completion_tokens:3}}});
}
it("routes generation separately from moderation and accounts for neurons",async()=>{
  const send=vi.fn().mockResolvedValueOnce(cloud()).mockResolvedValueOnce(Response.json({
    candidates:[{finishReason:"STOP",content:{parts:[{text:"Four."}]}}],
  }));
  const ledger = quotaFixture(Date.now);
  const ai=generation(config,send,8500,ledger.open());
  expect(await callBall(b,ai.generate,signal)).toMatchObject({text:"Four runs!",source:"ai"});
  expect(await ai.generate("ask","Score",signal)).toBe("Four.");
  expect(send.mock.calls[0][0]).toContain("https://api.cloudflare.com/");
  expect(send.mock.calls[1][0]).toContain("generativelanguage.googleapis.com");
  expect([...ledger.days.values()][0]?.estimatedUsage).toBeCloseTo(neurons(47,3));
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
  const ledger = quotaFixture(Date.now);
  const ai=generation(config,send,8500,ledger.open());
  expect((await callBall(b,ai.generate,signal)).source).toBe("fallback");
  expect((await callBall(b,generation(config,send,8500,ledger.open()).generate,signal)).source).toBe("fallback");
  expect(send).toHaveBeenCalledTimes(1);
});
it("does not call on missing credentials, disabled provider or insufficient budget",async()=>{
  const send=vi.fn();
  for (const ai of [generation(config,send,0,quotaFixture(Date.now).open()),generation({...config,CLOUDFLARE_API_TOKEN:""},send),
    generation({...config,COMMENTARY_PROVIDER:"disabled"},send)])
    expect((await callBall(b,ai.generate,signal)).source).toBe("fallback");
  expect(send).not.toHaveBeenCalled();
});
it.each([()=>Response.json({}),()=>new Response("broken"),()=>{throw Error("network")}])("fails closed on unusable inference %#",async reply=>{
  expect((await callBall(b,generation(config,async()=>reply(),8500,mockAccounting()).generate,signal)).source).toBe("fallback");
});
it("cancels the transport and uses honest fallback",async()=>{
  const controller=new AbortController();
  const transport=vi.fn<typeof fetch>((_,init)=>new Promise((_,reject)=>{
    init!.signal!.addEventListener("abort",()=>reject(Error("timeout")));
  }));
  const ai=generation(config,transport,8500,mockAccounting());
  const pending=callBall(b,ai.generate,controller.signal);
  await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(1));
  controller.abort();
  expect(await pending).toMatchObject({source:"fallback",text:"Four runs."});
});
function live(seq:number) {
  mock.listener({matchId:"demo",ball:{...b,seq}} as unknown as DeliveryEvent);
}
it("recovers recent pending rows with zero sockets and deduplicates overlapping live calls",async()=>{
  mock.recent.mockResolvedValue([{...b,seq:100,commentaryAttempts:0,commentaryRetryAt:null}]);
  mock.save.mockResolvedValue({count:1});
  const generate=vi.fn().mockResolvedValue("Four runs");
  const stop=startCommentary(generate);
  try {
    await vi.waitFor(()=>expect(mock.save).toHaveBeenCalledTimes(1));
    live(100);live(101);live(101);
    await vi.waitFor(()=>expect(mock.save).toHaveBeenCalledTimes(2));
    expect(mock.recent).toHaveBeenCalledWith(expect.objectContaining({take:1,
      where:expect.objectContaining({commentarySource:"PENDING",commentaryRetryAt:{lte:expect.any(Date)}})}));
    expect(mock.save).toHaveBeenCalledWith({where:{matchId:"demo",seq:101,commentarySource:"PENDING",commentaryRetryAt:expect.any(Date)},data:{commentary:"Four runs",commentarySource:"AI",commentaryRetryAt:null}});
    expect(generate).toHaveBeenCalledTimes(2);
  } finally {await stop();}
});
it("bounds active calls while new balls arrive and never emits a lost conditional write",async()=>{
  mock.save.mockResolvedValue({count:0});
  const received=vi.fn(),off=onCommentary(received);
  let finish!:()=>void;
  const held=new Promise<void>(resolve=>{finish=resolve;});
  const generate=vi.fn(async()=>{await held;return "Four runs";});
  const stop=startCommentary(generate);
  try {
    for(let i=1;i<=40;i++)live(i);
    await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(2));
    finish();
    await vi.waitFor(()=>expect(mock.save).toHaveBeenCalledTimes(34));
    expect(received).not.toHaveBeenCalled();
  } finally {finish();off();await stop();}
});

it("recovers old cycles after restart, honors existing leases and falls back after the provider attempt limit", async () => {
  const now = Date.now();
  const rows = [
    {...b, seq: 1, cycle: 1, commentaryAttempts: 0, commentaryRetryAt: null, commentarySource: "PENDING"},
    {...b, seq: 41, cycle: 2, commentaryAttempts: 3, commentaryRetryAt: new Date(now + 10_000), commentarySource: "PENDING"},
    {...b, seq: 150, cycle: 4, commentaryAttempts: 0, commentaryRetryAt: null, commentarySource: "PENDING"},
  ];
  mock.recent.mockImplementation(async ({where, take}) => {
    expect(where).not.toHaveProperty("cycle");
    expect(where).not.toHaveProperty("seq");
    return rows.filter(row => row.commentarySource === "PENDING" &&
      (where.commentaryRetryAt ? row.commentaryRetryAt && row.commentaryRetryAt <= where.commentaryRetryAt.lte
        : row.commentaryRetryAt === null))
      .slice(0, take).map(row => ({...row}));
  });
  mock.claim.mockImplementation(async ({where, data}) => {
    const row = rows.find(item => item.seq === where.seq && item.commentaryAttempts === where.commentaryAttempts &&
      item.commentaryRetryAt === where.commentaryRetryAt && item.commentarySource === "PENDING");
    if (!row) return {count:0};
    row.commentaryRetryAt = data.commentaryRetryAt;
    row.commentaryAttempts += data.commentaryAttempts?.increment ?? 0;
    return {count:1};
  });
  mock.save.mockImplementation(async ({where,data}) => {
    const row = rows.find(item => item.seq === where.seq && item.commentaryRetryAt === where.commentaryRetryAt);
    if (!row) return {count:0};
    Object.assign(row,data);
    return {count:1};
  });
  const generate = vi.fn().mockResolvedValue("Four runs");
  const stop = startCommentary(generate);
  try {
    live(150);
    await vi.waitFor(() => expect(mock.save).toHaveBeenCalledTimes(2));
    expect(rows.map(row => row.commentarySource)).toEqual(["AI","PENDING","AI"]);
  } finally { await stop(); }
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 15_000);
  // The restarted worker sees only the durable row and an expired lease.
  rows[1]!.commentaryRetryAt = new Date(now - 1);
  const restart = startCommentary(generate);
  try {
    await vi.waitFor(() => expect(rows[1]?.commentarySource).toBe("FALLBACK"));
    expect(generate).toHaveBeenCalledTimes(2);
  } finally { await restart(); clock.mockRestore(); }
});

it("distinguishes sanitized recovery and write failures from post-commit notification failures", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const secret = Object.assign(new TypeError("private credential"), { code: "private-code" });
  mock.recent.mockRejectedValueOnce(secret);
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
      ["Commentary recovery unavailable", "commentary.recovery_ball_read"],
      ["Commentary persistence unavailable", "commentary.ball_update"],
      ["Commentary notification failed after commit", "commentary.notify"],
    ]) expect(warn).toHaveBeenCalledWith(message, expect.objectContaining({ stage, errorClass: "TypeError", code: undefined }));
    expect(JSON.stringify(warn.mock.calls)).not.toContain("private");
  } finally { bad(); good(); await stop(); }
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
  expect(validCall({...b,totalRuns:0},"No Score")).toBe(true);
  expect(validCall({...b,totalRuns:1},"No Score")).toBe(false);
  expect(validCall({...b,extraType:"WIDE",totalRuns:1},"No Score")).toBe(false);
  expect(validCall({...b,totalRuns:0,isWicket:true},"No Score")).toBe(false);
  expect(validCall({...b,extraType:"NO_BALL",totalRuns:1},"Boundary, Run")).toBe(false);
});

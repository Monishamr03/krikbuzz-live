import { createServer } from "node:http";
import { once } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { env } from "../src/config/env.js";
import { attachStream, serializeCommentary } from "../src/realtime/stream.js";
import type { DeliveryEvent } from "../src/modules/matches/service.js";

const db = vi.hoisted(() => ({
  findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), findMany: vi.fn(), updateMany: vi.fn(),
  annotations:new Set<(e:import("../src/ai/commentary.js").Commentary)=>void>(),
  listeners: new Set<(event: DeliveryEvent) => void>(),
}));
vi.mock("../src/ai/commentary.js",()=>({
  onCommentary(fn:(e:import("../src/ai/commentary.js").Commentary)=>void){
    db.annotations.add(fn);
    return ()=>db.annotations.delete(fn);
  },
}));
vi.mock("../src/db/prisma.js", () => ({prisma: {match:db, ball:db}}));
vi.mock("../src/modules/matches/service.js", async original => ({
  ...await original<typeof import("../src/modules/matches/service.js")>(),
  onDelivery(listener: (event: DeliveryEvent) => void) {
    db.listeners.add(listener);
    return () => db.listeners.delete(listener);
  },
}));

const match = {id:"demo", teamA:"A", teamB:"B", maxOversPerInnings:4, lastSeq:0};
function row(seq:number) {
  return {seq,cycle:1,innings:1,batterRuns:1,extraType:"NONE",extraRuns:0,isWicket:false,
    totalRuns:1,inningsRuns:seq,isLegal:true,legalBallsBowled:seq,over:1,legalBallInOver:seq,
    commentarySource:"PENDING"};
}
function publish(seq:number, matchId="demo") {
  for (const listener of db.listeners) listener({type:"ball",matchId,seq,ball:row(seq),
    match:{...match,lastSeq:seq}} as DeliveryEvent);
}
let server: ReturnType<typeof createServer>;
let shutdown: (() => Promise<void>) | undefined;
let url: string;
beforeEach(async () => {
  server = createServer();
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error();
  url = "ws://127.0.0.1:" + address.port;
  db.findUnique.mockResolvedValue(match);
  db.findUniqueOrThrow.mockResolvedValue({cycle:1});
  db.findMany.mockResolvedValue([]);
});
afterEach(async () => {
  await shutdown?.();
  shutdown = undefined;
  await new Promise<void>(resolve => server.close(() => resolve()));
  expect(db.listeners.size).toBe(0);
});
function client(query="matchId=demo&since=0",autoPong=true) {
  shutdown ??= attachStream(server);
  const ws = new WebSocket(url+"/ws?"+query,{autoPong});
  const messages: {seq?:number,type:string,event?:string,replayed?:boolean,publishedAtMs?:number}[] = [];
  ws.on("message",raw => messages.push(JSON.parse(raw.toString())));
  const balls = () => messages.filter(m => m.type==="ball").map(m => m.seq);
  const ready = () => vi.waitFor(() => expect(messages.at(-1)?.event).toBe("ready"));
  return {ws,balls,ready,messages};
}
it("broadcasts once to each subscriber and isolates matches",async () => {
  const a = client(), b = client();
  await Promise.all([a.ready(),b.ready()]);
  publish(1,"other"); publish(1); publish(1); publish(2);
  await vi.waitFor(() => {
    expect(a.balls()).toEqual([1,2]);
    expect(b.balls()).toEqual([1,2]);
  });
});
it("keeps publishing through a held and then failed inference", async () => {
  const worker = await vi.importActual<typeof import("../src/ai/commentary.js")>("../src/ai/commentary.js");
  db.updateMany.mockResolvedValue({ count: 1 });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const generate = vi.fn(async () => { await held; throw Error("mock inference failed"); });
  const stop = worker.startCommentary(generate, "demo");
  try {
    const socket = client();
    await socket.ready();
    publish(1);
    await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(1));
    publish(2);
    await vi.waitFor(() => expect(socket.balls()).toEqual([1,2]));
    release();
    publish(3);
    await vi.waitFor(() => {
      expect(socket.balls()).toEqual([1,2,3]);
      expect(generate).toHaveBeenCalledTimes(3);
    });
    expect(db.updateMany.mock.calls.every(([input]) => !("commentary" in input.data))).toBe(true);
  } finally { release(); await stop(); }
});
it("reconnects with since, drains reversed and overlapping commits during replay, then goes live",async () => {
  const a = client();
  await a.ready();
  publish(1);
  await vi.waitFor(() => expect(a.balls()).toEqual([1]));
  a.ws.close();
  await once(a.ws,"close");
  publish(2);
  db.findUnique.mockResolvedValue({...match,lastSeq:3});
  db.findMany.mockImplementationOnce(async () => {
    publish(5); publish(3); publish(4);
    return [row(1),row(2),row(3)];
  });
  const b = client("matchId=demo&since=1");
  await b.ready();
  publish(6);
  await vi.waitFor(() => expect(b.balls()).toEqual([2,3,4,5,6]));
});
it("fills a gap from commits that followed the initial replay snapshot", async () => {
  db.findUnique.mockResolvedValueOnce({ ...match, lastSeq: 1 })
    .mockResolvedValue({ ...match, lastSeq: 3 });
  db.findMany.mockImplementationOnce(async () => {
    publish(3);
    return [row(1)];
  }).mockResolvedValue([row(1), row(2), row(3)]);
  const peer = client();
  await peer.ready();
  expect(peer.balls()).toEqual([1, 2, 3]);
});

it("repairs a live callback gap from persistence before accepting later deliveries",async () => {
  const a = client("matchId=demo");
  await a.ready();
  db.findUnique.mockResolvedValue({...match,lastSeq:2});
  db.findMany.mockResolvedValue([row(1),row(2)]);
  publish(2); publish(1);
  await vi.waitFor(() => expect(a.balls()).toEqual([1,2]));
});
it.each(["since=1","matchId=a/b","matchId=demo&since=-1","matchId=demo&since=1.5",
  "matchId=demo&since=2147483648","matchId=demo&since=0&since=0","matchId=demo&extra=x",
  "matchId=demo&since=9"])("rejects %s",async q => {
  expect((await once(client(q).ws,"close"))[0]).toBe(4400);
});
it("rejects an unknown match",async () => {
  db.findUnique.mockResolvedValue(null);
  expect((await once(client().ws,"close"))[0]).toBe(4404);
});
it("closes on incomplete history instead of skipping a sequence",async () => {
  db.findUnique.mockResolvedValue({...match,lastSeq:2});
  db.findMany.mockResolvedValueOnce([row(2)]);
  expect((await once(client().ws,"close"))[0]).toBe(1011);
});
it("disconnects a socket exceeding the byte budget",async () => {
  shutdown = attachStream(server,30000,1);
  const a = client();
  await a.ready();
  publish(1);
  expect((await once(a.ws,"close"))[0]).toBe(1013);
});
it("terminates silent peers and closes healthy peers gracefully",async () => {
  shutdown = attachStream(server,100);
  const a = client(), b = client("matchId=demo",false);
  expect((await once(b.ws,"close"))[0]).toBe(1006);
  const closed = once(a.ws,"close");
  await shutdown();
  shutdown = undefined;
  expect((await closed)[0]).toBe(1001);
});

it("buffers commentary during replay until the corresponding delivery has been sent",async()=>{
  db.findUnique.mockResolvedValue({...match,lastSeq:2});
  db.findMany.mockImplementationOnce(async()=>{
    for(const notify of db.annotations) {
      notify({type:"commentary",matchId:"demo",seq:2,text:"Single",source:"ai"});
      notify({type:"commentary",matchId:"elsewhere",seq:1,text:"Single",source:"ai"});
    }
    return [row(1),row(2)];
  });
  const c=client("matchId=demo&since=1");
  await c.ready();
  expect(c.messages.map(m=>m.type)).toEqual(["ball","commentary","match_state"]);
  expect(c.messages[1]).toMatchObject({seq:2,source:"ai",text:"Single"});
});


async function rejected(status: number, origin?: string) {
  const socket = new WebSocket(url + "/ws?matchId=demo", { origin });
  const [error] = await once(socket, "error");
  expect(error.message).toContain("Unexpected server response: " + status);
}

it("accepts an allowlisted browser and rejects disallowed origins", async () => {
  shutdown = attachStream(server);
  await rejected(403, "https://other.example");
  const browser = new WebSocket(url + "/ws?matchId=demo", { origin: env.corsOrigins[0] });
  await once(browser, "open");
  expect(browser.readyState).toBe(WebSocket.OPEN);
});

it("bounds concurrent replay and serves 50 simultaneous clients before rejecting excess capacity", async () => {
  const previous = [env.WS_MAX_CONNECTIONS, env.WS_MAX_REPLAYS] as const;
  env.WS_MAX_CONNECTIONS = 50;
  env.WS_MAX_REPLAYS = 4;
  let active = 0;
  let peak = 0;
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  db.findUnique.mockResolvedValue({ ...match, lastSeq: 2 });
  db.findMany.mockImplementation(async () => {
    active++;
    peak = Math.max(active, peak);
    await wait;
    active--;
    return [row(1), row(2)];
  });
  try {
    const peers = Array.from({ length: 50 }, () => client());
    await Promise.all(peers.map(({ ws }) => once(ws, "open")));
    await vi.waitFor(() => expect(active).toBe(4));
    await rejected(503);
    release();
    await Promise.all(peers.map(peer => peer.ready()));
    publish(3);
    await vi.waitFor(() => {
      for (const peer of peers) expect(peer.balls()).toEqual([1, 2, 3]);
    });
    expect(peak).toBe(4);
    const departed = peers[0]!.ws;
    const closed = once(departed, "close");
    departed.close();
    await closed;
    await client().ready();
  } finally {
    release();
    [env.WS_MAX_CONNECTIONS, env.WS_MAX_REPLAYS] = previous;
  }
});

it("caches serialized commentary frames per event object", () => {
  const spy = vi.spyOn(JSON, "stringify");
  try {
    const event = { type: "commentary" as const, matchId: "demo", seq: 42, text: "Single", source: "ai" as const };
    const first = serializeCommentary(event);
    const second = serializeCommentary(event);
    expect(second).toBe(first);
    expect(JSON.parse(first)).toEqual(event);
    expect(spy).toHaveBeenCalledTimes(1);
  } finally {
    spy.mockRestore();
  }
});

it("marks replayed deliveries without assigning a fresh publishedAtMs timestamp", async () => {
  db.findUnique.mockResolvedValue({ ...match, lastSeq: 1 });
  db.findUniqueOrThrow.mockResolvedValue({ cycle: 1 });
  db.findMany.mockResolvedValueOnce([{ ...row(1), createdAt: new Date() }]).mockResolvedValue([]);
  shutdown = attachStream(server);
  const peer = client("matchId=demo&since=0");
  await peer.ready();
  const replayed = peer.messages.find(f => f.type === "ball" && f.seq === 1);
  expect(replayed).toBeDefined();
  expect(replayed?.replayed).toBe(true);
  expect(replayed?.publishedAtMs).toBeUndefined();
});

it.each(["WS_ATTEMPTS_PER_PEER", "WS_ATTEMPTS_GLOBAL"] as const)("rejects a burst at %s", async key => {
  const previous = env[key];
  env[key] = 50;
  shutdown = attachStream(server);
  try {
    await Promise.all(Array.from({ length: 50 }, () => rejected(403, "https://other.example")));
    await rejected(429);
    expect(db.findUnique).not.toHaveBeenCalled();
  } finally {
    env[key] = previous;
  }
});

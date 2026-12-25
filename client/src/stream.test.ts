import { afterEach, expect, it, vi } from "vitest";
import { followDemo } from "./stream";

vi.mock("./auth", () => ({ base: "" }));

class Socket {
  onclose?: () => void;
  static all: Socket[] = [];
  url: URL;
  closed = false;
  constructor(url: URL) { this.url = url; Socket.all.push(this); }
  close() { this.closed = true; }
  onmessage?: (event: { data: string }) => void;
  emit(seq: number, cycle = 1) {
    this.onmessage?.({data: JSON.stringify({type:"ball", seq, cycle, matchId:"demo",
      match: { id:"demo", lastSeq:seq, cycle, runRate:1 }})});
  }
}
let stop: () => void;
afterEach(() => {
  stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Socket.all = [];
});

async function start() {
  vi.useFakeTimers();
  const network = { onLine: true };
  const browser = Object.assign(new EventTarget(), {
    location: { href:"https://example.org/" }, setTimeout, clearTimeout,
  });
  vi.stubGlobal("window", browser);
  vi.stubGlobal("navigator", network);
  vi.stubGlobal("WebSocket", Socket);
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({matches:[{id:"demo",lastSeq:1,cycle:1,result:"Tie"}]}))
    .mockResolvedValueOnce(Response.json({balls:[{seq:1,cycle:1},{seq:2,cycle:2}]}));
  vi.stubGlobal("fetch",fetch);
  const update = vi.fn(), status = vi.fn();
  const refresh = vi.fn();
  const chat = vi.fn();
  stop = followDemo(update,status,refresh,chat);
  await vi.advanceTimersByTimeAsync(0);
  return {chat,update,status,refresh,fetch,network,browser,ws:Socket.all[0]!};
}

it("routes chat without advancing the ball cursor on reconnect",async()=>{
  const {ws,chat,update} = await start();
  const message = {matchId:"demo",id:"one"};
  ws.onmessage?.({data:JSON.stringify({type:"chat",matchId:"demo",message})});
  expect(chat).toHaveBeenCalledWith(message);
  expect(update).toHaveBeenCalledTimes(1);
  ws.onclose?.();
  await vi.advanceTimersByTimeAsync(501);
  expect(Socket.all[1]!.url.searchParams.get("since")).toBe("1");
});

it("uses snapshot cursor, ignores overlap and stale sockets, retries a gap without polling",async () => {
  const {ws,update,fetch,status} = await start();
  expect(ws.url.href).toBe("wss://example.org/ws?matchId=demo&since=1");
  expect(update.mock.calls[0]![0].balls).toHaveLength(1);
  ws.onmessage?.({data:JSON.stringify({type:"match_state",event:"ready",matchId:"demo",lastSeq:1})});
  expect(status).toHaveBeenLastCalledWith("Live");
  ws.emit(2,2);
  ws.emit(2,2);
  ws.emit(4,2);
  ws.emit(3,2);
  expect(update).toHaveBeenCalledTimes(2);
  expect(update.mock.calls[1]![0]).toMatchObject({match:{previousResult:"Tie"},balls:[{seq:2}]});
  expect(ws.closed).toBe(true);
  expect(status).toHaveBeenLastCalledWith("Reconnecting");
  await vi.advanceTimersByTimeAsync(501);
  expect(Socket.all[1]!.url.searchParams.get("since")).toBe("2");
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("keeps score offline, resumes online, times out silent sockets and stops retries",async () => {
  const {ws,network,browser,status,update} = await start();
  network.onLine = false;
  browser.dispatchEvent(new Event("offline"));
  expect(status).toHaveBeenLastCalledWith("Offline");
  expect(ws.closed).toBe(true);
  network.onLine = true;
  browser.dispatchEvent(new Event("online"));
  await vi.advanceTimersByTimeAsync(15000);
  expect(Socket.all[1]!.closed).toBe(true);
  expect(update).toHaveBeenCalledTimes(1);
  stop();
  await vi.advanceTimersByTimeAsync(30000);
  expect(Socket.all).toHaveLength(2);
});

it("backs off with jitter on consecutive failed connections",async () => {
  const {ws} = await start();
  const random = vi.spyOn(Math,"random").mockReturnValue(0.5);
  try {
    ws.onclose?.();
    await vi.advanceTimersByTimeAsync(374);
    expect(Socket.all).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    Socket.all[1]!.onclose?.();
    await vi.advanceTimersByTimeAsync(749);
    expect(Socket.all).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(Socket.all).toHaveLength(3);
  } finally { random.mockRestore(); }
});

it("refreshes on ready and applies only leaderboard updates at the current ball",async () => {
  const {ws,refresh,update} = await start();
  const emit = (event:object) => ws.onmessage?.({data:JSON.stringify({matchId:"demo",...event})});
  emit({type:"match_state",event:"ready",lastSeq:1});
  expect(refresh).toHaveBeenCalledWith();
  ws.emit(2);
  emit({type:"leaderboard",asOfSeq:1,leaderboard:[]});
  expect(refresh).toHaveBeenCalledTimes(1);
  emit({type:"leaderboard",asOfSeq:2,leaderboard:[{rank:1}]});
  expect(refresh).toHaveBeenLastCalledWith([{rank:1}]);
  expect(update).toHaveBeenCalledTimes(2);
});

it("merges late commentary once without changing the score or replay cursor",async()=>{
  const {ws,update}=await start();
  ws.emit(2);
  const frame={matchId:"demo",type:"commentary",seq:1,source:"ai",text:"Four runs."};
  ws.onmessage?.({data:JSON.stringify(frame)});
  ws.onmessage?.({data:JSON.stringify({...frame,text:"Duplicate"})});
  expect(update).toHaveBeenCalledTimes(3);
  expect(update.mock.calls.at(-1)?.[0]).toMatchObject({match:{lastSeq:2},balls:[{seq:1,commentary:"Four runs."},{seq:2}]});
});
it("keeps every delivery and late commentary for the active cycle", async () => {
  const { ws, update } = await start();
  for (let seq = 2; seq <= 36; seq++) ws.emit(seq);
  ws.onmessage?.({ data: JSON.stringify({
    type: "commentary", matchId: "demo", seq: 1, source: "ai", text: "First delivery.",
  }) });
  const current = update.mock.calls.at(-1)?.[0];
  expect(current.balls).toHaveLength(36);
  expect(current.balls[0]).toMatchObject({ seq: 1, commentary: "First delivery." });
  ws.emit(37, 2);
  expect(update.mock.calls.at(-1)?.[0].balls).toEqual([{ seq: 37, cycle: 2 }]);
});
it("repairs pending history on ready and preserves updates during reconciliation",async()=>{
  const {ws,fetch,update}=await start();
  const emit=(e:object)=>ws.onmessage?.({data:JSON.stringify({matchId:"demo",...e})});
  for(const seq of [2,3])emit({type:"ball",seq,cycle:1,commentarySource:"pending",match:{id:"demo",lastSeq:seq,cycle:1,runRate:1}});
  fetch.mockResolvedValueOnce(Response.json({balls:[{seq:2,commentary:"Single",commentarySource:"ai"},{seq:3,commentary:null}]}));
  emit({type:"match_state",event:"ready",lastSeq:3});
  emit({type:"commentary",seq:3,source:"fallback",text:"Dot ball."});
  await vi.advanceTimersByTimeAsync(0);
  expect(update.mock.calls.at(-1)?.[0].balls.slice(1)).toMatchObject([{commentary:"Single"},{commentary:"Dot ball."}]);
});

it("retries failed commentary history on the same live socket and keeps delivering balls", async () => {
  const {ws,fetch,update,status} = await start();
  const emit = (e:object) => ws.onmessage?.({data:JSON.stringify({matchId:"demo",...e})});
  emit({type:"ball",seq:2,cycle:1,commentarySource:"pending",match:{id:"demo",lastSeq:2,cycle:1,runRate:1}});
  fetch.mockRejectedValueOnce(Error("commentary unavailable")).mockResolvedValueOnce(Response.json({
    balls: [{seq:2,commentary:"Single",commentarySource:"ai"}],
  }));
  emit({type:"match_state",event:"ready",lastSeq:2});
  ws.emit(3);
  ws.emit(4);
  await vi.advanceTimersByTimeAsync(1000);
  expect(Socket.all).toEqual([ws]);
  expect(ws.closed).toBe(false);
  expect(status).toHaveBeenLastCalledWith("Live");
  expect(update.mock.calls.at(-1)?.[0]).toMatchObject({
    match:{lastSeq:4}, balls:[{seq:1},{seq:2,commentary:"Single"},{seq:3},{seq:4}],
  });
});

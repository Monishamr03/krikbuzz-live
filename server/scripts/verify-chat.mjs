// Run from server after building. No simulator, seed or external AI calls.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import request from "supertest";
import WebSocket from "ws";
import { createApp } from "../dist/app.js";
import { issueToken } from "../dist/middleware/auth.js";
import { prisma } from "../dist/db/prisma.js";
import { startCommentary } from "../dist/ai/commentary.js";
import { recordDelivery, onDelivery } from "../dist/modules/matches/service.js";
import { attachStream } from "../dist/realtime/stream.js";

const ids = [], clients = [];
let stopAI, releaseAI;
const posted = new Map(), received=[], delays=[];
const off = onDelivery(e=>posted.set(e.seq,performance.now()));
let user, release, stage = "health";
const server = createServer(createApp({
  async moderateChat(text) {
    if (text === "Wait for six") await new Promise(resolve => { release = resolve; });
    return {allow: text !== "blocked fixture"};
  },
}));
const close = attachStream(server);
const api = request(server);
async function until(test) {
  for (let i=0;i<600;i++) {
    if (test()) return;
    await sleep(25);
  }
  throw new Error("Timeout");
}
function connect(id,since=0) {
  const ws = new WebSocket("ws://127.0.0.1:"+server.address().port+"/ws?matchId="+id+"&since="+since);
  const events = [];
  ws.on("message", raw => {
    const event=JSON.parse(raw);
    events.push(event);
    const elapsed=performance.now()-posted.get(event.seq);
    if(event.type==="ball" && since===0) received.push(elapsed);
    if(event.type==="commentary") delays.push(elapsed);
  });
  ws.on("error", () => events.push({type:"error"}));
  clients.push({ws,events});
  return events;
}
try {
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  await api.get("/api/health").expect(200,{status:"ok"});
  console.log("Health 200 ok");
  stage = "fixtures";
  for(let i=0;i<2;i++) {
    const match = await prisma.match.create({data:{id:"chat-"+randomUUID(),title:"Verification",
      teamA:"A",teamB:"B",battingTeam:"A",bowlingTeam:"B"}});
    ids.push(match.id);
  }
  user = await prisma.user.create({data:{name:"Verification",email:randomUUID()+"@example.invalid",
    passwordHash:"disabled-"+randomUUID()}});
  const auth = "Bearer "+await issueToken(user.id);
  const id = ids[0], path = "/api/matches/"+id;
  const post = text => api.post(path+"/chat").set("Authorization",auth).send({text});
  stage = "connection";
  const feeds = Array.from({length:50},()=>connect(id));
  const other = connect(ids[1]);
  await until(()=>clients.every(c=>c.events[0]?.event==="ready"));
  const held=new Promise(resolve=>{releaseAI=resolve});
  let calls=0;
  stopAI=startCommentary(async()=>{
    calls++;
    await held;
    await sleep(50);
    return "Dot ball.";
  },id);
  stage = "moderation and settlement";
  await post("blocked fixture").expect(422);
  await api.post(path+"/predictions").set("Authorization",auth).send({innings:1,over:1,bucket:"0-5"}).expect(201);
  const pending = post("Wait for six").then(r=>r);
  await until(()=>release);
  for(let i=0;i<6;i++) await recordDelivery(id,{batterRuns:0,extraType:"NONE",additionalRuns:0,isWicket:false});
  await until(()=>feeds.every(f=>f.at(-1)?.type==="leaderboard"));
  for(const f of feeds) {
    assert.deepEqual(f.slice(1).map(e=>e.seq ?? e.type),[1,2,3,4,5,6,"leaderboard"]);
    assert.equal(f.at(-1).leaderboard[0].points,10);
  }
  assert.equal(await prisma.chatMessage.count({where:{matchId:id}}),0);
  console.log("50 clients received 300 ordered balls and 50 settlements during pending mock moderation");
  assert.equal(calls,2);
  releaseAI();
  await until(()=>feeds.every(f=>f.filter(e=>e.type==="commentary").length===6));
  assert.equal(calls,6);
  for(const feed of feeds) {
    const updates=feed.filter(e=>e.type==="commentary");
    assert.deepEqual(updates.map(e=>e.seq).sort(),[1,2,3,4,5,6]);
    assert(updates.every(e=>e.source==="ai" && e.text==="Dot ball."));
  }
  for(const [name,list] of [["ball",received],["commentary",delays]]) {
    list.sort((a,b)=>a-b);
    console.log(name,list.length,"local p50/p95/max ms",list[149],list[284],list.at(-1));
  }
  assert(received.at(-1)<1000);
  const persisted=await api.get(path+"/balls?since=0").expect(200);
  assert(persisted.body.balls.every(b=>b.commentary==="Dot ball." && b.commentarySource==="ai"));
  release();
  const accepted = await pending;
  assert.equal(accepted.status,201);
  await until(()=>feeds.every(f=>f.at(-1)?.type==="chat"));
  for(const f of feeds) assert.deepEqual(f.at(-1).message,accepted.body.message);
  stage = "reconnect";
  clients[0].ws.close();
  await once(clients[0].ws,"close");
  const missed = await post("Great over").expect(201);
  const resumed = connect(id,6);
  await until(()=>resumed[0]?.event==="ready");
  const history = await api.get(path+"/chat").expect(200);
  assert.deepEqual(history.body.messages,[accepted.body.message,missed.body.message]);
  const older = await api.get(path+"/chat?limit=1&before="+missed.body.message.id).expect(200);
  assert.deepEqual(older.body.messages,[accepted.body.message]);
  assert.equal(other.length,1);
  assert.equal(feeds[0].length,15);
  const replayed=connect(id,3);
  await until(()=>replayed.at(-1)?.event==="ready");
  assert.deepEqual(replayed.slice(0,-1).map(e=>e.seq),[4,5,6]);
  assert(replayed.slice(0,-1).every(e=>e.commentary==="Dot ball."));
  console.log("Delayed mock commentary, history and replay passed");
  console.log("Persistence, rejection, scope, reconnect and pagination passed");
} catch(e) {
  console.error("Failed at",stage,e.code ?? e.name);
  process.exitCode=1;
} finally {
  releaseAI?.();
  off();
  await stopAI?.();
  release?.();
  await close();
  server.close();
  try {
    for(const id of ids) await prisma.match.delete({where:{id}});
    if(user) await prisma.user.delete({where:{id:user.id}});
    if(ids.length) {
      for(const table of [prisma.chatMessage,prisma.ball,prisma.prediction])
        assert.equal(await table.count({where:{matchId:{in:ids}}}),0);
      assert.equal(await prisma.match.count({where:{id:{in:ids}}}),0);
      if(user) assert.equal(await prisma.user.count({where:{id:user.id}}),0);
    }
    console.log("Remaining owned fixtures: 0");
  } catch {
    console.error("Check cleanup",ids,user?.id);
    process.exitCode=1;
  }
  await prisma.$disconnect();
}

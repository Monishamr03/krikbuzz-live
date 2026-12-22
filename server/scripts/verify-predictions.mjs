// Run from server after building. This test owns only UUID-scoped fixtures.
import { execFileSync } from "node:child_process";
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
import { recordDelivery } from "../dist/modules/matches/service.js";
import { settle } from "../dist/modules/predictions/service.js";
import { attachStream } from "../dist/realtime/stream.js";

const id = "verify-" + randomUUID();
const users = [], tokens = [], streams = [];
const server = createServer(createApp());
const close = attachStream(server);
const api = request(server);
const path = "/api/matches/" + id;
const post = (fan, innings, over, bucket = "0-5", cycle = 1) =>
  api.post(path + "/predictions").set("Authorization",tokens[fan]).set("X-Match-Cycle", String(cycle))
    .send({innings, over, bucket});
const mine = () => api.get(path+"/predictions/me").set("Authorization",tokens[0]).expect(200);
const board = () => api.get(path+"/leaderboard").expect(200);
const ball = (batterRuns=0, extraType="NONE") => recordDelivery(id, {
  extraType, batterRuns, additionalRuns:0, isWicket:false,
});
async function waitFor(check) {
  for (let i=0;i<500;i++) {
    if (check()) return;
    await sleep(20);
  }
  throw new Error("Socket timeout");
}
let created = false, stage = "health";
try {
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  await api.get("/api/health").expect(200,{status:"ok"});
  console.log("Health 200 ok");
  stage = "fixtures";
  await prisma.match.create({data:{id,title:"Isolated verification",teamA:"A",teamB:"B",
    battingTeam:"A",bowlingTeam:"B",maxOversPerInnings:2}});
  created = true;
  for (const name of ["Zulu","Alpha","Bravo"]) {
    const user = await prisma.user.create({data:{name,email:randomUUID()+"@example.invalid",
      passwordHash:"disabled-"+randomUUID(),role:"FAN"}});
    users.push(user.id);
    tokens.push("Bearer "+await issueToken(user.id));
  }
  stage = "connect";
  for (let i=0;i<50;i++) {
    const ws = new WebSocket("ws://127.0.0.1:"+server.address().port+"/ws?matchId="+id+"&since=0");
    const events = [];
    streams.push(events);
    ws.on("message",raw=>events.push(JSON.parse(raw)));
    ws.on("error",()=>events.push({type:"error"}));
  }
  await waitFor(()=>streams.every(s=>s[0]?.event==="ready"));
  stage = "duplicate race";
  const pair = await Promise.all([post(0,1,1),post(0,1,1)]);
  assert.deepEqual(pair.map(r=>r.status).sort(),[201,409]);
  await post(1,1,1,"6-10").expect(201);
  await post(2,1,1,"11+").expect(201);
  await post(0,1,2).expect(409);
  await ball(0,"WIDE");
  await post(0,1,1).expect(409);
  await post(0,1,2).expect(201);
  await ball(4,"NO_BALL");
  for(let i=0;i<5;i++) await ball();
  assert.deepEqual((await board()).body.leaderboard,[]);
  stage = "settlement";
  await ball();
  const first = (await board()).body.leaderboard;
  assert.deepEqual(first.map(r=>[r.name,r.points,r.accuracy]),[["Alpha",10,100],["Bravo",3,0],["Zulu",3,0]]);
  assert.equal((await mine()).body.predictions[1].actualRuns,6);
  const sixth = await prisma.ball.findUniqueOrThrow({where:{matchId_seq:{matchId:id,seq:8}}});
  assert.equal(await prisma.$transaction(tx=>settle(tx,sixth)),undefined);
  await prisma.$disconnect();
  assert.deepEqual((await board()).body.leaderboard,first);
  stage = "fresh process recovery";
  execFileSync(process.execPath, ["--input-type=module","-e",`
    import "dotenv/config";
    import assert from "node:assert/strict";
    import { prisma } from "./dist/db/prisma.js";
    import { personal, standings } from "./dist/modules/predictions/service.js";
    const [,matchId,fan] = process.argv;
    const state = await personal(matchId,fan);
    assert.deepEqual(state.predictions.map(p=>[p.over,p.status,p.pointsAwarded]),[[2,"OPEN",null],[1,"SCORED",3]]);
    assert.deepEqual((await standings(prisma,matchId)).map(r=>r.points),[10,3,3]);
    await prisma.$disconnect();
  `,id,users[0]],{stdio:"ignore",timeout:30000});
  console.log("Fresh process recovered open and scored picks plus standings");
  console.log("201/409, opening wide lock, extras total 6, ranks, retry and database reconnect passed");
  stage = "first delivery race";
  const [race] = await Promise.all([post(1,1,2,"11+"),ball(5)]);
  assert.ok([201,409].includes(race.status));
  await post(2,1,2).expect(409);
  for(let i=0;i<5;i++) await ball();
  const raced = await prisma.prediction.findMany({where:{matchId:id,userId:users[1],over:2}});
  assert.equal(raced.length,Number(race.status===201));
  if (raced.length) assert.equal(raced[0].pointsAwarded,0);
  const second = (await board()).body.leaderboard;
  assert.equal(second[0].points,13);
  assert.equal(second[0].accuracy,50);
  assert.equal(second[0].userId,users[0]);
  console.log("Concurrent submission HTTP",race.status,"and first ball serialized. Innings transition passed");
  stage = "completion and rollover";
  await post(0,2,1).expect(201);
  await ball(6);
  await post(0,2,2).expect(201);
  await ball(6);
  assert.deepEqual((await mine()).body.predictions.slice(0,2).map(p=>p.unscored),[true,true]);
  assert.deepEqual((await board()).body.leaderboard,second);
  await ball();
  await post(0,1,2).expect(409);
  await post(0,1,2,"0-5",2).expect(201);
  assert.equal((await mine()).body.predictions.length,1);
  assert.equal(await prisma.prediction.count({where:{matchId:id,userId:users[0],innings:1,over:2}}),2);
  stage = "stream ordering";
  await waitFor(()=>streams.every(s=>s.at(-1)?.seq===17));
  for (const events of streams) {
    assert.deepEqual(events.slice(1).map(e=>e.type==="ball"?e.seq:e.type),
      [1,2,3,4,5,6,7,8,"leaderboard",9,10,11,12,13,14,"leaderboard",15,16,17]);
    assert.deepEqual(events[9].leaderboard,first);
    assert.deepEqual(events[16].leaderboard,second);
  }
  stage = "cycle two scoring";
  await post(1,1,2,"11+",2).expect(201);
  for(let i=0;i<5;i++) await ball();
  await ball(6);
  await ball(5);
  for(let i=0;i<4;i++) await ball();
  const third = (await board()).body.leaderboard;
  assert.deepEqual(third.map(r=>r.points),[20,13,3]);
  assert.equal((await mine()).body.predictions[0].pointsAwarded,0);
  await waitFor(()=>streams.every(s=>s.at(-1)?.asOfSeq===28));
  for (const events of streams) {
    assert.deepEqual(events.filter(e=>e.type==="ball").map(e=>e.seq),Array.from({length:28},(_,i)=>i+1));
    assert.equal(events.filter(e=>e.type==="leaderboard").length,3);
    assert.deepEqual(events.at(-1).leaderboard,third);
    assert.equal(events.at(-1).actualRuns,11);
  }
  console.log("Cross-cycle totals 20, 13, 3 with a zero-point miss");
  console.log("Incomplete overs and cycle isolation passed. 50 clients, 1400 ordered balls, 150 matching leaderboard updates");
} catch (e) {
  console.error("Verification failed at",stage,e.code ?? e.name);
  process.exitCode=1;
} finally {
  await close();
  server.close();
  try {
    if (created) await prisma.match.delete({where:{id}});
    if (users.length) await prisma.user.deleteMany({where:{id:{in:users}}});
    const counts = await Promise.all([prisma.match.count({where:{id}}),prisma.user.count({where:{id:{in:users}}}),
      prisma.prediction.count({where:{matchId:id}}),prisma.ball.count({where:{matchId:id}})]);
    assert.deepEqual(counts,[0,0,0,0]);
    console.log("Remaining test matches, users, predictions, balls",counts);
  } catch {
    console.error("Cleanup verification failed",id,users);
    process.exitCode=1;
  }
  await prisma.$disconnect();
}

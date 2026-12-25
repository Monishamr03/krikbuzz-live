import { beforeEach, expect, it, vi } from "vitest";
import request from "supertest";
import type { Ball, Prisma } from "@prisma/client";
import { createApp } from "../src/app.js";
import { issueToken } from "../src/middleware/auth.js";
import { buckets, points, settle } from "../src/modules/predictions/service.js";
import { onDelivery, recordDelivery } from "../src/modules/matches/service.js";

const db = vi.hoisted(() => ({
  user: {findUnique:vi.fn()}, $transaction:vi.fn(), $queryRaw:vi.fn(), $executeRaw:vi.fn(),
  prediction: {create:vi.fn(), findMany:vi.fn()},
  match: {findUnique:vi.fn(), update:vi.fn()},
  ball: {findFirst:vi.fn(), findMany:vi.fn(), aggregate:vi.fn(), create:vi.fn()},
}));
vi.mock("../src/db/prisma.js", () => ({prisma:db}));
const app = createApp();
const route = "/api/matches/demo/predictions";
const match = {id:"demo",cycle:7,currentInnings:1,currentOver:1,legalBallsBowled:1,
  maxOversPerInnings:4,status:"LIVE",lastSeq:1,runs:1,wickets:0,teamA:"A",teamB:"B",battingTeam:"A"};
const input = {innings:1,over:2,bucket:"6-10"};
const standing = {userId:"fan",name:"Ravi",points:13,scoredCount:3,exactHits:1,adjacentHits:1};
let token:string;
function post(data:object=input) {
  return request(app).post(route).set("Authorization",token).send(data);
}
beforeEach(async () => {
  token = "Bearer " + await issueToken("fan");
  db.user.findUnique.mockResolvedValue({id:"fan",role:"FAN"});
  db.$transaction.mockImplementation(fn=>fn(db));
  db.$queryRaw.mockResolvedValue([match]);
  db.match.findUnique.mockResolvedValue(match);
  db.ball.findFirst.mockResolvedValue(null);
  db.prediction.create.mockImplementation(({data})=>({...data,id:"p",status:"OPEN",pointsAwarded:null}));
  db.$executeRaw.mockResolvedValue(1);
  db.ball.aggregate.mockResolvedValue({_sum:{totalRuns:6}});
});

it("requires a signed-in fan for writes and private reads",async () => {
  await request(app).post(route).send(input).expect(401);
  await request(app).get(route+"/me").expect(401);
  db.user.findUnique.mockResolvedValue({id:"fan",role:"ADMIN"});
  await post().expect(403);
  await request(app).get(route+"/me").set("Authorization",token).expect(403);
  expect(db.$transaction).not.toHaveBeenCalled();
});
it("locks the match row and derives identity and cycle on the server",async () => {
  const res = await post().expect(201);
  expect(db.$queryRaw.mock.calls[0]![0].join("")).toContain("FOR UPDATE");
  expect(db.prediction.create).toHaveBeenCalledWith({data:{
    matchId:"demo",userId:"fan",cycle:7,innings:1,over:2,bucket:"SIX_TEN",
  }});
  expect(res.body.prediction).toMatchObject({...input,cycle:7,status:"OPEN",pointsAwarded:null});
  expect(res.body.prediction).not.toHaveProperty("userId");
});
it.each([{bucket:"5-10"},{cycle:8},{userId:"other"},{over:1.5},{innings:0},{over:"2"},{over:5}])(
  "rejects invalid or forged fields %j",async patch=>{
    await post({...input,...patch}).expect(400);
    expect(db.prediction.create).not.toHaveBeenCalled();
  });
it("rejects expired, skipped, wrong innings and prior cycle picks",async () => {
  for (const changes of [{over:1},{over:3},{innings:2}]) await post({...input,...changes}).expect(409);
  await post().set("X-Match-Cycle","6").expect(409);
  db.$queryRaw.mockResolvedValue([{...match,status:"COMPLETED"}]);
  await post().expect(409);
  expect(db.prediction.create).not.toHaveBeenCalled();
});
it("allows the innings opener until an illegal delivery starts play",async () => {
  db.$queryRaw.mockResolvedValue([{...match,legalBallsBowled:0}]);
  await post({...input,over:1}).expect(201);
  db.ball.findFirst.mockResolvedValue({seq:2});
  await post({...input,over:1}).expect(409);
  await post().expect(201);
});
it("maps a duplicate insert to conflict, permits the same over in the next cycle",async () => {
  db.prediction.create.mockRejectedValueOnce(Object.assign(new Error(),{code:"P2002"}));
  await post().expect(409);
  db.$queryRaw.mockResolvedValue([{...match,cycle:8}]);
  expect((await post().expect(201)).body.prediction.cycle).toBe(8);
});
it("returns 404 for missing matches",async () => {
  db.$queryRaw.mockResolvedValue([]);
  db.match.findUnique.mockResolvedValue(null);
  await post().expect(404);
  await request(app).get("/api/matches/demo/leaderboard").expect(404);
});
it("recovers only the fan's current cycle and flags unfinished innings",async () => {
  db.match.findUnique.mockResolvedValue({...match,currentInnings:2});
  db.prediction.findMany.mockResolvedValue([{...input,bucket:"SIX_TEN",status:"OPEN"}]);
  const response = await request(app).get(route+"/me").set("Authorization",token).expect(200);
  expect(db.prediction.findMany.mock.calls[0]![0].where).toEqual({matchId:"demo",cycle:7,userId:"fan"});
  expect(response.body.predictions[0].unscored).toBe(true);
});
it("returns public rank and exact-hit percentage",async () => {
  db.$queryRaw.mockResolvedValue([standing]);
  const res = await request(app).get("/api/matches/demo/leaderboard").expect(200);
  expect(res.body).toEqual({matchId:"demo",leaderboard:[{...standing,rank:1,accuracy:33.33}]});
});
const expected = [[10,3,0],[3,10,3],[0,3,10]];
for (const [i,pick] of buckets.entries()) for (const [j,actual] of buckets.entries()) {
  it(pick+" against "+actual,()=>expect(points(pick,actual)).toBe(expected[i]![j]));
}

const last = {matchId:"demo",cycle:7,innings:1,over:1,isLegal:true,legalBallInOver:6,seq:6} as Ball;
const tx = db as unknown as Prisma.TransactionClient;
it.each([[0,"0-5"],[5,"0-5"],[6,"6-10"],[10,"6-10"],[11,"11+"]])("settles %i runs as %s",async (total,bucket)=>{
  db.ball.aggregate.mockResolvedValue({_sum:{totalRuns:total}});
  expect((await settle(tx,last))?.actualBucket).toBe(bucket);
  expect(db.ball.aggregate).toHaveBeenCalledWith({where:{matchId:"demo",cycle:7,innings:1,over:1},
    _sum:{totalRuns:true}});
});
it("does not score illegal balls, incomplete overs or repeat settlements",async () => {
  expect(await settle(tx,{...last,isLegal:false})).toBeUndefined();
  expect(await settle(tx,{...last,legalBallInOver:5})).toBeUndefined();
  expect(db.$executeRaw).not.toHaveBeenCalled();
  db.$executeRaw.mockResolvedValue(0);
  expect(await settle(tx,last)).toBeUndefined();
  expect(db.$executeRaw.mock.calls[0]![0].join("")).toContain("status = 'OPEN'");
});
it("settles the old innings atomically and publishes only after commit",async () => {
  const final = {...match,maxOversPerInnings:1,legalBallsBowled:5,lastSeq:5,runs:5,dbNow:new Date()};
  db.$queryRaw.mockResolvedValueOnce([final]).mockResolvedValue([standing]);
  db.ball.findMany.mockResolvedValue([]);
  db.ball.create.mockImplementation(({data})=>({...data,commentarySource:"PENDING"}));
  db.match.update.mockImplementation(({data})=>({...data,id:"demo"}));
  const listener = vi.fn();
  const off = onDelivery(listener);
  const single = {extraType:"NONE",batterRuns:1,isWicket:false,additionalRuns:0} as const;
  try {
    db.$transaction.mockImplementationOnce(async fn=>{
      const result = await fn(db);
      expect(db.$executeRaw).toHaveBeenCalledTimes(1);
      expect(listener).not.toHaveBeenCalled();
      return result;
    });
    await recordDelivery("demo",single);
    expect(listener.mock.calls[0]![0]).toMatchObject({seq:6,match:{currentInnings:2,nextOpenOver:1},
      settlement:{type:"leaderboard",scoredInnings:1,scoredOver:1,actualRuns:6}});
    db.$queryRaw.mockResolvedValueOnce([final]);
    db.$executeRaw.mockRejectedValueOnce(new Error("rollback"));
    await expect(recordDelivery("demo",single)).rejects.toMatchObject({
      message: "Delivery transaction failed", stage: "delivery.settlement", seq: 6,
    });
    expect(listener).toHaveBeenCalledTimes(1);
  } finally { off(); }
});

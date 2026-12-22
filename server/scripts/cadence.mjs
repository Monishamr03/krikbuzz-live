// Run from server with compiled code. Only the generated fixture is removed.
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
process.env.NODE_ENV = "production";
process.env.DEMO_TICK_MS = process.argv[2] || "2400";
if (Number(process.env.DEMO_TICK_MS)>2400) throw Error("Production maximum target is 2400 ms");
const { startCommentary } = await import("../dist/ai/commentary.js");
const { prisma } = await import("../dist/db/prisma.js");
const { startSimulator } = await import("../dist/modules/matches/simulator.js");
const { recordDelivery, onDelivery } = await import("../dist/modules/matches/service.js");
const id = "cadence-"+randomUUID();
const times=[], stamps=[];
function report(name, values) {
  const gaps=values.slice(1).map((x,i)=>x-values[i]).sort((a,b)=>a-b);
  console.log(name,gaps.length, "intervals ms",Object.fromEntries([50,95,99,100].map(p=>[p,gaps[Math.ceil(gaps.length*p/100)-1]])), "over 3000",gaps.filter(x=>x>3000).length);
  if(gaps.at(-1)>3000 || gaps.length<50) process.exitCode=1;
}
let stop,stopWorker,owned=false;
try {
  await prisma.match.create({data:{id,title:"Cadence",teamA:"A",teamB:"B",battingTeam:"A",bowlingTeam:"B",isAutoLive:true}});
  owned=true;
  onDelivery(e=>{times.push(performance.now());stamps.push(e.ball.createdAt.getTime())});
  // Simulated provider waits are independent of delivery transactions.
  stopWorker=startCommentary(async()=>{await wait(1500);return "Single";},id);
  const start=performance.now();
  stop=startSimulator((_,input,gap)=>recordDelivery(id,input,gap));
  while(times.length<61 && performance.now()-start<215000) await wait(100);
  await stop();
  await wait(2500);
  console.log("Persisted annotations without clients",await prisma.ball.count({where:{matchId:id,commentarySource:{not:"PENDING"}}}));
  report("publish",times);
  report("database",stamps);
} catch { console.error("Cadence failed"); process.exitCode=1; }
finally {
  await stop?.();
  await stopWorker?.();
  if(owned) await prisma.match.delete({where:{id}}).catch(()=>{console.error("Check fixture",id);process.exitCode=1});
  await prisma.$disconnect();
}

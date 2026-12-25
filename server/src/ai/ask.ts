import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import type { Match, Ball } from "@prisma/client";
import { prisma } from "../db/prisma.js";
import { figures, result } from "../modules/matches/engine.js";
import type { Generate } from "./provider.js";

const body = z.strictObject({question:z.string().trim().min(1).max(240).regex(/^[^\p{Cc}\p{Cf}]+$/u)});
const select = {innings:true,batterRuns:true,batterName:true,isWicket:true,totalRuns:true,extraType:true} as const;
type Delivery = Pick<Ball,keyof typeof select>;

async function snapshot(id:string) {
  return prisma.$transaction(async tx=>{
    const match = await tx.match.findUnique({where:{id}});
    if (!match) return null;
    const balls = await tx.ball.findMany({where:{matchId:id,cycle:match.cycle,seq:{lte:match.lastSeq}},
      select,orderBy:{seq:"asc"}});
    return {match,balls};
  },{isolationLevel:"RepeatableRead"});
}

type Fact = {
  label:string; value:string; answers:string[]; local?:boolean;
  wording?:RegExp; subject?:string; leaders?:string;
};
function fact(label:string,value:string,...answers:string[]):Fact {
  return {label,value,answers:[...answers,"The "+label.toLowerCase()+" is "+value+".",label+": "+value+"."]};
}

// The only variable parts in these grammars are server-computed integers.
// Match the entire sentence, including which statistic each number describes.
function count(n:number,unit:string) {
  return (n===0?"(?:0|no)":String(n))+" "+unit+(n===1?"":unit==="six"?"es":"s");
}
function sentence(pattern:string) {
  return new RegExp("^(?:"+pattern+")[.!]?$","i");
}

// Recognize the entire question, not isolated words in untrusted instructions.
export function facts(question:string,m:Match,rows:Delivery[]):Fact | undefined {
  const q = question.toLowerCase().replace(/\s+/g," ").replace(/[?.!]+$/,"")
    .replace(/^(?:tell me |show me |what(?:'s| is| are) |how many |who(?:'s| is) )/,"")
    .replace(/^(?:the |our )/,"").replace(/ (?:now|so far|right now)$/,"");
  const balls = rows.filter(b=>b.innings===m.currentInnings);
  const score = m.runs+"/"+m.wickets;
  const done = m.status==="COMPLETED";
  const left = done ? 0 : Math.max(0,m.maxOversPerInnings*6-m.legalBallsBowled);
  const need = m.targetRuns===null ? null : Math.max(0,m.targetRuns-m.runs);
  const {overs,runRate} = figures(m.runs,m.legalBallsBowled);
  const rate = runRate.toFixed(2);
  if (/^(current |live |match )?score( of the match)?$/.test(q)) {
    const runs=count(m.runs,"run"), wickets=count(m.wickets,"wicket");
    return {...fact("Current score",score,"The score is "+score+"."),
      subject:"The score",wording:sentence(
        "(?:the )?(?:current )?score (?:is |stands at )?"+score+
        "|the team (?:is at|has scored|has) "+runs+" (?:for (?:the loss of )?"+wickets+"|with "+wickets+" (?:lost|down))")};
  }
  if (/^(current )?over( are we in)?$/.test(q)) {
    const number = Math.min(m.maxOversPerInnings,Math.floor(m.legalBallsBowled/6)+1);
    return fact("Current over",String(done ? m.currentOver : number),"Over "+(done ? m.currentOver : number)+". The innings stands at "+overs+" overs.");
  }
  if (/^(current )?overs?( are we in| bowled| completed)?$/.test(q))
    return fact("Overs bowled",overs,"They have bowled "+overs+" overs.");
  if (/^wickets?( have fallen| lost| down)?( and what is the run rate)?$/.test(q))
    return q.includes("rate") ? fact("Wickets and run rate",m.wickets+" wickets at "+rate+" runs per over")
      : {...fact("Wicket count",String(m.wickets),m.wickets+(m.wickets===1?" wicket has":" wickets have")+" fallen."),
        subject:"Wickets lost",wording:sentence("(?:wickets (?:lost|down|fallen)|wicket count)(?: is |: )"+m.wickets+
          "|(?:the team has lost )?"+count(m.wickets,"wicket")+"(?: (?:lost|down|(?:has|have) fallen))?(?: (?:in )?this innings)?")};
  if (/^(current )?run rate$|^crr$/.test(q)) return fact("Current run rate",rate,"The run rate is "+rate+".");
  if (/^(legal )?(balls|deliveries)( are)? (left|remaining|remain)$|^remaining (legal )?(balls|deliveries)$/.test(q))
    return fact("Remaining ball count",String(left),left+" legal deliveries remain.");
  if (/^(target( score)?|runs(( are)? (needed|required|left)| do (we|they) need)( to win)?|required run rate|rrr)$/.test(q)) {
    if (need===null) return {label:"Target",value:"",answers:["The chase has not started yet."],local:true};
    if (q.startsWith("target")) return fact("Target",String(m.targetRuns));
    if (done) return {label:"Result",value:"",answers:[result(m)!],local:true};
    if (q.includes("rate") || q==="rrr") return fact("Required run rate",(6*need/left).toFixed(2));
    return fact("Chase requirement",need+" runs from "+left+" balls",need+" runs are needed from "+left+" balls.");
  }
  if (/^(leading (batter|run scorer)|top (scorer|batter)|scored the most runs|has scored the most runs)$/.test(q)) {
    const totals = new Map<string,number>();
    for (const b of balls) totals.set(b.batterName,(totals.get(b.batterName)??0)+b.batterRuns);
    const best = Math.max(...totals.values());
    const names = [...totals].filter(([,n])=>n===best).map(([name])=>name);
    if (!names.length) return {label:"Leader",value:"",local:true,answers:["No batter recorded this innings yet."]};
    // Keep names out of the prompt. Restore them only after validating the alias.
    const leaders=names.join(" and ");
    const subject=names.length===1?"Player X":"The leaders";
    const verb=names.length===1
      ? "(?:leads|is (?:the )?(?:top scorer|leading batter|leader)|(?:has|achieved) the (?:top|highest) score)"
      : "(?:lead|are tied|share the lead)";
    const topScore="(?:achieved|recorded|scored|posted|made|has|have) (?:a|the) (?:top|highest) score of";
    return {...fact("Top score this innings",subject+" with "+best+(best===1?" run":" runs"),
      "Top score this innings: "+leaders+" with "+best+"."),subject,leaders,
      wording:sentence(subject+" (?:"+verb+"(?: (?:in )?this innings)? (?:with|on)|"+topScore+") "+
        count(best,"run")+"(?: (?:in |of )?this innings)?")};
  }
  if (/^(boundaries( and sixes)?|fours|sixes)( have been hit| scored)?$/.test(q)) {
    const hits = (n:number)=>balls.filter(b=>b.batterRuns===n).length;
    const fours=hits(4), sixes=hits(6);
    if (q.startsWith("boundaries")) return fact("Boundary tally",(fours+sixes)+(fours+sixes===1?" boundary including ":" boundaries including ")+sixes+(sixes===1?" six":" sixes"));
    const n = q.startsWith("fours")?fours:sixes;
    const unit=q.startsWith("fours")?"four":"six";
    const plural=unit==="four"?"Fours":"Sixes";
    return {...fact(unit==="four"?"Four count":"Six count",String(n),
      n+" "+(n===1?unit:plural.toLowerCase())+" this innings."),
      subject:plural+" hit",wording:sentence(plural+" (?:hit|scored)(?: this innings)?(?: is |: )"+n+
        "|(?:the team has hit )?"+count(n,unit)+"(?: (?:(?:has|have) been )?(?:hit|scored))?(?: (?:in )?this innings)?")};
  }
  if (/^(what happened (on|off) the |the )?last (ball|delivery)$/.test(q)) {
    const last = rows.at(-1);
    if (!last) return {label:"Last ball",value:"",answers:["There are no recorded deliveries yet."],local:true};
    const runs = last.totalRuns+" "+(last.totalRuns===1?"run":"runs");
    const extra = last.extraType==="NONE" ? "" : last.extraType.toLowerCase().replace("_","-")+", ";
    const value=last.isWicket?"a wicket":extra+runs;
    const event=last.isWicket?"a wicket":extra ? extra+count(last.totalRuns,"run")
      : last.totalRuns===0?"(?:a dot ball|no runs|0 runs)":count(last.totalRuns,"run");
    const bat=!extra && !last.isWicket && last.batterRuns===last.totalRuns
      ? "|the (?:batter|batsman) scored "+count(last.batterRuns,"run")+" (?:on|off) the last (?:ball|delivery)" : "";
    return {...fact("Last delivery",value),subject:"The last delivery",
      wording:sentence("the last (?:ball|delivery) (?:was|yielded|produced|resulted in|went for|brought) "+event+bat)};
  }
  if (/^(recent|last( six| 6)?) (balls|deliveries)$/.test(q)) {
    const list = rows.slice(-6).map(b=>b.isWicket?"W":b.totalRuns+(b.extraType==="WIDE"?"wd":b.extraType==="NO_BALL"?"nb":""));
    return fact("Recent delivery sequence",list.join(", ") || "no deliveries yet");
  }
  if (/^(first |second |current )?innings( performance| score| summary)?$|^match (summary|stats|statistics)$/.test(q)) {
    if (q.startsWith("first") && m.firstInningsRuns!==null) return fact("First innings total",String(m.firstInningsRuns));
    if (q.startsWith("second") && m.currentInnings!==2) return;
    return fact("Innings summary",(m.firstInningsRuns===null?"":"first innings "+m.firstInningsRuns+", ")+
      "innings "+m.currentInnings+" at "+score+" after "+overs+" overs");
  }
  if (/^(who won( the match)?|(match )?result|winner)$/.test(q))
    return {label:"Result",value:"",local:true,answers:[result(m)??"This match is still in progress."]};
}

export async function answer(f:Fact,generate?:Generate) {
  if (!f.local && generate) {
    try {
      const style=f.subject ? 'Start with "'+f.subject+'". ' : "";
      const text = (await generate("ask","Answer in one short sentence using only this cricket fact. Keep all numbers exactly. "+style+f.label+": "+f.value+".",AbortSignal.timeout(5000))).trim();
      if (f.wording?.test(text)) {
        const {leaders}=f;
        const verified=leaders ? text.replace(/^(?:Player X|The leaders)/i,()=>leaders) : text;
        return {answer:verified,source:"ai"};
      }
      if (!f.leaders && f.answers.some(a=>a.toLowerCase()===text.toLowerCase())) return {answer:text,source:"ai"};
    } catch { /* Return verified local facts if AI is unavailable. */ }
  }
  return {answer:f.answers[0]!,source:"fallback"};
}

export function askRouter(generate?:Generate,read=snapshot) {
  const router = Router();
  const cache = new Map<string,ReturnType<typeof answer>>();
  router.post("/:id/ask",rateLimit({validate:{xForwardedForHeader:false},limit:10,windowMs:60000,standardHeaders:true,legacyHeaders:false,
    message:{error:"Too many questions. Please try again shortly."}}),async(req,res)=>{
    const parsed = body.safeParse(req.body);
    const id = req.params.id;
    if (!parsed.success || typeof id!=="string" || !/^[\w-]{1,128}$/.test(id) || Object.keys(req.query).length) {
      res.status(400).json({error:"Invalid question or match."}); return;
    }
    const state = await read(id);
    if (!state) {res.status(404).json({error:"Match not found."});return;}
    const {match,balls} = state;
    const meta = {cycle:match.cycle,asOfSeq:match.lastSeq};
    res.set("Cache-Control","no-store");
    const f = facts(parsed.data.question,match,balls);
    if (!f) {
      res.json({...meta,grounded:false,source:"fallback",answer:"I can only answer questions about recorded match data. Try the score, wickets or recent deliveries."});
      return;
    }
    const key = JSON.stringify([id,meta,f]);
    let pending = cache.get(key);
    if (!pending) {
      pending = answer(f,generate);
      cache.set(key,pending);
      if (cache.size>128) cache.delete(cache.keys().next().value!);
    }
    res.json({...meta,grounded:true,...await pending});
  });
  return router;
}

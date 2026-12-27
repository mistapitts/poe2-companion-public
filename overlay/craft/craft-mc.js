'use strict';

const { policyEdges,firstTrialEdges,FINISHED }=require('./craft-engine-core');
const { countBits,hitMask,fail,BLOOD }=require('./craft-rules');

function random(seed) {
  let x=(seed>>>0)||1;
  return () => {
    x^=x<<13; x^=x>>>17; x^=x<<5;
    return (x>>>0)/4294967296;
  };
}
function percentile(sorted,p) {
  const n=sorted[Math.max(0,Math.ceil(sorted.length*p)-1)];
  return Number.isFinite(n)?n:null;
}
function sampleRisk(solved,{ trials=20000,seed=262026,maxClicks=4500,tick=()=>{},firstEdges=firstTrialEdges(solved) }={}) {
  if(!Number.isInteger(trials)||trials<1||trials>20000||!Number.isInteger(maxClicks)||maxClicks<1||maxClicks>4500) {
    fail('INPUT','Check the number of simulated crafting attempts.');
  }
  const edgeCache=new Map(), cacheLimit=4096, rowCap=1024;
  const matNames=[], matIdByName=new Map();
  const matId=name=>{
    let id=matIdByName.get(name);
    if(id===undefined){ id=matNames.length; matNames.push(name); matIdByName.set(name,id); }
    return id;
  };
  const compileEdges=(edges, u14=false)=>edges.map(e=>({
    to:e.to, p:e.p, cost:e.cost, gross:e.gross??e.cost, reset:Boolean(e.reset), click:e.click, u14,
    matIds:(e.materials||[]).map(m=>[matId(m.name),m.count]),
  }));
  const firstAction=solved.initialDecision?solved.actions[solved.initialDecision.p]:solved.actions[solved.policy[solved.start]];
  const firstU14=Boolean(firstAction?.check?.includes('U14')||(firstAction?.kind==='forge'&&(solved.root||solved.states.get(solved.start)).slots.some(s=>s&BLOOD)));
  const compiledFirst=firstEdges!==null?compileEdges(firstEdges,firstU14):null;
  const hitBits=new Int8Array(solved.states.size).fill(-1);
  const hitOf=idx=>{
    let h=hitBits[idx];
    if(h<0){ h=countBits(hitMask(solved.model,solved.states.get(idx).slots)); hitBits[idx]=h; }
    return h;
  };
  const counts=[];
  const costs=new Float64Array(trials);
  const partialCosts=new Float64Array(trials);
  const doneFlags=new Uint8Array(trials);
  let finished=0,inside=0,truncatedUnderBudget=0,baseSum=0,total=0,bestAt20=0,nearFailures=0,lateSampleCount=0,failureCount=0,usesU14=false;
  const source=solved.start, goalCount=solved.model.goals.length;
  const budget=solved.cap;
  const edgeList=i=>{
    const saved=edgeCache.get(i);
    if(saved) return saved;
    const raw=policyEdges(solved,i);
    const act=solved.actions[solved.policy[i]];
    const u14=Boolean(act?.check?.includes('U14')||(act?.kind==='forge'&&solved.states.get(i).slots.some(s=>s&BLOOD)));
    const compiled=compileEdges(raw,u14);
    if(compiled.length<=rowCap) {
      if(edgeCache.size>=cacheLimit) edgeCache.delete(edgeCache.keys().next().value);
      edgeCache.set(i,compiled);
    }
    return compiled;
  };
  let usesBuf=new Uint32Array(64);
  const touched=[];
  function run(trial, keepTrace=false) {
    const rng=random((seed^(Math.imul(trial+1,0x9e3779b9)))>>>0);
    let i=source,cost=0,gross=0,bases=1,best=0,late=false,near20=false;
    const trace=[];
    touched.length=0;
    let numClicks=0;
    while(i>=0 && solved.policy[i]!==FINISHED && numClicks<maxClicks) {
      if((numClicks&15)===0) tick();
      const edges=numClicks++===0&&compiledFirst!==null?compiledFirst:edgeList(i);
      if(!edges.length)break;
      let target=rng(),picked=null;
      for(let eIdx=0;eIdx<edges.length;eIdx++){
        const edge=edges[eIdx];
        target-=edge.p;
        if(target<0){picked=edge;break;}
      }
      if(!picked&&target<1e-8)picked=edges[edges.length-1];
      if(!picked)fail('UNVERIFIED_TRANSITION','The possible results did not add up correctly.');
      if(picked.u14)usesU14=true;
      cost+=picked.cost; gross+=picked.gross;
      if(picked.reset)bases++;
      if(!keepTrace) {
        if(matNames.length>usesBuf.length){ const nextBuf=new Uint32Array(matNames.length*2); nextBuf.set(usesBuf); usesBuf=nextBuf; }
        const mids=picked.matIds;
        for(let m=0;m<mids.length;m++){
          const mid=mids[m][0], cnt=mids[m][1];
          if(usesBuf[mid]===0) touched.push(mid);
          usesBuf[mid]+=cnt;
        }
      } else if(trace.length<120) {
        trace.push({click:picked.click,total:cost});
      }
      i=picked.to;
      const hit=i<0?goalCount:hitOf(i);
      if(hit>best)best=hit;
      if(!late&&gross>=budget*0.8){ late=true; near20=best>=Math.max(1,goalCount-1); }
    }
    const done=i<0||(i>=0&&solved.policy[i]===FINISHED);
    return { cost:done?cost:Infinity,partialCost:cost,gross,done,best,bases,late,near20,trace };
  }
  for(let t=0;t<trials;t++){
    const row=run(t);
    costs[t]=row.cost; partialCosts[t]=row.partialCost; doneFlags[t]=row.done?1:0; baseSum+=row.bases;
    finished+=Number(row.done);
    if(row.done)total+=row.cost;
    const success=row.done&&row.gross<=budget;
    if(!row.done&&row.gross<=budget)truncatedUnderBudget++;
    inside+=Number(success);
    if(!success){failureCount++;nearFailures+=Number(row.best>=Math.max(1,goalCount-1));}
    if(row.late){lateSampleCount++;bestAt20+=Number(row.near20);}
    for(let k=0;k<touched.length;k++){
      const mid=touched[k];
      if(!counts[mid]) counts[mid]=new Uint32Array(trials);
      counts[mid][t]=usesBuf[mid];
      usesBuf[mid]=0;
    }
  }
  // Keep sample order separately so practice traces replay the seed of an
  // actual representative sample, not a synthetic fabricated outcome.
  const truncatedTrials=trials-finished;
  const sorted=costs.slice().sort();
  const sortedLo=truncatedTrials>0?partialCosts.slice().sort():sorted;
  const exactCostPct=p=>{
    const hi=percentile(sorted,p);
    if(truncatedTrials===0)return hi;
    const lo=percentile(sortedLo,p);
    return hi!==null&&lo===hi?hi:null;
  };
  const median=exactCostPct(.5),p90=exactCostPct(.9);
  const representative=target=>{
    if(target===null)return null;
    let chosen=0,delta=Infinity;
    for(let i=0;i<costs.length;i++)if(Math.abs(costs[i]-target)<delta){delta=Math.abs(costs[i]-target);chosen=i;}
    const replay=run(chosen,true);
    return { cost:replay.cost, steps:replay.trace, truncated:replay.trace.length===120 };
  };
  const materialCounts={};
  const finBuf=truncatedTrials>0?new Uint32Array(finished):null;
  for(let mid=0;mid<matNames.length;mid++){
    const c=counts[mid];
    if(!c)continue;
    let sum=0, used=0, fi=0;
    for(let t=0;t<trials;t++){
      const q=c[t]; sum+=q; if(q>0)used++;
      if(finBuf&&doneFlags[t])finBuf[fi++]=q;
    }
    c.sort();
    let med, p90m;
    if(truncatedTrials===0) {
      med=percentile(c,.5); p90m=percentile(c,.9);
    } else {
      finBuf.sort();
      const exactMatPct=p=>{
        const idx=Math.max(0,Math.ceil(trials*p)-1);
        if(idx>=finished)return null;
        const lo=c[idx], hi=finBuf[idx];
        return lo===hi?lo:null;
      };
      med=exactMatPct(.5); p90m=exactMatPct(.9);
    }
    materialCounts[matNames[mid]]={
      median:med, p90:p90m, average:truncatedTrials===0?sum/trials:null,
      usePct:100*used/trials, ...(truncatedTrials>0?{incomplete:true}:{}),
    };
  }
  return {
    trials,seed,finished,truncatedTrials,average:finished===trials?total/trials:null,
    middle_half:[exactCostPct(.25),exactCostPct(.75)],
    half_below:median,
    one_in_ten_above:p90,p95:exactCostPct(.95),
    insideBudgetPct:!usesU14&&Number.isFinite(budget)&&truncatedUnderBudget===0?100*inside/trials:null,
    ...(usesU14?{usesUnverifiedOdds:true}:{}),
    expectedBases:finished===trials?baseSum/trials:null,materialCounts,
    bestSoFar:{ atBudgetLeftPct:20, pctAtThreshold:lateSampleCount?100*bestAt20/lateSampleCount:null,
      pctInUnfinishedOrOverBudget:failureCount?100*nearFailures/failureCount:null },
    practiceRun:{ average:representative(median), unlucky:representative(p90) },
  };
}

module.exports={random,percentile,sampleRisk};

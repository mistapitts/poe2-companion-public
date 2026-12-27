'use strict';

const { policyEdges,firstTrialEdges,FINISHED }=require('./craft-engine-core');
const { countBits,hitMask,fail }=require('./craft-rules');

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
  const edgeCache=new Map(), cacheLimit=96, rowCap=96;
  const counts=new Map();
  const costs=new Float64Array(trials);
  let finished=0,inside=0,baseSum=0,total=0,bestAt20=0,nearFailures=0,lateSampleCount=0,failureCount=0;
  const source=solved.start, goalCount=solved.model.goals.length;
  const budget=solved.cap;
  const edgeList=i=>{
    const saved=edgeCache.get(i);
    if(saved) return saved;
    const edges=policyEdges(solved,i);
    if(edges.length<=rowCap) {
      if(edgeCache.size>=cacheLimit) edgeCache.delete(edgeCache.keys().next().value);
      edgeCache.set(i,edges);
    }
    return edges;
  };
  function run(trial, keepTrace=false) {
    const rng=random((seed^(Math.imul(trial+1,0x9e3779b9)))>>>0);
    let i=source,cost=0,gross=0,bases=1,best=0,late=false,near20=false;
    const uses=new Map(), trace=[];
    let numClicks=0;
    while(i>=0 && solved.policy[i]!==FINISHED && numClicks<maxClicks) {
      tick();
      const edges=numClicks++===0&&firstEdges!==null?firstEdges:edgeList(i);
      if(!edges.length)break;
      let target=rng(),picked=null;
      for(const edge of edges){target-=edge.p;if(target<0){picked=edge;break;}}
      if(!picked&&target<1e-8)picked=edges.at(-1);
      if(!picked)fail('UNVERIFIED_TRANSITION','The possible results did not add up correctly.');
      cost+=picked.cost; gross+=picked.gross??picked.cost;
      if(picked.reset)bases++;
      for(const m of picked.materials) uses.set(m.name,(uses.get(m.name)||0)+m.count);
      if(keepTrace&&trace.length<120)trace.push({click:picked.click,total:cost});
      i=picked.to;
      const hit=i<0?goalCount:countBits(hitMask(solved.model,solved.states.get(i).slots));
      best=Math.max(best,hit);
      if(!late&&gross>=budget*0.8){ late=true; near20=best>=Math.max(1,goalCount-1); }
    }
    const done=i<0||(i>=0&&solved.policy[i]===FINISHED);
    return { cost:done?cost:Infinity,gross,done,best,bases,uses,late,near20,trace };
  }
  for(let t=0;t<trials;t++){
    const row=run(t);
    costs[t]=row.cost; baseSum+=row.bases;
    finished+=Number(row.done);
    if(row.done)total+=row.cost;
    const success=row.done&&row.gross<=budget;
    inside+=Number(success);
    if(!success){failureCount++;nearFailures+=Number(row.best>=Math.max(1,goalCount-1));}
    if(row.late){lateSampleCount++;bestAt20+=Number(row.near20);}
    for(const [name,q] of row.uses){
      if(!counts.has(name)) counts.set(name,new Uint32Array(trials));
      counts.get(name)[t]=q;
    }
  }
  // Keep sample order separately so practice traces replay the seed of an
  // actual representative sample, not a synthetic fabricated outcome.
  const sorted=costs.slice().sort(),median=percentile(sorted,.5),p90=percentile(sorted,.9);
  const representative=target=>{
    if(target===null)return null;
    let chosen=0,delta=Infinity;
    for(let i=0;i<costs.length;i++)if(Math.abs(costs[i]-target)<delta){delta=Math.abs(costs[i]-target);chosen=i;}
    const replay=run(chosen,true);
    return { cost:replay.cost, steps:replay.trace, truncated:replay.trace.length===120 };
  };
  const materialCounts=Object.fromEntries([...counts].map(([name,c])=>{
    let sum=0, used=0;
    for(const q of c){sum+=q;if(q>0)used++;}
    c.sort();
    return [name,{median:percentile(c,.5),p90:percentile(c,.9),average:sum/trials,usePct:100*used/trials}];
  }));
  return {
    trials,seed,finished,truncatedTrials:trials-finished,average:finished===trials?total/trials:null,
    middle_half:[percentile(sorted,.25),percentile(sorted,.75)],half_below:median,
    one_in_ten_above:p90,p95:percentile(sorted,.95),insideBudgetPct:Number.isFinite(budget)?100*inside/trials:null,
    expectedBases:finished===trials?baseSum/trials:null,materialCounts,
    bestSoFar:{ atBudgetLeftPct:20, pctAtThreshold:lateSampleCount?100*bestAt20/lateSampleCount:null,
      pctInUnfinishedOrOverBudget:failureCount?100*nearFailures/failureCount:null },
    practiceRun:{ average:representative(median), unlucky:representative(p90) },
  };
}

module.exports={random,percentile,sampleRisk};

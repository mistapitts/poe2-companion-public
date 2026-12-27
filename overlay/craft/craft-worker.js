'use strict';

const { isMainThread,parentPort,workerData }=require('node:worker_threads');
const { performance }=require('node:perf_hooks');
const { solveCraft,stepCard,makeBudget,firstTrialEdges }=require('./craft-engine-core');
const { createCraftWeights }=require('./craft-weights');
const { sampleRisk }=require('./craft-mc');
const { rankedPlans,marketGuards,banPrice,shorterShopping }=require('./craft-variants');
const { fail }=require('./craft-rules');

const CANCEL=0, BLOCKED=1;
function errorReceipt(error) {
  return {ok:false,code:typeof error?.code==='string'?error.code:'UNAVAILABLE',
    error:error?.code ? error.message : 'Craft Helper could not finish this plan.'};
}
function startWorker(port,meta) {
  const signal=new Int32Array(meta.signal);
  const weights=createCraftWeights({userData:meta.userData});
  let active=null, request=null, fastPrevious=null, recentCounts=null;
  const emit=(id,event,body)=>port.postMessage({id,event,...body});
  function checkpoint(refining){
    const t=performance.now();
    if(Atomics.load(signal,CANCEL))fail('CANCELLED','A newer craft request replaced this plan.');
    if(refining)while(Atomics.load(signal,BLOCKED)){
      if(Atomics.load(signal,CANCEL))fail('CANCELLED','A newer craft request replaced this plan.');
      Atomics.wait(signal,BLOCKED,1);
    }
    if(Atomics.load(signal,CANCEL))fail('CANCELLED','A newer craft request replaced this plan.');
    return performance.now()-t;
  }
  function settings(refining){
    return {slim:meta.slim===true,weightProvider:weights,tick:makeBudget({
      slim:meta.slim===true,check:()=>checkpoint(refining),maxMs:refining?115000:12000,
    })};
  }
  function plan(id, next) {
    checkpoint(false);
    const warm=fastPrevious;
    request=next;
    recentCounts=null;
    const effectivePrices=Object.fromEntries(Object.entries(request.prices).map(([name,q])=>{
      if(!q||typeof q!=='object'||!(q.thin===true || (Number.isFinite(q.units)&&q.units<20)))return [name,q];
      return [name,{...q,buy:Math.max(q.buy*2,q.high||0),thin:true}];
    }));
    const effective={...request,prices:effectivePrices};
    let fast;
    try {
      fast=solveCraft(effective,{...settings(false),coarse:true,
        warmPolicy:warm?.request.priceHour!==request.priceHour&&warm?.request.planShape===request.planShape&&warm.coarse
          ? warm.policy : undefined});
      fast.coarse=true;
      fastPrevious={policy:fast.policy,coarse:true,request:fast.request};
      active=fast;
      emit(id,'first',{ok:true,refining:true,message:'Still working out the best price', step:stepCard(fast)});
    }catch(error){
      if (!['OVER_BUDGET','UNREACHABLE','NO_CONVERGENCE'].includes(error.code))throw error;
      emit(id,'progress',{ok:false,refining:true,code:error.code,message:'Still working out the best price'});
    }
    checkpoint(true);
    let refined;
    try {
      refined=solveCraft(effective,{...settings(true),coarseX:fast?.X});
      active=refined;
      emit(id,'refined',{ok:true,refining:true,step:stepCard(refined),stats:refined.stats});
    }catch(error){
      if(!fast) throw error;
      if(error.code==='CANCELLED')throw error;
      const receipt=errorReceipt(error);
      emit(id,'result',{...receipt,refining:false,partial:true,step:stepCard(fast)});
      return;
    }
    try {
      const options=settings(true);
      let adjusted=request, saved=sampleRisk(refined,{tick:options.tick,firstEdges:firstTrialEdges(refined)});
      const notes=marketGuards(saved.materialCounts,request.prices);
      const raised={...effectivePrices};
      for(const row of notes) {
        const q=request.prices[row.name];
        const price=typeof q==='number'?q:q?.buy??q?.buyPrice??q?.exalted??q?.price;
        if(!Number.isFinite(price))continue;
        raised[row.name]={ ...q,buy:Math.max(price,row.highPrice||0,price*row.stressMultiplier) };
      }
      if(notes.some(row=>row.batch&&row.highPrice!=null&&row.highPrice>(effectivePrices[row.name]?.buy??Infinity))){
        adjusted={...request,prices:raised};
        const stress=solveCraft(adjusted,options);
        const risk=sampleRisk(stress,{tick:options.tick,firstEdges:firstTrialEdges(stress)});
        // If a thin material stops being the best play at double price,
        // publish the stressed plan instead of the unstressed suggestion.
        active=stress;saved=risk;
      }
      recentCounts=saved.materialCounts;
      const card=stepCard(active);
      emit(id,'result',{ok:true,refining:false,step:card,risk:card.budgetWarning?null:saved,marketNotes:notes,
        stats:options.tick.stats(),partial:false});
    }catch(error){
      if(error.code==='CANCELLED')throw error;
      emit(id,'result',{...errorReceipt(error),refining:false,step:stepCard(active),partial:true});
    }
  }
  port.on('message', msg=>{
    if(!msg||typeof msg.id!=='string')return;
    try {
      switch(msg.type){
        case 'plan': plan(msg.id,msg.request); break;
        case 'step':
          if(!active)fail('REPLAN_REQUIRED','Make a new plan before checking the next roll.');
          emit(msg.id,'reply',{ok:true,step:stepCard(active,msg.item)}); break;
        case 'variant': {
          if(!active||!request)fail('REPLAN_REQUIRED','Make a new plan before comparing alternatives.');
          checkpoint(true);
          const options=settings(true);
          const result=msg.kind==='ban'?banPrice(active,active.request,msg.material,options):
            msg.kind==='shorter'?shorterShopping(active,active.request,recentCounts,options):
              rankedPlans(active,active.request,{options});
          emit(msg.id,'reply',{ok:true,result});break;
        }
        case 'cancel':
          active=null;request=null;port.close();break;
        default: break;
      }
    } catch(error) {
      emit(msg.id,msg.type==='plan'?'result':'reply',{...errorReceipt(error),refining:false});
    }
  });
}
if(!isMainThread)startWorker(parentPort,workerData);
module.exports={ CANCEL,BLOCKED,startWorker,errorReceipt };

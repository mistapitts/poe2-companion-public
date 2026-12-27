'use strict';

const { isMainThread,parentPort,workerData }=require('node:worker_threads');
const { performance }=require('node:perf_hooks');
const { solveCraft,stepCard,makeBudget,firstTrialEdges }=require('./craft-engine-core');
const { createCraftWeights }=require('./craft-weights');
const { sampleRisk }=require('./craft-mc');
const { rankedPlans,marketGuards,banPrice,shorterShopping }=require('./craft-variants');
const { fail }=require('./craft-rules');

const CANCEL=0, BLOCKED=1, STEP_REQ=2;
function errorReceipt(error) {
  return {ok:false,code:typeof error?.code==='string'?error.code:'UNAVAILABLE',
    error:error?.code ? error.message : 'Craft Helper could not finish this plan.'};
}
function startWorker(port,meta) {
  const signal=new Int32Array(meta.signal);
  const weights=createCraftWeights({userData:meta.userData});
  let active=null, request=null, fastPrevious=null, recentCounts=null, pendingLord=null, pendingUpgrade=null, lastItem=null, initialItem=null, initialLord=null, initialUpgrade=null;
  const upgradeHintOf=()=>pendingUpgrade?{side:pendingUpgrade.side,id:pendingUpgrade.id}:null;
  const emit=(id,event,body)=>port.postMessage({id,event,...body});
  function checkpoint(refining){
    const t=performance.now();
    if(Atomics.load(signal,CANCEL))fail('CANCELLED','A newer craft request replaced this plan.');
    if(refining&&Atomics.load(signal,STEP_REQ))fail('STEP_INTERRUPT','A pasted item check took priority.');
    if(refining)while(Atomics.load(signal,BLOCKED)){
      if(Atomics.load(signal,CANCEL))fail('CANCELLED','A newer craft request replaced this plan.');
      if(Atomics.load(signal,STEP_REQ))fail('STEP_INTERRUPT','A pasted item check took priority.');
      Atomics.wait(signal,BLOCKED,1);
    }
    if(Atomics.load(signal,CANCEL))fail('CANCELLED','A newer craft request replaced this plan.');
    if(refining&&Atomics.load(signal,STEP_REQ))fail('STEP_INTERRUPT','A pasted item check took priority.');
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
      if(name.toLowerCase()==='exalted orb')return [name,q];
      if(!q||typeof q!=='object'||!(q.thin===true || (Number.isFinite(q.units)&&q.units<20)))return [name,q];
      return [name,{...q,buy:Math.max(q.buy*2,q.high||0),thin:true}];
    }));
    const applyPendingHints = (itemObj) => {
      if (!itemObj?.mods?.length) return itemObj;
      let mods = itemObj.mods;
      if (mods.some(m => m.unrevealed && !m.lord)) {
        const hint = request.lordHint || (pendingLord && pendingLord.baseId === request.baseId && pendingLord.itemLevel === request.itemLevel ? pendingLord : null);
        if (hint) {
          const wantSide = hint.side === 0 ? 'prefix' : hint.side === 1 ? 'suffix' : null;
          mods = mods.map(m => m.unrevealed && !m.lord && (!wantSide || m.side === wantSide) ? { ...m, lord: hint.lord } : m);
        }
      }
      if (mods.some(m => m.mark === 'upgrading' && !m.upgradedFromId)) {
        const uh = request.upgradeHint || (pendingUpgrade && pendingUpgrade.baseId === request.baseId && pendingUpgrade.itemLevel === request.itemLevel ? pendingUpgrade : null);
        if (uh) {
          mods = mods.map(m => m.mark === 'upgrading' && !m.upgradedFromId && (!uh.side || m.side === uh.side) ? { ...m, upgradedFromId: uh.id } : m);
        }
      }
      return mods === itemObj.mods ? itemObj : { ...itemObj, mods };
    };
    const effectiveItem = applyPendingHints(request.item);
    const effective={...request,item:effectiveItem,prices:effectivePrices};
    lastItem = effectiveItem;
    initialItem = effectiveItem;
    const preserveHints = (card, itemObj) => {
      if (card?.click?.lord) {
        pendingLord = { baseId: request.baseId, itemLevel: request.itemLevel, side: card.click.side, lord: card.click.lord };
      } else if (itemObj?.mods?.some(m => m.unrevealed)) {
        const u = itemObj.mods.find(m => m.unrevealed && m.lord);
        if (u) pendingLord = { baseId: request.baseId, itemLevel: request.itemLevel, side: u.side === 'prefix' ? 0 : 1, lord: u.lord };
        else if (pendingLord && (pendingLord.baseId !== request.baseId || pendingLord.itemLevel !== request.itemLevel)) pendingLord = null;
      } else {
        pendingLord = null;
      }
      if (/^Sanguar (?:Resin|Thread|Oil)$/i.test(card?.click?.use || '') && itemObj?.mods?.length) {
        const eligible = itemObj.mods.filter(m => m.id && !m.fractured && !m.unrevealed && !m.mark);
        if (eligible.length === 1) {
          pendingUpgrade = { baseId: request.baseId, itemLevel: request.itemLevel, side: eligible[0].side, id: eligible[0].id };
        }
      } else if (itemObj?.mods?.some(m => m.mark === 'upgrading' && m.upgradedFromId)) {
        const um = itemObj.mods.find(m => m.mark === 'upgrading' && m.upgradedFromId);
        pendingUpgrade = { baseId: request.baseId, itemLevel: request.itemLevel, side: um.side, id: um.upgradedFromId };
      } else if (!itemObj?.mods?.some(m => m.mark === 'upgrading')) {
        pendingUpgrade = null;
      }
      initialLord = pendingLord;
      initialUpgrade = pendingUpgrade;
    };
    let fast;
    const hasHiddenOrMark=Boolean(effective.item?.mods?.some(m=>m.unrevealed||m.mark));
    const hasExclusiveGoal=Boolean(effective.goals?.some(g=>Array.isArray(g.modIds)&&g.modIds.length));
    const hasBasicOrb=Object.keys(effectivePrices).some(k=>/^(?:Greater |Perfect )?(?:Orb of Transmutation|Exalted Orb|Regal Orb|Orb of Alchemy)$/i.test(k));
    try {
      fast=solveCraft(effective,{...settings(false),coarse:true,fastStarter:!hasHiddenOrMark&&!hasExclusiveGoal&&hasBasicOrb,
        warmPolicy:warm?.request.priceHour!==request.priceHour&&warm?.request.planShape===request.planShape&&warm.coarse
          ? warm.policy : undefined});
      fast.coarse=true;
      fastPrevious={policy:fast.policy,coarse:true,request:fast.request};
      active=fast;
      const firstCard=stepCard(fast);
      preserveHints(firstCard, effectiveItem);
      emit(id,'first',{ok:true,refining:true,message:'Still working out the best price', step:firstCard,
        ...(upgradeHintOf()?{upgradeHint:upgradeHintOf()}:{})});
    }catch(error){
      if (!['OVER_BUDGET','UNREACHABLE','NO_CONVERGENCE'].includes(error.code))throw error;
      emit(id,'progress',{ok:false,refining:true,code:error.code,message:'Still working out the best price'});
    }
    try {
      checkpoint(true);
    }catch(error){
      if(error.code==='STEP_INTERRUPT'&&fast){
        Atomics.store(signal,STEP_REQ,0);
        emit(id,'result',{ok:true,refining:false,partial:true,step:stepCard(fast),
          ...(upgradeHintOf()?{upgradeHint:upgradeHintOf()}:{})});
        return;
      }
      throw error;
    }
    let refined;
    try {
      refined=solveCraft(effective,{...settings(true),coarseX:fast?.hasWhite?fast.X:undefined});
      active=refined;
      const refCard=stepCard(refined);
      preserveHints(refCard, effectiveItem);
      emit(id,'refined',{ok:true,refining:true,step:refCard,stats:refined.stats,
        ...(upgradeHintOf()?{upgradeHint:upgradeHintOf()}:{})});
    }catch(error){
      if(error.code==='STEP_INTERRUPT'&&fast){
        Atomics.store(signal,STEP_REQ,0);
        emit(id,'result',{ok:true,refining:false,partial:true,step:stepCard(fast),
          ...(upgradeHintOf()?{upgradeHint:upgradeHintOf()}:{})});
        return;
      }
      if(!fast) throw error;
      if(error.code==='CANCELLED')throw error;
      const receipt=errorReceipt(error);
      emit(id,'result',{...receipt,refining:false,partial:false});
      return;
    }
    try {
      const options=settings(true);
      let adjusted=effective, saved=sampleRisk(refined,{tick:options.tick,firstEdges:firstTrialEdges(refined)});
      const notes=marketGuards(saved.materialCounts,request.prices);
      const raised={...effectivePrices};
      for(const row of notes) {
        const q=request.prices[row.name];
        const price=typeof q==='number'?q:q?.buy??q?.buyPrice??q?.exalted??q?.price;
        if(!Number.isFinite(price))continue;
        raised[row.name]={ ...q,buy:Math.max(price,row.highPrice||0,price*row.stressMultiplier) };
      }
      if(notes.some(row=>row.batch&&row.highPrice!=null&&row.highPrice>(effectivePrices[row.name]?.buy??Infinity))){
        adjusted={...effective,prices:raised};
        const stress=solveCraft(adjusted,{...options,coarseX:refined.hasWhite?refined.X*1.5:undefined});
        const risk=sampleRisk(stress,{tick:options.tick,firstEdges:firstTrialEdges(stress)});
        // If a thin material stops being the best play at double price,
        // publish the stressed plan instead of the unstressed suggestion.
        active=stress;saved=risk;
      }
      recentCounts=saved.materialCounts;
      const card=stepCard(active);
      preserveHints(card, effectiveItem);
      emit(id,'result',{ok:true,refining:false,step:card,risk:card.budgetWarning?null:saved,marketNotes:notes,
        stats:options.tick.stats(),partial:false,...(upgradeHintOf()?{upgradeHint:upgradeHintOf()}:{})});
    }catch(error){
      if(error.code==='STEP_INTERRUPT'){
        Atomics.store(signal,STEP_REQ,0);
        emit(id,'result',{ok:true,refining:false,step:stepCard(active),partial:true});
        return;
      }
      if(error.code==='CANCELLED')throw error;
      emit(id,'result',{...errorReceipt(error),refining:false,step:stepCard(active),partial:true});
    }
  }
  port.on('message', msg=>{
    if(!msg||typeof msg.id!=='string')return;
    try {
      switch(msg.type){
        case 'plan': plan(msg.id,msg.request); break;
        case 'step': {
          Atomics.store(signal,STEP_REQ,0);
          if(!active)fail('REPLAN_REQUIRED','Make a new plan before checking the next roll.');
          let stepItem=msg.item;
          if(pendingLord&&stepItem?.mods?.some(m=>m.unrevealed&&!m.lord)) {
            const wantSide=pendingLord.side===0?'prefix':pendingLord.side===1?'suffix':null;
            stepItem={...stepItem,mods:stepItem.mods.map(m=>m.unrevealed&&!m.lord&&(!wantSide||m.side===wantSide)?{...m,lord:pendingLord.lord}:m)};
          }
          if(stepItem?.mods?.some(m=>m.mark==='upgrading'&&!m.upgradedFromId)) {
            let inferred=pendingUpgrade;
            if(!inferred&&lastItem?.mods?.length) {
              const curIds=new Set(stepItem.mods.filter(m=>m.id).map(m=>m.id));
              const gone=lastItem.mods.filter(m=>m.id&&!m.fractured&&!m.mark&&!curIds.has(m.id));
              if(gone.length===1) inferred={baseId:request?.baseId,itemLevel:request?.itemLevel,side:gone[0].side,id:gone[0].id};
            }
            if(inferred) {
              stepItem={...stepItem,mods:stepItem.mods.map(m=>m.mark==='upgrading'&&!m.upgradedFromId&&(!inferred.side||m.side===inferred.side)?{...m,upgradedFromId:inferred.id}:m)};
              pendingUpgrade=inferred;
            }
          }
          const nextCard=stepCard(active,stepItem);
          lastItem=stepItem;
          if(nextCard.click?.lord) {
            pendingLord={baseId:request?.baseId,itemLevel:request?.itemLevel,side:nextCard.click.side,lord:nextCard.click.lord};
          } else if(!stepItem?.mods?.some(m=>m.unrevealed)) {
            pendingLord=null;
          }
          if(/^Sanguar (?:Resin|Thread|Oil)$/i.test(nextCard.click?.use||'')&&stepItem?.mods?.length) {
            const eligible=stepItem.mods.filter(m=>m.id&&!m.fractured&&!m.unrevealed&&!m.mark);
            pendingUpgrade=eligible.length===1?{baseId:request?.baseId,itemLevel:request?.itemLevel,side:eligible[0].side,id:eligible[0].id}:null;
          } else if(!stepItem?.mods?.some(m=>m.mark==='upgrading')) {
            pendingUpgrade=null;
          }
          emit(msg.id,'reply',{ok:true,step:nextCard,...(upgradeHintOf()?{upgradeHint:upgradeHintOf()}:{})}); break;
        }
        case 'resetStep': {
          lastItem=initialItem;
          pendingLord=initialLord;
          pendingUpgrade=initialUpgrade;
          break;
        }
        case 'variant': {
          if(!active||!request)fail('REPLAN_REQUIRED','Make a new plan before comparing alternatives.');
          try {
            checkpoint(true);
            const options={...settings(true),makeVariantTick:()=>makeBudget({slim:meta.slim===true,check:()=>checkpoint(true),maxMs:15000})};
            const currentItem=lastItem&&lastItem!==initialItem?lastItem:null;
            const result=msg.kind==='ban'?banPrice(active,active.request,msg.material,{...options,currentItem}):
              msg.kind==='shorter'?shorterShopping(active,active.request,recentCounts,options):
                rankedPlans(active,active.request,{options});
            emit(msg.id,'reply',{ok:true,result});
          } catch (error) {
            if(error.code==='STEP_INTERRUPT') {
              // Keep STEP_REQ armed until the queued step message actually runs so back-to-back comparisons all yield.
              emit(msg.id,'reply',{ok:false,code:'CANCELLED',error:'A pasted item check took priority.'});
              break;
            }
            throw error;
          }
          break;
        }
        case 'cancel':
          active=null;request=null;pendingLord=null;pendingUpgrade=null;lastItem=null;port.close();break;
        default: break;
      }
    } catch(error) {
      emit(msg.id,msg.type==='plan'?'result':'reply',{...errorReceipt(error),refining:false});
    }
  });
}
if(!isMainThread)startWorker(parentPort,workerData);
module.exports={ CANCEL,BLOCKED,startWorker,errorReceipt };

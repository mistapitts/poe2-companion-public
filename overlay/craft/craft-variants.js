'use strict';

const { key,fail }=require('./craft-rules');
const { solveCraft,stepCard,makeBudget }=require('./craft-engine-core');
const { sampleRisk }=require('./craft-mc');
const { batchStashRegex }=require('./craft-regex');

const goalKey=req=>JSON.stringify(req.goals);
const riskOf=(solved, options)=>sampleRisk(solved,{ tick:options?.tick || makeBudget(), ...options });
const availableAt = (req,g) => req.model.rows.filter(r=>r&&!r.virtual&&r.side===(g.side==='prefix'?0:1)&&
  r.level<=req.model.itemLevel&&g.families.includes(r.family)).map(r=>r.level);
function adjustGoal(solved,request,i,direction) {
  const goals=request.goals.map(x=>({...x}));
  const g=goals[i], current=g.minLevel||0;
  const list=[...new Set(availableAt(solved,g))].sort((a,b)=>a-b);
  const next=direction<0?list.filter(x=>x<current).at(-1):list.find(x=>x>current);
  if(next===undefined)return null;
  g.minLevel=next;
  return {...request,goals};
}
function finiteBuy(q) {
  const v=typeof q==='number'?q:q?.high ?? q?.highEnd ?? q?.buy ?? q?.buyPrice ?? q?.exalted;
  return Number.isFinite(v)&&v>=0?v:null;
}
const budgetOrder=(a,b)=>{
  if(!a.risk||!b.risk)return 0;
  if(a.risk.insideBudgetPct!==null&&b.risk.insideBudgetPct!==null)return b.risk.insideBudgetPct-a.risk.insideBudgetPct;
  if(a.risk.p95!==null&&b.risk.p95!==null)return a.risk.p95-b.risk.p95;
  return 0;
};
function poolVariants(best, request) {
  const result=[];
  const supplied=Array.isArray(request.runeChoices)?request.runeChoices.slice(0,5):[];
  for(const [i,g] of request.goals.entries()){
    if(request.goals.length>1){
      const down=adjustGoal(best,request,i,-1);
      if(down)result.push({ type:'safe', tradeoff:'one lower tier for '+(g.label||g.families[0]),request:down });
      result.push({type:'safe',tradeoff:'without '+(g.label||g.families[0]),request:{...request, goals:request.goals.filter((_,j)=>j!==i)}});
    }
    const higher=adjustGoal(best,request,i,1);
    if(higher)result.push({type:'higher',tradeoff:'a higher tier of '+(g.label||g.families[0]),request:higher});
    // Rune-covered goals must be proven by the already resolved total. Never
    // assume a rune value from its display name or take a socket-bound slot.
    for(const rune of supplied) {
      if(rune.goalIndex!==i||rune.socketFree!==true||rune.socketBound===true||rune.meetsTotal!==true||
          request.goals.length<2||typeof rune.material!=='string'||!/^Greater .+ Rune$/.test(rune.material)||
          (request.bans||[]).some(x=>key(x)===key(rune.material))) continue;
      const fixed=finiteBuy(request.prices?.[rune.material]);
      if(fixed===null)continue;
      result.push({type:'safe',tradeoff:'use '+rune.material+' instead of rolling '+(g.label||g.families[0]),
        fixed,request:{...request,goals:request.goals.filter((_,j)=>j!==i),budget:Number.isFinite(request.budget)?Math.max(0,request.budget-fixed):null}});
    }
  }
  for(const item of (request.halfDone||[]).slice(0,3)){
    if(!item?.item||!Number.isFinite(item.price)||item.price<0||item.price>=best.base+best.X)continue;
    result.push({type:'safe',tradeoff:'buy a partly finished item',fixed:item.price,
      request:{...request,item:item.item,budget:Number.isFinite(request.budget)?Math.max(0,request.budget-item.price):null }});
  }
  return result;
}
function withFixed(r,fixed=0){
  return { ...r, average:r.average===null?null:r.average+fixed,
    half_below:r.half_below===null?null:r.half_below+fixed, p95:r.p95===null?null:r.p95+fixed,
    one_in_ten_above:r.one_in_ten_above===null?null:r.one_in_ten_above+fixed,
    middle_half:r.middle_half.map(x=>x===null?null:x+fixed) };
}
function rankedPlans(best,request,{solve=solveCraft,options={},trials=20000}={}) {
  const first=stepCard(best);
  if(first.budgetWarning)return {plans:[{kind:'overall',title:'Best overall value',cost:null,risk:null,step:first}],nudges:[],unavailable:[],stashRegex:[]};
  const overall=riskOf(best,{trials,tick:options.tick||makeBudget()});
  const rows=[{kind:'overall',title:'Best overall value',cost:first.remaining.average??best.values[best.start],risk:overall,step:first}];
  const seen=new Set([goalKey(request)+'||0']);
  const candidates=[], nudges=[], rejected=[];
  for(const row of poolVariants(best,request)){
    const signature=goalKey(row.request)+'|'+JSON.stringify(row.request.item||null)+'|'+(row.fixed||0);
    if(seen.has(signature))continue;
    seen.add(signature);
    try {
      const vTick=typeof options.makeVariantTick==='function'?options.makeVariantTick():makeBudget({slim:options.slim===true,maxMs:15000});
      const vCoarseX=best.hasWhite?(row.type==='safe'?best.X*1.05:best.X*1.5):undefined;
      const calculated=solve(row.request,{...options,tick:vTick,coarseX:vCoarseX}), cost=calculated.values[calculated.start]+(row.fixed||0);
      if(row.type==='higher'&&cost<rows[0].cost*1.05) {nudges.push(row.tradeoff);continue;}
      const risk=withFixed(riskOf(calculated,{trials,tick:vTick}),row.fixed);
      if(row.type==='higher'&&risk.insideBudgetPct!==null&&risk.insideBudgetPct<25)continue;
      if(row.type==='safe'&&((risk.insideBudgetPct===null&&risk.p95===null)||budgetOrder({risk},rows[0])>=0))continue;
      candidates.push({...row,cost,risk,step:stepCard(calculated)});
    }catch(error){
      if(error.code==='CANCELLED'||error.code==='STEP_INTERRUPT') throw error;
      rejected.push({tradeoff:row.tradeoff,reason:error.code||'UNAVAILABLE'});
    }
  }
  const safe=candidates.filter(row=>row.type==='safe').sort(budgetOrder)[0];
  const high=candidates.filter(row=>row.type==='higher').sort((a,b)=>a.cost-b.cost)[0];
  if(safe)rows.push({kind:'safe',title:'Safest for your budget: '+safe.tradeoff,cost:safe.cost,risk:safe.risk,step:safe.step});
  if(high)rows.push({kind:'higher',title:'Higher ceiling: '+high.tradeoff,cost:high.cost,risk:high.risk,step:high.step});
  return { plans:rows, nudges, unavailable:rejected, stashRegex:batchStashRegex([best.model.base?.name],overall.expectedBases) };
}

function itemLevelOptions(options){
  const ordered=options.filter(r=>Number.isFinite(r.craftCost)&&Number.isFinite(r.basePrice))
    .map(r=>({...r,total:r.craftCost+r.basePrice})).sort((a,b)=>a.itemLevel-b.itemLevel);
  if(!ordered.length)return [];
  const best=[...ordered].sort((a,b)=>a.total-b.total)[0];
  const picks=new Set([ordered[0],best,ordered.find(x=>x.itemLevel===82)].filter(Boolean));
  return [...picks].map(r=>({...r,worthPayingUpToForBase:Math.max(0,ordered[0].total-r.craftCost)}));
}
function banPrice(best,request,material,options={}){
  if(typeof material!=='string'||!material.trim())fail('INPUT','Choose one material to leave out.');
  const curItem=options.currentItem;
  if(curItem) {
    const curCard=stepCard(best,curItem);
    if(curCard.click?.use==='Finished')return { material,extra:0 };
    const baseVal=Number.isFinite(curCard.remaining?.average)?curCard.remaining.average:best.values[best.start];
    const alternate=solveCraft({...request,item:curItem,bans:[...(request.bans||[]),material]},options);
    return { material,extra:Math.max(0,alternate.values[alternate.start]-baseVal) };
  }
  const alternate=solveCraft({...request,bans:[...(request.bans||[]),material]},options);
  return { material,extra:alternate.values[alternate.start]-best.values[best.start] };
}
function shorterShopping(best,request,counts,options={}){
  let bans=[...(request.bans||[])], value=best.values[best.start];
  for(const [material] of Object.entries(counts||{}).sort((a,b)=>a[1].average-b[1].average).slice(0,12)){
    try {
      const vTick=typeof options.makeVariantTick==='function'?options.makeVariantTick():options.tick;
      const other=solveCraft({...request,bans:[...bans,material]},{...options,tick:vTick,coarseX:best.hasWhite?best.X*1.1:undefined});
      if(other.values[other.start]<=best.values[best.start]*1.05){bans.push(material);value=other.values[other.start];}
    }catch(error){if(error.code!=='UNREACHABLE'&&error.code!=='OVER_BUDGET') throw error;}
  }
  return {bans,average:value};
}
function marketGuards(counts,prices){
  return Object.entries(counts||{}).flatMap(([name,count])=>{
    if(name.toLowerCase()==='exalted orb')return [];
    const quote=prices?.[name], units=quote?.units;
    if(!Number.isFinite(units))return [];
    const batch=(count.p90===null&&count.incomplete===true)||(Number.isFinite(count.p90)&&count.p90>units*.05), thin=units<20;
    return batch||thin?[{ name,batch,thin,stressMultiplier:thin?2:1,highPrice:finiteBuy(quote) }]:[];
  });
}
function previewLock({allowed=false,cost,lossChance,lossValue,currencyClick=false}={}){
  if(allowed!==true||currencyClick!==true||!Number.isFinite(cost)||cost<=0||!Number.isFinite(lossChance)||
      lossChance<0||lossChance>1||!Number.isFinite(lossValue)||lossValue<0)return null;
  return lossChance*lossValue>cost?{material:"Hinekora's Lock",note:'Preview just the named next currency. This does not cover a bench or reveal.'}:null;
}
function finishingOrder({ goalsComplete,quality=0,missingSockets=0,runes=[],divineGain,divineCost,rare=false,locked=false }={}){
  if(locked===true)return [{use:'Stop here'}];
  if(goalsComplete!==true)return [{use:'Finish the goals first'}];
  const list=[];
  if(quality<20)list.push({use:'Bring quality to 20%'});
  if(missingSockets>0)list.push({use:'Add the needed sockets'});
  for(const rune of runes.slice(0,4))if(rune.socketFree&&Number.isFinite(rune.roll)&&Number.isFinite(rune.bonus)&&rune.roll+rune.bonus>=rune.total)list.push({use:rune.material});
  if(Number.isFinite(divineGain)&&Number.isFinite(divineCost)&&divineGain>divineCost)list.push({use:'Divine Orb before any final choice'});
  list.push({chooseOne:['Stop here','Vaal Orb',...(rare?['Sanctify']:[])]});
  return list;
}
module.exports={ rankedPlans, itemLevelOptions,banPrice,shorterShopping,marketGuards,finishingOrder,previewLock };

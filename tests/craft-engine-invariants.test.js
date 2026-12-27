'use strict';
require('./helpers/isolated-env');

const test=require('node:test');
const assert=require('node:assert/strict');
const { floorRows,buildModel,hitMask,LOCK,CRAFT,DESECRATE,MARK,rootState }=require('../overlay/craft/craft-rules');
const { actionsFor,transition,whittleProof,catalystCount }=require('../overlay/craft/craft-actions');
const { solveCraft,stepCard,StateTable,makeBudget,policyEdges,RESET }=require('../overlay/craft/craft-engine-core');
const { sampleRisk }=require('../overlay/craft/craft-mc');
const { itemLevelOptions,marketGuards,finishingOrder }=require('../overlay/craft/craft-variants');
const { batchStashRegex }=require('../overlay/craft/craft-regex');

const orb='Orb of Transmutation', exalt='Exalted Orb', annul='Orb of Annulment';
const makeRow=(family,side='suffix',level=1)=>({name:family,side,level,family,rolls:[[1,1]],lines:['+1 to test'],tags:[],from:'roll'});
const base={name:'Example Boots',cls:'Boots',pool:'p',level:1,prefixes:3,suffixes:3};
const plainPack={ schema:1,bases:{base},pools:{p:['target','miss']},
  mods:{target:makeRow('target'),miss:makeRow('miss')} };
const request={baseId:'base',pool:'p',itemLevel:65,goals:[{side:'suffix',families:['target'],minLevel:1}],
  basePrice:2,prices:{[orb]:1},budget:10};
function small(over={}, pack=plainPack){return solveCraft({...request,...over},{pack});}
function fixture(){
  const mods={...plainPack.mods,pre:makeRow('pre','prefix',18),pre2:makeRow('pre2','prefix',30),
    pre3:makeRow('pre3','prefix',36),low:makeRow('target','suffix',1),high:makeRow('target','suffix',63),
    cold:makeRow('cold','suffix',45),third:makeRow('third','suffix',42)};
  return { ...plainPack,mods,pools:{p:Object.keys(mods)}, materialResults:{
    'Greater Essence of Test':{grade:'greater',byPool:{p:'low'}},
    'Greater Essence of Cold':{grade:'greater',byPool:{p:'cold'}},
    'Perfect Essence of Test':{grade:'perfect',byPool:{p:'high'}},
  }};
}
function transitions(model,state,action){
  const rows=[];
  const legal=transition(model,state,action,(next,p)=>rows.push({next,p}));
  return {legal:legal&&rows.length>0,rows};
}
const encode=(m,ids)=>ids.map(id=>m.byId.get(id)).sort((a,b)=>a-b);

test('01: one-goal analytical price and real retry probability',()=>{
  const s=small();
  assert.ok(Math.abs(s.X-4)<1e-8);
  assert.ok(Math.abs(s.a[0]-2)<1e-8);
  assert.ok(Math.abs(s.b[0]-.5)<1e-8);
  assert.equal(stepCard(s).chance.kept,.5);
});

test('02: compact policy agrees to six digits with an independent small-graph Bellman/LP optimum',()=>{
  // Independent LP certificate by substitution: maximize w+m under
  // w <= 1 + m/2 and m <= 2+w. Their intersection is (w,m)=(4,6);
  // the nonnegative combination gives 0.5*w <= 2, so it is the optimum.
  const s=small();
  const lpWhite=(1+2/2)/(1-1/2);
  const lpMiss=2+lpWhite;
  const m=s.states.idOf({rarity:1,slots:[s.model.byId.get('miss')]});
  assert.ok(Math.abs(s.values[m]-lpMiss)<1e-6);
  for(let i=0;i<s.states.size;i++){
    const x=s.values[i];
    for(let j=0;j<s.actions.length;j++){
      const q=s.sums(i,j,k=>[s.values[k],0])?.[0];
      if(q!=null&&s.policy[i]>=0)assert.ok(x<=q+1e-6);
    }
  }
  assert.ok(Math.abs(s.X-lpWhite)<1e-6);
});

test('03: full-detail seeded repeat strategy agrees with small graph within one percent',()=>{
  const s=small();
  const sim=sampleRisk(s,{trials:20000,seed:9});
  assert.ok(Math.abs(sim.average-s.X)<.01*s.X);
  assert.equal(sim.finished,20000);
  assert.ok(sim.practiceRun.average.steps.length>0);
});

test('04: each emitted craft action conserves probability; unsupported clicks emit no valid action',()=>{
  const pack=fixture(), m=buildModel(request,{pack,exact:true});
  const prices={ [orb]:1,[exalt]:1,[annul]:1,'Chaos Orb':2,'Orb of Alchemy':2,
    'Orb of Augmentation':1,'Regal Orb':1,'Greater Essence of Test':1,'Fracturing Orb':4,'Crimson Iron':1,
    'Omen of Whittling':1,'Omen of Sinistral Erasure':1,'Omen of Greater Exaltation':1 };
  for(const rarity of [0,1,2]) for(const ids of rarity===0?[[]]:[[],['pre'],['pre','miss'],...(rarity===2?[['pre','pre2','pre3','miss']]:[])]){
    const state={rarity,slots:encode(m,ids)};
    for(const act of actionsFor(m,{prices})){
      const {legal,rows}=transitions(m,state,act);
      if(legal)assert.ok(Math.abs(rows.reduce((n,x)=>n+x.p,0)-1)<1e-9,act.id);
    }
  }
});

test('05: completed item has zero remaining spend',()=>{
  const s=small({item:{baseId:'base',rarity:'magic',mods:[{id:'target',side:'suffix'}]}});
  assert.equal(stepCard(s).remaining.average,0);
  assert.equal(stepCard(s).click.use,'Finished');
});

test('06: worth cannot be negative; exhausted wrong item resets',()=>{
  const s=small({item:{baseId:'base',rarity:'magic',mods:[{id:'miss',side:'suffix'}]}});
  assert.equal(s.worth(s.start),0);
  assert.equal(s.policy[s.start],RESET);
  assert.ok(s.values.every((_,i)=>s.worth(i)>=0));
});

test('07: cheaper/new materials and confirmed sale never raise the expected cost',()=>{
  const s=small(), cheap=small({prices:{[orb]:.75}}), another=small({finishedPrice:3});
  assert.ok(cheap.X<=s.X&&another.X<=s.X);
  const pack=fixture(), goal=[{side:'suffix',families:['target'],minLevel:40}];
  const req={prices:{[orb]:1,[annul]:1,'Orb of Augmentation':2,'Regal Orb':3,[exalt]:2},goals:goal};
  const standard=small(req,pack), withSale=small({...req,saleValues:[{mask:1,fastSell:1,confidence:'known'}]},pack);
  assert.ok(withSale.X<=standard.X+1e-7);
});

test('08: tightening a reachable tier never lowers the expected cost',()=>{
  const pack=fixture();
  const cheap=small({},pack);
  const high=small({goals:[{side:'suffix',families:['target'],minLevel:40}]},pack);
  assert.ok(high.X>=cheap.X);
});

test('09: bans remove both actions and Omen material names from policy and misses',()=>{
  const s=small({prices:{[orb]:1,'Greater Orb of Transmutation':.1},bans:['Greater Orb of Transmutation']});
  assert.equal(s.X,4);
  assert.ok(s.actions.every(a=>a.materials.every(m=>m.name!=='Greater Orb of Transmutation')));
  for(let i=0;i<s.states.size;i++)assert.ok(policyEdges(s,i).every(x=>!x.materials.some(m=>m.name==='Greater Orb of Transmutation')));
});

test('10: low-tier Essence occupies a slot but never counts as a higher-tier hit',()=>{
  const pack=fixture(), m=buildModel({...request,goals:[{side:'suffix',families:['target'],minLevel:40}]},{pack});
  const action=actionsFor(m,{prices:{'Greater Essence of Test':1}})[0];
  const x=transitions(m,{rarity:1,slots:encode(m,['pre'])},action);
  assert.equal(x.legal,true);
  assert.equal(x.rows[0].next.slots.some(s=>s&CRAFT),true);
  assert.equal(hitMask(m,x.rows[0].next.slots),0);
});

test('11: existing low family blocks a guaranteed Essence; alternative family still works',()=>{
  const pack=fixture(), m=buildModel({...request,goals:[{side:'suffix',families:['target','cold'],minLevel:40}]},{pack});
  const prices={'Greater Essence of Test':1,'Greater Essence of Cold':1};
  const actions=actionsFor(m,{prices});
  const state={rarity:1,slots:encode(m,['low'])};
  assert.equal(transitions(m,state,actions[0]).legal,false);
  assert.equal(transitions(m,state,actions[1]).legal,true);
});

test('12: legal-action rows cover floor exception, side and lock rules, and refuse unsupported combinations',()=>{
  const pack=fixture(),m=buildModel({...request,itemLevel:64},{pack});
  const prices={ [exalt]:1,'Omen of Greater Exaltation':1,'Omen of Sinistral Exaltation':1,
    'Chaos Orb':1,'Omen of Whittling':1,'Omen of Sinistral Erasure':1,
    [annul]:1,'Omen of Light':1,'Omen of Dextral Annulment':1,'Fracturing Orb':1,'Scarlet Hide':1 };
  const actions=actionsFor(m,{prices});
  const by=(kind,p=()=>true)=>actions.find(a=>a.kind===kind&&p(a));
  const state={rarity:2,slots:encode(m,['pre','pre2','miss','third'])};
  assert.equal(transitions(m,state,by('exalt',a=>a.count===2&&a.side===0)).legal,false);
  assert.equal(whittleProof(m,state,by('chaos',a=>a.whittle&&a.side===0)).certainty,true);
  assert.equal(transitions(m,state,by('annul',a=>a.light)).legal,false);
  const hidden={rarity:2,slots:[...encode(m,['pre','pre2','miss']),m.hidden[1]]};
  assert.equal(transitions(m,hidden,by('annul',a=>a.light)).legal,true);
  assert.equal(transitions(m,hidden,by('fracture')).legal,false);
  const locked={rarity:2,slots:state.slots.map((v,i)=>i===0?v|LOCK:v)};
  assert.equal(transitions(m,locked,by('mark')).legal,false);
  const marked=transitions(m,state,by('mark')).rows[0].next;
  assert.equal(marked.slots.some(s=>s&MARK),true);
  assert.equal(transitions(m,marked,by('forge')).rows.every(x=>x.next.slots.some(v=>v&LOCK)),true);
  assert.equal(rootState(m,{rarity:'rare',mods:[{side:'suffix',unrevealed:true}]}).slots[0]&DESECRATE,DESECRATE);
  assert.equal(catalystCount(82),17);
  assert.deepEqual(floorRows([makeRow('x','suffix',26),makeRow('x','suffix',46)],44,35).map(x=>x.level),[26]);
});

test('13: fixed prices and seed give the same empirical quantiles and practice traces twice',()=>{
  const s=small();
  const one=sampleRisk(s,{trials:1200,seed:88}), two=sampleRisk(s,{trials:1200,seed:88});
  assert.deepEqual(one,two);
  assert.ok(one.half_below<=one.one_in_ten_above&&one.one_in_ten_above<=one.p95);
  assert.ok(one.materialCounts[orb].p90>=one.materialCounts[orb].median);
});

test('14: flat state allocation and execution both fail closed on memory or work limit',()=>{
  assert.throws(()=>new StateTable(9000000,8), {code:'OVER_BUDGET'});
  const table=new StateTable(1,2);
  table.idOf({rarity:0,slots:[]},true);
  assert.throws(()=>table.idOf({rarity:1,slots:[1]},true),{code:'OVER_BUDGET'});
  const tick=makeBudget({rss:()=>150*1024*1024});
  assert.throws(()=>{for(let i=0;i<512;i++)tick();},{code:'OVER_BUDGET'});
});

test('planning helpers keep 250-character pieces, separate market warnings and explicit final choices',()=>{
  assert.ok(batchStashRegex(Array.from({length:30},(_,i)=>'Example base '+i),11).every(s=>s.length<=250));
  assert.deepEqual(batchStashRegex(['Example'],10),[]);
  assert.equal(marketGuards({Test:{p90:5}},{Test:{buy:4,units:19}})[0].stressMultiplier,2);
  assert.equal(itemLevelOptions([{itemLevel:60,craftCost:30,basePrice:10},{itemLevel:82,craftCost:15,basePrice:20}])[1].worthPayingUpToForBase,25);
  assert.deepEqual(finishingOrder({goalsComplete:true,rare:true}).at(-1).chooseOne,['Stop here','Vaal Orb','Sanctify']);
});

test('mock worker uses one bounded lane and only the supplied zone signal pauses refinement',async()=>{
  const {EventEmitter}=require('node:events');
  const {CraftOptimizerHost}=require('../overlay/craft/craft-optimizer-host');
  const seen=[];
  class FakeWorker extends EventEmitter{
    constructor(_filename,{workerData}){
      super();this.signal=new Int32Array(workerData.signal);this.terminated=false;seen.push(this);
    }
    postMessage(msg){
      if(msg.type==='plan')queueMicrotask(()=>this.emit('message',{id:msg.id,event:'first',ok:true,
        refining:true,step:{click:{use:'Fixture click'}}}));
    }
    async terminate(){this.terminated=true;return 0;}
  }
  const writes=[];
  const fsImpl={readFileSync(){throw Error('Do not open a profile in this fixture.');},writeFileSync(){writes.push(true);}};
  const host=new CraftOptimizerHost({WorkerImpl:FakeWorker,fsImpl});
  host.data=plainPack;
  assert.equal((await host.plan({...request,manualAction:true})).refining,true);
  assert.equal(Atomics.load(seen[0].signal,1),1);
  host.setSafeZone(true);
  assert.equal(Atomics.load(seen[0].signal,1),0);
  host.setSafeZone(false);
  assert.equal(Atomics.load(seen[0].signal,1),1);
  assert.equal((await host.step({})).step.click.use,'Fixture click');
  await host.plan({...request,basePrice:3,manualAction:true});
  assert.equal(seen[0].terminated,true);
  await host.cancel();
  assert.equal(seen[1].terminated,true);
  assert.deepEqual(writes,[]);
});


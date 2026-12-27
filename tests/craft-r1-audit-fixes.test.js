'use strict';

require('./helpers/isolated-env');

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {createRequire}=require('node:module');
const pack=require('../hub/craft-data/craft-pack.json');
const {buildModel,rootState,MARK,UP,BLOOD}=require('../overlay/craft/craft-rules');
const {actionsFor,transition}=require('../overlay/craft/craft-actions');
const {solveCraft,stepCard,firstTrialEdges}=require('../overlay/craft/craft-engine-core');
const {pastedItem,normalizePlan}=require('../overlay/craft/craft-input');
const {sampleRisk}=require('../overlay/craft/craft-mc');
const {createCraftWeights}=require('../overlay/craft/craft-weights');
const {CraftOptimizerHost}=require('../overlay/craft/craft-optimizer-host');

const lookup=name=>Object.entries(pack.bases).find(([,b])=>b.name===name);
const make=(name,family='IncreasedLife',level=1,prices={})=>{
  const [baseId,b]=lookup(name);
  const target=pack.pools[b.pool].map(id=>pack.mods[id]).find(row=>
    row.family===family&&row.level>=level)??pack.mods[pack.pools[b.pool][0]];
  assert.ok(target);
  return {baseId,pool:b.pool,itemLevel:82,goals:[{side:target.side,families:[target.family],minLevel:level}],basePrice:1,
    prices,manualAction:true};
};
const strata=(id,line)=>'{ '+pack.mods[id].side[0].toUpperCase()+pack.mods[id].side.slice(1)+
  ' Modifier "'+pack.mods[id].name+'" (Modifier Level: '+pack.mods[id].level+') }\n'+line;
function raw(name,rarity='Normal',rows=[],status=''){
  const [,b]=lookup(name);
  const titles=rarity==='Rare'?'Made-up Test Item\n'+name:name;
  return ['Item Class: '+b.cls+'\nRarity: '+rarity+'\n'+titles,'Item Level: 82',rows.join('\n'),status].filter(Boolean).join('\n--------\n');
}
function craftMain(snap) {
  const filename=path.resolve(__dirname,'../overlay/main.js');
  const source=fs.readFileSync(filename,'utf8');
  const requireNear=createRequire(filename),handlers=new Map(), trusted={};
  const from=source.indexOf('  const initCraftRoutes = () => {');
  const through=source.indexOf('  initCraftRoutes();',from);
  assert.ok(from>=0&&through>from);
  const body=source.slice(from,through)+'\ninitCraftRoutes();';
  vm.runInNewContext(body,{
    require(id){
      if(id==='../hub/ggg-exchange-history') return {createExchangeHistory:()=>({getCraftingRates:async()=>snap})};
      assert.ok(['../hub/item-parser','../hub/craft-data/craft-pack.json','./craft/craft-input','./craft/craft-rules','./craft/craft-variants','./craft/craft-weights'].includes(id),id);
      return requireNear(id);
    },
    isLikelyPoeItem:requireNear('../hub/item-parser').isLikelyPoeItem,
    normalizeRawPoeItemText:x=>x,
    craftMarketAccess:{blocked:()=>false,league:()=>'Fixture League'},
    shutdownInProgress:false,
    shell:{openExternal:async()=>{}},
    craftOptimizer:{plan:async()=>({ok:true}),step:async()=>({ok:true}),variant:async()=>({ok:true}),cancel:async()=>({ok:true}),weightsGet:async()=>({ok:true,weights:{}}),weightsSet:async()=>({ok:true}),setSafeZone(){}},
    logWatcher:null,isSafeTownOrHideout:()=>true,craftViewRequest:null,
    ipcMain:{handle(name,fn){handlers.set(name,fn);}},trustedCraft:event=>event===trusted,
    Date,Math,Object,Array,Number,String,Boolean,Set,Map,RegExp,URL,Error,JSON,
  });
  return {call:(name,input,event=trusted)=>handlers.get('craft:'+name)(event,input)};
}

test('P1-1: Public main IPC maps official finished-hour estimate fields into typed quotes',async()=>{
  const hour=Math.floor(Date.now()/3600000)*3600-3600;
  const main=craftMain({hour,league:'Fixture League',usingLastKnown:false,rates:[
    {name:'Chaos Orb',source:'ggg',exaltedConversionVerified:true,hour,buyEstimateEx:4,sellEstimateEx:3,high:5,units:18,stale:false,thin:true,trend:'rising'},
    {name:'No checked price',source:'ggg',exaltedConversionVerified:true,hour,buyEstimateEx:null},
  ]});
  assert.equal((await main.call('rates-v2',{manualAction:true,league:'Fixture League'},{})).ok,false);
  const got=await main.call('rates-v2',{manualAction:true,league:'Fixture League'});
  assert.equal(got.ok,true,JSON.stringify(got));
  assert.deepEqual(JSON.parse(JSON.stringify(got.quotes['Chaos Orb'])),
    {buy:4,sell:3,high:5,units:18,stale:false,thin:true,trend:'rising',hour});
  assert.equal(got.quotes['No checked price'],undefined);
});

test('P1-2: all bundled Bow and Quiver bases build their real percent-containing pools',()=>{
  const entries=Object.entries(pack.bases).filter(([,base])=>['Bows','Quivers'].includes(base.cls));
  assert.ok(entries.length>=48);
  let usesPercent=false;
  for(const [baseId,base] of entries){
    const mod=pack.mods[pack.pools[base.pool][0]];
    const model=buildModel({baseId,pool:base.pool,itemLevel:100,goals:[{side:mod.side,families:[mod.family]}]});
    usesPercent||=model.rows.some(r=>r?.family.endsWith('%'));
  }
  assert.ok(usesPercent);
});

test('P1-3: real compact Alchemy emits a bounded, normalized multiset distribution for Normal and Magic',()=>{
  for(const name of ['Cinched Boots','Gold Ring','Ruby Ring']){
    const req=make(name,'IncreasedLife',1,{'Orb of Alchemy':.1});
    const model=buildModel(req);
    const action=actionsFor(model,req).find(a=>a.kind==='alchemy');
    assert.ok(action);
    const copied=rootState(model,{baseId:req.baseId,itemLevel:82,rarity:'magic',mods:[
      {id:'LifeRegeneration1',side:'suffix'},
    ]});
    const distribution=state=>{
      const receipts=new Map();
      assert.equal(transition(model,state,action,(n,p)=>{
        assert.equal(n.slots.length,4);receipts.set(n.slots.join(','),(receipts.get(n.slots.join(','))||0)+p);
      },{exact:true}),true);
      assert.ok(receipts.size>0&&receipts.size<=8192);
      assert.ok(Math.abs([...receipts.values()].reduce((a,b)=>a+b,0)-1)<1e-8);
      return receipts;
    };
    assert.deepEqual(distribution(copied),distribution({rarity:0,slots:[]}));
  }
});

test('P1-3/4: real worker accepts an Alchemy-priced Normal and Magic Ruby Ring and a Chaos-priced one-goal plan', {timeout:125000},async t=>{
  const host=new CraftOptimizerHost();
  t.after(()=>host.cancel());host.setSafeZone(true);
  const pool=make('Ruby Ring','IncreasedLife',54,{'Orb of Transmutation':.02,'Orb of Alchemy':.1});
  for(const item of [raw('Ruby Ring'),raw('Ruby Ring','Magic',[strata('LifeRegeneration1','1.5 Life Regeneration per second')])]){
    const reply=await host.plan({...pool,rawText:item});
    assert.equal(reply.ok,true,JSON.stringify(reply));
    assert.ok(reply.step.click.use);
  }
  const req=make('Ruby Ring','IncreasedLife',54,{'Orb of Transmutation':.02,'Regal Orb':.1,'Chaos Orb':2});
  const got=await host.plan(req);
  assert.equal(got.ok,true,JSON.stringify(got));
  assert.ok(got.step.remaining.average>0);
});

test('P1-5: real production pools generate verified Essence, Bone/Reveal, Catalyst, Lord Omen, and Bloodvial actions while flagging unverified Alloys',()=>{
  const req=make('Ruby Ring','IncreasedLife',1,{'Orb of Transmutation':.2,'Exalted Orb':1,'Greater Essence of the Body':1,
    'Greater Essence of Insulation':1,'Adaptive Alloy':1,'Preserved Collarbone':1,'Omen of Abyssal Echoes':1,
    'Flesh Catalyst':1,'Omen of Catalysing Exaltation':1,'Bloodvial of Rithva':1});
  const model=buildModel(req);
  const actions=actionsFor(model,req);
  assert.ok(actions.some(a=>a.kind==='essence-add'&&a.name==='Greater Essence of the Body'));
  assert.ok(actions.some(a=>a.kind==='bone'&&a.name==='Preserved Collarbone'));
  assert.ok(actions.some(a=>a.kind==='reveal'&&!a.echo));
  assert.ok(actions.some(a=>a.kind==='reveal'&&a.echo&&a.omens.includes('Omen of Abyssal Echoes')));
  assert.ok(actions.some(a=>a.kind==='exalt'&&a.tag==='life'&&a.items.some(i=>i.name==='Flesh Catalyst')));
  assert.ok(actions.every(a=>!/Adaptive Alloy/i.test(a.id)));
  assert.ok(stepCard(solveCraft(req,{coarse:true})).flags.some(s=>s.includes('no verified result')));
  const ulamanEntry=pack.revealResults[req.pool].find(x=>x.kind==='ulaman');
  const ulamanMod=pack.mods[ulamanEntry.id];
  const lordReq={baseId:req.baseId,pool:req.pool,itemLevel:82,goals:[{side:ulamanMod.side,families:[ulamanMod.family],minLevel:65}],basePrice:1,
    prices:{'Orb of Transmutation':.2,'Regal Orb':.5,'Exalted Orb':1,'Preserved Collarbone':1,'Omen of Sinistral Necromancy':1,'Omen of Dextral Necromancy':1,'Omen of the Sovereign':1},manualAction:true};
  assert.ok(actionsFor(buildModel(lordReq),lordReq).some(a=>a.kind==='bone'&&a.lord==='ulaman'&&a.omens.includes('Omen of the Sovereign')));
  const unrevealedText=raw('Ruby Ring','Rare',['{ Prefix Modifier "Veiled" }\nDesecrated Prefix']);
  const revSol=solveCraft({...make('Ruby Ring','IncreasedLife',1,{'Orb of Transmutation':.2,'Exalted Orb':1,'Preserved Collarbone':1,'Omen of Abyssal Echoes':.01}),
    item:pastedItem(unrevealedText,req.baseId,req.pool,pack)},{coarse:true});
  const revCard=stepCard(revSol);
  assert.equal(revCard.click.use,'Reveal the hidden modifier');
  assert.ok(revCard.click.omens.includes('Omen of Abyssal Echoes'));
  assert.equal(revCard.click.cost,.01);
  const bfId=pack.bloodforgedResults[req.pool]['Bloodvial of Rithva'][0];
  const bfMod=pack.mods[bfId];
  const bfReq={baseId:req.baseId,pool:req.pool,itemLevel:82,goals:[{side:'suffix',families:[bfMod.family],minLevel:65}],basePrice:1,
    prices:{'Orb of Transmutation':.2,'Regal Orb':.5,'Exalted Orb':1,'Bloodvial of Rithva':10},manualAction:true};
  const bfActions=actionsFor(buildModel(bfReq),bfReq);
  assert.ok(bfActions.some(a=>a.kind==='mark'&&a.name==='Bloodvial of Rithva'));
});

test('R2 P1-1..4 regressions: full catalog Ruby Ring + Boots, Jewel Alchemy, desecrated hybrid guard, Catalyst prep, and 220 bans', {timeout:125000}, async t=>{
  const fullPrices={
    'Orb of Transmutation':.2,'Greater Orb of Transmutation':.5,'Perfect Orb of Transmutation':20,
    'Orb of Augmentation':.2,'Greater Orb of Augmentation':.5,'Perfect Orb of Augmentation':60,
    'Regal Orb':.7,'Greater Regal Orb':2,'Perfect Regal Orb':23,'Orb of Alchemy':1.2,
    'Exalted Orb':1,'Greater Exalted Orb':6.5,'Perfect Exalted Orb':780,
    'Chaos Orb':10,'Greater Chaos Orb':31,'Perfect Chaos Orb':850,'Orb of Annulment':110,
    'Fracturing Orb':760,'Omen of Greater Exaltation':4.7,'Omen of Sinistral Exaltation':11,'Omen of Dextral Exaltation':9.3,
    'Omen of Sinistral Annulment':1470,'Omen of Dextral Annulment':1330,'Omen of Sinistral Erasure':1370,'Omen of Dextral Erasure':1320,
    'Omen of Whittling':1130,'Omen of Light':3890,'Omen of Abyssal Echoes':540,'Omen of Catalysing Exaltation':24,
    'Preserved Rib':8,'Preserved Collarbone':80,'Incurable Hide':120,'Auric Gold':650,
    'Greater Essence of the Body':.4,'Greater Essence of Insulation':2.4,'Flesh Catalyst':13,'Neural Catalyst':5,
  };
  const host=new CraftOptimizerHost();
  t.after(()=>host.cancel());host.setSafeZone(true);
  const ringFull=await host.plan({...make('Ruby Ring','IncreasedLife',54,fullPrices),basePrice:5});
  assert.equal(ringFull.ok,true,'Ruby Ring full catalog failed: '+JSON.stringify(ringFull));
  const bootsFull=await host.plan({...make('Cinched Boots','IncreasedLife',46,fullPrices),basePrice:2});
  assert.equal(bootsFull.ok,true,'Cinched Boots full catalog failed: '+JSON.stringify(bootsFull));
  const [jewelId,jewel]=Object.entries(pack.bases).find(([,b])=>b.name==='Ruby'&&b.cls==='Jewels');
  const jMod=pack.mods[pack.pools[jewel.pool][0]];
  const jewelPlan=await host.plan({baseId:jewelId,pool:jewel.pool,itemLevel:82,goals:[{side:jMod.side,families:[jMod.family],minLevel:1}],
    basePrice:1,prices:{'Orb of Transmutation':.2,'Orb of Alchemy':.1,'Regal Orb':.5,'Exalted Orb':1},manualAction:true});
  assert.equal(jewelPlan.ok,true,'Ruby Jewel Alchemy failed: '+JSON.stringify(jewelPlan));
  const [ringId,ring]=lookup('Ruby Ring');
  const hybridId=pack.revealResults[ring.pool].map(x=>x.id).find(id=>pack.mods[id].family==='Strength'&&pack.mods[id].from==='desecrated');
  assert.ok(hybridId);
  assert.equal(buildModel(make('Ruby Ring','Strength',44,{'Orb of Transmutation':.2,'Exalted Orb':1})).rows[buildModel(make('Ruby Ring','Strength',44,{'Orb of Transmutation':.2,'Exalted Orb':1})).byId.get(hybridId)]?.goal,-1);
  const catReq={...make('Ruby Ring','IncreasedLife',54,{'Orb of Transmutation':.2,'Exalted Orb':1,'Omen of Catalysing Exaltation':.01,'Flesh Catalyst':.01}),basePrice:10};
  const catCard=stepCard(solveCraft({...catReq,item:pastedItem(raw('Ruby Ring','Rare',[strata('FireResist6','+33% to Fire Resistance')]),ringId,ring.pool,pack)},{coarse:true}));
  assert.ok(catCard.click.prep.some(s=>/17x Flesh Catalyst/.test(s)));
  const manyBans=Array.from({length:220},(_,i)=>'Material '+i);
  manyBans[190]='Preserved Collarbone';
  assert.ok(normalizePlan({...make('Ruby Ring','IncreasedLife',54,{'Orb of Transmutation':.2}),bans:manyBans}).bans.includes('Preserved Collarbone'));
  const magicText=raw('Ruby Ring','Magic',[strata('LifeRegeneration1','1.5 Life Regeneration per second')]);
  const essSol=solveCraft({...make('Ruby Ring','IncreasedLife',46,{'Greater Essence of the Body':1}),
    item:pastedItem(magicText,ringId,ring.pool,pack)},{coarse:true});
  assert.equal(stepCard(essSol).click.use,'Greater Essence of the Body');
  assert.equal(pastedItem(raw('Ruby Ring','Rare',['{ Suffix Modifier "of Blood" (Tier: 1) }\nEnemies in your Storms have -20% to all Elemental Resistances']),ringId,ring.pool,pack).mods[0].id,'ConquerorsMarakethRingEnemyStormElementalResistance1');
});

test('R3 P1-1..5 regressions: 2-goal Ring + 3-goal Boots + 2-goal Jewel full worker, banned Echoes, Ulaman F3 step, Keep hybrid, and dead-end UNREACHABLE', {timeout:125000}, async t=>{
  const fullPrices={
    'Orb of Transmutation':.2,'Greater Orb of Transmutation':.5,'Perfect Orb of Transmutation':20,
    'Orb of Augmentation':.2,'Greater Orb of Augmentation':.5,'Perfect Orb of Augmentation':60,
    'Regal Orb':.7,'Greater Regal Orb':2,'Perfect Regal Orb':23,'Orb of Alchemy':1.2,
    'Exalted Orb':1,'Greater Exalted Orb':6.5,'Perfect Exalted Orb':780,
    'Chaos Orb':10,'Greater Chaos Orb':31,'Perfect Chaos Orb':850,'Orb of Annulment':110,
    'Fracturing Orb':760,'Omen of Greater Exaltation':4.7,'Omen of Sinistral Exaltation':11,'Omen of Dextral Exaltation':9.3,
    'Omen of Sinistral Annulment':1470,'Omen of Dextral Annulment':1330,'Omen of Sinistral Erasure':1370,'Omen of Dextral Erasure':1320,
    'Omen of Whittling':1130,'Omen of Light':3890,'Omen of Abyssal Echoes':540,'Omen of Catalysing Exaltation':24,
    'Preserved Rib':8,'Preserved Collarbone':80,'Incurable Hide':120,'Auric Gold':650,
    'Greater Essence of the Body':.4,'Greater Essence of Insulation':2.4,'Flesh Catalyst':13,'Neural Catalyst':5,
  };
  const [ringId,ring]=lookup('Ruby Ring');
  const [bootsId,boots]=lookup('Cinched Boots');
  const [jewelId,jewel]=Object.entries(pack.bases).find(([,b])=>b.name==='Ruby'&&b.cls==='Jewels');
  const runDone=async req=>{
    let settle; const done=new Promise(r=>{settle=r;});
    const host=new CraftOptimizerHost({onProgress:p=>{if(p.stage==='result')settle(p);}});
    t.after(()=>host.cancel()); host.setSafeZone(true);
    const init=await host.plan(req);
    const res=init.ok?await done:init;
    return {host,init,res};
  };
  const r2=await runDone({baseId:ringId,pool:ring.pool,itemLevel:82,basePrice:5,prices:fullPrices,manualAction:true,
    goals:[{side:'prefix',families:['IncreasedLife'],minLevel:46},{side:'suffix',families:['FireResistance'],minLevel:48}]});
  assert.equal(r2.res.ok,true,'2-goal Ruby Ring failed: '+JSON.stringify(r2.res));
  assert.equal(r2.res.partial,false);
  const b3=await runDone({baseId:bootsId,pool:boots.pool,itemLevel:82,basePrice:2,prices:fullPrices,manualAction:true,
    goals:[{side:'prefix',families:['IncreasedLife'],minLevel:46},{side:'prefix',families:['MovementVelocity'],minLevel:46},{side:'suffix',families:['FireResistance'],minLevel:48}]});
  assert.equal(b3.res.ok,true,'3-goal Cinched Boots failed: '+JSON.stringify(b3.res));
  assert.equal(b3.res.partial,false);
  const jPre=pack.pools[jewel.pool].map(id=>pack.mods[id]).find(m=>m.side==='prefix');
  const jSuf=pack.pools[jewel.pool].map(id=>pack.mods[id]).find(m=>m.side==='suffix');
  const j2=await runDone({baseId:jewelId,pool:jewel.pool,itemLevel:82,basePrice:1,prices:fullPrices,manualAction:true,
    goals:[{side:'prefix',families:[jPre.family],minLevel:1},{side:'suffix',families:[jSuf.family],minLevel:1}]});
  assert.equal(j2.res.ok,true,'2-goal Ruby Jewel failed: '+JSON.stringify(j2.res));
  const veiledRaw=raw('Ruby Ring','Rare',['{ Prefix Modifier "Veiled" }\nDesecrated Prefix']);
  const ech=await runDone({baseId:ringId,pool:ring.pool,itemLevel:82,basePrice:5,rawText:veiledRaw,bans:['Omen of Abyssal Echoes'],
    prices:{'Orb of Transmutation':.2,'Exalted Orb':1,'Preserved Collarbone':1,'Omen of Abyssal Echoes':1000},manualAction:true,
    goals:[{side:'prefix',families:['IncreasedLife'],minLevel:54}]});
  assert.equal(ech.res.ok,true);assert.equal(ech.res.step.click.omens.includes('Omen of Abyssal Echoes'),false);
  const magicRaw=raw('Ruby Ring','Magic',[strata('LifeRegeneration1','1.5 Life Regeneration per second')]);
  const ess=await runDone({baseId:ringId,pool:ring.pool,itemLevel:82,basePrice:1,rawText:magicRaw,
    prices:{'Regal Orb':.5,'Greater Essence of the Body':3},manualAction:true,
    goals:[{side:'prefix',families:['IncreasedLife'],minLevel:46}]});
  assert.equal(ess.res.ok,true);assert.equal(ess.res.step.click.use,'Greater Essence of the Body');assert.equal(ess.res.step.click.cost,3);
  const rareRaw=raw('Ruby Ring','Rare',[strata('FireResist6','+33% to Fire Resistance')]);
  const dead=await runDone({baseId:ringId,pool:ring.pool,itemLevel:82,basePrice:1,rawText:rareRaw,
    prices:{'Exalted Orb':1},manualAction:true,goals:[{side:'prefix',families:['IncreasedLife'],minLevel:46}]});
  assert.equal(dead.res.ok,false);assert.equal(dead.res.code,'UNREACHABLE');
  const ulaman=pack.revealResults[ring.pool].find(x=>x.kind==='ulaman'&&pack.mods[x.id].side==='suffix');
  const ul=await runDone({baseId:ringId,pool:ring.pool,itemLevel:82,basePrice:1,rawText:rareRaw,
    prices:{'Orb of Transmutation':.2,'Regal Orb':.5,'Exalted Orb':1,'Preserved Collarbone':1,'Omen of Dextral Necromancy':1,'Omen of the Sovereign':1},
    manualAction:true,goals:[{side:'suffix',families:[pack.mods[ulaman.id].family],modIds:[ulaman.id],minLevel:65}]});
  assert.equal(ul.res.ok,true);assert.ok(ul.res.step.click.omens.includes('Omen of the Sovereign'));
  const st=await ul.host.step({rawText:raw('Ruby Ring','Rare',[strata('FireResist6','+33% to Fire Resistance'),'{ Suffix Modifier "Veiled" }\nDesecrated Suffix'])});
  assert.equal(st.ok,true);assert.equal(st.step.click.use,'Reveal the hidden modifier');
  const hybridId=pack.revealResults[ring.pool].map(x=>x.id).find(id=>pack.mods[id].family==='Strength'&&pack.mods[id].from==='desecrated');
  const keepSol=solveCraft({baseId:ringId,pool:ring.pool,itemLevel:82,basePrice:1,prices:{'Orb of Transmutation':.2,'Exalted Orb':1},
    goals:[{side:'suffix',families:['Strength'],modIds:[hybridId],minLevel:65}],
    item:{baseId:ringId,itemLevel:82,rarity:'Rare',limits:[3,3],mods:[{id:hybridId,side:'suffix',desecrated:true}]}},{coarse:true});
  assert.equal(stepCard(keepSol).click.use,'Finished');
});

test('P1-6: production visible regen, leech, reduced and no-number lines match, and the goal shows 13.1',async()=>{
  const bolt=Object.entries(pack.bases).find(([,b])=>b.level<=82&&pack.pools[b.pool].includes('AdditionalAmmo1'));
  assert.ok(bolt);
  for(const [baseEntry,id,line] of [
    [lookup('Ruby Ring'),'LifeRegeneration1','1.5 Life Regeneration per second'],
    [lookup('Ruby Ring'),'LifeLeech2','Leech 6.4% of Physical Attack Damage as Life'],
    [lookup('Cinched Boots'),'ReducedLocalAttributeRequirements1','15% reduced Attribute Requirements'],
    [bolt,'AdditionalAmmo1','Loads an additional bolt'],
  ]){
    const [baseId,b]=baseEntry;
    assert.equal(pastedItem(raw(b.name,'Rare',[strata(id,line)]),baseId,b.pool,pack).mods[0].id,id);
  }
  const [baseId]=lookup('Ruby Ring');
  const got=await craftMain().call('catalog-v2',{mode:'goals',baseId,query:'Life Regeneration'});
  const life=got.rows.find(r=>r.id==='LifeRegeneration');
  assert.ok(life.rows.some(r=>r.id==='LifeRegeneration7'&&r.value===13.1));
});

test('P1-9: worker shopping list and cost begin with the same real pasted click and every required Omen',
  {timeout:125000},async t=>{
    let settle;
    const complete=new Promise(resolve=>{settle=resolve;});
    const host=new CraftOptimizerHost({onProgress:p=>{ if(p.stage==='result')settle(p); }});
    t.after(()=>host.cancel());host.setSafeZone(true);
    const req={...make('Ruby Ring','IncreasedMana',54,{'Orb of Transmutation':.2,'Exalted Orb':20,
      'Omen of Greater Exaltation':1,'Omen of Sinistral Exaltation':1}),basePrice:10};
    const rawText=raw('Ruby Ring','Rare',[strata('IncreasedLife8','+128 to maximum Life')]);
    const initial=await host.plan({...req,rawText});
    assert.equal(initial.ok,true,JSON.stringify(initial));
    const result=await complete;
    assert.equal(result.ok,true,JSON.stringify(result));
    const count=result.risk.materialCounts;
    assert.ok(result.step.click.omens.length>0,'the reproduced pasted plan must recommend an Omen');
    for(const name of result.step.click.omens)assert.equal(count[name]?.usePct,100);
    const first=result.risk.practiceRun.average.steps[0];
    assert.equal(first.total,result.step.click.cost);
    assert.match(first.click,/Omen of Greater Exaltation/);
    const solved=solveCraft({...req,item:pastedItem(rawText,req.baseId,req.pool,pack)});
    const root=firstTrialEdges(solved);
    assert.ok(Math.abs(root.reduce((n,e)=>n+e.p,0)-1)<1e-8);
    assert.ok(sampleRisk(solved,{trials:20}).materialCounts[stepCard(solved).click.use]?.usePct===100);
  });

test('MIT equal-weight baseline stays 1 without any local user override',()=>{
  const equal=createCraftWeights();
  assert.equal(equal.resolve('IncreasedLife8',{itemClass:'Rings',stat:'IncreasedLife'}).weight,1);
  assert.equal(equal.resolve('IncreasedLife8',{itemClass:'Rings',stat:'IncreasedLife'}).basis,'equal');
});

test('P2-11: parser and paste IPC reject an Unmodifiable item before a plan',async()=>{
  const [baseId,b]=lookup('Ruby Ring'), text=raw('Ruby Ring','Rare',[strata('IncreasedLife8','+128 to maximum Life')],'Unmodifiable');
  assert.throws(()=>pastedItem(text,baseId,b.pool,pack),{code:'LOCKED_ITEM'});
  assert.equal((await craftMain().call('paste-v2',{rawText:text})).code,'LOCKED_ITEM');
});

test('P2-13: duplicate-name real bases resolve to the same pool, lowest level then ID',async()=>{
  for(const name of ['Ascetic Garb','Tournament Mail','Shrouded Mail']){
    const variants=Object.entries(pack.bases).filter(([,b])=>b.name===name)
      .sort(([a,x],[b,y])=>x.level-y.level||(a<b?-1:a>b?1:0));
    const got=await craftMain().call('paste-v2',{rawText:raw(name)});
    assert.equal(got.ok,true,JSON.stringify(got));assert.equal(got.item.baseId,variants[0][0]);
  }
});

test('P2-14: completed copied Ruby Ring has zero remaining spend without a white-base material price',()=>{
  const req=make('Ruby Ring','IncreasedLife',54,{'Exalted Orb':1});
  const text=raw('Ruby Ring','Rare',[strata('IncreasedLife8','+128 to maximum Life')]);
  const solution=solveCraft({...req,item:pastedItem(text,req.baseId,req.pool,pack)});
  const step=stepCard(solution);
  assert.equal(step.click.use,'Finished');assert.equal(step.click.cost,0);assert.equal(step.stop,false);
  assert.equal(sampleRisk(solution,{trials:8}).half_below,0);
});

test('P2-15/16: bloodmarked and upgrading paste occupy their slot and normalizePlan preserves halfDone',async()=>{
  const req=make('Ruby Ring');
  for(const [label,mark,bit] of [['Bloodmarked by Rithva','blood',BLOOD],['Upgrading Forgemark','upgrading',UP]]){
    const text=raw('Ruby Ring','Rare',['{ Suffix Modifier "" (Tier: 1) }\n'+label]);
    const got=await craftMain().call('paste-v2',{rawText:text});
    assert.equal(got.ok,true,JSON.stringify(got));assert.equal(got.item.observed[0].mark,mark);
    const item=pastedItem(text,req.baseId,req.pool,pack);
    const slot=rootState(buildModel(req),item).slots[0];
    assert.equal(slot&(MARK|bit),MARK|bit);
  }
  const norm=normalizePlan({...make('Ruby Ring','IncreasedLife',54,{'Orb of Transmutation':.2,'Exalted Orb':1}),
    halfDone:[{title:'Half-done ring',price:12,item:{rarity:'rare',mods:[]}}]});
  assert.equal(norm.halfDone?.length,1);
  assert.equal(norm.halfDone[0].price,12);
});

test('RC3/RC4 P1 regressions: Ring 54/82, Chaos retry cycle, Annul Omen starter, extra-slot isolation, Lord replan, Bloodmark U14, Catalyst floor, mock DOM without replaceChildren, Ctrl+Alt+C helper', {timeout:120000}, async t=>{
  const fullPrices={'Orb of Transmutation':0.2,'Greater Orb of Transmutation':0.486,'Perfect Orb of Transmutation':1.5,
    'Orb of Augmentation':0.15,'Greater Orb of Augmentation':0.4,'Perfect Orb of Augmentation':1.2,
    'Regal Orb':0.5,'Greater Regal Orb':2,'Perfect Regal Orb':8,'Orb of Alchemy':0.3,'Exalted Orb':1,
    'Greater Exalted Orb':4,'Perfect Exalted Orb':25,'Chaos Orb':2,'Greater Chaos Orb':10,'Perfect Chaos Orb':45,
    'Orb of Annulment':0.5,'Fracturing Orb':120,'Preserved Collarbone':1,'Preserved Rib':1,'Omen of Abyssal Echoes':2,
    'Omen of Sinistral Annulment':0.2,'Omen of Dextral Annulment':0.2,'Omen of Sinistral Exaltation':5,'Omen of Dextral Exaltation':5,
    'Omen of Greater Exaltation':8,'Omen of Whittling':25,'Omen of Light':150,'Omen of Sinistral Necromancy':3,'Omen of Dextral Necromancy':3,
    'Omen of the Sovereign':10,'Flesh Catalyst':1,'Omen of Catalysing Exaltation':12,'Auric Gold':20,'Eternal Gold':60};
  const host=new CraftOptimizerHost();
  t.after(()=>host.cancel());host.setSafeZone(true);
  const runFull=(req)=>new Promise((resolve,reject)=>{
    let done=false;
    host.onProgress=ev=>{ if(ev.stage==='result'&&!done){ done=true; resolve(ev); } };
    host.plan(req).then(first=>{ if(!first.ok&&!first.refining&&!done){ done=true; resolve(first); } }).catch(reject);
  });

  // 1. Ruby Ring (Life 54 + Fire Res 82) with full SAVED prices solves refined cleanly
  const [ringId,rb]=lookup('Ruby Ring');
  const ringRes=await runFull({baseId:ringId,pool:rb.pool,itemLevel:82,goals:[{side:'prefix',families:['IncreasedLife'],minLevel:54},{side:'suffix',families:['FireResistance'],minLevel:82}],basePrice:2,prices:fullPrices,budget:1000,manualAction:true});
  assert.equal(ringRes.ok,true,JSON.stringify(ringRes));assert.equal(ringRes.partial,false);

  // 2. Chaos-only Rare Ring (no white opener) solves cleanly via greatest-fixed-point safeMask
  const fireId=pack.pools[rb.pool].find(id=>pack.mods[id].family==='FireResistance'&&pack.mods[id].level>=40);
  const fm=pack.mods[fireId];
  const rareFireText=raw('Ruby Ring','Rare',[strata(fireId,fm.lines[0].replace(/\(\d+-\d+\)/,String(fm.rolls[0][0])))]);
  const chaosRes=await runFull({baseId:ringId,pool:rb.pool,itemLevel:82,rawText:rareFireText,goals:[{side:'prefix',families:['IncreasedLife'],minLevel:46}],basePrice:2,prices:{'Chaos Orb':10},manualAction:true});
  assert.equal(chaosRes.ok,true,JSON.stringify(chaosRes));
  assert.equal(chaosRes.step.click.use,'Chaos Orb');

  // 3. Replacement base (limits [3,3]) pasted into a +1 Suffix ([3,4]) plan gets extra=0
  const [bootsId,bb]=lookup('Cinched Boots');
  const plusSufItem=pastedItem(raw('Cinched Boots','Rare',[],'+1 Suffix Modifiers allowed (rune)'),bootsId,bb.pool,pack);
  const replItem=pastedItem(raw('Cinched Boots','Normal',[]),bootsId,bb.pool,pack);
  const bootsModel=buildModel({baseId:bootsId,pool:bb.pool,itemLevel:82,item:plusSufItem,limits:plusSufItem.limits,goals:[{side:'suffix',families:['FireResistance'],minLevel:40}],basePrice:2,prices:{'Exalted Orb':1}});
  assert.equal(rootState(bootsModel,plusSufItem).rarity&8,8);
  assert.equal(rootState(bootsModel,replItem).rarity&8,0);

  // 4. Lord Omen survives step -> duplicate step -> replan with lordHint
  const lowLifeId=pack.pools[rb.pool].find(id=>pack.mods[id].family==='IncreasedLife'&&pack.mods[id].level===1);
  const lm=pack.mods[lowLifeId];
  const ulaman=pack.revealResults[rb.pool].find(x=>x.kind==='ulaman');
  const uMod=pack.mods[ulaman.id];
  const lordPrices={'Orb of Transmutation':.2,'Regal Orb':.5,'Exalted Orb':1,'Preserved Collarbone':1,'Omen of Sinistral Necromancy':.2,'Omen of Dextral Necromancy':.2,'Omen of the Sovereign':.5};
  const lordReq={baseId:ringId,pool:rb.pool,itemLevel:82,goals:[{side:uMod.side,families:[uMod.family],modIds:[ulaman.id],minLevel:65}],basePrice:1,prices:lordPrices,manualAction:true};
  const rareLow=raw('Ruby Ring','Rare',[strata(lowLifeId,lm.lines[0].replace(/\(\d+-\d+\)/,String(lm.rolls[0][0])))]);
  const lordPlan=await runFull({...lordReq,rawText:rareLow});
  assert.equal(lordPlan.ok,true);
  const hiddenLine=uMod.side==='prefix'?'{ Prefix Modifier "Veiled" }\nDesecrated Prefix':'{ Suffix Modifier "Veiled" }\nDesecrated Suffix';
  const hiddenRing=raw('Ruby Ring','Rare',[strata(lowLifeId,lm.lines[0].replace(/\(\d+-\d+\)/,String(lm.rolls[0][0]))),hiddenLine]);
  const st1=await host.step({rawText:hiddenRing});
  assert.equal(st1.ok,true);assert.equal(st1.step.click.use,'Reveal the hidden modifier');
  const st2=await host.step({rawText:hiddenRing});
  assert.equal(st2.ok,true);assert.ok(Math.abs(st2.step.chance.kept-st1.step.chance.kept)<1e-6);
  const replanned=await runFull({...lordReq,rawText:hiddenRing,lordHint:{side:uMod.side==='prefix'?0:1,lord:'ulaman'}});
  assert.equal(replanned.ok,true);assert.equal(replanned.step.click.use,'Reveal the hidden modifier');

  // 5. Bloodmark canonicalizes across step() and sets U14 equalNoPercent on forge
  const bfId=pack.bloodforgedResults[rb.pool]['Bloodvial of Rithva'][0];
  const bfMod=pack.mods[bfId];
  const magicFire=raw('Ruby Ring','Magic',[strata(fireId,fm.lines[0].replace(/\(\d+-\d+\)/,String(fm.rolls[0][0])))]);
  const bfPlan=await runFull({baseId:ringId,pool:rb.pool,itemLevel:82,rawText:magicFire,goals:[{side:'suffix',families:[bfMod.family],modIds:[bfId],minLevel:65}],basePrice:1,
    prices:{'Orb of Transmutation':.2,'Regal Orb':.5,'Exalted Orb':1,'Bloodvial of Rithva':5},manualAction:true});
  assert.equal(bfPlan.ok,true);assert.equal(bfPlan.step.click.use,'Bloodvial of Rithva');
  const bloodmarked=raw('Ruby Ring','Magic',['{ Suffix Modifier "" (Tier: 1) }\nBloodmarked by Rithva']);
  const bfStep=await host.step({rawText:bloodmarked});
  assert.equal(bfStep.ok,true,JSON.stringify(bfStep));
  assert.equal(bfStep.step.click.use,'Finish the marked modifier');
  assert.ok(bfStep.step.flags.includes('U14'));
  assert.equal(bfStep.step.chance.equalNoPercent,true);

  // 6. Catalyst minimum roll, Poe2WinHelper includeAlt, and mock DOM without replaceChildren
  const catText=raw('Ruby Ring','Rare',['{ Suffix Modifier "of the Kaleidoscope" (Tier: 1) — 20% Increased }\n+10(10-13)% to all Elemental Resistances']);
  assert.ok(pastedItem(catText,ringId,rb.pool,pack).mods.length===1);
  const cs=fs.readFileSync(path.resolve(__dirname,'../overlay/win-helper/Poe2WinHelper.cs'),'utf8');
  assert.match(cs,/DispatchCopyChord\(includeAlt,\s*identity\)/);
  const uiSrc=fs.readFileSync(path.resolve(__dirname,'../overlay/renderer/craft-helper.js'),'utf8');
  assert.match(uiSrc,/function setChildren/);
});

test('RC5 P1 regressions: user local weight preserved, compact Sanguar Oil upgrade, fractured Annul+Essence finish, truncated MC nullification, special Essence catalog', async ()=>{
  const [ringId,rb]=lookup('Ruby Ring');
  // 1. User local weight preserved in Public Edition
  const userWp={resolve:(id)=>id==='IncreasedLife8'?{weight:1000,basis:'user',estimated:true}:{weight:1,basis:'equal',estimated:true}};
  const mUser=buildModel({baseId:ringId,pool:rb.pool,itemLevel:82,goals:[{side:'prefix',families:['IncreasedLife'],minLevel:54}],basePrice:1,prices:{'Orb of Transmutation':.2}},{weightProvider:userWp});
  assert.equal(mUser.rows[mUser.byId.get('IncreasedLife8')].weight,1000);

  // 2. Compact Upgrading Forgemark (Sanguar Oil) upgrades ilvl 12 Hale Ruby Ring instead of Start over
  const lowLifeId=pack.pools[rb.pool].find(id=>pack.mods[id].family==='IncreasedLife'&&pack.mods[id].level===1);
  const lm=pack.mods[lowLifeId];
  const haleRaw=`Item Class: Rings\nRarity: Magic\nRuby Ring\n--------\nItem Level: 12\n--------\n{ Prefix Modifier "${lm.name}" (Modifier Level: ${lm.level}) }\n${lm.lines[0].replace(/\(\d+-\d+\)/,String(lm.rolls[0][0]))}`;
  const upSol=solveCraft({baseId:ringId,pool:rb.pool,itemLevel:12,item:pastedItem(haleRaw,ringId,rb.pool,pack),
    goals:[{side:'prefix',families:['IncreasedLife'],minLevel:6}],basePrice:1,prices:{'Sanguar Oil':1,'Orb of Transmutation':1},manualAction:true});
  assert.equal(stepCard(upSol).click.use,'Sanguar Oil');
  assert.ok(stepCard(upSol).remaining.average<3);

  // 3. Fractured non-goal + low Life ring still finds Annul + Greater Essence of the Body (1.50 Ex) at basePrice=50
  const fireId=pack.pools[rb.pool].find(id=>pack.mods[id].family==='FireResistance'&&pack.mods[id].level>=40);
  const fm=pack.mods[fireId];
  const fracRaw=raw('Ruby Ring','Magic',[
    strata(fireId,fm.lines[0].replace(/\(\d+-\d+\)/,String(fm.rolls[0][0]))+' (fractured)'),
    strata(lowLifeId,lm.lines[0].replace(/\(\d+-\d+\)/,String(lm.rolls[0][0]))),
  ]);
  const fracSol=solveCraft({baseId:ringId,pool:rb.pool,itemLevel:82,item:pastedItem(fracRaw,ringId,rb.pool,pack),
    goals:[{side:'prefix',families:['IncreasedLife'],minLevel:46}],basePrice:50,
    prices:{'Orb of Transmutation':.2,'Orb of Annulment':.5,'Greater Essence of the Body':1},manualAction:true});
  assert.equal(stepCard(fracSol).click.use,'Orb of Annulment');
  assert.ok(stepCard(fracSol).remaining.average<3);

  // 4. Truncated MC nullification + special Essence catalog + decimal catalyst roll
  const bowPair=lookup('Crude Bow');
  const bowSol=solveCraft({baseId:bowPair[0],pool:bowPair[1].pool,itemLevel:82,
    goals:[{side:'prefix',families:['LocalPhysicalDamagePercent'],minLevel:82},{side:'suffix',families:['LocalIncreasedAttackSpeed'],minLevel:37}],
    basePrice:2,budget:10000,prices:{'Orb of Alchemy':1.16},manualAction:true});
  const truncRisk=sampleRisk(bowSol,{trials:100,maxClicks:50});
  assert.ok(truncRisk.truncatedTrials>0);
  assert.equal(truncRisk.insideBudgetPct,null);
  assert.equal(truncRisk.materialCounts['Orb of Alchemy'].median,null);
  const catDec=raw('Ruby Ring','Rare',['{ Suffix Modifier "of the Locust" (Tier: 1) — 25% Increased }\nLeech 8(7.5-8.6)% of Physical Attack Damage as Life']);
  assert.equal(pastedItem(catDec,ringId,rb.pool,pack).mods.length,1);
  const goalList=await craftMain().call('catalog-v2',{mode:'goals',baseId:ringId,query:'maximum quality'});
  assert.ok(goalList.rows.some(r=>r.modIds?.includes('EssenceBreach')));
});

test('RC6 P1 regressions: A->B->A step loop, Sanguar ilvl<=35 cap & Upgrading Forgemark bench step, Essence of the Breach fracture finish, marketGuards Exalt anchor', async t=>{
  const [ringId,rb]=lookup('Ruby Ring');
  const host=new CraftOptimizerHost();
  t.after(()=>host.cancel());host.setSafeZone(true);
  const runFull=(req)=>new Promise((resolve,reject)=>{
    let done=false;
    host.onProgress=ev=>{ if(ev.stage==='result'&&!done){ done=true; resolve(ev); } };
    host.plan(req).then(first=>{ if(!first.ok&&!first.refining&&!done){ done=true; resolve(first); } }).catch(reject);
  });

  // 1. A -> B -> A: Normal -> unwanted Magic -> fresh Normal returns Orb of Transmutation
  const normalRaw=raw('Ruby Ring','Normal',[]);
  const lowFireId=pack.pools[rb.pool].find(id=>pack.mods[id].family==='FireResistance'&&pack.mods[id].level===1);
  const lfm=pack.mods[lowFireId];
  const badMagicRaw=raw('Ruby Ring','Magic',[strata(lowFireId,lfm.lines[0].replace(/\(\d+-\d+\)/,String(lfm.rolls[0][0])))]);
  const r1=await runFull({baseId:ringId,pool:rb.pool,itemLevel:82,rawText:normalRaw,
    goals:[{side:'prefix',families:['IncreasedLife'],minLevel:54}],basePrice:1,prices:{'Orb of Transmutation':1},manualAction:true});
  assert.equal(r1.step.click.use,'Orb of Transmutation');
  const sB=await host.step({rawText:badMagicRaw});
  assert.equal(sB.ok,true);assert.equal(sB.step.click.use,'Start over');
  const sA2=await host.step({rawText:normalRaw});
  assert.equal(sA2.ok,true);assert.equal(sA2.step.click.use,'Orb of Transmutation');

  // 2. Sanguar Oil disallowed above ilvl 35, tracked seamlessly through Upgrading Forgemark at ilvl 12
  const up82=actionsFor(buildModel({baseId:ringId,pool:rb.pool,itemLevel:82,goals:[{side:'suffix',families:['FireResistance'],minLevel:12}],basePrice:10,prices:{'Sanguar Oil':2,'Orb of Transmutation':.2}}),{prices:{'Sanguar Oil':2,'Orb of Transmutation':.2}});
  assert.ok(up82.every(a=>a.name!=='Sanguar Oil'));
  const lowFire12=`Item Class: Rings\nRarity: Magic\nRuby Ring\n--------\nItem Level: 12\n--------\n{ Suffix Modifier "${lfm.name}" (Modifier Level: ${lfm.level}) }\n${lfm.lines[0].replace(/\(\d+-\d+\)/,String(lfm.rolls[0][0]))}`;
  const upPlan=await runFull({baseId:ringId,pool:rb.pool,itemLevel:12,rawText:lowFire12,
    goals:[{side:'suffix',families:['FireResistance'],minLevel:12}],basePrice:10,prices:{'Sanguar Oil':2,'Orb of Transmutation':.2},manualAction:true});
  assert.equal(upPlan.ok,true);assert.equal(upPlan.step.click.use,'Sanguar Oil');
  const marked12=`Item Class: Rings\nRarity: Magic\nRuby Ring\n--------\nItem Level: 12\n--------\n{ Suffix Modifier "" (Tier: 1) }\nUpgrading Forgemark`;
  const upStep=await host.step({rawText:marked12});
  assert.equal(upStep.ok,true,JSON.stringify(upStep));
  assert.equal(upStep.step.click.use,'Finish the marked modifier');
  assert.throws(()=>solveCraft({baseId:ringId,pool:rb.pool,itemLevel:12,item:pastedItem(marked12,ringId,rb.pool,pack),
    goals:[{side:'suffix',families:['FireResistance'],minLevel:12}],basePrice:10,prices:{'Sanguar Oil':2,'Orb of Transmutation':.2},manualAction:true}),{code:'UNVERIFIED_ITEM'});

  // 3. Essence of the Breach fractured lock finishes cleanly via host.step()
  const fireId=pack.pools[rb.pool].find(id=>pack.mods[id].family==='FireResistance'&&pack.mods[id].level>=40);
  const coldId=pack.pools[rb.pool].find(id=>pack.mods[id].family==='ColdResistance'&&pack.mods[id].level>=40);
  const strId=pack.pools[rb.pool].find(id=>pack.mods[id].family==='Strength'&&pack.mods[id].level>=40);
  const lifeId=pack.pools[rb.pool].find(id=>pack.mods[id].family==='IncreasedLife'&&pack.mods[id].level===1);
  const bMod=pack.mods.EssenceBreach;
  const rare4=raw('Ruby Ring','Rare',[
    strata(lifeId,pack.mods[lifeId].lines[0].replace(/\(\d+-\d+\)/,String(pack.mods[lifeId].rolls[0][0]))),
    strata(fireId,pack.mods[fireId].lines[0].replace(/\(\d+-\d+\)/,String(pack.mods[fireId].rolls[0][0]))),
    strata(coldId,pack.mods[coldId].lines[0].replace(/\(\d+-\d+\)/,String(pack.mods[coldId].rolls[0][0]))),
    strata(strId,pack.mods[strId].lines[0].replace(/\(\d+-\d+\)/,String(pack.mods[strId].rolls[0][0]))),
  ]);
  const bPlan=await runFull({baseId:ringId,pool:rb.pool,itemLevel:82,rawText:rare4,
    goals:[{side:bMod.side,families:[bMod.family],modIds:['EssenceBreach'],minLevel:1}],basePrice:10,
    prices:{'Essence of the Breach':1,'Orb of Transmutation':.2},manualAction:true});
  assert.equal(bPlan.ok,true);assert.equal(bPlan.step.click.use,'Essence of the Breach');
  const rareBreached=raw('Ruby Ring','Rare',[
    strata('EssenceBreach',bMod.lines[0].replace(/\(\d+-\d+\)/,String(bMod.rolls[0][0]))+' (fractured)'),
    strata(fireId,pack.mods[fireId].lines[0].replace(/\(\d+-\d+\)/,String(pack.mods[fireId].rolls[0][0]))),
    strata(coldId,pack.mods[coldId].lines[0].replace(/\(\d+-\d+\)/,String(pack.mods[coldId].rolls[0][0]))),
    strata(strId,pack.mods[strId].lines[0].replace(/\(\d+-\d+\)/,String(pack.mods[strId].rolls[0][0]))),
  ]);
  const bStep=await host.step({rawText:rareBreached});
  assert.equal(bStep.ok,true,JSON.stringify(bStep));
  assert.equal(bStep.step.click.use,'Finished');

  const {marketGuards}=require('../overlay/craft/craft-variants');
  assert.deepEqual(marketGuards({'Exalted Orb':{p90:50}},{'Exalted Orb':{buy:1,units:10}}),[]);
});

test('RC7 P1/P2 regressions: ilvl<=35 full-price Sanguar across classes, multi-step fracture continuity, A->B->A upgrade restore, truncated MC interval bounds, U14 multi-step suppression', async t=>{
  const host=new CraftOptimizerHost();
  t.after(()=>host.cancel());host.setSafeZone(true);
  const runFull=(req)=>new Promise((resolve,reject)=>{
    let done=false;
    host.onProgress=ev=>{ if(ev.stage==='result'&&!done){ done=true; resolve(ev); } };
    host.plan(req).then(first=>{ if(!first.ok&&!first.refining&&!done){ done=true; resolve(first); } }).catch(reject);
  });

  // 1. Low-level items (ilvl 12, 20, 28, 30, 34, 35) with FULL price list including all 3 Sanguar materials solve cleanly!
  const fullPrices={'Orb of Transmutation':.2,'Orb of Augmentation':.3,'Regal Orb':1,'Exalted Orb':1,'Orb of Alchemy':1.2,
    'Chaos Orb':2,'Orb of Annulment':3,'Sanguar Oil':2,'Sanguar Resin':2,'Sanguar Thread':2};
  for (const [baseName, ilvl, side, family] of [
    ['Ruby Ring', 12, 'suffix', 'FireResistance'],
    ['Ruby Ring', 30, 'suffix', 'FireResistance'],
    ['Ruby Ring', 35, 'prefix', 'IncreasedLife'],
    ['Crimson Amulet', 35, 'prefix', 'IncreasedLife'],
    ['Golden Greaves', 28, 'prefix', 'MovementVelocity'],
    ['Golden Plate', 35, 'prefix', 'IncreasedLife'],
    ['Crude Bow', 34, 'prefix', 'LocalPhysicalDamagePercent'],
    ['Wooden Club', 28, 'prefix', 'LocalPhysicalDamagePercent'],
    ['Bone Wand', 35, 'prefix', 'WandMoreSpellDamage'],
    ['Rawhide Belt', 20, 'prefix', 'IncreasedLife'],
  ]) {
    const [bId, b]=lookup(baseName);
    const mod=pack.pools[b.pool].map(id=>pack.mods[id]).find(m=>m.family===family&&m.side===side&&m.level<=ilvl);
    assert.ok(mod, `${baseName} ilvl ${ilvl} missing ${family}`);
    const sol=solveCraft({baseId:bId,pool:b.pool,itemLevel:ilvl,goals:[{side,families:[family],minLevel:mod.level}],
      basePrice:10,prices:fullPrices,manualAction:true});
    assert.ok(stepCard(sol).click.use, `${baseName} ilvl ${ilvl} must solve cleanly with Sanguar priced`);
  }

  // 2. Full-price Magic Ruby Ring ilvl 12 -> Sanguar Oil (2 Ex) -> bench -> fractured Fire Res -> Aug Life -> Finished + A->B->A!
  const [ringId,rb]=lookup('Ruby Ring');
  const lowFireId=pack.pools[rb.pool].find(id=>pack.mods[id].family==='FireResistance'&&pack.mods[id].level===1);
  const t2FireId=pack.pools[rb.pool].find(id=>pack.mods[id].family==='FireResistance'&&pack.mods[id].level===12);
  const life1Id=pack.pools[rb.pool].find(id=>pack.mods[id].family==='IncreasedLife'&&pack.mods[id].level===1);
  const lfm=pack.mods[lowFireId], t2m=pack.mods[t2FireId], lm=pack.mods[life1Id];
  const ring12Fire=`Item Class: Rings\nRarity: Magic\nRuby Ring\n--------\nItem Level: 12\n--------\n{ Suffix Modifier "${lfm.name}" (Modifier Level: ${lfm.level}) }\n${lfm.lines[0].replace(/\(\d+-\d+\)/,String(lfm.rolls[0][0]))}`;
  const upFull=await runFull({baseId:ringId,pool:rb.pool,itemLevel:12,rawText:ring12Fire,
    goals:[{side:'suffix',families:['FireResistance'],minLevel:12},{side:'prefix',families:['IncreasedLife'],minLevel:1}],
    basePrice:10,prices:fullPrices,manualAction:true});
  assert.equal(upFull.ok,true,JSON.stringify(upFull));
  assert.equal(upFull.step.click.use,'Sanguar Oil');
  assert.deepEqual(upFull.upgradeHint,{side:'suffix',id:lowFireId});
  const coldId=pack.pools[rb.pool].find(id=>pack.mods[id].family==='ColdResistance'&&pack.mods[id].level===1);
  const cm=pack.mods[coldId];
  const ring12Cold=`Item Class: Rings\nRarity: Magic\nRuby Ring\n--------\nItem Level: 12\n--------\n{ Suffix Modifier "${cm.name}" (Modifier Level: ${cm.level}) }\n${cm.lines[0].replace(/\(\d+-\d+\)/,String(cm.rolls[0][0]))}`;
  const stepB=await host.step({rawText:ring12Cold});
  assert.equal(stepB.ok,true);
  const stepA2=await host.step({rawText:ring12Fire});
  assert.equal(stepA2.ok,true);assert.equal(stepA2.step.click.use,'Sanguar Oil');
  const marked12=`Item Class: Rings\nRarity: Magic\nRuby Ring\n--------\nItem Level: 12\n--------\n{ Suffix Modifier "" (Tier: 1) }\nUpgrading Forgemark`;
  const stepMark=await host.step({rawText:marked12});
  assert.equal(stepMark.ok,true,JSON.stringify(stepMark));
  assert.equal(stepMark.step.click.use,'Finish the marked modifier');
  assert.deepEqual(stepMark.upgradeHint,{side:'suffix',id:lowFireId});
  const fracFire12=`Item Class: Rings\nRarity: Magic\nRuby Ring\n--------\nItem Level: 12\n--------\n{ Suffix Modifier "${t2m.name}" (Modifier Level: ${t2m.level}) }\n${t2m.lines[0].replace(/\(\d+-\d+\)/,String(t2m.rolls[0][0]))} (fractured)`;
  const stepFrac=await host.step({rawText:fracFire12});
  assert.equal(stepFrac.ok,true,JSON.stringify(stepFrac));
  assert.equal(stepFrac.step.click.use,'Orb of Augmentation');
  const doneRing12=`Item Class: Rings\nRarity: Magic\nRuby Ring\n--------\nItem Level: 12\n--------\n{ Prefix Modifier "${lm.name}" (Modifier Level: ${lm.level}) }\n${lm.lines[0].replace(/\(\d+-\d+\)/,String(lm.rolls[0][0]))}\n{ Suffix Modifier "${t2m.name}" (Modifier Level: ${t2m.level}) }\n${t2m.lines[0].replace(/\(\d+-\d+\)/,String(t2m.rolls[0][0]))} (fractured)`;
  const stepDone=await host.step({rawText:doneRing12});
  assert.equal(stepDone.ok,true,JSON.stringify(stepDone));
  assert.equal(stepDone.step.click.use,'Finished');

  // 3. Truncated MC never understates p90 or bypasses marketGuards
  const truncSol=solveCraft({baseId:ringId,pool:rb.pool,itemLevel:82,
    goals:[{side:'prefix',families:['IncreasedLife'],minLevel:46},{side:'suffix',families:['FireResistance'],minLevel:24}],
    basePrice:10,prices:{'Orb of Transmutation':.2,'Orb of Augmentation':1},manualAction:true});
  const truncMc=sampleRisk(truncSol,{trials:400,maxClicks:800});
  assert.ok(truncMc.truncatedTrials>0);
  assert.equal(truncMc.materialCounts['Orb of Augmentation'].p90,null);
  assert.equal(truncMc.materialCounts['Orb of Augmentation'].incomplete,true);
  const {marketGuards}=require('../overlay/craft/craft-variants');
  const guards=marketGuards(truncMc.materialCounts,{'Orb of Augmentation':{buy:1,units:1500}});
  assert.equal(guards[0]?.batch,true);

  // 4. Multi-step Bloodvial plan starting from Normal base suppresses insideBudgetPct (U14)
  const bfMod=pack.mods.ConquerorsMarakethRingBreakArmourOnStun1;
  if (bfMod) {
    const bfSol=solveCraft({baseId:ringId,pool:rb.pool,itemLevel:82,
      goals:[{side:bfMod.side,families:[bfMod.family],modIds:['ConquerorsMarakethRingBreakArmourOnStun1'],minLevel:1}],
      basePrice:2,budget:20,prices:{'Orb of Transmutation':.2,'Bloodvial of Rithva':5},manualAction:true});
    const bfRisk=sampleRisk(bfSol,{trials:200});
    assert.equal(bfRisk.usesUnverifiedOdds,true);
    assert.equal(bfRisk.insideBudgetPct,null);
  }

  // 5. 5-mod ilvl 35 Rare Ruby Ring with Sanguar Oil priced solves cleanly without OVER_BUDGET
  const mana1=pack.pools[rb.pool].find(id=>pack.mods[id].family==='IncreasedMana'&&pack.mods[id].level===1);
  const light1=pack.pools[rb.pool].find(id=>pack.mods[id].family==='LightningResistance'&&pack.mods[id].level===1);
  const rare5=`Item Class: Rings\nRarity: Rare\nTest Ring\nRuby Ring\n--------\nItem Level: 35\n--------\n`+
    [life1Id,mana1,coldId,lowFireId,light1].map(id=>{
      const m=pack.mods[id];
      return `{ ${m.side==='prefix'?'Prefix':'Suffix'} Modifier "${m.name}" (Modifier Level: ${m.level}) }\n${m.lines[0].replace(/\(\d+-\d+\)/,String(m.rolls[0][0]))}`;
    }).join('\n');
  const r5Plan=await runFull({baseId:ringId,pool:rb.pool,itemLevel:35,rawText:rare5,
    goals:[{side:'prefix',families:['IncreasedLife'],minLevel:33}],basePrice:2,
    prices:{...fullPrices,'Omen of Sinistral Annulment':.5,'Omen of Dextral Annulment':.5},manualAction:true});
  assert.equal(r5Plan.ok,true,JSON.stringify(r5Plan));
  assert.equal(r5Plan.partial,false);

  // 6. Already-applied Upgrading Forgemark keeps bench finish even when Sanguar Oil is banned/unpriced
  const markedBanned=await runFull({baseId:ringId,pool:rb.pool,itemLevel:12,rawText:marked12,
    upgradeHint:{side:'suffix',id:lowFireId},
    goals:[{side:'suffix',families:['FireResistance'],minLevel:12}],basePrice:10,
    prices:{'Orb of Transmutation':.2,'Orb of Augmentation':.3},bans:['Sanguar Oil'],manualAction:true});
  assert.equal(markedBanned.ok,true,JSON.stringify(markedBanned));
  assert.equal(markedBanned.step.click.use,'Finish the marked modifier');

  // 7. Post-roll banPrice prices the current rolled/finished item (0 Ex once Finished!)
  const doneCheck=await runFull({baseId:ringId,pool:rb.pool,itemLevel:12,rawText:ring12Fire,
    goals:[{side:'suffix',families:['FireResistance'],minLevel:12}],basePrice:10,
    prices:{'Sanguar Oil':2,'Orb of Transmutation':.2},manualAction:true});
  assert.equal(doneCheck.ok,true);
  await host.step({rawText:marked12});
  const finStep=await host.step({rawText:fracFire12});
  assert.equal(finStep.step.click.use,'Finished');
  const banAfter=await host.variant({kind:'ban',material:'Sanguar Oil',manualAction:true});
  assert.equal(banAfter.ok,true);assert.equal(banAfter.result.extra,0);
});

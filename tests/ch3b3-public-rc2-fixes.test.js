require('./helpers/isolated-env');
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const vm=require('node:vm');
const {createRequire}=require('node:module');
const {version}=require('../package.json');
const {ROOT,finishedHour,aggregate,createExchangeHistory}=require('../hub/ggg-exchange-history');
const {CurrencyRatesClient}=require('../hub/currency');
const {parsePoe2Item}=require('../hub/item-parser');
const {normalizeProspectiveItem}=require('../hub/rare-auto-pricer');
const {compactCoachScan}=require('../hub/coach-scan-receipt');
const {formatVerifiedCoachSimContext,activeSourcesForBuild,filterLabForHabits}=require('../hub/coach-context');
const {classifyStates}=require('../hub/coach-core/state-unused-engine');
const {runSynergySearch}=require('../hub/coach-core/synergy-search');
const {pack}=require('../hub/coach-packs/poe2-1.0');
const {planSimPass}=require('../hub/coach-sim-schema');
const {coachLessonsForPrompt}=require('../hub/kb');
const {Pob2HeadlessEngine}=require('../overlay/pob-engine');
const {refreshCharacterSheet}=require('../overlay/renderer/character-sheet-refresh');
const {openHero}=require('./helpers/renderer-page');

const read=file=>fs.readFileSync(path.resolve(__dirname,'..',file),'utf8');
const id=name=>'Metadata/Items/Currency/'+name;
const market=(a,b,na,nb,league='Fixture')=>({league,volume_traded:{[a]:na,[b]:nb}});
const json=markets=>new Response(JSON.stringify({markets}),{status:200,headers:{'Content-Type':'application/json'}});
function temp(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'poe2-exchange-fixture-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
function bow() {
  return parsePoe2Item(['Item Class: Bows','Rarity: Rare','Fixture Bow','Expert Dualstring Bow',
    '--------','Quality: +0%','Physical Damage: 60-120','Attacks per Second: 1.2','Sockets: S S',
    '--------','Item Level: 82','--------','100% increased Physical Damage'].join('\n'));
}
const hero={characterName:'FixtureHero'};
const comparison=(name,group,amount)=>({name,socketGroupIndex:group,unconditional:true,dpsDeltaPct:amount,points:1});
const wake=(off=1,on=10)=>({node:'Condition fixture',points:1,state:'conditionEnemyShocked',deltaOff:{dps:off},deltaOn:{dps:on}});
const scan=(extra={})=>({ok:true,kind:'synergy',label:'Conditional check',stateRestored:true,character:'FixtureHero',
  socketGroupIndex:2,budgetMsUsed:2100,wokeUp:[wake()],...extra});
const verified=(extra={})=>formatVerifiedCoachSimContext({verifiedRequests:[{kind:'synergy',label:'Conditional check',socketGroupIndex:2}],
  simulationResults:[scan()],build:hero,question:'Check my setup',...extra});

test('public GGG completed-hour endpoint matches documented base IDs and short IDs together', async t=>{
  const calls=[];
  const now=()=>Date.UTC(2026,0,2,12,10,0);
  const client=new CurrencyRatesClient(temp(t),{now,fetchImpl:async(url,opts)=>{
    calls.push(url);
    assert.equal(url,'https://web.poecdn.com/api/currency-exchange/poe2/'+finishedHour(now()));
    assert.equal(opts.headers.Authorization,undefined);
    assert.equal(opts.headers['User-Agent'],'PoE2Companion/'+version+' (contact: https://github.com/mistapitts/poe2-companion-public)');
    assert.equal(opts.redirect,'error');
    return json([
      market(id('CurrencyModValues'),id('CurrencyAddModToRare'),2,20),
      market('divine','exalted',1,16),
      market(id('CurrencyRerollRare'),'exalted',3,6),
      market(id('CurrencyUpgradeMagicToRare'),'exalted',1,7),
      market(id('CurrencyCorrupt'),'exalted',1,9),
      market('Metadata/Items/Currency/FixtureMoonOre','exalted',1,3),
      market('https://invalid.example/path','exalted',1,999),
      market('divine','exalted',1,45,'Other'),
    ]);
  }});
  const page=await client.getCategory('Fixture');
  assert.equal(page.divineExaltedRate,12);
  assert.equal(page.chaosExaltedRate,2);
  for(const name of ['Regal Orb','Vaal Orb','Chaos Orb']) assert.ok(page.rates.some(row=>row.name===name),name);
  assert.deepEqual((await client.searchAll('Fixture','Fixture Moon Ore')).rates,[]);
  assert.equal((await client.getCategory('Other')).divineExaltedRate,45);
  assert.equal(calls.length,1);
  assert.equal(ROOT,'https://web.poecdn.com/api/currency-exchange/poe2');
});

test('both currency ID representations produce exact in-game display names', ()=>{
  const samples=[
    ['alch','CurrencyUpgradeToRare','Orb of Alchemy'],['transmute','CurrencyUpgradeToMagic','Orb of Transmutation'],
    ['chance','CurrencyUpgradeRandomly','Orb of Chance'],['aug','CurrencyAddModToMagic','Orb of Augmentation'],
    ['annul','CurrencyRemoveMod','Orb of Annulment'],['mirror','CurrencyDuplicate','Mirror of Kalandra'],
    ['artificers-orb','CurrencyAddEquipmentSocket',"Artificer's Orb"],['gcp','CurrencyGemQuality',"Gemcutter's Prism"],
    ['bauble','CurrencyFlaskQuality',"Glassblower's Bauble"],['etcher','CurrencyMagicQuality',"Arcanist's Etcher"],
    ['scrap','CurrencyArmourQuality',"Armourer's Scrap"],['whetstone','CurrencyWeaponQuality',"Blacksmith's Whetstone"],
    ['wisdom','CurrencyIdentification','Scroll of Wisdom'],
    ['lesser-jewellers-orb','CurrencyAddSkillGemSocket3',"Lesser Jeweller's Orb"],['greater-jewellers-orb','CurrencyAddSkillGemSocket4',"Greater Jeweller's Orb"],
    ['perfect-jewellers-orb','CurrencyAddSkillGemSocket5',"Perfect Jeweller's Orb"],
  ];
  for(const [short,base,label] of samples) {
    const worlds=[market(short,'exalted',666,1332)];
    if(base) worlds.push(market(id(base),'exalted',1,2));
    const hits=aggregate(worlds,'Fixture').rates.filter(row=>row.id!=='exalted');
    assert.deepEqual(hits.map(row=>[row.name,row.exaltedValue]),[[label,2]],short);
  }
});

test('404 serves the last valid timestamp, coalesces retries, and recovers after the cooldown', async()=>{
  let when=Date.UTC(2026,1,5,18,15,0), calls=0, unpublished=false;
  const get=createExchangeHistory({now:()=>when,fetchImpl:async()=>{
    calls++;
    return unpublished ? new Response(null,{status:404}) : json([market('divine','exalted',1,calls)]);
  }});
  const first=await get('Fixture');
  when+=3_600_000; unpublished=true;
  const [a,b]=await Promise.all([get('Fixture'),get('Fixture')]);
  assert.deepEqual([a.hour,b.hour,a.cached,b.cached,calls],[first.hour,first.hour,true,true,2]);
  assert.equal((await get('Fixture',{forceRefresh:true})).hour,first.hour);
  when+=59_000;
  await get('Fixture'); assert.equal(calls,2);
  when+=1_000; unpublished=false;
  const next=await get('Fixture');
  assert.deepEqual([next.hour,next.cached,next.divineExaltedRate,calls],[first.hour+3600,false,3,3]);
  const empty=createExchangeHistory({now:()=>when,fetchImpl:async()=>new Response(null,{status:404})});
  await assert.rejects(empty('Fixture'),/has not been published/);
});

test('exchange names feed Whetstone crafting costs, apostrophe-insensitive search and Lineage gems', async t=>{
  const markets=[market(id('CurrencyWeaponQuality'),'exalted',10,1),market('iron-rune','exalted',2,3),
    market('greater-jewellers-orb','exalted',1,6),market('atziris-impatience','exalted',1,12),
    market('Metadata/Items/Gem/SupportGemEshsRadiance','exalted',1,25)];
  const rates=aggregate(markets,'Fixture').rates;
  const bowRates={rates,exaltedConversionVerified:true};
  assert.equal(normalizeProspectiveItem(bow(),{currencyRates:bowRates}).upgradeCostEx,5);
  const client=new CurrencyRatesClient(temp(t),{fetchImpl:async()=>json(markets)});
  for (const text of ["Greater Jeweller's Orb",'Greater Jewellers Orb','Greater Jeweller’s Orb']) {
    const found=await client.searchAll('Fixture',text);
    assert.equal(found.rates[0].name,"Greater Jeweller's Orb");
  }
  const lineage=await client.getCategory('Fixture','LineageSupportGems');
  assert.deepEqual(lineage.rates.map(row=>row.name),["Esh's Radiance","Atziri's Impatience"]);
  const hit=(await client.searchAll('Fixture',"Atziri's Impatience")).rates[0];
  assert.equal(hit.categoryLabel,'Lineage Gems');
  assert.equal((await client.lookupItem('Fixture',"Atziri's Impatience",'Support Gems')).exaltedValue,12);
});

test('guided update can launch without a live-import service and reports launcher failure', async()=>{
  const errors=[];
  const opts={guidedRefresh:async()=>({ok:false,error:'Fixture launcher did not start.'}),
    getStatus:()=>assert.fail('guided mode should not require a live status method'),
    fallback:()=>assert.fail('guided mode should not switch to paste'),onError:x=>errors.push(x)};
  assert.equal((await refreshCharacterSheet(opts)).ok,false);
  assert.deepEqual(errors,['Fixture launcher did not start.']);
  const stale=await refreshCharacterSheet({...opts,current:()=>false,guidedRefresh:()=>assert.fail('stale button must not launch')});
  assert.equal(stale.stale,true);
});

test('the real Build button restores the existing smart action, using only a mocked IPC handler', async t=>{
  const page=await openHero(t,{answers:{'pob:smart-action':()=>({ok:true})}});
  await page.click('build-smart-pob-btn');
  const calls=page.sent('pob:smart-action');
  assert.equal(calls.length,1);
  assert.equal(calls[0],'Hero');
  assert.equal(page.visible('build-paste-box'),false);
});

test('Ask quick replies verify the character and import before attempting a kept habit save', async t=>{
  const page=await openHero(t);
  const question='Remember I keep passive Quickstep because it helps me move';
  for (const answeringFor of [{forChar:'OtherHero'},{forChar:'Hero',forImportedAt:'older-import'}]) {
    const res=await page.evaluate('window.POE2_BUILD_COACH_BRIDGE.askDirect('+JSON.stringify({message:question,answeringFor})+')');
    assert.equal(res.ok,false);
    assert.match(res.reply,/asked this about OtherHero|your build was updated/i);
    assert.equal(page.app.pobBridge.loadCharacterMemory('Hero').habitNotes.length,0);
  }
  assert.equal(page.sent('POST /api/build/chat').length,0);
});

test('select red-flash physical benchmarks, not ordinary or other damage types', ()=>{
  const receipt=scan({baseline:{maxHit:{physical:15000,fire:13000,cold:11000,lightning:12000,chaos:14000}}});
  for (const wording of ['red flash','unblockable','slam']) {
    const text=verified({question:'Can I survive a T15 '+wording+' physical boss hit?',simulationResults:[receipt]});
    assert.match(text,/T15 \(physical\): measured Max Hit 15000; modeled reference 19052/);
    assert.doesNotMatch(text,/11908/);
  }
});

test('break-even only compares the right group and uses unrounded inputs', ()=>{
  const receipt=scan({wokeUp:[wake(0.049,2.149)]});
  const arc={...comparison('Arc comparison',2,1.1),rawDpsDeltaPct:1};
  const text=verified({pobLab:{nextPassives:[comparison('Spark comparison',1,2),arc]},
    simulationResults:[receipt]});
  assert.match(text,/Compared with Arc comparison, break-even is 45\.3% uptime/);
  assert.doesNotMatch(text,/47\.6|Spark comparison/);
  const unmatched=verified({pobLab:{socketGroupIndex:1,nextPassives:[comparison('Only Spark',1,1)]},
    simulationResults:[receipt]});
  assert.doesNotMatch(unmatched,/break-even|Only Spark/);
});

test('verified receipts preserve original ownership, group and compaction marker', ()=>{
  const other=scan({character:{characterName:'OtherHero'},payloadCompacted:true});
  const payload=compactCoachScan(compactCoachScan(other));
  assert.equal(payload.character.characterName,'OtherHero');
  assert.equal(payload.socketGroupIndex,2);
  assert.equal(payload.payloadCompacted,true);
  const text=verified({pobLab:{nextPassives:[comparison('Own Lab',2,4)]},simulationResults:[other]});
  assert.match(text,/did not finish/);
  assert.doesNotMatch(text,/Local synergy check for OtherHero|break-even|Own Lab/);
  const own=verified({simulationResults:[scan({payloadCompacted:true})]});
  assert.match(own,/Local synergy check for FixtureHero/);
  assert.match(own,/highest-ranked results/);
  assert.match(verified({simulationResults:[scan({socketGroupIndex:1})]}),/did not finish/);
});

test('unused-source inventory excludes a support fitted only to an inactive weapon set', ()=>{
  const fixture={measuredWeaponSet:1,skills:[
    {weaponSets:[1],activeSkill:{name:'Spark'},supports:[{name:'An Active Support'}]},
    {weaponSets:[2],activeSkill:{name:'Fireball'},supports:[{name:'Prolonged Duration I'}]},
  ]};
  assert.deepEqual(activeSourcesForBuild(fixture),['Spark','An Active Support']);
  assert.deepEqual(activeSourcesForBuild({...fixture,measuredWeaponSet:2}),['Fireball','Prolonged Duration I']);
});

test('reject invalid and contradictory synergy socket indices before the job can be queued', ()=>{
  for(const key of ['socketGroupIndex','skillGroupIndex']) {
    for(const n of [-1,0,101,1.25,true,[2],'not-a-group']) {
      const result=planSimPass([{kind:'synergy',label:'Check',[key]:n}]);
      assert.equal(result.run.length,0,JSON.stringify({key,n}));
      assert.equal(result.dropped.length,1);
    }
    assert.equal(planSimPass([{kind:'synergy',[key]:2}]).run[0].skillGroupIndex,2);
  }
  assert.equal(planSimPass([{kind:'synergy',socketGroupIndex:3,skillGroupIndex:2}]).run.length,0);
});

test('pinned lessons are included once, through the selective Coach prompt', ()=>{
  const text=verified();
  const lessons=coachLessonsForPrompt().split('\n').map(row=>row.replace(/^[-*]\s*/, '').trim()).filter(Boolean);
  assert.equal(lessons.length,3);
  for(const lesson of lessons) assert.equal(text.split(lesson).length,2,lesson);
  assert.doesNotMatch(read('hub/server.js'),/\bcuratedLessons\b|coachLessonsForPrompt\(/);
});

test('engine module can be loaded without Coach Hub modules; scan timeouts allow cold startup', async()=>{
  const file=path.resolve(__dirname,'../overlay/pob-engine.js');
  const local=createRequire(file);
  const target={module:{exports:{}},require:id=>{
    assert.doesNotMatch(id,/^\.\.\/hub\//,'Loading the engine must not eagerly load Hub modules');
    return local(id);
  },__dirname:path.dirname(file),__filename:file,process,Buffer,setTimeout,clearTimeout,URL,console};
  vm.runInNewContext(read('overlay/pob-engine.js'),target,{filename:file});
  assert.equal(typeof target.module.exports.Pob2HeadlessEngine,'function');
  for(const [slimMode,timeout] of [[true,15000],[false,20000]]) {
    const engine={normalizeSkillGroupTargets:()=>undefined,sendCommand:async(command,ms)=>{
      assert.equal(command.cmd,'COACH_SYNERGY_SCAN');
      assert.equal(ms,timeout);
      return scan();
    }};
    const out=await Pob2HeadlessEngine.prototype.runSynergyScan.call(engine,'<fixture/>',{slimMode});
    assert.equal(out.stateRestored,true);
  }
});

test('Lua scan selects the real damage unit and reserves time to restore before the hard cap', ()=>{
  const lua=read('overlay/pob-headless/coach_synergy.lua');
  assert.match(lua,/damage\(out, out\._showAverage == true\)/);
  assert.match(lua,/damage\(minion, minion\._showAverage == true\)/);
  assert.match(lua,/rateDps|realDps[\s\S]*Speed/);
  assert.match(lua,/opts\.slimMode and 3000 or 6000/);
  assert.match(lua,/capMs \* \(margin or 0\.85\)/);
  assert.match(lua,/expired\(0\.78\)/);
  assert.match(lua,/pcall\(restore\)[\s\S]*if used > capMs then[\s\S]*ok=false/);
  const bench=read('scripts/run-holdout-engine-bench.js');
  assert.match(bench,/cpuWithinBudget && wallWithinBudget/);
});

test('known real IDs use distinct verified currencies and correct exchange categories', async t=>{
  const rates=[
    [id('CurrencyUpgradeToRare'),'Orb of Alchemy','Currency',0.2],
    [id('CurrencyUpgradeMagicToRare'),'Regal Orb','Currency',0.5],
    ['CurrencyUpgradeRandomly','Orb of Chance','Currency',7],
    [id('CurrencyAddEquipmentSocket'),"Artificer's Orb",'Currency',0.3],
    [id('CurrencyMagicQuality'),"Arcanist's Etcher",'Currency',0.4],
    [id('CurrencyAddSkillGemSocket3'),"Lesser Jeweller's Orb",'Currency',0.6],
    [id('CurrencyAddSkillGemSocket4'),"Greater Jeweller's Orb",'Currency',6],
    [id('CurrencyAddSkillGemSocket5'),"Perfect Jeweller's Orb",'Currency',90],
    [id('CurrencyAddModToRare2'),'Greater Exalted Orb','Currency',8],
    ['metadata/items/soulcores/runeenhance','Iron Rune','Runes',0.7],
    ['OmenOnChaosLowestLevelMod','Omen of Whittling','Ritual',300],
    [id('CurrencyLesserEssenceLife'),'Lesser Essence of the Body','Essences',1.5],
  ];
  const client=new CurrencyRatesClient(temp(t),{fetchImpl:async()=>json([
    ...rates.map(([base,,,price])=>market(base,'exalted',10,price*10)),
    market('unknown-short-id','exalted',1,999),
    market('Metadata/Items/Currency/UnknownExchangeThing','exalted',1,999),
  ])});
  for(const [,name,category,price] of rates){
    const row=(await client.getCategory('Fixture',category)).rates.find(hit=>hit.name===name);
    assert.equal(row?.category,category,name);
    assert.equal(row?.exaltedValue,price,name);
  }
  assert.equal((await client.searchAll('Fixture','whittling')).rates[0].category,'Ritual');
  assert.equal((await client.lookupItem('Fixture','Omen of Whittling','Stackable Currency',null,'Currency')).category,'Ritual');
  assert.deepEqual((await client.searchAll('Fixture','unknown')).rates,[]);
  const page=await client.getCategory('Fixture');
  assert.ok(page.rates.every(row=>row.category==='Currency'));
  assert.equal(page.rates.some(row=>row.name==='Omen of Whittling'),false);
});

test('Lineage and short aliases combine before volume-weighted averaging',()=>{
  const result=aggregate([
    market('eshs-radiance','exalted',9,90),
    market('lineage-support-gem-eshs-radiance','exalted',1,100),
    market('Metadata/Items/Gem/SupportGemEshsRadiance','exalted',2,38),
    market('Metadata/Items/Gem/SupportGemAtzirisImpatience','exalted',1,12),
    market('artificers','exalted',2,8),market('artificers-orb','exalted',2,8),
  ],'Fixture');
  assert.deepEqual(result.rates.filter(row=>row.category==='LineageSupportGems').map(row=>[row.id,row.name,row.exaltedValue]),[
    ['eshs-radiance',"Esh's Radiance",19],['atziris-impatience',"Atziri's Impatience",12],
  ]);
  assert.equal(result.rates.filter(row=>row.id==='artificers-orb').length,1);
});

test('unpublished end-of-stream does not replace valid data or serve a quote older than 24 hours',async()=>{
  let time=Date.UTC(2026,1,5,18,15,0), calls=0, mode='valid';
  const get=createExchangeHistory({now:()=>time,fetchImpl:async url=>{
    calls++;
    if (mode==='missing') return new Response(null,{status:404});
    if (mode==='end') return Response.json({markets:[],next_change_id:Number(url.split('/').at(-1))});
    return json([market('divine','exalted',1,200)]);
  }});
  const previous=await get('Fixture');
  mode='end'; time+=24*3_600_000;
  const cached=await get('Fixture');
  assert.deepEqual([cached.hour,cached.cached,cached.divineExaltedRate],[previous.hour,true,200]);
  assert.equal((await get('Fixture',{forceRefresh:true})).hour,previous.hour);
  assert.equal(calls,2);
  time+=59_000;
  assert.equal((await get('Fixture')).hour,previous.hour);
  mode='valid'; time+=1000;
  assert.equal((await get('Fixture')).hour,previous.hour+24*3600);
  assert.equal(calls,3);
  time+=25*3_600_000; mode='end';
  await assert.rejects(get('Fixture'),/not been published/i);
  mode='missing';
  await assert.rejects(get('Fixture'),/not been published/i);
  const fresh=createExchangeHistory({now:()=>time,fetchImpl:async url=>
    Response.json({markets:[],next_change_id:url.split('/').at(-1)})});
  await assert.rejects(fresh('Fixture'),/not been published/i);
});

test('only incoming-hit questions use boss estimates and explicit Fire uses Fire Max Hit',()=>{
  const receipt=scan({baseline:{maxHit:{physical:12000,fire:30000,cold:8000,lightning:10000,chaos:9000}}});
  for(const question of ['Which support should I use for my slam skill?',
    'Which support should I use for my slam skill against T15 bosses?']){
    const text=verified({question,simulationResults:[receipt]});
    assert.doesNotMatch(text,/modeled reference|What hit you/i);
    assert.match(text,/Condition fixture/);
  }
  const explicit=verified({question:'Can I survive a T15 red-flash fire hit?',simulationResults:[receipt]});
  assert.match(explicit,/T15 \(fire\): measured Max Hit 30000; modeled reference 19846/);
  assert.doesNotMatch(explicit,/measured Max Hit 8000|T15 \(cold\)/);
  const generic=verified({question:'Can I survive a T15 red-flash elemental hit?',simulationResults:[receipt]});
  assert.match(generic,/T15 \(cold\): measured Max Hit 8000; modeled reference 19846/);
});

test('Coach does not ask about a quiet passive the player already chose to keep',()=>{
  const row={name:'Quickstep',reason:'no_effect_found'};
  const other={name:'Other passive',reason:'no_effect_found'};
  const note={entityKind:'passive',entityName:'Quickstep',scope:'character_only',rationale:'Movement',
    status:'active',updatedAt:'2026-01-01T00:00:00Z'};
  const lab={explainedQuietPassives:[row,other],respecCandidates:[row],respecWins:[row]};
  const filtered=filterLabForHabits(lab,[note]);
  assert.deepEqual(filtered.explainedQuietPassives,[other]);
  assert.deepEqual(filtered.respecCandidates,[]);
  assert.deepEqual(filtered.respecWins,[]);
  assert.deepEqual(lab.explainedQuietPassives,[row,other]);
  assert.deepEqual(filterLabForHabits(lab,[{...note,status:'retired'}]).explainedQuietPassives,[row,other]);
});

test('ordinary enemies are off and unrestored scan results carry no measured evidence',async()=>{
  for(const value of ['None','NONE',' 0 ',false,0,'off']){
    const boss=classifyStates(pack,{config:{enemyIsBoss:value}}).find(row=>row.id==='switch_enemyisboss');
    assert.ok(boss);
    assert.notEqual(boss.status,'already_on',String(value));
  }
  const boss=classifyStates(pack,{config:{enemyIsBoss:'Uber'}}).find(row=>row.id==='switch_enemyisboss');
  assert.equal(boss.status,'already_on');
  const result=await runSynergySearch(pack,{}, {receipt:{...scan({stateRestored:false}),
    synergyPairs:[{a:'First',b:'Second',lift:999}],nextPieces:[{source:'Not measured',percent:100}]}});
  assert.equal(result.measured,false);
  assert.deepEqual([result.wakes,result.pairs,result.nextPieces],[[],[],[]]);
});

test('scanner timing starts before skill resolution and holdout math keeps both timing gates',()=>{
  const worker=read('overlay/pob-headless/pob_worker.lua');
  const arm=worker.split('if cmd == "COACH_SYNERGY_SCAN" then')[1].split('elseif cmd == "LAB_REPORT" then')[0];
  assert.match(arm,/local startedAt = os\.clock\(\)[\s\S]*resolveTargetSkillGroups\([\s\S]*startedAt=startedAt/);
  const lua=read('overlay/pob-headless/coach_synergy.lua');
  assert.match(lua,/local started = opts\.startedAt or os\.clock\(\)/);
  assert.match(lua,/life=number\(minion\.Life\)[\s\S]*number\(minion\.ActiveMinionLimit\)/);
  const bench=read('scripts/run-holdout-engine-bench.js');
  assert.match(bench,/Number\.isFinite\(alternative\?\.rawDpsDeltaPct\)[\s\S]*gA:gain/);
  assert.match(bench,/stateRestored===true\) && cpuWithinBudget && wallWithinBudget/);
});

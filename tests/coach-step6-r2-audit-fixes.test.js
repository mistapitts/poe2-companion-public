require('./helpers/isolated-env');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { compactCoachScan } = require('../hub/coach-scan-receipt');
const { compareBossBenchmarks } = require('../hub/coach-core/defense-comparator');
const { runSynergySearch } = require('../hub/coach-core/synergy-search');
const { solveBreakEven } = require('../hub/coach-core/breakeven-solver');
const { mergeHabitNotes } = require('../hub/coach-core/habit-memory-bridge');
const { pack, permitsSwitch } = require('../hub/coach-packs/poe2-1.0');
const { validate } = require('../hub/coach-combat-switches');
const { formatCoachContext, formatVerifiedCoachSimContext, findCoachSynergies, filterLabForHabits,
  selectCoachCardsForPrompt, activeSourcesForBuild } = require('../hub/coach-context');
const { parseTargetBuildInput } = require('../hub/pob-parser');
const { mergeAdditionsIntoBuildJson } = require('../overlay/build-planner-export');
const { compile } = require('../scripts/rebuild-poe2-pack');
const { Pob2HeadlessEngine } = require('../overlay/pob-engine');
const { refreshCharacterSheet } = require('../overlay/renderer/character-sheet-refresh');
const { operationFromExplicitText } = require('../hub/coach-habit-command');

const wake = (node, dps = 11) => ({node,state:'conditionEnemyShocked',points:1,probeValue:true,deltaOff:{dps:2},deltaOn:{dps}});
const scan = (character = 'Fixture Hero') => ({ok:true,kind:'synergy',stateRestored:true,budgetMsUsed:2100,character,wokeUp:[wake('Fixture Branch')]});
const note = (more = {}) => ({id:'hab_fixture',entityKind:'passive',entityName:'Quickstep',rationale:'Steadier movement',
  scope:'character_only',updatedAt:'2026-01-01T00:00:00Z',...more});
const load = file => fs.readFileSync(path.resolve(__dirname,'..',file),'utf8');

test('large synergy receipts retain ranked rows and restoration under the local cap', () => {
  const payload = {...scan(),baseline:{dps:100},truncated:true,
    wokeUp:Array.from({length:30},(_,i)=>({...wake('Branch '+i,i+5), details:'x'.repeat(1200)})),
    states:Array.from({length:55},(_,i)=>({switchId:'Fixture '+i,status:'build_attainable'})),
    synergyPairs:Array.from({length:30},(_,i)=>({a:'Node '+i,b:'Other '+i,lift:i,extra:'x'.repeat(100)})),
    nextPieces:Array.from({length:18},(_,i)=>({slot:'ring',source:'Source '+i,percent:i})),
    stacks:Array.from({length:15},(_,i)=>({family:'duration',total:i})),
    secondary:Array.from({length:10},(_,i)=>({index:i+2,stats:{dps:100}}))};
  assert.ok(Buffer.byteLength(JSON.stringify(payload))>35000);
  const compact=compactCoachScan(payload);
  assert.ok(Buffer.byteLength(JSON.stringify(compact))<=14000);
  assert.equal(compact.stateRestored,true);
  assert.equal(compact.ok,true);
  assert.equal(compact.truncated,true);
  assert.equal(compact.payloadCompacted,true);
  assert.equal(compact.character,'Fixture Hero');
  assert.equal(compact.baseline.dps,100);
  assert.equal(compact.wokeUp[0].node,'Branch 29');
  assert.equal(compact.synergyPairs[0].a,'Node 29');
  assert.equal(compact.nextPieces[0].source,'Source 17');
  assert.ok(compact.wokeUp.length<=12 && compact.synergyPairs.length<=8 && compact.nextPieces.length<=8);
});

test('worker command binds scenario and preserves exact local failure', async () => {
  const opts={characterName:'Fixture Hero',slimMode:true,socketGroupIndex:2,selectedSkillGroups:['Fireball'],
    weaponSet:2,liveCharLevel:68,waystoneTier:'t11-15',campaignAct:7,farmingGoal:'bossing'};
  const fake={normalizeSkillGroupTargets: names=>names,sendCommand:async (cmd,timeout)=>{
    assert.equal(cmd.cmd,'COACH_SYNERGY_SCAN');
    for(const [key,value] of Object.entries(opts)) assert.deepEqual(cmd[key],value,key);
    assert.equal(timeout,15000);
    return {ok:false,stateRestored:true,truncated:true,budgetMsUsed:3005,error:'Path of Building took too long for this check.'};
  }};
  const result=await Pob2HeadlessEngine.prototype.runSynergyScan.call(fake,'<fixture/>',opts);
  assert.equal(result.ok,false);
  assert.equal(result.stateRestored,true);
  assert.equal(result.budgetMsUsed,3005);
  assert.match(result.error,/too long/);
});

test('the bound Coach and Council prompt paths both render calculated uptime and an honest clip check', () => {
  for (const mode of ['coach','council']) {
    const text=formatVerifiedCoachSimContext({mode,question:'Check this setup',build:{characterName:'Fixture Hero'},
      verifiedRequests:[{kind:'synergy',label:'Check'}],simulationResults:[{...scan(),label:'Check'}],
      pobLab:{nextPassives:[{name:'Plain comparison',unconditional:true,dpsDeltaPct:6,points:1}]}});
    assert.match(text,/Fixture Hero/);
    assert.match(text,/break-even is 44\.4% uptime/);
    assert.match(text,/existing clip/);
  }
  const text=formatVerifiedCoachSimContext({verifiedRequests:[{kind:'synergy',label:'Check'}],
    simulationResults:[{...scan(),label:'wrong label'}]});
  assert.match(text,/did not finish/);
  assert.doesNotMatch(text,/Fixture Branch/);
});

test('restored scans remain attributed to their own characters; failed scans stay unverified', () => {
  const a=scan('First Hero');
  const b={...scan('Second Hero'),wokeUp:[wake('Second Branch')]};
  const scans=findCoachSynergies([{tool:'run_synergy_scan',ok:true,data:a},b,{...b,stateRestored:false}]);
  assert.deepEqual(scans.map(x=>x.character),['First Hero','Second Hero']);
  const context=formatCoachContext({question:'compare',synergyScan:scans,build:{characterName:'First Hero'},
    pobLab:{nextPassives:[{name:'Plain comparison',unconditional:true,dpsDeltaPct:6,points:1}]}});
  assert.match(context,/First Hero:\nFixture Branch/);
  assert.match(context,/Second Hero:\nSecond Branch/);
  assert.equal((context.match(/44\.4%/g)||[]).length,1,'First Hero Lab must not be used for Second Hero');
});

test('state aliases retrieve real shock cards rather than model switch names', () => {
  const result=selectCoachCardsForPrompt({synergyScan:{...scan(),states:[{switchId:'conditionEnemyShocked',status:'already_on'}]}});
  assert.ok(result.included.some(({card})=>[
    ...(card.layer1?.matchSignals?.states || []),...(card.layer2?.states || []),
  ].some(signal=>/shock/i.test(signal))));
});
test('named boss attack wins over generic references; damage warnings identify their actual type', () => {
  const synergyScan={...scan(),baseline:{maxHit:{physical:100,fire:200,cold:100,lightning:400,chaos:50}}};
  const named=formatCoachContext({question:'Can I survive Atziri phase two Flesh Bubble?',synergyScan,build:{characterName:'Fixture Hero'}});
  assert.match(named,/Flesh Bubble[\s\S]*Dodge this hit/);
  assert.doesNotMatch(named,/Arbiter Donut/);
  const generic=formatCoachContext({question:'Can I survive a boss?',synergyScan});
  assert.match(generic,/T15 \(physical\): measured Max Hit 100; modeled reference 11908/);
  assert.match(generic,/T15 \(cold\): measured Max Hit 100; modeled reference 11908/);
});
test('Layer 1 permits a native damage type or a custom pack group without a game taxonomy', () => {
  const p={bossBenchmarks:{benchmarks:[{id:'x',damageType:'energy',rawHitCeiling:7}]}};
  assert.equal(compareBossBenchmarks(p,{maxHit:{energy:8}})[0].capacity,8);
  p.bossBenchmarks.damageGroups={energy:['flux','plasma']};
  assert.equal(compareBossBenchmarks(p,{maxHit:{flux:10,plasma:5}})[0].capacity,5);
});
test('kept notes survive empty newer files and suppress the real respec list', () => {
  assert.equal(mergeHabitNotes([note()],[]).length,1);
  const retirement=note({id:'legacy-label',status:'retired',updatedAt:'2026-02-01T00:00:00Z'});
  assert.equal(mergeHabitNotes([retirement],[note()])[0].status,'retired');
  assert.deepEqual(filterLabForHabits({respecWins:[{name:'Quickstep'},{name:'Other'}]},[note()]).respecWins,[{name:'Other'}]);
  assert.equal(operationFromExplicitText('Remember I keep passive Quickstep because I like the movement').op,'add');
});
test('active sources include equipped skills and supports but not swap-set or disabled gear', () => {
  const fixture={measuredWeaponSet:2,equipped:{'Weapon 1':{name:'Swap away'},'Weapon 1 Swap':{name:'Measured'},
    Amulet:{name:'Amulet',anointment:'Quickstep'}},skills:[{activeSkill:{name:'Spark'},supports:[{name:'Prolonged Duration I'},{name:'Disabled',enabled:false}]}]};
  const sources=activeSourcesForBuild(fixture);
  assert.deepEqual(sources,['Measured','Amulet','Quickstep','Spark','Prolonged Duration I']);
  assert.doesNotMatch(formatCoachContext({question:'What are sources of Skill Effect Duration?',build:fixture}),/Possible source to check: Prolonged Duration I \(/);
});
test('worker-shaped pairs and earned pieces use numeric ranking', async () => {
  const result=await runSynergySearch(pack,{}, {receipt:{...scan(),synergyPairs:[{a:'A',b:'B',lift:3}],
    nextPieces:[{source:'Small',percent:1},{source:'Big',percent:20}]}});
  assert.equal(result.wakes[0].node,'Fixture Branch');
  assert.equal(result.pairs[0].synergyLift,3);
  assert.equal(result.nextPieces[0].source,'Big');
});
test('dynamic switch and build export validation preserve strict types', () => {
  assert.equal(permitsSwitch('enemyIsBoss','Uber'),true);
  assert.equal(permitsSwitch('multiplierWitheredStackCount',11),false);
  assert.equal(validate({enemyLevel:null}),null);
  assert.equal(validate({enemyLevel:true}),null);
  assert.equal(validate({enemyLevel:''}),null);
  assert.equal(validate({multiplierWitheredStackCount:10}).multiplierWitheredStackCount,10);
  assert.deepEqual(JSON.parse(compile()),JSON.parse(load('overlay/pob-headless/coach_pack_runtime.json')));
  for(const bad of [null,'2',1.5,3]){
    assert.throws(()=>mergeAdditionsIntoBuildJson({passives:[{id:'9',weapon_set:bad}]}),/weapon set/);
    assert.throws(()=>mergeAdditionsIntoBuildJson({passives:[]},{passives:[{id:'9',weapon_set:bad}]}),/weapon set/);
  }
});
test('always-winning decreasing gains remain above the benchmark at the duty cap', () => {
  const out=solveBreakEven({gA:5,gCOff:10,gCOn:6,isConsumed:true,generationRate:1,consumptionRate:2});
  assert.equal(out.comparisonStatus,'always_wins');
  assert.equal(out.dutyCycleCapPct,50);
  assert.equal(out.clearsMinimumAtCap,true);
});
test('blocked share links yield actionable copy and do not download', async () => {
  const url='https://poe.ninja/poe2/pob/Fixture123';
  const out=await parseTargetBuildInput(url);
  assert.equal(out.kind,'invalid');
  assert.equal(out.site,'poe.ninja');
  assert.equal(out.pageUrl,url);
  assert.match(out.error,/Copy the PoB2 export code.*pobb\.in/);
});
test('refresh failures persist in a notification, but stale results do not', async () => {
  const errors=[];
  const input={build:{characterName:'Fixture',importSource:'pob2-live'},
    getStatus:async()=>({ok:true,headlessAvailable:true,liveAuth:{available:true,connected:true}}),
    refresh:async()=>({ok:false,error:'Character update is temporarily unavailable.'}),onError:message=>errors.push(message)};
  assert.equal((await refreshCharacterSheet(input)).ok,false);
  assert.deepEqual(errors,['Character update is temporarily unavailable.']);
  assert.equal((await refreshCharacterSheet({...input,current:()=>false})).stale,true);
  assert.equal(errors.length,1);
});
test('worker source measures each switch at zero independently and verifies restore', () => {
  const lua=load('overlay/pob-headless/coach_synergy.lua');
  assert.match(lua,/offValue = false[\s\S]*offValue = 0[\s\S]*input\[state\.key\] = offValue[\s\S]*local freshOff, freshBase/);
  assert.match(lua,/conditionalLift\(delta, offGain\)[\s\S]*if lift >= 2 then/);
  assert.match(lua,/replace\(input, saved\)[\s\S]*pcall\(restore\)/);
});

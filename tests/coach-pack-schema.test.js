require('./helpers/isolated-env');
'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const vm=require('node:vm');
const {pack,localIndex}=require('../hub/coach-packs/poe2-1.0');
const {validate}=require('../hub/coach-combat-switches');
const {compile}=require('../scripts/rebuild-poe2-pack');
const refresh=require('../overlay/renderer/character-sheet-refresh');
const root=path.join(__dirname,'..');
const folder=path.join(root,'kb/packs/poe2-1.0');
test('shipped Layer 2 pack and narrow runtime registry have reproducible schemas and hashes',()=>{
  const manifest=require('../kb/packs/poe2-1.0/pack_manifest.json');
  for(const [name,row] of Object.entries(manifest.artifacts)){
    const data=fs.readFileSync(path.join(folder,name));
    assert.equal(crypto.createHash('sha256').update(data).digest('hex'),row.sha256,name);
    assert.equal(data.length,row.bytes,name);
  }
  assert.ok(pack.switches.switches.length>187);
  assert.ok(pack.states.mechanics.length>185);
  assert.ok(pack.cards.cards.length>0);
  assert.ok(pack.bossBenchmarks.benchmarks.every(r=>r.provenance==='provisional_game_file_model'));
  assert.deepEqual(JSON.parse(compile()),require('../overlay/pob-headless/coach_pack_runtime.json'));
  assert.ok(localIndex.query(2,{mechanic:'freeze'}).record);
});
test('server and sandbox agree on accepted switch values, and reject unknown keys, type confusion and exclusive settings',()=>{
  const sandbox={window:{}};
  vm.runInNewContext(fs.readFileSync(path.join(root,'hub/coach-combat-switches.js'),'utf8'),sandbox);
  for(const [input,pass] of [
    [{conditionEnemyShocked:false},true],[{usePowerCharges:true},true],[{unknownSwitch:true},false],[{conditionEnemyShocked:'false'},false],
    [{conditionLowLife:true,conditionFullLife:true},false],[JSON.parse('{"__proto__":true}'),false],
  ]){
    const local=validate(input);
    const browser=vm.runInNewContext('window.POE2_COMBAT_SWITCHES.validate(JSON.parse('+JSON.stringify(JSON.stringify(input))+'))',sandbox);
    assert.equal(Boolean(local),pass,JSON.stringify(input));
    assert.equal(JSON.stringify(browser),JSON.stringify(local));
  }
});
test('1.0.1 mechanics keep exposure, Withered and Curse calculations distinct',()=>{
  assert.equal(pack.calculatorAdapter.exposure(),-30);
  assert.equal(pack.calculatorAdapter.withered(11),50);
  assert.equal(pack.calculatorAdapter.curseCanApply(17,78),true);
  assert.equal(pack.calculatorAdapter.curseCanApply(17,79),false);
  assert.equal(pack.calculatorAdapter.curseCanApply(18,82),true);
});

test('selected linked character refreshes in place; missing prerequisites keep existing fallback',async()=>{
  const build={characterName:'Fixture',importSource:'pob2-live'};
  let got='',fallback=''; const lines=[];
  const status={installed:true,headlessAvailable:true,liveAuth:{available:true,connected:true}};
  const args={build,getStatus:async()=>status,refresh:async name=>{got=name;return {ok:true};},fallback:why=>fallback=why,onStatus:s=>lines.push(s)};
  assert.equal((await refresh.refreshCharacterSheet(args)).ok,true);
  assert.equal(got,'Fixture'); assert.equal(fallback,''); assert.match(lines[0],/Updating/);
  assert.equal((await refresh.refreshCharacterSheet({...args,build:{characterName:'Fixture'}})).reason,'initial_import');
  assert.equal(fallback,'initial_import');
  assert.equal((await refresh.refreshCharacterSheet({...args,getStatus:async()=>({...status,liveAuth:{available:true,connected:false}})})).reason,'sign_in');
  assert.equal(fallback,'sign_in');
  assert.equal((await refresh.refreshCharacterSheet({...args,current:()=>false})).stale,true);
});

test('unsupported guide imports return instructions without a network request',async()=>{
  const {resolvePobInputToXml}=require('../hub/pob-parser');
  const old=globalThis.fetch;
  let calls=0;
  globalThis.fetch=async()=>{calls++;throw Error('Unexpected network lookup');};
  try{
    for(const host of ['poe.ninja','poe2.ninja']){
      await assert.rejects(resolvePobInputToXml('https://'+host+'/poe2/pob/fixture1'),/copy the PoB2 export code.*pobb\.in/i);
    }
    assert.equal(calls,0);
  }finally{globalThis.fetch=old;}
});

test('browser-safe simulator admits a bounded read-only synergy check and rejects placed combat controls',()=>{
  const browser={window:{}};
  for(const file of ['coach-combat-switches.js','coach-sim-schema.js']) vm.runInNewContext(fs.readFileSync(path.join(root,'hub',file),'utf8'),browser);
  const plan=vm.runInNewContext(
    'window.POE2_COACH_SIM.planSimPass([{kind:"synergy",skillGroupIndex:2},{kind:"synergy",configOverrides:{enemyLevel:90}},{configOverrides:{conditionEnemyShocked:"true"}}])',browser);
  assert.equal(plan.run.length,1);
  assert.equal(plan.run[0].kind,'synergy');
  assert.equal(plan.dropped.length,2);
});

test('v1 .build passive exports allow sets 0 through 2 and reject weapon set 3',()=>{
  const {mergeAdditionsIntoBuildJson}=require('../overlay/build-planner-export');
  for(const weapon_set of [0,1,2]){
    const {merged}=mergeAdditionsIntoBuildJson({passives:[]},{passives:[{id:'fixture',weapon_set}]});
    assert.equal(merged.passives[0].weapon_set,weapon_set);
  }
  assert.throws(()=>mergeAdditionsIntoBuildJson({passives:[]},{passives:[{id:'fixture',weapon_set:3}]}),/weapon set/);
  assert.throws(()=>mergeAdditionsIntoBuildJson({passives:[{id:'fixture',weapon_set:3}]}),/weapon set/);
});

'use strict';
require('./helpers/isolated-env');
const test=require('node:test');
const assert=require('node:assert/strict');
const {formatSimulationResultsForCoach}=require('../hub/pob-parser');
const {Pob2HeadlessEngine}=require('../overlay/pob-engine');

test('What-if receipts keep the requested and measured weapon sets through the engine and prompt',async()=>{
  const engine=new Pob2HeadlessEngine();
  for (const weaponSet of [1,2,3]) {
    const proof={ok:true,requestedWeaponSet:weaponSet,measuredWeaponSet:weaponSet,weaponSetApplied:true,
      before:{weaponSet},after:{weaponSet},dpsDeltaPct:12,ehpDeltaPct:0,lifeDelta:0};
    engine.sendCommand=async command=>{
      assert.equal(command.cmd,'SIMULATE_WHATIF');
      assert.equal(command.weaponSet,weaponSet);
      return {...proof};
    };
    const result=await engine.simulateWhatIf('<PathOfBuilding2/>',{weaponSet,addNodeNames:['Ingenuity']});
    const format=row=>formatSimulationResultsForCoach([{...row,label:'Test',kind:'whatif'}]);
    assert.equal(result.measuredWeaponSet,weaponSet);
    assert.equal(result.weaponSetApplied,true);
    assert.match(format(result),new RegExp('measured on Weapon Set '+weaponSet));
    for (const change of [{measuredWeaponSet:weaponSet===1?2:1},{weaponSetApplied:false},{after:{weaponSet:4}}]) {
      const prompt=format({...result,...change});
      assert.match(prompt,/weapon set mismatch/i);
      assert.doesNotMatch(prompt,/DPS|12%/i);
    }
  }
});

test('Duplicate sockets reserve exact indices, then matching levels and quality, before ordered fallback',()=>{
  const {mergeGemCopies}=require('../hub/coach-gem-copies');
  const socket=(gemIndex,level,quality=0)=>({socketGroupIndex:1,gemIndex,name:'Comet',level,quality,isSupport:false});
  const saved=[socket(1,14),socket(2,18),socket(3,14,20),socket(4,14)];
  const live=[socket(2,14),socket(undefined,14,20),socket(undefined,14),socket(undefined,19),
    {...socket(undefined,14),isSupport:true}].map((row,index)=>({...row,index}));
  const merged=mergeGemCopies(saved,live,name=>name,(a,b)=>({...a,...b}));
  assert.deepEqual(merged.map(g=>g.index),[2,0,1,3,4]);
});

test('Repeated skill evidence preserves the separate Comet levels and assignments',()=>{
  const {normalizeBuildEvidence}=require('../hub/coach-context');
  for (const levels of [[14,18],[18,14]]) {
    const gems=levels.map((level,i)=>({name:'Comet',level,weaponSets:[i+1],isSupport:false}));
    const group={socketGroupIndex:1,activeSkill:{name:'Cast on Critical'},gems,otherActiveGems:gems};
    const second={...group,gems:gems.slice().reverse(),otherActiveGems:gems.slice().reverse()};
    const evidence=normalizeBuildEvidence({skills:[group],headlessSkills:[second]});
    for (const key of ['gems','otherActiveGems']) assert.deepEqual(evidence.skills[0][key],gems);
  }
});

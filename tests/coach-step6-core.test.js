require('./helpers/isolated-env');
'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {solveBreakEven}=require('../hub/coach-core/breakeven-solver');
const {compareDefense,compareBossBenchmarks}=require('../hub/coach-core/defense-comparator');
const {limitsFor,synergyLift}=require('../hub/coach-core/synergy-search');
const {applyHabitNote,habitDecision,formatHabitBlock}=require('../hub/coach-core/habit-memory-bridge');
const {createCardRetriever}=require('../hub/coach-core/card-retriever');
test('break-even accounts for cost, detrimental off-state, and unknown resource uptime',()=>{
  assert.equal(solveBreakEven({gA:6,gCOff:-2,gCOn:14}).breakEvenUptimePct,50);
  assert.equal(solveBreakEven({gA:6,gCOff:-2,gCOn:14,candidateCost:2}).breakEvenUptimePct,87.5);
  const unknown=solveBreakEven({gA:6,gCOff:0,gCOn:10,isConsumed:true});
  assert.equal(unknown.status,'consumed_state_duty_cycle');
  assert.equal(unknown.dutyCycleCapPct,null);
  assert.ok(unknown.clipCheckPrompt.needed);
  const capped=solveBreakEven({gA:6,gCOff:0,gCOn:10,isConsumed:true,generationRate:3,consumptionRate:6});
  assert.equal(capped.dutyCycleCapPct,50);
  assert.equal(capped.clearsMinimumAtCap,false);
  assert.equal(solveBreakEven({gA:10,gCOn:40,gCOff:0,lethalDefense:true}).status,'situational_defense_warning');
});
test('defense flags a worse max hit even if effective hit pool improves and never calls a provisional boss test safe',()=>{
  const before={maxHit:{physical:9000,fire:6000},ehp:10000};
  const after={maxHit:{physical:9500,fire:5500},ehp:12000};
  const check=compareDefense(before,after);
  assert.deepEqual(check.declines,['fire']);
  assert.equal(check.divergence,true);
  const [boss]=compareBossBenchmarks({bossBenchmarks:[{id:'fixture',damageType:'fire',rawHitCeiling:1000,redFlash:true,dodgeMandatory:true}]},after);
  assert.equal(boss.landing.block,false);
  assert.equal(boss.coversModel,false);
  assert.equal(boss.testedSafe,false);
});
test('one character can keep a choice; another character or unconfirmed model cannot set it',()=>{
  const memory={memoryId:'fixture',habitNotes:[]};
  const op={op:'add',entityKind:'skill',entityName:'Fixture Strike',rationale:'I like its timing.'};
  assert.equal(applyHabitNote(memory,op,{characterId:'fixture'}),memory);
  assert.equal(applyHabitNote(memory,op,{playerConfirmed:true,characterId:'wrong'}),memory);
  const next=applyHabitNote(memory,op,{playerConfirmed:true,characterId:'fixture',now:'2026-01-01T00:00:00Z'});
  assert.equal(next.habitNotes[0].scope,'character_only');
  assert.match(formatHabitBlock(next,500),/Fixture Strike/);
});
test('card retrieval enforces both size modes and does not replace pinned rules',()=>{
  const cards=Array.from({length:14},(_,i)=>({id:'c'+i,layer1:{lesson:'Comparative lesson '+i,matchSignals:{states:['s']}},
    layer2:{game:'Stub',patchFamily:'0.1',example:'Example '+i}}));
  const retrieve=createCardRetriever({game:'Stub',patchFamily:'0.1',cards},{pinnedLessons:['Pinned lesson.']});
  const normal=retrieve({states:['s']});
  const council=retrieve({states:['s']},{council:true});
  assert.equal(normal.included.length,5); assert.equal(council.included.length,8);
  assert.ok(normal.prompt.length<=2200 && council.prompt.length<=3400);
  assert.match(council.prompt,/Pinned lesson/);
});

test('synergy arithmetic does not claim unmeasured values and keeps separate Slim and Standard bounds',()=>{
  assert.equal(synergyLift({both:32,left:10,right:11}),11);
  assert.equal(synergyLift({both:32,left:10}),null);
  assert.deepEqual(limitsFor(true),{budgetMs:3000,states:6,path:8,pairs:16,pieces:8});
  assert.deepEqual(limitsFor(false),{budgetMs:6000,states:12,path:10,pairs:40,pieces:16});
});

require('./helpers/isolated-env');
'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const { selectCoachCardsForPrompt,coachLessonsForPrompt,getSharedPoe2LocalIndex }=require('../hub/kb');
const { formatCoachContext,findCoachSynergy,filterLabForHabits,formatClipCheck }=require('../hub/coach-context');
const { operationFromExplicitText }=require('../hub/coach-habit-command');
const { applyHabitNote }=require('../hub/coach-core/habit-memory-bridge');
const { checkHoldoutLeakage }=require('../scripts/check-holdout-leakage');
const {validateManifest,percentile95}=require('../scripts/run-holdout-engine-bench');
const seal=require('./holdout/holdout_poe2_1_0_sealed.json');
const root=path.resolve(__dirname,'..');
test('Coach and Council preserve pinned lessons and use the versioned card caps',()=>{
  assert.match(coachLessonsForPrompt(),/Bonded modifiers/);
  assert.match(coachLessonsForPrompt(),/Persistent Spirit skill/);
  assert.match(coachLessonsForPrompt(),/Mana|mana/);
  const question='How can I tell whether conditional damage is worth keeping?';
  for(const [mode,count,chars] of [['coach',5,2200],['council',8,3400]]){
    const result=selectCoachCardsForPrompt({mode,question});
    assert.match(result.prompt,/saved goals\/habits remain authoritative/);
    assert.match(result.prompt,/Bonded modifiers/);
    assert.equal(result.maxCards,count);
    assert.ok(result.included.length<=count&&result.prompt.length<=chars);
    assert.ok(result.included.every(row=>row.card.layer2.game==='PoE 2'));
  }
});
test('unrestored scans cannot turn into advice and verified scans do not surface internal switches',()=>{
  const row={ok:true,kind:'synergy',stateRestored:true,wokeUp:[
    {node:'Fixture Branch',points:1,state:'conditionEnemyShocked',deltaOn:{dps:11},deltaOff:{dps:2}},
  ]};
  assert.equal(findCoachSynergy([{...row,stateRestored:false}]),null);
  assert.equal(findCoachSynergy([row]),row);
  const clipContext='Grab Current Clip, 30 seconds';
  const input={question:'Fixture',pobLab:{ nextPassives:[{name:'Plain comparison',unconditional:true,dpsDeltaPct:6,points:1}] },synergyScan:row,clipContext};
  const text=formatCoachContext(input);
  assert.match(text,/Fixture Branch/);
  assert.match(text,/Uptime is not measured/);
  assert.match(text,/break-even is 44\.4% uptime/);
  assert.match(text,/30 seconds/);
  assert.doesNotMatch(text,/conditionEnemyShocked/);
  assert.doesNotMatch(formatCoachContext({...input,synergyScan:{...row,stateRestored:false}}),/Fixture Branch/);
});
test('clip recommendations use existing controls, handle disabled recording, and never initiate capture',()=>{
  const prompt={needed:true,questionForClip:'Was this defense active?'};
  assert.match(formatClipCheck(prompt,'Watch Me Now; buffer: 20 sec'),/Watch Me Now.*20 seconds/);
  assert.match(formatClipCheck(prompt,'Recorder disabled'),/recorder is off/);
  assert.equal(formatClipCheck({needed:false},'Watch Me Now'),'');
});
test('only an explicit player-authored kept note passes; local notes do not cross characters',()=>{
  const q='Remember I keep passive Fixture Branch because it helps the controls feel easier';
  const op=operationFromExplicitText(q);
  assert.equal(op.op,'add');
  assert.equal(operationFromExplicitText('Keep Fixture Branch in my guide'),null);
  assert.equal(operationFromExplicitText('Remember I keep passive Fixture Branch'),null);
  const a={memoryId:'fixture-A',habitNotes:[]};
  const none=applyHabitNote(a,op,{playerConfirmed:true,characterId:'fixture-B'});
  assert.equal(none,a);
  const next=applyHabitNote(a,op,{playerConfirmed:true,characterId:'fixture-A'});
  const lab={respecCandidates:[{name:'Fixture Branch'},{name:'Other branch'}]};
  assert.deepEqual(filterLabForHabits(lab,next.habitNotes).respecCandidates.map(row=>row.name),['Other branch']);
  assert.deepEqual(filterLabForHabits(lab,none.habitNotes).respecCandidates,lab.respecCandidates);
  const retire=operationFromExplicitText('Retire my kept passive: Fixture Branch');
  assert.equal(applyHabitNote(next,retire,{playerConfirmed:true,characterId:'fixture-A'}).habitNotes[0].status,'retired');
});
test('normal Coach, Council and Ask share one versioned local index',()=>{
  assert.equal(getSharedPoe2LocalIndex(),getSharedPoe2LocalIndex());
  assert.ok(getSharedPoe2LocalIndex().query(2,{mechanic:'freeze'}).record);
  const {evidence}=require('../hub/ask-mechanics');
  assert.match(evidence('What does Freeze do?',null),/freeze/i);
});
test('sealed harness masks answer-bearing cards, detects accidental source reuse and rejects synthetic release runs',()=>{
  assert.equal(seal.cases.length,29);
  assert.equal(new Set(seal.cases.map(row=>row.category)).size,7);
  const fixture=seal.cases[0];
  const containing={layer2:{worksWith:fixture.answerEntities}};
  assert.equal(checkHoldoutLeakage(seal.cases,[containing]).maskedCards,1);
  assert.throws(()=>checkHoldoutLeakage([fixture],[],{sources:[fixture.buildId]}),/answer/);
  assert.throws(()=>validateManifest(seal),/independent/);
  assert.equal(percentile95([1,2,3,4,5]),5);
});
test('shipping pack excludes benchmark inputs and preserves the worker restore contract',()=>{
  const pkg=require('../package.json');
  assert.ok(!pkg.build.files.some(p=>/^tests(?:\/|$)/.test(String(p))));
  const worker=fs.readFileSync(path.join(root,'overlay/pob-headless/pob_worker.lua'),'utf8');
  assert.doesNotMatch(worker,/^local coach(?:Synergy|Pack)\b/m);
  assert.match(worker,/_G\.__coachSynergyState/);
  const synergy=fs.readFileSync(path.join(root,'overlay/pob-headless/coach_synergy.lua'),'utf8');
  assert.match(synergy,/stateRestored/);
  assert.match(synergy,/local function limited/);
});

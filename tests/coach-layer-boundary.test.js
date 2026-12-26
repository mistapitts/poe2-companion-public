require('./helpers/isolated-env');
'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const dir=path.join(__dirname,'../hub/coach-core');
const { createLocalIndex }=require('../hub/coach-core/local-index');
const { validateGamePack }=require('../hub/coach-core/pack-contract');
const { VALUE_QUESTIONS }=require('../hub/coach-core/question-framework');
function card(id,game,patchFamily,confidence='checked'){
  return {id, layer1:{lesson:'Check both states before spending a point.',matchSignals:{keywords:['fixture'],states:['heated']}},
    layer2:{game,patchFamily,confidence,worksWith:['Second Signal'],example:'Example with a mock rule only.'}};
}
const stub={ id:'poe1-stub',game:'Stub One',patchFamily:'X.1',states:[{id:'heated',name:'Heated'}],sources:{},switches:[],patchDiffs:[],
  bossBenchmarks:[],cards:[card('pass','Stub One','X.1'),card('other-game','Stub Two','X.1'),
    card('other-patch','Stub One','X.10'),card('joke','Stub One','X.1','joke'),card('retracted','Stub One','X.1','retracted')],
  wordingRules:{},stackRules:{},calculatorAdapter:{} };
test('shared core is game-agnostic and imports no edition adapter',()=>{
  assert.equal(VALUE_QUESTIONS.length,17);
  assert.equal(new Set(VALUE_QUESTIONS.map(x=>x.id || x.key)).size,17);
  for(const file of fs.readdirSync(dir)){
    assert.match(file,/^[a-z-]+\.js$/);
    const source=fs.readFileSync(path.join(dir,file),'utf8');
    assert.doesNotMatch(source,/\bpoe[12]\b|poe2?-companion|wisdom of the maji|conditionenemy|usefrenzycharges|doryani/i);
    assert.doesNotMatch(source,/require\(['"](?:\.\.\/|[^.'"])/);
  }
});
test('synthetic alternate game runs local phases without leaking cards across game or patch',()=>{
  const index=createLocalIndex(stub,{pinnedLessons:[{lesson:'Pinned fixture provenance.'}]});
  assert.equal(validateGamePack(stub),stub);
  assert.equal(index.query(1,{name:'HEATED'})[0].id,'heated');
  assert.equal(index.query(2,{mechanic:'heated'}).record.id,'heated');
  const advice=index.query(3,{states:['heated'],question:'fixture'});
  assert.deepEqual(advice.included.map(row=>row.card.id),['pass']);
  assert.match(advice.prompt,/Pinned fixture provenance/);
  assert.equal(index.query(4,{kind:'break_even',gA:5,gCOn:10,gCOff:0}).breakEvenUptimePct,50);
});
test('missing and duplicate pack identifiers fail before use',()=>{
  assert.throws(()=>validateGamePack({...stub,patchFamily:''}),/Missing/);
  assert.throws(()=>validateGamePack({...stub,states:[...stub.states,...stub.states]}),/repeated/);
});

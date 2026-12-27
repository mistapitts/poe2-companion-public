'use strict';

require('./helpers/isolated-env');
const test=require('node:test');
const assert=require('node:assert/strict');
const {verifyAiExplanation,buildDeterministicTemplate,parseNaturalQuery,validateParsedQuery}=require('../hub/hideout-guru-ai-guard');
const {CHECK}=require('../hub/hideout-guru-engine');
const item={id:'omen-of-whittling',name:'Omen of Whittling'};
const catalog=[item,{id:'exalted',name:'Exalted Orb'},{id:'chaos',name:'Chaos Orb'}];
const facts={strong:true,side:'sell',item,best:{currency:'divine',itemQty:5,currencyAmount:19,divineValue:19,
  gold:{known:true,gold:15200}},gainVsBusiestPct:3.012};
test('a grounded explanation keeps number, quantity, item and unit together',()=>{
  const text='The checked ratio for Omen of Whittling is 5 for 19 Divine. The Gold fee is 15200.';
  assert.deepEqual(verifyAiExplanation(text,facts,catalog),{ok:true,text,usedFallback:false});
  assert.match(buildDeterministicTemplate(facts,catalog),/5 for 19 Divine/);
});
test('wrong, reversed or invented numbers, unknown items and guarantees use the same checkable fallback',()=>{
  for(const text of ['Ask for Divine: 5 for 20 Divine.','Ask for Divine: 19 for 5 Divine.',
    'The checked ratio for Made Up Omen is 5 for 19 Divine.','The checked ratio for Chaos Orb is 5 for 19 Divine.',
    'Ask for Divine: 5 for 19 Divine. Guaranteed.','Flip the Omen of Whittling for profit per hour.']){
    const rejected=verifyAiExplanation(text,facts,catalog);
    assert.equal(rejected.usedFallback,true,text);assert.equal(rejected.text,buildDeterministicTemplate(facts,catalog));
  }
  assert.ok(buildDeterministicTemplate({strong:false},catalog).includes(CHECK));
  assert.equal(verifyAiExplanation('Ask for Divine: 5 for 19 Divine.',facts,catalog,{enabled:false}).usedFallback,true);
});
test('natural queries are local deterministic and cannot create a flip or unknown item',()=>{
  assert.deepEqual(parseNaturalQuery('Please sell 5x Omen of Whittling',catalog),{intent:'sell',itemId:item.id,qty:5});
  assert.deepEqual(parseNaturalQuery('I have 40 Exalted and low Gold, what should I do?',catalog),
    {intent:'check',holding:{itemId:'exalted',qty:40},goldCaution:true});
  assert.deepEqual(parseNaturalQuery('Check the market',catalog),{intent:'check'});
  assert.equal(parseNaturalQuery('Buy 4 made-up omen',catalog),null);
  assert.equal(validateParsedQuery({intent:'flip',itemId:item.id,qty:5},catalog),null);
});

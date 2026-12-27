'use strict';

require('./helpers/isolated-env');
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {adviseTrade,adviseLootBatch,evaluateHoldings,getOpportunities,waitBand,FLIP_LIST_ENABLED,CHECK,GGG_NOTICE}=require('../hub/hideout-guru-engine');
const {createGoldFeeStore,CORE_FEES}=require('../overlay/exchange/gold-fees');
const now=Date.UTC(2026,11,27,18,5);
const at=ms=>new Date(ms).toISOString();
const omen='omen-of-whittling';
const row={id:omen,name:'Omen of Whittling',busiestCurrency:'divine',
  totalHourlyDivVol12h:90000,totalHourlyDivVol24h:95000,p90HourlyMovePct:4,
  pairs:{divine:{price:3.79,units:16000,hourlyDivVol:63594},chaos:{price:92.2,units:8000,hourlyDivVol:35449},
    exalted:{price:1165,units:150,hourlyDivVol:500}}};
function digest(over={},item={}){
  return {schemaVersion:1,source:'ggg-exchange-history',league:'Fixture League',hourIso:at(now-3600000),
    nextUpdateUtc:at(now+3600000),leagueContext:{leagueDays:10},patchGuard:{active:false},
    divineRates:{exPerDiv:373,chaosPerDiv:25,exDrift7dPct:-18},marketStats:{liquidItemCount:200,paperGapCount:43},
    items:[{...row,...item}],...over};
}
function store(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'chapter8-gold-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return createGoldFeeStore(path.join(dir,'exchange-gold-fees.json'),{now:()=>now});
}
const ask=(d,goldFees=null,over={})=>adviseTrade({digest:d,goldFees,item:omen,qty:5,side:'sell',now,...over});
test('sell Omen in Divine, buy in Exalted, and never blend Gold into the price',t=>{
  const fees=store(t);
  fees.setFee(omen,215);
  const sell=ask(digest(),fees);
  assert.equal(sell.best.currency,'divine');assert.equal(sell.best.ratio,'5 for 19 Divine');
  assert.equal(sell.best.gold.gold,15200);assert.equal(sell.best.divineValue,19);
  assert.equal(sell.best.valuePerMillionGold,1250);
  assert.equal(sell.ruleOfThumb.currency,'divine');
  const buy=ask(digest(),fees,{side:'buy'});
  assert.equal(buy.best.currency,'exalted');
  assert.equal(buy.best.gold.gold,1075);assert.equal(buy.ruleOfThumb.currency,'exalted');
  assert.equal(Number.isInteger(buy.best.currencyAmount),true);
  assert.equal(buy.check,CHECK);assert.equal(buy.gggNotice,GGG_NOTICE);
  assert.ok(buy.warnings.some(w=>w.code==='FALLING_CURRENCY'));
});
test('wait bands are cautious 20-Divine sale estimates and not buyer fill promises',()=>{
  assert.deepEqual(waitBand(30,20).average,[14,30,51]);
  assert.deepEqual(waitBand(200,20).faster,[67,78,86]);
  assert.deepEqual(waitBand(1200,20).average,[63,73,79]);
  assert.equal(waitBand(1200,2).observed,false);
  assert.equal(waitBand(1200,20,'buy').observed,false);
});
test('the rolling 5% size limit, both budgets and careful risk never increase an advised lot',t=>{
  const fees=store(t);
  const normal=ask(digest(),fees,{qty:40}), careful=ask(digest(),fees,{qty:40,settings:{risk:'careful'}});
  assert.ok(normal.options.every(o=>o.maxItemQty<40));
  assert.ok(normal.warnings.some(w=>w.code==='ORDER_CAP'));
  assert.ok(careful.options.every((o,i)=>o.maxItemQty<=normal.options[i].maxItemQty));
  assert.equal(ask(digest(),fees,{settings:{goldBudget:1}}).strong,false);
  assert.equal(ask(digest(),fees,{settings:{currencyBudgetDiv:0}}).strong,false);
});
test('stale, thin, outlier/cooldown, patch, league and truncated displays give no strong advice',t=>{
  const fees=store(t);
  const traps=[
    [{hourIso:at(now-7200001)},{},'STALE'],
    [{},{totalHourlyDivVol12h:99},'THIN'],
    [{},{spikeCooldownActive:true,spikeCooldownUntilIso:at(now+12000)},'SPIKE'],
    [{patchGuard:{active:true,pausedUntilIso:at(now+6000)}},{},'PATCH'],
    [{leagueContext:{leagueDays:2,isEarlyLeague:true}},{},'EARLY_LEAGUE'],
    [{leagueContext:{leagueDays:8,isHardcore:true}},{},'HARDCORE'],
    [{possiblyTruncated:true},{},'TRUNCATED'],
    [{operatorUnverified:true},{},'EXTERNAL_DIGEST'],
    [{marketStats:{lateLeagueShrinkActive:true}},{totalHourlyDivVol12h:125,totalHourlyDivVol24h:145},'THIN'],
  ];
  for(const [override,item,code] of traps){
    const response=ask(digest(override,item),fees,{settings:{risk:'balanced',flipsEnabled:true}});
    assert.equal(response.strong,false,code);assert.ok(response.warnings.some(w=>w.code===code),code);
    assert.equal(response.check,CHECK);assert.equal(response.gggNotice,GGG_NOTICE);
  }
  assert.equal(ask(digest({league:'Standard'})).options.length,0);
});
test('batch routes plain named stacks, groups their amounts, and does not price pasted rare gear',t=>{
  const text='2x Omen of Whittling\n3 Omen of Whittling\n1 Unrecognized Fixture';
  const result=adviseLootBatch({digest:digest(),goldFees:store(t),rawText:text,now});
  assert.equal(result.listable.length,1);assert.equal(result.listable[0].best.ratio,'5 for 19 Divine');
  assert.equal(result.notOnExchange[0].name,'Unrecognized Fixture');
  const tradeOnly=adviseLootBatch({digest:digest(),rawText:'Item Class: Rings\nRarity: Rare\nFixture Ring\nRuby Ring\n--------\nItem Level: 75',now});
  assert.equal(tradeOnly.notOnExchange.length,1);assert.equal(tradeOnly.listable.length,0);
});
test('holding exit alerts use only expiry, gap, thin trading, patch and measured movement; flips stay locked',()=>{
  const d=digest({patchGuard:{active:true,pausedUntilIso:at(now+6000)}},{
    totalHourlyDivVol12h:40,totalHourlyDivVol24h:50,spikeCooldownActive:true,spikeCooldownUntilIso:at(now+3600000),
  });
  const alert=evaluateHoldings({digest:d,holdings:[{item:omen,holdUntil:at(now-1),divineValue:20}],now})[0];
  assert.deepEqual(alert.reasons.map(r=>r.code),['THIN','PATCH','SPIKE','EXPIRED']);
  assert.equal(FLIP_LIST_ENABLED,false);
  const flips=getOpportunities({digest:d,settings:{enableFlips:true,risk:'balanced'},completedFills:10000});
  assert.deepEqual(flips.opportunities,[]);assert.equal(flips.checked,200);assert.equal(flips.paperGapCount,43);
  assert.equal(flips.flipsEnabled,false);assert.match(flips.summary,/No strong plays right now/);
});
test('only four bundled Gold fees; unknown requires user entry and never trains from display guesses',t=>{
  const fee=store(t);
  assert.deepEqual(CORE_FEES,{exalted:120,chaos:160,divine:800,annul:1000});
  assert.equal(fee.listKnownFees().length,4);
  assert.equal(fee.getFee('Omen of Whittling').known,false);
  assert.equal(fee.computeOrderGold({receiveId:'Divine Orb',receiveUnits:19}).gold,15200);
  fee.setFee('Omen of Whittling',42);
  fee.setFee(omen,51,'fill');
  assert.equal(fee.getFee(omen).feePerUnit,42);
});

test('optional price checks do not suggest a market-derived holding exit',()=>{
  const d=digest({operatorUnverified:true,patchGuard:{active:true,pausedUntilIso:at(now+6000)}},{
    totalHourlyDivVol12h:40,totalHourlyDivVol24h:50,spikeCooldownActive:true,spikeCooldownUntilIso:at(now+3600000),
  });
  const row=evaluateHoldings({digest:d,holdings:[{item:omen,holdUntil:at(now-1)}],now})[0];
  assert.deepEqual(row.reasons.map(w=>w.code),['EXPIRED']);
});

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
  assert.ok(Math.abs(sell.best.valuePerMillionGold-(5*3.79/15200*1e6))<1e-6);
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
  assert.ok(normal.options.every(o=>o.maxItemQty<=Math.floor(row.pairs[o.currency].units*.05)));
  assert.ok(normal.options.some(o=>o.maxItemQty<40));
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

test('whole-unit limits never turn a small historical price into a huge fake gain',()=>{
  const price=(price)=>({price,units:40000,hourlyDivVol:8000});
  const exalted={...row,id:'exalted',name:'Exalted Orb',busiestCurrency:'divine',pairs:{divine:price(1/350),chaos:price(1/14)}};
  const cheap={...row,id:'iron-rune',name:'Iron Rune',busiestCurrency:'divine',pairs:{divine:price(.01),exalted:price(3.5)}};
  const purchase={...row,pairs:{divine:price(1.9),exalted:price(665)}};
  const d=digest({divineRates:{exPerDiv:350,chaosPerDiv:25},items:[exalted,cheap,purchase]});
  const trade=(id,qty,side='sell')=>ask(d,null,{item:id,qty,side});
  for(const r of [trade('exalted',100),trade('exalted',14),trade('iron-rune',1),trade(omen,1,'buy')]){
    const rounded=r.options.find(x=>x.currency==='divine');
    assert.equal(rounded.roundingTooCoarse,true);
    assert.equal(rounded.eligible,false);
    assert.equal(rounded.ratio,null);
    assert.notEqual(r.best?.currency,'divine');
  }
  const hundred=ask({...d,divineRates:{exPerDiv:400,chaosPerDiv:25},items:[{...exalted,pairs:{divine:price(.0025),chaos:price(.06)}}]},null,{item:'exalted',qty:100});
  assert.equal(hundred.options.find(o=>o.currency==='divine').exactDivineValue,.25);
  assert.equal(hundred.options.find(o=>o.currency==='divine').roundingTooCoarse,true);
  const ex=trade('exalted',14);
  assert.equal(ex.best.ratio,'14 for 1 Chaos');
  assert.ok(Math.abs(ex.gainVsBusiestPct)<1e-9);
  assert.ok(Math.abs(ex.ruleOfThumb.gainPct)<1e-9);
  assert.equal(trade(omen,1,'buy').best.ratio,'1 for 665 Exalted');
  const close={...d,divineRates:{exPerDiv:400,chaosPerDiv:25},items:[{...cheap,pairs:{divine:price(.01),exalted:price(4)}}]};
  assert.equal(ask(close,null,{item:'iron-rune',qty:1}).best.ratio,'1 for 4 Exalted');
  const small=adviseLootBatch({digest:close,rawText:'Iron Rune',now});
  assert.equal(small.listable.length,0);
  assert.match(small.notWorthListing[0].reason,/too small/i);
  assert.doesNotMatch(small.notWorthListing[0].reason,/ask for/i);
  const held=adviseLootBatch({digest:{...d,possiblyTruncated:true},rawText:'5x Omen of Whittling',now});
  assert.equal(held.listable.length,0);
  assert.ok(held.notWorthListing[0].warnings.some(w=>w.code==='TRUNCATED'));
});
test('loot quantities understand copied stack fractions, trailing counts and bare names',()=>{
  const fixtures=[
    ['Item Class: Currency\nRarity: Currency\nOmen of Whittling\n--------\nStack Size: 3/20',3],
    ['Item Class: Currency\nRarity: Currency\nOmen of Whittling\n--------\nStack Size: 1,250/5,000',1250],
    ['Omen of Whittling x3',3],['Omen of Whittling 12',12],['Omen of Whittling',1],
  ];
  for(const [rawText,qty] of fixtures){
    const out=adviseLootBatch({digest:digest(),rawText,now});
    const found=out.listable[0]?.requestedQty??out.notWorthListing[0]?.qty;
    assert.equal(found,qty,rawText);
  }
});
test('holding deadlines work without a price, while market exits require verified evidence of an actual prior gap',()=>{
  const item={...row,pairs:{divine:{price:2},chaos:{price:50}},totalHourlyDivVol12h:90};
  const d=digest({items:[item]});
  const h={item:omen,name:'Omen of Whittling',holdUntil:at(now-1)};
  const of=(snapshot,holding=h)=>evaluateHoldings({digest:snapshot,holdings:[holding],now})[0]?.reasons.map(r=>r.code);
  assert.deepEqual(of({...d,items:[]}),['EXPIRED']);
  assert.deepEqual(of({...d,operatorUnverified:true},{...h,initialGapPct:20}),['EXPIRED']);
  assert.ok(!of(d).includes('GAP_CLOSED'));
  assert.ok(of(d,{...h,initialGapPct:10}).includes('GAP_CLOSED'));
  assert.ok(!of(d,{...h,initialGapPct:9.99}).includes('GAP_CLOSED'));
});

test('a rounded order steps down at the cap and a thin side pair cannot block liquid options',()=>{
  const d=digest({divineRates:{exPerDiv:373,chaosPerDiv:25}},{
    pairs:{divine:{price:2.2,units:1000,hourlyDivVol:750},
      exalted:{price:738.54,units:2000,hourlyDivVol:660},chaos:{price:55,units:1,hourlyDivVol:2.2}},
  });
  const row=ask(d,null,{qty:17});
  assert.equal(row.best?.currency,'divine');
  assert.equal(row.best.ratio,'16 for 36 Divine');
  assert.equal(row.best.sizeExceeded,true);
  assert.equal(row.options.find(x=>x.currency==='chaos').eligible,false);
  assert.equal(row.warnings.find(w=>w.code==='THIN_SIDE').hold,false);
});
test('after the distortion guard, actual executable unit amounts determine the best order',()=>{
  const large=(price)=>({price,units:10000,hourlyDivVol:5000});
  const gear=(chaos)=>digest({divineRates:{exPerDiv:350,chaosPerDiv:25}},
    {pairs:{divine:large(3.79),chaos:large(chaos)}});
  assert.equal(ask(gear(91),null).best.ratio,'5 for 19 Divine');
  assert.equal(ask(gear(94),null,{side:'buy'}).best.ratio,'5 for 18 Divine');
  const bad=digest({divineRates:{exPerDiv:400,chaosPerDiv:25}},
    {pairs:{divine:large(.01),exalted:large(4)}});
  const small=ask(bad,null,{qty:1});
  assert.equal(small.options.find(x=>x.currency==='divine').roundingTooCoarse,true);
  assert.equal(small.best.ratio,'1 for 4 Exalted');
});
test('localized fractions and mixed legacy/full clipboard headers sum without double splitting',()=>{
  const qty=result=>result.listable[0]?.requestedQty??result.notWorthListing[0]?.qty;
  const block=(stack)=>'Rarity: Currency\nOmen of Whittling\n--------\nStack Size: '+stack;
  for(const stack of ['1.250/5.000','1 250/5 000',"1'250/5'000",'1\u202f250/5\u202f000'])
    assert.equal(qty(adviseLootBatch({digest:digest(),now,rawText:block(stack)})),1250);
  const rawText=block('3/20')+'\n'+block('4/20')+'\nItem Class: Currency\n'+block('2/20');
  assert.equal(qty(adviseLootBatch({digest:digest(),now,rawText})),9);
});
test('holdings skip an unknown liquidity average and use the live league floor when it is known',()=>{
  const holding={item:omen,holdUntil:at(now-1)};
  const check=(d)=>evaluateHoldings({digest:d,holdings:[holding],now})[0].reasons.map(r=>r.code);
  const late={marketStats:{lateLeagueShrinkActive:true}};
  assert.deepEqual(check(digest(late,{totalHourlyDivVol12h:110,totalHourlyDivVol24h:null})),['EXPIRED']);
  assert.deepEqual(check(digest({}, {totalHourlyDivVol12h:110,totalHourlyDivVol24h:115})),['EXPIRED']);
  assert.deepEqual(check(digest(late,{totalHourlyDivVol12h:110,totalHourlyDivVol24h:115})),['THIN','EXPIRED']);
});
test('large stacks of cheap items step down directly to the largest fitting whole-unit lot',()=>{
  const cheap=digest({},{
    totalHourlyDivVol12h:100,totalHourlyDivVol24h:100,
    pairs:{divine:{price:0.05,units:2000,hourlyDivVol:100}},
  });
  for(const qty of [60,74,75,100,500]){
    const r=ask(cheap,null,{qty,settings:{risk:'careful'}});
    assert.equal(r.best.ratio,'60 for 3 Divine');
  }
  const exItem=digest({divineRates:{exPerDiv:350,chaosPerDiv:25}},{
    id:'exalted',name:'Exalted Orb',totalHourlyDivVol12h:50000,totalHourlyDivVol24h:50000,
    pairs:{divine:{price:1/350,units:2000000,hourlyDivVol:50000}},
  });
  const exSell=adviseTrade({digest:exItem,item:'exalted',qty:3500,side:'sell',now,settings:{risk:'balanced',currencyBudgetDiv:9.5}});
  assert.equal(exSell.best.ratio,'3150 for 9 Divine');
});
test('mixed clipboard plus manual Nx lines and 81+ copied stacks sum cleanly without silent drop',()=>{
  const block='Rarity: Currency\nOmen of Whittling\n--------\nStack Size: 3/20';
  const mixed=adviseLootBatch({digest:digest(),now,rawText:block+'\n2x Omen of Whittling'});
  assert.equal(mixed.listable[0]?.requestedQty,5);
  const many=adviseLootBatch({digest:digest(),now,rawText:Array(81).fill(block).join('\n')});
  assert.equal(many.listable[0]?.requestedQty,243);
  assert.equal(many.truncated,false);
});

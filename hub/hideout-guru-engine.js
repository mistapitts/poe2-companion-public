'use strict';
const {parsePoe2Item,isLikelyPoeItem}=require('./item-parser');
const {CURRENCIES,SOURCE,NO_DATA}=require('./exchange-archive');

const FLIP_LIST_ENABLED=false;
const CHECK='Hold Alt over the market ratio in game before placing your order.';
const GGG_NOTICE="This product isn't affiliated with or endorsed by Grinding Gear Games in any way.";
const CURRENCY_NAMES=Object.freeze({divine:'Divine',chaos:'Chaos',exalted:'Exalted'});
const WAIT_BANDS=Object.freeze([
  {min:20,max:100,average:[14,30,51],faster:[22,43,65]},
  {min:100,max:1000,average:[49,63,74],faster:[67,78,86]},
  {min:1000,max:Infinity,average:[63,73,79],faster:[85,90,93]},
]);
const f=Number.isFinite;
const p=n=>f(n)&&n>0;
const count=(n,max)=>Number.isSafeInteger(n)&&n>=0&&n<=max?n:null;
const normalize=s=>typeof s==='string'?s.normalize('NFKC').trim().toLowerCase().replace(/['\u2019]/g,'').replace(/[-_]+/g,' ').replace(/\s+/g,' '):'';
const cases=(digest)=>Array.isArray(digest?.items)?digest.items:[];
function resolveItem(digest,item){
  const wanted=normalize(typeof item==='object'&&item!==null?item.id||item.name:item);
  if(!wanted)return null;
  const matches=cases(digest).filter(row=>normalize(row?.id)===wanted||normalize(row?.name)===wanted);
  return matches.length===1?matches[0]:null;
}
function convert(digest,currency){
  const rate=currency==='divine'?1:currency==='chaos'?digest?.divineRates?.chaosPerDiv:digest?.divineRates?.exPerDiv;
  return p(rate)?rate:null;
}
function waitBand(throughput,estimateDiv,side='sell'){
  const row=WAIT_BANDS.find(r=>throughput>=r.min&&(throughput<r.max||r.max===Infinity));
  if(!row||side!=='sell')return {observed:false,summary:'No tested wait for this order size and market.'};
  // The report measured 20-Divine sales, not individual fill forecasts.
  if(!p(estimateDiv)||Math.abs(estimateDiv-20)>5)return {observed:false,
    referenceLotDiv:20,bandMin:row.min,bandMax:f(row.max)?row.max:null,hours:[6,12,24],
    summary:'Wait is uncertain: the published figures were for sales worth about 20 Divine.'};
  return {observed:true,referenceLotDiv:20,hours:[6,12,24],average:row.average.slice(),faster:row.faster.slice(),
    summary:'In the 20-Divine sale simulation, about '+row.average[0]+'% sold within 6 hours at the average price, or '+row.faster[0]+'% at 5% less. This is not a promised fill.'};
}
function marketWarnings(digest,row,{now=Date.now()}={}){
  const warnings=[];
  const end=Date.parse(digest?.hourIso||'');
  const age=f(end)?Math.max(0,(now-end)/3600000):undefined;
  const ageText=f(age)?'Prices to '+new Date(end).toISOString().slice(11,16)+' UTC, '+Number(age.toFixed(1))+'h old.':NO_DATA;
  const add=(code,text,hold=true)=>warnings.push({code,text,hold});
  if(!f(age)||end>now||age>2)add('STALE',ageText);
  if(digest?.operatorUnverified===true)add('EXTERNAL_DIGEST','This optional price feed cannot be verified here. Price checks only.');
  const phase=digest?.leagueContext||{};
  if(phase.isStandard||/\bstandard\b/i.test(digest?.league||''))add('STANDARD','No exchange data for Standard.');
  if(phase.isHardcore||/\b(?:hardcore|hc)\b/i.test(digest?.league||''))add('HARDCORE','Hardcore: price checks only.');
  if(phase.isEarlyLeague||f(phase.leagueDays)&&phase.leagueDays<=3)add('EARLY_LEAGUE','Prices are unsettled during the first three league days.');
  if(phase.leagueDays==null||!f(phase.leagueDays))add('LEAGUE_AGE_UNKNOWN','There is not enough history to check this league phase.');
  const pause=Date.parse(digest?.patchGuard?.pausedUntilIso||'');
  if(pause>now||digest?.patchGuard?.active===true&&!f(pause))add('PATCH','Prices are still settling after a patch.');
  const spike=Date.parse(row?.spikeCooldownUntilIso||'');
  if(spike>now||row?.spikeCooldownActive===true&&!f(spike))add('SPIKE','Already moved. Wait for the prices to settle.');
  const floor=digest?.marketStats?.lateLeagueShrinkActive===true?150:100;
  const observed=row?.hoursObserved;
  if(Number.isSafeInteger(observed)&&observed>0&&observed<24)
    add('COLLECTING_HISTORY','Based on '+observed+' finished '+(observed===1?'hour':'hours')+
      ' stored so far; wait and trend checks get sharper as more hours are collected.',false);
  const v12=row?.totalHourlyDivVol12h,v24=row?.totalHourlyDivVol24h;
  const available=f(v12)&&f(v24)?Math.min(v12,v24):null;
  if(available===null)add('THIN','Not enough checked volume to recommend an order.');
  else if(available<floor)add('THIN','Thin market: slower fills and prices can swing.');
  if(digest?.possiblyTruncated===true)add('TRUNCATED','This exchange hour reached the feed limit; some markets may be missing.');
  return {warnings,ageText,liquidityFloor:floor};
}
function goldQuote(goldFees,receiveId,receiveUnits){
  try {
    const quote=goldFees?.computeOrderGold?.({receiveId,receiveUnits});
    if(quote?.known&&count(quote.gold,Number.MAX_SAFE_INTEGER)!==null)return {...quote,known:true};
  }catch{}
  return {known:false,gold:null,prompt:'Gold fee: enter from game'};
}
function pickPairValue(side,exact){
  if(!p(exact)||exact>1e12)return {amount:null,tooCoarse:false};
  const rounded=side==='sell'?Math.ceil(exact-1e-10):Math.floor(exact+1e-10);
  return {amount:rounded>=1?rounded:null,tooCoarse:Math.abs(rounded-exact)/exact>.10+1e-12};
}
function adviseTrade({digest,goldFees,side,item,qty,settings={},now=Date.now()}={}){
  const base={ok:false,side,summary:NO_DATA,best:null,strong:false,options:[],why:null,wait:null,risk:null,changes:null,
    check:CHECK,gggNotice:GGG_NOTICE,warnings:[]};
  if(!['buy','sell'].includes(side)||count(qty,1e9)===null||qty<1)return {...base,summary:'Choose an item and a whole-number amount.'};
  if(!digest||digest.source!==SOURCE||digest.schemaVersion!==1||/\bstandard\b/i.test(digest.league||'')||
       digest.leagueContext?.isStandard===true)return base;
  const row=resolveItem(digest,item);
  if(!row)return {...base,summary:'This item has no checked exchange price.'};
  const shared=marketWarnings(digest,row,{now});
  const warnings=shared.warnings;
  const currencyBudget=settings.currencyBudgetDiv==null?Infinity:settings.currencyBudgetDiv;
  const goldBudget=settings.goldBudget==null?Infinity:settings.goldBudget;
  if(!(currencyBudget===Infinity||f(currencyBudget)&&currencyBudget>=0)||
     !(goldBudget===Infinity||count(goldBudget,Number.MAX_SAFE_INTEGER)!==null))return {...base,summary:'Check the amounts set aside.'};
  const known=CURRENCIES.flatMap(currency=>{
    const pair=row.pairs?.[currency], against=convert(digest,currency);
    if(!pair||!p(pair.price)||!p(pair.units)||!p(pair.hourlyDivVol)||!against||currency===row.id)return [];
    return [{currency,pair,against}];
  });
  const fraction=settings.risk==='careful'?.75:1;
  const options=[];
  for(const {currency,pair,against} of known){
    const limit=Math.min(pair.hourlyDivVol*.05*fraction,currencyBudget);
    const cap=Math.max(0,Math.floor(Math.min(pair.units*.05,limit*against/pair.price)+1e-9));
    const requested=qty;
    let executableQty=Math.min(requested,cap);
    const today=side==='sell'&&settings.holdTime==='today';
    function quoteFor(units){
      const raw=units*pair.price,fast=raw*.95;
      const average=pickPairValue(side,raw);
      const faster=side==='sell'?pickPairValue(side,fast):null;
      const exactCurrencyAmount=today?fast:raw;
      const {amount,tooCoarse:roundingTooCoarse}=today?faster:average;
      const dive=amount===null?null:amount/against;
      return {average,faster,exactCurrencyAmount,amount,roundingTooCoarse,dive,
        within:dive!==null&&dive<=limit+1e-10};
    }
    let evaluated=quoteFor(executableQty);
    // Rounding a near-cap sale up can cross the limit; step directly to the
    // largest lot whose whole-unit total still fits the cap.
    if(evaluated.dive!==null&&!evaluated.within&&executableQty>1&&side==='sell'){
      const maxCurrency=Math.floor(limit*against+1e-10);
      const mult=today?.95:1;
      const fitted=maxCurrency>=1?Math.floor(maxCurrency/(pair.price*mult)+1e-10):0;
      if(fitted>=1&&fitted<executableQty){
        executableQty=fitted;evaluated=quoteFor(executableQty);
      }
      if(evaluated.dive!==null&&!evaluated.within&&executableQty>1){
        executableQty--;evaluated=quoteFor(executableQty);
      }
    }
    const {average,faster,exactCurrencyAmount,amount,roundingTooCoarse,dive,within}=evaluated;
    const exactDivineUnit=pair.price/against;
    const exactDivineValue=executableQty*exactDivineUnit;
    const receiveId=side==='sell'?currency:row.id;
    const receiveUnits=side==='sell'?amount:executableQty;
    const gold=within?goldQuote(goldFees,receiveId,receiveUnits):{known:false,gold:null,prompt:'Gold fee: enter from game'};
    const costWithin=gold.known?gold.gold<=goldBudget:goldBudget===Infinity;
    const sizeExceeded=requested>executableQty;
    const volumeThin=pair.hourlyDivVol<shared.liquidityFloor;
    const eligible=within&&!roundingTooCoarse&&costWithin&&!volumeThin&&warnings.every(w=>!w.hold);
    const valuePerMillionGold=within&&gold.known&&gold.gold>0?(exactCurrencyAmount/against)/gold.gold*1e6:null;
    options.push({currency,name:CURRENCY_NAMES[currency],historicalUnitsPerItem:pair.price,hourlyDivVol:pair.hourlyDivVol,
      requestedQty:requested,itemQty:executableQty,currencyAmount:within&&!roundingTooCoarse?amount:null,
      divineValue:within&&!roundingTooCoarse?dive:null,exactDivineValue,exactDivineUnit,exactCurrencyAmount,roundingTooCoarse,
      ratio:within&&!roundingTooCoarse?executableQty+' for '+amount+' '+CURRENCY_NAMES[currency]:null,maxItemQty:cap,
      averageCurrencyAmount:within&&!average.tooCoarse?average.amount:null,
      fasterCurrencyAmount:within&&faster&&!faster.tooCoarse?faster.amount:null,gold,valuePerMillionGold,eligible,
      wait:waitBand(pair.hourlyDivVol,exactDivineValue,side),sizeExceeded,volumeThin,overGoldBudget:!costWithin});
  }
  const drift=currency=>currency==='exalted'?digest.divineRates?.exDrift7dPct:currency==='chaos'?digest.divineRates?.chaosDrift7dPct:null;
  if(options.some(o=>o.sizeExceeded))warnings.push({code:'ORDER_CAP',text:'The requested lot exceeds a checked size or budget limit. Any suggested lot is smaller.',hold:false});
  if(options.some(o=>o.overGoldBudget))warnings.push({code:'GOLD_BUDGET',text:'Some options cost too much Gold or the fee is not known.',hold:false});
  if(options.some(o=>o.volumeThin)&&!warnings.some(w=>w.code==='THIN'))warnings.push({code:'THIN_SIDE',
    text:'One or more currency options are too thin for an order.',hold:false});
  for(const currency of ['exalted','chaos'])if(options.some(o=>o.currency===currency)&&drift(currency)<-10)
    warnings.push({code:'FALLING_CURRENCY',text:CURRENCY_NAMES[currency]+' lost more than 10% against Divine in the last seven days.',hold:false});
  const eligible=options.filter(x=>x.eligible&&!warnings.some(w=>w.hold));
  // Compare actual executable offers of different sizes by one item,
  // after all volume, rounding, Gold and budget checks have passed.
  const perUnit=o=>o.divineValue/o.itemQty;
  const compareOffers=(a,b)=>side==='buy'?perUnit(a)-perUnit(b):perUnit(b)-perUnit(a);
  const best=eligible.sort((a,b)=>compareOffers(a,b)||b.itemQty-a.itemQty||a.currency.localeCompare(b.currency))[0]||null;
  // Explain historical differences separately, without attributing a
  // difference introduced by whole-number rounding to the market.
  const busiest=options.find(o=>o.currency===row.busiestCurrency&&p(o.exactDivineUnit));
  const ruleOfThumb=side==='sell'?'divine':'exalted';
  const free=options.find(o=>o.currency===ruleOfThumb&&p(o.exactDivineUnit));
  const compare=o=>best&&o?(side==='sell'?best.exactDivineUnit/o.exactDivineUnit-1:1-best.exactDivineUnit/o.exactDivineUnit)*100:null;
  const alternative=best?options.filter(o=>o!==best&&o.eligible&&o.itemQty===best.itemQty).sort(compareOffers)[0]:null;
  const adjusted=best&&best.currencyAmount>1?(best.currencyAmount-1)/convert(digest,best.currency):null;
  const changes=best?{oneUnitLessDivine:adjusted,alternativeCurrency:alternative?.currency??null,
    changesBest:adjusted!==null&&alternative?side==='sell'?alternative.divineValue>adjusted:alternative.divineValue<adjusted:null}:null;
  const itemGoldFee=side==='buy'?goldQuote(goldFees,row.id,1):null;
  return {...base,ok:options.length>0,side,item:{id:row.id,name:row.name},requestedQty:qty,strong:!!best,
    goldFeeMissing:side==='buy'&&!itemGoldFee.known,itemGoldFee,
    summary:best?(side==='sell'?'Ask for ':'Pay with ')+best.name+': '+best.ratio+'.':
      'No strong advice for this item right now.',best,options,ageText:shared.ageText,busiestCurrency:row.busiestCurrency,
    gainVsBusiestPct:compare(busiest),ruleOfThumb:{currency:ruleOfThumb,gainPct:compare(free)},
    wait:best?.wait??null,why:best?'This option had the best checked fit for the amounts you set aside. These are past trades, not a live offer.':null,
    risk:f(row.p90HourlyMovePct)?{hourlyMove90Pct:row.p90HourlyMovePct}:null,changes,warnings};
}
function readStackSize(value){
  if(typeof value==='string'){
    const groups=/^\s*(\d+(?:[.,'’ \u00a0\u202f]\d{3})*)\s*(?:\/\s*\d+(?:[.,'’ \u00a0\u202f]\d{3})*)?\s*$/;
    const m=groups.exec(value);
    value=m?Number(m[1].replace(/[^\d]/g,'')):null;
  }
  return count(value,1e9)??1;
}
function splitLoot(raw){
  const parts=[];
  let block=[],headerNeedsRarity=false;
  const save=()=>{if(block.length)parts.push(block.join('\n'));block=[];};
  for(const line of raw.split(/\r?\n/)){
    if(!line.trim()){
      save();headerNeedsRarity=false;continue;
    }
    if(/^Item Class:/i.test(line)){
      save();headerNeedsRarity=true;
    }else if(/^Rarity:/i.test(line)){
      if(!headerNeedsRarity)save();
      headerNeedsRarity=false;
    }else if(block.length&&/^\s*[\d,]+\s*[x\u00d7]\s+\S/i.test(line)){
      save();headerNeedsRarity=false;parts.push(line);continue;
    }else headerNeedsRarity=false;
    block.push(line);
  }
  save();return parts;
}
function adviseLootBatch({digest,goldFees,rawText,settings={},now=Date.now()}={}){
  const output={listable:[],notWorthListing:[],notOnExchange:[],truncated:false,check:CHECK,gggNotice:GGG_NOTICE};
  if(typeof rawText!=='string'||rawText.length>24000)return output;
  const pieces=splitLoot(rawText);
  if(pieces.length>200)output.truncated=true;
  const loot=[];
  for(const block of pieces.slice(0,200)){
    if(isLikelyPoeItem(block)){
      const parsed=parsePoe2Item(block);
      if(!parsed)continue;
      const name=parsed.baseType||parsed.name;
      if(parsed.corrupted||parsed.rarity==='Unique'||parsed.rarity==='Rare'||parsed.isWaystone||
        /(?:jewels|tablets|weapons|body armours|rings|amulets|belts|boots|gloves|helmets|shields|quivers)/i.test(parsed.itemClass)||
        (/gems/i.test(parsed.itemClass)&&!/^(?:uncut\b|lineage\b)/i.test(name)&&(parsed.gemLevel>1||parsed.quality>0))){
        output.notOnExchange.push({name,reason:'Not a plain exchange stack.'});continue;
      }
      loot.push([name,readStackSize(parsed.stackSize)]);continue;
    }
    for(const line of block.split(/\r?\n/).slice(0,200)){
      const q=/^\s*([\d,]+)\s*(?:[x\u00d7]\s*)?([^\d].{1,120})\s*$/i.exec(line);
      const tail=/^\s*(.{1,120}?)\s+(?:[x\u00d7]\s*)?([\d,]+)\s*$/i.exec(line);
      if(q)loot.push([q[2].trim(),readStackSize(q[1])]);
      else if(resolveItem(digest,line.trim())||!tail){
        if(line.trim())loot.push([line.trim().slice(0,140),1]);
      }else loot.push([tail[1].trim(),readStackSize(tail[2])]);
    }
  }
  if(loot.length>200)output.truncated=true;
  const combined=new Map();
  for(const [name,qty] of loot.slice(0,200)){
    const item=resolveItem(digest,name);
    if(!item){output.notOnExchange.push({name,reason:'No checked exchange item matches.'});continue;}
    if(!count(qty,1e9))continue;
    combined.set(item.id,Math.min(1e9,(combined.get(item.id)||0)+qty));
  }
  for(const [item,qty] of combined){
    const result=adviseTrade({digest,goldFees,side:'sell',item,qty,settings,now});
    if(result.best&&result.best.exactDivineValue>=.02)output.listable.push(result);
    else {
      const held=result.warnings.filter(w=>w.hold);
      const tooSmall=(result.best?.exactDivineValue??Math.max(0,...result.options.map(o=>o.exactDivineUnit*qty)))<.02;
      output.notWorthListing.push({item:result.item??resolveItem(digest,item),qty,warnings:result.warnings,
        reason:held[0]?.text??(tooSmall?'Too small to be worth listing separately.':'No strong advice for this item right now.')});
    }
  }
  return output;
}
function holdingsGapPct(digest,row,now=Date.now()){
  if(!row||marketWarnings(digest,row,{now}).warnings.some(w=>['STALE','STANDARD','TRUNCATED','EXTERNAL_DIGEST'].includes(w.code)))return null;
  const values=Object.entries(row.pairs||{}).flatMap(([c,q])=>{
    if(!Object.hasOwn(CURRENCY_NAMES,c)||!p(q?.price))return [];
    const anchor=convert(digest,c);return anchor?[q.price/anchor]:[];
  });
  return values.length>=2?(Math.max(...values)/Math.min(...values)-1)*100:null;
}
function evaluateHoldings({digest,holdings,now=Date.now()}={}){
  const out=[];
  for(const h of (Array.isArray(holdings)?holdings:[]).slice(0,300)){
    const row=resolveItem(digest,h?.item??h?.itemId);
    const reasons=[];
    const add=(code,text)=>reasons.push({code,text});
    const expired=Date.parse(h?.holdUntil||'')<=now;
    let vol=null;
    const checked=row&&digest?.operatorUnverified!==true;
    if(checked){
      const receipt=marketWarnings(digest,row,{now});
      const fresh=!receipt.warnings.some(w=>['STALE','STANDARD','TRUNCATED'].includes(w.code));
      const gap=holdingsGapPct(digest,row,now);
      if(f(h.initialGapPct)&&h.initialGapPct>=10&&gap!==null&&gap<5)add('GAP_CLOSED','The earlier currency-price gap has closed.');
      const v12=row.totalHourlyDivVol12h,v24=row.totalHourlyDivVol24h;
      vol=f(v12)&&f(v24)?Math.min(v12,v24):null;
      if(fresh&&vol!==null&&vol<receipt.liquidityFloor)add('THIN','Trading slowed; a sale may take longer.');
      if(receipt.warnings.some(w=>w.code==='PATCH'))add('PATCH','Prices are settling after a patch.');
      if(fresh&&receipt.warnings.some(w=>w.code==='SPIKE'))add('SPIKE','The price already moved sharply.');
    }
    if(expired)add('EXPIRED','The time you wanted to hold this has ended.');
    if(reasons.length)out.push({item:row?.id??h.item??h.itemId,name:row?.name??h.name??h.item??h.itemId,reasons,
      wait:checked?waitBand(row.pairs?.[row.busiestCurrency]?.hourlyDivVol??vol,h.divineValue,'sell'):null,check:CHECK,gggNotice:GGG_NOTICE});
  }
  return out;
}
function getOpportunities({digest}={}){
  const checked=count(digest?.marketStats?.liquidItemCount,10000)??0;
  const paperGapCount=count(digest?.marketStats?.paperGapCount,10000)??0;
  const nextUpdateUtc=f(Date.parse(digest?.nextUpdateUtc))?digest.nextUpdateUtc:null;
  return {flipsEnabled:FLIP_LIST_ENABLED,opportunities:[],checked,paperGapCount,nextUpdateUtc,check:CHECK,gggNotice:GGG_NOTICE,
    summary:'No strong plays right now. '+checked+' liquid items checked; '+paperGapCount+' price gaps on paper. Flip calls stay off.'};
}
module.exports={FLIP_LIST_ENABLED,CHECK,GGG_NOTICE,WAIT_BANDS,resolveItem,waitBand,adviseTrade,adviseLootBatch,evaluateHoldings,holdingsGapPct,getOpportunities};

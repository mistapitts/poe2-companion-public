'use strict';
const {FLIP_LIST_ENABLED,CHECK,GGG_NOTICE}=require('./hideout-guru-engine');

const BANNED=/\b(?:guarantee(?:d|s)?|surefire|risk[- ]free|can't lose|no risk|always fills?|profit per hour|divine per hour|easy money|instant profit|real money|buy low|sell high|arbitrage|flip(?:s|ping)?|front[- ]run|snipe|auto[- ]trade)\b/i;
const fold=s=>typeof s==='string'?s.normalize('NFKC').trim().toLowerCase().replace(/['\u2019]/g,'')
  .replace(/[-_]+/g,' ').replace(/\s+/g,' '):'';
const sentence=s=>s.trim().replace(/\s+/g,' ');
const posInt=n=>Number.isSafeInteger(n)&&n>0&&n<=1e12;
const num=n=>typeof n==='number'&&Number.isFinite(n)&&Math.abs(n)<=1e15?Number(n.toFixed(2)):null;
const UNITS=Object.freeze({divine:'Divine',chaos:'Chaos',exalted:'Exalted'});
function catalogEntries(items){
  return (Array.isArray(items)?items:[]).slice(0,6000).flatMap(row=>{
    const name=typeof row==='string'?row:row?.name;
    const id=typeof row==='string'?fold(name).replace(/\s/g,'-'):row?.id;
    return typeof name==='string'&&name.length>0&&name.length<=120&&!/[<>/\u0000-\u001f]/.test(name)&&
      typeof id==='string'&&/^[a-z0-9][a-z0-9-]{0,119}$/.test(id)?[{id,name}]:[];
  });
}
function groundedItem(facts,catalog){
  const n=facts?.item?.name??facts?.itemName;
  return typeof n==='string'&&catalog.some(item=>fold(item.name)===fold(n))?n:null;
}
function statements(facts,catalog) {
  const book=new Set();
  const item=groundedItem(facts,catalog);
  const data=facts?.best;
  const add=s=>{if(s&&!BANNED.test(s))book.add(s);};
  const currency=Object.hasOwn(UNITS,data?.currency)?UNITS[data.currency]:null;
  if(facts?.strong===true&&item&&currency&&posInt(data.itemQty)&&posInt(data.currencyAmount)&&['sell','buy'].includes(facts.side)){
    const action=facts.side==='sell'?'Ask for ':'Pay with ';
    add(action+currency+': '+data.itemQty+' for '+data.currencyAmount+' '+currency+'.');
    add(action+currency+' for '+item+'.');
    add('The checked ratio is '+data.itemQty+' for '+data.currencyAmount+' '+currency+'.');
    add('The checked ratio for '+item+' is '+data.itemQty+' for '+data.currencyAmount+' '+currency+'.');
    add('These are past trades, not a live offer.');
    if(data.gold?.known===true&&Number.isSafeInteger(data.gold.gold)&&data.gold.gold>=0){
      add('The Gold fee is '+data.gold.gold+'.');
      add('The order costs '+data.gold.gold+' Gold.');
    }else add('Enter the Gold fee shown in game.');
    const value=num(data.divineValue);
    if(value!==null&&value>0)add('That is about '+value+' Divine at the checked rate.');
    const gain=num(facts.gainVsBusiestPct);
    if(gain!==null&&gain>0)add('That is about '+gain+'% better than the busiest currency at the checked rate.');
    const moving=num(facts.risk?.hourlyMove90Pct);
    if(moving!==null&&moving>=0)add('The measured hourly price move was '+moving+'% or less in 9 out of 10 observed hours.');
  }else add('There is no strong advice for this item right now.');
  add(CHECK);add(GGG_NOTICE);
  return book;
}
function buildDeterministicTemplate(engineFacts,catalogNames) {
  const catalog=catalogEntries(catalogNames??(engineFacts?.item?[engineFacts.item]:[]));
  const book=[...statements(engineFacts,catalog)];
  const card=book[0];
  const safeGold=book.find(s=>s.startsWith('The Gold fee is ')||s==='Enter the Gold fee shown in game.');
  return [card,safeGold,CHECK].filter(Boolean).join(' ');
}
// Accept only verified sentences assembled from the selected facts. Checking
// a loose bag of numbers alone would accept reversed quantities, claims about
// a different item, and invented units with numbers that happen to match.
function verifyAiExplanation(aiText,engineFacts,catalogNames,{enabled=true}={}) {
  const fallback=(reason)=>({ok:false,reason,text:buildDeterministicTemplate(engineFacts,catalogNames),usedFallback:true});
  const input=typeof aiText==='string'?sentence(aiText):'';
  if(!enabled||!input||input.length>1600)return fallback('disabled-or-missing');
  if(BANNED.test(input)||FLIP_LIST_ENABLED!==false||/[<>{}\[\]\/\\\x60]/.test(input))return fallback('unverified-claim');
  const book=[...statements(engineFacts,catalogEntries(catalogNames))].sort((a,b)=>b.length-a.length);
  const seen=new Set();
  let rest=input;
  while(rest){
    const entry=book.find(s=>rest===s||rest.startsWith(s+' '));
    if(!entry||seen.has(entry)||seen.size>=8)return fallback('unverified-claim');
    seen.add(entry);rest=rest.slice(entry.length).trimStart();
  }
  if(![...seen].some(s=>/^(?:Ask for |Pay with |The checked ratio|There is no strong advice)/.test(s)))
    return fallback('missing-explanation');
  return {ok:true,text:input,usedFallback:false};
}
function validateParsedQuery(parsed,catalogItems) {
  if(!parsed||!['buy','sell','check'].includes(parsed.intent))return null;
  const catalog=catalogEntries(catalogItems);
  if(parsed.intent==='check'&&parsed.itemId==null){
    const holding=parsed.holding;
    if(holding==null)return {intent:'check'};
    const item=catalog.find(x=>x.id===holding.itemId);
    return item&&posInt(holding.qty)?{intent:'check',holding:{itemId:item.id,qty:holding.qty},goldCaution:parsed.goldCaution===true}:null;
  }
  const item=catalog.find(x=>x.id===parsed.itemId);
  if(!item||!posInt(parsed.qty)||parsed.qty>1e9)return null;
  return {intent:parsed.intent,itemId:item.id,qty:parsed.qty};
}
function parseNaturalQuery(raw,catalogItems){
  if(typeof raw!=='string'||raw.length>300||BANNED.test(raw)||/[\r\n<>{}\[\]\/\\]/.test(raw))return null;
  const catalog=catalogEntries(catalogItems);
  const resolve=name=>{
    const wanted=fold(name);
    const aliases={exalted:'exalted',exalts:'exalted',divine:'divine',divines:'divine',chaos:'chaos',annul:'annul'};
    const found=catalog.filter(x=>fold(x.name)===wanted||fold(x.id)===wanted||(Object.hasOwn(aliases,wanted)&&x.id===aliases[wanted]));
    return found.length===1?found[0]:null;
  };
  const text=raw.trim().replace(/[?.!]+$/,'');
  if(/^(?:check(?: the)? market|what is trading|anything worth trading)$/i.test(text))return {intent:'check'};
  const holding=/^i have\s+([\d,]+)\s+(.+?)(?:\s+and\s+(low|no)\s+gold)?(?:,\s*what should i do)?$/i.exec(text);
  if(holding){
    const item=resolve(holding[2]);
    return item?validateParsedQuery({intent:'check',holding:{itemId:item.id,qty:Number(holding[1].replace(/,/g,''))},
      goldCaution:!!holding[3]},catalogItems):null;
  }
  const buySell=/^(?:how (?:can|do) i |i want to |i would like to |please )?(buy|sell|check(?: the price of)?)\s+(?:(\d{1,3}(?:,\d{3})+|\d+)\s*(?:x\s*)?(?:of\s+)?)?(.+)$/i.exec(text);
  if(!buySell)return null;
  const item=resolve(buySell[3]);
  return item?validateParsedQuery({intent:buySell[1].split(' ')[0].toLowerCase(),itemId:item.id,
    qty:buySell[2]?Number(buySell[2].replace(/,/g,'')):1},catalogItems):null;
}
module.exports={verifyAiExplanation,buildDeterministicTemplate,parseNaturalQuery,validateParsedQuery};

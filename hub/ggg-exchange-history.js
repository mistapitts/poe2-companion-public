'use strict';
const { version } = require('../package.json');
const USER_AGENT = 'PoE2Companion/' + version + ' (contact: https://github.com/mistapitts/poe2-companion-public)';
const ROOT = 'https://web.poecdn.com/api/currency-exchange/poe2';
const UNPUBLISHED_RETRY_MS = 60_000;
const HOUR = 3600;
const finite = Number.isFinite;
const key = value => String(value || '').trim().toLowerCase().replace(/['’]/g,'').replace(/[\s_]+/g,'-');
function finishedHour(now=Date.now()) {return Math.floor(now/1000/HOUR)*HOUR-HOUR;}
function exchangeUrl(hour,now=Date.now()){
  if(!Number.isInteger(hour)||hour<0||hour%HOUR||hour>finishedHour(now))throw new RangeError('Only finished exchange hours are available.');
  return ROOT+'/'+hour;
}
const CURRENCY_NAMES=Object.freeze({
  exalted:'Exalted Orb', divine:'Divine Orb', chaos:'Chaos Orb', mirror:'Mirror of Kalandra',
  annul:'Orb of Annulment', aug:'Orb of Augmentation', regal:'Regal Orb', vaal:'Vaal Orb',
  alch:'Orb of Alchemy', chance:'Orb of Chance', transmute:'Orb of Transmutation',
  'artificers-orb':"Artificer's Orb", gcp:"Gemcutter's Prism", bauble:"Glassblower's Bauble",
  etcher:"Arcanist's Etcher", scrap:"Armourer's Scrap", whetstone:"Blacksmith's Whetstone",
  wisdom:'Scroll of Wisdom', 'lesser-jewellers-orb':"Lesser Jeweller's Orb",
  'greater-jewellers-orb':"Greater Jeweller's Orb", 'perfect-jewellers-orb':"Perfect Jeweller's Orb",
  'atziris-impatience':"Atziri's Impatience", 'eshs-radiance':"Esh's Radiance",
});
const CURRENCY_BASE_IDS=Object.freeze({
  currencymodvalues:'divine', currencyaddmodtorare:'exalted', currencyrerollrare:'chaos',
  currencyupgradetorare:'regal', currencycorrupt:'vaal', currencyupgraderandomly:'alch',
  currencyupgradetomagic:'transmute', currencyaddmodtomagic:'aug', currencyduplicate:'mirror',
  currencyremovemod:'annul', currencychance:'chance', currencygemquality:'gcp',
  currencyflaskquality:'bauble', currencyweaponquality:'whetstone', currencyarmourquality:'scrap',
  currencyidentification:'wisdom', currencyartificer:'artificers-orb',
});
const LINEAGE_IDS=new Set(['atziris-impatience','eshs-radiance']);
const classFor = id => LINEAGE_IDS.has(id) ? 'Lineage Support Gems' : undefined;
const SHORT_ALIASES=Object.freeze({
  'exalted-orb':'exalted','divine-orb':'divine','chaos-orb':'chaos','regal-orb':'regal','vaal-orb':'vaal',
  'orb-of-alchemy':'alch','orb-of-chance':'chance','orb-of-transmutation':'transmute',
  'mirror-of-kalandra':'mirror','orb-of-annulment':'annul','orb-of-augmentation':'aug',augment:'aug',
  'gemcutters-prism':'gcp','glassblowers-bauble':'bauble','arcanists-etcher':'etcher',
  'armourers-scrap':'scrap','blacksmiths-whetstone':'whetstone','scroll-of-wisdom':'wisdom',
  'lesser-jeweller-orb':'lesser-jewellers-orb','greater-jeweller-orb':'greater-jewellers-orb',
  'perfect-jeweller-orb':'perfect-jewellers-orb',
});
const canonicalShort = raw => {
  const id=key(raw);
  return Object.hasOwn(SHORT_ALIASES,id) ? SHORT_ALIASES[id] : id;
};
function marketItem(raw) {
  if (typeof raw!=='string' || raw.length>200) return null;
  if (/^[a-z0-9_-]+$/i.test(raw)) {
    const id=canonicalShort(raw);
    const lineage=/^lineage[-_](?:support[-_]gem[-_])?/i.test(raw);
    const nameId=lineage ? id.replace(/^lineage-(?:support-gem-)?/,'') : undefined;
    return {id,nameId,itemClass:lineage ? 'Lineage Support Gems' : classFor(id)};
  }
  if (!/^Metadata\/Items\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+$/i.test(raw)) return null;
  const parts=raw.split('/');
  const leaf=parts.at(-1);
  const known=leaf.toLowerCase();
  if (/^Metadata\/Items\/Currency\//i.test(raw) && Object.hasOwn(CURRENCY_BASE_IDS,known)) return {id:CURRENCY_BASE_IDS[known]};
  const words=leaf.replace(/([A-Z]+)([A-Z][a-z])/g,'$1-$2')
    .replace(/([a-z0-9])([A-Z])/g,'$1-$2').replace(/([a-zA-Z])(\d)/g,'$1-$2');
  const lineage=/lineage/i.test(leaf) || parts.slice(2,-1).some(part=>/lineage/i.test(part));
  const gem=canonicalShort(words.replace(/^(?:lineage-support-gem|support-gem-lineage|support-gem|lineage)-/i,''));
  const short=lineage || LINEAGE_IDS.has(gem) ? gem : canonicalShort(words);
  if (Object.hasOwn(CURRENCY_NAMES,short)) return {id:short,itemClass:classFor(short)};
  // Keep the full identity of unknown items; equal leaf names need not be the same item.
  return {id:raw.toLowerCase(),nameId:short, ...(lineage ? {itemClass:'Lineage Support Gems'} : {})};
}
function displayName(id) {
  if (Object.hasOwn(CURRENCY_NAMES,id)) return CURRENCY_NAMES[id];
  const lowerWords = new Set(['of','the','and','for','to','in']);
  const name = id.split('-').map((word,index) =>
    index > 0 && lowerWords.has(word) ? word : word.charAt(0).toUpperCase()+word.slice(1)).join(' ');
  return name.replace(/^(Uncut (?:Skill|Spirit|Support) Gem) Level (\d+)$/i, '$1 (Level $2)');
}
function aggregate(markets,league) {
  const sums=new Map(), items=new Map();
  for(const row of markets) {
    if(typeof row?.league!=='string' || key(row.league)!==key(league))continue;
    const traded=row.volume_traded;
    if(!traded||typeof traded!=='object'||Array.isArray(traded))continue;
    const legs=Object.entries(traded);
    if (legs.length!==2) continue;
    const [[x,na],[y,nb]]=legs;
    const left=marketItem(x), right=marketItem(y);
    if (!left || !right || left.id===right.id || !finite(na) || !finite(nb) || na<=0 || nb<=0) continue;
    const {id:a}=left, {id:b}=right;
    items.set(a,items.get(a) || left); items.set(b,items.get(b) || right);
    if(!sums.has(a))sums.set(a,new Map());
    if(!sums.has(b))sums.set(b,new Map());
    const add=(x,y,nx,ny)=>{
      const values=sums.get(x).get(y)||[0,0];
      sums.get(x).set(y,[values[0]+nx,values[1]+ny]);
    };
    add(a,b,na,nb);add(b,a,nb,na);
  }
  const price=(a,b)=>{
    const v=sums.get(a)?.get(b);
    return v?.every(Number.isFinite)&&v[0]>0 ? v[1]/v[0] : null;
  };
  const divine=price('divine','exalted'), chaos=price('chaos','exalted');
  const rates=[];
  for(const id of sums.keys()) {
    const direct=price(id,'exalted'), inDivine=price(id,'divine');
    const quote=id==='exalted'?1:(direct ?? (divine && inDivine ? inDivine*divine : null));
    if(!finite(quote)||quote<=0)continue; // do not fill in a missing price from a low offer or guess
    const item=items.get(id);
    rates.push({id,name:displayName(item?.nameId || id),...(item?.itemClass ? {itemClass:item.itemClass} : {}),exaltedValue:quote,exactExaltedValue:quote,
      primaryValue:quote,primaryCurrency:'exalted',exactNativeValue:quote,nativeCurrency:'exalted',currency:'exalted',exaltedConversionVerified:true,
      divineValue:divine ? quote/divine : null});
  }
  rates.sort((a,b)=>b.exaltedValue-a.exaltedValue||a.name.localeCompare(b.name));
  return {rates,divineExaltedRate:divine,chaosExaltedRate:chaos};
}
function createExchangeHistory({fetchImpl=(...args)=>fetch(...args),now=Date.now,answerTimeoutMs=8000,downloadTimeoutMs=12000}={}) {
  async function deadline(work, ms, control) {
    let timer;
    const abort = new Promise((_,reject) => { timer=setTimeout(() => {
      control.abort(); reject(new Error('Exchange history did not answer in time.'));
    },ms); });
    try { return await Promise.race([Promise.resolve().then(work),abort]); }
    finally { clearTimeout(timer); }
  }
  let saved=null, inFlight=null, unpublished=null;
  const output=(snapshot,league,cached)=>({...aggregate(snapshot.markets,league),hour:snapshot.hour,cached,
    possiblyTruncated:snapshot.markets.length>=5000});
  return async function exchangeHistory(league,{forceRefresh=false}={}) {
    const hour=finishedHour(now());
    if (saved && saved.hour<=hour && unpublished?.hour===hour && now()<unpublished.retryAt) return output(saved,league,true);
    if(!saved||saved.hour!==hour||forceRefresh){
      if(inFlight?.hour!==hour) {
        const request={hour};
        request.promise=(async()=>{
          const control=new AbortController();
          const response=await deadline(() => fetchImpl(exchangeUrl(hour,now()),
            {headers:{'User-Agent':USER_AGENT,Accept:'application/json'},redirect:'error',cache:'no-store',signal:control.signal}),answerTimeoutMs,control);
          if (response.status===404) {
            if (saved && saved.hour<=hour) {
              unpublished={hour,retryAt:now()+UNPUBLISHED_RETRY_MS};
              return {snapshot:saved,cached:true};
            }
            throw new Error('That finished exchange hour has not been published yet.');
          }
          if (!response.ok) throw new Error('Exchange history is temporarily unavailable.');
          const body=await deadline(() => response.json(),downloadTimeoutMs,control);
          if(!Array.isArray(body?.markets)||body.markets.length>10000)throw new Error('Exchange history format was not recognized.');
          if(!saved||saved.hour<=hour)saved={hour,markets:body.markets};
          if (unpublished?.hour===hour) unpublished=null;
          return {snapshot:{hour,markets:body.markets},cached:false};
        })().finally(()=>{if(inFlight===request)inFlight=null;});
        inFlight=request;
      }
      const completed=await inFlight.promise;
      const newer=saved && saved.hour>completed.snapshot.hour ? saved : null;
      return output(newer || completed.snapshot,league,Boolean(newer) || completed.cached);
    }
    return output(saved,league,true);
  };
}
module.exports={ USER_AGENT, ROOT, finishedHour, exchangeUrl, aggregate, createExchangeHistory };

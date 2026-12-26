'use strict';
const { version } = require('../package.json');
const USER_AGENT = 'PoE2Companion/' + version + ' (contact: https://github.com/mistapitts/poe2-companion-public)';
const ROOT = 'https://api.pathofexile.com/currency-exchange/poe2';
const HOUR = 3600;
const finite = Number.isFinite;
const key = value => String(value || '').trim().toLowerCase().replace(/['’]/g,'').replace(/[\s_]+/g,'-');
function finishedHour(now=Date.now()) {return Math.floor(now/1000/HOUR)*HOUR-HOUR;}
function exchangeUrl(hour,now=Date.now()){
  if(!Number.isInteger(hour)||hour<0||hour%HOUR||hour>finishedHour(now))throw new RangeError('Only finished exchange hours are available.');
  return ROOT+'/'+hour;
}
function displayName(id) {
  const aliases={exalted:'Exalted Orb',divine:'Divine Orb',chaos:'Chaos Orb',mirror:'Mirror of Kalandra',annul:'Orb of Annulment',aug:'Orb of Augmentation',augment:'Orb of Augmentation'};
  if (Object.hasOwn(aliases,id)) return aliases[id];
  const lowerWords = new Set(['of','the','and','for','to','in']);
  const name = id.split('-').map((word,index) =>
    index > 0 && lowerWords.has(word) ? word : word.charAt(0).toUpperCase()+word.slice(1)).join(' ');
  return name.replace(/^(Uncut (?:Skill|Spirit|Support) Gem) Level (\d+)$/i, '$1 (Level $2)');
}
const canonical = id => ({'exalted-orb':'exalted','divine-orb':'divine','chaos-orb':'chaos'}[id]||id);
function aggregate(markets,league) {
  const sums=new Map();
  for(const row of markets) {
    if(typeof row?.league!=='string' || key(row.league)!==key(league))continue;
    const traded=row.volume_traded;
    if(!traded||typeof traded!=='object'||Array.isArray(traded))continue;
    const legs=Object.entries(traded).filter(([id,n])=>/^[a-z0-9_-]+$/i.test(id)&&finite(n)&&n>0)
      .map(([id,n])=>[canonical(key(id)),n]);
    if(legs.length!==2||legs[0][0]===legs[1][0])continue;
    const [[a,na],[b,nb]]=legs;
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
    rates.push({id,name:displayName(id),exaltedValue:quote,exactExaltedValue:quote,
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
  let saved=null, inFlight=null;
  return async function exchangeHistory(league,{forceRefresh=false}={}) {
    const hour=finishedHour(now());
    let cached=true;
    if(!saved||saved.hour!==hour||forceRefresh){
      if(inFlight?.hour!==hour) {
        const request={hour};
        request.promise=(async()=>{
          const control=new AbortController();
          const response=await deadline(() => fetchImpl(exchangeUrl(hour,now()),
            {headers:{'User-Agent':USER_AGENT,Accept:'application/json'},redirect:'error',cache:'no-store',signal:control.signal}),answerTimeoutMs,control);
          if(!response.ok)throw new Error(response.status===404?'That finished exchange hour has not been published yet.':'Exchange history is temporarily unavailable.');
          const body=await deadline(() => response.json(),downloadTimeoutMs,control);
          if(!Array.isArray(body?.markets)||body.markets.length>10000)throw new Error('Exchange history format was not recognized.');
          if(!saved||saved.hour<=hour)saved={hour,markets:body.markets};
          return {hour,markets:body.markets};
        })().finally(()=>{if(inFlight===request)inFlight=null;});
        inFlight=request;
      }
      const completed=await inFlight.promise;
      const answer=saved && saved.hour>completed.hour?saved:completed;
      cached=false;
      return { ...aggregate(answer.markets,league),hour:answer.hour,cached,possiblyTruncated:answer.markets.length>=5000 };
    }
    return { ...aggregate(saved.markets,league),hour:saved.hour,cached,possiblyTruncated:saved.markets.length>=5000 };
  };
}
module.exports={ USER_AGENT, ROOT, finishedHour, exchangeUrl, aggregate, createExchangeHistory };

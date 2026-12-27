'use strict';
const { version } = require('../package.json');
const USER_AGENT = 'PoE2Companion/' + version + ' (contact: https://github.com/mistapitts/poe2-companion-public)';
const ROOT = 'https://web.poecdn.com/api/currency-exchange/poe2';
const UNPUBLISHED_RETRY_MS = 60_000;
const HOUR = 3600;
const MAX_FALLBACK_HOURS = 24;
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
  'greater-exalted-orb':'Greater Exalted Orb',
});
// Uses only the names in the bundled, attributed Chapter 4B recipe table.
const DELIRIUM_EMOTIONS = Object.freeze({
  "concentrated-liquid-fear": "Concentrated Liquid Fear",
  "concentrated-liquid-isolation": "Concentrated Liquid Isolation",
  "concentrated-liquid-suffering": "Concentrated Liquid Suffering",
  "diluted-liquid-greed": "Diluted Liquid Greed",
  "diluted-liquid-guilt": "Diluted Liquid Guilt",
  "diluted-liquid-ire": "Diluted Liquid Ire",
  "liquid-despair": "Liquid Despair",
  "liquid-disgust": "Liquid Disgust",
  "liquid-envy": "Liquid Envy",
  "liquid-paranoia": "Liquid Paranoia",
  "potent-liquid-contempt": "Potent Liquid Contempt",
  "potent-liquid-ferocity": "Potent Liquid Ferocity",
  "potent-liquid-melancholy": "Potent Liquid Melancholy",
});
const DELIRIUM_ALIASES = new Map(Object.keys(DELIRIUM_EMOTIONS).flatMap(id => {
  const short = id.replace(/^(?:concentrated|diluted|potent)-/, '');
  return [id, short, short.replace(/^liquid-/, 'distilled-'), id.replace(/liquid-/, 'distilled-')]
    .map(alias => [alias, id]);
}));
function deliriumEmotionId(value) {
  return typeof value === 'string' ? DELIRIUM_ALIASES.get(key(value)) || null : null;
}
const OTHER_ITEMS=Object.freeze({
  'iron-rune':['Iron Rune','Runes'],
  'serles-triumph':["Serle's Triumph",'Runes'],
  'jiquanis-thesis':["Jiquani's Thesis",null], // Recognized existing augment; no category is asserted here.
  'omen-of-whittling':['Omen of Whittling','Ritual'],
  'lesser-essence-of-the-body':['Lesser Essence of the Body','Essences'],
  'atziris-impatience':["Atziri's Impatience",'LineageSupportGems'],
  'eshs-radiance':["Esh's Radiance",'LineageSupportGems'],
  'carapace-catalyst':['Carapace Catalyst','Breach'],
  ...Object.fromEntries(Object.entries(DELIRIUM_EMOTIONS).map(([id,name])=>[id,[name,'Delirium']])),
  'exotic-coinage':['Exotic Coinage','Expedition'],
  'runic-alloy':['Runic Alloy','Verisium'],
  'uncut-skill-gem-level-20':['Uncut Skill Gem (Level 20)','UncutGems'],
  'gnawed-rib':['Gnawed Rib','Abyss'], 'preserved-rib':['Preserved Rib','Abyss'],
  'ancient-rib':['Ancient Rib','Abyss'], 'preserved-cranium':['Preserved Cranium','Abyss'],
  'preserved-vertebrae':['Preserved Vertebrae','Abyss'], 'gnawed-collarbone':['Gnawed Collarbone','Abyss'],
  'ancient-jawbone':['Ancient Jawbone','Abyss'], 'altered-collarbone':['Altered Collarbone','Abyss'],
});
const CURRENCY_BASE_IDS=Object.freeze({
  currencymodvalues:'divine', currencyaddmodtorare:'exalted', currencyrerollrare:'chaos',
  currencyupgradetorare:'alch', currencyupgrademagictorare:'regal', currencycorrupt:'vaal', currencyupgraderandomly:'chance',
  currencyupgradetomagic:'transmute', currencyaddmodtomagic:'aug', currencyduplicate:'mirror',
  currencyremovemod:'annul', currencygemquality:'gcp',
  currencyflaskquality:'bauble', currencyweaponquality:'whetstone', currencyarmourquality:'scrap',
  currencyidentification:'wisdom', currencyaddequipmentsocket:'artificers-orb',
  currencymagicquality:'etcher', currencyaddskillgemsocket3:'lesser-jewellers-orb',
  currencyaddskillgemsocket4:'greater-jewellers-orb', currencyaddskillgemsocket5:'perfect-jewellers-orb',
  currencyaddmodtorare2:'greater-exalted-orb', runeenhance:'iron-rune',
  omenonchaoslowestlevelmod:'omen-of-whittling', currencylesseressencelife:'lesser-essence-of-the-body',
  supportgemeshsradiance:'eshs-radiance', supportgematzirisimpatience:'atziris-impatience',
});
const EXCHANGE_ITEMS=Object.freeze({
  ...Object.fromEntries(Object.entries(CURRENCY_NAMES).map(([id,name])=>[id,[name,'Currency']])),
  ...OTHER_ITEMS,
});
const SHORT_ALIASES=Object.freeze({
  'exalted-orb':'exalted','divine-orb':'divine','chaos-orb':'chaos','regal-orb':'regal','vaal-orb':'vaal',
  'orb-of-alchemy':'alch','orb-of-chance':'chance','orb-of-transmutation':'transmute',artificers:'artificers-orb',
  'greater-exalted':'greater-exalted-orb',
  'mirror-of-kalandra':'mirror','orb-of-annulment':'annul','orb-of-augmentation':'aug',augment:'aug',
  'gemcutters-prism':'gcp','glassblowers-bauble':'bauble','arcanists-etcher':'etcher',
  'armourers-scrap':'scrap','blacksmiths-whetstone':'whetstone','scroll-of-wisdom':'wisdom',
  'lesser-jeweller-orb':'lesser-jewellers-orb','greater-jeweller-orb':'greater-jewellers-orb',
  'perfect-jeweller-orb':'perfect-jewellers-orb',
});
const canonicalShort = raw => {
  const id=key(raw);
  if (DELIRIUM_ALIASES.has(id)) return DELIRIUM_ALIASES.get(id);
  return Object.hasOwn(SHORT_ALIASES,id) ? SHORT_ALIASES[id] : id;
};
// Only explicit names are priced. Unknown IDs are never turned into display names.
function marketItem(raw) {
  if (typeof raw!=='string' || raw.length>200) return null;
  const meta=/^Metadata\/Items\/(?:[a-z0-9_-]+\/)*([a-z0-9_-]+)$/i.exec(raw);
  if (!meta && !/^[a-z0-9_-]+$/i.test(raw)) return null;
  const base=(meta?.[1] || raw).toLowerCase();
  let id=Object.hasOwn(CURRENCY_BASE_IDS,base) ? CURRENCY_BASE_IDS[base] : null;
  if (!id && !meta) {
    const slug=canonicalShort(raw);
    const lineage=slug.replace(/^lineage-(?:support-gem-)?/,'');
    id=OTHER_ITEMS[lineage]?.[1] === 'LineageSupportGems' ? lineage : slug;
  }
  if (!id || !Object.hasOwn(EXCHANGE_ITEMS,id)) return null;
  const [name,category]=EXCHANGE_ITEMS[id];
  return {id,name,category};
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
    rates.push({id,name:item.name,category:item.category,exaltedValue:quote,exactExaltedValue:quote,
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
  let saved=null, inFlight=null, unpublished=null, rateLimitUntil=0;
  function parseRetryAfterMs(headerVal) {
    if (!headerVal) return 60_000;
    const raw = String(headerVal).trim();
    const secs = Number(raw);
    if (Number.isFinite(secs) && secs >= 0) return Math.max(15_000, Math.round(secs * 1000));
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return Math.max(15_000, parsed - now());
    return 60_000;
  }
  const freshFor=(snapshot,hour)=>Boolean(snapshot && snapshot.hour<=hour && hour-snapshot.hour<=MAX_FALLBACK_HOURS*HOUR);
  function unpublishedHour(hour) {
    if (freshFor(saved,finishedHour(now()))) {
      // A late reply cannot place a newer successful hour on cooldown.
      if (saved.hour<=hour && (!unpublished || unpublished.hour<=hour)) unpublished={hour,retryAt:now()+UNPUBLISHED_RETRY_MS};
      return {snapshot:saved,cached:true};
    }
    if (!unpublished || unpublished.hour<=hour) unpublished={hour,retryAt:now()+UNPUBLISHED_RETRY_MS};
    throw new Error('That finished exchange hour has not been published yet.');
  }
  const output=(snapshot,league,cached)=>({...aggregate(snapshot.markets,league),hour:snapshot.hour,cached,
    possiblyTruncated:snapshot.markets.length>=5000});
  return async function exchangeHistory(league,{forceRefresh=false}={}) {
    const hour=finishedHour(now());
    if (now() < rateLimitUntil) {
      if (freshFor(saved,hour)) return output(saved,league,true);
      const err=new Error('Exchange history is rate limited; try again shortly.');
      err.status=429; err.retryAfterMs=Math.max(0, rateLimitUntil-now());
      throw err;
    }
    if (unpublished?.hour===hour && now()<unpublished.retryAt) {
      if (freshFor(saved,hour)) return output(saved,league,true);
      throw new Error('That finished exchange hour has not been published yet.');
    }
    if(!saved||saved.hour!==hour||forceRefresh){
      if(inFlight?.hour!==hour) {
        const request={hour};
        request.promise=(async()=>{
          const control=new AbortController();
          const response=await deadline(() => fetchImpl(exchangeUrl(hour,now()),
            {headers:{'User-Agent':USER_AGENT,Accept:'application/json'},redirect:'error',cache:'no-store',signal:control.signal}),answerTimeoutMs,control);
          if (response.status===404) return unpublishedHour(hour);
          if (response.status===429) {
            const waitMs=parseRetryAfterMs(response.headers?.get?.('retry-after'));
            rateLimitUntil=Math.max(rateLimitUntil, now()+waitMs);
            if (freshFor(saved,finishedHour(now()))) return {snapshot:saved,cached:true};
            const err=new Error('Exchange history is rate limited; try again shortly.');
            err.status=429; err.retryAfterMs=waitMs;
            throw err;
          }
          if (!response.ok) throw new Error('Exchange history is temporarily unavailable.');
          const body=await deadline(() => response.json(),downloadTimeoutMs,control);
          if(!Array.isArray(body?.markets)||body.markets.length>10000)throw new Error('Exchange history format was not recognized.');
          if (!body.markets.length && (body.next_change_id===hour || body.next_change_id===String(hour))) return unpublishedHour(hour);
          if(!saved||saved.hour<=hour)saved={hour,markets:body.markets};
          if (unpublished?.hour===hour) unpublished=null;
          return {snapshot:{hour,markets:body.markets},cached:false};
        })().finally(()=>{if(inFlight===request)inFlight=null;});
        inFlight=request;
      }
      const completed=await inFlight.promise;
      const currentHour=finishedHour(now());
      const newer=freshFor(saved,currentHour) && saved.hour>completed.snapshot.hour ? saved : null;
      const snapshot=newer || completed.snapshot;
      if (!freshFor(snapshot,currentHour)) throw new Error('Finished exchange prices are not available right now.');
      return output(snapshot,league,Boolean(newer) || completed.cached);
    }
    return output(saved,league,true);
  };
}
module.exports={ deliriumEmotionId, USER_AGENT, ROOT, finishedHour, exchangeUrl, aggregate, createExchangeHistory };

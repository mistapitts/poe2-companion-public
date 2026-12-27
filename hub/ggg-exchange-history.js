'use strict';
const { version } = require('../package.json');
const USER_AGENT = 'PoE2Companion/' + version + ' (contact: https://github.com/mistapitts/poe2-companion-public)';
const ROOT = 'https://web.poecdn.com/api/currency-exchange/poe2';
const UNPUBLISHED_RETRY_MS = 60_000;
const HOUR = 3600;
const MAX_FALLBACK_HOURS = 24;
const finite = Number.isFinite;
const CRAFTING_RETENTION_HOURS = 48;
const CRAFT_MATERIALS = require('./craft-data/essences-and-floors.json');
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
const CRAFT_ITEMS = new Map();
const CRAFT_ALIASES = new Map();
function addCraftMaterial(name, category) {
  const alias = key(name);
  const id = Object.hasOwn(SHORT_ALIASES, alias) ? SHORT_ALIASES[alias] : alias;
  CRAFT_ITEMS.set(id, { id, name, category });
  for (const form of [alias, id, alias.replace(/-orb(?:-of)?(?=-|$)/, '')]) {
    if (form) CRAFT_ALIASES.set(form, id);
  }
}
for (const [category, names] of Object.entries(CRAFT_MATERIALS.additionalMarkets)) {
  for (const name of names) addCraftMaterial(name, category);
}
for (const name of Object.keys(CRAFT_MATERIALS.floors).filter(name => /Orb/.test(name))) {
  addCraftMaterial(name, 'Currency');
  for (const grade of ['Greater', 'Perfect']) addCraftMaterial(grade + ' ' + name, 'Currency');
}
for (const [grade, families] of Object.entries(CRAFT_MATERIALS.essenceFamilies)) {
  const prefix = grade === 'normal' ? '' : grade[0].toUpperCase() + grade.slice(1) + ' ';
  for (const family of families) addCraftMaterial(prefix + 'Essence of ' + family, 'Essences');
}
for (const name of Object.keys(CRAFT_MATERIALS.specialEssences)) addCraftMaterial(name, 'Essences');
for (const name of CRAFT_MATERIALS.alloys) addCraftMaterial(name, 'Currency');
for (const name of Object.keys(CRAFT_MATERIALS.bloodvials)) addCraftMaterial(name, 'Forgemarks');
for (const name of Object.keys(CRAFT_MATERIALS.runes)) addCraftMaterial(name, 'Runes');
for (const family of ['Body', 'Desert', 'Glacial', 'Storm', 'Iron']) {
  for (const grade of ['', 'Lesser ', 'Greater ', 'Perfect ']) addCraftMaterial(grade + family + ' Rune', 'Runes');
}
const craftingPriceKey = name => {
  if (typeof name !== 'string' || name.length > 200) return null;
  const slug = key(name);
  const id = CRAFT_ALIASES.get(slug) || (Object.hasOwn(SHORT_ALIASES, slug) ? SHORT_ALIASES[slug] : slug);
  return CRAFT_ITEMS.has(id) ? id : null;
};

const craftingMaterialName = value => CRAFT_ITEMS.get(craftingPriceKey(value))?.name || null;

// Only explicit names are priced. Unknown IDs are never turned into display names.
function marketItem(raw, crafting = false) {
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
  if (crafting) {
    if (meta && !id && CRAFT_MATERIALS.metadataBaseIds && Object.hasOwn(CRAFT_MATERIALS.metadataBaseIds, base)) {
      id = craftingPriceKey(CRAFT_MATERIALS.metadataBaseIds[base]);
    }
    if (!meta) id = craftingPriceKey(raw) || id;
    return CRAFT_ITEMS.get(id) || null;
  }
  if(!id)return null;
  const uncut=/^uncut-(skill|support|spirit)-gem-level-([1-9]\d?)$/.exec(id);
  if(uncut){
    const type=uncut[1][0].toUpperCase()+uncut[1].slice(1);
    return {id,name:'Uncut '+type+' Gem (Level '+uncut[2]+')',category:'UncutGems'};
  }
  if(!Object.hasOwn(EXCHANGE_ITEMS,id))return null;
  const [name,category]=EXCHANGE_ITEMS[id];
  return {id,name,category};
}
function marketGraph(markets,league,crafting = false) {
  const sums=new Map(), items=new Map();
  const resolve=typeof crafting==='function'?crafting:(raw=>marketItem(raw,crafting));
  for(const row of markets) {
    if(typeof row?.league!=='string' || key(row.league)!==key(league))continue;
    const traded=row.volume_traded;
    if(!traded||typeof traded!=='object'||Array.isArray(traded))continue;
    const legs=Object.entries(traded);
    if (legs.length!==2) continue;
    const [[x,na],[y,nb]]=legs;
    const left=resolve(x), right=resolve(y);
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
  return { sums, items };
}

const ANCHOR_IDS = Object.freeze(['divine','chaos','exalted']);
function exchangeAdviserItem(raw) {
  const known=marketItem(raw)||marketItem(raw,true);
  if (known) return known;
  // Only feed slugs, never an unknown metadata path or an arbitrary label.
  if(typeof raw!=='string'||!/^[a-z0-9]+(?:[-_][a-z0-9]+){1,15}$/i.test(raw)||raw.length>100)return null;
  const id=canonicalShort(raw);
  const name=id.split('-').map(word=>/^(of|the|and|to|in)$/.test(word)?word:word[0].toUpperCase()+word.slice(1)).join(' ');
  return {id,name,category:'Other'};
}
function extractExchangeHourSummary(markets,league,hour) {
  if(!Array.isArray(markets)||markets.length>10000||typeof league!=='string'||!Number.isSafeInteger(hour)||hour<0||hour%HOUR)
    throw new Error('Invalid exchange-hour summary.');
  const {sums,items}=marketGraph(markets,league,exchangeAdviserItem);
  const rows=[];
  for(const [id,row] of items) {
    const pairs={};
    for(const against of ANCHOR_IDS){
      const [units,quoteUnits]=sums.get(id)?.get(against)||[];
      if(finite(units)&&finite(quoteUnits)&&units>0&&quoteUnits>0&&finite(quoteUnits/units))
        pairs[against]={units,quoteUnits};
    }
    if(Object.keys(pairs).length) rows.push({...row,pairs});
  }
  const pairs=[];
  for(const [id,byQuote] of sums)for(const [against,[units,quoteUnits]] of byQuote){
    if(id<against&&finite(units)&&finite(quoteUnits)&&units>0&&quoteUnits>0)
      pairs.push({id,against,units,quoteUnits,price:quoteUnits/units});
  }
  return {league,hour,possiblyTruncated:markets.length>=5000,totalItemsChecked:rows.length,
    items:rows.sort((a,b)=>a.id.localeCompare(b.id)),pairs};
}

function aggregate(markets,league) {
  const { sums, items } = marketGraph(markets,league);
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
function aggregateCrafting(markets, league) {
  const { sums, items } = marketGraph(markets, league, true);
  const ratio = (a,b) => {
    const [base, quote] = sums.get(a)?.get(b) || [];
    return finite(base) && finite(quote) && base > 0 && quote > 0 ? quote / base : null;
  };
  const anchors = new Map([['exalted', 1]]);
  for (const id of ['chaos', 'divine']) {
    const direct = ratio(id, 'exalted');
    if (direct) anchors.set(id, direct);
  }
  for (const [id, other] of [['chaos','divine'], ['divine','chaos']]) {
    const cross = ratio(id, other);
    if (!anchors.has(id) && cross && anchors.has(other)) anchors.set(id, cross * anchors.get(other));
  }
  const rows = [];
  for (const [id, pairs] of sums) {
    let units = 0, value = 0;
    for (const [against, [base, received]] of pairs) {
      if (!anchors.has(against) || !finite(base) || !finite(received)) continue;
      units += base;
      value += received * anchors.get(against);
    }
    const ex = anchors.get(id) ?? (units > 0 ? value / units : null);
    if (!finite(ex) || ex <= 0 || !finite(units) || units <= 0) continue;
    rows.push({ ...items.get(id), ex, units });
  }
  return rows;
}

function estimateCraftingPrices(snapshots, { league, now = Date.now(), newLeague = false } = {}) {
  const latestFinished = finishedHour(now);
  const grouped = new Map();
  const hours = new Set();
  for (const snapshot of snapshots) {
    const hour = snapshot?.hour;
    if (!Number.isSafeInteger(hour) || hour < 0 || hour % HOUR || hour > latestFinished ||
        now / 1000 - (hour + HOUR) > CRAFTING_RETENTION_HOURS * HOUR || hours.has(hour)) continue;
    hours.add(hour);
    for (const row of snapshot.rates || []) {
      if (!row?.id || !finite(row.ex) || row.ex <= 0 || !finite(row.units) || row.units <= 0) continue;
      if (!grouped.has(row.id)) grouped.set(row.id, new Map());
      grouped.get(row.id).set(hour, { ...row, hour });
    }
  }
  const rates = [];
  const medianOf = values => {
    const mid = Math.floor(values.length / 2);
    return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
  };
  for (const series of grouped.values()) {
    const quotes = [...series.values()].sort((a,b) => b.hour - a.hour);
    const latest = quotes[0];
    const units = latest.hour === latestFinished ? latest.units : 0;
    const thin = newLeague === true || units < 20;
    const intervalHours = thin ? 24 : 6;
    const window = quotes.filter(row => latest.hour - row.hour < intervalHours * HOUR);
    const values = window.map(row => row.ex).sort((a,b) => a-b);
    const median = medianOf(values);
    const low = values[0], high = values[values.length-1], spread = high-low;
    // The reference range is from hourly traded prices, not bid/ask quotes.
    const buyEstimateEx = thin ? Math.max(high, median + spread/2) : median + spread/2;
    const stale = now / 1000 - latest.hour > 3 * HOUR;
    const day = quotes.filter(row => [23, 24, 25].includes((latest.hour-row.hour)/HOUR))
      .sort((a,b) => Math.abs(latest.hour-a.hour-24*HOUR)-Math.abs(latest.hour-b.hour-24*HOUR))[0];
    const move = day ? (latest.ex/day.ex) ** (24*HOUR / (latest.hour-day.hour)) - 1 : null;
    rates.push({ id:latest.id,name:latest.name,category:latest.category,league,source:'ggg',hour:latest.hour,
      updatedAt:new Date(latest.hour*1000).toISOString(),ex:median,low,high,spread,buyEstimateEx,sellEstimateEx:low,
      exaltedValue:buyEstimateEx,exactExaltedValue:buyEstimateEx,exaltedConversionVerified:true,
      units,observedUnits:latest.units,thin,stale,samples:window.length,trend:move > .25 ? 'rising' : move < -.25 ? 'falling' : null });
  }
  return rates.sort((a,b) => a.id.localeCompare(b.id));
}

const GOLD_PER_UNIT = new Map([['exalted',120],['chaos',160],['divine',800],['annul',1000]]);
function estimateCraftingGold(items) {
  let knownGold = 0;
  const unpriced = [];
  for (const row of (Array.isArray(items) ? items : []).slice(0, 300)) {
    const id = craftingPriceKey(row?.id || row?.name);
    if (!Number.isSafeInteger(row?.quantity) || row.quantity <= 0 || row.quantity > 10000000) continue;
    if (!GOLD_PER_UNIT.has(id)) { unpriced.push(id || String(row?.id || row?.name || 'Unknown item').slice(0,120)); continue; }
    knownGold += GOLD_PER_UNIT.get(id) * row.quantity;
  }
  return { knownGold, complete: !unpriced.length, unpriced: [...new Set(unpriced)] };
}


async function readRawJson(response) {
  const limit=12*1024*1024;
  const bytes=response.headers?.get?.('content-length');
  if(bytes!==null&&Number(bytes)>limit)throw new Error('Exchange hour was too large.');
  if(!response.body?.getReader)throw new Error('Exchange response has no readable body.');
  const reader=response.body.getReader();
  const chunks=[];
  let used=0;
  try{
    for(;;){
      const {value,done}=await reader.read();
      if(done)break;
      used+=value.byteLength;
      if(used>limit){void reader.cancel().catch(()=>{});throw new Error('Exchange hour was too large.');}
      chunks.push(Buffer.from(value));
    }
  } finally {reader.releaseLock();}
  return JSON.parse(Buffer.concat(chunks,used).toString('utf8'));
}

const desktopOfficialCooldown={until:0};
function createExchangeHistory(options={}) {
  const {fetchImpl=(...args)=>fetch(...args),now=Date.now,answerTimeoutMs=8000,downloadTimeoutMs=12000,
    useSharedCooldown=options.fetchImpl===undefined&&options.now===undefined,
    cooldownState=useSharedCooldown?desktopOfficialCooldown:{until:0}}=options;
  const cooldownAt=()=>cooldownState.until;
  function deferRateLimit(wait){
    cooldownState.until=Math.max(cooldownAt(),now()+wait);
  }
  function rateLimited(){
    return Object.assign(new Error('Exchange history is rate limited; try again shortly.'),
      {status:429,retryAfterMs:Math.max(0,cooldownAt()-now())});
  }
  function requestOfficial(url,init){
    if(now()<cooldownAt())throw rateLimited();
    return fetchImpl(url,init);
  }
  async function deadline(work, ms, control) {
    let timer;
    const abort = new Promise((_,reject) => { timer=setTimeout(() => {
      control.abort(); reject(new Error('Exchange history did not answer in time.'));
    },ms); });
    try { return await Promise.race([Promise.resolve().then(work),abort]); }
    finally { clearTimeout(timer); }
  }
  let saved=null, inFlight=null, unpublished=null;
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
  async function exchangeHistory(league,{forceRefresh=false}={}) {
    const hour=finishedHour(now());
    if(now()<cooldownAt()){
      if(freshFor(saved,hour))return output(saved,league,true);
      throw rateLimited();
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
          const response=await deadline(() => requestOfficial(exchangeUrl(hour,now()),
            {headers:{'User-Agent':USER_AGENT,Accept:'application/json'},redirect:'error',cache:'no-store',signal:control.signal}),answerTimeoutMs,control);
          if (response.status===404) return unpublishedHour(hour);
          if (response.status===429) {
            const waitMs=parseRetryAfterMs(response.headers?.get?.('retry-after'));
            deferRateLimit(waitMs);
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
  }
  // Cache compact crafting observations separately; never extend the Trade/Price Check cache.
  // Collect only successfully published observations from existing calls, with no historical backfill.
  const craftObservations = new Map();
  exchangeHistory.getCraftingRates = async function getCraftingRates(league, { forceRefresh=false, newLeague=false } = {}) {
    const leagueKey = key(league);
    if (!leagueKey || leagueKey.length > 100) throw new RangeError('A league is required.');
    let response, issue;
    try { response = await exchangeHistory(league,{forceRefresh}); } catch (error) { issue=error; }
    const hour=finishedHour(now());
    const observations=craftObservations.get(leagueKey) || new Map();
    if (response && saved?.hour===response.hour && (!observations.has(response.hour) || !response.cached)) {
      const rates=aggregateCrafting(saved.markets,league);
      if (rates.length) observations.set(response.hour,{hour:response.hour,rates,possiblyTruncated:response.possiblyTruncated});
    }
    for (const at of observations.keys()) if (at > hour || now()/1000-(at+HOUR) > CRAFTING_RETENTION_HOURS*HOUR) observations.delete(at);
    craftObservations.delete(leagueKey);
    if (observations.size) craftObservations.set(leagueKey,observations);
    while (craftObservations.size > 8) craftObservations.delete(craftObservations.keys().next().value);
    const rates=estimateCraftingPrices([...observations.values()],{league,now:now(),newLeague});
    if (!rates.length && issue) throw issue;
    return {league,source:'ggg',hour:rates.length ? Math.max(...rates.map(row=>row.hour)) : null,rates,
      possiblyTruncated:[...observations.values()].some(row=>row.possiblyTruncated),usingLastKnown:Boolean(issue || response?.cached && response.hour!==hour)};
  };

  exchangeHistory.officialCooldownUntil=cooldownAt;

  // Dedicated archive path: no fallback to a different hour is allowed.
  // Sharing a successful hour here does not change the legacy quote cache.
  let rawSaved=null,rawPending=null,rawUnpublished=null;
  exchangeHistory.fetchFinishedHourRaw = async function fetchFinishedHourRaw(hour=finishedHour(now()),{signal}={}) {
    const url=exchangeUrl(hour,now());
    if(rawSaved?.hour===hour)return rawSaved;
    if(rawPending?.hour===hour)return rawPending.promise;
    if(rawPending)throw new Error('Another finished hour is being read.');
    if(now()<cooldownAt())throw rateLimited();
    if(rawUnpublished?.hour===hour&&now()<rawUnpublished.until){
      throw Object.assign(new Error('That finished exchange hour has not been published yet.'),{status:404});
    }
    if(signal?.aborted)throw new Error('Exchange history was cancelled.');
    const job={hour};
    job.promise=(async()=>{
      const control=new AbortController();
      const abort=()=>control.abort();
      signal?.addEventListener('abort',abort,{once:true});
      try {
        const response=await deadline(()=>requestOfficial(url,{headers:{'User-Agent':USER_AGENT,Accept:'application/json'},
          credentials:'omit',redirect:'error',cache:'no-store',signal:control.signal}),answerTimeoutMs,control);
        if(response.status===429){
          const retryAfterMs=parseRetryAfterMs(response.headers?.get?.('retry-after'));
          deferRateLimit(retryAfterMs);
          throw Object.assign(new Error('Exchange history is rate limited.'),{status:429,retryAfterMs});
        }
        let body=null;
        if(response.ok)body=await deadline(()=>readRawJson(response),downloadTimeoutMs,control);
        if(response.status===404||(Array.isArray(body?.markets)&&!body.markets.length)){
          rawUnpublished={hour,until:now()+UNPUBLISHED_RETRY_MS};
          throw Object.assign(new Error('That finished exchange hour has not been published yet.'),{status:404});
        }
        if(!response.ok||!Array.isArray(body?.markets)||body.markets.length>10000||control.signal.aborted)
          throw new Error('Exchange history is temporarily unavailable.');
        rawSaved={hour,markets:body.markets,possiblyTruncated:body.markets.length>=5000};
        rawUnpublished=null;
        return rawSaved;
      } finally {
        signal?.removeEventListener('abort',abort);
      }
    })().finally(()=>{if(rawPending===job)rawPending=null;});
    rawPending=job;
    return job.promise;
  };
  return exchangeHistory;
}
module.exports={ deliriumEmotionId, USER_AGENT, ROOT, finishedHour, exchangeUrl, aggregate, createExchangeHistory,
  extractExchangeHourSummary, exchangeAdviserItem, aggregateCrafting, estimateCraftingPrices, estimateCraftingGold, craftingPriceKey, craftingMaterialName };

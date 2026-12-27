const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { ensureDir, atomicWriteJson } = require('./config');
const { equipmentCategory } = require('./item-parser');
const { CHOICE_UNIQUES } = require('./rare-auto-pricer');

const CHOICE_UNIQUE_NAMES = new Set(CHOICE_UNIQUES.map((n) => n.toLowerCase()));
const DRAWBACK_UNIQUE_NAMES = new Set([
  'abyssus',
  'veil of the night',
  'the vertex',
  'brass dome',
  "kaom's heart",
  "ming's heart",
  "ventor's gamble",
  'andvarius',
  "doryani's prototype",
  'eye of malice',
]);

const { USER_AGENT, createExchangeHistory } = require('./ggg-exchange-history');
const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const ANSWER_TIMEOUT_MS = 8000;
const DOWNLOAD_TIMEOUT_MS = 12000;
// Payloads saved under an older version can hold a guessed or an old Divine rate, so
// they are fetched again instead of being reused or revalidated by a 304.
const CACHE_SCHEMA_VERSION = 4;

function readCache(filePath) {
  try { return JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch { return null; }
}

// A clock that was set back must not keep a record valid.
function isFresh(record) {
  const age = Date.now() - Number(record?.savedAt || 0);
  return age >= 0 && age < CACHE_TTL_MS;
}

function requestHeaders(etag) {
  return {
    'User-Agent': USER_AGENT,
    Accept: 'application/json',
    ...(typeof etag === 'string' && etag ? { 'If-None-Match': etag } : {}),
  };
}

// Keep the existing category selector; only exchange-listed categories have automatic prices.
const NINJA_CATEGORIES = [
  // Group: General (Currency Exchange API)
  { id: 'Currency', label: 'Currency', slug: 'currency', icon: '🪙', group: 'General', view: 'exchange' },
  { id: 'Fragments', label: 'Fragments', slug: 'fragments', icon: '🗝️', group: 'General', view: 'exchange' },
  { id: 'Abyss', label: 'Abyssal Bones', slug: 'abyssal-bones', icon: '🦴', group: 'General', view: 'exchange' },
  { id: 'UncutGems', label: 'Uncut Gems', slug: 'uncut-gems', icon: '💠', group: 'General', view: 'exchange' },
  { id: 'LineageSupportGems', label: 'Lineage Gems', slug: 'lineage-support-gems', icon: '💎', group: 'General', view: 'exchange' },
  { id: 'Essences', label: 'Essences', slug: 'essences', icon: '✨', group: 'General', view: 'exchange' },
  { id: 'SoulCores', label: 'Soul Cores', slug: 'soul-cores', icon: '🔮', group: 'General', view: 'exchange' },
  { id: 'Idols', label: 'Idols', slug: 'idols', icon: '🗿', group: 'General', view: 'exchange' },
  { id: 'Runes', label: 'Runes', slug: 'runes', icon: '🪨', group: 'General', view: 'exchange' },
  { id: 'Ritual', label: 'Omens (Ritual)', slug: 'omens', icon: '🕯️', group: 'General', view: 'exchange' },
  { id: 'Expedition', label: 'Expedition', slug: 'expedition', icon: '💣', group: 'General', view: 'exchange' },
  { id: 'Verisium', label: 'Verisium (Expedition)', slug: 'verisium', icon: '⚡', group: 'General', view: 'exchange' },
  { id: 'Delirium', label: 'Liquid Emotions (Delirium)', slug: 'liquid-emotions', icon: '🌫️', group: 'General', view: 'exchange' },
  { id: 'Breach', label: 'Catalysts (Breach)', slug: 'breach-catalyst', icon: '🟣', group: 'General', view: 'exchange' },
  { id: 'Forgemarks', label: 'Forgemarks & Bloodmarks', slug: 'forgemarks-and-bloodmarks', icon: '🩸', group: 'General', view: 'exchange' },

  // Group: Equipment (Stash Item Overview API)
  { id: 'UniqueWeapons', label: 'Unique Weapons', slug: 'unique-weapons', icon: '⚔️', group: 'Equipment', view: 'stash' },
  { id: 'UniqueArmours', label: 'Unique Armours', slug: 'unique-armours', icon: '🛡️', group: 'Equipment', view: 'stash' },
  { id: 'UniqueAccessories', label: 'Unique Accessories', slug: 'unique-accessories', icon: '💍', group: 'Equipment', view: 'stash' },
  { id: 'UniqueFlasks', label: 'Unique Flasks', slug: 'unique-flasks', icon: '🧪', group: 'Equipment', view: 'stash' },
  { id: 'UniqueCharms', label: 'Unique Charms', slug: 'unique-charms', icon: '🧿', group: 'Equipment', view: 'stash' },
  { id: 'UniqueJewels', label: 'Unique Jewels', slug: 'unique-jewels', icon: '💠', group: 'Equipment', view: 'stash' },
  { id: 'UniqueSanctumRelics', label: 'Unique Relics', slug: 'unique-relics', icon: '🏺', group: 'Equipment', view: 'stash' },

  // Group: Atlas (Stash Item Overview API)
  { id: 'UniqueTablets', label: 'Unique Tablets', slug: 'unique-tablets', icon: '📜', group: 'Atlas', view: 'stash' },
  { id: 'PrecursorTablets', label: 'Precursor Tablets', slug: 'precursor-tablets', icon: '🗺️', group: 'Atlas', view: 'stash' },
];

const NINJA_LEAGUES = [
  { name: 'Conquerors of Wraeclast', slug: 'conquerorsofwraeclast' },
  { name: 'HC Conquerors of Wraeclast', slug: 'conquerorsofwraeclasthc' },
  { name: 'Standard', slug: 'standard' },
  { name: 'Hardcore', slug: 'hardcore' },
];

const KEY_CURRENCIES = [
  'Mirror of Kalandra',
  'Divine Orb',
  "Perfect Jeweller's Orb",
  "Greater Jeweller's Orb",
  'Orb of Annulment',
  'Orb of Chance',
  'Chaos Orb',
  'Vaal Orb',
  'Orb of Alchemy',
  'Regal Orb',
  "Lesser Jeweller's Orb",
  "Artificer's Orb",
  "Gemcutter's Prism",
  "Glassblower's Bauble",
];

function leagueToSlug(league) {
  const hit = NINJA_LEAGUES.find((l) => l.name.toLowerCase() === String(league || '').trim().toLowerCase());
  if (hit) return hit.slug;
  // poe.ninja puts the Hardcore mark of a league at the end of its address.
  return String(league || 'conquerorsofwraeclast')
    .toLowerCase()
    .replace(/^hc\s+(.+)$/, '$1hc')
    .replace(/[^a-z0-9]+/g, '');
}

function positiveNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

// These prices also serve as exchange rates, so low quotes keep their digits;
// each view shortens them for display.
function roundPrice(val) {
  const price = positiveNumber(val);
  return price ? Number(price.toPrecision(6)) : 0;
}

const UNIQUE_GEAR_CATEGORIES = { weapon: 'UniqueWeapons', armour: 'UniqueArmours', accessory: 'UniqueAccessories' };

function guessNinjaCategories(itemName = '', itemClass = '', rarity = '') {
  const n = String(itemName || '').toLowerCase();
  const c = String(itemClass || '').toLowerCase();
  const r = String(rarity || '').toLowerCase();

  const out = [];
  const add = (id) => {
    if (!out.includes(id)) out.push(id);
  };

  // Tablets (Precursor & Unique)
  if (/tablet/i.test(c) || /tablet\b/i.test(n)) {
    if (r !== 'unique') add('PrecursorTablets');
    if (!r || r === 'unique') add('UniqueTablets');
    return out;
  }

  // Unique equippable gear, flasks, charms, jewels & relics
  const gear = equipmentCategory(itemClass);
  if (r === 'unique') {
    if (gear) {
      add(UNIQUE_GEAR_CATEGORIES[gear.split('.')[0]]);
      return out;
    }
    if (/flask/i.test(c)) { add('UniqueFlasks'); return out; }
    if (/charm/i.test(c)) { add('UniqueCharms'); return out; }
    if (/jewel/i.test(c)) { add('UniqueJewels'); return out; }
    if (/relic/i.test(c)) { add('UniqueSanctumRelics'); return out; }
  }

  // Skip rolled non-unique equippable gear & waystones (not on poe.ninja PoE2 exchange/stash tables)
  if (
    (gear || /waystone|charm|flask|jewel/i.test(c)) &&
    !/currency|socketable|omen|essence|catalyst|fragment|idol|rune|soul core|uncut|verisium|alloy|forgemark|blood/i.test(c)
  ) {
    return [];
  }

  if (/verisium|alloy|runic\s+ward|runeforg/i.test(n)) add('Verisium');
  if (/forgemark|bloodmark|bloodvial/i.test(n)) add('Forgemarks');
  if (/uncut\s+(skill|spirit|support)\s+gem/i.test(n) || /uncut/i.test(c)) add('UncutGems');
  if (/omen\s+of/i.test(n) || /omen/i.test(c)) add('Ritual');
  if (/\brune\b/i.test(n) || /\brune\b/i.test(c)) add('Runes');
  if (/soul core/i.test(n) || /soul core/i.test(c)) add('SoulCores');
  if (/essence of/i.test(n) || /essence/i.test(c)) add('Essences');
  if (/\bidol\b/i.test(n) || /\bidol\b/i.test(c)) add('Idols');
  if (/distilled|liquid\s+(greed|ire|paranoia|envy|disgust|despair|fear|suffering|isolation|guilt|contempt|ferocity|melancholy)|simulacrum/i.test(n)) add('Delirium');
  if (/catalyst|breachstone|breach splinter/i.test(n)) add('Breach');
  if (/artifact|exotic coinage|flux|logbook/i.test(n)) add('Expedition');
  if (/collarbone|abyss|gaze|bone|\b(?:gnawed|preserved|ancient) (?:rib|cranium|vertebrae)\b/i.test(n)) add('Abyss');
  if (/support gem/i.test(c) && !/uncut/i.test(n)) add('LineageSupportGems');
  if (/fragment|audience with the king|fate|pinnacle|crisis|key|inscribed|barya|invitation/i.test(n) || /fragment|pinnacle/i.test(c)) add('Fragments');
  if (/orb|mirror|prism|bauble|scroll|scrap|whetstone|etcher|shard|currency|infuser/i.test(n) || /currency/i.test(c)) add('Currency');

  // Many of them say nothing about their kind: "Serle's Triumph", "Legacy of Bramblejack".
  if (out.length === 0 && /socketable|\baugments?\b/i.test(c)) {
    add('Runes');
    add('SoulCores');
    add('Idols');
  }
  return out;
}

function officialCategories(row) {
  return NINJA_CATEGORIES.some(meta=>meta.id===row.category && meta.view==='exchange')
    ? [row.category] : guessNinjaCategories(row.name,row.itemClass);
}

// Configured feeds can include listing details; keep only pricing evidence.
function ceilingNumbers(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const rows = Object.entries(value).slice(0, 80).filter(([key, number]) =>
    /^[A-Za-z0-9_.: -]{1,100}$/.test(key) && Number.isFinite(number));
  return rows.length ? Object.fromEntries(rows) : null;
}
function ceilingItem(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const text = value => typeof value === 'string' ? value.slice(0, 280) : '';
  const stats = {};
  for (const key of ['quality', 'dps', 'pdps', 'edps', 'cdps', 'aps', 'crit', 'runeSockets',
    'itemLevel', 'ilvl', 'ward', 'block', 'armour', 'evasion', 'energyShield']) {
    if (Number.isFinite(item[key])) stats[key] = item[key];
  }
  const mods = Array.isArray(item.mods) ? item.mods.slice(0, 64).filter(row => row && typeof row === 'object').map(mod => ({
    text: text(mod.text), template: text(mod.template), tradeStatId: text(mod.tradeStatId),
    type: text(mod.type), fractured: mod.fractured === true, desecrated: mod.desecrated === true,
    sanctified: mod.sanctified === true, crafted: mod.crafted === true, rune: mod.rune === true,
  })) : [];
  return { ...stats, baseType: text(item.baseType), itemClass: text(item.itemClass),
    rarity: text(item.rarity), weapon: ceilingNumbers(item.weapon), defences: ceilingNumbers(item.defences), mods };
}

class CurrencyRatesClient {
  constructor(cacheDir, { fetchImpl = fetch, configuredPriceFeed = null, now, answerTimeoutMs = ANSWER_TIMEOUT_MS, downloadTimeoutMs = DOWNLOAD_TIMEOUT_MS } = {}) {
    this.fetchImpl = fetchImpl;
    // Only injected, opted-in functions can provide non-exchange prices. No URL or automatic fallback is accepted.
    this.configuredPriceFeed = typeof configuredPriceFeed==='function' ? configuredPriceFeed : null;
    this.getOfficialExchangeHistory = createExchangeHistory({ fetchImpl, now, answerTimeoutMs, downloadTimeoutMs });
    this.answerTimeoutMs = answerTimeoutMs;
    this.downloadTimeoutMs = downloadTimeoutMs;
    this.cacheDir = path.resolve(cacheDir);
    ensureDir(this.cacheDir);
    this.requestCount = 0;
    this.storedBy = new Map(); // cache file -> number of the request whose answer it holds
    this.unsaved = new Map(); // cache file -> record that could not be written to disk
    this.uniqueCeilingCache = new Map(); // league -> Map<key, entry>
  }

  _updateUniqueCeilingIndex(league, categoryId, rates = []) {
    if (!['UniqueWeapons', 'UniqueArmours', 'UniqueAccessories'].includes(categoryId)) return;
    const key = String(league || 'Conquerors of Wraeclast').trim().toLowerCase();
    const existing = this.uniqueCeilingCache.get(key) || new Map();
    for (const row of Array.isArray(rates) ? rates : []) {
      const name = String(row?.name || '').trim();
      if (!name) continue;
      const lowerName = name.toLowerCase();
      const count = Number.isFinite(row.listingCount) ? row.listingCount : (Number.isFinite(row.volume) ? row.volume : null);
      const priceEx = positiveNumber(row.exaltedValue);
      if (!priceEx || (count !== null && count < 20)) continue;
      if (CHOICE_UNIQUE_NAMES.has(lowerName) || DRAWBACK_UNIQUE_NAMES.has(lowerName)) continue;
      existing.set(`${categoryId}|${lowerName}`, {
        name,
        baseType: String(row.baseType || '').trim(),
        category: categoryId,
        priceEx,
        listingCount: count,
        isChoiceUnique: false,
        hasDrawback: false,
        stats: row.stats || null,
        item: row.item || null,
      });
    }
    this.uniqueCeilingCache.set(key, existing);
  }

  getUniqueCeilingIndex(league = 'Conquerors of Wraeclast') {
    const key = String(league || 'Conquerors of Wraeclast').trim().toLowerCase();
    const map = this.uniqueCeilingCache.get(key);
    return map ? [...map.values()] : [];
  }

  _readRecord(filePath) {
    return this.unsaved.get(filePath) || readCache(filePath);
  }

  /** Keeps the answer of a request, also when the disk refuses it. Returns the record that is current afterwards. */
  _storeRecord(filePath, record, requestNumber) {
    if ((this.storedBy.get(filePath) || 0) > requestNumber) {
      const newer = this._readRecord(filePath);
      return newer?.url === record.url ? newer : record;
    }
    this.storedBy.set(filePath, requestNumber);
    try {
      atomicWriteJson(filePath, record);
      this.unsaved.delete(filePath);
    } catch {
      this.unsaved.set(filePath, record);
    }
    return record;
  }

  _confirmRecord(filePath, cached, response, requestNumber) {
    const current = this._readRecord(filePath);
    // The validator belongs to the exact request URL and payload generation.
    // Preserve a newer 200 response even when the older 304 arrives afterwards.
    if (current?.url !== cached.url) return cached;
    if (current.generation !== cached.generation || current.etag !== cached.etag) return current;
    return this._storeRecord(filePath, { ...current, savedAt: Date.now(), etag: response.headers?.get?.('etag') || cached.etag }, requestNumber);
  }

  /** One request to poe.ninja with a time limit for the first answer and one for the download that `read` does. */
  async _request(url, etag, read) {
    const controller = new AbortController();
    let timer;
    let giveUp;
    const tooLate = new Promise((_resolve, reject) => {
      giveUp = () => {
        reject(new Error('no answer in time'));
        controller.abort();
      };
    });
    timer = setTimeout(giveUp, this.answerTimeoutMs);
    try {
      const answer = await Promise.race([this.fetchImpl(url, { headers: requestHeaders(etag), signal: controller.signal }), tooLate]);
      clearTimeout(timer);
      timer = setTimeout(giveUp, this.downloadTimeoutMs);
      return await Promise.race([read(answer), tooLate]);
    } finally {
      clearTimeout(timer);
    }
  }

  getCategories() {
    return {
      categories: NINJA_CATEGORIES,
      leagues: NINJA_LEAGUES,
    };
  }

  _cachePath(league, type = 'Currency') {
    const safeLg = String(league || 'Conquerors of Wraeclast').replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeType = String(type || 'Currency').replace(/[^a-zA-Z0-9_-]/g, '_');
    return path.join(this.cacheDir, `ninja_v3_${safeLg}_${safeType}.json`);
  }

  async _configuredCategory(category, league, base, options) {
    if (!this.configuredPriceFeed) return null;
    try {
      const answer = await this.configuredPriceFeed({ league, category:category.id, forceRefresh:options.forceRefresh===true });
      if (!answer || !Array.isArray(answer.rates) || answer.rates.length>5000) return null;
      const native = ['exalted','divine'].includes(answer.pricePrimaryCurrency) ? answer.pricePrimaryCurrency : null;
      const divineRate = Number.isFinite(answer.divineExaltedRate) && answer.divineExaltedRate>0 ? answer.divineExaltedRate : null;
      const exact = answer.exaltedConversionVerified === true && (native === 'exalted' || native === 'divine' && divineRate !== null);
      const rates = answer.rates.filter(row => row && typeof row.name==='string' && row.name.length<=120 &&
        Number.isFinite(row.primaryValue) && row.primaryValue>0).map(row => {
        const quote = exact ? row.primaryValue * (native==='exalted' ? 1 : divineRate) : null;
        return { id:String(row.id||'').slice(0,100), name:row.name, baseType:String(row.baseType||'').slice(0,120),
          variant:String(row.variant||'').slice(0,120), detailsId:String(row.detailsId||'').slice(0,140),
          rarity:row.rarity, listingCount:Number.isFinite(row.listingCount)?row.listingCount:null,
           volume:Number.isFinite(row.volume)?row.volume:null,
           ...(category.id.startsWith('Unique') && {
             stats: ceilingNumbers(row.stats),
             item: ceilingItem(row.item),
           }),
          primaryValue:row.primaryValue, primaryCurrency:native, exactNativeValue:row.primaryValue, nativeCurrency:native, currency:native,
          originalCurrency:native, originalValue:row.primaryValue,
          exaltedValue:quote, exactExaltedValue:quote, exaltedConversionVerified:exact,
          divineValue:native==='divine'?row.primaryValue:(quote!==null && divineRate?quote/divineRate:null) };
      });
      return { ...base, rates, totalItems:rates.length, pricePrimaryCurrency:native,
        divineExaltedRate:exact ? divineRate : null, exaltedConversionVerified:exact, source:'Configured price feed' };
    } catch {
      return { ...base, unavailable:true, source:'Configured price feed', error:'The configured price feed did not answer.' };
    }
  }

  getCraftingRates(league = 'Conquerors of Wraeclast', options = {}) {
    return this.getOfficialExchangeHistory.getCraftingRates(league, options);
  }

  async getCategory(league = 'Conquerors of Wraeclast', type = 'Currency', options = {}) {
    const category = NINJA_CATEGORIES.find(row => row.id.toLowerCase() === String(type || 'Currency').toLowerCase()) || NINJA_CATEGORIES[0];
    const base = { league, category:category.id, categoryLabel:category.label, categoryGroup:category.group,
      categorySlug:category.slug, view:category.view, browseUrl:'https://www.pathofexile.com/trade2/search/poe2/' + encodeURIComponent(league),
      rates:[], totalItems:0, divineExaltedRate:null, exaltedConversionVerified:false };
    const configured = await this._configuredCategory(category,league,base,options);
    if(configured) {
      if (!configured.unavailable) this._updateUniqueCeilingIndex(league, category.id, configured.rates);
      return configured;
    }
    if(category.view !== 'exchange') return { ...base, unavailable:true, source:'manual-trade-site',
      error:'This item is not listed on the Currency Exchange. Open the official trade site to check prices.' };
    try {
      const result=await this.getOfficialExchangeHistory(league,options);
      const rates=result.rates.filter(row=>officialCategories(row).includes(category.id));
      return { ...base, ...result, rates, totalItems:rates.length, schemaVersion:CACHE_SCHEMA_VERSION,
        source:'GGG Currency Exchange History', pricePrimaryCurrency:result.rates.length?'exalted':null, exaltedConversionVerified:result.rates.length>0,
        updatedAt:new Date((result.hour+3600)*1000).toISOString(), historyHour:result.hour };
    } catch {
      return { ...base, unavailable:true, verified:false, source:'offline-fallback',
        error:'Finished exchange prices are not available right now. Try again later or check the official trade site.' };
    }
  }

  async getRates(league = 'Conquerors of Wraeclast', options = {}) {
    const res = await this.getCategory(league, 'Currency', options);
    return {
      ...res,
      rates: (res.rates || []).slice(0, 20),
    };
  }

  _searchIndexCachePath(league) {
    const safeLg = String(league || 'Conquerors of Wraeclast').replace(/[^a-zA-Z0-9_-]/g, '_');
    return path.join(this.cacheDir, `ninja_v3_searchindex_${safeLg}.json`);
  }

  async getSearchIndex(league = 'Conquerors of Wraeclast', options = {}) {
    const row=await this.getCategory(league,'Currency',options);
    if(row.unavailable) return null;
    if(this.configuredPriceFeed) return { Currency:row.rates };
    const result = await this.getOfficialExchangeHistory(league);
    const index = { Currency:row.rates };
    for (const rate of result.rates) {
      for (const category of officialCategories(rate)) {
        if (category === 'Currency') continue;
        (index[category] ||= []).push(rate);
      }
    }
    return index;
  }

  /** Searches one finished exchange hour, or a deliberately configured price feed. */
  async searchAll(league = 'Conquerors of Wraeclast', query = '', { limit = 100, forceRefresh = false } = {}) {
    const normalize = value => String(value || '').trim().toLowerCase().replace(/['‘’]/g,'');
    const q = normalize(query);
    if (!q) {
      return { league, query: '', totalMatches: 0, matchedCategories: 0, divineExaltedRate: null, rates: [] };
    }
    const tokens = q.split(/\s+/).filter(Boolean);
    const matchesQuery = hay => { const text=normalize(hay); return tokens.every(tok=>text.includes(tok)); };
    if (!this.configuredPriceFeed) {
      try {
        const val=await this.getOfficialExchangeHistory(league,{forceRefresh});
        const result=val.rates.map(row=>{
          const category=officialCategories(row)[0] || 'Currency';
          const meta=NINJA_CATEGORIES.find(x=>x.id===category);
          return {...row,category,categoryLabel:meta?.label||category,categoryIcon:meta?.icon||''};
        }).filter(row=>matchesQuery(row.name+' '+row.categoryLabel))
          .sort((a,b)=>Number(normalize(b.name)===q)-Number(normalize(a.name)===q)||b.exaltedValue-a.exaltedValue||a.name.localeCompare(b.name));
        return {league,query:String(query).trim(),rates:result.slice(0,Math.max(10,Math.min(200,Number(limit)||100))),
          totalMatches:result.length,matchedCategories:new Set(result.map(row=>row.category)).size,
          divineExaltedRate:val.divineExaltedRate,possiblyTruncated:val.possiblyTruncated,historyHour:val.hour,cached:val.cached};
      } catch {
        return {league,query:String(query).trim(),rates:[],totalMatches:0,matchedCategories:0,divineExaltedRate:null,unavailable:true};
      }
    }

    // In this path Currency is the lookup index. Hold onto its verified rate and
    // quote rows so searching hardware does not need a second price request.
    const currencyPage = await this.getCategory(league, 'Currency', { forceRefresh }).catch(() => null);
    const indexItems = currencyPage && !currencyPage.unavailable ? { Currency: currencyPage.rates } : null;

    const catMap = new Map(NINJA_CATEGORIES.map((c) => [c.id, c]));
    const matchedCatIds = new Set();

    if (indexItems) {
      for (const [catId, list] of Object.entries(indexItems)) {
        if (!catMap.has(catId) || !Array.isArray(list)) continue;
        const catMeta = catMap.get(catId);
        // Match category name too (e.g. typing "verisium", "catalyst", "omen", "tablet")!
        if (matchesQuery(`${catMeta.label} ${catMeta.id} ${catMeta.slug}`.toLowerCase())) {
          matchedCatIds.add(catId);
          continue;
        }
        for (const it of list) {
          const nm = String(it?.name || '').toLowerCase();
          if (nm && matchesQuery(nm)) {
            matchedCatIds.add(catId);
            break;
          }
        }
      }
      if (q.length >= 3) {
        // Only an explicitly configured price source may quote equipment.
        for (const c of NINJA_CATEGORIES) if(c.view!=='exchange') matchedCatIds.add(c.id);
      }
    } else if (q.length >= 3) {
      // The index can be down while exact equipment quotes are still available.
      for (const c of NINJA_CATEGORIES) if (c.view !== 'exchange') matchedCatIds.add(c.id);
    }

    const catResults = await Promise.all(
      Array.from(matchedCatIds).map((cid) => cid === 'Currency' ? currencyPage : this.getCategory(league, cid, { forceRefresh }).catch(() => null))
    );

    const verifiedRate = page => !page?.unavailable && page?.exaltedConversionVerified === true &&
      Number.isFinite(page.divineExaltedRate) && page.divineExaltedRate > 0 ? page.divineExaltedRate : null;
    let divineRate = verifiedRate(currencyPage);
    const hits = [];
    for (const data of catResults) {
      if (!data || !Array.isArray(data.rates)) continue;
      if (divineRate === null) divineRate = verifiedRate(data);
      const catMeta = catMap.get(data.category);
      const catLabel = catMeta?.label || data.categoryLabel || data.category;
      const catMatchesAll = matchesQuery(`${catLabel} ${data.category} ${catMeta?.slug || ''}`.toLowerCase());
      for (const r of data.rates) {
        const hay = `${r.name || ''} ${r.baseType || ''} ${r.variant || ''} ${catLabel}`.toLowerCase();
        if (!catMatchesAll && !matchesQuery(hay)) continue;
        const nmLower = normalize(r.name);
        const rank = nmLower === q ? 0 : nmLower.startsWith(q) ? 1 : nmLower.includes(q) ? 2 : 3;
        hits.push({
          ...r,
          category: data.category,
          categoryLabel: catLabel,
          categoryIcon: catMeta?.icon || '',
          _rank: rank,
        });
      }
    }

    hits.sort((a, b) => a._rank - b._rank || (b.exaltedValue || 0) - (a.exaltedValue || 0));
    const trimmed = hits.slice(0, Math.max(10, Math.min(200, Number(limit) || 100))).map(({ _rank, ...rest }) => rest);

    return {
      league,
      query: String(query || '').trim(),
      totalMatches: hits.length,
      matchedCategories: new Set(hits.map((hit) => hit.category)).size,
      divineExaltedRate: divineRate || null,
      ...(!indexItems || catResults.some((data) => !data || data.unavailable) ? { unavailable: true } : {}),
      rates: trimmed,
    };
  }

  /** The matching quote, null when no exchange or configured quote matches, or `{ unavailable: true }` when it could not be asked. */
  async lookupItem(league = 'Conquerors of Wraeclast', itemName = '', itemClass = '', gemLevel = null, rarity = '', baseType = '', variantOrOptions = null) {
    const cleanName = String(itemName || '').trim();
    if (!cleanName) return null;
    const candidates = guessNinjaCategories(cleanName, itemClass, rarity);
    // Exchange names do not always identify their category. Consult the same index as Economy on a miss.
    const exchange = !equipmentCategory(itemClass) && !/^unique$/i.test(rarity) &&
      !/waystone|charm|flask|jewel|tablet/i.test(itemClass) && !candidates.includes('PrecursorTablets') &&
      (!itemClass || /currency|fragment|stackable|reliquary|crest|forgemark|bloodmark|verisium|alloy|socketable|ore\b/i.test(itemClass) ||
        /\b(?:shard|crest|ore|forgemark|iron)$|reliquary key:/i.test(cleanName));
    if (!candidates.length && !exchange) return null;

    const rawBase = String(baseType || '').trim().toLowerCase();
    const cleanBase = rawBase && rawBase !== cleanName.toLowerCase() ? rawBase : '';
    const normalizeBaseForNinja = (b) => String(b || '')
      .trim()
      .replace(/^superior\s+/i, '')
      .replace(/\b(?:reliquary|foil)\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
    const normQueryBase = cleanBase ? normalizeBaseForNinja(cleanBase) : '';
    const specialVariantRe = /\b(?:runemastered|runeforged|cultivated|reliquary|foil|replica)\b/i;
    const foilVariantRe = /\b(?:reliquary|foil)\b/i;
    const nonFoilSpecialRe = /\b(?:runemastered|runeforged|cultivated|replica)\b/i;
    // The id starts with the item's name, which does not tell its version: "Wandering Reliquary" is an ordinary unique.
    const slugOf = (name) => String(name || '').toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-');
    const versionText = (it) => `${it?.baseType || ''} ${it?.variant || ''} ${String(it?.detailsId || '').replace(slugOf(it?.name), '')}`;
    const isSpecialRow = (it) => specialVariantRe.test(versionText(it));
    const isFoilRow = (it) => foilVariantRe.test(versionText(it));
    const isNonFoilSpecialRow = (it) => nonFoilSpecialRe.test(versionText(it));
    const explicitVariantText = typeof variantOrOptions === 'string'
      ? variantOrOptions
      : (variantOrOptions && typeof variantOrOptions === 'object' ? String(variantOrOptions.variant || '') : '');
    const explicitFoilFlag = variantOrOptions === true ||
      Boolean(variantOrOptions && typeof variantOrOptions === 'object' && variantOrOptions.isFoil === true) ||
      Boolean(explicitVariantText && foilVariantRe.test(explicitVariantText));
    const explicitNonFoilSpecial = Boolean(explicitVariantText && nonFoilSpecialRe.test(explicitVariantText));
    const wantsFoilBase = Boolean(explicitFoilFlag || (cleanBase && foilVariantRe.test(cleanBase)));
    const wantsNonFoilSpecial = Boolean(explicitNonFoilSpecial || (cleanBase && nonFoilSpecialRe.test(cleanBase)));
    const wantsSpecialBase = Boolean(wantsFoilBase || wantsNonFoilSpecial || (cleanBase && specialVariantRe.test(cleanBase)));

    const targets = [cleanName.toLowerCase()];
    if (gemLevel && /uncut/i.test(cleanName) && !/\(level/i.test(cleanName)) {
      targets.unshift(`${cleanName.toLowerCase()} (level ${gemLevel})`);
    }

    if (!this.configuredPriceFeed && (exchange || candidates.some(id=>NINJA_CATEGORIES.find(c=>c.id===id)?.view==='exchange'))
        && !wantsSpecialBase && !/^Unique$/i.test(rarity) && !equipmentCategory(itemClass) && !/waystone|tablet|charm|flask|jewel/i.test(itemClass)) {
      try {
        const history=await this.getOfficialExchangeHistory(league);
        const normalized = value => String(value||'').toLowerCase().replace(/['’]/g,'').replace(/[^a-z0-9]+/g,' ').trim();
        const matches = targets.map(normalized);
        const row=history.rates.find(rate=>matches.includes(normalized(rate.name))||matches.includes(normalized(rate.id)));
        if (!row) return history.possiblyTruncated ? {unavailable:true,possiblyTruncated:true} : null;
        const category=officialCategories(row)[0] || guessNinjaCategories(row.name,itemClass,rarity)[0] || 'Currency';
        return {...row,league,category,categoryLabel:NINJA_CATEGORIES.find(c=>c.id===category)?.label||category,
          divineExaltedRate:history.divineExaltedRate,pricePrimaryCurrency:'exalted',exaltedConversionVerified:true,
          source:'GGG Currency Exchange History',historyHour:history.hour,cached:history.cached,possiblyTruncated:history.possiblyTruncated};
      } catch { return {unavailable:true}; }
    }
    let unavailable = false;
    if (exchange) candidates.push(null);
    for (const catId of candidates) {
      if (catId === null) {
        const index = await this.getSearchIndex(league).catch(() => null);
        if (!index) unavailable = true;
        for (const { id, view } of NINJA_CATEGORIES) {
          if (view === 'exchange' && !candidates.includes(id) && Array.isArray(index?.[id]) && index[id].some((it) => targets.includes(String(it?.name || '').toLowerCase()))) candidates.push(id);
        }
        continue;
      }
      const catData = await this.getCategory(league, catId);
      if (catData?.unavailable) unavailable = true;
      const list = catData?.rates || [];
      const isUniqueCategory = /^Unique/i.test(catId) || /^unique$/i.test(String(rarity || '').trim());
      if (catId === 'PrecursorTablets' && /^(normal|magic|rare)$/i.test(rarity)) {
        const name = (rawBase || cleanName.toLowerCase()).replace(/^superior /, '');
        // Resolve specialized bases even when the feed has no listing of that kind.
        const specialized = (name + ' ' + cleanName.toLowerCase()).match(/\b(?:abyss|breach|delirium|expedition|irradiated|ritual|overseer|visceral|corrupted) precursor tablet\b/)?.[0];
        const names = list.map((it) => String(it.name || '').toLowerCase())
          .filter((base) => base && (' ' + name + ' ').includes(' ' + base + ' '));
        const wanted = /^magic$/i.test(rarity) ? specialized || names.sort((a, b) => b.length - a.length)[0] : name;
        const tablet = list.find((it) => {
          const base = String(it.name || '').toLowerCase();
          const tag = String(['normal', 'magic', 'rare'][it.rarity] || it.rarity || it.variant || it.detailsId || it.id || '').toLowerCase();
          return base && base === wanted && tag.split(/[^a-z]+/).includes(rarity.toLowerCase());
        });
        if (tablet) return { ...tablet, category: catId, categoryLabel: catData.categoryLabel, tabletRarity: rarity, divineExaltedRate: catData.divineExaltedRate, league, source: catData.source };
        continue;
      }
      for (const target of targets) {
        const voices = target === 'voices';
        const matches = list.filter((it) => {
          if (String(it.name || '').toLowerCase() !== target) return false;
          if (!voices) return true;
          const count = String(it.variant || '').match(/\b(\d+)\s+Sinister (?:Jewel )?Sockets?\b/i)?.[1];
          return count && count === String(variantOrOptions?.sinisterSockets);
        });
        if (!matches.length) continue;
        let hit = null;
        if (!isUniqueCategory && !wantsSpecialBase && matches.length === 1) {
          hit = matches[0];
        } else if (cleanBase) {
          const exactMatches = matches.filter((it) => {
            const rowRaw = String(it.baseType || '').trim().toLowerCase();
            if (!rowRaw) return false;
            return rowRaw === cleanBase || (normQueryBase && normalizeBaseForNinja(rowRaw) === normQueryBase);
          });
          if (voices && exactMatches.length) {
            hit = exactMatches.find(it => isFoilRow(it) === wantsFoilBase && isNonFoilSpecialRow(it) === wantsNonFoilSpecial);
            if (!hit && !wantsSpecialBase) {
              const ordinary = matches.filter(it => !String(it.baseType || '').trim() && !isSpecialRow(it));
              if (ordinary.length === 1) hit = ordinary[0];
            }
          } else if (exactMatches.length) {
            const scoped = wantsSpecialBase
              ? (wantsFoilBase
                  ? exactMatches.filter((it) => isFoilRow(it) && (wantsNonFoilSpecial ? isNonFoilSpecialRow(it) : !isNonFoilSpecialRow(it)))
                  : exactMatches.filter((it) => !isFoilRow(it) && isNonFoilSpecialRow(it)))
              : exactMatches.filter((it) => !isSpecialRow(it));
            const hasNamedVariantsOrSpecials = exactMatches.some((it) => Boolean(String(it.variant || '').trim()) || isSpecialRow(it));
            if (wantsSpecialBase) {
              if (scoped.length === 1) hit = scoped[0];
              else if (scoped.length > 1) {
                const plain = scoped.filter((it) => !String(it.variant || '').trim());
                if (plain.length === 1) hit = plain[0];
              }
            } else if (scoped.length === 1 && (!hasNamedVariantsOrSpecials || !String(scoped[0].variant || '').trim())) {
              hit = scoped[0];
            } else if (scoped.length > 1) {
              const plain = scoped.filter((it) => !String(it.variant || '').trim());
              if (plain.length === 1) hit = plain[0];
            }
          } else if (!wantsSpecialBase) {
            // Allow poe.ninja rows that omit baseType (or only carry a non-special variant) so ordinary Uniques don't lose pricing!
            const noBaseNonSpecial = matches.filter((it) => !String(it.baseType || '').trim() && !isSpecialRow(it));
            if (noBaseNonSpecial.length === 1) hit = noBaseNonSpecial[0];
            else if (noBaseNonSpecial.length > 1) {
              const plain = noBaseNonSpecial.filter((it) => !String(it.variant || '').trim());
              if (plain.length === 1) hit = plain[0];
            }
          }
        } else {
          // Name-only lookup: honor explicit Foil / special variant flags strictly; NEVER cross ordinary <-> special!
          const pool = wantsSpecialBase
            ? (wantsFoilBase
                ? matches.filter((it) => isFoilRow(it) && (wantsNonFoilSpecial ? isNonFoilSpecialRow(it) : !isNonFoilSpecialRow(it)))
                : matches.filter((it) => !isFoilRow(it) && isNonFoilSpecialRow(it)))
            : matches.filter((it) => !isSpecialRow(it));
          if (pool.length) {
            pool.sort((a, b) => Number(Boolean(a.variant)) - Number(Boolean(b.variant)) ||
              Number(b.volume || 0) - Number(a.volume || 0));
            hit = pool[0];
          }
        }
        if (hit) {
          const listingCount = Number.isFinite(hit.listingCount) ? hit.listingCount : (Number.isFinite(hit.volume) ? hit.volume : null);
          const opts = variantOrOptions && typeof variantOrOptions === 'object' ? variantOrOptions : {};
          let uniqueTraits = null;
          if (isUniqueCategory) {
            const lowerHitName = String(hit.name || cleanName).toLowerCase();
            const isChoiceUnique = CHOICE_UNIQUE_NAMES.has(lowerHitName);
            const isWideRollUnique = lowerHitName === 'the adorned';
            const ignoredTraits = [];
            if (isChoiceUnique) ignoredTraits.push('Cheapest version (choice Unique — exact roll/notable changes price)');
            if (isWideRollUnique) ignoredTraits.push('Wide single-roll Unique — exact percentage matters');
            if (opts.corrupted) ignoredTraits.push(opts.twiceCorrupted ? 'Twice Corrupted' : 'Corrupted');
            if (opts.extraSocket) ignoredTraits.push('Extra socket');
            if (opts.anointed) ignoredTraits.push('Anointed');
            if (opts.cultivated) ignoredTraits.push('Cultivated');
            if (opts.isFoil || wantsFoilBase) ignoredTraits.push('Foil');
            if (opts.unidentified) ignoredTraits.push('Unidentified (gamble)');
            uniqueTraits = {
              isChoiceUnique,
              isWideRollUnique,
              isThinSample: listingCount !== null && listingCount < 20,
              listingCount,
              ignoredTraits,
            };
          }
          return {
            ...hit,
            volume: listingCount,
            listingCount,
            ...(uniqueTraits ? { uniqueTraits } : {}),
            category: catData.category,
            categoryLabel: catData.categoryLabel,
            divineExaltedRate: catData.divineExaltedRate || null,
            exaltedConversionVerified: catData.exaltedConversionVerified,
            league,
            source: catData.source,
          };
        }
      }
    }
    return unavailable ? { unavailable: true, league } : null;
  }
}

module.exports = {
  CurrencyRatesClient,
  NINJA_CATEGORIES,
  NINJA_LEAGUES,
  guessNinjaCategories,
  roundPrice,
};

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { ensureDir, atomicWriteJson } = require('./config');

const POE_NINJA_EXCHANGE = 'https://poe.ninja/poe2/api/economy/exchange/current/overview';
const POE_NINJA_STASH = 'https://poe.ninja/poe2/api/economy/stash/current/item/overview';
const POE_NINJA_SEARCH = 'https://poe.ninja/poe2/api/economy/exchange/current/search';
const { version } = require('../package.json');
const USER_AGENT = `poe2-companion/${version} (contact: https://github.com/mistapitts/poe2-companion-public)`;
const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes

function readCache(filePath) {
  try { return JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch { return null; }
}

function categoryUrl(league, category) {
  const endpoint = category.view === 'stash' ? POE_NINJA_STASH : POE_NINJA_EXCHANGE;
  return `${endpoint}?league=${encodeURIComponent(league)}&type=${encodeURIComponent(category.id)}`;
}

function requestHeaders(etag) {
  return {
    'User-Agent': USER_AGENT,
    Accept: 'application/json',
    ...(typeof etag === 'string' && etag ? { 'If-None-Match': etag } : {}),
  };
}

function refreshCacheTimestamp(filePath, cached, response) {
  const current = readCache(filePath);
  // The validator belongs to the exact request URL and payload generation.
  // Preserve a newer 200 response even when the older 304 arrives afterwards.
  if (current?.url !== cached.url) return cached;
  if (current.generation !== cached.generation || current.etag !== cached.etag) return current;
  const refreshed = { ...current, savedAt: Date.now(), etag: response.headers?.get?.('etag') || cached.etag };
  atomicWriteJson(filePath, refreshed);
  return refreshed;
}

// PoE 2 economy overview categories from poe.ninja (General Exchange + Equipment Uniques + Atlas Tablets)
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
  return String(league || 'conquerorsofwraeclast')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

function roundPrice(val) {
  if (!Number.isFinite(val) || val <= 0) return 0;
  if (val >= 100) return Number(val.toFixed(0));
  if (val >= 10) return Number(val.toFixed(1));
  if (val >= 0.05) return Number(val.toFixed(2));
  return Number(val.toPrecision(3));
}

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
    if (r === 'unique') add('UniqueTablets');
    add('PrecursorTablets');
    if (r !== 'unique') add('UniqueTablets');
    return out;
  }

  // Unique equippable gear, flasks, charms, jewels & relics
  if (r === 'unique') {
    if (/bow|crossbow|wand|staff|quarterstaff|mace|sceptre|spear|flail|sword|axe|dagger|claw|talon/i.test(c)) {
      add('UniqueWeapons');
      return out;
    }
    if (/helmet|body armour|gloves|boots|shield|focus|buckler|quiver/i.test(c)) {
      add('UniqueArmours');
      return out;
    }
    if (/ring|amulet|belt/i.test(c)) {
      add('UniqueAccessories');
      return out;
    }
    if (/flask/i.test(c)) { add('UniqueFlasks'); return out; }
    if (/charm/i.test(c)) { add('UniqueCharms'); return out; }
    if (/jewel/i.test(c)) { add('UniqueJewels'); return out; }
    if (/relic/i.test(c)) { add('UniqueSanctumRelics'); return out; }
  }

  // Skip rolled non-unique equippable gear & waystones (not on poe.ninja PoE2 exchange/stash tables)
  if (
    /waystone|bow|crossbow|wand|staff|quarterstaff|mace|sceptre|spear|flail|sword|axe|dagger|claw|quiver|shield|focus|buckler|helmet|body armour|gloves|boots|belt|ring|amulet|charm|flask|jewel/i.test(c) &&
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
  if (/collarbone|abyss|gaze|bone/i.test(n)) add('Abyss');
  if (/support gem/i.test(c) && !/uncut/i.test(n)) add('LineageSupportGems');
  if (/fragment|audience with the king|fate|pinnacle|crisis|key|inscribed|barya|invitation/i.test(n) || /fragment|pinnacle/i.test(c)) add('Fragments');
  if (/orb|mirror|prism|bauble|scroll|scrap|whetstone|etcher|shard|currency|infuser/i.test(n) || /currency/i.test(c)) add('Currency');

  if (out.length === 0 && /socketable/i.test(c)) {
    add('Runes');
    add('SoulCores');
    add('Idols');
  }
  return out;
}

class CurrencyRatesClient {
  constructor(cacheDir, { fetchImpl = fetch } = {}) {
    this.fetchImpl = fetchImpl;
    this.cacheDir = path.resolve(cacheDir);
    ensureDir(this.cacheDir);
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

  async _getDivineExaltedRate(league) {
    const p = this._cachePath(league, 'Currency');
    const url = categoryUrl(league, { id: 'Currency', view: 'exchange' });
    const cached = readCache(p);
    if (
      cached?.url === url &&
      Number(cached.data?.schemaVersion || 0) >= 2 &&
      cached.data?.exaltedConversionVerified === true &&
      Number(cached.data?.divineExaltedRate || 0) > 0
    ) {
      return Number(cached.data.divineExaltedRate);
    }
    return null;
  }

  async getCategory(league = 'Conquerors of Wraeclast', type = 'Currency', { forceRefresh = false, requireConversionEvidence = false } = {}) {
    const cat = NINJA_CATEGORIES.find((c) => c.id.toLowerCase() === String(type || 'Currency').toLowerCase()) || NINJA_CATEGORIES[0];
    const p = this._cachePath(league, cat.id);
    const url = categoryUrl(league, cat);

    const record = readCache(p);
    // Schema v2 requires explicit conversion verification metadata on EVERY cached payload
    // so pre-RC12 / RC10 caches can NEVER silently display an unverified Divine quote as Exalted!
    const hasSchemaV2 = Boolean(
      record?.url === url &&
      Number(record?.data?.schemaVersion || 0) >= 2 &&
      typeof record?.data?.exaltedConversionVerified === 'boolean'
    );
    const cached = hasSchemaV2 && (!requireConversionEvidence || typeof record.data?.exaltedConversionVerified === 'boolean') ? record : null;
    if (!forceRefresh && cached?.data && Date.now() - (cached.savedAt || 0) < CACHE_TTL_MS) {
      return { ...cached.data, cached: true };
    }

    try {
      const etag = typeof cached?.etag === 'string' && cached.data ? cached.etag : null;
      const res = await this.fetchImpl(url, {
        headers: requestHeaders(etag),
      });
      if (res.status === 304 && etag) {
        return { ...refreshCacheTimestamp(p, cached, res).data, cached: true };
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();

      const itemMeta = new Map();
      for (const it of [...(json?.core?.items || []), ...(json?.items || [])]) {
        if (it?.id) itemMeta.set(it.id, it);
      }

      const lSlug = leagueToSlug(league);
      const primaryUnit = String(json?.core?.primary || 'exalted').toLowerCase();
      const coreRates = json?.core?.rates || {};
      // Auto-pricing can decline a quote when this response does not establish
      // its conversion to Exalted Orbs. Keep the legacy display fallback.
      const pricePrimaryCurrency = typeof json?.core?.primary === 'string' ? json.core.primary.trim().toLowerCase() || null : null;
      const directExaltedRate = Number(coreRates.exalted);

      // poe.ninja flips core.primary between "exalted" (early league) and "divine" (mid/late league)!
      let primaryToExalted = 1;
      let divineInEx = null;
      if (primaryUnit === 'divine') {
        divineInEx = Number(coreRates.exalted) > 0 ? roundPrice(Number(coreRates.exalted)) : null;
        if (!divineInEx && cat.id !== 'Currency') {
          divineInEx = await this._getDivineExaltedRate(league);
        }
        primaryToExalted = divineInEx && divineInEx > 0 ? divineInEx : 1;
      } else if (primaryUnit === 'chaos') {
        const chaosToEx = Number(coreRates.exalted) > 0 ? Number(coreRates.exalted) : 1;
        primaryToExalted = chaosToEx;
        divineInEx = Number(coreRates.divine) > 0 ? roundPrice(chaosToEx / Number(coreRates.divine)) : null;
      } else {
        primaryToExalted = 1;
        divineInEx = Number(coreRates.divine) > 0 ? roundPrice(1 / Number(coreRates.divine)) : null;
      }
      const exaltedConversionVerified = primaryUnit === 'exalted' && pricePrimaryCurrency === 'exalted' ||
        primaryUnit === 'divine' && pricePrimaryCurrency === 'divine' && roundPrice(directExaltedRate) > 0 && primaryToExalted === roundPrice(directExaltedRate) ||
        primaryUnit === 'chaos' && pricePrimaryCurrency === 'chaos' && Number.isFinite(directExaltedRate) && directExaltedRate > 0 && primaryToExalted === directExaltedRate;

      const rawItems = [];
      const byLower = new Map();

      if (cat.view === 'stash') {
        // Stash overview items (Unique Weapons/Armours/Accessories/Flasks/Charms/Jewels/Relics & Precursor/Unique Tablets)
        for (const line of json?.lines || []) {
          const name = String(line?.name || '').trim();
          const valPrimary = Number(line?.primaryValue || 0);
          if (!name || valPrimary <= 0) continue;
          const origPrimaryVal = roundPrice(valPrimary);
          const origPrimaryCur = pricePrimaryCurrency || primaryUnit;
          const exVal = exaltedConversionVerified ? roundPrice(valPrimary * primaryToExalted) : null;
          const baseType = line?.baseType && line.baseType !== name ? String(line.baseType).trim() : '';
          const variant = line?.variant ? String(line.variant).trim() : '';
          const subLabel = [baseType, variant].filter(Boolean).join(' · ');
          const detailsId = line?.detailsId || null;
          const entry = {
            id: String(line.id || detailsId || name),
            name,
            baseType: baseType || null,
            variant: variant || null,
            subLabel: subLabel || null,
            exaltedValue: exVal,
            primaryValue: origPrimaryVal,
            primaryCurrency: origPrimaryCur,
            originalValue: origPrimaryVal,
            originalCurrency: origPrimaryCur,
            exaltedConversionVerified,
            ...(origPrimaryCur === 'divine' ? { divineValue: origPrimaryVal } : {}),
            changePct: line?.sparkLine?.totalChange ?? line?.sparkline?.totalChange ?? null,
            volume: line?.listingCount ? Number(line.listingCount) : null,
            icon: line?.icon || null,
            detailsId,
            ninjaUrl: detailsId
              ? `https://poe.ninja/poe2/economy/${lSlug}/${cat.slug}/${detailsId}`
              : `https://poe.ninja/poe2/economy/${lSlug}/${cat.slug}`,
          };
          rawItems.push(entry);
          const key = name.toLowerCase();
          if (!byLower.has(key)) byLower.set(key, entry);
        }
      } else {
        // Exchange overview items (Currency, Fragments, Runes, Catalysts, Verisium, Forgemarks, etc.)
        for (const line of json?.lines || []) {
          const meta = itemMeta.get(line.id);
          const name = meta?.name || line.id;
          const valPrimary = Number(line.primaryValue || 0);
          if (!name || valPrimary <= 0) continue;
          const origPrimaryVal = roundPrice(valPrimary);
          const origPrimaryCur = pricePrimaryCurrency || primaryUnit;
          const exVal = exaltedConversionVerified ? roundPrice(valPrimary * primaryToExalted) : null;
          const entry = {
            id: line.id,
            name,
            exaltedValue: exVal,
            primaryValue: origPrimaryVal,
            primaryCurrency: origPrimaryCur,
            originalValue: origPrimaryVal,
            originalCurrency: origPrimaryCur,
            exaltedConversionVerified,
            ...(origPrimaryCur === 'divine' ? { divineValue: origPrimaryVal } : {}),
            changePct: line?.sparkline?.totalChange ?? line?.sparkLine?.totalChange ?? null,
            volume: line?.volumePrimaryValue ? Math.round(line.volumePrimaryValue) : null,
            icon: meta?.image || null,
            detailsId: meta?.detailsId || null,
            ninjaUrl: meta?.detailsId
              ? `https://poe.ninja/poe2/economy/${lSlug}/${cat.slug}/${meta.detailsId}`
              : `https://poe.ninja/poe2/economy/${lSlug}/${cat.slug}`,
          };
          rawItems.push(entry);
          byLower.set(name.toLowerCase(), entry);
        }
      }

      // Ensure Divine Orb is present in Currency category even when core.primary is 'divine'
      if (cat.id === 'Currency' && !byLower.has('divine orb') && divineInEx && divineInEx > 0) {
        const divEntry = {
          id: 'divine',
          name: 'Divine Orb',
          exaltedValue: exaltedConversionVerified ? divineInEx : null,
          primaryValue: 1,
          primaryCurrency: 'divine',
          originalValue: 1,
          originalCurrency: 'divine',
          exaltedConversionVerified,
          divineValue: 1,
          changePct: null,
          volume: null,
          icon: itemMeta.get('divine')?.image || null,
          detailsId: 'divine-orb',
          ninjaUrl: `https://poe.ninja/poe2/economy/${lSlug}/currency/divine-orb`,
        };
        rawItems.push(divEntry);
        byLower.set('divine orb', divEntry);
      }

      if (!divineInEx) {
        divineInEx =
          byLower.get('divine orb')?.exaltedValue ||
          (cat.id !== 'Currency' ? await this._getDivineExaltedRate(league) : null);
      }

      let sorted = [...rawItems].sort((a, b) => Number(b.exaltedValue ?? b.primaryValue ?? 0) - Number(a.exaltedValue ?? a.primaryValue ?? 0));
      if (cat.id === 'Currency') {
        const pinned = [];
        for (const keyName of KEY_CURRENCIES) {
          const hit = byLower.get(keyName.toLowerCase());
          if (hit) pinned.push(hit);
        }
        const pinnedNames = new Set(pinned.map((x) => x.name.toLowerCase()));
        sorted = [...pinned, ...sorted.filter((x) => !pinnedNames.has(x.name.toLowerCase()))];
      }

      const enriched = sorted.map((item) => {
        if (item.exaltedValue !== null && Number.isFinite(item.exaltedValue) && divineInEx && divineInEx > 0 && item.exaltedValue >= divineInEx) {
          return { ...item, divineValue: roundPrice(item.exaltedValue / divineInEx) };
        }
        return item;
      });

      const payload = {
        schemaVersion: 2,
        league,
        category: cat.id,
        categoryLabel: cat.label,
        categoryGroup: cat.group || 'General',
        categorySlug: cat.slug,
        view: cat.view || 'exchange',
        browseUrl: `https://poe.ninja/poe2/economy/${lSlug}/${cat.slug}`,
        source: 'poe.ninja (PoE2)',
        updatedAt: new Date().toISOString(),
        pricePrimaryCurrency,
        exaltedConversionVerified,
        divineExaltedRate: divineInEx,
        totalItems: enriched.length,
        rates: enriched,
      };
      if (enriched.length) {
        atomicWriteJson(p, { savedAt: Date.now(), url, generation: randomUUID(), etag: res.headers?.get?.('etag') || null, data: payload });
      }
      return { ...payload, cached: false };
    } catch (err) {
      return {
        league,
        category: cat.id,
        categoryLabel: cat.label,
        categoryGroup: cat.group || 'General',
        categorySlug: cat.slug,
        view: cat.view || 'exchange',
        browseUrl: `https://poe.ninja/poe2/economy/${leagueToSlug(league)}/${cat.slug}`,
        source: 'offline-fallback',
        updatedAt: new Date().toISOString(),
        exaltedConversionVerified: false,
        verified: false,
        error: `Live poe.ninja API unavailable (${err.message}). Refresh when online.`,
        totalItems: 0,
        rates: [],
      };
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

  async getSearchIndex(league = 'Conquerors of Wraeclast', { forceRefresh = false } = {}) {
    const p = this._searchIndexCachePath(league);
    const url = `${POE_NINJA_SEARCH}?league=${encodeURIComponent(league)}`;
    const record = readCache(p);
    const cached = record?.url === url ? record : null;
    if (!forceRefresh && cached?.items && Date.now() - (cached.savedAt || 0) < CACHE_TTL_MS) {
      return cached.items;
    }
    const etag = typeof cached?.etag === 'string' && cached.items ? cached.etag : null;
    const res = await this.fetchImpl(url, {
      headers: requestHeaders(etag),
    });
    if (res.status === 304 && etag) {
      return refreshCacheTimestamp(p, cached, res).items;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const items = json?.items && typeof json.items === 'object' ? json.items : {};
    if (Object.keys(items).length) {
      atomicWriteJson(p, { savedAt: Date.now(), url, generation: randomUUID(), etag: res.headers?.get?.('etag') || null, items });
    }
    return items;
  }

  /**
   * Global search across ALL 24 poe.ninja PoE 2 categories at once!
   * Uses poe.ninja's 350ms global index to pinpoint matching categories, then fetches live prices
   * ONLY for the categories containing matches (usually 1–4 categories, cached 15 min).
   */
  async searchAll(league = 'Conquerors of Wraeclast', query = '', { limit = 100 } = {}) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) {
      return { league, query: '', totalMatches: 0, matchedCategories: 0, divineExaltedRate: null, rates: [] };
    }
    const tokens = q.split(/\s+/).filter(Boolean);
    const matchesQuery = (hay) => tokens.every((tok) => hay.includes(tok));

    let indexItems = null;
    try {
      indexItems = await this.getSearchIndex(league);
    } catch {
      indexItems = null;
    }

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
    } else {
      // Offline/fallback: search already-cached categories on disk
      for (const c of NINJA_CATEGORIES) {
        if (fs.existsSync(this._cachePath(league, c.id))) matchedCatIds.add(c.id);
      }
    }

    const catIdsToFetch = Array.from(matchedCatIds).slice(0, 12);
    const catResults = await Promise.all(
      catIdsToFetch.map((cid) => this.getCategory(league, cid).catch(() => null))
    );

    let divineRate = await this._getDivineExaltedRate(league);
    const hits = [];
    for (const data of catResults) {
      if (!data || !Array.isArray(data.rates)) continue;
      if (!divineRate && data.divineExaltedRate > 0) divineRate = data.divineExaltedRate;
      const catMeta = catMap.get(data.category);
      const catLabel = catMeta?.label || data.categoryLabel || data.category;
      const catMatchesAll = matchesQuery(`${catLabel} ${data.category} ${catMeta?.slug || ''}`.toLowerCase());
      for (const r of data.rates) {
        const hay = `${r.name || ''} ${r.baseType || ''} ${r.variant || ''} ${catLabel}`.toLowerCase();
        if (!catMatchesAll && !matchesQuery(hay)) continue;
        const nmLower = String(r.name || '').toLowerCase();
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
      matchedCategories: catIdsToFetch.length,
      divineExaltedRate: divineRate || null,
      rates: trimmed,
    };
  }

  async lookupItem(league = 'Conquerors of Wraeclast', itemName = '', itemClass = '', gemLevel = null, rarity = '', baseType = '', variantOrOptions = null) {
    const cleanName = String(itemName || '').trim();
    if (!cleanName) return null;
    const candidates = guessNinjaCategories(cleanName, itemClass, rarity);
    if (!candidates.length) return null;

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
    const specialVariantRe = /\b(?:runemastered|runeforged|foulborn|reliquary|foil|replica)\b/i;
    const foilVariantRe = /\b(?:reliquary|foil)\b/i;
    const nonFoilSpecialRe = /\b(?:runemastered|runeforged|foulborn|replica)\b/i;
    const isSpecialRow = (it) => specialVariantRe.test(`${it?.baseType || ''} ${it?.variant || ''} ${it?.detailsId || ''}`);
    const isFoilRow = (it) => foilVariantRe.test(`${it?.baseType || ''} ${it?.variant || ''} ${it?.detailsId || ''}`);
    const isNonFoilSpecialRow = (it) => nonFoilSpecialRe.test(`${it?.baseType || ''} ${it?.variant || ''} ${it?.detailsId || ''}`);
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
    if (gemLevel && /uncut/i.test(cleanName)) {
      targets.unshift(`${cleanName.toLowerCase()} (level ${gemLevel})`);
    }

    for (const catId of candidates) {
      const catData = await this.getCategory(league, catId);
      const list = catData?.rates || [];
      const isUniqueCategory = /^Unique/i.test(catId) || /^unique$/i.test(String(rarity || '').trim());
      for (const target of targets) {
        const matches = list.filter((it) => String(it.name || '').toLowerCase() === target);
        if (!matches.length) continue;
        let hit = null;
        if (cleanBase) {
          const exactMatches = matches.filter((it) => {
            const rowRaw = String(it.baseType || '').trim().toLowerCase();
            if (!rowRaw) return false;
            return rowRaw === cleanBase || (normQueryBase && normalizeBaseForNinja(rowRaw) === normQueryBase);
          });
          if (exactMatches.length) {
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
          return {
            ...hit,
            category: catData.category,
            categoryLabel: catData.categoryLabel,
            divineExaltedRate: catData.divineExaltedRate || null,
            league,
            source: catData.source,
          };
        }
      }
    }
    return null;
  }
}

module.exports = {
  CurrencyRatesClient,
  NINJA_CATEGORIES,
  NINJA_LEAGUES,
  guessNinjaCategories,
  roundPrice,
};

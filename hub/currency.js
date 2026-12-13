const fs = require('fs');
const path = require('path');
const { ensureDir, atomicWriteJson } = require('./config');

const POE_NINJA_POE2 = 'https://poe.ninja/poe2/api/economy/exchange/current/overview';
const USER_AGENT = 'poe2-companion/1.0 (poe2-overlay)';
const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes

const NINJA_CATEGORIES = [
  { id: 'Currency', label: 'Currency', slug: 'currency', icon: '🪙' },
  { id: 'Fragments', label: 'Fragments & Keys', slug: 'fragments', icon: '🗝️' },
  { id: 'LineageSupportGems', label: 'Lineage Supports', slug: 'lineage-support-gems', icon: '💎' },
  { id: 'Ritual', label: 'Ritual / Omens', slug: 'ritual', icon: '🕯️' },
  { id: 'Runes', label: 'Runes', slug: 'runes', icon: '🪨' },
  { id: 'SoulCores', label: 'Soul Cores', slug: 'soul-cores', icon: '🔮' },
  { id: 'Essences', label: 'Essences', slug: 'essences', icon: '✨' },
  { id: 'UncutGems', label: 'Uncut Gems', slug: 'uncut-gems', icon: '💠' },
  { id: 'Idols', label: 'Idols', slug: 'idols', icon: '🗿' },
  { id: 'Delirium', label: 'Delirium', slug: 'delirium', icon: '🌫️' },
  { id: 'Breach', label: 'Breach', slug: 'breach', icon: '🟣' },
  { id: 'Expedition', label: 'Expedition', slug: 'expedition', icon: '💣' },
  { id: 'Abyss', label: 'Abyss', slug: 'abyss', icon: '🕳️' },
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
  return Number(val.toFixed(2));
}

function guessNinjaCategories(itemName = '', itemClass = '') {
  const n = String(itemName || '').toLowerCase();
  const c = String(itemClass || '').toLowerCase();

  // Skip rolled equippable gear & waystones (not on poe.ninja PoE2 exchange API)
  if (
    /waystone|bow|crossbow|wand|staff|quarterstaff|mace|sceptre|spear|flail|sword|axe|dagger|claw|quiver|shield|focus|buckler|helmet|body armour|gloves|boots|belt|ring|amulet|charm|flask|jewel|tablet/i.test(c) &&
    !/currency|socketable|omen|essence|catalyst|fragment|idol|rune|soul core|uncut/i.test(c)
  ) {
    return [];
  }

  const out = [];
  const add = (id) => {
    if (!out.includes(id)) out.push(id);
  };

  if (/uncut\s+(skill|spirit|support)\s+gem/i.test(n) || /uncut/i.test(c)) add('UncutGems');
  if (/omen\s+of/i.test(n) || /omen/i.test(c)) add('Ritual');
  if (/\brune\b/i.test(n) || /\brune\b/i.test(c)) add('Runes');
  if (/soul core/i.test(n) || /soul core/i.test(c)) add('SoulCores');
  if (/essence of/i.test(n) || /essence/i.test(c)) add('Essences');
  if (/\bidol\b/i.test(n) || /\bidol\b/i.test(c)) add('Idols');
  if (/distilled|liquid\s+(greed|ire|paranoia|envy|disgust|despair|fear|suffering|isolation|guilt)|simulacrum/i.test(n)) add('Delirium');
  if (/catalyst|breachstone|breach splinter/i.test(n)) add('Breach');
  if (/artifact|exotic coinage|flux|logbook/i.test(n)) add('Expedition');
  if (/collarbone|abyss|gaze/i.test(n)) add('Abyss');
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
  constructor(cacheDir) {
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
    return path.join(this.cacheDir, `ninja_v2_${safeLg}_${safeType}.json`);
  }

  async _getDivineExaltedRate(league) {
    // Try reading cached Currency overview first to avoid extra requests
    const p = this._cachePath(league, 'Currency');
    if (fs.existsSync(p)) {
      try {
        const cached = JSON.parse(fs.readFileSync(p, 'utf8'));
        if (cached?.data?.divineExaltedRate > 0) return cached.data.divineExaltedRate;
      } catch {
        // ignore
      }
    }
    return null;
  }

  async getCategory(league = 'Conquerors of Wraeclast', type = 'Currency', { forceRefresh = false } = {}) {
    const cat = NINJA_CATEGORIES.find((c) => c.id.toLowerCase() === String(type || 'Currency').toLowerCase()) || NINJA_CATEGORIES[0];
    const p = this._cachePath(league, cat.id);

    if (!forceRefresh && fs.existsSync(p)) {
      try {
        const cached = JSON.parse(fs.readFileSync(p, 'utf8'));
        if (Date.now() - (cached.savedAt || 0) < CACHE_TTL_MS) {
          return { ...cached.data, cached: true };
        }
      } catch {
        // ignore bad cache
      }
    }

    try {
      const url = `${POE_NINJA_POE2}?league=${encodeURIComponent(league)}&type=${encodeURIComponent(cat.id)}`;
      const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();

      const itemMeta = new Map();
      for (const it of [...(json?.core?.items || []), ...(json?.items || [])]) {
        if (it?.id) itemMeta.set(it.id, it);
      }

      const lSlug = leagueToSlug(league);
      const primaryUnit = String(json?.core?.primary || 'exalted').toLowerCase();
      const coreRates = json?.core?.rates || {};

      // poe.ninja flips core.primary between "exalted" (early league) and "divine" (mid/late league)!
      // Compute the exact conversion multiplier from primaryValue -> Exalted Orbs AND exact Divine-in-Exalted rate.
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
        // primaryUnit === 'exalted'
        primaryToExalted = 1;
        divineInEx = Number(coreRates.divine) > 0 ? roundPrice(1 / Number(coreRates.divine)) : null;
      }

      const rawItems = [];
      const byLower = new Map();

      for (const line of json?.lines || []) {
        const meta = itemMeta.get(line.id);
        const name = meta?.name || line.id;
        const valPrimary = Number(line.primaryValue || 0);
        if (!name || valPrimary <= 0) continue;
        const exVal = roundPrice(valPrimary * primaryToExalted);
        const entry = {
          id: line.id,
          name,
          exaltedValue: exVal,
          changePct: line?.sparkline?.totalChange ?? null,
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

      // Ensure Divine Orb is present in Currency category even when core.primary is 'divine' (not listed in lines)
      if (cat.id === 'Currency' && !byLower.has('divine orb') && divineInEx && divineInEx > 0) {
        const divEntry = {
          id: 'divine',
          name: 'Divine Orb',
          exaltedValue: divineInEx,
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

      // Sort by exaltedValue descending; for Currency, pin KEY_CURRENCIES at top
      let sorted = [...rawItems].sort((a, b) => b.exaltedValue - a.exaltedValue);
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
        if (divineInEx && divineInEx > 0 && item.exaltedValue >= divineInEx) {
          return { ...item, divineValue: roundPrice(item.exaltedValue / divineInEx) };
        }
        return item;
      });

      const payload = {
        league,
        category: cat.id,
        categoryLabel: cat.label,
        categorySlug: cat.slug,
        browseUrl: `https://poe.ninja/poe2/economy/${lSlug}/${cat.slug}`,
        source: 'poe.ninja (PoE2)',
        updatedAt: new Date().toISOString(),
        divineExaltedRate: divineInEx,
        totalItems: enriched.length,
        rates: enriched,
      };
      if (enriched.length) {
        atomicWriteJson(p, { savedAt: Date.now(), data: payload });
      }
      return { ...payload, cached: false };
    } catch (err) {
      return {
        league,
        category: cat.id,
        categoryLabel: cat.label,
        categorySlug: cat.slug,
        browseUrl: `https://poe.ninja/poe2/economy/${leagueToSlug(league)}/${cat.slug}`,
        source: 'offline-fallback',
        updatedAt: new Date().toISOString(),
        error: `Live poe.ninja API unavailable (${err.message}). Refresh when online.`,
        totalItems: 0,
        rates: [],
      };
    }
  }

  async getRates(league = 'Conquerors of Wraeclast') {
    const res = await this.getCategory(league, 'Currency');
    return {
      ...res,
      rates: (res.rates || []).slice(0, 20),
    };
  }

  async lookupItem(league = 'Conquerors of Wraeclast', itemName = '', itemClass = '', gemLevel = null) {
    const cleanName = String(itemName || '').trim();
    if (!cleanName) return null;
    const candidates = guessNinjaCategories(cleanName, itemClass);
    if (!candidates.length) return null;

    const targets = [cleanName.toLowerCase()];
    if (gemLevel && /uncut/i.test(cleanName)) {
      targets.unshift(`${cleanName.toLowerCase()} (level ${gemLevel})`);
    }

    for (const catId of candidates) {
      const catData = await this.getCategory(league, catId);
      const list = catData?.rates || [];
      for (const target of targets) {
        const hit = list.find((it) => String(it.name || '').toLowerCase() === target);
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
};

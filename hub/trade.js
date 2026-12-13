const fs = require('fs');
const path = require('path');
const { ensureDir, atomicWriteJson } = require('./config');

const POE2_TRADE_API = 'https://www.pathofexile.com/api/trade2';
const POE2_TRADE_WEB = 'https://www.pathofexile.com/trade2/search/poe2';
const USER_AGENT = 'OAuth poe2-companion/0.1.0 (contact: local-squad-tool)';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

function normalizeKey(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/\((local|global)\)/g, '')
    .replace(/[+-]?#/g, '#')
    .replace(/[^a-z0-9#% ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatAge(isoString) {
  if (!isoString) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(isoString).getTime()) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

class Poe2TradeClient {
  constructor(cacheDir) {
    this.cacheDir = path.resolve(cacheDir);
    ensureDir(this.cacheDir);
    this.leaguesCache = null;
    this.statsIndex = null; // Map<normalizedTemplate, Array<{id, text, type}>>
    this.cooldownUntil = 0; // Shared rate-limit cooldown so callers fail fast instead of hammering GGG 429s!
  }

  _parseRetryAfterMs(headerVal) {
    if (!headerVal) return 0;
    const s = String(headerVal).trim();
    const secs = Number(s);
    if (Number.isFinite(secs) && secs >= 0) return Math.round(secs * 1000);
    const parsedDate = Date.parse(s);
    if (Number.isFinite(parsedDate)) return Math.max(0, parsedDate - Date.now());
    return 0;
  }

  async _fetchJson(url, options = {}) {
    if (Date.now() < this.cooldownUntil) {
      const remainSec = Math.max(1, Math.ceil((this.cooldownUntil - Date.now()) / 1000));
      const err = new Error(`PoE2 Trade API HTTP 429: rate limit cooldown active (${remainSec}s remaining)`);
      err.status = 429;
      err.retryAfterMs = this.cooldownUntil - Date.now();
      throw err;
    }

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const res = await fetch(url, {
        ...options,
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/json',
          ...(options.body ? { 'Content-Type': 'application/json' } : {}),
          ...(options.headers || {}),
        },
      });
      if (res.status === 429) {
        const retryMs = this._parseRetryAfterMs(res.headers.get('retry-after')) || 3000;
        const clampedCooldown = Math.max(1500, Math.min(120000, retryMs));
        this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + clampedCooldown);
        // Only auto-retry once if GGG asked for a short wait (<= 5s); never retry on long 60s+ rate-limit blocks!
        if (attempt === 0 && retryMs <= 5000) {
          await new Promise((r) => setTimeout(r, Math.max(1000, retryMs)));
          continue;
        }
        const err = new Error(`PoE2 Trade API HTTP 429: rate limited (retry after ${Math.ceil(clampedCooldown / 1000)}s)`);
        err.status = 429;
        err.retryAfterMs = clampedCooldown;
        throw err;
      }
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        const err = new Error(`PoE2 Trade API HTTP ${res.status}: ${txt.slice(0, 220)}`);
        err.status = res.status;
        throw err;
      }
      return res.json();
    }
    const err = new Error('PoE2 Trade API HTTP 429: rate limited');
    err.status = 429;
    throw err;
  }

  _readCache(name) {
    const p = path.join(this.cacheDir, `${name}.json`);
    if (!fs.existsSync(p)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (Date.now() - (parsed.savedAt || 0) < CACHE_TTL_MS) {
        return parsed.data;
      }
    } catch {
      return null;
    }
    return null;
  }

  _writeCache(name, data) {
    const p = path.join(this.cacheDir, `${name}.json`);
    atomicWriteJson(p, { savedAt: Date.now(), data });
  }

  async getLeagues() {
    if (this.leaguesCache) return this.leaguesCache;
    const cached = this._readCache('leagues');
    if (cached) {
      this.leaguesCache = cached;
      return cached;
    }
    try {
      const data = await this._fetchJson(`${POE2_TRADE_API}/data/leagues`);
      const leagues = (data?.result || []).map((l) => ({ id: l.id, text: l.text || l.id }));
      if (leagues.length) {
        this.leaguesCache = leagues;
        this._writeCache('leagues', leagues);
        return leagues;
      }
    } catch {
      // Offline / rate-limited fallback
    }
    return [
      { id: 'Standard', text: 'Standard' },
      { id: 'Hardcore', text: 'Hardcore' },
    ];
  }

  async _ensureStatsIndex() {
    if (this.statsIndex) return this.statsIndex;
    let rawGroups = this._readCache('stats');
    if (!rawGroups) {
      try {
        const data = await this._fetchJson(`${POE2_TRADE_API}/data/stats`);
        rawGroups = data?.result || [];
        if (rawGroups.length) this._writeCache('stats', rawGroups);
      } catch {
        rawGroups = [];
      }
    }

    const index = new Map();
    for (const group of rawGroups) {
      const groupType = group.id || 'explicit';
      for (const entry of group.entries || []) {
        const key = normalizeKey(entry.text);
        if (!key) continue;
        if (!index.has(key)) index.set(key, []);
        index.get(key).push({
          id: entry.id,
          text: entry.text,
          type: entry.type || groupType,
        });
      }
    }
    // Never poison the cache with an empty index on transient GGG outage!
    if (index.size > 0) {
      this.statsIndex = index;
    }
    return index;
  }

  async matchItemMods(parsedItem) {
    if (!parsedItem || !Array.isArray(parsedItem.mods)) return parsedItem;
    const index = await this._ensureStatsIndex();

    const matchedMods = parsedItem.mods.map((mod) => {
      const key = normalizeKey(mod.template);
      const candidates = index.get(key) || [];
      let chosen = null;

      if (candidates.length) {
        // Prefer exact mod type (implicit -> implicit, rune -> rune, explicit -> explicit)
        chosen =
          candidates.find((c) => c.type === mod.type) ||
          candidates.find((c) => c.type === 'explicit') ||
          candidates[0];
      }

      return {
        ...mod,
        tradeStatId: chosen ? chosen.id : null,
        tradeStatText: chosen ? chosen.text : null,
      };
    });

    return { ...parsedItem, mods: matchedMods };
  }

  buildTradeQuery({ parsedItem, selectedMods = [], options = {} }) {
    const query = {
      status: { option: options.onlineOnly === false ? 'any' : 'online' },
      stats: [{ type: 'and', filters: [] }],
      filters: {},
    };

    const rarity = (parsedItem.rarity || '').toLowerCase();
    if (rarity === 'unique' && parsedItem.name) {
      query.name = parsedItem.name;
      if (parsedItem.baseType) query.type = parsedItem.baseType;
    } else if (parsedItem.isWaystone) {
      if (options.matchBaseType !== false && parsedItem.baseType) {
        query.type = parsedItem.baseType;
      }
    } else if (rarity === 'currency' || rarity === 'gem' || rarity === 'divination card') {
      if (parsedItem.baseType) query.type = parsedItem.baseType;
    } else if (options.matchBaseType !== false && parsedItem.baseType) {
      query.type = parsedItem.baseType;
    }

    // Waystone / Map filters (Tier, Quantity, Rarity, Pack Size)
    if (parsedItem.isWaystone) {
      const mapFilters = {};
      const tierMin = options.minWaystoneTier ? Number(options.minWaystoneTier) : parsedItem.waystoneTier;
      if (tierMin && tierMin > 0) mapFilters.map_tier = { min: tierMin };
      if (options.minMapRarity && Number(options.minMapRarity) > 0) mapFilters.map_iir = { min: Number(options.minMapRarity) };
      if (options.minMapQuantity && Number(options.minMapQuantity) > 0) mapFilters.map_iiq = { min: Number(options.minMapQuantity) };
      if (options.minPackSize && Number(options.minPackSize) > 0) mapFilters.map_packsize = { min: Number(options.minPackSize) };
      if (Object.keys(mapFilters).length) {
        query.filters.map_filters = { filters: mapFilters };
      }
    }

    // Item level / Waystone tier / Corrupted filters
    const miscFilters = {};
    if (options.minIlvl && Number(options.minIlvl) > 0) {
      miscFilters.ilvl = { min: Number(options.minIlvl) };
    }
    if (options.corrupted === true || options.corrupted === false) {
      miscFilters.corrupted = { option: String(options.corrupted) };
    }
    if (parsedItem.gemLevel && options.minGemLevel) {
      miscFilters.gem_level = { min: Number(options.minGemLevel) };
    }
    if (Object.keys(miscFilters).length) {
      query.filters.misc_filters = { filters: miscFilters };
    }

    // Equipment DPS / Defence filters
    const equipFilters = {};
    if (options.minDps && Number(options.minDps) > 0) {
      equipFilters.dps = { min: Number(options.minDps) };
    }
    if (options.minPdps && Number(options.minPdps) > 0) {
      equipFilters.pdps = { min: Number(options.minPdps) };
    }
    if (options.minArmour && Number(options.minArmour) > 0) {
      equipFilters.ar = { min: Number(options.minArmour) };
    }
    if (options.minEvasion && Number(options.minEvasion) > 0) {
      equipFilters.ev = { min: Number(options.minEvasion) };
    }
    if (options.minEs && Number(options.minEs) > 0) {
      equipFilters.es = { min: Number(options.minEs) };
    }
    if (Object.keys(equipFilters).length) {
      query.filters.equipment_filters = { filters: equipFilters };
    }

    // Selected modifier filters
    for (const mod of selectedMods) {
      if (!mod.tradeStatId || mod.enabled === false) continue;
      const value = {};
      if (mod.min !== '' && mod.min !== null && mod.min !== undefined && !Number.isNaN(Number(mod.min))) {
        value.min = Number(mod.min);
      }
      if (mod.max !== '' && mod.max !== null && mod.max !== undefined && !Number.isNaN(Number(mod.max))) {
        value.max = Number(mod.max);
      }
      query.stats[0].filters.push({
        id: mod.tradeStatId,
        ...(Object.keys(value).length ? { value } : {}),
        disabled: false,
      });
    }

    return {
      query,
      sort: { price: 'asc' },
    };
  }

  async search({ league = 'Standard', parsedItem, selectedMods = [], options = {} }) {
    const payload = this.buildTradeQuery({ parsedItem, selectedMods, options });
    const searchUrl = `${POE2_TRADE_API}/search/${encodeURIComponent(league)}`;
    const searchRes = await this._fetchJson(searchUrl, {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    const queryId = searchRes.id;
    const total = searchRes.total || 0;
    const ids = (searchRes.result || []).slice(0, 10);
    const tradeUrl = `${POE2_TRADE_WEB}/${encodeURIComponent(league)}/${encodeURIComponent(queryId)}`;

    if (!ids.length) {
      return {
        league,
        queryId,
        total,
        tradeUrl,
        summary: null,
        listings: [],
      };
    }

    const fetchUrl = `${POE2_TRADE_API}/fetch/${ids.join(',')}?query=${encodeURIComponent(queryId)}`;
    const fetchRes = await this._fetchJson(fetchUrl);
    const listings = (fetchRes.result || []).map((entry) => {
      const price = entry?.listing?.price || null;
      return {
        id: entry.id,
        amount: price ? price.amount : null,
        currency: price ? price.currency : 'unpriced',
        priceType: price ? price.type : '',
        indexed: entry?.listing?.indexed || null,
        age: formatAge(entry?.listing?.indexed),
        seller: entry?.listing?.account?.lastCharacterName || entry?.listing?.account?.name || 'Unknown',
        whisper: entry?.listing?.whisper || '',
        ilvl: entry?.item?.ilvl || null,
        corrupted: Boolean(entry?.item?.corrupted),
        itemName: entry?.item?.name || entry?.item?.typeLine || '',
      };
    });

    // Summarize by most common currency in top results
    const priced = listings.filter((l) => typeof l.amount === 'number');
    let summary = null;
    if (priced.length) {
      const counts = new Map();
      for (const l of priced) counts.set(l.currency, (counts.get(l.currency) || 0) + 1);
      const primaryCurrency = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
      const amounts = priced
        .filter((l) => l.currency === primaryCurrency)
        .map((l) => l.amount)
        .sort((a, b) => a - b);
      const mid = Math.floor(amounts.length / 2);
      const median =
        amounts.length % 2 === 0
          ? Number(((amounts[mid - 1] + amounts[mid]) / 2).toFixed(1))
          : amounts[mid];
      summary = {
        currency: primaryCurrency,
        min: amounts[0],
        median,
        max: amounts[amounts.length - 1],
        sampleSize: amounts.length,
      };
    }

    return {
      league,
      queryId,
      total,
      tradeUrl,
      summary,
      listings,
    };
  }

  /**
   * Live shopping search for Build Advisor upgrades (supports Uniques, Rare blueprints with target stats,
   * budget min/max caps, and Instant Buyout / Merchant Tab vs Stash Whisper classification).
   */
  async searchUpgradeListing({
    league = 'Conquerors of Wraeclast',
    uniqueName = '',
    category = '',
    baseType = '',
    title = '',
    targetMods = [],
    targetStats = [],
    maxPrice = null,
    minPrice = null,
    priceCurrency = 'exalted',
    minDps = null,
    equipmentFilters = null,
    limit = 3,
  } = {}) {
    const { buildUpgradeTradeQuery, buildTradeSearchUrl } = require('./pob-parser');
    const index = await this._ensureStatsIndex();

    const baseOpts = {
      uniqueName,
      category,
      baseType,
      title,
      targetMods,
      targetStats,
      maxPrice,
      minPrice,
      priceCurrency,
      minDps,
      equipmentFilters,
      statsIndex: index,
    };
    const primaryPayload = buildUpgradeTradeQuery(baseOpts);
    const fullFilterUrl = buildTradeSearchUrl({ league, ...baseOpts });

    const runSearch = async (payload) => {
      const url = `${POE2_TRADE_API}/search/poe2/${encodeURIComponent(league)}`;
      return this._fetchJson(url, { method: 'POST', body: JSON.stringify(payload) });
    };

    let searchRes = await runSearch(primaryPayload);
    const statFiltersCount = primaryPayload?.query?.stats?.[0]?.filters?.length || 0;
    let usedStatlessFallback = false;
    let usedRelaxedSearch = false;
    // If overly strict AND combo had 0 results, keep ALL stat filters visible using a Count group (>=2 mods),
    // or if there was only 1 stat filter, broaden once on live listings while keeping fullFilterUrl (with the stat!) on the blueprint button!
    if ((!searchRes?.result || searchRes.result.length === 0) && !uniqueName && statFiltersCount >= 1) {
      const relaxedPayload = statFiltersCount >= 2
        ? buildUpgradeTradeQuery({
            ...baseOpts,
            statGroupType: 'count',
            statCountMin: Math.min(2, statFiltersCount - 1),
          })
        : buildUpgradeTradeQuery({
            ...baseOpts,
            targetMods: [],
            targetStats: [],
          });
      const relaxedRes = await runSearch(relaxedPayload);
      if (relaxedRes?.result?.length) {
        searchRes = relaxedRes;
        usedRelaxedSearch = true;
        if (statFiltersCount === 1) usedStatlessFallback = true;
      }
    }

    const queryId = searchRes?.id || '';
    const total = searchRes?.total || 0;
    const ids = (searchRes?.result || []).slice(0, Math.max(1, Math.min(5, limit)));
    const actualSearchUrl = queryId
      ? `${POE2_TRADE_WEB}/${encodeURIComponent(league)}/${encodeURIComponent(queryId)}`
      : fullFilterUrl;
    const tradeUrl = queryId && !usedStatlessFallback ? actualSearchUrl : fullFilterUrl;

    if (!ids.length) {
      return { league, queryId, total: 0, tradeUrl: fullFilterUrl, relaxed: false, listings: [] };
    }

    const cleanPoe2Markup = (s) =>
      String(s || '')
        .replace(/\[[^|\]]+\|([^\]]+)\]/g, '$1')
        .replace(/\[([^\]]+)\]/g, '$1')
        .trim();
    const formatPropLine = (pr) => {
      if (!pr || typeof pr !== 'object') return '';
      const rawName = cleanPoe2Markup(pr.name);
      const vals = (Array.isArray(pr.values) ? pr.values : []).map((v) => cleanPoe2Markup(Array.isArray(v) ? v[0] : v));
      if (rawName.includes('{0}') || pr.displayMode === 3) {
        return rawName.replace(/\{(\d+)\}/g, (_, idx) => vals[Number(idx)] ?? '').trim();
      }
      const joined = vals.filter(Boolean).join(', ');
      return joined ? `${rawName}: ${joined}` : rawName;
    };
    const extractModLines = (arr) =>
      (Array.isArray(arr) ? arr : [])
        .filter((m) => !(m && typeof m === 'object' && m.disabled === true))
        .map((m) => cleanPoe2Markup(typeof m === 'string' ? m : (m?.description || m?.text || '')))
        .filter(Boolean);
    const tagPobMods = (lines, tag) =>
      lines.map((line) => (tag && !line.endsWith(`(${tag})`) ? `${line} (${tag})` : line));

    const fetchUrl = `${POE2_TRADE_API}/fetch/${ids.join(',')}?query=${encodeURIComponent(queryId)}&realm=poe2`;
    const fetchRes = await this._fetchJson(fetchUrl);
    const listings = (fetchRes?.result || []).map((entry) => {
      const price = entry?.listing?.price || null;
      const fee = Number(entry?.listing?.fee || 0);
      const method = String(entry?.listing?.method || '').toLowerCase();
      const isInstantBuyout = fee > 0 || method === 'psapi' || Boolean(entry?.listing?.hideout_token);
      const itemObj = entry?.item || {};
      const rarityLabel = itemObj.frameType === 3 ? 'Unique' : itemObj.frameType === 1 ? 'Magic' : itemObj.frameType === 0 ? 'Normal' : 'Rare';
      const propLines = (itemObj.properties || []).map(formatPropLine).filter(Boolean);
      const reqLines = (itemObj.requirements || []).map(formatPropLine).filter(Boolean);
      const enchantLines = extractModLines(itemObj.enchantMods);
      const implicitLines = extractModLines(itemObj.implicitMods);
      const runeLines = extractModLines(itemObj.runeMods);
      const bondedLines = extractModLines(itemObj.bondedMods);
      const fracturedLines = extractModLines(itemObj.fracturedMods);
      const desecratedLines = extractModLines(itemObj.desecratedMods);
      const craftedLines = extractModLines(itemObj.craftedMods);
      const scourgeLines = extractModLines(itemObj.scourgeMods);
      const explicitLines = extractModLines(itemObj.explicitMods);
      const dedupeLines = (arr) => {
        const seen = new Set();
        return arr.filter((ln) => {
          const k = ln.toLowerCase();
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        });
      };
      const allDisplayedMods = dedupeLines([...fracturedLines, ...explicitLines, ...desecratedLines, ...craftedLines, ...bondedLines, ...scourgeLines]);
      const rawBlocks = [];
      const head = [`Rarity: ${rarityLabel}`];
      if (itemObj.name) head.push(cleanPoe2Markup(itemObj.name));
      if (itemObj.typeLine) head.push(cleanPoe2Markup(itemObj.typeLine));
      rawBlocks.push(head.join('\n'));
      if (propLines.length) rawBlocks.push(propLines.join('\n'));
      if (reqLines.length) rawBlocks.push(`Requirements:\n${reqLines.join('\n')}`);
      if (itemObj.ilvl) rawBlocks.push(`Item Level: ${itemObj.ilvl}`);
      if (enchantLines.length) rawBlocks.push(tagPobMods(enchantLines, 'enchant').join('\n'));
      if (implicitLines.length) rawBlocks.push(tagPobMods(implicitLines, 'implicit').join('\n'));
      if (runeLines.length || bondedLines.length) {
        rawBlocks.push(dedupeLines([...tagPobMods(runeLines, 'rune'), ...tagPobMods(bondedLines, 'rune')]).join('\n'));
      }
      const modSection = dedupeLines([
        ...tagPobMods(fracturedLines, 'fractured'),
        ...explicitLines,
        ...tagPobMods(desecratedLines, 'desecrated'),
        ...tagPobMods(craftedLines, 'crafted'),
        ...scourgeLines,
      ]);
      if (modSection.length) rawBlocks.push(modSection.join('\n'));
      if (itemObj.corrupted) rawBlocks.push('Corrupted');
      const rawItemText = rawBlocks.join('\n--------\n');

      return {
        id: entry.id,
        itemName: [cleanPoe2Markup(itemObj.name), cleanPoe2Markup(itemObj.typeLine)].filter(Boolean).join(' ').trim() || 'PoE 2 Item',
        rarity: rarityLabel,
        ilvl: itemObj.ilvl || null,
        corrupted: Boolean(itemObj.corrupted),
        amount: price ? price.amount : null,
        currency: price ? price.currency : 'unpriced',
        priceText: price ? `${price.amount} ${price.currency}` : 'Unpriced',
        isInstantBuyout,
        goldFee: fee > 0 ? fee : null,
        whisper: entry?.listing?.whisper || '',
        seller: entry?.listing?.account?.lastCharacterName || entry?.listing?.account?.name || 'Seller',
        age: formatAge(entry?.listing?.indexed),
        explicitMods: allDisplayedMods.slice(0, 7),
        implicitMods: implicitLines.slice(0, 2),
        rawItemText,
        tradeUrl: actualSearchUrl,
        relaxed: usedRelaxedSearch,
      };
    });

    return { league, queryId, total, tradeUrl, relaxed: usedRelaxedSearch, listings };
  }
}

module.exports = { Poe2TradeClient, normalizeKey };

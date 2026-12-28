const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { ensureDir, atomicWriteJson } = require('./config');
const { EQUIPMENT_CATEGORIES, equipmentCategory, inferShieldCategoryFromBase, suggestedMinimum } = require('./item-parser');
const { cleanAllocationText, namedAllocation, tradeCurrencyId, exaltedRateFromMap, buildUpgradeTradeQuery, buildTradeSearchUrl, inferDesiredStatScope, pickStatCandidate } = require('./pob-parser');
const { buildListingPreviewItem, extractSearchedCriteria, annotatePreviewHighlights } = require('./preview-highlight');

const POE2_TRADE_API = 'https://www.pathofexile.com/api/trade2';
const POE2_TRADE_WEB = 'https://www.pathofexile.com/trade2/search/poe2';
const ALLOWED_TRADE_WEB_HOSTS = new Set(['www.pathofexile.com', 'pathofexile2.com']);
const { version } = require('../package.json');
const { USER_AGENT } = require('./ggg-exchange-history');
// The unofficial trade site is manually initiated only: no timer, background or chained searches. Keep the request pacer and manual site links.
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const AUTO_PRICE_TTL_MS = 10 * 60 * 1000;
const AUTO_PRICE_CACHE_LIMIT = 100;
const AUTO_PRICE_IN_FLIGHT_LIMIT = 32;
const LATE_CATALOG_MS = 30 * 1000;
const ANSWER_TIMEOUT_MS = 30 * 1000;
// GGG counts searches and listing downloads separately, each under a policy with this name.
const RATE_POLICIES = { search: 'trade-search-request-limit', fetch: 'trade-fetch-request-limit' };
const requestKind = (url) => /\/api\/trade2\/(search|fetch)\//.exec(url)?.[1] || 'data';

function cleanPoe2Markup(s) {
  return String(s || '')
    .replace(/\[[^|\]]+\|([^\]]+)\]/g, '$1')
    .replace(/\[([^\]]+)\]/g, '$1')
    .trim();
}

// GGG's frame types: 9 and 10 are foil uniques, 13 and 14 rare and unique items on a runic base.
const FRAME_RARITY = { 0: 'Normal', 1: 'Magic', 2: 'Rare', 3: 'Unique', 9: 'Unique', 10: 'Unique', 13: 'Rare', 14: 'Unique' };

function tradeItemRarity(item) {
  const named = String(item?.rarity || '').toLowerCase();
  if (named === 'unique' || item?.foilVariation) return 'Unique';
  return FRAME_RARITY[item?.frameType] || ['Normal', 'Magic', 'Rare'].find((rarity) => rarity.toLowerCase() === named) || '';
}

const isFoilTradeItem = (item) => Boolean(item?.frameType === 9 || item?.frameType === 10 || item?.foilVariation);

function formatTradeItemProperty(pr) {
  if (!pr || typeof pr !== 'object') return '';
  const rawName = cleanPoe2Markup(pr.name);
  const vals = (Array.isArray(pr.values) ? pr.values : []).map((v) => cleanPoe2Markup(Array.isArray(v) ? v[0] : v));
  if (rawName.includes('{0}') || pr.displayMode === 3) {
    return rawName.replace(/\{(\d+)\}/g, (_, idx) => vals[Number(idx)] ?? '').trim();
  }
  // A property without a value is a heading: the list starts with the item class ("Bow").
  const joined = vals.filter(Boolean).join(', ');
  return joined ? `${rawName}: ${joined}` : '';
}

function extractTradeItemModLines(arr) {
  return (Array.isArray(arr) ? arr : [])
    .filter((m) => !(m && typeof m === 'object' && m.disabled === true))
    .flatMap((m) => cleanPoe2Markup(typeof m === 'string' ? m : (m?.description || m?.text || '')).split('\n'))
    .map((line) => line.trim())
    .filter(Boolean);
}

const AFFIX_ORIGINS = ['fractured', 'desecrated', 'crafted', 'sanctified'];

/**
 * The affixes of a listed item by origin. Trade states the origin as a flag of the modifier or in a list of its own;
 * a line that such a list repeats is not another modifier.
 */
function tradeItemAffixes(item) {
  const affixes = Object.fromEntries(AFFIX_ORIGINS.map((origin) => [origin, extractTradeItemModLines(item?.[`${origin}Mods`])]));
  const plain = [];
  // Trade lists the modifiers that a Vaal unique has changed for others apart from the explicit ones.
  for (const mod of [item?.explicitMods, item?.mutatedMods].flatMap((mods) => (Array.isArray(mods) ? mods : []))) {
    const origin = AFFIX_ORIGINS.find((name) => mod?.flags?.[name] === true);
    const lines = extractTradeItemModLines([mod]);
    if (origin) affixes[origin].push(...lines.filter((line) => !affixes[origin].includes(line)));
    else plain.push(...lines);
  }
  const listed = new Set(AFFIX_ORIGINS.flatMap((origin) => affixes[origin]).map((line) => line.toLowerCase()));
  return { ...affixes, explicit: plain.filter((line) => !listed.has(line.toLowerCase())) };
}

function tagPobMods(lines, tag) {
  return lines.map((line) => (tag && !line.endsWith(`(${tag})`) ? `${line} (${tag})` : line));
}

function encodeTradeQueryToken(queryObj) {
  return zlib
    .gzipSync(Buffer.from(JSON.stringify(queryObj || {}), 'utf8'))
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function buildZeroApiTradeUrl(league = 'Conquerors of Wraeclast', payloadOrQuery = {}) {
  const q = payloadOrQuery?.query && typeof payloadOrQuery.query === 'object' ? payloadOrQuery.query : (payloadOrQuery || {});
  const token = encodeTradeQueryToken(q);
  return `${POE2_TRADE_WEB}/${encodeURIComponent(league)}/${token}`;
}

function isAllowedOfficialTradeUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.port || url.username || url.password) return false;
    if (!ALLOWED_TRADE_WEB_HOSTS.has(url.hostname)) return false;
    if (url.hostname === 'www.pathofexile.com') {
      return /^\/trade2\/search\/poe2\/[^/]+\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname);
    }
    return /^\/trade\/search\/poe2\/[^/]+\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname);
  } catch {
    return false;
  }
}

/**
 * Builds a native PoE 2 Trade search URL pre-filtered to a specific seller account and price
 * so clicking "Open Trade" on an individual listing opens THAT exact seller's item.
 */
function buildSellerListingTradeUrl({
  league = 'Conquerors of Wraeclast',
  baseQuery = null,
  accountName = '',
  itemName = '',
  itemType = '',
  isUnique = false,
  clearType = false,
  amount = null,
  currency = '',
  fallbackUrl = '',
} = {}) {
  const acct = String(accountName || '').trim();
  if (!acct) return fallbackUrl || '';
  const q = baseQuery && typeof baseQuery === 'object' ? JSON.parse(JSON.stringify(baseQuery)) : {};
  // Use status "any" so the exact clicked seller's listing still appears even if they just went AFK/menu
  q.status = { option: 'any' };
  const cleanName = String(itemName || '').trim();
  const cleanType = String(itemType || '').trim();
  if (clearType) delete q.type;
  if (isUnique && cleanName) {
    q.name = cleanName;
    if (cleanType) q.type = cleanType;
  } else if (!q.type && cleanType) {
    q.type = cleanType;
  }
  q.filters = q.filters && typeof q.filters === 'object' ? q.filters : {};
  q.filters.trade_filters = q.filters.trade_filters && typeof q.filters.trade_filters === 'object' ? q.filters.trade_filters : {};
  q.filters.trade_filters.filters = {
    ...(q.filters.trade_filters.filters || {}),
    account: { input: acct },
  };
  // The exact price tells this listing from others that the same seller has. Trade cannot filter by Orbs of Chance.
  const priceOption = tradeCurrencyId(currency);
  if (Number(amount) > 0 && priceOption && priceOption !== 'chance') {
    q.filters.trade_filters.filters.price = { min: Number(amount), max: Number(amount), option: priceOption };
  }
  const token = encodeTradeQueryToken(q);
  return `${POE2_TRADE_WEB}/${encodeURIComponent(league)}/${token}`;
}

function normalizeKey(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/\((local|global)\)/g, '')
    .replace(/[+-]?#/g, '#')
    .replace(/[^a-z0-9#% ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Trade adds a remark to some stats that is not on the item: "#% increased Duration (Charm)". Returns those stats for a
 * modifier. Rings and amulets have the "(Jewel)" ones as well; other items have the stat without remark, if there is one.
 */
function findRemarked(index, mod, key, itemClass) {
  const own = /charm|flask|tablet/i.exec(itemClass)?.[0].toLowerCase().replace('tablet', 'tablets') || 'jewel';
  const remarked = index.get(`${key} ${own}`);
  if (index.has(key)) return /jewel|ring|amulet/i.test(itemClass) && remarked?.some((stat) => stat.type === mod.type) ? remarked : null;
  return remarked || index.get(`${key} gold piles`) || index.get(`${key} of skills`) || null;
}

const wordedAsFiltered = new WeakMap();

/** Trade lists one wording per stat, while an item says "reduced", "an additional Arrow" or "2 additional Arrows" as its roll requires. */
function looseStatKey(key) {
  return key
    .replace(/\d+(?:\.\d+)?/g, '#')
    .replace(/\ban additional\b/g, '# additional')
    .replace(/\breduced\b/g, 'increased')
    .replace(/\bless\b/g, 'more')
    .replace(/([a-z]{3,})s\b/g, '$1');
}

/** The official wording of a modifier that is not on the list word for word, and whether it counts the other way round. */
function findReworded(index, mod) {
  if (!wordedAsFiltered.has(index)) {
    const byLooseKey = new Map();
    for (const key of index.keys()) {
      const loose = looseStatKey(key);
      if (!byLooseKey.has(loose)) byLooseKey.set(loose, []);
      byLooseKey.get(loose).push(key);
    }
    wordedAsFiltered.set(index, byLooseKey);
  }
  const itemKey = normalizeKey(mod.template);
  const amounts = [...String(mod.text || '').replace(/(\d),(?=\d{3})/g, '$1').matchAll(/\ban additional\b|\d+(?:\.\d+)?/gi)].map(([word]) => (/^an/i.test(word) ? 1 : Number(word)));
  const isOpposite = (key) => /\b(?:reduced|less)\b/.test(key) !== /\b(?:reduced|less)\b/.test(itemKey);
  const found = (wordedAsFiltered.get(index).get(looseStatKey(itemKey)) || []).filter((key) => {
    const slots = key.match(/\ban additional\b|#|\d+(?:\.\d+)?/g) || [];
    // A number that the official wording spells out has to be the item's own number.
    return slots.length === amounts.length && slots.every((slot, i) => !/^\d/.test(slot) || Number(slot) === amounts[i]);
  });
  const key = found.find((k) => !isOpposite(k)) || found[0];
  return key ? { key, negated: isOpposite(key) } : null;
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

// null means "cannot be converted": a price in another currency is never guessed without a verified rate.
function toExaltedEquivalent(amount, currency = '', divineExaltedRate = null, currencyRatesMap = null) {
  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0) return null;
  const id = tradeCurrencyId(currency);
  if (id === 'exalted') return amt;
  const divineRate = Number(divineExaltedRate);
  const rate = id === 'divine' && Number.isFinite(divineRate) && divineRate > 0
    ? divineRate
    : exaltedRateFromMap(currencyRatesMap, currency);
  return rate ? amt * rate : null;
}

/**
 * Fix #17: Instant-Buyout Comparison (replaces 0-100% whisper "price fixer" guessing).
 * - Instant Buyout listings form the reference Likely price and report cluster supply ("N sellers at this price").
 * - Whisper listings are excluded from the price band and flagged factually when <40% of instant-buyout Likely price.
 * - If instant buyout has no price, whispers are not graded (priceFixRisk = null).
 * - Never accuses any seller of being a "price fixer".
 */
function scoreWhisperPriceFixRisk(
  listings = [],
  { divineExaltedRate = null, instantBuyoutLikelyEx = null, currencyRatesMap = null } = {}
) {
  if (!Array.isArray(listings) || !listings.length) return listings;

  const groups = new Map();
  listings.forEach((l, idx) => {
    if (!(Number(l.amount) > 0)) {
      l.priceFixRisk = null;
      return;
    }
    const priceEx = toExaltedEquivalent(l.amount, l.currency, divineExaltedRate, currencyRatesMap);
    const unit = priceEx !== null ? 'ex' : tradeCurrencyId(l.currency) || String(l.currency).trim().toLowerCase();
    const acctKey = String(l.accountName || l.seller || `row_${idx}`).trim().toLowerCase();
    if (!groups.has(unit)) groups.set(unit, []);
    groups.get(unit).push({ l, price: priceEx ?? Number(l.amount), acctKey });
  });

  for (const [unit, rows] of groups) {
    const instantBySeller = new Map();
    const clusterSellers = new Map();
    for (const row of rows) {
      if (row.l.isInstantBuyout === true) {
        const prev = instantBySeller.get(row.acctKey);
        if (prev === undefined || row.price < prev) instantBySeller.set(row.acctKey, row.price);
        const priceKey = `${Number(row.l.amount)}|${String(row.l.currency || '').trim().toLowerCase()}`;
        if (!clusterSellers.has(priceKey)) clusterSellers.set(priceKey, new Set());
        clusterSellers.get(priceKey).add(row.acctKey);
      }
    }

    const instantPrices = Array.from(instantBySeller.values()).sort((a, b) => a - b);
    let instantAnchor = null;
    if (unit === 'ex' && Number.isFinite(Number(instantBuyoutLikelyEx)) && Number(instantBuyoutLikelyEx) > 0) {
      instantAnchor = Number(instantBuyoutLikelyEx);
    } else if (instantPrices.length > 0) {
      const mid = Math.floor(instantPrices.length / 2);
      instantAnchor = instantPrices.length % 2 === 1
        ? instantPrices[mid]
        : (instantPrices[mid - 1] + instantPrices[mid]) / 2;
    }

    for (const row of rows) {
      const l = row.l;
      if (l.isInstantBuyout === true) {
        l.priceFixRisk = null;
        const priceKey = `${Number(l.amount)}|${String(l.currency || '').trim().toLowerCase()}`;
        const sellerCount = clusterSellers.get(priceKey)?.size || 0;
        if (sellerCount >= 2) {
          l.supplyNote = `${sellerCount} sellers at this price`;
        }
        continue;
      }

      // Whisper listing: if instant buyout has no price, do NOT grade whispers
      if (!instantAnchor || !(instantAnchor > 0)) {
        l.priceFixRisk = null;
        continue;
      }

      const ratio = row.price / instantAnchor;
      const below40 = ratio < 0.40;
      const reason = below40
        ? 'Below 40% of instant buyout — not counted'
        : 'Whisper listing — not counted in instant-buyout band';
      l.priceFixRisk = {
        level: below40 ? 'high' : 'low',
        belowInstantBuyout: below40,
        ratioToInstant: Number(ratio.toFixed(2)),
        label: reason,
        reasons: [reason],
        anchorEx: unit === 'ex' ? Number(instantAnchor.toPrecision(6)) : null,
        listingEx: unit === 'ex' ? Number(row.price.toPrecision(6)) : null,
      };
    }
  }
  return listings;
}

const plainBaseName = (base) => String(base || '').trim().replace(/^superior\s+/i, '').trim().toLowerCase();
const variantKey = (listing) => `${plainBaseName(listing.baseType)}|${listing.isFoil ? 'foil' : 'std'}`;

function groupByVariant(listings) {
  const groups = new Map();
  for (const listing of listings) {
    const key = variantKey(listing);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(listing);
  }
  return groups;
}

/**
 * The versions of one unique item (ordinary, Runemastered, foil) have prices of their own, so each is only compared
 * with its own kind. `anchors` holds a known market price for some of them.
 */
function scoreVariantsApart(listings, { anchors = {}, ...options } = {}) {
  for (const [key, group] of groupByVariant(listings)) {
    scoreWhisperPriceFixRisk(group, { ...options, instantBuyoutLikelyEx: anchors[key] ?? null });
  }
}

function itemClassToTradeGroup(itemClass = '') {
  const cls = String(itemClass || '').toLowerCase();
  if (!cls) return null;
  if (/relic/.test(cls)) return 'sanctum';
  if (/flask|charm/.test(cls)) return 'flask';
  if (/jewel/.test(cls)) return 'jewel';
  if (/waystone|tablet|map|fragment|barya|ultimatum|inscribed|logbook|pinnacle|contract/.test(cls)) return 'map';
  if (/gem/.test(cls)) return 'gem';
  const equipment = equipmentCategory(cls);
  if (equipment) return equipment.split('.')[0];
  if (/currency|omen|essence|rune|soul core|catalyst|splinter|oil|emotion|distilled/.test(cls)) return 'currency';
  return null;
}

function itemClassToTradeCategory(itemClass = '', baseType = '') {
  const cls = String(itemClass || '').toLowerCase();
  if (!cls) return inferShieldCategoryFromBase(baseType) || null;
  if (/relic/.test(cls)) return 'sanctum.relic';
  if (/waystone/.test(cls)) return 'map.waystone';
  if (/tablet/.test(cls)) return 'map.tablet';
  if (/\bjewels?\b/.test(cls)) return 'jewel';
  if (/life flask/.test(cls)) return 'flask.life';
  if (/mana flask/.test(cls)) return 'flask.mana';
  if (/charm/.test(cls)) return 'flask.charm';
  return equipmentCategory(cls, baseType);
}

const TRADE_CATEGORY_IDS = [
  ...EQUIPMENT_CATEGORIES.map(([id]) => id), 'weapon.onemelee', 'weapon.twomelee', 'weapon.ranged', 'weapon.caster',
  'armour', 'armour.towershield', 'armour.targe', 'armour.crestshield', 'accessory', 'jewel', 'flask', 'flask.life', 'flask.mana', 'flask.charm',
];

/** The category that the first usable text names. An AI may answer "armour.body", and Trade refuses a search with an unknown id. */
function toTradeCategory(...texts) {
  for (const text of texts) {
    const id = String(text || '').trim().toLowerCase();
    const category = TRADE_CATEGORY_IDS.includes(id) ? id : itemClassToTradeCategory(id.replace(/[._]+/g, ' '));
    if (category) return category;
  }
  return '';
}

function hasWordBoundaryMatch(haystackLower, needleLower) {
  if (!haystackLower || !needleLower || needleLower.length > haystackLower.length) return false;
  let pos = 0;
  while (pos <= haystackLower.length - needleLower.length) {
    const idx = haystackLower.indexOf(needleLower, pos);
    if (idx === -1) return false;
    const beforeOk = idx === 0 || /[\s\-–—]/.test(haystackLower[idx - 1]);
    const end = idx + needleLower.length;
    const afterOk = end === haystackLower.length || /[\s\-–—]/.test(haystackLower[end]);
    if (beforeOk && afterOk) return true;
    pos = idx + 1;
  }
  return false;
}

const abortError = () => new DOMException('The Trade request was cancelled.', 'AbortError');

function throwIfAborted(signal) {
  if (signal?.aborted) throw abortError();
}

// A cancelled wait ends at once and leaves neither a timer nor a listener behind.
function waitFor(ms, signal) {
  throwIfAborted(signal);
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Waits for a search that several requests share, but no longer than this request wants to. */
function orAborted(task, signal) {
  if (!signal) return task;
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    task.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/** The lowest gem level to search for: what was asked, else the level of the gem itself. Null if there is neither. */
function gemLevelFloor(parsedItem, options) {
  const asked = options.minGemLevel ?? parsedItem.gemLevel;
  return Number(asked) > 0 ? Number(asked) : null;
}

const isGemItem = (parsedItem) => /\bgems?\b/i.test(`${parsedItem?.itemClass || ''} ${parsedItem?.rarity || ''}`) || /^uncut .+ gem\b/i.test(parsedItem?.baseType || '');

function gemSocketCount(item) {
  if (Array.isArray(item.sockets)) return item.sockets.length;
  const text = String(item.gemSockets ?? item.sockets ?? '').trim();
  if (/^\d+$/.test(text)) return Number(text);
  return /^[A-Z](?:[\s-]+[A-Z])*$/i.test(text) ? text.split(/[\s-]+/).length : null;
}

function matchesListingState(item, parsed, corrupted) {
  if (!item) return false;
  if (corrupted !== null && Boolean(item.corrupted || item.twiceCorrupted) !== corrupted) return false;
  if (corrupted && Boolean(item.twiceCorrupted) !== Boolean(parsed.twiceCorrupted)) return false;
  if (item.identified === Boolean(parsed.unidentified) && (parsed.unidentified || /^(rare|unique|magic)$/i.test(parsed.rarity))) return false;
  if (typeof parsed.mirrored === 'boolean' && parsed.mirrored !== Boolean(item.mirrored || item.duplicated)) return false;
  if (typeof parsed.sanctified === 'boolean' && parsed.sanctified !== Boolean(item.sanctified)) return false;
  if (isGemItem(parsed)) {
    const prop = item.properties?.find((p) => /^Quality/i.test(cleanPoe2Markup(p.name)));
    const quality = item.quality ?? prop?.values?.[0]?.[0];
    if (parseFloat(quality ?? 0) !== Number(parsed.quality || 0)) return false;
    const count = gemSocketCount(parsed);
    const actual = gemSocketCount(item);
    if (count !== null && actual !== null && count !== actual) return false;
  }
  return true;
}

/** Corrupted copies have prices of their own. Null where the state is unknown or an item cannot be corrupted. */
function wantedCorruption(parsedItem, options) {
  if (typeof options.corrupted === 'boolean') return options.corrupted;
  const canBeCorrupted = /^(?:normal|magic|rare|unique|gem)$/i.test(String(parsedItem?.rarity || ''));
  return canBeCorrupted && typeof parsedItem.corrupted === 'boolean' ? parsedItem.corrupted : null;
}

/** What the player reads when the Trade site refuses a request. GGG gives its reason inside of JSON, such as "Invalid query". */
function describeRefusal(status, body) {
  if (status >= 500) return `PoE 2 Trade does not work right now (HTTP ${status}). Try again later.`;
  let reason = '';
  try { reason = JSON.parse(body).error.message; } catch { /* a web page and no reason */ }
  reason = typeof reason === 'string' ? reason.trim().slice(0, 200) : '';
  return `PoE 2 Trade refused the request (${reason || `HTTP ${status}`}).`;
}

const UNREADABLE_ANSWER = 'PoE 2 Trade sent an answer that the app cannot read. Try again later.';

/** What the player reads when no usable answer came from the Trade site. Any other error stays as it is. */
function explainNoAnswer(error) {
  if (error?.name === 'TimeoutError') return new Error('PoE 2 Trade did not answer in time. Try again in a moment.');
  if (error instanceof SyntaxError) return new Error(UNREADABLE_ANSWER); // a web page, for example
  if (/^(?:fetch failed|terminated)$/.test(error?.message)) return new Error('PoE 2 Trade could not be reached. Check your internet connection and try again.');
  return error;
}

function hasListingPrice(entry) {
  const price = entry?.listing?.price;
  return Number.isFinite(Number(price?.amount)) && price.amount > 0 && Boolean(price.currency?.trim?.());
}

function socketBounds(query) {
  return query?.stats?.flatMap(g => g.filters || []).find(f => !f.disabled && f.id === 'explicit.stat_3929993388')?.value;
}

function requireModifiable(query) {
  const misc = query.filters.misc_filters ||= { filters: {} };
  misc.filters.corrupted = { option: 'false' };
}



function withinSearchCap(entry, query, divineRate, rates) {
  const cap = query?.filters?.trade_filters?.filters?.price;
  if (!cap?.max || !hasListingPrice(entry)) return true;
  const { amount, currency } = entry.listing.price;
  const fits = price => price <= cap.max * (1 + 1e-9) && (!cap.min || price >= cap.min * (1 - 1e-9));
  if (tradeCurrencyId(currency) === cap.option) return fits(amount);
  const cost = toExaltedEquivalent(amount, currency, divineRate, rates);
  const rate = toExaltedEquivalent(1, cap.option, divineRate, rates);
  return cost == null || rate == null || fits(cost / rate);
}

class Poe2TradeClient {
  constructor(cacheDir, { answerTimeoutMs = ANSWER_TIMEOUT_MS, tradeBrowserOnlyMode = false, burstCapacity = 22, burstRefillPerMin = 2, isBrowserOnly = () => false } = {}) {
    this.answerTimeoutMs = answerTimeoutMs;
    this.tradeBrowserOnlyMode = Boolean(tradeBrowserOnlyMode);
    this.isBrowserOnly = isBrowserOnly;
    this.cacheDir = path.resolve(cacheDir);
    ensureDir(this.cacheDir);
    this.leaguesCache = null;
    this.statsIndex = null; // Map<normalizedTemplate, Array<{id, text, type}>>
    this.itemsCatalog = null; // { exactMap: Map<lower, {type, groupId}>, entries: Array<{type, lower, groupId, len}> }
    this.cooldownUntil = 0; // Shared rate-limit cooldown so callers fail fast instead of hammering GGG 429s!
    this.pacingUntil = 0; // Proactive pacing timestamp derived from GGG X-Rate-Limit-* headers
    this.policyWindows = new Map();
    this.inFlightByKind = new Map();
    this.recentDispatchesByKind = new Map();
    this.catalogBlockedUntil = new Map();
    this.policyPacing = new Map(); // The same per rate-limit policy, for replies that name theirs
    this.policyNames = { ...RATE_POLICIES };
    this.burstCapacity = Math.max(1, Number(burstCapacity) || 22);
    this.burstRefillPerMin = Math.max(0.1, Number(burstRefillPerMin) || 2);
    this.burstTokens = this.burstCapacity;
    this.burstLastRefillMs = Date.now();
    this.catalogLoads = new Map();
    this.autoPriceCache = new Map();
    this.autoPriceInFlight = new Map();
  }

  _refillBurstTokens(now = Date.now()) {
    const elapsed = Math.max(0, now - this.burstLastRefillMs);
    if (elapsed > 0) {
      const gained = elapsed * (this.burstRefillPerMin / 60_000);
      this.burstTokens = Math.min(this.burstCapacity, this.burstTokens + gained);
      this.burstLastRefillMs = now;
    }
    return this.burstTokens;
  }

  getBurstState() {
    const tokens = this._refillBurstTokens(Date.now());
    return {
      tokens: Number(tokens.toFixed(3)),
      capacity: this.burstCapacity,
      refillPerMin: this.burstRefillPerMin,
    };
  }

  async _consumeBurstToken(kind, signal) {
    if (kind !== 'search' && kind !== 'fetch') return;
    const MAX_SILENT_PACE_WAIT_MS = 15000;
    for (;;) {
      throwIfAborted(signal);
      const now = Date.now();
      if (now < this.cooldownUntil) throw this._rateLimitError(kind);
      this._refillBurstTokens(now);
      if (this.burstTokens >= 1) {
        this.burstTokens -= 1;
        return;
      }
      const waitMs = Math.ceil((1 - this.burstTokens) / (this.burstRefillPerMin / 60_000));
      if (waitMs > MAX_SILENT_PACE_WAIT_MS) {
        const seconds = Math.max(1, Math.ceil(waitMs / 1000));
        const err = new Error(`PoE 2 Trade burst budget reached; wait ${seconds} second${seconds === 1 ? '' : 's'} or open Trade in your browser.`);
        err.status = 429;
        err.retryAfterMs = waitMs;
        throw err;
      }
      await waitFor(waitMs, signal);
    }
  }

  _pacingFor(kind) {
    return Math.max(this.pacingUntil, this.policyPacing.get(this.policyNames[kind]) || 0);
  }

  // A search that uses up its own limit must not hold back the download of what it found.
  _paceUntil(until, headers, kind) {
    const policy = headers.get('x-rate-limit-policy');
    if (!policy || !kind) {
      this.pacingUntil = Math.max(this.pacingUntil, until);
      return;
    }
    this.policyNames[kind] = policy;
    this.policyPacing.set(policy, Math.max(this.policyPacing.get(policy) || 0, until));
  }

  _updateRateLimitsFromHeaders(headers, kind, release = null) {
    if (!headers || typeof headers.get !== 'function') {
      release?.confirm(Date.now(), false);
      return;
    }
    const ruleNames = new Set([
      'ip',
      'account',
      ...String(headers.get('x-rate-limit-rules') || '').toLowerCase().split(',').map((name) => name.trim()).filter((name) => /^[a-z0-9-]+$/.test(name)),
    ]);
    const policy = headers.get('x-rate-limit-policy') || this.policyNames[kind] || kind;
    const now = Date.now();
    const parsedStates = [];
    for (const ruleName of ruleNames) {
      const limitHdr = headers.get(`x-rate-limit-${ruleName}`);
      const stateHdr = headers.get(`x-rate-limit-${ruleName}-state`);
      if (!limitHdr || !stateHdr) continue;
      const rules = String(limitHdr).split(',').map((s) => s.trim().split(':').map(Number));
      const states = String(stateHdr).split(',').map((s) => s.trim().split(':').map(Number));
      for (const [curHits, statePeriodSec, penaltySec] of states) {
        if (Number.isFinite(penaltySec) && penaltySec > 0) {
          parsedStates.push({ penaltySec });
          continue;
        }
        const [maxHits, periodSec] = rules.find(([, period]) => period === statePeriodSec) || [];
        if (Number.isFinite(maxHits) && Number.isFinite(periodSec) && Number.isFinite(curHits) && maxHits > 0 && periodSec > 0) {
          parsedStates.push({ ruleName, maxHits, periodSec, curHits });
        }
      }
    }
    // Confirm the local hit ONLY when Trade actually returned rate-limit rules (never gateway 502s).
    release?.confirm(now, parsedStates.some((entry) => entry.ruleName));
    if (kind && parsedStates.length) this.policyNames[kind] = policy;
    const windows = this.policyWindows.get(policy) || new Map();
    const reported = new Set();
    let nextWaitMs = 0;
    for (const item of parsedStates) {
      if (item.penaltySec) {
        nextWaitMs = Math.max(nextWaitMs, item.penaltySec * 1000);
        continue;
      }
      const { ruleName, maxHits, periodSec, curHits } = item;
      // Fix #7: Reserve 1/3 headroom on every published GGG rate-limit window!
      const effectiveMax = Math.max(1, Math.floor((maxHits * 2) / 3));
      const key = ruleName + ':' + periodSec;
      reported.add(key);
      const previous = windows.get(key);
      const active = previous?.expiresAt > now;
      const durationMs = periodSec * 1000;
      const count = Math.max(curHits, active ? previous.count : 0);
      let confirmedLocal = 0;
      for (const [requestKind, entries] of this.recentDispatchesByKind) {
        if ((this.policyNames[requestKind] || requestKind) !== policy) continue;
        for (const entry of entries) {
          // Use earliest possible arrival (sentAt) when subtracting from server curHits so a
          // slow response never hides external shared-IP hits after its true server-side expiry.
          if (entry.confirmed && now - entry.sentAt < durationMs) confirmedLocal += 1;
        }
      }
      const prevExternal = Array.isArray(previous?.externalAt)
        ? previous.externalAt.filter((ts) => now - ts < durationMs).sort((a, b) => a - b)
        : [];
      const observedExternal = Math.max(0, curHits - confirmedLocal);
      // Count only rate-limit-confirmed local dispatches whose sentAt is still in-window,
      // stamp observed external hits at `now`, and preserve extra unexpired prior entries.
      const externalAt = [
        ...prevExternal.slice(observedExternal),
        ...Array.from({ length: observedExternal }, () => now),
      ];
      windows.set(key, {
        count, effectiveMax, durationMs, expiresAt: active ? previous.expiresAt : now + durationMs, externalAt,
      });
      if (curHits >= effectiveMax) {
        nextWaitMs = Math.max(nextWaitMs, periodSec * 1000);
      } else if (effectiveMax > 1 && curHits >= effectiveMax - 1) {
        nextWaitMs = Math.max(nextWaitMs, Math.ceil((periodSec * 1000) / effectiveMax));
      }
    }
    if (windows.size) this.policyWindows.set(policy, windows);
    if (nextWaitMs > 0) this._paceUntil(now + nextWaitMs, headers, kind);
    return reported;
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

  _rateLimitError(kind, until = 0) {
    const retryAfterMs = Math.max(0, Math.max(until, this.cooldownUntil, this._pacingFor(kind)) - Date.now());
    const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
    const err = new Error(`PoE 2 Trade allows no ${kind === 'fetch' ? 'more listings' : 'new search'} for another ${seconds} second${seconds === 1 ? '' : 's'}.`);
    err.status = 429;
    err.retryAfterMs = retryAfterMs;
    return err;
  }

  async _waitForRateLimit(signal, kind) {
    // Another in-flight response may extend either deadline during a wait.
    // Fail fast with an actionable rate-limit message if GGG requires a long cooldown (>15s, e.g. 300s)!
    const MAX_SILENT_PACE_WAIT_MS = 15000;
    for (;;) {
      const now = Date.now();
      if (now < this.cooldownUntil) throw this._rateLimitError(kind);
      const paceMs = this._pacingFor(kind) - now;
      if (paceMs <= 0) return;
      if (paceMs > MAX_SILENT_PACE_WAIT_MS) throw this._rateLimitError(kind);
      await waitFor(paceMs, signal);
    }
  }

  _evaluatePublishedHeadroom(kind, now = Date.now()) {
    const policy = this.policyNames[kind] || kind;
    const windows = this.policyWindows.get(policy);
    let activeRequests = 0;
    for (const [requestKind, count] of this.inFlightByKind) {
      if ((this.policyNames[requestKind] || requestKind) === policy) activeRequests += count;
    }
    const recentPolicyDispatches = [];
    for (const [requestKind, entries] of this.recentDispatchesByKind) {
      if ((this.policyNames[requestKind] || requestKind) !== policy) continue;
      for (const entry of entries) {
        const effectiveTs = entry.inFlight ? now : entry.ts;
        if (now - effectiveTs < 3_600_000) recentPolicyDispatches.push(effectiveTs);
      }
    }
    recentPolicyDispatches.sort((a, b) => a - b);
    let blockedUntil = 0;
    for (const [key, previous] of windows || []) {
      const serverActive = previous.expiresAt > now ? previous.count : 0;
      const externalInWindow = Array.isArray(previous.externalAt)
        ? previous.externalAt.filter((ts) => now - ts < previous.durationMs)
        : [];
      const inWindow = [...recentPolicyDispatches.filter((ts) => now - ts < previous.durationMs), ...externalInWindow]
        .sort((a, b) => a - b);
      const effectiveUsed = Math.max(serverActive + activeRequests, inWindow.length);
      if (effectiveUsed >= previous.effectiveMax) {
        let unlockAt = previous.expiresAt > now ? previous.expiresAt : 0;
        if (inWindow.length >= previous.effectiveMax) {
          const oldestBlockingIdx = inWindow.length - previous.effectiveMax;
          unlockAt = Math.max(unlockAt, inWindow[oldestBlockingIdx] + previous.durationMs);
        }
        blockedUntil = Math.max(blockedUntil, unlockAt || (now + previous.durationMs));
      }
    }
    return blockedUntil;
  }

  _reserveRateLimitSlot(kind) {
    const now = Date.now();
    const blockedUntil = this._evaluatePublishedHeadroom(kind, now);
    if (blockedUntil) throw this._rateLimitError(kind, blockedUntil);
    this.inFlightByKind.set(kind, (this.inFlightByKind.get(kind) || 0) + 1);
    const entry = { sentAt: now, ts: now, confirmed: false, inFlight: true };
    const history = (this.recentDispatchesByKind.get(kind) || []).filter((e) => e.inFlight || now - e.ts < 3_600_000);
    history.push(entry);
    this.recentDispatchesByKind.set(kind, history);
    const release = (reported) => {
      // No usable header for this window: conservatively count the dispatched request.
      // This also covers a policy learned from a different request while this one was in flight.
      const doneAt = Date.now();
      if (entry.inFlight) {
        entry.ts = doneAt;
        entry.inFlight = false;
      }
      const currentPolicy = this.policyNames[kind] || kind;
      for (const [key, window] of this.policyWindows.get(currentPolicy) || []) {
        if (window.expiresAt > doneAt && !reported?.has(key)) window.count += 1;
      }
      const count = (this.inFlightByKind.get(kind) || 1) - 1;
      if (count) this.inFlightByKind.set(kind, count);
      else this.inFlightByKind.delete(kind);
    };
    release.confirm = (confirmedAt = Date.now(), hasRules = true) => {
      // Keep sentAt for lower-bound subtraction from server curHits, and stamp ts at response
      // receipt (>= server arrival time) so latency never expires local reservations early.
      entry.ts = confirmedAt;
      entry.inFlight = false;
      if (hasRules) entry.confirmed = true;
    };
    return release;
  }

  async _fetchJson(url, options = {}, limits = {}) {
    try {
      return await this._requestJson(url, options, limits);
    } catch (error) {
      throw explainNoAnswer(error);
    } finally {
      // However a cancelled request ended (a dropped connection, a rate limit, even data), its caller gets an AbortError.
      throwIfAborted(options.signal);
    }
  }

  _checkBrowserOnly() {
    if (!this.tradeBrowserOnlyMode && !this.isBrowserOnly()) return;
    const error = new Error('“Use the trade website only on this PC” is on. Open PoE 2 Trade in your browser.');
    error.status = 409;
    error.code = 'TRADE_BROWSER_ONLY';
    throw error;
  }

  _checkBurstReserve(minBurstTokens, now = Date.now()) {
    if (!(minBurstTokens > 0)) return;
    this._refillBurstTokens(now);
    if (this.burstTokens < minBurstTokens) {
      const err = new Error('Live Trade preview paused to protect your Trade rate-limit budget.');
      err.status = 429;
      err.code = 'SHOPPER_TRADE_RESERVE';
      throw err;
    }
  }

  async _requestJson(url, options, { onAttempt, minBurstTokens = 0 } = {}) {
    this._checkBrowserOnly();
    const { signal } = options;
    const kind = requestKind(url);
    this._checkBurstReserve(minBurstTokens);
    // Fix #7: Strictly maxAttempts = 1 — ZERO automatic 429 retries across ALL Trade requests!
    await this._waitForRateLimit(signal, kind);
    const preBlocked = this._evaluatePublishedHeadroom(kind);
    if (preBlocked) throw this._rateLimitError(kind, preBlocked);
    this._checkBurstReserve(minBurstTokens);
    const needsBurst = kind === 'search' || kind === 'fetch';
    await this._consumeBurstToken(kind, signal);
    let release;
    try {
      throwIfAborted(signal);
      // Recheck browser-only, burst reserve, and pacing in the same turn as fetch starts.
      this._checkBrowserOnly();
      const now = Date.now();
      this._checkBurstReserve(needsBurst ? Math.max(0, minBurstTokens - 1) : minBurstTokens, now);
      if (now < this.cooldownUntil || now < this._pacingFor(kind)) throw this._rateLimitError(kind);
      release = this._reserveRateLimitSlot(kind);
    } catch (err) {
      if (needsBurst) this.burstTokens = Math.min(this.burstCapacity, this.burstTokens + 1);
      throw err;
    }
    let reported;
    try {
      if (onAttempt) onAttempt();
      const late = AbortSignal.timeout(this.answerTimeoutMs);
      const res = await fetch(url, {
        ...options,
        signal: signal ? AbortSignal.any([signal, late]) : late,
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/json',
          ...(options.body ? { 'Content-Type': 'application/json' } : {}),
          ...(options.headers || {}),
        },
      });
      reported = this._updateRateLimitsFromHeaders(res.headers, kind, release);
      const retryMs = this._parseRetryAfterMs(res.headers.get('retry-after'));
      if (res.status === 429) {
        this.cooldownUntil = Math.max(this.cooldownUntil, this._pacingFor(kind), Date.now() + Math.max(1500, retryMs || 3000));
        throw this._rateLimitError(kind);
      }
      if (retryMs > 0) this._paceUntil(Date.now() + retryMs, res.headers, kind);
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        const err = new Error(describeRefusal(res.status, txt));
        err.status = res.status;
        throw err;
      }
      return await res.json();
    } finally {
      release(reported);
    }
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
    try {
      atomicWriteJson(p, { savedAt: Date.now(), data });
    } catch {
      // Only the copy for the next start is missing; what was downloaded is still good.
    }
  }

  /**
   * Builds an index from the saved or downloaded "stats" or "items" list. Requests that need the same list share one
   * download. It ends when nobody wants it any more, but a request that only ran out of time leaves it running for a
   * while, so that the next request finds the list.
   */
  isCatalogRateLimited(name = null) {
    const now = Date.now();
    if (name) return now < (this.catalogBlockedUntil.get(name) || 0);
    for (const until of this.catalogBlockedUntil.values()) {
      if (now < until) return true;
    }
    return false;
  }

  async _loadCatalog(name, build, signal, { minBurstTokens = 0 } = {}) {
    throwIfAborted(signal);
    const cached = this._readCache(name);
    if (cached) return build(cached);
    if (Date.now() < (this.catalogBlockedUntil.get(name) || 0)) return build([]);
    const existing = this.catalogLoads.get(name);
    let load = existing && existing.minBurstTokens <= minBurstTokens ? existing : null;
    if (!load) {
      if (minBurstTokens > 0) {
        this._refillBurstTokens(Date.now());
        if (this.burstTokens < minBurstTokens) return build([]);
      }
      const controller = new AbortController();
      const forget = () => {
        clearTimeout(load.deadline);
        if (this.catalogLoads.get(name) === load) this.catalogLoads.delete(name);
      };
      load = {
        minBurstTokens,
        waiting: 0,
        deadline: null,
        stop() { forget(); controller.abort(); },
        late() { load.deadline = null; if (!load.waiting) load.stop(); },
      };
      load.task = this._fetchJson(`${POE2_TRADE_API}/data/${name}`, { signal: controller.signal }, { minBurstTokens }).then((data) => {
        const groups = data?.result || [];
        if (groups.length) this._writeCache(name, groups);
        return build(groups);
      }).catch((err) => {
        if (err?.status === 429 && err?.code !== 'SHOPPER_TRADE_RESERVE') {
          const backoffMs = Math.max(err.retryAfterMs || 0, 15_000);
          const until = Math.max(this.catalogBlockedUntil.get(name) || 0, this.cooldownUntil, Date.now() + backoffMs);
          this.catalogBlockedUntil.set(name, until);
        }
        return build([]);
      }).finally(forget);
      if (!existing || existing.minBurstTokens > minBurstTokens) this.catalogLoads.set(name, load);
    }
    load.waiting += 1;
    try {
      return await orAborted(load.task, signal);
    } finally {
      load.waiting -= 1;
      if (!load.waiting) {
        if (signal?.reason?.name === 'TimeoutError') load.deadline ??= setTimeout(load.late, LATE_CATALOG_MS).unref();
        else if (!load.deadline) load.stop();
      }
    }
  }

  getCachedLeagues(preferredLeague) {
    return this.leaguesCache || this._readCache('leagues') ||
      [...new Set([preferredLeague, 'Standard', 'Hardcore'].filter(Boolean))].map(id => ({ id, text: id }));
  }

  async getLeagues({ signal, browserOnly = false, preferredLeague } = {}) {
    if (browserOnly || this.tradeBrowserOnlyMode || this.isBrowserOnly()) return this.getCachedLeagues(preferredLeague);
    if (this.leaguesCache) return this.leaguesCache;
    const cached = this._readCache('leagues');
    if (cached) {
      this.leaguesCache = cached;
      return cached;
    }
    try {
      const data = await this._fetchJson(`${POE2_TRADE_API}/data/leagues`, { signal });
      const leagues = (data?.result || []).map((l) => ({ id: l.id, text: l.text || l.id }));
      if (leagues.length) {
        this.leaguesCache = leagues;
        this._writeCache('leagues', leagues);
        return leagues;
      }
    } catch {
      throwIfAborted(signal);
      // Offline / rate-limited fallback
    }
    return [
      { id: 'Standard', text: 'Standard' },
      { id: 'Hardcore', text: 'Hardcore' },
    ];
  }

  async _ensureStatsIndex({ signal, minBurstTokens = 0 } = {}) {
    return this.statsIndex || this._loadCatalog('stats', (groups) => this._indexStats(groups), signal, { minBurstTokens });
  }

  _indexStats(rawGroups) {
    const index = new Map();
    for (const group of (Array.isArray(rawGroups) ? rawGroups : [])) {
      if (!group || typeof group !== 'object') continue;
      const groupType = group.id || 'explicit';
      for (const entry of (Array.isArray(group.entries) ? group.entries : [])) {
        if (!entry || typeof entry !== 'object') continue;
        const key = normalizeKey(entry.text);
        if (!key) continue;
        if (!index.has(key)) index.set(key, []);
        index.get(key).push({
          id: entry.id,
          text: entry.text,
          ...(Array.isArray(entry.option?.options) && { option: entry.option }),
          // The site files runes, soul cores and talismans under "augment"; the item parser calls them all runes.
          type: String(entry.type || groupType).replace(/^augment$/, 'rune'),
        });
      }
    }
    // Never poison the cache with an empty index on transient GGG outage!
    if (index.size > 0) {
      this.statsIndex = index;
    }
    return index;
  }

  async _ensureItemsIndex({ signal, minBurstTokens = 0, cacheOnly = false } = {}) {
    if (this.itemsCatalog) return this.itemsCatalog;
    if (cacheOnly) {
      const cached = this._readCache('items');
      return cached ? this._indexItems(cached) : { exactMap: new Map(), entries: [] };
    }
    return this._loadCatalog('items', (groups) => this._indexItems(groups), signal, { minBurstTokens });
  }

  _indexItems(rawGroups) {
    const exactMap = new Map();
    const seenPairs = new Set();
    const entries = [];
    for (const group of (Array.isArray(rawGroups) ? rawGroups : [])) {
      if (!group || typeof group !== 'object') continue;
      const groupId = String(group.id || '').toLowerCase();
      for (const entry of (Array.isArray(group.entries) ? group.entries : [])) {
        if (!entry || typeof entry !== 'object') continue;
        const type = String(entry?.type || '').trim();
        if (!type) continue;
        const lower = type.toLowerCase();
        if (!exactMap.has(lower)) {
          exactMap.set(lower, { type, groupId });
        }
        const pairKey = `${groupId}|${lower}`;
        if (!seenPairs.has(pairKey)) {
          seenPairs.add(pairKey);
          entries.push({ type, lower, groupId, len: lower.length });
        }
      }
    }
    // Longest base types first so e.g. "Amphora Relic" or "Expert Dualstring Bow" wins over shorter substrings
    entries.sort((a, b) => b.len - a.len);
    const catalog = { exactMap, entries };
    if (entries.length > 0) {
      this.itemsCatalog = catalog;
    }
    return catalog;
  }

  async resolveCanonicalBaseType(parsedItem, { signal, minBurstTokens = 0, cacheOnly = false } = {}) {
    const rawBase = String(parsedItem?.baseType || '').trim();
    if (!rawBase) {
      return { baseType: '', matched: false, groupId: null, catalogLoaded: false };
    }
    const catalog = await this._ensureItemsIndex({ signal, minBurstTokens, cacheOnly });
    const catalogLoaded = catalog.entries.length > 0;
    const strippedSuperior = rawBase.replace(/^(?:Superior|Synthesised|Blighted)\s+/i, '').trim() || rawBase;
    if (!catalogLoaded) {
      return { baseType: strippedSuperior, matched: false, groupId: null, catalogLoaded: false };
    }

    const exactHit = catalog.exactMap.get(rawBase.toLowerCase()) || catalog.exactMap.get(strippedSuperior.toLowerCase());
    if (exactHit) {
      return { baseType: exactHit.type, matched: true, groupId: exactHit.groupId, catalogLoaded: true };
    }

    // Never replace a special-variant Unique base (e.g. "Runemastered Trimmed Greaves" or "Foil ...")
    // with the ordinary base via substring matching — preserve original variant identity for exact pricing!
    if (String(parsedItem?.rarity || '').toLowerCase() === 'unique' && /\b(?:runemastered|runeforged|cultivated|reliquary|foil|replica)\b/i.test(rawBase)) {
      return { baseType: rawBase, matched: false, groupId: null, catalogLoaded: true };
    }

    // For Magic items (e.g. "Revitalising Amphora Relic", "Cruel Expert Dualstring Bow of the Lynx")
    // or any affixed single-line item name, find the longest official GGG PoE2 base type at word boundaries.
    // A runic base ("Runeforged Steel Plate") is another base than the ordinary one its name contains.
    const preferredGroup = itemClassToTradeGroup(parsedItem?.itemClass);
    const hayLow = strippedSuperior.toLowerCase();
    const runicWord = /\brune(?:forged|mastered)\b/;
    const isInName = (entry) => hasWordBoundaryMatch(hayLow, entry.lower) && (!runicWord.test(hayLow) || runicWord.test(entry.lower));
    if (preferredGroup) {
      for (const entry of catalog.entries) {
        if (entry.groupId !== preferredGroup) continue;
        if (isInName(entry)) {
          return { baseType: entry.type, matched: true, groupId: entry.groupId, catalogLoaded: true };
        }
      }
    }
    for (const entry of catalog.entries) {
      if (isInName(entry)) {
        return { baseType: entry.type, matched: true, groupId: entry.groupId, catalogLoaded: true };
      }
    }

    return { baseType: rawBase, matched: false, groupId: null, catalogLoaded: true };
  }

  /** With `maxWaitMs` a slow Trade site does not hold up the item: it comes back unmatched, marked `tradeDataPending`. */
  async matchItemMods(parsedItem, { signal, maxWaitMs } = {}) {
    if (!parsedItem || !Array.isArray(parsedItem.mods)) return parsedItem;
    const late = new AbortController();
    const timer = Number.isFinite(maxWaitMs)
      ? setTimeout(() => late.abort(new DOMException('Trade data is late.', 'TimeoutError')), Math.max(0, maxWaitMs))
      : null;
    const wait = timer ? AbortSignal.any([late.signal, ...(signal ? [signal] : [])]) : signal;
    try {
      const [index, resolvedBase] = await Promise.all([
        this._ensureStatsIndex({ signal: wait }),
        this.resolveCanonicalBaseType(parsedItem, { signal: wait }),
      ]);
      return this._matchItemModsUsingIndex(parsedItem, index, resolvedBase);
    } catch (error) {
      throwIfAborted(signal);
      if (!late.signal.aborted) throw error;
      return { ...parsedItem, tradeDataPending: true };
    } finally {
      clearTimeout(timer);
    }
  }

  _matchItemModsUsingIndex(parsedItem, index, resolvedBase) {
    const isRelic = /relic/i.test(parsedItem.itemClass);
    const isUnique = String(parsedItem.rarity).toLowerCase() === 'unique';
    const category = equipmentCategory(parsedItem.itemClass) || '';

    const matchedMods = parsedItem.mods.map((mod) => {
      if (/^Allocates\s+(?!\d+\b.*\bsockets?\b)/i.test(String(mod.text || '').trim())) {
        const stat = namedAllocation(index, mod.text, mod.type);
        return { ...mod, tradeStatId: stat?.id || null, tradeStatText: stat?.text || null };
      }
      const ownKey = normalizeKey(mod.template);
      const remarked = isUnique && index.has(ownKey) ? null : findRemarked(index, mod, ownKey, parsedItem.itemClass);
      const reworded = remarked || index.has(ownKey) ? null : findReworded(index, mod);
      const key = reworded ? reworded.key : ownKey;
      const candidates = remarked || index.get(key) || [];
      let chosen = null;

      if (candidates.length) {
        const sanctumMatches = isRelic ? candidates.filter((c) => c.type === 'sanctum') : [];
        const ofType = candidates.filter((c) => c.type === mod.type);
        const pool = sanctumMatches.length
          ? sanctumMatches
          : ofType.length
            ? ofType
            : (candidates.filter((c) => c.type === 'explicit').length ? candidates.filter((c) => c.type === 'explicit') : candidates);
        // This is the text of a real item, so a stat that is the only one with it is right in any case.
        chosen = pickStatCandidate(pool, key, {
          scope: inferDesiredStatScope(key, { category }) || 'global', category, listed: isUnique ? [] : candidates,
        }) || pool[0];
      }

      return {
        ...mod,
        tradeStatId: chosen ? chosen.id : null,
        tradeStatText: chosen ? chosen.text : null,
        // Trade counts "30% reduced" as -30 of its "increased" stat.
        ...(chosen && reworded?.negated ? { tradeStatNegated: true } : {}),
      };
    });

    return {
      ...parsedItem,
      baseType: resolvedBase.matched ? resolvedBase.baseType : parsedItem.baseType,
      mods: matchedMods,
    };
  }

  buildTradeQuery({ parsedItem, selectedMods = [], options = {} }) {
    // Fix #7: Default manual status to 'securable' (Instant Buyout only) so manual & auto-price agree by default.
    const explicitMode = ['securable', 'available', 'any'].includes(String(options.onlineMode || '').toLowerCase())
      ? String(options.onlineMode).toLowerCase()
      : null;
    const statusOption = explicitMode
      || (options.onlineOnly === false ? 'any' : (options.includeWhispers === true ? 'available' : 'securable'));
    const query = {
      status: { option: statusOption },
      stats: [{ type: 'and', filters: [] }],
      filters: {},
    };

    const rarity = (parsedItem.rarity || '').toLowerCase();
    if (rarity === 'unique' && parsedItem.name) {
      query.name = parsedItem.name;
      if (options.matchBaseType !== false && parsedItem.baseType) query.type = parsedItem.baseType;
    } else if (parsedItem.isWaystone) {
      // The name of a waystone contains its tier, so it only fits a search from that tier on.
      const ownTier = parsedItem.waystoneTier || Number(/\(Tier (\d+)\)/i.exec(parsedItem.baseType || '')?.[1]) || null;
      const isOtherTier = ownTier && options.minWaystoneTier !== undefined && Number(options.minWaystoneTier) !== ownTier;
      if (options.matchBaseType !== false && parsedItem.baseType && !isOtherTier) {
        query.type = parsedItem.baseType;
      } else {
        query.filters.type_filters = { filters: { category: { option: 'map.waystone' } } };
      }
    } else if (rarity === 'currency' || rarity === 'gem' || rarity === 'divination card') {
      if (parsedItem.baseType) query.type = parsedItem.baseType;
    } else if (options.matchBaseType !== false && parsedItem.baseType) {
      query.type = parsedItem.baseType;
    }

    if (rarity === 'rare' || rarity === 'magic' || rarity === 'normal' || (rarity === 'unique' && !query.name)) {
      query.filters.type_filters = query.filters.type_filters || { filters: {} };
      query.filters.type_filters.filters = query.filters.type_filters.filters || {};
      query.filters.type_filters.filters.rarity = { option: rarity };
    }
    // Foil copies usually cost more, so they are seldom among the cheapest results of a search for all copies.
    if (rarity === 'unique' && parsedItem.isFoil) query.filters.type_filters = { filters: { rarity: { option: 'uniquefoil' } } };

    if (!query.type && options.fallbackCategory) {
      query.filters.type_filters = query.filters.type_filters || { filters: {} };
      query.filters.type_filters.filters = {
        ...(query.filters.type_filters.filters || {}),
        category: { option: options.fallbackCategory },
      };
    }

    // Waystone / Map filters (Tier, Drop Chance / map_bonus, Rarity, Pack Size, Magic Monsters)
    if (parsedItem.isWaystone) {
      const mapFilters = {};
      const tierMin = options.minWaystoneTier !== undefined ? Number(options.minWaystoneTier) : parsedItem.waystoneTier;
      if (tierMin && tierMin > 0) mapFilters.map_tier = { min: tierMin };
      const bonusMin = options.minWaystoneDropChance ?? options.minMapBonus;
      if (bonusMin && Number(bonusMin) > 0) mapFilters.map_bonus = { min: Number(bonusMin) };
      if (options.minMapRarity && Number(options.minMapRarity) > 0) mapFilters.map_iir = { min: Number(options.minMapRarity) };
      if (options.minPackSize && Number(options.minPackSize) > 0) mapFilters.map_packsize = { min: Number(options.minPackSize) };
      if (options.minMagicMonsters && Number(options.minMagicMonsters) > 0) mapFilters.map_magic_monsters = { min: Number(options.minMagicMonsters) };
      if (Object.keys(mapFilters).length) {
        query.filters.map_filters = { filters: mapFilters };
      }
    }

    // Item level / Corrupted / Unidentified / Gem level filters
    const miscFilters = {};
    if (options.minIlvl && Number(options.minIlvl) > 0) {
      query.filters.type_filters = query.filters.type_filters || { filters: {} };
      query.filters.type_filters.filters.ilvl = { min: Number(options.minIlvl) };
    }
    const corrupted = wantedCorruption(parsedItem, options);
    if (corrupted !== null) miscFilters.corrupted = { option: String(corrupted) };
    if (corrupted) miscFilters.twice_corrupted = { option: String(Boolean(parsedItem.twiceCorrupted)) };
    if (parsedItem.unidentified || /^(rare|magic|unique)$/.test(rarity)) miscFilters.identified = { option: String(!parsedItem.unidentified) };
    if (/^(rare|magic|unique|normal)$/.test(rarity)) {
      for (const flag of ['mirrored', 'sanctified']) {
        if (typeof parsedItem[flag] === 'boolean') miscFilters[flag] = { option: String(parsedItem[flag]) };
      }
    }
    if (isGemItem(parsedItem) && !/uncut/i.test(parsedItem.baseType || '')) {
      const quality = Number(parsedItem.quality || 0);
      query.filters.type_filters ||= { filters: {} };
      query.filters.type_filters.filters.quality = { min: quality, max: quality };
      const count = gemSocketCount(parsedItem);
      if (count !== null) miscFilters.gem_sockets = { min: count, max: count };
    }
    if (parsedItem.unidentified && parsedItem.unidentifiedTier) miscFilters.unidentified_tier = { min: parsedItem.unidentifiedTier };
    const minGemLevel = isGemItem(parsedItem) ? gemLevelFloor(parsedItem, options) : null;
    // An uncut gem has its level in its name, so another level is another name.
    const otherLevel = minGemLevel && /\(Level \d+\)$/i.test(query.type || '') ? query.type.replace(/\d+(?=\)$)/, minGemLevel) : null;
    if (otherLevel && (otherLevel === query.type || this.itemsCatalog?.exactMap.has(otherLevel.toLowerCase()))) query.type = otherLevel;
    else if (minGemLevel) miscFilters.gem_level = { min: minGemLevel };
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

    // Combine selected rolls before rounding their default minimum. Preserve edited bounds.
    const selectedById = new Map();
    for (const mod of selectedMods) {
      if (!mod.tradeStatId || mod.enabled === false) continue;
      if (mod.tradeStatOption != null) {
        query.stats[0].filters.push({ id: mod.tradeStatId, value: { option: mod.tradeStatOption } });
        continue;
      }
      const rolls = selectedById.get(mod.tradeStatId) || [];
      rolls.push(mod);
      selectedById.set(mod.tradeStatId, rolls);
    }
    for (const [id, rolls] of selectedById) {
      const mod = { ...rolls[0] };
      const own = (parsedItem.mods || []).filter((row) => row.tradeStatId === id);
      if (own.length === 1 && own[0].suggestedMax != null && mod.min === undefined && mod.max === undefined) {
        mod.min = own[0].suggestedMin;
        mod.max = own[0].suggestedMax;
      }
      const allSelected = own.length <= rolls.length && !selectedMods.some((row) => row.tradeStatId === id && row.enabled === false);
      if (rolls.length > 1 || !allSelected) {
        for (const key of ['min', 'max']) {
          const bounds = rolls.map((row) => row[key]).filter((v) => v !== '' && v != null && Number.isFinite(Number(v)));
          if (key === 'max' && (!allSelected || bounds.length < rolls.length)) delete mod.max;
          else if (bounds.length) mod[key] = bounds.reduce((sum, v) => sum + Number(v), 0);
        }
        if (own.length === rolls.length && own.every((row, i) => row.value > 0 && Number(rolls[i].min) === row.suggestedMin)) {
          const rounded = suggestedMinimum(own.reduce((sum, row) => sum + row.value, 0));
          mod.min = Math.min(rounded, mod.max ?? Infinity);
        }
      }
      const value = {};
      if (mod.min !== '' && mod.min !== null && mod.min !== undefined && !Number.isNaN(Number(mod.min))) {
        value.min = Number(mod.min);
      }
      if (mod.max !== '' && mod.max !== null && mod.max !== undefined && !Number.isNaN(Number(mod.max))) {
        value.max = Number(mod.max);
      }
      if ((parsedItem.mods || []).some((own) => own?.tradeStatNegated && own.tradeStatId === mod.tradeStatId)) {
        const { min, max } = value;
        delete value.min;
        delete value.max;
        if (max !== undefined) value.min = -max;
        if (min !== undefined) value.max = -min;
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

  async search({ league = 'Standard', parsedItem, selectedMods = [], options = {}, divineExaltedRate = null, currencyRatesMap = null, signal }) {
    let effectiveItem = parsedItem;
    let effectiveOptions = { ...options };
    const isUniqueQuery = String(parsedItem?.rarity || '').toLowerCase() === 'unique';
    let baseTypeBroadened = false;
    let warning = null;
    const browserOnly = Boolean(options.tradeBrowserOnlyMode || this.tradeBrowserOnlyMode || this.isBrowserOnly());
    const category = itemClassToTradeCategory(parsedItem?.itemClass, parsedItem?.baseType);
    if (category && !(isUniqueQuery && parsedItem.name)) effectiveOptions.fallbackCategory = category;
    if (!browserOnly && parsedItem?.baseType) {
      const resolvedBase = await this.resolveCanonicalBaseType(parsedItem, { signal });
      if (resolvedBase.matched) {
        effectiveItem = { ...parsedItem, baseType: resolvedBase.baseType };
      } else if (resolvedBase.catalogLoaded) {
        // Never send an unrecognised baseType to GGG Trade API (avoids HTTP 400 "Unknown item base type").
        // For Uniques, mark broadened so special variants (e.g. Runemastered vs ordinary) are NEVER silently blended!
        effectiveOptions.matchBaseType = false;
        if (isUniqueQuery) {
          baseTypeBroadened = true;
          warning = `Base type "${parsedItem.baseType}" could not be filtered directly on Trade; results may mix multiple variants of ${parsedItem.name || 'this Unique'}.`;
        } else if (options.matchBaseType !== false && !parsedItem.isWaystone && /^(?:normal|magic|rare)$/i.test(parsedItem.rarity || '')) {
          warning = `Trade does not list the base type "${parsedItem.baseType}", so other base types are included.`;
        }
        if (category) effectiveOptions.fallbackCategory = category;
      }
    }
    if (isUniqueQuery && !parsedItem.name) {
      const bases = effectiveOptions.matchBaseType === false ? 'several bases' : 'the same base';
      warning = `This unique item is not identified. These are prices of unidentified uniques on ${bases}; what yours is worth depends on which unique it is.`;
    } else if (isGemItem(parsedItem) && !gemLevelFloor(parsedItem, options) && !/support/i.test(parsedItem.itemClass || '') && !/\(Level \d+\)$/i.test(effectiveItem.baseType || '')) {
      warning = 'No gem level is set, so these prices mix gems of every level.';
    }

    const payload = this.buildTradeQuery({ parsedItem: effectiveItem, selectedMods, options: effectiveOptions });
    const searchedCriteria = extractSearchedCriteria({
      query: payload.query,
      selectedMods,
      statsIndex: this.statsIndex,
    });
    if (browserOnly) {
      return {
        league,
        queryId: '',
        total: 0,
        browserOnly: true,
        tradeUrl: buildZeroApiTradeUrl(league, payload),
        summary: null,
        priceSummary: null,
        searchedCriteria,
        ...(warning ? { warning } : {}),
        listings: [],
      };
    }

    const searchUrl = `${POE2_TRADE_API}/search/poe2/${encodeURIComponent(league)}`;
    let searchRes;
    try {
      searchRes = await this._fetchJson(searchUrl, {
        method: 'POST',
        body: JSON.stringify(payload),
        signal,
      });
    } catch (err) {
      if (err && !err.tradeUrl) err.tradeUrl = buildZeroApiTradeUrl(league, payload);
      throw err;
    }

    const queryId = searchRes?.id;
    if (typeof queryId !== 'string' || !/^[A-Za-z0-9_-]{1,4096}$/.test(queryId) || !Array.isArray(searchRes.result)) throw new Error(UNREADABLE_ANSWER);
    const total = Number.isSafeInteger(searchRes.total) && searchRes.total >= 0 ? searchRes.total : searchRes.result.length;
    const specs = [...selectedMods, ...(effectiveItem.mods || [])];
    const allocations = this._requiredAllocations(payload.query, specs);
    const { selectMarketDepthIds } = require('./rare-auto-pricer');
    // Fix #7: Strict 1 keypress = at most 1 /search + 1 /fetch (<= 10 IDs)!
    const safeIds = searchRes.result.filter((id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id));
    const selection = selectMarketDepthIds(safeIds, total);
    const ids = selection.fetchIds;
    const tradeUrl = queryId
      ? `${POE2_TRADE_WEB}/${encodeURIComponent(league)}/${encodeURIComponent(queryId)}`
      : buildZeroApiTradeUrl(league, payload);

    if (!ids.length) {
      if (wantedCorruption(parsedItem, effectiveOptions) && parsedItem.corrupted) warning = warning || 'Only corrupted items were searched, because yours is corrupted.';
      return {
        league,
        queryId,
        total,
        tradeUrl,
        summary: null,
        priceSummary: null,
        searchedCriteria,
        ...(warning ? { warning } : {}),
        listings: [],
      };
    }

    const corrupted = wantedCorruption(parsedItem, effectiveOptions);
    const matches = this._matchesAllocations(payload.query, allocations);
    const fetchUrl = `${POE2_TRADE_API}/fetch/${ids.join(',')}?query=${encodeURIComponent(queryId)}&realm=poe2`;
    let fetched;
    try {
      fetched = await this._fetchJson(fetchUrl, { signal });
      if (!Array.isArray(fetched?.result)) throw new Error(UNREADABLE_ANSWER);
    } catch (error) {
      throwIfAborted(signal);
      if (error && !error.tradeUrl) error.tradeUrl = tradeUrl;
      throw error;
    }
    const remaining = new Set(ids);
    const rawEntries = fetched.result.filter((entry) => entry && remaining.delete(entry.id) && matchesListingState(entry.item, parsedItem, corrupted) && matches(entry.item));
    const specialVariantBaseRe = /\b(?:runemastered|runeforged|cultivated|reliquary|foil|replica)\b/i;
    const queriedBaseNormPre = plainBaseName(parsedItem?.baseType || '').replace(/\b(?:reliquary|foil)\b/gi, '').replace(/\s+/g, ' ').trim();
    const preDetectedDifferentBases = Boolean(
      isUniqueQuery &&
      queriedBaseNormPre &&
      rawEntries.some((entry) => {
        const rb = plainBaseName(entry?.item?.baseType || entry?.item?.typeLine || '').replace(/\b(?:reliquary|foil)\b/gi, '').replace(/\s+/g, ' ').trim();
        return rb && rb !== queriedBaseNormPre;
      })
    );
    const listings = rawEntries.map((entry) => {
      const price = entry?.listing?.price || null;
      const fee = Number(entry?.listing?.fee || 0);
      const isInstantBuyout = fee > 0 || Boolean(entry?.listing?.hideout_token);
      const onlineObj = entry?.listing?.account?.online;
      const onlineStatus = !onlineObj ? 'offline' : (onlineObj.status ? String(onlineObj.status).toLowerCase() : 'online');
      const accountName = entry?.listing?.account?.name || '';
      const entryItem = entry?.item || {};
      const rawEntryBase = entryItem.baseType || entryItem.typeLine || '';
      const entryRarity = tradeItemRarity(entryItem);
      const entryIsUnique = entryRarity === 'Unique' || isUniqueQuery;
      // When the Unique search was broadened OR mixes multiple base types / special uncatalogued variant bases
      // (e.g. Runemastered returned when Base type was unchecked), omit `type` from seller URLs so Trade never rejects uncatalogued bases!
      const omitSellerType = Boolean(
        ((entryIsUnique || rawEntryBase !== payload.query.type) && specialVariantBaseRe.test(rawEntryBase)) || (entryIsUnique && (baseTypeBroadened || preDetectedDifferentBases))
      );
      const safeSellerItemType = omitSellerType
        ? ''
        : (rawEntryBase || effectiveItem?.baseType || '');
      const parsedAmount = price && price.amount !== null && price.amount !== undefined && price.amount !== '' && Number.isFinite(Number(price.amount))
        ? Number(price.amount)
        : null;
      const sellerTradeUrl = buildSellerListingTradeUrl({
        league,
        amount: parsedAmount,
        currency: price?.currency,
        baseQuery: payload?.query || null,
        accountName,
        itemName: entryItem.name || '',
        itemType: safeSellerItemType,
        isUnique: entryIsUnique,
        clearType: omitSellerType,
        fallbackUrl: tradeUrl,
      });
      const rawPreview = buildListingPreviewItem(entryItem, { fallbackItemClass: parsedItem?.itemClass });
      const previewItem = annotatePreviewHighlights(rawPreview, searchedCriteria, parsedItem);
      return {
        id: entry.id,
        amount: parsedAmount,
        currency: price && typeof price.currency === 'string' ? price.currency.trim() : 'unpriced',
        priceType: price ? price.type : '',
        isInstantBuyout: payload.query.status?.option === 'securable' || isInstantBuyout,
        fee: fee > 0 ? fee : null,
        goldFee: fee > 0 ? fee : null,
        indexed: entry?.listing?.indexed || null,
        age: formatAge(entry?.listing?.indexed),
        accountName,
        onlineStatus,
        seller: entry?.listing?.account?.lastCharacterName || accountName || 'Unknown',
        whisper: entry?.listing?.whisper || '',
        ilvl: entryItem.ilvl || null,
        corrupted: Boolean(entryItem.corrupted),
        twiceCorrupted: Boolean(entryItem.twiceCorrupted),
        mirrored: Boolean(entryItem.mirrored || entryItem.duplicated),
        sanctified: Boolean(entryItem.sanctified),
        cultivated: Boolean(entryItem.mutated || entryItem.cultivated || (Array.isArray(entryItem.mutatedMods) && entryItem.mutatedMods.length)),
        rarity: entryRarity.toLowerCase(),
        frameType: typeof entryItem.frameType === 'number' ? entryItem.frameType : null,
        itemName: entryItem.name || entryItem.typeLine || '',
        baseType: entryItem.baseType || entryItem.typeLine || '',
        // "Twilight Reliquary Key" is a key, not a foil item.
        isFoil: isFoilTradeItem(entryItem) || (entryIsUnique && /\b(?:reliquary|foil)\b/i.test(`${entryItem.typeLine || ''} ${entryItem.baseType || ''}`)),
        sellerTradeUrl,
        previewItem,
      };
    });

    const exaltedPer = (currency) => toExaltedEquivalent(1, currency, divineExaltedRate, currencyRatesMap);
    const summarizePriced = (rows) => {
      const pricedRows = rows.filter((l) => l.isInstantBuyout === true && typeof l.amount === 'number');
      if (!pricedRows.length) return null;
      const largestGroup = (list, keyOf) => {
        const groups = new Map();
        for (const l of list) groups.set(keyOf(l), [...(groups.get(keyOf(l)) || []), l]);
        return [...groups.values()].sort((a, b) => b.length - a.length)[0];
      };
      // Prices count together as long as there is a verified exchange rate between their currencies.
      const comparableRows = largestGroup(pricedRows, (l) => (exaltedPer(l.currency) ? 'convertible' : l.currency));
      const primaryCurrency = largestGroup(comparableRows, (l) => l.currency)[0].currency;
      const roundConverted = (value) => Number(value >= 1 ? value.toFixed(2) : value.toPrecision(3));
      const amounts = comparableRows
        .map((l) => (l.currency === primaryCurrency ? l.amount : roundConverted(l.amount * exaltedPer(l.currency) / exaltedPer(primaryCurrency))))
        .sort((a, b) => a - b);
      const leftOut = pricedRows.length - comparableRows.length;
      const mid = Math.floor(amounts.length / 2);
      // toPrecision only removes binary noise; rounding to a fixed number of decimals would turn small quotes into 0.
      const median =
        amounts.length % 2 === 0
          ? Number(((amounts[mid - 1] + amounts[mid]) / 2).toPrecision(12))
          : amounts[mid];
      return {
        currency: primaryCurrency,
        min: amounts[0],
        median,
        max: amounts[amounts.length - 1],
        sampleSize: amounts.length,
        ...(leftOut ? { leftOut } : {}),
      };
    };

    const queriedRarity = String(parsedItem?.rarity || '').toLowerCase();
    const isNonUniqueManualQuery = queriedRarity === 'rare' || queriedRarity === 'magic' || queriedRarity === 'normal';
    const comparablePool = isNonUniqueManualQuery
      ? listings.filter((l) => l.rarity !== 'unique' && l.frameType !== 3)
      : listings;

    let summary = summarizePriced(comparablePool);
    let exactVariantSummary = null;
    let exactCohortLabel = '';
    let hasMixedVariants = false;
    let allSpecialOnly = false;
    const rateOpt = { divineExaltedRate, currencyRatesMap };

    if (isUniqueQuery && listings.length) {
      const queriedBaseLower = plainBaseName(parsedItem?.baseType);
      // A name only tells the version when it starts with it: "Wandering Reliquary" is an ordinary unique.
      const queriedName = String(parsedItem?.name || '').trim();
      const queriedWantsFoil = Boolean(parsedItem?.isFoil || parsedItem?.foilVariation || /^foil\b/i.test(queriedName) || /\b(?:reliquary|foil)\b/i.test(queriedBaseLower));
      const queriedWantsSpecial = queriedWantsFoil || /^(?:runemastered|runeforged|cultivated|replica)\b/i.test(queriedName)
        || /\b(?:runemastered|runeforged|cultivated|replica)\b/i.test(queriedBaseLower);
      const specialBaseRe = /\b(?:runemastered|runeforged|cultivated|reliquary|foil|replica)\b/i;
      const isSpecialListing = (l) => Boolean(l.isFoil || specialBaseRe.test(String(l.baseType || '')));
      const foilListings = listings.filter((l) => l.isFoil);
      const nonFoilListings = listings.filter((l) => !l.isFoil);
      const specialListings = listings.filter(isSpecialListing);
      const normalListings = listings.filter((l) => !isSpecialListing(l));

      scoreVariantsApart(listings, rateOpt);

      const distinctBases = new Set(listings.map((l) => plainBaseName(l.baseType)).filter(Boolean));
      const cleanQueriedBaseForCompare = queriedBaseLower.replace(/\b(?:reliquary|foil)\b/gi, '').replace(/\s+/g, ' ').trim();
      const hasDifferentBases = Boolean(
        cleanQueriedBaseForCompare &&
        [...distinctBases].some((b) => b.replace(/\b(?:reliquary|foil)\b/gi, '').replace(/\s+/g, ' ').trim() !== cleanQueriedBaseForCompare)
      );
      const exactCohortListings = listings.filter((l) => {
        if (Boolean(l.isFoil) !== queriedWantsFoil) return false;
        if (cleanQueriedBaseForCompare) {
          const lb = plainBaseName(l.baseType).replace(/\b(?:reliquary|foil)\b/gi, '').replace(/\s+/g, ' ').trim();
          return lb === cleanQueriedBaseForCompare;
        }
        return queriedWantsSpecial ? isSpecialListing(l) : !isSpecialListing(l);
      });
      const displayBase = String(parsedItem?.baseType || '').trim();
      exactCohortLabel = queriedWantsFoil
        ? (displayBase ? `Foil ${displayBase} listings` : 'Foil / Reliquary listings')
        : queriedWantsSpecial
          ? `${displayBase || 'Special variant'} (non-foil) listings`
          : (hasDifferentBases && displayBase ? `${displayBase} (non-foil) listings` : 'Standard (non-foil) listings');

      if (queriedWantsFoil) {
        if (foilListings.length === 0) {
          allSpecialOnly = false;
          warning = warning || `No Foil/Reliquary listings of ${parsedItem.name || 'this Unique'} were returned in this sample (only ordinary listings found).`;
          exactVariantSummary = null;
          summary = null;
        } else if (exactCohortListings.length === 0) {
          // Requested Foil base has zero exact matches — NEVER substitute another Foil base as an exact match!
          hasMixedVariants = true;
          warning = warning || `No exact Foil ${displayBase || 'matching-base'} listings of ${parsedItem.name || 'this Unique'} were returned in this sample (only other Foil/ordinary variants found).`;
          exactVariantSummary = null;
          summary = null;
        } else if (exactCohortListings.length < listings.length) {
          hasMixedVariants = true;
          warning = warning || `Top listings mix Foil/Reliquary and ordinary variants of ${parsedItem.name || 'this Unique'}.`;
          exactVariantSummary = summarizePriced(exactCohortListings);
          summary = exactVariantSummary;
        } else {
          exactVariantSummary = summarizePriced(exactCohortListings);
          summary = exactVariantSummary;
        }
      } else if (baseTypeBroadened || hasDifferentBases) {
        if (baseTypeBroadened || !queriedWantsSpecial) baseTypeBroadened = true;
        hasMixedVariants = hasDifferentBases || (foilListings.length > 0 && nonFoilListings.length > 0);
        if (!warning && hasDifferentBases) {
          warning = `Top listings mix multiple base types of ${parsedItem.name || 'this Unique'}.`;
        }
        if (exactCohortListings.length === 0) {
          if (foilListings.length > 0 && nonFoilListings.length === 0) {
            allSpecialOnly = true;
            warning = warning || `Top listings are all Foil/Reliquary variants of ${parsedItem.name || 'this Unique'} — no standard non-foil listings were returned in this sample.`;
          } else if (!queriedWantsSpecial && specialListings.length > 0 && normalListings.length === 0) {
            allSpecialOnly = true;
            warning = warning || `Top listings are all special/Foil variants of ${parsedItem.name || 'this Unique'} — no ordinary listings were returned in this sample.`;
          } else {
            warning = warning || `No exact ${parsedItem.baseType || 'matching'} non-foil listings of ${parsedItem.name || 'this Unique'} were returned in this sample.`;
          }
          exactVariantSummary = null;
          summary = null;
        } else {
          exactVariantSummary = summarizePriced(exactCohortListings);
          summary = exactVariantSummary;
          if (summary && baseTypeBroadened && exactCohortListings.length < listings.length) {
            summary.broadened = true;
          }
        }
      } else if (foilListings.length > 0 && nonFoilListings.length === 0) {
        allSpecialOnly = true;
        warning = warning || `Top listings are all Foil/Reliquary variants of ${parsedItem.name || 'this Unique'} — no standard non-foil listings were returned in this sample.`;
        summary = null;
        exactVariantSummary = null;
      } else if (!queriedWantsSpecial && specialListings.length > 0 && normalListings.length === 0) {
        allSpecialOnly = true;
        warning = warning || `Top listings are all Foil/special variants of ${parsedItem.name || 'this Unique'} — no ordinary listings were returned in this sample.`;
        summary = null;
        exactVariantSummary = null;
      } else if (foilListings.length > 0 && nonFoilListings.length > 0) {
        hasMixedVariants = true;
        warning = warning || `Top listings mix standard and Foil/Reliquary variants of ${parsedItem.name || 'this Unique'}.`;
        exactVariantSummary = summarizePriced(exactCohortListings.length ? exactCohortListings : nonFoilListings);
        summary = exactVariantSummary;
      } else if (!queriedWantsSpecial && specialListings.length > 0 && normalListings.length > 0) {
        hasMixedVariants = true;
        warning = warning || `Top listings mix ordinary and special-base variants of ${parsedItem.name || 'this Unique'}.`;
        exactVariantSummary = summarizePriced(normalListings);
        summary = exactVariantSummary;
      }
    } else {
      scoreWhisperPriceFixRisk(comparablePool, rateOpt);
      if (isNonUniqueManualQuery && comparablePool.length < listings.length) {
        warning = warning || 'Excluded Unique listings from Rare/Magic comparable median.';
      }
    }
    if (summary?.leftOut) {
      const count = summary.leftOut === 1 ? '1 listing in another currency is' : `${summary.leftOut} listings in other currencies are`;
      warning = [warning, `${count} not counted, because the exchange rate is not known.`].filter(Boolean).join(' ');
    }
    if (warning && summary && !exactVariantSummary) {
      exactVariantSummary = summary;
      exactCohortLabel = exactCohortLabel || 'Listings compared';
    }

    // Unified market-depth instant-buyout priceSummary for manual search parity (Fix #18)
    const instantConvertible = comparablePool
      .filter((l) => l.isInstantBuyout && typeof l.amount === 'number')
      .map((l) => ({ l, ex: toExaltedEquivalent(l.amount, l.currency, divineExaltedRate, currencyRatesMap) }))
      .filter((r) => r.ex !== null)
      .sort((a, b) => a.ex - b.ex);
    const uniqueManualSellers = [];
    const seenManualAcct = new Set();
    for (const r of instantConvertible) {
      const k = String(r.l.accountName || r.l.id).toLowerCase();
      if (seenManualAcct.has(k)) continue;
      seenManualAcct.add(k);
      uniqueManualSellers.push(r);
    }
    let priceSummary = null;
    if (uniqueManualSellers.length >= 3) {
      const windowSet = new Set(selection.windowIds || []);
      const windowRows = total > 20 ? uniqueManualSellers.filter((r) => windowSet.has(r.l.id)) : [];
      const bandRows = windowRows.length >= 4 ? windowRows : uniqueManualSellers;
      const mid = Math.floor(bandRows.length / 2);
      const likelyEx = total > 20
        ? (bandRows.length % 2 === 1 ? bandRows[mid].ex : (bandRows[mid - 1].ex + bandRows[mid].ex) / 2)
        : uniqueManualSellers[total >= 17 ? Math.min(2, uniqueManualSellers.length - 1) : (uniqueManualSellers.length === 3 ? 0 : 1)].ex;
      const fastEx = Math.min(likelyEx, uniqueManualSellers[0].ex);
      const patientEx = Math.max(likelyEx, bandRows[bandRows.length - 1].ex);
      priceSummary = {
        fastSellEx: Number(fastEx >= 1 ? fastEx.toFixed(2) : fastEx.toPrecision(2)),
        likelyPriceEx: Number(likelyEx >= 1 ? likelyEx.toFixed(2) : likelyEx.toPrecision(2)),
        patientAskEx: Number(patientEx >= 1 ? patientEx.toFixed(2) : patientEx.toPrecision(2)),
        sampleSize: uniqueManualSellers.length,
        totalFound: total,
      };
    }

    return {
      league,
      queryId,
      total,
      tradeUrl,
      summary,
      priceSummary,
      searchedCriteria,
      ...(exactVariantSummary ? { exactVariantSummary } : {}),
      ...(exactCohortLabel ? { exactCohortLabel } : {}),
      ...(baseTypeBroadened ? { baseTypeBroadened: true } : {}),
      ...(hasMixedVariants ? { hasMixedVariants: true } : {}),
      ...(allSpecialOnly ? { allSpecialOnly: true } : {}),
      ...(warning ? { warning } : {}),
      listings,
    };
  }

  getAutoPriceRateLimit() {
    return {
      retryAfterMs: Math.max(0, this.cooldownUntil - Date.now()),
      cooldownUntil: this.cooldownUntil,
      pacingUntil: this._pacingFor('search'),
      burst: this.getBurstState(),
    };
  }

  _mapAutoPriceComparable(entry, targetItem, { league, payload, tradeUrl, exactAnoint = '', allowFracturedPool = false, statsIndex = null }) {
    const { parsePoe2Item } = require('./item-parser');
    const { sameRarityAndState } = require('./rare-auto-pricer');
    const actual = entry?.item;
    const price = entry?.listing?.price;
    const parsedAmount = typeof price?.amount === 'number'
      ? price.amount
      : (typeof price?.amount === 'string' && price.amount.trim() ? Number(price.amount.trim()) : NaN);
    if (!actual || !price || !Number.isFinite(parsedAmount) || parsedAmount <= 0 ||
        typeof price.currency !== 'string' || !price.currency.trim()) return null;
    const rarity = tradeItemRarity(actual);
    if (!['Normal', 'Magic', 'Rare', 'Unique'].includes(rarity) || rarity.toLowerCase() !== String(targetItem.rarity).toLowerCase() || actual.identified === false) return null;
    const mirrored = Boolean(actual.mirrored || actual.duplicated);
    if (rarity === 'Rare' && mirrored && String(payload.query.filters?.misc_filters?.filters?.mirrored?.option) !== 'true') return null;
    if (Boolean(actual.twiceCorrupted) !== Boolean(targetItem.twiceCorrupted) || Boolean(actual.corrupted || actual.twiceCorrupted) !== Boolean(targetItem.corrupted) || mirrored !== Boolean(targetItem.mirrored)) return null;
    const baseType = cleanPoe2Markup(actual.baseType || actual.typeLine);
    if (!baseType || (payload.query.type && baseType.toLowerCase() !== String(payload.query.type).toLowerCase())) return null;
    const allocated = new Set(extractTradeItemModLines(actual.enchantMods).map((line) => cleanAllocationText(line).toLowerCase()));
    if (exactAnoint && !allocated.has(cleanAllocationText(exactAnoint).toLowerCase())) return null;
    const allocationNames = new Map((targetItem.mods || [])
      .filter((mod) => mod.type === 'enchant' && /^Allocates\s+/i.test(mod.text || '') && typeof mod.tradeStatId === 'string')
      .map((mod) => [mod.tradeStatId, cleanAllocationText(mod.text).toLowerCase()]));
    for (const group of payload.query.stats || []) {
      if (!['and', 'count'].includes(group.type)) continue;
      const filters = (group.filters || []).filter(filter => !filter.disabled);
      const known = filters.map(filter => allocationNames.get(filter.id));
      const present = known.filter(label => label && allocated.has(label)).length;
      if (group.type === 'and' && known.some(label => label && !allocated.has(label))) return null;
      // Unrelated numeric filters are scored separately. Require the part of a count group
      // that could not possibly have been met without one of these known anointments.
      const unverified = known.filter(label => !label).length;
      if (group.type === 'count' && present + unverified < (group.value?.min ?? 1)) return null;
    }
    const itemClass = cleanPoe2Markup(actual.itemClass || targetItem.itemClass);
    const wantedClass = itemClassToTradeCategory(targetItem.itemClass, targetItem.baseType);
    const actualClass = itemClassToTradeCategory(itemClass, baseType);
    if (wantedClass && actualClass && wantedClass !== actualClass) return null;
    const header = [itemClass ? `Item Class: ${itemClass}` : '', `Rarity: ${rarity}`,
      cleanPoe2Markup(actual.name), baseType].filter(Boolean);
    const propLines = (Array.isArray(actual.properties) ? actual.properties : [])
      .slice(0, 40).map(formatTradeItemProperty).filter(Boolean);
    const affixes = tradeItemAffixes(actual);
    const grantedSkills = (Array.isArray(actual.grantedSkills) ? actual.grantedSkills : []).map(formatTradeItemProperty).filter(Boolean);
    const taggedGroups = [
      ['implicit', [...extractTradeItemModLines(actual.implicitMods), ...grantedSkills]],
      ['enchant', extractTradeItemModLines(actual.enchantMods)],
      ['rune', extractTradeItemModLines(actual.runeMods)],
      ...AFFIX_ORIGINS.map((origin) => [origin, affixes[origin]]),
    ];
    const cultivated = Boolean(actual.mutated || actual.cultivated || (Array.isArray(actual.mutatedMods) && actual.mutatedMods.length));
    const flags = ['corrupted', 'mirrored', 'sanctified', 'desecrated', 'fractured', 'cultivated']
      .filter((key) => (key === 'mirrored' ? mirrored : key === 'cultivated' ? cultivated : actual[key] === true || affixes[key]?.length > 0));
    const rawBlocks = [
      header.join('\n'),
      ...propLines,
      Number.isInteger(actual.ilvl) && actual.ilvl > 0 ? `Item Level: ${actual.ilvl}` : '',
      ...taggedGroups.map(([tag, lines]) => tagPobMods(lines.slice(0, 30), tag).join('\n')),
      affixes.explicit.slice(0, 30).join('\n'),
      ...(actual.twiceCorrupted === true ? ['Twice Corrupted'] : []),
      ...flags.filter((flag) => flag !== 'corrupted' || !actual.twiceCorrupted).map((flag) => flag[0].toUpperCase() + flag.slice(1)),
    ].filter(Boolean);
    const raw = rawBlocks.join('\n--------\n');
    if (raw.length > 32768) return null;
    let item = parsePoe2Item(raw, { craftDetails: true });
    if (!item) return null;
    if (statsIndex?.size) item = this._matchItemModsUsingIndex(item, statsIndex, { matched: false });
    item.fracturedMods = affixes.fractured;
    if (cultivated) item.cultivated = true;
    if (!sameRarityAndState(targetItem, item, { allowFracturedPool })) return null;
    if (Array.isArray(actual.sockets)) {
      item.runeSockets = actual.sockets.length;
      const nonSkill = Array.isArray(actual.socketedItems)
        ? actual.socketedItems.filter((socketed) => socketed?.frameType !== 4)
        : null;
      const occupied = nonSkill ? nonSkill.map((socketed) => socketed?.socket) : null;
      const known = occupied && occupied.every((index) => Number.isInteger(index) && index >= 0 && index < actual.sockets.length) &&
        new Set(occupied).size === occupied.length;
      item.runeSocketOccupancyKnown = Boolean(known);
      item.filledRuneSockets = known ? occupied.length : null;
      if (nonSkill) {
        const names = [];
        let hasUnnamed = false;
        for (const s of nonSkill) {
          const nm = cleanPoe2Markup(s?.baseType || s?.typeLine || s?.name || '');
          if (nm) names.push(nm);
          else if (s && (s.baseType !== undefined || s.typeLine !== undefined || s.name !== undefined)) hasUnnamed = true;
        }
        if (names.length) item.socketables = names;
        if (hasUnnamed) item.hasUnnamedSocketable = true;
      }
    }
    const fee = Number(entry?.listing?.fee || 0);
    const accountName = typeof entry?.listing?.account?.name === 'string' ? entry.listing.account.name.trim().slice(0, 160) : '';
    const indexed = typeof entry?.listing?.indexed === 'string' && Number.isFinite(Date.parse(entry.listing.indexed))
      ? entry.listing.indexed : null;
    const previewItem = buildListingPreviewItem(actual, { fallbackItemClass: targetItem?.itemClass });
    return {
      id: entry.id,
      amount: parsedAmount,
      currency: price.currency.trim().slice(0, 80),
      indexed,
      ageLabel: formatAge(indexed),
      accountName,
      account: accountName,
      fee: fee > 0 ? fee : null,
      goldFee: fee > 0 ? fee : null,
      isInstantBuyout: payload.query.status?.option === 'securable' || fee > 0 || Boolean(entry?.listing?.hideout_token),
      tradeUrl: buildSellerListingTradeUrl({ league, baseQuery: payload.query, accountName, itemType: baseType, amount: parsedAmount, currency: price.currency, fallbackUrl: tradeUrl }),
      item,
      previewItem,
    };
  }

  async autoPriceItem(parsedItem, { league = 'Conquerors of Wraeclast', currencyRates, uniquePrices, uniqueCeilingIndex, tradeBrowserOnlyMode, signal } = {}) {
    const { isAutoPriceEligible, autoPriceSignature, debiasAndPriceComparables, mergeCurrencyRates, buildAutoPricePlan } = require('./rare-auto-pricer');
    throwIfAborted(signal);
    if (!isAutoPriceEligible(parsedItem) || typeof league !== 'string' || !league.trim() || league.length > 100) {
      const error = new Error('This item or league is not supported by the automatic price checker.');
      error.status = 400;
      throw error;
    }
    const browserOnly = Boolean(tradeBrowserOnlyMode || this.tradeBrowserOnlyMode || this.isBrowserOnly());
    if (browserOnly) {
      const category = itemClassToTradeCategory(parsedItem.itemClass, parsedItem.baseType);
      const plan = buildAutoPricePlan(parsedItem, { category, currencyRates, resolvedStatIds: this.statsIndex }) || { payload: { query: {} }, searchedCriteria: [] };
      const tradeUrl = buildZeroApiTradeUrl(league, plan.payload);
      return {
        available: false,
        browserOnly: true,
        band: { fastSellEx: null, fairMarketEx: null, patientAskEx: null, displayFast: 'Unavailable', displayFair: 'Unavailable', displayPatient: 'Unavailable', currencyUnit: 'unknown', fastSellDiv: null, fairMarketDiv: null, patientAskDiv: null },
        confidence: { level: 'red', label: 'No price', reason: '“Use the trade website only on this PC” is on — click Open on Trade ↗ to view listings.', sampleSize: 0, effectiveSampleSize: 0 },
        comparables: [],
        searchedCriteria: plan.searchedCriteria || [],
        queryMeta: { probesUsed: 0, totalFound: 0, tradeUrl, fromCache: false },
      };
    }

    const signature = autoPriceSignature(parsedItem, league);
    const cached = this.autoPriceCache.get(signature);
    const price = (found) => {
      found.rates = mergeCurrencyRates(currencyRates, found.rates);
      const { item, listings, queryMeta } = found;
      const rating = { currencyRates: found.rates, uniquePrices, uniqueCeilingIndex, queryMeta, nowMs: Date.now() };
      found.strictResult = debiasAndPriceComparables(item, found.strictListings, rating);
      found.result = listings === found.strictListings ? found.strictResult : debiasAndPriceComparables(item, listings, rating);
    };
    const reuse = (found) => {
      price(found);
      const copy = structuredClone(found.result);
      return { ...copy, queryMeta: { ...copy.queryMeta, fromCache: true, probesUsed: 0 } };
    };
    if (cached && Date.now() - cached.savedAt < AUTO_PRICE_TTL_MS) {
      this.autoPriceCache.delete(signature);
      this.autoPriceCache.set(signature, cached);
      return reuse(cached);
    }
    if (cached) this.autoPriceCache.delete(signature);
    let search = this.autoPriceInFlight.get(signature);
    const isShared = Boolean(search);
    if (!search) {
      if (this.autoPriceInFlight.size >= AUTO_PRICE_IN_FLIGHT_LIMIT) {
        const error = new Error('Automatic price checker is busy. Retry shortly.');
        error.status = 429;
        error.retryAfterMs = 1000;
        throw error;
      }
      const controller = new AbortController();
      const task = this._findAutoPriceListings(parsedItem, { league, currencyRates, signal: controller.signal }).then((found) => {
        price(found);
        if (found.cacheable) {
          this.autoPriceCache.set(signature, found);
          while (this.autoPriceCache.size > AUTO_PRICE_CACHE_LIMIT) {
            this.autoPriceCache.delete(this.autoPriceCache.keys().next().value);
          }
        }
        return found;
      });
      search = { controller, task, waiting: 0 };
      this.autoPriceInFlight.set(signature, search);
    }
    search.waiting += 1;
    try {
      const found = await orAborted(search.task, signal);
      return isShared ? reuse(found) : structuredClone(found.result);
    } finally {
      search.waiting -= 1;
      if (!search.waiting) {
        this.autoPriceInFlight.delete(signature);
        search.controller.abort();
      }
    }
  }

  /** Fix #7: Strict 1 Keypress = at most 1 /search + 1 /fetch (<=10 IDs). ZERO automatic second search! */
  async _findAutoPriceListings(parsedItem, { league, currencyRates, signal }) {
    const { buildAutoPricePlan, describeAutoPriceSearch, selectMarketDepthIds } = require('./rare-auto-pricer');
    const [index, resolvedBase] = await Promise.all([this._ensureStatsIndex({ signal }), this.resolveCanonicalBaseType(parsedItem, { signal })]);
    const matchedItem = this._matchItemModsUsingIndex({ ...parsedItem, mods: parsedItem.mods || [] }, index, resolvedBase);
    const queryItem = resolvedBase.catalogLoaded && !resolvedBase.matched ? { ...matchedItem, baseType: '' } : matchedItem;
    const category = itemClassToTradeCategory(matchedItem.itemClass, matchedItem.baseType);
    const plan = buildAutoPricePlan(queryItem, { category, currencyRates, resolvedStatIds: index });
    const primary = plan?.payload;
    if (!primary?.query || (!primary.query.type && !primary.query.filters?.type_filters?.filters?.category?.option)) {
      const error = new Error('No verified base or equipment category is available for this item.');
      error.status = 400;
      throw error;
    }

    let probesUsed = 0;
    const statCatalogUnavailable = !index.size;
    const cacheable = !statCatalogUnavailable;
    const searchUrl = `${POE2_TRADE_API}/search/poe2/${encodeURIComponent(league)}`;
    const safeQueryId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,4096}$/.test(value);
    const safeId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);

    let searchRes;
    try {
      searchRes = await this._fetchJson(searchUrl, {
        method: 'POST', body: JSON.stringify(primary), signal,
      }, { maxAttempts: 1, onAttempt: () => { probesUsed += 1; } });
    } catch (err) {
      if (err && !err.tradeUrl) err.tradeUrl = buildZeroApiTradeUrl(league, primary);
      throw err;
    }
    if (!safeQueryId(searchRes?.id) || !Array.isArray(searchRes?.result)) throw new Error(UNREADABLE_ANSWER);

    const allIds = [...new Set(searchRes.result.filter(safeId))].slice(0, 100);
    const totalFound = Number.isSafeInteger(searchRes.total) && searchRes.total >= 0 ? Math.max(searchRes.total, allIds.length) : allIds.length;
    const tradeUrl = `${POE2_TRADE_WEB}/${encodeURIComponent(league)}/${encodeURIComponent(searchRes.id)}`;
    const selection = selectMarketDepthIds(allIds, totalFound);
    const fetchIds = selection.fetchIds;
    const fetchedIds = new Set(fetchIds);
    let listings = [];

    if (fetchIds.length) {
      const fetchUrl = `${POE2_TRADE_API}/fetch/${fetchIds.join(',')}?query=${encodeURIComponent(searchRes.id)}&realm=poe2`;
      let fetched;
      try {
        fetched = await this._fetchJson(fetchUrl, { signal });
        if (!Array.isArray(fetched?.result)) throw new Error(UNREADABLE_ANSWER);
      } catch (err) {
        if (err && !err.tradeUrl) err.tradeUrl = tradeUrl;
        throw err;
      }
      const remaining = new Set(fetchIds);
      listings = fetched.result
        .filter((entry) => remaining.delete(entry?.id))
        .map((entry) => this._mapAutoPriceComparable(entry, matchedItem, { league, payload: primary, tradeUrl, statsIndex: index }))
        .filter(Boolean);
    }

    const { disclosure, driverKeys } = describeAutoPriceSearch(matchedItem, plan, primary.query, totalFound);
    return {
      queryId: searchRes.id,
      ids: allIds,
      fetchedIds,
      windowIds: selection.windowIds,
      totalFound,
      strictTotalFound: totalFound,
      plan,
      pricedQuery: primary,
      item: matchedItem,
      league,
      index,
      widerStep: 0,
      listings,
      strictListings: listings,
      queryMeta: {
        probesUsed,
        usedOnlineFallback: false,
        usedRelaxedFallback: false,
        usedCoreFallback: disclosure.baseOnlyFallback,
        statCatalogUnavailable,
        disclosure,
        driverKeys,
        searchedCriteria: plan.searchedCriteria,
        windowIds: selection.windowIds,
        fromCache: false,
        totalFound,
        tradeUrl,
        rateLimitNote: '',
        widerStep: 0,
      },
      savedAt: Date.now(),
      cacheable,
    };
  }

  /**
   * Fix #7 & #9: Explicit user-clicked `Look wider` — strictly 1 action per click:
   * - If strict result had >= 8 good comparables & unfetched IDs remain -> 0 searches + 1 fetch (<=10 IDs).
   * - Else -> advance widerStep via buildLookWiderQuery -> 1 search + 1 fetch (<=10 IDs),
   *   enforcing 10x match-explosion stop rule and non-replacement rule!
   */
  async lookWiderAutoPrice(parsedItem, { league = 'Conquerors of Wraeclast', currencyRates, uniquePrices, uniqueCeilingIndex, tradeBrowserOnlyMode, signal } = {}) {
    const {
      isAutoPriceEligible, autoPriceSignature, buildAutoPricePlan, buildLookWiderQuery,
      describeAutoPriceSearch, selectMarketDepthIds, debiasAndPriceComparables, mergeCurrencyRates,
    } = require('./rare-auto-pricer');
    throwIfAborted(signal);
    if (!isAutoPriceEligible(parsedItem)) {
      const error = new Error('This item is not supported by Look wider.');
      error.status = 400;
      throw error;
    }
    const browserOnly = Boolean(tradeBrowserOnlyMode || this.tradeBrowserOnlyMode || this.isBrowserOnly());
    if (browserOnly) {
      const plan = buildAutoPricePlan(parsedItem, { statsIndex: this.statsIndex });
      const tradeUrl = plan?.payload ? buildZeroApiTradeUrl(league, plan.payload) : null;
      return {
        available: false,
        browserOnly: true,
        queryMeta: { probesUsed: 0, totalFound: 0, tradeUrl, fromCache: false },
        widerDescription: '“Use the trade website only on this PC” is on — click Open on Trade to inspect wider listings.',
      };
    }
    const signature = autoPriceSignature(parsedItem, league);
    const cached = this.autoPriceCache.get(signature);
    if (!cached || Date.now() - cached.savedAt >= AUTO_PRICE_TTL_MS) {
      // Strictly 1 search + 1 fetch per click even if cache expired: refresh baseline and stop here.
      const baseline = await this.autoPriceItem(parsedItem, { league, currencyRates, uniquePrices, uniqueCeilingIndex, tradeBrowserOnlyMode: false, signal });
      return {
        ...baseline,
        widerAction: 'baseline-refreshed',
        widerDescription: 'Original search expired; refreshed baseline search (1 search + 1 fetch). Click Look wider again to broaden.',
      };
    }
    const rates = mergeCurrencyRates(currencyRates, cached.rates);
    cached.rates = rates;
    cached.strictResult = debiasAndPriceComparables(cached.item, cached.strictListings, {
      currencyRates: rates, uniquePrices, uniqueCeilingIndex, queryMeta: cached.queryMeta, nowMs: Date.now(),
    });
    const strictGood = cached.strictResult?.confidence?.sampleSize || 0;
    const unfetched = (cached.ids || []).filter((id) => !cached.fetchedIds.has(id)).slice(0, 10);

    // Branch A: >= 8 good comparables & unfetched IDs remain -> 0 searches + 1 fetch (<=10 IDs)!
    if (strictGood >= 8 && unfetched.length > 0 && cached.queryId) {
      const tradeUrl = cached.queryMeta.tradeUrl;
      const fetchUrl = `${POE2_TRADE_API}/fetch/${unfetched.join(',')}?query=${encodeURIComponent(cached.queryId)}&realm=poe2`;
      const fetched = await this._fetchJson(fetchUrl, { signal });
      if (!Array.isArray(fetched?.result)) throw new Error(UNREADABLE_ANSWER);
      const remaining = new Set(unfetched);
      const more = fetched.result
        .filter((entry) => remaining.delete(entry?.id))
        .map((entry) => this._mapAutoPriceComparable(entry, cached.item, { league, payload: cached.pricedQuery, tradeUrl, statsIndex: cached.index }))
        .filter(Boolean);
      for (const id of unfetched) cached.fetchedIds.add(id);
      const byId = new Map(cached.listings.map((l) => [l.id, l]));
      for (const row of more) if (!byId.has(row.id)) byId.set(row.id, row);
      cached.listings = [...byId.values()];
      const updated = debiasAndPriceComparables(cached.item, cached.listings, {
        currencyRates: rates,
        uniquePrices,
        uniqueCeilingIndex,
        queryMeta: { ...cached.queryMeta, probesUsed: 0, maxComparables: 10 },
        nowMs: Date.now(),
      });
      cached.result = updated;
      return {
        ...updated,
        widerAction: 'more-listings',
        widerDescription: `Loaded ${more.length} additional listing(s) from the same search (0 extra searches)`,
      };
    }

    // Branch B: Advance widerStep by 1 -> 1 search + 1 fetch (<=10 IDs)
    const nextWider = buildLookWiderQuery(cached.item, cached.plan, (cached.widerStep || 0) + 1);
    if (!nextWider) {
      return {
        ...structuredClone(cached.strictResult),
        widerExhausted: true,
        widerDescription: 'No safer way to widen this search without losing defining stats or item states.',
      };
    }

    const searchUrl = `${POE2_TRADE_API}/search/poe2/${encodeURIComponent(league)}`;
    let probesUsed = 0;
    const searchRes = await this._fetchJson(searchUrl, {
      method: 'POST', body: JSON.stringify(nextWider.payload), signal,
    }, { maxAttempts: 1, onAttempt: () => { probesUsed += 1; } });
    const safeQueryId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,4096}$/.test(value);
    const safeId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
    if (!safeQueryId(searchRes?.id) || !Array.isArray(searchRes?.result)) throw new Error(UNREADABLE_ANSWER);

    const newIds = [...new Set(searchRes.result.filter(safeId))].slice(0, 100);
    const newTotalFound = Number.isSafeInteger(searchRes.total) && searchRes.total >= 0 ? Math.max(searchRes.total, newIds.length) : newIds.length;
    const widerTradeUrl = `${POE2_TRADE_WEB}/${encodeURIComponent(league)}/${encodeURIComponent(searchRes.id)}`;

    // 10x match-explosion stop rule!
    if (cached.strictTotalFound > 0 && newTotalFound > cached.strictTotalFound * 10) {
      cached.widerStep = nextWider.widerStep;
      return {
        ...structuredClone(cached.strictResult),
        widerDiscarded: true,
        widerStep: nextWider.widerStep,
        widerTotalFound: newTotalFound,
        widerTradeUrl,
        widerDescription: nextWider.stepDescription,
        widerReason: `Widening (${nextWider.stepDescription}) expanded matches from ${cached.strictTotalFound} to ${newTotalFound} (>10x), so the broader price was discarded.`,
      };
    }

    const selection = selectMarketDepthIds(newIds, newTotalFound);
    let widerListings = [];
    if (selection.fetchIds.length) {
      const fetchUrl = `${POE2_TRADE_API}/fetch/${selection.fetchIds.join(',')}?query=${encodeURIComponent(searchRes.id)}&realm=poe2`;
      const fetched = await this._fetchJson(fetchUrl, { signal });
      if (!Array.isArray(fetched?.result)) throw new Error(UNREADABLE_ANSWER);
      const remaining = new Set(selection.fetchIds);
      widerListings = fetched.result
        .filter((entry) => remaining.delete(entry?.id))
        .map((entry) => this._mapAutoPriceComparable(entry, cached.item, { league, payload: nextWider.payload, tradeUrl: widerTradeUrl, allowFracturedPool: nextWider.widerStep === 4, statsIndex: cached.index }))
        .filter(Boolean);
    }

    const { disclosure, driverKeys } = describeAutoPriceSearch(cached.item, cached.plan, nextWider.payload.query, newTotalFound);
    const widerCriteria = extractSearchedCriteria({
      query: nextWider.payload.query,
      selectedMods: (cached.item.mods || []).map((m) => ({ ...m, enabled: true })),
      statsIndex: cached.index,
    });
    const widerResult = debiasAndPriceComparables(cached.item, widerListings, {
      currencyRates: rates,
      uniquePrices,
      uniqueCeilingIndex,
      allowFracturedPool: nextWider.widerStep === 4,
      queryMeta: {
        probesUsed,
        usedRelaxedFallback: true,
        usedBroadenedBaseFallback: nextWider.widerStep === 3,
        usedCoreFallback: disclosure.baseOnlyFallback,
        disclosure,
        driverKeys,
        searchedCriteria: widerCriteria,
        windowIds: selection.windowIds,
        totalFound: newTotalFound,
        tradeUrl: widerTradeUrl,
        widerStep: nextWider.widerStep,
        maxComparables: 10,
      },
      nowMs: Date.now(),
    });
    cached.widerStep = nextWider.widerStep;

    // Non-replacement rule: if strict search had >= 3 good comparables, return wider result beside strict!
    if (strictGood >= 3 && cached.strictResult?.available) {
      return {
        ...structuredClone(cached.strictResult),
        widerAction: 'wider-comparison',
        widerStep: nextWider.widerStep,
        widerDescription: nextWider.stepDescription,
        widerComparison: widerResult,
      };
    }

    return {
      ...widerResult,
      widerAction: 'wider-search',
      widerStep: nextWider.widerStep,
      widerDescription: nextWider.stepDescription,
    };
  }

  /**
   * Fix #15: Explicit `Check this anoint` — strictly 1 search + 1 fetch (<=10 IDs).
   * Applies result ONLY if >= 8 good listings match.
   */
  async checkAnointAutoPrice(parsedItem, { league = 'Conquerors of Wraeclast', currencyRates, uniquePrices, uniqueCeilingIndex, notable = '', tradeBrowserOnlyMode, signal } = {}) {
    const {
      isAutoPriceEligible, buildAutoPricePlan, resolveAnointment, resolveAnointRecipeCost,
      describeAutoPriceSearch, selectMarketDepthIds, debiasAndPriceComparables,
    } = require('./rare-auto-pricer');
    throwIfAborted(signal);
    if (!isAutoPriceEligible(parsedItem)) {
      const error = new Error('This item is not supported by anoint price checking.');
      error.status = 400;
      throw error;
    }
    const browserOnly = Boolean(tradeBrowserOnlyMode || this.tradeBrowserOnlyMode || this.isBrowserOnly());
    if (browserOnly) {
      const plan = buildAutoPricePlan(parsedItem, { statsIndex: this.statsIndex });
      const tradeUrl = plan?.payload ? buildZeroApiTradeUrl(league, plan.payload) : null;
      return {
        applied: false,
        browserOnly: true,
        notable: notable || '',
        reason: '“Use the trade website only on this PC” is on — click Open on Trade to inspect anointed listings.',
        tradeUrl,
      };
    }
    const [index, resolvedBase] = await Promise.all([this._ensureStatsIndex({ signal }), this.resolveCanonicalBaseType(parsedItem, { signal })]);
    const matchedItem = this._matchItemModsUsingIndex({ ...parsedItem, mods: parsedItem.mods || [] }, index, resolvedBase);
    const queryItem = resolvedBase.catalogLoaded && !resolvedBase.matched ? { ...matchedItem, baseType: '' } : matchedItem;
    const category = itemClassToTradeCategory(matchedItem.itemClass, matchedItem.baseType);
    const plan = buildAutoPricePlan(queryItem, { category, currencyRates, resolvedStatIds: index });
    if (!plan?.payload?.query) {
      const error = new Error('Could not build anoint comparison search.');
      error.status = 400;
      throw error;
    }

    const enchantLine = notable
      ? (/^Allocates\s+/i.test(notable) ? notable : `Allocates ${notable}`)
      : (matchedItem.mods || []).find((m) => m.type === 'enchant' && /^Allocates\s+/i.test(m.text))?.text || '';
    if (!enchantLine) {
      const error = new Error('No anointment was found on this item.');
      error.status = 400;
      throw error;
    }
    const resolved = resolveAnointment(enchantLine, index, 'enchant');
    const rec = resolveAnointRecipeCost(enchantLine, currencyRates);
    const anointFilter = resolved
      ? { id: resolved.tradeStatId, ...(resolved.tradeStatOption != null ? { value: { option: resolved.tradeStatOption } } : {}) }
      : (rec?.optionId != null ? { id: `${rec.enchantStatId || 'enchant.stat_2954116742'}|${rec.optionId}` } : null);
    if (!anointFilter) {
      const error = new Error(`Could not resolve Trade stat ID for "${enchantLine}".`);
      error.status = 400;
      throw error;
    }

    const anointPayload = JSON.parse(JSON.stringify(plan.payload));
    const andGroup = anointPayload.query.stats.find((g) => g.type === 'and') || (anointPayload.query.stats.unshift({ type: 'and', filters: [] }), anointPayload.query.stats[0]);
    andGroup.filters.unshift(anointFilter);

    const searchUrl = `${POE2_TRADE_API}/search/poe2/${encodeURIComponent(league)}`;
    let probesUsed = 0;
    const searchRes = await this._fetchJson(searchUrl, {
      method: 'POST', body: JSON.stringify(anointPayload), signal,
    }, { maxAttempts: 1, onAttempt: () => { probesUsed += 1; } });
    const safeQueryId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,4096}$/.test(value);
    const safeId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
    if (!safeQueryId(searchRes?.id) || !Array.isArray(searchRes?.result)) throw new Error(UNREADABLE_ANSWER);

    const allIds = [...new Set(searchRes.result.filter(safeId))].slice(0, 100);
    const totalFound = Number.isSafeInteger(searchRes.total) && searchRes.total >= 0 ? Math.max(searchRes.total, allIds.length) : allIds.length;
    const tradeUrl = `${POE2_TRADE_WEB}/${encodeURIComponent(league)}/${encodeURIComponent(searchRes.id)}`;
    const selection = selectMarketDepthIds(allIds, totalFound);
    let listings = [];
    if (selection.fetchIds.length) {
      const fetchUrl = `${POE2_TRADE_API}/fetch/${selection.fetchIds.join(',')}?query=${encodeURIComponent(searchRes.id)}&realm=poe2`;
      const fetched = await this._fetchJson(fetchUrl, { signal });
      if (!Array.isArray(fetched?.result)) throw new Error(UNREADABLE_ANSWER);
      const remaining = new Set(selection.fetchIds);
      listings = fetched.result
        .filter((entry) => remaining.delete(entry?.id))
        .map((entry) => this._mapAutoPriceComparable(entry, matchedItem, { league, payload: anointPayload, tradeUrl, exactAnoint: enchantLine, statsIndex: index }))
        .filter(Boolean);
    }

    const { disclosure, driverKeys } = describeAutoPriceSearch(matchedItem, plan, anointPayload.query, totalFound);
    const searchedCriteria = extractSearchedCriteria({
      query: anointPayload.query,
      selectedMods: (matchedItem.mods || []).map((m) => ({ ...m, enabled: true })),
      statsIndex: index,
    });
    const result = debiasAndPriceComparables(matchedItem, listings, {
      currencyRates,
      uniquePrices,
      uniqueCeilingIndex,
      queryMeta: {
        probesUsed,
        disclosure,
        driverKeys,
        searchedCriteria,
        windowIds: selection.windowIds,
        totalFound,
        tradeUrl,
      },
      nowMs: Date.now(),
    });

    const goodCount = result.confidence?.sampleSize || 0;
    if (goodCount < 8) {
      return {
        applied: false,
        notable: enchantLine.replace(/^Allocates\s+/i, '').trim(),
        sampleSize: goodCount,
        totalFound,
        tradeUrl,
        reason: `Only ${goodCount} good anointed comparable(s) matched (need at least 8 to apply anoint pricing).`,
      };
    }

    return {
      applied: true,
      notable: enchantLine.replace(/^Allocates\s+/i, '').trim(),
      ...result,
    };
  }

  // Recheck the fetched affixes, including continuation pages. A seller may
  // have changed an item since Trade indexed it.
  _requiredAllocations(query, specs = []) {
    const filters = (query?.stats || []).filter(group => group.type === 'and')
      .flatMap(group => group.filters || []).filter(f => !f.disabled && /^(?:enchant|explicit)\.stat_2954116742\|/.test(f.id));
    if (!filters.length) return [];
    const names = new Map();
    for (const spec of specs) {
      const label = [spec?.text, spec?.template].map(cleanAllocationText).find(text => /^Allocates\s+/i.test(text));
      const id = String(spec?.tradeStatId || spec?.id).trim().toLowerCase();
      if (label) names.set(id, label);
      else if (/^explicit\.stat_2954116742\|/.test(id) && (spec.text || spec.template)) {
        names.set(id, cleanAllocationText('Allocates ' + (spec.text || spec.template)));
      }
    }
    for (const rows of this.statsIndex?.values() || []) {
      for (const row of rows) if (/\.stat_2954116742\|/.test(row.id)) names.set(row.id, cleanAllocationText(row.text));
    }
    return filters.map(f => ({ enchant: f.id.startsWith('enchant.'), name: names.get(f.id) || f.id }));
  }

  _matchesAllocations(baseQuery, allocations) {
    const sockets = socketBounds(baseQuery);
    return item => {
      if (!allocations.length && !sockets) return true;
      const explicit = extractTradeItemModLines(item?.explicitMods).map(cleanAllocationText);
      const enchants = extractTradeItemModLines(item?.enchantMods).map(cleanAllocationText);
      if (sockets) {
        const count = explicit.map(line => line.match(/^Allocates (\d+) Sinister (?:Jewel )?sockets?$/i)?.[1]).find(Boolean);
        if (!count || Number(count) < sockets.min || Number(count) > sockets.max) return false;
      }
      return allocations.every(({ enchant, name }) => (enchant ? enchants : explicit).some(line => line.toLowerCase() === name.toLowerCase()));
    };
  }

  _mapFetchedUpgradeEntries(entries = [], { actualSearchUrl = '', baseQuery = null, allocationSpecs = [], anointBudget, divineExaltedRate, currencyRatesMap, buyoutOnly = false, usedRelaxedSearch = false, usedStatlessFallback = false, unresolvedTargetMods = [], league = 'Conquerors of Wraeclast' } = {}) {
    const allocations = this._requiredAllocations(baseQuery, allocationSpecs);
    const matches = this._matchesAllocations(baseQuery, allocations);
    const cleanUnresolved = Array.isArray(unresolvedTargetMods) ? unresolvedTargetMods.filter(Boolean) : [];
    const needsAnoint = usedRelaxedSearch && baseQuery?.filters?.misc_filters?.filters?.corrupted?.option === 'false';
    return (entries || []).filter(entry => {
      const item = entry?.item;
      if (needsAnoint && (!item || item.corrupted || item.twiceCorrupted || item.mirrored || item.duplicated || item.sanctified || item.unmodifiable)) return false;
      if ((needsAnoint || allocations.length || socketBounds(baseQuery) || /^voices$/i.test(baseQuery?.name)) && !hasListingPrice(entry)) return false;
      if (needsAnoint && !baseQuery.name && tradeItemRarity(item) === 'Unique') return false;
      if (anointBudget) {
        const present = new Set(extractTradeItemModLines(item.enchantMods).map(line => cleanAllocationText(line).toLowerCase()));
        const missing = anointBudget.prices.filter(p => !present.has(p.name));
        // Recipe prices and allowances are in ex. Revalue them and the
        // listing with the same current rate on every continuation.
        const rate = toExaltedEquivalent(1, anointBudget.currency, divineExaltedRate, currencyRatesMap);
        const recipeEx = missing.reduce((sum, p) => sum + p.costEx, 0);
        if (recipeEx && !rate) return false;
        const recipes = recipeEx ? recipeEx / rate : 0;
        const reserve = missing.length ? Math.max(recipes, anointBudget.quote) : 0;
        const { amount, currency } = entry.listing.price;
        const cost = tradeCurrencyId(currency) === anointBudget.currency ? Number(amount)
          : rate && toExaltedEquivalent(amount, currency, divineExaltedRate, currencyRatesMap) / rate;
        const finished = cost + reserve;
        const credit = rate ? anointBudget.creditEx / rate : 0;
        if (!(cost > 0) || finished > (anointBudget.limit + credit) * (1 + 1e-9) || finished < anointBudget.floor * (1 - 1e-9)) return false;
      }
      return entry && matches(item) && withinSearchCap(entry, baseQuery, divineExaltedRate, currencyRatesMap);
    }).map((entry) => {
      const price = entry?.listing?.price || null;
      const fee = Number(entry?.listing?.fee || 0);
      // A search for Instant Buyout returns nothing else, so its listings need no further proof.
      const isInstantBuyout = buyoutOnly || fee > 0 || Boolean(entry?.listing?.hideout_token);
      const onlineObj = entry?.listing?.account?.online;
      const onlineStatus = !onlineObj ? 'offline' : (onlineObj.status ? String(onlineObj.status).toLowerCase() : 'online');
      const itemObj = entry?.item || {};
      const rarityLabel = tradeItemRarity(itemObj) || 'Rare';
      const isUniqueObj = rarityLabel === 'Unique';
      const propLines = (itemObj.properties || []).map(formatTradeItemProperty).filter(Boolean);
      const reqLines = (itemObj.requirements || []).map(formatTradeItemProperty).filter(Boolean);
      const enchantLines = extractTradeItemModLines(itemObj.enchantMods);
      const implicitLines = extractTradeItemModLines(itemObj.implicitMods);
      const runeLines = extractTradeItemModLines(itemObj.runeMods);
      const bondedLines = extractTradeItemModLines(itemObj.bondedMods);
      const { fractured: fracturedLines, desecrated: desecratedLines, crafted: craftedLines, sanctified: sanctifiedLines, explicit: explicitLines } = tradeItemAffixes(itemObj);
      const scourgeLines = extractTradeItemModLines(itemObj.scourgeMods);
      const dedupeLines = (arr) => {
        const seen = new Set();
        return arr.filter((ln) => {
          const k = ln.toLowerCase();
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        });
      };
      const allDisplayedMods = dedupeLines([...fracturedLines, ...explicitLines, ...desecratedLines, ...craftedLines, ...sanctifiedLines, ...bondedLines, ...scourgeLines]);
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
      const scourgeSet = new Set(scourgeLines.map((ln) => ln.toLowerCase()));
      const dedupedExplicitLines = explicitLines.filter((ln) => !scourgeSet.has(ln.toLowerCase()));
      const modSection = dedupeLines([
        ...tagPobMods(fracturedLines, 'fractured'),
        ...dedupedExplicitLines,
        ...tagPobMods(desecratedLines, 'desecrated'),
        ...tagPobMods(craftedLines, 'crafted'),
        ...sanctifiedLines,
        ...scourgeLines,
      ]);
      if (modSection.length) rawBlocks.push(modSection.join('\n'));
      if (itemObj.corrupted) rawBlocks.push('Corrupted');
      const rawItemText = rawBlocks.join('\n--------\n');

      const accountName = entry?.listing?.account?.name || '';
      const rawSellerType = cleanPoe2Markup(itemObj.baseType || itemObj.typeLine);
      const isSpecialVariantBase = /\b(?:runemastered|runeforged|cultivated|replica)\b/i.test(rawSellerType);
      const sellerTradeUrl = buildSellerListingTradeUrl({
        league,
        baseQuery,
        amount: price?.amount,
        currency: price?.currency,
        accountName,
        itemName: cleanPoe2Markup(itemObj.name),
        itemType: isSpecialVariantBase ? '' : rawSellerType,
        isUnique: isUniqueObj,
        clearType: isSpecialVariantBase,
        fallbackUrl: actualSearchUrl,
      });

      return {
        id: entry.id,
        itemName: [cleanPoe2Markup(itemObj.name), cleanPoe2Markup(itemObj.typeLine)].filter(Boolean).join(' ').trim() || 'PoE 2 Item',
        baseType: rawSellerType,
        rarity: rarityLabel,
        isFoil: isFoilTradeItem(itemObj),
        ilvl: itemObj.ilvl || null,
        corrupted: Boolean(itemObj.corrupted),
        amount: price ? price.amount : null,
        currency: price ? price.currency : 'unpriced',
        priceType: price ? price.type : '',
        priceText: price ? `${price.amount} ${price.currency}` : 'Unpriced',
        isInstantBuyout,
        goldFee: fee > 0 ? fee : null,
        whisper: entry?.listing?.whisper || '',
        accountName,
        onlineStatus,
        indexed: entry?.listing?.indexed || null,
        seller: entry?.listing?.account?.lastCharacterName || accountName || 'Seller',
        age: formatAge(entry?.listing?.indexed),
        explicitMods: allDisplayedMods.slice(0, 7),
        implicitMods: implicitLines.slice(0, 2),
        rawItemText,
        tradeUrl: sellerTradeUrl || actualSearchUrl,
        sellerTradeUrl,
        relaxed: usedRelaxedSearch,
        statlessFallback: usedStatlessFallback,
        ...(cleanUnresolved.length ? { unresolvedTargetMods: [...cleanUnresolved] } : {}),
      };
    });
  }

  _registerContinuation(queryId, { allowedIds = [], league = 'Conquerors of Wraeclast', tradeMode = 'both', anchorEx = null, variantAnchors = null, baseQuery = null, allocationSpecs = [], buyoutOnly = false, usedRelaxedSearch = false, usedStatlessFallback = false, unresolvedTargetMods = [], continuationToken = '', anointBudget, omittedAnointments } = {}) {
    if (!queryId || !allowedIds.length) return false;
    if (!this._continuationCache) this._continuationCache = new Map();
    if (!this._continuationByToken) this._continuationByToken = new Map();
    const now = Date.now();
    for (const [k, v] of this._continuationCache.entries()) {
      if (now - v.createdAt > 30 * 60 * 1000 && !v.pendingIds.size) this._continuationCache.delete(k);
    }
    for (const [k, v] of this._continuationByToken.entries()) {
      if (now - v.createdAt > 30 * 60 * 1000 && !v.pendingIds.size) this._continuationByToken.delete(k);
    }
    const cleanToken = String(continuationToken || '').trim();
    const meta = {
      league,
      tradeMode: String(tradeMode || 'both').toLowerCase(),
      anchorEx: Number.isFinite(Number(anchorEx)) && Number(anchorEx) > 0 ? Number(anchorEx) : null,
      variantAnchors, anointBudget, omittedAnointments,
      baseQuery, allocationSpecs,
      buyoutOnly: Boolean(buyoutOnly),
      usedRelaxedSearch: Boolean(usedRelaxedSearch),
      usedStatlessFallback: Boolean(usedStatlessFallback),
      unresolvedTargetMods: Array.isArray(unresolvedTargetMods) ? [...unresolvedTargetMods] : [],
      createdAt: now,
    };
    if (cleanToken) {
      if (!this._continuationByToken.has(cleanToken) && this._continuationByToken.size >= 400) {
        const oldestKey = [...this._continuationByToken].find(([, value]) => !value.pendingIds.size)?.[0];
        if (oldestKey) this._continuationByToken.delete(oldestKey);
        else return false;
      }
      this._continuationByToken.set(cleanToken, {
        queryId,
        pendingIds: new Set(),
        allowedIds: new Set(allowedIds),
        ...meta,
      });
    }
    const existing = this._continuationCache.get(queryId);
    if (!existing && this._continuationCache.size >= 200) {
      const oldestKey = [...this._continuationCache].find(([, value]) => !value.pendingIds.size)?.[0];
      if (oldestKey) this._continuationCache.delete(oldestKey);
      else return false;
    }
    const continuation = existing || { pendingIds: new Set(), allowedIdQueue: new Map(), allowedIds: new Set() };
    if (!(continuation.allowedIdQueue instanceof Map)) {
      continuation.allowedIdQueue = new Map();
    }
    for (const id of allowedIds) {
      if (!continuation.allowedIdQueue.has(id)) continuation.allowedIdQueue.set(id, []);
      continuation.allowedIdQueue.get(id).push(meta);
      continuation.allowedIds.add(id);
    }
    Object.assign(continuation, {
      ...meta,
      // Preserve broadened provenance if any earlier registration sharing this queryId was broadened.
      usedRelaxedSearch: Boolean(existing?.usedRelaxedSearch || meta.usedRelaxedSearch),
      usedStatlessFallback: Boolean(existing?.usedStatlessFallback || meta.usedStatlessFallback),
    });
    this._continuationCache.set(queryId, continuation);
    return true;
  }

  async fetchMoreUpgradeListings({
    queryId = '',
    ids = [],
    continuationToken = '',
    league = 'Conquerors of Wraeclast',
    divineExaltedRate = null,
    currencyRatesMap = null,
    tradeMode = 'both',
    ninjaAnchorEx = null,
    minBurstTokens = 0,
    signal,
  } = {}) {
    const cleanQid = String(queryId || '').trim();
    const cleanToken = String(continuationToken || '').trim();
    const rawIds = [...new Set((Array.isArray(ids) ? ids : [])
      .map((x) => String(x || '').trim())
      .filter((x) => /^[a-z0-9]{8,128}$/i.test(x)))]
      .slice(0, 10);
    if (!cleanQid || !/^[a-z0-9_-]{1,4096}$/i.test(cleanQid) || !rawIds.length) {
      return { ok: false, error: 'Invalid Trade pagination parameters.', listings: [] };
    }
    const tokenCont = cleanToken ? (this._continuationByToken?.get(cleanToken) || null) : null;
    if (cleanToken) {
      if (!tokenCont || tokenCont.queryId !== cleanQid || Date.now() - tokenCont.createdAt > 30 * 60 * 1000) {
        if (tokenCont && !tokenCont.pendingIds.size) this._continuationByToken?.delete(cleanToken);
        return { ok: false, expired: true, error: 'This Trade search expired — click Shop & Generate Plan for fresh live listings.', listings: [] };
      }
    }
    const useTokenCont = Boolean(cleanToken && tokenCont);
    const cont = useTokenCont ? tokenCont : (this._continuationCache?.get(cleanQid) || null);
    if (!cont || Date.now() - cont.createdAt > 30 * 60 * 1000) {
      if (useTokenCont && !cont?.pendingIds.size) this._continuationByToken?.delete(cleanToken);
      else if (!useTokenCont && !cont?.pendingIds.size) this._continuationCache?.delete(cleanQid);
      return { ok: false, expired: true, error: 'This Trade search expired — click Shop & Generate Plan for fresh live listings.', listings: [] };
    }
    if (rawIds.some((id) => cont.pendingIds.has(id))) {
      return { ok: false, error: 'These Trade listings are already loading. Retry when the current request finishes.', listings: [] };
    }
    const cleanIds = rawIds.filter((id) => cont.allowedIds.has(id));
    if (!cleanIds.length) {
      return { ok: true, relaxed: cont.usedRelaxedSearch, statlessFallback: cont.usedStatlessFallback, listings: [] };
    }
    // Resolve per-card provenance (exact when token-scoped, or per-ID FIFO entry when queryId-shared)
    const firstIdMeta = !useTokenCont && cont.allowedIdQueue instanceof Map
      ? (cont.allowedIdQueue.get(cleanIds[0])?.[0] || null)
      : null;
    const effMeta = firstIdMeta || cont;
    // Reserve IDs during the fetch. A failed request releases the reservation and leaves IDs retryable.
    for (const id of cleanIds) cont.pendingIds.add(id);
    const effLeague = effMeta.league || league;
    const effMode = effMeta.tradeMode || String(tradeMode || 'both').toLowerCase();
    const { usedRelaxedSearch, usedStatlessFallback, unresolvedTargetMods = [], anchorEx, variantAnchors, baseQuery, buyoutOnly } = effMeta;
    const actualSearchUrl = `${POE2_TRADE_WEB}/${encodeURIComponent(effLeague)}/${encodeURIComponent(cleanQid)}`;
    const fetchUrl = `${POE2_TRADE_API}/fetch/${cleanIds.join(',')}?query=${encodeURIComponent(cleanQid)}&realm=poe2`;
    try {
      const fetchRes = await this._fetchJson(fetchUrl, { signal }, { minBurstTokens });
      if (!Array.isArray(fetchRes?.result)) throw new Error('PoE 2 Trade sent an invalid listing response. Try again later.');
      const selected = new Set(cleanIds);
      let listings = this._mapFetchedUpgradeEntries(fetchRes.result.filter(entry => selected.delete(entry?.id)), {
        actualSearchUrl,
        baseQuery, allocationSpecs: effMeta.allocationSpecs, anointBudget: effMeta.anointBudget, divineExaltedRate, currencyRatesMap,
        buyoutOnly,
        usedRelaxedSearch,
        usedStatlessFallback,
        unresolvedTargetMods,
        league: effLeague,
      });
      const rateOpt = { divineExaltedRate, currencyRatesMap, ninjaAnchorEx };
      if (variantAnchors) scoreVariantsApart(listings, { ...rateOpt, anchors: variantAnchors });
      else scoreWhisperPriceFixRisk(listings, { ...rateOpt, instantBuyoutLikelyEx: anchorEx });
      if (effMode === 'instant') listings = listings.filter((l) => l.isInstantBuyout);
      else if (effMode === 'whisper') listings = listings.filter((l) => !l.isInstantBuyout);
      for (const id of cleanIds) {
        if (!useTokenCont && cont.allowedIdQueue instanceof Map) {
          const q = cont.allowedIdQueue.get(id);
          if (Array.isArray(q) && q.length > 1) {
            q.shift();
          } else {
            cont.allowedIdQueue.delete(id);
            cont.allowedIds.delete(id);
          }
        } else {
          cont.allowedIds.delete(id);
        }
      }
      return { ok: true, relaxed: usedRelaxedSearch, statlessFallback: usedStatlessFallback, unresolvedTargetMods, listings,
        ...(effMeta.omittedAnointments?.length && { omittedAnointments: effMeta.omittedAnointments }) };
    } finally {
      for (const id of cleanIds) cont.pendingIds.delete(id);
    }
  }

  /**
   * Live shopping search for Build Advisor upgrades (supports Uniques, Rare blueprints with target stats,
   * budget min/max caps, Trade purchase mode filtering, and Whisper-Only Price-Fix Risk scoring!).
   */
  async searchUpgradeListing({
    requiredLevel = null,
    league = 'Conquerors of Wraeclast',
    uniqueName = '',
    category = '',
    baseType = '',
    title = '',
    targetMods = [],
    targetStats = [],
    anointmentPrices = new Map(),
    anointReserveEx = 0,
    recipeReserve = 0,
    requireFinished = false,
    maxPrice = null,
    minPrice = null,
    priceCurrency = 'exalted',
    minDps = null,
    equipmentFilters = null,
    tradeMode = 'both',
    divineExaltedRate = null,
    currencyRatesMap = null,
    minBurstTokens = 0,
    signal,
  } = {}) {
    const baseOpts = {
      requiredLevel,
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
      statsIndex: this.statsIndex,
      tradeMode,
    };
    // Whether the price cap is usable does not depend on the stat list, so check it before any network call.
    let primaryPayload = buildUpgradeTradeQuery(baseOpts);
    if (primaryPayload.insufficientBudget) {
      return {
        league,
        queryId: '',
        total: 0,
        tradeUrl: null,
        relaxed: false,
        statlessFallback: false,
        insufficientBudget: true,
        unresolvedTargetMods: primaryPayload.unresolvedTargetMods,
        listings: [],
        extraListingIds: [],
      };
    }
    baseOpts.statsIndex = await this._ensureStatsIndex({ signal, minBurstTokens });
    primaryPayload = buildUpgradeTradeQuery(baseOpts);
    const price = primaryPayload.query.filters.trade_filters?.filters?.price;
    // The budget already covers the finished amulet. If the catalog
    // cannot resolve the anointment, only the bare price is safe.
    const jewel = /^Megalomaniac$/i.test(uniqueName) || /^jewel/.test(category);
    const omittedAnointments = jewel ? [] : primaryPayload.unresolvedTargetMods.map(cleanAllocationText)
      .filter(text => /^(?:Allocates\s+|enchant\.stat_2954116742\|)/i.test(text));
    if (omittedAnointments.length) requireModifiable(primaryPayload.query);
    if (omittedAnointments.length && requireFinished) return { insufficientBudget: true, listings: [], extraListingIds: [] };
    if (omittedAnointments.length && price?.max) {
      const rate = toExaltedEquivalent(1, price.option, divineExaltedRate, currencyRatesMap);
      const missingEx = omittedAnointments.reduce((sum, name) =>
        sum + (anointmentPrices.get(name.replace(/^Allocates\s+/i, '').toLowerCase()) || 0), 0);
      const reserve = Math.max(recipeReserve, rate ? (missingEx - anointReserveEx) / rate : 0);
      if (price.max <= reserve) return { insufficientBudget: true, listings: [], extraListingIds: [] };
      price.max -= reserve;
      if (price.min > reserve) price.min -= reserve;
      else delete price.min;
      baseOpts.maxPrice = price.max;
      baseOpts.minPrice = price.min;
    }
    const fullFilterUrl = buildTradeSearchUrl({ league, prebuiltQuery: primaryPayload });

    const runSearch = async (payload) => {
      const url = `${POE2_TRADE_API}/search/poe2/${encodeURIComponent(league)}`;
      // Post ONLY official PoE2 Trade fields { query, sort } — never internal bookkeeping counters!
      return this._fetchJson(url, { method: 'POST', body: JSON.stringify({ query: payload.query, sort: payload.sort }), signal }, { minBurstTokens });
    };

    const usedQuery = primaryPayload.query;
    const buyoutOnly = usedQuery.status.option === 'securable';
    const searchRes = await runSearch(primaryPayload);
    const statFiltersCount = primaryPayload?.query?.stats?.[0]?.filters?.length || 0;
    const unresolvedTargetMods = Array.isArray(primaryPayload?.unresolvedTargetMods) ? primaryPayload.unresolvedTargetMods : [];
    const requestedModCount = Number(primaryPayload?.requestedModCount || 0);
    const allRequestedUnresolved = Boolean(!uniqueName && requestedModCount > 0 && statFiltersCount === 0 && !Object.keys(primaryPayload?.query?.filters?.equipment_filters?.filters || {}).length);
    const usedStatlessFallback = allRequestedUnresolved;
    const usedRelaxedSearch = Boolean(omittedAnointments.length || allRequestedUnresolved || (!uniqueName && unresolvedTargetMods.length > 0));
    const allocationSpecs = [targetMods, targetStats].filter(Array.isArray).flat()
      .filter(m => /\.stat_2954116742\|/.test(m?.id)).map(({ id, text, template }) => ({ id, text, template }));
    return this._upgradePages({ league, tradeMode, uniqueName, omittedAnointments, allocationSpecs, usedQuery, sort: primaryPayload.sort,
      buyoutOnly, usedRelaxedSearch, usedStatlessFallback, unresolvedTargetMods, fullFilterUrl,
      searchRes, signal, divineExaltedRate, currencyRatesMap, minBurstTokens: Math.max(0, minBurstTokens - 1) });
  }

  async _upgradePages({ league, tradeMode, uniqueName, omittedAnointments = [], allocationSpecs, usedQuery, sort,
    buyoutOnly, usedRelaxedSearch, usedStatlessFallback, unresolvedTargetMods, fullFilterUrl,
    searchRes, signal, divineExaltedRate, currencyRatesMap, minBurstTokens = 0 }) {
    const allIds = [...new Set((Array.isArray(searchRes?.result) ? searchRes.result : []).filter(id => typeof id === 'string' && /^[a-z0-9_-]{1,128}$/i.test(id)))];
    const fetchPage = async () => {
      const queryId = typeof searchRes?.id === 'string' && /^[a-z0-9_-]{1,4096}$/i.test(searchRes.id) ? searchRes.id : '';
      if (!queryId || !Array.isArray(searchRes?.result)) throw new Error(UNREADABLE_ANSWER);
      const total = Number.isSafeInteger(searchRes.total) && searchRes.total >= 0 ? Math.max(searchRes.total, allIds.length) : allIds.length;
      // Keep the full exact search available before relaxing an anointment.
      const ids = allIds.slice(0, 10);
      const extraListingIds = allIds.slice(10, exactVariant && !omittedAnointments.length ? 100 : 30);
      const actualSearchUrl = queryId
        ? `${POE2_TRADE_WEB}/${encodeURIComponent(league)}/${encodeURIComponent(queryId)}`
        : fullFilterUrl;
      const tradeUrl = queryId && !usedStatlessFallback ? actualSearchUrl : fullFilterUrl;

      if (!ids.length) return { queryId, total, tradeUrl: omittedAnointments.length
        ? buildTradeSearchUrl({ league, prebuiltQuery: { query: usedQuery, sort } }) : fullFilterUrl,
        listings: [], extraListingIds: [] };

      const fetchUrl = `${POE2_TRADE_API}/fetch/${ids.join(',')}?query=${encodeURIComponent(queryId)}&realm=poe2`;
      const fetchRes = await this._fetchJson(fetchUrl, { signal }, { minBurstTokens });
      if (!Array.isArray(fetchRes?.result)) throw new Error(UNREADABLE_ANSWER);
      const pending = new Set(ids);
      const listings = this._mapFetchedUpgradeEntries(fetchRes.result.filter(entry => pending.delete(entry?.id)), {
        actualSearchUrl,
        baseQuery: usedQuery, allocationSpecs, divineExaltedRate, currencyRatesMap,
        buyoutOnly,
        usedRelaxedSearch,
        usedStatlessFallback,
        unresolvedTargetMods,
        league,
      });
      return { queryId, total, tradeUrl, listings, extraListingIds };
    };
    const required = this._requiredAllocations(usedQuery, allocationSpecs);
    const exactVariant = required.length > 0 || Boolean(socketBounds(usedQuery));
    const requiredNotables = required.filter(f => !f.enchant).map(f => f.name);
    const mode = String(tradeMode || 'both').toLowerCase();
    const usable = row => (uniqueName || row.rarity !== 'Unique')
      && (mode === 'instant' ? row.isInstantBuyout : mode !== 'whisper' || !row.isInstantBuyout);
    const retryExactPage = required.some(f => f.enchant) && !requiredNotables.length;
    const firstPage = async () => {
      try {
        return await fetchPage();
      } catch (error) {
        throwIfAborted(signal);
        if (error.status === 429 || (!retryExactPage && !omittedAnointments.length) || !allIds.length ||
          typeof searchRes?.id !== 'string' || !/^[a-z0-9_-]{1,4096}$/i.test(searchRes.id)) throw error;
        const relaxed = omittedAnointments.length > 0;
        return { queryId: searchRes.id, total: searchRes.total || searchRes.result.length,
          tradeUrl: relaxed ? buildTradeSearchUrl({ league, prebuiltQuery: { query: usedQuery, sort } }) : fullFilterUrl,
          listings: [], extraListingIds: allIds.slice(0, relaxed ? 30 : 100), incomplete: true };
      }
    };
    const page = await firstPage();
    const { queryId, total, tradeUrl } = page;
    let { listings, extraListingIds } = page;
    if (!uniqueName) {
      // Rare / non-unique upgrade searches must never return Unique items!
      listings = listings.filter((l) => String(l?.rarity || '').toLowerCase() !== 'unique');
    }
    const anchorOf = (rows) => {
      const cheapestBySeller = new Map();
      for (const row of rows) {
        if (row.isInstantBuyout !== true) continue;
        const value = toExaltedEquivalent(row.amount, row.currency, divineExaltedRate, currencyRatesMap);
        if (!(value > 0)) continue;
        const seller = String(row.accountName || row.seller || row.id || '').toLowerCase();
        if (!seller) continue;
        cheapestBySeller.set(seller, Math.min(value, cheapestBySeller.get(seller) ?? Infinity));
      }
      const sorted = [...cheapestBySeller.values()].sort((a, b) => a - b);
      if (!sorted.length) return null;
      const middle = Math.floor(sorted.length / 2);
      return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
    };
    let variantAnchors = null;
    if (uniqueName) {
      scoreVariantsApart(listings, { divineExaltedRate, currencyRatesMap });
      variantAnchors = Object.fromEntries([...groupByVariant(listings)].map(([key, rows]) => [key, anchorOf(rows)]));
    } else {
      scoreWhisperPriceFixRisk(listings, { divineExaltedRate, currencyRatesMap });
    }
    const page1Anchor = anchorOf(listings);
    let continuationToken = '';
    if (extraListingIds.length) {
      this._contTokenSeq = (this._contTokenSeq || 0) + 1;
      continuationToken = `ct_${Date.now().toString(36)}_${this._contTokenSeq}`;
      if (!this._registerContinuation(queryId, {
        allowedIds: extraListingIds,
        league,
        tradeMode,
        anchorEx: page1Anchor,
        variantAnchors,
        baseQuery: usedQuery, allocationSpecs, omittedAnointments,
        buyoutOnly,
        usedRelaxedSearch,
        usedStatlessFallback,
        unresolvedTargetMods,
        continuationToken,
      })) {
        extraListingIds = [];
        continuationToken = '';
      }
    }
    listings = listings.filter(usable);

    return {
      league,
      queryId,
      continuationToken,
      requiredNotables, omittedAnointments,
      ...(page.incomplete && { incomplete: true }),
      total,
      tradeUrl,
      relaxed: usedRelaxedSearch,
      statlessFallback: usedStatlessFallback,
      unresolvedTargetMods,
      listings,
      extraListingIds,
    };
  }
}

module.exports = {
  namedAllocation,
  Poe2TradeClient,
  TRADE_CATEGORY_IDS,
  normalizeKey,
  toExaltedEquivalent,
  toTradeCategory,
  scoreWhisperPriceFixRisk,
  buildSellerListingTradeUrl,
  encodeTradeQueryToken,
  buildZeroApiTradeUrl,
  isAllowedOfficialTradeUrl,
};

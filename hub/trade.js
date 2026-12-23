const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { ensureDir, atomicWriteJson } = require('./config');
const { EQUIPMENT_CATEGORIES, equipmentCategory } = require('./item-parser');
const { tradeCurrencyId, exaltedRateFromMap, buildUpgradeTradeQuery, buildTradeSearchUrl, inferDesiredStatScope, pickStatCandidate } = require('./pob-parser');

const POE2_TRADE_API = 'https://www.pathofexile.com/api/trade2';
const POE2_TRADE_WEB = 'https://www.pathofexile.com/trade2/search/poe2';
const { version } = require('../package.json');
const USER_AGENT = `OAuth poe2-companion/${version} (contact: https://github.com/mistapitts/poe2-companion-public)`;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const AUTO_PRICE_TTL_MS = 10 * 60 * 1000;
const AUTO_PRICE_CACHE_LIMIT = 100;
const AUTO_PRICE_IN_FLIGHT_LIMIT = 32;

function cleanPoe2Markup(s) {
  return String(s || '')
    .replace(/\[[^|\]]+\|([^\]]+)\]/g, '$1')
    .replace(/\[([^\]]+)\]/g, '$1')
    .trim();
}

function formatTradeItemProperty(pr) {
  if (!pr || typeof pr !== 'object') return '';
  const rawName = cleanPoe2Markup(pr.name);
  const vals = (Array.isArray(pr.values) ? pr.values : []).map((v) => cleanPoe2Markup(Array.isArray(v) ? v[0] : v));
  if (rawName.includes('{0}') || pr.displayMode === 3) {
    return rawName.replace(/\{(\d+)\}/g, (_, idx) => vals[Number(idx)] ?? '').trim();
  }
  const joined = vals.filter(Boolean).join(', ');
  return joined ? `${rawName}: ${joined}` : rawName;
}

function extractTradeItemModLines(arr) {
  return (Array.isArray(arr) ? arr : [])
    .filter((m) => !(m && typeof m === 'object' && m.disabled === true))
    .map((m) => cleanPoe2Markup(typeof m === 'string' ? m : (m?.description || m?.text || '')))
    .filter(Boolean);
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

/**
 * Builds a native PoE 2 Trade search URL pre-filtered to a specific seller account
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
 * Multi-signal Whisper-Only Price-Fixing Likelihood Scorer (0–98%, heuristic estimate).
 * Instant Buyout listings (fee > 0 / hideout_token) cannot be price-fixed (anyone can teleport & buy), so they return null.
 * Evaluates whisper-only listings against like-for-like seller clusters without letting outliers or small samples hide fair listings.
 * A listing whose currency has no verified exchange rate is only compared with others priced in that same currency.
 */
function scoreWhisperPriceFixRisk(
  listings = [],
  { divineExaltedRate = null, nowMs = Date.now(), ninjaAnchorEx = null, marketAnchorEx = null, currencyRatesMap = null } = {}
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
    const indexedMs = l.indexed ? Date.parse(l.indexed) : NaN;
    const ageMin = Number.isFinite(indexedMs) ? Math.max(0, (nowMs - indexedMs) / 60000) : null;
    const acctKey = String(l.accountName || l.seller || `row_${idx}`).trim().toLowerCase();
    if (!groups.has(unit)) groups.set(unit, []);
    groups.get(unit).push({ l, price: priceEx ?? Number(l.amount), ageMin, acctKey });
  });
  for (const [unit, rows] of groups) {
    // Market anchors are in Exalted, so they say nothing about a group that cannot be converted.
    const anchors = unit === 'ex' ? { ninjaAnchor: ninjaAnchorEx, marketAnchor: marketAnchorEx } : {};
    scoreComparablePrices(rows, { unit, partial: groups.size > 1, ...anchors });
  }
  return listings;
}

// `price` is in `unit`: Exalted, or the shared currency of a group that cannot be converted.
function scoreComparablePrices(enriched, { unit, partial, ninjaAnchor = null, marketAnchor = null }) {
  // Deduplicate by seller account (cheapest listing per seller) so 1 fixer spamming 4 listings cannot skew the baseline!
  const cheapestBySeller = new Map();
  const cheapestWhisperBySeller = new Map();
  let instantCount = 0;
  let minInstant = null;
  let nonCorruptedCount = 0;
  for (const row of enriched) {
    if (row.l.isInstantBuyout) {
      instantCount += 1;
      if (minInstant === null || row.price < minInstant) minInstant = row.price;
    }
    if (!row.l.corrupted) nonCorruptedCount += 1;
    const prev = cheapestBySeller.get(row.acctKey);
    if (prev === undefined || row.price < prev) cheapestBySeller.set(row.acctKey, row.price);
    if (!row.l.isInstantBuyout) {
      const prevW = cheapestWhisperBySeller.get(row.acctKey);
      if (prevW === undefined || row.price < prevW) cheapestWhisperBySeller.set(row.acctKey, row.price);
    }
  }

  const uniqueSellerPrices = Array.from(cheapestBySeller.values()).sort((a, b) => a - b);
  const uniqueSellers = uniqueSellerPrices.length;
  const whisperSellerPrices = Array.from(cheapestWhisperBySeller.values()).sort((a, b) => a - b);
  const uniqueWhisperSellers = whisperSellerPrices.length;

  // 65th percentile of unique sellers — immune to 1–3 price fixers sitting at the bottom. With only 2–3 sellers this
  // is the lower median (NEVER the max!), so one 500ex outlier cannot hide normal 50-55ex sellers!
  const peerAnchor = uniqueSellerPrices[Math.floor((uniqueSellers - 1) * 0.65)];

  // If 3+ distinct Whisper sellers already form a tight like-for-like Whisper cluster (e.g. 10-13 ex),
  // never let overpriced merchant listings (e.g. 100-105 ex) override the Whisper baseline!
  const whisperMedian = uniqueWhisperSellers >= 3
    ? whisperSellerPrices[Math.floor((uniqueWhisperSellers - 1) * 0.5)]
    : null;
  const whisperClusterTight = Boolean(
    uniqueWhisperSellers >= 3 &&
    whisperMedian &&
    whisperSellerPrices[uniqueWhisperSellers - 1] <= whisperSellerPrices[0] * 1.5
  );

  let anchor = peerAnchor;
  if (Number.isFinite(Number(marketAnchor)) && Number(marketAnchor) > 0) {
    anchor = Number(marketAnchor);
  } else if (whisperClusterTight) {
    anchor = whisperMedian;
  } else if (
    instantCount >= 2 &&
    minInstant > anchor &&
    (uniqueWhisperSellers <= 2 || minInstant <= anchor * 2.5)
  ) {
    anchor = minInstant;
  }
  if (Number.isFinite(Number(ninjaAnchor)) && Number(ninjaAnchor) > 0 && uniqueSellers < 4 && !marketAnchor) {
    anchor = Math.min(Math.max(anchor, Number(ninjaAnchor)), Number(ninjaAnchor) * 1.5);
  }

  const instantShare = instantCount / enriched.length;
  const nonCorruptedShare = nonCorruptedCount / enriched.length;

  // With part of the page not comparable, a price that has no other seller to stand next to gets no estimate at all.
  const nothingToCompare = partial && uniqueSellers < 2 && !marketAnchor;
  for (const row of enriched) {
    const l = row.l;
    if (l.isInstantBuyout || nothingToCompare) {
      l.priceFixRisk = null;
      continue;
    }

    const reasons = [];
    let score = 4; // Baseline floor for any whisper-only trade
    let strongSignalCount = 0;
    const price = row.price;
    const undercutRatio = Math.max(0, (anchor - price) / anchor);
    const undercutPct = Math.round(undercutRatio * 100);

    // Count how many listings in the cheap tier belong to this same account (multi-listing price wall)
    const sellerCheapCount = enriched.filter((other) =>
      other.acctKey === row.acctKey &&
      !other.l.isInstantBuyout &&
      (other.price <= price * 1.2 || other.price <= anchor * 0.85)
    ).length;

    // 1. Undercut vs. deduplicated market anchor (0–38 pts)
    if (undercutRatio >= 0.55) {
      score += 38;
      strongSignalCount += 1;
      reasons.push(`Listed ${undercutPct}% below market cluster (~${anchor >= 10 ? Math.round(anchor) : Number(anchor.toPrecision(2))} ${unit})`);
    } else if (undercutRatio >= 0.40) {
      score += 28;
      strongSignalCount += 1;
      reasons.push(`Listed ${undercutPct}% below market cluster (~${anchor >= 10 ? Math.round(anchor) : Number(anchor.toPrecision(2))} ${unit})`);
    } else if (undercutRatio >= 0.25) {
      score += 18;
      strongSignalCount += 1;
      reasons.push(`Undercuts market cluster by ${undercutPct}%`);
    } else if (undercutRatio >= 0.15) {
      score += 10;
      reasons.push(`Slightly below market cluster (-${undercutPct}%)`);
    } else if (undercutRatio >= 0.08) {
      score += 4;
    }

    // 2. Survival time while undercut — real underpriced items sell in seconds/minutes (0–24 pts, or -8 if <5m fresh)
    if (row.ageMin !== null && (undercutRatio >= 0.12 || sellerCheapCount >= 2)) {
      if (row.ageMin >= 1440) {
        score += 24;
        strongSignalCount += 1;
        reasons.push(`Still unsold after ${l.age || '24h+'} while undercut`);
      } else if (row.ageMin >= 360) {
        score += 19;
        strongSignalCount += 1;
        reasons.push(`Still unsold after ${l.age || '6h+'} while undercut`);
      } else if (row.ageMin >= 120) {
        score += 14;
        strongSignalCount += 1;
        reasons.push(`Unsold for ${l.age || '2h+'} despite low price`);
      } else if (row.ageMin >= 45) {
        score += 9;
        reasons.push(`Unsold for ${l.age || '45m+'} while undercut`);
      } else if (row.ageMin >= 15) {
        score += 4;
      } else if (row.ageMin < 5) {
        score -= 8;
        reasons.push('Fresh listing (<5m old) — may be a real bargain');
      }
    }

    // 3. Same-seller price wall (0–24 pts)
    if (sellerCheapCount >= 3) {
      score += 24;
      strongSignalCount += 1;
      reasons.push(`Same seller holds ${sellerCheapCount} of the cheapest listings`);
    } else if (sellerCheapCount === 2) {
      score += 14;
      strongSignalCount += 1;
      reasons.push('Same seller holds 2 of the cheapest listings');
    }

    // 4. Price cliff to next distinct seller (0–12 pts)
    if (undercutRatio >= 0.15) {
      const nextDistinct = enriched
        .filter((o) => o.acctKey !== row.acctKey && o.price > price)
        .sort((a, b) => a.price - b.price)[0];
      if (nextDistinct) {
        const jump = nextDistinct.price / price;
        if (jump >= 1.75) {
          score += 12;
          strongSignalCount += 1;
          reasons.push(`Next real seller jumps ${jump.toFixed(1)}x higher`);
        } else if (jump >= 1.35) {
          score += 6;
          reasons.push(`Price jumps ${jump.toFixed(1)}x at the next seller`);
        }
      }
    }

    // 5. Seller online/AFK/DND status (0–12 pts)
    const st = String(l.onlineStatus || '').toLowerCase();
    if (st === 'dnd') {
      score += 12;
      strongSignalCount += 1;
      reasons.push('Seller is DND (cannot receive whispers)');
    } else if (st === 'afk' && (undercutRatio >= 0.12 || sellerCheapCount >= 2)) {
      score += 7;
      reasons.push('Seller is AFK while undercutting');
    } else if (st === 'offline') {
      score += 8;
      reasons.push('Seller appears offline');
    }

    // 6. Whisper-only outlier in an Instant-Buyout market (0–10 pts — never fires on a tight multi-seller Whisper cluster!)
    if (!whisperClusterTight && instantShare >= 0.35 && undercutRatio >= 0.18) {
      score += 10;
      reasons.push('Whisper-only undercut in a mostly Instant-Buyout market');
    }

    // 7. Exact-price (~price) undercut sitting stale (+3 pts)
    if (l.priceType === '~price' && undercutRatio >= 0.30 && row.ageMin !== null && row.ageMin >= 60) {
      score += 3;
    }

    // 8. False-positive mitigations (corrupted bricks, low-value items, non-undercuts, small samples)
    if (l.corrupted && nonCorruptedShare >= 0.6 && undercutRatio >= 0.15) {
      score -= 14;
      reasons.push('Corrupted item — discount may be a real brick/roll penalty');
    }
    if (unit === 'ex' && anchor < 3 && sellerCheapCount < 3) {
      score -= 12;
      score = Math.min(score, 35);
      reasons.push('Low-value item (<3 ex) — rarely price-fixed');
    }
    if (undercutRatio < 0.08 && sellerCheapCount < 2) {
      score = Math.min(score, st === 'dnd' ? 25 : 18);
      if (!reasons.length) reasons.push('Priced near normal market cluster');
    }
    const effectiveSampleSize = marketAnchor ? Math.max(uniqueSellers, 4) : uniqueSellers;
    if (effectiveSampleSize < 4) {
      score = Math.min(score, effectiveSampleSize < 2 ? (st === 'dnd' ? 40 : 30) : 55);
      reasons.push('Small seller sample (<4 sellers) — heuristic estimate capped');
    }
    if (partial) reasons.unshift('No verified exchange rate for some listings — not compared with those');

    const finalScore = Math.max(2, Math.min(98, Math.round(score)));
    const level = finalScore >= 60 ? 'high' : finalScore >= 30 ? 'medium' : 'low';
    const likelyFixed = finalScore >= 70 && effectiveSampleSize >= 4 && strongSignalCount >= 2;
    l.priceFixRisk = {
      score: finalScore,
      level,
      likelyFixed,
      reasons: reasons.slice(0, 5),
      anchorEx: unit === 'ex' ? Number(anchor.toPrecision(6)) : null,
      listingEx: unit === 'ex' ? Number(price.toPrecision(6)) : null,
    };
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

function itemClassToTradeCategory(itemClass = '') {
  const cls = String(itemClass || '').toLowerCase();
  if (!cls) return null;
  if (/relic/.test(cls)) return 'sanctum.relic';
  if (/waystone/.test(cls)) return 'map.waystone';
  if (/tablet/.test(cls)) return 'map.tablet';
  if (/\bjewels?\b/.test(cls)) return 'jewel';
  if (/life flask/.test(cls)) return 'flask.life';
  if (/mana flask/.test(cls)) return 'flask.mana';
  if (/charm/.test(cls)) return 'flask.charm';
  return equipmentCategory(cls);
}

const TRADE_CATEGORY_IDS = [
  ...EQUIPMENT_CATEGORIES.map(([id]) => id), 'weapon.one', 'weapon.onemelee', 'weapon.twomelee', 'weapon.ranged', 'weapon.caster',
  'armour', 'accessory', 'jewel', 'flask', 'flask.life', 'flask.mana',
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

class Poe2TradeClient {
  constructor(cacheDir) {
    this.cacheDir = path.resolve(cacheDir);
    ensureDir(this.cacheDir);
    this.leaguesCache = null;
    this.statsIndex = null; // Map<normalizedTemplate, Array<{id, text, type}>>
    this.itemsCatalog = null; // { exactMap: Map<lower, {type, groupId}>, entries: Array<{type, lower, groupId, len}> }
    this.cooldownUntil = 0; // Shared rate-limit cooldown so callers fail fast instead of hammering GGG 429s!
    this.pacingUntil = 0; // Proactive pacing timestamp derived from GGG X-Rate-Limit-* headers
    this.autoPriceCache = new Map();
    this.autoPriceInFlight = new Map();
  }

  _updateRateLimitsFromHeaders(headers) {
    if (!headers || typeof headers.get !== 'function') return;
    const ruleNames = new Set([
      'ip',
      'account',
      ...String(headers.get('x-rate-limit-rules') || '').toLowerCase().split(',').map((name) => name.trim()).filter((name) => /^[a-z0-9-]+$/.test(name)),
    ]);
    let nextWaitMs = 0;
    for (const ruleName of ruleNames) {
      const limitHdr = headers.get(`x-rate-limit-${ruleName}`);
      const stateHdr = headers.get(`x-rate-limit-${ruleName}-state`);
      if (!limitHdr || !stateHdr) continue;
      const rules = String(limitHdr).split(',').map((s) => s.trim().split(':').map(Number));
      const states = String(stateHdr).split(',').map((s) => s.trim().split(':').map(Number));
      for (const [curHits, statePeriodSec, penaltySec] of states) {
        if (Number.isFinite(penaltySec) && penaltySec > 0) {
          nextWaitMs = Math.max(nextWaitMs, penaltySec * 1000);
          continue;
        }
        const [maxHits, periodSec] = rules.find(([, period]) => period === statePeriodSec) || [];
        if (Number.isFinite(maxHits) && Number.isFinite(periodSec) && Number.isFinite(curHits) && maxHits > 0 && periodSec > 0) {
          // Proactively pace BEFORE hitting the ceiling so Shopper batches don't trip 429s!
          if (curHits >= maxHits) {
            nextWaitMs = Math.max(nextWaitMs, periodSec * 1000);
          } else if (curHits >= maxHits - 1) {
            nextWaitMs = Math.max(nextWaitMs, Math.ceil((periodSec * 1000) / maxHits));
          }
        }
      }
    }
    if (nextWaitMs > 0) {
      this.pacingUntil = Math.max(this.pacingUntil, Date.now() + nextWaitMs);
    }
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

  _rateLimitError() {
    const retryAfterMs = Math.max(0, this.cooldownUntil - Date.now());
    const err = new Error(`PoE2 Trade API HTTP 429: rate limit cooldown active (${Math.ceil(retryAfterMs / 1000)}s remaining)`);
    err.status = 429;
    err.retryAfterMs = retryAfterMs;
    return err;
  }

  async _waitForRateLimit(signal) {
    // Another in-flight response may extend either deadline during a wait.
    // Fail fast with an actionable rate-limit message if GGG requires a long cooldown (>15s, e.g. 300s)!
    const MAX_SILENT_PACE_WAIT_MS = 15000;
    for (;;) {
      const now = Date.now();
      if (now < this.cooldownUntil) throw this._rateLimitError();
      const paceMs = this.pacingUntil - now;
      if (paceMs <= 0) return;
      if (paceMs > MAX_SILENT_PACE_WAIT_MS) {
        const err = new Error(`PoE2 Trade API HTTP 429: Trade rate limit requires waiting ${Math.ceil(paceMs / 1000)}s before the next search.`);
        err.status = 429;
        err.retryAfterMs = paceMs;
        throw err;
      }
      await waitFor(paceMs, signal);
    }
  }

  async _fetchJson(url, options = {}, limits = {}) {
    try {
      return await this._requestJson(url, options, limits);
    } finally {
      // However a cancelled request ended (a dropped connection, a rate limit, even data), its caller gets an AbortError.
      throwIfAborted(options.signal);
    }
  }

  async _requestJson(url, options, { maxAttempts = 2, onAttempt } = {}) {
    const { signal } = options;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      await this._waitForRateLimit(signal);
      throwIfAborted(signal);
      if (onAttempt) onAttempt();
      const res = await fetch(url, {
        ...options,
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/json',
          ...(options.body ? { 'Content-Type': 'application/json' } : {}),
          ...(options.headers || {}),
        },
      });
      this._updateRateLimitsFromHeaders(res.headers);
      const retryMs = this._parseRetryAfterMs(res.headers.get('retry-after'));
      if (res.status === 429) {
        this.cooldownUntil = Math.max(this.cooldownUntil, this.pacingUntil, Date.now() + Math.max(1500, retryMs || 3000));
        const remainingMs = this.cooldownUntil - Date.now();
        // Only auto-retry once if GGG asked for a short wait (<= 5s); never retry on long 60s+ rate-limit blocks!
        if (attempt + 1 < maxAttempts && remainingMs <= 5000) {
          await waitFor(Math.max(0, remainingMs), signal);
          continue;
        }
        throw this._rateLimitError();
      }
      if (retryMs > 0) this.pacingUntil = Math.max(this.pacingUntil, Date.now() + retryMs);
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

  async getLeagues({ signal } = {}) {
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

  async _ensureStatsIndex({ signal } = {}) {
    if (this.statsIndex) return this.statsIndex;
    let rawGroups = this._readCache('stats');
    if (!rawGroups) {
      try {
        const data = await this._fetchJson(`${POE2_TRADE_API}/data/stats`, { signal });
        rawGroups = data?.result || [];
        if (rawGroups.length) this._writeCache('stats', rawGroups);
      } catch {
        throwIfAborted(signal);
        rawGroups = [];
      }
    }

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

  async _ensureItemsIndex({ signal } = {}) {
    if (this.itemsCatalog) return this.itemsCatalog;
    let rawGroups = this._readCache('items');
    if (!rawGroups) {
      try {
        const data = await this._fetchJson(`${POE2_TRADE_API}/data/items`, { signal });
        rawGroups = data?.result || [];
        if (rawGroups.length) this._writeCache('items', rawGroups);
      } catch {
        throwIfAborted(signal);
        rawGroups = [];
      }
    }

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

  async resolveCanonicalBaseType(parsedItem, { signal } = {}) {
    const rawBase = String(parsedItem?.baseType || '').trim();
    if (!rawBase) {
      return { baseType: '', matched: false, groupId: null, catalogLoaded: false };
    }
    const catalog = await this._ensureItemsIndex({ signal });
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
    if (String(parsedItem?.rarity || '').toLowerCase() === 'unique' && /\b(?:runemastered|runeforged|foulborn|reliquary|foil|replica)\b/i.test(rawBase)) {
      return { baseType: rawBase, matched: false, groupId: null, catalogLoaded: true };
    }

    // For Magic items (e.g. "Revitalising Amphora Relic", "Cruel Expert Dualstring Bow of the Lynx")
    // or any affixed single-line item name, find the longest official GGG PoE2 base type at word boundaries.
    const preferredGroup = itemClassToTradeGroup(parsedItem?.itemClass);
    const hayLow = strippedSuperior.toLowerCase();
    if (preferredGroup) {
      for (const entry of catalog.entries) {
        if (entry.groupId !== preferredGroup) continue;
        if (hasWordBoundaryMatch(hayLow, entry.lower)) {
          return { baseType: entry.type, matched: true, groupId: entry.groupId, catalogLoaded: true };
        }
      }
    }
    for (const entry of catalog.entries) {
      if (hasWordBoundaryMatch(hayLow, entry.lower)) {
        return { baseType: entry.type, matched: true, groupId: entry.groupId, catalogLoaded: true };
      }
    }

    return { baseType: rawBase, matched: false, groupId: null, catalogLoaded: true };
  }

  async matchItemMods(parsedItem, { signal } = {}) {
    if (!parsedItem || !Array.isArray(parsedItem.mods)) return parsedItem;
    const [index, resolvedBase] = await Promise.all([
      this._ensureStatsIndex({ signal }),
      this.resolveCanonicalBaseType(parsedItem, { signal }),
    ]);
    return this._matchItemModsUsingIndex(parsedItem, index, resolvedBase);
  }

  _matchItemModsUsingIndex(parsedItem, index, resolvedBase) {
    const isRelic = /relic/i.test(parsedItem.itemClass);
    const isUnique = String(parsedItem.rarity).toLowerCase() === 'unique';
    const category = equipmentCategory(parsedItem.itemClass) || '';

    const matchedMods = parsedItem.mods.map((mod) => {
      const key = normalizeKey(mod.template);
      const candidates = index.get(key) || [];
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
      };
    });

    return {
      ...parsedItem,
      baseType: resolvedBase.matched ? resolvedBase.baseType : parsedItem.baseType,
      mods: matchedMods,
    };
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
      if (options.matchBaseType !== false && parsedItem.baseType) query.type = parsedItem.baseType;
    } else if (parsedItem.isWaystone) {
      if (options.matchBaseType !== false && parsedItem.baseType) {
        query.type = parsedItem.baseType;
      }
    } else if (rarity === 'currency' || rarity === 'gem' || rarity === 'divination card') {
      if (parsedItem.baseType) query.type = parsedItem.baseType;
    } else if (options.matchBaseType !== false && parsedItem.baseType) {
      query.type = parsedItem.baseType;
    }

    if (rarity === 'rare' || rarity === 'magic' || rarity === 'normal') {
      query.filters.type_filters = query.filters.type_filters || { filters: {} };
      query.filters.type_filters.filters = query.filters.type_filters.filters || {};
      query.filters.type_filters.filters.rarity = { option: rarity };
    }

    if (!query.type && options.fallbackCategory) {
      query.filters.type_filters = query.filters.type_filters || { filters: {} };
      query.filters.type_filters.filters = {
        ...(query.filters.type_filters.filters || {}),
        category: { option: options.fallbackCategory },
      };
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

  async search({ league = 'Standard', parsedItem, selectedMods = [], options = {}, divineExaltedRate = null, currencyRatesMap = null, signal }) {
    let effectiveItem = parsedItem;
    let effectiveOptions = { ...options };
    const isUniqueQuery = String(parsedItem?.rarity || '').toLowerCase() === 'unique';
    let baseTypeBroadened = false;
    let warning = null;
    if (parsedItem?.baseType) {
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
        }
        const fallbackCat = itemClassToTradeCategory(parsedItem.itemClass);
        if (fallbackCat) effectiveOptions.fallbackCategory = fallbackCat;
      }
    }

    const payload = this.buildTradeQuery({ parsedItem: effectiveItem, selectedMods, options: effectiveOptions });
    const searchUrl = `${POE2_TRADE_API}/search/poe2/${encodeURIComponent(league)}`;
    const searchRes = await this._fetchJson(searchUrl, {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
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

    const fetchUrl = `${POE2_TRADE_API}/fetch/${ids.join(',')}?query=${encodeURIComponent(queryId)}&realm=poe2`;
    const fetchRes = await this._fetchJson(fetchUrl, { signal });
    const rawEntries = fetchRes.result || [];
    const stripSuperiorLocal = (b) => String(b || '').trim().replace(/^superior\s+/i, '').trim().toLowerCase();
    const specialVariantBaseRe = /\b(?:runemastered|runeforged|foulborn|reliquary|foil|replica)\b/i;
    const queriedBaseNormPre = stripSuperiorLocal(parsedItem?.baseType || '').replace(/\b(?:reliquary|foil)\b/gi, '').replace(/\s+/g, ' ').trim();
    const preDetectedDifferentBases = Boolean(
      isUniqueQuery &&
      queriedBaseNormPre &&
      rawEntries.some((entry) => {
        const rb = stripSuperiorLocal(entry?.item?.baseType || entry?.item?.typeLine || '').replace(/\b(?:reliquary|foil)\b/gi, '').replace(/\s+/g, ' ').trim();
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
      const entryIsUnique =
        entryItem.frameType === 3 ||
        entryItem.frameType === 9 ||
        entryItem.frameType === 10 ||
        Boolean(entryItem.foilVariation) ||
        String(entryItem.rarity || '').toLowerCase() === 'unique' ||
        String(effectiveItem?.rarity || '').toLowerCase() === 'unique';
      // When the Unique search was broadened OR mixes multiple base types / special uncatalogued variant bases
      // (e.g. Runemastered returned when Base type was unchecked), omit `type` from seller URLs so Trade never rejects uncatalogued bases!
      const omitSellerType = Boolean(
        entryIsUnique && (baseTypeBroadened || preDetectedDifferentBases || specialVariantBaseRe.test(rawEntryBase))
      );
      const safeSellerItemType = omitSellerType
        ? ''
        : (rawEntryBase || effectiveItem?.baseType || '');
      const sellerTradeUrl = buildSellerListingTradeUrl({
        league,
        baseQuery: payload?.query || null,
        accountName,
        itemName: entryItem.name || '',
        itemType: safeSellerItemType,
        isUnique: entryIsUnique,
        clearType: omitSellerType,
        fallbackUrl: tradeUrl,
      });
      const listingRarity = (entryItem.frameType === 3 || entryItem.frameType === 9 || entryItem.frameType === 10 || Boolean(entryItem.foilVariation) || String(entryItem.rarity || '').toLowerCase() === 'unique')
        ? 'unique'
        : entryItem.frameType === 2
          ? 'rare'
          : entryItem.frameType === 1
            ? 'magic'
            : entryItem.frameType === 0
              ? 'normal'
              : '';
      const parsedAmount = price && price.amount !== null && price.amount !== undefined && price.amount !== '' && Number.isFinite(Number(price.amount))
        ? Number(price.amount)
        : null;
      return {
        id: entry.id,
        amount: parsedAmount,
        currency: price && typeof price.currency === 'string' ? price.currency.trim() : 'unpriced',
        priceType: price ? price.type : '',
        isInstantBuyout,
        goldFee: fee > 0 ? fee : null,
        indexed: entry?.listing?.indexed || null,
        age: formatAge(entry?.listing?.indexed),
        accountName,
        onlineStatus,
        seller: entry?.listing?.account?.lastCharacterName || accountName || 'Unknown',
        whisper: entry?.listing?.whisper || '',
        ilvl: entryItem.ilvl || null,
        corrupted: Boolean(entryItem.corrupted),
        rarity: listingRarity,
        frameType: typeof entryItem.frameType === 'number' ? entryItem.frameType : null,
        itemName: entryItem.name || entryItem.typeLine || '',
        baseType: entryItem.baseType || entryItem.typeLine || '',
        isFoil: Boolean(entryItem.frameType === 9 || entryItem.frameType === 10 || entryItem.foilVariation || /\b(?:reliquary|foil)\b/i.test(`${entryItem.typeLine || ''} ${entryItem.baseType || ''}`)),
        sellerTradeUrl,
      };
    });

    const summarizePriced = (rows) => {
      const pricedRows = rows.filter((l) => typeof l.amount === 'number');
      if (!pricedRows.length) return null;
      const counts = new Map();
      for (const l of pricedRows) counts.set(l.currency, (counts.get(l.currency) || 0) + 1);
      const primaryCurrency = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
      const amounts = pricedRows
        .filter((l) => l.currency === primaryCurrency)
        .map((l) => l.amount)
        .sort((a, b) => a - b);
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
      const stripSuperior = (b) => String(b || '').trim().replace(/^superior\s+/i, '').trim().toLowerCase();
      const queriedBaseRawLower = String(parsedItem?.baseType || '').trim().toLowerCase();
      const queriedBaseLower = stripSuperior(parsedItem?.baseType || '');
      const queriedNameLower = String(parsedItem?.name || '').trim().toLowerCase();
      const queriedHay = `${queriedNameLower} ${queriedBaseRawLower}`;
      const queriedWantsFoil = Boolean(parsedItem?.isFoil || parsedItem?.foilVariation || /\b(?:reliquary|foil)\b/i.test(queriedHay));
      const queriedWantsSpecial = /\b(?:runemastered|runeforged|foulborn|reliquary|foil|replica)\b/i.test(queriedHay) || queriedWantsFoil;
      const specialBaseRe = /\b(?:runemastered|runeforged|foulborn|reliquary|foil|replica)\b/i;
      const isSpecialListing = (l) => Boolean(l.isFoil || specialBaseRe.test(String(l.baseType || '')));
      const foilListings = listings.filter((l) => l.isFoil);
      const nonFoilListings = listings.filter((l) => !l.isFoil);
      const specialListings = listings.filter(isSpecialListing);
      const normalListings = listings.filter((l) => !isSpecialListing(l));

      // Partition listings strictly by (normalizedBaseType, isFoil) BEFORE scoring whisper price-fix risk
      // so ordinary, non-Foil Runemastered, and Foil Runemastered tiers never contaminate each other's risk scores!
      const cohorts = new Map();
      for (const l of listings) {
        const key = `${stripSuperior(l.baseType)}|${l.isFoil ? 'foil' : 'std'}`;
        if (!cohorts.has(key)) cohorts.set(key, []);
        cohorts.get(key).push(l);
      }
      for (const group of cohorts.values()) {
        scoreWhisperPriceFixRisk(group, rateOpt);
      }

      const distinctBases = new Set(listings.map((l) => stripSuperior(l.baseType)).filter(Boolean));
      const cleanQueriedBaseForCompare = queriedBaseLower.replace(/\b(?:reliquary|foil)\b/gi, '').replace(/\s+/g, ' ').trim();
      const hasDifferentBases = Boolean(
        cleanQueriedBaseForCompare &&
        [...distinctBases].some((b) => b.replace(/\b(?:reliquary|foil)\b/gi, '').replace(/\s+/g, ' ').trim() !== cleanQueriedBaseForCompare)
      );
      const exactCohortListings = listings.filter((l) => {
        if (Boolean(l.isFoil) !== queriedWantsFoil) return false;
        if (cleanQueriedBaseForCompare) {
          const lb = stripSuperior(l.baseType).replace(/\b(?:reliquary|foil)\b/gi, '').replace(/\s+/g, ' ').trim();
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

    return {
      league,
      queryId,
      total,
      tradeUrl,
      summary,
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
      pacingUntil: this.pacingUntil,
    };
  }

  _mapAutoPriceComparable(entry, targetItem, { league, payload, tradeUrl }) {
    const { parsePoe2Item } = require('./item-parser');
    const actual = entry?.item;
    const price = entry?.listing?.price;
    const parsedAmount = typeof price?.amount === 'number'
      ? price.amount
      : (typeof price?.amount === 'string' && price.amount.trim() ? Number(price.amount.trim()) : NaN);
    if (!actual || !price || !Number.isFinite(parsedAmount) || parsedAmount <= 0 ||
        typeof price.currency !== 'string' || !price.currency.trim()) return null;
    if (![0, 1, 2].includes(actual.frameType)) return null;
    const rarity = ['Normal', 'Magic', 'Rare'][actual.frameType];
    if (!rarity || rarity.toLowerCase() !== String(targetItem.rarity).toLowerCase() || actual.identified === false) return null;
    if (Boolean(actual.corrupted) !== Boolean(targetItem.corrupted) || Boolean(actual.mirrored) !== Boolean(targetItem.mirrored)) return null;
    const baseType = cleanPoe2Markup(actual.baseType || actual.typeLine);
    if (!baseType || (payload.query.type && baseType.toLowerCase() !== String(payload.query.type).toLowerCase())) return null;
    const itemClass = cleanPoe2Markup(actual.itemClass || targetItem.itemClass);
    const header = [itemClass ? `Item Class: ${itemClass}` : '', `Rarity: ${rarity}`,
      cleanPoe2Markup(actual.name), baseType].filter(Boolean);
    const propLines = (Array.isArray(actual.properties) ? actual.properties : [])
      .slice(0, 40).map(formatTradeItemProperty).filter(Boolean);
    const taggedGroups = [
      ['implicit', extractTradeItemModLines(actual.implicitMods)],
      ['enchant', extractTradeItemModLines(actual.enchantMods)],
      ['rune', extractTradeItemModLines(actual.runeMods)],
      ['fractured', extractTradeItemModLines(actual.fracturedMods)],
      ['desecrated', extractTradeItemModLines(actual.desecratedMods)],
      ['crafted', extractTradeItemModLines(actual.craftedMods)],
      ['sanctified', extractTradeItemModLines(actual.sanctifiedMods)],
    ];
    // Some responses repeat explicitly listed affixes in origin-specific arrays.
    // Keep the more precise origin and avoid treating that same text as another mod.
    const specificAffixes = new Set(taggedGroups.slice(3).flatMap(([, lines]) => lines.map(line => line.toLowerCase())));
    const explicit = extractTradeItemModLines(actual.explicitMods).filter(line => !specificAffixes.has(line.toLowerCase()));
    const flags = ['corrupted', 'mirrored', 'sanctified', 'desecrated', 'fractured'].filter(key => actual[key] === true);
    const rawBlocks = [
      header.join('\n'),
      propLines.join('\n'),
      Number.isInteger(actual.ilvl) && actual.ilvl > 0 ? `Item Level: ${actual.ilvl}` : '',
      ...taggedGroups.map(([tag, lines]) => tagPobMods(lines.slice(0, 30), tag).join('\n')),
      explicit.slice(0, 30).join('\n'),
      ...flags.map(flag => flag[0].toUpperCase() + flag.slice(1)),
    ].filter(Boolean);
    const raw = rawBlocks.join('\n--------\n');
    if (raw.length > 32768) return null;
    const item = parsePoe2Item(raw, { craftDetails: true });
    if (!item) return null;
    // Use the fetched fracture entries themselves, never a broad fractured flag
    // or a tier inferred from an absent tooltip.
    item.fracturedMods = extractTradeItemModLines(actual.fracturedMods);
    if (Array.isArray(actual.sockets)) {
      item.runeSockets = actual.sockets.length;
      const occupied = Array.isArray(actual.socketedItems) ? actual.socketedItems.map(socketed => socketed?.socket) : null;
      const known = occupied && occupied.every(index => Number.isInteger(index) && index >= 0 && index < actual.sockets.length) &&
        new Set(occupied).size === occupied.length;
      item.runeSocketOccupancyKnown = Boolean(known);
      item.filledRuneSockets = known ? occupied.length : null;
    }
    const fee = Number(entry?.listing?.fee || 0);
    const accountName = typeof entry?.listing?.account?.name === 'string' ? entry.listing.account.name.trim().slice(0, 160) : '';
    const indexed = typeof entry?.listing?.indexed === 'string' && Number.isFinite(Date.parse(entry.listing.indexed))
      ? entry.listing.indexed : null;
    return {
      id: entry.id,
      amount: parsedAmount,
      currency: price.currency.trim().slice(0, 80),
      indexed,
      ageLabel: formatAge(indexed),
      accountName,
      account: accountName,
      // The approved securable query itself certifies buyout eligibility;
      // an onlineleague fallback needs positive per-listing evidence instead.
      isInstantBuyout: payload.query.status?.option === 'securable' || fee > 0 || Boolean(entry?.listing?.hideout_token),
      tradeUrl: buildSellerListingTradeUrl({ league, baseQuery: payload.query, accountName, itemType: baseType, fallbackUrl: tradeUrl }),
      item,
    };
  }

  async autoPriceItem(parsedItem, { league = 'Conquerors of Wraeclast', currencyRates, uniquePrices, signal } = {}) {
    const { isAutoPriceEligible, autoPriceSignature, debiasAndPriceComparables } = require('./rare-auto-pricer');
    throwIfAborted(signal);
    if (!isAutoPriceEligible(parsedItem) || typeof league !== 'string' || !league.trim() || league.length > 100) {
      const error = new Error('This item or league is not supported by the automatic price checker.');
      error.status = 400;
      throw error;
    }
    const signature = autoPriceSignature(parsedItem, league);
    const cached = this.autoPriceCache.get(signature);
    const price = ({ item, listings, queryMeta }) => debiasAndPriceComparables(item, listings, { currencyRates, uniquePrices, queryMeta, nowMs: Date.now() });
    const reuse = (found) => {
      // The listings are still good, but a price that lacked an exchange rate may be complete with the rates known now.
      if (found.result.missingRates > 0) {
        const result = price(found);
        if (result.missingRates < found.result.missingRates) found.result = result;
      }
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
      const task = this._findAutoPriceListings(parsedItem, { league, signal: controller.signal }).then((found) => {
        found.result = price(found);
        // Incomplete cooldown/error responses are useful for this attempt, but a
        // subsequent manual action may recover once the server permits a search.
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
      // Everyone has the answer, or nobody is left who wants it.
      if (!search.waiting) {
        this.autoPriceInFlight.delete(signature);
        search.controller.abort();
      }
    }
  }

  /** Searches Trade for items like this one. Everything that a price is made of, but the exchange rates. */
  async _findAutoPriceListings(parsedItem, { league, signal }) {
    const { buildAutoPriceQuery, buildFallbackAutoPriceQuery } = require('./rare-auto-pricer');
    const [index, resolvedBase] = await Promise.all([this._ensureStatsIndex({ signal }), this.resolveCanonicalBaseType(parsedItem, { signal })]);
    const matchedItem = this._matchItemModsUsingIndex({ ...parsedItem, mods: parsedItem.mods || [] }, index, resolvedBase);
    // If a catalog is available and this base is not recognized, do not send an
    // invalid item name. The official class category and verified stats remain.
    const queryItem = resolvedBase.catalogLoaded && !resolvedBase.matched ? { ...matchedItem, baseType: '' } : matchedItem;
    const category = itemClassToTradeCategory(matchedItem.itemClass);
    const primary = buildAutoPriceQuery(queryItem, { category, resolvedStatIds: index });
    if (!primary?.query || (!primary.query.type && !primary.query.filters?.type_filters?.filters?.category?.option)) {
      const error = new Error('No verified base or equipment category is available for this item.');
      error.status = 400;
      throw error;
    }
    let probesUsed = 0;
    let usedOnlineFallback = false;
    let usedRelaxedFallback = false;
    const usedCoreFallback = String(matchedItem.rarity).toLowerCase() !== 'normal' &&
      !primary.query.stats?.some(group => Array.isArray(group.filters) && group.filters.length > 0);
    let rateLimitNote = usedCoreFallback ? 'No verified stat filters matched; compared the available core equipment and base filters.' : '';
    let cacheable = true;
    const searchUrl = `${POE2_TRADE_API}/search/poe2/${encodeURIComponent(league)}`;
    const safeQueryId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,4096}$/.test(value);
    const safeId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
    const probe = async (payload) => {
      // Automatic evaluation never retries a POST. A short 429 still updates
      // the shared cooldown, but it cannot silently create a third probe.
      const result = await this._fetchJson(searchUrl, {
        method: 'POST', body: JSON.stringify(payload), signal,
      }, { maxAttempts: 1, onAttempt: () => { probesUsed += 1; } });
      if (!safeQueryId(result?.id) || !Array.isArray(result?.result)) throw new Error('Unexpected PoE2 trade search response.');
      const ids = [...new Set(result.result.filter(safeId))].slice(0, 10);
      const totalFound = Number.isSafeInteger(result.total) && result.total >= 0 ? Math.max(result.total, ids.length) : ids.length;
      const tradeUrl = `${POE2_TRADE_WEB}/${encodeURIComponent(league)}/${encodeURIComponent(result.id)}`;
      if (!ids.length) return { totalFound, tradeUrl, listings: [] };
      const url = `${POE2_TRADE_API}/fetch/${ids.join(',')}?query=${encodeURIComponent(result.id)}&realm=poe2`;
      const fetched = await this._fetchJson(url, { signal });
      if (!Array.isArray(fetched?.result)) throw new Error('Unexpected PoE2 trade listing response.');
      const requestedIds = new Set(ids);
      const listings = fetched.result.filter(entry => requestedIds.has(entry?.id))
        .map(entry => this._mapAutoPriceComparable(entry, matchedItem, { league, payload, tradeUrl }))
        .filter(Boolean);
      return { totalFound, tradeUrl, listings };
    };

    const initial = await probe(primary);
    let totalFound = initial.totalFound;
    let tradeUrl = initial.tradeUrl;
    let listings = initial.listings;
    const fallback = buildFallbackAutoPriceQuery(primary, { totalFound });
    if (fallback && probesUsed < 2) {
      try {
        const next = await probe(fallback);
        totalFound = Math.max(totalFound, next.totalFound);
        const byId = new Map(listings.map(row => [row.id, row]));
        let additionalListings = 0;
        for (const row of next.listings) {
          // Preserve the original securable evidence when the mixed search
          // returns the same listing without the optional buyout fields.
          if (!byId.has(row.id)) {
            byId.set(row.id, row);
            additionalListings += 1;
          }
        }
        listings = [...byId.values()];
        if (additionalListings > 0) {
          tradeUrl = next.tradeUrl;
          usedOnlineFallback = fallback.query.status?.option === 'onlineleague';
          usedRelaxedFallback = initial.totalFound === 0 && fallback.query.status?.option === 'securable';
          if (usedRelaxedFallback) {
            const alsoOtherBases = primary.query.type && !fallback.query.type ? ' and other bases of the same class' : '';
            rateLimitNote = [rateLimitNote, `No close securable match; searched again with lower stat minimums${alsoOtherBases}.`].filter(Boolean).join(' ');
          }
        } else {
          rateLimitNote = [rateLimitNote, 'Fallback returned no additional usable listings; showing the available primary sample.'].filter(Boolean).join(' ');
        }
      } catch (error) {
        throwIfAborted(signal);
        cacheable = false;
        const reason = error.status === 429
          ? 'Trade rate limit deferred the fallback; showing the available primary sample.'
          : 'Fallback unavailable; showing the available primary sample.';
        rateLimitNote = [rateLimitNote, reason].filter(Boolean).join(' ');
      }
    }
    return {
      item: matchedItem,
      listings,
      queryMeta: { probesUsed, usedOnlineFallback, usedRelaxedFallback, usedCoreFallback, fromCache: false, totalFound, tradeUrl, rateLimitNote },
      savedAt: Date.now(),
      cacheable,
    };
  }

  _mapFetchedUpgradeEntries(entries = [], { actualSearchUrl = '', usedRelaxedSearch = false, usedStatlessFallback = false, unresolvedTargetMods = [], league = 'Conquerors of Wraeclast' } = {}) {
    const cleanUnresolved = Array.isArray(unresolvedTargetMods) ? unresolvedTargetMods.filter(Boolean) : [];
    return (entries || []).map((entry) => {
      const price = entry?.listing?.price || null;
      const fee = Number(entry?.listing?.fee || 0);
      const isInstantBuyout = fee > 0 || Boolean(entry?.listing?.hideout_token);
      const onlineObj = entry?.listing?.account?.online;
      const onlineStatus = !onlineObj ? 'offline' : (onlineObj.status ? String(onlineObj.status).toLowerCase() : 'online');
      const itemObj = entry?.item || {};
      const isUniqueObj = itemObj.frameType === 3 || itemObj.frameType === 9 || itemObj.frameType === 10 || Boolean(itemObj.foilVariation) || String(itemObj.rarity || '').toLowerCase() === 'unique';
      const rarityLabel = isUniqueObj ? 'Unique' : itemObj.frameType === 1 ? 'Magic' : itemObj.frameType === 0 ? 'Normal' : 'Rare';
      const propLines = (itemObj.properties || []).map(formatTradeItemProperty).filter(Boolean);
      const reqLines = (itemObj.requirements || []).map(formatTradeItemProperty).filter(Boolean);
      const enchantLines = extractTradeItemModLines(itemObj.enchantMods);
      const implicitLines = extractTradeItemModLines(itemObj.implicitMods);
      const runeLines = extractTradeItemModLines(itemObj.runeMods);
      const bondedLines = extractTradeItemModLines(itemObj.bondedMods);
      const fracturedLines = extractTradeItemModLines(itemObj.fracturedMods);
      const desecratedLines = extractTradeItemModLines(itemObj.desecratedMods);
      const craftedLines = extractTradeItemModLines(itemObj.craftedMods);
      const scourgeLines = extractTradeItemModLines(itemObj.scourgeMods);
      const explicitLines = extractTradeItemModLines(itemObj.explicitMods);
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
      // Deduplicate overlapping origin arrays BEFORE adding PoB origin tags (e.g. a fractured Life mod
      // repeated in explicitMods must emit once as {fractured}, never twice into PoB simulations!)
      const specificAffixSet = new Set(
        [...fracturedLines, ...desecratedLines, ...craftedLines, ...scourgeLines].map((ln) => ln.toLowerCase())
      );
      const dedupedExplicitLines = explicitLines.filter((ln) => !specificAffixSet.has(ln.toLowerCase()));
      const modSection = dedupeLines([
        ...tagPobMods(fracturedLines, 'fractured'),
        ...dedupedExplicitLines,
        ...tagPobMods(desecratedLines, 'desecrated'),
        ...tagPobMods(craftedLines, 'crafted'),
        ...scourgeLines,
      ]);
      if (modSection.length) rawBlocks.push(modSection.join('\n'));
      if (itemObj.corrupted) rawBlocks.push('Corrupted');
      const rawItemText = rawBlocks.join('\n--------\n');

      const accountName = entry?.listing?.account?.name || '';
      const rawSellerType = cleanPoe2Markup(itemObj.baseType || itemObj.typeLine);
      const isSpecialVariantBase = isUniqueObj && /\b(?:runemastered|runeforged|foulborn|replica)\b/i.test(rawSellerType);
      const sellerTradeUrl = buildSellerListingTradeUrl({
        league,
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
        rarity: rarityLabel,
        isFoil: Boolean(itemObj.frameType === 9 || itemObj.frameType === 10 || itemObj.foilVariation),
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

  _registerContinuation(queryId, { allowedIds = [], league = 'Conquerors of Wraeclast', tradeMode = 'both', anchorEx = null, usedRelaxedSearch = false, usedStatlessFallback = false, unresolvedTargetMods = [], continuationToken = '' } = {}) {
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
    const { usedRelaxedSearch, usedStatlessFallback, unresolvedTargetMods = [], anchorEx } = effMeta;
    const actualSearchUrl = `${POE2_TRADE_WEB}/${encodeURIComponent(effLeague)}/${encodeURIComponent(cleanQid)}`;
    const fetchUrl = `${POE2_TRADE_API}/fetch/${cleanIds.join(',')}?query=${encodeURIComponent(cleanQid)}&realm=poe2`;
    try {
      const fetchRes = await this._fetchJson(fetchUrl, { signal });
      if (!Array.isArray(fetchRes?.result)) throw new Error('PoE2 Trade API returned an invalid listing response.');
      let listings = this._mapFetchedUpgradeEntries(fetchRes.result, {
        actualSearchUrl,
        usedRelaxedSearch,
        usedStatlessFallback,
        unresolvedTargetMods,
        league: effLeague,
      });
      scoreWhisperPriceFixRisk(listings, {
        divineExaltedRate,
        currencyRatesMap,
        ninjaAnchorEx,
        marketAnchorEx: anchorEx,
      });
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
      return { ok: true, relaxed: usedRelaxedSearch, statlessFallback: usedStatlessFallback, unresolvedTargetMods, listings };
    } finally {
      for (const id of cleanIds) cont.pendingIds.delete(id);
    }
  }

  /**
   * Live shopping search for Build Advisor upgrades (supports Uniques, Rare blueprints with target stats,
   * budget min/max caps, Trade purchase mode filtering, and Whisper-Only Price-Fix Risk scoring!).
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
    tradeMode = 'both',
    divineExaltedRate = null,
    currencyRatesMap = null,
    limit = 10,
    signal,
  } = {}) {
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
    baseOpts.statsIndex = await this._ensureStatsIndex({ signal });
    primaryPayload = buildUpgradeTradeQuery(baseOpts);
    const fullFilterUrl = buildTradeSearchUrl({ league, prebuiltQuery: primaryPayload });

    const runSearch = async (payload) => {
      const url = `${POE2_TRADE_API}/search/poe2/${encodeURIComponent(league)}`;
      // Post ONLY official PoE2 Trade fields { query, sort } — never internal bookkeeping counters!
      return this._fetchJson(url, { method: 'POST', body: JSON.stringify({ query: payload.query, sort: payload.sort }), signal });
    };

    let searchRes = await runSearch(primaryPayload);
    const statFiltersCount = primaryPayload?.query?.stats?.[0]?.filters?.length || 0;
    const unresolvedTargetMods = Array.isArray(primaryPayload?.unresolvedTargetMods) ? primaryPayload.unresolvedTargetMods : [];
    const requestedModCount = Number(primaryPayload?.requestedModCount || 0);
    const allRequestedUnresolved = Boolean(!uniqueName && requestedModCount > 0 && statFiltersCount === 0 && !Object.keys(primaryPayload?.query?.filters?.equipment_filters?.filters || {}).length);
    let usedStatlessFallback = allRequestedUnresolved;
    let usedRelaxedSearch = Boolean(allRequestedUnresolved || (!uniqueName && unresolvedTargetMods.length > 0));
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
    const allIds = Array.isArray(searchRes?.result) ? searchRes.result : [];
    // Fetch up to 10 in one single /fetch/ call (zero extra rate-limit cost!) for accurate price-fix clustering + "next listings" dropdown!
    const fetchCount = Math.max(1, Math.min(10, Math.max(Number(limit || 10), 10)));
    const ids = allIds.slice(0, fetchCount);
    let extraListingIds = allIds.slice(fetchCount, fetchCount + 20);
    const actualSearchUrl = queryId
      ? `${POE2_TRADE_WEB}/${encodeURIComponent(league)}/${encodeURIComponent(queryId)}`
      : fullFilterUrl;
    const tradeUrl = queryId && !usedStatlessFallback ? actualSearchUrl : fullFilterUrl;

    if (!ids.length) {
      return { league, queryId, total: 0, tradeUrl: fullFilterUrl, relaxed: usedRelaxedSearch, statlessFallback: usedStatlessFallback, unresolvedTargetMods, listings: [], extraListingIds: [] };
    }

    const fetchUrl = `${POE2_TRADE_API}/fetch/${ids.join(',')}?query=${encodeURIComponent(queryId)}&realm=poe2`;
    const fetchRes = await this._fetchJson(fetchUrl, { signal });
    let listings = this._mapFetchedUpgradeEntries(Array.isArray(fetchRes?.result) ? fetchRes.result : [], {
      actualSearchUrl,
      usedRelaxedSearch,
      usedStatlessFallback,
      unresolvedTargetMods,
      league,
    });
    if (!uniqueName) {
      // Rare / non-unique upgrade searches must never return Unique items!
      listings = listings.filter((l) => String(l?.rarity || '').toLowerCase() !== 'unique');
    }
    scoreWhisperPriceFixRisk(listings, { divineExaltedRate, currencyRatesMap });
    const knownPrices = listings
      .map((l) => toExaltedEquivalent(l.amount, l.currency, divineExaltedRate, currencyRatesMap))
      .filter((v) => v !== null)
      .sort((a, b) => a - b);
    const page1Anchor = listings.find((l) => l?.priceFixRisk?.anchorEx)?.priceFixRisk?.anchorEx
      || knownPrices[Math.floor(knownPrices.length * 0.5)]
      || null;
    let continuationToken = '';
    if (extraListingIds.length) {
      this._contTokenSeq = (this._contTokenSeq || 0) + 1;
      continuationToken = `ct_${Date.now().toString(36)}_${this._contTokenSeq}`;
      if (!this._registerContinuation(queryId, {
        allowedIds: extraListingIds,
        league,
        tradeMode,
        anchorEx: page1Anchor,
        usedRelaxedSearch,
        usedStatlessFallback,
        unresolvedTargetMods,
        continuationToken,
      })) {
        extraListingIds = [];
        continuationToken = '';
      }
    }
    const mode = String(tradeMode || 'both').toLowerCase();
    if (mode === 'instant') listings = listings.filter((l) => l.isInstantBuyout);
    else if (mode === 'whisper') listings = listings.filter((l) => !l.isInstantBuyout);

    return {
      league,
      queryId,
      continuationToken,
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

module.exports = { Poe2TradeClient, TRADE_CATEGORY_IDS, normalizeKey, toExaltedEquivalent, toTradeCategory, scoreWhisperPriceFixRisk, buildSellerListingTradeUrl };

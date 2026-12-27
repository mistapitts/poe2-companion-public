'use strict';
const { deliriumEmotionId } = require('./ggg-exchange-history');

// Unified PoE 2 1.0 Rare & Choice-Unique Auto-Pricer (Shared identically across Public MIT & Squad).
// Clean-room MIT implementation consuming hub/pricer-data/pricer-mod-table.json & anoint-recipes.json.
// Zero network calls, zero AGPL/GPL code, bounded inputs only.

const fs = require('fs');
const path = require('path');
const { affixLimits, equipmentCategory, inferShieldCategoryFromBase } = require('./item-parser');
const { extractSearchedCriteria, annotatePreviewHighlights, cleanPoe2Markup } = require('./preview-highlight');

const MAX_MODS = 64;
const MAX_LISTINGS = 60;
const WEAPON_CLASS = /\b(?:bows?|crossbows?|spears?|staves|staff|quarterstaves|quarterstaff|warstaves|warstaff|wands?|sceptres?|maces?|hammers?|swords?|axes|axe|claws?|daggers?|flails?|talismans?|traps?)\b/i;
const ARMOUR_CLASS = /\b(?:body armou?rs?|helmets?|gloves?|boots?|tower shields?|crest shields?|shields?|bucklers?|targes?|foci|focus|quivers?)\b/i;
const ACCESSORY_CLASS = /\b(?:rings?|amulets?|belts?)\b/i;
const CASTERS = /\b(?:wands?|staves|staff|sceptres?|foci|focus)\b/i;
const EXCLUDED_CLASS = /\b(?:waystones?|maps?|tablets?|gems?|currency|fragments?|flasks?|charms?|relics?)\b/i;
const FILLER = /light radius|stun threshold|thorns|reflects.*damage|mana regeneration/i;
const MINOR = /light radius|stun threshold|thorns|reflects.*damage|regenerat|accuracy rating|attribute requirements|to (?:all attributes|strength|dexterity|intelligence)\b|(?:flask|charm) charges/i;

const CHOICE_UNIQUES = Object.freeze([
  'Megalomaniac',
  'Voices',
  'Rite of Passage',
  'From Nothing',
  'Prism of Belief',
  'Controlled Metamorphosis',
  'Against the Darkness',
  'Heart of the Well',
  'Mageblood',
  "Pale Sovereign's Demand",
  'Flesh Crucible',
  'Split Personality',
  'Heroic Tragedy',
  'Undying Hate',
]);
const CHOICE_UNIQUE_SET = new Set(CHOICE_UNIQUES.map((n) => n.toLowerCase()));

// Socket-bound runes (e.g. Aldur's Legacy) cannot be removed with an Orb of Extraction and are never deducted.
const SOCKET_BOUND_RUNE = /\b(?:aldur'?s legacy|socket[- ]bound)\b/i;
const ORDINARY_RUNE = /^(?:Lesser )?(?!Masterwork)[A-Z]\w+ Rune$/;
const isSpecialSocketable = (name) => {
  const clean = boundedText(name);
  if (!clean || SOCKET_BOUND_RUNE.test(clean)) return false;
  return !ORDINARY_RUNE.test(clean);
};

const finite = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const positive = (value) => (finite(value) > 0 ? value : null);
const boundedText = (value, max = 300) => (typeof value === 'string' ? value.slice(0, max).trim() : '');
const lower = (value) => boundedText(value).toLowerCase();
const round = (value, decimals = 2) => Number(value.toFixed(decimals));
const roundPrice = (value, digits = 2) => Number(value >= 1 ? value.toFixed(digits) : value.toPrecision(digits));
const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));

// A Bonded line only works for some characters, so it is no part of what the item gives.
const isBonded = (mod) => [mod?.text, mod?.rawText, mod?.rawHeader].some((text) => /\bbonded\b/i.test(boundedText(text)));
const listMods = (item) => (Array.isArray(item?.mods) ? item.mods.slice(0, MAX_MODS).filter((mod) => !isBonded(mod)) : []);
const textOf = (mod) => boundedText(mod?.text || mod?.rawText)
  .replace(/\s*\((?:fractured|desecrated|sanctified|cultivated|mutated|crafted|rune|bonded|implicit|enchant)\)\s*/gi, ' ')
  .replace(/(\d),(?=\d{3}(?!\d))/g, '$1')
  .replace(/\s+/g, ' ')
  .trim();

// ---------------------------------------------------------------------------
// Lazy MIT Data Loaders (pricer-mod-table.json & anoint-recipes.json)
// ---------------------------------------------------------------------------

let _modTableCache = undefined;
let _modTableNormalizedIndex = null;
let _modTableGlobalShapeIndex = null;
let _anointRecipesCache = undefined;

function loadPricerModTable() {
  if (_modTableCache !== undefined) return _modTableCache;
  try {
    const filePath = path.join(__dirname, 'pricer-data', 'pricer-mod-table.json');
    const raw = fs.readFileSync(filePath, 'utf8');
    _modTableCache = JSON.parse(raw);
  } catch {
    _modTableCache = null;
  }
  return _modTableCache;
}

function loadAnointRecipes() {
  if (_anointRecipesCache !== undefined) return _anointRecipesCache;
  try {
    const filePath = path.join(__dirname, 'pricer-data', 'anoint-recipes.json');
    const raw = fs.readFileSync(filePath, 'utf8');
    _anointRecipesCache = JSON.parse(raw);
  } catch {
    _anointRecipesCache = null;
  }
  return _anointRecipesCache;
}

function normalizeShape(text) {
  return lower(cleanPoe2Markup(text))
    .replace(/\((?:local|global)\)/g, '')
    .replace(/(\d),(?=\d{3}(?!\d))/g, '$1')
    .replace(/[+-]?\d+(?:\.\d+)?/g, '#')
    .replace(/[+-]?#/g, '#')
    .replace(/\ban additional\b/g, '# additional')
    .replace(/[^a-z0-9#% ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getNormalizedShapeIndex(table) {
  if (!table) return null;
  if (_modTableNormalizedIndex) return _modTableNormalizedIndex;
  const byClass = new Map();
  const globalByShape = new Map();
  for (const [clsName, clsData] of Object.entries(table.classes || {})) {
    const map = new Map();
    for (const fam of Array.isArray(clsData?.families) ? clsData.families : []) {
      const shapeKey = normalizeShape(fam.shape);
      if (shapeKey) {
        if (!map.has(shapeKey)) map.set(shapeKey, fam);
        if (!globalByShape.has(shapeKey)) globalByShape.set(shapeKey, fam);
      }
    }
    byClass.set(clsName, map);
  }
  _modTableNormalizedIndex = byClass;
  _modTableGlobalShapeIndex = globalByShape;
  return byClass;
}

const CATEGORY_TO_TABLE_CLASS = {
  'accessory.ring': 'Rings',
  'accessory.amulet': 'Amulets',
  'accessory.belt': 'Belts',
  'armour.helmet': 'Helmets',
  'armour.chest': 'Body Armours',
  'armour.gloves': 'Gloves',
  'armour.boots': 'Boots',
  'armour.towershield': 'Tower Shields',
  'armour.crestshield': 'Crest Shields',
  'armour.targe': 'Targes',
  'armour.buckler': 'Bucklers',
  'armour.shield': 'Tower Shields',
  'armour.focus': 'Foci',
  'armour.quiver': 'Quivers',
  'weapon.wand': 'Wands',
  'weapon.staff': 'Staves',
  'weapon.sceptre': 'Sceptres',
  'weapon.bow': 'Bows',
  'weapon.crossbow': 'Crossbows',
  'weapon.warstaff': 'Quarterstaves',
  'weapon.spear': 'Spears',
  'weapon.onemace': 'One Hand Maces',
  'weapon.twomace': 'Two Hand Maces',
  'weapon.onesword': 'One Hand Swords',
  'weapon.twosword': 'Two Hand Swords',
  'weapon.oneaxe': 'One Hand Axes',
  'weapon.twoaxe': 'Two Hand Axes',
  'weapon.flail': 'Flails',
  'weapon.dagger': 'Daggers',
  'weapon.claw': 'Claws',
  'weapon.talisman': 'Talismans',
  'weapon.trap': 'Traps',
};

function resolveTableClassKey(itemClass, baseType = '') {
  const table = loadPricerModTable();
  if (!table?.classes) return null;
  const raw = boundedText(itemClass, 80);
  if (raw && Object.hasOwn(table.classes, raw)) return raw;
  if (/\bjewels?\b/i.test(raw)) return 'Jewels';
  const cat = equipmentCategory(raw, baseType) || inferShieldCategoryFromBase(baseType);
  if (cat && CATEGORY_TO_TABLE_CLASS[cat] && Object.hasOwn(table.classes, CATEGORY_TO_TABLE_CLASS[cat])) {
    return CATEGORY_TO_TABLE_CLASS[cat];
  }
  const hit = Object.keys(table.classes).find((k) => k.toLowerCase() === raw.toLowerCase());
  return hit || null;
}

function resolveStandaloneStatEntry(table, classKey, statId) {
  if (!statId || !classKey || !table?.byStatId) return null;
  const altId = statId.replace(/^(?:desecrated|fractured|crafted|sanctified)\./, 'explicit.');
  const tryIds = altId !== statId ? [statId, altId] : [statId];
  const fams = table.classes?.[classKey]?.families;
  if (!Array.isArray(fams)) return null;
  for (const sid of tryIds) {
    const meta = table.byStatId[sid];
    if (!meta?.classes || !Object.hasOwn(meta.classes, classKey)) continue;
    const fam = fams[meta.classes[classKey]];
    if (!fam) continue;
    if (Array.isArray(fam.statIds) && fam.statIds.length > 1) {
      const single = fams.find((f) => Array.isArray(f.statIds) && f.statIds.length === 1 && f.statIds.includes(sid));
      if (single) return single;
    }
    return fam;
  }
  return null;
}

function lookupModTableEntry(itemClass, mod, baseType = '') {
  const table = loadPricerModTable();
  if (!table) return null;
  const classKey = resolveTableClassKey(itemClass, baseType);
  const statId = typeof mod?.tradeStatId === 'string' ? mod.tradeStatId : '';
  const line = textOf(mod);
  const shapeKey = line ? normalizeShape(line) : '';

  // 1. Canonical normalized shape inside itemClass first (ensures standalone mods like "+100 to maximum Mana"
  //    resolve identically on scanned items and reconstructed listings instead of hitting a shared-statId hybrid).
  if (shapeKey && classKey) {
    const shapeIdx = getNormalizedShapeIndex(table);
    const fam = shapeIdx?.get(classKey)?.get(shapeKey);
    if (fam) return fam;
  }

  // 2. Symmetric cross-class normalized shape lookup when the mod line matches a canonical standalone shape
  if (shapeKey) {
    getNormalizedShapeIndex(table);
    const fam = _modTableGlobalShapeIndex?.get(shapeKey);
    if (fam) return fam;
  }

  // 3. Fallback by exact Trade stat ID inside itemClass (preferring standalone 1-stat families over multi-stat hybrids)
  const classStatFam = resolveStandaloneStatEntry(table, classKey, statId);
  if (classStatFam) return classStatFam;

  // 4. Fallback to statId across any class (provides classWeight/tiers/isStepped when class is generic)
  if (statId && table.byStatId) {
    const baseStatId = statId.replace(/^(?:desecrated|fractured|crafted|sanctified)\./, 'explicit.');
    const sid = Object.hasOwn(table.byStatId, statId) ? statId : (Object.hasOwn(table.byStatId, baseStatId) ? baseStatId : '');
    const meta = sid ? table.byStatId[sid] : null;
    if (meta?.classes) {
      for (const cls of Object.keys(meta.classes)) {
        const fam = resolveStandaloneStatEntry(table, cls, sid);
        if (fam && (!Array.isArray(fam.statIds) || fam.statIds.length <= 1)) return fam;
      }
      const firstClass = Object.keys(meta.classes)[0];
      const fam = firstClass ? table.classes[firstClass]?.families?.[meta.classes[firstClass]] : null;
      if (fam) return fam;
    }
  }
  return null;
}

function getLockedForgemarkIds(statsIndex = null) {
  const table = loadPricerModTable();
  const ids = new Set(Array.isArray(table?.specialIds?.lockedForgemarkIds) ? table.specialIds.lockedForgemarkIds : []);
  if (statsIndex) {
    const entries = statsIndex instanceof Map ? statsIndex.values() : Object.values(statsIndex);
    for (const list of entries) {
      for (const entry of Array.isArray(list) ? list : [list]) {
        if (typeof entry?.id === 'string' && /^fractured\.forgemarked\|\d+$/.test(entry.id)) {
          ids.add(entry.id);
        }
      }
    }
  }
  return [...ids].sort();
}

// ---------------------------------------------------------------------------
// Roll Extraction & Roll-Aware Weighting (Fix #8)
// ---------------------------------------------------------------------------

// Extract the actual scalable roll from a mod line, avoiding averaging fixed sentence constants
// like "per 100 maximum Life" or "every 4 seconds".
function extractModRoll(mod, tableEntry = null) {
  const line = textOf(mod);
  if (!line) return null;
  if (/\ban additional\b/i.test(line)) return 1;
  // Two-number damage range ("Adds 12 to 24 Fire Damage")
  const rangeMatch = line.match(/Adds\s+(\d+(?:\.\d+)?)\s+to\s+(\d+(?:\.\d+)?)\s+/i);
  if (rangeMatch) {
    const lo = Number(rangeMatch[1]);
    const hi = Number(rangeMatch[2]);
    if (Number.isFinite(lo) && Number.isFinite(hi)) return round((lo + hi) / 2, 2);
  }
  // If tableEntry shape has fixed numbers (e.g. "per 100 maximum Life"), extract ONLY the `#` slot!
  if (tableEntry?.shape && tableEntry.shape.includes('#')) {
    const shapeNums = [...tableEntry.shape.matchAll(/#|\d+(?:\.\d+)?/g)].map((m) => m[0]);
    const lineNums = [...line.matchAll(/[+-]?\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
    if (shapeNums.length === lineNums.length) {
      const hashVals = [];
      for (let i = 0; i < shapeNums.length; i += 1) {
        if (shapeNums[i] === '#') hashVals.push(lineNums[i]);
      }
      if (hashVals.length === 1) return Math.abs(hashVals[0]);
      if (hashVals.length === 2 && /#\s+to\s+\+?#/i.test(tableEntry.shape)) {
        return round((hashVals[0] + hashVals[1]) / 2, 2);
      }
      if (hashVals.length > 0) return Math.abs(hashVals[0]);
    }
  }
  const direct = finite(mod?.value);
  if (direct !== null && direct > 0) return direct;
  const first = Number(line.match(/[+-]?\d+(?:\.\d+)?/)?.[0]);
  return Number.isFinite(first) && first > 0 ? Math.abs(first) : null;
}

function isSteppedMod(mod, tableEntry, itemClass = '') {
  if (tableEntry?.isStepped === true) return true;
  const line = textOf(mod);
  if (/^\+?\d+ to Level of .+Skills?$/i.test(line)) return true;
  if (/^\d+% increased Movement Speed$/i.test(line) && /boots?/i.test(itemClass)) return true;
  if (/Charm Slots?$/i.test(line)) return true;
  if (/(?:additional Arrows?|additional Bolts?|additional Projectiles?)/i.test(line)) return true;
  if (/^\+?\d+ to Spirit$/i.test(line) && /\b(?:body armou?rs?|amulets?|sceptres?)\b/i.test(itemClass)) return true;
  return false;
}

function findTierForRoll(tableEntry, roll) {
  if (!tableEntry || !Array.isArray(tableEntry.tiers) || !tableEntry.tiers.length || !positive(roll)) return null;
  // Tiers are ordered Tier 1 (highest) to Tier N (lowest)
  for (const t of tableEntry.tiers) {
    if (roll >= t.min - 1e-6 && roll <= t.max + 1e-6) return t;
  }
  // Above T1 max (e.g. sanctified / catalyst) -> T1
  if (roll > tableEntry.tiers[0].max) return tableEntry.tiers[0];
  // Below lowest min -> lowest tier
  for (let i = tableEntry.tiers.length - 1; i >= 0; i -= 1) {
    if (roll >= tableEntry.tiers[i].min) return tableEntry.tiers[i];
  }
  return tableEntry.tiers[tableEntry.tiers.length - 1];
}

function tierFloorForRoll(tableEntry, roll, stepped) {
  if (!positive(roll)) return null;
  if (stepped) return roll;
  const tier = findTierForRoll(tableEntry, roll);
  if (tier && positive(tier.min)) {
    return Math.min(roll, round(tier.min, 2));
  }
  return round(roll * 0.85, 2);
}

function lowerTierFloor(tableEntry, currentFloor, stepped) {
  if (stepped || !positive(currentFloor)) return currentFloor;
  if (tableEntry && Array.isArray(tableEntry.tiers) && tableEntry.tiers.length > 1) {
    const idx = tableEntry.tiers.findIndex((t) => currentFloor >= t.min - 1e-6);
    if (idx >= 0 && idx + 1 < tableEntry.tiers.length) {
      return round(tableEntry.tiers[idx + 1].min, 2);
    }
  }
  return round(currentFloor * 0.85, 2);
}

function scoreModWithTable(itemClass, mod, baseType = '') {
  const line = textOf(mod);
  if (!line || FILLER.test(line)) return { weight: 0, tier: null, stepped: false, entry: null, roll: null };
  const entry = lookupModTableEntry(itemClass, mod, baseType);
  const roll = extractModRoll(mod, entry);
  const stepped = isSteppedMod(mod, entry, itemClass);
  if (entry) {
    const classWeight = positive(entry.classWeight) || 20;
    const minRoll = finite(entry.minRoll) ?? 0;
    const maxRoll = finite(entry.maxRoll) ?? Math.max(minRoll + 1, roll || 1);
    const tierObj = findTierForRoll(entry, roll);
    const tier = Number.isInteger(mod?.tier) ? mod.tier : (tierObj?.tier ?? null);
    let weight;
    if (stepped) {
      const stepPos = roll !== null ? clamp((roll - minRoll) / Math.max(1, maxRoll - minRoll), 0, 1) : 0.5;
      weight = round(classWeight * (0.25 + 0.75 * stepPos), 2);
    } else {
      const position = roll !== null ? clamp((roll - minRoll) / Math.max(1e-9, maxRoll - minRoll), 0, 1) : 0.5;
      weight = round(classWeight * (0.05 + 0.95 * position * position), 2);
    }
    return { weight, tier, stepped, entry, roll, tierObj };
  }
  // Heuristic fallback when mod is not in table (e.g. synthetic test mod)
  const fallbackWeight = MINOR.test(line) ? 5 : 25;
  return { weight: fallbackWeight, tier: Number.isInteger(mod?.tier) ? mod.tier : null, stepped, entry: null, roll, tierObj: null };
}

function scoreItemWithTable(item) {
  if (!item) return { totalScore: 0, modScores: [] };
  const slot = slotOf(item);
  const mods = listMods(withoutRunes(item)).filter((mod) => (item.corrupted || lower(mod.type) !== 'implicit') && lower(mod.type) !== 'enchant');
  let totalScore = 0;
  const modScores = [];
  for (const mod of mods) {
    const s = scoreModWithTable(item.itemClass, mod, item.baseType);
    // Avoid double-counting local defence/weapon mods that are scored via equipment totals below
    const isLocalCovered = Boolean(s.entry?.localTotal) && (
      (slot === 'weapon' && ['pdps', 'edps', 'dps'].includes(s.entry.localTotal)) ||
      ((slot === 'armour' || slot === 'focus') && ['ar', 'ev', 'es', 'defence', 'block'].includes(s.entry.localTotal))
    );
    if (!isLocalCovered) totalScore += s.weight;
    modScores.push({ mod, ...s, isLocalCovered });
  }
  const stats = actualStats(item);
  if (slot === 'weapon') {
    if (positive(stats.pdps)) totalScore += round(Math.min(140, stats.pdps / 4), 2);
    if (positive(stats.edps)) totalScore += round(Math.min(120, stats.edps / 4), 2);
    if (!positive(stats.pdps) && !positive(stats.edps) && positive(stats.dps)) totalScore += round(Math.min(120, stats.dps / 4), 2);
  } else if (slot === 'armour' || slot === 'focus') {
    if (positive(stats.armour)) totalScore += round(Math.min(90, stats.armour / 12), 2);
    if (positive(stats.evasion)) totalScore += round(Math.min(90, stats.evasion / 12), 2);
    if (positive(stats.energyShield)) totalScore += round(Math.min(100, stats.energyShield / 4), 2);
    if (positive(stats.block)) totalScore += round(Math.min(60, stats.block * 1.5), 2);
    if (positive(stats.spirit)) totalScore += round(Math.min(95, stats.spirit * 1.5), 2);
  } else if (slot === 'caster' && positive(stats.spirit)) {
    totalScore += round(Math.min(95, stats.spirit * 0.8), 2);
  }
  return { totalScore: round(totalScore, 2), modScores };
}

function scoreListingWithTable(targetItem, listingItem) {
  const target = scoreItemWithTable(targetItem);
  const listing = scoreItemWithTable(listingItem);
  if (target.totalScore <= 0) {
    return { targetScore: 0, listingScore: listing.totalScore, ratio: 1, isGoodRatio: true };
  }
  const ratio = round(listing.totalScore / target.totalScore, 4);
  return {
    targetScore: target.totalScore,
    listingScore: listing.totalScore,
    ratio,
    isGoodRatio: ratio >= 0.80 && ratio <= 1.25,
  };
}

// ---------------------------------------------------------------------------
// Slot, Eligibility, Currency & Stats Helpers
// ---------------------------------------------------------------------------

function slotOf(item) {
  const itemClass = boundedText(item?.itemClass);
  if (!itemClass || EXCLUDED_CLASS.test(itemClass)) return null;
  if (WEAPON_CLASS.test(itemClass)) return CASTERS.test(itemClass) ? 'caster' : 'weapon';
  if (ARMOUR_CLASS.test(itemClass)) return /quivers?/i.test(itemClass) ? 'quiver' : /foci|focus/i.test(itemClass) ? 'focus' : 'armour';
  if (ACCESSORY_CLASS.test(itemClass)) return 'accessory';
  if (/\bjewels?\b/i.test(itemClass)) return 'jewel';
  return null;
}

function isChoiceUniqueName(name) {
  return CHOICE_UNIQUE_SET.has(lower(name));
}

function isChangedUnique(item) {
  if (!item || lower(item.rarity) !== 'unique') return false;
  const hasAnoint = listMods(item).some((mod) => mod.type === 'enchant' && /^Allocates\s+/i.test(textOf(mod)));
  const limit = ordinarySocketLimit(item);
  const hasExtraSocket = limit !== null && positive(item.runeSockets) > limit;
  return Boolean(item.corrupted || item.twiceCorrupted || item.cultivated || item.isFoil || hasAnoint || hasExtraSocket);
}

function isAutoPriceEligible(item) {
  const slot = slotOf(item);
  if (!item || item.unidentified || item.isWaystone || !slot) return false;
  const rarity = lower(item.rarity);
  if (rarity === 'rare') return true;
  if (rarity === 'unique') {
    const nm = boundedText(item.name);
    if (/^(?:Megalomaniac|Voices)$/i.test(nm)) {
      return listMods(item).some((mod) => /^Allocates /i.test(textOf(mod)));
    }
    if (isChoiceUniqueName(nm) || /^The Adorned$/i.test(nm)) return true;
    return isChangedUnique(item);
  }
  if (slot === 'jewel' || !['normal', 'magic'].includes(rarity)) return false;
  return listMods(item).some((mod) => mod.type === 'enchant' && /^Allocates\s+/i.test(textOf(mod)))
    || (finite(item.itemLevel) >= 65 && !item.corrupted && !item.mirrored);
}

const CURRENCY_NAMES = [
  ['exalted', 'ex', 'exa', 'exalted orb'],
  ['divine', 'div', 'divine orb'],
  ['chaos', 'c', 'chaos orb'],
  ['vaal', 'vaal orb'],
  ['regal', 'regal orb'],
  ['alch', 'alchemy', 'orb of alchemy'],
  ['annul', 'annulment', 'orb of annulment'],
  ['chance', 'orb of chance'],
  ['aug', 'augment', 'orb of augmentation'],
  ['transmute', 'orb of transmutation'],
  ['mirror', 'mirror of kalandra'],
];
function currencyNames(currency) {
  const name = lower(currency).replace(/-/g, ' ');
  return CURRENCY_NAMES.find((names) => names.includes(name)) || [name];
}

function rateFor(currencyRates, names) {
  if (!currencyRates || currencyRates.exaltedConversionVerified !== true) return null;
  if (names[0] === 'chaos' && positive(currencyRates.chaosExaltedRate)) return positive(currencyRates.chaosExaltedRate);
  const normalized = names.map(lower);
  const rows = Array.isArray(currencyRates.rates) ? currencyRates.rates.slice(0, 600) : [];
  const row = rows.find((entry) => normalized.includes(lower(entry?.id)) || normalized.includes(lower(entry?.name)));
  const rowValue = positive(row?.exactExaltedValue) || positive(row?.exaltedValue);
  if (rowValue) return rowValue;
  for (const name of normalized) {
    const value = currencyRates.map?.[name] ?? currencyRates[name];
    if (positive(value)) return value;
  }
  return null;
}

function divineRate(currencyRates) {
  if (currencyRates?.exaltedConversionVerified !== true) return null;
  return positive(currencyRates?.divineExaltedRate) || rateFor(currencyRates, ['divine orb', 'divine', 'div']);
}

function priceInEx(amount, currency, currencyRates) {
  if (!positive(amount)) return null;
  const names = currencyNames(currency);
  if (names[0] === 'exalted') return amount;
  const conversion = names[0] === 'divine' ? divineRate(currencyRates) : rateFor(currencyRates, names);
  return conversion ? amount * conversion : null;
}

function actualStats(item) {
  return {
    pdps: finite(item?.pdps) ?? finite(item?.weapon?.pDps),
    edps: finite(item?.edps) ?? finite(item?.weapon?.eDps),
    cdps: finite(item?.cdps) ?? finite(item?.weapon?.cDps),
    dps: finite(item?.dps) ?? finite(item?.weapon?.totalDps),
    aps: finite(item?.aps) ?? finite(item?.weapon?.aps),
    crit: finite(item?.crit) ?? finite(item?.weapon?.critChance),
    armour: finite(item?.armour) ?? finite(item?.defences?.armour),
    evasion: finite(item?.evasion) ?? finite(item?.defences?.evasion),
    energyShield: finite(item?.energyShield) ?? finite(item?.defences?.energyShield),
    ward: finite(item?.ward) ?? finite(item?.defences?.ward),
    spirit: finite(item?.spirit) ?? finite(item?.defences?.spirit),
    block: finite(item?.block) ?? finite(item?.defences?.block),
  };
}

function localIncrease(mods, property) {
  let increased = 0;
  let reliable = true;
  for (const mod of mods) {
    const line = textOf(mod);
    if (/\bglobal\b/i.test(line)) continue;
    if (property === 'pdps') {
      const exact = line.match(/^([+-]?\d+(?:\.\d+)?)% increased Physical Damage$/i);
      if (exact) increased += Number(exact[1]);
      else if (/% increased (?:local )?Physical Damage/i.test(line)) reliable = false;
    } else {
      const match = line.match(/^([+-]?\d+(?:\.\d+)?)% increased (Armour(?:(?:,| and)? Evasion(?: Rating)?)?(?: and Energy Shield)?|Evasion(?: Rating)?(?: and Energy Shield)?|Energy Shield|Defences)$/i);
      if (match && (/^Defences$/i.test(match[2]) || new RegExp(property === 'energyShield' ? 'Energy Shield' : property, 'i').test(match[2]))) {
        increased += Number(match[1]);
      } else if (!match && /% increased (?:local )?(?:Armour|Evasion|Energy Shield|Defences)/i.test(line)) {
        reliable = false;
      }
    }
  }
  return { increased, reliable };
}

function ordinarySocketLimit(item) {
  const klass = boundedText(item?.itemClass);
  if (/\b(?:body armou?rs?|bows?|crossbows?|staves|staff|quarterstaves|quarterstaff|warstaves|warstaff|two.hand)\b/i.test(klass)) return 2;
  if (/\btraps?\b/i.test(klass)) return 0;
  if (/\b(?:one.hand|wands?|helmets?|gloves?|boots?|tower shields?|crest shields?|shields?|bucklers?|targes?|foci|focus|spears?|daggers?|claws?|flails?)\b/i.test(klass)) return 1;
  return null;
}

// Trade-indexed stats: scale actualStats strictly to max(20%, actualQuality) for modifiable
// armour/focus/phys weapons, with ACTUAL socketed runes only (NEVER project un-socketed runes!).
function tradeIndexedStats(item) {
  const stats = actualStats(item);
  const slot = slotOf(item);
  const indexed = { ...stats };
  const isQualityable = slot === 'weapon' || slot === 'armour' || slot === 'focus';
  const modifiable = !item?.corrupted && !item?.mirrored && !item?.sanctified && !item?.unmodifiable && !item?.unidentified;
  const quality = finite(item?.quality);
  const actualQuality = quality === null && isQualityable ? 0 : quality;
  const targetQuality = modifiable && isQualityable && actualQuality >= 0 && actualQuality < 20 ? 20 : actualQuality;
  const factor = (targetQuality !== null && actualQuality !== null && targetQuality > actualQuality)
    ? (100 + targetQuality) / (100 + actualQuality) : 1;
  if (factor > 1) {
    if (slot === 'weapon' && positive(stats.pdps)) {
      indexed.pdps = round(stats.pdps * factor, 1);
      if (positive(stats.dps)) indexed.dps = round(stats.dps - stats.pdps + indexed.pdps, 1);
    } else if (slot === 'armour' || slot === 'focus') {
      for (const prop of ['armour', 'evasion', 'energyShield']) {
        if (positive(stats[prop])) indexed[prop] = round(stats[prop] * factor, 0);
      }
    }
  }
  return indexed;
}

function pickCheapestIronRune(currencyRates) {
  const ironUnit = rateFor(currencyRates, ['Iron Rune']);
  const greaterUnit = rateFor(currencyRates, ['Greater Iron Rune']);
  if (ironUnit !== null && greaterUnit !== null) {
    return greaterUnit <= ironUnit
      ? { material: 'Greater Iron Rune', unit: greaterUnit }
      : { material: 'Iron Rune', unit: ironUnit };
  }
  if (ironUnit !== null) return { material: 'Iron Rune', unit: ironUnit };
  if (greaterUnit !== null) return { material: 'Greater Iron Rune', unit: greaterUnit };
  return { material: 'Iron Rune', unit: null };
}

function normalizeProspectiveItem(item, { currencyRates, ocrCapture = false, ocrIncompleteRead = false } = {}) {
  const stats = actualStats(item);
  const prospective = { ...stats };
  const slot = slotOf(item);
  const mods = listMods(item);
  const fromOcr = Boolean(ocrCapture || ocrIncompleteRead || item?.ocrCapture || item?.ocrIncompleteRead);
  const casterRune = /\b(?:wands?|staves|staff)\b/i.test(boundedText(item?.itemClass)) && slot === 'caster';
  // Fix #4: Wands & Staves quality only affects granted skills — NEVER project or charge Arcanist's Etcher!
  const qualityable = slot === 'weapon' || slot === 'armour' || slot === 'focus';
  const eligible = lower(item?.rarity) === 'rare' && (qualityable || casterRune) &&
    !item?.corrupted && !item?.mirrored && !item?.sanctified && !item?.unmodifiable && !item?.unidentified;
  const quality = finite(item?.quality);
  const actualQuality = quality === null && qualityable ? 0 : quality;
  // Respect >20% Exceptional quality (up to 30% / 50% cap) — never reduce quality or charge above 20%!
  const targetQuality = (eligible && qualityable && actualQuality >= 0 && actualQuality < 20) ? 20 : actualQuality;
  const qualityGain = (qualityable && targetQuality !== null && actualQuality !== null && targetQuality > actualQuality)
    ? targetQuality - actualQuality : 0;
  const qualityFactor = qualityGain > 0 ? (100 + targetQuality) / (100 + actualQuality) : 1;
  const totalSockets = finite(item?.runeSockets);
  const filledSockets = finite(item?.filledRuneSockets);
  // Screen OCR tooltips cannot prove socket occupancy — never project Iron Rune upgrades on OCR captures!
  const knownSockets = !fromOcr && Number.isInteger(totalSockets) && totalSockets >= 0 && totalSockets <= 12 &&
    Number.isInteger(filledSockets) && filledSockets >= 0 && filledSockets <= totalSockets && item?.runeSocketOccupancyKnown !== false;
  const isTrap = /\btraps?\b/i.test(boundedText(item?.itemClass));
  const runeEffect = isTrap ? null : casterRune ? 'spell' : slot === 'weapon' ? 'physical' : ['armour', 'focus'].includes(slot) ? 'defence' : null;
  const bonus = mods.reduce((sum, mod) => {
    const m = textOf(mod).match(/^(\d+)% (increased|reduced) effect of Socketed (?:Augment Items|Augments|Runes)$/i);
    return m ? sum + Number(m[1]) * (/reduced/i.test(m[2]) ? -1 : 1) : sum;
  }, 0);
  const ironRoll = Math.trunc((casterRune ? 40 : 16) * (100 + bonus) / 100);
  const desiredLimit = ordinarySocketLimit(item);
  const socketsAdded = eligible && knownSockets && runeEffect && desiredLimit !== null ? Math.max(0, desiredLimit - totalSockets) : 0;
  const targetSockets = knownSockets ? totalSockets + socketsAdded : null;
  const runesAdded = eligible && knownSockets && runeEffect ? Math.max(0, targetSockets - filledSockets) : 0;
  let uncertainProjection = Boolean(eligible && ((!knownSockets && !isTrap && !fromOcr) || (runeEffect && desiredLimit === null)));
  const affected = ['pdps', 'armour', 'evasion', 'energyShield'];
  for (const property of affected) {
    if (!positive(stats[property])) continue;
    const qualityApplies = property === 'pdps' ? slot === 'weapon' : slot === 'armour' || slot === 'focus';
    let factor = qualityApplies ? qualityFactor : 1;
    const runeApplies = property === 'pdps' ? runeEffect === 'physical' : runeEffect === 'defence';
    if (runeApplies && runesAdded) {
      const { increased, reliable } = localIncrease(mods, property);
      const existing = 100 + increased;
      if (Array.isArray(item.mods) && reliable && existing > 0) {
        const base = Math.round(stats[property] * 10000 / (existing * (100 + (actualQuality || 0))));
        if (property !== 'pdps' && Math.round(base * existing * (100 + (actualQuality || 0)) / 10000) === stats[property]) {
          prospective[property] = Math.round(base * (existing + ironRoll * runesAdded) * (100 + (targetQuality || 0)) / 10000);
          continue;
        }
        factor *= (existing + ironRoll * runesAdded) / existing;
      } else {
        uncertainProjection = true;
      }
    }
    prospective[property] = round(stats[property] * factor, property === 'pdps' ? 1 : 0);
  }
  if (stats.dps !== null && stats.pdps !== null && prospective.pdps !== null) {
    prospective.dps = round(stats.dps - stats.pdps + prospective.pdps, 1);
  }
  const upgrades = [];
  if (qualityGain > 0) {
    const material = slot === 'weapon' ? "Blacksmith's Whetstone" : "Armourer's Scrap";
    const unit = rateFor(currencyRates, [material]);
    upgrades.push({
      kind: 'quality',
      material,
      quantity: qualityGain,
      costEx: unit === null ? null : qualityGain * unit,
      estimatedQuantity: true,
    });
  }
  if (socketsAdded > 0) {
    const unit = rateFor(currencyRates, ["Artificer's Orb"]);
    upgrades.push({
      kind: 'socket',
      material: "Artificer's Orb",
      quantity: socketsAdded,
      costEx: unit === null ? null : socketsAdded * unit,
      estimatedQuantity: false,
    });
  }
  if (runesAdded > 0) {
    const pickedRune = pickCheapestIronRune(currencyRates);
    upgrades.push({
      kind: 'rune',
      material: pickedRune.material,
      quantity: runesAdded,
      costEx: pickedRune.unit === null ? null : runesAdded * pickedRune.unit,
      estimatedQuantity: false,
    });
  }
  const costKnown = upgrades.every((upgrade) => upgrade.costEx !== null);
  const upgradeCostEx = costKnown ? roundPrice(upgrades.reduce((sum, upgrade) => sum + upgrade.costEx, 0)) : null;
  const finishNote = upgrades.length && upgradeCostEx !== null
    ? `Finish it: about ${upgradeCostEx} Ex`
    : null;
  return {
    ...item,
    ...prospective,
    actualStats: stats,
    prospectiveStats: prospective,
    actualQuality,
    quality: targetQuality,
    qualityGain,
    runeEffect,
    runesAdded,
    socketsAdded,
    prospectiveRuneSockets: targetSockets,
    prospectiveFilledRuneSockets: knownSockets ? filledSockets + runesAdded : null,
    addedSpellDamage: runeEffect === 'spell' ? runesAdded * ironRoll : 0,
    upgrades,
    upgradeCostEx,
    upgradeCostKnown: costKnown,
    finishNote,
    upgradeCostLabel: !upgrades.length ? 'No upgrades projected' : costKnown
      ? (qualityGain ? 'Live unit prices; conservative quality-material quantity estimate' : `Live ${upgrades.find((u) => u.kind === 'rune')?.material || 'Iron Rune'} quote`)
      : 'Upgrade cost unavailable (missing verified currency or rune quotes)',
    qualityAssumedZero: quality === null && qualityable,
    uncertainProjection,
  };
}

// ---------------------------------------------------------------------------
// Anointments & Delirium Recipe Cost (Fix #15)
// ---------------------------------------------------------------------------

function keyOfTemplate(value) {
  return lower(value).replace(/\((?:local|global)\)/g, '').replace(/[+-]?#/g, '#').replace(/[^a-z0-9#% ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function resolveAnointment(line, index, origin = 'enchant') {
  const name = line.match(/^Allocates\s+(.+)$/i)?.[1];
  if (!name) return null;
  const lookup = (key) => {
    const hits = index instanceof Map ? index.get(key) : index?.[key];
    return [].concat(hits || []).filter((hit) => hit?.id?.startsWith(origin + '.') && /^(?:explicit|enchant)\.[\w.-]+(?:\|\d+)?$/.test(hit.id));
  };
  const normalized = (text) => lower(text).replace(/\s+/g, ' ').replace(/^allocates /, '').trim();
  const matches = new Map();
  for (const stat of lookup('allocates #')) {
    const options = stat.option?.options || stat.options;
    if (!Array.isArray(options)) continue;
    for (const option of options) {
      if (normalized(option?.text) !== normalized(name)) continue;
      if (Number.isSafeInteger(option.id) || (typeof option.id === 'string' && /^[\w.-]{1,100}$/.test(option.id))) {
        matches.set(String(option.id), { id: stat.id, value: { option: option.id } });
      }
    }
  }
  for (const hit of lookup(keyOfTemplate(line))) {
    if (normalized(hit.text) !== normalized(name)) continue;
    const key = hit.id.split('|')[1] || hit.id;
    if (!matches.has(key)) matches.set(key, { id: hit.id });
  }
  // Fallback to static MIT anoint-recipes.json optionId when Trade index doesn't have the notable
  // (skip fallback when an explicitly empty live outage index was passed, so outages stay disclosed cleanly)
  const emptyLiveIndex = index instanceof Map
    ? index.size === 0
    : Boolean(index && typeof index === 'object' && Object.keys(index).length === 0);
  if (!matches.size && origin === 'enchant' && !emptyLiveIndex) {
    const recipes = loadAnointRecipes();
    const rec = recipes?.notables?.[normalized(name)];
    if (rec && Number.isSafeInteger(rec.optionId)) {
      matches.set(String(rec.optionId), { id: `${rec.enchantStatId || 'enchant.stat_2954116742'}|${rec.optionId}` });
    }
  }
  const filters = [...matches.values()];
  if (!filters.length) return null;
  const first = filters[0];
  return {
    tradeStatId: first.id,
    tradeStatText: first.value ? 'Allocates #' : line,
    ...(first.value ? { tradeStatOption: first.value.option } : {}),
    ...(filters.length > 1 ? { allocationFilters: filters, tradeStatIds: [...new Set(filters.map((f) => f.id))] } : {}),
  };
}

function resolveAnointRecipeCost(notableName, currencyRates) {
  const cleanName = boundedText(notableName).replace(/^Allocates\s+/i, '').trim();
  if (!cleanName) return null;
  const recipes = loadAnointRecipes();
  const entry = recipes?.notables?.[lower(cleanName)];
  if (!entry || !Array.isArray(entry.recipe)) return null;
  let costEx = 0;
  let allKnown = true;
  const emotionQuotes = [];
  for (const emotion of entry.recipe) {
    const shortName = emotion.replace(/^(?:Diluted|Concentrated|Potent)\s+/i, '');
    const distilledAlias = emotion.replace(/\bLiquid\b/i, 'Distilled');
    const shortDistilled = shortName.replace(/\bLiquid\b/i, 'Distilled');
    const names = [emotion, shortName, distilledAlias, shortDistilled, deliriumEmotionId(emotion)].filter(Boolean);
    const unit = rateFor(currencyRates, [...new Set(names.flatMap(name => [name, name.toLowerCase().replace(/\s+/g, '-')]))]);
    emotionQuotes.push({ emotion, costEx: unit });
    if (unit === null) allKnown = false;
    else costEx += unit;
  }
  return {
    notable: entry.name || cleanName,
    recipe: [...entry.recipe],
    optionId: entry.optionId ?? null,
    enchantStatId: entry.enchantStatId || 'enchant.stat_2954116742',
    costEx: allKnown ? roundPrice(costEx) : null,
    emotionQuotes,
  };
}

// ---------------------------------------------------------------------------
// Economic Features Extraction (Backward-Compatible + Table-Enriched)
// ---------------------------------------------------------------------------

function featureWeight(key, slot) {
  if (key.startsWith('maxRes:')) return 12;
  if (['elementalRes', 'life', 'chaosRes', 'maximumEs'].includes(key)) return slot === 'weapon' || slot === 'caster' ? 3 : 7;
  if (['pdps', 'edps', 'cdps'].includes(key)) return slot === 'weapon' ? 10 : 3;
  if (key === 'spellPower') return slot === 'caster' || slot === 'focus' ? 10 : 5;
  if (key === 'gemLevels') return slot === 'caster' || slot === 'focus' ? 10 : 8;
  if (['armour', 'evasion', 'energyShield'].includes(key)) return slot === 'armour' || slot === 'focus' ? 8 : 4;
  if (key === 'movementSpeed') return slot === 'armour' ? 8 : 3;
  if (key === 'shieldParry' || key === 'raiseShield') return 7;
  if (['spirit', 'attackSpeed', 'castSpeed', 'critChance', 'critBonus', 'block'].includes(key)) return 6;
  return 4;
}

function extractEconomicFeatures(item, { currencyRates, prospective = true } = {}) {
  const normalized = prospective ? normalizeProspectiveItem(item, { currencyRates }) : { ...item, ...actualStats(item), addedSpellDamage: 0 };
  const slot = slotOf(item);
  const features = new Map();
  function add(key, label, value, mod = null, statFactor = 1) {
    if (!positive(value)) return;
    const feature = features.get(key) || { key, label, value: 0, weight: featureWeight(key, slot), mods: [] };
    feature.value += value;
    if (mod) feature.mods.push({ mod, value, statFactor });
    features.set(key, feature);
  }
  for (const mod of listMods(item)) {
    const line = textOf(mod);
    if (/^Allocates\s+(?!\d+\s+.*\bsockets?\b)\S/i.test(line)) {
      const key = 'anoint:' + lower(line);
      features.set(key, { key, label: line, value: 1, weight: 8, anointment: true, mods: [{ mod, value: 1, statFactor: 1 }] });
      continue;
    }
    const first = Number(line.match(/[+-]?\d+(?:\.\d+)?/)?.[0]);
    if (!line || !Number.isFinite(first) || first <= 0) continue;
    if (/(?:reduced Critical (?:Hit |Strike )?Chance against you|Hits against you have [\d.]+% reduced Critical (?:Hit |Strike )?Chance)/i.test(line)) {
      add('critChanceProtection', 'Reduced chance to take a critical hit', first, mod);
      continue;
    }
    if (/light radius|stun threshold|thorns|reflects.*damage|^\d+(?:\.\d+)?% (?:reduced|less) /i.test(line)) continue;
    const resistance = line.match(/^\+?(\d+(?:\.\d+)?)% to (.+) Resistances?$/i);
    if (resistance && /\bmaximum\b/i.test(resistance[2])) {
      add('maxRes:' + lower(resistance[2]), resistance[2] + ' resistance', first, mod);
      continue;
    }
    if (resistance) {
      const elements = resistance[2].match(/Fire|Cold|Lightning/gi) || [];
      const count = /all Elemental/i.test(resistance[2]) ? 3 : new Set(elements.map(lower)).size;
      if (count > 0) add('elementalRes', 'Total elemental resistance', first * count, mod, count);
      if (/\bChaos\b/i.test(resistance[2])) add('chaosRes', 'Chaos resistance', first, mod);
      continue;
    }
    if (/^\+?\d+ to maximum Life$/i.test(line)) add('life', 'Maximum life', first, mod);
    else if (/^\d+% increased maximum Life$/i.test(line)) add('lifePercent', 'Increased maximum life', first, mod);
    else if (slot !== 'armour' && slot !== 'focus' && /^\+?\d+ to maximum Energy Shield$/i.test(line)) add('maximumEs', 'Maximum energy shield', first, mod);
    else if (/^\d+% increased maximum Energy Shield$/i.test(line)) add('maximumEsPercent', 'Increased maximum energy shield', first, mod);
    else if (/^\d+% (?:increased|more) Spell Damage$/i.test(line)) add(/\bmore\b/i.test(line) ? 'moreSpell' : 'increasedSpell', 'Spell damage', first, mod);
    else if (/^\+?\d+ to Level of .+Skills?$/i.test(line)) add('gemLevels', 'Skill gem levels', first, mod);
    else if (/^\d+% increased Rarity of Items found/i.test(line)) add('rarity', 'Item rarity (all rolls)', first, mod);
    else if (/^\d+% increased Movement Speed$/i.test(line) && /boots?/i.test(item?.itemClass || '')) add('movementSpeed', 'Boot movement speed', first, mod);
    else if (/^\d+% increased Attack Speed$/i.test(line)) add('attackSpeed', 'Attack speed', first, mod);
    else if (/^\d+% increased Cast Speed$/i.test(line)) add('castSpeed', 'Cast speed', first, mod);
    else if (/Hits against you have [\d.]+% reduced Critical Damage Bonus/i.test(line)) add('critProtection', 'Reduced critical damage taken', first, mod);
    else if (/Critical (?:Hit |Strike )?Damage Bonus/i.test(line)) add('critBonus', 'Critical damage bonus', first, mod);
    else if (/Critical (?:Hit |Strike )?Chance/i.test(line)) add('critChance', 'Critical chance', first, mod);
    else if (/^\+?\d+ to Spirit$/i.test(line) && !positive(normalized.spirit)) add('spirit', 'Spirit', first, mod);
    else if (/Shield Parry/i.test(line)) add('shieldParry', 'Shield Parry', first, mod);
    else if (/Raise Shield/i.test(line)) add('raiseShield', 'Raise Shield', first, mod);
    else if (slot !== 'caster' && slot !== 'focus' && !FILLER.test(line) && /to Accuracy Rating/i.test(line) && first >= 100) add('accuracy', 'Accuracy rating', first, mod);
    else if (slot === 'jewel' && /^\d+% increased (?:[A-Za-z ]+ )?Damage$/i.test(line)) add('jewelDamage', 'Jewel damage', first, mod);
  }
  for (const mod of listMods(item)) {
    const line = textOf(mod);
    if (/(?:grants|skill|level)\b.*\bShield Parry\b/i.test(line) && !features.has('shieldParry')) add('shieldParry', 'Shield Parry', 1, mod);
    if (/(?:grants|skill|level)\b.*\bRaise Shield\b/i.test(line) && !features.has('raiseShield')) add('raiseShield', 'Raise Shield', 1, mod);
  }
  for (const [key, label] of [
    ['pdps', 'Physical DPS'], ['edps', 'Elemental DPS'], ['cdps', 'Chaos DPS'], ['armour', 'Armour'], ['evasion', 'Evasion'],
    ['energyShield', 'Energy shield'], ['spirit', 'Spirit'], ['block', 'Block chance'],
  ]) add(key, label, positive(normalized[key]));
  const increased = (features.get('increasedSpell')?.value || 0) + normalized.addedSpellDamage;
  const more = (features.get('moreSpell')?.mods || []).reduce((factor, entry) => factor * (1 + entry.value / 100), 1);
  if (increased || more !== 1) {
    const multiplier = ((1 + increased / 100) * more - 1) * 100;
    add('spellPower', 'Spell damage multiplier', round(multiplier, 2));
    features.get('spellPower').mods = [...(features.get('increasedSpell')?.mods || []), ...(features.get('moreSpell')?.mods || [])];
    features.delete('increasedSpell');
    features.delete('moreSpell');
    if (features.has('gemLevels')) features.get('gemLevels').weight += 2;
  }
  return [...features.values()].map((feature) => (feature.anointment ? feature : { ...feature, value: round(feature.value) }));
}

const PSEUDO_TEMPLATES = {
  elementalRes: ['+#% total Elemental Resistance'],
  life: ['+# total maximum Life'],
  chaosRes: ['+#% total to Chaos Resistance', '+#% total Chaos Resistance'],
  movementSpeed: ['#% increased Movement Speed'],
};
function livePseudo(featureKey, index) {
  for (const template of PSEUDO_TEMPLATES[featureKey] || []) {
    const entries = index instanceof Map ? index.get(keyOfTemplate(template)) : index?.[keyOfTemplate(template)];
    const hit = (Array.isArray(entries) ? entries : [entries]).find((entry) => entry?.type === 'pseudo' && typeof entry.id === 'string');
    if (hit) return hit.id;
  }
  return null;
}

function withoutRunes(item) {
  return { ...item, mods: listMods(item).filter((mod) => lower(mod?.type) !== 'rune' && !mod?.rune) };
}

// ---------------------------------------------------------------------------
// Query Builder (`and` + `count` + `not`), Smart ilvl/Base Lock & Self-Match (Fix #3, #8, #9)
// ---------------------------------------------------------------------------

function shouldLockBaseType(item) {
  const rarity = lower(item?.rarity);
  const slot = slotOf(item);
  if (!boundedText(item?.baseType)) return false;
  if (rarity === 'unique' || rarity === 'normal' || rarity === 'magic' || slot === 'jewel') return true;
  if (/\brune(?:forged|mastered)\b/i.test(item.baseType)) return true;
  if (/\b(?:twisted|distorted)\s+amulet\b/i.test(item.baseType)) return true;
  if (finite(item.quality) > 20) return true;
  const limit = ordinarySocketLimit(item);
  if (limit !== null && positive(item.runeSockets) > limit) return true;
  // Base has valuable implicits (excluding base granted skills)
  const hasImplicit = listMods(item).some((m) => lower(m.type) === 'implicit' && !/^Grants Skill:/i.test(textOf(m)));
  if (hasImplicit) return true;
  return false;
}

function smartIlvlGate(item) {
  const slot = slotOf(item);
  const rarity = lower(item?.rarity);
  const ilvl = finite(item?.itemLevel);
  if (slot === 'jewel' || rarity === 'unique' || !positive(ilvl)) return null;
  const table = loadPricerModTable();
  const classKey = resolveTableClassKey(item.itemClass, item.baseType);
  const gates = Array.isArray(table?.classes?.[classKey]?.ilvlGates) ? table.classes[classKey].ilvlGates : [82, 81, 80, 79, 75];
  const pickGate = () => {
    const valid = gates.filter((g) => g <= ilvl).sort((a, b) => b - a);
    return valid[0] || (rarity !== 'rare' ? ilvl : null);
  };
  if (rarity === 'normal' || rarity === 'magic') return pickGate();
  // Finished rare -> omit ilvl; rare with confirmed open craftable slot -> send exact class ilvl gate!
  const groups = explicitGroups(item);
  const exact = groups.length > 0 && groups.every((g) => g.verifiedSide && g.lines.every((m) => m.craftGroup != null));
  if (!exact) return null;
  const { maxPrefixes, maxSuffixes } = affixLimits(item);
  const hasOpenSlot = groups.length < (maxPrefixes + maxSuffixes);
  return hasOpenSlot && !item.corrupted && !item.mirrored && !item.sanctified && !item.unmodifiable ? pickGate() : null;
}

function isModCoveredByEquipment(line, equipment, slot, tableEntry) {
  const has = (k) => positive(equipment?.[k]?.min);
  if (tableEntry?.localTotal) {
    if (slot === 'weapon' && ['pdps', 'edps', 'dps'].includes(tableEntry.localTotal) && (has('pdps') || has('edps') || has('dps'))) return true;
    if ((slot === 'armour' || slot === 'focus') && tableEntry.localTotal === 'defence' && (has('ar') || has('ev') || has('es'))) return true;
    if ((slot === 'armour' || slot === 'focus') && ['ar', 'ev', 'es', 'block', 'spirit'].includes(tableEntry.localTotal) && has(tableEntry.localTotal)) return true;
  }
  if (has('spirit') && /^(?:\+?[\d.]+ to|[\d.]+% increased) Spirit$/i.test(line)) return true;
  if (has('block') && /^(?:\+?[\d.]+% to|[\d.]+% increased) Block chance$/i.test(line)) return true;
  if (slot === 'weapon' && (has('pdps') || has('dps')) && /^(?:Adds [\d.]+ to [\d.]+|[\d.]+% increased) Physical Damage$/i.test(line)) return true;
  if (slot === 'weapon' && (has('edps') || has('dps')) && /^Adds [\d.]+ to [\d.]+ (?:Fire|Cold|Lightning) Damage$/i.test(line)) return true;
  if (slot === 'weapon' && has('dps') && /^Adds [\d.]+ to [\d.]+ Chaos Damage$/i.test(line)) return true;
  if (slot === 'weapon' && (has('pdps') || has('edps') || has('dps')) && /^[\d.]+% increased Attack Speed$/i.test(line)) return true;
  const defence = line.match(/^(?:\+?[\d.]+ to |[\d.]+% increased )((?:Armour|Evasion(?: Rating)?|(?:maximum )?Energy Shield)(?:(?:, | and )(?:Armour|Evasion(?: Rating)?|Energy Shield))*)$/i);
  if (defence && (slot === 'armour' || slot === 'focus')) {
    return defence[1].split(/, | and /i).every((name) => has(/armour/i.test(name) ? 'ar' : /evasion/i.test(name) ? 'ev' : 'es'));
  }
  return false;
}

function classifyDefiningRole(candidate, item, slot, isAttackRing) {
  const klass = lower(item?.itemClass);
  const line = candidate.lines?.[0] || '';
  if (slot === 'jewel') return true;
  if (candidate.stepped) return true;
  if (/\bboots?\b/i.test(klass) && /Movement Speed/i.test(line)) return true;
  if (/\b(?:wands?|staves|staff|foci|focus|amulets?)\b/i.test(klass) && /to Level of .+Skills?/i.test(line)) return true;
  if (/\b(?:wands?|staves|staff)\b/i.test(klass) && /(?:more|increased) (?:Spell|Fire|Cold|Lightning|Chaos|Physical) Damage/i.test(line)) return true;
  if (/\bsceptres?\b/i.test(klass) && /(?:Allies|Minions?|Spirit)/i.test(line)) return true;
  if (/\bquivers?\b/i.test(klass) && /(?:additional Arrow|Bow Skills|damage to Attacks)/i.test(line)) return true;
  if (/\bbelts?\b/i.test(klass) && /Charm Slots?/i.test(line)) return true;
  if (/\brings?\b/i.test(klass)) {
    if (isAttackRing && /^Adds .+ damage to Attacks/i.test(line)) return true;
    if (!isAttackRing && /(?:Cast Speed|increased (?:Fire|Cold|Lightning|Chaos|Spell) Damage)/i.test(line)) return true;
  }
  if (candidate.entry?.roleHint === 'defining' && candidate.weight >= 45) return true;
  return false;
}

function verifySelfMatch(item, query) {
  const clamped = [];
  if (!item || !query || typeof query !== 'object') return { ok: true, clamped };
  const indexed = tradeIndexedStats(item);
  const equipMap = { pdps: 'pdps', edps: 'edps', dps: 'dps', ar: 'armour', ev: 'evasion', es: 'energyShield', spirit: 'spirit', block: 'block' };
  const equip = query.filters?.equipment_filters?.filters;
  if (equip && typeof equip === 'object') {
    for (const [key, prop] of Object.entries(equipMap)) {
      const bound = equip[key];
      const own = finite(indexed[prop]);
      if (bound && positive(bound.min) && own !== null && bound.min > own) {
        clamped.push({ filter: `equipment.${key}`, from: bound.min, to: own });
        bound.min = round(own, 1);
      }
    }
    if (equip.rune_sockets && positive(equip.rune_sockets.min)) {
      const ownSockets = finite(item.runeSockets);
      if (ownSockets !== null && equip.rune_sockets.min > ownSockets) {
        clamped.push({ filter: 'equipment.rune_sockets', from: equip.rune_sockets.min, to: ownSockets });
        equip.rune_sockets.min = ownSockets;
      }
    }
  }
  const typeF = query.filters?.type_filters?.filters;
  if (typeF?.ilvl && positive(typeF.ilvl.min) && positive(item.itemLevel) && typeF.ilvl.min > item.itemLevel) {
    clamped.push({ filter: 'type.ilvl', from: typeF.ilvl.min, to: item.itemLevel });
    typeF.ilvl.min = item.itemLevel;
  }
  // Check stat filter floors against item's own sums for each stat ID
  const ownByStatId = new Map();
  for (const mod of listMods(withoutRunes(item))) {
    if (typeof mod.tradeStatId !== 'string') continue;
    const entry = lookupModTableEntry(item.itemClass, mod, item.baseType);
    const val = extractModRoll(mod, entry);
    if (val === null) continue;
    const signed = mod.tradeStatNegated ? -val : val;
    ownByStatId.set(mod.tradeStatId, (ownByStatId.get(mod.tradeStatId) || 0) + signed);
  }
  for (const group of Array.isArray(query.stats) ? query.stats : []) {
    if (!group || group.type === 'not') continue;
    for (const filter of Array.isArray(group.filters) ? group.filters : []) {
      if (!filter?.value || !ownByStatId.has(filter.id)) continue;
      const own = ownByStatId.get(filter.id);
      if (finite(filter.value.min) !== null && filter.value.min > own) {
        clamped.push({ filter: filter.id, from: filter.value.min, to: own });
        filter.value.min = round(own, 2);
      }
      if (finite(filter.value.max) !== null && filter.value.max < own) {
        clamped.push({ filter: filter.id, from: filter.value.max, to: own });
        filter.value.max = round(own, 2);
      }
    }
  }
  return { ok: true, clamped };
}

function buildAutoPricePlan(item, { category, currencyRates, resolvedStatIds } = {}) {
  const rarity = lower(item?.rarity);
  if (!isAutoPriceEligible(item)) return null;
  const slot = slotOf(item);
  const indexed = tradeIndexedStats(item);
  const cleanItem = withoutRunes(item);
  const features = extractEconomicFeatures(cleanItem, { currencyRates, prospective: false });

  // Resolve exact category (splitting all 4 shield categories!)
  const resolvedCategory = (typeof category === 'string' && /^[a-z0-9_.-]{1,80}$/i.test(category))
    ? (category === 'armour.shield' ? (inferShieldCategoryFromBase(item.baseType) || 'armour.shield') : category)
    : (equipmentCategory(item.itemClass, item.baseType) || inferShieldCategoryFromBase(item.baseType) || (slot === 'jewel' ? 'jewel' : null));

  const typeFilters = { rarity: { option: rarity === 'unique' && item.isFoil ? 'uniquefoil' : rarity } };
  if (resolvedCategory && rarity !== 'unique') typeFilters.category = { option: resolvedCategory };
  const ilvlGate = smartIlvlGate(item);
  if (ilvlGate !== null && ilvlGate > 0) typeFilters.ilvl = { min: ilvlGate };
  if (rarity !== 'rare' && rarity !== 'unique' && positive(item.quality)) typeFilters.quality = { min: item.quality };

  // Equipment filters: strictly Trade-indexed stats (max(20%, actualQuality), actual socketed runes ONLY).
  // Conservative guardrail: do NOT send `ward` in equipment_filters (unconfirmed live indexing); disclose instead!
  const equipment = {};
  if (rarity === 'rare') {
    for (const [prop, key] of [
      ['pdps', 'pdps'], ['edps', 'edps'],
      ['armour', 'ar'], ['evasion', 'ev'], ['energyShield', 'es'],
      ['spirit', 'spirit'], ['block', 'block'],
    ]) {
      const value = indexed[prop];
      if (positive(value) && (slot !== 'caster' || !['pdps', 'edps'].includes(prop))) {
        equipment[key] = { min: round(value * 0.90, 1) };
      }
    }
    if (slot === 'weapon' && (positive(indexed.cdps) || (!equipment.pdps && !equipment.edps)) && positive(indexed.dps)) {
      equipment.dps = { min: round(indexed.dps * 0.90, 1) };
    }
    // Only filter rune_sockets when Exceptional (above ordinary limit) so ordinary 0-socket items still find finished comparables
    const limit = ordinarySocketLimit(item);
    if (limit !== null && positive(item.runeSockets) > limit) {
      equipment.rune_sockets = { min: item.runeSockets };
    }
  } else if (positive(item.runeSockets)) {
    const limit = ordinarySocketLimit(item);
    if (limit !== null && item.runeSockets > limit) equipment.rune_sockets = { min: item.runeSockets };
  }

  // Up-front item states (Fix #3):
  // Plain rares send corrupted/mirrored/sanctified/fractured_item = false.
  // Leave desecrated and crafted OPEN on finished rares!
  const misc = {};
  if (rarity === 'unique' && /^Voices$/i.test(item.name) && !item.corrupted) {
    item = { ...item, corrupted: true };
  }
  for (const [field, key] of [
    ['corrupted', 'corrupted'],
    ['mirrored', 'mirrored'],
    ['sanctified', 'sanctified'],
    ['fractured', 'fractured_item'],
  ]) {
    if (item[field] === true) misc[key] = { option: 'true' };
    else if (item[field] === false) misc[key] = { option: 'false' };
  }
  if (item.corrupted) misc.twice_corrupted = { option: String(Boolean(item.twiceCorrupted)) };

  // Anointments (Fix #15)
  const isTwistedAmulet = /\b(?:twisted|distorted)\s+amulet\b/i.test(boundedText(item.baseType));
  const isLockedItem = Boolean(item.corrupted || item.mirrored || item.sanctified || item.unmodifiable);
  const anointMods = listMods(item).filter((m) => m.type === 'enchant' && /^Allocates\s+(?!\d+\s+.*\bsockets?\b)\S/i.test(textOf(m)));
  const isDoubleAnoint = isTwistedAmulet || anointMods.length >= 2;
  const omitSingleModifiableAnoint = rarity === 'rare' && !isLockedItem && !isDoubleAnoint && anointMods.length === 1;

  const anoints = anointMods.map((mod) => {
    const label = textOf(mod);
    const match = resolveAnointment(label, resolvedStatIds, 'enchant') || mod;
    const option = match.tradeStatOption;
    const filter = /^enchant\.[\w.-]+(?:\|\d+)?$/.test(match.tradeStatId || '')
      ? { id: match.tradeStatId, ...(option != null ? { value: { option } } : {}) }
      : null;
    const recipeInfo = resolveAnointRecipeCost(label, currencyRates);
    return {
      label,
      filter,
      alternatives: match.allocationFilters,
      omittedOnFirstSearch: omitSingleModifiableAnoint,
      recipeInfo,
    };
  });

  // Collect table-weighted modifier candidates (Fix #8 + Fix #9)
  const isRing = /\brings?\b/i.test(item.itemClass || '');
  const flatAttackMods = listMods(cleanItem).filter((m) => /^Adds .+ damage to Attacks/i.test(textOf(m)));
  const isAttackRing = isRing && flatAttackMods.length > 0;

  const candidateMap = new Map();
  const consideredMods = listMods(cleanItem).filter((mod) => {
    const t = lower(mod.type);
    if (t === 'enchant' || t === 'rune') return false;
    if (t === 'implicit' && !item.corrupted) return false;
    if (/^Grants Skill:/i.test(textOf(mod))) return false;
    if (mod.forgemark) return false;
    return Boolean(textOf(mod));
  });

  // Group pseudo-eligible bare elemental resistance / life / chaos resistance when Trade index provides pseudo IDs
  const consumedByPseudo = new Set();
  for (const featKey of ['elementalRes', 'life', 'chaosRes']) {
    const pseudoId = livePseudo(featKey, resolvedStatIds);
    if (!pseudoId) continue;
    const feat = features.find((f) => f.key === featKey);
    if (!feat || !feat.mods.length) continue;
    // Combine via pseudo when live Trade index provides elemental/chaos total or multiple lines share the group
    if (featKey === 'elementalRes' || featKey === 'chaosRes' || feat.mods.length > 1) {
      const modObjs = feat.mods.map((m) => m.mod);
      if (modObjs.some((m) => isModCoveredByEquipment(textOf(m), equipment, slot, null))) continue;
      let totalWeight = 0;
      for (const m of modObjs) {
        consumedByPseudo.add(m);
        totalWeight += scoreModWithTable(item.itemClass, m, item.baseType).weight;
      }
      const floor = round(feat.value * 0.85, 1);
      candidateMap.set(pseudoId, {
        id: pseudoId,
        ids: [pseudoId],
        key: featKey,
        label: feat.label,
        lines: modObjs.map(textOf),
        mods: modObjs,
        value: feat.value,
        floor,
        negated: false,
        stepped: false,
        weight: Math.max(20, round(totalWeight, 2)),
        tier: null,
        entry: null,
        defining: false,
      });
    }
  }

  for (const mod of consideredMods) {
    if (consumedByPseudo.has(mod)) continue;
    const line = textOf(mod);
    const scored = scoreModWithTable(item.itemClass, mod, item.baseType);
    if (isModCoveredByEquipment(line, equipment, slot, scored.entry)) continue;
    if (FILLER.test(line)) continue;
    const statId = typeof mod.tradeStatId === 'string' && /^[a-z0-9_.-]{1,100}$/i.test(mod.tradeStatId)
      ? mod.tradeStatId
      : (Array.isArray(scored.entry?.statIds) ? scored.entry.statIds[0] : null);
    if (!statId || !/^[a-z0-9_.-]{1,100}$/i.test(statId)) continue;
    const roll = scored.roll;
    if (!positive(roll)) continue;
    const prev = candidateMap.get(statId);
    if (prev) {
      prev.value = round(prev.value + roll, 2);
      prev.lines.push(line);
      prev.mods.push(mod);
      prev.weight = round(prev.weight + scored.weight, 2);
      prev.floor = prev.stepped
        ? tierFloorForRoll(prev.entry || scored.entry, prev.value, true)
        : round(prev.value * 0.82, 1);
    } else {
      const floor = tierFloorForRoll(scored.entry, roll, scored.stepped);
      const cand = {
        id: statId,
        ids: mod.tradeStatIds || [statId],
        key: scored.entry?.group || statId,
        label: line,
        lines: [line],
        mods: [mod],
        value: roll,
        floor,
        negated: Boolean(mod.tradeStatNegated),
        stepped: scored.stepped,
        weight: scored.weight,
        tier: scored.tier,
        entry: scored.entry,
        defining: false,
      };
      cand.defining = classifyDefiningRole(cand, item, slot, isAttackRing);
      candidateMap.set(statId, cand);
    }
  }

  const allCandidates = [...candidateMap.values()].sort((a, b) => b.weight - a.weight);
  const toFilter = (entry, id) => {
    const boundVal = entry.negated ? -entry.floor : entry.floor;
    return { id, value: { [entry.negated ? 'max' : 'min']: boundVal } };
  };

  let defining = [];
  let supporting = [];
  const allocations = [];
  const stats = [];

  if (rarity === 'unique') {
    anoints.length = 0;
    for (const mod of listMods(item).filter((mod) => /^Allocates /i.test(textOf(mod)))) {
      const match = /^Megalomaniac$/i.test(item.name) && resolveAnointment(textOf(mod), resolvedStatIds, 'explicit') || mod;
      const id = match.tradeStatId;
      const sockets = id === 'explicit.stat_3929993388' && positive(mod.value);
      const filter = {
        id,
        ...(sockets ? { value: { min: mod.value, max: mod.value } }
          : match.tradeStatOption != null ? { value: { option: match.tradeStatOption } } : {}),
      };
      const alternatives = match.allocationFilters || match.tradeStatIds?.map((altId) => ({ id: altId }));
      const notable = (f) => /^explicit\.stat_2954116742\|\d+$/.test(f.id) ||
        (f.id === 'explicit.stat_2954116742' && /^\d+$/.test(String(f.value?.option ?? '')));
      if (/^(?:Megalomaniac|Voices)$/i.test(item.name) && !sockets && (!notable(filter) || alternatives?.some((f) => !notable(f)))) {
        return null;
      }
      if (id) allocations.push({ label: textOf(mod), alternatives: sockets ? null : alternatives, filter });
    }
    const reqFilters = [];
    for (const { filter, alternatives } of allocations) {
      if (alternatives?.length > 1) stats.push({ type: 'count', value: { min: 1 }, filters: alternatives });
      else if (filter) reqFilters.push(filter);
    }
    if (reqFilters.length || !stats.length) {
      stats.unshift({ type: 'and', filters: reqFilters });
    }
  } else if (rarity === 'normal') {
    stats.push({ type: 'and', filters: [] });
  } else {
    // Rare / Magic: build `and` (1–2 defining) + `count` (supporting, min = max(1, len - 1))
    const maxDefining = slot === 'jewel' ? 4 : 2;
    const defPool = allCandidates.filter((c) => c.defining);
    const nonDefPool = allCandidates.filter((c) => !c.defining);
    defining = defPool.slice(0, maxDefining);
    if (!defining.length && allCandidates.length && !Object.keys(equipment).length) {
      defining = allCandidates.slice(0, 1);
      supporting = allCandidates.slice(1, 6);
    } else {
      supporting = [...defPool.slice(maxDefining), ...nonDefPool].slice(0, 6);
    }
    // If only 1 supporting mod and <= 1 defining mod, keep clean count/and
    const andFilters = [];
    const altGroups = [];
    for (const c of defining) {
      if (c.ids.length > 1) altGroups.push({ type: 'count', value: { min: 1 }, filters: c.ids.map((id) => toFilter(c, id)) });
      else andFilters.push(toFilter(c, c.id));
    }
    stats.push({ type: 'and', filters: andFilters });
    for (const g of altGroups) stats.push(g);
    if (supporting.length >= 2) {
      stats.push({
        type: 'count',
        value: { min: Math.max(1, supporting.length - 1) },
        filters: supporting.map((c) => toFilter(c, c.id)),
      });
    } else if (supporting.length === 1) {
      stats.push({
        type: 'count',
        value: { min: 1 },
        filters: [toFilter(supporting[0], supporting[0].id)],
      });
    }
  }

  // Handle anointments in query (Twisted/Distorted double anoint -> count min: 1; locked/non-rare -> and)
  if (rarity !== 'unique' && anoints.length) {
    if (isDoubleAnoint) {
      const validAnointFilters = anoints.map((a) => a.filter).filter(Boolean);
      if (validAnointFilters.length) {
        stats.push({ type: 'count', value: { min: 1 }, filters: validAnointFilters });
      }
    } else if (!omitSingleModifiableAnoint) {
      const reqAnoints = [];
      for (const a of anoints) {
        if (a.alternatives?.length > 1) stats.push({ type: 'count', value: { min: 1 }, filters: a.alternatives });
        else if (a.filter) reqAnoints.push(a.filter);
      }
      if (reqAnoints.length) {
        if (stats[0]?.type !== 'and') stats.unshift({ type: 'and', filters: [] });
        stats[0].filters.unshift(...reqAnoints);
      }
    }
  }

  // Fix #3: Append `{ type: 'not', filters: lockedForgemarkIds }` on EVERY ordinary search
  const lockedForgemarkIds = !item.hasLockedForgemark ? getLockedForgemarkIds(resolvedStatIds) : [];
  if (lockedForgemarkIds.length) {
    stats.push({
      type: 'not',
      filters: lockedForgemarkIds.map((id) => ({ id })),
    });
  }

  const lockBase = shouldLockBaseType(item);
  const query = {
    status: { option: 'securable' },
    ...(rarity === 'unique' && boundedText(item.name) ? { name: boundedText(item.name) } : {}),
    ...(lockBase ? { type: boundedText(item.baseType) } : {}),
    stats,
    filters: {
      type_filters: { filters: typeFilters },
      ...(Object.keys(equipment).length ? { equipment_filters: { filters: equipment } } : {}),
      ...(Object.keys(misc).length ? { misc_filters: { filters: misc } } : {}),
      trade_filters: { filters: { collapse: { option: 'true' } } },
    },
  };

  // Fix #9: Self-Match Pre-Flight Check so 0% of items self-exclude
  const selfMatch = verifySelfMatch(item, query);

  const numeric = [...defining, ...supporting];
  const searchedStatIds = [];
  const searchedFloors = {};
  const roleMap = new Map();
  for (const c of defining) {
    searchedStatIds.push(c.id);
    searchedFloors[c.id] = { min: c.negated ? null : c.floor, max: c.negated ? -c.floor : null, label: c.label, role: 'defining' };
    roleMap.set(c.id, 'defining');
  }
  for (const c of supporting) {
    searchedStatIds.push(c.id);
    searchedFloors[c.id] = { min: c.negated ? null : c.floor, max: c.negated ? -c.floor : null, label: c.label, role: 'supporting' };
    roleMap.set(c.id, 'supporting');
  }
  const searchedCriteria = extractSearchedCriteria({
    query,
    selectedMods: consideredMods.map((m) => ({ ...m, enabled: true })),
    statsIndex: resolvedStatIds,
    roleMap,
  });

  const payload = { query, sort: { price: 'asc' } };
  return {
    payload,
    anoints,
    allocations,
    numeric,
    defining,
    supporting,
    allCandidates,
    category: resolvedCategory,
    lockBase,
    selfMatch,
    searchedStatIds,
    searchedFloors,
    searchedCriteria,
    isDoubleAnoint,
    omitSingleModifiableAnoint,
  };
}

function buildAutoPriceQuery(item, options) {
  return buildAutoPricePlan(item, options)?.payload || null;
}

// Legacy compatibility export — automatic fallback searches are disabled in Chapter 4B (Fix #7),
// but unit tests or legacy callers calling buildFallbackAutoPriceQuery still receive deterministic output.
function buildFallbackAutoPriceQuery(primary, { totalFound, anoints = [] } = {}) {
  if (!primary?.query || !Number.isFinite(totalFound) || totalFound >= 5 || totalFound < 0) return null;
  const fallback = JSON.parse(JSON.stringify(primary));
  if (totalFound > 0) {
    fallback.query.status.option = 'onlineleague';
    return fallback;
  }
  if (primary.query.name) return null;
  const isAnoint = (filter) => anoints.some((entry) => entry.filter?.id === filter.id) ||
    (/^enchant\./.test(filter.id) && (filter.value?.option != null || filter.id.includes('|')));
  for (const group of fallback.query.stats || []) {
    if (group.type === 'not') continue;
    group.filters = (group.filters || []).filter((filter) => !isAnoint(filter));
    if (group.type === 'and' || group.type === 'count') {
      for (const filter of group.filters) {
        if (positive(filter.value?.min)) filter.value.min = round(filter.value.min * 0.85, 2);
        if (filter.value?.max < 0) filter.value.max = round(filter.value.max * 0.85, 2);
      }
    }
  }
  for (const filter of Object.values(fallback.query.filters?.equipment_filters?.filters || {})) {
    if (positive(filter.min)) filter.min = round(filter.min * 0.85, 1);
  }
  if (fallback.query.filters?.type_filters?.filters?.rarity?.option === 'rare' &&
      fallback.query.type && fallback.query.filters?.type_filters?.filters?.category?.option) {
    delete fallback.query.type;
  }
  return JSON.stringify(fallback) === JSON.stringify(primary) ? null : fallback;
}

// Fix #9: Explicit user-clicked `Look wider` step builder (1 safe loosening step per click).
// NEVER loosens defining mods, stepped values, Unique choice lines, or corrupted/sanctified/mirrored!
function buildLookWiderQuery(item, previousPlan, widerStep = 1) {
  if (!previousPlan?.payload?.query) return null;
  const rarity = lower(item?.rarity);
  if (rarity === 'unique') return null; // Never loosen Unique choice lines!
  const next = JSON.parse(JSON.stringify(previousPlan.payload));
  const supportingById = new Map((previousPlan.supporting || []).map((c) => [c.id, c]));
  const definingIds = new Set((previousPlan.defining || []).map((c) => c.id));
  const slot = slotOf(item);
  const isExceptional = finite(item?.quality) > 20 || (ordinarySocketLimit(item) !== null && positive(item?.runeSockets) > ordinarySocketLimit(item));

  for (let step = Math.max(1, Number(widerStep) || 1); step <= 4; step += 1) {
    const candidate = JSON.parse(JSON.stringify(next));
    if (step === 1) {
      const countGroup = (candidate.query.stats || []).find((g) => g.type === 'count' && g.filters?.some((f) => supportingById.has(f.id)));
      if (countGroup && positive(countGroup.value?.min) > 1) {
        countGroup.value.min -= 1;
        return {
          payload: candidate,
          widerStep: 1,
          stepDescription: `Allow 1 fewer supporting modifier (${countGroup.value.min} of ${countGroup.filters.length})`,
          changed: true,
        };
      }
    } else if (step === 2) {
      const countGroup = (candidate.query.stats || []).find((g) => g.type === 'count' && g.filters?.some((f) => supportingById.has(f.id)));
      let lowered = 0;
      if (countGroup) {
        for (const f of countGroup.filters) {
          if (definingIds.has(f.id)) continue;
          const meta = supportingById.get(f.id);
          if (!meta || meta.stepped) continue;
          if (positive(f.value?.min)) {
            const newFloor = lowerTierFloor(meta.entry, f.value.min, false);
            if (newFloor < f.value.min) {
              f.value.min = newFloor;
              lowered += 1;
            }
          }
        }
      }
      if (lowered > 0) {
        return {
          payload: candidate,
          widerStep: 2,
          stepDescription: 'Lowered supporting modifier minimums by 1 tier',
          changed: true,
        };
      }
    } else if (step === 3) {
      if (candidate.query.type && slot !== 'jewel' && !isExceptional &&
          candidate.query.filters?.type_filters?.filters?.category?.option) {
        const oldBase = candidate.query.type;
        delete candidate.query.type;
        return {
          payload: candidate,
          widerStep: 3,
          stepDescription: `Broadened base "${oldBase}" to full equipment class`,
          changed: true,
        };
      }
    } else if (step === 4) {
      const misc = candidate.query.filters?.misc_filters?.filters;
      if (misc?.fractured_item?.option === 'false') {
        delete misc.fractured_item;
        return {
          payload: candidate,
          widerStep: 4,
          stepDescription: 'Included fractured items in the comparison pool',
          changed: true,
        };
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Search Disclosure (Zero Silent Omissions)
// ---------------------------------------------------------------------------

function describeAutoPriceSearch(item, plan, query, primaryTotal) {
  const activeGroups = (query.stats || []).filter((g) => g && g.type !== 'not');
  const filters = activeGroups.flatMap((group) => group.filters || []);
  const included = new Set();
  const driverKeys = new Set();
  const searchedFilters = [];
  const mustHave = [];
  const oneMayBeMissing = [];
  const excludedAnoints = [];
  const droppedAnoints = [];
  const attempted = [];

  for (const { label, filter, omittedOnFirstSearch } of plan.anoints || []) {
    if (filter && !omittedOnFirstSearch) attempted.push(label);
    if (filter && filters.some((f) => f.id === filter.id && f.value?.option === filter.value?.option)) {
      searchedFilters.push(label);
      const group = activeGroups.find(group => (group.filters || []).some(f => f.id === filter.id && f.value?.option === filter.value?.option));
      if (group?.type === 'count' && (group.value?.min ?? 1) < group.filters.length) oneMayBeMissing.push(label);
      else mustHave.push(label);
    } else {
      excludedAnoints.push(label);
      if (filter && !omittedOnFirstSearch) droppedAnoints.push(label);
    }
  }
  for (const { label, filter } of plan.allocations || []) {
    if (filters.some((f) => f.id === filter.id)) {
      searchedFilters.push(label);
      mustHave.push(label);
      included.add(label);
    }
  }
  const definingIds = new Set((plan.defining || []).map((d) => d.id));
  for (const entry of plan.numeric || []) {
    const filter = filters.find((f) => f.id === entry.id);
    if (!filter) continue;
    entry.lines.forEach((line) => included.add(line));
    driverKeys.add(entry.key);
    const label = entry.label || entry.lines.join(' + ');
    const unit = entry.lines.some((line) => line.includes('%')) ? '%' : '';
    const text = filter.value?.min != null ? `${label} (min ${filter.value.min}${unit})`
      : filter.value?.max != null ? `${label} (max ${filter.value.max}${unit})` : label;
    searchedFilters.push(text);
    if (definingIds.has(entry.id)) mustHave.push(text);
    else oneMayBeMissing.push(text);
  }
  const equipmentNames = {
    pdps: 'Physical DPS', edps: 'Elemental DPS', dps: 'Total DPS',
    ar: 'Armour', ev: 'Evasion', es: 'Energy Shield', spirit: 'Spirit', block: 'Block Chance', rune_sockets: 'Rune Sockets',
  };
  const bounds = query.filters?.equipment_filters?.filters || {};
  for (const [key, bound] of Object.entries(bounds)) {
    if (!positive(bound?.min)) continue;
    driverKeys.add(({ ar: 'armour', ev: 'evasion', es: 'energyShield' })[key] || key);
    const label = `${equipmentNames[key] || key} ≥ ${bound.min}`;
    searchedFilters.push(label);
    mustHave.push(label);
  }

  const slot = slotOf(item);
  const allNonImplicitMods = listMods(withoutRunes(item))
    .filter((mod) => (item.corrupted || lower(mod.type) !== 'implicit') && lower(mod.type) !== 'enchant' && !/^Grants Skill:/i.test(textOf(mod)) && !mod.forgemark);

  const coveredByTotal = [];
  const notPriced = [];
  const notPricedNonFiller = [];
  let totalModWeight = 0;
  let searchedModWeight = 0;
  let missedHighTierMod = false;

  for (const mod of allNonImplicitMods) {
    const line = textOf(mod);
    if (!line) continue;
    const scored = scoreModWithTable(item.itemClass, mod, item.baseType);
    const isCovered = isModCoveredByEquipment(line, bounds, slot, scored.entry);
    const isSearched = included.has(line);
    if (!FILLER.test(line)) totalModWeight += scored.weight;
    if (isSearched) {
      if (!FILLER.test(line)) searchedModWeight += scored.weight;
    } else if (isCovered) {
      coveredByTotal.push(line);
      if (!FILLER.test(line)) searchedModWeight += scored.weight;
    } else {
      notPriced.push(line);
      if (!FILLER.test(line) && !MINOR.test(line)) {
        notPricedNonFiller.push(line);
        if (scored.tier === 1 || scored.tier === 2 || scored.weight >= 50) missedHighTierMod = true;
      }
    }
  }

  // Conservative guardrail: disclose Runic Ward cleanly when present
  const wardVal = positive(item?.ward) ?? positive(item?.defences?.ward);
  if (wardVal !== null) {
    const wardNote = `Runic Ward: ${wardVal} (not filtered on Trade)`;
    notPriced.push(wardNote);
    notPricedNonFiller.push(wardNote);
  }

  const notIncludedInPrice = [
    ...excludedAnoints.map((line) => `${line} (anointment)`),
    ...notPriced,
  ];
  const searchedWeightPct = totalModWeight > 0 ? round((searchedModWeight / totalModWeight) * 100, 1) : 100;

  const meaningful = Boolean((plan.anoints || []).some((a) => !a.omittedOnFirstSearch) || allNonImplicitMods.length);
  const baseOnlyFallback = meaningful && !filters.length && !coveredByTotal.length;
  const noExactMatches = baseOnlyFallback || (meaningful && primaryTotal === 0);
  const unmatchedAnoints = primaryTotal === 0 ? (plan.anoints || []).filter((a) => !a.omittedOnFirstSearch).map((entry) => entry.label) : excludedAnoints;
  let noExactMatchesNote = '';
  if (baseOnlyFallback) {
    noExactMatchesNote = (primaryTotal === 0 ? 'No matching listings found. ' : '') +
      'No item modifiers were checked. ' + (query.type
        ? 'This search covers the plain base and basic properties only.'
        : 'This search covers the equipment category and basic properties only.');
  } else if (noExactMatches) {
    noExactMatchesNote = attempted.length
      ? 'No matching listings found with ' + attempted.join(' + ') + '.'
      : "No matching listings found for this item's modifiers.";
  }
  if (!searchedFilters.length) searchedFilters.push(query.type || 'Equipment category', 'Rarity and base properties');

  const ambiguousAllocations = [...(plan.anoints || []), ...(plan.allocations || [])]
    .filter((a) => a.alternatives?.length > 1)
    .map((a) => a.label);

  const includedCriteria = [...new Set([
    ...(query.type ? [query.type] : []),
    ...searchedFilters,
    ...(query.filters?.type_filters?.filters?.ilvl?.min ? [`Item level ≥ ${query.filters.type_filters.filters.ilvl.min}`] : []),
  ])];

  const disclosure = {
    ambiguousAllocations,
    searchedFilters,
    includedCriteria,
    mustHave,
    oneMayBeMissing,
    coveredByTotal,
    notPriced: [...new Set(notPriced)],
    notPricedNonFiller: [...new Set(notPricedNonFiller)],
    notIncludedInPrice: [...new Set(notIncludedInPrice)],
    excludedModifiers: [...new Set(notPriced)],
    excludedAnoints,
    unmatchedAnoints,
    droppedAnoints,
    anointExcludedFromEstimate: excludedAnoints.length > 0,
    noExactMatches,
    noExactMatchesNote,
    noExactModMatches: noExactMatches,
    baseOnlyFallback,
    searchedWeightPct,
    missedHighTierMod,
    searchedStatIds: plan.searchedStatIds || [],
    searchedFloors: plan.searchedFloors || {},
    searchedCriteria: plan.searchedCriteria || [],
  };
  return { disclosure, driverKeys };
}

function describePriceSearch(item, query, index, primaryTotal) {
  const plan = buildAutoPricePlan(item, { resolvedStatIds: index }) || {
    anoints: [], allocations: [], numeric: [], defining: [], supporting: [], searchedStatIds: [], searchedFloors: {}, searchedCriteria: [],
  };
  return describeAutoPriceSearch(item, plan, query, primaryTotal).disclosure;
}

// ---------------------------------------------------------------------------
// Fractured Mod Matching by Stat ID + Min Roll + Multi-Fracture (Fix #1)
// ---------------------------------------------------------------------------

function fracturedLines(item) {
  return new Set((Array.isArray(item?.fracturedMods) ? item.fracturedMods : []).slice(0, MAX_MODS)
    .map((line) => lower(typeof line === 'string' ? textOf({ text: line }) : textOf(line))).filter(Boolean));
}

function verifiedFractureMods(item) {
  const reported = fracturedLines(item);
  return listMods(item).filter((mod) => (mod.fractured === true || mod.type === 'fractured') && reported.has(lower(textOf(mod))));
}

function extractComparableFracturedMods(cmp) {
  const out = [];
  const seen = new Set();
  for (const mod of listMods(cmp)) {
    if (mod.fractured === true || lower(mod.type) === 'fractured') {
      const line = textOf(mod);
      if (!line) continue;
      seen.add(lower(line));
      out.push({ mod, text: line, statId: mod.tradeStatId || null, shape: normalizeShape(line) });
    }
  }
  for (const rawLine of Array.isArray(cmp?.fracturedMods) ? cmp.fracturedMods.slice(0, MAX_MODS) : []) {
    const line = typeof rawLine === 'string' ? textOf({ text: rawLine }) : textOf(rawLine);
    if (!line || seen.has(lower(line))) continue;
    seen.add(lower(line));
    out.push({ mod: { text: line }, text: line, statId: null, shape: normalizeShape(line) });
  }
  return out;
}

function matchesAllVerifiedFractures(targetItem, targetFractures, cmpItem) {
  if (!targetFractures.length) return false;
  const cmpFractures = extractComparableFracturedMods(cmpItem);
  if (!cmpFractures.length) return false;
  for (const mod of targetFractures) {
    const entry = lookupModTableEntry(targetItem.itemClass, mod, targetItem.baseType);
    const targetRoll = extractModRoll(mod, entry);
    const stepped = isSteppedMod(mod, entry, targetItem.itemClass);
    const floor = tierFloorForRoll(entry, targetRoll, stepped);
    const targetShape = normalizeShape(textOf(mod));
    const targetStatId = typeof mod.tradeStatId === 'string' ? mod.tradeStatId.replace(/^fractured\./, '') : null;

    const matched = cmpFractures.some((cf) => {
      const cmpStatId = typeof cf.statId === 'string' ? cf.statId.replace(/^fractured\./, '') : null;
      const sameTemplate = (targetStatId && cmpStatId && targetStatId === cmpStatId) || cf.shape === targetShape;
      if (!sameTemplate) return false;
      if (floor === null) return true;
      const cmpRoll = extractModRoll(cf.mod, entry);
      if (cmpRoll === null) return false;
      return cmpRoll >= floor - 1e-6;
    });
    if (!matched) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Table-Driven Crafting Chassis Rule (Fix #16)
// ---------------------------------------------------------------------------

const MOD_LEVEL_EVIDENCE = [
  [/^\+?\d+ to maximum Life$/i, 'prefix', { Stout: 33, Fecund: 65, Vigorous: 70, Rapturous: 75, Prime: 80 }],
  [/^\+?\d+% to Fire Resistance$/i, 'suffix', { 'of the Volcano': 60, 'of Magma': 71, 'of Tzteosh': 82 }],
  [/^\+?\d+% to Cold Resistance$/i, 'suffix', { 'of the Polar Bear': 60, 'of the Ice': 71, 'of Haast': 82 }],
  [/^\+?\d+% to Lightning Resistance$/i, 'suffix', { 'of the Maelstrom': 60, 'of the Lightning': 71, 'of Ephij': 82 }],
  [/^\+?\d+% to Chaos Resistance$/i, 'suffix', { 'of Exile': 68, 'of Bameth': 81 }],
  [/Physical Thorns damage$/i, 'prefix', { Thorny: 1, Spiny: 10, Barbed: 19, Pointed: 38, Spiked: 48, Edged: 63, Jagged: 74 }],
  [/Light Radius|Accuracy Rating/i, 'suffix', { 'of Shining': 8, 'of Light': 15, 'of Radiance': 30 }],
];

function modRequiredLevel(mod, group, itemClass = '', baseType = '') {
  const explicit = finite(mod?.modIlvlHint);
  if (Number.isInteger(explicit) && explicit > 0 && explicit <= 100) return explicit;
  if (group.lines.some((line) => line.fractured || line.desecrated || line.sanctified || line.crafted)) return null;
  const side = lower(mod?.affixKind || mod?.affix);
  const name = boundedText(mod?.modName || mod?.affixName);
  // 1. Compact exact-name evidence
  for (const [pattern, kind, values] of MOD_LEVEL_EVIDENCE) {
    if (side !== kind || !pattern.test(textOf(mod)) || !Object.hasOwn(values, name)) continue;
    if (group.lines.length === 1 && !/Light Radius|Accuracy Rating/i.test(textOf(mod))) return values[name];
    if (group.lines.length === 2 && /Light Radius|Accuracy Rating/i.test(textOf(mod)) &&
        group.lines.some((line) => /^\+?\d+ to Accuracy Rating$/i.test(textOf(line))) &&
        group.lines.some((line) => /^\d+% increased Light Radius$/i.test(textOf(line))) &&
        group.lines.every((line) => boundedText(line.modName || line.affixName) === name)) return values[name];
  }
  // 2. Full MIT pricer-mod-table.json tier required-level lookup
  const entry = lookupModTableEntry(itemClass, mod, baseType);
  if (entry && (!side || !entry.side || side === entry.side)) {
    const roll = extractModRoll(mod, entry);
    const tierObj = findTierForRoll(entry, roll);
    if (tierObj && Number.isInteger(tierObj.reqLevel) && tierObj.reqLevel > 0) {
      return tierObj.reqLevel;
    }
  }
  return null;
}

function explicitGroups(item) {
  const groups = new Map();
  for (const [index, mod] of listMods(item).entries()) {
    if (['implicit', 'enchant', 'rune'].includes(lower(mod.type)) || mod.rune) continue;
    if (!['explicit', 'fractured', 'desecrated', 'crafted'].includes(lower(mod.type))) continue;
    if (/^Grants Skill:/i.test(textOf(mod))) continue;
    const side = lower(mod.affixKind || mod.affix);
    const groupKey = mod.craftGroup != null ? 'header-' + mod.craftGroup : 'line-' + index;
    const group = groups.get(groupKey) || { lines: [], side, verifiedSide: ['prefix', 'suffix'].includes(side) };
    group.lines.push(mod);
    groups.set(groupKey, group);
  }
  return [...groups.values()];
}

function strongMod(mod, slot, itemClass = '', baseType = '') {
  const line = textOf(mod);
  if (FILLER.test(line) || ((slot === 'caster' || slot === 'focus') && /Accuracy Rating/i.test(line))) return false;
  const scored = scoreModWithTable(itemClass, mod, baseType);
  if (scored.tier === 1 || scored.tier === 2) return true;
  const valuable = /maximum Life|Resistances?|Armour|Evasion|Energy Shield|Spirit|Movement Speed|Spell Damage|Physical Damage|Elemental Damage|Level of .+Skills?|Attack Speed|Cast Speed|Critical .*(?:Chance|Bonus)|Rarity of Items/i.test(line);
  if (!valuable) return false;
  const value = Number(line.match(/[+-]?\d+(?:\.\d+)?/)?.[0]);
  if (/to Level of .*Skills?/i.test(line)) return value >= 1;
  if (/maximum Life/i.test(line)) return value >= 60;
  if (/Resistance|Movement Speed|Spell Damage|Physical Damage|Elemental Damage/i.test(line)) return value >= 25;
  if (/Attack Speed|Cast Speed/i.test(line)) return value >= 12;
  if (/Critical .*(?:Chance|Bonus)|Rarity of Items|Spirit/i.test(line)) return value >= 20;
  return slot !== 'weapon' && value >= 60;
}

function detectCraftingChassis(item, { comparables = [], fairEx = null, currencyRates = null } = {}) {
  const rarity = lower(item?.rarity);
  const slot = slotOf(item);
  const ilvl = finite(item?.itemLevel) || 0;
  const alerts = [];
  if (!slot || item?.corrupted || item?.mirrored || item?.sanctified || item?.unmodifiable) return alerts;

  const table = loadPricerModTable();
  const classKey = resolveTableClassKey(item.itemClass, item.baseType);
  const gates = Array.isArray(table?.classes?.[classKey]?.ilvlGates) ? table.classes[classKey].ilvlGates : [];
  const minClassGate = gates.length ? Math.min(...gates) : 75;
  const limit = ordinarySocketLimit(item);
  const isExceptional = finite(item?.quality) > 20 || (limit !== null && positive(item?.runeSockets) > limit);

  // Fix #16: Normal/Magic base alerts fire ONLY when ilvl >= classGate AND (Exceptional OR Magic with T1 mod)
  if (['normal', 'magic'].includes(rarity) && !item.fractured && !item.desecrated) {
    const hasT1Magic = rarity === 'magic' && listMods(item).some((m) => scoreModWithTable(item.itemClass, m, item.baseType).tier === 1);
    if (ilvl >= minClassGate && (isExceptional || hasT1Magic || (gates.length === 0 && ilvl >= 80))) {
      alerts.push({
        kind: 'clean-base',
        title: 'High item-level crafting base',
        detail: `Item level ${ilvl} (${isExceptional ? 'Exceptional base' : 'Tier 1 Magic base'}); compare like-for-like ${rarity} bases before pricing as a crafted Rare.`,
      });
    }
    return alerts;
  }

  if (rarity !== 'rare') return alerts;
  const verified = verifiedFractureMods(item).filter((mod) => [1, 2].includes(mod.tier) && strongMod(mod, slot, item.itemClass, item.baseType));
  for (const mod of verified.slice(0, 2)) {
    const count = comparables.filter((comp) => matchesAllVerifiedFractures(item, [mod], comp?.item)).length;
    alerts.push({
      kind: 'fractured-core',
      title: 'Verified high-tier fractured core',
      detail: `${textOf(mod)} (Tier ${mod.tier}); ${count} comparable listing(s) match this fractured roll.`,
    });
  }

  const groups = explicitGroups(item);
  const exactGroups = groups.length > 0 && groups.every((group) => group.verifiedSide && group.lines.every((mod) => mod.craftGroup != null));
  const groupInfo = groups.map((group) => {
    const scores = group.lines.map((m) => scoreModWithTable(item.itemClass, m, item.baseType));
    const maxWeight = Math.max(0, ...scores.map((s) => s.weight));
    const bestTier = scores.map((s) => s.tier).filter((t) => Number.isInteger(t)).sort((a, b) => a - b)[0] ?? null;
    const isT1T2 = bestTier === 1 || bestTier === 2;
    const isFractured = group.lines.some((m) => m.fractured || lower(m.type) === 'fractured');
    const isJunk = group.lines.every((m) => FILLER.test(textOf(m)) || ((slot === 'caster' || slot === 'focus') && /Accuracy Rating/i.test(textOf(m))));
    const levels = [...new Set(group.lines.map((m) => modRequiredLevel(m, group, item.itemClass, item.baseType)))];
    return {
      group,
      side: group.side,
      maxWeight,
      bestTier,
      isT1T2,
      isStrong: group.lines.some((m) => strongMod(m, slot, item.itemClass, item.baseType)),
      isFractured,
      isJunk,
      level: levels.length === 1 ? levels[0] : null,
    };
  });

  const t1t2Count = groupInfo.filter((g) => g.isT1T2).length;
  const strongCount = groupInfo.filter((g) => g.isStrong).length;
  const removable = groupInfo.filter((g) => !g.isFractured);
  const leastValuable = [...removable].sort((a, b) => a.maxWeight - b.maxWeight)[0] || null;
  const { maxPrefixes, maxSuffixes } = affixLimits(item);
  const prefixes = groups.filter((group) => group.side === 'prefix').length;
  const suffixes = groups.length - prefixes;

  const withinAttemptBudget = (craftName) => {
    if (!positive(fairEx)) return true; // standalone chassis check without market price
    const cost = rateFor(currencyRates, [craftName]);
    if (cost === null) return false;
    return cost < fairEx * 0.25;
  };

  // Verified Omen of Whittling target (targets lowest required modifier level)
  if (ilvl >= 65 && exactGroups && (!item.fractured || verifiedFractureMods(item).length > 0) &&
      groups.length >= 4 && prefixes <= maxPrefixes && suffixes <= maxSuffixes &&
      (t1t2Count >= 3 || strongCount >= 4) &&
      removable.length && removable.every((entry) => entry.level !== null)) {
    const minimum = Math.min(...removable.map((entry) => entry.level));
    const tied = removable.filter((entry) => entry.level === minimum);
    if (tied.length === 1 && (tied[0] === leastValuable || tied[0].isJunk) && !tied[0].isStrong &&
        withinAttemptBudget('Omen of Whittling')) {
      alerts.push({
        kind: 'whittling',
        title: 'Verified Omen of Whittling target',
        detail: `${tied[0].group.lines.map(textOf).join(' / ')} uniquely has required modifier level ${minimum}. Removal targets that lowest requirement; the replacement is random.`,
      });
    }
  }

  // Dextral / Sinistral Erasure when least valuable removable mod is the sole removable suffix or prefix
  if (!alerts.some((a) => a.kind === 'whittling') && exactGroups && t1t2Count >= 3 && leastValuable && leastValuable.isJunk) {
    const sameSideRemovable = removable.filter((g) => g.side === leastValuable.side);
    if (sameSideRemovable.length === 1) {
      const omen = leastValuable.side === 'suffix' ? 'Omen of Dextral Erasure' : 'Omen of Sinistral Erasure';
      if (withinAttemptBudget(omen)) {
        alerts.push({
          kind: 'erasure',
          title: `Craft option: ${omen}`,
          detail: `${omen} targets the sole removable ${leastValuable.side} (${leastValuable.group.lines.map(textOf).join(' / ')}); replacement is random.`,
        });
      }
    }
  }

  if (ilvl >= 65 && exactGroups && !item.fractured && !fracturedLines(item).size && !item.desecrated &&
      (t1t2Count >= 3 || strongCount >= 4) && groups.length >= 4 && groups.length <= (maxPrefixes + maxSuffixes)) {
    const open = groups.length < (maxPrefixes + maxSuffixes);
    const junk = groupInfo.some((g) => g.isJunk);
    if (open) {
      alerts.push({
        kind: 'open-slot',
        title: 'Open affix crafting chassis',
        detail: `Item level ${ilvl}, ${Math.max(t1t2Count, strongCount)} strong affixes; an open ordinary affix slot may add value.`,
      });
    }
    if (junk && (!positive(fairEx) || withinAttemptBudget('Greater Forgemark') || withinAttemptBudget('Perfect Forgemark'))) {
      alerts.push({
        kind: 'forgemark-bloodvial',
        title: 'Potential Forgemark / Bloodvial chassis',
        detail: `Item level ${ilvl}; strong core and a low-value affix. Verify class, suffix and one-time reforge constraints before spending; the replacement and outcome are not guaranteed.`,
      });
    }
  }
  return alerts;
}

// ---------------------------------------------------------------------------
// Market-Depth Selection, State Checks, Bounds & Band Calculation (Fix #10, #13, #14)
// ---------------------------------------------------------------------------

function selectMarketDepthIds(ids = [], totalFound = 0) {
  const uniqueIds = [...new Set((Array.isArray(ids) ? ids : []).filter((id) => typeof id === 'string' && id.trim()))];
  const total = Math.max(uniqueIds.length, Number.isFinite(Number(totalFound)) ? Number(totalFound) : 0);
  if (total > 20 && uniqueIds.length > 10) {
    const rank = Math.min(Math.max(Math.round(0.15 * total), 1), Math.min(uniqueIds.length, 97));
    const lo = Math.max(0, Math.min(rank - 4, uniqueIds.length - 7));
    const windowIds = uniqueIds.slice(lo, lo + 7);
    const windowSet = new Set(windowIds);
    const cheapestIds = uniqueIds.filter((id) => !windowSet.has(id)).slice(0, Math.max(0, 10 - windowIds.length));
    const fetchIds = [...cheapestIds, ...windowIds].slice(0, 10);
    return { fetchIds, windowIds, cheapestIds, targetRank: rank };
  }
  const fetchIds = uniqueIds.slice(0, 10);
  return { fetchIds, windowIds: fetchIds, cheapestIds: fetchIds.slice(0, 3), targetRank: 1 };
}

function safeTradeUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.port || url.username || url.password) return '';
    if (url.hostname === 'www.pathofexile.com' &&
        /^\/trade2\/search\/poe2\/[^/]+\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname)) {
      return url.href;
    }
    if (url.hostname === 'pathofexile2.com' &&
        /^\/trade\/search\/poe2\/[^/]+\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname)) {
      return url.href;
    }
  } catch { /* omit unverified URL */ }
  return '';
}

function ageInfo(indexed, nowMs) {
  const seen = Date.parse(indexed || '');
  if (!Number.isFinite(seen) || seen > nowMs + 60_000) return { weight: 0.68, hours: null, label: 'Age unknown' };
  const hours = Math.max(0, (nowMs - seen) / 3_600_000);
  const weight = hours < 6 ? 1 : hours < 24 ? 0.92 : hours < 72 ? 0.82 : 0.68;
  const label = hours < 1 ? Math.floor(hours * 60) + 'm ago' : hours < 24 ? Math.floor(hours) + 'h ago' : Math.floor(hours / 24) + 'd ago';
  return { weight, hours, label };
}

function displayBand(value, conversion) {
  if (value === null || !Number.isFinite(value)) return 'Unavailable';
  if (conversion && value >= conversion) return roundPrice(value / conversion) + ' Div';
  return roundPrice(value) + ' Ex';
}

function sameRarityAndState(target, candidate, { allowFracturedPool = false } = {}) {
  if (!candidate || lower(candidate.rarity) !== lower(target.rarity)) return false;
  // Leave desecrated and crafted open on finished rares (Fix #3)
  return ['corrupted', 'twiceCorrupted', 'mirrored', 'sanctified', 'fractured', 'cultivated'].every(
    (key) => Boolean(target[key]) === Boolean(candidate[key]) ||
      (key === 'fractured' && allowFracturedPool && !target.fractured && Boolean(candidate.fractured))
  );
}

function sameRareClass(target, candidate, { allowBroadenedBase = false } = {}) {
  if (!sameRarityAndState(target, candidate)) return false;
  const targetCat = equipmentCategory(target.itemClass, target.baseType) || lower(target.itemClass);
  const candCat = equipmentCategory(candidate.itemClass, candidate.baseType) || lower(candidate.itemClass);
  if (targetCat && candCat && targetCat !== candCat) return false;
  if (!allowBroadenedBase && boundedText(target.baseType) && lower(candidate.baseType) !== lower(target.baseType)) {
    return false;
  }
  return true;
}

function comparableAcrossBases(target, features, candidate) {
  // Never mix runic bases (Runeforged/Runemastered) with ordinary bases
  if (/\brune(?:forged|mastered)\b/i.test(boundedText(target?.baseType)) !== /\brune(?:forged|mastered)\b/i.test(boundedText(candidate?.baseType))) {
    return false;
  }
  const core = features.filter((feature) => !feature.key.startsWith('anoint:')).sort((a, b) => b.weight - a.weight).slice(0, 4);
  if (lower(target.rarity) !== 'rare' || slotOf(target) === 'jewel' || !core.length) return false;
  const actual = new Map(extractEconomicFeatures(withoutRunes(candidate), { prospective: false }).map((feature) => [feature.key, feature.value]));
  return core.every((feature) => (actual.get(feature.key) || 0) >= feature.value * 0.6);
}

const COLLECTIVE_FEATURES = ['gemLevels', 'critChance', 'critBonus', 'jewelDamage'];
function pricedProperties(item) {
  const slot = slotOf(item);
  const own = withoutRunes(item);
  if (!item.corrupted) own.mods = own.mods.filter((mod) => lower(mod?.type) !== 'implicit');
  const features = extractEconomicFeatures(own, { prospective: false }).filter((feature) => !COLLECTIVE_FEATURES.includes(feature.key));
  const properties = new Map(features.map((feature) => [feature.key, { label: feature.label, value: feature.value }]));
  const counted = new Set(features.flatMap((feature) => feature.mods.map((entry) => entry.mod)));
  const local = slot === 'weapon' ? /^(?:adds .+ damage|\d+% increased physical damage)$/i
    : slot === 'armour' || slot === 'focus' ? /^(?:\+?\d+ to|\d+% increased) (?:maximum )?(?:armour|evasion|energy shield|block|defences)/i : null;
  for (const mod of own.mods) {
    const line = textOf(mod);
    if (!line || counted.has(mod) || MINOR.test(line) || local?.test(line)) continue;
    const key = 'mod:' + keyOfTemplate(line.replace(/\d+(?:\.\d+)?/g, '#'));
    const value = positive(mod?.value) || 1;
    properties.set(key, { label: line.slice(0, 80), value: (properties.get(key)?.value || 0) + value });
  }
  return properties;
}

function propertiesMissingIn(rows, item) {
  if (!rows.length) return [];
  const compared = rows.map((row) => pricedProperties(row.listing.item));
  return [...pricedProperties(item)]
    .filter(([key, own]) => compared.filter((other) => !((other.get(key)?.value || 0) >= own.value * 0.75)).length > rows.length / 4)
    .map(([, own]) => own.label);
}

function listingDeltas(features, comparedItem) {
  const actual = new Map(extractEconomicFeatures(comparedItem, { prospective: false }).map((feature) => [feature.key, feature]));
  return features.map((feature) => {
    const current = actual.get(feature.key);
    if (!current) return null;
    const difference = round(current.value - feature.value, 1);
    return Math.abs(difference) < Math.max(1, feature.value * 0.05) ? null
      : { value: Math.abs(difference / feature.value), label: (difference > 0 ? '▲ +' : '▼ ') + difference + ' ' + feature.label };
  }).filter(Boolean).sort((a, b) => b.value - a.value).slice(0, 4).map((entry) => entry.label);
}

function medianOf(sortedRows) {
  if (!sortedRows.length) return null;
  const mid = Math.floor(sortedRows.length / 2);
  if (sortedRows.length % 2 === 1) return sortedRows[mid].adjusted;
  return (sortedRows[mid - 1].adjusted + sortedRows[mid].adjusted) / 2;
}

function computeThinMarketBounds(item, rejectedRows, conversion) {
  if (item.mirrored) {
    return {
      atLeastEx: null,
      atMostEx: null,
      atLeastDisplay: null,
      atMostDisplay: null,
      note: 'Mirrored, no price',
    };
  }
  const sameStateRejected = rejectedRows.filter((r) => r.sameState && r.listing.isInstantBuyout === true && positive(r.adjusted));
  // Cheapest trustworthy listing no better on any valuable mod (listingScore <= targetScore) -> At least
  const lowerCandidates = sameStateRejected
    .filter((r) => r.scoreInfo.listingScore <= r.scoreInfo.targetScore)
    .sort((a, b) => a.adjusted - b.adjusted);
  // Cheapest listing at least as good on every valuable mod (listingScore >= targetScore) -> At most
  const upperCandidates = sameStateRejected
    .filter((r) => r.scoreInfo.listingScore >= r.scoreInfo.targetScore)
    .sort((a, b) => a.adjusted - b.adjusted);

  let atLeastEx = lowerCandidates.length ? roundPrice(lowerCandidates[0].adjusted) : null;
  const atMostEx = upperCandidates.length ? roundPrice(upperCandidates[0].adjusted) : null;
  if (atLeastEx !== null && atMostEx !== null && atLeastEx > atMostEx) atLeastEx = null;
  const parts = [];
  if (atLeastEx !== null) parts.push(`At least ${displayBand(atLeastEx, conversion)}`);
  if (atMostEx !== null) parts.push(`At most ${displayBand(atMostEx, conversion)}`);
  return {
    atLeastEx,
    atMostEx,
    atLeastDisplay: atLeastEx !== null ? displayBand(atLeastEx, conversion) : null,
    atMostDisplay: atMostEx !== null ? displayBand(atMostEx, conversion) : null,
    note: parts.length ? parts.join(' · ') : 'Too few close comparables to estimate a price',
  };
}

function evaluateUniqueCeiling(item, features, fair, conversion, { uniqueCeilingIndex = null, uniquePrices = null } = {}) {
  if (fair === null || !positive(fair)) return { uniqueCeiling: null, uniqueCeilingWarning: undefined };
  const measuredCore = features.filter((f) => !f.anointment && f.weight >= 5);
  const targetCat = equipmentCategory(item.itemClass, item.baseType) || lower(item.itemClass);
  const targetGroupCat = targetCat.startsWith('weapon.') ? 'uniqueweapons'
    : targetCat.startsWith('armour.') ? 'uniquearmours'
      : targetCat.startsWith('accessory.') ? 'uniqueaccessories' : '';

  // 1. Primary: poe.ninja / configured uniqueCeilingIndex (>= 20 listings, no choice/drawback uniques)
  if (uniqueCeilingIndex && typeof uniqueCeilingIndex === 'object') {
    const entries = Array.isArray(uniqueCeilingIndex)
      ? uniqueCeilingIndex.filter((u) => {
          const uc = lower(u?.category);
          return !uc || uc === targetCat || uc === lower(item.itemClass) || (targetGroupCat && uc === targetGroupCat);
        })
      : [
          ...(Array.isArray(uniqueCeilingIndex[targetCat]) ? uniqueCeilingIndex[targetCat] : []),
          ...(Array.isArray(uniqueCeilingIndex[lower(item.itemClass)]) ? uniqueCeilingIndex[lower(item.itemClass)] : []),
        ];
    let bestHard = null;
    let bestSoft = null;
    for (const u of entries.slice(0, 150)) {
      if (!u || u.isChoiceUnique || u.hasDrawback) continue;
      if (finite(u.listingCount) !== null && u.listingCount < 20) continue;
      if (!positive(u.priceEx) || u.priceEx >= fair) continue;
      const uStats = u.stats || (u.item ? Object.fromEntries(extractEconomicFeatures(u.item, { prospective: false }).map((f) => [f.key, f.value])) : null);
      if (!uStats || !measuredCore.length) continue;
      const beaten = measuredCore.filter((f) => (uStats[f.key] || 0) >= f.value).length;
      const strictlyHigher = measuredCore.some((f) => (uStats[f.key] || 0) > f.value);
      if (beaten === measuredCore.length && strictlyHigher) {
        if (!bestHard || u.priceEx < bestHard.priceEx) bestHard = u;
      } else if (beaten >= Math.ceil(measuredCore.length * 0.6)) {
        if (!bestSoft || u.priceEx < bestSoft.priceEx) bestSoft = u;
      }
    }
    if (bestHard) {
      const disp = displayBand(bestHard.priceEx, conversion);
      const name = boundedText(bestHard.name || bestHard.baseType, 120);
      return {
        uniqueCeiling: {
          type: 'hard',
          name,
          priceEx: roundPrice(bestHard.priceEx),
          display: disp,
          text: `Capped by ${name} at ${disp} (matches or beats all core stats with no drawback)`,
        },
        uniqueCeilingWarning: `Capped by unique ${name} at ${disp}; it matches or beats all measured core stats.`,
      };
    }
    if (bestSoft) {
      const disp = displayBand(bestSoft.priceEx, conversion);
      const name = boundedText(bestSoft.name || bestSoft.baseType, 120);
      return {
        uniqueCeiling: {
          type: 'soft',
          name,
          priceEx: roundPrice(bestSoft.priceEx),
          display: disp,
          text: `A ${name} at ${disp} does most of this`,
        },
        uniqueCeilingWarning: `A ${name} at ${disp} does most of this`,
      };
    }
  }

  // 2. Legacy uniquePrices fallback
  if (Array.isArray(uniquePrices) && measuredCore.length) {
    for (const entry of uniquePrices.slice(0, 100)) {
      if (!entry?.item || lower(entry.item.rarity) !== 'unique' || lower(entry.item.itemClass) !== lower(item.itemClass) ||
          !positive(entry.priceEx) || entry.priceEx >= fair) continue;
      const uniqueFeatures = new Map(extractEconomicFeatures(entry.item, { prospective: false }).map((feature) => [feature.key, feature.value]));
      if (measuredCore.every((feature) => (uniqueFeatures.get(feature.key) || 0) >= feature.value) &&
          measuredCore.some((feature) => uniqueFeatures.get(feature.key) > feature.value)) {
        const name = boundedText(entry.item.name || entry.item.baseType, 120);
        const disp = displayBand(entry.priceEx, conversion);
        return {
          uniqueCeiling: {
            type: 'soft',
            name,
            priceEx: roundPrice(entry.priceEx),
            display: disp,
            text: `A ${name} at ${disp} does most of this`,
          },
          uniqueCeilingWarning: `Cached unique ${name} has stronger measured core stats at ${roundPrice(entry.priceEx)} Ex; compare its other tradeoffs.`,
        };
      }
    }
  }
  return { uniqueCeiling: null, uniqueCeilingWarning: undefined };
}

function debiasAndPriceComparables(item, listings = [], { currencyRates, uniquePrices, uniqueCeilingIndex, allowFracturedPool = false, queryMeta = {}, nowMs = Date.now() } = {}) {
  const projected = normalizeProspectiveItem(item, { currencyRates });
  const features = extractEconomicFeatures(item, { currencyRates, prospective: false });
  const ownFeatures = extractEconomicFeatures(withoutRunes(item), { currencyRates, prospective: false });
  const verifiedFractures = verifiedFractureMods(item);
  const conversion = divineRate(currencyRates);
  const extractionCostEx = rateFor(currencyRates, ['Orb of Extraction']) || 0;
  const disclosure = queryMeta.disclosure || {};
  const searchedCriteria = queryMeta.searchedCriteria || disclosure.searchedCriteria || [];
  const windowIdSet = new Set(Array.isArray(queryMeta.windowIds) ? queryMeta.windowIds : []);

  const goodCandidates = [];
  const rejectedRows = [];
  const whisperExcluded = [];
  let unknownRates = 0;
  let unmatchedFinish = 0;
  let partialFinish = 0;
  let costlyFinish = 0;
  let specialSocketables = 0;

  for (const listing of Array.isArray(listings) ? listings.slice(0, MAX_LISTINGS) : []) {
    if (!listing || !listing.item || typeof listing.id !== 'string' || !listing.id) continue;
    const amount = finite(listing.amount);
    const priceEx = priceInEx(amount, listing.currency, currencyRates);
    if (priceEx === null || !Number.isFinite(priceEx)) {
      unknownRates += 1;
      continue;
    }
    const cmp = listing.item;
    const sameState = sameRarityAndState(item, cmp, { allowFracturedPool });
    const scoreInfo = scoreListingWithTable(item, cmp);

    // Strictly Instant Buyout ONLY in price band — never mix whispers into the band!
    if (listing.isInstantBuyout !== true) {
      whisperExcluded.push({ listing, amount, priceEx, sameState, scoreInfo });
      continue;
    }

    if (!sameState) {
      rejectedRows.push({ listing, amount, priceEx, adjusted: priceEx, sameState: false, scoreInfo, reason: 'state-mismatch' });
      continue;
    }

    // Fix #1: Verify fractured mod(s) BEFORE base comparison so wrong-fracture listings on other bases
    // are always marked fracture-mismatch and excluded from thin-market bounds too!
    const fracturedMatch = verifiedFractures.length > 0
      ? matchesAllVerifiedFractures(item, verifiedFractures, cmp)
      : false;
    const passesFracture = verifiedFractures.length === 0 || fracturedMatch;
    if (!passesFracture) {
      rejectedRows.push({ listing, amount, priceEx, adjusted: priceEx, sameState: true, fracturedMatch: false, scoreInfo, reason: 'fracture-mismatch' });
      continue;
    }

    const otherBase = Boolean(item.baseType) && lower(cmp.baseType) !== lower(item.baseType);
    if (otherBase && !comparableAcrossBases(item, ownFeatures, cmp)) {
      rejectedRows.push({ listing, amount, priceEx, adjusted: priceEx, sameState: true, fracturedMatch, scoreInfo, reason: 'other-base' });
      continue;
    }

    const comparableQuality = finite(cmp.quality);
    const qualityFinished = projected.qualityGain === 0 || comparableQuality >= projected.quality;
    const runesFinished = projected.runesAdded === 0 ||
      (cmp.runeSocketOccupancyKnown !== false && finite(cmp.filledRuneSockets) >= projected.prospectiveFilledRuneSockets);

    let adjusted = priceEx;
    if (projected.upgrades.length && qualityFinished && runesFinished) {
      if (projected.upgradeCostEx === null) {
        unmatchedFinish += 1;
        continue;
      }
      // Fix #4: Half-price finishing deduction cap
      const deduction = Math.min(projected.upgradeCostEx, priceEx / 2);
      if (deduction < projected.upgradeCostEx) costlyFinish += 1;
      adjusted = priceEx - deduction;
    } else if (projected.upgrades.length) {
      const partialQuality = projected.qualityGain > 0 && comparableQuality > projected.actualQuality;
      const partialRunes = projected.runesAdded > 0 && finite(cmp.filledRuneSockets) > finite(item.filledRuneSockets);
      if ((projected.qualityGain && comparableQuality === null && !projected.qualityAssumedZero) ||
          (projected.runesAdded && (cmp.runeSocketOccupancyKnown === false || finite(cmp.filledRuneSockets) === null))) {
        unmatchedFinish += 1;
        continue;
      }
      if (partialQuality || partialRunes) {
        partialFinish += 1;
        continue;
      }
    }

    // Squad capability #2: Soul cores & special runes deduction (excluding Socket-Bound runes; subtracting Orb of Extraction)
    const socketables = Array.isArray(cmp.socketables) ? cmp.socketables.filter((name) => boundedText(name)) : [];
    if (cmp.hasUnnamedSocketable || (Array.isArray(cmp.socketables) && finite(cmp.filledRuneSockets) > socketables.length)) {
      unmatchedFinish += 1;
      continue;
    }
    const special = socketables.filter(isSpecialSocketable);
    if (special.length) {
      const costs = special.map((name) => rateFor(currencyRates, [name]));
      if (costs.includes(null)) {
        unmatchedFinish += 1;
        continue;
      }
      const runesUpgrade = projected.upgrades.find((u) => u.kind === 'rune');
      const ironRunesEx = adjusted !== priceEx && runesUpgrade?.costEx
        ? (runesUpgrade.costEx / runesUpgrade.quantity) * Math.min(special.length, runesUpgrade.quantity)
        : 0;
      const netSocketableValue = costs.reduce((sum, cost) => sum + Math.max(0, cost - extractionCostEx), 0);
      adjusted += ironRunesEx - netSocketableValue;
      if (!(adjusted > 0)) {
        unmatchedFinish += 1;
        continue;
      }
      specialSocketables += 1;
    }

    const age = ageInfo(listing.indexed, nowMs);
    const account = boundedText(listing.accountName || listing.account, 150);
    const row = {
      listing,
      amount,
      priceEx,
      adjusted,
      otherBase,
      weight: age.weight * (otherBase ? 0.5 : 1),
      ageHours: age.hours,
      ageLabel: age.label,
      account,
      fracturedMatch,
      scoreInfo,
      sameState: true,
    };

    if (scoreInfo.isGoodRatio) {
      goodCandidates.push(row);
    } else {
      rejectedRows.push({ ...row, reason: 'score-mismatch' });
    }
  }

  // Deduplicate by seller account (cheapest good listing per seller) & local currency re-sort ascending
  const sellers = new Map();
  for (const row of goodCandidates.sort((a, b) => a.adjusted - b.adjusted)) {
    const acctKey = lower(row.account) || 'unknown-account';
    if (!sellers.has(acctKey)) sellers.set(acctKey, row);
  }
  const rawUniqueGood = [...sellers.values()].sort((a, b) => a.adjusted - b.adjusted);
  // Drop extreme upward/downward meme outliers (>4x or <0.25x median) when 5+ sellers exist
  const rawMedian = rawUniqueGood[Math.floor(rawUniqueGood.length / 2)]?.adjusted;
  const uniqueGood = rawUniqueGood.length >= 5 && rawMedian > 0
    ? rawUniqueGood.filter((row) => row.adjusted >= rawMedian / 4 && row.adjusted <= rawMedian * 4)
    : rawUniqueGood;
  const goodCount = uniqueGood.length;
  const totalFound = Math.max(goodCount, Number(queryMeta.totalFound) || 0);

  // Market-depth band calculation (Fix #10)
  let fair = null;
  let fast = null;
  let patient = null;
  let windowSpread = 1;
  let oldListingCeilingApplied = false;
  let bounds = null;

  if (goodCount >= 3) {
    if (totalFound > 20) {
      const windowGood = windowIdSet.size ? uniqueGood.filter((r) => windowIdSet.has(r.listing.id)) : [];
      const bandRows = windowGood.length >= 4 ? windowGood : uniqueGood;
      fair = medianOf(bandRows);
      patient = bandRows[bandRows.length - 1].adjusted;
      // Price to beat = cheapest good listing, ignoring a fresh <6h cheapest listing priced <50% of fair
      const cheapest = uniqueGood[0];
      const isFreshExtremeUndercut = cheapest.ageHours !== null && cheapest.ageHours < 6 && fair > 0 && cheapest.adjusted < fair * 0.5;
      fast = isFreshExtremeUndercut && uniqueGood.length > 1 ? uniqueGood[1].adjusted : cheapest.adjusted;
      windowSpread = bandRows[0].adjusted > 0 ? round(bandRows[bandRows.length - 1].adjusted / bandRows[0].adjusted, 2) : 99;
    } else {
      // totalFound <= 20: 2nd-cheapest (3rd-cheapest when totalFound >= 17, or cheapest if only 3 exist)
      const fairIdx = totalFound >= 17
        ? Math.min(2, goodCount - 1)
        : (goodCount === 3 ? 0 : Math.min(1, goodCount - 1));
      fair = uniqueGood[fairIdx].adjusted;
      fast = uniqueGood[0].adjusted;
      patient = uniqueGood[goodCount - 1].adjusted;
      windowSpread = uniqueGood[0].adjusted > 0 ? round(uniqueGood[goodCount - 1].adjusted / uniqueGood[0].adjusted, 2) : 99;
    }

    // 72h Old-Listing Ceiling: cap fair at cheapest equal-or-better instant-buyout listing aged >= 72h
    const allValidInstant = uniqueGood;
    const oldEqualOrBetter = allValidInstant
      .filter((r) => r.ageHours !== null && r.ageHours >= 72 && r.scoreInfo.listingScore >= r.scoreInfo.targetScore - 1e-6)
      .sort((a, b) => a.adjusted - b.adjusted);
    if (oldEqualOrBetter.length && oldEqualOrBetter[0].adjusted < fair) {
      fair = oldEqualOrBetter[0].adjusted;
      oldListingCeilingApplied = true;
    }
    // Enforce invariant: fast <= fair <= patient
    if (fast > fair) fast = fair;
    if (patient < fair) patient = fair;
  } else {
    bounds = computeThinMarketBounds(item, [...uniqueGood, ...rejectedRows.filter((r) => r.reason !== 'fracture-mismatch')], conversion);
  }

  // Fix #14: Unique Ceiling Guard
  const { uniqueCeiling, uniqueCeilingWarning } = evaluateUniqueCeiling(item, features, fair, conversion, { uniqueCeilingIndex, uniquePrices });
  if (uniqueCeiling?.type === 'hard' && fair !== null && uniqueCeiling.priceEx < fair) {
    fair = uniqueCeiling.priceEx;
    if (fast > fair) fast = fair;
    if (patient < fair) patient = fair;
  }

  const available = fair !== null && goodCount >= 3;
  const band = {
    fastSellEx: available ? roundPrice(fast) : null,
    fairMarketEx: available ? roundPrice(fair) : null,
    patientAskEx: available ? roundPrice(patient) : null,
    displayFast: available ? displayBand(fast, conversion) : 'Unavailable',
    displayFair: available ? displayBand(fair, conversion) : 'Unavailable',
    displayPatient: available ? displayBand(patient, conversion) : 'Unavailable',
    currencyUnit: !available ? 'unknown' : (conversion && fair >= conversion ? 'divine' : 'exalted'),
    fastSellDiv: available && conversion ? roundPrice(fast / conversion, 3) : null,
    fairMarketDiv: available && conversion ? roundPrice(fair / conversion, 3) : null,
    patientAskDiv: available && conversion ? roundPrice(patient / conversion, 3) : null,
  };

  // Effective sample size (kept for backward compatibility)
  const effective = uniqueGood.length
    ? round(uniqueGood.reduce((sum, row) => sum + row.weight, 0) ** 2 /
        uniqueGood.reduce((sum, row) => sum + row.weight ** 2, 0), 2)
    : 0;

  // Strict 4-Tier Confidence Rubric (Fix #2 + Fix #10)
  const reasons = [];
  const missing = uniqueGood.length ? propertiesMissingIn(uniqueGood, item) : [];
  const searchedWeightPct = finite(disclosure.searchedWeightPct) ?? 100;
  const missedHighTierMod = Boolean(disclosure.missedHighTierMod);
  const notPricedNonFiller = Array.isArray(disclosure.notPricedNonFiller) ? disclosure.notPricedNonFiller : [];

  let level = 'green';
  let label = 'Good match';

  if (!available) {
    level = 'red';
    label = 'No price';
    reasons.push(item.mirrored ? 'Mirrored, no price' : `Only ${goodCount} good comparable listing(s) (need at least 3)`);
  } else if (goodCount < 8) {
    level = 'red';
    label = 'Few comparables';
    reasons.push(`Only ${goodCount} good comparable listings (need 8+ for higher confidence)`);
  }

  if (item.hasLockedForgemark) {
    level = 'red';
    label = available ? 'Few comparables' : 'No price';
    reasons.unshift('This mark may never be revealed');
  }
  if (item.ocrIncompleteRead) {
    level = 'red';
    label = available ? 'Few comparables' : 'No price';
    reasons.push('Partial screen read. Verify all modifiers in-game');
  }
  if (disclosure.noExactModMatches || disclosure.baseOnlyFallback) {
    level = 'red';
    label = available ? 'Few comparables' : 'No price';
    if (disclosure.baseOnlyFallback) reasons.push('No modifier filters were applied');
  }

  // Green gate checks (only degrade green -> amber, naming exact reason)
  const degradeToAmber = (reason) => {
    if (level === 'green') {
      level = 'amber';
      label = 'Rough price';
    }
    if (reason && !reasons.includes(reason)) reasons.push(reason);
  };

  if (missedHighTierMod || searchedWeightPct < 80) {
    degradeToAmber(`Only ${searchedWeightPct}% of modifier weight was searched`);
  }
  if (notPricedNonFiller.length > 0) {
    degradeToAmber(`Unpriced modifiers: ${notPricedNonFiller.slice(0, 3).join(', ')}`);
  }
  if (totalFound < 50) {
    degradeToAmber(`Only ${totalFound} matches on Trade`);
  } else if (totalFound > 1000) {
    degradeToAmber(`Broad search: ${totalFound} matches on Trade`);
  }
  if (windowSpread > 1.5) {
    degradeToAmber(`Wide price spread across comparables (${windowSpread}x)`);
  }
  if (missing.length) {
    const more = missing.length > 3 ? ` and ${missing.length - 3} more` : '';
    degradeToAmber(`Many compared items lack or have less of: ${missing.slice(0, 3).join(', ')}${more}. This item may be worth more`);
  }
  if (uniqueGood.some((row) => row.otherBase)) {
    degradeToAmber('Includes other base types with similar key stats');
  }
  if (projected.uncertainProjection || projected.qualityAssumedZero || projected.upgrades.some((u) => u.estimatedQuantity)) {
    degradeToAmber('Some quality, rune or item stat changes are estimates');
  }
  if (unknownRates) degradeToAmber('Some listing currencies lacked verified conversion');
  if (partialFinish) degradeToAmber('Some listings were excluded because their quality or runes were only partially upgraded');
  if (unmatchedFinish) degradeToAmber('Some listings were excluded because their upgrades or material costs were unknown');
  if (costlyFinish) degradeToAmber('Bringing this item to the quality and runes of the compared items costs much of what they sell for, so the price is a rough estimate');
  if (specialSocketables) degradeToAmber('Some listings have soul cores or special runes in them; the price of those was taken off');
  if (verifiedFractures.length && !uniqueGood.some((row) => row.fracturedMatch)) {
    degradeToAmber('No comparable verified the same fractured roll');
  }
  if (!verifiedFractures.length && item?.fractured === true) {
    degradeToAmber('It could not be read which modifier of your item is fractured, so the listings may have a different one');
  }
  if (disclosure.ambiguousAllocations?.length) {
    degradeToAmber('Different passives share this name. Check the recipe on each listing for ' + disclosure.ambiguousAllocations.join(', '));
  }
  if (oldListingCeilingApplied) {
    reasons.push('Capped by an equal-or-better listing unsold for 72h+');
  }
  if (whisperExcluded.length) {
    reasons.push(`${whisperExcluded.length} whisper-only listing(s) excluded from instant-buyout band`);
  }
  if (!reasons.length) reasons.push('Good match across instant-buyout comparables');

  // Fix #15: Anoint disclosure & locked-amulet grouping
  const anointMods = listMods(item).filter((m) => m.type === 'enchant' && /^Allocates\s+(?!\d+\s+.*\bsockets?\b)\S/i.test(textOf(m)));
  const isTwistedAmulet = /\b(?:twisted|distorted)\s+amulet\b/i.test(boundedText(item.baseType));
  const isLockedItem = Boolean(item.corrupted || item.mirrored || item.sanctified || item.unmodifiable);
  let anointInfo = null;
  let anointGroups = null;

  if (anointMods.length === 1 && !isTwistedAmulet && !isLockedItem) {
    const notableLine = textOf(anointMods[0]);
    const notableName = notableLine.replace(/^Allocates\s+/i, '').trim();
    const rec = resolveAnointRecipeCost(notableName, currencyRates);
    const costEx = rec?.costEx ?? null;
    const costDisplay = costEx !== null ? displayBand(costEx, conversion) : 'unknown emotion cost';
    anointInfo = {
      notable: rec?.notable || notableName,
      recipe: rec?.recipe || [],
      costEx,
      costDisplay,
      note: `${rec?.notable || notableName}: worth 0 to ${costDisplay} to a buyer who wants it. Not included.`,
      canCheckAnoint: Boolean(costEx !== null && available && fair > 0 && costEx >= 0.2 * fair),
    };
  } else if (anointMods.length >= 1 && isLockedItem) {
    const ownAnoints = new Set(anointMods.map((m) => lower(textOf(m))));
    anointGroups = { none: [], same: [], different: [] };
    for (const row of uniqueGood) {
      const cmpAnoints = listMods(row.listing.item)
        .filter((m) => m.type === 'enchant' && /^Allocates\s+/i.test(textOf(m)))
        .map((m) => lower(textOf(m)));
      const entry = { id: row.listing.id, priceEx: roundPrice(row.priceEx), priceDisplay: row.amount + ' ' + boundedText(row.listing.currency, 30) };
      if (!cmpAnoints.length) anointGroups.none.push(entry);
      else if (cmpAnoints.some((a) => ownAnoints.has(a))) anointGroups.same.push(entry);
      else anointGroups.different.push(entry);
    }
  } else if (isTwistedAmulet || anointMods.length >= 2) {
    anointInfo = {
      doubleAnoint: true,
      notables: anointMods.map((m) => textOf(m).replace(/^Allocates\s+/i, '').trim()),
      note: 'Double-anoint amulet: better single notable shown as floor; exact pair not priced by material cost.',
      canCheckAnoint: false,
    };
  }

  // Build annotated comparables (preserving previewItem with zero extra API calls!)
  const maxComparables = Number(queryMeta.maxComparables) === 10 || Number(queryMeta.widerStep) > 0 ? 10 : 5;
  const comparables = uniqueGood.slice(0, maxComparables).map((row) => {
    const rawPreview = row.listing.previewItem ? structuredClone(row.listing.previewItem) : null;
    const previewItem = rawPreview ? annotatePreviewHighlights(rawPreview, searchedCriteria, item) : null;
    return {
      id: row.listing.id,
      priceDisplay: row.amount + ' ' + boundedText(row.listing.currency, 30),
      priceEx: roundPrice(row.priceEx),
      currency: boundedText(row.listing.currency, 30),
      amount: row.amount,
      account: row.account,
      ageLabel: row.ageLabel,
      isInstantBuyout: row.listing.isInstantBuyout === true,
      fee: positive(row.listing.fee) ?? positive(row.listing.goldFee) ?? null,
      goldFee: positive(row.listing.goldFee) ?? positive(row.listing.fee) ?? null,
      tradeUrl: safeTradeUrl(row.listing.tradeUrl || queryMeta.tradeUrl),
      deltas: [...(row.otherBase ? ['Other base: ' + boundedText(row.listing.item.baseType, 60)] : []), ...listingDeltas(features, row.listing.item)].slice(0, 4),
      fracturedMatch: row.fracturedMatch,
      scoreRatio: row.scoreInfo.ratio,
      ...(previewItem ? { previewItem } : {}),
    };
  });

  const drivers = [...features].sort((a, b) => b.weight - a.weight).slice(0, 3)
    .map((feature) => feature.label + ': ' + feature.value);
  if (projected.finishNote) drivers.push(projected.finishNote);
  else if (projected.upgrades.length) drivers.push(projected.upgradeCostLabel + (projected.upgradeCostEx !== null ? ` (${projected.upgradeCostEx} Ex)` : ''));
  drivers.push(`${goodCount} good seller(s) from ${listings.length} opened (${totalFound} total matches)`);

  const chassisAlerts = detectCraftingChassis(item, {
    comparables: uniqueGood.map((row) => row.listing),
    fairEx: available ? fair : null,
    currencyRates,
  });
  const craftingSuggestion = chassisAlerts.length ? `${chassisAlerts[0].title}: ${chassisAlerts[0].detail}` : null;

  return {
    ...disclosure,
    available,
    band,
    ...(bounds ? { bounds } : {}),
    divineExaltedRate: conversion,
    confidence: {
      level,
      label,
      reason: reasons.join('. '),
      sampleSize: goodCount,
      effectiveSampleSize: effective,
      windowSpread,
    },
    evidence: {
      totalFound,
      opened: Array.isArray(listings) ? listings.length : 0,
      good: goodCount,
      sellers: goodCount,
      checkedAtMs: nowMs,
    },
    drivers: drivers.slice(0, 5),
    chassisAlerts,
    ...(craftingSuggestion ? { craftingSuggestion } : {}),
    ...(anointInfo ? { anointInfo } : {}),
    ...(anointGroups ? { anointGroups } : {}),
    ...(uniqueCeiling ? { uniqueCeiling } : {}),
    ...(uniqueCeilingWarning ? { uniqueCeilingWarning } : {}),
    ...(projected.finishNote ? { finishNote: projected.finishNote } : {}),
    searchedCriteria,
    comparables,
    missingRates: unknownRates + (conversion === null ? 1 : 0) + (projected.upgradeCostKnown ? 0 : 1),
    queryMeta: {
      unconvertedListings: unknownRates > 0,
      unmatchedUpgrades: unmatchedFinish + partialFinish > 0,
      unknownFinishListings: unmatchedFinish,
      partialFinishListings: partialFinish,
      statCatalogUnavailable: Boolean(queryMeta.statCatalogUnavailable),
      probesUsed: Math.max(0, Math.min(1, Number(queryMeta.probesUsed) || 0)),
      usedOnlineFallback: false,
      usedRelaxedFallback: Boolean(queryMeta.usedRelaxedFallback),
      usedCoreFallback: Boolean(queryMeta.usedCoreFallback),
      usedBroadenedBaseFallback: Boolean(queryMeta.usedBroadenedBaseFallback),
      fromCache: Boolean(queryMeta.fromCache),
      totalFound,
      tradeUrl: safeTradeUrl(queryMeta.tradeUrl),
      rateLimitNote: boundedText(queryMeta.rateLimitNote),
      widerStep: Number(queryMeta.widerStep) || 0,
    },
  };
}

function mergeCurrencyRates(current, earlier) {
  if (current?.fullSnapshot || current?.exaltedConversionVerified === false) return current;
  if (current?.exaltedConversionVerified !== true) return earlier || current;
  if (earlier?.exaltedConversionVerified !== true) return current;
  const rows = (rates) => (Array.isArray(rates?.rates) ? rates.rates : []).filter((row) => positive(row?.exaltedValue));
  const nameOf = (row) => lower(row.name) || lower(row.id);
  const known = new Set(rows(current).map(nameOf));
  return {
    ...earlier,
    ...current,
    divineExaltedRate: positive(current.divineExaltedRate) || positive(earlier.divineExaltedRate),
    rates: [...rows(current), ...rows(earlier).filter((row) => !known.has(nameOf(row)))],
    ...(current.map || earlier.map ? { map: { ...earlier.map, ...current.map } } : {}),
  };
}

function autoPriceSignature(item, league) {
  return JSON.stringify([
    boundedText(league, 100),
    lower(item?.rarity),
    lower(item?.rarity) === 'unique' ? boundedText(item?.name, 120) : '',
    lower(item?.itemClass),
    lower(item?.baseType),
    finite(item?.itemLevel),
    finite(item?.quality),
    finite(item?.runeSockets),
    finite(item?.filledRuneSockets),
    Boolean(item?.runeSocketOccupancyKnown),
    Boolean(item?.ocrCapture),
    Boolean(item?.ocrIncompleteRead),
    boundedText(item?.sockets, 100),
    actualStats(item),
    ...['isFoil', 'corrupted', 'twiceCorrupted', 'unmodifiable', 'mirrored', 'sanctified', 'desecrated', 'fractured', 'crafted', 'cultivated', 'hasLockedForgemark', 'unidentified'].map((key) => Boolean(item?.[key])),
    [...fracturedLines(item)].sort(),
    listMods(item).map((mod) => [
      textOf(mod), boundedText(mod?.type, 30), boundedText(mod?.affixKind || mod?.affix, 30),
      finite(mod?.tier), boundedText(mod?.modName, 150), finite(mod?.modIlvlHint),
      finite(mod?.craftGroup), Boolean(mod?.fractured), Boolean(mod?.desecrated),
      Boolean(mod?.sanctified), Boolean(mod?.crafted), Boolean(mod?.rune),
    ]),
  ]);
}

module.exports = {
  // Unified exports (all Public + Squad legacy symbols + Chapter 4B v2 exports)
  CHOICE_UNIQUES,
  loadPricerModTable,
  loadAnointRecipes,
  lookupModTableEntry,
  scoreModWithTable,
  scoreItemWithTable,
  scoreListingWithTable,
  selectMarketDepthIds,
  verifySelfMatch,
  buildLookWiderQuery,
  resolveAnointRecipeCost,
  isBonded,
  safeTradeUrl,
  isSpecialSocketable,
  currencyNames,
  sameRarityAndState,
  sameRareClass,
  resolveAnointment,
  isAutoPriceEligible,
  normalizeProspectiveItem,
  extractEconomicFeatures,
  buildAutoPricePlan,
  buildAutoPriceQuery,
  buildFallbackAutoPriceQuery,
  describeAutoPriceSearch,
  describePriceSearch,
  detectCraftingChassis,
  debiasAndPriceComparables,
  autoPriceSignature,
  mergeCurrencyRates,
  priceInEx,
};

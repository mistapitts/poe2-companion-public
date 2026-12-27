'use strict';

// Shared, pure, bounded In-Overlay Item Preview & Searched-Stat Highlight Engine.
// Zero network calls, zero file IO, zero external dependencies — identical in Public & Squad.

const MAX_MOD_BUCKET = 24;
const MAX_LINE_LEN = 240;
const MAX_PROPERTIES = 20;
const MAX_SOCKETS = 12;
const MAX_REQUIREMENTS = 6;
const MAX_SKILLS = 6;

const AFFIX_ORIGINS = ['fractured', 'desecrated', 'crafted', 'sanctified'];
const FRAME_RARITY_LOWER = {
  0: 'normal',
  1: 'magic',
  2: 'rare',
  3: 'unique',
  4: 'gem',
  5: 'currency',
  9: 'unique',
  10: 'unique',
  12: 'magic',
  13: 'rare',
  14: 'unique',
};

function cleanPoe2Markup(s) {
  return String(s || '')
    .replace(/\[[^|\]]+\|([^\]]+)\]/g, '$1')
    .replace(/\[([^\]]+)\]/g, '$1')
    .trim();
}

function bounded(value, max = MAX_LINE_LEN) {
  return cleanPoe2Markup(value).slice(0, max).trim();
}

function formatTradeProperty(pr) {
  if (!pr || typeof pr !== 'object') return { name: '', value: '', text: '', augmented: false };
  const rawName = cleanPoe2Markup(pr.name);
  const vals = (Array.isArray(pr.values) ? pr.values : []).map((v) => ({
    text: cleanPoe2Markup(Array.isArray(v) ? v[0] : v),
    mode: Array.isArray(v) ? Number(v[1] || 0) : 0,
  }));
  const augmented = vals.some((v) => v.mode === 1);
  if (rawName.includes('{0}') || pr.displayMode === 3) {
    const text = rawName.replace(/\{(\d+)\}/g, (_, idx) => vals[Number(idx)]?.text ?? '').trim();
    return { name: rawName.replace(/\{(\d+)\}/g, '').replace(/:\s*$/, '').trim() || text, value: vals.map((v) => v.text).filter(Boolean).join(', '), text, augmented };
  }
  const value = vals.map((v) => v.text).filter(Boolean).join(', ');
  if (!value) return { name: rawName, value: '', text: '', augmented: false };
  return { name: rawName, value, text: `${rawName}: ${value}`, augmented };
}

function extractModLines(arr) {
  return (Array.isArray(arr) ? arr : [])
    .filter((m) => !(m && typeof m === 'object' && m.disabled === true))
    .flatMap((m) => cleanPoe2Markup(typeof m === 'string' ? m : (m?.description || m?.text || '')).split('\n'))
    .map((line) => line.slice(0, MAX_LINE_LEN).trim())
    .filter(Boolean);
}

function dedupeStrings(arr, cap = MAX_MOD_BUCKET) {
  const seen = new Set();
  const out = [];
  for (const raw of arr) {
    const text = String(raw || '').slice(0, MAX_LINE_LEN).trim();
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= cap) break;
  }
  return out;
}

function splitItemAffixes(actual) {
  const buckets = Object.fromEntries(AFFIX_ORIGINS.map((origin) => [origin, extractModLines(actual?.[`${origin}Mods`])]));
  const plain = [];
  const mutatedLines = extractModLines(actual?.mutatedMods);
  const scourgeLines = extractModLines(actual?.scourgeMods);
  for (const mod of Array.isArray(actual?.explicitMods) ? actual.explicitMods : []) {
    const origin = AFFIX_ORIGINS.find((name) => mod?.flags?.[name] === true);
    const lines = extractModLines([mod]);
    if (origin) buckets[origin].push(...lines);
    else plain.push(...lines);
  }
  for (const origin of AFFIX_ORIGINS) {
    buckets[origin] = dedupeStrings(buckets[origin], MAX_MOD_BUCKET);
  }
  // Sanctified also collects mutated/scourge lines cleanly without duplicating explicit lines
  if (mutatedLines.length || scourgeLines.length) {
    buckets.sanctified = dedupeStrings([...buckets.sanctified, ...mutatedLines, ...scourgeLines], MAX_MOD_BUCKET);
  }
  const claimed = new Set(AFFIX_ORIGINS.flatMap((origin) => buckets[origin]).map((line) => line.toLowerCase()));
  const explicit = dedupeStrings(plain.filter((line) => !claimed.has(line.toLowerCase())), MAX_MOD_BUCKET);
  return { ...buckets, explicit };
}

function parseDamageAvg(text) {
  const ranges = [...String(text || '').matchAll(/((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*-\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)/g)];
  if (!ranges.length) return null;
  let total = 0;
  for (const m of ranges) {
    const lo = Number(m[1].replace(/,/g, ''));
    const hi = Number(m[2].replace(/,/g, ''));
    if (Number.isFinite(lo) && Number.isFinite(hi)) total += (lo + hi) / 2;
  }
  return total > 0 ? total : null;
}

function firstNumeric(text) {
  const m = String(text || '').replace(/(\d),(?=\d{3}(?!\d))/g, '$1').match(/[+-]?\d+(?:\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) ? n : null;
}

function normalizePropertyKey(name, rarity) {
  const n = String(name || '').trim().toLowerCase();
  if (/^quality\b/.test(n)) return 'quality';
  if (/^armour$/.test(n)) return 'ar';
  if (/^evasion(?: rating)?$/.test(n)) return 'ev';
  if (/^energy shield$/.test(n)) return 'es';
  if (/^(?:runic )?ward$/.test(n)) return 'ward';
  if (/^block chance$/.test(n)) return 'block';
  if (/^spirit$/.test(n)) return 'spirit';
  if (/^physical dps$/.test(n)) return 'pdps';
  if (/^elemental dps$/.test(n)) return 'edps';
  if (/^(?:total )?dps$/.test(n)) return 'dps';
  if (/^attacks per second$/.test(n)) return 'aps';
  if (/^critical (?:hit|strike) chance$/.test(n)) return 'crit';
  if (/^waystone tier$/.test(n)) return 'map_tier';
  if (/^waystone drop chance$/.test(n)) return 'map_bonus';
  if (/^item rarity$/.test(n)) return 'map_iir';
  if (/^(?:monster )?pack size$/.test(n)) return 'map_packsize';
  if (/^level$/.test(n) && rarity === 'gem') return 'gem_level';
  return null;
}

function detectRarity(actual) {
  const named = String(actual?.rarity || '').trim().toLowerCase();
  if (named === 'unique' || actual?.foilVariation) return 'unique';
  if (typeof actual?.frameType === 'number' && FRAME_RARITY_LOWER[actual.frameType]) {
    return FRAME_RARITY_LOWER[actual.frameType];
  }
  if (['normal', 'magic', 'rare', 'unique', 'gem', 'currency'].includes(named)) return named;
  return 'normal';
}

function toModLines(lines) {
  return lines.slice(0, MAX_MOD_BUCKET).map((text) => ({ text, matchState: 'none' }));
}

function buildListingPreviewItem(entryItem, { fallbackItemClass = '' } = {}) {
  const actual = entryItem && typeof entryItem === 'object' ? entryItem : {};
  const rarity = detectRarity(actual);
  const frameType = typeof actual.frameType === 'number' && Number.isFinite(actual.frameType) ? actual.frameType : null;
  const isFoil = Boolean(frameType === 9 || frameType === 10 || actual.foilVariation);
  const name = bounded(actual.name, 120);
  const typeLine = bounded(actual.typeLine, 120);
  const baseType = bounded(actual.baseType || actual.typeLine, 120);

  let inferredClass = bounded(actual.itemClass, 80);
  const properties = [];
  let physAvg = null;
  let elemAvg = null;
  let chaosAvg = null;
  let aps = null;
  const totals = {
    pdps: null,
    edps: null,
    dps: null,
    ar: null,
    ev: null,
    es: null,
    ward: null,
    spirit: null,
    block: null,
  };

  for (const pr of (Array.isArray(actual.properties) ? actual.properties : []).slice(0, 40)) {
    const formatted = formatTradeProperty(pr);
    if (!formatted.text) {
      if (!inferredClass && formatted.name) inferredClass = formatted.name.slice(0, 80);
      continue;
    }
    const propKey = normalizePropertyKey(formatted.name, rarity);
    const numericValue = firstNumeric(formatted.value);
    if (/^physical damage$/i.test(formatted.name)) physAvg = parseDamageAvg(formatted.value);
    else if (/^(?:elemental|fire|cold|lightning) damage$/i.test(formatted.name)) {
      const avg = parseDamageAvg(formatted.value);
      if (avg) elemAvg = (elemAvg || 0) + avg;
    } else if (/^chaos damage$/i.test(formatted.name)) chaosAvg = parseDamageAvg(formatted.value);
    else if (propKey === 'aps' && numericValue > 0) aps = numericValue;
    if (propKey && Object.hasOwn(totals, propKey) && numericValue !== null) {
      totals[propKey] = numericValue;
    }
    if (properties.length < MAX_PROPERTIES) {
      properties.push({
        name: formatted.name.slice(0, 80),
        value: formatted.value.slice(0, 80),
        text: formatted.text.slice(0, MAX_LINE_LEN),
        augmented: formatted.augmented,
        propKey,
        numericValue,
      });
    }
  }

  // Pull extended computed totals if Trade included them, else compute from properties
  const ext = actual.extended && typeof actual.extended === 'object' ? actual.extended : {};
  const extNum = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Number(v.toFixed(1)) : null);
  if (aps && (physAvg || elemAvg || chaosAvg)) {
    const pdps = physAvg ? Number((physAvg * aps).toFixed(1)) : null;
    const edps = elemAvg ? Number((elemAvg * aps).toFixed(1)) : null;
    const cdps = chaosAvg ? Number((chaosAvg * aps).toFixed(1)) : null;
    totals.pdps = extNum(ext.pdps) ?? pdps;
    totals.edps = extNum(ext.edps) ?? edps;
    totals.dps = extNum(ext.dps) ?? Number(((pdps || 0) + (edps || 0) + (cdps || 0)).toFixed(1));
  } else {
    totals.pdps = extNum(ext.pdps) ?? totals.pdps;
    totals.edps = extNum(ext.edps) ?? totals.edps;
    totals.dps = extNum(ext.dps) ?? totals.dps;
  }
  if (totals.ar === null) totals.ar = extNum(ext.ar);
  if (totals.ev === null) totals.ev = extNum(ext.ev);
  if (totals.es === null) totals.es = extNum(ext.es);
  if (totals.ward === null) totals.ward = extNum(ext.ward);

  const appendSyntheticProp = (propKey, label, value) => {
    if (value === null || properties.length >= MAX_PROPERTIES) return;
    if (properties.some((p) => p.propKey === propKey)) return;
    properties.push({
      name: label,
      value: String(value),
      text: `${label}: ${value}`,
      augmented: false,
      propKey,
      numericValue: value,
    });
  };
  if (totals.pdps) appendSyntheticProp('pdps', 'Physical DPS', totals.pdps);
  if (totals.edps) appendSyntheticProp('edps', 'Elemental DPS', totals.edps);
  if (totals.dps) appendSyntheticProp('dps', 'Total DPS', totals.dps);

  const itemClass = inferredClass || bounded(fallbackItemClass, 80);

  // Sockets & socketables
  const rawSockets = Array.isArray(actual.sockets) ? actual.sockets : [];
  const totalSockets = Math.min(MAX_SOCKETS, rawSockets.length);
  let filledSockets = null;
  const socketItems = [];
  if (Array.isArray(actual.socketedItems)) {
    const nonSkill = actual.socketedItems.filter((s) => s && s.frameType !== 4);
    let validSlotCount = 0;
    for (const s of nonSkill.slice(0, MAX_SOCKETS)) {
      const slot = Number.isInteger(s.socket) && s.socket >= 0 && s.socket < totalSockets ? s.socket : null;
      if (slot !== null) validSlotCount += 1;
      const itemName = bounded(s.baseType || s.typeLine || s.name || 'Socketed Augment', 80);
      socketItems.push({ name: itemName, slot });
    }
    filledSockets = validSlotCount;
  }

  // Requirements & Granted skills
  const requirements = (Array.isArray(actual.requirements) ? actual.requirements : [])
    .slice(0, MAX_REQUIREMENTS)
    .map((req) => formatTradeProperty(req).text)
    .filter(Boolean)
    .map((t) => t.slice(0, 80));

  const grantedSkills = (Array.isArray(actual.grantedSkills) ? actual.grantedSkills : [])
    .slice(0, MAX_SKILLS)
    .map((sk) => formatTradeProperty(sk).text)
    .filter(Boolean)
    .map((t) => t.slice(0, 120));

  // Mod buckets — separate bonded lines out of runeMods so bonded stays distinct & muted
  const implicitLines = dedupeStrings(extractModLines(actual.implicitMods), MAX_MOD_BUCKET);
  const enchantLines = dedupeStrings(extractModLines(actual.enchantMods), MAX_MOD_BUCKET);
  const rawRuneLines = extractModLines(actual.runeMods);
  const explicitBondedLines = extractModLines(actual.bondedMods);
  const bondedLines = dedupeStrings([
    ...explicitBondedLines,
    ...rawRuneLines.filter((line) => /\bbonded\b/i.test(line)),
  ], MAX_MOD_BUCKET);
  const bondedLower = new Set(bondedLines.map((l) => l.toLowerCase()));
  const runeLines = dedupeStrings(rawRuneLines.filter((line) => !bondedLower.has(line.toLowerCase())), MAX_MOD_BUCKET);
  const affixes = splitItemAffixes(actual);

  const corrupted = Boolean(actual.corrupted || actual.twiceCorrupted);
  const twiceCorrupted = Boolean(actual.twiceCorrupted);
  const mirrored = Boolean(actual.mirrored || actual.duplicated);
  const fractured = Boolean(actual.fractured || affixes.fractured.length > 0);
  const sanctified = Boolean(actual.sanctified || affixes.sanctified.length > 0);
  const desecrated = Boolean(actual.desecrated || affixes.desecrated.length > 0);
  const crafted = Boolean(actual.crafted || affixes.crafted.length > 0);
  const cultivated = Boolean(actual.mutated || actual.cultivated || (Array.isArray(actual.mutatedMods) && actual.mutatedMods.length > 0));

  return {
    name,
    typeLine,
    baseType,
    itemClass,
    ilvl: Number.isInteger(actual.ilvl) && actual.ilvl > 0 ? actual.ilvl : null,
    frameType,
    rarity,
    isFoil,
    variant: typeof actual.variant === 'string' && actual.variant.trim() ? bounded(actual.variant, 80) : null,
    identified: actual.identified !== false,
    unidentifiedTier: Number.isInteger(actual.unidentifiedTier) && actual.unidentifiedTier > 0 ? actual.unidentifiedTier : null,
    corrupted,
    twiceCorrupted,
    mirrored,
    fractured,
    sanctified,
    desecrated,
    crafted,
    cultivated,
    sockets: {
      total: totalSockets,
      filled: filledSockets,
      items: socketItems,
    },
    properties,
    totals,
    requirements,
    grantedSkills,
    implicitMods: toModLines(implicitLines),
    enchantMods: toModLines(enchantLines),
    runeMods: toModLines(runeLines),
    bondedMods: toModLines(bondedLines),
    fracturedMods: toModLines(affixes.fractured),
    explicitMods: toModLines(affixes.explicit),
    desecratedMods: toModLines(affixes.desecrated),
    craftedMods: toModLines(affixes.crafted),
    sanctifiedMods: toModLines(affixes.sanctified),
  };
}

// ---------------------------------------------------------------------------
// Deterministic Modifier Matching (shared across Price Check & Upgrade Shopper)
// ---------------------------------------------------------------------------

const STAT_AMOUNT_RE = /^[+-]?(?:#|\d+(?:\.\d+)?|\.\d+)%?$/;

function modifierWords(text) {
  return cleanPoe2Markup(text)
    .toLowerCase()
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/\u2019/g, "'")
    .replace(/\([^)]*\)/g, ' ')
    .replace(/(\d),(?=\d{3}(?!\d))/g, '$1')
    .replace(/([#\d]) +%/g, '$1%')
    .replace(/\ban? additional\b/g, '1 additional')
    .replace(/(?<![\d.])([+-]?)((?:#|\d+(?:\.\d+)?|\.\d+)%?) (reduced|less)\b/g, (_, sign, amount, word) =>
      `${sign === '-' ? '' : '-'}${amount} ${word === 'less' ? 'more' : 'increased'}`)
    .match(/(?:(?<![\w%#])[+-])?(?:#|\d+(?:\.\d+)?|\.\d+)%?|[a-z]+(?:'[a-z]+)?/g) || [];
}

const singularWord = (word) => (word.length > 3 ? word.replace(/ies$/, 'y').replace(/([^s])s$/, '$1') : word);

function matchModifierLine(wantedText, lineText) {
  const wanted = modifierWords(String(wantedText).includes('#') ? wantedText : String(wantedText).replace(/\ban additional\b/i, '# additional'));
  const line = modifierWords(lineText);
  const scopes = [wantedText, lineText].map((text) => String(text).match(/\((local|global)\)/i)?.[1].toLowerCase()).filter(Boolean);
  if (!wanted.length || wanted.length !== line.length || new Set(scopes).size > 1) return null;
  const rolls = [];
  for (let i = 0; i < wanted.length; i += 1) {
    if (STAT_AMOUNT_RE.test(wanted[i]) && STAT_AMOUNT_RE.test(line[i])) {
      if (wanted[i].endsWith('%') !== line[i].endsWith('%')) return null;
      if (wanted[i].includes('#')) rolls.push(line[i].includes('#') ? null : parseFloat(line[i]) * (wanted[i].startsWith('-') ? -1 : 1));
      else if (parseFloat(wanted[i]) !== parseFloat(line[i])) return null;
    } else if (singularWord(wanted[i]) !== singularWord(line[i])) {
      return null;
    }
  }
  const isRange = rolls.length === 2 && /#%? to [+-]?#/.test(wanted.join(' '));
  if (isRange) return { value: rolls.includes(null) ? null : (rolls[0] + rolls[1]) / 2 };
  return { value: rolls[0] ?? null };
}

const RESISTANCES = ['fire', 'cold', 'lightning', 'chaos'];
const ATTRIBUTES = ['strength', 'dexterity', 'intelligence'];
const STAT_GROUPS = new Map([
  ['resistance', RESISTANCES],
  ['elemental resistance', RESISTANCES.slice(0, 3)],
  ['all elemental resistance', RESISTANCES.slice(0, 3)],
  ['attribute', ATTRIBUTES],
  ['all attribute', ATTRIBUTES],
  ...['life', 'mana', 'energy shield'].flatMap((name) => [[name, [name]], [`maximum ${name}`, [name]]]),
]);

function readBareStat(text) {
  const [amount = '', ...words] = modifierWords(text);
  const subject = words.join(' ').replace(/^(?:total )?(?:to )?/, '').replace(/\b(resistance|attribute)s\b/g, '$1');
  const names = subject.split(' ').filter((word) => word !== 'and' && word !== 'resistance');
  const known = subject.endsWith(' resistance') ? RESISTANCES : ATTRIBUTES;
  const parts = STAT_GROUPS.get(subject) || (names.length && names.every((name) => known.includes(name)) ? names : null);
  if (!parts || !STAT_AMOUNT_RE.test(amount)) return null;
  return { amount: parseFloat(amount), isPercent: amount.endsWith('%'), parts, isAll: subject.startsWith('all ') };
}

function checkRolls(values, { min = null, max = null } = {}) {
  const rolls = values.map((value) => Number(value.toFixed(4)));
  const fitting = rolls.filter((roll) => (min === null || roll >= min) && (max === null || roll <= max));
  const matched = fitting.length > 0;
  const allTooHigh = max !== null && rolls.every((roll) => roll > max);
  const actualVal = matched ? Math.max(...fitting) : (allTooHigh ? Math.min(...rolls) : Math.max(...rolls));
  return { matched, belowMin: !matched && min !== null && actualVal < min, aboveMax: !matched && max !== null && actualVal > max, actualVal };
}

function checkWantedModifier(spec, mods) {
  const missing = { matched: false, belowMin: false, aboveMax: false, actualVal: null };
  const isPseudo = (spec.origins || []).includes('pseudo');
  const wanted = readBareStat(spec.label || spec.text || '');
  if (wanted && (isPseudo || /\btotal\b/i.test(spec.label || spec.text || ''))) {
    const totals = new Map();
    for (const stat of (mods.unconditionalAll || []).map(readBareStat)) {
      if (!stat || stat.isPercent !== RESISTANCES.includes(stat.parts[0])) continue;
      for (const part of stat.parts) totals.set(part, (totals.get(part) || 0) + stat.amount);
    }
    const found = wanted.parts.filter((part) => totals.has(part)).map((part) => totals.get(part));
    if (!found.length || (wanted.isAll && found.length < wanted.parts.length)) return missing;
    if (RESISTANCES.includes(wanted.parts[0]) && !wanted.isPercent) return checkRolls([found.filter((v) => v > 0).length], spec);
    return checkRolls([wanted.isAll ? Math.min(...found) : found.reduce((sum, v) => sum + v, 0)], spec);
  }

  const origins = new Set(spec.origins || []);
  if (origins.has('explicit') && spec.explicitOrigin !== true) origins.add('desecrated');
  const lines = isPseudo || !origins.size
    ? (mods.unconditionalAll || [])
    : [...origins].flatMap((origin) => mods[origin] || []);
  const label = isPseudo ? (spec.label || spec.text || '').replace(/\btotal\b/i, ' ') : (spec.label || spec.text || '');
  const hits = lines.map((line) => {
    const same = matchModifierLine(label, line);
    if (same || wanted?.parts.length !== 1) return same;
    const both = readBareStat(line);
    return both && !both.isAll && both.isPercent === wanted.isPercent && both.parts.includes(wanted.parts[0]) ? { value: both.amount } : null;
  }).filter(Boolean);
  if (!hits.length) return missing;
  const rolls = hits.map((hit) => hit.value).filter((value) => value !== null);
  if (!rolls.length) return { ...missing, matched: true, actualVal: null };
  const allowsNegative = (spec.min !== null && spec.min < 0) || (spec.max !== null && spec.max <= 0);
  const usable = rolls.filter((roll) => roll > 0 || allowsNegative);
  if (!usable.length) return missing;
  return checkRolls(isPseudo ? [usable.reduce((sum, roll) => sum + roll, 0)] : usable, spec);
}

// ---------------------------------------------------------------------------
// Criteria Extraction (Uniform across Auto-Price and Manual Search)
// ---------------------------------------------------------------------------

const EQUIPMENT_LABELS = {
  pdps: 'Physical DPS',
  edps: 'Elemental DPS',
  dps: 'Total DPS',
  ar: 'Armour',
  ev: 'Evasion',
  es: 'Energy Shield',
  ward: 'Runic Ward',
  spirit: 'Spirit',
  block: 'Block Chance',
  rune_sockets: 'Rune Sockets',
};

const PROPERTY_LABELS = {
  ilvl: 'Item Level',
  quality: 'Quality',
  gem_level: 'Gem Level',
  gem_sockets: 'Gem Sockets',
  map_tier: 'Waystone Tier',
  map_bonus: 'Waystone Drop Chance',
  map_iir: 'Item Rarity',
  map_packsize: 'Pack Size',
};

function buildReverseStatsMap(statsIndex) {
  const byId = new Map();
  if (!statsIndex) return byId;
  const entries = statsIndex instanceof Map ? statsIndex.values() : Object.values(statsIndex);
  for (const list of entries) {
    for (const entry of Array.isArray(list) ? list : [list]) {
      if (entry && typeof entry.id === 'string' && !byId.has(entry.id)) {
        byId.set(entry.id, entry);
      }
    }
  }
  return byId;
}

function originFromStatId(id) {
  const prefix = String(id || '').split('.')[0].toLowerCase();
  if (['explicit', 'implicit', 'enchant', 'fractured', 'desecrated', 'crafted', 'sanctified', 'rune', 'pseudo'].includes(prefix)) {
    return prefix;
  }
  return 'explicit';
}

function resolveOptionLabel(statEntry, option) {
  if (!statEntry || option == null) return '';
  const options = statEntry.option?.options || statEntry.options;
  if (!Array.isArray(options)) return '';
  const hit = options.find((o) => String(o?.id) === String(option));
  return hit?.text ? `Allocates ${cleanPoe2Markup(hit.text)}` : '';
}

function extractSearchedCriteria({ query = null, selectedMods = [], statsIndex = null, roleMap = null } = {}) {
  const criteria = [];
  if (!query || typeof query !== 'object') return criteria;
  const byId = buildReverseStatsMap(statsIndex);
  const selectedById = new Map();
  for (const mod of Array.isArray(selectedMods) ? selectedMods : []) {
    if (mod && mod.enabled !== false && typeof mod.tradeStatId === 'string') {
      selectedById.set(mod.tradeStatId, mod);
    }
  }
  const getRoleOverride = (id) => {
    if (!roleMap) return null;
    return roleMap instanceof Map ? roleMap.get(id) : roleMap[id];
  };

  const seenStatKey = new Set();
  for (const group of Array.isArray(query.stats) ? query.stats : []) {
    if (!group || group.type === 'not' || group.disabled === true) continue;
    const groupDefaultRole = group.type === 'count' ? 'supporting' : 'defining';
    for (const filter of Array.isArray(group.filters) ? group.filters : []) {
      if (!filter || filter.disabled === true || typeof filter.id !== 'string') continue;
      const id = filter.id;
      const origin = originFromStatId(id);
      const val = filter.value && typeof filter.value === 'object' ? filter.value : {};
      const min = Number.isFinite(Number(val.min)) ? Number(val.min) : null;
      const max = Number.isFinite(Number(val.max)) ? Number(val.max) : null;
      const option = val.option !== undefined ? val.option : null;
      const statEntry = byId.get(id);
      const sel = selectedById.get(id);
      let text = '';
      if (option !== null && statEntry) text = resolveOptionLabel(statEntry, option);
      if (!text) text = cleanPoe2Markup(statEntry?.text || sel?.tradeStatText || sel?.template || sel?.text || '');
      if (!text && id.startsWith('enchant.')) text = sel?.text || id;
      if (!text) text = id;
      const role = getRoleOverride(id) || (origin === 'enchant' ? 'anoint' : groupDefaultRole);
      const dedupeKey = `${id}|${option ?? ''}|${min ?? ''}|${max ?? ''}`;
      if (seenStatKey.has(dedupeKey)) continue;
      seenStatKey.add(dedupeKey);
      criteria.push({
        kind: 'stat',
        id,
        ids: [id],
        label: text,
        text,
        origins: [origin],
        min,
        max,
        option,
        role,
      });
    }
  }

  const filters = query.filters && typeof query.filters === 'object' ? query.filters : {};
  const equip = filters.equipment_filters?.filters || {};
  for (const [key, label] of Object.entries(EQUIPMENT_LABELS)) {
    const bound = equip[key];
    if (!bound || typeof bound !== 'object') continue;
    const min = Number.isFinite(Number(bound.min)) ? Number(bound.min) : null;
    const max = Number.isFinite(Number(bound.max)) ? Number(bound.max) : null;
    if (min === null && max === null) continue;
    criteria.push({
      kind: 'equipment',
      key,
      label,
      min,
      max,
      role: 'defining',
    });
  }

  const propSources = [
    filters.type_filters?.filters || {},
    filters.map_filters?.filters || {},
    filters.misc_filters?.filters || {},
  ];
  for (const src of propSources) {
    for (const [key, label] of Object.entries(PROPERTY_LABELS)) {
      const bound = src[key];
      if (!bound || typeof bound !== 'object') continue;
      const min = Number.isFinite(Number(bound.min)) ? Number(bound.min) : null;
      const max = Number.isFinite(Number(bound.max)) ? Number(bound.max) : null;
      if (min === null && max === null) continue;
      criteria.push({
        kind: 'property',
        key,
        label,
        min,
        max,
        role: 'supporting',
      });
    }
  }

  return criteria;
}

// ---------------------------------------------------------------------------
// Per-Line Highlight Annotation & Alignment Summary
// ---------------------------------------------------------------------------

function upgradeMatchState(lineObj, nextState, matchLabel, role) {
  if (!lineObj) return;
  if (lineObj.matchState === 'matched' && nextState !== 'matched') return;
  lineObj.matchState = nextState;
  if (matchLabel) lineObj.matchLabel = matchLabel;
  if (role && !lineObj.role) lineObj.role = role;
}

function formatBoundHint(min, max, unit = '') {
  if (min !== null && max !== null) return `${min}${unit}–${max}${unit}`;
  if (min !== null) return `>= ${min}${unit}`;
  if (max !== null) return `<= ${max}${unit}`;
  return '';
}

function criterionDisplayLabel(crit) {
  const unit = /%/.test(crit.label || '') ? '%' : '';
  const bound = formatBoundHint(crit.min, crit.max, unit);
  return bound ? `${crit.label} (${bound})` : crit.label;
}

function annotatePreviewHighlights(previewItem, searchedCriteria = [], _targetItem = null) {
  if (!previewItem || typeof previewItem !== 'object') return previewItem;
  const criteria = Array.isArray(searchedCriteria) ? searchedCriteria : [];

  const buckets = {
    implicit: previewItem.implicitMods || [],
    enchant: previewItem.enchantMods || [],
    rune: previewItem.runeMods || [],
    fractured: previewItem.fracturedMods || [],
    explicit: previewItem.explicitMods || [],
    desecrated: previewItem.desecratedMods || [],
    crafted: previewItem.craftedMods || [],
    sanctified: previewItem.sanctifiedMods || [],
  };
  // Reset any prior matchState cleanly so re-annotation is idempotent
  for (const list of [...Object.values(buckets), previewItem.bondedMods || []]) {
    for (const line of list) {
      line.matchState = 'none';
      delete line.matchLabel;
      delete line.role;
    }
  }
  for (const prop of previewItem.properties || []) {
    prop.matchState = 'none';
    delete prop.matchLabel;
    delete prop.role;
  }

  // All non-bonded lines for pseudo totals
  const allUnconditionalLines = [
    ...buckets.implicit,
    ...buckets.enchant,
    ...buckets.rune,
    ...buckets.fractured,
    ...buckets.explicit,
    ...buckets.desecrated,
    ...buckets.crafted,
    ...buckets.sanctified,
  ];

  let matchedCount = 0;
  const missingLabels = [];

  for (const crit of criteria) {
    if (crit.kind === 'stat') {
      const isPseudo = (crit.origins || []).includes('pseudo') || /\btotal\b/i.test(crit.label || '');
      const wantedBare = readBareStat(crit.label || crit.text || '');

      // 1. Anoint / exact text match (no numeric roll)
      if (crit.role === 'anoint' || /^Allocates\s+/i.test(crit.label || '')) {
        const targetNorm = cleanPoe2Markup(crit.label || '').toLowerCase();
        const searchBuckets = (crit.origins || []).includes('explicit')
          ? [...buckets.explicit, ...buckets.fractured, ...buckets.desecrated]
          : [...buckets.enchant, ...buckets.implicit];
        let found = false;
        for (const lineObj of searchBuckets) {
          if (cleanPoe2Markup(lineObj.text).toLowerCase() === targetNorm) {
            upgradeMatchState(lineObj, 'matched', 'Matches searched allocation', crit.role);
            found = true;
          }
        }
        if (found) matchedCount += 1;
        else missingLabels.push(crit.label);
        continue;
      }

      // 2. Pseudo total stat (sum unconditional bare lines only!)
      if (isPseudo && wantedBare) {
        const totals = new Map();
        const contributors = [];
        for (const lineObj of allUnconditionalLines) {
          const stat = readBareStat(lineObj.text);
          if (!stat || stat.isPercent !== RESISTANCES.includes(stat.parts[0])) continue;
          const relevantParts = stat.parts.filter((part) => wantedBare.parts.includes(part));
          if (!relevantParts.length) continue;
          contributors.push(lineObj);
          for (const part of stat.parts) totals.set(part, (totals.get(part) || 0) + stat.amount);
        }
        const foundVals = wantedBare.parts.filter((p) => totals.has(p)).map((p) => totals.get(p));
        const hasEnoughParts = foundVals.length > 0 && (!wantedBare.isAll || foundVals.length >= wantedBare.parts.length);
        if (!hasEnoughParts) {
          missingLabels.push(criterionDisplayLabel(crit));
          continue;
        }
        const sumVal = RESISTANCES.includes(wantedBare.parts[0]) && !wantedBare.isPercent
          ? foundVals.filter((v) => v > 0).length
          : (wantedBare.isAll ? Math.min(...foundVals) : foundVals.reduce((s, v) => s + v, 0));
        const res = checkRolls([sumVal], { min: crit.min, max: crit.max });
        const unit = wantedBare.isPercent ? '%' : '';
        const sumRounded = Number(sumVal.toFixed(1));
        const state = res.matched ? 'matched' : 'partial';
        const label = res.matched
          ? `Contributes to ${crit.label.replace(/^[+#%\s]+/, '')} (${sumRounded}${unit} ${formatBoundHint(crit.min, crit.max, unit)})`.trim()
          : `Total ${sumRounded}${unit} (searched ${formatBoundHint(crit.min, crit.max, unit)})`;
        for (const lineObj of contributors) {
          upgradeMatchState(lineObj, state, label, crit.role);
        }
        if (res.matched) matchedCount += 1;
        else missingLabels.push(criterionDisplayLabel(crit));
        continue;
      }

      // 3. Direct stat match across allowed origins
      const origins = new Set(crit.origins || []);
      if (origins.has('explicit')) {
        origins.add('desecrated');
        origins.add('fractured');
        origins.add('crafted');
        origins.add('sanctified');
      }
      const pool = origins.size
        ? [...origins].flatMap((o) => buckets[o] || [])
        : allUnconditionalLines;
      const wantedText = (crit.label || crit.text || '').replace(/\btotal\b/i, ' ');
      const unit = /%/.test(wantedText) ? '%' : '';
      const matchedLines = [];
      let sumRoll = 0;
      let hasNumericRoll = false;
      for (const lineObj of pool) {
        let hit = matchModifierLine(wantedText, lineObj.text);
        if (!hit && wantedBare?.parts.length === 1) {
          const both = readBareStat(lineObj.text);
          if (both && !both.isAll && both.isPercent === wantedBare.isPercent && both.parts.includes(wantedBare.parts[0])) {
            hit = { value: both.amount };
          }
        }
        if (!hit) continue;
        matchedLines.push({ lineObj, value: hit.value });
        if (hit.value !== null) {
          hasNumericRoll = true;
          sumRoll += hit.value;
        }
      }
      if (!matchedLines.length) {
        missingLabels.push(criterionDisplayLabel(crit));
        continue;
      }
      if (!hasNumericRoll) {
        for (const { lineObj } of matchedLines) {
          upgradeMatchState(lineObj, 'matched', 'Matches searched stat', crit.role);
        }
        matchedCount += 1;
        continue;
      }
      const candidateRolls = matchedLines.map((m) => m.value).filter((v) => v !== null);
      if (matchedLines.length > 1) candidateRolls.push(sumRoll);
      const res = checkRolls(candidateRolls, { min: crit.min, max: crit.max });
      const state = res.matched ? 'matched' : 'partial';
      const valRounded = Number((res.actualVal ?? sumRoll).toFixed(1));
      const label = res.matched
        ? `Matches ${formatBoundHint(crit.min, crit.max, unit)}`.trim()
        : `Rolled ${valRounded}${unit} (searched ${formatBoundHint(crit.min, crit.max, unit)})`;
      for (const { lineObj } of matchedLines) {
        upgradeMatchState(lineObj, state, label, crit.role);
      }
      if (res.matched) matchedCount += 1;
      else missingLabels.push(criterionDisplayLabel(crit));
      continue;
    }

    if (crit.kind === 'equipment' || crit.kind === 'property') {
      let actual = null;
      let propRow = null;
      if (crit.key === 'ilvl') {
        actual = previewItem.ilvl;
      } else if (crit.key === 'rune_sockets' || crit.key === 'gem_sockets') {
        actual = previewItem.sockets?.total ?? null;
      } else {
        propRow = (previewItem.properties || []).find((p) => p.propKey === crit.key) || null;
        actual = propRow?.numericValue ?? previewItem.totals?.[crit.key] ?? null;
      }
      if (actual === null) {
        missingLabels.push(criterionDisplayLabel(crit));
        continue;
      }
      const res = checkRolls([actual], { min: crit.min, max: crit.max });
      const state = res.matched ? 'matched' : 'partial';
      const label = res.matched
        ? `Matches ${formatBoundHint(crit.min, crit.max)}`.trim()
        : `Rolled ${actual} (searched ${formatBoundHint(crit.min, crit.max)})`;
      if (propRow) upgradeMatchState(propRow, state, label, crit.role);
      if (crit.key === 'ilvl') previewItem.ilvlMatch = { matchState: state, matchLabel: label };
      if (crit.key === 'rune_sockets' || crit.key === 'gem_sockets') previewItem.socketsMatch = { matchState: state, matchLabel: label };
      if (res.matched) matchedCount += 1;
      else missingLabels.push(criterionDisplayLabel(crit));
    }
  }

  previewItem.alignment = {
    matchedCount,
    totalCriteria: criteria.length,
    missingLabels: missingLabels.slice(0, 8),
  };

  return previewItem;
}

module.exports = {
  cleanPoe2Markup,
  modifierWords,
  matchModifierLine,
  readBareStat,
  checkRolls,
  checkWantedModifier,
  buildListingPreviewItem,
  extractSearchedCriteria,
  annotatePreviewHighlights,
};

// Pure, bounded PoE 2 1.0 rare-price heuristics. Listings are asking prices,
// never completed-sale evidence. No network, game data file IO or dependencies.
const MAX_MODS = 64;
const MAX_LISTINGS = 60;
const WEAPON_CLASS = /\b(?:bows?|crossbows?|spears?|staves|staff|quarterstaves|quarterstaff|warstaves|warstaff|wands?|sceptres?|maces?|hammers?|swords?|axes|axe|claws?|daggers?|flails?|talismans?|traps?)\b/i;
const ARMOUR_CLASS = /\b(?:body armou?rs?|helmets?|gloves?|boots?|shields?|bucklers?|targes?|foci|focus|quivers?)\b/i;
const ACCESSORY_CLASS = /\b(?:rings?|amulets?|belts?)\b/i;
const CASTERS = /\b(?:wands?|staves|staff|warstaves|warstaff|sceptres?|foci|focus)\b/i;
const EXCLUDED_CLASS = /\b(?:waystones?|maps?|tablets?|gems?|currency|fragments?|flasks?|charms?|relics?)\b/i;
const FILLER = /light radius|stun threshold|thorns|reflects.*damage|mana regeneration/i;
// Modifiers that a buyer hardly pays for.
const MINOR = /light radius|stun threshold|thorns|reflects.*damage|regenerat|accuracy rating|attribute requirements|to (?:all attributes|strength|dexterity|intelligence)\b|(?:flask|charm) charges/i;
const finite = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
const positive = value => finite(value) > 0 ? value : null;
const boundedText = (value, max = 300) => typeof value === 'string' ? value.slice(0, max).trim() : '';
const lower = value => boundedText(value).toLowerCase();
const round = (value, decimals = 2) => Number(value.toFixed(decimals));
// Prices below 1 keep significant digits instead, so a 0.004 Ex quote does not become 0.
const roundPrice = (value, digits = 2) => Number(value >= 1 ? value.toFixed(digits) : value.toPrecision(digits));
const listMods = item => Array.isArray(item?.mods) ? item.mods.slice(0, MAX_MODS) : [];
const textOf = mod => boundedText(mod?.text || mod?.rawText).replace(/\s*\((?:fractured|desecrated|sanctified|crafted|rune|implicit|enchant)\)\s*/gi, ' ').replace(/\s+/g, ' ').trim();

function slotOf(item) {
  const itemClass = boundedText(item?.itemClass);
  if (!itemClass || EXCLUDED_CLASS.test(itemClass)) return null;
  if (WEAPON_CLASS.test(itemClass)) return CASTERS.test(itemClass) ? 'caster' : 'weapon';
  if (ARMOUR_CLASS.test(itemClass)) return /quivers?/i.test(itemClass) ? 'quiver' : /foci|focus/i.test(itemClass) ? 'focus' : 'armour';
  if (ACCESSORY_CLASS.test(itemClass)) return 'accessory';
  if (/\bjewels?\b/i.test(itemClass)) return 'jewel';
  return null;
}

function isAutoPriceEligible(item) {
  const slot = slotOf(item);
  if (!item || item.unidentified || item.isWaystone || !slot) return false;
  const rarity = lower(item.rarity);
  if (rarity === 'rare') return true;
  if (slot === 'jewel' || !['normal', 'magic'].includes(rarity)) return false;
  // Anointments can be valuable even on a base unsuitable for crafting.
  return listMods(item).some((mod) => mod.type === 'enchant' && /^Allocates\s+/i.test(textOf(mod)))
    || (finite(item.itemLevel) >= 65 && !item.corrupted && !item.mirrored);
}

function rateFor(currencyRates, names) {
  if (!currencyRates || currencyRates.exaltedConversionVerified !== true) return null;
  const normalized = names.map(lower);
  const rows = Array.isArray(currencyRates.rates) ? currencyRates.rates.slice(0, 600) : [];
  const row = rows.find(entry => normalized.includes(lower(entry?.id)) || normalized.includes(lower(entry?.name)));
  if (positive(row?.exaltedValue)) return row.exaltedValue;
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
  const id = lower(currency);
  if (['exalted', 'exalted orb', 'ex', 'exa'].includes(id)) return amount;
  if (['divine', 'divine orb', 'div'].includes(id)) {
    const conversion = divineRate(currencyRates);
    return conversion ? amount * conversion : null;
  }
  const aliases = {
    chaos: ['chaos orb'], vaal: ['vaal orb'], regal: ['regal orb'],
    alch: ['orb of alchemy'], annul: ['orb of annulment'], chance: ['orb of chance'],
    mirror: ['mirror of kalandra'],
  };
  const conversion = rateFor(currencyRates, [id, ...(aliases[id] || [])]);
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
    spirit: finite(item?.spirit) ?? finite(item?.defences?.spirit),
    block: finite(item?.block) ?? finite(item?.defences?.block),
  };
}

function localIncrease(mods, property) {
  let increased = 0;
  let reliable = mods.length > 0;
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
      }
      else if (!match && /% increased (?:local )?(?:Armour|Evasion|Energy Shield|Defences)/i.test(line)) reliable = false;
    }
  }
  return { increased, reliable };
}

function ordinarySocketLimit(item) {
  const klass = boundedText(item?.itemClass);
  // Verified ordinary Artificer's Orb limits (the installed data's potential
  // socketLimit includes exceptional/corrupted sockets; never target that).
  if (/\b(?:body armou?rs?|bows?|crossbows?|staves|staff|quarterstaves|quarterstaff|warstaves|warstaff|two.hand)\b/i.test(klass)) return 2;
  if (/\b(?:one.hand|wands?|helmets?|gloves?|boots?|shields?|bucklers?|targes?|foci|focus|spears?|daggers?|claws?|flails?)\b/i.test(klass)) return 1;
  return null;
}

function normalizeProspectiveItem(item, { currencyRates } = {}) {
  const stats = actualStats(item);
  const prospective = { ...stats };
  const slot = slotOf(item);
  const mods = listMods(item);
  const qualityable = slot === 'weapon' || slot === 'armour' || slot === 'focus' ||
    (slot === 'caster' && /\b(?:wands?|staves|staff|warstaves|warstaff)\b/i.test(boundedText(item?.itemClass)));
  const eligible = lower(item?.rarity) === 'rare' && qualityable &&
    !item?.corrupted && !item?.mirrored && !item?.sanctified && !item?.unmodifiable && !item?.unidentified;
  const quality = finite(item?.quality);
  const actualQuality = quality === null && qualityable ? 0 : quality;
  const targetQuality = eligible && actualQuality >= 0 && actualQuality < 20 ? 20 : actualQuality;
  const qualityGain = targetQuality !== null && actualQuality !== null ? targetQuality - actualQuality : 0;
  const qualityFactor = qualityGain > 0 ? (100 + targetQuality) / (100 + actualQuality) : 1;
  const totalSockets = finite(item?.runeSockets);
  const filledSockets = finite(item?.filledRuneSockets);
  const knownSockets = Number.isInteger(totalSockets) && totalSockets >= 0 && totalSockets <= 12 &&
    Number.isInteger(filledSockets) && filledSockets >= 0 && filledSockets <= totalSockets && item?.runeSocketOccupancyKnown !== false;
  // Traps have no sockets at all.
  const isTrap = /\btraps?\b/i.test(boundedText(item?.itemClass));
  const casterRune = /\b(?:wands?|staves|staff|warstaves|warstaff)\b/i.test(boundedText(item?.itemClass));
  // Verified installed PoB2 Data/ModRunes.lua, Iron Rune (ordinary, not Greater/Perfect):
  // +16% local physical weapon damage, +16% local armour/evasion/ES, +40% increased
  // spell damage for wand/staff. Classes outside those verified effects are skipped.
  const runeEffect = isTrap ? null : casterRune ? 'spell' : slot === 'weapon' ? 'physical' : ['armour', 'focus'].includes(slot) ? 'defence' : null;
  const desiredLimit = ordinarySocketLimit(item);
  const socketsAdded = eligible && knownSockets && runeEffect && desiredLimit !== null ? Math.max(0, desiredLimit - totalSockets) : 0;
  const targetSockets = knownSockets ? totalSockets + socketsAdded : null;
  const runesAdded = eligible && knownSockets && runeEffect ? targetSockets - filledSockets : 0;
  let uncertainProjection = Boolean(eligible && ((!knownSockets && !isTrap) || (runeEffect && desiredLimit === null) ||
    (casterRune && qualityGain > 0)));
  const affected = ['pdps', 'armour', 'evasion', 'energyShield'];
  for (const property of affected) {
    if (!positive(stats[property])) continue;
    const qualityApplies = property === 'pdps' ? slot === 'weapon' : slot === 'armour' || slot === 'focus';
    let factor = qualityApplies ? qualityFactor : 1;
    const runeApplies = property === 'pdps' ? runeEffect === 'physical' : runeEffect === 'defence';
    if (runeApplies && runesAdded) {
      // Local increased damage/defence is additive with existing local modifiers,
      // and quality multiplies the result (local PoB2 Classes/Item.lua 2663,2726–2730).
      const { increased, reliable } = localIncrease(mods, property);
      const existing = 100 + increased;
      if (reliable && existing > 0) factor *= (existing + 16 * runesAdded) / existing;
      else uncertainProjection = true;
    }
    prospective[property] = round(stats[property] * factor, property === 'pdps' ? 1 : 0);
  }
  if (stats.dps !== null && stats.pdps !== null && prospective.pdps !== null) {
    prospective.dps = round(stats.dps - stats.pdps + prospective.pdps, 1);
  }
  const upgrades = [];
  if (qualityGain > 0) {
    const material = casterRune ? "Arcanist's Etcher" : slot === 'weapon' ? "Blacksmith's Whetstone" : "Armourer's Scrap";
    const unit = rateFor(currencyRates, [material]);
    // The exact quality gain per application can vary. Budget at most one
    // material per missing quality point; clearly identify this as an estimate.
    upgrades.push({ kind: 'quality', material, quantity: qualityGain,
      costEx: unit === null ? null : qualityGain * unit, estimatedQuantity: true });
  }
  if (socketsAdded > 0) {
    const unit = rateFor(currencyRates, ["Artificer's Orb"]);
    upgrades.push({ kind: 'socket', material: "Artificer's Orb", quantity: socketsAdded,
      costEx: unit === null ? null : socketsAdded * unit, estimatedQuantity: false });
  }
  if (runesAdded > 0) {
    const unit = rateFor(currencyRates, ['Iron Rune']);
    upgrades.push({ kind: 'rune', material: 'Iron Rune', quantity: runesAdded,
      costEx: unit === null ? null : runesAdded * unit, estimatedQuantity: false });
  }
  const costKnown = upgrades.every(upgrade => upgrade.costEx !== null);
  const upgradeCostEx = costKnown ? roundPrice(upgrades.reduce((sum, upgrade) => sum + upgrade.costEx, 0)) : null;
  return {
    ...item, ...prospective, actualStats: stats, prospectiveStats: prospective,
    actualQuality, quality: targetQuality, qualityGain, runeEffect, runesAdded, socketsAdded,
    prospectiveRuneSockets: targetSockets,
    prospectiveFilledRuneSockets: knownSockets ? filledSockets + runesAdded : null,
    addedSpellDamage: runeEffect === 'spell' ? runesAdded * 40 : 0,
    upgrades, upgradeCostEx, upgradeCostKnown: costKnown,
    upgradeCostLabel: !upgrades.length ? 'No upgrades projected' : costKnown
      ? (qualityGain ? 'Live unit prices; conservative quality-material quantity estimate' : 'Live Iron Rune quote')
      : 'Upgrade cost unavailable (missing verified currency or rune quotes)',
    qualityAssumedZero: quality === null && qualityable,
    uncertainProjection,
  };
}

function keyOfTemplate(value) {
  return lower(value).replace(/\((?:local|global)\)/g, '').replace(/[+-]?#/g, '#').replace(/[^a-z0-9#% ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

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
    if (mod.type === 'enchant' && /^Allocates\s+/i.test(line)) {
      add('anoint:' + lower(line), line, 1, mod);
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
    // On armour and foci the flat amount is local and already part of the item's own Energy Shield.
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
  // Shield skills may be implicit without a number. Separate them; never
  // interpret a Parry shield as providing Raise Shield or vice versa.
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
    // Effective multiplier of the identified increased/more modifiers only.
    // Skill level is an independent economic feature, not invented DPS.
    const multiplier = ((1 + increased / 100) * more - 1) * 100;
    add('spellPower', 'Spell damage multiplier', round(multiplier, 2));
    features.get('spellPower').mods = [...(features.get('increasedSpell')?.mods || []), ...(features.get('moreSpell')?.mods || [])];
    features.delete('increasedSpell');
    features.delete('moreSpell');
    if (features.has('gemLevels')) features.get('gemLevels').weight += 2;
  }
  return [...features.values()].map(feature => ({ ...feature, value: round(feature.value) }));
}

const PSEUDO_TEMPLATES = {
  elementalRes: ['+#% total Elemental Resistance'], life: ['+# total maximum Life'],
  chaosRes: ['+#% total to Chaos Resistance', '+#% total Chaos Resistance'], movementSpeed: ['#% increased Movement Speed'],
};
function livePseudo(feature, index) {
  for (const template of PSEUDO_TEMPLATES[feature.key] || []) {
    const entries = index instanceof Map ? index.get(keyOfTemplate(template)) : index?.[keyOfTemplate(template)];
    const hit = (Array.isArray(entries) ? entries : [entries]).find(entry => entry?.type === 'pseudo' && typeof entry.id === 'string');
    if (hit) return hit.id;
  }
  return null;
}

/** Any buyer can socket the same rune, so what it adds is no part of what makes two items comparable. */
function withoutRunes(item) {
  return { ...item, mods: listMods(item).filter(mod => lower(mod?.type) !== 'rune' && !mod?.rune) };
}

function buildAutoPriceQuery(item, { category, currencyRates, resolvedStatIds, weightSupported = false } = {}) {
  const rarity = lower(item?.rarity);
  if (!isAutoPriceEligible(item)) return null;
  // Trade filters the listed item. Quality and rune projections belong to valuation only.
  const listed = actualStats(item);
  const features = extractEconomicFeatures(withoutRunes(item), { currencyRates });
  const typeFilters = { rarity: { option: rarity } };
  if (typeof category === 'string' && /^[a-z0-9_.-]{1,80}$/i.test(category)) typeFilters.category = { option: category };
  const ilvl = finite(item.itemLevel);
  if (ilvl !== null && ilvl > 0) typeFilters.ilvl = { min: rarity === 'rare' ? Math.max(1, ilvl - 5) : ilvl };
  if (rarity !== 'rare' && positive(item.quality)) typeFilters.quality = { min: item.quality };

  const equipment = {};
  if (rarity === 'rare') {
    const slot = slotOf(item);
    for (const [prop, key] of [['pdps', 'pdps'], ['edps', 'edps'], ['armour', 'ar'], ['evasion', 'ev'], ['energyShield', 'es'], ['spirit', 'spirit'], ['block', 'block']]) {
      const value = listed[prop];
      if (positive(value) && (slot !== 'caster' || !['pdps', 'edps'].includes(prop))) equipment[key] = { min: round(value * 0.88, 1) };
    }
    // Trade has no filter for chaos damage alone, but the total contains it.
    if (slot === 'weapon' && (positive(listed.cdps) || (!equipment.pdps && !equipment.edps)) && positive(listed.dps)) equipment.dps = { min: round(listed.dps * 0.88, 1) };
    if (positive(item.runeSockets)) equipment.rune_sockets = { min: item.runeSockets };
  }
  const misc = {};
  for (const [field, key] of [['corrupted', 'corrupted'], ['mirrored', 'mirrored'], ['sanctified', 'sanctified'], ['desecrated', 'desecrated'], ['fractured', 'fractured_item'], ['crafted', 'crafted']]) {
    if (item[field] === true) misc[key] = { option: 'true' };
    // Listings in another state are not compared, so they must not take up the few places of the search result.
    else if (field !== 'crafted' && item[field] === false) misc[key] = { option: 'false' };
  }
  if (item.corrupted) misc.twice_corrupted = { option: String(Boolean(item.twiceCorrupted)) };
  const resolved = new Map();
  const anointments = features.filter((feature) => feature.key.startsWith('anoint:'))
    .flatMap((feature) => feature.mods.map(({ mod }) => mod))
    .filter((mod) => mod.tradeStatId)
    .map((mod) => ({ id: mod.tradeStatId }));
  const priority = features.filter((feature) => !feature.key.startsWith('anoint:')).sort((a, b) => b.weight - a.weight).slice(0, 12);
  for (const feature of priority) {
    const pseudo = livePseudo(feature, resolvedStatIds);
    const candidates = pseudo ? [{ id: pseudo, value: feature.value, share: 1 }] :
      feature.mods.filter(entry => typeof entry.mod?.tradeStatId === 'string' && positive(entry.value))
        .map(entry => ({ id: entry.mod.tradeStatId, negated: entry.mod.tradeStatNegated, value: entry.value / entry.statFactor, share: entry.value / feature.value }));
    // Advanced copies expose separate affixes for the same Trade stat.
    const rolls = new Map();
    for (const candidate of candidates) {
      const total = rolls.get(candidate.id);
      if (total) {
        total.value += candidate.value;
        total.share += candidate.share;
      } else rolls.set(candidate.id, candidate);
    }
    for (const candidate of rolls.values()) {
      if (!/^[a-z0-9_.-]{1,100}$/i.test(candidate.id) || resolved.has(candidate.id) || !positive(candidate.value)) continue;
      const weight = Math.max(0.001, round(feature.weight * candidate.share / candidate.value, 4));
      resolved.set(candidate.id, { id: candidate.id, value: candidate.negated ? -candidate.value : candidate.value, weight: candidate.negated ? -weight : weight });
    }
  }
  const entries = [...resolved.values()].slice(0, 14);
  const stats = rarity === 'normal' ? [{ type: 'and', filters: [] }] : weightSupported && entries.length
    ? [{ type: 'weight', value: { min: round(entries.reduce((sum, entry) => sum + entry.value * entry.weight, 0) * 0.9, 2) },
      filters: entries.map(entry => ({ id: entry.id, value: { weight: entry.weight } })) }]
    : [{ type: 'and', filters: entries.slice(0, 4).map(entry => ({ id: entry.id, value: { [entry.value < 0 ? 'max' : 'min']: round(entry.value * 0.82, 2) } })) }];
  if (anointments.length) {
    if (stats[0].type !== 'and') stats.unshift({ type: 'and', filters: [] });
    stats[0].filters.unshift(...anointments);
  }
  return {
    query: {
      status: { option: 'securable' },
      ...(boundedText(item.baseType) ? { type: boundedText(item.baseType) } : {}),
      stats,
      filters: {
        type_filters: { filters: typeFilters },
        ...(Object.keys(equipment).length ? { equipment_filters: { filters: equipment } } : {}),
        ...(Object.keys(misc).length ? { misc_filters: { filters: misc } } : {}),
        trade_filters: { filters: { collapse: { option: 'true' } } },
      },
    },
    sort: { price: 'asc' },
  };
}

// Derive the disclosure from the query that supplied the displayed listings.
// A feature used for comparison or scoring is not necessarily a Trade filter.
function describePriceSearch(item, query, index, primaryTotal) {
  const filters = query.stats.flatMap((group) => group.filters);
  const equipment = query.filters.equipment_filters?.filters || {};
  const labels = { pdps: 'Physical DPS', edps: 'Elemental DPS', dps: 'Total DPS', ar: 'Armour', ev: 'Evasion',
    es: 'Energy Shield', spirit: 'Spirit', block: 'Block chance', rune_sockets: 'Rune sockets' };
  const includedCriteria = [];
  for (const [key, value] of Object.entries(equipment)) {
    if (value.min > 0) includedCriteria.push(labels[key] + ' ≥ ' + value.min);
  }
  const covered = new Set();
  for (const feature of extractEconomicFeatures(withoutRunes(item), { prospective: false })) {
    const pseudo = livePseudo(feature, index);
    for (const { mod } of feature.mods) {
      const match = filters.find(({ id }) => id === pseudo || id === mod.tradeStatId);
      if (!match) continue;
      covered.add(mod);
      const { min, max } = match.value || {};
      const combined = feature.mods.filter(entry => match.id === pseudo || entry.mod.tradeStatId === match.id).length > 1;
      const title = combined ? feature.label + ' (combined)' : match.id === pseudo ? feature.label : textOf(mod);
      includedCriteria.push(title + (min != null ? ' (minimum ' + min + ')' : max != null ? ' (maximum ' + max + ')' : ''));
    }
  }
  function inEquipment(line) {
    if (/^(?:Adds .+|[\d.]+% increased) Physical Damage$/i.test(line)) return equipment.pdps || equipment.dps;
    if (/^Adds .+ (?:Fire|Cold|Lightning) Damage$/i.test(line)) return equipment.edps || equipment.dps;
    if (/^Adds .+ Chaos Damage$/i.test(line)) return equipment.dps;
    if (/^[\d.]+% increased Attack Speed$/i.test(line)) return equipment.pdps || equipment.edps || equipment.dps;
    if (!/^(?:\+?\d+ to|\d+% increased) (?:maximum )?(?:armour|evasion|energy shield|spirit|block)/i.test(line)) return false;
    return (/armour/i.test(line) && equipment.ar) || (/evasion/i.test(line) && equipment.ev)
      || (/energy shield/i.test(line) && equipment.es) || (/spirit/i.test(line) && equipment.spirit) || (/block/i.test(line) && equipment.block);
  }
  const mods = listMods(withoutRunes(item)).filter((mod) => (item.corrupted || mod.type !== 'implicit') && textOf(mod));
  const excludedModifiers = mods.filter((mod) => !covered.has(mod) && !inEquipment(textOf(mod))).map(textOf);
  const baseOnlyFallback = mods.length > 0 && !includedCriteria.length;
  const noExactModMatches = baseOnlyFallback || excludedModifiers.some((line) => /^Allocates\s+/i.test(line))
    || (primaryTotal === 0 && (mods.length > 0 || includedCriteria.length > 0));
  if (query.type) includedCriteria.unshift(query.type);
  const ilvl = query.filters.type_filters?.filters?.ilvl?.min;
  if (ilvl) includedCriteria.push('Item level ≥ ' + ilvl);
  return { includedCriteria: [...new Set(includedCriteria)], excludedModifiers, baseOnlyFallback, noExactModMatches };
}

function buildFallbackAutoPriceQuery(primary, { totalFound } = {}) {
  if (!primary?.query || !Number.isFinite(totalFound) || totalFound >= 5 || totalFound < 0) return null;
  const fallback = JSON.parse(JSON.stringify(primary));
  if (totalFound > 0) {
    fallback.query.status.option = 'onlineleague';
    return fallback;
  }
  // Spend the one remaining probe on both a broader roll range and other anointments.
  for (const group of fallback.query.stats) {
    group.filters = group.filters.filter(filter => !/^enchant\.stat_2954116742\|/.test(filter.id));
  }
  // Keep actual rarity and modification states. Relax numeric comparison
  // thresholds (and broaden strict rare base lock to one equipment class like
  // accessory.ring when available) so exactly one follow-up probe can locate
  // live comparables. Jewel bases stay exact: each has its own modifier pool.
  for (const group of fallback.query.stats || []) {
    if (group.type === 'weight' && positive(group.value?.min)) group.value.min = round(group.value.min * 0.85);
    if (group.type === 'and' || group.type === 'count') for (const filter of group.filters || []) {
      if (positive(filter.value?.min)) filter.value.min = round(filter.value.min * 0.82);
      if (filter.value?.max < 0) filter.value.max = round(filter.value.max * 0.82);
    }
  }
  for (const filter of Object.values(fallback.query.filters?.equipment_filters?.filters || {})) {
    if (positive(filter.min)) filter.min = round(filter.min * 0.85, 1);
  }
  if (fallback.query.filters?.type_filters?.filters?.rarity?.option === 'rare' &&
      fallback.query.type && fallback.query.filters?.type_filters?.filters?.category?.option?.includes('.')) {
    delete fallback.query.type;
  }
  return JSON.stringify(fallback) === JSON.stringify(primary) ? null : fallback;
}

// Compact ordinary item-domain exact-name/side/family requirements verified
// against local PoB2 Data/ModItem.lua and MIT repoe-fork/poe2 1.0.0.5.3
// static mods.json (github.com/repoe-fork/poe2). No tier-to-item-level inference.
const MOD_LEVEL_EVIDENCE = [
  [/^\+?\d+ to maximum Life$/i, 'prefix', { Stout: 33, Fecund: 65, Vigorous: 70, Rapturous: 75, Prime: 80 }],
  [/^\+?\d+% to Fire Resistance$/i, 'suffix', { 'of the Volcano': 60, 'of Magma': 71, 'of Tzteosh': 82 }],
  [/^\+?\d+% to Cold Resistance$/i, 'suffix', { 'of the Polar Bear': 60, 'of the Ice': 71, 'of Haast': 82 }],
  [/^\+?\d+% to Lightning Resistance$/i, 'suffix', { 'of the Maelstrom': 60, 'of the Lightning': 71, 'of Ephij': 82 }],
  [/^\+?\d+% to Chaos Resistance$/i, 'suffix', { 'of Exile': 68, 'of Bameth': 81 }],
  [/Physical Thorns damage$/i, 'prefix', { Thorny: 1, Spiny: 10, Barbed: 19, Pointed: 38, Spiked: 48, Edged: 63, Jagged: 74 }],
  [/Light Radius|Accuracy Rating/i, 'suffix', { 'of Shining': 8, 'of Light': 15, 'of Radiance': 30 }],
];
function modRequiredLevel(mod, group) {
  const explicit = finite(mod?.modIlvlHint);
  if (Number.isInteger(explicit) && explicit > 0 && explicit <= 100) return explicit;
  const side = lower(mod?.affixKind || mod?.affix);
  const name = boundedText(mod?.modName || mod?.affixName);
  if (group.lines.some(line => line.fractured || line.desecrated || line.sanctified || line.crafted)) return null;
  for (const [pattern, kind, values] of MOD_LEVEL_EVIDENCE) {
    if (side !== kind || !pattern.test(textOf(mod)) || !Object.hasOwn(values, name)) continue;
    // Same names may occur on unrelated hybrid/max-resistance variants.
    // Only exact single-line ordinary families or the verified two-line
    // Light Radius + Accuracy hybrid may use this compact evidence.
    if (group.lines.length === 1 && !/Light Radius|Accuracy Rating/i.test(textOf(mod))) return values[name];
    if (group.lines.length === 2 && /Light Radius|Accuracy Rating/i.test(textOf(mod)) &&
        group.lines.some(line => /^\+?\d+ to Accuracy Rating$/i.test(textOf(line))) &&
        group.lines.some(line => /^\d+% increased Light Radius$/i.test(textOf(line))) &&
        group.lines.every(line => boundedText(line.modName || line.affixName) === name)) return values[name];
  }
  return null;
}
function explicitGroups(item) {
  const groups = new Map();
  for (const [index, mod] of listMods(item).entries()) {
    if (['implicit', 'enchant', 'rune'].includes(lower(mod.type)) || mod.rune) continue;
    if (!['explicit', 'fractured', 'desecrated', 'crafted'].includes(lower(mod.type))) continue;
    const side = lower(mod.affixKind || mod.affix);
    const groupKey = mod.craftGroup != null ? 'header-' + mod.craftGroup : 'line-' + index;
    const group = groups.get(groupKey) || { lines: [], side, verifiedSide: ['prefix', 'suffix'].includes(side) };
    group.lines.push(mod);
    groups.set(groupKey, group);
  }
  return [...groups.values()];
}
function fracturedLines(item) {
  return new Set((Array.isArray(item?.fracturedMods) ? item.fracturedMods : []).slice(0, MAX_MODS)
    .map(line => lower(typeof line === 'string' ? textOf({ text: line }) : textOf(line))).filter(Boolean));
}
function verifiedFractureMods(item) {
  const reported = fracturedLines(item);
  return listMods(item).filter(mod => (mod.fractured === true || mod.type === 'fractured') && reported.has(lower(textOf(mod))));
}
function strongMod(mod, slot) {
  const line = textOf(mod);
  if (FILLER.test(line) || ((slot === 'caster' || slot === 'focus') && /Accuracy Rating/i.test(line))) return false;
  const valuable = /maximum Life|Resistances?|Armour|Evasion|Energy Shield|Spirit|Movement Speed|Spell Damage|Physical Damage|Elemental Damage|Level of .+Skills?|Attack Speed|Cast Speed|Critical .*(?:Chance|Bonus)|Rarity of Items/i.test(line);
  if (!valuable) return false;
  if (Number.isInteger(mod.tier) && mod.tier >= 1 && mod.tier <= 2) return true;
  const value = Number(line.match(/[+-]?\d+(?:\.\d+)?/)?.[0]);
  if (/to Level of .*Skills?/i.test(line)) return value >= 1;
  if (/maximum Life/i.test(line)) return value >= 60;
  if (/Resistance|Movement Speed|Spell Damage|Physical Damage|Elemental Damage/i.test(line)) return value >= 25;
  if (/Attack Speed|Cast Speed/i.test(line)) return value >= 12;
  if (/Critical .*(?:Chance|Bonus)|Rarity of Items|Spirit/i.test(line)) return value >= 20;
  return slot !== 'weapon' && value >= 60;
}

function detectCraftingChassis(item, { comparables = [] } = {}) {
  const rarity = lower(item?.rarity), slot = slotOf(item);
  const ilvl = finite(item?.itemLevel) || 0;
  const alerts = [];
  if (!slot || item?.corrupted || item?.mirrored || item?.sanctified || item?.unmodifiable) return alerts;
  if (['normal', 'magic'].includes(rarity) && ilvl >= 65 && !item.fractured && !item.desecrated) {
    alerts.push({ kind: 'clean-base', title: 'High item-level crafting base',
      detail: `Item level ${ilvl}; compare like-for-like ${rarity} bases before pricing as a crafted Rare.` });
    return alerts;
  }
  if (rarity !== 'rare') return alerts;
  const verified = verifiedFractureMods(item).filter(mod => [1, 2].includes(mod.tier) && strongMod(mod, slot));
  for (const mod of verified.slice(0, 2)) {
    const exact = lower(textOf(mod));
    const count = comparables.filter(comp => fracturedLines(comp?.item).has(exact)).length;
    alerts.push({ kind: 'fractured-core', title: 'Verified high-tier fractured core',
      detail: `${textOf(mod)} (Tier ${mod.tier}); ${count} comparable listing(s) explicitly match this exact fractured roll.` });
  }
  const groups = explicitGroups(item);
  const strong = groups.filter(group => group.lines.some(mod => strongMod(mod, slot)));
  const removable = groups.filter(group => !group.lines.some(mod => mod.fractured || mod.type === 'fractured'));
  const allLevels = removable.map(group => {
    const levels = [...new Set(group.lines.map(mod => modRequiredLevel(mod, group)))];
    return { group, level: levels.length === 1 ? levels[0] : null };
  });
  // Require complete advanced-side grouping so a multiline affix cannot fake
  // the five/six-mod count or a uniquely lowest requirement.
  const exactGroups = groups.every(group => group.verifiedSide && group.lines.every(mod => mod.craftGroup != null));
  if (ilvl >= 65 && exactGroups && (!item.fractured || verifiedFractureMods(item).length > 0) &&
      groups.length >= 5 && groups.length <= 6 && strong.length >= 4 &&
      allLevels.length && allLevels.every(entry => entry.level !== null)) {
    const minimum = Math.min(...allLevels.map(entry => entry.level));
    const tied = allLevels.filter(entry => entry.level === minimum);
    if (tied.length === 1 && tied[0].group.lines.every(mod => FILLER.test(textOf(mod)) || ((slot === 'caster' || slot === 'focus') && /Accuracy Rating/i.test(textOf(mod)))) &&
        !tied[0].group.lines.some(mod => strongMod(mod, slot))) {
      alerts.push({ kind: 'whittling', title: 'Verified Omen of Whittling target',
        detail: `${tied[0].group.lines.map(textOf).join(' / ')} uniquely has required modifier level ${minimum}. Removal targets that lowest requirement; the replacement is random.` });
    }
  }
  if (ilvl >= 65 && exactGroups && !item.fractured && !fracturedLines(item).size && !item.desecrated &&
      strong.length >= 4 && strong.length <= 5 && groups.length >= 4 && groups.length <= 6) {
    // Rare jewels hold two prefixes and two suffixes, other rare items three of each.
    const open = groups.length < (slot === 'jewel' ? 4 : 6);
    const junk = groups.some(group => group.lines.every(mod => FILLER.test(textOf(mod)) || ((slot === 'caster' || slot === 'focus') && /Accuracy Rating/i.test(textOf(mod)))));
    if (open) alerts.push({ kind: 'open-slot', title: 'Open affix crafting chassis',
      detail: `Item level ${ilvl}, ${strong.length} economically relevant strong affixes; an open ordinary affix slot may add value.` });
    if (junk) alerts.push({ kind: 'forgemark-bloodvial', title: 'Potential Forgemark / Bloodvial chassis',
      detail: `Item level ${ilvl}; strong core and a low-value affix. Verify class, suffix and one-time reforge constraints before spending; the replacement and outcome are not guaranteed.` });
  }
  return alerts;
}

function safeTradeUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && url.hostname === 'www.pathofexile.com' && !url.port && !url.username && !url.password &&
        /^\/trade2\/search\/poe2\/[^/]+\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname)) return url.href;
  } catch { /* omit unverified URL */ }
  return '';
}
function ageWeight(indexed, nowMs) {
  const seen = Date.parse(indexed || '');
  if (!Number.isFinite(seen) || seen > nowMs + 60_000) return { weight: 0.68, label: 'Age unknown' };
  const hours = Math.max(0, (nowMs - seen) / 3_600_000);
  const weight = hours < 6 ? 1 : hours < 24 ? 0.92 : hours < 72 ? 0.82 : 0.68;
  return { weight, label: hours < 1 ? Math.floor(hours * 60) + 'm ago' : hours < 24 ? Math.floor(hours) + 'h ago' : Math.floor(hours / 24) + 'd ago' };
}
function weightedQuantile(sorted, q) {
  const total = sorted.reduce((sum, row) => sum + row.weight, 0);
  let weight = 0;
  for (const row of sorted) {
    weight += row.weight;
    if (weight >= total * q) return row.adjusted;
  }
  return sorted.at(-1)?.adjusted ?? null;
}
function displayBand(value, conversion) {
  if (value === null) return 'Unavailable';
  if (conversion && value >= conversion) return roundPrice(value / conversion) + ' Div';
  return roundPrice(value) + ' Ex';
}
function sameRarityAndState(target, candidate) {
  return candidate && lower(candidate.rarity) === lower(target.rarity) &&
    ['corrupted', 'mirrored', 'sanctified', 'fractured', 'desecrated'].every(key =>
      typeof target[key] !== 'boolean' || typeof candidate[key] !== 'boolean' || target[key] === candidate[key]);
}
// Searches without a base restriction return other bases of the same class. Such a listing only says something about
// the price of a rare item when it has all of the item's most valuable properties at a similar strength. The relaxed
// search asks for about two thirds of each value, so 0.6 leaves room for rounding.
function comparableAcrossBases(target, features, candidate) {
  const core = features.filter(feature => !feature.key.startsWith('anoint:')).sort((a, b) => b.weight - a.weight).slice(0, 4);
  if (lower(target.rarity) !== 'rare' || slotOf(target) === 'jewel' || !core.length) return false;
  const actual = new Map(extractEconomicFeatures(withoutRunes(candidate), { prospective: false }).map(feature => [feature.key, feature.value]));
  return core.every(feature => (actual.get(feature.key) || 0) >= feature.value * 0.6);
}
// Features that add up different modifiers: levels of Spell Skills are no substitute for levels of Projectile Skills.
const COLLECTIVE_FEATURES = ['gemLevels', 'critChance', 'critBonus', 'jewelDamage'];
/** What a buyer pays for: the known features and every other modifier that is not minor. Include corrupted implicits, but leave out ordinary base implicits and runes. */
function pricedProperties(item) {
  const slot = slotOf(item);
  const own = withoutRunes(item);
  if (!item.corrupted) own.mods = own.mods.filter(mod => lower(mod?.type) !== 'implicit');
  const features = extractEconomicFeatures(own, { prospective: false }).filter(feature => !COLLECTIVE_FEATURES.includes(feature.key));
  const properties = new Map(features.map(feature => [feature.key, { label: feature.label, value: feature.value }]));
  const counted = new Set(features.flatMap(feature => feature.mods.map(entry => entry.mod)));
  // Local modifiers show in the damage or defences of the item itself.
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

/** The valuable properties that more than a quarter of the compared items lack or have much weaker. */
function propertiesMissingIn(rows, item) {
  const compared = rows.map(row => pricedProperties(row.listing.item));
  return [...pricedProperties(item)]
    .filter(([key, own]) => compared.filter(other => !((other.get(key)?.value || 0) >= own.value * 0.75)).length > rows.length / 4)
    .map(([, own]) => own.label);
}

function listingDeltas(features, comparedItem) {
  const actual = new Map(extractEconomicFeatures(comparedItem, { prospective: false }).map(feature => [feature.key, feature]));
  return features.map(feature => {
    const current = actual.get(feature.key);
    if (!current) return null;
    const difference = round(current.value - feature.value, 1);
    return Math.abs(difference) < Math.max(1, feature.value * 0.05) ? null
      : { value: Math.abs(difference / feature.value), label: (difference > 0 ? '▲ +' : '▼ ') + difference + ' ' + feature.label };
  }).filter(Boolean).sort((a, b) => b.value - a.value).slice(0, 4).map(entry => entry.label);
}

function debiasAndPriceComparables(item, listings = [], { currencyRates, uniquePrices, queryMeta = {}, nowMs = Date.now() } = {}) {
  const projected = normalizeProspectiveItem(item, { currencyRates });
  const features = extractEconomicFeatures(item, { currencyRates, prospective: false });
  const ownFeatures = extractEconomicFeatures(withoutRunes(item), { currencyRates, prospective: false });
  const exactFractures = verifiedFractureMods(item).map(mod => lower(textOf(mod)));
  const conversion = divineRate(currencyRates);
  const rows = [];
  let unknownRates = 0, unmatchedFinish = 0, partialFinish = 0, costlyFinish = 0;
  for (const listing of Array.isArray(listings) ? listings.slice(0, MAX_LISTINGS) : []) {
    if (!listing || !sameRarityAndState(item, listing.item) || typeof listing.id !== 'string' || !listing.id) continue;
    if (!queryMeta.usedOnlineFallback && listing.isInstantBuyout !== true) continue;
    const otherBase = Boolean(item.baseType) && lower(listing.item.baseType) !== lower(item.baseType);
    if (otherBase && !comparableAcrossBases(item, ownFeatures, listing.item)) continue;
    const amount = finite(listing.amount);
    const priceEx = priceInEx(amount, listing.currency, currencyRates);
    if (priceEx === null || !Number.isFinite(priceEx)) { unknownRates++; continue; }
    const cmp = listing.item;
    const comparableQuality = finite(cmp.quality);
    const qualityFinished = projected.qualityGain === 0 || comparableQuality >= projected.quality;
    const runesFinished = projected.runesAdded === 0 ||
      (cmp.runeSocketOccupancyKnown !== false && finite(cmp.filledRuneSockets) >= projected.prospectiveFilledRuneSockets);
    let adjusted = priceEx;
    if (projected.upgrades.length && qualityFinished && runesFinished) {
      if (projected.upgradeCostEx === null) { unmatchedFinish++; continue; }
      // Nobody pays more for finishing an item than it adds, so the materials never take more than half of a price.
      const deduction = Math.min(projected.upgradeCostEx, priceEx / 2);
      if (deduction < projected.upgradeCostEx) costlyFinish++;
      adjusted = priceEx - deduction;
    } else if (projected.upgrades.length) {
      // Unfinished listings can anchor a current price without a deduction
      // only when neither projected improvement is already present.
      const partialQuality = projected.qualityGain > 0 && comparableQuality > projected.actualQuality;
      const partialRunes = projected.runesAdded > 0 && finite(cmp.filledRuneSockets) > finite(item.filledRuneSockets);
      if ((projected.qualityGain && comparableQuality === null && !projected.qualityAssumedZero) ||
          (projected.runesAdded && (cmp.runeSocketOccupancyKnown === false || finite(cmp.filledRuneSockets) === null))) { unmatchedFinish++; continue; }
      if (partialQuality || partialRunes) { partialFinish++; continue; }
    }
    const age = ageWeight(listing.indexed, nowMs);
    const account = boundedText(listing.accountName || listing.account, 150);
    rows.push({ listing, amount, priceEx, adjusted, otherBase, weight: age.weight * (otherBase ? 0.5 : 1), ageLabel: age.label, account,
      fracturedMatch: exactFractures.length > 0 && exactFractures.every(line => fracturedLines(cmp).has(line)) });
  }
  // Each account may influence the market sample only once. Missing seller
  // identifiers share one bucket rather than manufacturing independent bids.
  const sellers = new Map();
  const valuationRows = exactFractures.length ? rows.filter(row => row.fracturedMatch) : rows;
  for (const row of valuationRows.sort((a, b) => a.adjusted - b.adjusted)) {
    const account = lower(row.account) || 'unknown-account';
    if (!sellers.has(account)) sellers.set(account, row);
  }
  const unique = [...sellers.values()];
  const median = unique[Math.floor(unique.length / 2)]?.adjusted;
  const trimmed = unique.length >= 5 && median > 0
    ? unique.filter(row => row.adjusted >= median / 4 && row.adjusted <= median * 4) : unique;
  const effective = trimmed.length ? round(trimmed.reduce((sum, row) => sum + row.weight, 0) ** 2 /
    trimmed.reduce((sum, row) => sum + row.weight ** 2, 0), 2) : 0;
  const fair = weightedQuantile(trimmed, 0.5);
  const fast = trimmed.length ? roundPrice(weightedQuantile(trimmed, 0.25) * 0.9) : null;
  const patient = weightedQuantile(trimmed, 0.75);
  const band = {
    fastSellEx: fast, fairMarketEx: fair === null ? null : roundPrice(fair), patientAskEx: patient === null ? null : roundPrice(patient),
    displayFast: displayBand(fast, conversion), displayFair: displayBand(fair, conversion), displayPatient: displayBand(patient, conversion),
    currencyUnit: fair === null ? 'unknown' : conversion && fair >= conversion ? 'divine' : 'exalted',
    fastSellDiv: conversion && fast !== null ? roundPrice(fast / conversion, 3) : null,
    fairMarketDiv: conversion && fair !== null ? roundPrice(fair / conversion, 3) : null,
    patientAskDiv: conversion && patient !== null ? roundPrice(patient / conversion, 3) : null,
  };
  let level = 'green';
  const reasons = [];
  if (trimmed.length < 2) { level = 'red'; reasons.push('Insufficient distinct priced comparable listings'); }
  else if (effective < 4.5 || trimmed.length < 5) { level = 'amber'; reasons.push('Thin comparable sample'); }
  if (queryMeta.usedOnlineFallback) {
    if (level === 'green') level = 'amber';
    reasons.push('Online-league whisper listings may not be executable at the asking price');
  }
  if (queryMeta.usedRelaxedFallback || queryMeta.usedCoreFallback) {
    if (level === 'green') level = 'amber';
    reasons.push(queryMeta.usedRelaxedFallback ? 'Few close matches were listed, so weaker rolls were compared and this item may be worth more'
      : 'Only core trade filters could be resolved');
  }
  if (trimmed.some(row => row.otherBase)) {
    if (level === 'green') level = 'amber';
    reasons.push('Includes other base types with similar key stats');
  }
  if (projected.uncertainProjection || projected.qualityAssumedZero || projected.upgrades.some(upgrade => upgrade.estimatedQuantity)) {
    if (level === 'green') level = 'amber';
    reasons.push('Some quality, rune or item stat changes are estimates');
  }
  if (unknownRates || partialFinish || unmatchedFinish || trimmed.some(row => !row.account || row.ageLabel === 'Age unknown')) {
    if (level === 'green') level = 'amber';
    if (unknownRates) reasons.push('Some listing currencies lacked verified conversion');
    if (partialFinish) reasons.push('Some listings were excluded because their quality or runes were only partially upgraded');
    if (unmatchedFinish) reasons.push('Some listings were excluded because their upgrades or material costs were unknown');
    if (trimmed.some(row => !row.account || row.ageLabel === 'Age unknown')) reasons.push('Some seller or age metadata was unavailable');
  }
  if (costlyFinish) {
    if (level === 'green') level = 'amber';
    reasons.push('Bringing this item to the quality and runes of the compared items costs much of what they sell for, so the price is a rough estimate');
  }
  const missing = trimmed.length ? propertiesMissingIn(trimmed, item) : [];
  if (missing.length) {
    if (level === 'green') level = 'amber';
    const more = missing.length > 3 ? ` and ${missing.length - 3} more` : '';
    reasons.push(`Many compared items lack or have less of: ${missing.slice(0, 3).join(', ')}${more}. This item may be worth more`);
  }
  if (exactFractures.length && !trimmed.some(row => row.fracturedMatch)) {
    if (level === 'green') level = 'amber';
    reasons.push('No comparable verified the same exact fractured roll');
  }
  const disclosure = queryMeta.disclosure || {};
  if (disclosure.noExactModMatches) level = 'red';
  if (!reasons.length) reasons.push('Distinct, convertible comparable asking prices; age-adjusted estimate');
  const drivers = [...features].sort((a, b) => b.weight - a.weight).slice(0, 3)
    .map(feature => feature.label + ': ' + feature.value);
  if (projected.upgrades.length) drivers.push(projected.upgradeCostLabel + (projected.upgradeCostEx !== null ? ` (${projected.upgradeCostEx} Ex)` : ''));
  drivers.push(`${trimmed.length} distinct seller(s) after deduplication and outlier checks`);
  if (drivers.length < 2) drivers.push('No reliable economic modifiers were identified');
  const comparables = trimmed.slice(0, 5).map(row => ({
    id: row.listing.id, priceDisplay: row.amount + ' ' + boundedText(row.listing.currency, 30), priceEx: roundPrice(row.priceEx),
    currency: boundedText(row.listing.currency, 30), amount: row.amount, account: row.account,
    ageLabel: row.ageLabel, isInstantBuyout: row.listing.isInstantBuyout === true,
    tradeUrl: safeTradeUrl(row.listing.tradeUrl || queryMeta.tradeUrl),
    deltas: [...(row.otherBase ? ['Other base: ' + boundedText(row.listing.item.baseType, 60)] : []), ...listingDeltas(features, row.listing.item)].slice(0, 4),
    fracturedMatch: row.fracturedMatch,
  }));
  let uniqueCeilingWarning;
  if (fair !== null && Array.isArray(uniquePrices)) {
    const measuredCore = features.filter(feature => ['pdps', 'edps', 'cdps', 'spellPower', 'gemLevels', 'armour', 'evasion', 'energyShield', 'block', 'spirit'].includes(feature.key));
    for (const entry of uniquePrices.slice(0, 100)) {
      if (!entry?.item || lower(entry.item.rarity) !== 'unique' || lower(entry.item.itemClass) !== lower(item.itemClass) ||
          !positive(entry.priceEx) || entry.priceEx >= fair || !measuredCore.length) continue;
      const uniqueFeatures = new Map(extractEconomicFeatures(entry.item, { prospective: false }).map(feature => [feature.key, feature.value]));
      if (measuredCore.every(feature => (uniqueFeatures.get(feature.key) || 0) >= feature.value) &&
          measuredCore.some(feature => uniqueFeatures.get(feature.key) > feature.value)) {
        uniqueCeilingWarning = `Cached unique ${boundedText(entry.item.name || entry.item.baseType)} has stronger measured core stats at ${roundPrice(entry.priceEx)} Ex; compare its other tradeoffs.`;
        break;
      }
    }
  }
  return {
    ...disclosure,
    band, divineExaltedRate: conversion,
    confidence: { level, label: { green: 'Good sample', amber: 'Limited confidence', red: 'Insufficient confidence' }[level],
      reason: reasons.join('. '), sampleSize: trimmed.length, effectiveSampleSize: effective },
    drivers: drivers.slice(0, 5), chassisAlerts: detectCraftingChassis(item, { comparables: trimmed.map(row => row.listing) }),
    ...(uniqueCeilingWarning ? { uniqueCeilingWarning } : {}), comparables,
    // How many conversions this price had to do without. With 0 it cannot get any better from other rates.
    missingRates: unknownRates + (conversion === null ? 1 : 0) + (projected.upgradeCostKnown ? 0 : 1),
    queryMeta: {
      unconvertedListings: unknownRates > 0, unmatchedUpgrades: unmatchedFinish + partialFinish > 0,
      statCatalogUnavailable: Boolean(queryMeta.statCatalogUnavailable),
      probesUsed: Math.max(0, Math.min(2, Number(queryMeta.probesUsed) || 0)), usedOnlineFallback: Boolean(queryMeta.usedOnlineFallback),
      usedRelaxedFallback: Boolean(queryMeta.usedRelaxedFallback), usedCoreFallback: Boolean(queryMeta.usedCoreFallback),
      fromCache: Boolean(queryMeta.fromCache), totalFound: Math.max(0, Number(queryMeta.totalFound) || 0),
      tradeUrl: safeTradeUrl(queryMeta.tradeUrl), rateLimitNote: boundedText(queryMeta.rateLimitNote),
    },
  };
}

/** The rates known now, and for a currency that is missing from them the last known one. */
function mergeCurrencyRates(current, earlier) {
  // A complete refresh is authoritative, including a failed or expired quote.
  if (current?.fullSnapshot || current?.exaltedConversionVerified === false) return current;
  if (current?.exaltedConversionVerified !== true) return earlier || current;
  if (earlier?.exaltedConversionVerified !== true) return current;
  const rows = rates => (Array.isArray(rates?.rates) ? rates.rates : []).filter(row => positive(row?.exaltedValue));
  const nameOf = row => lower(row.name) || lower(row.id);
  const known = new Set(rows(current).map(nameOf));
  return {
    ...earlier, ...current,
    divineExaltedRate: positive(current.divineExaltedRate) || positive(earlier.divineExaltedRate),
    rates: [...rows(current), ...rows(earlier).filter(row => !known.has(nameOf(row)))],
    ...(current.map || earlier.map ? { map: { ...earlier.map, ...current.map } } : {}),
  };
}

function autoPriceSignature(item, league) {
  return JSON.stringify([
    boundedText(league, 100), lower(item?.rarity), lower(item?.itemClass), lower(item?.baseType),
    finite(item?.itemLevel), finite(item?.quality), finite(item?.runeSockets), finite(item?.filledRuneSockets),
    Boolean(item?.runeSocketOccupancyKnown), boundedText(item?.sockets, 100), actualStats(item),
    ...['corrupted', 'twiceCorrupted', 'unmodifiable', 'mirrored', 'sanctified', 'desecrated', 'fractured', 'crafted', 'unidentified'].map(key => Boolean(item?.[key])),
    [...fracturedLines(item)].sort(),
    listMods(item).map(mod => [textOf(mod), boundedText(mod?.type, 30), boundedText(mod?.affixKind || mod?.affix, 30),
      finite(mod?.tier), boundedText(mod?.modName, 150), finite(mod?.modIlvlHint),
      finite(mod?.craftGroup), Boolean(mod?.fractured), Boolean(mod?.desecrated), Boolean(mod?.sanctified), Boolean(mod?.crafted), Boolean(mod?.rune)]),
  ]);
}

module.exports = {
  isAutoPriceEligible, normalizeProspectiveItem, extractEconomicFeatures, buildAutoPriceQuery,
  buildFallbackAutoPriceQuery, describePriceSearch, detectCraftingChassis, debiasAndPriceComparables, autoPriceSignature,
  mergeCurrencyRates, priceInEx, sameRarityAndState,
};

'use strict';

// PoB2 0.27.0, Data/Skills/act_int.lua lines 1149-1188 and 22515-22554.
// The two gems level independently. Above level 30 the steps are irregular.
const lessByLevel = [50,50,49,49,48,48,47,47,46,46,45,45,44,44,43,43,42,42,41,41,40,40,39,39,38,38,37,37,36,36,36,35,35,35,35,34,34,34,34,33];
const slowByLevel = [40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55,56,57,58,59,60,61,62,63,64,65,66,67,68,69,69,70,70,71,71,72,72,73,73,74];
const round = value => Math.round(value * 10000) / 10000;

function blasphemy({ blasphemyLevel, curseLevel, curseIncrease, slowIncrease, auraIncrease = 0, auraApplies = false }) {
  const less = lessByLevel[blasphemyLevel - 1];
  const baseSlow = slowByLevel[curseLevel - 1];
  const additive = 1 + (curseIncrease + slowIncrease + (auraApplies ? auraIncrease : 0)) / 100;
  const multiplier = additive * (1 - less / 100);
  return { baseSlow, less, additive: round(additive), multiplier: round(multiplier), slowPercent: round(baseSlow * multiplier),
    note: 'Before target adjustments. Check the exact jewel text. Old generic Aura Effect has zero roll weight.' };
}

function siegePrefixes({ commonIncrease = 0, pulse = false } = {}) {
  const conversion = pulse ? 1 : 0.6;
  const base = (24 + 114) / 2;
  const physical = (base + 57.25) * 2.745;
  const elemental = base * conversion + 157.5;
  const remaining = base * (1 - conversion);
  const common = 1 + commonIncrease / 100;
  const flatPhysicalAndLocalPhys = physical * common;
  const flatLightningAndElemental = remaining * common + elemental * (common + 1.295);
  const flip = 100 * (elemental * 1.295 / (physical - remaining - elemental) - 1);
  return { conversionPercent: conversion * 100, flatPhysicalAndLocalPhys: round(flatPhysicalAndLocalPhys),
    flatLightningAndElemental: round(flatLightningAndElemental), flipAtCommonIncrease: round(flip),
    note: 'T1 midpoints on a zero-quality Siege. Physical wins above the crossover. Shock must come from elsewhere.' };
}

function meleeSuffix({ slot, ilvl, rarity, freeSuffixes, currency }) {
  const levels = slot === 'gloves' ? [5, 41] : slot === 'amulet' ? [5, 41, 75] : [];
  const tiers = levels.flatMap((level, i) => ilvl >= level ? [{ bonus: i + 1, level }] : []);
  const transmute = currency === 'perfect_transmutation';
  const step = transmute ? 'Normal to Magic with one modifier' : 'Magic with a free suffix';
  const result = { tiers, step, minimumModifierLevel: 70 };
  if (rarity !== (transmute ? 'normal' : 'magic') || !freeSuffixes || !tiers.length) return { ...result, status: 'ineligible' };
  if (ilvl < 70) return { ...result, status: 'check_base', note: 'The modifier floor alone cannot prove base eligibility. Check the currency preview.' };
  const allowed = tiers.filter(t => t.level >= 70);
  return allowed.length ? { ...result, status: 'meets_floor', allowed }
    : { ...result, status: 'conditional', ifWholeTypeException: tiers.at(-1),
      note: 'Check the expanded keyword and test on expendable eligible 70+ gloves. The reported whole-type exception is unverified.' };
}

function whittling({ modifiers, intended, preview }) {
  const removable = modifiers.filter(mod => mod.state === 'removable');
  const minimum = Math.min(...removable.map(mod => mod.level ?? Infinity));
  const uncertain = modifiers.some(mod => mod.state === 'unfinished' || (mod.state === 'removable' && !mod.level));
  const lowest = uncertain ? null : removable.filter(mod => mod.level === minimum).map(mod => mod.name);
  const stop = !preview || preview !== intended || !lowest?.includes(intended)
    || modifiers.filter(mod => mod.name === intended).length !== 1;
  return { lowest, stop, note: 'Revealed fractures are locked. Unfinished priority is unknown. Activate Whittling and hover Chaos. Stop on a missing, ambiguous or wrong preview.' };
}

function refund({ displayed, required, removedFlat = 0, lessRemoved = 0, rawBefore }) {
  // Reverse a displayed rounded total only as an estimate. Exact checks require the underlying value.
  const after = Math.round((rawBefore ?? displayed / (1 - lessRemoved / 100)) - removedFlat);
  return { after, deficit: Math.max(0, required - after), estimate: rawBefore == null && lessRemoved > 0,
    note: 'Check each required attribute and any lost gear bonuses. Assumes no other scaling changes.' };
}

const calculators = {
  compare_shards_prefixes: siegePrefixes, blasphemy_slow: blasphemy, check_melee_suffix: meleeSuffix,
  check_whittling: whittling, refund_attribute: refund,
  scale_value: ({ base, increased = 0, more = 0, less = 0, converted = 100 }) => {
    const value = base * (1 + increased / 100) * (1 + more / 100) * (1 - less / 100);
    return { value: round(value), converted: round(value * converted / 100), remaining: round(value * (1 - converted / 100)) };
  },
  battery_gaze: ({ mana, shield, gain, increasedMana = 0, increasedShield = 0 }) => ({
    mana: round((mana + shield) * (1 + increasedMana / 100)),
    shield: round((mana + shield) * gain / 100 * (1 + increasedShield / 100)),
  }),
  flame_breath: ({ physical, fire, gain }) => ({ fire: physical + fire, physical: round((physical + fire) * gain / 100) }),
};

const rules = [
  'Use the formula tools for hypothetical numbers and versioned skill entries for flags. Never ask for a build for these. Only request an import for a character-specific measurement that needs it.',
  'Before recommending Sanctification verify the actual item is Rare. Never suggest its Omen on a unique, including Widowhail.',
  'Before advising a passive refund use refund_attribute on every affected requirement. Show totals, rounding and deficits, and withhold the recommendation if any input or dependent equipment is uncertain.',
  'Before diagnosing personal Amazon crit check get_character_profile passives for Critical Strike (9294), target evasion and actual distance. Ask for missing conditions. Accuracy falls from 2 to 9 metres, reaching 90% less at 9.',
].join('\n');

const { route, needsCharacterMath } = require('../overlay/renderer/ask-routing');

const amazonQuestion = q => /\b(?:amazon|excess (?:attack )?hit)\b/i.test(q) && /\bcrit\w*|\baccuracy\b/i.test(q)
  && /\b(?:my|mine|displayed|mismatch|discrep\w*|from \d+%? to \d+)\b/i.test(q)
  && /\b(?:why|discrep\w*|lower|drops?|differs?|mismatch|doesn['\u2019]t match|not match|shows?|displayed|expected|from \d+%? to \d+)\b/i.test(q);
function evidence(q, kb) {
  const topic = route(q);
  const notes = [];
  const indexed = require('./coach-context').exactLocalPoE2Evidence(q);
  if (indexed) notes.push(indexed);
  if (topic && topic !== 'formula' && topic !== 'skill flags') {
    for (const row of kb?.sections || []) {
      if (row.sourceFile === 'poe2_ask_mechanics.md' && row.heading.includes(topic)) notes.push(row.heading + '\n' + row.body);
    }
  }
  if (topic === 'skill flags') notes.push('Check the installed skill entry and version for the precise variant. Do not infer flags from a character simulation.');
  if (topic === 'Shockburst Shards') notes.push('Projectile examples at 0% and +200% common increased damage', siegePrefixes(), siegePrefixes({ commonIncrease: 200 }));
  if (amazonQuestion(q)) notes.push('Critical Strike adds 25% of excess attack hit chance before crit scaling. Verify the panel quantity and allocated node. Match distance and evasion first.');
  if (/morior|enhanced effectiveness/i.test(q)) notes.push('Morior requires level 65 and 41 of each attribute. Adaptive Capability is gems only. Enhanced Effectiveness gives 20% less Attributes.');
  return notes.length ? '\nPoE 2 1.0 mechanics and current local references\n' + notes.map(note => typeof note === 'string' ? note : JSON.stringify(note)).join('\n') : '';
}

function sanctificationEligible(rarity, name) {
  return rarity === 'rare' && !/\bwidowhail\b/i.test(name);
}

// Apply at the publication boundary too, including summaries and retries.
function guardAnswer(parsed, question, itemText, checks = {}) {
  const q = [question, itemText].filter(Boolean).join('\n');
  const output = [parsed.answer, parsed.summary].join(' ');
  // A provider can still offer a nonexistent tool in prose after it was removed from its schema.
  const offer = /\b(?:i can|i will|i['\u2019]ll|let me|would you like me to|i (?:ran|used|checked)(?: (?:your|the|this)(?: (?:build|character|xml|code))? (?:in|through|with|on))?)\b.{0,65}\b(?:pob2?|path of building(?: 2)?|headless)\b/i;
  const plainOutput = output.replace(/[*_\x60]/g, '');
  const advice = [parsed.answer, parsed.summary].filter(Boolean).join('\n');
  const append = (warning) => {
    const add = value => String(value || '').includes(warning) ? value : [value, warning].filter(Boolean).join('\n\n');
    parsed = { ...parsed, answer: add(parsed.answer), ...(parsed.summary ? { summary: add(parsed.summary) } : {}) };
  };
  if (checks.pobUnavailable && (offer.test(plainOutput) || !parsed.answer?.trim())) {
    // Remove only independently stated false promises (and adjacent upload requests),
    // including Markdown bullets, nested blockquote bullets, headings, TL;DR labels, partial bold, colons, and punctuationless lines.
    const claimPrefix = '(?:[ \\t]*(?:>+[ \\t]*)*(?:(?:#{1,6}|[-*+]|\\d+[.)])[ \\t]+)?)?(?:[*_\\x60]{0,3}TL;?DR:?[*_\\x60]{0,3}[ \\t]+)?';
    const claim = new RegExp(
      `(^|(?<=[.!?][ \\t])|(?<=\\r?\\n))${claimPrefix}(?:[*_\\x60]{1,3})?I[ \\t]+(?:[*_\\x60]{1,3})?(?:ran|used|checked)(?:[ \\t]+(?:your|the|this)(?:[ \\t]+(?:build|character|xml|code))?[ \\t]+(?:in|through|with|on))?[ \\t]+(?:[*_\\x60]{1,3})?(?:PoB2?|Path of Building(?: 2)?)(?:[*_\\x60]{1,3})?(?:(?:[ \\t]+(?:and|which|to|on|for)|[:–—-][ \\t]*)(?:(?:\\.(?=\\d))|[^.!?\\r\\n]){0,180})?(?:[*_\\x60]{1,3}(?:[.!?][*_\\x60]*)?|[.!?](?:[*_\\x60]{1,3})?|(?=\\r?\\n|$))(?:[ \\t]+|$)`,
      'gim',
    );
    const claimed = [parsed.answer, parsed.summary].some(value => typeof value === 'string' && (value.match(claim)?.length || 0) > 0);
    const clean = value => typeof value !== 'string' ? value : value
      .replace(claim, '$1')
      .replace(/(^|(?<=[.!?][ \t])|(?<=\r?\n))(?:[ \t]*(?:>+[ \t]*)*(?:(?:#{1,6}|[-*+]|\d+[.)])[ \t]+)?)?(?:[*_\x60]{1,3})?(?:upload|send|share|paste) (?:me )?(?:your|the) (?:[*_\x60]{1,3})?(?:PoB2? |Path of Building (?:2 )?)?(?:build XML|XML build|build code|XML)(?:[*_\x60]{1,3})?(?:[*_\x60]{1,3}(?:[.!?][*_\x60]*)?|[.!?](?:[*_\x60]{1,3})?|(?=\r?\n|$))[ \t]*/gim, '$1')
      .replace(/(^|(?<=[.!?][ \t])|(?<=\r?\n))(?:[ \t]*(?:>+[ \t]*)*(?:(?:#{1,6}|[-*+]|\d+[.)])[ \t]+)?)?(?:[*_\x60]{1,3})?(?:I can|I will|I['’]ll|Let me|Would you like me to) (?:run|use|open|check) (?:[*_\x60]{1,3})?(?:PoB2?|Path of Building(?: 2)?)(?:[*_\x60]{1,3})?(?: for you)?(?:[*_\x60]{1,3}(?:[.!?][*_\x60]*)?|[.!?](?:[*_\x60]{1,3})?|(?=\r?\n|$))[ \t]*/gim, '$1')
      .replace(/^\s*[*_\x60]{2,}\s*$/gm, '')
      .replace(/^\s*(?:>+[ \t]*)*(?:(?:#{1,6}|[-*+]|\d+[.)])[ \t]*)?[*_\x60]*[ \t]*$/gm, '')
      .replace(/^\s*\n+/, '')
      .trimEnd();
    parsed = { ...parsed, answer: clean(parsed.answer), summary: clean(parsed.summary) };
    if (claimed || !parsed.answer?.trim() || offer.test([parsed.answer, parsed.summary].join(' ').replace(/[*_\x60]/g, ''))) {
      const warning = 'No Path of Building calculation was run for this answer.';
      append(warning);
      if (claimed) parsed.summary = warning;
    }
  }
  const sentences = advice.replace(/\bTL;DR\b/gi, 'TLDR').split(/;[ \t]*|(?<=[.!?])[ \t]+|\r?\n/);
  const sanctification = /\bOmen of Sanctification\b/i;
  const differentOmen = /\bOmen of (?!Sanctification\b)[\w-]+/i;
  const stripExclusions = text => String(text || '')
    .split(/,\s*(?:not|never|except(?:\s+for)?|excluding)\b|\band\s+(?:cannot|can['’]t|does\s+not|doesn['’]t|will\s+not|won['’]t|is\s+not|isn['’]t|are\s+not|aren['’]t)\s+(?:be\s+used|work|apply)\b|\b(?:except(?:\s+for)?|excluding|rather\s+than|instead\s+of|but\s+(?:not|never|cannot|can['’]t|does\s+not|doesn['’]t|will\s+not|won['’]t|is\s+not|isn['’]t|are\s+not|aren['’]t))\b/i, 1)[0];
  const safeRarityCollocation = /\b(?:normal\s+(?:crafting|currency|hits?|attacks?|damage|mode|play|maps?|mobs?|monsters?|speed|version|rolls?|rerolls?|outcomes?|divine\s+orbs?|stats?|setup|use|way|method|route|path|boss(?:es)?|packs?|clear|tier|difficulty)|magic\s+(?:find|damage))\b/gi;
  const recommendsOmen = sentence => {
    const line = sentence.replace(/[*_\x60]/g, '').replace(/^\s*(?:>\s*)?(?:[-+]\s*|\d+[.)]\s*)?(?:TLDR\s*[:–—-]?\s*)?/i, '');
    if (/^(?:yes[:, ]+)?(?:(?:the|an) )?Omen of Sanctification\s+(?:also\s+|still\s+|will\s+)?(?:works?|appl(?:y|ies)|can be used)\s+(?:on|to)\b/i.test(line)) {
      if (/\b(?:appl(?:y|ies)\s+to)\s+(?:(?:your|the|a|an)\s+){0,2}(?:next\s+)?(?:divine|exalted|chaos|regal|alchemy|vaals?|orb|currency)\b/i.test(line) &&
          !/\b(?:widowhail|uniques?|magic|normal)\b/i.test(stripExclusions(line).replace(safeRarityCollocation, ' '))) return null;
      return { hit: true, text: line };
    }
    if (/^(?:yes[:, ]+)?(?:(?:this|the)\s+omen|(?:it|this|that))\s+(?:also\s+|still\s+|will\s+)?(?:works?|appl(?:y|ies)|can be used)\s+(?:on|to)\b/i.test(line) &&
        (sanctification.test(q) || sanctification.test(advice)) && !differentOmen.test(line)) {
      if (/\b(?:appl(?:y|ies)\s+to)\s+(?:(?:your|the|a|an)\s+){0,2}(?:next\s+)?(?:divine|exalted|chaos|regal|alchemy|vaals?|orb|currency)\b/i.test(line) &&
          !/\b(?:widowhail|uniques?|magic|normal)\b/i.test(stripExclusions(line).replace(safeRarityCollocation, ' '))) return null;
      return { hit: true, text: line };
    }
    const butClause = /(?:,?\s*\bbut\b|\bhowever\b)([^.!?]{0,160})/i.exec(line);
    if (butClause && (sanctification.test(q) || sanctification.test(advice))) {
      const beforeBut = line.slice(0, butClause.index);
      const rawClause = butClause[1];
      const recommendsInClause =
        /\b(?:this|the|it)\s+(?:omen\s+)?(?:still\s+)?(?:works?|applies?|can\s+be\s+used)\b/i.test(rawClause) ||
        /\b(?:use|apply|try|activate|spend)\s+(?:the\s+|this\s+)?omen(?:\s+of\s+sanctification)?\b/i.test(rawClause);
      if (recommendsInClause) {
        const positiveClause = stripExclusions(rawClause);
        const beforeIsRareOnly = /\bonly\s+(?:affects?|works?\s+on|applies?\s+to)\s+rares?\b|\brares?\s+only\b/i.test(beforeBut);
        const mentionsRare = /\brares?\b/i.test(positiveClause);
        const mentionsDisallowed = /\b(?:widowhail|uniques?|magic|normal|them|all\s+items|any\s+item)\b/i.test(positiveClause) ||
          (/\bboth\b/i.test(positiveClause) && !/\bboth\s+(?:armou?r|weapons?|rings?|amulets?|belts?|gloves?|boots?|helm(?:et)?s?|rares?)\b/i.test(positiveClause));
        if (mentionsDisallowed) return { hit: true, text: positiveClause };
        if (beforeIsRareOnly) return null;
        if (!mentionsRare) return { hit: true, text: positiveClause };
      }
    }
    const positive = /^(?:(?:yes[:, ]+|then\s+|next[:, ]+|for [^,]{1,60},\s*|(?:while|with) [^,;]{1,70} (?:is )?active,?\s+|you (?:should|can|could)\s+(?:(?:safely|try)\s+)?|i(?:['’]d\s+| (?:would\s+)?(?:recommend|suggest|advise) (?:(?:that )?you )?| would\s+)))*(?:sanctify|us(?:e|ing)|buy(?:ing)?|apply(?:ing)?|activat(?:e|ing)|spend(?:ing)?)\s+(.+)/i.exec(line);
    if (!positive) return null;
    // Reject only genuine negative verdicts about using the Omen itself (not unrelated clauses like "is not a problem" or "does not brick it").
    if (/^(?:using|applying|activating|spending)\b/i.test(line.trim())) {
      const rest = positive[1];
      if (/\b(?:will not|won['’]t|does not|doesn['’]t|cannot|can['’]t|would not|wouldn['’]t)\s+(?:work|function|apply|sanctify|be eligible|affect|help|do anything)\b/i.test(rest) ||
          /\b(?:is not|isn['’]t|are not|aren['’]t)\s+(?:eligible|allowed|possible|safe|recommended|valid|viable|worth(?: it)?|a good idea|going to work)\b/i.test(rest) ||
          /\b(?:fails?(?: to work)?|ineffective|ineligible|not eligible|not recommended|not allowed|not valid|bad idea|mistake|waste|cannot be used|can['’]t be used)\b/i.test(rest)) {
        return null;
      }
    }
    if (/\b(?:while|with) (?:the )?Omen of Sanctification\s+(?:is\s+)?active\b/i.test(line.slice(0, line.length - positive[1].length))) return { hit: true, text: line };
    // Check what is actually recommended, not an Omen mentioned as the alternative or explicitly excluded.
    const recommended = positive[1].split(/,\s*not\b|\b(?:without|with no|instead of|rather than|but not|avoid|because|since|whereas|over|versus|vs\.?)\b/i, 1)[0];
    const [choice, during] = recommended.split(/\bwhile\b/i, 2);
    if (sanctification.test(choice) || /\b(?:the )?Omen of Sanctification\s+is\s+active\b/i.test(during || '')) return { hit: true, text: line };
    return (!differentOmen.test(recommended) && sanctification.test(q) && !differentOmen.test(q)
      && /^(?:the omen\b|it\b)/i.test(recommended)) ? { hit: true, text: line } : null;
  };
  const explicit = typeof itemText === 'string' && itemText.match(/^Rarity:\s*(\w+)/im)?.[1]?.toLowerCase();
  const otherRarity = /\b(?:unique|magic|normal|not (?:a )?rare)\b/i;
  const rarity = explicit || (!otherRarity.test(question) && /\b(?:my|this|the)\s+rare\s+(?!only)/i.test(question) ? 'rare' : '');
  const plainAdvice = advice.replace(/[*_\x60]/g, '');
  const specificIneligible = otherRarity.test(q) || /\bwidowhail\b/i.test(q + ' ' + plainAdvice);
  const rareOnly = /\b(?:(?:only\s+)?(?:on|to) (?:a |an |the |your |any |both |only )?(?:(?:corrupted|sanctified|crafted|eligible|good|decent|high[- ]ilvl|finished)\s+)*(?:rares?|rare (?:item|gear|chest|bow|ring|amulet|belt|gloves?|boots?|helm(?:et)?|armou?r|body armour|shield|focus|quiver|weapon|wand|staff|sceptre|mace|sword|axe|spear|crossbow|quarterstaff)s?)(?: only)?|the item (?:is|must be|needs to be) rare|(?:only |requires (?:a )?)rare (?:item|gear|chest|bow|ring|amulet|belt|gloves?|boots?|helm(?:et)?|armou?r|body armour|shield|focus|quiver|weapon|wand|staff|sceptre|mace|sword|axe|spear|crossbow|quarterstaff)s?(?: only)?)\b/i;
  const conditionalOnRare = !specificIneligible && (!explicit || explicit === 'rare') && rareOnly.test(plainAdvice);
  let recommendsWrongBase = false;
  let missingRareCheck = false;
  for (const sentence of sentences) {
    const rec = recommendsOmen(sentence);
    if (!rec) continue;
    const plainSentence = rec.text;
    const positiveAdvice = stripExclusions(plainSentence
      .split(/,\s*(?:while|and not)\b|\(\s*(?:not|never)\b|\([^)]*\b(?:ineligible|not eligible|does not work|doesn['’]t work|will not work|won['’]t work|cannot|can['’]t)\b[^)]*\)|\s*(?:—|–|--)\s*(?=[^.!?]*\b(?:not\s+(?:on|to)\b|ineligible|not eligible|cannot|can['’]t|does not|doesn['’]t|will not|won['’]t|do not|don['’]t|not work|excluded)\b)|\b(?:and not|while|never|because|since|whereas)\b/i, 1)[0]);
    const rarityCheckText = positiveAdvice.replace(safeRarityCollocation, ' ');
    if (/\bwidowhail\b|\b(?:uniques?|magic|normal)\b/i.test(rarityCheckText)) recommendsWrongBase = true;
    else if (!rareOnly.test(positiveAdvice) && !conditionalOnRare) missingRareCheck = true;
  }
  if (recommendsWrongBase || (missingRareCheck && !sanctificationEligible(rarity, q + ' ' + advice))) {
    const warning = /\bwidowhail\b/i.test(q + ' ' + advice)
      ? 'Do not use the Omen on Widowhail. Widowhail is Unique, and the Omen of Sanctification requires a Rare item.'
      : 'Do not use the Omen unless you verify that this item is Rare. Unique, Magic and Normal items are ineligible.';
    append(warning);
    // Speak the correction, not a potentially unguarded summary.
    parsed.summary = warning;
  }

  const personal = /\b(?:my|i|me|equipped|current|saved)\b/i.test(question);
  const recommendsDrop = sentences.some(sentence => {
    const action = /^\s*(?:[-*]\s*|\d+[.)]\s*)?(?:yes[, ]+|you should |you can |i recommend (?:that you )?|then )?(?:refund|unallocate|remove|drop|respec)\s+(.+)/i.exec(sentence.replace(/[*_\x60]/g, ''));
    return action && /(?:\b(?:enhanced effectiveness|(?:this|that|the|your|one)\s+(?:[\w+-]+\s+){0,5}(?:passive|node|point)\b)|(?<![\w+])\+\d+\s+(?:strength|dexterity|intelligence)\b)/i.test(action[1]);
  });
  const unsafe = checks.refunds?.some(r => r.deficit > 0 || r.estimate);
  const attributeRisk = /\b(?:morior invictus|enhanced effectiveness)\b/i.test(q)
    || (/\b(?:attribute|strength|dexterity|intelligence)\b/i.test(q) &&
      /\b(?:require(?:s|d|ments?)?|equipped|equip|enough|at least|short)\b/i.test(q));
  const str = q.match(/(\d+)\s*str(?:ength)?\b/i)?.[1] ?? q.match(/\bstr(?:ength)?\s*[:=]?\s*(\d+)/i)?.[1];
  if ((personal || checks.refunds?.length) && recommendsDrop && (unsafe || (!checks.refunds?.length && attributeRisk))) {
    if (/morior/i.test(q) && /enhanced effectiveness/i.test(q) && str && Number(str) < 41) {
      const total = refund({ displayed: Number(str), required: 41, lessRemoved: 20 });
      if (total.deficit) append('Hold the refund. Removing the 20% attribute penalty alone gives about ' + total.after
        + ' Strength, still ' + total.deficit + ' short of Morior Invictus. Check all three attributes before changing this node.');
      else append('Hold the refund until you verify all three attributes and any bonuses this node supplies.');
    } else {
      append('Hold the refund until you verify the remaining attributes against the requirements of your equipped gear and gems.');
    }
  }
  if (amazonQuestion(q)) {
    const allocated = checks.passives?.nodeIds?.some(id => ['9294', 'Critical Strike'].includes(String(id)))
      || checks.passives?.nodes?.some(n => n.name === 'Critical Strike' || String(n.id) === '9294');
    const distance = q.match(/\b(\d+(?:\.\d+)?)\s*(?:m\b|metres?|meters?)/i);
    const excess = q.match(/\b(\d+(?:\.\d+)?)\s*%?\s*excess (?:attack )?hit/i)?.[1];
    const status = allocated ? 'Critical Strike is already allocated.' : 'Verify whether Critical Strike is allocated on the active tree.';
    const lines = [status, 'Compare the same attack, weapon and enemy evasion at a known distance.'];
    if (!distance) lines.push('How many metres away was the target?');
    else lines.push('At ' + distance[1] + ' m the distance penalty is ' + round(Math.min(1, Math.max(0, (distance[1] - 2) / 7)) * 90) + '% less accuracy.');
    lines.push('Accuracy falls linearly from 2 to 9 metres, reaching 90% less at 9. Critical Strike adds 25% of attack hit chance above 100% to base crit before scaling. The bonus vanishes at 100% hit chance or below.');
    if (excess > 0) {
      const added = round(excess / 4);
      lines.push('If ' + excess + ' points really are excess, that adds ' + added + ' points.');
      if (excess >= 25) lines.push('The usual hit formula approaches 125%, so verify the panel quantity and any extra modifiers.');
      const pair = q.match(/from (\d+(?:\.\d+)?)%? to (\d+(?:\.\d+)?)%/i);
      const pob = q.match(/PoB(?:2)? (?:says |shows )?(\d+(?:\.\d+)?)%/i);
      if (pair && added) for (const to of new Set([pob?.[1], pair[2]])) {
        if (to) lines.push('Going from ' + pair[1] + '% to ' + to + '% would imply ' + ((to - pair[1]) / added).toFixed(2) + 'x scaling if only this bonus changed.');
      }
    }
    lines.push('Those displays alone cannot establish the cause. The usual effective crit limit is 100%.');
    const recommendsNode = sentences.some(line => /^\s*(?:[-*]\s*|you should\s+)?(?:allocate|take|add)\s+(?:the\s+)?Critical Strike\b/i.test(line));
    if (recommendsNode || !allocated || !distance) append(lines.join(' '));
  }
  return parsed;
}

module.exports = { calculators, rules, route, needsCharacterMath, evidence, guardAnswer, sanctificationEligible, amazonQuestion };

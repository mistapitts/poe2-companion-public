/**
 * Path of Exile 2 Ctrl+C clipboard item parser.
 * Parses standard GGG clipboard format separated by "--------".
 */

// Trade category of every equipment class, whether it is named as in game ("Quarterstaves", "Foci"), in the singular
// or by its internal name ("Warstaff"). Order matters: the first match wins.
const EQUIPMENT_CATEGORIES = [
  ['weapon.crossbow', /\bcrossbows?\b/i],
  ['weapon.bow', /\bbows?\b/i],
  ['weapon.warstaff', /\b(?:quarterstaff|quarterstaves|warstaff|warstaves)\b/i],
  ['weapon.staff', /\b(?:staff|staves)\b/i],
  ['weapon.wand', /\bwands?\b/i],
  ['weapon.sceptre', /\bsceptres?\b/i],
  ['weapon.spear', /\bspears?\b/i],
  ['weapon.flail', /\bflails?\b/i],
  ['weapon.talisman', /\btalismans?\b/i],
  ['weapon.trap', /\btraps?\b/i],
  ['weapon.claw', /\bclaws?\b/i],
  ['weapon.dagger', /\bdaggers?\b/i],
  ['weapon.twomace', /\btwo[- ]?hand(?:ed)?[- ]?(?:maces?|hammers?)\b/i],
  ['weapon.onemace', /\bone[- ]?hand(?:ed)?[- ]?(?:maces?|hammers?)\b/i],
  ['weapon.twosword', /\btwo[- ]?hand(?:ed)?[- ]?swords?\b/i],
  ['weapon.onesword', /\bone[- ]?hand(?:ed)?[- ]?swords?\b/i],
  ['weapon.twoaxe', /\btwo[- ]?hand(?:ed)?[- ]?axes?\b/i],
  ['weapon.oneaxe', /\bone[- ]?hand(?:ed)?[- ]?axes?\b/i],
  ['weapon', /\b(?:maces?|hammers?|swords?|axes?)\b/i],
  ['armour.chest', /\bbody armou?rs?\b/i],
  ['armour.helmet', /\bhelmets?\b/i],
  ['armour.gloves', /\bgloves?\b/i],
  ['armour.boots', /\bboots?\b/i],
  ['armour.towershield', /\btower shields?\b/i],
  ['armour.crestshield', /\bcrest shields?\b/i],
  ['armour.targe', /\btarges?\b/i],
  ['armour.buckler', /\bbucklers?\b/i],
  ['armour.shield', /\bshields?\b/i],
  ['armour.focus', /\b(?:focus|foci)\b/i],
  ['armour.quiver', /\bquivers?\b/i],
  ['accessory.ring', /\brings?\b/i],
  ['accessory.amulet', /\bamulets?\b/i],
  ['accessory.belt', /\bbelts?\b/i],
];

function inferShieldCategoryFromBase(baseType) {
  const base = String(baseType || '').trim();
  if (!base) return null;
  if (/\btower shields?\b/i.test(base)) return 'armour.towershield';
  if (/\bcrest shields?\b/i.test(base)) return 'armour.crestshield';
  if (/\btarges?\b/i.test(base)) return 'armour.targe';
  if (/\bbucklers?\b/i.test(base)) return 'armour.buckler';
  return null;
}

function equipmentCategory(itemClass, baseType = '') {
  const hit = EQUIPMENT_CATEGORIES.find(([, pattern]) => pattern.test(String(itemClass || '')));
  if (!hit) return null;
  if (hit[0] === 'armour.shield' && baseType) {
    return inferShieldCategoryFromBase(baseType) || 'armour.shield';
  }
  return hit[0];
}

function parseNumberList(str) {
  const matches = String(str || '').match(/-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?/g);
  return matches ? matches.map(value => Number(value.replace(/,/g, ''))) : [];
}

function stripInlineRollRanges(text) {
  return String(text || '').replace(/\(\s*[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\s*-\s*[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\s*\)/g, '');
}

function firstNumber(text) {
  const value = parseNumberList(stripInlineRollRanges(text))[0];
  return Number.isFinite(value) ? value : null;
}

function parseDamageRange(line) {
  // e.g. "Physical Damage: 52-98 (augmented)" or "Elemental Damage: 12-24 (augmented), 18-36 (augmented)"
  const ranges = [...stripInlineRollRanges(line).matchAll(/((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*-\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)/g)];
  if (!ranges.length) return null;
  let minSum = 0;
  let maxSum = 0;
  for (const m of ranges) {
    minSum += Number(m[1].replace(/,/g, ''));
    maxSum += Number(m[2].replace(/,/g, ''));
  }
  return { min: minSum, max: maxSum, avg: (minSum + maxSum) / 2 };
}

function normalizeModTemplate(rawLine) {
  // Strip trailing tags like "(implicit)", "(enchant)", "(rune)", "(fractured)", "(desecrated)"
  // AND strip PoE2 Advanced Mod Description inline roll ranges like "+28(20-30)%" or "+74(60-79)",
  // fixed rolls like "+7(7)", omitted ones "(...)" and the "— Unscalable Value" remark.
  const clean = stripInlineRollRanges(rawLine)
    .replace(/(\d)\([+-]?\d+(?:\.\d+)?\)|\(\.\.\.\)/g, '$1')
    .replace(/\s*\((explicit|implicit|enchant|rune|bonded|soul core|talisman|(?:master )?crafted|fractured|desecrated|sanctified|cultivated|mutated|scourge|unscalable|augmented)\)\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s+[—–-]\s+Unscalable Value$/i, '');

  const numbers = parseNumberList(clean);
  const template = clean
    .replace(/[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?/g, (match) => (match.startsWith('+') ? '+#' : '#'))
    .replace(/\s+/g, ' ')
    .trim();

  // Compute primary numeric value (average if "Adds X to Y" two-number range)
  let value = null;
  if (numbers.length === 1) {
    value = numbers[0];
  } else if (numbers.length === 2 && /#%?\s+to\s+\+?#/i.test(template)) {
    value = Number(((numbers[0] + numbers[1]) / 2).toFixed(1));
  } else if (numbers.length > 0) {
    value = numbers[0];
  }

  return { text: clean, template, numbers, value };
}

// 80% of the roll. A roll below 10 with decimals keeps them: a minimum of 1 would exclude a roll of 0.62.
function suggestedMinimum(value) {
  if (value === null || value <= 0) return null;
  if (value < 10 && !Number.isInteger(value)) return Math.max(0.01, Math.floor(value * 80) / 100);
  return Math.max(1, Math.floor(value * 0.8));
}

function detectModType(rawLine, item, meta) {
  const lower = rawLine.toLowerCase();
  if (/^allocates\s+/.test(lower)) {
    if (/\(enchant\)/.test(lower)) return 'enchant';
    if (/\(explicit\)/.test(lower) || /\bExplicit\b/i.test(meta?.rawHeader) || meta?.affix ||
        /jewel/i.test(item.itemClass) || /^Megalomaniac$/i.test(item.name) || /^allocates\s+\d+\b.*\bsockets?\b/.test(lower)) return 'explicit';
    return 'enchant';
  }
  if (lower.includes('(implicit)')) return 'implicit';
  if (lower.includes('(enchant)')) return 'enchant';
  if (/\((?:rune|bonded|soul core|talisman)\)/i.test(lower)) return 'rune';
  if (lower.includes('(fractured)')) return 'fractured';
  return 'explicit';
}

// Craft matching gets an unboosted copy. Price Check retains the displayed values.
function catalystBaseRoll(line, boostPct) {
  const number = /[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?/g;
  const inline = /([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*\(\s*([+-]?[\d,.]+)\s*-\s*([+-]?[\d,.]+)\s*\)/g;
  const factor = 1 + boostPct / 100;
  const undo = (raw, minPrecision = 0) => {
    const shown = Number(raw.replace(/,/g, ''));
    const precision = Math.max(minPrecision, raw.split('.')[1]?.length ?? 0);
    const units = 10 ** Math.min(precision, 6);
    const exactBase = shown * units / factor;
    const candidates = [Math.round(exactBase), Math.ceil(exactBase), Math.floor(exactBase)].map(c => c / units);
    const matched = candidates.find(cand =>
      Math.abs(Math.trunc(cand * factor * units + Math.sign(cand) * 1e-7) / units - shown) < 1e-7);
    const base = matched !== undefined ? matched : Number((shown / factor).toFixed(6));
    return (raw.startsWith('+') ? '+' : '') + base;
  };
  let count = 0;
  const expected = /^\s*Adds\s+[-+\d,.]+\s+to\s+[-+\d,.]+\b/i.test(line) ? 2 : 1;
  const craftRollText = [...line.matchAll(inline)].length ? line.replace(inline, (_, value, low, high) => {
    const p = Math.max(value.split('.')[1]?.length || 0, low.split('.')[1]?.length || 0, high.split('.')[1]?.length || 0);
    return undo(value, p) + '(' + undo(low, p) + '-' + undo(high, p) + ')';
  }) : line.replace(number, raw => ++count <= expected ? undo(raw) : raw);
  return { boostPct, craftRollText, baseNumbers: normalizeModTemplate(craftRollText).numbers };
}

const SHORT_ITEM_FORMAT_MESSAGE = 'This text is missing details. Hover the item in game and press Ctrl+C.';
const CRAFT_AFFIX_LIMIT_LINE = /^([+-][12])\s+(Prefix|Suffix)(?:\s+Modifiers?\s+allowed)?$/i;
const CRAFT_QUALITY_LIMIT_LINE = /^\+?(\d+)%\s+to\s+Maximum Quality$/i;

// Only explicit clipboard status labels establish origin. Tier is a ranking
// within a modifier family; it is never the item's required modifier level.
function parseAdvancedModifierHeader(line, craftGroup) {
  const header = line.match(/^\{\s*([^{}]*?)\s+Modifier\b([^}]*)\}\s*$/i);
  if (!header) return null;
  const headerKind = header[1].toLowerCase().trim().replace(/\s+/g, ' ');
  const rest = header[2] || '';
  const words = headerKind.split(' ');
  const side = words.includes('prefix') !== words.includes('suffix')
    ? (words.includes('prefix') ? 'prefix' : 'suffix')
    : null;
  const quotedName = rest.match(/"([^"]*)"/);
  const modName = quotedName?.[1]?.trim() || null;
  const boost = Number(rest.match(/[\u2014\u2013]\s*(\d+(?:\.\d+)?)%\s+Increased\s*$/i)?.[1]);
  const boostPct = Number.isFinite(boost) && boost > 0 && boost <= 100 ? boost : null;
  const tierText = rest.match(/\bTier:\s*(\d+)\b/i)?.[1];
  const modLevelText = rest.match(/\b(?:Required Item Level|Minimum Item Level|Mod(?:ifier)? (?:Item )?Level|Required Mod(?:ifier)? Level|Item Level):\s*(\d+)\b/i)?.[1];
  const tier = tierText == null ? null : Number(tierText);
  const modIlvlHint = modLevelText == null ? null : Number(modLevelText);
  const fractured = words.includes('fractured') || /\(fractured\)/i.test(rest);
  const desecrated = words.includes('desecrated') || /\(desecrated\)/i.test(rest);
  const sanctified = words.includes('sanctified') || /\(sanctified\)/i.test(rest);
  const cultivated = words.includes('cultivated') || words.includes('mutated') || /\((?:cultivated|mutated)\)/i.test(rest);
  const crafted = words.includes('crafted') || /\((?:master )?crafted\)/i.test(rest);
  const rune = words.includes('rune') || words.includes('bonded') || /\b(?:soul core|talisman)\b/.test(headerKind)
    || /\((?:rune|bonded|soul core|talisman)\)/i.test(rest);
  const unknownHeader = !words.every(word => ['prefix', 'suffix', 'implicit', 'enchant', 'rune', 'bonded', 'fractured', 'desecrated', 'sanctified', 'cultivated', 'mutated', 'crafted', 'master'].includes(word))
    || (words.includes('prefix') && words.includes('suffix'));
  return {
    craftGroup, rawHeader: line, affix: side, affixName: modName, modName,
    emptyName: Boolean(quotedName && !modName), boostPct,
    tier: Number.isSafeInteger(tier) ? tier : null,
    modIlvlHint: Number.isSafeInteger(modIlvlHint) && modIlvlHint > 0 ? modIlvlHint : null,
    fractured, desecrated, sanctified, cultivated, crafted, rune, unknownHeader,
    typeOverride: words.includes('implicit') ? 'implicit'
      : words.includes('enchant') ? 'enchant'
        : rune ? 'rune'
          : fractured ? 'fractured'
            : null,
  };
}

// Lines of the property block, as the game writes them ("Quality (Life Modifiers): +20%", "Currently has 75 Charges").
const PROPERTY_LINE_RE = /^(?:(?:Quality(?: \([^)]*\))?|Physical Damage|Elemental Damage|Chaos Damage|Fire Damage|Cold Damage|Lightning Damage|Critical Hit Chance|Attacks per Second|Weapon Range|Armour|Evasion Rating|Energy Shield|Ward|Runic Ward|Block Chance|Level|Str|Dex|Int|Sockets|Rune Sockets|Total Augment Sockets|Filled Rune Sockets|Occupied Rune Sockets|Item Level|Maximum Item Level|Stack Size|Waystone Tier|Waystone Drop Chance|Item Rarity|Item Quantity|Monster Pack Size|Pack Size|Monster Level|Monster Rarity|Monster Effectiveness|Magic Monsters|Rare Monsters|Revives Available|Area Level|Number of Trials|Spirit|Reload Time|Charm Slots|Radius|Limited to|Requires|Note):|Requirements:?$|Recovers .{1,60} over .{1,60} Seconds?$|Lasts .+ Seconds?$|Consumes .+ Charges on use$|Currently has .+ Charges?$)/i;
// Usage hints and Ritual shop lines. None of them is a modifier.
const HINT_LINE_RE = /^(?:Right[- ]click|Shift[- ]click|Place (?:into|this item|in|one or more)\b|Insert into|Used automatically when\b|Can be used in\b|Can be socketed|Can only be|Travel to this\b|Use this item\b|Apply an?\b|Combine\b|Applies to|Cost:\s*[\d,]+\s*Tribute|Tribute:|Tribute Cost:|Favour:|Favor:|Click to Defer|Defer(?:red|ral)?:|Cannot be traded)/i;
const ORIGIN_TAG_RE = /\((?:explicit|implicit|enchant|rune|bonded|soul core|talisman|(?:master )?crafted|fractured|desecrated|sanctified|cultivated|mutated)\)/i;
const FORGEMARK_LINE_RE = /^(?:(?:Greater |Perfect |Upgrading )?Forgemark(?:\s*\([^)]+\))?|Bloodmarked by .+)$/i;

// Stories are sentences or verse, often with a quoted speaker below them.
function looksLikeStory(lines) {
  const last = lines[lines.length - 1];
  return lines.every(line => !/\d/.test(line)) || /["”'…]$/.test(last) || /^[-–—]\s*[A-Z]/.test(last);
}

/**
 * Which sections hold modifiers. The game writes the property block before "Item Level:", so nothing up to there is a
 * modifier, whatever new property it may contain. The story of a unique item and other plain text has no header or
 * origin tag and follows the modifiers.
 */
function findModifierSections(sections, item) {
  const levelAt = sections.findIndex(lines => lines.some(line => /^Item Level:/i.test(line)));
  // Gems and currency have descriptions, not modifiers.
  if (/^(?:gem|currency)$/i.test(item.rarity)) return new Set();
  const marked = new Set();
  const plain = [];
  let detailedCopy = false;
  for (let i = Math.max(levelAt, 0) + 1; i < sections.length; i++) {
    const lines = sections[i];
    if (!lines.length) continue;
    if (lines.some(line => /^\{.*\}$/.test(line))) {
      detailedCopy = true;
      marked.add(i);
    } else if (lines.some(line => ORIGIN_TAG_RE.test(line)) || lines.every(line => /^(?:Grants Skill:|Allocates\s+)/i.test(line))) {
      marked.add(i);
    } else {
      const isProperty = lines.some((line, at) => PROPERTY_LINE_RE.test(line) && (at === 0 || !/^(?:Note|Requires):/i.test(line)));
      if (!isProperty && !lines.every(line => HINT_LINE_RE.test(line))) plain.push(i);
    }
  }
  if (detailedCopy) return marked; // There, every modifier stands under its own header.
  const isUnique = /^unique$/i.test(item.rarity);
  plain.forEach((at, order) => {
    const mayBeStory = item.unidentified || /^normal$/i.test(item.rarity)
      || (isUnique && (order > 0 || (plain.length === 1 && sections[at].every(line => line.length > 12))));
    // No modifier ends like a sentence.
    const isSentence = /[.!?]$/.test(sections[at][sections[at].length - 1]);
    if (!isSentence && !(mayBeStory && looksLikeStory(sections[at]))) marked.add(at);
  });
  return marked;
}

const LEADING_RITUAL_UI_RE = /^(?:Cost:\s*[\d,]+\s*Tribute|Tribute(?:\s+Cost)?:|Favour:|Favor:|Click to Defer|Defer(?:red|ral)?:|Ritual\b|You cannot use this item\b|-{5,})/i;

function normalizeRawPoeItemText(rawText) {
  if (!rawText || typeof rawText !== 'string') return '';
  const lines = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  // Strip ONLY leading blank lines or anchored Ritual UI lines before "Item Class:" / "Rarity:"
  let startIdx = 0;
  const maxScan = Math.min(lines.length, 8);
  while (startIdx < maxScan) {
    const trimmed = lines[startIdx].trim();
    if (/^(?:Item Class:|Rarity:)/i.test(trimmed)) break;
    if (trimmed === '' || LEADING_RITUAL_UI_RE.test(trimmed)) {
      startIdx += 1;
      continue;
    }
    // Non-UI leading text (e.g. normal chat paragraph) — do not silently skip!
    return rawText.trim();
  }
  return lines.slice(startIdx).join('\n').trim();
}

function isLikelyPoeItem(rawText) {
  const normalized = normalizeRawPoeItemText(rawText);
  if (!normalized || normalized.length < 12) return false;
  return /^Item Class:/i.test(normalized) || /^Rarity:/i.test(normalized);
}

// How the game client starts a copied item in its other languages: "item class" and "rarity".
const FOREIGN_HEADER_LABELS = new Set([
  'gegenstandsklasse', 'seltenheit', // German
  "classe d'objet", 'rareté', // French
  'clase de objeto', 'rareza', // Spanish
  'classe do item', 'raridade', // Portuguese
  'класс предмета', 'редкость', // Russian
  '아이템 종류', '아이템 희귀도', // Korean
  'アイテムクラス', 'レアリティ', // Japanese
  '物品種類', '稀有度', '物品类别', // Chinese
  'ชนิดไอเทม', 'ความหายาก', // Thai
]);

/** True for an item copied from a game client that is not set to English. */
function looksLikeNonEnglishItem(rawText) {
  if (typeof rawText !== 'string' || isLikelyPoeItem(rawText)) return false;
  const lines = rawText.slice(0, 20000).replace(/\u200b|\ufeff/g, '').split(/\r\n|\r|\n/).map((line) => line.trim()).filter(Boolean);
  const label = lines[0]?.match(/^([^:：]{2,40}?)\s*[:：]\s*\S/)?.[1];
  if (!label || !lines.slice(1).some((line) => /^-{8}$/.test(line))) return false;
  return FOREIGN_HEADER_LABELS.has(label.normalize('NFC').replace(/’/g, "'").toLowerCase())
    || label.replace(/\s+/g, '') === '稀有度';
}

function parsePoe2Item(rawText, { craftDetails = false } = {}) {
  const normalized = normalizeRawPoeItemText(rawText);
  if (!isLikelyPoeItem(normalized)) {
    return null;
  }

  const sections = normalized
    .split(/(?:^|\n)[ \t]*-{5,}[ \t]*(?=\n|$)/)
    .map((s) => s.split('\n').map((l) => l.trim().replace(/^Anointed:\s*(?=Allocates\s)/i, '')).filter(Boolean))
    .filter((lines) => lines.length > 0);

  if (!sections.length) return null;

  // Handle PoE 2's "You cannot use this item. Its stats will be ignored" warning section
  // AND any inline Ritual Tribute/Defer lines in section 0 or section 1
  const cannotUseRe = /^You cannot use this item\b/i;
  const ritualHeaderRe = /^(?:Cost:\s*[\d,]+\s*Tribute|Tribute(?:\s+Cost)?:|Favour:|Favor:|Click to Defer|Defer(?:red|ral)?:)/i;
  sections[0] = sections[0].filter((l) => !cannotUseRe.test(l) && !ritualHeaderRe.test(l));
  while (sections.length > 1 && sections[1].every((l) => cannotUseRe.test(l) || ritualHeaderRe.test(l))) {
    sections.splice(1, 1);
  }
  const hasNameAlready = sections[0].some((l) => !/^(?:Item Class:|Rarity:)/i.test(l));
  if (!hasNameAlready && sections.length > 1) {
    sections[0] = sections[0].concat(sections[1].filter((l) => !cannotUseRe.test(l) && !ritualHeaderRe.test(l)));
    sections.splice(1, 1);
  }

  const item = {
    raw: normalized,
    ...(craftDetails ? {unreadLines: [], superior:false, exceptional:false, qualityHardCap:50} : {}),
    itemClass: '',
    rarity: 'Normal',
    name: '',
    baseType: '',
    displayName: '',
    itemLevel: null,
    quality: null,
    sockets: null,
    runeSockets: null,
    filledRuneSockets: null,
    runeSocketOccupancyKnown: false,
    runeModCount: 0,
    stackSize: null,
    gemLevel: null,
    waystoneTier: null,
    waystoneDropChance: null,
    mapRarity: null,
    mapQuantity: null,
    mapPackSize: null,
    isWaystone: false,
    corrupted: false,
    twiceCorrupted: false,
    mirrored: false,
    sanctified: false,
    desecrated: false,
    fractured: false,
    crafted: false,
    cultivated: false,
    hasUnrevealedForgemark: false,
    hasLockedForgemark: false,
    forgemarkNames: [],
    unidentified: false,
    unidentifiedTier: null,
    unmodifiable: false,
    isFoil: false,
    requirements: {},
    defences: {},
    weapon: null,
    dps: null,
    pdps: null,
    edps: null,
    aps: null,
    crit: null,
    armour: null,
    evasion: null,
    energyShield: null,
    spirit: null,
    block: null,
    ward: null,
    reloadTime: null,
    propertyLines: [],
    mods: [],
    fracturedMods: [],
  };

  // Section 0: Header (Item Class, Rarity, Name, BaseType)
  const header = sections[0];
  const nameLines = [];
  for (const line of header) {
    if (/^Item Class:/i.test(line)) {
      item.itemClass = line.replace(/^Item Class:\s*/i, '').trim();
    } else if (/^Rarity:/i.test(line)) {
      item.rarity = line.replace(/^Rarity:\s*/i, '').trim();
    } else {
      nameLines.push(line);
    }
  }

  if (nameLines.length >= 2) {
    item.name = nameLines[0];
    item.baseType = nameLines[1];
    if (craftDetails) item.unreadLines.push(...nameLines.slice(2));
    item.displayName = `${item.name} — ${item.baseType}`;
  } else if (nameLines.length === 1) {
    item.baseType = nameLines[0];
    item.displayName = nameLines[0];
  } else {
    return null;
  }

  // Track weapon stats for DPS calculation
  let physDmg = null;
  let elemDmg = null;
  let componentElemDmg = null;
  let chaosDmg = null;
  let aps = null;
  let critChance = null;

  let reportedRuneSockets = null;
  let reportedFilledSockets = null;
  let hasRuneOrigin = false;
  let unknownOriginHeaderSeen = false;
  const statusFlags = {
    corrupted: 'corrupted', 'twice corrupted': 'corrupted', mirrored: 'mirrored', sanctified: 'sanctified',
    desecrated: 'desecrated', 'desecrated item': 'desecrated',
    fractured: 'fractured', 'fractured item': 'fractured', crafted: 'crafted',
    cultivated: 'cultivated', 'cultivated item': 'cultivated', mutated: 'cultivated',
    unidentified: 'unidentified', unmodifiable: 'unmodifiable', 'foil unique': 'isFoil', ...(craftDetails ? {split:'split'} : {}),
  };
  const consumeStatus = line => {
    const label = line.toLowerCase().replace(/^(unidentified|foil unique)\s*\(.*\)$/, '$1');
    if (!Object.hasOwn(statusFlags, label)) return false;
    item[statusFlags[label]] = true;
    if (label === 'twice corrupted') item.twiceCorrupted = true;
    if (label === 'unidentified') item.unidentifiedTier = Number(/\(tier (\d+)\)/i.exec(line)?.[1]) || null;
    item.propertyLines.push(line);
    return true;
  };
  const magicPrefixes = [];
  const magicSuffixes = [];
  let craftGroup = 0;

  for (let i = 1; i < sections.length; i++) sections[i] = sections[i].filter(line => !consumeStatus(line));
  const modifierSections = findModifierSections(sections, item);

  for (let i = 1; i < sections.length; i++) {
    const lines = sections[i];
    if (!lines.length) continue;

    // Requirements block
    if (/^Requirements:/i.test(lines[0])) {
      for (const line of lines.slice(1)) {
        const m = line.match(/^([A-Za-z ]+):\s*(\d+)/);
        if (m) item.requirements[m[1].trim().toLowerCase()] = Number(m[2]);
        else if (craftDetails) item.unreadLines.push(line);
      }
      continue;
    }

    // Properties block (Quality, Defences, Weapon stats, Stack Size, Waystone Tier, Gem Level)
    if (!modifierSections.has(i)) {
      for (const line of lines) {
        if (!HINT_LINE_RE.test(line)) item.propertyLines.push(line);
        if (craftDetails && /^(?:Normal|Magic|Rare)$/i.test(item.rarity) && !PROPERTY_LINE_RE.test(line) && !HINT_LINE_RE.test(line)) item.unreadLines.push(line);
        // The description of a rune says what it does in "Armour: ..." and the like. The rune itself has none of that.
        if (/^currency$/i.test(item.rarity) && !/^(?:Stack Size|Quality|Item Level|Level):/i.test(line)) continue;
        if (/^Quality(?: \([^)]*\))?:/i.test(line)) {
          item.quality = firstNumber(line);
        } else if (/^Stack Size:/i.test(line)) {
          item.stackSize = line.replace(/^Stack Size:\s*/i, '').trim();
        } else if (/^Waystone Tier:/i.test(line)) {
          const m = line.match(/(\d+)/);
          if (m) item.waystoneTier = Number(m[1]);
        } else if (/^Waystone Drop Chance:/i.test(line)) {
          const m = line.match(/([+-]?\d+)/);
          if (m) item.waystoneDropChance = Number(m[1]);
        } else if (/^Item Rarity:/i.test(line)) {
          const m = line.match(/([+-]?\d+)/);
          if (m) item.mapRarity = Number(m[1]);
        } else if (/^Item Quantity:/i.test(line)) {
          const m = line.match(/([+-]?\d+)/);
          if (m) item.mapQuantity = Number(m[1]);
        } else if (/^(?:Monster )?Pack Size:/i.test(line)) {
          const m = line.match(/([+-]?\d+)/);
          if (m) item.mapPackSize = Number(m[1]);
        } else if (/^Level:/i.test(line) && /Gem/i.test(item.itemClass || item.rarity)) {
          const m = line.match(/(\d+)/);
          if (m) item.gemLevel = Number(m[1]);
        } else if (/^Armour:/i.test(line)) {
          item.armour = firstNumber(line);
          if (item.armour !== null) item.defences.armour = item.armour;
        } else if (/^Evasion Rating:/i.test(line)) {
          item.evasion = firstNumber(line);
          if (item.evasion !== null) item.defences.evasion = item.evasion;
        } else if (/^Energy Shield:/i.test(line)) {
          item.energyShield = firstNumber(line);
          if (item.energyShield !== null) item.defences.energyShield = item.energyShield;
        } else if (/^(?:Runic )?Ward:/i.test(line)) {
          item.ward = firstNumber(line);
          if (item.ward !== null) item.defences.ward = item.ward;
        } else if (/^Block Chance:/i.test(line)) {
          item.block = firstNumber(line);
          if (item.block !== null) item.defences.block = item.block;
        } else if (/^Spirit:/i.test(line)) {
          item.spirit = firstNumber(line);
        } else if (/^Reload Time:/i.test(line)) {
          item.reloadTime = firstNumber(line);
        } else if (/^Physical Damage:/i.test(line)) {
          physDmg = parseDamageRange(line);
        } else if (/^Elemental Damage:/i.test(line)) {
          elemDmg = parseDamageRange(line);
        } else if (/^(Fire|Cold|Lightning) Damage:/i.test(line)) {
          const d = parseDamageRange(line);
          if (d) {
            componentElemDmg = componentElemDmg
              ? { min: componentElemDmg.min + d.min, max: componentElemDmg.max + d.max, avg: componentElemDmg.avg + d.avg }
              : d;
          }
        } else if (/^Chaos Damage:/i.test(line)) {
          chaosDmg = parseDamageRange(line);
        } else if (/^Attacks per Second:/i.test(line)) {
          aps = firstNumber(line);
        } else if (/^Critical Hit Chance:/i.test(line)) {
          critChance = firstNumber(line);
        } else if (/^Item Level:/i.test(line)) {
          item.itemLevel = firstNumber(line);
        } else if (/^Sockets:/i.test(line)) {
          item.sockets = line.replace(/^Sockets:\s*/i, '').trim();
        } else if (/^(?:Rune Sockets|Total Augment Sockets):/i.test(line)) {
          reportedRuneSockets = firstNumber(line);
          const filled = line.match(/\b(\d+)\s+(?:filled|occupied)\b/i)?.[1];
          if (filled !== undefined) reportedFilledSockets = Number(filled);
        } else if (/^(?:Filled|Occupied) Rune Sockets:/i.test(line)) {
          reportedFilledSockets = firstNumber(line);
        }
      }
      continue;
    }

    // Handle PoE2 Advanced Mod Description headers (e.g. '{ Prefix Modifier "Stout" (Tier: 4) — Life }')
    let pendingMeta = null;
    let headerHasValue = true;
    const saveOrphanHeader = () => {
      if (craftDetails && pendingMeta && !pendingMeta.unknownHeader && !headerHasValue) item.unreadLines.push(pendingMeta.rawHeader);
    };
    const closesReminder = (line) => /\)\.?$/.test(line);
    const lastClosingAt = lines.findLastIndex(closesReminder);
    let inReminder = false;
    for (const [at, line] of lines.entries()) {
      // Reminder text stands in brackets below its modifier and may run over several lines.
      if (/^\{/.test(line)) inReminder = false;
      if (inReminder || (at <= lastClosingAt && /^\([A-Za-z]/.test(line))) {
        inReminder = !closesReminder(line);
        continue;
      }
      if (/^Note:/i.test(line) || /^Requires:/i.test(line) || /^(Cost:\s*[\d,]+\s*Tribute|Tribute:|Tribute Cost:|Favour:|Favor:|Click to Defer|Defer(?:red|ral)?:|Cannot be traded)/i.test(line) || /\b\d[\d,]*\s*Tribute\b/i.test(line)) continue;
      const detailedHeader = parseAdvancedModifierHeader(line, craftGroup + 1);
      if (detailedHeader) {
        saveOrphanHeader();
        headerHasValue = false;
        if(craftDetails && detailedHeader.unknownHeader) item.unreadLines.push(line);
        craftGroup++;
        pendingMeta = detailedHeader;
        if (detailedHeader.fractured) item.fractured = true;
        if (detailedHeader.desecrated) item.desecrated = true;
        if (detailedHeader.sanctified) item.sanctified = true;
        if (detailedHeader.cultivated) item.cultivated = true;
        if (detailedHeader.crafted) item.crafted = true;
        if (detailedHeader.rune) hasRuneOrigin = true;
        if (detailedHeader.unknownHeader) unknownOriginHeaderSeen = true;
        if (pendingMeta.modName && !pendingMeta.unknownHeader) {
          if (pendingMeta.affix === 'prefix') magicPrefixes.push(pendingMeta.modName);
          else if (pendingMeta.affix === 'suffix') magicSuffixes.push(pendingMeta.modName);
        }
        continue;
      }
      // Skip any other brace-wrapped metadata lines (e.g. "{ ... }")
      if (/^\{.*\}$/.test(line)) {
        saveOrphanHeader();
        if (craftDetails) item.unreadLines.push(line);
        pendingMeta = { craftGroup: ++craftGroup, rawHeader: line, unknownHeader: true, typeOverride: /\bEnhancement\b/i.test(line) ? 'enchant' : null };
        unknownOriginHeaderSeen = true;
        continue;
      }

      let modType = pendingMeta?.typeOverride || detectModType(line, item, pendingMeta);
      // A skill that the base itself grants takes up no affix slot.
      if (modType === 'explicit' && !pendingMeta && /^Grants Skill:/i.test(line)) modType = 'implicit';
      const parsedMod = normalizeModTemplate(line);
      if (!parsedMod.text) { if (craftDetails) item.unreadLines.push(line); continue; }
      headerHasValue = true;
      if (craftDetails && !pendingMeta && !ORIGIN_TAG_RE.test(line) && !parsedMod.numbers.length &&
          !/^(?:Grants?|Bonded|Forgemark|Locked Forgemark|Bloodmarked by|Desecrated|Veiled|Allocates|Cannot|Can|Gain|Lose|You|Your|Minions|Enemies|Always|Never|Skills?)\b/i.test(parsedMod.text)) item.unreadLines.push(line);
      const fractured = !!pendingMeta?.fractured || /\(fractured\)/i.test(line);
      // "Desecrated Prefix" is a modifier that has not been revealed yet; it fills its slot.
      const unrevealedSide = craftDetails
        ? /^(?:Desecrated|Veiled)\s+(Prefix|Suffix)(?:\s+Modifier)?$/i.exec(parsedMod.text)?.[1]?.toLowerCase() || null
        : line.match(/^Desecrated (Prefix|Suffix)$/i)?.[1].toLowerCase() || null;
      const conflict = craftDetails && Boolean(unrevealedSide && pendingMeta?.affix && unrevealedSide !== pendingMeta.affix);
      const unrevealed = craftDetails && Boolean(unrevealedSide || (pendingMeta?.affix && /^veiled$/i.test(pendingMeta.modName || '')));
      if (conflict) item.unreadLines.push(line);
      const affix = conflict ? null : pendingMeta?.affix || unrevealedSide;
      const desecrated = unrevealed || !!pendingMeta?.desecrated || !!unrevealedSide || /\(desecrated\)/i.test(line);
      const sanctified = !!pendingMeta?.sanctified || /\(sanctified\)/i.test(line);
      const cultivated = !!pendingMeta?.cultivated || /\((?:cultivated|mutated)\)/i.test(line);
      const crafted = !!pendingMeta?.crafted || /\((?:master )?crafted\)/i.test(line);
      const rune = modType === 'rune' || !!pendingMeta?.rune || /\((?:rune|bonded|soul core|talisman)\)/i.test(line);
      const markText=parsedMod.text;
      const kind=/^(?:(Greater|Perfect|Upgrading) )?Forgemark(?:\s|\(|$)/i.exec(markText);
      const lord=/^Bloodmarked by ([A-Za-z][A-Za-z' -]{0,50})$/i.exec(markText)?.[1] || null;
      const lockedMark=fractured||(craftDetails&&/^Locked Forgemark\b/i.test(markText));
      const isForgemark = FORGEMARK_LINE_RE.test(markText) || (craftDetails &&
        (lockedMark&&/^Locked Forgemark\b/i.test(markText) ||
         pendingMeta?.emptyName&&affix&&/\b(?:forge\s*mark|blood\s*mark)\w*\b/i.test(markText)));
      const mod = {
        type: modType,
        affix,
        affixKind: affix,
        ...(unrevealed ? {unrevealed:true} : {}),
        tier: pendingMeta?.tier ?? null,
        modName: pendingMeta?.modName || null,
        modIlvlHint: pendingMeta?.modIlvlHint ?? null,
        text: parsedMod.text,
        template: parsedMod.template,
        numbers: parsedMod.numbers,
        value: parsedMod.value,
        ...(/^Allocates \d+ Sinister Jewel sockets?$/i.test(parsedMod.text)
          ? { suggestedMin: parsedMod.value, suggestedMax: parsedMod.value }
          : { suggestedMin: suggestedMinimum(parsedMod.value) }),
        tradeStatId: null,
        tradeStatText: null,
        rawHeader: pendingMeta?.rawHeader || null,
        craftGroup: pendingMeta?.craftGroup ?? null,
        affixName: pendingMeta?.affixName || null,
        fractured, desecrated, sanctified, cultivated, crafted, rune,
        ...(isForgemark ? { forgemark: true, lockedForgemark: lockedMark } : {}),
        ...(craftDetails && isForgemark ? {forgemarkGrade:kind ? kind[1]?.toLowerCase() || 'normal' : lord ? 'bloodmark' : lockedMark ? 'locked' : 'unknown',...(lord?{bloodmarkLord:lord}:{})} : {}),
        unknownHeader: !!pendingMeta?.unknownHeader,
        ...(craftDetails ? { rawText: line } : {}),
        ...(craftDetails && pendingMeta?.boostPct != null ? catalystBaseRoll(line,pendingMeta.boostPct) : {}),
      };
      item.mods.push(mod);
      if (isForgemark) {
        if (!item.forgemarkNames.includes(parsedMod.text)) item.forgemarkNames.push(parsedMod.text);
        if (lockedMark) item.hasLockedForgemark = true;
        else item.hasUnrevealedForgemark = true;
      }
      if (fractured) {
        item.fractured = true;
        item.fracturedMods.push(mod.text);
      }
      if (desecrated) item.desecrated = true;
      if (sanctified) item.sanctified = true;
      if (cultivated) item.cultivated = true;
      if (crafted) item.crafted = true;
      if (rune) {
        item.runeModCount++;
        hasRuneOrigin = true;
      }
    }
    saveOrphanHeader();
  }

  // Compute Weapon DPS if applicable
  elemDmg = elemDmg || componentElemDmg;
  item.aps = aps;
  item.crit = critChance;
  if (aps && (physDmg || elemDmg || chaosDmg)) {
    const pDps = physDmg ? Number((physDmg.avg * aps).toFixed(1)) : 0;
    const eDps = elemDmg ? Number((elemDmg.avg * aps).toFixed(1)) : 0;
    const cDps = chaosDmg ? Number((chaosDmg.avg * aps).toFixed(1)) : 0;
    item.weapon = {
      aps,
      critChance,
      pDps,
      eDps,
      cDps,
      totalDps: Number((pDps + eDps + cDps).toFixed(1)),
    };
    item.pdps = pDps;
    item.edps = eDps;
    item.dps = item.weapon.totalDps;
  }

  const socketTokens = item.sockets ? item.sockets.split(/\s+/) : [];
  const tokenCount = socketTokens.length && socketTokens.every(token => /^S$/i.test(token))
    ? socketTokens.length : null;
  if (Number.isSafeInteger(reportedRuneSockets) && reportedRuneSockets >= 0) {
    // Conflicting representations do not establish a safe empty slot.
    if (tokenCount === null || tokenCount === reportedRuneSockets) item.runeSockets = reportedRuneSockets;
  } else if (tokenCount !== null) {
    item.runeSockets = tokenCount;
  } else if (item.sockets !== null && /^\d+$/.test(item.sockets) && Number.isSafeInteger(Number(item.sockets))) {
    item.runeSockets = Number(item.sockets);
  }
  const consistentOccupancy = item.runeSockets !== null
    && Number.isSafeInteger(reportedFilledSockets)
    && reportedFilledSockets >= 0 && reportedFilledSockets <= item.runeSockets
    && (reportedFilledSockets > 0 || !hasRuneOrigin);
  if (consistentOccupancy) {
    item.filledRuneSockets = reportedFilledSockets;
  } else if (reportedFilledSockets === null && item.runeSockets !== null) {
    // Several modifier lines may come from one augment, or identical effects
    // from two augments may be combined. Their line count does not prove how
    // many multi-socket slots are occupied.
    if (hasRuneOrigin && item.runeSockets === 1) item.filledRuneSockets = 1;
    else if (!hasRuneOrigin && !item.unidentified && !unknownOriginHeaderSeen) item.filledRuneSockets = 0;
  }
  item.runeSocketOccupancyKnown = item.filledRuneSockets !== null;

  // Strip Magic prefix/suffix names (captured from Ctrl+Alt+C advanced mod headers) and leading "Superior "
  // from item.baseType while keeping item.displayName as the full original item title.
  if (item.baseType && (item.rarity === 'Magic' || item.rarity === 'Normal' || item.unidentified)) {
    let cleanedBase = item.baseType.replace(craftDetails ? /^(?:(?:Superior|Exceptional)\s+)+/i : /^Superior\s+/i, prefix=>{
      if(craftDetails){item.superior=/\bSuperior\b/i.test(prefix);item.exceptional=/\bExceptional\b/i.test(prefix);}
      return '';
    }).trim();
    if (item.rarity === 'Magic') {
      for (const prefix of magicPrefixes) {
        const esc = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const stripped = cleanedBase.replace(new RegExp(`^${esc}\\s+`, 'i'), '').trim();
        if (stripped && stripped !== cleanedBase) {
          cleanedBase = stripped;
          break;
        }
      }
      for (const suffix of magicSuffixes) {
        const esc = suffix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const stripped = cleanedBase.replace(new RegExp(`\\s+${esc}$`, 'i'), '').trim();
        if (stripped && stripped !== cleanedBase) {
          cleanedBase = stripped;
          break;
        }
      }
    }
    if (cleanedBase) item.baseType = cleanedBase;
  }

  if (/^Waystone/i.test(item.itemClass) || /Waystone/i.test(item.baseType) || item.waystoneTier !== null) {
    item.isWaystone = true;
    // The game names the tier in "Waystone (Tier 15)".
    const namedTier = item.displayName.match(/\(Tier (\d+)\)/i);
    if (item.waystoneTier === null && namedTier) item.waystoneTier = Number(namedTier[1]);
  }
  if(craftDetails){
    const qualityBonuses=item.mods.map(m=>CRAFT_QUALITY_LIMIT_LINE.exec(m.text)?.[1]).filter(Boolean).map(Number);
    item.maxQuality=Math.min(50,20+(qualityBonuses.length?Math.max(...qualityBonuses):/^(?:Breach Ring|Greatbow|Warbow)$/i.test(item.baseType)?20:0));
    item.affixLimits=craftAffixLimits(item);
    const rows=item.mods.filter(m=>['explicit','fractured'].includes(m.type)&&
      !CRAFT_AFFIX_LIMIT_LINE.test(m.text)&&!CRAFT_QUALITY_LIMIT_LINE.test(m.text));
    item.isShortFormat=!item.unidentified&&/^(?:Magic|Rare)$/i.test(item.rarity)&&rows.length>0&&
      !rows.some(m=>m.rawHeader&&m.affix&&!m.unknownHeader);
    if(item.isShortFormat)item.shortFormatMessage=SHORT_ITEM_FORMAT_MESSAGE;
  }
  // The same for "Uncut Skill Gem (Level 19)".
  const namedLevel = /\bgems?\b/i.test(item.itemClass) && item.displayName.match(/\(Level (\d+)\)/i);
  if (item.gemLevel === null && namedLevel) item.gemLevel = Number(namedLevel[1]);

  return item;
}

const DEFAULT_DANGER_MODS = [
  'cannot regenerate',
  'less recovery rate',
  'elemental weakness',
  'penetrates',
  'temporal chains',
  'as extra chaos',
  'ignited ground',
  'burning ground',
  'ailment threshold',
  'critical hit chance',
  'maximum player resistances',
  'less armour',
  'less cooldown recovery',
];

function isSafeWaystoneRegex(rule) {
  if (!rule || rule.length > 64) return false;
  // Block lookarounds, backreferences, and nested groups (prevents polynomial/exponential ReDoS)
  if (/\(\?[=!<]|\\[1-9]/.test(rule)) return false;
  // Reject any nested parentheses (depth > 1)
  let depth = 0;
  for (let i = 0; i < rule.length; i++) {
    const ch = rule[i];
    if (ch === '\\') { i++; continue; }
    if (ch === '(') { depth++; if (depth > 1) return false; }
    else if (ch === ')') { depth--; if (depth < 0) return false; }
  }
  if (depth !== 0) return false;
  // Reject any quantified group at all (e.g. (a|aa)+, (.+)*, (foo){2,})
  if (/\([^)]*\)\s*[+*?{]/.test(rule)) return false;
  if (/([+*?}]|\{\d+,?\d*\})\s*[+*?{]/.test(rule)) return false;
  // Reject excessive unbounded wildcards or repeated ambiguous character classes
  const wildcardCount = (rule.match(/\.\*|\.\+|\\w\+|\\s\+|\\d\+|\[[^\]]+\][+*]/g) || []).length;
  if (wildcardCount > 2) return false;
  const braces = rule.match(/\{(\d+)(?:,(\d*))?\}/g) || [];
  for (const b of braces) {
    const nums = b.match(/\d+/g) || [];
    if (nums.some((n) => Number(n) > 6)) return false;
  }
  return true;
}

function compileWaystoneDangerRule(rawRule) {
  const rule = String(rawRule || '').trim();
  if (!rule) return null;
  const lower = rule.toLowerCase() === 'minus maximum' ? 'maximum player resistances' : rule.toLowerCase();
  const hasRegexSyntax = /[.*+?^${}()|[\]\\]/.test(rule);
  if (hasRegexSyntax) {
    if (!isSafeWaystoneRegex(rule)) {
      return { rule, invalid: true, test: () => false };
    }
    try {
      const re = new RegExp(rule, 'i');
      return { rule, invalid: false, test: (txt) => re.test(String(txt || '').slice(0, 300)) };
    } catch {
      return { rule, invalid: true, test: () => false };
    }
  }
  return { rule, invalid: false, test: (txt) => String(txt || '').toLowerCase().includes(lower) };
}

function evaluateWaystoneDanger(parsedItem, avoidList = DEFAULT_DANGER_MODS) {
  if (!parsedItem || !parsedItem.isWaystone) {
    return { isWaystone: false, dangerous: false, matches: [], invalidRules: [] };
  }
  const allRules = Array.isArray(avoidList) ? avoidList : [];
  const compiled = allRules.slice(0, 60)
    .map(compileWaystoneDangerRule)
    .filter(Boolean);
  // A rule that was not applied is reported, so the result never looks complete without it.
  const invalidRules = [...compiled.filter((c) => c.invalid).map((c) => c.rule), ...allRules.slice(60).map(String)];
  const activeCompiled = compiled.filter((c) => !c.invalid);

  const matches = [];
  for (let i = 0; i < (parsedItem.mods || []).length; i++) {
    const mod = parsedItem.mods[i];
    const modText = String(mod.text || '');
    const hit = activeCompiled.find((c) => c.test(modText));
    if (hit) {
      matches.push({ modIndex: i, modText: mod.text, matchedRule: hit.rule });
    }
  }
  for (const line of parsedItem.propertyLines || []) {
    const hit = activeCompiled.find((c) => c.test(line));
    if (hit) matches.push({ modIndex: null, modText: line, matchedRule: hit.rule });
  }

  // Magic and rare waystones always have modifiers. Without any, they could not be read.
  const modifiersMissing = /^(?:magic|rare)$/i.test(parsedItem.rarity || '')
    && !(parsedItem.mods || []).some((mod) => mod.type !== 'implicit' && mod.type !== 'enchant');
  return {
    isWaystone: true,
    dangerous: matches.length > 0,
    ...(!matches.length && (parsedItem.unidentified || modifiersMissing) ? { unknown: true } : {}),
    matches,
    invalidRules,
  };
}

function parseStackCount(stackSizeStr) {
  if (!stackSizeStr) return 1;
  const first = String(stackSizeStr).split('/')[0].replace(/,/g, '').trim();
  const n = Number(first);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
}

const HIGH_VALUE_MOD_RULES = [
  { tag: '+Skills', re: /\+\d+\s+to\s+Level\s+of\s+(?:all\s+)?[\w\s]*Skills/i },
  { tag: 'Move Speed', re: /\d+%\s+increased\s+Movement\s+Speed/i },
  { tag: 'Spirit', re: /\+\d+\s+to\s+Spirit/i },
  { tag: 'Rarity', re: /\d+%\s+increased\s+Rarity\s+of\s+Items\s+found/i },
  { tag: 'Life', re: /\+\d+\s+to\s+maximum\s+Life/i },
  { tag: 'Energy Shield', re: /(?:\+\d+\s+to\s+maximum\s+Energy\s+Shield|\d+%\s+increased\s+Energy\s+Shield)/i },
  { tag: 'Resist', re: /\+\d+%\s+to\s+(?:all\s+Elemental|Fire|Cold|Lightning|Chaos)\s+Resistance/i },
  { tag: 'Crit', re: /(?:Critical\s+Hit\s+Chance|Critical\s+Damage\s+Bonus)/i },
  { tag: 'Speed', re: /\d+%\s+increased\s+(?:Attack|Cast)\s+Speed/i },
  { tag: 'Damage', re: /(?:increased\s+Physical\s+Damage|Adds\s+\d+\s+to\s+\d+\s+(?:Physical|Fire|Cold|Lightning|Chaos)\s+Damage|increased\s+(?:Spell|Elemental|Attack)\s+Damage)/i },
  { tag: 'Attributes', re: /\+\d+\s+to\s+(?:all\s+Attributes|Strength|Dexterity|Intelligence)/i },
];

function craftAffixLimits(item) {
  const name=String(item.baseType||'');
  const defaults=/jewel|tablet/i.test(item.itemClass||'')?2:3;
  const base=/^Dusk (?:Ring|Amulet)$/i.test(name)?[1,-1]:/^Gloam (?:Ring|Amulet)$/i.test(name)?[-1,1]:
    /^Penumbra (?:Ring|Amulet)$/i.test(name)?[2,-2]:/^Tenebrous (?:Ring|Amulet)$/i.test(name)?[-2,2]:
    /^(?:Lament|Twisted) Amulet$/i.test(name)?[-1,0]:/^(?:Portent|Distorted) Amulet$/i.test(name)?[0,-1]:
    /^Absent Amulet$/i.test(name)?[-1,-1]:[0,0];
  const explicit=[0,0], shown=[false,false];
  for(const mod of item.mods){
    const line=String(mod.text||'').replace(/\u2212/g,'-').trim();
    const m=CRAFT_AFFIX_LIMIT_LINE.exec(line);
    if(!m)continue;
    const s=m[2].toLowerCase()==='prefix'?0:1;
    explicit[s]+=Number(m[1]);if(!mod.rune)shown[s]=true;
  }
  const limit=s=>Math.max(0,defaults+explicit[s]+(shown[s]?0:base[s]));
  return {maxPrefixes:limit(0),maxSuffixes:limit(1)};
}

function affixLimits(itemOrLines, perSide) {
  let lines;
  let defaultPerSide = perSide;
  if (itemOrLines && !Array.isArray(itemOrLines) && typeof itemOrLines === 'object') {
    const isSmall = /jewel|tablet/i.test(`${itemOrLines.itemClass || ''} ${itemOrLines.baseType || ''}`);
    if (defaultPerSide === undefined) defaultPerSide = isSmall ? 2 : 3;
    lines = (Array.isArray(itemOrLines.mods) ? itemOrLines.mods : [])
      .map((m) => (typeof m === 'string' ? m : (m?.text || m?.rawText || '')));
  } else {
    if (defaultPerSide === undefined) defaultPerSide = 3;
    lines = Array.isArray(itemOrLines) ? itemOrLines : [];
  }
  const limits = { prefix: defaultPerSide, suffix: defaultPerSide };
  for (const line of lines) {
    const change = String(line || '').replace(/\u2212/g, '-').match(/^([+-]?\d+) (Prefix|Suffix) Modifiers? allowed$/i);
    if (change) limits[change[2].toLowerCase()] += Number(change[1]);
  }
  return { maxPrefixes: Math.max(0, limits.prefix), maxSuffixes: Math.max(0, limits.suffix) };
}

/**
 * Evaluates PoE2 item stack count, high-value mods worth checking on Trade,
 * and open crafting slots (Exalt/Omen slam potential on Rares).
 */
function evaluateItemCraftAndValue(parsedItem) {
  if (!parsedItem) {
    return { stackCount: 1, highValueMods: [], craftHint: null };
  }
  const stackCount = parseStackCount(parsedItem.stackSize);
  const highValueMods = [];
  const mods = parsedItem.mods || [];

  for (let i = 0; i < mods.length; i++) {
    const m = mods[i];
    if (m.type === 'rune') continue;
    const hit = HIGH_VALUE_MOD_RULES.find((r) => r.re.test(m.text || ''));
    if (hit) {
      highValueMods.push({ modIndex: i, tag: hit.tag });
    }
  }

  let craftHint = null;
  const isJewel = /jewel/i.test(parsedItem.itemClass || parsedItem.baseType || '');
  if (parsedItem.rarity === 'Rare' && !parsedItem.isWaystone && !parsedItem.unidentified && (isJewel || equipmentCategory(parsedItem.itemClass))) {
    const explicitMods = mods.filter((m) => m.type === 'explicit' || m.type === 'fractured' || m.type === 'desecrated' || m.type === 'crafted');
    // Count verified affix GROUPS (so a 2-line hybrid prefix/suffix under one { Prefix/Suffix Modifier } header counts as 1 affix, not 2!)
    const seenGroups = new Set();
    const countedAffixes = [];
    for (const m of explicitMods) {
      if (m.craftGroup !== null && m.craftGroup !== undefined) {
        if (seenGroups.has(m.craftGroup)) continue;
        seenGroups.add(m.craftGroup);
      }
      countedAffixes.push(m);
    }
    const explicitCount = countedAffixes.length;
    // A plain copy has no headers. It does not say which lines belong to one modifier, so its count is an estimate.
    const exact = explicitMods.every((m) => m.craftGroup !== null && m.craftGroup !== undefined);
    const { maxPrefixes, maxSuffixes } = affixLimits(mods.map((m) => m.text), isJewel ? 2 : 3);
    const maxSlots = maxPrefixes + maxSuffixes;
    const openSlots = Math.max(0, maxSlots - explicitCount);

    const hasExactAffixes = countedAffixes.some((m) => m.affix === 'prefix' || m.affix === 'suffix');
    const prefixCount = countedAffixes.filter((m) => m.affix === 'prefix').length;
    const suffixCount = countedAffixes.filter((m) => m.affix === 'suffix').length;
    const exactBreakdown = hasExactAffixes
      ? ` (${prefixCount}/${maxPrefixes}P · ${suffixCount}/${maxSuffixes}S)`
      : '';
    const lineCount = `${explicitCount} modifier line${explicitCount === 1 ? '' : 's'}`;
    const modCount = exact ? `${explicitCount}/${maxSlots} mods${exactBreakdown}` : lineCount;
    const locked = parsedItem.corrupted ? 'Corrupted' : parsedItem.sanctified ? 'Sanctified' : parsedItem.unmodifiable ? 'Unmodifiable' : '';

    if (parsedItem.mirrored) {
      craftHint = {
        explicitCount,
        exact,
        maxSlots,
        openSlots: 0,
        tone: 'muted',
        summary: `Mirrored (${modCount} — cannot be modified or crafted)`,
      };
    } else if (locked) {
      craftHint = {
        explicitCount,
        exact,
        maxSlots,
        openSlots: 0,
        tone: 'muted',
        summary: `${locked} (${modCount} — cannot craft further)`,
      };
    } else if (openSlots > 0) {
      craftHint = {
        explicitCount,
        exact,
        maxSlots,
        openSlots,
        tone: 'craftable',
        summary: exact
          ? `${explicitCount}/${maxSlots} Mods${exactBreakdown} · ${openSlots} Open Craft Slot${openSlots > 1 ? 's' : ''} (Exalt / Omen slam potential!)`
          : `${lineCount} · about ${openSlots} of ${maxSlots} craft slots open (one modifier can fill two lines)`,
      };
    } else {
      craftHint = {
        explicitCount,
        exact,
        maxSlots,
        openSlots: 0,
        tone: exact ? 'full' : 'muted',
        summary: exact
          ? `${explicitCount}/${maxSlots} Full Mods${exactBreakdown} (Chaos / Annul + Omen craft only)`
          : `${lineCount} · may be full, or still have an open slot (one modifier can fill two lines)`,
      };
    }
  }

  return { stackCount, highValueMods, craftHint };
}

module.exports = {
  EQUIPMENT_CATEGORIES,
  equipmentCategory,
  inferShieldCategoryFromBase,
  affixLimits,
  parseAdvancedModifierHeader,
  SHORT_ITEM_FORMAT_MESSAGE,
  parsePoe2Item,
  isLikelyPoeItem,
  looksLikeNonEnglishItem,
  isSafeWaystoneRegex,
  normalizeRawPoeItemText,
  normalizeModTemplate,
  suggestedMinimum,
  parseStackCount,
  evaluateItemCraftAndValue,
  DEFAULT_DANGER_MODS,
  evaluateWaystoneDanger,
};

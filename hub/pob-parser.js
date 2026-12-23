const zlib = require('zlib');
const MAX_POB_XML_BYTES = 2 * 1024 * 1024;

function isStructurallyValidPobXml(xmlText) {
  if (typeof xmlText !== 'string') return false;
  const s = xmlText.trim();
  if (!s) return false;
  const stack = [];
  let rootSeen = false;
  let hasBuild = false;
  let i = 0;
  const len = s.length;
  while (i < len) {
    const lt = s.indexOf('<', i);
    if (lt === -1) {
      if (s.slice(i).trim().length > 0) return false;
      break;
    }
    if (stack.length === 0 && s.slice(i, lt).trim().length > 0) {
      return false;
    }
    if (s.startsWith('<!--', lt)) {
      const end = s.indexOf('-->', lt + 4);
      if (end === -1) return false;
      i = end + 3;
      continue;
    }
    if (s.startsWith('<![CDATA[', lt)) {
      if (stack.length === 0) return false;
      const end = s.indexOf(']]>', lt + 9);
      if (end === -1) return false;
      i = end + 3;
      continue;
    }
    if (s.startsWith('<?', lt)) {
      const end = s.indexOf('?>', lt + 2);
      if (end === -1) return false;
      i = end + 2;
      continue;
    }
    if (s.startsWith('<!', lt)) {
      return false;
    }
    if (s.startsWith('</', lt)) {
      const end = s.indexOf('>', lt + 2);
      if (end === -1) return false;
      const rawClose = s.slice(lt + 2, end);
      if (rawClose.includes('<')) return false;
      const closeName = rawClose.trim();
      if (!/^[A-Za-z_][\w:.-]*$/.test(closeName)) return false;
      if (stack.length === 0 || stack[stack.length - 1] !== closeName) return false;
      stack.pop();
      i = end + 1;
      continue;
    }
    // Opening or self-closing tag
    let j = lt + 1;
    let nameEnd = j;
    while (nameEnd < len && /[A-Za-z0-9_:.-]/.test(s[nameEnd])) nameEnd += 1;
    const tagName = s.slice(j, nameEnd);
    if (!/^[A-Za-z_][\w:.-]*$/.test(tagName)) return false;
    j = nameEnd;
    let quote = null;
    let tagClose = -1;
    while (j < len) {
      const ch = s[j];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '<') {
        return false;
      } else if (ch === '>') {
        tagClose = j;
        break;
      }
      j += 1;
    }
    if (tagClose === -1 || quote !== null) return false;
    const rawAttrPart = s.slice(nameEnd, tagClose);
    const trimmedAttr = rawAttrPart.trim();
    const selfClosing = trimmedAttr.endsWith('/');
    const attrsOnly = selfClosing ? trimmedAttr.slice(0, -1).trim() : trimmedAttr;
    // Require strict well-formed XML attributes (quoted with "..." or '...' — reject unquoted attributes like level=50!)
    if (attrsOnly.length > 0) {
      if (rawAttrPart.length > 0 && !/\s/.test(rawAttrPart[0]) && !(trimmedAttr === '/')) return false;
      let aPos = 0;
      const aLen = attrsOnly.length;
      while (aPos < aLen) {
        while (aPos < aLen && /\s/.test(attrsOnly[aPos])) aPos += 1;
        if (aPos >= aLen) break;
        const aNameStart = aPos;
        while (aPos < aLen && /[A-Za-z0-9_:.-]/.test(attrsOnly[aPos])) aPos += 1;
        const aName = attrsOnly.slice(aNameStart, aPos);
        if (!/^[A-Za-z_][\w:.-]*$/.test(aName)) return false;
        while (aPos < aLen && /\s/.test(attrsOnly[aPos])) aPos += 1;
        if (aPos >= aLen || attrsOnly[aPos] !== '=') return false;
        aPos += 1;
        while (aPos < aLen && /\s/.test(attrsOnly[aPos])) aPos += 1;
        if (aPos >= aLen || (attrsOnly[aPos] !== '"' && attrsOnly[aPos] !== "'")) return false;
        const qChar = attrsOnly[aPos];
        aPos += 1;
        const qEnd = attrsOnly.indexOf(qChar, aPos);
        if (qEnd === -1) return false;
        if (attrsOnly.slice(aPos, qEnd).includes('<')) return false;
        aPos = qEnd + 1;
        if (aPos < aLen && !/\s/.test(attrsOnly[aPos])) return false;
      }
    }
    if (stack.length === 0) {
      if (rootSeen) return false;
      if (tagName !== 'PathOfBuilding2') return false;
      rootSeen = true;
    }
    if (tagName === 'Build') hasBuild = true;
    if (!selfClosing) stack.push(tagName);
    i = tagClose + 1;
  }
  return rootSeen && hasBuild && stack.length === 0;
}

function isPob2BuildXml(xmlText) {
  return typeof xmlText === 'string' && Buffer.byteLength(xmlText, 'utf8') <= MAX_POB_XML_BYTES &&
    !/<!DOCTYPE\b|<!ENTITY\b|<Accounts\b|\b(?:accessToken|refreshToken|lastToken|lastRefreshToken|sessionId|poesessid|clientSecret|password)\s*=/i.test(xmlText) &&
    isStructurallyValidPobXml(xmlText);
}

const CANONICAL_ACT_RESISTANCE_LEVEL_THRESHOLDS = [17, 32, 45, 55, 61, 66];

const FOCUS_LABELS = {
  1: 'Max Damage (Glass Cannon)',
  2: 'Heavy Damage',
  3: 'Damage-Leaning',
  4: 'Balanced (Damage + Defense)',
  5: 'Defense-Leaning',
  6: 'Heavy Defense',
  7: 'Max Tankiness (Hardcore / Bossing)',
};

const BUDGET_TIERS = [
  { id: '<20 ex', label: 'Starter (< 20 Exalted)' },
  { id: '20-100 ex', label: 'Budget (20–100 Exalted)' },
  { id: '1-5 div', label: 'Mid-Tier (1–5 Divines)' },
  { id: '5-20 div', label: 'Endgame (5–20 Divines)' },
  { id: '20+ div', label: 'High Investment (20+ Divines)' },
];

const PERMANENT_SWAPPABLE_BUFFS = [
  {
    id: 'act1-permanent',
    name: 'Act 1 — Permanent Campaign Buffs (+Cold Res, +Life, +Spirit)',
    swappable: false,
    location: 'Clearfell (Beira) · Freythorn (King in the Mists) · Ogham Manor (Candlemass)',
    options: [
      { label: '+10% Cold Resistance (Head of the Winter Wolf)', bestFor: 'cold', note: 'Defeat Beira of the Rotten Pack in Clearfell.' },
      { label: '+30 Maximum Spirit (Gembloom Skull)', bestFor: 'spirit', note: 'Defeat The King in the Mists in Freythorn.' },
      { label: '+20 Maximum Life (Essence of Life)', bestFor: 'life', note: 'Defeat Candlemass, the Living Rite in Ogham Manor.' },
    ],
  },
  {
    id: 'act2-medallion',
    name: 'Act 2 — Ancient Vows (Valley of the Titans)',
    swappable: true,
    location: 'Kabala + Sun Clan Relics · Respec anytime from your Passive Skill screen in 1.0!',
    options: [
      { label: '+1 Charm Slot + 30% Increased Charm Charges Gained', bestFor: 'defense', note: 'Best for fast Freeze/Stun/Resist Charm uptime during mapping & bosses.' },
      { label: '+1 Charm Slot + 30% Increased Charm Effect Duration', bestFor: 'duration', note: 'Pick for longer immunity windows against tough boss ailments.' },
    ],
  },
  {
    id: 'act3-venom-draught',
    name: "Act 3 — Servi's Venom Draught",
    swappable: false,
    location: 'The Venom Crypts → turn in to Servi · Verify respec availability in-game before locking your choice!',
    options: [
      { label: '+25% Increased Stun Threshold', bestFor: 'stun', note: 'Great for melee / low-Life ES builds that get interrupted.' },
      { label: '+30% Increased Elemental Ailment Threshold', bestFor: 'defense', note: 'Strongest all-around defensive pick against Freeze, Shock & Ignite.' },
      { label: '+25% Increased Mana Regeneration Rate', bestFor: 'mana', note: 'Best for casters & heavy Mana spenders.' },
    ],
  },
  {
    id: 'act4-halls-tattoos',
    name: 'Act 4 — Halls of the Dead (3 Ancestral Tattoos)',
    swappable: true,
    location: 'Halls of the Dead · All 3 tattoos are respeccable on your Passive Skill screen in 1.0!',
    options: [
      { label: 'Ngamahu: +5 Strength OR +5% Fire Resistance', bestFor: 'fire', note: 'Take +5% Fire Res unless you need Strength for gear/gems.' },
      { label: 'Tasalio: +5 Intelligence OR +5% Cold Resistance', bestFor: 'cold', note: 'Take +5% Cold Res unless you need Intelligence for ES/gems.' },
      { label: 'Tawhoa: +5 Dexterity OR +5% Lightning Resistance', bestFor: 'lightning', note: 'Take +5% Lightning Res unless you need Dexterity for gear/gems.' },
    ],
  },
  {
    id: 'act4-karui-lesson',
    name: 'Act 4 — Tribal Medicine / Shark Fin (Kaimana)',
    swappable: true,
    location: 'Whakapanu Shark Fin → Kaimana (Ngakanu / Kingsmarch) · Swappable on Passive Skill screen!',
    options: [
      { label: "Kaom's Lesson: +30% Increased Armour, Evasion & Energy Shield", bestFor: 'defense', note: 'Huge flat defense multiplier for almost every build.' },
      { label: "Rakiata's Lesson: 15% Armour to Ele, 12% Eva Deflection, 12% Faster ES Recharge", bestFor: 'hybrid', note: 'Strong mitigation pick for Armour/Evasion/ES endgame setups.' },
    ],
  },
  {
    id: 'act4-goddess',
    name: 'Act 4 — Goddess of Justice (Flask Recovery)',
    swappable: true,
    location: 'Abandoned Prison (Chapel Key + Forael) · Swappable anytime on Passive Skill screen!',
    options: [
      { label: '+30% Increased Life Recovery from Flasks', bestFor: 'life', note: 'Best default for Life & Hybrid builds.' },
      { label: '+30% Increased Mana Recovery from Flasks', bestFor: 'mana', note: 'Best for Mind over Matter / Archmage / heavy Mana spenders.' },
    ],
  },
  {
    id: 'act5-act6-permanent',
    name: 'Acts 5 & 6 — Oriath Permanent Buffs (+5% Life, +40 Spirit, +8 Skill Pts)',
    swappable: false,
    location: 'Act 5: The Cisterns, Blighted Crypt, Grand Arena, Den of Pleasure · Act 6: Oriana\'s Dream & Ziggurat Refuge',
    options: [
      { label: '+5% Increased Maximum Life (Mysterious Vial)', bestFor: 'life', note: 'Act 5 — The Cisterns ("Restoring the Supply", turn in to Elwynian).' },
      { label: '+40 Maximum Spirit (Gemcrust Skull)', bestFor: 'spirit', note: 'Act 5 — Blighted Crypt ("The Blighted", defeat Blighted Revulsion).' },
      { label: '+8 Weapon Set Passive Points (4 Books of Specialisation)', bestFor: 'damage', note: 'Act 5 Grand Arena (Thrax), Den of Pleasure (Armando), Act 6 Oriana\'s Dream & The Beast (Doryani).' },
    ],
  },
];

const EXPEDITION_SPECIAL_RUNES = [
  {
    name: "Countess Seske's Rune of Archery",
    source: 'Expedition / Logbooks (Lvl 50+)',
    slot: 'Bow',
    weaponTypes: ['bow'],
    tags: ['attack', 'projectile', 'bow'],
    effect: 'Bow Attacks fire 1 additional Arrow (Bonded: +20% Projectile Speed)',
    bestFor: 'Bow & Projectile Attack builds',
  },
  {
    name: "Thane Leld's Rune of Spring",
    source: 'Expedition / Logbooks (Lvl 50+)',
    slot: 'Martial Weapon',
    weaponTypes: ['martial'],
    tags: ['attack', 'lightning', 'shock'],
    effect: 'Adds 1 to 60 Lightning Damage against Shocked Enemies (Bonded: +2% Max Lightning Res)',
    bestFor: 'Lightning Spear, Bow, Quarterstaff & Shock Attack builds',
  },
  {
    name: "Thane Grannell's Rune of Mastery",
    source: 'Expedition / Logbooks (Lvl 50+)',
    slot: 'Gloves',
    weaponTypes: ['any'],
    tags: ['lightning', 'cold', 'shock', 'freeze', 'ailment'],
    effect: '+30% Magnitude of Non-Damaging Ailments like Shock & Freeze (Bonded: +15% Ele Ailment Duration)',
    bestFor: 'Lightning / Cold / Shock & Freeze builds',
  },
  {
    name: "Courtesan Mannan's Rune of Cruelty",
    source: 'Expedition / Logbooks (Lvl 50+)',
    slot: 'Gloves',
    weaponTypes: ['any'],
    tags: ['fire', 'chaos', 'dot', 'ignite', 'bleed', 'poison'],
    effect: '+20% Magnitude of Damaging Ailments like Ignite, Bleed & Poison (Bonded: +15% Duration)',
    bestFor: 'Ignite / Bleed / Poison DoT builds',
  },
  {
    name: "Thane Girt's Rune of Wildness",
    source: 'Expedition / Logbooks (Lvl 50+)',
    slot: 'Wand / Staff',
    weaponTypes: ['wand', 'staff'],
    tags: ['spell', 'projectile'],
    effect: '25% chance for Spells to fire 2 additional Projectiles (Bonded: Rage grants Spell Damage)',
    bestFor: 'Projectile Spellcasters',
  },
  {
    name: "Hedgewitch Assandra's Rune of Wisdom",
    source: 'Expedition / Endgame Socketables',
    slot: 'Wand / Staff',
    weaponTypes: ['wand', 'staff'],
    tags: ['spell'],
    effect: '+1 to Level of all Spell Skills',
    bestFor: 'Spellcasters scaling Gem Levels',
  },
  {
    name: "Thane Myrk's Rune of Summer",
    source: 'Expedition / Logbooks (Lvl 50+)',
    slot: 'Martial Weapon',
    weaponTypes: ['martial'],
    tags: ['attack', 'fire', 'ignite'],
    effect: 'Adds 23–34 Fire Damage to Attacks vs Ignited Enemies (Bonded: +2% Max Fire Res)',
    bestFor: 'Fire Attack / Ignite Melee, Spear & Crossbow builds',
  },
  {
    name: "Lady Hestra's Rune of Winter",
    source: 'Expedition / Logbooks (Lvl 50+)',
    slot: 'Martial Weapon',
    weaponTypes: ['martial'],
    tags: ['attack', 'cold', 'freeze'],
    effect: 'Adds 19 to 28 Cold Damage against Chilled Enemies (Bonded: +2% Max Cold Res)',
    bestFor: 'Cold Attack / Freeze Spear, Quarterstaff & Bow builds',
  },
  {
    name: "Saqawal's Rune of the Sky",
    source: 'Endgame Socketables (Lvl 50+)',
    slot: 'Martial Weapon',
    weaponTypes: ['martial'],
    tags: ['attack', 'lightning', 'fire', 'cold'],
    effect: 'Gain 5% of Damage as Extra Damage of all Elements',
    bestFor: 'Elemental & Trinity Attack builds (Spear, Bow, Quarterstaff, Crossbow)',
  },
  {
    name: "Fenumus' Rune of Agony",
    source: 'Expedition / Endgame Socketables (Lvl 50+)',
    slot: 'Weapon',
    weaponTypes: ['any_weapon'],
    tags: ['chaos', 'physical', 'attack', 'spell'],
    effect: 'Gain 13% of Damage as Extra Chaos Damage',
    bestFor: 'High-hit Physical, Elemental & Chaos endgame builds',
  },
  {
    name: "Fenumus' Rune of Spinning",
    source: 'Expedition / Endgame Socketables (Lvl 50+)',
    slot: 'Gloves',
    weaponTypes: ['any'],
    tags: ['spell', 'cast_speed'],
    effect: '+8% Increased Cast Speed',
    bestFor: 'Spellcasters needing faster cast speed',
  },
  {
    name: "Fenumus' Rune of Draining",
    source: 'Expedition / Endgame Socketables (Lvl 50+)',
    slot: 'Gloves',
    weaponTypes: ['any'],
    tags: ['chaos', 'wither'],
    effect: '20% increased Withered Magnitude',
    bestFor: 'Chaos & Wither DoT builds',
  },
  {
    name: 'Soul Core of Citaqualotl',
    source: 'Trial of Chaos (Ultimatum)',
    slot: 'Martial Weapon / Armour',
    weaponTypes: ['any'],
    tags: ['attack', 'lightning', 'fire', 'cold', 'ele_res'],
    effect: 'Weapon: 40% increased Elemental Damage with Attacks · Armour: +6% to all Elemental Resistances',
    bestFor: 'Elemental Attack builds & capping All Elemental Resistances',
  },
  {
    name: 'Soul Core of Azcapa',
    source: 'Trial of Chaos (Ultimatum)',
    slot: 'Martial Weapon / Gloves',
    weaponTypes: ['any'],
    tags: ['spirit'],
    effect: 'Weapon: +15 to Spirit · Gloves: 10% increased Quantity of Gold Dropped by Slain Enemies',
    bestFor: 'Spirit-tight Aura / Meta builds & Gold farming',
  },
  {
    name: 'Soul Core of Tacati',
    source: 'Trial of Chaos (Ultimatum)',
    slot: 'Armour / Martial Weapon',
    weaponTypes: ['any'],
    tags: ['chaos_res', 'poison', 'dot'],
    effect: 'Armour: +13% to Chaos Resistance · Weapon: 25% increased Magnitude of Poison you inflict',
    bestFor: 'Capping Chaos Resistance in Endgame Maps & Poison builds',
  },
  {
    name: 'Soul Core of Ticaba',
    source: 'Trial of Chaos (Ultimatum)',
    slot: 'Martial Weapon / Body Armour / Shield',
    weaponTypes: ['any'],
    tags: ['crit', 'defense'],
    effect: 'Weapon: +5% to Critical Damage Bonus · Body Armour/Shield: Hits against you have 50% reduced Critical Damage Bonus',
    bestFor: 'Crit builds & Endgame Crit survivability',
  },
  {
    name: 'Soul Core of Jiquani',
    source: 'Trial of Chaos (Ultimatum)',
    slot: 'Body Armour / Martial Weapon',
    weaponTypes: ['any'],
    tags: ['life'],
    effect: 'Body Armour: 5% increased maximum Life · Weapon: Recover 5% of maximum Life on Kill',
    bestFor: 'Life builds & fast map sustain',
  },
  {
    name: 'Soul Core of Zalatl',
    source: 'Trial of Chaos (Ultimatum)',
    slot: 'Helmet / Martial Weapon',
    weaponTypes: ['any'],
    tags: ['mana', 'spell'],
    effect: 'Helmet: 5% increased maximum Mana · Weapon: Recover 4% of maximum Mana on Kill',
    bestFor: 'Archmage / Mind over Matter & heavy Mana spenders',
  },
  {
    name: "Atmohua's Soul Core of Retreat",
    source: 'Trial of Chaos (Ultimatum · Lvl 50+)',
    slot: 'Body Armour / Focus',
    weaponTypes: ['focus', 'caster'],
    tags: ['es'],
    effect: 'Body Armour: 40% increased Energy Shield from Equipped Focus · Focus: 30% increased ES from Equipped Body Armour',
    bestFor: 'Energy Shield Focus casters',
  },
];

// Exact PoB2 Data/QuestRewards.lua -> kb/campaign_zones.json permanent reward ID mapping.
// PoB2 boolean quest rewards use defaultState = true and ONLY write <Input boolean="false" .../> when MISSING!
const POB2_BOOLEAN_QUEST_BUFF_MAP = {
  'questAct 1ClearfellBeira': 'a1_beira_cold',
  'questAct 1FreythornKing In The Mists': 'a1_king_spirit',
  'questAct 1Ogham ManorCandlemass': 'a1_candlemass_life',
  'questAct 2Spires of DesharSisters of Garukhan Shrine': 'a2_garukhan_light',
  'questAct 3Azak BogIgnagduk': 'a3_ignagduk_spirit',
  "questAct 3Jiquani's MachinariumBlackjaw": 'a3_blackjaw_fire',
  'questAct 4Eye of HinekoraSilent Hall': 'a4_navali_mana',
  'questInterlude 2Khari CrossingMolten Shrine': 'a5_cisterns_life',
  'questInterlude 3Kriar VillageLythara': 'a5_blighted_spirit',
};

const POB2_CHOICE_QUEST_BUFF_MAP = {
  'questAct 2Valley of the TitansMedallion': 'a2_titan_altar',
  'questAct 3Venom CryptsVenom Draught': 'a3_venom_draught',
  'questAct 4Eye of HinekoraTribal Medicine': 'a4_shark_fin_lesson',
  'questAct 4Abandoned PrisonGoddess of Justice': 'a4_justice_flask',
};

// Grouped choice quests that require ALL sub-choices to be selected before marking the combined tracker item complete
const POB2_GROUPED_CHOICE_QUEST_BUFFS = {
  a4_tattoo_shrines: [
    "questAct 4Halls Of The DeadTawhoa's Test",
    "questAct 4Halls Of The DeadTasalio's Test",
    "questAct 4Halls Of The DeadNgamahu's Test",
  ],
};

function stripXmlComments(xmlText = '') {
  return String(xmlText || '').replace(/<!--[\s\S]*?-->/g, '');
}

function extractActiveConfigSetInner(xmlText = '') {
  const cleanXml = stripXmlComments(xmlText);
  if (!cleanXml || !cleanXml.includes('<Config')) return null;
  const cfgMatch = cleanXml.match(/<Config\b([^>]*)>([\s\S]*?)<\/Config>/i);
  if (!cfgMatch) return null;
  const cfgAttrs = parseAttrs(cfgMatch[1]);
  const activeId = cfgAttrs.activeConfigSet || '1';
  let hasActiveSet = false;
  let activeSetInner = '';
  let hasAnySet = false;
  let firstSetInner = '';
  // Match BOTH self-closing (<ConfigSet id="1"/>) AND paired (<ConfigSet id="1">...</ConfigSet>) sets
  // so an explicitly empty active ConfigSet never inherits rewards from an inactive set!
  const setRe = /<ConfigSet\b([^>]*?)(?:\/>|>([\s\S]*?)<\/ConfigSet>)/gi;
  let sm;
  while ((sm = setRe.exec(cfgMatch[2]))) {
    const sa = parseAttrs(sm[1]);
    const inner = sm[2] || '';
    if (!hasAnySet) {
      hasAnySet = true;
      firstSetInner = inner;
    }
    if (sa.id === activeId) {
      hasActiveSet = true;
      activeSetInner = inner;
      break;
    }
  }
  const hasConfigSet = hasActiveSet || hasAnySet;
  const setInner = hasActiveSet ? activeSetInner : (hasAnySet ? firstSetInner : null);
  return { cfgInner: cfgMatch[2], setInner, hasConfigSet };
}

function extractPobQuestRewards(xmlText = '', level = 1, { hasCharacterName = false } = {}) {
  const cfg = extractActiveConfigSetInner(xmlText);
  if (!cfg || !cfg.hasConfigSet) {
    return { detected: false, collectedIds: [], missingIds: [], choices: {}, partialGroups: {} };
  }
  const setInner = cfg.setInner || '';
  const inputsByName = new Map();
  let booleanFalseCount = 0;
  let booleanTrueCount = 0;
  const inputRe = /<Input\b([^>]*)\/>/gi;
  let im;
  while ((im = inputRe.exec(setInner))) {
    const ia = parseAttrs(im[1]);
    if (!ia.name) continue;
    inputsByName.set(ia.name, ia);
    if (Object.prototype.hasOwnProperty.call(POB2_BOOLEAN_QUEST_BUFF_MAP, ia.name)) {
      if (String(ia.boolean || '').toLowerCase() === 'false') booleanFalseCount += 1;
      else if (String(ia.boolean || '').toLowerCase() === 'true') booleanTrueCount += 1;
    }
  }

  const collected = new Set();
  const missing = new Set();
  const choices = {};
  const partialGroups = {};

  // Single choice quests: PoB2 writes <Input string="ChoiceLabel" name="quest..."/> when selected.
  for (const [pobKey, rewardId] of Object.entries(POB2_CHOICE_QUEST_BUFF_MAP)) {
    const inp = inputsByName.get(pobKey);
    if (inp && typeof inp.string === 'string' && inp.string.trim() && inp.string.trim().toLowerCase() !== 'none') {
      collected.add(rewardId);
      choices[rewardId] = inp.string.trim();
    }
  }

  // Grouped choice quests (e.g. Act 4 Halls of the Dead requires ALL 3 tattoos before marking a4_tattoo_shrines complete!)
  for (const [rewardId, keys] of Object.entries(POB2_GROUPED_CHOICE_QUEST_BUFFS)) {
    const selectedVals = [];
    for (const k of keys) {
      const inp = inputsByName.get(k);
      if (inp && typeof inp.string === 'string' && inp.string.trim() && inp.string.trim().toLowerCase() !== 'none') {
        selectedVals.push(inp.string.trim());
      }
    }
    if (selectedVals.length === keys.length) {
      collected.add(rewardId);
      choices[rewardId] = selectedVals.join(' · ');
    } else {
      if (selectedVals.length > 0) {
        partialGroups[rewardId] = { count: selectedVals.length, total: keys.length, selected: selectedVals };
      }
      if (booleanFalseCount > 0 || hasCharacterName) {
        missing.add(rewardId);
      }
    }
  }

  // Boolean stat-based quests: PoB2 defaultState is true, so PoB2 omits them when COLLECTED
  // and writes boolean="false" when NOT collected.
  // Strict provenance guard: NEVER infer omitted quests as collected from a blank planner export or a single manually toggled choice!
  // Only trust omitted boolean quests when either:
  // (a) at least 1 boolean quest* <Input boolean="false"/> exists (proving ImportQuestRewardConfig ran), OR
  // (b) XML has a real imported characterName AND level >= 65 (endgame character who genuinely collected all 9!).
  const buildMatch = xmlText.match(/<Build\b([^>]*)>/i);
  const bAttrs = buildMatch ? parseAttrs(buildMatch[1]) : {};
  const xmlHasCharName = Boolean(
    hasCharacterName ||
    (bAttrs.characterName && String(bAttrs.characterName).trim()) ||
    /<Import\b[^>]*lastAccountHash="[^"]+"/i.test(xmlText)
  );
  const trustOmittedAsCollected = booleanFalseCount >= 1 || (xmlHasCharName && Number(level || 1) >= 65);
  for (const [pobKey, rewardId] of Object.entries(POB2_BOOLEAN_QUEST_BUFF_MAP)) {
    const inp = inputsByName.get(pobKey);
    if (inp && String(inp.boolean || '').toLowerCase() === 'false') {
      missing.add(rewardId);
    } else if (inp && String(inp.boolean || '').toLowerCase() === 'true') {
      collected.add(rewardId);
    } else if (trustOmittedAsCollected) {
      collected.add(rewardId);
    }
  }

  return {
    detected: trustOmittedAsCollected || booleanTrueCount > 0 || collected.size > 0 || missing.size > 0,
    collectedIds: Array.from(collected),
    missingIds: Array.from(missing),
    choices,
    partialGroups,
  };
}

function detectEquippedWeaponProfile(build) {
  const eq = build?.equipped || {};
  const w1 = eq['Weapon 1'] || eq['Main Hand'] || null;
  const w2 = eq['Weapon 2'] || eq['Off Hand'] || null;
  const types = new Set();
  const labels = [];

  const classifyItem = (it) => {
    if (!it) return;
    const text = `${it.baseType || ''} ${it.name || ''}`.toLowerCase();
    if (!text.trim()) return;
    if (/crossbow/i.test(text)) { types.add('crossbow'); types.add('martial'); labels.push('Crossbow'); }
    else if (/bow\b/i.test(text) && !/crossbow/i.test(text)) { types.add('bow'); types.add('martial'); labels.push('Bow'); }
    else if (/quarterstaff|warstaff/i.test(text)) { types.add('quarterstaff'); types.add('martial'); labels.push('Quarterstaff'); }
    else if (/staff\b/i.test(text)) { types.add('staff'); types.add('caster'); labels.push('Staff'); }
    else if (/spear|glaive|pike\b|halberd|harpoon|trident|javelin/i.test(text)) { types.add('spear'); types.add('martial'); labels.push('Spear'); }
    else if (/wand/i.test(text)) { types.add('wand'); types.add('caster'); labels.push('Wand'); }
    else if (/sceptre/i.test(text)) { types.add('sceptre'); types.add('caster'); labels.push('Sceptre'); }
    else if (/talisman/i.test(text)) { types.add('talisman'); types.add('martial'); labels.push('Talisman'); }
    else if (/hammer|mace|maul|club|flail|warpick|pick\b|sledge|morning star/i.test(text)) { types.add('mace'); types.add('martial'); labels.push('Mace'); }
    else if (/sword|blade|rapier/i.test(text)) { types.add('sword'); types.add('martial'); labels.push('Sword'); }
    else if (/axe\b|cleaver/i.test(text)) { types.add('axe'); types.add('martial'); labels.push('Axe'); }
    else if (/claw/i.test(text)) { types.add('claw'); types.add('martial'); labels.push('Claw'); }
    else if (/dagger/i.test(text)) { types.add('dagger'); types.add('martial'); labels.push('Dagger'); }
    else if (/quiver/i.test(text)) { types.add('quiver'); labels.push('Quiver'); }
    else if (/buckler|shield/i.test(text)) { types.add('shield'); labels.push('Shield/Buckler'); }
    else if (/focus/i.test(text)) { types.add('focus'); types.add('caster'); labels.push('Focus'); }
  };

  classifyItem(w1);
  classifyItem(w2);

  // Also infer weapon hint from main skill name only if NO weapon item was imported at all
  const skillText = [
    build?.mainSkillName || '',
    ...(Array.isArray(build?.selectedMainSkills) ? build.selectedMainSkills : []),
    ...(build?.skills || []).filter((s) => s.enabled).map((s) => `${s.activeSkill?.name || ''} ${(s.supports || []).map((g) => g.name).join(' ')}`),
  ].join(' ').toLowerCase();

  if (types.size === 0) {
    if (/\bspear\b|\blightning spear\b|\bglacial lance\b/.test(skillText)) { types.add('spear'); types.add('martial'); labels.push('Spear'); }
    else if (/\barrow\b|\brain of arrows\b|(?:^|[\s-])[a-z]*bow\b/.test(skillText)) { types.add('bow'); types.add('martial'); labels.push('Bow'); }
    else if (/\bbolt\b|\bgrenade\b|crossbow\b/.test(skillText)) { types.add('crossbow'); types.add('martial'); labels.push('Crossbow'); }
  }

  return {
    types,
    hasAnyWeapon: Boolean(w1 || w2 || types.size > 0),
    isMartial: types.has('martial'),
    isCaster: types.has('caster') || types.has('wand') || types.has('staff'),
    summary: Array.from(new Set(labels)).join(' + ') || 'Equipped Setup',
    skillText,
  };
}

function filterExpeditionRunesForBuild(build, { eff = null, focusTick = 4, isCi = null, pobLab = null } = {}) {
  const s = buildEffectiveBuildStats(build, pobLab).stats || {};
  const level = Number(build?.level || 1);
  const wp = detectEquippedWeaponProfile(build);
  const skillText = wp.skillText;
  // Inspect ONLY offensive weapon/damage mods (NEVER defensive elemental resistance affixes!) so a pure Physical build wearing Lightning Res rings doesn't get Shock/Lightning runes!
  const offensiveGearText = Object.values(build?.equipped || {})
    .flatMap((it) => it?.mods || [])
    .filter((m) => !/\bresistance\b/i.test(String(m || '')) && /(?:damage|shock|ignite|freeze|chill|bleed|poison|wither|spell|attack|skill)/i.test(String(m || '')))
    .join(' ')
    .toLowerCase();
  const fullText = `${skillText} ${offensiveGearText}`;

  const wantsLightning = /lightning|shock|spark|arc\b|storm|galvanic|volt|tempest|electrocute/.test(fullText);
  const wantsFire = /fire|ignite|flame|burn|ember|incinerate|solar|magma|detonate/.test(fullText);
  const wantsCold = /cold|freeze|chill|frost|ice\b|glacial|comet|shatter/.test(fullText);
  const wantsWither = /wither|withering presence|dark effigy|contagion|essence drain|despair|chaotic freeze/.test(fullText);
  const wantsPoison = /\bpoison\b|toxic|gas arrow|gas grenade|plague|venom|viper/.test(fullText);
  const wantsChaos = wantsWither || wantsPoison || /chaos|hexblast/.test(fullText);
  const wantsDamagingAilment = wantsPoison || /ignite|bleed|haemorrhage|burning|damaging ailment/.test(fullText);
  const wantsNonDamagingAilment = wantsLightning || wantsCold || /shock|freeze|chill|electrocute|non-damaging ailment/.test(fullText);
  const wantsSpell = wp.isCaster || /spell|cast speed|spark|arc|comet|fireball|essence drain|frostbolt|ember fusillade/.test(skillText);
  const wantsAttack = wp.isMartial || /spear|arrow|bolt|slam|strike|slash|attack|melee|bow|crossbow|quarterstaff/.test(skillText);
  const isCiBuild = isCi === true || isChaosInoculationBuild(build, pobLab);
  const wantsCrit = Number(s.critChance || 0) >= 20 || /critical|crit/.test(skillText);
  const wantsEs = isCiBuild || Number(s.energyShield || 0) >= Math.max(300, Number(s.life || 0) * 0.4);
  const wantsMana = Number(s.mana || 0) >= 800 || /archmage|mind over matter/.test(skillText);
  const uncappedEle = eff ? (eff.fireRes < eff.target || eff.coldRes < eff.target || eff.lightningRes < eff.target) : false;
  const lowChaosRes = !isCiBuild && level >= 55 && Number(s.chaosRes || 0) < 35;
  const tightSpirit = Number(s.spirit || 0) > 0 && Number(s.spirit || 0) < 120;

  const scored = [];
  for (const rune of EXPEDITION_SPECIAL_RUNES) {
    const reqTypes = Array.isArray(rune.weaponTypes) ? rune.weaponTypes : ['any'];
    // Hard weapon compatibility exclusion: never show Bow runes to non-Bow builds or Wand/Staff runes to non-Caster weapons!
    if (!reqTypes.includes('any')) {
      if (reqTypes.includes('any_weapon')) {
        if (!wp.hasAnyWeapon) continue;
      } else {
        const compatible = reqTypes.some((t) => wp.types.has(t));
        if (!compatible) continue;
      }
    }
    // Hard mechanic exclusions: never recommend mechanic-specific runes to builds that don't use that mechanic!
    if (rune.tags?.includes('cast_speed') && !wantsSpell) continue;
    if (rune.tags?.includes('wither') && !wantsWither) continue;
    if (rune.name.includes('Cruelty') && !wantsDamagingAilment) continue;
    if (rune.tags?.includes('ailment') && !wantsNonDamagingAilment) continue;
    if (rune.tags?.includes('es') && !wantsEs) continue;
    if (rune.tags?.includes('life') && isCiBuild) continue;
    if (rune.tags?.includes('mana') && !wantsMana) continue;
    if (rune.name.includes('Tacati') && !lowChaosRes && !wantsPoison) continue;
    if (rune.name.includes('Retreat') && !wp.types.has('focus')) continue;

    let score = 10;
    const reasons = [];

    if (rune.weaponTypes?.includes('bow') && wp.types.has('bow')) { score += 35; reasons.push('Matches your equipped Bow'); }
    if ((rune.weaponTypes?.includes('wand') || rune.weaponTypes?.includes('staff')) && (wp.types.has('wand') || wp.types.has('staff'))) {
      score += 28; reasons.push(`Matches your ${wp.summary}`);
    }
    if (rune.weaponTypes?.includes('martial') && wp.isMartial) { score += 16; }

    if (rune.tags?.includes('lightning') && wantsLightning) { score += 30; reasons.push('Boosts Lightning / Shock damage'); }
    if (rune.tags?.includes('fire') && wantsFire) { score += 30; reasons.push('Boosts Fire / Ignite damage'); }
    if (rune.tags?.includes('cold') && wantsCold) { score += 30; reasons.push('Boosts Cold / Freeze damage'); }
    if (rune.tags?.includes('wither') && wantsWither) { score += 32; reasons.push('Amplifies your Withered debuff'); }
    if (rune.tags?.includes('poison') && wantsPoison) { score += 28; reasons.push('Boosts your Poison magnitude'); }
    if (rune.tags?.includes('chaos') && !rune.tags?.includes('wither') && wantsChaos) { score += 28; reasons.push('Boosts Chaos scaling'); }
    if (rune.name.includes('Agony') && wp.hasAnyWeapon && (wantsAttack || wantsSpell)) { score += 18; reasons.push('Adds 13% Extra Chaos Damage to hits'); }
    if (rune.tags?.includes('dot') && !rune.tags?.includes('poison') && wantsDamagingAilment) { score += 24; reasons.push('Boosts Damaging Ailments / DoT'); }
    if (rune.tags?.includes('ailment') && wantsNonDamagingAilment) { score += 22; reasons.push('Amplifies Shock / Freeze magnitude'); }
    if (rune.tags?.includes('spell') && wantsSpell) { score += 18; reasons.push('Scales Spellcasting'); }
    if (rune.tags?.includes('attack') && wantsAttack) { score += 14; }
    if (rune.tags?.includes('crit') && wantsCrit) { score += 22; reasons.push('Scales Critical Strike builds'); }
    if (rune.tags?.includes('defense') && focusTick >= 5) { score += 16; reasons.push('Reduces incoming Critical Damage (Armour/Shield)'); }
    if (rune.tags?.includes('es') && wantsEs) { score += 22; reasons.push('Boosts Energy Shield recovery'); }
    if (rune.tags?.includes('mana') && wantsMana) { score += 20; reasons.push('Supports heavy Mana / MoM builds'); }
    if (rune.tags?.includes('life') && !wantsEs && !isCiBuild) { score += (focusTick >= 4 ? 18 : 14); reasons.push('Adds +5% Max Life (Body Armour) & Life on Kill'); }
    if (rune.tags?.includes('ele_res') && uncappedEle) { score += 26; reasons.push('Helps cap Elemental Resistances'); }
    if (rune.tags?.includes('chaos_res') && lowChaosRes) { score += 28; reasons.push(`Fixes low Chaos Res (${s.chaosRes || 0}%)`); }
    if (rune.tags?.includes('spirit') && tightSpirit) { score += 18; reasons.push('Adds extra Spirit for Auras/Meta skills'); }

    // Drop completely irrelevant off-element martial runes when the build clearly uses a different element
    const isElementSpecificRune =
      (rune.tags?.includes('fire') && !rune.tags?.includes('lightning') && !rune.tags?.includes('cold')) ||
      (rune.tags?.includes('cold') && !rune.tags?.includes('lightning') && !rune.tags?.includes('fire')) ||
      (rune.tags?.includes('lightning') && !rune.tags?.includes('fire') && !rune.tags?.includes('cold'));
    if (isElementSpecificRune) {
      const matchedEle =
        (rune.tags.includes('fire') && wantsFire) ||
        (rune.tags.includes('cold') && wantsCold) ||
        (rune.tags.includes('lightning') && wantsLightning);
      if (!matchedEle && (wantsLightning || wantsFire || wantsCold)) continue;
    }

    // Never include a rune that failed to match ANY real build signal (no bogus generic fallbacks!)
    if (!reasons.length) continue;

    scored.push({
      ...rune,
      relevanceScore: score,
      matchReason: reasons[0],
    });
  }

  scored.sort((a, b) => b.relevanceScore - a.relevanceScore);
  const top = scored.slice(0, 8).map((r, idx) => ({
    ...r,
    recommended: idx < 3 && r.relevanceScore >= 24,
  }));

  return {
    weaponSummary: wp.summary,
    items: top,
  };
}

const REMOVED_EA_BUFF_NOTE = 'Looking for the Seven Pillars of Qimah (the swappable columns from Early Access)? Those were part of the temporary Interludes and were removed in PoE 2 1.0 when Acts 5 & 6 replaced the Interludes — their Spirit & passive power moved into Acts 5–6 above.';

function decodeXmlEntities(str = '') {
  return String(str)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function parseAttrs(attrText = '') {
  const out = {};
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(attrText))) {
    out[m[1]] = decodeXmlEntities(m[2] !== undefined ? m[2] : (m[3] || ''));
  }
  return out;
}

const POB_SHARE_ALLOWED_HOSTS = new Set([
  'pobb.in',
  'www.pobb.in',
  'maxroll.gg',
  'www.maxroll.gg',
  'pob.codes',
  'www.pob.codes',
  'api.pob.codes',
  'poe.ninja',
  'www.poe.ninja',
]);

const TARGET_BUILD_GUIDE_ALLOWED_HOSTS = new Set([
  'maxroll.gg',
  'www.maxroll.gg',
  'mobalytics.gg',
  'www.mobalytics.gg',
  'pobb.in',
  'www.pobb.in',
  'pob.codes',
  'www.pob.codes',
  'api.pob.codes',
  'poe.ninja',
  'www.poe.ninja',
  'poe2.ninja',
  'www.poe2.ninja',
  'poe2db.tw',
  'www.poe2db.tw',
  'poe-vault.com',
  'www.poe-vault.com',
  'icy-veins.com',
  'www.icy-veins.com',
  'pastebin.com',
  'gist.githubusercontent.com',
  'raw.githubusercontent.com',
]);

function isPrivateOrBlockedHost(hostname = '') {
  const h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || h === '::1' || h === '0:0:0:0:0:0:0:1' || h === '::') return true;
  if (/^(?:fe[89ab][0-9a-f]|fc|fd|::ffff:)/i.test(h)) return true;
  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) {
      return true;
    }
  }
  return false;
}

async function assertHostResolvesPublic(hostname) {
  if (isPrivateOrBlockedHost(hostname)) throw new Error('Blocked private/local URL host');
  const dns = require('dns');
  const addrs = await dns.promises.lookup(hostname, { all: true });
  if (!Array.isArray(addrs) || !addrs.length) throw new Error('Could not resolve host');
  for (const a of addrs) {
    if (isPrivateOrBlockedHost(a.address)) {
      throw new Error('Blocked private/internal resolved IP address');
    }
  }
}

function tryInflatePobCodeToXml(raw = '') {
  const compact = String(raw || '').replace(/\s+/g, '');
  if (compact.length < 40 || compact.length > 1024 * 1024) return null;
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(compact)) return null;
  const cleanB64 = compact.replace(/-/g, '+').replace(/_/g, '/');
  const buf = Buffer.from(cleanB64, 'base64');
  let xml = '';
  try {
    xml = zlib.inflateSync(buf, { maxOutputLength: MAX_POB_XML_BYTES }).toString('utf8');
  } catch {
    try {
      xml = zlib.inflateRawSync(buf, { maxOutputLength: MAX_POB_XML_BYTES }).toString('utf8');
    } catch {
      return null;
    }
  }
  return isPob2BuildXml(xml) ? xml : null;
}

function parsePobShareUrl(rawUrl = '') {
  const s = String(rawUrl || '').trim();
  const pobb = s.match(/^https?:\/\/(?:www\.)?pobb\.in\/(?:pob\/)?([A-Za-z0-9_-]{4,64})(?:[/?#].*)?$/i);
  if (pobb) {
    return {
      provider: 'pobb.in',
      urls: [`https://pobb.in/${pobb[1]}/raw`, `https://pobb.in/pob/${pobb[1]}`],
    };
  }
  const maxroll = s.match(/^https?:\/\/(?:www\.)?maxroll\.gg\/poe2\/pob\/([A-Za-z0-9_-]{4,64})(?:[/?#].*)?$/i);
  if (maxroll) {
    return {
      provider: 'maxroll',
      urls: [`https://maxroll.gg/poe2/api/pob/${maxroll[1]}`],
    };
  }
  // Real PoB2 pob.codes share links use https://pob.codes/b/<id> (plus direct /<id>)
  const pobCodes = s.match(/^https?:\/\/(?:www\.)?pob\.codes\/(?:b\/|poe\/)?([A-Za-z0-9_-]{4,64})(?:[/?#].*)?$/i);
  if (pobCodes) {
    return {
      provider: 'pob.codes',
      urls: [`https://api.pob.codes/${pobCodes[1]}/raw`, `https://pob.codes/poe/${pobCodes[1]}`],
    };
  }
  // Real PoB2 poe.ninja share links use /poe2/pob/raw/<id> (or /pob/raw/<id>)
  const ninja = s.match(/^https?:\/\/(?:www\.)?poe\.ninja\/(poe2\/)?pob\/(?:raw\/)?([A-Za-z0-9_-]{4,64})(?:[/?#].*)?$/i);
  if (ninja) {
    const prefix = ninja[1] ? 'poe2/' : '';
    return {
      provider: 'poe.ninja',
      urls: [
        `https://poe.ninja/${prefix}pob/raw/${ninja[2]}`,
        `https://poe.ninja/${prefix}pob/${ninja[2]}/raw`,
      ],
    };
  }
  return null;
}

function looksLikePobCode(text = '') {
  const s = String(text || '').trim();
  if (!s || s.length < 18) return false;
  if (s.startsWith('<PathOfBuilding') || s.startsWith('<?xml')) return true;
  if (parsePobShareUrl(s)) return true;
  const compact = s.replace(/\s+/g, '');
  if (compact.length < 60) return false;
  if (/^[A-Za-z0-9+/_-]{60,}={0,2}$/.test(compact)) {
    if (/^(?:eA|eF|eJ|eN)/.test(compact)) return true;
    return Boolean(tryInflatePobCodeToXml(compact));
  }
  return false;
}

async function fetchTextWithTimeout(url, { timeoutMs = 8000, maxBytes = 2 * 1024 * 1024, allowedHosts = null } = {}) {
  let currentUrl = url;
  for (let hop = 0; hop < 3; hop += 1) {
    const u = new URL(currentUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Unsupported URL protocol');
    if (isPrivateOrBlockedHost(u.hostname)) throw new Error('Blocked private/local URL host');
    if (allowedHosts && !allowedHosts.has(u.hostname.toLowerCase())) {
      throw new Error(`Host not allowed: ${u.hostname}`);
    }
    await assertHostResolvesPublic(u.hostname);

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(currentUrl, {
        signal: ctrl.signal,
        headers: { 'User-Agent': 'poe2-companion' },
        redirect: 'manual',
      });
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        currentUrl = new URL(res.headers.get('location'), currentUrl).toString();
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const cl = Number(res.headers.get('content-length') || 0);
      if (cl > maxBytes) throw new Error('Response exceeds size limit');
      if (!res.body || typeof res.body.getReader !== 'function') {
        const txt = await res.text();
        if (Buffer.byteLength(txt, 'utf8') > maxBytes) throw new Error('Response exceeds size limit');
        return txt;
      }
      const reader = res.body.getReader();
      const chunks = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch { /* ignore */ }
          throw new Error('Response exceeds size limit');
        }
        chunks.push(Buffer.from(value));
      }
      return Buffer.concat(chunks).toString('utf8');
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('Too many redirects');
}

async function resolvePobInputToXml(rawInput = '') {
  let trimmed = String(rawInput || '').trim();
  if (!trimmed) return null;

  const shareSpec = parsePobShareUrl(trimmed);
  if (shareSpec) {
    let lastErr = null;
    let body = '';
    for (const u of shareSpec.urls) {
      try {
        body = (await fetchTextWithTimeout(u, { allowedHosts: POB_SHARE_ALLOWED_HOSTS })).trim();
        if (body) break;
      } catch (err) {
        lastErr = err;
      }
    }
    if (!body && lastErr) throw lastErr;
    if (body.startsWith('{')) {
      try {
        const parsed = JSON.parse(body);
        trimmed = String(parsed.code || parsed.pob || parsed.build || parsed.data || '').trim();
      } catch {
        trimmed = body;
      }
    } else {
      trimmed = body;
    }
  }

  if (trimmed.includes('<PathOfBuilding')) {
    return isPob2BuildXml(trimmed) ? trimmed : null;
  }
  return tryInflatePobCodeToXml(trimmed);
}

function parsePobItemBlock(rawBody = '') {
  const lines = String(rawBody || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  let rarity = 'Rare';
  let name = '';
  let baseType = '';
  let itemLevel = null;
  let quality = 0;
  let sockets = '';
  let runes = [];
  let runeSocketNames = [];
  let implicits = [];
  let expectedImplicits = 0;
  let implicitsConsumed = 0;
  let inImplicits = false;
  let corrupted = false;
  let mirrored = false;
  let prefixes = 0;
  let suffixes = 0;
  let hasAdvancedTags = false;
  const mods = [];

  for (const line of lines) {
    // Skip embedded PoB2 XML child elements such as <ModRange id="1" range="0.5"/>
    if (/^<[^>]+>$/.test(line)) {
      continue;
    }
    if (/^Rarity:\s*/i.test(line)) {
      rarity = line.replace(/^Rarity:\s*/i, '').trim();
      continue;
    }
    if (/^Item Level:\s*(\d+)/i.test(line)) {
      itemLevel = Number(RegExp.$1);
      continue;
    }
    if (/^Quality:\s*\+?(\d+)/i.test(line)) {
      quality = Number(RegExp.$1);
      continue;
    }
    if (/^Sockets:\s*/i.test(line)) {
      sockets = line.replace(/^Sockets:\s*/i, '').trim();
      continue;
    }
    if (/^Implicits:\s*(\d+)/i.test(line)) {
      expectedImplicits = Number(RegExp.$1) || 0;
      implicitsConsumed = 0;
      inImplicits = expectedImplicits > 0;
      continue;
    }
    if (/^Rune:\s*/i.test(line) || /^Soul Core:\s*/i.test(line)) {
      const rName = line.replace(/^(?:Rune|Soul Core):\s*/i, '').trim();
      if (rName && !/^none$/i.test(rName)) {
        runeSocketNames.push(rName);
      }
      continue;
    }
    if (/^(?:Twice\s+)?Corrupted$/i.test(line)) {
      corrupted = true;
      continue;
    }
    if (/^Mirrored$/i.test(line)) {
      mirrored = true;
      continue;
    }
    if (/^(?:Split|Unidentified|Sanctified|Unreleased|Allow Duplicate Variants|Elder Item|Shaper Item|Synthesised Item|Fractured Item|Desecrated)$/i.test(line)) {
      continue;
    }
    if (/^(?:Unique ID|Item Class|Item Version|Version|Selected Version|Base Type Id|Base Variant|Selected Base Variant|Selected Variant Group|LevelReq|Requires Level|Requires Class|Requirements|Variant|Selected Variant|Has Alt Variant(?:\s+(?:Two|Three|Four|Five))?|Selected Alt Variant(?:\s+(?:Two|Three|Four|Five))?|Cluster Jewel [^:]*|Crafted|Prefix|Suffix|Armour|Evasion|Energy Shield|Runic Ward|Ward|Block Chance|Spirit|Physical Damage|Elemental Damage|Chaos Damage|Attacks per Second|Critical Hit Chance|Weapon Range|Reload Time|Charm Slots|Radius|Limited to|League|Catalyst|CatalystQuality|Talisman Tier|Influence|Memory Strands|ArmourBasePercentile|EvasionBasePercentile|EnergyShieldBasePercentile|QualityBasePercentile):/i.test(line)) {
      continue;
    }
    if (!name) {
      name = line;
      continue;
    }
    if (
      !baseType &&
      !/[+\d%]/.test(line) &&
      !line.startsWith('{') &&
      !/^(?:Grants Skill|Used when|Has \d+ Charm)/i.test(line) &&
      rarity.toUpperCase() !== 'NORMAL' &&
      rarity.toUpperCase() !== 'MAGIC'
    ) {
      baseType = line;
      continue;
    }
    // Skip inactive/disabled PoB2 modifier rows completely
    if (/\{disabled\}/i.test(line)) {
      if (inImplicits && implicitsConsumed < expectedImplicits) {
        implicitsConsumed += 1;
        if (implicitsConsumed >= expectedImplicits) inImplicits = false;
      }
      continue;
    }
    // Check PoB mod tags like {crafted}, {rune}, {fractured}, {desecrated}, {tags:...}, {range:...}
    const isRuneMod = /\{rune\}/i.test(line);
    const cleaned = line.replace(/\{[^}]+\}/g, '').trim();
    if (!cleaned) continue;
    if (isRuneMod) {
      runes.push(cleaned);
      // PoB2 counts {rune} rows inside Implicits: N — consume the counter so explicit mods aren't miscounted!
      if (inImplicits && implicitsConsumed < expectedImplicits) {
        implicitsConsumed += 1;
        if (implicitsConsumed >= expectedImplicits) inImplicits = false;
      }
    } else if (inImplicits && implicitsConsumed < expectedImplicits) {
      implicits.push(cleaned);
      mods.push(cleaned);
      implicitsConsumed += 1;
      if (implicitsConsumed >= expectedImplicits) inImplicits = false;
    } else {
      mods.push(cleaned);
    }
  }

  if (!baseType) baseType = name;
  // Combine rune effect lines (prefer actual effect text; fall back to runeSocketNames if no {rune} lines present)
  const effectiveRunes = runes.length ? runes : runeSocketNames;
  const socketCount = sockets ? (sockets.match(/[SRBGWA]/gi) || []).length : 0;
  const occupiedRuneSockets = runeSocketNames.length || (runes.length ? Math.min(socketCount || runes.length, runes.length) : 0);
  // Count ONLY explicit non-implicit, non-rune mods toward the 6-affix Rare cap (0 if corrupted or mirrored)!
  const explicitModCount = Math.max(0, mods.length - implicits.length);
  const openSlots = rarity.toUpperCase() === 'RARE' && !corrupted && !mirrored ? Math.max(0, 6 - explicitModCount) : 0;

  return {
    rarity,
    name: name || baseType || 'Equipped Item',
    baseType: baseType || name || '',
    itemLevel,
    quality,
    sockets,
    socketCount,
    occupiedRuneSockets,
    runes: effectiveRunes,
    implicits,
    corrupted,
    mirrored,
    mods,
    openSlots,
    hasAdvancedTags,
    prefixes,
    suffixes,
  };
}

function extractPobConfigResistancePenalty(xmlText = '') {
  const cfg = extractActiveConfigSetInner(xmlText);
  if (!cfg) return null;
  const setInner = cfg.hasConfigSet ? (cfg.setInner || '') : cfg.cfgInner;
  const inputRe = /<Input\b([^>]*)\/>/gi;
  let im;
  while ((im = inputRe.exec(setInner))) {
    const ia = parseAttrs(im[1]);
    if (ia.name === 'resistancePenalty' && ia.number !== undefined) {
      const n = Number(ia.number);
      if (Number.isFinite(n)) return n;
    }
  }
  // PoB2 omits resistancePenalty when left on defaultIndex=7 (Endgame -60%)
  return -60;
}

function getEffectiveActResistances(build, overrideStats = null) {
  const xmlStats = build?.stats || {};
  const s = overrideStats || xmlStats;
  const level = Number(build?.level || 1);
  // Canonical PoE 2 campaign resistance boundaries matching pob_worker.lua inferCampaignActFromLevel:
  // <=16 (Act 1, 0), <=31 (Act 2, -10), <=44 (Act 3, -20), <=54 (Act 4, -30), <=60 (Act 5, -40), <=65 (Act 6, -50), >=66 (Endgame, -60)
  const actPenalty = level <= 16 ? 0 : level <= 31 ? -10 : level <= 44 ? -20 : level <= 54 ? -30 : level <= 60 ? -40 : level <= 65 ? -50 : -60;
  const target = level <= 16 ? 25 : level <= 31 ? 40 : level <= 44 ? 55 : 75;

  const cfgPenalty = Number.isFinite(build?.configResistancePenalty)
    ? Number(build.configResistancePenalty)
    : extractPobConfigResistancePenalty(build?.rawXml || '');

  // Only adjust XML fallback values when we KNOW PoB2 calculated using its default -60% Endgame penalty for a Campaign character (<=65)
  const shouldAdjust = level <= 65 && !build?.liveResAdjusted && cfgPenalty === -60;
  const offset = shouldAdjust ? (60 + actPenalty) : 0;
  const adj = (v) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? (shouldAdjust ? Math.min(75, Number(v) + offset) : Number(v)) : NaN);

  // Live PoB2 engine stats (pobLab.unbuffed/bossing) already apply exact Act penalty;
  // if a partial Lab object omits a resistance field, fall back per-element to XML instead of returning NaN!
  if (overrideStats && overrideStats !== xmlStats) {
    const pickRes = (field) => {
      const lv = s[field];
      if (lv !== null && lv !== undefined && lv !== '' && Number.isFinite(Number(lv))) return Number(lv);
      return adj(xmlStats[field]);
    };
    return {
      fireRes: pickRes('fireRes'),
      coldRes: pickRes('coldRes'),
      lightningRes: pickRes('lightningRes'),
      target,
      actPenalty,
      adjustedFromEndgameDefault: false,
    };
  }

  return {
    fireRes: adj(xmlStats.fireRes),
    coldRes: adj(xmlStats.coldRes),
    lightningRes: adj(xmlStats.lightningRes),
    target,
    actPenalty,
    adjustedFromEndgameDefault: shouldAdjust,
  };
}

function stripXmlCommentsAndNotes(xmlText = '') {
  let s = String(xmlText || '');
  // Strip XML comments linearly (never backtracking)
  let out = '';
  let i = 0;
  while (i < s.length) {
    const start = s.indexOf('<!--', i);
    if (start === -1) {
      out += s.slice(i);
      break;
    }
    out += s.slice(i, start);
    const end = s.indexOf('-->', start + 4);
    if (end === -1) break;
    i = end + 3;
  }
  // Strip <Notes>...</Notes> and CDATA sections so player notes / XML examples inside Notes can NEVER overwrite real <Build>/<PlayerStat> values!
  out = out.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');
  out = out.replace(/<Notes\b[^>]*>[\s\S]*?<\/Notes>/gi, '');
  return out;
}

function parsePobXml(xmlText = '', { characterNameHint = '', overrideCharacterName = '' } = {}) {
  if (!isPob2BuildXml(xmlText)) return null;
  // Strip XML comments, CDATA, and <Notes> before extraction so notes or commented tags can NEVER overwrite actual build stats!
  const cleanXml = stripXmlCommentsAndNotes(xmlText);

  // 1. <Build ...> attributes
  const buildMatch = cleanXml.match(/<Build\b([^>]*)>/i);
  const buildAttrs = buildMatch ? parseAttrs(buildMatch[1]) : {};

  // 2. <PlayerStat stat="..." value="..."/>
  const stats = {};
  const statRe = /<PlayerStat\b([^>]*)\/>/gi;
  let sm;
  while ((sm = statRe.exec(cleanXml))) {
    const a = parseAttrs(sm[1]);
    if (a.stat) {
      const num = Number(a.value);
      stats[a.stat] = Number.isFinite(num) ? num : a.value;
    }
  }

  // Also capture FullDPSSkill entries
  const skillDpsBreakdown = [];
  const fullDpsRe = /<FullDPSSkill\b([^>]*)\/>/gi;
  let fm;
  while ((fm = fullDpsRe.exec(cleanXml))) {
    const a = parseAttrs(fm[1]);
    if (a.stat) {
      skillDpsBreakdown.push({
        name: a.stat,
        dps: Number(a.value || 0),
        source: a.source || '',
      });
    }
  }

  // 3. <Tree> passive nodes & allocated Jewel Sockets (strictly scoped to activeSpec!)
  let passiveNodes = [];
  let treeVersion = '';
  const jewelSocketMap = [];
  const treeBlockMatch = cleanXml.match(/<Tree\b([^>]*)>([\s\S]*?)<\/Tree>/i);
  const activeSpecIdx = treeBlockMatch ? Math.max(1, Number(parseAttrs(treeBlockMatch[1]).activeSpec || 1)) : 1;
  const specSource = treeBlockMatch ? treeBlockMatch[2] : cleanXml;
  const specRe = /<Spec\b([^>]*?)\/>|<Spec\b([^>]*)>([\s\S]*?)<\/Spec>/gi;
  let spm;
  let specCount = 0;
  let chosenSpecAttrs = null;
  let chosenSpecInner = '';
  while ((spm = specRe.exec(specSource))) {
    specCount += 1;
    const attrs = parseAttrs(spm[1] !== undefined ? spm[1] : (spm[2] || ''));
    const inner = spm[3] || '';
    if (!chosenSpecAttrs || specCount === activeSpecIdx) {
      chosenSpecAttrs = attrs;
      chosenSpecInner = inner;
      if (specCount === activeSpecIdx) break;
    }
  }
  if (chosenSpecAttrs) {
    treeVersion = chosenSpecAttrs.treeVersion || '';
    if (chosenSpecAttrs.nodes) {
      passiveNodes = chosenSpecAttrs.nodes.split(',').map((n) => n.trim()).filter(Boolean);
    }
    if (chosenSpecInner) {
      const sockRe = /<Socket\b([^>]*)\/>/gi;
      let socm;
      while ((socm = sockRe.exec(chosenSpecInner))) {
        const soa = parseAttrs(socm[1]);
        if (soa.nodeId) {
          jewelSocketMap.push({ nodeId: String(soa.nodeId), itemId: String(soa.itemId || '0') });
        }
      }
    }
  }

  // 4. <Skills> -> ALL active skills, support gems, spirit gems (strictly scoped to activeSkillSet!)
  const skills = [];
  const skillsBlockMatch = cleanXml.match(/<Skills\b([^>]*)>([\s\S]*?)<\/Skills>/i);
  let skillSearchArea = skillsBlockMatch ? skillsBlockMatch[2] : cleanXml;
  if (skillsBlockMatch && /<SkillSet\b/i.test(skillSearchArea)) {
    const activeSkillSetId = parseAttrs(skillsBlockMatch[1]).activeSkillSet || '1';
    const ssRe = /<SkillSet\b([^>]*?)\/>|<SkillSet\b([^>]*)>([\s\S]*?)<\/SkillSet>/gi;
    let ssm;
    let picked = null;
    while ((ssm = ssRe.exec(skillSearchArea))) {
      const ssa = parseAttrs(ssm[1] !== undefined ? ssm[1] : (ssm[2] || ''));
      const inner = ssm[3] || '';
      if (picked === null || ssa.id === activeSkillSetId) {
        picked = inner;
        if (ssa.id === activeSkillSetId) break;
      }
    }
    if (picked !== null) skillSearchArea = picked;
  }
  const skillRe = /<Skill\b([^>]*?)\/>|<Skill\b([^>]*)>([\s\S]*?)<\/Skill>/gi;
  let skm;
  let groupIdx = 0;
  const isMetaTriggerGem = (g) => {
    const nm = String(g?.name || '').toLowerCase();
    const sid = String(g?.skillId || '').toLowerCase();
    return (
      /^meta/i.test(sid) ||
      /^cast on\b/i.test(nm) ||
      /\binvocation\b/i.test(nm) ||
      /\bblasphemy\b/i.test(nm) ||
      /\bcast when\b/i.test(nm) ||
      /\btriggers?\b/i.test(nm)
    );
  };
  const isSupportGemAttr = (ga, gName) => {
    const sid = String(ga.skillId || '');
    const gid = String(ga.gemId || '');
    if (/support/i.test(sid) || /SupportGem/i.test(gid)) return true;
    // Check explicit active gem identifiers BEFORE name heuristics so active skills ending in Roman numerals are never misclassified!
    if (/SkillGem/i.test(gid) && !/Support/i.test(gid)) return false;
    if (/Player$/i.test(sid) && !/^Support/i.test(sid)) return false;
    if (/\bsupport\b/i.test(gName)) return true;
    // PoE 2 Tiered Support Gems end in Roman numerals (e.g. "Efficiency II", "Overabundance II", "Boundless Energy II")
    if (/\s+(?:I|II|III|IV|V)$/i.test(gName)) return true;
    return null; // unknown -> infer from position
  };

  while ((skm = skillRe.exec(skillSearchArea))) {
    groupIdx += 1;
    const sa = parseAttrs(skm[1] !== undefined ? skm[1] : (skm[2] || ''));
    const inner = skm[3] || '';
    const enabled = sa.enabled !== 'false';
    const mainActiveSkill = Math.max(1, Number(sa.mainActiveSkill || 1));
    const gems = [];
    const gemRe = /<Gem\b([^>]*?)\/>|<Gem\b([^>]*)>[\s\S]*?<\/Gem>/gi;
    let gm;
    while ((gm = gemRe.exec(inner))) {
      const ga = parseAttrs(gm[1] !== undefined ? gm[1] : (gm[2] || ''));
      const gName = ga.nameSpec || ga.skillId || '';
      if (!gName) continue;
      const explicitSup = isSupportGemAttr(ga, gName);
      gems.push({
        name: gName,
        skillId: ga.skillId || '',
        gemId: ga.gemId || '',
        level: Number(ga.level || 1),
        quality: Number(ga.quality || 0),
        enabled: ga.enabled !== 'false',
        isSupport: explicitSup !== null ? explicitSup : gems.length > 0,
      });
    }
    if (gems.length) {
      const activeGems = gems.filter((g) => !g.isSupport);
      const primaryActive = activeGems[0] || gems[0];
      primaryActive.isSupport = false;
      const isMetaGroup = isMetaTriggerGem(primaryActive);
      const triggeredActiveGems = isMetaGroup
        ? gems.filter((g) => g !== primaryActive && !g.isSupport && g.enabled !== false)
        : [];
      const supportGems = gems.filter((g) => g !== primaryActive && !triggeredActiveGems.includes(g));
      const triggeredNames = triggeredActiveGems.map((g) => g.name);
      const displayLabel = isMetaGroup && triggeredNames.length
        ? `${primaryActive.name} → ${triggeredNames.join(', ')}`
        : primaryActive.name;

      skills.push({
        index: groupIdx,
        label: sa.label || primaryActive.name,
        displayLabel,
        slot: sa.slot || '',
        enabled,
        mainActiveSkill,
        isMetaGroup,
        triggeredSkills: triggeredNames,
        activeSkill: primaryActive,
        supports: supportGems,
        gems,
      });
    }
  }

  // 5. <Items> -> <Item id="..."> + <ItemSet> slots
  const itemsById = new Map();
  const itemRe = /<Item\b([^>]*)>([\s\S]*?)<\/Item>/gi;
  let im;
  while ((im = itemRe.exec(cleanXml))) {
    const ia = parseAttrs(im[1]);
    if (ia.id) {
      itemsById.set(ia.id, parsePobItemBlock(decodeXmlEntities(im[2])));
    }
  }

  const activeSetMatch = cleanXml.match(/<Items\b([^>]*)>/i);
  const activeSetId = activeSetMatch ? (parseAttrs(activeSetMatch[1]).activeItemSet || '1') : '1';
  let hasActiveSet = false;
  let activeItemSetInner = '';
  let hasAnyItemSet = false;
  let firstItemSetInner = '';
  const itemSetRe = /<ItemSet\b([^>]*?)(?:\/>|>([\s\S]*?)<\/ItemSet>)/gi;
  let ism;
  while ((ism = itemSetRe.exec(cleanXml))) {
    const isa = parseAttrs(ism[1]);
    const inner = ism[2] || '';
    if (!hasAnyItemSet) {
      hasAnyItemSet = true;
      firstItemSetInner = inner;
    }
    if (isa.id === activeSetId) {
      hasActiveSet = true;
      activeItemSetInner = inner;
      break;
    }
  }

  const equipped = {};
  const jewels = [];
  const flasks = [];
  const charms = [];
  // Distinguish an explicitly present empty active ItemSet from missing ItemSet tags so empty sets never inherit inactive gear!
  const slotSource = hasActiveSet ? activeItemSetInner : (hasAnyItemSet ? firstItemSetInner : cleanXml);
  const slotRe = /<Slot\b([^>]*)\/>/gi;
  let slm;
  while ((slm = slotRe.exec(slotSource))) {
    const sla = parseAttrs(slm[1]);
    if (!sla.name || !sla.itemId || sla.itemId === '0') continue;
    const item = itemsById.get(sla.itemId);
    if (!item) continue;
    if (/jewel/i.test(sla.name)) {
      jewels.push({ slot: sla.name, ...item });
    } else if (/flask/i.test(sla.name)) {
      flasks.push({ slot: sla.name, ...item });
    } else if (/charm/i.test(sla.name)) {
      charms.push({ slot: sla.name, ...item });
    } else {
      equipped[sla.name] = { slot: sla.name, ...item };
    }
  }
  const passiveSet = new Set(passiveNodes);
  // Populate jewels socketed directly in the passive tree (<Tree><Spec><Sockets><Socket nodeId=... itemId=.../>)
  const seenJewelItemIds = new Set(jewels.map((j) => String(j.id || '')).filter(Boolean));
  for (const sock of jewelSocketMap) {
    if (!sock.itemId || sock.itemId === '0') continue;
    if (passiveSet.size > 0 && !passiveSet.has(sock.nodeId)) continue;
    if (seenJewelItemIds.has(String(sock.itemId))) continue;
    const jItem = itemsById.get(String(sock.itemId));
    if (jItem) {
      seenJewelItemIds.add(String(sock.itemId));
      jewels.push({ slot: `Tree Jewel ${sock.nodeId}`, nodeId: sock.nodeId, ...jItem });
    }
  }
  const emptyJewelSockets = jewelSocketMap
    .filter((s) => passiveSet.has(s.nodeId) && (!s.itemId || s.itemId === '0'))
    .map((s) => s.nodeId);

  const mainGroupIdx = Number(buildAttrs.mainSocketGroup || 1);
  const mainSkillGroup = skills.find((s) => s.index === mainGroupIdx) || skills[mainGroupIdx - 1] || skills.find((s) => s.enabled) || skills[0] || null;
  const mainSkillName = mainSkillGroup?.displayLabel || mainSkillGroup?.activeSkill?.name || skillDpsBreakdown[0]?.name || 'Unknown Skill';

  // Build normalized summary metrics directly from PoB2 calculations (avoid tiny/zero CombinedDPS masking AverageDamage!)
  const pickPositive = (...vals) => {
    for (const v of vals) {
      const n = Number(v);
      if (Number.isFinite(n) && n >= 1) return n;
    }
    for (const v of vals) {
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) return n;
    }
    return 0;
  };
  const combinedDps = pickPositive(stats.CombinedDPS, stats.FullDPS, stats.TotalDPS, stats.AverageDamage);
  const totalEhp = Number(stats.TotalEHP || 0);
  const life = Number(stats.Life || 0);
  const es = Number(stats.EnergyShield || 0);
  const mana = Number(stats.Mana || 0);
  const spirit = Number(stats.Spirit || 0);
  const armour = Number(stats.Armour || 0);
  const evasion = Number(stats.Evasion || 0);
  const blockChance = Number(stats.BlockChance || 0);
  const fireRes = Number(stats.FireResist ?? -60);
  const coldRes = Number(stats.ColdResist ?? -60);
  const lightningRes = Number(stats.LightningResist ?? -60);
  const chaosRes = Number(stats.ChaosResist ?? 0);
  const physMaxHit = Number(stats.PhysicalMaximumHitTaken || 0);
  const fireMaxHit = Number(stats.FireMaximumHitTaken || 0);
  const coldMaxHit = Number(stats.ColdMaximumHitTaken || 0);
  const lightningMaxHit = Number(stats.LightningMaximumHitTaken || 0);
  const chaosMaxHit = Number(stats.ChaosMaximumHitTaken || 0);
  const moveSpeedMod = Number(stats.EffectiveMovementSpeedMod || 1);
  const moveSpeedPct = Math.round((moveSpeedMod - 1) * 100);

  // Reject completely empty <PathOfBuilding2/> roots that carry no Build/Skills/Tree/Items data
  if (!buildMatch && !skills.length && !passiveNodes.length && !Object.keys(equipped).length) {
    return null;
  }

  const explicitXmlCharName = String(buildAttrs.characterName || '').trim();
  const resolvedCharName = String(overrideCharacterName || '').trim()
    || explicitXmlCharName
    || String(characterNameHint || '').trim()
    || `${buildAttrs.ascendClassName || buildAttrs.className || 'Exile'} (Lvl ${buildAttrs.level || '?'})`;

  return {
    parserVersion: 2,
    importedAt: new Date().toISOString(),
    source: 'pob2',
    characterName: resolvedCharName,
    explicitXmlCharacterName: explicitXmlCharName,
    level: Number(buildAttrs.level || 1),
    className: buildAttrs.className || 'Exile',
    ascendClassName: buildAttrs.ascendClassName && buildAttrs.ascendClassName !== 'None' ? buildAttrs.ascendClassName : '',
    mainSkillName,
    mainSocketGroup: mainGroupIdx,
    treeVersion,
    configResistancePenalty: extractPobConfigResistancePenalty(cleanXml),
    pobQuestBuffs: extractPobQuestRewards(cleanXml, Number(buildAttrs.level || 1), { hasCharacterName: Boolean(explicitXmlCharName) }),
    passiveNodeCount: passiveNodes.length,
    passiveNodes: passiveNodes.slice(0, 260),
    stats: {
      combinedDps: Math.round(combinedDps),
      totalDps: Math.round(Number(stats.TotalDPS || combinedDps)),
      averageDamage: Math.round(Number(stats.AverageDamage || 0)),
      speed: Number(Number(stats.Speed || 0).toFixed(2)),
      critChance: Number(Number(stats.CritChance || 0).toFixed(1)),
      critMulti: Number(Number(stats.CritMultiplier || 0).toFixed(2)),
      hitChance: Number(Number(stats.HitChance || 100).toFixed(1)),
      totalEhp: Math.round(totalEhp),
      life: Math.round(life),
      energyShield: Math.round(es),
      mana: Math.round(mana),
      spirit: Math.round(spirit),
      armour: Math.round(armour),
      evasion: Math.round(evasion),
      blockChance: Math.round(blockChance),
      fireRes: Math.round(fireRes),
      coldRes: Math.round(coldRes),
      lightningRes: Math.round(lightningRes),
      chaosRes: Math.round(chaosRes),
      physMaxHit: Math.round(physMaxHit),
      fireMaxHit: Math.round(fireMaxHit),
      coldMaxHit: Math.round(coldMaxHit),
      lightningMaxHit: Math.round(lightningMaxHit),
      chaosMaxHit: Math.round(chaosMaxHit),
      moveSpeedPct,
      str: Math.round(Number(stats.Str || 0)),
      dex: Math.round(Number(stats.Dex || 0)),
      int: Math.round(Number(stats.Int || 0)),
    },
    skillDpsBreakdown,
    skills,
    equipped,
    jewels,
    flasks,
    charms,
    emptyJewelSockets,
    rawXml: xmlText,
  };
}

function normalizeTradeStatKey(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/\((local|global)\)/g, '')
    .replace(/[+-]?#/g, '#')
    .replace(/[^a-z0-9#% ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Live-verified official Path of Exile 2 Trade stat IDs (fallback when /api/trade2/data/stats is unavailable)
const POE2_FALLBACK_STAT_IDS = {
  '# to maximum life': 'explicit.stat_3299347043',
  '# to maximum mana': 'explicit.stat_1050105434',
  '# to maximum energy shield': 'explicit.stat_3489782002',
  '#% increased energy shield': 'explicit.stat_4015621042',
  '#% increased maximum energy shield': 'explicit.stat_2482852589',
  '#% increased armour': 'explicit.stat_2866361420',
  '#% increased evasion rating': 'explicit.stat_2106365538',
  '# to spirit': 'explicit.stat_3981240776',
  '#% to fire resistance': 'explicit.stat_3372524247',
  '#% to cold resistance': 'explicit.stat_4220027924',
  '#% to lightning resistance': 'explicit.stat_1671376347',
  '#% to chaos resistance': 'explicit.stat_2923486259',
  '#% to all elemental resistances': 'explicit.stat_2901986750',
  '#% total to fire resistance': 'pseudo.pseudo_total_fire_resistance',
  '#% total to cold resistance': 'pseudo.pseudo_total_cold_resistance',
  '#% total to lightning resistance': 'pseudo.pseudo_total_lightning_resistance',
  '#% total to chaos resistance': 'pseudo.pseudo_total_chaos_resistance',
  '#% total to all elemental resistances': 'pseudo.pseudo_total_all_elemental_resistances',
  '# total maximum life': 'pseudo.pseudo_total_life',
  '# total maximum energy shield': 'pseudo.pseudo_total_energy_shield',
  '#% increased movement speed': 'explicit.stat_2250533757',
  '#% increased attack speed': 'explicit.stat_681332047',
  '#% increased cast speed': 'explicit.stat_2891184298',
  '# to level of all skill gems': 'explicit.stat_4283407333',
  '# to level of all skills': 'explicit.stat_4283407333',
  '# to level of all spell skills': 'explicit.stat_124131830',
  '# to level of all projectile skills': 'explicit.stat_1202301673',
  '# to level of all melee skills': 'explicit.stat_9187492',
  '# to level of all minion skills': 'explicit.stat_2162097452',
  '# to level of all attack skills': 'explicit.stat_3035140377',
  '# to level of all lightning spell skills': 'explicit.stat_1545858329',
  '# to level of all fire spell skills': 'explicit.stat_591105508',
  '# to level of all cold spell skills': 'explicit.stat_2254480358',
  '# to level of all chaos spell skills': 'explicit.stat_4226189338',
  '# to level of all physical spell skills': 'explicit.stat_1600707273',
  '# to level of all lightning skills': 'explicit.stat_1147690586',
  '# to level of all fire skills': 'explicit.stat_599749213',
  '# to level of all cold skills': 'explicit.stat_1078455967',
  '# to level of all elemental skills': 'explicit.stat_2901213448',
  '# to strength': 'explicit.stat_4080418644',
  '# to dexterity': 'explicit.stat_3261801346',
  '# to intelligence': 'explicit.stat_328541901',
  '# to all attributes': 'explicit.stat_1379411836',
  '#% increased critical hit chance': 'explicit.stat_587431675',
  '#% to critical damage bonus': 'explicit.stat_2694482655',
  '#% increased critical damage bonus': 'explicit.stat_3556824919',
  '#% increased spell damage': 'explicit.stat_2974417149',
  '#% increased physical damage': 'explicit.stat_1509134228',
  '#% increased rarity of items found': 'explicit.stat_3917489142',
};

const PLACEHOLDER_UNIQUE_NAME_RE = /^(?:tbd|todo|to\s+be\s+determined|pending|placeholder|n\/a|na|none|null|unknown|any|various|\?+|-+|\.+)$/i;

function normalizeUniqueName(raw) {
  const clean = typeof raw === 'string' ? raw.trim() : '';
  if (!clean || PLACEHOLDER_UNIQUE_NAME_RE.test(clean)) return '';
  return clean;
}

function isUniqueItemCard(item) {
  if (!item || typeof item !== 'object') return false;
  if (normalizeUniqueName(item.uniqueName)) return true;
  return /^unique(?:\b|$)/i.test(String(item.kind || '').trim());
}

function isChaosInoculationBuild(build, pobLab = null) {
  if (!build || typeof build !== 'object') return false;
  if (build.isCiBuild === true || build.isCi === true || build.stats?.isCi === true) return true;
  if (pobLab?.mechanicProfile?.isCi === true || pobLab?.isCiBuild === true) return true;
  const labLife = Number(pobLab?.stats?.life ?? pobLab?.unbuffed?.life ?? pobLab?.bossing?.life ?? NaN);
  const labEs = Number(pobLab?.stats?.energyShield ?? pobLab?.unbuffed?.energyShield ?? pobLab?.bossing?.energyShield ?? NaN);
  const labChaos = Number(pobLab?.stats?.chaosRes ?? pobLab?.unbuffed?.chaosRes ?? pobLab?.bossing?.chaosRes ?? NaN);
  if (labLife === 1 && ((Number.isFinite(labEs) && labEs > 0) || (Number.isFinite(labChaos) && labChaos >= 100))) {
    return true;
  }
  const s = build.stats || {};
  const life = Number(s.life ?? s.maxLife ?? NaN);
  const es = Number(s.energyShield ?? s.es ?? NaN);
  const chaosRes = Number(s.chaosRes ?? NaN);
  if (life === 1 && ((Number.isFinite(es) && es >= 50) || (Number.isFinite(chaosRes) && chaosRes >= 100))) {
    return true;
  }
  const checkNodeList = (list) => Array.isArray(list) && list.some((n) => {
    const label = typeof n === 'string' ? n : (n?.name || n?.label || '');
    return /^\s*chaos\s+inoculation\s*$/i.test(String(label));
  });
  if (checkNodeList(build.keystones) || checkNodeList(build.notables) || checkNodeList(build.allocatedNodes) || checkNodeList(build.passiveNodes)) {
    return true;
  }
  return false;
}

const KNOWN_LIFE_STAT_IDS = new Set([
  'explicit.stat_3299347043',
  'pseudo.pseudo_total_life',
]);

function isLifeCentricTradeStat(entry) {
  const rawId = typeof entry === 'object' ? String(entry?.id || '').trim().toLowerCase() : '';
  if (rawId && KNOWN_LIFE_STAT_IDS.has(rawId)) return true;
  const value = typeof entry === 'object' ? entry?.template || entry?.text || entry?.matchedText || '' : entry;
  const text = String(value || '').toLowerCase();
  if (/\b(?:energy shield|es)\b/.test(text) || /\bminions?\s+(?:have|gain|recover|regenerate)\b/.test(text)) return false;
  if (/\blife\b.*\bas\s+(?:extra\s+)?chaos\s+damage\b/.test(text)) return false;
  if (/\bquality\s+of\s+life\b/.test(text)) return false;
  return /\b(?:max(?:imum)?\s+life|life\s+(?:regen\w*|leech\w*|flasks?|recovery|recoup|recovered|on kill|on hit|per enemy|cost))\b/.test(text) ||
    /\b(?:regenerate|regenerates|leech(?:es|ed)?|recover(?:s|ed)?|recoup(?:s|ed)?|gain(?:s|ed)?|grant(?:s|ed)?)\b[^.!;\n]*\blife\b/.test(text) ||
    /(?:^|[\s,/+&])\+\s*\d+(?:\.\d+)?%?\s*(?:to\s+)?(?:max(?:imum)?\s+)?life\b/.test(text) ||
    /\blife\s*(?:\/|&|\+|,|and)\s*(?:fire|cold|lightning|chaos|ele(?:mental)?)\s*(?:res|resist\w*)\b/.test(text) ||
    /^\s*[+\-#%\d.\s]*(?:to\s+)?life\s*(?:\([^)]*\))?\s*$/.test(text);
}

function parseTargetModEntry(entry) {
  if (!entry) return null;
  if (typeof entry === 'object') {
    const template = String(entry.template || entry.text || '').trim();
    const hasExplicitIdField = entry.id !== undefined && entry.id !== null && String(entry.id).trim() !== '';
    const rawId = typeof entry.id === 'string' && /^[a-z]+\.[a-z0-9_]+$/i.test(entry.id.trim()) ? entry.id.trim() : null;
    if (hasExplicitIdField && !rawId) {
      // Explicit malformed stat ID must fail closed instead of silently substituting another stat from template!
      return null;
    }
    if (!template && !rawId) return null;
    const min = entry.min !== undefined && entry.min !== null && entry.min !== '' && Number.isFinite(Number(entry.min))
      ? Number(entry.min)
      : null;
    const max = entry.max !== undefined && entry.max !== null && entry.max !== '' && Number.isFinite(Number(entry.max))
      ? Number(entry.max)
      : null;
    return { template, id: rawId, min, max };
  }
  const raw = String(entry || '').trim();
  if (!raw) return null;
  let min = null;
  let text = raw;
  const minParen = raw.match(/\(\s*min\s+([+-]?\d+(?:\.\d+)?)\s*\)/i);
  if (minParen) {
    min = Number(minParen[1]);
    text = raw.replace(minParen[0], '').trim();
  } else {
    const inlineNum = raw.match(/([+-]?\d+(?:\.\d+)?)\+?\s*%?/);
    if (inlineNum) min = Number(inlineNum[1]);
  }
  const template = text.replace(/[+-]?\d+(?:\.\d+)?\+?/g, '#').replace(/\s+/g, ' ').trim();
  return { template, id: null, min: Number.isFinite(min) ? min : null, max: null };
}

const POE2_FALLBACK_LOCAL_ID_FOR_KEY = {
  '# to maximum energy shield': 'explicit.stat_4052037485',
  '#% increased energy shield': 'explicit.stat_4015621042',
  '#% increased attack speed': 'explicit.stat_210067635',
  '# to armour': 'explicit.stat_3484657501',
  '#% increased armour': 'explicit.stat_1062208444',
  '# to evasion rating': 'explicit.stat_53045048',
  '#% increased evasion rating': 'explicit.stat_124859000',
  '# to accuracy rating': 'explicit.stat_691932474',
  '#% increased block chance': 'explicit.stat_2481353198',
  '#% increased physical damage': 'explicit.stat_1509134228',
};

const POE2_FALLBACK_STAT_SCOPE = {
  stat_4052037485: 'local',
  stat_3489782002: 'global',
  stat_4015621042: 'local',
  stat_2482852589: 'global',
  stat_210067635: 'local',
  stat_681332047: 'global',
  stat_3484657501: 'local',
  stat_809229260: 'global',
  stat_1062208444: 'local',
  stat_2866361420: 'global',
  stat_53045048: 'local',
  stat_2144192055: 'global',
  stat_124859000: 'local',
  stat_2106365538: 'global',
  stat_691932474: 'local',
  stat_803737631: 'global',
  stat_2481353198: 'local',
  stat_4147897060: 'global',
  stat_1509134228: 'local',
};

function inferDesiredStatScope(statKey, { category = '', baseType = '', title = '' } = {}) {
  const key = String(statKey || '').toLowerCase();
  const cat = String(category || '').trim().toLowerCase();
  const hint = `${baseType || ''} ${title || ''}`.toLowerCase();
  // Authoritative equipment category ALWAYS takes precedence over descriptive words in title/baseType
  // (e.g. category: 'armour.gloves', title: 'Spear Attack Speed Gloves' MUST stay global, not weapon-local!).
  const catIsWeapon = cat.startsWith('weapon');
  const catIsArmour = cat.startsWith('armour');
  const catIsAccessory = cat.startsWith('accessory') || cat.startsWith('jewel');
  const hasExplicitCat = catIsWeapon || catIsArmour || catIsAccessory;
  const isWeapon = hasExplicitCat
    ? catIsWeapon
    : /\b(?:bow|spear|staff|staves|wand|crossbow|mace|quarterstaff|sword|axe|sceptre|dagger|claw|flail)\b/.test(hint);
  const isArmour = hasExplicitCat
    ? catIsArmour
    : (!isWeapon && /\b(?:helmet|helm|circlet|hood|mask|crown|body armour|robe|vestment|jacket|plate|cuirass|gloves|gauntlets|mitts|bracers|boots|greaves|shoes|slippers|shield|focus|buckler)\b/.test(hint));
  const isAccessory = hasExplicitCat
    ? catIsAccessory
    : (!isWeapon && !isArmour && /\b(?:ring|amulet|belt|sash|jewel|quiver)\b/.test(hint));
  if (/\b(?:attack speed|accuracy rating|physical damage)\b/.test(key)) {
    if (isWeapon) return 'local';
    if (isArmour || isAccessory) return 'global';
  }
  if (/\b(?:(?:maximum\s+)?energy shield|armour|evasion rating|block chance)\b/.test(key)) {
    if (isArmour) return 'local';
    if (isAccessory || isWeapon) return 'global';
  }
  return null;
}

function getCandidateScope(cand) {
  const text = String(cand?.text || '').toLowerCase();
  if (/\(local\)/.test(text)) return 'local';
  if (/\(global\)/.test(text)) return 'global';
  const idCore = String(cand?.id || '').replace(/^[a-z]+\./i, '').toLowerCase();
  return POE2_FALLBACK_STAT_SCOPE[idCore] || null;
}

function isCompoundModPhrase(rawText) {
  const s = String(rawText || '').trim();
  if (!s) return false;
  if (/[\/,&;]|\band\b/i.test(s)) return true;
  // Detect multi-stat "+" joins like "+80 Life + 30% Fire Res" or "+60 Life +30% Cold Res"
  if (/\s+\+\s*\d/.test(s) || /\s+\+\s+[a-z]/i.test(s)) return true;
  return false;
}

function resolveTradeStatFilter(entry, statsIndex = null, context = {}) {
  const rawInputText = typeof entry === 'object' ? String(entry?.template || entry?.text || '').trim() : String(entry || '').trim();
  const parsed = parseTargetModEntry(entry);
  if (!parsed) return null;
  const key = normalizeTradeStatKey((parsed.template || '').replace(/\d+(?:\.\d+)?/g, '#'));
  if (!key && !parsed.id) return null;

  const explicitScopeMatch = rawInputText.match(/\((local|global)\)/i);
  const desiredScope = explicitScopeMatch ? explicitScopeMatch[1].toLowerCase() : inferDesiredStatScope(key, context);

  let statId = null;
  if (parsed.id) {
    // Explicit stat ID provided by caller: NEVER silently substitute a DIFFERENT stat ID or accept an unknown ID!
    if (statsIndex && typeof statsIndex.get === 'function' && statsIndex.size > 0) {
      const candidates = key ? (statsIndex.get(key) || []) : [];
      if (candidates.length > 0) {
        if (candidates.some((c) => c.id === parsed.id)) {
          statId = parsed.id;
        } else {
          return null;
        }
      } else {
        // Verify parsed.id actually exists somewhere in the live statsIndex before accepting it!
        let foundInIndex = false;
        for (const list of statsIndex.values()) {
          if (Array.isArray(list) && list.some((c) => c && c.id === parsed.id)) {
            foundInIndex = true;
            break;
          }
        }
        if (!foundInIndex) return null;
        statId = parsed.id;
      }
    } else {
      const knownIds = new Set([...Object.values(POE2_FALLBACK_STAT_IDS), ...Object.values(POE2_FALLBACK_LOCAL_ID_FOR_KEY)]);
      if (!knownIds.has(parsed.id)) return null;
      statId = parsed.id;
    }
  } else if (statsIndex && typeof statsIndex.get === 'function') {
    const candidates = key ? (statsIndex.get(key) || []) : [];
    if (candidates.length) {
      const scopedCandidates = desiredScope
        ? candidates.filter((c) => {
            const sc = getCandidateScope(c);
            return sc === desiredScope || (desiredScope === 'global' && sc !== 'local');
          })
        : candidates;
      const pool = scopedCandidates.length ? scopedCandidates : (desiredScope === 'global' ? candidates.filter((c) => getCandidateScope(c) !== 'local') : candidates);
      const chosen = pool.find((c) => c.type === 'explicit') || pool.find((c) => c.type === 'pseudo') || pool[0];
      if (chosen?.id) statId = chosen.id;
    }
  }
  if (!statId && key) {
    if (desiredScope === 'local' && POE2_FALLBACK_LOCAL_ID_FOR_KEY[key]) {
      statId = POE2_FALLBACK_LOCAL_ID_FOR_KEY[key];
    } else {
      const fb = POE2_FALLBACK_STAT_IDS[key] || null;
      if (fb) {
        const fbCore = fb.replace(/^[a-z]+\./i, '').toLowerCase();
        if (!(desiredScope === 'global' && POE2_FALLBACK_STAT_SCOPE[fbCore] === 'local')) {
          statId = fb;
        }
      }
    }
  }
  if (!statId && key && !isCompoundModPhrase(rawInputText)) {
    // Strictly anchored single-stat shorthand phrases only (never compound phrases like "+80 Life + 30% Fire Res"!)
    if (/^#%?\s*(?:increased\s+)?(?:movement speed|ms)$/i.test(key)) statId = POE2_FALLBACK_STAT_IDS['#% increased movement speed'];
    else if (/^#\s*(?:to\s+)?(?:maximum\s+)?life$/i.test(key)) statId = POE2_FALLBACK_STAT_IDS['# to maximum life'];
    else if (/^(?:#\s*(?:to\s+)?)?spirit$/i.test(key)) statId = POE2_FALLBACK_STAT_IDS['# to spirit'];
    else if (/^#%?\s*(?:to\s+)?fire\s+(?:res|resistance)$/i.test(key)) statId = POE2_FALLBACK_STAT_IDS['#% to fire resistance'];
    else if (/^#%?\s*(?:to\s+)?cold\s+(?:res|resistance)$/i.test(key)) statId = POE2_FALLBACK_STAT_IDS['#% to cold resistance'];
    else if (/^#%?\s*(?:to\s+)?lightning\s+(?:res|resistance)$/i.test(key)) statId = POE2_FALLBACK_STAT_IDS['#% to lightning resistance'];
    else if (/^#%?\s*(?:to\s+)?chaos\s+(?:res|resistance)$/i.test(key)) statId = POE2_FALLBACK_STAT_IDS['#% to chaos resistance'];
    else if (/^#%?\s*(?:to\s+)?(?:all\s+)?elemental\s+(?:res|resistances?)$/i.test(key)) statId = POE2_FALLBACK_STAT_IDS['#% to all elemental resistances'];
    else if (/^#%?\s*(?:increased\s+)?cast speed$/i.test(key)) statId = POE2_FALLBACK_STAT_IDS['#% increased cast speed'];
    else if (/^#\s*(?:to\s+(?:level\s+of\s+(?:all\s+)?)?)?projectile(?:\s+skill)?(?:\s+gem)?\s+levels?$/i.test(key)) {
      statId = POE2_FALLBACK_STAT_IDS['# to level of all projectile skills'] || POE2_FALLBACK_STAT_IDS['# to level of all projectile skill gems'] || null;
    } else if (/^#%?\s*(?:increased\s+)?attack speed$/i.test(key)) {
      statId = desiredScope === 'local'
        ? POE2_FALLBACK_LOCAL_ID_FOR_KEY['#% increased attack speed']
        : POE2_FALLBACK_STAT_IDS['#% increased attack speed'];
    }
  }
  if (!statId) return null;
  // Preserve explicit zero and negative numeric bounds (never drop max: 0 or signed bounds!)
  const value = {};
  if (parsed.min !== null && parsed.min !== undefined && Number.isFinite(parsed.min)) value.min = parsed.min;
  if (parsed.max !== null && parsed.max !== undefined && Number.isFinite(parsed.max)) value.max = parsed.max;
  return {
    id: statId,
    ...(Object.keys(value).length ? { value } : {}),
    disabled: false,
  };
}

function inferEquipmentFilters({ title = '', category = '', minDps = null, equipmentFilters = null, targetMods = [], targetStats = [] } = {}) {
  const eq = { ...(equipmentFilters && typeof equipmentFilters === 'object' ? equipmentFilters : {}) };
  const extraParts = [
    ...(Array.isArray(targetMods) ? targetMods : []),
    ...(Array.isArray(targetStats) ? targetStats : []),
  ].map((m) => (typeof m === 'string' ? m : (m?.template || m?.text || m?.mod || m?.label || ''))).filter(Boolean);
  const t = [String(title || ''), ...extraParts].join(' | ');
  const cat = String(category || '').trim().toLowerCase();
  const hasAuthoritativeCategory = Boolean(cat);
  const isArmour = hasAuthoritativeCategory
    ? cat.startsWith('armour.')
    : /robe|armour|chest|helm|boot|glove|shield|focus|buckler/i.test(t);
  const isWeapon = hasAuthoritativeCategory
    ? cat.startsWith('weapon')
    : /bow|spear|staff|wand|crossbow|mace|quarterstaff|sword|axe|sceptre/i.test(t);
  if (minDps && Number(minDps) > 0 && !eq.dps && (!hasAuthoritativeCategory || isWeapon)) eq.dps = { min: Number(minDps) };
  const UPPER_BOUND_PREFIX_RE = /(?:at\s+most|no\s+more\s+than|maximum|max|under|below|less\s+than|<=|<)\s*$/i;
  const extractBound = (re, minFloor) => {
    const m = re.exec(t);
    if (!m) return null;
    const prefix = t.slice(Math.max(0, m.index - 24), m.index);
    const num = Number(m[1]);
    if (!Number.isFinite(num)) return null;
    if (UPPER_BOUND_PREFIX_RE.test(prefix)) {
      return { max: num };
    }
    return num >= minFloor ? { min: num } : null;
  };
  if (isArmour) {
    if (!eq.es) {
      const b = extractBound(/\b(\d{2,4})\s*\+?\s*(?:total\s*)?(?:es|energy shield)\b/i, 80);
      if (b) eq.es = b;
    }
    if (!eq.ar) {
      const b = extractBound(/\b(\d{3,4})\s*\+?\s*(?:total\s*)?armour\b/i, 150);
      if (b) eq.ar = b;
    }
    if (!eq.ev) {
      const b = extractBound(/\b(\d{3,4})\s*\+?\s*(?:total\s*)?(?:ev|evasion)\b/i, 150);
      if (b) eq.ev = b;
    }
  }
  if (isWeapon) {
    if (!eq.pdps) {
      const b = extractBound(/\b(\d{2,4})\s*\+?\s*p(?:hys(?:ical)?)?\s*dps\b/i, 50);
      if (b) eq.pdps = b;
    }
    if (!eq.edps) {
      const b = extractBound(/\b(\d{2,4})\s*\+?\s*e(?:le(?:mental)?)?\s*dps\b/i, 50);
      if (b) eq.edps = b;
    }
    if (!eq.dps && !eq.pdps && !eq.edps) {
      const b = extractBound(/\b(\d{2,4})\s*\+?\s*dps\b/i, 50);
      if (b) eq.dps = b;
    }
  }
  return eq;
}

function resolveTradeStatusOption(tradeMode = 'both') {
  const m = String(tradeMode || 'both').trim().toLowerCase();
  if (m === 'instant' || m === 'hideout' || m === 'securable') return 'securable';
  if (m === 'whisper' || m === 'online') return 'online';
  return 'available';
}

function buildUpgradeTradeQuery({
  itemName = null,
  uniqueName = null,
  baseType = null,
  category = null,
  title = '',
  targetMods = [],
  targetStats = [],
  maxPrice = null,
  minPrice = null,
  priceCurrency = 'exalted',
  minDps = null,
  equipmentFilters = null,
  statsIndex = null,
  statGroupType = 'and',
  statCountMin = null,
  tradeMode = 'both',
} = {}) {
  const uName = String(uniqueName || itemName || '').trim();
  const query = {
    status: { option: resolveTradeStatusOption(tradeMode) },
    stats: [{ type: statGroupType === 'count' ? 'count' : 'and', filters: [] }],
    filters: {},
  };
  if (statGroupType === 'count' && Number.isFinite(Number(statCountMin)) && Number(statCountMin) > 0) {
    query.stats[0].value = { min: Number(statCountMin) };
  }
  if (uName) {
    query.name = uName;
  } else {
    if (baseType) query.type = String(baseType).trim();
    const typeFilters = { rarity: { option: 'nonunique' } };
    if (category) {
      typeFilters.category = { option: String(category).trim() };
    }
    query.filters.type_filters = { filters: typeFilters };
  }

  const eq = inferEquipmentFilters({ title, category, minDps, equipmentFilters, targetMods, targetStats });
  if (Object.keys(eq).length) {
    query.filters.equipment_filters = { filters: eq };
  }

  const priceFilter = {};
  let insufficientBudget = false;
  if (minPrice !== null && minPrice !== undefined && minPrice !== '' && Number(minPrice) > 0) {
    priceFilter.min = Number(minPrice);
  }
  if (maxPrice !== null && maxPrice !== undefined && maxPrice !== '') {
    const parsedMax = Number(maxPrice);
    if (Number.isFinite(parsedMax) && parsedMax > 0) {
      priceFilter.max = parsedMax;
    } else {
      // Explicit zero / negative / non-positive budget cap MUST fail closed rather than creating an uncapped query!
      insufficientBudget = true;
    }
  }
  if (Object.keys(priceFilter).length) {
    priceFilter.option = priceCurrency === 'divine' ? 'divine' : 'exalted';
    query.filters.trade_filters = { filters: { price: priceFilter } };
  }

  const unresolvedTargetMods = [];
  let requestedModCount = 0;
  let resolvedModCount = 0;
  const labelOf = (m) => String(typeof m === 'object' ? (m?.template || m?.text || m?.mod || m?.label || m?.id || '') : (m || '')).trim();
  const seenUnresolved = new Set();
  const recordUnresolved = (lbl) => {
    if (lbl && !seenUnresolved.has(lbl.toLowerCase())) {
      seenUnresolved.add(lbl.toLowerCase());
      unresolvedTargetMods.push(lbl);
    }
  };
  const hasFiniteBound = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
  if (uName) {
    // Name-only Unique searches do not emit explicit roll or variant filters — flag actual roll/variant constraints
    // (numeric thresholds/ranges, corrupted/foil/runemastered/socket/anoint requirements), without flagging generic
    // descriptive stats that merely describe the Unique itself!
    const isRollOrVariantConstraint = (rawMod, lbl) => {
      if (rawMod && typeof rawMod === 'object' && (hasFiniteBound(rawMod.min) || hasFiniteBound(rawMod.max))) return true;
      return /\b(?:roll(?:ed)?|high\s+roll|near[- ]max|double\s+corrupted|corrupted|uncorrupted|foil|reliquary|runemastered|runeforged|foulborn|replica|socket(?:s|ed)?|anoint(?:ed)?|enchant(?:ed)?|variant|implicit|double\s+corrupt|quality)\b/i.test(lbl) ||
        /\b(?:at\s+least|at\s+most|no\s+less\s+than|no\s+more\s+than|minimum|maximum|min|max|over|under|above|below)\s*\d/i.test(lbl) ||
        /(?:>=|<=|>|<)\s*\d/.test(lbl) ||
        /(?:\b\d+\s*\+|\+\s*\d+|\d+\s*%|\b\d+\s*-\s*\d+)/i.test(lbl);
    };
    const titleVariantRe = /\b(double\s+corrupted|corrupted|uncorrupted|reliquary|foil|runemastered|runeforged|foulborn|replica|anointed)\b/gi;
    const uNameLower = uName.toLowerCase();
    for (const tm of String(title || '').matchAll(titleVariantRe)) {
      const tok = String(tm[1] || '').trim();
      if (tok && !uNameLower.includes(tok.toLowerCase())) {
        requestedModCount += 1;
        recordUnresolved(`${tok} variant (${String(title).trim()})`);
      }
    }
    for (const m of [...(Array.isArray(targetMods) ? targetMods : []), ...(Array.isArray(targetStats) ? targetStats : [])]) {
      const lbl = labelOf(m);
      if (!lbl) continue;
      if (lbl.toLowerCase() === uName.toLowerCase()) continue;
      if (!isRollOrVariantConstraint(m, lbl)) continue;
      requestedModCount += 1;
      recordUnresolved(lbl);
    }
  } else {
    const primaryMods = Array.isArray(targetMods) ? targetMods : [];
    const fallbackStats = Array.isArray(targetStats) ? targetStats : [];
    const emittedFiltersById = new Map();
    const isNumericBoundCovered = (emittedVal, requestedVal) => {
      const reqMin = hasFiniteBound(requestedVal?.min) ? Number(requestedVal.min) : NaN;
      const reqMax = hasFiniteBound(requestedVal?.max) ? Number(requestedVal.max) : NaN;
      const emMin = hasFiniteBound(emittedVal?.min) ? Number(emittedVal.min) : NaN;
      const emMax = hasFiniteBound(emittedVal?.max) ? Number(emittedVal.max) : NaN;
      if (Number.isFinite(reqMin) && !(Number.isFinite(emMin) && emMin >= reqMin)) return false;
      if (Number.isFinite(reqMax) && !(Number.isFinite(emMax) && emMax <= reqMax)) return false;
      return true;
    };
    const isExplicitModSpec = (rawMod, lbl) => {
      const s = String(lbl || '').trim();
      if (rawMod && typeof rawMod === 'object' && typeof rawMod.id === 'string' && rawMod.id.trim()) return true;
      if (s.includes('#')) return true;
      if (/^[+-]\s*(?:#|\d)/.test(s)) return true;
      if (/%|\b(?:increased|reduced|more|less|to\s+maximum|to\s+armou?r|to\s+evasion(?:\s+rating)?|adds?\s+(?:#|\d)|local\s+mod|explicit)\b/i.test(s)) return true;
      return false;
    };
    const isCoveredByEquipmentFilter = (rawMod, lbl) => {
      const s = String(lbl || '').trim();
      if (!s) return false;
      // Explicit modifier templates/IDs (e.g. "+# to Armour", "+100 to maximum Energy Shield",
      // "80% increased Energy Shield", "+50 to Armour", "Adds # to # Physical Damage") are DISTINCT
      // from total equipment defense/DPS and MUST NOT be marked covered by equipment_filters!
      if (isExplicitModSpec(rawMod, s)) {
        return false;
      }
      const isUpperOnly = /\b(?:at\s+most|no\s+more\s+than|maximum|max|under|below|less\s+than)\s*\d|(?:<=|<)\s*\d/i.test(s);
      const numM = s.match(/(\d+(?:\.\d+)?)/);
      const parsedNum = numM ? Number(numM[1]) : null;
      const reqMin = hasFiniteBound(rawMod?.min)
        ? Number(rawMod.min)
        : (!isUpperOnly && parsedNum !== null ? parsedNum : null);
      const reqMax = hasFiniteBound(rawMod?.max)
        ? Number(rawMod.max)
        : (isUpperOnly && parsedNum !== null ? parsedNum : null);
      const checkEq = (f) => {
        if (!f) return false;
        if (reqMin !== null && !(hasFiniteBound(f.min) && Number(f.min) >= reqMin)) return false;
        if (reqMax !== null && !(hasFiniteBound(f.max) && Number(f.max) <= reqMax)) return false;
        return true;
      };
      if (eq.es && /\b(?:(?:high|total|flat)?\s*)?(?:es|energy\s+shield)\b/i.test(s)) {
        return checkEq(eq.es);
      }
      if (eq.ev && /\b(?:(?:high|total|flat)?\s*)?(?:ev|evasion(?:\s+rating)?)\b/i.test(s)) {
        return checkEq(eq.ev);
      }
      if (eq.ar && /\b(?:(?:high|total|flat)?\s*)?armou?r\b/i.test(s)) {
        return checkEq(eq.ar);
      }
      if (eq.pdps && /\bp(?:hys(?:ical)?)?\s*dps\b/i.test(s)) {
        return checkEq(eq.pdps);
      }
      if (eq.edps && /\be(?:le(?:mental)?)?\s*dps\b/i.test(s)) {
        return checkEq(eq.edps);
      }
      if ((eq.dps || eq.pdps || eq.edps) && /\bdps\b/i.test(s) && !/\bp(?:hys(?:ical)?)?\s*dps\b|\be(?:le(?:mental)?)?\s*dps\b/i.test(s)) {
        // Phys/Ele DPS minimums guarantee total DPS >= min, but Phys/Ele DPS maximums NEVER guarantee total DPS <= max!
        if (reqMax !== null) return checkEq(eq.dps);
        return checkEq(eq.dps) || checkEq(eq.pdps) || checkEq(eq.edps);
      }
      return false;
    };
    const pushFromList = (list, { pushFilters = true } = {}) => {
      for (const m of list) {
        const lbl = labelOf(m);
        const explicitReq = isExplicitModSpec(m, lbl);
        const resolved = resolveTradeStatFilter(m, statsIndex, { category, baseType, title });
        if (!explicitReq && isCoveredByEquipmentFilter(m, lbl)) {
          if (lbl) {
            requestedModCount += 1;
            resolvedModCount += 1;
          }
          continue;
        }
        if (resolved && emittedFiltersById.has(resolved.id)) {
          if (lbl) requestedModCount += 1;
          const existingFilter = emittedFiltersById.get(resolved.id);
          if (isNumericBoundCovered(existingFilter?.value, resolved.value)) {
            if (lbl) resolvedModCount += 1;
          } else {
            // Advertised target asks for a stricter numeric bound than the emitted filter — never claim full coverage!
            recordUnresolved(lbl);
          }
          continue;
        }
        if (lbl) requestedModCount += 1;
        if (!resolved) {
          recordUnresolved(lbl);
          continue;
        }
        if (!pushFilters || query.stats[0].filters.length >= 5) {
          recordUnresolved(lbl);
          continue;
        }
        emittedFiltersById.set(resolved.id, resolved);
        query.stats[0].filters.push(resolved);
        resolvedModCount += 1;
      }
    };
    pushFromList(primaryMods, { pushFilters: true });
    if (fallbackStats.length) {
      pushFromList(fallbackStats, { pushFilters: query.stats[0].filters.length < 2 });
    }
  }

  return {
    query,
    sort: { price: 'asc' },
    requestedModCount,
    resolvedModCount,
    unresolvedTargetMods,
    ...(insufficientBudget ? { insufficientBudget: true } : {}),
  };
}

function encodeTradeStateToken(queryObj) {
  return zlib
    .gzipSync(Buffer.from(JSON.stringify(queryObj || {}), 'utf8'))
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function buildTradeSearchUrl({
  league = 'Conquerors of Wraeclast',
  prebuiltQuery = null,
  category = null,
  itemName = null,
  uniqueName = null,
  baseType = null,
  title = '',
  targetMods = [],
  targetStats = [],
  maxPrice = null,
  minPrice = null,
  priceCurrency = 'exalted',
  minDps = null,
  equipmentFilters = null,
  statsIndex = null,
  tradeMode = 'both',
} = {}) {
  if (prebuiltQuery?.insufficientBudget === true) return '';
  if (maxPrice !== null && maxPrice !== undefined && maxPrice !== '' && (!Number.isFinite(Number(maxPrice)) || Number(maxPrice) <= 0)) {
    return '';
  }
  const payload = (prebuiltQuery && prebuiltQuery.query)
    ? prebuiltQuery
    : buildUpgradeTradeQuery({
        itemName,
        uniqueName,
        baseType,
        category,
        title,
        targetMods,
        targetStats,
        maxPrice,
        minPrice,
        priceCurrency,
        minDps,
        equipmentFilters,
        statsIndex,
        tradeMode,
      });
  if (payload?.insufficientBudget === true) return '';
  const token = encodeTradeStateToken(payload.query);
  const leagueSlug = encodeURIComponent(league || 'Conquerors of Wraeclast');
  return `https://www.pathofexile.com/trade2/search/poe2/${leagueSlug}/${token}`;
}

function buildEffectiveBuildStats(build, pobLab = null) {
  const xmlStats = build?.stats || {};
  const labStats = pobLab?.scenarios?.bossing || pobLab?.bossing || pobLab?.scenarios?.unbuffed || pobLab?.unbuffed || pobLab?.stats || null;
  const isCi = Boolean(isChaosInoculationBuild(build, pobLab) || xmlStats.isCi || build?.isCi);
  const hasNum = (val) => val !== null && val !== undefined && val !== '' && Number.isFinite(Number(val));
  const labFields = new Set();
  const xmlFallbackFields = new Set();
  const pick = (fieldName, labVal, xmlVal) => {
    if (labStats && hasNum(labVal)) {
      labFields.add(fieldName);
      return Number(labVal);
    }
    if (labStats && hasNum(xmlVal)) xmlFallbackFields.add(fieldName);
    return xmlVal;
  };
  const stats = {
    ...xmlStats,
    combinedDps: pick('combinedDps', hasNum(labStats?.combinedDps) ? labStats.combinedDps : labStats?.dps, hasNum(xmlStats.combinedDps) ? xmlStats.combinedDps : xmlStats.dps),
    totalEhp: pick('totalEhp', hasNum(labStats?.totalEhp) ? labStats.totalEhp : labStats?.ehp, hasNum(xmlStats.totalEhp) ? xmlStats.totalEhp : xmlStats.ehp),
    life: pick('life', labStats?.life, xmlStats.life),
    energyShield: pick('energyShield', labStats?.energyShield, xmlStats.energyShield),
    mana: pick('mana', labStats?.mana, xmlStats.mana),
    spirit: pick('spirit', labStats?.spirit, xmlStats.spirit),
    fireRes: pick('fireRes', labStats?.fireRes, xmlStats.fireRes),
    coldRes: pick('coldRes', labStats?.coldRes, xmlStats.coldRes),
    lightningRes: pick('lightningRes', labStats?.lightningRes, xmlStats.lightningRes),
    chaosRes: pick('chaosRes', labStats?.chaosRes, xmlStats.chaosRes),
    armour: pick('armour', labStats?.armour, xmlStats.armour),
    evasion: pick('evasion', labStats?.evasion, xmlStats.evasion),
    blockChance: pick('blockChance', labStats?.blockChance, xmlStats.blockChance),
    moveSpeedPct: pick('moveSpeedPct', labStats?.moveSpeedPct, xmlStats.moveSpeedPct),
    physMaxHit: pick('physMaxHit', labStats?.physMaxHit, xmlStats.physMaxHit),
    fireMaxHit: pick('fireMaxHit', labStats?.fireMaxHit, xmlStats.fireMaxHit),
    coldMaxHit: pick('coldMaxHit', labStats?.coldMaxHit, xmlStats.coldMaxHit),
    lightningMaxHit: pick('lightningMaxHit', labStats?.lightningMaxHit, xmlStats.lightningMaxHit),
    chaosMaxHit: pick('chaosMaxHit', labStats?.chaosMaxHit, xmlStats.chaosMaxHit),
    str: pick('str', labStats?.str, xmlStats.str),
    dex: pick('dex', labStats?.dex, xmlStats.dex),
    int: pick('int', labStats?.int, xmlStats.int),
    ...(isCi ? { life: 1, chaosRes: 100 } : {}),
  };
  return { stats, labStats, isCi, labFields, xmlFallbackFields };
}

function analyzeBuild(build, { focusTick = 4, budget = '1-5 div', league = 'Conquerors of Wraeclast', isCi: isCiOverride = null, pobLab = null } = {}) {
  if (!build) return null;
  const effSnapshot = buildEffectiveBuildStats(build, pobLab);
  const s = effSnapshot.stats;
  const level = Number(build.level || 1);
  const bottlenecks = [];
  const easyCrafts = [];
  const gemChecks = [];
  const quickGearUpgrades = [];

  const labScenarioStats = effSnapshot.labStats;
  // 1. Resistance gaps — prefer authoritative PoB2 Lab scenario resistances when available!
  const eff = getEffectiveActResistances(build, labScenarioStats);
  const resCap = eff.target;
  const resChecks = [
    { name: 'Fire', val: eff.fireRes, cap: resCap, rune: 'Desert Rune (+12% Fire Res)' },
    { name: 'Cold', val: eff.coldRes, cap: resCap, rune: 'Glacial Rune (+12% Cold Res)' },
    { name: 'Lightning', val: eff.lightningRes, cap: resCap, rune: 'Storm Rune (+12% Lightning Res)' },
  ];
  const uncappedEle = resChecks.filter((r) => Number.isFinite(r.val) && r.val < r.cap);
  for (const r of uncappedEle) {
    const gap = r.cap - r.val;
    const capLabel = r.cap === 75 ? '75%' : `${r.cap}% target for Lvl ${level}`;
    const extraDmg = Math.max(0, Math.round(((100 - r.val) / (100 - r.cap) - 1) * 100));
    bottlenecks.push({
      severity: gap >= 25 ? 'high' : 'medium',
      category: 'defense',
      title: r.cap === 75
        ? `${r.name} Resistance Uncapped (${r.val}% / 75%)`
        : `${r.name} Resistance Low (${r.val}% / ${capLabel})`,
      detail: `${extraDmg > 0 ? `Taking ~${extraDmg}% more ${r.name} damage than target. ` : ''}Fix quickly with a ${r.rune} or Ring/Belt upgrade.`,
    });
  }
  const isCi = Boolean(isCiOverride === true || effSnapshot.isCi);
  const effectiveChaosRes = Number.isFinite(Number(s.chaosRes)) ? Number(s.chaosRes) : undefined;
  if (!isCi && level >= 60 && Number.isFinite(effectiveChaosRes) && effectiveChaosRes < 35) {
    bottlenecks.push({
      severity: effectiveChaosRes < 0 ? 'high' : 'medium',
      category: 'defense',
      title: `Low Chaos Resistance (${effectiveChaosRes}%)`,
      detail: 'Endgame maps & Ritual/Abyss hit hard with Chaos. Aim for 40%+ Chaos Res on Rings, Amulet, or Amethyst Charm.',
    });
  }

  // 2. Weakest Max-Hit element
  const maxHits = [
    { name: 'Physical', val: s.physMaxHit },
    { name: 'Fire', val: s.fireMaxHit },
    { name: 'Cold', val: s.coldMaxHit },
    { name: 'Lightning', val: s.lightningMaxHit },
    { name: 'Chaos', val: s.chaosMaxHit },
  ].filter((x) => x.val > 0 && (!isCi || x.name !== 'Chaos'));
  let weakestHit = null;
  if (maxHits.length) {
    weakestHit = maxHits.sort((a, b) => a.val - b.val)[0];
    if (level >= 40) {
      bottlenecks.push({
        severity: 'info',
        category: 'defense',
        title: `Lowest Single-Hit Defense: ${weakestHit.name} (${weakestHit.val.toLocaleString()} max hit)`,
        detail: `One-shots are most likely to come from ${weakestHit.name} hits right now.`,
      });
    }
  }

  // 3. Life + ES pool check (Energy Shield only for Chaos Inoculation builds!)
  const pool = isCi ? (s.energyShield || 0) : ((s.life || 0) + (s.energyShield || 0));
  const expectedPool = level >= 70 ? 2800 : level >= 45 ? 1400 : level * 25;
  if (pool > 0 && pool < expectedPool) {
    bottlenecks.push({
      severity: 'high',
      category: 'defense',
      title: isCi
        ? `Low Energy Shield Pool (${pool.toLocaleString()} ES at Level ${level})`
        : `Low Life + ES Pool (${pool.toLocaleString()} total at Level ${level})`,
      detail: isCi
        ? `Aim for at least ~${expectedPool.toLocaleString()} Energy Shield by prioritizing +Maximum Energy Shield and % Increased ES on Body Armour, Helmet, Focus/Shield & Rings (Life is locked to 1 under CI).`
        : `Aim for at least ~${expectedPool.toLocaleString()} combined Life + ES by prioritizing +Maximum Life / ES on Body Armour, Helmet, Belt & Rings.`,
    });
  }

  // 4. Boots Movement Speed check
  const boots = build.equipped?.Boots;
  const bootsMsLine = (boots?.mods || []).find((m) => /movement speed/i.test(m));
  const bootsMsVal = bootsMsLine ? Number((bootsMsLine.match(/(\d+)%/) || [])[1] || 0) : 0;
  if (boots && level >= 35 && bootsMsVal < 25) {
    bottlenecks.push({
      severity: 'medium',
      category: 'utility',
      title: `Slow Boots (${bootsMsVal}% Movement Speed)`,
      detail: 'Movement speed is both your best boss dodge tool and fastest clear speed boost — target 25–35% Movement Speed Boots.',
    });
    quickGearUpgrades.push({
      slot: 'Boots',
      kind: 'Rare Blueprint',
      title: isCi
        ? `30%+ Movement Speed Boots + Energy Shield + ${uncappedEle[0]?.name || 'Elemental'} Res`
        : `30%+ Movement Speed Boots + Life/ES + ${uncappedEle[0]?.name || 'Elemental'} Res`,
      reason: `Current boots only have ${bootsMsVal}% Movement Speed.`,
      tradeUrl: buildTradeSearchUrl({ league, category: 'armour.boots' }),
    });
  }

  // 5. Easy Crafts on Equipped Gear (Open Affix Slots, Missing Quality, Empty Rune Sockets!)
  const gearSlots = Object.values(build.equipped || {});
  for (const item of gearSlots) {
    if (!item) continue;
    const locked = Boolean(item.corrupted || item.mirrored);
    const issues = [];
    if (item.rarity?.toUpperCase() === 'RARE' && !locked && item.openSlots > 0) {
      issues.push(`${item.openSlots} open mod slot(s) — Exalt / Omen craftable`);
    }
    if (item.quality < 15 && !locked && /Weapon|Body Armour|Helmet|Gloves|Boots/i.test(item.slot)) {
      issues.push(`Quality is ${item.quality}% — boost to 20% with Whetstone/Scrap`);
    }
    const emptyRuneCount = item.socketCount > 0
      ? Math.max(0, item.socketCount - Number(item.occupiedRuneSockets || 0))
      : (item.sockets && (!item.runes || item.runes.length === 0) ? 1 : 0);
    if (emptyRuneCount > 0 && !item.mirrored && !/Ring|Amulet|Belt|Flask/i.test(item.slot)) {
      const suggestedRune = /Weapon/i.test(item.slot)
        ? 'Iron Rune (+20% Phys) or Elemental Damage Rune'
        : (uncappedEle[0]?.rune || (isCi ? 'Energy Shield or Resistance Rune' : 'Body Rune (+25 Life) or Resistance Rune'));
      issues.push(`${emptyRuneCount > 1 ? `${emptyRuneCount} empty rune sockets` : 'Empty rune socket'} — drop in ${suggestedRune}`);
    }
    if (issues.length) {
      easyCrafts.push({
        slot: item.slot,
        itemName: item.name,
        suggestions: issues,
      });
    }
  }

  // 5b. Flasks, Charms, Empty Jewel Sockets & Permanent Campaign Spirit Audit
  // Also support legacy saved snapshots where Flasks/Charms were stored inside build.equipped!
  const legacyCharms = Object.values(build.equipped || {}).filter((it) => it && /charm/i.test(it.slot || ''));
  const legacyFlasks = Object.values(build.equipped || {}).filter((it) => it && /flask/i.test(it.slot || ''));
  const charmsList = Array.isArray(build.charms) && build.charms.length ? build.charms : legacyCharms;
  const flasksList = Array.isArray(build.flasks) && build.flasks.length ? build.flasks : legacyFlasks;
  const emptySockets = Array.isArray(build.emptyJewelSockets) ? build.emptyJewelSockets : [];
  if (emptySockets.length > 0) {
    bottlenecks.push({
      severity: 'high',
      category: 'utility',
      title: `${emptySockets.length} Empty Allocated Jewel Socket${emptySockets.length > 1 ? 's' : ''}`,
      detail: 'You spent passive points to allocate a Jewel Socket on your tree with no Jewel equipped! Even a cheap 2–3 mod Magic/Rare Jewel gives huge free DPS or defenses.',
    });
  }
  if (level >= 25 && charmsList.length === 0) {
    bottlenecks.push({
      severity: 'medium',
      category: 'defense',
      title: 'No Charms Equipped (Freeze / Stun / Bleed Protection Missing)',
      detail: 'Once your belt has Charm slot(s), equip a Thawing Charm (Freeze immunity) or Stone Charm (Stun immunity) — missing Charms is one of the #1 causes of sudden deaths in PoE 2!',
    });
  } else if (level >= 55 && charmsList.length > 0) {
    const charmNames = charmsList.map((c) => `${c.name} ${c.baseType}`.toLowerCase()).join(' ');
    if (!/thawing|freeze/i.test(charmNames) && !/stone|stun/i.test(charmNames)) {
      bottlenecks.push({
        severity: 'medium',
        category: 'defense',
        title: 'No Freeze (Thawing) or Stun (Stone) Charm Equipped',
        detail: `Current charms: ${charmsList.map((c) => c.baseType || c.name).join(', ')}. Consider slotting a Thawing Charm or Stone Charm to prevent chain-freeze / stun-lock deaths.`,
      });
    }
  }
  if (!isCi && level >= 50 && flasksList.length > 0) {
    const lifeFlask = flasksList.find((f) => /life/i.test(`${f.slot} ${f.baseType} ${f.name}`));
    if (lifeFlask && /lesser|medium|greater|grand|giant/i.test(`${lifeFlask.baseType} ${lifeFlask.name}`) && !/ultimate|colossal|gargantuan/i.test(`${lifeFlask.baseType} ${lifeFlask.name}`)) {
      bottlenecks.push({
        severity: 'medium',
        category: 'defense',
        title: `Outdated Life Flask (${lifeFlask.baseType || lifeFlask.name} at Level ${level})`,
        detail: 'Upgrade to an Ultimate / Colossal Life Flask with Quality (Glassblower\'s Bauble) and Instant Recovery for emergency boss hits!',
      });
    }
  }
  const expectedMinBaseSpirit = level >= 60 ? 100 : level >= 42 ? 60 : level >= 18 ? 30 : 0;
  if (expectedMinBaseSpirit > 0 && (s.spirit || 0) < expectedMinBaseSpirit) {
    bottlenecks.push({
      severity: 'high',
      category: 'utility',
      title: `Missing Free Campaign Permanent Spirit (${s.spirit || 0} total — expected at least ${expectedMinBaseSpirit}+)`,
      detail: 'PoE 2 grants +100 permanent Spirit across the campaign: Act 1 King in the Mists (+30), Act 3 Ignagduk (+30), and Act 5 Blighted Crypt (+40). Grab any you skipped!',
    });
  }

  // 6. Skill & Support Gem Checks (Recent Skills + Quality + Jeweller Sockets!)
  for (const sk of build.skills || []) {
    if (!sk.enabled || !sk.activeSkill) continue;
    const suppCount = (sk.supports || []).filter((g) => g.enabled).length;
    const isMain = sk.activeSkill.name === build.mainSkillName;
    if (isMain && level >= 45 && suppCount < 4) {
      gemChecks.push({
        skill: sk.activeSkill.name,
        severity: 'high',
        tip: `Only ${suppCount} support gems linked on your main skill — use a Greater or Perfect Jeweller's Orb to open more support sockets!`,
      });
    }
    if (isMain && level >= 55 && (sk.activeSkill.quality || 0) < 15) {
      gemChecks.push({
        skill: sk.activeSkill.name,
        severity: 'medium',
        tip: `Main skill quality is ${sk.activeSkill.quality || 0}% — adding Gemcutter's Prisms up to 20% is an easy guaranteed boost.`,
      });
    }
  }

  // 7. Tailored Swappable Buffs, Tattoos & Runes side panel
  const runeRecs = [];
  for (const r of uncappedEle) {
    runeRecs.push({
      label: r.rune,
      reason: `Fixes ${r.name} Res (${r.val}% → ${r.cap === 75 ? 'capped 75%' : `${r.cap}% target`})`,
    });
  }
  if (!runeRecs.length) {
    runeRecs.push(
      focusTick <= 3
        ? { label: 'Iron Rune / Expedition Noble Rune / Ele Soul Core in Weapon', reason: 'All elemental resists on target — stack raw damage, Expedition Runes, or Soul Cores!' }
        : isCi
          ? { label: 'Iron Rune / Soul Core of Azcapa / Max-Res Soul Core', reason: 'All elemental resists on target — push Energy Shield, Spirit, or defenses (CI locks Life to 1).' }
          : { label: 'Soul Core of Azcapa / Body Rune / Max-Res Soul Core', reason: 'All elemental resists on target — push max Life, Spirit, or defenses.' }
    );
  }

  const tattooAdvice = {
    fire: eff.fireRes < resCap ? 'Ngamahu: +5% Fire Res (below target!)' : 'Ngamahu: +5 Strength (or +5% Fire Res)',
    cold: eff.coldRes < resCap ? 'Tasalio: +5% Cold Res (below target!)' : 'Tasalio: +5 Intelligence (or +5% Cold Res)',
    lightning: eff.lightningRes < resCap ? 'Tawhoa: +5% Lightning Res (below target!)' : 'Tawhoa: +5 Dexterity (or +5% Lightning Res)',
  };

  const filteredRunes = filterExpeditionRunesForBuild(build, { eff, focusTick, isCi, pobLab });
  const swappableBuffs = PERMANENT_SWAPPABLE_BUFFS.filter((b) => b.swappable);

  return {
    focusTick,
    focusLabel: FOCUS_LABELS[focusTick] || FOCUS_LABELS[4],
    budget,
    isCi,
    bottlenecks,
    weakestHit,
    easyCrafts: easyCrafts.slice(0, 6),
    gemChecks: gemChecks.slice(0, 6),
    quickGearUpgrades,
    permanentBuffs: PERMANENT_SWAPPABLE_BUFFS,
    swappableBuffs,
    expeditionRunes: isCi
      ? EXPEDITION_SPECIAL_RUNES.filter((r) => !Array.isArray(r.tags) || !r.tags.includes('life'))
      : EXPEDITION_SPECIAL_RUNES,
    recommendedExpeditionRunes: filteredRunes.items,
    equippedWeaponSummary: filteredRunes.weaponSummary,
    removedEaBuffNote: REMOVED_EA_BUFF_NOTE,
    tattooAdvice,
    runeRecs,
  };
}

function summarizeBuildForAi(build, analysis, playstyle = null, pobLab = null) {
  const { stats: s, labStats, isCi, xmlFallbackFields } = buildEffectiveBuildStats(build, pobLab);
  const fallbackTag = (fields) => {
    if (!labStats) return '';
    const missing = fields.filter((f) => xmlFallbackFields.has(f));
    return missing.length ? ` [XML snapshot fallback for: ${missing.join(', ')}]` : '';
  };
  const toSafeStrings = (arr) => (Array.isArray(arr) ? arr.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : []);
  const selectedPrimary = toSafeStrings(playstyle?.primarySkills).length
    ? toSafeStrings(playstyle?.primarySkills)
    : toSafeStrings(build.selectedMainSkills);
  const selectedGroupSet = new Set(
    (Array.isArray(playstyle?.selectedSkillGroups) && playstyle.selectedSkillGroups.length
      ? playstyle.selectedSkillGroups
      : (Array.isArray(build.selectedSkillGroups) ? build.selectedSkillGroups : []))
      .map((n) => Number(n))
      .filter((n) => Number.isInteger(n) && n > 0)
  );
  const xmlMainDiffers = Boolean(
    selectedPrimary.length &&
    build.mainSkillName &&
    !selectedPrimary.some((x) => x.toLowerCase() === String(build.mainSkillName).toLowerCase())
  );
  const mainSkillLine = selectedPrimary.length
    ? `Player-Selected Main Damage Skill(s): ${selectedPrimary.join(', ')}${xmlMainDiffers ? ` (ignore PoB XML default "${build.mainSkillName}" — player explicitly chose ${selectedPrimary.join(', ')})` : ''}`
    : `Main Skill: ${build.mainSkillName}`;
  const dpsIsFromLiveLab = Boolean(labStats && !xmlFallbackFields.has('combinedDps'));
  const dpsSourceNote = dpsIsFromLiveLab && selectedPrimary.length
    ? ` [live PoB2 Lab for selected skill(s): ${selectedPrimary.join(', ')}]`
    : (xmlMainDiffers ? ` [for PoB XML default "${build.mainSkillName}" — use Live Local PoB2 Lab per-skill math for selected skills!]` : '');

  const lines = [
    `Character: ${build.characterName} | Level ${build.level} ${build.ascendClassName || build.className}`,
    mainSkillLine,
    ...(isCi ? ['KEYSTONE ACTIVE — CHAOS INOCULATION (CONFIRMED): Max Life is locked to 1 and Chaos Resistance is 100% (immune to Chaos damage). NEVER recommend Maximum Life, Life Flasks, Soul Core of Jiquani, or Body Runes on armour!'] : []),
    `${labStats ? 'Authoritative PoB2 Live Stats' : 'PoB2 XML Snapshot Stats'}: DPS=${s.combinedDps?.toLocaleString()}${dpsSourceNote} | EHP=${s.totalEhp?.toLocaleString()} | Life=${s.life} | ES=${s.energyShield} | Mana=${s.mana} | Spirit=${s.spirit}${fallbackTag(['combinedDps', 'totalEhp', 'life', 'energyShield', 'mana', 'spirit'])}`,
    `Defenses: Armour=${s.armour} | Evasion=${s.evasion} | Block=${s.blockChance}% | MoveSpeed=${s.moveSpeedPct >= 0 ? '+' : ''}${s.moveSpeedPct}%${fallbackTag(['armour', 'evasion', 'blockChance', 'moveSpeedPct'])}`,
    `Resistances: Fire ${s.fireRes}% / Cold ${s.coldRes}% / Lightning ${s.lightningRes}% / Chaos ${s.chaosRes}%${fallbackTag(['fireRes', 'coldRes', 'lightningRes', 'chaosRes'])}`,
    `Max Hit Taken: Phys ${s.physMaxHit} | Fire ${s.fireMaxHit} | Cold ${s.coldMaxHit} | Lightning ${s.lightningMaxHit} | Chaos ${s.chaosMaxHit}${fallbackTag(['physMaxHit', 'fireMaxHit', 'coldMaxHit', 'lightningMaxHit', 'chaosMaxHit'])}`,
    `Attributes: Str ${s.str} / Dex ${s.dex} / Int ${s.int} | Passive Nodes Allocated: ${build.passiveNodeCount}${fallbackTag(['str', 'dex', 'int'])}`,
  ];

  if (build.skills?.length) {
    lines.push('\nEquipped Skills & Support Gems:');
    for (const sk of build.skills.slice(0, 12)) {
      if (!sk.enabled) continue;
      const supps = (sk.supports || []).filter((g) => g.enabled).map((g) => `${g.name} (L${g.level}/${g.quality}q)`).join(', ');
      const skillDisp = sk.displayLabel || sk.activeSkill?.name || 'Skill';
      const isSelectedMain = selectedGroupSet.size > 0
        ? selectedGroupSet.has(Number(sk.index))
        : selectedPrimary.some((p) => p.toLowerCase() === skillDisp.toLowerCase() || p.toLowerCase() === String(sk.activeSkill?.name || '').toLowerCase());
      lines.push(`- ${isSelectedMain ? '[MAIN] ' : ''}${skillDisp} (L${sk.activeSkill.level}/${sk.activeSkill.quality}q)${supps ? ` -> Supports: ${supps}` : ''}`);
    }
  }

  const slots = Object.values(build.equipped || {});
  if (slots.length) {
    lines.push('\nEquipped Gear (ALL mods & socketed runes):');
    for (const item of slots) {
      const cleanMods = (item.mods || []).filter((m) => m && !/^<ModRange\b/i.test(String(m).trim())).slice(0, 16);
      const runeList = (item.runes || []).filter((r) => r && !/^none$/i.test(String(r).trim())).slice(0, 6);
      const modSummary = cleanMods.join(' ; ');
      const runeSummary = runeList.length ? ` | Socketed Runes/Cores: ${runeList.join(' ; ')}` : '';
      const flags = [item.corrupted ? 'Corrupted' : '', item.mirrored ? 'Mirrored' : ''].filter(Boolean).join(', ');
      const craftTag = flags ? flags : `${item.openSlots} open craft slots`;
      lines.push(`- [${item.slot}] ${item.rarity} ${item.name} (${item.baseType}, ilvl ${item.itemLevel || '?'}, ${craftTag}): ${modSummary}${runeSummary}`);
    }
  }

  if (build.charms?.length || build.flasks?.length || build.emptyJewelSockets?.length) {
    lines.push('\nFlasks, Charms & Jewels:');
    if (build.flasks?.length) {
      lines.push(`- Flasks: ${build.flasks.map((f) => `${f.name} (${f.baseType}${f.mods?.length ? `: ${f.mods.slice(0, 2).join('; ')}` : ''})`).join(' | ')}`);
    }
    if (build.charms?.length) {
      lines.push(`- Charms: ${build.charms.map((c) => `${c.name} (${c.baseType})`).join(' | ')}`);
    } else {
      lines.push('- Charms: NONE EQUIPPED');
    }
    if (build.jewels?.length) {
      lines.push(`- Equipped Jewels (${build.jewels.length}): ${build.jewels.slice(0, 5).map((j) => `${j.name} (${(j.mods || []).slice(0, 3).join('; ')})`).join(' | ')}`);
    }
    if (build.emptyJewelSockets?.length) {
      lines.push(`- EMPTY ALLOCATED JEWEL SOCKETS: ${build.emptyJewelSockets.length}`);
    }
  }

  if (analysis?.bottlenecks?.length) {
    lines.push('\nDetected Bottlenecks:');
    for (const b of analysis.bottlenecks) {
      lines.push(`- ${b.title}`);
    }
  }

  return lines.join('\n');
}

function parseBudgetToTradeCap(budgetStr = '1-5 div', divineExaltedRate = 120, currencyRatesExMap = null, options = {}) {
  // Preserve ANY positive finite verified exchange rate (never inflate e.g. 12.6 ex/div up to 20!)
  const requireVerifiedRates = options && typeof options === 'object' && options.verifiedRates !== undefined
    ? !Boolean(options.verifiedRates)
    : false;
  const parsedRate = Number(divineExaltedRate);
  const hasExplicitDivineMap = Number.isFinite(Number(currencyRatesExMap?.divine)) && Number(currencyRatesExMap.divine) > 0;
  const rate = hasExplicitDivineMap ? Number(currencyRatesExMap.divine) : (Number.isFinite(parsedRate) && parsedRate > 0 ? parsedRate : 120);
  const s = String(budgetStr || '1-5 div').trim().toLowerCase();

  // Preset tiers
  if (s === '<20 ex') {
    return { label: '< 20 ex', currency: 'exalted', maxAmount: 20, maxExalted: 20, saveUpCurrency: 'exalted', saveUpMin: 21, saveUpMax: 60 };
  }
  if (s === '20-100 ex') {
    return { label: '20–100 ex', currency: 'exalted', maxAmount: 100, maxExalted: 100, saveUpCurrency: 'divine', saveUpMin: 1, saveUpMax: 2 };
  }
  if (s === '1-5 div') {
    return { label: '1–5 div', currency: 'divine', maxAmount: 5, maxExalted: 5 * rate, saveUpCurrency: 'divine', saveUpMin: 6, saveUpMax: 12 };
  }
  if (s === '5-20 div') {
    return { label: '5–20 div', currency: 'divine', maxAmount: 20, maxExalted: 20 * rate, saveUpCurrency: 'divine', saveUpMin: 21, saveUpMax: 45 };
  }
  if (s === '20+ div') {
    return { label: '20+ div', currency: 'divine', maxAmount: 50, maxExalted: 50 * rate, saveUpCurrency: 'divine', saveUpMin: 51, saveUpMax: 120 };
  }

  // Reject negative budgets immediately
  if (/^\s*-\s*(?:\d|\.\d)/.test(s)) {
    return {
      label: budgetStr || 'Invalid budget',
      currency: 'exalted',
      maxAmount: 0,
      maxExalted: 0,
      insufficientForTradeCap: true,
      insufficientBudget: true,
      invalidBudget: true,
      saveUpCurrency: 'exalted',
      saveUpMin: 1,
      saveUpMax: 10,
    };
  }

  // Custom user budgets supporting Mirror, Divine, Exalted, Chaos, Annul, Vaal, Regal, Alchemy!
  // Strictly anchor the entire custom budget token (handling leading decimals like ".5 div", zero budgets like "0 mirror", and rejecting unknown units like "100 potatoes").
  const cleanCustom = s.replace(/^[~≈<>=\s]+/, '').replace(/\s+(?:orbs?|budget|max)\s*$/i, '').trim();
  const numMatch = cleanCustom.match(/^((?:\d+(?:\.\d+)?|\.\d+))\s*(mirror|mirrors|mir|div|divine|divines|d|chaos|c|annul|annulment|vaal|regal|alchemy|alch|ex|exalt|exalted|exalts|e)?$/i);
  if (numMatch) {
    const val = Number(numMatch[1]);
    if (!Number.isFinite(val) || val <= 0) {
      return {
        label: budgetStr || '0 ex',
        currency: 'exalted',
        maxAmount: 0,
        maxExalted: 0,
        insufficientForTradeCap: true,
        insufficientBudget: true,
        saveUpCurrency: 'exalted',
        saveUpMin: 1,
        saveUpMax: 5,
      };
    }
    const unit = String(numMatch[2] || 'ex').toLowerCase();
    const fmtFrac = (n) => String(Number(Number(n).toFixed(2)));
    if (/^mir/.test(unit)) {
      const liveMirrorEx = Number(currencyRatesExMap?.mirror);
      if (!(Number.isFinite(liveMirrorEx) && liveMirrorEx > 0) && (requireVerifiedRates || (options && options.verifiedRates === false))) {
        return {
          label: `${val} mirror${val === 1 ? '' : 's'} (unverified rate)`,
          currency: 'mirror',
          maxAmount: 0,
          maxExalted: 0,
          insufficientForTradeCap: true,
          insufficientBudget: true,
          unverifiedRate: true,
          saveUpCurrency: 'divine',
          saveUpMin: 1,
          saveUpMax: 2,
        };
      }
      const mirrorEx = Number.isFinite(liveMirrorEx) && liveMirrorEx > 0 ? liveMirrorEx : (450 * rate);
      const maxEx = Number((val * mirrorEx).toFixed(4));
      // Floor to 1 decimal place so converted Divine cap NEVER exceeds maxEx!
      const divEq = Math.floor((maxEx / rate) * 10) / 10;
      if (divEq < 0.1) {
        const capEx = Math.floor(maxEx);
        return {
          label: `${val} mirror${val === 1 ? '' : 's'} (~${fmtFrac(maxEx)} ex)`,
          currency: 'exalted',
          maxAmount: capEx,
          maxExalted: maxEx,
          insufficientForTradeCap: capEx < 1,
          insufficientBudget: capEx < 1,
          saveUpCurrency: 'exalted',
          saveUpMin: Math.max(1, Math.ceil(maxEx * 1.25)),
          saveUpMax: Math.max(2, Math.ceil(maxEx * 2.4)),
        };
      }
      return {
        label: `${val} mirror${val === 1 ? '' : 's'}`,
        currency: 'divine',
        maxAmount: divEq,
        maxExalted: maxEx,
        insufficientForTradeCap: false,
        saveUpCurrency: 'divine',
        saveUpMin: Number((divEq * 1.1).toFixed(1)),
        saveUpMax: Number((divEq * 1.5).toFixed(1)),
      };
    }
    if (/^d/.test(unit)) {
      const maxEx = Number((val * rate).toFixed(4));
      return {
        label: `${val} div`,
        currency: 'divine',
        maxAmount: val,
        maxExalted: maxEx,
        insufficientForTradeCap: false,
        saveUpCurrency: 'divine',
        saveUpMin: Number((val * 1.15).toFixed(1)),
        saveUpMax: Number((val * 2.25).toFixed(1)),
      };
    }
    // Convert secondary PoE 2 currencies into honest Exalted-Orb equivalents (prefer live verified rates when provided!)
    const liveRateOf = (k, fallback) => {
      const n = Number(currencyRatesExMap?.[k]);
      if (Number.isFinite(n) && n > 0) return n;
      if (requireVerifiedRates || (options && options.verifiedRates === false)) return null;
      return fallback;
    };
    const isSecondary = /^c|^annul|^vaal|^regal|^alch/.test(unit);
    const exMultiplier =
      /^c/.test(unit) ? liveRateOf('chaos', 2.5) : // PoE 2 Chaos Orbs typically trade above Exalted (~2–4 ex each)
      /^annul/.test(unit) ? liveRateOf('annul', 8) :
      /^vaal/.test(unit) ? liveRateOf('vaal', 0.5) :
      /^regal/.test(unit) ? liveRateOf('regal', 0.15) :
      /^alch/.test(unit) ? liveRateOf('alchemy', 0.25) : 1;
    if (isSecondary && (!Number.isFinite(exMultiplier) || exMultiplier <= 0)) {
      return {
        label: `${val} ${unit} (unverified rate)`,
        currency: unit,
        maxAmount: 0,
        maxExalted: 0,
        insufficientForTradeCap: true,
        insufficientBudget: true,
        unverifiedRate: true,
        saveUpCurrency: 'exalted',
        saveUpMin: 1,
        saveUpMax: 5,
      };
    }
    // Preserve exact fractional Exalted value and floor the Trade search cap so purchasing power is NEVER exceeded!
    const rawEx = Number((val * exMultiplier).toFixed(4));
    const capEx = Math.floor(rawEx);
    const insufficientForTradeCap = capEx < 1;
    const displayUnit = /^c/.test(unit) ? 'chaos' : /^annul/.test(unit) ? 'annul' : /^vaal/.test(unit) ? 'vaal' : /^regal/.test(unit) ? 'regal' : /^alch/.test(unit) ? 'alch' : 'ex';
    const labelStr = displayUnit === 'ex' ? `${val} ex` : `${val} ${displayUnit} (~${fmtFrac(rawEx)} ex)`;
    return {
      label: labelStr,
      currency: 'exalted',
      maxAmount: capEx,
      maxExalted: rawEx,
      insufficientForTradeCap,
      insufficientBudget: insufficientForTradeCap,
      saveUpCurrency: rawEx * 2 >= rate ? 'divine' : 'exalted',
      saveUpMin: rawEx * 2 >= rate ? 1 : Math.max(1, Math.ceil(rawEx * 1.25)),
      saveUpMax: rawEx * 2 >= rate ? Math.max(2, Math.ceil((rawEx * 2.5) / rate)) : Math.max(2, Math.ceil(rawEx * 2.4)),
    };
  }

  // Unrecognized custom budget string: fail closed instead of inventing a 3-divine cap!
  return {
    label: budgetStr || 'Invalid budget',
    currency: 'exalted',
    maxAmount: 0,
    maxExalted: 0,
    insufficientForTradeCap: true,
    insufficientBudget: true,
    invalidBudget: true,
    saveUpCurrency: 'exalted',
    saveUpMin: 1,
    saveUpMax: 10,
  };
}

/**
 * Accepts EITHER a Target Path of Building 2 code / pobb.in link OR a web Build Guide URL
 * (Maxroll, Mobalytics, poe.ninja, YouTube, PoE forums, etc.).
 */
async function parseTargetBuildInput(rawInput = '') {
  const input = String(rawInput || '').trim();
  if (!input) return null;

  // 1. Target PoB2 Code or pobb.in link -> full decoded build object for exact slot-by-slot diff!
  if (looksLikePobCode(input)) {
    try {
      const xml = await resolvePobInputToXml(input);
      if (xml) {
        const targetBuild = parsePobXml(xml, { characterNameHint: 'Target Guide Build' });
        if (targetBuild) {
          return {
            kind: 'pob2',
            sourceInput: input.slice(0, 120),
            label: `Target PoB2: Lvl ${targetBuild.level} ${targetBuild.ascendClassName || targetBuild.className} (${targetBuild.mainSkillName})`,
            targetBuild,
            guideUrl: /^https?:\/\//i.test(input) ? input : null,
            guideExcerpt: '',
          };
        }
      }
    } catch {
      // Fall through if pobb.in failed; treat as URL below
    }
  }

  // 2. Build Guide Web URL -> strictly public HTTP(S) hosts only (SSRF guard + 1 MB streamed cap!)
  if (/^https?:\/\//i.test(input)) {
    let title = '';
    let excerpt = '';
    try {
      const html = await fetchTextWithTimeout(input, {
        timeoutMs: 7000,
        maxBytes: 1024 * 1024,
        allowedHosts: TARGET_BUILD_GUIDE_ALLOWED_HOSTS,
      });
      if (html) {
        const tMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        title = tMatch ? decodeXmlEntities(tMatch[1]).replace(/\s+/g, ' ').trim().slice(0, 120) : '';
        excerpt = html
          .replace(/<script[\s\S]*?<\/script>/gi, ' ')
          .replace(/<style[\s\S]*?<\/style>/gi, ' ')
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 3500);
      }
    } catch {
      // JS-rendered or blocked sites are totally fine — Gemini Google Search Grounding can still look up the URL!
    }
    return {
      kind: 'url',
      sourceInput: input,
      label: title || input.replace(/^https?:\/\/(?:www\.)?/i, '').slice(0, 72),
      targetBuild: null,
      guideUrl: input,
      guideExcerpt: excerpt,
    };
  }

  // 3. Plain-text guide name or notes (e.g. "Fubgun Lightning Spear Amazon")
  return {
    kind: 'note',
    sourceInput: input,
    label: input.slice(0, 80),
    targetBuild: null,
    guideUrl: null,
    guideExcerpt: input.slice(0, 2000),
  };
}

function diffCurrentVsTargetBuild(currentBuild, targetBuild) {
  if (!currentBuild || !targetBuild) return '';
  const lines = [
    `=== EXACT DIFF: CURRENT CHARACTER vs TARGET PoB2 BUILD ===`,
    `Target Build: Lvl ${targetBuild.level} ${targetBuild.ascendClassName || targetBuild.className} | Main Skill: ${targetBuild.mainSkillName}`,
    `Stats Comparison: DPS ${currentBuild.stats?.combinedDps || 0} -> Target ${targetBuild.stats?.combinedDps || 0} | EHP ${currentBuild.stats?.totalEhp || 0} -> Target ${targetBuild.stats?.totalEhp || 0} | Life+ES ${(currentBuild.stats?.life || 0) + (currentBuild.stats?.energyShield || 0)} -> Target ${(targetBuild.stats?.life || 0) + (targetBuild.stats?.energyShield || 0)} | Spirit ${currentBuild.stats?.spirit || 0} -> Target ${targetBuild.stats?.spirit || 0}`,
  ];

  // Missing Uniques & Slot-by-Slot Comparison
  const missingUniques = [];
  const slotDiffs = [];
  for (const [slot, tItem] of Object.entries(targetBuild.equipped || {})) {
    const cItem = currentBuild.equipped?.[slot];
    const isTargetUnique = String(tItem.rarity || '').toUpperCase() === 'UNIQUE';
    const hasSameUnique = cItem && String(cItem.name || '').toLowerCase() === String(tItem.name || '').toLowerCase();
    if (isTargetUnique && !hasSameUnique) {
      missingUniques.push(`[${slot}] ${tItem.name} (${tItem.baseType})`);
    }
    const targetMods = (tItem.mods || []).slice(0, 4).join(' ; ');
    slotDiffs.push(
      `- [${slot}] Current: ${cItem ? `${cItem.rarity} ${cItem.name}` : 'EMPTY'}  ==>  Target: ${tItem.rarity} ${tItem.name}${targetMods ? ` (${targetMods})` : ''}`
    );
  }
  if (missingUniques.length) {
    lines.push('\nMissing Target Uniques:\n- ' + missingUniques.join('\n- '));
  }
  if (slotDiffs.length) {
    lines.push('\nSlot-by-Slot Target Gear:\n' + slotDiffs.slice(0, 12).join('\n'));
  }

  // Missing Active & Support Gems
  const curGemSet = new Set();
  for (const sk of currentBuild.skills || []) {
    if (sk.activeSkill?.name) curGemSet.add(sk.activeSkill.name.toLowerCase());
    for (const sup of sk.supports || []) curGemSet.add(String(sup.name || '').toLowerCase());
  }
  const missingGems = [];
  for (const sk of targetBuild.skills || []) {
    if (!sk.enabled) continue;
    const missingSupps = (sk.supports || []).filter((g) => g.enabled && !curGemSet.has(String(g.name || '').toLowerCase())).map((g) => g.name);
    const activeMissing = sk.activeSkill?.name && !curGemSet.has(sk.activeSkill.name.toLowerCase());
    if (activeMissing || missingSupps.length) {
      missingGems.push(`${sk.activeSkill?.name || sk.label}${activeMissing ? ' (MISSING ACTIVE)' : ''}${missingSupps.length ? ` — missing supports: ${missingSupps.join(', ')}` : ''}`);
    }
  }
  if (missingGems.length) {
    lines.push('\nMissing Target Skills / Supports:\n- ' + missingGems.slice(0, 8).join('\n- '));
  }

  return lines.join('\n');
}

function normalizeShoppingItemPrice({ item = {}, key = 'A', itemCount = 1, remainingBudgetEx = null, remainingItems = null, budgetCap, divineExaltedRate = 120 }) {
  const parsedRate = Number(divineExaltedRate);
  const rate = Number.isFinite(parsedRate) && parsedRate > 0 ? parsedRate : 120;
  const isSaveUp = key === 'C';
  const defaultCur = isSaveUp ? budgetCap.saveUpCurrency : budgetCap.currency;
  const itemCur = item.priceCurrency === 'divine' || item.priceCurrency === 'exalted' ? item.priceCurrency : null;
  const rawMax = Number(item.maxPrice);

  let currency = defaultCur;
  let maxPrice;
  let minPrice = null;

  if (isSaveUp) {
    currency = budgetCap.saveUpCurrency;
    minPrice = Number(budgetCap.saveUpMin || 0) || null;
    if (Number.isFinite(rawMax) && rawMax > 0) {
      const converted = itemCur && itemCur !== currency
        ? (currency === 'divine' ? Math.ceil(rawMax / rate) : Math.round(rawMax * rate))
        : rawMax;
      maxPrice = Math.max(converted, (minPrice || 0) + 1);
      maxPrice = Math.min(maxPrice, Math.max(budgetCap.saveUpMax * 1.5, (minPrice || 0) + 2));
    } else {
      maxPrice = budgetCap.saveUpMax;
    }
    if (minPrice !== null && maxPrice <= minPrice) {
      minPrice = null;
    }
  } else {
    const budgetEx = Number.isFinite(Number(budgetCap.maxExalted)) && Number(budgetCap.maxExalted) > 0
      ? Number(budgetCap.maxExalted)
      : Math.max(0, Number((budgetCap.currency === 'divine' ? budgetCap.maxAmount * rate : budgetCap.maxAmount) || 0));
    if (budgetCap.insufficientForTradeCap || budgetCap.insufficientBudget || budgetEx < 1) {
      return { currency: 'exalted', maxPrice: 0, minPrice: null, insufficientBudget: true };
    }
    // For ALL multi-item finite options (A, B, D), cap each individual slot so the combined option NEVER exceeds total budgetEx!
    const nItems = Math.max(1, Number(itemCount || 1));
    const remCount = Math.max(1, Number(remainingItems || nItems));
    const hasRem = remainingBudgetEx !== null && remainingBudgetEx !== undefined && Number.isFinite(Number(remainingBudgetEx));
    const availEx = hasRem
      ? Math.max(0, Math.min(budgetEx, Number(remainingBudgetEx)))
      : budgetEx;
    if (availEx <= 0) {
      return { currency: 'exalted', maxPrice: 0, minPrice: null, insufficientBudget: true };
    }
    const perSlotEvenEx = Math.floor((availEx * 100) / remCount) / 100;
    const maxAllowedEx = !isSaveUp && nItems > 1
      ? (hasRem
          ? (remCount > 1
              ? Math.max(0, Math.floor((availEx - (remCount - 1) * Math.min(availEx / remCount, Math.max(0, budgetEx * 0.2))) * 100) / 100)
              : availEx)
          : perSlotEvenEx)
      : availEx;
    const defaultShareEx = nItems > 1
      ? perSlotEvenEx
      : availEx;
    const targetEx = (Number.isFinite(rawMax) && rawMax > 0 && itemCur)
      ? Math.min(itemCur === 'divine' ? rawMax * rate : rawMax, maxAllowedEx)
      : Math.min(defaultShareEx, maxAllowedEx);

    if ((itemCur === 'divine' || targetEx >= rate * 1.2) && targetEx >= rate) {
      currency = 'divine';
      // Floor to 1 decimal place so converted cap NEVER exceeds the player's stated budget!
      maxPrice = Math.floor((targetEx / rate) * 10) / 10;
    } else {
      currency = 'exalted';
      maxPrice = targetEx >= 1 ? Math.floor(targetEx) : Number((Math.floor(targetEx * 100) / 100).toFixed(2));
    }
    if (!Number.isFinite(maxPrice) || maxPrice <= 0) {
      return { currency: 'exalted', maxPrice: 0, minPrice: null, insufficientBudget: true };
    }
  }

  return { currency, maxPrice, minPrice, insufficientBudget: false };
}

function formatShopperPlanForCoach(shopperPlan, bundleSimB = null) {
  if (!shopperPlan || typeof shopperPlan !== 'object' || !shopperPlan.shoppingOptions) return '';
  const lines = [];
  const recKey = shopperPlan.recommendedOption || '';
  const metaParts = [];
  if (recKey) metaParts.push(`AI Recommended: Option ${recKey}`);
  const budgetDisp = shopperPlan.budget || shopperPlan.budgetCap?.label || '';
  const focusDisp = shopperPlan.focusLabel || (shopperPlan.focusTick != null ? `Tick ${shopperPlan.focusTick}/7` : '');
  const tradeDisp = shopperPlan.tradeMode || shopperPlan.tradeBuyoutFilter || '';
  if (budgetDisp) metaParts.push(`Budget: ${budgetDisp}`);
  if (focusDisp) metaParts.push(`Focus: ${focusDisp}`);
  if (tradeDisp) metaParts.push(`Trade Filter: ${tradeDisp}`);
  if (shopperPlan.staleAfterBuildUpdate) metaParts.push('NOTE: Character was updated since this plan was generated (TREAT AS REFERENCE ONLY — re-simulate before trusting old numbers)');
  if (metaParts.length) lines.push(metaParts.join(' | '));
  if (shopperPlan.recommendedReason) lines.push(`Recommended Reason: ${String(shopperPlan.recommendedReason).slice(0, 320)}`);
  if (shopperPlan.summary) lines.push(`Shopper Summary: ${String(shopperPlan.summary).slice(0, 320)}`);

  const fmtSim = (s) => {
    if (!s || !s.ok) return '';
    const perSk = Array.isArray(s.perSkill) && s.perSkill.length > 1
      ? ` [${s.perSkill.slice(0, 4).map((p) => `${p.skillName}: ${p.dpsDeltaPct >= 0 ? '+' : ''}${p.dpsDeltaPct}%`).join(', ')}]`
      : '';
    const warn = Array.isArray(s.warnings) && s.warnings.length ? ` WARN: ${s.warnings.slice(0, 2).join('; ')}` : '';
    return `PoB2: ${s.dpsDeltaPct >= 0 ? '+' : ''}${s.dpsDeltaPct}% DPS${perSk}, ${s.ehpDeltaPct >= 0 ? '+' : ''}${s.ehpDeltaPct}% EHP${warn}`;
  };

  if (bundleSimB?.ok) {
    lines.push(`Option B Combined Bundle Sim (${(bundleSimB.slots || []).join(' + ')}): ${fmtSim(bundleSimB)}`);
  }

  for (const k of ['A', 'B', 'C', 'D']) {
    const opt = shopperPlan.shoppingOptions[k];
    if (!opt || typeof opt !== 'object') continue;
    const totalCostLabel = opt.totalEstimatedCost || opt.totalEstimate || '';
    lines.push(`Option ${k}${k === recKey ? ' [RECOMMENDED]' : ''}: ${opt.title || opt.label || 'Upgrade Option'}${totalCostLabel ? ` (~${totalCostLabel})` : ''}`);
    if (opt.why) lines.push(`  Why: ${String(opt.why).slice(0, 220)}`);
    for (const it of (Array.isArray(opt.items) ? opt.items.slice(0, 4) : [])) {
      const rawTargets = Array.isArray(it.targetMods) && it.targetMods.length ? it.targetMods : (Array.isArray(it.targetStats) ? it.targetStats : []);
      const targetMods = rawTargets.slice(0, 5).map((m) => (typeof m === 'string' ? m : `${m.text || m.mod || m.template || ''}${m.min ? ` (min ${m.min})` : ''}`)).filter(Boolean).join(', ');
      lines.push(`  - [${it.slot || 'Slot'}] ${it.title || it.itemName || 'Upgrade'}${it.estimatedCost ? ` (~${it.estimatedCost})` : ''}${targetMods ? ` | Target: ${targetMods}` : ''}`);
      const liveList = Array.isArray(it.liveListings) ? it.liveListings.slice(0, 4) : [];
      for (const l of liveList) {
        const listingName = l.itemName || l.name || l.typeLine || 'Item';
        const buyTag = l.isInstantBuyout ? `Instant Buyout${l.goldFee ? ` (${l.goldFee}g)` : ''}` : 'Whisper-Only';
        const pfTag = l.priceFixRisk && typeof l.priceFixRisk.score === 'number'
          ? ` | Price-Fix Risk ${l.priceFixRisk.score}%${l.priceFixRisk.likelyFixed ? ' (AUTO-COLLAPSED)' : ''}`
          : '';
        const simTag = l.pobSim?.ok ? ` | ${fmtSim(l.pobSim)}` : (l.pobSimError ? ` | PoB2 err: ${l.pobSimError}` : '');
        const combinedMods = [
          ...(Array.isArray(l.implicitMods) ? l.implicitMods : []),
          ...(Array.isArray(l.explicitMods) ? l.explicitMods : []),
          ...(Array.isArray(l.mods) ? l.mods : []),
        ].filter(Boolean);
        const modsBrief = combinedMods.length ? ` | Mods: ${combinedMods.slice(0, 5).join('; ').slice(0, 220)}` : '';
        const idTag = l.id ? ` [id:${String(l.id).slice(0, 14)}]` : '';
        lines.push(`    * ${l.priceText || `${l.amount || l.priceAmount || '?'} ${l.currency || l.priceCurrency || ''}`} — ${listingName}${idTag} [${buyTag}${pfTag}${simTag}]${modsBrief}`);
      }
    }
  }
  return lines.join('\n').slice(0, 9500);
}

function formatSimulationResultsForCoach(simulationResults = []) {
  if (!Array.isArray(simulationResults) || !simulationResults.length) return '';
  return simulationResults.map((s, idx) => {
    const label = s.label || s.slot || s.queryType || `Sim #${idx + 1}`;
    if (!s.ok) return `- [${idx + 1}] ${label}: Failed (${s.error || 'unknown error'})`;
    if (s.kind === 'history') {
      const hits = Array.isArray(s.matches) ? s.matches : [];
      if (!hits.length) return `- [${idx + 1}] History Search ("${s.query || ''}"): No matching archived messages found.`;
      return `- [${idx + 1}] History Search ("${s.query || ''}", ${hits.length} match${hits.length === 1 ? '' : 'es'}):\n` +
        hits.slice(0, 8).map((h) => `    * [${h.at ? String(h.at).slice(0, 16) : 'past'} ${h.role || 'chat'}] ${String(h.text || '').slice(0, 320)}`).join('\n');
    }
    if (s.kind === 'query') {
      if (s.queryType === 'skills') {
        const rows = (s.skills || []).slice(0, 14).map((r) => `#${r.socketGroupIndex} ${r.activeSkill}${r.measuredSkill && r.measuredSkill !== r.activeSkill ? ` (measured: ${r.measuredSkill})` : ''} (Lv${r.level}${r.enabled === false ? ', DISABLED' : ''}): DPS=${r.dps}, Avg=${r.averageDamage}, Speed=${r.speed}/s, Mana=${r.manaCost}, Supports=[${(r.supports || []).join(', ')}]`);
        return `- [${idx + 1}] PoB2 Live Skills Breakdown:\n    * ${rows.join('\n    * ') || 'None'}`;
      }
      if (s.queryType === 'gems') {
        const rows = (s.results || []).slice(0, 15).map((g) => `${g.name} [${g.isSupport ? `Support${g.lineage ? ', Lineage' : (g.tier ? `, T${g.tier}` : '')}` : 'Active'}, reqLv${g.reqLevel || 0}]${g.description ? ` — ${g.description.slice(0, 110)}` : ''}`);
        return `- [${idx + 1}] PoB2 Gems Query ("${s.query || ''}"): ${rows.join(' | ') || 'No matches'}`;
      }
      if (s.queryType === 'nodes') {
        const rows = (s.results || []).slice(0, 15).map((n) => `${n.name} (${n.type}${n.allocated ? ', ALLOCATED' : (n.pathDist != null ? `, ${n.pathDist} pts away` : '')}): ${(n.stats || []).slice(0, 3).join('; ')}`);
        return `- [${idx + 1}] PoB2 Tree Nodes Query ("${s.query || ''}"): ${rows.join(' | ') || 'No matches'}`;
      }
      if (s.queryType === 'uniques') {
        const rows = (s.results || []).slice(0, 8).map((u) => `${u.name} (${u.base || u.category}): ${String(u.summary || '').slice(0, 180)}`);
        return `- [${idx + 1}] PoB2 Uniques Query ("${s.query || ''}"): ${rows.join(' | ') || 'No matches'}`;
      }
      if (s.queryType === 'stats') {
        const st = s.stats || {};
        return `- [${idx + 1}] PoB2 Full Stats Snapshot: DPS=${st.combinedDps || 0}, EHP=${st.totalEhp || 0}, Life=${st.life || 0}, ES=${st.energyShield || 0}, Mana=${st.mana || 0}, Res F:${st.fireRes}/${st.fireResMax || 75} C:${st.coldRes}/${st.coldResMax || 75} L:${st.lightningRes}/${st.lightningResMax || 75} Ch:${st.chaosRes}/${st.chaosResMax || 75}, Crit=${st.critChance || 0}%/${st.critMulti || 100}%, Speed=${st.speed || 0}/s, Hit=${st.hitChance || 100}%, Deflect=${st.deflectChance || 0}%, SpiritUnres=${st.spiritUnreserved ?? 0}`;
      }
    }
    const perSk = Array.isArray(s.perSkill) && s.perSkill.length > 0
      ? ` | Per-Skill: ${s.perSkill.slice(0, 4).map((p) => `${p.skillName} ${p.dpsDeltaPct >= 0 ? '+' : ''}${p.dpsDeltaPct}% (${p.beforeDps}→${p.afterDps})`).join(', ')}`
      : '';
    const notesTxt = Array.isArray(s.notes) && s.notes.length ? ` [${s.notes.slice(0, 5).join('; ')}]` : '';
    const manaTxt = typeof s.manaDelta === 'number' && s.manaDelta !== 0 ? `, Mana ${s.manaDelta >= 0 ? '+' : ''}${s.manaDelta}` : '';
    const warnTxt = Array.isArray(s.warnings) && s.warnings.length ? ` [WARNINGS: ${s.warnings.join('; ')}]` : '';
    const codeTxt = s.hasShareCode || s.pobShareCode ? ' (PoB2 share code ready!)' : '';
    return `- [${idx + 1}] ${label}${notesTxt}: DPS ${s.dpsDeltaPct >= 0 ? '+' : ''}${s.dpsDeltaPct}%${perSk}, EHP ${s.ehpDeltaPct >= 0 ? '+' : ''}${s.ehpDeltaPct}%, Life ${s.lifeDelta >= 0 ? '+' : ''}${s.lifeDelta}, ES ${(s.esDelta || 0) >= 0 ? '+' : ''}${s.esDelta || 0}${manaTxt}${warnTxt}${codeTxt}`;
  }).join('\n');
}

function normalizeCoachAppFeedback(rawFeedback, rawSideThought, build = null, extraPiiNames = []) {
  const src = (rawFeedback && typeof rawFeedback === 'object' && rawFeedback.title)
    ? rawFeedback
    : (rawSideThought && typeof rawSideThought === 'object' && rawSideThought.title ? rawSideThought : null);
  if (!src) return null;
  const validAreas = new Set(['shopper', 'pob-lab', 'build-coach', 'trade', 'guide', 'overlay', 'other']);
  const validKinds = new Set(['bug', 'suggestion']);
  const validSevs = new Set(['low', 'medium', 'high']);
  const piiNames = [
    String(build?.characterName || '').trim(),
    ...(Array.isArray(extraPiiNames) ? extraPiiNames.map((n) => String(n || '').trim()) : []),
  ].filter((n) => n.length >= 3 && !/^(exile|player)$/i.test(n));
  const scrubPii = (str) => {
    let out = String(str || '').trim();
    for (const nm of piiNames) {
      const escRe = nm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      out = out.replace(new RegExp(`\\b${escRe}\\b`, 'gi'), '[redacted]');
    }
    // Also strip GGG account tags like Name#1234, emails, API keys, JWTs, auth headers, URL queries, and user paths
    out = out.replace(/\b(sk-[a-zA-Z0-9_-]{12,}|xai-[a-zA-Z0-9_-]{12,}|ek_[a-zA-Z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9_]{20,})\b/g, '[redacted-key]');
    out = out.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[redacted-token]');
    out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[redacted]');
    out = out.replace(/(POESESSID\s*=\s*)[^\s;,"']+/gi, '$1[redacted]');
    out = out.replace(/([A-Za-z]:[\\/]+Users[\\/]+)[^\\/\s"',}\]]+/gi, '$1<USER>');
    out = out.replace(/(\/Users\/|\/home\/)[^/\s"',}\]]+/g, '$1<USER>');
    out = out.replace(/(https?:\/\/)[^@\s/]+@/gi, '$1[redacted]@');
    out = out.replace(/(https?:\/\/[^\s?#]+)\?[^\s"'\])}>]+/gi, '$1?[redacted]');
    out = out.replace(/\b[A-Za-z0-9_]{2,32}#\d{4}\b/g, '[redacted-account]');
    out = out.replace(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g, '[redacted-email]');
    return out;
  };
  const title = scrubPii(src.title).slice(0, 140);
  if (!title) return null;
  const kind = validKinds.has(String(src.kind || '').toLowerCase()) ? String(src.kind).toLowerCase() : 'suggestion';
  const area = validAreas.has(String(src.area || '').toLowerCase()) ? String(src.area).toLowerCase() : 'shopper';
  const severity = validSevs.has(String(src.severity || '').toLowerCase()) ? String(src.severity).toLowerCase() : (kind === 'bug' ? 'medium' : 'low');
  const detail = scrubPii(src.detail || src.description || '').slice(0, 700);
  const evidence = scrubPii(src.evidence || '').slice(0, 500);
  return { kind, area, severity, title, detail, evidence };
}

function normalizeRecommendedMainSkills(rawList, build = null, currentSelectedLabels = []) {
  if (!Array.isArray(rawList) || !rawList.length || !build || !Array.isArray(build.skills)) return null;
  const enabledGroups = build.skills
    .map((sk, idx) => ({
      socketGroupIndex: Number(sk?.socketGroupIndex || idx + 1),
      name: String(sk?.activeSkill?.name || '').trim(),
      enabled: sk?.enabled !== false,
    }))
    .filter((g) => g.enabled && g.name);
  if (!enabledGroups.length) return null;

  const matchedNames = [];
  const matchedIndices = [];
  const seenIdx = new Set();
  for (const raw of rawList.slice(0, 4)) {
    const q = String(raw || '').trim().toLowerCase();
    if (!q) continue;
    const hit = enabledGroups.find((g) => g.name.toLowerCase() === q)
      || enabledGroups.find((g) => g.name.toLowerCase().includes(q) || q.includes(g.name.toLowerCase()));
    if (hit && !seenIdx.has(hit.socketGroupIndex)) {
      seenIdx.add(hit.socketGroupIndex);
      matchedNames.push(hit.name);
      matchedIndices.push(hit.socketGroupIndex);
    }
  }
  if (!matchedNames.length) return null;
  const curSet = new Set((Array.isArray(currentSelectedLabels) ? currentSelectedLabels : []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean));
  const sameSelection = curSet.size === matchedNames.length && matchedNames.every((n) => curSet.has(n.toLowerCase()));
  if (sameSelection) return null;
  return { skillNames: matchedNames, socketGroupIndices: matchedIndices };
}

module.exports = {
  isPob2BuildXml,
  CANONICAL_ACT_RESISTANCE_LEVEL_THRESHOLDS,
  FOCUS_LABELS,
  BUDGET_TIERS,
  PERMANENT_SWAPPABLE_BUFFS,
  EXPEDITION_SPECIAL_RUNES,
  REMOVED_EA_BUFF_NOTE,
  looksLikePobCode,
  resolvePobInputToXml,
  parsePobXml,
  extractPobConfigResistancePenalty,
  extractPobQuestRewards,
  detectEquippedWeaponProfile,
  filterExpeditionRunesForBuild,
  getEffectiveActResistances,
  analyzeBuild,
  summarizeBuildForAi,
  formatShopperPlanForCoach,
  formatSimulationResultsForCoach,
  normalizeCoachAppFeedback,
  normalizeRecommendedMainSkills,
  POE2_FALLBACK_STAT_IDS,
  normalizeUniqueName,
  isUniqueItemCard,
  isChaosInoculationBuild,
  isLifeCentricTradeStat,
  resolveTradeStatusOption,
  resolveTradeStatFilter,
  buildUpgradeTradeQuery,
  encodeTradeStateToken,
  buildTradeSearchUrl,
  parseBudgetToTradeCap,
  normalizeShoppingItemPrice,
  parseTargetBuildInput,
  diffCurrentVsTargetBuild,
};

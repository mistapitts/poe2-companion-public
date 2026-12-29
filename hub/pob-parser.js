const crypto = require('crypto');
const zlib = require('zlib');
const { knownSkillTags, knownSkillDescription } = require('./skill-tags');
const { redactText } = require('./privacy-sanitizer');
const { normalizeQueryType } = require('./coach-sim-schema');
const MAX_POB_XML_BYTES = 2 * 1024 * 1024;
// Raise this whenever the same PoB2 XML reads differently: a saved build below it is read again from its own XML.
const POB_PARSER_VERSION = 21;

const XML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeXmlEntities(str = '') {
  // One pass, so "&amp;lt;" stays the literal text "&lt;" instead of being decoded twice.
  return String(str).replace(/&(?:(amp|lt|gt|quot|apos)|#(\d{1,7})|#x([\da-fA-F]{1,6}));/g, (whole, name, dec, hex) => {
    if (name) return XML_ENTITIES[name];
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : whole;
  });
}

const XML_OPEN_TAG_RE = /<([A-Za-z_][\w:.-]*)/y;
const XML_ATTR_RE = /\s+([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
const XML_TAG_END_RE = /\s*(\/?)>/y;
const XML_CLOSE_TAG_RE = /<\/([A-Za-z_][\w:.-]*)\s*>/y;
// PoB2's settings file has the same root tag as a build but holds account sign-in data, so it is never accepted.
const POB_ACCOUNT_DATA_RE = /^(?:Accounts|accessToken|refreshToken|lastToken|lastRefreshToken|sessionId|poesessid|clientSecret|password)$/i;

// Reads a well-formed document into { name, attrs, children, text } nodes, or returns null. Everything that reads PoB2
// data walks this tree instead of searching the raw text, so a tag that is only quoted inside CDATA, a comment, an
// attribute or the player's notes is never taken for real build data. One forward pass, so hostile input stays linear.
function parseXmlTree(s) {
  const open = [];
  let root = null;
  let i = 0;
  const matchAt = (re, at) => {
    re.lastIndex = at;
    return re.exec(s);
  };
  while (i < s.length) {
    const parent = open[open.length - 1];
    const lt = s.indexOf('<', i);
    const text = s.slice(i, lt === -1 ? s.length : lt);
    if (parent) parent.text += decodeXmlEntities(text);
    else if (text.trim()) return null;
    if (lt === -1) break;

    if (s.startsWith('<!--', lt)) {
      const end = s.indexOf('-->', lt + 4);
      if (end === -1) return null;
      i = end + 3;
    } else if (s.startsWith('<![CDATA[', lt)) {
      const end = s.indexOf(']]>', lt + 9);
      if (end === -1 || !parent) return null;
      parent.text += s.slice(lt + 9, end);
      i = end + 3;
    } else if (s.startsWith('<?', lt)) {
      const end = s.indexOf('?>', lt + 2);
      if (end === -1) return null;
      i = end + 2;
    } else if (s.startsWith('</', lt)) {
      const close = matchAt(XML_CLOSE_TAG_RE, lt);
      if (!close || !parent || parent.name !== close[1]) return null;
      open.pop();
      i = XML_CLOSE_TAG_RE.lastIndex;
    } else {
      const tag = matchAt(XML_OPEN_TAG_RE, lt);
      if (!tag || POB_ACCOUNT_DATA_RE.test(tag[1]) || (root && !parent)) return null;
      const node = { name: tag[1], attrs: {}, children: [], text: '' };
      i = XML_OPEN_TAG_RE.lastIndex;
      for (let attr = matchAt(XML_ATTR_RE, i); attr; attr = matchAt(XML_ATTR_RE, i)) {
        if (POB_ACCOUNT_DATA_RE.test(attr[1]) || Object.hasOwn(node.attrs, attr[1])) return null;
        node.attrs[attr[1]] = decodeXmlEntities(attr[2] ?? attr[3]);
        i = XML_ATTR_RE.lastIndex;
      }
      const tagEnd = matchAt(XML_TAG_END_RE, i);
      if (!tagEnd) return null;
      i = XML_TAG_END_RE.lastIndex;
      if (parent) {
        parent.children.push(node);
        // Keeps the text on either side of a nested tag (PoB2 puts <ModRange/> inside <Item>) on separate lines.
        parent.text += '\n';
      } else {
        root = node;
      }
      if (!tagEnd[1]) open.push(node);
    }
  }
  return open.length ? null : root;
}

function xmlChildren(node, name) {
  return node ? node.children.filter((child) => child.name === name) : [];
}

function xmlChild(node, name) {
  return node?.children.find((child) => child.name === name) || null;
}

// PoB2 keeps several numbered sets (skills, items, config) and marks one active. When the marked one is missing it
// falls back to the first, but an active set that is present and empty really is empty.
function activeXmlSet(parent, setName, activeId) {
  const sets = xmlChildren(parent, setName);
  return sets.find((set) => set.attrs.id === (activeId || '1')) || sets[0] || null;
}

function readPob2BuildRoot(xmlText) {
  if (typeof xmlText !== 'string' || Buffer.byteLength(xmlText, 'utf8') > MAX_POB_XML_BYTES) return null;
  const root = parseXmlTree(xmlText);
  return root?.name === 'PathOfBuilding2' && xmlChild(root, 'Build') ? root : null;
}

function isPob2BuildXml(xmlText) {
  return readPob2BuildRoot(xmlText) !== null;
}

function explicitCharacterName(root) {
  return String(xmlChild(root, 'Build')?.attrs.characterName || '').trim();
}

const hashCharacterName = (name) => crypto.createHash('sha1').update(String(name || '').trim(), 'utf8').digest('hex');

// PoB2 itself writes no character name. After an import from the game it only keeps the SHA-1 of the name.
function importedCharacterHash(root) {
  const hash = String(xmlChild(root, 'Import')?.attrs.lastCharacterHash || '').trim().toLowerCase();
  return /^[0-9a-f]{40}$/.test(hash) ? hash : '';
}

/** What a build is called while nobody knows the name of its character. Real names contain no spaces. */
function unnamedCharacterLabel({ ascendClassName, className, level, pobCharacterHash }) {
  const kind = ascendClassName || className || 'Exile';
  return pobCharacterHash ? `${kind} #${pobCharacterHash.slice(0, 4)}` : `${kind} (Lvl ${level || '?'})`;
}
const isUnnamedCharacterLabel = (name) => /^\S.* (?:#[0-9a-f]{4}|\(Lvl [\d?]+\))$/.test(String(name || '').trim());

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

// Since PoB2 0.27 the same rewards are nodes of the 1.0 passive tree and no longer Config rows. The three tattoos share one ID.
const POB2_QUEST_REWARD_NODES = {
  34570: 'a1_beira_cold',
  46213: 'a1_king_spirit',
  17386: 'a1_candlemass_life',
  49308: 'a2_garukhan_light',
  22820: 'a2_titan_altar',
  14354: 'a3_ignagduk_spirit',
  49123: 'a3_blackjaw_fire',
  52660: 'a3_venom_draught',
  9654: 'a4_navali_mana',
  61963: 'a4_shark_fin_lesson',
  64768: 'a4_justice_flask',
  30762: 'a4_tattoo_shrines',
  61559: 'a4_tattoo_shrines',
  7855: 'a4_tattoo_shrines',
  48343: 'a5_cisterns_life',
  55625: 'a5_blighted_spirit',
};

// Nodes of the passive tree that cost no point: class and ascendancy starts, quest rewards, nodes granted for free and the
// options below a choose-one notable, whose point is spent on the notable itself.
const UNCOUNTED_PASSIVE_NODES = new Set([
  44683, 47175, 50459, 50986, 54447, 61525,
  74, 1583, 5162, 5852, 7120, 8305, 9994, 11495, 22147, 23710, 32534, 32699, 33812, 35535, 36252, 36365, 39383, 40721, 41736,
  42761, 45406, 46990, 55536, 59822, 62386, 63493,
  ...Object.keys(POB2_QUEST_REWARD_NODES).map(Number), 7753, 44745, 57906,
  8415, 9988, 28254, 8478, 13437, 18262, 18378, 32805, 46444, 49122,
  37, 664, 1718, 4495, 9710, 12795, 18940, 26283, 32952, 37397, 38004, 41875, 49874, 56331, 56618, 57253, 58379, 59542, 63259,
]);

// The jewel sockets of all tree versions. Sinister sockets and Zarokh's Gift are left out: they take special jewels only.
const JEWEL_SOCKET_NODES = new Set([
  344, 2491, 6230, 7960, 11753, 13511, 15438, 15484, 16878, 17820, 19598, 20785, 21984, 22613, 23788, 24912, 25809, 25970,
  26196, 26725, 27860, 28475, 28544, 29123, 31683, 32671, 32763, 33631, 33989, 34483, 36044, 36130, 36578, 36634, 38296, 38615,
  39047, 40415, 41263, 42747, 42961, 45196, 46882, 47055, 48768, 50864, 51396, 53779, 54127, 54258, 55190, 57242, 58953, 59740,
  60028, 60234, 60735, 61419, 61834, 63132,
]);

// Unlike the other sets, activeSpec counts positions. Very old files hold a single <Spec> without a <Tree>.
function readActiveSpec(root) {
  const tree = xmlChild(root, 'Tree');
  const specs = xmlChildren(tree || root, 'Spec');
  return specs[Number(tree?.attrs.activeSpec || 1) - 1] || specs[0] || null;
}

const specNodeIds = (spec) => (spec?.attrs.nodes || '').split(',').map((id) => id.trim()).filter(Boolean);

// Files saved before PoB2 had config sets keep their <Input> rows directly inside <Config>.
function readActiveConfig(root) {
  const config = xmlChild(root, 'Config');
  if (!config) return null;
  const activeSet = activeXmlSet(config, 'ConfigSet', config.attrs.activeConfigSet);
  return { hasConfigSet: Boolean(activeSet), inputs: xmlChildren(activeSet || config, 'Input').map((input) => input.attrs) };
}

function extractPobQuestRewards(xmlText = '', level = 1, options = {}) {
  return readPobQuestRewards(readPob2BuildRoot(xmlText), level, options);
}

function readPobQuestRewards(root, level = 1, { hasCharacterName = false } = {}) {
  const spec = readActiveSpec(root);
  const treeHoldsRewards = Number.parseInt(spec?.attrs.treeVersion, 10) >= 1;
  const allocated = new Set(treeHoldsRewards ? specNodeIds(spec) : []);
  const rewardNodes = Object.entries(POB2_QUEST_REWARD_NODES);
  if (rewardNodes.some(([nodeId]) => allocated.has(nodeId))) {
    const missing = new Set(rewardNodes.filter(([nodeId]) => !allocated.has(nodeId)).map(([, rewardId]) => rewardId));
    const collected = new Set(rewardNodes.map(([, rewardId]) => rewardId).filter((rewardId) => !missing.has(rewardId)));
    return { detected: true, collectedIds: [...collected], missingIds: [...missing], choices: {}, partialGroups: {} };
  }
  const cfg = readActiveConfig(root);
  if (!cfg || !cfg.hasConfigSet) {
    return { detected: false, collectedIds: [], missingIds: [], choices: {}, partialGroups: {} };
  }
  const inputsByName = new Map();
  let booleanFalseCount = 0;
  let booleanTrueCount = 0;
  for (const ia of cfg.inputs) {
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
      if (booleanFalseCount > 0 || (hasCharacterName && !treeHoldsRewards)) {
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
  // (b) never holds for a 1.0 tree: PoB2 0.27 writes no quest rows at all, so their absence says nothing there.
  const xmlHasCharName = Boolean(
    hasCharacterName ||
    explicitCharacterName(root) ||
    xmlChild(root, 'Import')?.attrs.lastAccountHash
  );
  const trustOmittedAsCollected = booleanFalseCount >= 1 || (!treeHoldsRewards && xmlHasCharName && Number(level || 1) >= 65);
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

// [type, label, family, base types]. Every name ends the base type, so "Pike of Storms" and "Bladed Staff" are read right.
// The single names at the end of a row are bases whose name does not say what they are.
const WEAPON_CLASSES = [
  ['trap', 'Trap', '', /\bTrap$/i],
  ['quiver', 'Quiver', '', /quiver$/i],
  ['focus', 'Focus', 'caster', /focus$/i],
  ['shield', 'Shield/Buckler', '', /(?:shield|buckler|targe|\bdefender|\bGlacial Fortress|\bGolden Flame)$/i],
  ['crossbow', 'Crossbow', 'martial', /(?:crossbow|\bConscripted Instrument|\bTrarthan Cannon)$/i],
  ['bow', 'Bow', 'martial', /bow$/i],
  ['quarterstaff', 'Quarterstaff', 'martial', /(?:quarterstaff|warstaff)$/i],
  ['staff', 'Staff', 'caster', /(?:staff|\bRotwood Oar)$/i],
  ['wand', 'Wand', 'caster', /(?:wand|\bRunic Fork)$/i],
  ['sceptre', 'Sceptre', 'caster', /sceptre$/i],
  ['talisman', 'Talisman', 'martial', /talisman$/i],
  ['flail', 'Flail', 'martial', /flail$/i],
  ['axe', 'Axe', 'martial', /(?:axe|cleaver|hatchet|halberd|glaive)$/i],
  ['spear', 'Spear', 'martial', /(?:spear|pike|harpoon|trident|javelin)$/i],
  ['mace', 'Mace', 'martial', /(?:mace|hammer|club|maul|sledge|pick|morning star)$/i],
  ['claw', 'Claw', 'martial', /claw$/i],
  ['dagger', 'Dagger', 'martial', /(?:dagger|knife|kris|dirk|\b(?:Ethereal|Hexed) Blade|\bMail Breaker|\bPlate Piercer|\bGlass Shank|\bCinquedea)$/i],
  ['sword', 'Sword', 'martial', /(?:sword|blade|rapier|scimitar|cutlass|falchion|sabre|messer|machete|kopis|claymore|montante|khanda|flamberge)$/i],
];

function weaponClassOf(item) {
  // A magic item has no base type of its own, only "Prefix Base of Suffix", and some bases carry a variant in brackets.
  const nameOf = (text) => String(text || '').replace(/ of .*$/i, '').replace(/\s*\([^)]*\)$/, '').trim();
  for (const text of [nameOf(item?.baseType), nameOf(item?.name)]) {
    const found = text && WEAPON_CLASSES.find(([, , , bases]) => bases.test(text));
    if (found) return found;
  }
  return null;
}

// Skills that only work with one of these weapons.
function weaponNeededBySkill(text) {
  const s = String(text || '').toLowerCase();
  if (/crossbow|\b(?:bolts?|grenade|rounds|ballista)\b|\b(?:explosive|incendiary|rapid) shot\b|\b(?:ice|shockburst) shards\b|\bplasma blast\b|\bsiege cascade\b|\bmortar cannon\b/.test(s)) return 'crossbow';
  if (/\bspear\b|\b(?:glacial|storm|whirlwind) lance\b|\bdisengage\b|\bfangs of frost\b|\bprimal strikes\b|\brake\b|\brapid assault\b|\bthunderous leap\b|\btwister\b|\bwhirling slash\b|\bspearfield\b/.test(s)) return 'spear';
  if (/\barrows?\b|bow\b|\b(?:ice|tornado|escape) shot\b|\b(?:freezing|magnetic) salvo\b|\blightning rod\b|\bsnipe\b|\bspiral volley\b|\btoxic growth\b/.test(s)) return 'bow';
  return '';
}

function hasThirdWeaponSet(build) {
  return build?.weaponSetCount===3 || [build?.passiveNodes,build?.allocatedPassives,
    build?.passives?.nodeIds,build?.passives?.allocatedPassives].some(rows=>Array.isArray(rows) &&
    rows.some(node=>node?.allocated!==false && String(node?.nodeId ?? node?.id ?? node)==='50042'));
}

function availableGear(build) {
  const third = hasThirdWeaponSet(build);
  return Object.entries(build?.equipped || {}).filter(([slot]) => third || !/ Set 3$/.test(slot)).map(([, item]) => item);
}

function preferredWeaponSkillGroup(build, playstyle = null) {
  const rawGroups = playstyle?.selectedSkillGroups?.length ? playstyle.selectedSkillGroups : build?.selectedSkillGroups;
  const groups = new Set((Array.isArray(rawGroups) ? rawGroups : []).map(Number));
  const rawNames = playstyle?.primarySkills?.length ? playstyle.primarySkills : build?.selectedMainSkills;
  const names = new Set((Array.isArray(rawNames) ? rawNames : []).map(coachSkillLabelKey).filter(Boolean));
  const enabled=eligibleCoachSkillChoices(build);
  const namedChoice=row=>[...names].some(name=>row.labels.has(name));
  return (enabled.find(row=>groups.has(Number(row.group.index ?? row.group.socketGroupIndex)) &&
    (!names.size || namedChoice(row))) || enabled.find(namedChoice))?.group;
}

/** The weapons the build fights with: those its main skill needs, else those of the weapon set that is in use. */
function mainWeaponSet(build) {
  const eq = build?.equipped || {};
  const unlocked = (number) => number !== 3 || hasThirdWeaponSet(build);
  const sets = [
    [eq['Weapon 1'] || eq['Main Hand'], eq['Weapon 2'] || eq['Off Hand']],
    [eq['Weapon 1 Swap'], eq['Weapon 2 Swap']],
    [eq['Weapon 1 Set 3'], eq['Weapon 2 Set 3']],
  ].map((items, i) => ({ number: i + 1, items: items.filter(Boolean) })).filter(({ items, number }) => items.length && unlocked(number));
  const preferred = preferredWeaponSkillGroup(build);
  const mainGroup = preferred || (build?.skills || []).find((s) => s.index === build?.mainSocketGroup);
  const assigned = mainGroup?.weaponSets?.map(weaponSetNumber).filter(Boolean);
  const active = weaponSetNumber(build?.activeWeaponSet);
  const candidates = sets.filter(({ number }) => !assigned?.length || assigned.includes(number));
  candidates.sort((a, b) => Number(b.number === active) - Number(a.number === active));
  const needed = weaponNeededBySkill(preferred?.activeSkill?.name || build?.mainSkillName);
  const chosen = candidates.find(({ items }) => needed && items.some((item) => weaponClassOf(item)?.[0] === needed)) || candidates[0];
  return chosen || { number: assigned?.find(unlocked) || (unlocked(active) && active) || 1, items: [] };
}

function detectEquippedWeaponProfile(build) {
  const types = new Set();
  const labels = [];
  const add = ([type, label, family]) => {
    types.add(type);
    if (family) types.add(family);
    labels.push(label);
  };
  const { items: weapons, number: weaponSet } = mainWeaponSet(build);
  const classes = weapons.map(weaponClassOf);
  classes.filter(Boolean).forEach(add);

  // Also infer weapon hint from main skill name only if NO weapon item was imported at all
  const skillText = [
    build?.mainSkillName || '',
    ...(Array.isArray(build?.selectedMainSkills) ? build.selectedMainSkills : []),
    ...(build?.skills || []).filter((s) => s.enabled).map((s) => `${s.activeSkill?.name || ''} ${(s.supports || []).map((g) => g.name).join(' ')}`),
  ].join(' ').toLowerCase();

  if (types.size === 0) {
    const needed = weaponNeededBySkill(build?.mainSkillName) || weaponNeededBySkill(skillText);
    if (needed) add(WEAPON_CLASSES.find(([type]) => type === needed));
  }

  return {
    types,
    weapons,
    weaponSet,
    weaponTypes: classes.map((entry) => entry?.[0]),
    // A trap has no sockets, so nothing about weapon runes applies to it.
    hasAnyWeapon: classes.some((found) => found?.[0] !== 'trap') || (!classes.length && types.size > 0),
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
  const offensiveGearText = availableGear(build)
    .filter(item => !coachWeaponSet(item?.slot) || coachWeaponSet(item.slot) === wp.weaponSet)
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
  const uncappedEle = ['fire', 'cold', 'lightning'].some((element) => eff && eff[`${element}Res`] < (eff[element]?.target ?? eff.target));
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

const POB_SHARE_ALLOWED_HOSTS = new Set([
  'pobb.in',
  'www.pobb.in',
  'maxroll.gg',
  'www.maxroll.gg',
  'pob.codes',
  'www.pob.codes',
  'api.pob.codes',
  'poe2db.tw',
  'www.poe2db.tw',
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

function inflatePobCode(raw = '') {
  const compact = String(raw || '').replace(/\s+/g, '');
  if (compact.length < 40 || compact.length > 1024 * 1024) return null;
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(compact)) return null;
  const cleanB64 = compact.replace(/-/g, '+').replace(/_/g, '/');
  const buf = Buffer.from(cleanB64, 'base64');
  try {
    return zlib.inflateSync(buf, { maxOutputLength: MAX_POB_XML_BYTES }).toString('utf8');
  } catch {
    try {
      return zlib.inflateRawSync(buf, { maxOutputLength: MAX_POB_XML_BYTES }).toString('utf8');
    } catch {
      return null;
    }
  }
}

function tryInflatePobCodeToXml(raw = '') {
  const xml = inflatePobCode(raw);
  return xml && isPob2BuildXml(xml) ? xml : null;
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
  const poe2db = s.match(/^https?:\/\/(?:www\.)?poe2db\.tw\/pob\/([A-Za-z0-9_-]{4,64})(?:[/?#].*)?$/i);
  if (poe2db) {
    return {
      provider: 'poe2db.tw',
      urls: [`https://poe2db.tw/pob/${poe2db[1]}/raw`],
    };
  }
  // These share links are recognized to give copy/paste guidance, never to fetch their raw endpoints.
  const ninja = s.match(/^https?:\/\/(?:www\.)?poe2?\.ninja\/(poe2\/)?pob\/(?:raw\/)?([A-Za-z0-9_-]{4,64})(?:[/?#].*)?$/i);
  if (ninja) {
    const parsed = new URL(s);
    const site = parsed.hostname.toLowerCase().replace(/^www\./,'');
    return { provider: site, site, pageUrl: parsed.origin + parsed.pathname, blockedImport: true, urls: [] };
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

async function fetchTextWithTimeout(url, { timeoutMs = 8000, maxBytes = 2 * 1024 * 1024, allowedHosts = null, signal = null } = {}) {
  let currentUrl = url;
  for (let hop = 0; hop < 3; hop += 1) {
    signal?.throwIfAborted?.();
    const u = new URL(currentUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Unsupported URL protocol');
    if (isPrivateOrBlockedHost(u.hostname)) throw new Error('Blocked private/local URL host');
    if (allowedHosts && !allowedHosts.has(u.hostname.toLowerCase())) {
      throw new Error(`Host not allowed: ${u.hostname}`);
    }
    await assertHostResolvesPublic(u.hostname);
    signal?.throwIfAborted?.();

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const reqSignal = signal ? AbortSignal.any([ctrl.signal, signal]) : ctrl.signal;
    try {
      const res = await fetch(currentUrl, {
        signal: reqSignal,
        headers: { 'User-Agent': require('./ggg-exchange-history').USER_AGENT },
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

/** The build in a code, an XML text or an answer of a share site: `xml` for a PoB2 build, or `isPoe1` for one of the first game. */
function readBuildText(text) {
  let code = text;
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text);
      code = String(parsed.code || parsed.pob || parsed.build || parsed.data || '').trim();
    } catch { /* no JSON, so read it as it is */ }
  }
  const xml = code.includes('<PathOfBuilding') ? code : inflatePobCode(code);
  if (xml && isPob2BuildXml(xml)) return { xml, isPoe1: false };
  return { xml: null, isPoe1: /<PathOfBuilding[\s>]/.test(xml || '') };
}

async function readPobInput(rawInput = '', { signal = null } = {}) {
  const input = String(rawInput || '').trim();
  const shareSpec = parsePobShareUrl(input);
  if (!shareSpec) return readBuildText(input);
  if (shareSpec.blockedImport) return { xml: null, isPoe1: false, error: new Error('This site does not allow this app to download its build links. Copy the PoB2 export code and paste it here, or use a pobb.in link.') };
  let result = null;
  let error = null;
  for (const u of shareSpec.urls) {
    signal?.throwIfAborted?.();
    try {
      const read = readBuildText((await fetchTextWithTimeout(u, { allowedHosts: POB_SHARE_ALLOWED_HOSTS, signal })).trim());
      if (read.xml) return read;
      if (!result || read.isPoe1) result = read;
    } catch (err) {
      if (signal?.aborted) throw err;
      error = err;
    }
  }
  return result || { xml: null, isPoe1: false, error };
}

async function resolvePobInputToXml(rawInput = '') {
  const { xml, error } = await readPobInput(rawInput);
  if (error) throw error;
  return xml;
}

/**
 * PoB2 writes the lines of every version and variant of an item, and names the chosen ones in "Selected ...:" lines.
 * Returns whether a line belongs to the chosen ones, by the same rules as PoB2.
 */
function pobVariantFilter(lines) {
  const chosen = { version: [], base: [], variant: [], group: new Map() };
  for (const line of lines) {
    const m = /^Selected (Version|Base Variant|Variant Group|(?:Alt )?Variant(?: (?:Two|Three|Four|Five))?):\s*(\d+)(?:\s*=\s*(\d+))?/i.exec(line);
    if (!m) continue;
    const kind = m[1].toLowerCase();
    if (kind === 'variant group') chosen.group.set(m[2], m[3]);
    else chosen[kind === 'version' ? 'version' : kind === 'base variant' ? 'base' : 'variant'].push(m[2]);
  }
  const idsOf = (line, tag) => line.match(new RegExp(`\\{${tag}:([^{}]*)\\}`, 'i'))?.[1].match(/\d+/g) || null;
  const includesOne = (ids, picked) => !ids || !picked.length || ids.some((id) => picked.includes(id));
  return (line) => {
    const variant = idsOf(line, 'variant');
    if (!includesOne(idsOf(line, 'version'), chosen.version) || !includesOne(idsOf(line, 'base'), chosen.base)) return false;
    if (!chosen.group.size) return includesOne(variant, chosen.variant);
    const groups = idsOf(line, 'group');
    return groups ? groups.some((id) => Boolean(variant?.includes(chosen.group.get(id)))) : !variant;
  };
}

const OPPOSITE_CHANGE = { increased: 'reduced', reduced: 'increased', more: 'less', less: 'more' };
const roundToStep = (value, steps) => (Math.sign(value) * Math.floor(Math.abs(value) * steps + 0.5)) / steps;

// The steps in which a value rolls, and those in which it is shown. PoB2 looks both up per modifier (Data/ModScalability.lua);
// these wordings cover the modifiers whose rolls are not whole numbers.
function rollSteps(range, before, after) {
  if (/^ seconds?\b/i.test(after) && !/ for $/i.test(before)) return [1000, 100];
  if (/^ metres?\b/i.test(after)) return [10, 10];
  if (/ charges per second\b/i.test(after) || (/^(?:Regenerate|Lose) $/i.test(before) && /^% of maximum Life per second$/i.test(after))) return [60, 100];
  if (/ per second\b/i.test(after)) return [60, 10];
  if (/\.\d/.test(range) || /^% (?:to .*Critical Hit Chance|of .* Damage Leeched as )/i.test(after) || /\bleech(?:es)? $/i.test(before)) return [100, 100];
  return [1, 1];
}

const ROLL_RE = /([+-]?)(?:\((-?\d+(?:\.\d+)?)-(-?\d+(?:\.\d+)?)\)|(?<![\d.])(\d+(?:\.\d+)?))(?:%( )(increased|reduced|more|less)\b)?/g;

/**
 * PoB2 saves "+(40-59) to maximum Life" together with the position of the roll (0 to 1) and, for a changed corrupted item,
 * a multiplier. Returns the line with the value the item really has, rounded as PoB2 rounds it. A range without a position
 * stays a range: the build does not say what was rolled.
 */
function resolveRolledLine(line, position, corruption = 1) {
  if (position === undefined && corruption === 1) return line;
  return line.replace(ROLL_RE, (whole, sign, min, max, fixed, space, change, at) => {
    const before = line.slice(0, at);
    if (fixed ? (corruption === 1 || !/^(?:Adds (?:\S+ to )?)?$/i.test(before)) : position === undefined) return whole;
    const tail = change ? `% ${change}` : '';
    const [steps, shownSteps] = rollSteps(fixed || whole, before, tail + line.slice(at + whole.length));
    // Lua keeps 14 digits between two calculations, which decides some roundings.
    let value = fixed ? Number(fixed) : Number((Number(min) + position * (max - min)).toPrecision(14));
    if (sign === '-') value = -value;
    const plus = sign === '+' && value > 0 ? '+' : '';
    const opposite = change && value < 0;
    value = roundToStep(Math.abs(value) * steps, 1) * (value < 0 && !opposite ? -1 : 1);
    if (corruption !== 1) value = Math.trunc(value * corruption + 0.5);
    value = roundToStep(value / steps, shownSteps) || 0;
    return `${plus}${value}${opposite ? `% ${OPPOSITE_CHANGE[change]}` : tail}`;
  });
}

function numericTag(line, tag) {
  const value = Number.parseFloat(new RegExp(`\\{${tag}:([^{}]*)\\}`).exec(line)?.[1]);
  return Number.isFinite(value) ? value : undefined;
}

// Normalized ordered lines of PoB2 0.27 prefix, suffix, veiled and bloodmarked
// mods (Data/Mod*.lua). Keep the signatures available for XML-only imports.
const customAffixesByFirstLine = new Map();
for (const signature of require('./custom-affix-signatures.json')) {
  const choices = customAffixesByFirstLine.get(signature[0]) || [];
  choices.push(signature);
  customAffixesByFirstLine.set(signature[0], choices);
}

// LocalIncreased*AndLife tiers in PoB2 0.27 Data/ModItem.lua, paired by tier.
const defenceLifeTiers = [
  [6, 13, 7, 10], [14, 20, 11, 19], [21, 26, 20, 25],
  [27, 32, 26, 32], [33, 38, 33, 41], [39, 42, 42, 49],
];

function countHybridLines(lines, hasRecords) {
  let extra = 0;
  for (let i = 0; i < lines.length; i++) {
    const choices = customAffixesByFirstLine.get(lines[i]?.text);
    if (!choices) continue;
    let length = 1;
    for (const signature of choices) {
      // Two independent flat resources or flat and percentage defence are
      // indistinguishable from a pair in plain custom text. Only join these
      // with explicit paired-mod evidence, never promise a spare slot on a guess.
      if (!lines[i].kind && signature.length === 2) {
        const [flat, second] = signature;
        const resourcePair = flat === 'to maximum life' && second === 'to maximum mana';
        const sameDefence = flat.startsWith('to ') && second === 'increased ' + flat.replace(/^to (?:maximum )?/, '');
        const defence = /^to (?:armour|evasion rating|maximum energy shield)$/;
        const separateDefences = defence.test(flat) && defence.test(second);
        const separateResists = /^to maximum \w+ resistance$/.test(flat) && /^to \w+ resistance$/.test(second);
        const weaponRolls = flat === 'increased physical damage' && second === 'to accuracy rating';
        const separateLife = /^increased (?:armour|evasion(?: rating)?|energy shield)(?: and (?:evasion(?: rating)?|energy shield))?$/.test(flat) && second === 'to maximum life'
          && (!hasRecords || !defenceLifeTiers.some(([lo, hi, minLife, maxLife]) => lines[i].roll >= lo && lines[i].roll <= hi
            && lines[i + 1]?.roll >= minLife && lines[i + 1]?.roll <= maxLife));
        if (resourcePair || sameDefence || separateDefences || separateResists || weaponRolls || separateLife) continue;
      }
      if (signature.length > length && signature.every((text, j) =>
        lines[i + j]?.kind === lines[i].kind && lines[i + j]?.text === text)) length = signature.length;
    }
    extra += length - 1;
    i += length - 1;
  }
  return extra;
}

const POB_MOD_STATUS_FIELDS=Object.freeze({
  crafted:'craftedMods', fractured:'fracturedMods', desecrated:'desecratedMods',
  sanctified:'sanctifiedMods', bloodmarked:'bloodmarkedMods', mutated:'mutatedMods', cultivated:'mutatedMods',
});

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
  let catalyst, catalystQuality;
  let sockets = '';
  let runes = [];
  let runeSocketNames = [];
  let implicits = [];
  let implicitsLeft = 0;
  let corrupted = false;
  let mirrored = false;
  let sanctified = false;
  let unmodifiable = false;
  let customAffixes = 0;
  const customLines = [];
  let prefixes = 0;
  let suffixes = 0;
  let hasAdvancedTags = false;
  const mods = [], modStatuses = {};
  const isChosenVariant = pobVariantFilter(lines);
  let beforeImplicits = lines.some((line) => /^Implicits:\s*\d/i.test(line));

  for (const line of lines) {
    // Some exporters quote PoB2's own <ModRange id="1" range="0.5"/> tags inside the item text; they are not modifiers.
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
    const catalystType=/^Catalyst:\s*([\p{L}\p{N}][\p{L}\p{N} -]{0,59})$/iu.exec(line);
    const catalystAmount=/^Catalyst\s*Quality:\s*\+?(\d{1,3})%?$/i.exec(line);
    if (catalystType) {
      catalyst=catalystType[1];
      continue;
    }
    if (catalystAmount && Number(catalystAmount[1])<=100) {
      catalystQuality=Number(catalystAmount[1]);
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
      implicitsLeft = Number(RegExp.$1) || 0;
      beforeImplicits = false;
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
    if (/^Unmodifiable$/i.test(line)) {
      unmodifiable = true;
      continue;
    }
    if (/^Sanctified$/i.test(line)) {
      sanctified = true;
      continue;
    }
    if (/^(?:Split|Unidentified|Unreleased|Allow Duplicate Variants|Elder Item|Shaper Item|Synthesised Item|Fractured Item|Desecrated)$/i.test(line)) {
      continue;
    }
    // Written among the implicits, but not counted as one.
    if (/^(?:\{[^{}]+\})*Requires Class\s/i.test(line)) {
      continue;
    }
    if (/^Prefix:\s*(?!None$)\S/i.test(line)) prefixes++;
    if (/^Suffix:\s*(?!None$)\S/i.test(line)) suffixes++;
    if (/^(?:Unreleased|Allow Duplicate Variants|Unique ID|Item Class|Item Version|Version|Selected Version|Base Type Id|Base Variant|Selected Base Variant|Selected Variant Group|LevelReq|Requires Level|Requires Class|Requirements|Variant|Selected Variant|Has Alt Variant(?:\s+(?:Two|Three|Four|Five))?|Selected Alt Variant(?:\s+(?:Two|Three|Four|Five))?|Cluster Jewel [^:]*|Crafted|Prefix|Suffix|Armour|Evasion|Energy Shield|Runic Ward|Ward|Block Chance|Spirit|Physical Damage|Elemental Damage|Chaos Damage|Attacks per Second|Critical Hit Chance|Weapon Range|Reload Time|Charm Slots|Radius|Limited to|League|Catalyst|CatalystQuality|Talisman Tier|Influence|Memory Strands|ArmourBasePercentile|EvasionBasePercentile|EnergyShieldBasePercentile|QualityBasePercentile):/i.test(line)) {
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
    // PoB2 lists the base types of all variants, tagged, before the modifiers.
    if (beforeImplicits && line.startsWith('{')) {
      continue;
    }
    // "Implicits: N" counts runes, switched-off lines and the lines of other variants too.
    const isImplicit = implicitsLeft > 0;
    if (isImplicit) implicitsLeft -= 1;
    // Drop PoB mod tags like {crafted}, {rune}, {fractured}, {desecrated}, {tags:...}, {range:...}
    const cleaned = resolveRolledLine(line.replace(/\{[^{}]+\}/g, '').trim(), numericTag(line, 'range'), numericTag(line, 'corruptedRange'));
    if (!cleaned || /\{disabled\}/i.test(line) || !isChosenVariant(line)) continue;
    if (/\{rune\}/i.test(line)) {
      runes.push(cleaned);
      continue;
    }
    // Store each selected roll's status separately from its numerical text.
    for (const field of new Set([...line.matchAll(/\{(crafted|fractured|desecrated|sanctified|bloodmarked|mutated|cultivated)\}/gi)]
      .map(match=>POB_MOD_STATUS_FIELDS[match[1].toLowerCase()]))) {
      (modStatuses[field] ||= []).push(cleaned);
    }
    if (isImplicit) implicits.push(cleaned);
    if (!isImplicit && /\{custom\}/i.test(line)) {
      const text = cleaned.toLowerCase().replace(/[+-]?\d+(?:\.\d+)?%?/g, '').replace(/\s+/g, ' ').trim();
      const kind = line.match(/\{(?:desecrated|bloodmarked)\}/i)?.[0]?.toLowerCase() || '';
      customLines[mods.length] = { kind, text, roll: Number(cleaned.match(/\d+/)?.[0]) };
      customAffixes++;
    }
    mods.push(cleaned);
  }

  if (!baseType) baseType = name;
  // Combine rune effect lines (prefer actual effect text; fall back to runeSocketNames if no {rune} lines present)
  const effectiveRunes = runes.length ? runes : runeSocketNames;
  const socketCount = sockets ? (sockets.match(/[SRBGWA]/gi) || []).length : 0;
  const occupiedRuneSockets = runeSocketNames.length || (runes.length ? Math.min(socketCount || runes.length, runes.length) : 0);
  // Count ONLY explicit non-implicit, non-rune mods toward the 6-affix Rare cap (0 if nothing can be added any more)!
  // A hybrid affix has multiple display lines, but only one PoB affix record.
  const hybridLines = countHybridLines(customLines, prefixes + suffixes > 0);
  const explicitModCount = prefixes + suffixes ? prefixes + suffixes + customAffixes - hybridLines : Math.max(0, mods.length - implicits.length - hybridLines);
  const openSlots = rarity.toUpperCase() === 'RARE' && !corrupted && !mirrored && !sanctified && !unmodifiable ? Math.max(0, 6 - explicitModCount) : 0;

  return {
    rarity,
    name: name || baseType || 'Equipped Item',
    baseType: baseType || name || '',
    itemLevel,
    quality,
    ...(catalyst?{catalyst}:{}),
    ...(catalystQuality===undefined?{}:{catalystQuality}),
    sockets,
    socketCount,
    occupiedRuneSockets,
    runes: effectiveRunes,
    runeSocketNames,
    implicits,
    corrupted,
    mirrored,
    sanctified,
    unmodifiable,
    mods,
    ...modStatuses,
    openSlots,
    hasAdvancedTags,
    prefixes,
    suffixes,
  };
}

function extractPobConfigResistancePenalty(xmlText = '') {
  return readPobResistancePenalty(readPob2BuildRoot(xmlText));
}

function readPobResistancePenalty(root) {
  const cfg = readActiveConfig(root);
  if (!cfg) return null;
  const input = cfg.inputs.find((ia) => ia.name === 'resistancePenalty' && ia.number !== undefined && Number.isFinite(Number(ia.number)));
  // PoB2 omits resistancePenalty when left on defaultIndex=7 (Endgame -60%)
  return input ? Number(input.number) : -60;
}

/**
 * Elemental resistances as the character has them now. `fire`, `cold` and `lightning` hold the value, the cap the build
 * reaches (75% unless PoB2 shows another one) and the target to aim for: the cap in the endgame, less during the campaign.
 */
function getEffectiveActResistances(build, overrideStats = null) {
  const xmlStats = build?.stats || {};
  const s = overrideStats || xmlStats;
  const level = Number(build?.level || 1);
  // Canonical PoE 2 campaign resistance boundaries matching pob_worker.lua inferCampaignActFromLevel:
  // <=16 (Act 1, 0), <=31 (Act 2, -10), <=44 (Act 3, -20), <=54 (Act 4, -30), <=60 (Act 5, -40), <=65 (Act 6, -50), >=66 (Endgame, -60)
  const scenarioAct = Number(build?.campaignAct);
  const confirmedEndgame = build?.endgameResPenalty === true || /^endgame\b/i.test(build?.furthestAct || '') ||
    overrideStats?.appliedResPenalty === -60;
  const act = confirmedEndgame ? 7 : Number.isInteger(scenarioAct) && scenarioAct >= 1 && scenarioAct <= 7
    ? scenarioAct : 1 + CANONICAL_ACT_RESISTANCE_LEVEL_THRESHOLDS.filter((start) => level >= start).length;
  const actPenalty = act === 1 ? 0 : -10 * (act - 1);
  const target = [25, 40, 55][act - 1] || 75;

  const cfgPenalty = Number.isFinite(build?.configResistancePenalty)
    ? Number(build.configResistancePenalty)
    : extractPobConfigResistancePenalty(build?.rawXml || '');

  // Apply only the difference between the saved scenario and the character's current act.
  const shouldAdjust = !build?.liveResAdjusted && Number.isFinite(cfgPenalty) && cfgPenalty !== actPenalty;
  const offset = shouldAdjust ? actPenalty - cfgPenalty : 0;
  const isNumber = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
  // The build file has no cap of its own, but a value with something left above the cap is the cap.
  const xmlCap = field => isNumber(xmlStats[`${field}Max`]) ? Number(xmlStats[`${field}Max`])
    : Math.max(75, Number(xmlStats[field]) || 0);
  const adj = (field) => {
    const v = xmlStats[field];
    if (!isNumber(v)) return NaN;
    return shouldAdjust ? Math.min(Math.max(xmlCap(field), Number(v)), Number(v) + Math.max(0, Number(xmlStats[`${field}OverCap`]) || 0) + offset) : Number(v);
  };
  const perElement = (field, value) => {
    const cap = Math.max(isNumber(s[`${field}Max`]) ? Number(s[`${field}Max`]) : xmlCap(field), Number.isFinite(value) ? value : 0);
    return { value, cap, target: target < 75 ? Math.min(target, cap) : cap };
  };
  const result = (fireRes, coldRes, lightningRes, adjustedFromEndgameDefault) => ({
    fireRes,
    coldRes,
    lightningRes,
    fire: perElement('fireRes', fireRes),
    cold: perElement('coldRes', coldRes),
    lightning: perElement('lightningRes', lightningRes),
    target,
    actPenalty,
    adjustedFromEndgameDefault,
  });

  // Live PoB2 engine stats (pobLab.unbuffed/bossing) already apply exact Act penalty;
  // if a partial Lab object omits a resistance field, fall back per-element to XML instead of returning NaN!
  if (overrideStats && overrideStats !== xmlStats) {
    const pickRes = (field) => (isNumber(s[field]) ? Number(s[field]) : adj(field));
    return result(pickRes('fireRes'), pickRes('coldRes'), pickRes('lightningRes'), false);
  }

  return result(adj('fireRes'), adj('coldRes'), adj('lightningRes'), shouldAdjust && cfgPenalty === -60);
}

const SKILL_LEVEL_TYPES = require('./skill-level-types.json');

// The five Voices slots are ordered by their named socket aliases in the 1.0 tree.
const VOICES_SOCKETS = ['62152', '26178', '23960', '39087', '3367'];
const GRANTS_VOICES_SOCKETS = /^Allocates (\d+) (?:additional )?(?:Sinister )?Jewel Sockets?$/i;

// PoB exports the socket names and a flattened list of rolled modifiers, not
// which socket owns each line. Recognize the known Idol effects conservatively.
const IDOL_BONDED = require('./pob-idol-bonded.json');
const { readSavedOffense } = require('./pob-saved-offense');
const bondKey = line => String(line).toLowerCase().replace(/\d+(?:\.\d+)?/g, '#').replace(/\s+/g, ' ').trim();

function weaponSetNumber(value) {
  const set=typeof value==='string' ? Number(value) : value;
  return [1,2,3].includes(set) ? set : undefined;
}

function coachWeaponSet(slot) {
  if (/^weapon\s*[12]\s+set 3$/i.test(slot)) return 3;
  if (/^weapon\s*(?:[12]\s+swap|swap\s+[12])$/i.test(slot)) return 2;
  if (/^weapon\s*[12]$/i.test(slot)) return 1;
  return null;
}

function coachActiveWeaponSet(data, fallback=1) {
  const set = [data?.measuredWeaponSet,data?.activeWeaponSet].map(weaponSetNumber).find(Boolean);
  return set ?? (data?.useSecondWeaponSet === true ? 2 : data?.useSecondWeaponSet === false ? 1 : fallback);
}
function hasBondedRunes(build) {
  const activeSet = coachActiveWeaponSet(build);
  if (build?.bondedRunesBySet && Object.hasOwn(build.bondedRunesBySet, activeSet)) return build.bondedRunesBySet[activeSet] === true;
  if (build?.bondedRunesChecked === true) return build.bondedRunesActive === true;
  if (build?.passiveNodes?.some?.(id => String(id) === '42253' || id === 'Wisdom of the Maji')) return true;
  return Object.entries(build?.equipped || {}).some(([slot, item]) =>
    (!coachWeaponSet(slot) || coachWeaponSet(slot) === activeSet) &&
    item?.mods?.some?.(line => /^(?:Allocates Wisdom of the Maji|Gain the benefits of Bonded modifiers on Runes(?: and Idols)?|Runes (?:have|gain|use) (?:their )?Bonded modifiers)$/i.test(line)));
}
function bondedLine(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim().replace(/^(?:\{[^{}\r\n]+\}\s*)+/, '');
  return (/^Bonded\s*:\s*(.+)$/i.exec(text) || /^(.+?)\s*\(bonded\)\s*$/i.exec(text))?.[1]?.trim() || null;
}

// Read boundaries also use this on older imports. No written save is changed.
function activeRuneItem(item, enabled, { weaponSetActive = true } = {}) {
  if (!item || typeof item !== 'object') return item;
  const clean = { ...item };
  const names = (Array.isArray(item.runeSocketNames) ? item.runeSocketNames : [])
    .filter(name => typeof name === 'string').map(name => name.trim().toLowerCase());
  const socketEvidence = [...(Array.isArray(item.runes) ? item.runes : []), ...(Array.isArray(item.mods) ? item.mods : [])];
  const local = weaponSetActive && names.includes('fox idol') && socketEvidence.some(line => typeof line === 'string' &&
    /^(?:Other )?Idols socketed in this item gain the benefits of their Bonded modifiers[.]?$/i.test(line.trim().replace(/^(?:\{[^{}\r\n]+\}\s*)+/, '')));
  const permitted = new Set(names.filter(name => name !== 'fox idol').flatMap(name =>
    Object.hasOwn(IDOL_BONDED, name) ? IDOL_BONDED[name].map(bondKey) : []));
  const inactive = new Set(Array.isArray(item.inactiveRunes) ? item.inactiveRunes : []);
  for (const field of ['runes', 'mods', 'implicits', 'implicitMods', 'explicitMods', 'craftedMods', 'fracturedMods', 'desecratedMods', 'sanctifiedMods', 'bloodmarkedMods', 'mutatedMods', 'runeMods', 'enchantMods']) {
    if (!Array.isArray(item[field])) continue;
    clean[field] = item[field].flatMap(line => {
      if (typeof line !== 'string' || /\{disabled(?:[:}])/i.test(line)) return [];
      const bonded = bondedLine(line);
      if (!bonded) return [line];
      if (weaponSetActive && (enabled === true || (local && permitted.has(bondKey(bonded))))) return ['Bonded: ' + bonded];
      inactive.add('[Inactive: requires Bonded activation] Bonded: ' + bonded);
      return [];
    });
  }
  if (inactive.size) clean.inactiveRunes = [...inactive];
  return clean;
}
function inferFlaskType(item) {
  const type=[item?.flaskType,item?.type].map(value=>typeof value==='string'?value.trim().toLowerCase():'')
    .find(value=>['life','mana','utility'].includes(value));
  if (type) return type;
  const labels=[item?.baseType,item?.name].filter(value=>typeof value==='string');
  for (const label of labels) {
    if (/\blife flask\b/i.test(label)) return 'life';
    if (/\bmana flask\b|\bLavianga['’]s Spirits\b/i.test(label)) return 'mana';
    if (/\butility flask\b/i.test(label)) return 'utility';
  }
  return labels.some(label=>/\bflask\b/i.test(label)) ? 'utility' : '';
}

function isMetaTriggerGem(g) {
  const nm = String(g?.name || '').toLowerCase();
  const sid = String(g?.skillId || '').toLowerCase();
  return (
    /^meta/i.test(sid) ||
    /^cast on\b/i.test(nm) ||
    /\binvocation\b/i.test(nm) ||
    /\bblasphemy\b/i.test(nm) ||
    /\bcast when\b/i.test(nm) || nm === 'spellslinger' ||
    /\btriggers?\b/i.test(nm)
  );
}

// A socket-group choice is an index among enabled active skills, not all
// sockets. Support gems never take a slot in this ordering. Use saved name
// metadata when available, and leave choices without a reported name unknown.
function savedMainActiveSkillName(group, index=group?.mainActiveSkill, reported=group?.mainActiveSkillName, reviewedSet=null) {
  const indexKnown=Number.isSafeInteger(index) && index>=1 && index<=100;
  const name=value=>typeof value==='string'?value.trim().slice(0,100):'';
  const selectedName=name(reported);
  const boundSet=coachWeaponSet(group?.slot);
  const permits=(row,set)=>Array.isArray(row?.weaponSets) ? row.weaponSets.some(value=>weaponSetNumber(value)===set) :
    (weaponSetNumber(row?.weaponSet) ?? set)===set;
  const groupSets=(reviewedSet===null?[1,2,3]:[weaponSetNumber(reviewedSet)])
    .filter(set=>set && (!boundSet || boundSet===set) && permits(group,set));
  if (!group || group.enabled===false || !groupSets.length || !indexKnown && !selectedName) return '';
  const list=Array.isArray(group.gems)?group.gems:[];
  const others=Array.isArray(group.otherActiveGems)?group.otherActiveGems:[];
  const rows=[...list,...others,group.activeSkill].filter(gem=>gem && gem.isSupport!==true && name(gem.name));
  const enabled=gem=>gem?.enabled!==false && groupSets.some(set=>permits(gem,set));
  const identifiable=gem=>gem && rows.some(row=>name(row.name).toLowerCase()===name(gem.name).toLowerCase() && enabled(row));
  const recorded=rows.find(gem=>name(gem.name).toLowerCase()===selectedName.toLowerCase());
  if (selectedName && identifiable(recorded)) return name(recorded.name);
  if (selectedName && !rows.length) return selectedName;
  // Keep the original index mapping until eligibility is checked. Filtering
  // first can shift the index onto another socket instead of resolving safely.
  const active=list.filter(gem=>gem?.isSupport===false && gem.enabled!==false);
  const indexed=indexKnown?(active[index-1] ?? (index===1 && !active.length?group.activeSkill:null)):null;
  if (identifiable(indexed)) return name(indexed.name);
  const primary=group.activeSkill;
  const trigger=group.isMetaGroup===true || primary && isMetaTriggerGem(primary);
  return name((trigger && rows.find(gem=>name(gem.name)!==name(primary?.name) && identifiable(gem)) ||
    (identifiable(primary)?primary:rows.find(identifiable)))?.name);
}

function parsePobXml(xmlText = '', { characterNameHint = '', overrideCharacterName = '' } = {}) {
  const root = readPob2BuildRoot(xmlText);
  if (!root) return null;

  // 1. <Build ...> attributes
  const buildNode = xmlChild(root, 'Build');
  const buildAttrs = buildNode.attrs;

  // 2. <PlayerStat stat="..." value="..."/>
  const stats = {};
  for (const { attrs: a } of xmlChildren(buildNode, 'PlayerStat')) {
    if (a.stat) {
      const raw=typeof a.value==='string'?a.value.trim():a.value;
      if (raw===undefined || raw===null || raw==='') continue;
      const num = Number(raw);
      stats[a.stat] = Number.isFinite(num) ? num : raw;
    }
  }

  // A minion skill has its damage here, while its PlayerStat values are 0.
  const minionStats = {};
  for (const { attrs: a } of xmlChildren(buildNode, 'MinionStat')) {
    if (a.stat) minionStats[a.stat] = Number(a.value);
  }

  // Also capture FullDPSSkill entries
  const skillDpsBreakdown = [];
  for (const { attrs: a } of xmlChildren(buildNode, 'FullDPSSkill')) {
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
  const activeSpec = readActiveSpec(root);
  if (activeSpec) {
    treeVersion = activeSpec.attrs.treeVersion || '';
    passiveNodes = specNodeIds(activeSpec);
    for (const holder of [activeSpec, ...xmlChildren(activeSpec, 'Sockets')]) {
      for (const { attrs: soa } of xmlChildren(holder, 'Socket')) {
        if (soa.nodeId) {
          jewelSocketMap.push({ nodeId: String(soa.nodeId), itemId: String(soa.itemId || '0') });
        }
      }
    }
  }

  // 4. <Skills> -> ALL active skills, support gems, spirit gems (strictly scoped to activeSkillSet!)
  const skills = [];
  const skillsNode = xmlChild(root, 'Skills');
  const skillSource = activeXmlSet(skillsNode, 'SkillSet', skillsNode?.attrs.activeSkillSet) || skillsNode;
  let groupIdx = 0;
  const isSupportGemAttr = (ga, gName) => {
    if (ga.isSupport==='true' || ga.isSupport==='false') return ga.isSupport==='true';
    const sid = String(ga.skillId || '');
    const gid = String(ga.gemId || '');
    // PoB2 uses SkillGem for both kinds. Support is a token in effect and gem IDs,
    // while SupportingFirePlayer is an active minion skill.
    if (/SupportGem/i.test(gid) || /Support(?![a-z])/.test(sid) || /Support(?![a-z])/.test(gid)) return true;
    if (/SkillGem/i.test(gid) || /Player$/i.test(sid) || Object.hasOwn(SKILL_LEVEL_TYPES, gName.toLowerCase())) return false;
    if (/\bsupport\b/i.test(gName)) return true;
    // PoE 2 Tiered Support Gems end in Roman numerals (e.g. "Efficiency II", "Overabundance II", "Boundless Energy II")
    if (/\s+(?:I|II|III|IV|V)$/i.test(gName)) return true;
    return null; // unknown -> infer from position
  };

  for (const skillNode of xmlChildren(skillSource, 'Skill')) {
    const sa = skillNode.attrs;
    // PoB2 keeps item-granted groups the player deleted at the end of the set, only marked as removed.
    if (sa.removed === 'true') continue;
    groupIdx += 1;
    const enabled = sa.enabled !== 'false';
    const activeIndex=Number(sa.mainActiveSkill || 1);
    const mainActiveSkill=Number.isSafeInteger(activeIndex)&&activeIndex>=1&&activeIndex<=100?activeIndex:null;
    const allowedSets=hasThirdWeaponSet({passiveNodes})?[1,2,3]:[1,2];
    const setsFor=attributes=>allowedSets.filter(set=>attributes['set'+set]!=='false');
    const gems = [];
    for (const { attrs: ga } of xmlChildren(skillNode, 'Gem')) {
      // What an item grants without a gem (Thorns, explosions) has an empty name; PoB2 shows the label of the group.
      const gName = ga.nameSpec
        || (!gems.length && sa.label)
        || String(ga.skillId || '').replace(/Player$/, '').replace(/([a-z])([A-Z])/g, '$1 $2');
      if (!gName) continue;
      const explicitSup = isSupportGemAttr(ga, gName);
      const isSupport = explicitSup !== null ? explicitSup :
        gems.length > 0 && !gems.some(gem=>!gem.isSupport && gem.name===gName);
      const tags = isSupport ? [] : knownSkillTags(gName);
      const description = knownSkillDescription(gName);
      gems.push({
        name: gName,
        ...(description ? { description } : {}),
        skillId: ga.skillId || '',
        gemId: ga.gemId || '',
        level: Number(ga.level || 1),
        quality: Number(ga.quality || 0),
        enabled: ga.enabled !== 'false',
        ...([1,2,3].some(set=>['true','false'].includes(ga['set'+set])) ? {weaponSets:setsFor(ga)} : {}),
        isSupport,
        ...(tags.length ? { tags } : {}),
      });
    }
    if (gems.length) {
      const activeGems = gems.filter((g) => !g.isSupport);
      if (!activeGems.length) continue;
      const socketSet=coachWeaponSet(sa.slot || '');
      const groupSets=setsFor(sa).filter(set=>socketSet===null || socketSet===set);
      const canUse=(gem,set)=>gem.enabled!==false && (!Array.isArray(gem.weaponSets) || gem.weaponSets.includes(set));
      const firstActive=activeGems[0];
      const primaryActive=isMetaTriggerGem(firstActive)?firstActive:
        activeGems.find(gem=>groupSets.some(set=>canUse(gem,set))) || activeGems.find(gem=>gem.enabled) || firstActive;
      const isMetaGroup = isMetaTriggerGem(primaryActive) || sa.triggered === 'true';
      // A totem also casts its linked spell. Ordinary copies are independent
      // sockets and can keep the group available on different weapon sets.
      const castsLinked = isMetaGroup || /\btotem\b/i.test(primaryActive.name);
      const visibleSets=groupSets.filter(set=>castsLinked ? canUse(primaryActive,set) :
        activeGems.some(gem=>canUse(gem,set)));
      const triggeredActiveGems = castsLinked
        ? activeGems.filter(gem=>gem!==primaryActive && gem.enabled!==false) : [];
      const supportGems = gems.filter((g) => g.isSupport);
      const triggeredNames = triggeredActiveGems.map((g) => g.name);
      const visibleTriggerNames=triggeredActiveGems.filter(gem=>visibleSets.some(set=>canUse(gem,set))).map(gem=>gem.name);
      const displayLabel = visibleTriggerNames.length
        ? `${primaryActive.name} → ${visibleTriggerNames.join(', ')}`
        : primaryActive.name;

      skills.push({
        index: groupIdx,
        label: sa.label || primaryActive.name,
        displayLabel,
        slot: sa.slot || '',
        enabled: enabled && primaryActive.enabled !== false,
        weaponSets:visibleSets,
        mainActiveSkill,
        mainActiveSkillName:savedMainActiveSkillName({gems,activeSkill:primaryActive,enabled,weaponSets:visibleSets,isMetaGroup},mainActiveSkill),
        isMetaGroup,
        triggeredSkills: triggeredNames,
        activeSkill: primaryActive,
        supports: supportGems,
        gems,
      });
    }
  }

  // 5. <Items> -> <Item id="..."> + <ItemSet> slots
  const itemsNode = xmlChild(root, 'Items');
  const itemsById = new Map();
  for (const itemNode of xmlChildren(itemsNode, 'Item')) {
    if (itemNode.attrs.id) itemsById.set(itemNode.attrs.id, parsePobItemBlock(itemNode.text));
  }

  const equipped = {};
  const jewels = [];
  const flasks = [];
  const charms = [];
  const seenJewelSockets = new Set();
  const slotSource = activeXmlSet(itemsNode, 'ItemSet', itemsNode?.attrs.activeItemSet) || itemsNode;
  for (const { attrs: sla } of xmlChildren(slotSource, 'Slot')) {
    if (!sla.name || !sla.itemId || sla.itemId === '0') continue;
    const item = itemsById.get(sla.itemId);
    if (!item) continue;
    const slot = sla.name.replace(/^(Ring|Flask|Charm|Weapon)(\d)/i, '$1 $2');
    if (/jewel/i.test(slot)) {
      const nodeId = slot.match(/^(?:Tree\s+)?Jewel\s+(\d+)$/i)?.[1];
      const seenId = nodeId || slot.match(/\d+$/)?.[0];
      if (seenId) seenJewelSockets.add(seenId);
      jewels.push({ slot: nodeId ? `Tree Jewel ${nodeId}` : slot, ...(nodeId ? { nodeId } : {}), ...item });
    } else if (/flask/i.test(slot)) {
      const flaskType = inferFlaskType(item);
      const active = sla.active==='true' ? true : sla.active==='false' ? false : undefined;
      flasks.push({slot,...item,...(flaskType?{flaskType,type:flaskType}:{}),
        ...(active===undefined?{}:{active,flaskActive:active})});
    } else if (/charm/i.test(slot)) {
      charms.push({ slot, ...item });
    } else {
      equipped[slot] = { slot, ...item };
    }
  }
  const passiveSet = new Set(passiveNodes);
  const ordinaryActive = id => passiveSet.has(id) && !VOICES_SOCKETS.includes(id);
  const socketSources = [...jewels.filter(item => item.nodeId && ordinaryActive(item.nodeId)), ...jewelSocketMap
    .filter(row => ordinaryActive(row.nodeId)).map(row => itemsById.get(row.itemId)).filter(Boolean)];
  const grantedCount = socketSources.reduce((max, item) => /^Voices$/i.test(item.name) && /^Unique$/i.test(item.rarity)
    ? Math.max(max, ...(item.mods || []).map(line => Number(line.match(GRANTS_VOICES_SOCKETS)?.[1]) || 0)) : max, 0);
  const grantedSockets = VOICES_SOCKETS.slice(0, grantedCount);
  const canSocket = (id, item) => ordinaryActive(id) ||
    (grantedSockets.includes(id) && !/^(?:Unique|Relic)$/i.test(item.rarity));

  // Legacy ItemSet names and modern tree socket rows may refer to the same socket.
  // A dormant socket is not equipped just because the exported XML retains its jewel.
  for (let i = jewels.length - 1; i >= 0; i--) {
    if (jewels[i].nodeId && !canSocket(jewels[i].nodeId, jewels[i])) jewels.splice(i, 1);
  }
  seenJewelSockets.clear();
  for (const { nodeId, slot } of jewels) {
    const id = nodeId || slot.match(/\d+$/)?.[0];
    if (id) seenJewelSockets.add(id);
  }
  for (const sock of jewelSocketMap) {
    const item = itemsById.get(sock.itemId);
    if (!item || seenJewelSockets.has(sock.nodeId) || !canSocket(sock.nodeId, item)) continue;
    seenJewelSockets.add(sock.nodeId);
    jewels.push({ slot: `Tree Jewel ${sock.nodeId}`, nodeId: sock.nodeId, ...item });
  }
  const listedEmpty = new Set(jewelSocketMap.filter(s => s.itemId === '0').map(s => s.nodeId));
  const emptyJewelSockets = [...new Set([...passiveNodes.filter(id => ordinaryActive(id)
    && (listedEmpty.has(id) || JEWEL_SOCKET_NODES.has(Number(id)))), ...grantedSockets])]
    .filter(id => !seenJewelSockets.has(id));

  // Keep the Public XML summary's separate DPS and average-hit fields.
  const playerOffense = readSavedOffense(stats);
  const offense = playerOffense.value > 0 ? playerOffense : readSavedOffense(minionStats);
  const combinedDps = offense.usesAverage ? 0 : offense.rate;
  const averageHit = offense.average;
  const totalEhp = Number(stats.TotalEHP || 0);
  const life = Number(stats.Life || 0);
  const es = Number(stats.EnergyShield || 0);
  const mana = Number(stats.Mana || 0);
  const spirit = Number(stats.Spirit || 0);
  const armour = Number(stats.Armour || 0);
  const evasion = Number(stats.Evasion || 0);
  const blockChance = Number(stats.EffectiveBlockChance ?? stats.BlockChance ?? 0);
  const fireRes = Number(stats.FireResist ?? -60);
  const coldRes = Number(stats.ColdResist ?? -60);
  const lightningRes = Number(stats.LightningResist ?? -60);
  const chaosRes = Number(stats.ChaosResist ?? 0);
  const savedWeaponSet = Number(slotSource?.attrs.weaponSet ?? itemsNode?.attrs.weaponSet);
  const legacySwap = slotSource?.attrs.useSecondWeaponSet ?? itemsNode?.attrs.useSecondWeaponSet;
  const activeWeaponSet = [1, 2, 3].includes(savedWeaponSet) ? savedWeaponSet : legacySwap === 'true' ? 2 : 1;
  // Prefer the declared group if it can actually be used. Keep its measured
  // set even if both hands are empty; an eligible fallback replaces only an
  // unavailable main skill.
  const available = set=>set!==3 || hasThirdWeaponSet({passiveNodes});
  const selected=available(activeWeaponSet)?activeWeaponSet:1;
  const mainGroupIdx=Number(buildAttrs.mainSocketGroup || 1);
  const main=coachDefaultSkill({skills,passiveNodes,activeWeaponSet:selected,mainSocketGroup:mainGroupIdx},selected);
  const mainSkillGroup=main?.group || null;
  const mainSkillName=main?.evidence.display || (!skills.length?skillDpsBreakdown[0]?.name:'') || 'Unknown Skill';
  const mainActiveSkillName=main
    ? savedMainActiveSkillName(mainSkillGroup,mainSkillGroup.mainActiveSkill,mainSkillGroup.mainActiveSkillName,main.set) ||
      main.evidence.aliases[0] || main.evidence.primary.name
    : '';
  const measuredSet=main?.set ?? selected;
  const passiveWeaponSets = new Map();
  const weaponSetNodes = {};
  let weaponSetsComplete=Boolean(activeSpec) && passiveNodes.length<=260;
  for (const set of [1, 2, 3]) {
    const rows=xmlChildren(activeSpec, 'WeaponSet'+set).flatMap(specNodeIds);
    for (const id of rows) {
      if (!/^\d{1,16}$/.test(id) || !passiveSet.has(id)) continue;
      if (!passiveWeaponSets.has(id)) passiveWeaponSets.set(id, new Set());
      passiveWeaponSets.get(id).add(set);
    }
    if (rows.length>260 || rows.some(id=>!/^\d{1,16}$/.test(id) || !passiveSet.has(id))) weaponSetsComplete=false;
    weaponSetNodes[set]=[...new Set(rows.slice(0,260))];
  }
  const allocatedInSet = (set, id) => passiveSet.has(id) && (!passiveWeaponSets.has(id) || passiveWeaponSets.get(id).has(set));
  const allocatedHere = (id) => allocatedInSet(measuredSet, id);
  const wearsInSet = (set) => ({ slot }) => {
    const bound=coachWeaponSet(String(slot || '').trim());
    return bound===null || bound===set;
  };
  const wears = wearsInSet(measuredSet);
  const bondedModRe = /^(?:Allocates Wisdom of the Maji|Gain the benefits of Bonded modifiers on Runes(?: and Idols)?)$/i;
  const bondedForSet = (set) => allocatedInSet(set, '42253') || [...Object.values(equipped), ...jewels].filter(wearsInSet(set)).some(item =>
    item.mods?.some(line => bondedModRe.test(line)));
  const bondedRunesBySet = { 1: bondedForSet(1), 2: bondedForSet(2), 3: bondedForSet(3) };
  const bonded = bondedRunesBySet[measuredSet];
  const anySetBonded = bondedRunesBySet[1] || bondedRunesBySet[2] || bondedRunesBySet[3];
  for (const [slot, item] of Object.entries(equipped)) {
    const set = coachWeaponSet(slot);
    const isActive = !set || set === measuredSet;
    const checked = activeRuneItem(item, isActive ? bonded : false, { weaponSetActive: isActive });
    const shouldSnapshotSetActive = (set && !isActive) || (!set && !bonded && anySetBonded);
    if (shouldSnapshotSetActive) {
      const enableBonded = set ? bondedForSet(set) : true;
      const setActive = activeRuneItem(item, enableBonded, { weaponSetActive: true });
      const savedRunes = (setActive.runes || []).some(line => bondedLine(line)) ? setActive.runes : null;
      const savedMods = (setActive.mods || []).some(line => bondedLine(line)) ? setActive.mods : null;
      if (savedRunes || savedMods) {
        checked.bondedWhenSetActive = {
          ...(savedRunes ? { runes: savedRunes } : {}),
          ...(savedMods ? { mods: savedMods } : {}),
          ...(!enableBonded ? { localOnly: true } : {}),
        };
      }
    }
    if (set) checked.weaponSetActive = isActive;
    equipped[slot] = checked;
  }
  for (let i = 0; i < jewels.length; i++) jewels[i] = activeRuneItem(jewels[i], bonded);
  const wornMods = [...Object.values(equipped), ...jewels].filter(wears).flatMap((item) => [...item.mods, ...item.runes]);
  // Unconditional player caps on the 1.0 tree. Anoints and tree allocations
  // grant the same passive only once. Conditional bonuses require PoB's stats.
  for (const [id, name, element] of [['9928', 'Embracing Frost', 'Cold'], ['56988', 'Electric Blood', 'Lightning']]) {
    if (allocatedHere(id) || wornMods.some((line) => line.toLowerCase() === 'allocates ' + name.toLowerCase())) {
      wornMods.push('+1% to Maximum ' + element + ' Resistance');
    }
  }
  const resistanceCap = (element) => {
    const value = Number(stats[element + 'Resist']);
    const explicit = Number(stats[element + 'ResistMax']);
    if (Number.isFinite(explicit)) return Math.round(explicit);
    const missing = Number(stats['Missing' + element + 'Resist']);
    if (Number.isFinite(missing + value)) return Math.round(value + missing);
    // Saved builds may omit the missing amount. Only unconditional, equipped modifiers are known here.
    let bonus = 0;
    for (const line of wornMods) {
      const mod = line.match(/^([+-]\d+)% to (?:all )?Maximum (?:(Fire|Cold|Lightning|Elemental) )?Resistances?$/i);
      if (!mod) continue;
      const type = (mod[2] || 'elemental').toLowerCase();
      if (type === 'elemental' || type === element.toLowerCase() || (type === 'fire' && allocatedHere('48537'))) bonus += Number(mod[1]); // Forged in Flame
    }
    const modCap = bonus ? Math.min(90, 75 + bonus) : null;
    if (Number.isFinite(value) && Number(stats[element + 'ResistOverCap']) > 0) return Math.round(value);
    if (Number.isFinite(value) && value > 75) return modCap && modCap > value ? modCap : Math.round(value);
    return modCap;
  };
  const physMaxHit = Number(stats.PhysicalMaximumHitTaken || 0);
  const fireMaxHit = Number(stats.FireMaximumHitTaken || 0);
  const coldMaxHit = Number(stats.ColdMaximumHitTaken || 0);
  const lightningMaxHit = Number(stats.LightningMaximumHitTaken || 0);
  // PoB2 writes "inf" for somebody whom Chaos damage cannot hurt.
  const chaosImmune = stats.ChaosMaximumHitTaken === 'inf';
  const chaosMaxHit = chaosImmune ? 0 : Number(stats.ChaosMaximumHitTaken || 0);
  const moveSpeedMod = Number(stats.EffectiveMovementSpeedMod || 1);
  const moveSpeedPct = Math.round((moveSpeedMod - 1) * 100);

  const explicitXmlCharName = explicitCharacterName(root);
  const pobCharacterHash = importedCharacterHash(root);
  const ascendClassName = buildAttrs.ascendClassName && buildAttrs.ascendClassName !== 'None' ? buildAttrs.ascendClassName : '';
  const resolvedCharName = String(overrideCharacterName || '').trim()
    || explicitXmlCharName
    || String(characterNameHint || '').trim()
    || unnamedCharacterLabel({ ...buildAttrs, ascendClassName, pobCharacterHash });

  const parsed = {
    parserVersion: POB_PARSER_VERSION,
    coachMutationEvidence: 1,
    coachCatalystEvidence: 1,
    importedAt: new Date().toISOString(),
    source: 'pob2',
    characterName: resolvedCharName,
    explicitXmlCharacterName: explicitXmlCharName,
    pobCharacterHash,
    level: Number(buildAttrs.level || 1),
    className: buildAttrs.className || 'Exile',
    ascendClassName,
    mainSkillName,
    mainSocketGroup: mainSkillGroup?.index || mainGroupIdx,
    mainActiveSkill:mainSkillGroup?.mainActiveSkill ?? null,
    mainActiveSkillName,
    activeWeaponSet, measuredWeaponSet: measuredSet, weaponSetCount: available(3) ? 3 : 2,
    bondedRunesChecked: true, bondedRunesActive: bonded, bondedRunesBySet,
    treeVersion,
    configResistancePenalty: readPobResistancePenalty(root),
    pobQuestBuffs: readPobQuestRewards(root, Number(buildAttrs.level || 1), { hasCharacterName: Boolean(explicitXmlCharName) }),
    passiveNodeCount: passiveNodes.filter((id) => !UNCOUNTED_PASSIVE_NODES.has(Number(id))).length,
    passiveNodes: passiveNodes.slice(0, 260),
    ...(weaponSetsComplete ? {weaponSetNodes} : {}),
    stats: {
      combinedDps: Math.round(combinedDps),
      totalDps: Math.round(Number(stats.TotalDPS || combinedDps)),
      averageDamage: Math.round(Number(stats.AverageDamage || 0)),
      averageHit: Math.round(averageHit),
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
      fireResOverCap: Number(stats.FireResistOverCap || 0),
      coldResOverCap: Number(stats.ColdResistOverCap || 0),
      lightningResOverCap: Number(stats.LightningResistOverCap || 0),
      fireResMax: resistanceCap('Fire'),
      coldResMax: resistanceCap('Cold'),
      lightningResMax: resistanceCap('Lightning'),
      physMaxHit: Math.round(physMaxHit),
      fireMaxHit: Math.round(fireMaxHit),
      coldMaxHit: Math.round(coldMaxHit),
      lightningMaxHit: Math.round(lightningMaxHit),
      chaosMaxHit: Math.round(chaosMaxHit),
      chaosImmune,
      moveSpeedPct,
      str: Number.isFinite(stats.Str) && stats.Str>=0 ? Math.round(stats.Str) : null,
      dex: Number.isFinite(stats.Dex) && stats.Dex>=0 ? Math.round(stats.Dex) : null,
      int: Number.isFinite(stats.Int) && stats.Int>=0 ? Math.round(stats.Int) : null,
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
  // Without a player snapshot, calculation defaults are not saved measurements.
  if (!Object.keys(stats).length) {
    const hasMinionStats = Object.keys(minionStats).length > 0;
    const minionFields = new Set(['combinedDps', 'totalDps', 'averageHit', 'averageDamage', 'speed', 'critChance', 'critMulti', 'hitChance']);
    for (const key of Object.keys(parsed.stats)) {
      if (hasMinionStats && minionFields.has(key)) continue;
      if (typeof parsed.stats[key] === 'number') parsed.stats[key] = null;
    }
  }
  return parsed;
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
  '# to armour': 'explicit.stat_809229260',
  '# to evasion rating': 'explicit.stat_2144192055',
  '# to accuracy rating': 'explicit.stat_803737631',
  '# to maximum energy shield': 'explicit.stat_3489782002',
  '#% increased energy shield': 'explicit.stat_4015621042',
  '#% increased maximum energy shield': 'explicit.stat_2482852589',
  '#% increased armour': 'explicit.stat_2866361420',
  '#% increased evasion rating': 'explicit.stat_2106365538',
  '#% increased block chance': 'explicit.stat_4147897060',
  '# to spirit': 'explicit.stat_3981240776',
  '#% increased spirit': 'explicit.stat_1416406066',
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
  '#% total elemental resistance': 'pseudo.pseudo_total_elemental_resistance',
  '#% total resistance': 'pseudo.pseudo_total_resistance',
  '# total maximum life': 'pseudo.pseudo_total_life',
  '# total maximum mana': 'pseudo.pseudo_total_mana',
  '# total maximum energy shield': 'pseudo.pseudo_total_energy_shield',
  '#% total increased maximum energy shield': 'pseudo.pseudo_increased_energy_shield',
  '# total to strength': 'pseudo.pseudo_total_strength',
  '# total to dexterity': 'pseudo.pseudo_total_dexterity',
  '# total to intelligence': 'pseudo.pseudo_total_intelligence',
  '# total to all attributes': 'pseudo.pseudo_total_all_attributes',
  '# total to attributes': 'pseudo.pseudo_total_attributes',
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

// Models also write "Headhunter, Heavy Belt", "Headhunter (Corrupted)" or "Headhunter - Heavy Belt". No unique name
// contains any of these marks; a hyphen inside a name has no spaces around it.
const UNIQUE_NAME_END_RE = /\s*[,;:|()[\]"\u201c\u201d]\s*|\s+[-\u2013\u2014/]\s+/;
const UNIQUE_VARIANT_RE = /\b(double\s+corrupted|corrupted|uncorrupted|reliquary|foil|runemastered|runeforged|cultivated|replica|anointed)\b/gi;

/** The name alone, as the trade site knows it, or '' if there is none. */
function normalizeUniqueName(raw, baseType = '') {
  const base = String(baseType || '').trim().toLowerCase();
  const parts = (typeof raw === 'string' ? raw : '').split(UNIQUE_NAME_END_RE).map((part) => part.trim()).filter(Boolean);
  let name = parts.find((part) => part.toLowerCase() !== base && !/^unique\b/i.test(part)) || '';
  name = name.replace(/^(?:(?:double\s+)?corrupted|uncorrupted|foil|anointed|runemastered|runeforged|cultivated|replica)\s+/i, '');
  // "Headhunter Heavy Belt". A base of one word ("Ring") can be the end of the name itself.
  if (base.includes(' ') && name.toLowerCase().endsWith(` ${base}`)) name = name.slice(0, -base.length).trim();
  return PLACEHOLDER_UNIQUE_NAME_RE.test(name) ? '' : name;
}

/** The versions ("Corrupted", "Foil") this text asks for that the item's name and title do not mention. */
function missingUniqueVariants(text, ...known) {
  const mentioned = known.join(' ').toLowerCase();
  return [...String(text || '').matchAll(UNIQUE_VARIANT_RE)].map(([word]) => word).filter((word) => !mentioned.includes(word.toLowerCase()));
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

// One modifier has an id per group (explicit, implicit, rune...); the part after the dot is shared.
const statIdCore = (id) => String(id || '').trim().toLowerCase().replace(/^[a-z]+\./, '');

const KNOWN_LIFE_STAT_CORES = new Set([
  'stat_3299347043', // # to maximum Life
  'stat_983749596', // #% increased maximum Life
  'pseudo_total_life',
]);

function isLifeCentricTradeStat(entry) {
  if (typeof entry === 'object' && KNOWN_LIFE_STAT_CORES.has(statIdCore(entry?.id))) return true;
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

// Every id shape on the official list, e.g. "enchant.stat_2954116742|18086". The number is a 32-bit hash.
const TRADE_STAT_ID_RE = /^(?:(?:explicit|implicit|fractured|crafted|enchant|rune|desecrated|sanctum)\.(?:stat_(\d+)|sanctum_effect_\d+|forgemarked)(?:\|\d+)?|pseudo\.pseudo_[a-z_]+|skill\.[a-z0-9_]+)$/;

function looksLikeTradeStatId(id) {
  const match = TRADE_STAT_ID_RE.exec(id);
  return Boolean(match) && Number(match[1] || 0) <= 0xffffffff;
}

function parseTargetModEntry(entry) {
  if (!entry) return null;
  if (typeof entry === 'object') {
    const template = String(entry.template || entry.text || '').trim();
    const rawId = String(entry.id ?? '').trim().toLowerCase();
    // Explicit malformed stat ID must fail closed instead of silently substituting another stat from template!
    if (rawId && !/^[a-z]+\.[a-z0-9_]+(?:\|\d+)?$/.test(rawId)) return null;
    if (!template && !rawId) return null;
    const min = entry.min !== undefined && entry.min !== null && entry.min !== '' && Number.isFinite(Number(entry.min))
      ? Number(entry.min)
      : null;
    const max = entry.max !== undefined && entry.max !== null && entry.max !== '' && Number.isFinite(Number(entry.max))
      ? Number(entry.max)
      : null;
    return { template, id: rawId || null, min, max };
  }
  // "+80-100 to maximum Life" asks for at least 80.
  const raw = String(entry || '').trim().replace(/(\d+(?:\.\d+)?)%?\s*[-\u2013\u2014]\s*\d+(?:\.\d+)?(%?)/g, '$1$2');
  if (!raw) return null;
  let min = null;
  let text = raw;
  const minParen = raw.match(/\(\s*min\s+([+-]?\d+(?:\.\d+)?)\s*\)/i);
  if (minParen) {
    min = Number(minParen[1]);
    text = raw.replace(minParen[0], '').trim();
  } else {
    const inlineNum = raw.match(/([+-]?\d+(?:\.\d+)?)\+?\s*%?/);
    const added = raw.match(/\bAdds\s+([\d.]+)\s+to\s+([\d.]+)\b/i);
    if (added) min = (Number(added[1]) + Number(added[2])) / 2;
    else if (inlineNum) min = Number(inlineNum[1]);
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
  '#% increased critical hit chance': 'explicit.stat_2375316951',
  '#% increased spirit': 'explicit.stat_3984865854',
};

// "#% more Spell Damage" is a stat of its own on each of these.
const MORE_SPELL_DAMAGE_IDS = {
  'weapon.wand': 'explicit.stat_586295982',
  'weapon.staff': 'explicit.stat_2886964002',
  'armour.focus': 'explicit.stat_3217704906',
};

const POE2_FALLBACK_STAT_SCOPE = {
  stat_4052037485: 'local',
  stat_3489782002: 'global',
  stat_4015621042: 'local',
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
  // The official list does not mark these four; PoB2's modifier data tells which items carry them.
  stat_2375316951: 'local',
  stat_587431675: 'global',
  stat_3984865854: 'local',
  stat_1416406066: 'global',
};

// Every built-in wording with each official id that carries it.
const BUILT_IN_STATS = [
  ...Object.entries(POE2_FALLBACK_STAT_IDS),
  ...Object.entries(POE2_FALLBACK_LOCAL_ID_FOR_KEY),
  ['# to spirit', 'explicit.stat_2704225257'],
  ['# to all attributes', 'explicit.stat_2897413282'],
  ...Object.values(MORE_SPELL_DAMAGE_IDS).map((id) => ['#% more spell damage', id]),
  ['#% increased movement speed', 'pseudo.pseudo_increased_movement_speed'],
  ['#% increased movement speed', 'sanctum.stat_1416455556'],
  ['#% increased maximum energy shield', 'sanctum.stat_1707887759'],
  ['#% increased armour', 'sanctum.stat_1737465970'],
  ['#% increased evasion rating', 'sanctum.stat_3882471944'],
  ['# total elemental resistances', 'pseudo.pseudo_count_elemental_resistances'],
];

// Strictly anchored single-stat shorthand and the official wording it stands for.
const TRADE_STAT_SHORTHAND = [
  [/^#%?\s*(?:increased\s+)?(?:movement speed|ms)$/, '#% increased movement speed'],
  [/^#\s*(?:to\s+)?(?:max(?:imum)?\s+)?life$/, '# to maximum life'],
  [/^#\s*(?:to\s+)?(?:max(?:imum)?\s+)?mana$/, '# to maximum mana'],
  [/^(?:#\s*(?:to\s+)?)?spirit$/, '# to spirit'],
  [/^#%?\s*(?:to\s+)?fire\s+(?:res|resistance)$/, '#% to fire resistance'],
  [/^#%?\s*(?:to\s+)?cold\s+(?:res|resistance)$/, '#% to cold resistance'],
  [/^#%?\s*(?:to\s+)?lightning\s+(?:res|resistance)$/, '#% to lightning resistance'],
  [/^#%?\s*(?:to\s+)?chaos\s+(?:res|resistance)$/, '#% to chaos resistance'],
  [/^#%?\s*(?:to\s+)?(?:all\s+)?elemental\s+(?:res|resistances?)$/, '#% to all elemental resistances'],
  [/^#%?\s*(?:increased\s+)?cast speed$/, '#% increased cast speed'],
  [/^#\s*(?:to\s+(?:level\s+of\s+(?:all\s+)?)?)?projectile(?:\s+skill)?(?:\s+gem)?\s+levels?$/, '# to level of all projectile skills'],
  [/^#%?\s*(?:increased\s+)?attack speed$/, '#% increased attack speed'],
];

const shorthandStatText = (key) => {
  // "Movement Speed 30%" is the same request as "30% Movement Speed".
  const text = String(key || '').replace(/^([a-z ]+) (#%?)$/, '$2 $1');
  return TRADE_STAT_SHORTHAND.find(([pattern]) => pattern.test(text))?.[1] || null;
};
// "# total maximum Life" and "# to maximum Life" ask for the same stat.
const plainStatText = (key) => key.replace(/\b(?:to|total)\b/g, ' ').replace(/\s+/g, ' ').trim();

function inferDesiredStatScope(statKey, { category = '', baseType = '', title = '' } = {}) {
  const key = String(statKey || '').toLowerCase();
  const cat = String(category || '').trim().toLowerCase();
  const hint = `${baseType || ''} ${title || ''}`.toLowerCase();
  // Authoritative equipment category ALWAYS takes precedence over descriptive words in title/baseType
  // (e.g. category: 'armour.gloves', title: 'Spear Attack Speed Gloves' MUST stay global, not weapon-local!).
  const catIsWeapon = cat.startsWith('weapon');
  const catIsArmour = cat.startsWith('armour') && cat !== 'armour.quiver';
  const catIsAccessory = cat.startsWith('accessory') || cat.startsWith('jewel') || cat === 'armour.quiver';
  const hasExplicitCat = catIsWeapon || catIsArmour || catIsAccessory;
  const isWeapon = hasExplicitCat
    ? catIsWeapon
    : /\b(?:(?:cross)?bows?|spears?|(?:quarter|war)?sta(?:ff|ves)|wands?|maces?|swords?|axes?|sceptres?|daggers?|claws?|flails?|talismans?)\b/.test(hint);
  const isArmour = hasExplicitCat
    ? catIsArmour
    : (!isWeapon && /\b(?:helmets?|helm|circlet|hood|mask|crown|body armours?|robe|vestment|jacket|plate|cuirass|gloves|gauntlets|mitts|bracers|boots|greaves|shoes|slippers|shields?|focus|foci|bucklers?)\b/.test(hint));
  const isAccessory = hasExplicitCat
    ? catIsAccessory
    : (!isWeapon && !isArmour && /\b(?:rings?|amulets?|belts?|sash|jewels?|quivers?)\b/.test(hint));
  if (/\b(?:attack speed|accuracy rating|physical damage)\b/.test(key) || key === '#% increased critical hit chance') {
    if (isWeapon) return 'local';
    if (isArmour || isAccessory) return 'global';
  }
  if (key === '#% increased spirit' && (isWeapon || isArmour || isAccessory)) {
    return cat === 'weapon.sceptre' || (!hasExplicitCat && /\bsceptres?\b/.test(hint)) ? 'local' : 'global';
  }
  if (/\b(?:(?:maximum\s+)?energy shield|armour|evasion rating|block chance)\b/.test(key)) {
    if (isArmour) return 'local';
    if (isAccessory || isWeapon) return 'global';
  }
  return null;
}

const scopesAgree = (...scopes) => new Set(scopes.filter(Boolean)).size <= 1;

function getCandidateScope(cand) {
  const text = String(cand?.text || '').toLowerCase();
  if (/\(local\)/.test(text)) return 'local';
  if (/\(global\)/.test(text)) return 'global';
  return POE2_FALLBACK_STAT_SCOPE[statIdCore(cand?.id)] || null;
}

function isCompoundModPhrase(rawText) {
  const s = String(rawText || '').trim();
  if (!s) return false;
  if (/[\/,&;]|\band\b/i.test(s)) return true;
  // Detect multi-stat "+" joins like "+80 Life + 30% Fire Res" or "+60 Life +30% Cold Res"
  if (/\s+\+\s*\d/.test(s) || /\s+\+\s+[a-z]/i.test(s)) return true;
  return false;
}

function fallbackStatId(key, desiredScope, category) {
  if (key === '#% more spell damage') return MORE_SPELL_DAMAGE_IDS[category] || null;
  if (desiredScope === 'local' && Object.hasOwn(POE2_FALLBACK_LOCAL_ID_FOR_KEY, key)) return POE2_FALLBACK_LOCAL_ID_FOR_KEY[key];
  const id = Object.hasOwn(POE2_FALLBACK_STAT_IDS, key) ? POE2_FALLBACK_STAT_IDS[key] : null;
  return scopesAgree(desiredScope, getCandidateScope({ id })) ? id : null;
}

/**
 * The official list can hold several stats with one wording: take the one an item of this kind carries. A stat that is
 * also `listed` as fractured can roll on a normal item; one that is not belongs to unique items or implicits.
 */
function pickStatCandidate(candidates, key, { scope = null, category = '', listed = candidates } = {}) {
  const local = scope === 'local' ? candidates.filter((c) => getCandidateScope(c) === 'local') : [];
  const pool = local.length ? local : candidates.filter((c) => scopesAgree(scope, getCandidateScope(c)));
  const usual = statIdCore(fallbackStatId(key, scope, category));
  const canRoll = new Set(listed.filter((c) => c.type === 'fractured').map((c) => statIdCore(c.id)));
  const usualFirst = [...pool.filter((c) => statIdCore(c.id) === usual), ...pool.filter((c) => canRoll.has(statIdCore(c.id))), ...pool];
  return usualFirst.find((c) => c.type === 'explicit') || usualFirst.find((c) => c.type === 'pseudo') || usualFirst[0] || null;
}

function findTradeStatId(key, rawText, statsIndex, scope, category) {
  const listed = statsIndex?.get(key);
  const chosen = pickStatCandidate(Array.isArray(listed) ? listed : [], key, { scope, category });
  if (chosen?.id) return chosen.id;
  // Shorthand is for single stats only (never compound phrases like "+80 Life + 30% Fire Res"!)
  return fallbackStatId(key, scope, category) || (isCompoundModPhrase(rawText) ? null : fallbackStatId(shorthandStatText(key), scope, category));
}

/**
 * An id is used exactly as given or not at all. It has to be an official id, mean the stat its
 * wording names, and fit the item: attack speed on a bow is the local modifier, on gloves the global one.
 */
function isUsableTradeStatId(id, template, key, { statsIndex, explicitScope, context }) {
  const texts = BUILT_IN_STATS.filter(([, known]) => statIdCore(known) === statIdCore(id)).map(([text]) => text);
  let official = null;
  if (statsIndex) {
    for (const [text, list] of statsIndex) {
      const listed = Array.isArray(list) ? list.find((c) => c?.id === id) : null;
      if (!listed) continue;
      official = listed;
      texts.push(text);
    }
    if (!official) return false;
  } else if (!looksLikeTradeStatId(id)) {
    return false;
  }

  const isOfficialText = Boolean(statsIndex?.get(key)?.length) || BUILT_IN_STATS.some(([text]) => text === key);
  const meaning = (text) => (isOfficialText ? plainStatText(text) : shorthandStatText(plainStatText(text)));
  // Wording that names no known stat ("fast boots") cannot contradict the id. Some official lines contain fixed numbers.
  const sameStat = !meaning(key) || texts.includes(normalizeTradeStatKey(template)) || texts.some((text) => meaning(text) === meaning(key));
  if (!sameStat) return false;
  if (Object.hasOwn(MORE_SPELL_DAMAGE_IDS, context.category || '') && Object.values(MORE_SPELL_DAMAGE_IDS).includes(id) && id !== MORE_SPELL_DAMAGE_IDS[context.category]) return false;

  return scopesAgree(getCandidateScope(official || { id }), explicitScope, inferDesiredStatScope(texts[0] || key, context));
}

function cleanAllocationText(value) {
  return String(value || '').trim().replace(/^Anointed:\s*(?=Allocates\s)/i, '')
    .replace(/^(Allocates\s+.+?)\s*\((?:enchant|explicit)\)$/i, '$1')
    .replace(/^Allocates\s+.+/i, line => line.replace(/\s+/g, ' '));
}

function namedAllocation(index, text, type) {
  const key = value => cleanAllocationText(value).toLowerCase();
  const name = key(text);
  return index?.get(normalizeTradeStatKey(name))?.find(stat => stat.type === type && key(stat.text) === name);
}

function resolveTradeStatFilter(entry, statsIndex = null, context = {}) {
  const rawInputText = typeof entry === 'object' ? String(entry?.template || entry?.text || '').trim() : String(entry || '').trim();
  const parsed = parseTargetModEntry(entry);
  if (!parsed) return null;
  const socketCount = [rawInputText, entry?.text].map(value => cleanAllocationText(value).match(/^Allocates (\d+) Sinister (?:Jewel )?sockets?$/i)).find(Boolean);
  if (socketCount && (typeof entry !== 'object' || (parsed.min == null && parsed.max == null))) {
    parsed.min = parsed.max = Number(socketCount[1]);
  }
  const allocation = cleanAllocationText(parsed.template);
  const allocationType = /jewel/i.test(context.category || context.baseType) ? 'explicit' : 'enchant';
  if (/\.stat_2954116742\|/.test(parsed.id) && !parsed.id.startsWith(allocationType + '.')) return null;
  if (/^Allocates\s+(?![\d#]+\s+.*\bsockets?\b)/i.test(allocation)) {
    // Keep a supplied, correctly scoped allocation ID when the catalog is offline.
    if (!statsIndex?.size && parsed.id?.startsWith(allocationType + '.stat_2954116742|')) {
      return { id: parsed.id, disabled: false };
    }
    const match = namedAllocation(statsIndex, allocation, allocationType);
    if (!match || (parsed.id && parsed.id !== match.id)) return null;
    return { id: match.id, disabled: false };
  }
  const key = normalizeTradeStatKey((parsed.template || '').replace(/\d+(?:\.\d+)?/g, '#'));
  if (!key && !parsed.id) return null;

  const loadedIndex = typeof statsIndex?.get === 'function' && statsIndex.size > 0 ? statsIndex : null;
  const explicitScope = rawInputText.match(/\((local|global)\)/i)?.[1].toLowerCase() || null;
  let statId = null;
  if (parsed.id) {
    if (isUsableTradeStatId(parsed.id, parsed.template, key, { statsIndex: loadedIndex, explicitScope, context })) statId = parsed.id;
  } else {
    const itemScope = inferDesiredStatScope(key, context);
    if (scopesAgree(explicitScope, itemScope)) statId = findTradeStatId(key, rawInputText, loadedIndex, explicitScope || itemScope, context.category);
  }
  if (!statId) return null;
  // The official list marks local stats, so one without the mark is not what "(Local)" asks for.
  const listed = loadedIndex?.get(key);
  const official = Array.isArray(listed) ? listed.find((c) => c.id === statId) : null;
  if (explicitScope === 'local' && getCandidateScope(official || { id: statId }) !== 'local') return null;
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
    : /robe|armour|chest|helm|boot|glove|shield|\btarges?\b|foc(?:us|i)|buckler/i.test(t);
  const isWeapon = hasAuthoritativeCategory
    ? cat.startsWith('weapon')
    : /bow|spear|sta(?:ff|ves)|wand|mace|sword|axe|sceptre|dagger|claw|flail|talisman/i.test(t);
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

// More than the modifiers a rare item can have, so nothing that is advertised for one item is left out.
const MAX_TRADE_STAT_FILTERS = 8;

function buildUpgradeTradeQuery({
  requiredLevel = null,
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
  const requestedName = String(uniqueName || itemName || '').trim();
  const uName = normalizeUniqueName(requestedName, baseType);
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

  // Unique names identify the base, but allocated notables can vary.
  const eq = uName ? {} : inferEquipmentFilters({ title, category, minDps, equipmentFilters, targetMods, targetStats });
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
    priceFilter.option = priceFilterCurrencyId(priceCurrency || 'exalted');
    // A cap in a currency the trade site cannot filter by must not become the same number in another currency.
    if (!priceFilter.option) insufficientBudget = true;
    query.filters.trade_filters = { filters: { price: priceFilter } };
  }

  if (Number.isInteger(Number(requiredLevel)) && requiredLevel > 0 && requiredLevel <= 100) {
    query.filters.req_filters = { filters: { lvl: { max: Number(requiredLevel) } } };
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
    // Flag roll and variant constraints that a unique name alone cannot enforce
    // (numeric thresholds/ranges, corrupted/foil/runemastered/socket/anoint requirements), without flagging generic
    // descriptive stats that merely describe the Unique itself!
    const isRollOrVariantConstraint = (rawMod, lbl) => {
      if (rawMod && typeof rawMod === 'object' && (hasFiniteBound(rawMod.min) || hasFiniteBound(rawMod.max))) return true;
      return /\b(?:roll(?:ed)?|high\s+roll|near[- ]max|double\s+corrupted|corrupted|uncorrupted|foil|reliquary|runemastered|runeforged|cultivated|replica|anointed|socket(?:s|ed)?|anoint(?:ed)?|enchant(?:ed)?|variant|implicit|double\s+corrupt|quality)\b/i.test(lbl) ||
        /\b(?:at\s+least|at\s+most|no\s+less\s+than|no\s+more\s+than|minimum|maximum|min|max|over|under|above|below)\s*\d/i.test(lbl) ||
        /(?:>=|<=|>|<)\s*\d/.test(lbl) ||
        /(?:\b\d+\s*\+|\+\s*\d+|\d+\s*%|\b\d+\s*-\s*\d+)/i.test(lbl);
    };
    const variantSource = missingUniqueVariants(title, uName).length ? String(title).trim() : requestedName;
    for (const variant of missingUniqueVariants(variantSource, uName)) {
      requestedModCount += 1;
      recordUnresolved(`${variant} variant (${variantSource})`);
    }
    for (const [key, name] of [['es', 'Energy Shield'], ['ar', 'Armour'], ['ev', 'Evasion'], ['dps', 'DPS'], ['pdps', 'Physical DPS'], ['edps', 'Elemental DPS']]) {
      const asked = key === 'dps' ? equipmentFilters?.dps || (minDps && { min: minDps }) : equipmentFilters?.[key];
      if (!hasFiniteBound(asked?.min) && !hasFiniteBound(asked?.max)) continue;
      requestedModCount += 1;
      recordUnresolved(hasFiniteBound(asked.min) ? `${asked.min}+ ${name}` : `at most ${asked.max} ${name}`);
    }
    for (const m of [...(Array.isArray(targetMods) ? targetMods : []), ...(Array.isArray(targetStats) ? targetStats : [])]) {
      const lbl = labelOf(m);
      if (!lbl) continue;
      if (lbl.toLowerCase() === uName.toLowerCase()) continue;
      const bareNotable = /^Megalomaniac$/i.test(uName) && !/^Allocates\s+/i.test(cleanAllocationText(lbl))
        && !/\.stat_2954116742\|/.test(lbl);
      if (bareNotable || /^Allocates\s+/i.test(cleanAllocationText(lbl)) || /\.stat_2954116742\|/.test(m?.id) || m?.id === 'explicit.stat_3929993388') {
        requestedModCount += 1;
        const spec = bareNotable ? { ...(typeof m === 'object' && m), template: 'Allocates ' + lbl } : m;
        const filter = resolveTradeStatFilter(spec, statsIndex, { category: /^Megalomaniac$/i.test(uName) ? 'jewel' : category, baseType });
        const filters = query.stats[0].filters;
        const prior = filter && filters.find(f => f.id === filter.id);
        if (prior) {
          const min = Math.max(prior.value?.min ?? -Infinity, filter.value?.min ?? -Infinity);
          const max = Math.min(prior.value?.max ?? Infinity, filter.value?.max ?? Infinity);
          if (min > max) { recordUnresolved(lbl); continue; }
          if (Number.isFinite(min) || Number.isFinite(max)) {
            prior.value = { ...(Number.isFinite(min) && { min }), ...(Number.isFinite(max) && { max }) };
          }
          resolvedModCount += 1;
        } else if (filter && filters.length < MAX_TRADE_STAT_FILTERS) {
          filters.push(filter);
          resolvedModCount += 1;
        } else recordUnresolved(lbl);
        continue;
      }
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
    // Two entries can ask for one modifier ("min 25" and "30% Movement Speed"): the search keeps the stricter number.
    const tighten = (filter, wanted) => {
      const min = [filter.value?.min, wanted?.min].filter(hasFiniteBound).map(Number);
      const max = [filter.value?.max, wanted?.max].filter(hasFiniteBound).map(Number);
      filter.value = { ...(min.length && { min: Math.max(...min) }), ...(max.length && { max: Math.min(...max) }) };
    };
    const pushFromList = (list) => {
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
          if (!isNumericBoundCovered(existingFilter?.value, resolved.value)) tighten(existingFilter, resolved.value);
          if (lbl) resolvedModCount += 1;
          continue;
        }
        if (lbl) requestedModCount += 1;
        if (!resolved) {
          recordUnresolved(lbl);
          continue;
        }
        if (query.stats[0].filters.length >= MAX_TRADE_STAT_FILTERS) {
          recordUnresolved(lbl);
          continue;
        }
        emittedFiltersById.set(resolved.id, resolved);
        query.stats[0].filters.push(resolved);
        resolvedModCount += 1;
      }
    };
    pushFromList(primaryMods);
    pushFromList(fallbackStats);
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

/** Only current, bounded Lab attributes, never a what-if or an underlying profile. */
function coachLabAttributes(build, lab, {weaponSet=coachActiveWeaponSet(build), includeBySet=false}={}) {
  if (!build?.characterName || !lab || typeof lab!=='object' || Array.isArray(lab) ||
      lab.ok===false || lab.baseline?.ok===false || lab.stale===true || lab.outdated===true) return {};
  const name=value=>typeof value==='string'?value.normalize('NFKC').trim().toLowerCase():'';
  for (const owner of [lab.characterName,lab.baseline?.characterName]) {
    if (owner!==undefined && owner!==null && (!name(owner) || name(owner)!==name(build.characterName))) return {};
  }
  for (const at of [lab.importedAt,lab.baseline?.importedAt]) {
    if (at!==undefined && at!==null && (!build.importedAt || build.importedAt!==at)) return {};
  }
  const rawSources=[
    [lab.baseline?.stats,lab.baseline], [lab.stats,lab],
    [lab.scenarios?.unbuffed,lab],[lab.unbuffed,lab],
    [lab.scenarios?.bossing,lab],[lab.bossing,lab],
  ].filter(([row])=>row && typeof row==='object' && !Array.isArray(row));
  const sources=rawSources.flatMap(([row,parent])=>{
    const attrs=row.stats && typeof row.stats==='object'?row.stats:row;
    const owners=[row.characterName,attrs.characterName,row.calculatedFor?.characterName,parent?.calculatedFor?.characterName];
    const snapshots=[row.importedAt,attrs.importedAt,row.calculatedFor?.importedAt,parent?.calculatedFor?.importedAt];
    if (owners.some(owner=>owner!=null && name(owner)!==name(build.characterName)) ||
        snapshots.some(at=>at!=null && at!==build.importedAt)) return [];
    const tags=[row.weaponSet,row.measuredWeaponSet,attrs.weaponSet,attrs.measuredWeaponSet,
      row.calculatedFor?.weaponSet,parent?.weaponSet,parent?.measuredWeaponSet,parent?.calculatedFor?.weaponSet]
      .filter(value=>value!==null && value!==undefined);
    const ids=[...new Set(tags.map(value=>typeof value==='string' && /^[123]$/.test(value)?Number(value):value))];
    const set=ids.length===0?null:ids.length===1 && [1,2,3].includes(ids[0])?ids[0]:0;
    return [{attrs,set}];
  });
  const hasTags=sources.some(row=>row.set!==null);
  const savedSet=coachActiveWeaponSet(build);
  const assigned=weaponSetNumber(weaponSet) ?? savedSet;
  const forSet=set=>{
    const rows=sources.filter(row=>row.set===set || row.set===null && !hasTags && set===savedSet);
    return Object.fromEntries(['str','dex','int'].flatMap((key,index)=>{
      const long=['Strength','Dexterity','Intelligence'][index];
      const value=rows.flatMap(({attrs})=>[attrs[key],attrs[long.toLowerCase()],attrs[long]])
        .find(n=>typeof n==='number' && Number.isFinite(n) && n>=0 && n<=100000);
      return value===undefined ? [] : [[key,value]];
    }));
  };
  const attrs=forSet(assigned);
  if (!includeBySet) return attrs;
  const statsByWeaponSet=Object.fromEntries([1,2,3].map(set=>[set,forSet(set)]).filter(([,value])=>Object.keys(value).length));
  return {...attrs,...(Object.keys(attrs).length?{weaponSet:assigned}:{}),
    ...(Object.keys(statsByWeaponSet).length?{statsByWeaponSet}:{})};
}

function buildEffectiveBuildStats(build, pobLab = null) {
  const xmlStats = build?.stats || {};
  const labStats = pobLab?.scenarios?.bossing || pobLab?.bossing || pobLab?.scenarios?.unbuffed || pobLab?.unbuffed ||
    pobLab?.stats || pobLab?.baseline?.stats || null;
  const currentAttrs=coachLabAttributes(build,pobLab);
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
    chaosImmune: labStats?.chaosImmune ?? xmlStats.chaosImmune,
    str: pick('str', currentAttrs.str, xmlStats.str),
    dex: pick('dex', currentAttrs.dex, xmlStats.dex),
    int: pick('int', currentAttrs.int, xmlStats.int),
    ...(isCi ? { life: 1, chaosRes: 100 } : {}),
  };
  return { stats, labStats, isCi, labFields, xmlFallbackFields };
}

/** The skill group to give advice for: the first one the player picked that the build has, else PoB2's main group. */
function adviceSkillGroup(build, primarySkills, selectedSkillGroups) {
  const groups = (build.skills || []).filter((sk) => sk.activeSkill);
  const namesOf = (sk) => [sk.displayLabel, sk.activeSkill.name].map((name) => String(name || '').trim().toLowerCase());
  const byName = (wanted) => {
    const name = String(wanted || '').trim().toLowerCase();
    const matches = name ? groups.filter((sk) => namesOf(sk).includes(name)) : [];
    return matches.find((sk) => sk.enabled) || matches[0];
  };
  const picked = [primarySkills, build.selectedMainSkills].find((list) => Array.isArray(list) && list.length) || [];
  const byIndex = Array.isArray(selectedSkillGroups) && groups.find((sk) => Number(sk.index) === Number(selectedSkillGroups[0]) && sk.enabled !== false && sk.activeSkill.enabled !== false);
  return byIndex || picked.map(byName).find(Boolean)
    || groups.find((sk) => sk.index === build.mainSocketGroup)
    || byName(build.mainSkillName)
    || null;
}

const QUALITY_CURRENCY = { caster: "Arcanist's Etcher", martial: "Blacksmith's Whetstone", armour: "Armourer's Scrap" };

/** What can be done with an item's quality and rune sockets depends on its class, not on the slot it is worn in. */
function craftClassOf(item) {
  if (!/weapon|hand/i.test(item.slot || '')) return 'armour';
  const [type, , family] = weaponClassOf(item) || [];
  if (type === 'shield' || type === 'focus') return 'armour';
  return type === 'quiver' || type === 'trap' || type === 'sceptre' ? type : (family || '');
}

function buildRestrictions(build) {
  const nodes = [...(build.passiveNodes || []), ...(build.keystones || []), ...(build.allocatedNodes || [])];
  const has = (id, name) => nodes.some((node) => Number(node?.id ?? node) === id || String(node?.name || node).toLowerCase() === name);
  return { noSpirit: has(14793, 'embrace the night'), halfSpirit: has(61942, 'lord of the wilds'), noCharms: has(25100, 'oasis') };
}

function analyzeBuild(build, { focusTick = 4, budget = '1-5 div', league = 'Conquerors of Wraeclast', isCi: isCiOverride = null, pobLab = null, primarySkills = [], selectedSkillGroups = [] } = {}) {
  if (!build) return null;
  const mainGroup = adviceSkillGroup(build, primarySkills, selectedSkillGroups);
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
  // The plain runes need level 15.
  const lowLevel = level < 15;
  const resRuneGain = lowLevel ? 10 : 14;
  const resRune = (name, element) => `${lowLevel ? 'Lesser ' : ''}${name} Rune (+${resRuneGain}% ${element} Res)`;
  const resChecks = [
    { name: 'Fire', val: eff.fire.value, cap: eff.fire.cap, target: eff.fire.target, rune: resRune('Desert', 'Fire') },
    { name: 'Cold', val: eff.cold.value, cap: eff.cold.cap, target: eff.cold.target, rune: resRune('Glacial', 'Cold') },
    { name: 'Lightning', val: eff.lightning.value, cap: eff.lightning.cap, target: eff.lightning.target, rune: resRune('Storm', 'Lightning') },
  ];
  const uncappedEle = resChecks.filter((r) => Number.isFinite(r.val) && r.val < r.target);
  for (const r of uncappedEle) {
    const gap = r.target - r.val;
    const extraDmg = Math.max(0, Math.round(((100 - r.val) / (100 - r.target) - 1) * 100));
    bottlenecks.push({
      severity: gap >= 25 ? 'high' : 'medium',
      category: 'defense',
      title: r.target === r.cap
        ? `${r.name} Resistance Uncapped (${r.val}% / ${r.cap}%)`
        : `${r.name} Resistance Low (${r.val}% / ${r.target}% target for Lvl ${level})`,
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
  // "(20-30)%" is a roll the build does not tell, so it counts with its best value instead of raising a false alarm.
  const bootsMsVal = bootsMsLine ? Number((bootsMsLine.match(/(\d+)\)?%/) || [])[1] || 0) : 0;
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
  const gearSlots = availableGear(build);
  for (const item of gearSlots) {
    if (!item) continue;
    const locked = Boolean(item.corrupted || item.mirrored || item.sanctified || item.unmodifiable);
    const issues = [];
    if (item.rarity?.toUpperCase() === 'RARE' && !locked && item.openSlots > 0) {
      issues.push(`${item.openSlots} open mod slot(s) — Exalt / Omen craftable`);
    }
    const craftClass = craftClassOf(item);
    if (item.quality < 15 && !locked && craftClass !== 'quiver' && /Weapon|Body Armour|Helmet|Gloves|Boots/i.test(item.slot)) {
      const currency = QUALITY_CURRENCY[craftClass === 'sceptre' ? 'caster' : craftClass];
      issues.push(`Quality is ${item.quality}% — boost to 20%${currency ? ` with ${currency}` : ''}`);
    }
    const emptyRuneCount = item.socketCount > 0
      ? Math.max(0, item.socketCount - Number(item.occupiedRuneSockets || 0))
      : (item.sockets && (!item.runes || item.runes.length === 0) ? 1 : 0);
    if (emptyRuneCount > 0 && !item.mirrored && !/Ring|Amulet|Belt|Flask/i.test(item.slot)) {
      const suggestedRune = {
        martial: `${lowLevel ? 'Lesser Iron Rune (+14% Phys)' : 'Iron Rune (+16% Phys)'} or Elemental Damage Rune`,
        caster: `${lowLevel ? 'Lesser Iron Rune (+25% Spell Damage)' : 'Iron Rune (+40% Spell Damage)'} or Elemental Damage Rune`,
        sceptre: 'an Idol that helps your minions and allies',
        armour: uncappedEle[0]?.rune || (isCi
          ? 'Energy Shield or Resistance Rune'
          : `${lowLevel ? 'Lesser Body Rune (+30 Life)' : 'Body Rune (+60 Life)'} or Resistance Rune`),
      }[craftClass] || 'a rune that fits the weapon';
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
  const restrictions = buildRestrictions(build);
  if (!restrictions.noCharms && level >= 25 && charmsList.length === 0) {
    bottlenecks.push({
      severity: 'medium',
      category: 'defense',
      title: 'No Charms Equipped (Freeze / Stun / Bleed Protection Missing)',
      detail: 'Once your belt has Charm slot(s), equip a Thawing Charm (Freeze immunity) or Stone Charm (Stun immunity) — missing Charms is one of the #1 causes of sudden deaths in PoE 2!',
    });
  } else if (!restrictions.noCharms && level >= 55 && charmsList.length > 0) {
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
  const expectedMinBaseSpirit = (level >= 60 ? 100 : level >= 42 ? 60 : level >= 18 ? 30 : 0) * (restrictions.noSpirit ? 0 : restrictions.halfSpirit ? 0.5 : 1);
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
    const isMain = sk === mainGroup;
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
      reason: `Raises ${r.name} Res from ${r.val}% to ${Math.min(r.cap, r.val + resRuneGain)}% (${r.target}% target)`,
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
    fire: eff.fire.value < eff.fire.target ? 'Ngamahu: +5% Fire Res (below target!)' : 'Ngamahu: +5 Strength (or +5% Fire Res)',
    cold: eff.cold.value < eff.cold.target ? 'Tasalio: +5% Cold Res (below target!)' : 'Tasalio: +5 Intelligence (or +5% Cold Res)',
    lightning: eff.lightning.value < eff.lightning.target ? 'Tawhoa: +5% Lightning Res (below target!)' : 'Tawhoa: +5 Dexterity (or +5% Lightning Res)',
  };

  const adviceBuild = mainGroup
    ? { ...build, mainSocketGroup: mainGroup.index, mainSkillName: mainGroup.displayLabel || mainGroup.activeSkill.name }
    : build;
  const filteredRunes = filterExpeditionRunesForBuild(adviceBuild, { eff, focusTick, isCi, pobLab });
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

// Reconcile the flat display list with the detailed gem projection for
// the reviewed set. A name without flags cannot override its detailed row.
function coachSkillEvidence(group,set) {
  if (group?.pendingNoteOnly===true) return null;
  const list=value=>Array.isArray(value)?value:[];
  const name=value=>typeof value==='string'?value.trim():String(value?.name || '').trim();
  const key=value=>name(value).normalize('NFKC').toLowerCase();
  const eligible=value=>value?.enabled!==false && value?.active!==false && value?.weaponSetActive!==false &&
    (!coachWeaponSet(value?.slot) || coachWeaponSet(value.slot)===set) &&
    (Array.isArray(value?.weaponSets)?value.weaponSets.some(n=>Number(n)===set):
      ![1,2,3].includes(Number(value?.weaponSet)) || Number(value.weaponSet)===set);
  if (!group || !eligible(group)) return null;
  const gemRows=list(group.gems), links=list(group.supports);
  const other=list(group.otherActiveGems);
  // A display alias has no switches. Prefer a real, enabled socket on
  // this set over a disabled sibling or an unqualified display name.
  const detailed=new Map();
  for (const gem of [group.activeSkill,...gemRows,...links,...other].filter(gem=>gem && typeof gem==='object')) {
    const id=key(gem), prior=detailed.get(id);
    if (!id) continue;
    const active=eligible(gem);
    const explicit=!active || Array.isArray(gem.weaponSets) || Boolean(gem.weaponSet || gem.slot) ||
      gem.enabled===true && gemRows.includes(gem);
    if (prior && (prior.explicit && !explicit || prior.explicit===explicit && prior.active && !active)) continue;
    detailed.set(id,{gem,active,explicit});
  }
  const active=value=>Boolean(key(value) && eligible(value) && detailed.get(key(value))?.active!==false);
  const labelled=value=>detailed.get(key(value))?.gem ?? (typeof value==='string'?{name:value}:value);
  const primary=group.activeSkill;
  if (!active(primary)) return null;
  const supports=[...new Map([...links,...gemRows.filter(gem=>gem?.isSupport===true)]
    .filter(gem=>active(gem) && gem?.isSupport!==false && labelled(gem)?.isSupport!==false)
    .map(gem=>[key(gem),labelled(gem)])).values()];
  const aliases=[...new Set([...list(group.triggeredSkills),...other].filter(active).map(name))];
  // A raw display label may list inactive siblings, so build it from eligible names when we have them.
  const display=aliases.length?name(primary)+' → '+aliases.join(', '):name(primary);
  const measured=active(group.measuredSkill)?name(group.measuredSkill):'';
  return {primary:labelled(primary),display,aliases,supports,measured,gems:gemRows.filter(active)};
}

const coachSkillLabelKey=value=>typeof value==='string'?value.trim().normalize('NFKC').toLowerCase():'';
function coachDefaultSkill(build,wanted=coachActiveWeaponSet(build)) {
  const groups=Array.isArray(build?.skills)?build.skills:[];
  const unlocked=hasThirdWeaponSet(build)?[1,2,3]:[1,2];
  const preferred=weaponSetNumber(wanted);
  const sets=unlocked.includes(preferred)?[preferred,...unlocked.filter(set=>set!==preferred)]:unlocked;
  const declared=groups.find(group=>Number(group?.index ?? group?.socketGroupIndex)===Number(build?.mainSocketGroup));
  const project=(group,set)=>{
    const evidence=!group?.pendingNoteOnly && coachSkillEvidence(group,set);
    return evidence?{group,evidence,set}:null;
  };
  for (const set of sets) {
    const selected=project(declared,set);
    if (selected) return selected;
  }
  for (const set of sets) for (const group of groups) {
    const fallback=project(group,set);
    if (fallback) return fallback;
  }
  return null;
}
function eligibleCoachSkillChoices(build) {
  const sets=hasThirdWeaponSet(build)?[1,2,3]:[1,2];
  return (Array.isArray(build?.skills)?build.skills:[]).flatMap(group=>{
    if (group?.pendingNoteOnly) return [];
    const labels=new Set(sets.flatMap(set=>{
      const evidence=coachSkillEvidence(group,set);
      return evidence?[evidence.primary.name,evidence.display,...evidence.aliases].map(coachSkillLabelKey).filter(Boolean):[];
    }));
    return labels.size?[{group,labels}]:[];
  });
}

function coachSkillSelection(build,playstyle) {
  const toSafeStrings = (arr) => (Array.isArray(arr) ? arr.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : []);
  const requestedPrimary=toSafeStrings(playstyle?.primarySkills).length
    ? toSafeStrings(playstyle?.primarySkills) : toSafeStrings(build?.selectedMainSkills);
  const enabledChoices=eligibleCoachSkillChoices(build);
  const selectedPrimary=requestedPrimary.filter(name=>enabledChoices.some(({labels})=>labels.has(coachSkillLabelKey(name))));
  const selectedGroupSet = new Set(
    (Array.isArray(playstyle?.selectedSkillGroups) && playstyle.selectedSkillGroups.length
      ? playstyle.selectedSkillGroups
      : (Array.isArray(build?.selectedSkillGroups) ? build.selectedSkillGroups : []))
      .map((n) => Number(n))
      .filter(n=>Number.isInteger(n) && n>0 && enabledChoices.some(({group,labels})=>
        Number(group.index ?? group.socketGroupIndex)===n &&
        (!requestedPrimary.length || selectedPrimary.some(name=>labels.has(coachSkillLabelKey(name))))))
  );
  return {selectedPrimary,selectedGroupSet,enabledChoices};
}

function summarizeBuildForAi(build, analysis, playstyle = null, pobLab = null) {
  const { stats: s, labStats, isCi, xmlFallbackFields } = buildEffectiveBuildStats(build, pobLab);
  const fallbackTag = (fields) => {
    if (!labStats) return '';
    const missing = fields.filter((f) => xmlFallbackFields.has(f));
    return missing.length ? ` [XML snapshot fallback for: ${missing.join(', ')}]` : '';
  };
  const {selectedPrimary,selectedGroupSet,enabledChoices}=coachSkillSelection(build,playstyle);
  const xmlMainDiffers = Boolean(
    selectedPrimary.length &&
    build.mainSkillName &&
    !selectedPrimary.some((x) => x.toLowerCase() === String(build.mainSkillName).toLowerCase())
  );
  const reviewedSet=coachActiveWeaponSet(build);
  const eligibleSkillRows=(Array.isArray(build.skills)?build.skills:[]).flatMap(group=>{
    const evidence=coachSkillEvidence(group,reviewedSet);
    return evidence?[{group,evidence}]:[];
  });
  const declaredMain=eligibleSkillRows.find(({group})=>Number(group.index ?? group.socketGroupIndex)===Number(build.mainSocketGroup)) ||
    eligibleSkillRows.find(({evidence})=>coachSkillLabelKey(evidence.primary.name)===coachSkillLabelKey(build.mainSkillName));
  const confirmedMain=(declaredMain || eligibleSkillRows[0])?.evidence.display ||
    (!Array.isArray(build.skills)||!build.skills.length?build.mainSkillName:'not available on this weapon set');
  const mainSkillLine = selectedPrimary.length
    ? `Player-Selected Main Damage Skill(s): ${selectedPrimary.join(', ')}${xmlMainDiffers ? ` (ignore PoB XML default "${build.mainSkillName}" — player explicitly chose ${selectedPrimary.join(', ')})` : ''}`
    : `Main Skill: ${confirmedMain}`;
  const dpsIsFromLiveLab = Boolean(labStats && !xmlFallbackFields.has('combinedDps'));
  const dpsSourceNote = dpsIsFromLiveLab && selectedPrimary.length
    ? ` [live PoB2 Lab for selected skill(s): ${selectedPrimary.join(', ')}]`
    : (xmlMainDiffers ? ` [for PoB XML default "${build.mainSkillName}" — use Live Local PoB2 Lab per-skill math for selected skills!]` : '');

  const hitPrimary = (dpsIsFromLiveLab ? labStats : s).primaryMetricLabel === 'Avg Hit';
  const hitOnly = hitPrimary || !dpsIsFromLiveLab && !(s.combinedDps > 0);
  const averageHit = hitPrimary && s.combinedDps > 0 ? s.combinedDps : s.averageHit;
  const damageText = hitOnly && averageHit > 0
    ? `DPS=unknown (PoB2 gives only the damage of one hit) | Average Hit=${averageHit.toLocaleString()}`
    : `DPS=${s.combinedDps > 0 ? s.combinedDps.toLocaleString() : `${dpsIsFromLiveLab ? 0 : 'unknown'} (PoB2 calculated none for this skill)`}`;

  const eff = getEffectiveActResistances(build, labStats);
  const resText = (name, { value, cap, target }) => {
    const notes = [cap !== 75 && `cap ${cap}%`, target !== cap && `target at this level ${target}%`].filter(Boolean).join(', ');
    return `${name} ${Number.isFinite(value) ? `${value}%` : 'unknown'}${notes ? ` (${notes})` : ''}`;
  };

  const lines = [
    `Character: ${build.characterName} | Level ${build.level} ${build.ascendClassName || build.className}`,
    mainSkillLine,
    ...(isCi ? ['KEYSTONE ACTIVE — CHAOS INOCULATION (CONFIRMED): Max Life is locked to 1 and Chaos Resistance is 100% (immune to Chaos damage). NEVER recommend Maximum Life, Life Flasks, Soul Core of Jiquani, or Body Runes on armour!'] : []),
    ...(!labStats && s.life === null ? [
      'PoB2 XML Snapshot Stats: no saved stats reported for the player',
      ...(s.combinedDps > 0 ? ['Minion DPS=' + s.combinedDps.toLocaleString()] : []),
    ] : [
      `${labStats ? 'Authoritative PoB2 Live Stats' : 'PoB2 XML Snapshot Stats'}: ${damageText}${dpsSourceNote} | EHP=${s.totalEhp?.toLocaleString()} | Life=${s.life} | ES=${s.energyShield} | Mana=${s.mana} | Spirit=${s.spirit}${fallbackTag(['combinedDps', 'totalEhp', 'life', 'energyShield', 'mana', 'spirit'])}`,
      `Defenses: Armour=${s.armour} | Evasion=${s.evasion} | Block=${s.blockChance}% | MoveSpeed=${s.moveSpeedPct >= 0 ? '+' : ''}${s.moveSpeedPct}%${fallbackTag(['armour', 'evasion', 'blockChance', 'moveSpeedPct'])}`,
      `Resistances: ${resText('Fire', eff.fire)} / ${resText('Cold', eff.cold)} / ${resText('Lightning', eff.lightning)} / Chaos ${s.chaosRes}%${fallbackTag(['fireRes', 'coldRes', 'lightningRes', 'chaosRes'])}`,
      `Max Hit Taken: Phys ${s.physMaxHit} | Fire ${s.fireMaxHit} | Cold ${s.coldMaxHit} | Lightning ${s.lightningMaxHit} | Chaos ${s.chaosImmune ? 'immune' : s.chaosMaxHit}${fallbackTag(['physMaxHit', 'fireMaxHit', 'coldMaxHit', 'lightningMaxHit', 'chaosMaxHit'])}`,
    ]),
    `Attributes: Str ${s.str ?? 'unknown'} / Dex ${s.dex ?? 'unknown'} / Int ${s.int ?? 'unknown'} | Passive Points Spent (with ascendancy): ${build.passiveNodeCount}${fallbackTag(['str', 'dex', 'int'])}`,
  ];

  if (eligibleSkillRows.length) {
    lines.push('\nEquipped Skills & Support Gems:');
    const isSelectedMain=sk=>selectedGroupSet.size>0
      ? selectedGroupSet.has(Number(sk.index ?? sk.socketGroupIndex))
      : selectedPrimary.some(name=>enabledChoices.find(row=>row.group===sk)?.labels.has(coachSkillLabelKey(name)));
    const enabledSkills=eligibleSkillRows.map(row=>row.group);
    const evidenceByGroup=new Map(eligibleSkillRows.map(({group,evidence})=>[group,evidence]));
    const mainSkills = enabledSkills.filter((sk) => isSelectedMain(sk) || sk.index === build.mainSocketGroup);
    const listed = new Set([...mainSkills, ...enabledSkills].slice(0, Math.max(12, mainSkills.length)));
    for (const sk of enabledSkills.filter((one) => listed.has(one))) {
      const evidence=evidenceByGroup.get(sk);
      const supps=evidence.supports.map(g=>`${g.name} (L${g.level ?? '?'}/${g.quality ?? '?'}q)`).join(', ');
      const active=evidence.primary;
      lines.push(`- ${isSelectedMain(sk) ? '[MAIN] ' : ''}${evidence.display} (L${active.level ?? '?'}/${active.quality ?? '?'}q)${supps ? ` -> Supports: ${supps}` : ''}`);
    }
    if (listed.size < enabledSkills.length) lines.push(`- (${enabledSkills.length - listed.size} more enabled skills are not listed)`);
  }

  const slots = availableGear(build);
  if (slots.length) {
    lines.push('\nActive Equipped Gear (mods & sockets):');
    const otherWeapons = [];
    const preferred = preferredWeaponSkillGroup(build, playstyle);
    const savedSet = coachActiveWeaponSet(preferred ? { activeWeaponSet: build.activeWeaponSet, useSecondWeaponSet: build.useSecondWeaponSet } : build);
    const allowed = (preferred?.weaponSets || []).filter(set => set !== 3 || hasThirdWeaponSet(build));
    const activeSet = allowed.length && !allowed.includes(savedSet) ? allowed[0] : savedSet;
    const baseSet = coachActiveWeaponSet(build);
    const bonded = build.bondedRunesBySet && Object.hasOwn(build.bondedRunesBySet, activeSet)
      ? Boolean(build.bondedRunesBySet[activeSet])
      : hasBondedRunes({
          ...build,
          activeWeaponSet: activeSet,
          measuredWeaponSet: activeSet,
          ...(activeSet !== baseSet ? { bondedRunesChecked: false } : {}),
        });
    for (const saved of slots) {
      const set = coachWeaponSet(saved.slot);
      if (set && set !== activeSet) {
        otherWeapons.push('- [' + saved.slot + '] ' + (saved.name || saved.baseType || 'Weapon') + ' (stats not counted)');
        continue;
      }
      const canRestoreBonded = (!set || set === activeSet) && saved.bondedWhenSetActive &&
        (bonded || Boolean(set && saved.bondedWhenSetActive.localOnly));
      const restored = canRestoreBonded
        ? {
            ...saved,
            ...(saved.bondedWhenSetActive.runes ? { runes: saved.bondedWhenSetActive.runes } : {}),
            ...(saved.bondedWhenSetActive.mods ? { mods: saved.bondedWhenSetActive.mods } : {}),
            inactiveRunes: [],
          }
        : saved;
      const item = activeRuneItem(restored, bonded, { weaponSetActive: true });
      const cleanMods = (item.mods || []).filter((m) => m && !/^<ModRange\b/i.test(String(m).trim())).slice(0, 16);
      const runeList = (item.runes || []).filter((r) => r && !/^none$/i.test(String(r).trim())).slice(0, 6);
      const modSummary = cleanMods.join(' ; ');
      const runeSummary = runeList.length ? ` | Socketed Runes/Cores: ${runeList.join(' ; ')}` : '';
      const flags = [item.corrupted ? 'Corrupted' : '', item.mirrored ? 'Mirrored' : '', item.sanctified ? 'Sanctified' : '', item.unmodifiable ? 'Unmodifiable' : ''].filter(Boolean).join(', ');
      const craftTag = flags ? flags : `${item.openSlots} open craft slots`;
      lines.push(`- [${item.slot}] ${item.rarity} ${item.name} (${item.baseType}, ilvl ${item.itemLevel || '?'}, ${craftTag}): ${modSummary}${runeSummary}`);
      if (item.inactiveRunes?.length) lines.push('  Inactive Bonded effects are not counted.');
    }
    if (otherWeapons.length) lines.push('\nAlternate weapon set (inactive):', ...otherWeapons);
  }

  if (build.charms?.length || build.flasks?.length || build.jewels?.length || build.emptyJewelSockets?.length) {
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
      const jewelText = ({ slot, name, mods = [] }) => `${slot ? `[${slot}] ` : ''}${name} (${mods.slice(0, 6).join('; ')}${mods.length > 6 ? `; ${mods.length - 6} more not listed` : ''})`;
      const unlisted = build.jewels.length - 8;
      lines.push(`- Equipped Jewels (${build.jewels.length}): ${build.jewels.slice(0, 8).map(jewelText).join(' | ')}${unlisted > 0 ? ` | ${unlisted} more not listed` : ''}`);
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

// The currencies players price items in, by trade site id, with every other spelling the app meets: poe.ninja names,
// what players type and what AI plans return.
const TRADE_CURRENCY_NAMES = {
  exalted: ['exalted orb', 'exalts', 'exalt', 'exa', 'ex', 'e'],
  divine: ['divine orb', 'divines', 'divs', 'div', 'd'],
  mirror: ['mirror of kalandra', 'mirrors of kalandra', 'mirrors', 'mir'],
  chaos: ['chaos orb', 'c'],
  annul: ['orb of annulment', 'annulment'],
  vaal: ['vaal orb'],
  regal: ['regal orb'],
  alch: ['orb of alchemy', 'alchemy'],
  chance: ['orb of chance'],
  aug: ['orb of augmentation', 'augment'],
  transmute: ['orb of transmutation'],
};
const TRADE_CURRENCY_ID_BY_NAME = new Map(
  Object.entries(TRADE_CURRENCY_NAMES).flatMap(([id, names]) => [id, ...names].map((name) => [name, id]))
);

function tradeCurrencyId(raw) {
  return TRADE_CURRENCY_ID_BY_NAME.get(String(raw || '').trim().toLowerCase().replace(/-/g, ' ').replace(/\borbs\b/, 'orb')) || null;
}

// The trade site can cap prices in any of these except Orbs of Chance.
function priceFilterCurrencyId(raw) {
  const id = tradeCurrencyId(raw);
  return id === 'chance' ? null : id;
}

function positiveNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

// Rate maps come keyed by trade id, by short name or by poe.ninja name.
function exaltedRateFromMap(rates, currency) {
  if (!rates || typeof rates !== 'object') return null;
  const name = String(currency || '').trim().toLowerCase();
  const id = tradeCurrencyId(name);
  const keys = id ? [id, ...TRADE_CURRENCY_NAMES[id]] : [name, name.replace(/-/g, ' ')];
  for (const key of keys) {
    const rate = Object.hasOwn(rates, key) ? positiveNumber(rates[key]) : null;
    if (rate) return rate;
  }
  return null;
}

// Rounds a price cap down to a short number: never above the budget it came from and never down to zero.
function floorPrice(value) {
  const scale = 10 ** (value >= 1 ? 1 : 1 - Math.floor(Math.log10(value)));
  // toPrecision first removes binary noise, which would otherwise turn a clean 0.57 into 0.56.
  return Number((Math.floor(Number((value * scale).toPrecision(12))) / scale).toPrecision(12));
}

/** Keeps five digits: at most a hundredth of a percent less. */
function floorDigits(value) {
  const scale = 10 ** (4 - Math.floor(Math.log10(value)));
  return Number((Math.floor(Number((value * scale).toPrecision(12))) / scale).toPrecision(12));
}

const BUDGET_PRESETS = {
  '<20 ex': { label: '< 20 ex', currency: 'exalted', amount: 20, saveUp: [21, 60] },
  '1-5 div': { label: '1–5 div', currency: 'divine', amount: 5, saveUp: [6, 12] },
  '5-20 div': { label: '5–20 div', currency: 'divine', amount: 20, saveUp: [21, 45] },
  // Open-ended, so the cap is a sensible ceiling instead of a number the player gave.
  '20+ div': { label: '20+ div', currency: 'divine', amount: 50, saveUp: [51, 120] },
};
// "5 div", ".5 mirror", "10-20 ex", "10 ex-1 div". Amounts carry no sign, so "-5 ex" does not match.
const BUDGET_TEXT_RE = /^[~≈<>= ]*(?:(\d+(?:\.\d+)?|\.\d+) ?([a-z ]*)-)?(\d+(?:\.\d+)?|\.\d+) ?([a-z ]*)$/;

function readBudgetText(raw) {
  if (String(raw).length > 80) return null;
  const text = String(raw).toLowerCase()
    .replace(/\s*(?:[-\u2010-\u2015\u2212]|\bto\b)\s*/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(?: (?:orbs?|budget|max))+$/, '');
  if (Object.hasOwn(BUDGET_PRESETS, text)) return BUDGET_PRESETS[text];
  const m = text.match(BUDGET_TEXT_RE);
  if (!m) return null;
  const currency = priceFilterCurrencyId(m[4] || m[2] || 'ex');
  const lowCurrency = priceFilterCurrencyId(m[2] || m[4] || 'ex');
  if (!currency || !lowCurrency) return null;
  // The upper end of a range is what the player is ready to spend.
  const low = m[1] && lowCurrency === currency ? Number(m[1]) : 0;
  const amount = Math.max(low, Number(m[3]));
  if (amount <= 0) return null;
  const unit = { exalted: 'ex', divine: 'div', mirror: amount === 1 ? 'mirror' : 'mirrors' }[currency] || currency;
  return { label: `${low > 0 && low < amount ? `${low}–` : ''}${amount} ${unit}`, currency, amount };
}

/**
 * A rate of null means "unknown". The cap then stays in the currency the player named (maxExalted: null) instead of
 * being converted with a made-up rate.
 */
function parseBudgetToTradeCap(budgetStr = '1-5 div', divineExaltedRate = null, currencyRatesExMap = null, options = {}) {
  const budget = readBudgetText(budgetStr || '1-5 div');
  if (!budget) {
    return {
      label: String(budgetStr).slice(0, 80),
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
  const { label, currency, amount, saveUp } = budget;
  const divineRate = exaltedRateFromMap(currencyRatesExMap, 'divine')
    || (options?.verifiedRates === false ? null : positiveNumber(divineExaltedRate));
  const rate = { exalted: 1, divine: divineRate }[currency] || exaltedRateFromMap(currencyRatesExMap, currency);

  const short = (n) => Number(n.toPrecision(2));
  const saveUpFrom = (saveUpCurrency, base, from, to) => ({ saveUpCurrency, saveUpMin: short(base * from), saveUpMax: short(base * to) });
  const ownSaveUp = saveUp
    ? { saveUpCurrency: currency, saveUpMin: saveUp[0], saveUpMax: saveUp[1] }
    : saveUpFrom(currency, amount, 1.15, 2.25);
  if (!rate) {
    return {
      label,
      currency,
      maxAmount: amount,
      maxExalted: null,
      insufficientForTradeCap: false,
      insufficientBudget: false,
      unverifiedRate: true,
      ...ownSaveUp,
    };
  }

  const maxExalted = Number((amount * rate).toPrecision(12));
  const insufficientBudget = maxExalted < 1;
  const cap = { label, currency, maxAmount: amount, maxExalted, insufficientForTradeCap: insufficientBudget, insufficientBudget };
  if (currency === 'divine') return { ...cap, ...ownSaveUp };
  const mirrorInDivines = currency === 'mirror' && divineRate ? floorPrice(maxExalted / divineRate) : 0;
  if (mirrorInDivines >= 0.1) {
    return { ...cap, currency: 'divine', maxAmount: mirrorInDivines, ...saveUpFrom('divine', mirrorInDivines, 1.1, 1.5) };
  }
  let exaltedSaveUp = {
    saveUpCurrency: 'exalted',
    saveUpMin: Math.max(1, Math.ceil(maxExalted * 1.25)),
    saveUpMax: Math.max(2, Math.ceil(maxExalted * 2.4)),
  };
  if (currency === 'exalted' && saveUp) exaltedSaveUp = ownSaveUp;
  else if (divineRate && maxExalted * 1.25 >= divineRate) exaltedSaveUp = saveUpFrom('divine', maxExalted / divineRate, 1.25, 2.5);
  return {
    ...cap,
    label: currency === 'exalted' ? label : `${label} (~${Number(maxExalted >= 1 ? maxExalted.toFixed(2) : maxExalted.toPrecision(2))} ex)`,
    currency: 'exalted',
    maxAmount: Math.floor(maxExalted),
    ...exaltedSaveUp,
  };
}

/**
 * Accepts EITHER a Target Path of Building 2 code / pobb.in link OR a web Build Guide URL
 * (Maxroll, Mobalytics, poe.ninja, YouTube, PoE forums, etc.).
 */
async function parseTargetBuildInput(rawInput = '', { signal = null } = {}) {
  const input = String(rawInput || '').trim();
  if (!input) return null;

  // 1. Target PoB2 Code or pobb.in link -> full decoded build object for exact slot-by-slot diff!
  const shareLink = parsePobShareUrl(input);
  if (shareLink?.blockedImport) {
    const result = await readPobInput(input, { signal });
    return { kind:'invalid', site:shareLink.site, pageUrl:shareLink.pageUrl, error:result.error.message };
  }
  const isShareLink = Boolean(shareLink);
  // A code may stand in quotes or behind a few words.
  const code = isShareLink || looksLikePobCode(input) ? input : /(?:^|[\s"'`:])([A-Za-z0-9+/_-]{100,}={0,2})(?![A-Za-z0-9+/_=-])/.exec(input)?.[1] || input;
  // The beginning or the rest of a code that was not copied completely is still no guide name.
  if (code !== input || isShareLink || looksLikePobCode(input) || /^(?:<[?A-Za-z]|e[AFJN][A-Za-z0-9+/_-]{16,}(?:\s|$)|[A-Za-z0-9+/_-]{100,}={0,2}(?:\s|$))/.test(input)) {
    const { xml, isPoe1 } = await readPobInput(code, { signal });
    const targetBuild = xml && parsePobXml(xml, { characterNameHint: 'Target Guide Build' });
    if (!targetBuild) {
      return {
        kind: 'invalid',
        error: isPoe1 ? 'This is a Path of Exile 1 build. Use a build from Path of Building for Path of Exile 2.'
          : isShareLink ? 'No PoB2 build could be loaded from this link. Check the link, or paste the build code instead.'
            : 'This build code is incomplete or damaged. Copy it again from Path of Building and paste all of it.',
      };
    }
    return {
      kind: 'pob2',
      sourceInput: input.slice(0, 120),
      label: `Target PoB2: Lvl ${targetBuild.level} ${targetBuild.ascendClassName || targetBuild.className}${targetBuild.mainSkillName && targetBuild.mainSkillName !== 'Unknown Skill' ? ` (${targetBuild.mainSkillName})` : ''}`,
      targetBuild,
      guideUrl: isShareLink ? input : null,
      guideExcerpt: '',
    };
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
        signal,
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
    } catch (err) {
      if (signal?.aborted) throw err;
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
  const damageOf = ({ stats }) => (stats?.combinedDps > 0 ? `DPS ${stats.combinedDps}` : `DPS unknown${stats?.averageHit > 0 ? ` (average hit ${stats.averageHit})` : ''}`);
  const lines = [
    `=== EXACT DIFF: CURRENT CHARACTER vs TARGET PoB2 BUILD ===`,
    `Target Build: Lvl ${targetBuild.level} ${targetBuild.ascendClassName || targetBuild.className} | Main Skill: ${targetBuild.mainSkillName}`,
    `Stats Comparison: ${damageOf(currentBuild)} -> Target ${damageOf(targetBuild)} | EHP ${currentBuild.stats?.totalEhp || 0} -> Target ${targetBuild.stats?.totalEhp || 0} | Life+ES ${(currentBuild.stats?.life || 0) + (currentBuild.stats?.energyShield || 0)} -> Target ${(targetBuild.stats?.life || 0) + (targetBuild.stats?.energyShield || 0)} | Spirit ${currentBuild.stats?.spirit || 0} -> Target ${targetBuild.stats?.spirit || 0}`,
  ];

  // Missing Uniques & Slot-by-Slot Comparison
  const allItems = (build) => [...Object.values(build.equipped || {}), ...(build.jewels || []), ...(build.charms || []), ...(build.flasks || [])];
  const isUnique = (item) => String(item?.rarity || '').toUpperCase() === 'UNIQUE';
  const isSameItem = (one, other) => isUnique(one) && isUnique(other) && String(one.name || '').toLowerCase() === String(other.name || '').toLowerCase();
  // A unique may be worn in the other ring slot or sit in another jewel socket. Each one counts for one of the target.
  const unmatched = allItems(currentBuild).filter(isUnique);
  const wornAs = new Map();
  const targetUniques = allItems(targetBuild).filter(isUnique);
  for (const isInPlace of [true, false]) {
    for (const tItem of targetUniques.filter((item) => !wornAs.has(item))) {
      const at = unmatched.findIndex((item) => isSameItem(item, tItem) && (!isInPlace || item.slot === tItem.slot));
      if (at >= 0) wornAs.set(tItem, unmatched.splice(at, 1)[0]);
    }
  }
  const missingUniques = targetUniques.filter((item) => !wornAs.has(item)).map((item) => `[${item.slot}] ${item.name} (${item.baseType})`);
  const slotDiffs = [];
  for (const [slot, tItem] of Object.entries(targetBuild.equipped || {})) {
    const cItem = currentBuild.equipped?.[slot];
    const worn = wornAs.get(tItem);
    const currentText = worn && worn !== cItem ? `the same item, worn in ${worn.slot}` : cItem ? `${cItem.rarity} ${cItem.name}` : 'EMPTY';
    const targetMods = (tItem.mods || []).slice(0, 4).join(' ; ');
    slotDiffs.push(`- [${slot}] Current: ${currentText}  ==>  Target: ${tItem.rarity} ${tItem.name}${targetMods ? ` (${targetMods})` : ''}`);
  }
  if (missingUniques.length) {
    lines.push('\nMissing Target Uniques:\n- ' + missingUniques.join('\n- '));
  }
  if (slotDiffs.length) {
    lines.push('\nSlot-by-Slot Target Gear:\n' + slotDiffs.slice(0, 12).join('\n'));
  }

  // Missing Active & Support Gems. A support only helps the skill it is socketed in, and only while both are turned on.
  const nameOf = (gem) => String(gem?.name || '').toLowerCase();
  const skillsOf = (sk) => [sk.activeSkill?.name, ...(sk.triggeredSkills || [])].filter(Boolean);
  const isOn = (gem) => gem.enabled !== false;
  const missingGems = [];
  for (const sk of (targetBuild.skills || []).filter((one) => one.enabled && isOn(one.activeSkill || {}))) {
    const name = sk.activeSkill?.name || sk.label;
    const sameSkill = (currentBuild.skills || []).filter((one) => sk.activeSkill?.name && nameOf(one.activeSkill) === nameOf(sk.activeSkill));
    const inUse = sameSkill.filter((one) => one.enabled && isOn(one.activeSkill));
    const missingFrom = (one) => ({
      skills: skillsOf(sk).slice(1).filter((skill) => !skillsOf(one).some((other) => other.toLowerCase() === skill.toLowerCase())),
      supports: (sk.supports || []).filter((gem) => isOn(gem) && !(one.supports || []).some((other) => isOn(other) && nameOf(other) === nameOf(gem))).map((gem) => gem.name),
    });
    // With the same skill in several groups, the one that is closest to the target counts.
    const [missing] = (inUse.length ? inUse : sameSkill.length ? sameSkill : [{}]).map(missingFrom).sort((a, b) => a.skills.length + a.supports.length - b.skills.length - b.supports.length);
    const notes = [
      !inUse.length && (sameSkill.length ? 'TURNED OFF in the current build' : 'MISSING ACTIVE'),
      missing.skills.length && `missing skills inside: ${missing.skills.join(', ')}`,
      missing.supports.length && `missing supports: ${missing.supports.join(', ')}`,
    ].filter(Boolean);
    if (notes.length) missingGems.push(`${name} — ${notes.join('; ')}`);
  }
  if (missingGems.length) {
    const unlisted = missingGems.length - 12;
    lines.push('\nMissing Target Skills / Supports:\n- ' + missingGems.slice(0, 12).join('\n- ') + (unlisted > 0 ? `\n- (${unlisted} more skills differ)` : ''));
  }

  return lines.join('\n');
}

function normalizeShoppingItemPrice({ item = {}, key = 'A', itemCount = 1, remainingBudgetEx = null, remainingBudgetNative = null, remainingItems = null, saveUpShare = 1, budgetCap, divineExaltedRate = null }) {
  const rate = positiveNumber(divineExaltedRate);
  const askedPrice = positiveNumber(item.maxPrice);
  const askedCurrency = tradeCurrencyId(item.priceCurrency);
  // The plan's own price only counts when it can be expressed in the wanted currency without guessing a rate.
  const askedPriceIn = (currency, from) => {
    if (!askedPrice || from === currency) return askedPrice;
    if (rate && from === 'divine' && currency === 'exalted') return askedPrice * rate;
    if (rate && from === 'exalted' && currency === 'divine') return askedPrice / rate;
    return null;
  };
  const result = { minPrice: null, insufficientBudget: false, unverifiedRate: budgetCap.unverifiedRate === true };

  if (key === 'C') {
    const currency = budgetCap.saveUpCurrency;
    // Several items share the window in the proportion of their prices.
    const minPrice = floorDigits(budgetCap.saveUpMin * saveUpShare);
    const saveUpMax = floorDigits(budgetCap.saveUpMax * saveUpShare);
    const asked = askedPriceIn(currency, item.priceCurrency ? askedCurrency : currency);
    const maxPrice = !asked ? 0 : asked <= saveUpMax * 1.5 ? floorDigits(asked) : floorPrice(saveUpMax * 1.5);
    return { ...result, currency, minPrice, maxPrice: maxPrice > minPrice ? maxPrice : saveUpMax };
  }

  // Without a verified rate the whole option is split in the budget's own currency.
  const inExalted = budgetCap.maxExalted !== null && budgetCap.maxExalted !== undefined;
  const unit = inExalted ? 'exalted' : budgetCap.currency;
  const total = Number(inExalted ? budgetCap.maxExalted : budgetCap.maxAmount);
  const remaining = inExalted ? remainingBudgetEx : remainingBudgetNative;
  const isTracked = remaining !== null && remaining !== undefined;
  const left = isTracked ? Math.min(total, Number(remaining)) : total;
  if (budgetCap.insufficientBudget || !(left > 0)) {
    return { ...result, currency: unit, maxPrice: 0, insufficientBudget: true };
  }
  // The items still to buy from what is left, or the whole option when the caller does not track the spending.
  const slots = Math.max(1, Number((isTracked && remainingItems) || itemCount || 1));
  const evenShare = left / slots;
  // While the caller tracks the spending, a dear item may take more than its even share as long as every later slot
  // keeps its own share or a fifth of the whole budget, whichever is smaller.
  const most = isTracked ? left - (slots - 1) * Math.min(evenShare, total * 0.2) : evenShare;
  const asked = askedPriceIn(unit, askedCurrency);
  const target = asked ? Math.min(asked, most) : evenShare;
  // A price of the plan that fits is searched for as it is, any other limit as a round number.
  const isAsPlanned = Boolean(asked) && asked <= most * (1 + 1e-9);

  if (unit !== 'exalted') return { ...result, currency: unit, maxPrice: isAsPlanned ? floorDigits(target) : floorPrice(target) };
  if (rate && target >= rate && (askedCurrency === 'divine' || target >= rate * 1.2)) {
    return { ...result, currency: 'divine', maxPrice: (isAsPlanned ? floorDigits : floorPrice)(target / rate) };
  }
  const round = isAsPlanned ? floorDigits : target >= 1 ? Math.floor : floorPrice;
  return { ...result, currency: 'exalted', maxPrice: round(target) };
}

const priceText = (amount, currency) => `${amount} ${{ exalted: 'ex', divine: 'div' }[currency] || currency}`;

/** The most that a cost such as "2-3 div" stands for, or null if that is open or its currency is missing. */
function readCostText(raw) {
  const text = String(raw || '').trim();
  return /[a-z]/i.test(text) && !/[+>]/.test(text) ? readBudgetText(text) : null;
}

const PROSE_CURRENCIES = 'mirrors?|div(?:ines?|s)?|ex(?:a|alts?|alted)?|chaos orbs?';
// In a cost every currency name is a price; in a sentence "10 chaos" or "3 chance" can mean something else.
const COST_CURRENCIES = `${PROSE_CURRENCIES}|chaos|annuls?|orbs? of annulment|annulments?|vaals?|regals?|alchs?|orbs? of alchemy|orbs? of chance|chances?|augs?|transmutes?`;
const priceRe = (currencies) => new RegExp(`(?<![\\d.])(\\d+(?:\\.\\d+)?|\\.\\d+)(k?)\\+?(?:\\s*|-)(${currencies})\\b`, 'gi');
const plainNumbers = (text) => String(text || '').replace(/(\d),(?=\d{3}(?!\d))/g, '$1').replace(/(\d),(?=\d{1,2}(?!\d))/g, '$1.');

/** Every price with a currency in a text. Of a range such as "0-5 ex" that is the upper end. */
function pricesInText(text, currencies = PROSE_CURRENCIES) {
  return [...plainNumbers(text).matchAll(priceRe(currencies))].map(([, amount, thousands, currency]) => ({
    amount: Number(amount) * (thousands ? 1000 : 1),
    currency: tradeCurrencyId(currency) || tradeCurrencyId(currency.replace(/s$/i, '')),
  }));
}

const CURRENCY_WORD_RE = new RegExp(`^\\s*(?:${COST_CURRENCIES})\\b`, 'i');
// "Almost free", "free, but needs an omen", "no cost known" and "0+ ex" do not say what somebody has to pay.
const UNCLEAR_COST_RE = /[+?]|\bnot\b|n['\u2019]t\b(?=.*\bfree\b)|\bfree-?ish\b|(?<!\bno |n['\u2019]t )\b(?:almost|nearly|mostly|practically|virtually|or|but|if|unless|provided(?!\s+by\b)|assuming|when|once|as long as|with your own|except|varies|extra|needs?|requires?|omens?|slams?|craft\w*)\b|\bno cost\W+(?:(?:is|was|yet)\W+)?(?:listed|known|given|found|available|estimate\w*|info\w*|data)\b/i;

// A quantity requires a currency price. Material names can extend either
// side of "Omen"/"Rune", but never across digits or other price clauses.
const unitCurrency = String.raw`\s*(?:${COST_CURRENCIES})\b(?:\s+orbs?\b)?`;
const unitPrice = String.raw`~?[\d.]+k?(?:(?:${unitCurrency})?\s*(?:[-–—]|to)\s*[\d.]+k?)?${unitCurrency}`;
const materialName = String.raw`(\d{1,2})(?:\s*[x×])?\s+(?!(?:${COST_CURRENCIES})\b)(?:[a-z'-]+\s+){0,5}(?:runes?|omens?|essences?|catalysts?|distilled\s+[a-z'-]+)\b(?:\s+(?!at\b|for\b)[a-z'-]+){0,5}`;
const perUnit = String.raw`\s+(?:each|apiece|ea|per\s+(?:omen|rune|essence|catalyst|emotion|distilled\s+[a-z'-]+))\b`;
const namedUnits = String.raw`${materialName}\s*(?:(?:for\s+|,\s*)${unitPrice}${perUnit}|(?:(?:at|@)\s*|\(\s*)${unitPrice}(?:${perUnit}|(?=\s*(?:[),;+]|$))))`;
const directUnits = String.raw`(\d{1,2})\s*[x×]\s*${unitPrice}`;
const materialSeparator = new RegExp(String.raw`(?:[,;]|\b(?:with|using)\b|\s+[-–—])\s*(?=${materialName}\s*(?:for|at|@|\(|,)|${directUnits})`, 'gi');
const materialUnits = new RegExp(String.raw`\b(?:${namedUnits}|${directUnits})`, 'i');
const pricedUnits = new RegExp(materialName + '\\s*\\(\\s*' + unitPrice + perUnit + '\\s*\\)', 'gi');

/**
 * Reads what a plan writes as a cost, part by part: "Free base + 50 ex crafting" is a free part and one of 50 ex. Every
 * part has its `text` and either `isFree`, or its `prices` (with `isOpen` for "4+ div"), or neither: its cost is unknown.
 * Only what the text itself calls free, or prices at zero, is free, and `isUnclear` if it takes that back again.
 */
function readCostParts(raw) {
  // Start a separate price before the quantity, so "each" only applies to this material.
  const text = plainNumbers(raw).replace(materialSeparator, ' + ')
    .replace(/\((base|craft(?:ing)?|runes?|omens?|essences?|catalysts?)\)/gi, ' $1')
    // Split a labelled component only when the separator leads to another price.
    .replace(/(?:[,;|/]|\bwith\b)\s*(?:then\s+)?(?=[^,;|/+()]{0,35}\b(?:base|craft\w*|runes?|essences?|omens?|catalysts?|distilled|anoint\w*)\b)/gi,
      (separator, at, value) => {
        // "craft with 15 ex essences" describes one component.
        const component = value.slice(at + separator.length).split(/[,;|/+()]/, 1)[0];
        if (separator.startsWith(',') && /\bper\b/i.test(component) && materialUnits.test(value.slice(0, at) + ', ' + component)) return separator;
        if (/^with/i.test(separator) && /\b(?:craft\w*|slam|combined)\s+$/i.test(value.slice(0, at)) && !/\bbase\b/i.test(component)) return separator;
        if (/\bbase\b/i.test(component) && !/\b(?:craft\w*|runes?|essences?|omens?|catalysts?|distilled|anoint\w*)\b/i.test(value.slice(0, at) + ' ' + component)) return separator;
        return pricesInText(component, COST_CURRENCIES).length ? ' + ' : separator;
      });
  const cuts = [];
  // Next to the usual signs, a crafting cost is often only set apart: "10 ex, 30 ex crafting" or "10 ex (30 ex craft)".
  for (const m of text.matchAll(/\+|&|\bplus\b|\band\b|[,;](?=\s*~?[\d.]+\s*[a-z]+\s+(?:for|omens?|essences?|runes?|craft)\b)|\((?=[^()]*\b(?:omens?|essences?|runes?|catalysts?|distilled|anoint\w*)\b)|[,;(](?!\s*(?:no|without)\b)(?=[^,;+()]{0,30}\bcraft)/gi)) {
    const rest = text.slice(m.index + m[0].length);
    if (m[0] === '(') {
      const note = rest.split(')', 1)[0];
      if (!/\b(?:craft\w*|omens?|essences?|runes?|needs?|requires?|not included)\b/i.test(note) && !pricesInText(note, COST_CURRENCIES).length) continue;
    }
    // "4+ div", "20 ex+" and "1 div and up" leave the price open instead of adding something.
    const adds = m[0] === '+' ? /^\W*[a-z\d]/i.test(rest) && !CURRENCY_WORD_RE.test(rest) : !/^[\s(]*(?:up|more|above|over|plus|and)\b/i.test(rest);
    const isRangeEnd = /^and$/i.test(m[0]) && /\bbetween\s+[~\d.]+\s*[a-z]*\s*$/i.test(text.slice(0, m.index)); // "between 10 and 15 ex"
    if (adds && !isRangeEnd) cuts.push([m.index, m.index + m[0].length]);
  }
  return [...cuts, [text.length, text.length]].map(([end], i) => text.slice(i ? cuts[i - 1][1] : 0, end).trim()).filter((part) => /[a-z\d]/i.test(part)).map((whole) => {
    const part = whole.split('(').length === whole.split(')').length ? whole : whole.replace(/[()]/g, '').trim();
    const units = part.match(materialUnits);
    // Catalyst stacks and emotions often quote the whole stack in parentheses
    // or after "at". Multiply those quotes only with an explicit unit marker.
    const stack = units && /\b(?:catalysts?|distilled)\b/i.test(units[0]) && !/@|\b(?:each|apiece|ea|per)\b/i.test(units[0]);
    const times = stack ? 1 : Number(units?.[1] || units?.[2] || part.match(/[a-z]\s+[x\u00d7]\s*(\d{1,2})\b(?=\s*(?:omens?|runes?|essences?)\b|\s*[^a-z\s]|$)/i)?.[1] || 1);
    const single = readCostText(part);
    // The quantity applies only to the unit quote (including both ends of a range).
    // A second price such as "11 ex each, 22 ex total" is already extended.
    const quotes = pricesInText(part, COST_CURRENCIES);
    const unitCount = units ? pricesInText(units[0], COST_CURRENCIES).length : quotes.length;
    const unitStart = units ? pricesInText(part.slice(0, units.index), COST_CURRENCIES).length : 0;
    const prices = quotes.map((price, i) => ({ ...price, amount: price.amount * (i >= unitStart && i < unitStart + unitCount ? times : 1) }));
    if (single && !unitStart) prices.push({ amount: single.amount * times, currency: single.currency });
    const positivePrices = prices.filter(({ amount }) => amount > 0);
    if (positivePrices.length) {
      const isRange = /\d\D{0,12}(?:[-\u2010-\u2015\u2212]|\bto\b)\s*[\d.]/i.test(part);
      const isOpen = /[+>\u2265]|\b(?:or|and) (?:more|up|above|over)\b|\bupwards?\b|\bat least\b|\bminimum\b/i.test(part) || (!units && /\beach\b/i.test(part)) || (!isRange && /\bfrom\b(?!\s+(?:[a-z'-]+\s+){0,2}catalysts?\b)/i.test(part));
      return { text: part, prices: positivePrices, isOpen };
    }
    const isZero = (/^\W*0+(?:\.0+)?(?![\d.])/.test(part) || pricesInText(part, COST_CURRENCIES).some((p) => p.amount === 0)) && !/[1-9]/.test(part.replace(/\b(?:ilvl|item level)\s*:?\s*\d+\b/gi, ''));
    const isCalledFree = isZero || (/\bfree\b|\bno cost\b|\bcosts? nothing\b/i.test(part) && !/\d/.test(part.replace(/\b(?:ilvl|item level)\s*:?\s*\d+\b/gi, '')));
    return { text: part, isFree: isCalledFree && !UNCLEAR_COST_RE.test(part), isUnclear: isCalledFree && UNCLEAR_COST_RE.test(part) };
  });
}

// Classify notes before extracting prices. Keep a quantity and its "each"
// clause together and scope savings to their own coordinated list.
function costClauses(raw) {
  const priced = part => pricesInText(part, COST_CURRENCIES).length > 0;
  if (!priced(raw)) return raw;
  const material = /\b(?:craft\w*|runes?|omens?|essences?|catalysts?|distilled|anoint\w*)\b/i;
  const inclusive = /\b(?:(?:(?:this|price) )?includes?|including|included|incl|of which)\b\.?/i;
  const charge = /\b(?:extra|pay(?:ing)?|needs?|requires?|on top)\b|^(?:it |also )?costs?\b/i;
  const excluded = /\b(?:not includ(?:ed|ing)|(?:is|are)n['’]t included|excluded|excluding|does not include|doesn['’]t include)\b/i;
  const existing = /\b(?:\d+%\s+quality from (?:[a-z'-]+\s+){0,2}catalysts?|(?:runes?|catalysts?) (?:already )?(?:socketed|applied)|(?:needs?|requires?)\s+(?:level\s+\d+|\d+\s*(?:int(?:elligence)?|dex(?:terity)?|str(?:ength)?)|no (?:catalysts?|runes?|omens?|essences?)))\b/i;
  const clauses = (text, note = false) => {
    const parts = [];
    let saving = false;
    // A comma and its conjunction are one separator. Do not consume
    // decimal commas, the plus in "4+ div", or a unit quote's quantity.
    // A marker between two amounts starts the list even without a comma.
    const splitAt = !note && !excluded.test(text) && text.match(inclusive);
    if (splitAt && priced(text.slice(0, splitAt.index)) && priced(text.slice(splitAt.index))
        && !/[,;]\s*$/.test(text.slice(0, splitAt.index))) {
      text = text.slice(0, splitAt.index) + ', ' + text.slice(splitAt.index);
    }
    const pieces = text.split(/(\s*(?:[,;](?!\d)(?:\s*(?:and|but|plus)\b)?|\b(?:and|but|plus)\b|\+(?=\s+\d))\s*)/i);
    for (let i = 0; i < pieces.length; i += 2) {
      const separator = pieces[i - 1] || '';
      let part = pieces[i].trim();
      if (!part) continue;
      const save = part.search(/\b(?:(?:you|which|to)\s+)?sav(?:es?|ings?)\b(?!\s+(?:up|goal|for|towards?)\b)/i);
      saving = save >= 0 || (saving && /\band\b/i.test(separator) && !charge.test(part));
      if (saving) part = save >= 0 ? part.slice(0, save).trim() : '';
      if (!part) continue;
      // A following unlabelled amount completes the material clause.
      const next = pieces[i + 2] || '';
      if (!priced(part) && /^\s*[\d.]+/.test(next) && priced(next)
          && /\b(?:runes?|omens?|essences?|catalysts?|distilled|anoint\w*)\b/i.test(part)) {
        part += ', ' + next.trim();
        i += 2;
      }
      if (!priced(part) && existing.test(part)) continue;
      const extra = excluded.test(part) || charge.test(part);
      if (excluded.test(part) && priced(part)) {
        part = part.replace(excluded, (word, at) => {
          // An explicit "base excluding X" states both components.
          if (priced(part.slice(0, at)) && priced(part.slice(at))) return ' + ';
          return 'extra';
        });
      }
      const component = (note || parts.length > 0) && priced(part) && material.test(part) && !extra;
      const included = component && inclusive.test(part);
      parts.push({ separator, part, component, included });
    }
    // Inclusion is a property of a contiguous list, whether its marker
    // precedes or follows the list. An explicit new charge ends the list.
    for (let i = 0; i < parts.length;) {
      const start = i++;
      if (!parts[start].component) continue;
      while (parts[i]?.component && /,|\+|\b(?:and|plus)\b/i.test(parts[i].separator)
          && !/^(?:incl\.?|including|includes)\s/i.test(parts[i].part)) i++;
      if (parts.slice(start, i).some(p => p.included)) {
        for (let j = start; j < i; j++) parts[j].included = true;
      }
    }
    const first = note ? 0 : 1;
    if (parts[first]?.included && (note ? !/\btotal\b/i.test(text) : priced(parts[0].part))) {
      const subtotal = parts.slice(first).filter(p => p.included);
      const extras = parts.slice(first).filter(p => !p.included);
      const materials = subtotal.map(p => p.part.replace(inclusive, '').trim());
      const prefix = note ? '' : parts[0].part + ' ';
      return prefix + '(including ' + materials.join(' and ') + ')' + extras.map(p => ' + ' + p.part).join('');
    }
    const result = parts.map(({ separator, part }, i) => (i || !note && !pieces[0] ? separator : '') + part).join('');
    return note && result ? '(' + result + ')' : result;
  };
  // Keep parentheticals independent so savings cannot spill into the next charge.
  return raw.replace(pricedUnits,
    unit => unit.replace(/\s*\(\s*/, ' at ').replace(/\)$/, ''))
    .replace(/(\b(?:not included|excluded|(?:is|are)n['’]t included))\s*\(([^()]+)\)/gi,
    (whole, label, value) => priced(value) ? label + ' ' + value : whole)
    .split(/(\([^()]*\))/).map((part, i) => i % 2 ? clauses(part.slice(1, -1), true)
      : part.replace(/\S(?:.*\S)?/, text => clauses(text))).join('').trim();
}

/** Leaves out the sentences with a price that does not pass `fits`. What saving up would buy may cost more. */
function withoutOtherPrices(text, fits, readPrices) {
  const isFine = (sentence) => /\b(?:option c|sav(?:e|ing) (?:up|for|towards?))\b/i.test(sentence) || readPrices(sentence).every(fits);
  const sentences = text.split(/(?<=[.!?])\s+|\n+/);
  return sentences.every(isFine) ? text : sentences.filter(isFine).join(' ');
}

// Every item is searched for on the trade site, which allows only a few searches in a row.
const MAX_ITEMS_PER_PLAN_OPTION = 3;

/**
 * Makes an AI plan say what its Trade searches really ask for: every item costs at most its share of the budget, a
 * total is the sum of its items, and no text names a higher price. Option C is what the player saves up for instead.
 * What cannot be compared with the budget stays visible, and an option that is certainly dearer is not recommended.
 * Returns the price limits of each item.
 */
function fitPlanToBudget(plan, { budgetCap, divineExaltedRate = null, currencyRatesMap = null }) {
  const limits = new Map();
  const worth = ({ amount, currency }) => amount * (exaltedRateFromMap(currencyRatesMap, currency) ?? NaN);
  const isWithin = (cost, limit, tolerance = 1e-9) => (cost.currency === limit.currency ? cost.amount <= limit.amount * (1 + tolerance) : worth(cost) <= worth(limit) * (1 + tolerance));
  const ROUNDING = 1e-4; // the most that floorDigits takes off
  const countsInExalted = budgetCap.maxExalted !== null;
  const budget = countsInExalted ? { amount: budgetCap.maxExalted, currency: 'exalted' } : { amount: budgetCap.maxAmount, currency: budgetCap.currency };
  const inBudgetCurrency = (cost) => (cost.currency === budget.currency ? cost.amount : countsInExalted ? worth(cost) : NaN);
  /** "20 ex (~0.07 div)" names one price twice. The second one is rounded, so it says nothing about the budget. */
  const withoutConversions = (text) => String(text || '').replace(/\s*\(([^()]*)\)/g, (whole, inner, start, all) => {
    const [second, ...others] = pricesInText(inner);
    const before = plainNumbers(all.slice(0, start));
    const adjacent = [...before.matchAll(priceRe(PROSE_CURRENCIES))].at(-1);
    if (!adjacent || !/^(?:\s+orbs?)?(?:\s+[a-z-]+){0,3}\s*$/i.test(before.slice(adjacent.index + adjacent[0].length))) return whole;
    // A different component can cost the same as the purchase.
    const combined = /\bbase\s+and\s+(?:craft\w*|runes?|omens?|essences?)\s*$/i.test(before) && /^\s*[~≈]/.test(inner);
    if (!combined && /\b(?:and|plus|with|for)\s+(?:craft\w*|runes?|omens?|essences?)\s*$/i.test(before)) return whole;
    const first = pricesInText(adjacent[0])[0];
    if (first?.currency === second?.currency) return whole;
    if (!first || !second || others.length || !/^\W*(?:(?:about|approx\w*|roughly|around|or|currently)\W+)?\d[\d.,]*k?[\s-]*[a-z]+(?: orbs?)?\W*$/i.test(inner)) return whole;
    const ratio = worth(second) / worth(first);
    if (ratio < 0.75 || ratio > 1.34) return whole;
    return combined ? ' included' : '';
  });
  const reword = (holder, field, fits, fallback = '') => {
    if (!holder[field] || typeof holder[field] !== 'string') return;
    holder[field] = withoutOtherPrices(holder[field], fits, (sentence) => pricesInText(withoutConversions(sentence))) || fallback;
  };
  /** The dearest of some prices, as far as the rates allow to compare them. */
  const dearest = (prices) => prices.filter(Boolean).reduce((best, price) => (
    !best || Number.isNaN(inBudgetCurrency(best)) || inBudgetCurrency(price) > inBudgetCurrency(best) ? price : best), null);
  const sumOf = (prices) => prices.reduce((sum, price) => sum + (price ? inBudgetCurrency(price) : NaN), 0); // NaN if any is unknown
  /** "15 ex (10 ex base + 5 ex craft)" only explains the first price. */
  const withoutBreakdown = (text) => text.replace(/\s*\(([^()]*)\)/g, (whole, inner, start, all) => {
    const [first] = pricesInText(all.slice(0, start), COST_CURRENCIES).slice(-1);
    if (/^\s*(?:(?:runes?|essences?|omens?)\s+(?:already\s+)?included|(?:has\s+)?\d+\s+rune sockets?)\s*$/i.test(inner)) return '';
    const positive = inner.replace(/^\s*(?:no|without)\s+(?:any\s+)?(?:omens?|essences?|runes?|crafting)\b(?:\s+(?:or|and)\s+(?:omens?|essences?|runes?|crafting)\b)*(?:\s+(?:needed|required))?\s*[,;]?\s*(?:but\s+)?/i, '');
    if (positive !== inner) return positive ? ' (' + positive + ')' : '';
    // The purchase itself has to be the finished item, not an ingredient used to finish it.
    if (first && /\b(?:if|when)\s+(?:you\s+)?(?:buy|buying|purchas\w*)\s+(?:(?:a|an|the|it|already|fully|pre)[- ]+)*(?:crafted|finished|upgraded)\b/i.test(inner)) return '';
    const label = all.slice(0, start);
    // "10 ex (2 runes at 5 ex each)" explains a material subtotal, not the base.
    if (first && /[+&]|\b(?:and|plus)\b/i.test(label) && materialUnits.test(inner)) {
      const unitParts = readCostParts(inner);
      if (unitParts.length === 1 && unitParts[0].prices && inBudgetCurrency(dearest(unitParts[0].prices)) === inBudgetCurrency(first)) return '';
    }
    if (first && /^\s*total(?:\s+cost)?\s*,?\s+incl(?:\.|uding)?\s+/i.test(inner)) {
      const amounts = pricesInText(inner, COST_CURRENCIES);
      const amount = amounts.at(-1);
      if (amount) return ' (total ' + priceText(amount.amount, amount.currency) + ')';
    }
    const parts = readCostParts(inner.replace(/,\s*(?=[a-z ]+[\d.])/gi, ' + '));
    if (!first || !parts.every((part) => part.prices)) return whole;
    const describesPurchase = parts.some((part) => !/\b(?:omens?|essences?|runes?|craft\w*)\b/i.test(part.text)
      && (!/\bbase\b/i.test(label) || /\b(?:base|item|purchase)\b/i.test(part.text)));
    const isPart = (/\bincl/i.test(inner) && !/\btotal\b/i.test(inner)) || parts.length > 1
      && (describesPurchase || /\btotal\b/i.test(label))
      && Math.abs(sumOf(parts.map((part) => dearest(part.prices))) / inBudgetCurrency(first) - 1) < 0.02;
    return isPart ? '' : whole;
  });
  /** The part of these prices that can be counted in the currency of the budget. */
  const knownSum = (prices) => prices.reduce((sum, price) => sum + (inBudgetCurrency(price) || 0), 0);
  /**
   * What an item costs: `estimate` is the item itself, `extras` are the prices that come on top, as in "15 ex + 10 ex
   * crafting", and `unknown` are the parts without a price. `cost` is all of it, or NaN if that cannot be said.
   */
  const readPlannedPrices = (item) => {
    let costText = costClauses(withoutConversions(item.estimatedCost))
      .replace(/\s+and\s+(?:craft\w*|runes?|omens?|essences?) included$/i, '')
      .replace(/\(([^()]+?)\s*\/\s*[~≈]?([\d.]+\s*[a-z]+)\)/gi, (whole, left, right) => {
        const [a] = pricesInText(left), [b] = pricesInText(right);
        const ratio = a && b && worth(b) / worth(a);
        return ratio >= 0.75 && ratio <= 1.34 && a.currency !== b.currency ? '(' + left + ')' : whole;
      });
    // A choice between buying and making is one purchase. Prefer the
    // breakdown when supplied, since it also prices the bare fallback.
    const alternatives = costText.split(/,?\s+or\s+(?=[~\d.])/i);
    const recipe = /\b(?:distilled|anoint\w*)\b/i;
    if (alternatives.length === 2 && alternatives.every(part => pricesInText(part, COST_CURRENCIES).length)
        && alternatives.some(part => recipe.test(part))) {
      const breakdown = alternatives.find(part => recipe.test(part) && /[+&]|\bplus\b/i.test(part));
      costText = breakdown || alternatives.join(', ');
    }
    const alternative = costText.match(/^([^,()+]+?)[,(]\s*([^,()+]+?\s+(?:already anointed|pre[- ]?anointed|with (?:the )?anoint(?:ment)?))\s*\)?$/i);
    if (alternative) {
      const [base, full] = alternative.slice(1).map(part => dearest(pricesInText(part, COST_CURRENCIES)));
      const delta = base && full && inBudgetCurrency(full) - inBudgetCurrency(base);
      if (delta > 0) costText = alternative[1] + ' + ' + priceText(delta, budget.currency) + ' anoint';
    }
    // A quoted all-in price includes the material reserve. Split it back
    // into a purchase and a component before applying the player's cap.
    const breakdown = costText.match(/^([^()+:]+?)(?:\s*:\s*|\s*\()(.+\b(?:base|amulet|item|purchase)\b[^()]*)\)?$/i);
    // Ordinary purchase breakdowns describe a finished listing. An
    // anointment also needs a separate reserve for the bare-item search.
    if (breakdown && (costText.includes(':') || recipe.test(breakdown[2]))) {
      const [full] = pricesInText(breakdown[1], COST_CURRENCIES);
      const parts = readCostParts(breakdown[2]);
      const purchase = parts.some(part => /\b(?:base|amulet|item|purchase)\b/i.test(part.text)
        && !/\b(?:runes?|essences?|omens?|catalysts?|distilled|anoint\w*)\b/i.test(part.text));
      if (full && purchase && parts.length > 1 && Math.abs(sumOf(parts.map(part => dearest(part.prices || []))) - inBudgetCurrency(full)) < 1e-9) {
        costText = breakdown[2];
      }
    }
    // Keep payable clauses outside the inclusive subtotal.
    const extraAt = costText.search(/\)\s*(?:\+|,?\s*(?:and|plus)\b)/i);
    const payable = extraAt < 0 ? '' : costText.slice(extraAt + 1);
    if (payable) costText = costText.slice(0, extraAt + 1);
    costText = costText.replace(/\b(all[- ]in|total)\s*\(([^()]+)\)$/i, (whole, label, part) =>
      recipe.test(part) && !/\b(?:incl\w*|extra)\b/i.test(part) ? 'including ' + part : whole);
    costText = costText.replace(/\s*\(([^()]+?)\s+included\)$/i, (whole, part) =>
      pricesInText(part, COST_CURRENCIES).length ? ' including ' + part : whole);
    let includedAnoint = 0;
    const included = costText.match(/^([^()+,]+?)\s*[(,]?\s*(?:total(?:\s+cost)?\s*,?\s+)?(?:incl(?:\.|uding)?|(?:(?:this|price) )?includes|of which|with(?=.+\bincluded\b))\s+(.+?)(?:\s+included)?\s*\)?$/i);
    const quotes = included && pricesInText(included[1], COST_CURRENCIES);
    const range = quotes?.length === 2 && /\d\s*[a-z]+(?: orbs?)?\s*(?:[-–—]|to)\s*[\d.]/i.test(included[1]);
    if (included && (quotes.length === 1 || range) && /\b(?:craft\w*|omens?|essences?|runes?|catalysts?|distilled|anoint\w*)\b/i.test(included[2])) {
      const full = dearest(quotes);
      const materials = readCostParts(included[2]);
      if (full && materials.length && materials.every(part => part.prices && !part.isOpen)) {
        const base = inBudgetCurrency(full) - sumOf(materials.map(part => dearest(part.prices)));
        if (base > 0) {
          costText = priceText(floorDigits(base), budget.currency) + ' + ' + included[2];
          includedAnoint = knownSum(materials.filter(part => /\b(?:distilled|anoint\w*)\b/i.test(part.text))
            .map(part => dearest(part.prices)));
        }
      }
    }
    costText += payable;
    // The second alternative describes the finished item, not another purchase.
    costText = costText.replace(/,\s*or\s+[\d.]+\s*[a-z]+\s+with\s+craft\w*$/i, '');
    const raw = withoutBreakdown(costText).trim().replace(
      /\s*\(([\d.]+k?\s*[a-z]+(?: orbs?)?)\s+total for (runes?|omens?|essences?|catalysts?|distilled [a-z-]+|anoint\w*|crafting)\)$/i,
      (whole, amount, material, at, source) => {
        const parts = readCostParts(source.slice(0, at)).slice(1);
        const named = parts.filter((part) => part.prices && new RegExp('\\b' + material + '\\b', 'i').test(part.text));
        const stated = pricesInText(amount, COST_CURRENCIES)[0];
        return named.length && stated && Math.abs(sumOf(named.map((part) => dearest(part.prices))) - inBudgetCurrency(stated)) < 1e-9 ? '' : whole;
      });
    // A trailing total includes the purchase and all listed materials. Reserve only
    // the difference for crafting costs that were not individually priced.
    const normalized = raw.replace(/\b(?:all[- ]in|altogether|combined|totall?ing)\b/gi, 'total')
      .replace(/\btotal\s*,?\s+incl(?:\.|uding)?\s+[^()\d]*?(?=\)|$)/gi, 'total')
      .replace(/(\btotal)\s*,\s*~?\s*[\d.]+\s*(?:div(?:ines?)?|ex(?:alted)?)\s*\)$/i, '$1)');
    const suffix = normalized.match(/(?:[(=,→]\s*|->\s*|\s+)(?:total(?:\s+(?:of|cost))?\s*:?\s*)?(?:(?:about|around|approx\.?|roughly)\s+|[~≈]\s*)?(?:[\d.]+k?\s*[-–—]\s*)?[\d.]+k?\s*[a-z]+(?: orbs?)?(?:\s+(?:in\s+)?total(?:\s+(?:cost|spend|investment|budget|for (?:both|everything|the item)))?)?(?:\s+(?:with|including)\s+[^()\d]*)?\s*\)?\s*$/i);
    const beforeTotal = suffix && normalized.slice(0, suffix.index).trim().replace(/\s*\+$/, '').trim();
    const prior = beforeTotal ? readCostParts(beforeTotal) : [];
    const last = prior.at(-1);
    const materialSubtotal = last && /\b(?:runes?|omens?|essences?|catalysts?|distilled)\b/i.test(last.text)
      && (!last.prices || /\b(?:for|at)\s*$/i.test(last.text)) && !/\btotal for (?:both|everything|the item)\b/i.test(suffix[0]);
    const priced = prior.filter(part => part.prices).map(part => dearest(part.prices));
    const stated = suffix && !materialSubtotal && priced.length ? pricesInText(suffix[0], COST_CURRENCIES).at(-1) : null;
    const difference = stated ? inBudgetCurrency(stated) - knownSum(priced) : NaN;
    // A converted total can be rounded to half the last written decimal place.
    const digits = stated && [...suffix[0].matchAll(priceRe(COST_CURRENCIES))].at(-1)?.[1].split('.')[1]?.length;
    const precision = digits && priced.some(p => p.currency !== stated.currency)
      ? inBudgetCurrency({ ...stated, amount: 0.5 * 10 ** -digits }) : 0;
    const repeatsSum = stated && priced.length > 1 && (/\btotal\b/i.test(suffix[0]) || (last?.prices && /[(=,~≈→]|->/.test(suffix[0])))
      && Math.abs(inBudgetCurrency(stated) - sumOf(priced)) <= precision + 1e-9;
    const total = stated && (repeatsSum || (/\btotal\b/i.test(suffix[0]) && !(difference < -1e-9))) ? stated : null;
    const text = total ? beforeTotal : raw;
    const allParts = readCostParts(text);
    if (total) {
      const listed = sumOf(allParts.filter((part) => part.prices).map((part) => dearest(part.prices)));
      const extra = repeatsSum ? 0 : inBudgetCurrency(total) - listed;
      if (Number.isFinite(extra)) {
        for (let i = allParts.length - 1; i > 0; i--) {
          if (!allParts[i].prices && /\b(?:craft\w*|omens?|runes?|essences?)\b/i.test(allParts[i].text)) allParts.splice(i, 1);
        }
      }
      if (extra > 1e-9) allParts.push({ text: priceText(extra, budget.currency) + ' crafting', prices: [{ ...budget, amount: extra }] });
    }
    const parts = allParts.filter((part) => !part.isFree);
    // A zero-price base already in the player's inventory needs no purchase.
    if (parts.length && allParts[0]?.isFree && /\b(?:already owned|owned base|already own it|in (?:my|your) stash)\b/i.test(allParts[0].text)) {
      const extras = parts.filter((part) => part.prices).map((part) => dearest(part.prices));
      const unknown = parts.filter((part) => !part.prices || part.isOpen).map((part) => part.text);
      return { owned: true, prices: extras, extras, unknown, cost: { ...budget, amount: unknown.length ? NaN : sumOf(extras) } };
    }
    const inText = pricesInText(text, COST_CURRENCIES);
    const amount = positiveNumber(item.maxPrice);
    const currency = tradeCurrencyId(item.priceCurrency) || inText.find((price) => price.amount === amount)?.currency || dearest(parts[0]?.prices || [])?.currency;
    const asked = amount && currency ? { amount, currency } : null;
    if (!parts.length && !asked && /[a-z\d]/i.test(text)) return { isFree: true, cost: { ...budget, amount: 0 }, prices: [], extras: [], unknown: [] };
    // "Free base + crafting" or "almost free": nobody said what it costs, so the text stays as it is.
    const isUnpriced = !asked && (parts.length < allParts.length || parts.some((part) => part.isUnclear)) && parts.every((part) => !part.prices);
    if (isUnpriced) return { isUnpriced, cost: { ...budget, amount: NaN }, prices: [], extras: [], unknown: parts.map((part) => part.text), extrasText: '', openPrices: [] };
    // With a free base the crafting is what the item costs.
    const base = parts.find(part => part.prices && /\bbase\b/i.test(part.text)
      && !/\b(?:craft\w*|runes?|omens?|essences?|catalysts?|distilled|anoint\w*)\b/i.test(
        part.text.replace(/\b(?:crafting|\d+[- ]rune[- ]sockets?) base\b/gi, 'base')));
    const itself = base || (parts[0]?.prices || parts.length < 2 ? parts[0] : parts.find((part) => part.prices));
    let rest = parts.filter((part) => part !== itself);
    let estimate = itself?.prices && !itself.isOpen ? dearest(itself.prices) : null;
    const recipes = rest.filter(part => part.prices && recipe.test(part.text));
    const reserve = knownSum(recipes.map(part => dearest(part.prices)));
    // Price the finished target once, before dividing the budget or applying
    // the Save Up window. Explicit exclusions remain separate base quotes.
    const wantsAnoint = [item.tradeStatFilters, item.targetStats].filter(Array.isArray).flat().some(mod =>
      /^enchant\.stat_2954116742\|/.test(mod?.id) || /^Allocates\s+/i.test(cleanAllocationText(mod?.text || mod?.template || mod)));
    const finished = wantsAnoint && reserve && estimate && Number.isFinite(inBudgetCurrency(estimate))
      && !recipes.some(part => part.isOpen || /\bextra\b/i.test(part.text));
    if (finished) {
      estimate = { ...budget, amount: inBudgetCurrency(estimate) + reserve };
      rest = rest.filter(part => !recipes.includes(part));
    }
    const extras = rest.filter((part) => part.prices).map((part) => dearest(part.prices));
    const unknown = rest.filter((part) => !part.prices || part.isOpen).map((part) => part.text);
    const own = estimate || asked;
    return {
      estimate,
      prices: [own, ...extras].filter(Boolean),
      extras,
      unknown,
      recipeReserve: finished ? reserve : 0,
      requireFinished: wantsAnoint && recipes.some(part => part.isOpen),
      anointReserveEx: !finished && countsInExalted ? reserve : 0,
      extrasText: rest.map((part) => ` + ${part.text}`).join(''),
      cost: rest.length ? { ...budget, amount: unknown.length ? NaN : sumOf([own, ...extras]) } : own,
      // Room for crafting may only be left if the search does not take all that the plan allows.
      highest: (total || unknown.length || includedAnoint || finished) && estimate ? estimate : dearest([asked, estimate]),
      openPrices: itself?.isOpen ? itself.prices : [],
    };
  };
  /** The same price in a currency that every search can be limited in. */
  const inSearchCurrency = (price) => (['exalted', 'divine', budget.currency].includes(price.currency) || Number.isNaN(inBudgetCurrency(price))
    ? price : { amount: inBudgetCurrency(price), currency: budget.currency });
  let isAnyLowered = false;
  const verdicts = {}; // per option that can be bought now: it 'fits', was 'limited' to the budget, is 'unclear' or 'above' it

  for (const key of ['A', 'B', 'C', 'D']) {
    const option = plan.shoppingOptions?.[key];
    if (!option || !Array.isArray(option.items)) continue;
    const allItems = option.items.filter((item) => item && typeof item === 'object');
    option.items = allItems.slice(0, MAX_ITEMS_PER_PLAN_OPTION);
    const removed = allItems.slice(MAX_ITEMS_PER_PLAN_OPTION);
    delete option.removedItems;
    if (removed.length) option.removedItems = removed.map((item) => [item.slot, item.title || item.uniqueName].filter(Boolean).join(': ') || 'Another item');
    const { items } = option;
    // All items of an option together stay inside the budget. Without a verified rate it is counted in its own currency.
    let remaining = key === 'C' ? null : budget.amount;
    let isLowered = false;
    let isAbove = false;
    const costs = [];
    const unknownCosts = [];
    const replacedCosts = [];
    const planned = items.map(readPlannedPrices);
    const isAffordable = key !== 'C' && sumOf(planned.map(({ cost }) => cost)) <= budget.amount * (1 + 1e-9);
    // What to save up for is divided among the items, those without a price counting as an even part.
    const saveUpPrices = key === 'C' ? planned.map(({ highest, isFree, owned }) => {
      if (isFree || owned) return 0;
      const rate = highest ? worth(highest) / worth({ amount: 1, currency: budgetCap.saveUpCurrency }) : NaN;
      return (highest?.currency === budgetCap.saveUpCurrency ? highest.amount : rate) || budgetCap.saveUpMax / items.length;
    }) : [];
    for (const [idx, item] of items.entries()) {
      const { isFree, isUnpriced, estimate, extras, unknown, extrasText, cost, highest, openPrices } = planned[idx];
      if (planned[idx].owned) {
        limits.set(item, { owned: true, maxPrice: 0 });
        item.maxPrice = 0;
        costs.push(...extras);
        unknownCosts.push(...unknown);
        if (remaining !== null && (remaining -= knownSum(extras)) < 0) isAbove = true;
        continue;
      }
      if (isFree) {
        limits.set(item, { isFree });
        item.maxPrice = 0;
        continue;
      }
      let price = highest && inSearchCurrency(highest);
      // A plan that fits as a whole stays as it is: every item may cost what the later ones leave over.
      const onTop = knownSum(extras);
      const later = planned.slice(idx + 1);
      const setAside = onTop + (isAffordable ? sumOf(later.map((other) => other.cost)) : knownSum(later.flatMap((other) => other.extras)));
      const room = remaining - setAside > budget.amount * 1e-9 ? remaining - setAside : 0; // sums leave binary noise
      if (isAffordable && inBudgetCurrency(price) > room) price = { ...price, amount: price.amount * (room / inBudgetCurrency(price)) };
      const limit = normalizeShoppingItemPrice({
        item: price ? { ...item, maxPrice: price.amount, priceCurrency: price.currency } : item,
        key,
        itemCount: items.length,
        [countsInExalted ? 'remainingBudgetEx' : 'remainingBudgetNative']: remaining === null ? null : room,
        remainingItems: isAffordable ? 1 : items.length - idx,
        saveUpShare: key === 'C' ? saveUpPrices[idx] / saveUpPrices.reduce((sum, value) => sum + value, 0) : 1,
        budgetCap,
        divineExaltedRate,
      });
      const reserve = planned[idx].recipeReserve;
      const unit = limit.currency === budget.currency ? 1 : inBudgetCurrency({ amount: 1, currency: limit.currency });
      limits.set(item, { ...limit, isFree: false,
        ...(reserve && unit && { recipeReserve: reserve / unit }),
        ...(planned[idx].requireFinished && { requireFinished: true }),
        ...(planned[idx].anointReserveEx && { anointReserveEx: planned[idx].anointReserveEx }),
      });
      const most = { amount: limit.maxPrice, currency: limit.currency };
      const staysUnpriced = isUnpriced && !limit.insufficientBudget;
      const isKept = Boolean(estimate) && isWithin(estimate, most, ROUNDING) && (!limit.minPrice || isWithin({ ...most, amount: limit.minPrice }, estimate));
      if (remaining !== null && !limit.insufficientBudget && !staysUnpriced) {
        const cap = countsInExalted && limit.currency === 'divine' ? limit.maxPrice * divineExaltedRate : limit.maxPrice;
        remaining -= onTop + (isKept ? Math.max(cap, inBudgetCurrency(estimate)) : cap);
      }
      if (key === 'C') isLowered = isLowered || !isKept;
      else {
        const tooHigh = [isUnpriced ? null : estimate || cost, ...openPrices].filter((known) => known && !isWithin(known, most, ROUNDING));
        if (tooHigh.length) isLowered = true;
        replacedCosts.push(...tooHigh);
      }
      if (limit.insufficientBudget) isAbove = true;
      if (!isKept && !staysUnpriced) {
        item.estimatedCost = limit.insufficientBudget ? 'Above your budget'
          : `${limit.minPrice ? `${limit.minPrice}–` : 'up to '}${priceText(most.amount, most.currency)}${extrasText}`;
      }
      item.maxPrice = most.amount;
      item.priceCurrency = most.currency;
      unknownCosts.push(...unknown);
      if (staysUnpriced) continue;
      costs.push(isKept ? estimate : most, ...(limit.insufficientBudget ? [] : extras));
    }

    const unknownParts = [...new Set(unknownCosts)];
    const isUnrated = (cost) => cost.amount > 0 && Number.isNaN(inBudgetCurrency(cost));
    const uncountable = [...new Set([...costs, ...replacedCosts].filter(isUnrated).map(({ currency }) => currency))];
    const isUnclear = unknownParts.length > 0 || uncountable.length > 0;
    // Nothing is left for a part that certainly costs something.
    if (key !== 'C' && (unknownParts.length > 0 || costs.some(isUnrated)) && knownSum(planned.flatMap(({ prices }) => prices)) >= budget.amount * (1 - 1e-9)) isAbove = true;
    if (key !== 'C' && items.length) verdicts[key] = isAbove ? 'above' : isUnclear ? 'unclear' : isLowered ? 'limited' : 'fits';

    delete option.totalEstimate;
    const sums = {};
    for (const { amount, currency } of costs) sums[currency] = (sums[currency] || 0) + amount;
    const sumText = [...Object.entries(sums).map(([currency, amount]) => priceText(Number(amount.toPrecision(12)), currency)), ...unknownParts].join(' + ');
    if (items.length > 1 && !sumText) {
      option.totalEstimatedCost = 'Free';
    } else if (isAbove) {
      option.totalEstimatedCost = 'Above your budget';
    } else if (items.length > 1) {
      option.totalEstimatedCost = `${costs.length ? 'up to ' : ''}${sumText}`;
    } else if (items.length) {
      option.totalEstimatedCost = items[0].estimatedCost;
    } else if (key !== 'C') {
      const total = readCostText(option.totalEstimatedCost);
      if (!total || !isWithin(total, budget)) option.totalEstimatedCost = '';
    }

    // Once a price or the list of items is changed, the prices in the texts are those of another plan.
    const isChanged = isLowered || removed.length > 0;
    const fits = (cost) => !isChanged && (key === 'C' || isWithin(cost, budget));
    reword(option, 'title', fits, `Option ${key}`);
    reword(option, 'why', fits);
    for (const item of items) {
      reword(item, 'title', fits, item.uniqueName || `${item.slot || 'Gear'} upgrade`);
      reword(item, 'why', fits);
    }
    if (key === 'C') {
      if (isChanged || !option.extraNeeded) option.extraNeeded = `Save up to ~${sumText || priceText(budgetCap.saveUpMax, budgetCap.saveUpCurrency)}`;
      continue;
    }
    delete option.extraNeeded;
    if (!budgetCap.insufficientBudget) {
      const notes = [
        isAbove && `This costs more than your budget (${budgetCap.label}).`,
        !isAbove && isLowered && `Prices were limited to your budget (${budgetCap.label}), so there may be nothing for sale at them.`,
        !isAbove && unknownParts.length > 0 && `The plan gives no price for "${unknownParts.join('", "')}", so check that it fits your budget (${budgetCap.label}).`,
        !isAbove && uncountable.length > 0 && `The exchange rate of ${uncountable.map((currency) => priceText('', currency).trim()).join(' and ')} is unknown right now, so the total cannot be compared with your budget (${budgetCap.label}).`,
      ].filter(Boolean);
      if (notes.length) option.why = [option.why, ...notes].filter(Boolean).join(' ');
    }
    isAnyLowered = isAnyLowered || isChanged || isAbove;
  }

  const fits = (cost) => !isAnyLowered && isWithin(cost, budget);
  reword(plan, 'summary', fits, `Upgrade plan for a budget of ${budgetCap.label}.`);
  const recommended = String(plan.recommendedOption || '').trim().toUpperCase();
  const canSaveUp = Boolean(plan.shoppingOptions?.C?.items?.length);
  if (budgetCap.insufficientBudget && recommended !== 'C') {
    plan.recommendedOption = canSaveUp ? 'C' : null;
    plan.noEligibleRecommendation = !canSaveUp;
    plan.recommendedReason = `Your budget (${budgetCap.label}) is worth less than 1 Exalted Orb. ${canSaveUp ? 'Use Option C to save up or enter' : 'Enter'} a higher budget.`;
  } else if (verdicts[recommended] === 'above') {
    const other = ['fits', 'limited', 'unclear'].flatMap((verdict) => Object.keys(verdicts).filter((key) => verdicts[key] === verdict))[0];
    plan.recommendedOption = other || (canSaveUp ? 'C' : null);
    plan.noEligibleRecommendation = !plan.recommendedOption;
    plan.recommendedReason = [
      `Option ${recommended} costs more than your budget (${budgetCap.label}).`,
      other && { fits: `Option ${other} fits your budget.`, limited: `The search of Option ${other} was limited to your budget.`, unclear: `Option ${other} may fit, but part of its cost is unknown.` }[verdicts[other]],
      !other && (canSaveUp ? 'Use Option C to save up or enter a higher budget.' : 'Enter a higher budget.'),
    ].filter(Boolean).join(' ');
  } else if (recommended !== 'C') {
    reword(plan, 'recommendedReason', fits, {
      fits: `This pick fits your budget (${budgetCap.label}).`,
      limited: `The AI expects a higher price for this pick, so its search was limited to your budget (${budgetCap.label}).`,
    }[verdicts[recommended]]);
    if (verdicts[recommended] === 'unclear') plan.recommendedReason = [plan.recommendedReason, 'Part of its cost is unknown, so check it before you buy.'].filter(Boolean).join(' ');
  }
  return limits;
}

const signed = (value) => `${value >= 0 ? '+' : ''}${value}`;
const clip = (value, max) => (String(value).length > max ? `${String(value).slice(0, max - 1)}…` : String(value));

/** One damage change of a PoB2 calculation. For some skills PoB2 has no DPS, only the damage of an average hit. */
function damageChangeText({ metricLabel, dpsMetricLabel, dpsDeltaPct, fromZero, before, after }) {
  const metric = (metricLabel || dpsMetricLabel) === 'Avg Hit' ? 'Average hit' : 'DPS';
  const values = Number.isFinite(before) && Number.isFinite(after) ? ` (${before}→${after})` : '';
  if (Number.isFinite(dpsDeltaPct)) return `${metric} ${signed(dpsDeltaPct)}%${values}`;
  return fromZero ? `${metric} from zero${values || ', so there is no percentage'}` : `${metric} change unknown`;
}

/** Everything a PoB2 calculation says about a change, with every warning: without them the numbers look better than they are. */
function simChangeText(sim) {
  const list = (value) => (Array.isArray(value) ? value.filter(Boolean) : []);
  const { manaDelta } = sim;
  const before = sim.before || {};
  const after = sim.after || {};
  const parts = [damageChangeText({ dpsMetricLabel: sim.dpsMetricLabel, dpsDeltaPct: sim.dpsDeltaPct, fromZero: sim.fromZero })];
  if (list(sim.perSkill).length) parts[0] += ` [${sim.perSkill.slice(0, 4).map((row) => `${row.skillName}: ${damageChangeText(row)}`).join(', ')}]`;
  if (Number.isFinite(sim.ehpDeltaPct)) parts.push(`EHP ${signed(sim.ehpDeltaPct)}%`);
  if (Number.isFinite(sim.lifeDelta)) parts.push(`Life ${signed(sim.lifeDelta)}`);
  if (sim.esDelta) parts.push(`ES ${signed(sim.esDelta)}`);
  const costs = manaDelta && typeof manaDelta === 'object' ? manaDelta : {};
  const manaRows = [
    ['Mana', before.mana, after.mana],
    ['Mana cost', before.manaCost ?? costs.costBefore, after.manaCost ?? costs.costAfter],
    ['Net mana per second', before.netManaRegen ?? costs.netBefore, after.netManaRegen ?? costs.netAfter],
  ].filter(([, from, to]) => Number.isFinite(from) && Number.isFinite(to) && from !== to);
  parts.push(...manaRows.map(([name, from, to]) => `${name} ${from}→${to}`));
  if (typeof manaDelta === 'number' && manaDelta && before.mana === undefined) parts.push(`Mana ${signed(manaDelta)}`);
  const warnings = list(sim.warnings);
  const isNew = (text) => !warnings.join().includes(text);
  const leftOut = [...list(sim.unapplied), ...list(sim.skippedItems).map((item) => item.slot || `Item ${item.index}`)].filter(isNew);
  const unread = list(sim.unrecognizedMods).filter(isNew);
  if (leftOut.length) warnings.push(`Not included in these numbers: ${leftOut.join('; ')}`);
  if (sim.offhandCleared && isNew('is taken off')) warnings.push('The offhand item was taken off, because this weapon needs both hands');
  if (unread.length) warnings.push(`PoB2 does not understand these modifiers, so they are not in the numbers: ${unread.join('; ')}`);
  return parts.join(', ') + (warnings.length ? ` [WARNINGS: ${warnings.join('; ')}]` : '');
}

/** What the player has to know about the listings of an item: which of the wanted modifiers they were not searched for with. */
function tradeCaveat(item) {
  const note = String(item.tradeSearchNote || '');
  const unfiltered = (Array.isArray(item.unresolvedTargetMods) ? item.unresolvedTargetMods : []).filter((mod) => !note.includes(mod));
  return [
    note,
    unfiltered.length && `The search did not filter by ${unfiltered.join('; ')}.`,
    !note && item.statlessFallback && 'The search did not filter by any modifier.',
    !note && item.relaxedSearch && 'The listings may have only some of the wanted modifiers.',
  ].filter(Boolean).join(' ');
}

// How many live listings per item the Coach sees, and how much of their modifiers. Only this gets shorter in a long plan.
const COACH_LISTING_DETAIL = [[4, 220], [3, 160], [2, 120], [1, 120], [1, 0], [0, 0]];
const COACH_PLAN_LENGTH = 9500;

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
  if (shopperPlan.recommendedReason) lines.push(`Recommended Reason: ${clip(shopperPlan.recommendedReason, 500)}`);
  if (shopperPlan.summary) lines.push(`Shopper Summary: ${clip(shopperPlan.summary, 320)}`);

  if (bundleSimB?.ok) {
    lines.push(`Option B Combined Bundle Sim (${(bundleSimB.slots || []).join(' + ')}): PoB2: ${simChangeText(bundleSimB)}`);
  }

  const costTag = (cost) => (cost ? ` (${/^\d/.test(cost) ? '~' : ''}${cost})` : '');
  const listingLine = (l, modsLength) => {
    const listingName = l.itemName || l.name || l.typeLine || 'Item';
    const buyTag = l.isInstantBuyout ? `Instant Buyout${l.goldFee ? ` (${l.goldFee}g)` : ''}` : 'Whisper-Only';
    const pfTag = l.priceFixRisk && typeof l.priceFixRisk.score === 'number'
      ? ` | Price-Fix Risk ${l.priceFixRisk.score}%${l.priceFixRisk.likelyFixed ? ' (AUTO-COLLAPSED)' : ''}`
      : '';
    const simTag = l.pobSim?.ok ? ` | PoB2: ${simChangeText(l.pobSim)}` : (l.pobSimError ? ` | PoB2 err: ${l.pobSimError}` : '');
    const combinedMods = [
      ...(Array.isArray(l.implicitMods) ? l.implicitMods : []),
      ...(Array.isArray(l.explicitMods) ? l.explicitMods : []),
      ...(Array.isArray(l.mods) ? l.mods : []),
    ].filter(Boolean);
    const modsBrief = modsLength && combinedMods.length ? ` | Mods: ${clip(combinedMods.join('; '), modsLength)}` : '';
    const idTag = l.id ? ` [id:${String(l.id).slice(0, 14)}]` : '';
    return `    * ${l.priceText || `${l.amount || l.priceAmount || '?'} ${l.currency || l.priceCurrency || ''}`} — ${listingName}${idTag} [${buyTag}${pfTag}${simTag}]${modsBrief}`;
  };
  const optionLines = ([maxListings, modsLength]) => ['A', 'B', 'C', 'D'].flatMap((k) => {
    const opt = shopperPlan.shoppingOptions[k];
    if (!opt || typeof opt !== 'object') return [];
    const out = [`Option ${k}${k === recKey ? ' [RECOMMENDED]' : ''}: ${clip(opt.title || opt.label || 'Upgrade Option', 160)}${costTag(opt.totalEstimatedCost || opt.totalEstimate)}`];
    if (opt.why) out.push(`  Why: ${clip(opt.why, 600)}`);
    if (Array.isArray(opt.removedItems) && opt.removedItems.length) out.push(`  Left out because an option holds at most ${MAX_ITEMS_PER_PLAN_OPTION} items: ${opt.removedItems.join('; ')}`);
    for (const it of (Array.isArray(opt.items) ? opt.items : [])) {
      const rawTargets = Array.isArray(it.targetMods) && it.targetMods.length ? it.targetMods : (Array.isArray(it.targetStats) ? it.targetStats : []);
      const targetMods = rawTargets.map((m) => (typeof m === 'string' ? m : `${m.text || m.mod || m.template || ''}${m.min ? ` (min ${m.min})` : ''}`)).filter(Boolean).map((m) => clip(m, 100)).join(', ');
      out.push(`  - [${it.slot || 'Slot'}] ${clip(it.title || it.itemName || 'Upgrade', 160)}${costTag(it.estimatedCost)}${targetMods ? ` | Target: ${targetMods}` : ''}`);
      const caveat = tradeCaveat(it);
      if (caveat) out.push(`    CHECK THE LISTINGS: ${clip(caveat, 500)}`);
      const listings = Array.isArray(it.liveListings) ? it.liveListings : [];
      out.push(...listings.slice(0, maxListings).map((l) => listingLine(l, modsLength)));
      if (listings.length > maxListings) out.push(`    (${listings.length - maxListings} more live listings are not shown here)`);
    }
    return out;
  });
  let text = '';
  for (const detail of COACH_LISTING_DETAIL) {
    text = [...lines, ...optionLines(detail)].join('\n');
    if (text.length <= COACH_PLAN_LENGTH) break;
  }
  return text;
}

// How much of each passive the Coach sees: stat lines of notables, then of small passives. Names are kept the longest.
const COACH_NODE_DETAIL = [[3, 3], [3, 1], [2, 0], [1, 0], [0, 0]];
const COACH_LOOKUP_LENGTH = 9000;

/** Joins what fits and says how much does not. */
function joinWithin(rows, separator, noun) {
  const shown = [];
  let length = 0;
  for (const row of rows) {
    length += row.length + separator.length;
    if (length > COACH_LOOKUP_LENGTH) break;
    shown.push(row);
  }
  return shown.join(separator) + (shown.length < rows.length ? `${separator}(+${rows.length - shown.length} more ${noun} not listed)` : '');
}

/** All allocated passives of a lookup. Small ones with the same name and stats share an entry. */
function formatAllocatedNodes(nodes) {
  const isMajor = (n) => /keystone|notable|ascendancy/i.test(n.type || '');
  const statsOf = (n, count) => (Array.isArray(n.stats) ? n.stats : []).slice(0, count).join('; ');
  let text = '';
  for (const [majorStats, smallStats] of COACH_NODE_DETAIL) {
    const small = new Map();
    for (const n of nodes.filter((node) => !isMajor(node))) {
      const key = [n.name, statsOf(n, smallStats)].filter(Boolean).join(': ');
      small.set(key, (small.get(key) || 0) + 1);
    }
    const rows = [
      ...nodes.filter(isMajor).map((n) => [`${n.name} (${n.type}, ALLOCATED)`, statsOf(n, majorStats)].filter(Boolean).join(': ')),
      ...[...small].map(([key, count]) => (count > 1 ? `${count}x ${key}` : key)),
    ];
    text = joinWithin(rows, ' | ', 'allocated passive entries');
    if (rows.join(' | ').length <= COACH_LOOKUP_LENGTH) break;
  }
  return text;
}

function measuredGemRequirements(gem, fallbackLevel) {
  if (!gem || typeof gem !== 'object') return '';
  const rows = new Map();
  const limits = [['reqStr','Str'],['reqDex','Dex'],['reqInt','Int']];
  const add = (row, level) => {
    if (!Number.isSafeInteger(level) || level<1 || level>40) return;
    const numbers = limits.flatMap(([key,label])=>Number.isSafeInteger(row?.[key]) && row[key]>=0 && row[key]<=10000
      ? [[row[key],label]] : []);
    const characterLevel=Number.isSafeInteger(row?.reqLevel) && row.reqLevel>0 && row.reqLevel<=1000 ? 'Lv'+row.reqLevel : '';
    const text=numbers.filter(([n])=>n>0).map(([n,label])=>n+' '+label).join(' / ');
    if (characterLevel || text) rows.set(level,'Lv'+level+' req '+[characterLevel,text].filter(Boolean).join(', '));
    else if (numbers.length===3) rows.set(level,'Lv'+level+' has no attribute minimum');
  };
  add(gem,gem.level ?? fallbackLevel);
  for (const row of (Array.isArray(gem.requirementsByLevel)?gem.requirementsByLevel:[]).slice(0,12)) add(row,row?.level);
  return [...rows].sort(([a],[b])=>a-b).slice(0,6).map(([,value])=>value).join(', ');
}

function formatSimulationResultsForCoach(simulationResults = [], {includeMeasuredRequirements=true, requirementsOnly=false, reviewedWeaponSet}={}) {
  if (!Array.isArray(simulationResults) || !simulationResults.length) return '';
  return simulationResults.map((s, idx) => {
    if (!s) return '';
    const label = s.label || s.slot || s.queryType || `Sim #${idx + 1}`;
    const requested = weaponSetNumber(s.requestedWeaponSet);
    const skillTags=s.kind==='query' && requested && Array.isArray(s.skills) ? s.skills.flatMap(row=>[row?.measuredWeaponSet,row?.weaponSet]) : [];
    const tags = [s.measuredWeaponSet,s.weaponSet,s.after?.weaponSet,s.stats?.weaponSet,s.stats?.measuredWeaponSet,...skillTags].filter(set=>set!=null).map(weaponSetNumber);
    const measured = tags[0];
    const setText = [1,2,3].includes(measured) ? ' (measured on Weapon Set '+measured+')' : '';
    if (['item','bundle','whatif'].includes(s.kind) || s.kind==='query' && ['stats','skills'].includes(s.queryType)) {
      const mismatch = s.weaponSetApplied===false || s.ok && (
        s.requestedWeaponSet!=null && (!requested || measured!==requested) ||
        tags.some(set=>set!==measured) || s.before?.weaponSet!=null && weaponSetNumber(s.before.weaponSet)!==measured);
      if (mismatch) {
        if (requirementsOnly) return '';
        return '- ['+(idx+1)+'] '+(s.kind==='whatif'?label:'Calculation')+': Failed (weapon set mismatch).';
      }
    }
    if (requirementsOnly) {
      const type=normalizeQueryType(s?.queryType);
      if (s?.ok!==true || s.kind!=='query') return '';
      if (type==='stats') {
        const st=s.stats || {};
        const immune=st.chaosImmune===true || st.chaosInoculation===true || s.chaosImmune===true || s.chaosInoculation===true;
        const finiteRows=(fields,separator)=>fields.flatMap(([key,label])=>
          Number.isFinite(st[key]) ? [label+separator+st[key]] : []);
        const attrs=finiteRows([['str','Str'],['dex','Dex'],['int','Int']],' ').join(' / ');
        const combat=finiteRows([
          ['combinedDps',s.primaryMetricLabel==='Avg Hit'?'Average hit':'DPS'],['dps','DPS'],['totalDps','Total DPS'],
          ['fullDps','Full DPS'],['totalDotDps','Damage over time'],['averageDamage','Average damage'],['averageHit','Average hit'],
          ['totalEhp','EHP'],['ehp','EHP'],['life','Life'],['energyShield','ES'],['mana','Mana'],['spirit','Spirit'],
          ['spiritUnreserved','Unreserved Spirit'],['ward','Ward'],['armour','Armour'],['evasion','Evasion'],
          ['blockChance','Block chance'],['deflectChance','Deflection chance'],['deflectEffect','Deflection effect'],
          ['critChance','Crit chance'],['critMulti','Crit multiplier'],['speed','Attacks or casts per second'],
          ['accuracy','Accuracy'],['hitChance','Hit chance'],['moveSpeedPct','Movement speed %'],
          ['fireRes','Fire resistance'],['coldRes','Cold resistance'],['lightningRes','Lightning resistance'],['chaosRes','Chaos resistance'],
          ['fireResMax','Fire resistance cap'],['coldResMax','Cold resistance cap'],
          ['lightningResMax','Lightning resistance cap'],['chaosResMax','Chaos resistance cap'],
          ['physMaxHit','Physical max hit'],['fireMaxHit','Fire max hit'],['coldMaxHit','Cold max hit'],
          ['lightningMaxHit','Lightning max hit'],...(!immune?[['chaosMaxHit','Chaos max hit']]:[]),
          ['manaCost','Mana cost'],['manaCostPerSec','Mana cost per second'],['manaRegen','Mana recovery'],
          ['manaLeech','Mana leech'],['netManaRegen','Net mana regeneration'],['lifeRegen','Life regeneration'],
          ['lifeLeech','Life leech'],['esRegen','ES regeneration'],['esLeech','ES leech'],['esRecharge','ES recharge'],
          ['esRechargeDelay','ES recharge delay'],['wardRegen','Ward regeneration'],['armourToEle','Armour applies to elemental'],
          ['evadeChance','Evade chance'],['projectileEvadeChance','Projectile evade chance'],
          ['stunThreshold','Stun threshold'],['ailmentThreshold','Ailment threshold'],
        ],'=');
        if (immune) combat.push('Immune to chaos damage');
        if (st.chaosInoculation===true || s.chaosInoculation===true) combat.push('Chaos Inoculation active');
        const set=[1,2,3].includes(measured)?' — Weapon Set '+measured:'';
        return attrs || combat.length ? '- PoB2 Full Stats Snapshot (measured)'+set+': '+[attrs,combat.join(' / ')].filter(Boolean).join(' | '):'';
      }
      const gems=type==='gems' ? (Array.isArray(s.results)?s.results:[]).slice(0,15) :
        type==='skills' ? (Array.isArray(s.skills)?s.skills:[]).slice(0,24).flatMap(group=>
          [group?.activeSkill,...(Array.isArray(group?.gems)?group.gems:[]).slice(0,8)]) : [];
      const rows=gems.flatMap(gem=>{
        const name=typeof gem?.name==='string'?gem.name.trim():'';
        if (!/^[\p{L}\p{N} .’'-]{1,90}$/u.test(name) || redactText(name)!==name) return [];
        const note=measuredGemRequirements(gem,type==='gems'?1:undefined);
        return note ? ['- '+name+': '+note] : [];
      });
      return [...new Set(rows)].slice(0,24).join('\n');
    }
    if (s?.kind==='synergy') return `- [${idx + 1}] Local synergy check: ${s.ok && s.stateRestored===true ? 'See verified evidence below if supplied.' : 'Did not finish; no results can be inferred.'}`;
    if (!s.ok) return `- [${idx + 1}] ${label}: Failed (${s.error || 'unknown error'})`;
    if (s.kind === 'history') {
      const hits = Array.isArray(s.matches) ? s.matches : [];
      if (!hits.length) return `- [${idx + 1}] History Search ("${s.query || ''}"): No matching archived messages found.`;
      return `- [${idx + 1}] History Search ("${s.query || ''}", ${hits.length} match${hits.length === 1 ? '' : 'es'}):\n` +
        hits.slice(0, 8).map((h) => `    * [${h.at ? String(h.at).slice(0, 16) : 'past'} ${h.role || 'chat'}] ${String(h.text || '').slice(0, 320)}`).join('\n');
    }
    if (s.kind === 'query') {
      const queryType = normalizeQueryType(s.queryType);
      const search = (rows) => `"${s.query || ''}"${s.matchCount > rows.length ? `, ${rows.length} of ${s.matchCount} matches` : ''}`;
      if (queryType === 'skills') {
        const rows = (Array.isArray(s.skills)?s.skills:[]).slice(0,100).flatMap((r) => {
          const declaredSet=r?.measuredWeaponSet ?? s.measuredWeaponSet;
          if (declaredSet!=null && (![1,2,3].includes(declaredSet) ||
              reviewedWeaponSet!=null && reviewedWeaponSet!==declaredSet)) return [];
          const evidence=coachSkillEvidence(r,reviewedWeaponSet ?? declaredSet ?? 1);
          if (!evidence) return [];
          const reqs = includeMeasuredRequirements && evidence.gems.slice(0,12).flatMap(gem=>{
            const text=measuredGemRequirements(gem);
            const name=String(gem?.name || '').trim().slice(0,90);
            return text && /^[\p{L}\p{N} .’'-]+$/u.test(name) ? [name+': '+text] : [];
          }).join('; ');
          const lv = Number.isFinite(Number(r.level)) && Number(r.level) > 0 ? `Lv${r.level}` : 'Lv?';
          const measured=evidence.measured && evidence.measured!==evidence.display?' (measured: '+evidence.measured+')':'';
          return [`#${r.socketGroupIndex} ${evidence.display}${measured} (${lv}): DPS=${r.dps}, Avg=${r.averageDamage}, Speed=${r.speed}/s, Mana=${r.manaCost}, Supports=[${evidence.supports.map(gem=>gem.name).join(', ')}]${reqs ? ' | Requirements: '+reqs : ''}`];
        });
        return `- [${idx + 1}] PoB2 Live Skills Breakdown:\n    * ${joinWithin(rows, '\n    * ', 'skill groups') || 'None'}`;
      }
      if (queryType === 'gems') {
        const rows = (s.results || []).slice(0, 15).map((g) => `${g.name} [${g.isSupport ? `Support${g.lineage ? ', Lineage' : (g.tier ? `, T${g.tier}` : '')}` : 'Active'}${g.reqLevel ? `, reqLv${g.reqLevel}` : ''}]${g.description ? ` — ${g.description.slice(0, 110)}` : ''}` + (includeMeasuredRequirements && measuredGemRequirements(g,1) ? ' | '+measuredGemRequirements(g,1) : ''));
        return `- [${idx + 1}] PoB2 Gems Query (${search(rows)}): ${rows.join(' | ') || 'No matches'}`;
      }
      if (s.queryType === 'nodes') {
        // What the character has is never cut to a search page. Passives it could take are.
        const found = Array.isArray(s.results) ? s.results : [];
        const allocated = found.filter((n) => n?.allocated === true);
        const others = found.filter((n) => n && n.allocated !== true).slice(0, Math.max(0, 15 - allocated.length));
        const rows = others.map((n) => `${n.name} (${n.type}${n.pathDist != null ? `, ${n.pathDist} pts away` : ''}): ${(n.stats || []).slice(0, 3).join('; ')}`);
        const parts = [allocated.length && `${allocated.length} allocated: ${formatAllocatedNodes(allocated)}`, ...rows].filter(Boolean);
        return `- [${idx + 1}] PoB2 Tree Nodes Query (${search([...allocated, ...others])}): ${parts.join(' | ') || 'No matches'}`;
      }
      if (s.queryType === 'uniques') {
        const rows = (s.results || []).slice(0, 8).map((u) => `${u.name} (${u.base || u.category}): ${String(u.summary || '').slice(0, 600)}`);
        return `- [${idx + 1}] PoB2 Uniques Query (${search(rows)}): ${rows.join(' | ') || 'No matches'}`;
      }
      if (queryType === 'stats') {
        const st = s.stats || {};
        const chaos = st.chaosImmune===true || st.chaosInoculation===true || s.chaosImmune===true || s.chaosInoculation===true
          ? ' | Immune to chaos damage' : Number.isFinite(st.chaosMaxHit) ? ' | Chaos max hit='+st.chaosMaxHit : '';
        const attrs = includeMeasuredRequirements ? [['str','Str'],['dex','Dex'],['int','Int']].flatMap(([field,label])=>
          Number.isFinite(st[field]) ? [label+' '+st[field]] : []).join(' / ') : '';
        return `- [${idx + 1}] PoB2 Full Stats Snapshot${setText}: ${st.primaryMetricLabel === 'Avg Hit' ? 'Average hit' : 'DPS'}=${st.combinedDps || 0}, EHP=${st.totalEhp || 0}, Life=${st.life || 0}, ES=${st.energyShield || 0}, Mana=${st.mana || 0}, Res F:${st.fireRes}/${st.fireResMax || 75} C:${st.coldRes}/${st.coldResMax || 75} L:${st.lightningRes}/${st.lightningResMax || 75} Ch:${st.chaosRes}/${st.chaosResMax || 75}, Crit=${st.critChance || 0}%/${st.critMulti || 100}%, Speed=${st.speed || 0}/s, Hit=${st.hitChance || 100}%, Deflect=${st.deflectChance || 0}%, SpiritUnres=${st.spiritUnreserved ?? 0}${chaos}${attrs ? ' | '+attrs : ''}`;
      }
    }
    const notesTxt = Array.isArray(s.notes) && s.notes.length ? ` [${s.notes.join('; ')}]` : '';
    const codeTxt = s.hasShareCode || s.pobShareCode ? ' (PoB2 share code ready!)' : '';
    return `- [${idx + 1}] ${label}${setText}${notesTxt}: ${simChangeText(s)}${codeTxt}`;
  }).filter(Boolean).join('\n');
}

function normalizeCoachAppFeedback(rawFeedback, rawSideThought, build = null, extraPiiNames = []) {
  const src = (rawFeedback && typeof rawFeedback === 'object' && rawFeedback.title)
    ? rawFeedback
    : (rawSideThought && typeof rawSideThought === 'object' && rawSideThought.title ? rawSideThought : null);
  if (!src) return null;
  const validAreas = new Set(['shopper', 'pob-lab', 'build-coach', 'trade', 'guide', 'overlay', 'other']);
  const validKinds = new Set(['bug', 'suggestion']);
  const validSevs = new Set(['low', 'medium', 'high']);
  const names = [build?.characterName, build?.explicitXmlCharacterName, ...(Array.isArray(extraPiiNames) ? extraPiiNames : [])];
  // Redact before cutting to length: a name or key cut in half by the limit would no longer be recognised.
  const cleanText = (value, maxLength) => redactText(String(value || '').trim(), { names, style: 'feedback' }).slice(0, maxLength);
  const title = cleanText(src.title, 140);
  if (!title) return null;
  const kind = validKinds.has(String(src.kind || '').toLowerCase()) ? String(src.kind).toLowerCase() : 'suggestion';
  const area = validAreas.has(String(src.area || '').toLowerCase()) ? String(src.area).toLowerCase() : 'shopper';
  const severity = validSevs.has(String(src.severity || '').toLowerCase()) ? String(src.severity).toLowerCase() : (kind === 'bug' ? 'medium' : 'low');
  const detail = cleanText(src.detail || src.description, 700);
  const evidence = cleanText(src.evidence, 500);
  return { kind, area, severity, title, detail, evidence };
}

function normalizeSkillName(value) {
  return String(value || '').normalize('NFKC').trim().toLowerCase();
}

function normalizeRecommendedMainSkills(rawList, build = null, currentSelectedLabels = []) {
  if (!Array.isArray(rawList) || !rawList.length || !build || !Array.isArray(build.skills)) return null;
  const enabledGroups = build.skills
    .map((sk, idx) => ({
      // PoB2 also numbers groups without a gem, which are not in this list.
      socketGroupIndex: Number(sk?.index || sk?.socketGroupIndex || idx + 1),
      name: String(sk?.activeSkill?.name || '').trim(),
      labels: [sk?.activeSkill?.name, sk?.displayLabel, sk?.label].filter(Boolean).map(normalizeSkillName),
      enabled: sk?.enabled !== false && sk?.activeSkill?.enabled !== false && !sk?.pendingNoteOnly,
    }))
    .filter((g) => g.enabled && g.name);
  if (!enabledGroups.length) return null;

  const matchedNames = [];
  const matchedIndices = [];
  const seenIdx = new Set();
  for (const raw of rawList.slice(0, 4)) {
    const q = normalizeSkillName(raw);
    if (!q) continue;
    const hit = enabledGroups.find(g => normalizeSkillName(g.name) === q)
      || enabledGroups.find(g => g.labels.includes(q));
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
  activeRuneItem, hasBondedRunes, coachWeaponSet, coachActiveWeaponSet, preferredWeaponSkillGroup,
  POB_PARSER_VERSION,
  inferFlaskType,
  coachLabAttributes,
  UNCOUNTED_PASSIVE_NODES,
  isPob2BuildXml,
  hashCharacterName,
  isUnnamedCharacterLabel,
  unnamedCharacterLabel,
  CANONICAL_ACT_RESISTANCE_LEVEL_THRESHOLDS,
  FOCUS_LABELS,
  BUDGET_TIERS,
  PERMANENT_SWAPPABLE_BUFFS,
  EXPEDITION_SPECIAL_RUNES,
  REMOVED_EA_BUFF_NOTE,
  looksLikePobCode,
  resolvePobInputToXml,
  parsePobXml, savedMainActiveSkillName,
  extractPobConfigResistancePenalty,
  extractPobQuestRewards,
  detectEquippedWeaponProfile,
  weaponClassOf,
  hasThirdWeaponSet,
  filterExpeditionRunesForBuild,
  getEffectiveActResistances,
  analyzeBuild,
  summarizeBuildForAi,
  coachSkillSelection,
  coachDefaultSkill,
  formatShopperPlanForCoach,
  formatSimulationResultsForCoach,
  normalizeCoachAppFeedback,
  normalizeRecommendedMainSkills,
  POE2_FALLBACK_STAT_IDS,
  normalizeUniqueName,
  missingUniqueVariants,
  priceText,
  fitPlanToBudget,
  UNCLEAR_COST_RE,
  MAX_ITEMS_PER_PLAN_OPTION,
  isUniqueItemCard,
  isChaosInoculationBuild,
  buildRestrictions,
  adviceSkillGroup,
  isLifeCentricTradeStat,
  resolveTradeStatusOption,
  cleanAllocationText, namedAllocation, resolveTradeStatFilter,
  inferDesiredStatScope,
  pickStatCandidate,
  buildUpgradeTradeQuery,
  encodeTradeStateToken,
  buildTradeSearchUrl,
  tradeCurrencyId,
  exaltedRateFromMap,
  parseBudgetToTradeCap,
  normalizeShoppingItemPrice,
  parseTargetBuildInput,
  diffCurrentVsTargetBuild,
};

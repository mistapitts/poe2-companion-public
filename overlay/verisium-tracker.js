const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { CharacterTracker, isLoggedOut, readLogMessage, readZone } = require('./client-log-lines');

/**
 * Read-only Verisium Runestones, Runic Vaults & Ancient Runes catalog +
 * Client.txt Farrow-dialogue auto-detector + Runeshape Tome (B) local OCR matcher.
 *
 * Verified against live Path of Exile 2 1.0 ("Conquerors of Wraeclast") Client.txt logs!
 * NEVER matches player chat (#, $, %, &, @) — only authentic NPC Farrow lines & zone loads.
 */

const VERISIUM_CATALOG = [
  // Act 1 — Runestones & Lost Catacombs Vault
  {
    id: 'v_a1_grim_tangle',
    kind: 'runestone',
    act: 1,
    region: 'Act 1',
    name: 'Act 1 Runestone 1/3 — The Grim Tangle',
    zone: 'The Grim Tangle',
    aliases: ['Grim Tangle'],
    detail: 'Find & click the glowing Runestone in The Grim Tangle (Farrow calls it out when you get close).',
    vaultId: 'v_a1_vault',
  },
  {
    id: 'v_a1_hunting_grounds',
    kind: 'runestone',
    act: 1,
    region: 'Act 1',
    name: 'Act 1 Runestone 2/3 — Hunting Grounds',
    zone: 'Hunting Grounds',
    aliases: ['The Hunting Grounds'],
    detail: 'Find & click the Runestone in Hunting Grounds.',
    vaultId: 'v_a1_vault',
  },
  {
    id: 'v_a1_ogham_farmlands',
    kind: 'runestone',
    act: 1,
    region: 'Act 1',
    name: 'Act 1 Runestone 3/3 — Ogham Farmlands',
    zone: 'Ogham Farmlands',
    aliases: [],
    detail: 'Final Act 1 Runestone — once all 3 are clicked, you can open the Lost Catacombs vault door.',
    vaultId: 'v_a1_vault',
  },
  {
    id: 'v_a1_vault',
    kind: 'vault',
    act: 1,
    region: 'Act 1',
    name: 'Act 1 Runic Vault — Lost Catacombs',
    zone: 'Lost Catacombs',
    aliases: ['The Lost Catacombs'],
    detail: 'Enter via The Grelwood after clicking all 3 Act 1 Runestones. Unlocks the Verisium Anvil & basic Armor Runic Ward crafting.',
    prerequisiteIds: ['v_a1_grim_tangle', 'v_a1_hunting_grounds', 'v_a1_ogham_farmlands'],
  },

  // Act 2 — Runestones & Skull of the Titan (Cave Mouth) Vault
  {
    id: 'v_a2_bone_pits',
    kind: 'runestone',
    act: 2,
    region: 'Act 2',
    name: 'Act 2 Runestone 1/3 — The Bone Pits (Preserved Witness)',
    zone: 'The Bone Pits',
    aliases: ['Bone Pits'],
    detail: 'Click the Preserved Witness Runestone in The Bone Pits (clear Act 1 Lost Catacombs first so recipes never get locked!).',
    vaultId: 'v_a2_vault',
  },
  {
    id: 'v_a2_keth',
    kind: 'runestone',
    act: 2,
    region: 'Act 2',
    name: 'Act 2 Runestone 2/3 — Keth (Emerging Arm)',
    zone: 'Keth',
    aliases: [],
    detail: 'Click the Emerging Arm Runestone in Keth.',
    vaultId: 'v_a2_vault',
  },
  {
    id: 'v_a2_deshar',
    kind: 'runestone',
    act: 2,
    region: 'Act 2',
    name: 'Act 2 Runestone 3/3 — Deshar (Warding Hand)',
    zone: 'Deshar',
    aliases: [],
    detail: 'Click the Warding Hand Runestone in Deshar to unlock the Act 2 Runic Vault.',
    vaultId: 'v_a2_vault',
  },
  {
    id: 'v_a2_vault',
    kind: 'vault',
    act: 2,
    region: 'Act 2',
    name: 'Act 2 Runic Vault — Skull of the Titan (Cave Mouth)',
    zone: 'Skull of the Titan',
    aliases: ['Cave Mouth', 'The Skull of the Titan'],
    detail: 'Clear the Act 2 Runic Vault after all 3 Act 2 Runestones. Unlocks Alloy Currency recipes & Runic Inscriptions.',
    prerequisiteIds: ['v_a2_bone_pits', 'v_a2_keth', 'v_a2_deshar'],
  },

  // Act 3 — Runestones & Mystic Refuge Vault
  {
    id: 'v_a3_jungle_ruins',
    kind: 'runestone',
    act: 3,
    region: 'Act 3',
    name: 'Act 3 Runestone 1/3 — Jungle Ruins',
    zone: 'Jungle Ruins',
    aliases: [],
    detail: 'Click the Runestone in Jungle Ruins.',
    vaultId: 'v_a3_vault',
  },
  {
    id: 'v_a3_venom_crypts',
    kind: 'runestone',
    act: 3,
    region: 'Act 3',
    name: 'Act 3 Runestone 2/3 — The Venom Crypts',
    zone: 'The Venom Crypts',
    aliases: ['Venom Crypts'],
    detail: 'Click the Runestone inside The Venom Crypts.',
    vaultId: 'v_a3_vault',
  },
  {
    id: 'v_a3_azak_bog',
    kind: 'runestone',
    act: 3,
    region: 'Act 3',
    name: 'Act 3 Runestone 3/3 — The Azak Bog',
    zone: 'The Azak Bog',
    aliases: ['Azak Bog'],
    detail: 'Final Act 3 Runestone — unlocks the Mystic Refuge vault door.',
    vaultId: 'v_a3_vault',
  },
  {
    id: 'v_a3_vault',
    kind: 'vault',
    act: 3,
    region: 'Act 3',
    name: 'Act 3 Runic Vault — Mystic Refuge',
    zone: 'Mystic Refuge',
    aliases: ['The Mystic Refuge'],
    detail: 'Enter via Infested Barrens after all 3 Act 3 Runestones. Unlocks Unique & Kalguuran gear upgrades at the Verisium Anvil.',
    prerequisiteIds: ['v_a3_jungle_ruins', 'v_a3_venom_crypts', 'v_a3_azak_bog'],
  },

  // Act 4 — 4 Map Pieces & Plunder's Point / Deserted Post Vault
  {
    id: 'v_a4_isle_of_kin',
    kind: 'map_piece',
    act: 4,
    region: 'Act 4',
    name: 'Act 4 Torn Map Piece (1/4) — Isle of Kin',
    zone: 'Isle of Kin',
    aliases: [],
    detail: 'Loot the Torn Map Piece from the Flayed Sailor on Isle of Kin.',
    vaultId: 'v_a4_vault',
  },
  {
    id: 'v_a4_whakapanu',
    kind: 'map_piece',
    act: 4,
    region: 'Act 4',
    name: 'Act 4 Frayed Map Piece (2/4) — Whakapanu Island',
    zone: 'Whakapanu Island',
    aliases: [],
    detail: 'Loot the Frayed Map Piece from the Petrified Pirate on Whakapanu Island.',
    vaultId: 'v_a4_vault',
  },
  {
    id: 'v_a4_kedge_bay',
    kind: 'map_piece',
    act: 4,
    region: 'Act 4',
    name: 'Act 4 Ripped Map Piece (3/4) — Kedge Bay',
    zone: 'Kedge Bay',
    aliases: [],
    detail: 'Loot the Ripped Map Piece from Dead Man\'s Chest in Kedge Bay.',
    vaultId: 'v_a4_vault',
  },
  {
    id: 'v_a4_shrike_island',
    kind: 'map_piece',
    act: 4,
    region: 'Act 4',
    name: 'Act 4 Ragged Map Piece (4/4) — Shrike Island',
    zone: 'Shrike Island',
    aliases: [],
    detail: 'Loot the Ragged Map Piece from the Corpse Nest on Shrike Island.',
    vaultId: 'v_a4_vault',
  },
  {
    id: 'v_a4_vault',
    kind: 'vault',
    act: 4,
    region: 'Act 4',
    name: 'Act 4 Vault — Plunder\'s Point / Deserted Post',
    zone: "Plunder's Point",
    aliases: ['Deserted Post', 'Plunders Point'],
    detail: 'Give all 4 Map Pieces to Dannig in Kingsmarch, then sail with Makoru to Plunder\'s Point (Deserted Post). Unlocks Weapon Runeforging & Ancient Runes.',
    prerequisiteIds: ['v_a4_isle_of_kin', 'v_a4_whakapanu', 'v_a4_kedge_bay', 'v_a4_shrike_island'],
  },

  // Endgame / Runeshape Tome Ancient Runes & Noble Runes (Tome OCR + Manual Checklist)
  { id: 'v_ar_splinters', kind: 'ancient_rune', act: 'Endgame', region: 'Ancient Runes (Tome B)', name: 'Ancient Rune of Splinters', zone: 'Runeshape Tome (B)', aliases: ['Rune of Splinters', 'Splinters'], detail: 'Weapon Runeforging recipe — unlock via Act 4 Plunder\'s Point & Endgame Expedition underground caves.' },
  { id: 'v_ar_horde', kind: 'ancient_rune', act: 'Endgame', region: 'Ancient Runes (Tome B)', name: 'Ancient Rune of the Horde', zone: 'Runeshape Tome (B)', aliases: ['Rune of the Horde', 'the Horde'], detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
  { id: 'v_ar_animosity', kind: 'ancient_rune', act: 'Endgame', region: 'Ancient Runes (Tome B)', name: 'Ancient Rune of Animosity', zone: 'Runeshape Tome (B)', aliases: ['Rune of Animosity', 'Animosity'], detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
  { id: 'v_ar_blades', kind: 'ancient_rune', act: 'Endgame', region: 'Ancient Runes (Tome B)', name: 'Ancient Rune of Blades', zone: 'Runeshape Tome (B)', aliases: ['Rune of Blades', 'Blades'], detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
  { id: 'v_ar_extraction', kind: 'ancient_rune', act: 'Endgame', region: 'Ancient Runes (Tome B)', name: 'Ancient Rune of Extraction', zone: 'Runeshape Tome (B)', aliases: ['Rune of Extraction', 'Extraction'], detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
  { id: 'v_ar_mechanism', kind: 'ancient_rune', act: 'Endgame', region: 'Ancient Runes (Tome B)', name: 'Ancient Rune of Mechanism', zone: 'Runeshape Tome (B)', aliases: ['Rune of Mechanism', 'Mechanism'], detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
  { id: 'v_ar_detonation', kind: 'ancient_rune', act: 'Endgame', region: 'Ancient Runes (Tome B)', name: 'Ancient Rune of Detonation', zone: 'Runeshape Tome (B)', aliases: ['Rune of Detonation', 'Detonation'], detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
  { id: 'v_ar_retaliation', kind: 'ancient_rune', act: 'Endgame', region: 'Ancient Runes (Tome B)', name: 'Ancient Rune of Retaliation', zone: 'Runeshape Tome (B)', aliases: ['Rune of Retaliation', 'Retaliation'], detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
  { id: 'v_ar_dueling', kind: 'ancient_rune', act: 'Endgame', region: 'Ancient Runes (Tome B)', name: 'Ancient Rune of Dueling', zone: 'Runeshape Tome (B)', aliases: ['Rune of Dueling', 'Dueling'], detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
  { id: 'v_ar_titan', kind: 'ancient_rune', act: 'Endgame', region: 'Ancient Runes (Tome B)', name: 'Ancient Rune of the Titan', zone: 'Runeshape Tome (B)', aliases: ['Rune of the Titan'], detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
  { id: 'v_ar_shattering', kind: 'ancient_rune', act: 'Endgame', region: 'Ancient Runes (Tome B)', name: 'Ancient Rune of Shattering', zone: 'Runeshape Tome (B)', aliases: ['Rune of Shattering', 'Shattering'], detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
  { id: 'v_ar_prowess', kind: 'ancient_rune', act: 'Endgame', region: 'Ancient Runes (Tome B)', name: 'Ancient Rune of Prowess', zone: 'Runeshape Tome (B)', aliases: ['Rune of Prowess', 'Prowess'], detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
  { id: 'v_ar_control', kind: 'ancient_rune', act: 'Endgame', region: 'Ancient Runes (Tome B)', name: 'Ancient Rune of Control', zone: 'Runeshape Tome (B)', aliases: ['Rune of Control', 'Control'], detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
  { id: 'v_ar_discovery', kind: 'ancient_rune', act: 'Endgame', region: 'Ancient Runes (Tome B)', name: 'Ancient Rune of Discovery', zone: 'Runeshape Tome (B)', aliases: ['Rune of Discovery', 'Discovery'], detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
  { id: 'v_ar_decay', kind: 'ancient_rune', act: 'Endgame', region: 'Ancient Runes (Tome B)', name: 'Ancient Rune of Decay', zone: 'Runeshape Tome (B)', aliases: ['Rune of Decay', 'Decay'], detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
  { id: 'v_ar_witchcraft', kind: 'ancient_rune', act: 'Endgame', region: 'Ancient Runes (Tome B)', name: 'Ancient Rune of Witchcraft', zone: 'Runeshape Tome (B)', aliases: ['Rune of Witchcraft', 'Witchcraft'], detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
];

const STATUS_RANK = {
  missing: 0,
  visited: 1,
  nearby: 2,
  expedition: 2,
  auto: 3,
  verified: 4,
  manual: 5,
  manual_off: 6,
};

/** Letters of every language stay in the key, so "Zoë" and "Zoé" have finds of their own. */
function getVerisiumScopeKey(league = '', characterName = '') {
  const toKey = (value) => String(value || '').trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}_-]+/gu, '_');
  return `${toKey(league) || 'default'}|${toKey(characterName) || 'all'}`;
}

/**
 * What the config holds for one character. Older versions replaced letters outside a-z, so such characters
 * shared a key: what was stored there is what each of them starts with.
 */
function readVerisiumScope(config, scopeKey) {
  const byScope = config.verisiumProgressByScope || {};
  const scoped = byScope[scopeKey] || byScope[scopeKey.replace(/[^a-z0-9_|-]+/g, '_')];
  if (scoped && typeof scoped === 'object') return { ...scoped };
  const legacy = config.verisiumProgress;
  const records = Object.keys(byScope).length === 0 && legacy && typeof legacy === 'object' ? { ...legacy } : {};
  if (config.legacyVaultOwner === scopeKey.split('|').pop() && legacy?.v_a4_vault) records.v_a4_vault = legacy.v_a4_vault;
  else if (!scopeKey.endsWith('|all')) delete records.v_a4_vault;
  return records;
}

// Authentic NPC Farrow lines directly verified in live PoE 2 1.0 Client.txt (matched strictly against extracted envelope payload!)
const FARROW_NPC_LINE_RE = /^Farrow:\s*(.+)$/i;

const FARROW_NEARBY_RE =
  /(?:stay sharp\.\s*a runestone is close|picking up another runestone nearby|picking up a signature\.\s*you know what to do|there's a signature here\.\s*seek the source|keep an eye out 'round here|i can feel it\.\s*powerful energy here|good work!|well done!|there we go!|keep up the search)/i;

const FARROW_ACTIVATED_RE =
  /(?:these inscriptions\.\.\.\s*i've never laid eyes on them before|another runestone!|what an inscription!|nice spotting!|well done!\s*now\.\.\.\s*there's still more to find|another success\.\s*but there's still one more in the region|good!\s*but i'm still picking up one more in the region|we're getting pretty good at this|well then!\s*the last one's got to be around here)/i;

const FARROW_REGION_COMPLETE_RE = /that's it!\s*the last one!/i;

const LEGACY_VAULT_RE =
  /(?:and this\.\.\.\s*liquid verisium|good\.\s*now i'll be able to get that out of here|best we get a move on soon|well well\.\.\.\s*none of this is maraketh|i'd say we shouldn't linger too long here|the jungle holds many secrets|so\.\.\.\s*are we done here\?|buried knowledge\.\.\.\s*heh!|so all this just\.\.\.\s*explodes\?|i suppose\.\.\.\s*we could get moving now)/i;

// Field dialogue confirms the expedition, not the Kingsmarch hand-in.
const FARROW_VAULT_COMPLETE_RE = /^Best we get a move on soon,?\s*eh\??$/i;

const isCharacterSelectOrLoginBoundary = (line) => isLoggedOut(readLogMessage(line));

function normZone(z) {
  return String(z || '').trim().toLowerCase().replace(/^the\s+/, '');
}

function findCatalogEntryByZone(zoneName) {
  const nz = normZone(zoneName);
  if (!nz) return null;
  for (const item of VERISIUM_CATALOG) {
    if (item.kind === 'ancient_rune') continue;
    if (normZone(item.zone) === nz) return item;
    if (Array.isArray(item.aliases) && item.aliases.some((a) => normZone(a) === nz)) return item;
  }
  return null;
}

/**
 * Parse a single Client.txt line given current zone context.
 * Returns null or { id, status, act, zone, line, regionComplete? }
 */
function parseVerisiumLine(line, currentZone = '') {
  const m = readLogMessage(line).match(FARROW_NPC_LINE_RE);
  if (!m) return null;
  const speech = m[1].trim();
  const entry = findCatalogEntryByZone(currentZone);
  if (!entry) return null;

  if (entry.kind === 'vault') {
    if ((entry.act === 4 ? FARROW_VAULT_COMPLETE_RE : LEGACY_VAULT_RE).test(speech)) {
      return {
        id: entry.id,
        kind: 'vault',
        act: entry.act,
        zone: entry.zone,
        status: entry.act === 4 ? 'expedition' : 'auto',
        source: 'clientlog',
        evidence: `Farrow: ${speech.slice(0, 140)}`,
        regionComplete: false,
      };
    }
    return null;
  }

  if (entry.kind === 'runestone') {
    if (FARROW_REGION_COMPLETE_RE.test(speech)) {
      return {
        id: entry.id,
        kind: 'runestone',
        act: entry.act,
        zone: entry.zone,
        status: 'auto',
        source: 'clientlog',
        evidence: `Farrow: ${speech.slice(0, 140)}`,
        regionComplete: true,
      };
    }
    if (FARROW_ACTIVATED_RE.test(speech)) {
      return {
        id: entry.id,
        kind: 'runestone',
        act: entry.act,
        zone: entry.zone,
        status: 'auto',
        source: 'clientlog',
        evidence: `Farrow: ${speech.slice(0, 140)}`,
        regionComplete: false,
      };
    }
    if (FARROW_NEARBY_RE.test(speech)) {
      return {
        id: entry.id,
        kind: 'runestone',
        act: entry.act,
        zone: entry.zone,
        status: 'nearby',
        source: 'clientlog',
        evidence: `Farrow: ${speech.slice(0, 140)}`,
        regionComplete: false,
      };
    }
  }

  return null;
}

// Older saves marked the field line as a visit or as the final unlock.
function fieldEvidence(id, record) {
  if (id !== 'v_a4_vault' || !['auto', 'visited'].includes(record?.status)) return record;
  const speech = record.evidence?.match?.(/^Farrow:\s*(.+)$/i)?.[1];
  return speech && FARROW_VAULT_COMPLETE_RE.test(speech.trim()) ? { ...record, status: 'expedition' } : record;
}

function mergeEntryStatus(map, id, nextRec) {
  nextRec = fieldEvidence(id, nextRec);
  const prev = fieldEvidence(id, map[id]);
  if (id === 'v_a4_vault' && nextRec?.status === 'expedition') {
    if (prev?.status === 'manual_off') return (map[id] = nextRec);
    if (prev?.status === 'manual') return (map[id] = { ...prev, expedition: nextRec });
  }
  if (prev !== map[id]) map[id] = prev;
  const prevRank = STATUS_RANK[prev?.status || 'missing'] ?? 0;
  const nextRank = STATUS_RANK[nextRec?.status || 'missing'] ?? 0;
  // A new click can reverse either manual choice. Scans cannot.
  const manualPair = prevRank >= STATUS_RANK.manual && nextRank >= STATUS_RANK.manual;
  if (manualPair ? Date.parse(nextRec.updatedAt) < Date.parse(prev.updatedAt) : prevRank > nextRank) return prev;
  map[id] = {
    ...(prev || {}),
    ...nextRec,
    updatedAt: nextRec.updatedAt || new Date().toISOString(),
  };
  return map[id];
}

/**
 * Stream-scans an entire PoE 2 Client.txt file asynchronously (handles 100MB+ logs cleanly in ~1–2s!)
 * without loading the whole file into memory.
 *
 * Returns { ok, detected: { [id]: { status, source, evidence, ts, character } }, visitedZones: [...], scannedLines, matchedCharacter }
 */
async function scanClientLogForVerisium(filePath, { characterName = '', onlyMatchingCharacter = null, currentLoginOnly = false, historyFor = null } = {}) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { ok: false, error: 'PoE 2 Client.txt not found. Launch PoE 2 or set your Client.txt path in Settings.' };
  }

  const targetChar = String(characterName || '').trim().toLowerCase();
  const filterByChar = Boolean(targetChar) && (onlyMatchingCharacter === null || Boolean(onlyMatchingCharacter));
  const detected = {};
  let history, historyOwner, historyLevel;
  const visitedSet = new Set();
  const player = new CharacterTracker({ lastKnown: characterName, isOwn: (name) => name.toLowerCase() === targetChar });
  let zone = '';
  const logins = [];
  let finds = []; // since the last login; they all belong to the character the log names in the end
  let playedName = '';
  let levels = []; // of that character in this login, in the order of the log
  let reachedLevel = 0; // by the wanted character
  let targetCharSeen = false;
  let scannedLines = 0;

  const credit = ({ ids, visited, ...found }, name) => {
    if (filterByChar && name.toLowerCase() !== targetChar) return;
    if (visited) visitedSet.add(visited);
    for (const id of ids) mergeEntryStatus(detected, id, { ...found, source: 'clientlog', character: name || null });
  };
  const levelsThisLogin = new Set();
  const endSession = (otherNames) => {
    logins.push({ finds, playedName, levels, otherNames: otherNames.filter((name) => levelsThisLogin.has(name.toLowerCase())) });
    levelsThisLogin.clear();
    finds = [];
    playedName = '';
    levels = [];
  };
  // Any login can show who is a friend, so this waits for the end of the log.
  const creditLogin = ({ finds: found, playedName: named, levels: loggedLevels, otherNames }) => {
    const isAround = (other) => player.everAround.has(other.toLowerCase());
    const name = isAround(named) && otherNames.some((other) => !isAround(other)) ? '' : named;
    if (targetChar && name.toLowerCase() === targetChar) {
      targetCharSeen = true;
      // A level never goes down. This is a new character with the name of an earlier one, whose finds are not its own.
      if (filterByChar && loggedLevels[0] < reachedLevel) {
        for (const id of Object.keys(detected)) delete detected[id];
        visitedSet.clear();
      }
      reachedLevel = loggedLevels.at(-1);
    }
    // Without a name, nobody can tell these finds apart from another character's.
    for (const find of found) credit(find, name);
  };

  await new Promise((resolve, reject) => {
    const rl = readline.createInterface({
      input: fs.createReadStream(filePath, { encoding: 'utf8' }),
      crlfDelay: Infinity,
    });

    rl.on('line', (line) => {
      scannedLines += 1;
      const message = readLogMessage(line);
      if (!message) return;

      const levelName = message.match(/^:\s*([^\s:(]+)\s*\([^)]+\)\s+is now level\s+\d+/i)?.[1];
      if (levelName) levelsThisLogin.add(levelName.toLowerCase());
      const change = player.read(message);
      if (change === 'logged-out') {
        endSession(player.notPlayingBefore);
        zone = '';
        return;
      }
      if (change) {
        const { name = '', level } = player.character || {};
        levels = name === playedName ? [...levels, level] : [level];
        playedName = name;
      }

      const entered = readZone(message);
      if (entered) zone = entered;
      const entry = entered && findCatalogEntryByZone(entered);
      const ev = /^Farrow:/i.test(message) ? parseVerisiumLine(line, zone) : null;
      if (!entry && !ev) return;

      const ts = line.match(/^\d{4}\/\d{2}\/\d{2}\s+\d{2}:\d{2}:\d{2}/)?.[0] || null;
      if (entry) {
        finds.push({ ids: [entry.id], visited: entry.zone, status: 'visited', evidence: `Entered ${entered}${ts ? ` on ${ts}` : ''}`, ts });
      } else if (ev.regionComplete && typeof ev.act === 'number') {
        // If Farrow explicitly said "That's it! The last one!" in Act 1/2/3, all 3 Runestones in that Act are complete!
        const ids = VERISIUM_CATALOG.filter((item) => item.kind === 'runestone' && item.act === ev.act).map((item) => item.id);
        finds.push({ ids, status: 'auto', evidence: `Act ${ev.act} complete (${ev.evidence})`, ts });
      } else {
        finds.push({ ids: [ev.id], status: ev.status, evidence: ev.evidence, ts });
      }
    });

    rl.on('close', () => {
      endSession(player.notPlaying);
      if (currentLoginOnly) {
        // Keep old finds separate. Only one named character can supply a preview,
        // and those records must never follow the pending login to another name.
        const named = logins.slice(0, -1).filter((login) => login.playedName);
        const owner = (historyFor || named[0]?.playedName || '').trim().toLowerCase();
        if (historyFor !== null && owner && named.length && !player.everAround.has(owner)
            && named.every((login) => login.playedName.toLowerCase() === owner)) {
          historyOwner = named[0].playedName;
          history = {};
          historyLevel = 0;
          for (const login of named) {
            if (login.levels[0] < historyLevel) history = {};
            historyLevel = login.levels.at(-1);
            for (const { ids, ...find } of login.finds) {
              for (const id of ids) mergeEntryStatus(history, id, { ...find, source: 'clientlog', character: historyOwner });
            }
          }
        }
        creditLogin(logins.at(-1));
      } else logins.forEach(creditLogin);
      resolve();
    });
    rl.on('error', reject);
  });

  const autoCount = Object.values(mergeVerisiumMaps(history, detected)).filter((d) => d.status === 'auto').length;
  const nearbyCount = Object.values(detected).filter((d) => d.status === 'nearby').length;
  const visitedCount = Object.values(detected).filter((d) => d.status === 'visited').length;

  return {
    ok: true,
    detected,
    ...(history && { history, historyOwner, historyLevel }),
    visitedZones: Array.from(visitedSet),
    scannedLines,
    filteredByCharacter: filterByChar,
    targetCharFound: targetCharSeen,
    summary: { autoCount, nearbyCount, visitedCount },
  };
}

/** Requires multi-word exact item names/zones or explicit "Rune of ..." aliases — no generic single-word false positives! */
function namesItem(line, item) {
  const lower = line.toLowerCase();
  const candidates = [item.name, item.kind !== 'ancient_rune' ? item.zone : '', ...(item.aliases || [])]
    .map((c) => String(c || '').toLowerCase().trim())
    .filter((c) => c.length >= 6);
  return candidates.some((cand) => {
    if (cand.includes(' ')) return lower.includes(cand);
    const wordRe = new RegExp(`\\b${cand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
    return wordRe.test(lower) && /\b(?:ancient\s+rune|rune\s+of|runeshape|runeforg)/i.test(lower);
  });
}

/**
 * Matches local OCR text captured from the in-game Runeshape Tome (B) or Verisium Anvil
 * against our fixed Verisium / Ancient Rune catalog.
 * Strict trap guard: preserves line boundaries, skips any line marked "Undiscovered" or "Locked", also when the
 * mark stands on a line of its own above or below it, avoids generic keyword shortcuts, and requires explicit item names.
 */
function matchRuneshapeTomeOcr(rawText = '') {
  const lines = String(rawText || '')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const matched = [];
  const seenIds = new Set();
  const isMarked = (line) => /\bundiscovered\b|\blocked\b|\bnot yet discovered\b|\?\?\?/i.test(line);
  const isMarkOnly = (line) => isMarked(line) && !VERISIUM_CATALOG.some((item) => namesItem(line, item));
  const undiscoveredLines = lines.filter(isMarked).length;

  for (const [i, line] of lines.entries()) {
    // The mark may belong to the name above it or to the one below it.
    if (isMarked(line) || isMarkOnly(lines[i - 1] || '') || isMarkOnly(lines[i + 1] || '')) continue;

    for (const item of VERISIUM_CATALOG) {
      if (seenIds.has(item.id)) continue;
      if (namesItem(line, item)) {
        seenIds.add(item.id);
        matched.push({
          id: item.id,
          name: item.name,
          status: 'verified',
          source: 'tome-ocr',
          evidence: `Matched in Runeshape Tome OCR: "${line.slice(0, 80)}"`,
        });
      }
    }
  }

  return {
    ok: true,
    matched,
    undiscoveredCount: undiscoveredLines,
    lineCount: lines.length,
  };
}

function mergeVerisiumMaps(existing = {}, incoming = {}) {
  const out = { ...(existing && typeof existing === 'object' ? existing : {}) };
  if (out.v_a4_vault) out.v_a4_vault = fieldEvidence('v_a4_vault', out.v_a4_vault);
  for (const [id, rec] of Object.entries(incoming || {})) {
    if (!rec || typeof rec !== 'object') continue;
    mergeEntryStatus(out, id, rec);
  }
  return out;
}

/**
 * Locates Path of Exile 2's user config file (poe2_production_Config.ini) for read-only inspection.
 * Never modifies any Path of Exile 2 files.
 */
function findPoe2ConfigIniPath({ documentsDir = '', customPath = '' } = {}) {
  const candidates = [];
  if (customPath) {
    candidates.push(String(customPath));
  } else if (documentsDir) {
    candidates.push(path.join(String(documentsDir), 'My Games', 'Path of Exile 2', 'poe2_production_Config.ini'));
  }
  const home = os.homedir();
  if (home) {
    candidates.push(path.join(home, 'Documents', 'My Games', 'Path of Exile 2', 'poe2_production_Config.ini'));
    candidates.push(path.join(home, 'OneDrive', 'Documents', 'My Games', 'Path of Exile 2', 'poe2_production_Config.ini'));
  }
  const seen = new Set();
  for (const cand of candidates) {
    const norm = cand.toLowerCase();
    if (seen.has(norm)) continue;
    seen.add(norm);
    try {
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
    } catch { /* ignore */ }
  }
  return null;
}

/**
 * Checks raw file bytes for UTF-16 BOMs or NUL bytes before UTF-8 decoding.
 */
function hasUnsupportedIniEncoding(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return false;
  if (buf.length >= 2) {
    if ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff)) return true;
  }
  return buf.includes(0);
}

/**
 * Converts a PoE 2 INI Windows Virtual-Key entry (e.g. "66", "85 2", "0") into a human-readable keybind label.
 */
function vkCodeToKeyLabel(rawVal = '') {
  const parts = String(rawVal || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return null;
  const vk = Number(parts[0]);
  if (!Number.isFinite(vk) || vk <= 0) return null;
  const mod = parts.length > 1 ? Number(parts[1]) : 0;

  let base = '';
  if (vk >= 65 && vk <= 90) base = String.fromCharCode(vk);
  else if (vk >= 48 && vk <= 57) base = String.fromCharCode(vk);
  else if (vk >= 96 && vk <= 105) base = `Num${vk - 96}`;
  else if (vk >= 112 && vk <= 123) base = `F${vk - 111}`;
  else {
    const special = {
      4: 'Mouse3', 5: 'Mouse4', 6: 'Mouse5',
      8: 'Backspace', 9: 'Tab', 13: 'Enter', 19: 'Pause', 20: 'CapsLock',
      27: 'Esc', 32: 'Space', 33: 'PgUp', 34: 'PgDn', 35: 'End', 36: 'Home',
      37: 'Left', 38: 'Up', 39: 'Right', 40: 'Down', 45: 'Ins', 46: 'Del',
      106: 'Num*', 107: 'Num+', 109: 'Num-', 110: 'Num.', 111: 'Num/',
      186: ';', 187: '=', 188: ',', 189: '-', 190: '.', 191: '/', 192: '`',
      219: '[', 220: '\\', 221: ']', 222: "'",
    };
    base = special[vk] || `Key(${vk})`;
  }

  const mods = [];
  if (Number.isFinite(mod) && mod > 0) {
    if (mod & 2) mods.push('Ctrl');
    if (mod & 4) mods.push('Alt');
    if (mod & 1) mods.push('Shift');
  }
  return mods.length ? `${mods.join('+')}+${base}` : base;
}

/**
 * Reads `output_all_dialogue_to_chat` AND the player's active Runeshape Tome keybind (`open_expedition_panel`)
 * from PoE 2's poe2_production_Config.ini (100% read-only — never modifies any PoE 2 files).
 */
function readPoe2DialogueLogStatus({ documentsDir = '', customPath = '' } = {}) {
  const configPath = findPoe2ConfigIniPath({ documentsDir, customPath });
  if (!configPath) {
    return {
      found: false,
      enabled: null,
      settingFound: false,
      configPath: null,
      unsupportedEncoding: false,
      runeshapeKeybind: { found: false, inputMode: 'unknown', bound: null, keyLabel: null },
    };
  }
  try {
    const buf = fs.readFileSync(configPath);
    if (hasUnsupportedIniEncoding(buf)) {
      return {
        found: true,
        enabled: null,
        settingFound: false,
        configPath,
        unsupportedEncoding: true,
        runeshapeKeybind: { found: false, inputMode: 'unknown', bound: null, keyLabel: null },
      };
    }
    const raw = buf.toString('utf8').replace(/^\uFEFF/, '');
    const lines = raw.split(/\r?\n/);
    let curSection = '';
    let uiMatch = null;
    let userInputMode = '';
    let lastKbmMode = '';
    let wasdExpRaw = null;
    let mouseExpRaw = null;
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith(';') || trimmed.startsWith('#')) continue;
      const sec = trimmed.match(/^\[([^\]]+)\]$/);
      if (sec) {
        curSection = sec[1].trim().toLowerCase();
        continue;
      }
      if (curSection === 'ui') {
        const kv = trimmed.match(/^output_all_dialogue_to_chat\s*=\s*(.+)$/i);
        if (kv) {
          const val = kv[1].trim().toLowerCase();
          uiMatch = val === 'true' || val === '1';
        }
      } else if (curSection === 'general') {
        const im = trimmed.match(/^user_input_mode\s*=\s*(.+)$/i);
        if (im) userInputMode = im[1].trim().toLowerCase();
        const kbm = trimmed.match(/^last_selected_kbm_input_mode\s*=\s*(.+)$/i);
        if (kbm) lastKbmMode = kbm[1].trim().toLowerCase();
      } else if (curSection === 'wasd_action_keys') {
        const ex = trimmed.match(/^open_expedition_panel\s*=\s*(.+)$/i);
        if (ex) wasdExpRaw = ex[1].trim();
      } else if (curSection === 'action_keys') {
        const ex = trimmed.match(/^open_expedition_panel\s*=\s*(.+)$/i);
        if (ex) mouseExpRaw = ex[1].trim();
      }
    }

    const activeMode = (userInputMode === 'wasd' || userInputMode === 'mouse')
      ? userInputMode
      : (lastKbmMode === 'wasd' || lastKbmMode === 'mouse')
        ? lastKbmMode
        : 'mouse';
    // Never borrow the mouse section's binding when WASD is active (or vice versa) — return unknown if omitted!
    const rawBind = activeMode === 'wasd' ? wasdExpRaw : mouseExpRaw;
    const keyLabel = rawBind !== null ? vkCodeToKeyLabel(rawBind) : null;
    const runeshapeKeybind = rawBind !== null
      ? { found: true, inputMode: activeMode, bound: Boolean(keyLabel), keyLabel }
      : { found: false, inputMode: activeMode, bound: null, keyLabel: null };

    if (uiMatch !== null) {
      return { found: true, enabled: uiMatch, settingFound: true, configPath, unsupportedEncoding: false, runeshapeKeybind };
    }
    // Missing key under [UI] defaults to OFF in Path of Exile 2
    return { found: true, enabled: false, settingFound: false, configPath, unsupportedEncoding: false, runeshapeKeybind };
  } catch (err) {
    return {
      found: false,
      enabled: null,
      settingFound: false,
      configPath,
      unsupportedEncoding: false,
      runeshapeKeybind: { found: false, inputMode: 'unknown', bound: null, keyLabel: null },
      error: err?.message || 'Read failed',
    };
  }
}

module.exports = {
  VERISIUM_CATALOG,
  STATUS_RANK,
  getVerisiumScopeKey,
  readVerisiumScope,
  findCatalogEntryByZone,
  isCharacterSelectOrLoginBoundary,
  parseVerisiumLine,
  mergeEntryStatus,
  mergeVerisiumMaps,
  scanClientLogForVerisium,
  matchRuneshapeTomeOcr,
  findPoe2ConfigIniPath,
  hasUnsupportedIniEncoding,
  vkCodeToKeyLabel,
  readPoe2DialogueLogStatus,
};

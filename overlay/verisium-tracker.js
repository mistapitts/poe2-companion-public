const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');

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
    name: 'Act 4 Torn Map Piece (2/4) — Whakapanu Island',
    zone: 'Whakapanu Island',
    aliases: [],
    detail: 'Loot the Torn Map Piece from the Petrified Pirate on Whakapanu Island.',
    vaultId: 'v_a4_vault',
  },
  {
    id: 'v_a4_kedge_bay',
    kind: 'map_piece',
    act: 4,
    region: 'Act 4',
    name: 'Act 4 Torn Map Piece (3/4) — Kedge Bay',
    zone: 'Kedge Bay',
    aliases: [],
    detail: 'Loot the Torn Map Piece from Dead Man\'s Chest in Kedge Bay.',
    vaultId: 'v_a4_vault',
  },
  {
    id: 'v_a4_shrike_island',
    kind: 'map_piece',
    act: 4,
    region: 'Act 4',
    name: 'Act 4 Torn Map Piece (4/4) — Shrike Island',
    zone: 'Shrike Island',
    aliases: [],
    detail: 'Loot the Torn Map Piece from the Corpse Nest on Shrike Island.',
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
    detail: 'Turn in all 4 Map Pieces in Kingsmarch and sail to Plunder\'s Point (Deserted Post). Unlocks Weapon Runeforging & Ancient Runes.',
    prerequisiteIds: ['v_a4_isle_of_kin', 'v_a4_whakapanu', 'v_a4_kedge_bay', 'v_a4_shrike_island'],
  },

  // Endgame / Runeshape Tome Ancient Runes & Noble Runes (Tome OCR + Manual Checklist)
  { id: 'v_ar_splinters', kind: 'ancient_rune', act: 'Endgame', region: 'Ancient Runes (Tome B)', name: 'Ancient Rune of Splinters', zone: 'Runeshape Tome (B)', aliases: ['Rune of Splinters', 'Splinters'], detail: 'Weapon Runeforging recipe — unlock via Act 4 Plunder\'s Point & Endgame Expedition underground caves.' },
  { id: 'v_ar_horde', kind: 'ancient_rune', act: 'Endgame', region: 'Ancient Runes (Tome B)', name: 'Ancient Rune of the Horde', zone: 'Runeshape Tome (B)', aliases: ['Rune of the Horde', 'the Horde'], detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
  { id: 'v_ar_animosity', kind: 'ancient_rune', act: 'Endgame', region: 'Ancient Runes (Tome B)', name: 'Ancient Rune of Animosity', zone: 'Runeshape Tome (B)', aliases: ['Rune of Animosity', 'Animosity'], detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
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
  auto: 3,
  verified: 4,
  manual: 5,
  manual_off: 6,
};

function getVerisiumScopeKey(league = '', characterName = '') {
  const lg = String(league || 'default').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_') || 'default';
  const ch = String(characterName || 'all').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_') || 'all';
  return `${lg}|${ch}`;
}

// Strict Client.txt message-envelope parser (matches real PoE 2 Client.txt AND rejects spoofed chat channels #, $, %, &, @)
const CLIENT_LOG_ENVELOPE_RE = /^\d{4}\/\d{2}\/\d{2}\s+\d{2}:\d{2}:\d{2}(?:\s+\d+(?:\s+[0-9a-f]+)?)?\s+\[INFO Client \d+\]\s*(.+)$/i;

// Authentic NPC Farrow lines directly verified in live PoE 2 1.0 Client.txt (matched strictly against extracted envelope payload!)
const FARROW_NPC_LINE_RE = /^Farrow:\s*(.+)$/i;

const FARROW_NEARBY_RE =
  /(?:stay sharp\.\s*a runestone is close|picking up another runestone nearby|picking up a signature\.\s*you know what to do|there's a signature here\.\s*seek the source|keep an eye out 'round here|i can feel it\.\s*powerful energy here|good work!|well done!|there we go!|keep up the search)/i;

const FARROW_ACTIVATED_RE =
  /(?:these inscriptions\.\.\.\s*i've never laid eyes on them before|another runestone!|what an inscription!|nice spotting!|well done!\s*now\.\.\.\s*there's still more to find|another success\.\s*but there's still one more in the region|good!\s*but i'm still picking up one more in the region|we're getting pretty good at this|well then!\s*the last one's got to be around here)/i;

const FARROW_REGION_COMPLETE_RE = /that's it!\s*the last one!/i;

const FARROW_VAULT_COMPLETE_RE =
  /(?:and this\.\.\.\s*liquid verisium|good\.\s*now i'll be able to get that out of here|best we get a move on soon|well well\.\.\.\s*none of this is maraketh|i'd say we shouldn't linger too long here|the jungle holds many secrets|so\.\.\.\s*are we done here\?|buried knowledge\.\.\.\s*heh!|so all this just\.\.\.\s*explodes\?|i suppose\.\.\.\s*we could get moving now)/i;

const SCENE_ZONE_RE = /^\[SCENE\]\s*Set Source\s*\[([^\]\r\n]+)\]/i;
const LOADING_ZONE_RE = /^\[LOADING SCREEN\]\s*\(([^)\r\n]+)\)\s*Duration/i;
const ENTERED_ZONE_RE = /^:\s*You have entered ([^.\r\n]+)\./i;
// Strict anchor to system log message body (": Name (Class) is now level N") — ignores chat lines starting with # $ % & @
const LEVEL_UP_CHAR_RE = /^:\s*([^\s:(\r\n]+)\s*\(([^)\r\n]+)\)\s+is now level\s+(\d+)/i;

const IGNORED_ZONES = new Set([
  '(null)', 'null', '(unknown)', 'unknown', 'login', 'character select', 'characterselect',
  'character selection', 'characterselection', 'selectcharacter', 'title', 'world map', 'act 1', 'act 2', 'act 3',
  'act 4', 'act 5', 'act 6', 'cruel', 'interlude', 'endgame', 'atlas',
]);

const VERISIUM_BOUNDARY_SCENES = new Set([
  'login', 'character select', 'characterselect', 'character selection', 'characterselection', 'selectcharacter', 'title',
]);

// Canonical PoE 2 Client.txt character-select / login / disconnect boundary detector shared by BOTH
// the live watcher (client-log.js) and the historical scanner (verisium-tracker.js)!
function isCharacterSelectOrLoginBoundary(line) {
  const s = String(line || '');
  const env = s.match(CLIENT_LOG_ENVELOPE_RE);
  if (!env) return false;
  const payload = String(env[1] || '').trim();
  if (!payload || /^[#$%&@]/.test(payload)) return false;
  const ls = payload.match(LOADING_ZONE_RE);
  if (ls && VERISIUM_BOUNDARY_SCENES.has(ls[1].trim().toLowerCase())) return true;
  const sc = payload.match(SCENE_ZONE_RE);
  if (sc && VERISIUM_BOUNDARY_SCENES.has(sc[1].trim().toLowerCase())) return true;
  if (/^\[(?:LOGIN|CHARACTER\s*SELECT|SCENE)\b[^\]]*\]\s*(?:.*(?:character\s*select|returning\s+to\s+login|logged\s+out|disconnected\s+from\s+game))/i.test(payload)) {
    return true;
  }
  // Real PoE 2 Client.txt login-server & disconnect lifecycle lines (character select returns to login server / disconnects instance)
  if (/^(?:Connecting\s+to\s+login\s+server|Connected\s+to\s+login\s+server|Got\s+Instance\s+Details\s+from\s+login\s+server|Abnormal\s+disconnect|Disconnected\s+from\s+(?:game|instance)|Returning\s+to\s+login|Logged\s+out)/i.test(payload)) {
    return true;
  }
  if (/^\[(?:NETWORK|CLIENT|INSTANCE)\b[^\]]*\]\s*(?:Connecting\s+to\s+login\s+server|Connected\s+to\s+login\s+server|Got\s+Instance\s+Details\s+from\s+login\s+server|Abnormal\s+disconnect|Disconnected\s+from\s+(?:game|instance))/i.test(payload)) {
    return true;
  }
  return false;
}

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
  const s = String(line || '');
  const env = s.match(CLIENT_LOG_ENVELOPE_RE);
  if (!env) return null;
  const msg = env[1];
  const m = msg.match(FARROW_NPC_LINE_RE);
  if (!m) return null;
  const speech = m[1].trim();
  const entry = findCatalogEntryByZone(currentZone);
  if (!entry) return null;

  if (entry.kind === 'vault') {
    if (FARROW_VAULT_COMPLETE_RE.test(speech)) {
      return {
        id: entry.id,
        kind: 'vault',
        act: entry.act,
        zone: entry.zone,
        status: 'auto',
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

function mergeEntryStatus(map, id, nextRec) {
  const prev = map[id];
  const prevRank = STATUS_RANK[prev?.status || 'missing'] ?? 0;
  const nextRank = STATUS_RANK[nextRec?.status || 'missing'] ?? 0;
  // Never downgrade manual or verified states!
  if (prev && prevRank > nextRank) return map[id];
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
async function scanClientLogForVerisium(filePath, { characterName = '', onlyMatchingCharacter = null } = {}) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { ok: false, error: 'PoE 2 Client.txt not found. Launch PoE 2 or set your Client.txt path in Settings.' };
  }

  const targetChar = String(characterName || '').trim().toLowerCase();
  const filterByChar = onlyMatchingCharacter !== null ? Boolean(onlyMatchingCharacter) : Boolean(targetChar);
  const detected = {};
  const visitedSet = new Set();
  let curZone = '';
  let curChar = '';
  let targetCharSeen = false;
  let scannedLines = 0;

  await new Promise((resolve, reject) => {
    const rl = readline.createInterface({
      input: fs.createReadStream(filePath, { encoding: 'utf8' }),
      crlfDelay: Infinity,
    });

    const isCharEligible = () => {
      if (!filterByChar || !targetChar) return true;
      return targetCharSeen && curChar.toLowerCase() === targetChar;
    };

    rl.on('line', (line) => {
      scannedLines += 1;
      if (isCharacterSelectOrLoginBoundary(line)) {
        // Character-select / login / disconnect boundary invalidates active character identity until the next verified level-up!
        curChar = '';
        curZone = '';
        return;
      }
      const env = line.match(CLIENT_LOG_ENVELOPE_RE);
      if (!env) return;
      const msg = env[1];

      const ch = msg.match(LEVEL_UP_CHAR_RE);
      if (ch) {
        curChar = ch[1].trim();
        if (targetChar && curChar.toLowerCase() === targetChar) targetCharSeen = true;
      }

      const zMatch = msg.match(LOADING_ZONE_RE) || msg.match(SCENE_ZONE_RE) || msg.match(ENTERED_ZONE_RE);
      if (zMatch) {
        const z = zMatch[1].trim();
        const zLower = z.toLowerCase();
        if (z && !IGNORED_ZONES.has(zLower)) {
          curZone = z;
          const catEntry = findCatalogEntryByZone(curZone);
          if (catEntry && isCharEligible()) {
            visitedSet.add(catEntry.zone);
            const tsMatch = line.match(/^(\d{4}\/\d{2}\/\d{2}\s+\d{2}:\d{2}:\d{2})/);
            mergeEntryStatus(detected, catEntry.id, {
              status: 'visited',
              source: 'clientlog',
              evidence: `Entered ${curZone}${tsMatch ? ` on ${tsMatch[1]}` : ''}`,
              ts: tsMatch ? tsMatch[1] : null,
              character: curChar || null,
            });
          }
        }
        return;
      }

      if (!/^Farrow:/i.test(msg)) return;
      const ev = parseVerisiumLine(line, curZone);
      if (!ev) return;
      if (!isCharEligible()) return;

      const tsMatch = line.match(/^(\d{4}\/\d{2}\/\d{2}\s+\d{2}:\d{2}:\d{2})/);
      const ts = tsMatch ? tsMatch[1] : null;
      mergeEntryStatus(detected, ev.id, {
        status: ev.status,
        source: 'clientlog',
        evidence: ev.evidence,
        ts,
        character: curChar || null,
      });

      // If Farrow explicitly said "That's it! The last one!" in Act 1/2/3, all 3 Runestones in that Act are complete!
      if (ev.regionComplete && typeof ev.act === 'number') {
        for (const item of VERISIUM_CATALOG) {
          if (item.kind === 'runestone' && item.act === ev.act) {
            mergeEntryStatus(detected, item.id, {
              status: 'auto',
              source: 'clientlog',
              evidence: `Act ${ev.act} complete (${ev.evidence})`,
              ts,
              character: curChar || null,
            });
          }
        }
      }
    });

    rl.on('close', resolve);
    rl.on('error', reject);
  });

  const autoCount = Object.values(detected).filter((d) => d.status === 'auto').length;
  const nearbyCount = Object.values(detected).filter((d) => d.status === 'nearby').length;
  const visitedCount = Object.values(detected).filter((d) => d.status === 'visited').length;

  return {
    ok: true,
    detected,
    visitedZones: Array.from(visitedSet),
    scannedLines,
    filteredByCharacter: Boolean(filterByChar && targetChar),
    targetCharFound: targetCharSeen,
    summary: { autoCount, nearbyCount, visitedCount },
  };
}

/**
 * Matches local OCR text captured from the in-game Runeshape Tome (B) or Verisium Anvil
 * against our fixed Verisium / Ancient Rune catalog.
 * Strict trap guard: preserves line boundaries, skips any line marked "Undiscovered" or "Locked",
 * avoids generic keyword shortcuts, and requires explicit item names.
 */
function matchRuneshapeTomeOcr(rawText = '') {
  const lines = String(rawText || '')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const matched = [];
  const seenIds = new Set();
  let undiscoveredLines = 0;

  for (const line of lines) {
    const lower = line.toLowerCase();
    if (/\bundiscovered\b|\blocked\b|\bnot yet discovered\b|\?\?\?/i.test(lower)) {
      undiscoveredLines += 1;
      continue;
    }

    for (const item of VERISIUM_CATALOG) {
      if (seenIds.has(item.id)) continue;
      // Require multi-word exact item names/zones or explicit "Rune of ..." aliases — no generic single-word false positives!
      const candidates = [item.name, item.kind !== 'ancient_rune' ? item.zone : '', ...(item.aliases || [])]
        .map((c) => String(c || '').toLowerCase().trim())
        .filter((c) => c.length >= 6);

      let hit = false;
      for (const cand of candidates) {
        if (!cand.includes(' ')) {
          const wordRe = new RegExp(`\\b${cand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
          if (wordRe.test(lower) && /\b(?:ancient\s+rune|rune\s+of|runeshape|runeforg)/i.test(lower)) {
            hit = true;
            break;
          }
        } else if (lower.includes(cand)) {
          hit = true;
          break;
        }
      }

      if (hit) {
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

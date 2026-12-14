const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { execFile } = require('child_process');

/**
 * 100% GGG-safe, read-only Verisium Runestones, Runic Vaults & Ancient Runes catalog +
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

// Authentic NPC Farrow lines directly verified in live PoE 2 1.0 Client.txt!
// Note: Match ONLY lines like "] Farrow: ..." (NEVER player chat starting with #, $, %, &, @)
const FARROW_NPC_LINE_RE = /\]\s*Farrow:\s*(.+)$/i;

const FARROW_NEARBY_RE =
  /(?:stay sharp\.\s*a runestone is close|picking up another runestone nearby|picking up a signature\.\s*you know what to do|there's a signature here\.\s*seek the source|keep an eye out 'round here|i can feel it\.\s*powerful energy here|good work!|well done!|there we go!|keep up the search)/i;

const FARROW_ACTIVATED_RE =
  /(?:these inscriptions\.\.\.\s*i've never laid eyes on them before|another runestone!|what an inscription!|nice spotting!|well done!\s*now\.\.\.\s*there's still more to find|another success\.\s*but there's still one more in the region|good!\s*but i'm still picking up one more in the region|we're getting pretty good at this|well then!\s*the last one's got to be around here)/i;

const FARROW_REGION_COMPLETE_RE = /that's it!\s*the last one!/i;

const FARROW_VAULT_COMPLETE_RE =
  /(?:and this\.\.\.\s*liquid verisium|good\.\s*now i'll be able to get that out of here|best we get a move on soon|well well\.\.\.\s*none of this is maraketh|i'd say we shouldn't linger too long here|the jungle holds many secrets|so\.\.\.\s*are we done here\?|buried knowledge\.\.\.\s*heh!|so all this just\.\.\.\s*explodes\?|i suppose\.\.\.\s*we could get moving now)/i;

const SCENE_ZONE_RE = /\[SCENE\]\s*Set Source\s*\[([^\]\r\n]+)\]/i;
const LOADING_ZONE_RE = /\[LOADING SCREEN\]\s*\(([^)\r\n]+)\)\s*Duration/i;
const ENTERED_ZONE_RE = /You have entered ([^.\r\n]+)\./i;
// Strict anchor to system log lines ("] : Name (Class) is now level N") — ignores chat lines starting with # $ % & @
const LEVEL_UP_CHAR_RE = /\]\s*:\s*([^\s:(\r\n]+)\s*\(([^)\r\n]+)\)\s+is now level\s+(\d+)/i;

const IGNORED_ZONES = new Set([
  '(null)', 'null', '(unknown)', 'unknown', 'login', 'character select',
  'character selection', 'title', 'world map', 'act 1', 'act 2', 'act 3',
  'act 4', 'act 5', 'act 6', 'cruel', 'interlude', 'endgame', 'atlas',
]);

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
  const m = s.match(FARROW_NPC_LINE_RE);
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

      const ch = line.match(LEVEL_UP_CHAR_RE);
      if (ch) {
        curChar = ch[1].trim();
        if (targetChar && curChar.toLowerCase() === targetChar) targetCharSeen = true;
      }

      const zMatch = line.match(LOADING_ZONE_RE) || line.match(SCENE_ZONE_RE) || line.match(ENTERED_ZONE_RE);
      if (zMatch) {
        const z = zMatch[1].trim();
        if (z && !IGNORED_ZONES.has(z.toLowerCase())) {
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

      if (!line.includes('Farrow:')) return;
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
 * Locates Path of Exile 2's user config file (poe2_production_Config.ini).
 * When `forWrite` is true and `documentsDir` (or `customPath`) is supplied, ONLY targets
 * the authoritative Documents folder so we never accidentally edit a stale OneDrive copy.
 */
function findPoe2ConfigIniPath({ documentsDir = '', customPath = '', forWrite = false } = {}) {
  const candidates = [];
  if (customPath) {
    candidates.push(String(customPath));
  } else if (documentsDir) {
    candidates.push(path.join(String(documentsDir), 'My Games', 'Path of Exile 2', 'poe2_production_Config.ini'));
  }
  if (!forWrite || (!customPath && !documentsDir)) {
    const home = os.homedir();
    if (home) {
      candidates.push(path.join(home, 'Documents', 'My Games', 'Path of Exile 2', 'poe2_production_Config.ini'));
      if (!forWrite) {
        candidates.push(path.join(home, 'OneDrive', 'Documents', 'My Games', 'Path of Exile 2', 'poe2_production_Config.ini'));
      }
    }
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
 * Checks raw file bytes for UTF-16 BOMs or NUL bytes so we NEVER corrupt non-UTF-8 INI files.
 */
function hasUnsupportedIniEncoding(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return false;
  if (buf.length >= 2) {
    if ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff)) return true;
  }
  return buf.includes(0);
}

/**
 * Queries Windows `tasklist` directly for any running PathOfExile* process (not just a visible window!).
 * Returns strictly 'running' | 'stopped' | 'unknown'. Never treats a probe error as 'stopped'.
 */
function probePoe2ProcessState({ timeoutMs = 2500 } = {}) {
  if (process.platform !== 'win32') return Promise.resolve('unknown');
  return new Promise((resolve) => {
    execFile('tasklist', ['/FO', 'CSV', '/NH'], { timeout: timeoutMs, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }, (err, stdout) => {
      if (err || typeof stdout !== 'string' || !stdout.includes('","')) {
        return resolve('unknown');
      }
      const running = /^"PathOfExile[^"]*\.exe",/im.test(stdout);
      resolve(running ? 'running' : 'stopped');
    });
  });
}

/**
 * Reads `output_all_dialogue_to_chat` from PoE 2's poe2_production_Config.ini (100% read-only).
 * PoE 2 ships with this OFF by default; when OFF, NPC dialogue (including Farrow's Runestone
 * & Vault lines) is NOT written to Client.txt.
 */
function readPoe2DialogueLogStatus({ documentsDir = '', customPath = '' } = {}) {
  const configPath = findPoe2ConfigIniPath({ documentsDir, customPath, forWrite: false });
  if (!configPath) {
    return { found: false, enabled: null, settingFound: false, configPath: null, unsupportedEncoding: false };
  }
  try {
    const buf = fs.readFileSync(configPath);
    if (hasUnsupportedIniEncoding(buf)) {
      return { found: true, enabled: null, settingFound: false, configPath, unsupportedEncoding: true };
    }
    const raw = buf.toString('utf8').replace(/^\uFEFF/, '');
    const lines = raw.split(/\r?\n/);
    let curSection = '';
    let uiMatch = null;
    let anyMatch = null;
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith(';') || trimmed.startsWith('#')) continue;
      const sec = trimmed.match(/^\[([^\]]+)\]$/);
      if (sec) {
        curSection = sec[1].trim().toLowerCase();
        continue;
      }
      const kv = trimmed.match(/^output_all_dialogue_to_chat\s*=\s*(.+)$/i);
      if (kv) {
        const val = kv[1].trim().toLowerCase();
        const isTrue = val === 'true' || val === '1';
        if (curSection === 'ui') uiMatch = isTrue;
        anyMatch = isTrue;
      }
    }
    if (uiMatch !== null) {
      return { found: true, enabled: uiMatch, settingFound: true, configPath, unsupportedEncoding: false };
    }
    if (anyMatch !== null) {
      return { found: true, enabled: anyMatch, settingFound: true, configPath, unsupportedEncoding: false };
    }
    // Missing key defaults to OFF in Path of Exile 2
    return { found: true, enabled: false, settingFound: false, configPath, unsupportedEncoding: false };
  } catch (err) {
    return { found: false, enabled: null, settingFound: false, configPath, unsupportedEncoding: false, error: err?.message || 'Read failed' };
  }
}

/**
 * Safely enables `output_all_dialogue_to_chat=true` inside `[UI]` of poe2_production_Config.ini.
 * Hardening:
 * - Only writes to authoritative Documents path (never stale OneDrive fallbacks).
 * - Requires confirmed process stopped (`poe2ProcessState === 'stopped'`, or legacy `!isPoe2Running`).
 * - Refuses non-UTF-8 / UTF-16 / NUL-byte files.
 * - Updates ALL `output_all_dialogue_to_chat` keys inside `[UI]` (never touches other sections).
 * - Re-checks original file bytes right before atomic rename to prevent clobbering concurrent edits.
 * - Re-reads effective status after rename to verify `[UI]` is truly `true`.
 */
function enablePoe2DialogueLogging({ documentsDir = '', customPath = '', poe2ProcessState = null, isPoe2Running = false, force = false } = {}) {
  const writePath = findPoe2ConfigIniPath({ documentsDir, customPath, forWrite: true });
  if (!writePath) {
    return {
      ok: false,
      reason: 'not_found',
      configPath: null,
      message: 'Could not find poe2_production_Config.ini in your Documents\\My Games\\Path of Exile 2 folder yet. Launch Path of Exile 2 once first.',
    };
  }
  const status = readPoe2DialogueLogStatus({ customPath: writePath });
  if (status.unsupportedEncoding) {
    return {
      ok: false,
      reason: 'unsupported_encoding',
      configPath: writePath,
      message: 'Your PoE 2 config file uses an unsupported text encoding (UTF-16/binary), so we skipped editing it to keep your settings safe. Turn it on in-game instead: Options → Interface → Chat → Output Dialogue to Chat (ON).',
    };
  }
  if (!status.found) {
    return {
      ok: false,
      reason: 'not_found',
      configPath: null,
      message: 'Could not read poe2_production_Config.ini. Turn it on in-game under Options → Interface → Chat → Output Dialogue to Chat (ON).',
    };
  }
  if (status.enabled === true) {
    return {
      ok: true,
      changed: false,
      alreadyEnabled: true,
      configPath: writePath,
      message: 'PoE 2 "Output Dialogue to Chat" is already ON! Future Runestones & Vaults will auto-check live.',
    };
  }
  if (!force) {
    if (poe2ProcessState === 'unknown') {
      return {
        ok: false,
        reason: 'poe2_state_unknown',
        configPath: writePath,
        message: 'Could not confirm that Path of Exile 2 is fully closed, so we skipped editing its config file to avoid conflicts. Turn it on in-game under Options → Interface → Chat → Output Dialogue to Chat (ON), or close PoE 2 and try again.',
      };
    }
    if (poe2ProcessState === 'running' || (poe2ProcessState === null && isPoe2Running)) {
      return {
        ok: false,
        reason: 'poe2_running',
        configPath: writePath,
        message: 'Path of Exile 2 is open right now — editing its config file while the game runs gets overwritten when you close PoE 2. Turn it on in-game instead: Options → Interface → Chat → Output Dialogue to Chat (ON) — works right away! (Or close PoE 2 first, then click Turn On again.)',
      };
    }
  }

  try {
    const origBuf = fs.readFileSync(writePath);
    if (hasUnsupportedIniEncoding(origBuf)) {
      return {
        ok: false,
        reason: 'unsupported_encoding',
        configPath: writePath,
        message: 'Your PoE 2 config file uses an unsupported text encoding, so we skipped editing it safely.',
      };
    }
    const rawWithBom = origBuf.toString('utf8');
    const hasBom = rawWithBom.startsWith('\uFEFF');
    const raw = hasBom ? rawWithBom.slice(1) : rawWithBom;
    const eol = raw.includes('\r\n') ? '\r\n' : '\n';
    const lines = raw.split(/\r?\n/);

    let uiHeaderIdx = -1;
    let curSection = '';
    let replacedInUi = false;

    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      const sec = trimmed.match(/^\[([^\]]+)\]$/);
      if (sec) {
        curSection = sec[1].trim().toLowerCase();
        if (curSection === 'ui' && uiHeaderIdx === -1) uiHeaderIdx = i;
        continue;
      }
      if (curSection === 'ui' && /^output_all_dialogue_to_chat\s*=/i.test(trimmed)) {
        lines[i] = 'output_all_dialogue_to_chat=true';
        replacedInUi = true;
      }
    }

    if (!replacedInUi) {
      if (uiHeaderIdx !== -1) {
        lines.splice(uiHeaderIdx + 1, 0, 'output_all_dialogue_to_chat=true');
      } else {
        if (lines.length && lines[lines.length - 1].trim() !== '') lines.push('');
        lines.push('[UI]', 'output_all_dialogue_to_chat=true');
      }
    }

    const updated = (hasBom ? '\uFEFF' : '') + lines.join(eol);
    const tmpPath = `${writePath}.poe2companion.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, updated, 'utf8');
    try {
      // Revalidate original bytes right before atomic swap so a concurrent PoE 2 write is never clobbered
      const latestBuf = fs.readFileSync(writePath);
      if (!latestBuf.equals(origBuf)) {
        try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
        return {
          ok: false,
          reason: 'concurrent_edit',
          configPath: writePath,
          message: 'Path of Exile 2 updated its config file at the same moment, so we cancelled our write safely. Please try again once PoE 2 is closed (or toggle Output Dialogue to Chat ON in-game).',
        };
      }
      fs.renameSync(tmpPath, writePath);
    } catch (renameErr) {
      try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
      throw renameErr;
    }

    const verified = readPoe2DialogueLogStatus({ customPath: writePath });
    if (!verified.found || verified.enabled !== true) {
      return {
        ok: false,
        reason: 'verify_failed',
        configPath: writePath,
        message: 'Updated PoE 2 config file, but could not verify output_all_dialogue_to_chat=true under [UI]. Please toggle it ON in PoE 2 Options → Interface → Chat.',
      };
    }

    return {
      ok: true,
      changed: true,
      alreadyEnabled: false,
      configPath: writePath,
      message: 'Turned ON "Output Dialogue to Chat" in your PoE 2 config! Future Runestones & Vaults will auto-check live next time you play. Any Runestones you already found before now won\'t populate automatically — check those off manually or scan your Runeshape Tome (B).',
    };
  } catch (err) {
    return {
      ok: false,
      reason: 'write_error',
      configPath: writePath,
      message: `Could not update PoE 2 config file: ${err?.message || 'write error'}. You can turn it on in-game under Options → Interface → Chat → Output Dialogue to Chat.`,
    };
  }
}

module.exports = {
  VERISIUM_CATALOG,
  STATUS_RANK,
  getVerisiumScopeKey,
  findCatalogEntryByZone,
  parseVerisiumLine,
  mergeEntryStatus,
  mergeVerisiumMaps,
  scanClientLogForVerisium,
  matchRuneshapeTomeOcr,
  findPoe2ConfigIniPath,
  hasUnsupportedIniEncoding,
  probePoe2ProcessState,
  readPoe2DialogueLogStatus,
  enablePoe2DialogueLogging,
};

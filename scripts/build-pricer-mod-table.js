'use strict';

/**
 * Deterministic offline builder for:
 *   - hub/pricer-data/pricer-mod-table.json
 *   - hub/pricer-data/anoint-recipes.json
 *   - hub/pricer-data/pricer-mod-table.provenance.json
 *   - hub/pricer-data/LICENSE_RePoE.txt
 *   - hub/pricer-data/LICENSE_Sidekick.txt
 *
 * Data sources (100% MIT licensed):
 *   1. RePoE PoE 2 export (https://github.com/repoe-fork/poe2, MIT)
 *   2. Sidekick PoE 2 trade stat index (https://github.com/Sidekick-Poe/Sidekick, MIT)
 *
 * Usage:
 *   node scripts/build-pricer-mod-table.js --sources <path-to-mit-sources-dir> [--repoe-sha <sha>] [--repoe-date <iso>] [--sidekick-sha <sha>]
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

const CLASS_CATEGORIES = Object.freeze({
  Rings: 'accessory.ring',
  Amulets: 'accessory.amulet',
  Belts: 'accessory.belt',
  Helmets: 'armour.helmet',
  'Body Armours': 'armour.chest',
  Gloves: 'armour.gloves',
  Boots: 'armour.boots',
  'Tower Shields': 'armour.towershield',
  'Crest Shields': 'armour.crestshield',
  Targes: 'armour.targe',
  Bucklers: 'armour.buckler',
  Foci: 'armour.focus',
  Quivers: 'armour.quiver',
  Jewels: 'jewel',
  Wands: 'weapon.wand',
  Staves: 'weapon.staff',
  Sceptres: 'weapon.sceptre',
  Bows: 'weapon.bow',
  Crossbows: 'weapon.crossbow',
  Quarterstaves: 'weapon.warstaff',
  Spears: 'weapon.spear',
  'One Hand Maces': 'weapon.onemace',
  'Two Hand Maces': 'weapon.twomace',
  'One Hand Swords': 'weapon.onesword',
  'Two Hand Swords': 'weapon.twosword',
  'One Hand Axes': 'weapon.oneaxe',
  'Two Hand Axes': 'weapon.twoaxe',
  Flails: 'weapon.flail',
  Daggers: 'weapon.dagger',
  Claws: 'weapon.claw',
  Talismans: 'weapon.talisman',
  Traps: 'weapon.trap',
});

const ATTACK_WEAPONS = new Set([
  'Bows', 'Crossbows', 'Quarterstaves', 'Spears',
  'One Hand Maces', 'Two Hand Maces', 'One Hand Swords', 'Two Hand Swords',
  'One Hand Axes', 'Two Hand Axes', 'Flails', 'Daggers', 'Claws', 'Talismans', 'Traps',
]);

const ARMOUR_CLASSES = new Set([
  'Helmets', 'Body Armours', 'Gloves', 'Boots',
  'Tower Shields', 'Crest Shields', 'Targes', 'Bucklers', 'Foci',
]);

const SHIELD_CLASSES = new Set(['Tower Shields', 'Crest Shields', 'Targes', 'Bucklers']);

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256File(filePath) {
  return sha256Buffer(fs.readFileSync(filePath));
}

function cleanRePoEText(text) {
  return String(text || '')
    .replace(/<<[^>]*>>/g, '')
    .replace(/\[([^\]|]*)\|([^\]]*)\]/g, '$2')
    .replace(/\[([^\]]*)\]/g, '$1')
    .replace(/&lt;|&gt;/g, '')
    .trim();
}

function normalizeShape(text) {
  return cleanRePoEText(text)
    .replace(/\((-?\d+(?:\.\d+)?)-(-?\d+(?:\.\d+)?)\)/g, '#')
    .replace(/-?\d+(?:\.\d+)?/g, '#')
    .replace(/\+-/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeStatLookupKey(text) {
  return cleanRePoEText(text)
    .replace(/\((-?\d+(?:\.\d+)?)-(-?\d+(?:\.\d+)?)\)/g, '#')
    .replace(/([+-]?)\d+(?:\.\d+)?/g, (m, sign) => (sign === '+' ? '+#' : '#'))
    .replace(/\+\+#/g, '+#')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function normalizeBareLookupKey(text) {
  return normalizeStatLookupKey(text)
    .replace(/\+#/g, '#')
    .replace(/\ban additional\b/g, '# additional')
    .replace(/\ba additional\b/g, '# additional')
    .replace(/\b(bolt|projectile|arrow|use|slot|target|charge|stack|totem|minion|curse|socket|skill)s\b/g, '$1');
}

function extractModRollRange(mod) {
  const cleaned = cleanRePoEText(mod?.text || '');
  // Prefer numeric ranges inside parentheses "(min-max)" or standalone numbers in text,
  // avoiding fixed sentence constants like "per 100 maximum Life" or "for 4 seconds".
  const stripped = cleaned
    .replace(/\b(?:per|every|within|for|past|last|over|up to)\s+\d+(?:\.\d+)?\b/gi, '')
    .replace(/\b\d+(?:\.\d+)?\s*(?:seconds?|metres?|meters?|yards?)\b/gi, '');
  const rangeMatches = [...stripped.matchAll(/\((-?\d+(?:\.\d+)?)-(-?\d+(?:\.\d+)?)\)/g)];
  if (rangeMatches.length >= 2 && /Adds\s+\(/i.test(cleaned)) {
    // Flat added damage "Adds (a-b) to (c-d) ...": average of low & high bounds
    const lowMin = Number(rangeMatches[0][1]);
    const lowMax = Number(rangeMatches[0][2]);
    const highMin = Number(rangeMatches[1][1]);
    const highMax = Number(rangeMatches[1][2]);
    return {
      min: Math.round(((lowMin + highMin) / 2) * 100) / 100,
      max: Math.round(((lowMax + highMax) / 2) * 100) / 100,
    };
  }
  if (rangeMatches.length >= 1) {
    const a = Number(rangeMatches[0][1]);
    const b = Number(rangeMatches[0][2]);
    return { min: Math.min(a, b), max: Math.max(a, b) };
  }
  // Fall back to RePoE stats array when text has fixed integer (e.g. "+1 to Level...")
  const stats = Array.isArray(mod?.stats) ? mod.stats : [];
  if (stats.length) {
    const first = stats[0];
    if (Number.isFinite(first?.min) && Number.isFinite(first?.max)) {
      const a = Number(first.min);
      const b = Number(first.max);
      return { min: Math.min(a, b), max: Math.max(a, b) };
    }
  }
  const numMatch = stripped.match(/-?\d+(?:\.\d+)?/);
  if (numMatch) {
    const v = Number(numMatch[0]);
    return { min: v, max: v };
  }
  return { min: 1, max: 1 };
}

function buildTradeStatLookup(tradeStats) {
  const exactByKey = new Map();
  const bareByKey = new Map();
  const byId = new Map();
  const typeRank = (id) => {
    const prefix = String(id || '').split('.')[0];
    if (prefix === 'explicit') return 0;
    if (prefix === 'desecrated') return 1;
    if (prefix === 'implicit') return 2;
    if (prefix === 'enchant') return 3;
    if (prefix === 'fractured') return 4;
    if (prefix === 'crafted') return 5;
    if (prefix === 'sanctum') return 6;
    if (prefix === 'pseudo') return 7;
    return 8;
  };
  const addEntry = (map, k, entry) => {
    if (!k) return;
    const list = map.get(k);
    if (list) list.push(entry);
    else map.set(k, [entry]);
  };
  for (const entry of tradeStats) {
    if (!entry?.id || !entry?.text) continue;
    byId.set(entry.id, entry);
    const cleaned = cleanRePoEText(entry.text);
    const kExact = normalizeStatLookupKey(cleaned);
    const kBare = normalizeBareLookupKey(cleaned);
    addEntry(exactByKey, kExact, entry);
    addEntry(bareByKey, kBare, entry);
    // Also index reduced/increased inversions or single-line splits when text contains \n
    if (cleaned.includes('\n')) {
      const joined = cleaned.replace(/\n+/g, ' ');
      addEntry(exactByKey, normalizeStatLookupKey(joined), entry);
      addEntry(bareByKey, normalizeBareLookupKey(joined), entry);
    }
  }
  const sortList = (list) => list.sort((a, b) => typeRank(a.id) - typeRank(b.id) || a.id.localeCompare(b.id));
  for (const list of exactByKey.values()) sortList(list);
  for (const list of bareByKey.values()) sortList(list);

  function matchText(rawText, { preferPrefix = null, isLocalCandidate = false } = {}) {
    const cleaned = cleanRePoEText(rawText);
    const tryLookup = (txt) => {
      const cands = exactByKey.get(normalizeStatLookupKey(txt)) || bareByKey.get(normalizeBareLookupKey(txt)) || [];
      if (!cands.length) return null;
      if (preferPrefix) {
        const pref = cands.find((e) => e.id.startsWith(preferPrefix + '.'));
        if (pref) return pref;
      }
      if (isLocalCandidate) {
        const local = cands.find((e) => e.id.startsWith('explicit.') && /\(local\)/i.test(e.text));
        if (local) return local;
      }
      return cands[0];
    };
    const direct = tryLookup(cleaned);
    if (direct) return [direct.id];
    const lines = cleaned.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length > 1) {
      const joined = tryLookup(lines.join(' '));
      if (joined) return [joined.id];
      const matched = [];
      for (const line of lines) {
        const m = tryLookup(line);
        if (m) matched.push(m.id);
        else {
          // Handle "reduced" -> "increased" negative trade stats (e.g. Attribute Requirements)
          const inv = line.replace(/\breduced\b/gi, 'increased');
          const m2 = inv !== line ? tryLookup(inv) : null;
          if (m2) matched.push(m2.id);
        }
      }
      if (matched.length) return [...new Set(matched)];
    }
    // Single-line reduced <-> increased fallback
    const inv = cleaned.replace(/\breduced\b/gi, 'increased');
    if (inv !== cleaned) {
      const m2 = tryLookup(inv);
      if (m2) return [m2.id];
    }
    // "(Local)" suffix match
    const withLocal = tryLookup(cleaned + ' (Local)');
    if (withLocal) return [withLocal.id];
    return [];
  }

  return { exactByKey, bareByKey, byId, matchText };
}

function detectLocalTotal(cls, shape) {
  const s = shape.toLowerCase();
  if (ATTACK_WEAPONS.has(cls)) {
    if (/^adds # to # physical damage$/i.test(s) || /^#% increased physical damage$/i.test(s)) return 'pdps';
    if (/^adds # to # (?:fire|cold|lightning) damage$/i.test(s)) return 'edps';
    if (/^#% increased attack speed$/i.test(s)) return 'aps';
    if (/^(?:\+#% to |#% increased )critical hit chance$/i.test(s)) return 'crit';
  }
  if (ARMOUR_CLASSES.has(cls)) {
    const hasAr = /\barmour\b/i.test(s);
    const hasEv = /\bevasion\b/i.test(s);
    const hasEs = /\benergy shield\b/i.test(s);
    const hasWard = /\brunic ward\b|\bward\b/i.test(s);
    if (/^(?:\+# to |#% increased )(?:maximum )?(?:armour|evasion(?: rating)?|energy shield|runic ward)(?:(?:, | and )(?:maximum )?(?:armour|evasion(?: rating)?|energy shield|runic ward))*$/i.test(s)) {
      if (hasWard && !hasAr && !hasEv && !hasEs) return 'ward';
      if (hasEs && !hasAr && !hasEv) return 'es';
      if (hasEv && !hasAr && !hasEs) return 'ev';
      if (hasAr && !hasEv && !hasEs) return 'ar';
      return 'defence';
    }
    if (SHIELD_CLASSES.has(cls) && /block chance/i.test(s) && /increased/i.test(s)) return 'block';
  }
  if ((cls === 'Sceptres' || cls === 'Body Armours') && /^(?:\+# to |#% increased )spirit$/i.test(s)) {
    return 'spirit';
  }
  return null;
}

function detectStepped(cls, shape) {
  const s = shape.toLowerCase();
  if (/to level of all .*skills?/i.test(s)) return true;
  if (cls === 'Boots' && /#% increased movement speed$/i.test(s)) return true;
  if (/additional (?:arrow|arrows|bolt|bolts|projectile|projectiles)/i.test(s)) return true;
  if (/charm slots?/i.test(s)) return true;
  if ((cls === 'Amulets' || cls === 'Body Armours' || cls === 'Sceptres') && /to spirit$/i.test(s)) return true;
  return false;
}

function detectSynergyTag(cls, shape) {
  const s = shape.toLowerCase();
  if (cls === 'Jewels') return 'jewel';
  if (/to level of all .*fire/i.test(s) || /\bfire damage\b|as extra fire/i.test(s)) return 'fire';
  if (/to level of all .*cold/i.test(s) || /\bcold damage\b|as extra cold/i.test(s)) return 'cold';
  if (/to level of all .*lightning/i.test(s) || /\blightning damage\b|as extra lightning/i.test(s)) return 'lightning';
  if (/to level of all .*chaos/i.test(s) || /\bchaos damage\b|as extra chaos/i.test(s)) return 'chaos';
  if (/to level of all .*physical/i.test(s) || /\bphysical damage\b|as extra physical/i.test(s)) return 'physical';
  if (/adds # to # .*damage to attacks/i.test(s)) return 'attack_flat';
  if (/more spell damage|increased spell damage|cast speed|critical.*spell/i.test(s)) return 'caster';
  if (/minion|allies in your presence|presence area/i.test(s)) return 'minion';
  if (/resistance/i.test(s)) return 'res';
  if (/maximum life/i.test(s)) return 'life';
  if (/maximum mana|mana regeneration/i.test(s)) return 'mana';
  if (/critical/i.test(s)) return 'crit';
  if (/attack speed|movement speed|skill speed/i.test(s)) return 'speed';
  if (/armour|evasion|energy shield|runic ward|deflection|block/i.test(s)) return 'defence';
  return null;
}

function scoreFamilyWeightAndRole(cls, shape, localTotal, isStepped) {
  const s = shape.toLowerCase();
  // Explicit filler / low-value mods
  if (/light radius|thorns|stun threshold|reduced attribute requirements|life regeneration per second|stun recovery|freeze threshold|ignite duration on you|bleeding duration on you/i.test(s) && cls !== 'Jewels') {
    return { classWeight: 18, roleHint: 'filler' };
  }
  if (/accuracy rating|life on kill|mana on kill|life per enemy killed|mana per enemy killed/i.test(s) && !/critical/i.test(s)) {
    return { classWeight: 22, roleHint: 'filler' };
  }

  // Stepped defining mods
  if (/to level of all .*skills?/i.test(s)) return { classWeight: 100, roleHint: 'defining' };
  if (cls === 'Boots' && /#% increased movement speed$/i.test(s)) return { classWeight: 100, roleHint: 'defining' };
  if (/additional (?:arrow|arrows|bolt|bolts|projectile|projectiles)/i.test(s)) return { classWeight: 98, roleHint: 'defining' };
  if (cls === 'Belts' && /charm slots?/i.test(s)) return { classWeight: 96, roleHint: 'defining' };
  if ((cls === 'Amulets' || cls === 'Body Armours' || cls === 'Sceptres') && /spirit$/i.test(s)) {
    return { classWeight: 95, roleHint: 'defining' };
  }

  // Class-specific defining & high-value supporting rules (grounded in Audit table)
  if (cls === 'Wands' || cls === 'Staves') {
    if (/(?:more|increased) (?:spell|fire|cold|lightning|chaos|physical) damage/i.test(s)) return { classWeight: 94, roleHint: 'defining' };
    if (/gain #% of damage as extra/i.test(s)) return { classWeight: 82, roleHint: 'supporting' };
    if (/cast speed|critical.*spell/i.test(s)) return { classWeight: 78, roleHint: 'supporting' };
    if (/maximum mana|infusion|exposure|curse|withered|decay/i.test(s)) return { classWeight: 56, roleHint: 'supporting' };
  }
  if (cls === 'Sceptres') {
    if (/allies in your presence.*damage|minions?.*damage|minion.*level/i.test(s)) return { classWeight: 94, roleHint: 'defining' };
    if (/allies in your presence|minion|presence area/i.test(s)) return { classWeight: 74, roleHint: 'supporting' };
  }
  if (cls === 'Foci') {
    if (localTotal === 'es' || /energy shield/i.test(s)) return { classWeight: 92, roleHint: 'defining' };
    if (/(?:more|increased) (?:spell|fire|cold|lightning|chaos) damage|cast speed|critical/i.test(s)) return { classWeight: 78, roleHint: 'supporting' };
    if (/resistance|maximum mana|recharge/i.test(s)) return { classWeight: 62, roleHint: 'supporting' };
  }
  if (cls === 'Quivers') {
    if (/damage with bow skills|bow skills/i.test(s)) return { classWeight: 92, roleHint: 'defining' };
    if (/adds # to # .*damage to attacks/i.test(s)) return { classWeight: 82, roleHint: 'supporting' };
    if (/attack speed|critical|projectile speed|pierce/i.test(s)) return { classWeight: 74, roleHint: 'supporting' };
  }
  if (ATTACK_WEAPONS.has(cls)) {
    if (localTotal === 'pdps' || localTotal === 'edps') return { classWeight: 92, roleHint: 'defining' };
    if (/#% increased elemental damage with attacks/i.test(s)) return { classWeight: 84, roleHint: 'supporting' };
    if (/critical damage bonus|critical hit chance|attack speed|gain #% of damage as extra/i.test(s)) return { classWeight: 76, roleHint: 'supporting' };
    if (/rage|glory|leech|stun|onslaught|bleed|poison|impale|blind/i.test(s)) return { classWeight: 52, roleHint: 'supporting' };
  }
  if (SHIELD_CLASSES.has(cls)) {
    if (localTotal === 'ar' || localTotal === 'ev' || localTotal === 'es' || localTotal === 'ward' || localTotal === 'defence' || localTotal === 'block') {
      return { classWeight: 90, roleHint: 'defining' };
    }
    if (/armour.*elemental|deflection|physical damage reduction|reduced.*critical|resistance|maximum life/i.test(s)) {
      return { classWeight: 76, roleHint: 'supporting' };
    }
  }
  if (cls === 'Helmets' || cls === 'Body Armours' || cls === 'Gloves' || cls === 'Boots') {
    if (localTotal === 'ar' || localTotal === 'ev' || localTotal === 'es' || localTotal === 'ward' || localTotal === 'defence') {
      return { classWeight: 88, roleHint: 'defining' };
    }
    if (cls === 'Gloves' && (/adds # to # .*damage to attacks|attack speed|critical/i.test(s))) {
      return { classWeight: 80, roleHint: 'supporting' };
    }
    if (/maximum life|resistance|rarity of items found|deflection|armour.*elemental|recharge/i.test(s)) {
      return { classWeight: 74, roleHint: 'supporting' };
    }
    if (/strength|dexterity|intelligence|all attributes/i.test(s)) return { classWeight: 56, roleHint: 'supporting' };
  }
  if (cls === 'Rings') {
    if (/adds # to # .*damage to attacks/i.test(s)) return { classWeight: 88, roleHint: 'defining' };
    if (/#% increased (?:fire|cold|lightning|chaos) damage|cast speed/i.test(s)) return { classWeight: 84, roleHint: 'defining' };
    if (/maximum life|maximum mana|resistance|rarity of items found|all attributes|strength|dexterity|intelligence|leech/i.test(s)) {
      return { classWeight: 72, roleHint: 'supporting' };
    }
  }
  if (cls === 'Amulets') {
    if (/spell damage|critical|energy shield|maximum life|rarity of items found|resistance|attributes|mana|recoup/i.test(s)) {
      return { classWeight: 76, roleHint: 'supporting' };
    }
  }
  if (cls === 'Belts') {
    if (/maximum life|flask charges|flask.*recovery/i.test(s)) return { classWeight: 86, roleHint: 'defining' };
    if (/resistance|charm|armour|strength/i.test(s)) return { classWeight: 70, roleHint: 'supporting' };
  }
  if (cls === 'Jewels') {
    // Every line on a jewel matters!
    if (/maximum energy shield|maximum life|critical|damage|attack speed|cast speed|movement speed|minion|ailment|duration|area|penetration|cooldown|projectile|curse|block|armour|evasion|resistance|spirit|wither|shock|freeze|ignite|bleed|poison/i.test(s)) {
      return { classWeight: 80, roleHint: 'supporting' };
    }
    return { classWeight: 60, roleHint: 'supporting' };
  }

  if (isStepped) return { classWeight: 85, roleHint: 'defining' };
  if (/maximum life|maximum energy shield|resistance|rarity of items found|damage|critical|speed/i.test(s)) {
    return { classWeight: 64, roleHint: 'supporting' };
  }
  return { classWeight: 42, roleHint: 'secondary' };
}

function parseArgs(argv) {
  const out = {
    sources: '',
    repoeSha: 'a81cb43314612d1f577f0ad08f413cc8a6f92f64',
    repoeDate: '2026-12-24T12:37:58Z',
    sidekickSha: '7b9dce288bbfcb5138f752be57651735d9d3767f',
    outDir: path.join(ROOT, 'hub', 'pricer-data'),
  };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--sources' && argv[i + 1]) out.sources = argv[++i];
    else if (a === '--repoe-sha' && argv[i + 1]) out.repoeSha = argv[++i];
    else if (a === '--repoe-date' && argv[i + 1]) out.repoeDate = argv[++i];
    else if (a === '--sidekick-sha' && argv[i + 1]) out.sidekickSha = argv[++i];
    else if (a === '--out-dir' && argv[i + 1]) out.outDir = path.resolve(argv[++i]);
  }
  if (!out.sources) {
    throw new Error('Missing --sources <dir> pointing to downloaded MIT RePoE & Sidekick files.');
  }
  return out;
}

function buildAll(opts) {
  const src = path.resolve(opts.sources);
  const repoeBasePath = path.join(src, 'repoe', 'base_items.json');
  const repoeModsPath = path.join(src, 'repoe', 'mods.json');
  const repoeByBasePath = path.join(src, 'repoe', 'mods_by_base.json');
  const repoeLicPath = path.join(src, 'repoe', 'LICENSE');
  const skTradeStatsPath = path.join(src, 'sidekick', 'trade-stats.json');
  const skStatsPath = path.join(src, 'sidekick', 'stats.json');
  const skLicPath = path.join(src, 'sidekick', 'LICENSE');

  const bases = JSON.parse(fs.readFileSync(repoeBasePath, 'utf8'));
  const mods = JSON.parse(fs.readFileSync(repoeModsPath, 'utf8'));
  const byBase = JSON.parse(fs.readFileSync(repoeByBasePath, 'utf8'));
  const tradeStats = JSON.parse(fs.readFileSync(skTradeStatsPath, 'utf8'));
  const skStats = JSON.parse(fs.readFileSync(skStatsPath, 'utf8'));

  const lookup = buildTradeStatLookup(tradeStats);

  const classesOut = {};
  const byStatId = {};
  let totalClassFamilies = 0;
  let matchedClassFamilies = 0;

  for (const [cls, category] of Object.entries(CLASS_CATEGORIES)) {
    const classData = byBase[cls];
    if (!classData) continue;
    const famMap = new Map();
    const ilvlGateSet = new Set();

    for (const v of Object.values(classData)) {
      const released = (v.bases || []).filter((id) => bases[id]?.release_state === 'released');
      if (!released.length) continue;
      for (const side of ['prefix', 'suffix']) {
        for (const [group, tiersObj] of Object.entries(v.mods?.[side] || {})) {
          for (const [modId, reqLevel] of Object.entries(tiersObj || {})) {
            const mod = mods[modId];
            if (!mod || !mod.text) continue;
            if (cls !== 'Jewels' && mod.domain !== 'desecrated' && reqLevel >= 74) {
              ilvlGateSet.add(Number(reqLevel));
            }
            const shape = normalizeShape(mod.text);
            const famKey = `${side}|${group}|${shape}`;
            let fam = famMap.get(famKey);
            if (!fam) {
              fam = {
                key: famKey,
                side,
                group,
                domain: mod.domain || 'item',
                shape,
                rawTexts: new Set(),
                tiersMap: new Map(),
              };
              famMap.set(famKey, fam);
            }
            fam.rawTexts.add(mod.text);
            const range = extractModRollRange(mod);
            const tierKey = `${reqLevel}|${modId}`;
            if (!fam.tiersMap.has(tierKey)) {
              fam.tiersMap.set(tierKey, {
                reqLevel: Number(reqLevel),
                min: range.min,
                max: range.max,
                name: mod.name || '',
              });
            }
          }
        }
      }
    }

    const families = [];
    const sortedFams = [...famMap.values()].sort((a, b) => a.key.localeCompare(b.key));
    for (const fam of sortedFams) {
      totalClassFamilies += 1;
      const preferPrefix = fam.domain === 'desecrated' ? 'desecrated' : 'explicit';
      const isLocalCandidate = ATTACK_WEAPONS.has(cls) || ARMOUR_CLASSES.has(cls);
      let statIds = [];
      for (const rawText of fam.rawTexts) {
        statIds = lookup.matchText(rawText, { preferPrefix, isLocalCandidate });
        if (statIds.length) break;
      }
      if (!statIds.length) {
        statIds = lookup.matchText(fam.shape, { preferPrefix, isLocalCandidate });
      }
      if (statIds.length) matchedClassFamilies += 1;

      // Deduplicate & sort tiers descending (highest max roll / reqLevel = Tier 1)
      const byReqAndRange = new Map();
      for (const t of fam.tiersMap.values()) {
        const k = `${t.reqLevel}|${t.min}|${t.max}`;
        if (!byReqAndRange.has(k)) byReqAndRange.set(k, t);
      }
      const tiersSorted = [...byReqAndRange.values()].sort(
        (a, b) => b.max - a.max || b.min - a.min || b.reqLevel - a.reqLevel
      );
      const tiers = tiersSorted.map((t, idx) => ({
        tier: idx + 1,
        reqLevel: t.reqLevel,
        min: t.min,
        max: t.max,
      }));
      const minRoll = tiers.reduce((acc, t) => Math.min(acc, t.min), Infinity);
      const maxRoll = tiers.reduce((acc, t) => Math.max(acc, t.max), -Infinity);

      const localTotal = detectLocalTotal(cls, fam.shape);
      const isStepped = detectStepped(cls, fam.shape);
      const synergyTag = detectSynergyTag(cls, fam.shape);
      const { classWeight, roleHint } = scoreFamilyWeightAndRole(cls, fam.shape, localTotal, isStepped);

      const famIndex = families.length;
      const row = {
        side: fam.side,
        group: fam.group,
        domain: fam.domain,
        shape: fam.shape,
        statIds,
        classWeight,
        roleHint,
        isStepped,
        localTotal,
        synergyTag,
        minRoll: Number.isFinite(minRoll) ? minRoll : 0,
        maxRoll: Number.isFinite(maxRoll) ? maxRoll : 0,
        tiers,
      };
      families.push(row);

      for (const sid of statIds) {
        if (!byStatId[sid]) {
          byStatId[sid] = {
            shape: fam.shape,
            domain: fam.domain,
            isStepped,
            synergyTag,
            defaultWeight: classWeight,
            classes: {},
          };
        }
        // Prefer standalone (1-stat) families over multi-stat hybrids; break ties by highest class weight
        const prevIdx = byStatId[sid].classes[cls];
        const prevFam = prevIdx !== undefined ? families[prevIdx] : null;
        const curIsSingle = statIds.length === 1;
        const prevIsSingle = prevFam ? prevFam.statIds.length === 1 : false;
        if (
          prevIdx === undefined ||
          (curIsSingle && !prevIsSingle) ||
          (curIsSingle === prevIsSingle && prevFam.classWeight < classWeight)
        ) {
          byStatId[sid].classes[cls] = famIndex;
        }
        if (classWeight > byStatId[sid].defaultWeight) byStatId[sid].defaultWeight = classWeight;
        if (isStepped) byStatId[sid].isStepped = true;
      }
    }

    const ilvlGates = cls === 'Jewels' ? [] : [...ilvlGateSet].sort((a, b) => b - a).slice(0, 6);
    classesOut[cls] = { category, ilvlGates, families };
  }

  // Special-source Trade stat IDs (Locked Forgemarks, Unrevealed Forgemarks, Bloodforged, Desecrated, Corruption implicits, Granted skills)
  const lockedForgemarkIds = tradeStats
    .filter((s) => /^fractured\.forgemarked(?:\||$)/i.test(s.id))
    .map((s) => s.id)
    .sort();
  const unrevealedForgemarkIds = tradeStats
    .filter((s) => /^explicit\.forgemarked(?:\||$)/i.test(s.id))
    .map((s) => ({ id: s.id, text: s.text }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const grantedSkillStatIds = tradeStats
    .filter((s) => /^skill\./i.test(s.id) || /^Grants Skill:/i.test(s.text || ''))
    .map((s) => s.id)
    .sort();

  const bloodforgedStatIds = [];
  const corruptionImplicitStatIds = [];
  const seenBlood = new Set();
  const seenCorr = new Set();

  for (const mod of Object.values(mods)) {
    if (!mod?.text) continue;
    if (mod.domain === 'conquerors') {
      const ids = lookup.matchText(mod.text, { preferPrefix: 'explicit' });
      for (const id of ids) {
        if (!seenBlood.has(id)) {
          seenBlood.add(id);
          bloodforgedStatIds.push(id);
        }
        if (!byStatId[id]) {
          byStatId[id] = {
            shape: normalizeShape(mod.text),
            domain: 'conquerors',
            isStepped: false,
            synergyTag: 'bloodforged',
            defaultWeight: 82,
            classes: {},
          };
        }
      }
    } else if (mod.generation_type === 'corrupted' && mod.domain === 'item') {
      const ids = lookup.matchText(mod.text, { preferPrefix: 'enchant' });
      for (const id of ids) {
        if (!seenCorr.has(id)) {
          seenCorr.add(id);
          corruptionImplicitStatIds.push(id);
        }
        if (!byStatId[id]) {
          byStatId[id] = {
            shape: normalizeShape(mod.text),
            domain: 'corrupted_implicit',
            isStepped: /socket|level|arrow|charm/i.test(mod.text),
            synergyTag: 'corruption',
            defaultWeight: 74,
            classes: {},
          };
        }
      }
    } else if (mod.domain === 'desecrated' && (mod.generation_type === 'prefix' || mod.generation_type === 'suffix')) {
      const ids = lookup.matchText(mod.text, { preferPrefix: 'desecrated' });
      for (const id of ids) {
        if (!byStatId[id]) {
          byStatId[id] = {
            shape: normalizeShape(mod.text),
            domain: 'desecrated',
            isStepped: /level|movement speed|additional arrow|charm|spirit$/i.test(mod.text),
            synergyTag: detectSynergyTag('', normalizeShape(mod.text)),
            defaultWeight: 70,
            classes: {},
          };
        }
      }
    }
  }
  bloodforgedStatIds.sort();
  corruptionImplicitStatIds.sort();

  const tableOut = {
    schemaVersion: 1,
    summary: {
      classCount: Object.keys(classesOut).length,
      totalClassFamilies,
      matchedClassFamilies,
      totalIndexedStatIds: Object.keys(byStatId).length,
      lockedForgemarkCount: lockedForgemarkIds.length,
      bloodforgedStatCount: bloodforgedStatIds.length,
      corruptionImplicitStatCount: corruptionImplicitStatIds.length,
      grantedSkillStatCount: grantedSkillStatIds.length,
    },
    classes: classesOut,
    byStatId,
    specialIds: {
      lockedForgemarkIds,
      unrevealedForgemarkIds,
      bloodforgedStatIds,
      corruptionImplicitStatIds,
      grantedSkillStatIds,
    },
  };

  // Build data/anoint-recipes.json (954 notables from MIT Sidekick stats.json + RePoE base_items.json)
  const notables = {};
  let anointRecipeCount = 0;
  for (const row of skStats) {
    if (!Array.isArray(row?.recipe) || !row.recipe.length || row.negate) continue;
    const rawText = String(row.text || '').trim();
    const notableName = rawText.replace(/^Allocates\s+/i, '').trim();
    if (!notableName) continue;
    const emotionNames = row.recipe.map((metaId) => bases[metaId]?.name || metaId);
    const enchantTradeId = (row.tradeIds || []).find((id) => String(id).startsWith('enchant.')) || null;
    const optionMatch = enchantTradeId ? String(enchantTradeId).match(/\|(\d+)$/) : null;
    const normKey = notableName.toLowerCase();
    if (!notables[normKey]) {
      notables[normKey] = {
        name: notableName,
        recipe: emotionNames,
        enchantStatId: enchantTradeId ? enchantTradeId.split('|')[0] : 'enchant.stat_2954116742',
        optionId: optionMatch ? Number(optionMatch[1]) : null,
      };
      anointRecipeCount += 1;
    } else {
      notables[normKey].ambiguous = true;
      if (!Array.isArray(notables[normKey].altRecipes)) notables[normKey].altRecipes = [];
      notables[normKey].altRecipes.push({
        recipe: emotionNames,
        optionId: optionMatch ? Number(optionMatch[1]) : null,
      });
    }
  }
  const sortedNotables = Object.fromEntries(
    Object.keys(notables).sort().map((k) => [k, notables[k]])
  );
  const anointsOut = {
    schemaVersion: 1,
    count: anointRecipeCount,
    notables: sortedNotables,
  };

  fs.mkdirSync(opts.outDir, { recursive: true });
  const tablePath = path.join(opts.outDir, 'pricer-mod-table.json');
  const anointPath = path.join(opts.outDir, 'anoint-recipes.json');
  const provPath = path.join(opts.outDir, 'pricer-mod-table.provenance.json');
  const outRePoELic = path.join(opts.outDir, 'LICENSE_RePoE.txt');
  const outSidekickLic = path.join(opts.outDir, 'LICENSE_Sidekick.txt');

  const tableJson = JSON.stringify(tableOut) + '\n';
  const anointJson = JSON.stringify(anointsOut) + '\n';
  fs.writeFileSync(tablePath, tableJson, 'utf8');
  fs.writeFileSync(anointPath, anointJson, 'utf8');

  const repoeLicText = fs.readFileSync(repoeLicPath, 'utf8').replace(/\r\n/g, '\n').trim() + '\n';
  const sidekickLicText = fs.readFileSync(skLicPath, 'utf8').replace(/\r\n/g, '\n').trim() + '\n';
  fs.writeFileSync(outRePoELic, repoeLicText, 'utf8');
  fs.writeFileSync(outSidekickLic, sidekickLicText, 'utf8');

  const provenance = {
    schemaVersion: 1,
    generatedBy: 'scripts/build-pricer-mod-table.js',
    licensePolicy: 'MIT-only derived data tables; zero AGPL/GPL code or data.',
    sources: {
      repoe: {
        name: 'RePoE PoE 2 Export (repoe-fork/poe2)',
        repository: 'https://github.com/repoe-fork/poe2',
        license: 'MIT',
        licenseFile: 'hub/pricer-data/LICENSE_RePoE.txt',
        commitSha: opts.repoeSha,
        exportDate: opts.repoeDate,
        files: {
          'base_items.min.json': { sha256: sha256File(repoeBasePath) },
          'mods.min.json': { sha256: sha256File(repoeModsPath) },
          'mods_by_base.min.json': { sha256: sha256File(repoeByBasePath) },
        },
      },
      sidekick: {
        name: 'Sidekick PoE 2 Trade Stats (Sidekick-Poe/Sidekick)',
        repository: 'https://github.com/Sidekick-Poe/Sidekick',
        license: 'MIT',
        licenseFile: 'hub/pricer-data/LICENSE_Sidekick.txt',
        commitSha: opts.sidekickSha,
        files: {
          'data/poe2/en/trade-stats.json': { sha256: sha256File(skTradeStatsPath) },
          'data/poe2/en/stats.json': { sha256: sha256File(skStatsPath) },
        },
      },
    },
    outputs: {
      'hub/pricer-data/pricer-mod-table.json': {
        sha256: sha256Buffer(Buffer.from(tableJson, 'utf8')),
        bytes: Buffer.byteLength(tableJson, 'utf8'),
        summary: tableOut.summary,
      },
      'hub/pricer-data/anoint-recipes.json': {
        sha256: sha256Buffer(Buffer.from(anointJson, 'utf8')),
        bytes: Buffer.byteLength(anointJson, 'utf8'),
        count: anointRecipeCount,
      },
      'hub/pricer-data/LICENSE_RePoE.txt': {
        sha256: sha256Buffer(Buffer.from(repoeLicText, 'utf8')),
        bytes: Buffer.byteLength(repoeLicText, 'utf8'),
      },
      'hub/pricer-data/LICENSE_Sidekick.txt': {
        sha256: sha256Buffer(Buffer.from(sidekickLicText, 'utf8')),
        bytes: Buffer.byteLength(sidekickLicText, 'utf8'),
      },
    },
  };
  fs.writeFileSync(provPath, JSON.stringify(provenance, null, 2) + '\n', 'utf8');

  console.log(JSON.stringify({
    summary: tableOut.summary,
    anointRecipeCount,
    tableBytes: Buffer.byteLength(tableJson, 'utf8'),
    anointBytes: Buffer.byteLength(anointJson, 'utf8'),
  }, null, 2));
}

if (require.main === module) {
  buildAll(parseArgs(process.argv));
}

module.exports = { buildAll, normalizeShape, normalizeStatLookupKey, CLASS_CATEGORIES };

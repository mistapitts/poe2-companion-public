'use strict';

// Layer 2: Path of Exile 2 (1.0+) specific mechanics, config switch labels,
// multi-source stack patterns, and the 252 patch-changed notables/keystones.
// Kept strictly separate from Layer 1 (hub/coach-genius-layer1.js).

const changedPassivesData = require('./poe2-changed-passives-10.json');

const CHANGED_PASSIVES_BY_NAME = new Map(
  changedPassivesData.map((entry) => [String(entry.name || '').trim().toLowerCase(), entry]),
);

const POE2_SWITCH_MAP = Object.freeze({
  conditionShapeshifted: { label: 'Currently Shapeshifted?', mechanic: 'Shapeshifting' },
  conditionEnemyFrozen: { label: 'Is the enemy Frozen?', mechanic: 'Freeze' },
  companionInPresence: { label: 'Is a Companion in your Presence?', mechanic: 'Companions / Presence' },
  conditionLowLife: { label: 'Are you always on Low Life?', mechanic: 'Low Life' },
  conditionEnemyIgnited: { label: 'Is the enemy Ignited?', mechanic: 'Ignite' },
  multiplierRage: { label: 'Rage:', mechanic: 'Rage' },
  conditionSurrounded: { label: 'Are you surrounded?', mechanic: 'Surrounded' },
  conditionEnemyShocked: { label: 'Is the enemy Shocked?', mechanic: 'Shock' },
  conditionEnemyRareOrUnique: { label: 'Is the enemy Rare?', mechanic: 'Enemy rarity' },
  conditionUsingFlask: { label: 'Do you have a Flask active?', mechanic: 'Flask use' },
  conditionMoving: { label: 'Are you always moving?', mechanic: 'Moving' },
  conditionEnemyChilled: { label: 'Is the enemy Chilled?', mechanic: 'Chill' },
  conditionEnemyBleeding: { label: 'Is the enemy Bleeding?', mechanic: 'Bleeding' },
  conditionStationary: { label: 'Time spent stationary', mechanic: 'Stationary' },
  enemyDistance: { label: 'Distance to enemy:', mechanic: 'Distance' },
  conditionEmpowered: { label: 'Is the skill Empowered?', mechanic: 'Empowered skills' },
  useFrenzyCharges: { label: 'Do you use Frenzy Charges?', mechanic: 'Frenzy Charges' },
  usePowerCharges: { label: 'Do you use Power Charges?', mechanic: 'Power Charges' },
  useEnduranceCharges: { label: 'Do you use Endurance Charges?', mechanic: 'Endurance Charges' },
  conditionHaveTotem: { label: 'Do you have a Totem summoned?', mechanic: 'Totems' },
  conditionSprinting: { label: 'Are you Sprinting?', mechanic: 'Sprinting' },
  conditionKilledRecently: { label: 'Have you Killed Recently?', mechanic: 'Recently' },
  conditionBeenHitRecently: { label: 'Have you been Hit Recently?', mechanic: 'Recently' },
  conditionCritRecently: { label: 'Have you Crit Recently?', mechanic: 'Critical Hits / Recently' },
  conditionCritInPast8Sec: { label: 'Have you Crit in the past 8s?', mechanic: 'Critical Hits / Timing' },
  conditionEnemyBlinded: { label: 'Is the enemy Blinded?', mechanic: 'Blind' },
  conditionEnemyImmobilised: { label: 'Is the enemy Immobilised?', mechanic: 'Immobilised' },
  conditionEnemyCursed: { label: 'Is the enemy Cursed?', mechanic: 'Curses' },
  conditionEnemyArmourBroken: { label: 'Is enemy Armour Broken?', mechanic: 'Armour Break' },
  conditionEnemyDazed: { label: 'Is the enemy Dazed?', mechanic: 'Daze' },
  conditionEnemyPinned: { label: 'Is the enemy Pinned?', mechanic: 'Pinned' },
  conditionEnemyHeavyStunned: { label: 'Is the enemy Heavy Stunned?', mechanic: 'Heavy Stun' },
  conditionEnemyLowLife: { label: 'Is the enemy on Low Life?', mechanic: 'Low Life' },
  conditionEnemyUndead: { label: 'Is the enemy Undead?', mechanic: 'Enemy type' },
  conditionEnemyDemon: { label: 'Is the enemy a Demon?', mechanic: 'Enemy type' },
  conditionEnemyHighAlert: { label: 'Is the enemy on High Alert?', mechanic: 'Stealth / High Alert' },
  conditionInStealth: { label: 'Are you in Stealth?', mechanic: 'Stealth' },
  conditionParrying: { label: 'Are you Parrying?', mechanic: 'Parrying' },
  conditionReadied: { label: 'Are you Readied?', mechanic: 'Ready Stance' },
  conditionChannelling: { label: 'Are you Channelling?', mechanic: 'Channelling' },
  conditionFullLife: { label: 'Are you always on Full Life?', mechanic: 'Full Life' },
  conditionLowMana: { label: 'Are you always on Low Mana?', mechanic: 'Low Mana' },
  conditionFullMana: { label: 'Are you always on Full Mana?', mechanic: 'Full Mana' },
  conditionFullEnergyShield: { label: 'Are you always on Full Energy Shield?', mechanic: 'Full ES' },
  conditionUsingLifeFlask: { label: 'Do you have a Life Flask active?', mechanic: 'Life Flask' },
  conditionUsingManaFlask: { label: 'Do you have a Mana Flask active?', mechanic: 'Mana Flask' },
  conditionUsedLifeFlaskInPast8Sec: { label: 'Used a Life Flask in past 8 Seconds?', mechanic: 'Life Flask' },
  conditionUsedManaFlaskInPast8Sec: { label: 'Used a Mana Flask in past 8 Seconds?', mechanic: 'Mana Flask' },
  conditionBlockedRecently: { label: 'Have you Blocked Recently?', mechanic: 'Block' },
  conditionLeeching: { label: 'Are you Leeching?', mechanic: 'Leech' },
  conditionCollectedRemnantRecently: { label: 'Collected a Remnant Recently?', mechanic: 'Remnants' },
  conditionInfusionConsumedRecently: { label: 'Infusion consumed recently?', mechanic: 'Infusions' },
  multiplierNearbyEnemies: { label: '# of nearby Enemies:', mechanic: 'Nearby enemies' },
  multiplierMinionsInPresence: { label: '# of Minions in your Presence:', mechanic: 'Minions / Presence' },
  multiplierImpalesOnEnemy: { label: '# of Impales on enemy (if not maximum):', mechanic: 'Impale' },
  multiplierWarcryUsedRecently: { label: '# of Warcries Used Recently:', mechanic: 'Warcries' },
  multiplierDifferentWarcryUsedRecently: { label: '# of different Warcries Used Recently:', mechanic: 'Warcries' },
  multiplierNonInstantSpellCastRecently: { label: '# of Non-Instant Spells Cast Recently:', mechanic: 'Spell variety' },
  multiplierNonInstantAttackUsedRecently: { label: '# of Non-Instant Attacks Used Recently:', mechanic: 'Attack variety' },
});

const POE2_STACK_PATTERNS = Object.freeze([
  { id: 'duration', label: 'Skill Effect Duration', pattern: /\bskill effect duration\b|\bduration\b/i },
  { id: 'cooldown', label: 'Cooldown Recovery / Uses', pattern: /\bcooldown\b/i },
  { id: 'curses', label: 'Curses', pattern: /\bcurse(?:s|d)?\b|\bhex\b/i },
  { id: 'warcries', label: 'Warcries', pattern: /\bwarcry|warcries\b/i },
  { id: 'armour_break', label: 'Armour Break', pattern: /\barmour break\b|\bbroken armour\b|\bbreak(?:ing)? armour\b/i },
  { id: 'impale', label: 'Impale', pattern: /\bimpale(?:s|d)?\b/i },
  { id: 'block', label: 'Block', pattern: /\bblock(?:ing|ed)?\b/i },
  { id: 'remnants', label: 'Remnants / Infusions', pattern: /\bremnant(?:s)?\b|\binfusion(?:s)?\b/i },
  { id: 'minions', label: 'Minions / Companions', pattern: /\bminion(?:s)?\b|\bcompanion(?:s)?\b|\brevive\b/i },
  { id: 'totems', label: 'Totems / Ballistas', pattern: /\btotem(?:s)?\b|\bballista(?:s)?\b/i },
  { id: 'charges', label: 'Charges', pattern: /\b(?:frenzy|power|endurance) charge(?:s)?\b/i },
  { id: 'rage', label: 'Rage', pattern: /\brage\b/i },
  { id: 'banners', label: 'Banners / Glory', pattern: /\bbanner(?:s)?\b|\bglory\b/i },
]);

function describeSwitchForPoe2(switchVar) {
  const key = String(switchVar || '').trim();
  if (!key) return null;
  return POE2_SWITCH_MAP[key] || null;
}

function findChangedPassives(passiveNames = []) {
  const out = [];
  const seen = new Set();
  for (const rawName of (Array.isArray(passiveNames) ? passiveNames : [])) {
    const clean = String(rawName || '').trim();
    const key = clean.toLowerCase();
    if (!key || seen.has(key)) continue;
    const hit = CHANGED_PASSIVES_BY_NAME.get(key);
    if (hit) {
      seen.add(key);
      out.push(hit);
    }
  }
  return out;
}

function detectActiveStacks(passiveLines = []) {
  const counts = new Map();
  for (const rawLine of (Array.isArray(passiveLines) ? passiveLines : [])) {
    const text = String(rawLine || '');
    if (!text) continue;
    for (const def of POE2_STACK_PATTERNS) {
      if (def.pattern.test(text)) {
        counts.set(def.id, (counts.get(def.id) || 0) + 1);
      }
    }
  }
  return POE2_STACK_PATTERNS
    .filter((def) => (counts.get(def.id) || 0) >= 2)
    .map((def) => ({ id: def.id, label: def.label, count: counts.get(def.id) }));
}

function summarizeLayer2Context({ build = null, lab = null } = {}) {
  const lines = [];
  const allocatedNames = [];
  const seenAllocated = new Set();
  const passiveModLines = [];
  const addAllocated = (rawName, stats) => {
    const clean = String(rawName || '').trim();
    const key = clean.toLowerCase();
    if (!key || seenAllocated.has(key)) return;
    seenAllocated.add(key);
    allocatedNames.push(clean);
    for (const st of (Array.isArray(stats) ? stats : [])) passiveModLines.push(st);
  };

  for (const row of [
    ...(Array.isArray(lab?.allocatedPassives) ? lab.allocatedPassives : []),
    ...(Array.isArray(lab?.respecWins) ? lab.respecWins : []),
    ...(Array.isArray(lab?.explainedQuietPassives) ? lab.explainedQuietPassives : []),
    ...(Array.isArray(lab?.bridgeNodes) ? lab.bridgeNodes : []),
  ]) {
    if (row?.name) addAllocated(row.name, row.stats);
  }
  for (const node of [
    ...(Array.isArray(build?.allocatedPassiveNames) ? build.allocatedPassiveNames : []),
    ...(Array.isArray(build?.passiveNodes) ? build.passiveNodes : []),
  ]) {
    if (typeof node === 'string' && !/^\d+$/.test(node.trim())) addAllocated(node, []);
    else if (node && typeof node === 'object' && node.name) addAllocated(node.name, node.stats);
  }

  const changed = findChangedPassives(allocatedNames);
  if (changed.length) {
    lines.push(
      `PoE 2 1.0 Patch-Changed Passives Present (${changed.length}): ${changed
        .slice(0, 8)
        .map((c) => `${c.name} (${c.kind}: ${c.after})`)
        .join(' | ')}`,
    );
  }

  const stacks = Array.isArray(lab?.activeStacks) && lab.activeStacks.length
    ? lab.activeStacks
    : detectActiveStacks(passiveModLines);
  if (stacks.length) {
    lines.push(
      `Active Multi-Source Stacks: ${stacks.map((s) => `${s.label} (${s.count})`).join(', ')}`,
    );
  }

  if (lab?.coachFixes) {
    const cf = lab.coachFixes;
    lines.push(
      `PoB2 In-Memory Coach Fixes: applied=${(cf.applied || []).length}, included=${(cf.included || []).length}, skipped=${(cf.skipped || []).length}`,
    );
  }

  return lines;
}

module.exports = {
  POE2_CHANGED_PASSIVES_252: changedPassivesData,
  POE2_SWITCH_MAP,
  POE2_STACK_PATTERNS,
  describeSwitchForPoe2,
  findChangedPassives,
  detectActiveStacks,
  summarizeLayer2Context,
};

// New callers can use the versioned adapter without changing older helper calls.
module.exports.gamePack = require("./coach-packs/poe2-1.0").pack;

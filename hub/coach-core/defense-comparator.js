'use strict';

const { rows } = require('./pack-contract');
const finite = Number.isFinite;
const number = (a, b) => finite(a) ? a : finite(b) ? b : null;

function evaluateDefense(input = {}) {
  const hits = input.maxHitByType || input.maxHit || {};
  const maxHit = Object.fromEntries(Object.entries(hits).filter(([, v]) => finite(v) && v >= 0));
  const weakest = Object.entries(maxHit).sort(([a,av],[b,bv]) => av-bv || a.localeCompare(b))[0];
  return {
    maxHit, weakestHit: weakest ? { type: weakest[0], value: weakest[1] } : null,
    avoidance: { evasion: number(input.avoidance?.evasion, input.evadeChance),
      block: number(input.avoidance?.block, input.blockChance), deflection: number(input.avoidance?.deflection, input.deflectChance),
      landingHits: number(input.avoidance?.landingHits, input.landingHits) },
    recovery: { regeneration: number(input.recovery?.regeneration, input.netRegen), leech: number(input.recovery?.leech, input.leech),
      recharge: number(input.recovery?.recharge, input.recharge) },
    control: { stun: number(input.control?.stun, input.stunChance), ailment: number(input.control?.ailment, input.ailmentChance),
      slow: number(input.control?.slow, input.slowEffect) },
    ehp: number(input.ehp,input.effectiveHitPool), timeToKill: number(input.timeToKill), survivalTime: number(input.survivalTime),
  };
}
function compareDefense(before, after) {
  const base = evaluateDefense(before), next = evaluateDefense(after);
  const declines = Object.keys(base.maxHit).filter(k => Object.hasOwn(next.maxHit, k) && next.maxHit[k] < base.maxHit[k]);
  return { before: base, after: next, declines, divergence: declines.length > 0 && base.ehp != null && next.ehp > base.ehp,
    survivesFight: next.timeToKill == null || next.survivalTime == null ? null : next.survivalTime >= next.timeToKill };
}
function rankWeakestFirst(baseline, candidates) {
  const base = evaluateDefense(baseline);
  const key = base.weakestHit?.type;
  return candidates.map(entry => ({ ...entry, comparison: compareDefense(baseline, entry.after) }))
    .sort((a,b) => (b.comparison.after.maxHit[key] ?? -1) - (a.comparison.after.maxHit[key] ?? -1)
      || (b.comparison.after.weakestHit?.value ?? -1) - (a.comparison.after.weakestHit?.value ?? -1));
}
function compareBossBenchmarks(pack, input, encounter) {
  const build = evaluateDefense(input);
  return rows(pack.bossBenchmarks, 'benchmarks').filter(row => !encounter || row.encounter === encounter || row.id === encounter).map(row => {
    const red = row.redFlash === true;
    const landing = red ? { block: false, evasion: false, deflection: null } :
      { block: row.blockable === true, evasion: row.evadable === true, deflection: row.deflectionVerified === true ? true : null };
    const physicalThreshold = row.rawHitCeiling;
    const groups = pack.bossBenchmarks?.damageGroups;
    const group = groups && Object.hasOwn(groups, row.damageType) ? groups[row.damageType] : null;
    const types = Array.isArray(group) && group.length ? group : [row.damageType];
    const capacities = types.map(t => build.maxHit[t]).filter(finite);
    const capacity = capacities.length === types.length ? Math.min(...capacities) : null;
    // Maximum hit tolerances are raw-hit capacity. Do not compare them to damage taken after mitigation.
    const coversModel = row.dodgeMandatory ? false : !finite(capacity) || !finite(physicalThreshold) ? null : capacity >= physicalThreshold;
    return { ...row, provenance: row.provenance, landing, capacity, coversModel, testedSafe: false };
  });
}
module.exports = { evaluateDefense, compareDefense, rankWeakestFirst, compareBossBenchmarks };

'use strict';

// Layer 1: Game-agnostic Build Coach reasoning engine.
// Contains ZERO game-specific item, skill, passive, ascendancy, or switch names
// so the same evaluation and honest-explanation rules transfer cleanly across games.

const HONEST_ZERO_REASONS = Object.freeze({
  STATE_OFF: 'state_off',
  MOVES_OTHER_STAT_OR_SKILL: 'moves_other_stat_or_skill',
  UNREAD_TEXT: 'unread_pob2_text',
  STACK_OR_LOCATION: 'stack_or_location',
  NO_EFFECT_FOUND: 'no_effect_found',
});

const ZERO_REASON_PRIORITY = Object.freeze({
  [HONEST_ZERO_REASONS.NO_EFFECT_FOUND]: 0,
  [HONEST_ZERO_REASONS.STATE_OFF]: 1,
  [HONEST_ZERO_REASONS.MOVES_OTHER_STAT_OR_SKILL]: 2,
  [HONEST_ZERO_REASONS.UNREAD_TEXT]: 3,
  [HONEST_ZERO_REASONS.STACK_OR_LOCATION]: 4,
});

function finiteNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function comparePassivesDeterministic(a, b) {
  const pa = ZERO_REASON_PRIORITY[a?.zeroReason] ?? 9;
  const pb = ZERO_REASON_PRIORITY[b?.zeroReason] ?? 9;
  if (pa !== pb) return pa - pb;
  const da = finiteNumber(a?.dpsLossPct, 0);
  const db = finiteNumber(b?.dpsLossPct, 0);
  if (da !== db) return da - db;
  const ea = finiteNumber(a?.ehpLossPct, 0);
  const eb = finiteNumber(b?.ehpLossPct, 0);
  if (ea !== eb) return ea - eb;
  return String(a?.name || '').localeCompare(String(b?.name || ''));
}

function classifyQuietPassive(passive = {}) {
  const points = Math.max(1, Math.floor(finiteNumber(passive.points, 1)));
  const isBridge = Boolean(passive.isBridge || passive.disconnectsBranch || points > 1);
  if (isBridge) {
    return {
      zeroReason: HONEST_ZERO_REASONS.STACK_OR_LOCATION,
      zeroReasonDetail: passive.zeroReasonDetail
        || `Pathing bridge (${points} pts): removing it disconnects other passives behind it.`,
      needsPlayerConfirmation: false,
      isBridge: true,
      disconnectsBranch: true,
    };
  }

  const explicit = String(passive.zeroReason || '');
  if (Object.values(HONEST_ZERO_REASONS).includes(explicit)) {
    const needsPlayerConfirmation = explicit === HONEST_ZERO_REASONS.NO_EFFECT_FOUND;
    const defaultDetails = {
      [HONEST_ZERO_REASONS.STATE_OFF]: passive.stateLabel
        ? `Inactive calculation toggle: ${passive.stateLabel}.`
        : 'Depends on a conditional state that is currently switched off.',
      [HONEST_ZERO_REASONS.MOVES_OTHER_STAT_OR_SKILL]:
        'Affects another stat, another active skill, minion stats, or a defense dimension outside headline DPS/EHP.',
      [HONEST_ZERO_REASONS.UNREAD_TEXT]:
        'Contains a modifier line the calculator could not fully read.',
      [HONEST_ZERO_REASONS.STACK_OR_LOCATION]:
        'Part of a multi-source stack, special socket/anoint placement, or structural pathing.',
      [HONEST_ZERO_REASONS.NO_EFFECT_FOUND]:
        'No DPS, defense, skill, minion, or inactive toggle effect was found. Ask the player why they took it before suggesting a respec.',
    };
    return {
      zeroReason: explicit,
      zeroReasonDetail: passive.zeroReasonDetail || defaultDetails[explicit],
      needsPlayerConfirmation,
      isBridge: false,
      disconnectsBranch: false,
    };
  }

  if (passive.unreadLine) {
    return {
      zeroReason: HONEST_ZERO_REASONS.UNREAD_TEXT,
      zeroReasonDetail: `Calculator could not fully read: ${String(passive.unreadLine).trim()}`,
      needsPlayerConfirmation: false,
      isBridge: false,
      disconnectsBranch: false,
    };
  }

  if (passive.stateSwitch || passive.stateLabel) {
    const name = passive.stateLabel || passive.stateSwitch;
    const impactBits = [];
    if (Math.abs(finiteNumber(passive.stateDpsLossPct, 0)) > 0.5) {
      impactBits.push(`${passive.stateDpsLossPct > 0 ? '-' : '+'}${Math.abs(passive.stateDpsLossPct).toFixed(1)}% DPS`);
    }
    if (Math.abs(finiteNumber(passive.stateEhpLossPct, 0)) > 0.5) {
      impactBits.push(`${passive.stateEhpLossPct > 0 ? '-' : '+'}${Math.abs(passive.stateEhpLossPct).toFixed(1)}% EHP`);
    }
    return {
      zeroReason: HONEST_ZERO_REASONS.STATE_OFF,
      zeroReasonDetail: impactBits.length
        ? `Only active when "${name}" is on (${impactBits.join(' / ')} when removed).`
        : `Depends on "${name}", which is currently turned off.`,
      needsPlayerConfirmation: false,
      isBridge: false,
      disconnectsBranch: false,
    };
  }

  if (Array.isArray(passive.movedOtherEffects) && passive.movedOtherEffects.length > 0) {
    return {
      zeroReason: HONEST_ZERO_REASONS.MOVES_OTHER_STAT_OR_SKILL,
      zeroReasonDetail: `Moves: ${passive.movedOtherEffects.slice(0, 4).join(', ')}.`,
      needsPlayerConfirmation: false,
      isBridge: false,
      disconnectsBranch: false,
    };
  }

  if (passive.inStack || passive.isAnoint || passive.inRadiusJewel) {
    return {
      zeroReason: HONEST_ZERO_REASONS.STACK_OR_LOCATION,
      zeroReasonDetail: passive.isAnoint
        ? 'Anointed passive placement.'
        : passive.inRadiusJewel
          ? 'Inside a radius jewel area.'
          : 'Part of a multi-source stack.',
      needsPlayerConfirmation: false,
      isBridge: false,
      disconnectsBranch: false,
    };
  }

  return {
    zeroReason: HONEST_ZERO_REASONS.NO_EFFECT_FOUND,
    zeroReasonDetail:
      'No DPS, defense, skill, minion, or inactive toggle effect was found. Ask the player why they took it before suggesting a respec.',
    needsPlayerConfirmation: true,
    isBridge: false,
    disconnectsBranch: false,
  };
}

function isProtectedZeroReason(reason) {
  return reason === HONEST_ZERO_REASONS.STATE_OFF
    || reason === HONEST_ZERO_REASONS.MOVES_OTHER_STAT_OR_SKILL
    || reason === HONEST_ZERO_REASONS.UNREAD_TEXT
    || reason === HONEST_ZERO_REASONS.STACK_OR_LOCATION;
}

function partitionRespecAndQuietPassives(candidates = [], bestGainPerPt = 0) {
  const list = Array.isArray(candidates) ? candidates : [];
  const respecWins = [];
  const explainedQuietPassives = [];
  const bridgeNodes = [];

  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const points = Math.max(1, Math.floor(finiteNumber(raw.points, 1)));
    const dpsLoss = finiteNumber(raw.dpsLossPct, 0);
    const ehpLoss = finiteNumber(raw.ehpLossPct, 0);
    const isBridge = Boolean(raw.isBridge || raw.disconnectsBranch || points > 1);

    if (isBridge) {
      const info = classifyQuietPassive({ ...raw, points, isBridge: true, disconnectsBranch: true });
      const entry = { ...raw, points, ...info };
      bridgeNodes.push(entry);
      explainedQuietPassives.push(entry);
      continue;
    }

    const isQuiet = Math.abs(dpsLoss) <= 0.5 && Math.abs(ehpLoss) <= 0.5;
    if (isQuiet || isProtectedZeroReason(raw.zeroReason)) {
      const info = classifyQuietPassive({ ...raw, points, isBridge: false, disconnectsBranch: false });
      const entry = { ...raw, points, ...info };
      if (isProtectedZeroReason(entry.zeroReason)) {
        explainedQuietPassives.push(entry);
      } else if (bestGainPerPt > 1.0 && finiteNumber(raw.valuePerPoint, 0) < bestGainPerPt * 0.65) {
        respecWins.push({ ...entry, needsPlayerConfirmation: true });
      } else {
        explainedQuietPassives.push(entry);
      }
      continue;
    }

    if (bestGainPerPt > 1.0 && finiteNumber(raw.valuePerPoint, 0) < bestGainPerPt * 0.65) {
      respecWins.push({ ...raw, points, isBridge: false, disconnectsBranch: false });
    }
  }

  explainedQuietPassives.sort(comparePassivesDeterministic);
  bridgeNodes.sort(comparePassivesDeterministic);
  respecWins.sort((a, b) => {
    const va = finiteNumber(a.valuePerPoint, 0);
    const vb = finiteNumber(b.valuePerPoint, 0);
    if (va !== vb) return va - vb;
    return comparePassivesDeterministic(a, b);
  });

  return {
    respecWins: respecWins.slice(0, 5),
    explainedQuietPassives,
    bridgeNodes,
  };
}

function diagnoseFourDimensionDefense(defense = null, totalEhpFallback = 0) {
  if (!defense || typeof defense !== 'object') {
    return null;
  }
  const mh = defense.maxHit || {};
  const av = defense.avoidance || {};
  const rec = defense.recovery || {};
  const ctrl = defense.control || {};
  const totalEhp = finiteNumber(defense.totalEhp ?? totalEhpFallback, 0);

  const damageTypes = [
    ['Physical', finiteNumber(mh.physical, 0)],
    ['Fire', finiteNumber(mh.fire, 0)],
    ['Cold', finiteNumber(mh.cold, 0)],
    ['Lightning', finiteNumber(mh.lightning, 0)],
    ...(mh.chaosImmune ? [] : [['Chaos', finiteNumber(mh.chaos, 0)]]),
  ].filter(([, v]) => v > 0);

  let weakestDamageType = mh.weakestDamageType || '';
  let weakestMaxHit = finiteNumber(mh.weakestMaxHit, 0);
  if ((!weakestDamageType || weakestMaxHit <= 0) && damageTypes.length) {
    damageTypes.sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]));
    weakestDamageType = damageTypes[0][0];
    weakestMaxHit = damageTypes[0][1];
  }

  const findings = [];
  const dodgeVsMaxHitGap = totalEhp > 0 && weakestMaxHit > 0 && totalEhp / weakestMaxHit >= 5;
  if (dodgeVsMaxHitGap) {
    findings.push(
      `Big gap between headline effective HP (${Math.round(totalEhp).toLocaleString()}) and weakest single hit (${weakestDamageType}: ${Math.round(weakestMaxHit).toLocaleString()}). Avoidance hides one-shot risk.`,
    );
  }
  const totalHits = finiteNumber(av.totalHitsSurvived, 0);
  const dmgHits = finiteNumber(av.damagingHitsSurvived, 0);
  if (totalHits > 0 && dmgHits > 0 && totalHits / dmgHits >= 2.5) {
    findings.push(
      `Survives ${totalHits.toFixed(1)} average hits including misses, but only ${dmgHits.toFixed(1)} hits that actually land.`,
    );
  }
  const hasRecovery =
    finiteNumber(rec.lifeRegen, 0) > 0
    || finiteNumber(rec.lifeLeech, 0) > 0
    || finiteNumber(rec.esRegen, 0) > 0
    || finiteNumber(rec.esLeech, 0) > 0
    || finiteNumber(rec.esRecharge, 0) > 0
    || finiteNumber(rec.lifeRecoupAvg, 0) > 0;
  if (!hasRecovery && totalEhp > 0) {
    findings.push('Little passive recovery detected (regen, leech, recoup, or recharge).');
  }
  if (finiteNumber(ctrl.stunAvoidChance, 0) <= 0 && finiteNumber(ctrl.freezeAvoidChance, 0) <= 0) {
    findings.push('No stun or freeze avoidance detected; check threshold or control protections.');
  }

  return {
    totalEhp: Math.round(totalEhp),
    weakestDamageType,
    weakestMaxHit: Math.round(weakestMaxHit),
    dodgeVsMaxHitGap,
    dimensions: {
      maxHit: {
        physical: Math.round(finiteNumber(mh.physical, 0)),
        fire: Math.round(finiteNumber(mh.fire, 0)),
        cold: Math.round(finiteNumber(mh.cold, 0)),
        lightning: Math.round(finiteNumber(mh.lightning, 0)),
        chaos: mh.chaosImmune ? null : Math.round(finiteNumber(mh.chaos, 0)),
        chaosImmune: Boolean(mh.chaosImmune),
      },
      avoidance: {
        evadeChance: finiteNumber(av.meleeEvadeChance, 0),
        projectileEvadeChance: finiteNumber(av.projectileEvadeChance, 0),
        blockChance: finiteNumber(av.effectiveBlockChance, 0),
        deflectChance: finiteNumber(av.deflectChance, 0),
        totalHitsSurvived: totalHits,
        damagingHitsSurvived: dmgHits,
      },
      recovery: {
        lifeRegen: finiteNumber(rec.lifeRegen, 0),
        lifeLeech: finiteNumber(rec.lifeLeech, 0),
        lifeRecoupAvg: finiteNumber(rec.lifeRecoupAvg, 0),
        esRegen: finiteNumber(rec.esRegen, 0),
        esLeech: finiteNumber(rec.esLeech, 0),
        esRecharge: finiteNumber(rec.esRecharge, 0),
        esRechargeDelay: finiteNumber(rec.esRechargeDelay, 0),
        manaRegen: finiteNumber(rec.manaRegen, 0),
        manaLeech: finiteNumber(rec.manaLeech, 0),
      },
      control: {
        stunThreshold: Math.round(finiteNumber(ctrl.stunThreshold, 0)),
        stunAvoidChance: finiteNumber(ctrl.stunAvoidChance, 0),
        ailmentThreshold: Math.round(finiteNumber(ctrl.ailmentThreshold, 0)),
        freezeAvoidChance: finiteNumber(ctrl.freezeAvoidChance, 0),
        actionSpeedMod: finiteNumber(ctrl.actionSpeedMod, 1),
        movementSpeedMod: finiteNumber(ctrl.movementSpeedMod, 1),
      },
    },
    findings,
  };
}

function buildQuietPassiveConfirmationQuestion(passive = {}) {
  const name = String(passive?.name || 'this passive').trim();
  return `No damage, defense, skill, minion, or inactive toggle effect showed up for "${name}". Why did you pick it (for example: utility, comfort, requirement, or another interaction)?`;
}

function summarizeLayer1Context({ lab = null } = {}) {
  if (!lab || typeof lab !== 'object') return [];
  const lines = [];

  if (lab.mainSkillNoDamageWarning) {
    lines.push(`WARNING — Zero Main-Skill Damage: ${lab.mainSkillNoDamageWarning}`);
  }

  const defDiag = diagnoseFourDimensionDefense(lab.defense, lab.stats?.totalEhp);
  if (defDiag) {
    const mh = defDiag.dimensions.maxHit;
    const weakest = defDiag.weakestDamageType
      ? `Weakest Max Hit: ${defDiag.weakestDamageType} (${defDiag.weakestMaxHit})`
      : 'Weakest Max Hit: unknown';
    lines.push(
      `4-Dimension Defense: MaxHit[Phys=${mh.physical}, Fire=${mh.fire}, Cold=${mh.cold}, Light=${mh.lightning}, Chaos=${mh.chaosImmune ? 'Immune' : mh.chaos}] (${weakest}) | Avoidance[Evade=${defDiag.dimensions.avoidance.evadeChance}%, Block=${defDiag.dimensions.avoidance.blockChance}%, Deflect=${defDiag.dimensions.avoidance.deflectChance}%, HitsSurvived=${defDiag.dimensions.avoidance.totalHitsSurvived}/Landed=${defDiag.dimensions.avoidance.damagingHitsSurvived}] | Recovery[LifeRegen=${defDiag.dimensions.recovery.lifeRegen}/s, LifeLeech=${defDiag.dimensions.recovery.lifeLeech}/s, ESRegen=${defDiag.dimensions.recovery.esRegen}/s, ESRecharge=${defDiag.dimensions.recovery.esRecharge}/s] | Control[StunThresh=${defDiag.dimensions.control.stunThreshold}, StunAvoid=${defDiag.dimensions.control.stunAvoidChance}%, FreezeAvoid=${defDiag.dimensions.control.freezeAvoidChance}%]`,
    );
    if (defDiag.findings.length) {
      lines.push(`Defense Findings: ${defDiag.findings.join(' ')}`);
    }
  }

  const quiet = Array.isArray(lab.explainedQuietPassives) ? lab.explainedQuietPassives : [];
  if (quiet.length) {
    const protectedItems = quiet.filter((p) => isProtectedZeroReason(p.zeroReason));
    if (protectedItems.length) {
      lines.push(
        `Protected Quiet Passives (DO NOT call weak or suggest respeccing without accounting for these reasons): ${protectedItems
          .slice(0, 12)
          .map((p) => `${p.name} [${p.zeroReason}]: ${p.zeroReasonDetail}`)
          .join(' | ')}`,
      );
    }
    const unconfirmed = quiet.filter((p) => p.zeroReason === HONEST_ZERO_REASONS.NO_EFFECT_FOUND || p.needsPlayerConfirmation);
    if (unconfirmed.length) {
      lines.push(
        `Passives Needing Player Confirmation Before Any Respec Suggestion: ${unconfirmed
          .slice(0, 6)
          .map((p) => buildQuietPassiveConfirmationQuestion(p))
          .join(' | ')}`,
      );
    }
  }

  const respecWins = Array.isArray(lab.respecWins) ? lab.respecWins : [];
  const askFirst = respecWins.filter((r) => r.needsPlayerConfirmation);
  if (askFirst.length) {
    lines.push(
      `Ask Before Respeccing (no effect detected): ${askFirst
        .slice(0, 5)
        .map((r) => `${r.name} — ask the player why they took it before recommending a refund`)
        .join(' | ')}`,
    );
  }

  if (Array.isArray(lab.activeSkillComparisons) && lab.activeSkillComparisons.length > 1) {
    lines.push(
      `Active Skills Compared: ${lab.activeSkillComparisons
        .slice(0, 8)
        .map((s) => `${s.skillName} (DPS=${s.dps || 0}, AvgHit=${s.averageDamage || 0}${s.minion ? `, MinionLife=${s.minion.life || 0}, Limit=${s.minion.limit || 0}` : ''})`)
        .join(' | ')}`,
    );
  }

  return lines;
}

module.exports = {
  HONEST_ZERO_REASONS,
  ZERO_REASON_PRIORITY,
  classifyQuietPassive,
  isProtectedZeroReason,
  comparePassivesDeterministic,
  partitionRespecAndQuietPassives,
  diagnoseFourDimensionDefense,
  buildQuietPassiveConfirmationQuestion,
  summarizeLayer1Context,
};

// The existing exports remain supported during the Chapter 3B transition.
module.exports.createLocalIndex = require("./coach-core/local-index").createLocalIndex;

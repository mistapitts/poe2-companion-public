'use strict';

const { compareDefense } = require('./defense-comparator');
const pct = n => Math.round(n * 1000) / 10;
function clipPrompt(reasonCode, input, threshold) {
  return { needed: true, reasonCode, metric: String(input.metric || 'damage'), candidate: input.candidate, benchmark: input.benchmark,
    ...(threshold != null ? { breakEvenUptimePct: threshold } : {}),
    questionForClip: reasonCode === 'SITUATIONAL_DEFENSE'
      ? 'What hit you, and was this defense active when the hit landed?'
      : 'How often does the condition hold when the build needs it? Check a representative fight.',
    recommendedAction: 'grab_current_clip_or_watch_me_now', suggestedWatchSec: 20 };
}
function solveBreakEven(input = {}) {
  if (input.lethalDefense || input.defenseWorlds) {
    const { dangerous_moment_off: off, state_active: on } = input.defenseWorlds || {};
    return { status: 'situational_defense_warning', breakEvenUptimePct: null,
      dangerous_moment_off: off ? compareDefense(input.baselineDefense, off) : null,
      state_active: on ? compareDefense(input.baselineDefense, on) : null,
      clipCheckPrompt: clipPrompt('SITUATIONAL_DEFENSE', input) };
  }
  const { gA, gCOff, gCOn } = input;
  if (![gA, gCOff, gCOn].every(Number.isFinite)) return { status: 'insufficient_evidence', breakEvenUptimePct: null };
  const a = gA / (input.benchmarkCost ?? 1), off = gCOff / (input.candidateCost ?? 1), on = gCOn / (input.candidateCost ?? 1);
  if (![a, off, on].every(Number.isFinite) || (input.benchmarkCost ?? 1) <= 0 || (input.candidateCost ?? 1) <= 0) {
    return { status: 'insufficient_evidence', breakEvenUptimePct: null };
  }
  // Support detrimental active states, too: their useful boundary is a maximum, not a minimum.
  const decreasing = on < off;
  const low = Math.min(off,on), high = Math.max(off,on);
  const rawThreshold = low >= a ? 0 : high <= a ? null : (a-off)/(on-off);
  const status = rawThreshold === 0 ? 'always_wins' : rawThreshold == null ? 'dominated_on_metric' : 'conditional_breakeven';
  const threshold = rawThreshold == null ? null : pct(rawThreshold);
  const result = { status, breakEvenUptimePct: threshold, ...(decreasing && status === 'conditional_breakeven' ? { uptimeDirection: 'at_most' } : {}) };
  if (input.isConsumed) {
    const gen = input.generationRate, spend = input.consumptionRate;
    const cap = Number.isFinite(gen) && gen >= 0 && Number.isFinite(spend) && spend > 0 ? Math.min(1, gen/spend) : null;
    result.status = 'consumed_state_duty_cycle';
    result.comparisonStatus = status;
    result.dutyCycleCapPct = cap === null ? null : pct(cap);
    result.clearsMinimumAtCap = cap === null ? null : rawThreshold !== null && (decreasing ? cap <= rawThreshold : cap >= rawThreshold);
    if (cap === null) result.clipCheckPrompt = clipPrompt('RESOURCE_DUTY_CYCLE_CHECK', input, threshold);
  }
  if (!result.clipCheckPrompt && (input.unverifiedTrigger || (rawThreshold >= .10 && rawThreshold <= .85 && status === 'conditional_breakeven'))) {
    result.clipCheckPrompt = clipPrompt(input.unverifiedTrigger ? 'UNVERIFIED_TRIGGER_CHECK' : 'UPTIME_BREAKEVEN_CHECK', input, threshold);
  }
  return result;
}
module.exports = { solveBreakEven, clipPrompt };

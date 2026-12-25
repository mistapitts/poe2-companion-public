'use strict';

// PoB2 exports CombinedAvg instead of CombinedDPS for average-hit skills,
// even when it writes a theoretical per-second figure. Mirror the headless
// worker's hit precedence; a DoT-only skill may also write a CombinedAvg.
const positive = value => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0;
const firstUseful = (...values) => values.find(n => n >= 1) || values.find(n => n > 0) || 0;

function readSavedOffense(stats) {
  const combined = positive(stats.CombinedDPS);
  const combinedAvg = positive(stats.CombinedAvg);
  const damage = positive(stats.AverageDamage);
  const hit = positive(stats.AverageHit);
  const dot = firstUseful(positive(stats.TotalDotDPS), positive(stats.IgniteDPS));
  const total = positive(stats.TotalDPS);
  const rate = firstUseful(combined, dot > 0 ? total + dot : 0, positive(stats.FullDPS), total);
  const average = (damage || hit || !dot) ? Math.max(combinedAvg, damage) || hit : 0;
  const avgExport = combinedAvg > 0 && (!combined || (combined === (damage || hit) && total > 0 && total !== combined));
  const usesAverage = average > 0 && (avgExport || (rate < 1 && (rate <= 0 || average >= 1)));
  return { rate, average, usesAverage, value: usesAverage ? average : rate };
}

module.exports = { readSavedOffense };

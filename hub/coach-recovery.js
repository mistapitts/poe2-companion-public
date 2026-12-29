'use strict';

// Whole-item receipts can report the same field both at the top level
// and in defense.recovery. Preserve the two measurements independently.
const labels = {
  netRegen:'Net regeneration', sharedGuardAbsorb:'Guard absorption',
  wardRegen:'Ward regeneration', wardRechargeDelay:'Ward recharge delay',
  esRecharge:'Energy Shield recharge', esRechargeDelay:'Energy Shield recharge delay',
};
for (const [resource, name] of Object.entries({life:'Life', mana:'Mana', es:'Energy Shield'})) {
  for (const [suffix, description] of Object.entries({
    Regen:'regeneration', Leech:'leech', LeechRate:'leech rate',
    Recoup:'recoup', RecoupAvg:'average recoup', RecoveryRateMod:'recovery rate',
    FlaskRecovery:'flask recovery', OnKill:'on kill', OnHit:'on hit', OnBlock:'on block',
  })) labels[resource+suffix]=name+' '+description;
}

const nestedKey=field=>'recovery'+field[0].toUpperCase()+field.slice(1);
function recoveryStats(snapshot) {
  const source=snapshot?.stats?.stats ?? snapshot?.stats ?? snapshot;
  const recovery=source?.defense?.recovery ?? snapshot?.stats?.defense?.recovery ?? snapshot?.defense?.recovery;
  const result={};
  for (const field of Object.keys(labels)) {
    const key=nestedKey(field);
    const measured=recovery?.[field] ?? source?.[key];
    if (Number.isFinite(measured)) result[key]=measured;
    if (Number.isFinite(source?.[field])) result[field]=source[field];
    else if (Number.isFinite(measured)) result[field]=measured;
  }
  return result;
}

function compareRecovery(before,after,delta) {
  const prior=recoveryStats(before), next=recoveryStats(after);
  for (const [field,label] of Object.entries(labels)) {
    const delay=field.endsWith('Delay');
    for (const key of [field,nestedKey(field)]) {
      const a=prior[key], b=next[key];
      if (!Number.isFinite(a) || !Number.isFinite(b) || a===b) continue;
      // Zero denotes no recharge, so a change in delay alone proves no gain.
      if (delay && (a<=0 || b<=0)) continue;
      if (delay) delta('a shorter '+label,b,a);
      else delta(label,a,b);
    }
  }
}

module.exports={recoveryStats,compareRecovery};

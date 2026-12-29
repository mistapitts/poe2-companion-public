'use strict';

// Whole-item receipts can report the same field both at the top level
// and in defense.recovery. Preserve the two measurements independently.
const labels = {
  flaskRecovery:'Flask recovery', totalNetRegen:'Total net regeneration',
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

// Avoidance chances, thresholds and faster debuff expiration improve as
// they increase. Stun chance and debuff durations describe the player.
const lowerFields=new Set(['stunDuration','blockDuration','selfStunChance','stunChance','stunChanceOnSelf',
  'curseEffectOnSelf','enemyCurseEffect','wardRechargeDelay','esRechargeDelay',
  'selfFreezeDuration','selfChillDuration','selfShockDuration','selfIgniteDuration','selfBleedDuration','selfPoisonDuration']);
const lowerIsBetter=field=>lowerFields.has(field) || /(?:Delay|OnSelf|Taken|Penalty)$/.test(field) ||
  /(?:self|stun|block|ailment|freeze|shock|chill|ignite|bleed|poison).*Duration$/i.test(field);
const DEFENSE_KEY=/^(?:avoidance|control|recovery)\.([a-z][a-zA-Z0-9_]{0,79})$/;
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
  // Keep the worker's dimensions separate from similarly named top-level
  // stats. The verifier can also receive a previously projected receipt.
  for (const section of ['avoidance','control','recovery']) {
    const values=source?.defense?.[section] ?? snapshot?.stats?.defense?.[section] ?? snapshot?.defense?.[section];
    for (const [field,value] of Object.entries(values || {})) {
      if (section==='recovery' && (Object.hasOwn(labels,field) || !lowerIsBetter(field))) continue;
      if (/^[a-z][a-zA-Z0-9_]{0,79}$/.test(field) && Number.isFinite(value)) result[section+'.'+field]=value;
    }
  }
  for (const [key,value] of Object.entries(source || {})) {
    if (DEFENSE_KEY.test(key) && Number.isFinite(value) && !Object.hasOwn(result,key)) result[key]=value;
  }
  return result;
}

function compareRecovery(before,after,delta) {
  const prior=recoveryStats(before), next=recoveryStats(after);
  function compare(field,label,key) {
    const a=prior[key], b=next[key];
    if (!Number.isFinite(a) || !Number.isFinite(b) || a===b) return;
    // Zero indicates no recharge. Zero stun chance or duration is a real measurement.
    if (field.endsWith('RechargeDelay') && (a<=0 || b<=0)) return;
    if (lowerIsBetter(field)) delta(label,a,b,{lowerIsBetter:true});
    else delta(label,a,b);
  }
  for (const key of Object.keys(prior)) {
    const field=DEFENSE_KEY.exec(key)?.[1];
    if (!field) continue;
    const label=field.replace(/([a-z])([A-Z])/g,'$1 $2').replaceAll('_',' ').toLowerCase();
    compare(field,label[0].toUpperCase()+label.slice(1),key);
  }
  for (const [field,label] of Object.entries(labels)) {
    compare(field,label,field);
    compare(field,label,nestedKey(field));
  }
}

module.exports={recoveryStats,compareRecovery};

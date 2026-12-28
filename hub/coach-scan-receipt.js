'use strict';

const { redactText } = require('./privacy-sanitizer');

const byteLength = row => Buffer.byteLength(JSON.stringify(row), 'utf8');
const collections = {
  wokeUp: 12, synergyPairs: 8, nextPieces: 8, states: 40, secondary: 4,
  stacks: 8, unconditionalAlternatives: 12, limitations: 3,
};
const list = value => Array.isArray(value) ? value : [];
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const number = value => Number.isFinite(value) ? value : undefined;
const label = (value, limit = 95) => typeof value === 'string' ? value.slice(0, limit) : undefined;
function pick(value, keys, project = number) {
  return Object.fromEntries(keys.flatMap(key => {
    const item = project(value?.[key]);
    return item === undefined ? [] : [[key,item]];
  }));
}
const numericMap = value => {
  const entries = Object.entries(object(value) ? value : {}).filter(([key,n]) =>
    /^[a-z][a-z0-9_]{0,28}$/i.test(key) && Number.isFinite(n)).slice(0,12);
  return entries.length ? Object.fromEntries(entries) : undefined;
};
function stats(value) {
  return { ...pick(value,['dps','avgHit','duration','cooldown']), ...pick(value,['metricLabel'],label),
    ...pick(value,['maxHit','avoidance','recovery','control','minion'],numericMap) };
}
const delta = value => ({...pick(value,['dps','avgHit','weakestMaxHit','minionLife','minionLimit','duration','cooldown','block']),
  ...pick(value,['maxHit'],numericMap)});
const gain = row => Number.isFinite(row?.conditionalLift) ? row.conditionalLift : Math.max(0,...Object.entries(delta(row?.deltaOn))
  .filter(([,v])=>Number.isFinite(v))
  .map(([key,v])=>Math.abs((Number.isFinite(row.deltaOff?.[key]) ? row.deltaOff[key] : v)-v)));
const bool = value => typeof value === 'boolean' ? value : undefined;
const probe = value => typeof value === 'boolean' ? value : number(value);
const sourceName = value => typeof value === 'string' && /^[\p{L}\p{N} .,'’()!+&-]{1,95}$/u.test(value.trim()) && redactText(value.trim())===value.trim()
  ? value.trim() : undefined;
const sourceKind = value => ['skill','gear','linked support','calculator flask','calculator flask only','passive'].includes(value) ? value : undefined;
function sourceFields(row) {
  const name = sourceName(row?.sourceName ?? row?.name);
  const kind = sourceKind(row?.sourceKind ?? row?.kind);
  return name && kind ? {sourceName:name,sourceKind:kind} : {};
}
const project = {
  wokeUp: row=>({ ...pick(row,['node','state'],label), ...pick(row,['points','alsoRemoves','conditionalLift']),
    ...pick(row,['active','conditional'],bool), probeValue:probe(row?.probeValue ?? row?.probe),
    deltaOff:delta(row?.deltaOff), deltaOn:delta(row?.deltaOn) }),
  synergyPairs: row=>({ ...pick(row,['a','b','state','kind','confidence'],label),
    ...pick(row,['lift']), ...pick(row,['conditional'],bool), pairDelta:delta(row?.pairDelta) }),
  nextPieces: row=>({ ...pick(row,['slot','source','costClass'],label), ...pick(row,['before','after','percent']) }),
  states: row=>{
    const sources=list(row?.sources).slice(0,6).map(sourceFields).filter(source=>source.sourceName).slice(0,3);
    return { ...pick(row,['switchId','status'],label), ...pick(row,['consumed','triggerCheck'],bool), ...sourceFields(row),
      ...(sources.length?{sources}:{}) };
  },
  secondary: row=>({ ...pick(row,['index']), stats:stats(row?.stats) }),
  stacks: row=>({ ...pick(row,['family','scope'],label), ...pick(row,['total','cooldown','overlap','durationSensitivity']) }),
  unconditionalAlternatives: row=>({ ...pick(row,['name','state','metricLabel'],label), ...pick(row,['points','dpsDeltaPct','socketGroupIndex']),
    ...pick(row,['unconditional'],bool) }),
  limitations: value=>label(value,130),
};
function rank(key, rows) {
  if (key==='wokeUp') return [...rows].sort((a,b)=>gain(b)-gain(a));
  if (key==='synergyPairs' || key==='nextPieces') {
    const metric=key==='synergyPairs'?'lift':'percent';
    return [...rows].sort((a,b)=>(number(b?.[metric]) ?? -Infinity)-(number(a?.[metric]) ?? -Infinity));
  }
  return rows;
}
function compactCoachScan(scan,maxBytes=13500) {
  if (scan?.ok!==true || scan.stateRestored!==true) return {ok:false,stateRestored:false,
    ...(scan?.stateRestored===true ? {stateRestored:true} : {}),
    ...pick(scan,['budgetMsUsed']), ...pick(scan,['truncated','stateRestoreFailed'],bool),
    error:label(scan?.error,180) || 'The local synergy check did not finish with its original state restored.'};
  const setTags=[scan.measuredWeaponSet,scan.weaponSet].filter(value=>value!==undefined);
  const observed=setTags[0];
  const out={ok:true,stateRestored:true, ...pick(scan,['budgetMsUsed','socketGroupIndex']),
    ...(setTags.length ? ([1,2,3].includes(observed) && setTags.every(value=>value===observed) ?
      {measuredWeaponSet:observed} : {weaponSetUnverified:true}) : {}),
    ...pick(scan,['weaponSetUnverified'],value=>value===true?true:undefined),
    ...pick(scan,['truncated','payloadCompacted'],bool), baseline:stats(scan.baseline)};
  if (typeof scan.character === 'string') out.character=label(scan.character);
  else if (object(scan.character)) out.character={ ...pick(scan.character,['name','characterName','class','ascendancy','league'],label), ...pick(scan.character,['level']) };
  for (const [key,limit] of Object.entries(collections)) {
    if (!Array.isArray(scan[key])) continue;
    let ranked=rank(key,list(scan[key]));
    if (key==='states') {
      const featured=new Set(out.wokeUp?.map(row=>row.state));
      const priority=row=>featured.has(row?.switchId)?3:sourceFields(row).sourceName?2:
        ['already_on','build_attainable'].includes(row?.status)?1:0;
      ranked=[...ranked].sort((a,b)=>priority(b)-priority(a));
    }
    out[key]=ranked.slice(0,limit).map(project[key]).filter(Boolean);
    if (out[key].length<scan[key].length) out.payloadCompacted=true;
  }
  // Drop low-priority rows first. Never split a row or claim a failed scan worked.
  for (const key of ['secondary','limitations','states','stacks','unconditionalAlternatives','synergyPairs','nextPieces','wokeUp']) {
    while (out[key]?.length && byteLength(out)>maxBytes) {out[key].pop();out.payloadCompacted=true;}
  }
  return byteLength(out)<=maxBytes ? out : {ok:false,stateRestored:true,error:'The local synergy check exceeded its data limit.'};
}
module.exports = { compactCoachScan };

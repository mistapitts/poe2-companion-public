'use strict';

// A local agent answers a Build Coach question later, often after a restart. What the Hub needs to check that answer is
// kept with the question: only the parts of the build the checks read, never the raw import, links or credentials.
const { createHash } = require('node:crypto');
const { verifyCoachRecommendations, formatVerificationWarnings, normalizeSlot, gemRequirementPassives, gemRequirementPassiveKind } = require('./coach-action-verifier');
const { buildRedactedCoachBugBundle } = require('./coach-memory');
const { activePassiveFilter } = require('./coach-context');
const { redactText } = require('./privacy-sanitizer');

const array = value => Array.isArray(value) ? value : [];
const record = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value, max = 160) => typeof value === 'string'
  ? value.replace(/[\u0000-\u001f\u007f-\u009f<>]/g, ' ').trim().slice(0, max) : '';
const nameOf = value => text(typeof value === 'string' ? value : value?.name, 100);
const pick = (row, keys, fits) => Object.fromEntries(keys.flatMap(key => fits(row?.[key]) ? [[key, row[key]]] : []));
const isNumber = value => typeof value === 'number' && Number.isFinite(value);
const isFlag = value => typeof value === 'boolean';
const isSet = value => [1, 2, 3].includes(value);
const assignedSets = row => {
  const sets=[...new Set(array(row?.weaponSets).map(Number).filter(isSet))];
  return {...(Array.isArray(row?.weaponSets) ? {weaponSets:sets} : {}), ...pick({weaponSet:Number(row?.weaponSet)},['weaponSet'],isSet)};
};
const MODS = ['mods', 'implicitMods', 'implicits', 'explicitMods', 'explicits', 'craftedMods', 'fracturedMods', 'desecratedMods', 'sanctifiedMods', 'bloodmarkedMods', 'mutatedMods', 'anointments'];
const SOCKET_MODS=['runes','runeMods','enchantMods','enchants'];

const REQUIREMENTS = ['level', 'reqLevel', 'reqStr', 'reqDex', 'reqInt'];
const safeGem = gem => typeof gem === 'string' ? nameOf(gem) : record(gem) && nameOf(gem) ? {
  name: nameOf(gem), ...pick(gem, [...REQUIREMENTS, 'quality'], isNumber), ...pick(gem, ['enabled', 'isSupport'], isFlag), ...assignedSets(gem),
  ...(Array.isArray(gem.requirementsByLevel) ? { requirementsByLevel: gem.requirementsByLevel.slice(0, 42).map(row => pick(row, REQUIREMENTS, isNumber)) } : {}),
} : null;
const safeGems = rows => array(rows).slice(0, 30).map(safeGem).filter(Boolean);
const safeItemText=(value,max)=>redactText(text(value,max));
const safeItem = item => ({
  name: safeItemText(item.name,100), baseType: safeItemText(item.baseType,100),
  ...Object.fromEntries(MODS.flatMap(key => array(item[key]).length ? [[key, item[key].slice(0, 40).map(row => safeItemText(typeof row === 'string' ? row : row?.name,160)).filter(Boolean)]] : [])),
  ...Object.fromEntries(SOCKET_MODS.flatMap(key=>{
    const rows=array(item[key]).slice(0,24).flatMap(value=>{
      if (value?.active===false || value?.enabled===false) return [];
      return String(typeof value==='string'?value:value?.description ?? value?.text ?? '').split(/\r?\n/).slice(0,12)
        .map(line=>safeItemText(line,160)).filter(Boolean);
    }).slice(0,24);
    return rows.length?[[key,rows]]:[];
  })),
  ...Object.fromEntries(['anointment', 'anoint', 'anointedPassive'].flatMap(key => nameOf(item[key]) ? [[key, nameOf(item[key])]] : [])),
});

function captureCoachVerification({ build, gemLookups = [], wholePlanProofs = [], coachingWeaponSet, labAttributes } = {}) {
  if (!record(build)) return null;
  const gear = [build.equipped, build.gear?.gear, build.gear].find(record) || {};
  const groups = [build.skills, build.skills?.skills, build.skillGroups].find(Array.isArray) || [];
  const stats = record(build.stats?.stats) ? build.stats.stats : build.stats;
  // The Hub already matched this Lab snapshot to the current character and
  // import. Keep its bounded comparison inputs distinct from imported stats.
  const level=labAttributes?.characterLevel;
  const safeAttributes=value=>pick(value,['str','dex','int'],n=>isNumber(n)&&n>=0&&n<=100000);
  const statsByWeaponSet=Object.fromEntries([1,2,3].map(set=>[set,safeAttributes(labAttributes?.statsByWeaponSet?.[set])])
    .filter(([,value])=>Object.keys(value).length));
  const lab={...safeAttributes(labAttributes),...pick(labAttributes,['weaponSet'],isSet),
    ...(Object.keys(statsByWeaponSet).length?{statsByWeaponSet}:{}),
    ...(Number.isSafeInteger(level)&&level>=1&&level<=100?{characterLevel:level}:{})};
  // Keep numeric allocations with their set restrictions. Requirement passives
  // already have per-set rows below and must not acquire an unrestricted copy.
  const active=[1,2,3].map(measuredWeaponSet=>activePassiveFilter({...build,measuredWeaponSet}));
  const detailed=new Map(array(build.allocatedPassives).slice(0,300).filter(record).map(row=>[String(row.id ?? row.nodeId),row]));
  const passiveNodes=[], passiveWeaponSets={};
  for (const id of array(build.passiveNodes).slice(0,500)) {
    if (!(typeof id==='string' || Number.isSafeInteger(id)) || !/^\d{1,16}$/.test(String(id)) || gemRequirementPassiveKind(id)) continue;
    const row=detailed.get(String(id)) || id;
    const sets=[1,2,3].filter(set=>active[set-1](row));
    if (!sets.length) continue;
    passiveNodes.push(id);
    if (sets.length<3) passiveWeaponSets[id]=sets;
  }
  return {
    characterName: text(build.characterName, 100),
    importedAt: Number.isFinite(Date.parse(build.importedAt)) ? String(build.importedAt).slice(0, 40) : null,
    ...pick(build, ['level'], isNumber),
    ...pick(build, ['activeWeaponSet','measuredWeaponSet'], isSet),
    ...(isSet(coachingWeaponSet)?{coachingWeaponSet}:{}),
    ...pick(build, ['useSecondWeaponSet'], isFlag),
    ...([2,3].includes(build.weaponSetCount) ? {weaponSetCount:build.weaponSetCount} :
      Array.isArray(build.passiveNodes) ? {weaponSetCount:build.passiveNodes.some(id=>String(id)==='50042')?3:2} : {}),
    ...(typeof build.measurementKey === 'string' ? { measurementKey: build.measurementKey.slice(0, 200) } : {}),
    stats: record(stats) ? pick(stats, Object.keys(stats).slice(0, 200), isNumber) : {},
    ...(Object.keys(lab).length?{labAttributes:lab}:{}),
    equipped: Object.fromEntries(Object.entries(gear).filter(([, item]) => record(item)).slice(0, 80).map(([slot, item]) => [text(slot, 45), safeItem(item)])),
    // Imported tree jewels may not be in build.equipped. Keep only checked socket labels and item fields.
    jewels: array(build.jewels).slice(0,30).flatMap(item=>{
      if (!record(item) || item.equipped===false || item.active===false) return [];
      const slot=normalizeSlot(item.slot);
      return slot?.startsWith('tree jewel ') ? [{slot,...safeItem(item)}] : [];
    }),
    skills: groups.slice(0, 100).filter(record).map(group => ({
      ...pick(group, ['socketGroupIndex', 'index'], isNumber), ...pick(group, ['enabled', 'weaponSetActive'], isFlag),
      ...assignedSets(group), ...(text(group.slot,45) ? {slot:text(group.slot,45)} : {}),
      activeSkill: safeGem(group.activeSkill), gems: safeGems(group.gems), supports: safeGems(group.supports),
      otherActiveGems: safeGems(group.otherActiveGems), triggeredSkills: array(group.triggeredSkills).slice(0, 12).map(nameOf).filter(Boolean),
    })),
    ...(Array.isArray(build.passiveNodes)?{passiveNodes,passiveWeaponSets}:{}),
    allocatedPassives:[
      ...[1,2,3].flatMap(set=>{
        const {adaptive,reduced}=gemRequirementPassives(build,set);
        return [
          ...(adaptive?[{id:'53108',name:'Adaptive Capability',allocated:true,weaponSets:[set]}]:[]),
          ...(reduced?[{id:'3084',name:'Reduced Attribute Requirements',allocated:true,weaponSets:[set],
            stats:[reduced+'% reduced Attribute Requirements']}]:[]),
        ];
      }),
      ...array(build.allocatedPassives).slice(0,300).flatMap(row=>{
        if (!record(row) || row.allocated===false || gemRequirementPassiveKind(row)) return [];
        const name=safeItemText(row.name || row.nodeName,100), id=String(row.id ?? row.nodeId ?? '');
        // Other passives keep identity only, never raw Lab wording.
        return name?[{name,allocated:true,...assignedSets(row),...(/^\d{1,16}$/.test(id)?{id}:{})}]:[];
      }),
    ],
    gemLookups: array(gemLookups).slice(0, 12),
    wholePlanProofs: array(wholePlanProofs).slice(0, 12),
  };
}

const WARNINGS_TITLE = '**Check before making these changes**';
const cleanAnswer = answer => String(answer || '').replace(/\r\n/g,'\n').trim();
const digest = value => createHash('sha256').update(value).digest('hex');
const warningLines = footer => cleanAnswer(footer).split('\n').filter(line=>line.startsWith('- '));
const wording = answer => cleanAnswer(answer).replace(/[*_\x60\s]+/g,' ').trim();

// Strip only the exact footer remembered for a previously delivered record.
function withoutWarnings(answer, knownFooter = '') {
  const value=cleanAnswer(answer), suffix='\n\n'+cleanAnswer(knownFooter);
  return knownFooter && value.endsWith(suffix) ? value.slice(0,-suffix.length).trim() : value;
}

function recordedCoachFooter(answer, metadata) {
  const value=cleanAnswer(answer), size=metadata?.size;
  if (!Number.isSafeInteger(size) || size<1 || size>16000 || size>=value.length) return '';
  const footer=value.slice(-size);
  return footer.startsWith(WARNINGS_TITLE+'\n') && digest(footer)===metadata.digest ? footer : '';
}

function coachPlanIdentity(changes) {
  const rows=array(changes);
  if (!rows.length || rows.length>50) return '';
  const normalize = value => typeof value==='string' ? value.normalize('NFKC').trim().toLowerCase().slice(0,120) : '';
  const keys=rows.map(row=>{
    const kind=row?.kind || row?.type;
    if (kind==='gear_swap') return [kind,normalizeSlot(row.slot),row.remove===true?'#remove':normalize(row.itemName || row.toItemName || row.replaceWith || row.item)];
    if (kind==='passive_add' || kind==='passive_remove') return [kind,normalize(row.nodeName || row.passiveName || row.node) || String(row.nodeId ?? '')];
    if (kind==='gem_level') return [kind,normalize(row.gemName || row.skillName || row.gem),
      Number(row.targetLevel ?? row.toLevel ?? row.level) || '', row.socketGroupIndex ?? row.groupIndex ?? '-'];
    return [];
  });
  return keys.every(row=>row.length && row.every(Boolean)) ? digest(JSON.stringify(keys.map(row=>JSON.stringify(row)).sort())) : '';
}

function coachCheckMetadata(warningText, plan) {
  const footer=cleanAnswer(warningText);
  return {size:footer.length,digest:digest(footer),plan};
}

/** Only the same, completely measured plan can replace earlier warnings for the same authored advice. */
function keepEarlierCheck(previous, { answer, guardedAnswer, changes, checked, metadata }) {
  const report=previous?.coachBugBundle, earlier=array(report?.checks);
  const previousFooter=recordedCoachFooter(previous?.answer,metadata);
  const before=wording(withoutWarnings(previous?.answer,previousFooter));
  if (!earlier.length || !before || ![answer,guardedAnswer].some(value=>wording(value)===before)) return null;
  if (!array(changes).length) return {answer:previous.answer,coachBugBundle:report,warningText:previousFooter,metadata};
  if (checked.isProven && metadata?.plan && metadata.plan===coachPlanIdentity(changes)) return null;
  const known=new Set(warningLines(checked.warningText));
  const missing=warningLines(previousFooter).filter(line=>!known.has(line));
  const found=array(checked.coachBugBundle?.checks);
  const reportKeys=new Set(found.map(row=>JSON.stringify(row)));
  const oldChecks=earlier.filter(row=>!reportKeys.has(JSON.stringify(row)));
  if (!missing.length && !oldChecks.length) return null;
  const lines=[...new Set([...warningLines(previousFooter),...known])].slice(0,40);
  const warningText=lines.length?[WARNINGS_TITLE,...lines].join('\n'):'';
  return {answer:[guardedAnswer,warningText].filter(Boolean).join('\n\n'),
    coachBugBundle:{...checked.coachBugBundle,checks:[...oldChecks,...found].slice(0,16)},warningText,
    // A merged set cannot establish that a subsequent proof accounted for every earlier change.
    metadata:coachCheckMetadata(warningText,'')};
}

/** The same checks an AI provider's answer gets. Without a captured build nothing counts as known, so changes stay unverified. */
function verifyAgentCoachAnswer({ context, characterName, answer, summary, changes } = {}) {
  const build = record(context) ? context : { characterName };
  const lookups = array(build.gemLookups), proofs = array(build.wholePlanProofs);
  const evidence = { build, lookups, whatIfResults: proofs, coachingWeaponSet:build.coachingWeaponSet, labAttributes:build.labAttributes };
  const verification = verifyCoachRecommendations({ ...evidence, answer: cleanAnswer(answer), changes });
  // A summary can add advice, but its weapon-set edits cannot narrow the written plan.
  if (summary) {
    const extra = verifyCoachRecommendations({ ...evidence, answer: cleanAnswer(summary), changes: [] });
    const warnings = new Map(verification.warnings.map(w=>[w.code+':'+w.message,w]));
    for (const w of extra.warnings) warnings.set(w.code+':'+w.message,w);
    verification.warnings = [...warnings.values()];
    verification.blockRecommendations ||= extra.blockRecommendations;
    verification.ok &&= extra.ok;
  }
  return {
    warningText: formatVerificationWarnings(verification),
    coachBugBundle: buildRedactedCoachBugBundle({ build, verification, lookups: [...lookups, ...proofs], changes }),
    importedAt: build.importedAt || null,
    isProven: verification.ok && verification.attributesMeasured,
  };
}

module.exports = { captureCoachVerification, verifyAgentCoachAnswer, withoutWarnings, keepEarlierCheck, recordedCoachFooter, coachPlanIdentity, coachCheckMetadata };

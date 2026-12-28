'use strict';

// A local agent answers a Build Coach question later, often after a restart. What the Hub needs to check that answer is
// kept with the question: only the parts of the build the checks read, never the raw import, links or credentials.
const { verifyCoachRecommendations, formatVerificationWarnings } = require('./coach-action-verifier');
const { buildRedactedCoachBugBundle } = require('./coach-memory');

const array = value => Array.isArray(value) ? value : [];
const record = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value, max = 160) => typeof value === 'string'
  ? value.replace(/[\u0000-\u001f\u007f-\u009f<>]/g, ' ').trim().slice(0, max) : '';
const nameOf = value => text(typeof value === 'string' ? value : value?.name, 100);
const pick = (row, keys, fits) => Object.fromEntries(keys.flatMap(key => fits(row?.[key]) ? [[key, row[key]]] : []));
const isNumber = value => typeof value === 'number' && Number.isFinite(value);
const isFlag = value => typeof value === 'boolean';
const MODS = ['mods', 'implicitMods', 'implicits', 'explicitMods', 'explicits', 'craftedMods', 'fracturedMods', 'desecratedMods', 'anointments'];

const REQUIREMENTS = ['level', 'reqLevel', 'reqStr', 'reqDex', 'reqInt'];
const safeGem = gem => typeof gem === 'string' ? nameOf(gem) : record(gem) && nameOf(gem) ? {
  name: nameOf(gem), ...pick(gem, [...REQUIREMENTS, 'quality'], isNumber), ...pick(gem, ['enabled', 'isSupport'], isFlag),
  ...(Array.isArray(gem.requirementsByLevel) ? { requirementsByLevel: gem.requirementsByLevel.slice(0, 42).map(row => pick(row, REQUIREMENTS, isNumber)) } : {}),
} : null;
const safeGems = rows => array(rows).slice(0, 30).map(safeGem).filter(Boolean);
const safeItem = item => ({
  name: nameOf(item), baseType: text(item.baseType, 100),
  ...Object.fromEntries(MODS.flatMap(key => array(item[key]).length ? [[key, item[key].slice(0, 40).map(row => typeof row === 'string' ? text(row) : nameOf(row)).filter(Boolean)]] : [])),
  ...Object.fromEntries(['anointment', 'anoint', 'anointedPassive'].flatMap(key => nameOf(item[key]) ? [[key, nameOf(item[key])]] : [])),
});

function captureCoachVerification({ build, gemLookups = [], wholePlanProofs = [] } = {}) {
  if (!record(build)) return null;
  const gear = [build.equipped, build.gear?.gear, build.gear].find(record) || {};
  const groups = [build.skills, build.skills?.skills, build.skillGroups].find(Array.isArray) || [];
  const stats = record(build.stats?.stats) ? build.stats.stats : build.stats;
  return {
    characterName: text(build.characterName, 100),
    importedAt: Number.isFinite(Date.parse(build.importedAt)) ? String(build.importedAt).slice(0, 40) : null,
    ...pick(build, ['level'], isNumber),
    ...(typeof build.measurementKey === 'string' ? { measurementKey: build.measurementKey.slice(0, 200) } : {}),
    stats: record(stats) ? pick(stats, Object.keys(stats).slice(0, 200), isNumber) : {},
    equipped: Object.fromEntries(Object.entries(gear).filter(([, item]) => record(item)).slice(0, 80).map(([slot, item]) => [text(slot, 45), safeItem(item)])),
    skills: groups.slice(0, 100).filter(record).map(group => ({
      ...pick(group, ['socketGroupIndex', 'index'], isNumber), ...pick(group, ['enabled', 'weaponSetActive'], isFlag),
      activeSkill: safeGem(group.activeSkill), gems: safeGems(group.gems), supports: safeGems(group.supports),
      otherActiveGems: safeGems(group.otherActiveGems), triggeredSkills: array(group.triggeredSkills).slice(0, 12).map(nameOf).filter(Boolean),
    })),
    gemLookups: array(gemLookups).slice(0, 12),
    wholePlanProofs: array(wholePlanProofs).slice(0, 12),
  };
}

// The warnings the Hub adds. An agent that sends its delivered answer back does not get them twice.
const ADDED_WARNINGS = /\s*\*\*Check before making these changes\*\*(?:\r?\n- [^\r\n]*)*/g;
const withoutWarnings = answer => String(answer || '').replace(ADDED_WARNINGS, '').trim();

/** The same checks an AI provider's answer gets. Without a captured build nothing counts as known, so changes stay unverified. */
function verifyAgentCoachAnswer({ context, characterName, answer, changes } = {}) {
  const build = record(context) ? context : { characterName };
  const lookups = array(build.gemLookups), proofs = array(build.wholePlanProofs);
  const verification = verifyCoachRecommendations({ build, lookups, answer: withoutWarnings(answer), changes, whatIfResults: proofs });
  return {
    warningText: formatVerificationWarnings(verification),
    coachBugBundle: buildRedactedCoachBugBundle({ build, verification, lookups: [...lookups, ...proofs], changes }),
    importedAt: build.importedAt || null,
  };
}

module.exports = { captureCoachVerification, verifyAgentCoachAnswer, withoutWarnings };

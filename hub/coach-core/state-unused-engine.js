'use strict';
const { rows, own } = require('./pack-contract');
const norm = s => String(s || '').normalize('NFKC').trim().toLowerCase();
const active = value => value === true || (Number.isFinite(value) && value !== 0) ||
  (typeof value === 'string' && !['','off','none','0','false'].includes(norm(value)));
const tokens = values => new Set((Array.isArray(values) ? values : []).flatMap(v => typeof v === 'object' && v ? [norm(v.id), norm(v.name), norm(v.nodeId)] : [norm(v)]).filter(Boolean));
const contains = (index, values) => (Array.isArray(values) ? values : []).some(v => [v?.id, v?.nodeId, v?.name, typeof v === 'string' ? v : ''].some(x => index.has(norm(x))));
function mutuallyExclusive(pack, key) {
  const registry = rows(pack.switches,'switches');
  const direct = registry.find(row => row.var === key)?.mutuallyExclusiveWith || [];
  const groups = pack.switches?.mutuallyExclusiveGroups || [];
  const lists = Array.isArray(groups) ? groups : Object.values(groups);
  return [...new Set([...direct, ...lists.flatMap(group => {
    const values = Array.isArray(group) ? group : group?.vars || [];
    return values.includes(key) ? values.filter(v => v !== key) : [];
  })])];
}
function classifyStates(pack, build = {}) {
  const current = build.config || {}, offered = build.offeredSwitches ? new Set(build.offeredSwitches) : null;
  const installed = tokens(build.activeSources), checks = build.triggerChecks || {};
  return rows(pack.states,'mechanics').map(state => {
    const switches = (state.pob2Switches || []).map(s => typeof s === 'string' ? s : s.var);
    const possible = switches.filter(key => !offered || offered.has(key));
    const hasProducer = contains(installed, state.appliers), hasPayoff = contains(installed, [...(state.rewards || []), ...(state.consumers || [])]);
    const requirements = state.triggerRequirements || [];
    const verified = requirements.every(requirement => own(checks, requirement) && checks[requirement] === true);
    const canBridge = hasPayoff || hasProducer || state.kind === 'environment' || state.environment === true;
    const exclusions = [...new Set([...(state.mutuallyExclusiveVars || []), ...possible.flatMap(key => mutuallyExclusive(pack,key))])];
    const conflicts = exclusions.filter(key => active(current[key]));
    const status = switches.some(key => active(current[key])) ? 'already_on' :
      hasProducer && verified && possible.length && !conflicts.length ? 'build_attainable' :
      canBridge && (!offered || possible.length || state.pob2Coverage === 'unread') ? 'one_step_bridgeable' : 'unattainable';
    return { id: state.id, name: state.name || state.id, status, switches: possible,
      conflicts, hasProducer, hasPayoff, requiresEvidence: requirements.filter(key => checks[key] !== true) };
  });
}
function unusedSources(pack, build = {}, families) {
  const catalogue = pack.sources?.families || pack.sources || {};
  const used = tokens(build.activeSources), requested = Array.isArray(families) ? families : Object.keys(catalogue);
  const result = Object.create(null);
  const tier = pack.sources?.costTierOrder || [];
  for (const key of requested) {
    if (!own(catalogue,key)) continue;
    for (const source of catalogue[key].sourcesBySlot || []) {
      if (!source?.slot || contains(used, [source])) continue;
      if (typeof pack.wordingRules?.sourceEligible === 'function' && !pack.wordingRules.sourceEligible(source,build)) continue;
      if (Array.isArray(build.unavailableSlots) && build.unavailableSlots.includes(source.slot) && !source.swapEligible) continue;
      const cautions = [...(source.cautions || [])];
      if (build.economyMode === 'ssf' && (source.tradeOnly || source.ssfRestricted || /unique/.test(source.costClass || ''))) {
        cautions.push('Check whether this is realistic to obtain without trading.');
      }
      const slot = result[source.slot] ||= Object.create(null);
      (slot[source.costClass || 'unknown_cost'] ||= []).push({ ...source, family: key, cautions });
    }
  }
  return Object.fromEntries(Object.entries(result).map(([slot, costs]) => [slot, Object.fromEntries(Object.entries(costs)
    .sort(([a],[b]) => (tier.indexOf(a)+1 || 999)-(tier.indexOf(b)+1 || 999) || a.localeCompare(b)))]));
}
/** Every match, the most telling first. A caller that has room for fewer has to say how many it left out. */
function matchPatchDiffs(pack, inputs, question = '') {
  const ids = tokens(inputs), q = norm(question);
  const weight = k => ({ condition: 0, wording: 1, numbers: 2 })[k] ?? 3;
  return rows(pack.patchDiffs, 'entries').filter(row => {
    const names = [row.id,row.nodeId,row.name,row.normalizedName,row.normalizedKey].map(norm).filter(Boolean);
    return names.some(key => ids.has(key)) || [row.name,row.normalizedName,row.normalizedKey].map(norm).some(name =>
      name.length >= 4 && (' ' + q.replace(/[^\p{L}\p{N}' -]+/gu,' ') + ' ').includes(' ' + name + ' '));
  }).sort((a,b) => weight(a.changeType || a.kind || a.classification)-weight(b.changeType || b.kind || b.classification)
    || String(a.name).localeCompare(String(b.name)));
}
module.exports = { classifyStates, unusedSources, matchPatchDiffs, mutuallyExclusive, norm };

'use strict';

const { classifyStates, unusedSources } = require('./state-unused-engine');
const { rows } = require('./pack-contract');
const { solveBreakEven } = require('./breakeven-solver');

const limitsFor = slim => slim ? { budgetMs:3000, states:6, path:8, pairs:16, pieces:8 }
  : { budgetMs:6000, states:12, path:10, pairs:40, pieces:16 };
function synergyLift({ both, left, right }) {
  return [both,left,right].every(Number.isFinite) ? both-left-right : null;
}
function stackContributions(contributions = [], rules = {}, context = {}) {
  const groups = new Map();
  for (const piece of contributions) {
    const value = piece?.value, key = piece?.family;
    if (!key || !Number.isFinite(value) || piece.active === false) continue;
    if (piece.appliesTo && piece.appliesTo !== context.scope) continue;
    const rule = Object.hasOwn(rules,key) ? rules[key] : null;
    if (typeof rule?.applies === 'function' && !rule.applies(piece, context)) continue;
    const state = groups.get(key) || { family:key, total:0, sources:[] };
    state.total += value;
    state.sources.push({ ...piece, locationDriven: Boolean(piece.radiusJewel || piece.anoint || piece.pathingBridge) });
    groups.set(key,state);
  }
  return [...groups.values()].sort((a,b)=> a.family.localeCompare(b.family));
}
function multiplicativePair({ x, y, nextX, nextY, mode }) {
  if (![x,y,nextX,nextY].every(v=>Number.isFinite(v) && v > 0)) return null;
  const [base, after] = mode === 'ratio' ? [x/y,nextX/nextY] : [x*y,nextX*nextY];
  return { before:base, after, gainPct:100*(after/base-1),
    bottleneck: mode === 'ratio' ? (nextX/x <= y/nextY ? 'first' : 'second') : (nextX/x <= nextY/y ? 'first' : 'second') };
}
async function runSynergySearch(pack, build, options = {}) {
  const limits = limitsFor(options.slimMode === true), adapter = options.adapter || pack.calculatorAdapter;
  const config = build.config || {};
  const states = classifyStates(pack,build), ranked = states.filter(x=>x.status !== 'unattainable')
    .sort((a,b)=>Number(b.hasPayoff)*3+Number(b.hasProducer)-Number(a.hasPayoff)*3-Number(a.hasProducer) || a.id.localeCompare(b.id))
    .slice(0,limits.states);
  const byId = new Map(rows(pack.states,'mechanics').map(row=>[row.id,row]));
  const pairIdeas = [];
  for (const state of ranked) {
    const entry = byId.get(state.id);
    if (!entry || state.conflicts.some(key=>config[key])) continue;
    for (const left of (entry.appliers || []).slice(0,3)) for (const right of [...(entry.rewards||[]),...(entry.consumers||[])].slice(0,3)) {
      pairIdeas.push({ state:state.id, left, right, ...(left.unread || right.unread ? { kind:'unread_synergy_pair',confidence:'mechanics_map_only_until_measured' } : {}) });
    }
  }
  const stocks = stackContributions(build.contributions,pack.stackRules,build);
  const unused = unusedSources(pack,build, options.families || stocks.map(row=>row.family));
  const pieces = Object.values(unused).flatMap(costs=>Object.values(costs).flat()).slice(0,limits.pieces);
  const receipt = options.receipt || (typeof adapter?.runSynergyScan === 'function'
    ? await adapter.runSynergyScan(build.xml,{ slimMode:options.slimMode === true, budgetMs:limits.budgetMs })
    : null);
  if (receipt?.stateRestored === false || receipt?.ok === false) return {
    limits, states, candidates:ranked, wakes:[], pairs:[], stocks, unused, nextPieces:[],
    truncated:receipt.truncated === true, measured:false,
  };
  const pairs = (receipt?.pairs || receipt?.synergyPairs || pairIdeas).slice(0,limits.pairs).map(row=>{
    const lift = Number.isFinite(row.lift) ? row.lift : synergyLift(row);
    return { ...row, synergyLift:lift, measured:lift!==null };
  });
  const gain = row => Number.isFinite(row.gainPct) ? row.gainPct : Number.isFinite(row.percent) ? row.percent : -Infinity;
  const nextPieces = [...(receipt?.nextPieces || pieces)].sort((a,b)=>gain(b)-gain(a) || String(a.name ?? a.source).localeCompare(String(b.name ?? b.source))).slice(0,limits.pieces);
  return { limits, states, candidates:ranked, wakes:(receipt?.wakes || receipt?.wokeUp || []).map(row=>({ ...row,
    ...(row.breakEven ? { breakEven:solveBreakEven(row.breakEven) } : {}) })), pairs, stocks, unused, nextPieces,
    truncated:receipt?.truncated === true, measured:receipt?.ok === true };
}
module.exports = { limitsFor, synergyLift, stackContributions, multiplicativePair, runSynergySearch };

'use strict';

const { pack, getSharedPoe2LocalIndex } = require('./coach-packs/poe2-1.0');
const { compareBossBenchmarks } = require('./coach-core/defense-comparator');
const { solveBreakEven } = require('./coach-core/breakeven-solver');
const { matchPatchDiffs } = require('./coach-core/state-unused-engine');
const { habitDecision, normalizeHabitNotes } = require('./coach-core/habit-memory-bridge');

const COACH_1_0_1_RULES = [
  'Ask why the player keeps a choice before calling it weak when the calculation finds no effect. Never nag them to remove a kept choice.',
  'When creator approaches disagree, describe their trade-offs side by side and ask which fits the player. Do not treat them as rules.',
  'PoE 2 1.0.1: Exposure is normally -30%, each Withered stack raises all damage over time taken by 5% (up to ten), and the maximum is six Charm Slots. A level 17 Curse stops at enemy level 78; use level 18+ above it.',
  'Treat open in-game checks as unverified. Never propose weapon set 3 in a .build v1 export.',
].join(' ');
const clean = (value, limit = 100) => typeof value === 'string'
  ? value.replace(/[\u0000-\u001f\u007f-\u009f<>{}\[\]]/g,' ').trim().slice(0, limit) : '';
const array = value => Array.isArray(value) ? value : [];
const plain = value => value && typeof value === 'object' && !Array.isArray(value);
const finite = Number.isFinite;
const finitePct = value => finite(value) && Math.abs(value) < 100000 && (Math.round(value * 10) / 10);
const nameKey = value => clean(value,120).toLowerCase();
const distinct = list => [...new Set(list.filter(Boolean))];
const fmt = (value, units = '%') => (value > 0 ? '+' : '') + value + units;
const switchLabels = new Map(pack.switches.switches.map(row => [row.var, clean(row.label,140)]));

function exactLocalPoE2Evidence(question) {
  const q = clean(question,280);
  if (!q) return '';
  const index = getSharedPoe2LocalIndex();
  const entity = q.replace(/^(?:(?:what is|what are|what does|explain|tell me about)\s+(?:the\s+)?)/i,'').replace(/\s+(?:do|mean|work)$/i,'').replace(/[?.!]+$/,'').replace(/\s+(?:do|mean|work)$/i,'').trim();
  if (!entity || entity.length < 3 || entity.split(/\s+/).length > 8) return '';
  const rows = index.query(1,{name:entity});
  const mechanics = rows.find(row=>row.kind === 'mechanic' || row.glossary || row.questionToAsk);
  const rule = clean(mechanics?.glossary,320);
  const diff = rows.find(row=>row.kind === 'patch_changed');
  if (rule) return clean(mechanics.name) + ': ' + rule;
  if (diff && clean(diff.after,230)) return clean(diff.name) + ' (patch comparison): ' + clean(diff.after,230);
  return '';
}

function selectCoachCardsForPrompt({ question='', pobLab, synergyScan, mode='coach', habitNotes=[] }={}) {
  const q = clean(question, 800);
  const diagnostics = array(pobLab?.mechanicProfile?.diagnostics).slice(0,24).map(row=>clean(row?.code,65));
  const measured = synergyScan?.ok === true && synergyScan.stateRestored === true ? synergyScan : null;
  const states = array(measured?.states).slice(0,180).filter(s=>s?.status==='already_on' || s?.status==='build_attainable')
    .flatMap(r=>[clean(r.switchId,100),switchLabels.get(r.switchId)]).filter(Boolean);
  const families = array(measured?.stacks).slice(0,12).map(row=>clean(row?.family,65));
  const entities = [...array(pobLab?.topPassives).slice(0,16).map(row=>clean(row?.name)),
    ...normalizeHabitNotes(habitNotes).filter(row=>row.status==='active').slice(0,8).map(row=>row.entityName)];
  return getSharedPoe2LocalIndex().query(3,{question:q,diagnosticCodes:diagnostics,states,statFamilies:families,entities,council:mode==='council'});
}

function filterKeptPickWarnings(rows, habitNotes) {
  const kept = new Set(normalizeHabitNotes(habitNotes).filter(row=>row.status==='active' && row.entityKind==='passive')
    .map(row=>nameKey(row.entityName)));
  return array(rows).filter(row => !kept.has(nameKey(row?.name || row?.nodeName || row?.node)) ||
    !['no_effect_found','weak','weak_allocated','respec_candidate'].includes(row?.reason || row?.code || row?.kind));
}

function filterLabForHabits(lab, habitNotes) {
  if (!plain(lab)) return lab;
  const out = { ...lab };
  for (const key of ['weakAllocated','weakAllocatedNotables','respecCandidates','quietPassives','worstPassives']) {
    if (Array.isArray(out[key])) {
      const isWeakList = !['quietPassives'].includes(key);
      out[key] = isWeakList ? out[key].filter(row => habitDecision({habitNotes},{name:row?.name || row?.nodeName,kind:'passive'}).action !== 'keep_note')
        : filterKeptPickWarnings(out[key],habitNotes);
    }
  }
  return out;
}

function findCoachSynergy(results) {
  return array(results).find(row=>row?.ok===true && row.tool==='run_synergy_scan' && row.data?.stateRestored===true)?.data ||
    array(results).find(row=>row?.ok===true && row.kind==='synergy' && row.stateRestored===true) || null;
}

function formatClipCheck(prompt, clipContext='') {
  if (prompt?.needed !== true) return '';
  const context = clean(clipContext,600);
  if (/\b(?:disabled|recorder off|not recording|capture is off)\b/i.test(context)) {
    return 'The clip recorder is off. If you want to check this in a fight, use an existing clip or turn recording on yourself first.';
  }
  const seconds = /\b(\d{1,3})\s*(?:seconds|sec|s)\b/i.exec(context)?.[1];
  const tool = /\bWatch Me Now\b/i.test(context) ? 'Watch Me Now' : 'Grab Current Clip';
  return clean(prompt.questionForClip,200) + ' If available, use your ' + tool + ' control' + (seconds ? ' (buffer: '+seconds+' seconds)' : '') + '. Nothing is captured automatically.';
}

function explainSynergy({question, pobLab, scan, habitNotes, clipContext}) {
  if (scan?.ok!==true || scan?.stateRestored!==true) return [];
  const out=[];
  const kept = new Set(normalizeHabitNotes(habitNotes).filter(x=>x.status==='active').map(x=>nameKey(x.entityName)));
  const related = array(scan.wokeUp).slice(0,32);
  const always = array(pobLab?.nextPassives).filter(row=>row?.unconditional===true && row.metricLabel!=='Avg Hit' && finite(row?.dpsDeltaPct) && finite(row?.points) && row.points>0)
    .sort((a,b)=>b.dpsDeltaPct/b.points-a.dpsDeltaPct/a.points)[0];
  let shown=0;
  for (const row of related) {
    if (shown>=4) break;
    const node=clean(row?.node);
    const on=finitePct(row?.deltaOn?.dps), off=finitePct(row?.deltaOff?.dps);
    if(!node || kept.has(nameKey(node)) || !finite(on) || !finite(off) || !finite(row.points) || row.points<=0) continue;
    const label=switchLabels.get(row.state) || 'the modeled condition';
    out.push(node + ': '+fmt(off)+' damage with the condition off; '+fmt(on)+' with '+label.replace(/\?$/,'')+' enabled. Uptime is not measured.');
    if(always) {
      const result=solveBreakEven({gA:always.dpsDeltaPct,gCOn:on,gCOff:off,benchmarkCost:always.points,candidateCost:row.points,
        candidate:node,benchmark:clean(always.name),isConsumed:array(scan.states).some(value=>value?.switchId===row.state && value.consumed===true)});
      if (finite(result.breakEvenUptimePct) && result.status!=='always_wins') out.push('Compared with '+clean(always.name)+', break-even is '+result.breakEvenUptimePct+'% uptime. That is a threshold, not a guarantee.');
      const clip=formatClipCheck(result.clipCheckPrompt,clipContext);
      if(clip && !out.includes(clip)) out.push(clip);
    }
    shown++;
  }
  for(const row of array(scan.synergyPairs).slice(0,3)){
    const a=clean(row?.a),b=clean(row?.b);
    if(!a || !b)continue;
    out.push(a+' + '+b+': '+(row.kind==='unread_synergy_pair'?'Part of this interaction is not read by Path of Building.'
      :finite(row.lift)?'The local comparison measured '+fmt(finitePct(row.lift),' percentage points')+' beyond their individual gains.':'A possible combination; not yet measured.'));
  }
  for(const row of array(scan.stacks).slice(0,3)){
    if(!finite(row?.total) || !clean(row.family))continue;
    out.push('Current '+clean(row.family).replace(/_/g,' ')+': '+row.total+(finite(row.overlap)?'; modeled overlap '+row.overlap.toFixed(2):'')+'.');
  }
  for(const row of array(scan.nextPieces).slice(0,3)){
    if (!clean(row?.source) || !finite(finitePct(row.percent))) continue;
    out.push(clean(row.slot)+': '+clean(row.source)+' ('+fmt(finitePct(row.percent))+'). Isolated stat check, not a complete gear swap.');
  }
  const measuredMax = scan.baseline?.maxHit;
  if(/\b(?:boss|pinnacle|dodge|one[- ]shot|defen[cs]e|surviv)\w*/i.test(question) && plain(measuredMax)){
    const benchmark = compareBossBenchmarks(pack,{maxHit:measuredMax}).filter(b=>b.dodgeMandatory || b.coversModel===false).slice(0,3);
    for(const row of benchmark)out.push((clean(row.name)||clean(row.encounter)||'Boss hit')+': '+(row.dodgeMandatory?'Dodge this hit. Do not count Block, Evasion, or unverified Deflection.':'Your measured maximum hit is below this modeled reference.')+' The boss estimate is provisional.');
    if(benchmark.length) {
      const result=solveBreakEven({lethalDefense:true});
      const clip=formatClipCheck(result.clipCheckPrompt,clipContext);
      if(clip && !out.includes(clip))out.push(clip);
    }
  }
  if(scan.truncated===true)out.push('The check ended early at its time limit. Missing results do not mean zero effect.');
  return out;
}

function formatCoachContext({question='',pobLab,synergyScan,mode='coach',habitNotes=[],clipContext='', activeSources=[]}={}){
  const q=clean(question,800);
  const card=selectCoachCardsForPrompt({question:q,pobLab,synergyScan,mode,habitNotes});
  const rows=explainSynergy({question:q,pobLab,scan:synergyScan,habitNotes,clipContext});
  const index=getSharedPoe2LocalIndex();
  const mechanic = q.replace(/^.*\b(?:for|about|use|of)\s+/i,'').replace(/[?.!]+$/,'').trim();
  if (mechanic && mechanic.length <= 60) {
    const family=Object.entries(pack.sources.families).find(([key, row])=>[key,clean(row.label).toLowerCase()].includes(mechanic.toLowerCase()));
    if(family){
      const sources=index.query(2,{mechanic:family[0],families:[family[0]],build:{activeSources:array(activeSources).slice(0,150)}}).unused;
      for(const [slot,costs] of Object.entries(sources).slice(0,3)){
        const [cost,items]=Object.entries(costs)[0] || [];
        const name=clean(items?.[0]?.name);
        if(name)rows.push('Possible source to check: '+name+' ('+clean(slot)+', '+clean(cost).replace(/_/g,' ')+'). Not a recommendation without a build check.');
      }
    }
  }
  const patches=matchPatchDiffs(pack, array(activeSources).slice(0,150),q);
  for(const row of patches) if(clean(row.name)) rows.push('Patch change: '+clean(row.name)+'. Verify the current wording before comparing it.');
  const evidence=exactLocalPoE2Evidence(q);
  return [card.prompt, evidence, rows.length?'Local conditional checks and context:\n'+rows.join('\n').slice(0,2300):''].filter(Boolean).join('\n\n');
}

module.exports = { COACH_1_0_1_RULES, exactLocalPoE2Evidence, selectCoachCardsForPrompt, formatCoachContext, findCoachSynergy, filterKeptPickWarnings, filterLabForHabits, formatClipCheck };

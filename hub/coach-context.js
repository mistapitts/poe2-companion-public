'use strict';

const { pack, getSharedPoe2LocalIndex, cardStateSignals } = require('./coach-packs/poe2-1.0');
const { compareBossBenchmarks } = require('./coach-core/defense-comparator');
const { solveBreakEven } = require('./coach-core/breakeven-solver');
const { matchPatchDiffs } = require('./coach-core/state-unused-engine');
const { habitDecision, normalizeHabitNotes } = require('./coach-core/habit-memory-bridge');
const { compactCoachScan } = require('./coach-scan-receipt');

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
  const measured = (Array.isArray(synergyScan) ? synergyScan : [synergyScan]).filter(scan=>scan?.ok===true && scan.stateRestored===true);
  const states = distinct(measured.flatMap(scan=>array(scan.states)).filter(s=>s?.status==='already_on' || s?.status==='build_attainable')
    .flatMap(r=>cardStateSignals(r.switchId,switchLabels.get(r.switchId)))).slice(0,180);
  const families = distinct(measured.flatMap(scan=>array(scan.stacks)).map(row=>clean(row?.family,65))).slice(0,12);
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
  for (const key of ['weakAllocated','weakAllocatedNotables','respecCandidates','respecWins','quietPassives','explainedQuietPassives','worstPassives']) {
    if (Array.isArray(out[key])) {
      const isWeakList = !['quietPassives'].includes(key);
      out[key] = isWeakList ? out[key].filter(row => habitDecision({habitNotes},{name:row?.name || row?.nodeName,kind:'passive'}).action !== 'keep_note')
        : filterKeptPickWarnings(out[key],habitNotes);
    }
  }
  return out;
}

function findCoachSynergies(results) {
  return array(results).flatMap(row => {
    if (row?.ok!==true) return [];
    const scan = row.tool==='run_synergy_scan' ? row.data : row.kind==='synergy' ? row : null;
    if (scan?.ok!==true || scan.stateRestored!==true) return [];
    return [scan];
  });
}
const findCoachSynergy = results => findCoachSynergies(results)[0] || null;
const characterLabel = value => clean(typeof value === 'string' ? value : value?.characterName || value?.name);
const groupIndex = value => {
  if (typeof value!=='number' && !(typeof value==='string' && /^\d+$/.test(value.trim()))) return null;
  const group=Number(value);
  return Number.isSafeInteger(group) && group>=1 && group<=100 ? group : null;
};
const rawPct = value => finite(value) && Math.abs(value)<100000;
function activeSourcesForBuild(build) {
  const names = [];
  const append = value => {
    const label = clean(typeof value==='string' ? value : value?.name || value?.label || value?.nodeName);
    if (label) names.push(label);
  };
  const equipment = plain(build?.equipped) ? build.equipped : build?.gear || {};
  const activeSet = Number(build?.measuredWeaponSet || build?.activeWeaponSet || 1);
  for (const [slot,item] of Object.entries(equipment)) {
    if (!item || item.active===false || item.weaponSetActive===false || item.enabled===false) continue;
    if (/^Weapon [12](?: Swap| Set [23])?$/i.test(slot)) {
      const set = / Set ([23])$/i.exec(slot)?.[1] || (/ Swap$/i.test(slot) ? 2 : 1);
      if (Number(set)!==activeSet) continue;
    }
    append(item); append(item.baseType); append(item.anointment || item.anoint || item.anointedPassive);
  }
  for (const group of array(build?.skills)) {
    if (group?.enabled===false || group?.active===false || group?.weaponSetActive===false ||
        (Array.isArray(group?.weaponSets) && group.weaponSets.length && !group.weaponSets.map(Number).includes(activeSet))) continue;
    for (const gem of [group?.activeSkill,...array(group?.gems),...array(group?.supports)]) {
      if (gem?.enabled!==false && gem?.active!==false) append(gem);
    }
  }
  const allocated = new Set(array(build?.passiveNodes).filter(id=>Number.isSafeInteger(Number(id)) && Number(id)>0).map(Number));
  for (const mechanic of array(pack.states.mechanics)) {
    for (const node of [...array(mechanic.appliers),...array(mechanic.rewards),...array(mechanic.consumers)]) {
      if (allocated.has(Number(node?.nodeId))) append(node);
    }
  }
  for (const field of ['allocatedPassives','passiveNodes','notableNames','anointments','flasks','charms','jewels']) {
    for (const row of array(build?.[field])) if (row?.allocated!==false && row?.active!==false && row?.equipped!==false) append(row);
  }
  return distinct(names).slice(0,150);
}

function formatClipCheck(prompt, clipContext='') {
  if (prompt?.needed !== true) return '';
  const context = clean(clipContext,600);
  if (context === 'no_builtin_clip_control') return clean(prompt.questionForClip,200)+' You can use an existing clip to check this. Nothing is captured automatically.';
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
  const measuredGroup=groupIndex(scan.socketGroupIndex);
  const inGroup=row=>measuredGroup===null || (groupIndex(row?.socketGroupIndex) ?? groupIndex(pobLab?.socketGroupIndex))===measuredGroup;
  const gain=row=>rawPct(row?.rawDpsDeltaPct) ? row.rawDpsDeltaPct : row?.dpsDeltaPct;
  const alternatives = [...array(pobLab?.nextPassives).filter(inGroup), ...array(scan.unconditionalAlternatives)]
    .filter(row=>row?.unconditional===true && row.metricLabel!=='Avg Hit' && rawPct(gain(row)) && finite(row?.points) && row.points>0)
    .sort((a,b)=>gain(b)/b.points-gain(a)/a.points);
  let shown=0;
  for (const row of related) {
    if (shown>=4) break;
    const node=clean(row?.node);
    const metrics = {dps:'damage',avgHit:'average hit',weakestMaxHit:'weakest maximum hit',minionLife:'minion life',minionLimit:'minion limit'};
    const metric = Object.keys(metrics).filter(key=>!(key==='avgHit' && scan.baseline?.metricLabel==='DPS') &&
      !(key==='dps' && scan.baseline?.metricLabel==='Avg Hit') && rawPct(row?.deltaOn?.[key]) && rawPct(row?.deltaOff?.[key]))
      .sort((a,b)=>Math.abs(row.deltaOn[b]-row.deltaOff[b])-Math.abs(row.deltaOn[a]-row.deltaOff[a]))[0];
    if(!node || !metric || kept.has(nameKey(node)) || !finite(row.points) || row.points<=0) continue;
    const on=finitePct(row.deltaOn[metric]), off=finitePct(row.deltaOff[metric]);
    const label=switchLabels.get(row.state) || 'the modeled condition';
    const probe = row.probeValue ?? row.probe;
    const at = finite(probe) ? ' at '+probe+(/stack/i.test(row.state) ? ' stacks' : '') : ' enabled';
    out.push(node + ': '+fmt(off)+' '+metrics[metric]+' with the condition off; '+fmt(on)+' with '+label.replace(/\?$/,'')+at+'. Uptime is not measured.');
    const always = alternatives.find(pick=>(!pick.state || pick.state===row.state) && nameKey(pick.name)!==nameKey(node));
    if(always && metric==='dps' && row.active!==true) {
      const result=solveBreakEven({gA:gain(always),gCOn:row.deltaOn[metric],gCOff:row.deltaOff[metric],benchmarkCost:always.points,candidateCost:row.points,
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
  const defensiveQuestion=/\b(?:surviv\w*|dodge|avoid|block|unblockable|mitigat\w*|defen[cs]e|one[- ]shot|incoming|lethal|max(?:imum)? hit|damage taken)\b/i.test(question);
  const offensiveQuestion=/\b(?:supports?|my skill|my slam|my attack|our skill|damage output|dps)\b/i.test(question);
  const encounterHit=/\bred[- ]?flash\b/i.test(question) ||
    (!offensiveQuestion && /\b(?:boss(?:es)?|pinnacle|t\d+)\b/i.test(question) &&
      /\b(?:hit|hits|slam|slams|attack|attacks)\b/i.test(question));
  if ((defensiveQuestion || encounterHit) && plain(measuredMax)) {
    const phrase = value => ' '+clean(value,400).toLowerCase().replace(/[^a-z0-9]+/g,' ').trim()+' ';
    const q=phrase(question);
    const all=compareBossBenchmarks(pack,{maxHit:measuredMax});
    const byMove=all.filter(row=>row.name && (q.includes(phrase(row.name)) ||
      q.includes(phrase(clean(row.name).replace(new RegExp('^'+String(row.encounter).replace(/[^a-z0-9 ]/gi,'')+'\\s+','i'),'')))));
    const byEncounter=all.filter(row=>row.encounter && q.includes(phrase(row.encounter)) ||
      row.name && q.includes(phrase(clean(row.name).split(/\s|:/)[0])));
    const requestsRed=/\b(?:red[- ]?flash|unblockable|slams?)\b/i.test(question);
    const candidates=byMove.length ? byMove : byEncounter.length ? byEncounter :
      all.filter(b=>requestsRed || b.dodgeMandatory || b.coversModel===false);
    const red=candidates.filter(row=>row.redFlash===true);
    const explicitRed=/\b(?:red[- ]?flash|unblockable)\b/i.test(question);
    const relevant=requestsRed && (explicitRed || !byMove.length) ? red : candidates;
    const groups=pack.bossBenchmarks.damageGroups || {};
    const damage=distinct([...Object.keys(measuredMax),...Object.values(groups).flat(),...all.map(row=>row.damageType)])
      .find(type=>type && q.includes(phrase(type)));
    const specific=damage ? relevant.filter(row=>row.damageType===damage ||
      groups[row.damageType]?.includes(damage)) : [];
    const exactType=specific.filter(row=>row.damageType===damage);
    const benchmark=(exactType.length ? exactType : damage ? specific : relevant).slice(0,3);
    if (requestsRed && !benchmark.length) out.unshift('No modeled red-flash reference matched this encounter. Do not assume an ordinary hit is equivalent.');
    const show=value=>finite(value) ? String(Math.round(value)) : 'not available';
    const warnings=benchmark.map(row=>{
      const group=groups[row.damageType];
      const explicitType=damage && group?.includes(damage) ? damage : null;
      const type=explicitType || group?.filter(key=>finite(measuredMax[key])).sort((a,b)=>measuredMax[a]-measuredMax[b])[0] || row.damageType;
      const capacity=explicitType ? measuredMax[explicitType] : row.capacity;
      return (clean(row.name)||clean(row.encounter)||'Boss hit')+' ('+(clean(type)||'damage type not verified')+'): measured Max Hit '+show(capacity)+
        '; modeled reference '+show(row.rawHitCeiling)+'. '+(row.dodgeMandatory?'Dodge this hit. Do not count Block, Evasion, or unverified Deflection.':'The boss estimate is provisional.');
    });
    out.unshift(...warnings);
    if(benchmark.length) {
      const result=solveBreakEven({lethalDefense:true});
      const clip=formatClipCheck(result.clipCheckPrompt,clipContext);
      if(clip && !out.includes(clip))out.push(clip);
    }
  }
  if(scan.truncated===true)out.unshift('The check ended early at its time limit. Missing results do not mean zero effect.');
  if(scan.payloadCompacted===true)out.unshift('The check includes the highest-ranked results. Omitted results are not zero.');
  return out;
}

function formatVerifiedCoachSimContext({verifiedRequests, simulationResults, ...context}={}) {
  const submitted=array(simulationResults).filter(row=>row?.notRun!==true);
  const verified=array(verifiedRequests).flatMap((request,i)=>{
    if (request?.kind!=='synergy') return [];
    const result=submitted[i];
    const label=String(request.label || request.queryType || request.kind).slice(0,80);
    const requested=groupIndex(request.skillGroupIndex ?? request.socketGroupIndex);
    const measured=groupIndex(result?.socketGroupIndex);
    const accepted=result?.kind==='synergy' && result.label===label && result.ok===true && result.stateRestored===true &&
      (requested===null || measured===requested);
    const owner=characterLabel(result?.character) ? result.character : characterLabel(context.build);
    return [accepted ? compactCoachScan({...result,character:owner,socketGroupIndex:measured ?? undefined}) : {ok:false}];
  });
  return [formatCoachContext({...context,synergyScan:verified,clipContext:'no_builtin_clip_control'}),
    verified.some(row=>row.ok!==true) ? 'A requested local synergy check did not finish. Do not infer results from the missing check.' : '']
    .filter(Boolean).join('\n\n');
}
function formatCoachContext({question='',pobLab,synergyScan,mode='coach',habitNotes=[],clipContext='', activeSources=[], build}={}){
  const q=clean(question,800);
  activeSources=distinct([...array(activeSources),...activeSourcesForBuild(build)]);
  const scans=(Array.isArray(synergyScan) ? synergyScan : [synergyScan]).filter(s=>s?.ok===true && s.stateRestored===true).slice(0,8);
  const card=selectCoachCardsForPrompt({question:q,pobLab,synergyScan:scans,mode,habitNotes});
  const current=characterLabel(build);
  const limit=Math.floor(2200/Math.max(1,scans.length));
  const rows=scans.flatMap(scan=>{
    const name=characterLabel(scan.character);
    const sameCharacter=name && current ? name.toLowerCase()===current.toLowerCase() : scans.length===1 && !name;
    const notes=explainSynergy({question:q,pobLab:sameCharacter?pobLab:undefined,scan,habitNotes:sameCharacter?habitNotes:[],clipContext});
    if (!notes.length) return name ? ['Local synergy check for '+name+': no relevant findings.'] : [];
    const title=name?'Local synergy check for '+name+':\n':'';
    const room=limit-title.length;
    const kept=[];
    for (const line of notes) {
      if ([...kept,line].join('\n').length>room-28) break;
      kept.push(line);
    }
    return [title+kept.join('\n')+(kept.length<notes.length ? '\nMore local results omitted.' : '')];
  });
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

module.exports = { COACH_1_0_1_RULES, exactLocalPoE2Evidence, selectCoachCardsForPrompt, formatCoachContext, formatVerifiedCoachSimContext, findCoachSynergy, findCoachSynergies, activeSourcesForBuild, filterKeptPickWarnings, filterLabForHabits, formatClipCheck };

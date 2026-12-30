'use strict';
const {mergeGemCopies}=require('./coach-gem-copies');
const { knownSkillTags, knownSkillDescription, knownConditionNode } = require('./skill-tags');

const { anoints, anointedPassives, bundledNotable } = require('./coach-anoints');
const { pack, getSharedPoe2LocalIndex, cardStateSignals } = require('./coach-packs/poe2-1.0');
const { compareBossBenchmarks } = require('./coach-core/defense-comparator');
const { solveBreakEven } = require('./coach-core/breakeven-solver');
const { matchPatchDiffs } = require('./coach-core/state-unused-engine');
const { habitDecision, normalizeHabitNotes } = require('./coach-core/habit-memory-bridge');
const { compactCoachScan } = require('./coach-scan-receipt');
const { normalizeQueryType, matchesSkillWeaponSet } = require('./coach-sim-schema');
const { coachWeaponSet } = require('./pob-parser');
const onWeaponSet = (group,set) => {
  const bound=coachWeaponSet(String(group?.slot || '').trim());
  if (bound && bound!==set) return false;
  // A present empty list is the result of switching the group off in every set.
  // Only missing assignment metadata permits the unrestricted fallback.
  if (Array.isArray(group?.weaponSets)) return group.weaponSets.some(value=>Number(value)===set);
  const only=Number(group?.weaponSet);
  return ![1,2,3].includes(only) || only===set;
};

const COACH_1_0_1_RULES = [
  'Ask why the player keeps a choice before calling it weak when the calculation finds no effect. Never nag them to remove a kept choice.',
  'When creator approaches disagree, describe their trade-offs side by side and ask which fits the player. Do not treat them as rules.',
  'PoE 2 1.0.1: Exposure is normally -30%, each Withered stack raises all damage over time taken by 5% (up to ten), and the maximum is six Charm Slots. A level 17 Curse stops at enemy level 78; only recommend leveling a Curse to 18+ if the character can afford its Intelligence requirement after all suggested gear changes — otherwise compare keeping it, solving attributes cleanly, or using a lower-requirement debuff/damage option.',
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
// Evidence identity is not a Markdown label: "[Storm]" and "Storm" are
// different characters. Reject malformed identities rather than flattening them.
const characterLabel=value=>{
  const name=typeof value==='string'?value:value?.characterName || value?.name;
  if (typeof name!=='string') return '';
  const label=name.normalize('NFKC').trim();
  return label.length<=120 && !/[\u0000-\u001f\u007f-\u009f<>{}\u202a-\u202e\u2066-\u2069]/u.test(label)?label:'';
};
const characterKey=value=>characterLabel(value).toLowerCase();
const groupIndex = value => {
  if (typeof value!=='number' && !(typeof value==='string' && /^\d+$/.test(value.trim()))) return null;
  const group=Number(value);
  return Number.isSafeInteger(group) && group>=1 && group<=100 ? group : null;
};
const rawPct = value => finite(value) && Math.abs(value)<100000;
function activePassiveFilter(build) {
  const set=Number(build?.measuredWeaponSet ?? build?.activeWeaponSet);
  if (![1,2,3].includes(set)) return () => true;
  const tree=build?.weaponSetNodes ?? build?.passives?.weaponSetNodes;
  const nodeKey=value=>{
    const id=plain(value)?value.nodeId ?? value.id:value;
    return /^\d{1,16}$/.test(String(id ?? ''))?String(id).replace(/^0+(?=\d)/,''):'';
  };
  const assignments=new Map();
  if (plain(tree)) for (const n of [1,2,3]) for (const row of array(tree[n]).slice(0,1500)) {
    const id=nodeKey(row);
    if (!id) continue;
    if (!assignments.has(id)) assignments.set(id,new Set());
    assignments.get(id).add(n);
  }
  // Some receipts index by node rather than by weapon set. Neither shape may
  // override a conflicting assignment in the other: an uncertain node is not an active source.
  for (const byNode of [build?.passiveWeaponSets,build?.passives?.passiveWeaponSets]) {
    if (!plain(byNode)) continue;
    for (const [rawId,rawSets] of Object.entries(byNode).slice(0,1500)) {
      const id=nodeKey(rawId);
      const reported=new Set((Array.isArray(rawSets)?rawSets.slice(0,3):[rawSets]).map(Number).filter(n=>[1,2,3].includes(n)));
      if (!id || !reported.size) continue;
      const prior=assignments.get(id);
      assignments.set(id,prior ? new Set([...prior].filter(n=>reported.has(n))) : reported);
    }
  }
  const isActive=row=>{
    if (row?.allocated===false || row?.weaponSetActive===false || row?.active===false) return false;
    const bound=assignments.get(nodeKey(row));
    if (bound) return bound.has(set);
    if (Array.isArray(row?.weaponSets)) {
      const sets=row.weaponSets.map(Number).filter(n=>[1,2,3].includes(n));
      if (sets.length) return sets.includes(set);
    }
    const only=Number(row?.weaponSet);
    return ![1,2,3].includes(only) || only===set;
  };
  const labels=new Map();
  const noteLabel=row=>nameKey(plain(row)?row.name || row.label || row.nodeName:row);
  const recordLabel=row=>{
    const label=noteLabel(row);
    if (label && row.allocated!==false) labels.set(label,Boolean(labels.get(label) || isActive(row)));
  };
  for (const row of [...array(build?.allocatedPassives),...array(build?.passiveNodes)].slice(0,3000)) {
    if (plain(row) && (nodeKey(row) || row.weaponSet || row.weaponSets?.length || row.weaponSetActive===false)) recordLabel(row);
  }
  if (assignments.size) {
    const allocatedIds=new Set(array(build?.passiveNodes).map(nodeKey));
    for (const mechanic of array(pack.states.mechanics)) {
      for (const row of [...array(mechanic.appliers),...array(mechanic.rewards),...array(mechanic.consumers)]) {
        if (allocatedIds.has(nodeKey(row))) recordLabel(row);
      }
    }
  }
  return row=>Boolean(isActive(row) && (nodeKey(row) || labels.get(noteLabel(row))!==false));
}

function activeItems(build, set) {
  const equipment=plain(build?.equipped) ? build.equipped : build?.gear || {};
  const jewels=array(build?.jewels).filter(item=>item && item.allocated!==false && item.equipped!==false &&
    item.active!==false && item.enabled!==false && item.weaponSetActive!==false && onWeaponSet(item,set));
  const worn=Object.entries(equipment).filter(([slot,item])=>item && item.equipped!==false && item.active!==false &&
    item.weaponSetActive!==false && item.enabled!==false && onWeaponSet({slot:slot.replace(/ Set 2$/i,' Swap')},set)).map(([,item])=>item);
  return [...worn,...jewels];
}

// XML supplies IDs. Prefer detailed allocations and their weapon set
// restrictions, filling only missing names or wording from the local catalog.
function allocatedNotables(build,active) {
  const rows=[], seen=new Set();
  for (const node of [...array(build?.allocatedPassives),...array(build?.passiveNodes)].slice(0,3000)) {
    const id=plain(node) ? node.id ?? node.nodeId : node;
    const known=bundledNotable(id) || knownConditionNode(id);
    if (known && seen.has(known.id)) continue;
    if (known) seen.add(known.id);
    if (node?.allocated===false || !active(node)) continue;
    if (!known) { if (plain(node)) rows.push(node); continue; }
    const name=clean(node?.name) || known.name;
    const stats=array(node?.stats);
    rows.push({id:known.id,name,stats:stats.length || nameKey(name)!==nameKey(known.name) ? stats : known.stats});
  }
  return rows;
}

function groupGemsInSet(group, set) {
  const sockets=array(group?.gems);
  const listed=[group?.activeSkill,...sockets,...array(group?.otherActiveGems),...array(group?.supports)].filter(Boolean);
  const labelOf=gem=>nameKey(typeof gem==='string' ? gem : gem?.name || gem?.label);
  const restricted=gem=>Array.isArray(gem?.weaponSets) || gem?.weaponSet || gem?.slot;
  const enabled=gem=>gem?.enabled!==false && gem?.active!==false && gem?.weaponSetActive!==false;
  // Bare names and the primary display row can alias a socket. Only a real
  // copy can override another copy's set restriction or disabled state.
  // Compact receipts split the sockets across activeSkill, otherActiveGems
  // and supports. A disabled sibling cannot veto an enabled unrestricted copy.
  const socketNames=new Set(sockets.map(labelOf));
  const known=new Set(), active=new Set();
  for (const gem of listed) {
    const label=labelOf(gem);
    if (!label || !plain(gem)) continue;
    if (restricted(gem) || !enabled(gem) || gem.enabled!==false && (!socketNames.has(label) || sockets.includes(gem))) {
      known.add(label);
      if (enabled(gem) && onWeaponSet(gem,set)) active.add(label);
    }
  }
  const works=gem=>enabled(gem) && onWeaponSet(gem,set) && (!known.has(labelOf(gem)) || active.has(labelOf(gem)));
  const supportNames=new Set([...array(group?.supports),...listed.filter(gem=>gem.isSupport===true)].map(labelOf));
  // A support does nothing while every skill of its group belongs to another weapon set.
  const skills=listed.filter(gem=>!supportNames.has(labelOf(gem)) && (typeof gem==='string' || gem===group.activeSkill || gem.isSupport===false));
  const hasSkill=!skills.length || skills.some(works);
  return {listed, isUsable:gem=>works(gem) && (hasSkill || !supportNames.has(labelOf(gem))), hasSkill};
}

function activeSourcesForBuild(build) {
  const names = [];
  const append = value => {
    const label = clean(typeof value==='string' ? value : value?.name || value?.label || value?.nodeName);
    if (label) names.push(label);
  };
  const activeSet = Number(build?.measuredWeaponSet || build?.activeWeaponSet || 1);
  for (const item of activeItems(build,activeSet)) {
    append(item); append(item.baseType);
    for (const name of anoints(item)) append(name);
  }
  for (const group of array(build?.skills)) {
    if (group?.pendingNoteOnly===true || group?.enabled===false || group?.active===false || group?.weaponSetActive===false ||
        !onWeaponSet(group,activeSet)) continue;
    const {listed,isUsable,hasSkill}=groupGemsInSet(group,activeSet);
    if (hasSkill) for (const gem of listed) if (isUsable(gem)) append(gem);
  }
  const passiveIsActive=activePassiveFilter(build);
  for (const row of allocatedNotables(build,passiveIsActive)) append(row);
  const allocated = new Set(array(build?.passiveNodes).filter(id=>passiveIsActive(id) && Number.isSafeInteger(Number(id)) && Number(id)>0).map(Number));
  for (const mechanic of array(pack.states.mechanics)) {
    for (const node of [...array(mechanic.appliers),...array(mechanic.rewards),...array(mechanic.consumers)]) {
      if (allocated.has(Number(node?.nodeId))) append(node);
    }
  }
  for (const field of ['allocatedPassives','passiveNodes','notableNames','anointments','flasks','charms']) {
    const passiveField=['allocatedPassives','passiveNodes','notableNames'].includes(field);
    for (const row of array(build?.[field])) if (row?.allocated!==false && row?.active!==false && row?.equipped!==false &&
      (!passiveField || passiveIsActive(row))) append(row);
  }
  return distinct(names).slice(0,1024);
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

// Decode both readable and compact receipts. A missing name is not an
// unallocated node: keep its ID without inventing a stat or label.
function collectAllocated(build, source, allocatedCollection = true) {
  if (!plain(source)) return;
  const idOf = value => {
    if (plain(value)) value = value.id ?? value.nodeId;
    if (typeof value === 'string' && /^\d{1,16}$/.test(value)) value = Number(value);
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  };
  for (const id of [...array(source.nodeIds),...array(source.unmatchedNodeIds),...array(source.passiveNodes)]) {
    if (id?.allocated===false) continue;
    const parsed=idOf(id);
    if (parsed) build.passiveNodes.push(parsed);
  }
  function add(row, declared) {
    if (!plain(row) || row.allocated === false || (!declared && row.allocated !== true)) return;
    const id=idOf(row);
    if (id) build.passiveNodes.push(id);
    if (clean(row.name)) build.allocatedPassives.push({ ...row, ...(id?{id}:{}), allocated:true });
  }
  for (const row of [...array(source.nodes),...array(source.results),...array(source.allocatedPassives),
    ...array(source.notables),...array(source.passiveNodes)]) add(row,allocatedCollection);
  for (const row of array(source.nodeRows)) {
    if (!Array.isArray(row) || !Array.isArray(row[0]) || row[4] === false ||
        (!allocatedCollection && source.nodeRowsAllocated !== true && row[4] !== true)) continue;
    for (const id of row[0]) add({id,name:row[1],type:row[2],stats:array(row[3])},true);
  }
}

function collectSkillGroups(rows, source) {
  if (!plain(source)) return;
  for (const field of ['skills','skillGroups','headlessSkills']) {
    for (const entry of array(source[field])) {
      if (!plain(entry) || entry.pendingNoteOnly===true) continue;
      const index=groupIndex(entry.socketGroupIndex ?? entry.index);
      if (!index) { if (entry.activeSkill || entry.gems) rows.push(entry); continue; }
      const prior=rows.findIndex(row=>groupIndex(row.socketGroupIndex ?? row.index)===index);
      const previous=prior>=0 ? rows[prior] : {};
      const incomingActive=typeof entry.activeSkill==='string' ? {name:entry.activeSkill} : entry.activeSkill;
      const previousActive=typeof previous.activeSkill==='string' ? {name:previous.activeSkill} : previous.activeSkill;
      const named=previousActive?.name ? previousActive : incomingActive;
      const gems=mergeCoachGems(previous.gems,entry.gems);
      const activeSkill=named && mergeCoachGems([named],gems)[0];
      const before=coachSetList(previous), after=coachSetList(entry);
      const sets=before && after?before.filter(set=>after.includes(set)):before ?? after;
      const merged={...previous,...entry,socketGroupIndex:index,activeSkill,gems,
        ...(sets===null?{}:{weaponSets:sets}),
        ...(previous.enabled===false || entry.enabled===false?{enabled:false}:{}),
        supports:mergeCoachGems(previous.supports,entry.supports),
        otherActiveGems:mergeCoachGems(previous.otherActiveGems,entry.otherActiveGems)};
      if (prior<0) rows.push(merged); else rows[prior]=merged;
    }
  }
}
const coachSetList=value=>Array.isArray(value?.weaponSets)?value.weaponSets.map(Number).filter(set=>[1,2,3].includes(set)):
  [1,2,3].includes(Number(value?.weaponSet))?[Number(value.weaponSet)]:null;
function mergeCoachGems(saved,incoming) {
  return mergeGemCopies(saved,incoming,nameKey,(prior,gem)=>{
    const before=coachSetList(prior), after=coachSetList(gem);
    const sets=before && after?before.filter(set=>after.includes(set)):before ?? after;
    return {...prior,...gem,...(sets===null?{}:{weaponSets:sets}),
      ...(prior.enabled===false?{enabled:false}:{}),
      ...(prior.active===false?{active:false}:{}),
      ...(prior.weaponSetActive===false?{weaponSetActive:false}:{})};
  });
}

function finishCoachBuild(build) {
  build.passiveNodes=distinct(build.passiveNodes);
  build.allocatedPassives=[...new Map(build.allocatedPassives.map(row=>[row.id || 'name:'+nameKey(row.name),row])).values()];
  return build;
}

// Desktop Lab sends names and effects separately from the XML's allocated IDs.
// The Lab can fill in a confirmed node's wording, not invent an allocation or
// replace the XML's per-set assignments. Do not use another import's Lab data.
function mergeLabPassiveWording(build,lab) {
  if (!plain(lab) || lab.ok===false || lab.baseline?.ok===false || lab.stale===true || lab.outdated===true ||
      !Array.isArray(lab.allocatedPassives)) return;
  const owner=characterKey(build);
  const snapshots=[lab.importedAt,lab.baseline?.importedAt,lab.calculatedFor?.importedAt,lab.baseline?.calculatedFor?.importedAt];
  if (!owner || [lab.characterName,lab.baseline?.characterName,lab.calculatedFor?.characterName,lab.baseline?.calculatedFor?.characterName]
      .some(value=>value!=null && characterKey(value)!==owner) ||
      snapshots.some(value=>value!=null && value!==build.importedAt) ||
      build.importedAt && !snapshots.includes(build.importedAt)) return;
  const allocated=new Set(build.passiveNodes.map(String));
  const current=new Map(build.allocatedPassives.flatMap(row=>row.id ? [[String(row.id),row]] : []));
  for (const row of lab.allocatedPassives.slice(0,1500)) {
    if (!plain(row) || row.allocated===false) continue;
    const raw=String(row.id ?? row.nodeId ?? '');
    const id=/^\d{1,16}$/.test(raw)?raw.replace(/^0+(?=\d)/,''):'';
    const previous=current.get(id);
    const name=clean(row.name);
    const stats=array(row.stats).slice(0,30).map(line=>clean(line,280)).filter(Boolean);
    if (!allocated.has(id) || !name || !stats.length || previous && (nameKey(previous.name)!==nameKey(name) ||
        array(previous.stats).some(line=>clean(line)))) continue;
    const merged={...previous,id:Number(id),name,stats,allocated:true};
    current.set(id,merged);
    build.allocatedPassives.push(merged);
  }
}

// Verification gets the same name/ID resolution as the prompt, but only
// enriches the original build's passives; it must not replace gear or skills.
function coachVerificationBuild(input,lab) {
  if (!plain(input)) return input;
  const owner=characterKey(input);
  const owners=[lab?.characterName,lab?.baseline?.characterName,lab?.calculatedFor?.characterName,lab?.baseline?.calculatedFor?.characterName];
  const imports=[lab?.importedAt,lab?.baseline?.importedAt,lab?.calculatedFor?.importedAt,lab?.baseline?.calculatedFor?.importedAt];
  const matched=owner && owners.some(value=>characterKey(value)===owner) &&
    input.importedAt && imports.includes(input.importedAt);
  const evidence={...input,passiveNodes:[],allocatedPassives:[]};
  collectAllocated(evidence,input);
  if (plain(input.passives)) collectAllocated(evidence,input.passives);
  if (matched) mergeLabPassiveWording(evidence,lab);
  const allocatedPassives=[...new Map(evidence.allocatedPassives.map(row=>[row.id || 'name:'+nameKey(row.name),row])).values()];
  return {...input,allocatedPassives};
}

function normalizeBuildEvidence(input,lab) {
  if (!plain(input)) return input;
  const stats=plain(input.stats?.stats) ? input.stats.stats : input.stats;
  const next={...input,stats,passiveNodes:[],allocatedPassives:[],skills:[]};
  collectAllocated(next,input);
  if (plain(input.passives)) collectAllocated(next,input.passives);
  mergeLabPassiveWording(next,lab);
  collectSkillGroups(next.skills,input);
  if (plain(input.skills)) collectSkillGroups(next.skills,input.skills);
  if (next.skills.length===0 && Array.isArray(input.skills)) next.skills=input.skills.filter(group=>group?.pendingNoteOnly!==true);
  return finishCoachBuild(next);
}

/** A copy of the build with what this turn's own passive, skill and stat lookups returned. */
function withVerifiedQueries(build, requests, submitted) {
  if (!plain(build) || submitted.length!==requests.length) return {build};
  const owner=characterKey(build);
  const spiritBySet=new Map();
  const rows=requests.flatMap((request,i)=>{
    const type=request?.kind==='query' ? normalizeQueryType(request.queryType) : '';
    const result=submitted[i];
    const submittedOwner=result?.characterName ?? result?.character;
    if (type==='skills' && !matchesSkillWeaponSet(result,request.weaponSet)) return [];
    const measuredOwner=characterKey(submittedOwner);
    if (!['nodes','skills','stats'].includes(type) || result?.kind!=='query' || result.ok!==true || result.queryType!==type ||
        result.label!==String(request.label || request.queryType).slice(0,80) || submittedOwner!=null && (!measuredOwner || measuredOwner!==owner)) return [];
    if (type==='stats') {
      const set=result.measuredWeaponSet ?? result.activeWeaponSet;
      const active=Number(build.measuredWeaponSet ?? build.activeWeaponSet ?? 1);
      if (result.fallback===true || result.measured===false || result.weaponSetApplied===false) return [];
      if (request.weaponSet!==undefined) {
        if (![1,2,3].includes(set) || Number(request.weaponSet)!==set || result.weaponSetApplied!==true ||
            result.stats?.weaponSet!=null && result.stats.weaponSet!==set) return [];
        // Report a specifically measured Spirit pool without merging alternate-set stats into the active sheet.
        if (finite(result.stats?.spiritUnreserved) && (set===active || measuredOwner && result.measuredWeaponSet===set))
          spiritBySet.set(set,{weaponSet:set,spiritUnreserved:result.stats.spiritUnreserved});
      }
      if (set!==undefined && set!==active) return [];
    }
    return [{type,result}];
  });
  const measuredSpirit=spiritBySet.size===1 ? [...spiritBySet.values()][0] : null;
  if (!rows.length) return {build,measuredSpirit};
  const next=normalizeBuildEvidence(build);
  for (const {type,result} of rows) {
    // A tree search also returns passives the character does not have. Only rows marked as allocated count.
    if (type==='nodes') collectAllocated(next,{results:result.results},false);
    else if (type==='skills') collectSkillGroups(next.skills,{skills:result.skills});
    else {
      if (plain(result.stats)) {
        next.stats={...next.stats,...result.stats};
        if (finite(result.stats.spiritUnreserved))
          next.statsWeaponSet=result.measuredWeaponSet ?? result.stats.weaponSet ?? result.activeWeaponSet ?? next.measuredWeaponSet;
      }
      const flasks=new Map(array(next.flasks).filter(plain).map(row=>[nameKey(row.slot) || nameKey(row.name),row]));
      for (const flask of array(result.flasks).filter(plain).slice(0,12)) {
        const slot=nameKey(flask.slot) || nameKey(flask.name), known=flasks.get(slot);
        flasks.set(slot,known && nameKey(known.name)===nameKey(flask.name) ? {...known,...flask} : flask);
      }
      if (flasks.size) next.flasks=[...flasks.values()];
    }
  }
  return {build:finishCoachBuild(next),measuredSpirit};
}

function formatVerifiedCoachSimContext({verifiedRequests, verifiedSkips=[], simulationResults, ...context}={}) {
  const skipped=new Set(array(verifiedSkips).map(row=>JSON.stringify([row?.label,row?.error])));
  const submitted=array(simulationResults).filter(row=>row?.notRun!==true &&
    !(row?.ok===false && skipped.has(JSON.stringify([row.label,row.error]))));
  context={...context,...withVerifiedQueries(context.build,array(verifiedRequests),submitted)};
  const requests=array(verifiedRequests);
  const verified=requests.flatMap((request,i)=>{
    if (request?.kind!=='synergy') return [];
    if (submitted.length!==requests.length) return [{ok:false}];
    const result=submitted[i];
    const label=String(request.label || request.queryType || request.kind).slice(0,80);
    const requested=groupIndex(request.skillGroupIndex ?? request.socketGroupIndex);
    const measured=groupIndex(result?.socketGroupIndex);
    const accepted=result?.kind==='synergy' && result.label===label && result.ok===true && result.stateRestored===true &&
      (requested===null || measured===requested);
    const buildOwner=characterLabel(context.build);
    const reportedOwner=characterLabel(result?.character);
    const owner=reportedOwner ? result.character : buildOwner;
    return [accepted && buildOwner && (result?.character==null || reportedOwner &&
      characterKey(reportedOwner)===characterKey(buildOwner))
      ? compactCoachScan({...result,character:owner,socketGroupIndex:measured ?? undefined}) : {ok:false}];
  });
  return [formatCoachContext({...context,synergyScan:verified,clipContext:'no_builtin_clip_control'}),
    verified.some(row=>row.ok!==true) ? 'A requested local synergy check did not finish. Do not infer results from the missing check.' : '']
    .filter(Boolean).join('\n\n');
}
// A skill that can perform an action is not evidence that the player did
// it in the last few seconds. Keep measured, possible, and reported separate.
function activeLinkedSupports(group,set) {
  // The flat display names are aliases of the richer gem rows, not a
  // second unrestricted source. Intersect their recorded eligibility.
  return mergeCoachGems(group.supports,array(group.gems).filter(gem=>gem?.isSupport===true))
    .filter(gem=>gem.enabled!==false && gem.active!==false && gem.weaponSetActive!==false && onWeaponSet(gem,set));
}

function buildConditionSatisfactionSummary(build, gamePack = pack, verifiedScans=[]) {
  if (!plain(build)) return [];
  const weaponSet = Number(build.measuredWeaponSet || build.activeWeaponSet || 1);
  const owner=characterKey(build);
  const melee = [], frenzySpenders = [];
  // Warcry tags can describe attacks empowered or triggered by the cry.
  // A self-used strike can itself trigger socketed effects.
  const tagsOf=gem=>new Set([...knownSkillTags(typeof gem==='string'?gem:gem?.name),...array(gem?.tags)].map(nameKey));
  const directMelee=tags=>tags.has('attack') && tags.has('melee') && !tags.has('warcry');
  const proxySkill=tags=>tags.has('totem') || tags.has('meta') && !directMelee(tags);
  const excludedGroup=group=>group?.pendingNoteOnly===true || group?.isMetaGroup===true ||
    group?.triggered===true || group?.triggeredBy ||
    [group?.activeSkill,...array(group?.gems),...array(group?.otherActiveGems)].some(gem=>
      gem?.enabled!==false && !gem?.isSupport && onWeaponSet(gem,weaponSet) &&
      (/^cast on\b/i.test(typeof gem==='string'?gem:gem?.name) ||
        proxySkill(tagsOf(gem))));
  const triggeredGem=(group,gem)=>{
    const name=nameKey(typeof gem==='string'?gem:gem?.name);
    return gem?.triggeredBy || !gamePack.wordingRules.isSelfUsed(gem) ||
      array(group.triggeredSkills).some(row=>nameKey(typeof row==='string'?row:row?.name)===name) ||
      [group.activeSkill,...array(group.gems),...array(group.otherActiveGems)]
        .some(row=>row?.triggeredBy && nameKey(row.name)===name);
  };
  const spendsFrenzy=gem=>{
    if (gem?.frenzyChargeSpender===true || gem?.spendsFrenzyCharge===true) return true;
    const value=typeof gem?.description==='string' && gem.description.trim()
      ? gem.description.slice(0,16000) : knownSkillDescription(gem?.name);
    const charge=String.raw`\s+(?:(?:up to|all)\s+)?(?:(?:a|an|one|your|\d+)\s+)?frenzy charges?\b`;
    return value.split(/[.!?;\r\n]+|,\s+and\s+/i).some(raw=>{
      const clause=raw.trim().replace(/^this skill['’]s cooldown can be bypassed by\s+/i,'')
        .replace(/^(?:(?:supported|this|the)\s+skills?|it)\s+/i,'')
        .replace(/^(?:(?:will|can|always|also)\s+){0,4}/i,'');
      return new RegExp('^(?:consumes?|consumed|spends?|spent|expends?|expended)'+charge,'i').test(clause) ||
        new RegExp('^(?:consuming|spending|expending)'+charge+'(?:$|\\s+(?:causes?|allows?|empowers?|to)\\b)','i').test(clause);
    });
  };
  const onEvaluatedSet=scan=>{
    if (scan?.weaponSetUnverified===true) return false;
    const tags=[scan?.measuredWeaponSet,scan?.weaponSet].filter(value=>value!==undefined);
    const groupId=groupIndex(scan?.socketGroupIndex);
    const group=groupId===null ? null : array(build.skills).find(row=>groupIndex(row?.socketGroupIndex ?? row?.index)===groupId);
    if (group && (group.enabled===false || group.active===false || !onWeaponSet(group,weaponSet))) return false;
    if (tags.length) return tags.every(set=>set===weaponSet);
    // Older receipts can only prove a set if the same recorded group was restricted to it.
    return Boolean(group && [1,2,3].filter(set=>onWeaponSet(group,set)).length===1);
  };
  const scanSourceFitsSet=name=>{
    const wanted=nameKey(name);
    if (!wanted || tagsOf(name).has('warcry')) return false;
    const known=array(build.skills).flatMap(group=>[group?.activeSkill,...array(group?.gems),...array(group?.otherActiveGems)]
      .filter(gem=>nameKey(typeof gem==='string'?gem:gem?.name)===wanted).map(gem=>({group,gem})));
    // A partial import may not name the worker's source, but a source that the
    // build explicitly places on another set cannot satisfy the evaluated set.
    return !known.length || known.some(({group,gem})=>group?.enabled!==false && group?.active!==false &&
      !excludedGroup(group) && !triggeredGem(group,gem) && !tagsOf(gem).has('warcry') && group.weaponSetActive!==false && onWeaponSet(group,weaponSet) && groupGemsInSet(group,weaponSet).isUsable(gem));
  };
  const scannedMelee = distinct(array(verifiedScans).filter(scan=>owner && scan?.ok===true && scan.stateRestored===true &&
    characterKey(scan.character)===owner && onEvaluatedSet(scan)).slice(0,8).flatMap(scan=>
      array(compactCoachScan(scan).states).filter(row=>row.switchId==='conditionHitMeleeRecently' &&
        (row.status==='build_attainable' || row.status==='already_on') &&
        row.triggerCheck!==true && row.consumed!==true)
        .flatMap(row=>[row,...array(row.sources)].filter(source=>source.sourceKind==='skill' && scanSourceFitsSet(source.sourceName))
          .map(source=>source.sourceName))));
  for (const group of array(build.skills)) {
    if (!group || group.enabled === false || group.active === false || group.weaponSetActive === false ||
        excludedGroup(group) ||
        !onWeaponSet(group,weaponSet)) continue;
    const primary = group.activeSkill;
    const gems = [primary, ...array(group.gems), ...array(group.otherActiveGems)].filter(plain);
    const {isUsable}=groupGemsInSet(group,weaponSet);
    const supports=activeLinkedSupports(group,weaponSet);
    for (const gem of gems) {
      if (gem.isSupport || !isUsable(gem) || triggeredGem(group,gem) ||
          !onWeaponSet(gem,weaponSet) ||
          (!gem.selfUsed && gem !== primary && array(group.triggeredSkills).length)) continue;
      const tags = tagsOf(gem);
      if (tags.has('minion') || tags.has('totem')) continue;
      const name = clean(gem.name);
      if (!name) continue;
      if (spendsFrenzy(gem)) frenzySpenders.push(name);
      for (const support of supports) {
        const label=clean(support?.name);
        if (label && spendsFrenzy(support)) frenzySpenders.push(name+' + '+label);
      }
      if (!directMelee(tags)) continue;
      melee.push({name,supports:distinct(supports.map(item=>clean(typeof item==='string'?item:item?.name)))
        .filter(label=>/^rage(?:\b|$)/i.test(label))});
    }
  }
  const equipped = plain(build.equipped) ? build.equipped : (build.gear || {});
  const gearBarsFlaskUse=Object.entries(equipped).some(([slot,item]) => !/flask/i.test(slot) &&
    item?.enabled !== false && item?.weaponSetActive !== false && item?.active !== false &&
    [...array(item?.mods),...array(item?.explicitMods),...array(item?.implicitMods)].some(line=>/^you cannot use flasks[.!]?$/i.test(clean(line))));
  const flaskMap = new Map();
  for (const [slot,item] of Object.entries(equipped)) if (item && (/\bflask/i.test(slot) ||
    ['life','mana','utility'].includes(nameKey(item.type)))) flaskMap.set(clean(slot),item);
  for (const flask of array(build.flasks)) if (plain(flask)) {
    const key = clean(flask.slot) || clean(flask.name);
    const known = flaskMap.get(key);
    if (!known || nameKey(known.name) === nameKey(flask.name)) flaskMap.set(key,{...known,...flask});
  }
  const flasks = [...flaskMap.values()];
  const kept = normalizeHabitNotes(build.habitNotes).filter(row => row.status==='active');
  const rows = [];
  const passiveIsActive=activePassiveFilter(build);
  // An item can grant a passive even if its tree allocation belongs to another weapon set.
  const allocated=allocatedNotables(build,passiveIsActive);
  for (const passive of [...allocated,...anointedPassives(activeItems(build,weaponSet))]) {
    if (!clean(passive?.name)) continue;
    for (const value of array(passive.stats)) {
      const text=clean(value,280);
      let status, detail, kind;
      const shortTemper=nameKey(passive.name)==='short temper' || String(passive.id ?? passive.nodeId)==='10201';
      if (shortTemper ||
          /\b(?:consum\w*|spend\w*|spent|expend\w*)\b[^.]{0,45}\bfrenzy charges?\b[^.]{0,45}\b(?:past|last|recently)\b/i.test(text)) {
        kind='frenzy_spend';
        const spenders=distinct(frenzySpenders);
        const meleeSources=distinct([...melee.map(row=>row.name),...scannedMelee]);
        const possible=spenders.length && (!shortTemper || meleeSources.length);
        status=possible?'met_by_build_source':'no_source_found';
        detail=!spenders.length?
          'No active skill or support on this weapon set was identified that spends Frenzy Charges. A melee hit or a charge generator alone does not satisfy this condition.':
          shortTemper && !meleeSources.length?
          spenders.slice(0,3).join('; ')+': a Frenzy Charge spender is present, but no enabled melee hit source was identified on this weapon set.':
          spenders.slice(0,3).join('; ')+': the skill text identifies a Frenzy Charge spender.'+
            (shortTemper?' Melee hit source on this set: '+meleeSources.slice(0,3).join('; ')+'.':'')+
            ' Charge supply and recent use are not measured.';
      } else if (/\bmelee hit\b[^.]{0,90}\b(?:past|last|recently)|\b(?:hit|struck)\b[^.]{0,45}\bmelee\b[^.]{0,45}\b(?:past|last|recently)/i.test(text)) {
        kind='melee_hit';
        const names=distinct(melee.map(row=>row.name+(row.supports.length?' + '+row.supports.join(', '):'')));
        status=names.length || scannedMelee.length?'met_by_build_source':'no_source_found';
        detail=names.length?names.slice(0,3).join('; ')+': enabled melee attack source. Actual hits and uptime are not measured.':
          scannedMelee.length?scannedMelee.slice(0,3).join('; ')+': enabled melee attack source found by the restored PoB2 scan. Live hits and uptime are not measured.':
          'No enabled, self-used melee attack was identified in the provided skill details.';
      } else if (/\b(?:use|used|using|use of|active)\b[^.]{0,70}\bflask\b|\bflask\b[^.]{0,55}\b(?:use|used|active)\b/i.test(text)) {
        // "Charges used" names the cost of a use, not a condition that
        // activates when the player uses a flask.
        if (/\b(?:flasks?\s+)?charges?\s+(?:(?:are|is|being)\s+)?(?:used|consumed|spent|required|costs?)\b/i.test(text) &&
            !/\b(?:when(?:ever)?|after|if|while|once|on)\s+(?:(?:you|your character)\s+(?:have\s+)?)?(?:use[ds]?|using)\b[^.!;]{0,45}\bflasks?\b/i.test(text)) continue;
        kind='flask';
        const scope=gamePack.wordingRules.flaskScope(text);
        if (!scope) continue;
        const options=flasks.map(flask => ({flask, fact:gamePack.wordingRules.flaskEvidence(flask,scope)})).filter(row=>row.fact.relevant);
        const ordinary=options.find(row=>row.fact.selfUsed && !row.fact.requiresLiveCheck && !gearBarsFlaskUse);
        const modeled=options.find(row=>row.fact.appliesInCalculator && row.fact.requiresLiveCheck);
        const uncertain=options.find(row=>row.fact.activeUnknown || (row.fact.requiresLiveCheck && !row.fact.untickedActive));
        const unticked=options.find(row=>row.fact.requiresLiveCheck && row.fact.untickedActive);
        status=ordinary?'met_by_build_source':modeled || uncertain || unticked || options.length?'disputed_check_needed':'no_source_found';
        detail=ordinary?clean(ordinary.flask.name)+': the supplied build marks this as self-used; timing is not measured.':
          modeled?clean(modeled.flask.name)+' counts for this wording in PoB2 while Active is ticked. Live behavior still needs verification.':
          uncertain?clean(uncertain.flask.name)+': the Active state or live behavior is not verified.':
          unticked?clean(unticked.flask.name)+' is unticked in PoB2 for this scenario. Live behavior still needs verification.':
          gearBarsFlaskUse?'An equipped item says you cannot use flasks. Do not infer a live trigger from the calculator.':
          options.length?'A matching flask is equipped, but use during the required interval is not verified.':
          'No matching flask use is shown for this wording. Do not treat a different flask type as a match.';
      } else if (/\bno enem(?:y|ies) within \d+(?:\.\d+)?\s*(?:m|metres?|meters?)\b/i.test(text)) {
        kind='distance';
        status='disputed_check_needed';
        detail='Distance depends on the encounter. An equipped skill or movement tag does not prove that no enemy is nearby.';
      } else continue;
      const localHabit=kept.some(note=>nameKey(note.entityName)===nameKey(passive.name));
      const record={passive:clean(passive.name),kind,status,text,detail:detail+(localHabit?
        ' The player has a saved habit for this choice; it is not a simulation of live uptime.':'')};
      if (!rows.some(row=>row.passive===record.passive&&row.kind===record.kind&&row.text===record.text)) rows.push(record);
    }
  }
  return rows.slice(0,24);
}

const mechanicWords = value => ' ' + clean(value,800).toLowerCase().replace(/[^a-z0-9]+/g,' ').trim() + ' ';
function possibleUnusedCapacity(build, question, measuredSpirit) {
  if (!plain(build) || !/\b(?:build|boss(?:ing)?|surviv\w*|damage|maps?|dps|upgrad\w*|weapons?|spirit|defen[cs]e)\b/i.test(question)) return [];
  const out=[];
  const equipment={...build.equipped,...build.gear,...build.alternateWeaponGear};
  const hasSetTwo = Object.keys(equipment).some(slot => /^(?:weapon [12] (?:swap|set 2)|weapon swap [12])$/i.test(slot) &&
    plain(equipment[slot]));
  if (build.equipmentComplete===true && !hasSetTwo) out.push('Weapon Set II has no equipped weapons in the reviewed sheet. Check whether a second set helps before switching in the plan.');
  const set=Number(measuredSpirit?.weaponSet || build.measuredWeaponSet || build.activeWeaponSet || 1);
  const statsSet=Number(build.statsWeaponSet || build.stats?.weaponSet || build.spiritWeaponSet || set);
  const spiritSet=Number(build.spiritWeaponSet || build.spirit?.weaponSet || statsSet);
  // Prefer a measurement for the selected set (including zero). A saved
  // pool can still be useful, provided it keeps its own set label.
  const pools=[
    [set,measuredSpirit?.spiritUnreserved ?? build.statsByWeaponSet?.[set]?.spiritUnreserved],
    [statsSet,build.stats?.spiritUnreserved],
    [spiritSet,build.spirit?.spiritUnreserved ?? build.spiritUnreserved],
  ].filter(([id,value])=>[1,2,3].includes(id) && finite(value));
  const [measured,spirit]=pools.find(([id])=>id===set) || pools[0] || [];
  if (finite(spirit) && (spirit>=30 || /\bspirit\b/i.test(question)))
    out.push('The sheet shows '+Math.floor(spirit)+' unreserved Spirit on Weapon Set '+measured+'.'+
      (measured!==set?' Spirit on Weapon Set '+set+' is unmeasured.':spirit>=30?' Compare useful options before spending it.':''));
  return out;
}

function formatCoachContext({question='',pobLab,synergyScan,mode='coach',habitNotes=[],clipContext='', activeSources=[], build, measuredSpirit}={}){
  const q=clean(question,800);
  build=normalizeBuildEvidence(build,pobLab);
  habitNotes = array(habitNotes).length ? habitNotes : array(build?.habitNotes);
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
  const qWords=mechanicWords(q);
  const matchingFamilies=Object.entries(pack.sources.families).filter(([id,row]) =>
    [id,row.label].some(value=>clean(value) && qWords.includes(mechanicWords(value)))).slice(0,3);
  const candidates=[];
  for (const [family] of matchingFamilies) {
    const sources=index.query(2,{mechanic:family,families:[family],build:{activeSources:array(activeSources).slice(0,256)}}).unused;
    for (const [slot,costs] of Object.entries(sources || {}).slice(0,2)) {
      const [cost,items]=Object.entries(costs)[0] || [];
      const name=clean(items?.[0]?.name);
      if (name) candidates.push('Possible source to check: '+name+' ('+clean(slot)+', '+clean(cost).replace(/_/g,' ')+'). Not a recommendation without a build check.');
    }
  }
  const equipped=plain(build?.equipped)?build.equipped:build?.gear || {};
  const names=[...activeSources,...Object.entries(equipped).filter(([slot])=>/flask/i.test(slot)).map(([,row])=>row?.name),
    ...array(build?.flasks).map(row=>row?.name)];
  const mechanicRows=pack.wordingRules.matchingChecks(names.filter(Boolean)).map(rule=>
    rule.id+' · '+clean(rule.question,180)+' PoB2: '+clean(rule.pob2Behavior,310)+' '+clean(rule.coachRule,280));
  const conditionRows=buildConditionSatisfactionSummary(build ? {...build,habitNotes} : build,pack,scans);
  const conditionCounts=new Map();
  for (const row of conditionRows) conditionCounts.set(row.passive,(conditionCounts.get(row.passive) || 0)+1);
  const conditions=conditionRows.map(row=>row.passive+' — '+row.status+': '+row.detail+
    (conditionCounts.get(row.passive)>1 && row.text?' (Condition: '+clean(row.text,180)+')':''));
  const patches=matchPatchDiffs(pack, array(activeSources).slice(0,1024),q).filter(row=>clean(row.name))
    .map(row=>'Patch change: '+clean(row.name)+'. Verify the current wording before comparing it.');
  const summary=[];
  let remaining=2800-(patches.length ? 60 : 0), omitted=false;
  const lengthOf = lines => lines.reduce((sum,line)=>sum+line.length+1,0);
  const fit = (lines, keepFree=0) => lines.reduce((count,line)=>{
    if (line.length+1 > remaining-52-keepFree) return count;
    summary.push(line);
    remaining-=line.length+1;
    return count+1;
  },0);
  const before=[...mechanicRows,...conditions,...possibleUnusedCapacity(build,q,measuredSpirit)], after=[...rows,...candidates];
  if (fit(before)<before.length) omitted=true;
  // Patch notes fill the room that the evidence after them does not need. The first five go before that evidence.
  const unlisted=patches.length-fit(patches.slice(0,5))-fit(patches.slice(5),lengthOf(after));
  if (unlisted) summary.push('(+'+unlisted+' more patch-changed passive'+(unlisted===1?'':'s')+' not listed)');
  if (fit(after)<after.length) omitted=true;
  if (omitted) summary.push('Additional local evidence was omitted for length.');
  const evidence=exactLocalPoE2Evidence(q);
  return [card.prompt, evidence, summary.length?'Local conditional checks and context:\n'+summary.join('\n'):''].filter(Boolean).join('\n\n');
}

module.exports = { COACH_1_0_1_RULES, exactLocalPoE2Evidence, selectCoachCardsForPrompt, formatCoachContext, formatVerifiedCoachSimContext, findCoachSynergy, findCoachSynergies, activeSourcesForBuild, buildConditionSatisfactionSummary, normalizeBuildEvidence, coachVerificationBuild, activePassiveFilter, filterKeptPickWarnings, filterLabForHabits, formatClipCheck };

'use strict';
const { UNCOUNTED_PASSIVE_NODES } = require('./pob-parser');

// Read-only projections. A current question may identify a saved label but
// never supplies a file name; only the caller's canonical saved labels leave this module.
const array = v => Array.isArray(v) ? v : [];
const record = v => !!v && typeof v === 'object' && !Array.isArray(v);
const clean = (v, n = 100) => typeof v === 'string'
  ? v.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim().slice(0, n) : '';
const safeLabel = v => typeof v === 'string' && !/[\u0000-\u001f\u007f-\u009f\\]/.test(v) &&
  v.length <= 100 && !/^[a-z]:|^(?:file:|[~/])|\/$|\S\/|\/\S|%2f|%5c|<\/?[a-z!?]/i.test(v.trim()) &&
  !/(?:^|\/)\s*\.{1,2}\s*(?:\/|$)/.test(v) ? v.trim() : '';
const words = v => v.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const sorted = v => [...new Set(v)].sort(compare);
const quote = v => clean(v, 150).replace(/[<>\u202a-\u202e\u2066-\u2069]/g, '').replace(/(?:\b[a-z]+:\/\/|\b[A-Z]:[\\/])\S+/gi, '[omitted]');
const nameOf = v => quote(typeof v === 'string' ? v : v?.name || v?.label);
const norm = v => words(clean(v)).join(' ');

function normalizeSavedBuildKey(name) {
  const label = safeLabel(name);
  return label && words(label).join(' ');
}

function findMentionedSavedBuilds(question, savedBuildNames) {
  const q = clean(question, 16000).replace(/(?:\b[a-z]+:\/\/|\b[a-z]:[\\/]|(?:^|\s)[~/]|(?:^|\s)\.\.?[\\/])\S+(?:[ ]+[\\/]\S+)?|\S+(?:[\\/]|%2f|%5c)\S+/gi, ' ');
  const tokens = words(q);
  const names = new Map();
  for (const raw of array(savedBuildNames).slice(0, 500)) {
    const item = typeof raw === 'string' ? raw : raw?.characterName;
    const label = safeLabel(item);
    const key = normalizeSavedBuildKey(label);
    if (!key) continue;
    const group = names.get(key) || new Set();
    group.add(label);
    names.set(key, group);
  }
  const candidates = [];
  for (const [key, matches] of names) {
    const needle = key.split(' ');
    for (let i = 0; i + needle.length <= tokens.length; i += 1) {
      if (needle.every((part, j) => part === tokens[i+j])) candidates.push({start:i,end:i+needle.length,matches});
    }
  }
  candidates.sort((a,b)=>(b.end-b.start)-(a.end-a.start) || a.start-b.start);
  const accepted = [];
  for (const candidate of candidates) {
    if (accepted.some(row=>candidate.start<row.end && row.start<candidate.end)) continue;
    // A longer ambiguous mention also precludes guessing a shorter name inside it.
    accepted.push(candidate);
  }
  return [...new Set(accepted.sort((a,b)=>a.start-b.start)
    .filter(row=>row.matches.size===1).map(row=>[...row.matches][0]))];
}

// Which list of its own an import keeps this slot in, or ''.
const listKind = key => /^flask\b/.test(key) ? 'flask' : /^charm\b/.test(key) ? 'charm' : /^(?:tree )?jewel\b/.test(key) ? 'jewel' : '';

function slotted(build) {
  const worn = [build?.equipped, build?.gear?.gear, build?.gear].find(record);
  const rows = new Map();
  for (const [slot,item] of Object.entries(worn || {}).slice(0,80)) {
    if (record(item) && /^(?:weapon|main hand|off hand|shield|focus|quiver|helmet|body armou?r|gloves|boots|amulet|ring|belt|flask|charm|(?:tree\s+)?jewel)\b/i.test(slot)) {
      rows.set(norm(slot), {slot:quote(slot),item});
    }
  }
  // Saves without a list of flasks, charms or jewels say nothing about them. That is not the same as empty slots.
  const known = {};
  for (const [kind,max] of [['flask',12],['charm',12],['jewel',30]]) {
    const list = build?.[kind+'s'];
    for (const item of array(list).slice(0,max)) {
      const slot = clean(item?.slot);
      if (listKind(norm(slot)) !== kind) continue;
      const old = rows.get(norm(slot));
      if (!old || norm(nameOf(old.item)) === norm(nameOf(item))) rows.set(norm(slot), {slot:quote(slot),item:{...old?.item,...item}});
    }
    known[kind] = Array.isArray(list) ? list.length<=max : [...rows.keys()].some(key=>listKind(key)===kind);
  }
  return {rows, known, complete:!!worn && build?.equipmentComplete !== false && build?.gear?.equipmentComplete !== false && !build?.localSizeLimit?.omittedGearSlots?.length};
}

function itemShape(item) {
  const lines = sorted(['mods','implicitMods','implicits','explicitMods','explicits','craftedMods','fracturedMods','desecratedMods']
    .flatMap(field=>array(item?.[field]).slice(0,30).map(v=>quote(v))).filter(Boolean));
  const active = item?.flaskActive ?? item?.active;
  const anoints = sorted([...lines.map(v=>/^allocates (.+)$/i.exec(v)?.[1]), ...array(item?.anointments),
    item?.anointment,item?.anointedPassive,item?.anoint].map(nameOf).filter(Boolean));
  return {name:nameOf(item),base:quote(item?.baseType), lines,anoints,
    active:typeof active==='boolean'?active:null, flaskType:quote(item?.flaskType || item?.type),
    corrupted:typeof item?.corrupted==='boolean'?item.corrupted:null,
     openSlots:Number.isSafeInteger(item?.openSlots)&&item.openSlots>=0&&item.openSlots<=12?item.openSlots:null,
     traits:['quality','itemLevel','rarity','sockets','weaponSetActive'].map(k=>typeof item?.[k]==='string'?quote(item[k]) || null:item?.[k] ?? null),
    // Two of the same rune are not one.
    runes:array(item?.runes).slice(0,12).map(nameOf).filter(Boolean).sort(compare)};
}
const listDiff = (now, old) => ({added:now.filter(v=>!old.includes(v)),removed:old.filter(v=>!now.includes(v)),shared:now.filter(v=>old.includes(v))});
const display = (rows,n=5) => rows.slice(0,n).join(', ') + (rows.length>n?' (+'+(rows.length-n)+' more)':'');
const physical = lines => lines.find(row=>/^\s*[+]?\d+(?:\.\d+)?% increased physical damage$/i.test(row));

function diffGear(active, saved) {
  const now=slotted(active), old=slotted(saved);
  const gear={changed:[],unchanged:[],unknown:[]}, flasks={changed:[],unchanged:[],unknown:[]};
  // Weapons first: only the first few changes are written out, and a weapon matters most.
  const isWeapon=key=>/^(?:weapon|main hand|off hand)\b/.test(key);
  const keys=sorted([...now.rows.keys(),...old.rows.keys()]);
  for (const key of [...keys.filter(isWeapon),...keys.filter(key=>!isWeapon(key))]) {
    const a=now.rows.get(key), b=old.rows.get(key), slot=a?.slot || b.slot;
    const out=/^flask\b/.test(key)?flasks:gear;
    const kind=listKind(key);
    const known=side=>side.complete && (!kind || side.known[kind]);
    if ((!a && !known(now)) || (!b && !known(old))) { out.unknown.push(slot); continue; }
    const current=a && itemShape(a.item), previous=b && itemShape(b.item);
    const name = row => row ? row.name || row.base || 'unnamed item' : 'empty';
    const activeText = row => row?.active===true?'active':row?.active===false?'inactive':'active state unknown';
    if (a && b && JSON.stringify(current)===JSON.stringify(previous)) {
      out.unchanged.push(slot+': '+name(current)+(out===flasks?' ('+activeText(current)+')':''));
      continue;
    }
    const itemChange=slot+': '+name(previous)+' → '+name(current);
    const details=[];
    const corruption=row=>row.corrupted===true?'corrupted':row.corrupted===false?'not corrupted':'corruption not reported';
    if (previous && current && previous.corrupted!==current.corrupted)
      details.push(corruption(previous)+' → '+corruption(current));
    if (previous && current && previous.openSlots!==current.openSlots)
      details.push('open crafting slots: '+(previous.openSlots ?? 'not reported')+' → '+(current.openSlots ?? 'not reported'));
    const mods=listDiff(current?.lines || [],previous?.lines || []);
    const oldPhys=physical(previous?.lines || []), newPhys=physical(current?.lines || []);
    if (oldPhys && newPhys && oldPhys!==newPhys) details.push('Physical Damage roll: '+oldPhys+' → '+newPhys);
    const gain=mods.added.filter(v=>v!==newPhys || !oldPhys), loss=mods.removed.filter(v=>v!==oldPhys || !newPhys);
    if (gain.length) details.push('now '+display(gain,3));
    if (loss.length) details.push('previously '+display(loss,3));
    if (previous?.base && current?.base && previous.base!==current.base) details.push(previous.base+' → '+current.base);
    if (String(previous?.runes || '')!==String(current?.runes || '')) details.push('runes: '+(display(previous?.runes || [],4) || 'none')+' → '+(display(current?.runes || [],4) || 'none'));
    // What a jewel allocates is no anoint. It is among the modifiers above.
    const anoints=kind==='jewel' ? listDiff([],[]) : listDiff(current?.anoints || [],previous?.anoints || []);
    if (anoints.removed.length) details.push('lost anoints: '+display(anoints.removed));
    if (anoints.added.length) details.push('new anoints: '+display(anoints.added));
    if (out===flasks) details.push(activeText(previous)+' → '+activeText(current));
    out.changed.push(itemChange+(details.length?' ('+details.join('; ')+')':' (equipped details changed)'));
  }
  return {gear, flasks};
}

function skillShape(build) {
  const section = record(build?.skills) ? build.skills : build;
  const list = [section?.skills,section?.skillGroups,section?.headlessSkills].find(Array.isArray);
  const rows = new Map();
  const complete = !!list && !section?.headlessSkillsTruncated && !build?.localSizeLimit?.omittedSkillGroups?.length;
  for (const group of array(list).slice(0,100)) {
    const main = group?.activeSkill || array(group?.gems).find(g=>g?.isSupport!==true);
    const label = nameOf(main) || nameOf(group);
    if (!label) continue;
    const gem = row => ({name:nameOf(row),level:Number.isInteger(row?.level)?row.level:null,
      quality:Number.isFinite(row?.quality)?row.quality:null,enabled:row?.enabled!==false});
    const merge = rows => [...new Map(rows.filter(v=>nameOf(v)).map(v=>[norm(nameOf(v)),gem(v)])).values()]
      .sort((a,b)=>compare(a.name,b.name));
    const supports = merge([...array(group.gems).filter(g=>g?.isSupport===true),...array(group.supports)]);
    const otherGems = merge([...array(group.gems).filter(g=>g?.isSupport!==true && norm(nameOf(g))!==norm(label)),
      ...array(group.otherActiveGems)]);
    const sets = sorted(array(group.weaponSets).filter(i=>[1,2,3].includes(i)));
    const row = {label,main:gem(main || label), supports, otherGems, slot:quote(group.slot),sets,enabled:group.enabled!==false};
    const key = norm(label);
    const groupRows = rows.get(key) || [];
    groupRows.push(row);
    rows.set(key,groupRows);
  }
  for (const groupRows of rows.values()) groupRows.sort((a,b)=>compare(JSON.stringify(a),JSON.stringify(b)));
  return {rows,complete};
}

function diffSkills(active,saved) {
  const a=skillShape(active),b=skillShape(saved);
  const out={changed:[],unchanged:[],unknown:[]};
  const gems = rows => rows.map(g=>g.name+(g.level!==null?' lv '+g.level:'')+(g.quality!==null?', '+g.quality+'% quality':'')+
    (g.enabled?'':' (disabled)'));
  const core=row=>row.label+(row.main.level===null?'':' lv '+row.main.level)+
    (row.main.quality===null?'':', '+row.main.quality+'% quality')+(row.enabled?'':' (disabled)');
  const links=row=>row ? (row.slot?' in '+row.slot:'')+(row.sets.length?' [weapon set '+row.sets.join('/')+']':'')+
    (row.supports.length?' with '+display(gems(row.supports)):'')+(row.otherGems.length?' plus '+display(gems(row.otherGems)):'') : '';
  const desc=row=>core(row)+links(row);
  for (const key of sorted([...a.rows.keys(),...b.rows.keys()])) {
    const now=[...(a.rows.get(key)||[])], old=[...(b.rows.get(key)||[])];
    for (let i=now.length-1;i>=0;i-=1) {
      const exact=old.findIndex(row=>JSON.stringify(row)===JSON.stringify(now[i]));
      if (exact<0) continue;
      out.unchanged.unshift(desc(now.splice(i,1)[0]));
      old.splice(exact,1);
    }
    for (let i=0;i<Math.max(now.length,old.length);i+=1) {
      if ((!now[i]&&!a.complete)||(!old[i]&&!b.complete)) out.unknown.push((now[i]||old[i]).label);
      else {
        const before=old[i], after=now[i];
        const aLinks=links(after), bLinks=links(before);
        out.changed.push((before?core(before):'Not equipped')+' → '+(after?core(after):'Not equipped')+
          (aLinks!==bLinks?' (links: '+(bLinks.trim()||'none')+' → '+(aLinks.trim()||'none')+')':''));
      }
    }
  }
  return out;
}

function passiveShape(build) {
  const receipt=record(build?.passives)?build.passives:{};
  const ids=new Set(), names=new Set();
  // Class starts and other free nodes are not in the saved point count, so they are left out of the IDs as well.
  const id = value => {
    if (/^\d{1,16}$/.test(String(value ?? '')) && !UNCOUNTED_PASSIVE_NODES.has(Number(value))) ids.add(String(value));
  };
  const node = v => {
    if (record(v)) {
      if (v.allocated===false) return;
      id(v.id ?? v.nodeId);
      if (/notable|keystone/i.test(v.type || '') || v.notable===true || !v.type) { const label=nameOf(v); if (label) names.add(label); }
    } else id(v);
  };
  for (const source of [build,receipt]) {
    for (const field of ['passiveNodes','nodeIds','unmatchedNodeIds','allocatedPassives','nodes']) {
      for (const row of array(source?.[field]).slice(0,1500)) node(row);
    }
    for (const row of array(source?.nodeRows).slice(0,1500)) {
      if (!Array.isArray(row)||row[4]===false) continue;
      for (const value of array(row[0]).slice(0,1500)) node({id:value,name:row[1],type:row[2]});
    }
    for (const row of array(source?.notableNames).slice(0,200)) {const name=nameOf(row); if (name) names.add(name);}
  }
  const labels = [...slotted(build).rows].filter(([key])=>listKind(key)!=='jewel').flatMap(([,v])=>itemShape(v.item).anoints);
  const count = [receipt.allocatedCount,receipt.totalAllocated,build?.passiveNodeCount].find(n=>Number.isSafeInteger(n)&&n>=0);
  return {ids:[...ids].sort(compare),notables:sorted(names),anoints:sorted(labels),
    count:count ?? (ids.size || null),
    complete:(count!==undefined ? count===ids.size : ids.size>0) && !receipt.truncated && !receipt.localSizeLimit && !build?.localSizeLimit?.omittedNodeIds?.length};
}

function diffBuildsForCoach(activeBuild, savedBuild, savedName) {
  const label=quote(safeLabel(savedName) || safeLabel(savedBuild?.characterName) || 'the saved build');
  const {gear,flasks}=diffGear(activeBuild,savedBuild), skills=diffSkills(activeBuild,savedBuild);
  const active=passiveShape(activeBuild), saved=passiveShape(savedBuild);
  const ids=listDiff(active.ids,saved.ids), notables=listDiff(active.notables,saved.notables), anoints=listDiff(active.anoints,saved.anoints);
  const complete=active.complete&&saved.complete;
  const passives={activeCount:active.count,savedCount:saved.count,sharedCount:ids.shared.length,
    addedCount:complete?ids.added.length:null,removedCount:complete?ids.removed.length:null,complete,notables,anoints};
  const unchanged=[gear.unchanged.length?'gear: '+display(gear.unchanged,6):'',flasks.unchanged.length?'flasks: '+display(flasks.unchanged,6):'',
    skills.unchanged.length?'skills: '+display(skills.unchanged,6):'',ids.shared.length?ids.shared.length+' shared allocated passives':'',
    notables.shared.length?'notables: '+display(notables.shared):'',anoints.shared.length?'anoints: '+display(anoints.shared):''].filter(Boolean);
  const lines=['Compared with '+label+' (saved → current, using the reported details).'];
  const extras=[];
  const fit=(line,budget)=>line.length<=budget?line:line.slice(0,Math.max(0,budget-1)).replace(/[\ud800-\udbff]$/,'')+'…';
  // Charms and jewels get lines of their own, so that a long list of other gear cannot hide them.
  const part=kind=>Object.fromEntries(['changed','unknown'].map(field=>[field,gear[field].filter(row=>listKind(norm(row.split(':')[0]))===kind)]));
  for (const [section,record,budget] of [
    ['Gear',part(''),900],['Charms',part('charm'),300],['Jewels',part('jewel'),350],['Flasks',flasks,350],['Skills',skills,1650],
  ]) {
    if (record.changed.length) {
      const count=Math.min(record.changed.length,section==='Skills'?12:5);
      const per=Math.floor((budget-46)/count);
      lines.push(section+': '+display(record.changed.slice(0,count).map(row=>fit(row,per)),count)+
        (record.changed.length>count ? ' (+'+(record.changed.length-count)+' more changes)' : '')+'.');
    }
    if (record.unknown.length) extras.push(section+' not fully reported: '+display(record.unknown,4)+'.');
  }
  lines.push('Allocated passives: '+(saved.count ?? 'unknown')+' → '+(active.count ?? 'unknown')+'; '+ids.shared.length+' shared'+
    (complete?' ('+ids.added.length+' added, '+ids.removed.length+' removed).':'; missing rows are not treated as removed.'));
  for (const [title,delta] of [['Notables',notables],['Anoints',anoints]]) {
    if (delta.added.length) extras.push(title+' found only in the current details: '+display(delta.added)+'.');
    if (delta.removed.length) extras.push(title+' found only in the saved details: '+display(delta.removed)+'.');
  }
  const summary=lines.join('\n');
  const unchangedTitle='Unchanged from '+label+': ';
  const spare=4200-summary.length-1;
  const optional=[...extras,unchangedTitle+(unchanged.join('; ') || 'nothing could be confirmed from the available details')+'.'].join('\n');
  return {savedName:label,gear,flasks,skills,passives,unchanged,
    text:summary+(spare>0?'\n'+fit(optional,spare):'')};
}

module.exports = { normalizeSavedBuildKey, findMentionedSavedBuilds, diffBuildsForCoach };

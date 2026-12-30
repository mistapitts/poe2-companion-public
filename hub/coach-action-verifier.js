'use strict';

const {compareRecovery}=require('./coach-recovery');
const {coachWeaponSlot,validCoachWeaponSet}=require('../overlay/coach-weapon-set');

const {coachWeaponSet,coachActiveWeaponSet,hasThirdWeaponSet}=require('./pob-parser');

const {activePassiveFilter}=require('./coach-context');
const gameSkillCatalog=require('./skill-level-types.json');

const {anoints,itemOnlyPassives}=require('./coach-anoints');
const ATTR = ['str','dex','int'];
const ATTR_LABEL = {str:'Strength',dex:'Dexterity',int:'Intelligence'};
const COACH_VERIFICATION_CODES=Object.freeze(['unstructured_advice','gear_unverified','passives_unverified','net_swap_worse',
  'net_swap_not_better','gem_requirements_unknown','gem_attributes_unknown','gem_attribute_shortfall','gem_level_shortfall','gem_plan_unverified']);
const KINDS = new Set(['gem_level','gear_swap','passive_add','passive_remove']);
const DEFENSES = ['life','energyShield','fireRes','coldRes','lightningRes','chaosRes'];
const OPTIONAL_DEFENSES = [
  ['Effective Health Pool','totalEhp','ehp'], ['Armour','armour'], ['Evasion','evasion'], ['Block Chance','blockChance'],
  ['Physical Max Hit','physMaxHit'], ['Fire Max Hit','fireMaxHit'], ['Cold Max Hit','coldMaxHit'],
  ['Lightning Max Hit','lightningMaxHit'], ['Chaos Max Hit','chaosMaxHit'],
  ['Ward','ward'], ['Deflection','deflectChance','deflection'], ['Energy Shield','es'],
  ['Mana','mana'], ['Unreserved Spirit','spiritUnreserved'], ['Spirit','spirit'],
  ['Net Mana regeneration','netManaRegen','manaNetRegen','manaDelta'], ['Movement Speed','moveSpeedPct'],
  ['Evasion chance','evadeChance'], ['Projectile evasion chance','projectileEvadeChance'], ['Deflection strength','deflectEffect'],
  ['Elemental armour coverage','armourToEle'], ['Stun threshold','stunThreshold'], ['Ailment threshold','ailmentThreshold'],
  ['Fire resistance cap','fireResMax'], ['Cold resistance cap','coldResMax'],
  ['Lightning resistance cap','lightningResMax'], ['Chaos resistance cap','chaosResMax'],
];
const LOWER_IS_BETTER=[['a lower Mana cost per second','manaCostPerSec']];
const OFFENSE = ['combinedDps','fullDps','totalDps','totalDotDps','dps','averageHit','averageDamage','speed','hitChance','critChance','critMulti'];
const isSpiritShortageWarning = value => typeof value==='string' &&
  /\b(?:(?:not enough|insufficient|too little|lack of)\s+(?:unreserved\s+)?Spirit\b|(?:unreserved\s+)?Spirit\s+(?:shortfall|shortage|deficit)\b|(?:breaks?|cannot meet)\s+(?:the\s+)?Spirit reservation\b|unreserved Spirit:[^;\r\n]{0,60},\s*-\d+(?:\.\d+)?\s+after\b)/i
  .test(value.slice(0,300));
const isEquipmentRequirementWarning = value => typeof value==='string' &&
  /\b(?:requires?\s+level\s+\d+|short\s+\d+(?:\s+(?:strength|dexterity|intelligence|spirit|attributes?))?|exceeds?\b[^.!?]{0,90}\brequirements?|cannot\s+(?:be\s+equipped|equip)|can['’]t\s+equip|unusable|missing\b[^.!?]{0,90}\brequirements?|needs?\s+\d+\s+more)\b/i
  .test(value.slice(0,300));
const isEquipmentLimitWarning = value => typeof value==='string' &&
  /\b(?:exceed(?:s|ed|ing)?\b[^.!?]{0,60}\b(?:jewel|item|equipment)\s+limits?|(?:jewels?|items?|equipment)\s+limits?\s+(?:is\s+|was\s+|has\s+been\s+)?(?:exceed(?:s|ed|ing)?|reached)|(?:too\s+many|duplicate\s+limited)\s+(?:jewels?|limited\s+items?)|limited\s+(?:jewels?|items?)\s+cannot\s+be\s+equipped)\b/i
    .test(value.slice(0,300));
const RECENT_VERB = /\b(?:reset|raise|level(?:\s+up)?|upgrade|bump(?: up)?|increase|push|get|swap|replace|switch|change|drop|ditch|remove|unequip|strip|pull off|take|grab|pick up|equip|put on|respec|allocate|unallocate|deallocate|refund|unspec|add|spec|path|instead of|max(?: out)?|bring|use|run|socket|slot|buy|recommend|suggest|try|consider|go\s+with|refund|ditch|cut|anoint|pull|path)\b/i;
const NEGATED = /^\s*(?:[-*>]\s*)*(?:(?:i|we|you)\s+)?(?:please\s+)?(?:do not|don['’]t|would not|wouldn['’]t|avoid|never|skip|stop|no need to)\b/i;
// Covers a full 192 KiB Council answer, also when it is a single long paragraph.
const MAX_ANSWER_INSPECTION=200_000;
// A bare number is a level only in prescriptive syntax, never a currency,
// attribute, combat metric, percentage, duration, decimal or numeric range.
const LEVEL_NUMBER=String.raw`(\d{1,2})\b(?![.,]\d|\s*(?:%|[/+-]\s*\d|(?:\+\s*)?(?:int(?:elligence)?|str(?:ength)?|dex(?:terity)?|spirit|life|mana|es|ward|dps|ehp|ex|exalts?|div|divines?|chaos|gold|seconds?|secs?|s|ms|minutes?|hours?|times?)\b))`;
const GEM_LEVEL = new RegExp('\\b(?:to\\s+(?:level\\s+)?|level\\s+)'+LEVEL_NUMBER,'gi');
const GEM_ARROW = String.raw`\s*(?::\s*)?(?:\(\s*)?(?:(?:level\s+)?(\d{1,2})(?:\s*\/\s*\d{1,2})?\s*)?→\s*(?:level\s+)?(\d{1,2})\b(?:\s*\/\s*\d{1,2}\b)?(?![.,]?\d|\s*%)`;
const NAMED_SLOT = /\b(?:(?:first|second|third|1st|2nd|3rd)\s+(?:ring|weapon)(?:\s+slot)?|(?:both|all)\s+rings|weapons?\s*(?:[12](?:\s+swap|\s+set\s+(?:III|II|[23]))?|swap\s+[12])|rings?\s*[123]|(?:left|right)(?:\s+hand)?\s+ring|(?:arm|(?:transcendent\s+)?limb)\s*[12]|(?:transcendent\s+)?leg\s*[12]|prospero['’]?s\s+coin\s*[12]|(?:tree\s+)?jewel\s+\d{1,16}|(?:flasks?|charms?)\s*\d{1,2}|main[- ]?hand|off[- ]?hand|amulet|helm(?:et)?|body armou?r|gloves|boots|belt|shields?|bucklers?|quivers?|focus|spears?|bows?|wands?|staff|staves|quarterstaff|quarterstaves|crossbows?|maces?|sceptres?|scepters?|swords?|axes?|daggers?|claws?|flails?)\b/gi;
function namedSlots(label,sets) {
  if (/^(?:both|all)\s+rings$/i.test(label)) return ['ring 1','ring 2'];
  const ordinal=/^(first|second|third|1st|2nd|3rd)\s+(ring|weapon)(?:\s+slot)?$/i.exec(label);
  if (ordinal) {
    const n={first:1,second:2,third:3,'1st':1,'2nd':2,'3rd':3}[ordinal[1].toLowerCase()];
    return [normalizeSlot(ordinal[2]+' '+n)].filter(Boolean);
  }
  return [...new Set(sets.map(set=>normalizeSlot(label,set)).filter(Boolean))];
}
// Exclude a rejected alternative from *incoming* item matching only.
// Displaced gear is resolved from the complete clause before this step.
const positiveGear = value => value.replace(/^\s*(?:instead|rather)\s+(?:of|than)\b[^,;]{1,120}[,;]\s*/i,'')
  .split(/\s+(?:instead\s+of|in\s+place\s+of|rather\s+than|over(?!\s+to\b))\b|(?:,\s*|\s+)\bnot\s+(?!only\b)|(?:,\s*|[;&]\s*|\s+)(?:and\s+|then\s+|but\s+|while\s+)?(?:keep|stash|store|skip|save|leave|sell|discard|avoid|reject|bench)\b/i,1)[0];
const GEAR_CLASS=/\b(?:amulet|rings?|bands?|weapons?|shields?|main[- ]?hand|off[- ]?hand|belt|gloves|boots|helms?|helmets?|chest|body\s+armou?r|jewels?|flasks?|charms?|spears?|crossbows?|quarterstaff|quarterstaves|wands?|staff|staves|bows?|maces?|axes?|swords?|daggers?|claws?|flails?|sceptres?|scepters?|focus|quivers?|bucklers?|arms?|limbs?|talismans?)\b/i;
const patternForName = name=>name.replace(/[.*+?^$(){}|[\]\\]/g,'\\$&');
// Read each positive instruction separately. "Remove A and equip B" describes one change,
// unlike "Equip A, then equip B".
const NEXT_STEP = new RegExp('(?:\\s*[,;&]\\s*|\\s+[-\\u2013\\u2014]\\s+|\\s+)(?:(and|or)\\s+|(?:then|but|instead|rather|however|while|plus|before|after|once|when|if|to)[,\\s]+)?' +
  '(?:(?:and|then|also|just|simply|first|next|finally|you|can|could|should|to|please)\\s+){0,4}' +
  '(?=(?:raise|level(?:\\s+up)?\\s+(?!\\d)|upgrade|bump|increase|push|get|max|bring|drop|ditch|remove|unequip|strip|pull off|take|grab|pick up|replace|swap|switch|change|respec|allocate|unallocate|deallocate|refund|unspec|ditch|cut|anoint|pull (?:points )?out of|spec (?:into|out of)|path (?:to|into|toward)|equip|put on|use|(?:socket|slot|buy)\\s+(?:(?:a|an|the|your)\\s+)?level\\s+\\d' +
  '|(?:use|run|equip)\\b[^,;]{0,140}\\blevel\\s+\\d)\\b)', 'gi');
const one = (v,max=100) => typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f<>]/g,' ').trim().slice(0,max) : '';
const key = v => one(v).normalize('NFKC').toLowerCase().replace(/[\s’']/g,'');
const knownGemKeys=new Set(Object.keys(gameSkillCatalog).map(key));
const catalogGemStarts=new Set(Object.keys(gameSkillCatalog).map(label=>key(label.split(/\s+/,1)[0])));
const array = v => Array.isArray(v) ? v : [];
const object = v => v && typeof v === 'object' && !Array.isArray(v);
const safeInt = (v,min,max) => Number.isSafeInteger(v)&&v>=min&&v<=max;
const finite = (v) => typeof v==='number'&&Number.isFinite(v)&&Math.abs(v)<=1e15;
const named = (v) => one(typeof v==='string'?v:v?.name||v?.skillName||v?.label,100);
const gearMap = build => {
  const equipped=[build?.equipped,build?.gear?.gear,build?.gear].find(object) || {};
  const rows=[...array(build?.flasks),...array(build?.charms),...array(build?.jewels)].slice(0,80);
  const extras=Object.fromEntries(rows.filter(row=>normalizeSlot(row?.slot)).map(row=>[normalizeSlot(row.slot),row]));
  return {...extras,...(object(build?.alternateWeaponGear)?build.alternateWeaponGear:{}),...equipped};
};
const buildName = value => typeof value==='string'?one(value):one(value?.characterName || value?.character?.characterName || value?.character?.name);
const stats = obj => object(obj?.stats?.stats)?obj.stats.stats:object(obj?.stats)?obj.stats:obj || {};
const attribute = (obj,attr) => {
  const value = obj?.[attr] ?? obj?.[ATTR_LABEL[attr].toLowerCase()] ?? obj?.[ATTR_LABEL[attr]];
  return finite(value)&&value>=0 ? value : null;
};
const verifiedReceipt = (row,owner) => row?.ok === true && (owner && buildName(row.data || row) && key(buildName(row.data || row))===key(owner));

// A label can project several sockets. Restrictions apply within one copy,
// while the assignment of the label is the union of its enabled copies.
function socketAssignments(copies) {
  if (!copies.some(({gem,group,trigger})=>[gem,group,...array(trigger)].some(row=>
      row?.enabled===false || row?.weaponSetActive===false || Array.isArray(row?.weaponSets) ||
      [1,2,3].includes(Number(row?.weaponSet)) || coachWeaponSet(String(row?.slot || ''))))) return [];
  const weaponSets=[1,2,3].filter(set=>copies.some(row=>skillCoveredOnSet({...row,active:true},set)));
  return [{weaponSets}];
}

// A restricted sibling cannot narrow an enabled, unrestricted copy. Mark
// that copy before aliases and compact receipts inherit known assignments.
// A lone empty assignment (all sets disabled) and disabled copies stay off.
function withSharedGemCopies(group) {
  const sockets=array(group?.gems), others=array(group?.otherActiveGems);
  if (!sockets.length && !others.length) return group;
  const lead=group?.activeSkill;
  const restricted=new Set([...sockets,...others,lead].filter(gem=>gem?.enabled!==false &&
    array(gem?.weaponSets).length).map(gem=>key(named(gem))));
  if (!restricted.size) return group;
  const expand=gem=>object(gem) && gem.enabled!==false && !gem.weaponSet && gem.weaponSets==null &&
    restricted.has(key(named(gem))) ? {...gem,weaponSets:[1,2,3]} : gem;
  // The primary label may simply repeat the only socket in an old import.
  const separateLead=lead?.enabled===true || others.some(gem=>key(named(gem))===key(named(lead)));
  return {...group,activeSkill:separateLead ? expand(lead) : lead,
    ...(sockets.length>1 ? {gems:sockets.map(expand)} : {}),
    ...(others.length ? {otherActiveGems:others.map(expand)} : {})};
}

function observedGems(build, lookups) {
  const rows=[];
  const add = (row, index, active=false, group=null, trigger=null) => {
    if (named(row)&&(object(row)||active)) rows.push({gem:typeof row==='string'?{name:row}:row,index:safeInt(index,1,100)?index:null,active,group,trigger});
  };
  function section(value) {
    if (!object(value)) return;
    for (const field of ['skills','skillGroups','headlessSkills']) {
      for (const source of array(value[field]).slice(0,100)) {
        if (source?.pendingNoteOnly===true) continue;
        const group=withSharedGemCopies(source);
        const i=group?.socketGroupIndex ?? group?.index;
        // The group and its primary gem may be separate projections of the
        // same active skill. An untagged row in group.gems must not revive it.
        const equipped=group?.enabled!==false && group?.weaponSetActive!==false &&
          [group,group?.activeSkill].every(row=>!Array.isArray(row?.weaponSets) || row.weaponSets.length>0);
        const triggers=array(group?.triggeredSkills).slice(0,12);
        const triggerNames=new Set(triggers.map(skill=>key(named(skill))).filter(Boolean));
        const sockets=[...array(group?.gems),...array(group?.supports),...array(group?.otherActiveGems)].slice(0,30);
        const namedSockets=new Map();
        for (const gem of [group?.activeSkill,...sockets]) {
          const label=key(named(gem));
          if (!label || !object(gem) || gem.isSupport===true) continue;
          if (!namedSockets.has(label)) namedSockets.set(label,[]);
          namedSockets.get(label).push({gem});
        }
        const assignments=new Map();
        const detailsFor=gem=>{
          const label=key(named(gem));
          if (!assignments.has(label)) {
            const copies=namedSockets.get(label) || [];
            // An untagged alias cannot broaden a detailed socket. Two rows
            // in the socket list itself are separate copies, even if one is unrestricted.
            const sockets=copies.filter(({gem})=>array(group.gems).includes(gem));
            const detailed=copies.filter(({gem})=>Array.isArray(gem.weaponSets) || [1,2,3].includes(Number(gem.weaponSet)) || gem.enabled===false);
            const triggered=triggers.filter(skill=>object(skill) && key(named(skill))===label).map(gem=>({gem}));
            const actual=sockets.length>1 ? sockets : detailed.length ? detailed : copies;
            assignments.set(label,[...socketAssignments(actual),...socketAssignments(triggered)]);
          }
          return assignments.get(label);
        };
        add(group?.activeSkill,i,equipped,group,detailsFor(group?.activeSkill));
        for (const gem of sockets) add(gem,i,equipped&&(gem?.isSupport===false ||
          gem?.isSupport!==true && triggerNames.has(key(named(gem)))),group,detailsFor(gem));
        // Labels are a fallback, not a second unrestricted skill projection.
        for (const skill of triggers) if (!namedSockets.has(key(named(skill)))) add(skill,i,equipped,group,detailsFor(skill));
      }
    }
    if (value.queryType==='gems') for (const gem of array(value.results).slice(0,60)) add(gem,null);
  }
  section(build);
  if (object(build?.skills)) section(build.skills);
  const imported=new Map();
  const importedNames=new Set();
  const mergeKey=row=>row.index!==null?row.index+':'+key(named(row.gem)):'';
  for (const row of rows) {
    const id=mergeKey(row);
    importedNames.add(key(named(row.gem)));
    if (!id) continue;
    const constraints=imported.get(id) || [];
    constraints.push(row);
    imported.set(id,constraints);
  }
  const importCount=rows.length;
  const owner=buildName(build);
  for (const row of array(lookups).slice(0,12)) {
    if (!verifiedReceipt(row,owner) || !['run_pob_query','get_skills_and_spirit','get_saved_build_section'].includes(row.tool)) continue;
    section(row.data);
    if (object(row.data?.skills)) section(row.data.skills);
  }
  for (let i=importCount;i<rows.length;i++) {
    const row=rows[i], older=imported.get(mergeKey(row));
    if (older) row.trigger=[...array(row.trigger),...socketAssignments(older)];
    // A catalog or unbound label cannot assert a new active occurrence of an
    // already reviewed gem, whose set restrictions may be narrower.
    else if (row.index===null && importedNames.has(key(named(row.gem)))) row.active=false;
  }
  return rows;
}

const normalizeSlot = (v,set=1) => {
  const slot=one(v,45).toLowerCase().replace(/\s+/g,' ')
    .replace(/^(weapon|ring|flask|charm)s?\s*(\d+)\b/,'$1 $2')
    .replace(/^weapon swap ([12])$/,'weapon $1 swap')
    .replace(/^weapon ([12]) set (?:ii|2)$/,'weapon $1 swap')
    .replace(/^weapon ([12]) set iii$/,'weapon $1 set 3');
  const aliases={'left ring':'ring 1','left hand ring':'ring 1','right ring':'ring 2','right hand ring':'ring 2',
    'body armor':'body armour',helm:'helmet'};
  if (Object.hasOwn(aliases,slot)) return aliases[slot];
  const arm=/^(?:arm|(?:transcendent )?limb)\s*([12])$/.exec(slot);
  if (arm) return 'arm '+arm[1];
  const leg=/^(?:transcendent )?leg\s*([12])$/.exec(slot);
  if (leg) return 'leg '+leg[1];
  const coin=/^prospero['’]?s coin\s*([12])$/.exec(slot);
  if (coin) return "prospero's coin "+coin[1];
  const jewel=/^(?:tree )?jewel (\d{1,16})$/.exec(slot);
  if (jewel) return 'tree jewel '+jewel[1].replace(/^0+(?=\d)/,'');
  const weapon=coachWeaponSlot(slot,set);
  if (weapon) return weapon.toLowerCase();
  return /^(?:weapon [12](?: swap| set [23])?|amulet|ring(?: [123])?|(?:flask|charm) [1-9]\d?|helmet|body armou?r|gloves|boots|belt)$/.test(slot)?slot:'';
};
const slotLabel = v => v ? v[0].toUpperCase()+v.slice(1) : '';
function structured(raw,weaponSet=1) {
  const kind=raw?.kind || raw?.type;
  if (!KINDS.has(kind) || !validCoachWeaponSet(raw.weaponSet)) return null;
  const sets=actionSets(raw);
  if (kind==='gem_level') {
    const name=named(raw.gemName || raw.skillName || raw.gem);
    const level=raw.targetLevel ?? raw.toLevel ?? raw.level;
    const groupIndex=raw.socketGroupIndex ?? raw.groupIndex;
    if (!name || !safeInt(level,1,40) || (groupIndex!==undefined&&!safeInt(groupIndex,1,100))) return null;
    const restricted=raw.restrictToWeaponSets;
    if (restricted!==undefined && (!Array.isArray(restricted) || restricted.length<1 || restricted.length>3 ||
        !restricted.every(set=>[1,2,3,'1','2','3'].includes(set)))) return null;
    return {kind,name,level,groupIndex,...(sets.length?{requestedSets:sets}:{}),...(restricted?{restrictedSets:[...new Set(restricted.map(Number))].sort()}: {})};
  }
  if (kind==='gear_swap') {
    const slot=normalizeSlot(raw.slot,sets.length===1 ? sets[0] : weaponSet);
    const itemName=named(raw.itemName || raw.toItemName || raw.replaceWith || raw.item);
    const fromName=named(raw.fromItemName || raw.fromName);
    if (!slot||(!itemName&&raw.remove!==true)) return null;
    return {kind,slot,itemName,fromName,weaponSets:sets,remove:raw.remove===true};
  }
  const nodeName=named(raw.nodeName || raw.passiveName || raw.node);
  const id=raw.nodeId==null?'':String(raw.nodeId);
  if (!nodeName&&!/^\d{1,16}$/.test(id)) return null;
  return {kind,nodeName,weaponSets:sets,nodeId:/^\d{1,16}$/.test(id)?id:''};
}
// Use the same atomic edits for a refund and the two sides of a swap.
function passiveEdits(row) {
  const kind=row?.kind || row?.type;
  if (kind==='passive_refund' || kind==='passive_unallocate') return [{...row,kind:'passive_remove'}];
  if (kind!=='passive_swap') return [row];
  const from=row.from ?? row.remove, to=row.to ?? row.add;
  return [
    {...row,kind:'passive_remove',nodeName:row.fromNodeName ?? row.removeNodeName ?? from?.nodeName ?? (named(from) || row.nodeName),
      nodeId:row.fromNodeId ?? row.removeNodeId ?? from?.nodeId ?? from?.id ?? row.nodeId},
    {kind:'passive_add',nodeName:row.toNodeName ?? row.addNodeName ?? to?.nodeName ?? named(to),
      nodeId:row.toNodeId ?? row.addNodeId ?? to?.nodeId ?? to?.id,weaponSets:actionSets(row)},
  ];
}

// A passive plan is shared unless every edit belongs to the same single set.
// The set a calculation ran on does not restrict the nodes it measured.
function passivePlanSet(rows,build) {
  if (!rows.length || rows.some(row=>!row.kind.startsWith('passive_'))) return null;
  const nodes=[build,build.passives].flatMap(part=>[...array(part?.allocatedPassives),...array(part?.passiveNodes)]);
  let only=null;
  for (const row of rows) {
    // Only the character's tree can restrict an existing allocation.
    const assigned=new Set(row.kind==='passive_add' ? actionSets(row) : []);
    const matching=nodes.filter(n=>row.nodeId ? String(n?.nodeId ?? n?.id)===row.nodeId : key(named(n))===key(row.nodeName));
    for (const node of matching.length ? matching : [null]) {
      const id=row.nodeId || String(node?.nodeId ?? node?.id ?? '');
      for (const source of [node?.weaponSets,node?.weaponSet,build.passiveWeaponSets?.[id],build.passives?.passiveWeaponSets?.[id]]) {
        for (const n of [].concat(source).map(Number)) if ([1,2,3].includes(n)) assigned.add(n);
      }
      for (const part of [build,build.passives]) for (const set of [1,2,3]) {
        if (id && array(part?.weaponSetNodes?.[set]).some(n=>String(n?.nodeId ?? n?.id ?? n)===id)) assigned.add(set);
      }
    }
    if (assigned.size!==1 || only && !assigned.has(only)) return null;
    only=[...assigned][0];
  }
  return only;
}

function weaponPlanSet(rows) {
  const sets=new Set(rows.filter(row=>row.kind==='gear_swap').map(row=>coachWeaponSet(row.slot)).filter(Boolean));
  return sets.size===1 && !sets.has(1) ? [...sets][0] : null;
}

const signature = action => {
  switch(action.kind) {
    case 'gem_level':return ['gem',key(action.name),action.level,action.groupIndex ?? '',...(action.requestedSets || [])].join(':');
    case 'gear_swap':return ['gear',action.slot,action.remove?'remove':key(action.itemName)].join(':');
    default:return [action.kind,key(action.nodeName)||action.nodeId].join(':');
  }
};
// Set-specific changes must match the set on the measurement envelope.
const actionSets=row=>[...new Set([].concat(row.weaponSets, row.weapon_sets, row.weaponSet)
  .filter(set=>[1,2,3,'1','2','3'].includes(set)).map(Number))].sort();
const requestedSets=rows=>new Set(rows.flatMap(actionSets));
// A set tag requests a measurement. It cannot move a shared item off another set.
const sharedSlot=row=>row.kind==='gear_swap' && !coachWeaponSet(row.slot) && !coachWeaponSlot(row.slot);

// Read original assignments before unrestricted duplicate gems are expanded
// to every possible set. Empty alternate hands do not imply an unused set.
function assignedWeaponSets(build) {
  const found=new Set();
  const maxSet=hasThirdWeaponSet(build) ? 3 : 2;
  const include=value=>{
    for (const set of [].concat(value)) if ([1,2,3,'1','2','3'].includes(set) && Number(set)<=maxSet) found.add(Number(set));
  };
  for (const part of [build,build.passives]) {
    for (const sets of Object.values(part?.passiveWeaponSets || {})) include(sets);
    for (const [set,nodes] of Object.entries(part?.weaponSetNodes || {})) if (array(nodes).length) include(set);
    for (const node of [...array(part?.allocatedPassives),...array(part?.passiveNodes)]) {
      if (node?.allocated!==false) include(node?.weaponSets ?? node?.weaponSet);
    }
  }
  for (const part of [build,build.skills]) for (const field of ['skills','skillGroups','headlessSkills']) {
    for (const group of array(part?.[field])) {
      if (!group || group.pendingNoteOnly || group.enabled===false) continue;
      for (const gem of [group,group.activeSkill,...array(group.gems),...array(group.otherActiveGems),
        ...array(group.supports),...array(group.triggeredSkills)]) {
        if (gem?.enabled!==false) include(gem?.weaponSets ?? gem?.weaponSet);
      }
    }
  }
  return found;
}
const actionKey=row=>row.kind==='gem_level' || sharedSlot(row) ? signature(row) : JSON.stringify([signature(row),actionSets(row)]);
const appliesToSet=(row,set)=>{
  const sets=actionSets(row);
  return sharedSlot(row) || !sets.length || sets.includes(set);
};
const planForSet=(rows,set)=>rows.filter(row=>appliesToSet(row,set));

let shippedPassives=null;
/** The names of passives this character has, and of those in the shipped game data. */
function passiveNames(build) {
  if (!shippedPassives) {
    const {pack}=require('./coach-packs/poe2-1.0');
    shippedPassives=new Set(array(pack.patchDiffs?.entries).map(row=>named(row)));
    for (const mechanic of array(pack.states?.mechanics)) {
      for (const row of [...array(mechanic.appliers),...array(mechanic.rewards),...array(mechanic.consumers)]) if (row?.nodeId) shippedPassives.add(named(row));
    }
  }
  const own=new Set(shippedPassives);
  for (const source of [build,build?.passives]) {
    for (const field of ['allocatedPassives','nodes','passiveNodes','notableNames']) for (const row of array(source?.[field]).slice(0,1500)) own.add(named(row));
    for (const row of array(source?.nodeRows).slice(0,1500)) if (Array.isArray(row)) own.add(named(row[1]));
  }
  return own;
}
// Game names are written with capitals, so "take the initiative" is not a passive.
const namesPassive = (text,names) => {
  const words=text.split(/[^\p{L}\p{N}'’-]+/u).filter(Boolean).map(word=>word.replace(/’/g,"'"));
  for (let from=0;from<words.length;from+=1) {
    if (!/^\p{Lu}/u.test(words[from])) continue;
    for (let to=from+1;to<=Math.min(words.length,from+7);to+=1) if (names.has(words.slice(from,to).join(' '))) return true;
  }
  return false;
};

// Match the longest shipped or explicitly measured name before treating conjunctions or
// prepositions as grammar. Protect names by token span, not substring or hardcoded examples.
function shieldPassiveNames(text,names) {
  const tokens=value=>[...value.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’\-]*/gu)];
  const nameKey=words=>words.map(word=>word[0].toLowerCase().replace(/’/g,"'")).join(' ');
  const catalog=new Map([...names].map(name=>[nameKey(tokens(name)),name]));
  const longest=Math.min(20,Math.max(0,...[...catalog.keys()].map(name=>name.split(' ').length)));
  const words=tokens(text), labels=new Map();
  let masked='', from=0;
  for (let i=0;i<words.length;i++) {
    for (let n=Math.min(longest,words.length-i);n>0;n--) {
      const label=catalog.get(nameKey(words.slice(i,i+n)));
      if (!label) continue;
      const start=words[i].index, last=words[i+n-1], stop=last.index+last[0].length;
      if (/[,;&+.:]/.test(text.slice(start,stop))) continue;
      const placeholder='\u0001'+labels.size+'\u0002';
      labels.set(placeholder,label);
      masked+=text.slice(from,start)+placeholder;
      from=stop;
      i+=n-1;
      break;
    }
  }
  return {masked:masked+text.slice(from),labels};
}

const PASSIVE_LABEL=/\b(?:passives?|keystones?|notables?|tree\s+nodes?|nodes?)\b/i;
const PASSIVE_HEADING=/^(?:#{1,6}\s+)?(?:(?:passive|skill)\s+tree|passives?(?:\s+(?:changes?|swaps?|upgrades?))?|notables?|keystones?|tree)\s*:?\s*$/i;
const PASSIVE_TRANSFER=/^\s*(?:[-+\u2022>]\s*)?(?:please\s+)?(?:(?:move|shift|reallocate|transfer|reassign|redirect|respec|swap|switch|change|convert|migrate)\s+(?:(?:your|the|my|our|those)\s+)?(?:(?:passive|tree)\s+)?(?:(?:points?|nodes?|passives?|keystones?|notables?)\s+)?(?:(?:from|out\s+of)\s+)?|(?:from|out\s+of)\s+)/i;
const PASSIVE_VERB=/\b(unallocate|deallocate|refund|unspec(?:\s+(?:out\s+of|from))?|(?:re)?spec\s+out\s+of|respec(?:\s+from)?|(?:pull|take)\s+(?:points?\s+)?out\s+of|remove|drop|cut|ditch|allocate|add|spec\s+into|path\s+(?:to|into|towards?)|(?:spend|put|invest|use)\s+(?:(?:your|the|a|another|one|two)\s+)?(?:next\s+)?(?:passive\s+)?points?\s+(?:on|into)|take|grab|pick\s+up|anoint)\b\s+(.+)$/i;
const PASSIVE_PRIORITY_DESC=String.raw`(?:next|first|best|top|priority|recommended|ideal|main|upcoming)\s+(?:passives?(?:\s+points?)?|nodes?|notables?|keystones?|allocations?|points?)`;
const PASSIVE_PRIORITY_FRONT=new RegExp(String.raw`^(?:(?:your|the)\s+)?${PASSIVE_PRIORITY_DESC}\s*(?:[:–—-]\s*|\s+(?:should\s+be|is|would\s+be|can\s+be)\s+)(.{1,150}?)\s*[.!?]?$`,'i');
const PASSIVE_INTRO=/^for\s+(?:(?:your|the|our)\s+)?(?:(?:next|first|upcoming|best|recommended)\s+)?(?:passive(?:\s+points?)?|points?|nodes?|notables?|keystones?|allocations?)\s*,?\s+(?:(?:i|we)\s+(?:would\s+)?)?(?:take|grab|pick(?:\s+up)?|allocate|get|go\s+with|choose|spec\s+into|add|invest\s+in|recommend|suggest)\s+(.{1,150}?)\s*[.!?]?$/i;
const FUTURE_PASSIVE_OPTION=/^\s*(?:one\s+day|someday|eventually|later(?:\s+on)?|in\s+the\s+future)\s*,?\s+(?:(?:you|we)\s+(?:can|could|may|might)\s+)?(?:switch|swap|respec|change|spec|path)\s+(?:in|to|into|over\s+to)\s+([^.!?;]{1,150})[.!?]?$/i;
const PASSIVE_PRIORITY_BACK=new RegExp(String.raw`^(.{1,150}?)\s+(?:should\s+be|is)\s+(?:(?:your|the)\s+)?${PASSIVE_PRIORITY_DESC}\s*[.!?]?$`,'i');
const REMOVE_PASSIVE=/^(?:unallocate|deallocate|refund|unspec|respec|spec out of|(?:pull|take)\s+(?:points?\s+)?out\s+of|remove|drop|cut|ditch)\b/i;
const PASSIVE_NOOP=/^(?:[-—–]+|n\/a|none|unchanged|same(?:\s+(?:node|passive))?|(?:keep|retain)\b.*)$/i;
function passiveArrow(text,names,section) {
  const pair=/^\s*(?:[-+•]\s*)?([^.!?;,→]{1,120})\s*→\s*([^.!?;,→]{1,120})[.!?]?\s*$/iu.exec(text);
  if (!pair || PASSIVE_NOOP.test(pair[2].trim()) || key(pair[1])===key(pair[2])) return null;
  const each=pair.slice(1).map(value=>{
    const {masked,labels}=shieldPassiveNames(value,names);
    const nodes=passiveTargets(masked,labels);
    return {nodes,known:PASSIVE_LABEL.test(value) || [...labels.values()].some(label=>nodes.some(node=>key(node)===key(label)))};
  });
  return section || each.some(row=>row.known)?{remove:each[0].nodes,add:each[1].nodes}:null;
}
function passiveTargets(masked,labels) {
  return masked.split(/\s*(?:,|&|\+|\band\b|\bor\b)\s*/i).filter(Boolean).map(part=>part.trim()
    .replace(/^(?:(?:the|both|a|an|passive|keystone|notable|node)\s+)+/i,'')
    .replace(/\s+(?:for|because|to|so|when|if|from|in|on|with|instead)\s+.*$/i,'')
    .replace(/^[("'“‘]+|[.!?;)"'”’]+$/g,'').trim().replace(/\s+(?:passive|keystone|notable|node)$/i,''))
    .map(part=>labels.get(part) || part);
}

function passiveSwap(text,names) {
  const value=text.replace(ADVISORY_PREFIX,'');
  const transfer=PASSIVE_TRANSFER.exec(value);
  const action=/^\s*(?:[-+•>]\s*)?(?:please\s+)?(?:replace|swap|switch|change)\s+(?:out\s+|from\s+)?(.+)$/i.exec(value);
  if (!transfer && !action) return null;
  const {masked,labels}=shieldPassiveNames(transfer?value.slice(transfer[0].length):action[1],names);
  const pair=/^(.{1,160}?)\s+(?:with|for|to|into|over\s+to|and\s+use)\s+(.{1,160})$/i.exec(masked);
  if (!pair || !labels.size && !PASSIVE_LABEL.test(masked)) return null;
  // A gear swap can mention an anointment. The passive itself must be an object
  // of the swap, rather than a modifier or justification attached to equipment.
  const isNode=side=>/^\s*(?:(?:a|an|the|old|new|my|your|current|allocated)\s+)*(?:\u0001\d+\u0002|(?:passive|notable|keystone|node)\b)/i.test(side) ||
    /\b(?:passive|notable|keystone|node)\s*[.!?]?\s*$/i.test(side);
  if (!isNode(pair[1]) && !isNode(pair[2])) return null;
  return {remove:passiveTargets(pair[1],labels),add:passiveTargets(pair[2],labels)};
}

/** The separate instructions of a sentence. "Don't drop A and raise B" rejects both, "don't drop A, but raise B" only the first. */
function instructionsOf(line) {
  return line.split(/(?:\b(?:but|however|though|although|whereas|while|except)\b[\t ,]*|,?\s*\band\s+(?=(?:keep(?:ing)?|retain(?:ing)?|leav(?:e|ing)|stay(?:ing)?(?:\s+at)?|do\s+not|don['’]t|never|avoid|skip|stop)\b))/i)
    .flatMap(part=>joinedInstructionsOf(part.trim().replace(/,$/,'').trimEnd()));
}
function joinedInstructionsOf(line) {
  // "Swap" within a PoB2 slot label names a slot, not another action.
  const slots=[...line.matchAll(NAMED_SLOT)].filter(match=>/\bweapon/i.test(match[0]));
  const parts=[];
  let from=0, rejected=NEGATED.test(line);
  for (const match of line.matchAll(NEXT_STEP)) {
    const prior=line.slice(from,match.index), next=match.index+match[0].length;
    if (match.index<=from || !RECENT_VERB.test(prior) ||
        slots.some(slot=>next>=slot.index && next<slot.index+slot[0].length)) continue;
    if (/^(?:equip|put\s+on|use)\b/i.test(line.slice(next)) && !rejected &&
        !/\b(?:equip|use|put on|replace|swap|switch)\b/i.test(prior)) continue;
    if (!rejected) parts.push(prior);
    from=next;
    const joined=/^\s*(?:and|or)\s/i.test(match[0]);
    if (!joined) rejected=false;
  }
  if (!rejected) parts.push(line.slice(from));
  return parts;
}

const LEVEL_DIRECTION = new RegExp('\\bto\\s+(?:level\\s+)?'+LEVEL_NUMBER,'i');
const GEM_LEVEL_ITEM = /\b(?:aim\s+for|target|go\s+for|shoot\s+for|push\s+for|get|want|need|bring|keep|have|take|add|socket|slot(?:\s+in)?|buy|use|run|equip|recommend|suggest|try|consider|go\s+with|(?:swap|switch|change)(?:\s+over)?\s+to)\s+(?:(?:a|an|the|your|another)\s+)?(?:gem\s+)?level\s+(\d{1,2})\b(?=\s*,\s*\d{1,3}%\s+quality\b|(?![.,]?\d|\s*%))/i;
const GEM_PAREN_TARGET=String.raw`\(\s*(?:level\s+)?(\d{1,2})\b(?:\s*\/\s*(?:100|\d{1,2})(?:%|q)?)?\s*\)`;
const GEM_LEVEL_PAREN = new RegExp(GEM_PAREN_TARGET,'i');
// Quality is a different measurement. Remove only an explicit gem quality notation,
// leaving the level and name in their original order, and leaving equipment prose alone.
const GEM_QUALITY = /(?:,\s*)?(?:\b\d{1,3}(?:\.\d+)?\s*%\s*(?:quality|q)\b|\bq\s*\d{1,3}\b|\bquality\s*(?:[:=]\s*)?\d{1,3}(?:\.\d+)?\s*%)(?:\s*,(?!\s*\w+\s+\(level\b))?/gi;
const withoutGemQuality=value=>value.replace(GEM_QUALITY,' ').replace(/\s{2,}/g,' ');
const GEM_EQUIP_VERB = /\b(?:aim\s+for|target|go\s+for|shoot\s+for|push\s+for|get|want|need|bring|keep|have|take|add|socket|slot(?:\s+in)?|buy|use|run|equip|recommend|suggest|try|consider|go\s+with|(?:swap|switch|change)(?:\s+over)?\s+to)\s+/i;
const GEM_SET = /\b(?:(?:weapon[\s-]+)?sets?\s+((?:III|II|I|[123])\b(?:\s*(?:,|\/|and|or)\s*(?:III|II|I|[123])\b){0,2})|(first|second|third|1st|2nd|3rd|primary|secondary|alternate)\s+weapon[\s-]+set\b)/gi;
const GEM_SET_NUMBER={i:1,ii:2,iii:3,'1':1,'2':2,'3':3,first:1,second:2,third:3,'1st':1,'2nd':2,'3rd':3,primary:1,secondary:2,alternate:2};
// Only a gem-taking verb may turn N/Q into a prefix level. Do not confuse
// fractions elsewhere (including numbered weapon sets) with gem levels.
const GEM_PREFIX_PAIR=/(\b(?:aim\s+for|target|go\s+for|shoot\s+for|push\s+for|get|want|need|bring|keep|have|take|add|socket|slot(?:\s+in)?|buy|use|run|equip|recommend|suggest|try|consider|go\s+with|(?:swap|switch|change)(?:\s+over)?\s+to)\s+(?:(?:a|an|the|your|another)\s+)?)(\d{1,2})\s*\/\s*(?:100|\d{1,2})(?:%|q\b)?(?=\s+[\p{L}("'“‘])/giu;
const GEM_TARGET_PAIR=/\b(level|to|at|be)\s+(\d{1,2})\s*\/\s*(?:100|\d{1,2})(?:%|q\b|(?![\p{L}\p{N}]))(?![\d/])(?=\s*(?:[.!?;:),\]]|$|\p{L}))/giu;
const GEM_PAIR_MARKER=/\b\d{1,2}\s*\/\s*(?:100|\d{1,2})(?:%|q\b|(?![\p{L}\p{N}]))(?![\d/])/giu;
const GEM_TRAILING_PAIR=String.raw`\s*(?:[:=]\s*)?\(?\s*(\d{1,2})\s*/\s*(?:100|\d{1,2})(?:%|q\b|(?![\p{L}\p{N}]))(?![\d/])(?:\s*\))?(?=\s*(?:$|[.!?;,:]|[\p{L}]))`;
const ADVISORY_INFLECTION=Object.freeze({replacing:'replace',upgrading:'upgrade',swapping:'swap',switching:'switch',changing:'change',
  buying:'buy',equipping:'equip',removing:'remove',dropping:'drop','taking off':'take off','putting on':'put on',
  allocating:'allocate',unallocating:'unallocate',refunding:'refund',deallocating:'deallocate',unspeccing:'unspec',unspecing:'unspec',
  respeccing:'respec',respecing:'respec',pathing:'path',speccing:'spec',specing:'spec',taking:'take',grabbing:'grab','picking up':'pick up'});
const ADVICE_PREFIX='(?:(?:i|we)\\s+(?:would\\s+)?)?(?:recommend|suggest|consider|try|advise)|you\\s+(?:should|could|can|may|might)(?:\\s+try)?';
const GERUND_VERBS=Object.keys(ADVISORY_INFLECTION).sort((a,b)=>b.length-a.length)
  .map(verb=>verb.replace(/ /g,'\\s+')).join('|');
const ADVISORY_GERUND=new RegExp('\\b(?:'+ADVICE_PREFIX+')\\s+(?:(?:you|that\\s+you)\\s+)?(?:(?:first|then|also|just)\\s+)?('+GERUND_VERBS+')\\b','gi');
const ADVISORY_PREFIX=new RegExp('^\\s*(?:[-•+>–—]\\s*)?(?:'+ADVICE_PREFIX+')\\s+(?:(?:that\\s+)?you\\s+)?(?:to\\s+)?','i');
// Inflection only changes an instruction, not a description of what doing it might cost.
const normalizeAdvisoryActions=value=>value.replace(ADVISORY_GERUND,(_,verb)=>ADVISORY_INFLECTION[verb.toLowerCase().replace(/\s+/g,' ')]);
// A direct recommendation of a named item followed by a slot is still a
// replacement proposal, even without "replace" or "as".
const GEAR_WEAR=/^\s*(?:[-+\u2022>]\s*)?(?:please\s+)?(?:wear(?:ing)?|put(?:ting)?\s+on|slot(?:ting)?\s+in|use|run|grab|buy|craft|pick(?:ing)?\s+up|upgrade\s+to|go(?:ing)?\s+with|opt(?:ing)?\s+for|choos(?:e|ing)|pick(?:ing)?|tak(?:e|ing)|grab(?:bing)?)\s+(.{1,160})$/i;
const GEAR_PLACEMENT=/^\s*(?:[-+\u2022>]\s*)?(?:please\s+)?(?:put|place|slot|equip|wear|use|run|drop|set)\s+(?:on\s+)?([^.!?;,]{1,100}?)\s+(?:in|into|on|for)\s+(?:(?:the|your|my|our)\s+)?([^.!?;,]{1,65}?)(?:\s+slot)?[.!?]?\s*$/iu;
const GEAR_CONTRAST=/^\s*(?:[-+\u2022>]\s*)?(?:please\s+)?(?:put|place|slot|equip|wear|use|run|drop|set|fit|pick|choose|buy|craft|recommend|try|go\s+with)\s+(?:on\s+)?([^.!?;,]{1,125}?)\s*,?\s+(?:instead\s+of|in\s+place\s+of|rather\s+than|over(?!\s+to\b)|replacing)\s+([^.!?;,]{1,100})[.!?]?\s*$/iu;
const GEAR_CHOICE_CONTRAST=/^\s*(?:[-+\u2022>]\s*)?(?:(?:(?:my|our|your|the)\s+)?(?:(?:best|top|next|preferred|ideal|recommended)\s+)?(?:pick|choice|option|recommendation|replacement)\s+is\s+)?(["'“‘]?\p{Lu}[\p{L}\p{N}'’ +()-]{0,99}?)\s+(?:over(?!\s+to\b)|instead\s+of|in\s+place\s+of|rather\s+than)\s+([^.!?;,]{1,100})[.!?]?\s*$/iu;
const GEAR_ARROW_LABEL=/^\s*(?:(?:[-+•*>]|\d{1,2}[.)])\s+)?([^:→]{1,45})\s*:\s*(.{1,205})$/u;
const GEAR_ADVICE_HEADING=/^\s*(?:#{1,6}\s+)?(?:your\s+)?(?:(?:recommended|suggested|proposed|planned|target|next|best(?:[-\s]+in[-\s]+slot)?|bis)\s+(?:gear|equipment|items?|weapons?)(?:\s+(?:changes|upgrades|swaps|choices))?|(?:gear|equipment|items?)\s+(?:recommendations|changes|upgrades|replacements|swaps|to\s+(?:buy|get|equip))|(?:gear\s+)?shopping\s+list)\s*:?\s*$/i;
const SLOT_LABEL=/^(?:(?:[-+•>]\s+|\d{1,2}[.)]\s+))?([^:;.!?]{1,45})\s*:\s*(.{1,100})$/u;
const GEAR_ARROW=/^([^.!?;,→]{1,100})\s*→\s*([^.!?;,→]{1,100})[.!?]?$/u;
const GEAR_SET=/^\s*(?:[-+\u2022>]\s*)?(?:please\s+)?set\s+(?:(?:your|my|the|our)\s+)?(.{1,45}?)\s+to\s+(.{1,100})$/i;
const COMPARATIVE_GEAR=/^\s*(?:[-+\u2022>]\s*)?([^.!?;,]{1,100}?)\s+(?:(?:is|would\s+be)\s+(?:(?:an?|the)\s+)?(?:[\p{L}-]+\s+){0,4}(?:upgrade|improvement|step\s+up)\s+(?:over|to|from|on)|(?:is\s+)?(?:(?:strictly|clearly|much)\s+)?better\s+than|beats|outperforms|replaces)\s+([^.!?;,]{1,100})[.!?]?$/iu;
const GEAR_SLOT_RECOMMENDATION=/^\s*(?:[-+\u2022>]\s*)?(?:(?:the|your|my|our)\s+)?(?:(?:best|top|biggest|next|main|ideal|recommended|strongest|safest)\s+)?(?:upgrade|replacement|recommendation|suggestion|advice|pick|choice|option|item)\s+for\s+([^.!?;,]{1,100}?)\s*(?::\s*|\s+(?:is|would\s+be|should\s+be)\s+)([^.!?;,]{1,100})[.!?]?$/iu;
const GEAR_SLOT_INTRO=/^\s*(?:[-+•>]\s*)?for\s+([^.!?;,]{1,55}?)\s*,?\s+(?:(?:i|we)\s+(?:would\s+)?|you\s+(?:should|could)\s+)?(?:recommend|suggest|advise|prefer|would\s+use|use|equip|grab|take|go\s+with|run|get|try|wear|slot)\s+([^.!?;,]{1,100})[.!?]?\s*$/iu;
const GEAR_REMOVAL=/\b(?:unequip|take\s+off|strip(?:\s+off)?|pull\s+off|ditch|drop|remove)\b/i;
const SKILL_LOADOUT=/^\s*(?:[-+•>]\s*)?(?:please\s+)?(?:swap|switch|move|assign|shift|set)\s+([^,;.!?]{1,100}?)\s+(?:to|onto|over\s+to)\s+(?:weapon[\s-]+)?set\s+(?:III|II|I|[123])\s*[.!?]?\s*$/i;
const GEAR_UPGRADE_FROM=/^\s*(?:[-+\u2022>]\s*)?(?:please\s+)?upgrade\s+from\s+([^.!?;,]{1,100}?)\s+to\s+([^.!?;,]{1,100})[.!?]?$/iu;
const ITEM_DESCRIPTOR=/^(?:(?:your|my|the|current|old|existing|equipped)\s+)+/i;
const gearItemText=value=>value.trim().replace(/^[("'“‘]+|[.!?;)"'”’]+$/g,'').trim();
const GEAR_SLOT_PRIORITY=/^\s*(?:[-+\u2022>]\s*)?(?:(?:your|the)\s+)?(?:next|first|best|top|priority|recommended|ideal|main)\s+([^:;.!?]{1,55}?)(?:\s+(?:should\s+be|is|would\s+be)\s+|\s*:\s*)([^,;.!?]{1,100})[.!?]?\s*$/i;
const OWNED_CONSUMABLE_USE=/^\s*(?:[-+\u2022>]\s*)?(?:please\s+)?(?:use|activate|trigger|pop)\s+your\s+(?:current\s+)?(?:life\s+|mana\s+|utility\s+)?(?:flasks?|charms?)(?:\s+\d{1,2})?(?:[.!?]?\s*$|\s+(?:when|if|for|during|after|before)\b)/i;
const OWNED_WEAPON_SWITCH=/^\s*(?:[-+\u2022>]\s*)?(?:please\s+)?(?:swap|switch)(?:\s+over)?\s+to\s+your\s+(?:current\s+|equipped\s+)?([^,;.!?]{1,80}?)(?=\s+(?:for|when|during|before|after)\b|[.!?]?\s*$)/i;
function usesOwnedGear(text,gear,sets) {
  // Do not exempt a second, affirmative replacement in the same instruction.
  if (/\b(?:and|or|then|plus|with)\s+(?:(?:a|an|the)\s+)?(?:new|better|replacement|different|stronger|equip|buy|craft|replace)\b/i.test(text)) return false;
  if (OWNED_CONSUMABLE_USE.test(text)) return true;
  const target=OWNED_WEAPON_SWITCH.exec(text)?.[1];
  if (!target || /\b(?:new|better|stronger|different|another|replacement|buy|craft|equip|with)\b/i.test(target)) return false;
  return Boolean(coachWeaponSet(normalizeSlot(target))) ||
    wornSlotsByName(target,gear,sets).some(([slot])=>Boolean(coachWeaponSet(slot)));
}

function wornSlotsByName(text,gear,sets) {
  const name=key(gearItemText(text)), short=key(gearItemText(text).replace(ITEM_DESCRIPTOR,''));
  const equipped=Object.entries(gear);
  const exact=equipped.filter(([,item])=>key(named(item))===name);
  const candidates=exact.length?exact:equipped.filter(([,item])=>key(named(item))===short);
  if (candidates.length<=1) return candidates;
  const inScope=candidates.filter(([slot])=>{
    const bound=coachWeaponSet(slot);
    return !bound || sets.includes(bound);
  });
  return inScope.length?inScope:candidates;
}
const GEAR_GOAL_PREFIX=/^\s*(?:[-+\u2022>]\s*)?(?:(?:(?:your|our|my|the)\s+)?(?:best|top|next|biggest|ideal|strongest|most effective)\s+(?:gear\s+)?upgrade\s+(?:is|would be)\s+|(?:(?:you\s+(?:should|could)|i\s+(?:would|recommend))\s+)?(?:look\s+for|aim\s+for|target|prioritize)\s+)/i;
// Class words inside exact skill names are not equipment slots. Build this
// small index once per answer, including observed skills not in the catalog.
const GEAR_WORD=/[\p{L}\p{N}][\p{L}\p{N}'’\-]*/gu;
function gearSkillNames(gemNames,itemNames) {
  const itemKeys=new Set(itemNames.map(key)), byFirst=new Map();
  for (const label of new Set([...Object.keys(gameSkillCatalog),...gemNames])) {
    if (!GEAR_CLASS.test(label) || itemKeys.has(key(label))) continue;
    const words=[...label.matchAll(GEAR_WORD)].map(match=>key(match[0]));
    // An exact single slot/class word (e.g. "Spear") is ambiguous without
    // more context and must still go through verification.
    if (words.length<2) continue;
    const names=byFirst.get(words[0]) || [];
    names.push(words);
    byFirst.set(words[0],names);
  }
  for (const names of byFirst.values()) names.sort((a,b)=>b.length-a.length);
  return byFirst;
}
function maskGearSkillNames(text,names) {
  const tokens=[...text.matchAll(GEAR_WORD)], words=tokens.map(match=>key(match[0]));
  const chunks=[];
  let end=0;
  for (let i=0;i<tokens.length;i++) {
    const match=(names.get(words[i]) || []).find(parts=>parts.every((part,j)=>part===words[i+j] &&
      (j===0 || /^\s+$/.test(text.slice(tokens[i+j-1].index+tokens[i+j-1][0].length,tokens[i+j].index)))));
    if (!match) continue;
    const start=tokens[i].index, last=tokens[i+match.length-1];
    chunks.push(text.slice(end,start),' '.repeat(last.index+last[0].length-start));
    end=last.index+last[0].length;
    i+=match.length-1;
  }
  return chunks.length ? chunks.join('')+text.slice(end) : text;
}
const GEAR_STAT_PHRASE=/\b(?:energy\s+shield|(?:weapon\s+)?elemental\s+damage|spell\s+damage|attack\s+damage|physical\s+damage|critical\s+(?:strike\s+)?(?:chance|damage)|movement\s+speed|attack\s+speed|cast\s+speed|(?:fire|cold|lightning|chaos|elemental)\s+resistances?)\b/gi;
const AFFIX_NAME=/^(?:energy\s+shield|(?:weapon\s+)?elemental\s+damage|spell\s+damage|attack\s+damage|physical\s+damage|(?:maximum\s+)?(?:life|mana|spirit)|(?:fire|cold|lightning|chaos|elemental)\s+resistances?)\b/i;
function isAffixPreference(text) {
  const head=GEAR_GOAL_PREFIX.exec(text) ?? ADVISORY_PREFIX.exec(text);
  if (!head) return false;
  const body=text.slice(head[0].length).replace(/^(?:(?:more|higher|high|flat|extra|added|increased|additional|better)\s+){0,5}/i,'');
  const stat=AFFIX_NAME.exec(body);
  if (!stat) return false;
  let tail=body.slice(stat[0].length).trim();
  const comparison=/^(?:over|rather\s+than|instead\s+of|and|or)\s+/i.exec(tail);
  if (comparison) {
    const alternative=AFFIX_NAME.exec(tail.slice(comparison[0].length));
    if (!alternative) return false;
    tail=tail.slice(comparison[0].length+alternative[0].length).trim();
  }
  const location=/^(?:on|in|for|from)\s+(?:(?:your|the|this|that)\s+)?([^.!?;,]{1,55})[.!?]?$/i.exec(tail);
  return /^[.!?]*$/.test(tail) ||
    Boolean(location && (normalizeSlot(location[1]) || /^weapons?$/i.test(location[1])));
}
function namedGearAdvice(text,sets) {
  const head=GEAR_GOAL_PREFIX.exec(text) ?? ADVISORY_PREFIX.exec(text) ??
    (GEAR_WEAR.test(text)?/^\s*(?:[-+\u2022>]\s*)?(?:please\s+)?(?:wear(?:ing)?|put(?:ting)?\s+on|slot(?:ting)?\s+in|use|run|grab|buy|craft|pick(?:ing)?\s+up|upgrade\s+to|go(?:ing)?\s+with|opt(?:ing)?\s+for|choos(?:e|ing)|pick(?:ing)?|tak(?:e|ing)|grab(?:bing)?)\s+/i.exec(text):null);
  if (!head) return null;
  const body=text.slice(head[0].length).replace(/^(?:(?:a|an|the|your|new|another|better)\s+)+/i,'');
  if (/^(?:same|current|existing|old|keep|leave|more|less|enough|how|whether)\b/i.test(body)) return null;
  for (const match of body.matchAll(NAMED_SLOT)) {
    const name=body.slice(0,match.index).trim();
    if (!name || name.length>100 || !/^[\p{L}\p{N}"'“‘][\p{L}\p{N} "'’“‘”()+-]*$/u.test(name)) continue;
    const tail=body.slice(match.index+match[0].length);
    if (!/^\s*(?:$|[.!?,;]|(?:with|for|because|that|which|to)\b)/i.test(tail)) continue;
    const slots=namedSlots(match[0],sets);
    if (slots.length) return {name,slots};
  }
  return null;
}
const GEM_SUFFIX_LEVEL=/\bL(\d{1,2})\b(?=\s*(?:,?\s*Q\d{1,3}\b|\s*\d{1,3}%\s*(?:quality|q)\b|(?:\)|[.!?;,]|$)))/gi;
// A strict lower bound starts at the next integer. Inclusive/best-effort
// targets still check the named level, not an invented higher requirement.
const STRICT_GEM_LEVEL=/^(?:over|above|more\s+than|greater\s+than|past|beyond|>)$/i;
const GEM_EXCLUSIVE_LEVEL=/\b(level|to|at|be)\s+(over|above|more\s+than|greater\s+than|past|beyond|>)\s*(?:(level)\s+)?(\d{1,2})\b(?![.,]\d)/gi;
const GEM_LEVEL_QUALIFIER=/\b(level|to|at|be)\s+(?:at\s+(?:least|most)|(?:a\s+)?(?:min(?:imum)?|max(?:imum)?)(?:\s+of)?|around|about|roughly|nearly|over|above)\s+(?=(?:level\s+)?\d{1,2}\b)/gi;
const GEM_LEVEL_PLUS=/\b(\d{1,2})\+(?!\s*\d)(?=\s*(?:[.!?;,:)\]]|$|\b(?:on|in|for|one|version|copy|gem)\b))/gi;
const normalizeGemAdvice=value=>withoutGemQuality(value.replace(GEM_EXCLUSIVE_LEVEL,(_,join,_bound,level,number)=>
  join+' '+(level?level+' ':'')+(Number(number)+1)).replace(GEM_PREFIX_PAIR,'$1level $2')
  .replace(GEM_SUFFIX_LEVEL,'level $1').replace(GEM_LEVEL_QUALIFIER,'$1 ').replace(GEM_TARGET_PAIR,'$1 $2')
  .replace(GEM_LEVEL_PLUS,'$1'));
// A relative target is anchored to the gem actually named in this instruction.
const RELATIVE_GEM_LEVEL=/^\s*(?:[-+*>\u2022]\s*)?(?:(?:please|now|you\s+should|i\s+recommend)\s+)*(?:raise|level(?:\s+up)?|upgrade|bump|push|increase)\s+(?:(?:your|the)\s+)?((?!(?:character|player|area|map|waystone|item|tier|act|zone|level)\b).{1,100}?)\s+(?:up\s+(once|twice)\b|(?:up\s+)?by\s+([1-5]|one|two|three|four|five)\s+levels?\b|up\s+by\s+([1-5]|one|two|three|four|five)\b(?!\s*(?:%|percent\b|quality\b|more\b|extra\b)))/i;
const relativeGemIncrement=match=>({once:1,twice:2,one:1,two:2,three:3,four:4,five:5}[(match[2] || match[3] || match[4]).toLowerCase()] || Number(match[3] || match[4]));
const relativeGemName=match=>match[1].trim().replace(/^["'\u2018\u201c]|["'\u2019\u201d]$/g,'').replace(/\s+(?:gem|skill|curse|support)$/i,'');
const GEM_LEVEL_COMMAND = /\b(?:raise|upgrade|bring|bump)\b|^\s*(?:(?:please|you should|i recommend)\s+)?level(?:\s+up)?\s+(?!\d|to\b|with\b|your character\b)/i;
const namedWeaponSets=text=>{
  const sets=new Set(/\bboth\s+weapon[\s-]+sets\b/i.test(text)?[1,2]:[]);
  for (const match of text.matchAll(GEM_SET)) {
    if (match[2]) sets.add(GEM_SET_NUMBER[match[2].toLowerCase()]);
    else for (const set of match[1].matchAll(/\b(?:III|II|I|[123])\b/gi)) sets.add(GEM_SET_NUMBER[set[0].toLowerCase()]);
  }
  return [...sets].sort();
};
const WEAPON_SET_HEADING=/^(?:#{1,6}\s+)?(?:(?:weapon[\s-]+)?sets?\s+(?:III|II|I|[123])(?:\s*(?:,|\/|and|or)\s*(?:(?:weapon[\s-]+)?sets?\s+)?(?:III|II|I|[123]))*|(?:first|second|third|1st|2nd|3rd|primary|secondary|alternate)\s+weapon[\s-]+set)(?:\s*\([^():\r\n]{1,60}\)|\s+[–—-]\s+[^:!?\r\n]{1,75})?\s*:?\s*$/i;
const SET_TOPIC_HEADING=/^(?:gems?|gear|equipment|skills?|supports?|passives?|tree|weapons?|flasks?|charms?|jewels?|attributes?|conditions?)\s*:\s*$/i;
const ITEM_LEVEL_PREFIX=/^(?:[-+•>]\s*)?(?:(?:a|an|the|your|another)\s+)?(?:(?:gem\s+)?level\s+(\d{1,2})\b(?![.,]?\d|\s*%)|\(?(\d{1,2})\s*\/\s*\d{1,3}\b\)?)\s+(?=[\p{L}"'“‘])/iu;
// A coordinated object can inherit an advisory verb without making the first
// object a gem. Keep each named purchase or recommendation in its own clause.
function splitAdvisedGemItems(text) {
  if (!GEM_EQUIP_VERB.test(text)) return [text];
  const result=[];
  let from=0;
  for (const join of text.matchAll(/\s+(?:and|or|plus|as well as|&)\s+|,\s*(?:(?:and|or|plus)\s+)?/gi)) {
    const next=join.index+join[0].length;
    const tail=text.slice(next,next+180);
    if (!ITEM_LEVEL_PREFIX.test(normalizeGemAdvice(tail).trimStart()) &&
        !(ADVISORY_PREFIX.test(text) && namedGearAdvice('Recommend '+tail,[1]))) continue;
    result.push((from?'Recommend ':'')+text.slice(from,join.index).trim());
    from=next;
  }
  if (!result.length) return [text];
  result.push('Recommend '+text.slice(from).trim());
  return result;
}
// An item can be an explicit recommendation even when a table has no verb
// on each row. Bind labelled columns, and accept only an unambiguous numeric
// current -> target pair in a headerless, three-cell row.
function passiveTableRow(cells,headers,passiveSection) {
  if (!headers || headers.length!==cells.length) return null;
  const labels=headers.map(value=>value.trim().replace(/:\s*$/,'').toLowerCase());
  const typed=labels.some(label=>/^(?:(?:current|old|new|target|proposed|previous|replacement|recommended)\s+)?(?:passive|keystone|notable|tree node)(?:\s+name)?$/.test(label));
  const remove=labels.findIndex(label=>/^(?:(?:current|old|previous)\s+(?:passive|keystone|notable|tree node)|(?:refund|drop|remove|respec|deallocate|unspec|unallocate)(?:\s+(?:passive|keystone|notable))?)$/.test(label));
  const add=labels.findIndex(label=>/^(?:(?:(?:new|target|proposed|replacement|recommended)\s+)?(?:passive|keystone|notable|tree node)(?:\s+name)?|(?:allocate|take|anoint|add)(?:\s+(?:passive|keystone|notable))?)$/.test(label));
  if ((!typed && !passiveSection) || (remove<0 && add<0)) return null;
  const action=labels.findIndex(label=>/^(?:action|operation|decision)$/.test(label));
  if (action>=0 && remove<0 && add>=0) {
    const verb=cells[action].trim(), node=cells[add].trim();
    if (!verb || !node || PASSIVE_NOOP.test(verb) || PASSIVE_NOOP.test(node)) return {};
    const command=PASSIVE_VERB.exec(verb+' '+node);
    if (command) return REMOVE_PASSIVE.test(command[1]) ? {remove:command[2]} : {add:command[2]};
    return null;
  }
  const source=remove<0?'':cells[remove], next=add<0?'':cells[add];
  if (source && next && key(source)===key(next) || add>=0 && next && PASSIVE_NOOP.test(next)) return {};
  return {remove:source && !PASSIVE_NOOP.test(source)?source:'',add:next || ''};
}
function gemUpgradeRow(text,layout) {
  if (!text.includes('|')) return null;
  const cells=text.trim().replace(/^\|\s*|(?<!\\)\s*\|$/g,'').split(/(?<!\\)\|/).map(cell=>cell.trim().replace(/^\x60+|\x60+$/g,'').replace(/\\\|/g,'|'));
  if (cells.length<2 && !/^\s*\|[^|]+\|\s*$/.test(text)) return null;
  if (cells.every(cell=>/^:?-{2,}:?$/.test(cell))) return {separator:true};
  if (cells.length>12) return {cells};
  const labels=cells.map(cell=>cell.replace(/^#+\s*/,'').toLowerCase());
  const gem=labels.findIndex(cell=>/^(?:gem|skill|support|curse)(?:\s+name)?$/.test(cell));
  const gearSlot=labels.findIndex(cell=>/^(?:(?:equipment|gear|item)\s+)?slot$/.test(cell));
  if (gearSlot>=0) return {cells,layout:{gearSlot,
    current:labels.findIndex(cell=>/^(?:current|old|existing|equipped|before)(?:\s+item)?$/.test(cell)),
    target:labels.findIndex(cell=>/^(?:upgrade(?:\s+to)?|new|recommended|replacement|replace\s+with|best\s+option|target|item|after|swap(?:\s+to)?)(?:\s+item)?$/.test(cell))}};
  if (gem>=0) return {cells,layout:{gem,
    pair:labels.findIndex(cell=>/^(?:current|old|from|before)(?:\s+(?:gem\s+)?level)?\s*(?:\/|→|->)\s*(?:target|new|to|after)(?:\s+(?:gem\s+)?level)?$/.test(cell)),
    current:labels.findIndex(cell=>/^(?:current|old|from|before|existing)(?:\s+(?:gem\s+)?(?:level|lv|lvl))?$/.test(cell)),
    target:labels.findIndex(cell=>/^(?:target|new|to|after|recommended|proposed|desired|upgrade to)(?:\s+(?:gem\s+)?(?:level|lv|lvl))?$/.test(cell))}};
  if (!layout && cells.length>3) return {cells};
  const indices=layout || {gem:0,current:cells.length===3?1:-1,target:cells.length-1};
  if (indices.target<0 && !(indices.pair>=0)) return {cells};
  if (indices.gearSlot!==undefined) {
    const slot=cells[indices.gearSlot], item=cells[indices.target], current=cells[indices.current];
    const knownSlot=slot && [1,2,3].some(set=>normalizeSlot(slot,set));
    const noReplacement=!item || /^(?:[-\u2013\u2014]+|n\/a|none|unchanged|same(?: item)?|retain\b.*|keep\b.*)$/i.test(item) ||
      key(item)===key(current);
    return {cells,...(knownSlot && !noReplacement ? {gear:{slot,item:one(item,100)}} : {})};
  }
  const level=value=>{
    const match=/^\s*(?:(at\s+(?:least|most)|(?:a\s+)?(?:min(?:imum)?|max(?:imum)?)(?:\s+of)?|around|about|roughly|nearly|over|above|more\s+than|greater\s+than|past|beyond|>)\s*)?(?:(?:gem\s+)?(?:level|lvl?\.?)\s*)?(\d{1,2})\b(?:\s*\/\s*(?:100|\d{1,2})(?:%|q\b|(?![\p{L}\p{N}])))?\+?(?:\s+\([^()\r\n]{1,70}\))?\s*$/i.exec(value || '');
    const number=Number(match?.[2])+(STRICT_GEM_LEVEL.test(match?.[1] || '')?1:0);
    return safeInt(number,1,40)?number:null;
  };
  const pairText=indices.pair>=0?cells[indices.pair] || '':'';
  const arrowPair=pairText.split(/\s*(?:→|->)\s*/);
  const slashPair=/^((?:level\s+)?\d{1,2})\s*\/\s*((?:(?:level|lvl?)\s*)?\d{1,2}\+?)$/i.exec(pairText);
  const pair=arrowPair.length===2?arrowPair:slashPair?.slice(1);
  const from=pair?level(pair[0]):level(cells[indices.current]);
  const target=pair?level(pair[1]):level(cells[indices.target]);
  if (indices.pair>=0 && !pair && indices.target<0 || pair && from===null) return {cells};
  if (!target || !layout && indices.current>=0 && from===null || from!==null && target<=from) return {cells};
  return {cells,table:{declared:Boolean(layout),name:cells[indices.gem]?.replace(/^["'“‘]|["'”’]$/g,''),level:target}};
}

const LEVEL_FEASIBILITY=String.raw`(?:(?:should|must|needs?\s+to|ought\s+to|can|will)\s+be(?:\s+at)?|(?:(?:can|could|should|would|will|may)\s+)?(?:(?:safely|comfortably|reliably|easily)\s+){0,4}(?:go|move|step|advance)\s+(?:up\s+)?to|(?:(?:is|would\s+be|should\s+be|will\s+be)\s+)?(?:safe|fine|viable|affordable|usable|equipable|equippable)\s+at|(?:(?:should|can|will|would)\s+)?works?\s+at|(?:can|could|should|will|would|may|might)\s+be\s+(?:upgraded|levelled|leveled|raised|pushed|bumped|increased|brought|set|taken|moved|run|used|equipped)\s+(?:up\s+)?(?:to|at))\s+(?:level\s+)?`+LEVEL_NUMBER;
const LEVEL_ASSERTION=new RegExp('\\b'+LEVEL_FEASIBILITY,'i');
const GEM_AFFORDS_LEVEL=new RegExp('\\bafford\\s+(?:gem\\s+)?(?:level\\s+)?'+LEVEL_NUMBER+'\\s+(?:on|for)\\b','i');
// Identify level-taking recommendations by what they attach to, not just the
// opening verb. Keep negative/current-state assessments out of this new path.
const GEM_MARKED_LEVEL=/\blevel\s+\d{1,2}\b/i;
const GEM_POSITIVE=/\b(?:priority|priorities|prioriti[sz]e|goals?|target(?:s|ing)?|ideal|best|worth|recommend(?:ed|ation|ing|s)?|suggest(?:ed|s|ing)?|choose|prefer(?:red)?|aim\s+for|viable|affordable|safe|fits?|works?|fine|feasible|suitable|effective|current\s+(?:stats|attributes)|ready|sensible)\b/i;
const GEM_CURRENT=/\b(?:currently|at present|right now|already)\b|\b(?:current|existing|equipped)\s+(?:(?:gem|skill|curse)\s+)?level\s+\d|\b(?:keep(?:ing)?|retain(?:ing)?|stick\s+with|leav(?:e|ing))\s+(?:(?:the|your|my|our|same|current)\s+){0,4}(?:gem\s+)?level\s+\d/i;
const BARE_GEM_TARGET=new RegExp(String.raw`\b${LEVEL_NUMBER}(?=\s*(?:$|[.!?;,:)\]]|(?:for|on|in|with|should|will|can|would|is|works?|fits?|feels?)\b))`,'gi');
const GEM_RETENTION=/^\s*(?:[-+*>\u2022]\s*)?(?:keep(?:ing)?|retain(?:ing)?|leav(?:e|ing)|stay(?:ing)?\s+at)\b/i;
const GEM_FACT_ONLY=/\b(?:requires?|needs?(?!\s+to\s+(?:(?:both|all)\s+)?(?:be|go|stay|get|reach)\b)|requirement(?:s)?(?:\s+for)?|costs?)\b|\b(?:currently|already|at present|right now|stay(?:ing)?\s+at|keep(?:ing)?|retain(?:ing)?|leav(?:e|ing))\b/i;
const GEM_UNSAFE=/\b(?:(?:is|are|would|will|does|do|can|could|should|was|were)\s+not|(?:isn|aren|doesn|don|can|won|wouldn|couldn|shouldn)['’]t|cannot|never|avoid|unaffordable|insufficient|unable)\b|\b(?:too\s+high|shortfall|not\s+affordable|fails?\s+(?:the\s+)?(?:requirements?|to\s+(?:fit|work)))\b/i;
const supportsBareGemTarget=value=>GEM_EQUIP_VERB.test(value) || GEM_LEVEL_COMMAND.test(value) ||
  GEM_POSITIVE.test(value) || GEM_AFFORDS_LEVEL.test(value);
const COORDINATED_GEM_TARGET=new RegExp('\\b(?:up\\s+)?(?:to|at)\\s+(?:gem\\s+)?(?:level\\s+)?'+LEVEL_NUMBER,'gi');
const GEM_LIST_ACTION=/\b(?:raise|level(?:\s+up)?|upgrade|bump|bring|push|get|increase|take)\s+(?:(?:your|our|both|the)\s+){0,4}/gi;
const GEM_LIST_SUBJECT_TARGET=new RegExp('\\b(?:should|must|can|will|ought\\s+to|needs?\\s+to)\\s+(?:(?:both|all)\\s+)?'+
  '(?:be|go|stay|get|reach)\\s+(?:(?:at|up\\s+to|to)\\s+)?(?:gem\\s+)?(?:level\\s+)?'+LEVEL_NUMBER,'gi');
function coordinatedGemLevels(text,names) {
  if (names.length<2) return [];
  const known=new Map(names.map(name=>[key(name),name])), found=[];
  const bind=(subject,level)=>{
    const targets=subject.split(/\s*,\s*(?:(?:and|or)\s+)?|\s+(?:and|or|&)\s+/i)
      .map(part=>known.get(key(part.trim().replace(/^["'“‘]|["'”’]$/g,'').replace(/\s+(?:gems?|skills?|supports?|curses?)$/i,''))));
    if (targets.length<2 || !targets.every(Boolean)) return false;
    for (const name of new Set(targets)) found.push({name,level});
    return true;
  };
  for (const marker of text.matchAll(COORDINATED_GEM_TARGET)) {
    const level=Number(marker[1]);
    if (!safeInt(level,1,40)) continue;
    const context=text.slice(Math.max(0,marker.index-500),marker.index).trimEnd();
    for (const verb of context.matchAll(GEM_LIST_ACTION)) {
      if (bind(context.slice(verb.index+verb[0].length),level)) break;
    }
  }
  for (const modal of text.matchAll(GEM_LIST_SUBJECT_TARGET)) {
    const level=Number(modal[1]);
    if (!safeInt(level,1,40) || modal.index>500) continue;
    bind(text.slice(0,modal.index).trim().replace(/^(?:[-+•>]\s*)?(?:(?:both|all|your|our|the)\s+){0,4}/i,'')
      .replace(/\s+(?:both|all)\s*$/i,'').trim(),level);
  }
  return found;
}
const GEM_CHANGE_FRONT=/\b(?:replac(?:e|ing)|swap(?:ping)?|upgrad(?:e|ing)|switch(?:ing)?|chang(?:e|ing)|trad(?:e|ing)\s+out)\s+(?:out\s+)?(?:(?:your|the|my|our|a|an|current|old|existing)\s+){0,5}$/i;
function findCatalogGems(text) {
  const matches=new Map();
  // Around a level marker is the only place an unknown candidate can attach.
  // This keeps catalog scanning proportional to the number of markers.
  const windows=[];
  const markers=[...text.matchAll(/\b(?:level|to|at|be)\s+(?:level\s+)?\d{1,2}\b/gi),...text.matchAll(GEM_PAIR_MARKER),
    ...(supportsBareGemTarget(text)?[...text.matchAll(BARE_GEM_TARGET)]:[])]
    .sort((a,b)=>a.index-b.index);
  for (const level of markers) {
    const left=Math.max(0,level.index-110), right=level.index+level[0].length+110;
    const prior=windows.at(-1);
    if (prior && left<=prior[1]) prior[1]=Math.max(prior[1],right);
    else windows.push([left,right]);
  }
  for (const [left,right] of windows) {
    const words=[...text.slice(left,right).matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’\-]*/gu)];
    for (let start=0;start<words.length;start++) {
      if (!catalogGemStarts.has(key(words[start][0]))) continue;
      for (let stop=start;stop<Math.min(start+8,words.length);stop++) {
        const label=text.slice(left+words[start].index,left+words[stop].index+words[stop][0].length);
        const id=key(label);
        if (knownGemKeys.has(id) && !matches.has(id)) matches.set(id,label);
      }
    }
  }
  return [...matches.values()];
}
const UNKNOWN_LEVEL_PREFIX=/^(?:[-+\u2022>]\s*)?(?:the\s+)?(.{1,100}?)\s*$/iu;
const GEM_LABEL=/^["'“‘]?\p{Lu}[\p{L}\p{N}’'-]*(?:\s+(?:of|the|and|for|in|[\p{Lu}\p{N}][\p{L}\p{N}’'-]*)){0,8}["'”’]?$/u;
const UNKNOWN_GEM_LEVEL_TARGET=new RegExp(String.raw`^(.{1,100}?)\s+(?:at|(?:up\s+)?to)\s+(?:gem\s+)?(?:level\s+)?`+LEVEL_NUMBER,'iu');
const GEM_SET_EDIT=/^\s*(?:(?:[-+*•>]|\d{1,2}[.)])\s+)?(?:(restrict|limit|move|reassign|switch|assign)\s+(.{1,100}?)\s+(?:only\s+)?to\s+(.{1,60})|(disable|deactivate|uncheck|untick|(?:turn|switch|toggle)(?=\s+(?:.{1,100}?\s+)?off\b)(?:\s+off)?)\s+(.{1,100}?)\s+(?:on|for|in)\s+(.{1,60}))$/i;
const ADVISORY_PASSIVE_CHOICE=/^\s*(?:[-+*>\u2022]\s*)?(?:(?:i|we|you)\s+(?:would|should)\s+)?(?:go(?:ing)?\s+with|opt(?:ing)?\s+for|choos(?:e|ing)|pick(?:ing)?|tak(?:e|ing)|grab(?:bing)?)\s+([^.!?;,]{1,120}?)\s+(?:as|for)\s+(?:(?:your|the|a|our)\s+)?(?:(?:new|next|first|upcoming|recommended)\s+)?(?:passives?(?:\s+points?)?|notables?|nodes?|keystones?|allocations?)\s*[.!?]?$/i;
// Bare "take <passive>" keeps the ordinary unstructured-advice classification.
const BARE_ADVISORY_CHOICE=/^\s*(?:[-+*>\u2022]\s*)?(?:go(?:ing)?\s+with|opt(?:ing)?\s+for|choos(?:e|ing)|pick(?:ing)?|grab(?:bing)?)\s+([^.!?;,]{1,120}?)\s*[.!?]?$/i;
const passivePriorityOf=value=>{
  const text=value.replace(/^\s*(?:(?:[-+*•>]|\d{1,2}[.)])\s+)?/u,'').replace(ADVISORY_PREFIX,'');
  return PASSIVE_INTRO.exec(text) || ADVISORY_PASSIVE_CHOICE.exec(text) || PASSIVE_PRIORITY_FRONT.exec(text) || PASSIVE_PRIORITY_BACK.exec(text);
};
const HEADER_ACTION=/^(?:refund|unallocate|deallocate|unspec|allocate|add|remove|drop|take|raise|upgrade|equip|replace|buy|swap|use|socket|slot)(?:\s+(?:passive|notable|keystone|node|item|gear|gem|skill))?\s*:?\s*$/i;
const INSTRUCTION_BOUNDARY=/\b(?:and|then)\s+(?=(?:disable|deactivate|uncheck|untick|turn|switch|toggle)\b)|[.!?](?=\s)|;\s*|,\s*(?:but|however|rather|instead|just|only)\b\s*[:,]?\s*/i;
function* adviceClauses(text,sectionSets,{bullet=false,list=false,fixedSets=false,previous=''}={}) {
  for (const part of text.split(INSTRUCTION_BOUNDARY)) {
    if (!part.trim()) continue;
    const compact=normalizeAdvisoryActions(part);
    const antecedent=previous;
    previous=compact;
    const gemText=normalizeGemAdvice(compact);
    if (RECENT_VERB.test(compact) || GEM_LEVEL_ITEM.test(gemText) || GEM_EQUIP_VERB.test(gemText) && GEM_LEVEL_PAREN.test(gemText) ||
        compact.includes('→') || LEVEL_DIRECTION.test(gemText) || LEVEL_ASSERTION.test(gemText) || GEM_MARKED_LEVEL.test(gemText) ||
        gemText.search(GEM_PAIR_MARKER)>=0 || GEM_LEVEL_PAREN.test(gemText) ||
        supportsBareGemTarget(gemText) && gemText.search(BARE_GEM_TARGET)>=0 ||
        GEAR_UPGRADE_FROM.test(compact) || GEAR_SLOT_RECOMMENDATION.test(compact) || GEAR_SLOT_INTRO.test(compact) || GEAR_SLOT_PRIORITY.test(compact) ||
         compact.search(GEM_LIST_SUBJECT_TARGET)>=0 ||
        GEM_AFFORDS_LEVEL.test(gemText) || PASSIVE_VERB.test(compact) ||
        passivePriorityOf(compact) || GEM_SET_EDIT.test(compact) ||
        PASSIVE_TRANSFER.test(compact) || GEAR_PLACEMENT.test(compact) || GEAR_CONTRAST.test(compact) || GEAR_CHOICE_CONTRAST.test(compact) ||
        GEAR_GOAL_PREFIX.test(compact) || GEAR_WEAR.test(compact) || BARE_ADVISORY_CHOICE.test(compact) || COMPARATIVE_GEAR.test(compact) || GEAR_SET.test(compact) || list ||
        bullet && (GEM_LEVEL_PAREN.test(gemText) || ITEM_LEVEL_PREFIX.test(gemText) || /\b\d{1,2}\s*\/\s*\d{1,3}\b/.test(gemText))) {
      let scopedSets=sectionSets;
      for (const step of instructionsOf(compact)) for (const safe of splitAdvisedGemItems(step)) {
        if (NEGATED.test(safe)) continue;
        const sets=namedWeaponSets(safe);
        if (!fixedSets && sets.length) scopedSets=sets;
        yield {safe,list,bullet,requestedSets:scopedSets,antecedent};
      }
    }
  }
}

// A soft line break does not end a sentence. Keep Markdown structure and a
// clear new directive on its own line, and join each paragraph only once.
function unwrapAdviceLines(lines) {
  const out=[], paragraph=[];
  const flush=()=>{if(paragraph.length) out.push(paragraph.splice(0).join(' '));};
  for (const line of lines) {
    const text=line.trim();
    const markup=text.replace(/[*_\x60]/g,'').trim();
    const slotLabel=markup.includes(':') && SLOT_LABEL.exec(markup);
    const separate=!text || text.includes('|') || GEAR_ADVICE_HEADING.test(markup) ||
      Boolean(slotLabel && [1,2,3].some(set=>normalizeSlot(slotLabel[1],set))) ||
      /^(?:[-+*•]\s+|\d{1,2}[.)]\s+|#{1,6}\s|>|[-*_]{3,}|\x60{3,})/.test(text) ||
      /^[^.!?]{1,100}:$/.test(markup) || WEAPON_SET_HEADING.test(markup) || PASSIVE_HEADING.test(markup);
    if (separate) {flush();out.push(line);continue;}
    if (/^(?:(?:please|then|next)\s+)?(?:raise|level(?:\s+up)?|upgrade|replace|swap|switch|wear|equip|buy|socket|use|run|consider|allocate|refund|remove|drop|restrict|disable)\b/i.test(text) &&
        !/\b(?:should|must|can|could|would|to|with|and|then)\s*$/i.test(paragraph.at(-1) || '')) flush();
    paragraph.push(text);
  }
  flush();
  return out;
}

function* answerInstructions(lines) {
  let upgrading=false, sectionSets=[], headingDepth=0, tableLayout=null, headers=null, passiveSection=false, gearSection=false;
  let numericRow=null;
  for (const [lineIndex,line] of lines.entries()) {
    // Repeated plain numeric rows have the same action in this table and set.
    // Revisit the last copy when the next line could instead make it a header.
    if (line===numericRow && (lines[lineIndex+1]===line || !/^[\s|]*:?-{2,}/.test(lines[lineIndex+1] || ''))) continue;
    numericRow=null;
    if (/^\s*(?:[-*_]\s*){3,}$/.test(line)) {sectionSets=[];headingDepth=0;upgrading=false;tableLayout=null;headers=null;passiveSection=false;gearSection=false;continue;}
    // Preserve a strict level sign before the general text sanitizer strips angle
    // brackets. A table delimiter or a numeric target is not HTML markup.
    const levelSigns=line.replace(/(\|\s*)>\s*(?=\d)/g,'$1above ')
      .replace(/\b(level|to|at|be)\s*>\s*(?=\d)/gi,'$1 above ')
      .replace(/([\p{L}])\s+>\s*(?=\d)/gu,'$1 to above ');
    let original=one(levelSigns.replace(/[*_\x60]/g,''),MAX_ANSWER_INSPECTION).replace(/\s{2,}/g,' ');
    if (!original) {tableLayout=null;headers=null;continue;}
    const tableRow=gemUpgradeRow(original,tableLayout);
    if (tableRow) {
      if (tableRow.layout) tableLayout=tableRow.layout;
      if (tableRow.separator) continue;
      if (gemUpgradeRow(lines[lineIndex+1] || '',null)?.separator) {
        headers=tableRow.cells;
        for (const cell of headers) yield* adviceClauses(cell,sectionSets);
        continue;
      }
      const rowSets=[...new Set(tableRow.cells.flatMap((cell,index)=>{
        if (/^(?:weapon[-\s]+)?sets?\s+(?:III|II|I|[123])\b/i.test(cell)) return namedWeaponSets(cell);
        if (/^(?:(?:weapon[-\s]+)?sets?|(?:weapon|set)[-\s]+swap)$/i.test(headers?.[index] || '') &&
            /^(?:III|II|I|[123])$/i.test(cell)) return namedWeaponSets('Set '+cell);
        return [];
      }))];
      const sets=rowSets.length?rowSets:sectionSets;
      const passive=passiveTableRow(tableRow.cells,headers,passiveSection);
      if (passive) {
        if (passive.remove || passive.add) yield {passive,requestedSets:sets};
        continue;
      }
      if (tableRow.table) {
        if (!headers && !tableLayout && !passiveSection && !rowSets.length && tableRow.cells.length===3 &&
            tableRow.cells[0]===tableRow.table.name &&
            tableRow.cells.slice(1).every(cell=>/^(?:above\s+)?\d{1,2}$/i.test(cell))) numericRow=line;
        yield {table:tableRow.table,requestedSets:sets};
      }
      if (tableRow.gear) yield {safe:'Replace '+tableRow.gear.slot+' with '+tableRow.gear.item,
        requestedSets:sets,tableGear:true};
      // Prose and heading-derived actions share the same temporary row scope.
      for (const [index,cell] of tableRow.cells.entries()) {
        const scope={fixedSets:rowSets.length>0};
        yield* adviceClauses(cell,sets,scope);
        const header=headers?.[index]?.replace(/[:\s]+$/,'') || '';
        if (cell && HEADER_ACTION.test(header) && !RECENT_VERB.test(cell) && !NEGATED.test(cell))
          yield* adviceClauses(header+' '+cell,sets,scope);
      }
      continue;
    }
    tableLayout=null;headers=null;
    if (GEAR_ADVICE_HEADING.test(original)) { gearSection=true;passiveSection=false;upgrading=false;continue; }
    const gearLine=gearSection && SLOT_LABEL.exec(original);
    if (gearLine) {
      const [,label,rawItem]=gearLine;
      const item=gearItemText(rawItem), sets=sectionSets.length?sectionSets:[1,2,3];
      if (sets.some(set=>normalizeSlot(label,set)) &&
          !rawItem.includes('→') && item && !/^(?:[-–—]+|n\/a|none|same|current|existing|keep|retain|unchanged)(?:\b|$)/i.test(item) &&
          !/^(?:replace|use|upgrade|swap|switch|equip|buy)\b/i.test(item)) {
        yield {safe:'Replace '+label.trim()+' with '+item,requestedSets:sectionSets,tableGear:true};
        continue;
      }
    }
    if (PASSIVE_HEADING.test(original) || /^#{1,6}\s+/.test(original) ||
        SET_TOPIC_HEADING.test(original) || /^[^.!?]{1,80}:$/.test(original)) gearSection=false;
    const passiveHead=PASSIVE_HEADING.test(original);
    const inlinePassive=/^(?:#{1,6}\s+)?(?:(?:passive|skill)\s+tree|passives?|keystones?|notables?|tree)\s*:\s*(.+)$/i.exec(original);
    if (passiveHead) {passiveSection=true;upgrading=false;continue;}
    if (/^#{1,6}\s+/.test(original) || SET_TOPIC_HEADING.test(original)) passiveSection=false;
    if (inlinePassive) original=inlinePassive[1];
    const depth=/^(#{1,6})\s+/.exec(original)?.[1].length || 0;
    const colon=original.indexOf(':');
    const possibleHeading=colon<0?original:original.slice(0,colon);
    if (WEAPON_SET_HEADING.test(possibleHeading)) {
      sectionSets=namedWeaponSets(possibleHeading);
      headingDepth=depth;
      upgrading=false;
      original=colon<0?'':original.slice(colon+1).trim();
      if (!original) continue;
    }
    const isHeading=/^[#\s]*(?:(?:recommended|suggested)\s+)?(?:gem\s+(?:level\s+)?upgrades?|(?:raise|upgrade|level(?:\s+up)?)\s+(?:(?:these|the|your|following)\s+)*(?:gems?|skills?))(?:\s+(?:to|as\s+follows))?\s*:?\s*$/i.test(original);
    const bullet=/^(?:[-+•]\s+|\d{1,2}[.)]\s+|\*\s+)/.test(line.trim());
    if (!isHeading && (/^#{1,6}\s+/.test(original) && (!headingDepth || depth<=headingDepth) ||
        !depth && !bullet && !SET_TOPIC_HEADING.test(original) && /^[^.!?]{1,80}:$/.test(original) && !RECENT_VERB.test(original))) {sectionSets=[];headingDepth=0;}
    if (isHeading) {upgrading=true;continue;}
    if (!bullet) upgrading=false;
    for (const instruction of adviceClauses(original,sectionSets,{bullet,list:upgrading&&bullet,previous:lines[lineIndex-1]}))
      yield {...instruction,passiveSection:passiveSection || Boolean(inlinePassive)};
    // An explicit command can introduce a list without a Markdown heading.
    if (!NEGATED.test(original) && GEM_LEVEL_COMMAND.test(original) &&
        (LEVEL_DIRECTION.test(original) || /\blevel\s+\d/i.test(original))) upgrading=true;
  }
}

function suggestedInText(answer, gems, gear, existing, build, activeSet, assignmentsOnly=false) {
  const value=typeof answer==='string'?answer:answer?.answer ?? answer?.text;
  const inspectionIncomplete=typeof value==='string' && value.length>MAX_ANSWER_INSPECTION;
  const lines=typeof value==='string'?value.slice(0,MAX_ANSWER_INSPECTION).replace(/\b(?:level|lvl?)\.?[\s\u2010-\u2015-]*(?=\d)/gi,'level ')
    .replace(/\bl[-\s]*(?=\d{1,2}\b)/gi,'level ')
    .replace(/^\s*(\d{1,2})\.\s+/gm,'- ').replace(/->/g,' → ')
    .split(/\r\n|\r|\n/):[];
  const actions=[], needsReview=[], unresolvedSlots=new Set(), gearProofConflictSlots=new Set(), displacedSlots=new Set(), structuralSets=new Set(), gemSetEdits=[];
  let unverifiedPassives=false;
  const gemNames=[...new Set(gems.map(r=>named(r.gem)))];
  const itemNames=[...new Set([...existing.filter(row=>row.kind==='gear_swap').map(row=>row.itemName),
    ...Object.values(gear).map(named)].filter(Boolean))].sort((a,b)=>b.length-a.length);
  let gearGemNames;
  const mentions=(text,name)=>new RegExp('(?:^|[^\\p{L}\\p{N}])'+name.replace(/[.*+?^$(){}|[\]\\]/g,'\\$&')+'(?![\\p{L}\\p{N}])','iu').test(text);
  let knownPassives=null;
  const proposed=existing.filter(row=>row.kind.startsWith('passive_'));
  const names=()=>knownPassives ||= new Set([...passiveNames(build),...proposed.map(row=>row.nodeName)].filter(Boolean));
  const allocatedNames=new Set([build,build?.passives].flatMap(source=>
    array(source?.allocatedPassives).filter(row=>row?.allocated!==false).map(row=>key(named(row)))).filter(Boolean));
  const measuredPassive=(kind,node)=>{
    const row=proposed.find(row=>row.kind===kind && row.nodeName && key(row.nodeName)===key(node));
    if (row) actions.push(row);
    return Boolean(row);
  };
  const checkPassivePlan=(required,requestedSets)=>{
    for (const set of requestedSets) structuralSets.add(set);
    if (!required.length || required.some(([kind,node])=>!measuredPassive(kind,node))) unverifiedPassives=true;
  };
  for (const {safe,list,bullet,table,tableGear,passive,passiveSection,requestedSets,antecedent} of answerInstructions(unwrapAdviceLines(lines))) {
    if (assignmentsOnly && (passive || table)) continue;
    if (passive) {
      const required=[];
      for (const [kind,text] of [['passive_remove',passive.remove],['passive_add',passive.add]]) {
        if (!text) continue;
        const {masked,labels}=shieldPassiveNames(text,names());
        for (const node of passiveTargets(masked,labels)) required.push([kind,node]);
      }
      checkPassivePlan(required,requestedSets);
      continue;
    }
    if (table) {
      const observed=gemNames.find(label=>key(label)===key(table.name));
      const candidate=table.declared && one(table.name);
      const name=observed || candidate;
      if (name) actions.push({kind:'gem_level',name,level:table.level,...(requestedSets.length?{requestedSets}:{})});
      else if (table.declared) needsReview.push('gem');
      continue;
    }
    if (NEGATED.test(safe) ||
        /^\s*(?:[-+\u2022>]\s*)?(?:(?:you|i|we|the character|my build)\s+)?(?:currently|already|at present)\s+(?:have|use|run|wear|equip|carry|own)\b/i.test(safe)) continue;
    // Only an affirmative assignment command can narrow an equipped gem.
    // A negative instruction has already exited above; a descriptive set
    // mention (including "Set 1 only has ...") cannot match this command.
    const setEdit=GEM_SET_EDIT.exec(safe);
    if (setEdit) {
      const object=(setEdit[2] || setEdit[5]).trim();
      if (/^(?:turn|switch|toggle)$/i.test(setEdit[4]) && !/\s+off$/i.test(object)) continue;
      const target=object.replace(/\s+off$/i,'');
      let gem=target.replace(/^(?:your|the)\s+|\s+gem$/gi,'');
      // Only a complete pronoun object can take its name from the preceding
      // instruction. A different skill or category supplies its own object.
      if (setEdit[4] && /^(?:it|(?:that|this|the)\s+(?:gem|skill))$/i.test(target)) {
        const prior=antecedent || '';
        const named=gemNames.filter(name=>mentions(prior,name));
        if (named.length!==1) continue;
        gem=named[0];
      }
      const scope=(setEdit[3] || setEdit[6]).trim().replace(/(?:\s+only)?[.!?]?$/i,'');
      if (gemNames.some(name=>key(name)===key(gem)) && WEAPON_SET_HEADING.test(scope)) {
        const sets=namedWeaponSets(scope);
        if (sets.length) gemSetEdits.push({name:key(gem),sets,disable:Boolean(setEdit[4])});
        continue;
      }
    }
    if (assignmentsOnly) continue;
    const bareChoice=BARE_ADVISORY_CHOICE.exec(safe.replace(ADVISORY_PREFIX,''));
    const choiceName=bareChoice?.[1]?.replace(/^(?:the|a|your)\s+/i,'').trim();
    const priority=passivePriorityOf(safe) ||
      (choiceName && [...names()].some(label=>key(label)===key(choiceName)) ? [bareChoice[0],choiceName] : null);
    if (priority) {
      const {masked,labels}=shieldPassiveNames(priority[1],names());
      checkPassivePlan(passiveTargets(masked,labels).map(node=>['passive_add',node]),requestedSets);
      continue;
    }
    const gemText=normalizeGemAdvice(safe);
    const relative=RELATIVE_GEM_LEVEL.exec(gemText);
    const found=gemNames.filter(name=>mentions(gemText,name));
    const observedNames=new Set(found.map(key));
    for (const name of findCatalogGems(gemText)) if (!observedNames.has(key(name))) {found.push(name);observedNames.add(key(name));}
    // Negative/equipped-state wording suppresses a descriptive level, not
    // unrelated advice in the following sentence or separately split clause.
    const incomingLevel=Boolean(relative) || /\b(?:raise|upgrade|increase|bump|replace|swap|switch|change)\b[^.!?]{0,130}\b(?:with|for|to)\s+(?:(?:an?|the|its|another)\s+)?(?:gem\s+)?(?:level\s+)?\d{1,2}\b/i.test(gemText) ||
       /^\s*(?:[-+*>\u2022]\s*)?(?:(?:please|now|you\s+should|i\s+recommend)\s+)*(?:level(?:\s+up)?|use|run|equip|buy|get|grab|push|take|bring)\b/i.test(gemText) &&
         (GEM_LEVEL_ITEM.test(gemText) || /\b(?:to|at)\s+(?:gem\s+)?(?:level\s+)?\d{1,2}\b/i.test(gemText));
    // Outside a live upgrade list, a bare bullet with a colon can be the
    // inventory the player asked about. Evaluative prose and direct commands
    // still count, even if they use the same separator.
    const bareInventory=bullet && !list && /^\s*(?:[-+•]\s*)?[^:]{1,100}:\s*level\s+\d{1,2}\s*[.!?]?$/i.test(gemText);
    const checkGemLevel=!bareInventory && !GEM_UNSAFE.test(gemText) &&
      !GEM_RETENTION.test(gemText.replace(ADVISORY_PREFIX,'')) &&
      (!GEM_CURRENT.test(gemText) || incomingLevel) &&
      (!GEM_FACT_ONLY.test(gemText) || incomingLevel || GEM_LEVEL_COMMAND.test(gemText) || GEM_POSITIVE.test(gemText));
    // "Rage III" also mentions "Rage". Consume each arrow before checking prose levels,
    // so a line placing two different gems at two different levels checks both.
    const targets=found.filter(name=>!found.some(other=>other!==name && mentions(other,name)));
    const arrows=[];
    const gearSets=requestedSets.length?requestedSets:[activeSet];
    const addGem=(name,level)=>({kind:'gem_level',name,level,...(requestedSets.length?{requestedSets}:{})});
    let relativeAction=null;
    if (checkGemLevel && relative) {
      const name=relativeGemName(relative);
      const equipped=gems.filter(row=>row.group && key(named(row.gem))===key(name) &&
        (requestedSets.length?requestedSets:[1,2,3]).some(set=>
          [row.group,row.gem,...array(row.trigger)].every(entry=>entry?.enabled!==false && entry?.weaponSetActive!==false &&
            (!Array.isArray(entry?.weaponSets) || entry.weaponSets.map(Number).includes(set)) &&
            (![1,2,3].includes(Number(entry?.weaponSet)) || Number(entry.weaponSet)===set)) &&
          (coachWeaponSet(String(row.group.slot || '').trim()) ?? set)===set));
      const levels=[...new Set(equipped.map(row=>row.gem.level))];
      const target=levels.length===1 && safeInt(levels[0],1,40) ? levels[0]+relativeGemIncrement(relative) : null;
      if (safeInt(target,1,40)) relativeAction=addGem(named(equipped[0].gem),target);
      else needsReview.push('gem');
      if (relativeAction) actions.push(relativeAction);
    }
    let ordinary=relative ? '' : gemText;
    for(const name of checkGemLevel&&!relative?targets:[]) {
      const pattern=new RegExp('(?:^|[^\\p{L}\\p{N}])'+patternForName(name)+GEM_ARROW,'giu');
      ordinary=ordinary.replace(pattern,(match,from,to)=>{
        if (safeInt(Number(to),1,40) && (from===undefined || safeInt(Number(from),1,40) && Number(to)>Number(from)))
          arrows.push(addGem(name,Number(to)));
        return ' ';
      });
    }
    actions.push(...arrows);
    const levels=[...new Set([...ordinary.matchAll(GEM_LEVEL)].map(m=>Number(m[1])))];
    const catalogLevel=GEM_LEVEL_ITEM.exec(ordinary);
    const listPrefix=list || bullet ? ITEM_LEVEL_PREFIX.exec(ordinary) : null;
    const listTarget=listPrefix ? Number(listPrefix[1] || listPrefix[2]) : 0;
    const parentheticalAdvice=GEM_LEVEL_PAREN.test(ordinary) && (bullet || GEM_EQUIP_VERB.test(ordinary) || GEM_LEVEL_COMMAND.test(ordinary));
    const remaining=targets.filter(name=>mentions(ordinary,name));
    const directsGemToLevel=remaining.length>0 && /\b(?:take|push|get)\s+.{1,140}?\bto\s+(?:level\s+)?\d{1,2}\b/i.test(ordinary);
    const gemFiller='(?:\\s+(?:gem|skill|support|curse)){0,2}';
    const nameStart='(?:^|[^\\p{L}\\p{N}])', nameEnd='(?![\\p{L}\\p{N}])';
    const prefixedByName=new Map(), prefixOwner=new Map();
    // Take ownership of the actual number token, not its value: two gems can
    // each target 18 in the same clause. Only the adjacent gem owns a prefix.
    for (const name of checkGemLevel?remaining:[]) {
      const prefix=new RegExp('\\blevel\\s+'+LEVEL_NUMBER+'\\s+["\\x27“‘]?'+patternForName(name)+nameEnd,'dgiu');
      const matches=[...ordinary.matchAll(prefix)];
      prefixedByName.set(name,matches);
      for (const match of matches) prefixOwner.set(match.indices[1][0],name);
    }
    const ownsLevel=(name,match,base=0)=>{
      const offset=match.indices?.[1]?.[0];
      return offset===undefined || !prefixOwner.has(base+offset) || prefixOwner.get(base+offset)===name;
    };
    const coordinated=checkGemLevel?coordinatedGemLevels(ordinary,remaining).map(({name,level})=>addGem(name,level)):[];
    const namesWithLevel=(checkGemLevel?remaining:[]).flatMap(name=>{
      const label=patternForName(name);
      const oldGem=new RegExp(nameStart+'(?:(?:gem\\s+)?level\\s+\\d{1,2}\\s+)?'+label+nameEnd+gemFiller,'giu');
      // In "replace your level 9 X with a level 18 one" the first label
      // identifies the gem, but only the level on the replacement is tested.
      const replacementTail=new RegExp('^\\s+(?:with|for|to|into)\\s+(?:(?:an?|the|another|its)\\s+)?(?:gem\\s+)?level\\s+'+
        LEVEL_NUMBER+'(?=\\s*(?:[.!?,;)]|$|(?:one|version|copy|gem|on|for|in|with)\\b))','diu');
      for (const match of ordinary.matchAll(oldGem)) {
        const before=ordinary.slice(Math.max(0,match.index-120),match.index+1);
        const after=match.index+match[0].length;
        const replacement=replacementTail.exec(ordinary.slice(after));
        if (replacement && ownsLevel(name,replacement,after) && GEM_CHANGE_FRONT.test(before+' ') && safeInt(Number(replacement[1]),1,40))
          return [addGem(name,Number(replacement[1]))];
      }
      const anchored=new RegExp(nameStart+label+nameEnd+gemFiller+'\\s+(?:at|to|up\\s+to)\\s+(?:gem\\s+)?level\\s+'+LEVEL_NUMBER,'dgiu');
      const direct=new RegExp('^\\s*(?:[-+•]\\s*)?(?:'+label+nameEnd+gemFiller+'\\s+(?:at|to|up\\s+to)\\s+level\\s+'+LEVEL_NUMBER+')\\s*[.!?]?\\s*$','diu');
      // Levels attach directly to the named gem. Openings such as "your
      // build can support" need no verb whitelist when this shape is present.
      const markedSuffix=new RegExp(nameStart+label+nameEnd+gemFiller+
        '(?:\\s+|\\s*[:–—,\\-]\\s*)level\\s+'+LEVEL_NUMBER,'dgiu');
      const qualityPrefix=new RegExp('(?:^|[^\\p{L}\\p{N}/])(\\d{1,2})\\s*/\\s*(?:100|\\d{1,2})(?:%|q\\b|(?![\\p{L}\\p{N}]))\\s+["\\x27“‘]?'+label+nameEnd,'giu');
      const attached=[...ordinary.matchAll(anchored),...prefixedByName.get(name),...ordinary.matchAll(markedSuffix),
        ...ordinary.matchAll(qualityPrefix),...[direct.exec(ordinary)].filter(Boolean)];
      const pattern=new RegExp('(?:^|[^\\p{L}\\p{N}])'+patternForName(name)+gemFiller+
        (list?'\\s*(?:[:–—-]\\s*)?(?:\\bto\\s+)?':'\\s*(?:\\(\\s*)?\\bto\\s+')+
        '(?:level\\s+)?'+LEVEL_NUMBER,'dgiu');
      const matches=[...attached,...ordinary.matchAll(pattern)];
      const feasibility=new RegExp('(?:^|[^\\p{L}\\p{N}])'+patternForName(name)+gemFiller+'\\s+'+LEVEL_FEASIBILITY,'dgiu');
      matches.push(...ordinary.matchAll(feasibility));
      if (GEM_AFFORDS_LEVEL.test(ordinary)) {
        const affordability=new RegExp('\\bafford\\s+(?:gem\\s+)?(?:level\\s+)?'+LEVEL_NUMBER+
          '\\s+(?:on|for)\\s+["\\x27“‘]?'+label+nameEnd,'dgiu');
        matches.push(...ordinary.matchAll(affordability));
      }
      if (GEM_LEVEL_COMMAND.test(ordinary) || /\blevel\s+[^.!?]{1,140}\s+up\s+to\s+\d/i.test(ordinary)) {
        const raised=new RegExp(nameStart+label+nameEnd+gemFiller+'\\s+up\\s+to\\s+(?:level\\s+)?'+LEVEL_NUMBER,'dgiu');
        matches.push(...ordinary.matchAll(raised));
      }
      if (safeInt(listTarget,1,40)) {
        const afterLevel=ordinary.slice(listPrefix[0].length).trimStart();
        if (new RegExp('^["\u0027“‘]?'+patternForName(name)+'(?![\\p{L}\\p{N}])','iu').test(afterLevel))
          matches.push([afterLevel,listTarget]);
      }
      if (GEM_EQUIP_VERB.test(ordinary)) {
        const suffix=new RegExp('(?:^|[^\\p{L}\\p{N}])'+patternForName(name)+gemFiller+
          '\\s+(?:(?:at|to|up\\s+to)\\s+(?:gem\\s+)?(?:level\\s+)?|level\\s+)'+LEVEL_NUMBER,'dgiu');
        matches.push(...ordinary.matchAll(suffix));
      }
      {
        const shorthand=new RegExp('(?:^|[^\\p{L}\\p{N}])'+patternForName(name)+GEM_TRAILING_PAIR,'giu');
        matches.push(...ordinary.matchAll(shorthand));
      }
      if (GEM_LEVEL_PAREN.test(ordinary)) {
        const parens=new RegExp(nameStart+label+nameEnd+gemFiller+'\\s*'+GEM_PAREN_TARGET,'giu');
        matches.push(...ordinary.matchAll(parens));
      }
      if (supportsBareGemTarget(ordinary)) {
        const bare=new RegExp(nameStart+label+nameEnd+gemFiller+'\\s+'+BARE_GEM_TARGET.source,'dgiu');
        matches.push(...ordinary.matchAll(bare));
      }
      return matches.filter(m=>ownsLevel(name,m) && safeInt(Number(m[1]),1,40))
        .map(m=>addGem(name,Number(m[1])));
    });
    // Missing gem evidence is not a reason to skip affirmative advice. Only
    // infer an unknown gem from an attached target level and a plausible name,
    // not general prose such as "your character should be level 78".
    const assertion=LEVEL_ASSERTION.exec(ordinary);
    let missingGem=null;
    if (checkGemLevel && !remaining.length && !arrows.length) {
      const cleanCandidate=text=>text?.trim().replace(/\s+(?:gem|curse|support|skill)$/i,'').replace(/^["'“‘]|["'”’]$/g,'');
      const verb=GEM_EQUIP_VERB.exec(ordinary);
      const target=verb && UNKNOWN_GEM_LEVEL_TARGET.exec(ordinary.slice(verb.index+verb[0].length).replace(/^(?:your|the|a|an)\s+/i,''));
      const candidate=assertion
        ? [cleanCandidate(UNKNOWN_LEVEL_PREFIX.exec(ordinary.slice(0,assertion.index))?.[1]),Number(assertion[1])]
        : target ? [cleanCandidate(target[1]),Number(target[2])] : [];
      if (candidate[0] && GEM_LABEL.test(candidate[0]) && !/^(?:(?:the|your|our|my)\s+)?(?:you|i|we|they|it|character|player|witch|huntress|warrior|mercenary|ranger|monk|druid|class|build|boss)\b/i.test(candidate[0]) &&
          safeInt(candidate[1],1,40)) missingGem=addGem(...candidate);
    }
    const ordinaryAdvice=checkGemLevel && (coordinated.length>0 || namesWithLevel.length>0 || Boolean(missingGem) || safeInt(Number(assertion?.[1]),1,40) && /\b(?:gems?|curses?|support\s+gems?)\b/i.test(ordinary.slice(0,assertion.index)) || Boolean(catalogLevel) || parentheticalAdvice && remaining.length>0 || levels.length>0 && (GEM_LEVEL_COMMAND.test(ordinary) ||
        directsGemToLevel || /\bincrease\b/i.test(ordinary) && (remaining.length>0 || /\blevel\b/i.test(ordinary))) ||
      /\bmax(?: out)?\b/i.test(ordinary) && /\bgem\b/i.test(ordinary) ||
      remaining.length>0 && /\b(?:use|run|equip)\b[^\n]{0,60}\blevel\s+\d{1,2}\b/i.test(ordinary));
    const isGem=arrows.length>0 || ordinaryAdvice || checkGemLevel && Boolean(relative);
    if (ordinaryAdvice) {
      const targetLevel=catalogLevel ? Number(catalogLevel[1]) : levels.length===1 ? levels[0] : 0;
      if (missingGem) actions.push(missingGem);
      else if (coordinated.length || namesWithLevel.length) actions.push(...coordinated,...namesWithLevel);
      else if (remaining.length===1 && safeInt(targetLevel,1,40)) actions.push(addGem(remaining[0],targetLevel));
      else needsReview.push('gem');
    }
    if (!isGem && safe.includes('→')) {
      const swap=passiveArrow(safe,names(),passiveSection);
      if (swap) {
        const required=[...swap.remove.map(node=>['passive_remove',node]),...swap.add.map(node=>['passive_add',node])];
        checkPassivePlan(required,requestedSets);
        if (!swap.remove.length || !swap.add.length) unverifiedPassives=true;
        continue;
      }
    }
    const futurePassive=FUTURE_PASSIVE_OPTION.exec(safe)?.[1];
    if (futurePassive && (PASSIVE_LABEL.test(futurePassive) || namesPassive(futurePassive,names()))) continue;
    // A passive replacement is two changes, with different directions.
    // Check its objects before the equipment parser interprets "swap".
    if (PASSIVE_TRANSFER.test(safe) || /\b(?:replace|swap|switch|change)\b/i.test(safe)) {
      const swap=passiveSwap(safe,names());
      if (swap) {
        for (const set of requestedSets) structuralSets.add(set);
        if (!swap.remove.length || !swap.add.length ||
            swap.remove.some(node=>!measuredPassive('passive_remove',node)) ||
            swap.add.some(node=>!measuredPassive('passive_add',node))) unverifiedPassives=true;
        continue;
      }
    }
    // A loadout switch names no replacement item. Also mask the shorter "weapon set"
    // reference: the instruction splitter may already have separated the trailing "swap".
    let gearText=safe.replace(/\bweapon[\s-]+(?:sets?(?:[\s-]+swaps?)?|swaps?\b(?!\s+[12]\b))\b/gi,'loadout');
    const movedSkill=SKILL_LOADOUT.exec(safe)?.[1]?.replace(/^(?:your|the)\s+|[.!?]+$/gi,'');
    if (movedSkill && (knownGemKeys.has(key(movedSkill)) || gemNames.some(name=>key(name)===key(movedSkill))) ||
        isAffixPreference(gearText) || usesOwnedGear(gearText.replace(ADVISORY_PREFIX,''),gear,gearSets)) gearText='';
    else if (GEAR_CLASS.test(gearText)) {
      gearGemNames ||= gearSkillNames(gemNames,itemNames);
      gearText=maskGearSkillNames(gearText,gearGemNames).replace(GEAR_STAT_PHRASE,match=>' '.repeat(match.length));
    }
    const labelledArrow=!isGem && gearText.includes('→') ? GEAR_ARROW_LABEL.exec(gearText) : null;
    const labelSlots=labelledArrow ? namedSlots(labelledArrow[1].trim(),gearSets) : [];
    const arrow=!isGem && gearText.includes('→')
      ? GEAR_ARROW.exec(labelSlots.length?labelledArrow[2]:gearText.replace(/^\s*(?:[-+*•>]\s+)?/u,'')) : null;
    const setSlot=!isGem && GEAR_SET.exec(gearText);
    const comparison=!isGem && COMPARATIVE_GEAR.exec(gearText);
    const swapFrom=!isGem && GEAR_UPGRADE_FROM.exec(gearText);
    const proposedSlot=!isGem && (GEAR_SLOT_INTRO.exec(gearText) || GEAR_SLOT_RECOMMENDATION.exec(gearText) || GEAR_SLOT_PRIORITY.exec(gearText));
    const advisory=gearText.replace(ADVISORY_PREFIX,'');
    const contrast=!isGem && (GEAR_CONTRAST.exec(advisory) || GEAR_CHOICE_CONTRAST.exec(advisory));
    const placement=!isGem && GEAR_PLACEMENT.exec(contrast ? 'Equip '+contrast[1] : advisory);
    const placedSlots=placement?namedSlots(placement[2].trim(),gearSets):[];
    const rejected=contrast?gearItemText(contrast[2]):'';
    const rejectedSlots=rejected?wornSlotsByName(rejected,gear,gearSets).map(([slot])=>slot):[];
    const forward=swapFrom || proposedSlot || arrow;
    const pair=comparison?[comparison[2],comparison[1]]:
      forward?[forward[1],forward[2]]:
      contrast?[rejected,placedSlots.length?placement[1]:contrast[1]]:
      placedSlots.length?[placement[2],placement[1]]:null;
    let explicitReplacement=false;
    if (pair) {
      const old=gearItemText(pair[0]);
      const next=gearItemText(pair[1]);
      const outgoing=wornSlotsByName(old,gear,gearSets);
      const slotName=gearItemText(old.replace(ITEM_DESCRIPTOR,''));
      const fallbackSlot=placedSlots.length===1?placedSlots[0]:slotName;
      if (arrow && labelSlots.length &&
          (labelSlots.length!==1 || !outgoing.some(([slot])=>slot===labelSlots[0]))) {
        // A slot-labelled arrow with a mismatched outgoing item is still a
        // replacement, but it cannot use proof for either conflicting slot.
        for (const slot of labelSlots) {
          unresolvedSlots.add(slot);gearProofConflictSlots.add(slot);
          if (gear[slot]) displacedSlots.add(slot);
        }
      } else if (contrast && placedSlots.length && rejectedSlots.some(slot=>!placedSlots.includes(slot))) {
        // Two different outgoing slots cannot be proved by a single replacement.
        for (const slot of [...placedSlots,...rejectedSlots]) {
          unresolvedSlots.add(slot);gearProofConflictSlots.add(slot);
        }
        needsReview.push('gear');
      } else if (next && key(old)!==key(next) && !/^(?:none|same|keep|unchanged|\d)\b/i.test(next) &&
          !/^(?:this|it|that|nothing|the same)$/i.test(next) && !/^(?:(?:your|the)\s+)?(?:same|current|existing)\b/i.test(next) &&
          (outgoing.length || !arrow && namedSlots(fallbackSlot,gearSets).length)) {
        for (const set of requestedSets) structuralSets.add(set);
        if (outgoing.length>1 && !labelSlots.length) {
          // A name shared by two equipped items cannot identify a measured slot.
          needsReview.push('gear');
          for (const [slot] of outgoing) {unresolvedSlots.add(slot);gearProofConflictSlots.add(slot);}
        } else {
          const slot=labelSlots[0] || outgoing[0]?.[0] || fallbackSlot;
          const bound=coachWeaponSet(slot);
          if (bound) structuralSets.add(bound);
          gearText='Replace '+slot+' with '+next;
          explicitReplacement=true;
        }
      }
    } else if (setSlot && namedSlots(setSlot[1].trim(),gearSets).length) {
      gearText='Replace '+setSlot[1]+' with '+setSlot[2];
      explicitReplacement=true;
    }
    const wear=GEAR_WEAR.exec(gearText.replace(ADVISORY_PREFIX,''));
    if (!isGem && wear && GEAR_CLASS.test(wear[1]) &&
        !/^(?:(?:the|your)\s+)?(?:same|current|existing|old)\b/i.test(wear[1]))
      gearText='Equip '+wear[1];
    if (isGem) for (const name of targets) gearText=gearText.replace(new RegExp(
      '(^|[^\\p{L}\\p{N}])'+patternForName(name)+'(?![\\p{L}\\p{N}])','giu'),'$1gem');
    const proposedGear=positiveGear(gearText);
    const retention=proposedGear.replace(ADVISORY_PREFIX,'').match(/^\s*(?:[-+\u2022>]\s*)?(?:please\s+)?(?:use\s+(?:the\s+same|your\s+current)|keep(?:\s+using)?\s+(?:the\s+same|your(?:\s+current)?|the(?:\s+current)?)|stick\s+with\s+(?:the(?:\s+same)?|your(?:\s+current)?)|stay\s+(?:with|on)\s+(?:the(?:\s+same)?|your(?:\s+current)?))\s+([^.!?;,]{1,80}?)(?=\s*(?:[.!?;,]|$|\b(?:because|until|while|for\s+now)\b))/i);
    const keepsEquipped=retention && (GEAR_CLASS.test(retention[1]) || wornSlotsByName(retention[1],gear,gearSets).length) &&
      !/\b(?:swap|replace|switch|change|upgrade|equip|buy|new|another)\b/i.test(retention[1]);
    const gearUpgrade=!isGem && /\b(?:upgrade|change)\s+[^,;]{1,130}/i.test(proposedGear);
    const gearGet=/\bget\s+(?:(?:a|an|the)\s+)?(?:new|better|stronger|replacement)\s+/i.test(proposedGear);
    const recommendGear=/\b(?:recommend|suggest|equip|go(?:ing)?\s+with|opt(?:ing)?\s+for|choos(?:e|ing)|pick(?:ing)?|tak(?:e|ing)|grab(?:bing)?)\s+([^,;]{1,140}?)\s+as\s+(?:(?:a|an|the|your|my|our)\s+)*(?:(?:new|next|better|replacement)\s+)?([^,;]+)$/i.exec(proposedGear);
    const namedSwitch=/\b(?:(?:switch|swap|change)(?:\s+over)?\s+to|go(?:ing)?\s+with|opt(?:ing)?\s+for|choos(?:e|ing)|pick(?:ing)?|tak(?:e|ing)|grab(?:bing)?)\s+(.+)$/i.exec(proposedGear);
    const directGear=!isGem && !targets.length ? namedGearAdvice(proposedGear,gearSets) : null;
    const itemSide=(recommendGear?.[1] || directGear?.name || namedSwitch?.[1] ||
      /\b(?:replace|swap|switch|upgrade|change)\b[^,;]{1,130}?\b(?:with|for|to)\b\s+(.+)$/i.exec(proposedGear)?.[1] ||
      /\b(?:equip|use|buy|put\s+on|swap\s+in)\b\s+(.+)$/i.exec(proposedGear)?.[1] ||
      (gearGet ? /\bget\s+(.+)$/i.exec(proposedGear)?.[1] : '') || '').trim();
    const itemTitle=/^["'“‘]*\p{Lu}[\p{L}\d'’-]*(?:\s+(?:of|the|for|and|\p{Lu}[\p{L}\d'’-]*)){0,7}["'”’]*[.!?]?$/u;
    const bareReplacement=!isGem && targets.length===0 && Boolean(namedSwitch) &&
      itemTitle.test(itemSide.replace(/^(?:the|a|an|your)\s+/i,'')) &&
      !(/^\s*(?:[-+*>\u2022]\s*)?(?:please\s+)?tak(?:e|ing)\s+/i.test(proposedGear.replace(ADVISORY_PREFIX,'')) &&
        namesPassive(itemSide,names()));
    const proposesItem=(name,object=itemSide)=>{
      const target=new RegExp('^["\\x27“‘]*'+patternForName(name)+
        '["’”\\x27)]*(?:\\s*$|\\s*[.!?;]|\\s*,(?!\\s*(?:or|and)\\b)|\\s+(?:in|into|on|onto|as|at|because|to|for|from)\\b)','i');
      return target.test(object) || target.test(object.replace(/^(?:the|a|an|your)\s+/i,''));
    };
    const markUnresolvedGear=(slot,proposedItem)=>{
      unresolvedSlots.add(slot);
      // A conflicting item/slot claim is different from a separate prose-only
      // replacement. A measured ring says nothing about an unnamed new spear.
      if (tableGear || comparison || explicitReplacement || recommendGear || wear && /^\s*(?:wear(?:ing)?|craft|grab|slot(?:ting)?\s+in|pick(?:ing)?\s+up)\b/i.test(wear[0]) ||
          existing.some(row=>row.kind==='gear_swap' &&
            (row.slot===slot || row.itemName && proposesItem(row.itemName,proposedItem)))) gearProofConflictSlots.add(slot);
    };
    const gearLower=proposedGear.toLowerCase();
    if (!keepsEquipped && (gearUpgrade || gearGet || recommendGear || directGear || bareReplacement ||
        GEAR_REMOVAL.test(gearText) || /\b(?:replace|swap|switch|equip|buy|put on|use)\b|\binstead of\b/i.test(gearText))) {
      // Mask item names only when looking for slot words. "Saffell's Shield"
      // is a named item here, but "in Ring 2" still declares an exact slot.
      const slotText=itemNames.reduce((text,label)=>label.length>3 && !normalizeSlot(label)
        ? text.replace(new RegExp(patternForName(label),'gi'),' ') : text,proposedGear);
      const outgoing=/\b(?:replace|swap|switch|change|upgrade)\s+(?:out\s+|from\s+)?(.+?)\s+(?:with|for|to|into)\s+/i.exec(slotText)?.[1];
      const outgoingSlots=outgoing?[...outgoing.matchAll(NAMED_SLOT)].map(match=>match[0]):[];
      const slotMentions=outgoingSlots.length?outgoingSlots:[...slotText.matchAll(NAMED_SLOT)].map(match=>match[0]);
      const explicitSlotNames=slotMentions.filter(label=>!/^(?:weapon [12])$/.test(normalizeSlot(label,1)) ||
        /^(?:weapons?\s*(?:[12]|swap\s+[12])|(?:first|second|1st|2nd)\s+weapon|(?:main|off)[- ]?hand)\b/i.test(label));
      const explicit=directGear?.slots || [...new Set((explicitSlotNames.length?explicitSlotNames:slotMentions)
        .flatMap(label=>namedSlots(label,gearSets)))];
      const candidates=Object.entries(gear).map(([label,item])=>[normalizeSlot(label),named(item)])
        .filter(([slot,label])=>slot && (explicit.length ? explicit.includes(slot) :
          label && gearLower.includes(label.toLowerCase())));
      const rejectsMeasuredItem=proposedGear!==gearText && existing.some(row=>row.kind==='gear_swap' &&
        row.itemName && mentions(gearText,row.itemName) && !proposesItem(row.itemName));
      const gearBuy=!isGem && /\bbuy\b/i.test(proposedGear) &&
        (GEAR_CLASS.test(itemSide) || existing.some(row=>row.kind==='gear_swap' && row.itemName && proposesItem(row.itemName)));
      const gearHint=explicit.length || candidates.length || rejectsMeasuredItem || !isGem && /\bequip\b/i.test(gearText) ||
        gearBuy || bareReplacement || GEAR_CLASS.test(proposedGear);
      const useOnly=/\buse\b/i.test(gearText) && !/\b(?:replace|swap|switch|drop|remove|take off|equip|put on)\b|\binstead of\b/i.test(gearText);
      if (gearHint && (!useOnly || explicit.length || candidates.length || rejectsMeasuredItem || GEAR_CLASS.test(itemSide))) {
        for (const set of requestedSets) structuralSets.add(set);
        const relevant=existing.filter(row=>row.kind==='gear_swap' && (!explicit.length || explicit.includes(row.slot)) &&
          (row.remove && candidates.some(([slot])=>row.slot===slot) || row.itemName && proposesItem(row.itemName)));
        // A second object can inherit the equipment verb. The first item's name and
        // slot prove nothing about that object. Mask whole names so one containing 'and' stays intact.
        if (itemSide) {
          const masked=itemNames.reduce((value,label)=>value.replace(new RegExp(
            '(^|[^\\p{L}\\p{N}])('+patternForName(label)+')(?![\\p{L}\\p{N}])','giu'),
            (_,start,name)=>start+name.replace(/[\s,&+]/g,'_')),itemSide);
          const joins=[...masked.matchAll(/\s+(?:and|or|plus|as well as|&)\s+|,\s*(?=(?:a|an|another|(?:the\s+)?(?:new|better|stronger))\s)/gi)];
          for (const [i,link] of joins.entries()) {
            const start=link.index+link[0].length, stop=joins[i+1]?.index ?? itemSide.length;
            const part=itemSide.slice(start,stop).trim();
            if (!part || /^(?:then|gain|gives?|has|have|so|because|with|for|keep|anoint|upgrade|raise|level|instead)\b/i.test(part)) continue;
            const slots=[...masked.slice(start,stop).matchAll(NAMED_SLOT)].flatMap(match=>namedSlots(match[0],gearSets));
            const measured=existing.filter(row=>row.kind==='gear_swap' && row.itemName && proposesItem(row.itemName,part));
            const looksNamed=/^["'“‘]*\p{Lu}[\p{L}\d'’-]*(?:\s+(?:of|the|for|and|\p{Lu}[\p{L}\d'’-]*)){0,7}["'”’]*[.!?]?$/u.test(part);
            if (!measured.length && !slots.length && !GEAR_CLASS.test(part) && !looksNamed &&
                !/^(?:an?|another|(?:the\s+)?(?:new|better|stronger))\b/i.test(part)) continue;
            if (slots.length) {
              for (const slot of slots) {
                const exact=measured.find(row=>row.slot===slot && !relevant.includes(row));
                if (!exact) markUnresolvedGear(slot,part);
                else relevant.push(exact);
              }
            } else if (measured.length!==1 || relevant.includes(measured[0])) needsReview.push('gear');
            else relevant.push(measured[0]);
          }
        }
        actions.push(...relevant);
        // A removal is inferred only when there is one positively identified equipped slot.
        if (!relevant.length && candidates.length===1 && explicit.length<=1 && GEAR_REMOVAL.test(safe) &&
            !/\b(?:replace|swap|switch|for|with|instead)\b/i.test(safe)) {
          const [[slot,fromName]]=candidates;
          actions.push({kind:'gear_swap',slot,fromName,itemName:'',remove:true});
        } else {
          // A known occupied slot can lose its existing bonuses without proving what the
          // proposed item adds. Do not invent a replacement or let those old bonuses fund a gem.
          const replacement=!isGem && (gearUpgrade || gearGet || recommendGear || directGear ||
            /\b(?:replace|swap|switch|equip|buy|put on)\b/i.test(proposedGear));
          const named=explicit.length ? explicit : candidates.length===1 && replacement ? [candidates[0][0]] : [];
          for (const slot of named) if (!relevant.some(row=>row.slot===slot)) {
            markUnresolvedGear(slot,itemSide);
            if (replacement && gear[slot]) displacedSlots.add(slot);
          }
          if (!named.length && !relevant.length) needsReview.push('gear');
        }
      }
    }
    if (/\b(?:reset|respec|refund|clear)\s+(?:(?:all|of|the|your|entire|whole)\s+)*(?:passive\s+(?:skill\s+)?(?:tree|points)|passives|tree)\b/i.test(safe)) unverifiedPassives=true;
    const command=PASSIVE_VERB.exec(safe);
    if (!command) continue;
    const verb=command[1].toLowerCase(), tail=command[2].trim();
    const allocatesPoints=/^(?:spend|put|invest|use)\b/.test(verb);
    const dedicated=allocatesPoints || /^(?:unallocate|deallocate|refund|unspec|respec|allocate|spec |path )/.test(verb);
    if (/^(?:take\s+(?:off|a look|note|advantage|care|\d|less|more|damage|time)|(?:allocate|add)\s+(?:(?:your|the|more|some|all|any|\d+)\s+)*(?:spirit|budget|currency|divines?|exalt\w*))\b/i.test(verb+' '+tail)) continue;
    if (/^path /.test(verb) && !/^(?:[-–—\d. )]*\s*)?path\b/i.test(safe.replace(ADVISORY_PREFIX,''))) continue;
    const catalog=names();
    const mentioned=namesPassive(tail,catalog) || proposed.some(row=>row.nodeName && mentions(tail,row.nodeName));
    const explicit=passiveSection || PASSIVE_LABEL.test(tail) || /\btree\b/i.test(tail);
    if (!dedicated && (!explicit && !mentioned || targets.length && !mentioned)) continue;
    for (const set of requestedSets) structuralSets.add(set);
    const kind=REMOVE_PASSIVE.test(verb)?'passive_remove':'passive_add';
    // Require every named direction in the sentence. An unmatched or ambiguous list entry cannot borrow another node's proof.
    const {masked,labels}=shieldPassiveNames(tail,catalog);
    const targetsInPlan=passiveTargets(masked,labels);
    if (!proposed.length) {
      if (passiveSection || allocatesPoints ||
          kind==='passive_remove' && targetsInPlan.some(node=>allocatedNames.has(key(node))) ||
          /^(?:refund|deallocate|unspec|(?:re)?spec\s+(?:out|from)|(?:pull|take)\s+(?:points?\s+)?out|cut|ditch|anoint)/.test(verb)) unverifiedPassives=true;
      else needsReview.push('passive');
    }
    else if (!targetsInPlan.length || targetsInPlan.some(node=>!measuredPassive(kind,node))) {
      unverifiedPassives=true;
    }
  }
  return {actions,needsReview,unresolvedSlots,gearProofConflictSlots,displacedSlots,structuralSets,unverifiedPassives,inspectionIncomplete,gemSetEdits};
}

function gemRequirementPassiveKind(node) {
  const rawId=node?.id ?? node?.nodeId ?? (typeof node==='number' || typeof node==='string' && /^\d+$/.test(node)?node:null);
  if (rawId!==null) return String(rawId)==='53108'?'adaptive':String(rawId)==='3084'?'reduced':'';
  const name=key(named(node));
  return name==='adaptivecapability'?'adaptive':name==='reducedattributerequirements'?'reduced':'';
}

// Use only allocated state, never search results or advice text. A numeric
// reduction needs known wording in addition to the passive's identity.
function gemRequirementPassives(build,set,removed=new Set(),added=[]) {
  const active=activePassiveFilter({...build,measuredWeaponSet:set});
  let adaptive=false;
  const reductions=new Set();
  const rows=[build,build?.passives].flatMap(source=>
    [...array(source?.allocatedPassives),...array(source?.passiveNodes)].slice(0,1500)).concat(added)
    .map(node=>({node,kind:gemRequirementPassiveKind(node)})).filter(row=>row.kind);
  const detailed=new Set(rows.filter(row=>object(row.node)).map(row=>row.kind));
  for (const {node,kind} of rows) {
    // A bare ID must not override the set restrictions on a detailed row.
    if (removed.has(kind) || !object(node) && detailed.has(kind) || !active(node) ||
        Array.isArray(node?.weaponSets) && !node.weaponSets.length) continue;
    if (kind==='adaptive') adaptive=true;
    else for (const word of array(node?.stats).slice(0,30)) {
      const value=Number(/^\s*(?:(?:equipped\s+)?(?:skill\s+)?gems?\s+have\s+)?(\d{1,3})%\s+reduced\s+attribute\s+requirements\s*$/i.exec(word)?.[1]);
      if (safeInt(value,1,100)) reductions.add(value);
    }
  }
  // Conflicting wording does not authorize a more generous requirement.
  return {adaptive,reduced:reductions.size===1?[...reductions][0]:0};
}

// A fixed unique modifier can change a gem requirement even when the
// proposed item has no receipt. Its net effect still requires measurement.
let requirementUniques;
function addRequirementCandidates(candidates,worn,answer) {
  if (!/\b(?:equip|wear|swap|replace|switch|put on)\b/i.test(answer)) return;
  requirementUniques ??= require('../overlay/coach/catalog-1_0.json').uniques
    .filter(row=>/skill gems.*attribute requirements/i.test(row[4]))
    .map(([itemName,,slot])=>structured({kind:'gear_swap',slot,itemName})).filter(Boolean);
  const text=String(answer).toLowerCase();
  for (const action of requirementUniques) {
    if (!text.includes(action.itemName.toLowerCase()) || key(named(worn[action.slot]))===key(action.itemName)) continue;
    if (!candidates.has(signature(action))) candidates.set(signature(action),{...action});
  }
}

// Item-local requirements ("Has no Attribute Requirements") do not apply to gems.
// Count each physical roll once, even when a receipt also carries its raw item text.
function equippedGemRules(worn,set,removed,changes,measurement) {
  let reduced=0, waived=false;
  const clean=row=>{
    if (row?.enabled===false || row?.active===false) return '';
    const line=typeof row==='string'?row:row?.text || row?.description;
    return one(line,240).replace(/^(?:\{(?!disabled)[^{}]+\}\s*)+/i,'');
  };
  const applies=/^(?:equipment\s+and\s+|equipped\s+)?(?:skill\s+)?gems?\s+have\s+(?:no|(\d+(?:\.\d+)?)%\s+(reduced|increased))\s+attribute requirements?\b/i;
  const rollsOf=item=>{
    if (!item) return [];
    const lines=coachItemModLines(item,clean,40,{includeEnchants:true});
    const raw=item.raw ?? item.rawText ?? item.itemText;
    const extra=[item.explicit,item.implicit,raw].flatMap(value=>typeof value==='string'
      ? value.slice(0,16000).split(/\r?\n/) : array(value).slice(0,40)).map(clean);
    const rolls=lines.map(line=>applies.exec(line)).filter(Boolean);
    const listed=new Set(rolls.map(match=>match[0].toLowerCase()));
    for (const line of extra) {
      const match=applies.exec(line);
      if (match && !listed.has(match[0].toLowerCase())) {
        rolls.push(match);
        listed.add(match[0].toLowerCase());
      }
    }
    return rolls;
  };
  const apply=rolls=>{
    for (const [,percent,way] of rolls) {
      if (!percent) waived=true;
      else reduced+=(/^reduced$/i.test(way)?1:-1)*Number(percent);
    }
  };
  for (const [slot,item] of Object.entries(worn)) {
    const bound=coachWeaponSet(slot);
    if (!item || removed.has(slot) || item.equipped===false || item.enabled===false || item.active===false ||
        (bound ? bound!==set : item.weaponSetActive===false)) continue;
    apply(rollsOf(item));
  }
  for (const row of changes) {
    const bound=coachWeaponSet(row.slot);
    if (row.kind!=='gear_swap' || row.remove || !appliesToSet(row,set) || bound && bound!==set) continue;
    // Only the verified receipt and the shipped unique catalog establish incoming rolls.
    const measured=measurement?.incoming.find(item=>item.slot===row.slot);
    let rolls=rollsOf(measured?.incoming);
    if (!rolls.length) {
      const unique=array(require('../overlay/coach/catalog-1_0.json').uniques).find(([name,base,type])=>
        key(type)===key(row.slot) && [key(name),key(name+' '+base)].includes(key(row.itemName)));
      if (unique) rolls=rollsOf({mods:unique[4]});
    }
    apply(rolls);
  }
  return {reduced,waived};
}

function requirementFor(action, gems) {
  const available=gems.filter(row=>key(named(row.gem))===key(action.name) &&
    (action.groupIndex==null || row.index==null || action.groupIndex===row.index));
  const found = [];
  for (const {gem} of available) {
    for (const row of [...array(gem.requirementsByLevel),...(gem.level===action.level?[gem]:[])].slice(0,42)) {
      if (row?.level!==action.level) continue;
      const requirements=Object.fromEntries(ATTR.flatMap(attr=>{
        const v=row['req'+attr[0].toUpperCase()+attr.slice(1)];
        return safeInt(v,0,10000)?[[attr,v]]:[];
      }));
      if (safeInt(row.reqLevel,1,1000)) requirements.characterLevel=row.reqLevel;
      if (Object.keys(requirements).length) found.push(requirements);
    }
  }
  const reportedLevel=new Set(found.map(row=>row.characterLevel).filter(v=>v!==undefined));
  const requirements={characterLevel:reportedLevel.size===1?[...reportedLevel][0]:null,complete:reportedLevel.size<=1};
  for (const attr of ATTR) {
    const values=new Set(found.map(row=>row[attr]).filter(v=>v!==undefined));
    if (values.size!==1) requirements.complete=false;
    else [requirements[attr]]=values;
  }
  return requirements;
}

// Aggregate views (mods and alias fields) can repeat the same physical rolls.
// Implicit and explicit pools are distinct; count each even when their text is identical.
function coachItemModLines(item,clean=v=>one(v,160),limit=40,{includeEnchants=false}={}) {
  const labels=new Map();
  const counts=field=>{
    const count=new Map();
    for (const raw of array(item?.[field]).slice(0,limit)) {
      const label=clean(raw);
      if (!label) continue;
      const id=label.replace(/\s*\((?:implicit|explicit|crafted|fractured|desecrated|sanctified|bloodmarked|mutated|cultivated)\)$/i,'').toLowerCase();
      if (!labels.has(id)) labels.set(id,label.replace(/\s*\((?:implicit|explicit|crafted|fractured|desecrated|sanctified|bloodmarked|mutated|cultivated)\)$/i,''));
      count.set(id,(count.get(id)||0)+1);
    }
    return count;
  };
  const [implicit,implicitAlias,explicit,explicitAlias,summary]=['implicitMods','implicits','explicitMods','explicits','mods'].map(counts);
  // Attribute checks handle socket and enchant pools separately. A saved
  // comparison needs these lines even if there is no aggregate mods field.
  const enchants=includeEnchants ? ['enchantMods','enchants'].map(counts) : [];
  const tagged=['craftedMods','fracturedMods','desecratedMods','sanctifiedMods','bloodmarkedMods','mutatedMods'].map(counts);
  const hasExplicit=['explicitMods','explicits','mods'].some(field=>Array.isArray(item?.[field]));
  return [...labels].flatMap(([id,line])=>{
    const count=view=>view.get(id)||0;
    const i=Math.max(count(implicit),count(implicitAlias));
    const tags=tagged.map(count);
    return Array(Math.max(count(summary),...enchants.map(count),i+Math.max(count(explicit),count(explicitAlias)),
      hasExplicit?Math.max(...tags):i+tags.reduce((a,b)=>a+b,0))).fill(line);
  });
}
const modLines=coachItemModLines;

const runeOrEnchant = line=>/^\{(?:rune|enchant)[:}]|\s+\((?:rune|enchant)\)$/i.test(line);
function knownBonuses(item) {
  const flat={str:0,dex:0,int:0}, scaled=new Set();
  const normalized = values=>values.flatMap(row=>{
    if (row?.active===false || row?.enabled===false) return [];
    const text=typeof row==='string'?row:row?.description ?? row?.text;
    if (typeof text!=='string') return [];
    return text.slice(0,1200).split(/\r?\n/).map(line=>line.trim()).filter(line=>!/^\{disabled[:}]|^\[inactive\b/i.test(line))
      .map(line=>line.replace(/^(?:\{[^{}\r\n]+\}\s*)+/,'')
        .replace(/\s*\((?:implicit|explicit|crafted|fractured|desecrated|enchant|rune)\)$/i,'').toLowerCase());
  });
  const itemMods=modLines(item), socketCounts=new Map();
  // These fields can be copies of the same socket/enchant lines. A second identical
  // line in one source is a second bonus, but a second spelling of the source is not.
  for (const rows of [itemMods.filter(runeOrEnchant),...['runes','runeMods','enchantMods','enchants'].map(key=>array(item?.[key]).slice(0,24))]) {
    const counts=new Map();
    for (const mod of normalized(rows)) counts.set(mod,(counts.get(mod)||0)+1);
    for (const [mod,n] of counts) socketCounts.set(mod,Math.max(n,socketCounts.get(mod)||0));
  }
  for (const mod of [...normalized(itemMods.filter(line=>!runeOrEnchant(line))),
    ...[...socketCounts].flatMap(([mod,n])=>Array(n).fill(mod))]) {
    const percentage=/^\+?(\d{1,3})%\s+increased\s+(?:(?:all\s+)?attributes|strength|dexterity|intelligence)(?:\s+and\s+(?:strength|dexterity|intelligence))?$/i.exec(mod);
    if (percentage && Number(percentage[1])>0) {
      for (const attr of ATTR) if (/\battributes\b/.test(mod) || mod.includes(ATTR_LABEL[attr].toLowerCase())) scaled.add(attr);
      continue;
    }
    const m=/^([+-]\d{1,4}) to (all attributes|strength|dexterity|intelligence)(?: and (strength|dexterity|intelligence))?$/i.exec(mod);
    if (!m) continue;
    for (const attr of ATTR) if (m[2]==='all attributes'||[m[2],m[3]].includes(ATTR_LABEL[attr].toLowerCase())) flat[attr]+=Number(m[1]);
  }
  return {flat,scaled};
}

const inSet = (name,rows)=>rows.some(row=>key(named(row))===key(name));
const uniqueNames = rows=>new Map(array(rows).flatMap(row=>named(row)?[[key(named(row)),row]]:[]));
function perSkill(rows) {
  const out=new Map();
  for (const row of array(rows).slice(0,100)) {
    const name=named(row);
    const numeric=typeof row?.value==='number'?row.value:row?.dps;
    if (!name || typeof row?.enabled!=='boolean' || !finite(numeric) || numeric<0) return null;
    const id=key(name)+':'+(safeInt(row.socketGroupIndex,1,100)?row.socketGroupIndex:'');
    const metric=key(row.metric || row.metricLabel);
    if (out.has(id) || !metric) return null;
    out.set(id,{name,enabled:row.enabled,value:numeric,metric});
  }
  return out.size ? out : null;
}
function skillCoveredOnSet({gem,group,active,trigger},set) {
  if (!active || [gem,group,...array(trigger)].some(row=>row?.enabled===false || row?.weaponSetActive===false ||
      Array.isArray(row?.weaponSets) && !row.weaponSets.map(Number).includes(set) ||
      [1,2,3].includes(Number(row?.weaponSet)) && Number(row.weaponSet)!==set)) return false;
  const socketSet=coachWeaponSet(String(group?.slot || '').trim());
  return socketSet===null || socketSet===set;
}
function measures(row, changes, owner, currentAttrs, worn, gems, measurementKey, characterLevel, activeSet) {
  if (!owner || !verifiedReceipt(row,owner)) return null;
  const proof=row.data || row;
  if (proof.weaponSetApplied===false || proof.requestedWeaponSet!=null && proof.requestedWeaponSet!==proof.measuredWeaponSet ||
      proof.weaponSet!=null && proof.weaponSet!==proof.measuredWeaponSet ||
      proof.notApplied || proof.partiallyApplied || Number(proof.failedItemCount)>0 ||
      (typeof measurementKey==='string' && proof.measurementKey!==measurementKey) ||
      array(proof.unrecognizedMods).length || array(proof.unappliedReasons).length ||
      proof.source!=='pob2' || !['whole_item','passives','combined'].includes(proof.measurementType)) return null;
  // Several changes count as one plan because they are all in this one receipt, whatever their kinds are (checked below).
  if (changes.some(action=>action.kind==='gear_swap') && proof.measurementType==='passives') return null;
  if (changes.some(action=>action.kind.startsWith('passive_')) && proof.measurementType==='whole_item') return null;
  const measured=array(proof.changes).map(row=>structured(row,proof.measuredWeaponSet));
  if (measured.length!==changes.length || measured.some(row=>!row ||
      !appliesToSet(row,activeSet))) return null;
  const required=changes.map(signature).sort(), actual=measured.map(signature).sort();
  if (!actual.every((id,i)=>id===required[i])) return null;
  const withEs=value=>{
    const measured=stats(value);
    return !finite(measured.energyShield) && finite(measured.es) ? {...measured,energyShield:measured.es} : measured;
  };
  const before=withEs(proof.before), after=withEs(proof.after);
  const beforeSet=proof.before?.weaponSet ?? before.weaponSet, afterSet=proof.after?.weaponSet ?? after.weaponSet;
  if ((beforeSet!==undefined || afterSet!==undefined) &&
      (![1,2,3].includes(beforeSet) || beforeSet!==afterSet || proof.measuredWeaponSet!==beforeSet)) return null;
  if (ATTR.some(attr=>attribute(before,attr)===null || attribute(after,attr)===null ||
      currentAttrs[attr]!==null && attribute(before,attr)!==currentAttrs[attr])) return null;
  if (DEFENSES.some(field=>!finite(before[field])||!finite(after[field]))) return null;
  for (const change of changes.filter(row=>row.kind==='gear_swap')) {
    const wornName=named(worn[change.slot]);
    const source=measured.find(row=>row.kind==='gear_swap'&&row.slot===change.slot);
    if (!wornName||!source?.fromName||key(source.fromName)!==key(wornName) ||
        change.fromName && key(change.fromName)!==key(wornName)) return null;
  }
  const anointsBefore=array(proof.anointments?.before);
  const anointsAfter=array(proof.anointments?.after);
  if (!Array.isArray(proof.anointments?.before)||!Array.isArray(proof.anointments?.after) ||
      changes.some(row=>row.kind==='gear_swap'&&anoints(worn[row.slot]).some(label=>!inSet(label,anointsBefore)))) return null;
  const skillsBefore=perSkill(proof.skills?.before), skillsAfter=perSkill(proof.skills?.after);
  if (!skillsBefore||!skillsAfter) return null;
  const evaluatedSet=proof.measuredWeaponSet ?? activeSet;
  const visibleActive=[...new Set(gems.filter(row=>skillCoveredOnSet(row,evaluatedSet)).map(row=>named(row.gem)))];
  if (visibleActive.some(label=>![...skillsBefore.values()].some(skill=>key(skill.name)===key(label)))) return null;
  const regressions=[];
  const gains=[];
  const reportedFree = [after.spiritUnreserved,proof.spiritDelta?.freeAfter].filter(finite);
  const freeAfter = reportedFree.length ? Math.min(...reportedFree) : null;
  const spiritIssue=freeAfter!==null && freeAfter<0
    ? 'Spirit reservation (unreserved Spirit '+(finite(before.spiritUnreserved)&&before.spiritUnreserved===freeAfter?'remains at ':'drops to ')+freeAfter+')'
    : array(proof.warnings).some(isSpiritShortageWarning) ? 'Spirit reservation (the local check reports a shortage)' : '';
  const delta=(label,a,b,{lowerIsBetter=false}={})=>{
    if (lowerIsBetter ? b>a : b<a) regressions.push(label);
    else if (lowerIsBetter ? b<a : b>a) gains.push(label);
  };
  for (const field of DEFENSES) delta(({life:'Life',energyShield:'Energy Shield',fireRes:'Fire Resistance',coldRes:'Cold Resistance',
    lightningRes:'Lightning Resistance',chaosRes:'Chaos Resistance'})[field],before[field],after[field]);
  const beforeImmune=before.chaosImmune===true || before.chaosInoculation===true;
  const afterImmune=after.chaosImmune===true || after.chaosInoculation===true;
  if (beforeImmune && !afterImmune && typeof after.chaosImmune==='boolean') regressions.push('chaos immunity');
  compareRecovery(proof.before,proof.after,delta);
  for (const [label,...fields] of OPTIONAL_DEFENSES) {
    if (label==='Chaos Max Hit' && (beforeImmune || afterImmune)) continue;
    const read = values=>fields.map(field=>values[field]).find(finite);
    const a=read(before), b=read(after);
    if (finite(a) && finite(b)) {
      // If a receipt reports both aliases, do not ignore a measured loss in either spelling.
      if (fields.some(field=>finite(before[field]) && finite(after[field]) && after[field]<before[field])) regressions.push(label);
      else delta(label,a,b);
    }
  }
  for (const [label,field] of LOWER_IS_BETTER) {
    if (finite(before[field]) && finite(after[field])) delta(label,before[field],after[field],{lowerIsBetter:true});
  }
  // Keep unmet equipment requirements and lost dependencies visible even when several other stats change.
  const tooHigh=characterLevel===undefined?[]:array(proof.changes).filter(change=>change?.kind==='gear_swap' &&
    change.remove!==true && safeInt(change.reqLevel,1,1000) && change.reqLevel>characterLevel).map(change=>
      'the ability to equip '+(named(change.itemName)||'this item')+' (requires character level '+change.reqLevel+'; currently '+characterLevel+')');
  const requirementIssue=array(proof.warnings).slice(0,30).some(isEquipmentRequirementWarning)
    ? 'the ability to equip an item (level or attribute requirements are not met)' : '';
  const limitIssue=array(proof.warnings).slice(0,30).some(isEquipmentLimitWarning)
    ? 'an equipment limit (the replacement exceeds the allowed number of limited items or jewels)' : '';
  const dependencyLoss=[spiritIssue,...tooHigh,requirementIssue,limitIssue,
    array(proof.lostSkills).some(value=>Boolean(one(value)))?'dependent skills stopped working':'',
    array(proof.lostTriggers).some(value=>Boolean(one(value)))?'trigger links stopped working':'',
  ].filter(Boolean);
  regressions.splice(Math.min(1,regressions.length),0,...dependencyLoss);
  for (const field of OFFENSE) if (finite(before[field])&&finite(after[field])) delta('measured damage',before[field],after[field]);
  for (const attr of ATTR) delta(ATTR_LABEL[attr],attribute(before,attr),attribute(after,attr));
  const afterNames = uniqueNames(anointsAfter);
  for (const name of uniqueNames(anointsBefore).values()) if (!afterNames.has(key(named(name)))) regressions.push('lost anoint '+named(name));
  for (const [id,item] of skillsBefore) {
    const next=skillsAfter.get(id);
    if (!item.enabled) continue;
    if (!next || !next.enabled) regressions.push('lost '+item.name);
    else if (item.metric===next.metric) delta(item.name,item.value,next.value);
    else return null; // Average hit and damage per second are not comparable.
  }
  const uniqueLoss=[...new Set(regressions)], uniqueGain=[...new Set(gains)];
  // Compare all outcome dimensions this verifier can trust, independent of row order.
  const outcome=JSON.stringify([
    ATTR.map(field=>attribute(after,field)),
    Object.entries(after).filter(([field,value])=>/^[a-z][a-z0-9]{0,40}$/i.test(field) && finite(value))
      .sort(([a],[b])=>a.localeCompare(b)).slice(0,180),
    freeAfter, [...afterNames.keys()].sort(),
    [...skillsAfter.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([id,row])=>[id,row.enabled,row.value,row.metric]),
    [...uniqueLoss].sort(), [...uniqueGain].sort(),
  ]);
  const incoming=measured.flatMap((row,index)=>{
    if (row.kind!=='gear_swap') return [];
    const change=proof.changes[index];
    return [{slot:row.slot,incoming:object(change.item) ? change.item : object(change.incomingItem) ? change.incomingItem : change}];
  });
  return {after,incoming,regressions:uniqueLoss,gains:uniqueGain,outcome,
    weaponSet:[1,2,3].includes(proof.measuredWeaponSet)?proof.measuredWeaponSet:null};
}

// Restrictions and other instructions apply only to the text that contains them.
// Retain the main plan's measurements, but report risks from every visible choice.
function verifyCoachRecommendations(options={}) {
  const {answer,summaries,alternatives}=options;
  const written=typeof answer==='string' ? answer : answer?.answer ?? answer?.text;
  const supplied=options.changes ?? answer?.changes;
  const changes=Array.isArray(supplied) ? supplied.slice(0,51).flatMap(passiveEdits) : supplied;
  const questions=array(options.clarifyingQuestions ?? answer?.clarifyingQuestions).flatMap(row=>typeof row==='string' ? [row] : [row?.question,...array(row?.quickReplies)]);
  const visible=new Set([written,options.recommendationSummary,answer?.recommendationSummary,answer?.tldr,...array(summaries),...array(alternatives),...questions].flat());
  const hasChanges=changes!==undefined && (!Array.isArray(changes) || changes.length>0);
  const edits=array(changes).filter(row=>['gear_swap','passive_remove','passive_add'].includes(row?.kind || row?.type));
  // Parse each displayed field independently so headings, socket selections
  // and gem assignments stay local. All checks share the same structural plan.
  const fields=new Map([[written,null]]);
  for (const text of visible) if (typeof text==='string' && text.trim()) fields.set(text,null);
  const context={...options,fields};
  const checks=Array.from(fields.keys(),answer=>verifyPlan({...context,answer,changes:edits}));
  if (hasChanges) checks.unshift(verifyPlan({...context,answer:written,changes,assignmentsOnly:true}));
  const warnings=new Map();
  for (const check of checks) for (const w of check.warnings) {
    // Keep a single warning per slot with all reasons the item is unverified.
    const slot=w.code==='gear_unverified' && /^(.+?) is (?:named in the advice|not a proven upgrade)/.exec(w.message)?.[1];
    const id=w.code+':'+(slot || w.message);
    const previous=warnings.get(id);
    if (!previous) warnings.set(id,w);
    else if (!previous.message.includes(w.message)) warnings.set(id,{...w,message:previous.message+' '+w.message});
  }
  const blocked=checks.some(check=>check.blockRecommendations);
  const result=checks[0];
  return {...result,ok:!blocked,blockRecommendations:blocked,warnings:[...warnings.values()]};
}

function verifyPlan({build,lookups,answer,assignmentsOnly,changes,fields,whatIfResults,labAttributes,coachingWeaponSet}) {
  const data=object(build)?build:{};
  const owner=buildName(data);
  const savedSet=coachActiveWeaponSet(data);
  const activeSet=[1,2,3].includes(coachingWeaponSet)?coachingWeaponSet:savedSet;
  const equipped=Object.entries(gearMap(data));
  const worn={};
  for (const [label,item] of equipped) {
    const slot=normalizeSlot(label,coachWeaponSet(label) ?? savedSet);
    if (slot && (!Object.hasOwn(worn,slot) || /^(?:weapon|ring|tree jewel)\s+\d/i.test(label))) worn[slot]=item;
  }
  const gems=observedGems(data,lookups);
  const supplied=changes;
  const list=array(supplied);
  const known=list.slice(0,50).map(row=>{
    const action=structured(row,activeSet);
    if (action?.kind!=='gem_level' || action.groupIndex==null) return action;
    const name=key(action.name);
    const scheduled=gems.filter(({gem,group,index,trigger})=>index!==null && group && key(named(gem))===name &&
      [1,2,3].some(set=>skillCoveredOnSet({gem,group,trigger,active:true},set)));
    // A group restriction is evidence only if that socket group contains the
    // named gem. An observed copy elsewhere must keep its own set eligibility.
    return scheduled.length && !scheduled.some(row=>row.index===action.groupIndex)
      ? {...action,groupIndex:null,restrictedSets:undefined} : action;
  });
  const warnings=[];
  const warn=(code,message,extras={})=>warnings.push({code,message,...extras});
  if ((supplied!==undefined&&!Array.isArray(supplied))||list.length>50||known.some(row=>!row)) warn('unstructured_advice','Some proposed changes could not be checked. Ask the Coach to list the exact changes.');
  const receipts=[...array(whatIfResults),...array(lookups).filter(row=>row.tool==='run_pob_whatif')].slice(0,24).map(row=>{
    const proof=row?.data || row;
    const setNumber=value=>['1','2','3'].includes(value) ? Number(value) : value;
    const set=setNumber(proof?.measuredWeaponSet ?? proof?.weaponSet ?? proof?.after?.weaponSet);
    if (![1,2,3].includes(set)) return row;
    const tagged={...proof,measuredWeaponSet:set};
    for (const field of ['weaponSet','requestedWeaponSet']) if (field in tagged) tagged[field]=setNumber(tagged[field]);
    for (const field of ['before','after']) if (tagged[field]?.weaponSet!=null)
      tagged[field]={...tagged[field],weaponSet:setNumber(tagged[field].weaponSet)};
    return row.data ? {...row,data:tagged} : tagged;
  });
  // Resolve item and passive names in prose against the local PoB results.
  // Candidate names alone prove nothing. The exact plan still has to pass measures().
  const candidates=new Map();
  if (fields.size>1 || answer) for (const receipt of receipts) {
    if (!verifiedReceipt(receipt,owner)) continue;
    const proof=receipt.data || receipt;
    if (proof.source!=='pob2') continue;
    for (const row of array(proof.changes).slice(0,50)) {
      const action=structured(row,proof.measuredWeaponSet);
      if (action && action.kind!=='gem_level') candidates.set(signature(action),action);
    }
  }
  const structure=known.filter(Boolean);
  const parse=(text,assignmentsOnly=false)=>{
    const items=new Map(candidates);
    if (!assignmentsOnly) addRequirementCandidates(items,worn,text);
    return suggestedInText(text,gems,worn,[...items.values()],data,activeSet,assignmentsOnly);
  };
  for (const [text,parsed] of fields) if (!parsed) fields.set(text,parse(text));
  const parts=[...fields.values()];
  const local=assignmentsOnly ? parse(answer,true) : fields.get(answer);
  const prose={
    ...local,
    actions:[...parts.flatMap(p=>p.actions.filter(row=>row.kind!=='gem_level')),
      ...local.actions.filter(row=>row.kind==='gem_level')],
    displacedSlots:new Set(parts.flatMap(p=>[...p.displacedSlots])),
    structuralSets:new Set(parts.flatMap(p=>[...p.structuralSets])),
    unverifiedPassives:parts.some(p=>p.unverifiedPassives || p!==local && p.needsReview.includes('passive')),
  };
  const {gemSetEdits}=prose;
  if (prose.inspectionIncomplete) warn('unstructured_advice','The answer was too long to verify in full. Ask the Coach for the exact changes in a shorter answer.');
  for (const kind of [...new Set(prose.needsReview)]) warn('unstructured_advice',
    kind==='gear'?'This proposed replacement is not identified in a measured item comparison.':kind==='passive'?
      'The exact passive changes are not identified for a measured comparison.':'The exact gem and target level are not identified.');
  for (const slot of prose.unresolvedSlots) {
    if (prose.gearProofConflictSlots.has(slot)) warn('gear_unverified',slotLabel(slot)+
      ' is named in the advice, but no matching whole-item replacement for that slot was checked. Verify that slot before swapping.');
    else warn('unstructured_advice','This proposed replacement is not identified in a measured item comparison. Check '+slotLabel(slot)+' before swapping.');
  }
  const acrossSets=[...fields.keys()].some(text=>/\b(?:both|each|every|all)\s+(?:of\s+)?(?:(?:the|your)\s+)?(?:weapon[\s-]+)?sets?\b/i.test(text));
  const mapped=new Map();
  for (let row of [...structure,...prose.actions]) {
    // Resolve scope before deduplication and per-set filtering. A claim
    // about all sets must be checked even for a proposed single-set edit.
    if (row.kind==='passive_remove' || acrossSets && row.kind==='passive_add') {
      const only=acrossSets ? null : passivePlanSet([row],data);
      row={...row,weaponSets:only ? [only] : []};
    }
    const id=actionKey(row), previous=mapped.get(id);
    // Keep all requested measurements without applying a repeated item twice.
    if (previous && sharedSlot(row)) {
      previous.weaponSets=[...requestedSets([previous,row])];
      continue;
    }
    const restrictions=[previous?.restrictedSets,row.restrictedSets].filter(Boolean);
    const conflicting=previous?.restrictionConflict || restrictions.length===2 && restrictions[0].join(',')!==restrictions[1].join(',');
    mapped.set(id,conflicting?{...row,restrictedSets:undefined,restrictionConflict:true}:
      restrictions.length?{...row,restrictedSets:restrictions[0]}:{...row});
  }
  const actions=[...mapped.values()];
  const structural=actions.filter(row=>row.kind!=='gem_level');
  const displacedOn=set=>new Set([...planForSet(structural,set).filter(row=>row.kind==='gear_swap').map(row=>row.slot),
    ...prose.displacedSlots]);
  const conflict = [1,2,3].some(set=>{
    const assigned=planForSet(structural,set).filter(row=>row.kind==='gear_swap').map(row=>row.slot);
    return new Set(assigned).size!==assigned.length;
  });
  if (conflict) warn('unstructured_advice','More than one replacement is proposed for the same slot. Check one combined plan at a time.');
  // What was measured just now beats what the import said, which can be from before the player changed something.
  const matchedStats=array(lookups).filter(row=>row?.tool==='get_character_stats'&&verifiedReceipt(row,owner)&&
    row.data?.weaponSetApplied!==false && row.data?.fallback!==true && row.data?.measured!==false).map(row=>row.data);
  // A set tag can be on the calculation envelope or on its stats. A
  // conflicting or malformed tag is not the same as an untagged old import.
  const declaredSet=row=>{
    const nested=stats(row);
    const tags=[row?.measuredWeaponSet,row?.weaponSet,row?.activeWeaponSet,nested.weaponSet,nested.measuredWeaponSet]
      .filter(tag=>tag!==undefined && tag!==null);
    if (!tags.length) return undefined;
    const ids=tags.map(tag=>typeof tag==='string' && /^[123]$/.test(tag)?Number(tag):tag);
    return [1,2,3].includes(ids[0]) && ids.every(id=>id===ids[0]) ? ids[0] : 0;
  };
  const bySet=new Map(), setCounts=new Set();
  for (const row of matchedStats) {
    const set=declaredSet(row);
    if (![1,2,3].includes(set) || !(row.weaponSetMatched===true || row.weaponSetApplied===true)) continue;
    if ([2,3].includes(row.weaponSetCount) && row.weaponSetCount>=set) setCounts.add(row.weaponSetCount);
    const known=bySet.get(set) || {};
    const merged=Object.fromEntries(ATTR.map(attr=>{
      const value=attribute(stats(row),attr), prior=known[attr];
      return [attr,prior===null || prior!==undefined && value!==null && prior!==value ? null : value ?? prior];
    }));
    bySet.set(set,merged);
  }
  const labForSet=set=>{
    const tagged=declaredSet(labAttributes);
    const own=labAttributes?.statsByWeaponSet?.[set];
    if (own && (declaredSet(own)===undefined || declaredSet(own)===set)) return own;
    return tagged===set || tagged===undefined && set===savedSet ? labAttributes : null;
  };
  const importedStats=stats(data);
  const importedTag=declaredSet(importedStats);
  const baselineForSet=set=>{
    const observed=set===savedSet ? matchedStats.findLast(row=>declaredSet(row)===undefined) : undefined;
    const measured=bySet.get(set) || {};
    const lab=labForSet(set);
    return Object.fromEntries(ATTR.map(attr=>[attr,measured[attr]===null ? null :
      measured[attr] ?? attribute(stats(observed),attr) ?? attribute(lab,attr) ??
      (set===savedSet && (importedTag==null || importedTag===set)
        ? attribute(importedStats,attr) ?? attribute(data.attributes,attr) : null)]));
  };
  const current=baselineForSet(activeSet);
  // Character level is shared between sets. Only use current named, matched
  // receipts; disagreement is not permission to pick a favorable measurement.
  const measuredLevels=new Set(matchedStats.filter(row=>declaredSet(row)===undefined ||
    [1,2,3].includes(declaredSet(row)) && (row.weaponSetMatched===true || row.weaponSetApplied===true))
    .map(row=>row.calculatedFor?.level ?? row.characterLevel ?? stats(row).characterLevel)
    .filter(level=>safeInt(level,1,100)));
  const characterLevel=[measuredLevels.size===1?[...measuredLevels][0]:null,labAttributes?.characterLevel,
    data.level,data.characterLevel].find(level=>safeInt(level,1,1000));

  // Only exact, complete PoB2 receipts already verified by the caller belong
  // here. Text or model-provided numbers never establish proof.
  const fromGear=structural.filter(row=>row.kind==='gear_swap');
  const passiveSet=passivePlanSet(structural,data);
  const shared=structural.length>0 && !passiveSet && fromGear.every(row=>!coachWeaponSet(row.slot));
  const assigned=assignedWeaponSets(data);
  const sharedEdit=row=>sharedSlot(row) || row.kind.startsWith('passive_') && (acrossSets || !passivePlanSet([row],data));
  const requestedFor=rows=>{
    const requested=requestedSets(rows);
    if (!rows.some(sharedEdit)) return requested;
    // A partial export can omit weaponSetCount. Use the actual sets in the
    // character and Lab evidence as well as any explicit all-sets claim.
    const knownSet=set=>assigned.has(set) || data.weaponSetCount>=set || activeSet===set || requested.has(set) || data.statsByWeaponSet?.[set] ||
      bySet.has(set) || labAttributes?.statsByWeaponSet?.[set] ||
      Object.keys(worn).some(slot=>coachWeaponSet(slot)===set);
    const third=hasThirdWeaponSet(data) && knownSet(3);
    if (acrossSets || assigned.has(2) || knownSet(1) && knownSet(2) || third) {
      requested.add(1);
      requested.add(2);
      if (third) requested.add(3);
    }
    return requested;
  };
  const requested=requestedFor(structural);
  const scoped=requested.size===1 ? [...requested][0] :
    !requested.size && shared && fromGear.length && prose.structuralSets.size===1 ? [...prose.structuralSets][0] : null;
  const proofSet=passiveSet ?? weaponPlanSet(structural) ?? scoped ?? (prose.structuralSets.size===1?[...prose.structuralSets][0]:activeSet);
  // A passive restricted to one set cannot narrow a shared replacement.
  const allSets=structural.some(sharedEdit) || shared && !requested.size && !scoped;
  const multiSet=requested.size>1;
  // Compare competing versions within a set. Different sets have independent
  // baselines and can legitimately report different outcomes for the same item.
  const matches=new Map(), ambiguousSets=new Set();
  if (structural.length && !conflict && (allSets || multiSet || prose.structuralSets.size<=1) &&
      !prose.unresolvedSlots.size && !prose.unverifiedPassives && !prose.needsReview.includes('gear')) {
    for (const row of receipts) {
      const proof=row?.data || row;
      const set=proof?.measuredWeaponSet===undefined ? savedSet : proof.measuredWeaponSet;
      if (![1,2,3].includes(set) || (!allSets && (multiSet ? !requested.has(set) : set!==proofSet))) continue;
      const plan=planForSet(structural,set);
      const result=measures(row,plan,owner,baselineForSet(set),worn,gems,data.measurementKey,characterLevel,set);
      if (result) {
        if (matches.has(set) && matches.get(set).outcome!==result.outcome) ambiguousSets.add(set);
        matches.set(set,result);
        continue;
      }
      const changes=array(proof?.changes);
      if ((row?.itemConflict || changes.length===plan.length) && changes.some(change=>
        change?.kind==='gear_swap' && plan.some(gear=>gear.slot===normalizeSlot(change.slot,set) &&
          key(gear.itemName)===key(change.itemName || change.toItemName)))) ambiguousSets.add(set);
    }
  }
  const ambiguous=ambiguousSets.size>0;
  const missingSet=[...requested,...prose.structuralSets].some(set=>!matches.has(set));
  const measurement=ambiguous || missingSet ? null : matches.get(multiSet ? Math.min(...requested) : proofSet);
  if (prose.unverifiedPassives && !structural.some(row=>row.kind.startsWith('passive_'))) warn('passives_unverified',
    'Check the exact passive changes in Path of Building before presenting them as an upgrade.');
  if (structural.length&&!measurement) {
    for (const gear of fromGear) {
      const lost=anoints(worn[gear.slot]);
      warn('gear_unverified',slotLabel(gear.slot)+' is not a proven upgrade. Check the whole item in Path of Building, including attributes, defenses and dependent skills'+
        (lost.length?' and account for these anoints: '+lost.slice(0,6).join(', '):'')+'.'+
        (ambiguous?' The matching measurements disagree. Check the exact version of the item.':''));
    }
    if (structural.some(row=>row.kind.startsWith('passive_'))) warn('passives_unverified','Check the combined passive changes in Path of Building before presenting them as an upgrade.');
  }
  for (const [set,result] of [...matches].sort(([a],[b])=>a-b)) {
    if (ambiguousSets.has(set)) continue;
    const where=matches.size>1 ? ' on Weapon Set '+set : '';
    if (result.regressions.length) warn('net_swap_worse','The measured plan gives up '+result.regressions.slice(0,8).join(', ')+where+
      '. Show it as a trade-off, not a proven upgrade.');
    else if (!result.gains.length) warn('net_swap_not_better','The measured plan did not show an improvement'+where+'. Do not call it an upgrade.');
  }

  function attributesAfter(base,set,proof) {
    const values=Object.fromEntries(ATTR.map(attr=>[attr,proof?attribute(proof.after,attr):attribute(base,attr)]));
    const needsExact=new Set();
    const displaced=displacedOn(set);
    if (!proof&&!conflict&&displaced.size) {
      const slots=Object.keys(worn).filter(slot=>!coachWeaponSet(slot) || coachWeaponSet(slot)===set);
      const active=activePassiveFilter({...data,measuredWeaponSet:set});
      const tree=[data,data.passives].flatMap(source=>[
        ...array(source?.allocatedPassives),...array(source?.passiveNodes),...array(source?.nodeIds),
      ]).filter(row=>row?.allocated!==false && active(row)).map(row=>({
        id:object(row) ? row.id ?? row.nodeId : Number(row), name:named(row),
      }));
      const lost=itemOnlyPassives(worn,slots,tree).filter(node=>node.slots.every(slot=>displaced.has(slot)));
      const removed=slots.filter(slot=>displaced.has(slot)).map(slot=>worn[slot]);
      for (const node of lost) removed.push({mods:node.stats});
      for (const item of removed) {
        const modifiers=knownBonuses(item);
        for (const attr of ATTR) {
          if (modifiers.scaled.has(attr)) {
            needsExact.add(attr);
            // No calculation basis is known: total increases, rounding, and base attributes cannot be inferred from the final total.
            values[attr]=null;
          } else if (values[attr]!==null) values[attr]-=modifiers.flat[attr];
        }
      }
    }
    return {values,needsExact};
  }
  const activeProof=measurement && matches.get(activeSet);
  const post=attributesAfter(current,activeSet,activeProof);
  const setsFor=action=>{
    const sets=new Set();
    for (const {gem,group,index,trigger} of gems) {
      // A disabled duplicate may supply catalog requirements, never an equipped loadout.
      if (gem?.enabled===false || group?.enabled===false ||
          Array.isArray(group?.weaponSets) && !group.weaponSets.length || Array.isArray(gem?.weaponSets) && !gem.weaponSets.length ||
          key(named(gem))!==key(action.name) ||
          action.groupIndex!=null && index!==null && action.groupIndex!==index) continue;
      const tagged=coachWeaponSet(String(group?.slot || '').trim()) ||
        [gem,group,...array(trigger)].some(row=>Array.isArray(row?.weaponSets) || [1,2,3].includes(Number(row?.weaponSet)));
      if (tagged) {
        const assigned=[1,2,3].filter(set=>skillCoveredOnSet({gem,group,trigger,active:true},set));
        for (const set of assigned) sets.add(set);
      }
    }
    // An allocated unlock beats a lower set count from a partial calculation.
    const confirmedTwoSets=!hasThirdWeaponSet(data) && !setCounts.has(3) &&
      (setCounts.has(2) || data.weaponSetCount===2 || Array.isArray(data.passiveNodes));
    // Naming one set for a level change doesn't remove the same gem from its
    // other sets. Only an explicit assignment change may narrow the plan.
    const requested=action.requestedSets || [];
    const planned=new Set([...requested,...sets]);
    const edits=gemSetEdits.filter(row=>row.name===key(action.name));
    const allowed=new Map([action.restrictedSets,...edits.filter(row=>!row.disable).map(row=>row.sets)]
      .filter(Boolean).map(list=>[list.join(','),list]));
    const disabled=new Set(edits.filter(row=>row.disable).flatMap(row=>row.sets));
    const only=allowed.size===1?[...allowed.values()][0]:null;
    const narrowed=[...(only || planned)].filter(set=>!disabled.has(set));
    const conflict=action.restrictionConflict || allowed.size>1 ||
      Boolean(only?.some(set=>disabled.has(set))) || Boolean((only?.length || planned.size) && !narrowed.length);
    // Contradictory instructions don't let a favorable set stand in for the plan.
    return {assigned:(conflict?[...planned]:narrowed).filter(set=>set!==3 || !confirmedTwoSets),
      conflict,named:[...requested,...(only || [])]};
  };
  const evaluatedGemSets=new Set(), requirementRules=new Map();
  for (const action of actions.filter(row=>row.kind==='gem_level')) {
    const requirement=requirementFor(action,gems);
    if (requirement.characterLevel!==null && characterLevel!==undefined && characterLevel<requirement.characterLevel) {
      warn('gem_level_shortfall',action.name+' at gem level '+action.level+' needs character level '+requirement.characterLevel+
        '; the character is level '+characterLevel+'.',{targetLevel:action.level,required:requirement.characterLevel,available:characterLevel});
    }
    if (!requirement.complete) {
      warn('gem_requirements_unknown','Check the exact level '+action.level+' requirements for '+action.name+
        ' in Path of Building before recommending it.',{targetLevel:action.level});
      if (ATTR.every(attr=>requirement[attr]===undefined)) continue;
    }
    const {assigned,conflict:assignmentConflict,named:explicitSets}=setsFor(action);
    if (assignmentConflict || explicitSets.some(set=>!assigned.includes(set))) {
      warn('gem_plan_unverified','At least one named weapon set for '+action.name+' is unavailable or conflicts with the proposed assignment.',{targetLevel:action.level});
      if (!assigned.length) continue;
    }
    for (const set of assigned.length?assigned:[activeSet]) {
      evaluatedGemSets.add(set);
      const displaced=displacedOn(set);
      const ownProof=!ambiguous && matches.get(set);
      const proof=assigned.length ? ownProof?.weaponSet===set ? ownProof : null : activeProof;
      const lab=labForSet(set);
      const measured=bySet.get(set);
      const matched=measured || ATTR.some(attr=>attribute(lab,attr)!==null)
        ? Object.fromEntries(ATTR.map(attr=>[attr,measured?.[attr]===null?null:measured?.[attr] ?? attribute(lab,attr)])) : null;
      const {values,needsExact}=assigned.length ? attributesAfter(matched,set,proof) : post;
      // An import can show a shortfall on its own set, but cannot verify an
      // explicitly set-specific upgrade without that set's current measurement.
      const imported=data.statsByWeaponSet?.[set];
      const importForSet=set===savedSet ? baselineForSet(set) :
        imported && (declaredSet(imported)===undefined || declaredSet(imported)===set)
          ? Object.fromEntries(ATTR.map(attr=>[attr,attribute(imported,attr)])) : null;
      const importedLimit=assigned.length && !proof && importForSet
        ? attributesAfter(importForSet,set,null).values : {};
      const where=assigned.length?' on Weapon Set '+set:'';
      if (!requirementRules.has(set)) {
        const edits=planForSet(structural,set);
        const removed=new Set(edits.filter(row=>row.kind==='passive_remove').flatMap(row=>
          [gemRequirementPassiveKind(row.nodeId),gemRequirementPassiveKind(row.nodeName)]).filter(Boolean));
        const added=proof ? edits.filter(row=>row.kind==='passive_add')
          .map(row=>({id:row.nodeId || undefined,name:row.nodeName,allocated:true})) : [];
        const passive=prose.unverifiedPassives || prose.needsReview.includes('passive')
          ? {adaptive:false,reduced:0} : gemRequirementPassives(data,set,removed,added);
        const gear=equippedGemRules(worn,set,displaced,structural,proof);
        requirementRules.set(set,{adaptive:passive.adaptive,reduced:gear.waived ? 100 : passive.reduced+gear.reduced});
      }
      const {adaptive,reduced}=requirementRules.get(set);
      const availableFor=(pool,required,attr)=>{
        if (!adaptive) return pool[attr];
        const attributes=ATTR.map(field=>pool[field]);
        const highest=Math.max(-1,...attributes.filter(finite));
        return highest>=required || attributes.every(finite) ? highest : null;
      };
      for (const attr of ATTR) {
        const required=Math.max(0,Math.floor((requirement[attr] || 0)*(100-reduced)/100+1e-9));
        if (!required) continue;
        const old=availableFor(importedLimit,required,attr);
        const shortfallInImport=finite(old) && old<required;
        const available=availableFor(values,required,attr) ?? (shortfallInImport?old:null);
        const label=adaptive?'highest attribute':ATTR_LABEL[attr];
        if (available===null) {
          const why=needsExact.has(attr)?' Removing an item changes a percentage bonus; measure the result in Path of Building.':
            ' Verify it in Path of Building before changing the gem level.';
          warn('gem_attributes_unknown','The character’s '+label+' is not verified for '+action.name+where+'.'+why,
            {targetLevel:action.level,attribute:attr,required});
        } else if (available<required) {
          const evidence=shortfallInImport && values[attr]===null ?
            (displaced.size?' remains after removing known bonuses from the saved setup.':' is recorded in the saved setup.') :
            displaced.size&&!proof ? ' remains after known equipped bonuses are removed, before unmeasured changes.' :
            ' is available after the checked plan.';
          warn('gem_attribute_shortfall',action.name+' at level '+action.level+
            (adaptive?' needs a highest attribute of '+required:' needs '+required+' '+label)+
            '; '+available+evidence+where,{targetLevel:action.level,attribute:attr,required,available,
              ...(assigned.length?{weaponSet:set}:{})});
        }
      }
      // An unidentified replacement can cost attributes just as a known one can.
      if (planForSet(structural,set).length&&!proof || prose.unverifiedPassives || parts.some(p=>p.unresolvedSlots.size || p.needsReview.some(kind=>kind!=='gem'))) warn('gem_plan_unverified',
        'Recheck '+action.name+where+' after the planned gear or passive changes. The remaining attribute total is not verified.',{targetLevel:action.level});
    }
  }
  const distinct=[...new Map(warnings.map(w=>[w.code+':'+w.message,w])).values()];
  return {ok:distinct.length===0, blockRecommendations:distinct.length>0, checkedCount:actions.length,
    characterBaseline:{level:characterLevel,...(evaluatedGemSets.size===1?baselineForSet([...evaluatedGemSets][0]):current)},
    postChangeAttributes:post.values,
    attributesMeasured:!!measurement, warnings:distinct};
}

// Proven problems first: a list of things nobody measured must not push one out of sight.
const PROVEN=['gem_level_shortfall','gem_attribute_shortfall','net_swap_worse','net_swap_not_better'];
const WARNING_ORDER=[...PROVEN,'gem_requirements_unknown','gem_attributes_unknown'];
const warningRank=row=>{ const at=WARNING_ORDER.indexOf(row?.code); return at<0?WARNING_ORDER.length:at; };
const byImportance=warnings=>[...array(warnings)].sort((a,b)=>warningRank(a)-warningRank(b));
const SHOWN_WARNINGS=8;

function warningLine(message) {
  const line=one(message,Infinity).replace(/[\\[\]*_]/g,'');
  if (line.length<=480) return line;
  const prefix=line.slice(0,479).replace(/\S+$/,'').trimEnd();
  return prefix ? prefix+'…' : 'Review this change in Path of Building.';
}

function formatVerificationWarnings(result) {
  const rows=byImportance(result?.warnings).map(row=>({code:row?.code,line:warningLine(row?.message)})).filter(row=>row.line);
  const shown=Math.max(SHOWN_WARNINGS,rows.filter(row=>PROVEN.includes(row.code)).length);
  const lines=rows.slice(0,shown).map(row=>row.line);
  if (rows.length>shown) lines.push('(+'+(rows.length-shown)+' more checks)');
  return lines.length ? ['**Check before making these changes**',...lines.map(line=>'- '+line)].join('\n') : '';
}

// Notification previews can be visible elsewhere. Use only fixed copy and bounded numbers, never advice or item names.
function formatVerificationPreview(warnings) {
  const first=byImportance(warnings).find(row=>row && typeof row.code==='string');
  if (!first) return '';
  if (first.code==='gem_attribute_shortfall' && ATTR.includes(first.attribute) &&
      [first.available,first.required].every(n=>Number.isSafeInteger(n) && Math.abs(n)<=100000)) {
    return 'Check before changing this gem: '+first.required+' '+ATTR_LABEL[first.attribute]+' needed; '+first.available+' available.';
  }
  if (first.code==='gem_level_shortfall' && [first.required,first.available].every(n=>safeInt(n,1,1000))) {
    return 'Check before changing this gem: character level '+first.required+' needed; '+first.available+' available.';
  }
  if (first.code==='net_swap_worse') return 'Check before swapping: the local calculation found a loss or an unmet requirement.';
  if (first.code==='net_swap_not_better') return 'Check before swapping: the local calculation did not show an upgrade.';
  return 'Check Build Coach before making these changes. Some recommendations could not be verified.';
}

module.exports = { normalizeSlot, gemRequirementPassives, gemRequirementPassiveKind, verifyCoachRecommendations, formatVerificationWarnings, formatVerificationPreview,
  byImportance, coachItemModLines, COACH_VERIFICATION_CODES, isSpiritShortageWarning, isEquipmentRequirementWarning, isEquipmentLimitWarning };

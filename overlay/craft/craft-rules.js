'use strict';

// Rules are versioned independently of market prices. No item or market I/O.
const FLOOR_DATA = require('../../hub/craft-data/essences-and-floors.json');
const LEDGER = require('../../hub/craft-data/rules-ledger.json');
const LOCK = 1 << 16, CRAFT = 1 << 17, DESECRATE = 1 << 18;
const MARK = 1 << 19, UP = 1 << 20, MG = 1 << 21, MP = 1 << 22, BLOOD = 1 << 23;
const ID = LOCK - 1;
const SIDES = ['prefix', 'suffix'];
const key = x => typeof x === 'string' ? x.toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim() : '';
const idKey = x => typeof x === 'string' && /^[a-z0-9_./:%'-]{1,240}$/i.test(x);
const own = (obj, name) => obj && Object.hasOwn(obj, name) ? obj[name] : undefined;
const number = (x, lo, hi, label) => {
  if (typeof x !== 'number' || !Number.isFinite(x) || x < lo || x > hi) fail('INPUT', 'Check ' + label + '.');
  return x;
};
function fail(code, message) { throw Object.assign(new Error(message), { code }); }
const rule = id => LEDGER.rules.find(row => row.id === id);

function floorRows(rows, itemLevel, floor) {
  if (itemLevel < floor) return [];
  const families = new Map();
  for (const row of rows) if (row.level <= itemLevel) {
    const family = families.get(row.family) || [];
    family.push(row); families.set(row.family, family);
  }
  return [...families.values()].flatMap(family => {
    const passing = family.filter(row => row.level >= floor);
    if (passing.length) return passing;
    const top = Math.max(...family.map(row => row.level));
    return family.filter(row => row.level === top);
  });
}

const readLimits = (value, fallback) => {
  const limits = value ?? fallback;
  if (!Array.isArray(limits) || limits.length !== 2 || limits.some(n => !Number.isInteger(n) || n < 1 || n > 5) || limits[0] + limits[1] > 8) {
    fail('INPUT', "Check the item's prefix and suffix limits.");
  }
  return limits;
};

function buildModel(request, { pack, weightProvider, exact=false } = {}) {
  pack ||= require('../../hub/craft-data/craft-pack.json');
  if (!request || !idKey(request.pool)) fail('INPUT', 'Choose a known crafting pool.');
  const ids = own(pack.pools, request.pool);
  if (!Array.isArray(ids) || !ids.length || ids.length > 1800) fail('INPUT', 'This crafting pool is unavailable.');
  const base = request.baseId == null ? null : own(pack.bases, request.baseId);
  if (request.baseId != null && base?.pool !== request.pool) fail('INPUT', 'The selected base does not belong to this crafting pool.');
  const itemLevel = number(request.itemLevel, 1, 100, 'the item level');
  if (!Number.isInteger(itemLevel) || itemLevel < (base?.level || 1)) fail('INPUT', 'Choose a legal item level for this base.');
  const baseLimits = [base?.prefixes || 3, base?.suffixes || 3];
  const limits = readLimits(request.limits, baseLimits);
  if (!Array.isArray(request.goals) || request.goals.length < 1 || request.goals.length > 6) fail('INPUT', 'Choose one to six goals.');
  const goals = request.goals.map(g => {
    if (!g || !SIDES.includes(g.side) || !Array.isArray(g.families) || !g.families.length || g.families.length > 12 ||
      !g.families.every(idKey)) fail('INPUT', 'Choose a valid modifier family for every goal.');
    const minLevel = number(g.minLevel ?? 0, 0, 100, 'the goal tier');
    const count = number(g.count ?? 1, 1, 5, 'the number of goal slots');
    if (!Number.isInteger(count)) fail('INPUT', 'Choose a whole number of goal slots.');
    const modIds = Array.isArray(g.modIds) && g.modIds.length
      ? [...new Set(g.modIds.filter(idKey).slice(0, 12))]
      : null;
    return { side: SIDES.indexOf(g.side), families: [...new Set(g.families)], ...(modIds ? { modIds } : {}), minLevel, count };
  });
  for (const [i,g] of goals.entries()) {
    if (goals.slice(0,i).some(h => h.side === g.side && (
      g.modIds && h.modIds ? g.modIds.some(id => h.modIds.includes(id))
      : !g.modIds && !h.modIds && h.families.some(f => g.families.includes(f))
    ))) {
      fail('INPUT', 'Combine overlapping goals so one modifier cannot count twice.');
    }
  }
  if (SIDES.some((_,s) => goals.filter(g => g.side === s).reduce((n,g) => n + g.count, 0) > limits[s])) fail('INPUT', 'There are not enough modifier slots for those goals.');
  const rows = [null], byId = new Map(), bases = new Set(), basis = new Set();
  const ordinaryGoal = goals.map(g => ids.some(id => {
    const m = own(pack.mods, id);
    return m && SIDES.indexOf(m.side) === g.side && g.families.includes(m.family);
  }));
  // Resolve regular pool weights first so pools with missing empirical entries
  // never drop unmapped modifiers to weight 1 against 500-1000 neighbors.
  const rawPoolWeights = ids.map(id => {
    const data = own(pack.mods, id);
    if (!idKey(id) || !data || !SIDES.includes(data.side) || !idKey(data.family) ||
        !Number.isInteger(data.level) || data.level < 1 || data.level > 100) fail('PACK', 'One modifier in this pool could not be verified.');
    const w = weightProvider?.resolve(id, { itemClass: base?.cls || '', stat: data.family }) || { weight: 1, basis: 'equal' };
    if (!Number.isFinite(w.weight) || w.weight <= 0 || w.weight > 2e9) fail('INPUT', 'Check the local modifier weights.');
    return [id, w];
  });
  const communityWeights = rawPoolWeights
    .filter(([, w]) => w.basis === 'community')
    .map(([, w]) => w.weight)
    .sort((a, b) => a - b);
  const communityCoverage = ids.length ? communityWeights.length / ids.length : 0;
  const fallbackCommunityToEqual = communityWeights.length > 0 && communityCoverage < 0.5;
  const poolMedianWeight = communityWeights.length ? communityWeights[Math.floor(communityWeights.length / 2)] : 1;
  const rawWeightById = new Map(rawPoolWeights);
  function add(id, data, extra = {}) {
    if (!idKey(id) || !data || !SIDES.includes(data.side) || !idKey(data.family) ||
        !Number.isInteger(data.level) || data.level < 1 || data.level > 100) fail('PACK', 'One modifier in this pool could not be verified.');
    if (byId.has(id)) return rows[byId.get(id)];
    const rawW = rawWeightById.get(id) || weightProvider?.resolve(id, { itemClass: base?.cls || '', stat: data.family }) || { weight: 1, basis: 'equal' };
    if (!Number.isFinite(rawW.weight) || rawW.weight <= 0 || rawW.weight > 2e9) fail('INPUT', 'Check the local modifier weights.');
    let effWeight = rawW.weight, effBasis = rawW.basis;
    if (!extra.virtual && rawW.basis !== 'user' && communityWeights.length > 0) {
      if (fallbackCommunityToEqual) { effWeight = 1; effBasis = 'equal'; }
      else if (rawW.basis !== 'community') { effWeight = poolMedianWeight; effBasis = 'mixed estimates'; }
    }
    const row = { ...data, ...extra, index: rows.length, id, side: SIDES.indexOf(data.side), weight: effWeight };
    const isOrdinary = !row.from || row.from === 'roll';
    row.goal = goals.findIndex((g, gi) => {
      if (g.side !== row.side || row.level < g.minLevel) return false;
      if (g.modIds) return g.modIds.includes(id);
      return g.families.includes(row.family) && (!ordinaryGoal[gi] || isOrdinary);
    });
    if (!row.virtual) basis.add(effBasis);
    rows.push(row); byId.set(id, row.index);
    return row;
  }
  for (const id of ids) { add(id, own(pack.mods,id)); bases.add(id); }
  const regular = rows.slice(1);
  // Optional pools must be pinned by the bundled data, never filled in from labels or caller text.
  const materialRules = [];
  // Only structured, pool-bound outcomes are evidence. A currency name,
  // descriptive coverage string or market ID alone cannot prove its result.
  const materialResults=pack.materialResults??FLOOR_DATA.materialResults??{};
  const materialClassRules=pack.materialClassRules??FLOOR_DATA.materialClassRules??{};
  const revealResults=pack.revealResults??FLOOR_DATA.revealResults??{};
  const bloodforgedResults=pack.bloodforgedResults??FLOOR_DATA.bloodforgedResults??{};
  const catalystRules=(pack.catalystRules??FLOOR_DATA.catalystRules??[]).filter(spec=>
    typeof spec?.material==='string'&&typeof spec.tag==='string'&&
    regular.some(row=>row.tags?.includes(spec.tag))&&Number.isFinite(spec.multiplierAt20)&&
    spec.multiplierAt20>1&&spec.multiplierAt20<=10);
  const seenMaterials = new Set();
  for (const [mat, entry] of Object.entries(materialResults)) {
    const selected = own(entry?.byPool, request.pool);
    const grade = entry?.grade;
    if (!selected || !['lesser','normal','greater','perfect','special','alloy'].includes(grade)) continue;
    const id = typeof selected === 'string' ? selected : selected.id;
    const mod = own(pack.mods,id);
    if (!mod || (mod.from === 'roll' && !bases.has(id))) continue;
    if (mod.level <= itemLevel) {
      materialRules.push({ material: mat, grade, row: add(id,mod), fractured: entry.fractured === true });
      seenMaterials.add(mat);
    }
  }
  if (base?.cls) for (const [mat, entry] of Object.entries(materialClassRules)) {
    if (seenMaterials.has(mat)) continue;
    const id = own(entry?.byClass, base.cls);
    const grade = entry?.grade;
    if (typeof id !== 'string' || !['lesser','normal','greater','perfect','special','alloy'].includes(grade)) continue;
    const mod = own(pack.mods, id);
    if (!mod || (mod.from === 'roll' && !bases.has(id))) continue;
    if (mod.level <= itemLevel) materialRules.push({ material: mat, grade, row: add(id, mod), fractured: entry.fractured === true });
  }
  const locked = SIDES.map(side => add('_hidden_' + side, { side, level: 1, family: '_unknown_' + side, name: 'Hidden modifier' }, { virtual: true }));
  const revealRows = [[],[]];
  const hasPoolReveals = Object.hasOwn(revealResults, request.pool);
  for (const entry of (own(revealResults, request.pool) || [])) {
    const mod = own(pack.mods,entry?.id);
    if (mod && mod.level <= itemLevel && ['ordinary','ulaman','amanamu','kurgal'].includes(entry.kind)) {
      const row = add(entry.id, mod); revealRows[row.side].push({ row, kind: entry.kind });
    }
  }
  // Well of Souls reveals draw from ordinary pool rolls plus any pool-verified desecrated lord mods.
  if (hasPoolReveals) {
    const seenReveal = [new Set(revealRows[0].map(x=>x.row.id)), new Set(revealRows[1].map(x=>x.row.id))];
    for (const row of regular) {
      if (row.level <= itemLevel && !seenReveal[row.side].has(row.id)) {
        revealRows[row.side].push({ row, kind: 'ordinary' });
      }
    }
  }
  const bloodforgedRules = [];
  const poolVials = own(bloodforgedResults, request.pool) || {};
  const vialNames = Object.keys(poolVials).sort();
  for (let vi = 0; vi < vialNames.length && vi < 7; vi++) {
    const vial = vialNames[vi];
    const modIds = Array.isArray(poolVials[vial]) ? poolVials[vial] : [];
    const vialRows = [];
    for (const id of modIds) {
      const mod = own(pack.mods, id);
      if (mod && mod.side === 'suffix' && mod.level <= itemLevel) vialRows.push(add(id, mod));
    }
    if (vialRows.length) bloodforgedRules.push({ vial, code: (vi + 1) << 27, rows: vialRows });
  }
  const specialRows = [...materialRules.map(x => x.row), ...revealRows.flat().map(x => x.row), ...bloodforgedRules.flatMap(x => x.rows)];
  for (const g of goals) {
    const possible = new Set(rows.slice(1).filter(r => !r.virtual && r.side === g.side && r.level <= itemLevel && r.level >= g.minLevel &&
      (bases.has(r.id) || specialRows.includes(r)) &&
      (g.modIds ? g.modIds.includes(r.id) : g.families.includes(r.family) && (!ordinaryGoal[goals.indexOf(g)] || !r.from || r.from === 'roll'))
    ).map(r => g.modIds ? r.id : r.family));
    if (possible.size < g.count) fail('UNREACHABLE', 'One of the goals cannot roll at this item level in this verified pool.');
  }
  const floors = new Map([0,35,40,44,50,70].map(f => [f, floorRows(regular, itemLevel, f)]));
  // Full-family model for small graphs; larger pools use the Blueprint's
  // level-band/slot summary so ordinary junk does not explode the state count.
  // Preserve exact families for goals and verified guaranteed modifiers (not all ordinary reveal rows).
  const compact = !exact && regular.length > 20;
  const collapse = new Map(), buckets = new Map();
  const goalFamilies = new Set(goals.flatMap(g=>g.families));
  const pricedKeys = request.prices && typeof request.prices === 'object' ? new Set(Object.keys(request.prices).map(key)) : null;
  const bannedKeys = new Set((Array.isArray(request.bans) ? request.bans : []).map(key));
  const activeMaterialRules = materialRules.filter(m => m.row.goal >= 0 &&
    !bannedKeys.has(key(m.material)) && (!pricedKeys || pricedKeys.has(key(m.material))));
  const keepFamilies = new Set([...goalFamilies,...activeMaterialRules.map(m=>m.row.family),
    ...revealRows.flat().filter(x=>goalFamilies.has(x.row.family)).map(x=>x.row.family),
    ...bloodforgedRules.flatMap(x=>x.rows).filter(r=>goalFamilies.has(r.family)).map(r=>r.family)]);
  const exactFamilyKeep = new Set([...activeMaterialRules.map(m=>m.row.family)]);
  const minGoalLevel = Math.min(...goals.map(g=>g.minLevel));
  const junkFamilyCount = SIDES.map((_,s)=>new Set(regular.filter(r=>r.side===s&&!keepFamilies.has(r.family)).map(r=>r.family)).size);
  const cls = base?.cls || '';
  const sangGroup = /^(?:bows?|crossbows?|spears?|quarterstaves|maces?|(?:one|two) hand (?:maces|swords)|swords?|daggers?|traps?|wands?|staves|talismans)$/i.test(cls) || /quivers/i.test(cls) ? 0
    : /(?:armou?rs?|helmets|gloves|boots|shields|targes|bucklers|foci)/i.test(cls) || /belts/i.test(cls) ? 1
    : /^(?:rings|amulets)$/i.test(cls) ? 2 : -1;
  const classSanguar = sangGroup >= 0 ? ['Sanguar Resin','Sanguar Thread','Sanguar Oil'][sangGroup] : null;
  const upMarkPriced = itemLevel <= 35 && Boolean(classSanguar) &&
    !bannedKeys.has(key(classSanguar)) && (!pricedKeys || pricedKeys.has(key(classSanguar)));
  const keepConcreteIds = new Set();
  if (compact && upMarkPriced) {
    const pastedIds = new Set();
    for (const m of (request.item?.mods || [])) {
      if (m?.id) pastedIds.add(m.id);
      if (m?.upgradedFromId) pastedIds.add(m.upgradedFromId);
    }
    for (const r of regular) {
      if (r.virtual || r.level > itemLevel) continue;
      if (goalFamilies.has(r.family) || pastedIds.has(r.id)) {
        keepConcreteIds.add(r.id);
        if (pastedIds.has(r.id) && r.level <= 35) {
          const better = regular.filter(o => !o.virtual && o.family === r.family && o.side === r.side && o.level > r.level && o.level <= itemLevel);
          if (better.length) {
            const nextLvl = Math.min(...better.map(o => o.level));
            for (const o of better) if (o.level === nextLvl) keepConcreteIds.add(o.id);
          }
        }
      }
    }
  }
  if (compact) for (const row of rows.slice(1)) {
    if (row.virtual || keepConcreteIds.has(row.id)) continue;
    const preserveFamily=keepFamilies.has(row.family);
    // Keep exact non-goal or sub-minGoalLevel guaranteed Essence rows; goal-level Essences share the goal bucket cleanly.
    if (activeMaterialRules.some(m=>m.row===row) && (row.goal < 0 || row.level < minGoalLevel)) continue;
    if (row.from !== 'roll' && row.goal >= 0) continue;
    const goalGroup = goals.findIndex(g => g.side === row.side && !g.modIds && g.families.includes(row.family));
    const useFlexGroup = goalGroup >= 0 && goals[goalGroup].families.length > 1 && !exactFamilyKeep.has(row.family);
    const familyKey = useFlexGroup ? `_goal_group_${goalGroup}` : (preserveFamily ? row.family : '*');
    const signature = [row.side,familyKey,row.goal,row.level<minGoalLevel?'lower':'other'].join(':');
    let representative=buckets.get(signature);
    if(!representative){
      representative={ ...row,index:rows.length,abstract:true,junk:!preserveFamily,
        flexCount: useFlexGroup ? goals[goalGroup].families.length : 1,
        level:row.level,
        family: useFlexGroup ? `_goal_group_${goalGroup}` : (preserveFamily?row.family:'_ordinary_unwanted_'+row.side),
        name: preserveFamily?row.name:'Unwanted modifier' };
      rows.push(representative);buckets.set(signature,representative);
    }
    representative.level=Math.min(row.level,representative.level);
    collapse.set(row.index,representative.index);
  }
  const compactFloors = new Map();
  if (compact) {
    for (const [f, list] of floors) {
      const byIdx = new Map();
      for (const row of list) {
        const idx = collapse.get(row.index) || row.index;
        let entry = byIdx.get(idx);
        if (!entry) {
          entry = { idx, rep: rows[idx], baseWeight: 0, tagWeights: null };
          byIdx.set(idx, entry);
        }
        entry.baseWeight += row.weight;
        if (Array.isArray(row.tags) && row.tags.length) {
          if (!entry.tagWeights) entry.tagWeights = new Map();
          for (const t of row.tags) entry.tagWeights.set(t, (entry.tagWeights.get(t) || 0) + row.weight);
        }
      }
      compactFloors.set(f, [...byIdx.values()]);
    }
  }
  const canonical = list => list.map(slot => {
    const idx = slot & ID;
    if ((slot & MARK) && !(slot & UP)) {
      const side = rows[idx]?.side;
      if (side === 0 || side === 1) return (slot & ~ID) | locked[side].index;
    }
    return (slot & ~ID) | (collapse.get(idx) || idx);
  }).sort((a,b)=>a-b);
  const hasExtraLimits = limits[0] > baseLimits[0] || limits[1] > baseLimits[1];
  return { pack, base, pool:request.pool, goals, limits, baseLimits, hasExtraLimits, itemLevel, byId, rows, floors, compactFloors, materialRules, revealRows,
    bloodforgedRules, compact,collapse,canonical,junkFamilyCount,keepFamilies,catalystRules,
    hidden: locked.map(r => r.index | DESECRATE), basis: basis.size === 1 ? [...basis][0] : 'mixed estimates',
    ruleVersion: LEDGER.ruleVersion + '/planner-2-r7' };
}

function hitMask(model, slots) {
  const hits = new Int8Array(model.goals.length);
  for (const slot of slots) {
    if (slot & MARK) continue;
    const g = model.rows[slot & ID].goal;
    if (g >= 0) hits[g]++;
  }
  return hits.reduce((mask,n,i) => n >= model.goals[i].count ? mask | (1 << i) : mask, 0);
}
function countBits(n) { let sum=0; for (;n;n &= n-1) sum++; return sum; }
function rootState(model, item) {
  if (!item) return { rarity:0, slots:[] };
  const rarity = ['normal','magic','rare'].indexOf(key(item.rarity));
  if(item.unmodifiable===true)fail('LOCKED_ITEM','This item cannot be changed.');
  if (rarity < 0 || item.corrupted || item.sanctified || item.mirrored || item.unidentified || item.isShortFormat ||
      item.unresolvedLines?.length || item.unreadLines?.length) fail('INPUT','Use an identified, unaltered full in-game copy.');
  if (!Array.isArray(item.mods) || item.mods.length > 8 ||
      (item.itemLevel != null && item.itemLevel !== model.itemLevel) ||
      (item.baseId != null && item.baseId !== model.base?.id && own(model.pack.bases, item.baseId) !== model.base)) fail('INPUT','Check that the pasted item matches the plan base.');
  const families = new Set();
  const slots = item.mods.map(m => {
    const side = SIDES.indexOf(m?.side);
    let i = model.byId.get(m?.id);
    const flagMark = ({normal:MARK,greater:MARK|MG,perfect:MARK|MP,upgrading:MARK|UP,blood:MARK|BLOOD})[m?.mark];
    if (m?.unrevealed && side >= 0) {
      const lordBit = ({ ulaman: 1 << 24, amanamu: 1 << 25, kurgal: 1 << 26 })[m?.lord] || 0;
      return model.hidden[side] | lordBit;
    }
    if (flagMark && side >= 0) {
      if ((flagMark & UP) && !i && m?.upgradedFromId) i = model.byId.get(m.upgradedFromId);
      i ||= model.hidden[side] & ID;
    }
    const row = model.rows[i];
    if (!row || row.side !== side || (row.virtual && !flagMark) || (m.mark && !flagMark) ||
        (!row.virtual && !flagMark && families.has(row.family))) fail('UNVERIFIED_ITEM','A pasted modifier could not be safely matched to this pool.');
    if (!row.virtual && !flagMark) families.add(row.family);
    const vialBit = (flagMark & BLOOD) && m.bloodmarkLord
      ? (model.bloodforgedRules?.find(r => key(r.vial) === key('Bloodvial of ' + m.bloodmarkLord))?.code || 0)
      : 0;
    return i | (m.fractured ? LOCK : 0) | (m.crafted ? CRAFT : 0) | (m.desecrated ? DESECRATE : 0) | (flagMark || 0) | vialBit;
  }).sort((a,b)=>a-b);
  const itemHasExtra = model.hasExtraLimits && (
    Array.isArray(item.limits)
      ? (item.limits[0] > model.baseLimits[0] || item.limits[1] > model.baseLimits[1])
      : SIDES.some((_, i) => slots.filter(s => model.rows[s & ID].side === i).length > model.baseLimits[i])
  );
  const activeLimits = itemHasExtra ? model.limits : model.baseLimits;
  if ((rarity===0 && slots.length) || (rarity===1 && slots.length>2) ||
      SIDES.some((_,i)=>slots.filter(s=>model.rows[s&ID].side===i).length>activeLimits[i]) ||
      (rarity===1 && SIDES.some((_,i)=>slots.filter(s=>model.rows[s&ID].side===i).length>1))) fail('INPUT','The copied item has conflicting modifier slots.');
  return { rarity: rarity | (itemHasExtra ? 8 : 0), slots };
}

module.exports = { FLOOR_DATA, LEDGER, rule, key, own, number, fail, floorRows, buildModel, hitMask, countBits,
  rootState, ID, LOCK, CRAFT, DESECRATE, MARK, UP, MG, MP, BLOOD, SIDES };

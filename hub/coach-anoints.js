'use strict';

const {notables}=require('./pricer-data/anoint-recipes.json');
// PoE 2 1.0 attribute and condition lines for anointable notables, keyed by the recipe's passive node ID.
const stats=require('./coach-anoint-stats-1_0.json');
const passiveLines=id=>stats[id] || [];
const byNodeId=new Map(Object.values(notables).map(({optionId,name})=>[Number(optionId),name]));
function bundledNotable(id) {
  const name=byNodeId.get(Number(id));
  return name ? {id:Number(id),name,stats:passiveLines(Number(id))} : null;
}

const list=value=>Array.isArray(value) ? value.slice(0,40) : [];
const key=name=>name.trim().replace(/[\u2018\u2019]/g,"'").replace(/\s+/g,' ').toLowerCase();

// A compact receipt may retain only one spelling of a mod field. Keep unknown names for proof checks.
function anoints(item) {
  const names=new Map();
  const add=row=>{
    const name=typeof row==='string' ? row : row?.name || row?.nodeName || row?.label || row?.skillName;
    // Numeric socket grants (Voices) do not allocate a notable.
    if (typeof name==='string' && name.trim() && name.length<=100 && !/^\s*(?:Allocates\s+)?\d+\b.*\bsockets?\b/i.test(name))
      names.set(key(name),name.trim());
  };
  for (const field of ['anointments','anointment','anoint','anointedPassive']) {
    const value=item?.[field];
    for (const row of Array.isArray(value)?list(value):[value]) add(row);
  }
  for (const field of ['mods','implicits','implicitMods','explicits','explicitMods','enchantMods','enchants',
    'craftedMods','fracturedMods','desecratedMods','sanctifiedMods','bloodmarkedMods','mutatedMods']) {
    for (const row of list(item?.[field])) {
      if (row?.enabled===false || row?.active===false) continue;
      const line=typeof row==='string'?row:row?.text || row?.description;
      if (typeof line!=='string' || line.length>200) continue;
      add(/^(?:\{enchant\}\s*)?Allocates\s+(.+?)(?:\s+\((?:implicit|explicit|enchant)\))?$/i.exec(line.trim())?.[1]);
    }
  }
  return [...names.values()];
}

function anointedPassives(items) {
  const nodes=new Map();
  for (const item of items) for (const name of anoints(item)) {
    const notable=notables[key(name)];
    const id=notable?.optionId;
    if (id && !nodes.has(id)) nodes.set(id,{id,name:notable.name,stats:passiveLines(id)});
  }
  return [...nodes.values()];
}

// Losing a copy on gear costs nothing if the tree or another retained item still grants the node.
function itemOnlyPassives(worn,slots,tree) {
  const grants=new Map();
  for (const slot of slots) {
    const item=worn[slot];
    if (!item || item.active===false || item.enabled===false || item.weaponSetActive===false && !slot.startsWith('weapon ')) continue;
    for (const node of anointedPassives([item])) {
      if (tree.some(row=>row.id ? Number(row.id)===node.id : row.name && key(row.name)===key(node.name))) continue;
      if (!grants.has(node.id)) grants.set(node.id,{...node,slots:[]});
      grants.get(node.id).slots.push(slot);
    }
  }
  return [...grants.values()];
}

module.exports={bundledNotable,anoints,anointedPassives,itemOnlyPassives};

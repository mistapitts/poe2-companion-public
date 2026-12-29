'use strict';

const levelTypes = require('./skill-level-types.json');

// The level-scaling category is only one tag. In particular, Melee alone
// does not establish a self-used attack (totems and defensive skills occur
// in that category as well). Add other known tags by exact skill name.
const additional = new Map();
function add(tag, names) {
  for (const name of names.split('|')) {
    if (!additional.has(name)) additional.set(name, []);
    additional.get(name).push(tag);
  }
}
add('Attack', 'mace strike|sword slash|dagger stab|quarterstaff strike|spear stab|armour breaker|boneshatter|cull the weak|earthquake|earthshatter|flicker strike|glacial cascade|hammer of the gods|ice strike|killing palm|leap slam|perfect strike|rolling slam|shattering palm|shield charge|siphoning strike|stampede|storm wave|sunder|supercharged slam|tempest flurry|vaulting impact|volcanic fissure|wave of frost|whirling assault|wind blast|lightning spear|spear throw|explosive spear|shield throw');
add('Bow', 'bow shot|detonating arrow|electrocuting arrow|escape shot|gas arrow|ice shot|lightning arrow|lightning rod|magnetic salvo|poisonburst arrow|rain of arrows|snipe|stormcaller arrow|tornado shot|vine arrow');
add('Crossbow', 'crossbow shot|armour piercing rounds|explosive shot|fragmentation rounds|galvanic rounds|hailstorm rounds|high velocity rounds|incendiary shot|permafrost bolts|rapid shot|shockburst shards|stormblast bolts');
add('Projectile', 'spark|ball lightning|fireball|firebolt|frostbolt|chaos bolt|essence drain|eye of winter|soulrend|bonestorm');
add('Totem', 'ancestral warrior totem|shockwave totem|spell totem|artillery ballista|siege ballista|dark effigy');
add('Curse', 'despair|elemental weakness|enfeeble|temporal chains|vulnerability');
add('Mark', "sniper's mark|voltaic mark|freezing mark|bloodhound's mark");
add('Aura', 'blasphemy|overwhelming presence|attrition|dread banner|war banner');
add('Attack', 'hand of chayula');
add('Meta', 'hand of chayula');
add('Warcry', 'intimidate|ancestral cry|fortifying cry|infernal cry|seismic cry|enduring cry');
add('Fire', 'fireball|firebolt|firestorm|flame wall|flameblast|incinerate|volcanic fissure|explosive shot|incendiary shot|detonating arrow|infernal cry');
add('Cold', 'ice strike|ice shot|ice nova|frostbolt|frost bomb|frost wall|glacial cascade|wave of frost|comet|eye of winter|permafrost bolts|freezing mark');
add('Lightning', 'spark|arc|ball lightning|orb of storms|lightning bolt|lightning conduit|lightning arrow|lightning rod|lightning spear|storm wave|tempest flurry|galvanic rounds|shockburst shards|voltaic mark');
add('Chaos', 'chaos bolt|contagion|essence drain|despair|hexblast|soulrend|dark effigy');
add('Physical', 'bone cage|bone blast|bonestorm|reap|exsanguinate|ethereal knives|vulnerability|shockwave totem');

function knownSkillTags(name) {
  const key = String(name || '').trim().toLowerCase();
  const tags = new Set(additional.get(key));
  if (tags.has('Bow') || tags.has('Crossbow')) tags.add('Attack');
  if (Object.hasOwn(levelTypes, key)) tags.add(levelTypes[key]);
  return [...tags];
}

// A compact distribution may omit the game catalog. Never infer spending
// from a skill name alone when its description is unavailable.
// This entry is absent from the compact catalog. Keep its charge use available offline.
const descriptions = new Map([['ice-tipped arrows', "This Skill's cooldown can be bypassed by expending a Frenzy Charge."]]);
const conditionNodes = new Map();
try {
  const { gems, nodes = [] } = require('../overlay/coach/catalog-1_0.json');
  for (const row of nodes) {
    if (row[1]==='Damage if Consumed Frenzy Charge')
      conditionNodes.set(Number(row[0]), {id:row[0],name:row[1],stats:row[7]});
  }
  for (const gem of gems) {
    const name = gem[0], type = gem[4], tags = gem[5], text = gem[11];
    for (const tag of [type, ...(tags || '').split(',')]) {
      if (tag?.trim()) add(tag.trim(), name.toLowerCase());
    }
    if (typeof text === 'string' && text.trim()) descriptions.set(name.toLowerCase(), text);
  }
} catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
}
function knownSkillDescription(name) {
  return descriptions.get(String(name || '').trim().toLowerCase()) || '';
}

module.exports = { knownSkillTags, knownSkillDescription, knownConditionNode:id=>conditionNodes.get(Number(id)) };

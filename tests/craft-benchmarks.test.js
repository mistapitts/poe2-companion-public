'use strict';

require('./helpers/isolated-env');

const test=require('node:test');
const assert=require('node:assert/strict');
const { performance }=require('node:perf_hooks');
const { solveCraft,stepCard,MEMORY_LIMIT }=require('../overlay/craft/craft-engine-core');
const { sampleRisk }=require('../overlay/craft/craft-mc');

// Prices from Blueprint ?2.6 are reference evidence, not claimed engine results.
// The frozen micro-pools below independently check deterministic replay and budget
// plumbing for each shape until the prototype's full approved weight/roll fixture is supplied.
const EXAMPLES=Object.freeze([
  {name:'Evasion boots',level:65,cls:'Boots',basePrice:2,budget:40,reference:40.2,goals:3,headMs:1500},
  {name:'Bow',level:82,cls:'Bows',basePrice:15,budget:5400,reference:1741,goals:4,headMs:4000},
  {name:'Energy shield body armour',level:82,cls:'Body Armours',basePrice:25,budget:20000,reference:15458,goals:5,headMs:1500},
]);
const FROZEN_HOUR=Date.parse('2026-12-26T15:00:00Z')/1000;
const FROZEN_COSTS=Object.freeze({
  'Orb of Transmutation':.12,'Orb of Augmentation':.20,'Regal Orb':.35,'Exalted Orb':1,
  'Greater Exalted Orb':6.1,'Fracturing Orb':16,'Incurable Hide':117,'Sanguine Iron':270,
});
function replayFixture(shape){
  const bases={base:{name:shape.name,cls:shape.cls,level:1,pool:'p',prefixes:3,suffixes:3}};
  const mods={}, goals=[];
  // Independent short family sets, with a lower band that takes up the same slot.
  for(let i=0;i<shape.goals;i++){
    const family='target'+i,side=i<3?'prefix':'suffix';
    const level=52+i;
    mods[family]={name:family,side,level,family,rolls:[[80,99]],lines:['+80 to test stat'],tags:[],from:'roll'};
    mods[family+'Low']={...mods[family],level:10,rolls:[[10,19]],lines:['+10 to test stat']};
    goals.push({side,families:[family],minLevel:level});
  }
  return {
    pack:{ schema:1,bases,mods,pools:{p:Object.keys(mods)} },
    request:{ baseId:'base',pool:'p',itemLevel:shape.level,goals,basePrice:shape.basePrice,
      budget:shape.budget,priceHour:FROZEN_HOUR,prices:FROZEN_COSTS },
  };
}
for(const shape of EXAMPLES)test('frozen synthetic benchmark: '+shape.name,()=>{
  const {request,pack}=replayFixture(shape);
  const t0=performance.now();
  const fast=solveCraft(request,{pack,coarse:true});
  const first=stepCard(fast);
  const firstMs=performance.now()-t0;
  assert.ok(first.click.use);
  assert.ok(firstMs<shape.headMs,'synthetic first card exceeded '+shape.headMs+' ms');
  const full=solveCraft(request,{pack,coarseX:fast.X});
  const again=solveCraft(request,{pack,coarseX:fast.X});
  assert.ok(full.X<=fast.X+1e-6);
  assert.equal(full.X,again.X);
  assert.equal(full.model.basis,'equal');
  const risk={trials:1600,seed:37};
  assert.deepEqual(sampleRisk(full,risk),sampleRisk(again,risk));
  assert.ok(full.stats.peakRss<MEMORY_LIMIT);
  // Lookup of an already solved first card; this does not benchmark Electron,
  // an arbitrary actual pasted item, or the full-size Blueprint pack.
  const t=performance.now();
  for(let i=0;i<100;i++)stepCard(full);
  assert.ok((performance.now()-t)/100<1);
  assert.ok(shape.reference>0);
});

test('real MIT craft-pack.json Cinched Boots ilvl 65 solves deterministically under 150 MB with the Public equal model', () => {
  const realPack = require('../hub/craft-data/craft-pack.json');
  const { createCraftWeights } = require('../overlay/craft/craft-weights');
  const [bootsId, boots] = Object.entries(realPack.bases).find(([, b]) => b.name === 'Cinched Boots');
  assert.ok(bootsId && boots);
  const famsFor = (re) => [...new Set(realPack.pools[boots.pool].map((id) => realPack.mods[id]).filter((m) => re.test(m.lines.join(' '))).map((m) => m.family))];
  const req = {
    baseId: bootsId, pool: boots.pool, itemLevel: 65, basePrice: 2, budget: 40, priceHour: FROZEN_HOUR,
    prices: {
      'Orb of Transmutation': 0.3, 'Greater Orb of Transmutation': 0.5,
      'Orb of Augmentation': 0.3, 'Greater Orb of Augmentation': 0.5,
      'Regal Orb': 0.8, 'Greater Regal Orb': 3.5, 'Orb of Alchemy': 1.4,
      'Exalted Orb': 1.0, 'Greater Exalted Orb': 6.1, 'Chaos Orb': 15,
      'Omen of Greater Exaltation': 4.3,
    },
    goals: [
      { side: 'prefix', families: famsFor(/increased Movement Speed/i), minLevel: 45 },
      { side: 'prefix', families: famsFor(/to maximum Life$/i).filter((f) => !/Hybrid|Armour|Evasion|EnergyShield/i.test(f)), minLevel: 44 },
      { side: 'suffix', families: famsFor(/to (?:Fire|Cold|Lightning) Resistance$/i), minLevel: 38 },
    ],
  };
  const eq = solveCraft(req, { pack: realPack, coarse: true });
  const again = solveCraft(req, { pack: realPack, weightProvider: createCraftWeights(), coarse: true });
  assert.equal(eq.model.basis, 'equal');
  assert.ok(eq.X > 0 && Number.isFinite(eq.X));
  assert.equal(eq.X,again.X);
  assert.ok(eq.stats.peakRss < MEMORY_LIMIT && again.stats.peakRss < MEMORY_LIMIT);
  assert.ok(process.resourceUsage().maxRSS*1024 < MEMORY_LIMIT, 'isolated process resident-memory peak exceeded the limit');
  assert.ok(stepCard(eq).click.use);
  assert.ok(stepCard(again).click.use);
});

module.exports={EXAMPLES,FROZEN_HOUR};

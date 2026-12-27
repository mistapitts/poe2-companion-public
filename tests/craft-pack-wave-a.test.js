'use strict';

require('./helpers/isolated-env');

const test = require('node:test');
const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const { parsePoe2Item, SHORT_ITEM_FORMAT_MESSAGE } = require('../hub/item-parser');
const { compileCraftPack, tiersForPool, verifyCraftPack, generatePack } = require('../scripts/build-craft-pack');
const { aggregate, aggregateCrafting, estimateCraftingPrices, estimateCraftingGold, createExchangeHistory,
  craftingPriceKey, finishedHour } = require('../hub/ggg-exchange-history');
const { CurrencyRatesClient } = require('../hub/currency');
const { createCraftWeights, buildCraftOfExileLink, buildModifiersCalcLink } = require('../overlay/craft/craft-weights');
const ledger = require('../hub/craft-data/rules-ledger.json');

const sep = '\n--------\n';
const item = (base, ...groups) => ['Item Class: Rings\nRarity: Rare\nFixture Ring\n' + base, 'Item Level: 80', ...groups].join(sep);
const paste = item('Gold Ring','{ Prefix Modifier "Stout" (Tier: 1) }\n+42(40-45) to maximum Life',
  '{ Suffix Modifier "of Fire" (Tier: 1) }\n+20(18-21)% to Fire Resistance');
const fixtures = {
  bases:{good:{name:'Gold Ring',release_state:'released',drop_level:12},
    hidden:{name:'Future Ring',release_state:'unreleased',drop_level:20},
    stout:{name:'Stout Crossbow',release_state:'released',drop_level:1},
    axe:{name:'Future Axe',release_state:'released',drop_level:1}},
  mods:{
    lifeA:{name:'Stout',text:'+(40-45) to maximum Life',required_level:40,stats:[{min:40,max:45}]},
    lifeB:{name:'Hale',text:'+(20-25) to maximum Life',required_level:20,stats:[{min:20,max:25}]},
    fire:{name:'of Fire',text:'+(18-21)% to Fire Resistance',required_level:10,stats:[{min:18,max:21}]},
  },
  byBase:{ Rings:{ ordinary:{bases:['good','hidden'],mods:{prefix:{Life:{lifeB:20,lifeA:40}},suffix:{Fire:{fire:10}}}} },
    Crossbows:{ old:{bases:['stout']} },'One Hand Axes':{ future:{bases:['axe']} } },
};
const verification={ bases:fixtures.bases, byBase:fixtures.byBase, baselineFamilies:['Life','Fire'], recommendable:['Greater Exalted Orb','Omen of Whittling'],
  approvedPastes:[paste], sentences:['Greater Transmutation has a 44 minimum.'] };

test('compiled synthetic pack is stable, keeps both sides, and computes higher-level tiers per pool', () => {
  const p = compileCraftPack(fixtures);
  assert.deepEqual(Object.keys(p.bases),['good']);
  const pool=p.bases.good.pool;
  assert.deepEqual({...tiersForPool(p,pool)},{ lifeA:1,lifeB:2,fire:1 });
  assert.equal(JSON.stringify(p),JSON.stringify(compileCraftPack(fixtures)));
  assert.equal(verifyCraftPack(p,verification),true);
  const oneSide=structuredClone(p);
  oneSide.pools[pool]=oneSide.pools[pool].filter(id=>id!=='fire');
  assert.throws(()=>verifyCraftPack(oneSide,verification),/both sides/);
});

test('the other five pack checks fail closed instead of accepting impossible, ambiguous or stale data', () => {
  const p=compileCraftPack(fixtures);
  const ambiguous=structuredClone(p), pool=ambiguous.bases.good.pool;
  ambiguous.mods.copy={...ambiguous.mods.lifeA};
  ambiguous.pools[pool].push('copy');
  assert.throws(()=>verifyCraftPack(ambiguous,verification),/Ambiguous clipboard identity/);
  const notReleased=structuredClone(p);
  notReleased.bases.hidden={...p.bases.good,name:'Future Ring'};
  assert.throws(()=>verifyCraftPack(notReleased,verification),/Unreleased/);
  assert.throws(()=>verifyCraftPack(p,{...verification,baselineFamilies:['Removed Family']}),/missing family/);
  assert.equal(verifyCraftPack(p,{...verification,baselineFamilies:['Removed Family'],removedFamilies:{'Removed Family':'Removed in approved fixture patch notes.'}}),true);
  assert.throws(()=>verifyCraftPack(p,{...verification,recommendable:['Invented Fixture Orb']}),/Missing price key/);
  assert.throws(()=>verifyCraftPack(p,{...verification,approvedPastes:[paste+sep+'{ Unknown fixture header }']}),/unread/);
  assert.throws(()=>verifyCraftPack(p,{...verification,sentences:['Use Orb of Scouring.']}),/Outdated/);
  assert.throws(()=>generatePack(),/No independently verified permission/);
  assert.deepEqual(ledger.rules.map(row=>row.id),Array.from({length:29},(_,i)=>'U'+(i+1)));
});

test('known and unknown Forgemarks retain side; Bloodmarks carry their named lord', () => {
  const rows = ['Forgemark','Upgrading Forgemark','Greater Forgemark','Perfect Forgemark','Bloodmarked by Rithva','Unverified Forgemark'];
  const result=parsePoe2Item(item('Gold Ring',...rows.map(text=>'{ Suffix Modifier "" (Tier: 1) }\n'+text+' \u2014 Unscalable Value')),{craftDetails:true});
  assert.deepEqual(result.mods.map(row=>row.forgemarkGrade),['normal','upgrading','greater','perfect','bloodmark','unknown']);
  assert.equal(result.mods[4].bloodmarkLord,'Rithva');
  assert.ok(result.mods.every(row=>row.affix==='suffix' && row.forgemark && !row.lockedForgemark));
  assert.equal(result.hasUnrevealedForgemark,true);
  assert.deepEqual(result.unreadLines,[]);
});

test('both hidden modifiers fill their exact sides, and a catalyst leaves Price Check values untouched', () => {
  const result=parsePoe2Item(item('Gold Ring','{ Prefix Modifier "Veiled" }\nDesecrated Prefix','{ Suffix Modifier "" }\nDesecrated Suffix',
    '{ Suffix Modifier "of Cold" (Tier: 2) \u2014 Resistance \u2014 20% Increased }\n+48(36-48)% to Cold Resistance'),{craftDetails:true});
  assert.deepEqual(result.mods.slice(0,2).map(row=>[row.affix,row.unrevealed,row.desecrated]),[['prefix',true,true],['suffix',true,true]]);
  assert.deepEqual([result.mods[2].value,result.mods[2].baseNumbers[0],result.mods[2].boostPct],[48,40,20]);
  assert.equal(result.mods[2].craftRollText,'+40(30-40)% to Cold Resistance');
  const price=parsePoe2Item(item('Gold Ring','{ Suffix Modifier "of Cold" (Tier: 2) ? Resistance ? 20% Increased }\n+48(36-48)% to Cold Resistance'));
  assert.equal(price.mods[0].value,48);
  assert.equal(price.mods[0].boostPct,undefined);
  assert.equal(result.isShortFormat,false);
  assert.deepEqual(result.unreadLines,[]);
});

test('unread lines remain visible without deleting legacy Price Check text', () => {
  const sample=item('Gold Ring','Unrecognized fixture clipboard','{ Unknown fixture header }',
    '{ Prefix Modifier "Stout" (Tier: 1) }');
  const result=parsePoe2Item(sample,{craftDetails:true});
  assert.deepEqual(result.unreadLines,['Unrecognized fixture clipboard','{ Unknown fixture header }','{ Prefix Modifier "Stout" (Tier: 1) }']);
  // Public already keeps the untagged line in the property section of a detailed copy.
  assert.ok(parsePoe2Item(sample).propertyLines.includes('Unrecognized fixture clipboard'));
  const short=parsePoe2Item(item('Gold Ring','+42 to maximum Life'),{craftDetails:true});
  assert.equal(short.isShortFormat,true);
  assert.equal(short.shortFormatMessage,SHORT_ITEM_FORMAT_MESSAGE);
  assert.equal(short.mods[0].value,42);
});

test('base prefixes, quality cap and additive named base/socket limits survive the parser fallback', () => {
  const plain=parsePoe2Item('Item Class: Rings\nRarity: Normal\nSuperior Exceptional Breach Ring'+sep+'Quality: +40%',{craftDetails:true});
  assert.deepEqual([plain.baseType,plain.superior,plain.exceptional,plain.maxQuality,plain.qualityHardCap],['Breach Ring',true,true,40,50]);
  const dusk=parsePoe2Item(item('Dusk Ring','+1 Prefix Modifier allowed (implicit)\n-1 Suffix Modifier allowed (implicit)',
    '+1 Suffix Modifier allowed (rune)'),{craftDetails:true});
  assert.deepEqual(dusk.affixLimits,{maxPrefixes:4,maxSuffixes:3});
  assert.deepEqual(parsePoe2Item(item('Penumbra Ring'),{craftDetails:true}).affixLimits,{maxPrefixes:5,maxSuffixes:1});
  assert.deepEqual(parsePoe2Item(item('Absent Amulet'),{craftDetails:true}).affixLimits,{maxPrefixes:2,maxSuffixes:2});
});

const league='Fixture League';
const row=(a,x,b,y)=>({league,volume_traded:{[a]:x,[b]:y},lowest_ratio:{[a]:0.0001},highest_ratio:{[a]:123456}});
test('official crafting rate uses volumes and bridge anchors, and the legacy catalog stays separate', () => {
  const rows=[
    row('chaos',10,'exalted',40),row('divine',2,'chaos',50),
    row('greater-exalted-orb',10,'divine',2),row('greater-exalted-orb',20,'exalted',100),
    row('ancient-rib',10,'chaos',200),row('unknown-fake-orb',10,'exalted',100),
    row('omen-of-corruption',1,'exalted',50),
  ];
  const byId=new Map(aggregateCrafting(rows,league).map(r=>[r.id,r]));
  assert.equal(byId.get('divine').ex,100);
  assert.equal(byId.get('greater-exalted-orb').ex,10);
  assert.equal(byId.get('greater-exalted-orb').units,30);
  assert.equal(byId.get('ancient-rib').ex,80);
  assert.ok(!byId.has('unknown-fake-orb') && !byId.has('omen-of-corruption'));
  assert.equal(aggregate(rows,league).chaosExaltedRate,4);
  assert.equal(craftingPriceKey('Greater Orb of Transmutation'),'greater-orb-of-transmutation');
});

const NOW=Date.parse('2026-12-27T11:00:00Z');
const last=finishedHour(NOW);
const snap=(back,ex,units=25)=>({hour:last-back*3600,rates:[{ id:'alch',name:'Orb of Alchemy',category:'Currency',ex,units }]});
test('hours produce the median/spread estimate, thin fallback, staleness and trend without using gold', () => {
  const quote=estimateCraftingPrices([snap(0,8),snap(1,2),snap(2,6),snap(24,4),snap(49,100)],{league,now:NOW})[0];
  assert.deepEqual([quote.ex,quote.sellEstimateEx,quote.buyEstimateEx,quote.units,quote.stale,quote.trend,quote.samples],[6,2,9,25,false,'rising',3]);
  const thin=estimateCraftingPrices([snap(0,2,19),snap(16,6)],{league,now:NOW})[0];
  assert.ok(thin.thin && thin.buyEstimateEx >= thin.high && thin.samples===2);
  assert.equal(estimateCraftingPrices([snap(4,10)],{league,now:NOW})[0].stale,true);
  assert.deepEqual(estimateCraftingPrices([snap(49,10)],{league,now:NOW}),[]);
  assert.deepEqual(estimateCraftingGold([{id:'exalted',quantity:2},{id:'chaos',quantity:1},{id:'divine',quantity:1},
    {id:'annul',quantity:1},{name:'Unknown material',quantity:1}]),{knownGold:2200,complete:false,unpriced:['Unknown material']});
});

test('only the crafting cache can retain a quote past 24 hours; unknown after 48 hours', async () => {
  let now=NOW, requests=0;
  const exchange=createExchangeHistory({now:()=>now,fetchImpl:async ()=>{
    requests++;
    return new Response(requests===1?JSON.stringify({markets:[row('chaos',2,'exalted',8)]}):null,{status:requests===1?200:404});
  }});
  assert.equal((await exchange.getCraftingRates(league)).rates.find(r=>r.id==='chaos').units,2);
  now+=25*3600000;
  assert.equal((await exchange.getCraftingRates(league)).rates.find(r=>r.id==='chaos').stale,true);
  await assert.rejects(exchange(league),/not been published/);
  now+=24*3600000;
  await assert.rejects(exchange.getCraftingRates(league),/not been published/);
});

test('Public currency client forwards only to the existing Craft quote method', async () => {
  const calls=[];
  const mock={getOfficialExchangeHistory:{getCraftingRates:(...args)=>{calls.push(args);return {source:'ggg',rates:[]};}}};
  assert.deepEqual(await CurrencyRatesClient.prototype.getCraftingRates.call(mock,league,{forceRefresh:false}),{source:'ggg',rates:[]});
  assert.deepEqual(calls,[[league,{forceRefresh:false}]]);
});

test('Public equal default reads no files; a local override and fixed human links work', () => {
  const reads=[];
  const fsImpl={statSync:()=>({isFile:()=>true,size:60}),readFileSync(file){
    assert.ok(file.endsWith('craft-user-weights.json'));
    reads.push(file);
    return JSON.stringify({schema:1,weights:{life:4}});
  }};
  assert.deepEqual(createCraftWeights({fsImpl}).resolve('life'),{weight:1,basis:'equal',estimated:true});
  assert.equal(reads.length,0);
  const local=createCraftWeights({userData:resolve('fixture'),fsImpl});
  assert.equal(local.resolve('life').basis,'user');
  assert.equal(local.resolve('life').weight,4);
  assert.equal(local.resolve('missing').basis,'equal');
  const link=new URL(buildCraftOfExileLink('Fixture +&',{includeItemText:true}));
  assert.equal(link.origin,'https://beta.craftofexile.com');
  assert.equal(link.searchParams.get('eimport'),'Fixture +&');
  assert.ok(!buildCraftOfExileLink('Fixture').includes('eimport'));
  assert.equal(buildModifiersCalcLink('Tower Shields'),'https://poe2db.tw/us/Tower_Shields#ModifiersCalc');
  assert.equal(buildModifiersCalcLink('../wrong'),null);
});

test('committed MIT craft-pack.json matches provenance SHA-256, passes pack invariants, and resolves bundled RePoE Metadata IDs', () => {
  const fs = require('node:fs');
  const { createHash } = require('node:crypto');
  const dataDir = resolve(__dirname, '../hub/craft-data');
  const packRaw = fs.readFileSync(resolve(dataDir, 'craft-pack.json'), 'utf8').replace(/\r\n/g, '\n');
  const noticeRaw = fs.readFileSync(resolve(dataDir, 'LICENSE_RePoE.txt'), 'utf8').replace(/\r\n/g, '\n');
  const prov = JSON.parse(fs.readFileSync(resolve(dataDir, 'craft-pack.provenance.json'), 'utf8'));
  const sha = (s) => createHash('sha256').update(s).digest('hex');
  assert.equal(sha(packRaw), prov.outputHashes['craft-pack.json']);
  assert.equal(sha(noticeRaw), prov.outputHashes['LICENSE_RePoE.txt']);

  const pack = JSON.parse(packRaw);
  assert.ok(Object.keys(pack.bases).length >= 1800, 'expected >= 1800 released craftable bases');
  assert.ok(Object.keys(pack.pools).length >= 70, 'expected >= 70 unique pools');
  assert.ok(Object.keys(pack.mods).length >= 1600, 'expected >= 1600 modifiers');
  for (const [poolId, modIds] of Object.entries(pack.pools)) {
    assert.ok(modIds.some((id) => pack.mods[id]?.side === 'prefix'), `${poolId} missing prefix`);
    assert.ok(modIds.some((id) => pack.mods[id]?.side === 'suffix'), `${poolId} missing suffix`);
  }
  const stale = ledger.staleRuleBlocklist.map((src) => new RegExp(src, 'i'));
  for (const mod of Object.values(pack.mods)) {
    for (const line of mod.lines) {
      assert.ok(!stale.some((re) => re.test(line)), `stale rule match in pack line: ${line}`);
    }
  }
  const ef = JSON.parse(fs.readFileSync(resolve(dataDir, 'essences-and-floors.json'), 'utf8'));
  assert.equal(ef.alloys.length, 13);
  assert.equal(ef.additionalMarkets.Breach.length, 13);
  assert.ok(Object.keys(ef.metadataBaseIds).length >= 200);
  // Verify bundled Metadata/Items/... crafting resolution via pinned RePoE crosswalk
  const metaRows = [
    row('Metadata/Items/Currency/CurrencyAddModToRare', 100, 'Metadata/Items/Currency/CurrencyRerollRare', 25),
    row('Metadata/Items/Currency/CurrencyAddModToRare3', 10, 'Metadata/Items/Currency/CurrencyAddModToRare', 5000),
  ];
  const byId = new Map(aggregateCrafting(metaRows, league).map((r) => [r.id, r]));
  assert.equal(byId.get('perfect-exalted-orb')?.ex, 500);
});

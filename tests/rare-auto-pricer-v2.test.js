'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/isolated-env');

const { parsePoe2Item, equipmentCategory, inferShieldCategoryFromBase, affixLimits } = require('../hub/item-parser');
const core = require('../hub/rare-auto-pricer');

const RATES = {
  exaltedConversionVerified: true,
  divineExaltedRate: 120,
  rates: [
    { name: 'Divine Orb', exaltedValue: 120 },
    { name: "Blacksmith's Whetstone", exaltedValue: 0.5 },
    { name: "Armourer's Scrap", exaltedValue: 0.5 },
    { name: "Arcanist's Etcher", exaltedValue: 5 },
    { name: "Artificer's Orb", exaltedValue: 2 },
    { name: 'Iron Rune', exaltedValue: 4 },
    { name: 'Greater Iron Rune', exaltedValue: 2 },
    { name: 'Orb of Extraction', exaltedValue: 10 },
    { name: 'Soul Core of Azcapa', exaltedValue: 60 },
    { name: 'Concentrated Liquid Suffering', exaltedValue: 50 },
    { name: 'Liquid Paranoia', exaltedValue: 15 },
    { name: 'Diluted Liquid Greed', exaltedValue: 5 },
    { name: 'Omen of Whittling', exaltedValue: 20 },
  ],
};

test('Deliverable 2: all 4 shield categories split cleanly + Forgemark/Cultivated/Runic Ward/affixLimits parsed', () => {
  assert.equal(equipmentCategory('Tower Shields'), 'armour.towershield');
  assert.equal(equipmentCategory('Crest Shields'), 'armour.crestshield');
  assert.equal(equipmentCategory('Targes'), 'armour.targe');
  assert.equal(equipmentCategory('Bucklers'), 'armour.buckler');
  assert.equal(equipmentCategory('Shields'), 'armour.shield');
  assert.equal(equipmentCategory('Shields', 'Painted Tower Shield'), 'armour.towershield');
  assert.equal(inferShieldCategoryFromBase('Polished Targe'), 'armour.targe');
  assert.equal(inferShieldCategoryFromBase('Ornate Buckler'), 'armour.buckler');
  assert.equal(inferShieldCategoryFromBase('Omen Crest Shield'), 'armour.crestshield');

  const forged = parsePoe2Item([
    'Item Class: Body Armours', 'Rarity: Rare', 'Marked Plate', 'Steel Plate',
    '--------', 'Runic Ward: 185', 'Armour: 420',
    '--------', 'Item Level: 82',
    '--------', 'Forgemark (Armour) (fractured)', 'Bloodmarked by Eldra',
    '+80 to maximum Life', '+1 Prefix Modifier allowed',
    '--------', 'Cultivated',
  ].join('\n'));
  assert.equal(forged.ward, 185);
  assert.equal(forged.defences.ward, 185);
  assert.equal(forged.cultivated, true);
  assert.equal(forged.hasLockedForgemark, true);
  assert.equal(forged.hasUnrevealedForgemark, true);
  assert.deepEqual(forged.forgemarkNames, ['Forgemark (Armour)', 'Bloodmarked by Eldra']);
  assert.deepEqual(affixLimits(forged), { maxPrefixes: 4, maxSuffixes: 3 });
});

test('Fix #8: MIT 1,002-family table loads, T1 strictly outweighs T8, stepped mods enforce exact floors, Runic Ward is disclosed not filtered', () => {
  const table = core.loadPricerModTable();
  assert.ok(table && table.summary.totalClassFamilies === 1002);
  assert.equal(table.specialIds.lockedForgemarkIds.length, 14);

  const t1Life = core.scoreModWithTable('Rings', { text: '+118 to maximum Life' });
  const t8Life = core.scoreModWithTable('Rings', { text: '+12 to maximum Life' });
  assert.ok(t1Life.weight > t8Life.weight * 5, `T1 (${t1Life.weight}) must strongly outweigh T8 (${t8Life.weight})`);

  const ms35 = core.scoreModWithTable('Boots', { text: '35% increased Movement Speed' });
  const ms15 = core.scoreModWithTable('Boots', { text: '15% increased Movement Speed' });
  assert.equal(ms35.stepped, true);
  assert.ok(ms35.weight > ms15.weight);

  const boots = parsePoe2Item([
    'Item Class: Boots', 'Rarity: Rare', 'Speed Greaves', 'Iron Greaves',
    '--------', 'Armour: 180', 'Runic Ward: 120',
    '--------', 'Item Level: 82', '--------',
    '35% increased Movement Speed', '+90 to maximum Life', '+40% to Fire Resistance',
  ].join('\n'));
  const plan = core.buildAutoPricePlan(boots, { category: 'armour.boots', currencyRates: RATES });
  const msFilter = plan.payload.query.stats.find((g) => g.type === 'and')?.filters.find((f) => f.value?.min === 35);
  assert.ok(msFilter, 'Stepped Movement Speed must send exact step floor min: 35 (never 0.82 * 35)');
  assert.equal(plan.payload.query.filters.equipment_filters.filters.ward, undefined, 'Must NOT send unconfirmed ward filter');
  const { disclosure } = core.describeAutoPriceSearch(boots, plan, plan.payload.query, 60);
  assert.ok(disclosure.notPriced.some((line) => /Runic Ward: 120/.test(line)));
});

test('Fix #3 & #4: Wands/Staves charge 0 Ex quality, cheapest Iron/Greater Iron Rune picked, locked Forgemark emits RED warning, desecrated/crafted left open', () => {
  const wand = parsePoe2Item([
    'Item Class: Wands', 'Rarity: Rare', 'Spell Wand', 'Attuned Wand',
    '--------', 'Quality: +0%', 'Sockets: S',
    '--------', 'Item Level: 82', '--------',
    '+3 to Level of all Spell Skills', '90% increased Spell Damage',
  ].join('\n'));
  const norm = core.normalizeProspectiveItem(wand, { currencyRates: RATES });
  assert.equal(norm.qualityGain, 0, 'Wands must have 0 quality upgrade cost');
  assert.ok(!norm.upgrades.some((u) => u.material === "Arcanist's Etcher"));
  const runeUp = norm.upgrades.find((u) => u.kind === 'rune');
  assert.equal(runeUp.material, 'Greater Iron Rune', 'Must pick cheaper Greater Iron Rune (2 Ex) over Iron Rune (4 Ex)');
  assert.equal(norm.upgradeCostEx, 2);

  // Plain rare leaves desecrated and crafted OPEN, sends corrupted/mirrored/sanctified/fractured_item = false + NOT locked forgemarks
  const plan = core.buildAutoPricePlan(wand, { category: 'weapon.wand', currencyRates: RATES });
  const misc = plan.payload.query.filters.misc_filters.filters;
  assert.equal(misc.corrupted.option, 'false');
  assert.equal(misc.mirrored.option, 'false');
  assert.equal(misc.sanctified.option, 'false');
  assert.equal(misc.fractured_item.option, 'false');
  assert.equal(misc.desecrated, undefined);
  assert.equal(misc.crafted, undefined);
  assert.equal(plan.payload.query.stats.find((g) => g.type === 'not')?.filters.length, 14);

  // Locked Forgemark on player's item caps confidence at RED with exact warning
  const lockedItem = parsePoe2Item([
    'Item Class: Rings', 'Rarity: Rare', 'Locked Loop', 'Sapphire Ring',
    '--------', 'Item Level: 82', '--------',
    'Forgemark (Jewellery) (fractured)', '+80 to maximum Life', '+40% to Fire Resistance',
  ].join('\n'));
  const lockedRows = Array.from({ length: 10 }, (_, i) => ({
    id: `l-${i}`, accountName: `s-${i}`, amount: 50, currency: 'exalted',
    indexed: new Date().toISOString(), isInstantBuyout: true, item: lockedItem,
  }));
  const priced = core.debiasAndPriceComparables(lockedItem, lockedRows, { currencyRates: RATES, queryMeta: { totalFound: 60 } });
  assert.equal(priced.confidence.level, 'red');
  assert.match(priced.confidence.reason, /This mark may never be revealed/);
});

test('Fix #9 & #11: verifySelfMatch clamps over-tight bounds, Choice Uniques eligible, Socket-Bound Aldur excluded & Orb of Extraction deducted', () => {
  const bow = parsePoe2Item([
    'Item Class: Bows', 'Rarity: Rare', 'Sharp Bow', 'Expert Dualstring Bow',
    '--------', 'Quality: +20%', 'Physical Damage: 100-200', 'Attacks per Second: 1.5',
    '--------', 'Item Level: 82', '--------', '120% increased Physical Damage',
  ].join('\n'));
  const overTight = {
    stats: [{ type: 'and', filters: [{ id: 'explicit.stat_1', value: { min: 999 } }] }],
    filters: { equipment_filters: { filters: { pdps: { min: 999 } } }, type_filters: { filters: { ilvl: { min: 95 } } } },
  };
  const check = core.verifySelfMatch(bow, overTight);
  assert.equal(check.ok, true);
  assert.ok(overTight.filters.equipment_filters.filters.pdps.min <= bow.pdps);
  assert.equal(overTight.filters.type_filters.filters.ilvl.min, 82);

  // Choice Uniques & changed Uniques eligible
  const rite = parsePoe2Item('Item Class: Charms\nRarity: Unique\nRite of Passage\nGolden Charm\n--------\nItem Level: 80');
  const prism = parsePoe2Item('Item Class: Jewels\nRarity: Unique\nPrism of Belief\nDiamond\n--------\nItem Level: 80\n--------\n+3 to Level of all Spark Skills');
  const corrUnique = parsePoe2Item('Item Class: Belts\nRarity: Unique\nHeadhunter\nHeavy Belt\n--------\nItem Level: 80\n--------\n+40 to maximum Life\n--------\nCorrupted');
  assert.equal(core.isAutoPriceEligible(prism), true);
  assert.equal(core.isAutoPriceEligible(corrUnique), true);
  assert.equal(core.isAutoPriceEligible(rite), false); // Charms excluded class

  // Socket-Bound Aldur's Legacy is NOT deducted; Soul Core of Azcapa deducts (60 - 10 Orb of Extraction) = 50 Ex
  assert.equal(core.isSpecialSocketable("Aldur's Legacy"), false);
  assert.equal(core.isSpecialSocketable('Soul Core of Azcapa'), true);
  const ring = parsePoe2Item('Item Class: Rings\nRarity: Rare\nMy Ring\nSapphire Ring\n--------\nItem Level: 82\n--------\n+80 to maximum Life\n+40% to Fire Resistance');
  const socketedRows = Array.from({ length: 4 }, (_, i) => ({
    id: `sc-${i}`, accountName: `s-${i}`, amount: 100, currency: 'exalted',
    indexed: new Date().toISOString(), isInstantBuyout: true,
    item: { ...ring, runeSockets: 1, filledRuneSockets: 1, runeSocketOccupancyKnown: true, socketables: ['Soul Core of Azcapa'] },
  }));
  const scRes = core.debiasAndPriceComparables(ring, socketedRows, { currencyRates: RATES, queryMeta: { totalFound: 10 } });
  assert.equal(scRes.band.fairMarketEx, 50, '100 Ex - (60 Ex Soul Core - 10 Ex Orb of Extraction) = 50 Ex');
});

test('Fix #10 & #13: 15% market-depth sampling, 72h old-listing ceiling, thin bounds, Mirrored no-price, and 4-tier confidence rubric', () => {
  const ids100 = Array.from({ length: 100 }, (_, i) => `id-${i}`);
  const sel = core.selectMarketDepthIds(ids100, 200);
  assert.equal(sel.targetRank, 30);
  assert.equal(sel.windowIds.length, 7);
  assert.equal(sel.cheapestIds.length, 3);
  assert.equal(sel.fetchIds.length, 10);

  // Guard ids.length when totalFound > 650 (capped at min(ids.length, 97))
  const selDeep = core.selectMarketDepthIds(ids100, 5000);
  assert.equal(selDeep.targetRank, 97);
  assert.equal(selDeep.fetchIds.length, 10);

  // 72h old-listing ceiling caps Likely price
  const ring = parsePoe2Item('Item Class: Rings\nRarity: Rare\nMy Ring\nSapphire Ring\n--------\nItem Level: 82\n--------\n+80 to maximum Life\n+40% to Fire Resistance');
  const nowMs = 1_800_000_000_000;
  const rows = [
    ...Array.from({ length: 7 }, (_, i) => ({
      id: `new-${i}`, accountName: `new-${i}`, amount: 100 + i * 2, currency: 'exalted',
      indexed: new Date(nowMs - 2 * 3600_000).toISOString(), isInstantBuyout: true, item: ring,
    })),
    {
      id: 'old-ceiling', accountName: 'old-seller', amount: 85, currency: 'exalted',
      indexed: new Date(nowMs - 96 * 3600_000).toISOString(), isInstantBuyout: true, item: ring,
    },
  ];
  const capped = core.debiasAndPriceComparables(ring, rows, {
    currencyRates: RATES,
    nowMs,
    queryMeta: { totalFound: 80, windowIds: rows.slice(0, 7).map((r) => r.id) },
  });
  assert.equal(capped.band.fairMarketEx, 85, '72h+ equal-or-better listing must cap Likely price at 85 Ex');
  assert.ok(capped.band.fastSellEx <= capped.band.fairMarketEx && capped.band.fairMarketEx <= capped.band.patientAskEx);

  // Mirrored item with no mirrored comparables -> "Mirrored, no price"
  const mirroredRing = parsePoe2Item('Item Class: Rings\nRarity: Rare\nMirror Loop\nSapphire Ring\n--------\nItem Level: 82\n--------\n+80 to maximum Life\n--------\nMirrored');
  const mirroredRes = core.debiasAndPriceComparables(mirroredRing, [], { currencyRates: RATES, nowMs });
  assert.equal(mirroredRes.available, false);
  assert.equal(mirroredRes.confidence.label, 'No price');
  assert.equal(mirroredRes.bounds.note, 'Mirrored, no price');
});

test('Fix #14 & #15: Unique hard ceiling caps fair price, soft note leaves fair untouched, and modifiable single-anoint omits anoint on first search', () => {
  const amulet = parsePoe2Item([
    'Item Class: Amulets', 'Rarity: Rare', 'Anointed Amulet', 'Gold Amulet',
    '--------', 'Item Level: 82', '--------',
    'Allocates Apocalypse (enchant)',
    '--------', '+90 to maximum Life', '+40% to Fire Resistance', '+35% to Cold Resistance',
  ].join('\n'));
  const plan = core.buildAutoPricePlan(amulet, { category: 'accessory.amulet', currencyRates: RATES });
  const hasEnchantInQuery = plan.payload.query.stats.some((g) => g.filters?.some((f) => f.id.startsWith('enchant.')));
  assert.equal(hasEnchantInQuery, false, 'Modifiable single-anoint amulet must omit anoint from first search');

  const recCost = core.resolveAnointRecipeCost('Apocalypse', RATES);
  assert.equal(recCost.costEx, 70, 'Apocalypse = 50 + 15 + 5 = 70 Ex');

  const rows = Array.from({ length: 8 }, (_, i) => ({
    id: `a-${i}`, accountName: `s-${i}`, amount: 200, currency: 'exalted',
    indexed: new Date().toISOString(), isInstantBuyout: true, item: amulet,
  }));
  const priced = core.debiasAndPriceComparables(amulet, rows, {
    currencyRates: RATES,
    queryMeta: { totalFound: 60 },
    uniqueCeilingIndex: [{
      name: 'Stronger Unique Amulet',
      category: 'accessory.amulet',
      priceEx: 150,
      listingCount: 40,
      isChoiceUnique: false,
      hasDrawback: false,
      stats: { life: 120, elementalRes: 100 },
    }],
  });
  assert.equal(priced.uniqueCeiling.type, 'hard');
  assert.equal(priced.band.fairMarketEx, 150, 'Hard Unique ceiling must cap fair price');
  assert.ok(priced.anointInfo && priced.anointInfo.canCheckAnoint === true);
  assert.match(priced.anointInfo.note, /Apocalypse: worth 0 to .* Not included\./);
});

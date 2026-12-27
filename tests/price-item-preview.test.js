'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
require('./helpers/isolated-env');

const {
  buildListingPreviewItem,
  extractSearchedCriteria,
  annotatePreviewHighlights,
  matchModifierLine,
  readBareStat,
} = require('../hub/preview-highlight');
const { parsePoe2Item } = require('../hub/item-parser');
const { Poe2TradeClient } = require('../hub/trade');

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('buildListingPreviewItem sanitizes markup, separates bonded/fractured/desecrated/explicit without duplicates, and computes totals', () => {
  const rawEntryItem = {
    name: '[Horror|Horror Loop]',
    typeLine: 'Sapphire Ring',
    baseType: 'Sapphire Ring',
    itemClass: 'Rings',
    ilvl: 82,
    frameType: 2,
    identified: true,
    corrupted: false,
    mirrored: false,
    fractured: true,
    desecrated: true,
    mutated: true,
    sockets: [{ group: 0 }, { group: 1 }],
    socketedItems: [
      { socket: 0, baseType: 'Iron Rune', frameType: 5 },
      { socket: 99, baseType: 'Granted Skill Gem', frameType: 4 },
    ],
    properties: [
      { name: '[Ring]', values: [], displayMode: 0 },
      { name: '[Quality]', values: [['+20%', 1]], displayMode: 0 },
      { name: '[Runic Ward]', values: [['140', 1]], displayMode: 0 },
      { name: '[Spirit]', values: [['55', 1]], displayMode: 0 },
    ],
    requirements: [{ name: 'Level', values: [['78', 0]], displayMode: 0 }],
    grantedSkills: [{ name: 'Grants Skill', values: [['Level 18 Spark', 0]], displayMode: 0 }],
    implicitMods: ['+28% to [Resistances|Cold Resistance]'],
    enchantMods: ['Allocates [Passive|Wild Storm]'],
    runeMods: ['+16% increased [Physical] Damage', 'Bonded: Gain 10% of Damage as Extra Cold Damage'],
    fracturedMods: ['+92 to [Life|maximum Life]'],
    desecratedMods: ['+38% to [Resistances|Fire Resistance]'],
    explicitMods: [
      '+92 to [Life|maximum Life]', // duplicate of fractured — must NOT appear twice!
      '+38% to [Resistances|Fire Resistance]', // duplicate of desecrated — must NOT appear twice!
      '+41% to [Resistances|Lightning Resistance]',
      '14% increased [Cast Speed]',
    ],
  };

  const preview = buildListingPreviewItem(rawEntryItem);
  assert.equal(preview.name, 'Horror Loop');
  assert.equal(preview.baseType, 'Sapphire Ring');
  assert.equal(preview.rarity, 'rare');
  assert.equal(preview.ilvl, 82);
  assert.equal(preview.fractured, true);
  assert.equal(preview.desecrated, true);
  assert.equal(preview.cultivated, true);
  assert.equal(preview.sockets.total, 2);
  assert.equal(preview.sockets.filled, 1);
  assert.equal(preview.sockets.items.length, 1);
  assert.equal(preview.sockets.items[0].name, 'Iron Rune');
  assert.equal(preview.totals.ward, 140);
  assert.equal(preview.totals.spirit, 55);
  assert.equal(preview.bondedMods.length, 1);
  assert.equal(preview.runeMods.length, 1);
  assert.equal(preview.fracturedMods.length, 1);
  assert.equal(preview.desecratedMods.length, 1);
  assert.equal(preview.explicitMods.length, 2, 'Duplicates from fractured/desecrated must not leak into explicitMods');
  assert.equal(preview.grantedSkills[0], 'Grants Skill: Level 18 Spark');
});

test('annotatePreviewHighlights highlights matched/partial direct stats, pseudo totals without conditional leakage, and equipment criteria', () => {
  const statsIndex = new Map([
    ['+#% total elemental resistance', [{ id: 'pseudo.pseudo_total_elemental_resistance', text: '+#% total Elemental Resistance', type: 'pseudo' }]],
    ['+# to maximum life', [{ id: 'explicit.stat_life', text: '+# to maximum Life', type: 'explicit' }]],
    ['#% increased cast speed', [{ id: 'explicit.stat_cast', text: '#% increased Cast Speed', type: 'explicit' }]],
  ]);
  const query = {
    stats: [
      { type: 'and', filters: [{ id: 'explicit.stat_life', value: { min: 80 } }] },
      {
        type: 'count',
        value: { min: 1 },
        filters: [
          { id: 'pseudo.pseudo_total_elemental_resistance', value: { min: 70 } },
          { id: 'explicit.stat_cast', value: { min: 15 } },
        ],
      },
      { type: 'not', filters: [{ id: 'fractured.forgemarked|1' }] },
    ],
    filters: {
      equipment_filters: { filters: { spirit: { min: 50 } } },
      type_filters: { filters: { ilvl: { min: 80 } } },
    },
  };

  const criteria = extractSearchedCriteria({ query, statsIndex });
  assert.equal(criteria.length, 5);
  assert.equal(criteria.find((c) => c.id === 'explicit.stat_life').role, 'defining');
  assert.equal(criteria.find((c) => c.id === 'explicit.stat_cast').role, 'supporting');
  assert.equal(criteria.some((c) => c.id === 'fractured.forgemarked|1'), false, 'NOT filters must not be positive highlight criteria');

  const preview = buildListingPreviewItem({
    name: 'Test Loop',
    typeLine: 'Sapphire Ring',
    baseType: 'Sapphire Ring',
    ilvl: 82,
    frameType: 2,
    properties: [{ name: 'Spirit', values: [['55', 1]], displayMode: 0 }],
    explicitMods: [
      '+90 to maximum Life',
      '+40% to Fire Resistance',
      '+35% to Cold Resistance',
      '+25% to Fire Resistance while on Low Life', // conditional — must NOT be highlighted for bare pseudo!
      '+3% to Maximum Fire Resistance', // max res — must NOT be highlighted for bare pseudo!
      'Minions have +40% to Fire Resistance', // minion — must NOT be highlighted!
      '12% increased Cast Speed', // below searched min 15 -> partial!
    ],
  });

  annotatePreviewHighlights(preview, criteria);

  const byText = (txt) => preview.explicitMods.find((m) => m.text === txt);
  assert.equal(byText('+90 to maximum Life').matchState, 'matched');
  assert.equal(byText('+40% to Fire Resistance').matchState, 'matched');
  assert.equal(byText('+35% to Cold Resistance').matchState, 'matched');
  assert.equal(byText('+25% to Fire Resistance while on Low Life').matchState, 'none');
  assert.equal(byText('+3% to Maximum Fire Resistance').matchState, 'none');
  assert.equal(byText('Minions have +40% to Fire Resistance').matchState, 'none');
  assert.equal(byText('12% increased Cast Speed').matchState, 'partial');
  assert.match(byText('12% increased Cast Speed').matchLabel, /Rolled 12%/);

  assert.equal(preview.properties.find((p) => p.propKey === 'spirit').matchState, 'matched');
  assert.equal(preview.ilvlMatch.matchState, 'matched');
  assert.equal(preview.alignment.matchedCount, 4);
  assert.equal(preview.alignment.totalCriteria, 5);
  assert.equal(preview.alignment.missingLabels.length, 1);
  assert.match(preview.alignment.missingLabels[0], /Cast Speed/);

  // Verify matcher helpers directly
  assert.equal(readBareStat('+25% to Fire Resistance while on Low Life'), null);
  assert.equal(readBareStat('+3% to Maximum Fire Resistance'), null);
  assert.deepEqual(matchModifierLine('Adds # to # Fire Damage', 'Adds 10 to 20 Fire Damage'), { value: 15 });
});

test('Zero-extra-API previewItem and searchedCriteria are attached on BOTH manual search() and autoPriceItem()', async (t) => {
  const client = new Poe2TradeClient(tempDir(t, 'poe2-preview-'));
  client._writeCache('items', [{ id: 'accessory', entries: [{ type: 'Sapphire Ring' }] }]);
  client._writeCache('stats', [{
    id: 'explicit',
    entries: [
      { id: 'explicit.stat_123', text: '+# to maximum Life' },
      { id: 'explicit.stat_456', text: '+#% to Fire Resistance' },
    ],
  }]);

  const entries = Array.from({ length: 8 }, (_, i) => ({
    id: `l-${i}`,
    listing: {
      indexed: new Date(Date.now() - 3600_000).toISOString(),
      price: { type: '~b/o', amount: 20 + i, currency: 'exalted' },
      account: { name: `seller-${i}`, online: {} },
      fee: 450,
    },
    item: {
      frameType: 2,
      identified: true,
      itemClass: 'Rings',
      name: `Ring ${i}`,
      typeLine: 'Sapphire Ring',
      baseType: 'Sapphire Ring',
      ilvl: 82,
      explicitMods: ['+85 to maximum Life', '+42% to Fire Resistance'],
    },
  }));

  let fetchCount = 0;
  client._fetchJson = async (url, options, controls) => {
    fetchCount += 1;
    if (url.includes('/search/poe2/')) {
      controls?.onAttempt?.();
      return { id: 'q-preview', total: 60, result: entries.map((e) => e.id) };
    }
    if (url.includes('/fetch/')) {
      return { result: entries };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const ring = parsePoe2Item([
    'Item Class: Rings', 'Rarity: Rare', 'My Ring', 'Sapphire Ring',
    '--------', 'Item Level: 82', '--------',
    '+85 to maximum Life', '+42% to Fire Resistance',
  ].join('\n'));

  // 1. Auto-price path: strictly 1 search + 1 fetch (2 total calls), previewItem annotated on every comparable
  const autoRes = await client.autoPriceItem(ring, {
    league: 'Conquerors of Wraeclast',
    currencyRates: { exaltedConversionVerified: true, divineExaltedRate: 120, rates: [] },
  });
  assert.equal(fetchCount, 2);
  assert.ok(autoRes.comparables.length >= 3);
  assert.ok(Array.isArray(autoRes.searchedCriteria) && autoRes.searchedCriteria.length >= 2);
  const compPreview = autoRes.comparables[0].previewItem;
  assert.ok(compPreview);
  assert.equal(compPreview.baseType, 'Sapphire Ring');
  assert.ok(compPreview.explicitMods.some((m) => m.matchState === 'matched'));
  assert.ok(compPreview.alignment.matchedCount >= 2);

  // 2. Manual search path: strictly 1 search + 1 fetch (2 more calls), previewItem + searchedCriteria + priceSummary attached
  const matched = await client.matchItemMods(ring);
  const manualRes = await client.search({
    league: 'Conquerors of Wraeclast',
    parsedItem: matched,
    selectedMods: matched.mods.map((m) => ({ ...m, enabled: true, min: m.suggestedMin })),
    divineExaltedRate: 120,
  });
  assert.equal(fetchCount, 4);
  assert.ok(Array.isArray(manualRes.searchedCriteria) && manualRes.searchedCriteria.length >= 2);
  assert.ok(manualRes.priceSummary && manualRes.priceSummary.likelyPriceEx > 0);
  const listPreview = manualRes.listings[0].previewItem;
  assert.ok(listPreview);
  assert.ok(listPreview.explicitMods.some((m) => m.matchState === 'matched'));
  assert.equal(listPreview.alignment.matchedCount, manualRes.searchedCriteria.length);
});

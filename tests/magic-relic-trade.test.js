const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
require('./helpers/isolated-env');
const { parsePoe2Item } = require('../hub/item-parser');
const { Poe2TradeClient, buildSellerListingTradeUrl } = require('../hub/trade');
const { analyzeBuild } = require('../hub/pob-parser');

const MAGIC_RELIC_ADV = `Item Class: Relics
Rarity: Magic
Revitalising Amphora Relic
--------
Item Level: 24
--------
{ Prefix Modifier "Revitalising" (Tier: 5) }
19(16-20)% increased Honour restored
--------
Place this item on the Relic Altar at the start of the Trial of the Sekhemas`;

const MAGIC_RELIC_PLAIN = `Item Class: Relics
Rarity: Magic
Revitalising Amphora Relic of Preservation
--------
Item Level: 24
--------
19% increased Honour restored
10% increased Movement Speed
--------
Place this item on the Relic Altar at the start of the Trial of the Sekhemas`;

test('parsePoe2Item strips Magic prefix from Ctrl+Alt+C Relic baseType and skips Relic Altar instructions', () => {
  const parsed = parsePoe2Item(MAGIC_RELIC_ADV);
  assert.ok(parsed);
  assert.equal(parsed.rarity, 'Magic');
  assert.equal(parsed.itemClass, 'Relics');
  assert.equal(parsed.displayName, 'Revitalising Amphora Relic');
  assert.equal(parsed.baseType, 'Amphora Relic');
  assert.equal(parsed.itemLevel, 24);
  assert.equal(parsed.mods.length, 1);
  assert.equal(parsed.mods[0].text, '19% increased Honour restored');
  assert.equal(parsed.mods[0].template, '#% increased Honour restored');
});

test('Poe2TradeClient resolves plain Ctrl+C Magic baseTypes via items catalog and prefers sanctum stats on Relics', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-relic-test-'));
  try {
    const trade = new Poe2TradeClient(tmpDir);
    trade._writeCache('items', [
      { id: 'sanctum', entries: [{ type: 'Amphora Relic' }, { type: 'Urn Relic' }] },
      { id: 'weapon', entries: [{ type: 'Expert Dualstring Bow' }, { type: 'Shortbow' }] },
    ]);
    trade._writeCache('stats', [
      {
        id: 'explicit',
        entries: [{ id: 'explicit.stat_2250533757', text: '#% increased Movement Speed', type: 'explicit' }],
      },
      {
        id: 'sanctum',
        entries: [
          { id: 'sanctum.stat_1583320325', text: '#% increased Honour restored', type: 'sanctum' },
          { id: 'sanctum.stat_1416455556', text: '#% increased Movement Speed', type: 'sanctum' },
        ],
      },
    ]);

    const parsed = parsePoe2Item(MAGIC_RELIC_PLAIN);
    assert.equal(parsed.mods.length, 2);
    const enriched = await trade.matchItemMods(parsed);
    assert.equal(enriched.baseType, 'Amphora Relic');
    assert.equal(enriched.displayName, 'Revitalising Amphora Relic of Preservation');
    assert.equal(enriched.mods[0].tradeStatId, 'sanctum.stat_1583320325');
    assert.equal(enriched.mods[1].tradeStatId, 'sanctum.stat_1416455556');

    const bowRes = await trade.resolveCanonicalBaseType({
      itemClass: 'Bows',
      rarity: 'Magic',
      baseType: 'Superior Cruel Expert Dualstring Bow of the Lynx',
    });
    assert.equal(bowRes.matched, true);
    assert.equal(bowRes.baseType, 'Expert Dualstring Bow');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Poe2TradeClient.search resolves unstripped Magic baseType from older clients and falls back to category when unknown', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-relic-search-'));
  try {
    const trade = new Poe2TradeClient(tmpDir);
    trade._writeCache('items', [
      { id: 'sanctum', entries: [{ type: 'Amphora Relic' }] },
    ]);

    const capturedPayloads = [];
    trade._fetchJson = async (url, opts) => {
      if (url.includes('/search/')) {
        capturedPayloads.push({ url, body: JSON.parse(opts.body) });
        return { id: 'q_test', total: 0, result: [] };
      }
      return { result: [] };
    };

    await trade.search({
      league: 'Conquerors of Wraeclast',
      parsedItem: {
        itemClass: 'Relics',
        rarity: 'Magic',
        baseType: 'Revitalising Amphora Relic',
      },
      selectedMods: [{ tradeStatId: 'sanctum.stat_1583320325', min: 15, enabled: true }],
      options: { matchBaseType: true, onlineOnly: true },
    });

    assert.equal(capturedPayloads.length, 1);
    assert.match(capturedPayloads[0].url, /\/search\/poe2\/Conquerors%20of%20Wraeclast$/);
    assert.equal(capturedPayloads[0].body.query.type, 'Amphora Relic');

    await trade.search({
      league: 'Conquerors of Wraeclast',
      parsedItem: {
        itemClass: 'Relics',
        rarity: 'Magic',
        baseType: 'Totally Unknown Future Relic Name',
      },
      selectedMods: [],
      options: { matchBaseType: true, onlineOnly: true },
    });

    assert.equal(capturedPayloads.length, 2);
    assert.equal(capturedPayloads[1].body.query.type, undefined);
    assert.equal(capturedPayloads[1].body.query.filters.type_filters.filters.category.option, 'sanctum.relic');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('parsePoe2Item parses 1.0 Forgemark currency cleanly without fake EXP mod rows', () => {
  const forgemark = `Item Class: Stackable Currency
Rarity: Currency
Crimson Leather
--------
Stack Size: 1/20
Maximum Item Level: 35
--------
Apply an Upgrading Forgemark to a modifier of your choice on an Armour or Belt, allowing you to upgrade the tier of the modifier at the Reforging Bench`;
  const parsed = parsePoe2Item(forgemark);
  assert.ok(parsed);
  assert.equal(parsed.baseType, 'Crimson Leather');
  assert.equal(parsed.stackSize, '1/20');
  assert.equal(parsed.mods.length, 0);
});

test('buildSellerListingTradeUrl encodes native PoE 2 Trade token filtered by Seller Account', () => {
  const url = buildSellerListingTradeUrl({
    league: 'Conquerors of Wraeclast',
    baseQuery: { status: { option: 'online' }, type: 'Crimson Leather', filters: {} },
    accountName: 'aznelven#1747',
  });
  assert.match(url, /^https:\/\/www\.pathofexile\.com\/trade2\/search\/poe2\/Conquerors%20of%20Wraeclast\/H4sI/);
  const token = url.split('/').pop();
  const decoded = JSON.parse(zlib.gunzipSync(Buffer.from(token.replace(/-/g, '+').replace(/_/g, '/'), 'base64')).toString('utf8'));
  assert.equal(decoded.status.option, 'any');
  assert.equal(decoded.type, 'Crimson Leather');
  assert.equal(decoded.filters.trade_filters.filters.account.input, 'aznelven#1747');
});

test('analyzeBuild excludes Withered/Poison/CastSpeed runes from Lightning Spear and includes Withered rune for Wither builds', () => {
  const spearBuild = {
    level: 22,
    className: 'Huntress',
    mainSkillName: 'Lightning Spear',
    skills: [{ enabled: true, activeSkill: { name: 'Lightning Spear' }, supports: [{ name: 'Innervate' }] }],
    equipped: {
      'Weapon 1': { baseType: 'Winged Spear', mods: ['Adds 1 to 50 Lightning Damage'] },
    },
    stats: { life: 372, energyShield: 114, spirit: 1, fireRes: 11, coldRes: 47, lightningRes: 8, chaosRes: 0 },
  };
  const spearAnalysis = analyzeBuild(spearBuild, { focusTick: 1 });
  const spearRuneNames = (spearAnalysis.recommendedExpeditionRunes || []).map((r) => r.name);
  assert.ok(spearRuneNames.some((n) => n.includes('Rune of Spring')), 'Should recommend Lightning Spear shock rune');
  assert.ok(!spearRuneNames.some((n) => n.includes('Rune of Draining')), 'Must NOT recommend Withered Magnitude to Lightning Spear');
  assert.ok(!spearRuneNames.some((n) => n.includes('Rune of Cruelty')), 'Must NOT recommend DoT Cruelty to Lightning Spear');
  assert.ok(!spearRuneNames.some((n) => n.includes('Rune of Spinning')), 'Must NOT recommend Cast Speed to Lightning Spear');
  assert.ok(!spearRuneNames.some((n) => n.includes('Tacati')), 'Must NOT recommend Poison/ChaosRes Tacati to lvl 22 non-Poison Spear');
  assert.ok((spearAnalysis.recommendedExpeditionRunes || []).every((r) => !/Compatible with your/i.test(r.matchReason || '')));

  const witherBuild = {
    level: 72,
    className: 'Witch',
    mainSkillName: 'Essence Drain',
    skills: [
      { enabled: true, activeSkill: { name: 'Essence Drain' }, supports: [] },
      { enabled: true, activeSkill: { name: 'Withering Presence' }, supports: [] },
    ],
    equipped: {
      'Weapon 1': { baseType: 'Withered Wand', mods: ['+2 to Level of all Chaos Spell Skills'] },
    },
    stats: { life: 1400, energyShield: 900, spirit: 100, fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 10 },
  };
  const witherAnalysis = analyzeBuild(witherBuild, { focusTick: 4 });
  const draining = (witherAnalysis.recommendedExpeditionRunes || []).find((r) => r.name.includes('Rune of Draining'));
  assert.ok(draining, 'Chaos/Wither build should receive Fenumus Rune of Draining');
  assert.match(draining.matchReason, /Withered/i);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { parsePoe2Item } = require('../hub/item-parser');
const { Poe2TradeClient } = require('../hub/trade');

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

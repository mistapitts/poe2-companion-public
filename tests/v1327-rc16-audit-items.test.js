'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const zlib = require('node:zlib');
const isolated = require('./helpers/isolated-env');

const { parsePoe2Item } = require('../hub/item-parser');
const { CurrencyRatesClient } = require('../hub/currency');
const { Poe2TradeClient } = require('../hub/trade');

const LEAGUE = 'Fixture League';
const SEP = '--------';
const tempDir = (name) => fs.mkdtempSync(path.join(isolated.root, `audit-items-${name}-`));
const itemText = (head, ...sections) => [head, ...sections].map((lines) => [].concat(lines).join('\n')).join(`\n${SEP}\n`);

test('RC16 an augment without "Rune" in its name gets its poe.ninja price', async () => {
  const lists = { Runes: ["Serle's Triumph"], SoulCores: ["Jiquani's Thesis"], Idols: [] };
  const client = new CurrencyRatesClient(tempDir('ninja'), {
    fetchImpl: async (address) => {
      const names = lists[new URL(address).searchParams.get('type')] || [];
      return Response.json({ core: { primary: 'exalted', rates: { divine: 0.005 } }, items: names.map((name) => ({ id: name, name })), lines: names.map((name) => ({ id: name, primaryValue: 30 })) });
    },
  });
  for (const name of ["Serle's Triumph", "Jiquani's Thesis"]) {
    const item = parsePoe2Item(itemText(['Item Class: Augment', 'Rarity: Currency', name], 'Stack Size: 1/10', 'Place into an empty Augment Socket.'));
    const price = await client.lookupItem(LEAGUE, item.baseType, item.itemClass, item.gemLevel, item.rarity, item.baseType);
    assert.equal(price?.exaltedValue, 30, name);
  }
});

test('RC16 a Reliquary Key is not marked as foil, and the link to a listing searches for the key', async (t) => {
  const KEY = 'Twilight Reliquary Key';
  t.mock.method(globalThis, 'fetch', async (address) => {
    if (address.includes('/data/')) return Response.json({ result: [{ id: 'map', entries: [{ type: KEY }] }] });
    if (address.includes('/search/')) return Response.json({ id: 'query', total: 1, result: ['one'] });
    return Response.json({ result: [{
      id: 'one',
      listing: { indexed: new Date().toISOString(), price: { type: '~b/o', amount: 20, currency: 'exalted' }, account: { name: 'seller', online: {} } },
      item: { frameType: 0, rarity: 'Normal', name: '', typeLine: KEY, baseType: KEY, identified: true },
    }] });
  });
  const item = parsePoe2Item(itemText(['Item Class: Vault Keys', 'Rarity: Normal', KEY], 'Opens a door in the Twilight Reliquary.'));
  const { listings: [listing] } = await new Poe2TradeClient(tempDir('key')).search({ league: LEAGUE, parsedItem: item });
  assert.equal(listing.isFoil, false);
  const query = JSON.parse(zlib.gunzipSync(Buffer.from(listing.sellerTradeUrl.split('/').at(-1), 'base64url')).toString());
  assert.equal(query.type, KEY);
});

test('RC16 a Trade site that keeps silent ends the search with a message', { timeout: 10_000 }, async (t) => {
  const stat = { id: 'explicit.stat_1', text: '# to maximum Life', type: 'explicit' };
  const answers = {
    stats: { result: [{ id: 'explicit', entries: [stat] }] }, items: { result: [{ id: 'accessory', entries: [{ type: 'Gold Ring' }] }] }, search: { id: 'query', total: 1, result: ['one'] },
  };
  let silent = '';
  t.mock.method(globalThis, 'fetch', (address, { signal }) => {
    const kind = /\/(stats|items|search|fetch)\b/.exec(new URL(address).pathname)[1];
    if (kind !== silent) return Promise.resolve(Response.json(answers[kind]));
    return new Promise((_resolve, reject) => {
      const waiting = setTimeout(reject, 8000, new Error('nobody gave up'));
      signal?.addEventListener('abort', () => { clearTimeout(waiting); reject(signal.reason); });
    });
  });
  const ring = parsePoe2Item(itemText(['Item Class: Rings', 'Rarity: Rare', 'Doom Loop', 'Gold Ring'], 'Item Level: 80', '+50 to maximum Life'));
  const ask = async (kind, name) => {
    silent = kind;
    const client = new Poe2TradeClient(tempDir(`silent-${kind}`), { answerTimeoutMs: 30 });
    return name === 'search' ? client.search({ league: LEAGUE, parsedItem: ring }) : client.autoPriceItem(ring, { league: LEAGUE });
  };
  for (const name of ['search', 'autoPriceItem']) {
    for (const kind of ['search', 'fetch']) await assert.rejects(ask(kind, name), /PoE 2 Trade did not answer in time/, `${name}, ${kind}`);
  }
  // Without the list of base types the search itself still goes out.
  answers.search = { id: 'query', total: 0, result: [] };
  assert.equal((await ask('items', 'search')).total, 0);
  assert.equal((await ask('stats', 'autoPriceItem')).queryMeta.totalFound, 0);
});

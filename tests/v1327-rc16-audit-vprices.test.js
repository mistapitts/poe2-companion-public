'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const isolated = require('./helpers/isolated-env');

const { parsePoe2Item } = require('../hub/item-parser');
const { Poe2TradeClient } = require('../hub/trade');

const LEAGUE = 'Test League';
const LIFE = '+80 to maximum Life';
const FIRE = '+40% to Fire Resistance';
const STATS = [{ id: 'explicit', entries: [
  { id: 'explicit.stat_3299347043', text: '# to maximum Life', type: 'explicit' },
  { id: 'explicit.stat_3372524247', text: '#% to Fire Resistance', type: 'explicit' },
] }];
const newClient = (name) => new Poe2TradeClient(fs.mkdtempSync(path.join(isolated.root, `vprices-${name}-`)));
const item = (itemClass, rarity, names, ...sections) => parsePoe2Item(
  [`Item Class: ${itemClass}`, `Rarity: ${rarity}`, ...names, ...sections.flatMap((lines) => ['--------', ...lines])].join('\n'), { craftDetails: true });
const ring = (...lines) => item('Rings', 'Rare', ['Fixture Name', 'Sapphire Ring'], ['Item Level: 80'], lines);

function listing(id, amount, details = {}) {
  return {
    id,
    listing: { indexed: new Date().toISOString(), price: { type: '~b/o', amount, currency: 'exalted' }, account: { name: `seller-${id}`, online: {} }, fee: 100 },
    item: { frameType: 2, identified: true, name: 'Listed Name', typeLine: 'Sapphire Ring', baseType: 'Sapphire Ring', ilvl: 80, explicitMods: [LIFE, FIRE], ...details },
  };
}

/** Stands in for the Trade site: it knows the given base types and applies the Yes/No filters for the state of an item. */
function tradeSite(t, baseTypes, market = []) {
  const searches = [];
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    const { hostname, pathname } = new URL(url);
    assert.equal(hostname, 'www.pathofexile.com');
    if (pathname.endsWith('/data/stats')) return Response.json({ result: STATS });
    if (pathname.endsWith('/data/items')) return Response.json({ result: [{ id: 'any', entries: baseTypes.map((type) => ({ type })) }] });
    if (pathname.includes('/fetch/')) {
      const ids = pathname.split('/fetch/')[1].split(',');
      return Response.json({ result: ids.map((id) => market.find((entry) => entry.id === id)) });
    }
    const { query } = JSON.parse(options.body);
    searches.push(query);
    const wanted = query.filters.misc_filters?.filters || {};
    const found = market.filter((entry) => Object.entries({ desecrated: 'desecrated', fractured_item: 'fractured', sanctified: 'sanctified' })
      .every(([filter, field]) => !wanted[filter] || String(entry.item[field] === true) === wanted[filter].option));
    return Response.json({ id: 'query', total: found.length, result: found.map((entry) => entry.id) });
  });
  return searches;
}

test('RC16 an ordinary rare gets an automatic price although the cheapest listings are desecrated, fractured or sanctified', async (t) => {
  const inState = {
    desecrated: { desecrated: true, explicitMods: [LIFE, { description: FIRE, flags: { desecrated: true } }] },
    fractured: { fractured: true, explicitMods: [LIFE], fracturedMods: [FIRE] },
    sanctified: { sanctified: true },
  };
  for (const [state, details] of Object.entries(inState)) {
    const market = [
      ...Array.from({ length: 10 }, (_, i) => listing(`${state}${i}`, 10 + i, details)),
      ...Array.from({ length: 6 }, (_, i) => listing(`ordinary${i}`, 30 + i)),
    ];
    tradeSite(t, ['Sapphire Ring'], market);
    const priceOf = async (own) => (await newClient(state).autoPriceItem(own, { league: LEAGUE })).band.fairMarketEx;
    assert.equal(await priceOf(ring(LIFE, FIRE)), 32, state);
    assert.equal(await priceOf(ring(LIFE, `${FIRE} (${state})`)), 14, `an item that is ${state} itself`);
    t.mock.restoreAll();
  }
});

test('RC16 the prices of an uncut gem are not said to mix all levels when only its own level was searched', async (t) => {
  const gem = item('Uncut Skill Gems', 'Currency', ['Uncut Skill Gem (Level 19)'], ['Creates a Skill Gem or Level an existing gem to level 19']);
  for (const [listed, searched, isMixed] of [['Uncut Skill Gem (Level 19)', 'Uncut Skill Gem (Level 19)', false], ['Uncut Skill Gem', 'Uncut Skill Gem', true]]) {
    const searches = tradeSite(t, [listed]);
    const { warning = '' } = await newClient('gem').search({ league: LEAGUE, parsedItem: gem, options: { minGemLevel: '' } });
    assert.equal(searches[0].type, searched);
    assert.equal(/gems of every level/.test(warning), isMixed, listed);
    t.mock.restoreAll();
  }
});

test('RC16 prices of unidentified uniques on other bases are not said to be of the same base', async (t) => {
  const searches = tradeSite(t, ['Heavy Belt']);
  const warningFor = async (base, options) => (await newClient('unidentified').search({
    league: LEAGUE, parsedItem: item('Belts', 'Unique', [base], ['Item Level: 80'], ['Unidentified']), options,
  })).warning;
  assert.match(await warningFor('Heavy Belt', {}), /unidentified uniques on the same base;/);
  assert.match(await warningFor('Heavy Belt', { matchBaseType: false }), /unidentified uniques on several bases;/);
  assert.match(await warningFor('Fixture Belt', {}), /unidentified uniques on several bases;/, 'a base that Trade does not list');
  assert.deepEqual(searches.map(({ type }) => type), ['Heavy Belt', undefined, undefined]);
});

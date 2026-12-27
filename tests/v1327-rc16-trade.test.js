'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const isolated = require('./helpers/isolated-env');

const { parsePoe2Item } = require('../hub/item-parser');
const { detectCraftingChassis } = require('../hub/rare-auto-pricer');
const { createLocalHubServer } = require('../hub/server');
const { buildUpgradeTradeQuery } = require('../hub/pob-parser');
const { Poe2TradeClient, TRADE_CATEGORY_IDS, scoreWhisperPriceFixRisk, toTradeCategory } = require('../hub/trade');

const LEAGUE = 'Test League';
const RATES = {
  exaltedConversionVerified: true,
  divineExaltedRate: 200,
  rates: [
    { name: 'Divine Orb', exaltedValue: 200 }, { name: "Blacksmith's Whetstone", exaltedValue: 1 },
    { name: "Artificer's Orb", exaltedValue: 2 }, { name: 'Iron Rune', exaltedValue: 1 },
  ],
};
const tempDir = (name) => fs.mkdtempSync(path.join(isolated.root, `trade-${name}-`));

const stat = (id, text, type = 'explicit') => ({ id: `${type}.stat_${id}`, text, type });
const STATS = [
  { id: 'explicit', entries: [
    stat(3299347043, '# to maximum Life'),
    stat(3372524247, '#% to Fire Resistance'),
    stat(1671376347, '#% to Lightning Resistance'),
    stat(3489782002, '# to maximum Energy Shield'),
    stat(4052037485, '# to maximum Energy Shield (Local)'),
    stat(124131830, '# to Level of all Spell Skills'),
    stat(3917489142, '#% increased Rarity of Items found'),
    stat(1509134228, '#% increased Physical Damage'),
    stat(3639275092, '#% increased Attribute Requirements'),
    stat(3885405204, 'Bow Attacks fire # additional Arrows'),
    stat(1967051901, 'Loads an additional bolt'),
    stat(2910761524, '#% chance for Spell Skills to fire 2 additional Projectiles'),
    stat(4224832423, '#% chance for Spell Skills to fire 8 additional Projectiles in a circle'),
  ] },
];
const ITEMS = [
  { id: 'accessory', entries: ['Sapphire Ring', 'Ruby Ring', 'Gold Amulet', 'Heavy Belt'].map((type) => ({ type })) },
  { id: 'weapon', entries: ['Warmonger Bow', 'Clay Trap', 'Bombard Crossbow'].map((type) => ({ type })) },
  { id: 'armour', entries: ['Polished Targe', 'Steel Plate', 'Stone Greaves', 'Runemastered Stone Greaves'].map((type) => ({ type })) },
  { id: 'map', entries: [{ type: 'Waystone (Tier 15)' }, { type: 'Waystone (Tier 14)' }] },
  { id: 'gem', entries: [{ type: 'Uncut Skill Gem' }, { type: 'Spark' }] },
];

const text = (itemClass, rarity, names, sections) => [
  `Item Class: ${itemClass}`, `Rarity: ${rarity}`, ...names, ...sections.flatMap((lines) => ['--------', ...lines]),
].join('\n');
const rare = (itemClass, base, mods, properties = []) => parsePoe2Item(
  text(itemClass, 'Rare', ['Fixture Name', base], [...(properties.length ? [properties] : []), ['Item Level: 82'], mods]), { craftDetails: true });

const property = (name, value) => ({ name, values: value === undefined ? [] : [[value, 1]], displayMode: 0 });

function listing(id, amount, { currency = 'exalted', seller = `seller-${id}`, buyout = true, ageHours = 1, item = {} } = {}) {
  return {
    id,
    listing: {
      indexed: new Date(Date.now() - ageHours * 3600e3).toISOString(),
      price: { type: '~b/o', amount, currency },
      account: { name: seller, online: {} },
      ...(buyout ? { fee: 100 } : {}),
    },
    item: { frameType: 2, identified: true, name: 'Listed Name', typeLine: 'Sapphire Ring', baseType: 'Sapphire Ring', ilvl: 82, ...item },
  };
}

/** Stands in for the Trade site: every search answers with the next page. `intercept` may answer first. */
function tradeSite(t, pages = [[]], intercept = null) {
  const byId = new Map(pages.flat().map((entry) => [entry.id, entry]));
  const site = { calls: [], searches: [] };
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    const { hostname, pathname } = new URL(url);
    if (hostname === '127.0.0.1') return realFetch(url, options);
    assert.equal(hostname, 'www.pathofexile.com');
    const kind = /\/api\/trade2\/(search|fetch|data)\//.exec(pathname)[1];
    site.calls.push(kind === 'data' ? pathname.split('/').at(-1) : kind);
    if (kind === 'search') site.searches.push(JSON.parse(options.body).query);
    const intercepted = await intercept?.(kind, options, site);
    if (intercepted) return intercepted;
    if (kind === 'data') return Response.json({ result: pathname.endsWith('/stats') ? STATS : pathname.endsWith('/items') ? ITEMS : [{ id: LEAGUE, text: LEAGUE }] });
    if (kind === 'fetch') return Response.json({ result: pathname.split('/fetch/')[1].split(',').map((id) => byId.get(id)) });
    const page = pages[Math.min(site.searches.length, pages.length) - 1];
    return Response.json({ id: `query${site.searches.length}`, total: page.length, result: page.map((entry) => entry.id) });
  });
  return site;
}

const manual = (client, parsedItem, options = {}, more = {}) => client.search({ league: LEAGUE, parsedItem, options, ...more });
const auto = (client, item, currencyRates = RATES) => client.autoPriceItem(item, { league: LEAGUE, currencyRates });
const queryOf = (url) => JSON.parse(zlib.gunzipSync(Buffer.from(url.split('/').at(-1), 'base64url')).toString());

const RING_MODS = ['+80 to maximum Life', '+40% to Fire Resistance'];
const ring = (mods = RING_MODS) => rare('Rings', 'Sapphire Ring', mods);

// ---------------------------------------------------------------- Manual price check

test('RC16 the price check defaults to Instant Buyout (securable) and supports available/any modes', async (t) => {
  const site = tradeSite(t);
  const dataDir = tempDir('hub');
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ agentInboxDir: path.join(dataDir, 'in'), agentAnswersDir: path.join(dataDir, 'out') }));
  const down = async () => { throw new Error('offline'); };
  const { server } = createLocalHubServer({
    dataDir, watchAnswers: false, isLegalAccepted: () => true, fetchImpl: down,
    currencyClient: { getRates: down, getCategory: down, lookupItem: down },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  for (const options of [{ onlineOnly: true }, {}, { includeWhispers: true }, { onlineOnly: false }]) {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/trade/search`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ league: LEAGUE, item: ring(), selectedMods: [], options }),
    });
    assert.equal(res.status, 200);
  }
  assert.deepEqual(site.searches.map((query) => query.status.option), ['securable', 'securable', 'available', 'any']);
});

test('RC16 the price summary counts cheaper listings in another currency', async (t) => {
  const page = [
    ...[30, 45].map((amount) => listing(`ex${amount}`, amount)),
    ...[1, 1, 1, 1.1].map((amount, i) => listing(`div${i}`, amount, { currency: 'divine' })),
  ];
  tradeSite(t, [page]);
  const client = new Poe2TradeClient(tempDir('summary'));
  const { summary, warning } = await manual(client, ring(), {}, { divineExaltedRate: 120 });
  assert.deepEqual(summary, { currency: 'divine', min: 0.25, median: 1, max: 1.1, sampleSize: 6 });
  assert.equal(warning, undefined);

  // Without a rate the two currencies stay apart, and the player is told.
  const unknown = await manual(client, ring());
  assert.deepEqual([unknown.summary.currency, unknown.summary.min, unknown.summary.sampleSize], ['divine', 1, 4]);
  assert.match(unknown.warning, /2 listings in other currencies are not counted, because the exchange rate is not known/);
  assert.equal(unknown.exactVariantSummary.median, 1);
});

test('RC16 modifiers that Trade words differently can be filtered', async (t) => {
  const site = tradeSite(t);
  const client = new Poe2TradeClient(tempDir('wording'));
  const searchFor = async (item, min) => {
    const matched = await client.matchItemMods(item);
    const [mod] = matched.mods;
    if (!mod.tradeStatId) return null;
    await manual(client, matched, {}, { selectedMods: [{ tradeStatId: mod.tradeStatId, enabled: true, min }] });
    const [filter] = site.searches.at(-1).stats[0].filters;
    return [filter.id, filter.value];
  };
  assert.deepEqual(await searchFor(rare('Bows', 'Warmonger Bow', ['Bow Attacks fire an additional Arrow']), ''), ['explicit.stat_3885405204', undefined]);
  assert.deepEqual(await searchFor(rare('Bows', 'Warmonger Bow', ['Bow Attacks fire 2 additional Arrows']), 2), ['explicit.stat_3885405204', { min: 2 }]);
  assert.deepEqual(await searchFor(rare('Crossbows', 'Bombard Crossbow', ['Loads 2 additional bolts']), 2), ['explicit.stat_1967051901', { min: 2 }]);
  // At least 24% reduced is at most -24% increased.
  assert.deepEqual(await searchFor(ring(['30% reduced Attribute Requirements']), 24), ['explicit.stat_3639275092', { max: -24 }]);
  assert.deepEqual(await searchFor(ring(['30% increased Attribute Requirements']), 24), ['explicit.stat_3639275092', { min: 24 }]);
  // A number in the official wording has to be the item's own.
  assert.deepEqual(await searchFor(ring(['12% chance for Spell Skills to fire 2 additional Projectiles']), 10), ['explicit.stat_2910761524', { min: 10 }]);
  assert.equal(await searchFor(ring(['12% chance for Spell Skills to fire 3 additional Projectiles']), 10), null);
});

test('RC16 modifiers that Trade lists with a remark can be filtered', async (t) => {
  const remarked = { id: 'explicit', entries: [
    stat(2541588185, '#% increased Duration (Charm)'), stat(1256719186, '#% increased Duration (Flask)'),
    stat(1030153674, 'Recover #% of maximum Mana on Kill'), stat(1604736568, 'Recover #% of maximum Mana on Kill (Jewel)'),
    stat(1030153674, 'Recover #% of maximum Mana on Kill', 'rune'),
    stat(53386210, '#% increased Spirit Reservation Efficiency of Skills', 'desecrated'),
    { id: 'pseudo.pseudo_number_of_uses_remaining', text: '# uses remaining (Tablets)', type: 'pseudo' },
  ] };
  tradeSite(t, [[]], (kind, options, site) => (site.calls.at(-1) === 'stats' ? Response.json({ result: [remarked] }) : null));
  const client = new Poe2TradeClient(tempDir('remarks'));
  const idOf = async (itemClass, line) => (await client.matchItemMods(rare(itemClass, 'Fixture Base', [line]))).mods[0].tradeStatId;
  assert.equal(await idOf('Charms', '25% increased Duration'), 'explicit.stat_2541588185');
  assert.equal(await idOf('Life Flasks', '25% increased Duration'), 'explicit.stat_1256719186');
  for (const itemClass of ['Jewels', 'Rings']) assert.equal(await idOf(itemClass, 'Recover 2% of maximum Mana on Kill'), 'explicit.stat_1604736568');
  assert.equal(await idOf('Gloves', 'Recover 2% of maximum Mana on Kill'), 'explicit.stat_1030153674');
  assert.equal(await idOf('Body Armours', 'Recover 4% of maximum Mana on Kill (rune)'), 'rune.stat_1030153674');
  assert.equal(await idOf('Amulets', '10% increased Spirit Reservation Efficiency (desecrated)'), 'desecrated.stat_53386210');
  assert.equal(await idOf('Tablet', '10 uses remaining'), 'pseudo.pseudo_number_of_uses_remaining');
});

// What the filter panel of the Trade site offered on 2026-12-19. A search with any other name is refused.
const OFFICIAL_FILTERS = {
  type_filters: ['category', 'rarity', 'ilvl', 'quality'],
  equipment_filters: ['damage', 'aps', 'crit', 'dps', 'pdps', 'edps', 'reload_time', 'ar', 'ev', 'es', 'ward', 'block', 'spirit', 'rune_sockets', 'total_augment_sockets'],
  map_filters: ['map_tier', 'map_packsize', 'map_magic_monsters', 'map_iir', 'map_rare_monsters', 'map_revives', 'map_bonus', 'ultimatum_hint'],
  misc_filters: ['gem_level', 'gem_sockets', 'area_level', 'stack_size', 'identified', 'fractured_item', 'corrupted', 'sanctified', 'twice_corrupted', 'mirrored', 'unidentified_tier'],
  trade_filters: ['account', 'collapse', 'indexed', 'sale_type', 'fee', 'price'],
};
const OFFICIAL_CATEGORIES = [
  ...['', '.onemelee', '.claw', '.dagger', '.onesword', '.oneaxe', '.onemace', '.spear', '.flail', '.twomelee', '.twosword', '.twoaxe', '.twomace', '.warstaff', '.talisman', '.ranged', '.bow', '.crossbow', '.caster', '.wand', '.sceptre', '.staff', '.trap'].map((name) => `weapon${name}`),
  ...['', '.helmet', '.chest', '.gloves', '.boots', '.quiver', '.shield', '.towershield', '.targe', '.crestshield', '.focus', '.buckler'].map((name) => `armour${name}`),
  'accessory', 'accessory.amulet', 'accessory.belt', 'accessory.ring', 'jewel', 'flask', 'flask.life', 'flask.mana', 'flask.charm', 'map.waystone', 'map.tablet', 'sanctum.relic',
];
const OFFICIAL_PRICE_CURRENCIES = ['aug', 'transmute', 'exalted', 'regal', 'chaos', 'vaal', 'alch', 'divine', 'annul', 'mirror'];

test('RC16 only filters, categories and currencies that the Trade site knows are sent', async (t) => {
  const site = tradeSite(t);
  const client = new Poe2TradeClient(tempDir('names'));
  const everything = Object.fromEntries(['minIlvl', 'minGemLevel', 'minWaystoneTier', 'minMapRarity', 'minMapQuantity', 'minPackSize', 'minDps', 'minPdps', 'minArmour', 'minEvasion', 'minEs'].map((name) => [name, '10']));
  const waystone = parsePoe2Item(text('Waystones', 'Rare', ['Fixture Path', 'Waystone (Tier 15)'], [['Waystone Tier: 15'], ['Item Level: 80'], ['Unidentified']]));
  const gem = parsePoe2Item(text('Skill Gems', 'Gem', ['Spark'], [['Spell, Projectile', 'Level: 19'], ['Corrupted']]));
  for (const item of [ring(), waystone, gem]) await manual(client, item, { ...everything, matchBaseType: false });
  const upgrade = buildUpgradeTradeQuery({ category: 'weapon.bow', title: '300 pDPS 100 eDPS Bow', maxPrice: 5, priceCurrency: 'divine' });
  for (const { filters } of [...site.searches, upgrade.query || upgrade.payload?.query]) {
    for (const [group, { filters: names }] of Object.entries(filters)) {
      for (const name of Object.keys(names)) assert.ok(OFFICIAL_FILTERS[group]?.includes(name), `${group}.${name}`);
    }
  }
  assert.equal(site.searches.length, 3);

  for (const id of [...TRADE_CATEGORY_IDS, ...['Tower Shields', 'Targes', 'Crest Shields', 'Bucklers', 'Quarterstaves', 'Traps', 'Charms', 'Relics', 'weapon.one'].map((name) => toTradeCategory(name)).filter(Boolean)]) {
    assert.ok(OFFICIAL_CATEGORIES.includes(id), id);
  }
  assert.equal(toTradeCategory('weapon.one', 'Weapon 1', 'Clay Wand'), 'weapon.wand', 'Without a usable category the base type decides');
  for (const name of ['Orb of Augmentation', 'Orb of Transmutation', 'Exalted Orb', 'Regal Orb', 'Chaos Orb', 'Vaal Orb', 'Orb of Alchemy', 'Divine Orb', 'Orb of Annulment', 'Mirror of Kalandra', 'Orb of Chance']) {
    const { query } = buildUpgradeTradeQuery({ category: 'armour.targe', maxPrice: 5, priceCurrency: name });
    const { option } = query.filters.trade_filters.filters.price;
    assert.ok(option === null || OFFICIAL_PRICE_CURRENCIES.includes(option), `${name}: ${option}`);
  }
});

test('RC16 another minimum tier for a waystone is not tied to the tier in its name', async (t) => {
  const site = tradeSite(t);
  const client = new Poe2TradeClient(tempDir('waystone'));
  const waystone = parsePoe2Item(text('Waystones', 'Rare', ['Fixture Path', 'Waystone (Tier 15)'], [['Waystone Tier: 15'], ['Item Level: 80'], ['Area has patches of Chilled Ground']]));
  for (const minWaystoneTier of ['15', '14', '16']) await manual(client, waystone, { minWaystoneTier });
  await manual(client, waystone, { minWaystoneTier: '15', matchBaseType: false });
  assert.deepEqual(site.searches.map(({ type, filters }) => [type, filters.type_filters.filters.category?.option, filters.map_filters.filters.map_tier.min]), [
    ['Waystone (Tier 15)', undefined, 15],
    [undefined, 'map.waystone', 14],
    [undefined, 'map.waystone', 16],
    [undefined, 'map.waystone', 15],
  ]);
});

test('RC16 without its base type an item is still searched among items of its class', async (t) => {
  const site = tradeSite(t);
  await manual(new Poe2TradeClient(tempDir('class')), ring(), { matchBaseType: false, minIlvl: '80' });
  assert.equal(site.searches[0].type, undefined);
  assert.deepEqual(site.searches[0].filters.type_filters.filters, { rarity: { option: 'rare' }, ilvl: { min: 80 }, category: { option: 'accessory.ring' } });
});

test('RC16 a base type that Trade does not list is said, but only where it is left out', async (t) => {
  const site = tradeSite(t, [[listing('any', 5)]]);
  const client = new Poe2TradeClient(tempDir('unlisted'));
  assert.match((await manual(client, rare('Rings', 'Fixture Ring', RING_MODS))).warning, /does not list the base type "Fixture Ring"/);
  assert.equal(site.searches[0].type, undefined);
  assert.equal((await manual(client, { itemClass: 'Stackable Currency', rarity: 'Currency', baseType: 'Fixture Orb', mods: [] })).warning, undefined);
  assert.equal(site.searches[1].type, 'Fixture Orb');
});

test('RC16 a listing that is gone by now does not cost the others', async (t) => {
  const page = [listing('stillhere', 5), listing('soldmeanwhile', 6)];
  tradeSite(t, [page], (kind) => (kind === 'fetch' ? Response.json({ result: [null, page[0]] }) : null));
  const client = new Poe2TradeClient(tempDir('gone'));
  assert.deepEqual((await manual(client, ring())).listings.map((row) => row.id), ['stillhere']);
  assert.deepEqual((await client.searchUpgradeListing({ league: LEAGUE, category: 'accessory.ring' })).listings.map((row) => row.id), ['stillhere']);
});

test('RC16 an unidentified item is priced among unidentified items, and a unique one with a warning', async (t) => {
  const belt = { typeLine: 'Heavy Belt', baseType: 'Heavy Belt', name: '' };
  const page = [
    listing('known', 1, { item: { ...belt, frameType: 3, name: 'Known Belt' } }),
    listing('unid1', 40, { item: { ...belt, frameType: 3, identified: false } }),
    listing('unid2', 60, { item: { ...belt, frameType: 3, identified: false } }),
  ];
  const site = tradeSite(t, [page]);
  const client = new Poe2TradeClient(tempDir('unidentified'));
  const unique = await manual(client, parsePoe2Item(text('Belts', 'Unique', ['Heavy Belt'], [['Item Level: 80'], ['Unidentified']])));
  const { type, name, filters } = site.searches[0];
  assert.deepEqual([type, name, filters.type_filters.filters.rarity.option, filters.misc_filters.filters.identified.option], ['Heavy Belt', undefined, 'unique', 'false']);
  assert.match(unique.warning, /not identified/);
  assert.equal(unique.summary.median, 50);

  await manual(client, parsePoe2Item(text('Belts', 'Rare', ['Heavy Belt'], [['Item Level: 80'], ['Unidentified']])));
  assert.equal(site.searches[1].filters.misc_filters.filters.identified.option, 'false');
  await manual(client, ring());
  assert.equal(site.searches[2].filters.misc_filters.filters.identified.option, 'true');
});

test('RC16 an unidentified item is priced from its own tier on', async (t) => {
  const site = tradeSite(t);
  const client = new Poe2TradeClient(tempDir('unidentified-tier'));
  for (const status of ['Unidentified (Tier 5)', 'Unidentified']) await manual(client, parsePoe2Item(text('Belts', 'Rare', ['Heavy Belt'], [['Item Level: 80'], [status]])));
  assert.deepEqual(site.searches.map(({ filters }) => filters.misc_filters.filters), [
    { mirrored: { option: 'false' }, sanctified: { option: 'false' }, corrupted: { option: 'false' }, identified: { option: 'false' }, unidentified_tier: { min: 5 } },
    { mirrored: { option: 'false' }, sanctified: { option: 'false' }, corrupted: { option: 'false' }, identified: { option: 'false' } },
  ]);
});

test('RC16 a gem is priced from its own level on, and a missing level is said', async (t) => {
  const site = tradeSite(t);
  const client = new Poe2TradeClient(tempDir('gems'));
  const uncut = (level) => parsePoe2Item(text('Uncut Skill Gems', 'Currency', ['Uncut Skill Gem'], [[`Level: ${level}`], ['Creates a Skill Gem or Level an existing gem']]));
  const levels = [];
  const warnings = [];
  for (const [item, options] of [
    [uncut(1), {}],
    [uncut(20), {}],
    [uncut(20), { minGemLevel: '18' }],
    [uncut(20), { minGemLevel: '' }],
    [parsePoe2Item(text('Skill Gems', 'Gem', ['Spark'], [['Level: 17']])), {}],
    [{ itemClass: 'Skill Gems', rarity: 'Gem', baseType: 'Spark', mods: [] }, {}],
    [{ itemClass: 'Support Gems', rarity: 'Gem', baseType: 'Spark', mods: [] }, {}],
  ]) {
    const { warning } = await manual(client, item, options);
    levels.push(site.searches.at(-1).filters.misc_filters?.filters.gem_level?.min);
    warnings.push(/gems of every level/.test(warning || ''));
  }
  assert.deepEqual(levels, [1, 20, 18, undefined, 17, undefined, undefined]);
  assert.deepEqual(warnings, [false, false, false, true, false, true, false]);
});

test('RC16 another level for an uncut gem is not tied to the level in its name', async (t) => {
  const names = [18, 19, 20].map((level) => ({ type: `Uncut Skill Gem (Level ${level})` }));
  const site = tradeSite(t, [[]], (kind, options, { calls }) => (calls.at(-1) === 'items' ? Response.json({ result: [{ id: 'gem', entries: names }] }) : null));
  const client = new Poe2TradeClient(tempDir('uncut'));
  const gem = parsePoe2Item(text('Uncut Skill Gems', 'Currency', ['Uncut Skill Gem (Level 19)'], [['Creates a Skill Gem or Level an existing gem']]));
  for (const options of [{}, { minGemLevel: '20' }, { minGemLevel: '18' }]) await manual(client, gem, options);
  assert.deepEqual(site.searches.map(({ type, filters }) => [type, filters.misc_filters]), [
    ['Uncut Skill Gem (Level 19)', undefined], ['Uncut Skill Gem (Level 20)', undefined], ['Uncut Skill Gem (Level 18)', undefined],
  ]);
});

test('RC16 corrupted and uncorrupted copies are never priced together', async (t) => {
  const belt = (corrupted) => ({ item: { frameType: 3, name: 'Headhunter', typeLine: 'Heavy Belt', baseType: 'Heavy Belt', corrupted } });
  const page = [8, 10, 12].map((amount) => listing(`clean${amount}`, amount, belt(false))).concat([190, 200, 210].map((amount) => listing(`corrupted${amount}`, amount, belt(true))));
  const site = tradeSite(t, [page, page, []]);
  const client = new Poe2TradeClient(tempDir('corrupted'));
  const headhunter = (corrupted) => parsePoe2Item(text('Belts', 'Unique', ['Headhunter', 'Heavy Belt'], [['Item Level: 80'], ['+40 to maximum Life'], ...(corrupted ? [['Corrupted']] : [])]));
  const corrupted = await manual(client, headhunter(true));
  const clean = await manual(client, headhunter(false));
  assert.deepEqual([corrupted.summary.median, clean.summary.median], [200, 10]);
  assert.ok(clean.listings.every((row) => !row.corrupted));
  assert.match((await manual(client, headhunter(true))).warning, /Only corrupted items were searched/);
  assert.equal((await manual(client, headhunter(true), { corrupted: false })).warning, undefined);
  assert.deepEqual(site.searches.map((query) => query.filters.misc_filters.filters.corrupted.option), ['true', 'false', 'true', 'false']);
});

test('RC16 an ordinary unique with "Reliquary" in its name is not taken for a foil one', async (t) => {
  const plate = (frameType) => ({ item: { frameType, name: 'Wandering Reliquary', typeLine: 'Steel Plate', baseType: 'Steel Plate' } });
  tradeSite(t, [[...[11, 12, 13].map((amount) => listing(`plain${amount}`, amount, plate(3))), ...[700, 800, 900].map((amount) => listing(`foil${amount}`, amount, plate(10)))]]);
  const client = new Poe2TradeClient(tempDir('foil'));
  const item = parsePoe2Item(text('Body Armours', 'Unique', ['Wandering Reliquary', 'Steel Plate'], [['Armour: 300'], ['Item Level: 80'], ['+50 to maximum Mana']]));
  assert.equal((await manual(client, item)).summary.median, 12);
  assert.equal((await manual(client, { ...item, isFoil: true })).summary.median, 800);
});

test('RC16 a foil unique is searched among foil ones, however many ordinary ones are cheaper', async (t) => {
  const site = tradeSite(t);
  const client = new Poe2TradeClient(tempDir('foil-search'));
  for (const status of ['Foil Unique', 'Foil Unique (Celestial)', 'Mirrored']) {
    await manual(client, parsePoe2Item(text('Body Armours', 'Unique', ['Fixture Plate', 'Steel Plate'], [['Item Level: 80'], ['+40 to maximum Life'], [status]])));
  }
  assert.deepEqual(site.searches.map(({ name, type, filters }) => [name, type, filters.type_filters?.filters.rarity.option]), [
    ['Fixture Plate', 'Steel Plate', 'uniquefoil'], ['Fixture Plate', 'Steel Plate', 'uniquefoil'], ['Fixture Plate', 'Steel Plate', undefined],
  ]);
});

test('RC16 a link to one listing carries its price and the search it came from', async (t) => {
  const twoRings = () => [listing('ringone1', 5, { seller: 'one seller' }), listing('ringtwo2', 2, { seller: 'one seller', currency: 'divine' }), listing('ringthree', 7, { seller: 'one seller', currency: 'chance' })];
  tradeSite(t, [twoRings()]);
  const client = new Poe2TradeClient(tempDir('links'));
  const shop = await client.searchUpgradeListing({ league: LEAGUE, category: 'accessory.ring', targetMods: ['+60 to maximum Life'], maxPrice: 900, tradeMode: 'both' });
  const check = await manual(client, ring());
  for (const { listings } of [shop, check]) {
    const queries = listings.map((row) => queryOf(row.sellerTradeUrl));
    const prices = queries.map((query) => query.filters.trade_filters.filters.price);
    assert.deepEqual(prices.slice(0, 2), [{ min: 5, max: 5, option: 'exalted' }, { min: 2, max: 2, option: 'divine' }]);
    assert.notEqual(prices[2]?.option, 'chance');
    assert.ok(queries.every((query) => query.filters.trade_filters.filters.account.input === 'one seller' && query.type === 'Sapphire Ring'));
  }
  assert.deepEqual(queryOf(shop.listings[0].tradeUrl).stats[0].filters.map(({ id, value }) => [id, value.min]), [['explicit.stat_3299347043', 60]]);
});

// ---------------------------------------------------------------- Shopper and price-fixing risk

test('RC16 the Shopper compares each version of a unique item only with its own kind', async (t) => {
  const boots = (base, buyout = false) => ({ buyout, item: { frameType: 3, name: 'Trampletoe', typeLine: base, baseType: base } });
  const page = [
    ...[5, 5.2, 5.4, 5.6, 5.8].map((amount, i) => listing(`ordinary${i}`, amount, boots('Stone Greaves', i === 0))),
    ...[50, 51, 52, 53, 54].map((amount, i) => listing(`runicbase${i}`, amount, boots('Runemastered Stone Greaves', i === 0))),
    listing('laterplain', 5.1, boots('Stone Greaves', false)),
    listing('laterrunic', 51, boots('Runemastered Stone Greaves', false)),
  ];
  tradeSite(t, [page]);
  const client = new Poe2TradeClient(tempDir('variants'));
  const first = await client.searchUpgradeListing({ league: LEAGUE, uniqueName: 'Trampletoe' });
  const more = await client.fetchMoreUpgradeListings({ league: LEAGUE, queryId: first.queryId, continuationToken: first.continuationToken, ids: first.extraListingIds });
  assert.deepEqual([first.listings.length, more.listings.length], [10, 2]);
  for (const row of [...first.listings, ...more.listings]) {
    if (row.priceFixRisk) assert.equal(row.priceFixRisk.belowInstantBuyout, false, `${row.baseType} at ${row.amount}`);
  }
});

test('RC16 an Instant Buyout search keeps listings that lack the optional buyout fields', async (t) => {
  const page = Array.from({ length: 11 }, (_, i) => listing(`plainlisting${i}`, 10 + i, { buyout: false }));
  tradeSite(t, [page]);
  const client = new Poe2TradeClient(tempDir('instant'));
  const shop = await client.searchUpgradeListing({ league: LEAGUE, category: 'accessory.ring', tradeMode: 'instant' });
  const more = await client.fetchMoreUpgradeListings({ league: LEAGUE, queryId: shop.queryId, continuationToken: shop.continuationToken, ids: shop.extraListingIds, tradeMode: 'instant' });
  assert.deepEqual([shop.listings.length, more.listings.length], [10, 1]);
  assert.ok([...shop.listings, ...more.listings].every((row) => row.isInstantBuyout && row.priceFixRisk === null));
  // Any other search proves nothing about how a listing is sold.
  const both = await client.searchUpgradeListing({ league: LEAGUE, category: 'accessory.ring', tradeMode: 'both' });
  assert.ok(both.listings.every((row) => !row.isInstantBuyout));
});

test('Fix #17 whispers above 40% of instant buyout are not flagged below 40%; whispers <40% get factual copy without accusations', () => {
  const at = (accountName, amount, isInstantBuyout = false) => ({ accountName, amount, currency: 'exalted', isInstantBuyout });
  const dear = scoreWhisperPriceFixRisk([at('bulk', 100), at('bulk', 101), at('bulk', 102)], { instantBuyoutLikelyEx: 14 });
  for (const { priceFixRisk } of dear) {
    assert.equal(priceFixRisk.level, 'low');
    assert.equal(priceFixRisk.belowInstantBuyout, false);
    assert.deepEqual(priceFixRisk.reasons, ['Whisper listing — not counted in instant-buyout band']);
  }
  const mixed = scoreWhisperPriceFixRisk([at('low-whisper', 3, false), at('ib1', 20, true), at('ib2', 20, true), at('ib3', 20, true)]);
  assert.equal(mixed[0].priceFixRisk.belowInstantBuyout, true);
  assert.equal(mixed[0].priceFixRisk.label, 'Below 40% of instant buyout — not counted');
  assert.equal(mixed[1].priceFixRisk, null);
  assert.equal(mixed[1].supplyNote, '3 sellers at this price');
  // Without instant-buyout anchor, whispers are not graded
  const whispersOnly = scoreWhisperPriceFixRisk([at('w1', 3, false), at('w2', 14, false)]);
  assert.equal(whispersOnly[0].priceFixRisk, null);
});

// ---------------------------------------------------------------- Limits, lists and waiting

const realSetTimeout = setTimeout;

/** Fails instead of waiting forever, also while a test holds the clock. */
function soon(promise) {
  let timer;
  const late = new Promise((_resolve, reject) => { timer = realSetTimeout(reject, 2000, new Error('Timed out')); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

const limitHeaders = (policy, state) => ({ ...(policy ? { 'x-rate-limit-policy': policy } : {}), 'x-rate-limit-rules': 'Ip', 'x-rate-limit-ip': '15:60:300', 'x-rate-limit-ip-state': state });
const pageReply = (page, headers) => Response.json({ id: 'limited', total: page.length, result: page.map((entry) => entry.id) }, { headers });

test('RC16 the search that reaches the rate limit still loads its own results', async (t) => {
  const page = Array.from({ length: 6 }, (_, i) => listing(`row${i}`, 20, { item: { explicitMods: RING_MODS } }));
  let policy = 'trade-search-request-limit';
  const site = tradeSite(t, [page], (kind) => (kind === 'search' ? pageReply(page, limitHeaders(policy, '15:60:0')) : null));
  const client = new Poe2TradeClient(tempDir('limit'));
  assert.equal((await auto(client, ring())).band.fairMarketEx, 20);
  assert.deepEqual(site.calls.slice(-2), ['search', 'fetch']);

  // The next search has to wait, and is not sent.
  await assert.rejects(manual(client, ring()), (error) => error.status === 429 && error.retryAfterMs > 50_000 && /^PoE 2 Trade allows no new search for another \d+ seconds\.$/.test(error.message));
  assert.equal(site.searches.length, 1);
  assert.ok(client.getAutoPriceRateLimit().pacingUntil > Date.now() + 50_000);

  // A reply that does not say which limit it means holds back everything, with the time to wait.
  policy = '';
  const cautious = new Poe2TradeClient(tempDir('limit-unnamed'));
  await assert.rejects(manual(cautious, ring()), /PoE 2 Trade allows no more listings for another \d+ seconds\.$/);
});

test('RC16 a short limit of the whole site does not hide that the next search has to wait longer', async (t) => {
  const page = [listing('row', 20, { item: { explicitMods: RING_MODS } })];
  tradeSite(t, [page], (kind) => {
    if (kind === 'search') return pageReply(page, limitHeaders('trade-search-request-limit', '15:60:0'));
    return kind === 'fetch' ? new Response('', { status: 429, headers: { 'retry-after': '10' } }) : null;
  });
  const client = new Poe2TradeClient(tempDir('limit-both'));
  await assert.rejects(manual(client, ring()), /no more listings for another (?:9|10) seconds/);
  await assert.rejects(manual(client, ring()), (error) => error.retryAfterMs > 50_000 && /no new search for another (?:5\d|60) seconds/.test(error.message));
});

test('RC16 a search that the Trade site refuses is explained without codes and JSON', async (t) => {
  let answer;
  tradeSite(t, [[]], (kind) => (kind === 'search' ? answer() : null));
  const client = new Poe2TradeClient(tempDir('refused'));
  for (const [body, status, expected] of [
    ['{"error":{"code":2,"message":"Invalid query"}}', 400, 'PoE 2 Trade refused the request (Invalid query).'],
    ['{"error":"Forbidden"}', 403, 'PoE 2 Trade refused the request (HTTP 403).'],
    ['<html>Access denied</html>', 403, 'PoE 2 Trade refused the request (HTTP 403).'],
    ['<html>Bad gateway</html>', 502, 'PoE 2 Trade does not work right now (HTTP 502). Try again later.'],
  ]) {
    answer = () => new Response(body, { status });
    await assert.rejects(manual(client, ring()), { message: expected, status }, 'RC15 showed the raw answer of the site');
  }
});

test('RC16 a Trade site that cannot be reached or sends something else is explained in plain words', async (t) => {
  const page = [listing('row', 20, { item: { explicitMods: RING_MODS } })];
  let troubled;
  let answer;
  tradeSite(t, [page], (kind) => (kind === troubled ? answer() : null));
  const client = new Poe2TradeClient(tempDir('no-answer'));
  const cutOff = () => new Response(new ReadableStream({ pull(body) { body.error(new TypeError('terminated')); } }));
  for (troubled of ['search', 'fetch']) {
    for (const [reply, expected] of [
      [() => new Response('<html>Welcome</html>'), 'PoE 2 Trade sent an answer that the app cannot read. Try again later.'],
      [cutOff, 'PoE 2 Trade could not be reached. Check your internet connection and try again.'],
      [() => { throw new TypeError('fetch failed'); }, 'PoE 2 Trade could not be reached. Check your internet connection and try again.'],
    ]) {
      answer = reply;
      for (const ask of [manual, auto]) await assert.rejects(ask(client, ring()), { message: expected }, `${troubled}, ${ask === auto ? 'price check' : 'search'}`);
    }
    answer = () => Response.json({});
    await assert.rejects(auto(client, ring()), { message: 'PoE 2 Trade sent an answer that the app cannot read. Try again later.' });
  }
});

test('RC16 a list that cannot be saved is used all the same', async (t) => {
  tradeSite(t);
  t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' }); });
  const client = new Poe2TradeClient(tempDir('locked'));
  const matched = await client.matchItemMods(ring());
  assert.equal(matched.mods[0].tradeStatId, 'explicit.stat_3299347043');
  assert.equal((await client.resolveCanonicalBaseType(ring())).matched, true);
  assert.deepEqual(await client.getLeagues(), [{ id: LEAGUE, text: LEAGUE }]);
});

test('RC16 an item does not wait longer than asked for the Trade lists, which the next request then finds', { timeout: 10_000 }, async (t) => {
  let release;
  const released = new Promise((resolve) => { release = resolve; });
  let downloadSignal;
  const site = tradeSite(t, [[]], async (kind, { signal }) => { downloadSignal = signal; await released; });
  const client = new Poe2TradeClient(tempDir('slow'));
  const request = new AbortController();
  const early = await soon(client.matchItemMods(ring(), { signal: request.signal, maxWaitMs: 40 }));
  assert.equal(early.tradeDataPending, true);
  assert.deepEqual(early.mods.map((mod) => [mod.text, mod.tradeStatId]), RING_MODS.map((line) => [line, null]));
  request.abort();
  assert.equal(downloadSignal.aborted, false, 'The answer is gone, but the lists are still coming');

  const second = client.matchItemMods(ring(), { maxWaitMs: 5000 });
  release();
  const complete = await soon(second);
  assert.equal(complete.tradeDataPending, undefined);
  assert.ok(complete.mods.every((mod) => mod.tradeStatId));
  assert.deepEqual(site.calls.sort(), ['items', 'stats']);
});

test('RC16 a late list is not given up while somebody waits for it', { timeout: 10_000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let release;
  const released = new Promise((resolve) => { release = resolve; });
  const closed = (signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  tradeSite(t, [[]], async (kind, { signal }) => { await Promise.race([released, closed(signal)]); });
  const client = new Poe2TradeClient(tempDir('late'));
  const hurried = client.matchItemMods(ring(), { maxWaitMs: 40 });
  t.mock.timers.tick(40);
  assert.equal((await soon(hurried)).tradeDataPending, true);
  const patient = client.matchItemMods(ring());
  t.mock.timers.tick(60_000);
  release();
  assert.ok((await soon(patient)).mods.every((mod) => mod.tradeStatId));

  // With nobody waiting, a site that never answers is given up.
  const signals = [];
  tradeSite(t, [[]], (kind, { signal }) => { signals.push(signal); return closed(signal); });
  const unanswered = new Poe2TradeClient(tempDir('idle')).matchItemMods(ring(), { maxWaitMs: 40 });
  t.mock.timers.tick(40);
  await soon(unanswered);
  assert.deepEqual(signals.map((signal) => signal.aborted), [false, false]);
  t.mock.timers.tick(60_000);
  assert.deepEqual(signals.map((signal) => signal.aborted), [true, true]);
});

test('RC16 a cancelled item is an error, however long it may wait', { timeout: 10_000 }, async (t) => {
  let downloadSignal;
  tradeSite(t, [[]], (kind, { signal }) => { downloadSignal = signal; return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason))); });
  const client = new Poe2TradeClient(tempDir('cancel'));
  const request = new AbortController();
  const waiting = client.matchItemMods(ring(), { signal: request.signal, maxWaitMs: 5000 });
  setTimeout(() => request.abort(), 20);
  await assert.rejects(soon(waiting), { name: 'AbortError' });
  assert.equal(downloadSignal.aborted, true);
});

// ---------------------------------------------------------------- Automatic price

const many = (count, make) => Array.from({ length: count }, (_, i) => make(i));

test('RC16 a fractured modifier is recognised by its flag, as Trade marks it', async (t) => {
  const flagged = (fractured) => ({ item: { fractured: true, explicitMods: [
    { description: fractured ? '+80 to [Life|maximum Life]' : '+80 to maximum Life', flags: fractured ? { fractured: true } : {} }, { description: '+40% to [Resistances|Fire Resistance]' }] } });
  tradeSite(t, [many(6, (i) => listing(`row${i}`, 13, flagged(true)))]);
  const item = ring(['+80 to maximum Life (fractured)', '+40% to Fire Resistance']);
  const result = await auto(new Poe2TradeClient(tempDir('fractured')), item);
  assert.equal(result.band.fairMarketEx, 13);
  assert.ok(result.comparables.every((row) => row.fracturedMatch));
});

test('RC16 the origin of a modifier reaches the Shopper text once, whichever way Trade states it', async (t) => {
  const explicitMods = [{ description: '+80 to maximum Life', flags: { fractured: true } }, { description: '+40% to Fire Resistance', flags: { crafted: true } }, { description: '+9 to Strength' }];
  tradeSite(t, [[listing('flagged', 5, { item: { properties: [property('Ring')], explicitMods } }), listing('listed', 5, { item: { fracturedMods: ['+80 to maximum Life'], craftedMods: ['+40% to Fire Resistance'], explicitMods: RING_MODS.concat('+9 to Strength') } })]]);
  const { listings } = await new Poe2TradeClient(tempDir('origin')).searchUpgradeListing({ league: LEAGUE, category: 'accessory.ring' });
  assert.equal(listings[0].rawItemText, listings[1].rawItemText);
  assert.match(listings[0].rawItemText, /\+80 to maximum Life \(fractured\)\n\+9 to Strength\n\+40% to Fire Resistance \(crafted\)$/);
});

test('RC16 the changed modifiers of a Vaal unique are part of the Shopper text', async (t) => {
  tradeSite(t, [[listing('changed', 5, { item: { frameType: 3, name: 'Fixture Loop', explicitMods: ['+80 to maximum Life'], mutatedMods: [{ description: '+40% to [Resistances|Fire Resistance]' }] } })]]);
  const { listings } = await new Poe2TradeClient(tempDir('changed')).searchUpgradeListing({ league: LEAGUE, uniqueName: 'Fixture Loop' });
  assert.match(listings[0].rawItemText, /\+80 to maximum Life\n\+40% to Fire Resistance$/);
});

const bow = (damage, extra = [], mods = ['150% increased Physical Damage']) => rare('Bows', 'Warmonger Bow', mods, [...extra, `Physical Damage: ${damage}`, 'Attacks per Second: 1.20']);
const listedBow = (properties, more = {}) => ({ item: { typeLine: 'Warmonger Bow', baseType: 'Warmonger Bow', explicitMods: ['150% increased [Physical] Damage'],
  properties: [property('[Bow]'), property('[Critical|Critical Hit] Chance', '5.00%'), property('Attacks per Second', '1.20'), ...properties], ...more } });

test('RC16 the item class at the head of the property list does not cost the quality and damage of a listing', async (t) => {
  // Unknown properties and the gem of a granted skill are no obstacle either.
  tradeSite(t, [many(6, (i) => listing(`row${i}`, 50, listedBow([property('[Quality]', '+20%'), property('[Physical] Damage', '150-280'), property('Unheard Of', '7')], {
    sockets: [{ group: 0 }, { group: 1 }], socketedItems: [{ socket: 0 }, { socket: 1 }, { frameType: 4, support: false }], grantedSkills: [property('Grants Skill', 'Level 9 Fixture Shot')],
  })))]);
  const result = await auto(new Poe2TradeClient(tempDir('bow')), bow('137-256', ['Quality: +10% (augmented)', 'Sockets: S S']));
  assert.equal(result.band.fairMarketEx, 38, 'Ten Whetstones and two Iron Runes less');
});

test('RC16 rare items on a runic base are compared with each other', async (t) => {
  const plate = (base, frameType) => ({ item: { frameType, rarity: 'Rare', typeLine: base, baseType: base, explicitMods: RING_MODS } });
  const site = tradeSite(t, [[...many(5, (i) => listing(`runic${i}`, 90, plate('Runeforged Steel Plate', 13))), ...many(5, (i) => listing(`plain${i}`, 9, plate('Steel Plate', 2)))]]);
  const result = await auto(new Poe2TradeClient(tempDir('runic')), rare('Body Armours', 'Runeforged Steel Plate', RING_MODS));
  assert.notEqual(site.searches[0].type, 'Steel Plate');
  assert.ok(result.comparables.some((row) => row.amount === 90));
  assert.notEqual(result.confidence.level, 'green');
});

test('RC16 a price is only "good" when the compared items have what makes this one valuable', async (t) => {
  const amulet = (mods) => rare('Amulets', 'Gold Amulet', mods);
  const priced = async (own, compared, make = amulet, base = 'Gold Amulet', totalCount = 60) => {
    const rows = many(10, (i) => listing(`row${i}`, 20, { item: { typeLine: base, baseType: base, explicitMods: compared } }));
    tradeSite(t, [rows], (kind) => (kind === 'search' ? Response.json({ id: 'q1', total: totalCount, result: rows.map((r) => r.id) }) : null));
    return auto(new Poe2TradeClient(tempDir('comparable')), make(own));
  };
  const full = [...RING_MODS, '+2 to Level of all Spell Skills', '20% increased Rarity of Items found'];
  // Per-row table scoring (Fix #10) rejects listings missing major mods (ratio < 0.80) -> No price + At least floor!
  const weaker = await priced(full, RING_MODS);
  assert.equal(weaker.available, false);
  assert.equal(weaker.confidence.level, 'red');
  assert.equal(weaker.bounds?.atLeastEx, 20);
  // Exact match with 60 matches and 10 good comparables earns Green ("Good match")
  const exact = await priced(full, full);
  assert.equal(exact.band.fairMarketEx, 20);
  assert.equal(exact.confidence.level, 'green');
  assert.equal((await priced([...RING_MODS, '+2 to Level of all Spell Skills'], [...RING_MODS, '+2 to Level of all Projectile Skills'])).confidence.level, 'amber', 'Other skills');
  assert.notEqual((await priced([...RING_MODS, '+3% to Maximum Fire Resistance'], RING_MODS)).confidence.level, 'green');
  const energyShield = await priced([...RING_MODS, '+40 to maximum Energy Shield'], RING_MODS, ring, 'Sapphire Ring');
  assert.notEqual(energyShield.confidence.level, 'green');
});

test('RC16 global energy shield and chaos damage are part of the automatic search', async (t) => {
  const site = tradeSite(t);
  const client = new Poe2TradeClient(tempDir('query'));
  await auto(client, ring([...RING_MODS, '+40 to maximum Energy Shield']));
  const ringFilters = site.searches[0].stats.filter((g) => g.type !== 'not').flatMap((g) => g.filters);
  assert.ok(ringFilters.some(({ id, value }) => id === 'explicit.stat_3489782002' && value.min > 30));
  const before = site.searches.length;
  await auto(client, bow('80-120', ['Quality: +20%', 'Chaos Damage: 80-120']));
  const { pdps, dps } = site.searches[before].filters.equipment_filters.filters;
  assert.ok(pdps.min < 150 && dps.min > 200, `Physical ${pdps.min} and total ${dps.min} of 120 and 240`);
  // The flat amount on armour is local: the Energy Shield of the item contains it already.
  const armour = site.searches.length;
  await auto(client, rare('Body Armours', 'Steel Plate', [...RING_MODS, '+40 to maximum Energy Shield'], ['Quality: +20%', 'Energy Shield: 300']));
  const armourFilters = site.searches[armour].stats.filter((g) => g.type !== 'not').flatMap((g) => g.filters);
  assert.ok(!armourFilters.some(({ id }) => id === 'explicit.stat_4052037485'));
});

test('RC16 the cost of finishing an item never makes it worthless', async (t) => {
  const finished = listedBow([], { properties: [property('Quality', '+20%'), property('Physical Damage', '150-280'), property('Attacks per Second', '1.20')], sockets: [{ group: 0 }, { group: 1 }], socketedItems: [{ socket: 0 }, { socket: 1 }] });
  tradeSite(t, [many(6, (i) => listing(`row${i}`, 6 + i, finished))]);
  const { band, confidence } = await auto(new Poe2TradeClient(tempDir('cost')), bow('125-233', ['Sockets: S S']));
  assert.ok(band.fastSellEx > 0 && band.fairMarketEx >= 3 && band.fairMarketEx <= 11, JSON.stringify(band));
  assert.notEqual(confidence.level, 'green');
  assert.match(confidence.reason, /rough estimate/);
});

test('RC16 rare traps and targes get an automatic price', async (t) => {
  const cases = [
    rare('Traps', 'Clay Trap', ['+2 to Level of all Spell Skills'], ['Quality: +20%', 'Physical Damage: 40-70', 'Attacks per Second: 1.75']),
    rare('Targes', 'Polished Targe', RING_MODS, ['Quality: +20%', 'Block chance: 25%', 'Armour: 171', 'Evasion Rating: 164', 'Rune Sockets: 1 (1 filled)']),
  ];
  for (const item of cases) {
    const { baseType } = item;
    const properties = baseType === 'Clay Trap' ? [property('Trap'), property('Physical Damage', '40-70'), property('Attacks per Second', '1.75')]
      : [property('[Targe]'), property('[Block] chance', '25%'), property('[Armour]', '170'), property('[Evasion|Evasion Rating]', '164')];
    const rows = many(10, (i) => listing(`row${i}`, 50, { item: { typeLine: baseType, baseType, properties: [...properties, property('Quality', '+20%')], explicitMods: item.mods.map((mod) => mod.text) } }));
    tradeSite(t, [rows], (kind) => (kind === 'search' ? Response.json({ id: 'q1', total: 60, result: rows.map((r) => r.id) }) : null));
    const { band, confidence } = await auto(new Poe2TradeClient(tempDir('classes')), item);
    assert.equal(band.fairMarketEx, 50, baseType);
    assert.equal(confidence.level, 'green', `${baseType}: ${confidence.reason}`);
  }
});

test('RC16 a rare jewel with four modifiers has no open slot', () => {
  const lines = ['{ Prefix Modifier "A" (Tier: 1) }', '+90 to maximum Life', '{ Prefix Modifier "B" (Tier: 1) }', '30% increased Spell Damage',
    '{ Suffix Modifier "C" (Tier: 1) }', '+35% to Fire Resistance', '{ Suffix Modifier "D" (Tier: 1) }', '15% increased Cast Speed'];
  const open = (item) => detectCraftingChassis(item).some((alert) => alert.kind === 'open-slot');
  assert.equal(open(rare('Jewels', 'Ruby', lines)), false);
  assert.equal(open(rare('Rings', 'Sapphire Ring', lines)), true);
});

test('RC16 a saved price follows the exchange rates, and keeps a rate that is missing later', async (t) => {
  const page = [...many(4, (i) => listing(`vaal${i}`, 10, { currency: 'vaal', item: { explicitMods: RING_MODS } })), ...many(4, (i) => listing(`chaos${i}`, 10, { currency: 'chaos', item: { explicitMods: RING_MODS } }))];
  const site = tradeSite(t, [page]);
  const client = new Poe2TradeClient(tempDir('rates'));
  const rates = (name, exaltedValue) => ({ ...RATES, rates: [{ name, exaltedValue }] });
  const seen = [];
  for (const known of [rates('Vaal Orb', 1), rates('Chaos Orb', 4), rates('Vaal Orb', 2), null]) {
    const { confidence, band } = await auto(client, ring(), known);
    seen.push([confidence.sampleSize, band.fastSellEx, band.patientAskEx]);
  }
  assert.deepEqual(seen, [[4, 10, 10], [8, 10, 40], [8, 20, 40], [8, 20, 40]]);
  assert.equal(site.searches.length, 1);
});

test('RC17 defensive filtering excludes wrong item states even when the site returns them', async (t) => {
  const gem = (id, price, quality, sockets, twiceCorrupted = false) => listing(id, price, { item: {
    typeLine: 'Spark', baseType: 'Spark', frameType: 4, corrupted: true, twiceCorrupted,
    properties: [{ name: id === 'right' ? '[Quality]' : 'Quality', values: [['+' + quality + '%', 1]] }], sockets: Array(sockets).fill({ sColour: 'G' }),
  } });
  tradeSite(t, [[listing('hidden', 7, { item: { identified: false } }), listing('shown', 81)],
    [gem('low', 10, 0, 5), gem('few', 12, 20, 3), gem('twice', 15, 20, 5, true), gem('right', 100, 20, 5)]]);
  const client = new Poe2TradeClient(tempDir('rc17-states'));
  assert.deepEqual((await manual(client, ring())).listings.map((row) => row.id), ['shown']);
  const parsed = parsePoe2Item(text('Skill Gems', 'Gem', ['Spark'], [['Level: 20', 'Quality: +20%', 'Sockets: S S S S S'], ['Corrupted']]));
  const result = await manual(client, parsed);
  assert.deepEqual(result.listings.map((row) => row.id), ['right']);
  assert.equal(result.summary.median, 100);
});

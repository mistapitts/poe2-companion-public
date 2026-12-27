'use strict';

// The Price and the Economy tab in the real page, with the real main process and hub behind it. Only PoE 2 Trade and
// the official completed-hour exchange are played by the small site below; equipment quotes are opt-in.

const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/isolated-env');

const { httpStatus, openPage } = require('./helpers/renderer-page');
const { isOfficialExchangeRequest, historyForLeagues } = require('./helpers/fake-internet');

const LEAGUE = 'Conquerors of Wraeclast';
const base64 = (text) => Buffer.from(text, 'utf8').toString('base64');
const stat = (id, text) => ({ id: `explicit.stat_${id}`, text, type: 'explicit' });
const STATS = [{ id: 'explicit', entries: [
  stat(3299347043, '# to maximum Life'),
  stat(3372524247, '#% to Fire Resistance'),
  stat(1671376347, '#% to Lightning Resistance'),
  stat(1912583179, 'Players have #% less Recovery Rate of Life and Energy Shield'),
  stat(1629357380, 'Players are periodically Cursed with Elemental Weakness'),
] }];
const ITEMS = [
  { id: 'accessory', entries: [{ type: 'Gold Ring' }] },
  { id: 'map', entries: [{ type: 'Waystone (Tier 15)' }] },
  { id: 'gem', entries: [{ type: 'Uncut Skill Gem' }, { type: 'Uncut Spirit Gem' }] },
];
const LEAGUES = [LEAGUE, `HC ${LEAGUE}`, 'Standard', 'Hardcore'];

const itemText = (itemClass, rarity, names, ...sections) => [`Item Class: ${itemClass}`, `Rarity: ${rarity}`, ...names, ...sections.flatMap((lines) => ['--------', ...[lines].flat()])].join('\n');
const RING = itemText('Rings', 'Rare', ['Doom Loop', 'Gold Ring'], 'Item Level: 80', ['+50 to maximum Life', '+30% to Fire Resistance']);
const CORRUPTED_RING = `${RING}\n--------\nCorrupted`;
const gem = (level, name = 'Uncut Skill Gem') => itemText('Uncut Skill Gems', 'Currency', [name], `Level: ${level}`, 'Creates a Skill Gem or Level an existing gem');
const waystone = (...mods) => itemText('Waystones', 'Rare', ['Dread Path', 'Waystone (Tier 15)'], 'Waystone Tier: 15', 'Item Level: 80', mods, 'Can be used in a Map Device.');
const NO_REGEN = 'Players have 60% less Recovery Rate of Life and Energy Shield';
const WEAKNESS = 'Players are periodically Cursed with Elemental Weakness';
const UNIDENTIFIED = itemText('Waystones', 'Rare', ['Waystone (Tier 15)'], 'Waystone Tier: 15', 'Item Level: 80', 'Unidentified', 'Can be used in a Map Device.');

const listing = (id, amount) => ({
  id,
  listing: { indexed: new Date(Date.now() - 3600e3).toISOString(), price: { type: '~b/o', amount, currency: 'exalted' }, account: { name: `seller-${id}`, online: {} }, fee: 100 },
  item: { frameType: 2, identified: true, name: 'Doom Loop', typeLine: 'Gold Ring', baseType: 'Gold Ring', ilvl: 80, corrupted: true },
});

const NON_EXCHANGE = new Set(['UniqueCharms','UniqueWeapons','PrecursorTablets']);
const marketId = name => ({
  'Divine Orb':'divine', 'Chaos Orb':'chaos',
})[name] || name.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// One official hour serves every league. The optional fixture feed supplies
// equipment only when the test explicitly requests it.
function otherSites(t, { prices = {}, listings = [listing('a', 40), listing('b', 60)] } = {}) {
  const sites = { prices, listings, down: new Set(), slow: {}, searches: [], asked: [] };
  const realFetch = globalThis.fetch;
  sites.configuredPriceFeed = async ({ league, category }) => {
    if (!NON_EXCHANGE.has(category) || !Object.hasOwn(prices,category)) return null;
    if (sites.down.has(category)) throw new Error('The fixture feed is unavailable.');
    return { pricePrimaryCurrency:'exalted',exaltedConversionVerified:true,
      rates:prices[category].map(name=>({id:marketId(name),name,primaryValue:league==='Standard'?7:5})) };
  };
  t.mock.method(globalThis, 'fetch', async (address, options = {}) => {
    const { hostname, pathname } = new URL(address);
    if (hostname === '127.0.0.1') return realFetch(address, options);
    if (isOfficialExchangeRequest(address, options)) {
      sites.asked.push(pathname);
      if (sites.down.has('exchange')) return new Response('', { status: 503 });
      const exchangeNames = Object.entries(prices).filter(([category]) => !NON_EXCHANGE.has(category)).flatMap(([, names]) => names);
      const priceByLeague = Object.fromEntries(LEAGUES.map(league => {
        const quotes = exchangeNames.map(name => [marketId(name), name === 'Divine Orb' ? 200 : league === 'Standard' ? 7 : 5]);
        return [league, Object.fromEntries(quotes)];
      }));
      return Response.json(historyForLeagues(priceByLeague));
    }
    assert.equal(hostname, 'www.pathofexile.com', `The app asked ${address}`);
    if (sites.down.has('trade')) return new Response('{}', { status: 429, headers: { 'retry-after': '60' } });
    const [, kind, rest] = /\/api\/trade2\/(search|fetch|data)\/(.*)$/.exec(pathname);
    if (kind === 'data') {
      if (sites.slow[rest]) await sites.slow[rest];
      return Response.json({ result: { stats: STATS, items: ITEMS, leagues: LEAGUES.map((id) => ({ id, text: id, realm: 'poe2' })) }[rest] });
    }
    if (kind === 'fetch') return Response.json({ result: decodeURIComponent(rest).split(',').map((id) => sites.listings.find((l) => l.id === id)) });
    sites.searches.push({ league: decodeURIComponent(rest).split('/').at(-1), ...JSON.parse(options.body).query });
    return Response.json({ id: `query${sites.searches.length}`, total: sites.listings.length, result: sites.listings.map((l) => l.id) });
  });
  return sites;
}

const tab = (page, name) => page.click(`.tab-btn[data-tab="${name}"]`);
const lastLine = (page) => page.toasts.at(-1)?.join(': ') || '';

/** Hero hovers this item in the game and presses the price-check key. */
async function checkItem(page, text) {
  const { app } = page;
  app.helper.foreground = 'Path of Exile 2';
  app.helper.emit('EVENT|FOREGROUND|');
  await app.pollFocus();
  app.helper.replies.COPY_ITEM = `ITEM:${base64(text)}`;
  const before = page.sent('POST /api/item/parse').length;
  await app.hotkeys.get('CommandOrControl+D')();
  await app.waitFor(() => page.sent('POST /api/item/parse').length > before, 'the page to read the item');
  await page.idle();
}
async function openPrices(t, options = {}, web = {}) {
  const sites = otherSites(t, web);
  const page = await openPage(t, { config: { autoPauseOnOpen: false }, ...(web.withPriceFeed ? {configuredPriceFeed:sites.configuredPriceFeed} : {}), ...options });
  return { page, sites };
}
const setLeagueInSettings = async (page, league) => {
  await tab(page, 'settings');
  await page.type('set-poe2-league', league);
  await page.click('save-client-settings-btn');
};
const readings = (page) => page.sent('POST /api/item/parse').map(({ league }) => league);

// ------------------------------------------------------------------------------------------------------------
// Price tab: reading an item
// ------------------------------------------------------------------------------------------------------------
test('RC16 an item that is still being read when the player changes the league is read again for the new league', async (t) => {
  const { page } = await openPrices(t);
  await checkItem(page, CORRUPTED_RING);
  assert.equal(page.text('price-parse-status-bar'), '');

  const reading = page.hold('POST /api/item/parse');
  await checkItem(page, CORRUPTED_RING);
  assert.match(page.text('price-parse-status-bar'), /Reading item stats/);
  // The league list is hidden while an item is read, so it can only change with the Settings.
  await setLeagueInSettings(page, 'Standard');
  assert.equal(reading[0].entry.aborted, true);
  assert.equal(readings(page).at(-1), 'Standard', 'RC15 stopped the request and never asked again');
  await tab(page, 'price');
  await reading.at(-1).go();
  assert.equal(page.text('price-parse-status-bar'), '', 'RC15 kept "Reading item stats" forever');
  assert.match(page.text('price-item-name'), /Doom Loop/);
});

test('RC16 an item that cannot be read leaves no waiting message, also after a change of the league', async (t) => {
  const { page } = await openPrices(t);
  await checkItem(page, CORRUPTED_RING);
  const reading = page.hold('POST /api/item/parse');
  await checkItem(page, CORRUPTED_RING);
  await reading[0].answer(httpStatus(500, { error: 'The hub is busy.' }));
  assert.match(page.text('price-parse-status-bar'), /Could not read item: The hub is busy\./);
  assert.equal(page.visible('price-content'), false);
  await setLeagueInSettings(page, 'Standard');
  await tab(page, 'price');
  assert.equal(reading.length, 1, 'There is nothing to read again');
  assert.doesNotMatch(page.text('price-parse-status-bar'), /Reading/);
});

test('RC16 a slow Trade site does not hold back the danger check, and its part of the item follows', async (t) => {
  let answerStats;
  const { page, sites } = await openPrices(t);
  sites.slow.stats = new Promise((resolve) => { answerStats = resolve; });
  t.after(() => answerStats());
  await checkItem(page, waystone(WEAKNESS, '+50 to maximum Life'));
  const answers = page.hold('POST /api/item/parse');
  assert.match(page.text('waystone-banner-title'), /DANGER WAYSTONE/);
  assert.equal(page.sent('POST /api/item/parse').length, 2, 'The missing part is asked for once more');
  assert.match(page.text('price-mods-note'), /did not send its list of modifiers/);
  assert.equal(page.all('#price-mods-list input[type="checkbox"]').every((box) => box.disabled), true);
  answers.stop();

  answerStats();
  sites.slow.stats = null;
  await checkItem(page, waystone(WEAKNESS, '+50 to maximum Life'));
  assert.equal(page.text('price-mods-note'), '');
  assert.equal(page.all('#price-mods-list input[type="checkbox"]').some((box) => !box.disabled), true);
});

test('RC16 what Trade sends late is added to the item without touching the filters the player has set', async (t) => {
  let isLate = true;
  const { page } = await openPrices(t);
  await checkItem(page, CORRUPTED_RING);
  const { item } = await page.evaluate('({ item: JSON.parse(JSON.stringify(state.parsedItem)) })');
  page.answer('POST /api/item/parse', async (_body, real) => {
    if (!isLate) return real();
    return { ok: true, item: { ...item, mods: item.mods.map(({ tradeStatId, ...mod }) => mod) }, tradeDataPending: true, autoPriceEligible: false };
  });
  const reading = page.hold('POST /api/item/parse');
  await checkItem(page, CORRUPTED_RING);
  await reading[0].go();
  assert.match(page.text('price-mods-note'), /Still loading the list of modifiers/);
  await page.type('price-min-ilvl', '78');
  isLate = false;
  await reading[1].go();
  assert.equal(page.text('price-mods-note'), '');
  assert.equal(page.el('price-min-ilvl').value, '78');
  assert.equal(page.all('#price-mods-list input[type="checkbox"]').filter((box) => !box.disabled).length, 2);

  // An answer that belongs to an item the player has left changes nothing.
  isLate = true;
  await checkItem(page, CORRUPTED_RING);
  await reading[2].go();
  await checkItem(page, gem(20));
  isLate = false;
  await reading.at(-1).go();
  await reading[3].go();
  assert.match(page.text('price-item-name'), /Uncut Skill Gem/);
});

test('RC16 an item distinguishes missing exchange prices from a completed hour with no match', async (t) => {
  const { page, sites } = await openPrices(t, {}, { prices: { UncutGems: ['Uncut Skill Gem (Level 20)'] } });
  sites.down.add('exchange');
  await checkItem(page, gem(20));
  assert.match(page.text('price-ninja-banner'), /Exchange prices are unavailable/i);
  await checkItem(page, CORRUPTED_RING);
  assert.equal(page.text('price-ninja-banner'), '', 'Rare equipment does not use exchange prices');
  sites.down.clear();
  await checkItem(page, gem(20));
  assert.match(page.text('price-ninja-banner'), /Exchange price .*5/);
  await checkItem(page, gem(3));
  assert.equal(page.text('price-ninja-banner'), '', 'the completed hour had no matching sale at that level');
});

// ------------------------------------------------------------------------------------------------------------
// Price tab: searching Trade
// ------------------------------------------------------------------------------------------------------------
test('RC16 results of an earlier search are gone when the next search fails', async (t) => {
  const { page, sites } = await openPrices(t);
  await checkItem(page, CORRUPTED_RING);
  await page.type('.mod-min[data-mod-idx="0"]', '50');
  await page.click('price-search-btn');
  assert.match(page.text('price-summary-bar'), /Median: 50 exalted/);
  assert.equal(page.all('#price-listings .listing-row').length, 2);
  assert.equal(page.visible('price-open-web-btn'), true);

  await page.click(page.all('#price-listings .preview-pin-btn')[0]);
  assert.equal(page.visible('price-item-preview'), true);
  sites.down.add('trade');
  await page.type('.mod-min[data-mod-idx="0"]', '100');
  await page.click('price-search-btn');
  assert.match(page.text('price-search-status'), /Trade error: .+/);
  assert.deepEqual([page.visible('price-results-wrap'), page.visible('price-open-web-btn')], [false, false], 'RC15 kept the old median and link');
  assert.equal(page.visible('price-item-preview'), false);
  assert.equal(page.all('#price-listings .listing-row').length, 0);
  assert.equal(page.text('price-summary-bar'), '');
  assert.equal(page.evaluate('state.lastTradeUrl'), null);
  assert.equal(page.el('price-search-btn').disabled, false);
});

test('RC16 while a new Trade search runs, the prices of the last one are not shown', async (t) => {
  const { page } = await openPrices(t);
  await checkItem(page, CORRUPTED_RING);
  await page.click('price-search-btn');
  assert.equal(page.visible('price-results-wrap'), true);
  const searching = page.hold('POST /api/trade/search');
  await page.click('price-search-btn');
  assert.equal(page.visible('price-results-wrap'), false);
  await searching[0].go();
  assert.match(page.text('price-summary-bar'), /Median: 50 exalted/);
});

test('RC16 a gem is searched with its level, which the player can change', async (t) => {
  const { page, sites } = await openPrices(t);
  const levelOf = (query) => query.filters?.misc_filters?.filters?.gem_level?.min;
  const shown = [];
  for (const [text, change] of [[gem(1)], [gem(20)], [gem(19, 'Uncut Spirit Gem')], [gem(20), '18']]) {
    await checkItem(page, text);
    shown.push(page.el('price-min-gem-level')?.value);
    if (change && page.el('price-min-gem-level')) await page.type('price-min-gem-level', change);
    await page.click('price-search-btn');
  }
  assert.deepEqual(sites.searches.map(levelOf), [1, 20, 19, 18], 'RC15 searched all levels at once');
  assert.deepEqual(shown, ['1', '20', '19', '20']);

  await page.type('price-min-gem-level', '');
  await page.click('price-search-btn');
  assert.equal(levelOf(sites.searches.at(-1)), undefined);
  assert.match(page.text('price-summary-bar'), /level/i, 'Prices of all levels are not shown as the price of this gem');

  await checkItem(page, CORRUPTED_RING);
  assert.equal(page.visible('price-min-gem-level'), false);
  await page.click('price-search-btn');
  assert.equal(levelOf(sites.searches.at(-1)), undefined, 'The level of the last gem says nothing about a ring');
});

// ------------------------------------------------------------------------------------------------------------
// Price tab: danger filter
// ------------------------------------------------------------------------------------------------------------
const FILTERS = {
  dangerFilters: [{ id: 'a', name: 'My Maps', rules: ['elemental weakness'] }, { id: 'b', name: 'No Regen', rules: ['less recovery rate'] }],
  activeDangerFilterId: 'a',
};
const verdict = (page) => [page.text('waystone-banner-title'), page.el('waystone-banner').className.replace(/\s+/g, ' ').trim()];
const marks = (page) => page.all('#price-mods-list .mod-row').map((row) => row.querySelector('.mod-tag').textContent);
/** Saves the picks "+ Danger (!)" of these catalog entries as a filter with this name. */
async function saveDangerFilter(page, name, tokens) {
  await tab(page, 'regex');
  await page.click('regex-clear-btn');
  for (const token of tokens) {
    const row = page.all('.rx-option-row').find((el) => el.querySelector('code').textContent === token);
    for (let el = row.parentNode; el.id !== 'regex-catalog-accordion'; el = el.parentNode) if (el.tagName === 'DETAILS') el.open = true;
    await page.click(row.querySelector('.btn-add-exc'));
  }
  await page.type('regex-custom-name', name);
  await page.click('regex-save-danger-btn');
}

test('RC16 a waystone on screen is checked again when the danger filter is switched, deleted or edited under the same name', async (t) => {
  const { page } = await openPrices(t, { config: { autoPauseOnOpen: false, ...FILTERS } });
  await checkItem(page, waystone(NO_REGEN));
  assert.match(page.text('waystone-banner-title'), /SAFE WAYSTONE \(My Maps\)/);

  await tab(page, 'regex');
  await page.choose('active-danger-filter-select', 'b');
  await tab(page, 'price');
  assert.match(verdict(page).join(), /DANGER WAYSTONE \(No Regen\).*danger/, 'RC15 kept the green banner of the other filter');
  assert.deepEqual(marks(page), ['RISK']);

  await tab(page, 'regex');
  await page.click('delete-danger-filter-btn');
  await tab(page, 'price');
  assert.match(verdict(page).join(), /SAFE WAYSTONE \(My Maps\).*safe/);
  assert.deepEqual(marks(page), ['EXP']);

  const token = page.evaluate('window.POE2_REGEX_CATALOG.flatMap((c) => c.subgroups).flatMap((s) => s.options).find((o) => new RegExp(o.token, "i").test("Players have 60% less Recovery Rate of Life and Energy Shield"))?.token');
  assert.ok(token, 'The catalog has an entry for less recovery');
  await saveDangerFilter(page, 'My Maps', [token]);
  await tab(page, 'price');
  assert.match(verdict(page).join(), /DANGER WAYSTONE \(My Maps\).*danger/, 'RC15 called it SAFE under the same filter name');
});

test('RC16 a waystone is never called safe while or after its check with the new filter fails', async (t) => {
  const { page } = await openPrices(t, { config: { autoPauseOnOpen: false, ...FILTERS } });
  await checkItem(page, waystone(NO_REGEN));
  const checking = page.hold('POST /api/item/parse');
  await tab(page, 'regex');
  await page.choose('active-danger-filter-select', 'b');
  await tab(page, 'price');
  assert.match(page.text('waystone-banner-title'), /Checking this waystone with No Regen/);
  // The player goes back and forth before the first check is there. Only the last one counts.
  await tab(page, 'regex');
  await page.choose('active-danger-filter-select', 'a');
  await page.choose('active-danger-filter-select', 'b');
  await checking.at(-1).go();
  for (const early of checking.slice(0, -1)) await early.go();
  await tab(page, 'price');
  assert.match(verdict(page).join(), /DANGER WAYSTONE \(No Regen\).*danger/);

  await tab(page, 'regex');
  await page.choose('active-danger-filter-select', 'a');
  await checking.at(-1).fail(new TypeError('Failed to fetch'));
  await tab(page, 'price');
  assert.match(verdict(page).join(), /WAYSTONE NOT CHECKED \(My Maps\)/);
  assert.doesNotMatch(verdict(page)[1], /safe|danger/);
  assert.deepEqual(marks(page), ['EXP'], 'The mark came from the other filter');
});

test('RC16 a filter that is changed while the waystone is still being read is the one that counts', async (t) => {
  const { page } = await openPrices(t, { config: { autoPauseOnOpen: false, ...FILTERS } });
  const reading = page.hold('POST /api/item/parse');
  await checkItem(page, waystone(NO_REGEN));
  await tab(page, 'regex');
  await page.choose('active-danger-filter-select', 'b');
  reading.stop();
  await reading[0].go();
  await tab(page, 'price');
  assert.match(verdict(page).join(), /DANGER WAYSTONE \(No Regen\).*danger/);
});

test('RC16 an unidentified waystone is neither safe nor dangerous', async (t) => {
  const { page } = await openPrices(t, { config: { autoPauseOnOpen: false, ...FILTERS } });
  await checkItem(page, UNIDENTIFIED);
  const [title, look] = verdict(page);
  assert.match(title, /WAYSTONE NOT CHECKED/, 'RC15 called it SAFE');
  assert.match(page.text('waystone-banner-details'), /not identified/);
  assert.doesNotMatch(look, /safe|danger/);
  await checkItem(page, waystone(WEAKNESS));
  assert.match(verdict(page).join(), /DANGER WAYSTONE.*danger/);
  await checkItem(page, CORRUPTED_RING);
  assert.equal(page.visible('waystone-banner'), false);
});

test('RC16 a filter rule also finds what stands beside the modifiers, such as "Corrupted"', async (t) => {
  const { page } = await openPrices(t, { config: { autoPauseOnOpen: false, dangerFilters: [{ id: 'c', name: 'Corrupted', rules: ['corrupted'] }], activeDangerFilterId: 'c' } });
  await checkItem(page, `${waystone(NO_REGEN)}\n--------\nCorrupted`);
  assert.match(verdict(page).join(), /DANGER WAYSTONE \(Corrupted\).*danger/);
  assert.match(page.text('waystone-banner-details'), /Corrupted/);
  assert.deepEqual(marks(page), ['EXP'], 'No modifier is to blame');
});

// ------------------------------------------------------------------------------------------------------------
// Price tab: looking up a name
// ------------------------------------------------------------------------------------------------------------
const MARKET = {
  Currency: ['Divine Orb', 'Chaos Orb'],
  Breach: ['Carapace Catalyst'],
  UncutGems: ['Uncut Skill Gem (Level 20)'],
  Expedition: ['Exotic Coinage'],
  Abyss: ['Preserved Rib'],
  Verisium: ['Runic Alloy'],
  UniqueCharms: ['The Fall of the Axe'],
  UniqueWeapons: ['Wandering Reliquary'],
  PrecursorTablets: ['Breach Precursor Tablet'],
  Ritual: ['Omen of Whittling'],
};
async function openQuickLookup(t, web = { prices: MARKET }) {
  const opened = await openPrices(t, {}, web);
  await opened.page.receive('overlay:open-drawer', { tab: 'price' });
  opened.page.el('price-ritual-fallback-wrap').open = true;
  return opened;
}
async function lookUp(page, name) {
  await page.type('price-ritual-name-input', name);
  await page.click('price-ritual-lookup-btn');
  return page.text('price-ritual-result');
}

test('RC16 quick lookup prices the exchange and only uses equipment quotes from an opt-in feed', async (t) => {
  const { page } = await openQuickLookup(t, {prices:MARKET,withPriceFeed:true});
  for (const name of Object.values(MARKET).flat()) {
    const result = await lookUp(page, name);
    assert.ok(result.includes(name), name);
    assert.match(result, name==='Divine Orb' ? /200 ex/ : /5 ex/, name);
    assert.doesNotMatch(result, /⚠|No exact/, name);
  }
  assert.match(await lookUp(page, 'Nonexistent Thing'), /^No exact price found for Nonexistent Thing/);
});

test('RC16 quick lookup distinguishes an incomplete price feed, an unavailable exchange and manual-only equipment', async (t) => {
  const withFeed = await openQuickLookup(t, {prices:MARKET,withPriceFeed:true});
  withFeed.sites.down.add('UniqueCharms');
  const partly = await lookUp(withFeed.page, 'The Fall of the Axe');
  assert.match(partly, /No match.*available prices.*Some prices may be missing/);
  assert.doesNotMatch(partly, /No exact/);
  assert.match(await lookUp(withFeed.page, 'Chaos Orb'), /Some prices are unavailable.*Chaos Orb/);
  withFeed.sites.down.delete('UniqueCharms');
  assert.match(await lookUp(withFeed.page, 'The Fall of the Axe'), /The Fall of the Axe.*5 ex/);
});

test('RC16 quick lookup does not treat intentionally manual equipment as an exchange outage', async (t) => {
  const {page,sites} = await openQuickLookup(t);
  sites.down.add('exchange');
  const outage = await lookUp(page, 'The Fall of the Axe');
  assert.match(outage, /Could not load exchange prices/);
  assert.doesNotMatch(outage, /No exact/);
  sites.down.clear();
  const manual = await lookUp(page, 'The Fall of the Axe');
  assert.match(manual, /No exact price found.*For equipment, check PoE 2 Trade/);
  assert.doesNotMatch(await lookUp(page, 'Chaos Orb'), /Some prices are unavailable/);
});

test('RC16 a quick price lookup goes on with the new league when the league changes meanwhile', async (t) => {
  const { page } = await openQuickLookup(t);
  const loading = page.hold('GET /api/ninja/overview');
  await lookUp(page, 'Chaos Orb');
  assert.match(page.text('price-ritual-result'), /Looking up prices/);
  const early = [...loading];
  loading.stop();
  await setLeagueInSettings(page, 'Standard');
  await Promise.all(early.map((request) => request.go()));
  await tab(page, 'price');
  const result = page.text('price-ritual-result');
  assert.match(result, /Standard.*Chaos Orb.*7 ex/, 'RC15 kept the loading message forever');
});

test('RC16 a finished quick price lookup shows the prices of the new league after a change', async (t) => {
  const { page } = await openQuickLookup(t);
  assert.match(await lookUp(page, 'Chaos Orb'), /5 ex/);
  await setLeagueInSettings(page, 'Standard');
  await tab(page, 'price');
  assert.doesNotMatch(page.text('price-ritual-result'), new RegExp(LEAGUE));
  assert.match(await lookUp(page, 'Chaos Orb'), /Standard.*Chaos Orb.*7 ex/);
});

// ------------------------------------------------------------------------------------------------------------
// Economy tab
// ------------------------------------------------------------------------------------------------------------
const categories = (page) => page.all('.ninja-cat-btn').map((btn) => btn.textContent);
const economy = (page) => page.all('#ninja-list .ninja-row').map((row) => row.querySelector('.ninja-name').textContent.trim());
async function searchEconomy(page, text) {
  await page.type('ninja-search-input', text);
  await page.advance(200);
}

test('RC16 all Economy categories are back as soon as their list can be loaded', async (t) => {
  const { page } = await openPrices(t, { answers: { 'GET /api/ninja/categories': httpStatus(503, { error: 'busy' }) } }, { prices: MARKET });
  await page.receive('overlay:open-drawer', { tab: 'ninja' });
  assert.equal(categories(page).length, 3);
  assert.deepEqual(economy(page), ['Divine Orb', 'Chaos Orb', 'Exalted Orb'], 'The prices are shown nevertheless');

  page.answer('GET /api/ninja/categories', async (_body, real) => real());
  await page.click('ninja-refresh-btn');
  assert.equal(categories(page).length, 24, 'RC15 kept three until a restart');
  const { length } = page.sent('GET /api/ninja/categories');
  await page.click('ninja-refresh-btn');
  assert.equal(page.sent('GET /api/ninja/categories').length, length, 'A complete list is not asked for again');
});

test('RC16 the Economy tab follows the league from Settings', async (t) => {
  const { page } = await openPrices(t, {}, { prices: MARKET });
  await page.receive('overlay:open-drawer', { tab: 'ninja' });
  assert.match(page.text('ninja-meta'), new RegExp(LEAGUE));
  const loading = page.hold('GET /api/ninja/overview');
  await page.click('ninja-refresh-btn');
  loading.stop();
  await setLeagueInSettings(page, 'Standard');
  await tab(page, 'ninja');
  assert.match(page.text('ninja-meta'), /^Standard/, 'RC15 kept the old league');
  assert.match(page.text('ninja-list'), /Chaos Orb\s*7/);
  await loading[0].go();
  assert.match(page.text('ninja-meta'), /^Standard/, 'A late answer for the old league changes nothing');

  // A league the player picks here stays until the one in Settings changes.
  await page.choose('ninja-league-select', 'Hardcore');
  await setLeagueInSettings(page, 'Standard');
  await tab(page, 'ninja');
  assert.match(page.text('ninja-meta'), /^Hardcore/);
  await setLeagueInSettings(page, 'My Private League');
  await tab(page, 'ninja');
  assert.equal(page.el('ninja-league-select').value, 'My Private League', 'also one absent from the completed exchange hour');
  assert.match(page.text('ninja-meta'), /^My Private League/);
});

test('RC16 Refresh during an Economy search shows the search again', async (t) => {
  const { page } = await openPrices(t, {}, { prices: MARKET });
  await page.receive('overlay:open-drawer', { tab: 'ninja' });
  await searchEconomy(page, 'omen');
  assert.deepEqual(economy(page), ['Omen of Whittling']);
  await page.click('ninja-refresh-btn');
  assert.deepEqual([page.el('ninja-search-input').value, economy(page)], ['omen', ['Omen of Whittling']], 'RC15 showed the Currency tab, or no items');
  assert.match(page.text('ninja-meta'), /Search "omen"/);
  await setLeagueInSettings(page, 'Standard');
  await tab(page, 'ninja');
  assert.match(page.text('ninja-meta'), /Search "omen".*Standard/);
  await searchEconomy(page, '');
  assert.deepEqual(economy(page), ['Divine Orb', 'Chaos Orb', 'Exalted Orb']);
  assert.match(page.text('ninja-meta'), /^Standard/);
});

test('RC16 an Economy search that did not work does not say that there is no such item', async (t) => {
  const { page, sites } = await openPrices(t, {}, { prices: MARKET });
  await page.receive('overlay:open-drawer', { tab: 'ninja' });
  await searchEconomy(page, 'omen');
  sites.down.add('exchange');
  await page.click('ninja-refresh-btn'); // bypass the completed-hour cache explicitly
  assert.match(page.text('ninja-list'), /Could not load prices.*Click Refresh/);
  assert.doesNotMatch(page.text('ninja-list'), /No items/);
  sites.down.clear();
  await page.click('ninja-refresh-btn');
  assert.deepEqual(economy(page), ['Omen of Whittling']);

  page.answer('GET /api/ninja/search', httpStatus(502, { error: 'Exchange history search failed' }));
  await searchEconomy(page, 'orb');
  assert.deepEqual(economy(page), [], 'Prices of another category would look like the result');
  assert.match(page.text('ninja-list'), /Could not search exchange history.*Click Refresh/i);
});

test('RC16 an Economy category that cannot be loaded is not shown as an empty one', async (t) => {
  const { page, sites } = await openPrices(t, {}, { prices: MARKET });
  sites.down.add('exchange');
  await page.receive('overlay:open-drawer', { tab: 'ninja' });
  assert.match(page.text('ninja-meta'), /Exchange prices are unavailable/i);
  assert.doesNotMatch(page.text('ninja-meta'), /0 items|live/, 'RC15 called it "(0 items) · live"');
});

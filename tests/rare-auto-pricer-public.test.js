'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
require('./helpers/isolated-env');
const { parsePoe2Item } = require('../hub/item-parser');
const { Poe2TradeClient } = require('../hub/trade');
const { CurrencyRatesClient } = require('../hub/currency');
const { createLocalHubServer } = require('../hub/server');
const core = require('../hub/rare-auto-pricer');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const league = 'Conquerors of Wraeclast';
const ringText = (rarity = 'Rare', ilvl = 82, suffix = '') => [
  'Item Class: Rings', `Rarity: ${rarity}`,
  ...(rarity === 'Rare' ? ['Fixture Loop'] : []), 'Sapphire Ring',
  '--------', `Item Level: ${ilvl}`, '--------',
  '+80 to maximum Life', '+40% to Fire Resistance', '+35% to Lightning Resistance',
  ...(suffix ? ['--------', suffix] : []),
].join('\n');
const waystoneText = [
  'Item Class: Waystones', 'Rarity: Rare', 'Fixture Map', 'Waystone (Tier 15)',
  '--------', 'Waystone Tier: 15', '--------', 'Item Level: 82',
  '--------', 'Monsters have 20% increased Movement Speed',
].join('\n');

function fixture(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function localConfig(dir) {
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({
    agentInboxDir: path.join(dir, 'inbox'), agentAnswersDir: path.join(dir, 'answers'), poe2League: league,
  }));
}

test('Public auto-price eligibility is restricted to identified equipment and the approved crafting ilvl floor', () => {
  assert.equal(core.isAutoPriceEligible(parsePoe2Item(ringText('Rare', 1))), true);
  assert.equal(core.isAutoPriceEligible(parsePoe2Item(ringText('Rare', 82, 'Corrupted'))), true);
  assert.equal(core.isAutoPriceEligible(parsePoe2Item(ringText('Rare', 82, 'Mirrored'))), true);
  assert.equal(core.isAutoPriceEligible(parsePoe2Item(ringText('Normal', 65))), true);
  assert.equal(core.isAutoPriceEligible(parsePoe2Item(ringText('Magic', 65))), true);
  assert.equal(core.isAutoPriceEligible(parsePoe2Item(ringText('Normal', 64))), false);
  assert.equal(core.isAutoPriceEligible(parsePoe2Item(ringText('Magic', 82, 'Corrupted'))), false);
  assert.equal(core.isAutoPriceEligible(parsePoe2Item(ringText('Normal', 82, 'Mirrored'))), false);
  assert.equal(core.isAutoPriceEligible(parsePoe2Item(ringText('Rare', 82, 'Unidentified'))), false);
  assert.equal(core.isAutoPriceEligible(parsePoe2Item(waystoneText)), false);
  const jewel = parsePoe2Item('Item Class: Jewels\nRarity: Rare\nFixture Jewel\nRuby\n--------\nItem Level: 80\n--------\n12% increased Attack Damage');
  assert.equal(core.isAutoPriceEligible(jewel), true);
  assert.equal(core.normalizeProspectiveItem(jewel, { currencyRates: { exaltedConversionVerified: true } }).upgrades.length, 0);
  for (const itemClass of ['Body Armours', 'Warstaves']) {
    const equipment = parsePoe2Item(`Item Class: ${itemClass}\nRarity: Rare\nFixture Item\nFixture Base\n--------\nItem Level: 82`);
    assert.equal(core.isAutoPriceEligible(equipment), true, itemClass);
  }
  const currency = parsePoe2Item('Item Class: Stackable Currency\nRarity: Currency\nExalted Orb\n--------\nStack Size: 1/20');
  assert.equal(core.isAutoPriceEligible(currency), false);
});

// Tests below exercise only synthetic fixtures, injected HTTP responders and local loopback service.

test('currency quotes advertise Exalted conversion only when the upstream response establishes it', async (t) => {
  const dir = fixture(t, 'poe2-rare-currency-');
  let payload;
  const client = new CurrencyRatesClient(dir, { fetchImpl: async () => new Response(JSON.stringify(payload)) });
  function fixtureQuote(primary, rates) {
    return { core: { ...(primary ? { primary } : {}), rates, items: [{ id: 'divine', name: 'Divine Orb' }, { id: 'chaos', name: 'Chaos Orb' }] }, lines: [{ id: 'divine', primaryValue: 1 }, { id: 'chaos', primaryValue: 0.1 }] };
  }
  payload = fixtureQuote('divine', { exalted: 120 });
  const verified = await client.getCategory(league, 'Currency');
  assert.equal(verified.exaltedConversionVerified, true);
  assert.equal(verified.divineExaltedRate, 120);
  assert.equal(verified.pricePrimaryCurrency, 'divine');
  payload = fixtureQuote('divine', {});
  const unknown = await client.getCategory(league, 'Currency', { forceRefresh: true });
  assert.equal(unknown.exaltedConversionVerified, false);
  payload = fixtureQuote('exalted', {});
  assert.equal((await client.getCategory(league, 'Currency', { forceRefresh: true })).exaltedConversionVerified, true);
  payload = fixtureQuote(undefined, {});
  const missingPrimary = await client.getCategory(league, 'Currency', { forceRefresh: true });
  assert.equal(missingPrimary.pricePrimaryCurrency, null);
  assert.equal(missingPrimary.exaltedConversionVerified, false);
});

test('Public auto-price HTTP route validates legal/local-token/Origin gates and only prices the actual pasted item', async (t) => {
  const dir = fixture(t, 'poe2-rare-route-');
  localConfig(dir);
  let accepted = false;
  let throttled = false;
  const probes = [];
  let manualCalls = 0;
  const currencySnapshot = { pricePrimaryCurrency: 'exalted', exaltedConversionVerified: true, divineExaltedRate: 120, rates: [], source: 'fixture' };
  const autoResult = { confidence: 'green', queryMeta: { probeCount: 1 }, listings: [] };
  const trade = {
    cooldownUntil: 0, pacingUntil: 0,
    getAutoPriceRateLimit() { return { retryAfterMs: throttled ? 25_000 : 0, cooldownUntil: 0, pacingUntil: 0 }; },
    matchItemMods: async (item) => item,
    autoPriceItem: async (item, options) => {
      probes.push({ item, options });
      if (throttled) {
        const error = new Error('Synthetic API rate limit');
        error.status = 429;
        error.retryAfterMs = 25_000;
        throw error;
      }
      return autoResult;
    },
    search: async () => { manualCalls++; return { total: 0, listings: [], summary: null }; },
  };
  const { server } = createLocalHubServer({
    dataDir: dir, watchAnswers: false, localAuthToken: 'synthetic-local-test-token',
    isLegalAccepted: () => accepted,
    tradeClient: trade,
    currencyClient: { getCategory: async () => currencySnapshot, getRates: async () => currencySnapshot, lookupItem: async () => null },
    fetchImpl: async () => { throw new Error('No external HTTP allowed in this test'); },
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const token = { 'x-poe2-local-token': 'synthetic-local-test-token' };
    const item = parsePoe2Item(ringText());
    const request = (route, body = {}, headers = token) => fetch(base + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
    });
    const body = { rawText: ringText(), item, league };
    assert.equal((await request('/api/trade/auto-price', body)).status, 403);
    accepted = true;
    assert.equal((await request('/api/trade/auto-price', body, {})).status, 403);
    assert.equal((await request('/api/trade/auto-price', body, { ...token, Origin: 'https://untrusted.example' })).status, 403);
    assert.equal((await request('/api/trade/auto-price', { rawText: 'ordinary chat text', league })).status, 400);
    assert.equal((await request('/api/trade/auto-price', { rawText: ringText('Magic', 50), league })).status, 400);
    assert.equal((await request('/api/trade/auto-price', { rawText: waystoneText, league })).status, 400);
    assert.equal(probes.length, 0);
    const parsed = await (await request('/api/item/parse', { itemText: ringText(), league })).json();
    assert.equal(parsed.autoPriceEligible, true);
    assert.equal((await (await request('/api/item/parse', { itemText: waystoneText, league })).json()).autoPriceEligible, false);
    const response = await request('/api/trade/auto-price', { ...body, item: { ...item, baseType: 'Wrong Supplied Base' } });
    assert.equal(response.status, 200);
    const priced = await response.json();
    assert.equal(priced.ok, true);
    assert.equal(priced.item.baseType, 'Sapphire Ring');
    assert.deepEqual(priced.autoPrice, autoResult);
    assert.equal(probes.length, 1);
    assert.equal(probes[0].item.baseType, 'Sapphire Ring');
    assert.equal(probes[0].options.league, league);
    assert.ok(Object.hasOwn(priced, 'rateLimit'));
    assert.equal(manualCalls, 0);
    throttled = true;
    const limited = await request('/api/trade/auto-price', body);
    assert.equal(limited.status, 429);
    assert.match(JSON.stringify(await limited.json()), /25000|rate limit/i);
    assert.equal((await request('/api/trade/search', { item, selectedMods: [], league })).status, 200);
    assert.equal(manualCalls, 1);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('a pricing request can refresh an old cached quote that lacks conversion evidence without sending its old validator', async (t) => {
  const dir = fixture(t, 'poe2-rare-currency-migrate-');
  const seen = [];
  const client = new CurrencyRatesClient(dir, { fetchImpl: async (_url, options) => {
    seen.push(options.headers['If-None-Match']);
    return new Response(JSON.stringify({ core: { primary: 'divine', rates: { exalted: 120 }, items: [{ id: 'divine', name: 'Divine Orb' }] }, lines: [{ id: 'divine', primaryValue: 1 }] }), { headers: { ETag: '"new-proof"' } });
  } });
  await client.getCategory(league, 'Currency');
  const cachePath = client._cachePath(league, 'Currency');
  const record = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
  delete record.data.exaltedConversionVerified;
  delete record.data.pricePrimaryCurrency;
  record.etag = '"old-quote-without-proof"';
  fs.writeFileSync(cachePath, JSON.stringify(record));
  // Schema v2 fails closed on legacy caches missing conversion verification and refreshes without the stale ETag validator
  const refreshed = await client.getCategory(league, 'Currency', { requireConversionEvidence: true });
  assert.equal(refreshed.exaltedConversionVerified, true);
  assert.equal(seen.length, 2);
  assert.equal(seen[1], undefined);
  assert.equal((await client.getCategory(league, 'Currency', { requireConversionEvidence: true })).cached, true);
  assert.equal(seen.length, 2);
});

test('advanced clipboard preserves tier, explicit modifier-level proof, origins and rune occupancy uncertainty', () => {
  const bow = (sockets, rune = []) => [
    'Item Class: Bows', 'Rarity: Rare', 'Fixture Bow', 'Expert Dualstring Bow',
    '--------', 'Physical Damage: 60-120 (augmented)', 'Attacks per Second: 1.2', sockets,
    '--------', 'Item Level: 82', '--------',
    '{ Fractured Sanctified Prefix Modifier "Flaring" (Tier: 1) (Required Item Level: 75) }',
    'Adds 50(40-60) to 100(80-120) Physical Damage',
    '{ Desecrated Suffix Modifier "Fixture" (Tier: 2) }', '+32% to Fire Resistance',
    ...rune,
  ].join('\n');
  const item = parsePoe2Item(bow('Sockets: S S', ['{ Rune Modifier }', '20% increased Physical Damage', '+5% to Cold Resistance']));
  assert.equal(item.itemLevel, 82);
  assert.equal(item.runeSockets, 2);
  assert.equal(item.filledRuneSockets, null);
  assert.equal(item.runeSocketOccupancyKnown, false);
  assert.equal(item.fractured, true);
  assert.deepEqual(item.fracturedMods, ['Adds 50 to 100 Physical Damage']);
  const fractured = item.mods.find((mod) => mod.modName === 'Flaring');
  assert.equal(fractured.affixKind, 'prefix');
  assert.equal(fractured.tier, 1);
  assert.equal(fractured.modIlvlHint, 75);
  assert.equal(fractured.fractured, true);
  assert.equal(fractured.sanctified, true);
  const desecrated = item.mods.find((mod) => mod.modName === 'Fixture');
  assert.equal(desecrated.desecrated, true);
  assert.equal(desecrated.tier, 2);
  assert.equal(desecrated.modIlvlHint, null);
  const runes = item.mods.filter((mod) => mod.type === 'rune');
  assert.equal(runes.length, 2);
  assert.equal(runes[0].craftGroup, runes[1].craftGroup);
  const empty = parsePoe2Item(bow('Sockets: S S'));
  assert.equal(empty.filledRuneSockets, 0);
  const explicit = parsePoe2Item(bow('Rune Sockets: 2 (1 filled)', ['{ Rune Modifier }', '20% increased Physical Damage']));
  assert.equal(explicit.filledRuneSockets, 1);
  assert.equal(explicit.runeSocketOccupancyKnown, true);
  const ordinary = parsePoe2Item(ringText());
  assert.ok(ordinary.mods.some((mod) => mod.text.includes('maximum Life')));
  assert.ok(ordinary.mods.every((mod) => mod.modIlvlHint == null));
});

function mockPriceRenderer() {
  const classNode = () => {
    const classes = new Set();
    const node = { open: true, disabled: false, textContent: '', value: league, title: '', children: [], events: {}, appendChild(child) { this.children.push(child); return child; }, addEventListener(event, cb) { this.events[event] = cb; },
      classList: {
        add(...names) { names.forEach((name) => classes.add(name)); }, remove(...names) { names.forEach((name) => classes.delete(name)); },
        toggle(name, enabled) { if (enabled === undefined) enabled = !classes.has(name); if (enabled) classes.add(name); else classes.delete(name); return enabled; },
        contains(name) { return classes.has(name); },
      },
    };
    Object.defineProperty(node, 'className', { get: () => [...classes].join(' '), set(value) { classes.clear(); for (const name of String(value).split(/\s+/)) if (name) classes.add(name); } });
    return node;
  };
  const nodes = new Map();
  const $ = (id) => { if (!nodes.has(id)) nodes.set(id, classNode()); return nodes.get(id); };
  const calls = [], opened = [];
  let respond = async () => { throw new Error('No fixture response configured'); };
  const context = {
    AbortController, URL, $, document: { createElement: classNode },
    state: { priceParseSeq: 0, priceSearchSeq: 0, priceAutoSeq: 0, priceAutoEligible: false, priceManualTouched: false, hubSettings: { poe2League: league } },
    openModal() {}, getActiveDangerFilter: () => ({ rules: [], name: 'Fixture' }), showToast() {},
    api: { openTradeUrl(url) { opened.push(url); } },
    renderParsedItem(item) { context.state.parsedItem = item; $('price-content').classList.remove('hidden'); },
    async localFetch(route, options) { calls.push({ route, body: JSON.parse(options.body) }); return respond(route, calls.at(-1).body); },
  };
  const js = read('overlay/renderer/app.js');
  const start = js.indexOf('function safeOfficialPriceTradeUrl(');
  const end = js.indexOf('async function ensureLeaguesDropdown(', start);
  assert.ok(start >= 0 && end > start);
  vm.createContext(context);
  vm.runInContext(js.slice(start, end), context);
  return { context, $, calls, opened, respond(fn) { respond = fn; }, run(expression) { return vm.runInContext(expression, context); } };
}

function estimate(level = 'green') {
  return {
    band: { fastSellEx: 10, fastSellDiv: 0.1, fairMarketEx: 20, fairMarketDiv: 0.2, patientAskEx: 30, patientAskDiv: 0.3, currencyUnit: 'exalted' },
    confidence: { level, reason: 'Fixture sample', sampleSize: 7, effectiveSampleSize: 6 },
    queryMeta: { probesUsed: 1, totalFound: 7, tradeUrl: `https://www.pathofexile.com/trade2/search/poe2/${encodeURIComponent(league)}/fixture` },
    chassisAlerts: [{ title: 'Fixture', detail: 'Potential crafting base' }], drivers: ['Life'],
    comparables: [{ priceDisplay: '20 Ex', account: 'Fixture account', isInstantBuyout: true, tradeUrl: `https://www.pathofexile.com/trade2/search/poe2/${encodeURIComponent(league)}/fixture`, deltas: ['Life +5'] }],
  };
}

test('Public renderer immediately performs one automatic request on eligible scans and keeps manual controls available', async () => {
  const renderer = mockPriceRenderer();
  const { context, $, calls } = renderer;
  renderer.respond(async (route, body) => route === '/api/item/parse'
    ? { item: { raw: body.itemText }, autoPriceEligible: body.itemText !== 'waystone' }
    : { ok: true, autoPrice: estimate('green'), rateLimit: {} });
  await renderer.run('loadPriceCheckItem("rare item")');
  assert.deepEqual(calls.map((c) => c.route), ['/api/item/parse', '/api/trade/auto-price']);
  assert.equal($('price-manual-details').open, false);
  assert.equal($('price-auto-card').classList.contains('green'), true);
  assert.equal($('price-auto-fair-exalted').textContent, '20');
  assert.equal($('price-auto-comps-wrap').classList.contains('hidden'), false);
  assert.equal(renderer.opened.length, 0);
  assert.equal(renderer.run('safeOfficialPriceTradeUrl("https://wrong.example/trade2/search/poe2/League/foo")'), null);
  assert.equal(renderer.run('safeOfficialPriceTradeUrl("https://user@www.pathofexile.com/trade2/search/poe2/League/foo")'), null);
  assert.equal(renderer.run('safeOfficialPriceTradeUrl("https://www.pathofexile.com/trade2/search/poe2/League/foo?redirect=1")'), null);
  renderer.run('openOfficialPriceTradeUrl(state.priceAutoTradeUrl)');
  assert.equal(renderer.opened.length, 1);

  calls.length = 0;
  await renderer.run('loadPriceCheckItem("waystone")');
  assert.deepEqual(calls.map((c) => c.route), ['/api/item/parse']);
  assert.equal(context.state.priceAutoEligible, false);
  assert.equal($('price-manual-details').open, true);
  assert.equal($('price-auto-card').classList.contains('hidden'), true);
});

test('Amber, Red, errors and user manual intent remain open, and obsolete async price replies cannot replace a new item', async () => {
  const renderer = mockPriceRenderer();
  const { context, $, calls } = renderer;
  let confidence = 'amber';
  let rejectNext = false;
  renderer.respond(async (route, body) => {
    if (route === '/api/item/parse') return { item: { raw: body.itemText }, autoPriceEligible: body.itemText !== 'noneligible' };
    if (rejectNext) throw new Error('Fixture offline');
    return { ok: true, autoPrice: estimate(confidence), rateLimit: {} };
  });
  await renderer.run('loadPriceCheckItem("amber item")');
  assert.equal($('price-manual-details').open, true);
  assert.equal($('price-auto-card').classList.contains('amber'), true);
  confidence = 'red';
  await renderer.run('loadPriceCheckItem("red item")');
  assert.equal($('price-auto-card').classList.contains('red'), true);
  assert.equal($('price-manual-details').open, true);
  renderer.respond(async (route, body) => route === '/api/item/parse'
    ? { item: { raw: body.itemText }, autoPriceEligible: true }
    : { ok: true, autoPrice: { ...estimate('green'), queryMeta: { ...estimate('green').queryMeta, usedRelaxedFallback: true } }, rateLimit: {} });
  await renderer.run('loadPriceCheckItem(\"broader item\")');
  assert.equal($('price-auto-card').classList.contains('amber'), true);
  assert.equal($('price-manual-details').open, true);
  assert.match($('price-auto-status').textContent, /Broader comparable search/);
  renderer.respond(async (route, body) => {
    if (route === '/api/item/parse') return { item: { raw: body.itemText }, autoPriceEligible: true };
    throw new Error('Fixture offline');
  });
  rejectNext = true;
  await renderer.run('loadPriceCheckItem("failed item")');
  assert.equal($('price-manual-details').open, true);
  assert.match($('price-auto-status').textContent, /Fixture offline/);

  let finish;
  renderer.respond(async (route, body) => route === '/api/item/parse'
    ? { item: { raw: body.itemText }, autoPriceEligible: body.itemText !== 'noneligible' }
    : new Promise(resolve => { finish = resolve; }));
  const pending = renderer.run('loadPriceCheckItem("manual intent")');
  await new Promise(resolve => setImmediate(resolve));
  context.state.priceManualTouched = true;
  $('price-manual-details').open = true;
  finish({ ok: true, autoPrice: estimate('green'), rateLimit: {} });
  await pending;
  assert.equal($('price-manual-details').open, true);
  assert.equal($('price-auto-card').classList.contains('green'), true);

  const stale = renderer.run('loadPriceCheckItem("obsolete item")');
  await new Promise(resolve => setImmediate(resolve));
  await renderer.run('loadPriceCheckItem("noneligible")');
  finish({ ok: true, autoPrice: estimate('green'), rateLimit: {} });
  await stale;
  assert.equal(context.state.parsedItem.raw, 'noneligible');
  assert.equal($('price-auto-card').classList.contains('hidden'), true);
  assert.equal($('price-manual-details').open, true);
  assert.ok(calls.every((entry) => entry.route !== '/api/trade/search'));
});

test('Public price card appears before always-accessible manual filters and legacy search does not clear the automatic summary', () => {
  const html = read('overlay/renderer/index.html');
  const js = read('overlay/renderer/app.js');
  const css = read('overlay/renderer/styles.css');
  for (const id of ['price-auto-card', 'price-auto-comps', 'price-manual-details', 'price-search-btn', 'price-mods-list', 'price-auto-fast-exalted', 'price-auto-fair-exalted', 'price-auto-patient-exalted']) {
    assert.equal(html.match(new RegExp(`id="${id}"`, 'g'))?.length, 1, id);
  }
  assert.ok(html.indexOf('id="price-auto-card"') < html.indexOf('id="price-manual-details"'));
  assert.ok(html.indexOf('id="price-manual-details"') < html.indexOf('id="price-search-btn"'));
  assert.match(html, /<details id="price-manual-details"[^>]+open/);
  assert.ok(css.includes('.price-auto-card'));
  assert.ok(js.includes('priceManualTouched'));
  const searchStart = js.indexOf("'/api/trade/search'");
  assert.ok(searchStart >= 0);
  assert.ok(!js.slice(searchStart - 900, searchStart + 1200).includes('clearAutoPriceCard'));
});

const verifiedRates = { exaltedConversionVerified: true, divineExaltedRate: 120, rates: [] };

function tradeFixture(t) {
  const client = new Poe2TradeClient(fixture(t, 'poe2-rare-trade-'));
  client._writeCache('items', [{ id: 'accessory', entries: [{ type: 'Sapphire Ring' }] }]);
  client._writeCache('stats', [{ id: 'explicit', entries: [
    { id: 'explicit.stat_123', text: '+# to maximum Life' },
    { id: 'explicit.stat_456', text: '+#% to Fire Resistance' },
    { id: 'explicit.stat_789', text: '+#% to Lightning Resistance' },
  ] }]);
  return client;
}

function listingEntry(id, ordinal, { instant = true, account = `fixture-seller-${ordinal}`, price = 12 + ordinal, currency = 'exalted' } = {}) {
  return {
    id, item: { frameType: 2, identified: true, itemClass: 'Rings', name: `Fixture ${ordinal}`, baseType: 'Sapphire Ring', typeLine: 'Sapphire Ring', ilvl: 82, explicitMods: ['+80 to maximum Life', '+40% to Fire Resistance', '+35% to Lightning Resistance'] },
    listing: { indexed: new Date(Date.now() - (ordinal + 1) * 1000).toISOString(), price: { amount: price, currency }, account: { name: account, online: {} }, ...(instant ? { fee: 250 } : {}) },
  };
}

function mockTradeProbes(client, samples) {
  const searches = [];
  const fetches = [];
  const byId = new Map();
  client._fetchJson = async (url, options = {}, controls = {}) => {
    if (url.includes('/search/poe2/')) {
      assert.equal(options.method, 'POST');
      assert.equal(controls.maxAttempts, 1);
      controls.onAttempt?.();
      const payload = JSON.parse(options.body);
      const i = searches.length;
      searches.push(payload);
      const sample = samples[Math.min(i, samples.length - 1)];
      if (sample.error) throw sample.error;
      for (const row of sample.rows) byId.set(row.id, row);
      return { id: `fixture-query-${i}`, total: sample.total, result: sample.rows.map((row) => row.id) };
    }
    if (url.includes('/fetch/')) {
      fetches.push(url);
      const ids = url.split('/fetch/')[1].split('?')[0].split(',');
      return { result: ids.map(id => byId.get(id)).filter(Boolean) };
    }
    throw new Error(`Unexpected synthetic Trade request: ${url}`);
  };
  return { searches, fetches };
}

test('real Public Trade client uses one dense Instant Buyout probe and a ten-minute signature/league cache', async (t) => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const client = tradeFixture(t);
  const rows = Array.from({ length: 8 }, (_, i) => listingEntry(`dense-${i}`, i));
  const { searches, fetches } = mockTradeProbes(client, [{ total: 8, rows }]);
  const item = parsePoe2Item(ringText());
  const result = await client.autoPriceItem(item, { league, currencyRates: verifiedRates });
  assert.equal(searches.length, 1);
  assert.equal(fetches.length, 1);
  assert.equal(searches[0].query.status.option, 'securable');
  assert.equal(result.queryMeta.probesUsed, 1);
  assert.equal(result.queryMeta.fromCache, false);
  assert.equal(result.queryMeta.usedCoreFallback, false);
  assert.ok(searches[0].query.stats.some((group) => group.type === 'and' && group.filters.length > 0));
  assert.ok(result.comparables.length <= 5);
  const cached = await client.autoPriceItem(parsePoe2Item(ringText()), { league, currencyRates: verifiedRates });
  assert.equal(cached.queryMeta.fromCache, true);
  assert.equal(cached.queryMeta.probesUsed, 0);
  assert.equal(searches.length, 1);
  await client.autoPriceItem(item, { league: 'Fixture Different League', currencyRates: verifiedRates });
  assert.equal(searches.length, 2);
  now += 10 * 60 * 1000 - 1;
  assert.equal((await client.autoPriceItem(item, { league, currencyRates: verifiedRates })).queryMeta.fromCache, true);
  now += 1;
  assert.equal((await client.autoPriceItem(item, { league, currencyRates: verifiedRates })).queryMeta.fromCache, false);
  assert.equal(searches.length, 3);
});

test('sparse sample permits only one onlineleague fallback and zero matches permit only one relaxed securable probe', async (t) => {
  const item = parsePoe2Item(ringText());
  const sparse = tradeFixture(t);
  const sparsePrimary = Array.from({ length: 3 }, (_, i) => listingEntry(`sparse-${i}`, i));
  const fallback = Array.from({ length: 6 }, (_, i) => listingEntry(`online-${i}`, i + 3, { instant: false }));
  const sparseMock = mockTradeProbes(sparse, [{ total: 3, rows: sparsePrimary }, { total: 6, rows: fallback }]);
  const sparseResult = await sparse.autoPriceItem(item, { league, currencyRates: verifiedRates });
  assert.deepEqual(sparseMock.searches.map(({ query }) => query.status.option), ['securable', 'onlineleague']);
  assert.equal(sparseResult.queryMeta.probesUsed, 2);
  assert.equal(sparseResult.queryMeta.usedOnlineFallback, true);
  assert.ok(sparseResult.comparables.length <= 5);
  assert.equal((await sparse.autoPriceItem(item, { league, currencyRates: verifiedRates })).queryMeta.fromCache, true);
  assert.equal(sparseMock.searches.length, 2);

  const zero = tradeFixture(t);
  const zeroMock = mockTradeProbes(zero, [{ total: 0, rows: [] }, { total: 3, rows: sparsePrimary }]);
  const zeroResult = await zero.autoPriceItem(item, { league, currencyRates: verifiedRates });
  assert.deepEqual(zeroMock.searches.map(({ query }) => query.status.option), ['securable', 'securable']);
  assert.equal(zeroResult.queryMeta.probesUsed, 2);
  assert.equal(zeroResult.queryMeta.usedOnlineFallback, false);
  assert.equal(zeroResult.queryMeta.usedRelaxedFallback, true);
  assert.notEqual(zeroResult.confidence.level, 'green');
  assert.notDeepEqual(zeroMock.searches[0].query, zeroMock.searches[1].query);
  assert.equal((await zero.autoPriceItem(item, { league, currencyRates: verifiedRates })).queryMeta.fromCache, true);
  assert.equal(zeroMock.searches.length, 2);
});

test('an automatic 429 never retries a trade POST, and a blocked second probe preserves the primary estimate without caching it', async (t) => {
  const item = parsePoe2Item(ringText());
  const throttled = new Error('Synthetic Trade rate limit');
  throttled.status = 429;
  throttled.retryAfterMs = 30_000;
  const first = tradeFixture(t);
  const firstMock = mockTradeProbes(first, [{ error: throttled }]);
  await assert.rejects(first.autoPriceItem(item, { league, currencyRates: verifiedRates }), { status: 429 });
  assert.equal(firstMock.searches.length, 1);
  assert.equal(first.autoPriceCache.size, 0);
  const rejected = tradeFixture(t);
  const badQuery = new Error('Synthetic weighted query rejected');
  badQuery.status = 400;
  const rejectedMock = mockTradeProbes(rejected, [{ error: badQuery }]);
  await assert.rejects(rejected.autoPriceItem(item, { league, currencyRates: verifiedRates }), { status: 400 });
  assert.equal(rejectedMock.searches.length, 1);
  const second = tradeFixture(t);
  const sample = Array.from({ length: 3 }, (_, i) => listingEntry(`p-${i}`, i));
  const secondMock = mockTradeProbes(second, [{ total: 3, rows: sample }, { error: throttled }]);
  const result = await second.autoPriceItem(item, { league, currencyRates: verifiedRates });
  assert.equal(secondMock.searches.length, 2);
  assert.match(result.queryMeta.rateLimitNote, /rate limit/i);
  assert.equal(second.autoPriceCache.size, 0);
});

test('simultaneous identical automatic scans coalesce to one Trade search and a real mocked short 429 never retries', async (t) => {
  const item = parsePoe2Item(ringText());
  const concurrent = tradeFixture(t);
  let searches = 0, finishSearch;
  const rows = Array.from({ length: 6 }, (_, i) => listingEntry(`coalesced-${i}`, i));
  concurrent._fetchJson = async (url, options, controls) => {
    if (url.includes('/search/')) {
      searches++;
      controls.onAttempt();
      return new Promise(resolve => { finishSearch = resolve; });
    }
    if (url.includes('/fetch/')) return { result: rows };
    throw new Error('Unexpected synthetic request');
  };
  const first = concurrent.autoPriceItem(item, { league, currencyRates: verifiedRates });
  const same = concurrent.autoPriceItem(item, { league, currencyRates: verifiedRates });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(searches, 1);
  finishSearch({ id: 'coalesced-query', total: rows.length, result: rows.map(row => row.id) });
  const [live, reused] = await Promise.all([first, same]);
  assert.equal(live.queryMeta.probesUsed, 1);
  assert.equal(reused.queryMeta.probesUsed, 0);
  assert.equal(reused.queryMeta.fromCache, true);
  assert.equal(searches, 1);

  const limited = tradeFixture(t);
  let actualPosts = 0;
  t.mock.method(global, 'fetch', async (url, options) => {
    assert.match(String(url), /\/search\/poe2\//);
    assert.equal(options.method, 'POST');
    actualPosts++;
    return new Response(null, { status: 429, headers: { 'Retry-After': '1' } });
  });
  await assert.rejects(limited.autoPriceItem(item, { league, currencyRates: verifiedRates }), { status: 429 });
  assert.equal(actualPosts, 1);
  assert.ok(limited.getAutoPriceRateLimit().retryAfterMs > 0);
});

function bowFixture(extra = '') {
  return parsePoe2Item([
    'Item Class: Bows', 'Rarity: Rare', 'Fixture Bow', 'Expert Dualstring Bow',
    '--------', 'Quality: +0%', 'Physical Damage: 60-120', 'Attacks per Second: 1.2', 'Sockets: S S',
    '--------', 'Item Level: 82', '--------', '100% increased Physical Damage',
    ...(extra ? ['--------', extra] : []),
  ].join('\n'));
}

test('pure normalization projects quality and confirmed empty rune sockets with verified costs without changing the actual captured item', () => {
  const item = bowFixture();
  const original = JSON.stringify(item);
  const rates = { exaltedConversionVerified: true, rates: [{ name: "Blacksmith's Whetstone", exaltedValue: 0.1 }, { name: 'Iron Rune', exaltedValue: 1.5 }] };
  const normalized = core.normalizeProspectiveItem(item, { currencyRates: rates });
  assert.equal(normalized.qualityGain, 20);
  assert.equal(normalized.runesAdded, 2);
  assert.equal(normalized.upgradeCostEx, 5);
  assert.ok(normalized.prospectiveStats.pdps > normalized.actualStats.pdps);
  assert.equal(normalized.upgrades.find((upgrade) => upgrade.kind === 'quality').estimatedQuantity, true);
  assert.equal(JSON.stringify(item), original);
  const unknown = core.normalizeProspectiveItem({ ...item, filledRuneSockets: null, runeSocketOccupancyKnown: false }, { currencyRates: rates });
  assert.equal(unknown.runesAdded, 0);
  assert.equal(core.normalizeProspectiveItem(item, { currencyRates: { ...rates, exaltedConversionVerified: false } }).upgradeCostEx, null);
  for (const flag of ['corrupted', 'mirrored']) {
    const unchanged = core.normalizeProspectiveItem({ ...item, [flag]: true }, { currencyRates: rates });
    assert.equal(unchanged.qualityGain, 0);
    assert.equal(unchanged.runesAdded, 0);
  }
});

test('pure query preserves rarity, item level, collapsed buyouts and only resolved trade stat IDs', () => {
  const item = parsePoe2Item(ringText());
  const ids = ['explicit.stat_123', 'explicit.stat_456', 'explicit.stat_789'];
  item.mods = item.mods.map((mod, index) => ({ ...mod, tradeStatId: ids[index] }));
  const payload = core.buildAutoPriceQuery(item, { category: 'accessory.ring', currencyRates: verifiedRates, resolvedStatIds: new Map() });
  assert.equal(payload.query.status.option, 'securable');
  assert.equal(payload.query.filters.trade_filters.filters.collapse.option, 'true');
  assert.equal(payload.query.filters.type_filters.filters.rarity.option, 'rare');
  assert.ok(payload.query.filters.type_filters.filters.ilvl.min > 0);
  const liveGroup = payload.query.stats.find((group) => group.type === 'and');
  assert.ok(liveGroup?.filters.length > 0);
  assert.ok(liveGroup.filters.every((filter) => ids.includes(filter.id)));
  assert.ok(liveGroup.filters.every((filter) => filter.value.min > 0));
  assert.equal(core.buildFallbackAutoPriceQuery(payload, { totalFound: 5 }), null);
  assert.equal(core.buildFallbackAutoPriceQuery(payload, { totalFound: 3 }).query.status.option, 'onlineleague');
  const zero = core.buildFallbackAutoPriceQuery(payload, { totalFound: 0 });
  assert.equal(zero.query.status.option, 'securable');
  assert.ok(zero.query.stats[0].filters[0].value.min < payload.query.stats[0].filters[0].value.min);
  const weighted = core.buildAutoPriceQuery(item, { category: 'accessory.ring', currencyRates: verifiedRates, resolvedStatIds: new Map(), weightSupported: true });
  const weight = weighted.query.stats.find((group) => group.type === 'weight');
  assert.ok(weight?.filters.length > 0 && weight.filters.every((filter) => filter.value.weight > 0));
  for (const rarity of ['Normal', 'Magic']) {
    const base = parsePoe2Item(ringText(rarity, 82));
    assert.equal(core.buildAutoPriceQuery(base, { category: 'accessory.ring' }).query.filters.type_filters.filters.rarity.option, rarity.toLowerCase());
  }
});

test('Whittling requires proven distinct modifier levels and explicit grouping; clean and forging chassis are advisory only', () => {
  const header = (side, name, tier, level, line) => [`{ ${side} Modifier "${name}" (Tier: ${tier})${level == null ? '' : ` (Required Item Level: ${level})`} }`, line];
  const raw = (fillerLevel) => [
    'Item Class: Rings', 'Rarity: Rare', 'Fixture Loop', 'Sapphire Ring', '--------', 'Item Level: 82', '--------',
    ...header('Prefix', 'Life Fixture', 1, 75, '+90 to maximum Life'),
    ...header('Prefix', 'Damage Fixture', 1, 70, 'Adds 10 to 20 Physical Damage to Attacks'),
    ...header('Suffix', 'Fire Fixture', 1, 76, '+40% to Fire Resistance'),
    ...header('Suffix', 'Lightning Fixture', 1, 80, '+40% to Lightning Resistance'),
    ...header('Suffix', 'Filler Fixture', 8, fillerLevel, '12% increased Light Radius'),
  ].join('\n');
  const confirmed = core.detectCraftingChassis(parsePoe2Item(raw(10)));
  assert.ok(confirmed.some((alert) => alert.kind === 'whittling' && alert.detail.includes('10')));
  assert.ok(confirmed.some((alert) => alert.kind === 'forgemark-bloodvial'));
  assert.ok(confirmed.some((alert) => alert.kind === 'open-slot'));
  assert.ok(!core.detectCraftingChassis(parsePoe2Item(raw(null))).some((alert) => alert.kind === 'whittling'));
  assert.ok(!core.detectCraftingChassis(parsePoe2Item(raw(70))).some((alert) => alert.kind === 'whittling'));
  const clean = parsePoe2Item('Item Class: Rings\nRarity: Normal\nSapphire Ring\n--------\nItem Level: 82');
  assert.ok(core.detectCraftingChassis(clean).some((alert) => alert.kind === 'clean-base'));
});

test('market estimate deduplicates sellers, removes outliers and flags unsupported currency without fake conversions', () => {
  const target = parsePoe2Item(ringText());
  const nowMs = 1_800_000_000_000;
  const item = parsePoe2Item(ringText());
  const listing = (id, accountName, amount, currency = 'exalted', ageMs = 2_000) => ({ id, accountName, amount, currency, indexed: new Date(nowMs - ageMs).toISOString(), isInstantBuyout: true, item });
  const rows = [
    listing('a', 'A', 10), listing('a2', 'A', 11), listing('b', 'B', 12), listing('c', 'C', 13),
    listing('d', 'D', 14), listing('e', 'E', 16), listing('f', 'F', 20, 'exalted', 4 * 24 * 60 * 60 * 1000),
    listing('outlier', 'Outlier', 99999), listing('unknown', 'Unknown', 1, 'divine'),
  ];
  const result = core.debiasAndPriceComparables(target, rows, { currencyRates: { exaltedConversionVerified: false, divineExaltedRate: 120 }, queryMeta: { probesUsed: 1 }, nowMs });
  assert.equal(result.confidence.sampleSize, 6);
  assert.ok(result.confidence.effectiveSampleSize <= 6);
  assert.ok(result.band.fairMarketEx >= 10 && result.band.fairMarketEx <= 20);
  assert.equal(result.band.fairMarketDiv, null);
  assert.match(result.confidence.reason, /conversion/i);
  assert.ok(result.comparables.length <= 5);
  assert.equal(new Set(result.comparables.map((row) => row.account)).size, result.comparables.length);
  assert.ok(result.comparables.every((row) => row.id !== 'outlier' && row.id !== 'unknown'));
});

test('fracture comparisons prove the exact origin and roll rather than awarding ordinary or different fractures', () => {
  const target = parsePoe2Item(ringText()
    .replace('+80 to maximum Life', '{ Fractured Prefix Modifier "Fixture Life" (Tier: 1) (Required Item Level: 75) }\n+80 to maximum Life')
    .replace('+40% to Fire Resistance', '{ Suffix Modifier "Fixture Fire" (Tier: 1) }\n+40% to Fire Resistance')
    .replace('+35% to Lightning Resistance', '{ Suffix Modifier "Fixture Lightning" (Tier: 2) }\n+35% to Lightning Resistance'));
  const same = parsePoe2Item(ringText().replace('+80 to maximum Life', '+80 to maximum Life (fractured)'));
  const ordinary = parsePoe2Item(ringText());
  const different = parsePoe2Item(ringText().replace('+80 to maximum Life', '+82 to maximum Life (fractured)'));
  const nowMs = 1_800_000_000_000;
  const listing = (id, item) => ({ id, accountName: id, amount: 20, currency: 'exalted', indexed: new Date(nowMs - 1000).toISOString(), isInstantBuyout: true, item });
  const result = core.debiasAndPriceComparables(target, [listing('same', same), listing('ordinary', ordinary), listing('different', different)], { currencyRates: verifiedRates, queryMeta: { probesUsed: 1 }, nowMs });
  assert.equal(result.comparables.find((row) => row.id === 'same')?.fracturedMatch, true);
  assert.ok(result.comparables.filter((row) => row.id !== 'same').every((row) => row.fracturedMatch === false));
  const noMatch = core.debiasAndPriceComparables(target, [listing('ordinary', ordinary), listing('different', different)], { currencyRates: verifiedRates, queryMeta: { probesUsed: 1 }, nowMs });
  assert.notEqual(noMatch.confidence.level, 'green');
  assert.ok(!noMatch.comparables.some((row) => row.fracturedMatch));
});

test('cached unique ceiling is advisory and requires comparison-stat evidence, never just a unique name and price', () => {
  const target = bowFixture('Corrupted');
  const nowMs = 1_800_000_000_000;
  const rows = Array.from({ length: 6 }, (_, i) => ({ id: `bow-${i}`, accountName: `seller-${i}`, amount: 80 + i, currency: 'exalted', indexed: new Date(nowMs - 1000).toISOString(), isInstantBuyout: true, item: target }));
  const priceOnly = core.debiasAndPriceComparables(target, rows, { currencyRates: verifiedRates, nowMs, uniquePrices: [{ name: 'Price Only', priceEx: 1 }] });
  assert.equal(priceOnly.uniqueCeilingWarning, undefined);
  const stronger = { ...target, rarity: 'Unique', name: 'Fixture Stronger Unique', pdps: target.pdps * 2, dps: target.dps * 2 };
  if (stronger.weapon) stronger.weapon = { ...stronger.weapon, pdps: target.pdps * 2, dps: target.dps * 2 };
  const priced = core.debiasAndPriceComparables(target, rows, { currencyRates: verifiedRates, nowMs, uniquePrices: [{ item: stronger, priceEx: 5 }] });
  assert.match(priced.uniqueCeilingWarning || '', /Fixture Stronger Unique/);
  assert.equal(priced.band.fairMarketEx, priceOnly.band.fairMarketEx);
});

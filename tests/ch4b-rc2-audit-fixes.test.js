'use strict';

const isolated = require('./helpers/isolated-env');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createLocalHubServer } = require('../hub/server');
const { Poe2TradeClient, isAllowedOfficialTradeUrl } = require('../hub/trade');
const { CurrencyRatesClient } = require('../hub/currency');
const { parsePoe2Item } = require('../hub/item-parser');
const pricer = require('../hub/rare-auto-pricer');
const { aggregate, deliriumEmotionId } = require('../hub/ggg-exchange-history');

const MOCK_LEAGUE = 'Fixture League';
const TRADE = 'https://www.pathofexile.com/api/trade2';
const NOW = 1_800_000_000_000;
const RING = 'Item Class: Rings\nRarity: Rare\nFixture Loop\nSapphire Ring\n--------\nItem Level: 82\n--------\n+80 to maximum Life\n+40% to Fire Resistance';
const BUILD = {
  characterName: 'Fixture', level: 85, className: 'Witch', mainSkillName: 'Spark',
  stats: { life: 1900, energyShield: 100, fireRes: 70, coldRes: 70, lightningRes: 70 },
  skills: [{ activeSkill: { name: 'Spark' }, enabled: true, supports: [] }],
  equipped: { Boots: { name: 'Old Boots', rarity: 'RARE', baseType: 'Trimmed Greaves', mods: [] } },
};
const source = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const reply = body => Response.json(body);
const folder = () => fs.mkdtempSync(path.join(isolated.root, 'ch4b-rc2-'));
function tradeClient() {
  const trade = new Poe2TradeClient(folder());
  trade.statsIndex = new Map();
  return trade;
}
function deferred() {
  let settle;
  return { promise: new Promise(resolve => { settle = resolve; }), set: value => settle(value) };
}
async function hubFixture(t, fake, hubOptions = {}) {
  const transport = globalThis.fetch;
  const unexpected = [];
  const outbound = async (url, options) => {
    const result = await fake?.(String(url), options || {});
    if (result) return result;
    unexpected.push(String(url));
    throw new Error('Unmocked fixture request');
  };
  t.mock.method(globalThis, 'fetch', outbound);
  const { server } = createLocalHubServer({ watchAnswers: false, dataDir: folder(),
    localAuthToken: 'synthetic-local-token', isLegalAccepted: () => true, fetchImpl: outbound, ...hubOptions });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const call = async (route, body, method = body === undefined ? 'GET' : 'POST') => {
    const response = await transport('http://127.0.0.1:' + server.address().port + route, {
      method, headers: { 'content-type': 'application/json', 'x-poe2-local-token': 'synthetic-local-token' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  };
  return { call, unexpected };
}
const draftListing = (id, item = {}, amount = 20) => ({
  id, item: { frameType: 2, rarity: 'Rare', itemClass: 'Rings', name: 'Fixture Ring',
    typeLine: 'Sapphire Ring', identified: true, ilvl: 82,
    explicitMods: ['+80 to maximum Life', '+40% to Fire Resistance'], ...item },
  listing: { indexed: new Date(NOW).toISOString(), price: { type: '~b/o', amount, currency: 'exalted' },
    account: { name: 'fixture-' + id } },
});
const verified = { rates: [], exaltedConversionVerified: true, divineExaltedRate: 100 };

test('browser-only Trade dominates request false and leaves item, leagues, price, agent and Shopper routes network-free', async t => {
  const { call, unexpected } = await hubFixture(t, url => {
    if (new URL(url).hostname !== 'openrouter.ai') return null;
    return reply({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
      summary: 'Fixture', recommendedOption: 'A',
      shoppingOptions: { A: { title: 'Ring', items: [{ slot: 'Ring 1', kind: 'Rare Blueprint',
        title: 'Sapphire Ring', baseType: 'Sapphire Ring', tradeCategory: 'accessory.ring' }] } },
    }) } }] });
  });
  assert.equal((await call('/api/settings', { aiMode: 'api', aiProvider: 'openrouter',
    apiKey: 'synthetic-provider', goalTriageMode: 'api', poe2League: MOCK_LEAGUE, tradeBrowserOnlyMode: true })).status, 200);
  const item = parsePoe2Item(RING);
  const parsed = await call('/api/item/parse', { itemText: RING });
  assert.equal(parsed.body.browserOnly, true);
  assert.equal(parsed.body.item.baseType, item.baseType);
  const leagues = await call('/api/trade/leagues');
  assert.equal(leagues.body.browserOnly, true);
  assert.ok(leagues.body.leagues.some(row => row.id === MOCK_LEAGUE));
  for (const route of ['/api/trade/search', '/api/agent/trade/search', '/api/trade/auto-price',
    '/api/trade/auto-price/wider', '/api/trade/auto-price/anoint']) {
    const out = await call(route, { item, itemText: RING, league: MOCK_LEAGUE, options: { tradeBrowserOnlyMode: false } });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    const result = out.body.autoPrice || out.body.anointCheck || out.body;
    assert.equal(result.browserOnly, true, route);
    assert.ok(isAllowedOfficialTradeUrl(result.tradeUrl ?? result.queryMeta?.tradeUrl), route + ': missing official Trade link');
  }
  const more = await call('/api/trade/fetch-more', { queryId: 'fixture', ids: ['listing000'] });
  assert.equal(more.body.browserOnly, true);
  assert.deepEqual(more.body.listings, []);
  const shopper = await call('/api/build/advise', { budget: '40 ex', build: BUILD, league: MOCK_LEAGUE });
  assert.equal(shopper.status, 200, JSON.stringify(shopper.body));
  const card = shopper.body.plan.shoppingOptions.A.items[0];
  assert.equal(card.tradeSearchStatus, 'link_only');
  assert.ok(isAllowedOfficialTradeUrl(card.tradeUrl));
  assert.deepEqual(card.liveListings, []);
  assert.deepEqual(unexpected, []);
});

test('a queued Trade call rechecks a concurrent 429 cooldown after token wait', async t => {
  const trade = tradeClient();
  const waiting = deferred();
  const release = deferred();
  t.mock.method(Date, 'now', () => NOW);
  t.mock.method(trade, '_consumeBurstToken', async (kind) => {
    if (kind === 'fetch') { waiting.set(); await release.promise; }
  });
  const dispatched = t.mock.method(globalThis, 'fetch', async url => {
    assert.match(url, /search/);
    return new Response(null, { status: 429, headers: { 'retry-after': '5' } });
  });
  const queued = trade._fetchJson(TRADE + '/fetch/listing001');
  try {
    await waiting.promise;
    await assert.rejects(trade._fetchJson(TRADE + '/search/poe2/Fixture'), err => err.status === 429);
  } finally {
    release.set();
  }
  await assert.rejects(queued, err => err.status === 429 && err.retryAfterMs === 5000);
  assert.equal(dispatched.mock.callCount(), 1);
});

test('published policy 6:60 at count 3 admits only one unfinished search at 2/3 headroom', async t => {
  const trade = tradeClient();
  let now = NOW;
  t.mock.method(Date, 'now', () => now);
  const headers = new Headers({ 'X-Rate-Limit-Policy': 'trade-search-request-limit',
    'X-Rate-Limit-IP': '6:60:60', 'X-Rate-Limit-IP-State': '3:60:0' });
  trade._updateRateLimitsFromHeaders(headers, 'search');
  now += 15_000; // Advance past the accepted policy pacing wait, within its 60-second window.
  const started = deferred();
  const release = deferred();
  const dispatched = t.mock.method(globalThis, 'fetch', async () => { started.set(); return release.promise; });
  const first = trade._fetchJson(TRADE + '/search/poe2/Fixture');
  try {
    await started.promise;
    await assert.rejects(trade._fetchJson(TRADE + '/search/poe2/Fixture'), err => err.status === 429);
    assert.equal(dispatched.mock.callCount(), 1);
  } finally {
    release.set(reply({ result: [] }));
    await first;
  }
  assert.equal(trade.inFlightByKind.size, 0);
  await assert.rejects(trade._fetchJson(TRADE + '/search/poe2/Fixture'), err => err.status === 429);
});

test('Shopper makes one exact search and fetches ten IDs; the unfit page waits for explicit continuation', async () => {
  const trade = tradeClient();
  const ids = Array.from({ length: 12 }, (_, i) => 'listing' + String(i).padStart(3, '0'));
  const calls = [];
  trade._fetchJson = async url => {
    calls.push(url);
    if (url.includes('/search/')) return { id: 'fixture12', total: 12, result: ids };
    const selected = url.split('/fetch/')[1].split('?')[0].split(',');
    assert.ok(selected.length <= 10);
    return { result: selected.map(id => draftListing(id, {}, ids.indexOf(id) < 10 ? 100 : 10)) };
  };
  const page = await trade.searchUpgradeListing({ league: MOCK_LEAGUE, category: 'accessory.ring', maxPrice: 25 });
  assert.deepEqual([page.listings.length, calls.length], [0, 2]);
  assert.deepEqual(page.extraListingIds, ids.slice(10));
  assert.ok(page.continuationToken);
  const next = await trade.fetchMoreUpgradeListings({ ...page, ids: page.extraListingIds });
  assert.deepEqual(next.listings.map(row => row.id), ids.slice(10));
  assert.equal(calls.filter(url => url.includes('/search/')).length, 1);
  assert.equal(calls.length, 3);
});

test('a rejected old fracture cannot cap freshly verified prices', () => {
  const make = (stat, explicit) => {
    const item = parsePoe2Item(RING);
    item.fractured = true;
    const mod = item.mods[explicit];
    mod.fractured = true;
    mod.tradeStatId = stat;
    item.fracturedMods = [mod.text];
    return item;
  };
  const target = make('explicit.stat_1', 0);
  const wrong = make('explicit.stat_2', 1);
  const rows = Array.from({ length: 7 }, (_, index) => ({
    id: 'qualified' + index, accountName: 'side' + index, isInstantBuyout: true, amount: 100 + index,
    currency: 'exalted', item: target, indexed: new Date(NOW - 3600_000).toISOString(),
  }));
  const quote = listings => pricer.debiasAndPriceComparables(target, listings, { currencyRates: verified, nowMs: NOW,
    queryMeta: { totalFound: 80, windowIds: rows.map(row => row.id) } });
  const baseline = quote(rows);
  assert.ok(baseline.band.fairMarketEx >= 100);
  const out = quote([...rows, { ...rows[0], id: 'rejected-old', accountName: 'old-fixture', amount: 5,
    item: wrong, indexed: new Date(NOW - 96 * 3600_000).toISOString() }]);
  assert.equal(out.band.fairMarketEx, baseline.band.fairMarketEx);
  assert.ok(!out.comparables.some(row => row.id === 'rejected-old'));
});

test('the bundled 13 emotions merge canonical and historical aliases before recipe pricing', async () => {
  const data = require('../hub/pricer-data/anoint-recipes.json');
  const entries = Object.values(data.notables);
  const names = [...new Set(entries.flatMap(entry => entry.recipe))];
  assert.equal(entries.length, 954);
  assert.equal(names.length, 13);
  const markets = names.flatMap(name => {
    const canonical = deliriumEmotionId(name);
    assert.ok(canonical, name);
    const distilled = canonical.replace(/^(?:(?:diluted|potent|concentrated)-)?liquid-/, 'distilled-');
    return [{ league: MOCK_LEAGUE, volume_traded: { [canonical]: 1, exalted: 2 } },
      { league: MOCK_LEAGUE, volume_traded: { [distilled]: 3, exalted: 10 } }];
  });
  const snapshot = aggregate(markets, MOCK_LEAGUE);
  const emotions = snapshot.rates.filter(rate => rate.category === 'Delirium');
  assert.equal(emotions.length, 13);
  assert.ok(emotions.every(row => row.exaltedValue === 3));
  const currency = new CurrencyRatesClient(folder(), { now: () => NOW, fetchImpl: async url => {
    assert.match(String(url), /^https:\/\/web\.poecdn\.com\/api\/currency-exchange\/poe2\/\d+$/);
    return reply({ markets });
  } });
  const rates = await currency.getCategory(MOCK_LEAGUE, 'Delirium', { requireConversionEvidence: true });
  assert.equal(rates.rates.length, 13);
  assert.equal(rates.exaltedConversionVerified, true);
  for (const entry of entries) {
    const detail = pricer.resolveAnointRecipeCost(entry.name, rates);
    assert.equal(detail?.costEx, 3 * entry.recipe.length, entry.name);
  }
  const missing = emotions[0];
  const affected = entries.find(entry => entry.recipe.some(name => deliriumEmotionId(name) === missing.id));
  assert.equal(pricer.resolveAnointRecipeCost(affected.name, { ...rates, rates: emotions.filter(row => row !== missing) }).costEx, null);
});

test('twice-corrupted reconstruction and wider fractured pool keep all other state checks', () => {
  const trade = tradeClient();
  const twice = parsePoe2Item(RING + '\n--------\nTwice Corrupted');
  const plain = parsePoe2Item(RING);
  const options = { league: MOCK_LEAGUE, payload: { query: { type: 'Sapphire Ring' } } };
  const row = draftListing('twice0000', { twiceCorrupted: true });
  assert.equal(trade._mapAutoPriceComparable(row, twice, options)?.item.twiceCorrupted, true);
  assert.equal(trade._mapAutoPriceComparable(row, plain, options), null);
  const fractured = draftListing('wider0000', { fractured: true, fracturedMods: ['+80 to maximum Life'] });
  assert.equal(trade._mapAutoPriceComparable(fractured, plain, options), null);
  assert.equal(trade._mapAutoPriceComparable(fractured, plain, { ...options, allowFracturedPool: true })?.item.fractured, true);
  assert.equal(trade._mapAutoPriceComparable({ ...fractured, item: { ...fractured.item, corrupted: true } },
    plain, { ...options, allowFracturedPool: true }), null);
});

test('foil price cache differs, and conflicting thin market bounds keep only the upper bound', () => {
  const item = parsePoe2Item(RING);
  assert.notEqual(pricer.autoPriceSignature({ ...item, isFoil: false }, MOCK_LEAGUE),
    pricer.autoPriceSignature({ ...item, isFoil: true }, MOCK_LEAGUE));
  const weak = parsePoe2Item(RING.replace('+80', '+12').replace('+40%', '+5%'));
  const strong = parsePoe2Item(RING.replace('+80', '+115').replace('+40%', '+46%'));
  const comparable = (id, value, cmp) => ({ id, item: cmp, amount: value, isInstantBuyout: true, currency: 'exalted',
    indexed: new Date(NOW).toISOString(), accountName: id });
  const out = pricer.debiasAndPriceComparables(item,
    [comparable('weak', 100, weak), comparable('strong', 10, strong)], { currencyRates: verified, nowMs: NOW });
  assert.equal(out.bounds.atLeastEx, null);
  assert.equal(out.bounds.atMostEx, 10);
});

test('configured Unique fixture preserves numeric measured stats and item for ceiling calculations', async () => {
  const item = parsePoe2Item(RING);
  const currency = new CurrencyRatesClient(folder(), { fetchImpl: () => { throw new Error('not allowed'); },
    configuredPriceFeed: async () => ({ pricePrimaryCurrency: 'exalted', exaltedConversionVerified: true,
      rates: [{ name: 'Fixture Unique', baseType: 'Sapphire Ring', primaryValue: 30, listingCount: 25,
        stats: { life: 80 }, item: { ...item, accountName: 'private fixture value' } }] }) });
  await currency.getCategory(MOCK_LEAGUE, 'UniqueAccessories');
  const index = currency.getUniqueCeilingIndex(MOCK_LEAGUE);
  const entry = Array.isArray(index) ? index[0] : Array.from(index.values())[0];
  assert.deepEqual(entry.stats, { life: 80 });
  assert.equal(entry.item.baseType, item.baseType);
  assert.equal(entry.item.accountName, undefined);
});

test('cultivated preview mutation remains visible without marking the item sanctified', () => {
  const { buildListingPreviewItem } = require('../hub/preview-highlight');
  const preview = buildListingPreviewItem(draftListing('preview00', { mutatedMods: ['+30 to maximum Mana'] }).item);
  assert.equal(preview.cultivated, true);
  assert.equal(preview.sanctified, false);
  assert.ok(preview.explicitMods.some(mod => mod.text.includes('maximum Mana')));
});

test('unconfigured Council leaves solo BYOK provider in charge; selected local Coach continues only at the same saved loopback', async t => {
  const seen = [];
  const { call, unexpected } = await hubFixture(t, (url, options) => {
    const hostname = new URL(url).hostname;
    if (!['api.anthropic.com', '127.0.0.1'].includes(hostname)) return null;
    seen.push({ url, headers: new Headers(options.headers || {}), redirect: options.redirect });
    if (hostname === 'api.anthropic.com') return reply({ stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify({ answer: 'Complete original advice.', simRequests: [] }) }] });
    return reply({ usage: { prompt_tokens: 10, completion_tokens: 10 }, choices: [{ message: { content: seen.length === 2 ? 'A full sentence. An incomplete'
      : 'A completed follow-up sentence.' }, finish_reason: seen.length === 2 ? 'length' : 'stop' }] });
  });
  assert.equal((await call('/api/settings', { aiMode: 'api', aiProvider: 'anthropic',
    apiKeys: { anthropic: 'synthetic-provider' }, ollamaBaseUrl: 'http://127.0.0.1:17777/v1' })).status, 200);
  const first = await call('/api/build/chat', { build: BUILD, question: 'Improve defenses?', useCouncil: false });
  assert.equal(first.body.ok, true, JSON.stringify(first.body));
  assert.match(seen[0].url, /^https:\/\/api\.anthropic\.com\//);
  const local = await call('/api/build/chat', { build: BUILD, question: 'Improve life?', useCouncil: false,
    councilArbiterSlotIndex: 0, councilSlotCount: 2, allowLengthContinuation: true, councilSlots: [
      { provider: 'ollama', model: 'fixture-local', effort: 'medium' }, { provider: 'anthropic', model: '' },
    ] });
  assert.equal(local.body.ok, true, JSON.stringify(local.body));
  assert.equal(seen.length, 3);
  for (const request of seen.slice(1)) {
    assert.match(request.url, /^http:\/\/127\.0\.0\.1:17777\/v1\//);
    assert.doesNotMatch(request.headers.get('authorization') || '', /synthetic-provider/);
    assert.equal(request.redirect, 'error');
  }
  assert.deepEqual(unexpected, []);
  assert.match(source('overlay/renderer/build-advisor.js'), /modelCouncil\?\.configured === true \|\| arbSelectEl\.dataset\?\.inlineEdited === '1'/);
});

test('default sale log permits an unsold outcome beyond 72 hours', async t => {
  let clock = NOW;
  t.mock.method(Date, 'now', () => clock);
  const { call, unexpected } = await hubFixture(t);
  const saved = await call('/api/price/sale-log', { likelyPriceEx: 30, listedPriceEx: 30, baseType: 'Fixture' });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.ok(Date.parse(saved.body.entry.expiresAt) - clock >= 96 * 3600_000);
  clock += 73 * 3600_000;
  const graded = await call('/api/price/sale-log/' + saved.body.entry.id, { status: 'unsold' }, 'PATCH');
  assert.equal(graded.body.entry?.verdict, 'too_high');
  assert.deepEqual(unexpected, []);
});

test('normal pricing requests configured Soul Core quotes and forwards them with verified prices', async t => {
  const categories = [];
  const soulCore = { id: 'fixture-core', name: 'Fixture Soul Core', exaltedValue: 14 };
  const currencyClient = {
    configuredPriceFeed: async () => null,
    getCategory: async (_league, category) => {
      categories.push(category);
      return { ...verified, rates: category === 'SoulCores' ? [soulCore] : [] };
    },
    getUniqueCeilingIndex: () => [],
  };
  let priced;
  const tradeClient = { autoPriceItem: async (_item, options) => {
    priced = options.currencyRates;
    return { available: false };
  }, getAutoPriceRateLimit: () => ({}) };
  const { call, unexpected } = await hubFixture(t, null, { currencyClient, tradeClient });
  const out = await call('/api/trade/auto-price', { item: parsePoe2Item(RING), league: MOCK_LEAGUE });
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.ok(categories.includes('SoulCores'));
  assert.ok(priced.rates.includes(soulCore));
  assert.deepEqual(unexpected, []);
});

test('Shopper badge and grouping use the factual comparison and ignore historical score values', () => {
  const code = source('overlay/renderer/build-advisor.js');
  const start = code.indexOf('    function renderPriceFixRiskBadge');
  const end = code.indexOf('\n    function ', code.indexOf('return { filtered, primaryEntries, moreEntries };', start));
  assert.ok(start >= 0 && end > start);
  const context = { esc: String };
  require('node:vm').runInNewContext(code.slice(start, end) +
    '\nthis.badge = renderPriceFixRiskBadge; this.partition = partitionItemListings;', context);
  const old = { isInstantBuyout: false, priceFixRisk: { score: 98 } };
  const factual = { isInstantBuyout: false, priceFixRisk: { belowInstantBuyout: true } };
  assert.equal(context.badge(old), '');
  assert.match(context.badge(factual), /Below 40% of Instant Buyout/);
  const { primaryEntries } = context.partition([old, factual]);
  assert.deepEqual(Array.from(primaryEntries, row => row.collapsedPriceFix), [false, true]);
});

test('RC3 sliding-window 2/3 headroom holds across window boundaries and blocked requests consume zero burst tokens', async (t) => {
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const client = new Poe2TradeClient(folder());
  let hits = 0;
  let releasePending;
  const pendingGate = new Promise((r) => { releasePending = r; });
  t.mock.method(globalThis, 'fetch', async () => {
    hits += 1;
    if (hits >= 4) await pendingGate;
    return Response.json({ id: 'q' + hits, total: 0, result: [] }, {
      status: 200,
      headers: {
        'x-rate-limit-policy': 'trade-search-request-limit',
        'x-rate-limit-rules': 'Ip',
        'x-rate-limit-ip': '6:60:60',
        'x-rate-limit-ip-state': `${Math.min(hits, 3)}:60:0`,
      },
    });
  });
  const url = `${TRADE}/search/poe2/Standard`;
  await client._fetchJson(url, { method: 'POST', body: '{}' });
  now += 30_000;
  await client._fetchJson(url, { method: 'POST', body: '{}' });
  now += 12_000;
  await client._fetchJson(url, { method: 'POST', body: '{}' });
  // Advance past the first window's 60s mark; requests at +30s and +42s are STILL inside the trailing 60s window!
  now += 18_001;
  const tokensBefore = client.getBurstState().tokens;
  const burst = [1, 2, 3, 4].map(() => client._fetchJson(url, { method: 'POST', body: '{}' }).then(() => 'ok', (e) => e.status || e.message));
  await new Promise((r) => setImmediate(r));
  releasePending();
  const settled = await Promise.all(burst);
  assert.equal(settled.filter((v) => v === 'ok').length, 2, 'at most 2 more fit inside trailing 60s effectiveMax=4');
  assert.equal(settled.filter((v) => v === 429).length, 2);
  assert.equal(hits, 5);
  assert.equal(client.getBurstState().tokens, tokensBefore - 2, 'locally blocked requests never burn burst tokens');
});

test('RC3 wrong-fracture listings never determine thin-market At least / At most bounds', () => {
  const target = parsePoe2Item([
    'Item Class: Rings', 'Rarity: Rare', 'Fixture Ring', 'Sapphire Ring', '--------',
    'Item Level: 82', '--------', '+80 to maximum Life (fractured)', '+35% to Fire Resistance',
  ].join('\n'));
  const wrongFracture = parsePoe2Item([
    'Item Class: Rings', 'Rarity: Rare', 'Wrong Frac', 'Sapphire Ring', '--------',
    'Item Level: 82', '--------', '+40% to Fire Resistance (fractured)', '+75 to maximum Life',
  ].join('\n'));
  const now = Date.now();
  const out = pricer.debiasAndPriceComparables(target, [{
    id: 'wrong-1', account: 'seller1', amount: 5, currency: 'exalted', isInstantBuyout: true,
    indexed: new Date(now - 96 * 3600_000).toISOString(), item: wrongFracture,
  }], { currencyRates: { exaltedConversionVerified: true, divineExaltedRate: 100 }, nowMs: now });
  assert.equal(out.available, false);
  assert.equal(out.bounds?.atLeastEx ?? null, null);
  assert.equal(out.bounds?.atMostEx ?? null, null);
});

test('RC3 Solo Coach Ollama accepts scheme-less loopback URLs while still rejecting non-loopback LAN hosts', async (t) => {
  let hitUrl = '';
  const dataDir = folder();
  const { call } = await hubFixture(t, async (url) => {
    hitUrl = String(url);
    return reply({ message: { content: 'Loopback OK' }, choices: [{ message: { content: 'Loopback OK' } }] });
  }, { dataDir });
  assert.equal((await call('/api/settings', {
    aiMode: 'api',
    ollamaBaseUrl: '127.0.0.1:11434',
    modelCouncil: {
      configured: true, slotCount: 1, arbiterSlotIndex: 0,
      slots: [{ provider: 'ollama', model: 'qwen3:8b', effort: 'medium' }],
    },
  })).status, 200);
  // Write scheme-less loopback directly to saved config file to mimic legacy saved settings
  const cfgName = fs.readdirSync(dataDir).find((f) => f.endsWith('.json'));
  assert.ok(cfgName, 'saved config json exists');
  const cfgPath = path.join(dataDir, cfgName);
  const saved = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  saved.ollamaBaseUrl = '127.0.0.1:11434';
  fs.writeFileSync(cfgPath, JSON.stringify(saved));
  const okRes = await call('/api/build/chat', { question: 'Quick check', build: BUILD });
  assert.equal(okRes.status, 200, JSON.stringify(okRes.body));
  assert.match(hitUrl, /^http:\/\/127\.0\.0\.1:11434\//);

  saved.ollamaBaseUrl = 'http://192.168.1.50:11434/v1';
  fs.writeFileSync(cfgPath, JSON.stringify(saved));
  const lanRes = await call('/api/build/chat', { question: 'Quick check', build: BUILD });
  assert.equal(lanRes.status, 400);
});

test('RC3 Shopper caps automatic live card enrichment per plan and preserves Price Check burst reserve', async (t) => {
  const calls = [];
  const tradeClientStub = {
    statsIndex: new Map(),
    getBurstState: () => ({ tokens: 22, capacity: 22, refillPerMin: 2 }),
    searchUpgradeListing: async ({ uniqueName }) => {
      calls.push(uniqueName);
      return { queryId: 'q_' + calls.length, total: 1, listings: [{ id: 'l_' + calls.length, amount: 5, currency: 'exalted', isInstantBuyout: true }], extraListingIds: [], tradeUrl: 'https://www.pathofexile.com/trade2/search/poe2/Standard/q_' + calls.length };
    },
  };
  const slots = ['Helmet', 'Body Armour', 'Gloves'];
  const makeItems = (prefix) => slots.map((slot, i) => ({
    slot, kind: 'Unique', uniqueName: `${prefix}_${i}`, title: `${prefix}_${i}`, estimatedCost: '5 ex',
  }));
  const fakePlan = {
    summary: 'Multi-option plan',
    recommendedOption: 'B',
    shoppingOptions: {
      A: { title: 'Opt A', totalEstimatedCost: '15 ex', items: makeItems('ItemA') },
      B: { title: 'Opt B', totalEstimatedCost: '15 ex', items: makeItems('ItemB') },
      C: { title: 'Opt C', totalEstimatedCost: '15 ex', items: makeItems('ItemC') },
    },
  };
  const { call } = await hubFixture(t, async () => reply({
    choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(fakePlan) } }],
  }), { tradeClient: tradeClientStub });
  assert.equal((await call('/api/settings', { aiMode: 'api', aiProvider: 'openrouter', apiKey: 'fixture-key', poe2League: MOCK_LEAGUE })).status, 200);
  const res = await call('/api/build/advise', {
    build: BUILD,
    budget: '50 ex',
    league: MOCK_LEAGUE,
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(calls.length, 6, 'capped at MAX_SHOPPER_LIVE_CARDS=6 across options');
  assert.deepEqual(calls.slice(0, 3), ['ItemB_0', 'ItemB_1', 'ItemB_2'], 'recommended option enriched first');
  const overflow = res.body.plan.shoppingOptions.C.items;
  assert.ok(overflow.every((it) => it.tradeSearchStatus === 'link_only' && typeof it.tradeUrl === 'string' && it.tradeUrl.includes('pathofexile.com/trade2')));
});

test('RC4 shared-IP external hits are preserved across published window boundaries (never exceed 2/3 cap)', async (t) => {
  let now = 2_000_000;
  t.mock.method(Date, 'now', () => now);
  const client = new Poe2TradeClient(folder());
  let hits = 0;
  let releasePending;
  const gate = new Promise((r) => { releasePending = r; });
  t.mock.method(globalThis, 'fetch', async () => {
    hits += 1;
    // Hit 1 at 0s -> server reports 1; Hit 2 at 30s -> another client on the shared IP hit at 29s so server reports 3!
    const reportedCount = hits === 1 ? 1 : 3;
    if (hits >= 3) await gate;
    return Response.json({ id: 's' + hits, total: 0, result: [] }, {
      status: 200,
      headers: {
        'x-rate-limit-policy': 'trade-search-request-limit',
        'x-rate-limit-rules': 'Ip',
        'x-rate-limit-ip': '6:60:60',
        'x-rate-limit-ip-state': `${reportedCount}:60:0`,
      },
    });
  });
  const url = `${TRADE}/search/poe2/Standard`;
  await client._fetchJson(url, { method: 'POST', body: '{}' });
  now += 30_000;
  await client._fetchJson(url, { method: 'POST', body: '{}' });
  // Advance past the 0s window boundary: our 30s hit AND the external 29s hit (observed at 30s) are still inside 60s -> 2 used!
  now += 30_001;
  const burst = [1, 2, 3].map(() => client._fetchJson(url, { method: 'POST', body: '{}' }).then(() => 'ok', (e) => e.status || e.message));
  await new Promise((r) => setImmediate(r));
  releasePending();
  const settled = await Promise.all(burst);
  assert.equal(settled.filter((v) => v === 'ok').length, 2, 'at most 2 fit alongside our 30s hit + 1 external shared-IP hit (total 4 <= effectiveMax 4)');
  assert.equal(settled.filter((v) => v === 429).length, 1);
  assert.equal(hits, 4);
});

test('RC4 429 on /data/stats catalog backs off cleanly and never triggers an automatic retry during Price Check', async (t) => {
  let now = 3_000_000;
  t.mock.method(Date, 'now', () => now);
  let statsHits = 0;
  const { call } = await hubFixture(t, async (url) => {
    if (url.endsWith('/data/stats')) {
      statsHits += 1;
      return new Response('', { status: 429, headers: { 'Retry-After': '1' } });
    }
    if (url.endsWith('/data/items')) return reply({ result: [] });
    return null;
  });
  const first = await call('/api/item/parse', { itemText: RING, league: MOCK_LEAGUE });
  assert.equal(first.status, 200);
  assert.ok(!first.body.tradeDataPending, '429 catalog failure must not trigger renderer auto-refresh retry');
  assert.equal(statsHits, 1);
  // Even after the 1s Retry-After passes, a follow-up parse within the 15s catalog backoff does not re-hit /data/stats
  now += 2_000;
  const second = await call('/api/item/parse', { itemText: RING, league: MOCK_LEAGUE });
  assert.equal(second.status, 200);
  assert.equal(statsHits, 1, 'zero automatic retry of 429-rejected /data/stats');
});

test('RC4 wrong-fracture listings on a different base never determine thin-market At least / At most bounds', () => {
  const target = parsePoe2Item([
    'Item Class: Rings', 'Rarity: Rare', 'Fixture Ring', 'Sapphire Ring', '--------',
    'Item Level: 82', '--------', '+80 to maximum Life (fractured)', '+35% to Fire Resistance',
  ].join('\n'));
  const wrongOtherBase = parsePoe2Item([
    'Item Class: Rings', 'Rarity: Rare', 'Wrong Base Frac', 'Ruby Ring', '--------',
    'Item Level: 82', '--------', '+40 to maximum Mana (fractured)', '+75 to maximum Life',
  ].join('\n'));
  const now = Date.now();
  const out = pricer.debiasAndPriceComparables(target, [{
    id: 'wrong-other-base', account: 'seller1', amount: 5, currency: 'exalted', isInstantBuyout: true,
    indexed: new Date(now - 96 * 3600_000).toISOString(), item: wrongOtherBase,
  }], { currencyRates: { exaltedConversionVerified: true, divineExaltedRate: 100 }, nowMs: now });
  assert.equal(out.available, false);
  assert.equal(out.bounds?.atLeastEx ?? null, null);
  assert.equal(out.bounds?.atMostEx ?? null, null);
});

test('RC5 rotating shared-IP external hits cannot exceed 2/3 published headroom across window rollover', async (t) => {
  let now = 4_000_000;
  t.mock.method(Date, 'now', () => now);
  const client = new Poe2TradeClient(folder());
  let hits = 0;
  let releasePending;
  const gate = new Promise((r) => { releasePending = r; });
  t.mock.method(globalThis, 'fetch', async () => {
    hits += 1;
    // Hit 1 at 0s -> external at -40s so server reports 2; Hit 2 at 30s -> -40s expired & new external at 29s so server reports 3!
    const reportedCount = hits === 1 ? 2 : 3;
    if (hits >= 3) await gate;
    return Response.json({ id: 'r' + hits, total: 0, result: [] }, {
      status: 200,
      headers: {
        'x-rate-limit-policy': 'trade-search-request-limit',
        'x-rate-limit-rules': 'Ip',
        'x-rate-limit-ip': '6:60:60',
        'x-rate-limit-ip-state': `${reportedCount}:60:0`,
      },
    });
  });
  const url = `${TRADE}/search/poe2/Standard`;
  await client._fetchJson(url, { method: 'POST', body: '{}' });
  now += 30_000;
  await client._fetchJson(url, { method: 'POST', body: '{}' });
  now += 30_001;
  const burst = [1, 2, 3].map(() => client._fetchJson(url, { method: 'POST', body: '{}' }).then(() => 'ok', (e) => e.status || e.message));
  await new Promise((r) => setImmediate(r));
  releasePending();
  const settled = await Promise.all(burst);
  assert.equal(settled.filter((v) => v === 'ok').length, 2, 'rotating external hit at 29s is conserved -> at most 2 fit at 60.001s');
  assert.equal(settled.filter((v) => v === 429).length, 1);
  assert.equal(hits, 4);
});

test('RC5 GGG Currency Exchange History respects HTTP 429 Retry-After with zero immediate retries', async () => {
  const { createExchangeHistory } = require('../hub/ggg-exchange-history');
  let now = 1_800_000_000_000;
  let fetches = 0;
  const exchange = createExchangeHistory({
    now: () => now,
    fetchImpl: async () => {
      fetches += 1;
      return new Response('', { status: 429, headers: { 'Retry-After': '60' } });
    },
  });
  await assert.rejects(() => exchange('Standard'), (err) => err.status === 429);
  assert.equal(fetches, 1);
  now += 50;
  await assert.rejects(() => exchange('Standard'), (err) => err.status === 429);
  assert.equal(fetches, 1, '429 Retry-After blocks follow-up refresh with zero HTTP retries');
  now += 59_000;
  await assert.rejects(() => exchange('Standard'), (err) => err.status === 429);
  assert.equal(fetches, 1, 'still blocked until full 60s Retry-After expires');
});

test('RC6 out-of-order concurrent Trade responses never erase shared-IP external hits (8:60:60 and 9:60:60)', async (t) => {
  let now = 5_000_000;
  let onFetch;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', (...args) => onFetch(...args));
  for (const [limit, effectiveMax] of [[8, 5], [9, 6]]) {
    now = 5_000_000 + limit * 100_000;
    const client = new Poe2TradeClient(folder());
    const firstConcurrent = deferred();
    const secondConcurrent = deferred();
    const burstGate = deferred();
    let hits = 0;
    onFetch = async () => {
      const id = ++hits;
      const makeResp = (curHits) => Response.json({ id: 'ooo' + id, total: 0, result: [] }, {
        status: 200,
        headers: {
          'x-rate-limit-policy': 'trade-search-request-limit',
          'x-rate-limit-rules': 'Ip',
          'x-rate-limit-ip': `${limit}:60:60`,
          'x-rate-limit-ip-state': `${curHits}:60:0`,
        },
      });
      if (id === 1) return makeResp(1);
      if (id === 2) { await firstConcurrent.promise; return makeResp(3); } // Late older reply
      if (id === 3) { await secondConcurrent.promise; return makeResp(4); } // Earlier newer reply with external hit
      await burstGate.promise;
      return makeResp(effectiveMax);
    };
    const url = `${TRADE}/search/poe2/Standard`;
    await client._fetchJson(url, { method: 'POST', body: '{}' });
    now += 30_000;
    const p2 = client._fetchJson(url, { method: 'POST', body: '{}' });
    const p3 = client._fetchJson(url, { method: 'POST', body: '{}' });
    await new Promise((r) => setImmediate(r));
    // Deliver curHits=4 BEFORE late curHits=3
    secondConcurrent.set();
    await p3;
    firstConcurrent.set();
    await p2;
    now += 30_001;
    // At 60.001s: our 2 hits at 30s + 1 external hit at 29s = 3 hits live; at most (effectiveMax - 3) more fit.
    const burst = Array.from({ length: effectiveMax - 1 }, () =>
      client._fetchJson(url, { method: 'POST', body: '{}' }).then(() => 'ok', (e) => e.status || e.message));
    await new Promise((r) => setImmediate(r));
    burstGate.set();
    const settled = await Promise.all(burst);
    const okCount = settled.filter((v) => v === 'ok').length;
    assert.ok(okCount >= 1 && okCount <= effectiveMax - 3, `${limit}:60:60 keeps total <= ${effectiveMax} (got ok=${okCount})`);
    assert.ok(settled.filter((v) => v === 429).length >= 2);
  }
});

test('RC7 shared-IP Trade headroom holds when a concurrent response stays pending across rollover', async (t) => {
  let now = 7_000_000;
  t.mock.method(Date, 'now', () => now);
  const client = new Poe2TradeClient(folder());
  const heldSecond = deferred();
  const burstGate = deferred();
  let hits = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    const id = ++hits;
    const makeResp = (curHits) => Response.json({ id: 'pend' + id, total: 0, result: [] }, {
      status: 200,
      headers: {
        'x-rate-limit-policy': 'trade-search-request-limit',
        'x-rate-limit-rules': 'Ip',
        'x-rate-limit-ip': '8:60:60',
        'x-rate-limit-ip-state': `${curHits}:60:0`,
      },
    });
    if (id === 1) return makeResp(1);
    if (id === 2) return makeResp(3); // 0s local + 59s external + this request (concurrent #3 not yet counted by server)
    if (id === 3) { await heldSecond.promise; return makeResp(4); }
    await burstGate.promise;
    return makeResp(5);
  });
  const url = `${TRADE}/search/poe2/Standard`;
  await client._fetchJson(url, { method: 'POST', body: '{}' });
  now += 59_800;
  const p2 = client._fetchJson(url, { method: 'POST', body: '{}' });
  const p3 = client._fetchJson(url, { method: 'POST', body: '{}' });
  await p2; // First concurrent reply returns curHits=3 while p3 remains pending across rollover
  now += 210; // 60.01s -> 0s window expired; 59s external + p2 + p3 = 3 trailing hits live
  const burst = [1, 2, 3, 4].map(() =>
    client._fetchJson(url, { method: 'POST', body: '{}' }).then(() => 'ok', (e) => e.status || e.message));
  await new Promise((r) => setImmediate(r));
  burstGate.set();
  heldSecond.set();
  const settled = await Promise.all(burst);
  await p3;
  assert.equal(settled.filter((v) => v === 'ok').length, 2, 'at most 2 admitted -> 5 trailing hits <= 5 ceiling (never 6)');
  assert.equal(settled.filter((v) => v === 429).length, 2);
});

test('RC8 failed ENOTFOUND dispatches never erase shared-IP external headroom', async (t) => {
  let now = 8_000_000;
  t.mock.method(Date, 'now', () => now);
  const client = new Poe2TradeClient(folder());
  const burstGate = deferred();
  let hits = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    const id = ++hits;
    const makeResp = (curHits) => Response.json({ id: 'dns' + id, total: 0, result: [] }, {
      status: 200,
      headers: {
        'x-rate-limit-policy': 'trade-search-request-limit',
        'x-rate-limit-rules': 'Ip',
        'x-rate-limit-ip': '8:60:60',
        'x-rate-limit-ip-state': `${curHits}:60:0`,
      },
    });
    if (id === 1) return makeResp(1); // 0s success
    if (id === 2) throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }) }); // 0.2s DNS failure
    if (id === 3) return makeResp(3); // 59.8s success: 0s local + 59s external + this request
    await burstGate.promise;
    return makeResp(5);
  });
  const url = `${TRADE}/search/poe2/Standard`;
  await client._fetchJson(url, { method: 'POST', body: '{}' });
  now += 200;
  await assert.rejects(() => client._fetchJson(url, { method: 'POST', body: '{}' }));
  now += 59_600; // 59.8s
  await client._fetchJson(url, { method: 'POST', body: '{}' });
  now += 410; // 60.21s -> 0s and 0.2s expired; 59s external + 59.8s local = 2 live -> at most 3 more fit
  const burst = [1, 2, 3, 4].map(() =>
    client._fetchJson(url, { method: 'POST', body: '{}' }).then(() => 'ok', (e) => e.status || e.message));
  await new Promise((r) => setImmediate(r));
  burstGate.set();
  const settled = await Promise.all(burst);
  assert.equal(settled.filter((v) => v === 'ok').length, 3, 'failed DNS request did not mask external hit -> total 5 <= 5');
  assert.equal(settled.filter((v) => v === 429).length, 1);
});

test('RC8 network latency never expires local published rate-limit reservations prematurely', async (t) => {
  let now = 9_000_000;
  t.mock.method(Date, 'now', () => now);
  const client = new Poe2TradeClient(folder());
  const burstGate = deferred();
  let hits = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    const id = ++hits;
    const makeResp = (curHits) => Response.json({ id: 'lat' + id, total: 0, result: [] }, {
      status: 200,
      headers: {
        'x-rate-limit-policy': 'trade-search-request-limit',
        'x-rate-limit-rules': 'Ip',
        'x-rate-limit-ip': '8:60:60',
        'x-rate-limit-ip-state': `${curHits}:60:0`,
      },
    });
    if (id === 1) return makeResp(1); // 0s arrival & response
    if (id === 2) {
      now += 1_000; // Dispatched at 0.2s, reaches server and responds at 1.2s
      return makeResp(2);
    }
    await burstGate.promise;
    return makeResp(5);
  });
  const url = `${TRADE}/search/poe2/Standard`;
  await client._fetchJson(url, { method: 'POST', body: '{}' });
  now += 200; // 0.2s dispatch -> responds at 1.2s
  await client._fetchJson(url, { method: 'POST', body: '{}' });
  now = 9_000_000 + 60_210; // 60.21s -> 0s expired, but 1.2s arrival is still live until 61.2s
  const burst = [1, 2, 3, 4, 5].map(() =>
    client._fetchJson(url, { method: 'POST', body: '{}' }).then(() => 'ok', (e) => e.status || e.message));
  await new Promise((r) => setImmediate(r));
  burstGate.set();
  const settled = await Promise.all(burst);
  assert.equal(settled.filter((v) => v === 'ok').length, 4, 'at most 4 admitted alongside 1.2s hit -> total 5 <= 5 (never 6)');
  assert.equal(settled.filter((v) => v === 429).length, 1);
});

test('RC9 delayed response uses sentAt for external-hit subtraction and ignores gateway 502 without rate-limit headers', async (t) => {
  let now = 10_000_000;
  let onFetch;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', (...args) => onFetch(...args));

  // Case 1: Delayed response (0s arrival -> 1s reply) + external hit at 59s + 2nd search at 60.25s -> 61.02s burst admits at most 3 (total 5 <= 5).
  {
    const client = new Poe2TradeClient(folder());
    const burstGate = deferred();
    let hits = 0;
    onFetch = async () => {
      const id = ++hits;
      const makeResp = (curHits) => Response.json({ id: 'rc9-del-' + id, total: 0, result: [] }, {
        status: 200,
        headers: {
          'x-rate-limit-policy': 'trade-search-request-limit',
          'x-rate-limit-rules': 'Ip',
          'x-rate-limit-ip': '8:60:60',
          'x-rate-limit-ip-state': `${curHits}:60:0`,
        },
      });
      if (id === 1) { now += 1_000; return makeResp(1); } // Reached server at 0s, reply arrives at 1.0s
      if (id === 2) return makeResp(2); // 60.25s: 0s hit expired on server; 59s external + this hit = 2
      await burstGate.promise;
      return makeResp(5);
    };
    const url = `${TRADE}/search/poe2/Standard`;
    await client._fetchJson(url, { method: 'POST', body: '{}' }); // sentAt=0s, ts=1.0s
    now = 10_000_000 + 60_250;
    await client._fetchJson(url, { method: 'POST', body: '{}' }); // server reports 2 -> externalAt=[60.25s]
    now = 10_000_000 + 61_020;
    const burst = [1, 2, 3, 4, 5].map(() =>
      client._fetchJson(url, { method: 'POST', body: '{}' }).then(() => 'ok', (e) => e.status || e.message));
    await new Promise((r) => setImmediate(r));
    burstGate.set();
    const settled = await Promise.all(burst);
    assert.equal(settled.filter((v) => v === 'ok').length, 3, 'at most 3 admitted -> 5 trailing hits <= 5 ceiling (never 6)');
    assert.equal(settled.filter((v) => v === 429).length, 2);
  }

  // Case 2: Gateway 502 without rate-limit headers never masks shared-IP external traffic.
  {
    now = 11_000_000;
    const client = new Poe2TradeClient(folder());
    const burstGate = deferred();
    let hits = 0;
    onFetch = async () => {
      const id = ++hits;
      if (id === 1) return new Response('Bad Gateway', { status: 502 });
      const makeResp = (curHits) => Response.json({ id: 'rc9-502-' + id, total: 0, result: [] }, {
        status: 200,
        headers: {
          'x-rate-limit-policy': 'trade-search-request-limit',
          'x-rate-limit-rules': 'Ip',
          'x-rate-limit-ip': '8:60:60',
          'x-rate-limit-ip-state': `${curHits}:60:0`,
        },
      });
      if (id === 2) return makeResp(3); // 59.8s: 2 external + this hit
      await burstGate.promise;
      return makeResp(5);
    };
    const url = `${TRADE}/search/poe2/Standard`;
    await assert.rejects(() => client._fetchJson(url, { method: 'POST', body: '{}' }));
    now += 59_800;
    await client._fetchJson(url, { method: 'POST', body: '{}' });
    now += 250; // 502 expired; 2 external + 1 local = 3 live -> at most 2 more fit
    const burst = [1, 2, 3, 4].map(() =>
      client._fetchJson(url, { method: 'POST', body: '{}' }).then(() => 'ok', (e) => e.status || e.message));
    await new Promise((r) => setImmediate(r));
    burstGate.set();
    const settled = await Promise.all(burst);
    assert.equal(settled.filter((v) => v === 'ok').length, 2, 'gateway 502 never concealed external hits -> total 5 <= 5');
    assert.equal(settled.filter((v) => v === 429).length, 2);
  }
});

test('RC10 Shopper overflow cards beyond MAX_SHOPPER_LIVE_CARDS make zero Trade API requests including /data/items', async (t) => {
  const tradeUrls = [];
  const makeUnique = (slot, i) => ({
    slot,
    kind: 'Unique',
    uniqueName: 'Astramentis',
    title: `UniqueCard_${i}`,
    estimatedCost: '5 ex',
    targetStats: [],
  });
  const fakePlan = {
    summary: '7-card plan with rare overflow',
    recommendedOption: 'A',
    shoppingOptions: {
      A: { title: 'Option A', items: [makeUnique('Amulet', 0), makeUnique('Belt', 1), makeUnique('Gloves', 2)] },
      B: { title: 'Option B', items: [makeUnique('Boots', 3), makeUnique('Helmet', 4), makeUnique('Ring 1', 5)] },
      C: {
        title: 'Option C',
        items: [{
          slot: 'Ring 2',
          kind: 'Rare',
          baseType: 'Sapphire Ring',
          title: 'OverflowRareRing',
          estimatedCost: '5 ex',
          targetStats: [],
        }],
      },
    },
  };
  const { call } = await hubFixture(t, async (url) => {
    if (url.includes('openrouter.ai')) {
      return reply({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(fakePlan) } }] });
    }
    if (url.includes('/api/trade2/')) {
      tradeUrls.push(url);
      if (url.includes('/data/items')) return new Response('', { status: 429, headers: { 'Retry-After': '60' } });
      if (url.includes('/data/stats')) return reply({ result: [] });
      if (url.includes('/search/')) return reply({ id: 'q' + tradeUrls.length, total: 0, result: [] });
      return reply({ result: [] });
    }
    return null;
  });
  assert.equal((await call('/api/settings', { aiMode: 'api', aiProvider: 'openrouter', apiKey: 'fixture-key', poe2League: MOCK_LEAGUE })).status, 200);
  const res = await call('/api/build/advise', { build: BUILD, budget: '200 ex', league: MOCK_LEAGUE });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const overflowCard = res.body.plan.shoppingOptions.C.items[0];
  assert.equal(overflowCard.tradeSearchStatus, 'link_only');
  assert.ok(typeof overflowCard.tradeUrl === 'string' && overflowCard.tradeUrl.includes('pathofexile.com/trade2'));
  assert.equal(tradeUrls.filter((u) => u.includes('/data/items')).length, 0, 'overflow rare card must never call /data/items');
  assert.equal(tradeUrls.filter((u) => u.includes('/search/')).length, 6, 'capped at 6 live searches');
});

test('RC11 concurrent Price Check draining burst reserve during pacing aborts Shopper /data/items before dispatch and cacheOnly still normalizes loaded base names', async (t) => {
  const tradeUrls = [];
  const trade = new Poe2TradeClient(folder(), { burstCapacity: 7, burstRefillPerMin: 2 });
  // Simulate published pacing delay (250ms) so Shopper's /data/items waits while Price Check spends a token.
  trade.pacingUntil = Date.now() + 250;
  const fakePlan = {
    summary: 'Concurrent reserve plan',
    recommendedOption: 'A',
    shoppingOptions: {
      A: {
        title: 'Option A',
        items: [{
          slot: 'Ring 1',
          kind: 'Rare',
          baseType: 'Sapphire Ring',
          title: 'ConcurrentRareRing',
          estimatedCost: '10 ex',
          targetStats: [],
        }],
      },
    },
  };
  const { call } = await hubFixture(t, async (url) => {
    if (url.includes('openrouter.ai')) {
      return reply({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(fakePlan) } }] });
    }
    if (url.includes('/api/trade2/')) {
      tradeUrls.push(url);
      if (url.includes('/data/items')) return new Response('', { status: 429, headers: { 'Retry-After': '60' } });
      if (url.includes('/data/stats')) return reply({ result: [] });
      if (url.includes('/search/')) return reply({ id: 'pc1', total: 0, result: [] });
      return reply({ result: [] });
    }
    return null;
  }, { tradeClient: trade });
  assert.equal((await call('/api/settings', { aiMode: 'api', aiProvider: 'openrouter', apiKey: 'fixture-key', poe2League: MOCK_LEAGUE })).status, 200);
  // Start with 6 tokens (after a Price Check search), kick off Shopper, then drop burstTokens to 5 while Shopper waits on pacing.
  trade.burstTokens = 6;
  trade.burstLastRefillMs = Date.now();
  const advisePromise = call('/api/build/advise', { build: BUILD, budget: '50 ex', league: MOCK_LEAGUE });
  await new Promise((r) => setTimeout(r, 80));
  trade.burstTokens = 5;
  trade.burstLastRefillMs = Date.now();
  const res = await advisePromise;
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const card = res.body.plan.shoppingOptions.A.items[0];
  assert.equal(card.tradeSearchStatus, 'link_only');
  assert.equal(tradeUrls.filter((u) => u.includes('/data/items')).length, 0, 'budget-paused Shopper must abort /data/items before dispatch');
  assert.equal(trade.cooldownUntil, 0, 'no 429 cooldown triggered for subsequent Price Checks');

  // Verify cacheOnly still normalizes loaded base names for free (Opus RC10 P3-1).
  trade._indexItems([{ id: 'accessory', entries: [{ type: 'Sapphire Ring' }] }]);
  const norm = await trade.resolveCanonicalBaseType({ baseType: 'Superior Sapphire Ring', rarity: 'Rare' }, { cacheOnly: true });
  assert.equal(norm.matched, true);
  assert.equal(norm.baseType, 'Sapphire Ring');
});

test('RC12 Shopper pagination (/api/trade/fetch-more) preserves the 4-token Price Check burst reserve', async (t) => {
  const trade = new Poe2TradeClient(folder(), { burstCapacity: 6, burstRefillPerMin: 2 });
  trade.statsIndex = new Map();
  const fakePlan = {
    summary: '1-card pagination plan',
    recommendedOption: 'A',
    shoppingOptions: {
      A: {
        title: 'Option A',
        items: [{
          slot: 'Amulet',
          kind: 'Unique',
          uniqueName: 'Astramentis',
          title: 'Astramentis',
          estimatedCost: '10 ex',
          targetStats: [],
        }],
      },
    },
  };
  let fetchCalls = 0;
  const pageIds = Array.from({ length: 14 }, (_, i) => `aabbccdd${String(i).padStart(4, '0')}`);
  const { call } = await hubFixture(t, async (url) => {
    if (url.includes('openrouter.ai')) {
      return reply({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(fakePlan) } }] });
    }
    if (url.includes('/search/')) return reply({ id: 'pagq1', total: 14, result: pageIds });
    if (url.includes('/fetch/')) {
      fetchCalls += 1;
      const requested = url.split('/fetch/')[1].split('?')[0].split(',');
      return reply({ result: requested.map((id) => draftListing(id, { frameType: 3, rarity: 'Unique', name: 'Astramentis', typeLine: 'Stellar Amulet' }, 10)) });
    }
    return null;
  }, { tradeClient: trade });
  assert.equal((await call('/api/settings', { aiMode: 'api', aiProvider: 'openrouter', apiKey: 'fixture-key', poe2League: MOCK_LEAGUE })).status, 200);
  const res = await call('/api/build/advise', { build: BUILD, budget: '50 ex', league: MOCK_LEAGUE });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const card = res.body.plan.shoppingOptions.A.items[0];
  assert.equal(card.liveQueryId, 'pagq1');
  assert.ok(card.extraListingIds.length > 0);
  assert.equal(fetchCalls, 1);
  // 6 starting tokens - 2 (search + fetch) = ~4 left -> pagination must reject with 429 and preserve the 4-token Price Check reserve!
  const more = await call('/api/trade/fetch-more', {
    queryId: card.liveQueryId,
    ids: card.extraListingIds.slice(0, 4),
    continuationToken: card.continuationToken,
    league: MOCK_LEAGUE,
  });
  assert.equal(more.status, 429, JSON.stringify(more.body));
  assert.equal(fetchCalls, 1, 'pagination blocked before sending /fetch');
  assert.ok(trade.getBurstState().tokens >= 4, '4-token Price Check burst reserve intact');
});

test('RC6 inline Slot 1 local Ollama model edit sets inlineEdited and routes solo Coach to 127.0.0.1', async (t) => {
  const { openHero } = require('./helpers/renderer-page');
  const seenUrls = [];
  const baseFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const s = String(url);
    if (s.startsWith('http://127.0.0.1:11434/')) {
      seenUrls.push(s);
      return reply({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ answer: 'Local Ollama answered directly.', simRequests: [] }) } }] });
    }
    if (s.includes('anthropic.com')) {
      seenUrls.push(s);
      throw new Error('Unexpected cloud AI request: ' + s);
    }
    return baseFetch(url, init);
  };
  t.after(() => { globalThis.fetch = baseFetch; });
  const page = await openHero(t, {
    subTab: 'coach',
    settings: {
      aiMode: 'api',
      aiProvider: 'anthropic',
      aiModel: 'claude-sonnet-4-5',
      apiKey: 'fixture-anthropic-key',
      ollamaBaseUrl: 'http://127.0.0.1:11434/v1',
      ollamaModelsUrl: 'http://127.0.0.1:11434/v1',
      ollamaModels: ['fixture-local'],
    },
  });

  // Council stays genuinely unconfigured, unchecked, and Slot 1 selected as Coach / Arbiter; user edits Slot 1 model to Ollama.
  assert.equal(page.evaluate('Boolean(state.hubSettings?.modelCouncil?.configured)'), false);
  assert.equal(page.el('build-council-enabled-chk').checked, false);
  assert.equal(page.el('build-council-arbiter-select').value, '0');
  assert.notEqual(page.el('build-council-arbiter-select').dataset.inlineEdited, '1');
  await page.choose('build-council-slot-0-model', 'ollama::fixture-local');
  assert.equal(page.el('build-council-arbiter-select').dataset.inlineEdited, '1');

  await page.type('build-ask-input', 'Should I upgrade my boots?');
  await page.click('build-ask-send-btn');
  const chatCalls = page.sent('POST /api/build/chat');
  assert.equal(chatCalls.length, 1);
  assert.equal(chatCalls[0].useCouncil, false);
  assert.equal(chatCalls[0].councilArbiterSlotIndex, 0);
  assert.equal(chatCalls[0].councilSlots?.[0]?.provider, 'ollama');
  assert.equal(chatCalls[0].councilSlots?.[0]?.model, 'fixture-local');
  assert.match(page.text('build-coach-thread'), /Local Ollama answered directly\./);
  assert.ok(seenUrls.some((u) => u.startsWith('http://127.0.0.1:11434/')), 'routed to 127.0.0.1 Ollama');
  assert.ok(!seenUrls.some((u) => u.includes('anthropic.com')), 'never leaked to api.anthropic.com');
});

test('RC13 Auto-Pricer resolves standalone Mana & shared-statId mods identically on Wands, Staves, Foci and fractures', async (t) => {
  const { parsePoe2Item } = require('../hub/item-parser');
  const { lookupModTableEntry, scoreListingWithTable } = require('../hub/rare-auto-pricer');

  // 1. Exact Astra RC12 P1-1 Siphoning Wand via real Poe2TradeClient with 10 identical 20 Ex listings
  const wandRaw = [
    'Item Class: Wands',
    'Rarity: Rare',
    'Blight Horn',
    'Siphoning Wand',
    '--------',
    'Item Level: 82',
    '--------',
    '+100 to maximum Mana',
    '15% increased Cast Speed',
    '+20 to Intelligence',
  ].join('\n');
  const parsedWand = parsePoe2Item(wandRaw, { craftDetails: true });
  const statsPayload = {
    result: [
      {
        id: 'explicit',
        entries: [
          { id: 'explicit.stat_1050105434', text: '+# to maximum Mana', type: 'explicit' },
          { id: 'explicit.stat_2891184298', text: '#% increased Cast Speed', type: 'explicit' },
          { id: 'explicit.stat_328541901', text: '+# to Intelligence', type: 'explicit' },
        ],
      },
      {
        id: 'fractured',
        entries: [
          { id: 'fractured.stat_1050105434', text: '+# to maximum Mana', type: 'fractured' },
          { id: 'fractured.stat_2891184298', text: '#% increased Cast Speed', type: 'fractured' },
        ],
      },
    ],
  };
  const itemsPayload = { result: [{ id: 'weapon', entries: [{ type: 'Siphoning Wand' }] }] };
  const makeWandListing = (idx, mods, fracturedMods = []) => ({
    id: `wand_${idx}`,
    listing: {
      indexed: new Date(Date.now() - 60_000).toISOString(),
      account: { name: `caster_seller_${idx}` },
      price: { amount: 20, currency: 'exalted' },
      fee: 1000,
    },
    item: {
      verified: true,
      frameType: 2,
      rarity: 'Rare',
      name: `Clone Wand ${idx}`,
      baseType: 'Siphoning Wand',
      typeLine: 'Siphoning Wand',
      ilvl: 82,
      identified: true,
      explicitMods: mods,
      ...(fracturedMods.length ? { fractured: true, fracturedMods } : {}),
    },
  });

  const trade = new Poe2TradeClient(folder(), { minIntervalMs: 0 });
  const baseFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.includes('/data/stats')) return reply(statsPayload);
    if (s.includes('/data/items')) return reply(itemsPayload);
    if (s.includes('/search/')) return reply({ id: 'wandq1', total: 60, result: Array.from({ length: 10 }, (_, i) => `wand_${i}`) });
    if (s.includes('/fetch/')) {
      return reply({
        result: Array.from({ length: 10 }, (_, i) => makeWandListing(i, ['+100 to maximum Mana', '15% increased Cast Speed', '+20 to Intelligence'])),
      });
    }
    return baseFetch(url);
  };
  t.after(() => { globalThis.fetch = baseFetch; });

  const wandPrice = await trade.autoPriceItem(parsedWand, { league: MOCK_LEAGUE });
  assert.equal(wandPrice.available, true, JSON.stringify(wandPrice));
  assert.equal(wandPrice.confidence.sampleSize, 10, 'all 10 identical Siphoning Wands accepted');
  assert.equal(wandPrice.band.fairMarketEx, 20);
  assert.ok(['green', 'amber'].includes(wandPrice.confidence.level), `expected usable band, got ${wandPrice.confidence.level}`);

  // 2. Double-fractured +164 Mana Wand must NOT match +30 fractured Mana listings (standalone T1 floor = 150, not hybrid 25)
  const fracWandRaw = [
    'Item Class: Wands',
    'Rarity: Rare',
    'Storm Call',
    'Siphoning Wand',
    '--------',
    'Item Level: 82',
    '--------',
    '+164 to maximum Mana (fractured)',
    '15% increased Cast Speed (fractured)',
    '+20 to Intelligence',
    '--------',
    'Fractured Item',
  ].join('\n');
  const parsedFracWand = parsePoe2Item(fracWandRaw, { craftDetails: true });
  const tradeFrac = new Poe2TradeClient(folder(), { minIntervalMs: 0 });
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.includes('/data/stats')) return reply(statsPayload);
    if (s.includes('/data/items')) return reply(itemsPayload);
    if (s.includes('/search/')) return reply({ id: 'fwand1', total: 10, result: Array.from({ length: 10 }, (_, i) => `wand_${i}`) });
    if (s.includes('/fetch/')) {
      return reply({
        result: Array.from({ length: 10 }, (_, i) => makeWandListing(i, ['+20 to Intelligence'], ['+30 to maximum Mana', '15% increased Cast Speed'])),
      });
    }
    return baseFetch(url);
  };
  const fracPrice = await tradeFrac.autoPriceItem(parsedFracWand, { league: MOCK_LEAGUE });
  assert.equal(fracPrice.confidence.sampleSize, 0, 'inferior +30 fractured Mana listings must be rejected against T1 +164 Mana');
  assert.ok((fracPrice.comparables || []).every((c) => c.fracturedMatch !== true), 'no listing may report fracturedMatch: true');

  // 3. Sweep all standalone Mana ranges across Wands, Staves, Foci + shared-statId classes -> ratio === 1.000
  for (const [itemClass, baseType, lo, hi] of [
    ['Wands', 'Siphoning Wand', 10, 164],
    ['Staves', 'Gelid Staff', 20, 328],
    ['Foci', 'Crystal Focus', 10, 164],
  ]) {
    const entry = lookupModTableEntry(itemClass, { text: `+${hi} to maximum Mana`, tradeStatId: 'explicit.stat_1050105434' }, baseType);
    assert.equal(entry?.group, 'IncreasedMana', `${itemClass} standalone Mana must resolve to IncreasedMana`);
    for (let v = lo; v <= hi; v += 1) {
      const scanned = {
        itemClass,
        baseType,
        rarity: 'Rare',
        mods: [
          { type: 'explicit', text: `+${v} to maximum Mana`, tradeStatId: 'explicit.stat_1050105434' },
          { type: 'explicit', text: '15% increased Cast Speed', tradeStatId: 'explicit.stat_2891184298' },
        ],
      };
      const listing = {
        itemClass,
        baseType,
        rarity: 'Rare',
        mods: [
          { type: 'explicit', text: `+${v} to maximum Mana` },
          { type: 'explicit', text: '15% increased Cast Speed' },
        ],
      };
      const scored = scoreListingWithTable(scanned, listing);
      assert.equal(scored.ratio, 1, `${itemClass} +${v} Mana scanned vs reconstructed must score ratio 1.0 (got ${scored.ratio})`);
    }
  }
  assert.equal(
    lookupModTableEntry('Crest Shields', { text: '+50 to Armour', tradeStatId: 'explicit.stat_809229260' }, 'Emblem Crest Shield')?.group,
    lookupModTableEntry('Crest Shields', { text: '+50 to Armour' }, 'Emblem Crest Shield')?.group,
  );
  assert.equal(
    lookupModTableEntry('Boots', { text: '+60 to Stun Threshold', tradeStatId: 'explicit.stat_915769802' }, 'Velvet Slippers')?.group,
    'StunThreshold',
  );
  assert.equal(
    lookupModTableEntry('Jewels', { text: '12% increased Effect of Small Passive Skills in Radius', tradeStatId: 'explicit.stat_1060572482' }, 'Time-Lost Sapphire')?.group,
    'JewelRadiusSmallNodeEffect',
  );
});

test('RC13 displaced Shopper catalog load aborts cleanly when its caller cancels', async (t) => {
  const trade = new Poe2TradeClient(folder(), { minIntervalMs: 0 });
  trade.pacingUntil = Date.now() + 180;

  let itemRequests = 0;
  const baseFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes('/data/items')) {
      itemRequests += 1;
      return reply({ result: [{ id: 'accessory', entries: [{ type: 'Sapphire Ring' }] }] });
    }
    return baseFetch(url);
  };
  t.after(() => { globalThis.fetch = baseFetch; });

  const shopperAc = new AbortController();
  const shopperLoad = trade._loadCatalog('items', (g) => g, shopperAc.signal, { minBurstTokens: 5 });
  const pcLoad = trade._loadCatalog('items', (g) => g, undefined, { minBurstTokens: 0 });
  shopperAc.abort(new Error('Shopper cancelled'));

  await assert.rejects(shopperLoad, { name: 'AbortError' });
  const pcResult = await pcLoad;
  assert.equal(pcResult.length, 1);
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(itemRequests, 1, 'displaced Shopper catalog load must abort cleanly and never dispatch a second /data/items call');
});

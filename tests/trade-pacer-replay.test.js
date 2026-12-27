'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
require('./helpers/isolated-env');

const { parsePoe2Item } = require('../hub/item-parser');
const { Poe2TradeClient, isAllowedOfficialTradeUrl, buildZeroApiTradeUrl } = require('../hub/trade');
const { createLocalHubServer } = require('../hub/server');

const LEAGUE = 'Conquerors of Wraeclast';
const RATES = { exaltedConversionVerified: true, divineExaltedRate: 120, rates: [] };

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeClient(t, opts = {}) {
  const client = new Poe2TradeClient(tempDir(t, 'poe2-pacer-'), opts);
  client._writeCache('items', [{ id: 'accessory', entries: [{ type: 'Sapphire Ring' }, { type: 'Gold Amulet' }] }]);
  client._writeCache('stats', [{
    id: 'explicit',
    entries: [
      { id: 'explicit.stat_123', text: '+# to maximum Life' },
      { id: 'explicit.stat_456', text: '+#% to Fire Resistance' },
      { id: 'explicit.stat_789', text: '+#% to Lightning Resistance' },
    ],
  }]);
  return client;
}

function ringItem() {
  return parsePoe2Item([
    'Item Class: Rings', 'Rarity: Rare', 'Pacer Loop', 'Sapphire Ring',
    '--------', 'Item Level: 82', '--------',
    '+80 to maximum Life', '+40% to Fire Resistance', '+35% to Lightning Resistance',
  ].join('\n'));
}

function makeListing(id, amount, sellerIdx = 0) {
  return {
    id,
    listing: {
      indexed: new Date(Date.now() - 3600_000).toISOString(),
      price: { type: '~b/o', amount, currency: 'exalted' },
      account: { name: `seller-${sellerIdx}`, online: {} },
      fee: 200,
    },
    item: {
      frameType: 2,
      identified: true,
      itemClass: 'Rings',
      name: `Ring ${id}`,
      typeLine: 'Sapphire Ring',
      baseType: 'Sapphire Ring',
      ilvl: 82,
      explicitMods: ['+80 to maximum Life', '+40% to Fire Resistance', '+35% to Lightning Resistance'],
    },
  };
}

test('Fix #7: zero 429 auto-retries (maxAttempts = 1) on BOTH /search and /fetch', async (t) => {
  const client = makeClient(t);
  let calls = 0;
  t.mock.method(global, 'fetch', async (url) => {
    calls += 1;
    if (String(url).includes('/search/')) {
      return Response.json({ id: 'q1', total: 5, result: ['id1', 'id2'] });
    }
    return new Response(null, { status: 429, headers: { 'Retry-After': '1' } });
  });

  await assert.rejects(client.autoPriceItem(ringItem(), { league: LEAGUE, currencyRates: RATES }), (err) => {
    assert.equal(err.status, 429);
    assert.ok(err.tradeUrl && err.tradeUrl.includes('/q1'));
    return true;
  });
  // Exactly 1 search + 1 fetch (NO retry on 1s Retry-After!)
  assert.equal(calls, 2);
});

test('Fix #7: unpublished burst pacer (22 burst / 2 per min refill) and 2/3 published headroom reserve', async (t) => {
  let nowMs = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => nowMs);
  const client = makeClient(t, { burstCapacity: 22, burstRefillPerMin: 2 });

  // Drain all 22 burst tokens via _consumeBurstToken
  for (let i = 0; i < 22; i += 1) {
    await client._consumeBurstToken('search');
  }
  assert.equal(client.getBurstState().tokens, 0);
  // 23rd immediate call needs 30s (>15s silent wait cap) -> fails fast with 429 + retryAfterMs
  await assert.rejects(client._consumeBurstToken('search'), (err) => {
    assert.equal(err.status, 429);
    assert.ok(err.retryAfterMs >= 29_000);
    return true;
  });
  // Advance 30s -> 1 token refilled (2/min = 1 per 30s) -> succeeds!
  nowMs += 30_000;
  await client._consumeBurstToken('search');
  assert.equal(client.getBurstState().tokens, 0);

  // 2/3 headroom reserve on published headers: limit 15:60:300 -> effectiveMax = floor(15 * 2 / 3) = 10
  const headers = new Headers({
    'x-rate-limit-policy': 'trade-search-request-limit',
    'x-rate-limit-rules': 'Ip',
    'x-rate-limit-ip': '15:60:300',
    'x-rate-limit-ip-state': '10:60:0',
  });
  client._updateRateLimitsFromHeaders(headers, 'search');
  assert.ok(client._pacingFor('search') >= nowMs + 60_000, '10/15 hits must trigger full window pace at 2/3 headroom');
});

test('Fix #7: Look wider enforces 0-search next-10 fetch when >=8 good, 10x explosion discard, and non-replacement rule', async (t) => {
  // Case A: >= 8 good + unfetched IDs -> 0 searches + 1 fetch
  const clientA = makeClient(t);
  const allRowsA = Array.from({ length: 16 }, (_, i) => makeListing(`a-${i}`, 20 + i, i));
  let searchCallsA = 0;
  let fetchCallsA = 0;
  clientA._fetchJson = async (url, _opts, controls) => {
    if (url.includes('/search/')) {
      searchCallsA += 1;
      controls?.onAttempt?.();
      return { id: 'qa', total: 60, result: allRowsA.map((r) => r.id) };
    }
    fetchCallsA += 1;
    const ids = url.split('/fetch/')[1].split('?')[0].split(',');
    assert.ok(ids.length <= 10);
    return { result: ids.map((id) => allRowsA.find((r) => r.id === id)).filter(Boolean) };
  };
  const strictA = await clientA.autoPriceItem(ringItem(), { league: LEAGUE, currencyRates: RATES });
  assert.equal(searchCallsA, 1);
  assert.equal(fetchCallsA, 1);
  assert.equal(strictA.confidence.sampleSize, 10);

  const moreA = await clientA.lookWiderAutoPrice(ringItem(), { league: LEAGUE, currencyRates: RATES });
  assert.equal(searchCallsA, 1, 'Look wider with >=8 good & unfetched IDs must execute 0 extra searches');
  assert.equal(fetchCallsA, 2);
  assert.equal(moreA.widerAction, 'more-listings');
  assert.equal(moreA.comparables.length, 10);

  // Case B: 10x match-explosion stop rule discards broader price
  const clientB = makeClient(t);
  const strictRowsB = Array.from({ length: 4 }, (_, i) => makeListing(`b-${i}`, 30 + i, i));
  let searchB = 0;
  clientB._fetchJson = async (url, _opts, controls) => {
    if (url.includes('/search/')) {
      searchB += 1;
      controls?.onAttempt?.();
      if (searchB === 1) return { id: 'qb1', total: 10, result: strictRowsB.map((r) => r.id) };
      return { id: 'qb2', total: 500, result: strictRowsB.map((r) => r.id) }; // 50x explosion!
    }
    return { result: strictRowsB };
  };
  await clientB.autoPriceItem(ringItem(), { league: LEAGUE, currencyRates: RATES });
  const widerB = await clientB.lookWiderAutoPrice(ringItem(), { league: LEAGUE, currencyRates: RATES });
  assert.equal(widerB.widerDiscarded, true);
  assert.match(widerB.widerReason, />10x/);
  assert.equal(widerB.band.fairMarketEx, 31); // strict price preserved!

  // Case C: Non-replacement rule keeps strict result intact and returns widerComparison beside it
  const clientC = makeClient(t);
  const strictRowsC = Array.from({ length: 4 }, (_, i) => makeListing(`c-${i}`, 40 + i, i));
  const widerRowsC = Array.from({ length: 8 }, (_, i) => makeListing(`cw-${i}`, 25 + i, i));
  let searchC = 0;
  clientC._fetchJson = async (url, _opts, controls) => {
    if (url.includes('/search/')) {
      searchC += 1;
      controls?.onAttempt?.();
      if (searchC === 1) return { id: 'qc1', total: 10, result: strictRowsC.map((r) => r.id) };
      return { id: 'qc2', total: 40, result: widerRowsC.map((r) => r.id) }; // 4x (<= 10x)
    }
    const ids = url.split('/fetch/')[1].split('?')[0].split(',');
    const pool = [...strictRowsC, ...widerRowsC];
    return { result: ids.map((id) => pool.find((r) => r.id === id)).filter(Boolean) };
  };
  await clientC.autoPriceItem(ringItem(), { league: LEAGUE, currencyRates: RATES });
  const widerC = await clientC.lookWiderAutoPrice(ringItem(), { league: LEAGUE, currencyRates: RATES });
  assert.equal(widerC.widerAction, 'wider-comparison');
  assert.equal(widerC.band.fairMarketEx, 41, 'Strict price must NOT be overwritten');
  assert.ok(widerC.widerComparison && widerC.widerComparison.band.fairMarketEx < 40);
});

test('Fix #7: tradeBrowserOnlyMode kill-switch skips all live API calls and both official Trade hosts are accepted', async (t) => {
  const client = makeClient(t, { tradeBrowserOnlyMode: true });
  t.mock.method(global, 'fetch', () => { throw new Error('Must NEVER hit network in tradeBrowserOnlyMode'); });

  const autoRes = await client.autoPriceItem(ringItem(), { league: LEAGUE, currencyRates: RATES });
  assert.equal(autoRes.browserOnly, true);
  assert.equal(autoRes.queryMeta.probesUsed, 0);
  assert.ok(isAllowedOfficialTradeUrl(autoRes.queryMeta.tradeUrl));

  const manualRes = await client.search({ league: LEAGUE, parsedItem: ringItem(), selectedMods: [] });
  assert.equal(manualRes.browserOnly, true);
  assert.ok(isAllowedOfficialTradeUrl(manualRes.tradeUrl));

  assert.equal(isAllowedOfficialTradeUrl('https://www.pathofexile.com/trade2/search/poe2/Standard/abc123'), true);
  assert.equal(isAllowedOfficialTradeUrl('https://pathofexile2.com/trade/search/poe2/Standard/abc123'), true);
  assert.equal(isAllowedOfficialTradeUrl('https://evil.example/trade2/search/poe2/Standard/abc123'), false);
  assert.ok(isAllowedOfficialTradeUrl(buildZeroApiTradeUrl(LEAGUE, { query: { status: { option: 'securable' } } })));
});

test('Deliverable 6: opt-in local sale log endpoints store zero PII, enforce ±10% grading, and hold summary until 50 green outcomes', async (t) => {
  const dir = tempDir(t, 'poe2-salelog-');
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({
    agentInboxDir: path.join(dir, 'inbox'),
    agentAnswersDir: path.join(dir, 'answers'),
    poe2League: LEAGUE,
  }));
  const { server } = createLocalHubServer({
    dataDir: dir,
    watchAnswers: false,
    localAuthToken: 'sale-log-token',
    isLegalAccepted: () => true,
    fetchImpl: async () => { throw new Error('No external HTTP'); },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'Content-Type': 'application/json', 'x-poe2-local-token': 'sale-log-token' };

  // Create entry (attempting to pass sellerName / accountName -> must be stripped!)
  const createRes = await (await fetch(`${base}/api/price/sale-log`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      itemClass: 'Rings',
      baseType: 'Sapphire Ring',
      confidenceLevel: 'green',
      likelyPriceEx: 100,
      listedPriceEx: 105, // within ±10%
      sellerName: 'MUST_NOT_BE_SAVED',
      accountName: 'PII_STRIPPED',
    }),
  })).json();
  assert.equal(createRes.ok, true);
  assert.equal(createRes.entry.sellerName, undefined);
  assert.equal(createRes.entry.accountName, undefined);
  assert.equal(createRes.summary.summaryText, 'Not yet tested against sales');

  // Mark sold in 0.5h -> too_low
  const fastSold = await (await fetch(`${base}/api/price/sale-log/${createRes.entry.id}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ status: 'sold', hoursToSale: 0.5 }),
  })).json();
  assert.equal(fastSold.entry.verdict, 'too_low');

  // Mark sold in 12h -> about_right
  const rightSold = await (await fetch(`${base}/api/price/sale-log/${createRes.entry.id}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ status: 'sold', hoursToSale: 12 }),
  })).json();
  assert.equal(rightSold.entry.verdict, 'about_right');

  // Mark unsold after 80h -> too_high
  const slowUnsold = await (await fetch(`${base}/api/price/sale-log/${createRes.entry.id}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ status: 'unsold', hoursElapsed: 80 }),
  })).json();
  assert.equal(slowUnsold.entry.verdict, 'too_high');

  // Entry listed outside ±10% (e.g. 150 vs 100) must NOT be graded
  const outside = await (await fetch(`${base}/api/price/sale-log`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ itemClass: 'Rings', baseType: 'Sapphire Ring', confidenceLevel: 'green', likelyPriceEx: 100, listedPriceEx: 150 }),
  })).json();
  const outsidePatched = await (await fetch(`${base}/api/price/sale-log/${outside.entry.id}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ status: 'sold', hoursToSale: 10 }),
  })).json();
  assert.equal(outsidePatched.entry.verdict, null);

  // Verify persisted file has zero PII
  const savedText = fs.readFileSync(path.join(dir, 'price_sale_log.json'), 'utf8');
  assert.doesNotMatch(savedText, /MUST_NOT_BE_SAVED|PII_STRIPPED/);
});

test('Fix #7: expired Look wider cache runs at most 1 search + 1 fetch (never chains baseline + wider) and browser-only search makes 0 HTTP calls', async (t) => {
  const client = makeClient(t);
  let searchCalls = 0;
  let fetchCalls = 0;
  let dataCalls = 0;
  client._fetchJson = async (url) => {
    if (url.includes('/data/')) {
      dataCalls += 1;
      return { result: [] };
    }
    if (url.includes('/search/')) {
      searchCalls += 1;
      return { id: 'q-baseline', total: 40, result: ['id1', 'id2', 'id3', 'id4', 'id5'] };
    }
    if (url.includes('/fetch/')) {
      fetchCalls += 1;
      return {
        result: ['id1', 'id2', 'id3', 'id4', 'id5'].map((id, i) => ({
          id,
          listing: {
            indexed: new Date(Date.now() - 3 * 3600e3).toISOString(),
            account: { name: `seller_${i}` },
            price: { amount: 20 + i * 2, currency: 'exalted' },
            fee: 100,
          },
          item: {
            rarity: 'Rare',
            name: 'Test Ring',
            baseType: 'Sapphire Ring',
            typeLine: 'Sapphire Ring',
            ilvl: 82,
            explicitMods: ['+80 to maximum Life', '+40% to Cold Resistance'],
          },
        })),
      };
    }
    return {};
  };

  const ring = parsePoe2Item([
    'Item Class: Rings',
    'Rarity: Rare',
    'Cold Band',
    'Sapphire Ring',
    '--------',
    'Item Level: 82',
    '--------',
    '+80 to maximum Life',
    '+40% to Cold Resistance',
  ].join('\n'));

  // 1. Browser-only manual search must make ZERO HTTP calls (even before base catalog resolution)
  const browserRes = await client.search({
    league: 'Conquerors of Wraeclast',
    parsedItem: ring,
    selectedMods: [],
    options: { tradeBrowserOnlyMode: true },
  });
  assert.equal(browserRes.browserOnly, true);
  assert.equal(searchCalls, 0);
  assert.equal(fetchCalls, 0);
  assert.equal(dataCalls, 0);
  assert.match(browserRes.tradeUrl, /^https:\/\/www\.pathofexile\.com\/trade2\/search\/poe2\//);

  // 2. Look wider with empty/expired cache must refresh baseline ONCE and return (strictly <= 1 search + 1 fetch!)
  const rates = { exaltedConversionVerified: true, divineExaltedRate: 350, rates: [{ name: 'Divine Orb', exaltedValue: 350 }] };
  const widerRes = await client.lookWiderAutoPrice(ring, { league: 'Conquerors of Wraeclast', currencyRates: rates });
  assert.equal(widerRes.widerAction, 'baseline-refreshed');
  assert.equal(searchCalls, 1);
  assert.equal(fetchCalls, 1);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
require('./helpers/isolated-env');
const { createConfigStore } = require('../hub/config');
const { createLocalHubServer } = require('../hub/server');
const { callAiProvider } = require('../hub/providers');
const { CurrencyRatesClient } = require('../hub/currency');
const { Poe2TradeClient } = require('../hub/trade');
const { searchEntryPointFromMetadata } = require('../hub/grounding-search');
const { validatedLink } = require('../overlay/renderer/grounding-links');
const { parsePobXml } = require('../hub/pob-parser');
const { version } = require('../package.json');

function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-legal-api-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  return dataDir;
}

function mockSafeStorage() {
  const key = crypto.randomBytes(32);
  return {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), data]);
    },
    decryptString(value) {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, value.subarray(0, 12));
      decipher.setAuthTag(value.subarray(12, 28));
      return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString('utf8');
    },
  };
}

function writeConfig(dataDir, fields) {
  const settingsPath = path.join(dataDir, 'settings.json');
  fs.writeFileSync(settingsPath, JSON.stringify({
    agentInboxDir: path.join(dataDir, 'inbox'),
    agentAnswersDir: path.join(dataDir, 'answers'),
    ...fields,
  }));
  return settingsPath;
}

function jsonResponse(body, headers = {}) {
  return new Response(JSON.stringify(body), { headers });
}

test('Electron config store encrypts existing and newly saved BYOK keys; clearing keys removes ciphertext', (t) => {
  const dataDir = fixture(t);
  const settingsPath = writeConfig(dataDir, { apiKeys: { openai: 'test-synthetic-openai-key' }, aiProvider: 'openai' });
  const safeStorage = mockSafeStorage();
  const store = createConfigStore(settingsPath, safeStorage);
  const migrated = store.load();
  assert.equal(migrated.apiKeys.openai, 'test-synthetic-openai-key');
  assert.equal(migrated.keyStorageMode, 'encrypted');
  let disk = fs.readFileSync(settingsPath, 'utf8');
  assert.equal(disk.includes('test-synthetic-openai-key'), false);
  assert.equal(Object.hasOwn(JSON.parse(disk), 'apiKeys'), false);
  assert.ok(JSON.parse(disk).encryptedApiKeys.openai);
  const second = createConfigStore(settingsPath, safeStorage);
  assert.equal(second.load().apiKeys.openai, 'test-synthetic-openai-key');
  second.save({ aiProvider: 'gemini', apiKey: 'test-synthetic-gemini-key' });
  assert.equal(store.load().apiKeys.gemini, 'test-synthetic-gemini-key');
  assert.equal(store.load().apiKeys.openai, 'test-synthetic-openai-key');
  assert.equal(fs.readFileSync(settingsPath, 'utf8').includes('test-synthetic-gemini-key'), false);
  second.save({ apiKeys: { openai: '' } });
  disk = fs.readFileSync(settingsPath, 'utf8');
  assert.equal(Object.hasOwn(JSON.parse(disk).encryptedApiKeys, 'openai'), false);
  assert.equal(createConfigStore(settingsPath, safeStorage).load().apiKeys.openai, '');
});

test('unavailable Electron encryption scrubs legacy plaintext and retains new keys only in the session', (t) => {
  const dataDir = fixture(t);
  const settingsPath = writeConfig(dataDir, { apiKeys: { openai: 'test-old-synthetic-token' } });
  const unavailable = { isEncryptionAvailable: () => false };
  const store = createConfigStore(settingsPath, unavailable);
  assert.equal(store.load().apiKeys.openai, 'test-old-synthetic-token');
  assert.equal(store.load().keyStorageMode, 'session-only');
  store.save({ aiProvider: 'gemini', apiKey: 'test-new-synthetic-token' });
  assert.equal(store.load().apiKeys.gemini, 'test-new-synthetic-token');
  assert.equal(store.load().apiKeys.openai, 'test-old-synthetic-token');
  assert.equal(fs.readFileSync(settingsPath, 'utf8').includes('synthetic-token'), false);
  assert.equal(createConfigStore(settingsPath, unavailable).load().apiKeys.gemini, '');
  assert.equal(createConfigStore(settingsPath, unavailable).load().apiKeys.openai, '');
  store.save({ apiKey: '' });
  assert.equal(store.load().apiKeys.gemini, '');
});

test('currency overview and search cache revalidate ETags and preserve fresh cache and offline fallback', async (t) => {
  const dataDir = fixture(t);
  const calls = [];
  let unavailable = false;
  const client = new CurrencyRatesClient(dataDir, { fetchImpl: async (url, options) => {
    const index = url.includes('/search?');
    calls.push({ url, headers: options.headers });
    assert.equal(options.headers['User-Agent'], `poe2-companion/${version} (contact: https://github.com/mistapitts/poe2-companion-public)`);
    if (unavailable) throw new Error('offline fixture');
    if (options.headers['If-None-Match']) {
      assert.equal(options.headers['If-None-Match'], index ? '"index-1"' : '"overview-1"');
      return new Response(null, { status: 304 });
    }
    return index
      ? jsonResponse({ items: { Currency: [{ name: 'Exalted Orb' }] } }, { ETag: '"index-1"' })
      : jsonResponse({ lines: [{ id: 'exalted', primaryValue: 1 }], core: { primary: 'exalted', items: [{ id: 'exalted', name: 'Exalted Orb' }] } }, { ETag: '"overview-1"' });
  } });
  const first = await client.getCategory();
  assert.equal(first.cached, false);
  assert.equal(first.rates[0].name, 'Exalted Orb');
  assert.equal((await client.getCategory()).cached, true);
  assert.equal(calls.length, 1);
  assert.deepEqual((await client.getCategory(undefined, undefined, { forceRefresh: true })).rates, first.rates);
  assert.equal(calls.length, 2);
  const index = await client.getSearchIndex();
  assert.deepEqual(await client.getSearchIndex(), index);
  assert.deepEqual(await client.getSearchIndex(undefined, { forceRefresh: true }), index);
  assert.equal(calls.length, 4);
  const reloaded = new CurrencyRatesClient(dataDir, { fetchImpl: client.fetchImpl });
  assert.equal((await reloaded.getCategory(undefined, undefined, { forceRefresh: true })).cached, true);
  unavailable = true;
  assert.equal((await reloaded.getCategory(undefined, undefined, { forceRefresh: true })).source, 'offline-fallback');
  await assert.rejects(reloaded.getSearchIndex(undefined, { forceRefresh: true }), /offline fixture/);
});

test('late 304s preserve the latest economy payloads and validators, keyed by the requested URL', async (t) => {
  const dataDir = fixture(t);
  const makeResponse = (index, name, etag) => jsonResponse(index
    ? { items: { Currency: [{ name }] } }
    : { lines: [{ id: 'fixture', primaryValue: 1 }], core: { primary: 'exalted', items: [{ id: 'fixture', name }] } }, { ETag: etag });

  for (const index of [false, true]) {
    let pending;
    let calls = 0;
    const client = new CurrencyRatesClient(dataDir, { fetchImpl: async (url, options) => {
      assert.equal(url.includes('/search?'), index);
      calls += 1;
      if (calls === 1) return makeResponse(index, 'Old', '"v1"');
      if (calls === 2) {
        assert.equal(options.headers['If-None-Match'], '"v1"');
        return new Promise((resolve) => { pending = resolve; });
      }
      if (calls === 3) {
        assert.equal(options.headers['If-None-Match'], '"v1"');
        return makeResponse(index, 'New', '"v2"');
      }
      assert.equal(options.headers['If-None-Match'], undefined, 'a different league URL must not send another league’s validator');
      return makeResponse(index, 'Other League', '"v3"');
    } });
    const query = (league = 'Fixture League', forceRefresh = false) => index
      ? client.getSearchIndex(league, { forceRefresh })
      : client.getCategory(league, 'Currency', { forceRefresh });
    const name = (result) => index ? result.Currency[0].name : result.rates[0].name;
    assert.equal(name(await query()), 'Old');
    const stale = query('Fixture League', true);
    assert.equal(name(await query('Fixture League', true)), 'New');
    pending(new Response(null, { status: 304, headers: { ETag: '"v1"' } }));
    assert.equal(name(await stale), 'New');
    assert.equal(name(await query()), 'New');
    assert.equal(name(await query('Fixture_League')), 'Other League');
  }
});

test('grounding metadata is reduced to bounded Google Search suggestions, with consistent renderer validation', () => {
  const google = 'https://www.google.com/search?q=PoE+2';
  const entryPoint = { searchEntryPoint: { renderedContent: `<a href="${google}">PoE &amp; 2</a><a href="https://example.com/search?q=PoE">Other Site</a><a href="${google}">Duplicate</a>` } };
  assert.deepEqual(searchEntryPointFromMetadata(entryPoint), { suggestions: [{ title: 'PoE & 2', uri: google }] });
  assert.equal(validatedLink(google, true), google);
  assert.equal(validatedLink('https://example.com/search?q=PoE', true), null);
  assert.equal(validatedLink('https://www.google.com/maps?q=PoE', true), null);
  assert.equal(validatedLink('https://example.com/reference'), 'https://example.com/reference');
  assert.equal(searchEntryPointFromMetadata({ searchEntryPoint: { renderedContent: ' '.repeat(256 * 1024 + 1) } }), null);
});

test('trade requests use the live app version and public contact URL', async (t) => {
  const dataDir = fixture(t);
  const oldFetch = global.fetch;
  t.after(() => { global.fetch = oldFetch; });
  let called = false;
  global.fetch = async (_url, options) => {
    called = true;
    assert.equal(options.headers['User-Agent'], `OAuth poe2-companion/${version} (contact: https://github.com/mistapitts/poe2-companion-public)`);
    return jsonResponse({ result: [] });
  };
  await new Poe2TradeClient(dataDir).getLeagues();
  assert.equal(called, true);
});

test('trade continuation reserves a page while loading, restores failures and preserves broadened search provenance', async (t) => {
  const client = new Poe2TradeClient(fixture(t));
  const params = { queryId: 'fixture1', ids: ['listing123'] };
  assert.equal(client._registerContinuation(params.queryId, {
    allowedIds: params.ids, usedRelaxedSearch: true, usedStatlessFallback: true,
  }), true);
  let rejectFetch;
  client._fetchJson = () => new Promise((_resolve, reject) => { rejectFetch = reject; });
  const inFlight = client.fetchMoreUpgradeListings(params);
  assert.equal((await client.fetchMoreUpgradeListings(params)).ok, false);
  rejectFetch(new Error('fixture offline'));
  await assert.rejects(inFlight, /fixture offline/);
  client._fetchJson = async () => ({});
  await assert.rejects(client.fetchMoreUpgradeListings(params), /invalid listing response/i);
  client._fetchJson = async () => ({ result: [{ id: 'listing123', item: { typeLine: 'Fixture Ring' }, listing: {} }] });
  const result = await client.fetchMoreUpgradeListings(params);
  assert.equal(result.ok, true);
  assert.equal(result.listings[0].relaxed, true);
  assert.equal(result.listings[0].statlessFallback, true);
  assert.equal((await client.fetchMoreUpgradeListings(params)).listings.length, 0);
});

test('trade pacing observes full server deadlines and checks for freshly extended waits', async (t) => {
  const client = new Poe2TradeClient(fixture(t));
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  client._updateRateLimitsFromHeaders(new Headers({
    'x-rate-limit-rules': 'ip', 'x-rate-limit-ip': '5:600:700', 'x-rate-limit-ip-state': '5:600:700',
  }));
  assert.equal(client.pacingUntil, now + 700_000);
  client.pacingUntil = now + 12_000;
  const waits = [];
  t.mock.method(global, 'setTimeout', (callback, delay) => {
    waits.push(delay);
    now += delay;
    if (waits.length === 1) client.pacingUntil = now + 8_000;
    queueMicrotask(callback);
  });
  await client._waitForRateLimit();
  assert.deepEqual(waits, [12_000, 8_000]);
  t.mock.method(global, 'fetch', async () => new Response(null, { status: 429, headers: { 'Retry-After': '600' } }));
  await assert.rejects(client._fetchJson('https://www.pathofexile.com/api/trade2/data/leagues'), {
    status: 429, retryAfterMs: 600_000,
  });
});

test('OpenAI chat turns off response storage and does not add store to other providers', async () => {
  for (const provider of ['openai', 'xai', 'openrouter', 'ollama']) {
    await callAiProvider({ provider, apiKey: 'synthetic', systemPrompt: 'system', userPrompt: 'question', fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body);
      assert.equal(body.store, provider === 'openai' ? false : undefined);
      return jsonResponse({ choices: [{ message: { content: 'fixture' } }] });
    } });
  }
});

test('legal callback blocks pre-acceptance API activity; encrypted Gemini BYOK works after acceptance with grounded metadata', async (t) => {
  const dataDir = fixture(t);
  const settingsPath = writeConfig(dataDir, {});
  let accepted = false;
  let providerCalls = 0;
  const suggestion = { title: 'Search suggestions', uri: 'https://www.google.com/search?q=PoE2' };
  const entryPoint = `<div class="fixture"><a href="${suggestion.uri}">${suggestion.title}</a></div>`;
  const source = { title: 'Reference', uri: 'https://example.com/reference' };
  const { server } = createLocalHubServer({
    dataDir,
    watchAnswers: false,
    safeStorage: mockSafeStorage(),
    currencyClient: { getRates: async () => ({ divineExaltedRate: 120 }) },
    tradeClient: { searchUpgradeListing: async () => ({ listings: [] }) },
    isLegalAccepted: () => accepted,
    fetchImpl: async (_url, options) => {
      providerCalls++;
      const body = JSON.parse(options.body);
      assert.ok(body.tools?.[0]?.google_search);
      const text = body.system_instruction.parts[0].text.includes('triage')
        ? '{"headline":"Fix defenses","recommendations":[{"title":"Resistances","detail":"Raise fire","actionTab":"lab"}]}'
        : 'Fixture answer';
      return jsonResponse({ candidates: [{ content: { parts: [{ text }] }, groundingMetadata: {
        searchEntryPoint: { renderedContent: entryPoint },
        groundingChunks: [{ web: source }, { web: { uri: 'javascript:bad()' } }, { web: { uri: 'https://user:password@example.com/' } }],
      } }] });
    },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  function post(route, body) {
    return fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  }
  for (const route of ['/api/campaign/sync', '/api/ask', '/api/providers/models', '/api/providers/test', '/api/agent/trade/search']) {
    assert.equal((await post(route, {})).status, 403);
  }
  assert.equal((await post('/api/settings', { legalAcceptance: { accepted: true } })).status, 403);
  assert.equal((await fetch(base + '/api/currency/rates')).status, 403);
  assert.equal(providerCalls, 0);
  accepted = true;
  const key = 'test-synthetic-gemini-secret';
  const saved = await post('/api/settings', { aiMode: 'api', aiProvider: 'gemini', apiKey: key, checkLocalKbFirst: false, goalTriageMode: 'api' }).then(r => r.json());
  assert.equal(saved.settings.keyStorageMode, 'encrypted');
  assert.equal(saved.settings.keyStatus.gemini.hasKey, true);
  assert.equal(JSON.stringify(saved).includes(key), false);
  assert.equal(fs.readFileSync(settingsPath, 'utf8').includes(key), false);
  const ask = await post('/api/ask', { question: 'Fixture question' }).then(r => r.json());
  assert.equal(ask.ok, true);
  assert.deepEqual(ask.sources, [source]);
  assert.deepEqual(ask.searchEntryPoint, { suggestions: [suggestion] });
  const build = parsePobXml('<PathOfBuilding2><Build level="60" className="Huntress" ascendClassName="Amazon"><PlayerStat stat="Life" value="1200"/></Build><Tree/><Skills/><Items activeItemSet="1"><Item id="1">Rarity: RARE\nFixture Boots\nTrimmed Greaves\n+25% to Fire Resistance</Item><ItemSet id="1"><Slot name="Boots" itemId="1"/></ItemSet></Items></PathOfBuilding2>', { characterNameHint: 'Fixture' });
  const buildAsk = await post('/api/build/ask', { build, question: 'Fixture' }).then(r => r.json());
  assert.equal(buildAsk.ok, true);
  assert.deepEqual(buildAsk.searchEntryPoint, { suggestions: [suggestion] });
  const triage = await post('/api/build/goal-triage', { build }).then(r => r.json());
  assert.equal(triage.ok, true);
  assert.deepEqual(triage.searchEntryPoint, { suggestions: [suggestion] });
  const coach = await post('/api/build/chat', { build, question: 'Fixture coaching question' }).then(r => r.json());
  assert.equal(coach.ok, true);
  assert.deepEqual(coach.searchEntryPoint, { suggestions: [suggestion] });
  const advise = await post('/api/build/advise', { build }).then(r => r.json());
  assert.equal(advise.ok, true);
  assert.deepEqual(advise.searchEntryPoint, { suggestions: [suggestion] });
  assert.equal(providerCalls, 5);
});

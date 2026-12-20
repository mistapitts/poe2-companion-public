const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createConfigStore } = require('../hub/config');
const { createLocalHubServer } = require('../hub/server');
const { callAiProvider } = require('../hub/providers');
const { CurrencyRatesClient } = require('../hub/currency');
const { Poe2TradeClient } = require('../hub/trade');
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
  const entryPoint = '<div class="fixture">Search suggestions</div>';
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
  assert.deepEqual(ask.searchEntryPoint, { renderedContent: entryPoint });
  const build = parsePobXml('<PathOfBuilding2><Build level="60" className="Huntress" ascendClassName="Amazon"><PlayerStat stat="Life" value="1200"/></Build><Tree/><Skills/><Items/></PathOfBuilding2>', { characterNameHint: 'Fixture' });
  const buildAsk = await post('/api/build/ask', { build, question: 'Fixture' }).then(r => r.json());
  assert.equal(buildAsk.ok, true);
  assert.deepEqual(buildAsk.searchEntryPoint, { renderedContent: entryPoint });
  const triage = await post('/api/build/goal-triage', { build }).then(r => r.json());
  assert.equal(triage.ok, true);
  assert.deepEqual(triage.searchEntryPoint, { renderedContent: entryPoint });
  const coach = await post('/api/build/chat', { build, question: 'Fixture coaching question' }).then(r => r.json());
  assert.equal(coach.ok, true);
  assert.deepEqual(coach.searchEntryPoint, { renderedContent: entryPoint });
  const advise = await post('/api/build/advise', { build }).then(r => r.json());
  assert.equal(advise.ok, true);
  assert.deepEqual(advise.searchEntryPoint, { renderedContent: entryPoint });
  assert.equal(providerCalls, 5);
});

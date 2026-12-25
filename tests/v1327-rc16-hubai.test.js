'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
require('./helpers/isolated-env');
const { callAiProvider, fetchAvailableModels, filterOpenAiChatModels, PROVIDERS, OPENAI_TRANSCRIBE_MODEL, OPENAI_LIVE_TRANSCRIBE_MODEL } = require('../hub/providers');
const { createConfigStore, loadConfig, saveConfig, toPublicConfig } = require('../hub/config');
const { answerQuestion, consolidateBuildMemory, runPublicModelCouncil } = require('../hub/ai');
const { normalizeCharacterMemory, applyMemoryOps, applyCoreProfilePatch, formatMandatoryMemoryBlock } = require('../hub/coach-memory');
const { KnowledgeBase } = require('../hub/kb');
const { createLocalHubServer } = require('../hub/server');

const REPO = path.resolve(__dirname, '..');
const SEARCH_NOTICE = 'This answer was made without web search, because Google refused the search.';
const tempDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-rc16-hubai-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const reply = (body, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
const chatReply = (content, extra = {}) => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content }, ...extra }] });
const geminiReply = (...texts) => ({ candidates: [{ finishReason: 'STOP', content: { parts: texts.map((text) => ({ text })) } }] });

/** A fake internet: `answer(call, number)` gives each reply, `calls` lists what was sent. */
function fakeNet(answer) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    init.signal?.throwIfAborted();
    const call = { url: String(url), body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body };
    calls.push(call);
    return answer(call, calls.length);
  };
  return { calls, fetchImpl };
}

const emptyKb = { selectAutoAnswerHits: () => [], formatContext: () => '' };
const cfgFor = (provider, extra = {}) => ({ aiMode: 'api', aiProvider: provider, apiKeys: { [provider]: 'test-key' }, aiModels: {}, ...extra });
const ask = (provider, net, input = {}) => answerQuestion({ question: 'What does Chill do?', kb: emptyKb, cfg: cfgFor(provider), fetchImpl: net.fetchImpl, ...input });

async function startHub(t, settings, fetchImpl) {
  const dir = tempDir(t);
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir);
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ agentInboxDir: path.join(dir, 'inbox'), checkLocalKbFirst: false, ...settings }));
  const hub = createLocalHubServer({ dataDir, watchAnswers: false, fetchImpl });
  await new Promise((resolve) => hub.server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { hub.server.closeAllConnections(); hub.server.close(resolve); }));
  return async (route, body) => {
    const res = await fetch(`http://127.0.0.1:${hub.server.address().port}${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// AI providers
// ---------------------------------------------------------------------------------------------------------------------

const QUOTA_USED_UP = { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'You exceeded your current quota, please check your plan and billing details. For more information, head to: https://ai.google.dev/gemini-api/docs/rate-limits.' } };
const SEARCH_REFUSALS = [
  [429, QUOTA_USED_UP],
  [429, { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_search_requests, limit: 20\nPlease retry in 34.1s.' } }],
  [429, { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-3.5-flash-lite' } }],
  [400, { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'Search Grounding is not supported.' } }],
  [403, { error: { code: 403, status: 'PERMISSION_DENIED', message: 'The google_search tool is not available on the free tier.' } }],
];

test('RC16 Gemini: when Google refuses the web search, the question is answered once more without it, and the player is told', async (t) => {
  for (const [status, refusal] of SEARCH_REFUSALS) {
    const net = fakeNet((call) => (call.body.tools ? reply(refusal, status) : reply(geminiReply('Chill slows.'))));
    const post = await startHub(t, { aiMode: 'api', aiProvider: 'gemini', apiKeys: { gemini: 'free-key' } }, net.fetchImpl);
    const res = await post('/api/ask', { question: 'What does Chill do?' });
    assert.equal(res.status, 200, res.body.error);
    assert.equal(res.body.answer, `Chill slows.\n\n> ${SEARCH_NOTICE}`);
    assert.equal(res.body.tldr, 'Chill slows.');
    assert.deepEqual(net.calls.map((call) => Boolean(call.body.tools)), [true, false]);
  }
  const net = fakeNet((call) => (call.body.tools ? reply(QUOTA_USED_UP, 429) : reply(geminiReply('{"answer":"Take Heart of Ice."}'))));
  const council = await runPublicModelCouncil({ cfg: cfgFor('gemini', { modelCouncil: { slotCount: 1, slots: [{ provider: 'gemini', model: 'gemini-3.5-flash-lite' }] } }), systemPrompt: 's', userPrompt: 'u', expectJson: true, fetchImpl: net.fetchImpl });
  assert.equal(council.text, '{"answer":"Take Heart of Ice."}');
  assert.equal(council.arbiterFallbackNotice, SEARCH_NOTICE);
});

test('RC16 Gemini: a wrong key, a normal rate limit, a blocked prompt or a busy server is not asked twice', async () => {
  const single = [
    [400, { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.', details: [{ reason: 'API_KEY_INVALID' }] } }],
    [403, { error: { code: 403, status: 'PERMISSION_DENIED', message: 'Your project has been denied access.' } }],
    [429, { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'You exceeded your current quota. Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 15\nPlease retry in 34.1s.' } }],
    [429, { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Quota used up.', details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '20s' }] } }],
    [429, 'Too Many Requests'],
    [503, { error: { code: 503, status: 'UNAVAILABLE', message: 'The model is overloaded.' } }],
    [200, { promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } }],
  ];
  for (const [status, body] of single) {
    const net = fakeNet(() => reply(body, status));
    await assert.rejects(ask('gemini', net), status === 200 ? /refused to answer/ : new RegExp(`HTTP ${status}`));
    assert.equal(net.calls.length, 1, JSON.stringify(body));
  }
  const off = fakeNet(() => reply(QUOTA_USED_UP, 429));
  await assert.rejects(ask('gemini', off, { cfg: cfgFor('gemini', { geminiSearchGrounding: false }) }), /HTTP 429/);
  assert.equal(off.calls.length, 1, 'Nothing to leave out when the search is switched off');
  const both = fakeNet(() => reply(QUOTA_USED_UP, 429));
  await assert.rejects(ask('gemini', both), /HTTP 429/);
  assert.equal(both.calls.length, 2, 'One retry, not more');
});

test('RC16 Gemini: a reply in several parts is one text', async () => {
  const net = fakeNet(() => reply(geminiReply('{"recommendedOption":"A","why":"cap', 'ped resistances"}')));
  const out = await callAiProvider({ provider: 'gemini', apiKey: 'k', systemPrompt: 's', userPrompt: 'u', fetchImpl: net.fetchImpl });
  assert.deepEqual(JSON.parse(out.text), { recommendedOption: 'A', why: 'capped resistances' });
});

test('RC16 an error or an empty text inside a successful reply is an error, not an answer', async () => {
  const cases = [
    ['openrouter', { error: { code: 429, message: 'Rate limit exceeded: free-models-per-day' } }, /OpenRouter.*free-models-per-day/],
    ['openrouter', chatReply('Chill slows enemies by', { finish_reason: 'error', error: { code: 502, message: 'Provider disconnected' } }), /Provider disconnected/],
    ['openrouter', chatReply('Chill slows enemies by', { finish_reason: 'error' }), /could not finish the answer/],
    ['ollama', { error: 'model requires more system memory' }, /more system memory/],
    ['openai', chatReply(''), /sent an empty answer/],
    ['gemini', { candidates: [{ finishReason: 'STOP' }] }, /sent an empty answer/],
    ['anthropic', '<html>gateway</html>', /damaged or cut off/],
  ];
  for (const [provider, body, expected] of cases) await assert.rejects(ask(provider, fakeNet(() => reply(body))), expected);
  const cut = await ask('openai', fakeNet(() => reply(chatReply('Chill slows', { finish_reason: 'length' }))));
  assert.match(cut.answer, /^Chill slows\n\n> ⚠ \*The answer was cut off and may be incomplete/);
});

test('Public Ask handles Claude cutoff, empty replies and valid text beside a tool block', async () => {
  const got = (content, stop_reason) => fakeNet(() => reply({ content, stop_reason }));
  const advice = [{ type: 'text', text: 'Chill slows enemies.' }];
  const cut = await ask('anthropic', got(advice, 'max_tokens'));
  assert.match(cut.answer, /^Chill slows enemies\.[\s\S]+cut off/);
  const valid = await ask('anthropic', got([...advice, { type: 'tool_use', id: 'fixture', name: 'fixture' }], 'tool_use'));
  assert.equal(valid.answer, 'Chill slows enemies.');
  await assert.rejects(ask('anthropic', got([], 'end_turn')), /Anthropic.*sent an empty answer/);
});

test('RC16 local AI: the address works in every usual spelling, and a stopped server is named', async () => {
  const seen = async (baseUrl) => {
    const net = fakeNet((call) => reply(/\/models$/.test(call.url) ? { data: [{ id: 'llama3.2' }] } : chatReply('ok')));
    await callAiProvider({ provider: 'ollama', baseUrl, systemPrompt: 's', userPrompt: 'u', fetchImpl: net.fetchImpl });
    await fetchAvailableModels({ provider: 'ollama', baseUrl, fetchImpl: net.fetchImpl });
    return net.calls.map((call) => call.url);
  };
  for (const typed of ['http://127.0.0.1:11434/v1', 'http://127.0.0.1:11434', 'http://127.0.0.1:11434/', '127.0.0.1:11434', 'http://127.0.0.1:11434/api', 'http://127.0.0.1:11434/v1/chat/completions', '']) {
    assert.deepEqual(await seen(typed), ['http://127.0.0.1:11434/v1/chat/completions', 'http://127.0.0.1:11434/v1/models', 'http://127.0.0.1:11434/api/tags'], typed);
  }
  assert.equal((await seen('https://my-server.example/openai/v2'))[0], 'https://my-server.example/openai/v2/chat/completions', 'Another path is taken as it is');
  assert.equal((await seen('http://localhost:3000/api'))[0], 'http://localhost:3000/v1/chat/completions', 'Ollama can use another port');

  const stopped = http.createServer();
  await new Promise((resolve) => stopped.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${stopped.address().port}`;
  await new Promise((resolve) => stopped.close(resolve));
  const named = new RegExp(`local AI server at ${baseUrl}/v1\\. Make sure Ollama or LM Studio is running`);
  await assert.rejects(callAiProvider({ provider: 'ollama', baseUrl, systemPrompt: 's', userPrompt: 'u' }), named);
  await assert.rejects(fetchAvailableModels({ provider: 'ollama', baseUrl }), named);
  await assert.rejects(ask('anthropic', { fetchImpl: async () => { throw new TypeError('fetch failed'); } }), /Could not get a reply from Anthropic.*internet connection/);
});

test('RC16 a slow model is waited for longer than Node waits by itself', async (t) => {
  const server = http.createServer((req, res) => { setTimeout(() => res.end(JSON.stringify(chatReply('Done.'))), 3000); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  void Response;
  const key = Symbol.for('undici.globalDispatcher.1');
  const usual = globalThis[key];
  // Node's own limit of five minutes, shortened to one second.
  globalThis[key] = new usual.constructor({ headersTimeout: 1000 });
  t.after(() => { globalThis[key] = usual; });
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  await assert.rejects(fetch(baseUrl), /fetch failed/, 'The shortened limit works');
  const out = await callAiProvider({ provider: 'ollama', baseUrl, systemPrompt: 's', userPrompt: 'u' });
  assert.equal(out.text, 'Done.');
});

test('RC16 Model Council: a model may take as long as a slow one needs', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let finish;
  const slow = new Promise((resolve) => { finish = resolve; });
  const net = fakeNet((call) => (call.url.includes('anthropic') ? slow.then(() => reply({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Specialist view' }] })) : reply(chatReply('Final'))));
  const running = runPublicModelCouncil({
    cfg: { apiKeys: { openai: 'k', anthropic: 'k' }, modelCouncil: { slotCount: 2, arbiterSlotIndex: 0, slots: [{ provider: 'openai', model: 'gpt-5.4-mini' }, { provider: 'anthropic', model: 'claude-sonnet-5-6' }] } },
    systemPrompt: 's', userPrompt: 'u', fetchImpl: net.fetchImpl,
  });
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(4 * 60_000);
  finish();
  const out = await running;
  assert.deepEqual(out.failedStages, []);
  assert.match(net.calls.at(-1).body.messages[1].content, /Specialist view/);
});

test('RC16 OpenRouter: a small balance gets a shorter reply instead of a refusal', async () => {
  for (const [message, expected] of [['You requested up to 65536 tokens, but can only afford 2100.', 2100], ['Insufficient credits.', 4096]]) {
    const net = fakeNet((call) => (call.body.max_tokens ? reply(chatReply('Chill slows.')) : reply({ error: { code: 402, message } }, 402)));
    assert.equal((await ask('openrouter', net)).answer, 'Chill slows.');
    assert.deepEqual(net.calls.map((call) => call.body.max_tokens), [undefined, expected]);
  }
  const broke = fakeNet(() => reply({ error: { code: 402, message: 'You requested up to 65536 tokens, but can only afford 12.' } }, 402));
  await assert.rejects(ask('openrouter', broke), /HTTP 402/);
  assert.equal(broke.calls.length, 1);
});

test('RC16 the OpenAI list offers fine-tuned chat models and leaves out models that cannot chat here', () => {
  const offered = ['gpt-5.4-mini', 'gpt-6.2-sol', 'o3', 'chatgpt-4o-latest', 'ft:gpt-4.1-mini-2025-04-14:my-org:image-helper:abc123'];
  const hidden = ['gpt-5-codex', 'gpt-5.1-codex-max', 'gpt-5-pro', 'o3-pro', 'o3-deep-research', 'gpt-4o-search-preview', 'gpt-3.5-turbo-instruct', 'gpt-audio', 'gpt-live-transcribe', 'gpt-transcribe', 'gpt-image-1', 'ft:davinci-002:my-org::x', 'text-embedding-3-small'];
  assert.deepEqual(filterOpenAiChatModels([...offered, ...hidden].map((id) => ({ id }))).map((m) => m.id).sort(), [...offered].sort());
});

test('RC16 Grok: the retired default moves to a current model, a model the player picked stays', (t) => {
  const file = path.join(tempDir(t), 'settings.json');
  const load = (settings) => { fs.writeFileSync(file, JSON.stringify(settings)); return loadConfig(file); };
  assert.equal(PROVIDERS.xai.defaultModel, 'grok-4.3');
  const old = load({ aiProvider: 'xai', aiModels: { xai: 'grok-3-mini' }, aiFeatureOverrides: { buildCoach: { model: 'grok-3-mini', provider: 'xai' } }, modelCouncil: { slots: [{ provider: 'xai', model: 'grok-3-mini' }] } });
  assert.deepEqual([old.aiModels.xai, old.aiFeatureOverrides.buildCoach.model, old.modelCouncil.slots[0].model], ['grok-4.3', 'grok-4.3', 'grok-4.3']);
  for (const picked of ['grok-4.7', 'grok-4.5', 'grok-4.20-0309-non-reasoning', 'grok-4.7-latest']) assert.equal(load({ aiModels: { xai: picked } }).aiModels.xai, picked);
});

// ---------------------------------------------------------------------------------------------------------------------
// Voice
// ---------------------------------------------------------------------------------------------------------------------

const CLIP = Buffer.from('a recording').toString('base64');

test('RC16 voice: recordings go to the current OpenAI model in the documented form', async () => {
  const net = fakeNet((call) => (/transcriptions/.test(call.url) ? reply({ text: 'What does Chill do?' }) : reply(chatReply('It slows.'))));
  const out = await ask('openai', net, { question: '', audioBase64: CLIP });
  assert.equal(out.transcript, 'What does Chill do?');
  const form = net.calls[0].body;
  assert.deepEqual([form.get('model'), form.get('response_format'), form.has('language')], ['gpt-transcribe', 'json', false]);
  assert.deepEqual([OPENAI_TRANSCRIBE_MODEL, OPENAI_LIVE_TRANSCRIBE_MODEL], ['gpt-transcribe', 'gpt-live-transcribe']);
});

test('RC16 voice: a recording without words costs no answer, and with typed text the player hears that it was empty', async () => {
  const net = () => fakeNet((call) => (/transcriptions/.test(call.url) ? reply({ text: ' ' }) : reply(chatReply('It slows.'))));
  const silent = net();
  await assert.rejects(ask('openai', silent, { question: '', itemText: 'Rarity: Rare', audioBase64: CLIP }), /No words were heard in the recording/);
  assert.equal(silent.calls.length, 1);
  const typed = await ask('openai', net(), { audioBase64: CLIP });
  assert.equal(typed.answer, 'It slows.\n\n> No words were heard in your voice clip. Only your typed question was answered.');
});

test('RC16 voice: a provider that cannot listen says that the clip was left out', async () => {
  for (const provider of ['anthropic', 'xai', 'openrouter', 'ollama']) {
    const net = fakeNet(() => reply({ ...chatReply('It slows.'), content: [{ type: 'text', text: 'It slows.' }] }));
    const out = await ask(provider, net, { audioBase64: CLIP });
    assert.equal(out.answer, `It slows.\n\n> Your voice clip was left out, because ${PROVIDERS[provider].name} cannot listen to recordings. Only your typed question was answered.`);
    assert.equal((await ask(provider, net)).answer, 'It slows.');
  }
});

test('RC16 a cancelled question starts no further provider call', async () => {
  const after = async (provider, firstReply, input) => {
    const controller = new AbortController();
    const calls = [];
    // Real networks notice an abort late: the reply that was on its way still arrives.
    const fetchImpl = async (url) => { calls.push(String(url)); controller.abort(); return firstReply(); };
    await assert.rejects(ask(provider, { fetchImpl }, { ...input, signal: controller.signal }), { name: 'AbortError' });
    return calls.length;
  };
  assert.equal(await after('openai', () => reply({ text: 'What does Chill do?' }), { question: '', audioBase64: CLIP }), 1);
  assert.equal(await after('gemini', () => reply(QUOTA_USED_UP, 429)), 1);
  assert.equal(await after('openrouter', () => reply({ error: { message: 'can only afford 3000' } }, 402)), 1);
  const early = fakeNet(() => reply(chatReply('late')));
  await assert.rejects(ask('openai', early, { signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.equal(early.calls.length, 0);
});

// ---------------------------------------------------------------------------------------------------------------------
// Settings file
// ---------------------------------------------------------------------------------------------------------------------

const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (text) => Buffer.from(`sealed:${[...text].reverse().join('')}`),
  decryptString: (buffer) => [...String(buffer).replace(/^sealed:/, '')].reverse().join(''),
};
/** Makes reading one file fail the way a virus scanner or backup program does. */
function lockFile(t, file) {
  const real = fs.readFileSync;
  const lock = { on: false, tries: 0, until: Infinity };
  t.mock.method(fs, 'readFileSync', (target, ...rest) => {
    if (lock.on && path.resolve(String(target)) === path.resolve(file)) {
      lock.tries += 1;
      if (lock.tries <= lock.until) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    }
    return real(target, ...rest);
  });
  return lock;
}

for (const [mode, storage] of [['encrypted keys', safeStorage], ['the standalone hub', undefined]]) {
  test(`RC16 settings (${mode}): a file that cannot be read right now is never overwritten, and the session keeps its settings`, (t) => {
    const file = path.join(tempDir(t), 'settings.json');
    const store = createConfigStore(file, storage);
    store.save({ aiMode: 'api', aiProvider: 'openai', apiKey: 'sk-first', agentInboxDir: 'D:\\Inbox', poe2League: 'Standard' });
    const before = fs.readFileSync(file, 'utf8');
    if (storage) assert.ok(!before.includes('sk-first'));
    const lock = lockFile(t, file);

    lock.on = true;
    const during = store.load();
    assert.deepEqual([during.aiProvider, during.apiKeys.openai, during.agentInboxDir, during.poe2League], ['openai', 'sk-first', 'D:\\Inbox', 'Standard']);
    assert.throws(() => store.save({ goalTriageMode: 'api' }), { code: 'EBUSY' });
    const fresh = createConfigStore(file, storage);
    assert.equal(fresh.load().aiProvider, 'gemini', 'Nothing is known yet at the start');
    assert.throws(() => fresh.save({ goalTriageMode: 'api' }), { code: 'EBUSY' });
    assert.throws(() => saveConfig({ goalTriageMode: 'api' }, file), { code: 'EBUSY' });
    lock.on = false;
    assert.equal(fs.readFileSync(file, 'utf8'), before);

    for (const current of [store, fresh]) {
      const saved = current.save({ goalTriageMode: 'api' });
      assert.deepEqual([saved.aiProvider, saved.apiKeys.openai, saved.agentInboxDir, saved.goalTriageMode], ['openai', 'sk-first', 'D:\\Inbox', 'api']);
    }
    assert.equal(createConfigStore(file, storage).load().apiKeys.openai, 'sk-first');
  });
}

test('RC16 settings: only a league the player chose is saved, so that a later version can start with the next one', (t) => {
  const file = path.join(tempDir(t), 'settings.json');
  const league = () => JSON.parse(fs.readFileSync(file, 'utf8')).poe2League;
  const { poe2League: current } = loadConfig('');
  fs.writeFileSync(file, JSON.stringify({ aiProvider: 'openai', poe2League: current }));
  for (const storage of [safeStorage, undefined]) {
    const store = createConfigStore(file, storage);
    assert.equal(store.save({ goalTriageMode: 'api' }).poe2League, current);
    assert.equal(league(), undefined, 'RC15 wrote its own default into the file with every save');
    assert.equal(createConfigStore(file, storage).load().poe2League, current);
    store.save({ poe2League: 'Standard' });
    store.save({ goalTriageMode: 'math' });
    assert.deepEqual([league(), createConfigStore(file, storage).load().poe2League], ['Standard', 'Standard']);
    store.save({ poe2League: current });
    assert.equal(league(), undefined);
  }
});

test('RC16 settings: a file that is held only for a moment at the start is waited for', (t) => {
  const file = path.join(tempDir(t), 'settings.json');
  createConfigStore(file, safeStorage).save({ aiProvider: 'openai', apiKey: 'sk-first' });
  const lock = lockFile(t, file);
  Object.assign(lock, { on: true, until: 3 });
  assert.equal(createConfigStore(file, safeStorage).load().apiKeys.openai, 'sk-first');
});

test('RC16 settings: a broken file is kept as a copy before anything new is written, a missing one is simply new', (t) => {
  for (const broken of ['{"aiProvider":"openai","encryptedApiKeys":{"openai":"c2VhbGVk"', '', '[]', '{"aiModels":{},"agentFeatureInboxes":']) {
    const dir = tempDir(t);
    const file = path.join(dir, 'settings.json');
    const store = createConfigStore(file, safeStorage);
    store.save({ aiProvider: 'openai', apiKey: 'sk-first', poe2League: 'Standard' });
    assert.deepEqual(fs.readdirSync(dir), ['settings.json']);
    fs.writeFileSync(file, broken);
    assert.equal(store.load().apiKeys.openai, 'sk-first', 'The running app still knows its settings');
    assert.equal(fs.readFileSync(file, 'utf8'), broken, 'Reading changes nothing');
    store.save({ goalTriageMode: 'api' });
    store.save({ goalTriageMode: 'math' });
    const copies = fs.readdirSync(dir).filter((name) => name !== 'settings.json');
    assert.equal(copies.length, 1);
    assert.match(copies[0], /^settings\.json\.broken-\d+$/);
    assert.equal(fs.readFileSync(path.join(dir, copies[0]), 'utf8'), broken);
    const next = createConfigStore(file, safeStorage).load();
    assert.deepEqual([next.apiKeys.openai, next.poe2League], ['sk-first', 'Standard']);
    assert.ok(!fs.readFileSync(file, 'utf8').includes('sk-first'));
  }
});

test('RC16 settings: a key from the environment that the player removed stays removed until a new one is entered', (t) => {
  process.env.POE2_ALLOW_ENV_KEYS = '1';
  process.env.OPENAI_API_KEY = 'sk-from-environment';
  t.after(() => { delete process.env.POE2_ALLOW_ENV_KEYS; delete process.env.OPENAI_API_KEY; });
  const file = path.join(tempDir(t), 'settings.json');
  const open = () => createConfigStore(file, safeStorage);
  assert.equal(open().load().apiKeys.openai, 'sk-from-environment');
  open().save({ apiKeys: { openai: '' } });
  const status = toPublicConfig(open().load());
  assert.deepEqual([status.keyStatus.openai.hasKey, status.keyStorageMode], [false, 'encrypted']);
  open().save({ poe2League: 'Standard' });
  assert.equal(open().load().apiKeys.openai, '');
  open().save({ apiKeys: { openai: 'sk-entered' } });
  assert.equal(open().load().apiKeys.openai, 'sk-entered');
});

// ---------------------------------------------------------------------------------------------------------------------
// Knowledge Base
// ---------------------------------------------------------------------------------------------------------------------

function openKb(t, { bundled = {} } = {}) {
  const dir = tempDir(t);
  const notes = path.join(dir, 'notes.md');
  let kbDir = path.join(REPO, 'kb');
  if (Object.keys(bundled).length) {
    kbDir = path.join(dir, 'kb');
    fs.mkdirSync(kbDir);
    fs.writeFileSync(path.join(kbDir, 'manifest.json'), JSON.stringify({ files: Object.keys(bundled) }));
    for (const [name, text] of Object.entries(bundled)) fs.writeFileSync(path.join(kbDir, name), text);
  }
  return { kb: new KnowledgeBase(kbDir, notes), notes, reopen: () => new KnowledgeBase(kbDir, notes) };
}
const instant = (kb, question, options) => { const hits = kb.selectAutoAnswerHits(question, options); return hits.length ? kb.formatAutoAnswerResponse(hits, question) : null; };

test('RC16 Knowledge Base: a list of Acts without commas is a list, a number of points is not an Act', (t) => {
  const { kb } = openKb(t);
  const acts = (question) => kb.selectAutoAnswerHits(question).map((hit) => hit.heading.match(/^Act \d/)[0]);
  assert.deepEqual(acts('permanent buffs act 1 2 3'), ['Act 1', 'Act 2', 'Act 3', 'Act 3']);
  assert.deepEqual(acts('act 1 2 permanent buffs'), ['Act 1', 'Act 2']);
  assert.deepEqual(acts('act 1 2 weapon set passive points'), ['Act 1']);
  assert.deepEqual(acts('Act 3 +2 passive points'), acts('Act 3 passive points +2'));
});

test('RC16 Knowledge Base: the short answer names the rewards that were asked for, not a note about what gives none', (t) => {
  const answer = instant(openKb(t).kb, "Where do I get Act 4's +2 weapon-set passive points?");
  assert.match(answer.tldr, /Trial of the Ancestors.*Journey's End/);
  assert.doesNotMatch(answer.tldr, /Shark Fin/);
});

test('RC16 Knowledge Base: the short answer is never a storage line', (t) => {
  const { kb } = openKb(t);
  kb.publishEntry({ title: 'Chaos Inoculation basics', zone: 'Endgame', tags: ['agent-answer'], sourceQuestionId: 'q_ci', answerRevision: 2, characterName: 'Hero', body: 'Chaos Inoculation sets Life to 1 and makes you immune to Chaos damage.' });
  kb.publishEntry({ title: 'Clearfell Encampment vendors', zone: 'Clearfell Encampment', body: '**TL;DR:** Una sells wands.\n\n* Renly sells weapons.' });
  assert.equal(instant(kb, 'Chaos Inoculation basics', { characterName: 'Hero' }).tldr, 'Chaos Inoculation sets Life to 1 and makes you immune to Chaos damage.');
  assert.equal(instant(kb, 'Clearfell Encampment vendors').tldr, 'Una sells wands.');
});

test('RC16 Knowledge Base: a note about two Acts answers for the Act that its line names', (t) => {
  const separate = openKb(t, { bundled: { 'buffs.md': '## Act 5 - Oriath Permanent Buffs\nTags: act 5\n- **The Cisterns:** +5% Increased Maximum Life (Permanent).\n\n## Act 6 - Dreams Permanent Buffs\nTags: act 6\n- **Den of Pleasure:** +2 Weapon Set Passive Skill Points.\n' } }).kb;
  const combined = openKb(t, { bundled: { 'buffs.md': '## Act 5 & Act 6 Permanent Buffs\nTags: act 5, act 6\n### Act 5\n- **The Cisterns:** +5% Increased Maximum Life (Permanent).\n### Act 6\n- **Den of Pleasure:** +2 Weapon Set Passive Skill Points.\n' } }).kb;
  const unnamed = openKb(t, { bundled: { 'buffs.md': '## Act 5 & Act 6 Permanent Buffs\nTags: act 5, act 6\n- **The Cisterns:** +5% Increased Maximum Life (Permanent).\n' } }).kb;
  for (const kb of [separate, combined]) {
    assert.match(instant(kb, 'Where do I get permanent Life in Act 5?').tldr, /Cisterns/);
    assert.equal(instant(kb, 'Where do I get permanent Life in Act 6?'), null);
  }
  assert.equal(instant(unnamed, 'Where do I get permanent Life in Act 6?'), null);
  assert.ok(instant(combined, 'What are the permanent buffs in Act 6?'));
});

test('RC16 Knowledge Base: the note about the endgame does not answer for an Act of the campaign', (t) => {
  const kb = new KnowledgeBase(path.join(REPO, 'kb'), path.join(tempDir(t), 'personal_notes.md'));
  assert.match(instant(kb, 'Where do I get permanent maximum Spirit in Act 3?').tldr, /Gemrot Skull/);
  for (const question of ['Where do I get permanent maximum Spirit in Act 2?', 'permanent maximum life in act 4', 'Where do I get a passive skill point in Act 1?']) {
    assert.doesNotMatch(instant(kb, question)?.answer || '', /Boon/, question);
  }
  assert.deepEqual(instant(kb, 'permanent maximum spirit locations').kbCitations.map((heading) => heading.slice(0, 5)), ['Act 1', 'Act 3', 'Act 5', 'Endga']);
  assert.match(instant(kb, 'expedition boon passive point').tldr, /Olroth/);
});

test('RC16 Knowledge Base: the short answer to a question for the total is the total', (t) => {
  const kb = new KnowledgeBase(path.join(REPO, 'kb'), path.join(tempDir(t), 'personal_notes.md'));
  for (const question of ['How many passive skill points are in the campaign?', 'total passive skill points in campaign']) assert.match(instant(kb, question).tldr, /Acts 1\u20136 is 24/, question);
  assert.equal(instant(kb, 'all quest passive skill points').kbCitations.length, 6, 'Every Act has some');
});

test('RC16 Knowledge Base: a note does not answer the opposite question', (t) => {
  // [saved question, same question in other words, opposite question]
  const rows = [
    ['How do I level a Witch without minions?', 'How do I level a Witch with no minions?', 'How do I level a Witch with minions?'],
    ['How do I level a Witch with minions?', 'level a Witch with minions', 'How do I level a Witch without minions?'],
    ['How do I switch from Spark to Comet?', 'How do I switch to Comet from Spark?', 'How do I switch from Comet to Spark?'],
    ['How do I turn off item labels on controller?', 'How can I turn item labels off on controller?', 'How do I turn on item labels on controller?'],
    ['Does Ignite come before Shock?', 'Does Ignite come before Shock', 'Does Shock come before Ignite?'],
    ['Is Spark better than Comet for mapping?', 'is Spark better than Comet for mapping', 'Is Comet better than Spark for mapping?'],
    ['How does Life to Energy Shield conversion work?', 'Life to Energy Shield conversion', 'How does Energy Shield to Life conversion work?'],
  ];
  for (const [saved, same, opposite] of rows) {
    const { kb } = openKb(t);
    kb.publishEntry({ title: saved, body: '**TL;DR:** The saved answer.\n- Details.' });
    assert.equal(instant(kb, same)?.tldr, 'The saved answer.', same);
    assert.notEqual(instant(kb, opposite)?.tldr, 'The saved answer.', opposite);
  }
});

test('RC16 Knowledge Base: the later of two answers with one title counts, also in what the AI is told', (t) => {
  const { kb, notes, reopen } = openKb(t);
  // As older versions saved an answer and its correction.
  fs.writeFileSync(notes, '## Chill slow effect\n- **Tags:** agent-answer\n- **Saved:** 2026-11-01\n\n- Chill slow effect is 10% on enemies.\n');
  const old = reopen();
  old.publishEntry({ title: 'Chill slow effect', body: '- Chill slow effect is 30%.', sourceQuestionId: 'q_1', answerRevision: 2 });
  kb.publishEntry({ title: 'Freeze buildup', body: '- Freeze buildup is lower on bosses.' });
  for (const current of [old, reopen()]) {
    assert.equal(instant(current, 'Chill slow effect')?.tldr, 'Chill slow effect is 30%.');
    assert.equal(instant(current, 'Chill slow effect on enemies'), null, 'The correction says nothing about enemies, and the old answer is over');
    assert.match(current.formatContext('Chill slow effect on enemies'), /30%/);
    assert.doesNotMatch(current.formatContext('Chill slow effect on enemies'), /10% on enemies/);
    assert.doesNotMatch(current.formatContext('Chill slow effect on enemies', { maxSections: 1 }), /10% on enemies/, 'Also when the correction itself is not among the best hits');
    assert.equal(current.listAll().filter((note) => note.heading === 'Chill slow effect').length, 2, 'Both stay in the list');
  }
});

test('RC16 Knowledge Base: an answer about one character is an instant answer for that character only', async (t) => {
  const { kb, reopen } = openKb(t);
  const title = 'Best way to cap resistances';
  const created = kb.publishEntry({ title, characterName: 'Hero', body: '**TL;DR:** Swap the belt.\n- **Character:** any other word' });
  assert.equal(created.characterName, 'Hero');
  assert.equal(kb.publishEntry({ title: 'Stun threshold basics', body: '- **Character:** Mage\n- Stun threshold comes from Life.' }).characterName, undefined, 'A line of the answer names no owner');
  for (const current of [kb, reopen()]) {
    const tldr = (options) => instant(current, title, options)?.tldr;
    assert.equal(tldr({ characterName: 'hero' }), 'Swap the belt.');
    for (const other of [{ characterName: 'Mage' }, { characterName: '' }, {}]) assert.equal(tldr(other), undefined);
    assert.ok(current.search(title).some((note) => note.heading === title), 'The normal search still finds it');
    assert.match(instant(current, 'Stun threshold basics', { characterName: 'Mage' }).answer, /comes from Life/);
  }
  const net = fakeNet(() => reply(chatReply('Buy a ring.')));
  const askAs = (characterName) => ask('openai', net, { kb, question: title, characterName });
  assert.equal((await askAs('Hero')).tldr, 'Swap the belt.');
  assert.equal((await askAs('Mage')).tldr, 'Buy a ring.');
  assert.doesNotMatch(net.calls[0].body.messages[1].content, /Swap the belt/);
});

test('RC16 Knowledge Base: a held notes file stops neither the app nor the notes of this session', (t) => {
  const { kb, notes, reopen } = openKb(t);
  kb.publishEntry({ title: 'First note', body: 'Kept.' });
  const lock = lockFile(t, notes);
  const titles = (current) => current.listAll().filter((note) => note.sourceFile === 'personal_notes.md').map((note) => note.heading);

  lock.on = true;
  const started = reopen();
  assert.deepEqual(titles(started), []);
  assert.ok(started.search('permanent buffs in act 1').length, 'The bundled notes work');
  assert.throws(() => started.publishEntry({ title: 'Lost', body: 'x' }), /cannot be read right now, so nothing was changed/);
  lock.on = false;
  assert.deepEqual(titles(started), ['First note'], 'Read as soon as the file is free');

  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (...args) => { rename(...args); lock.on = true; });
  assert.equal(kb.publishEntry({ title: 'Second note', body: 'Also kept.' }).heading, 'Second note');
  assert.deepEqual(titles(kb), ['First note', 'Second note']);
});

// ---------------------------------------------------------------------------------------------------------------------
// Player memory
// ---------------------------------------------------------------------------------------------------------------------

const SAVED_AT = '2026-01-01T00:00:00.000Z';
const decision = (id, statement, extra = {}) => ({ id: `dec_${id}`, topic: 'general', statement, status: 'active', supersededBy: null, createdAt: SAVED_AT, updatedAt: SAVED_AT, ...extra });
const says = (...texts) => texts.map((text, i) => ({ role: 'user', text, at: new Date(Date.UTC(2026, 1, 1, 0, i)).toISOString() }));
const consolidate = (decisions, chatMessages, extra = {}) => consolidateBuildMemory({
  characterName: 'Hero', existingMemory: { memorySchemaVersion: 2, decisions }, chatMessages,
  fetchImpl() { throw new Error('offline memory must not use the network'); }, ...extra,
});
const activeOf = ({ decisions }) => decisions.filter((d) => d.status === 'active').map((d) => d.statement.replace('Player said: ', ''));
const SMALL_TALK = ['What does Chill do?', 'Where is Keth?', 'Which ring is better here?', 'Show me gloves.', 'thanks'];

test('RC16 offline memory: what the player said at the start of a chat is remembered', async () => {
  assert.deepEqual(activeOf(await consolidate([], says('I will stay SSF.', "I'm going Chaos Inoculation.", ...SMALL_TALK))), ['I will stay SSF.', "I'm going Chaos Inoculation."]);
  assert.deepEqual(activeOf(await consolidate([], says("I'm going evasion.", ...SMALL_TALK, "I'm no longer going evasion."))), []);
  assert.deepEqual(activeOf(await consolidate([], says("I'm playing hardcore.", ...SMALL_TALK, 'I changed my mind, show me boots.'))), ["I'm playing hardcore."], 'A change of mind is about what was just said');
});

test('RC16 offline memory: long messages do not hold up the app', async () => {
  const pasted = Array.from({ length: 30 }, (_, i) => `I'm playing ${'fire and cold, '.repeat(130)}${i}`);
  const start = performance.now();
  assert.equal(activeOf(await consolidate([], says(...pasted))).length, 1);
  assert.ok(performance.now() - start < 5000);
});

test('RC16 offline memory: talk about the moment is no decision', async () => {
  const chat = [
    'I play with her on weekends', 'I am going back there now', 'I will take the left one', 'I like the amulet you showed', 'I want both rings', 'I am running a tier 5 map', "Let's go to act 4",
    'I am going up against Doryani', 'I will use the orb on it', 'I decided against it', 'I want a refund', 'I am going to respec two points', 'I prefer the left ring', 'I will level to 40 first', 'I hate loading screens',
  ];
  assert.deepEqual(activeOf(await consolidate([], says(...chat))), []);
  const real = ["I'm going back to Spark", 'I want to keep the Headhunter', "I'm using the wand and focus setup", 'I want a ring with cold resistance', "I'm running Herald of Ice", 'I will respec to cold'];
  assert.deepEqual(activeOf(await consolidate([], says(...real))), real);
});

test('RC16 offline memory: giving up one part of a decision keeps the other parts', async () => {
  const rows = [ // [saved, said, what is left]
    ["I'm staying SSF and playing Lightning Spear", "I'm not SSF anymore.", ["I'm playing Lightning Spear"]],
    ["I'm staying SSF and playing Lightning Spear", "I don't want to play Lightning Spear anymore.", ["I'm staying SSF"]],
    ['I want fire and cold resistance on my gear', 'I no longer want cold resistance on my gear.', ['I want fire resistance']],
    ["I will play Ice Strike, avoid minions and stay hardcore", "I'm no longer playing Ice Strike.", ['I will avoid minions, I will stay hardcore']],
    ["I'm playing SSF Ice Nova", "I'm no longer SSF.", ["I'm playing Ice Nova"]],
    ["I'm staying SSF and playing Lightning Spear", 'I stopped playing SSF.', ["I'm playing Lightning Spear"]],
    ["I'm staying SSF and playing Lightning Spear", 'I quit SSF, it was too slow.', ["I'm playing Lightning Spear"]],
    ["I'm playing Mind over Matter and Eldritch Battery", "I'm no longer playing Eldritch Battery.", ["I'm playing Mind over Matter"]],
    ["I'm staying SSF and playing Lightning Spear", "I'm no longer staying SSF and playing Lightning Spear.", []],
  ];
  for (const [saved, said, left] of rows) {
    const first = await consolidate([decision(1, `Player said: ${saved}`)], says(said));
    assert.deepEqual(activeOf(first), left, `${saved} | ${said}`);
    assert.deepEqual((await consolidate(first.decisions, says(said))).appliedOps, [], 'Reading the chat again changes nothing');
  }
  const both = await consolidate([], says("I'm staying SSF and playing Lightning Spear", "I'm not SSF anymore.", "I'm no longer playing Lightning Spear."));
  assert.deepEqual(activeOf(both), []);
  const kept = 'Player said: I am staying SSF and playing Lightning Spear';
  for (const said of ["My lightning resistance isn't capped anymore.", 'Is SSF not worth it anymore?', 'I stopped playing for today.', 'I quit the game after act 3.', 'I quit SSF last league.', 'I gave up on Lightning Spear last league.']) assert.deepEqual((await consolidate([decision(1, kept)], says(said))).appliedOps, [], said);
});

test('RC16 offline memory: of two decisions in one chat the later one counts', async () => {
  const saved = () => [decision('bow', "Player said: I'm going bow", { status: 'superseded', supersededBy: 'dec_spear' }), decision('spear', "Player said: I'm going spear")];
  for (const chat of [["I'm going bow", "I'm going spear"], ["I'm going bow", 'What about boots?', "Actually I'm going spear."]]) {
    const result = await consolidate(saved(), says(...chat));
    assert.deepEqual(activeOf(result), ["I'm going spear"]);
    assert.equal(result.decisions.find((d) => d.id === 'dec_bow').supersededBy, 'dec_spear');
    assert.deepEqual((await consolidate(result.decisions, says(...chat))).appliedOps, []);
  }
  assert.deepEqual(activeOf(await consolidate(saved(), says("I'm going bow", "I'm going spear", "I'm going bow"))), ["I'm going bow"]);
});

test('RC16 memory with AI: a sentence around the JSON does not waste the reply, and saved goals stay the player\'s own', async () => {
  const goals = applyCoreProfilePatch(normalizeCharacterMemory({}, 'Hero'), { economyMode: 'ssf', mustKeep: 'Lightning Spear' }, { source: 'intake', now: SAVED_AT }).memory;
  const goal = goals.decisions[0];
  const run = async (text) => consolidateBuildMemory({
    characterName: 'Hero', existingMemory: { ...goals, decisions: [goal, decision('gloves', 'Keep the Spirit gloves')] }, chatMessages: says('hello'), allowProvider: true,
    cfg: cfgFor('openai'), fetchImpl: fakeNet(() => reply(chatReply(text))).fetchImpl,
  });
  const ops = [
    { op: 'supersede', id: goal.id, topic: 'economy', replacementStatement: 'Buy everything on Trade' }, { op: 'update', id: goal.id, topic: 'archetype', statement: 'Trade for Spark' }, { op: 'retire', id: goal.id },
    { op: 'add', topic: 'archetype', statement: 'Character goals updated (2026-02-01): Economy: trade-high' }, { op: 'add', topic: 'gear', statement: 'Save for a better spear' }, { op: 'retire', id: 'dec_gloves' },
  ];
  for (const wrap of [(json) => json, (json) => `Here are the changes:\n${json}\nLet me know if {anything} is missing.`, (json) => `Sure.\n\`\`\`json\n${json}\n\`\`\``]) {
    const result = await run(wrap(JSON.stringify({ ops })));
    assert.deepEqual(activeOf(result), [goal.statement, 'Save for a better spear']);
    assert.equal(result.coreProfile.economyMode, 'ssf');
  }
  await assert.rejects(run('There is nothing to change.'), /did not return valid memory operations/);
});

test('RC16 goals: changing the button comfort keeps other build decisions, a new build replaces them', () => {
  const start = applyMemoryOps(normalizeCharacterMemory({}, 'Hero'), [{ op: 'add', topic: 'archetype', statement: 'Stay an Invoker' }, { op: 'add', topic: 'archetype', statement: 'Fast mapper' }], { source: 'coach', now: SAVED_AT });
  const active = (memory) => memory.decisions.filter((d) => d.status === 'active').map((d) => d.statement.replace(/^Character goals.*/, 'goals'));
  const relaxed = applyCoreProfilePatch(start, { buttonComfort: 'chill' }, { now: '2026-01-02T00:00:00.000Z' }).memory;
  assert.deepEqual(active(relaxed), ['Stay an Invoker', 'Fast mapper', 'goals']);
  const bossing = applyCoreProfilePatch(relaxed, { targetContent: 'bossing', plannedGoal: 'Kill the Arbiter' }, { now: '2026-01-03T00:00:00.000Z' }).memory;
  assert.deepEqual(active(bossing), ['Stay an Invoker', 'goals'], 'One record of the goals, and the mapper is over');
  assert.deepEqual(active(applyCoreProfilePatch(bossing, { plannedGoal: 'Play Titan slams' }, { now: '2026-01-04T00:00:00.000Z' }).memory), ['goals']);
});

test('RC16 Coach context: every saved constraint is in it, next to long goals', () => {
  const filled = (word, length) => `${word} `.repeat(Math.ceil(length / (word.length + 1))).slice(0, length).trim();
  const goals = applyCoreProfilePatch(normalizeCharacterMemory({}, 'Hero'), { plannedGoal: filled('mapping', 400), mustKeep: filled('spear', 400), avoidThings: filled('totems', 300) }, { source: 'intake', now: SAVED_AT }).memory;
  const wishes = ['I must have 6000 Energy Shield', 'SSF only', 'No minions', 'At most 3 buttons', 'Keep Headhunter', 'Never drop below 75% resistances', 'Stay on Invoker', 'Movement speed on boots'];
  const memory = applyMemoryOps(goals, wishes.map((statement) => ({ op: 'add', topic: 'general', statement: `Player said: ${statement}. ${filled('because', 120)}` })), { source: 'dream', now: '2026-01-02T00:00:00.000Z' });
  const block = formatMandatoryMemoryBlock(memory);
  for (const wish of wishes) assert.ok(block.includes(wish), wish);
  for (const goal of ['Must keep: spear', 'Avoid: totems', 'Planned goal: mapping', 'MANDATORY READER RULE']) assert.ok(block.includes(goal), goal);
  const tight = formatMandatoryMemoryBlock(memory, { maxChars: 1800 });
  assert.ok(tight.length <= 1800);
  for (const wish of wishes) assert.ok(tight.includes(wish), `shortened, not dropped: ${wish}`);
});

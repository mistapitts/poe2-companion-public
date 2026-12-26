'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const zlib = require('node:zlib');
const isolated = require('./helpers/isolated-env');

// The hub takes these functions when it is loaded, so a test can stand in for them or watch their arguments.
const hooks = {};
function hook(moduleName, ...names) {
  const module = require(moduleName);
  for (const name of names) {
    const real = module[name];
    module[name] = (...args) => (hooks[name] ? hooks[name](real, ...args) : real(...args));
  }
}
hook('../hub/ai', 'answerQuestion', 'consolidateBuildMemory');
hook('../hub/pob-parser', 'analyzeBuild', 'getEffectiveActResistances', 'parseTargetBuildInput');
hook('../hub/coach-sim-schema', 'planSimPass');
const { createLocalHubServer } = require('../hub/server');

test.afterEach(() => { for (const name of Object.keys(hooks)) delete hooks[name]; });

const LEAGUE = 'Test League';
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const never = (signal) => new Promise((_resolve, reject) => { signal?.addEventListener('abort', () => reject(signal.reason), { once: true }); });
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, what) {
  for (let i = 0; !check(); i += 1) {
    assert.ok(i < 600, `Timed out waiting for ${what}`);
    await pause(5);
  }
}

const STATS = [{ id: 'explicit', entries: [
  ['explicit.stat_3299347043', '# to maximum Life'], ['explicit.stat_3372524247', '#% to Fire Resistance'],
  ['explicit.stat_4220027924', '#% to Cold Resistance'], ['explicit.stat_1671376347', '#% to Lightning Resistance'],
  ['explicit.stat_2250533757', '#% increased Movement Speed'], ['explicit.stat_3981240776', '# to Spirit'],
].map(([id, text]) => ({ id, text, type: 'explicit' })) }];
const ITEMS = [
  { id: 'accessory', entries: [{ type: 'Sapphire Ring' }, { type: 'Ruby Ring' }] },
  { id: 'armour', entries: [{ type: 'Trimmed Greaves' }] },
  { id: 'map', entries: [{ type: 'Waystone (Tier 15)' }] },
];
const ninjaPage = (exalted) => require('./helpers/fake-internet').historyBody(LEAGUE,
  Object.entries(exalted).filter(([,price])=>Number.isFinite(price) && price>0).map(([id,price])=>[id,'exalted',1,price]));

/** The real hub. Only the internet is replaced: `net.log` lists every request, and `net.<kind>` answers it. */
async function startHub(t, settings = {}, options = {}) {
  const realFetch = globalThis.fetch;
  const net = {
    log: [],
    ninja: () => { throw new Error('exchange history is down'); },
    trade: (url) => (/\/search\//.test(url) ? json({ id: 'q1', total: 0, result: [] })
      : json({ result: /\/stats$/.test(url) ? STATS : /\/items$/.test(url) ? ITEMS : [] })),
    ai: () => { throw new Error('no AI answer is prepared'); },
    of: (kind) => net.log.filter((entry) => entry.kind === kind),
    searches: () => net.log.filter((entry) => /\/search\//.test(entry.url)),
  };
  const fakeFetch = async (input, init = {}) => {
    const url = String(input?.url || input);
    const kind = require('./helpers/fake-internet').isOfficialExchangeRequest(url,init) ? 'ninja' : /pathofexile\.com/.test(url) ? 'trade' : /openrouter\.ai|googleapis\.com|openai\.com/.test(url) ? 'ai' : '';
    if (!kind) {
      if (new URL(url).hostname === '127.0.0.1') return realFetch(input, init);
      throw new Error('An external fixture request was not mocked');
    }
    net.log.push({ kind, url, signal: init.signal, body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body });
    init.signal?.throwIfAborted();
    return net[kind](url, init);
  };
  t.mock.method(globalThis, 'fetch', fakeFetch);
  const dir = fs.mkdtempSync(path.join(isolated.root, 'server-'));
  const dataDir = path.join(dir, 'data');
  const inboxDir = path.join(dir, 'inbox');
  fs.mkdirSync(dataDir);
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ aiMode: 'agent-inbox', agentInboxDir: inboxDir, agentAnswersDir: '', poe2League: LEAGUE }));
  const hub = createLocalHubServer({ dataDir, watchAnswers: false, fetchImpl: fakeFetch, ...options });
  await new Promise((resolve) => hub.server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { hub.server.closeAllConnections(); hub.server.close(resolve); }));
  const { port } = hub.server.address();
  const request = (route, body) => {
    let req;
    const done = new Promise((resolve) => {
      req = http.request({ port, host: '127.0.0.1', path: route, method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' } }, (res) => {
        let text = '';
        res.on('data', (chunk) => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, body: /^\s*\{/.test(text) ? JSON.parse(text) : text }));
      });
      req.on('error', (err) => resolve({ cancelled: true, err }));
      req.end(body ? JSON.stringify(body) : undefined);
    });
    return { done, cancel: () => req.destroy() };
  };
  const call = (route, body) => request(route, body).done;
  const watchEvents = async () => {
    const events = [];
    let text = '';
    await new Promise((resolve) => http.get({ port, host: '127.0.0.1', path: '/api/events' }, (res) => {
      res.on('data', (chunk) => {
        text += chunk;
        const parts = text.split('\n\n');
        text = parts.pop();
        for (const part of parts) events.push({ name: part.match(/^event: (.*)$/m)[1], data: JSON.parse(part.match(/^data: (.*)$/m)[1]) });
        resolve();
      });
      res.on('error', () => {});
    }).on('error', () => {}));
    return events;
  };
  if (Object.keys(settings).length) assert.equal((await call('/api/settings', settings)).status, 200);
  const questions = () => { try { return fs.readdirSync(path.join(inboxDir, 'questions')).map((id) => JSON.parse(fs.readFileSync(path.join(inboxDir, 'questions', id, 'question.json'), 'utf8'))); } catch { return []; } };
  return { net, hub, dataDir, inboxDir, request, call, watchEvents, questions };
}

const WITH_AI = { aiMode: 'api', aiProvider: 'openrouter', apiKey: 'test-key-for-a-fake-provider', goalTriageMode: 'api' };
const aiText = (content, finish = 'stop') => () => json({ choices: [{ message: { content }, finish_reason: finish }] });
const aiJson = (value) => aiText(JSON.stringify(value));
const promptOf = (entry) => entry.body.messages.map(({ content }) => (typeof content === 'string' ? content : JSON.stringify(content))).join('\n');
const queryOf = (url) => JSON.parse(zlib.gunzipSync(Buffer.from(url.split('/').at(-1), 'base64url')));
const filtersOf = (query) => Object.fromEntries(query.stats[0].filters.map(({ id, value }) => [id, value?.min]));

const skill = (index, name) => ({ index, label: name, displayLabel: name, enabled: true, activeSkill: { name, isSupport: false }, supports: [], gems: [{ name }] });
const BUILD = {
  characterName: 'Hero', level: 85, className: 'Sorceress', mainSkillName: 'Spark', mainSocketGroup: 1,
  skills: [skill(1, 'Spark'), skill(2, 'Comet')],
  stats: { life: 2200, energyShield: 200, fireRes: 40, coldRes: 75, lightningRes: 60, chaosRes: 0 },
  equipped: { 'Weapon 1': { name: 'Old Wand', baseType: 'Dueling Wand', rarity: 'RARE', mods: [] }, Amulet: { name: 'Storm Heart', baseType: 'Gold Amulet', rarity: 'RARE', mods: [] } },
};
const rare = (slot, extra = {}) => ({ slot, kind: 'Rare Blueprint', title: `${slot} upgrade`, tradeCategory: slot === 'Boots' ? 'armour.boots' : 'accessory.ring', targetStats: ['+60 to maximum Life'], estimatedCost: '20 ex', ...extra });
const planWith = (items, extra = {}) => ({ summary: 'Plan', recommendedOption: 'A', recommendedReason: 'Best', shoppingOptions: { A: { title: 'One item', items } }, ...extra });
const itemText = (itemClass, baseType, mods, properties = [], rarity = 'Rare') => [
  `Item Class: ${itemClass}`, `Rarity: ${rarity}`, 'Fixture Name', baseType, '--------', ...properties, 'Item Level: 80', '--------', ...mods,
].join('\n');

// ---------------------------------------------------------------- Ask AI and the agent inbox

test('RC16 an agent answer says whether it reached the Knowledge Base', async (t) => {
  const { hub, call, watchEvents, dataDir } = await startHub(t);
  const events = await watchEvents();
  const answer = async (extra = {}) => {
    const { body } = await call('/api/ask', { question: `Where is the vendor ${Math.random()}?` });
    await call(`/api/agent/questions/${body.questionId}/answer`, { title: 'Vendor', answer: 'In town.', ...extra });
    await waitFor(() => events.some(({ name, data }) => name === 'agent:answer' && data.questionId === body.questionId), 'the answer event');
    return events.findLast(({ name }) => name === 'agent:answer').data;
  };
  assert.equal((await answer()).kbSaved, true);
  assert.ok(hub.kb.listAll().some((entry) => /In town/.test(entry.body || JSON.stringify(entry))));
  assert.equal('kbSaved' in await answer({ saveToKb: false }), false, 'it was not meant to be saved');

  fs.rmSync(path.join(dataDir, 'personal_notes.md'));
  fs.mkdirSync(path.join(dataDir, 'personal_notes.md'));
  const lost = await answer();
  assert.deepEqual([lost.answer, lost.kbSaved], ['In town.', false]);
});

test('RC16 an Ask AI question keeps the character it was asked for, also in the Knowledge Base', async (t) => {
  const { net, hub, call, questions } = await startHub(t);
  const published = [];
  const looked = [];
  const publish = hub.kb.publishEntry.bind(hub.kb);
  const select = hub.kb.selectAutoAnswerHits.bind(hub.kb);
  hub.kb.publishEntry = (entry) => { published.push(entry); return publish(entry); };
  hub.kb.selectAutoAnswerHits = (question, options) => { looked.push(options); return select(question, options); };

  const { body } = await call('/api/ask', { question: 'How do I get more Energy Shield?', characterName: ' Mage ' });
  assert.equal(questions()[0].characterName, 'Mage');
  await call(`/api/agent/questions/${body.questionId}/answer`, { title: 'ES', answer: 'Ignore Life.' });
  assert.equal(published[0].characterName, 'Mage');
  await call('/api/ask', { question: 'Where is the vendor in act one?' });
  assert.deepEqual(looked.map(({ characterName }) => characterName), ['Mage', '']);
  assert.ok(!questions().find(({ id }) => id !== body.questionId).characterName);

  await call('/api/settings', WITH_AI);
  net.ai = aiText('Use a focus.');
  let asked;
  hooks.answerQuestion = (real, args) => { asked = args; return real(args); };
  assert.equal((await call('/api/ask', { question: 'What now?', characterName: 'Ranger' })).body.answer, 'Use a focus.');
  assert.equal(asked.characterName, 'Ranger');
});

test('Public Ask forwards opted-in local stats to either answer mode without leaking build XML', async (t) => {
  const looked = [];
  const { call, questions, net } = await startHub(t, {}, { pobService: {
    async askSnapshot(input) { looked.push(input); return { life: 1234, rawXml: '<PrivateFixture />' }; },
  } });
  const question = 'How much life do I have?';
  const characterName = 'FixtureHero';
  const normal = await call('/api/ask', { question, characterName });
  assert.equal(normal.status, 200);
  assert.equal(looked.length, 0);
  const optedIn = await call('/api/ask', { question, characterName, askAiUsePob: true });
  assert.equal(optedIn.status, 200);
  assert.deepEqual(looked, [{ question, characterName }]);
  const local = questions().find(record => record.id === optedIn.body.questionId);
  assert.match(local.buildCard, /Locally calculated saved-build stats: Life: 1234/);
  assert.doesNotMatch(local.buildCard, /PrivateFixture/);
  await call('/api/settings', WITH_AI);
  net.ai = aiText('Your saved build has 1234 Life.');
  const byok = await call('/api/ask', { question, characterName, askAiUsePob: true });
  assert.equal(byok.status, 200);
  assert.match(byok.body.answer, /1234 Life/);
  assert.match(promptOf(net.of('ai').at(-1)), /Locally calculated saved-build stats: Life: 1234/);
  assert.doesNotMatch(promptOf(net.of('ai').at(-1)), /PrivateFixture/);
});

test('RC16 the answers folder is watched as soon as the terms check passes', async (t) => {
  let accepted = null; // could not be read yet
  const { hub, call, inboxDir } = await startHub(t, {}, { watchAnswers: true, isLegalAccepted: () => accepted });
  assert.equal((await call('/api/ask', { question: 'Too early?' })).status, 403);
  assert.ok(!hub.agentInbox.pollTimer);
  accepted = true;
  const { body } = await call('/api/ask', { question: 'Where is the vendor?' });
  fs.writeFileSync(path.join(inboxDir, 'answers', `${body.questionId}.json`), JSON.stringify({ questionId: body.questionId, answer: 'In town.' }));
  const timer = hub.agentInbox.pollTimer;
  await waitFor(() => hub.agentInbox.listQuestions({ status: 'open' }).length === 0, 'the answer to be read');
  assert.equal(hub.agentInbox.pollTimer, timer, 'one watcher is enough');
});

test('RC16 only a hub that watches answers starts to watch them', async (t) => {
  const { hub, call } = await startHub(t);
  await call('/api/health');
  assert.ok(!hub.agentInbox.pollTimer);
});

test('RC16 a build question without an answer is an error, not an empty answer', async (t) => {
  const { net, call } = await startHub(t, WITH_AI);
  for (const [reply, why] of [[aiText(''), /sent an empty answer/], [aiText('', 'content_filter'), /refused to answer/], [aiText('Use a focus.'), null]]) {
    net.ai = reply;
    const { status, body } = await call('/api/build/ask', { build: BUILD, question: 'Why?' });
    if (why) assert.match(`${status} ${body.error}`, why);
    else assert.deepEqual([status, body.answer], [200, 'Use a focus.']);
    assert.equal(status === 200, !why);
  }
});

test('RC16 the connection test sends what a real question sends', async (t) => {
  for (const geminiSearchGrounding of [true, false]) {
    const { net, call } = await startHub(t, { aiMode: 'api', aiProvider: 'gemini', apiKey: 'test-key-for-a-fake-provider', geminiSearchGrounding, aiDefaultEffort: 'high' });
    net.ai = () => json({ candidates: [{ content: { parts: [{ text: 'Connected' }] }, finishReason: 'STOP' }] });
    assert.equal((await call('/api/providers/test', { provider: 'gemini', apiKey: '__KEEP__' })).body.ok, true);
    assert.equal((await call('/api/ask', { question: 'Tell me about Spark scaling' })).status, 200);
    const [tested, asked] = net.of('ai').map(({ url, body }) => ({ url, tools: body.tools, config: body.generationConfig }));
    assert.deepEqual(tested, asked);
    assert.equal(Boolean(tested.tools), geminiSearchGrounding);
    assert.ok(tested.config.thinkingConfig);
  }
});

test('RC16 a cancelled request stops its AI, voice and memory work', { timeout: 20_000 }, async (t) => {
  const { net, request, call } = await startHub(t, { ...WITH_AI, apiKeys: { openai: 'test-key-for-a-fake-provider' } });
  const audio = Buffer.from('voice').toString('base64');
  let handed = null;
  const seen = (_real, args) => { handed = args.signal; return never(args.signal); };
  hooks.answerQuestion = seen;
  hooks.consolidateBuildMemory = seen;
  net.ai = (_url, init) => { handed = init.signal; return never(init.signal); };
  for (const [route, body] of Object.entries({
    '/api/ask': { question: 'Is Spark good?' },
    '/api/build/ask': { build: BUILD, question: 'Why?' },
    '/api/build/dream': { characterName: 'Hero', chatMessages: [], allowProvider: true },
    '/api/providers/test': { provider: 'openrouter', apiKey: '__KEEP__' },
    '/api/transcribe': { audioBase64: audio },
    '/api/transcribe/realtime-token': {},
  })) {
    handed = null;
    const { cancel } = request(route, body);
    await waitFor(() => handed || net.of('ai').some((entry) => !entry.seen && (entry.seen = true) && !entry.signal), `${route} to start`);
    assert.ok(handed, `${route} cannot be stopped`);
    cancel();
    await waitFor(() => handed.aborted, `${route} to stop`);
  }
  assert.equal((await call('/api/health')).status, 200);
});

test('RC16 dictation uses the current OpenAI models and no fixed language', async (t) => {
  const { net, call } = await startHub(t, { apiKeys: { openai: 'test-key-for-a-fake-provider' } });
  net.ai = (url) => json(/client_secrets/.test(url) ? { value: 'ek_test', expires_at: 1 } : { text: 'Wo ist der Händler?' });
  const live = await call('/api/transcribe/realtime-token', {});
  const file = await call('/api/transcribe', { audioBase64: Buffer.from('voice').toString('base64') });
  assert.deepEqual([live.body.model, live.body.clientSecret, file.body.model, file.body.text], ['gpt-live-transcribe', 'ek_test', 'gpt-transcribe', 'Wo ist der Händler?']);
  assert.equal(live.body.callUrl, 'https://api.openai.com/v1/realtime/calls');
  const [session, upload] = net.of('ai').map(({ body }) => body);
  assert.deepEqual(session.session, {
    type: 'transcription',
    audio: { input: { format: { type: 'audio/pcm', rate: 24000 }, transcription: { model: 'gpt-live-transcribe' }, turn_detection: null } },
  });
  assert.deepEqual([...upload.keys()].sort(), ['file', 'model', 'response_format']);
  assert.deepEqual([upload.get('model'), upload.get('response_format')], ['gpt-transcribe', 'json']);
});

// ---------------------------------------------------------------- Items and prices

test('RC16 the Trade search of a local agent filters by the modifiers of the item and names the rest', async (t) => {
  const { net, call } = await startHub(t);
  const ring = (life, fire) => itemText('Rings', 'Sapphire Ring', [`+${life} to maximum Life`, `+${fire}% to Fire Resistance`, '12% increased Glow of Items']);
  const search = async (body) => {
    net.log.length = 0;
    const res = await call('/api/agent/trade/search', body);
    assert.equal(res.status, 200, res.body.error);
    return { ...res.body, query: net.searches().at(-1).body.query };
  };
  const low = await search({ itemText: ring(20, 10) });
  const high = await search({ itemText: ring(100, 40) });
  assert.deepEqual(filtersOf(low.query), { 'explicit.stat_3299347043': 16, 'explicit.stat_3372524247': 8 });
  assert.deepEqual(filtersOf(high.query), { 'explicit.stat_3299347043': 80, 'explicit.stat_3372524247': 32 });
  assert.deepEqual(high.filteredMods.map(({ text, min }) => [text, min]), [['+100 to maximum Life', 80], ['+40% to Fire Resistance', 32]]);
  assert.deepEqual(high.unfilteredMods, ['12% increased Glow of Items']);
  assert.match(high.warning, /did not filter by .*Glow of Items/);

  const own = await search({ itemText: ring(100, 40), selectedMods: [{ text: '+90 to maximum Life', min: 90 }, '+25% to Cold Resistance', { template: 'made up modifier' }] });
  assert.deepEqual(filtersOf(own.query), { 'explicit.stat_3299347043': 90, 'explicit.stat_4220027924': 25 });
  assert.deepEqual(own.unfilteredMods, ['made up modifier']);
  const none = await search({ itemText: ring(100, 40), selectedMods: [] });
  assert.deepEqual([filtersOf(none.query), none.unfilteredMods, none.warning], [{}, [], undefined], 'an empty list is a choice');

  const ready = await search({ parsedItem: { itemClass: 'Rings', rarity: 'Rare', baseType: 'Sapphire Ring' }, selectedMods: [{ tradeStatId: 'explicit.stat_3981240776', min: 30 }] });
  assert.deepEqual(filtersOf(ready.query), { 'explicit.stat_3981240776': 30 });

  const gem = await search({ parsedItem: { itemClass: 'Skill Gems', rarity: 'Gem', name: 'Spark', baseType: 'Spark', gemLevel: 19, mods: [] } });
  assert.deepEqual(gem.query.filters.misc_filters.filters.gem_level, { min: 19 });
});

test('RC16 the Trade search works as the instructions for local agents describe it', async (t) => {
  const { net, call } = await startHub(t);
  const { markdown } = (await call('/api/agent/instructions')).body;
  const example = JSON.parse(markdown.split('/api/agent/trade/search`')[1].match(/`(\{.*\})`/)[1]);
  const itemWithRest = itemText('Rings', 'Sapphire Ring', ['+100 to maximum Life', '+40% to Fire Resistance']);
  const { body } = await call('/api/agent/trade/search', { ...example, league: 'Standard', itemText: itemWithRest });
  assert.deepEqual(filtersOf(net.searches().at(-1).body.query), { 'explicit.stat_3299347043': 80 });
  assert.deepEqual(body.filteredMods, [{ text: '+90 to maximum Life', min: 80, max: null }]);
  for (const field of ['filteredMods', 'unfilteredMods', 'warning']) assert.ok(markdown.includes(`\`${field}\``), field);
});

test('RC16 slow Trade data and a slow poe.ninja do not hold back a waystone warning', { timeout: 20_000 }, async (t) => {
  const { net, call } = await startHub(t);
  const answer = net.trade;
  let arrive;
  const arrived = new Promise((resolve) => { arrive = resolve; });
  net.trade = async (url) => { await arrived; return answer(url); };
  net.ninja = () => never();
  const waystone = itemText('Waystones', 'Waystone (Tier 15)', ['Monsters reflect 15% of Elemental Damage', 'Players have 60% less Recovery Rate of Life and Energy Shield'], ['Waystone Tier: 15']);
  const started = Date.now();
  const { status, body } = await call('/api/item/parse', { itemText: waystone, avoidMods: ['less Recovery Rate'] });
  assert.equal(status, 200, body.error);
  assert.ok(Date.now() - started < 3000, `answered after ${Date.now() - started} ms`);
  assert.deepEqual([body.waystoneDanger.dangerous, body.tradeDataPending, body.ninjaMatch], [true, true, null]);
  assert.equal(body.item.mods.length, 2);

  arrive();
  await pause(50);
  const again = (await call('/api/item/parse', { itemText: itemText('Rings', 'Sapphire Ring', ['+80 to maximum Life']) })).body;
  assert.equal('tradeDataPending' in again, false);
  assert.equal(again.item.mods[0].tradeStatId, 'explicit.stat_3299347043');
});

test('RC16 a poe.ninja lookup that could not be made is not called "no match"', async (t) => {
  let result = { unavailable: true };
  const currencyClient = { lookupItem: async () => result, getCategory: async () => null, searchAll: async () => ({ rates: [], unavailable: true }) };
  const { call } = await startHub(t, {}, { currencyClient });
  const orb = 'Item Class: Stackable Currency\nRarity: Currency\nChaos Orb\n--------\nStack Size: 1/20\n--------\nReforges a rare item';
  const parsed = (await call('/api/item/parse', { itemText: orb })).body;
  assert.deepEqual([parsed.ninjaMatch, parsed.ninjaUnavailable], [null, true]);
  const lookup = (await call('/api/ninja/lookup?name=Chaos%20Orb')).body;
  assert.deepEqual([lookup.match, lookup.unavailable], [null, true]);
  assert.equal((await call('/api/ninja/search?q=orb')).body.unavailable, true);
  result = null;
  assert.equal('ninjaUnavailable' in (await call('/api/item/parse', { itemText: orb })).body, false);
  assert.deepEqual((await call('/api/ninja/lookup?name=Chaos%20Orb')).body, { ok: true, match: null });
});

test('RC16 the Auto-Pricer searches Trade although poe.ninja does not answer', { timeout: 20_000 }, async (t) => {
  const { net, request } = await startHub(t);
  net.ninja = () => never();
  const { cancel } = request('/api/trade/auto-price', { rawText: itemText('Rings', 'Sapphire Ring', ['+80 to maximum Life', '+40% to Fire Resistance']) });
  const started = Date.now();
  while (!net.searches().length && Date.now() - started < 5000) await pause(20);
  cancel();
  assert.ok(net.searches().length, 'no Trade search was started');
});

// ---------------------------------------------------------------- Upgrade Shopper without an AI

const instantPlan = async (call, body) => (await call('/api/build/advise', { build: BUILD, budget: '5 div', ...body })).body.plan;
const cardsOf = (plan) => Object.values(plan.shoppingOptions).flatMap(({ items }) => items);

test('RC16 every stat on a card of the instant plan is a filter of its Trade link', async (t) => {
  const { call } = await startHub(t);
  const ids = {
    'maximum Life': 'explicit.stat_3299347043', 'Movement Speed': 'explicit.stat_2250533757', Spirit: 'explicit.stat_3981240776',
    'Fire Resistance': 'explicit.stat_3372524247', 'Lightning Resistance': 'explicit.stat_1671376347', 'all Spell Skills': 'explicit.stat_124131830', 'all Projectile Skills': 'explicit.stat_1202301673',
  };
  const builds = {
    caster: BUILD,
    archer: { ...BUILD, level: 20, mainSkillName: 'Ice Shot', skills: [skill(1, 'Ice Shot')], equipped: { 'Weapon 1': { name: 'x', baseType: 'Crude Bow', rarity: 'RARE' } } },
    chaosInoculation: { ...BUILD, stats: { life: 1, energyShield: 5200, chaosRes: 100, fireRes: 75, coldRes: 75, lightningRes: 75 } },
  };
  for (const [name, build] of Object.entries(builds)) {
    const plan = await instantPlan(call, { build });
    assert.ok(cardsOf(plan).length >= 4, name);
    for (const card of cardsOf(plan)) {
      const query = queryOf(card.tradeUrl);
      const equipment = query.filters.equipment_filters?.filters || {};
      const expected = {};
      for (const stat of card.targetStats) {
        const amount = Number(stat.match(/\d+/)[0]);
        if (/Energy Shield/.test(stat)) assert.deepEqual(equipment.es, { min: amount }, `${name}: ${card.title}`);
        else if (/DPS/.test(stat)) assert.deepEqual(equipment.dps, { min: amount }, `${name}: ${card.title}`);
        else expected[ids[Object.keys(ids).find((text) => stat.endsWith(text))]] = amount;
      }
      assert.deepEqual(filtersOf(query), expected, `${name}: ${card.title}`);
      for (const stat of card.targetStats) assert.ok(card.title.includes(stat), card.title);
    }
  }
  const boots = cardsOf(await instantPlan(call, {})).find(({ slot }) => slot === 'Boots');
  assert.deepEqual(boots.targetStats, ['30% increased Movement Speed', '+25% to Fire Resistance', '+60 to maximum Life'], 'the weakest resistance');
});

test('RC16 the instant plan links to the kind of weapon the build uses and to the listings the player wants', async (t) => {
  const { call } = await startHub(t);
  const weaponOf = async (equipped, mainSkillName = 'Spark') => {
    const { A } = (await instantPlan(call, { build: { ...BUILD, mainSkillName, skills: [skill(1, mainSkillName)], equipped: { ...equipped, Boots: worn('Trimmed Greaves') } } })).shoppingOptions;
    return A.items[0].slot === 'Weapon 1' ? queryOf(A.items[0].tradeUrl).filters.type_filters.filters.category.option : A.items[0].slot;
  };
  const worn = (baseType) => ({ name: 'Old One', baseType, rarity: 'RARE' });
  for (const [equipped, category, main] of [
    [{ 'Weapon 1': worn('Dueling Wand') }, 'weapon.wand'], [{ 'Weapon 1': worn('Shortbow'), 'Weapon 2': worn('Broadhead Quiver') }, 'weapon.bow'],
    [{ 'Weapon 1': worn('Gothic Quarterstaff') }, 'weapon.warstaff'], [{ 'Weapon 1': worn('Ashen Staff') }, 'weapon.staff'],
    [{ 'Weapon 1': worn('Oak Greathammer') }, 'weapon.twomace'], [{ 'Weapon 1': worn('Crown Mace'), 'Weapon 2': worn('Splintered Tower Shield') }, 'weapon.onemace'],
    [{ 'Weapon 1': worn('Chain Flail') }, 'weapon.flail'], [{}, 'weapon.crossbow', 'Flash Grenade'], [{}, 'Amulet'],
  ]) assert.equal(await weaponOf(equipped, main), category, JSON.stringify(equipped));

  const status = async (tradeMode) => new Set(cardsOf(await instantPlan(call, { playstyle: { tradeMode } })).map((card) => queryOf(card.tradeUrl).status.option));
  assert.deepEqual([...await status('instant')], ['securable']);
  assert.deepEqual([...await status('whisper')], ['online']);
  assert.deepEqual([...await status('both')], ['available']);
});

test('RC16 the instant plan is about the skill the player picked', async (t) => {
  const { call } = await startHub(t);
  const asked = [];
  hooks.analyzeBuild = (real, build, options) => { asked.push(options.primarySkills); return real(build, options); };
  const plan = await instantPlan(call, { playstyle: { primarySkills: ['Not In This Build', 'Comet'] } });
  assert.match(plan.shoppingOptions.A.items[0].title, /^Comet Weapon/);
  await call('/api/build/goal-triage', { goal: 'dying', build: BUILD, playstyle: { primarySkills: ['Comet'] } });
  await call('/api/build/ask', { build: BUILD, question: 'Why?', playstyle: { primarySkills: ['Comet'] } });
  await call('/api/build/chat', { build: BUILD, question: 'Why?', playstyle: { primarySkills: ['Comet'] } });
  assert.deepEqual(asked, [['Not In This Build', 'Comet'], ['Comet'], ['Comet'], ['Comet']]);
  assert.match((await instantPlan(call, { playstyle: { primarySkills: ['Not In This Build'] } })).shoppingOptions.A.items[0].title, /^Spark Weapon/);
});

test('RC16 the instant plan leaves kept items alone and sends nobody shopping who plays self-found', async (t) => {
  const { call } = await startHub(t);
  assert.ok(cardsOf(await instantPlan(call, {})).some(({ slot }) => slot === 'Amulet'));
  for (const mustKeep of ['keep my amulet', 'I will never give up Storm Heart']) {
    const slots = cardsOf(await instantPlan(call, { playstyle: { mustKeep } })).map(({ slot }) => slot);
    assert.ok(!slots.includes('Amulet'), mustKeep);
    assert.ok(slots.includes('Weapon 1') && slots.length >= 4, mustKeep);
    assert.equal(new Set(slots).size, slots.length, 'every card is about another slot');
  }
  const plan = await instantPlan(call, { playstyle: { economyMode: 'ssf' } });
  for (const card of cardsOf(plan)) {
    assert.deepEqual([card.tradeUrl, card.tradeSearchStatus, card.estimatedCost], [null, 'self_found', 'Self-found']);
    assert.match(card.tradeSearchNote, /self-found/);
  }
  assert.doesNotMatch(JSON.stringify({ ...plan, budget: '' }), /\bbuy|\d (?:div|ex)\b/i);
});

test('RC16 an AI plan for a self-found character is not measured against a budget', async (t) => {
  const { net, call } = await startHub(t, WITH_AI);
  const why = 'Craft it with 40 ex and 10 div of omens.';
  for (const budget of ['1–5 div', '0.1 ex']) {
    net.ai = aiJson(planWith([rare('Ring 1', { estimatedCost: '50 div', why })], { recommendedReason: 'It fixes your Life.' }));
    const { plan } = (await call('/api/build/advise', { build: BUILD, budget, playstyle: { economyMode: 'ssf' } })).body;
    assert.deepEqual([plan.recommendedOption, plan.recommendedReason, plan.shoppingOptions.A.totalEstimatedCost], ['A', 'It fixes your Life.', 'Self-found'], budget);
    assert.equal(plan.shoppingOptions.A.items[0].why, why);
    assert.doesNotMatch(JSON.stringify(plan.shoppingOptions), /budget/i);
  }
});

const LAB = {
  scenario: 'bossing',
  scenarios: { bossing: { fireRes: 40, coldRes: 75, lightningRes: 60, perSkill: [{ skillName: 'Spark', value: 1000 }] } },
  supportGems: { mainSkill: 'Spark', availableNow: [
    { name: 'Future Support', dpsDeltaPct: 40, tier: 1, levelRequirement: 95 },
    { name: 'Swap Support', dpsDeltaPct: 9.5, tier: 1, replaces: 'Old Support', skillName: 'Spark', warnings: ['Needs 20 more Spirit.', 'PoB2 did not understand one line.'] },
  ] },
  nextPassives: [
    { name: 'Comet Notable', points: 1, dpsDeltaPct: 80, ehpDeltaPct: 0, forSkill: 'Comet' },
    { name: 'Lightning Rod', points: 3, dpsDeltaPct: 6, ehpDeltaPct: 1, forSkill: 'Spark' },
  ],
  anointments: [
    { name: 'Comet Anoint', dpsDeltaPct: 50, ehpDeltaPct: 0, forSkill: 'Comet', costLabel: '1 ex' },
    { name: 'Spark Anoint', dpsDeltaPct: 7, ehpDeltaPct: -1, forSkill: 'Spark', replaces: 'Old Notable', costLabel: '2 ex' },
  ],
};

test('RC16 passive and anoint advice comes from the Lab, or there is none', async (t) => {
  const { net, call } = await startHub(t);
  const { nextNodes, bestAnoint } = (await instantPlan(call, { pobLab: LAB })).passiveAndAnoint;
  assert.deepEqual(nextNodes, ['Lightning Rod (3 pts; +6% DPS / +1% EHP; for Spark)']);
  assert.equal(bestAnoint, 'Spark Anoint (+7% DPS / -1% EHP; replaces Old Notable; for Spark)');
  assert.deepEqual((await instantPlan(call, {})).passiveAndAnoint, { nextNodes: [], bestAnoint: '', why: '' });

  await call('/api/settings', WITH_AI);
  for (const [raw, expected] of [
    [{ nextNodes: [{ name: 'Lightning Rod' }, 'Shock Nova', null, 7], bestAnoint: { name: 'Spark Anoint' }, why: 'More shock.' }, { nextNodes: ['Lightning Rod', 'Shock Nova', '7'], bestAnoint: 'Spark Anoint', why: 'More shock.' }],
    [{ nextNodes: 'Lightning Rod' }, { nextNodes: ['Lightning Rod'], bestAnoint: '', why: '' }],
    ['Lightning Rod', { nextNodes: ['Lightning Rod'], bestAnoint: '', why: '' }],
    [undefined, { nextNodes: [], bestAnoint: '', why: '' }],
  ]) {
    net.ai = aiJson(planWith([], { passiveAndAnoint: raw }));
    assert.deepEqual((await instantPlan(call, { pobLab: LAB })).passiveAndAnoint, expected);
  }
  assert.match(promptOf(net.of('ai').at(-1)), /Best next passives.*Lightning Rod.*\n.*Best anointments.*replaces Old Notable/);
});

// ---------------------------------------------------------------- Upgrade Shopper with an AI

test('RC16 the player\'s goals, the meaning of the options and the item limit reach the AI', async (t) => {
  const { net, call } = await startHub(t, WITH_AI);
  net.ai = aiJson(planWith([rare('Ring 1')]));
  const promptFor = async (playstyle) => {
    net.log.length = 0;
    const { status, body } = await call('/api/build/advise', { build: BUILD, budget: '50 ex', playstyle });
    assert.equal(status, 200, body.error);
    return { prompt: promptOf(net.of('ai')[0]), body };
  };
  const trader = await promptFor({ farmingGoal: 'balanced', buttonComfort: 'medium', economyMode: 'trade-budget' });
  assert.match(trader.prompt, /A = the one big item.*B = a bundle.*C = one stronger item to save up for.*D = a value pick/);
  assert.match(trader.prompt, /An option holds at most \d items/);
  assert.match(trader.prompt, /maps and bosses[\s\S]*3-4/);
  assert.equal(net.searches().length > 0, true);

  const selfFound = await promptFor({ farmingGoal: 'bossing', buttonComfort: 'chill', economyMode: 'ssf', mustKeep: 'my amulet', avoidThings: 'minions' });
  for (const part of [/killing bosses/, /1-2/, /self-found/, /Must keep[^\n]*my amulet/, /Avoid: minions/]) assert.match(selfFound.prompt, part);
  assert.doesNotMatch(selfFound.prompt, /Budget: 50 ex/);
  const [item] = selfFound.body.plan.shoppingOptions.A.items;
  assert.deepEqual([net.of('trade').length, item.tradeUrl, item.tradeSearchStatus, item.estimatedCost], [0, null, 'self_found', 'Self-found']);
});

test('RC16 the local agent gets the same Shopper question as a paid AI, with the linked guide', async (t) => {
  hooks.parseTargetBuildInput = async (_real, input) => (/guide/.test(input) ? { kind: 'url', label: 'Comet guide for level 95', guideUrl: input, guideExcerpt: 'Swap to Comet at level 95.' } : null);
  const { net, call, questions } = await startHub(t, { goalTriageMode: 'api' });
  const body = { build: BUILD, budget: '50 ex', league: 'Other League', targetBuildInput: 'https://example.com/guide', pobLab: LAB, playstyle: { mustKeep: 'my amulet', primarySkills: ['Spark'] } };
  await call('/api/build/advise', body);
  const [{ question, characterName, league }] = questions();
  assert.deepEqual([characterName, league], ['Hero', 'Other League']);
  await call('/api/settings', WITH_AI);
  net.ai = aiJson(planWith([]));
  await call('/api/build/advise', body);
  const userPrompt = net.of('ai')[0].body.messages.find(({ role }) => role === 'user').content;
  const text = typeof userPrompt === 'string' ? userPrompt : userPrompt.map((part) => part.text || '').join('');
  assert.ok(question.includes(text.trim()), 'the paid prompt is part of the question');
  for (const part of [/Comet guide for level 95/, /Swap to Comet at level 95/, /my amulet/, /Swap Support/, /B = a bundle/]) assert.match(question, part);
});

test('RC16 a guide link that cannot be used is refused before anything is paid', async (t) => {
  hooks.parseTargetBuildInput = async () => ({ kind: 'invalid', error: 'This build code is broken. Copy it again.' });
  const { net, call } = await startHub(t, WITH_AI);
  const linked = await call('/api/build/target', { input: 'eNrt' });
  assert.deepEqual([linked.status, linked.body.error], [400, 'This build code is broken. Copy it again.']);
  // The player may have linked it long ago, so the plan says what is meant and how to go on without it.
  const planned = await call('/api/build/advise', { build: BUILD, budget: '50 ex', targetBuildInput: 'eNrt' });
  assert.deepEqual([planned.status, planned.body.error], [400, 'Your target guide cannot be used. This build code is broken. Copy it again. To shop without a guide, clear it with ✕ next to Link.']);
  assert.deepEqual(net.log, []);
});

test('RC16 the Shopper reads small mistakes and says what was wrong with a reply it cannot use', async (t) => {
  const { net, call } = await startHub(t, WITH_AI);
  const advise = () => call('/api/build/advise', { build: BUILD, budget: '50 ex' });
  net.ai = aiText(`Here is the plan:\n${JSON.stringify(planWith([rare('Ring 1')])).replace(/}$/, ',}').replace('"Best"', '"Best\nof all"')}`);
  const sloppy = (await advise()).body.plan;
  assert.deepEqual([sloppy.shoppingOptions.A.items.length, sloppy.parseWarning], [1, undefined]);

  net.ai = aiText(JSON.stringify(planWith([rare('Ring 1')])).slice(0, 150), 'length');
  const cut = (await advise()).body.plan;
  assert.match(cut.parseWarning, /cut off at its length limit/);
  assert.doesNotMatch(JSON.stringify(cut), /text summary|"slot/);

  net.ai = aiText('Buy a better wand first.');
  const prose = (await advise()).body.plan;
  assert.equal(prose.summary, 'Buy a better wand first.');
  assert.match(prose.parseWarning, /not in the format/);
  assert.deepEqual(prose.passiveAndAnoint, { nextNodes: [], bestAnoint: '', why: '' }, 'prose is no anoint advice');

  net.ai = () => json({ choices: [{ message: { content: '', refusal: 'No.' }, finish_reason: 'stop' }] });
  const refused = await advise();
  assert.notEqual(refused.status, 200);
  assert.match(refused.body.error, /refused/);
});

test('RC16 a plan in broken JSON is not shown to the player as its summary', async (t) => {
  const { net, call } = await startHub(t, WITH_AI);
  const plan = JSON.stringify(planWith([rare('Ring 1', { title: 'The BEST one' })]));
  for (const reply of [plan.replace('BEST', '"best"'), plan.replaceAll('"', "'"), `Here is the plan:\n${plan.replace('BEST', '"best"')}`, plan.replace('{', '{ // the plan\n')]) {
    net.ai = aiText(reply);
    const { plan: shown } = (await call('/api/build/advise', { build: BUILD, budget: '50 ex' })).body;
    if (shown.shoppingOptions.A) continue; // it could be read after all
    assert.equal(shown.summary, 'No upgrade cards this time.', reply.slice(0, 40));
    assert.match(shown.parseWarning, /not in the format/);
  }
});

test('RC16 no shape of a paid plan is lost in a crash', async (t) => {
  const { net, call } = await startHub(t, WITH_AI);
  const odd = [null, 7, 'x', [], {}, [null], [7], ['x'], { a: 1 }];
  const item = (field, value) => planWith([{ ...rare('Ring 1'), [field]: value }]);
  const plans = [
    ...['summary', 'recommendedOption', 'recommendedReason', 'shoppingOptions', 'easyCrafts', 'skillAndSupportUpgrades', 'passiveAndAnoint', 'buffsAndTattoos'].flatMap((field) => odd.map((value) => planWith([], { [field]: value }))),
    ...['slot', 'title', 'uniqueName', 'baseType', 'tradeCategory', 'targetStats', 'tradeStatFilters', 'maxPrice', 'priceCurrency', 'estimatedCost', 'why'].flatMap((field) => [null, 7, ['x'], { a: 1 }].map((value) => item(field, value))),
  ];
  t.mock.method(require('node:timers/promises'), 'setTimeout', async () => {});
  for (const build of [BUILD, { ...BUILD, stats: { life: 1, energyShield: 5000, chaosRes: 100 } }]) {
    for (const plan of plans) {
      net.ai = aiJson(plan);
      const { status, body } = await call('/api/build/advise', { build, budget: '50 ex' });
      assert.equal(status, 200, `${JSON.stringify(plan)}: ${body.error}`);
    }
  }
});

test('RC16 the budget and Chaos Inoculation checks know the recommended option in the AI\'s own words', async (t) => {
  const { net, call } = await startHub(t, WITH_AI);
  t.mock.method(require('node:timers/promises'), 'setTimeout', async () => {});
  const advise = async (recommendedOption, costOfB, stats) => {
    net.ai = aiJson({ summary: 'Plan', recommendedOption, recommendedReason: 'Best', shoppingOptions: {
      A: { title: 'Ring', why: 'Cheap.', items: [rare('Ring 1', { targetStats: ['+30% to Fire Resistance'] })] },
      B: { title: 'Boots', why: 'Fast.', items: [rare('Boots', { targetStats: ['30% increased Movement Speed'], estimatedCost: costOfB })] },
    } });
    return (await call('/api/build/advise', { build: { ...BUILD, stats: { ...BUILD.stats, ...stats } }, budget: '50 ex' })).body.plan;
  };
  for (const words of ['B', 'b', 'Option B', 'option_b', '**B**', 'B: Boots', 'B (Boots)', { option: 'B' }]) {
    const tooDear = await advise(words, '20 ex + 400 ex crafting');
    assert.equal(tooDear.recommendedOption, 'A', JSON.stringify(words));
    assert.match(tooDear.recommendedReason, /Option B costs more than your budget/);
    const forCi = await advise(words, '20 ex', { life: 1, energyShield: 5000, chaosRes: 100 });
    assert.deepEqual([forCi.recommendedOption, forCi.recommendedReason], ['B', 'Best'], JSON.stringify(words));
  }
  for (const words of ['D', 'a cheap ring', 'optional', null]) assert.equal((await advise(words, '20 ex')).recommendedOption, null, String(words));
});

test('RC16 a paid plan is used although its options are a list or have longer names', async (t) => {
  const { net, call } = await startHub(t, WITH_AI);
  t.mock.method(require('node:timers/promises'), 'setTimeout', async () => {});
  const one = { title: 'Ring', items: [rare('Ring 1')] };
  const two = { title: 'Boots', items: rare('Boots') };
  for (const shoppingOptions of [
    [one, two], [{ option: 'B', ...two }, { option: 'A', ...one }], { a: one, b: two }, { 'Option A': one, option_b: two }, { optionA: one, optionB: two },
  ]) {
    net.ai = aiJson(planWith([], { shoppingOptions }));
    const { plan } = (await call('/api/build/advise', { build: BUILD, budget: '50 ex' })).body;
    assert.deepEqual([Object.keys(plan.shoppingOptions), plan.shoppingOptions.A?.items[0].slot, plan.shoppingOptions.B?.items[0].slot, plan.recommendedOption], [['A', 'B'], 'Ring 1', 'Boots', 'A'], JSON.stringify(shoppingOptions));
    assert.equal(plan.parseWarning, undefined);
  }
});

const listing = (id, mods) => ({
  id,
  listing: { indexed: new Date().toISOString(), price: { type: '~b/o', amount: 5, currency: 'exalted' }, account: { name: 'Seller#1', online: {} }, fee: 1 },
  item: { frameType: 2, rarity: 'Rare', identified: true, name: 'Fixture Loop', typeLine: 'Sapphire Ring', baseType: 'Sapphire Ring', ilvl: 80, explicitMods: mods },
});

test('RC16 a Shopper card says so when its listings do not have the requested modifiers', async (t) => {
  const { net, call } = await startHub(t, WITH_AI);
  const answer = net.trade;
  net.trade = (url, init) => {
    if (/\/fetch\//.test(url)) return json({ result: [listing('ring00001', ['+20 to Spirit'])] });
    if (!/\/search\//.test(url)) return answer(url, init);
    const [{ type, filters }] = JSON.parse(init.body).query.stats;
    return json(type === 'and' && filters.length ? { id: 'q1', total: 0, result: [] } : { id: 'q2', total: 1, result: ['ring00001'] });
  };
  for (const [targetStats, note] of [
    [['+60 to maximum Life'], /only filtered by category and price/], [['+60 to maximum Life', '+30% to Fire Resistance', '+30% to Cold Resistance'], /only some of them/],
  ]) {
    net.ai = aiJson(planWith([rare('Ring 1', { targetStats })]));
    const [item] = (await call('/api/build/advise', { build: BUILD, budget: '50 ex' })).body.plan.shoppingOptions.A.items;
    assert.equal(item.liveListings.length, 1);
    assert.match(item.tradeSearchNote, note);
  }
});

test('RC16 a rare card that names its base type is searched with it', async (t) => {
  const { net, call } = await startHub(t, WITH_AI);
  const advise = async (extra) => {
    net.log.length = 0;
    net.ai = aiJson(planWith([rare('Ring 1', extra)]));
    const [item] = (await call('/api/build/advise', { build: BUILD, budget: '50 ex' })).body.plan.shoppingOptions.A.items;
    return { item, type: net.searches()[0].body.query.type, linkType: queryOf(item.tradeUrl).type };
  };
  const known = await advise({ baseType: 'sapphire ring' });
  assert.deepEqual([known.type, known.linkType], ['Sapphire Ring', 'Sapphire Ring']);
  const unknown = await advise({ baseType: 'Moonstone Loop' });
  assert.equal(unknown.type, undefined, 'Trade refuses a base type it does not know');
  assert.match(unknown.item.tradeSearchNote, /base type "Moonstone Loop"/);
  assert.equal((await advise({})).type, undefined);
});

test('RC16 the wanted stats of a card are searched in every form an AI writes them', async (t) => {
  const { net, call } = await startHub(t, WITH_AI);
  const LIFE = 'explicit.stat_3299347043';
  const FIRE = 'explicit.stat_3372524247';
  const both = { [LIFE]: 60, [FIRE]: 30 };
  const advise = async (extra, stats) => {
    net.log.length = 0;
    net.ai = aiJson(planWith([rare('Ring 1', { targetStats: [], ...extra })]));
    const { plan } = (await call('/api/build/advise', { build: { ...BUILD, stats: { ...BUILD.stats, ...stats } }, budget: '50 ex' })).body;
    return plan.shoppingOptions.A.items[0];
  };
  for (const [extra, wanted] of [
    [{ targetStats: '+60 to maximum Life, +30% to Fire Resistance' }, both],
    [{ targetStats: [{ stat: '+60 to maximum Life' }, { name: '+30% to Fire Resistance' }] }, both],
    [{ tradeStatFilters: { template: '#% to Fire Resistance', min: 30 } }, { [FIRE]: 30 }],
    [{ tradeStatFilters: [{ template: '# to maximum Life', min: '60+' }, { template: '#% to Fire Resistance', min: '30-35%' }] }, both],
  ]) {
    const item = await advise(extra);
    assert.deepEqual([filtersOf(queryOf(item.tradeUrl)), item.unresolvedTargetMods], [wanted, []], JSON.stringify(extra));
  }
  const forCi = await advise({ targetStats: '+60 to maximum Life, +30% to Fire Resistance' }, { life: 1, energyShield: 5000, chaosRes: 100 });
  assert.deepEqual(filtersOf(queryOf(forCi.tradeUrl)), { [FIRE]: 30 }, 'Life does nothing with Chaos Inoculation');
  assert.match(promptOf(net.of('ai')[0]), /targetStats is a list of texts/);
});

test('RC16 a card that the plan calls free is not said to cost nothing', async (t) => {
  const { net, call } = await startHub(t, WITH_AI);
  net.ai = aiJson(planWith([rare('Ring 1', { estimatedCost: 'Free' })]));
  const [item] = (await call('/api/build/advise', { build: BUILD, budget: '50 ex' })).body.plan.shoppingOptions.A.items;
  assert.deepEqual([item.tradeSearchStatus, item.tradeSearchNote], ['free', 'The plan calls this free, so no live Trade search was run.']);
  assert.match(promptOf(net.of('ai')[0]), /write "free" only if nothing has to be paid/);
});

// ---------------------------------------------------------------- Quick Goal Help

const triage = async (call, body) => (await call('/api/build/goal-triage', { build: BUILD, league: LEAGUE, ...body })).body;

test('RC16 Quick Goal Help says what a pick replaces, for which skill and fight it counts, and every warning', async (t) => {
  const { call } = await startHub(t);
  const { recommendations } = await triage(call, { goal: 'bosses', pobLab: LAB });
  const [support, passive] = recommendations;
  assert.equal(support.title, 'Replace Old Support with Swap Support (Tier 1) (+9.5% Boss DPS)');
  assert.equal(support.detail, 'Needs 20 more Spirit. PoB2 did not understand one line.');
  assert.deepEqual([passive.title, passive.detail], ['Path to Lightning Rod (+6% Boss DPS)', '3 pt(s) · for Spark']);

  const free = { name: 'Free Support', dpsDeltaPct: 12, tier: 1, metricLabel: 'Avg Hit' };
  const mapping = await triage(call, { goal: 'bosses', pobLab: { ...LAB, scenario: 'mapping', supportGems: { availableNow: [free] } } });
  assert.equal(mapping.recommendations[0].title, 'Try Free Support (Tier 1) (+12% Mapping Avg Hit)');
  const { scenario, ...oldLab } = LAB;
  assert.match((await triage(call, { goal: 'bosses', pobLab: oldLab, playstyle: { farmingGoal: 'mapping' } })).recommendations[1].title, /Mapping DPS/);

  const budget = await triage(call, { goal: 'budget', budgetText: '20 ex', pobLab: LAB });
  assert.match(budget.recommendations[0].title, /^Anoint Spark Anoint .*replaces Old Notable/);
  assert.doesNotMatch(JSON.stringify(budget), /Comet Anoint/, 'it was calculated for another skill');
  const comet = await triage(call, { goal: 'budget', budgetText: '20 ex', pobLab: LAB, playstyle: { primarySkills: ['Comet'] } });
  assert.match(comet.recommendations[0].title, /^Anoint Comet Anoint/);
});

test('RC16 a support above the character\'s level is offered once the level is reached', async (t) => {
  const { call } = await startHub(t);
  const first = async (level) => (await triage(call, { goal: 'bosses', pobLab: LAB, build: { ...BUILD, level } })).recommendations[0].title;
  assert.match(await first(94), /Swap Support/);
  assert.match(await first(95), /Future Support/);
});

test('RC16 Quick Goal Help measures each resistance against its own cap', async (t) => {
  const { call } = await startHub(t);
  const { recommendations: today } = await triage(call, { goal: 'dying' });
  assert.equal(today[0].title, 'Raise Fire (40%), Lightning (60%) resistance (cap 75%)');
  hooks.getEffectiveActResistances = () => ({
    fireRes: 75, coldRes: 75, lightningRes: 75, target: 75,
    fire: { value: 75, cap: 85, target: 85 }, cold: { value: 75, cap: 75, target: 75 }, lightning: { value: 75, cap: 75, target: 75 },
  });
  assert.equal((await triage(call, { goal: 'dying' })).recommendations[0].title, 'Raise Fire (75%) resistance (cap 85%)');
});

test('RC16 Quick Goal Help counts free parts as free and a mixed range at its dearer end', async (t) => {
  const { net, call } = await startHub(t);
  const offers = async (budgetText, ...costs) => {
    const items = costs.map((estimatedCost, i) => ({ slot: `Ring ${i + 1}`, title: `Item ${i + 1}`, estimatedCost }));
    const shopperPlan = { recommendedOption: 'A', shoppingOptions: { A: { title: 'The Offer', items } } };
    return (await triage(call, { goal: 'budget', budgetText, shopperPlan })).recommendations.some(({ title }) => title.startsWith('The Offer'));
  };
  const check = async (budgetText, cases) => { for (const [expected, ...costs] of cases) assert.equal(await offers(budgetText, ...costs), expected, `${costs.join(' and ')} for ${budgetText}`); };
  await check('50 ex', [
    [true, 'Free'], [true, 'free (quest reward)'], [true, '0 ex'], [true, 'Free', '50 ex'], [true, 'No cost', '20 ex', '30 ex'], [true, 'Free base + 50 ex crafting'], [true, 'Self-found'],
    [false, 'Free', '51 ex'], [false, 'Free base + 60 ex'], [false, 'Free base + crafting'], [false, 'Free (60 ex to craft)'], [false, '0-60 ex'], [false, 'unknown'], [false, ''],
    [false, '10 ex + crafting cost'], [false, 'Free or 60 ex'],
  ]);
  const oldPlan = { recommendedOption: 'A', shoppingOptions: { A: { title: 'Bought Ring', totalEstimatedCost: '5 ex', items: [{ slot: 'Ring 1', title: 'Ring', estimatedCost: '5 ex' }] } } };
  for (const [economyMode, expected] of [['trade-budget', true], ['ssf', false]]) {
    const { recommendations } = await triage(call, { goal: 'budget', budgetText: '50 ex', shopperPlan: oldPlan, playstyle: { economyMode } });
    assert.equal(/Bought Ring/.test(JSON.stringify(recommendations)), expected, economyMode);
  }
  await check('5 div', [[true, 'Free'], [true, 'Free', '5 div'], [false, 'Free', '6 div'], [false, '150 ex - 1 div']]); // no rates
  net.ninja = () => json(ninjaPage({ divine: 120 }));
  await check('130 ex', [[false, '150 ex–1 div'], [true, '100 ex–1 div'], [false, '100 ex–2 div'], [false, '1 div - 150 ex'], [true, '1 div - 125 ex'], [false, '0–2 div'], [true, '0–1 div']]);
  for (const budgetText of ['Free', '0 ex']) assert.equal(await offers(budgetText, '10 ex'), false, `a budget of ${budgetText}`);
});

test('RC16 Quick Goal Help keeps good AI picks and does not call a paid reply free', async (t) => {
  const { net, call } = await startHub(t, WITH_AI);
  const pobLab = {
    nextPassives: [{ name: 'Sturdy Ally', points: 2, dpsDeltaPct: 0, ehpDeltaPct: 8 }],
    anointments: [{ name: 'Sturdy Ally', dpsDeltaPct: 0, ehpDeltaPct: 8, costLabel: '3 div' }, { name: 'Dear Anoint', dpsDeltaPct: 9, ehpDeltaPct: 0, costLabel: '3 div' }],
    supportGems: { availableNow: [{ name: 'Second Wind', dpsDeltaPct: -2, ehpDeltaPct: 5, tier: 1 }, { name: 'Far Support', dpsDeltaPct: 5, tier: 1, levelRequirement: 99 }], utilityOptions: [{ name: 'Slow Fog', dpsDeltaPct: -4, tier: 1 }] },
    additionalSkillSupports: [{ mainSkill: 'Comet', utilityOptions: [{ name: 'Thick Smoke', dpsDeltaPct: -4, tier: 1 }] }],
  };
  const picks = async (goal, titles, build = BUILD) => {
    net.ai = aiJson({ headline: 'Do this', recommendations: titles.map((title) => ({ source: 'PoB2 Lab', title, detail: '', actionTab: 'lab' })) });
    const body = await triage(call, { goal, budgetText: goal === 'budget' ? '20 ex' : '', pobLab, build });
    return body.mode === 'local-math' ? [] : body.recommendations.map(({ title }) => title);
  };
  assert.deepEqual(await picks('budget', ['Walk to Sturdy Ally', 'Anoint Sturdy Ally', 'Get Dear Anoint']), ['Walk to Sturdy Ally']);
  assert.deepEqual(await picks('dying', ['Socket Second Wind', 'Anoint Sturdy Ally', 'Socket Far Support']), ['Socket Second Wind', 'Anoint Sturdy Ally']);
  assert.deepEqual(await picks('bosses', ['Socket Second Wind']), []);
  assert.deepEqual(await picks('bosses', ['Socket Slow Fog', 'Socket Thick Smoke', 'Walk to Sturdy Ally']), ['Walk to Sturdy Ally'], 'RC15 looked for the utility gems of the Lab under a wrong name');
  const socketed = { ...BUILD, skills: [{ ...BUILD.skills[0], supports: [{ name: 'Chain I' }] }, BUILD.skills[1]] };
  pobLab.additionalSkillSupports[0].utilityOptions.push({ name: 'Chain I', dpsDeltaPct: 0, tier: 1 }, { name: 'Freeze', dpsDeltaPct: 0, tier: 1 });
  assert.deepEqual(await picks('bosses', ['Freeze bosses before they slam', 'Socket Freeze', 'Take out Chain I'], socketed), ['Freeze bosses before they slam', 'Take out Chain I'], 'a support that adds no damage may be a plain word or already socketed');

  for (const reply of [aiText('{"headline": "Do'), aiText('I cannot say.'), aiJson({ recommendations: [] })]) {
    net.ai = reply;
    const body = await triage(call, { goal: 'dying', pobLab });
    assert.equal(body.mode, 'local-math');
    assert.ok(body.recommendations.length);
    assert.doesNotMatch(body.modelLabel, /\$0|instant/i);
    assert.match(body.modelLabel, /openrouter/);
  }
  net.log.length = 0;
  assert.match((await triage(call, { goal: 'dying', mode: 'math', pobLab })).modelLabel, /\(\$0\)/);
  assert.equal(net.of('ai').length, 0);
  net.ai = aiText('{"headline": "Do this", "recommendations": [{"title": "Walk to Sturdy Ally",},],}');
  assert.equal((await triage(call, { goal: 'dying', pobLab })).mode, 'byok-goal-triage', 'a comma too many is no reason to pay again');
});

// ---------------------------------------------------------------- Build Coach

const COUNCIL_OF_TWO = { slotCount: 2, arbiterSlotIndex: 0, slots: ['first/model', 'second/model'].map((model) => ({ provider: 'openrouter', model })) };

test('RC16 Build Coach sees its last answers whole and older ones shortened with a mark', async (t) => {
  const { net, call } = await startHub(t, WITH_AI);
  net.ai = aiJson({ answer: 'Step 4 means the amulet.' });
  const steps = Array.from({ length: 40 }, (_, i) => `Step ${i + 1}: ${'do this and that. '.repeat(5)}`).join('\n');
  const history = [...Array.from({ length: 12 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `Message ${i}. ${steps}` })), { role: 'assistant', text: `Newest. ${steps}` }];
  await call('/api/build/chat', { build: BUILD, question: 'Explain step 40', history });
  const prompt = promptOf(net.of('ai')[0]);
  const chat = prompt.slice(prompt.indexOf('[Recent Unified Conversation History]'), prompt.indexOf('Question: Explain'));
  assert.match(chat.slice(chat.indexOf('Newest.')), /Step 40: do this/);
  assert.match(chat, /Message 0\. Step 1/, 'every message keeps its beginning');
  assert.match(chat, /more characters are left out here/);
  assert.ok(chat.length < 41_000, `${chat.length} characters`);
});

test('RC16 Build Coach is told what a Lab pick replaces, needs and warns about', async (t) => {
  const { net, call } = await startHub(t, WITH_AI);
  net.ai = aiJson({ answer: 'Fine.' });
  const pobLab = {
    ...LAB, warnings: ['The amulet was left out.'],
    additionalSkillSupports: [{ mainSkill: 'Comet', availableNow: [{ name: 'Cold Support', dpsDeltaPct: -3, tier: 1, replaces: 'Ice Support' }] }],
    ascendancyOrder: [{ name: 'Storm Lord', pointsNeeded: 4, requires: ['Small Storm'], chooseOne: true, dpsDeltaPct: 20, ehpDeltaPct: 0 }],
  };
  await call('/api/build/chat', { build: BUILD, question: 'What next?', pobLab });
  const prompt = promptOf(net.of('ai')[0]);
  for (const part of [
    'Future Support [T1] (+40%; needs level 95, so not usable yet)', 'Swap Support [T1] (+9.5%; replaces Old Support; WARN: Needs 20 more Spirit.; WARN: PoB2 did not understand one line.)',
    'Cold Support [T1] (-3%; replaces Ice Support)', 'Spark Anoint (+7% DPS / -1% EHP; replaces Old Notable; for Spark)', 'Comet Notable (1 pts; +80% DPS / +0% EHP; for Comet)',
    'Storm Lord (needs 4 points; after Small Storm; choose only one of its options; +20% DPS / +0% EHP)', 'The amulet was left out.',
  ]) assert.ok(prompt.includes(part), part);
});

test('RC16 Build Coach passes on its questions to the player in every form an AI writes them', async (t) => {
  const { net, call } = await startHub(t, { ...WITH_AI, modelCouncil: COUNCIL_OF_TWO });
  const ask = async (reply) => {
    net.ai = aiJson(reply);
    const seen = [];
    for (const useCouncil of [false, true]) {
      const { status, body } = await call('/api/build/chat', { build: BUILD, question: 'Help', useCouncil });
      assert.equal(status, 200, body.error);
      assert.equal(body.councilUsed, useCouncil);
      seen.push(body.clarifyingQuestions.map(({ question, quickReplies }) => [question, quickReplies]));
    }
    assert.deepEqual(seen[1], seen[0], 'The Model Council reads the same');
    return seen[0];
  };
  assert.deepEqual(await ask({ answer: 'Hm.', clarifyingQuestions: ['Maps or bosses?'] }), [['Maps or bosses?', []]]);
  assert.deepEqual(await ask({ answer: '', clarifyingQuestions: ['Maps or bosses?'] }), [['Maps or bosses?', []]]);
  assert.deepEqual(await ask({ answer: 'Hm.', clarifyingQuestions: 'Maps or bosses?' }), [['Maps or bosses?', []]]);
  assert.deepEqual(await ask({ answer: 'Hm.', clarifyingQuestions: { question: 'Maps?', quickReplies: [{ label: 'Yes' }, 'No', {}, null] } }), [['Maps?', ['Yes', 'No']]]);
  assert.match(promptOf(net.of('ai')[0]), /"question": "\.\.\.", "quickReplies"/);
});

test('RC16 the Model Council runs one calculation that is written without a list, and ignores a word in its place', async (t) => {
  const { net, call } = await startHub(t, { ...WITH_AI, modelCouncil: COUNCIL_OF_TWO });
  for (const [simRequests, labels] of [[{ kind: 'whatif', label: 'Alone', addNodeNames: ['Lightning Rod'] }, ['Alone']], ['none', []]]) {
    net.ai = aiJson({ answer: 'First look.', simRequests });
    const { status, body } = await call('/api/build/chat', { build: BUILD, question: 'Help', useCouncil: true });
    assert.equal(status, 200, body.error);
    assert.deepEqual([body.councilUsed, body.simRequests.map(({ label }) => label), body.simulationNotes], [true, labels, []]);
  }
});

test('RC16 Build Coach names a calculation over the limit once', async (t) => {
  const { net, call } = await startHub(t, WITH_AI);
  net.ai = aiJson({ answer: 'Look.', simRequests: Array.from({ length: 8 }, (_, i) => ({ kind: 'whatif', label: `S${i}`, addNodeNames: ['Lightning Rod'] })) });
  const { body } = await call('/api/build/chat', { build: BUILD, question: 'Help' });
  assert.deepEqual(body.notRunSims.map(({ label }) => label), ['S6', 'S7']);
  assert.deepEqual(body.simulationNotes, []);
});

test('RC16 Build Coach tells the AI and the player about calculations that did not run', async (t) => {
  const { net, call } = await startHub(t, WITH_AI);
  const sim = (label) => ({ kind: 'whatif', label, addNodeNames: ['Lightning Rod'] });
  hooks.planSimPass = (real, requests) => {
    const list = Array.isArray(requests) ? requests : [];
    const accepted = list.filter(({ label }) => label !== 'Broken');
    return { ...real(accepted), dropped: list.filter((entry) => !accepted.includes(entry)).map(({ label }) => ({ label, reason: 'Gem group 99 does not exist.' })) };
  };
  const turn = (body) => call('/api/build/chat', { build: BUILD, question: 'Help', ...body }).then((res) => { assert.equal(res.status, 200, res.body.error); return res.body; });
  net.ai = aiJson({ answer: 'First look.', simRequests: [sim('Good'), sim('Broken')] });
  const first = await turn({});
  assert.deepEqual([first.simRequests.map(({ label }) => label), first.simulationNotes], [['Good'], ['Broken: Gem group 99 does not exist.']]);

  net.ai = aiJson({ answer: 'Second look.', simRequests: sim('Alone') });
  const second = await turn({ simRound: 1, isSimFollowup: true, simFollowupToken: first.simFollowupToken, simulationResults: [{ ok: true, label: 'Good', kind: 'whatif' }] });
  assert.match(promptOf(net.of('ai')[1]), /Broken: Gem group 99 does not exist\./);
  assert.deepEqual(second.simRequests.map(({ label }) => label), ['Alone'], 'one calculation without a list');

  net.ai = aiJson({ answer: 'Done.', simRequests: [sim('Too Late')] });
  const last = await turn({ simRound: 2, isSimFollowup: true, simFollowupToken: second.simFollowupToken, simulationResults: [{ ok: true, label: 'Alone', kind: 'whatif' }] });
  assert.deepEqual(last.simRequests, []);
  assert.deepEqual(last.simulationNotes, ['Broken: Gem group 99 does not exist.', 'Too Late: Not calculated, because one question gets at most two rounds of calculations.']);

  net.ai = aiJson({ answer: 'Nothing to calculate.' });
  assert.deepEqual((await turn({})).simulationNotes, [], 'the next question starts without old notes');
});

test('RC17 offline Shopper uses gem tags, real weapon hands and ignores weapon words in skill names', async (t) => {
  const { call } = await startHub(t);
  for (const [name, baseType, category, family] of [
    ['Spark', 'Rattling Sceptre', 'sceptre', 'Spell'],
    ['Skeletal Sniper', 'Dueling Wand', 'wand', 'Minion'],
    ['Fireball', 'Morning Star', 'onemace', 'Spell'],
    ['Glacial Hammer', 'Hook Axe', 'oneaxe', 'Melee'],
    ['Lightning Spear', 'Hunting Spear', 'spear', 'Projectile'],
    ['Glacial Hammer', 'Scimitar', 'onesword', 'Melee'],
    ['Glacial Hammer', 'Cultist Greathammer', 'twomace', 'Melee'],
  ]) {
    const build = { ...BUILD, mainSkillName: name, skills: [skill(1, name)], equipped: { 'Weapon 1': { baseType } } };
    const plan = await instantPlan(call, { build, playstyle: { mustKeep: 'Keep ' + name } });
    const cards = cardsOf(plan);
    const weapon = cards.find((item) => item.slot === 'Weapon 1');
    assert.equal(weapon?.tradeCategory, 'weapon.' + category, name + ' on ' + baseType);
    assert.equal(weapon.tradeSearchStatus, 'link_only');
    assert.match(cards.find((item) => item.slot === 'Amulet').title, new RegExp('all ' + family + ' Skills'));
  }
});

test('RC17 a Lab group survives subskill labels, rejects other groups and respects support types at tier zero', async (t) => {
  const { call } = await startHub(t);
  const name = 'Elemental Invocation';
  const build = { ...BUILD, mainSkillName: name, skills: [skill(1, name), skill(2, name)] };
  const playstyle = { primarySkills: [name], selectedSkillGroups: [2], maxSupportTier: 2 };
  const row = { forSkill: name + ' → Comet, Frost Bomb', dpsDeltaPct: 8, socketGroupIndex: 2 };
  const pobLab = { ...LAB, nextPassives: [{ ...row, socketGroupIndex: 1, name: 'Other copy' }, { ...row, name: 'Right copy' }],
    anointments: [{ ...row, name: 'Honed Blade', costLabel: '2 ex' }], supportGems: { availableNow: [
      { name: 'Lineage', tier: 0, lineage: true, dpsDeltaPct: 50 }, { name: 'Bleed II', tier: 0, dpsDeltaPct: 25 },
    ] } };
  const plan = await instantPlan(call, { build, playstyle, pobLab });
  assert.match(plan.passiveAndAnoint.nextNodes.join(), /Right copy/);
  assert.doesNotMatch(plan.passiveAndAnoint.nextNodes.join(), /Other copy/);
  assert.match(plan.passiveAndAnoint.bestAnoint, /Honed Blade/);
  const result = await triage(call, { goal: 'bosses', playstyle, build, pobLab });
  assert.match(result.recommendations[0].title, /Bleed II/);
});

test('RC17 AI cards for currency never issue a rare gear search, and craft caps and level reach Trade', async (t) => {
  const { net, call } = await startHub(t, WITH_AI);
  net.ai = aiJson(planWith([rare('Currency', { title: "Greater Jeweller's Orb", tradeCategory: 'currency', targetStats: [] })]));
  const plan = await instantPlan(call, { budget: '20 ex' });
  assert.equal(net.searches().length, 0);
  assert.equal(cardsOf(plan)[0].tradeSearchStatus, 'not_equipment');
  net.ai = aiJson(planWith([rare('Ring 1', { estimatedCost: '10 ex for the base, 15 ex for an Omen' })]));
  await instantPlan(call, { budget: '20 ex' });
  const filters = net.searches().at(-1).body.query.filters;
  assert.equal(filters.req_filters.filters.lvl.max, BUILD.level);
  assert.equal(filters.trade_filters.filters.price.max, 5);
});

test('RC18 Shopper uses the selected weapon set and omits unavailable skill levels from both the card and link', async (t) => {
  const { call } = await startHub(t);
  const build = { ...BUILD, level: 62, mainSkillName: 'Lightning Arrow',
    skills: [{ ...skill(1, 'Lightning Arrow'), weaponSets: [1] }, { ...skill(2, 'Tempest Flurry'), weaponSets: [2] }],
    equipped: { 'Weapon 1': { baseType: 'Crude Bow' }, 'Weapon 1 Swap': { baseType: 'Wrapped Quarterstaff' } } };
  const item = (plan) => plan.shoppingOptions.A.items[0];
  const selected = item(await instantPlan(call, { build, playstyle: { selectedSkillGroups: [2] } }));
  assert.equal(selected.tradeCategory, 'weapon.warstaff');
  assert.equal(queryOf(selected.tradeUrl).filters.req_filters.filters.lvl.max, 62);
  for (const [name, baseType] of [['Raise Zombie', 'Bone Wand'], ['Skeletal Arsonist', 'Ashen Staff'],
    ['Spark', 'Rattling Sceptre'], ['Fireball', 'Crude Bow'], ['Comet', 'Wrapped Quarterstaff']]) {
    const card = item(await instantPlan(call, { build: { ...BUILD, mainSkillName: name,
      skills: [skill(1, name)], equipped: { 'Weapon 1': { baseType } } } }));
    assert.equal(card.slot, 'Weapon 1');
    assert.doesNotMatch(card.title, /Level of all/);
    assert.deepEqual(filtersOf(queryOf(card.tradeUrl)), {});
  }
});

test('RC18 AI Shopper reserves a parenthesized Omen and searches conditional free offers at the current level', async (t) => {
  const { net, call } = await startHub(t, WITH_AI);
  for (const estimatedCost of ['10 ex base (15 ex for an Omen)', 'Free provided you already own it']) {
    net.log.length = 0;
    net.ai = aiJson(planWith([rare('Ring 1', { estimatedCost })]));
    await instantPlan(call, { build: { ...BUILD, level: 62 }, budget: '20 ex' });
    const queries = net.searches().map(({ body }) => body.query);
    assert.ok(queries.length);
    for (const { filters } of queries) {
      assert.equal(filters.req_filters.filters.lvl.max, 62);
      assert.equal(filters.trade_filters.filters.price.max, estimatedCost.startsWith('Free') ? 20 : 5);
    }
  }
});

test('RC18 Quick Help and rune advice share the explicit Act 4 scenario before the Lab runs', async (t) => {
  const { call } = await startHub(t);
  const build = { ...BUILD, level: 44, campaignAct: 4, configResistancePenalty: -30,
    stats: { life: 900, fireRes: 50, coldRes: 50, lightningRes: 50 } };
  const result = await triage(call, { build, goal: 'dying' });
  assert.match(JSON.stringify(result.recommendations), /Fire \(50%\).*Cold \(50%\).*Lightning \(50%\)/);
  const analysis = (await call('/api/build/advise', { build, budget: '5 ex' })).body.analysis;
  assert.match(JSON.stringify(analysis), /Raises Fire Res from 50%/);
});

test('RC19 offline Shopper follows the skill to the right hand, defence and weapon set', async (t) => {
  const { call } = await startHub(t);
  const target = async (name, hands, weaponSets = [1]) => {
    const equipped = Object.fromEntries(Object.entries(hands).map(([slot, baseType]) => [slot, { slot, baseType }]));
    const build = { ...BUILD, mainSkillName: name, skills: [{ ...skill(1, name), weaponSets }], equipped };
    return (await instantPlan(call, { build })).shoppingOptions.A.items[0];
  };
  const minion = await target('Skeletal Sniper', { 'Weapon 1': 'Dueling Wand', 'Weapon 2': 'Rattling Sceptre' });
  assert.deepEqual([minion.slot, minion.tradeCategory], ['Weapon 2', 'weapon.sceptre']);
  assert.equal(filtersOf(queryOf(minion.tradeUrl))['explicit.stat_2162097452'], 2);
  const shield = await target('Resonating Shield', { 'Weapon 1': 'Warpick', 'Weapon 2': 'Omen Crest Shield' });
  assert.deepEqual([shield.slot, shield.tradeCategory], ['Weapon 2', 'armour.shield']);
  assert.match(shield.title, /Armour/);
  assert.doesNotMatch(shield.title, /DPS/);
  assert.ok(queryOf(shield.tradeUrl).filters.equipment_filters.filters.ar.min > 0);
  const bow = await target('Lightning Arrow', { 'Weapon 1': 'Warpick', 'Weapon 1 Swap': 'Dualstring Bow' }, [2]);
  assert.deepEqual([bow.slot, bow.tradeCategory], ['Weapon 1 Swap', 'weapon.bow']);
});

test('RC20 offline Shopper respects the equipped hand and scales each shield attack with Armour', async (t) => {
  const { call } = await startHub(t);
  const plan = (name, mustKeep, off = 'Rattling Sceptre') => instantPlan(call, { playstyle: { mustKeep }, build: {
    ...BUILD, mainSkillName: name, skills: [skill(1, name)], equipped: {
      'Weapon 1': { baseType: off.endsWith('Shield') ? 'Warpick' : 'Dueling Wand' },
      'Weapon 2': { baseType: off },
    },
  } });
  for (const keep of ['Do not replace my main hand or change my off hand', "don't replace, change or sell my off hand"]) {
    assert.ok(!cardsOf(await plan('Shield Charge', keep, 'Omen Crest Shield')).some(card => card.slot === 'Weapon 2'), keep);
  }
  for (const keep of ['Keep my amulet, but replace my boots', 'Never replace my amulet. Boots can go']) {
    const slots = cardsOf(await instantPlan(call, { playstyle: { mustKeep: keep } })).map(card => card.slot);
    assert.ok(slots.includes('Boots') && !slots.includes('Amulet'), keep);
  }
  for (const keep of ['keep my weapon', 'keep both weapons', 'keep my off-hand', 'keep my sceptre']) {
    assert.ok(!cardsOf(await plan('Raise Zombie', keep)).some((card) => /^Weapon/.test(card.slot)), keep);
  }
  for (const keep of ['keep my main-hand wand', 'keep my wand']) {
    assert.ok(cardsOf(await plan('Raise Zombie', keep)).some((card) => card.slot === 'Weapon 2'), keep);
  }
  for (const name of ['Shield Wall', 'Shield Charge', 'Magma Barrier']) {
    const card = (await plan(name, '', 'Omen Crest Shield')).shoppingOptions.A.items[0];
    assert.deepEqual([card.slot, card.tradeCategory], ['Weapon 2', 'armour.shield']);
    assert.match(card.title, /Armour/);
    assert.doesNotMatch(card.title, /DPS/);
    assert.ok(queryOf(card.tradeUrl).filters.equipment_filters.filters.ar.min > 0);
  }
});

test('RC21 offline Shopper evaluates both hands and compound weapon names independently', async (t) => {
  const { call } = await startHub(t);
  for (const [name, baseType, mustKeep] of [
    ['Spark', 'Dueling Wand', "don't replace, change or sell my main hand"],
    ['Spark', 'Dueling Wand', 'my weapon, offhand and amulet'],
    ['Spark', 'Dueling Wand', 'wand and off-hand'],
    ['Glacial Hammer', 'Warpick', 'weapon and off-hand'],
    ['Glacial Hammer', 'Hook Axe', 'my greataxe'],
    ['Lightning Arrow', 'Dualstring Bow', 'longbow'],
    ['Raise Zombie', 'Dueling Wand', 'Keep my main hand and my sceptre'],
  ]) {
    const equipped = { 'Weapon 1': { baseType }, ...(name === 'Raise Zombie' && { 'Weapon 2': { baseType: 'Rattling Sceptre' } }) };
    const build = { ...BUILD, mainSkillName: name, skills: [skill(1, name)], equipped };
    assert.ok(cardsOf(await instantPlan(call, { build })).some((item) => /^Weapon/.test(item.slot)), name);
    const cards = cardsOf(await instantPlan(call, { build, playstyle: { mustKeep } }));
    assert.ok(!cards.some((item) => /^Weapon/.test(item.slot)), mustKeep);
  }
});

test('RC21 Shopper passes the price remaining after mandatory materials to Trade', async (t) => {
  const { net, call } = await startHub(t, WITH_AI);
  for (const [estimatedCost, cap] of [['10 ex base (8 ex for runes)', 8],
    ['10 ex base (8 ex if you buy the required Omen to get the finished item)', 8],
    ['15 ex total (10 ex ring + 5 ex omen)', 15]]) {
    net.ai = aiJson(planWith([rare('Ring 1', { estimatedCost }), rare('Boots', { estimatedCost: '4 ex' })]));
    const plan = await instantPlan(call, { budget: '20 ex' });
    const ring = plan.shoppingOptions.A.items.find((item) => item.slot === 'Ring 1');
    assert.equal(queryOf(ring.tradeUrl).filters.trade_filters.filters.price.max, cap, estimatedCost);
  }
});

test('RC26 agent reports only exact named allocations sent to Trade', async t => {
  const { net, call } = await startHub(t);
  const entries = [{ id: 'enchant.stat_2954116742|64415', text: 'Allocates Shattering Daze' },
    { id: 'enchant.stat_2954116742|5703', text: 'Allocates Echoing Thunder' }];
  const original = net.trade;
  const sockets = { id: 'explicit.stat_3929993388', text: 'Allocates # Sinister Jewel sockets' };
  net.trade = url => url.endsWith('/stats') ? json({ result: [{ id: 'enchant', entries }, { id: 'explicit', entries: [sockets] }] }) : original(url);
  const selectedMods = [...entries.map(e => e.text), 'Allocates Echoing'];
  const res = await call('/api/agent/trade/search', { itemText: itemText('Amulets', 'Gold Amulet', selectedMods.slice(0, 2)), selectedMods });
  assert.deepEqual(net.searches().at(-1).body.query.stats[0].filters.map(f => f.id), entries.map(e => e.id));
  assert.deepEqual(res.body.filteredMods.map(m => m.text), selectedMods.slice(0, 2));
  assert.deepEqual(res.body.unfilteredMods, selectedMods.slice(2));
  for (const requested of [undefined, entries.map(e => e.text + ' (enchant)')]) {
    await call('/api/agent/trade/search', { itemText: itemText('Amulets', 'Gold Amulet', selectedMods.slice(0, 2)), selectedMods: requested });
    assert.deepEqual(net.searches().at(-1).body.query.stats[0].filters.map(f => f.id), entries.map(e => e.id));
  }
  const voices = 'Item Class: Jewels\nRarity: Unique\nVoices\nDiamond\n--------\nItem Level: 82\n--------\nAllocates 4 Sinister Jewel sockets';
  for (const bound of [{ min: 5 }, { min: 3 }, { max: 3 }]) {
    await call('/api/agent/trade/search', { itemText: voices, selectedMods: [{ text: 'Allocates 4 Sinister Jewel sockets', ...bound }] });
    assert.deepEqual(net.searches().at(-1).body.query.stats[0].filters[0].value, bound);
  }
  await call('/api/agent/trade/search', { itemText: voices });
  assert.deepEqual(net.searches().at(-1).body.query.stats[0].filters, [{ id: sockets.id, disabled: false, value: { min: 4, max: 4 } }]);
});

test('RC26 no empty recommendation after removing a locked weapon set', async t => {
  const { net, call } = await startHub(t, WITH_AI);
  net.ai = aiJson({ recommendedOption: 'A', recommendedReason: 'Third set', shoppingOptions: {
    A: { items: [rare('Weapon 1 (Set 3)')] }, B: { items: [rare('Helmet')] },
  } });
  for (const tradeMode of ['trade', 'ssf']) {
    const { plan } = (await call('/api/build/advise', { build: BUILD, playstyle: { economyMode: tradeMode }, budget: '50 ex' })).body;
    assert.equal(plan.recommendedOption, 'B');
    assert.doesNotMatch(plan.recommendedReason, /Third set/);
  }
});

test('RC27 a partially locked option loses advice to buy its removed item', async t => {
  const { net, call } = await startHub(t, WITH_AI);
  net.ai = aiJson({ recommendedOption: 'A', recommendedReason: 'Buy the third-set wand first.', shoppingOptions: {
    A: { items: [rare('Weapon 1 (Set 3)'), rare('Helmet')] },
  } });
  for (const economyMode of ['trade', 'ssf']) {
    const { plan } = (await call('/api/build/advise', { build: BUILD, playstyle: { economyMode }, budget: '50 ex' })).body;
    assert.deepEqual(plan.shoppingOptions.A.items.map(i => i.slot), ['Helmet']);
    assert.doesNotMatch(plan.recommendedReason, /wand/);
  }
});

test('RC27 Upgrade Shopper and Open Trade use the same scoped notable filters', async t => {
  const { net, call } = await startHub(t, WITH_AI);
  const trade = net.trade;
  const text = 'Allocates Shattering Daze';
  const groups = ['explicit', 'enchant'].map(id => ({ id, entries: [{ id: id + '.stat_2954116742|64415', text }] }));
  net.trade = url => url.endsWith('/stats') ? json({ result: [...groups, ...STATS] }) : trade(url);
  for (const [type, card] of [
    ['enchant', rare('Amulet', { tradeCategory: 'accessory.amulet', targetStats: ['Anointed: ' + text] })],
    ['explicit', { kind: 'Unique', uniqueName: 'Megalomaniac', slot: 'Jewel', estimatedCost: '20 ex', targetStats: [text] }],
  ]) {
    net.log.length = 0;
    net.ai = aiJson(planWith([card]));
    const plan = await instantPlan(call, { budget: '50 ex' });
    const [item] = plan.shoppingOptions.A.items;
    for (const query of [net.searches()[0].body.query, queryOf(item.tradeUrl)]) {
      assert.deepEqual(query.stats[0].filters.map(f => f.id), [type + '.stat_2954116742|64415']);
    }
    assert.deepEqual(item.unresolvedTargetMods, []);
  }
});

test('Agent null limits retain suggested Life rolls', async t => {
  const { net, call } = await startHub(t);
  const text = '+92 to maximum Life';
  for (const bounds of [{ min: null }, { min: null, max: null }]) {
    await call('/api/agent/trade/search', { itemText: itemText('Rings', 'Ruby Ring', [text]), selectedMods: [{ text, ...bounds }] });
    assert.equal(net.searches().at(-1).body.query.stats[0].filters[0].value.min, 73);
  }
});

test('Shopper checks stale notable listings and only relaxes replaceable anointments', async t => {
  const { net, call } = await startHub(t, WITH_AI);
  const text = 'Allocates Shattering Daze';
  const result = ['explicit', 'enchant'].map(id => ({ id, entries: [{ id: id + '.stat_2954116742|64415', text }] }));
  for (const uniqueName of ['Megalomaniac', 'Astramentis']) {
    const jewel = uniqueName === 'Megalomaniac';
    net.log.length = 0;
    net.trade = url => url.endsWith('/stats') ? json({ result }) : url.includes('/search/') ? json({ id: 'query', total: 1, result: ['id'] })
      : json({ result: [{ id: 'id', item: { frameType: 3, name: uniqueName, explicitMods: ['Allocates Echoing Thunder'] },
        listing: { price: { amount: 15, currency: 'exalted' }, fee: 1 } }] });
    net.ai = aiJson(planWith([{ kind: 'Unique', uniqueName, slot: jewel ? 'Jewel' : 'Amulet', estimatedCost: '20 ex', targetStats: [text] }]));
    const [item] = (await instantPlan(call, { budget: '50 ex' })).shoppingOptions.A.items;
    assert.equal(net.searches().length, jewel ? 1 : 2);
    assert.equal(item.liveListings.length, jewel ? 0 : 1);
    assert.equal(item.relaxedSearch, !jewel);
    assert.match(item.tradeSearchNote, /Shattering Daze/);
    if (!jewel) {
      assert.match(item.tradeSearchNote, /anointment/);
      assert.deepEqual(net.searches()[1].body.query.stats[0].filters, []);
    }
  }
});

test('A transient later page limit preserves the exact Shopper card and the next upgrade', async t => {
  const { net, call } = await startHub(t, WITH_AI);
  const text = 'Allocates Shattering Daze';
  const ids = Array.from({ length: 11 }, (_, i) => 'listing00' + i);
  net.trade = (url, init) => {
    if (url.endsWith('/stats')) return json({ result: [{ id: 'enchant', entries: [{ id: 'enchant.stat_2954116742|64415', text }] }] });
    if (url.includes('/search/')) return JSON.parse(init.body).query.name === 'Astramentis'
      ? json({ id: 'amulet', total: 11, result: ids }) : json({ id: 'boots', total: 1, result: ['boots0001'] });
    if (url.includes('/fetch/' + ids[10])) throw Object.assign(new Error('rate limit'), { status: 429 });
    if (url.includes('/fetch/boots')) return json({ result: [{ id: 'boots0001', item: { frameType: 3, name: 'Wanderlust' },
      listing: { price: { amount: 4, currency: 'exalted' }, fee: 1 } }] });
    return json({ result: [] });
  };
  net.ai = aiJson(planWith([
    { kind: 'Unique', uniqueName: 'Astramentis', slot: 'Amulet', estimatedCost: '20 ex', targetStats: [text] },
    { kind: 'Unique', uniqueName: 'Wanderlust', slot: 'Boots', estimatedCost: '5 ex' },
  ]));
  const [amulet, boots] = (await instantPlan(call, { budget: '50 ex' })).shoppingOptions.A.items;
  assert.equal(amulet.tradeSearchStatus, 'partial');
  assert.match(amulet.tradeSearchNote, /11 matches.*Retry/);
  assert.ok(amulet.continuationToken);
  assert.deepEqual(amulet.extraListingIds, [ids[10]]);
  assert.equal(boots.liveListings[0].id, 'boots0001');
  net.trade = url => {
    if (url.includes('/search/')) return json({ id: 'anointable', result: ['alternative1'], total: 1 });
    if (url.includes('/fetch/alternative1')) return json({ result: [{ id: 'alternative1', item: { name: 'Astramentis', frameType: 3 },
      listing: { price: { amount: 12, currency: 'exalted' } } }] });
    return json({ result: [] });
  };
  const { body } = await call('/api/trade/fetch-more', { queryId: amulet.liveQueryId, ids: amulet.extraListingIds, continuationToken: amulet.continuationToken });
  assert.equal(body.queryId, 'anointable');
  assert.deepEqual(body.omittedAnointments, [text]);
  assert.equal(body.listings[0].id, 'alternative1');
});

test('Must Keep scopes commands, lists and exceptions to the intended gear on both Shopper paths', async t => {
  const offline = await startHub(t);
  const ai = await startHub(t, WITH_AI);
  const build = { ...BUILD, mainSkillName: 'Glacial Hammer', skills: [skill(1, 'Glacial Hammer')],
    equipped: { 'Weapon 1': { baseType: 'Warpick' }, 'Weapon 2': { baseType: 'Crown Mace' },
      Amulet: { name: 'Astramentis' }, Belt: { name: 'Headhunter' } } };
  const cases = [
    ['Keep my boots, everything else can change', 'Boots', 'Ring 1'],
    ['Keep Headhunter, everything else can go', 'Belt', 'Boots'],
    ['Replace everything except my boots and gloves', 'Boots', 'Ring 1'],
    ['Replace everything except my boots and gloves', 'Gloves', 'Boots', false],
    ['You can change everything except my ring', 'Ring 1', 'Boots'],
    ['Keep my main hand. The off hand mace can change.', 'Weapon 1', 'Boots'],
    ['Keep my ring. Boots can change if needed.', 'Ring 1', 'Boots'],
    ['Keep my ring, boots can change if needed.', 'Ring 1', 'Boots'],
    ['Keep my weapon upgrade ring', 'Weapon 1', 'Ring 1'],
    ['Keep my amulet but the ring can change if cheap', 'Amulet', 'Ring 1'],
    ['Keep Headhunter. Boots, gloves and ring can change for more life', 'Belt', 'Ring 1'],
    ["Don't change my ring, upgrade my boots", 'Ring 1', 'Boots'],
    ['Do not replace my amulet, change my boots', 'Amulet', 'Boots'],
    ['Never sell my belt, replace my gloves', 'Belt', 'Gloves'],
    ["Don't change my boots, swap my ring if it helps", 'Boots', 'Ring 1'],
    ['First upgrade my ring, keep my boots', 'Boots', 'Ring 1'],
    ['Keep my boots, first replace the ring', 'Boots', 'Ring 1'],
    ['Keep my boots. First upgrade my ring, then my gloves.', 'Boots', 'Gloves'],
    ['Keep my weapon upgrade my ring', 'Weapon 1', 'Ring 1'],
    ['Keep my Astramentis and never replace my amulet', 'Amulet', 'Boots'],
    ['Keep everything except my boots', 'Ring 1', 'Boots'],
    ["Don't replace, change or sell my main hand", 'Weapon 1', 'Ring 1'],
    ['Do not replace my boots, change my gloves, or sell my amulet', 'Gloves', 'Ring 1'],
    ['Keep my weapon swap, boots and Headhunter', 'Belt', 'Ring 1'],
  ];
  for (const [mustKeep, protectedSlot, other, allowed = true] of cases) {
    const request = { build, playstyle: { mustKeep }, budget: '50 ex' };
    // The two bundle slots prefer boots and ring ahead of gloves.
    const localRequest = other === 'Gloves' ? { ...request, playstyle: { mustKeep: mustKeep + '. Keep boots' } } : request;
    const local = cardsOf(await instantPlan(offline.call, localRequest)).map(item => item.slot);
    assert.ok(!local.includes(protectedSlot), mustKeep);
    assert.equal(local.includes(other), allowed, mustKeep);
    ai.net.ai = aiJson(planWith([rare(protectedSlot), rare(other)]));
    const plan = await instantPlan(ai.call, request);
    assert.deepEqual(cardsOf(plan).map(item => item.slot), allowed ? [other] : [], mustKeep);
    assert.notEqual(plan.recommendedReason, 'Best');
  }
});

test('BYOK filters protected aliases before recommending or pricing an option', async t => {
  const { net, call } = await startHub(t, WITH_AI);
  net.ai = aiJson({ recommendedOption: 'A', recommendedReason: 'Buy the new amulet', shoppingOptions: {
    A: { items: [rare('amulet'), rare('Ring 2'), rare('Main Hand')] }, B: { items: [rare('Boots')] },
  } });
  const plan = await instantPlan(call, { playstyle: { mustKeep: 'Keep Storm Heart, both rings and my wand' } });
  assert.equal(plan.recommendedOption, 'B');
  assert.deepEqual(cardsOf(plan).map(card => card.slot), ['Boots']);
  assert.ok(net.searches().length);
  for (const search of net.searches()) assert.equal(search.body.query.filters.type_filters.filters.category.option, 'armour.boots');
});

test('Must Keep protects complete names, lists and individual rings before searching Trade', async t => {
  const { net, call } = await startHub(t, WITH_AI);
  const build = { ...BUILD, equipped: { ...BUILD.equipped, Belt: { name: 'Headhunter' }, Amulet: { name: 'Astramentis' },
    Gloves: { name: 'Hand of Wisdom and Action' }, 'Body Armour': { name: 'Kraken Keep' },
    'Ring 2': { name: 'The Eternal Spark' }, 'Weapon 1 Swap': { name: 'Second Wind', baseType: 'Wand' } } };
  for (const [mustKeep, locked, allowed = 'Boots'] of [
    ['Keep my amulet, ring and belt, boots can change', ['Amulet', 'Ring 1', 'Belt']],
    ['Keep Headhunter, Astramentis and my ring, boots can be replaced', ['Amulet', 'Ring 1', 'Belt']],
    ['Headhunter and Astramentis, my boots can go', ['Amulet', 'Belt']],
    ['Keep my ring and boots can change', ['Ring 1', 'Ring 2']],
    ['Keep Headhunter, boots can be upgraded', ['Belt']],
    ['Everything except my ring can change', ['Ring 1', 'Ring 2']],
    ['All my gear except Headhunter can change', ['Belt']],
    ["Don't change anything except my boots", ['Belt', 'Amulet', 'Ring 1']],
    ['Keep my amulet, it is old but strong, and my ring', ['Amulet', 'Ring 1']],
    ["I'm not changing my amulet", ['Amulet']],
    ['Keep Hand of Wisdom and Action, my Kraken Keep and The Eternal Spark', ['Gloves', 'Body Armour', 'Ring 2']],
    ['Keep my boots. Only replace the amulet if it works with my boots', ['Boots'], 'Amulet'],
    ['Keep my second ring. Replace my first ring', ['Ring 2'], 'Ring 1'],
    ['Keep Second Wind', ['Main Hand Set 2', 'Main Hand (Set 2)', 'Weapon 1 Swap'], 'Main Hand'],
    ...['Jewel', 'Charm', 'Flask'].flatMap(slot => [
      ['Keep my ' + slot + 's', [slot]], ['Keep everything except my ' + slot + 's', ['Boots'], slot],
    ]),
  ]) {
    net.ai = aiJson(planWith([...locked, allowed].map(slot => rare(slot))));
    const plan = await instantPlan(call, { build, playstyle: { mustKeep } });
    assert.deepEqual(cardsOf(plan).map(item => item.slot), [allowed], mustKeep);
  }
  net.ai = aiJson(planWith([rare('Boots')]));
  const plan = await instantPlan(call, { build, playstyle: { mustKeep: 'Keep boots' } });
  assert.match(plan.summary, /Must Keep protects all suggested slots/);
  assert.ok(!plan.parseWarning);
});

test('Keeping a weapon does not lock empty or non-weapon off hands', async t => {
  const { net, call } = await startHub(t, WITH_AI);
  for (const slot of ['Focus', 'Shield', 'Buckler', 'Quiver']) for (const worn of [true, false]) {
    const equipped = { ...BUILD.equipped, ...(worn && { 'Weapon 2': { baseType: slot } }) };
    net.ai = aiJson(planWith([rare('Main Hand'), rare(slot, { tradeCategory: 'armour.' + slot.toLowerCase() })]));
    const plan = await instantPlan(call, { build: { ...BUILD, equipped }, playstyle: { mustKeep: 'Keep my weapon' } });
    assert.deepEqual(cardsOf(plan).map(item => item.slot), [slot], slot);
  }
});

test('An exact first-page failure retries every ID before reserving the Lab recipe on fallback', async t => {
  const { net, call } = await startHub(t, WITH_AI);
  const text = 'Allocates Shattering Daze';
  const ids = Array.from({ length: 11 }, (_, i) => 'listing00' + i);
  let failed = false;
  net.trade = (url, init) => {
    if (url.endsWith('/stats')) return json({ result: [{ id: 'enchant', entries: [{ id: 'enchant.stat_2954116742|64415', text }] }] });
    if (url.includes('/search/')) return JSON.parse(init.body).query.stats[0].filters.length
      ? json({ id: 'exact', total: ids.length, result: ids }) : json({ id: 'relaxed', total: 2, result: ['cheap0001', 'costly001'] });
    if (!failed) { failed = true; throw new Error('transient fetch failure'); }
    if (url.includes('cheap0001')) return json({ result: [25, 40].map(amount => ({ id: 'listing' + amount, item: { name: 'Astramentis', frameType: 3 },
      listing: { price: { amount, currency: 'exalted' } } })) });
    return json({ result: [] });
  };
  net.ai = aiJson(planWith([{ kind: 'Unique', uniqueName: 'Astramentis', slot: 'Amulet', estimatedCost: '40 ex', targetStats: [text] }]));
  const [item] = cardsOf(await instantPlan(call, { budget: '40 ex', pobLab: { anointments: [{ name: 'Shattering Daze', totalEx: 15 }] } }));
  assert.equal(item.tradeSearchStatus, 'partial');
  assert.deepEqual(item.extraListingIds, ids);
  const more = async ids => (await call('/api/trade/fetch-more', { queryId: item.liveQueryId, ids, continuationToken: item.continuationToken })).body;
  await more(ids.slice(0, 10));
  assert.equal(net.searches().length, 1);
  const fallback = await more(ids.slice(10));
  assert.deepEqual(net.searches().map(s => s.body.query.filters.trade_filters.filters.price.max), [40, 25]);
  assert.deepEqual(fallback.listings.map(row => row.amount), [25]);
});

test('Must Keep resolves permissions and exceptions across lists, conditions, names and hand qualifiers', async t => {
  const { net, call } = await startHub(t, WITH_AI);
  const build = { ...BUILD, jewels: [{ name: 'Megalomaniac', slot: 'Tree Jewel 123' }], equipped: {
    ...BUILD.equipped, Amulet: { name: 'Astramentis' }, Belt: { name: 'Headhunter' }, 'Body Armour': { name: "Kaom's Heart" },
    'Weapon 1 Swap': { name: 'Second Wind', baseType: 'Dueling Wand' }, 'Weapon 2': { baseType: 'Shield' },
    'Life Flask': { name: 'Greater Life Flask' }, 'Mana Flask': { name: 'Greater Mana Flask' },
  } };
  const gear = ['Boots', 'Gloves', 'Helmet', 'Belt', 'Amulet'];
  const check = async (mustKeep, locked, slots = gear) => {
    net.ai = aiJson(planWith(slots.map(slot => rare(slot, { tradeCategory: '' }))));
    const plan = await instantPlan(call, { build, playstyle: { mustKeep, economyMode: 'ssf' } });
    assert.deepEqual(cardsOf(plan).map(card => card.slot), slots.filter(slot => !locked.includes(slot)), mustKeep);
  };
  const exceptBoots = gear.slice(1);
  for (const phrase of ['Keep everything, but my boots can change', "Don't change anything, but my boots can be replaced",
    'Only my boots can change', 'I only want to change my boots']) await check(phrase, exceptBoots);
  for (const phrase of ['Change everything, but my belt stays', 'Do not touch my belt', 'Keep my Headhunter, nothing else',
    "Headhunter, that's all", "Keep Headhunter, I don't care about the rest", 'Just my belt, nothing else matters',
    'My belt, that is all', 'My gear is bad, keep my belt', 'Keep my belt, open to anything']) await check(phrase, ['Belt']);
  for (const phrase of ['Nothing', 'Keep nothing', 'Nothing to keep', 'Nothing, change whatever you want',
    "I don't mind changing anything", 'No preference, change anything', 'Replace anything, I want to stay CI',
    'Replace my boots, I want to stay evasion based', 'Swap my boots, stay under 50 ex',
    'Change my boots and belt and stay with energy shield']) await check(phrase, []);
  await check('Keep my main hand and off hand in set 2', ['Weapon 1 Swap', 'Weapon 2 Swap'],
    ['Weapon 1', 'Weapon 2', 'Weapon 1 Swap', 'Weapon 2 Swap']);
  for (const phrase of ['Only change my boots', 'Change only my boots', 'Keep all but my boots',
    'Nothing except my boots can change', 'Keep the rest, change my boots', 'Keep everything but my boots',
    'Boots can change if cheap, but keep everything else', 'Boots can go, keep the rest']) await check(phrase, exceptBoots);
  for (const phrase of ['Keep my gear', 'Keep all of my gear', 'Keep all my gear', 'Nothing can change']) await check(phrase, gear);
  for (const noun of ['Everything', 'Anything', 'All my gear', 'All of my gear']) {
    for (const except of ['except', 'but']) for (const predicate of ['can change', 'may change', 'can go', 'can be replaced']) {
      await check([noun, except, 'my belt', predicate].join(' '), ['Belt']);
    }
  }
  for (const phrase of ['If possible, keep my belt', 'Unless it is a huge upgrade, keep my belt',
    'Keep my belt; boots, gloves and helmet can change', 'Keep my belt, boots, gloves and helmet can change',
    'Keep Headhunter but gloves can change',
    'Keep my belt, but you can change my boots and helmet', 'You can change boots, keep the belt']) await check(phrase, ['Belt']);
  for (const phrase of ['Replace my boots if they are under 30% movement speed, keep my amulet and belt',
    'Keep my belt if possible, and my amulet', 'Keep my belt and amulet but gloves can go',
    'You can replace my boots, but not my amulet or belt', 'Keep my amulet and belt, boots can be upgraded',
    'Keep Astramentis and Headhunter, my boots can go']) await check(phrase, ['Amulet', 'Belt']);
  for (const phrase of ['Boots, gloves and helmet can change', 'Boots, Helmet, and Gloves can be replaced',
    'You can change my boots', 'You may replace boots and gloves']) await check(phrase, []);
  for (const phrase of ['Boots can change, but not my amulet', 'Upgrade my boots but not my amulet',
    'Change my boots, but not my amulet', 'Change boots but amulet stays', 'Not changing my amulet but boots can change']) {
    await check(phrase, ['Amulet']);
  }
  for (const prefix of ['Keep', "Don't replace", 'Never sell', 'Not changing']) for (const lock of gear) {
    for (const free of gear.filter(slot => slot !== lock)) for (const predicate of ['can change', 'may change', 'can go']) {
      await check(prefix + ' ' + lock + ' but ' + free + ' ' + predicate, [lock]);
    }
  }
  await check('Keep Headhunter (best upgrade so far), boots and gloves', ['Belt', 'Boots', 'Gloves']);
  await check('Keep my boots I got from trade, gloves and belt', ['Belt', 'Boots', 'Gloves']);
  await check('Keep my weapon swap, boots and Headhunter', ['Weapon 1', 'Boots', 'Belt'], ['Weapon 1', ...gear.slice(0, 4)]);
  for (const condition of ['if', 'unless', 'provided that', 'as long as']) {
    await check('Keep my belt. Replace my boots ' + condition + ' they work with my belt, and keep my amulet', ['Belt', 'Amulet']);
  }
  for (const phrase of ['Keep Weapon 1 Swap', 'Keep Main Hand (Set 2)', 'Keep Second Wind', 'Keep Weapon 1 Swap. Replace Weapon 1']) {
    await check(phrase, ['Weapon 1 Swap', 'Main Hand Set 2'], ['Weapon 1', 'Weapon 1 Swap', 'Main Hand Set 2', 'Weapon 2 Swap']);
  }
  await check('Keep both hands, but replace my off hand', ['Weapon 1'], ['Weapon 1', 'Weapon 2']);
  for (const phrase of ['Keep my life flask', 'Keep my life flask. Replace my mana flask']) {
    await check(phrase, ['Life Flask'], ['Life Flask', 'Mana Flask']);
  }
  await check('Keep life and mana flasks', ['Life Flask', 'Mana Flask'], ['Life Flask', 'Mana Flask', 'Boots']);
  await check('Keep my mana flask', ['Mana Flask'], ['Life Flask', 'Mana Flask']);
  for (const name of ["Kaom's Heart", 'Kaom’s Heart']) {
    await check('Keep ' + name + ' and Megalomaniac', ['Body Armour', 'Jewel'], ['Body Armour', 'Jewel', 'Boots']);
  }
  build.jewels.push({ name: 'Storm Eye', slot: 'Tree Jewel 456' });
  for (const phrase of ['Keep Megalomaniac', 'Keep Megalomaniac, replace Storm Eye']) {
    await check(phrase, ['Tree Jewel 123'], ['Tree Jewel 123', 'Tree Jewel 456']);
    await check(phrase, ['Jewel (Megalomaniac)'], ['Jewel (Megalomaniac)', 'Jewel (Storm Eye)']);
  }
  delete build.equipped['Life Flask'];
  delete build.equipped['Mana Flask'];
  build.flasks = [{ slot: 'Flask 1', name: 'Olroth’s Resolve', baseType: 'Ultimate Life Flask' },
    { slot: 'Flask 2', name: "Lavianga's Spirits", baseType: 'Ultimate Mana Flask' }];
  build.charms = [{ slot: 'Charm 1', name: 'Nascent Hope' }];
  const slots = ['Life Flask', 'Mana Flask', 'Charm', 'Belt'];
  await check("Olroth's Resolve + Headhunter", ['Life Flask', 'Belt'], slots);
  await check("Keep Lavianga’s Spirits and Nascent Hope", ['Mana Flask', 'Charm'], slots);
  assert.equal(net.searches().length, 0);
});

test('Must Keep binds whole-gear defaults, local commands and explicit sockets before filtering cards', async t => {
  const { net, call } = await startHub(t, WITH_AI);
  const build = { ...BUILD, equipped: {
    'Weapon 1': { baseType: 'Wand' }, 'Weapon 2': { baseType: 'Shield' },
    'Weapon 1 Swap': { baseType: 'Staff' }, 'Weapon 2 Swap': { baseType: 'Shield' },
    Belt: { name: 'Headhunter', rarity: 'UNIQUE' }, Amulet: { name: 'Astramentis', rarity: 'Unique' },
    Boots: { name: 'Storm Road', rarity: 'Rare' },
  }, jewels: [{ name: 'Megalomaniac', slot: 'Tree Jewel 123' }, { name: 'Voices', slot: 'Tree Jewel 456' }] };
  const gear = ['Boots', 'Belt', 'Amulet'];
  const check = async (mustKeep, locked, slots = gear) => {
    const items = slots.map(slot => rare(slot, { tradeCategory: '', ...(slot === 'Jewel' && { title: 'Replace Megalomaniac with Voices' }) }));
    net.ai = aiJson(planWith(items));
    const plan = await instantPlan(call, { build, playstyle: { mustKeep, economyMode: 'ssf' } });
    assert.deepEqual(cardsOf(plan).map(card => card.slot), slots.filter(slot => !locked.includes(slot)), mustKeep);
  };
  for (const text of ['Keep everything as is', 'Keep everything I have', 'Everything must stay', 'All my gear must stay',
    "Don't replace anything I have", 'Nothing should be replaced', 'Keep it all', 'Touch nothing', 'Change nothing',
    'Nothing is allowed to change', 'Keep my belt, touch nothing else']) await check(text, gear);
  for (const text of ["I don't need to keep anything", "Don't keep anything", 'Keep nothing', 'Nothing to keep']) await check(text, []);
  for (const text of ['Boots can go, everything else stays', 'Everything stays except my boots',
    'Upgrade my boots, leave everything else alone', 'Upgrade boots only', 'Just upgrade my boots', 'Keep all my uniques']) {
    await check(text, ['Belt', 'Amulet']);
  }
  for (const action of ['replace', 'change', 'upgrade', 'sell', 'touch']) {
    for (const negation of ["Don't", 'Never', 'Do not', "Please don't"]) {
      for (const aside of ['', ', whatever you do,', ', ever', ', under any circumstances,', ', for any reason,']) {
        for (const [noun, slot] of [['Headhunter', 'Belt'], ['belt', 'Belt'], ['amulet', 'Amulet']]) {
          await check(negation + aside + ' ' + action + ' my ' + noun, [slot]);
        }
      }
    }
    for (const phrase of ['only ' + action + ' boots', 'just ' + action + ' my boots', action + ' boots only']) {
      await check(phrase, ['Belt', 'Amulet']);
    }
  }
  for (const first of ['Boots can change', 'Replace my boots', 'Boots can go']) {
    for (const predicate of ['has to stay', 'needs to stay', 'must stay', 'will stay', 'stays']) await check(first + ', my belt ' + predicate, ['Belt']);
  }
  const hands = ['Weapon 1', 'Weapon 2', 'Weapon 1 Swap', 'Weapon 2 Swap'];
  for (const phrase of ['Keep swap weapon', 'Keep my swap weapon']) await check(phrase, ['Weapon 1 Swap'], hands);
  for (const [first, target] of [['my main hand', 'Weapon 1'], ['weapon 1', 'Weapon 1'], ['my off hand', 'Weapon 2'], ['both hands', 'Weapon 2']]) {
    for (const link of [' and ', ', ', ' plus ']) for (const second of ['my set 2 staff', 'the set 2 shield', 'set 2 weapons']) {
      await check('Keep ' + first + link + second, [target], [target, 'Belt']);
    }
  }
  await check('Keep main hand and off hand in set 2', hands.slice(2), hands);
  await check('Keep my main hand and the set 2 shield', ['Weapon 1', 'Weapon 2 Swap'], hands);
  await check('Keep my off hand and my set 2 staff', ['Weapon 2', 'Weapon 1 Swap'], hands);
  await check('Keep both hands and my set 2 staff', hands.slice(0, 3), hands);
  await check('Keep armour.boots', ['Boots'], ['Body Armour', 'Boots', 'Belt']);
  for (const ring of ['ring', 'rings']) for (const sep of [' and ', ' & ', '/']) {
    await check('Keep ' + ring + ' 1' + sep + '2', ['Ring 1', 'Ring 2'], ['Ring 1', 'Ring 2', 'Belt']);
  }
  for (const word of ['armor', 'armour', 'chestpiece']) await check('Keep my ' + word, ['Body Armour'], ['Body Armour', 'Belt']);
  await check('Keep necklace', ['Amulet']);
  await check('Keep jewelry', ['Amulet', 'Ring 1', 'Ring 2'], ['Amulet', 'Ring 1', 'Ring 2', 'Belt']);
  for (const text of ['Keep Tree Jewel 123', 'Keep Megalomaniac']) await check(text, ['Tree Jewel 123', 'Jewel'], ['Tree Jewel 123', 'Tree Jewel 456', 'Jewel']);
  await check('Keep Voices', ['Tree Jewel 456'], ['Tree Jewel 123', 'Tree Jewel 456', 'Jewel']);
  for (const text of ['I want to keep my Headhunter', 'It is important to keep Headhunter', "Money isn't an issue, keep Headhunter"]) {
    await check(text, ['Belt']);
  }
  await check('I have no currency, keep my amulet', ['Amulet']);
  await check('I want to keep all my gear', gear);
  assert.equal(net.searches().length, 0);
});

test('An unresolved recipe that exhausts the budget clears the preliminary Trade link', async t => {
  const { net, call } = await startHub(t, WITH_AI);
  net.trade = () => json({}, 503);
  for (const kind of ['Rare', 'Unique']) {
    net.ai = aiJson(planWith([{ kind, slot: 'Amulet', ...(kind === 'Unique' && { uniqueName: 'Astramentis' }),
      estimatedCost: '25 ex + 20 ex anoint', targetStats: ['Allocates Shattering Daze'] }]));
    const plan = await instantPlan(call, { budget: '20 ex' });
    const [card] = cardsOf(plan);
    assert.equal(card.tradeSearchStatus, 'insufficient_budget');
    assert.equal(card.tradeUrl, null);
    assert.equal(card.estimatedCost, 'Above your budget');
    assert.match(card.tradeSearchNote, /budget.*no live Trade search/i);
    assert.notEqual(plan.recommendedOption, 'A');
  }
  assert.equal(net.searches().length, 0);
});

test('An inclusive anointment quote can buy the finished amulet, while an excluded recipe stays extra', async t => {
  const { net, call } = await startHub(t, WITH_AI);
  const text = 'Allocates Shattering Daze';
  net.trade = (url, init) => {
    if (url.endsWith('/stats')) return json({ result: [{ id: 'enchant', entries: [{ id: 'enchant.stat_2954116742|64415', text }] }] });
    if (url.includes('/search/')) {
      const query = JSON.parse(init.body).query;
      assert.equal(query.filters.trade_filters.filters.price.max, 40);
      return json({ id: 'exact', total: 1, result: ['finished1'] });
    }
    return json({ result: [{ id: 'finished1', item: { name: 'Astramentis', frameType: 3, enchantMods: [text] },
      listing: { price: { currency: 'exalted', amount: 30 } } }] });
  };
  for (const [note, budget] of [['included', '40 ex'], ['not included', '60 ex']]) {
    net.ai = aiJson(planWith([{ kind: 'Unique', uniqueName: 'Astramentis', slot: 'Amulet', estimatedCost: '40 ex (15 ex anoint ' + note + ')', targetStats: [text] }]));
    const [item] = cardsOf(await instantPlan(call, { budget, pobLab: { anointments: [{ name: 'Shattering Daze', totalEx: 15 }] } }));
    assert.equal(item.liveListings[0]?.id, 'finished1', item.tradeSearchNote);
  }
});

test('Finished amulet caps include the recipe once in either currency and Save Up', async t => {
  const { net, call } = await startHub(t, WITH_AI);
  const text = 'Allocates Shattering Daze';
  net.trade = (url, init) => {
    if (url.endsWith('/stats')) return json({ result: [{ id: 'enchant', entries: [{ id: 'enchant.stat_2954116742|64415', text }] }] });
    if (url.includes('/search/')) return json({ id: 'exact', total: 1, result: ['finished1'] });
    const { option, max } = net.searches().at(-1).body.query.filters.trade_filters.filters.price;
    return json({ result: [{ id: 'finished1', item: { frameType: 2, enchantMods: [text] },
      listing: { price: { currency: option, amount: max * 0.9 } } }] });
  };
  for (const [estimatedCost, budget, max, key = 'A'] of [
    ['40 ex (30 ex anoint included)', '20 ex', 20], ['2 div (1 div anoint included)', '2 div', 2],
    ['25 ex + 15 ex for anoint', '40 ex', 40], ['75 ex (30 ex anoint included)', '40 ex', 75, 'C'],
    ['40 ex (15 ex anoint included, 10 ex catalysts extra)', '45 ex', 35],
  ]) for (const kind of ['Rare', 'Unique']) {
    const item = { slot: 'Amulet', kind, estimatedCost, targetStats: [text], ...(kind === 'Unique' && { uniqueName: 'Astramentis' }) };
    net.ai = aiJson(planWith([], { shoppingOptions: { [key]: { items: [item] } } }));
    const plan = await instantPlan(call, { budget });
    const card = plan.shoppingOptions[key].items[0];
    assert.equal(card.liveListings[0]?.id, 'finished1', estimatedCost + ' ' + card.tradeSearchNote);
    const price = net.searches().at(-1).body.query.filters.trade_filters.filters.price;
    assert.equal(price.max, max, estimatedCost);
    assert.equal(price.option, budget.includes('div') ? 'divine' : 'exalted');
    if (key === 'C') assert.equal(price.min, 50);
  }
});

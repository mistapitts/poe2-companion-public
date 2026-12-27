'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const zlib = require('node:zlib');
const isolated = require('./helpers/isolated-env');

const { createLocalHubServer } = require('../hub/server');
const { AgentInboxManager } = require('../hub/agent-inbox');
const { createConfigStore } = require('../hub/config');
const { evaluateItemCraftAndValue, parsePoe2Item } = require('../hub/item-parser');
const { POB_PARSER_VERSION, normalizeUniqueName, parsePobXml, resolveTradeStatFilter } = require('../hub/pob-parser');
const { detectCraftingChassis } = require('../hub/rare-auto-pricer');
const { Poe2TradeClient } = require('../hub/trade');

const LEAGUE = 'Test League';
const windowsOnly = process.platform === 'win32' ? false : 'Windows paths';
const hubJson = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const hubNever = (signal) => new Promise((_resolve, reject) => { signal?.addEventListener('abort', () => reject(signal.reason), { once: true }); });
const hubQuiet = () => new Promise((resolve) => setTimeout(resolve, 120));
const hubTempDir = (name) => fs.mkdtempSync(path.join(isolated.root, `hub-${name}-`));

async function hubWaitFor(check, what) {
  for (let i = 0; !check(); i += 1) {
    assert.ok(i < 400, `Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Fails instead of waiting forever for something that never ends. */
function hubSoon(promise, what) {
  let timer;
  const late = new Promise((_resolve, reject) => { timer = setTimeout(reject, 2000, new Error(`Timed out waiting for ${what}`)); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** poe.ninja's currency page. `exalted` holds what one unit costs in Exalted Orbs. */
function hubNinjaPage(exalted) {
  return require('./helpers/fake-internet').historyBody(LEAGUE,
    Object.entries(exalted).filter(([,price])=>Number.isFinite(price) && price>0).map(([id,price])=>[id,'exalted',1,price]));
}

const HUB_STATS = [
  { id: 'explicit', entries: [
    { id: 'explicit.stat_3299347043', text: '# to maximum Life', type: 'explicit' },
    { id: 'explicit.stat_3372524247', text: '#% to Fire Resistance', type: 'explicit' },
    { id: 'explicit.stat_2974417149', text: '#% increased Spell Damage', type: 'explicit' },
    { id: 'explicit.stat_2891184298', text: '#% increased Cast Speed', type: 'explicit' },
  ] },
  { id: 'augment', entries: [
    { id: 'rune.stat_2974417149', text: '#% increased Spell Damage', type: 'augment' },
    { id: 'rune.stat_3372524247', text: '#% to Fire Resistance', type: 'augment' },
  ] },
];
const HUB_ITEMS = [
  { id: 'accessory', entries: [{ type: 'Sapphire Ring' }, { type: 'Ruby Ring' }] },
  { id: 'weapon', entries: [{ type: 'Chiming Staff' }] },
  { id: 'armour', entries: [{ type: 'Trimmed Greaves' }, { type: 'Vaal Greaves' }] },
];

/**
 * The real hub with its real price, Trade and AI clients. Only the internet is replaced: `net.ninja`, `net.trade` and
 * `net.ai` answer the requests, and `net.log` lists them. `saved` is a settings file from an earlier start.
 */
async function startTestHub(t, { settings = {}, saved = null, safeStorage } = {}) {
  const realFetch = globalThis.fetch;
  const net = {
    log: [],
    ninja: () => { throw new Error('exchange history is down'); },
    trade: (url) => (/\/search\//.test(url) ? hubJson({ id: 'q1', total: 0, result: [] })
      : hubJson({ result: /\/stats$/.test(url) ? HUB_STATS : /\/items$/.test(url) ? HUB_ITEMS : [] })),
    ai: () => { throw new Error('no AI answer is prepared'); },
    of: (kind) => net.log.filter((entry) => entry.kind === kind),
    searches: () => net.log.filter((entry) => /\/search\//.test(entry.url)),
  };
  const fakeFetch = async (input, init = {}) => {
    const url = String(input?.url || input);
    const kind = require('./helpers/fake-internet').isOfficialExchangeRequest(url,init) ? 'ninja' : /pathofexile\.com/.test(url) ? 'trade' : /openrouter\.ai/.test(url) ? 'ai' : '';
    if (!kind) {
      if (new URL(url).hostname === '127.0.0.1') return realFetch(input, init);
      throw new Error('An external fixture request was not mocked');
    }
    net.log.push({ kind, url, signal: init.signal, body: typeof init.body === 'string' ? JSON.parse(init.body) : null });
    init.signal?.throwIfAborted();
    return net[kind](url, init);
  };
  t.mock.method(globalThis, 'fetch', fakeFetch);

  const dir = hubTempDir('hub');
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir);
  const settingsFile = path.join(dataDir, 'settings.json');
  const inboxDir = path.join(dir, 'inbox');
  fs.writeFileSync(settingsFile, JSON.stringify({ agentInboxDir: inboxDir, agentAnswersDir: '', poe2League: LEAGUE, ...(typeof saved === 'function' ? saved(dir) : saved) }));
  const hub = createLocalHubServer({ dataDir, watchAnswers: false, fetchImpl: fakeFetch, ...(safeStorage ? { safeStorage } : {}) });
  await new Promise((resolve) => hub.server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { hub.server.closeAllConnections(); hub.server.close(resolve); }));
  const { port } = hub.server.address();

  /** `cancel` closes the connection the way the app does when the player cancels or closes the panel. */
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
  if (Object.keys(settings).length) {
    const res = await call('/api/settings', settings);
    assert.equal(res.status, 200, res.body.error);
  }
  return { net, dir, dataDir, settingsFile, inboxDir, inbox: hub.agentInbox, request, call };
}

const hubQuestions = (root) => { try { return fs.readdirSync(path.join(root, 'questions')); } catch { return []; } };
/** As if the folder had been swapped for a file of the same name. */
const hubMakeFile = (dir) => { fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(path.dirname(dir), { recursive: true }); fs.writeFileSync(dir, 'x'); };

const HUB_AI = { aiMode: 'api', aiProvider: 'openrouter', apiKey: 'test-key-for-a-fake-provider', goalTriageMode: 'api' };
const HUB_BUILD = {
  characterName: 'Hero', level: 85, className: 'Ranger', mainSkillName: 'Lightning Spear',
  stats: { life: 2200, energyShield: 200, fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 0 },
  equipped: { Boots: { name: 'Old Boots', baseType: 'Trimmed Greaves', rarity: 'RARE', mods: [] } },
};
const hubPlan = (plan) => () => hubJson({ choices: [{ message: { content: JSON.stringify(plan) }, finish_reason: 'stop' }] });
const hubRare = (slot, extra = {}) => ({ slot, kind: 'Rare Blueprint', title: `${slot} upgrade`, tradeCategory: slot === 'Boots' ? 'armour.boots' : 'accessory.ring', ...extra });
const hubQueryOf = (tradeUrl) => JSON.parse(zlib.gunzipSync(Buffer.from(tradeUrl.split('/').at(-1), 'base64url')));

// ---------------------------------------------------------------- Saved builds

test('RC15 P2 a build carries the version of the parser that read it, which is newer than the one before these fixes', () => {
  const build = parsePobXml('<PathOfBuilding2><Build level="80" className="Ranger"/><Items/><Skills/><Tree/></PathOfBuilding2>');
  assert.ok(Number.isInteger(POB_PARSER_VERSION) && POB_PARSER_VERSION > 2);
  assert.equal(build.parserVersion, POB_PARSER_VERSION);
});

// ---------------------------------------------------------------- Agent inbox

test('RC15 P2 a saved inbox that cannot be used is reported and replaced at the start, and used again once it works', async (t) => {
  const cases = {
    'answers folder is a file': (dir) => ({ bad: path.join(dir, 'my-answers'), saved: { agentAnswersDir: path.join(dir, 'my-answers') } }),
    'inbox is a file': (dir) => ({ bad: path.join(dir, 'my-inbox'), saved: { agentInboxDir: path.join(dir, 'my-inbox') } }),
    'questions folder is a file': (dir) => ({ bad: path.join(dir, 'my-inbox', 'questions'), saved: { agentInboxDir: path.join(dir, 'my-inbox') } }),
    'answers folder of the inbox is a file': (dir) => ({ bad: path.join(dir, 'my-inbox', 'answers'), saved: { agentInboxDir: path.join(dir, 'my-inbox') } }),
    'inbox below a file': (dir) => ({ bad: path.join(dir, 'gone'), saved: { agentInboxDir: path.join(dir, 'gone', 'inbox') } }),
  };
  for (const [name, prepare] of Object.entries(cases)) {
    let chosen;
    const { dir, inbox, call } = await startTestHub(t, {
      saved: (root) => { chosen = prepare(root); hubMakeFile(chosen.bad); return { aiMode: 'agent-inbox', ...chosen.saved }; },
    });
    const { body } = await call('/api/settings');
    assert.equal(body.agentInboxWarnings.length, 1, `${name}: ${JSON.stringify(body.agentInboxWarnings)}`);
    assert.ok(body.agentInboxWarnings[0].message.includes(chosen.bad), `${name}: ${body.agentInboxWarnings[0].message}`);

    // Whatever was replaced, a question gets through and its answer comes back.
    const asked = await call('/api/ask', { question: 'Where is the vendor?' });
    assert.equal(asked.status, 200, `${name}: ${JSON.stringify(asked.body)}`);
    assert.ok(!asked.body.answerTargetJson.startsWith(chosen.bad), name);
    fs.writeFileSync(asked.body.answerTargetJson, JSON.stringify({ questionId: asked.body.questionId, answer: 'In town.' }));
    assert.deepEqual(inbox.scanAnswersFolder().map(({ answer }) => answer), ['In town.'], name);

    fs.rmSync(chosen.bad);
    const again = await call('/api/ask', { question: 'And the stash?' });
    assert.equal(again.status, 200, name);
    const wanted = { inboxDir: path.join(dir, 'inbox'), ...Object.fromEntries(Object.entries({ inboxDir: chosen.saved.agentInboxDir, answersDir: chosen.saved.agentAnswersDir }).filter(([, value]) => value)) };
    assert.equal(path.dirname(again.body.answerTargetJson), wanted.answersDir || path.join(wanted.inboxDir, 'answers'), `${name}: the chosen folder is back in use`);
    assert.equal(hubQuestions(wanted.inboxDir).includes(again.body.questionId), true, name);
    assert.deepEqual((await call('/api/settings')).body.agentInboxWarnings, [], name);
  }
});

test('RC15 P2 a question whose answer could not be written is refused, and the message names the folder at fault', async (t) => {
  const { dir, inboxDir, call } = await startTestHub(t, { saved: { aiMode: 'agent-inbox' } });
  const answers = path.join(dir, 'answers-elsewhere');
  const coach = path.join(dir, 'coach');
  const saved = await call('/api/settings', { agentAnswersDir: answers, agentSingleInbox: false, agentFeatureInboxes: { buildCoach: coach } });
  assert.equal(saved.status, 200, saved.body.error);

  hubMakeFile(answers);
  hubMakeFile(path.join(coach, 'answers'));
  for (const [route, body, folder, root] of [
    ['/api/ask', { question: 'Where to?' }, answers, inboxDir],
    ['/api/build/chat', { question: 'What now?', build: HUB_BUILD }, path.join(coach, 'answers'), coach],
    ['/api/build/ask', { question: 'What now?', build: HUB_BUILD }, path.join(coach, 'answers'), coach],
  ]) {
    const res = await call(route, body);
    assert.deepEqual([res.status, res.body.code], [503, 'INBOX_UNAVAILABLE'], `${route}: ${JSON.stringify(res.body)}`);
    assert.ok(res.body.error.includes(`${folder} `), res.body.error);
    assert.deepEqual(hubQuestions(root), [], route);
  }
  const { agentInboxWarnings } = (await call('/api/settings')).body;
  assert.deepEqual(agentInboxWarnings.map(({ feature }) => feature), ['global', 'buildCoach']);
  assert.ok(agentInboxWarnings[0].message.includes(answers) && !agentInboxWarnings[0].message.includes(`${inboxDir} `), agentInboxWarnings[0].message);
  assert.ok(agentInboxWarnings[1].message.includes(path.join(coach, 'answers')), agentInboxWarnings[1].message);
});

test('RC15 a drive root can be an inbox although Windows refuses to create it', async (t) => {
  const { dir, call, inbox } = await startTestHub(t, { saved: { aiMode: 'agent-inbox' } });
  const drive = path.join(dir, 'drive');
  fs.mkdirSync(drive);
  const realMkdir = fs.mkdirSync;
  t.mock.method(fs, 'mkdirSync', (target, ...rest) => {
    if (path.resolve(String(target)) === drive) throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
    return realMkdir(target, ...rest);
  });
  const res = await call('/api/settings', { agentInboxDir: drive });
  assert.equal(res.status, 200, res.body.error);
  assert.deepEqual(res.body.agentInboxWarnings, []);
  inbox.createQuestion({ question: 'Hi' });
  assert.equal(hubQuestions(drive).length, 1);
});

/** The folders and features that instructions name for their reader, and what they tell it to leave alone. */
function hubDuties(markdown) {
  const [, own] = markdown.match(/You answer: \*\*(.*?)\*\*/);
  return { own: own.split(', '), left: [...markdown.matchAll(/^ {2}- \*\*(.*?) \(`/gm)].map(([, label]) => label), saysLeave: /Leave the other/.test(markdown) };
}

test('RC15 P2 agents that share a folder are told to answer every question in it', async (t) => {
  const { dir, inbox, call } = await startTestHub(t, { saved: { aiMode: 'agent-inbox' } });
  const main = path.join(dir, 'main');
  const shared = path.join(dir, 'shared');
  const link = path.join(dir, 'link-to-shared');
  fs.mkdirSync(shared);
  fs.symlinkSync(shared, link, 'junction');
  const labels = { askAi: 'Ask AI', goalTriage: 'Quick Goal Help', upgradeShopper: 'Upgrade Shopper', buildCoach: 'Build Coach' };
  const save = async (agentFeatureInboxes, agentAnswersDir = '') => {
    for (const { id } of inbox.listQuestions({ status: 'open' })) inbox.recordAnswer(id, { answer: 'Done.' });
    const res = await call('/api/settings', { agentInboxDir: main, agentAnswersDir, agentSingleInbox: false, agentFeatureInboxes: { askAi: '', goalTriage: '', upgradeShopper: '', buildCoach: '', ...agentFeatureInboxes } });
    assert.equal(res.status, 200, res.body.error);
  };
  /** Checks one agent: `own` are the features whose questions arrive in `root`. */
  const check = async (root, own, answersDir = path.join(root, 'answers')) => {
    const others = Object.keys(labels).filter((key) => !own.includes(key));
    const instructions = [...own.map((key) => `?feature=${key}`), ...(root === main ? [''] : [])];
    const texts = [fs.readFileSync(path.join(root, 'AGENT_INSTRUCTIONS.md'), 'utf8')];
    for (const query of instructions) {
      const { body } = await call(`/api/agent/instructions${query}`);
      texts.push(body.markdown);
      assert.deepEqual([...body.features].sort(), [...own].sort(), query);
      assert.equal(fs.realpathSync.native(body.answersDir), fs.realpathSync.native(answersDir), query);
      const { pathname, search } = new URL(body.endpoints.openQuestions);
      const open = (await call(pathname + search)).body.questions;
      assert.deepEqual([...new Set(open.map(({ feature }) => feature))].sort(), [...own].sort(), `${query} ${search}`);
      for (const question of open) {
        assert.equal(fs.realpathSync.native(path.dirname(question.answerTargetJson)), fs.realpathSync.native(body.answersDir), 'The question and the instructions name one answers folder');
      }
    }
    for (const markdown of texts) {
      const duties = hubDuties(markdown);
      assert.deepEqual(duties.own.sort(), own.map((key) => labels[key]).sort());
      assert.deepEqual(duties.left.sort(), others.map((key) => labels[key]).sort());
      assert.equal(duties.saysLeave, others.length > 0);
      const link = markdown.match(/instructions:\*\* `GET http:\/\/[^/]+(\S+?)`/)[1];
      const { body } = await call(link);
      assert.deepEqual([...body.features].sort(), [...own].sort(), `The text links to the instructions of the same agent: ${link}`);
    }
  };
  const askEach = () => { for (const feature of Object.keys(labels)) inbox.createQuestion({ feature, question: `For ${feature}` }); };

  await save({ askAi: shared, buildCoach: shared });
  askEach();
  await check(shared, ['askAi', 'buildCoach']);
  await check(main, ['goalTriage', 'upgradeShopper']);

  // The same folder in other spellings.
  await save({ askAi: shared, upgradeShopper: `${shared}${path.sep}`, buildCoach: link, ...(windowsOnly ? {} : { goalTriage: shared.toUpperCase() }) });
  askEach();
  await check(shared, windowsOnly ? ['askAi', 'upgradeShopper', 'buildCoach'] : ['askAi', 'goalTriage', 'upgradeShopper', 'buildCoach']);

  // A feature can also name the main inbox. Its answers then go where the main agent writes them.
  const answers = path.join(dir, 'main-answers');
  await save({ askAi: main, buildCoach: shared }, answers);
  askEach();
  await check(main, ['askAi', 'goalTriage', 'upgradeShopper'], answers);
  await check(shared, ['buildCoach']);
});

test('RC15 an unknown feature name gets the general instructions, whatever it is called', async (t) => {
  const { call } = await startTestHub(t, { saved: { aiMode: 'agent-inbox' } });
  for (const name of ['constructor', 'toString', '__proto__', 'nonsense']) {
    const { status, body } = await call(`/api/agent/instructions?feature=${name}`);
    assert.deepEqual([status, body.features?.length], [200, 4], name);
  }
});

test('RC15 a question for the local agent names the league it was asked for', async (t) => {
  const { inboxDir, call } = await startTestHub(t, { saved: { aiMode: 'agent-inbox', goalTriageMode: 'api' } });
  const build = HUB_BUILD;
  const routes = {
    '/api/build/goal-triage': { goal: 'bosses', build, league: 'Standard' },
    '/api/build/advise': { build, budget: '5 div', league: 'Standard' },
    '/api/build/ask': { build, question: 'Which ring?', league: 'Standard' },
    '/api/build/chat': { build, question: 'Which ring?', league: 'Standard' },
    '/api/ask': { question: 'Which ring sells well?', league: 'Standard' },
  };
  for (const [route, body] of Object.entries(routes)) {
    fs.rmSync(path.join(inboxDir, 'questions'), { recursive: true, force: true });
    const res = await call(route, body);
    assert.equal(res.status, 200, `${route}: ${res.body.error}`);
    const [id] = hubQuestions(inboxDir);
    const folder = path.join(inboxDir, 'questions', id);
    const { league, question } = JSON.parse(fs.readFileSync(path.join(folder, 'question.json'), 'utf8'));
    assert.equal(league, 'Standard', route);
    assert.match(fs.readFileSync(path.join(folder, 'question.md'), 'utf8'), /\*\*League.*:\*\* Standard/, route);
    if (route !== '/api/ask') assert.match(question, /\bStandard\b/, route);
    assert.doesNotMatch(question, new RegExp(LEAGUE), route);
  }
  // Without one of its own, the question is about the league in the settings.
  fs.rmSync(path.join(inboxDir, 'questions'), { recursive: true, force: true });
  await call('/api/ask', { question: 'Which ring sells well?' });
  assert.equal(JSON.parse(fs.readFileSync(path.join(inboxDir, 'questions', hubQuestions(inboxDir)[0], 'question.json'), 'utf8')).league, LEAGUE);
});

// ---------------------------------------------------------------- Shopper budget

/** Every price the player can read in a text, in Divine Orbs. */
const hubPrices = (text, exPerDiv) => [...String(text || '').matchAll(/(\d+(?:\.\d+)?)(k?)[\s-]*(div|ex)/gi)].map(([, amount, thousands, unit]) => (Number(amount) * (thousands ? 1000 : 1)) / (/^ex/i.test(unit) ? exPerDiv : 1));

test('RC15 P2 everything the Shopper shows for a pick stays inside the entered budget', async (t) => {
  const bundle = (cost, extra = {}) => ['Ring 1', 'Ring 2', 'Boots'].map((slot) => hubRare(slot, { maxPrice: 4, priceCurrency: 'divine', estimatedCost: cost, why: `Good value at ${cost}. Adds resistances.`, ...extra }));
  const plans = {
    'three items of 4 div': { B: { title: 'Bundle', why: 'Fills three slots. The set costs 12 div.', totalEstimatedCost: '12 div', items: bundle('4 div') } },
    'ranges and approximations': { B: { title: 'Bundle for 12 div', totalEstimatedCost: '~10-12 div', items: bundle('3-4 div') } },
    'prices without maxPrice': { B: { title: 'Bundle', totalEstimatedCost: '12 div', items: bundle('4 div', { maxPrice: null, priceCurrency: null }) } },
    'a total that does not match its cheap items': { B: { title: 'Bundle', totalEstimatedCost: '12 div', items: bundle('1 div', { maxPrice: 1 }) } },
    'one dear item': { A: { title: 'Ring', totalEstimatedCost: '20 div', items: [hubRare('Ring 1', { maxPrice: 20, priceCurrency: 'divine', estimatedCost: '20 div', title: 'Perfect ring (20 div)' })] } },
    'four items': { B: { title: 'Bundle', totalEstimatedCost: '4 div', items: [...bundle('1 div', { maxPrice: 1 }), hubRare('Belt', { estimatedCost: '3 div' })] } },
    'an open price': { D: { title: 'Ring', totalEstimatedCost: '4+ div', items: [hubRare('Ring 1', { estimatedCost: '4+ div' })] } },
    'other spellings': { D: { title: 'A 12-divine ring', why: 'It sells for 3.6k ex, saving you time. Adds resistances.', totalEstimatedCost: '5 div', items: [hubRare('Ring 1', { estimatedCost: '5 div' })] } },
    'an estimate next to a total': { A: { title: 'Ring', totalEstimate: '9 div', items: [hubRare('Ring 1', { estimatedCost: '9 div' })] } },
    'no items': { A: { title: 'Ring', totalEstimatedCost: '9 div', items: [] } },
  };
  for (const rate of [null, 300]) {
    const { net, call } = await startTestHub(t, { settings: HUB_AI });
    if (rate) net.ninja = () => hubJson(hubNinjaPage({ divine: rate }));
    // The hub waits between two searches, but not when Trade refuses them. The links hold the same searches.
    net.trade = () => new Response(null, { status: 429, headers: { 'Retry-After': '600' } });
    for (const [name, shoppingOptions] of Object.entries(plans)) {
      const [key] = Object.keys(shoppingOptions);
      net.ai = hubPlan({ summary: 'This plan spends 12 div on gear. Resistances come first.', recommendedOption: key, recommendedReason: 'It is worth all 12 div. It fixes your weakest stats.', shoppingOptions });
      const { status, body } = await call('/api/build/advise', { build: HUB_BUILD, budget: '5 div' });
      assert.equal(status, 200, body.error);
      const label = `${name}, ${rate ? 'known' : 'unknown'} rate`;
      const option = body.plan.shoppingOptions[key];
      const exPerDiv = rate || NaN;
      const shown = JSON.stringify(option);
      const sum = (values) => values.reduce((total, value) => total + value, 0);

      assert.ok(option.items.length <= 3 && option.totalEstimate === undefined, label);
      const costs = option.items.map(({ estimatedCost }) => Math.max(...hubPrices(estimatedCost, exPerDiv)));
      assert.ok(costs.every((cost) => cost > 0) && sum(costs) <= 5 + 1e-9, `${label}: ${shown}`);
      const total = hubPrices(option.totalEstimatedCost, exPerDiv);
      assert.ok(Math.abs(sum(total) - sum(costs)) < 0.01, `${label}: the total is the sum of the items: ${shown}`);
      option.items.forEach(({ tradeUrl }, idx) => {
        const cap = hubQueryOf(tradeUrl).filters.trade_filters.filters.price;
        assert.ok(costs[idx] <= cap.max / (cap.option === 'exalted' ? exPerDiv : 1) + 1e-9, `${label}: the search allows what is shown`);
      });
      const texts = [body.plan.summary, body.plan.recommendedReason, option.title, option.why, ...option.items.flatMap(({ title, why }) => [title, why])];
      for (const text of texts) assert.ok(hubPrices(text, exPerDiv).every((price) => price <= 5), `${label}: ${text}`);
      assert.match(body.plan.summary, /Resistances come first/, label);
      assert.match(body.plan.recommendedReason, /weakest stats/, label);
      assert.equal(body.plan.recommendedOption, key);
      assert.ok(option.title && option.items.every(({ title }) => title), label);
    }
  }
});

test('RC15 P2 a plan that keeps to the budget is shown as the AI wrote it, and saving up may cost more', async (t) => {
  const { net, call } = await startTestHub(t, { settings: HUB_AI });
  net.ninja = () => hubJson(hubNinjaPage({ divine: 300 }));
  const items = () => [hubRare('Ring 1', { maxPrice: 2, priceCurrency: 'divine', estimatedCost: '1-2 div', why: 'About 2 div.\nMany for sale.' }), hubRare('Boots', { maxPrice: 300, priceCurrency: 'exalted', estimatedCost: '~300 ex', why: 'Fast.' })];
  const plan = {
    summary: 'Spend 3 of your 5 div now. Option C would need 12 div.',
    recommendedOption: 'B',
    recommendedReason: 'Two slots for 3 div. Do not save up 12 div for a chest yet.',
    shoppingOptions: {
      B: { title: 'Two slots', why: 'Costs about 3 div.', totalEstimatedCost: '3 div', items: items() },
      C: { title: 'Chest for 10 div', why: 'Worth 10 div.', totalEstimatedCost: '10 div', extraNeeded: '5 div more', items: [hubRare('Body Armour', { tradeCategory: 'armour.chest', estimatedCost: '10 div', maxPrice: 10, priceCurrency: 'divine' })] },
    },
  };
  net.ai = hubPlan(plan);
  const { body } = await call('/api/build/advise', { build: HUB_BUILD, budget: '5 div' });
  const { B, C } = body.plan.shoppingOptions;
  for (const field of ['summary', 'recommendedReason', 'recommendedOption']) assert.equal(body.plan[field], plan[field]);
  assert.deepEqual([B.title, B.why, ...B.items.flatMap((item) => [item.estimatedCost, item.why])], ['Two slots', 'Costs about 3 div.', '1-2 div', 'About 2 div.\nMany for sale.', '~300 ex', 'Fast.']);
  assert.equal(B.totalEstimatedCost, 'up to 2 div + 300 ex', 'The total is worked out, not copied');
  assert.deepEqual([C.title, C.why, C.totalEstimatedCost, C.extraNeeded, C.items[0].estimatedCost], ['Chest for 10 div', 'Worth 10 div.', '10 div', '5 div more', '10 div']);

  // Quick Goal Help reads the same prices again.
  const triage = (budgetText) => call('/api/build/goal-triage', { build: HUB_BUILD, goal: 'budget', budgetText, mode: 'math', shopperPlan: body.plan });
  const shopperPicks = ({ body: result }) => (result.recommendations || result.triage?.recommendations || []).filter(({ source }) => /Upgrade Shopper/.test(source)).map(({ source, title }) => [source, title]);
  assert.deepEqual(shopperPicks(await triage('5 div')), [['Upgrade Shopper · Option B', 'Two slots (up to 2 div + 300 ex)']]);
  assert.deepEqual(shopperPicks(await triage('2 div')), []);
});

test('RC15 P2 changing a price into another currency never makes a plan that fits look too dear', async (t) => {
  const { net, call } = await startTestHub(t, { settings: HUB_AI });
  net.ninja = () => hubJson(hubNinjaPage({ divine: 301 }));
  net.trade = () => new Response(null, { status: 429, headers: { 'Retry-After': '600' } });
  const item = (slot, cost, price = {}) => hubRare(slot, { maxPrice: null, priceCurrency: null, estimatedCost: cost, title: `Good ${slot}`, why: `Sells for ${cost}. Caps fire resistance.`, ...price });
  const inDiv = (maxPrice) => ({ maxPrice, priceCurrency: 'divine' });
  const inEx = (maxPrice) => ({ maxPrice, priceCurrency: 'exalted' });
  const plans = [
    ['5 div', [item('Ring 1', '0.5 div', inDiv(0.5))]],
    ['5 div', [item('Ring 1', '450 ex', inEx(450))]],
    ['450 ex', [item('Ring 1', '450 ex', inEx(450))]],
    ['5 div', [item('Ring 1', '2.25 div', inDiv(2.25))]],
    ['5 div', [item('Ring 1', '3 div'), item('Belt', '1 div')]],
    ['5 div', [item('Ring 1', '450 ex', { maxPrice: 450 }), item('Belt', '1055 ex', inEx(1055))]],
    ['5 div', [item('Ring 1', '4.5 div', inDiv(4.5)), item('Belt', '0.5 div', inDiv(0.5))]],
  ];
  for (const [budget, items] of plans) {
    const all = items.map(({ estimatedCost }) => estimatedCost).join(' + ');
    const plan = { summary: `The best pick costs ${all}.`, recommendedOption: 'B', recommendedReason: `The cheapest fix at ${all}.`, shoppingOptions: { B: { title: 'Resistances', why: `Fixes them for ${all}.`, totalEstimatedCost: all, items } } };
    net.ai = hubPlan(plan);
    const { body } = await call('/api/build/advise', { build: HUB_BUILD, budget });
    const { B } = body.plan.shoppingOptions;
    assert.deepEqual([body.plan.summary, body.plan.recommendedReason, B.why], [plan.summary, plan.recommendedReason, plan.shoppingOptions.B.why], `${all} of ${budget}`);
    assert.deepEqual(B.items.map(({ title, why, estimatedCost }) => [title, why, estimatedCost]), items.map(({ title, why, estimatedCost }) => [title, why, estimatedCost]), `${all} of ${budget}`);
    const caps = B.items.map(({ tradeUrl }) => hubQueryOf(tradeUrl).filters.trade_filters.filters.price).map(({ max, option }) => max / (option === 'exalted' ? 301 : 1));
    items.forEach(({ estimatedCost }, idx) => assert.ok(caps[idx] >= hubPrices(estimatedCost, 301)[0] * 0.9999, `The search for ${estimatedCost} finds items at that price`));
    assert.ok(caps.reduce((sum, cap) => sum + cap, 0) <= hubPrices(budget, 301)[0] + 1e-9, all);
  }

  // A price without a currency says nothing about being too dear.
  net.ai = hubPlan({ summary: 'Resistances first.', shoppingOptions: { A: { title: 'Ring', why: 'Costs about 2 div.', items: [item('Ring 1', 'cheap', { maxPrice: 2 })] } } });
  const { body } = await call('/api/build/advise', { build: HUB_BUILD, budget: '5 div' });
  assert.equal(body.plan.shoppingOptions.A.why, 'Costs about 2 div.');
});

test('RC15 P2 a plan that fits keeps every item and its price, whatever the currency and however it is written', async (t) => {
  const { net, call } = await startTestHub(t, { settings: HUB_AI });
  net.ninja = () => hubJson(hubNinjaPage({ divine: 301, chaos: 2 }));
  net.trade = () => new Response(null, { status: 429, headers: { 'Retry-After': '600' } });
  const item = (estimatedCost, maxPrice = null, priceCurrency = null) => ({ estimatedCost, maxPrice, priceCurrency });
  const plans = [
    ['5 div', 'B', [item('40 chaos', 40, 'chaos'), item('1 div', 1, 'divine'), item('1 div')], ['80 exalted', '1 divine', '1 divine']],
    ['500 chaos', 'B', [item('100 chaos', 100, 'chaos'), item('200 chaos')], ['200 exalted', '1.3289 divine']],
    // The plan may search higher than it estimates, as far as the other items leave room for it.
    ['5 div', 'B', [item('1 div', 5, 'divine'), item('1 div', 5, 'divine'), item('1 div', 5, 'divine')], ['3 divine', '1 divine', '1 divine']],
    ['5 div', 'A', [item('2-2.5 div', 2, 'divine')], ['2.5 divine']],
    ['5 div', 'A', [item('450 ex (~1.5 div)', 450, 'exalted')], ['1.495 divine']],
    ['5 div', 'A', [item('450 ex (~1.5 div)', 450)], ['1.495 divine']],
    // The second price is the first one, rounded.
    ['5 div', 'B', [item('4 div (~1200 ex)', 4, 'divine'), item('1 div (~310 ex)', 1, 'divine')], ['4 divine', '1 divine']],
    ['5 div', 'A', [item('1 div + 100 ex crafting')], ['1 divine']],
    ['5 div', 'B', [item('1 div', 5, 'divine'), item('Free')], ['5 divine', 'free']],
    ['5 div', 'A', [item('about 20 ex')], ['20 exalted']],
    ['5 div', 'C', [item('7.25 div', 7.25, 'divine')], ['7.25 divine']],
  ];
  for (const [budget, key, prices, searches] of plans) {
    const label = `${prices.map(({ estimatedCost }) => estimatedCost).join(' + ')} of ${budget}`;
    const items = prices.map((price, idx) => hubRare(['Ring 1', 'Belt', 'Boots'][idx], { ...price, why: `Sells for ${price.estimatedCost}.` }));
    net.ai = hubPlan({ summary: 'Resistances first.', shoppingOptions: { [key]: { title: 'Pick', why: 'Caps them.', items } } });
    const { body } = await call('/api/build/advise', { build: HUB_BUILD, budget });
    const option = body.plan.shoppingOptions[key];
    const searched = option.items.map(({ tradeUrl, tradeSearchStatus }) => {
      if (!tradeUrl) return tradeSearchStatus;
      const { max, option: currency } = hubQueryOf(tradeUrl).filters.trade_filters.filters.price;
      return `${max} ${currency}`;
    });
    assert.deepEqual(searched, searches, label);
    assert.deepEqual(option.items.map(({ estimatedCost, why }) => [estimatedCost, why]), items.map(({ estimatedCost, why }) => [estimatedCost, why]), label);
    assert.equal(option.why, 'Caps them.', `${label}: nothing was limited`);
  }

  // What comes on top of the item counts as well, and stays visible.
  net.ai = hubPlan({ summary: 'Resistances first.', shoppingOptions: { A: { title: 'Pick', why: 'Caps them.', items: [hubRare('Ring 1', { ...item('15 ex + 10 ex crafting', 15, 'exalted') })] } } });
  const { body } = await call('/api/build/advise', { build: HUB_BUILD, budget: '<20 ex' });
  const { A } = body.plan.shoppingOptions;
  assert.equal(A.totalEstimatedCost, 'up to 10 ex + 10 ex crafting');
  assert.match(A.why, /limited to your budget/);
});

test('RC15 P2 a budget below one Exalted Orb recommends nothing that has to be bought now', async (t) => {
  const { net, call } = await startTestHub(t, { settings: HUB_AI });
  const A = { title: 'Ring', totalEstimatedCost: '2 ex', items: [hubRare('Ring 1', { estimatedCost: '2 ex' })] };
  const C = { title: 'Chest', items: [hubRare('Body Armour', { tradeCategory: 'armour.chest' })] };
  for (const [shoppingOptions, recommended] of [[{ A, C }, 'C'], [{ A }, null]]) {
    net.ai = hubPlan({ summary: 'Plan', recommendedOption: 'A', recommendedReason: 'Buy the ring for 2 ex.', shoppingOptions });
    const { body } = await call('/api/build/advise', { build: HUB_BUILD, budget: '0.5 ex' });
    assert.equal(body.plan.recommendedOption, recommended);
    assert.equal(Boolean(body.plan.noEligibleRecommendation), !recommended);
    assert.match(body.plan.recommendedReason, /worth less than 1 Exalted Orb/);
    assert.deepEqual(hubPrices(JSON.stringify(body.plan.shoppingOptions.A.items[0].estimatedCost) + body.plan.shoppingOptions.A.totalEstimatedCost, 1), []);
  }
});

test('RC15 the instant plan shows one price for a one-item option', async (t) => {
  const { call } = await startTestHub(t, { saved: { aiMode: 'agent-inbox' } });
  const { body } = await call('/api/build/advise', { build: HUB_BUILD, budget: '5 div' });
  const { B: bundle, ...oneItemOptions } = body.plan.shoppingOptions;
  for (const [key, option] of Object.entries(oneItemOptions)) {
    assert.equal(option.items.length, 1, key);
    assert.equal(option.totalEstimatedCost, option.items[0].estimatedCost, key);
  }
  assert.deepEqual([bundle.items.map((item) => item.estimatedCost), bundle.totalEstimatedCost], [['2 div', '2 div'], '4 div']);
});

test('RC15 a Shopper budget that is no amount above zero is refused before anything starts', async (t) => {
  for (const settings of [HUB_AI, { aiMode: 'agent-inbox', goalTriageMode: 'api' }]) {
    const { net, inboxDir, call } = await startTestHub(t, { settings });
    for (const budget of ['0 ex', '0', '0.0 div', '0-0 div', '-5 div', 'a lot', '5 potatoes']) {
      const { status, body } = await call('/api/build/advise', { build: HUB_BUILD, budget });
      assert.equal(status, 400, `${settings.aiMode} ${budget}`);
      assert.ok(body.error.includes(`"${budget}"`) && /above zero/.test(body.error), body.error);
    }
    assert.deepEqual([net.log.length, hubQuestions(inboxDir)], [0, []], 'No prices, AI, Trade or agent question');
  }
});

test('RC15 the Shopper searches a unique item by its name alone and says which version it could not filter', async (t) => {
  const { net, call } = await startTestHub(t, { settings: HUB_AI });
  const names = {
    'Headhunter, Heavy Belt': {}, 'Headhunter - Heavy Belt': {}, 'Headhunter \u2013 Heavy Belt': {}, 'Headhunter (Heavy Belt)': {}, 'Headhunter [Heavy Belt]': {},
    '"Headhunter"': {}, 'Unique Belt: Headhunter': {}, 'Headhunter Heavy Belt': { baseType: 'Heavy Belt' }, 'Heavy Belt, Headhunter': { baseType: 'Heavy Belt' },
    'Headhunter (Corrupted)': {}, 'Corrupted Headhunter': {}, 'Headhunter, Foil, Heavy Belt': {},
  };
  for (const [uniqueName, extra] of Object.entries(names)) {
    net.log.length = 0;
    net.ai = hubPlan({ recommendedOption: 'A', shoppingOptions: { A: { title: 'Belt', items: [{ slot: 'Belt', kind: 'Unique', title: 'Headhunter', uniqueName, ...extra }] } } });
    const { body } = await call('/api/build/advise', { build: HUB_BUILD, budget: '5 div' });
    const [item] = body.plan.shoppingOptions.A.items;
    assert.deepEqual([net.searches()[0]?.body.query.name, item.uniqueName], ['Headhunter', 'Headhunter'], uniqueName);
    const version = uniqueName.match(/Corrupted|Foil/)?.[0];
    assert.equal(new RegExp(`${version} variant`).test(item.tradeSearchNote), Boolean(version), `${uniqueName}: ${item.tradeSearchNote}`);
  }
  // Without a name of its own, the card's title is used the same way.
  net.log.length = 0;
  net.ai = hubPlan({ recommendedOption: 'A', shoppingOptions: { A: { title: 'Belt', items: [{ slot: 'Belt', kind: 'Unique', title: 'Headhunter, Heavy Belt' }] } } });
  await call('/api/build/advise', { build: HUB_BUILD, budget: '5 div' });
  assert.equal(net.searches()[0]?.body.query.name, 'Headhunter');

  // Real names stay whole, and a text without a name gives none.
  const same = ["Atziri's Disdain", 'Seven-League Step', 'The Knight-errant', 'Wandering Reliquary', 'Evergrasping Ring'];
  for (const name of same) assert.equal(normalizeUniqueName(name, name.endsWith('Ring') ? 'Ring' : 'Iron Ring'), name);
  for (const none of ['', null, 'TBD', 'N/A', 'none', 'Unique', 'Unique Belt', '(any)']) assert.equal(normalizeUniqueName(none), '', String(none));
});

test('RC15 the instant plan of a Chaos Inoculation character searches for Energy Shield', async (t) => {
  const { call } = await startTestHub(t, { saved: { aiMode: 'agent-inbox' } });
  const build = { ...HUB_BUILD, stats: { life: 1, energyShield: 5200, chaosRes: 100 } };
  const { body } = await call('/api/build/advise', { build, budget: '5 div' });
  const { B, C } = body.plan.shoppingOptions;
  for (const [option, min] of [[B, 80], [C, 250]]) {
    const query = hubQueryOf(option.items[0].tradeUrl);
    // The whole item's Energy Shield. A single modifier adds at most 96, so a filter on it would find nothing.
    assert.deepEqual(query.filters.equipment_filters?.filters.es, { min }, option.title);
  }
});

// ---------------------------------------------------------------- Trade requests

const hubItemText = (itemClass, baseType, mods, properties = []) => [
  `Item Class: ${itemClass}`, 'Rarity: Rare', 'Fixture Name', baseType, '--------', ...properties, 'Item Level: 80', '--------', ...mods,
].join('\n');
const HUB_RING = hubItemText('Rings', 'Sapphire Ring', ['+80 to maximum Life', '+40% to Fire Resistance']);

test('RC15 P2 every route that asks Trade stops when its connection is closed', async (t) => {
  const item = { ...parsePoe2Item(HUB_RING) };
  const routes = {
    '/api/agent/trade/search': { itemText: HUB_RING },
    '/api/trade/search': { item },
    '/api/trade/auto-price': { rawText: HUB_RING },
    '/api/item/parse': { itemText: HUB_RING },
    '/api/trade/leagues': null,
  };
  for (const [route, body] of Object.entries(routes)) {
    const usesRates = !['/api/item/parse', '/api/trade/leagues'].includes(route);
    if (usesRates) {
      const { net, request } = await startTestHub(t);
      let release;
      net.ninja = () => new Promise((resolve) => { release = () => resolve(hubJson(hubNinjaPage({ divine: 300 }))); });
      const early = request(route, body);
      await hubWaitFor(() => release, `${route} to ask for the exchange rates`);
      early.cancel();
      await hubQuiet();
      release();
      await hubQuiet();
      assert.deepEqual(net.of('trade').map(({ url }) => url), [], `${route} asked Trade for nobody`);
    }

    const { net, request, call } = await startTestHub(t);
    const answer = net.trade;
    const isLast = (url) => !usesRates || /\/search\//.test(url);
    net.trade = (url, init) => (isLast(url) ? hubNever(init.signal) : answer(url, init));
    const late = request(route, body);
    await hubWaitFor(() => net.of('trade').some(({ url }) => isLast(url)), `${route} to ask Trade`);
    late.cancel();
    await hubWaitFor(() => net.of('trade').filter(({ url }) => isLast(url)).every(({ signal }) => signal?.aborted), `${route} to cancel its Trade request`);
    await hubQuiet();
    assert.ok(net.of('trade').every(({ url }) => !/\/fetch\//.test(url)), route);

    net.trade = answer;
    const { status } = await call(route, body);
    assert.equal(status, 200, `${route} works again afterwards`);
  }
});

const HUB_RATES = { exaltedConversionVerified: true, divineExaltedRate: 300, rates: [{ name: 'Chaos Orb', exaltedValue: 2 }] };

function hubListing(id, amount, currency, { baseType = 'Sapphire Ring', mods = ['+80 to maximum Life', '+40% to Fire Resistance'], ...item } = {}) {
  return {
    id,
    listing: { indexed: new Date(Date.now() - 3_600_000).toISOString(), price: { type: '~b/o', amount, currency }, account: { name: `${id}#1234`, online: {} }, fee: 250 },
    item: { frameType: 2, rarity: 'Rare', identified: true, name: 'Fixture Loop', typeLine: baseType, baseType, ilvl: 80, explicitMods: mods, ...item },
  };
}

/** The real Trade client in front of a fake trade site. Each search answers with the next page of listings. */
function hubTrade(t, pages, { intercept = null } = {}) {
  const client = new Poe2TradeClient(hubTempDir('trade'));
  client._writeCache('stats', HUB_STATS);
  client._writeCache('items', HUB_ITEMS);
  const searches = [];
  const byId = new Map(pages.flat().map((entry) => [entry.id, entry]));
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    options.signal?.throwIfAborted();
    if (/\/search\//.test(url)) {
      const page = pages[Math.min(searches.length, pages.length - 1)];
      searches.push({ ...JSON.parse(options.body), signal: options.signal });
      await intercept?.(options.signal);
      return Response.json({ id: `hubQuery${searches.length}`, total: page.length, result: page.map(({ id }) => id) });
    }
    return Response.json({ result: new URL(url).pathname.split('/fetch/')[1].split(',').map((id) => byId.get(id)) });
  });
  return { client, searches };
}

test('RC15 P2 one cancelled price check does not take the shared search from another one', async (t) => {
  let release;
  const page = Array.from({ length: 6 }, (_, i) => hubListing(`listing${i}`, 20, 'exalted'));
  const { client, searches } = hubTrade(t, [page], {
    intercept: (signal) => Promise.race([hubNever(signal), new Promise((resolve) => { release = resolve; })]),
  });
  const check = (controller) => client.autoPriceItem(parsePoe2Item(HUB_RING), { league: LEAGUE, currencyRates: HUB_RATES, signal: controller.signal });
  const [first, second, third, fourth] = Array.from({ length: 4 }, () => new AbortController());

  const cancelled = assert.rejects(check(first), { name: 'AbortError' });
  const kept = check(second);
  await hubWaitFor(() => searches.length === 1, 'the search');
  first.abort();
  await hubSoon(cancelled, 'the cancelled price check to end');
  assert.equal(searches[0].signal.aborted, false, 'Somebody still waits for it');
  release();
  assert.equal((await kept).band.fairMarketEx, 20);
  assert.equal(searches.length, 1);

  client.autoPriceCache.clear();
  const both = [third, fourth].map((controller) => assert.rejects(check(controller), { name: 'AbortError' }));
  await hubWaitFor(() => searches.length === 2, 'the next search');
  third.abort();
  fourth.abort();
  await hubSoon(Promise.all(both), 'both price checks to end');
  assert.equal(searches[1].signal.aborted, true, 'Nobody waits for it any more');
  const again = check(new AbortController());
  await hubWaitFor(() => searches.length === 3, 'a new search instead of the cancelled one');
  release();
  assert.equal((await again).band.fairMarketEx, 20);
});

test('RC15 P2 a price that lacked an exchange rate is worked out again without another search', async (t) => {
  const verified = (extra) => ({ exaltedConversionVerified: true, divineExaltedRate: 300, rates: [], ...extra });
  const boots = hubItemText('Boots', 'Trimmed Greaves', ['+80 to maximum Life', '+40% to Fire Resistance'], ['Quality: +10%', 'Armour: 100']);
  const cases = {
    'Divine rate': { text: HUB_RING, listing: [1, 'divine'], missing: verified({ divineExaltedRate: null }), known: verified(), expected: 300 },
    'Chaos rate': { text: HUB_RING, listing: [10, 'chaos'], missing: verified(), known: HUB_RATES, expected: 20 },
    'any rate': { text: HUB_RING, listing: [1, 'divine'], missing: null, known: verified(), expected: 300 },
    'price of the upgrade material': {
      text: boots, listing: [50, 'exalted', { baseType: 'Trimmed Greaves', properties: [{ name: 'Quality', values: [['+20%', 1]] }, { name: 'Armour', values: [['110', 1]] }] }],
      missing: verified(), known: verified({ rates: [{ name: "Armourer's Scrap", exaltedValue: 1 }] }), expected: 40,
    },
  };
  for (const [name, { text, listing, missing, known, expected }] of Object.entries(cases)) {
    const { client, searches } = hubTrade(t, [Array.from({ length: 6 }, (_, i) => hubListing(`listing${i}`, ...listing))]);
    const price = async (currencyRates) => (await client.autoPriceItem(parsePoe2Item(text, { craftDetails: true }), { league: LEAGUE, currencyRates })).band.fairMarketEx;
    assert.equal(await price(missing), null, name);
    assert.equal(await price(known), expected, `${name}: the empty result was kept`);
    assert.equal(await price(missing), expected, `${name}: a complete price is not lost again`);
    assert.equal(searches.length, 1, name);
  }
});

test('RC15 a rune in the item is no condition for comparable items', async (t) => {
  const price = async (text, pages) => {
    const { client, searches } = hubTrade(t, pages);
    const result = await client.autoPriceItem(parsePoe2Item(text, { craftDetails: true }), { league: LEAGUE, currencyRates: HUB_RATES });
    return { result, filters: searches.map(({ query }) => query.stats.filter((group) => group.type !== 'not').flatMap((group) => group.filters)) };
  };
  const staff = hubItemText('Staves', 'Chiming Staff', ['50% increased Spell Damage (rune)', '--------', '120% increased Spell Damage', '30% increased Cast Speed']);
  const staffs = Array.from({ length: 6 }, (_, i) => hubListing(`listing${i}`, 80, 'exalted', { baseType: 'Chiming Staff', mods: ['118% increased Spell Damage', '29% increased Cast Speed'] }));
  const { result, filters: [filters] } = await price(staff, [staffs]);
  assert.deepEqual(filters.map(({ id }) => id).sort(), ['explicit.stat_2891184298', 'explicit.stat_2974417149']);
  assert.ok(filters.find(({ id }) => id === 'explicit.stat_2974417149').value.min <= 120, 'The rune does not raise the wanted roll either');
  assert.equal(result.band.fairMarketEx, 80);

  // On another base, an item counts as similar without the rune too.
  const boots = hubItemText('Boots', 'Trimmed Greaves', ['+30% to Fire Resistance (rune)', '--------', '+80 to maximum Life', '+15% to Fire Resistance']);
  const otherBase = Array.from({ length: 6 }, (_, i) => hubListing(`listing${i}`, 12, 'exalted', { baseType: 'Vaal Greaves', mods: ['+78 to maximum Life', '+14% to Fire Resistance'] }));
  const broad = await price(boots, [otherBase]);
  assert.equal(broad.filters.length, 1, 'One authorized automatic search, no fallback');
  assert.ok(broad.filters[0].every(filter => !filter.id.startsWith('rune.')));
  assert.equal(broad.result.band.fairMarketEx, 12);
});

test('RC15 a local modifier is never searched as a global one', () => {
  const index = (...entries) => new Map([['# to armour', entries.map(([id, text]) => ({ id, text, type: 'explicit' }))]]);
  const chest = { category: 'armour.chest' };
  const onlyGlobal = {
    'a known global id': index(['explicit.stat_809229260', '# to Armour']),
    'marked as global': index(['explicit.stat_111', '# to Armour (Global)']),
    'without a mark': index(['explicit.stat_111', '# to Armour']),
  };
  for (const [name, stats] of Object.entries(onlyGlobal)) {
    for (const context of [{}, chest]) {
      const id = resolveTradeStatFilter('+50 to Armour (Local)', stats, context)?.id;
      assert.ok([undefined, 'explicit.stat_3484657501'].includes(id), `${name}: ${id}`);
    }
  }
  assert.notEqual(resolveTradeStatFilter('+50 to Armour', onlyGlobal['marked as global'], chest)?.id, 'explicit.stat_111', 'Armour on a chest is local as well');
  assert.equal(resolveTradeStatFilter('+80 to maximum Life (Local)', null), null, 'There is no such stat');
  assert.equal(resolveTradeStatFilter({ id: 'explicit.stat_111', text: '+50 to Armour (Local)' }, onlyGlobal['without a mark']), null);
  // Those that exist are still found.
  assert.equal(resolveTradeStatFilter('+50 to Armour (Local)', index(['explicit.stat_111', '# to Armour'], ['explicit.stat_222', '# to Armour (Local)']))?.id, 'explicit.stat_222');
  assert.equal(resolveTradeStatFilter('+50 to Armour (Global)', onlyGlobal['without a mark'])?.id, 'explicit.stat_111');
  assert.equal(resolveTradeStatFilter('+80 to maximum Life', null)?.id, 'explicit.stat_3299347043');
});

// ---------------------------------------------------------------- Items and settings

test('RC15 a skill granted by the base takes up no modifier slot', () => {
  const mods = ['+80 to maximum Life', '30% increased Cast Speed', '120% increased Spell Damage'];
  const plain = parsePoe2Item(hubItemText('Staves', 'Chiming Staff', mods));
  const granting = parsePoe2Item(hubItemText('Staves', 'Chiming Staff', ['Grants Skill: Level 18 Sigil of Power', '--------', ...mods]));
  const hint = evaluateItemCraftAndValue(granting).craftHint;
  assert.deepEqual([hint.explicitCount, hint.openSlots], [3, 3]);
  assert.deepEqual(hint, evaluateItemCraftAndValue(plain).craftHint);
  assert.equal(granting.mods.length, 4, 'The line itself is still shown');
  assert.deepEqual(detectCraftingChassis(granting), detectCraftingChassis(plain));

  // Under its own affix header it is a modifier like any other.
  const crafted = parsePoe2Item(hubItemText('Staves', 'Chiming Staff', ['{ Suffix Modifier "of Fixtures" (Tier: 1) }', 'Grants Skill: Level 18 Sigil of Power']));
  assert.equal(evaluateItemCraftAndValue(crafted).craftHint.explicitCount, 1);
});

/** Electron's key encryption, reversed text instead of a real cipher. */
const hubSafeStorage = (isAvailable = () => true) => ({
  isEncryptionAvailable: isAvailable,
  encryptString: (text) => Buffer.from([...text].reverse().join('')),
  decryptString: (bytes) => [...bytes.toString()].reverse().join(''),
});

test('RC15 the hub starts when settings.json cannot be written, and says so when settings are saved', async (t) => {
  const key = 'sk-or-fixture-key';
  let isLocked = true;
  const realRename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (isLocked && path.basename(String(to)) === 'settings.json') throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
    return realRename(from, to);
  });
  const { call, settingsFile, dataDir } = await startTestHub(t, { saved: { aiMode: 'api', aiProvider: 'openrouter', apiKeys: { openrouter: key } }, safeStorage: hubSafeStorage() });
  const { body } = await call('/api/settings');
  assert.deepEqual([body.settings.aiProvider, body.settings.poe2League, body.settings.keyStatus.openrouter.configured ?? body.settings.keyStatus.openrouter.hasKey], ['openrouter', LEAGUE, true]);
  assert.equal(body.settings.keyStorageMode, 'plaintext', 'The key is still readable in the file');

  const failed = await call('/api/settings', { poe2League: 'Standard' });
  assert.equal(failed.status, 500);
  assert.match(failed.body.error, /could not be saved \(EPERM\).*settings\.json/s);
  assert.deepEqual(fs.readdirSync(dataDir).filter((name) => name.endsWith('.tmp')), []);
  assert.equal((await call('/api/settings')).body.settings.poe2League, LEAGUE);

  isLocked = false;
  assert.equal((await call('/api/settings', { poe2League: 'Standard' })).status, 200);
  const written = fs.readFileSync(settingsFile, 'utf8');
  assert.ok(!written.includes(key) && JSON.parse(written).poe2League === 'Standard');
  assert.equal((await call('/api/settings')).body.settings.keyStorageMode, 'encrypted');
});

test('RC15 a key entered for this session survives a failed attempt to store it', (t) => {
  const file = path.join(hubTempDir('config'), 'settings.json');
  let canEncrypt = false;
  const store = createConfigStore(file, hubSafeStorage(() => canEncrypt));
  store.save({ aiProvider: 'openrouter', apiKey: 'sk-or-first' });
  assert.equal(store.load().apiKeys.openrouter, 'sk-or-first');
  canEncrypt = true;
  const rename = t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('locked'), { code: 'EBUSY' }); });
  assert.equal(store.load().apiKeys.openrouter, 'sk-or-first');
  assert.throws(() => store.save({ apiKey: 'sk-or-second' }), { code: 'EBUSY' });
  assert.equal(store.load().apiKeys.openrouter, 'sk-or-first', 'A save that failed changes nothing');
  rename.mock.restore();
  store.load();
  assert.equal(createConfigStore(file, hubSafeStorage()).load().apiKeys.openrouter, 'sk-or-first');
});

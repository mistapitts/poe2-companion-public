'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const isolated = require('./helpers/isolated-env');

const { createLocalHubServer } = require('../hub/server');

const LEAGUE = 'Test League';
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const never = (signal) => new Promise((_resolve, reject) => { signal?.addEventListener('abort', () => reject(signal.reason), { once: true }); });

/** poe.ninja's currency page. `exalted` holds what one unit costs in Exalted Orbs. */
function ninjaPage(exalted) {
  return require('./helpers/fake-internet').historyBody(LEAGUE,
    Object.entries(exalted).filter(([,price])=>Number.isFinite(price) && price>0).map(([id,price])=>[id,'exalted',1,price]));
}

const aiPlan = (shoppingOptions) => json({ choices: [{ message: { content: JSON.stringify({ summary: 'Plan', recommendedOption: 'A', shoppingOptions }) }, finish_reason: 'stop' }] });
const rare = (slot, extra = {}) => ({ slot, kind: 'Rare Blueprint', title: `${slot} upgrade`, tradeCategory: slot === 'Boots' ? 'armour.boots' : 'accessory.ring', ...extra });

/**
 * The real hub with its real price, Trade and AI clients. Only the internet is replaced: `net.ninja`, `net.trade` and
 * `net.ai` answer the requests, and `net.log` lists them.
 */
async function startHub(t, settings = {}) {
  const realFetch = globalThis.fetch;
  const net = {
    log: [],
    ninja: () => { throw new Error('exchange history is down'); },
    trade: (url) => json(/\/search\//.test(url) ? { id: 'q1', total: 0, result: [] } : { result: [] }),
    ai: () => aiPlan({ A: { title: 'Ring', items: [rare('Ring 1')] } }),
    count: (kind) => net.log.filter((entry) => entry.kind === kind).length,
    /** Price caps of the Trade searches so far. */
    caps: () => net.log.filter((entry) => /\/search\//.test(entry.url)).map((entry) => entry.body.query.filters?.trade_filters?.filters?.price),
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

  const dir = fs.mkdtempSync(path.join(isolated.root, 'shopper-'));
  const inboxDir = path.join(dir, 'inbox');
  const hub = createLocalHubServer({ dataDir: path.join(dir, 'data'), watchAnswers: false, fetchImpl: fakeFetch });
  await new Promise((resolve) => hub.server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { hub.server.closeAllConnections(); hub.server.close(resolve); }));
  const { port } = hub.server.address();

  /** `cancel` closes the connection the way the app does when the player cancels or changes character. */
  const request = (route, body) => {
    let req;
    const done = new Promise((resolve) => {
      req = http.request({ port, host: '127.0.0.1', path: route, method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' } }, (res) => {
        let text = '';
        res.on('data', (chunk) => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
      });
      req.on('error', (err) => resolve({ cancelled: true, err }));
      req.end(body ? JSON.stringify(body) : undefined);
    });
    return { done, cancel: () => req.destroy() };
  };
  const call = (route, body) => request(route, body).done;
  const saved = await call('/api/settings', { agentInboxDir: inboxDir, agentAnswersDir: '', poe2League: LEAGUE, ...settings });
  assert.equal(saved.status, 200, saved.body.error);
  const waitFor = async (check, what) => {
    for (let i = 0; !check(); i += 1) {
      assert.ok(i < 400, `Timed out waiting for ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  const quiet = () => new Promise((resolve) => setTimeout(resolve, 120));
  return { net, dir, inboxDir, request, call, waitFor, quiet, questions: () => { try { return fs.readdirSync(path.join(inboxDir, 'questions')); } catch { return []; } } };
}

const WITH_AI = { aiMode: 'api', aiProvider: 'openrouter', apiKey: 'test-key-for-a-fake-provider', goalTriageMode: 'api' };
const BUILD = {
  characterName: 'Hero', level: 85, className: 'Ranger', mainSkillName: 'Lightning Spear',
  stats: { life: 2200, energyShield: 200, fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 0 },
  equipped: { Boots: { name: 'Old Boots', baseType: 'Trimmed Greaves', rarity: 'RARE', mods: [] } },
};

test('RC14 P2 cancelling the Upgrade Shopper before the AI is asked means the AI is never asked', async (t) => {
  const { net, request, waitFor, quiet, questions } = await startHub(t, WITH_AI);
  let release;
  net.ninja = () => new Promise((resolve) => { release = () => resolve(json(ninjaPage({ divine: 400 }))); });
  const run = request('/api/build/advise', { build: BUILD, budget: '5 div' });
  await waitFor(() => release, 'the exchange rates to be requested');
  run.cancel();
  await quiet();
  release();
  await quiet();
  assert.deepEqual([net.count('ai'), net.count('trade'), questions().length], [0, 0, 0], 'RC13 still paid for this plan');

  const { net: net2, request: request2, waitFor: waitFor2, quiet: quiet2 } = await startHub(t, WITH_AI);
  let release2;
  net2.ninja = () => new Promise((resolve) => { release2 = () => resolve(json(ninjaPage({ divine: 400 }))); });
  const help = request2('/api/build/goal-triage', { goal: 'budget', budgetText: '3 div', build: BUILD, league: 'Another League' });
  await waitFor2(() => release2, 'Quick Help to request the exchange rates');
  help.cancel();
  await quiet2();
  release2();
  await quiet2();
  assert.equal(net2.count('ai'), 0);
});

test('RC14 P2 cancelling the Upgrade Shopper stops the running AI request and all Trade searches', async (t) => {
  const { net, request, call, waitFor, quiet } = await startHub(t, WITH_AI);
  net.ai = (_url, { signal }) => never(signal);
  const asking = request('/api/build/advise', { build: BUILD, budget: '50 ex' });
  await waitFor(() => net.count('ai') === 1, 'the AI request');
  asking.cancel();
  await waitFor(() => net.log.find((entry) => entry.kind === 'ai').signal?.aborted, 'the AI request to be cancelled');
  await quiet();
  assert.equal(net.count('trade'), 0);

  net.ai = () => aiPlan({ A: { title: 'Two rings', items: [rare('Ring 1'), rare('Ring 2')] }, D: { title: 'Boots', items: [rare('Boots')] } });
  net.trade = (url, { signal }) => (/\/search\//.test(url) ? never(signal) : json({ result: [] }));
  const searching = request('/api/build/advise', { build: BUILD, budget: '50 ex' });
  await waitFor(() => net.caps().length === 1, 'the first Trade search');
  searching.cancel();
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal(net.caps().length, 1, 'Three searches were planned');

  net.trade = (url) => json(/\/search\//.test(url) ? { id: 'q1', total: 0, result: [] } : { result: [] });
  const next = await call('/api/build/advise', { build: BUILD, budget: '50 ex' });
  assert.equal(next.status, 200);
  assert.equal(next.body.plan.shoppingOptions.A.items[0].tradeSearchStatus, 'zero_matches', 'A cancelled search is no rate limit');
});

test('RC14 P2 a budget stays in its own currency when its exchange rate is unknown', async (t) => {
  const { net, call } = await startHub(t, WITH_AI);
  const cases = { '1 mirror': ['mirror', 1], '5 div': ['divine', 5], '10 chaos': ['chaos', 10], '2 div': ['divine', 2], '60 ex': ['exalted', 60] };
  for (const [budget, [option, max]] of Object.entries(cases)) {
    net.log.length = 0;
    const { status, body } = await call('/api/build/advise', { build: BUILD, budget, league: `${LEAGUE} ${budget}` });
    assert.equal(status, 200, body.error);
    assert.deepEqual(net.caps(), [{ option, max }], `${budget}: RC13 invented a rate`);
    assert.equal(body.plan.shoppingOptions.A.items[0].tradeSearchStatus, 'zero_matches');
    const prompt = net.log.find((entry) => entry.kind === 'ai').body.messages.at(-1).content;
    assert.match(prompt, /exchange rates unknown/);
    assert.doesNotMatch(prompt, /120 ex|≈ null/);
  }

  net.log.length = 0;
  net.ninja = () => json(ninjaPage({ divine: 400, chaos: 0.02, mirror: 90000 }));
  const poor = await call('/api/build/advise', { build: BUILD, budget: '10 chaos' });
  assert.deepEqual(net.caps(), [], '10 chaos is 0.2 ex at the real rate, which no Trade cap can express');
  assert.match(poor.body.plan.shoppingOptions.A.items[0].tradeSearchNote, /worth less than 1 Exalted Orb/);
  net.log.length = 0;
  const unreadable = await call('/api/build/advise', { build: BUILD, budget: 'a lot' });
  assert.deepEqual([unreadable.status, net.count('ai')], [400, 0]);
  assert.match(unreadable.body.error, /could not be read as an amount/);
});

test('RC14 P2 the items of one option together never cost more than the budget, with or without a rate', async (t) => {
  const { net, call } = await startHub(t, WITH_AI);
  const wants = (maxPrice, priceCurrency) => ['Ring 1', 'Ring 2', 'Boots'].map((slot) => rare(slot, { maxPrice, priceCurrency }));
  net.ai = () => aiPlan({ B: { title: 'Bundle', items: wants(4, 'divine') } });
  await call('/api/build/advise', { build: BUILD, budget: '5 div' });
  const native = net.caps();
  assert.deepEqual(native.map((cap) => cap.option), ['divine', 'divine', 'divine']);
  const total = native.reduce((sum, cap) => sum + cap.max, 0);
  assert.ok(total <= 5 && total >= 4.5, `The three caps add up to ${total} divine of 5`);

  const { net: net2, call: call2 } = await startHub(t, WITH_AI);
  net2.ninja = () => json(ninjaPage({ divine: 7.25 }));
  net2.ai = () => aiPlan({ B: { title: 'Bundle', items: wants(30, 'exalted') } });
  await call2('/api/build/advise', { build: BUILD, budget: '5 div', league: LEAGUE });
  const exalted = net2.caps().reduce((sum, cap) => sum + cap.max * (cap.option === 'divine' ? 7.25 : 1), 0);
  assert.ok(exalted <= 5 * 7.25 && exalted >= 28, `The three caps add up to ${exalted} ex of 36.25`);
  assert.match(net2.log.find((entry) => entry.kind === 'ai').body.messages.at(-1).content, /Divine ≈ 7\.25 ex/);
});

test('RC14 P2 the instant plan keeps an unknown currency too', async (t) => {
  const { call } = await startHub(t, { aiMode: 'agent-inbox' });
  const { body } = await call('/api/build/advise', { build: BUILD, budget: '1 mirror' });
  const { A, B, C } = body.plan.shoppingOptions;
  assert.equal(body.plan.insufficientBudget, false);
  assert.ok(A.items[0].tradeUrl, 'RC13 called 1 mirror "under 1 Exalted Orb"');
  assert.equal(B.items[0].estimatedCost, '0.5 mirror');
  assert.match(C.totalEstimatedCost, /mirror$/);
  assert.doesNotMatch(JSON.stringify(body.plan), /under 1 Exalted|less than 1 Exalted/);
});

test('RC14 P2 real exchange rates are used as they are, however low, and unknown ones are null', async (t) => {
  const { net, call } = await startHub(t, WITH_AI);
  const ids = Array.from({ length: 14 }, (_, i) => `listing${String(i).padStart(4, '0')}`);
  const listing = (id, i) => ({
    id,
    // Every fourth seller asks for Divines.
    listing: { ...(i % 4 ? { fee: 200 } : {}), price: { amount: i % 4 ? 40 + i : 2, currency: i % 4 ? 'exalted' : 'divine', type: '~b/o' }, account: { name: `Seller${id}`, lastCharacterName: 'X' }, whisper: 'hi', indexed: '2026-12-22T10:00:00Z' },
    item: { baseType: 'Ruby Ring', typeLine: 'Ruby Ring', frameType: 2, explicitMods: [] },
  });
  net.trade = (url) => json(/\/search\//.test(url)
    ? { id: 'q1', total: ids.length, result: ids }
    : /\/fetch\//.test(url) ? { result: url.match(/\/fetch\/([^?]+)/)[1].split(',').map(listing) } : { result: [] });
  net.ninja = () => json(ninjaPage({divine:7.25,'liquid-greed':3}));
  const plan = await call('/api/build/advise', { build: BUILD, budget: '90 ex' });
  const [item] = plan.body.plan.shoppingOptions.A.items;
  const more = await call('/api/trade/fetch-more', { queryId: item.liveQueryId, ids: item.extraListingIds, continuationToken: item.continuationToken, league: LEAGUE });
  assert.equal(more.status, 200, more.body.error);
  for (const listings of [item.liveListings, more.body.listings]) {
    const inDivine = listings.find((l) => l.currency === 'divine');
    assert.equal(inDivine?.priceFixRisk?.listingEx, 14.5, 'Do not replace a verified rate under 10');
    assert.ok(inDivine.priceFixRisk.anchorEx > 40);
  }

  const known = await call(`/api/build/emotion-prices?league=${encodeURIComponent(LEAGUE)}`);
  assert.deepEqual([known.body.divineExaltedRate, known.body.exaltedConversionVerified, known.body.emotions.greed.exaltedValue], [7.25, true, 3]);
  net.ninja = () => { throw new Error('exchange history is down'); };
  const unknown = await call('/api/build/emotion-prices?league=Unknown');
  assert.deepEqual([unknown.body.divineExaltedRate, unknown.body.exaltedConversionVerified, unknown.body.emotions], [null, false, {}], 'RC13 said 100');
});

test('RC14 a Trade search only uses categories that Trade knows, whatever the AI calls them', async (t) => {
  const { net, call } = await startHub(t, WITH_AI);
  net.ninja = () => json(ninjaPage({ divine: 400 }));
  const searched = [];
  for (const [tradeCategory, slot, expected] of [
    ['armour.boots', 'Boots', 'armour.boots'], ['Armour.Body_Armour', 'Body Armour', 'armour.chest'], ['armour.body', 'Body Armour', 'armour.chest'], ['jewellery.ring', 'Ring 1', 'accessory.ring'],
    ['weapon.quarterstaff', 'Weapon 1', 'weapon.warstaff'], ['weapon.onehandmace', 'Weapon 1', 'weapon.onemace'], ['weapon.caster', 'Weapon 1', 'weapon.caster'], [undefined, 'Amulet', 'accessory.amulet'], ['no idea', 'Weapon 1', undefined],
  ]) {
    net.log.length = 0;
    net.ai = () => aiPlan({ A: { title: 'One item', items: [rare(slot, { tradeCategory })] } });
    const { status, body } = await call('/api/build/advise', { build: BUILD, budget: '5 div' });
    assert.equal(status, 200, body.error);
    const search = net.log.find((entry) => /\/search\//.test(entry.url));
    searched.push([tradeCategory, search.body.query.filters.type_filters.filters.category?.option, expected]);
    assert.match(JSON.stringify(net.log.find((entry) => entry.kind === 'ai').body), /tradeCategory is one of: [^"]*weapon\.warstaff/);
  }
  for (const [asked, used, expected] of searched) assert.equal(used, expected, `the AI answered ${asked}`);
});

test('RC14 the total of a small stack keeps its digits', async (t) => {
  const { net, call } = await startHub(t);
  net.ninja = () => json(ninjaPage({ divine: 400, chaos: 0.02 }));
  const total = async (stack) => (await call('/api/item/parse', {
    league: LEAGUE, itemText: `Item Class: Stackable Currency\nRarity: Currency\nChaos Orb\n--------\nStack Size: ${stack}/20\n--------\nReforges a rare item`,
  })).body.ninjaMatch.stackTotalExalted;
  assert.deepEqual([await total(1), await total(3), await total(7), await total(60)], [0.02, 0.06, 0.14, 1.2], 'RC13 turned 0.06 into 0.1');
});

test('RC14 P2 Instant mode asks nobody, and asking your own AI is a choice', async (t) => {
  const { call, questions, dir } = await startHub(t, { aiMode: 'agent-inbox' });
  for (const goal of ['dying', 'bosses', 'budget']) {
    const { body } = await call('/api/build/goal-triage', { goal, budgetText: '80 ex', build: BUILD });
    assert.deepEqual([body.ok, body.mode, body.agentQuestionId, body.modelLabel], [true, 'local-math', null, 'Instant PoB2 Math ($0)']);
  }
  const plan = await call('/api/build/advise', { build: BUILD, budget: '50 ex' });
  assert.deepEqual([plan.body.mode, plan.body.agentQuestionId], ['local-math', null]);
  assert.deepEqual(questions(), [], 'RC13 gave the local agent work for each click');

  await call('/api/settings', { goalTriageMode: 'api' });
  const asked = await call('/api/build/goal-triage', { goal: 'dying', build: BUILD });
  assert.deepEqual(questions(), [asked.body.agentQuestionId]);
  const instant = await call('/api/build/goal-triage', { goal: 'dying', mode: 'math', build: BUILD });
  assert.equal(instant.body.agentQuestionId, null, 'The window can always ask for the instant answer');
  assert.ok((await call('/api/build/advise', { build: BUILD, budget: '50 ex' })).body.agentQuestionId);
  assert.equal(questions().length, 2);

  // An own folder for the Shopper is a choice as well.
  const shopper = path.join(dir, 'shopper-agent');
  await call('/api/settings', { goalTriageMode: 'math', agentSingleInbox: false, agentFeatureInboxes: { upgradeShopper: shopper } });
  assert.ok((await call('/api/build/advise', { build: BUILD, budget: '50 ex' })).body.agentQuestionId);
  assert.equal((await call('/api/build/goal-triage', { goal: 'dying', build: BUILD })).body.agentQuestionId, null);
  assert.equal(fs.readdirSync(path.join(shopper, 'questions')).length, 1);
  assert.equal(questions().length, 2);
});

test('RC14 P2 an instant answer still comes when the agent folder cannot be used', async (t) => {
  const { call, dir, inboxDir } = await startHub(t, { aiMode: 'agent-inbox', goalTriageMode: 'api' });
  fs.rmSync(inboxDir, { recursive: true });
  fs.writeFileSync(inboxDir, 'a file is in the way');
  const help = await call('/api/build/goal-triage', { goal: 'dying', build: BUILD });
  const plan = await call('/api/build/advise', { build: BUILD, budget: '50 ex' });
  for (const { status, body } of [help, plan]) {
    assert.deepEqual([status, body.ok, body.agentQuestionId], [200, true, null], 'RC13 answered with an error and no plan');
    assert.match(body.agentQueueWarning, /question was not sent.*inbox/s);
  }
  assert.ok(help.body.recommendations.length && plan.body.plan.shoppingOptions.A.items.length);
  assert.ok(fs.existsSync(dir));
});

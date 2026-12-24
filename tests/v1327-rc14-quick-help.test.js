'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const isolated = require('./helpers/isolated-env');

const { createLocalHubServer } = require('../hub/server');
const { parsePobXml } = require('../hub/pob-parser');

const LEAGUE = 'Test League';

/** The real hub. The AI answers with `ai.reply`, and `ai.prompts` holds what it was asked. */
async function startHub(t, settings = {}, rates = {}) {
  const ai = { reply: {}, prompts: [] };
  const dir = fs.mkdtempSync(path.join(isolated.root, 'quick-help-'));
  const { server } = createLocalHubServer({
    dataDir: dir,
    watchAnswers: false,
    tradeClient: {},
    currencyClient: {
      getCategory: async () => ({ exaltedConversionVerified: Boolean(rates.divine), divineExaltedRate: rates.divine || null, rates: [] }),
    },
    fetchImpl: async (_url, init) => {
      ai.prompts.push(JSON.parse(init.body).messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n'));
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(ai.reply) }, finish_reason: 'stop' }] }));
    },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const post = async (route, body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  assert.equal((await post('/api/settings', { poe2League: LEAGUE, ...settings })).status, 200);
  return { ai, post };
}

const WITH_AI = { aiMode: 'api', aiProvider: 'openrouter', apiKey: 'test-key-for-a-fake-provider', goalTriageMode: 'api' };
const BUILD = {
  characterName: 'Hero', level: 85, className: 'Ranger', mainSkillName: 'Lightning Spear',
  stats: { life: 2200, energyShield: 200, fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 0 }, equipped: {},
};
const option = (title, cost, item = {}) => ({ title, totalEstimatedCost: cost, items: [{ slot: 'Belt', title, estimatedCost: cost, ...item }] });

test('RC14 P2 an option that costs "10 - 20 ex" is an affordable range, not a negative price', async (t) => {
  const { post } = await startHub(t, {}, { divine: 400 });
  const fits = async (cost, budgetText) => {
    const { body } = await post('/api/build/goal-triage', { goal: 'budget', budgetText, build: BUILD, shopperPlan: { recommendedOption: 'A', shoppingOptions: { A: option('Good Belt', cost) } } });
    return body.recommendations.some((r) => /Good Belt/.test(r.title));
  };
  const table = [
    ['10 - 20 ex', '20 ex', true], ['10 - 20 ex', '19 ex', false], ['10-20 ex', '20 ex', true], ['10 – 20 ex', '20 ex', true], ['10 − 20 ex', '20 ex', true],
    ['10 to 20 ex', '20 ex', true], ['5 ex - 8 ex', '8 ex', true], ['5 ex - 8 ex', '7 ex', false], ['5ex-8ex', '8 ex', true], ['20 - 10 ex', '15 ex', false],
    ['300 ex - 1 div', '400 ex', true], ['300 ex - 1 div', '399 ex', false], ['2 x 10 - 20 ex', '40 ex', true], ['2 x 10 - 20 ex', '39 ex', false],
    ['5 ex + 5 ex', '10 ex', true], ['5 ex + 5 ex', '9 ex', false], ['1 div + 50 ex', '450 ex', true], ['5 ex + craft', '100 ex', false], ['20 ex+', '100 ex', false],
    ['10 - 20 ex + 5 ex', '25 ex', true], ['10 - 20 ex + 5 ex', '24 ex', false], ['0.5 - 1 div', '1 div', true], ['~10 - 20 ex (cheap)', '20 ex', true],
    ['10 - 20 ex', '10 - 20 ex', true], ['20 ex', '10 - 20 ex', true], ['21 ex', '10 - 20 ex', false],
    ['1div', '400 ex', true], ['1div', '399 ex', false], ['400 ex', '1div', true],
    ['40 ex x 2', '80 ex', true], ['40 ex x 2', '79 ex', false], ['40ex x2 + 5 ex', '85 ex', true], ['40ex x2 + 5 ex', '84 ex', false], ['40 ex x 2 ex', '41 ex', false],
    ['-10 ex', '20 ex', false], ['- 10 ex', '20 ex', false], ['5 ex + -2 ex', '20 ex', false], ['-10 - 20 ex', '30 ex', false], ['10 - 20+ ex', '30 ex', false],
  ];
  for (const [cost, budget, expected] of table) assert.equal(await fits(cost, budget), expected, `${cost} with a budget of ${budget}`);
});

test('RC14 Quick Help does not recommend a unique the player already wears', async (t) => {
  const { post } = await startHub(t);
  const item = (lines) => parsePobXml(`<PathOfBuilding2><Build level="85" className="Ranger" ascendClassName="None"/><Items activeItemSet="1"><Item id="1">${lines.join('\n')}</Item><ItemSet id="1"><Slot name="Belt" itemId="1"/></ItemSet></Items></PathOfBuilding2>`).equipped.Belt;
  const plain = ['Rarity: UNIQUE', 'Headhunter', 'Heavy Belt', 'Item Level: 80', 'Implicits: 1', '25% increased Stun Threshold', '+50 to maximum Life', '+32 to Strength', '+(20-40) to Dexterity', '+40% to Fire Resistance'];
  const worn = { plain: item(plain), corrupted: item([...plain, 'Corrupted']), otherBelt: { ...item(plain), name: 'Doom Clasp', rarity: 'RARE' } };
  const recommends = async (wears, card) => {
    const { body } = await post('/api/build/goal-triage', {
      goal: 'budget', budgetText: '100 ex', build: { ...BUILD, equipped: { Belt: worn[wears] } },
      shopperPlan: { recommendedOption: 'A', shoppingOptions: { A: option('Belt plan', '50 ex', { uniqueName: 'Headhunter', title: 'Headhunter', ...card }) } },
    });
    return body.recommendations.some((r) => /Belt plan/.test(r.title));
  };
  const no = [
    ['plain', {}], ['plain', { uniqueName: 'Headhunter, Heavy Belt' }], ['plain', { slot: '' }],
    // The way models describe the unique. None of it says that the worn copy is worse.
    ['plain', { targetStats: ['+50 Maximum Life', 'Steal Rare Monster Modifiers', '+40% Fire Resistance', '30% Movement Speed'] }],
    ['plain', { targetStats: ['+40 maximum Life', '+30 Strength', '+35 Dexterity'] }],
    ['plain', { tradeStatFilters: [{ template: '+# to maximum Life', min: 45 }, { template: '#% increased Movement Speed', min: 25 }] }],
    ['plain', { why: 'Even a corrupted copy or one without sockets is the best belt for this build.' }],
    ['corrupted', { title: 'Headhunter (Corrupted)' }],
  ];
  for (const [wears, card] of no) assert.equal(await recommends(wears, card), false, `${wears}: ${JSON.stringify(card)}`);
  const yes = [
    ['otherBelt', {}], ['plain', { title: 'Corrupted Headhunter' }], ['plain', { uniqueName: 'Headhunter (Corrupted)' }], ['corrupted', { title: 'Uncorrupted Headhunter' }],
    ['plain', { targetStats: ['+60 to maximum Life'] }], ['plain', { targetStats: ['+45% Fire Resistance'] }],
    ['plain', { tradeStatFilters: [{ template: '+# to maximum Life', min: 55 }] }],
    ['plain', { why: 'Find one with a better roll.' }], ['plain', { title: 'Headhunter with 2 rune sockets' }],
  ];
  for (const [wears, card] of yes) assert.equal(await recommends(wears, card), true, `${wears}: ${JSON.stringify(card)}`);
});

test('RC14 a shopping plan from another league is used by neither Quick Help nor the Build Coach', async (t) => {
  const { ai, post } = await startHub(t, WITH_AI);
  const plan = (league) => ({ _league: league, recommendedOption: 'A', recommendedReason: 'Old prices', shoppingOptions: { A: option('Belt from the plan', '50 ex') } });
  ai.reply = { answer: 'Fine.' };
  for (const [league, isUsed] of [[LEAGUE, true], [LEAGUE.toUpperCase(), true], ['Last League', false]]) {
    const coach = await post('/api/build/chat', { build: BUILD, league: LEAGUE, question: 'What should I buy?', shopperPlan: plan(league), bundleSimB: { ok: true, slots: ['Belt'], dpsDeltaPct: 12, ehpDeltaPct: 3 } });
    assert.equal(coach.status, 200, coach.body.error);
    const prompt = ai.prompts.at(-1);
    assert.equal(/Belt from the plan/.test(prompt), isUsed, league);
    assert.equal(/Old prices/.test(prompt), isUsed, league);
    assert.equal(/made in another league/.test(prompt), !isUsed, league);
    const help = await post('/api/build/goal-triage', { goal: 'budget', mode: 'math', budgetText: '100 ex', build: BUILD, league: LEAGUE, shopperPlan: plan(league) });
    assert.equal(help.body.recommendations.some((r) => /Belt from the plan/.test(r.title)), isUsed, league);
  }
});

test('RC14 P1 the Build Coach passes on every calculation the app can run, and only those', async (t) => {
  const { ai, post } = await startHub(t, WITH_AI);
  const ask = () => post('/api/build/chat', { build: BUILD, question: 'What is better?', characterMemory: { characterName: 'Hero' } });
  const good = [
    { kind: 'query', queryType: 'nodes', query: 'Heart of Ice' },
    { kind: 'query', queryType: 'uniques', query: 'Headhunter' },
    { kind: 'whatif', gemChanges: [{ action: 'toggle', skillGroupIndex: 3, enabled: false }] },
    { kind: 'whatif', gemChanges: [{ action: 'toggle', skillGroupName: 'Herald of Ice', enabled: false }] },
  ];
  ai.reply = { answer: '', simRequests: [{ kind: 'query', queryType: 'monsters' }, good[0], 'nonsense', good[1], { kind: 'whatif' }, good[2], good[3]] };
  const asked = await ask();
  assert.equal(asked.status, 200, `RC13 failed the whole answer: ${asked.body.error}`);
  assert.deepEqual(asked.body.simRequests, good);
  assert.ok(asked.body.simFollowupToken);
  assert.match(ai.prompts.at(-1), /"gemName" is the NEW gem and "replaceGemName" the gem it replaces/);

  ai.reply = { answer: 'Take the cluster.', simRequests: [{ kind: 'query', queryType: 'monsters' }] };
  const answered = await ask();
  assert.deepEqual([answered.body.answer, answered.body.simRequests, answered.body.simFollowupToken], ['Take the cluster.', [], undefined]);
});

test('RC14 Quick Help reads each part of an AI tip as its own sentence when it checks Chaos Inoculation', async (t) => {
  const { ai, post } = await startHub(t, WITH_AI);
  ai.reply = {
    headline: 'Stay alive',
    recommendations: [
      { source: 'PoB2 Lab', title: 'Remove Blood Magic', detail: 'More Life' },
      { source: 'PoB2 Lab', title: 'Refund the Life nodes', detail: 'Allocate Energy Shield instead' },
    ],
  };
  const { body } = await post('/api/build/goal-triage', { goal: 'dying', build: { ...BUILD, isCiBuild: true } });
  assert.deepEqual(body.recommendations.map((r) => r.title), ['Refund the Life nodes']);
});

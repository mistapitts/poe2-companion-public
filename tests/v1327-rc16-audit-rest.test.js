'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const isolated = require('./helpers/isolated-env');
const { fitPlanToBudget, parseBudgetToTradeCap } = require('../hub/pob-parser');
const { consolidateBuildMemory } = require('../hub/ai');
const { createLocalHubServer } = require('../hub/server');
const { openHero, savedBuild } = require('./helpers/renderer-page');

/** One option with one item per cost, after the budget step. A Divine Orb costs 300 ex. */
function fittedPlan(costs, budget = '5 div') {
  const rates = { exalted: 1, divine: 300 };
  const items = costs.map((estimatedCost, i) => ({ slot: `Slot ${i + 1}`, title: `Item ${i + 1}`, estimatedCost }));
  const option = { title: 'Upgrade', why: 'Good.', items };
  const plan = { recommendedOption: 'A', recommendedReason: 'Best pick.', summary: 'A plan.', shoppingOptions: { A: option } };
  const limits = fitPlanToBudget(plan, { budgetCap: parseBudgetToTradeCap(budget, 300, rates), divineExaltedRate: 300, currencyRatesMap: rates });
  return { plan, option, items, limits: items.map((item) => limits.get(item)) };
}

test('RC16 a cost that is only nearly free, or free with a condition, is searched for and stays visible', () => {
  for (const cost of ['almost free', 'Nearly free', "Isn't free", 'No cost listed', 'no cost known', '0+ ex', 'Free, but needs an omen', 'Free base; exalt slam', 'Free to craft yourself', 'Free or cheap']) {
    const { plan, option, items, limits } = fittedPlan([cost]);
    assert.ok(!limits[0].isFree && items[0].maxPrice > 0, cost);
    assert.equal(items[0].estimatedCost, cost);
    assert.ok(option.why.includes(`The plan gives no price for "${cost}"`), cost);
    assert.match(plan.recommendedReason, /Part of its cost is unknown/, cost);
  }
  for (const cost of ['Free', '0 ex', 'Free (you already own it)', "No cost, you don't have to buy it", 'Free, no crafting needed', 'Costs nothing']) {
    assert.equal(fittedPlan([cost]).limits[0].isFree, true, cost);
  }
});

test('RC16 "between 10 and 15 ex" is one price', () => {
  for (const [cost, most, currency] of [['between 10 and 15 ex', 15, 'exalted'], ['Between 0 and 5 ex', 5, 'exalted'], ['between 50 ex and 1 div', 1, 'divine']]) {
    const { option, items } = fittedPlan([cost]);
    assert.deepEqual([items[0].estimatedCost, items[0].maxPrice, items[0].priceCurrency], [cost, most, currency]);
    assert.equal(option.why, 'Good.', cost);
  }
  assert.equal(fittedPlan(['between 10 and 15 ex and 20 ex crafting', '5 ex']).option.totalEstimatedCost, 'up to 40 ex');
});

test('RC16 Goal Help does not say that an option without a known price fits the budget', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(isolated.root, 'rest-'));
  const hub = createLocalHubServer({ dataDir, watchAnswers: false, fetchImpl: async () => { throw new Error('offline'); } });
  await new Promise((resolve) => hub.server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { hub.server.closeAllConnections(); hub.server.close(resolve); }));
  const build = { characterName: 'Hero', level: 85, className: 'Sorceress', mainSkillName: 'Spark', mainSocketGroup: 1, skills: [], stats: { life: 2200 }, equipped: {} };
  const isOffered = async (cost) => {
    const option = { title: 'Boots plan', why: 'Good.', totalEstimatedCost: cost, items: [{ slot: 'Boots', title: 'Fast boots', estimatedCost: cost }] };
    const body = { build, goal: 'budget', budgetText: '30 ex', playstyle: {}, league: 'Test League', shopperPlan: { league: 'Test League', recommendedOption: 'A', shoppingOptions: { A: option } } };
    const res = await fetch(`http://127.0.0.1:${hub.server.address().port}/api/build/goal-triage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return (await res.json()).recommendations.some(({ source }) => /Option A/.test(source));
  };
  for (const cost of ['Free', '0 ex', '0-5 ex', 'Free (you already own it)']) assert.equal(await isOffered(cost), true, cost);
  for (const cost of ['Free, but needs an omen', 'no cost known', 'Free or cheap', 'almost free']) assert.equal(await isOffered(cost), false, cost);
});

const SAVED_AT = '2026-12-01T10:00:00.000Z';
const saved = (id, statement, more = {}) => ({ id, topic: 'general', statement: `Player said: ${statement}`, source: 'dream', status: 'active', supersededBy: null, createdAt: SAVED_AT, updatedAt: SAVED_AT, ...more });
/** The active decisions after a chat without AI. */
async function decisionsAfter(decisions, ...messages) {
  const { decisions: all } = await consolidateBuildMemory({
    characterName: 'Hero',
    existingMemory: { memorySchemaVersion: 2, decisions, updatedAt: SAVED_AT },
    chatMessages: messages.map((text, i) => ({ role: 'user', text, at: new Date(Date.parse('2026-12-10T10:00:00Z') + i * 60000).toISOString() })),
    cfg: { aiMode: 'agent-inbox' },
  });
  return all.filter(({ status }) => status === 'active').map(({ statement }) => statement.replace('Player said: ', ''));
}

test('RC16 giving up something the player was saving for keeps the rest of that decision', async () => {
  const after = (statement, message) => decisionsAfter([saved('dec_a', statement)], message);
  assert.deepEqual(await after("I'm playing Titan and saving for Headhunter", "I'm not saving for Headhunter anymore"), ["I'm playing Titan"]);
  assert.match((await after("I'm playing hardcore SSF with Earthquake and saving for Headhunter", "I don't want Headhunter anymore")).join(), /hardcore.*SSF.*Earthquake$/);
  assert.deepEqual(await after('I play SSF, no trading, and I want to keep Mageblood', "I'm no longer SSF"), ['I want to keep Mageblood']);
  assert.deepEqual(await after("I'm playing Titan and saving for Headhunter", "I'm not playing Titan anymore"), []);
});

test('RC16 the later of two decisions counts, also after "wait", "actually no" or with "instead"', async () => {
  const both = () => [saved('dec_a', "I'm going bow", { status: 'superseded', supersededBy: 'dec_b' }), saved('dec_b', "I'm going spear")];
  for (const last of ["Wait, I'm going spear", "No wait, I'm going spear", "Actually no, I'm going spear", "Hmm, I'm going spear after all", "Sorry, I'm going spear", "I'm going spear instead"]) {
    assert.deepEqual(await decisionsAfter(both(), "I'm going bow", last), ["I'm going spear"], last);
  }
  assert.deepEqual(await decisionsAfter(both(), "I'm going bow"), ["I'm going bow"]);
});

test('RC16 a build without a damage number in its import does not show a DPS of 0', async (t) => {
  const summaryOf = async (stats) => {
    const build = savedBuild('Hero');
    const page = await openHero(t, { builds: [{ ...build, stats: { ...build.stats, ...stats } }] });
    return page.document.getElementById('build-char-summary').textContent.replace(/\s+/g, ' ');
  };
  const totem = await summaryOf({ combinedDps: 0, averageHit: 0 });
  assert.match(totem, /Unbuffed DPS\s*Unknown/);
  assert.match(totem, /no damage number for this skill\. Click Refresh Lab/);
  assert.match(await summaryOf({ combinedDps: 277, averageHit: 372 }), /Unbuffed DPS\s*277/);
  assert.match(await summaryOf({ combinedDps: 0, averageHit: 372 }), /Unbuffed Avg Hit\s*372/);
});

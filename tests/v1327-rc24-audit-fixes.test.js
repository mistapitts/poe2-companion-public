'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { root } = require('./helpers/isolated-env');
const { buildXml } = require('./helpers/pob-build-xml');
const { createLocalHubServer } = require('../hub/server');
const { parsePobXml, analyzeBuild, fitPlanToBudget, parseBudgetToTradeCap } = require('../hub/pob-parser');
const { Poe2TradeClient } = require('../hub/trade');
const { mergeAdditionsIntoBuildJson: merge } = require('../overlay/build-planner-export');
const { openPage } = require('./helpers/renderer-page');

function fit(estimatedCost, budget = 40) {
  const item = { estimatedCost };
  const option = { items: [item, { estimatedCost: '4 ex' }] };
  const plan = { recommendedOption: 'A', shoppingOptions: { A: option } };
  const rates = { exalted: 1, divine: 300 };
  const limits = fitPlanToBudget(plan, { budgetCap: parseBudgetToTradeCap(budget + ' ex', 300, rates),
    currencyRatesMap: rates, divineExaltedRate: 300 });
  return [limits.get(item).maxPrice, option.totalEstimatedCost, plan.recommendedOption];
}

async function localHub(t, fetchImpl) {
  const dataDir = fs.mkdtempSync(path.join(root, 'hub-'));
  const hub = createLocalHubServer({ dataDir, watchAnswers: false, fetchImpl });
  await new Promise((resolve) => hub.server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => hub.server.close(resolve)));
  return async (route, body) => {
    const res = await fetch('http://127.0.0.1:' + hub.server.address().port + '/api/' + route, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const data = await res.json();
    assert.ok(res.ok, JSON.stringify(data));
    return data;
  };
}

test('RC24 restated whole prices reserve only missing costs and exclude crafting subtotals', () => {
  for (const total of ['(total 90 ex)', '(90 ex in total)', 'total: 90 ex', 'total of 90 ex',
    'total cost 90 ex', 'about 90 ex total', '= 90 ex total', '(90 ex total)']) {
    assert.deepEqual(fit('60 ex + 30 ex omens ' + total, 100), [60, 'up to 94 ex', 'A'], total);
  }
  assert.equal(fit('2-3 div + 1 div crafting (3-4 div total)', 1500)[0], 3);
  for (const part of ['runes', 'crafting']) {
    assert.deepEqual(fit('20 ex (15 ex total for ' + part + ')'), [20, 'up to 39 ex', 'A']);
  }
  assert.deepEqual(fit('10 ex base + crafting (20 ex total)', 40), [10, 'up to 24 ex', 'A']);
  assert.ok(fit('10 ex base + crafting (20 ex total)', 20)[0] <= 6);
  assert.deepEqual(fit('Base already owned, ilvl 82 (0 ex) + 8 ex crafting'), [0, 'up to 12 ex', 'A']);
});

test('RC24 only actual material prices have quantities', () => {
  for (const phrase of ['with 2 Omens of Whittling at 4 ex each', ', 2x Desert Runes at 4 ex each',
    'with 2 omens (4 ex each)', 'using 2 runes at 4 ex each', '- 2 runes at 4 ex each']) {
    assert.deepEqual(fit('10 ex base ' + phrase), [10, 'up to 22 ex', 'A'], phrase);
  }
  assert.deepEqual(fit('10 ex ring with 2 x 30% resistance rolls', 14), [10, 'up to 14 ex', 'A']);
});

test('RC24 Must Keep distinguishes shared hands, separate clauses and modifiers', async (t) => {
  const post = await localHub(t, async () => Response.json({ result: [] }));
  const slots = async (mustKeep, off = 'Buckler', skill = 'Glacial Hammer') => {
    const build = { characterName: 'Hero', level: 85, mainSkillName: skill, mainSocketGroup: 1, stats: { life: 1800 },
      skills: [{ index: 1, enabled: true, activeSkill: { name: skill }, supports: [] }],
      equipped: { 'Weapon 1': { baseType: 'Warpick' }, 'Weapon 2': { baseType: off } } };
    const { plan } = await post('build/advise', { build, budget: '50 ex', playstyle: { mustKeep } });
    return Object.values(plan.shoppingOptions).flatMap((option) => (option.items || []).map((item) => item.slot));
  };
  for (const keep of ['do not replace my main or off hand', 'my main and off hand', 'main/off hand weapons', 'both hands']) {
    assert.ok(!(await slots(keep, 'Crown Mace')).includes('Weapon 1'), keep);
    assert.ok(!(await slots(keep, 'Buckler', 'Shield Charge')).includes('Weapon 2'), keep);
  }
  for (const phrase of ['replace the off hand', 'but not the off-hand', 'not the off-hand', 'while I replace the off-hand', '(off-hand can go)', '- off-hand can change']) {
    assert.ok(!(await slots('my mace ' + phrase)).includes('Weapon 1'), phrase);
    assert.ok((await slots('my mace ' + phrase, 'Buckler', 'Shield Charge')).includes('Weapon 2'), phrase);
  }
  for (const phrase of ['mace (off hand)', 'mace - off hand', 'weapon (off hand)']) {
    assert.ok((await slots(phrase, 'Crown Mace')).includes('Weapon 1'), phrase);
  }
  assert.ok((await slots('keep my mace, replace the off hand', 'Buckler', 'Shield Charge')).includes('Weapon 2'));
  const scoped = await slots('my mace with Fire Damage in the off hand', 'Crown Mace');
  assert.ok(scoped.includes('Weapon 1'));
  assert.ok(!scoped.includes('Weapon 2'));
});

test('RC24 full dual-defence chests have no craftable slot', () => {
  for (const pair of ['Armour and Evasion', 'Armour and Energy Shield', 'Evasion and Energy Shield']) {
    const chest = ['Rarity: RARE', 'Storm Shell', 'Corvus Mantle', 'Quality: 20', 'Crafted: true',
      'Prefix: A', 'Suffix: B', 'Suffix: C', 'Suffix: D', 'Implicits: 0', '{custom}70% increased ' + pair, '{custom}+100 to maximum Life'].join('\n');
    const build = parsePobXml(buildXml({ items: { 'Body Armour': chest } }));
    const rolls = (life) => parsePobXml(buildXml({ items: { 'Body Armour': chest.replace('70%', '35%').replace('+100', '+' + life) } }));
    assert.equal(rolls(25).equipped['Body Armour'].openSlots, 0, pair);
    assert.equal(rolls(35).equipped['Body Armour'].openSlots, 1, pair);
    assert.equal(build.equipped['Body Armour'].openSlots, 0, pair);
    assert.ok(!analyzeBuild(build).easyCrafts.some((item) => item.slot === 'Body Armour'));
  }
});

test('RC24 duplicate Trade rows cannot invert ranges or cap an unchecked roll', () => {
  const trade = new Poe2TradeClient(root);
  const tradeStatId = 'explicit.rarity';
  const mods = [18, 17].map((value, i) => ({ tradeStatId, value, suggestedMin: 14 - i }));
  const query = (rows) => trade.buildTradeQuery({ parsedItem: { mods }, selectedMods: rows }).query.stats[0].filters[0].value;
  const rows = mods.map((row) => ({ ...row, min: row.suggestedMin, max: row.suggestedMin }));
  assert.deepEqual(query(rows), { min: 27, max: 27 });
  rows[0].max = 20;
  rows[1].enabled = false;
  assert.deepEqual(query(rows), { min: 14 });
  assert.deepEqual(query(rows.slice(0, 1)), { min: 14 });
});

test('RC24 a named Planner replacement stays in its support phase', () => {
  const support_skills = [1, 2, 3, 4, 5].map((n) => ({ id: 'P' + n, level_interval: [31, 90] }));
  const result = merge({ skills: [{ id: 'Spark', level_interval: [1, 100], support_skills }] },
    { supports: [{ id: 'New', replaces_ids: ['P5'], target_skill_id: 'Spark' }] });
  assert.deepEqual(result.merged.skills[0].support_skills, [...support_skills.slice(0, 4), { id: 'New', level_interval: [31, 90] }]);
});

test('RC24 Ollama uses the same default for blank URLs, retires stale models and excludes locked crafting slots', async (t) => {
  const requests = [];
  const third = 'Weapon 1 Set 3';
  const post = await localHub(t, async (url, init) => {
    if (!String(url).startsWith('http://')) return Response.json({ result: [] });
    requests.push({ url: String(url), body: init?.body && JSON.parse(init.body) });
    if (url.endsWith('/models')) return Response.json({ data: [{ id: 'fresh' }] });
    const content = JSON.stringify({ easyCrafts: [{ slot: third, action: 'Exalt' }, { slot: 'Helmet', action: 'Exalt' }], shoppingOptions: { A: { items:
      [third, 'Weapon 2 Set 3'].map((slot) => ({ slot, title: 'Crown Mace', estimatedCost: '10 ex', category: 'weapon.onemace' })) } } });
    return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });
  });
  const old = 'http://localhost:2222/v1';
  const override = { upgradeShopper: { provider: 'ollama', model: 'old', effort: 'high' } };
  await post('settings', { aiMode: 'api', aiProvider: 'ollama', aiModel: 'saved', ollamaBaseUrl: old, aiFeatureOverrides: override });
  await post('providers/models', { provider: 'ollama', baseUrl: '' });
  await post('providers/test', { provider: 'ollama', baseUrl: '', model: 'fresh' });
  await post('settings', { ollamaBaseUrl: '', aiModel: 'fresh' });
  const weapon = 'Rarity: RARE\nStorm Flame\nWarpick\nImplicits: 0\n80% increased Fire Damage';
  const advise = async (nodes) => {
    const build = parsePobXml(buildXml({ items: { 'Weapon 1': weapon, [third]: weapon }, nodes }));
    const { plan } = await post('build/advise', { build, budget: '50 ex' });
    if (!nodes.length) assert.equal(plan.shoppingOptions.A?.items.length || 0, 0);
    return plan.easyCrafts.map((row) => row.slot);
  };
  assert.deepEqual(await advise([]), ['Helmet']);
  assert.ok(requests.every(({ url }) => url.startsWith('http://127.0.0.1:11434/v1/')));
  assert.equal(requests.at(-1).body.model, 'fresh');
  assert.doesNotMatch(JSON.stringify(requests.at(-1).body.messages), /Weapon 1 Set 3/);
  await post('settings', { aiFeatureOverrides: override });
  await post('settings', { aiModel: 'another' });
  assert.deepEqual(await advise([50042]), [third, 'Helmet']);
  assert.equal(requests.at(-1).body.model, 'old');
  assert.match(JSON.stringify(requests.at(-1).body.messages), /Weapon 1 Set 3/);
});

test('RC24 URL-only saves preserve the selected model and stale connection replies cannot claim success', async (t) => {
  const url = 'http://localhost:2222/v1';
  const page = await openPage(t, { settings: { aiMode: 'api', aiProvider: 'ollama', aiModel: 'local-only:8b',
    ollamaBaseUrl: url, apiKeys: { openrouter: 'fixture' } },
    answers: { 'POST /api/providers/models': { models: [{ id: 'one' }, { id: 'two' }] } } });
  await page.receive('overlay:open-drawer', { tab: 'aiSetup' });
  await page.type('ai-ollama-url', url + '/');
  assert.equal(page.el('ai-model-select').value, 'local-only:8b');
  await page.click('ai-save-btn');
  await page.type('ai-ollama-url', 'http://localhost:3333/v1');
  await page.click('ai-save-btn');
  assert.equal(page.evaluate('state.hubSettings.aiModel'), 'local-only:8b');
  await page.click('ai-fetch-models-btn');
  await page.choose('ai-model-select', 'one');
  const held = page.hold('POST /api/providers/test');
  await page.click('ai-test-btn');
  await page.choose('ai-model-select', 'two');
  await held[0].answer({ provider: 'ollama', model: 'one', reply: 'OK' });
  assert.doesNotMatch(page.text('ai-setup-status'), /Connected|Testing/);
  await page.choose('ai-provider-select', 'openrouter');
  await page.click('ai-test-btn');
  await page.click('ai-clear-key-btn');
  await held[1].answer({ provider: 'openrouter', model: 'one', reply: 'OK' });
  assert.doesNotMatch(page.text('ai-setup-status'), /Connected|Testing/);
});

test('RC25 Shopper reserves material quantities, ranges and subtotals once', () => {
  for (const [part, amount] of [
    ['with 1 omen at 5 ex', 5], ['with 1 Greater Essence at 20 ex', 20],
    ['+ 2 runes for 6 ex total', 6], ['+ 3 omens for 15 ex total', 15],
    ['+ 3x 5-6 ex omens', 18], ['+ 2 x 4–5 ex', 10], ['+ 2x 4 to 5 ex', 10],
    ['+ 4 ex x 3 omens', 12], ['+ 2 Omens of Whittling at 4 Exalted Orbs each', 8],
    ...['per omen', 'apiece', 'ea'].map((end) => ['+ 3 Omens of Whittling at 4 ex ' + end, 12]),
  ]) {
    assert.deepEqual(fit('10 ex base ' + part), [10, 'up to ' + (14 + amount) + ' ex', 'A'], part);
    assert.deepEqual(fit('10 ex base ' + part, 20), fit('10 ex base + ' + amount + ' ex crafting', 20), part);
  }
  for (const suffix of ['cost', 'for both', 'for everything', 'for the item', 'spend', 'investment', 'budget']) {
    assert.deepEqual(fit('60 ex + 30 ex omens (90 ex total ' + suffix + ')', 100), [60, 'up to 94 ex', 'A']);
  }
  assert.deepEqual(fit('30 ex base + 10 ex runes (10 ex total for runes)', 100), [30, 'up to 44 ex', 'A']);
  assert.deepEqual(fit('10 ex base + 20 ex total', 100), [10, 'up to 24 ex', 'A']);
  assert.deepEqual(fit('Free base already owned, ilvl 82 + 8 ex crafting', 12), [0, 'up to 12 ex', 'A']);
});

test('RC25 Ollama URL aliases, default changes and new catalogs reconcile only affected slots', async (t) => {
  const post = await localHub(t, async () => { throw new Error('unexpected request'); });
  const local = { provider: 'ollama', model: 'custom', effort: 'high' };
  const other = { provider: 'openai', model: 'kept' };
  const set = async (patch) => (await post('settings', patch)).settings;
  await set({ aiProvider: 'ollama', aiModel: 'shared', aiFeatureOverrides: { upgradeShopper: local },
    modelCouncil: { slots: [local, other] } });
  const same = await set({ ollamaBaseUrl: '127.0.0.1:11434', aiModel: 'new-default' });
  assert.equal(same.aiFeatureOverrides.upgradeShopper.model, 'custom');
  assert.equal(same.modelCouncil.slots[0].model, 'custom');
  const refreshed = await set({ ollamaModelsUrl: 'http://127.0.0.1:11434/v1', ollamaModels: ['available'] });
  assert.equal(refreshed.aiFeatureOverrides.upgradeShopper.model, '');
  assert.equal(refreshed.modelCouncil.slots[0].model, 'available');
  const moved = await set({ ollamaBaseUrl: 'localhost:3333', aiModel: 'fresh',
    aiFeatureOverrides: { askAi: local }, modelCouncil: { slots: [local, other] } });
  assert.equal(moved.aiFeatureOverrides.upgradeShopper.model, '');
  assert.equal(moved.aiFeatureOverrides.askAi.model, '');
  assert.equal(moved.modelCouncil.slots[0].model, 'fresh');
  assert.equal(moved.modelCouncil.slots[1].model, 'kept');
});

test('RC25 model discovery keeps the saved default and discards missing draft and saved choices', async (t) => {
  const local = { provider: 'ollama', model: 'removed' };
  const page = await openPage(t, { settings: { aiMode: 'api', aiProvider: 'ollama', aiModel: 'shared',
    aiFeatureOverrides: { upgradeShopper: local }, modelCouncil: { slots: [local] } },
    answers: { 'POST /api/providers/models': { models: [{ id: 'first' }, { id: 'shared' }] } } });
  await page.receive('overlay:open-drawer', { tab: 'aiSetup' });
  page.el('ai-ov-askAi-model').closest('details').open = true;
  await page.type('ai-ov-askAi-model', 'old-draft');
  await page.type('ai-ollama-url', 'localhost:2222');
  await page.click('ai-fetch-models-btn');
  assert.equal(page.el('ai-model-select').value, 'shared');
  await page.click('ai-save-btn');
  assert.equal(page.evaluate('state.hubSettings.aiModel'), 'shared');
  assert.equal(page.evaluate('state.hubSettings.aiFeatureOverrides.askAi.model'), '');
  assert.equal(page.evaluate('state.hubSettings.aiFeatureOverrides.upgradeShopper.model'), '');
  assert.equal(page.evaluate('state.hubSettings.modelCouncil.slots[0].model'), 'shared');
});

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

function fit(estimatedCost, budget = 40, divine = 300) {
  const item = { estimatedCost };
  const option = { items: [item, { estimatedCost: '4 ex' }] };
  const plan = { recommendedOption: 'A', shoppingOptions: { A: option } };
  const rates = { exalted: 1, divine };
  const limits = fitPlanToBudget(plan, { budgetCap: parseBudgetToTradeCap(budget + ' ex', divine, rates),
    currencyRatesMap: rates, divineExaltedRate: divine });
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
      equipped: { 'Weapon 1': { baseType: 'Warpick' }, 'Weapon 2': { baseType: off }, Belt: { name: 'Headhunter' } } };
    const { plan } = await post('build/advise', { build, budget: '50 ex', playstyle: { mustKeep } });
    return Object.values(plan.shoppingOptions).flatMap((option) => (option.items || []).map((item) => item.slot));
  };
  for (const keep of ['Keep my weapon swap, boots and Headhunter', 'Keep Headhunter (best upgrade so far), boots and gloves',
    'Keep my boots I got from trade, gloves and belt']) {
    const choices = await slots(keep);
    assert.ok(!choices.includes('Boots') && !choices.includes('Belt'), keep);
  }
  for (const keep of ['Keep everything except my boots', 'Keep everything but my boots']) {
    assert.deepEqual([...new Set(await slots(keep))], ['Boots']);
  }
  assert.ok(!(await slots('Keep both hands, but replace my off-hand mace', 'Crown Mace')).includes('Weapon 1'));
  const protectedSlots = await slots('Do not replace my boots, change my gloves, or sell my amulet');
  assert.ok(!protectedSlots.some(slot => ['Boots', 'Gloves', 'Amulet'].includes(slot)));
  assert.ok((await slots('Keep both hands, but replace my off hand', 'Buckler', 'Shield Charge')).includes('Weapon 2'));
  for (const keep of ['You can change my boots', 'You can change boots, keep the belt', 'Keep my belt, but you can change my boots and helmet']) {
    assert.ok((await slots(keep)).includes('Boots'), keep);
  }
  for (const keep of ['do not replace my main or off hand', 'my main and off hand', 'main/off hand weapons', 'both hands']) {
    assert.ok(!(await slots(keep, 'Crown Mace')).includes('Weapon 1'), keep);
    assert.ok(!(await slots(keep, 'Buckler', 'Shield Charge')).includes('Weapon 2'), keep);
  }
  for (const phrase of ['replace the off hand', 'but not the off-hand', 'not the off-hand', 'while I replace the off-hand', '(off-hand can go)', '- off-hand can change']) {
    assert.ok(!(await slots('my mace ' + phrase)).includes('Weapon 1'), phrase);
    assert.ok((await slots('my mace ' + phrase, 'Buckler', 'Shield Charge')).includes('Weapon 2'), phrase);
  }
  for (const phrase of ["I am not going to replace my main hand", "I don't plan to replace my main hand",
    "Do not replace or upgrade my main hand", "dont swap my main hand", "I won't upgrade my main hand", "no need to upgrade my main hand",
    "I don't want to replace my main hand", "can't change my main hand", 'don’t replace my main hand', 'can’t change my main hand']) {
    assert.ok(!(await slots(phrase)).includes('Weapon 1'), phrase);
  }
  for (const keep of ["Don't replace my main hand, replace my off hand instead", "Keep my main hand, but replace my shield"]) {
    assert.ok((await slots(keep, 'Omen Crest Shield', 'Shield Charge')).includes('Weapon 2'), keep);
    assert.ok(!(await slots(keep)).includes('Weapon 1'), keep);
  }
  for (const keep of ["I don't need to replace my boots", "I'd rather not replace my boots or amulet", "Please don't ever replace my boots"]) {
    assert.ok(!(await slots(keep)).includes('Boots'), keep);
  }
  for (const keep of ["I can't afford to replace my amulet", "Nothing should replace my amulet", "I'm not planning to replace my amulet"]) {
    assert.ok(!(await slots(keep)).includes('Amulet'), keep);
  }
  for (const keep of ['Change my gloves and boots but keep my helmet', 'Change my gloves, boots and rings. Keep my helmet']) {
    assert.deepEqual(await slots(keep), await slots('Keep my helmet'), keep);
  }
  for (const verb of ['replace', 'upgrade', 'improve', 'swap', 'switch']) {
    const phrase = 'keep the main hand, ' + verb + ' the off hand';
    assert.ok((await slots(phrase, 'Buckler', 'Shield Charge')).includes('Weapon 2'), phrase);
    assert.ok(!(await slots(phrase)).includes('Weapon 1'), phrase);
  }
  for (const phrase of ['my off hand mace', 'mace (off hand)', 'mace - off hand', 'weapon (off hand)']) {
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
  assert.ok(requests.every(({ url }) => url.startsWith('http://127.0.0.1:11434/v1/') || url === 'http://127.0.0.1:11434/api/tags'));
  assert.equal(requests.at(-1).body.model, 'fresh');
  assert.doesNotMatch(JSON.stringify(requests.at(-1).body.messages), /Weapon 1 Set 3/);
  await post('settings', { aiFeatureOverrides: override });
  await post('settings', { aiModel: 'another' });
  assert.deepEqual(await advise([50042]), [third, 'Helmet']);
  assert.equal(requests.at(-1).body.model, 'old');
  assert.match(JSON.stringify(requests.at(-1).body.messages), /Weapon 1 Set 3/);
});

test('RC24 Equivalent URLs preserve the model, new servers reconcile it and stale connection replies cannot claim success', async (t) => {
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
  assert.equal(page.evaluate('state.hubSettings.aiModel'), 'one');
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

test('RC26 Shopper reserves material quantities, ranges and subtotals once', () => {
  // Each plan also contains 4 ex boots. Compare the remaining Trade cap and
  // the entire recommendation with the same costs stated without shorthand.
  for (const [text, base, extras, budget] of [
    ['10 ex base with 1 omen at 5 ex', 10, 5, 16],
    ['5 ex base with 1 Greater Essence at 20 ex', 5, 20, 14],
    ['10 ex base + 2 runes for 6 ex total', 10, 6, 16],
    ['20 ex base + 3 omens for 15 ex total', 20, 15, 29],
    ['36 ex base + 3x 5-6 ex omens', 36, 18, 44],
    ['36 ex base + 3x 6 ex omens', 36, 18, 44],
    ['30 ex base + 4x 4-5 ex runes', 30, 20, 44],
    ['10 ex base + 2 x 4-5 ex', 10, 10, 20],
    ['10 ex base (20 ex total)', 10, 10, 40],
    ['20 ex + 3 omens for 15 ex', 20, 15, 54],
    ['30 ex + 5 essences for 10 ex', 30, 10, 54],
    ['10 ex base with 2 runes for 12 ex total', 10, 12, 20],
    ['10 ex base + 2 omens at 4 ex to 8 ex apiece', 10, 16, 22],
    ['20 ex base + 2 runes, 8 ex total', 20, 8, 26],
    ['20 ex base + 2 runes (8 ex total)', 20, 8, 26],
    ['20 ex base + 2 omens of whittling (8 ex total)', 20, 8, 26],
    ['20 ex base + crafting (8 ex total)', 20, 8, 26],
    ['20 ex base + Omen of Whittling (18 ex)', 20, 18, 26],
  ]) {
    assert.deepEqual(fit(text, budget), fit(base + ' ex base + ' + extras + ' ex crafting', budget), text);
  }
  for (const [part, amount] of [
    ['+ 3 omens for 15 ex', 15], ['+ 5 essences for 10 ex', 10], ['with 2 runes for 12 ex total', 12],
    ['+ 2 runes (8 ex total)', 8], ['+ 2 runes, 8 ex total', 8], ['+ 2 omens of whittling (8 ex total)', 8],
    ['+ crafting (8 ex total)', 8], ['+ Omen of Whittling (18 ex)', 18], ['+ Omen of Whittling 18 ex', 18],
    ['+ 2 omens at 4 ex to 8 ex apiece', 16], ['+ 2 omens at 4 to 8 ex apiece', 16],
    ['+ 4x 4-5 ex runes', 20], ['+ 3x 6 ex omens', 18], ['+ 3 Omens of Whittling at 4 ex each', 12],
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

test('RC26 a separate material is not a conversion and a full custom chest has no spare prefix', () => {
  assert.deepEqual(fit('1 div base + Omen of Whittling (300 ex)', 700), fit('1 div base + 300 ex crafting', 700));
  assert.deepEqual(fit('20 ex (~0.07 div)', 50), fit('20 ex', 50));
  for (const price of [14, 15, 18, 20, 26, 27]) {
    assert.deepEqual(fit('20 ex base + Omen of Whittling (' + price + ' ex)', 34), fit('20 ex base + ' + price + ' ex crafting', 34));
  }
  const chest = ['Rarity: RARE', 'Storm Shell', 'Corvus Mantle', 'Quality: 20', 'Implicits: 0', ...['+75 to Armour',
    '20% increased Armour', '+16 to maximum Life', '+31% to Fire Resistance', '+25% to Cold Resistance',
    '+20 to Strength'].map(line => '{custom}' + line)].join('\n');
  const build = parsePobXml(buildXml({ items: { 'Body Armour': chest } }));
  assert.equal(build.equipped['Body Armour'].openSlots, 0);
  assert.ok(!analyzeBuild(build).easyCrafts.some(item => item.slot === 'Body Armour'));
});

async function localModelsPage(t, models, defaultModel = 'shared') {
  const local = model => ({ provider: 'ollama', model, effort: 'high' });
  const page = await openPage(t, { settings: { aiMode: 'api', aiProvider: 'ollama', aiModel: defaultModel,
    aiFeatureOverrides: { upgradeShopper: local('qwen3') }, modelCouncil: { slotCount: 2, slots: [local('llama3.2'), local('qwen3')] } },
    answers: { 'POST /api/providers/models': () => ({ models: models.map(id => ({ id })) }) } });
  await page.receive('overlay:open-drawer', { tab: 'aiSetup' });
  page.el('ai-council-settings-details').open = true;
  page.el('ai-ov-askAi-model').closest('details').open = true;
  return page;
}

test('RC26 undoing a server edit restores council seats and overrides including latest aliases', async t => {
  const page = await localModelsPage(t, ['shared:latest', 'llama3.2:latest', 'qwen3:latest']);
  const saved = page.el('ai-ollama-url').value;
  await page.type('ai-ollama-url', saved.slice(0, -1));
  await page.type('ai-ollama-url', saved);
  await page.click('ai-fetch-models-btn');
  await page.choose('ai-council-slot-0-effort', 'low');
  await page.click('ai-save-btn');
  assert.equal(page.evaluate('state.hubSettings.aiFeatureOverrides.upgradeShopper.model'), 'qwen3');
  assert.equal(page.evaluate('state.hubSettings.modelCouncil.slots.slice(0,2).map(s => s.model).join()'), 'llama3.2,qwen3');
});

test('RC26 explicit models survive a server change with and without discovery and the inline council follows', async t => {
  const page = await localModelsPage(t, ['fresh', 'qwen3']);
  await page.type('ai-ollama-url', 'localhost:2244');
  await page.click('ai-fetch-models-btn');
  await page.type('ai-ov-upgradeShopper-model', 'qwen3');
  await page.choose('ai-council-slot-1-model', 'qwen3');
  await page.click('ai-save-btn');
  assert.equal(page.evaluate('state.hubSettings.aiFeatureOverrides.upgradeShopper.model'), 'qwen3');
  assert.equal(page.evaluate('state.hubSettings.modelCouncil.slots[1].model'), 'qwen3');
  assert.equal(page.evaluate('state._inlineCouncilSlots[0].model'), 'fresh');
  page.answer('POST /api/providers/models', () => { throw new Error('offline'); });
  await page.type('ai-ollama-url', 'localhost:2255');
  await page.type('ai-ov-askAi-model', 'new-ask:14b');
  await page.click('ai-save-btn');
  assert.equal(page.evaluate('state.hubSettings.aiFeatureOverrides.askAi.model'), 'new-ask:14b');
  assert.equal(page.evaluate('state._inlineCouncilSlots[1].model'), page.evaluate('state.hubSettings.modelCouncil.slots[1].model'));
});

test('RC26 saving refreshes stale discovery and explains a missing default', async t => {
  const models = ['new-installed'];
  const page = await localModelsPage(t, models, 'removed');
  await page.click('ai-fetch-models-btn');
  models.push('new-local:14b');
  await page.type('ai-ov-askAi-model', 'new-local:14b');
  await page.click('ai-save-btn');
  assert.equal(page.evaluate('state.hubSettings.aiFeatureOverrides.askAi.model'), 'new-local:14b');
  assert.equal(page.evaluate('state.hubSettings.aiModel'), 'new-installed');
  assert.match(page.el('ai-setup-status').textContent, /removed.*no longer installed.*new-installed/);
});

test('RC27 material subtotals, conversions and repeated sums leave the purchase cap intact', () => {
  assert.deepEqual(fit('0.1 div base + 0.2 div crafting (0.3 div total)', 94, 297), [29.7, 'up to 0.3 div + 4 ex', 'A']);
  for (const [text, base, extras] of [
    ['20 ex base + 4 Greater Iron Runes at 4 ex each (16 ex total)', 20, 16],
    ['20 ex base + 2 runes (11 ex each, 22 ex total)', 20, 22],
    ['20 ex base (~0.07 div)', 20, 0],
    ['30 ex (20 ex base + 10 ex crafting) + 5 ex for anointment, 35 ex total', 30, 5],
    ['20 ex base + 3 Greater Essences at 2 ex each (~26 ex)', 20, 6],
    ...['(~25 ex)', '= 25 ex', ', 25 ex', '~25 ex'].map(end => ['15 ex + 10 ex crafting ' + end, 15, 10]),
  ]) {
    const budget = base + extras + 4;
    assert.deepEqual(fit(text, budget), [base, 'up to ' + budget + ' ex', 'A'], text);
  }
});

test('RC27 discovery and saved defaults skip non-chat models on both Ollama endpoints', async t => {
  const { fetchAvailableModels } = require('../hub/providers');
  const post = await localHub(t, async () => { throw new Error('unexpected request'); });
  const ids = ['nomic-embed-text:latest', 'qwen3:14b'];
  for (const native of [false, true]) {
    const rows = [...ids.map(name => ({ name })), { name: 'vectors', capabilities: ['embedding'] }];
    const models = await fetchAvailableModels({ provider: 'ollama', baseUrl: 'http://localhost:11434', fetchImpl: async url =>
      native && !url.endsWith('/tags') ? new Response('', { status: 404 }) : Response.json(native ? { models: rows } : { data: rows }) });
    assert.deepEqual(models.map(m => m.id), ['qwen3:14b']);
  }
  const { settings } = await post('settings', { aiProvider: 'ollama', ollamaModels: ids, ollamaModelsUrl: 'http://127.0.0.1:11434/v1' });
  assert.equal(settings.aiModel, ids[1]);
});

test('RC27 a chosen first model is not described as replacing an uninstalled model', async t => {
  const page = await localModelsPage(t, ['qwen3:8b'], 'llama3.2');
  await page.choose('ai-model-select', 'qwen3:8b');
  await page.click('ai-save-btn');
  assert.equal(page.evaluate('state.hubSettings.aiModel'), 'qwen3:8b');
  assert.doesNotMatch(page.el('ai-setup-status').textContent, /no longer installed/);
});

test('RC27 save snapshots edits before refreshing, and tolerates offline discovery', async t => {
  const page = await localModelsPage(t, ['shared']);
  const waiting = page.hold('POST /api/providers/models');
  await page.type('ai-ov-askAi-model', 'first');
  await page.click('ai-save-btn');
  await page.type('ai-ov-askAi-model', 'second');
  await waiting[0].answer({ models: ['first', 'shared'].map(id => ({ id })) });
  assert.equal(page.evaluate('state.hubSettings.aiFeatureOverrides.askAi.model'), 'first');
  assert.equal(page.el('ai-ov-askAi-model').value, 'second');
  assert.ok(page.evaluate("isEdited('ai-ov-askAi-model')"));
  page.answer('POST /api/providers/models', () => { throw new Error('offline'); });
  await page.choose('ai-default-effort', 'low');
  await page.click('ai-save-btn');
  assert.equal(page.evaluate('state.hubSettings.aiDefaultEffort'), 'low');
  assert.equal(page.evaluate('state.hubSettings.aiFeatureOverrides.askAi.model'), 'second');
});

test('RC27 unrelated saves retain the inline council, including seat count and arbiter', async t => {
  const page = await localModelsPage(t, ['shared', 'qwen3', 'llama3.2', 'phi4']);
  page.evaluate("state._inlineCouncilSlots[0].model = 'phi4'; for (const [k,v] of [['count',3],['arbiter',2]]) { const el = $('build-council-' + k + '-select'); el.dataset.inlineEdited = '1'; el.value = String(v); syncInlineBuildCouncilControls(); }");
  await page.choose('ai-default-effort', 'low');
  await page.click('ai-save-btn');
  assert.equal(page.el('build-council-count-select').value, '3');
  assert.equal(page.el('build-council-arbiter-select').value, '2');
  assert.equal(page.evaluate('state._inlineCouncilSlots[0].model'), 'phi4');
});

test('RC27 a new local council selection survives saving with a cloud default', async t => {
  const page = await localModelsPage(t, ['new-default', 'new-specialist'], 'old-default');
  await page.type('ai-ollama-url', 'localhost:2244');
  await page.click('ai-fetch-models-btn');
  await page.choose('ai-council-slot-0-model', 'new-specialist');
  await page.choose('ai-provider-select', 'openrouter');
  await page.click('ai-save-btn');
  assert.equal(page.evaluate('state.hubSettings.aiProvider'), 'openrouter');
  assert.equal(page.evaluate('state.hubSettings.modelCouncil.slots[0].model'), 'new-specialist');
});

test('Shopper distinguishes explanations, rounded totals and separate costs', () => {
  for (const phrase of ['(30 ex total incl. runes)', '(total including crafting 30 ex)', '(30 ex total, including crafting)',
    '(~0.1 div)', '(0.1 div total)', '(30 ex total, ~0.1 div)', '(30 ex all-in)', '→ 30 ex']) {
    assert.deepEqual(fit('20 ex + 10 ex crafting ' + phrase, 34, 287), [20, 'up to 34 ex', 'A'], phrase);
  }
  for (const text of ['30 ex (total incl. 10 ex crafting)', '30 ex (total cost including 10 ex runes)']) {
    assert.deepEqual(fit(text, 34), [20, 'up to 34 ex', 'A'], text);
  }
  for (const text of ['10 ex for 2 runes at 5 ex each', '10 ex (2 runes at 5 ex each)']) {
    assert.deepEqual(fit('20 ex base + ' + text, 35), [20, 'up to 34 ex', 'A'], text);
  }
  assert.equal(fit('100 ex + 50 ex crafting (~0.5 div)', 160, 287)[0], 100);
  assert.deepEqual(fit('0.2 div base and crafting (60 ex)', 100), fit('0.2 div base + 60 ex crafting', 100));
});

test('Local discovery and saving agree on capabilities, including misleading model names', async t => {
  const { fetchAvailableModels } = require('../hub/providers');
  const post = await localHub(t, async () => { throw new Error('unexpected request'); });
  const id = 'local/rerank-lab:chat';
  const data = ['embeddinggemma:latest', 'snowflake-arctic-embed2', 'all-minilm', 'paraphrase-multilingual'].map(id => ({ id }));
  data.push({ id: 'unknown', details: { family: 'bert' } }, { id, capabilities: ['completion'] }, { id: 'qwen3:8b' });
  const models = await fetchAvailableModels({ provider: 'ollama', fetchImpl: async () => Response.json({ data }) });
  assert.deepEqual(models.map(m => m.id), [id, 'qwen3:8b']);
  const local = { provider: 'ollama', model: id };
  const { settings } = await post('settings', { aiProvider: 'ollama', aiModel: id, aiFeatureOverrides: { askAi: local },
    modelCouncil: { slots: [local, local] }, ollamaModels: models, ollamaModelsUrl: 'http://127.0.0.1:11434/v1' });
  assert.deepEqual([settings.aiModel, settings.aiFeatureOverrides.askAi.model, settings.modelCouncil.slots[0].model], [id, id, id]);
});

test('Late model refresh respects save order and preserves subsequent provider edits', async t => {
  for (const second of [true, false]) {
    const page = await localModelsPage(t, ['shared', 'llama3.2', 'qwen3']);
    const waiting = page.hold('POST /api/providers/models');
    await page.type('ai-ov-askAi-model', 'first');
    await page.click('ai-save-btn');
    if (second) {
      await page.type('ai-ov-askAi-model', 'qwen3');
      await page.click('ai-save-btn');
    } else await page.choose('ai-provider-select', 'openrouter');
    await waiting[0].answer({ models: [{ id: 'first' }, { id: 'shared' }, { id: 'qwen3' }] });
    assert.equal(page.evaluate('state.hubSettings.aiFeatureOverrides.askAi.model'), second ? 'qwen3' : 'first');
    if (!second) assert.equal(page.el('ai-provider-select').value, 'openrouter');
  }
});

test('Cloud-only edits preserve local overrides and a new local seat reconciles the saved default', async t => {
  const local = { provider: 'ollama', model: 'ask-local:14b' };
  const cloud = { provider: 'openrouter', model: 'test' };
  const page = await openPage(t, { settings: { aiMode: 'api', aiProvider: 'openrouter', aiModels: { ollama: 'nomic-embed-text:latest' },
    aiFeatureOverrides: { askAi: local }, modelCouncil: { slotCount: 2, slots: [cloud, cloud] } },
    answers: { 'POST /api/providers/models': () => ({ models: [{ id: 'qwen3:8b' }, { id: local.model }] }) } });
  await page.receive('overlay:open-drawer', { tab: 'aiSetup' });
  page.el('ai-council-settings-details').open = true;
  page.evaluate("state.providerModelsCache.ollama = [{ id: 'qwen3:8b' }]");
  await page.choose('ai-council-slot-0-model', '__custom__');
  await page.type('ai-council-slot-0-model-custom', 'cloud-test');
  await page.click('ai-save-btn');
  assert.equal(page.evaluate('state.hubSettings.aiFeatureOverrides.askAi.model'), local.model);
  await page.choose('ai-council-slot-1-provider', 'ollama');
  await page.click('ai-save-btn');
  assert.equal(page.evaluate('state.hubSettings.modelCouncil.slots[1].model'), 'qwen3:8b');
  assert.equal(page.evaluate('state.hubSettings.aiFeatureOverrides.askAi.model'), local.model);
});

test('Shopper distinguishes component separators, conversions, included reserves and totals', () => {
  for (const phrase of ['20 ex base with 15 ex crafting', '20 ex base | 15 ex crafting', 'Base: 20 ex / Craft: 15 ex',
    '20 ex base, then 15 ex for runes', '20 ex base, 15 ex of essences', '20 ex base, 15 ex catalysts',
    '35 ex (total, incl. 15 ex crafting)', '35 ex (total cost including 15 ex of essences)',
    ...['craft', 'crafting', 'runes', 'essences'].map(label => '20 ex (base) + 15 ex (' + label + ')')]) {
    for (const budget of [30, 100]) assert.deepEqual(fit(phrase, budget), fit('20 ex base + 15 ex crafting', budget), phrase);
  }
  for (const ending of ['(30 ex / 0.1 div)', '(≈0.1 div)', '(30 ex altogether)', '(30 ex combined)', ', totalling 30 ex']) {
    assert.deepEqual(fit('20 ex + 10 ex crafting ' + ending, 35), [20, 'up to 34 ex', 'A'], ending);
  }
  assert.deepEqual(fit('60 ex base and runes (~0.2 div)', 80), fit('60 ex', 80));
  assert.deepEqual(fit('20 ex + 15 ex for runes + crafting ~0.1 div', 50), [2, 'up to 20 ex + 0.1 div', 'A']);
  assert.deepEqual(fit('20 ex base (total including 25 ex crafting: 45 ex)', 35), fit('20 ex base + 25 ex crafting', 35));
});

test('Mode switches and key removal supersede direct saves waiting on Council discovery', async t => {
  for (const mode of [false, true]) {
    const page = await openPage(t, { settings: { aiMode: 'api', aiProvider: 'openrouter', apiKeys: { openrouter: 'fixture' } },
      answers: { 'POST /api/providers/models': { models: [{ id: 'cloud' }] } } });
    await page.receive('overlay:open-drawer', { tab: 'aiSetup' });
    page.el('ai-council-settings-details').open = true;
    await page.choose('ai-council-slot-0-provider', 'ollama');
    await page.type('ai-api-key-input', 'replacement');
    const held = page.hold('POST /api/providers/models');
    await page.click('ai-save-btn');
    if (mode) {
      page.el('ai-mode-agent').checked = true;
      page.el('ai-mode-agent').dispatch('change');
      await page.idle();
    } else await page.click('ai-clear-key-btn');
    await held[0].answer({ models: [{ id: 'local' }] });
    if (mode) assert.equal(page.evaluate('state.hubSettings.aiMode'), 'agent-inbox');
    else assert.equal(page.evaluate('state.hubSettings.keyStatus.openrouter.hasKey'), false);
  }
});

test('Ollama reconciles URL moves and newer model fetches, and refuses an empty chat catalog', async t => {
  const page = await localModelsPage(t, ['shared']);
  const held = page.hold('POST /api/providers/models');
  await page.click('ai-save-btn');
  await page.click('ai-fetch-models-btn');
  await held[1].answer({ models: [{ id: 'new-only' }] });
  await held[0].answer({ models: [{ id: 'old-only' }] });
  assert.equal(page.evaluate('state.hubSettings.aiModel'), 'new-only');
  assert.equal(page.evaluate('state.providerModelsCache.ollama[0].id'), 'new-only');
  await page.type('ai-ollama-url', 'localhost:3333');
  page.answer('POST /api/providers/models', { models: [{ id: 'other' }] });
  await page.click('ai-save-btn');
  assert.equal(page.evaluate('state.hubSettings.aiModel'), 'other');
  assert.equal(page.evaluate('state.hubSettings.modelCouncil.slots[0].model'), 'other');
  page.answer('POST /api/providers/models', { models: [] });
  await page.click('ai-fetch-models-btn');
  await page.click('ai-save-btn');
  assert.match(page.text('ai-setup-status'), /No local chat models/);
  assert.equal(page.el('ai-model-select').value, '');
  assert.equal(page.evaluate('state._draftCouncilSlots[0].model'), '');
  assert.doesNotMatch(page.text('ai-setup-status'), /Saved!/);
  await page.click('ai-test-btn');
  assert.match(page.text('ai-setup-status'), /No local chat models/);
});

test('The settings store rejects an embedding-only catalog before replacing local choices', () => {
  const { applyConfigPatch, loadConfig } = require('../hub/config');
  const config = loadConfig(path.join(root, 'missing-settings.json'));
  assert.throws(() => applyConfigPatch(config, { ollamaModelsUrl: config.ollamaBaseUrl, ollamaModels: ['nomic-embed-text'] }), /No local chat models/);
});

test('Ollama combines native family information with compatibility endpoint aliases', async () => {
  const { fetchAvailableModels } = require('../hub/providers');
  const models = await fetchAvailableModels({ provider: 'ollama', fetchImpl: async url => Response.json(url.endsWith('/tags')
    ? { models: [{ name: 'alias:latest', details: { family: 'bert' } }] }
    : { data: [{ id: 'alias' }, { id: 'qwen3:8b' }] }) });
  assert.deepEqual(models.map(m => m.id), ['qwen3:8b']);
});

test('Shopper reserves all included materials and counts alternative prices only once', () => {
  for (const cost of ['35 ex (including 2 runes at 7.5 ex each)', '35 ex (including 10 ex crafting and 5 ex runes)',
    '35 ex (including 10 ex runes and 5 ex essences)', '35 ex, including 15 ex runes', '35 ex with 15 ex runes included',
    '35 ex, of which 15 ex runes', '35 ex: 20 ex base with 15 ex craft', '20 ex base, craft with 15 ex essence',
    '20 ex base, combined with 15 ex runes', '20 ex base, slam with 15 ex omen']) {
    assert.deepEqual(fit(cost, 39), [20, 'up to 39 ex', 'A'], cost);
  }
  for (const cost of ['20 ex + 10 ex runes ≈ 30 ex', '20 ex + 10 ex runes ~ 30 ex', '20 ex + 10 ex runes (≈ 30 ex)',
    '30 ex total: 20 ex base + 10 ex craft', '20 ex + 20 catalysts at 0.5 ex each']) {
    assert.deepEqual(fit(cost, 36), [20, 'up to 34 ex', 'A'], cost);
  }
  assert.deepEqual(fit('20 ex / 0.1 div base', 24, 200), fit('20 ex', 24));
  assert.deepEqual(fit('20 ex, max 25 ex base'), fit('25 ex'));
  assert.deepEqual(fit('20 ex, or 25 ex with craft'), fit('20 ex'));
  assert.deepEqual(fit('30 ex base / 0.1 div base + 15 ex crafting', 49), [30, 'up to 49 ex', 'A']);
});

test('Ollama save waits for a later refresh and finishes the status of an earlier one', async t => {
  for (const saveFirst of [true, false]) {
    const page = await localModelsPage(t, ['shared']);
    await page.type('ai-ollama-url', 'localhost:3333');
    await page.choose('ai-default-effort', 'low');
    const held = page.hold('POST /api/providers/models');
    await page.click(saveFirst ? 'ai-save-btn' : 'ai-fetch-models-btn');
    await page.click(saveFirst ? 'ai-fetch-models-btn' : 'ai-save-btn');
    await held[0].answer({ models: [{ id: 'old' }] });
    await held[1].answer({ models: [{ id: 'new' }] });
    assert.equal(page.evaluate('state.hubSettings.aiModel'), 'new');
    assert.equal(page.evaluate('state.hubSettings.aiDefaultEffort'), 'low');
    assert.match(page.text('ai-models-status'), /Loaded 1/);
    assert.match(page.text('ai-setup-status'), /Saved!/);
  }
});

test('An empty Ollama server cannot block cloud saves or leak into inline choices', async t => {
  const page = await localModelsPage(t, []);
  await page.type('ai-ollama-url', 'localhost:3333');
  await page.click('ai-fetch-models-btn');
  assert.equal(page.evaluate("getInlineAvailableCouncilOptions({provider:'ollama',model:'other'}).some(c => c.provider === 'ollama')"), false);
  await page.choose('ai-provider-select', 'openrouter');
  await page.type('ai-api-key-input', 'fixture');
  await page.choose('ai-council-slot-0-provider', 'openrouter');
  await page.choose('ai-council-slot-0-effort', 'low');
  await page.click('ai-save-btn');
  assert.match(page.text('ai-setup-status'), /Saved! Active AI: openrouter/);
  assert.doesNotMatch(page.evaluate('state.hubSettings.ollamaBaseUrl'), /3333/);
  assert.equal(page.evaluate('state.hubSettings.modelCouncil.slots[1].model'), 'qwen3');
  assert.ok(page.evaluate('state.hubSettings.keyStatus.openrouter.hasKey'));
});

test('Failed refresh releases an obsolete empty catalog for manual offline edits', async t => {
  const page = await localModelsPage(t, []);
  page.answer('POST /api/providers/models', () => { throw new Error('offline'); });
  await page.click('ai-fetch-models-btn');
  await page.type('ai-ov-askAi-model', 'manual');
  await page.choose('ai-default-effort', 'low');
  await page.click('ai-save-btn');
  assert.equal(page.evaluate('state.hubSettings.aiFeatureOverrides.askAi.model'), 'manual');
  assert.equal(page.evaluate('state.hubSettings.aiDefaultEffort'), 'low');
});

test('Shopper distinguishes reversed components, subtotals and per-unit purchases', () => {
  for (const [cost, extra] of [
    ['15 ex craft, 20 ex base', 15], ['10 ex crafting with 20 ex base', 10],
    ['20 ex base and 10 ex crafting, including 5 ex omens', 15],
    ['35 ex total: 15 ex crafting + 20 ex base', 15], ['30 ex total: 10 ex craft + 20 ex base', 10],
    ['20 ex base (20 catalysts at 0.5 ex each)', 10], ['20 ex + 20 catalysts (5 ex)', 5],
    ['20 ex + 20 Flesh Catalysts (10 ex)', 10], ['20 ex + 20 catalysts at 10 ex', 10],
    ['20 ex, 20 catalysts (10 ex)', 10], ['20 ex + 20 catalysts @ 0.5 ex', 10],
    ['20 ex + 2 runes at 5 ex', 10], ['20 ex + 2 omens (5 ex)', 10], ['20 ex base + 3 Distilled Paranoia at 5 ex each', 15],
  ]) {
    for (const budget of [25, 30, 50]) assert.deepEqual(fit(cost, budget), fit('20 ex base + ' + extra + ' ex crafting', budget), cost);
  }
});

test('Cloud default saves a tested local address and ignores a hidden local seat', async t => {
  const page = await localModelsPage(t, ['qwen3'], 'qwen3');
  await page.type('ai-ollama-url', 'localhost:3333');
  await page.click('ai-fetch-models-btn');
  await page.choose('ai-provider-select', 'openrouter');
  await page.type('ai-api-key-input', 'fixture');
  await page.click('ai-save-btn');
  assert.match(page.evaluate('state.hubSettings.ollamaBaseUrl'), /3333/);
  assert.equal(page.evaluate('state.hubSettings.aiProvider'), 'openrouter');

  const cloud = await openPage(t, { settings: { aiMode: 'api', aiProvider: 'openrouter' },
    answers: { 'POST /api/providers/models': { models: [] } } });
  await cloud.receive('overlay:open-drawer', { tab: 'aiSetup' });
  cloud.el('ai-council-settings-details').open = true;
  await cloud.choose('ai-council-slot-count', '3');
  await cloud.choose('ai-council-slot-2-provider', 'ollama');
  await cloud.choose('ai-council-slot-count', '2');
  await cloud.type('ai-api-key-input', 'fixture');
  await cloud.choose('ai-default-effort', 'low');
  await cloud.click('ai-save-btn');
  assert.match(cloud.text('ai-setup-status'), /Saved!/);
  assert.equal(cloud.evaluate('state.hubSettings.aiDefaultEffort'), 'low');
  assert.notEqual(cloud.evaluate('state.hubSettings.modelCouncil.slots[2].provider'), 'ollama');
});

test('A matching cached default still waits for an outstanding refresh', async t => {
  const page = await localModelsPage(t, ['qwen3', 'llama3.2'], 'qwen3');
  await page.choose('ai-model-select', 'qwen3');
  const held = page.hold('POST /api/providers/models');
  await page.click('ai-fetch-models-btn');
  await page.click('ai-save-btn');
  assert.doesNotMatch(page.text('ai-setup-status'), /Saved!/);
  assert.equal(held.length, 1);
  await held[0].answer({ models: [{ id: 'llama3.2' }] });
  assert.equal(page.evaluate('state.hubSettings.aiModel'), 'llama3.2');
});

test('An empty refresh does not discard a draft Council choice', async t => {
  const models = ['llama3.2', 'qwen3'];
  const page = await localModelsPage(t, models);
  await page.choose('ai-council-slot-0-model', 'qwen3');
  models.length = 0;
  await page.click('ai-fetch-models-btn');
  models.push('llama3.2', 'qwen3');
  await page.click('ai-fetch-models-btn');
  assert.equal(page.el('ai-council-slot-0-model').value, 'qwen3');
  await page.click('ai-save-btn');
  assert.equal(page.evaluate('state.hubSettings.modelCouncil.slots[0].model'), 'qwen3');
});

test('Shopper distinguishes material notes, unit quotes, included ranges and work on a base', () => {
  for (const [cost, equivalent] of [
    ['50 ex (catalysts already applied)', '50 ex'], ['50 ex (no catalysts needed)', '50 ex'],
    ['35 ex + 15 ex anoint (3 Distilled Emotions)', '35 ex + 15 ex crafting'],
    ['20 ex base + 3 Distilled Paranoia at 5 ex per Distilled Paranoia', '20 ex + 15 ex crafting'],
    ['20 ex base + 20 Flesh Catalysts at 0.5 ex each (10 ex total for catalysts)', '20 ex + 10 ex crafting'],
    ['20 ex boots + 5 ex to craft the base', '20 ex + 5 ex crafting'],
    ['30 ex + 10 ex crafting on the base', '30 ex + 10 ex crafting'],
    ['30 ex, 10 ex crafting on the base', '30 ex + 10 ex crafting'],
    ['30 ex ring + 8 ex essences on the base', '30 ex + 8 ex crafting'],
    ['2 div + 5 ex to rune the base', '2 div + 5 ex crafting'],
    ['40 ex (15 ex anoint)', '40 ex + 15 ex crafting'], ['40 ex, 15 ex to anoint', '40 ex + 15 ex crafting'],
    ['20 ex to 30 ex including 5 ex crafting', '25 ex + 5 ex crafting'],
    ['20 ex - 30 ex including 5 ex anoint', '25 ex + 5 ex crafting'],
  ]) {
    for (const budget of [29, 30, 34, 39, 50, 54, 65]) assert.deepEqual(fit(cost, budget), fit(equivalent, budget), cost);
  }
});

test('Unconfirmed Ollama drafts stay out of cloud saves and Coach choices', async t => {
  for (const pending of [true, false]) {
    const page = await localModelsPage(t, ['draft-only']);
    await page.type('ai-ollama-url', 'localhost:3333');
    const held = page.hold('POST /api/providers/models');
    if (pending) await page.click('ai-fetch-models-btn');
    await page.choose('ai-provider-select', 'openrouter');
    await page.type('ai-api-key-input', 'fixture');
    await page.click('ai-save-btn');
    assert.equal(held.length, Number(pending));
    assert.equal(page.evaluate('state.hubSettings.aiProvider'), 'openrouter');
    assert.doesNotMatch(page.evaluate('state.hubSettings.ollamaBaseUrl'), /3333/);
    if (pending) await held[0].answer({ models: [] });
    assert.ok(page.evaluate('state.hubSettings.keyStatus.openrouter.hasKey'));
  }
  const page = await openPage(t, { settings: { aiMode: 'api', aiProvider: 'openrouter' },
    answers: { 'POST /api/providers/models': () => { throw new Error('offline'); } } });
  await page.receive('overlay:open-drawer', { tab: 'aiSetup' });
  await page.choose('ai-provider-select', 'ollama');
  page.answer('POST /api/providers/models', { models: [{ id: 'draft-only' }] });
  await page.type('ai-ollama-url', 'localhost:3333');
  await page.click('ai-fetch-models-btn');
  assert.equal(page.evaluate("getInlineAvailableCouncilOptions().some(c => c.model === 'draft-only')"), false);
});

test('A partial refresh cannot replace a chosen local Council seat', async t => {
  const models = ['llama3.2', 'qwen3'];
  const page = await localModelsPage(t, models);
  await page.choose('ai-council-slot-0-model', 'qwen3');
  models.pop();
  await page.click('ai-fetch-models-btn');
  models.push('qwen3');
  await page.click('ai-fetch-models-btn');
  await page.click('ai-save-btn');
  assert.equal(page.evaluate('state.hubSettings.modelCouncil.slots[0].model'), 'qwen3');
});

test('Shopper separates crafting bases, included materials, costs per unit and savings', () => {
  for (const [phrase, equivalent] of [
    ['10 ex omens + 20 ex crafting base', '20 ex + 10 ex crafting'],
    ['10 ex essences + 20 ex crafting base', '20 ex + 10 ex crafting'],
    ['5 ex runes + 20 ex 2-rune-socket base', '20 ex + 5 ex crafting'],
    ['50 ex (20% quality from catalysts)', '50 ex'],
    ['40 ex (15 ex anoint included)', '25 ex + 15 ex crafting'],
    ['40 ex base (3 Distilled Greed, 5 ex each)', '40 ex + 15 ex crafting'],
    ['40 ex (pre-anointed, saves 15 ex)', '40 ex'],
  ]) for (const budget of [29, 40, 50, 54, 60]) assert.deepEqual(fit(phrase, budget), fit(equivalent, budget), phrase);
  for (const note of ['needs catalysts', 'catalysts not included']) {
    const item = { estimatedCost: '50 ex (' + note + ')' };
    fitPlanToBudget({ shoppingOptions: { A: { items: [item, { estimatedCost: '4 ex' }] } } },
      { budgetCap: parseBudgetToTradeCap('50 ex', 300, { exalted: 1, divine: 300 }) });
    assert.ok(item.estimatedCost.includes(note), item.estimatedCost);
  }
});

test('Council effort edits preserve missing models through partial and empty discovery', async t => {
  const models = ['llama3.2', 'qwen3'];
  const page = await localModelsPage(t, models, 'llama3.2');
  await page.choose('ai-council-slot-1-effort', 'low');
  models.pop();
  await page.click('ai-fetch-models-btn');
  models.push('qwen3');
  await page.click('ai-fetch-models-btn');
  await page.click('ai-save-btn');
  assert.equal(page.evaluate('state.hubSettings.modelCouncil.slots[1].model'), 'qwen3');
  assert.equal(page.evaluate('state.hubSettings.modelCouncil.slots[1].effort'), 'low');
  const cloud = { provider: 'openrouter', model: 'fixture', effort: 'high' };
  const local = { provider: 'ollama', model: 'qwen3', effort: 'high' };
  const other = await openPage(t, { settings: { aiMode: 'api', aiProvider: 'ollama', aiModel: 'qwen3',
    modelCouncil: { slotCount: 2, slots: [cloud, local] } }, answers: { 'POST /api/providers/models': { models: [] } } });
  await other.receive('overlay:open-drawer', { tab: 'aiSetup' });
  other.el('ai-council-settings-details').open = true;
  await other.choose('ai-council-slot-0-effort', 'low');
  await other.click('ai-fetch-models-btn');
  await other.click('ai-save-btn');
  assert.equal(other.evaluate('state.hubSettings.modelCouncil.slots[0].effort'), 'low');
  assert.equal(other.evaluate('state.hubSettings.modelCouncil.slots[1].model'), 'qwen3');
});

test('Shopper counts payable amounts separately from savings, requirements and existing work', () => {
  const cases = [
    ...['plus 15 ex anoint, saves 30 ex', '+ 15 ex to anoint yourself, saves 40 ex',
      '15 ex anoint on top, saves 20 ex over pre-anointed', 'anoint it yourself for 15 ex to save 20 ex']
      .map(note => ['25 ex (' + note + ')', '25 ex + 15 ex crafting']),
    ['40 ex (needs 10 ex catalysts, saves 15 ex on the anoint)', '40 ex + 10 ex crafting'],
    ['40 ex, saves 15 ex on the anoint', '40 ex'],
    ['40 ex (you save 15 ex on the anoint)', '40 ex'],
    ['40 ex (already anointed, which saves 15 ex)', '40 ex'],
    ['25 ex (saving you 10 ex in catalyst costs and 15 ex in anoint costs)', '25 ex'],
    ['40 ex (15 ex anoint included, 10 ex catalysts extra)', '25 ex + 25 ex crafting'],
    ['40 ex (3 runes socketed, 5 ex each)', '40 ex + 15 ex crafting'],
    ['40 ex (runes socketed, 10 ex)', '40 ex + 10 ex crafting'],
    ['40 ex (includes 15 ex anoint; 10 ex catalysts extra)', '25 ex + 25 ex crafting'],
    ['40 ex (15 ex anoint included, needs 3 runes, 5 ex each)', '25 ex + 30 ex crafting'],
    ['40 ex (20% quality from catalysts: 10 ex)', '40 ex + 10 ex crafting'],
    ['40 ex (runes socketed for 10 ex)', '40 ex + 10 ex crafting'],
    ['40 ex + needs 3 Dex runes, 5 ex each', '40 ex + 15 ex crafting'],
    ...['40 ex (anoint not included: 15 ex)', '40 ex, anoint not included (15 ex)',
      '40 ex (does not include 15 ex anoint)', '40 ex excluding 15 ex anoint'].map(text => [text, '40 ex + 15 ex crafting']),
    ['40 ex, 20% quality from catalysts', '40 ex'],
    ...['pre-anointed, requires level 65', 'anointed, needs 100 Int', 'needs no catalysts',
      'already has 20% quality from catalysts', 'with 20% quality from catalysts',
      '20% quality from Flesh Catalysts', 'runes already socketed'].map(note => ['40 ex (' + note + ')', '40 ex']),
    ['10 ex base + 2 omens, 30 ex', '10 ex + 30 ex crafting'],
    ['20 ex base + 3 essences, 30 ex', '20 ex + 30 ex crafting'],
    ['10 ex base + 2 omens, 30 ex each', '10 ex + 60 ex crafting'],
    ['10 ex base + 2 omens, 30 ex per omen', '10 ex + 60 ex crafting'],
  ];
  for (const material of ['anoint', 'catalysts', 'crafting', 'runes', 'essences']) {
    for (const note of ['not included', "isn't included", 'isn’t included', 'excluded']) {
      cases.push(['40 ex (15 ex ' + material + ' ' + note + ')', '40 ex + 15 ex crafting']);
    }
  }
  for (const [text, expected] of cases) for (const budget of [30, 40, 44, 54, 59, 64, 74]) {
    assert.deepEqual(fit(text, budget), fit(expected, budget), text + ' at ' + budget);
  }
});

test('A seat edit and global effort do not reconcile other Ollama seats against incomplete catalogs', async t => {
  for (const mode of ['partial', 'empty', 'effort']) {
    const models = mode === 'effort' ? [] : ['llama3.2', 'mistral'];
    const page = await localModelsPage(t, models, 'llama3.2');
    await page.click('ai-fetch-models-btn');
    if (models.length) await page.choose('ai-council-slot-0-model', 'mistral');
    if (mode === 'empty') {
      models.length = 0;
      await page.click('ai-fetch-models-btn');
    }
    await page.choose('ai-default-effort', 'low');
    await page.click('ai-save-btn');
    const saved = page.evaluate('state.hubSettings');
    assert.equal(saved.aiDefaultEffort, 'low');
    assert.equal(saved.modelCouncil.slots[0].model, mode === 'effort' ? 'llama3.2' : 'mistral');
    assert.equal(saved.aiFeatureOverrides.upgradeShopper.model, 'qwen3');
    assert.equal(saved.modelCouncil.slots[1].model, 'qwen3');
  }
});

test('Feedback redacts names known only to level history before preview and opening a draft', async t => {
  const page = await openPage(t, { config: { characterLevels: { oldranger: { level: 22 } } } });
  await page.evaluate("window.POE2_OPEN_FEEDBACK_REVIEW({ title: 'OldRanger missing', detail: 'Check OldRanger' })");
  for (const field of ['title', 'body']) {
    const input = 'feedback-review-' + field + '-input';
    assert.doesNotMatch(page.el(input).value, /oldranger/i);
    await page.type(input, 'OldRanger missing');
  }
  await page.click('feedback-review-confirm-btn');
  assert.doesNotMatch(decodeURIComponent(page.app.opened.at(-1)), /oldranger/i);
  assert.match(page.app.opened.at(-1), /missing/);
});

test('Partial local catalogs preserve unedited seats and Shopper through provider edits and repeat Save', async t => {
  const page = await localModelsPage(t, ['llama3.2', 'mistral'], 'llama3.2');
  await page.click('ai-fetch-models-btn');
  await page.choose('ai-council-slot-0-provider', 'openrouter');
  await page.click('ai-save-btn');
  await page.choose('ai-council-slot-0-provider', 'ollama');
  await page.choose('ai-council-slot-0-model', 'mistral');
  for (let i = 0; i < 2; i++) {
    await page.click('ai-save-btn');
    const saved = page.evaluate('state.hubSettings');
    assert.equal(saved.modelCouncil.slots[0].model, 'mistral');
    assert.equal(saved.modelCouncil.slots[1].model, 'qwen3');
    assert.equal(saved.aiFeatureOverrides.upgradeShopper.model, 'qwen3');
  }
});

test('Feedback keeps whole emoji and removes OneDrive organizations from preview and issue link', async t => {
  const page = await openPage(t);
  const detail = 'C:\\Users\\TestUser\\OneDrive - Example Group\\PoB2\\Settings.xml';
  const title = 'a'.repeat(179 - '[Bug] (shopper) '.length) + '😀 after';
  await page.evaluate('window.POE2_OPEN_FEEDBACK_REVIEW(' + JSON.stringify({ title, kind: 'bug', detail }) + ')');
  assert.doesNotMatch(page.el('feedback-review-body-input').value, /Example Group|TestUser/);
  assert.ok(page.el('feedback-review-title-input').value.endsWith('😀'));
  await page.click('feedback-review-confirm-btn');
  const url = decodeURIComponent(page.app.opened.at(-1));
  assert.match(url, /😀/);
  assert.doesNotMatch(url, /Example Group|TestUser/);
});

test('Coordinated costs retain their base, total, and per-unit scope across punctuation', () => {
  for (const label of ['runes', 'essences', 'omens', 'catalysts', 'crafting']) {
    for (const join of [', plus ', ', and ', ' + ', ' and ', ' plus ', ', ']) {
      for (const base of [10, 25, 40]) for (const extra of [5, 10, 15]) {
        const quote = base + ' ex' + join + extra + ' ex for ' + label;
        assert.deepEqual(fit(quote, 100), [base, 'up to ' + (base + extra + 4) + ' ex', 'A'], quote);
      }
    }
    for (const marker of ['including', 'incl.', 'includes', 'this includes', 'price includes']) {
      for (const link of [' and ', ', ', ', and ', ' + ']) {
        const list = ['6 ex runes', '4 ex essences', '5 ex ' + label].join(link);
        for (const text of [marker + ' ' + list, list + ' included']) {
          assert.deepEqual(fit('40 ex (' + text + ')', 44), [25, 'up to 44 ex', 'A'], text);
          assert.deepEqual(fit('40 ex, ' + text, 44), [25, 'up to 44 ex', 'A'], text);
        }
        const mixed = '40 ex (' + marker + ' 15 ex anoint, 10 ex ' + label + ' extra)';
        assert.deepEqual(fit(mixed, 60), [25, 'up to 54 ex', 'A'], mixed);
      }
    }
  }
  for (const [label, verb] of [['runes', 'socketed'], ['catalysts', 'applied']]) {
    for (const count of [2, 3, 5, 20]) for (const unit of [1, 2, 5]) for (const base of [10, 40]) {
      const text = base + ' ex + ' + count + ' ' + label + ' ' + verb + ' (' + unit + ' ex each)';
      assert.deepEqual(fit(text, 200), [base, 'up to ' + (base + count * unit + 4) + ' ex', 'A'], text);
    }
  }
  assert.deepEqual(fit('40 ex (saves 15 ex and costs 10 ex for runes)', 40), fit('40 ex + 10 ex crafting', 40));
  for (const link of [' plus ', ', and ', ' + ']) {
    assert.deepEqual(fit('40 ex (incl. 15 ex anoint)' + link + '10 ex catalysts extra', 60), [25, 'up to 54 ex', 'A']);
  }
  for (const text of ['Save up 2 div', 'Save up to 2 div', 'Saving goal: 2 div']) assert.deepEqual(fit(text, 1000), fit('2 div', 1000));
  assert.deepEqual(fit('2 div, plus 1 div for crafting', 1000), fit('2 div + 1 div crafting', 1000));
});

test('A finished quote covers its recipe once, and a minimum remains uncertain', () => {
  const quote = (estimatedCost, budget = 100) => {
    const item = { estimatedCost, targetStats: ['Allocates Shattering Daze'] };
    const option = { items: [item, { estimatedCost: '5 ex' }] };
    const plan = { recommendedOption: 'A', shoppingOptions: { A: option } };
    const rates = { exalted: 1, divine: 300 };
    const limits = fitPlanToBudget(plan, { budgetCap: parseBudgetToTradeCap(budget + ' ex', 300, rates), currencyRatesMap: rates, divineExaltedRate: 300 });
    return { ...limits.get(item), total: option.totalEstimatedCost, pick: plan.recommendedOption };
  };
  for (const text of ['25 ex + 15 ex anoint, or 40 ex already anointed', '25 ex bare, 40 ex with anoint',
    '25 ex (40 ex already anointed)', '40 ex, or 25 ex + 15 ex anoint', '40 ex all-in (15 ex anoint)',
    '40 ex (25 ex base + 15 ex anoint)', '40 ex total (25 ex amulet, 15 ex anoint)',
    '40 ex (25 ex amulet + 15 ex distilled emotions)', '40 ex (includes 15 ex anoint)', '40 ex includes 15 ex anoint',
    '40 ex (this includes 15 ex anoint)', '40 ex (price includes 15 ex anoint)', '25 ex excluding 15 ex for the anoint']) {
    const result = quote(text);
    assert.deepEqual([result.maxPrice, result.recipeReserve, result.total], [40, 15, 'up to 45 ex'], text);
  }
  const minimum = quote('20 ex base + at least 10 ex to anoint', 35);
  assert.equal(minimum.pick, null);
  assert.equal(minimum.requireFinished, true);
  assert.equal(minimum.total, 'Above your budget');
});

test('Quick Goal Help saves independently of local discovery', async t => {
  const page = await openPage(t, { settings: { aiMode: 'api', aiProvider: 'ollama', aiModel: 'qwen3', goalTriageMode: 'api' },
    answers: { 'POST /api/providers/models': { models: [] } } });
  await page.receive('overlay:open-drawer', { tab: 'aiSetup' });
  await page.click('ai-fetch-models-btn');
  await page.choose('ai-goal-triage-mode', 'math');
  await page.click('ai-save-btn');
  assert.equal(page.evaluate('state.hubSettings.goalTriageMode'), 'math');
});

test('Feedback bounds the encoded fallback title and preserves prose around organization paths', async t => {
  const page = await openPage(t);
  const detail = [
    'OneDrive - Example Group\\PoB2\\Settings.xml',
    "C:\\Users\\TestUser\\OneDrive - St. John's University\\PoB2\\Settings.xml",
    'OneDrive - Smith, Jones & Partners LLP\\PoB2\\Settings.xml',
    'D:\\OneDrive - Smith, Jones & Partners LLP',
    "C:\\Users\\TestUser\\OneDrive - Teachers' Credit Union\\PoB2\\Settings.xml",
    "C:\\Users\\TestUser\\OneDrive - Teachers' College, Leeds\\Documents\\x.txt",
    'OneDrive - Example, Private Division\\PoB2\\Settings.xml',
    'file:///C:/Users/TestUser/OneDrive%20-%20Example%20Group/PoB2/Settings.xml',
    "After choosing 'D:\\OneDrive - Example Group', Save Settings stopped responding.",
    'My plan in D:\\OneDrive - Example Group will not open. It crashes after I click Import.',
    'D:\\OneDrive - Example Group will not open. Then C:\\Users\\TestUser\\Documents also failed.',
    'My build is in D:\\OneDrive - Acme. The DPS/EHP numbers dropped.',
    'D:\\OneDrive - Example Group keeps failing.',
  ].join('\n');
  await page.evaluate('window.POE2_OPEN_FEEDBACK_REVIEW(' + JSON.stringify({ title: 'Draft', kind: 'bug', detail }) + ')');
  const body = page.el('feedback-review-body-input').value;
  assert.doesNotMatch(body, /Example|Group|TestUser|John|University|Smith|Jones|Partners|Private|Division|Teachers|Credit|Union|College|Leeds|Acme/);
  assert.match(body, /', Save Settings stopped responding/);
  assert.match(body, /will not open\. It crashes after I click Import/);
  assert.match(body, /will not open\. Then C:\\Users\\<USER>\\Documents also failed\./);
  assert.match(body, /\. The DPS\/EHP numbers dropped\./);
  assert.match(body, /keeps failing\./);
  await page.type('feedback-review-title-input', '😀'.repeat(160));
  await page.click('feedback-review-confirm-btn');
  const url = page.app.opened.at(-1);
  assert.ok(url && url.length <= 2000);
  assert.match(new URL(url).searchParams.get('title'), /^😀+$/u);
  assert.match(new URL(url).searchParams.get('body'), /Ctrl\+V/);
});

test('RC37: Edge multi-tab Trade title and not-including cost exclusion', () => {
  const { TRADE_TITLE_RE } = require('../overlay/trade-title');
  assert.equal(TRADE_TITLE_RE.test('Trade - Path of Exile and 3 more pages - Personal - Microsoft Edge'), true);
  assert.equal(TRADE_TITLE_RE.test('Path of Exile 2 Trade Guide - YouTube'), false);
  assert.deepEqual(fit('25 ex (not including 15 ex anoint)', 60), fit('25 ex + 15 ex crafting', 60));
});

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
const { fetchAvailableModels, callAiProvider } = require('../hub/providers');

function fit(estimatedCost, budget = 40) {
  const item = { estimatedCost };
  const option = { items: [item, { estimatedCost: '4 ex' }] };
  const plan = { recommendedOption: 'A', shoppingOptions: { A: option } };
  const rates = { exalted: 1, divine: 300 };
  const limits = fitPlanToBudget(plan, { budgetCap: parseBudgetToTradeCap(budget + ' ex', 300, rates),
    currencyRatesMap: rates, divineExaltedRate: 300 });
  return [limits.get(item).maxPrice, option.totalEstimatedCost, plan.recommendedOption];
}

test('RC23 only the material price is multiplied, including multi-word names', () => {
  for (const separator of [' + ', ', ', ' with ']) {
    assert.deepEqual(fit('10 ex base' + separator + '2 Desert Runes at 4 ex each'), [10, 'up to 22 ex', 'A']);
    assert.deepEqual(fit('10 ex base' + separator + '2 x 4 ex runes'), [10, 'up to 22 ex', 'A']);
    assert.deepEqual(fit('10 ex base' + separator + '3 essences at 5 ex each'), [10, 'up to 29 ex', 'A']);
    assert.deepEqual(fit('10 ex base' + separator + '2 omens at 4 ex each', 20), [8, 'up to 20 ex', 'A']);
  }
  assert.equal(fit('10 ex base + 2 Desert Runes at 4 ex each', 20)[0], 8);
});

test('RC23 Shopper reserves the stated total once, including unpriced crafting and owned bases', () => {
  for (const suffix of [' (90 ex total)', ' = 90 ex total', ', 90 ex total']) {
    assert.deepEqual(fit('60 ex + 30 ex omens' + suffix, 100), [60, 'up to 94 ex', 'A']);
  }
  assert.deepEqual(fit('10 ex (15 ex total with crafting)', 20), [10, 'up to 19 ex', 'A']);
  const [cap, total] = fit('10 ex base (20 ex total including crafting)', 20);
  assert.ok(cap <= 6);
  assert.equal(total, 'up to 20 ex');
  assert.deepEqual(fit('Base already owned (0 ex) + 8 ex crafting', 20), [0, 'up to 12 ex', 'A']);
});

test('RC23 Must Keep scopes either order of a hand qualifier to a single clause', async (t) => {
  const hub = createLocalHubServer({ dataDir: fs.mkdtempSync(path.join(root, 'hub-')), watchAnswers: false,
    fetchImpl: async () => Response.json({ result: [] }) });
  await new Promise((resolve) => hub.server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => hub.server.close(resolve)));
  const slots = async (mustKeep, off = 'Buckler') => {
    const build = { characterName: 'Hero', level: 85, mainSkillName: 'Glacial Hammer', mainSocketGroup: 1, stats: { life: 1800 },
      skills: [{ index: 1, enabled: true, activeSkill: { name: 'Glacial Hammer' }, supports: [] }],
      equipped: { 'Weapon 1': { baseType: 'Warpick' }, 'Weapon 2': { baseType: off } } };
    const response = await fetch('http://127.0.0.1:' + hub.server.address().port + '/api/build/advise', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ build, budget: '50 ex', playstyle: { mustKeep } }),
    });
    assert.ok(response.ok);
    const { plan } = await response.json();
    return Object.values(plan.shoppingOptions).flatMap((option) => (option.items || []).map((item) => item.slot));
  };
  for (const boundary of ['. Keep ', ', ', '; ', ' with ', ' plus ', ' as well as ', ' and ', ' or ', ' also ', ' too ']) {
    assert.ok(!(await slots('Keep my off-hand buckler' + boundary + 'my warpick mace')).includes('Weapon 1'), boundary);
    assert.ok(!(await slots('main hand mace' + boundary + 'my shield')).includes('Weapon 2'), boundary);
  }
  assert.ok((await slots('my Crown Mace in the off-hand', 'Crown Mace')).includes('Weapon 1'));
  assert.ok(!(await slots('my Warpick in my main hand', 'Crown Mace')).includes('Weapon 1'));
});

test('RC23 locked Set 3 cannot supply a rune affinity or a craft and independent prefixes fill the chest', () => {
  const chest = ['Rarity: RARE', 'Storm Shell', 'Vaal Cuirass', 'Quality: 20', 'Crafted: true',
    'Prefix: A', 'Suffix: B', 'Suffix: C', 'Suffix: D', 'Implicits: 0', '{custom}70% increased Armour', '{custom}+100 to maximum Life'].join('\n');
  const weapons = { 'Weapon 1': 'Rarity: RARE\nStorm Club\nWarpick\nImplicits: 0\n80% increased Physical Damage', 'Body Armour': chest };
  const third = 'Weapon 1 Set 3';
  const read = (items, nodes = []) => parsePobXml(buildXml({ groups: [{ gems: ['Rolling Slam'] }], items, nodes }));
  const all = { ...weapons, [third]: 'Rarity: RARE\nStorm Flame\nWarpick\nImplicits: 0\n80% increased Fire Damage' };
  const build = read(all);
  assert.equal(build.equipped['Body Armour'].openSlots, 0);
  assert.ok(build.equipped[third]);
  const advice = analyzeBuild(build);
  assert.deepEqual(advice.expeditionRunes, analyzeBuild(read(weapons)).expeditionRunes);
  assert.ok(!advice.easyCrafts.some((item) => item.slot === third || item.slot === 'Body Armour'));
  assert.ok(analyzeBuild(read(all, [50042])).easyCrafts.some((item) => item.slot === third));
});

test('RC23 duplicate Trade rolls need every maximum before adding an upper bound', () => {
  const trade = new Poe2TradeClient(root);
  const filter = (...maxima) => trade.buildTradeQuery({ parsedItem: { mods: [] },
    selectedMods: maxima.map((max) => ({ tradeStatId: 'explicit.rarity', min: '14', max })) }).query.stats[0].filters[0].value;
  assert.deepEqual(filter('22', ''), { min: 28 });
  assert.deepEqual(filter(undefined, 22), { min: 28 });
  assert.deepEqual(filter('22', 20), { min: 28, max: 42 });
});

test('RC23 final supports outlast expired leveling gems and Lineage checks every intersecting interval', () => {
  const skill = (id, from, to, ...support_skills) => ({ id, level_interval: [from, to], support_skills });
  const supports = [{ id: 'Lineage', target_skill_id: 'Spark', lineage_limit: 3 }];
  const spark = skill('Spark', 1, 90, skill('Old', 1, 20), skill('Other', 21, 40));
  const added = merge({ skills: [spark] }, { supports });
  assert.deepEqual(added.merged.skills[0].support_skills.at(-1).level_interval, [41, 90]);
  const arc = skill('Arc', 70, 85, 'Lineage');
  for (const other of [arc, skill('Arc', 1, 100, skill('Lineage', 70, 85))]) {
    const result = merge({ skills: [skill('Spark', 1, 100), other] }, { supports });
    assert.equal(result.counts.addedSupports, 0);
    assert.match(result.skippedSupportDetails[0].reason, /Lineage.*70/);
  }
  assert.equal(merge({ skills: [spark, skill('Arc', 1, 40, 'Lineage')] }, { supports }).counts.addedSupports, 1);
  const helm = { inventory_id: 'Helm1', unique_name: 'Solus Ipse' };
  const withHelm = (level_interval) => merge({ skills: [spark, arc], inventory_slots: [{ ...helm, level_interval }] }, { supports });
  assert.equal(withHelm([1, 85]).counts.addedSupports, 1);
  assert.equal(withHelm([1, 84]).counts.addedSupports, 0);
});

test('RC23 native Ollama routes share the discovery prefix and empty OpenAI model lists succeed', async () => {
  for (const status of [404, 405]) {
    for (const path of ['/proxy/api', '/proxy/api/tags', '/proxy', '/proxy/v1']) {
      const opts = { provider: 'ollama', model: 'local', baseUrl: 'http://localhost:1234' + path, userPrompt: 'Hello', fetchImpl: async (url, init) => {
        const route = new URL(url).pathname;
        if (route === '/proxy/api/tags') return Response.json({ models: [{ name: 'local' }] });
        if (route === '/proxy/api/chat') {
          const body = JSON.parse(init.body);
          assert.equal(body.stream, false);
          assert.equal(body.model, 'local');
          assert.equal(body.messages.at(-1).content, 'Hello');
          return Response.json({ message: { content: 'Hello back' }, done_reason: 'stop' });
        }
        return new Response('Not Found', { status });
      } };
      assert.equal((await fetchAvailableModels(opts))[0].id, 'local');
      assert.equal((await callAiProvider(opts)).text, 'Hello back');
    }
  }
  const paths = [];
  assert.deepEqual(await fetchAvailableModels({ provider: 'ollama', fetchImpl: async (url) => {
    paths.push(new URL(url).pathname);
    return Response.json({ data: [] });
  } }), []);
  assert.deepEqual(paths, ['/v1/models']);
});

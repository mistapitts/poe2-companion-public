'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { root, inboxDir } = require('./helpers/isolated-env');
const { AgentInboxManager } = require('../hub/agent-inbox');
const { fetchAvailableModels, callAiProvider } = require('../hub/providers');
const { createLocalHubServer } = require('../hub/server');
const { POB_PARSER_VERSION, parsePobXml, getEffectiveActResistances, detectEquippedWeaponProfile, fitPlanToBudget, parseBudgetToTradeCap } = require('../hub/pob-parser');
const { parsePoe2Item, normalizeModTemplate } = require('../hub/item-parser');
const { buildAutoPriceQuery, buildFallbackAutoPriceQuery } = require('../hub/rare-auto-pricer');
const { Poe2TradeClient } = require('../hub/trade');
const { mergeAdditionsIntoBuildJson } = require('../overlay/build-planner-export');
const { buildXml } = require('./helpers/pob-build-xml');
const { startMainApp } = require('./helpers/main-app');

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

test('RC22 parameterized recordings arrive byte-for-byte in the inbox, Gemini and both transcription paths', async (t) => {
  const bytes = Buffer.alloc(3120, 0xa7);
  const audioBase64 = 'data:audio/webm;codecs=opus;base64,' + bytes.toString('base64');
  const inbox = new AgentInboxManager({ inboxDir });
  for (const zone of ['', null, 'Optional zone name', 'Clearfell']) {
    const q = inbox.createQuestion({ zone: 'The Grelwood', question: 'Where next?', audioBase64 });
    assert.deepEqual(fs.readFileSync(path.join(q.questionDir, 'voice.webm')), bytes);
    const answer = inbox.recordAnswer(q.id, { answer: 'Keep going.', zone });
    assert.equal(answer.zone, zone === 'Clearfell' ? zone : 'The Grelwood');
  }
  const uploads = [];
  const fetchImpl = async (url, init) => {
    if (String(url).includes('transcriptions')) {
      uploads.push(Buffer.from(await init.body.get('file').arrayBuffer()));
      return Response.json({ text: 'Question' });
    }
    if (String(url).includes('googleapis')) {
      uploads.push(Buffer.from(JSON.parse(init.body).contents[0].parts.at(-1).inline_data.data, 'base64'));
      return Response.json({ candidates: [{ content: { parts: [{ text: 'OK' }] } }] });
    }
    return Response.json({ choices: [{ message: { content: 'OK' } }] });
  };
  for (const provider of ['gemini', 'openai']) await callAiProvider({ provider, apiKey: 'fixture', audioBase64, fetchImpl });
  const call = await localHub(t, fetchImpl);
  await call('settings', { apiKeys: { openai: 'fixture' } });
  await call('transcribe', { audioBase64 });
  assert.deepEqual(uploads, [bytes, bytes, bytes]);
});

test('RC22 Ollama handles Open WebUI 405, explicit route 404 and native proxy tags without retrying missing models', async () => {
  for (const [path, success] of [['/ollama', '/ollama/v1'], ['/ollama/api', '/ollama/v1'], ['/chat/completions', ''], ['/proxy/api', '/proxy/api']]) {
    const paths = [];
    const opts = { provider: 'ollama', model: 'local', baseUrl: 'http://localhost:1234' + path, fetchImpl: async (url) => {
      const route = new URL(url).pathname;
      paths.push(route);
      if (route === success + (path === '/proxy/api' ? '/tags' : '/models')) return Response.json({ models: [{ name: 'local' }] });
      if (route === success + '/chat/completions') return Response.json({ choices: [{ message: { content: 'ok' } }] });
      return new Response('No route matches ' + route, { status: path.startsWith('/ollama') ? 405 : 404 });
    } };
    assert.equal((await fetchAvailableModels(opts))[0].id, 'local');
    assert.equal((await callAiProvider(opts)).text, 'ok');
    assert.doesNotMatch(paths.join(), /api\/api/);
  }
  let calls = 0;
  await assert.rejects(fetchAvailableModels({ provider: 'ollama', baseUrl: 'http://localhost:1234/ollama', fetchImpl: async () => {
    calls++;
    return Response.json({ error: 'model "x" not found' }, { status: 404 });
  } }), /model.*not found/);
  assert.equal(calls, 1);
});

test('RC22 final additions, refunds, swaps and socket limits use the actual target interval', () => {
  const early = { id: 'early', level_interval: [1, 60] };
  const late = { id: 'late', level_interval: [61, 90] };
  const always = { id: 'always', level_interval: [1] };
  const entries = [always, early, late];
  const support = { id: 'new', target_skill_id: 'spark', replaces_ids: ['late'] };
  const result = mergeAdditionsIntoBuildJson({ passives: entries, skills: [{ id: 'spark', support_skills: entries }] },
    { passives: [{ id: 'new' }], removedPassives: [{ ids: ['late'] }], supports: [support] });
  for (const list of [result.merged.passives, result.merged.skills[0].support_skills]) {
    assert.deepEqual(list.find((x) => x.id === 'new').level_interval, [61, 90]);
    assert.deepEqual(list[0], always);
    assert.ok(!list.includes(late));
  }
  const leveling = Array.from({ length: 4 }, (_, i) => ({ id: 'old' + i, level_interval: [1, 30] }));
  const sockets = (count) => mergeAdditionsIntoBuildJson({ skills: [{ id: 'spark', support_skills: [...leveling, ...Array(count).fill('always')] }] }, { supports: [support] });
  assert.deepEqual(sockets(1).merged.skills[0].support_skills.at(-1).level_interval, [31, 100]);
  assert.equal(sockets(5).counts.addedSupports, 0);
});

test('RC22 Shopper distinguishes totals, mandatory crafting, alternatives, quantities, negations and owned bases', () => {
  const fit = (estimatedCost, budget = 20) => {
    const item = { estimatedCost };
    const option = { items: [item, { estimatedCost: '4 ex' }] };
    const rates = { exalted: 1, divine: 300 };
    const limits = fitPlanToBudget({ recommendedOption: 'A', shoppingOptions: { A: option } }, {
      budgetCap: parseBudgetToTradeCap(budget + ' ex', 300, rates), currencyRatesMap: rates, divineExaltedRate: 300,
    });
    return [limits.get(item).maxPrice, option.totalEstimatedCost];
  };
  assert.deepEqual(fit('15 ex + 10 ex crafting (25 ex total)', 30), [15, 'up to 29 ex']);
  assert.deepEqual(fit('25 ex total (ring 15 ex, omen 10 ex)', 30), [25, 'up to 29 ex']);
  assert.deepEqual(fit('10 ex base (6 ex Omen + 4 ex runes to finish the item)'), [6, 'up to 20 ex']);
  assert.deepEqual(fit('10 ex base + 2 runes at 4 ex each'), [8, 'up to 20 ex']);
  assert.deepEqual(fit('0 ex base (already owned) + 8 ex crafting'), [0, 'up to 12 ex']);
  for (const note of ['no essences or omens', 'runes included', 'has 2 rune sockets', '15 ex if you buy it already crafted']) {
    assert.deepEqual(fit('10 ex base (' + note + ')'), [10, 'up to 14 ex'], note);
  }
});

test('RC22 Must Keep limits hand qualifiers to one item and recognizes actual axe names', async (t) => {
  const call = await localHub(t, async () => Response.json({ result: [] }));
  for (const [baseType, off, mustKeep, allowed] of [['Warpick', 'Crown Mace', 'my off-hand mace', true],
    ['Longsword', 'Longsword', 'my off-hand sword', true], ['Hook Axe', '', 'amulet that maxes my resists', true],
    ['Hook Axe', '', 'a ring that relaxes requirements', true], ['Hook Axe', '', 'my battleaxe', false]]) {
    const build = { characterName: 'Hero', level: 85, mainSkillName: 'Glacial Hammer', mainSocketGroup: 1, stats: { life: 1800 },
      skills: [{ index: 1, enabled: true, activeSkill: { name: 'Glacial Hammer' }, supports: [] }],
      equipped: { 'Weapon 1': { baseType }, 'Weapon 2': { baseType: off } } };
    const { plan } = await call('build/advise', { build, budget: '50 ex', playstyle: { mustKeep } });
    assert.equal(Object.values(plan.shoppingOptions).some((option) => option.items?.some((item) => item.slot === 'Weapon 1')), allowed, mustKeep);
  }
});

test('RC22 XML fallback scopes maximum resistances, transfers Forged in Flame and upgrades version 7 saves', async (t) => {
  const amulet = 'Rarity: RARE\nStorm Star\nStellar Amulet\nImplicits: 0\n+3% to Maximum Fire Resistance';
  const xml = buildXml({ level: 55, nodes: [9928, 48537], items: { Amulet: amulet },
    config: '<Input name="resistancePenalty" number="-60"/>' })
    .replace('</Spec>', '<WeaponSet2 nodes="9928"/></Spec>')
    .replace('</Build>', ['Fire', 'Cold', 'Lightning'].map((s) => '<PlayerStat stat="' + s + 'Resist" value="62"/>').join('') + '</Build>');
  const caps = (source) => {
    const res = getEffectiveActResistances(parsePobXml(source));
    return [res.fireRes, res.coldRes, res.lightningRes];
  };
  assert.deepEqual(caps(xml), [78, 78, 78]);
  assert.deepEqual(caps(xml.replace('WeaponSet2', 'WeaponSet1')), [78, 79, 78]);
  const source = xml.replace(',48537', '').replace('+3% to Maximum Fire Resistance', '{enchant}Allocates Embracing Frost');
  const app = await startMainApp(t);
  app.pobBridge.saveBuild({ ...parsePobXml(xml), rawXml: source, characterName: 'Hero', parserVersion: 7 });
  const updated = app.pobBridge.loadSavedBuild('Hero');
  assert.ok(POB_PARSER_VERSION > 7, 'The current parser supersedes the saved v7 build');
  assert.equal(updated.parserVersion, POB_PARSER_VERSION);
  assert.equal(getEffectiveActResistances(updated).coldRes, 76);
});

test('RC22 Set 3 requires Manifold Master and independent custom pairs cannot imply a spare slot', () => {
  const build = { activeWeaponSet: 1, mainSkillName: 'Lightning Arrow', equipped: {
    'Weapon 1': { baseType: 'Dueling Wand' }, 'Weapon 1 Set 3': { baseType: 'Dualstring Bow' },
  } };
  assert.equal(detectEquippedWeaponProfile(build).weaponSet, 1);
  assert.equal(detectEquippedWeaponProfile({ ...build, passiveNodes: ['50042'] }).weaponSet, 3);
  for (const pair of [['80% increased Physical Damage', '+120 to Accuracy Rating'], ['+20 to Armour', '+25 to Evasion Rating'],
    ['+1% to Maximum Fire Resistance', '+30% to Fire Resistance']]) {
    const item = ['Rarity: RARE', 'Storm Song', 'Ruby Ring', 'Crafted: true', 'Prefix: A', 'Prefix: B', 'Suffix: C', 'Suffix: D',
      'Implicits: 0', ...pair.map((line) => '{custom}' + line)].join('\n');
    assert.equal(parsePobXml(buildXml({ items: { 'Ring 1': item } })).equipped['Ring 1'].openSlots, 0, pair.join());
  }
});

test('RC22 Auto Price floors admit unfinished exact matches and both Trade queries aggregate advanced rolls', () => {
  const bow = { itemClass: 'Bows', rarity: 'Rare', baseType: 'Dualstring Bow', quality: 0, runeSockets: 0, filledRuneSockets: 0,
    weapon: { pDps: 108, totalDps: 108 }, mods: [{ text: '100% increased Physical Damage' }] };
  const primary = buildAutoPriceQuery(bow);
  const indexedFloor = Number((108 * 1.2 * 0.9).toFixed(1));
  const prepared = primary.query.filters.equipment_filters.filters;
  assert.equal(prepared.pdps.min, indexedFloor, '20%-quality Trade index, without any projected runes');
  assert.equal(prepared.rune_sockets, undefined);
  const relaxed = buildFallbackAutoPriceQuery(primary, { totalFound: 0 }).query.filters.equipment_filters.filters;
  assert.ok(relaxed.pdps.min > 0 && relaxed.pdps.min < prepared.pdps.min);
  assert.equal(relaxed.rune_sockets, undefined);
  const ring = parsePoe2Item(['Item Class: Rings', 'Rarity: Rare', 'Test Ring', 'Ruby Ring', '--------', 'Item Level: 80', '--------',
    '{ Prefix Modifier "Shiny" (Tier: 1) }', '18% increased Rarity of Items found',
    '{ Suffix Modifier "of Wealth" (Tier: 1) }', '17% increased Rarity of Items found'].join('\n'));
  assert.equal(ring.mods.length, 2);
  const tradeStatId = 'explicit.rarity';
  for (const mod of ring.mods) mod.tradeStatId = tradeStatId;
  const selectedMods = ring.mods.map(({ suggestedMin }) => ({ tradeStatId, min: String(suggestedMin) }));
  const trade = new Poe2TradeClient(root);
  const manual = trade.buildTradeQuery({ parsedItem: ring, selectedMods }).query.stats[0].filters;
  assert.equal(manual.length, 1);
  assert.equal(manual[0].value.min, 28);
  const auto = buildAutoPriceQuery(ring).query.stats.flatMap(g => g.filters).filter(f => f.id === tradeStatId);
  assert.equal(auto.length, 1);
  assert.ok(auto[0].value.min > Math.max(18, 17) && auto[0].value.min <= 35, 'Both lines contribute to one self-matching minimum');
  assert.equal(normalizeModTemplate("Guard equal to 100% of Flask's recovery amount for 4 seconds").value, 100);
  assert.equal(normalizeModTemplate('Adds 10 to 20 Cold Damage').value, 15);
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
require('./helpers/isolated-env');

const { loadConfig, resolveFeatureAi, saveConfig } = require('../hub/config');
const { callAiProvider } = require('../hub/providers');
const { KnowledgeBase } = require('../hub/kb');
const { answerQuestion, filterCiShoppingPlan, parseStructuredCoachJson, runPublicModelCouncil } = require('../hub/ai');
const { isChaosInoculationBuild, resolveTradeStatFilter, filterExpeditionRunesForBuild, buildUpgradeTradeQuery } = require('../hub/pob-parser');
const { Poe2TradeClient } = require('../hub/trade');
const { CurrencyRatesClient } = require('../hub/currency');
const { createLocalHubServer } = require('../hub/server');
const { detectPoe2PausedFromOcrText } = require('../overlay/pause-guard');
const { detectPoe2WasdMode, normalizePriceCheckHotkey } = require('../overlay/wasd-guard');

test('RC4 Pause Guard treats isolated Escape labels as uncertain and recognizes WORLD MAP QUESTS', () => {
  for (const isolated of ['RESUME', 'PAUSED', 'OPTIONS', 'RETURN TO CHECKPOINT']) {
    const res = detectPoe2PausedFromOcrText(isolated);
    assert.equal(res.paused, false, `${isolated} should not claim confirmed pause`);
    assert.equal(res.uncertain, true, `${isolated} must be uncertain so Auto-Pause never double-toggles Esc`);
  }
  const mergedMap = detectPoe2PausedFromOcrText('WORLD MAP QUESTS');
  assert.equal(mergedMap.paused, true);
  assert.equal(mergedMap.reason, 'world-map');
});

test('RC4 WASD Guard preserves custom multi-modifier hotkeys and treats unreadable primary INI as uncertain', () => {
  assert.equal(normalizePriceCheckHotkey('Alt+Shift+P'), 'Alt+Shift+P');
  assert.equal(normalizePriceCheckHotkey('Ctrl+Shift+D'), 'CommandOrControl+Shift+D');
  assert.equal(normalizePriceCheckHotkey('F2'), 'F2');
  assert.equal(detectPoe2WasdMode(path.join(os.tmpdir(), 'nonexistent-poe2-config-xyz.ini')), null);
});

test('RC4 KB Unified Auto-Answer Gate blocks economy/gear noise and returns multi-Act permanent buffs', async () => {
  const kb = new KnowledgeBase(
    path.join(__dirname, '..', 'kb'),
    path.join(os.tmpdir(), `poe2-pub-rc4-notes-${Date.now()}.md`)
  );
  // Both Opus P1 #1 and Sol P1 #8 reproductions must NOT auto-answer from KB!
  assert.deepEqual(kb.selectAutoAnswerHits('Best weapon for act 1', { zone: 'Clearfell' }), []);
  assert.deepEqual(kb.selectAutoAnswerHits('How much does a Divine Orb cost in the Molten Vault in Act 3?', { zone: 'Molten Vault' }), []);

  // Multi-Act query must return BOTH requested Acts!
  const multiAct = kb.selectAutoAnswerHits('What are the permanent buffs in Acts 1 and 4?');
  assert.ok(multiAct.length >= 2, 'Expected both Act 1 and Act 4 sections');

  // Direct API-key path (`answerQuestion`) must use the EXACT same gate and fall through to AI provider!
  let calledProvider = false;
  const res = await answerQuestion({
    question: 'Best weapon for act 1',
    zone: 'Clearfell',
    kb,
    cfg: {
      aiProvider: 'gemini',
      aiModels: { gemini: 'gemini-3.5-flash-lite' },
      apiKeys: { gemini: 'test-key' },
      checkLocalKbFirst: true,
    },
    fetchImpl: async () => {
      calledProvider = true;
      return {
        ok: true,
        json: async () => ({
          candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'Use a rare high-DPS weapon for your skill.' }] } }],
        }),
      };
    },
  });
  assert.equal(calledProvider, true);
  assert.equal(res.answeredFromKb, false);
});

test('RC4 Model Migration, Provider-Scoped Overrides, Providers Effort & Council Strict JSON', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-rc4-cfg-'));
  try {
    const settingsPath = path.join(tmpDir, 'settings.json');
    fs.writeFileSync(settingsPath, JSON.stringify({
      aiProvider: 'openai',
      aiModels: {
        anthropic: 'claude-3-5-sonnet-20240620',
        ollama: 'gpt-4o-mini',
        openai: 'gpt-5.4-mini',
      },
      aiFeatureOverrides: {
        buildCoach: { model: 'claude-sonnet-5-6', effort: 'high' },
      },
    }), 'utf8');
    const loaded = loadConfig(settingsPath);
    assert.equal(loaded.aiModels.anthropic, 'claude-sonnet-5-6');
    assert.equal(loaded.aiModels.ollama, 'gpt-4o-mini', 'Ollama local model alias must NEVER be migrated');
    const resolved = resolveFeatureAi(loaded, 'buildCoach');
    assert.equal(resolved.provider, 'openai');
    assert.equal(resolved.model, 'gpt-5.4-mini', 'Stale Claude override must NOT leak into OpenAI');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // Provider effort & max_tokens checks
  const seen = [];
  const mockFetch = async (_u, opts) => {
    seen.push(JSON.parse(opts.body));
    return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'ok' }], choices: [{ finish_reason: 'stop', message: { content: 'ok' } }], stop_reason: 'end_turn' }) };
  };
  await callAiProvider({ provider: 'anthropic', apiKey: 'k', model: 'claude-sonnet-5-6', reasoningEffort: '', systemPrompt: 's', userPrompt: 'u', fetchImpl: mockFetch });
  assert.equal(seen[0].max_tokens, 16384);
  await callAiProvider({ provider: 'openai', apiKey: 'k', model: 'gpt-5.4-mini', reasoningEffort: 'xhigh', systemPrompt: 's', userPrompt: 'u', fetchImpl: mockFetch });
  assert.equal(seen[1].reasoning_effort, 'xhigh');
  await callAiProvider({ provider: 'openrouter', apiKey: 'k', model: 'anthropic/claude-sonnet-5-6', reasoningEffort: 'high', systemPrompt: 's', userPrompt: 'u', fetchImpl: mockFetch });
  assert.equal(seen[2].reasoning?.effort, 'high');
  await callAiProvider({ provider: 'xai', apiKey: 'k', model: 'grok-3-mini', reasoningEffort: 'high', systemPrompt: 's', userPrompt: 'u', fetchImpl: mockFetch });
  assert.equal(seen[3].reasoning_effort, 'high');

  // Shared JSON validator rejects arrays and malformed JSON across EVERY Council path
  assert.equal(parseStructuredCoachJson('[{"answer":"wrapped"}]'), null);
  assert.equal(parseStructuredCoachJson('{"answer":"cut off'), null);
  assert.equal(parseStructuredCoachJson('{"answer":"Valid answer"}')?.answer, 'Valid answer');

  const councilCfg = {
    aiModels: { gemini: 'gemini-3.5-flash-lite', openai: 'gpt-5.4-mini' },
    apiKeys: { gemini: 'gk', openai: '' },
    modelCouncil: {
      slotCount: 2,
      arbiterSlotIndex: 0,
      slots: [
        { provider: 'gemini', model: 'gemini-3.5-flash-lite', effort: 'high' },
        { provider: 'openai', model: 'gpt-5.4-mini', effort: 'high' },
      ],
    },
  };
  await assert.rejects(
    runPublicModelCouncil({
      cfg: councilCfg,
      systemPrompt: 's',
      userPrompt: 'u',
      expectJson: true,
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"answer":"malformed' }] } }] }),
      }),
    }),
    /No answer of the Model Council could be read|could not be read/
  );

  const singleWithSkip = await runPublicModelCouncil({
    cfg: councilCfg,
    systemPrompt: 's',
    userPrompt: 'u',
    expectJson: true,
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"answer":"Good advice"}' }] } }] }),
    }),
  });
  assert.equal(singleWithSkip.skippedSlots.length, 1);
  assert.match(singleWithSkip.arbiterFallbackNotice, /Skipped 1 configured slot/i);
});

test('RC4 Compound Trade Mods, Global/Local Scope, CI Rune Safety, Manual Trade Rarity/Foil & Long Query IDs', async () => {
  // Compound Life+Res mods must NEVER resolve with Life's number attached to Resistance!
  for (const compound of [
    '+80 Life + 30% Fire Res',
    '+60 Life, +30% Fire Res',
    '+80 Life and 30% Cold Res',
    '+60 Life / Chaos Res',
  ]) {
    assert.equal(resolveTradeStatFilter(compound), null, `Compound stat "${compound}" must return null`);
  }

  // Gloves global Attack Speed must NOT resolve to weapon-local Attack Speed!
  const mockStatsIndex = new Map([
    ['#% increased attack speed', [
      { id: 'explicit.stat_210067635', type: 'explicit', text: '#% increased Attack Speed (Local)' },
      { id: 'explicit.stat_681332047', type: 'explicit', text: '#% increased Attack Speed' },
    ]],
  ]);
  const gloveQuery = buildUpgradeTradeQuery({
    category: 'armour.gloves',
    title: 'Attack Speed Gloves',
    targetMods: ['12% increased Attack Speed'],
    statsIndex: mockStatsIndex,
  });
  assert.equal(gloveQuery.query.stats[0].filters[0]?.id, 'explicit.stat_681332047');

  // CI detection with explicit CI flag on partial import + Soul Core of Jiquani excluded + reversed rune swap blocked!
  const partialCiBuild = {
    level: 78,
    isCiBuild: true,
    stats: { life: 1, energyShield: 250, fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 100 },
    equipped: {},
    skills: [],
  };
  assert.equal(isChaosInoculationBuild(partialCiBuild), true);
  const expRunes = filterExpeditionRunesForBuild(partialCiBuild, 6);
  assert.equal((expRunes.items || []).some((r) => /Jiquani/i.test(r.name)), false);

  const ciPlan = {
    summary: 'CI upgrade',
    recommendedOption: 'A',
    easyCrafts: [
      { slot: 'Helmet', action: 'Replace the Iron Rune with a Body Rune.', why: 'More life' },
      { slot: 'Body Armour', action: 'Swap out an Iron Rune for Body Rune (unlike your Wand).', why: 'More life' },
      { slot: 'Helmet', action: 'Replace your Body Rune with an Iron Rune.', why: 'Better defense' },
    ],
    shoppingOptions: {
      A: {
        title: 'CI Belt',
        why: 'ES + Res',
        items: [{ slot: 'Belt', title: 'Belt', targetMods: ['+60 Life / Chaos Res', '+120 Life', '+50 to maximum Energy Shield'] }],
      },
    },
  };
  filterCiShoppingPlan(ciPlan);
  assert.equal(ciPlan.easyCrafts.length, 1);
  assert.match(ciPlan.easyCrafts[0].action, /Replace your Body Rune with an Iron Rune/);
  assert.deepEqual(ciPlan.shoppingOptions.A.items[0].targetMods, ['+50 to maximum Energy Shield']);

  // Manual Trade: Foil-only Unique returns warning + null summary; Rare search excludes Unique Headhunter; 180-char query ID accepted!
  const tradeTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-rc4-trade-'));
  try {
  const trade = new Poe2TradeClient(tradeTmp);
  trade.resolveCanonicalBaseType = async () => ({ matched: true, catalogLoaded: true, baseType: 'Trimmed Greaves' });
  trade._fetchJson = async (url) => {
    if (String(url).includes('/search/')) return { id: 'q_foil', total: 1, result: ['f1'] };
    return {
      result: [{ id: 'f1', listing: { price: { amount: 100, currency: 'divine' }, account: { name: 'foil_seller' } }, item: { name: 'Trampletoe', baseType: 'Trimmed Greaves', frameType: 3, foilVariation: 1 } }],
    };
  };
  const foilOnly = await trade.search({
    league: 'Conquerors of Wraeclast',
    parsedItem: { rarity: 'Unique', name: 'Trampletoe', baseType: 'Trimmed Greaves', itemClass: 'Boots' },
  });
  assert.equal(foilOnly.allSpecialOnly, true);
  assert.equal(foilOnly.summary, null);
  assert.ok(foilOnly.warning);

  trade.resolveCanonicalBaseType = async () => ({ matched: true, catalogLoaded: true, baseType: 'Heavy Belt' });
  trade._fetchJson = async (url) => {
    if (String(url).includes('/search/')) return { id: 'q_rare', total: 2, result: ['u1', 'r1'] };
    return {
      result: [
        { id: 'u1', listing: { price: { amount: 100, currency: 'divine' }, account: { name: 'hh_seller' } }, item: { name: 'Headhunter', baseType: 'Heavy Belt', frameType: 3 } },
        { id: 'r1', listing: { price: { amount: 15, currency: 'exalted' }, account: { name: 'rare_seller' } }, item: { name: 'Storm Strap', baseType: 'Heavy Belt', frameType: 2 } },
      ],
    };
  };
  const rareSearch = await trade.search({
    league: 'Conquerors of Wraeclast',
    parsedItem: { rarity: 'Rare', name: 'Storm Strap', baseType: 'Heavy Belt', itemClass: 'Belts' },
  });
  assert.equal(rareSearch.summary?.median, 15);
  assert.equal(rareSearch.summary?.currency, 'exalted');

  // 180-character query ID accepted in fetchMoreUpgradeListings
  const longQid = 'Q'.repeat(180);
  trade._registerContinuation(longQid, { allowedIds: ['abcdef123456'], league: 'Conquerors of Wraeclast' });
  trade._fetchJson = async () => ({
    result: [{ id: 'abcdef123456', listing: { price: { amount: 10, currency: 'exalted' }, account: { name: 's1' } }, item: { name: 'Test', typeLine: 'Heavy Belt', frameType: 2 } }],
  });
  const moreRes = await trade.fetchMoreUpgradeListings({ queryId: longQid, ids: ['abcdef123456'] });
  assert.equal(moreRes.ok, true);
  assert.equal(moreRes.listings.length, 1);
  } finally {
    fs.rmSync(tradeTmp, { recursive: true, force: true });
  }

  // Replica row excluded from ordinary Unique poe.ninja lookup
  const currTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-rc4-curr-'));
  const curr = new CurrencyRatesClient(currTmp);
  curr.getCategory = async () => ({
    category: 'UniqueArmours',
    categoryLabel: 'Unique Armours',
    divineExaltedRate: 120,
    source: 'mock',
    rates: [{ name: 'Shroud of the Lightless', baseType: '', variant: 'Replica', exaltedValue: 9000 }],
  });
  try {
    const repHit = await curr.lookupItem('Conquerors of Wraeclast', 'Shroud of the Lightless', 'Body Armours', null, 'Unique', 'Carnal Armour');
    assert.equal(repHit, null);
  } finally {
    fs.rmSync(currTmp, { recursive: true, force: true });
  }
});

test('RC4 Live /api/build/goal-triage never resurrects CI-incompatible shopping options', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-rc4-srv-'));
  const inboxDir = path.join(tmpDir, 'inbox');
  fs.writeFileSync(path.join(tmpDir, 'settings.json'), JSON.stringify({
    aiMode: 'agent-inbox',
    goalTriageMode: 'math',
    agentInboxDir: inboxDir,
  }), 'utf8');
  const srv = createLocalHubServer({
    dataDir: tmpDir,
    kbDir: path.join(__dirname, '..', 'kb'),
    watchAnswers: false,
    fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }),
  });
  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  const { port } = srv.server.address();
  try {
    const postJson = (urlPath, payload) => new Promise((resolve, reject) => {
      const body = JSON.stringify(payload);
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      }, (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(data) }));
      });
      req.on('error', reject);
      req.end(body);
    });
    const ciBuild = { characterName: 'CiTester', level: 88, stats: { life: 1, energyShield: 6000, fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 100 }, keystones: ['Chaos Inoculation'], equipped: {}, skills: [] };
    const rejectedPlan = {
      recommendedOption: null,
      noEligibleRecommendation: true,
      shoppingOptions: {
        A: { title: 'Life Belt', why: 'Adds Life', items: [{ slot: 'Belt', title: 'Life Belt', targetMods: [{ template: '+100 to maximum Life', required: true, ciIncompatible: true }] }] },
        B: { title: 'Life Boots', why: 'Adds Life', items: [{ slot: 'Boots', title: 'Life Boots', targetMods: [{ template: '+80 to maximum Life', required: true, ciIncompatible: true }] }] },
      },
    };
    for (const goal of ['budget', 'bosses', 'dying']) {
      const r = await postJson('/api/build/goal-triage', { goal, budgetText: '3 div', build: ciBuild, shopperPlan: rejectedPlan });
      assert.equal(r.status, 200);
      const titles = (r.json.recommendations || []).map((x) => x.title).join(' | ');
      assert.doesNotMatch(titles, /Life Belt|Life Boots/i, `Goal "${goal}" resurrected CI-blocked option!`);
    }
  } finally {
    await new Promise((resolve) => srv.server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

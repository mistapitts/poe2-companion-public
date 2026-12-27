'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
require('./helpers/isolated-env');

const { detectPoe2PausedFromOcrText } = require('../overlay/pause-guard');
const { getDefaultPoe2ConfigPath } = require('../overlay/wasd-guard');
const { KnowledgeBase } = require('../hub/kb');
const { loadConfig, applyConfigPatch, isModelCompatibleWithProvider, migrateRetiredModelId } = require('../hub/config');
const { callAiProvider } = require('../hub/providers');
const { resolveTradeStatFilter, analyzeBuild } = require('../hub/pob-parser');
const { filterCiShoppingPlan, parseStructuredCoachJson, isForbiddenCiLifeProse } = require('../hub/ai');
const { AgentInboxManager } = require('../hub/agent-inbox');
const { Pob2Bridge } = require('../overlay/pob-bridge');
const { Poe2TradeClient } = require('../hub/trade');
const { createLocalHubServer } = require('../hub/server');

test('RC5 Pause Guard: Weapon Set without trailing ), OPTIONS MENU, EXIT TO LOG IN, and chat+WORLD MAP QUESTS never return unpaused certain', () => {
  const ws = detectPoe2PausedFromOcrText('SKILL POINTS: 6\nI Weapon Set 6 (6)');
  assert.equal(ws.paused, true);
  assert.equal(ws.reason, 'passive-tree');

  const dualWs = detectPoe2PausedFromOcrText('I Weapon Set 6 (6)\nII Weapon Set 6 (6)');
  assert.equal(dualWs.paused, true);

  const singleWs = detectPoe2PausedFromOcrText('I Weapon Set 6 (6)');
  assert.equal(singleWs.paused, false);
  assert.equal(singleWs.uncertain, true);

  for (const label of ['OPTIONS MENU', 'EXIT TO LOG IN', 'CHARACTER SELECTION', 'MICROTRANSACTIONS', 'WORLD MAP QUESTS']) {
    const r = detectPoe2PausedFromOcrText(label);
    assert.ok(r.paused === true || r.uncertain === true, `Expected paused or uncertain for "${label}", got ${JSON.stringify(r)}`);
  }

  const chatThenMap = detectPoe2PausedFromOcrText('[Global] Exile: hello\nWORLD MAP QUESTS');
  assert.ok(chatThenMap.paused === true || chatThenMap.uncertain === true, 'WORLD MAP QUESTS after chat must not return certain unpaused');
});

test('RC5 WASD Guard: EACCES on primary Documents INI does not fall back to stale mouse INI', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-wasd-rc5-'));
  const origExists = fs.existsSync;
  const origStat = fs.statSync;
  const primaryIni = path.join(tmpDir, 'My Games', 'Path of Exile 2', 'poe2_production_Config.ini');
  try {
    fs.statSync = (p) => {
      if (p === primaryIni) {
        const err = new Error('EACCES');
        err.code = 'EACCES';
        throw err;
      }
      return origStat(p);
    };
    const picked = getDefaultPoe2ConfigPath({ documentsDir: tmpDir });
    assert.equal(picked, primaryIni);
  } finally {
    fs.existsSync = origExists;
    fs.statSync = origStat;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('RC5 KB Gate & Multi-Act Parser: blocks live prices/equip advice, keeps King in the Mists Spirit, parses Acts 1, 2, and 3 without Act 10 bug', () => {
  const kb = new KnowledgeBase(path.join(__dirname, '..', 'kb'));
  assert.deepEqual(kb.selectAutoAnswerHits('What are the current prices of Skill Gems and Support Gems?'), []);
  assert.deepEqual(kb.selectAutoAnswerHits('Which rare weapon to equip in the Molten Vault?'), []);

  const kingHits = kb.selectAutoAnswerHits('How much permanent Spirit do I get from King in the Mists in Freythorn?');
  assert.ok(kingHits.length >= 1, 'Static campaign reward Spirit query must still match KB');

  const tmpKb = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-kb-rc5-'));
  try {
    fs.writeFileSync(path.join(tmpKb, 'manifest.json'), JSON.stringify({ files: ['acts.md'] }));
    fs.writeFileSync(path.join(tmpKb, 'acts.md'), [
      '# Acts',
      '## Act 1 Permanent Buffs',
      '- **Tags:** act 1, permanent buffs, spirit',
      'Act 1 gives Cold Res and +30 Spirit.',
      '## Act 2 Permanent Buffs',
      '- **Tags:** act 2, permanent buffs, resistance',
      'Act 2 gives Lightning Res and Altar choice.',
      '## Act 3 Permanent Buffs',
      '- **Tags:** act 3, permanent buffs, spirit',
      'Act 3 gives Fire Res, +30 Spirit, and Venom Draught.',
    ].join('\n'));
    const multiKb = new KnowledgeBase(tmpKb);
    const hits123 = multiKb.selectAutoAnswerHits('What are the permanent buffs in Acts 1, 2, and 3?');
    assert.equal(hits123.length, 3, 'Acts 1, 2, and 3 must return all three Acts');
    const hits1to4Missing = multiKb.selectAutoAnswerHits('What are the permanent buffs in Acts 1 to 4?');
    assert.equal(hits1to4Missing.length, 0, 'Incomplete Act coverage must not return partial KB answer');
    const act10Hits = multiKb.search('Act 10 permanent buffs');
    assert.equal(act10Hits.some((h) => /Act 1\b/.test(h.heading) && h.score > h.topicalScore), false, 'Act 10 must never boost Act 1');
  } finally {
    fs.rmSync(tmpKb, { recursive: true, force: true });
  }
});

test('RC5 Config & Providers: Ollama override preserved, provider switch never assigns llama3.2 to OpenAI, retired Claude IDs migrate, grok-4 omits reasoning_effort', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-cfg-rc5-'));
  try {
    const cfgPath = path.join(tmpDir, 'settings.json');
    fs.writeFileSync(cfgPath, JSON.stringify({
      aiProvider: 'ollama',
      aiModels: { ollama: 'gpt-4o-mini' },
      aiFeatureOverrides: { askAi: { model: 'gpt-4o-mini', effort: '' } },
    }));
    const loaded = loadConfig(cfgPath);
    assert.equal(loaded.aiFeatureOverrides.askAi.model, 'gpt-4o-mini', 'Ollama override named gpt-4o-mini must not migrate');

    const switched = applyConfigPatch({
      aiProvider: 'ollama',
      aiModels: { ollama: 'llama3.2', openai: 'gpt-5.4-mini' },
      apiKeys: { openai: 'sk-test' },
      aiFeatureOverrides: { askAi: { model: 'llama3.2', effort: '', provider: 'ollama' } },
    }, {
      aiProvider: 'openai',
      aiModel: 'gpt-5.4-mini',
      aiFeatureOverrides: { askAi: { model: 'llama3.2', effort: '' } },
    });
    assert.equal(switched.aiFeatureOverrides.askAi.provider, 'ollama', 'Echoed Ollama model across OpenAI switch must keep ollama provider');

    assert.equal(isModelCompatibleWithProvider('claude-sonnet-5-6', 'openrouter'), false);
    assert.equal(isModelCompatibleWithProvider('claude-sonnet-5-6', 'ollama'), false);
    assert.equal(migrateRetiredModelId('claude-3-7-sonnet-20250219', 'anthropic'), 'claude-sonnet-5-6');
    assert.equal(migrateRetiredModelId('claude-3-5-haiku-20241022', 'anthropic'), 'claude-haiku-5-5');
    assert.equal(migrateRetiredModelId('claude-opus-4-1-20250805', 'anthropic'), 'claude-sonnet-5-6');

    let capturedBody = null;
    await callAiProvider({
      provider: 'xai',
      apiKey: 'xai-test',
      model: 'grok-4',
      reasoningEffort: 'high',
      systemPrompt: 'sys',
      userPrompt: 'hi',
      fetchImpl: async (_url, opts) => {
        capturedBody = JSON.parse(opts.body);
        return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }) };
      },
    });
    assert.equal(capturedBody.reasoning_effort, undefined, 'grok-4 must not send reasoning_effort');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('RC5 PoB Parser & CI Filter: exact combined stats resolve, category beats weapon word in title, Lab-confirmed CI & Wand/Staff scoping', () => {
  const statsIndex = new Map([
    ['# to strength and dexterity', [{ id: 'explicit.stat_153777645', type: 'explicit', text: '+# to Strength and Dexterity' }]],
    ['#% increased attack speed', [
      { id: 'explicit.stat_210067635', type: 'explicit', text: '#% increased Attack Speed (Local)' },
      { id: 'explicit.stat_681332047', type: 'explicit', text: '#% increased Attack Speed' },
    ]],
  ]);
  const dualAttr = resolveTradeStatFilter('+25 to Strength and Dexterity', statsIndex, { category: 'accessory.ring' });
  assert.equal(dualAttr?.id, 'explicit.stat_153777645');

  const glovesAs = resolveTradeStatFilter('12% increased Attack Speed', statsIndex, { category: 'armour.gloves', title: 'Spear Attack Speed Gloves' });
  assert.equal(glovesAs?.id, 'explicit.stat_681332047', 'Authoritative armour.gloves category must beat Spear in title');

  const ciBuildIncomplete = {
    characterName: 'CiTest',
    level: 85,
    stats: { life: 900, energyShield: 3200, fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 100 },
    equipped: { Helmet: { slot: 'Helmet', name: 'Circlet', rarity: 'RARE', sockets: 'S', socketCount: 1, occupiedRuneSockets: 0 } },
    flasks: [{ slot: 'Flask 1', baseType: 'Grand Life Flask', name: 'Grand Life Flask' }],
  };
  const analysis = analyzeBuild(ciBuildIncomplete, { isCi: true });
  assert.equal(analysis.bottlenecks.some((b) => /Life Flask/i.test(b.title)), false);
  assert.equal(analysis.easyCrafts.some((c) => /Body Rune/i.test(c.suggestions.join(' '))), false);
  assert.equal(analysis.expeditionRunes.some((r) => /Jiquani/i.test(r.name)), false);

  const plan = {
    recommendedOption: 'A',
    easyCrafts: [
      { slot: 'Helmet', action: 'Replace the Body Rune in your Helmet with an Iron Rune', why: 'Remove wasted Life rune' },
    ],
    shoppingOptions: {
      A: {
        title: 'Upgrades',
        items: [
          { slot: 'Helmet', tradeCategory: 'armour.helmet', title: 'Helmet for a Wand build', targetStats: ['Socket a Body Rune'] },
          { slot: 'Weapon 1', tradeCategory: 'weapon.wand', title: 'Caster Wand', targetStats: ['Socket a Soul Core of Jiquani'] },
          { slot: 'Boots', tradeCategory: 'armour.boots', title: 'High ES Boots', targetStats: ['+200 to maximum Energy Shield'] },
        ],
      },
    },
  };
  filterCiShoppingPlan(plan);
  assert.equal(plan.easyCrafts.length, 1, 'Safe Body Rune removal in Helmet must be preserved');
  assert.equal(plan.shoppingOptions.A.items.length, 1, 'Helmet for Wand build Body Rune and Wand Jiquani must both be removed');
  assert.equal(plan.shoppingOptions.A.items[0].slot, 'Boots');
  assert.equal(isForbiddenCiLifeProse('Replace the Body Rune in your Helmet with an Iron Rune'), false);
});

test('RC5 Coach JSON Parser: accepts simRequests/clarifyingQuestions with empty answer and rejects prose-prefixed JSON arrays', () => {
  assert.ok(parseStructuredCoachJson('{"answer":"","simRequests":[{"kind":"whatif","label":"Test","addSupportName":"Elemental Focus"}]}'));
  assert.ok(parseStructuredCoachJson('{"answer":null,"clarifyingQuestions":[{"question":"Which skill?"}]}'));
  assert.equal(parseStructuredCoachJson('Here is the response: [{"answer":"wrapped"}]'), null);
});

test('RC5 Local Agent Memory: originating question characterName wins and concurrent unloaded-character saves never overwrite each other', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-mem-rc5-'));
  try {
    const inbox = new AgentInboxManager({ inboxDir: tmpDir });
    try {
      const q = inbox.createQuestion({ feature: 'buildCoach', question: 'Help char A', characterName: 'CharA' });
      const rec = inbox.recordAnswer(q.id, { answer: 'Answer for A', characterName: 'CharB' });
      assert.equal(rec.characterName, 'CharA', 'Originating question characterName must take precedence');
    } finally {
      inbox.stopWatching?.();
    }

    const bridge = new Pob2Bridge({ userDataDir: tmpDir });
    bridge.saveCharacterMemory('CharA', {
      chatMessages: [
        { role: 'assistant', text: 'Pending q1', questionId: 'q1' },
        { role: 'assistant', text: 'Pending q2', questionId: 'q2' },
      ],
    });
    bridge.saveCharacterMemory('CharA', { upsertLocalAgentMessage: { role: 'assistant', text: 'Final 1', questionId: 'q1' } });
    bridge.saveCharacterMemory('CharA', { upsertLocalAgentMessage: { role: 'assistant', text: 'Final 2', questionId: 'q2' } });
    const mem = bridge.loadCharacterMemory('CharA');
    assert.equal(mem.chatMessages.some((m) => m.text === 'Final 1'), true);
    assert.equal(mem.chatMessages.some((m) => m.text === 'Final 2'), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('RC5 Trade Variants, Risk Cohort Isolation, Rare Rarity, Broadened Seller URL & Shared Query Pagination', async () => {
  const tradeTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-rc5-trade-'));
  try {
  const trade = new Poe2TradeClient(tradeTmp);

  // Rare query uses rarity: 'rare' (not 'nonunique')
  const rareQ = trade.buildTradeQuery({ parsedItem: { rarity: 'Rare', baseType: 'Heavy Belt' } });
  assert.equal(rareQ.query.filters.type_filters.filters.rarity.option, 'rare');

  // Cohort isolation: ordinary 5 ex + Runemastered 1,000 ex + Foil Runemastered 20k-22k ex -> compare only with a Runemastered instant buyout.
  trade.resolveCanonicalBaseType = async () => ({ matched: false, catalogLoaded: true, baseType: 'Runemastered Greaves' });
  trade._fetchJson = async (url) => {
    if (String(url).includes('/search/')) return { id: 'q_mix', total: 5, result: ['o1', 'r1', 'rw', 'f1', 'f2'] };
    return {
      result: [
        { id: 'o1', listing: { price: { amount: 5, currency: 'exalted' }, account: { name: 'a1' } }, item: { name: 'Trampletoe', baseType: 'Trimmed Greaves', frameType: 3 } },
        { id: 'r1', listing: { price: { amount: 1000, currency: 'exalted' }, account: { name: 'a2' }, fee: 25 }, item: { name: 'Trampletoe', baseType: 'Runemastered Greaves', frameType: 3 } },
        { id: 'rw', listing: { price: { amount: 250, currency: 'exalted' }, account: { name: 'a5' } }, item: { name: 'Trampletoe', baseType: 'Runemastered Greaves', frameType: 3 } },
        { id: 'f1', listing: { price: { amount: 20000, currency: 'exalted' }, account: { name: 'a3' } }, item: { name: 'Trampletoe', baseType: 'Runemastered Greaves', frameType: 3, foilVariation: 1 } },
        { id: 'f2', listing: { price: { amount: 22000, currency: 'exalted' }, account: { name: 'a4' } }, item: { name: 'Trampletoe', baseType: 'Runemastered Greaves', frameType: 3, foilVariation: 2 } },
      ],
    };
  };
  const rmRes = await trade.search({
    league: 'Conquerors of Wraeclast',
    parsedItem: { rarity: 'Unique', name: 'Trampletoe', baseType: 'Runemastered Greaves', itemClass: 'Boots' },
    options: { matchBaseType: false, onlineMode: 'available' },
  });
  assert.equal(rmRes.hasMixedVariants, true);
  assert.equal(rmRes.summary?.median, 1000);
  const rmRow = rmRes.listings.find((l) => l.id === 'r1');
   const whisper = rmRes.listings.find((l) => l.id === 'rw');
   assert.equal(rmRow.priceFixRisk, null);
   assert.equal(rmRow.goldFee, 25);
   assert.equal(whisper.priceFixRisk.anchorEx, 1000, 'Use only the same non-foil Runemastered Buyout sample');
   assert.equal(whisper.priceFixRisk.belowInstantBuyout, true);
  const zlib = require('zlib');
  const rmTok = rmRow.sellerTradeUrl.split('/').pop();
  const rmQuery = JSON.parse(zlib.gunzipSync(Buffer.from(rmTok.replace(/-/g, '+').replace(/_/g, '/'), 'base64')).toString('utf8'));
  assert.equal(rmQuery.type, undefined, 'Decoded broadened seller URL must not include uncatalogued base type');

  // Foil query with only ordinary listings -> summary null (never ordinary 5 ex!)
  trade.resolveCanonicalBaseType = async () => ({ matched: true, catalogLoaded: true, baseType: 'Trimmed Greaves' });
  trade._fetchJson = async (url) => {
    if (String(url).includes('/search/')) return { id: 'q_foil_miss', total: 1, result: ['o1'] };
    return {
      result: [{ id: 'o1', listing: { price: { amount: 5, currency: 'exalted' }, account: { name: 'a1' } }, item: { name: 'Trampletoe', baseType: 'Trimmed Greaves', frameType: 3 } }],
    };
  };
  const foilMiss = await trade.search({
    league: 'Conquerors of Wraeclast',
    parsedItem: { rarity: 'Unique', name: 'Trampletoe', baseType: 'Trimmed Greaves', isFoil: true, itemClass: 'Boots' },
  });
  assert.equal(foilMiss.summary, null);

  // Shared queryId pagination across two cards succeeds for BOTH cards
  trade._registerContinuation('sharedQ1', { allowedIds: ['12345678abcd'], league: 'Conquerors of Wraeclast' });
  trade._registerContinuation('sharedQ1', { allowedIds: ['12345678abcd'], league: 'Conquerors of Wraeclast' });
  trade._fetchJson = async () => ({
    result: [{ id: '12345678abcd', listing: { price: { amount: 2, currency: 'divine' }, account: { name: 's1' } }, item: { name: 'Test', typeLine: 'Belt', frameType: 2 } }],
  });
  const p1 = await trade.fetchMoreUpgradeListings({ queryId: 'sharedQ1', ids: ['12345678abcd'] });
  const p2 = await trade.fetchMoreUpgradeListings({ queryId: 'sharedQ1', ids: ['12345678abcd'] });
  assert.equal(p1.listings.length, 1);
  assert.equal(p2.listings.length, 1);
  } finally {
    fs.rmSync(tradeTmp, { recursive: true, force: true });
  }
});

test('RC5 Server Routes: inline Council Ollama readiness, fenced malformed JSON rejection, refused test fail, and BYOK Quick Goal Help CI guard', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-srv-rc5-'));
  let mockMode = 'council-ollama';
  const fetchImpl = async () => {
    if (mockMode === 'refused') {
      return { ok: true, json: async () => ({ content: [], stop_reason: 'refusal' }) };
    }
    if (mockMode === 'malformed-fence') {
      return { ok: true, json: async () => ({ choices: [{ message: { content: '```json\n{"answer": broken' }, finish_reason: 'stop' }] }) };
    }
    if (mockMode === 'goal-life') {
      return {
        ok: true,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                headline: 'Upgrade Life Boots',
                recommendations: [{ source: 'Upgrade Shopper · Option A', title: 'Buy Life Boots', detail: 'Stack +100 Maximum Life on boots', actionTab: 'shopper' }],
                coachPromptSuggestion: 'Should I get Life Boots?',
              }),
            },
            finish_reason: 'stop',
          }],
        }),
      };
    }
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ answer: 'Inline Ollama Council answered cleanly.' }) }, finish_reason: 'stop' }],
      }),
    };
  };
  const cfgPath = path.join(tmpDir, 'settings.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    aiMode: 'api',
    aiProvider: 'gemini',
    apiKeys: { gemini: '', openai: '', anthropic: '' },
    goalTriageMode: 'api',
    agentInboxDir: path.join(tmpDir, 'inbox'),
    agentAnswersDir: path.join(tmpDir, 'answers'),
    modelCouncil: {
      enabled: true,
      slotCount: 1,
      arbiterSlotIndex: 0,
      slots: [{ provider: 'gemini', model: 'gemini-3.5-flash-lite', effort: 'high' }],
    },
  }));
  const srv = createLocalHubServer({
    kbDir: path.join(__dirname, '..', 'kb'),
    dataDir: tmpDir,
    watchAnswers: false,
    fetchImpl,
  });
  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  const port = srv.server.address().port;
  const postJson = async (endpoint, body) => {
    const r = await fetch(`http://127.0.0.1:${port}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Connection: 'close' },
      body: JSON.stringify(body),
    });
    return { status: r.status, body: await r.json() };
  };
  try {
    // 1. Inline Ollama Council slot overrides unconfigured saved Gemini slot
    const chatRes = await postJson('/api/build/chat', {
      build: { characterName: 'TestExile', level: 80, className: 'Witch', stats: { life: 1, energyShield: 4000 }, equipped: { Boots: { slot: 'Boots', name: 'Test Boots' } } },
      question: 'Check my build',
      useCouncil: true,
      councilSlotCount: 1,
      councilArbiterSlotIndex: 0,
      councilSlots: [{ provider: 'ollama', model: 'llama3.2', effort: 'high' }],
    });
    assert.equal(chatRes.status, 200);
    assert.equal(chatRes.body.pendingQuestionId, undefined, 'Inline Ollama slot must execute live, not queue to Local Agent Inbox');
    assert.match(chatRes.body.answer, /Inline Ollama Council/);

    // 2. Connection test fails when provider refuses
    mockMode = 'refused';
    const testRes = await postJson('/api/providers/test', { provider: 'anthropic', apiKey: 'sk-ant', model: 'claude-sonnet-5-6' });
    assert.equal(testRes.status, 400);
    assert.equal(testRes.body.ok, false);

    // 3. Switch to ollama and verify malformed fenced JSON fails Build Coach instead of leaking raw JSON
    fs.writeFileSync(cfgPath, JSON.stringify({
      aiMode: 'api',
      aiProvider: 'ollama',
      goalTriageMode: 'api',
      aiModels: { ollama: 'llama3.2' },
      agentInboxDir: path.join(tmpDir, 'inbox'),
      agentAnswersDir: path.join(tmpDir, 'answers'),
    }));
    mockMode = 'malformed-fence';
    const badJson = await postJson('/api/build/chat', {
      build: { characterName: 'TestExile', level: 80, className: 'Witch', stats: { life: 2000 } },
      question: 'Help',
      useCouncil: false,
    });
    assert.equal(badJson.status, 500);

    // 4. BYOK Quick Goal Help cannot resurrect rejected CI Life Boots option across budget/bosses/dying + clean negative DPS & points
    mockMode = 'goal-life';
    for (const goal of ['budget', 'bosses', 'dying']) {
      const triage = await postJson('/api/build/goal-triage', {
        goal,
        mode: 'api',
        build: { characterName: 'CiExile', level: 85, className: 'Witch', stats: { life: 1, energyShield: 3500, fireRes: 75, coldRes: 75, lightningRes: 75 } },
        pobLab: { nextPassives: [{ name: 'Big Node', points: 7, dpsDeltaPct: -5, ehpDeltaPct: 12 }] },
        shopperPlan: {
          recommendedOption: 'A',
          shoppingOptions: {
            A: { title: 'Buy Life Boots', items: [{ slot: 'Boots', title: 'Life Boots', targetStats: ['+100 to maximum Life'] }] },
          },
        },
      });
      assert.equal(triage.status, 200);
      assert.equal(triage.body.recommendations.some((r) => /Life Boots/i.test(r.title)), false, `CI Quick Goal Help (${goal}) must never resurrect Life Boots`);
      if (goal === 'bosses') {
        const negPasRec = triage.body.recommendations.find((r) => /Big Node/.test(r.title));
        assert.equal(negPasRec, undefined, 'Negative-DPS passive must not be recommended under Boss Damage');
      } else if (goal === 'dying') {
        const pasRec = triage.body.recommendations.find((r) => /Big Node/.test(r.title));
        assert.ok(pasRec);
        assert.equal(pasRec.title.includes('+12% EHP'), true);
        assert.equal(pasRec.detail, '7 pt(s)');
      }
    }
  } finally {
    if (typeof srv.agentInbox?.stopWatching === 'function') srv.agentInbox.stopWatching();
    if (typeof srv.server.closeAllConnections === 'function') srv.server.closeAllConnections();
    await new Promise((r) => srv.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

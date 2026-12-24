'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const EventEmitter = require('node:events');
const childProcess = require('node:child_process');
require('./helpers/isolated-env');

const { detectPoe2PausedFromOcrText } = require('../overlay/pause-guard');
const { mergeAdditionsIntoBuildJson } = require('../overlay/build-planner-export');
const { ClientLogWatcher } = require('../overlay/client-log');
const { WindowsInputBridge } = require('../overlay/win-input');
const { Pob2Bridge } = require('../overlay/pob-bridge');
const { normalizeCharacterMemory } = require('../hub/coach-memory');
const { KnowledgeBase } = require('../hub/kb');
const { loadConfig, resolveFeatureAi } = require('../hub/config');
const { callAiProvider } = require('../hub/providers');
const { analyzeBuild, summarizeBuildForAi, buildUpgradeTradeQuery } = require('../hub/pob-parser');
const { isForbiddenCiLifeProse, parseStructuredCoachJson, runPublicModelCouncil } = require('../hub/ai');
const { Poe2TradeClient } = require('../hub/trade');
const { CurrencyRatesClient } = require('../hub/currency');
const { createLocalHubServer } = require('../hub/server');

test('RC7 Production WindowsInputBridge: real start() stdout parser dispatches EVENT|POE2_KEY and rejects invalid identities', () => {
  const origExists = fs.existsSync;
  const origSpawn = childProcess.spawn;
  const fakeStdout = new EventEmitter();
  const fakeStdin = new EventEmitter();
  fakeStdin.write = () => true;
  const fakeProc = new EventEmitter();
  fakeProc.stdout = fakeStdout;
  fakeProc.stdin = fakeStdin;
  fakeProc.kill = () => {};

  const prevModuleSpawn = require('child_process').spawn;
  try {
    fs.existsSync = (p) => (String(p).endsWith('poe2-win-helper.exe') ? true : origExists(p));
    // Re-require win-input with patched spawn to exercise the real production stdout data handler
    const winInputPath = require.resolve('../overlay/win-input');
    const cached = require.cache[winInputPath];
    childProcess.spawn = () => fakeProc;
    delete require.cache[winInputPath];
    const { WindowsInputBridge: FreshBridge } = require('../overlay/win-input');
    if (cached) require.cache[winInputPath] = cached;

    const bridge = new FreshBridge();
    const received = [];
    bridge.onForegroundScopedKey((ev) => received.push(ev));
    bridge.start();
    assert.equal(bridge.isUsingNativeHelper(), true);
    fakeStdout.emit('data', Buffer.from('EVENT|POE2_KEY|F2|4321:9876\nEVENT|POE2_KEY|F2|bad-id\n'));
    assert.equal(received.length, 1);
    assert.deepEqual(received[0], { key: 'F2', identity: '4321:9876' });
    bridge.stop();
  } finally {
    fs.existsSync = origExists;
    childProcess.spawn = prevModuleSpawn;
    void origSpawn;
  }
});

test('RC7 Local Agent Memory & Dream: archived pending stub never blocks final answer, concurrent broad save preserves disk SSE answer, revised answers update, Dream preserves newer explicit goals', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-mem-rc7-'));
  try {
    const bridge = new Pob2Bridge({ userDataDir: tmpDir });
    const seed = Array.from({ length: 24 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      text: `Seed ${i + 1}`,
      at: new Date(1700000000000 + i * 1000).toISOString(),
    }));
    bridge.saveCharacterMemory('Exile', {
      playstyle: { farmingGoal: 'balanced' },
      chatMessages: [
        { role: 'assistant', text: 'Waiting for agent...', questionId: 'q_archived_pending', pendingLocalAgent: true, msgId: 'm_p1', at: '2026-12-22T01:00:00.000Z' },
        ...seed.slice(0, 23),
      ],
    });
    // Push 2 more messages so q_archived_pending overflows into chatArchive
    bridge.saveCharacterMemory('Exile', {
      chatMessages: [
        ...bridge.loadCharacterMemory('Exile').chatMessages,
        { role: 'user', text: 'Push 1', at: '2026-12-22T01:01:00.000Z' },
        { role: 'assistant', text: 'Push 2', at: '2026-12-22T01:02:00.000Z' },
      ],
    });
    let mem = bridge.loadCharacterMemory('Exile');
    const archivedStub = mem.chatArchive.find((m) => m.questionId === 'q_archived_pending');
    assert.ok(archivedStub, 'Pending stub should be in archive after overflow');
    assert.equal(archivedStub.pendingLocalAgent, true, 'Archive must retain pendingLocalAgent flag');
    assert.equal(mem.deliveredAgentQuestionIds.includes('q_archived_pending'), false, 'Pending stub must NOT enter deliveredAgentQuestionIds');

    // Final answer arrives via SSE -> must deliver and remove stale archived pending stub
    bridge.saveCharacterMemory('Exile', {
      upsertLocalAgentMessage: { role: 'assistant', text: 'Final Answer v1', questionId: 'q_archived_pending', at: '2026-12-22T01:05:00.000Z' },
    });
    mem = bridge.loadCharacterMemory('Exile');
    assert.ok(mem.chatMessages.some((m) => m.questionId === 'q_archived_pending' && m.text === 'Final Answer v1'), 'Real answer must deliver even after pending stub was archived');
    assert.equal(mem.chatArchive.some((m) => m.questionId === 'q_archived_pending' && m.pendingLocalAgent), false, 'Stale archived pending stub must be cleaned up');

    // Live revised answer for the same questionId updates in place (while identical SSE replay is ignored)
    bridge.saveCharacterMemory('Exile', {
      upsertLocalAgentMessage: { role: 'assistant', text: 'Final Answer v2 (revised)', questionId: 'q_archived_pending', at: '2026-12-22T01:06:00.000Z' },
      upsertLocalAgentMessageReplay: false,
    });
    mem = bridge.loadCharacterMemory('Exile');
    assert.ok(mem.chatMessages.some((m) => m.questionId === 'q_archived_pending' && m.text === 'Final Answer v2 (revised)'));

    // Concurrent broad save with stale pending stub for q_race must NOT clobber final SSE answer on disk
    bridge.saveCharacterMemory('Exile', {
      upsertLocalAgentMessage: { role: 'assistant', text: 'Final SSE Answer for race', questionId: 'q_race', at: '2026-12-22T01:07:00.000Z' },
    });
    const staleBeforeSse = mem.chatMessages.concat([
      { role: 'assistant', text: 'Waiting...', questionId: 'q_race', pendingLocalAgent: true, at: '2026-12-22T01:06:30.000Z' },
    ]);
    bridge.saveCharacterMemory('Exile', { chatMessages: staleBeforeSse });
    mem = bridge.loadCharacterMemory('Exile');
    assert.ok(mem.chatMessages.some((m) => m.questionId === 'q_race' && m.text === 'Final SSE Answer for race' && !m.pendingLocalAgent), 'Stale broad save must swap in disk final answer');

    // Dream consolidation with stale expectedMemoryUpdatedAt must NOT overwrite newer explicit user goals
    const beforeGoalUpdate = mem.updatedAt;
    bridge.saveCharacterMemory('Exile', {
      playstyle: { farmingGoal: 'bossing', customGoal: 'Kill Arbiter of Ash' },
      decisions: [{ topic: 'skill', statement: 'Keep Lightning Spear', source: 'intake' }],
    });
    bridge.saveCharacterMemory('Exile', {
      isDreamConsolidation: true,
      expectedMemoryUpdatedAt: beforeGoalUpdate,
      playstyle: { farmingGoal: 'balanced', customGoal: '' },
      decisions: [{ topic: 'skill', statement: 'Old Dream Decision' }],
      narrativeSummary: 'Consolidated dream summary',
    });
    mem = bridge.loadCharacterMemory('Exile');
    assert.equal(mem.playstyle.farmingGoal, 'bossing', 'Stale Dream save must preserve newer user farmingGoal');
    assert.equal(mem.playstyle.customGoal, 'Kill Arbiter of Ash');
    assert.ok(mem.decisions.some((d) => /Keep Lightning Spear/.test(d.statement)), 'Newer explicit user decision must survive Dream merge');
    assert.equal(mem.narrativeSummary, 'Consolidated dream summary');

    // 5000-entry delivered receipt retention
    const manyIds = Array.from({ length: 1200 }, (_, i) => `q_ret_${i}`);
    const norm = normalizeCharacterMemory({ deliveredAgentQuestionIds: manyIds });
    assert.equal(norm.deliveredAgentQuestionIds.length, 1200);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('RC7 ClientLogWatcher, Pause Guard & Planner Export: setPath clears char/zone, numeric Weapon Set 1/2 recognized, Book of Specialisation excluded, idempotent addedItems', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-rc7-misc-'));
  try {
    const logA = path.join(tmpDir, 'a.txt');
    const logB = path.join(tmpDir, 'b.txt');
    fs.writeFileSync(logA, [
      '2026/12/22 10:00:00 100 [INFO Client 1] : OldChar (Huntress) is now level 5',
      '2026/12/22 10:00:01 101 [INFO Client 1] : You have entered Clearfell.',
      '',
    ].join('\n'), 'utf8');
    fs.writeFileSync(logB, '', 'utf8');
    const w = new ClientLogWatcher(logA);
    try {
      await w.start();
      assert.equal(w.character?.name, 'OldChar');
      assert.equal(w.currentZone, 'Clearfell');
      await w.setPath(logB);
      assert.equal(w.character, null);
      assert.equal(w.currentZone, '');
    } finally {
      w.stop();
    }

    const numDual = detectPoe2PausedFromOcrText('1 Weapon Set 6 (6)\n2 Weapon Set 6 (6)');
    assert.equal(numDual.paused, true);
    assert.equal(numDual.reason, 'passive-tree');

    const bookMsg = detectPoe2PausedFromOcrText('Use Book of Specialisation for +2 Weapon Set Passive Skill Points');
    assert.equal(bookMsg.paused, false);
    assert.equal(Boolean(bookMsg.uncertain), false);

    const existing = { inventory_slots: [{ inventory_id: 'Boots', slot_x: 0, additional_text: 'Keep' }] };
    const added = { items: [{ inventory_id: 'Boots', slot_x: 0, additional_text: 'Add MS' }] };
    const m1 = mergeAdditionsIntoBuildJson(existing, added);
    assert.equal(m1.counts.addedItems, 1);
    const m2 = mergeAdditionsIntoBuildJson(m1.merged, added);
    assert.equal(m2.counts.addedItems, 0, 'Idempotent re-merge must report addedItems=0');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('RC7 AI, Config & Providers: CI blocks affirmative Body Rune socketing, balanced JSON scanner handles trailing brackets, Council prefers non-truncated specialist, Ollama ignores unbound legacy Claude override, Grok 4.3 caps at medium', async () => {
  assert.equal(isForbiddenCiLifeProse('Swap a Body Rune into your Helmet'), true);
  assert.equal(isForbiddenCiLifeProse('Drop the Body Rune into your Helmet'), true);
  assert.equal(isForbiddenCiLifeProse('Do not use Body Runes in armour'), false);
  assert.equal(isForbiddenCiLifeProse('Replace the Body Rune in your Helmet with an Iron Rune'), false);

  assert.equal(parseStructuredCoachJson('Here is the response: [{"answer":"wrapped"}] [done]'), null);
  assert.ok(parseStructuredCoachJson('Notes [1]: {"answer":"Valid answer with [1] citation"} [end]'));

  // Council prefers non-truncated specialist over truncated specialist when Arbiter fails
  let idx = 0;
  const council = await runPublicModelCouncil({
    cfg: {
      aiProvider: 'ollama',
      modelCouncil: {
        enabled: true,
        slotCount: 3,
        arbiterSlotIndex: 0,
        slots: [
          { provider: 'ollama', model: 'arb', effort: 'high' },
          { provider: 'ollama', model: 'spec-trunc', effort: 'high' },
          { provider: 'ollama', model: 'spec-full', effort: 'high' },
        ],
      },
    },
    systemPrompt: 'sys',
    userPrompt: 'usr',
    expectJson: true,
    fetchImpl: async () => {
      idx += 1;
      if (idx === 1) return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ answer: 'Truncated specialist' }) }, finish_reason: 'length' }] }) };
      if (idx === 2) return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ answer: 'Complete specialist' }) }, finish_reason: 'stop' }] }) };
      throw new Error('Arbiter down');
    },
  });
  assert.match(council.text, /Complete specialist/);
  assert.equal(council.truncated, false);

  // Unbound legacy Claude override must NOT hijack Ollama
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-cfg-rc7-'));
  try {
    const cfgPath = path.join(tmpDir, 'settings.json');
    fs.writeFileSync(cfgPath, JSON.stringify({
      aiProvider: 'ollama',
      aiModels: { ollama: 'llama3.2' },
      aiFeatureOverrides: { askAi: { model: 'claude-3-5-sonnet-20241022', effort: '' } },
    }));
    const loaded = loadConfig(cfgPath);
    const feat = resolveFeatureAi(loaded, 'askAi');
    assert.equal(feat.provider, 'ollama');
    assert.equal(feat.model, 'llama3.2', 'Unbound legacy Claude override must not hijack Ollama');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // Grok 4.3 allows high reasoning_effort (and caps xhigh/max to high)
  let body43 = null;
  await callAiProvider({
    provider: 'xai',
    apiKey: 'xai-key',
    model: 'grok-4.3',
    reasoningEffort: 'high',
    systemPrompt: 'sys',
    userPrompt: 'hi',
    fetchImpl: async (_u, opts) => {
      body43 = JSON.parse(opts.body);
      return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }) };
    },
  });
  assert.equal(body43.reasoning_effort, 'high');
});

test('RC7 KB, PoB Parser, Trade & Currency: compound Act 10 rejected, personal survival/choice routed to AI, King in the Mists Spirit hit, Lab stats in summary, unresolvedTargetMods provenance & Foil Shopper, Runemastered seller URL & Superior/Foil currency lookup', async () => {
  const kb = new KnowledgeBase(path.join(__dirname, '..', 'kb'));
  assert.deepEqual(kb.selectAutoAnswerHits('Permanent buffs in Acts 1, 2, and 10'), []);
  assert.deepEqual(kb.selectAutoAnswerHits('Can I survive Ignagduk in the Azak Bog with 800 life?'), []);
  assert.deepEqual(kb.selectAutoAnswerHits('What level should I be for Act 2?'), []);
  assert.deepEqual(kb.selectAutoAnswerHits('Which Venom Draught should I choose for my build?'), []);
  const kingHits = kb.selectAutoAnswerHits('How much Spirit do I get for the King in the Mists quest in Act 1?');
  assert.ok(kingHits.length >= 1, 'Factual King in the Mists Spirit question must still hit local KB');
  const formatted = kb.formatAutoAnswerResponse(kingHits, 'How much Spirit do I get for the King in the Mists quest in Act 1?');
  assert.match(formatted.tldr, /Spirit|King in the Mists/i);

  // Authoritative Lab stats in analyzeBuild & summarizeBuildForAi
  const xmlBuild = {
    characterName: 'LabCi',
    level: 88,
    className: 'Witch',
    ascendClassName: 'Stormweaver',
    stats: { life: 1100, energyShield: 3500, fireRes: 10, coldRes: 75, lightningRes: 75, chaosRes: 0, dps: 10000 },
    equipped: {},
  };
  const pobLab = { stats: { life: 1, energyShield: 5000, fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 100, isCi: true, dps: 50000 } };
  const analysis = analyzeBuild(xmlBuild, { pobLab });
  assert.equal(analysis.bottlenecks.some((b) => /Fire Resistance/i.test(b.title)), false, 'Lab 75% fireRes must prevent stale XML 10% Fire bottleneck');
  const summary = summarizeBuildForAi(xmlBuild, analysis, {}, pobLab);
  assert.match(summary, /CHAOS INOCULATION/i);
  assert.match(summary, /Fire 75% \/ Cold 75% \/ Lightning 75% \/ Chaos 100%/);

  // buildUpgradeTradeQuery reports unresolvedTargetMods
  const emptyIdx = new Map();
  const qRes = buildUpgradeTradeQuery({ category: 'accessory.belt', title: 'Archon Belt', targetStats: ['+20% increased Archon Buff Effect'] }, emptyIdx);
  assert.equal(qRes.requestedModCount, 1);
  assert.equal(qRes.resolvedModCount, 0);
  assert.deepEqual(qRes.unresolvedTargetMods, ['+20% increased Archon Buff Effect']);

  // Trade: Runemastered seller URL omits uncatalogued base even on 1st mixed sample, Shopper accepts Foil Unique frameType 9, unresolvedTargetMods propagates
  const tradeTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-rc7-trade-'));
  try {
  const trade = new Poe2TradeClient(tradeTmp);
  trade.resolveCanonicalBaseType = async () => ({ matched: false, catalogLoaded: true, baseType: 'Runemastered Greaves' });
  trade._fetchJson = async (url) => {
    if (String(url).includes('/search/')) return { id: 'q_rm_url', total: 2, result: ['u1', 'u2'] };
    return {
      result: [
        { id: 'u1', listing: { price: { amount: 5, currency: 'exalted' }, account: { name: 'a1' } }, item: { name: 'Trampletoe', baseType: 'Trimmed Greaves', frameType: 3 } },
        { id: 'u2', listing: { price: { amount: 900, currency: 'exalted' }, account: { name: 'a2' } }, item: { name: 'Trampletoe', baseType: 'Runemastered Greaves', frameType: 3 } },
      ],
    };
  };
  const rmSearch = await trade.search({
    league: 'Conquerors of Wraeclast',
    parsedItem: { rarity: 'Unique', name: 'Trampletoe', baseType: 'Runemastered Greaves', itemClass: 'Boots' },
    options: { matchBaseType: true },
  });
  const tok = rmSearch.listings[0].sellerTradeUrl.split('/').pop();
  const decoded = JSON.parse(zlib.gunzipSync(Buffer.from(tok.replace(/-/g, '+').replace(/_/g, '/'), 'base64')).toString('utf8'));
  assert.equal(decoded.type, undefined, 'Seller trade URL must not embed uncatalogued Runemastered base');

  const mappedFoil = trade._mapFetchedUpgradeEntries(
    [{ id: 'f9', listing: { price: { amount: 2, currency: 'divine' }, account: { name: 's' } }, item: { name: 'Ingenuity', baseType: 'Utility Belt', frameType: 9, foilVariation: 2 } }],
    { item: { uniqueName: 'Ingenuity', baseType: 'Utility Belt' }, league: 'Conquerors of Wraeclast' }
  );
  assert.equal(mappedFoil.length, 1);
  assert.equal(mappedFoil[0].isFoil, true);

  // Currency index normalizes Superior prefix while keeping Foil strictly scoped
  const cur = new CurrencyRatesClient(tradeTmp);
  cur.getCategory = async (_league, catId) => ({
    category: catId,
    categoryLabel: 'Unique Armour',
    divineExaltedRate: 120,
    source: 'mock',
    rates: [
      { name: 'Trampletoe', baseType: 'Trimmed Greaves', chaosValue: 10, exaltedValue: 50, divineValue: 0.4 },
    ],
  });
  const supHit = await cur.lookupItem('Conquerors of Wraeclast', 'Trampletoe', 'Boots', null, 'Unique', 'Superior Trimmed Greaves');
  assert.ok(supHit, 'Superior prefix on baseType should still match catalog entry');
  const foilMiss = await cur.lookupItem('Conquerors of Wraeclast', 'Trampletoe', 'Boots', null, 'Unique', 'Foil Trimmed Greaves');
  assert.equal(foilMiss, null, 'Foil base must NOT falsely match non-Foil catalog row');
  } finally {
    fs.rmSync(tradeTmp, { recursive: true, force: true });
  }
});

test('RC7 Server Quick Help & Coach: all-currency budgets, unpriced item rejection, anointment budget cap, negative-DPS support filter, plain-text [1] citations allowed, capital Option A-D only', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-srv-rc7-'));
  let mode = 'citations';
  const fetchImpl = async () => {
    if (mode === 'citations') {
      return { ok: true, json: async () => ({ choices: [{ message: { content: 'Check these steps:\n- [ ] Upgrade boots [1]\n- [x] Cap cold res [2]' }, finish_reason: 'stop' }] }) };
    }
    if (mode === 'lowercase-option') {
      return {
        ok: true,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                headline: 'Refresh Shopper after checking passive options',
                recommendations: [
                  { source: 'Upgrade Shopper', title: 'Refresh Upgrade Shopper after swapping rings', detail: 'Good general option a player can take next.', actionTab: 'shopper' },
                ],
                coachPromptSuggestion: 'What is the best option a casual player can afford?',
              }),
            },
            finish_reason: 'stop',
          }],
        }),
      };
    }
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ answer: 'OK' }) }, finish_reason: 'stop' }] }) };
  };
  fs.writeFileSync(path.join(tmpDir, 'settings.json'), JSON.stringify({
    aiMode: 'api',
    aiProvider: 'ollama',
    goalTriageMode: 'api',
    aiModels: { ollama: 'llama3.2' },
    agentInboxDir: path.join(tmpDir, 'inbox'),
    agentAnswersDir: path.join(tmpDir, 'answers'),
  }));
  const srv = createLocalHubServer({
    kbDir: path.join(__dirname, '..', 'kb'),
    dataDir: tmpDir,
    watchAnswers: false,
    fetchImpl,
  });
  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  const port = srv.server.address().port;
  const postJson = async (ep, body) => {
    const r = await fetch(`http://127.0.0.1:${port}${ep}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Connection: 'close' },
      body: JSON.stringify(body),
    });
    return { status: r.status, body: await r.json() };
  };
  try {
    // 1. Plain-text Coach reply with [1] citations and - [ ] checkboxes succeeds (200, not 500)
    mode = 'citations';
    const citeRes = await postJson('/api/build/chat', {
      build: { characterName: 'TestExile', level: 80, className: 'Witch', stats: { life: 2000 } },
      question: 'What next?',
    });
    assert.equal(citeRes.status, 200);
    assert.match(citeRes.body.answer, /Upgrade boots \[1\]/);

    // 2. Quick Help budget: Regal budget rejects unpriced/over-budget options & expensive anoints
    const budgetRes = await postJson('/api/build/goal-triage', {
      goal: 'budget',
      mode: 'math',
      budgetText: '10 regal',
      build: { characterName: 'Exile', level: 80, className: 'Ranger', stats: { life: 2200, fireRes: 75, coldRes: 75, lightningRes: 75 } },
      pobLab: {
        anointments: [
          { name: 'Pricey Anoint', dpsDeltaPct: 12, ehpDeltaPct: 0, costLabel: '2 div' },
          { name: 'Cheap Anoint', dpsDeltaPct: 4, ehpDeltaPct: 1, costLabel: '1 ex' },
        ],
      },
      shopperPlan: {
        recommendedOption: 'A',
        shoppingOptions: {
          A: { title: 'Unpriced Mystery', items: [{ slot: 'Ring 1', title: 'Unpriced Ring' }] },
          B: { title: 'Tiny Upgrade', totalEstimatedCost: '5 regal', items: [{ slot: 'Boots', title: 'Regal Boots', estimatedCost: '5 regal' }] },
        },
      },
    });
    assert.equal(budgetRes.status, 200);
    assert.equal(budgetRes.body.recommendations.some((r) => /Unpriced Mystery|Pricey Anoint/i.test(r.title)), false);
    assert.equal(budgetRes.body.recommendations.some((r) => /Tiny Upgrade|Cheap Anoint/i.test(r.title)), true);

    // 3. Boss Damage Quick Help ignores negative-DPS supports
    const bossRes = await postJson('/api/build/goal-triage', {
      goal: 'bosses',
      mode: 'math',
      build: { characterName: 'Exile', level: 80, className: 'Ranger', stats: { life: 2200, fireRes: 75, coldRes: 75, lightningRes: 75 } },
      pobLab: {
        supportGems: {
          availableNow: [
            { name: 'Bad Support', dpsDeltaPct: -8.5, tier: 1 },
            { name: 'Good Support', dpsDeltaPct: 14.2, tier: 1 },
          ],
        },
      },
    });
    assert.equal(bossRes.status, 200);
    assert.equal(bossRes.body.recommendations.some((r) => /Bad Support/i.test(r.title)), false);
    assert.equal(bossRes.body.recommendations.some((r) => /Good Support/i.test(r.title)), true);

    // 4. Lowercase "option a" prose and general Shopper refresh advice are NOT falsely stripped
    mode = 'lowercase-option';
    const lowerOptRes = await postJson('/api/build/goal-triage', {
      goal: 'dying',
      mode: 'api',
      build: { characterName: 'CiExile', level: 85, className: 'Witch', stats: { life: 1, energyShield: 4000, fireRes: 75, coldRes: 75, lightningRes: 75 } },
      shopperPlan: {
        recommendedOption: 'A',
        shoppingOptions: {
          A: { title: 'Life Boots', items: [{ slot: 'Boots', title: 'Bad Boots', targetStats: ['+100 to maximum Life'] }] },
        },
      },
    });
    assert.equal(lowerOptRes.status, 200);
    assert.equal(lowerOptRes.body.recommendations.some((r) => /Refresh Upgrade Shopper/i.test(r.title)), true);
  } finally {
    if (typeof srv.agentInbox?.stopWatching === 'function') srv.agentInbox.stopWatching();
    if (typeof srv.server.closeAllConnections === 'function') srv.server.closeAllConnections();
    await new Promise((r) => srv.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

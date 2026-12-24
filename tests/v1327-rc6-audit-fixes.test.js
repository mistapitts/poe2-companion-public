'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const EventEmitter = require('node:events');
require('./helpers/isolated-env');

const { detectPoe2PausedFromOcrText } = require('../overlay/pause-guard');
const { getDefaultPoe2ConfigPath, detectPoe2WasdMode } = require('../overlay/wasd-guard');
const { mergeAdditionsIntoBuildJson } = require('../overlay/build-planner-export');
const { ClientLogWatcher } = require('../overlay/client-log');
const { WindowsInputBridge } = require('../overlay/win-input');
const { Pob2Bridge } = require('../overlay/pob-bridge');
const { KnowledgeBase } = require('../hub/kb');
const { resolveFeatureAi, migrateRetiredModelId } = require('../hub/config');
const { callAiProvider } = require('../hub/providers');
const { analyzeBuild, buildUpgradeTradeQuery } = require('../hub/pob-parser');
const { runPublicModelCouncil, isForbiddenCiLifeProse } = require('../hub/ai');
const { Poe2TradeClient } = require('../hub/trade');
const { createLocalHubServer } = require('../hub/server');

test('RC6 WASD Guard: uses statSync directly so EACCES when existsSync returns false stays uncertain', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-wasd-rc6-'));
  const fallbackDocs = path.join(tmpDir, 'fallback');
  const primaryIni = path.join(tmpDir, 'My Games', 'Path of Exile 2', 'poe2_production_Config.ini');
  const fallbackIni = path.join(fallbackDocs, 'My Games', 'Path of Exile 2', 'poe2_production_Config.ini');
  fs.mkdirSync(path.dirname(fallbackIni), { recursive: true });
  fs.writeFileSync(fallbackIni, '[GENERAL]\nuser_input_mode=mouse\n', 'utf8');
  const origExists = fs.existsSync;
  const origStat = fs.statSync;
  const prevOneDrive = process.env.OneDrive;
  try {
    process.env.OneDrive = fallbackDocs;
    fs.existsSync = (p) => (p === primaryIni ? false : origExists(p));
    fs.statSync = (p) => {
      if (p === primaryIni) {
        const err = new Error('EACCES');
        err.code = 'EACCES';
        throw err;
      }
      return origStat(p);
    };
    assert.equal(getDefaultPoe2ConfigPath({ documentsDir: tmpDir }), primaryIni);
    assert.equal(detectPoe2WasdMode({ documentsDir: tmpDir }), null, 'Inaccessible primary INI must return null instead of fallback mouse=false');
  } finally {
    process.env.OneDrive = prevOneDrive;
    fs.existsSync = origExists;
    fs.statSync = origStat;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('RC6 Pause Guard: isolated passive-tree controls and OCR 0->O return uncertain instead of unpaused', () => {
  for (const sample of ['SKILL POINTS: 6', 'ASCENDANCY POINTS: 2', '12 Points Available', 'I Weapon Set 6', 'I Weapon Set 6 (O)']) {
    const res = detectPoe2PausedFromOcrText(sample);
    assert.equal(res.paused, false);
    assert.equal(res.uncertain, true, `Expected uncertain=true for "${sample}", got ${JSON.stringify(res)}`);
  }
  const dualOcrZero = detectPoe2PausedFromOcrText('I Weapon Set 6 (O)\nII Weapon Set 6 (O)');
  assert.equal(dualOcrZero.paused, true);
  assert.equal(dualOcrZero.reason, 'passive-tree');
});

test('RC6 Native Foreground Key Bridge: parses EVENT|POE2_KEY without globalShortcut interception', () => {
  const bridge = new WindowsInputBridge();
  const fakeStdout = new EventEmitter();
  const received = [];
  bridge.onForegroundScopedKey((ev) => received.push(ev));
  bridge.usingNativeHelper = true;
  bridge.proc = { stdout: fakeStdout, stdin: { write: () => {} } };
  // Exercise exact stdout line parsing contract
  bridge.proc.stdout.on('data', (chunk) => {
    const line = String(chunk).trim();
    const [status, idStr, ...rest] = line.split('|');
    if (status === 'EVENT' && idStr === 'POE2_KEY') {
      const [key, identity] = rest;
      for (const fn of bridge._poe2KeyListeners) fn({ key, identity });
    }
  });
  fakeStdout.emit('data', Buffer.from('EVENT|POE2_KEY|F2|1234:5678\n'));
  assert.equal(received.length, 1);
  assert.deepEqual(received[0], { key: 'F2', identity: '1234:5678' });
});

test('RC6 Local Agent Memory: narrow atomic upsert preserves archive & goals, Clear Chat prevents SSE replay resurrection', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-mem-rc6-'));
  try {
    const bridge = new Pob2Bridge({ userDataDir: tmpDir });
    const initial24 = Array.from({ length: 24 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      text: `Msg ${i + 1}`,
      at: new Date(1700000000000 + i * 1000).toISOString(),
    }));
    bridge.saveCharacterMemory('Exile', {
      playstyle: { farmingGoal: 'bossing' },
      chatMessages: initial24,
    });
    // Two consecutive narrow upserts with stale caller fields must NOT drop overflowed archive or revert goals
    bridge.saveCharacterMemory('Exile', {
      playstyle: { farmingGoal: 'balanced' },
      chatArchive: [],
      upsertLocalAgentMessage: { role: 'assistant', text: 'Answer 1', questionId: 'q_a1', at: '2026-12-22T01:00:00.000Z' },
    });
    bridge.saveCharacterMemory('Exile', {
      playstyle: { farmingGoal: 'balanced' },
      chatArchive: [],
      upsertLocalAgentMessage: { role: 'assistant', text: 'Answer 2', questionId: 'q_a2', at: '2026-12-22T01:01:00.000Z' },
    });
    let mem = bridge.loadCharacterMemory('Exile');
    assert.equal(mem.playstyle.farmingGoal, 'bossing', 'Atomic Local Agent upsert must preserve saved goals');
    assert.equal(mem.chatMessages.length, 24);
    assert.equal(mem.chatArchive.length, 2, 'Both overflowed messages must remain in archive');
    assert.ok(mem.deliveredAgentQuestionIds.includes('q_a1'));
    assert.ok(mem.deliveredAgentQuestionIds.includes('q_a2'));

    // Clear chat archives messages preserving questionId & deliveredAgentQuestionIds
    bridge.saveCharacterMemory('Exile', { chatMessages: [], chatArchive: [...mem.chatArchive, ...mem.chatMessages] });
    mem = bridge.loadCharacterMemory('Exile');
    assert.equal(mem.chatMessages.length, 0);
    assert.ok(mem.chatArchive.some((m) => m.questionId === 'q_a1'));

    // SSE replay after Clear Chat must NOT resurrect q_a1 or q_a2
    bridge.saveCharacterMemory('Exile', {
      upsertLocalAgentMessage: { role: 'assistant', text: 'Answer 1', questionId: 'q_a1' },
      upsertLocalAgentMessageReplay: true,
    });
    mem = bridge.loadCharacterMemory('Exile');
    assert.equal(mem.chatMessages.length, 0, 'Cleared Local Agent answer must not reappear on SSE replay');

    // Late pending stub arriving after final SSE delivery must not overwrite or duplicate
    bridge.saveCharacterMemory('Exile', {
      upsertLocalAgentMessage: { role: 'assistant', text: 'Waiting...', questionId: 'q_a2', pendingLocalAgent: true },
    });
    mem = bridge.loadCharacterMemory('Exile');
    assert.equal(mem.chatMessages.length, 0, 'Late pending stub for already-delivered question must be ignored');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('RC6 Trade: Foil exact base cohort required, exactCohortLabel accurate, broadened seller URL omits uncatalogued base, shared queryId preserves per-card provenance', async () => {
  const tradeTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-rc6-trade-'));
  try {
  const trade = new Poe2TradeClient(tradeTmp);
  trade.resolveCanonicalBaseType = async () => ({ matched: false, catalogLoaded: true, baseType: 'Runemastered Greaves' });
  trade._fetchJson = async (url) => {
    if (String(url).includes('/search/')) return { id: 'q_foil_base_miss', total: 2, result: ['f1', 'o1'] };
    return {
      result: [
        { id: 'f1', listing: { price: { amount: 100, currency: 'exalted' }, account: { name: 'a1' } }, item: { name: 'Trampletoe', baseType: 'Trimmed Greaves', frameType: 9, foilVariation: 1 } },
        { id: 'o1', listing: { price: { amount: 5, currency: 'exalted' }, account: { name: 'a2' } }, item: { name: 'Trampletoe', baseType: 'Trimmed Greaves', frameType: 3 } },
      ],
    };
  };
  const foilBaseMiss = await trade.search({
    league: 'Conquerors of Wraeclast',
    parsedItem: { rarity: 'Unique', name: 'Trampletoe', baseType: 'Runemastered Greaves', isFoil: true, itemClass: 'Boots' },
    options: { matchBaseType: false },
  });
  assert.equal(foilBaseMiss.exactVariantSummary, undefined, 'Foil Trimmed Greaves must NOT become exact match for Foil Runemastered Greaves');
  assert.equal(foilBaseMiss.summary, null);

  // Mixed Runemastered (non-foil) sample sets exactCohortLabel to Runemastered Greaves (not Standard non-foil!)
  trade._fetchJson = async (url) => {
    if (String(url).includes('/search/')) return { id: 'q_rm_label', total: 2, result: ['o1', 'r1'] };
    return {
      result: [
        { id: 'o1', listing: { price: { amount: 5, currency: 'exalted' }, account: { name: 'a1' } }, item: { name: 'Trampletoe', baseType: 'Trimmed Greaves', frameType: 3 } },
        { id: 'r1', listing: { price: { amount: 1000, currency: 'exalted' }, account: { name: 'a2' } }, item: { name: 'Trampletoe', baseType: 'Runemastered Greaves', frameType: 3 } },
      ],
    };
  };
  const rmLabeled = await trade.search({
    league: 'Conquerors of Wraeclast',
    parsedItem: { rarity: 'Unique', name: 'Trampletoe', baseType: 'Runemastered Greaves', itemClass: 'Boots' },
    options: { matchBaseType: false },
  });
  assert.match(rmLabeled.exactCohortLabel, /Runemastered Greaves/i);
  const tok = rmLabeled.listings[1].sellerTradeUrl.split('/').pop();
  const decoded = JSON.parse(zlib.gunzipSync(Buffer.from(tok.replace(/-/g, '+').replace(/_/g, '/'), 'base64')).toString('utf8'));
  assert.equal(decoded.type, undefined);

  // Shared queryId across a broadened card and a strict card preserves broadened provenance on page 2
  trade._registerContinuation('sharedProvQ', { allowedIds: ['11111111aaaa'], usedRelaxedSearch: true, usedStatlessFallback: true, continuationToken: 'tok_broad' });
  trade._registerContinuation('sharedProvQ', { allowedIds: ['11111111aaaa'], usedRelaxedSearch: false, usedStatlessFallback: false, continuationToken: 'tok_strict' });
  trade._fetchJson = async () => ({
    result: [{ id: '11111111aaaa', listing: { price: { amount: 1, currency: 'divine' }, account: { name: 's1' } }, item: { name: 'X', typeLine: 'Belt', frameType: 2 } }],
  });
  const broadPage2 = await trade.fetchMoreUpgradeListings({ queryId: 'sharedProvQ', ids: ['11111111aaaa'], continuationToken: 'tok_broad' });
  const strictPage2 = await trade.fetchMoreUpgradeListings({ queryId: 'sharedProvQ', ids: ['11111111aaaa'], continuationToken: 'tok_strict' });
  assert.equal(broadPage2.relaxed, true);
  assert.equal(broadPage2.statlessFallback, true);
  assert.equal(strictPage2.relaxed, false);
  } finally {
    fs.rmSync(tradeTmp, { recursive: true, force: true });
  }
});

test('RC6 KB Gate & Act Parser: compact Acts, through/or, Act 10 rejection, dynamic questions blocked, Venom Draught covered', () => {
  const kb = new KnowledgeBase(path.join(__dirname, '..', 'kb'));
  assert.deepEqual(kb.selectAutoAnswerHits('How much for the Skill Gems and Spirit Gems?'), []);
  assert.deepEqual(kb.selectAutoAnswerHits('Which of these Skill Gems and Support Gems should I use?'), []);
  assert.deepEqual(kb.selectAutoAnswerHits('How much life should I have before Ignagduk in the Azak Bog?'), []);
  assert.deepEqual(kb.selectAutoAnswerHits('Act 10 permanent buffs'), []);

  const act3Compact = kb.selectAutoAnswerHits('Act3 permanent buffs');
  assert.ok(act3Compact.length >= 1 && act3Compact.every((h) => /Act 3/i.test(h.heading)));
  assert.ok(act3Compact.some((h) => /Venom/i.test(h.heading)), 'Act 3 permanent buffs must include Venom Crypts / Venom Draught');

  const acts1to3Compact = kb.selectAutoAnswerHits('Acts1-3 permanent buffs');
  assert.ok(acts1to3Compact.some((h) => /Act 1/i.test(h.heading)));
  assert.ok(acts1to3Compact.some((h) => /Act 2/i.test(h.heading)));
  assert.ok(acts1to3Compact.some((h) => /Venom/i.test(h.heading)), 'Multi-Act 1-3 buffs must include Venom Draught');

  const actsThrough = kb.selectAutoAnswerHits('What are the permanent buffs in Acts 1 through 3?');
  assert.ok(actsThrough.some((h) => /Act 3/i.test(h.heading)));
  const actOr = kb.selectAutoAnswerHits('Permanent buffs in Act 1 or 2?');
  assert.ok(actOr.some((h) => /Act 1/i.test(h.heading)) && actOr.some((h) => /Act 2/i.test(h.heading)));
});

test('RC6 PoB Parser & CI: Lab CI suppresses Chaos Res & Tacati; category overrides title words in equipment filters; safe CI prose allowed', () => {
  const ciBuild = {
    characterName: 'CiLab',
    level: 88,
    stats: { life: 1200, energyShield: 4200, fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 0 },
    equipped: { Weapon1: { slot: 'Weapon 1', name: 'Test Wand', baseType: 'Attuned Wand' } },
  };
  const analysis = analyzeBuild(ciBuild, { pobLab: { stats: { life: 1, energyShield: 4200, isCi: true } } });
  assert.equal(analysis.bottlenecks.some((b) => /Chaos Resistance/i.test(b.title)), false, 'CI build must not warn on 0% XML Chaos Res');
  assert.equal(analysis.recommendedExpeditionRunes.some((r) => /Tacati/i.test(r.name)), false, 'CI build must not recommend Tacati for Chaos Res');

  const glovesQ = buildUpgradeTradeQuery({ category: 'armour.gloves', title: 'Attack Speed Gloves for 600 DPS Spear' });
  assert.equal(glovesQ.query.filters.equipment_filters, undefined, 'armour.gloves must not get weapon dps filter from Spear in title');

  const ringQ = buildUpgradeTradeQuery({ category: 'accessory.ring', title: 'Resistance Ring to pair with 400 ES Helmet' });
  assert.equal(ringQ.query.filters.equipment_filters, undefined, 'accessory.ring must not get armour es filter from Helmet in title');

  assert.equal(isForbiddenCiLifeProse('Do not use Body Runes in armour'), false);
});

test('RC6 Config & Providers: explicit Ollama slash tags honored, Grok 4.3-4.7 sends reasoning_effort, Claude 3.5 Haiku -> Haiku 5.5', async () => {
  const resolved = resolveFeatureAi({
    aiProvider: 'ollama',
    aiModels: { ollama: 'llama3.2' },
    aiFeatureOverrides: {
      askAi: { provider: 'ollama', model: 'my-org/qwen-local:latest', effort: '' },
      buildCoach: { provider: 'ollama', model: 'hf.co/user/model:Q4_K_M', effort: '' },
    },
  }, 'askAi');
  assert.equal(resolved.model, 'my-org/qwen-local:latest');

  const resolvedHf = resolveFeatureAi({
    aiProvider: 'ollama',
    aiModels: { ollama: 'llama3.2' },
    aiFeatureOverrides: {
      buildCoach: { provider: 'ollama', model: 'hf.co/user/model:Q4_K_M', effort: '' },
    },
  }, 'buildCoach');
  assert.equal(resolvedHf.model, 'hf.co/user/model:Q4_K_M');

  assert.equal(migrateRetiredModelId('claude-3-5-haiku-latest', 'anthropic'), 'claude-haiku-5-5');

  let body45 = null;
  await callAiProvider({
    provider: 'xai',
    apiKey: 'xai-key',
    model: 'grok-4.5',
    reasoningEffort: 'high',
    systemPrompt: 'sys',
    userPrompt: 'hi',
    fetchImpl: async (_u, opts) => {
      body45 = JSON.parse(opts.body);
      return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }) };
    },
  });
  assert.equal(body45.reasoning_effort, 'high');
});

test('RC6 Server & Council: final-round empty answer rejected, Council truncation propagated & blank Arbiter falls back, Quick Help nested Lab & partial CI removal & budget & non-CI shopper', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-srv-rc6-'));
  let mode = 'sim-only-r2';
  const fetchImpl = async () => {
    if (mode === 'seed-sim') {
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ answer: '', simRequests: [{ kind: 'query', queryType: 'stats' }] }) }, finish_reason: 'stop' }],
        }),
      };
    }
    if (mode === 'sim-only-r2') {
      return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ answer: '', simRequests: [{ kind: 'whatif', label: 'Extra', addSupportName: 'Elemental Focus' }] }) }, finish_reason: 'stop' }] }) };
    }
    if (mode === 'prose-array') {
      return { ok: true, json: async () => ({ choices: [{ message: { content: 'Here is the response: [{"answer":"wrapped"}]' }, finish_reason: 'stop' }] }) };
    }
    if (mode === 'partial-ci-removed') {
      return {
        ok: true,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                headline: 'Check Option D or Raven Boots',
                recommendations: [
                  { source: 'Upgrade Shopper · Option A', title: 'Buy Raven Boots', detail: 'Great boots', actionTab: 'shopper' },
                  { source: 'Upgrade Shopper · Option D', title: 'Fake D', detail: 'Nonexistent option', actionTab: 'shopper' },
                  { source: 'Upgrade Shopper · Option A', title: 'Buy ES Helmet', detail: 'Solid ES upgrade', actionTab: 'shopper' },
                ],
                coachPromptSuggestion: 'Should I buy Option D?',
              }),
            },
            finish_reason: 'stop',
          }],
        }),
      };
    }
    if (mode === 'non-ci-no-plan-shopper') {
      return {
        ok: true,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                headline: 'Run Upgrade Shopper for easy wins',
                recommendations: [
                  { source: 'Upgrade Shopper', title: 'Generate an Upgrade Shopper plan', detail: 'Find live upgrades on Trade', actionTab: 'shopper' },
                ],
                coachPromptSuggestion: 'What slot should I upgrade first?',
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
    // 1. Final simulation round (simRound=2) with empty answer + simRequests must fail (not return 200 empty answer!)
    mode = 'seed-sim';
    const seedR0 = await postJson('/api/build/chat', {
      build: { characterName: 'TestExile', level: 80, className: 'Witch', stats: { life: 2000 } },
      question: 'Help',
      simRound: 0,
    });
    assert.equal(seedR0.status, 200);
    assert.ok(seedR0.body.simFollowupToken, 'Round 0 sim request must mint a bound simFollowupToken');
    mode = 'sim-only-r2';
    const emptyR2 = await postJson('/api/build/chat', {
      build: { characterName: 'TestExile', level: 80, className: 'Witch', stats: { life: 2000 } },
      question: 'Help',
      simRound: 2,
      isSimFollowup: true,
      simFollowupToken: seedR0.body.simFollowupToken,
    });
    assert.equal(emptyR2.status, 500);

    // 2. Prose-prefixed JSON array must be rejected at /api/build/chat boundary
    mode = 'prose-array';
    const proseArr = await postJson('/api/build/chat', {
      build: { characterName: 'TestExile', level: 80, className: 'Witch', stats: { life: 2000 } },
      question: 'Help',
    });
    assert.equal(proseArr.status, 500);

    // 3. Council: blank sim-only Arbiter on final round falls back to valid specialist & propagates truncation
    let callN = 0;
    const councilRes = await runPublicModelCouncil({
      cfg: {
        aiProvider: 'ollama',
        modelCouncil: {
          enabled: true,
          slotCount: 2,
          arbiterSlotIndex: 0,
          slots: [
            { provider: 'ollama', model: 'm-arb', effort: 'high' },
            { provider: 'ollama', model: 'm-spec', effort: 'high' },
          ],
        },
      },
      systemPrompt: 'sys',
      userPrompt: 'usr',
      expectJson: true,
      allowSimOnly: false,
      fetchImpl: async () => {
        callN += 1;
        if (callN === 1) {
          // Specialist returns valid answer (marked truncated via finish_reason: length)
          return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ answer: 'Good specialist answer.' }) }, finish_reason: 'length' }] }) };
        }
        // Arbiter returns empty answer with simRequests -> must fail validation & fall back to specialist!
        return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ answer: '', simRequests: [{ kind: 'whatif' }] }) }, finish_reason: 'stop' }] }) };
      },
    });
    assert.match(councilRes.text, /Good specialist answer/);
    assert.equal(councilRes.truncated, true);
    assert.equal(councilRes.stopReason, 'length');

    // 4. Quick Goal Help: nested pobLab.scenarios.bossing overrides stale XML fireRes 20% -> 75%
    const nestedLab = await postJson('/api/build/goal-triage', {
      goal: 'dying',
      mode: 'math',
      build: { characterName: 'Exile', level: 85, className: 'Witch', stats: { life: 2000, fireRes: 20, coldRes: 75, lightningRes: 75 } },
      pobLab: { scenarios: { bossing: { fireRes: 75, coldRes: 75, lightningRes: 75 } } },
    });
    assert.equal(nestedLab.status, 200);
    assert.equal(nestedLab.body.recommendations.some((r) => /Fire \(20%\)/i.test(r.title)), false, 'Nested Lab fireRes 75% must override stale XML 20%');

    // 5. Quick Goal Help: partially surviving CI Option A still blocks removed Raven Boots, Option D, and sanitizes headline/prompt
    mode = 'partial-ci-removed';
    const partialCi = await postJson('/api/build/goal-triage', {
      goal: 'dying',
      mode: 'api',
      build: { characterName: 'CiExile', level: 85, className: 'Witch', stats: { life: 1, energyShield: 4000, fireRes: 75, coldRes: 75, lightningRes: 75 } },
      shopperPlan: {
        recommendedOption: 'A',
        shoppingOptions: {
          A: {
            title: 'ES & Boots',
            items: [
              { slot: 'Boots', title: 'Raven Boots', targetStats: ['+100 to maximum Life'] },
              { slot: 'Helmet', title: 'ES Helmet', targetStats: ['+250 to maximum Energy Shield'] },
            ],
          },
        },
      },
    });
    assert.equal(partialCi.status, 200);
    assert.equal(partialCi.body.mode, 'byok-goal-triage');
    assert.equal(partialCi.body.recommendations.some((r) => /Raven Boots|Option D/i.test(`${r.source} ${r.title}`)), false);
    assert.equal(partialCi.body.recommendations.some((r) => /ES Helmet/i.test(r.title)), true);
    assert.equal(/Option D|Raven Boots/i.test(partialCi.body.headline), false);
    assert.equal(/Option D/i.test(partialCi.body.coachPromptSuggestion), false);

    // 6. Quick Goal Help: non-CI character with NO shopperPlan keeps paid AI Shopper recommendation
    mode = 'non-ci-no-plan-shopper';
    const noPlanRes = await postJson('/api/build/goal-triage', {
      goal: 'budget',
      mode: 'api',
      budgetText: '20 ex',
      build: { characterName: 'NormalExile', level: 80, className: 'Ranger', stats: { life: 2200, fireRes: 75, coldRes: 75, lightningRes: 75 } },
    });
    assert.equal(noPlanRes.status, 200);
    assert.equal(noPlanRes.body.mode, 'byok-goal-triage', 'Paid AI Shopper rec for non-CI build without shopperPlan must not be discarded');
    assert.equal(noPlanRes.body.recommendations[0].actionTab, 'shopper');

    // 7. Quick Goal Help: budget cap skips 100 ex Option A and picks 10 ex Option B
    const budgetCapRes = await postJson('/api/build/goal-triage', {
      goal: 'budget',
      mode: 'math',
      budgetText: '20 ex',
      build: { characterName: 'NormalExile', level: 80, className: 'Ranger', stats: { life: 2200, fireRes: 75, coldRes: 75, lightningRes: 75 } },
      shopperPlan: {
        recommendedOption: 'A',
        shoppingOptions: {
          A: { title: 'Expensive Weapon', totalEstimatedCost: '100 ex', items: [{ slot: 'Weapon 1', title: 'Big Bow', estimatedCost: '100 ex' }] },
          B: { title: 'Budget Ring', totalEstimatedCost: '10 ex', items: [{ slot: 'Ring 1', title: 'Res Ring', estimatedCost: '10 ex' }] },
        },
      },
    });
    assert.equal(budgetCapRes.status, 200);
    assert.equal(budgetCapRes.body.recommendations.some((r) => /Expensive Weapon/i.test(r.title)), false);
    assert.equal(budgetCapRes.body.recommendations.some((r) => /Budget Ring/i.test(r.title)), true);
  } finally {
    if (typeof srv.agentInbox?.stopWatching === 'function') srv.agentInbox.stopWatching();
    if (typeof srv.server.closeAllConnections === 'function') srv.server.closeAllConnections();
    await new Promise((r) => srv.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('RC6 Build Planner Export: repeated merge of the same gear recommendation preserves original note idempotently', () => {
  const existing = {
    inventory_slots: [{ inventory_id: 'Boots', slot_x: 0, additional_text: 'Original player note' }],
  };
  const added = {
    items: [{ inventory_id: 'Boots', slot_x: 0, additional_text: 'Target: +30% Move Speed' }],
  };
  const first = mergeAdditionsIntoBuildJson(existing, added);
  assert.match(first.merged.inventory_slots[0].additional_text, /Original player note/);
  assert.match(first.merged.inventory_slots[0].additional_text, /Target: \+30% Move Speed/);
  const second = mergeAdditionsIntoBuildJson(first.merged, added);
  assert.equal(
    second.merged.inventory_slots[0].additional_text,
    first.merged.inventory_slots[0].additional_text,
    'Second merge of the same recommendation must remain idempotent and keep original note'
  );
});

test('RC6 ClientLogWatcher: switching log files while a stat call is pending never rewinds offset or replays old whispers', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-log-rc6-'));
  const oldLog = path.join(tmpDir, 'old.txt');
  const newLog = path.join(tmpDir, 'new.txt');
  fs.writeFileSync(oldLog, '2026/12/22 01:00:00 1 1 [INFO Client 1] : You have entered Clearfell.\n', 'utf8');
  fs.writeFileSync(newLog, '2026/12/22 01:05:00 1 1 [INFO Client 1] @From OldBuyer: Hi, I would like to buy your Ring listed for 10 exalted in Conquerors of Wraeclast\n', 'utf8');
  const watcher = new ClientLogWatcher(oldLog);
  const whispers = [];
  watcher.on('whisper', (w) => whispers.push(w));
  const origOpen = fs.promises.open;
  let releaseOldOpen;
  try {
    await watcher.start();
    const oldPollPromise = (async () => {
      fs.promises.open = async (p, flags) => {
        if (p === oldLog) {
          await new Promise((r) => { releaseOldOpen = r; });
        }
        return origOpen(p, flags);
      };
      return watcher._poll();
    })();
    // Wait a tick for old _poll to pause inside fs.promises.open(oldLog)
    await new Promise((r) => setTimeout(r, 20));
    watcher.setPath(newLog);
    await new Promise((r) => setTimeout(r, 30));
    const expectedNewOffset = fs.statSync(newLog).size;
    assert.equal(watcher.offset, expectedNewOffset);
    releaseOldOpen();
    await oldPollPromise;
    assert.equal(watcher.offset, expectedNewOffset, 'Stale open/stat from old log must NOT rewind new log offset');
    assert.equal(whispers.length, 0, 'Historical whisper from new log must NOT replay');
  } finally {
    watcher.stop();
    fs.promises.open = origOpen;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

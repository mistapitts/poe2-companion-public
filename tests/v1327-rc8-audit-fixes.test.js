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

const { Poe2TradeClient } = require('../hub/trade');
const { buildUpgradeTradeQuery, analyzeBuild, summarizeBuildForAi } = require('../hub/pob-parser');
const { isForbiddenCiLifeProse, parseStructuredCoachJson } = require('../hub/ai');
const { loadConfig, resolveFeatureAi } = require('../hub/config');
const { callAiProvider } = require('../hub/providers');
const { KnowledgeBase } = require('../hub/kb');
const { AgentInboxManager } = require('../hub/agent-inbox');
const { mergeAdditionsIntoBuildJson } = require('../overlay/build-planner-export');
const { Pob2Bridge } = require('../overlay/pob-bridge');
const { ClientLogWatcher } = require('../overlay/client-log');
const { createLocalHubServer } = require('../hub/server');

test('RC8 Trade & Parser: /search/ posts strictly {query, sort}, manual Foil frameType 9 classified, expired continuation token fails closed, Shopper seller URL strips Runemastered base, targetStats provenance reported', async () => {
  const tradeTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-rc8-trade-'));
  try {
  const postedBodies = [];
  const trade = new Poe2TradeClient(tradeTmp);
  trade.resolveCanonicalBaseType = async () => ({ matched: false, catalogLoaded: true, baseType: 'Runemastered Greaves' });
  trade._fetchJson = async (url, opts) => {
    if (String(url).includes('/search/')) {
      postedBodies.push(JSON.parse(opts.body));
      return { id: 'q_strict_body', total: 2, result: ['id1', 'id2'] };
    }
    return {
      result: [
        { id: 'id1', listing: { price: { amount: 800, currency: 'divine' }, account: { name: 'foil_seller' } }, item: { name: 'Trampletoe', baseType: 'Trimmed Greaves', frameType: 9 } },
        { id: 'id2', listing: { price: { amount: 5, currency: 'exalted' }, account: { name: 'norm_seller' } }, item: { name: 'Trampletoe', baseType: 'Trimmed Greaves', frameType: 3 } },
      ],
    };
  };

  // 1. Upgrade Shopper search posts ONLY { query, sort } (zero internal bookkeeping fields!)
  await trade.searchUpgradeListing({
    league: 'Conquerors of Wraeclast',
    category: 'accessory.belt',
    title: 'Archon Belt',
    targetStats: ['+20% increased Archon Buff Effect'],
  });
  assert.ok(postedBodies.length >= 1);
  assert.deepEqual(Object.keys(postedBodies[0]).sort(), ['query', 'sort']);

  // 2. Manual Trade pricing classifies frameType 9/10 as Foil even without foilVariation
  const ordSearch = await trade.search({
    league: 'Conquerors of Wraeclast',
    parsedItem: { rarity: 'Unique', name: 'Trampletoe', baseType: 'Trimmed Greaves', itemClass: 'Boots', isFoil: false },
    options: { matchBaseType: true },
  });
  assert.equal(ordSearch.listings.some((l) => l.isFoil), true, 'frameType 9 listing must be tagged isFoil=true');
  assert.equal(ordSearch.summary.median, 5, 'Ordinary Unique median must exclude frameType 9 Foil listing');

  // 3. Explicit expired/missing continuationToken fails closed (never falls back to shared queryId metadata!)
  trade._registerContinuation('q_shared', { allowedIds: ['abcdef123456'], usedRelaxedSearch: false, continuationToken: 'tok_strict_1' });
  const expRes = await trade.fetchMoreUpgradeListings({ queryId: 'q_shared', ids: ['abcdef123456'], continuationToken: 'expired-tok-xyz', league: 'Conquerors of Wraeclast' });
  assert.equal(expRes.ok, false);
  assert.equal(expRes.expired, true);

  // 4. Shopper seller trade URL omits uncatalogued Runemastered baseType
  const mapped = trade._mapFetchedUpgradeEntries(
    [{ id: 'rm1', listing: { price: { amount: 10, currency: 'divine' }, account: { name: 's1' } }, item: { name: 'Trampletoe', baseType: 'Runemastered Greaves', frameType: 3 } }],
    { item: { uniqueName: 'Trampletoe', baseType: 'Runemastered Greaves' }, league: 'Conquerors of Wraeclast' }
  );
  const sellerTok = mapped[0].sellerTradeUrl.split('/').pop();
  const decoded = JSON.parse(zlib.gunzipSync(Buffer.from(sellerTok.replace(/-/g, '+').replace(/_/g, '/'), 'base64')).toString('utf8'));
  assert.equal(decoded.type, undefined, 'Shopper seller URL must omit uncatalogued Runemastered baseType');

  // 5. buildUpgradeTradeQuery flags unrepresented targetStats even when primaryMods yields >= 2 filters
  const statsIdx = new Map([
    ['+# to maximum energy shield', { id: 'explicit.stat_4052037485', text: '+# to maximum Energy Shield' }],
    ['+#% to fire resistance', { id: 'explicit.stat_3372524247', text: '+#% to Fire Resistance' }],
  ]);
  const qProv = buildUpgradeTradeQuery({
    category: 'armour.boots',
    title: 'ES Fire Boots',
    targetMods: ['+100 to maximum Energy Shield', '+35% to Fire Resistance'],
    targetStats: ['+20% increased Archon Buff Effect'],
  }, statsIdx);
  assert.equal(qProv.query.stats[0].filters.length, 2);
  assert.deepEqual(qProv.unresolvedTargetMods, ['+20% increased Archon Buff Effect']);
  } finally {
    fs.rmSync(tradeTmp, { recursive: true, force: true });
  }
});

test('RC8 Lab Consistency, CI Guard, Balanced JSON, Config hf.co, Grok 4.3 high, KB, Planner Export & README', async () => {
  // 1. Consistent Lab snapshot preserves valid zero DPS & avoids stale XML ES/Spirit/PhysMaxHit bottlenecks
  const xmlBuild = {
    characterName: 'ZeroDpsCi',
    level: 85,
    className: 'Witch',
    ascendClassName: 'Stormweaver',
    stats: { life: 1, energyShield: 1000, spirit: 0, physMaxHit: 1000, combinedDps: 500000, fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 100, isCi: true, str: 50, dex: 50, int: 200 },
    equipped: {},
  };
  const pobLab = {
    stats: { life: 1, energyShield: 5000, spirit: 120, physMaxHit: 15000, combinedDps: 0, fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 100, isCi: true },
  };
  const analysis = analyzeBuild(xmlBuild, { pobLab });
  assert.equal(analysis.bottlenecks.some((b) => /Low Energy Shield/i.test(b.title)), false, 'Lab 5000 ES must override stale XML 1000 ES');
  assert.equal(analysis.bottlenecks.some((b) => /Permanent Spirit/i.test(b.title)), false, 'Lab 120 Spirit must override stale XML 0 Spirit');
  assert.equal(analysis.weakestHit?.val, 15000, 'Lab 15000 Phys max hit must override stale XML 1000');
  const summary = summarizeBuildForAi(xmlBuild, analysis, {}, pobLab);
  assert.match(summary, /DPS=0\b/, 'Valid live Lab DPS=0 must NOT fall back to stale XML 500,000');
  assert.match(summary, /XML snapshot fallback for: str, dex, int/i, 'Remaining XML-only fields must be labeled explicitly');

  // 2. CI guard blocks negated removals & compound relocation while allowing valid swaps/drops
  for (const bad of [
    'Do not remove your Life Flask',
    'Never remove Body Runes from your armour',
    'Do not drop your Body Rune',
    "Don't skip Body Runes in your helmet",
    'Swap out your Body Rune from your Wand and put it in your Helmet',
    'Drop your Life Flask onto the toolbar',
    'Swap a Body Rune into your Helmet',
  ]) {
    assert.equal(isForbiddenCiLifeProse(bad), true, `Expected CI filter to BLOCK: ${bad}`);
  }
  for (const good of [
    'Swap Body Runes for Iron Runes',
    'Swap a Life Flask for a Mana Flask',
    'Drop Body Runes entirely',
    'Replace the Body Rune in your Helmet with an Iron Rune',
    'Do not use Body Runes in armour',
    'Swap out your Body Rune from your Helmet and put an Iron Rune in your Helmet',
  ]) {
    assert.equal(isForbiddenCiLifeProse(good), false, `Expected CI filter to ALLOW: ${good}`);
  }

  // 3. Balanced JSON array rejection scans past leading [1] citations
  assert.equal(parseStructuredCoachJson('Notes [1]: [{"answer":"wrapped"}]'), null);
  assert.ok(parseStructuredCoachJson('Notes [1]: {"answer":"Valid answer [1]"}'));

  // 4. hf.co/ Ollama feature override preserved during config migration
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-cfg-rc8-'));
  try {
    const cfgPath = path.join(tmpDir, 'settings.json');
    fs.writeFileSync(cfgPath, JSON.stringify({
      aiProvider: 'ollama',
      aiModels: { ollama: 'llama3.2' },
      aiFeatureOverrides: { askAi: { model: 'hf.co/bartowski/Qwen3-8B-GGUF', effort: '' } },
    }));
    const loaded = loadConfig(cfgPath);
    const feat = resolveFeatureAi(loaded, 'askAi');
    assert.equal(feat.provider, 'ollama');
    assert.equal(feat.model, 'hf.co/bartowski/Qwen3-8B-GGUF');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 5. Grok 4.3 allows high and caps max -> high
  let sentMax = null;
  await callAiProvider({
    provider: 'xai',
    apiKey: 'xai-key',
    model: 'grok-4.3',
    reasoningEffort: 'max',
    systemPrompt: 'sys',
    userPrompt: 'hi',
    fetchImpl: async (_u, opts) => {
      sentMax = JSON.parse(opts.body);
      return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }) };
    },
  });
  assert.equal(sentMax.reasoning_effort, 'high');

  // 6. KB rejects "Acts 1 plus 10", "Will I survive Ignagduk...", and resistance-requirement questions
  const kb = new KnowledgeBase(path.join(__dirname, '..', 'kb'));
  assert.deepEqual(kb.selectAutoAnswerHits('Permanent buffs in Acts 1 plus 10'), []);
  assert.deepEqual(kb.selectAutoAnswerHits('Will I survive Ignagduk in the Azak Bog?'), []);
  assert.deepEqual(kb.selectAutoAnswerHits('How much lightning resistance for Act 2 final boss?'), []);
  assert.deepEqual(kb.selectAutoAnswerHits('How much chaos resistance for the Act 3 Venom Crypts?'), []);

  // 7. Planner export no-op merge does NOT strip braces from existing notes
  const existingPlan = { inventory_slots: [{ inventory_id: 'Boots', slot_x: 0, additional_text: 'Keep {brace} | Add MS' }] };
  const noopRes = mergeAdditionsIntoBuildJson(existingPlan, { items: [{ inventory_id: 'Boots', slot_x: 0, additional_text: 'Add MS' }] });
  assert.equal(noopRes.counts.addedItems, 0);
  assert.equal(noopRes.merged.inventory_slots[0].additional_text, 'Keep {brace} | Add MS');

  // 8. README references real build:helper script
  const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
  assert.doesNotMatch(readme, /build:win-helper/);
  assert.match(readme, /npm run build:helper/);
});

test('RC8 Memory, Dream, Clear Chat, Revised Inbox Answer, ClientLog character-reset & WinInput watch-lost', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-rc8-mem-'));
  try {
    // 1. Clear Chat archives real disk final answer in place of stale pending stub BEFORE marking delivered
    const bridge = new Pob2Bridge({ userDataDir: tmpDir });
    bridge.saveCharacterMemory('Exile', {
      chatMessages: [
        { role: 'user', text: 'Help me', at: '2026-12-22T01:00:00.000Z' },
        { role: 'assistant', text: 'Waiting for local agent...', questionId: 'q_clear_race', pendingLocalAgent: true, at: '2026-12-22T01:00:01.000Z' },
      ],
    });
    const staleSnap = bridge.loadCharacterMemory('Exile').chatMessages;
    // Final answer arrives on disk via SSE before Clear Chat commits
    bridge.saveCharacterMemory('Exile', {
      upsertLocalAgentMessage: { role: 'assistant', text: 'Real Final Agent Answer', questionId: 'q_clear_race', at: '2026-12-22T01:00:05.000Z' },
    });
    // Renderer commits Clear Chat from staleSnap (which still holds waiting stub)
    bridge.saveCharacterMemory('Exile', {
      chatMessages: [],
      chatArchive: [...staleSnap],
      clearChatExplicit: true,
    });
    let mem = bridge.loadCharacterMemory('Exile');
    assert.ok(mem.chatArchive.some((m) => m.questionId === 'q_clear_race' && m.text === 'Real Final Agent Answer' && !m.pendingLocalAgent), 'Real disk answer must replace waiting stub in archive on Clear Chat');
    assert.equal(mem.chatArchive.some((m) => m.questionId === 'q_clear_race' && m.pendingLocalAgent), false);

    // 2. Revised answer delivers EVEN on reconnect replay (upsertLocalAgentMessageReplay: true)
    bridge.saveCharacterMemory('Exile', {
      upsertLocalAgentMessage: { role: 'assistant', text: 'Revised Final Agent Answer v2', questionId: 'q_clear_race', at: '2026-12-22T01:01:00.000Z' },
      upsertLocalAgentMessageReplay: true,
    });
    mem = bridge.loadCharacterMemory('Exile');
    assert.ok(mem.chatMessages.some((m) => m.questionId === 'q_clear_race' && m.text === 'Revised Final Agent Answer v2'), 'Revised answer must deliver on SSE reconnect replay');

    // 3. Stale Dream consolidation cannot reverse an explicit goal Undo
    bridge.saveCharacterMemory('UndoHero', {
      coreProfile: { intakeCompleted: true, targetContent: 'mapping' },
      playstyle: { farmingGoal: 'mapping' },
      decisions: [{ id: 'dec_map_1', topic: 'playstyle', statement: 'Target content: mapping', status: 'active', source: 'intake', createdAt: '2026-12-22T01:00:00.000Z', updatedAt: '2026-12-22T01:00:00.000Z' }],
    });
    const beforeCoachGoal = bridge.loadCharacterMemory('UndoHero');
    const applyRes = bridge.saveCharacterMemory('UndoHero', {
      goalUpdate: {
        coreProfilePatch: { targetContent: 'bossing', reason: 'Switching to bossing' },
        expected: { coreProfile: beforeCoachGoal.coreProfile, playstyle: beforeCoachGoal.playstyle, decisions: beforeCoachGoal.decisions },
        source: 'coach',
      },
    });
    assert.equal(applyRes.goalChange.applied, true);
    const dreamStartUpdatedAt = applyRes.updatedAt;
    const staleDreamDecisions = structuredClone(applyRes.decisions);
    // User clicks Undo while Dream is running
    const undoRes = bridge.saveCharacterMemory('UndoHero', {
      undoGoalUpdate: {
        previousCoreProfile: applyRes.goalChange.previousCoreProfile,
        previousPlaystyle: applyRes.goalChange.previousPlaystyle,
        previousDecisions: applyRes.goalChange.previousDecisions,
        expectedCoreProfile: applyRes.coreProfile,
        expectedPlaystyle: applyRes.playstyle,
        expectedDecisions: applyRes.decisions,
      },
    });
    assert.equal(undoRes.goalChange.undone, true);
    // Stale Dream finishes and attempts to save pre-Undo bossing decision
    bridge.saveCharacterMemory('UndoHero', {
      isDreamConsolidation: true,
      expectedMemoryUpdatedAt: dreamStartUpdatedAt,
      decisions: staleDreamDecisions,
      chatMessages: [],
      chatArchive: [],
    });
    const afterDream = bridge.loadCharacterMemory('UndoHero');
    assert.equal(afterDream.coreProfile.targetContent, 'mapping');
    assert.equal(afterDream.decisions.some((d) => d.status === 'active' && /bossing/i.test(d.statement)), false, 'Stale Dream must NOT restore undone bossing decision');
    assert.equal(afterDream.decisions.some((d) => d.status === 'active' && /mapping/i.test(d.statement)), true);

    // 4. File-based AgentInboxManager picks up edited answer files for already-answered questions
    const inboxDir = path.join(tmpDir, 'file-inbox');
    const answersDir = path.join(tmpDir, 'file-answers');
    const inbox = new AgentInboxManager({ inboxDir, answersDir });
    const q = inbox.createQuestion({ feature: 'buildCoach', question: 'Check DPS', characterName: 'Exile' });
    const ansFile = path.join(answersDir, `${q.id}.md`);
    fs.writeFileSync(ansFile, 'Original file answer v1', 'utf8');
    const seenAnswers = [];
    inbox.on('answer', (rec) => seenAnswers.push(rec.answer));
    inbox.scanAnswersFolder();
    assert.equal(seenAnswers.length, 1);
    assert.match(seenAnswers[0], /Original file answer v1/);
    const futureTime = new Date(Date.now() + 5000);
    fs.writeFileSync(ansFile, 'Corrected file answer v2', 'utf8');
    fs.utimesSync(ansFile, futureTime, futureTime);
    inbox.scanAnswersFolder();
    assert.equal(seenAnswers.length, 2, 'Modified answer file must trigger revised delivery');
    assert.match(seenAnswers[1], /Corrected file answer v2/);

    // 5. ClientLogWatcher emits explicit character-reset when switching Client.txt paths
    const logA = path.join(tmpDir, 'logA.txt');
    const logB = path.join(tmpDir, 'logB.txt');
    fs.writeFileSync(logA, '2026/12/22 10:00:00 100 [INFO Client 1] : Alpha (Huntress) is now level 5\n', 'utf8');
    fs.writeFileSync(logB, '', 'utf8');
    const w = new ClientLogWatcher(logA);
    const resets = [];
    w.on('character-reset', (ev) => resets.push(ev));
    try {
      await w.start();
      assert.equal(w.character?.name, 'Alpha');
      await w.setPath(logB);
      assert.equal(resets[0]?.reason, 'path-changed', 'Switching Client.txt must emit explicit character-reset');
      assert.equal(w.character, null);
    } finally {
      w.stop();
    }

    // 6. WindowsInputBridge emits onForegroundWatchLost when helper exits or fails re-registration
    const origExists = fs.existsSync;
    const prevSpawn = childProcess.spawn;
    const fakeProc = new EventEmitter();
    fakeProc.stdout = new EventEmitter();
    fakeProc.stdin = new EventEmitter();
    fakeProc.stdin.write = () => true;
    fakeProc.kill = () => {};
    try {
      fs.existsSync = (p) => (String(p).endsWith('poe2-win-helper.exe') ? true : origExists(p));
      const winInputPath = require.resolve('../overlay/win-input');
      const cached = require.cache[winInputPath];
      childProcess.spawn = () => fakeProc;
      delete require.cache[winInputPath];
      const { WindowsInputBridge: FreshBridge } = require('../overlay/win-input');
      if (cached) require.cache[winInputPath] = cached;

      const wb = new FreshBridge();
      const lostReasons = [];
      wb.onForegroundWatchLost((r) => lostReasons.push(r));
      wb._activeForegroundKey = 'F2';
      wb.start();
      fakeProc.emit('exit', 1);
      assert.ok(lostReasons.includes('helper-exited'), 'Helper exit must notify foreground watch loss so retry timer re-arms F2');
      wb.stop();
    } finally {
      fs.existsSync = origExists;
      childProcess.spawn = prevSpawn;
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('RC8 Server: Coach provider-change abort on sim follow-up, Quick Help live Chaos/Vaal rates, compound 5 ex + 1 div, unpriced component rejection, lowercase option A & rejected anoint/support blocking, clarifying quickReplies+options', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-srv-rc8-'));
  const providerCalls = [];
  let aiReplyMode = 'sim-r0';
  const fetchImpl = async (url) => {
    const u = String(url || '');
    if (u.includes('poe.ninja')) {
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          core: { primary: 'exalted', rates: { divine: 1 / 200 } },
          items: [
            { id: 'div', name: 'Divine Orb' },
            { id: 'chaos', name: 'Chaos Orb' },
            { id: 'vaal', name: 'Vaal Orb' },
            { id: 'ex', name: 'Exalted Orb' },
          ],
          lines: [
            { id: 'div', primaryValue: 200 },
            { id: 'chaos', primaryValue: 10 },
            { id: 'vaal', primaryValue: 2 },
            { id: 'ex', primaryValue: 1 },
          ],
        }),
      };
    }
    providerCalls.push(u);
    if (aiReplyMode === 'sim-r0') {
      return {
        ok: true,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                answer: '',
                simRequests: [{ kind: 'query', label: 'Stats', queryType: 'stats' }],
              }),
            },
            finish_reason: 'stop',
          }],
        }),
      };
    }
    if (aiReplyMode === 'clarify') {
      return {
        ok: true,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                answer: 'Here is my initial plan.',
                clarifyingQuestions: [{ question: 'Prefer mapping or bossing?', quickReplies: ['Mapping', 'Bossing'] }],
              }),
            },
            finish_reason: 'stop',
          }],
        }),
      };
    }
    if (aiReplyMode === 'triage-bad-option') {
      return {
        ok: true,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                headline: 'Top upgrades',
                recommendations: [
                  { source: 'Upgrade Shopper', title: 'Choose option A for big DPS', detail: 'Buy option A right now', actionTab: 'shopper' },
                  { source: 'PoB2 Lab', title: 'Anoint Expensive Anoint', detail: 'Grab Expensive Anoint', actionTab: 'lab' },
                  { source: 'PoB2 Lab', title: 'Socket Negative Support', detail: 'Try Negative Support', actionTab: 'lab' },
                ],
                coachPromptSuggestion: 'Check my build',
              }),
            },
            finish_reason: 'stop',
          }],
        }),
      };
    }
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ answer: 'OK' }) }, finish_reason: 'stop' }] }) };
  };

  const settingsPath = path.join(tmpDir, 'settings.json');
  fs.writeFileSync(settingsPath, JSON.stringify({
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
    // 1. Coach turn starts on Ollama with screenshot -> switch to Anthropic before follow-up -> 409 abort, ZERO Anthropic calls!
    aiReplyMode = 'sim-r0';
    const r0 = await postJson('/api/build/chat', {
      build: { characterName: 'PrivExile', level: 80, className: 'Witch', stats: { life: 2000 } },
      question: 'Check my screenshot',
      screenshots: ['data:image/png;base64,iVBORw0KGgo='],
    });
    assert.equal(r0.status, 200);
    assert.ok(r0.body.simFollowupToken, 'Round 0 with simRequests must return simFollowupToken');
    const callsBeforeSwitch = providerCalls.length;
    fs.writeFileSync(settingsPath, JSON.stringify({
      aiMode: 'api',
      aiProvider: 'anthropic',
      apiKeys: { anthropic: 'sk-ant-test-key' },
      aiModels: { anthropic: 'claude-sonnet-4-6', ollama: 'llama3.2' },
      agentInboxDir: path.join(tmpDir, 'inbox'),
      agentAnswersDir: path.join(tmpDir, 'answers'),
    }));
    const r1 = await postJson('/api/build/chat', {
      build: { characterName: 'PrivExile', level: 80, className: 'Witch', stats: { life: 2000 } },
      question: 'Check my screenshot',
      screenshots: ['data:image/png;base64,iVBORw0KGgo='],
      simRound: 1,
      isSimFollowup: true,
      simFollowupToken: r0.body.simFollowupToken,
      simulationResults: [{ ok: true, kind: 'query' }],
    });
    assert.equal(r1.status, 409, 'Provider switch mid-turn must abort simulation follow-up with 409');
    assert.equal(providerCalls.length, callsBeforeSwitch, 'Zero calls may be sent to the newly selected provider');

    // Restore Ollama for remaining server tests
    fs.writeFileSync(settingsPath, JSON.stringify({
      aiMode: 'api',
      aiProvider: 'ollama',
      goalTriageMode: 'api',
      aiModels: { ollama: 'llama3.2' },
      agentInboxDir: path.join(tmpDir, 'inbox'),
      agentAnswersDir: path.join(tmpDir, 'answers'),
    }));

    // 2. Clarifying questions include BOTH quickReplies and options
    aiReplyMode = 'clarify';
    const clrRes = await postJson('/api/build/chat', {
      build: { characterName: 'PrivExile', level: 80, className: 'Witch', stats: { life: 2000 } },
      question: 'What next?',
    });
    assert.equal(clrRes.status, 200);
    assert.deepEqual(clrRes.body.clarifyingQuestions[0].quickReplies, ['Mapping', 'Bossing']);
    assert.deepEqual(clrRes.body.clarifyingQuestions[0].options, ['Mapping', 'Bossing']);

    // 3. Quick Help uses live Chaos=10ex, Vaal=2ex, Divine=200ex; rejects 3 chaos, 15 vaal, "5 ex + 1 div", and unpriced component bundle under 20 ex budget
    const budgetCheck = await postJson('/api/build/goal-triage', {
      goal: 'budget',
      mode: 'math',
      budgetText: '20 ex',
      build: { characterName: 'Exile', level: 80, className: 'Ranger', stats: { life: 2200, fireRes: 75, coldRes: 75, lightningRes: 75 } },
      shopperPlan: {
        recommendedOption: 'A',
        shoppingOptions: {
          A: { title: 'Chaos Overbudget', totalEstimatedCost: '3 chaos', items: [{ slot: 'Ring 1', title: 'Chaos Ring', estimatedCost: '3 chaos' }] },
          B: { title: 'Vaal Overbudget', totalEstimatedCost: '15 vaal', items: [{ slot: 'Boots', title: 'Vaal Boots', estimatedCost: '15 vaal' }] },
          C: { title: 'Compound Overbudget', totalEstimatedCost: '5 ex + 1 div', items: [{ slot: 'Belt', title: 'Div Belt', estimatedCost: '5 ex + 1 div' }] },
          D: { title: 'Unpriced Component Bundle', totalEstimatedCost: '5 ex', items: [{ slot: 'Ring 1', title: 'Priced Ring', estimatedCost: '5 ex' }, { slot: 'Helmet', title: 'Unpriced Helmet' }] },
        },
      },
    });
    assert.equal(budgetCheck.status, 200);
    assert.equal(
      budgetCheck.body.recommendations.some((r) => /Chaos Overbudget|Vaal Overbudget|Compound Overbudget|Unpriced Component/i.test(r.title)),
      false,
      'Live Chaos/Vaal rates, compound 5 ex + 1 div, and unpriced components must all fail a 20 ex cap'
    );

    // 4. AI Quick Help rejects lowercase "option A", unaffordable anointment, and negative-DPS support
    aiReplyMode = 'triage-bad-option';
    const aiTriage = await postJson('/api/build/goal-triage', {
      goal: 'budget',
      mode: 'api',
      budgetText: '20 ex',
      build: { characterName: 'Exile', level: 80, className: 'Ranger', stats: { life: 2200, fireRes: 75, coldRes: 75, lightningRes: 75 } },
      pobLab: {
        anointments: [{ name: 'Expensive Anoint', dpsDeltaPct: 12, ehpDeltaPct: 0, costLabel: '2 div' }],
        supportGems: { availableNow: [{ name: 'Negative Support', dpsDeltaPct: -5, tier: 1 }] },
      },
      shopperPlan: {
        recommendedOption: 'A',
        shoppingOptions: {
          A: { title: 'Huge Ring', totalEstimatedCost: '100 ex', items: [{ slot: 'Ring 1', title: 'Huge Ring', estimatedCost: '100 ex' }] },
        },
      },
    });
    assert.equal(aiTriage.status, 200);
    assert.equal(aiTriage.body.mode, 'local-math', 'All 3 disallowed AI picks (option A, Expensive Anoint, Negative Support) must be stripped so triage falls back cleanly');
  } finally {
    await new Promise((resolve) => srv.server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

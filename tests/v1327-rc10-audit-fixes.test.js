'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { EventEmitter } = require('node:events');
require('./helpers/isolated-env');

const { KnowledgeBase } = require('../hub/kb');
const { AgentInboxManager } = require('../hub/agent-inbox');
const { loadConfig, resolveFeatureAi } = require('../hub/config');
const { buildUpgradeTradeQuery, parseBudgetToTradeCap, normalizeShoppingItemPrice } = require('../hub/pob-parser');
const { isForbiddenCiLifeProse, parseStructuredCoachJson, looksLikeMalformedStructuredJson } = require('../hub/ai');
const { createLocalHubServer } = require('../hub/server');
const { Pob2Bridge } = require('../overlay/pob-bridge');
const { ClientLogWatcher } = require('../overlay/client-log');
const { WindowsInputBridge } = require('../overlay/win-input');
const { isPoe2KeyBoundInIni, resolveEffectivePriceCheckHotkey } = require('../overlay/wasd-guard');

const ROOT = path.resolve(__dirname, '..');

function makeTempDir(t, prefix = 'poe2-pub-rc10-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function httpJson(port, method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method,
      headers: {
        ...(payload !== null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...headers,
      },
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(data || '{}') }); }
        catch { resolve({ status: res.statusCode, body: data }); }
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

test('RC10 Opus P1-1 / Sol P1-1: Real PoB2 Headless Engine simulateBundle executes cleanly without req ReferenceError', async (t) => {
  const { findPobInstallDir } = require('../overlay/pob-engine');
  const { PatientPob2Engine } = require('./helpers/patient-engine');
  if (!findPobInstallDir()) {
    t.skip('Path of Building 2 not installed on this runner');
    return;
  }
  const minimalXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="78" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="1" characterLevelAutoMode="false"/>
  <Tree activeSpec="1"><Spec title="Default" treeVersion="1_0" classId="4" ascendClassId="1" nodes="54447"/></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1">
    <Skill enabled="true" label="" mainActiveSkill="1" mainActiveSkillCalcs="1">
      <Gem nameSpec="Spark" skillId="SparkPlayer" level="16" quality="20" enabled="true" count="1"/>
    </Skill>
  </SkillSet></Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE\nOld Boots\nTrimmed Greaves\n--------\nItem Level: 70\n--------\n+10% to Fire Resistance\n</Item>
    <Item id="2">Rarity: RARE\nOld Ring\nSapphire Ring\n--------\nItem Level: 70\n--------\n+10% to Cold Resistance\n</Item>
    <ItemSet id="1"><Slot name="Boots" itemId="1"/><Slot name="Ring 1" itemId="2"/></ItemSet>
  </Items>
  <Config/>
</PathOfBuilding2>`;
  const engine = new PatientPob2Engine();
  try {
    const loadRes = await engine.loadBuildXml(minimalXml, 'BundleTest', { waystoneTier: 't15' });
    assert.equal(loadRes.ok, true, `loadBuildXml failed: ${JSON.stringify(loadRes)}`);
    const bundleRes = await engine.simulateBundle(minimalXml, {
      items: [
        { slot: 'Boots', itemText: 'Rarity: RARE\nNew Boots\nTrimmed Greaves\n--------\nItem Level: 75\n--------\n25% increased Movement Speed\n+35% to Fire Resistance' },
        { slot: 'Ring 1', itemText: 'Rarity: RARE\nNew Ring\nSapphire Ring\n--------\nItem Level: 75\n--------\n+35% to Cold Resistance\n+30% to Lightning Resistance' },
      ],
      characterName: 'BundleTest',
      waystoneTier: 't15',
    });
    assert.equal(bundleRes.ok, true, `simulateBundle failed: ${JSON.stringify(bundleRes)}`);
    assert.equal(bundleRes.slots.length, 2, 'Both Boots and Ring 1 must be simulated in bundle');
  } finally {
    engine.stop();
  }
});

test('RC10 Opus P1-2 / Sol P1-4 / Sol P2-19: KB preserves distinct notes with same heading, replaces only matching QuestionId, and defers personalized resistance readiness checks', (t) => {
  const dir = makeTempDir(t);
  const kbDir = path.join(dir, 'kb');
  const notesPath = path.join(dir, 'personal_notes.md');
  fs.mkdirSync(kbDir, { recursive: true });
  fs.writeFileSync(path.join(kbDir, 'manifest.json'), JSON.stringify({ patch_tag: 'poe2-1.0', files: ['act1.md'] }), 'utf8');
  fs.writeFileSync(path.join(kbDir, 'act1.md'), '# Act 1\n\n## Clearfell Cold Resistance\n- **Zone:** Clearfell\nBeira of the Rotten Pack grants +10% Cold Resistance in Clearfell (Act 1).\n', 'utf8');
  fs.writeFileSync(notesPath, '# Personal Notes\n\n## Boss Tips\nMy handwritten Clearfell boss note.\n', 'utf8');

  const kb = new KnowledgeBase(kbDir, notesPath);
  // Save a Q&A note with the EXACT same heading "Boss Tips" and sourceQuestionId q_1 -> must NOT delete handwritten note!
  kb.publishEntry({ title: 'Boss Tips', body: 'First Q&A advice for q_1.', sourceQuestionId: 'q_1' });
  const afterQ1 = kb.listAll().filter((s) => s.sourceFile === 'personal_notes.md' && s.heading === 'Boss Tips');
  assert.equal(afterQ1.length, 2, 'Q&A with same heading must NOT delete unrelated handwritten note');
  assert.ok(afterQ1.some((s) => /handwritten Clearfell/i.test(s.body)));

  // Save a second Q&A (q_2) with the same heading -> must NOT delete q_1 or handwritten note!
  kb.publishEntry({ title: 'Boss Tips', body: 'Distinct Q&A advice for q_2.', sourceQuestionId: 'q_2' });
  const afterQ2 = kb.listAll().filter((s) => s.sourceFile === 'personal_notes.md' && s.heading === 'Boss Tips');
  assert.equal(afterQ2.length, 3, 'Distinct sourceQuestionId must NOT delete other Q&As with same heading');

  // Revise q_1 -> ONLY q_1 is replaced; handwritten + q_2 stay intact!
  kb.publishEntry({ title: 'Boss Tips', body: 'Revised Q&A advice for q_1.', sourceQuestionId: 'q_1', answerRevision: 2 });
  const afterRev = kb.listAll().filter((s) => s.sourceFile === 'personal_notes.md' && s.heading === 'Boss Tips');
  assert.equal(afterRev.length, 3);
  assert.ok(afterRev.some((s) => /Revised Q&A advice for q_1/.test(s.body)));
  assert.ok(!afterRev.some((s) => /First Q&A advice for q_1/.test(s.body)));

  // Sol P2-19: personalized resistance readiness question must NOT be auto-answered by static KB
  const hits = kb.selectAutoAnswerHits('Is 10% Cold Resistance safe for Clearfell in Act 1?', { zone: 'Clearfell' });
  assert.equal(hits.length, 0, 'Personalized resistance readiness question must defer to AI instead of static KB');
});

test('RC10 Opus P1-3 / Sol P1-5 / Sol P2-02 / Opus P2-7: WindowsInputBridge scopes error/exit/stdout to current proc generation and never corrupts replacement helper', () => {
  const spawned = [];
  const makeFakeProc = () => {
    const p = new EventEmitter();
    p.stdout = new EventEmitter();
    p.stderr = new EventEmitter();
    p.stdin = { on() {}, write() {} };
    p.kill = () => {};
    p.killed = false;
    return p;
  };
  const bridge = new WindowsInputBridge({
    spawnImpl: () => {
      const p = makeFakeProc();
      spawned.push(p);
      return p;
    },
    resolveNativeHelperPathImpl: () => 'C:\\fake\\poe2-win-helper.exe',
  });
  try {
    // Launch proc #1 via real start(), then replace with proc #2!
    bridge.start();
    const oldProc = spawned[0];
    assert.equal(bridge.proc, oldProc);
    let oldReqSettled = 'unset';
    let newReqSettled = 'unset';
    bridge.pending.set('1', { resolve: (v) => { oldReqSettled = v; }, timer: setTimeout(() => {}, 5000), proc: oldProc });

    // Trigger replacement process (#2)
    bridge.proc = null;
    bridge.start();
    const newProc = spawned[1];
    assert.equal(bridge.proc, newProc);
    bridge.pending.set('2', { resolve: (v) => { newReqSettled = v; }, timer: setTimeout(() => {}, 5000), proc: newProc });

    let f2Events = 0;
    bridge.onForegroundScopedKey(() => { f2Events += 1; });

    // Stale stdout, error, and exit from retired oldProc MUST NOT affect healthy newProc or flip nativeFailed!
    oldProc.stdout.emit('data', Buffer.from('EVENT|POE2_KEY|F2|1234:5678\n'));
    oldProc.emit('error', new Error('retired helper EPIPE'));
    oldProc.emit('exit', 1);

    assert.equal(f2Events, 0, 'Retired proc stdout must not emit foreground key events');
    assert.equal(bridge.proc, newProc, 'Retired proc exit/error must not clear healthy replacement proc');
    assert.equal(bridge.nativeFailed, false, 'Retired proc error must not mark healthy replacement nativeFailed');
    assert.equal(Number(bridge.nativeRetryAfter || 0), 0, 'Retired proc error must not set cooldown on healthy replacement');
    assert.deepEqual(oldReqSettled, { ok: false, value: 'helper error' }, 'Pending request owned by retired proc must settle cleanly');
    assert.equal(newReqSettled, 'unset', 'Pending request owned by healthy replacement proc must remain active');

    // Healthy newProc stdout STILL works normally!
    newProc.stdout.emit('data', Buffer.from('EVENT|POE2_KEY|F2|1234:5678\n'));
    assert.equal(f2Events, 1, 'Healthy replacement proc must continue emitting key events');
  } finally {
    bridge.stop?.();
    for (const [, e] of bridge.pending) clearTimeout(e.timer);
    bridge.pending.clear();
  }
});

test('RC10 Sol P1-6 / Sol P2-9 / Sol P2-14 / Opus P2-8 / Sol P2-15 / Sol P2-18: Equipment vs Explicit provenance, Mirror/Option B precision, Ollama aliases, CI prose, shared malformed JSON & F2 game-key check', (t) => {
  // 1. Sol P1-6: Explicit "+100 to maximum Energy Shield" must NOT be marked covered by equipment_filters.es = { min: 450 }
  const qEs = buildUpgradeTradeQuery({
    category: 'armour.chest',
    title: '450+ ES Chest',
    targetMods: [{ template: '+100 to maximum Energy Shield', min: 100 }],
    statsIndex: null,
  });
  assert.ok(qEs.query.filters.equipment_filters?.filters?.es?.min >= 450);
  assert.ok(
    qEs.query.stats[0].filters.some((f) => f.value?.min === 100) || qEs.unresolvedTargetMods.includes('+100 to maximum Energy Shield'),
    'Explicit +100 to maximum Energy Shield must either emit an explicit stat filter or remain unresolved — NEVER silently covered by total ES equipment filter'
  );

  // Unique generic flavor stats don't spam unresolvedTargetMods, while actual roll constraints DO!
  const qUniqGeneric = buildUpgradeTradeQuery({ uniqueName: 'Headhunter', targetStats: ['Steal monster modifiers'] });
  assert.equal(qUniqGeneric.unresolvedTargetMods.length, 0);
  const qUniqRoll = buildUpgradeTradeQuery({ uniqueName: 'Ventor\'s Gamble', targetStats: ['+40% to Fire Resistance'] });
  assert.equal(qUniqRoll.unresolvedTargetMods.length, 1);

  // 2. Sol P2-9: Live Mirror rate honored & Option B remaining budget never clamps upward
  const capMir = parseBudgetToTradeCap('1 mirror', 100, { mirror: 30000 });
  assert.equal(capMir.maxExalted, 30000);
  assert.equal(capMir.maxAmount, 300);
  const tinyCap = { currency: 'exalted', maxAmount: 2, maxExalted: 2, saveUpCurrency: 'exalted', saveUpMin: 3, saveUpMax: 6 };
  const slot1 = normalizeShoppingItemPrice({ item: { maxPrice: 2, priceCurrency: 'exalted' }, key: 'B', itemCount: 3, remainingBudgetEx: 0.5, remainingItems: 1, budgetCap: tinyCap, divineExaltedRate: 100 });
  assert.ok(slot1.maxPrice <= 0.5, `Remaining 0.5 ex budget must NOT clamp upward to 1 ex (got ${slot1.maxPrice})`);

  // 3. Sol P2-14: Legacy Ollama aliases preserved instead of inferred as OpenRouter/OpenAI
  const cfgDir = makeTempDir(t);
  const cfgPath = path.join(cfgDir, 'settings.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    aiMode: 'api',
    aiProvider: 'ollama',
    aiModels: { ollama: 'my-org/qwen-local:latest' },
    aiFeatureOverrides: {
      askAi: { model: 'my-org/qwen-local:latest' },
      buildCoach: { model: 'gpt-oss:20b' },
    },
  }), 'utf8');
  const loadedCfg = loadConfig(cfgPath);
  assert.equal(resolveFeatureAi(loadedCfg, 'askAi').model, 'my-org/qwen-local:latest');
  assert.equal(resolveFeatureAi(loadedCfg, 'buildCoach').model, 'gpt-oss:20b');

  // 4. Opus P2-8 / Sol P3: CI prose guard
  assert.equal(isForbiddenCiLifeProse('Never replace Energy Shield with Life on a CI build.'), false);
  assert.equal(isForbiddenCiLifeProse('Socket a Body Rune into your Wand for Energy Shield.'), false);
  assert.equal(isForbiddenCiLifeProse('Swap your Energy Shield for Life on boots.'), true);
  assert.equal(isForbiddenCiLifeProse('Keep Life on gear for extra buffer.'), true);

  // 5. Sol P2-15: Shared malformed JSON array detector catches truncated prose-prefixed JSON arrays
  assert.equal(parseStructuredCoachJson('Notes: [{"answer":"truncated"'), null);
  assert.equal(looksLikeMalformedStructuredJson('Notes: [{"answer":"truncated"'), true);
  assert.equal(looksLikeMalformedStructuredJson('Plain coaching advice with [1] citation.'), false);

  // 6. Sol P2-18: F2 already bound in PoE 2 INI prevents auto-stealing F2
  const iniWithF2 = '[GENERAL]\nuser_input_mode=wasd\n[ACTION_KEYS]\nuse_bound_skill1=113\n';
  assert.equal(isPoe2KeyBoundInIni(iniWithF2, 'F2'), true);
  assert.equal(resolveEffectivePriceCheckHotkey({ wasdDetected: true, savedHotkey: 'CommandOrControl+D', customized: false, f2BoundInGame: true }), 'CommandOrControl+D');
  assert.equal(resolveEffectivePriceCheckHotkey({ wasdDetected: true, savedHotkey: 'CommandOrControl+D', customized: false, f2BoundInGame: false }), 'F2');
});

test('RC10 Opus P2-5 / Sol P1-3 / Sol P2-7 / Sol P2-8 / Opus P2-4 / Sol P2-17: Dream multi-topic & schema fields, AgentInbox unchanged-newest watermark, Pob2Bridge revision watermark, ClientLog same-path replacement', async (t) => {
  const dir = makeTempDir(t);

  // 1. Pob2Bridge: multi-topic goal edits (buttonComfort + mustKeep) + nonconflicting Dream updates/retirements + revision watermark on identical text
  const bridge = new Pob2Bridge({ userDataDir: dir });
  const initial = bridge.saveCharacterMemory('Hero', {
    coreProfile: { targetContent: 'balanced', mustKeep: 'Spark', buttonComfort: 'medium' },
    playstyle: { farmingGoal: 'balanced', buttonComfort: 'medium' },
    decisions: [
      { id: 'dec_def', topic: 'defense', statement: 'Old defense plan', status: 'active', source: 'dream' },
      { id: 'dec_play', topic: 'playstyle', statement: 'Old playstyle note', status: 'active', source: 'dream' },
    ],
  });
  const dreamStartTs = initial.updatedAt;
  // Two separate goal edits before Dream commits: 1) buttonComfort (playstyle), 2) mustKeep (skill/general)
  bridge.saveCharacterMemory('Hero', { playstyle: { farmingGoal: 'balanced', buttonComfort: 'chill' } });
  bridge.saveCharacterMemory('Hero', { coreProfile: { targetContent: 'balanced', mustKeep: 'Lightning Spear', buttonComfort: 'chill' } });

  // Stale Dream tries to touch playstyle (mutated!), skill (mutated!), AND updates dec_def on defense (unmutated!)
  const afterDream = bridge.saveCharacterMemory('Hero', {
    isDreamConsolidation: true,
    expectedMemoryUpdatedAt: dreamStartTs,
    decisions: [
      { id: 'dec_def', topic: 'defense', statement: 'Updated defense plan', status: 'active', source: 'dream' },
      { id: 'dec_play', topic: 'playstyle', statement: 'Stale dream playstyle override', status: 'active', source: 'dream' },
      { id: 'dec_skill', topic: 'skill', statement: 'Stale dream skill note', status: 'active', source: 'dream' },
    ],
  });
  assert.ok(afterDream.decisions.some((d) => d.id === 'dec_def' && d.statement === 'Updated defense plan'), 'Non-conflicting Dream update on unmutated topic must persist');
  assert.ok(!afterDream.decisions.some((d) => d.statement === 'Stale dream playstyle override'), 'Earlier mutated playstyle topic must stay protected');
  assert.ok(!afterDream.decisions.some((d) => d.statement === 'Stale dream skill note'), 'Later mutated skill topic must stay protected');

  // Revision watermark advances even when identical text arrives with higher answerRevision!
  bridge.saveCharacterMemory('Hero', {
    upsertLocalAgentMessage: { role: 'assistant', text: 'Answer v1', questionId: 'q_rev', answerRevision: 1, answeredAt: '2026-12-22T01:00:00Z' },
  });
  const afterSameTextRev2 = bridge.saveCharacterMemory('Hero', {
    upsertLocalAgentMessage: { role: 'assistant', text: 'Answer v1', questionId: 'q_rev', answerRevision: 2, answeredAt: '2026-12-22T02:00:00Z' },
  });
  assert.equal(afterSameTextRev2.deliveredAnswerRevisions.q_rev.rev, 2, 'Higher answerRevision watermark must persist even when text is identical');

  // 2. AgentInbox: unchanged newest file persists sourceMtimeMs watermark so older sibling cannot overwrite it
  const inboxDir = path.join(dir, 'inbox');
  const answersDir = path.join(dir, 'answers');
  const inbox = new AgentInboxManager({ dataDir: dir, inboxDir, answersDir });
  const q = inbox.createQuestion({ feature: 'askAi', question: 'Test watermark' });
  inbox.recordAnswer(q.id, { answer: 'Current answer', agentName: 'Agent', sourceMtimeMs: 1000 });
  const newerJson = path.join(answersDir, `${q.id}.json`);
  const olderMd = path.join(answersDir, `${q.id}.md`);
  fs.writeFileSync(newerJson, JSON.stringify({ questionId: q.id, answer: 'Current answer' }), 'utf8');
  fs.writeFileSync(olderMd, '# Old\nStale older sibling text', 'utf8');
  const nowSec = Math.floor(Date.now() / 1000);
  fs.utimesSync(newerJson, nowSec + 20, nowSec + 20);
  fs.utimesSync(olderMd, nowSec + 10, nowSec + 10);
  inbox.scanAnswersFolder();
  assert.equal(inbox.getQuestion(q.id).answer.answer, 'Current answer', 'Older sibling must NEVER overwrite newer identical-text answer');

  // 3. ClientLogWatcher: equal-or-larger same-path file replacement triggers character-reset
  const logPath = path.join(dir, 'Client.txt');
  fs.writeFileSync(logPath, '2026/12/22 10:00:00 123 [INFO Client 1] : CharAlpha (Huntress) is now level 30\n', 'utf8');
  const watcher = new ClientLogWatcher(logPath);
  try {
    let resetReasons = [];
    watcher.on('character-reset', (ev) => resetReasons.push(ev?.reason || 'reset'));
    await watcher.start();
    assert.equal(watcher.character?.name, 'CharAlpha');
    // Replace same path with an equal-or-larger log belonging to a different session/character (header changes!)
    const replacement = '2026/12/22 11:00:00 999 [INFO Client 2] : Different session header padding\n' +
      '2026/12/22 11:01:00 999 [INFO Client 2] : You have entered The Ardura Caravan.\n';
    fs.writeFileSync(logPath, replacement, 'utf8');
    await watcher._poll();
    assert.ok(resetReasons.includes('replaced'), `Same-path replacement must emit character-reset(replaced), got ${JSON.stringify(resetReasons)}`);
    assert.equal(watcher.character, null);
  } finally {
    watcher.stop();
  }
});

test('RC10 Sol P2-9 / P2-10 / P2-12: Hub offline Option B cap, non-stale already-equipped check, leading ≈ price & settingsRevision bump', async (t) => {
  const dir = makeTempDir(t);
  const { server, agentInbox } = createLocalHubServer({
    dataDir: dir,
    watchAnswers: false,
    currencyClient: {
      getCategory: async (_lg, cat) => (cat === 'Delirium'
        ? { divineExaltedRate: 100, exaltedConversionVerified: false, rates: [{ name: 'Liquid Greed', exaltedValue: 50 }] }
        : { divineExaltedRate: 100, exaltedConversionVerified: true, rates: [] }),
      getRates: async () => ({ divineExaltedRate: 100, exaltedConversionVerified: true, rates: [] }),
    },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { agentInbox.stopWatching(); server.closeAllConnections?.(); return new Promise((r) => server.close(r)); });
  const port = server.address().port;

  // 1. Offline Shopper with 2 ex budget must NOT clamp Option B Boots maxPrice upward to 5 ex
  const build = {
    characterName: 'TinyBudget',
    level: 75,
    className: 'Ranger',
    mainSkillName: 'Lightning Spear',
    stats: { life: 2000, energyShield: 200, fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 0 },
    equipped: {
      Boots: { name: 'Trampletoe', baseType: 'Trimmed Greaves', rarity: 'Unique' },
    },
  };
  const adv = await httpJson(port, 'POST', '/api/build/advise', { build, budget: '2 ex' });
  assert.equal(adv.status, 200);
  const optBUrl = adv.body.plan.shoppingOptions.B.items[0].tradeUrl;
  assert.ok(optBUrl, 'Expected offline Option B tradeUrl');
  // Decode q= param to verify max price <= 1 ex (NOT 5 ex!)
  const qMatch = optBUrl.match(/[?&]q=([^&]+)/);
  if (qMatch) {
    const qObj = JSON.parse(decodeURIComponent(qMatch[1]));
    const maxP = qObj?.query?.filters?.trade_filters?.filters?.price?.max;
    assert.ok(Number(maxP) <= 1, `Offline Option B Boots under 2 ex budget must have max <= 1 ex, got ${maxP}`);
  }

  // 2. Emotion prices reject unverified conversion evidence
  const emo = await httpJson(port, 'GET', '/api/build/emotion-prices?league=Standard');
  assert.equal(emo.status, 200);
  assert.equal(emo.body.exaltedConversionVerified, false);
  assert.deepEqual(emo.body.emotions, {});

  // 3. Quick Goal Help: non-stale plan with already-equipped Unique is excluded, AND leading "≈90 ex" parses cleanly!
  const triage = await httpJson(port, 'POST', '/api/build/goal-triage', {
    goal: 'budget',
    budgetText: '100 ex',
    build,
    shopperPlan: {
      recommendedOption: 'A',
      staleAfterBuildUpdate: false,
      shoppingOptions: {
        A: { title: 'Trampletoe Boots', totalEstimatedCost: '≈50 ex', items: [{ slot: 'Boots', uniqueName: 'Trampletoe', title: 'Trampletoe', estimatedCost: '≈50 ex' }] },
        B: { title: 'Fresh ES Ring', totalEstimatedCost: '≈90 ex', items: [{ slot: 'Ring 1', title: 'Fresh ES Ring', estimatedCost: '≈90 ex' }] },
      },
    },
  });
  assert.equal(triage.status, 200);
  assert.equal(triage.body.recommendations.some((r) => /Trampletoe/i.test(r.title)), false, 'Already-equipped Unique must be excluded even on non-stale plan');
  assert.equal(triage.body.recommendations.some((r) => /Fresh ES Ring/i.test(r.title)), true, 'Leading ≈90 ex price must parse cleanly as 90 ex <= 100 ex');

  // 4. Settings save increments settingsRevision ONLY when AI routing/provider/model/keys/council settings change, and GET /api/settings returns it!
  const g0 = await httpJson(port, 'GET', '/api/settings');
  assert.equal(typeof g0.body.settings.settingsRevision, 'number');
  const sUnrelated = await httpJson(port, 'POST', '/api/settings', { poe2League: 'Standard', checkLocalKbFirst: false });
  assert.equal(sUnrelated.body.settings.settingsRevision, g0.body.settings.settingsRevision, 'Unrelated non-AI settings save must NOT increment settingsRevision');
  const s1 = await httpJson(port, 'POST', '/api/settings', { aiMode: 'api', aiProvider: 'openai' });
  assert.equal(s1.body.settings.settingsRevision, g0.body.settings.settingsRevision + 1, 'Changing AI mode/provider must increment settingsRevision');
  const g1 = await httpJson(port, 'GET', '/api/settings');
  assert.equal(g1.body.settings.settingsRevision, s1.body.settings.settingsRevision, 'GET /api/settings must return authoritative settingsRevision');
});

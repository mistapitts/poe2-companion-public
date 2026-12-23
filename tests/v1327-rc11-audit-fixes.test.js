'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const zlib = require('node:zlib');
require('./helpers/isolated-env');

const { KnowledgeBase } = require('../hub/kb');
const { AgentInboxManager } = require('../hub/agent-inbox');
const { loadConfig, resolveFeatureAi } = require('../hub/config');
const { CurrencyRatesClient } = require('../hub/currency');
const {
  isPob2BuildXml,
  CANONICAL_ACT_RESISTANCE_LEVEL_THRESHOLDS,
  parsePobXml,
  getEffectiveActResistances,
  buildUpgradeTradeQuery,
  buildTradeSearchUrl,
  parseBudgetToTradeCap,
  normalizeShoppingItemPrice,
} = require('../hub/pob-parser');
const {
  isForbiddenCiLifeProse,
  parseStructuredCoachJson,
  looksLikeMalformedStructuredJson,
} = require('../hub/ai');
const { createLocalHubServer } = require('../hub/server');
const { Pob2Bridge } = require('../overlay/pob-bridge');
const { ClientLogWatcher } = require('../overlay/client-log');
const { isPoe2KeyBoundInIni, resolveEffectivePriceCheckHotkey } = require('../overlay/wasd-guard');
const { parseVerisiumLine, scanClientLogForVerisium } = require('../overlay/verisium-tracker');

const ROOT = path.resolve(__dirname, '..');

function makeTempDir(t, prefix = 'poe2-pub-rc11-') {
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
        Connection: 'close',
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

function decodeTradeUrlQuery(url) {
  const m = String(url || '').match(/\/trade2\/search\/poe2\/[^/]+\/([A-Za-z0-9_-]+)$/);
  if (!m) return null;
  const b64 = m[1].replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
  const buf = Buffer.from(b64 + pad, 'base64');
  return JSON.parse(zlib.gunzipSync(buf).toString('utf8'));
}

test('RC11 Sol P1-03: ClientLogWatcher detects full 256-byte header divergence and post-disappearance same-path replacement', async (t) => {
  const dir = makeTempDir(t);
  const logPath = path.join(dir, 'Client.txt');
  const sharedPrefix = '2026/12/22 10:00:00 12345678 [INFO Client 1] : Booting PoE 2 Session Header Padding AAAAAAAA ';
  const file1 = `${sharedPrefix}SESSION_ALPHA_TAIL\n2026/12/22 10:00:01 12345679 [INFO Client 1] : CharAlpha (Huntress) is now level 30\n`;
  const file2 = `${sharedPrefix}SESSION_BETA_DIFFERENT_TAIL_BEYOND_48_BYTES\n2026/12/22 10:05:00 22345679 [INFO Client 2] : You have entered The Ardura Caravan.\n`;
  fs.writeFileSync(logPath, file1, 'utf8');

  const watcher = new ClientLogWatcher(logPath);
  watcher._resolveFilePath = async () => (fs.existsSync(logPath) ? logPath : null);
  const resets = [];
  watcher.on('character-reset', (ev) => resets.push(ev));
  try {
    await watcher.start();
    assert.equal(watcher.character?.name, 'CharAlpha');

    // 1. Replace with same >48-byte prefix but different tail within 256-byte header -> must detect replacement!
    fs.writeFileSync(logPath, file2, 'utf8');
    await watcher._poll();
    assert.ok(resets.some((r) => r?.reason === 'replaced'), `Expected replaced reset, got ${JSON.stringify(resets)}`);
    assert.equal(watcher.character, null);

    // 2. Re-establish character, delete file temporarily, then recreate at same path with new header/inode -> must reset!
    const file3 = '2026/12/22 10:10:00 32345679 [INFO Client 3] : CharGamma (Witch) is now level 40\n';
    fs.writeFileSync(logPath, file3, 'utf8');
    await watcher._poll();
    assert.equal(watcher.character?.name, 'CharGamma');

    fs.unlinkSync(logPath);
    await watcher._poll();
    const file4 = '2026/12/22 10:20:00 42345679 [INFO Client 4] : You have entered Clearfell.\n';
    fs.writeFileSync(logPath, file4, 'utf8');
    await watcher._poll();
    assert.equal(watcher.character, null, 'Post-disappearance replacement at same path must reset previous character');
  } finally {
    watcher.stop();
  }
});

test('RC11 Sol P1-02 & P2-27: ClientLog tags deferred pre-verification events and Verisium requires strict Client.txt envelope', async (t) => {
  const dir = makeTempDir(t);
  const logPath = path.join(dir, 'Client.txt');
  fs.writeFileSync(logPath, '2026/12/22 10:00:00 100 [INFO Client 1] : You have entered Clearfell.\n', 'utf8');

  const watcher = new ClientLogWatcher(logPath);
  const questEvents = [];
  watcher.on('quest-progress', (ev) => questEvents.push(ev));
  try {
    await watcher.start();
    // Append a reward event BEFORE a character level-up in the SAME chunk -> reward must carry unverifiedCharacter: true!
    fs.appendFileSync(logPath, [
      '2026/12/22 10:01:00 101 [INFO Client 1] : You have received 2 Passive Skill Points.',
      '2026/12/22 10:01:05 102 [INFO Client 1] : LaterHero (Huntress) is now level 12',
      '',
    ].join('\n'), 'utf8');
    await watcher._poll();
    assert.equal(watcher.character?.name, 'LaterHero');
    const preReward = questEvents.find((e) => e.kind === 'reward-prompt' || e.kind === 'reward');
    assert.ok(preReward, 'Expected pre-verification reward event to emit');
    assert.equal(preReward.unverifiedCharacter, true, 'Reward logged BEFORE character confirmation in same chunk must be tagged unverifiedCharacter: true');
  } finally {
    watcher.stop();
  }

  // Sol P2-27 + RC12 P3-02: Strict envelope rejects forged chat lines AND accepts authentic Client.txt Verisium NPC lines
  const authenticLine = '2026/12/22 10:00:00 100 [INFO Client 1] : Farrow: That will do. Take this, exile. You have earned it.';
  const authenticZone = '2026/12/22 09:59:50 99 [INFO Client 1] : You have entered The Grim Tangle.';
  const forgedChat = '2026/12/22 10:00:00 100 [INFO Client 1] #GlobalPlayer: Farrow: That will do. Take this, exile.';
  assert.equal(parseVerisiumLine(forgedChat), null, 'Forged global chat line must NOT parse as Farrow NPC dialogue');
  const forgedWhisper = '2026/12/22 10:00:00 100 [INFO Client 1] @From Troll: You have entered The Grim Tangle.';
  assert.equal(parseVerisiumLine(forgedWhisper), null, 'Forged whisper line must NOT parse as zone entry');
  const forgedNoEnvelope = 'Farrow: That will do. Take this, exile.';
  assert.equal(parseVerisiumLine(forgedNoEnvelope), null, 'Envelope-less line must NOT parse as Verisium dialogue');

  const scanLogForged = path.join(dir, 'VerisiumScanForged.txt');
  fs.writeFileSync(scanLogForged, `${forgedChat}\n${forgedWhisper}\n`, 'utf8');
  const scanResForged = await scanClientLogForVerisium(scanLogForged);
  assert.equal(Object.keys(scanResForged.detected || {}).length, 0, 'Forged chat lines must detect zero Verisium entries');

  const scanLogValid = path.join(dir, 'VerisiumScanValid.txt');
  fs.writeFileSync(
    scanLogValid,
    [
      '2026/12/22 09:59:00 90 [INFO Client 1] : ValidHero (Huntress) is now level 12',
      authenticZone,
      "2026/12/22 10:00:00 100 [INFO Client 1] Farrow: That's it! The last one! The vault should be open now!",
    ].join('\n'),
    'utf8'
  );
  const scanResValid = await scanClientLogForVerisium(scanLogValid);
  assert.equal(scanResValid.detected?.v_a1_grim_tangle?.status, 'auto', 'Authentic Farrow Runestone dialogue in The Grim Tangle must be detected as auto');
});

test('RC11 Opus P2-4 & Sol P2-01: WASD F2 guard reads [WASD_ACTION_KEYS] and reverts auto-saved F2 if bound in game', () => {
  const iniWasdF2 = [
    '[GENERAL]',
    'user_input_mode=wasd',
    '[ACTION_KEYS]',
    'use_bound_skill1=81',
    '[WASD_ACTION_KEYS]',
    'use_bound_skill2=113',
  ].join('\n');
  assert.equal(isPoe2KeyBoundInIni(iniWasdF2, 'F2'), true, 'Must detect F2 (113) inside [WASD_ACTION_KEYS] when WASD mode is active');

  // If WASD mode is active and [WASD_ACTION_KEYS] does NOT bind F2 (even if inactive [ACTION_KEYS] does), F2 is free
  const iniWasdFree = [
    '[GENERAL]',
    'user_input_mode=wasd',
    '[ACTION_KEYS]',
    'use_bound_skill1=113',
    '[WASD_ACTION_KEYS]',
    'use_bound_skill1=81',
  ].join('\n');
  assert.equal(isPoe2KeyBoundInIni(iniWasdFree, 'F2'), false, 'Inactive [ACTION_KEYS] F2 binding must not block when [WASD_ACTION_KEYS] is active and free');

  // Previously auto-saved F2 (customized=false) reverts back to Ctrl+D when F2 becomes bound in-game!
  assert.equal(
    resolveEffectivePriceCheckHotkey({ wasdDetected: true, savedHotkey: 'F2', customized: false, f2BoundInGame: true }),
    'CommandOrControl+D',
    'Previously auto-saved F2 must revert to CommandOrControl+D if bound in game'
  );
  // Explicitly user-customized F2 is respected
  assert.equal(
    resolveEffectivePriceCheckHotkey({ wasdDetected: true, savedHotkey: 'F2', customized: true, f2BoundInGame: true }),
    'F2'
  );
});

test('RC11 Sol P1-07, P2-05, P2-06, P2-22, P2-26 & Opus P3-2/P3-3: XML validation, empty ItemSet, canonical res thresholds, explicit trade mods, Unique roll/variant warnings, conservative budgets', () => {
  // 1. Sol P2-05: Malformed XML rejected; explicitly empty active ItemSet does NOT inherit ItemSet 1
  assert.equal(isPob2BuildXml('<PathOfBuilding2><Build level="80"><Unclosed></PathOfBuilding2>'), false);
  assert.equal(isPob2BuildXml('<PathOfBuilding2><Build level="80"/></PathOfBuilding2><Extra/>'), false);
  assert.equal(isPob2BuildXml('<PathOfBuilding2><Build level="80"/><Items><Item id="1"></Items></Item></PathOfBuilding2>'), false);

  const emptyActiveSetXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="75" className="Witch" ascendClassName="Infernalist"/>
  <Items activeItemSet="2">
    <Item id="1">Rarity: RARE\nOld Ring\nSapphire Ring\n--------\n+30% to Cold Resistance\n</Item>
    <ItemSet id="1"><Slot name="Ring 1" itemId="1"/></ItemSet>
    <ItemSet id="2"></ItemSet>
  </Items>
</PathOfBuilding2>`;
  assert.equal(isPob2BuildXml(emptyActiveSetXml), true);
  const parsedEmpty = parsePobXml(emptyActiveSetXml);
  assert.equal(Object.keys(parsedEmpty.equipped || {}).length, 0, 'Empty active ItemSet 2 must NOT inherit Ring 1 from ItemSet 1');

  const selfClosingActiveSetXml = emptyActiveSetXml.replace('<ItemSet id="2"></ItemSet>', '<ItemSet id="2"/>');
  const parsedSelfClosing = parsePobXml(selfClosingActiveSetXml);
  assert.equal(Object.keys(parsedSelfClosing.equipped || {}).length, 0, 'Self-closing active ItemSet 2 must NOT inherit Ring 1 from ItemSet 1');

  // 2. Opus P3-2 / Sol P2-06: Canonical Lua resistance thresholds across pob-parser.js, pob_worker.lua, and build-advisor.js
  assert.deepEqual(CANONICAL_ACT_RESISTANCE_LEVEL_THRESHOLDS, [17, 32, 45, 55, 61, 66]);
  assert.equal(getEffectiveActResistances({ level: 31 }).actPenalty, -10);
  assert.equal(getEffectiveActResistances({ level: 32 }).actPenalty, -20);
  assert.equal(getEffectiveActResistances({ level: 45 }).actPenalty, -30);
  assert.equal(getEffectiveActResistances({ level: 55 }).actPenalty, -40);
  assert.equal(getEffectiveActResistances({ level: 61 }).actPenalty, -50);
  assert.equal(getEffectiveActResistances({ level: 66 }).actPenalty, -60);
  const advisorSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'build-advisor.js'), 'utf8');
  assert.ok(advisorSrc.includes('[17, 32, 45, 55, 61, 66]'), 'build-advisor.js must share canonical Lua thresholds');

  // 3. Sol P1-07: Explicit "+# to Armour" template (min 50) must emit an explicit stat filter (NEVER swallowed by total equipment Armour!)
  //    AND an unmapped explicit template "+# to Evasion Rating" without statsIndex must remain unresolved (NEVER falsely marked resolved!)
  const qArmour = buildUpgradeTradeQuery({
    category: 'armour.chest',
    title: '300+ Armour Chest',
    targetMods: [{ template: '+# to Armour', min: 50 }],
    statsIndex: null,
  });
  assert.ok(
    qArmour.query.stats[0].filters.some((f) => f.value?.min === 50) || qArmour.unresolvedTargetMods.includes('+# to Armour'),
    '+# to Armour must either emit an explicit stat filter or remain unresolved — NEVER swallowed by equipment_filters.ar'
  );
  const qExplicitId = buildUpgradeTradeQuery({
    category: 'armour.chest',
    title: '300+ Armour Chest',
    targetMods: [{ template: '+# to local Armour (custom)', min: 50 }],
    statsIndex: null,
  });
  assert.equal(qExplicitId.resolvedModCount, 0, 'Unmapped explicit # Armour template must NOT be falsely marked resolved by total equipment Armour');
  assert.ok(qExplicitId.unresolvedTargetMods.includes('+# to local Armour (custom)'));

  // Phys DPS max must NOT satisfy Total DPS max!
  const qDpsMax = buildUpgradeTradeQuery({
    category: 'weapon.bow',
    title: 'Bow',
    equipmentFilters: { pdps: { min: 200, max: 400 } },
    targetMods: [{ template: 'dps', max: 400 }],
    statsIndex: null,
  });
  assert.equal(qDpsMax.resolvedModCount, 0, 'Phys DPS max must NOT cover Total DPS max');

  // 4. Opus P3-3 & Sol P2-26: Unique roll thresholds, null bounds, and title-only variants
  const qNullBounds = buildUpgradeTradeQuery({
    uniqueName: 'Headhunter',
    targetMods: [{ template: 'Steal monster modifiers', min: null, max: null }],
  });
  assert.equal(qNullBounds.unresolvedTargetMods.length, 0, 'Null min/max bounds must NOT trigger false Unique roll warnings');

  const qThreshold = buildUpgradeTradeQuery({
    uniqueName: 'Ghostwrithe',
    targetStats: ['at least 120 maximum Energy Shield'],
  });
  assert.equal(qThreshold.unresolvedTargetMods.length, 1, 'Threshold wording ("at least 120 ...") must flag unresolved roll warning');

  const qTitleVariant = buildUpgradeTradeQuery({
    uniqueName: 'Headhunter',
    title: 'Corrupted Foil Headhunter',
  });
  assert.ok(qTitleVariant.unresolvedTargetMods.length >= 2, 'Title-only Corrupted & Foil variant words must be flagged as unresolved');

  // 5. Sol P2-22: Conservative fractional budget conversion
  const capRegal = parseBudgetToTradeCap('1 regal', 100, { regal: 0.15 });
  assert.equal(capRegal.maxExalted, 0.15);
  assert.equal(capRegal.maxAmount, 0);
  assert.equal(capRegal.insufficientForTradeCap, true);
  const normRegal = normalizeShoppingItemPrice({ item: {}, key: 'A', itemCount: 1, budgetCap: capRegal, divineExaltedRate: 100 });
  assert.equal(normRegal.insufficientBudget, true);

  const capVaal = parseBudgetToTradeCap('10 vaal', 100, { vaal: 0.56 });
  assert.equal(capVaal.maxExalted, 5.6);
  assert.equal(capVaal.maxAmount, 5, '10 Vaal @ 0.56 ex = 5.6 ex must floor to 5 ex cap, NOT round up to 6 ex');

  const capMir = parseBudgetToTradeCap('1 mirror', 100, { mirror: 30126 });
  assert.equal(capMir.maxExalted, 30126);
  assert.equal(capMir.maxAmount, 301.2, '30126 ex @ 100 ex/div must floor to 301.2 div, NOT round up to 301.3 div');
});

test('RC11 Sol P1-06, Opus P3-7/P3-8, Sol P2-11 & P2-12: Pob2Bridge watermark timestamps, exactGoalState skill diff, and Dream finalized answer dedup', (t) => {
  const dir = makeTempDir(t);
  const bridge = new Pob2Bridge({ userDataDir: dir });

  // 1. Sol P1-06: Same rev + same text with advancing answeredAtMs must persist updated answeredAtMs watermark!
  bridge.saveCharacterMemory('Hero', {
    upsertLocalAgentMessage: { role: 'assistant', text: 'Same text', questionId: 'q_ts', answerRevision: 2, answeredAt: '2026-12-22T01:00:00Z' },
  });
  const afterLaterTs = bridge.saveCharacterMemory('Hero', {
    upsertLocalAgentMessage: { role: 'assistant', text: 'Same text', questionId: 'q_ts', answerRevision: 2, answeredAt: '2026-12-22T03:00:00Z' },
  });
  assert.equal(afterLaterTs.deliveredAnswerRevisions.q_ts.answeredAtMs, Date.parse('2026-12-22T03:00:00Z'));

  // 2. Opus P3-7 / P3-8 / Sol P2-11: real goalUpdate (exactGoalState) changing ONLY mustKeep protects 'skill' without dropping unrelated 'economy' Dream update!
  const startMem = bridge.saveCharacterMemory('GoalHero', {
    coreProfile: { archetype: 'Ranger', mustKeep: 'Spark', economyMode: 'Trade', keepSkills: '' },
    playstyle: { farmingGoal: 'balanced', budget: '1-5 div' },
    decisions: [
      { id: 'dec_eco', topic: 'economy', statement: 'Old budget plan', status: 'active', source: 'dream' },
      { id: 'dec_sk', topic: 'skill', statement: 'Keep Spark', status: 'active', source: 'dream' },
    ],
  });
  const dreamStartTs = startMem.updatedAt;
  const updatedGoal = bridge.saveCharacterMemory('GoalHero', {
    goalUpdate: {
      source: 'coach',
      expected: {
        coreProfile: startMem.coreProfile,
        playstyle: startMem.playstyle,
        decisions: startMem.decisions,
      },
      coreProfilePatch: { mustKeep: 'Lightning Spear' },
    },
  });
  assert.equal(updatedGoal.goalChange?.applied, true, 'Real goalUpdate via exactGoalState must apply cleanly');
  const afterDream = bridge.saveCharacterMemory('GoalHero', {
    isDreamConsolidation: true,
    expectedMemoryUpdatedAt: dreamStartTs,
    decisions: [
      { id: 'dec_eco', topic: 'economy', statement: 'Updated budget plan', status: 'active', source: 'dream' },
      { id: 'dec_sk', topic: 'skill', statement: 'Stale dream opposing Lightning Spear', status: 'active', source: 'dream' },
    ],
  });
  assert.ok(afterDream.decisions.some((d) => d.id === 'dec_eco' && d.statement === 'Updated budget plan'), 'Unmutated economy Dream update must NOT be discarded');
  assert.ok(!afterDream.decisions.some((d) => d.statement === 'Stale dream opposing Lightning Spear'), 'Mutated skill topic via exactGoalState must be protected');

  // 3. Sol P2-12: Dream consolidation must NEVER duplicate a finalized answer across both chatMessages and chatArchive!
  const preDream = bridge.saveCharacterMemory('DreamHero', {
    chatMessages: [
      { role: 'user', text: 'Question 1', at: '2026-12-22T01:00:00Z' },
      { role: 'assistant', text: 'Waiting...', questionId: 'q_dup', pendingLocalAgent: true, at: '2026-12-22T01:00:01Z' },
    ],
  });
  // Answer finalizes on disk while Dream is running
  bridge.saveCharacterMemory('DreamHero', {
    upsertLocalAgentMessage: { role: 'assistant', text: 'Final Answer!', questionId: 'q_dup', answerRevision: 1, answeredAt: '2026-12-22T01:01:00Z' },
  });
  // Dream commits with q_dup accidentally present in BOTH incoming chatMessages and chatArchive
  const afterDreamDup = bridge.saveCharacterMemory('DreamHero', {
    isDreamConsolidation: true,
    expectedMemoryUpdatedAt: preDream.updatedAt,
    chatMessages: [
      { role: 'assistant', text: 'Final Answer!', questionId: 'q_dup', pendingLocalAgent: false, answerRevision: 1, at: '2026-12-22T01:01:00Z' },
    ],
    chatArchive: [
      { role: 'user', text: 'Question 1', at: '2026-12-22T01:00:00Z' },
      { role: 'assistant', text: 'Final Answer!', questionId: 'q_dup', pendingLocalAgent: false, answerRevision: 1, at: '2026-12-22T01:01:00Z' },
    ],
  });
  const inActive = afterDreamDup.chatMessages.filter((m) => m.questionId === 'q_dup').length;
  const inArchive = afterDreamDup.chatArchive.filter((m) => m.questionId === 'q_dup').length;
  assert.equal(inActive + inArchive, 1, `Finalized answer q_dup must appear exactly once across active+archive (got active=${inActive}, archive=${inArchive})`);
});

test('RC11 Sol P2-13, P2-14, P2-15, P2-16, P2-17, P2-18, Opus P3-1/P3-4 & Sol P2-21: KB, AgentInbox, AI JSON/CI, and Config routing', (t) => {
  const dir = makeTempDir(t);

  // 1. Sol P2-13 & P2-14: KB resistance readiness deferral + monotonic revision protection
  const kbDir = path.join(dir, 'kb');
  const notesPath = path.join(dir, 'personal_notes.md');
  fs.mkdirSync(kbDir, { recursive: true });
  fs.writeFileSync(path.join(kbDir, 'manifest.json'), JSON.stringify({ patch_tag: 'poe2-1.0', files: ['act1.md'] }), 'utf8');
  fs.writeFileSync(path.join(kbDir, 'act1.md'), '# Act 1\n\n## Beira of the Rotten Pack\n- **Zone:** Clearfell\nDefeating Beira grants +10% permanent Cold Resistance in Clearfell.\n', 'utf8');
  const kb = new KnowledgeBase(kbDir, notesPath);
  const beiraHits = kb.selectAutoAnswerHits('What cold resistance is recommended for Beira of the Rotten Pack in Clearfell?', { zone: 'Clearfell' });
  assert.equal(beiraHits.length, 0, 'Recommended resistance readiness question must defer to AI instead of returning buff lore');

  kb.publishEntry({ title: 'My Answer', body: 'Corrected Rev 2 answer', sourceQuestionId: 'q_mono', answerRevision: 2 });
  kb.publishEntry({ title: 'My Answer', body: 'Stale Rev 1 answer', sourceQuestionId: 'q_mono', answerRevision: 1 });
  const monoEntries = kb.listAll().filter((e) => e.sourceFile === 'personal_notes.md' && e.heading === 'My Answer');
  assert.equal(monoEntries.length, 1);
  assert.match(monoEntries[0].body, /Corrected Rev 2 answer/, 'Older revision must NOT downgrade newer KB note');

  // 2. Sol P2-15, P2-16 & P3: AgentInbox historical route persistence, unknown question rejection, embedded ID mismatch, uppercase extension
  const inboxDir1 = path.join(dir, 'inbox1');
  const inboxDir2 = path.join(dir, 'inbox2');
  const inbox1 = new AgentInboxManager({ dataDir: dir, inboxDir: inboxDir1 });
  const q1 = inbox1.createQuestion({ feature: 'askAi', question: 'Old folder question' });
  inbox1.configure({ inboxDir: inboxDir2 });
  // Restart a fresh AgentInboxManager pointing to inboxDir2 -> historical route for inboxDir1 must survive restart!
  const inbox2 = new AgentInboxManager({ dataDir: dir, inboxDir: inboxDir2 });
  assert.throws(() => inbox2.recordAnswer('q_does_not_exist', { answer: 'hi' }), (err) => err?.code === 'UNKNOWN_QUESTION_ID');
  // Mismatched embedded questionId in JSON file must be rejected!
  const q2 = inbox2.createQuestion({ feature: 'askAi', question: 'Second question' });
  fs.writeFileSync(path.join(inboxDir1, 'answers', `${q1.id}.JSON`), JSON.stringify({ questionId: q2.id, answer: 'Wrong ID payload' }), 'utf8');
  inbox2.scanAnswersFolder();
  assert.equal(inbox2.getQuestion(q1.id).status, 'open', 'Mismatched embedded JSON questionId must be rejected');
  assert.equal(inbox2.getQuestion(q2.id).status, 'open', 'Mismatched file must not pollute q2 either');
  // Matching embedded ID with uppercase .JSON extension in OLD historical folder must be discovered & delivered!
  fs.writeFileSync(path.join(inboxDir1, 'answers', `${q1.id}.JSON`), JSON.stringify({ questionId: q1.id, answer: 'Historical folder uppercase JSON answer' }), 'utf8');
  inbox2.scanAnswersFolder();
  assert.equal(inbox2.getQuestion(q1.id).status, 'answered');
  assert.equal(inbox2.getQuestion(q1.id).answer.answer, 'Historical folder uppercase JSON answer');

  // 3. Sol P2-17: Prose-prefixed valid Coach JSON with nested arrays accepted; truncated prose-prefixed object caught!
  const validCoachWithNested = 'Sure, here is the plan:\n{"answer":"Keep Spark","clarifyingQuestions":[{"question":"Budget?"}],"simRequests":[{"kind":"query","queryType":"stats"}]}';
  const parsedCoach = parseStructuredCoachJson(validCoachWithNested);
  assert.ok(parsedCoach && parsedCoach.answer === 'Keep Spark', 'Valid prose-prefixed Coach JSON with nested arrays must parse cleanly');
  assert.equal(parsedCoach.simRequests.length, 1);
  const malformedSimCoach = '{"answer":"Ok","simRequests":[{"kind":"bogus"},{"kind":"item"}]}';
  const parsedFiltered = parseStructuredCoachJson(malformedSimCoach);
  assert.equal(parsedFiltered.simRequests.length, 0, 'Malformed simRequests must be filtered out');
  assert.equal(looksLikeMalformedStructuredJson('Here is my answer: {"answer":"cut off mid-way'), true, 'Truncated prose-prefixed object must be detected as malformed JSON');

  // 4. Opus P3-4 & Sol P2-18: CI prose guard per-clause enforcement
  assert.equal(isForbiddenCiLifeProse('Socket a Body Rune into your Wand. Buy Body Runes for your Helmet.'), true, 'Weapon Body Rune sentence must NOT exempt Helmet Body Rune sentence');
  assert.equal(isForbiddenCiLifeProse('Stop using life flasks.'), false, 'Advising to stop using life flasks on CI must be allowed');
  assert.equal(isForbiddenCiLifeProse('Not stacking life is a mistake.'), true, 'Double-negative life recommendation must be blocked on CI');

  // 5. Opus P3-1 & Sol P2-21: OpenAI ft: models stay OpenAI; legacy unbound Ollama alias binds to Ollama across provider switch
  const cfgPath = path.join(dir, 'settings.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    aiMode: 'api',
    aiProvider: 'ollama',
    aiModels: { openai: 'ft:gpt-4o-mini:acme::abc123', ollama: 'llama3.2' },
    aiFeatureOverrides: {
      askAi: { model: 'llama3.2' },
      buildCoach: { provider: 'openai', model: 'ft:gpt-4o-mini:acme::abc123' },
    },
  }), 'utf8');
  const cfg = loadConfig(cfgPath);
  assert.equal(cfg.aiModels.openai, 'ft:gpt-4o-mini:acme::abc123', 'OpenAI ft: fine-tuned model must NOT be misclassified as Ollama');
  assert.equal(resolveFeatureAi({ ...cfg, aiProvider: 'openai' }, 'buildCoach').model, 'ft:gpt-4o-mini:acme::abc123', 'OpenAI ft: fine-tuned override must resolve on OpenAI');
  assert.equal(cfg.aiFeatureOverrides.askAi.provider, 'ollama', 'Legacy unbound llama3.2 override must bind to ollama');
  // Switching global provider to openai must NOT leak llama3.2 into OpenAI!
  cfg.aiProvider = 'openai';
  const resolvedOpenAi = resolveFeatureAi(cfg, 'askAi');
  assert.equal(resolvedOpenAi.provider, 'openai');
  assert.notEqual(resolvedOpenAi.model, 'llama3.2', 'Switching global provider to OpenAI must never select Ollama llama3.2');
});

test('RC11 Opus P2-2, Sol P2-19, P2-22, P2-23, P2-24, P2-25 & Sol P3: Hub settingsRevision stability, Trade fallback URL stats, additive parens & open-ended costs, dual-ring Unique, unverified currency, UNC validation', async (t) => {
  const dir = makeTempDir(t);

  // 1. Sol P2-25: CurrencyRatesClient preserves primary currency & null exaltedValue when conversion is unverified
  const curClient = new CurrencyRatesClient(path.join(dir, 'cur_cache'), {
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({
        core: { primary: 'divine', rates: {} },
        lines: [{ id: 'hh', name: 'Headhunter', primaryValue: 1.5, detailsId: 'headhunter' }],
      }),
    }),
  });
  const catRes = await curClient.getCategory('Standard', 'UniqueAccessory');
  assert.equal(catRes.exaltedConversionVerified, false);
  assert.equal(catRes.rates[0].exaltedValue, null, 'Unverified Divine price must NOT be converted 1:1 into Exalted');
  assert.equal(catRes.rates[0].primaryValue, 1.5);
  assert.equal(catRes.rates[0].primaryCurrency, 'divine');
  assert.equal(catRes.rates[0].divineValue, 1.5);

  // 2. Sol P2-23: buildTradeSearchUrl preserves stat filters when passed prebuiltQuery / statsIndex
  const statsIndex = {
    byExactText: new Map([['+#% to fire resistance', [{ id: 'explicit.stat_3372524247', text: '+#% to Fire Resistance' }]]]),
    entries: [{ id: 'explicit.stat_3372524247', text: '+#% to Fire Resistance', lower: '+#% to fire resistance', type: 'explicit' }],
  };
  const prebuilt = buildUpgradeTradeQuery({
    category: 'armour.boots',
    title: 'Fire Res Boots',
    targetMods: [{ template: '+#% to Fire Resistance', min: 35 }],
    maxPrice: 50,
    priceCurrency: 'exalted',
    statsIndex,
  });
  assert.equal(prebuilt.unresolvedTargetMods.length, 0);
  const fallbackUrl = buildTradeSearchUrl({ league: 'Standard', prebuiltQuery: prebuilt });
  const decoded = decodeTradeUrlQuery(fallbackUrl);
  assert.ok(decoded?.stats?.[0]?.filters?.some((f) => f.id === 'explicit.stat_3372524247' && f.value?.min === 35), 'Fallback Trade URL must preserve prebuilt stat filters');

  // 3. Hub server checks: settingsRevision stability, UNC validation on BOTH endpoints, 404 unknown questionId, Goal Triage budget & Ring 2 Unique
  const { server, agentInbox } = createLocalHubServer({
    dataDir: dir,
    watchAnswers: false,
    currencyClient: {
      getCategory: async () => ({ divineExaltedRate: 100, exaltedConversionVerified: true, rates: [] }),
      getRates: async () => ({ divineExaltedRate: 100, exaltedConversionVerified: true, rates: [] }),
    },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { agentInbox.stopWatching(); server.closeAllConnections?.(); return new Promise((r) => server.close(r)); });
  const port = server.address().port;

  // UNC rejection on BOTH /api/settings and /api/agent/config
  const unc1 = await httpJson(port, 'POST', '/api/settings', { agentInboxDir: '\\\\server\\share\\inbox' });
  assert.equal(unc1.status, 400);
  const unc2 = await httpJson(port, 'POST', '/api/agent/config', { agentInboxDir: '\\\\server\\share\\inbox' });
  assert.equal(unc2.status, 400);

  // Unknown questionId returns 404 UNKNOWN_QUESTION_ID
  const unk = await httpJson(port, 'POST', '/api/agent/questions/q_missing_999/answer', { answer: 'test' });
  assert.equal(unk.status, 404);
  assert.equal(unk.body.code, 'UNKNOWN_QUESTION_ID');

  // Goal Triage: Sol P2-22 (additive parens 100 ex + (50 ex crafting) = 150 ex > 100 ex; uncapped 90+ ex rejected)
  // AND Sol P2-24 (2nd Ventor's Gamble for Ring 2 allowed when Ring 1 has 1st; Corrupted Trampletoe allowed for Boots!)
  const build = {
    characterName: 'DualRingHero',
    level: 85,
    className: 'Ranger',
    mainSkillName: 'Lightning Spear',
    stats: { life: 2200, energyShield: 200, fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 0 },
    equipped: {
      'Ring 1': { name: "Ventor's Gamble", baseType: 'Gold Ring', rarity: 'Unique' },
      Boots: { name: 'Trampletoe', baseType: 'Trimmed Greaves', rarity: 'Unique', corrupted: false },
    },
  };
  const triage = await httpJson(port, 'POST', '/api/build/goal-triage', {
    goal: 'budget',
    budgetText: '100 ex',
    build,
    shopperPlan: {
      recommendedOption: 'A',
      staleAfterBuildUpdate: false,
      shoppingOptions: {
        A: { title: 'Additive Craft Boots', totalEstimatedCost: '100 ex + (50 ex crafting)', items: [{ slot: 'Boots', title: 'Additive Craft Boots', estimatedCost: '100 ex + (50 ex crafting)' }] },
        B: { title: 'Open-Ended Ring', totalEstimatedCost: '90+ ex', items: [{ slot: 'Ring 2', title: 'Open-Ended Ring', estimatedCost: '90+ ex' }] },
        C: { title: "Second Ventor's Gamble (Ring 2)", totalEstimatedCost: '60 ex', items: [{ slot: 'Ring 2', uniqueName: "Ventor's Gamble", title: "Ventor's Gamble", estimatedCost: '60 ex' }] },
      },
    },
  });
  assert.equal(triage.status, 200);
  const recTitles = (triage.body.recommendations || []).map((r) => r.title);
  assert.equal(recTitles.some((x) => /Additive Craft Boots/i.test(x)), false, '100 ex + (50 ex crafting) = 150 ex must exceed 100 ex budget');
  assert.equal(recTitles.some((x) => /Open-Ended Ring/i.test(x)), false, 'Uncapped 90+ ex cost must NOT pass finite 100 ex budget');
  assert.equal(recTitles.some((x) => /Ventor's Gamble/i.test(x)), true, "2nd Ventor's Gamble in Ring 2 must NOT be blocked by Ring 1");

  const triageVariant = await httpJson(port, 'POST', '/api/build/goal-triage', {
    goal: 'budget',
    budgetText: '100 ex',
    build,
    shopperPlan: {
      recommendedOption: 'A',
      staleAfterBuildUpdate: false,
      shoppingOptions: {
        A: { title: 'Corrupted Trampletoe Upgrade', totalEstimatedCost: '80 ex', items: [{ slot: 'Boots', uniqueName: 'Trampletoe', title: 'Corrupted Trampletoe', estimatedCost: '80 ex' }] },
        B: { title: 'Duplicate Plain Trampletoe', totalEstimatedCost: '40 ex', items: [{ slot: 'Boots', uniqueName: 'Trampletoe', title: 'Trampletoe', estimatedCost: '40 ex' }] },
      },
    },
  });
  assert.equal(triageVariant.status, 200);
  const varTitles = (triageVariant.body.recommendations || []).map((r) => r.title);
  assert.equal(varTitles.some((x) => /Corrupted Trampletoe/i.test(x)), true, 'Corrupted Trampletoe variant upgrade must NOT be blocked by uncorrupted Boots');
  assert.equal(varTitles.some((x) => /Duplicate Plain Trampletoe/i.test(x)), false, 'Identical uncorrupted Trampletoe in same Boots slot must still be blocked');

  // Public hygiene: CSP header present in index.html & no personal identifiers in shipped Public CSS or README
  const crypto = require('node:crypto');
  const html = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'index.html'), 'utf8');
  assert.match(html, /Content-Security-Policy/i);
  const css = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'styles.css'), 'utf8');
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const forbiddenWordHashes = new Set([
    '01d3c749b2185c1b86d6ec44bc3c3f849803f787d65532aa338ec5bc29043862',
    '43819fc638ff68a2fd7d1dc2b595461b6c4a46a7bb3444be722dc4c9036473c3',
  ]);
  for (const [label, content] of [['styles.css', css], ['README.md', readme]]) {
    const words = content.match(/[A-Za-z]{4,20}/g) || [];
    for (const w of words) {
      const h = crypto.createHash('sha256').update(w.toLowerCase()).digest('hex');
      assert.equal(forbiddenWordHashes.has(h), false, `Personal identifier must not appear in shipped Public ${label}`);
    }
  }
});

test('RC11 Opus P2-2 & Sol P2-19: Unrelated settings save mid-Coach-turn does NOT abort sim follow-up with 409 PROVIDER_CHANGED', async (t) => {
  const dir = makeTempDir(t);
  let aiStep = 0;
  const { server, agentInbox } = createLocalHubServer({
    dataDir: dir,
    watchAnswers: false,
    fetchImpl: async () => {
      aiStep += 1;
      if (aiStep === 1) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{ message: { content: JSON.stringify({ answer: '', simRequests: [{ kind: 'query', queryType: 'stats' }] }) }, finish_reason: 'stop' }],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ answer: 'Follow-up succeeded cleanly!' }) }, finish_reason: 'stop' }],
        }),
      };
    },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { agentInbox.stopWatching(); server.closeAllConnections?.(); return new Promise((r) => server.close(r)); });
  const port = server.address().port;

  // Switch to Ollama API mode
  const initCfg = await httpJson(port, 'POST', '/api/settings', { aiMode: 'api', aiProvider: 'ollama' });
  assert.equal(initCfg.status, 200);
  const revBefore = initCfg.body.settings.settingsRevision;

  // Round 0 mints simFollowupToken
  const r0 = await httpJson(port, 'POST', '/api/build/chat', {
    build: { characterName: 'CoachHero', level: 80, className: 'Witch', stats: { life: 2000 } },
    question: 'Check my defenses',
    simRound: 0,
  });
  assert.equal(r0.status, 200);
  assert.ok(r0.body.simFollowupToken);

  // Save unrelated non-AI settings (league & checkLocalKbFirst) + GET /api/settings mid-turn!
  const unrelatedSave = await httpJson(port, 'POST', '/api/settings', { poe2League: 'Standard', checkLocalKbFirst: false });
  assert.equal(unrelatedSave.status, 200);
  assert.equal(unrelatedSave.body.settings.settingsRevision, revBefore, 'Unrelated settings save must not bump settingsRevision');
  const getAfter = await httpJson(port, 'GET', '/api/settings');
  assert.equal(getAfter.body.settings.settingsRevision, revBefore, 'GET /api/settings must return authoritative settingsRevision');

  // Round 1 sim follow-up MUST succeed with HTTP 200 (not 409 PROVIDER_CHANGED!)
  const r1 = await httpJson(port, 'POST', '/api/build/chat', {
    build: { characterName: 'CoachHero', level: 80, className: 'Witch', stats: { life: 2000 } },
    question: 'Check my defenses',
    simRound: 1,
    isSimFollowup: true,
    simFollowupToken: r0.body.simFollowupToken,
    simulationResults: [{ kind: 'query', ok: true, summary: '2000 Life' }],
  });
  assert.equal(r1.status, 200, `Expected 200 after unrelated settings save, got ${r1.status}: ${JSON.stringify(r1.body)}`);
  assert.match(r1.body.answer || r1.body.reply || '', /Follow-up succeeded cleanly/);
});

test('RC11 Opus P1-1 / P2-1 / Sol P1-01 / P1-04 / P1-05 / P1-06 / P2-04 / P2-07 / P2-08 / P2-09 / P2-10 / P2-20: Main + Renderer + Lua behavioral contracts', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'main.js'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'app.js'), 'utf8');
  const advSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'build-advisor.js'), 'utf8');
  const luaSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'pob-headless', 'pob_worker.lua'), 'utf8');

  // Opus P1-1 / Sol P1-01: captureItemFromCursor unpacked cleanly at Ask & capture-now, renderer guards non-string itemText
  assert.ok(!mainSrc.includes('itemText = await captureItemFromCursor('), 'main.js must unpack { text, status } from captureItemFromCursor');
  assert.match(appSrc, /typeof state\.askAttachments\.itemText === 'string'/);
  assert.match(appSrc, /describeItemCopyFailure\(copyStatus\)/);

  // Opus P2-1 / P2-3 / Sol P1-02: identityConfirmed === false preserves autoCharacterUnverified, blocks auto credit, keeps manual checkboxes
  assert.match(appSrc, /state\.autoCharacterUnverified = ch\.identityConfirmed === false;/);
  assert.match(appSrc, /if \(ev\.unverifiedCharacter === true\) return;/);
  assert.match(appSrc, /function getManualCharKey\(\)/);
  assert.match(appSrc, /if \(!state\.autoCharacterUnverified && cur\?\.name && rank > 0/);
  assert.match(mainSrc, /const known = reason === 'path-changed' \? null\s*: \[autoCharacter, characterBefore\]\.find\(/, 'Only a different log file forgets the saved character');

  // Sol P1-04 / P1-05 / P2-04: Quick Gear requires saved.ok === true, Quick Skill & Target Guide fenced, pendingNoteOnly excluded
  assert.match(advSrc, /if \(saved\?\.ok !== true \|\| !saved\.build\)/);
  assert.match(advSrc, /let targetBuildSaveSeq = 0;/);
  assert.match(advSrc, /let quickSkillSaveSeq = 0;/);
  assert.match(advSrc, /pendingNoteOnly: true/);
  assert.match(advSrc, /\.filter\(\(sk\) => !sk\.pendingNoteOnly\)/);

  // Sol P1-06 / P2-07 / P2-08 / P2-09 / P2-10 / P2-20:
  assert.match(advSrc, /bState\.lastLabCalculatedScenarioKey = /);
  assert.match(advSrc, /bState\.emotionPrices\.league === league/);
  assert.match(advSrc, /targetSkillGroupIndex:/);
  assert.match(advSrc, /rollbackOptimisticCoachTurn/);
  assert.match(appSrc, /removeAskChatMessageByOptimisticId/);
  assert.match(mainSrc, /build\.source = 'pob2-paste';[\s\S]{0,120}build\.importSource = 'pob2-paste';/);
  assert.match(luaSrc, /originalSkillSelection = saveSkillSelectionState\(\)/);
  assert.match(luaSrc, /restoreSkillSelectionState\(originalSkillSelection, true\)/);
  // Which exported skill a support belongs to is checked with the real worker in v1327-rc14-build-planner.
  assert.match(luaSrc, /exportedByGroup\[/);
  assert.match(luaSrc, /target_skill_occurrence = target\.occurrence/);
});

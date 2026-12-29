'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const EventEmitter = require('node:events');
const childProcess = require('node:child_process');
require('./helpers/isolated-env');

const { AgentInboxManager } = require('../hub/agent-inbox');
const { KnowledgeBase, extractActNumbers } = require('../hub/kb');
const { loadConfig } = require('../hub/config');
const { CurrencyRatesClient } = require('../hub/currency');
const { isForbiddenCiLifeProse, parseStructuredCoachJson } = require('../hub/ai');
const {
  buildUpgradeTradeQuery,
  filterExpeditionRunesForBuild,
  getEffectiveActResistances,
  summarizeBuildForAi,
  parseBudgetToTradeCap,
} = require('../hub/pob-parser');
const { createLocalHubServer } = require('../hub/server');
const { mergeAdditionsIntoBuildJson } = require('../overlay/build-planner-export');
const { Pob2Bridge } = require('../overlay/pob-bridge');
const { ClientLogWatcher } = require('../overlay/client-log');

const ROOT = path.resolve(__dirname, '..');

test('RC9 AgentInbox + KB: newest sibling wins, POST correction increments answerRevision, survives restart, and replaces KB entry in place', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-rc9-inbox-'));
  try {
    const inboxDir = path.join(tmpDir, 'inbox');
    const answersDir = path.join(tmpDir, 'answers');
    const kbDir = path.join(tmpDir, 'kb');
    const notesPath = path.join(tmpDir, 'personal_notes.md');
    fs.mkdirSync(kbDir, { recursive: true });
    const kb = new KnowledgeBase(kbDir, notesPath);

    const mgr = new AgentInboxManager({ inboxDir, answersDir });
    const emitted = [];
    mgr.on('answer', (rec) => {
      emitted.push(rec);
      if (rec.saveToKb) {
        kb.publishEntry({
          title: rec.title,
          body: rec.answer,
          zone: rec.zone || '',
          tags: ['agent-answer'],
          sourceQuestionId: rec.questionId || '',
          answerRevision: rec.answerRevision || null,
        });
      }
    });

    const q = mgr.createQuestion({ question: 'How does Spirit work on bosses?', zone: 'Deshar' });
    const mdFile = path.join(answersDir, `${q.id}.md`);
    const jsonFile = path.join(answersDir, `${q.id}.json`);
    fs.writeFileSync(mdFile, 'Older markdown draft answer.', 'utf8');
    const olderTime = new Date(Date.now() - 10_000);
    fs.utimesSync(mdFile, olderTime, olderTime);
    fs.writeFileSync(jsonFile, JSON.stringify({
      questionId: q.id,
      title: 'Spirit Boss Note',
      answer: 'Newer JSON file answer.',
      saveToKb: true,
    }), 'utf8');

    mgr.scanAnswersFolder();
    assert.equal(emitted.length, 1, 'Dual sibling .md/.json files must emit only once (newest wins)');
    assert.equal(emitted[0].answer, 'Newer JSON file answer.');
    const rev1 = emitted[0].answerRevision;
    assert.ok(rev1 >= 1, 'Initial file answer must receive positive monotonic answerRevision');

    // Submit a newer POST correction -> increments answerRevision & replaces KB entry in place
    const postRec = mgr.recordAnswer(q.id, {
      title: 'Spirit Boss Note',
      answer: 'Corrected authoritative POST answer v2.',
      saveToKb: true,
    });
    assert.ok(postRec.answerRevision > rev1, 'POST correction must increment answerRevision');
    assert.equal(emitted.length, 2);

    const notesContent = fs.readFileSync(notesPath, 'utf8');
    assert.ok(notesContent.includes('Corrected authoritative POST answer v2.'), 'KB must contain updated answer');
    assert.equal(notesContent.includes('Newer JSON file answer.'), false, 'Superseded KB body must be replaced in place');

    // Restart AgentInboxManager and scan again -> older file must NOT overwrite newer POST correction!
    const mgr2 = new AgentInboxManager({ inboxDir, answersDir });
    const emittedAfterRestart = [];
    mgr2.on('answer', (rec) => emittedAfterRestart.push(rec));
    mgr2.scanAnswersFolder();
    assert.equal(emittedAfterRestart.length, 0, 'Older file in answers/ must not overwrite newer POST answer after restart');
    const stored = mgr2.getQuestion(q.id);
    assert.equal(stored.answer?.answer, 'Corrected authoritative POST answer v2.');
    assert.equal(stored.answerRevision, postRec.answerRevision);

    // Pob2Bridge monotonic SSE revision guard ignores stale lower-revision replay
    const bridge = new Pob2Bridge({ userDataDir: path.join(tmpDir, 'pob-data') });
    bridge.saveCharacterMemory('RevExile', {
      upsertLocalAgentMessage: { role: 'assistant', text: 'Corrected authoritative POST answer v2.', questionId: q.id, answerRevision: 2, at: '2026-12-22T01:02:00.000Z' },
    });
    bridge.saveCharacterMemory('RevExile', {
      upsertLocalAgentMessage: { role: 'assistant', text: 'Stale v1 replay', questionId: q.id, answerRevision: 1, at: '2026-12-22T01:01:00.000Z' },
      upsertLocalAgentMessageReplay: true,
    });
    const mem = bridge.loadCharacterMemory('RevExile');
    assert.equal(mem.chatMessages.some((m) => m.text === 'Stale v1 replay'), false, 'Lower-revision replay must NOT overwrite newer delivered revision');
    assert.equal(mem.chatMessages.some((m) => m.text === 'Corrected authoritative POST answer v2.'), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('RC9 Dream Consolidation: preserves concurrent BYOK + late Local Agent messages, strips transient fields, and narrows goal-change note pruning', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-rc9-dream-'));
  try {
    const bridge = new Pob2Bridge({ userDataDir: tmpDir });
    const charName = 'DreamConcurrencyExile';

    // Seed initial messages & notes
    bridge.saveCharacterMemory(charName, {
      chatMessages: [
        { role: 'user', text: 'Old Q1', at: '2026-12-22T01:00:00.000Z' },
        { role: 'assistant', text: 'Old A1', at: '2026-12-22T01:00:05.000Z' },
      ],
      playstyle: { waystoneTier: 'Campaign', tradeMode: 'both' },
      coreProfile: { intakeCompleted: true, targetContent: 'campaign', keepSkills: ['Lightning Spear'] },
      decisions: [
        { id: 'dec_def_1', topic: 'defense', statement: 'Cap Cold Resistance before Act 4.', status: 'active', source: 'dream' },
      ],
    });
    const beforeMem = bridge.loadCharacterMemory(charName);
    const snapKeys = (beforeMem.chatMessages || []).map((m) => `${m.role}|${m.at || ''}|${String(m.text || '').slice(0, 80)}`);

    // Concurrent BYOK Coach exchange + late Local Agent answer arrive on disk while Dream runs
    bridge.saveCharacterMemory(charName, {
      chatMessages: [
        ...beforeMem.chatMessages,
        { role: 'user', text: 'Concurrent BYOK Q2', at: '2026-12-22T01:01:00.000Z' },
        { role: 'assistant', text: 'Concurrent BYOK A2', at: '2026-12-22T01:01:05.000Z' },
      ],
    });
    bridge.saveCharacterMemory(charName, {
      upsertLocalAgentMessage: {
        role: 'assistant',
        text: 'Late Local Agent A3',
        at: '2026-12-22T01:01:10.000Z',
        questionId: 'q_late_1',
      },
    });

    // Commit Dream consolidation with dreamSnapshotKeys (archive old Q1/A1 only)
    bridge.saveCharacterMemory(charName, {
      chatMessages: [],
      chatArchive: [...beforeMem.chatMessages],
      summary: 'Consolidated old Q1/A1.',
      isDreamConsolidation: true,
      dreamSnapshotKeys: snapKeys,
      expectedChatClearGen: beforeMem.chatClearGen || 0,
    });

    const afterDream = bridge.loadCharacterMemory(charName);
    const activeTexts = (afterDream.chatMessages || []).map((m) => m.text);
    assert.ok(activeTexts.includes('Concurrent BYOK Q2'), 'Concurrent BYOK user message must survive Dream consolidation');
    assert.ok(activeTexts.includes('Concurrent BYOK A2'), 'Concurrent BYOK assistant answer must survive Dream consolidation');
    assert.ok(activeTexts.includes('Late Local Agent A3'), 'Late Local Agent answer must remain in active chat');
    assert.equal(
      (afterDream.chatArchive || []).some((m) => m.text === 'Late Local Agent A3'),
      false,
      'Late Local Agent answer must not be prematurely archived during Dream'
    );

    // Disk JSON must NOT leak transient fields
    const memFiles = fs.readdirSync(tmpDir, { recursive: true }).filter((f) => String(f).endsWith('.json'));
    const rawAll = memFiles.map((f) => fs.readFileSync(path.join(tmpDir, f), 'utf8')).join('\n');
    assert.equal(rawAll.includes('dreamSnapshotKeys'), false, 'Transient dreamSnapshotKeys must not be persisted to disk');
    assert.equal(rawAll.includes('expectedChatClearGen'), false, 'Transient expectedChatClearGen must not be persisted to disk');

    // Unrelated waystoneTier / tradeMode update must NOT wipe unrelated active decisions during Dream
    const beforeUnrelated = bridge.loadCharacterMemory(charName);
    bridge.saveCharacterMemory(charName, {
      playstyle: { waystoneTier: 'T15', tradeMode: 'whisper' },
    });
    bridge.saveCharacterMemory(charName, {
      isDreamConsolidation: true,
      expectedMemoryUpdatedAt: beforeUnrelated.updatedAt,
      decisions: [
        { id: 'dec_def_1', topic: 'defense', statement: 'Cap Cold Resistance before Act 4.', status: 'active', source: 'dream' },
        { id: 'dec_def_2', topic: 'defense', statement: 'Upgrade Boots for 30% Movement Speed.', status: 'active', source: 'dream' },
      ],
    });
    const afterUnrelated = bridge.loadCharacterMemory(charName);
    assert.ok(
      (afterUnrelated.decisions || []).some((d) => d.id === 'dec_def_2'),
      'Unrelated waystoneTier/tradeMode change must not block Dream notes'
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('RC9 ClientLogWatcher: log truncation resets character cleanly and rapid character verification re-emits current zone', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-rc9-log-'));
  const logPath = path.join(tmpDir, 'Client.txt');
  let watcher = null;
  try {
    fs.writeFileSync(
      logPath,
      [
        '2026/12/22 10:00:00 100 1 [INFO Client 1] : OldHero (Huntress) is now level 30',
        '2026/12/22 10:00:01 101 1 [INFO Client 1] : You have entered Deshar.',
        '',
      ].join('\n'),
      'utf8'
    );

    watcher = new ClientLogWatcher(logPath);
    const resets = [];
    const zones = [];
    watcher.on('character-reset', (payload) => resets.push(payload));
    watcher.on('zone', (z) => zones.push(z));

    await watcher.start();
    assert.equal(watcher.character?.name, 'OldHero');
    assert.equal(watcher.currentZone, 'Deshar');

    // Truncate same Client.txt (shorter content with new zone & no level-up line)
    fs.writeFileSync(logPath, '2026/12/22 10:05:00 10 1 [INFO Client 2] : You have entered Clearfell.\n', 'utf8');
    await watcher._poll();
    assert.ok(resets.length >= 1, 'Same-path truncation must emit character-reset');
    assert.equal(watcher.character, null, 'Character must reset to null on truncation');
    assert.equal(watcher.currentZone, 'Clearfell');

    // Rapid character verification after entering Clearfell must re-emit current zone so Zone Guide never stays blank
    const zoneCountBefore = zones.length;
    fs.appendFileSync(logPath, '2026/12/22 10:05:05 11 1 [INFO Client 2] : NewHero (Witch) is now level 2\n', 'utf8');
    await watcher._poll();
    assert.equal(watcher.character?.name, 'NewHero');
    assert.ok(zones.length > zoneCountBefore, 'Character verification must re-emit active zone for Zone Guide');
    assert.equal(zones[zones.length - 1]?.zone, 'Clearfell');
  } finally {
    if (watcher) watcher.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('RC9 Trade Provenance, Equipment Filters, Unique Variant Warnings, Lab Runes/Resists, Foil Isolation, KB, CI Guard, Config & Planner Braces', async () => {
  // 1. Numeric bound shortfalls & >8 targets & equipment filters & Unique variant warning
  const statsIdx = new Map([
    ['+# to maximum life', { id: 'explicit.stat_3299347043', text: '+# to maximum Life' }],
    ['#% increased movement speed', { id: 'explicit.stat_2250533757', text: '#% increased Movement Speed' }],
    ['+# to level of all projectile skills', { id: 'explicit.stat_2468013579', text: '+# to Level of all Projectile Skills' }],
    ['+#% to fire resistance', { id: 'explicit.stat_3372524247', text: '+#% to Fire Resistance' }],
    ['+#% to cold resistance', { id: 'explicit.stat_4220027924', text: '+#% to Cold Resistance' }],
    ['+#% to lightning resistance', { id: 'explicit.stat_1671376347', text: '+#% to Lightning Resistance' }],
  ]);

  const shortfall = buildUpgradeTradeQuery({
    category: 'armour.boots',
    title: 'Fast Life Boots',
    targetMods: [
      { id: 'explicit.stat_3299347043', min: 60 },
      { id: 'explicit.stat_2250533757', min: 25 },
    ],
    targetStats: ['+100 to maximum Life', '30% increased Movement Speed'],
    statsIndex: statsIdx,
  });
  assert.ok(shortfall.unresolvedTargetMods.length >= 2, `Numeric shortfalls must be flagged, got: ${JSON.stringify(shortfall.unresolvedTargetMods)}`);

  const manyTargets = buildUpgradeTradeQuery({
    category: 'armour.boots',
    title: 'Ten Target Boots',
    targetMods: [
      '+50 to maximum Life',
      '+20% to Fire Resistance',
      '+20% to Cold Resistance',
      '+20% to Lightning Resistance',
      '25% increased Movement Speed',
      'TargetSix Unmapped',
      'TargetSeven Unmapped',
      'TargetEight Unmapped',
      'TargetNine Unmapped',
      'TargetTen Unmapped',
    ],
    statsIndex: statsIdx,
  });
  assert.ok(manyTargets.unresolvedTargetMods.some((m) => /TargetNine/.test(m)), 'Target #9 beyond index 8 must be audited');
  assert.ok(manyTargets.unresolvedTargetMods.some((m) => /TargetTen/.test(m)), 'Target #10 beyond index 8 must be audited');

  const equipCovered = buildUpgradeTradeQuery({
    category: 'weapon.bow',
    title: 'High PDPS Bow',
    targetMods: ['350+ Physical DPS', '+3 Projectile Levels'],
    statsIndex: statsIdx,
  });
  assert.equal(equipCovered.query.filters.equipment_filters?.filters?.pdps?.min, 350, '350+ Physical DPS must emit equipment pdps filter');
  assert.equal(equipCovered.unresolvedTargetMods.some((m) => /Physical DPS/i.test(m)), false, '350+ Physical DPS must be marked covered');
  assert.equal(equipCovered.unresolvedTargetMods.some((m) => /Projectile Levels/i.test(m)), false, '+3 Projectile Levels alias must resolve');

  const esCovered = buildUpgradeTradeQuery({
    category: 'armour.chest',
    title: 'ES Chest',
    targetMods: ['450+ ES', '900+ Evasion'],
    statsIndex: statsIdx,
  });
  assert.equal(esCovered.query.filters.equipment_filters?.filters?.es?.min, 450);
  assert.equal(esCovered.query.filters.equipment_filters?.filters?.ev?.min, 900);
  assert.equal(esCovered.unresolvedTargetMods.some((m) => /450\+ ES|900\+ Evasion/i.test(m)), false, 'ES/Evasion thresholds must be marked covered');

  const uniqueWarn = buildUpgradeTradeQuery({
    category: 'accessory.belt',
    title: 'High Roll Ingenuity',
    uniqueName: 'Ingenuity',
    targetMods: ['75%+ increased bonuses gained from Equipped Rings'],
    statsIndex: statsIdx,
  });
  assert.ok(uniqueWarn.unresolvedTargetMods.length >= 1, 'Unique roll/variant target must be reported when search is name-only');

  // 2. parseBudgetToTradeCap honors live currencyRatesExMap
  const liveCap = parseBudgetToTradeCap('10 chaos', 150, { chaos: 5, divine: 150, exalted: 1 });
  assert.equal(liveCap.maxExalted, 50, '10 chaos at live 5 ex/chaos must resolve to 50 ex');

  // 3. Expedition Runes use live Lab stats & partial Lab resists fall back per element
  const buildForRunes = {
    characterName: 'LiveLabExile',
    level: 85,
    className: 'Witch',
    stats: { life: 1800, energyShield: 500, fireRes: 75, coldRes: 20, lightningRes: 75, chaosRes: 0 },
    equipped: {},
  };
  const liveLabPartial = { stats: { fireRes: 75, chaosRes: 75 } };
  const effRes = getEffectiveActResistances(buildForRunes, { pobLab: liveLabPartial });
  assert.equal(effRes.coldRes, 20, 'Partial Lab stats must fall back to XML for Cold Res instead of hiding low resist');
  const runeResult = filterExpeditionRunesForBuild(buildForRunes, { pobLab: liveLabPartial });
  const runeList = Array.isArray(runeResult) ? runeResult : (runeResult?.runes || []);
  assert.equal(runeList.some((r) => /Tacati/i.test(r.name) && /low chaos/i.test(String(r.matchReason || r.why || ''))), false, 'Live 75% Chaos Res must suppress low-Chaos Tacati rune pitch');

  // 4. Live selected-skill DPS attribution in summarizeBuildForAi
  const skillBuild = {
    characterName: 'SpearHero',
    level: 70,
    className: 'Huntress',
    mainSkillName: 'Basic Attack',
    skills: [
      { index: 1, enabled: true, activeSkill: { name: 'Basic Attack', enabled: true } },
      { index: 2, enabled: true, activeSkill: { name: 'Lightning Spear', enabled: true } },
    ],
    stats: { life: 1500, energyShield: 200, combinedDps: 5000, fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 0 },
    equipped: {},
  };
  const skillSummary = summarizeBuildForAi(skillBuild, {}, { primarySkills: ['Lightning Spear'] }, { stats: { combinedDps: 42000 } });
  assert.match(skillSummary, /live PoB2 Lab for selected skill\(s\): Lightning Spear/, 'Summary must attribute live Lab DPS to selected skill');

  // 5. Ordinary Foil lookup rejects Runemastered Foil metadata row AND selects true Foil over ordinary row
  const curTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-rc9-cur-'));
  try {
    const cur = new CurrencyRatesClient(curTmp);
    cur.getCategory = async () => ({
      category: 'UniqueArmours',
      categoryLabel: 'Unique Armours',
      divineExaltedRate: 120,
      source: 'mock',
      rates: [
        { name: 'Trampletoe', baseType: 'Trimmed Greaves', variant: '', exaltedValue: 15, exaltedConversionVerified: true },
        { name: 'Trampletoe', baseType: 'Trimmed Greaves', variant: 'Runemastered Foil', exaltedValue: 18000, exaltedConversionVerified: true },
      ],
    });
    const foilHitMissing = await cur.lookupItem('Conquerors of Wraeclast', 'Trampletoe', 'Boots', null, 'Unique', 'Trimmed Greaves', { isFoil: true });
    assert.equal(foilHitMissing, null, 'Ordinary Foil lookup must NOT return Runemastered Foil or non-Foil price when no ordinary Foil exists');

    cur.getCategory = async () => ({
      category: 'UniqueArmours',
      categoryLabel: 'Unique Armours',
      divineExaltedRate: 120,
      source: 'mock',
      rates: [
        { name: 'Trampletoe', baseType: 'Trimmed Greaves', variant: '', exaltedValue: 15, exaltedConversionVerified: true },
        { name: 'Trampletoe', baseType: 'Trimmed Greaves', variant: 'Foil', exaltedValue: 450, exaltedConversionVerified: true },
        { name: 'Trampletoe', baseType: 'Trimmed Greaves', variant: 'Runemastered Foil', exaltedValue: 18000, exaltedConversionVerified: true },
      ],
    });
    const foilHitExact = await cur.lookupItem('Conquerors of Wraeclast', 'Trampletoe', 'Boots', null, 'Unique', 'Trimmed Greaves', { isFoil: true });
    assert.equal(foilHitExact?.exaltedValue, 450, 'Ordinary Foil lookup must match the true Foil row when present');
    const ordinaryHit = await cur.lookupItem('Conquerors of Wraeclast', 'Trampletoe', 'Boots', null, 'Unique', 'Trimmed Greaves');
    assert.equal(ordinaryHit?.exaltedValue, 15, 'Ordinary lookup must still match the non-Foil row');
  } finally {
    fs.rmSync(curTmp, { recursive: true, force: true });
  }

  // 6. KB Act extraction, static reward quantity, and resistance-readiness guard
  assert.deepEqual(Array.from(extractActNumbers('Acts 1 plus 2')).sort(), ['1', '2']);
  assert.deepEqual(Array.from(extractActNumbers('Act 1 + 2')).sort(), ['1', '2']);
  const kbTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-rc9-kb-'));
  try {
    const kb = new KnowledgeBase(path.join(ROOT, 'kb'), path.join(kbTmp, 'notes.md'));
    const spiritAns = kb.search('How much spirit from King in the Mists?');
    assert.ok(spiritAns && spiritAns.length > 0, 'Static Spirit reward question should match KB');
    const resCheck = kb.answerFromKb ? kb.answerFromKb('Are my resistances ready for Act 3?') : null;
    if (resCheck) {
      assert.equal(resCheck.confident, false, 'Character resistance-readiness question must defer to live AI/Coach');
    }
  } finally {
    fs.rmSync(kbTmp, { recursive: true, force: true });
  }

  // 7. CI prose guard & truncated JSON array rejection
  for (const bad of [
    'Replace your Energy Shield suffix with Life on your boots',
    'It would be a mistake to remove your Life Flask right now',
    'Stop skipping life on gear',
    'Move your Body Rune from your Wand to your Helmet',
  ]) {
    assert.equal(isForbiddenCiLifeProse(bad), true, `Expected CI guard to block: ${bad}`);
  }
  for (const good of [
    'You no longer need a Life Flask once you allocate Chaos Inoculation',
    'Sell your Life Flask and equip a Utility Flask',
    'Unsocket Body Runes from your chest',
  ]) {
    assert.equal(isForbiddenCiLifeProse(good), false, `Expected CI guard to allow: ${good}`);
  }
  assert.equal(parseStructuredCoachJson('[{"answer":"hi"}'), null, 'Truncated array wrapper must be rejected');

  // 8. Config RC7 hf.co/ inferred OpenRouter migration cleanup
  const cfgTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-rc9-cfg-'));
  try {
    const cfgPath = path.join(cfgTmp, 'settings.json');
    fs.writeFileSync(cfgPath, JSON.stringify({
      aiMode: 'api',
      aiProvider: 'ollama',
      aiFeatureOverrides: {
        askAi: { provider: 'openrouter', inferredProvider: true, model: 'hf.co/meta-llama/Llama-3.2' },
      },
    }), 'utf8');
    const loaded = loadConfig(cfgPath);
    assert.notEqual(loaded.aiFeatureOverrides?.askAi?.provider, 'openrouter', 'Erroneous RC7 inferred OpenRouter binding on hf.co/ must be cleaned');
  } finally {
    fs.rmSync(cfgTmp, { recursive: true, force: true });
  }

  // 9. Planner Export preserves existing player braces & formatting when appending a new note
  const { merged, counts } = mergeAdditionsIntoBuildJson(
    { inventory_slots: [{ inventory_id: 'Boots', slot_x: 0, additional_text: 'Keep {Fire Res} capped\nLine 2 {important}' }] },
    { items: [{ inventory_id: 'Boots', slot_x: 0, additional_text: 'Add 30% Movement Speed on Boots' }] }
  );
  const bootNote = merged.inventory_slots[0].additional_text;
  assert.equal(counts.addedItems, 1);
  assert.ok(bootNote.includes('Keep {Fire Res} capped'), 'Existing player braces must survive appending new Planner note');
  assert.ok(bootNote.includes('Line 2 {important}'), 'Existing player multi-line formatting must stay intact');
  assert.ok(bootNote.includes('Add 30% Movement Speed on Boots'));
});

test('RC9 Server Routes: Council fingerprint enforces Ollama baseUrl + readySlotIndices on simRound>=1, and Quick Help hardens currency/costs/lowercase options', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-rc9-srv-'));
  let mockMode = 'lowercase-option';
  const fetchImpl = async () => {
    if (mockMode === 'lowercase-option') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                headline: 'Choose option a first for Life',
                recommendations: [
                  { source: 'Upgrade Shopper · Option A', title: 'Buy option a boots', detail: 'Grab the first option now', actionTab: 'shopper' },
                  { source: 'PoB2 Lab', title: 'Allocate Safe ES Node', detail: '+8% EHP', actionTab: 'lab' },
                ],
                coachPromptSuggestion: 'Should I take option a?',
              }),
            },
            finish_reason: 'stop',
          }],
        }),
      };
    }
    if (mockMode === 'seed-sim') {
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
        choices: [{ message: { content: JSON.stringify({ answer: 'OK' }) }, finish_reason: 'stop' }],
      }),
    };
  };

  const cfgPath = path.join(tmpDir, 'settings.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    aiMode: 'api',
    aiProvider: 'ollama',
    ollamaBaseUrl: 'http://127.0.0.1:11434',
    aiModels: { ollama: 'llama3.2' },
    goalTriageMode: 'api',
    agentInboxDir: path.join(tmpDir, 'inbox'),
    agentAnswersDir: path.join(tmpDir, 'answers'),
  }), 'utf8');

  const srv = createLocalHubServer({
    kbDir: path.join(ROOT, 'kb'),
    dataDir: tmpDir,
    watchAnswers: false,
    fetchImpl,
    currencyClient: {
      getCategory: async () => ({
        divineExaltedRate: 120,
        exaltedConversionVerified: false,
        rates: [],
      }),
      getRates: async () => ({
        divineExaltedRate: 120,
        exaltedConversionVerified: false,
        rates: [],
      }),
    },
  });
  await new Promise((r) => srv.server.listen(0, '127.0.0.1', r));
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
    // 1. simRound=1 missing token OR Ollama baseUrl changed mid-sim must be rejected (409 PROVIDER_CHANGED)
    mockMode = 'seed-sim';
    const r0 = await postJson('/api/build/chat', {
      build: { characterName: 'FpExile', level: 80, className: 'Witch', stats: { life: 2000 } },
      question: 'Run follow-up sim',
      simRound: 0,
    });
    assert.equal(r0.status, 200);
    assert.ok(r0.body.simFollowupToken);

    // Mutate Ollama baseUrl in settings.json before follow-up round!
    const curSettings = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    fs.writeFileSync(cfgPath, JSON.stringify({ ...curSettings, ollamaBaseUrl: 'http://127.0.0.1:22434' }), 'utf8');
    mockMode = 'ok';
    const fpMismatch = await postJson('/api/build/chat', {
      build: { characterName: 'FpExile', level: 80, className: 'Witch', stats: { life: 2000 } },
      question: 'Run follow-up sim',
      simRound: 1,
      isSimFollowup: true,
      simFollowupToken: r0.body.simFollowupToken,
    });
    assert.equal(fpMismatch.status, 409, 'Changed Ollama baseUrl on simRound>=1 must fail with 409');
    assert.equal(fpMismatch.body.code, 'PROVIDER_CHANGED');
    // Restore original settings for subsequent sub-checks
    fs.writeFileSync(cfgPath, JSON.stringify(curSettings), 'utf8');

    // 2. Quick Help strips lowercase "option a" references to excluded CI-incompatible option
    mockMode = 'lowercase-option';
    const triageCi = await postJson('/api/build/goal-triage', {
      goal: 'budget',
      mode: 'api',
      budgetText: '100 ex',
      build: { characterName: 'CiExile', level: 85, className: 'Witch', stats: { life: 1, energyShield: 5000, fireRes: 75, coldRes: 75, lightningRes: 75 } },
      pobLab: { nextPassives: [{ name: 'Safe ES Node', pointsNeeded: 1, dpsDeltaPct: 0, ehpDeltaPct: 8 }] },
      shopperPlan: {
        recommendedOption: 'A',
        shoppingOptions: {
          A: { title: 'Life Boots', items: [{ slot: 'Boots', title: 'Life Boots', targetStats: ['+100 to maximum Life'], estimatedCost: '10 chaos (~25 ex)' }] },
        },
      },
    });
    assert.equal(triageCi.status, 200);
    assert.equal(
      triageCi.body.recommendations.some((r) => /option a/i.test(`${r.title} ${r.detail}`)),
      false,
      'Lowercase option a reference to excluded option must be stripped'
    );

    // 3. Offline Option B cost uses numeric value (never 'Half budget') & unverified cross-currency is guarded
    const triageMath = await postJson('/api/build/goal-triage', {
      goal: 'budget',
      mode: 'math',
      budgetText: '100 ex',
      build: { characterName: 'BudgetExile', level: 80, className: 'Huntress', stats: { life: 1800, fireRes: 75, coldRes: 75, lightningRes: 75 } },
      shopperPlan: {
        recommendedOption: 'B',
        shoppingOptions: {
          B: {
            title: '2-Piece Bundle',
            items: [
              { slot: 'Boots', title: 'Res Boots', estimatedCost: '~90 ex or 0.75 div', targetStats: ['+30% to Fire Resistance'] },
              { slot: 'Belt', title: 'Heavy Belt', estimatedCost: '20+ div', targetStats: ['+80 to maximum Life'] },
            ],
          },
        },
      },
    });
    assert.equal(triageMath.status, 200);
    const serialized = JSON.stringify(triageMath.body);
    assert.equal(/Half budget/i.test(serialized), false, 'Offline Option B must never emit placeholder "Half budget"');
    assert.equal(/20\+ div|2-Piece Bundle/i.test(serialized), false, 'Open-ended 20+ div item must NOT pass a 100 ex budget');
  } finally {
    if (typeof srv.agentInbox?.stopWatching === 'function') srv.agentInbox.stopWatching();
    if (typeof srv.server.closeAllConnections === 'function') srv.server.closeAllConnections();
    await new Promise((r) => srv.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('RC9 WinInput transient spawn recovery + Lua/Main/Renderer RC9 structural guarantees', async () => {
  // 1. Transient spawn error enters cooldown instead of permanently disabling native helper
  const origExists = fs.existsSync;
  const origSpawn = childProcess.spawn;
  const winInputPath = require.resolve('../overlay/win-input');
  const cached = require.cache[winInputPath];
  let spawnCount = 0;
  let wb = null;
  try {
    fs.existsSync = (p) => (String(p).endsWith('poe2-win-helper.exe') ? true : origExists(p));
    childProcess.spawn = () => {
      spawnCount++;
      const fake = new EventEmitter();
      fake.stdin = new EventEmitter();
      fake.stdin.write = () => true;
      fake.stdin.end = () => {};
      fake.stdout = new EventEmitter();
      fake.stderr = new EventEmitter();
      fake.kill = () => {};
      fake.pid = 99900 + spawnCount;
      setImmediate(() => fake.emit('error', Object.assign(new Error('transient spawn failure'), { code: 'EAGAIN' })));
      return fake;
    };
    delete require.cache[winInputPath];
    const { WindowsInputBridge: FreshBridge } = require('../overlay/win-input');
    wb = new FreshBridge();
    wb.start();
    assert.equal(spawnCount, 1);
    await new Promise((r) => setImmediate(r));
    assert.equal(wb.nativeFailed, true);
    assert.ok(wb.nativeRetryAfter < Number.MAX_SAFE_INTEGER, 'Transient EAGAIN error must set finite cooldown (not permanent disable)');
    // Expire cooldown and confirm native retry spawns again
    wb.nativeRetryAfter = Date.now() - 1;
    wb.start();
    assert.equal(spawnCount, 2, 'Native helper must retry cleanly after cooldown expires');
  } finally {
    if (wb) wb.stop();
    fs.existsSync = origExists;
    childProcess.spawn = origSpawn;
    if (cached) require.cache[winInputPath] = cached;
  }

  // 2. Verify RC9 critical guards across pob_worker.lua, main.js, pob-engine.js, app.js, and build-advisor.js
  const luaSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'pob-headless', 'pob_worker.lua'), 'utf8');
  const loadIdx = luaSrc.indexOf('local function loadBuildXml');
  const snapIdx = luaSrc.indexOf('originalConfigInput', loadIdx);
  assert.ok(loadIdx > 0 && snapIdx > loadIdx, 'pob_worker.lua must snapshot originalConfigInput inside loadBuildXml before applyScenario');
  assert.match(luaSrc, /appliedItemCount\s*==\s*0|equippedItemCount/, 'pob_worker.lua must guard XML export when no item could be applied');

  const mainSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'main.js'), 'utf8');
  assert.match(mainSrc, /_reparseFromRawXml/, 'main.js pob:save-build must support _reparseFromRawXml');

  const engineSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'pob-engine.js'), 'utf8');
  assert.match(engineSrc, /exportXml/, 'pob-engine.js must honor req.exportXml');

  const appSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'app.js'), 'utf8');
  assert.match(appSrc, /forceCoachMode:\s*true/, 'Coach clarification quick-reply buttons must force Coach mode');
  assert.match(appSrc, /Rarity\s*\\s\*:/i, 'Ritual OCR cleanup must handle spaced Rarity : headers');

  const advisorSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'build-advisor.js'), 'utf8');
  assert.match(advisorSrc, /cachedAnointmentsLevel/, 'Anointment cache must check cachedAnointmentsLevel > 0');
  assert.match(advisorSrc, /quickSwapPendingReimport/, 'Quick Update must track quickSwapPendingReimport on fallback');
});

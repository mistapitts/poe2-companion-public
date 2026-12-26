'use strict';
require('./helpers/isolated-env');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const ROOT = path.resolve(__dirname, '..');
const { AgentInboxManager } = require('../hub/agent-inbox');
const { checkCoachTradeOff } = require('../hub/coach-trade-proof');
const { formatMandatoryMemoryBlock } = require('../hub/coach-memory');
const { KnowledgeBase } = require('../hub/kb');
const { guardAnswer } = require('../hub/ask-mechanics');
const { POB_PARSER_VERSION, parsePobXml, analyzeBuild, summarizeBuildForAi, formatSimulationResultsForCoach } = require('../hub/pob-parser');
const { guardCoachStats } = require('../hub/coach-stat-evidence');
const { Pob2Bridge } = require('../overlay/pob-bridge');
const { askSnapshot, snapshotText, skillTarget } = require('../overlay/ask-pob');
const { supportsSnapshot } = require('../overlay/renderer/ask-routing');

const sampleBuild = (skills) => ({
  characterName: 'Tester',
  rawXml: '<PathOfBuilding2/>',
  skills,
});

const sparkAndArcBuild = () => sampleBuild([
  {
    index: 1,
    enabled: true,
    activeSkill: { name: 'Spark', enabled: true, isSupport: false },
    gems: [{ name: 'Spark', enabled: true, isSupport: false }],
  },
  {
    index: 2,
    enabled: false,
    activeSkill: { name: 'Arc', enabled: false, isSupport: false },
    gems: [{ name: 'Arc', enabled: false, isSupport: false }],
  },
]);

const makePobXml = (groups, { level = 50, extraItems = '', extraSlots = '', nodes = '', weaponSet = null, passiveWeaponSets = '' } = {}) => `<PathOfBuilding2>
  <Build level="${level}" className="Witch" ascendClassName="None" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" nodes="${nodes}">${passiveWeaponSets}</Spec></Tree>
  <Items activeItemSet="1"${weaponSet ? ` weaponSet="${weaponSet}"` : ''}>${extraItems}<ItemSet id="1"${weaponSet ? ` weaponSet="${weaponSet}"` : ''}>${extraSlots}</ItemSet></Items>
  <Skills activeSkillSet="1"><SkillSet id="1">${groups.map((g) => `<Skill enabled="${g.enabled === false ? 'false' : 'true'}" mainActiveSkill="1"${g.attrs || ''}>${g.gems.map(([name, lv = 10, extra = '']) => `<Gem nameSpec="${name}" level="${lv}" quality="0" enabled="true"${extra ? ' ' + extra : ''}/>`).join('')}</Skill>`).join('')}</SkillSet></Skills>
</PathOfBuilding2>`;

// --- 1. Must Keep retired-decision regression & natural phrasing ---
test('Local Agent Inbox ignores retired Must Keep decisions and normalizes natural phrasing', () => {
  const memoryBlock = formatMandatoryMemoryBlock({
    coreProfile: { mustKeep: 'Comet' },
    decisions: [
      {
        id: 'old-goal',
        topic: 'archetype',
        status: 'superseded',
        statement: 'Character goals updated (2026-12-20): Must keep: Frost Wall',
      },
    ],
  });
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-v1333-inbox-'));
  try {
    const inbox = new AgentInboxManager({ inboxDir: tmpRoot, dataDir: tmpRoot, apiBaseUrl: 'http://127.0.0.1:1' });
    const retiredQ = inbox.createQuestion({
      feature: 'buildCoach',
      question: `${memoryBlock}\n\nQuestion: Can I drop Frost Wall?`,
      coachTradeContext: { mainSkillName: 'Comet', skills: [] },
      characterName: 'Hero',
    });
    const retiredAnswer = inbox.recordAnswer(retiredQ.id, {
      answer: 'Remove Frost Wall to make room for another buff.',
      tldr: 'Remove Frost Wall.',
    });
    assert.doesNotMatch(retiredAnswer.answer, /Keep Frost Wall/i);
    assert.doesNotMatch(retiredAnswer.tldr, /Keep Frost Wall/i);

    const activeCometCheck = checkCoachTradeOff({
      answer: 'Drop Comet for Spark.',
      question: 'How do I get more clear?',
      memory: memoryBlock,
      build: { mainSkillName: 'Comet', skills: [] },
    });
    assert.equal(activeCometCheck.blocked, true);
    assert.match(activeCometCheck.caveat, /Keep Comet/i);

    for (const phrase of ['Frost Wall.', 'Frost Wall!', 'Frost Wall (for clear)', 'Keep my Frost Wall', 'Frost Wall/Spark']) {
      const q = inbox.createQuestion({
        feature: 'buildCoach',
        question: `Player Goals:\nMust keep: ${phrase}\nQuestion: How do I make space?`,
        coachTradeContext: { mainSkillName: 'Spark', skills: [] },
        characterName: 'Hero',
      });
      const rec = inbox.recordAnswer(q.id, {
        answer: 'Remove Frost Wall to make space.',
        tldr: 'Remove Frost Wall to make space.',
      });
      assert.match(rec.answer, /Keep Frost Wall\. It is on your Must Keep list\./i, `failed for Must Keep phrase: ${phrase}`);
      assert.match(rec.tldr, /Keep Frost Wall\. It is on your Must Keep list\./i, `tldr failed for Must Keep phrase: ${phrase}`);
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

// --- 2. Clan Relic placement offline answer regression ---
test('Offline KB Clan Relic placement answers include the Act 2 Medallion Altar location and reward choices', () => {
  const kb = new KnowledgeBase(path.join(ROOT, 'kb'));
  for (const query of [
    'Where do I place the Kabala Clan Relic?',
    'Where do I hand in the Sun Clan Relic?',
    'Where do I turn in the Kabala Clan Relic?',
    'Where do I use the Sun Clan Relic?',
    'Where do I bring the Kabala Clan Relic?',
  ]) {
    const hits = kb.selectAutoAnswerHits(query);
    assert.ok(hits.length >= 1, `no offline KB hit for: ${query}`);
    const formatted = kb.formatAutoAnswerResponse(hits, query);
    assert.match(formatted.answer, /Medallion Altar/i, `missing Medallion Altar for: ${query}`);
    assert.match(formatted.answer, /Valley of the Titans waypoint/i, `missing waypoint for: ${query}`);
    assert.match(formatted.answer, /\+1 Charm Slot/i, `missing reward choices for: ${query}`);
    assert.equal(/Bone Pits for the Sun Clan Relic/i.test(formatted.answer), false, `drop text leaked into placement answer for: ${query}`);
    assert.match(formatted.tldr, /Medallion Altar|Valley of the Titans/i, `tldr missing destination for: ${query}`);
  }
  const dropHits = kb.selectAutoAnswerHits('Where do I get the Sun Clan Relic in Act 2?');
  assert.ok(dropHits.length >= 1);
  assert.match(dropHits[0].body, /Bone Pits/i);
});

// --- 3. Sanctification guard regressions & tagged-Rare bypass ---
test('Sanctification guard allows valid negative/Rare explanations and catches unsafe mixed-rarity advice even with tagged Rare item', () => {
  const allowedCases = [
    { answer: 'Use the Omen of Sanctification on a Rare item because Unique, Magic and Normal items are ineligible.', q: 'How does Omen of Sanctification work?', item: '' },
    { answer: 'Use the Omen of Sanctification only on Rare items (Unique, Magic, and Normal items are not eligible).', q: 'How does Omen of Sanctification work?', item: '' },
    { answer: 'Omen of Sanctification works on Rare items but does not work on Unique items.', q: 'How does Omen of Sanctification work?', item: '' },
    { answer: 'Using the Omen of Sanctification on Widowhail will not work.', q: 'Can I use Omen of Sanctification on Widowhail?', item: 'Rarity: Unique\nWidowhail' },
    { answer: 'Use the Omen of Sanctification on the rare bow.', q: 'How do I use Omen of Sanctification?', item: '' },
    { answer: 'Use the Omen of Sanctification on rare gear.', q: 'How do I use Omen of Sanctification?', item: '' },
    { answer: 'Use the Omen of Sanctification on a Rare chest.', q: 'How do I use Omen of Sanctification?', item: '' },
    { answer: 'Use the Omen of Sanctification on a finished Rare item.', q: 'How do I use Omen of Sanctification?', item: '' },
  ];
  for (const c of allowedCases) {
    const out = guardAnswer({ answer: c.answer, summary: c.answer }, c.q, c.item);
    assert.equal(out.answer, c.answer, `false warning for: ${c.answer}`);
    assert.equal(out.summary, c.answer, `summary overwritten for: ${c.answer}`);
  }

  const blockedCases = [
    { answer: 'I suggest using the Omen of Sanctification on Widowhail.', q: 'Should I sanctify Widowhail?', item: 'Rarity: Unique\nWidowhail' },
    { answer: 'Use the Omen of Sanctification on a Rare or Unique bow.', q: 'What can I sanctify?', item: '' },
    { answer: 'The Omen of Sanctification works on Rare and Unique items.', q: 'What does this work on?', item: 'Rarity: Rare\nGold Ring' },
  ];
  for (const c of blockedCases) {
    const out = guardAnswer({ answer: c.answer, summary: c.answer }, c.q, c.item);
    assert.match(out.answer, /Do not use the Omen/i, `missed unsafe advice: ${c.answer}`);
    assert.match(out.summary, /Do not use the Omen/i, `summary not guarded: ${c.answer}`);
  }

  // Also test full Agent Inbox round trip with a tagged Rare Gold Ring
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-v1333-sanct-'));
  try {
    const inbox = new AgentInboxManager({ inboxDir: tmpRoot, dataDir: tmpRoot, apiBaseUrl: 'http://127.0.0.1:1' });
    const q = inbox.createQuestion({
      feature: 'askAi',
      question: 'Does Omen of Sanctification work on this?',
      askItemRarity: 'Rare',
      characterName: 'Hero',
    });
    const rec = inbox.recordAnswer(q.id, {
      answer: 'The Omen of Sanctification works on Rare and Unique items.',
      tldr: 'The Omen of Sanctification works on Rare and Unique items.',
    });
    assert.match(rec.answer, /Do not use the Omen/i);
    assert.match(rec.tldr, /Do not use the Omen/i);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

// --- 4. Fabricated PoB measurement stripping under Markdown ---
test('Fabricated PoB measurements are stripped from Markdown bullets, blockquotes, headings, partial bold, and punctuationless lines', () => {
  const cases = [
    '- **I ran PoB2 and measured 123.4 DPS.**',
    '> I ran PoB2 and measured 123.4 DPS.',
    '### I ran PoB2 and measured 123.4 DPS',
    'I ran PoB2 and measured **123.4 DPS**.',
    'I ran **PoB2** and measured 123.4 DPS',
  ];
  for (const text of cases) {
    const out = guardAnswer({ answer: text, summary: text }, 'What is my DPS?', '', { pobUnavailable: true });
    assert.equal(out.answer.includes('123.4'), false, `answer kept 123.4 for: ${text}`);
    assert.equal(out.summary.includes('123.4'), false, `summary kept 123.4 for: ${text}`);
    assert.match(out.answer, /No Path of Building calculation was run/i);
    assert.match(out.summary, /No Path of Building calculation was run/i);
  }

  const mixed = guardAnswer(
    { answer: '- Keep your resistances capped.\n- **I ran PoB2 and measured 987.6 DPS.**', summary: '- **I ran PoB2 and measured 987.6 DPS.**' },
    'How is my build?',
    '',
    { pobUnavailable: true },
  );
  assert.match(mixed.answer, /Keep your resistances capped\./);
  assert.equal(mixed.answer.includes('987.6'), false);
  assert.equal(mixed.summary.includes('987.6'), false);
});

// --- 5. Saved-build parser version bump (13 -> 14) ---
test('Saved-build parserVersion bumped to 14 so v1.3.32 builds auto-migrate raised resistance caps on load', () => {
  assert.ok(POB_PARSER_VERSION >= 14, `expected POB_PARSER_VERSION >= 14, got ${POB_PARSER_VERSION}`);
  const xml = `
<PathOfBuilding2>
  <Build characterName="CapHero" className="Witch" ascendClassName="None" level="85" mainSocketGroup="1">
    <PlayerStat stat="FireResist" value="78"/>
    <PlayerStat stat="FireResistOverCap" value="0"/>
    <PlayerStat stat="ColdResist" value="75"/>
    <PlayerStat stat="ColdResistOverCap" value="10"/>
    <PlayerStat stat="LightningResist" value="75"/>
    <PlayerStat stat="LightningResistOverCap" value="10"/>
    <PlayerStat stat="ChaosResist" value="0"/>
    <PlayerStat stat="Life" value="2500"/>
    <PlayerStat stat="EnergyShield" value="1500"/>
    <PlayerStat stat="TotalEHP" value="10000"/>
  </Build>
  <Tree activeSpec="1"><Spec treeVersion="1_0" nodes="100"/></Tree>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: Rare
Flame Ward
Plate Vest
--------
+5% to Maximum Fire Resistance
    </Item>
    <ItemSet id="1"><Slot name="Body Armour" itemId="1"/></ItemSet>
  </Items>
  <Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" mainActiveSkill="1"><Gem nameSpec="Spark" level="20" quality="20" enabled="true"/></Skill></SkillSet></Skills>
</PathOfBuilding2>`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-v1333-migrate-'));
  try {
    const bridge = new Pob2Bridge({ userDataDir: tmpDir });
    const parsedFresh = parsePobXml(xml);
    const stale = {
      ...parsedFresh,
      parserVersion: 13,
      rawXml: xml,
      stats: { ...parsedFresh.stats, fireResMax: 78 },
    };
    bridge.saveBuild(stale);
    const loaded = bridge.loadSavedBuild('CapHero');
    assert.equal(loaded.parserVersion, POB_PARSER_VERSION);
    assert.equal(loaded.stats.fireRes, 78);
    assert.equal(loaded.stats.fireResMax, 80);
    const analysis = analyzeBuild(loaded, { focusTick: 7 });
    assert.equal(analysis.bottlenecks.some((i) => /Fire Resistance Uncapped \(78% \/ 80%\)/i.test(i.title)), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// --- 6. Ask PoB disabled-skill guard & valid enabled-skill queries ---
test('Ask PoB rejects all disabled-skill phrasings and accepts valid enabled-skill and general DPS queries', async () => {
  const build = sparkAndArcBuild();
  const disabledQuestions = [
    'What is my DPS in maps with Arc?',
    'What is my DPS when casting Arc?',
    'What is my DPS while casting Arc?',
    'What is my DPS when Arc is active?',
    'What is my DPS from Arc?',
    'How much damage does Arc do on my build?',
    'What is my DPS if I use Arc?',
    'What is my DPS against a boss using Arc?',
  ];
  for (const question of disabledQuestions) {
    const target = skillTarget(build, question);
    assert.equal(target.explicit, true, `expected explicit=true for: ${question}`);
    assert.equal(target.name, undefined, `expected name=undefined for: ${question}`);
    let called = false;
    const reply = await askSnapshot(
      { question, characterName: 'Tester' },
      {
        getConfig: () => ({ askAiUsePob: true, slimMode: false }),
        loadBuild: () => build,
        engine: {
          getAvailability: () => ({ available: true }),
          queryPobData: async () => {
            called = true;
            return { ok: true, measuredSkill: 'Spark', stats: { combinedDps: 98.6 } };
          },
        },
      },
    );
    assert.equal(called, false, `PoB engine must NOT run for disabled skill question: ${question}`);
    if (supportsSnapshot(question)) {
      assert.deepEqual(reply, { error: 'unsupported_query' }, `expected unsupported_query for: ${question}`);
    } else {
      assert.equal(reply, null, `expected null (never Spark DPS) for: ${question}`);
    }
  }

  const enabledSparkQuestions = [
    'What is my total Spark DPS?',
    'What is my single-target Spark DPS?',
    'What is my DPS on bosses with Spark?',
    'What is my DPS with Spark on this character?',
    'What is my DPS with Spark against bosses using my current gear?',
  ];
  for (const question of enabledSparkQuestions) {
    assert.equal(supportsSnapshot(question), true, `supportsSnapshot failed for: ${question}`);
    assert.deepEqual(skillTarget(build, question), { explicit: true, name: 'Spark' }, `skillTarget failed for: ${question}`);
  }
  assert.equal(supportsSnapshot('What is my max DPS?'), true);
  assert.deepEqual(skillTarget(build, 'What is my max DPS?'), { explicit: false });
});

// --- 6 & 7. Real headless PoB2 tests: Detonate Minion, Spellslinger, Cast on Critical query:"Arc", Lv1 & Supports ---
test('Real headless PoB2 resolves Detonate Minion/Explosive Demise, Spellslinger+Fireball, CoC query:"Arc", and exact Lv/Supports', { timeout: 180000 }, async (t) => {
  const { PatientPob2Engine } = require('./helpers/patient-engine');
  const worker = new PatientPob2Engine();
  if (!worker.getAvailability().available) return t.skip('Local offline PoB2 fixture unavailable.');
  t.after(() => worker.stop());

  const makeAskDep = (build) => ({
    getConfig: () => ({ askAiUsePob: true, slimMode: false }),
    loadBuild: () => build,
    engine: worker,
  });

  // Detonate Minion / Explosive Demise
  const detXml = makePobXml([{ gems: [['Detonate Minion', 10]] }]);
  const detBuild = { ...parsePobXml(detXml, { characterNameHint: 'DetHero' }), rawXml: detXml };
  const detRes = await askSnapshot({ question: 'What is my DPS with Detonate Minion?', characterName: 'DetHero' }, makeAskDep(detBuild));
  assert.ok(detRes && !detRes.error, `Detonate Minion failed: ${JSON.stringify(detRes)}`);
  assert.equal(detRes.measuredSkill, 'Explosive Demise');
  assert.ok(detRes.combinedDps > 0, `expected positive DPS for Detonate Minion: ${JSON.stringify(detRes)}`);

  const expRes = await askSnapshot({ question: 'What is my DPS with Explosive Demise?', characterName: 'DetHero' }, makeAskDep(detBuild));
  assert.ok(expRes && !expRes.error, `Explosive Demise failed: ${JSON.stringify(expRes)}`);
  assert.equal(expRes.measuredSkill, 'Explosive Demise');
  assert.equal(expRes.combinedDps, detRes.combinedDps);

  // Spellslinger + Fireball (both bare nameSpec and with gemId)
  for (const extra of ['', 'gemId="Metadata/Items/Gem/SkillGemSpellslinger"']) {
    const ssXml = makePobXml([{ gems: [['Spellslinger', 10, extra], ['Fireball', 10]] }]);
    const ssBuild = { ...parsePobXml(ssXml, { characterNameHint: 'SsHero' }), rawXml: ssXml };
    const ssRes = await askSnapshot({ question: 'What is my DPS with Spellslinger?', characterName: 'SsHero' }, makeAskDep(ssBuild));
    assert.ok(ssRes && !ssRes.error, `Spellslinger failed (extra=${extra}): ${JSON.stringify(ssRes)}`);
    assert.equal(ssRes.measuredSkill, 'Fireball');
    assert.ok(ssRes.combinedDps > 0, `expected positive DPS for Spellslinger+Fireball: ${JSON.stringify(ssRes)}`);
  }

  // Disabled skill guard against real PoB2 (Spark enabled, Arc disabled)
  const saXml = makePobXml([{ gems: [['Spark', 10]] }, { enabled: false, gems: [['Arc', 10]] }]);
  const saBuild = { ...parsePobXml(saXml, { characterNameHint: 'SaHero' }), rawXml: saXml };
  for (const q of [
    'What is my DPS in maps with Arc?',
    'What is my DPS when casting Arc?',
    'What is my DPS while casting Arc?',
    'What is my DPS when Arc is active?',
    'What is my DPS from Arc?',
    'How much damage does Arc do on my build?',
    'What is my DPS against a boss using Arc?',
  ]) {
    const res = await askSnapshot({ question: q, characterName: 'SaHero' }, makeAskDep(saBuild));
    assert.deepEqual(res, { error: 'unsupported_query' }, `real PoB2 must reject: ${q}`);
  }
  const sparkOk = await askSnapshot({ question: 'What is my DPS with Spark on this character?', characterName: 'SaHero' }, makeAskDep(saBuild));
  assert.equal(sparkOk.measuredSkill, 'Spark');
  assert.ok(sparkOk.combinedDps > 0);
  assert.match(snapshotText(sparkOk), /Measured skill: Spark/);

  // Coach queryType: "skills", query: "Arc" on Cast on Critical containing Comet and Arc measures Arc, NOT Comet
  const cocXml = makePobXml([{ gems: [['Cast on Critical', 14], ['Comet', 10], ['Arc', 10]] }]);
  const cocQuery = await worker.queryPobData(cocXml, { queryType: 'skills', query: 'Arc' });
  assert.equal(cocQuery.ok, true, JSON.stringify(cocQuery));
  assert.equal(cocQuery.skills[0].measuredSkill, 'Arc', `query:"Arc" must measure Arc, got ${JSON.stringify(cocQuery.skills[0])}`);
  const cocExact = await worker.queryPobData(cocXml, { queryType: 'skills', exactSkill: 'Arc' });
  assert.equal(cocExact.ok, true, JSON.stringify(cocExact));
  assert.equal(cocExact.measuredSkill, 'Arc');
  assert.equal(cocExact.skills[0].level, 10);

  // Exact Coach query preserves gem level (Lv1, never Lvundefined) and linked supports (Rapid Casting I)
  const sparkSupXml = makePobXml([{ gems: [['Spark', 1], ['Rapid Casting I', 1]] }]);
  const sparkExact = await worker.queryPobData(sparkSupXml, { queryType: 'skills', exactSkill: 'Spark' });
  assert.equal(sparkExact.ok, true, JSON.stringify(sparkExact));
  assert.equal(sparkExact.skills[0].level, 1);
  assert.ok(sparkExact.skills[0].supports.includes('Rapid Casting I'), `expected Rapid Casting I support: ${JSON.stringify(sparkExact.skills[0])}`);
  const formatted = formatSimulationResultsForCoach([{ ...sparkExact, kind: 'query' }]);
  assert.doesNotMatch(formatted, /Lvundefined/);
  assert.match(formatted, /Lv1/);
  assert.match(formatted, /Supports=\[Rapid Casting I\]/);
});

// --- 7b. build-advisor.js composite label guard & query->exactSkill mapping ---
test('build-advisor maps single exact-skill query to exactSkill and ignores composite multi-spell labels', () => {
  const advisor = fs.readFileSync(path.join(ROOT, 'overlay/renderer/build-advisor.js'), 'utf8');
  assert.match(advisor, /const isCompositeSkillLabel = \(val\) => typeof val === 'string' && \/→\|->\|,\/\.test\(val\)/);
  assert.match(advisor, /const exactSkill = explicitExact \|\| singleSkillName \|\| querySkillName;/);
  assert.match(formatSimulationResultsForCoach([{ ok: true, kind: 'query', queryType: 'skills', skills: [{ socketGroupIndex: 1, activeSkill: 'Spark', dps: 0, averageDamage: 4.2, speed: 1, manaCost: 5, supports: [] }] }]), /Lv\?/);
});

// --- 8. Cross-process memory lock hardening & Weapon Set 2/3 Bonded runes ---
test('pob-bridge serializes memory writes with atomic tmp and reaps stale locks safely', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-v1333-lock-'));
  try {
    const bridge = new Pob2Bridge({ userDataDir: tmpDir });
    // Pre-seed a stale lock with a live PID (process.pid) whose mtime/createdAt is > 30s old (simulates PID reuse)
    const lockPath = path.join(bridge.buildsDir, '.coach-memory.lock');
    fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, token: 'stale-token', createdAt: Date.now() - 60_000 }), 'utf8');
    const oldDate = new Date(Date.now() - 60_000);
    fs.utimesSync(lockPath, oldDate, oldDate);

    const saved = bridge.saveCharacterMemory('LockHero', { coreProfile: { mustKeep: 'Spark' } });
    assert.equal(saved.coreProfile.mustKeep, 'Spark');
    assert.equal(fs.existsSync(lockPath), false, 'lock file should be released after write');
    const leftovers = fs.readdirSync(bridge.buildsDir).filter((f) => f.endsWith('.tmp'));
    assert.equal(leftovers.length, 0, 'no stray .tmp files should remain');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Weapon Set 2 and Set 3 Bonded runes stay active when selected skill switches away from XML default Set 1', () => {
  const xml = `
<PathOfBuilding2>
  <Build characterName="BondHero" className="Witch" ascendClassName="None" level="88" mainSocketGroup="1">
    <PlayerStat stat="FireResist" value="75"/>
    <PlayerStat stat="ColdResist" value="75"/>
    <PlayerStat stat="LightningResist" value="75"/>
    <PlayerStat stat="ChaosResist" value="0"/>
    <PlayerStat stat="Life" value="2500"/>
    <PlayerStat stat="EnergyShield" value="1500"/>
    <PlayerStat stat="TotalEHP" value="12000"/>
  </Build>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" nodes="50042,42253">
      <WeaponSet2 nodes="42253"/>
    </Spec>
  </Tree>
  <Items activeItemSet="1" weaponSet="1">
    <Item id="1">
Rarity: Rare
Main Staff
Attuned Wand
--------
+20 to maximum Mana
    </Item>
    <Item id="2">
Rarity: Rare
Set 2 Wand
Attuned Wand
--------
{crafted}Bonded: +2% to Maximum Fire Resistance
    </Item>
    <Item id="3">
Rarity: Rare
Set 3 Wand
Attuned Wand
--------
{crafted}Bonded: +2% to Maximum Cold Resistance
    </Item>
    <ItemSet id="1" weaponSet="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Weapon 1 Swap" itemId="2"/>
      <Slot name="Weapon 1 Set 3" itemId="3"/>
    </ItemSet>
  </Items>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1" set2="false" set3="false">
        <Gem nameSpec="Spark" level="20" quality="20" enabled="true"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="1" set1="false" set3="false">
        <Gem nameSpec="Arc" level="20" quality="20" enabled="true"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="1" set1="false" set2="false">
        <Gem nameSpec="Comet" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
</PathOfBuilding2>`;

  const build = parsePobXml(xml);
  assert.equal(build.activeWeaponSet, 1);
  assert.equal(build.bondedRunesBySet[2], true);

  const summarySet2 = summarizeBuildForAi(build, analyzeBuild(build), { primarySkills: ['Arc'], selectedSkillGroups: [2] });
  assert.match(summarySet2, /\[Weapon 1 Swap\].*Set 2 Wand.*Bonded: \+2% to Maximum Fire Resistance/i);
  assert.match(summarySet2, /Alternate weapon set \(inactive\):[\s\S]*Main Staff/i);

  const guardedSet2 = guardCoachStats({ ...build, selectedMainSkills: ['Arc'], selectedSkillGroups: [2], gear: build.equipped, equipped: undefined });
  assert.equal(guardedSet2.activeWeaponSet, 2);
  assert.equal(guardedSet2.bondedRunesActive, true);

  const xmlSet3 = xml.replace('<WeaponSet2 nodes="42253"/>', '<WeaponSet3 nodes="42253"/>');
  const build3 = parsePobXml(xmlSet3);
  assert.equal(build3.bondedRunesBySet[3], true);
  assert.equal(build3.bondedRunesBySet[1], false);
  const summarySet3 = summarizeBuildForAi(build3, analyzeBuild(build3), { primarySkills: ['Comet'], selectedSkillGroups: [3] });
  assert.match(summarySet3, /\[Weapon 1 Set 3\].*Set 3 Wand.*Bonded: \+2% to Maximum Cold Resistance/i);
  assert.doesNotMatch(summarySet3, /Inactive Bonded effects are not counted\./);
});

// --- 9. Release version sync check ---
test('package.json, package-lock.json, and hub/changelog.json stay in sync and include 1.3.33', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  const changelog = JSON.parse(fs.readFileSync(path.join(ROOT, 'hub/changelog.json'), 'utf8'));
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(changelog.latestVersion, pkg.version);
  assert.equal(changelog.releases[0].version, pkg.version);
  assert.ok(changelog.releases.some((r) => r.version === '1.3.33'));
});

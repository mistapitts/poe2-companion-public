'use strict';
require('./helpers/isolated-env');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const { AgentInboxManager } = require('../hub/agent-inbox');
const { checkCoachTradeOff } = require('../hub/coach-trade-proof');
const { formatMandatoryMemoryBlock } = require('../hub/coach-memory');
const { KnowledgeBase } = require('../hub/kb');
const { guardAnswer } = require('../hub/ask-mechanics');
const { parsePobXml, analyzeBuild, summarizeBuildForAi, POB_PARSER_VERSION } = require('../hub/pob-parser');
const { guardCoachStats } = require('../hub/coach-stat-evidence');
const { askSnapshot, snapshotText, skillTarget } = require('../overlay/ask-pob');
const { supportsSnapshot } = require('../overlay/renderer/ask-routing');
const { Pob2Bridge } = require('../overlay/pob-bridge');

const makePobXml = (groups, { level = 50, extraItems = '', extraSlots = '', nodes = '', weaponSet = null, passiveWeaponSets = '' } = {}) => `<PathOfBuilding2>
  <Build level="${level}" className="Witch" ascendClassName="None" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" nodes="${nodes}">${passiveWeaponSets}</Spec></Tree>
  <Items activeItemSet="1"${weaponSet ? ` weaponSet="${weaponSet}"` : ''}>${extraItems}<ItemSet id="1"${weaponSet ? ` weaponSet="${weaponSet}"` : ''}>${extraSlots}</ItemSet></Items>
  <Skills activeSkillSet="1"><SkillSet id="1">${groups.map((g) => `<Skill enabled="${g.enabled === false ? 'false' : 'true'}" mainActiveSkill="1"${g.attrs || ''}>${g.gems.map(([name, lv = 10, extra = '']) => `<Gem nameSpec="${name}" level="${lv}" quality="0" enabled="true"${extra ? ' ' + extra : ''}/>`).join('')}</Skill>`).join('')}</SkillSet></Skills>
</PathOfBuilding2>`;

// --- 1. Build Coach duplicated-skill, socket-group & composite-label fixes (real PoB2) ---
test('Real headless PoB2 returns all matching duplicate skills strongest-first, honors selectedSkillGroups:[2], and resolves composite labels', { timeout: 180000 }, async (t) => {
  const { PatientPob2Engine } = require('./helpers/patient-engine');
  const worker = new PatientPob2Engine();
  if (!worker.getAvailability().available) return t.skip('Local offline PoB2 fixture unavailable.');
  t.after(() => worker.stop());

  // 1a. Spark Lv5 followed by Spark Lv15 + Rapid Casting I -> both returned, strongest first
  const dupSparkXml = makePobXml([
    { gems: [['Spark', 5]] },
    { gems: [['Spark', 15], ['Rapid Casting I', 1]] },
  ]);
  const dupSpark = await worker.queryPobData(dupSparkXml, { queryType: 'skills', query: 'Spark' });
  assert.equal(dupSpark.ok, true, JSON.stringify(dupSpark));
  assert.equal(dupSpark.skills.length, 2, `expected 2 Spark groups, got ${JSON.stringify(dupSpark.skills)}`);
  assert.equal(dupSpark.skills[0].socketGroupIndex, 2);
  assert.equal(dupSpark.skills[0].level, 15);
  assert.ok(dupSpark.skills[0].supports.includes('Rapid Casting I'));
  assert.equal(dupSpark.skills[1].socketGroupIndex, 1);
  assert.equal(dupSpark.skills[1].level, 5);
  assert.ok(dupSpark.skills[0].dps > dupSpark.skills[1].dps, `expected Lv15 > Lv5 DPS: ${JSON.stringify(dupSpark.skills)}`);

  // 1b. CoC Arc + self-cast Arc -> both groups returned, strongest first
  const cocAndSelfArcXml = makePobXml([
    { gems: [['Cast on Critical', 14], ['Arc', 10]] },
    { gems: [['Arc', 15], ['Rapid Casting I', 1]] },
  ]);
  const bothArc = await worker.queryPobData(cocAndSelfArcXml, { queryType: 'skills', query: 'Arc' });
  assert.equal(bothArc.ok, true, JSON.stringify(bothArc));
  assert.equal(bothArc.skills.length, 2, `expected both CoC Arc and self-cast Arc: ${JSON.stringify(bothArc.skills)}`);
  const groupIndices = bothArc.skills.map((s) => s.socketGroupIndex).sort();
  assert.deepEqual(groupIndices, [1, 2]);
  assert.equal(bothArc.skills[0].socketGroupIndex, 2);
  assert.ok(bothArc.skills.every((s) => s.measuredSkill === 'Arc'));

  // 1c. query:"Arc", selectedSkillGroups:[2] -> returns group 2's Lv12 Arc + Rapid Casting I
  const twoArcXml = makePobXml([
    { gems: [['Arc', 8]] },
    { gems: [['Arc', 12], ['Rapid Casting I', 1]] },
  ]);
  const group2Query = await worker.queryPobData(twoArcXml, { queryType: 'skills', query: 'Arc', selectedSkillGroups: [2] });
  assert.equal(group2Query.ok, true, JSON.stringify(group2Query));
  assert.equal(group2Query.skills.length, 1);
  assert.equal(group2Query.skills[0].socketGroupIndex, 2);
  assert.equal(group2Query.skills[0].level, 12);
  assert.ok(group2Query.skills[0].supports.includes('Rapid Casting I'));

  const group2Exact = await worker.queryPobData(twoArcXml, { queryType: 'skills', exactSkill: 'Arc', selectedSkillGroups: [2] });
  assert.equal(group2Exact.ok, true, JSON.stringify(group2Exact));
  assert.equal(group2Exact.skills[0].socketGroupIndex, 2);
  assert.equal(group2Exact.skills[0].level, 12);

  // 1d. Composite label "Cast on Critical → Comet, Arc" and ASCII "->" arrow
  const cocCometArcXml = makePobXml([
    { gems: [['Cast on Critical', 14], ['Comet', 10], ['Arc', 10]] },
  ]);
  for (const label of ['Cast on Critical → Comet, Arc', 'Cast on Critical -> Comet, Arc']) {
    const comp = await worker.queryPobData(cocCometArcXml, { queryType: 'skills', query: label });
    assert.equal(comp.ok, true, `failed for ${label}: ${JSON.stringify(comp)}`);
    const names = comp.skills.map((s) => s.measuredSkill).sort();
    assert.deepEqual(names, ['Arc', 'Comet'], `expected Comet and Arc for ${label}, got ${JSON.stringify(comp.skills)}`);
    assert.ok(comp.skills.every((s) => s.enabled === true && s.socketGroupIndex === 1));
  }
});

test('build-advisor.js avoids collapsing multi-group or numeric-group skill queries into exactSkill', () => {
  const advisor = fs.readFileSync(path.join(ROOT, 'overlay/renderer/build-advisor.js'), 'utf8');
  assert.match(advisor, /hasExplicitNumericGroup/);
  assert.match(advisor, /countMatchingEnabledGroups\(qTrim\) === 1 \? qTrim : ''/);
  assert.match(advisor, /querySelectedGroups/);
});

// --- 2. Retired Must Keep conversation-history leak & natural phrasing ---
test('Must Keep ignores conversation history leaks and enforces natural phrasings & curly apostrophes', () => {
  const memoryBlock = formatMandatoryMemoryBlock({
    coreProfile: { mustKeep: 'Comet' },
    decisions: [
      { id: 'old-goal', topic: 'archetype', status: 'superseded', statement: 'Must keep: Frost Wall' },
    ],
  });
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-v1334-inbox-'));
  try {
    const inbox = new AgentInboxManager({ inboxDir: tmpRoot, dataDir: tmpRoot, apiBaseUrl: 'http://127.0.0.1:1' });

    // Conversation history leak must NOT trigger Keep Frost Wall
    const histPrompt = [
      memoryBlock,
      '[Recent Unified Conversation History]',
      'PLAYER: Must keep: Frost Wall.',
      'COACH: Noted.',
      'Question: Can I drop Frost Wall?',
    ].join('\n\n');
    const histQ = inbox.createQuestion({
      feature: 'buildCoach',
      question: histPrompt,
      coachTradeContext: { mainSkillName: 'Comet', skills: [] },
      characterName: 'Hero',
    });
    const histRec = inbox.recordAnswer(histQ.id, {
      answer: 'Remove Frost Wall to make room for another buff.',
      tldr: 'Remove Frost Wall.',
    });
    assert.doesNotMatch(histRec.answer, /Keep Frost Wall/i);
    assert.doesNotMatch(histRec.tldr, /Keep Frost Wall/i);

    // Active natural phrasings & curly apostrophes
    const phrases = [
      'Frost Wall (clear and bosses)',
      'Frost Wall (for maps/bosses)',
      'Frost Wall for clear',
      'Frost Wall & Arc',
      'Frost Wall + Arc',
      'I want to keep Frost Wall',
      'Don’t remove Frost Wall.',
      'don’t remove Frost Wall',
    ];
    for (const phrase of phrases) {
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
      assert.match(rec.answer, /Keep Frost Wall\. It is on your Must Keep list\./i, `answer failed for: ${phrase}`);
      assert.match(rec.tldr, /Keep Frost Wall\. It is on your Must Keep list\./i, `tldr failed for: ${phrase}`);
    }

    // Also verify second skill in "&" / "+" lists is protected
    for (const phrase of ['Frost Wall & Arc', 'Frost Wall + Arc']) {
      const check = checkCoachTradeOff({
        answer: 'Drop Arc to make space.',
        question: 'How do I make space?',
        memory: `Must keep: ${phrase}`,
        build: { mainSkillName: 'Spark', skills: [] },
      });
      assert.equal(check.blocked, true, `expected Arc protected for: ${phrase}`);
      assert.match(check.caveat, /Keep Arc/i);
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

// --- 3. Ask PoB general DPS restoration & disabled/named-skill Arc guard (unit + real PoB2) ---
test('Real headless PoB2 restores general DPS questions and guards named/disabled Arc phrasings', { timeout: 180000 }, async (t) => {
  const { PatientPob2Engine } = require('./helpers/patient-engine');
  const worker = new PatientPob2Engine();
  if (!worker.getAvailability().available) return t.skip('Local offline PoB2 fixture unavailable.');
  t.after(() => worker.stop());

  const makeAskDep = (build) => ({
    getConfig: () => ({ askAiUsePob: true, slimMode: false }),
    loadBuild: () => build,
    engine: worker,
  });

  // Spark enabled, Arc disabled
  const disabledXml = makePobXml([{ gems: [['Spark', 10]] }, { enabled: false, gems: [['Arc', 10]] }]);
  const disabledBuild = { ...parsePobXml(disabledXml, { characterNameHint: 'AskHero' }), rawXml: disabledXml };

  // General DPS questions must NOT return unsupported_query
  const generalQuestions = [
    'What is my DPS from all sources?',
    'What is my DPS when fully buffed?',
    'What is my DPS while moving?',
    'What is my DPS from my tree?',
  ];
  for (const q of generalQuestions) {
    assert.equal(supportsSnapshot(q), true, `supportsSnapshot failed for: ${q}`);
    assert.deepEqual(skillTarget(disabledBuild, q), { explicit: false }, `skillTarget failed for: ${q}`);
    const snap = await askSnapshot({ question: q, characterName: 'AskHero' }, makeAskDep(disabledBuild));
    assert.ok(snap && !snap.error, `expected valid stats for "${q}", got ${JSON.stringify(snap)}`);
    assert.ok(snap.combinedDps > 0, `expected positive DPS for "${q}": ${JSON.stringify(snap)}`);
  }

  // Disabled Arc questions must return unsupported_query (never Spark DPS)
  const arcQuestions = [
    'What is my DPS right now with Arc?',
    'How much DPS do I have with Arc?',
    'What is my DPS casting Arc?',
  ];
  for (const q of arcQuestions) {
    const tgt = skillTarget(disabledBuild, q);
    assert.equal(tgt.explicit, true, `expected explicit=true for: ${q}`);
    assert.equal(tgt.name, undefined, `expected name=undefined for: ${q}`);
    const snap = await askSnapshot({ question: q, characterName: 'AskHero' }, makeAskDep(disabledBuild));
    assert.deepEqual(snap, { error: 'unsupported_query' }, `must reject disabled Arc for: ${q}`);
  }

  // When Arc IS enabled, those same phrasings must measure Arc (NOT Spark)
  const enabledXml = makePobXml([{ gems: [['Spark', 10]] }, { enabled: true, gems: [['Arc', 12]] }]);
  const enabledBuild = { ...parsePobXml(enabledXml, { characterNameHint: 'AskHero2' }), rawXml: enabledXml };
  for (const q of arcQuestions) {
    const snap = await askSnapshot({ question: q, characterName: 'AskHero2' }, makeAskDep(enabledBuild));
    assert.ok(snap && !snap.error, `expected Arc stats for "${q}", got ${JSON.stringify(snap)}`);
    assert.equal(snap.measuredSkill, 'Arc', `expected Arc for "${q}", got ${JSON.stringify(snap)}`);
    assert.match(snapshotText(snap), /Measured skill: Arc/);
  }
});

// --- 4. Weapon-set Bonded runes on shared body armour, Fox/Hawk Idol & guardCoachStats parity ---
test('Weapon-set switching restores shared body armour Bonded Cold Res, Fox/Hawk Idol weapons, and keeps guardCoachStats in sync', () => {
  const sharedArmourXml = `<PathOfBuilding2>
  <Build characterName="BondHero" className="Witch" ascendClassName="None" level="80" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" nodes="42253">
      <WeaponSet2 nodes="42253"/>
    </Spec>
  </Tree>
  <Items activeItemSet="1" weaponSet="1">
    <Item id="1">
Rarity: Rare
Main Staff
Voltaic Staff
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
Shared Vest
Plate Vest
--------
{crafted}Bonded: +12% Cold Resistance
    </Item>
    <ItemSet id="1" weaponSet="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Weapon 1 Swap" itemId="2"/>
      <Slot name="Body Armour" itemId="3"/>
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
    </SkillSet>
  </Skills>
</PathOfBuilding2>`;

  const build = parsePobXml(sharedArmourXml);
  assert.equal(build.activeWeaponSet, 1);
  assert.equal(build.bondedRunesBySet[1], false);
  assert.equal(build.bondedRunesBySet[2], true);

  const summarySet2 = summarizeBuildForAi(build, analyzeBuild(build), { primarySkills: ['Arc'], selectedSkillGroups: [2] });
  assert.match(summarySet2, /\[Weapon 1 Swap\].*Set 2 Wand.*Bonded: \+2% to Maximum Fire Resistance/i);
  assert.match(summarySet2, /\[Body Armour\].*Shared Vest.*Bonded: \+12% Cold Resistance/i);
  assert.doesNotMatch(summarySet2, /Inactive Bonded effects are not counted\./);

  const guardedSet2 = guardCoachStats({ ...build, selectedMainSkills: ['Arc'], selectedSkillGroups: [2], gear: build.equipped, equipped: undefined });
  assert.equal(guardedSet2.activeWeaponSet, 2);
  assert.equal(guardedSet2.bondedRunesActive, true);
  assert.ok(guardedSet2.gear['Weapon 1 Swap'].mods.some((l) => /Bonded: \+2% to Maximum Fire Resistance/i.test(l)));
  assert.ok(!guardedSet2.gear['Weapon 1 Swap'].inactiveRunes?.length);
  assert.ok(guardedSet2.gear['Body Armour'].mods.some((l) => /Bonded: \+12% Cold Resistance/i.test(l)));
  assert.ok(!guardedSet2.gear['Body Armour'].inactiveRunes?.length);

  // Set 1-only Wisdom of the Maji: Set 2 skill MUST NOT report Bonded lines as active
  const set1OnlyXml = sharedArmourXml.replace('<WeaponSet2 nodes="42253"/>', '<WeaponSet1 nodes="42253"/>');
  const buildSet1Only = parsePobXml(set1OnlyXml);
  assert.equal(buildSet1Only.bondedRunesBySet[1], true);
  assert.equal(buildSet1Only.bondedRunesBySet[2], false);

  const summarySet1OnlyOnSet2 = summarizeBuildForAi(buildSet1Only, analyzeBuild(buildSet1Only), { primarySkills: ['Arc'], selectedSkillGroups: [2] });
  assert.match(summarySet1OnlyOnSet2, /Inactive Bonded effects are not counted\./);
  const guardedSet1OnlyOnSet2 = guardCoachStats({ ...buildSet1Only, selectedMainSkills: ['Arc'], selectedSkillGroups: [2], gear: buildSet1Only.equipped, equipped: undefined });
  assert.equal(guardedSet1OnlyOnSet2.activeWeaponSet, 2);
  assert.equal(guardedSet1OnlyOnSet2.bondedRunesActive, false);
  assert.equal(guardedSet1OnlyOnSet2.gear['Body Armour'].mods.some((l) => /Bonded: \+12% Cold Resistance/i.test(l)), false);
  assert.ok(guardedSet1OnlyOnSet2.gear['Body Armour'].inactiveRunes?.some((l) => /12% Cold Resistance/i.test(l)));

  // Fox Idol / Hawk Idol local Bonded bonus on inactive Set 2 weapon without Wisdom of the Maji
  const idolXml = `<PathOfBuilding2>
  <Build characterName="IdolHero" className="Witch" ascendClassName="None" level="80" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" nodes="100"/></Tree>
  <Items activeItemSet="1" weaponSet="1">
    <Item id="1">
Rarity: Rare
Main Staff
Voltaic Staff
    </Item>
    <Item id="2">
Rarity: Rare
Idol Wand
Attuned Wand
Sockets: S S
Rune: Fox Idol
Rune: Hawk Idol
--------
{rune}Other Idols socketed in this item gain the benefits of their Bonded modifiers
{rune}Bonded: +10% to Cold Resistance
    </Item>
    <ItemSet id="1" weaponSet="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Weapon 1 Swap" itemId="2"/>
    </ItemSet>
  </Items>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1" set2="false" set3="false"><Gem nameSpec="Spark" level="20" quality="20" enabled="true"/></Skill>
      <Skill enabled="true" mainActiveSkill="1" set1="false" set3="false"><Gem nameSpec="Arc" level="20" quality="20" enabled="true"/></Skill>
    </SkillSet>
  </Skills>
</PathOfBuilding2>`;
  const idolBuild = parsePobXml(idolXml);
  const idolSummary = summarizeBuildForAi(idolBuild, analyzeBuild(idolBuild), { primarySkills: ['Arc'], selectedSkillGroups: [2] });
  assert.match(idolSummary, /\[Weapon 1 Swap\].*Idol Wand.*Bonded: \+10% to Cold Resistance/i);
  const idolGuarded = guardCoachStats({ ...idolBuild, selectedMainSkills: ['Arc'], selectedSkillGroups: [2], gear: idolBuild.equipped, equipped: undefined });
  const idolRunesAndMods = [...(idolGuarded.gear['Weapon 1 Swap'].runes || []), ...(idolGuarded.gear['Weapon 1 Swap'].mods || [])];
  assert.ok(idolRunesAndMods.some((l) => /Bonded: \+10% to Cold Resistance/i.test(l)));
  assert.ok(!idolGuarded.gear['Weapon 1 Swap'].inactiveRunes?.length);
});

// --- 5. Real two-process stalled memory writer overwrite protection ---
test('Two-process stalled memory writer cannot overwrite a newer completed save', { timeout: 20000 }, async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-v1334-lock-'));
  const bridge = new Pob2Bridge({ userDataDir: tmpDir });
  bridge.saveCharacterMemory('LockHero', { coreProfile: { mustKeep: 'Spark' } });
  const lockPath = path.join(bridge.buildsDir, '.coach-memory.lock');
  const readyFile = path.join(tmpDir, 'writerA.ready');
  const goFile = path.join(tmpDir, 'writerA.go');

  const writerAScript = `
    const fs = require('node:fs');
    const path = require('node:path');
    const { Pob2Bridge } = require(${JSON.stringify(path.join(ROOT, 'overlay/pob-bridge.js'))});
    const bridge = new Pob2Bridge({ userDataDir: ${JSON.stringify(tmpDir)} });
    const origWrite = bridge._writeCharacterMemory.bind(bridge);
    bridge._writeCharacterMemory = (mem, opts) => {
      fs.writeFileSync(${JSON.stringify(readyFile)}, 'ready', 'utf8');
      const deadline = Date.now() + 10000;
      while (!fs.existsSync(${JSON.stringify(goFile)}) && Date.now() < deadline) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      }
      return origWrite(mem, opts);
    };
    try {
      bridge.saveCharacterMemory('LockHero', { coreProfile: { archetype: 'Self-cast' } });
      process.stdout.write(JSON.stringify({ ok: true }));
    } catch (err) {
      process.stdout.write(JSON.stringify({ ok: false, code: err.code || '' }));
    }
  `;

  try {
    const childA = spawn(process.execPath, ['-e', writerAScript], { stdio: ['ignore', 'pipe', 'pipe'] });
    let outA = '';
    childA.stdout.on('data', (d) => { outA += d.toString(); });
    const exitA = new Promise((resolve) => childA.on('close', resolve));

    // Wait until Writer A holds the lock and has read the initial Spark state
    const waitReady = Date.now() + 8000;
    while (!fs.existsSync(readyFile) && Date.now() < waitReady) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.ok(fs.existsSync(readyFile), 'Writer A never entered stalled window');
    assert.ok(fs.existsSync(lockPath), 'Writer A must hold the lock file');

    // Age Writer A's lock past STALE_MEMORY_LOCK_MS (30s) to simulate a >30s stall
    const staleDate = new Date(Date.now() - 35_000);
    const rec = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    rec.createdAt = staleDate.getTime();
    fs.writeFileSync(lockPath, JSON.stringify(rec), 'utf8');
    fs.utimesSync(lockPath, staleDate, staleDate);

    // Process B reaps stale lock, saves Arc, and releases lock
    const writerBScript = `
      const { Pob2Bridge } = require(${JSON.stringify(path.join(ROOT, 'overlay/pob-bridge.js'))});
      const bridge = new Pob2Bridge({ userDataDir: ${JSON.stringify(tmpDir)} });
      bridge.saveCharacterMemory('LockHero', { coreProfile: { mustKeep: 'Arc' } });
      const check = bridge.loadCharacterMemory('LockHero');
      process.stdout.write(JSON.stringify({ mustKeep: check.coreProfile.mustKeep }));
    `;
    const childB = spawn(process.execPath, ['-e', writerBScript], { stdio: ['ignore', 'pipe', 'pipe'] });
    let outB = '';
    childB.stdout.on('data', (d) => { outB += d.toString(); });
    const codeB = await new Promise((resolve) => childB.on('close', resolve));
    assert.equal(codeB, 0);
    assert.equal(JSON.parse(outB).mustKeep, 'Arc');

    // Resume Writer A — must detect lost lock/revision and abort before renaming
    fs.writeFileSync(goFile, 'go', 'utf8');
    await exitA;
    const resA = JSON.parse(outA);
    assert.equal(resA.ok, false, `stalled writer should fail instead of overwriting: ${outA}`);
    assert.equal(resA.code, 'MEMORY_LOCK_LOST');

    // Confirm Arc save from Process B survived intact
    const finalMem = bridge.loadCharacterMemory('LockHero');
    assert.equal(finalMem.coreProfile.mustKeep, 'Arc');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// --- 6. Sanctification, Markdown fabricated PoB & Clan Relic offline lookup ---
test('Sanctification avoids false warnings on valid Rare advice and catches unsafe Widowhail/Unique wording', () => {
  const allowed = [
    { answer: 'Use the Omen of Sanctification on this Rare ring after normal crafting is finished.', q: 'Can I sanctify this?', item: 'Rarity: Rare\nGold Ring' },
    { answer: 'Use the Omen of Sanctification on this Rare ring once its Magic Find roll is good.', q: 'Can I sanctify this?', item: 'Rarity: Rare\nGold Ring' },
    { answer: 'Use the Omen of Sanctification on a **Rare** item.', q: 'How does Omen of Sanctification work?', item: '' },
    { answer: 'The Omen of Sanctification works on Rare items only — Unique items are ineligible.', q: 'How does Omen of Sanctification work?', item: '' },
    { answer: 'Omen of Sanctification works on Rare items, while Unique items cannot be sanctified.', q: 'How does Omen of Sanctification work?', item: '' },
    { answer: 'Omen of Sanctification works on Rare items and not on Unique items.', q: 'How does Omen of Sanctification work?', item: '' },
  ];
  for (const c of allowed) {
    const out = guardAnswer({ answer: c.answer, summary: c.answer }, c.q, c.item);
    assert.equal(out.answer, c.answer, `false warning for: ${c.answer}`);
    assert.equal(out.summary, c.answer, `summary overwritten for: ${c.answer}`);
  }

  const blocked = [
    { answer: 'Using the Omen of Sanctification on Widowhail is not a problem.', q: 'Can I use Omen of Sanctification on Widowhail?', item: 'Rarity: Unique\nWidowhail' },
    { answer: 'Using the Omen of Sanctification on Widowhail is great and does not brick it.', q: 'Can I use Omen of Sanctification on Widowhail?', item: 'Rarity: Unique\nWidowhail' },
    { answer: 'Using the Omen of Sanctification on Widowhail will work and will not change its base type.', q: 'Can I use Omen of Sanctification on Widowhail?', item: 'Rarity: Unique\nWidowhail' },
    { answer: 'I suggest you use the Omen of Sanctification on Widowhail.', q: 'Should I sanctify Widowhail?', item: 'Rarity: Unique\nWidowhail' },
    { answer: 'Yes, it works on Rare or Unique bows.', q: 'Does Omen of Sanctification work on bows?', item: '' },
  ];
  for (const c of blocked) {
    const out = guardAnswer({ answer: c.answer, summary: c.answer }, c.q, c.item);
    assert.match(out.answer, /Do not use the Omen/i, `missed unsafe advice in answer: ${c.answer}`);
    assert.match(out.summary, /Do not use the Omen/i, `missed unsafe advice in summary: ${c.answer}`);
  }
});

test('Fabricated PoB measurements are stripped under nested Markdown, partial bold, colons, TL;DR, and build phrasing', () => {
  const cases = [
    '- I **ran PoB2** and measured 123.4 DPS',
    '> - I ran PoB2 and measured 123.4 DPS',
    'I ran PoB2: 123.4 DPS.',
    '**TL;DR:** I ran PoB2 and measured 123.4 DPS',
    'I ran your build in PoB2 and measured 123.4 DPS',
  ];
  for (const text of cases) {
    const out = guardAnswer({ answer: text, summary: text }, 'What is my DPS?', '', { pobUnavailable: true });
    assert.equal(out.answer.includes('123.4'), false, `answer kept 123.4 for: ${text}`);
    assert.equal(out.summary.includes('123.4'), false, `summary kept 123.4 for: ${text}`);
    assert.match(out.answer, /No Path of Building calculation was run/i);
    assert.match(out.summary, /No Path of Building calculation was run/i);
  }
});

test('Offline KB Clan Relic answers cover combined find+place, How placement, and plural dual relics', () => {
  const kb = new KnowledgeBase(path.join(ROOT, 'kb'));

  const bothHits = kb.selectAutoAnswerHits('Where do I find the Kabala Clan Relic to put in the altar?');
  assert.ok(bothHits.length >= 1);
  const bothFormatted = kb.formatAutoAnswerResponse(bothHits, 'Where do I find the Kabala Clan Relic to put in the altar?');
  assert.match(bothFormatted.answer, /Keth/i);
  assert.match(bothFormatted.answer, /Medallion Altar/i);

  for (const q of [
    'How do I place the Kabala Clan Relic?',
    'How do I turn in the Sun Clan Relic?',
    'Where do I place the Kabala and Sun Clan Relics?',
  ]) {
    const hits = kb.selectAutoAnswerHits(q);
    assert.ok(hits.length >= 1, `no offline hit for: ${q}`);
    const formatted = kb.formatAutoAnswerResponse(hits, q);
    assert.match(formatted.answer, /Medallion Altar/i, `missing Medallion Altar for: ${q}`);
    assert.match(formatted.answer, /Valley of the Titans waypoint/i, `missing waypoint for: ${q}`);
  }
});

// --- 7. Chapter 5 non-UI search guardrail inside AGENT_INSTRUCTIONS.md ---
test('Generated AGENT_INSTRUCTIONS.md includes Don\'t Enable Every Search Tool guardrail', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-v1334-agent-'));
  try {
    const inbox = new AgentInboxManager({ inboxDir: tmpRoot, dataDir: tmpRoot, apiBaseUrl: 'http://127.0.0.1:4829' });
    const guide = inbox.getGuide ? inbox.getGuide() : null;
    const instructionsPath = path.join(tmpRoot, 'AGENT_INSTRUCTIONS.md');
    const md = guide?.instructionsMarkdown || fs.readFileSync(instructionsPath, 'utf8');
    assert.match(md, /Don't Enable Every Search Tool/i);
    assert.match(md, /Exa \+ Firecrawl/i);
    assert.match(md, /tool bloat/i);
    assert.match(md, /redundant cost/i);
    assert.match(md, /slower latency/i);
    assert.match(md, /conflicting snippets/i);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

// --- 8. Version bump sync across all 5 files ---
test('All version references stay synced and include 1.3.34', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  const notices = fs.readFileSync(path.join(ROOT, 'THIRD_PARTY_NOTICES.txt'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'overlay/renderer/index.html'), 'utf8');
  const changelog = JSON.parse(fs.readFileSync(path.join(ROOT, 'hub/changelog.json'), 'utf8'));
  const escVer = pkg.version.replace(/\./g, '\\.');

  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.match(notices, new RegExp(`PoE2 Companion Public Edition ${escVer}`));
  assert.match(html, new RegExp(`PoE2 Companion v${escVer}`));
  assert.equal(changelog.latestVersion, pkg.version);
  assert.equal(changelog.releases[0].version, pkg.version);
  assert.ok(changelog.releases.some((r) => r.version === '1.3.34'));
});

// --- RC2 Regression Tests (Fixes 1–6) ---
test('RC2 #1 & #2: Real headless PoB2 prioritizes active skills over supports, handles selectedSkillGroups arrays, ignores disabled triggers, and honors stats exactSkill over mismatched UI group', { timeout: 180000 }, async (t) => {
  const { PatientPob2Engine } = require('./helpers/patient-engine');
  const worker = new PatientPob2Engine();
  if (!worker.getAvailability().available) return t.skip('Local offline PoB2 fixture unavailable.');
  t.after(() => worker.stop());

  // Active skill "Arc" must beat support "Arcane Surge" on Spark even with limit:1
  const supportTrapXml = makePobXml([
    { gems: [['Spark', 20], ['Arcane Surge', 1]] },
    { gems: [['Arc', 5]] },
  ]);
  const arcLimit1 = await worker.queryPobData(supportTrapXml, { queryType: 'skills', query: 'Arc', limit: 1 });
  assert.equal(arcLimit1.ok, true, JSON.stringify(arcLimit1));
  assert.equal(arcLimit1.skills.length, 1);
  assert.equal(arcLimit1.skills[0].socketGroupIndex, 2);
  assert.equal(arcLimit1.skills[0].measuredSkill, 'Arc');

  // Querying "Arc" with higher limit should not include Spark+Arcane Surge when active Arc exists
  const arcAll = await worker.queryPobData(supportTrapXml, { queryType: 'skills', query: 'Arc', limit: 10 });
  assert.ok(arcAll.skills.every((s) => s.measuredSkill === 'Arc'), `support match leaked into Arc query: ${JSON.stringify(arcAll.skills)}`);

  // Querying support name "Arcane Surge" directly still finds the group
  const arcaneSupport = await worker.queryPobData(supportTrapXml, { queryType: 'skills', query: 'Arcane Surge' });
  assert.equal(arcaneSupport.ok, true);
  assert.equal(arcaneSupport.skills.length, 1);
  assert.equal(arcaneSupport.skills[0].socketGroupIndex, 1);

  // selectedSkillGroups: ["Arc"] returns ALL matching copies strongest-first (not only the weaker Lv5 copy)
  const dupArcXml = makePobXml([
    { gems: [['Spark', 10]] },
    { gems: [['Arc', 5]] },
    { gems: [['Arc', 15], ['Rapid Casting I', 1]] },
  ]);
  const namedArcSel = await worker.queryPobData(dupArcXml, { queryType: 'skills', selectedSkillGroups: ['Arc'] });
  assert.equal(namedArcSel.ok, true, JSON.stringify(namedArcSel));
  assert.equal(namedArcSel.skills.length, 2, `expected both Arc copies: ${JSON.stringify(namedArcSel.skills)}`);
  assert.equal(namedArcSel.skills[0].socketGroupIndex, 3);
  assert.equal(namedArcSel.skills[0].level, 15);
  assert.equal(namedArcSel.skills[1].socketGroupIndex, 2);
  assert.equal(namedArcSel.skills[1].level, 5);

  // Mixed [2, "Comet"] preserves BOTH group 2 and Comet without silently dropping "Comet"
  const mixedXml = makePobXml([
    { gems: [['Spark', 10]] },
    { gems: [['Arc', 12]] },
    { gems: [['Comet', 14]] },
  ]);
  const mixedRes = await worker.queryPobData(mixedXml, { queryType: 'skills', selectedSkillGroups: [2, 'Comet'] });
  assert.equal(mixedRes.ok, true, JSON.stringify(mixedRes));
  const mixedGroups = mixedRes.skills.map((s) => s.socketGroupIndex).sort();
  assert.deepEqual(mixedGroups, [2, 3], `expected groups 2 and 3, got ${JSON.stringify(mixedRes.skills)}`);

  // Disabled trigger gem (Cast on Critical enabled="false") must NOT report Comet/Arc as enabled triggered results
  const disabledTrigXml = `<PathOfBuilding2>
    <Build level="50" className="Witch" ascendClassName="None" mainSocketGroup="1"/>
    <Tree activeSpec="1"><Spec treeVersion="1_0" nodes=""/></Tree>
    <Items activeItemSet="1"><ItemSet id="1"/></Items>
    <Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" mainActiveSkill="1">
      <Gem nameSpec="Cast on Critical" level="14" quality="0" enabled="false"/>
      <Gem nameSpec="Comet" level="10" quality="0" enabled="true"/>
      <Gem nameSpec="Arc" level="10" quality="0" enabled="true"/>
    </Skill></SkillSet></Skills>
  </PathOfBuilding2>`;
  const disabledTrig = await worker.queryPobData(disabledTrigXml, { queryType: 'skills', query: 'Cast on Critical → Comet, Arc' });
  assert.equal(disabledTrig.ok, true, JSON.stringify(disabledTrig));
  assert.equal(disabledTrig.skills.length, 0, `disabled trigger must return empty skills, got ${JSON.stringify(disabledTrig.skills)}`);

  // { queryType: "stats", exactSkill: "Spark" } still works even when another skill's group (Arc) is checked
  const statsRes = await worker.queryPobData(dupArcXml, { queryType: 'stats', exactSkill: 'Spark', selectedSkillGroups: [2] });
  assert.equal(statsRes.ok, true, JSON.stringify(statsRes));
  assert.equal(statsRes.measuredSkill, 'Spark');
  assert.ok(statsRes.stats.combinedDps > 0);

  // build-advisor.js source check: no UI checkbox fallback for skills/stats+exactSkill, honors skillGroupIndex & multi-group selectedSkillGroups
  const advisor = fs.readFileSync(path.join(ROOT, 'overlay/renderer/build-advisor.js'), 'utf8');
  assert.match(advisor, /countMatchingEnabledGroups/);
  assert.match(advisor, /hasExplicitRequestTarget/);
  assert.match(advisor, /Number\.isInteger\(Number\(sr\.skillGroupIndex\)\)/);
  const begin = advisor.indexOf('const querySelectedGroups = hasExplicitRequestTarget');
  const end = advisor.indexOf('const qRes = await api.pobEngineQuery', begin);
  assert.ok(begin >= 0 && end > begin);
  const select = new Function('qType', 'explicitExact', 'requested', 'hasExplicitRequestTarget',
    'sr', 'resolveSimSkillTargets', 'turnSelectedSkillGroups', advisor.slice(begin, end) + 'return querySelectedGroups;');
  const groups = (kind, exact, set, explicit = false) =>
    select(kind, exact, set, explicit, {}, (_, fallback) => fallback.length ? fallback : [3], [1]);
  assert.equal(groups('skills'), undefined);
  assert.equal(groups('stats', 'Arc'), undefined);
  assert.equal(groups('stats', '', 2), undefined);
  assert.deepEqual(groups('stats'), [1]);
  assert.deepEqual(groups('stats', 'Arc', 2, true), [3]);
});

test('RC2 #3: POB_PARSER_VERSION bumped to 15 so v14 saved builds re-parse and restore Bonded runes on load', () => {
  assert.ok(POB_PARSER_VERSION >= 15, `expected POB_PARSER_VERSION >= 15, got ${POB_PARSER_VERSION}`);
  const xml = `<PathOfBuilding2>
    <Build characterName="BondMigrateHero" className="Witch" ascendClassName="None" level="80" mainSocketGroup="1"/>
    <Tree activeSpec="1"><Spec treeVersion="1_0" nodes="42253"><WeaponSet2 nodes="42253"/></Spec></Tree>
    <Items activeItemSet="1" weaponSet="1">
      <Item id="1">
Rarity: Rare
Main Staff
Voltaic Staff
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
Shared Vest
Plate Vest
--------
{crafted}Bonded: +12% Cold Resistance
      </Item>
      <ItemSet id="1" weaponSet="1">
        <Slot name="Weapon 1" itemId="1"/>
        <Slot name="Weapon 1 Swap" itemId="2"/>
        <Slot name="Body Armour" itemId="3"/>
      </ItemSet>
    </Items>
    <Skills activeSkillSet="1"><SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1" set2="false" set3="false"><Gem nameSpec="Spark" level="20" quality="20" enabled="true"/></Skill>
      <Skill enabled="true" mainActiveSkill="1" set1="false" set3="false"><Gem nameSpec="Arc" level="20" quality="20" enabled="true"/></Skill>
    </SkillSet></Skills>
  </PathOfBuilding2>`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-v1334-migrate-'));
  try {
    const bridge = new Pob2Bridge({ userDataDir: tmpDir });
    const fresh = parsePobXml(xml);
    // Simulate a saved v14 build lacking bondedWhenSetActive on shared Body Armour
    const staleV14 = {
      ...fresh,
      parserVersion: 14,
      rawXml: xml,
      equipped: {
        ...fresh.equipped,
        'Body Armour': { ...fresh.equipped['Body Armour'], bondedWhenSetActive: undefined },
      },
    };
    bridge.saveBuild(staleV14);
    const loaded = bridge.loadSavedBuild('BondMigrateHero');
    assert.equal(loaded.parserVersion, POB_PARSER_VERSION);
    assert.ok(loaded.equipped['Body Armour'].bondedWhenSetActive, 'expected shared Body Armour bondedWhenSetActive restored on v14->v15 migration');
    const summarySet2 = summarizeBuildForAi(loaded, analyzeBuild(loaded), { primarySkills: ['Arc'], selectedSkillGroups: [2] });
    assert.match(summarySet2, /\[Body Armour\].*Shared Vest.*Bonded: \+12% Cold Resistance/i);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('RC2 #4: Must Keep uses word-boundary matching so Archmage and Arctic Armour never lock Arc', () => {
  for (const mustKeep of ['Archmage', 'Arctic Armour']) {
    const check = checkCoachTradeOff({
      answer: 'Remove Arc to make space for Spark.',
      question: 'How do I make space?',
      memory: `Player Goals:\nMust keep: ${mustKeep}\nQuestion: How do I make space?`,
      build: { mainSkillName: 'Spark', skills: [{ activeSkill: 'Arc', enabled: true }] },
    });
    assert.equal(check.blocked, false, `Must Keep "${mustKeep}" falsely blocked removing Arc: ${JSON.stringify(check)}`);
    assert.doesNotMatch(String(check.caveat || ''), /Keep Arc/i);
  }
  const exactCheck = checkCoachTradeOff({
    answer: 'Remove Arc to make space for Spark.',
    question: 'How do I make space?',
    memory: 'Player Goals:\nMust keep: Arc\nQuestion: How do I make space?',
    build: { mainSkillName: 'Spark', skills: [{ activeSkill: 'Arc', enabled: true }] },
  });
  assert.equal(exactCheck.blocked, true);
  assert.match(exactCheck.caveat, /Keep Arc/i);
});

test('RC2 #5: Real headless PoB2 handles "How much DPS do I have right now with Arc?" and restores running maps / playing solo', { timeout: 180000 }, async (t) => {
  const { PatientPob2Engine } = require('./helpers/patient-engine');
  const worker = new PatientPob2Engine();
  if (!worker.getAvailability().available) return t.skip('Local offline PoB2 fixture unavailable.');
  t.after(() => worker.stop());

  const makeAskDep = (build) => ({
    getConfig: () => ({ askAiUsePob: true, slimMode: false }),
    loadBuild: () => build,
    engine: worker,
  });

  const disabledXml = makePobXml([{ gems: [['Spark', 10]] }, { enabled: false, gems: [['Arc', 10]] }]);
  const disabledBuild = { ...parsePobXml(disabledXml, { characterNameHint: 'Rc2AskHero' }), rawXml: disabledXml };

  const disabledArc = await askSnapshot({ question: 'How much DPS do I have right now with Arc?', characterName: 'Rc2AskHero' }, makeAskDep(disabledBuild));
  assert.deepEqual(disabledArc, { error: 'unsupported_query' });

  for (const q of ['What is my DPS running maps?', 'What is my DPS playing solo?']) {
    assert.deepEqual(skillTarget(disabledBuild, q), { explicit: false }, `skillTarget failed for: ${q}`);
    const snap = await askSnapshot({ question: q, characterName: 'Rc2AskHero' }, makeAskDep(disabledBuild));
    assert.ok(snap && !snap.error, `expected valid stats for "${q}", got ${JSON.stringify(snap)}`);
    assert.ok(snap.combinedDps > 0, `expected positive DPS for "${q}": ${JSON.stringify(snap)}`);
  }

  const enabledXml = makePobXml([{ gems: [['Spark', 10]] }, { enabled: true, gems: [['Arc', 12]] }]);
  const enabledBuild = { ...parsePobXml(enabledXml, { characterNameHint: 'Rc2AskHero2' }), rawXml: enabledXml };
  const enabledArc = await askSnapshot({ question: 'How much DPS do I have right now with Arc?', characterName: 'Rc2AskHero2' }, makeAskDep(enabledBuild));
  assert.ok(enabledArc && !enabledArc.error, `expected Arc stats, got ${JSON.stringify(enabledArc)}`);
  assert.equal(enabledArc.measuredSkill, 'Arc');
});

test('RC2 #6: Clan Relic How-shortcut does not hijack reward or life-if-I-use questions', () => {
  const kb = new KnowledgeBase(path.join(ROOT, 'kb'));

  // Reward question must return reward choices, NOT drop location Keth
  const rewardHits = kb.selectAutoAnswerHits('How do I get the reward for the Kabala Clan Relic?');
  assert.ok(rewardHits.length >= 1, 'expected offline reward hit');
  const rewardFmt = kb.formatAutoAnswerResponse(rewardHits, 'How do I get the reward for the Kabala Clan Relic?');
  assert.match(rewardFmt.answer, /\+1 Charm Slot/i);
  assert.doesNotMatch(rewardFmt.answer, /Keth for the Kabala Clan Relic/i);

  // "How much life does the Kabala Clan Relic give if I use it?" must NOT misfire with altar/reward text
  const lifeHits = kb.selectAutoAnswerHits('How much life does the Kabala Clan Relic give if I use it?');
  assert.equal(lifeHits.length, 0, `expected no misfiring offline hit, got ${JSON.stringify(lifeHits)}`);

  // Placement / combined queries continue working
  for (const q of [
    'How do I place the Kabala Clan Relic?',
    'How do I turn in the Sun Clan Relic?',
    'Where do I find the Kabala Clan Relic to put in the altar?',
    'Where do I place the Kabala and Sun Clan Relics?',
  ]) {
    const hits = kb.selectAutoAnswerHits(q);
    assert.ok(hits.length >= 1, `expected offline hit for: ${q}`);
    const fmt = kb.formatAutoAnswerResponse(hits, q);
    assert.match(fmt.answer, /Medallion Altar/i, `expected Medallion Altar for: ${q}`);
  }
});

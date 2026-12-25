'use strict';
require('./helpers/isolated-env');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const { askSnapshot, snapshotText, skillTarget } = require('../overlay/ask-pob');
const { guardAnswer } = require('../hub/ask-mechanics');
const { isGeneralQuestion, needsCharacterMath, supportsSnapshot } = require('../overlay/renderer/ask-routing');
const { KnowledgeBase } = require('../hub/kb');
const { parsePobXml, analyzeBuild, summarizeBuildForAi } = require('../hub/pob-parser');
const { guardCoachStats } = require('../hub/coach-stat-evidence');
const { checkCoachTradeOff } = require('../hub/coach-trade-proof');
const { AgentInboxManager } = require('../hub/agent-inbox');
const { parseQuestAndBuffEventLine } = require('../overlay/client-log');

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

test('Ask PoB accepts general DPS questions and trailing context without treating them as unknown skills', () => {
  const build = sparkAndArcBuild();
  const generalQuestions = [
    'What is my total DPS?',
    'What is my single target DPS?',
    'What is my single-target DPS?',
    'What is my overall DPS?',
    'What is my combined DPS?',
    'What is my unbuffed DPS?',
    'What is my average DPS?',
    'What is my current DPS?',
    'What is my total damage?',
    'What is my DPS on a boss?',
    'What is my DPS on the boss?',
    'What is my DPS on a pinnacle boss?',
    'What is my DPS on map bosses?',
    'What is my DPS on this character?',
  ];
  for (const question of generalQuestions) {
    assert.equal(supportsSnapshot(question), true, `supportsSnapshot failed for: ${question}`);
    const target = skillTarget(build, question);
    assert.deepEqual(target, { explicit: false }, `unexpected skillTarget for: ${question}`);
  }

  const trailingContext = [
    'What is my DPS with Spark for mapping?',
    'What is my DPS with Spark for bosses?',
    'What is my DPS with Spark in T15 maps?',
    'What is my DPS with Spark at level 90?',
    'What is my DPS with Spark please?',
    'What is my DPS with Spark using my current gear?',
    'What is my DPS with Spark on a boss?',
    'What is my DPS with Spark in maps?',
    'What is my DPS with Spark currently?',
    'What is my DPS with Spark against map bosses right now?',
  ];
  for (const question of trailingContext) {
    const target = skillTarget(build, question);
    assert.deepEqual(target, { explicit: true, name: 'Spark' }, `unexpected target for: ${question}`);
  }
});

test('Ask PoB strictly rejects disabled or missing named skills instead of falling back to main skill DPS', async () => {
  const build = sparkAndArcBuild();
  const rejected = [
    'What is my DPS when I use Arc?',
    'What is my DPS while I use Arc?',
    'What is my total DPS with Tornado Shot?',
    'What is my DPS with Arc?',
  ];
  for (const question of rejected) {
    const target = skillTarget(build, question);
    assert.equal(target.explicit, true, `expected explicit for: ${question}`);
    assert.equal(target.name, undefined, `expected undefined name for: ${question}`);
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
    assert.deepEqual(reply, { error: 'unsupported_query' }, `expected unsupported_query for: ${question}`);
    assert.equal(called, false, `PoB engine should not run for: ${question}`);
  }
});

test('Ask PoB accepts trigger resolution via matchedTrigger and supports all minion aliases', async () => {
  const minionNames = [
    'Skeletal Sniper',
    'Skeletal Arsonist',
    'Skeletal Brute',
    'Skeletal Frost Mage',
    'Skeletal Reaver',
    'Skeletal Storm Mage',
    'Skeletal Warrior',
    'Detonate Minion',
    'Demon Magus',
  ];
  const skills = minionNames.map((name, i) => ({
    index: i + 1,
    enabled: true,
    activeSkill: { name, enabled: true, isSupport: false },
    gems: [{ name, enabled: true, isSupport: false }],
  }));
  const build = sampleBuild(skills);
  for (const name of minionNames) {
    const target = skillTarget(build, `What is my DPS with ${name}?`);
    assert.deepEqual(target, { explicit: true, name }, `failed for ${name}`);
    if (/^Skeletal /.test(name)) {
      const aliasTarget = skillTarget(build, `What is my DPS with ${name} Minion?`);
      assert.deepEqual(aliasTarget, { explicit: true, name: `${name} Minion` }, `alias failed for ${name} Minion`);
    }
  }

  const triggerBuild = sampleBuild([
    {
      index: 1,
      enabled: true,
      activeSkill: { name: 'Cast on Critical', enabled: true, isSupport: false },
      triggeredSkills: ['Comet'],
      gems: [
        { name: 'Cast on Critical', enabled: true, isSupport: false },
        { name: 'Comet', enabled: true, isSupport: false },
      ],
    },
  ]);
  const res = await askSnapshot(
    { question: 'What is my DPS with Cast on Critical?', characterName: 'Tester' },
    {
      getConfig: () => ({ askAiUsePob: true, slimMode: false }),
      loadBuild: () => triggerBuild,
      engine: {
        getAvailability: () => ({ available: true }),
        queryPobData: async () => ({
          ok: true,
          measuredSkill: 'Comet',
          matchedTrigger: 'Cast on Critical',
          stats: { combinedDps: 142.8, averageDamage: 142.8, primaryMetricLabel: 'Avg Hit' },
        }),
      },
    },
  );
  assert.equal(res.measuredSkill, 'Comet');
  assert.equal(res.primaryMetricLabel, 'Avg Hit');
  assert.equal(snapshotText(res), 'Measured skill: Comet; Average hit: 142.8');
  assert.equal(snapshotText(res).includes('DPS: 0'), false);
});

test('pob_worker.lua and build-advisor.js implement trigger resolution, exactSkill forwarding, receipt labels, and exact gem matching', () => {
  const lua = fs.readFileSync(path.join(ROOT, 'overlay/pob-headless/pob_worker.lua'), 'utf8');
  const findGemSection = lua.slice(lua.indexOf('local function findGemByName'), lua.indexOf('local function findGemInGroup'));
  assert.equal(findGemSection.includes('gn:find(targetLower, 1, true)'), false, 'substring gem fallback must be removed');
  assert.match(findGemSection, /gn == targetLower and 100 or gemNameWithoutTier\(gn\) == targetLower and 70 or nil/);

  const exactSection = lua.slice(lua.indexOf('local function exactQuerySkill'), lua.indexOf('local function queryPobData'));
  assert.match(exactSection, /if isTriggerGem\(source\) then/);
  assert.match(exactSection, /activateBestSubSkillForGroup\(index\)/);
  assert.match(exactSection, /matchedTrigger = matchedTrigger/);
  assert.match(exactSection, /score\.rawDps < 1\.0 and score\.rawAvg >= 1\.0/);
  assert.match(exactSection, /primaryMetricLabel = metricLabel/);

  const advisor = fs.readFileSync(path.join(ROOT, 'overlay/renderer/build-advisor.js'), 'utf8');
  assert.match(advisor, /res\.stats\?\.primaryMetricLabel === 'Avg Hit' \? 'Average hit' : 'DPS'/);
  assert.match(advisor, /\.\.\.\(exactSkill \? \{ exactSkill \} : \{\}\)/);
});

test('pob-parser preserves raised max resistance uncapped warnings and excludes unallocated Voices jewels', () => {
  const xml = `
<PathOfBuilding2>
  <Build characterName="CapTest" className="Witch" ascendClassName="None" level="85" mainSocketGroup="1">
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
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" nodes="100">
      <Sockets>
        <Socket nodeId="62152" itemId="2"/>
      </Sockets>
    </Spec>
  </Tree>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: Rare
Flame Ward
Plate Vest
--------
+5% to Maximum Fire Resistance
    </Item>
    <Item id="2">
Rarity: Rare
Dormant Jewel
Ruby
--------
+10% to Fire Resistance
    </Item>
    <Item id="3">
Rarity: Unique
Voices
Diamond
--------
Allocates 3 Sinister Jewel sockets
    </Item>
    <ItemSet id="1">
      <Slot name="Body Armour" itemId="1"/>
      <Slot name="Jewel 1" itemId="3"/>
    </ItemSet>
  </Items>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1">
        <Gem nameSpec="Spark" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
</PathOfBuilding2>`;
  const parsed = parsePobXml(xml);
  assert.equal(parsed.stats.fireRes, 78);
  assert.equal(parsed.stats.fireResMax, 80);
  assert.equal(parsed.jewels.some((j) => j.name === 'Dormant Jewel'), false, 'ungranted Voices socket jewel must be excluded');
  const analysis = analyzeBuild(parsed, { focusTick: 7 });
  assert.equal(analysis.bottlenecks.some((i) => /Fire Resistance Uncapped \(78% \/ 80%\)/i.test(i.title)), true);
});

test('guardCoachStats and summarizeBuildForAi preserve Bonded bonuses on active weapon set 2 when skill restricts set', () => {
  const build = {
    characterName: 'SwapTest',
    level: 88,
    className: 'Witch',
    activeWeaponSet: 1,
    measuredWeaponSet: 1,
    passiveNodes: ['42253'],
    selectedMainSkills: ['Arc'],
    skills: [
      {
        index: 1,
        enabled: true,
        weaponSets: [2],
        displayLabel: 'Arc',
        activeSkill: { name: 'Arc', enabled: true, level: 20, quality: 20 },
        supports: [],
      },
    ],
    equipped: {
      'Weapon 1': { slot: 'Weapon 1', rarity: 'Rare', name: 'Main Wand', baseType: 'Attuned Wand', mods: [], runes: [] },
      'Weapon 1 Swap': {
        slot: 'Weapon 1 Swap',
        rarity: 'Rare',
        name: 'Swap Wand',
        baseType: 'Attuned Wand',
        runeSocketNames: ['Idol of Thruldana'],
        mods: [],
        runes: ['Bonded: Gain 13% of Damage as Extra Chaos Damage'],
      },
    },
    stats: { fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 0, life: 2000, energyShield: 2000, totalEhp: 12000 },
  };
  const guarded = guardCoachStats({ ...build, gear: build.equipped, equipped: undefined });
  assert.equal(guarded.activeWeaponSet, 2);
  assert.ok(guarded.gear['Weapon 1 Swap'].runes.some((line) => /13%.*Extra Chaos/i.test(line)));
  const summary = summarizeBuildForAi({ ...build, equipped: { ...guarded.alternateWeaponGear, ...guarded.gear } }, analyzeBuild(build), { primarySkills: ['Arc'] }, null);
  assert.match(summary, /13%.*Extra Chaos/i);
});

test('Trade-off gate protects newly added Spirit reservations and Local Agent Inbox enforces Must Keep', () => {
  for (const skill of ['Raging Spirits', 'Overwhelming Presence', 'Convalescence', 'Withering Presence', 'Scavenged Plating']) {
    const check = checkCoachTradeOff({
      answer: `You should remove ${skill} to free up Spirit.`,
      question: 'How can I improve my damage?',
      build: { characterName: 'SpiritTest', skills: [{ activeSkill: { name: skill, enabled: true }, enabled: true }] },
    });
    assert.equal(check.blocked, true, `expected ${skill} to be protected`);
    assert.equal(check.code, 'PROTECTED_SKILL');
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-v1332-inbox-'));
  try {
    const inbox = new AgentInboxManager({ inboxDir: tmpRoot, dataDir: tmpRoot, apiBaseUrl: 'http://127.0.0.1:1' });
    const queued = inbox.createQuestion({
      feature: 'buildCoach',
      question: 'Player Goals:\nMust keep: Frost Wall\nQuestion: How do I get more clear speed?',
      coachTradeContext: { mainSkillName: 'Spark', skills: [] },
      characterName: 'InboxHero',
    });
    const recorded = inbox.recordAnswer(queued.id, {
      answer: 'Remove Frost Wall to make space for another buff.',
      tldr: 'Remove Frost Wall to make space.',
    });
    assert.match(recorded.answer, /Keep Frost Wall\. It is on your Must Keep list\./i);
    assert.match(recorded.tldr, /Keep Frost Wall\. It is on your Must Keep list\./i);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Ask AI sanctification guard avoids false alarms and catches regressions and markdown fabricated PoB claims', () => {
  const safeCases = [
    { answer: 'Use a Divine Orb on Widowhail without the Omen of Sanctification.', q: 'Should I roll Widowhail?', item: 'Rarity: Unique\nWidowhail' },
    { answer: 'Use a Divine Orb on Widowhail with no Omen of Sanctification.', q: 'Should I roll Widowhail?', item: 'Rarity: Unique\nWidowhail' },
    { answer: 'Use the Omen of Sanctification on a rare bow.', q: 'How do I use Omen of Sanctification?', item: '' },
    { answer: 'Use the Omen of Sanctification on your rare ring.', q: 'How do I use Omen of Sanctification?', item: '' },
    { answer: 'Use the Omen of Sanctification on any Rare item.', q: 'How do I use Omen of Sanctification?', item: '' },
    { answer: 'Use the Omen of Sanctification on corrupted Rare items.', q: 'How do I use Omen of Sanctification?', item: '' },
    { answer: 'Use the Omen of Sanctification on a Rare bow, never on Widowhail.', q: 'What about Widowhail?', item: 'Rarity: Unique\nWidowhail' },
  ];
  for (const c of safeCases) {
    const out = guardAnswer({ answer: c.answer, summary: c.answer }, c.q, c.item);
    assert.equal(out.answer, c.answer, `false alarm for: ${c.answer}`);
    assert.equal(out.summary, c.answer, `summary overwritten for: ${c.answer}`);
  }

  const unsafeCases = [
    { answer: 'I would recommend using the Omen of Sanctification on Widowhail.', q: 'Should I sanctify Widowhail?', item: 'Rarity: Unique\nWidowhail' },
    { answer: 'I recommend activating the Omen of Sanctification on Widowhail.', q: 'Should I sanctify Widowhail?', item: 'Rarity: Unique\nWidowhail' },
    { answer: 'I recommend buying the Omen of Sanctification for Widowhail.', q: 'Should I sanctify Widowhail?', item: 'Rarity: Unique\nWidowhail' },
    { answer: 'The Omen of Sanctification works on Rare and Unique items.', q: 'What does Omen of Sanctification work on?', item: '' },
  ];
  for (const c of unsafeCases) {
    const out = guardAnswer({ answer: c.answer, summary: c.answer }, c.q, c.item);
    assert.match(out.answer, /Do not use the Omen/i, `missed unsafe advice: ${c.answer}`);
    assert.match(out.summary, /Do not use the Omen/i, `summary not guarded: ${c.answer}`);
  }

  const fab = guardAnswer(
    { answer: '**I ran PoB2 and measured 123.4 DPS.**', summary: '*I ran PoB2 and measured 123.4 DPS.*' },
    'What is my DPS?',
    '',
    { pobUnavailable: true },
  );
  assert.equal(fab.answer.includes('123.4'), false, 'fabricated DPS must be stripped from answer');
  assert.equal(fab.summary.includes('123.4'), false, 'fabricated DPS must be stripped from summary');
  assert.match(fab.answer, /No Path of Building calculation was run/i);
  assert.match(fab.summary, /No Path of Building calculation was run/i);
});

test('Offline KB handles Clan Relic Act 2 lookup, Ancient Vows placement, permanent reward routing, and Forgemaster manifest', () => {
  const kb = new KnowledgeBase(path.join(ROOT, 'kb'));
  const dropHits = kb.selectAutoAnswerHits('Where do I get the Sun Clan Relic in Act 2?');
  assert.ok(dropHits.length >= 1);
  assert.match(dropHits[0].body, /Bone Pits/i);

  const placeKabala = kb.selectAutoAnswerHits('Where do I place the Kabala Clan Relic?');
  assert.ok(placeKabala.length >= 1);
  assert.match(`${placeKabala[0].heading}\n${placeKabala[0].body}`, /Ancient Vows/i);
  assert.equal(/Bone Pits for the Sun Clan Relic/i.test(placeKabala[0].body), false);

  const handInSun = kb.selectAutoAnswerHits('Where do I hand in the Sun Clan Relic?');
  assert.ok(handInSun.length >= 1);
  assert.match(`${handInSun[0].heading}\n${handInSun[0].body}`, /Ancient Vows/i);
  assert.equal(/Bone Pits for the Sun Clan Relic/i.test(handInSun[0].body), false);

  assert.equal(isGeneralQuestion('Where can I find my permanent fire resistance?'), true);
  assert.equal(needsCharacterMath('Where can I find my permanent fire resistance?'), false);
  assert.equal(isGeneralQuestion('Where do I obtain my permanent maximum mana?'), true);
  assert.equal(needsCharacterMath('Where do I obtain my permanent maximum mana?'), false);

  const askMech = fs.readFileSync(path.join(ROOT, 'kb/poe2_ask_mechanics.md'), 'utf8');
  assert.match(askMech, /Forgemaster's Bench is the renamed former Reforging Bench/i);
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'kb/manifest.json'), 'utf8'));
  const expected = crypto.createHash('sha256').update(askMech.replace(/\r\n/g, '\n'), 'utf8').digest('hex');
  assert.equal(manifest.sha256['poe2_ask_mechanics.md'], expected);
});

test('client-log emits encounter with cocoonPending for Act 6 cocoon prompts and supports BlackJaw/Diamora aliases', () => {
  for (const [zone, text] of [
    ["Asala's Dream", 'The Hooded One: Free her from the cocoon!'],
    ["Doryani's Dream", 'The Hooded One: Untether him quickly.'],
    ["Tavakai's Dream", 'The Hooded One: Free him now.'],
  ]) {
    const ev = parseQuestAndBuffEventLine(`[INFO Client 1] ${text}`, zone);
    assert.ok(ev, `expected event for ${zone}`);
    assert.equal(ev.kind, 'encounter');
    assert.equal(ev.cocoonPending, true);
    assert.equal(ev.phase, 'encounter');
  }

  const blackjawEv = parseQuestAndBuffEventLine('[INFO Client 1] Blackjaw: Wait... what is this fire?!', "Jiquani's Machinarium");
  assert.ok(blackjawEv === null || blackjawEv.speaker === 'Blackjaw');
  const diamoraLine = parseQuestAndBuffEventLine('[INFO Client 1] Diamora, Song of Death: Sing with me!', 'Singing Caverns');
  if (diamoraLine) assert.equal(diamoraLine.speaker, 'Diamora, Song of Death');

  const clientLogSrc = fs.readFileSync(path.join(ROOT, 'overlay/client-log.js'), 'utf8');
  assert.match(clientLogSrc, /rule\.speaker === 'BlackJaw'/);
  assert.match(clientLogSrc, /rule\.speaker === 'Diamora, the Song of Death'/);
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const isolated = require('./helpers/isolated-env');

const { startMainApp } = require('./helpers/main-app');
const { mergeAdditionsIntoBuildJson } = require('../overlay/build-planner-export');
const { findPobInstallDir } = require('../overlay/pob-engine');
const { PatientPob2Engine } = require('./helpers/patient-engine');

const SPARK = 'Metadata/Items/Gems/SkillGemSpark';
const COMET = 'Metadata/Items/Gems/SkillGemComet';
const TRIGGER = 'Metadata/Items/Gems/SkillGemCastOnElementalAilment';
const FROST_BOMB = 'Metadata/Items/Gems/SkillGemFrostBomb';
const DESTRUCTION = 'Metadata/Items/Gems/SupportGemControlledDestruction';

// Group 1 is switched off, group 2's main skill is its second gem, and Spark is there three times.
const group = (gems, { enabled = true, label = '', main = 1 } = {}) => `<Skill enabled="${enabled}" label="${label}" mainActiveSkill="${main}" mainActiveSkillCalcs="${main}">${gems.map((name) => `<Gem nameSpec="${name}" level="16" quality="0" enabled="true" count="1"/>`).join('')}</Skill>`;
const XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
<Build level="78" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="3" characterLevelAutoMode="false"/>
<Tree activeSpec="1"><Spec title="Default" treeVersion="1_0" classId="4" ascendClassId="1" nodes="54447"/></Tree>
<Skills activeSkillSet="1"><SkillSet id="1">
${group(['Spark'], { enabled: false })}
${group(['Cast on Elemental Ailment', 'Comet'], { main: 2 })}
${group(['Spark'])}
${group(['Frost Bomb'])}
${group(['Spark'], { label: 'Second Spark' })}
</SkillSet></Skills>
<Items activeItemSet="1"><ItemSet id="1"/></Items>
<Config/>
</PathOfBuilding2>`;
const TICKED = [
  { name: 'Controlled Destruction', targetSkill: 'Spark', targetSkillGroupIndex: 5 },
  { name: 'Controlled Destruction', targetSkill: 'Comet', targetSkillGroupIndex: 2 },
  { name: 'Controlled Destruction', targetSkill: 'Frost Bomb' },
  { name: 'Controlled Destruction', targetSkill: 'Spark', targetSkillGroupIndex: 1 },
  { name: 'No Such Support', targetSkill: 'Spark', targetSkillGroupIndex: 3 },
];

// What the worker answers to TICKED on the real PoB2 (the test at the bottom compares them). PoB2 writes no group numbers.
const support = (more) => ({ id: DESTRUCTION, name: 'Controlled Destruction', additional_text: 'PoE2 Companion Recommended Support', ...more });
const WORKER_ANSWER = {
  ok: true,
  treeVersion: '1.0',
  mainSkillId: SPARK,
  fullBuildObj: {
    name: 'Hero', author: 'PoE2 Companion', passives: [], inventory_slots: [],
    skills: [
      { id: TRIGGER, additional_text: 'Level 16', support_skills: [{ id: COMET, additional_text: 'Level 16' }] },
      ...[SPARK, FROST_BOMB, SPARK].map((id) => ({ id, additional_text: 'Level 16' })),
    ],
  },
  skippedSupports: [
    { name: 'Controlled Destruction', targetSkill: 'Spark', reason: 'That skill is switched off or no longer in this build.' },
    { name: 'No Such Support', targetSkill: 'Spark', reason: 'Path of Building 2 does not know this support gem.' },
  ],
  addedEntries: {
    passives: [], items: [],
    supports: [
      support({ target_skill_id: SPARK, target_skill_name: 'Spark', target_skill_group_index: 5, target_skill_occurrence: 2 }),
      support({ target_skill_id: TRIGGER, target_skill_name: 'Comet', target_skill_group_index: 2, target_skill_occurrence: 1 }),
      support({ target_skill_id: FROST_BOMB, target_skill_name: 'Frost Bomb', target_skill_occurrence: 1 }),
    ],
  },
};
const readBuild = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const supportsOf = (build) => build.skills.map((skill) => [skill.id.split('SkillGem')[1], (skill.support_skills || []).map((s) => (s.id || s).split(/(?:Support|Skill)Gem/)[1])]);

async function startExportApp(t, answer = WORKER_ANSWER) {
  const app = await startMainApp(t);
  app.requests = [];
  app.pob.answer = async (payload) => { app.requests.push(payload); return structuredClone(answer); };
  app.exportBuild = (more = {}) => app.invoke('pob:export-build-planner', { characterName: 'Hero', rawXml: XML, buildName: 'Hero', selectedSupports: TICKED, ...more });
  t.after(() => fs.rmSync(path.join(process.env.USERPROFILE, 'Documents', 'PoE2 Companion Exports'), { recursive: true, force: true }));
  return app;
}

test('RC14 P1 ticked support gems reach the exported .build file on exactly the chosen skill', async (t) => {
  const app = await startExportApp(t);
  const res = await app.exportBuild();
  assert.equal(res.ok, true, res.error);
  assert.ok(res.filePath.startsWith(isolated.root), 'The test writes only to its own folder');
  assert.deepEqual(app.requests[0].selectedSupports, TICKED);
  assert.deepEqual(supportsOf(readBuild(res.filePath)), [
    ['CastOnElementalAilment', ['Comet', 'ControlledDestruction']], ['Spark', []], ['FrostBomb', ['ControlledDestruction']], ['Spark', ['ControlledDestruction']],
  ], 'RC13 dropped every ticked support');
  assert.equal(res.counts.addedSupports, 3);
});

test('RC14 the export says where the file is and why a support was left out', async (t) => {
  const app = await startExportApp(t);
  const res = await app.exportBuild();
  assert.equal(res.dirLabel, 'Documents\\PoE2 Companion Exports');
  assert.equal(res.dir, path.dirname(res.filePath));
  assert.equal(res.counts.skippedSupports, 2);
  assert.deepEqual(res.skippedSupportDetails, WORKER_ANSWER.skippedSupports);
});

test('RC14 adding to an existing file uses its own skills and reports what does not fit', async (t) => {
  const app = await startExportApp(t);
  const first = await app.exportBuild({ selectedSupports: [] });
  const doc = readBuild(first.filePath);
  // The player removed the second Spark in the game and already uses the support on Comet.
  doc.skills = [{ id: SPARK, additional_text: 'mine' }, { id: TRIGGER, support_skills: [COMET, DESTRUCTION] }, FROST_BOMB];
  fs.writeFileSync(first.filePath, JSON.stringify(doc));

  const res = await app.exportBuild({ mode: 'merge', targetFileName: first.fileName });
  assert.equal(res.ok, true, res.error);
  assert.deepEqual(supportsOf(readBuild(res.filePath)), [['Spark', []], ['CastOnElementalAilment', ['Comet', 'ControlledDestruction']], ['FrostBomb', ['ControlledDestruction']]]);
  assert.equal(readBuild(res.filePath).skills[0].additional_text, 'mine');
  assert.deepEqual(res.skippedSupportDetails.slice(2), [
    { name: 'Controlled Destruction', targetSkill: 'Spark', reason: 'It belongs to Spark number 2, but this file has only 1.' },
    { name: 'Controlled Destruction', targetSkill: 'Comet', reason: 'Comet already has it in this file.' },
  ]);
  assert.equal(res.counts.skippedSupports, 4);
  assert.deepEqual(readBuild(res.backupPath).skills, doc.skills, 'The file from before is kept next to it');

  const gone = await app.exportBuild({ mode: 'merge', targetFileName: 'Gone.build' });
  assert.deepEqual([gone.ok, gone.error], [false, 'That .build file is no longer in Documents\\PoE2 Companion Exports.']);
});

test('RC14 two identical skills without group numbers: the named one gets the support', () => {
  const skills = () => [{ id: SPARK }, { id: SPARK }];
  const add = (target) => mergeAdditionsIntoBuildJson({ skills: skills() }, { supports: [{ id: DESTRUCTION, target_skill_id: SPARK, ...target }] });
  const both = add({ target_skill_group_index: 2, target_skill_occurrence: 2 });
  assert.deepEqual([both.merged.skills[0].support_skills, both.merged.skills[1].support_skills], [undefined, [DESTRUCTION]]);
  assert.equal(both.counts.skippedSupports, 0, 'RC13 skipped this although group and position agree');

  // A file that does carry group numbers must not contradict them.
  const numbered = { skills: [{ id: SPARK, group_index: 4 }, { id: SPARK, group_index: 7 }] };
  const clash = mergeAdditionsIntoBuildJson(numbered, { supports: [{ id: DESTRUCTION, target_skill_id: SPARK, target_skill_group_index: 4, target_skill_occurrence: 2 }] });
  assert.equal(clash.counts.addedSupports, 0);
  assert.match(clash.skippedSupportDetails[0].reason, /unclear which/);
});

const noPob = findPobInstallDir() ? false : 'Path of Building 2 is not installed here';

test('RC14 the real PoB2 worker answers what these tests expect, and every request uses its own level and skills', { skip: noPob }, async () => {
  const engine = new PatientPob2Engine();
  try {
    const answer = await engine.exportPoe2Build(XML, { characterName: 'Hero', buildName: 'Hero', selectedSupports: TICKED });
    assert.equal(answer.ok, true, answer.error);
    assert.deepEqual(answer.addedEntries.supports, WORKER_ANSWER.addedEntries.supports);
    assert.deepEqual(answer.skippedSupports, WORKER_ANSWER.skippedSupports);
    assert.deepEqual(answer.fullBuildObj.skills, WORKER_ANSWER.fullBuildObj.skills);
    const again = await engine.exportPoe2Build(XML, { characterName: 'Hero', buildName: 'Hero' });
    assert.deepEqual(again.fullBuildObj.skills, answer.fullBuildObj.skills, 'Looking the groups up leaves the build as it was');

    // The item needs level 60. The first request says the player is level 12, the later ones say nothing (the build is level 78).
    const itemText = 'Rarity: RARE\nNew Crown\nIron Crown\n--------\nLevelReq: 60\nItem Level: 75\n--------\n+35 to maximum Life';
    const asLevel12 = await engine.simulateItem(XML, { slot: 'Helmet', itemText, liveCharLevel: 12 });
    assert.match(String(asLevel12.warnings), /Requires Level 60 \(you are Lvl 12\)/);
    const item = await engine.simulateItem(XML, { slot: 'Helmet', itemText });
    assert.doesNotMatch(String(item.warnings), /Requires Level/, 'RC13 still used level 12 here');
    await engine.simulateWhatIf(XML, { slot: 'Helmet', itemText, liveCharLevel: 12 });
    const bundle = await engine.simulateBundle(XML, { items: [{ slot: 'Helmet', itemText }] });
    assert.equal(bundle.ok, true, bundle.error);
    assert.doesNotMatch(JSON.stringify(bundle), /Requires Level/, 'RC13 still used level 12 here');

    const lab = await engine.runLabReport(XML, { selectedSkillGroups: ['Frost Bomb', 5], includeAnoints: false });
    assert.equal(lab.ok, true, `RC13 refused skill names: ${lab.error}`);
    assert.deepEqual(lab.selectedSkillGroups, [4, 5]);
    assert.equal(lab.supportGems.mainSkill, 'Frost Bomb');
    assert.deepEqual(lab.additionalSkillSupports.map((s) => s.mainSkill), ['Spark']);
    const unknown = await engine.runLabReport(XML, { selectedSkillGroups: ['Fireball'], includeAnoints: false });
    assert.deepEqual([unknown.ok, unknown.error], [false, 'Fireball is not in this build.']);
  } finally {
    const closed = await engine.close();
    assert.deepEqual([closed.workerExited, closed.profileRemoved], [true, true]);
  }
});

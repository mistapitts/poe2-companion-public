'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/isolated-env');
const { PatientPob2Engine } = require('./helpers/patient-engine');
const { findPobInstallDir } = require('../overlay/pob-engine');
const { buildXml } = require('./helpers/pob-build-xml');
const { mergeAdditionsIntoBuildJson } = require('../overlay/build-planner-export');

const skip = findPobInstallDir() ? false : 'Path of Building 2 is not installed';
const engine = new PatientPob2Engine();
test.after(() => engine.close());
const group = (...names) => ({ gems: names.map((name) => [name, 18]) });
const toggle = (skillGroupName, gemName = '', enabled = true) => ({ action: 'toggle', skillGroupName, gemName, enabled });
const change = async (groups, selection, edit, items) => {
  const result = await engine.simulateWhatIf(buildXml({ groups, items }), {
    selectedSkillGroups: [selection], gemChanges: [edit], exportXml: true,
  });
  assert.ok(result.ok, result.error);
  return result;
};

test('RC20 enabling a meta group measures the triggered spell and exports its socket', { skip }, async () => {
  for (const trigger of ['Cast on Critical', 'Cast on Minion Death']) {
    const meta = group(trigger, 'Comet');
    const result = await change([{ ...meta, enabled: false }], 1, toggle(trigger));
    const row = result.perSkill[0];
    assert.equal(row.before, 0);
    assert.ok(row.after > 0, JSON.stringify(row));
    assert.match(row.skillName, /Comet/);
    const exported = await engine.exportPoe2Build(buildXml({ groups: [meta] }), {
      selectedSupports: [{ name: 'Elemental Penetration', socketGroupIndex: 1 }],
    });
    assert.ok(exported.ok, exported.error);
    const { merged, counts } = mergeAdditionsIntoBuildJson(exported.fullBuildObj, exported.addedEntries);
    assert.equal(counts.addedSupports, 1);
    const sockets = merged.skills[0].support_skills.map((s) => s.id || s);
    assert.ok(sockets.some((id) => id.endsWith('SkillGemComet')), JSON.stringify(merged.skills));
    assert.ok(sockets.some((id) => id.includes('ElementalPenetration')));
  }
});

test('RC20 gem toggles follow the spell through insertions and removals and resolve disabled names', { skip }, async () => {
  for (const [first, disabled] of [['Cast on Critical', 1], ['Cast on Critical', 0], ['Spark', 1]]) {
    const meta = group(first, disabled === 1 && first === 'Spark' ? 'Fireball' : 'Comet');
    meta.gems[disabled][2] = false;
    const name = meta.gems[disabled][0];
    const result = await change([meta], name, toggle(name, name));
    assert.ok(result.perSkill[0].after > 0, JSON.stringify(result.perSkill));
    if (disabled === 1) assert.equal(result.perSkill[0].before, 0);
    assert.match(result.perSkill[0].skillName, first === 'Spark' ? /Fireball/ : /Comet/);
  }
  const result = await change([group('Cast on Critical', 'Fireball', 'Comet', 'Spark')], 1, toggle('Cast on Critical', 'Fireball', false));
  assert.match(result.perSkill[0].skillName, /Comet/);
  assert.doesNotMatch(result.warnings.join(), /becomes/);
});

test('RC20 a child cannot turn on its parent and the selected duplicate wins', { skip }, async () => {
  const active = group('Fireball');
  const off = { ...active, enabled: false };
  const result = await change([active, off], 2, toggle('Fireball'));
  assert.equal(result.perSkill[0].before, 0);
  assert.ok(result.perSkill[0].after > 0);
  const child = await change([{ enabled: false, gems: [['Fireball', 18, false]] }], 1, toggle('Fireball', 'Fireball'));
  assert.equal(child.perSkill[0].after, 0);
  assert.match(child.warnings.join(), /switched off/);
});

test('RC20 swap-set defensive baselines use the same shield before and after enabling', { skip }, async () => {
  const shield = 'Rarity: RARE\nStorm Guard\nOmen Crest Shield\nImplicits: 0\n+100 to maximum Life\n+30% to Fire Resistance';
  for (const slot of ['Weapon 2', 'Weapon 2 Swap']) {
    const off = { gems: [['Comet', 18, false]], attributes: ' set1="false" set2="true" set3="false"' };
    const result = await change([group('Spark'), off], 'Comet', toggle('Comet', 'Comet'), { [slot]: shield });
    assert.equal(result.before.life, result.after.life);
    assert.equal(result.before.totalEhp, result.after.totalEhp);
    assert.doesNotMatch(result.warnings.join(), /Fire Res [+-]/);
  }
});

test('RC20 Unmodifiable prevents Lab, What-If and item comparison anointments', { skip }, async () => {
  const amulet = 'Rarity: RARE\nStill Star\nStellar Amulet\nImplicits: 0\n+50 to maximum Life';
  const locked = amulet + '\nUnmodifiable';
  const xml = buildXml({ items: { Amulet: locked } });
  const lab = await engine.runLabReport(xml, { includeAnoints: true });
  assert.ok(lab.ok, lab.error);
  assert.equal(lab.anointments.length, 0);
  assert.ok(lab.mechanicProfile.diagnostics.some((d) => d.code === 'ANOINT_NOT_POSSIBLE'));
  const result = await engine.simulateWhatIf(xml, { anointNotable: 'Overload', exportXml: true });
  assert.match(result.error, /can no longer be anointed/);
  const worn = buildXml({ items: { Amulet: amulet.replace('Implicits: 0', 'Implicits: 1\n{enchant}Allocates Overload') } });
  const comparison = await engine.simulateItem(worn, { slot: 'Amulet', itemText: locked });
  assert.match(comparison.warnings.join(), /can no longer be anointed/);
  assert.doesNotMatch(comparison.warnings.join(), /With the same anointment/);
});

test('RC20 adding Overload leaves both leveling trees connected on re-import', { skip }, async () => {
  const xml = buildXml();
  const selectedPassives = [{ name: 'Overload' }];
  const path = await engine.exportPoe2Build(xml, { selectedPassives });
  assert.ok(path.ok, path.error);
  const prerequisites = path.addedEntries.passives.filter((p) => p.name !== 'Overload');
  assert.ok(prerequisites.length > 0);
  const destinationTree = { passives: [...path.fullBuildObj.passives, ...prerequisites.map((p) => ({ ...p, level_interval: [51, 100] }))] };
  const add = await engine.exportPoe2Build(xml, { destinationTree, selectedPassives });
  assert.ok(add.ok, add.error);
  const { merged } = mergeAdditionsIntoBuildJson(destinationTree, add.addedEntries);
  const atLevel = (level) => merged.passives.filter((p) => !p.level_interval || p.level_interval[0] <= level && p.level_interval[1] >= level);
  for (const level of [10, 90]) {
    const again = await engine.exportPoe2Build(xml, { destinationTree: { passives: atLevel(level) }, selectedPassives });
    assert.ok(again.ok, again.error);
    assert.equal(again.addedEntries.passives.some((p) => p.name === 'Overload'), level === 10);
  }
});

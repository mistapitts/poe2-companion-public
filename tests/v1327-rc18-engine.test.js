'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/isolated-env');
const { PatientPob2Engine } = require('./helpers/patient-engine');
const { findPobInstallDir } = require('../overlay/pob-engine');
const { mergeAdditionsIntoBuildJson, finalPassives } = require('../overlay/build-planner-export');
const { buildXml } = require('./helpers/pob-build-xml');
const skip = findPobInstallDir() ? false : 'Path of Building 2 is not installed';
const engine = new PatientPob2Engine();
test.after(() => engine.close());
const group = (name, enabled = true) => ({ gems: [[name, 18, enabled]] });
const xml = buildXml();
const compare = { slot: 'Ring 1', itemText: 'Rarity: RARE\nStorm Ring\nGold Ring\nImplicits: 0\n+50 to maximum Life' };

test('RC18 support-only groups cannot stand in for active skills', { skip }, async () => {
  const support = buildXml({ groups: [{ gems: ['Rapid Casting II'] }] });
  const result = await engine.simulateItem(support, compare);
  assert.equal(result.ok, false);
  assert.match(result.error, /cannot calculate Rapid Casting II/);
  const mixed = await engine.loadBuildXml(buildXml({ groups: [group('Rapid Casting II'), group('Comet')] }));
  assert.ok(mixed.ok, mixed.error);
  assert.deepEqual(mixed.bossing.perSkill.map((s) => s.skillName), ['Comet']);
});

test('RC18 an unknown selection leaves Comet damage and a named warning on load and after Lab', { skip }, async () => {
  const build = buildXml({ groups: [group('Spark'), group('Comet'), group('Unrecognised Gem')] });
  const expected = await engine.loadBuildXml(build, 'Hero', { selectedSkillGroups: [2] });
  const selectedSkillGroups = [3, 2];
  const load = await engine.loadBuildXml(build, 'Hero', { selectedSkillGroups });
  const lab = await engine.runLabReport(build, { selectedSkillGroups, socketGroupIndex: 3, includeAnoints: false });
  for (const result of [load, lab]) {
    assert.ok(result.ok, result.error);
    assert.match(result.warnings.join(' '), /Unrecognised Gem/);
    for (const key of ['unbuffed', 'mapping', 'bossing']) {
      const stats = (result.scenarios || result)[key];
      assert.deepEqual(stats.perSkill.map((s) => s.skillName), ['Comet']);
      assert.equal(stats.combinedDps, expected[key].combinedDps);
    }
  }
  assert.equal(lab.socketGroupIndex, 2);
});

test('RC18 swap and re-enable report the replacement or enabled active gem with its actual DPS', { skip }, async () => {
  const direct = await engine.loadBuildXml(buildXml({ groups: [group('Fireball')] }));
  const swap = await engine.simulateWhatIf(xml, { gemChanges: [{ action: 'swap', gemName: 'Fireball', replaceGemName: 'Spark', level: 18 }] });
  const on = await engine.simulateWhatIf(buildXml({ groups: [group('Fireball', false)] }), { selectedSkillGroups: [1],
    gemChanges: [{ action: 'toggle', gemName: 'Fireball', skillGroupIndex: 1, enabled: true }], exportXml: true });
  for (const result of [swap, on]) {
    assert.ok(result.ok, result.error);
    const row = result.perSkill[0];
    assert.deepEqual([row.skillName, row.shortName, row.after], ['Fireball', 'Fireball', direct.bossing.combinedDps]);
  }
  assert.equal(on.perSkill[0].before, 0);
  assert.equal((await engine.loadBuildXml(on.exportedXml)).bossing.combinedDps, direct.bossing.combinedDps);
});

test('RC18 selecting a secondary skill leaves the primary anointment replacement unchanged', { skip }, async () => {
  const Amulet = ['Rarity: UNIQUE', 'Strugglescream', 'Stellar Amulet', 'Implicits: 4',
    ...['Exposed to the Inferno', 'Lightning Quick', 'Electric Amplification', 'Raw Power'].map((n) => '{enchant}Allocates ' + n),
    'Can have 3 additional Instilled Modifiers'].join('\n');
  const build = buildXml({ items: { Amulet }, groups: [group('Spark'), group('Fireball')] });
  const lab = await engine.runLabReport(build, { selectedSkillGroups: [1, 2], socketGroupIndex: 1 });
  const row = lab.anointments[0];
  assert.ok(row.replaces);
  const change = await engine.simulateWhatIf(build, { selectedSkillGroups: [1, 2], anointNotable: row.name });
  assert.ok(change.ok, change.error);
  assert.ok(change.notes.some((n) => n.includes(row.replaces + ' -> ' + row.name)), change.notes.join());
  assert.ok(Math.abs(row.dpsDeltaPct - change.perSkill[0].dpsDeltaPct) < 0.2);
});

test('RC18 exceeding eight Ascendancy points cannot produce a What-If share code', { skip }, async () => {
  const ranger = buildXml({ className: 'Ranger', classId: 2, ascendancy: 'Deadeye', ascendancyId: 1, groups: [group('Lightning Arrow')] });
  const lab = await engine.runLabReport(ranger, { includeAnoints: false });
  const result = await engine.simulateWhatIf(ranger, { addNodeNames: lab.ascendancyOrder.map((row) => row.name), exportCode: true });
  assert.equal(result.ok, false);
  assert.match(result.error, /eight Ascendancy points/);
  assert.ok(!result.pobShareCode);
});

test('RC18 export checks only Spark when Boneshatter in the same group is omitted', { skip }, async () => {
  const build = buildXml({ groups: [{ gems: [['Spark', 18], ['Boneshatter', 18]] }] });
  const result = await engine.exportPoe2Build(build, { selectedSupports: ['Rapid Attacks II', 'Rapid Casting II'].map((name) => ({ socketGroupIndex: 1, name })) });
  assert.ok(result.ok, result.error);
  assert.deepEqual(result.addedEntries.supports.map((s) => s.name), ['Rapid Casting II']);
  assert.deepEqual(result.skippedSupports.map((s) => s.name), ['Rapid Attacks II']);
});

test('RC18 a leveling-only prerequisite is added to the final tree and the result reconnects on re-import', { skip }, async () => {
  const selectedPassives = [{ name: 'Overload' }];
  const full = await engine.exportPoe2Build(xml, { selectedPassives });
  const path = full.addedEntries.passives;
  assert.ok(path.length > 3);
  const early = { ...path.find((p) => !p.name && p.id.startsWith('lightning_penetration')), level_interval: [1, 10] };
  assert.ok(early.id);
  const destinationTree = { passives: [early, ...full.fullBuildObj.passives.map((p) => ({ ...p, level_interval: [11, 100] }))] };
  const result = await engine.exportPoe2Build(xml, { destinationTree, selectedPassives });
  assert.ok(result.ok, result.error);
  const { merged } = mergeAdditionsIntoBuildJson(destinationTree, result.addedEntries);
  assert.ok(finalPassives(merged.passives).some((p) => p.id === early.id));
  assert.deepEqual(merged.passives[0], early);
  const again = await engine.exportPoe2Build(xml, { destinationTree: merged, selectedPassives });
  assert.ok(again.ok, again.error);
  assert.equal(again.addedEntries.passives.length, 0);
});

test('RC18 a From Nothing destination keeps its remote notable without borrowing the source jewels', { skip }, async () => {
  const nodes = [1826, 3443, 9485, 10320, 11672, 14548, 15358, 28544, 39037, 40783, 44871, 54447, 55180, 56216, 60685];
  const jewel = 'Rarity: UNIQUE\nFrom Nothing\nDiamond\nRadius: Small\nImplicits: 0\nPassives in radius of Chaos Inoculation can be Allocated without being connected to your tree\nCorrupted';
  const source = buildXml({ nodes, jewels: { 28544: jewel } });
  const remote = await engine.simulateWhatIf(source, { addNodeNames: ['Tempered Mind'], exportXml: true });
  assert.match(remote.notes.join(), /1 pt\)/);
  const destinationTree = (await engine.exportPoe2Build(remote.exportedXml, {})).fullBuildObj;
  const selectedPassives = [{ name: 'Raw Power' }];
  const result = await engine.exportPoe2Build(xml, { destinationTree, selectedPassives });
  assert.ok(result.ok, result.error);
  const { merged } = mergeAdditionsIntoBuildJson(destinationTree, result.addedEntries);
  assert.deepEqual(merged.passives.slice(0, destinationTree.passives.length), destinationTree.passives);
  assert.ok(merged.passives.length > destinationTree.passives.length);
  const broken = await engine.exportPoe2Build(source, { selectedPassives, destinationTree: { passives: destinationTree.passives.filter((p) => !p.id.startsWith('jewel_slot')) } });
  assert.equal(broken.ok, false);
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/isolated-env');
const { PatientPob2Engine } = require('./helpers/patient-engine');
const { findPobInstallDir } = require('../overlay/pob-engine');
const { mergeAdditionsIntoBuildJson, finalPassives } = require('../overlay/build-planner-export');
const { parsePobXml, analyzeBuild } = require('../hub/pob-parser');
const { buildXml } = require('./helpers/pob-build-xml');
const skip = findPobInstallDir() ? false : 'Path of Building 2 is not installed';
const engine = new PatientPob2Engine();
test.after(() => engine.close());
const group = (...names) => ({ gems: names.map((name) => [name, 18]) });
const change = (skillGroupIndex, gemName, enabled) => ({ action: 'toggle', skillGroupIndex, gemName, enabled });
const ring = { slot: 'Ring 1', itemText: 'Rarity: RARE\nStorm Loop\nGold Ring\nImplicits: 0\n+50 to maximum Life' };

test('RC19 meta exports accept supports for the triggered Comet', { skip }, async () => {
  const xml = buildXml({ groups: [group('Cast on Critical', 'Comet')] });
  const result = await engine.exportPoe2Build(xml, { selectedSupports: [{ name: 'Elemental Penetration', socketGroupIndex: 1 }] });
  assert.ok(result.ok, result.error);
  assert.deepEqual(result.addedEntries.supports.map((s) => s.name), ['Elemental Penetration']);
});

test('RC19 implicit and explicit gem toggles and whole groups start at zero', { skip }, async () => {
  const spark = group('Spark');
  const off = { gems: [['Fireball', 18, false]] };
  const active = group('Fireball');
  const dps = (await engine.loadBuildXml(buildXml({ groups: [active] }))).bossing.combinedDps;
  for (const [second, toggle] of [[off, change(2, 'Fireball')], [off, change(2, 'Fireball', true)],
    [{ ...active, enabled: false }, change(2, '', true)]]) {
    const result = await engine.simulateWhatIf(buildXml({ groups: [spark, second] }), {
      selectedSkillGroups: [1, 2], gemChanges: [toggle], exportXml: true,
    });
    assert.ok(result.ok, result.error);
    const row = result.perSkill[1];
    assert.deepEqual([row.before, row.after], [0, dps]);
    assert.ok(parsePobXml(result.exportedXml).skills[1].activeSkill.enabled);
  }
});

test('RC19 measuring a disabled persistent gem cannot change Spark baseline or hide Spirit costs', { skip }, async () => {
  for (const name of ['Archmage', 'Grim Feast']) {
    const xml = buildXml({ groups: [group('Spark'), { gems: [[name, 18, false]] }] });
    const simulate = (selectedSkillGroups) => engine.simulateWhatIf(xml, { selectedSkillGroups, gemChanges: [change(2, name, true)] });
    const alone = await simulate([1]);
    const both = await simulate([1, 2]);
    assert.ok(both.ok, both.error);
    assert.deepEqual(both.perSkill[0], alone.perSkill[0]);
    if (name === 'Archmage') assert.ok(both.perSkill[0].dpsDeltaPct > 0);
    else assert.match(both.warnings.join(), /Short 30 Spirit/i);
  }
});

test('RC19 disabling or removing a leading gem keeps the measured Comet label', { skip }, async () => {
  for (const [first, action] of [['Spark', 'toggle'], ['Spark', 'remove'], ['Cast on Critical', 'toggle']]) {
    const xml = buildXml({ groups: [group(first, 'Comet')] }).replace('mainActiveSkill="1"', 'mainActiveSkill="2"');
    const result = await engine.simulateWhatIf(xml, { gemChanges: [{ ...change(1, first, false), action }] });
    assert.ok(result.ok, result.error);
    assert.equal(result.perSkill[0].skillName, 'Comet');
    assert.doesNotMatch(result.warnings.join(), /becomes/);
  }
});

test('RC19 disabled Spark in a Fireball group cannot take a named Spark calculation', { skip }, async () => {
  const xml = buildXml({ groups: [{ gems: [['Spark', 18, false], ['Fireball', 18]] }, group('Spark')] });
  const result = await engine.simulateItem(xml, { ...ring, selectedSkillGroups: ['Spark'] });
  assert.ok(result.ok, result.error);
  assert.equal(result.perSkill[0].socketGroupIndex, 2);
});

test('RC19 a truly empty socket group allows defensive comparisons', { skip }, async () => {
  const result = await engine.simulateItem(buildXml({ groups: [{ gems: [] }] }), ring);
  assert.ok(result.ok, result.error);
  assert.equal(result.after.life - result.before.life, 50);
});

test('RC19 What-If retains the Unmodifiable lock on the equipped item through XML', { skip }, async () => {
  const result = await engine.simulateWhatIf(buildXml(), { ...ring, itemText: ring.itemText + '\nUnmodifiable', exportXml: true });
  assert.ok(result.ok, result.error);
  const parsed = parsePobXml(result.exportedXml);
  assert.equal(parsed.equipped['Ring 1'].unmodifiable, true);
  assert.equal(parsed.equipped['Ring 1'].openSlots, 0);
  const next = await engine.simulateWhatIf(result.exportedXml, { ...ring, slot: 'Ring 2', exportXml: true });
  const again = parsePobXml(next.exportedXml).equipped;
  assert.equal(again['Ring 1'].unmodifiable, true);
  assert.equal(again['Ring 2'].unmodifiable, false);
  assert.doesNotMatch(JSON.stringify(analyzeBuild(parsed)), /Exalt \/ Omen craftable/);
});

test('RC19 a swap bow note attaches to Weapon2', { skip }, async () => {
  const xml = buildXml({ groups: [{ ...group('Lightning Arrow'), attributes: ' set1="false" set2="true" set3="false"' }],
    items: { 'Weapon 1': 'Rarity: NORMAL\nWarpick', 'Weapon 1 Swap': 'Rarity: NORMAL\nDualstring Bow' } });
  const result = await engine.exportPoe2Build(xml, { selectedItems: [{ name: 'Bow', slot: 'Weapon 1 Swap' }] });
  assert.ok(result.ok, result.error);
  assert.equal(result.addedEntries.items[0].inventory_id, 'Weapon2');
});

test('RC19 final-tree respec cannot promote the earlier Overload allocation', { skip }, async () => {
  const xml = buildXml();
  const selectedPassives = [{ name: 'Overload' }];
  const full = await engine.exportPoe2Build(xml, { selectedPassives });
  const path = full.addedEntries.passives;
  const overload = path.find((p) => p.name === 'Overload');
  const destinationTree = { passives: [...full.fullBuildObj.passives, ...path.filter((p) => p !== overload),
    ...[[1, 10], [11, 100]].map((level_interval) => ({ ...overload, level_interval }))] };
  const result = await engine.exportPoe2Build(xml, { destinationTree, selectedRespecs: selectedPassives });
  assert.ok(result.ok, result.error);
  const { merged, counts } = mergeAdditionsIntoBuildJson(destinationTree, result.addedEntries);
  assert.equal(counts.removedPassives, 1);
  assert.ok(merged.passives.some((p) => p.id === overload.id && p.level_interval[1] === 10));
  assert.ok(!finalPassives(merged.passives).some((p) => p.id === overload.id));
  const again = await engine.exportPoe2Build(xml, { destinationTree: merged, selectedPassives });
  assert.ok(again.addedEntries.passives.some((p) => p.id === overload.id));
});

test('RC19 a From Nothing destination permits remote refunds and a simultaneous socket refund and reconnect', { skip }, async () => {
  const nodes = [1826, 3443, 9485, 10320, 11672, 14548, 15358, 28544, 39037, 40783, 44871, 54447, 55180, 56216, 60685];
  const jewel = 'Rarity: UNIQUE\nFrom Nothing\nDiamond\nRadius: Small\nImplicits: 0\nPassives in radius of Chaos Inoculation can be Allocated without being connected to your tree\nCorrupted';
  const source = buildXml({ nodes, jewels: { 28544: jewel } });
  const remote = await engine.simulateWhatIf(source, { addNodeNames: ['Tempered Mind'], exportXml: true });
  const destinationTree = (await engine.exportPoe2Build(remote.exportedXml, {})).fullBuildObj;
  const save = (opts) => engine.exportPoe2Build(buildXml(), { destinationTree, ...opts });
  const refund = await save({ selectedRespecs: [{ name: 'Tempered Mind' }] });
  assert.ok(refund.ok, refund.error);
  assert.equal(refund.addedEntries.removedPassives.length, 1);
  const selectedRespecs = [{ name: 'Jewel Socket', id: 28544 }];
  assert.equal((await save({ selectedRespecs })).ok, false);
  const joined = await save({ selectedRespecs, selectedPassives: [{ id: 14082, name: 'Physical Damage' }] });
  assert.ok(joined.ok, joined.error);
  const { merged } = mergeAdditionsIntoBuildJson(destinationTree, joined.addedEntries);
  assert.ok(!merged.passives.some((p) => p.id.startsWith('jewel_slot')));
  const again = await save({ destinationTree: merged, selectedRespecs: [{ name: 'Tempered Mind' }] });
  assert.ok(again.ok, again.error);
  assert.equal(again.addedEntries.removedPassives.length, 1);
});

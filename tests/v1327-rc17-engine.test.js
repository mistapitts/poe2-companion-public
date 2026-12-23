'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/isolated-env');
const { PatientPob2Engine } = require('./helpers/patient-engine');
const { findPobInstallDir } = require('../overlay/pob-engine');
const { mergeAdditionsIntoBuildJson } = require('../overlay/build-planner-export');
const { buildXml } = require('./helpers/pob-build-xml');
const skip = findPobInstallDir() ? false : 'Path of Building 2 is not installed';
const engine = new PatientPob2Engine();
test.after(() => engine.close());
const spark = { gems: [['Spark', 18]] };
const xml = buildXml();
const take = async (build, names) => {
  const result = await engine.simulateWhatIf(build, { addNodeNames: names, exportXml: true });
  assert.ok(result.ok, result.error);
  assert.deepEqual(result.unapplied, []);
  return result.exportedXml;
};

test('RC17 enabling a disabled group is a valid change and does not claim a lost skill', { skip }, async () => {
  const build = buildXml({ groups: [spark, { enabled: false, gems: [['Fireball', 18]] }] });
  const result = await engine.simulateWhatIf(build, { selectedSkillGroups: [2],
    gemChanges: [{ action: 'toggle', skillGroupIndex: 2, enabled: true }], exportXml: true });
  assert.ok(result.ok, result.error);
  assert.doesNotMatch(JSON.stringify(result.warnings), /is removed here/);
  assert.match(result.exportedXml, /Fireball/);
});

test('RC17 export rejects a support moved from a spell to an incompatible attack', { skip }, async () => {
  const build = buildXml({ groups: [spark, { gems: [['Boneshatter', 18]] }] });
  const result = await engine.exportPoe2Build(build, { selectedSupports: [{ socketGroupIndex: 2, name: 'Rapid Casting II' }] });
  assert.ok(result.ok, result.error);
  assert.deepEqual(result.addedEntries.supports, []);
  assert.match(JSON.stringify(result.skippedSupports), /does not work/);
});

test('RC17 a respec is calculated on the destination tree, including its additional dependants', { skip }, async () => {
  const source = await take(xml, ['Open Mind']);
  const extended = await take(source, ['Raw Power']);
  const dest = (await engine.exportPoe2Build(extended, {})).fullBuildObj;
  const result = await engine.exportPoe2Build(source, { destinationTree: dest, selectedRespecs: [{ name: 'Open Mind' }] });
  assert.ok(result.ok, result.error);
  assert.equal(result.addedEntries.removedPassives[0].ids.length, 3);
  assert.equal(mergeAdditionsIntoBuildJson(dest, result.addedEntries).counts.removedPassives, 3);
});

test('RC17 Ascendancy export respects both available points and the destination class', { skip }, async () => {
  const ranger = (ascendancy, ascendancyId) => buildXml({ className: 'Ranger', classId: 2, ascendancy, ascendancyId, groups: [{ gems: [['Lightning Arrow', 18]] }] });
  const deadeye = ranger('Deadeye', 1);
  const { ascendancyOrder } = await engine.runLabReport(deadeye, { includeAnoints: false });
  const result = await engine.exportPoe2Build(deadeye, { selectedAscendancy: ascendancyOrder });
  assert.ok(result.ok, result.error);
  assert.match(JSON.stringify(result.notAdded), /eight Ascendancy points/);
  assert.ok(result.addedEntries.ascendancyIds.length <= 8);
  const destinationTree = (await engine.exportPoe2Build(ranger('Pathfinder', 2), {})).fullBuildObj;
  const merge = await engine.exportPoe2Build(deadeye, { destinationTree, selectedAscendancy: [{ name: 'Gathering Winds' }] });
  assert.ok(merge.ok, merge.error);
  assert.equal(merge.addedEntries.passives.length, 0);
  assert.match(JSON.stringify(merge.notAdded), /Gathering Winds/);
});

test('RC17 Lab and what-if measure granted Ascendancy skills the same way', { skip }, async () => {
  const monk = buildXml({ className: 'Monk', classId: 10, ascendancy: 'Acolyte of Chayula', ascendancyId: 3 });
  const lab = await engine.runLabReport(monk, { includeAnoints: false });
  assert.ok(lab.ok, lab.error);
  for (const name of ['Waking Dream', 'Lucid Dreaming']) {
    const row = lab.ascendancyOrder.find((r) => r.name.startsWith(name));
    assert.ok(row, lab.ascendancyOrder.map((r) => r.name).join(', '));
    const change = await engine.simulateWhatIf(monk, { addNodeNames: [row.name] });
    assert.ok(change.ok, change.error);
    assert.ok(Math.abs(row.dpsDeltaPct - change.dpsDeltaPct) < 0.2, `${name} ${row.dpsDeltaPct} vs ${change.dpsDeltaPct}`);
  }
});

test('RC17 a full Strugglescream keeps the valuable instills when a new one is tested', { skip }, async () => {
  const Amulet = ['Rarity: UNIQUE', 'Strugglescream', 'Stellar Amulet', 'Implicits: 4',
    ...['Electric Amplification', 'Raw Power', 'Open Mind', 'Greatsword'].map((n) => '{enchant}Allocates ' + n),
    'Can have 3 additional Instilled Modifiers'].join('\n');
  const build = buildXml({ items: { Amulet } });
  const lab = await engine.runLabReport(build, {});
  assert.ok(lab.ok, lab.error);
  const row = lab.anointments[0];
  assert.ok(row?.replaces, JSON.stringify(row));
  const change = await engine.simulateWhatIf(build, { anointNotable: row.name });
  assert.ok(change.ok, change.error);
  assert.ok(change.notes.some((n) => n.includes(row.replaces + ' -> ' + row.name)), change.notes.join());
  assert.ok(Math.abs(row.dpsDeltaPct - change.dpsDeltaPct) < 0.2);
});

test('RC17 support requirements and jewel recommendations reflect real restrictions', { skip }, async () => {
  const build = await take(xml, ['Chaos Inoculation']);
  const lab = await engine.runLabReport(build, { includeAnoints: false });
  assert.ok(lab.ok, lab.error);
  assert.doesNotMatch(JSON.stringify(lab.jewelPriority), /250 Accuracy|10% Elemental Resistances|200 Deflection|15% All Elemental/);
  const supports = [...lab.supportGems.availableNow, ...lab.supportGems.lineageSupports];
  const attack = buildXml({ groups: [{ gems: [['Lightning Arrow', 18]] }],
    items: { 'Weapon 1': 'Rarity: RARE\nStorm Shot\nDouble Limb Bow\nImplicits: 0\n90% increased Physical Damage' } });
  const { supportGems } = await engine.runLabReport(attack, { includeAnoints: false });
  const warnings = (name) => supportGems.lineageSupports.find((r) => r.name === name)?.warnings.join(' ') || '';
  assert.match(warnings("Zerphi's Infamy"), /50 Glory/);
  assert.match(warnings("Garukhan's Resolve"), /12 Combo/);
  assert.ok(supports.some((r) => r.name === "Atalui's Bloodletting"));
  for (const row of supports) {
    if (row.name === "Atalui's Bloodletting") assert.match(row.warnings.join(' '), /enough Life/i);
    if (row.name === 'Pinpoint Critical') assert.doesNotMatch(row.warnings.join(' '), /less critical/i);
  }
});

test('RC17 a switched-off group keeps its actual damage and a missing or inactive gem cannot stand in for a punch', { skip }, async () => {
  const compare = (name, gem, enabled) => engine.simulateItem(buildXml({ groups: [{ enabled, gems: [[name, 18, gem]] }] }), {
    slot: 'Ring 1', itemText: 'Rarity: RARE\nStorm Ring\nGold Ring\nImplicits: 0\n20% increased Lightning Damage',
  });
  const result = await compare('Orb of Storms', true, false);
  assert.ok(result.ok, result.error);
  assert.ok(result.dpsDeltaPct > 19 && result.dpsDeltaPct < 21);
  assert.doesNotMatch(result.warnings.join(' '), /removed/);
  for (const invalid of [await compare('Orb of Storms', false, true), await compare('Unrecognised Skill', true, true)]) {
    assert.equal(invalid.ok, false);
    assert.match(invalid.error, /cannot calculate/);
  }
});

test('RC17 a passive already picked up on a requested path is included', { skip }, async () => {
  for (const names of [['Open Mind', 'Raw Power'], ['Raw Power', 'Open Mind']]) await take(xml, names);
});

test('RC17 life-cost passives warn a Chaos Inoculation caster before spending points', { skip }, async () => {
  const allocated = await take(xml, ['Chaos Inoculation', 'Sacrificial Blood']);
  const before = await engine.simulateWhatIf(allocated, { removeNodeNames: ['Sacrificial Blood'], exportXml: true });
  assert.ok(before.ok, before.error);
  const lab = await engine.runLabReport(before.exportedXml, { includeAnoints: false, focusTick: 1 });
  assert.ok(lab.ok, lab.error);
  const row = lab.nextPassives.find((p) => p.name === 'Sacrificial Blood');
  assert.ok(row.dpsDeltaPct > 0);
  assert.match(row.warnings.join(' '), /enough Life to use Spark/);
});

test('RC17 Base armour excludes Scavenged Plating stacks while bossing retains them', { skip }, async () => {
  const load = (count) => engine.loadBuildXml(buildXml({
    groups: [spark, { gems: [['Scavenged Plating', 18]] }],
    items: { 'Body Armour': 'Rarity: RARE\nStrong Chest\nRusted Cuirass\nImplicits: 0\n+500 to Armour\n+100 to Spirit' },
    config: `<Input name="scavengedPlatingStacks" number="${count}"/>`,
  }));
  const base = await load(0);
  const stacks = await load(10);
  assert.ok(stacks.bossing.armour > base.bossing.armour);
  assert.equal(stacks.unbuffed.armour, base.unbuffed.armour);
});

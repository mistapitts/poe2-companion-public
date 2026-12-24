'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/isolated-env');
const { PatientPob2Engine } = require('./helpers/patient-engine');
const { findPobInstallDir } = require('../overlay/pob-engine');
const { buildXml } = require('./helpers/pob-build-xml');
const { mergeAdditionsIntoBuildJson: merge } = require('../overlay/build-planner-export');

const skip = findPobInstallDir() ? false : 'Path of Building 2 is not installed';
const engine = new PatientPob2Engine();
test.after(() => engine.close());
const group = (...names) => ({ gems: names.map((g) => Array.isArray(g) ? g : [g, 18]) });
const coc = 'Cast on Critical';
const lineage = "Esh's Radiance";
const penetration = 'Elemental Penetration';
const supports = [penetration, 'Ballistics', 'Chaos Attunement', 'Rapid Casting I', 'Pierce I'];
const helmet = 'Rarity: UNIQUE\nSolus Ipse\nGrand Visage\nImplicits: 0\nYou can Socket 2 additional copies of each Lineage Support Gem, in different Skills';
const ring = { slot: 'Ring 1', itemText: 'Rarity: RARE\nStorm Loop\nRuby Ring\nImplicits: 0\n50% increased Lightning Damage' };
const edit = (action, gemName, skillGroupIndex = 1, enabled) => ({ action, gemName, skillGroupIndex, enabled });
const simulate = (xml, gemChanges, opts) => engine.simulateWhatIf(xml, { exportXml: true, gemChanges, ...opts });
const exportPlan = async (xml, selectedSupports, opts) => {
  const plan = await engine.exportPoe2Build(xml, { selectedSupports, ...opts });
  assert.ok(plan.ok, plan.error);
  return plan;
};

test('RC23 abbreviated triggers and Meta resolve the right group and the named spell', { skip }, async () => {
  for (const [trigger, label] of [[coc, 'CoC'], ['Cast on Elemental Ailment', 'CoA'], ['Cast on Minion Death', 'CoM'],
    ['Cast on Elemental Ailment', 'CoEA'], ['Cast on Minion Death', 'CoMD'],
    ['Cast on Dodge', 'CoD'], ['Elemental Invocation', 'Meta'], ["Reaper's Invocation", 'Meta'], ['Barrier Invocation', 'Meta']]) {
    const xml = buildXml({ groups: [group('Spark'), group(trigger, 'Comet', 'Spark')] });
    const result = await engine.simulateItem(xml, { ...ring, selectedSkillGroups: ['Spark (' + label + ')'] });
    assert.ok(result.ok, trigger + ' ' + result.error);
    assert.equal(result.perSkill[0].socketGroupIndex, 2, trigger);
    assert.match(result.perSkill[0].skillName, /Spark/);
    assert.ok(result.perSkill[0].after > result.perSkill[0].before, trigger);
  }
  // PoB2 0.27 folds the older individual ailments into one gem. Imported
  // groups can still carry their original short labels.
  for (const label of ['Spark (CoF)', 'Spark (CoS)', 'Spark (CoI)']) {
    const xml = buildXml({ groups: [group(coc, 'Spark'), { ...group('Cast on Elemental Ailment', 'Comet', 'Spark'), label }] });
    const result = await engine.simulateItem(xml, { ...ring, selectedSkillGroups: [label] });
    assert.equal(result.perSkill[0].socketGroupIndex, 2, label);
    assert.match(result.perSkill[0].skillName, /Spark/);
  }
});

test('RC23 a trigger and its child have one vote and a disabled named spell contributes zero', { skip }, async () => {
  const xml = buildXml({ groups: [group(coc, 'Comet', 'Spark')] });
  const pair = ['Comet', 'Spark'];
  const expected = await engine.simulateItem(xml, { ...ring, selectedSkillGroups: pair });
  for (const selectedSkillGroups of [[coc, ...pair], [...pair, coc]]) {
    const result = await engine.simulateItem(xml, { ...ring, selectedSkillGroups });
    assert.deepEqual(result.perSkill, expected.perSkill);
    assert.equal(result.dpsDeltaPct, expected.dpsDeltaPct);
  }
  const result = await simulate(xml, [edit('toggle', 'Spark', 1, false)], { selectedSkillGroups: ['Spark', 'Comet'] });
  assert.match(result.perSkill[0].skillName, /Spark/);
  assert.ok(result.perSkill[0].before > 0);
  assert.equal(result.perSkill[0].after, 0);
  assert.equal(result.perSkill[1].after, result.perSkill[1].before);
});

test('RC23 Lab primary skill and passive rankings follow the requested group wherever it appears', { skip }, async () => {
  const xml = buildXml({ groups: [group(coc, 'Comet', 'Spark'), group('Arc')] });
  const run = (selectedSkillGroups) => engine.runLabReport(xml, { socketGroupIndex: 1, selectedSkillGroups, includeAnoints: false });
  const first = await run(['Cast on Critical → Spark', 'Arc']);
  const last = await run(['Arc', 'Cast on Critical → Spark']);
  assert.ok(last.ok, last.error);
  assert.match(last.supportGems.mainSkill, /Spark/);
  assert.deepEqual(last.nextPassives, first.nextPassives);
  assert.deepEqual(last.additionalSkillSupports.map((entry) => entry.mainSkill), ['Arc']);
});

test('RC23 disabled sockets count for new additions and duplicates, existing spares survive neutral edits', { skip }, async () => {
  const full = buildXml({ groups: [group(coc, 'Spark', 'Comet', ...supports.slice(1, 4).map((s) => [s, 1]))] });
  const sixth = await simulate(full, [edit('toggle', coc, 1, false), edit('add', penetration)]);
  assert.match(sixth.exportErr, /only 5/);
  assert.ok(!sixth.exportedXml);
  const xml = buildXml({ groups: [group('Spark', ...supports.map((s) => [s, 1]), ['Chain I', 1, false])] });
  for (const changes of [[{ ...edit('setLevel', 'Spark'), level: 20 }], [edit('toggle', 'Pierce I', 1, false), edit('toggle', 'Chain I', 1, true)],
    [{ ...edit('swap', 'Controlled Destruction'), replaceGemName: 'Rapid Casting I' }]]) {
    const result = await simulate(xml, changes);
    assert.ok(result.exportedXml, result.error || result.exportErr);
  }
  const duplicate = await simulate(buildXml({ groups: [group('Spark', ['Rapid Casting I', 1, false])] }), [edit('add', 'Rapid Casting I')]);
  assert.match(duplicate.error, /already has it/);
  assert.ok(!duplicate.exportedXml);
});

test('RC23 Lab uses a switched-off support first, including when all five are off', { skip }, async () => {
  for (const allOff of [false, true]) {
    const xml = buildXml({ groups: [group('Spark', ...supports.map((name, i) => [name, 1, !allOff && i < 4]))] });
    const report = await engine.runLabReport(xml, { includeAnoints: false });
    assert.ok(report.ok, report.error);
    const pick = report.supportGems.availableNow[0];
    assert.ok(pick);
    assert.equal(pick.replaces, supports[allOff ? 0 : 4]);
    const plan = await exportPlan(xml, [pick]);
    const result = merge(plan.fullBuildObj, plan.addedEntries);
    assert.equal(result.counts.addedSupports, 1);
    assert.equal(result.merged.skills[0].support_skills.length, allOff ? 1 : 5);
  }
});

test('RC23 Lineage moves work in either order and inactive copies take no allowance until enabled', { skip }, async () => {
  const groups = [group('Spark'), group('Comet', [lineage, 1])];
  const add = edit('add', lineage);
  const remove = edit('remove', lineage, 2);
  for (const changes of [[add, remove], [remove, add], [add, edit('toggle', lineage, 2, false)]]) {
    const result = await simulate(buildXml({ groups }), changes);
    assert.ok(result.exportedXml, result.error);
    assert.deepEqual(result.unapplied, []);
    assert.ok(result.dpsDeltaPct > 0);
    assert.match(result.exportedXml.split('</Skill>')[0], /Radiance/);
  }
  const off = group('Comet', [lineage, 1, false]);
  for (const other of [off, { ...groups[1], enabled: false }]) {
    const xml = buildXml({ groups: [groups[0], other] });
    const report = await engine.runLabReport(xml, { includeAnoints: false });
    assert.ok(report.supportGems.lineageSupports.some((row) => row.name === lineage));
    assert.ok((await simulate(xml, [add])).exportedXml);
    const both = buildXml({ groups: [group('Spark', [lineage, 1]), other] });
    const illegal = await simulate(both, [edit('toggle', other === off ? lineage : '', 2, true)]);
    assert.match(illegal.error, /Lineage/);
    assert.ok(!illegal.exportedXml);
  }
});

test('RC23 What-If and Planner use the equipped Lineage limit after a swap and in the destination', { skip }, async () => {
  const groups = [group('Spark'), group('Arc', [lineage, 1])];
  const xml = buildXml({ groups, items: { Helmet: helmet } });
  const plan = await exportPlan(xml, [{ name: lineage, socketGroupIndex: 1 }]);
  assert.equal(plan.addedEntries.supports[0].lineage_limit, 3);
  assert.equal(merge(plan.fullBuildObj, plan.addedEntries).counts.addedSupports, 1);
  assert.equal(merge({ ...plan.fullBuildObj, inventory_slots: [] }, plan.addedEntries).counts.addedSupports, 0);
  const result = await simulate(xml, [edit('add', lineage)], { slot: 'Helmet', itemText: 'Rarity: RARE\nStorm Crown\nIron Crown\nImplicits: 0\n+40 to maximum Life' });
  assert.match(result.unapplied.join(), /Lineage/);
  assert.equal(result.exportedXml.match(/nameSpec="[^"]*Radiance"/g)?.length, 1);
  const gained = await simulate(buildXml({ groups }), [edit('add', lineage)], { slot: 'Helmet', itemText: helmet });
  assert.deepEqual(gained.unapplied, []);
  assert.equal(gained.exportedXml.match(/nameSpec="[^"]*Radiance"/g)?.length, 2);
  const dropped = await simulate(gained.exportedXml, [], { slot: 'Helmet', itemText: 'Rarity: RARE\nStorm Crown\nIron Crown\nImplicits: 0\n+40 to maximum Life' });
  // A gear-only update must still save the new helmet, even with existing duplicates.
  assert.match(dropped.exportedXml, /Storm Crown/);
  assert.equal(dropped.exportedXml.match(/nameSpec="[^"]*Radiance"/g)?.length, 2);
});

test('RC23 full Spark cannot reserve the Lineage copy Arc can use', { skip }, async () => {
  const groups = [group('Spark', ...supports.map((name) => [name, 1])), group('Arc')];
  const picks = [1, 2].map((socketGroupIndex) => ({ name: lineage, socketGroupIndex }));
  for (const opts of [{}, { destinationTree: { passives: [] } }]) {
    const plan = await exportPlan(buildXml({ groups }), picks, opts);
    const result = merge(plan.fullBuildObj, plan.addedEntries);
    assert.equal(result.counts.addedSupports, 1);
    assert.equal(result.merged.skills[1].support_skills.length, 1);
    assert.match(result.skippedSupportDetails[0].reason, /5 supports/);
  }
});

test('RC23 Planner matches all trigger children, keeps disabled spells out of active sockets and refuses self-cast', { skip }, async () => {
  const groups = [group(coc, 'Spark', 'Comet', ['Fireball', 18, false]), group(coc, 'Comet')];
  const xml = buildXml({ groups });
  const select = (socketGroupIndex) => exportPlan(xml, [{ name: penetration, socketGroupIndex }]);
  const plan = await select(2);
  const [both, comet] = plan.fullBuildObj.skills;
  assert.match(both.additional_text, /Switched off: Fireball/);
  assert.doesNotMatch(JSON.stringify(both.support_skills), /Fireball/);
  for (const skills of [[both, comet], [comet, both]]) {
    const result = merge({ skills }, plan.addedEntries);
    assert.equal(result.counts.addedSupports, 1);
    assert.equal(result.merged.skills[skills.indexOf(comet)].support_skills.length, 2);
  }
  const first = await select(1);
  assert.equal(merge({ skills: [comet] }, first.addedEntries).counts.addedSupports, 1);
  const self = { id: comet.support_skills[0].id, support_skills: ['SelfOnly'] };
  for (const skills of [[self], [self, { id: self.id }]]) {
    const result = merge({ skills }, plan.addedEntries);
    assert.equal(result.counts.addedSupports, 0);
    assert.deepEqual(result.merged.skills, skills);
  }
});

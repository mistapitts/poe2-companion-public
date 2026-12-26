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

test('RC24 Lab swaps an active support at five and What-If rejects a sixth or a second tier', { skip }, async () => {
  const xml = buildXml({ groups: [group('Spark', ...supports.map((s) => [s, 1]), ['Chain I', 1, false])] });
  const report = await engine.runLabReport(xml, { includeAnoints: false });
  const picks = report.supportGems.availableNow;
  assert.ok(picks.length);
  for (const pick of picks) assert.ok(supports.includes(pick.replaces), JSON.stringify(pick));
  for (const change of [edit('toggle', 'Chain I', 1, true), { ...edit('swap', 'Controlled Destruction'), replaceGemName: 'Chain I' }]) {
    const result = await simulate(xml, [change]);
    assert.match(result.exportErr, /only 5/);
    assert.ok(!result.exportedXml);
  }
  const tier = buildXml({ groups: [group('Spark', ['Rapid Casting I', 1], ['Rapid Casting II', 1, false])] });
  const conflict = await simulate(tier, [edit('toggle', 'Rapid Casting II', 1, true)]);
  assert.match(conflict.error, /family/);
  assert.ok(!conflict.exportedXml);
});

test('RC24 named triggers prefer enabled containers and lost children contribute zero', { skip }, async () => {
  const xml = buildXml({ groups: [group([coc, 18, false], 'Spark'), group(coc, 'Spark')] });
  const result = await engine.simulateItem(xml, { ...ring, selectedSkillGroups: [coc + ' → Spark'] });
  assert.equal(result.perSkill[0].socketGroupIndex, 2);
  const pair = buildXml({ groups: [group(coc, 'Comet', 'Spark')] });
  const removed = await simulate(pair, [edit('remove', 'Spark')], { selectedSkillGroups: ['Spark', 'Comet'] });
  assert.equal(removed.perSkill[0].after, 0);
  assert.equal(removed.perSkill[1].after, removed.perSkill[1].before);
  const disabled = await simulate(pair, [edit('toggle', 'Comet', 1, false)], { selectedSkillGroups: [1] });
  assert.match(disabled.perSkill[0].skillName, /Comet/);
  assert.equal(disabled.perSkill[0].after, 0);
});

test('RC24 existing Lineage copies survive gear and level updates, ordinary possessive names have no cap', { skip }, async () => {
  const groups = [group('Spark', [lineage, 1]), group('Comet', [lineage, 1])];
  const duplicate = buildXml({ groups });
  const level = { ...edit('setLevel', 'Spark'), level: 19 };
  for (const result of [await simulate(duplicate, [level]), await simulate(duplicate, [], ring)]) {
    assert.ok(result.exportedXml, result.error || result.exportErr);
    assert.equal(result.exportedXml.match(/nameSpec="[^"]*Radiance"/g).length, 2);
  }
  const name = "Master's Will";
  const minions = buildXml({ groups: [group('Skeletal Sniper', [name, 1]), group('Skeletal Arsonist')] });
  const added = await simulate(minions, [edit('add', name, 2)]);
  assert.ok(added.exportedXml, added.error || added.exportErr);
  assert.deepEqual(added.unapplied, []);
  const plan = await exportPlan(minions, [{ name, socketGroupIndex: 2 }]);
  assert.equal(merge(plan.fullBuildObj, plan.addedEntries).counts.addedSupports, 1);
});

test('RC24 a rejected swap restores its copy and rolls back the dependent addition only', { skip }, async () => {
  const other = "Atalui's Bloodletting";
  const xml = buildXml({ groups: [group('Spark', [lineage, 1]), group('Comet'), group('Arc', [other, 1])] });
  const swap = { ...edit('swap', other), replaceGemName: lineage };
  const add = edit('add', lineage, 2);
  for (const changes of [[swap, add], [add, swap]]) {
    const result = await simulate(xml, [...changes, { ...edit('setLevel', 'Spark'), level: 19 }]);
    assert.equal(result.unapplied.length, 2);
    assert.match(result.exportedXml, /level="19"/);
    assert.equal(result.exportedXml.match(/nameSpec="[^"]*Radiance"/g).length, 1);
    assert.equal(result.notes.length, 1);
  }
});

test('RC24 Planner checks destination spells and distinguishes triggers with no active children', { skip }, async () => {
  const groups = [group(coc, 'Spark', 'Comet'), group(coc, 'Comet'), group(coc, ['Comet', 18, false])];
  const xml = buildXml({ groups });
  const plan = await exportPlan(xml, [{ name: 'Pierce I', socketGroupIndex: 1 }]);
  const [both, comet] = plan.fullBuildObj.skills;
  assert.equal(merge({ skills: [both] }, plan.addedEntries).counts.addedSupports, 1);
  const incompatible = merge({ skills: [comet] }, plan.addedEntries);
  assert.equal(incompatible.counts.addedSupports, 0);
  assert.match(incompatible.skippedSupportDetails[0].reason, /spells/);
  const empty = await exportPlan(xml, [{ name: 'Energy Retention', socketGroupIndex: 3 }]);
  const result = merge(empty.fullBuildObj, empty.addedEntries);
  assert.equal(result.counts.addedSupports, 1);
  assert.deepEqual(result.merged.skills.slice(0, 2), empty.fullBuildObj.skills.slice(0, 2));
  assert.equal(result.merged.skills[2].support_skills.length, 1);
});

test('RC24 Planner reads Solus Ipse through a slot note and Lineage transfers are order independent', { skip }, async () => {
  const groups = [group('Spark'), group('Comet', [lineage, 1])];
  const add = { name: lineage, socketGroupIndex: 1 };
  const xml = buildXml({ groups, items: { Helmet: helmet } }).replace('<Slot name="Helmet"', '<Slot name="Helmet" note="Upgrade after maps"');
  const plan = await exportPlan(xml, [add]);
  assert.match(plan.fullBuildObj.inventory_slots[0].additional_text, /Upgrade after maps/);
  assert.equal(merge(plan.fullBuildObj, plan.addedEntries).counts.addedSupports, 1);
  const replace = { name: 'Extraction', socketGroupIndex: 2, replaces: lineage };
  for (const selected of [[add, replace], [replace, add]]) {
    for (const options of [{}, { destinationTree: { passives: [] } }]) {
      const transfer = await exportPlan(buildXml({ groups }), selected, options);
      const result = merge(transfer.fullBuildObj, transfer.addedEntries);
      assert.equal(result.counts.addedSupports, 2, JSON.stringify(result.skippedSupportDetails));
      assert.match(JSON.stringify(result.merged.skills[0]), /Radiance/);
      assert.doesNotMatch(JSON.stringify(result.merged.skills[1]), /Radiance/);
    }
  }
});

test('RC25 re-socketed skills keep their measurement and tier toggles are order independent', { skip }, async () => {
  const xml = buildXml({ groups: [group('Spark')] });
  for (const name of ['Spark', 'Comet']) {
    const change = { ...edit('add', name), level: 20 };
    const result = await simulate(xml, [edit('remove', 'Spark'), change]);
    const direct = await simulate(xml, [{ ...change, action: 'swap', replaceGemName: 'Spark' }]);
    assert.ok(result.perSkill[0].after > 0);
    assert.equal(result.perSkill[0].after, direct.perSkill[0].after);
  }
  const missing = await simulate(xml, [{ action: 'add', gemName: 'Rapid Casting I', skillGroupName: coc + ' → Spark' }]);
  assert.match([missing.error, missing.unapplied].join(), /no skill group/i);
  assert.doesNotMatch(missing.exportedXml || '', /Rapid Casting/);
  const tiers = buildXml({ groups: [group('Spark', ['Rapid Casting I', 1], ['Rapid Casting II', 1, false])] });
  const actions = [edit('toggle', 'Rapid Casting II', 1, true), edit('toggle', 'Rapid Casting I', 1, false)];
  const up = await simulate(tiers, actions);
  assert.deepEqual(up.unapplied, []);
  assert.ok(up.dpsDeltaPct > 0);
  assert.equal(up.dpsDeltaPct, (await simulate(tiers, actions.reverse())).dpsDeltaPct);
});

test('RC25 over-cap copies cannot move and legacy or foil helmet notes preserve the legal limit', { skip }, async () => {
  const groups = [group('Spark', [lineage, 1]), group('Comet', [lineage, 1]), group('Arc')];
  const result = await simulate(buildXml({ groups }), [edit('remove', lineage), edit('add', lineage, 3)]);
  assert.match(result.unapplied.join(), /Lineage/);
  for (const rarity of ['UNIQUE', 'RELIC']) {
    for (const legacy of [false, true]) {
      const item = helmet.replace('UNIQUE', rarity).replace('2 additional copies', legacy ? 'an additional copy' : '2 additional copies');
      const xml = buildXml({ groups, items: { Helmet: item } }).replace('<Slot name="Helmet"', '<Slot name="Helmet" note="After maps"');
      const plan = await exportPlan(xml, [{ name: lineage, socketGroupIndex: 3 }], { destinationTree: { passives: [] } });
      const obj = plan.fullBuildObj;
      const keys = (entry, allowed) => assert.deepEqual(Object.keys(entry).filter(k => !allowed.includes(k)), []);
      keys(obj, ['name', 'author', 'description', 'ascendancy', 'inventory_slots', 'passives', 'skills']);
      for (const slot of obj.inventory_slots) keys(slot, ['inventory_id', 'slot_x', 'unique_name', 'additional_text']);
      for (const node of obj.passives) if (typeof node === 'object') keys(node, ['id', 'additional_text', 'weapon_set']);
      for (const skill of obj.skills) {
        keys(skill, ['id', 'support_skills', 'additional_text']);
        for (const gem of skill.support_skills || []) if (typeof gem === 'object') keys(gem, ['id', 'additional_text']);
      }
      const old = structuredClone(obj);
      old.inventory_slots[0].additional_text = 'After maps';
      assert.equal(merge(old, plan.addedEntries).counts.addedSupports, 0);
      const merged = merge(obj, plan.addedEntries);
      assert.equal(merged.counts.addedSupports, legacy ? 0 : 1, rarity + ' ' + legacy);
    }
  }
});

test('RC25 Planner checks destination-only spells, repeated children, rejected sockets and level boundaries', { skip }, async () => {
  const source = await exportPlan(buildXml({ groups: [group(coc, 'Spark', 'Comet')] }), [{ name: 'Pierce I', socketGroupIndex: 1 }]);
  const destination = await exportPlan(buildXml({ groups: [group(coc, 'Fireball', 'Comet')] }), []);
  assert.equal(merge(destination.fullBuildObj, source.addedEntries).counts.addedSupports, 1);
  const duplicates = await exportPlan(buildXml({ groups: [group(coc, 'Spark'), group(coc, 'Spark', 'Spark')] }),
    [{ name: 'Pierce I', socketGroupIndex: 1 }]);
  const merged = merge(duplicates.fullBuildObj, duplicates.addedEntries);
  assert.match(JSON.stringify(merged.merged.skills[0]), /Pierce/);
  const full = buildXml({ groups: [group('Spark', ...supports.slice(0, 4).map((s) => [s, 1])), group('Comet', [lineage, 1])] });
  const picks = [lineage, 'Controlled Destruction'].map((name) => ({ name, socketGroupIndex: 1 }));
  const plan = await exportPlan(full, picks, { destinationTree: { passives: [] } });
  const result = merge(plan.fullBuildObj, plan.addedEntries);
  assert.equal(result.counts.addedSupports, 1, JSON.stringify(result.skippedSupportDetails));
  assert.equal(result.counts.skippedSupports, 1);
  assert.match(result.skippedSupportDetails[0].reason, /Lineage/);
  const later = { id: 'Ballistics', level_interval: [91, 0] };
  const phased = merge({ skills: [{ id: 'Spark', support_skills: [{ id: 'I', level_interval: [31, 90] }, later] }] },
    { supports: [{ id: 'II', replaces_ids: ['I'], target_skill_id: 'Spark' }] });
  assert.deepEqual(phased.merged.skills[0].support_skills, [{ id: 'II', level_interval: [31, 90] }, later]);
});

test('RC26 Coach group names resolve from real active gems and effects', { skip }, async () => {
  for (const [names, label] of [
    [['Skeletal Sniper'], 'Skeletal Sniper → Skeletal Sniper Minion'],
    [[coc, 'Comet', 'Spark'], 'Cast on Critical → Comet, Spark'],
    [['Blasphemy', 'Enfeeble', 'Temporal Chains'], 'Blasphemy → Enfeeble, Temporal Chains'],
    [['Arc', 'Comet'], 'Arc → Comet'],
  ]) {
    const result = await engine.simulateItem(buildXml({ groups: [group(...names)] }), { ...ring, selectedSkillGroups: [label] });
    assert.equal(result.perSkill?.[0].socketGroupIndex, 1, label + ' ' + result.error);
  }
});

test('RC26 explicit edit order, enabled replacements and cross-group moves survive export', { skip }, async () => {
  const toggle = on => edit('toggle', 'Rapid Casting II', 1, on);
  const toggled = await simulate(buildXml({ groups: [group('Spark', ['Rapid Casting II', 1, false])] }), [toggle(true), toggle(false)]);
  assert.match(toggled.exportedXml, /<Gem\b(?=[^>]*Rapid Casting II)(?=[^>]*enabled="false")/);
  assert.equal(toggled.perSkill[0].after, toggled.perSkill[0].before);
  const remove = edit('remove', 'Spark');
  const results = [];
  for (const socketed of [false, true]) {
    const xml = buildXml({ groups: [socketed ? group('Spark', ['Comet', 18, false]) : group('Spark')] });
    const changes = [remove, edit('add', 'Arc', 1, false), { ...edit(socketed ? 'toggle' : 'add', 'Comet', 1, true), level: 18 }];
    const result = await simulate(xml, changes);
    assert.ok(result.perSkill[0].after > 0);
    assert.doesNotMatch(result.warnings.join(), /Comet itself is not calculated/);
    results.push(result.perSkill[0].after);
  }
  assert.equal(results[0], results[1]);
  const move = await simulate(buildXml({ groups: [group('Spark'), group('Arc')] }),
    [remove, { ...edit('add', 'Spark', 2), level: 18 }], { selectedSkillGroups: ['Spark'] });
  assert.ok(move.perSkill[0].after > 0, JSON.stringify(move.perSkill));
  assert.doesNotMatch(move.warnings.join(), /Spark is removed/);
});

test('RC26 merge checks the current spell on the only matching trigger', { skip }, async () => {
  const source = await exportPlan(buildXml({ groups: [group(coc, 'Spark')] }), [{ name: 'Pierce I', socketGroupIndex: 1 }]);
  for (const [spell, count] of [['Fireball', 1], ['Comet', 0]]) {
    const dest = await exportPlan(buildXml({ groups: [group(coc, spell)] }), []);
    const result = merge(dest.fullBuildObj, source.addedEntries);
    assert.equal(result.counts.addedSupports, count);
    if (!count) assert.match(result.skippedSupportDetails[0].reason, /spells/);
  }
});

test('RC27 What-If counts moved damage once and follows cross-group swaps', { skip }, async () => {
  const remove = edit('remove', 'Spark');
  const xml = buildXml({ groups: [group('Spark'), group(['Spark', 18, false])] });
  const both = await simulate(xml, [remove, edit('toggle', 'Spark', 2, true)], { selectedSkillGroups: [1, 2] });
  assert.equal(both.perSkill.length, 2);
  assert.equal(both.perSkill.filter(row => row.after > 0).length, 1, JSON.stringify(both.perSkill));
  const moved = await simulate(buildXml({ groups: [group('Spark'), group('Arc')] }),
    [remove, { ...edit('swap', 'Spark', 2), replaceGemName: 'Arc', level: 18 }], { selectedSkillGroups: ['Spark'] });
  assert.ok(moved.perSkill[0].after > 0);
  assert.doesNotMatch(moved.warnings.join(), /Spark is removed/);
});

test('RC27 What-If binds long Coach names before editing the socket list', { skip }, async () => {
  for (const spells of [['Comet', 'Spark'], ['Lightning Conduit', 'Ball Lightning', 'Eye of Winter', 'Essence Drain', 'Fireball']]) {
    const label = coc + ' → ' + spells.join(', ');
    const changes = [{ action: 'remove', gemName: spells.at(-1) }, { action: 'add', gemName: spells.length === 2 ? 'Fireball' : 'Spark' }];
    const result = await simulate(buildXml({ groups: [group(coc, ...spells)] }),
      changes.map(ch => ({ ...ch, skillGroupName: label })), { selectedSkillGroups: [label] });
    assert.deepEqual(result.unapplied, [], result.error);
    assert.ok(result.exportedXml.includes(changes[1].gemName));
  }
});

test('RC27 a new damaging spell wins over a curse, and unmeasured toggles warn', { skip }, async () => {
  const xml = buildXml({ groups: [group(coc, 'Spark', ['Enfeeble', 18, false])] });
  const changes = [edit('toggle', 'Enfeeble', 1, true), { ...edit('add', 'Comet'), level: 18 }];
  const opts = { selectedSkillGroups: ['Spark'] };
  for (const order of [changes, [...changes].reverse()]) {
    const result = await simulate(xml, [edit('remove', 'Spark'), ...order], opts);
    assert.ok(result.perSkill[0].after > 0, JSON.stringify(result.perSkill));
    assert.match(result.perSkill[0].skillName, /Comet/);
  }
  const toggled = await simulate(buildXml({ groups: [group(coc, 'Spark', ['Comet', 18, false])] }),
    [edit('toggle', 'Comet', 1, true)], opts);
  assert.match(toggled.warnings.join(), /Comet itself is not calculated/);
});

test('RC27 Planner reserves the exact trigger before compatible fallback edits', { skip }, async () => {
  const src = buildXml({ groups: [group(coc, 'Fireball'), group(coc, 'Spark')] });
  const dest = await exportPlan(buildXml({ groups: [group(coc, 'Spark')] }), []);
  const picks = [{ name: 'Pierce II', socketGroupIndex: 1 }, { name: 'Pierce I', socketGroupIndex: 2 }];
  for (const order of [picks, [...picks].reverse()]) {
    const { addedEntries } = await exportPlan(src, order);
    const result = merge(dest.fullBuildObj, addedEntries);
    assert.equal(result.counts.addedSupports, 1);
    assert.ok(JSON.stringify(result.merged.skills).includes(addedEntries.supports.find(s => s.name === 'Pierce I').id));
  }
});

test('RC27 equipped Lineage rolls survive notes and legacy files', { skip }, async () => {
  const groups = [group('Spark'), group('Arc', [lineage, 1]), group('Comet', [lineage, 1])];
  const note = 'Upgrade to the roll with 2 additional copies of each Lineage Support Gem';
  const legacy = helmet.replace('2 additional copies', 'an additional copy');
  const xml = buildXml({ groups, items: { Helmet: legacy } }).replace('<Slot name="Helmet"', '<Slot name="Helmet" note="' + note + '"');
  const plan = await exportPlan(xml, [{ name: lineage, socketGroupIndex: 1 }], { destinationTree: { passives: [] } });
  const slot = plan.fullBuildObj.inventory_slots.find(s => s.inventory_id === 'Helm1');
  assert.ok(slot.additional_text.includes(note));
  delete slot.lineage_bonus;
  assert.equal(merge(plan.fullBuildObj, plan.addedEntries).counts.addedSupports, 0);
  Object.assign(slot, { lineage_bonus: 2, additional_text: 'Upgrade after maps' });
  assert.equal(merge(plan.fullBuildObj, plan.addedEntries).counts.addedSupports, 1);
});

test('What-If follows enabled damage once through support and disabled swaps', { skip }, async () => {
  const pair = buildXml({ groups: [group(coc, 'Spark', 'Comet')] });
  const opts = { selectedSkillGroups: ['Spark', 'Comet'] };
  const swap = gemName => ({ ...edit('swap', gemName), replaceGemName: 'Spark' });
  const result = await simulate(pair, [swap('Pierce I')], opts);
  const equivalent = await simulate(pair, [edit('remove', 'Spark'), edit('add', 'Pierce I')], opts);
  assert.deepEqual(result.perSkill, equivalent.perSkill);
  assert.equal(result.perSkill[0].after, 0);
  const solo = buildXml({ groups: [group(coc, 'Spark')] });
  const comet = { ...edit('add', 'Comet'), level: 18 };
  const disabled = await simulate(solo, [{ ...swap('Arc'), enabled: false }, comet]);
  assert.ok(disabled.perSkill[0].after > 0);
  assert.match(disabled.perSkill[0].skillName, /Comet/);
  const enabled = await simulate(buildXml({ groups: [group(coc, ['Spark', 18, false])] }), [edit('toggle', 'Spark', 1, true)]);
  assert.equal(enabled.perSkill[0].before, 0);
  assert.ok(enabled.perSkill[0].after > 0, JSON.stringify(enabled.perSkill));
  assert.doesNotMatch(enabled.warnings.join(), /Spark itself is not calculated/);
});

test('What-If resolves new spell names in order even with a disabled duplicate', { skip }, async () => {
  for (const trigger of [false, true]) {
    const groups = trigger ? [group(coc, 'Spark'), { ...group(coc, 'Comet'), enabled: false }] : [group('Spark')];
    const skillGroupName = trigger ? coc + ' → Comet' : 'Comet';
    const gemName = trigger ? 'Energy Retention' : 'Rapid Casting I';
    const result = await simulate(buildXml({ groups }), [
      { ...edit('swap', 'Comet'), replaceGemName: 'Spark', level: 10 },
      { action: 'setlevel', gemName: 'Comet', level: 20, skillGroupName },
      { action: 'add', gemName, skillGroupName },
    ]);
    assert.deepEqual(result.unapplied, [], result.error);
    const first = result.exportedXml.split('</Skill>')[0];
    assert.match(first, /<Gem\b(?=[^>]*Comet)(?=[^>]*level="20")/);
    assert.ok(first.includes(gemName), first);
  }
});

test('What-If deduplicates standalone aliases and describes only final trigger damage', { skip }, async () => {
  const xml = buildXml({ groups: [group('Spark'), group('Comet')] });
  const changes = [{ ...edit('setlevel', 'Spark'), level: 20 }];
  const one = await simulate(xml, changes, { selectedSkillGroups: [1, 2] });
  const twice = await simulate(xml, changes, { selectedSkillGroups: [1, 'Spark', 2] });
  assert.deepEqual(twice.perSkill, one.perSkill);
  const toggle = await simulate(buildXml({ groups: [{ ...group(coc, 'Spark', 'Comet'), enabled: false }] }), [edit('toggle', '', 1, true)]);
  assert.match(toggle.warnings.join(), /Spark itself is not calculated.*Comet/);
  const active = await simulate(buildXml({ groups: [group(coc, 'Spark', ['Arc', 18, false])] }),
    [edit('remove', 'Spark'), { ...edit('add', 'Comet'), level: 18 }, edit('toggle', 'Arc', 1, true)]);
  assert.match(active.warnings.join(), /Arc itself is not calculated.*Comet/);
  // A low-level spell on a slow trigger has measurable hits but less than one DPS.
  const hit = await simulate(buildXml({ groups: [{ ...group('Cast on Dodge', ['Spark', 1]), enabled: false }] }),
    [edit('toggle', '', 1, true)], { selectedSkillGroups: ['Spark'] });
  assert.equal(hit.fromZero, true, JSON.stringify(hit.perSkill));
  assert.equal(hit.perSkill[0].metricLabel, 'Avg Hit');
  assert.equal(hit.dpsMetricLabel, 'Avg Hit');
});

test('Planner reserves a trigger with no enabled spells in either edit order', { skip }, async () => {
  const empty = group(coc, ['Comet', 18, false]);
  const src = buildXml({ groups: [group(coc, 'Spark'), empty] });
  const dest = await exportPlan(buildXml({ groups: [empty] }), []);
  const picks = [{ name: 'Boundless Energy I', socketGroupIndex: 1 }, { name: 'Energy Retention', socketGroupIndex: 2 }];
  for (const order of [picks, [...picks].reverse()]) {
    const { addedEntries } = await exportPlan(src, order);
    const result = merge(dest.fullBuildObj, addedEntries);
    assert.equal(result.counts.addedSupports, 1);
    assert.ok(JSON.stringify(result.merged.skills).includes(addedEntries.supports.find(s => s.name === 'Energy Retention').id));
  }
});

test('What-If deduplicates a newly enabled container before the limit and keeps distinct standalone skills', { skip }, async () => {
  const groups = [{ ...group('Cast on Dodge', 'Spark'), enabled: false }, group('Comet'), group('Arc'), group('Fireball')];
  const changes = [edit('toggle', '', 1, true)];
  const selected = ['Spark', 'Comet', 'Arc', 'Fireball'];
  const run = selectedSkillGroups => simulate(buildXml({ groups }), changes, { selectedSkillGroups });
  const base = await run(selected);
  assert.equal(base.perSkill.length, 4);
  for (const aliases of [[1, ...selected], ['Spark', 1, ...selected.slice(1)]]) {
    const result = await run(aliases);
    assert.deepEqual(result.perSkill, base.perSkill);
    assert.deepEqual(result.unapplied, []);
  }
  const pair = await simulate(buildXml({ groups: [group('Spark', 'Comet')] }),
    [{ ...edit('setlevel', 'Comet'), level: 20 }], { selectedSkillGroups: ['Spark', 'Comet'] });
  assert.equal(pair.perSkill.length, 2);
  assert.ok(pair.perSkill[1].after > pair.perSkill[1].before);
});

test('What-If levels the enabled copy and warns when its damage is outside the comparison', { skip }, async () => {
  const xml = buildXml({ groups: [group(coc, ['Comet', 5]), group(coc, 'Arc')] });
  const swap = { ...edit('swap', 'Comet', 2, false), replaceGemName: 'Arc' };
  const level = { action: 'setlevel', gemName: 'Comet', level: 20, skillGroupName: coc + ' → Comet' };
  const result = await simulate(xml, [swap, level], { selectedSkillGroups: [1] });
  assert.ok(result.perSkill[0].after > result.perSkill[0].before, result.error);
  const other = await simulate(buildXml({ groups: [group(coc, 'Spark', ['Comet', 5])] }), [level], { selectedSkillGroups: ['Spark'] });
  assert.match(other.warnings.join(), /Comet itself is not calculated/);
});

test('What-If identifies the main hand in the requested weapon set', { skip }, async () => {
  const rare = (name, base) => ['Rarity: RARE', name, base, 'Implicits: 0', '+10 to Strength'].join('\n');
  const xml = buildXml({ groups: [group('Spark')], items: { 'Weapon 1': rare('First Wand', 'Volatile Wand'), 'Weapon 1 Swap': rare('Other Staff', 'Ashen Staff') } });
  const result = await simulate(xml, [], { items: [{ slot: 'Weapon 2 Swap', itemText: rare('Shield', 'Omen Crest Shield') }] });
  assert.match(result.error, /Other Staff/);
});

test('Planner refuses two unrelated trigger retargets to the same destination', { skip }, async () => {
  const src = buildXml({ groups: [group(coc, 'Spark'), group(coc, 'Comet')] });
  const dest = await exportPlan(buildXml({ groups: [group(coc, 'Arc')] }), []);
  const picks = [{ name: 'Boundless Energy I', socketGroupIndex: 1 }, { name: 'Energy Retention', socketGroupIndex: 2 }];
  const { addedEntries } = await exportPlan(src, picks);
  const result = merge(dest.fullBuildObj, addedEntries);
  assert.equal(result.counts.addedSupports, 0);
  assert.equal(result.skippedSupportDetails.length, 2);
});

test('What-If pins the same trigger baseline and preview with an extra group', { skip }, async () => {
  for (const active of [false, true]) {
    const trigger = { ...group(active ? coc : 'Cast on Dodge', 'Spark', ['Comet', 18, !active]), enabled: active };
    const xml = buildXml({ groups: [trigger, group('Arc')] });
    const changes = [...(active ? [] : [edit('toggle', '', 1, true)]), edit('toggle', 'Comet', 1, active)];
    const run = selectedSkillGroups => simulate(xml, changes, { selectedSkillGroups });
    const one = await run([1]);
    const both = await run([1, 2]);
    assert.ok(one.perSkill[0].after > 0, JSON.stringify(one.perSkill));
    assert.deepEqual(both.perSkill[0], one.perSkill[0]);
  }
});

test('What-If edits enabled copies across groups and within a swapped group', { skip }, async () => {
  const xml = buildXml({ groups: [group(coc, 'Spark', ['Comet', 5, false]), group(coc, ['Comet', 5])] });
  const change = { action: 'setlevel', gemName: 'Comet', level: 20, skillGroupName: coc + ' → Comet' };
  const result = await simulate(xml, [change], { selectedSkillGroups: ['Spark'] });
  assert.match(result.exportedXml.split('</Skill>')[1], /<Gem\b(?=[^>]*Comet)(?=[^>]*level="20")/);
  for (const gems of [[['Comet', 5, false], 'Arc'], ['Arc', ['Comet', 5, false]]]) {
    const swapped = await simulate(buildXml({ groups: [group(coc, 'Spark', ...gems)] }),
      [{ ...edit('swap', 'Comet'), replaceGemName: 'Arc' }, edit('remove', 'Comet')]);
    assert.match(swapped.exportedXml, /<Gem\b(?=[^>]*Comet)(?=[^>]*enabled="false")/);
    assert.doesNotMatch(swapped.exportedXml, /<Gem\b(?=[^>]*Comet)(?=[^>]*enabled="true")/);
  }
});

test('Planner releases exact matches after Lineage rejection and counts only compatible source groups', { skip }, async () => {
  const src = buildXml({ groups: [group(coc, 'Spark'), group(coc, 'Comet')] });
  const run = async (groups, picks) => {
    const dest = await exportPlan(buildXml({ groups }), []);
    const { addedEntries } = await exportPlan(src, picks);
    assert.equal(addedEntries.supports.length, 2);
    return merge(dest.fullBuildObj, addedEntries);
  };
  const first = { name: 'Boundless Energy I', socketGroupIndex: 1 };
  const second = { name: 'Energy Retention', socketGroupIndex: 2 };
  const shared = await run([group(coc, 'Arc')], [first, { name: second.name, targetSkill: 'Spark' }]);
  assert.equal(shared.counts.addedSupports, 2, JSON.stringify(shared.skippedSupportDetails));
  for (const name of [second.name, 'Rapid Casting I']) {
    const picks = [{ ...first, name: lineage }, { ...second, name }];
    for (const order of [picks, [...picks].reverse()]) {
      const rejected = await run([group(coc, 'Spark'), group('Arc', [lineage, 1])], order);
      assert.equal(rejected.counts.addedSupports, 1, JSON.stringify(rejected.skippedSupportDetails));
      assert.match(rejected.skippedSupportDetails[0].reason, /Lineage/);
    }
  }
  const compatible = await run([group(coc, 'Firestorm')], [{ ...first, name: 'Pierce I' }, second]);
  assert.equal(compatible.counts.addedSupports, 1, JSON.stringify(compatible.skippedSupportDetails));
  assert.match(compatible.skippedSupportDetails[0].reason, /does not work/);
});

test('Dormant triggers measure the final spell with or without a comparison', { skip }, async () => {
  for (const installed of [true, false]) {
    const trigger = { ...group(coc, 'Spark', ...(installed ? ['Comet'] : [])), enabled: false };
    const xml = buildXml({ groups: [trigger, group('Arc')] });
    const changes = [edit('toggle', '', 1, true), ...(installed
      ? [edit('toggle', 'Comet', 1, false), edit('toggle', 'Comet', 1, true)]
      : [{ ...edit('add', 'Comet'), level: 18 }])];
    const one = await simulate(xml, changes, { selectedSkillGroups: [1] });
    const both = await simulate(xml, changes, { selectedSkillGroups: [1, 2] });
    assert.match(one.perSkill[0].skillName, /Comet/);
    assert.deepEqual(both.perSkill[0], one.perSkill[0]);
  }
});

test('Named activation and preceding edits target the selected duplicate', { skip }, async () => {
  const xml = buildXml({ groups: [group(coc, 'Spark'), group([coc, 18, false], 'Spark')] });
  const opts = { selectedSkillGroups: [2] };
  const on = edit('toggle', coc, 2, true);
  const named = await simulate(xml, [{ ...on, skillGroupIndex: undefined, skillGroupName: coc + ' → Spark' }], opts);
  assert.deepEqual(named.perSkill, (await simulate(xml, [on], opts)).perSkill);
  const pair = buildXml({ groups: [group('Fireball'), { ...group('Fireball'), enabled: false }] });
  for (const change of [{ action: 'add', gemName: penetration }, { action: 'setlevel', gemName: 'Fireball', level: 25 }]) {
    const enable = edit('toggle', '', 2, true);
    const result = await simulate(pair, [{ ...change, skillGroupName: 'Fireball' }, enable], opts);
    const expected = await simulate(pair, [enable, { ...change, skillGroupIndex: 2 }], opts);
    assert.ok(expected.perSkill[0].after > 0);
    assert.deepEqual(result.perSkill, expected.perSkill);
  }
});

test('An installed support does not compete for a trigger transfer', { skip }, async () => {
  const dest = await exportPlan(buildXml({ groups: [group(coc, 'Arc', ['Boundless Energy I', 1])] }), []);
  const picks = [{ name: 'Boundless Energy I', socketGroupIndex: 1 }, { name: 'Energy Retention', socketGroupIndex: 2 }];
  for (const first of ['Spark', 'Arc']) for (const order of [picks, [...picks].reverse()]) {
    const src = buildXml({ groups: [group(coc, first), group(coc, 'Comet')] });
    const result = merge(dest.fullBuildObj, (await exportPlan(src, order)).addedEntries);
    assert.equal(result.counts.addedSupports, 1, JSON.stringify(result.skippedSupportDetails));
    assert.match(result.skippedSupportDetails[0].reason, /already has/);
  }
});

test('Recorded endgame applies the final resistance penalty below level 66', { skip }, async () => {
  const xml = buildXml({ level: 65, groups: [group('Spark')] });
  const campaign = await engine.simulateItem(xml, { ...ring, waystoneTier: 'campaign', campaignAct: 6 });
  const endgame = await engine.simulateItem(xml, { ...ring, waystoneTier: 'auto', campaignAct: 7 });
  assert.equal(endgame.before.fireRes, campaign.before.fireRes - 10);
});

test('Dormant container and named spell resolve once per final source in either order', { skip }, async () => {
  for (const add of [true, false]) {
    const xml = buildXml({ groups: [{ ...group(coc, 'Spark', ...(add ? [] : ['Comet'])), enabled: false }] });
    const changes = [edit('toggle', '', 1, true), { ...edit(add ? 'add' : 'remove', 'Comet'), level: 18 }];
    for (const selectedSkillGroups of [[coc, 'Spark'], ['Spark', coc]]) {
      const result = await simulate(xml, changes, { selectedSkillGroups });
      assert.ok(result.ok, result.error);
      assert.deepEqual(result.perSkill.map(s => s.skillName.match(/Spark|Comet/)[0]).sort(), add ? ['Comet', 'Spark'] : ['Spark']);
      assert.ok(result.perSkill.every(s => s.before === 0 && s.after > 0));
    }
  }
});

test('A new active spell can be measured alongside a disabled gem', { skip }, async () => {
  const xml = buildXml({ groups: [group(['Spark', 18, false]), group('Arc')] });
  for (const selectedSkillGroups of [[1], [1, 2]]) {
    const result = await simulate(xml, [{ ...edit('add', 'Comet'), level: 18 }], { selectedSkillGroups });
    assert.ok(result.ok, result.error);
    assert.equal(result.perSkill.length, selectedSkillGroups.length);
    assert.match(result.perSkill[0].skillName, /Comet/);
    assert.ok(result.perSkill[0].after > 0);
  }
});

test('What-If binds dormant targets to the final enabled gem after the whole batch', { skip }, async () => {
  for (const off of [true, false]) {
    const xml = buildXml({ groups: [{ ...group(['Spark', 18, false]), enabled: !off }, group('Arc')] });
    const on = off ? [edit('toggle', '', 1, true)] : [];
    for (const name of ['Comet', 'Spark']) {
      const change = { ...edit('add', name), level: 18 };
      const byIndex = await simulate(xml, [...on, change], { selectedSkillGroups: [1] });
      assert.ok(byIndex.ok, byIndex.error);
      assert.equal(byIndex.perSkill[0].before, 0);
      assert.ok(byIndex.perSkill[0].after > 0);
      assert.match(byIndex.perSkill[0].skillName, new RegExp(name));
      const pair = await simulate(xml, [change, ...on], { selectedSkillGroups: [name === 'Spark' ? name : 1, 2] });
      assert.equal(pair.perSkill.length, 2, pair.error);
      assert.deepEqual(pair.perSkill[0], byIndex.perSkill[0]);
      const reopened = await engine.simulateItem(pair.exportedXml, { ...ring, selectedSkillGroups: [1] });
      assert.equal(pair.perSkill[0].after, reopened.perSkill[0].before);
    }
    const disabled = [...on, edit('add', 'Comet', 1, false)];
    const one = await simulate(xml, disabled, { selectedSkillGroups: [1] });
    assert.equal(one.ok, false);
    const mixed = await simulate(xml, disabled, { selectedSkillGroups: [1, 2] });
    assert.deepEqual(mixed.perSkill.map(s => s.skillName), ['Arc']);
    const enabled = await simulate(xml, [...disabled, edit('toggle', 'Comet', 1, true)], { selectedSkillGroups: [1] });
    assert.ok(enabled.perSkill[0].after > 0);
  }
});

test('An impossible exact trigger addition leaves the full group available for a valid swap', { skip }, async () => {
  const dest = await exportPlan(buildXml({ groups: [group(coc, 'Spark', ...supports.slice(0, 4).map(name => [name, 1]))] }), []);
  const src = buildXml({ groups: [group(coc, 'Spark'), group(coc, 'Comet', ['Rapid Casting I', 1])] });
  const picks = [{ name: 'Energy Retention', socketGroupIndex: 1 }, { name: 'Rapid Casting II', replaces: 'Rapid Casting I', socketGroupIndex: 2 }];
  for (const order of [picks, [...picks].reverse()]) {
    const result = merge(dest.fullBuildObj, (await exportPlan(src, order)).addedEntries);
    assert.equal(result.counts.addedSupports, 1, JSON.stringify(result.skippedSupportDetails));
    assert.equal(result.skippedSupportDetails[0].name, 'Energy Retention');
    assert.match(result.skippedSupportDetails[0].reason, /already has 5/);
  }
});

test('What-If resolves new and replaced spells before deduplication and the comparison limit', { skip }, async () => {
  const swap = { ...edit('swap', 'Spark'), replaceGemName: 'Comet', level: 18 };
  const trigger = buildXml({ groups: [group(coc, 'Comet', ['Spark', 18, false])] });
  const run = (xml, changes, selectedSkillGroups) => simulate(xml, changes, { selectedSkillGroups });
  const single = await run(trigger, [swap], ['Comet']);
  assert.ok(single.perSkill[0].before > 0 && single.perSkill[0].after > 0);
  for (const order of [['Spark', 'Comet'], ['Comet', 'Spark']]) {
    assert.deepEqual((await run(trigger, [swap], order)).perSkill, single.perSkill);
  }
  const disabled = buildXml({ groups: [group(['Comet', 18, false])] });
  const added = buildXml({ groups: [group(['Spark', 18, false])] });
  for (const [xml, change] of [[disabled, swap], [added, { ...edit('add', 'Comet'), level: 18 }]]) {
    const byName = await run(xml, [change], ['Comet']);
    assert.ok(byName.ok, byName.error);
    assert.deepEqual(byName.perSkill, (await run(xml, [change], [1])).perSkill);
    assert.equal(byName.perSkill[0].before, 0);
    assert.ok(byName.perSkill[0].after > 0);
  }
  const active = ['Arc', 'Spark', 'Fireball', 'Frostbolt'];
  const xml = buildXml({ groups: [group(['Ice Nova', 18, false]), ...active.map(name => group(name))] });
  const changes = [edit('add', 'Comet', 1, false), { ...edit('setLevel', 'Frostbolt', 5), level: 20 }];
  const result = await run(xml, changes, [1, ...active]);
  assert.deepEqual(result.perSkill.map(s => s.skillName), active);
  assert.ok(result.perSkill[3].after > result.perSkill[3].before);
});

test('What-If follows distinct trigger additions and same-batch replacements in selection order', { skip }, async () => {
  const xml = buildXml({ groups: [group(coc, 'Spark'), group('Cast on Elemental Ailment', 'Arc')] });
  const adds = [1, 2].map(i => ({ ...edit('add', 'Comet', i), level: 18 }));
  for (const changes of [adds, [...adds].reverse()]) {
    const both = await simulate(xml, changes, { selectedSkillGroups: ['Comet (CoC)', 'Comet (CoEA)'] });
    assert.deepEqual(both.perSkill.map(s => s.socketGroupIndex), [1, 2]);
    assert.ok(both.perSkill.every(s => s.before === 0 && s.after > 0));
  }
  const swapped = await simulate(xml, [adds[0], { ...edit('swap', 'Frost Wall'), replaceGemName: 'Comet', level: 18 }],
    { selectedSkillGroups: ['Comet (CoC)', 'Arc'] });
  const replay = await simulate(swapped.exportedXml, [], { selectedSkillGroups: ['Frost Wall (CoC)'] });
  assert.equal(swapped.perSkill[0].before, 0);
  assert.ok(swapped.perSkill[0].after > 0);
  assert.equal(swapped.perSkill[0].after, replay.perSkill[0].before);
  const full = buildXml({ groups: ['Spark', 'Arc', 'Ice Nova', 'Flameblast', 'Fireball'].map(n => group(n)) });
  const change = [{ ...edit('swap', 'Comet'), replaceGemName: 'Spark', level: 18 }];
  const result = await simulate(full, change, { selectedSkillGroups: ['Comet', 'Arc', 'Ice Nova', 'Flameblast', 'Fireball', 'Spark'] });
  assert.deepEqual(result.perSkill.map(s => s.socketGroupIndex), [1, 2, 3, 4]);
  assert.ok(result.perSkill[0].before > 0 && result.perSkill[0].after > 0);
  const supported = await simulate(full, [], { configOverrides: { conditionEnemyCursed: true } });
  assert.equal(supported.ok, true, supported.error);
  const unsupported = await simulate(full, [], { configOverrides: { conditionFixtureUnknown: true } });
  assert.equal(unsupported.ok, false);
  assert.match(unsupported.error, /combat setting.*not supported/i);
  assert.doesNotMatch(unsupported.error, /conditionFixtureUnknown/);
});

test('What-If binds a proposed child to the successful edit and final trigger', { skip }, async () => {
  const coea = 'Cast on Elemental Ailment';
  const add = i => ({ ...edit('add', 'Comet', i), level: 18 });
  const swap = (replaceGemName, gemName) => ({ ...edit('swap', gemName), replaceGemName, level: 18 });
  for (const [groups, changes, target, finalName, index] of [
    [[group(coc, 'Spark', ['Comet', 18, false])], [add(1), swap('Comet', 'Frost Wall')], 'Comet (CoC)', 'Frost Wall (CoC)', 1],
    [[group(coc, 'Spark')], [swap(coc, coea), add(1)], 'Comet (CoEA)', 'Comet (CoEA)', 1],
    [[group(coc, 'Spark'), group(coea, 'Ice Nova')], [swap('Frost Wall', 'Comet'), add(2)], 'Comet', 'Comet (CoEA)', 2],
  ]) {
    const result = await simulate(buildXml({ groups: [...groups, group('Arc')] }), changes, { selectedSkillGroups: [target, 'Arc'] });
    assert.ok(result.ok, result.error);
    const row = result.perSkill.find(s => s.socketGroupIndex === index);
    assert.equal(row?.before, 0, JSON.stringify(result.perSkill));
    assert.ok(row.after > 0);
    if (result.exportedXml) {
      const replay = await simulate(result.exportedXml, [], { selectedSkillGroups: [finalName] });
      assert.equal(row.after, replay.perSkill[0].before);
    }
  }
  const xml = buildXml({ groups: [group(coc, 'Comet'), group(coea, 'Comet')] });
  const name = 'Comet (' + coea + ')';
  const result = await simulate(xml, [{ action: 'setlevel', gemName: 'Comet', level: 20, skillGroupName: name }], { selectedSkillGroups: [name] });
  assert.equal(result.perSkill[0].socketGroupIndex, 2);
  assert.match(result.exportedXml.split('</Skill>')[1], /<Gem\b(?=[^>]*Comet)(?=[^>]*level="20")/);
});

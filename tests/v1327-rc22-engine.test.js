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
const item = (base, mod = '') => ['Rarity: RARE', 'Storm Song', base, 'Implicits: 0', mod].join('\n');
const group = (...gems) => ({ gems: gems.map((g) => Array.isArray(g) ? g : [g, 18]) });
const trigger = (...gems) => buildXml({ groups: [group('Cast on Critical', ...gems)] });

test('RC22 exact named children, full comparison labels and Stats keep independent damage in a shared group', { skip }, async () => {
  const xml = trigger('Comet', 'Spark');
  const swap = { slot: 'Ring 1', itemText: item('Ruby Ring', '50% increased Lightning Damage') };
  for (const selectedSkillGroups of [['Comet', 'Spark'], ['Cast on Critical → Spark', 'Comet']]) {
    const result = await engine.simulateItem(xml, { ...swap, selectedSkillGroups });
    assert.ok(result.ok, result.error);
    assert.equal(result.perSkill.length, 2);
    for (const [index, row] of result.perSkill.entries()) {
      assert.ok(row.skillName.includes(selectedSkillGroups[index].split(' → ').at(-1)));
      assert.ok(row.skillName.includes('Spark') ? row.after > row.before * 1.4 : row.after === row.before);
    }
  }
  const stats = await engine.queryPobData(xml, { selectedSkillGroups: ['Spark'] });
  assert.ok(stats.ok, stats.error);
  assert.match(stats.stats.perSkill[0].skillName, /Spark/);
  const result = await engine.simulateItem(trigger(['Fireball', 18, false], 'Comet'), { ...swap, selectedSkillGroups: ['Fireball', 'Comet'] });
  assert.ok(result.ok, result.error);
  assert.match(result.perSkill[0].skillName, /Comet/);
  assert.match(result.unapplied.join(), /Fireball/);
  const enabled = await engine.simulateWhatIf(xml.replace('<Skill enabled="true"', '<Skill enabled="false"'), {
    selectedSkillGroups: ['Spark'], gemChanges: [{ action: 'toggle', skillGroupIndex: 1, enabled: true }],
  });
  assert.ok(enabled.ok, enabled.error);
  assert.match(enabled.perSkill[0].skillName, /Spark/);
  assert.equal(enabled.perSkill[0].after, stats.stats.perSkill[0].value);
});

test('RC22 named multi-effect gems select their damaging effect for items and What-If', { skip }, async () => {
  for (const [name, weapon] of [['Siege Ballista', 'Makeshift Crossbow'], ['Shockwave Totem', 'Wooden Club'], ['Dark Effigy', 'Dueling Wand']]) {
    const xml = buildXml({ groups: [group(name)], items: { 'Weapon 1': item(weapon) } });
    for (const method of ['simulateItem', 'simulateWhatIf']) {
      const swap = { slot: 'Ring 1', itemText: item('Ruby Ring', '50% increased Damage') };
      const result = await engine[method](xml, { ...swap, selectedSkillGroups: [name] });
      assert.ok(result.ok, result.error);
      assert.ok(result.perSkill[0].before > 0, name + JSON.stringify(result.perSkill));
      const numeric = await engine[method](xml, { ...swap, selectedSkillGroups: [1] });
      assert.equal(result.perSkill[0].before, numeric.perSkill[0].before, name);
    }
  }
});

test('RC22 all 24 reported multi-effect gems have a damaging named result with compatible equipment', { skip }, async () => {
  const cases = {
    'Makeshift Crossbow': ['Siege Ballista', 'Artillery Ballista', 'Toxic Domain'],
    'Bastard Sword': ['Slicing Winds', 'Seething Metal', 'Blade Plunge', 'Rain of Blades', 'Shock and Awe'],
    'Glass Shank': ['Nightmare'],
    'Changeling Talisman': ['Lunar Blessing', 'Walking Calamity'],
    'Wrapped Quarterstaff': ['Charged Staff', 'Repulsion'],
    'Dualstring Bow': ['Ice-Tipped Arrows'],
    'Wooden Club': ['Shockwave Totem', 'Dark Effigy', 'Wind Dancer', 'Fortifying Cry', 'Infernal Cry',
      'Explosive Transmutation', 'Spirits of Solerai', 'Magma Barrier', "Bloodhound's Mark", 'Intimidate'],
  };
  for (const [base, names] of Object.entries(cases)) {
    const items = { 'Weapon 1': item(base, '100% increased Physical Damage') };
    if (base === 'Wooden Club') items['Weapon 2'] = item('Omen Crest Shield');
    for (const name of names) {
      const xml = buildXml({ groups: [group(name)], items });
      const result = await engine.queryPobData(xml, { selectedSkillGroups: [name] });
      assert.ok(result.ok, name + ' ' + result.error);
      assert.ok(result.stats.perSkill[0].value > 0, name);
    }
  }
});

test('RC22 ordinary traps and cries do not become containers, disabled spells occupy trigger sockets', { skip }, async () => {
  for (const [main, other] of [['Spark', 'Fire Trap'], ['Lightning Arrow', 'Trail of Caltrops'], ['Fireball', 'Ancestral Cry']]) {
    const result = await engine.exportPoe2Build(buildXml({ groups: [group(main, other)] }), {});
    assert.ok(result.ok, result.error);
    assert.ok(result.fullBuildObj.skills[0].id.endsWith(main.replaceAll(' ', '')), result.fullBuildObj.skills[0].id);
  }
  const xml = trigger('Comet', ['Fireball', 18, false], ['Rapid Casting I', 1], ['Arcane Surge', 1], ['Elemental Focus', 1]);
  const lab = await engine.runLabReport(xml, { includeAnoints: false });
  assert.ok(lab.ok, lab.error);
  assert.ok(lab.supportGems.availableNow.length && lab.supportGems.availableNow.every((row) => row.replaces));
  const result = await engine.simulateWhatIf(xml, { addSupportName: 'Elemental Penetration', exportXml: true });
  assert.ok(!result.exportedXml);
  assert.match(result.exportErr, /only 5/);
  assert.match(result.warnings.join(), /6 socketed gems.*only 5/);
});

test('RC22 export follows Comet in reordered triggers and skips ambiguous stock child-only files', { skip }, async () => {
  const xml = buildXml({ groups: [group('Cast on Critical', 'Comet'), group('Cast on Critical', 'Spark')] })
    .replaceAll('mainActiveSkill="1"', 'mainActiveSkill="2"');
  const result = await engine.exportPoe2Build(xml, { selectedSupports: [{ name: 'Elemental Penetration', socketGroupIndex: 1 }] });
  assert.ok(result.ok, result.error);
  const [comet, spark] = result.fullBuildObj.skills;
  const { merged, counts } = mergeAdditionsIntoBuildJson({ skills: [spark, comet] }, result.addedEntries);
  assert.equal(counts.addedSupports, 1);
  assert.equal(merged.skills.at(-1).support_skills.at(-1).id, result.addedEntries.supports[0].id);
  const bare = mergeAdditionsIntoBuildJson({ skills: [{ id: comet.support_skills[0].id }] }, result.addedEntries);
  assert.equal(bare.counts.addedSupports, 0);
  assert.equal(bare.counts.skippedSupports, 1);
});

test('RC22 Lineage limits apply across What-If edits, export selections and existing destination sockets', { skip }, async () => {
  const xml = buildXml({ groups: [group('Spark'), group('Arc')] });
  const name = "Esh's Radiance";
  const changes = [1, 2].map((skillGroupIndex) => ({ skillGroupIndex, action: 'add', gemName: name }));
  const result = await engine.simulateWhatIf(xml, { gemChanges: changes, selectedSkillGroups: [1, 2] });
  assert.ok(result.ok, result.error);
  assert.match(result.unapplied.join(), /Lineage/);
  assert.equal(result.perSkill[1].before, result.perSkill[1].after);
  const plan = await engine.exportPoe2Build(xml, { selectedSupports: [1, 2].map((socketGroupIndex) => ({ socketGroupIndex, name })) });
  assert.ok(plan.ok, plan.error);
  assert.equal(plan.addedEntries.supports.length, 1);
  assert.match(plan.skippedSupports[0].reason, /Lineage/);
  plan.fullBuildObj.skills[1].support_skills = [plan.addedEntries.supports[0].id];
  assert.equal(mergeAdditionsIntoBuildJson(plan.fullBuildObj, plan.addedEntries).counts.addedSupports, 0);
});

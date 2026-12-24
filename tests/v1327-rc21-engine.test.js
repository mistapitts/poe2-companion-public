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

test('RC21 both item and bundle preserve Escape Shot when the new weapon disables it', { skip }, async () => {
  const xml = buildXml({ groups: [group('Escape Shot')], items: { 'Weapon 1': item('Dualstring Bow') } });
  const swap = { slot: 'Weapon 1', itemText: item('Hardwood Spear') };
  for (const result of [await engine.simulateItem(xml, swap), await engine.simulateBundle(xml, { items: [swap] })]) {
    assert.ok(result.ok, result.error);
    assert.equal(result.dpsDeltaPct, -100, JSON.stringify(result.perSkill));
    assert.match(result.warnings.join(), /not usable/);
  }
});

test('RC21 zero damage stays on Comet, an explicit disabled Fireball never measures its sibling', { skip }, async () => {
  const swap = { slot: 'Weapon 1', itemText: item('Dueling Wand', 'Deal no Non-Lightning Damage') };
  for (const method of ['simulateItem', 'simulateWhatIf']) {
    const xml = trigger('Comet', 'Spark').replace('mainActiveSkill="1"', 'mainActiveSkill="2"');
    const result = await engine[method](xml, { ...swap, selectedSkillGroups: ['Comet'] });
    assert.ok(result.ok, result.error);
    assert.equal(result.dpsDeltaPct, -100, JSON.stringify(result.perSkill));
    assert.match(result.perSkill[0].skillName, /Comet/);
    assert.doesNotMatch(result.warnings.join(), /becomes/);
    const off = await engine[method](trigger('Comet', ['Fireball', 18, false]), { ...swap, selectedSkillGroups: ['Fireball'] });
    assert.equal(off.ok, false);
    assert.match(off.error, /Fireball.*switched off/);
  }
});

test('RC21 enabling two sibling spells measures the requested gem in either edit order', { skip }, async () => {
  const xml = trigger('Spark', ['Fireball', 18, false], ['Comet', 18, false]);
  const changes = ['Fireball', 'Comet'].map((gemName) => ({ action: 'toggle', enabled: true, skillGroupIndex: 1, gemName }));
  const scores = [];
  for (const gemChanges of [changes, [...changes].reverse()]) {
    const result = await engine.simulateWhatIf(xml, { selectedSkillGroups: ['Fireball'], gemChanges });
    assert.ok(result.ok, result.error);
    const row = result.perSkill[0];
    assert.match(row.skillName, /Fireball/);
    assert.ok(row.before === 0 && row.after > 0);
    scores.push(row.after);
  }
  assert.equal(scores[0], scores[1]);
});

test('RC21 a selected child exports under its trigger alongside sibling notes, level, quality and supports', { skip }, async () => {
  const xml = trigger(['Comet', 20], 'Fireball', ['Rapid Casting II', 1])
    .replace('mainActiveSkill="1"', 'mainActiveSkill="2"')
    .replace('nameSpec="Comet" level="20" quality="0"', 'nameSpec="Comet" level="20" quality="20"')
    .replace('nameSpec="Fireball"', 'nameSpec="Fireball" note="Save for bosses"');
  const result = await engine.exportPoe2Build(xml, { selectedSupports: [{ name: 'Elemental Penetration', socketGroupIndex: 1 }] });
  assert.ok(result.ok, result.error);
  const { merged, counts } = mergeAdditionsIntoBuildJson(result.fullBuildObj, result.addedEntries);
  assert.equal(counts.addedSupports, 1);
  const [skill] = merged.skills;
  assert.match(skill.id, /CastOnCrit/i);
  const sockets = skill.support_skills;
  assert.equal(sockets.length, 4);
  assert.equal(sockets.find((s) => s.id?.endsWith('SkillGemComet')).additional_text, 'Level 20, 20% Quality');
  assert.equal(sockets.find((s) => s.id?.endsWith('SkillGemFireball')).additional_text, 'Save for bosses');
});

test('RC21 Lab and What-If count Comet as one of the five trigger sockets', { skip }, async () => {
  const xml = trigger('Comet', ...['Rapid Casting I', 'Arcane Surge', 'Elemental Focus', 'Extraction'].map((s) => [s, 1]));
  const lab = await engine.runLabReport(xml, { includeAnoints: false });
  assert.ok(lab.ok, lab.error);
  assert.ok(lab.supportGems.availableNow.length);
  for (const row of lab.supportGems.availableNow) assert.ok(row.replaces, row.name);
  const result = await engine.simulateWhatIf(xml, { addSupportName: 'Elemental Penetration' });
  assert.match(result.warnings.join(), /6 socketed gems.*only 5/);
});

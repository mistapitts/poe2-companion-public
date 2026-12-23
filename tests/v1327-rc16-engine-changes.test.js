const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/isolated-env');
const { PatientPob2Engine } = require('./helpers/patient-engine');

const { findPobInstallDir } = require('../overlay/pob-engine');
const { planSimPass } = require('../hub/coach-sim-schema');
const { formatSimulationResultsForCoach } = require('../hub/pob-parser');

const skip = findPobInstallDir() ? false : 'Path of Building 2 not installed on this runner';

// One engine for all tests that calculate. Starting it takes seconds.
const pob = new PatientPob2Engine();
test.after(() => pob.close());

const worn = (name, base, lines, implicits = []) => ['Rarity: RARE', name, base, 'Item Level: 80', `Implicits: ${implicits.length}`, ...implicits, ...lines].join('\n');
const copied = (itemClass, base, lines) => ['Item Class: ' + itemClass, 'Rarity: Rare', 'Doom Song', base, '--------', 'Item Level: 80', '--------', ...lines].join('\n');

/** A PoB2 build. groups: [{ gems: [['Spark', 18]], enabled }], items: { 'Weapon 1': text }. */
function buildXml({ level = 90, className = 'Sorceress', classId = 7, ascendancy = 'None', ascendancyId = 0, groups = [], items = {} } = {}) {
  const rows = Object.values(items).map((text, i) => `<Item id="${i + 1}">\n${text}\n</Item>`).join('\n');
  const slots = Object.keys(items).map((slot, i) => `<Slot name="${slot}" itemId="${i + 1}"/>`).join('');
  const skills = groups.map((g) => `<Skill enabled="${g.enabled !== false}" label="" mainActiveSkill="1" slot="${g.slot || ''}"${g.source ? ` source="${g.source}"` : ''}>${g.gems.map(([name, gemLevel = 1]) => (
    `<Gem nameSpec="${name}" level="${gemLevel}" quality="0" enabled="true" count="1" enableGlobal1="true" enableGlobal2="true"/>`)).join('')}</Skill>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
<Build level="${level}" targetVersion="0_1" className="${className}" ascendClassName="${ascendancy}" mainSocketGroup="1" characterLevelAutoMode="false"></Build>
<Skills activeSkillSet="1"><SkillSet id="1">${skills}</SkillSet></Skills>
<Tree activeSpec="1"><Spec title="Main" treeVersion="1_0" classId="${classId}" ascendClassId="${ascendancyId}" nodes=""></Spec></Tree>
<Items activeItemSet="1">${rows}<ItemSet id="1">${slots}</ItemSet></Items>
<Config activeConfigSet="1"><ConfigSet id="1" title="Default"></ConfigSet></Config>
</PathOfBuilding2>`;
}

test('RC16 a better weapon that grants the same skill keeps that skill and its supports', { skip }, async () => {
  const xml = buildXml({ items: { 'Weapon 1': worn('Old Staff', 'Ashen Staff', ['20% increased Spell Damage'], ['Grants Skill: Level 16 Firebolt']) } });
  const better = copied('Staves', 'Ashen Staff', ['Grants Skill: Level 18 Firebolt', '--------', '90% increased Spell Damage']);
  const request = { slot: 'Weapon 1', itemText: better, selectedSkillGroups: ['Firebolt'] };
  const alone = await pob.simulateItem(xml, request);
  assert.equal(alone.ok, true, alone.error);
  assert.ok(alone.dpsDeltaPct > 20, `${alone.dpsDeltaPct}% ${alone.warnings.join('; ')}`);
  assert.doesNotMatch(alone.warnings.join('; '), /taken off|damage is gone/);
  assert.equal((await pob.simulateBundle(xml, { ...request, items: [request] })).dpsDeltaPct, alone.dpsDeltaPct);

  // The support counts before and after the change of weapon, so it does not turn the upgrade into a loss.
  const support = { gemName: 'Controlled Destruction', skillGroupName: 'Firebolt' };
  const supported = await pob.simulateWhatIf(xml, { selectedSkillGroups: ['Firebolt'], gemChanges: [{ action: 'add', ...support }], exportXml: true, exportCode: true });
  assert.ok(supported.dpsDeltaPct > 5, supported.error);
  const both = await pob.simulateItem(supported.exportedXml, request);
  assert.equal(both.before.combinedDps, supported.after.combinedDps);
  assert.ok(Math.abs(both.dpsDeltaPct - alone.dpsDeltaPct) < 5, `${both.dpsDeltaPct}% with the support, ${alone.dpsDeltaPct}% without`);
  const again = await pob.simulateItem(supported.exportedXml, request);
  assert.deepEqual([again.before, again.after], [both.before, both.after], 'the build is unchanged after the test');
});

test('RC16 the basic attack of a character without skill gems is compared with the one of the new weapon', { skip }, async () => {
  const xml = buildXml({ level: 40, className: 'Warrior', classId: 6, items: { 'Weapon 1': worn('Old Mace', 'Torment Club', []) } });
  const test1 = await pob.simulateItem(xml, { itemText: copied('Two Hand Maces', 'Cultist Greathammer', ['120% increased Physical Damage']) });
  assert.equal(test1.perSkill[0].skillName, 'Mace Strike');
  assert.ok(test1.after.combinedDps > 0, test1.warnings.join('; '));
  assert.doesNotMatch(test1.warnings.join('; '), /damage is gone|becomes/);
  const test2 = await pob.simulateItem(xml, { itemText: copied('Bows', 'Double Limb Bow', ['120% increased Physical Damage']) });
  assert.ok(test2.after.combinedDps > 0);
  assert.match(test2.warnings.join('; '), /Mace Strike becomes Bow Shot with this weapon/);
  const shieldAndSpear = buildXml({ level: 40, className: 'Huntress', classId: 8, items: { 'Weapon 1': worn('Old Spear', 'Hardwood Spear', []) } });
  const test3 = await pob.simulateItem(shieldAndSpear, { itemText: copied('Shields', 'Royal Tower Shield', ['+30 to maximum Life']) });
  assert.ok(test3.after.combinedDps > 0, test3.warnings.join('; '));
});

const sparkBuild = (...supports) => buildXml({ groups: [{ gems: [['Spark', 18], ...supports.map((name) => [name])] }] });
const whatIf = (xml, request) => pob.simulateWhatIf(xml, { selectedSkillGroups: ['Spark'], ...request });

test('RC16 a gem that also exists as the skill of an item is the gem in a what-if', { skip }, async () => {
  const level = await whatIf(sparkBuild(), { gemChanges: [{ action: 'setLevel', gemName: 'Spark', level: 20 }] });
  const swap = await whatIf(sparkBuild(), { gemChanges: [{ action: 'swap', gemName: 'Spark', replaceGemName: 'Spark', level: 20 }] });
  assert.ok(level.dpsDeltaPct > 5);
  assert.equal(swap.dpsDeltaPct, level.dpsDeltaPct, swap.warnings.join('; '));
  const byName = await whatIf(sparkBuild(), { gemChanges: [{ action: 'add', gemName: 'Unleash' }] });
  const asSupport = await whatIf(sparkBuild(), { addSupportName: 'Unleash' });
  assert.ok(asSupport.dpsDeltaPct > 5);
  assert.equal(byName.dpsDeltaPct, asSupport.dpsDeltaPct);
});

test('RC16 a change to one tier of a support does not touch another tier', { skip }, async () => {
  const xml = sparkBuild('Rapid Casting II');
  for (const change of [{ gemChanges: [{ action: 'remove', gemName: 'Rapid Casting I' }] }, { removeSupportName: 'Rapid Casting I' }]) {
    const wrongTier = await whatIf(xml, change);
    assert.equal(wrongTier.ok, false);
    assert.match(wrongTier.error, /Rapid Casting I \(not in Spark\)/);
  }
  const noTier = await whatIf(xml, { removeSupportName: 'Rapid Casting' });
  assert.ok(noTier.dpsDeltaPct < 0, noTier.error);
});

test('RC16 more supports than a skill can hold are named, also those that do nothing for it', { skip }, async () => {
  const add = (...names) => ({ gemChanges: names.map((gemName) => ({ action: 'add', gemName })) });
  const four = ['Controlled Destruction', 'Rapid Casting I', 'Elemental Penetration', 'Considered Casting'];
  const full = await whatIf(sparkBuild(...four), add('Unleash'));
  assert.equal(full.ok, true, full.error);
  assert.doesNotMatch(full.warnings.join('; '), /can hold only|too many gems/);
  const tooMany = await whatIf(sparkBuild(...four), add('Unleash', 'Rapid Attacks I'));
  assert.ok(tooMany.warnings.includes('Spark has 6 supports now, but a skill can hold only 5'), tooMany.warnings.join('; '));
  const working = await whatIf(sparkBuild(...four, 'Unleash'), { addSupportName: 'Lightning Attunement' });
  assert.equal(working.warnings.filter((text) => /can hold only|too many gems/.test(text)).length, 1, working.warnings.join('; '));
  // Counted after all changes.
  const swapped = await whatIf(sparkBuild(...four, 'Unleash'), { gemChanges: [{ action: 'add', gemName: 'Lightning Attunement' }, { action: 'remove', gemName: 'Unleash' }] });
  assert.doesNotMatch(swapped.warnings.join('; '), /can hold only|too many gems/);
});

test('RC16 a support the skill already has is not applied, and another tier takes its place', { skip }, async () => {
  const xml = sparkBuild('Controlled Destruction', 'Rapid Casting I');
  const again = [
    { addSupportName: 'Controlled Destruction' },
    { gemChanges: [{ action: 'add', gemName: 'Controlled Destruction', level: 20 }] },
    { gemChanges: [{ action: 'swap', gemName: 'Controlled Destruction', replaceGemName: 'Rapid Casting I' }] },
  ];
  for (const change of again) {
    const res = await whatIf(xml, change);
    assert.equal(res.ok, false, JSON.stringify(res.notes));
    assert.match(res.error, /gem Controlled Destruction \(Spark already has it\)/);
  }
  assert.match((await whatIf(sparkBuild('Rapid Casting II'), { addSupportName: 'Rapid Casting' })).error, /gem Rapid Casting II \(Spark already has it\)/);
  assert.match((await whatIf(xml, { addSupportName: 'Fireball' })).error, /gem Fireball \(it is not a support gem\)/);

  const swap = await whatIf(xml, { gemChanges: [{ action: 'swap', gemName: 'Rapid Casting II', replaceGemName: 'Rapid Casting I' }] });
  for (const change of [
    { addSupportName: 'Rapid Casting II' },
    { gemChanges: [{ action: 'add', gemName: 'Rapid Casting II' }, { action: 'remove', gemName: 'Rapid Casting I' }] },
  ]) {
    const res = await whatIf(xml, change);
    assert.deepEqual(res.notes, ['Swap Rapid Casting I -> Rapid Casting II (Spark)']);
    assert.equal(res.dpsDeltaPct, swap.dpsDeltaPct);
    assert.deepEqual(res.unapplied, []);
  }
  const other = await whatIf(xml, { gemChanges: [{ action: 'swap', gemName: 'Rapid Casting II', replaceGemName: 'Controlled Destruction' }] });
  assert.deepEqual(other.notes, ['Swap Controlled Destruction and Rapid Casting I -> Rapid Casting II (Spark)']);
});

const twoSkills = buildXml({ groups: [{ gems: [['Spark', 18]] }, { gems: [['Fireball', 15]] }] });

test('RC16 a gem change without a skill is for the skill the request names', { skip }, async () => {
  for (const change of [{ addSupportName: 'Controlled Destruction' }, { gemChanges: [{ action: 'add', gemName: 'Controlled Destruction' }] }]) {
    for (const target of [{ skillGroupName: 'Fireball' }, { skillGroupIndex: 2 }]) {
      const res = await pob.simulateWhatIf(twoSkills, { selectedSkillGroups: ['Spark', 'Fireball'], ...target, ...change });
      assert.deepEqual(res.notes, ['+Gem: Controlled Destruction (Fireball)']);
      assert.equal(res.perSkill[0].dpsDeltaPct, 0);
      assert.ok(res.perSkill[1].dpsDeltaPct > 5);
    }
  }
});

test('RC16 a change to a skill that is not calculated says so', { skip }, async () => {
  const change = (action) => ({ gemChanges: [{ action, gemName: 'Fireball', skillGroupName: 'Fireball', level: 20 }] });
  const other = await pob.simulateWhatIf(twoSkills, { selectedSkillGroups: ['Spark'], ...change('setLevel') });
  assert.equal(other.dpsDeltaPct, 0);
  assert.ok(other.warnings.includes('The damage of Fireball itself is not calculated here, only that of Spark'), other.warnings.join('; '));
  const added = await pob.simulateWhatIf(twoSkills, { selectedSkillGroups: ['Spark'], gemChanges: [{ action: 'add', gemName: 'Comet' }] });
  assert.match(added.warnings.join('; '), /The damage of Comet itself is not calculated here/);
  const measured = await pob.simulateWhatIf(twoSkills, { selectedSkillGroups: ['Spark', 'Fireball'], ...change('setLevel') });
  assert.ok(measured.perSkill[1].dpsDeltaPct > 0);
  assert.doesNotMatch(measured.warnings.join('; '), /not calculated here/);
});

test('RC16 a tested amulet with an anointment of its own is not said to lack one', { skip }, async () => {
  const xml = buildXml({ groups: [{ gems: [['Spark', 18]] }], items: { Amulet: worn('Old Amulet', 'Lunar Amulet', [], ['{enchant}Allocates Honed Blade']) } });
  const amulet = { slot: 'Amulet', itemText: copied('Amulets', 'Lunar Amulet', ['+60 to maximum Energy Shield']) };
  assert.match((await whatIf(xml, amulet)).warnings.join('; '), /has an anointment, this one does not/);
  const anointed = await whatIf(xml, { ...amulet, anointNotable: 'Electric Amplification' });
  assert.match(anointed.notes.join('; '), /Amulet anointment: Electric Amplification/);
  assert.doesNotMatch(anointed.warnings.join('; '), /this one does not/);
});

test('RC16 a build without a skill says that only defences are compared', { skip }, async () => {
  const xml = buildXml({ items: { 'Weapon 1': worn('Old Wand', 'Volatile Wand', []) } });
  const res = await pob.simulateItem(xml, { slot: 'Ring 1', itemText: copied('Rings', 'Gold Ring', ['+80 to maximum Life']) });
  assert.equal(res.lifeDelta, 80);
  assert.match(res.warnings.join('; '), /no skill Path of Building 2 can calculate/);
});

test('RC16 a weapon tested in the weapon set the skill does not use always says so', { skip }, async () => {
  const xml = buildXml({ groups: [{ gems: [['Spark', 18]] }], items: { 'Weapon 1': worn('Old Wand', 'Volatile Wand', []) } });
  const res = await pob.simulateItem(xml, { slot: 'Weapon 2 Swap', itemText: copied('Wands', 'Volatile Wand', ['90% increased Spell Damage']), selectedSkillGroups: ['Spark'] });
  assert.equal(res.dpsDeltaPct, 0);
  assert.match(res.warnings.join('; '), /does not fit Weapon 2 Swap/);
  assert.match(res.warnings.join('; '), /a weapon set the calculated skill does not use/);
});

test('RC16 a request may name its skill group the way a gem change does', { skip }, async () => {
  for (const target of [{ socketGroupIndex: 2 }, { skillGroup: 'Fireball' }, { socketGroupIndex: '2', skillGroupIndex: '' }]) {
    const { run } = planSimPass({ kind: 'whatif', addSupportName: 'Controlled Destruction', ...target });
    assert.ok(run[0].skillGroupIndex === 2 || run[0].skillGroupName === 'Fireball', JSON.stringify(run));
    const res = await pob.simulateWhatIf(twoSkills, { addSupportName: 'Controlled Destruction', ...target });
    assert.deepEqual(res.notes, ['+Gem: Controlled Destruction (Fireball)']);
    assert.deepEqual(res.perSkill.map((row) => row.skillName), ['Fireball']);
  }
});

test('RC16 Build Coach reads the critical multiplier in percent, as Path of Building shows it', { skip }, async () => {
  const res = await pob.queryPobData(buildXml({ groups: [{ gems: [['Spark', 18]] }] }), { queryType: 'stats' });
  assert.ok(res.stats.critChance > 0, `${res.stats.critChance}`);
  assert.equal(res.stats.critMulti, 200, 'RC15 told the AI "Crit=9%/2%"');
  assert.match(formatSimulationResultsForCoach([{ ...res, kind: 'query' }]), /Crit=[\d.]+%\/200%/);
});

test('RC16 a gear update says in which slot the item went, so that boots are not saved as a helmet', { skip }, async () => {
  const boots = copied('Boots', 'Straw Sandals', ['+30 to maximum Life']);
  const res = await pob.simulateWhatIf(buildXml({ groups: [{ gems: [['Spark', 18]] }] }), { slot: 'Helmet', itemText: boots, exportXml: true });
  assert.deepEqual([res.ok, res.appliedItemCount, res.slots], [true, 1, ['Boots']]);
  const nothingWorn = await pob.simulateWhatIf(buildXml({ groups: [{ gems: [['Spark', 18]] }] }), { addNodeNames: ['Raw Power'] });
  assert.equal(nothingWorn.slots?.[0], undefined);
});

test('RC16 a gear update with something that is no item is refused, not kept as a note', { skip }, async () => {
  const xml = buildXml({ groups: [{ gems: [['Spark', 18]] }] });
  const update = { slot: 'Ring 1', itemText: 'Item Class: Skill Gems\nRarity: Gem\nSpark\n--------\nLevel: 19', exportXml: true };
  const refused = await pob.simulateWhatIf(xml, update);
  assert.equal(refused.ok, false);
  assert.equal(refused.appliedItemCount, 0, 'the page keeps the gear only when it reads zero worn items');
  assert.match(refused.exportErr, /^Ring 1 \(.*could not read this item\)\.$/);
  // Nothing about items when none was sent.
  const noItem = await pob.simulateWhatIf(xml, { addNodeNames: ['No Such Passive'] });
  assert.equal(noItem.ok, false);
  assert.equal(noItem.appliedItemCount, undefined);
});

test('RC16 charms a tested belt has no slot for are named', { skip }, async () => {
  const charm = (base) => ['Rarity: MAGIC', base, 'Item Level: 80', 'Implicits: 0'].join('\n');
  const xml = buildXml({
    groups: [{ gems: [['Spark', 18]] }],
    items: { Belt: worn('Old Belt', 'Ornate Belt', ['Has 3 Charm Slots']), 'Charm 1': charm('Ruby Charm'), 'Charm 2': charm('Stone Charm'), 'Charm 3': charm('Topaz Charm') },
  });
  const belt = (slots) => ({ slot: 'Belt', itemText: copied('Belts', 'Ornate Belt', [`Has ${slots} Charm Slots`]) });
  const takenOff = (res) => res.warnings.filter((text) => / is taken off/.test(text));
  assert.deepEqual(takenOff(await pob.simulateItem(xml, belt(1))), ['Stone Charm is taken off: there is only 1 charm slot left', 'Topaz Charm is taken off: there is only 1 charm slot left']);
  assert.deepEqual(takenOff(await pob.simulateItem(xml, belt(3))), []);
  // The charm of the same test takes the slot that is left, so only the others go.
  const both = { items: [{ slot: 'Charm 1', itemText: 'Item Class: Charms\nRarity: Normal\nSapphire Charm\n--------\nItem Level: 80' }, belt(2)] };
  for (const res of [await pob.simulateBundle(xml, both), await pob.simulateWhatIf(xml, both)]) {
    assert.deepEqual(res.slots, ['Belt', 'Charm 1']);
    assert.deepEqual(takenOff(res), ['Topaz Charm is taken off: there are only 2 charm slots left']);
  }
});

test('RC16 a passive that takes the place of another one says which one goes', { skip }, async () => {
  const master = buildXml({ className: 'Duelist', classId: 3, ascendancy: 'Master at Arms', ascendancyId: 1, groups: [{ gems: [['Sunder', 18]] }] });
  const ranger = buildXml({ className: 'Ranger', classId: 2, ascendancy: 'Deadeye', ascendancyId: 1, groups: [{ gems: [['Lightning Arrow', 18]] }] });
  const take = async (xml, ...addNodeNames) => {
    const res = await pob.simulateWhatIf(xml, { addNodeNames, exportXml: true });
    assert.equal(res.ok, true, res.error);
    return res;
  };
  const malice = await take(master, 'Weapon Mastery: Malice');
  assert.deepEqual(malice.notes, ['+Node: Weapon Mastery: Malice (2 pts)']);
  assert.deepEqual((await take(malice.exportedXml, 'Weapon Mastery: Ruin')).notes, ['+Node: Weapon Mastery: Ruin (0 pts) instead of Weapon Mastery: Malice']);
  const karui = await take(master, 'Karui Artefacts');
  assert.deepEqual((await take(karui.exportedXml, 'Vaal Artefacts')).notes, ['+Node: Traditions of Combat: Vaal Artefacts (0 pts) instead of Karui Artefacts']);
  const far = await take(ranger, 'Far Shot');
  assert.deepEqual((await take(far.exportedXml, 'Point Blank')).notes, ['+Node: Projectile Proximity Specialisation: Point Blank (0 pts) instead of Far Shot']);
  // Part of the name still finds the notable once PoB2 has named it after its option.
  assert.match((await pob.simulateWhatIf(far.exportedXml, { addNodeNames: ['Projectile Proximity'] })).error, /you already have it/);
});

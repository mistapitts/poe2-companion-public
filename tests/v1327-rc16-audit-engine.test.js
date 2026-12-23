const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/isolated-env');
const { PatientPob2Engine } = require('./helpers/patient-engine');

const { findPobInstallDir } = require('../overlay/pob-engine');

const skip = findPobInstallDir() ? false : 'Path of Building 2 not installed on this runner';

// One engine for all tests that calculate. Starting it takes seconds.
const pob = new PatientPob2Engine();
test.after(() => pob.close());

const rare = (name, base, lines) => ['Rarity: RARE', name, base, 'Item Level: 80', 'Implicits: 0', ...lines].join('\n');

function buildXml({ items = {}, nodes = [] } = {}) {
  const rows = Object.values(items).map((text, i) => `<Item id="${i + 1}">\n${text}\n</Item>`).join('\n');
  const slots = Object.keys(items).map((slot, i) => `<Slot name="${slot}" itemId="${i + 1}"/>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
<Build level="90" targetVersion="0_1" className="Sorceress" ascendClassName="None" mainSocketGroup="1" characterLevelAutoMode="false"></Build>
<Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" label="" mainActiveSkill="1"><Gem nameSpec="Spark" level="18" quality="0" enabled="true" count="1" enableGlobal1="true" enableGlobal2="true"/></Skill></SkillSet></Skills>
<Tree activeSpec="1"><Spec title="Main" treeVersion="1_0" classId="7" ascendClassId="0" nodes="${nodes.join(',')}"></Spec></Tree>
<Items activeItemSet="1">${rows}<ItemSet id="1">${slots}</ItemSet></Items>
<Config activeConfigSet="1"><ConfigSet id="1" title="Default"></ConfigSet></Config>
</PathOfBuilding2>`;
}

test('RC16 with the slider at one end, a ring still never costs more than it has to on the other side', { skip }, async () => {
  const xmlWith = (first, second) => buildXml({ items: { 'Ring 1': rare('First Ring', 'Gold Ring', first), 'Ring 2': rare('Second Ring', 'Gold Ring', second) } });
  const life = xmlWith(['+120 to maximum Life'], ['+10 to maximum Life']);
  const damage = xmlWith(['40% increased Spell Damage'], ['5% increased Spell Damage']);
  for (const focusTick of [1, 4, 7]) {
    const lifeRing = await pob.simulateItem(life, { slot: 'Ring', itemText: rare('New Ring', 'Gold Ring', ['+90 to maximum Life']), focusTick });
    assert.deepEqual([lifeRing.slot, lifeRing.lifeDelta > 0, lifeRing.dpsDeltaPct], ['Ring 2', true, 0], `focus ${focusTick}`);
    const damageRing = await pob.simulateItem(damage, { slot: 'Ring', itemText: rare('New Ring', 'Gold Ring', ['30% increased Spell Damage']), focusTick });
    assert.deepEqual([damageRing.slot, damageRing.dpsDeltaPct > 0, damageRing.ehpDeltaPct], ['Ring 2', true, 0], `focus ${focusTick}`);
  }
});

test('RC16 a passive the player does not have is not mixed up with a longer name they do have', { skip }, async () => {
  const change = (xml, request) => pob.simulateWhatIf(xml, { ...request, exportXml: true });
  const { exportedXml, notes } = await change(buildXml(), { addNodeNames: ['Critical Overload'] });
  assert.match(notes[0], /^\+Node: Critical Overload \(\d+ pts\)$/);
  const missing = await change(exportedXml, { removeNodeNames: ['Overload'] });
  assert.deepEqual([missing.ok, missing.error], [false, 'None of these changes could be calculated: passive Overload (not allocated on your tree).']);
  // A part of a name that no passive has is still enough.
  assert.deepEqual((await change(exportedXml, { removeNodeNames: ['Critical Over'] })).notes, ['-Node: Critical Overload (1 pt)']);

  // The other way round: Overload is there, and asking for it again does not spend points on Critical Overload.
  const both = await change(buildXml(), { addNodeNames: ['Overload'] });
  assert.match((await change(both.exportedXml, { addNodeNames: ['Overload'] })).error || '', /passive Overload \(you already have it\)/);
  assert.match((await change(both.exportedXml, { anointNotable: 'Smash' })).error || '', /anointment Smash \(no such anointment\)/);
});

test('RC16 with several passives of the same name, the one that costs least is removed, and each only once', { skip }, async () => {
  const { exportedXml: xml } = await pob.simulateWhatIf(buildXml(), { addNodeNames: ['Raw Power', 'Spell Haste', 'Echoing Frost'], exportXml: true });
  const countNodes = (text) => text.match(/<Spec[^>]* nodes="([^"]*)"/)[1].split(',').length;
  const res = await pob.simulateWhatIf(xml, { removeNodeNames: ['Cast Speed', 'Cast Speed'], exportXml: true });
  assert.equal(res.ok, true, res.error);
  const points = res.notes.map((note) => Number(note.match(/^-Node: Cast Speed \((\d+) pts?\)$/)[1]));
  assert.equal(points.length, 2, res.notes.join());
  assert.equal(points[0] + points[1], countNodes(xml) - countNodes(res.exportedXml));
});

test('RC16 a level-up in maps of a chosen tier keeps the Lab, because nothing in Path of Building changes', async (t) => {
  const { levelUp, openHero } = require('./helpers/renderer-page');
  const lab = { ok: true, socketGroupIndex: 1, supportGems: { mainSkill: 'Spark', socketGroupIndex: 1, availableNow: [] }, nextPassives: [], respecWins: [], ascendancyOrder: [], anointments: [], statWeights: [], jewelPriority: [] };
  const page = await openHero(t, {
    subTab: 'lab',
    config: { pobLabAutoMode: 'always' },
    answers: { 'pob:engine-load': { ok: true }, 'pob:engine-lab-report': lab, 'GET /api/build/emotion-prices': { ok: true, emotions: {} } },
  });
  const labsAfterLevelUp = async (tier, level) => {
    page.el('build-waystone-select').value = tier;
    page.el('build-waystone-select').dispatch('change');
    await page.idle();
    await page.click('build-lab-refresh-btn');
    const before = page.sent('pob:engine-lab-report').length;
    await page.app.gameLogs(levelUp('Hero', level));
    await page.idle();
    return page.sent('pob:engine-lab-report').length - before;
  };
  assert.equal(await labsAfterLevelUp('t11-15', 81), 0, 'its bosses are level 78 for everybody');
  assert.equal(await labsAfterLevelUp('t16+', 82), 0);
  assert.equal(await labsAfterLevelUp('auto', 83), 1, 'without a chosen tier the enemies grow with the player');
});

test('RC16 the Lab does not call a support available now when Path of Building does not know from which level it is', { skip }, async (t) => {
  const lab = await pob.runLabReport(buildXml(), { includeAnoints: false, liveCharLevel: 12 });
  const high = lab.supportGems.availableNow.find((row) => row.tier >= 3);
  assert.equal(high.levelRequirement, 0, 'if PoB2 knows the level one day, it can decide');
  const { openHero } = require('./helpers/renderer-page');
  const page = await openHero(t, { subTab: 'lab', answers: { 'pob:engine-load': { ok: true }, 'pob:engine-lab-report': lab, 'GET /api/build/emotion-prices': { ok: true, emotions: {} } } });
  await page.click('build-lab-refresh-btn');
  const text = page.text('build-lab-content');
  assert.ok(text.includes(high.name), high.name);
  assert.match(text, /Normal Supports/);
  assert.doesNotMatch(text, /Available Now/i);
});

test("RC16 the player's own agent gets numbers for the focus, area and goal chosen in the Build tab", async (t) => {
  const { startMainApp } = require('./helpers/main-app');
  const app = await startMainApp(t, {
    config: { autoCharacter: { name: 'Hero' } },
    files: { 'builds/Hero.json': { characterName: 'Hero', level: 80, saveRev: 1, parserVersion: 2, pobQuestBuffs: [], rawXml: buildXml(), equipped: {}, skills: [] } },
  });
  let asked = null;
  app.pob.answer = async (payload) => { asked = payload; return { ok: true }; };
  const settingsFor = async (route, body) => {
    const res = await fetch(`http://127.0.0.1:${app.hubServer.address().port}/api/agent/pob/${route}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.equal((await res.json()).ok, true);
    return [asked.focusTick, asked.waystoneTier, asked.farmingGoal];
  };
  const itemText = rare('New Ring', 'Gold Ring', ['+90 to maximum Life']);
  const requests = [['simulate-item', { itemText }], ['simulate-bundle', { items: [{ itemText }] }], ['whatif', { itemText }]];
  for (const [route, body] of requests) assert.deepEqual(await settingsFor(route, body), [undefined, 'auto', 'balanced'], route);
  app.pobBridge.saveCharacterMemory('Hero', { playstyle: { sliderMode: 'manual', focusTick: 7, waystoneTier: 't1-5', farmingGoal: 'mapping' } });
  for (const [route, body] of requests) {
    assert.deepEqual(await settingsFor(route, body), [7, 't1-5', 'mapping'], route);
    assert.deepEqual(await settingsFor(route, { ...body, focusTick: 1, waystoneTier: 't16+', farmingGoal: 'bossing' }), [1, 't16+', 'bossing'], route);
  }
  app.pobBridge.saveCharacterMemory('Hero', { playstyle: { sliderMode: 'auto', focusTick: 7 } });
  assert.equal((await settingsFor('simulate-item', { itemText }))[0], undefined, '"Auto" is balanced, whatever the slider was set to before');
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
require('./helpers/isolated-env');
const { PatientPob2Engine } = require('./helpers/patient-engine');

const { findPobInstallDir } = require('../overlay/pob-engine');
const { writeOrMergeBuildFile } = require('../overlay/build-planner-export');

const skip = findPobInstallDir() ? false : 'Path of Building 2 not installed on this runner';

// One engine for all tests: starting it takes seconds.
const pob = new PatientPob2Engine();
test.after(() => pob.close());

const amulet = (anoint) => ['Rarity: RARE', 'Test Pendant', 'Lunar Amulet', 'Item Level: 80', 'Implicits: 1', `{enchant}Allocates ${anoint}`, '+40 to maximum Life'].join('\n');

/** A PoB2 build of a level 90 Sorceress. groups: [['Spark', 'Rapid Casting I']], items: { Amulet: text }. */
function buildXml({ groups = [['Spark']], items = {}, nodes = [], ascendancyId = 0 } = {}) {
  const entries = Object.entries(items);
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
<Build level="90" targetVersion="0_1" className="Sorceress" ascendClassName="None" mainSocketGroup="1" characterLevelAutoMode="false"></Build>
<Skills activeSkillSet="1"><SkillSet id="1">${groups.map((gems) => `<Skill enabled="true" label="" mainActiveSkill="1">${gems.map((name, i) => `<Gem nameSpec="${name}" level="${i ? 1 : 18}" quality="0" enabled="true" count="1" enableGlobal1="true" enableGlobal2="true"/>`).join('')}</Skill>`).join('')}</SkillSet></Skills>
<Tree activeSpec="1"><Spec title="Main" treeVersion="1_0" classId="7" ascendClassId="${ascendancyId}" nodes="${nodes.join(',')}"></Spec></Tree>
<Items activeItemSet="1">${entries.map(([, text], i) => `<Item id="${i + 1}">\n${text}\n</Item>`).join('\n')}<ItemSet id="1">${entries.map(([slot], i) => `<Slot name="${slot}" itemId="${i + 1}"/>`).join('')}</ItemSet></Items>
<Config activeConfigSet="1"><ConfigSet id="1" title="Default"></ConfigSet></Config>
</PathOfBuilding2>`;
}

test('RC16 Lab: an anointment that is worse than the worn one is not advice', { skip }, async () => {
  const lab = (anoint) => pob.runLabReport(buildXml({ items: { Amulet: amulet(anoint) } }), { focusTick: 1 });
  const isAlreadyBest = (report) => report.mechanicProfile.diagnostics.find((d) => d.code === 'ANOINT_ALREADY_BEST');

  const weak = await lab('Beef');
  assert.equal(weak.ok, true, weak.error);
  const [best] = weak.anointments;
  assert.equal(best.replaces, 'Beef');
  assert.ok(best.dpsDeltaPct > 5);
  assert.equal(isAlreadyBest(weak), undefined);

  // Once it is worn, everything else is a loss.
  const strong = await lab(best.name);
  assert.deepEqual(strong.anointments.map((row) => `${row.name} ${row.dpsDeltaPct}%`), []);
  assert.equal(isAlreadyBest(strong)?.title, `Keep Your Anointment ${best.name}`);
});

test('RC16 Lab: an amulet that cannot be anointed is named also when the page shows its saved anointments', { skip }, async () => {
  const lab = (text, includeAnoints) => pob.runLabReport(buildXml({ items: { Amulet: text } }), { focusTick: 1, includeAnoints });
  const codes = (report) => report.mechanicProfile.diagnostics.map((d) => d.code).filter((code) => code.startsWith('ANOINT_'));
  const corrupted = `${amulet('Beef')}\nCorrupted`;

  const first = await lab(corrupted, true);
  assert.equal(first.ok, true, first.error);
  assert.ok(first.anointments.length > 0);
  assert.deepEqual(codes(first), ['ANOINT_NOT_POSSIBLE']);

  // The page keeps that list and does not ask for it again.
  const again = await lab(corrupted, false);
  assert.deepEqual(again.anointments, []);
  assert.deepEqual(codes(again), ['ANOINT_NOT_POSSIBLE']);

  // Nothing was compared here, so nothing may be called the best.
  assert.deepEqual(codes(await lab(amulet('Beef'), false)), []);
});

/** Adds a passive to an existing A.build with this content. */
function mergeInto(t, content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-engine-lab-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'A.build');
  fs.writeFileSync(file, content);
  const merge = () => writeOrMergeBuildFile({ mode: 'merge', targetFileName: 'A.build', customDir: dir, addedEntries: { passives: [{ id: 'new1', name: 'New One' }] } });
  return { dir, file, merge };
}

test('RC16 export: a file that is no .build file is left alone', (t) => {
  for (const content of ['[1,2]', 'null', '"text"', '{"passives":{"a":1}}', '{"skills":[{"id":"s","support_skills":{"a":1}}]}']) {
    const { file, merge } = mergeInto(t, content);
    const res = merge();
    assert.equal(res.ok, false, content);
    assert.match(res.error, /left as it is/);
    assert.equal(fs.readFileSync(file, 'utf8'), content);
  }
  const { file, merge } = mergeInto(t, '{"name":"Hero","passives":["old1"],"skills":null}');
  assert.equal(merge().ok, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).passives.map((p) => p.id || p), ['old1', 'new1']);
});

test('RC16 export: a locked .build file gives a plain message and leaves no temporary file', (t) => {
  const content = '{"name":"Hero"}';
  const { dir, file, merge } = mergeInto(t, content);
  const rename = t.mock.method(fs, 'renameSync', () => { throw new Error("EPERM: operation not permitted, rename 'x' -> 'y'"); });
  assert.throws(merge, (err) => /^A\.build could not be saved\. Close other programs/.test(err.message));
  assert.equal(rename.mock.callCount(), 1);
  assert.equal(fs.readFileSync(file, 'utf8'), content);
  assert.deepEqual(fs.readdirSync(dir).filter((name) => name.endsWith('.tmp')), []);
});

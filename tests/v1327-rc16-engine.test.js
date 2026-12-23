const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const vm = require('node:vm');
require('./helpers/isolated-env');
const { PatientPob2Engine } = require('./helpers/patient-engine');

const { findPobInstallDir } = require('../overlay/pob-engine');

const ENGINE_PATH = path.join(__dirname, '..', 'overlay', 'pob-engine.js');
const WORKER_DIR = path.join(__dirname, '..', 'overlay', 'pob-headless');
const skip = findPobInstallDir() ? false : 'Path of Building 2 not installed on this runner';

// One engine for all tests that calculate. Starting it takes seconds.
const pob = new PatientPob2Engine();
test.after(() => pob.close());

const rare = (name, base, mods, extra = []) => ['Rarity: RARE', name, base, 'Item Level: 80', ...extra, 'Implicits: 0', ...mods].join('\n');

/** A PoB2 build. groups: [{ gems: ['Spark', ['Rapid Casting I', 1]], enabled }], items: { 'Weapon 1': text }. */
function buildXml({ level = 90, className = 'Sorceress', classId = 7, ascendancy = 'None', ascendancyId = 0, main = 1, groups = [{ gems: [['Spark', 18]] }], items = {}, jewels = {}, nodes = [], config = '' } = {}) {
  const itemRows = [];
  const add = (text) => itemRows.push(`<Item id="${itemRows.length + 1}">\n${text}\n</Item>`);
  const slots = Object.entries(items).map(([slot, text]) => `<Slot name="${slot}" itemId="${add(text)}"${/Charm|Flask/.test(slot) ? ' active="true"' : ''}/>`).join('');
  const sockets = Object.entries(jewels).map(([node, text]) => `<Socket nodeId="${node}" itemId="${add(text)}"/>`).join('');
  const skills = groups.map((g) => `<Skill enabled="${g.enabled !== false}" label="${g.label || ''}" mainActiveSkill="1"${g.attributes || ''}>${g.gems.map((gem) => {
    const [name, gemLevel = 1, gemEnabled = true] = [gem].flat();
    return `<Gem nameSpec="${name}" level="${gemLevel}" quality="0" enabled="${gemEnabled}" count="1" enableGlobal1="true" enableGlobal2="true"/>`;
  }).join('')}</Skill>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
<Build level="${level}" targetVersion="0_1" className="${className}" ascendClassName="${ascendancy}" mainSocketGroup="${main}" characterLevelAutoMode="false"></Build>
<Skills activeSkillSet="1"><SkillSet id="1">${skills}</SkillSet></Skills>
<Tree activeSpec="1"><Spec title="Main" treeVersion="1_0" classId="${classId}" ascendClassId="${ascendancyId}" nodes="${nodes.join(',')}">${sockets ? `<Sockets>${sockets}</Sockets>` : ''}</Spec></Tree>
<Items activeItemSet="1">${itemRows.join('\n')}<ItemSet id="1">${slots}</ItemSet></Items>
<Config activeConfigSet="1"><ConfigSet id="1" title="Default">${config}</ConfigSet></Config>
</PathOfBuilding2>`;
}

test('RC16 engine: starts from folders whose names have letters outside ASCII or the Windows code page', { skip }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-engine-paths-'));
  const saved = { TEMP: process.env.TEMP, TMP: process.env.TMP };
  const links = [];
  t.after(() => {
    Object.assign(process.env, saved);
    // Remove the links themselves first, so that deleting the rest can never reach the real PoB2 folder.
    for (const link of links) fs.rmdirSync(link);
    fs.rmSync(root, { recursive: true, force: true });
  });
  for (const user of ['J\u00fcrgen', '\u0414\u043c\u0438\u0442\u0440\u0438\u0439']) {
    const app = path.join(root, user, 'pob-headless');
    const temp = path.join(root, user, 'Temp');
    const pobLink = path.join(root, user, 'Path of Building 2');
    fs.mkdirSync(app, { recursive: true });
    fs.mkdirSync(temp);
    for (const file of fs.readdirSync(WORKER_DIR)) fs.writeFileSync(path.join(app, file), fs.readFileSync(path.join(WORKER_DIR, file)));
    fs.symlinkSync(findPobInstallDir(), pobLink, 'junction');
    links.push(pobLink);
    Object.assign(process.env, { TEMP: temp, TMP: temp });
    const engine = new PatientPob2Engine();
    try {
      await engine.setCustomDir(pobLink);
      const found = engine.getAvailability();
      assert.equal(found.pobDir, pobLink);
      engine.getAvailability = () => ({ ...found, headlessDir: app });
      const loaded = await engine.loadBuildXml(buildXml(), 'Mage');
      assert.equal(loaded.ok, true, `${user}: ${loaded.error}`);
      assert.ok(loaded.bossing.combinedDps > 0);
    } finally {
      await engine.close();
    }
    assert.deepEqual(fs.readdirSync(temp), [], 'the private PoB2 profile is removed again');
  }
});

/** The real engine module with a fake worker process. `onCommand(child, request)` answers requests; long timers run at once. */
function engineWithFakeWorker(t, { onStart, onCommand }) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-engine-fake-'));
  const workers = [];
  const spawn = () => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {};
    child.say = (message) => child.stdout.write(`POB_JSON:${JSON.stringify(message)}\n`);
    child.stdin.on('data', (chunk) => {
      for (const line of String(chunk).split('\n').filter(Boolean)) {
        const request = JSON.parse(line);
        if (request.cmd === 'QUIT') setImmediate(() => { child.emit('exit'); child.emit('close'); });
        else onCommand(child, request, workers.length);
      }
    });
    workers.push(child);
    queueMicrotask(() => onStart(child, workers.length));
    return child;
  };
  const load = require('node:module').createRequire(ENGINE_PATH);
  const mod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(ENGINE_PATH, 'utf8'), {
    require: (id) => (id === 'child_process' ? { spawn, execFile() {} } : id === 'os' ? { tmpdir: () => directory } : load(id)),
    module: mod, __dirname: path.dirname(ENGINE_PATH), process, Buffer, clearTimeout,
    setTimeout: (fn, ms) => setTimeout(fn, ms >= 20000 && ms < 100000 ? 40 : ms),
  });
  const engine = new mod.exports.Pob2HeadlessEngine();
  engine.getAvailability = () => ({ available: true, pobDir: directory, headlessDir: directory });
  t.after(async () => {
    await engine.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return { engine, workers };
}

test('RC16 engine: a start that takes too long or fails is reported as that, never as a cancelled calculation', async (t) => {
  await t.test('too slow', async (t2) => {
    const { engine, workers } = engineWithFakeWorker(t2, {
      onStart: (child, nth) => { if (nth === 2) child.say({ event: 'ready' }); }, // the first start never gets ready
      onCommand: (child, request) => child.say({ id: request.id, ok: true }),
    });
    const [first, queued] = await Promise.all([engine.loadBuildXml(buildXml()), engine.runLabReport(buildXml())]);
    for (const res of [first, queued]) {
      assert.equal(res.ok, false);
      assert.equal(res.cancelled, undefined);
      assert.match(res.error, /took too long to start/);
    }
    assert.equal(workers.length, 1, 'a waiting request does not sit through the same failure again');
    assert.equal((await engine.loadBuildXml(buildXml())).ok, true, 'the next request starts a new worker');
  });
  await t.test('start error', async (t2) => {
    const { engine } = engineWithFakeWorker(t2, { onStart: (child) => child.say({ event: 'boot_error', error: 'Complete the official PoB2 installation first.' }), onCommand() {} });
    const res = await engine.loadBuildXml(buildXml());
    assert.deepEqual({ ...res }, { ok: false, error: 'Complete the official PoB2 installation first.' });
  });
});

test('RC16 engine: a calculation that hangs fails alone; the next request gets a new worker', async (t) => {
  const { engine, workers } = engineWithFakeWorker(t, {
    onStart: (child) => child.say({ event: 'ready' }),
    onCommand: (child, request, nth) => { if (nth === 2) child.say({ id: request.id, ok: true }); }, // the first worker never answers
  });
  const [hung, next] = await Promise.all([engine.runLabReport(buildXml()), engine.loadBuildXml(buildXml())]);
  assert.equal(hung.ok, false);
  assert.equal(hung.cancelled, undefined, 'the advisor would drop the whole Coach turn');
  assert.match(hung.error, /took too long/);
  assert.equal(next.ok, true, next.error);
  assert.equal(workers.length, 2);
});

test('RC16 engine: a real cancel still ends the running and the waiting request', async (t) => {
  const { engine, workers } = engineWithFakeWorker(t, { onStart: (child) => child.say({ event: 'ready' }), onCommand() {} });
  const running = engine.runLabReport(buildXml());
  const waiting = engine.loadBuildXml(buildXml());
  await new Promise((resolve) => setTimeout(resolve, 10));
  await engine.cancelActiveAndWait();
  assert.equal((await running).cancelled, true);
  assert.equal((await waiting).cancelled, true);
  assert.equal(workers.length, 1);
});

/** The boss numbers of a build, read from scratch. */
async function statsOf(xml, options = {}) {
  const res = await pob.queryPobData(xml, { queryType: 'stats', query: '', ...options });
  assert.equal(res.ok, true, res.error);
  return res.stats;
}
const pct = (before, after) => ((after - before) / before) * 100;
// PoB2 numbers come rounded to one decimal.
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) <= Math.max(0.11, Math.abs(expected) * 0.003), `${message}: ${actual} instead of ${expected}`);

const amulet = (anoint, extra = '') => rare('Test Amulet', 'Lunar Amulet', ['+40 to maximum Energy Shield', '+30 to Intelligence']).replace('Implicits: 0', `Implicits: ${anoint ? 1 : 0}${anoint ? `\n{enchant}Allocates ${anoint}` : ''}`) + extra;
const wand = rare('Test Wand', 'Volatile Wand', ['80% increased Spell Damage', '15% increased Cast Speed', '+3 to Level of all Lightning Spell Skills']);
const spark = (supports = [], extra = {}) => ({ gems: [['Spark', 18], ...supports], ...extra });

test('RC16 engine: an anointment takes the place of the worn one, in the Lab and in a what-if', { skip }, async () => {
  const build = (anoint, extra) => buildXml({ groups: [spark(['Rapid Casting I'])], items: { 'Weapon 1': wand, Amulet: amulet(anoint, extra) } });
  // This one does nothing for a spell, so every other one that helps is better.
  const worn = build('Greatsword');
  const before = await statsOf(worn);
  const lab = await pob.runLabReport(worn, {});
  assert.equal(lab.ok, true, lab.error);
  assert.ok(lab.anointments.length > 5);
  for (const row of lab.anointments) assert.deepEqual([row.replaces, row.forSkill], ['Greatsword', 'Spark'], row.name);
  for (const row of [lab.anointments[0], lab.anointments[4], lab.anointments.at(-1)]) {
    const after = await statsOf(build(row.name));
    near(row.dpsDeltaPct, pct(before.combinedDps, after.combinedDps), `${row.name} DPS`);
    near(row.ehpDeltaPct, pct(before.totalEhp, after.totalEhp), `${row.name} EHP`);
  }

  const whatIf = await pob.simulateWhatIf(worn, { anointNotable: 'Electric Amplification' });
  near(whatIf.dpsDeltaPct, pct(before.combinedDps, (await statsOf(build('Electric Amplification'))).combinedDps), 'what-if');
  assert.deepEqual(whatIf.notes, ['Amulet anointment: Greatsword -> Electric Amplification']);

  // Older versions wrote the anointment into the share code as a crafted modifier.
  const oldCode = build('', '\n{crafted}Allocates Greatsword');
  assert.deepEqual((await pob.runLabReport(oldCode, {})).anointments, lab.anointments);
  const swapped = await pob.simulateWhatIf(oldCode, { anointNotable: 'Electric Amplification' });
  assert.deepEqual([swapped.dpsDeltaPct, swapped.notes], [whatIf.dpsDeltaPct, whatIf.notes]);

  const corrupted = build('Greatsword', '\nCorrupted');
  const refused = await pob.simulateWhatIf(corrupted, { anointNotable: 'Electric Amplification' });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /can no longer be anointed/);
  const deadEnd = await pob.runLabReport(corrupted, {});
  const problemOf = (report) => report.mechanicProfile.diagnostics.find((d) => d.code === 'ANOINT_NOT_POSSIBLE') || {};
  assert.match(problemOf(deadEnd).detail || '', /You need another amulet/);
  assert.equal(problemOf(await pob.runLabReport(buildXml({ items: { 'Weapon 1': wand } }), {})).title, 'No Amulet to Anoint');
});

test('RC16 engine: with five supports a gem counts as a swap, and a sixth support is reported', { skip }, async () => {
  const supports = ['Rapid Casting I', 'Arcane Surge', 'Elemental Focus', 'Pierce I', 'Extraction'];
  const build = (list) => buildXml({ groups: [spark(list)], items: { 'Weapon 1': wand } });
  const full = build(supports);
  const before = (await statsOf(full)).combinedDps;
  const swap = async (name, replaced) => pct(before, (await statsOf(build(supports.map((s) => (s === replaced ? name : s))))).combinedDps);
  const { supportGems } = await pob.runLabReport(full, { includeAnoints: false });
  assert.deepEqual(supportGems.currentSupports, supports);
  for (const row of [...supportGems.availableNow, ...supportGems.lineageSupports, ...supportGems.utilityOptions]) {
    assert.ok(supports.includes(row.replaces), `${row.name} replaces ${row.replaces}`);
    assert.deepEqual([row.socketGroupIndex, row.skillName, row.levelRequirement], [1, 'Spark', 0], row.name);
  }
  const controlled = supportGems.availableNow.find((row) => row.name === 'Controlled Destruction');
  for (const row of [supportGems.availableNow[0], controlled]) {
    const swaps = [];
    for (const worn of supports) swaps.push(await swap(row.name, worn));
    near(row.dpsDeltaPct, Math.max(...swaps), row.name);
    near(swaps[supports.indexOf(row.replaces)], Math.max(...swaps), `${row.name} instead of ${row.replaces}`);
  }
  const nextTier = supportGems.availableNow.find((row) => row.name === 'Rapid Casting II');
  assert.equal(nextTier?.replaces ?? 'Rapid Casting I', 'Rapid Casting I', 'a skill takes only one tier of a gem');

  const sixth = await pob.simulateWhatIf(full, { addSupportName: 'Controlled Destruction' });
  assert.ok(sixth.warnings.some((w) => /too many gems in your Spark|Spark has 6 supports/.test(w)), JSON.stringify(sixth.warnings));

  const free = await pob.runLabReport(build(supports.slice(0, 2)), { includeAnoints: false });
  const added = free.supportGems.availableNow.find((row) => row.name === 'Controlled Destruction');
  assert.equal(added.replaces, undefined, 'nothing has to go while a socket is free');
  near(added.dpsDeltaPct, pct((await statsOf(build(supports.slice(0, 2)))).combinedDps, (await statsOf(build([...supports.slice(0, 2), 'Controlled Destruction']))).combinedDps), 'free socket');
});

test('RC16 engine: a calculation request is taken whole or given back with the reason', async (t) => {
  const { planSimPass } = require('../hub/coach-sim-schema');
  const whatIf = (change, label = 'Check') => ({ kind: 'whatif', label, ...change });
  await t.test('one request without a list', () => {
    const plan = planSimPass(whatIf({ gemChanges: { action: 'swap', gemName: 'Extraction', replaceGemName: 'Pierce I' }, addNodeNames: 'Raw Power' }));
    assert.deepEqual([plan.run.length, plan.notRun, plan.dropped], [1, [], []]);
    assert.deepEqual([plan.run[0].gemChanges.length, plan.run[0].addNodeNames], [1, ['Raw Power']]);
  });
  await t.test('a skill group that cannot be meant', () => {
    for (const skillGroupIndex of ['second', 0, -1, 1.5]) {
      const plan = planSimPass([whatIf({ gemChanges: [{ action: 'add', gemName: 'Extraction', skillGroupIndex }] })]);
      assert.deepEqual(plan.run, [], `${skillGroupIndex} would end up on the first skill`);
      assert.equal(plan.dropped[0].label, 'Check');
      assert.match(plan.dropped[0].reason, /skill groups have whole numbers from 1 up/);
    }
    assert.equal(planSimPass([whatIf({ gemChanges: [{ action: 'add', gemName: 'Extraction', skillGroupIndex: 14 }] })]).run.length, 1, 'the build decides how many groups there are');
  });
  await t.test('more requests than one pass runs', () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ kind: 'query', queryType: 'stats', label: `Check ${i + 1}` }));
    const plan = planSimPass([...many, { kind: 'item', label: 'No item' }]);
    assert.equal(plan.run.length, 6);
    assert.deepEqual(plan.notRun.map((entry) => entry.label), ['Check 7', 'Check 8']);
    assert.deepEqual(plan.dropped, [{ label: 'No item', reason: 'Not calculated: the request was incomplete.' }]);
  });
  await t.test('an item test that asks for more than the item', () => {
    const plan = planSimPass([{ kind: 'item', label: 'Ring', itemText: 'ring', addNodeNames: ['Raw Power'] }, { kind: 'bundle', label: 'Set', items: { itemText: 'ring' }, configOverrides: { enemyIsBoss: 'Pinnacle' } }]);
    assert.deepEqual(plan.run.map((sr) => sr.kind), ['whatif', 'whatif'], 'only a what-if calculates all of it');
  });
});

test('RC16 engine: what is asked for but not calculated is always named', { skip }, async (t) => {
  const xml = buildXml({
    groups: [...['Spark', 'Arc', 'Comet', 'Fireball', 'Orb of Storms'].map((name) => ({ gems: [[name, 10]] })), { gems: [['Ice Nova', 10]], enabled: false }],
    items: { 'Weapon 1': wand },
  });
  const selectedSkillGroups = [1, 2, 3, 4, 5, 6, 7];
  const leftOut = ['Orb of Storms, because at most 4 skills are calculated at once', 'Ice Nova is switched off in this build', 'Skill group 7 is not in this build'];
  const ring = rare('Test Ring', 'Gold Ring', ['+50 to maximum Life']);
  await t.test('skills', async () => {
    const results = {
      item: await pob.simulateItem(xml, { slot: 'Ring 1', itemText: ring, selectedSkillGroups }),
      bundle: await pob.simulateBundle(xml, { items: [{ slot: 'Ring 1', itemText: ring }], selectedSkillGroups }),
      whatIf: await pob.simulateWhatIf(xml, { configOverrides: { conditionEnemyShocked: true }, selectedSkillGroups }),
      load: await pob.loadBuildXml(xml, 'Mage', { selectedSkillGroups }),
    };
    for (const [kind, res] of Object.entries(results)) {
      assert.equal(res.ok, true, `${kind}: ${res.error}`);
      assert.deepEqual(res.unapplied, leftOut, kind);
      assert.equal(res.warnings[0], `Not included in these numbers: ${leftOut.join('; ')}`, kind);
    }
    assert.deepEqual(results.item.perSkill.map((p) => p.skillName), ['Spark', 'Arc', 'Comet', 'Fireball']);
    const none = await pob.simulateItem(xml, { slot: 'Ring 1', itemText: ring, selectedSkillGroups: ['Ice Nova'] });
    assert.deepEqual([none.ok, none.error], [false, 'Ice Nova is switched off in this build.']);
  });
  await t.test('an item that the next one pushes out', async () => {
    const items = [{ itemText: rare('Test Shield', 'Blazon Crest Shield', ['+60 to maximum Life']) }, { itemText: rare('Test Crossbow', 'Dyad Crossbow', ['100% increased Physical Damage']) }];
    const res = await pob.simulateWhatIf(xml, { items });
    assert.deepEqual([res.appliedItemCount, res.failedItemCount], [1, 1]);
    assert.match(res.warnings[0], /^Not included in these numbers: .*Test Shield.* cannot be worn together with .*Test Crossbow/);
  });
  await t.test('items without a slot name', async () => {
    const res = await pob.simulateBundle(xml, { items: [{ slot: '', itemText: ring }, { itemText: rare('Test Helmet', 'Solid Mask', ['+70 to maximum Life']) }] });
    assert.equal(res.ok, true, res.error);
    assert.deepEqual([res.slots, res.skippedItems.length], [['Ring 1', 'Helmet'], 0]);
    assert.ok(res.lifeDelta >= 120, `both items count: ${res.lifeDelta}`);
  });
  await t.test('a gem change for a skill group the build does not have', async () => {
    const res = await pob.simulateWhatIf(xml, { gemChanges: [{ action: 'add', gemName: 'Extraction', skillGroupIndex: 9 }], addNodeNames: ['No Such Passive'] });
    assert.equal(res.ok, false);
    assert.match(res.error, /^None of these changes could be calculated: gem Extraction \(no skill group 9 in this build\); passive No Such Passive \(not found\)\.$/);
  });
});

test('RC16 engine: a chosen area decides the level of its boss', { skip }, async () => {
  const xml = buildXml({ level: 80, items: { 'Weapon 1': wand, 'Body Armour': rare('Test Vest', "Runeforged Scout's Vest", ['+80 to maximum Life', '90% increased Evasion Rating']) } });
  const levels = { 't1-5': 68, 't6-10': 73, 't11-15': 78, 't16+': 82, pinnacle: 82, auto: 80, campaign: 65 };
  const ehp = {};
  for (const [waystoneTier, enemyLevel] of Object.entries(levels)) {
    // The same level given by hand must change nothing.
    const res = await pob.simulateWhatIf(xml, { waystoneTier, configOverrides: { enemyLevel } });
    assert.equal(res.ok, true, res.error);
    assert.equal(res.before.totalEhp, res.after.totalEhp, waystoneTier);
    ehp[waystoneTier] = (await pob.loadBuildXml(xml, 'Mage', { waystoneTier })).bossing.totalEhp;
  }
  assert.equal(new Set([ehp.campaign, ehp['t1-5'], ehp['t6-10'], ehp['t11-15'], ehp['t16+']]).size, 5, JSON.stringify(ehp));
});

test('RC16 engine: two groups with the same skill stay apart, and a named one that is switched off is not changed', { skip }, async () => {
  const xml = buildXml({
    main: 3,
    groups: [spark([], { enabled: false }), spark(['Rapid Casting I']), spark(['Rapid Casting I', 'Arcane Surge', 'Elemental Focus', 'Pierce I', 'Extraction'])],
    items: { 'Weapon 1': wand },
  });
  const lab = await pob.runLabReport(xml, { selectedSkillGroups: [2, 3], includeAnoints: false });
  assert.equal(lab.ok, true, lab.error);
  assert.ok(lab.supportGems.availableNow.every((row) => row.socketGroupIndex === 2 && [undefined, 'Rapid Casting I'].includes(row.replaces)));
  const [second] = lab.additionalSkillSupports;
  assert.equal(second.socketGroupIndex, 3);
  assert.ok(second.availableNow.length > 5 && second.availableNow.every((row) => row.socketGroupIndex === 3 && row.skillName === 'Spark' && row.replaces));
  assert.deepEqual(lab.scenarios.bossing.perSkill.map((p) => p.socketGroupIndex), [2, 3]);

  const add = { action: 'add', skillGroupName: 'Spark', gemName: 'Controlled Destruction' };
  for (const [selected, changed] of [[[2], 2], [[3], 3], [[], 3]]) {
    const res = await pob.simulateWhatIf(xml, { selectedSkillGroups: selected, gemChanges: [add] });
    assert.deepEqual(res.notes, [`+Gem: Controlled Destruction (Skill group ${changed} (Spark))`]);
    if (changed === 2) assert.ok(res.dpsDeltaPct > 1, 'the skill that is measured is the one that is changed');
  }
});

/** The build with these passives and the way to them, so that no test depends on the numbers of the tree. */
async function withPassives(xml, names) {
  const res = await pob.simulateWhatIf(xml, { addNodeNames: names, exportXml: true });
  assert.equal(res.ok && !res.unapplied.length, true, res.error || JSON.stringify(res.unapplied));
  return res.exportedXml;
}
const staff = rare('Test Staff', 'Ashen Staff', ['120% increased Spell Damage', '+4 to Level of all Lightning Spell Skills']);
const focus = rare('Test Focus', 'Wreath Focus', ['60% increased Spell Damage', '+40 to maximum Energy Shield']);
const shield = rare('Test Shield', 'Blazon Crest Shield', ['+60 to maximum Life', '40% increased Armour and Energy Shield']);
const bow = rare('Test Bow', 'Double Limb Bow', ['150% increased Physical Damage', 'Adds 1 to 180 Lightning Damage']);
const quiver = rare('Test Quiver', 'Penetrating Quiver', ['Adds 5 to 60 Lightning Damage to Attacks']);
const club = (damage) => rare(`Club ${damage}`, 'Torment Club', [`${damage}% increased Physical Damage`]);

/** Tests an item and checks the numbers against a build that really wears it. */
async function checkItem(build, items, slot, itemText, expected, options = {}) {
  const res = await pob.simulateItem(build(items), { slot, itemText, ...options });
  assert.equal(res.ok, true, res.error);
  const after = await statsOf(build(expected), options);
  near(res.dpsDeltaPct, pct(res.before.combinedDps, after.combinedDps), 'DPS');
  near(res.ehpDeltaPct, pct(res.before.totalEhp, after.totalEhp), 'EHP');
  return res;
}

test('RC16 engine: weapons and off-hands that cannot be worn together are never counted together', { skip }, async (t) => {
  const build = (items) => buildXml({ items });
  await t.test('an off-hand for a two-handed weapon', async () => {
    for (const itemText of [focus, shield]) {
      const res = await pob.simulateItem(build({ 'Weapon 1': staff }), { itemText });
      assert.equal(res.ok, false, `${res.dpsDeltaPct}% DPS, ${res.ehpDeltaPct}% EHP`);
      assert.match(res.error, /cannot be worn together with Test Staff/);
    }
    assert.match((await pob.simulateItem(build({ 'Weapon 1': wand }), { itemText: quiver })).error, /can only be worn with a bow/);
  });
  await t.test('a two-handed weapon for a wand and focus', async () => {
    const items = { 'Weapon 1': wand, 'Weapon 2': focus };
    const res = await checkItem(build, items, 'Weapon 1', staff, { 'Weapon 1': staff });
    assert.equal(res.offhandCleared, true);
    assert.ok(res.warnings.some((w) => /^Test Focus.* is taken off: it cannot be worn together with Test Staff/.test(w)), JSON.stringify(res.warnings));
  });
  await t.test('a bow for a mace and shield', async () => {
    const res = await checkItem(build, { 'Weapon 1': club(60), 'Weapon 2': shield }, '', bow, { 'Weapon 1': bow });
    assert.ok(res.warnings.some((w) => /^Test Shield.* is taken off/.test(w)), JSON.stringify(res.warnings));
  });
});

test('RC16 engine: a listing without the anointment and runes of the worn item is not called worse without a word', { skip }, async () => {
  const robe = (runes, mods) => rare(runes ? 'Worn Robe' : 'New Robe', 'Mystic Raiment', mods, runes ? ['Sockets: S S', 'Rune: Greater Iron Rune', 'Rune: Greater Iron Rune'] : [])
    .replace('Implicits: 0', runes ? 'Implicits: 1\n{enchant}{rune}36% increased Armour, Evasion and Energy Shield' : 'Implicits: 0');
  const better = rare('Better Amulet', 'Lunar Amulet', ['+60 to maximum Energy Shield', '+30 to Intelligence']);
  const build = (items) => buildXml({ items: { 'Weapon 1': wand, ...items } });
  const worn = { Amulet: amulet('Electric Amplification'), 'Body Armour': robe(true, ['+80 to maximum Energy Shield']) };
  const before = await statsOf(build(worn));

  const amu = await checkItem(build, worn, 'Amulet', better, { ...worn, Amulet: better });
  assert.ok(amu.dpsDeltaPct < 0);
  const anointed = await statsOf(build({ ...worn, Amulet: better.replace('Implicits: 0', 'Implicits: 1\n{enchant}Allocates Electric Amplification') }));
  const [, dps, ehp] = amu.warnings.join('\n').match(/^Your current item has an anointment, this one does not\. With the same anointment: ([+-][\d.]+)% DPS, ([+-][\d.]+)% EHP$/m) || [];
  near(Number(dps), pct(before.combinedDps, anointed.combinedDps), 'DPS with the anointment');
  near(Number(ehp), pct(before.totalEhp, anointed.totalEhp), 'EHP with the anointment');

  const chest = await pob.simulateItem(build(worn), { slot: 'Body Armour', itemText: robe(false, ['+90 to maximum Energy Shield']) });
  assert.ok(chest.ehpDeltaPct < 0);
  assert.match(chest.warnings.join('\n'), /^Your current item has runes, this one does not\. With the same runes: \+0\.0% DPS, \+[\d.]+% EHP$/m);
  const corrupted = await pob.simulateItem(build(worn), { slot: 'Amulet', itemText: `${better}\nCorrupted` });
  assert.match(corrupted.warnings.join('\n'), /has an anointment, this one does not and can no longer be anointed$/m);
  // Nothing to say when the worn item has neither.
  const plain = await pob.simulateItem(build({ Amulet: amulet('') }), { slot: 'Amulet', itemText: better });
  assert.ok(!/anointment/.test(plain.warnings.join()), JSON.stringify(plain.warnings));
});

test('RC16 engine: testing an item leaves the build as it was', { skip }, async () => {
  const groups = [{ gems: [['Lightning Arrow', 18]] }, { gems: [['Tempest Flurry', 18]], attributes: ' set1="false" set2="true"' }];
  const belt = rare('Test Belt', 'Ornate Belt', ['+50 to maximum Life']).replace('Implicits: 0', 'Implicits: 1\nHas 3 Charm Slots');
  const charm = (base) => ['Rarity: MAGIC', base, 'Item Level: 80', 'Implicits: 0'].join('\n');
  const xml = buildXml({
    className: 'Ranger', classId: 2, groups,
    items: { 'Weapon 1': bow, 'Weapon 2': quiver, 'Weapon 1 Swap': bow, 'Weapon 2 Swap': quiver, Belt: belt, 'Charm 1': charm('Ruby Charm'), 'Charm 2': charm('Sapphire Charm'), 'Charm 3': charm('Topaz Charm') },
  });
  const quarterstaff = rare('Test Quarterstaff', 'Barbarous Quarterstaff', ['150% increased Physical Damage']);
  const ring = { slot: 'Ring 1', itemText: rare('Test Ring', 'Gold Ring', ['+50 to maximum Life']) };
  const first = await pob.simulateItem(xml, ring);
  const slots = (res) => res.fullBuildObj.inventory_slots.map((slot) => `${slot.inventory_id} ${slot.slot_x || 0}`).sort();
  const exported = slots(await pob.exportPoe2Build(xml, {}));
  assert.equal(exported.filter((slot) => /^Flask1 [2-4]$/.test(slot)).length, 3);
  await pob.simulateItem(xml, { slot: 'Weapon 1', itemText: quarterstaff });
  await pob.simulateItem(xml, { slot: 'Belt', itemText: rare('Plain Belt', 'Ornate Belt', ['+90 to maximum Life']) });
  const again = await pob.simulateItem(xml, ring);
  assert.deepEqual([again.before.combinedDps, again.before.totalEhp, again.dpsDeltaPct], [first.before.combinedDps, first.before.totalEhp, first.dpsDeltaPct]);
  assert.deepEqual(slots(await pob.exportPoe2Build(xml, {})), exported);
});

test('RC16 engine: a weapon is tested in the hand and weapon set where the player would wear it', { skip }, async (t) => {
  await t.test('dual wield', async () => {
    const build = (items) => buildXml({ className: 'Warrior', classId: 6, groups: [{ gems: [['Sunder', 18]] }], items });
    const worn = { 'Weapon 1': club(160), 'Weapon 2': club(20) };
    const res = await checkItem(build, worn, '', club(120), { ...worn, 'Weapon 2': club(120) });
    assert.deepEqual([res.slot, res.testedSlots], ['Weapon 2', ['Weapon 1', 'Weapon 2']]);
    assert.ok(res.dpsDeltaPct > 1, `${res.dpsDeltaPct}% DPS`);
  });
  await t.test('second weapon set', async () => {
    const groups = [{ gems: [['Lightning Arrow', 18]] }, { gems: [['Tempest Flurry', 18]], attributes: ' set1="false" set2="true"' }];
    const build = (items) => buildXml({ className: 'Ranger', classId: 2, groups, items });
    const weak = rare('Weak Quarterstaff', 'Barbarous Quarterstaff', ['10% increased Physical Damage']);
    const strong = rare('Strong Quarterstaff', 'Barbarous Quarterstaff', ['170% increased Physical Damage']);
    const res = await checkItem(build, { 'Weapon 1': bow, 'Weapon 1 Swap': weak }, 'Weapon 1', strong, { 'Weapon 1': bow, 'Weapon 1 Swap': strong }, { selectedSkillGroups: [2] });
    assert.equal(res.slot, 'Weapon 1 Swap');
    assert.ok(res.dpsDeltaPct > 50, `${res.dpsDeltaPct}% DPS`);
  });
});

test('RC16 engine: an item test names everything that would not work in the game', { skip }, async (t) => {
  const ring = (mods) => rare('Test Ring', 'Gold Ring', mods);
  const warningsOf = async (xml, itemText, slot = '') => {
    const res = await pob.simulateItem(xml, { slot, itemText });
    assert.equal(res.ok, true, res.error);
    return res;
  };
  await t.test('attributes that worn gear and gems still need', async () => {
    // A Warrior has too little Intelligence for a level 18 Spark without this ring.
    const xml = buildXml({ className: 'Warrior', classId: 6, items: { 'Ring 1': ring(['+200 to Intelligence']) } });
    const { warnings } = await warningsOf(xml, ring(['+90 to maximum Life']), 'Ring 1');
    assert.match(warnings.join('\n'), /^Short \d+ Intelligence for Spark$/m);
    const same = await warningsOf(xml, ring(['+200 to Intelligence', '+90 to maximum Life']), 'Ring 1');
    assert.deepEqual(same.warnings, []);
  });
  await t.test('Spirit that is reserved', async () => {
    const xml = buildXml({
      groups: [{ gems: [['Spark', 18]] }, { gems: [['Wind Dancer', 10]] }],
      items: { 'Body Armour': rare('Worn Robe', 'Mystic Raiment', ['+61 to Spirit']), 'Ring 1': ring(['+100 to Dexterity', '+100 to Intelligence']) },
    });
    const { warnings, before, after } = await warningsOf(xml, rare('New Robe', 'Mystic Raiment', ['+90 to maximum Energy Shield']));
    assert.ok(before.spiritUnreserved >= 0 && after.spiritUnreserved < 0, `${before.spiritUnreserved} -> ${after.spiritUnreserved}`);
    assert.ok(warnings.includes(`Short ${-after.spiritUnreserved} Spirit for the skills that reserve it`), JSON.stringify(warnings));
  });
  await t.test('resistance above 75% that goes with a higher maximum', async () => {
    const xml = buildXml({ items: { 'Weapon 1': wand, 'Weapon 2': rare('Worn Shield', 'Blazon Crest Shield', ['+5% to Maximum Fire Resistance', '+75% to Fire Resistance']), 'Ring 1': ring(['+75% to Fire Resistance']) }});
    const { warnings, before, after } = await pob.simulateItem(xml, { slot: 'Weapon 2', itemText: rare('New Shield', 'Blazon Crest Shield', ['+75% to Fire Resistance']) });
    assert.deepEqual([before.fireRes, before.fireResMax, after.fireRes, after.fireResMax], [80, 80, 75, 75]);
    assert.ok(warnings.includes('Fire Res -5% (80% → 75%)'), JSON.stringify(warnings));
  });
  await t.test('modifiers PoB2 cannot calculate, in every kind of test', async () => {
    const xml = buildXml({ items: { 'Weapon 1': wand } });
    const itemText = ring(['+50 to maximum Life', 'Rings hum a song nobody has written down']);
    const missing = 'Not in these numbers, because Path of Building 2 cannot calculate it: Rings hum a song nobody has written down';
    for (const res of [await warningsOf(xml, itemText), await pob.simulateBundle(xml, { items: [{ itemText }] }), await pob.simulateWhatIf(xml, { items: [{ itemText }] })]) {
      assert.deepEqual(res.unrecognizedMods, ['Rings hum a song nobody has written down']);
      assert.ok(res.warnings.includes(missing), JSON.stringify(res.warnings));
    }
  });
});

test('RC16 engine: jewels and charms are tested in the sockets and charm slots the character has', { skip }, async (t) => {
  const jewel = rare('Test Jewel', 'Emerald', ['15% increased Spell Damage']);
  const charm = ['Rarity: MAGIC', 'Topaz Charm', 'Item Level: 80', 'Implicits: 0'].join('\n');
  await t.test('jewel', async () => {
    const xml = buildXml({ items: { 'Weapon 1': wand } });
    const refused = await pob.simulateItem(xml, { slot: 'Jewel', itemText: jewel });
    assert.deepEqual([refused.ok, refused.error], [false, 'Test Jewel, Emerald needs an allocated jewel socket that fits it.']);
    const res = await pob.simulateItem(await withPassives(xml, ['Jewel Socket']), { slot: 'Jewel', itemText: jewel });
    assert.equal(res.ok, true, res.error);
    assert.ok(res.dpsDeltaPct > 0, `${res.dpsDeltaPct}% DPS`);
    assert.match(res.slot, /^Jewel /);
  });
  await t.test('charm', async () => {
    const belt = (count) => rare('Test Belt', 'Ornate Belt', ['+50 to maximum Life']).replace('Implicits: 0', `Implicits: 1\nHas ${count} Charm Slots`);
    const refused = await pob.simulateItem(buildXml({}), { itemText: charm });
    assert.match(refused.error, /needs a charm slot, and your belt has none/);
    const res = await pob.simulateItem(buildXml({ items: { Belt: belt(2) } }), { itemText: charm });
    assert.deepEqual([res.ok, res.slot], [true, 'Charm 1'], res.error);
    assert.match(res.warnings.join('\n'), /^Calculated as if the effects of your charms are always active$/m);
    const both = await pob.simulateBundle(buildXml({}), { items: [{ slot: 'Charm', itemText: charm }, { slot: 'Belt', itemText: belt(2) }] });
    assert.deepEqual([both.ok, both.slots?.sort(), both.skippedItems], [true, ['Belt', 'Charm 1'], []], both.error);
  });
});

test('RC16 engine: which ring is replaced depends on the upgrade focus', { skip }, async () => {
  const damage = rare('Damage Ring', 'Gold Ring', ['40% increased Spell Damage']);
  const life = rare('Life Ring', 'Gold Ring', ['+60 to maximum Life']);
  const xml = buildXml({ items: { 'Weapon 1': wand, 'Ring 1': damage, 'Ring 2': life } });
  const itemText = rare('New Ring', 'Gold Ring', ['15% increased Spell Damage', '+25 to maximum Life']);
  const slotFor = async (focusTick) => {
    const results = [
      await pob.simulateItem(xml, { slot: 'Ring', itemText, focusTick }),
      await pob.simulateBundle(xml, { items: [{ slot: 'Ring', itemText }], focusTick }),
      await pob.simulateWhatIf(xml, { items: [{ slot: 'Ring', itemText }], focusTick }),
    ];
    assert.ok(results.every((res) => res.ok));
    assert.deepEqual([results[1].slots[0], results[2].notes], [results[0].slot, [`Equip ${results[0].slot}: New Ring, Gold Ring`]]);
    return results[0].slot;
  };
  assert.equal(await slotFor(1), 'Ring 2', 'for damage the life ring goes');
  assert.equal(await slotFor(7), 'Ring 1', 'for defence the damage ring goes');
});

test('RC16 engine: item, bundle and gem tests say what happens to the mana', { skip }, async () => {
  const xml = buildXml({ groups: [spark(['Rapid Casting I'])], items: { 'Weapon 1': wand } });
  const itemText = rare('Mana Ring', 'Gold Ring', ['+80 to maximum Mana', '30% increased Mana Regeneration Rate']);
  for (const res of [await pob.simulateItem(xml, { slot: 'Ring 1', itemText }), await pob.simulateBundle(xml, { items: [{ slot: 'Ring 1', itemText }] })]) {
    assert.ok(res.after.mana >= res.before.mana + 80, `${res.before.mana} -> ${res.after.mana}`);
    assert.deepEqual([res.manaDelta.regenBefore, res.manaDelta.regenAfter], [res.before.manaRegen, res.after.manaRegen]);
    assert.ok(res.manaDelta.regenAfter > res.manaDelta.regenBefore);
  }
  const failed = await pob.simulateWhatIf(xml, { gemChanges: [{ action: 'swap', gemName: 'Extraction', replaceGemName: 'Pierce I' }], configOverrides: { conditionEnemyShocked: true } });
  assert.deepEqual(failed.unapplied, ['gem Extraction (Pierce I is not in Spark)']);
  assert.ok(!failed.notes.some((note) => /Extraction/.test(note)), 'a swap that did not happen is not among the changes');
  assert.match(failed.warnings[0], /^Not included in these numbers: gem Extraction/);
});

const nodeIds = (xml) => xml.match(/<Spec[^>]* nodes="([^"]*)"/)[1].split(',');

test('RC16 engine: a respec candidate counts with everything that is only connected through it', { skip }, async () => {
  const bare = buildXml({ items: { 'Weapon 1': wand } });
  // Open Mind does nothing for the damage of Spark, but the way to Raw Power leads through it.
  const xml = await withPassives(await withPassives(bare, ['Open Mind']), ['Raw Power']);
  const lab = await pob.runLabReport(xml, { includeAnoints: false });
  const row = lab.respecWins.find((r) => r.name === 'Open Mind');
  assert.ok(row, lab.respecWins.map((r) => r.name).join());
  for (const { name, points, dpsLossPct, ehpLossPct } of lab.respecWins) {
    const removed = await pob.simulateWhatIf(xml, { removeNodeNames: [name] });
    near(-dpsLossPct, removed.dpsDeltaPct, `${name} DPS`);
    near(-ehpLossPct, removed.ehpDeltaPct, `${name} EHP`);
    assert.deepEqual(removed.notes, [`-Node: ${name} (${points} pt${points === 1 ? '' : 's'})`]);
  }
  assert.ok(row.points >= 3 && row.dpsLossPct > 1, JSON.stringify(row));

  // The same passives, taken for the other weapon set only: useless for this skill, but nobody may call them free to drop.
  const only = nodeIds(xml).filter((id) => !nodeIds(bare).includes(id));
  const setTwo = xml.replace(/<Spec[^>]*>/, (tag) => `${tag}<WeaponSet2 nodes="${only.join(',')}"/>`);
  const other = await pob.runLabReport(setTwo, { includeAnoints: false });
  assert.ok(other.stats.combinedDps < lab.stats.combinedDps, 'they do nothing for a skill of the first set');
  assert.deepEqual(other.respecWins, []);
});

test('RC16 engine: a passive is removed from where the player has it, and counted with its points', { skip }, async () => {
  const xml = await withPassives(buildXml({ items: { 'Weapon 1': wand } }), ['Raw Power', 'Spell Haste']);
  // Small passives with this name are all over the tree.
  const removed = await pob.simulateWhatIf(xml, { removeNodeNames: ['Cast Speed'] });
  assert.ok(removed.dpsDeltaPct < -1, `${removed.dpsDeltaPct}% DPS`);
  assert.match(removed.notes[0], /^-Node: Cast Speed \(\d+ pts?\)$/);
  const missing = await pob.simulateWhatIf(xml, { removeNodeNames: ['Breath of Lightning'] });
  assert.deepEqual([missing.ok, missing.error], [false, 'None of these changes could be calculated: passive Breath of Lightning (not allocated on your tree).']);

  const res = await pob.simulateWhatIf(xml, { addNodeNames: ['Pure Energy'], exportXml: true });
  assert.deepEqual(res.notes, [`+Node: Pure Energy (${nodeIds(res.exportedXml).length - nodeIds(xml).length} pts)`]);
});

test('RC16 engine: ascendancy rows say what they cost, what comes first and which option counts', { skip }, async () => {
  const ranger = (ascendancy) => buildXml({ className: 'Ranger', classId: 2, ...ascendancy, groups: [{ gems: [['Lightning Arrow', 18]] }], items: { 'Weapon 1': bow } });
  const deadeye = ranger({ ascendancy: 'Deadeye', ascendancyId: 1 });
  const lab = await pob.runLabReport(deadeye, { includeAnoints: false });
  const choice = lab.ascendancyOrder.find((row) => row.chooseOne);
  assert.equal(choice.name, 'Projectile Proximity Specialisation: Point Blank');
  assert.ok(choice.dpsDeltaPct > 5, `${choice.dpsDeltaPct}% DPS`);
  assert.ok(lab.ascendancyOrder.some((row) => row.pointsNeeded === 4 && row.requires.length > 1), 'one behind another notable');
  for (const row of lab.ascendancyOrder) {
    assert.equal(new Set(row.requires).size, row.requires.length, row.name);
    const taken = await pob.simulateWhatIf(deadeye, { addNodeNames: [row.name] });
    near(row.dpsDeltaPct, taken.dpsDeltaPct, row.name);
    assert.deepEqual(taken.notes, [`+Node: ${row.name} (${row.pointsNeeded} pts)`]);
  }
  assert.deepEqual((await pob.simulateWhatIf(deadeye, { addNodeNames: ['Far Shot'] })).notes, ['+Node: Projectile Proximity Specialisation: Far Shot (2 pts)']);

  // Whoever has the notable can still ask for its other option, and can only give back the one he has.
  const notable = 'Projectile Proximity Specialisation';
  const far = await withPassives(deadeye, ['Far Shot']);
  const change = async (request) => {
    const res = await pob.simulateWhatIf(far, request);
    return res.ok ? res.notes[0] : res.error;
  };
  assert.equal(await change({ addNodeNames: ['Point Blank'] }), `+Node: ${notable}: Point Blank (0 pts) instead of Far Shot`);
  assert.match(await change({ addNodeNames: [notable] }), /\(you already have it\)/);
  assert.match(await change({ removeNodeNames: ['Point Blank'] }), /\(not allocated on your tree\)/);
  assert.equal(await change({ removeNodeNames: [notable] }), `-Node: ${notable} (1 pt)`);

  // A Build Planner file names the option that was calculated, and none when nobody asked for one.
  const textOf = async (name) => (await pob.exportPoe2Build(deadeye, { characterName: 'Hero', selectedAscendancy: [{ name }] })).addedEntries.passives.find((entry) => entry.name).additional_text;
  assert.match(await textOf(choice.name), /\nChoose Point Blank$/);
  assert.doesNotMatch(await textOf(notable), /Choose/);

  // With all eight points spent there is nothing left to recommend.
  const spent = await withPassives(deadeye, lab.ascendancyOrder.filter((row) => row.pointsNeeded === 2).slice(0, 4).map((row) => row.name));
  assert.deepEqual((await pob.runLabReport(spent, { includeAnoints: false })).ascendancyOrder, []);

  // Without an ascendancy, those of the class are compared, and a test takes the one of the passive.
  const none = await pob.runLabReport(ranger({}), { includeAnoints: false });
  assert.ok(new Set(none.ascendancyOrder.map((row) => row.ascendancy)).size > 1);
  const first = await pob.simulateWhatIf(ranger({}), { addNodeNames: [none.ascendancyOrder[0].name] });
  near(none.ascendancyOrder[0].dpsDeltaPct, first.dpsDeltaPct, none.ascendancyOrder[0].name);
});

test('RC16 engine: a what-if finds the gem that is meant, and its share code has the changed settings', { skip }, async () => {
  const xml = buildXml({ className: 'Ranger', classId: 2, groups: [{ gems: [['Lightning Arrow', 18]] }], items: { 'Weapon 1': bow }, config: '<Input name="enemyIsBoss" string="Uber"/>' });
  for (const [asked, meant] of [['Rapid Attacks', 'Rapid Attacks I'], ['rapid attacks II', 'Rapid Attacks II'], ['Frantic Rapid Attacks', 'Frantic Rapid Attacks']]) {
    const res = await pob.simulateWhatIf(xml, { addSupportName: asked });
    assert.deepEqual(res.notes, [`+Gem: ${meant} (Lightning Arrow)`]);
  }
  const res = await pob.simulateWhatIf(xml, { configOverrides: { conditionEnemyShocked: true, enemyDistance: 40 }, exportXml: true });
  const settings = res.exportedXml.match(/<ConfigSet [\s\S]*?<\/ConfigSet>/)[0];
  assert.match(settings, /<Input [^>]*name="conditionEnemyShocked"/);
  assert.match(settings, /<Input [^>]*name="enemyDistance"/);
  assert.match(settings, /<Input [^>]*string="Uber"/, "the player's own settings stay");
  assert.ok(!/<Input [^>]*name="(enemyLevel|resistancePenalty|conditionKilledRecently)"/.test(settings), 'those of the scenario do not get in');
});

test('RC16 engine: damage is that of one skill, and every rank says for which', { skip }, async () => {
  const xml = buildXml({ groups: [spark(), { gems: [['Arc', 18]] }], items: { 'Weapon 1': wand, Amulet: amulet('') } });
  const one = async (group) => (await statsOf(xml, { selectedSkillGroups: [group] })).combinedDps;
  const [sparkDps, arcDps] = [await one(1), await one(2)];
  assert.notEqual(sparkDps, arcDps, 'the selected skill is the one that is looked up');
  const lab = await pob.runLabReport(xml, { selectedSkillGroups: [2, 1] });
  assert.equal(lab.scenarios.bossing.combinedDps, arcDps, `not ${sparkDps} + ${arcDps}`);
  assert.deepEqual(lab.scenarios.bossing.perSkill.map((p) => p.dps), [arcDps, sparkDps]);
  assert.ok([...lab.nextPassives, ...lab.anointments].every((row) => row.forSkill === 'Arc'));
  assert.equal((await pob.loadBuildXml(xml, 'Mage', { selectedSkillGroups: [1, 2] })).bossing.combinedDps, sparkDps);
});

test('RC16 engine: unbuffed means without charges, ailments and buffs from the imported settings', { skip }, async () => {
  const charged = ['usePowerCharges', 'conditionEnemyShocked', 'buffOnslaught', 'conditionEnemyChilled'].map((name) => `<Input name="${name}" boolean="true"/>`).join('');
  const kept = '<Input name="enemyDistance" number="15"/>';
  const build = (config) => buildXml({ items: { 'Weapon 1': wand }, config });
  const [plain, buffed] = [await pob.loadBuildXml(build(kept)), await pob.loadBuildXml(build(kept + charged))];
  assert.equal(buffed.unbuffed.combinedDps, plain.unbuffed.combinedDps);
  assert.ok(buffed.bossing.combinedDps > plain.bossing.combinedDps, 'the other goals keep what the player has set');
});

test('RC16 engine: hints and numbers of the Lab fit the build', { skip }, async (t) => {
  const labOf = async (options, request = {}) => {
    const lab = await pob.runLabReport(buildXml(options), { includeAnoints: false, ...request });
    assert.equal(lab.ok, true, lab.error);
    return { ...lab, hint: (code) => lab.mechanicProfile.diagnostics.find((d) => d.code === code) };
  };
  const penetration = 'Damage Penetrates 10% Elemental Resistances';
  await t.test('stat weights with a custom modifier in PoB2', async () => {
    const custom = '<Input name="customMods" string="20% increased Lightning Damage"/>';
    const [plain, own] = [await labOf({ items: { 'Weapon 1': wand } }), await labOf({ items: { 'Weapon 1': wand }, config: custom })];
    assert.ok(own.stats.combinedDps > plain.stats.combinedDps);
    assert.ok(plain.statWeights.length > 5 && plain.jewelPriority.length > 3);
    assert.deepEqual(own.statWeights.map((w) => w.label).sort(), plain.statWeights.map((w) => w.label).sort());
  });
  await t.test("Rakiata's Flow on another skill", async () => {
    const groups = [spark(), { gems: [['Arc', 18], "Rakiata's Flow"] }, { gems: [['Conductivity', 10]] }];
    const lab = await labOf({ groups, items: { 'Weapon 1': wand } });
    assert.deepEqual([lab.mechanicProfile.hasRakiataFlow, lab.hint('RAKIATA_CONFLICT')], [false, undefined]);
    assert.ok(lab.statWeights.some((w) => w.label === penetration));
    const flow = await labOf({ groups, items: { 'Weapon 1': wand } }, { selectedSkillGroups: [2] });
    assert.ok(flow.mechanicProfile.hasRakiataFlow && flow.hint('RAKIATA_CONFLICT'));
  });
  await t.test('penetration that does nothing', async () => {
    const against = (resist) => labOf({ groups: [spark(), { gems: [['Conductivity', 10]] }], items: { 'Weapon 1': wand }, config: `<Input name="enemyLightningResist" number="${resist}"/>` });
    assert.match((await against(-60)).hint('PENETRATION_WASTED')?.title || '', /Penetration Gives 0% Extra Damage/);
    assert.equal((await against(60)).hint('PENETRATION_WASTED'), undefined);
  });
  await t.test('mana of a channelled skill', async () => {
    const { stats, hint } = await labOf({ groups: [{ gems: [['Flameblast', 18]] }], items: { 'Weapon 1': wand } });
    assert.ok(stats.manaCostPerSec > 20, `${stats.manaCostPerSec} per second`);
    assert.match(hint('MANA_UNSUSTAINABLE')?.title || '', new RegExp(`${stats.manaCostPerSec.toFixed(1)}/s cost`));
  });
  await t.test('Energy Shield that does not recharge', async () => {
    const robe = rare('Test Robe', 'Mystic Raiment', ['+300 to maximum Energy Shield', '100% increased Energy Shield']);
    const options = { items: { 'Weapon 1': wand, 'Body Armour': robe } };
    const slow = await labOf(options);
    assert.match(slow.hint('ES_RECHARGE_TRAP').title, /^Slow ES Recharge Delay/);
    assert.ok(!/Eternal Youth/.test(slow.hint('ES_RECHARGE_TRAP').detail), 'with this Keystone Life recharges instead');
    const stopped = await pob.runLabReport(await withPassives(buildXml(options), ['Eternal Youth']), { includeAnoints: false });
    assert.equal(stopped.stats.esRecharge, 0);
    assert.equal(stopped.mechanicProfile.diagnostics.find((d) => d.code === 'ES_RECHARGE_TRAP')?.title, 'Your Energy Shield Does Not Recharge');
  });
  await t.test('buffs for free Spirit', async () => {
    const robe = rare('Test Robe', 'Mystic Raiment', ['+61 to Spirit']);
    const { hint } = await labOf({ items: { 'Weapon 1': wand, 'Body Armour': robe } });
    const names = hint('UNUSED_SPIRIT').detail.match(/like (.+)!$/)[1].replace('Herald of Thunder/Ice/Ash', 'Herald of Thunder, Herald of Ice, Herald of Ash').split(/, (?:or )?/);
    assert.ok(names.length >= 4, names.join());
    for (const name of names) {
      const { results } = await pob.queryPobData(buildXml(), { queryType: 'gems', query: name, activeOnly: true });
      assert.equal(results[0]?.name, name, `${name} is not a skill`);
    }
  });
  await t.test('Chaos Inoculation', async () => {
    const res = await pob.loadBuildXml(await withPassives(buildXml({ className: 'Monk', classId: 10, groups: [{ gems: [['Tempest Flurry', 10]] }] }), ['Chaos Inoculation']));
    assert.deepEqual([res.bossing.chaosInoculation, res.bossing.chaosImmune], [true, true]);
    assert.equal((await pob.loadBuildXml(buildXml())).bossing.chaosImmune, false);
  });
});

test('RC16 engine: lookups start with the exact name and give what an item has today', { skip }, async () => {
  const xml = buildXml({ items: { 'Weapon 1': wand } });
  const look = async (queryType, query, options = {}) => {
    const res = await pob.queryPobData(xml, { queryType, query, ...options });
    assert.equal(res.ok, true, res.error);
    return res;
  };
  for (const name of ['Arc', 'Shock', 'Spark']) assert.equal((await look('gems', name)).results[0].name, name);
  assert.equal((await look('gems', 'Penetrate')).results[0].name, 'Elemental Penetration', 'by its description');
  for (const name of ['Raw Power', 'Eternal Youth']) assert.equal((await look('nodes', name)).results[0].name, name);
  const { results, matchCount } = await look('nodes', 'Shock');
  assert.ok(results.length <= 15 && matchCount > results.length);
  assert.ok(results.slice(0, 5).every((row) => ['Keystone', 'Notable'].includes(row.type)), results.map((row) => row.name).join());

  const mageblood = (await look('uniques', 'Mageblood')).results[0];
  assert.deepEqual([mageblood.name, mageblood.base], ['Mageblood', 'Utility Belt']);
  assert.match(mageblood.summary, /^one of \d+ variants: Has \(1-2\) Charm Slot \| .*Legac/);
  const all = (await look('uniques', 'maximum Life', { limit: 25 })).results;
  assert.equal(all.length, 25);
  for (const row of all) {
    assert.ok(!/Variant:|Source:|League:|Implicits:|Requires Level|\{variant/.test(row.summary), `${row.name}: ${row.summary}`);
    assert.ok(row.summary.length > 20, row.name);
  }
});

test('RC16 engine: a Build Planner file gets everything that was ticked, or the reason why not', { skip }, async (t) => {
  const { writeOrMergeBuildFile } = require('../overlay/build-planner-export');
  const customDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-build-file-'));
  t.after(() => fs.rmSync(customDir, { recursive: true, force: true }));
  const supports = ['Rapid Casting I', 'Arcane Surge', 'Elemental Focus', 'Pierce I', 'Extraction'];
  const base = buildXml({ ascendancy: 'Stormweaver', ascendancyId: 1, groups: [spark([...supports, 'No Such Gem'])], items: { 'Weapon 1': wand, Amulet: amulet('') } });
  const xml = await withPassives(await withPassives(base, ['Open Mind']), ['Raw Power']);
  const write = async (request, buildName) => {
    const exported = await pob.exportPoe2Build(xml, { characterName: 'Mage', buildName, ...request });
    assert.equal(exported.ok, true, exported.error);
    const written = writeOrMergeBuildFile({ ...exported, mode: 'new', buildName, customDir });
    return { ...written, file: JSON.parse(fs.readFileSync(written.filePath, 'utf8')) };
  };
  const ids = (list) => list.map((entry) => entry.id || entry).sort();
  const plain = await write({}, 'Plain');
  assert.deepEqual(plain.notAdded, [{ name: 'No Such Gem', reason: 'Path of Building 2 does not know this gem.' }]);

  const full = await write({
    selectedRespecs: [{ name: 'Open Mind' }, { name: 'Spell Haste' }],
    selectedPassives: [{ name: 'Echoing Frost', note: '+11% DPS' }, { name: 'No Such Passive' }],
    selectedAnoints: [{ name: 'Electric Amplification' }, { name: 'Honed Blade' }],
    selectedSupports: [{ name: 'Controlled Destruction', replaces: 'Pierce I', socketGroupIndex: 1 }, { name: 'Rapid Casting II', socketGroupIndex: 1 }, { name: 'Unleash', replaces: 'Arcane Surge', socketGroupIndex: 1 }, { name: 'Elemental Penetration', socketGroupIndex: 1 }],
    selectedItems: ['Main Hand', 'Life Flask', 'Jewel', 'Off-Hand'].map((slot) => ({ name: `Better ${slot}`, slot })),
  }, 'Full');
  assert.deepEqual([full.counts.removedPassives, full.counts.addedAnoints, full.counts.addedItems], [3, 1, 3]);
  const reasons = Object.fromEntries(full.notAdded.map((entry) => [entry.name, entry.reason]));
  assert.deepEqual(reasons, {
    'No Such Gem': 'Path of Building 2 does not know this gem.',
    'Spell Haste': 'It is not allocated on your tree.',
    'No Such Passive': 'Path of Building 2 does not know this passive.',
    'Honed Blade': 'An amulet has no room for another anointment.',
    'Better Jewel': 'A .build file has no place for jewels.',
  });

  // The respec takes Raw Power along, because it hangs on Open Mind; the new passive comes with its way.
  const removed = ids(plain.file.passives).filter((id) => !ids(full.file.passives).includes(id));
  assert.equal(removed.length, 3);
  const added = full.file.passives.filter((entry) => !ids(plain.file.passives).includes(entry.id));
  assert.deepEqual(added.map((entry) => entry.additional_text).sort().slice(-1), ['PoE2 Companion: On the Way to Echoing Frost']);
  assert.ok(added.some((entry) => entry.additional_text === 'PoE2 Companion Recommended Passive: +11% DPS'));

  const gems = full.file.skills[0].support_skills.map((entry) => entry.id || entry);
  assert.equal(gems.length, 5, gems.join());
  assert.ok(gems.some((id) => /SupportGemUnleash$/.test(id)), 'not the skill of the same name');
  assert.equal(gems.filter((id) => /RapidCasting|ArcaneTempo/.test(id)).length, 1, `one tier only: ${gems}`);
  assert.deepEqual(full.skippedSupportDetails.map((entry) => entry.name), ['Elemental Penetration']);
  assert.match(full.skippedSupportDetails[0].reason, /already has 5 supports in this file/);
  const amuletText = full.file.inventory_slots.find((slot) => slot.inventory_id === 'Amulet1').additional_text;
  assert.match(amuletText, /PoE2 Companion Anointment: Electric Amplification\nEmotions: \w+, \w+, \w+/);
});

test('RC16 engine: a merge into an existing .build file keeps five supports per skill and says what the file did not take', () => {
  const { mergeAdditionsIntoBuildJson } = require('../overlay/build-planner-export');
  const existing = {
    passives: ['old_notable', { id: 'kept_notable', weapon_set: 0 }],
    skills: [{ id: 'SkillGemSpark', support_skills: ['One', 'Two', 'TierOne', 'Four', 'Five'] }, { id: 'SkillGemArc', support_skills: ['One'] }],
    inventory_slots: [{ inventory_id: 'Amulet1', slot_x: 0, additional_text: 'PoE2 Companion Anointment: Raw Power' }],
  };
  const support = (name, skill, replaces_ids) => ({ id: name, name, target_skill_id: `SkillGem${skill}`, target_skill_name: skill, replaces_ids });
  const { merged, counts, skippedSupportDetails, notAdded } = mergeAdditionsIntoBuildJson(existing, {
    removedPassives: [{ name: 'Old Notable', ids: ['old_notable'] }, { name: 'Never There', ids: ['never_there'] }],
    passives: [{ id: 'kept_notable', name: 'Kept Notable' }, { id: 'new_notable', name: 'New Notable' }],
    supports: [support('Sixth', 'Spark'), support('TierTwo', 'Spark', ['TierOne', 'TierThree']), support('TierThree', 'Spark', ['TierOne', 'TierTwo']), support('Swap', 'Spark', ['Five']), support('Second', 'Arc')],
    anoints: [{ name: 'Raw Power', inventory_id: 'Amulet1', slot_x: 0, additional_text: 'PoE2 Companion Anointment: Raw Power' }],
  }, 'SkillGemSpark');
  assert.deepEqual(merged.skills.map((skill) => skill.support_skills), [['One', 'Two', 'TierTwo', 'Four', 'Swap'], ['One', 'Second']]);
  assert.deepEqual(merged.passives.map((entry) => entry.id || entry), ['kept_notable', 'new_notable']);
  assert.deepEqual(counts, { addedPassives: 1, removedPassives: 1, addedSupports: 3, addedItems: 0, addedAnoints: 0, skippedSupports: 2 });
  assert.deepEqual(skippedSupportDetails, [
    { name: 'Sixth', targetSkill: 'Spark', reason: 'Spark already has 5 supports in this file.' },
    { name: 'TierThree', targetSkill: 'Spark', reason: 'Spark takes only one of these, and TierTwo was added first.' },
  ]);
  assert.deepEqual(notAdded, [
    { name: 'Never There', reason: 'This file does not have this passive.' },
    { name: 'Kept Notable', reason: 'This file already has it.' },
    { name: 'Raw Power', reason: 'This file already has it.' },
  ]);
});

test('RC16 engine: exports go to the Documents folder Windows really uses', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-documents-'));
  const home = path.join(root, 'home');
  const documents = path.join(root, 'OneDrive', 'Dokumente');
  const electron = require.resolve('electron');
  const saved = { cached: require.cache[electron], USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  t.after(() => {
    if (saved.cached) require.cache[electron] = saved.cached; else delete require.cache[electron];
    Object.assign(process.env, { USERPROFILE: saved.USERPROFILE });
    if (saved.HOME === undefined) delete process.env.HOME; else process.env.HOME = saved.HOME;
    fs.rmSync(root, { recursive: true, force: true });
  });
  require.cache[electron] = { id: electron, filename: electron, loaded: true, exports: { app: { getPath: (name) => (name === 'documents' ? documents : root) } } };
  Object.assign(process.env, { USERPROFILE: home, HOME: home });
  const { getBuildPlannerDir, listExistingBuildFiles, writeOrMergeBuildFile } = require('../overlay/build-planner-export');
  assert.equal(getBuildPlannerDir(), path.join(documents, 'PoE2 Companion Exports'));

  // A file an earlier version left in the other folder can still be chosen, and moves along when it is updated.
  const earlier = path.join(home, 'Documents', 'PoE2 Companion Exports');
  fs.mkdirSync(earlier, { recursive: true });
  fs.writeFileSync(path.join(earlier, 'Hero [1.0].build'), JSON.stringify({ name: 'Hero', passives: ['first'] }));
  assert.deepEqual(listExistingBuildFiles().files.map((file) => file.fileName), ['Hero [1.0].build']);
  const res = writeOrMergeBuildFile({ mode: 'merge', targetFileName: 'Hero [1.0].build', addedEntries: { passives: [{ id: 'second' }] } });
  assert.equal(res.ok, true, res.error);
  assert.equal(res.filePath, path.join(documents, 'PoE2 Companion Exports', 'Hero [1.0].build'));
  assert.equal(JSON.parse(fs.readFileSync(res.filePath, 'utf8')).passives.length, 2);
  assert.equal(listExistingBuildFiles().files.length, 1);
});

test('RC16 engine: a worker that is told to stop does not have to wait for a busy PC', async (t) => {
  await t.test('it gets normal priority again', { skip }, async () => {
    await pob.ensureStarted();
    const { pid } = pob.workerRecord.child;
    assert.equal(os.getPriority(pid), os.constants.priority.PRIORITY_BELOW_NORMAL, 'while it calculates, the game goes first');
    const stopped = pob.cancelActiveAndWait();
    assert.equal(os.getPriority(pid), os.constants.priority.PRIORITY_NORMAL);
    assert.equal((await stopped).workerExited, true);
  });
  await t.test('and more than two seconds', async (t2) => {
    const { engine, workers } = engineWithFakeWorker(t2, { onStart: (child) => child.say({ event: 'ready' }), onCommand: (child, request) => child.say({ id: request.id, ok: true }) });
    await engine.loadBuildXml(buildXml());
    const [child] = workers;
    const close = child.emit.bind(child);
    child.emit = (event, ...rest) => (event === 'close' ? setTimeout(() => close('close'), 3000) : close(event, ...rest));
    const closed = await engine.close();
    assert.deepEqual([closed.workerExited, closed.profileRemoved], [true, true]);
  });
});

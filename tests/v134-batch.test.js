const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
require('./helpers/isolated-env');

const { parsePobXml, resolvePobInputToXml, buildUpgradeTradeQuery } = require('../hub/pob-parser');
const { Pob2Bridge, isPobAuthenticated } = require('../overlay/pob-bridge');
const { Pob2HeadlessEngine, findPobInstallDir, encodeXmlToPobCode } = require('../overlay/pob-engine');
const { PatientPob2Engine } = require('./helpers/patient-engine');

const STORMWEAVER_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="78" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="3" characterLevelAutoMode="false">
    <PlayerStat stat="CombinedDPS" value="0"/>
    <PlayerStat stat="AverageDamage" value="274.5"/>
    <PlayerStat stat="Life" value="1169"/>
    <PlayerStat stat="EnergyShield" value="1164"/>
    <PlayerStat stat="TotalEHP" value="4015"/>
  </Build>
  <Tree activeSpec="1"><Spec title="Default" treeVersion="1_0" classId="4" ascendClassId="1" nodes="54447"/></Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" label="" mainActiveSkill="1" mainActiveSkillCalcs="1">
        <Gem nameSpec="Spark" skillId="SparkPlayer" level="16" quality="20" enabled="true" count="1"/>
        <Gem nameSpec="Controlled Destruction" skillId="SupportControlledDestructionPlayer" level="1" quality="0" enabled="true" count="1"/>
      </Skill>
      <Skill enabled="true" label="" mainActiveSkill="1" mainActiveSkillCalcs="1">
        <Gem nameSpec="Orb of Storms" skillId="OrbOfStormsPlayer" level="16" quality="15" enabled="true" count="1"/>
        <Gem nameSpec="Arcane Surge" skillId="SupportArcaneSurgePlayer" level="1" quality="0" enabled="true" count="1"/>
      </Skill>
      <Skill enabled="true" label="" mainActiveSkill="1" mainActiveSkillCalcs="1">
        <Gem nameSpec="Cast on Elemental Ailment" skillId="MetaCastOnElementalAilmentPlayer" level="15" quality="20" enabled="true" count="1"/>
        <Gem nameSpec="Comet" skillId="CometPlayer" level="16" quality="0" enabled="true" count="1"/>
        <Gem nameSpec="Controlled Destruction" skillId="SupportControlledDestructionPlayer" level="1" quality="0" enabled="true" count="1"/>
      </Skill>
      <Skill enabled="false" label=""/>
      <Skill enabled="true" label="" mainActiveSkill="1" mainActiveSkillCalcs="1">
        <Gem nameSpec="Mana Tempest" skillId="ManaTempestPlayer" level="14" quality="0" enabled="true" count="1"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Tempest Branch
Siphoning Wand
+2 to Level of all Spell Skills
40% increased Spell Damage
12% increased Cast Speed</Item>
    <Item id="2">Rarity: RARE
Aegis Shell
Twig Focus
+60 to maximum Energy Shield
+25% to Fire Resistance
+25% to Lightning Resistance</Item>
    <Item id="3">Rarity: RARE
Good Ring
Sapphire Ring
+30% to Cold Resistance
+90 to maximum Mana
+25% to Lightning Resistance</Item>
    <Item id="4">Rarity: RARE
Bad Ventor Proxy
Gold Ring
-39% to Cold Resistance
-7% to Fire Resistance</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Weapon 2" itemId="2"/>
      <Slot name="Ring 1" itemId="3"/>
      <Slot name="Ring 2" itemId="4"/>
    </ItemSet>
  </Items>
  <Config/>
</PathOfBuilding2>`;

test('v1.3.4: PoB parser handles self-closing <Skill/>, Meta Trigger groups (Cast on Elemental Ailment -> Comet), and positive DPS fallback', () => {
  const parsed = parsePobXml(STORMWEAVER_XML, { characterNameHint: 'TestStormweaver' });
  assert.ok(parsed);
  assert.equal(parsed.skills.length, 4);

  const meta = parsed.skills.find((s) => s.activeSkill.name === 'Cast on Elemental Ailment');
  assert.ok(meta);
  assert.equal(meta.isMetaGroup, true);
  assert.deepEqual(meta.triggeredSkills, ['Comet']);
  assert.equal(meta.displayLabel, 'Cast on Elemental Ailment → Comet');
  assert.ok(!meta.supports.some((s) => s.name === 'Comet'));
  assert.equal(parsed.stats.combinedDps, 0, 'The damage of one hit is no DPS');
  assert.equal(parsed.stats.averageHit, 275);

  const q = buildUpgradeTradeQuery({
    category: 'weapon.staff',
    targetMods: [{ template: '+# to Level of all Spell Skills', min: 4 }],
    targetStats: ['+# to Level of all Spell Skills (min 4)', '#% increased Cast Speed (min 20)'],
    maxPrice: 3,
    priceCurrency: 'divine',
  });
  assert.ok((q.query.stats?.[0]?.filters || []).length >= 2);
});

test('v1.3.4: Pob2Bridge.getStatus shows Update Character Sheet when profile saved & detects portable Settings.xml', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-pob-v134-'));
  const fakePobDir = path.join(tmpDir, 'pob-portable');
  fs.mkdirSync(fakePobDir, { recursive: true });
  fs.writeFileSync(path.join(fakePobDir, 'Path of Building.exe'), 'stub');
  fs.writeFileSync(path.join(fakePobDir, 'Path of Building-PoE2.exe'), 'stub');
  fs.writeFileSync(path.join(fakePobDir, 'lua51.dll'), 'stub');
  fs.writeFileSync(path.join(fakePobDir, 'Launch.lua'), '-- stub');
  fs.writeFileSync(
    path.join(fakePobDir, 'Settings.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<PathOfBuilding>\n  <Accounts>\n    <Account lastRefreshToken="rt_pub_token_999"/>\n  </Accounts>\n</PathOfBuilding>`
  );
  try {
    assert.equal(isPobAuthenticated(fakePobDir), true);
    const bridge = new Pob2Bridge({ userDataDir: path.join(tmpDir, 'userdata') });
    bridge.setCustomDir(fakePobDir);
    bridge.saveBuild({ characterName: 'TestStormweaver', level: 78, className: 'Sorceress', importedAt: new Date().toISOString() });
    fs.unlinkSync(path.join(fakePobDir, 'Settings.xml'));
    const status = bridge.getStatus('TestStormweaver');
    assert.equal(status.stateCode, 'ready_update');
    assert.equal(status.buttonLabel, 'Update Character Sheet (Opens PoB)');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Wave 4: explicitly named saved-build lookup cannot load another character', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-named-build-'));
  try {
    const bridge = new Pob2Bridge({ userDataDir: directory });
    bridge.saveBuild({ characterName: 'SavedExile', importedAt: '2026-12-20T00:00:00.000Z' });
    assert.equal(bridge.loadSavedBuild().characterName, 'SavedExile');
    assert.equal(bridge.loadSavedBuild('SavedExile').characterName, 'SavedExile');
    assert.equal(bridge.loadSavedBuild('MissingExile'), null);
    fs.writeFileSync(path.join(bridge.buildsDir, 'WrongName.json'), JSON.stringify({ characterName: 'SavedExile' }));
    assert.equal(bridge.loadSavedBuild('WrongName'), null);
    fs.writeFileSync(path.join(bridge.buildsDir, 'Bad.json'), '{');
    assert.equal(bridge.loadSavedBuild('Bad'), null);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('Wave 4: strict PoE2 root and serialized job size reject invalid build data before starting a worker', async () => {
  const engine = new Pob2HeadlessEngine();
  for (const invalid of [
    '<PathOfBuilding><Build level="4"/></PathOfBuilding>',
    '<PathOfBuilding2><Build level="4"/>',
    '<PathOfBuilding2><Items/></PathOfBuilding2>',
    '<PathOfBuilding2><Build level="4"/><Accounts/></PathOfBuilding2>',
  ]) {
    assert.equal(parsePobXml(invalid), null);
    assert.equal(await resolvePobInputToXml(invalid), null);
    assert.equal(encodeXmlToPobCode(invalid), '');
    assert.equal((await engine.loadBuildXml(invalid)).ok, false);
  }
  const oversizedEnvelope = `<PathOfBuilding2><Build level="4"/><Notes>${'\n'.repeat(1100000)}</Notes></PathOfBuilding2>`;
  assert.ok(parsePobXml(oversizedEnvelope));
  assert.match((await engine.loadBuildXml(oversizedEnvelope)).error, /2 MiB request limit/);
  assert.equal(engine.proc, null);
  assert.equal((await engine.close()).workerExited, true);
});

test('Wave 4: scratch profile survives until worker close; queued cancellation and shutdown drain are verified', async () => {
  const { EventEmitter } = require('node:events');
  const { PassThrough } = require('node:stream');
  const vm = require('node:vm');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-profile-fixture-'));
  const enginePath = path.join(__dirname, '..', 'overlay', 'pob-engine.js');
  const children = [];
  const fakeSpawn = (_program, _args, options) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.profile = options.env.POE2_WORKER_PROFILE;
    child.kill = () => { child.killed = true; };
    children.push(child);
    queueMicrotask(() => child.stdout.write('POB_JSON:{"event":"ready"}\n'));
    return child;
  };
  const fixtureModule = { exports: {} };
  const req = require('node:module').createRequire(enginePath);
  vm.runInNewContext(fs.readFileSync(enginePath, 'utf8'), {
    require(id) {
      if (id === 'child_process') return { spawn: fakeSpawn, execFile: () => {} };
      if (id === 'os') return { tmpdir: () => directory };
      return req(id);
    },
    module: fixtureModule, __dirname: path.dirname(enginePath), process, Buffer, setTimeout, clearTimeout,
  });
  const engine = new fixtureModule.exports.Pob2HeadlessEngine();
  engine.getAvailability = () => ({ available: true, pobDir: directory, headlessDir: directory });
  try {
    assert.equal((await engine.ensureStarted()).ok, true);
    assert.equal(children.length, 1);
    const child = children[0];
    assert.equal(fs.existsSync(path.join(child.profile, 'Builds')), true);
    assert.equal(fs.existsSync(child.profile), true);
    assert.notEqual(child.profile, directory);
    const job = engine.loadBuildXml(STORMWEAVER_XML);
    const queued = engine.runLabReport(STORMWEAVER_XML);
    await new Promise(resolve => setImmediate(resolve));
    const drained = engine.cancelActiveAndWait();
    assert.equal((await job).cancelled, true);
    assert.equal((await queued).cancelled, true);
    assert.equal(fs.existsSync(child.profile), true);
    child.emit('exit');
    assert.equal(fs.existsSync(child.profile), true);
    child.emit('close');
    assert.equal((await drained).workerExited, true);
    assert.equal(fs.existsSync(child.profile), false);
    assert.equal(children.length, 1);
    assert.equal((await engine.close()).ok, true);
    assert.equal((await engine.loadBuildXml(STORMWEAVER_XML)).cancelled, true);
  } finally {
    for (const child of children) child.emit('close');
    await engine.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('Wave 4: first-run PoB2 installation is refused before launching a worker', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-first-run-'));
  try {
    for (const file of ['Launch.lua', 'lua51.dll', 'Path of Building-PoE2.exe', 'first.run']) {
      fs.writeFileSync(path.join(directory, file), 'synthetic fixture');
    }
    const engine = new Pob2HeadlessEngine();
    await engine.setCustomDir(directory);
    assert.equal(engine.getAvailability().available, false);
    assert.match(engine.getAvailability().reason, /Complete the official PoB2 installation first/);
    assert.equal((await engine.loadBuildXml(STORMWEAVER_XML)).available, false);
    assert.equal(engine.proc, null);
    assert.equal((await engine.close()).workerExited, true);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('Wave 4: Build Advisor clears an old named build immediately and ignores late lookup responses', async () => {
  const vm = require('node:vm');
  const code = fs.readFileSync(path.join(__dirname, '..', 'overlay', 'renderer', 'build-advisor.js'), 'utf8');
  const window = {};
  const state = { autoCharacter: { name: 'Saved' }, clientConfig: {} };
  const requests = new Map();
  const summary = { innerHTML: '' };
  vm.runInNewContext(code, {
    window, document: { getElementById: id => id === 'build-char-summary' ? summary : null, querySelectorAll: () => [], addEventListener: () => {} },
    localStorage: { getItem: () => null }, setTimeout, clearTimeout, URL,
  });
  const advisor = window.createBuildAdvisor({
    state, api: { pobLoadBuild: name => new Promise(resolve => requests.set(name, resolve)) },
  });
  advisor.init();
  const flush = () => new Promise(resolve => setImmediate(resolve));
  requests.get('Saved')({ build: { characterName: 'Saved' } });
  await flush();
  assert.equal(window.POE2_BUILD_COACH_BRIDGE.getBuildInfo().characterName, 'Saved');
  state.autoCharacter = { name: 'Missing' };
  advisor.onCharacterChanged(state.autoCharacter);
  assert.equal(window.POE2_BUILD_COACH_BRIDGE.hasBuild(), false);
  state.autoCharacter = { name: 'New' };
  advisor.onCharacterChanged(state.autoCharacter);
  requests.get('New')({ build: { characterName: 'New' } });
  await flush();
  requests.get('Missing')({ build: null });
  await flush();
  assert.equal(window.POE2_BUILD_COACH_BRIDGE.getBuildInfo().characterName, 'New');
  state.autoCharacter = { name: 'Missing' };
  advisor.onCharacterChanged(state.autoCharacter);
  requests.get('Missing')({ build: { characterName: 'New' } });
  await flush();
  assert.equal(window.POE2_BUILD_COACH_BRIDGE.hasBuild(), false);
});

test('v1.3.4: Public UI Main-Skill Gate, Trade normalization & Live PoB2 multi-skill simulation', async (t) => {
  const uiSrc = fs.readFileSync(path.join(__dirname, '..', 'overlay', 'renderer', 'build-advisor.js'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(__dirname, '..', 'overlay', 'renderer', 'styles.css'), 'utf8');
  const srvSrc = fs.readFileSync(path.join(__dirname, '..', 'hub', 'server.js'), 'utf8');

  assert.match(uiSrc, /function updateMainSkillGate\(/);
  assert.match(uiSrc, /skill-lock-tooltip/);
  assert.match(uiSrc, /partitionItemListings\(item\?\.liveListings \|\| \[\], activeMode, 3\)/);
  assert.match(cssSrc, /\.skill-gate-locked\s*\{/);
  assert.match(srvSrc, /fitPlanToBudget\(plan,/);
  assert.match(srvSrc, /tradeSearchNote/);

  if (!findPobInstallDir()) {
    t.skip('Path of Building 2 not installed on this runner');
    return;
  }

  const engine = new PatientPob2Engine();
  try {
    const staffText = `Rarity: RARE\nOblivion Roar\nChiming Staff\n+4 to Level of all Spell Skills\n80% more Spell Damage\n22% increased Cast Speed`;
    const staffSim = await engine.simulateItem(STORMWEAVER_XML, {
      slot: 'Weapon 1',
      itemText: staffText,
      selectedSkillGroups: [1, 2, 3],
      waystoneTier: 't1-5',
    });
    assert.equal(staffSim.ok, true);
    assert.equal(staffSim.offhandCleared, true);
    assert.equal(staffSim.perSkill.length, 3);
    assert.ok(staffSim.perSkill.every((sk) => sk.dpsDeltaPct > 20));
  } finally {
    const closed = await engine.close();
    assert.equal(closed.workerExited, true);
    assert.equal(closed.profileRemoved, true);
  }
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { parsePobXml, buildUpgradeTradeQuery } = require('../hub/pob-parser');
const { Pob2Bridge, isPobAuthenticated } = require('../overlay/pob-bridge');
const { Pob2HeadlessEngine, findPobInstallDir } = require('../overlay/pob-engine');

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
  assert.equal(parsed.stats.combinedDps, 275);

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

test('v1.3.4: Public UI Main-Skill Gate, Trade normalization & Live PoB2 multi-skill simulation', async (t) => {
  const uiSrc = fs.readFileSync(path.join(__dirname, '..', 'overlay', 'renderer', 'build-advisor.js'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(__dirname, '..', 'overlay', 'renderer', 'styles.css'), 'utf8');
  const srvSrc = fs.readFileSync(path.join(__dirname, '..', 'hub', 'server.js'), 'utf8');

  assert.match(uiSrc, /function updateMainSkillGate\(/);
  assert.match(uiSrc, /skill-lock-tooltip/);
  assert.match(uiSrc, /partitionItemListings\(item\?\.liveListings \|\| \[\], activeMode, 3\)/);
  assert.match(cssSrc, /\.skill-gate-locked\s*\{/);
  assert.match(srvSrc, /normalizeShoppingItemPrice/);
  assert.match(srvSrc, /tradeSearchNote/);

  if (!findPobInstallDir()) {
    t.skip('Path of Building 2 not installed on this runner');
    return;
  }

  const engine = new Pob2HeadlessEngine();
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
    engine.stop();
  }
});

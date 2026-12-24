const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
require('./helpers/isolated-env');

const ROOT = path.join(__dirname, '..');
const { parsePobXml, summarizeBuildForAi, analyzeBuild, POB_PARSER_VERSION } = require(path.join(ROOT, 'hub', 'pob-parser'));
const { summarizeSavedBuild, sanitizeValue } = require(path.join(ROOT, 'overlay', 'diagnostic-log'));

test('v1.3.6 PoB2 item parser handles Implicits+Rune counting, Rune: None, Twice Corrupted/Mirrored, <ModRange/>, and preserves 37% Cast Speed', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="79" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="2">
    <PlayerStat stat="CombinedDPS" value="18500"/>
    <PlayerStat stat="TotalEHP" value="4200"/>
  </Build>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1">
        <Gem nameSpec="Spark" level="16" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: RARE
Doom Spire
Reaping Staff
Item Level: 76
Quality: 20
Sockets: S S
Rune: Storm Rune
Rune: None
Implicits: 2
Grants Skill: Level 14 Reap
{rune}Adds 1 to 28 Lightning Damage
+3 to Level of all Spell Skills
66% more Spell Damage
+82 to maximum Mana
+24 to Intelligence
18% increased Mana Regeneration Rate
37% increased Cast Speed
{disabled}+999 fake disabled
<ModRange id="1" range="0.5"/>
    </Item>
    <Item id="2">
Rarity: RARE
Locked Helm
Twig Circlet
Twice Corrupted
Implicits: 0
+40 to maximum Life
    </Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Helmet" itemId="2"/>
    </ItemSet>
  </Items>
</PathOfBuilding2>`;

  const build = parsePobXml(xml, { characterNameHint: 'TestCaster' });
  assert.equal(build.parserVersion, POB_PARSER_VERSION);
  const staff = build.equipped['Weapon 1'];
  assert.ok(!staff.mods.some((m) => m.includes('<ModRange')));
  assert.ok(!staff.mods.some((m) => m.includes('fake disabled')));
  assert.ok(staff.mods.includes('37% increased Cast Speed'));
  assert.deepEqual(staff.runes, ['Adds 1 to 28 Lightning Damage']);
  assert.equal(staff.openSlots, 0);
  assert.equal(build.equipped['Helmet'].corrupted, true);
  assert.equal(build.equipped['Helmet'].openSlots, 0);

  const analysis = analyzeBuild(build);
  const summary = summarizeBuildForAi(build, analysis, { primarySkills: ['Spark', 42], selectedSkillGroups: [1] });
  assert.ok(summary.includes('37% increased Cast Speed'));
  assert.ok(summary.includes('Socketed Runes/Cores: Adds 1 to 28 Lightning Damage'));
  assert.ok(summary.includes('Player-Selected Main Damage Skill(s): Spark'));
});

test('v1.3.6 diagnostic log strict typing, per-tier Support Gem badges/filter, in-place Shopper hydration, footer version & zero phone-home', () => {
  const sum = summarizeSavedBuild({
    characterName: 'TestCaster',
    ascendClassName: 'Stormweaver',
    rawXml: '<PathOfBuilding2>' + 'a'.repeat(120) + '</PathOfBuilding2>',
    skills: [{ index: 1, displayLabel: 'Spark', enabled: true, activeSkill: { name: 'Spark' }, supports: [{ name: 'Controlled Destruction' }] }],
    equipped: { 'Weapon 1': { name: 'Doom Spire', baseType: 'Reaping Staff', rarity: 'RARE', mods: ['37% increased Cast Speed'] } },
  });
  const san = sanitizeValue({ savedBuild: sum, rawXml: 'SECRET', hasRawXml: 'SMUGGLED', rawXmlLength: 'SMUGGLED' }, 0);
  assert.equal(san.rawXml, '[REDACTED:SET]');
  assert.equal(san.hasRawXml, '[REDACTED:SET]');
  assert.equal(san.rawXmlLength, '[REDACTED:SET]');
  assert.equal(san.savedBuild.hasRawXml, true);
  assert.deepEqual(san.savedBuild.skills[0].supports, ['Controlled Destruction']);
  assert.equal(san.savedBuild.equippedSlots.length, 1);

  const lua = fs.readFileSync(path.join(ROOT, 'overlay', 'pob-headless', 'pob_worker.lua'), 'utf8');
  const ba = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'build-advisor.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'index.html'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'app.js'), 'utf8');
  assert.match(lua, /tier\s*=\s*num\(gemData\.Tier,\s*0\)/);
  assert.ok(lua.includes('takeBalancedByTier(availableNow, 20, 8)'));
  assert.ok(ba.includes('updateSingleListingBadgeDom('));
  assert.ok(ba.includes('id="build-lab-tier-filter"'));
  assert.ok(html.includes('id="overlay-footer-version"'));
  assert.ok(app.includes("const footerVerEl = $('overlay-footer-version')"));
  assert.ok(!app.includes('POE2_REPORT_AUTO_ERROR ='), 'Public Edition MUST NEVER phone home');
});

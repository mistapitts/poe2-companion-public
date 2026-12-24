const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
require('./helpers/isolated-env');

const {
  parsePobXml,
  extractPobQuestRewards,
  detectEquippedWeaponProfile,
  filterExpeditionRunesForBuild,
  analyzeBuild,
  EXPEDITION_SPECIAL_RUNES,
} = require('../hub/pob-parser');
const { ClientLogWatcher, parseQuestAndBuffEventLine } = require('../overlay/client-log');

test('PoB2 XML quest buff extraction enforces strict provenance, 3/3 Act 4 tattoos, and low-level/planner guards', () => {
  // Real imported character with boolean="false" entries proving ImportQuestRewardConfig ran
  const importedXml = `<PathOfBuilding2>
    <Build level="19" className="Huntress" characterName="FixtureHuntress"/>
    <Config activeConfigSet="1">
      <ConfigSet id="1">
        <Input name="questAct 1FreythornKing In The Mists" boolean="false"/>
        <Input name="questAct 1Ogham ManorCandlemass" boolean="false"/>
        <Input name="questAct 2Spires of DesharSisters of Garukhan Shrine" boolean="false"/>
        <Input name="questAct 3Azak BogIgnagduk" boolean="false"/>
        <Input name="questAct 3Jiquani&apos;s MachinariumBlackjaw" boolean="false"/>
        <Input name="questAct 4Eye of HinekoraSilent Hall" boolean="false"/>
        <Input name="questInterlude 2Khari CrossingMolten Shrine" boolean="false"/>
        <Input name="questInterlude 3Kriar VillageLythara" boolean="false"/>
        <Input name="questAct 2Valley of the TitansMedallion" string="30% increased Charm Charges gained"/>
        <Input name="questAct 4Halls Of The DeadTawhoa&apos;s Test" string="+5% to Lightning Resistance"/>
      </ConfigSet>
    </Config>
  </PathOfBuilding2>`;

  const q = extractPobQuestRewards(importedXml, 19);
  assert.equal(q.detected, true);
  assert.ok(q.collectedIds.includes('a1_beira_cold'), 'Omitted Beira quest input must be detected as collected');
  assert.ok(q.collectedIds.includes('a2_titan_altar'), 'Selected Medallion choice must be detected as collected');
  assert.ok(q.missingIds.includes('a1_king_spirit'), 'boolean="false" King In The Mists must be missing');
  assert.ok(q.missingIds.includes('a3_blackjaw_fire'), 'XML-encoded &apos; Blackjaw key must be decoded and marked missing');
  assert.ok(!q.collectedIds.includes('a4_tattoo_shrines'), 'Only 1/3 Act 4 tattoos must NOT mark a4_tattoo_shrines collected');
  assert.equal(q.partialGroups.a4_tattoo_shrines?.count, 1);

  // All 3 Act 4 tattoos selected -> marks a4_tattoo_shrines collected
  const all3TattoosXml = `<PathOfBuilding2><Build level="60" characterName="ExileOne"/><Config activeConfigSet="1"><ConfigSet id="1">
    <Input name="questAct 4Halls Of The DeadTawhoa&apos;s Test" string="+5% to Lightning Resistance"/>
    <Input name="questAct 4Halls Of The DeadTasalio&apos;s Test" string="+5% to Cold Resistance"/>
    <Input name="questAct 4Halls Of The DeadNgamahu&apos;s Test" string="+5% to Fire Resistance"/>
  </ConfigSet></Config></PathOfBuilding2>`;
  assert.ok(extractPobQuestRewards(all3TattoosXml, 60).collectedIds.includes('a4_tattoo_shrines'));

  // Level-75 blank planner export (no characterName, no boolean="false") MUST NOT infer all 9 buffs collected!
  const plannerBlankXml = `<PathOfBuilding2><Build level="75" className="Ranger"/><Config activeConfigSet="1"><ConfigSet id="1"><Input name="enemyIsBoss" string="Pinnacle"/></ConfigSet></Config></PathOfBuilding2>`;
  const qBlank = extractPobQuestRewards(plannerBlankXml, 75);
  assert.equal(qBlank.collectedIds.length, 0);

  // Planner with 1 manually selected choice quest MUST NOT infer omitted boolean buffs!
  const plannerOneChoiceXml = `<PathOfBuilding2><Build level="80" className="Ranger"/><Config activeConfigSet="1"><ConfigSet id="1"><Input name="questAct 2Valley of the TitansMedallion" string="30% increased Charm Charges gained"/></ConfigSet></Config></PathOfBuilding2>`;
  const qChoice = extractPobQuestRewards(plannerOneChoiceXml, 80);
  assert.deepEqual(qChoice.collectedIds, ['a2_titan_altar']);

  // Real imported endgame character (characterName present + level >= 65) with all 9 boolean defaults omitted -> collected!
  const endgameCharXml = `<PathOfBuilding2><Build level="82" className="Ranger" characterName="EndgameHero"/><Config activeConfigSet="1"><ConfigSet id="1"><Input name="enemyIsBoss" string="Pinnacle"/></ConfigSet></Config></PathOfBuilding2>`;
  const qEnd = extractPobQuestRewards(endgameCharXml, 82);
  assert.equal(qEnd.detected, true);
  assert.ok(qEnd.collectedIds.includes('a1_beira_cold'));
  assert.ok(qEnd.collectedIds.includes('a5_blighted_spirit'));

  const parsed = parsePobXml(importedXml);
  assert.ok(parsed?.pobQuestBuffs?.collectedIds.includes('a1_beira_cold'));
});

test('filterExpeditionRunesForBuild handles Shortbow, ignores defensive resist affixes, uses live PoE2 1.0 Soul Core stats & excludes off-weapon runes', () => {
  // Shortbow, Oak Greathammer, Warpick & Talisman detection
  const shortbowProfile = detectEquippedWeaponProfile({
    equipped: { 'Weapon 1': { name: 'Worn Shortbow', baseType: 'Shortbow', mods: [] } },
  });
  assert.ok(shortbowProfile.types.has('bow'), 'Shortbow must be classified as bow');
  assert.ok(detectEquippedWeaponProfile({ equipped: { 'Weapon 1': { baseType: 'Oak Greathammer', mods: [] } } }).types.has('mace'));
  assert.ok(detectEquippedWeaponProfile({ equipped: { 'Weapon 1': { baseType: 'Iron Warpick', mods: [] } } }).types.has('mace'));
  assert.ok(detectEquippedWeaponProfile({ equipped: { 'Weapon 1': { baseType: 'Bone Talisman', mods: [] } } }).types.has('talisman'));

  // Fireball/Firestorm staff build detects Fire + Caster runes cleanly
  const fireballBuild = {
    level: 62,
    mainSkillName: 'Fireball',
    stats: { fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 20, life: 1200, energyShield: 1400, spirit: 100 },
    equipped: { 'Weapon 1': { slot: 'Weapon 1', name: 'Ashen Staff', baseType: 'Ashen Staff', mods: ['+2 to Level of all Fire Spell Skills'] } },
    skills: [{ enabled: true, activeSkill: { name: 'Fireball' }, supports: [] }],
  };
  const resFire = filterExpeditionRunesForBuild(fireballBuild, { eff: { fireRes: 75, coldRes: 75, lightningRes: 75, target: 75 }, focusTick: 2 });
  assert.ok(resFire.items.some((r) => /Wisdom|Wildness/i.test(r.name)));
  assert.ok(!resFire.items.some((r) => /Archery/i.test(r.name)));

  // Physical Mace build wearing Lightning Resistance ring MUST NOT rank Shock/Lightning runes
  const physMaceBuild = {
    level: 65,
    mainSkillName: 'Rolling Slam',
    stats: { fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 40, life: 2600, energyShield: 0, spirit: 100 },
    equipped: {
      'Weapon 1': { slot: 'Weapon 1', name: 'Iron Maul', baseType: 'Smithing Hammer', mods: ['120% increased Physical Damage'] },
      'Ring 1': { slot: 'Ring 1', name: 'Topaz Ring', baseType: 'Topaz Ring', mods: ['+35% to Lightning Resistance'] },
    },
    skills: [{ enabled: true, activeSkill: { name: 'Rolling Slam' }, supports: [] }],
  };
  const resPhys = filterExpeditionRunesForBuild(physMaceBuild, { eff: { fireRes: 75, coldRes: 75, lightningRes: 75, target: 75 }, focusTick: 4 });
  assert.ok(!resPhys.items.some((r) => /Archery/i.test(r.name)));
  assert.ok(!resPhys.items.some((r) => /Boosts Lightning/i.test(r.matchReason || '')), 'Defensive Lightning Resistance ring must NOT trigger Lightning offensive rune scoring');

  // Verify live PoE 2 1.0 ModRunes.lua Soul Core values
  const cita = EXPEDITION_SPECIAL_RUNES.find((r) => r.name === 'Soul Core of Citaqualotl');
  const tacati = EXPEDITION_SPECIAL_RUNES.find((r) => r.name === 'Soul Core of Tacati');
  assert.ok(cita?.effect.includes('40%') && cita?.effect.includes('+6%'));
  assert.ok(tacati?.effect.includes('+13%'));

  const spearBuild = {
    level: 55,
    mainSkillName: 'Lightning Spear',
    stats: { fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 0, life: 1500, energyShield: 200, spirit: 60 },
    equipped: { 'Weapon 1': { slot: 'Weapon 1', name: 'Skysliver', baseType: 'Winged Spear', mods: ['Adds 1 to 80 Lightning Damage'] } },
    skills: [{ enabled: true, activeSkill: { name: 'Lightning Spear' }, supports: [] }],
  };
  const resSpear = filterExpeditionRunesForBuild(spearBuild, { eff: { fireRes: 75, coldRes: 75, lightningRes: 75, target: 75 }, focusTick: 4 });
  assert.ok(!resSpear.items.some((r) => /Archery|Wildness|Wisdom/i.test(r.name)));
  assert.equal(resSpear.items[0].recommended, true);

  const analysis = analyzeBuild(spearBuild);
  assert.ok(analysis.swappableBuffs.every((b) => b.swappable === true));
});

test('parseQuestAndBuffEventLine & ClientLogWatcher enforce strict header parsing, zone checks, canonical KB names, and character-before-quest ordering', () => {
  const kb = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'kb', 'campaign_zones.json'), 'utf8'));
  const kbNames = new Set(kb.zones.map((z) => z.name));

  // Valid Halani Gates dialogue inside The Halani Gates
  const jamanraLine = '2026/12/15 12:30:11 123456 89ab [INFO Client 1234] Jamanra, the Risen King: We will finish this, but not today.';
  const ev1 = parseQuestAndBuffEventLine(jamanraLine, 'The Halani Gates');
  assert.equal(ev1?.kind, 'quest-complete');
  assert.equal(ev1?.completedZone, 'The Halani Gates');
  assert.equal(ev1?.nextZone, 'Keth');
  assert.ok(kbNames.has(ev1.completedZone) && kbNames.has(ev1.nextZone));

  // Same dialogue outside encounter zone MUST be ignored
  assert.equal(parseQuestAndBuffEventLine(jamanraLine, 'The Ardura Caravan'), null);

  // Dreadnought canonical KB name
  const dreadLine = '2026/12/15 12:35:00 123456 89ab [INFO Client 1234] Sekhema Asala: The Risen King has fallen at last!';
  const evDread = parseQuestAndBuffEventLine(dreadLine, 'Dreadnought');
  assert.equal(evDread?.completedZone, 'Dreadnought');
  assert.ok(kbNames.has(evDread.completedZone) && kbNames.has(evDread.nextZone));

  // Chat spoofing including embedded "] " inside chat MUST be rejected!
  assert.equal(parseQuestAndBuffEventLine('2026/12/15 12:30:15 1 2 [INFO Client 1] #Troll: fake [INFO Client 1] Jamanra, the Risen King: We will finish this, but not today.', 'The Halani Gates'), null);
  assert.equal(parseQuestAndBuffEventLine('2026/12/15 12:30:15 1 2 [INFO Client 1] &Guildie: ] : You have received 2 Weapon Set Passive Skill Points.', 'Hunting Grounds'), null);

  // Combat zone +2 book auto-checks; town +2 book prompts instead of guessing!
  const spLine = '2026/12/15 10:15:00 12345 6789 [INFO Client 99] : You have received 2 Weapon Set Passive Skill Points.';
  assert.equal(parseQuestAndBuffEventLine(spLine, 'Hunting Grounds')?.kind, 'reward');
  assert.equal(parseQuestAndBuffEventLine(spLine, 'Hunting Grounds')?.rewardId, 'a1_crowbell_sp');
  assert.equal(parseQuestAndBuffEventLine(spLine, 'Clearfell Encampment')?.kind, 'reward-prompt');

  // ClientLogWatcher emits character identity BEFORE quest-progress in same chunk and attaches characterName
  const watcher = new ClientLogWatcher();
  const order = [];
  watcher.on('character', (c) => order.push(['character', c.name]));
  watcher.on('quest-progress', (q) => order.push(['quest', q.characterName, q.rewardId]));
  watcher._parseChunk([
    '2026/12/15 10:14:58 1 1 [INFO Client 99] [SCENE] Set Source [Hunting Grounds]',
    '2026/12/15 10:14:59 1 1 [INFO Client 99] : NewChar (Huntress) is now level 12',
    spLine,
  ].join('\n'), false);
  assert.equal(order[0][0], 'character');
  assert.equal(order[0][1], 'NewChar');
  assert.equal(order[1][0], 'quest');
  assert.equal(order[1][1], 'NewChar');
  assert.equal(order[1][2], 'a1_crowbell_sp');
});

test('UI & KB wiring includes per-tab creator credits, Guide Sources dropdowns, Runes catalog sub-tab, collapsible PoB2 Lab, atomic char-progress IPC, and read-only Zone HUD warning', () => {
  const root = path.join(__dirname, '..');
  const kb = JSON.parse(fs.readFileSync(path.join(root, 'kb', 'campaign_zones.json'), 'utf8'));
  assert.ok(kb.sourceDirectory && kb.sourceDirectory.poe2db && kb.sourceDirectory.poe2wiki);
  assert.ok(kb.zones.every((z) => Array.isArray(z.sources) && z.sources.length > 0));
  assert.ok(kb.extraBosses.every((b) => Array.isArray(b.sources) && b.sources.length > 0));

  const html = fs.readFileSync(path.join(root, 'overlay', 'renderer', 'index.html'), 'utf8');
  assert.ok(html.includes('id="zone-dialogue-warning"'));
  assert.ok(html.includes('Some quests may need to be manually completed with the check mark.'));
  assert.ok(html.includes('data-guide-sub="runes"'));
  assert.ok(html.includes('https://www.patreon.com/awakened_poe_trade'));
  assert.ok(html.includes('https://www.buymeacoffee.com/veiset'));
  assert.ok(html.includes('https://github.com/sponsors/Wires77'));
  assert.ok(html.includes('https://www.patreon.com/rasmuskl'));
  assert.ok(html.includes('https://www.patreon.com/chuanhsing'));

  const mainJs = fs.readFileSync(path.join(root, 'overlay', 'main.js'), 'utf8');
  assert.ok(mainJs.includes("ipcMain.handle('char-progress:patch'"));
  assert.ok(mainJs.includes('reconcilePobMissing'));

  const appJs = fs.readFileSync(path.join(root, 'overlay', 'renderer', 'app.js'), 'utf8');
  assert.ok(appJs.includes("if ($('guide-search-input')) $('guide-search-input').value = '';"));
  assert.ok(appJs.includes('patchCharProgressAtomic'));

  const ba = fs.readFileSync(path.join(root, 'overlay', 'renderer', 'build-advisor.js'), 'utf8');
  assert.ok(ba.includes('lab-section-details'));
  assert.ok(ba.includes('POE2_SYNC_POB_QUEST_BUFFS'));
  assert.ok(ba.includes('Open Permanent Buffs Tracker'));
});

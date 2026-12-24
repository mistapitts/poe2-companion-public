const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/isolated-env');
const {
  isSafeTownOrHideout,
  detectPoe2PausedFromOcrText,
  detectPoe2LeftPanelFromOcrText,
} = require('../overlay/pause-guard');

test('isSafeTownOrHideout recognizes PoE2 towns and hideouts but never combat zones', () => {
  assert.equal(isSafeTownOrHideout('Clearfell Encampment'), true);
  assert.equal(isSafeTownOrHideout('The Ardura Caravan'), true);
  assert.equal(isSafeTownOrHideout('Kingsmarch'), true);
  assert.equal(isSafeTownOrHideout('The Hideaway'), true);
  assert.equal(isSafeTownOrHideout('All That Remains'), true);
  assert.equal(isSafeTownOrHideout('Felled Hideout', 'HideoutFelled'), true);
  assert.equal(isSafeTownOrHideout('Dreadnought Hideout', 'HideoutDreadnought'), true);

  assert.equal(isSafeTownOrHideout('The Red Vale'), false);
  assert.equal(isSafeTownOrHideout('The Cisterns'), false);
  assert.equal(isSafeTownOrHideout('Square of the Saviour'), false);
  assert.equal(isSafeTownOrHideout('Nexus of Nightmare'), false);
  assert.equal(isSafeTownOrHideout('The Jade Isles'), false);
  assert.equal(isSafeTownOrHideout(''), false);
});

test('detectPoe2PausedFromOcrText detects Escape Menu, Passive Tree, and Atlas Tree without false positives', () => {
  assert.equal(detectPoe2PausedFromOcrText('GAME PAUSED RESUME OPTIONS CHARACTER SELECTION EXIT TO LOG IN').paused, true);
  assert.equal(detectPoe2PausedFromOcrText('RESUME RETURN TO CHECKPOINT OPTIONS EXIT PATH OF EXILE').paused, true);
  assert.equal(detectPoe2PausedFromOcrText('PASSIVE SKILLS 42 Points Available Weapon Set 1').paused, true);
  assert.equal(detectPoe2PausedFromOcrText('ATLAS PASSIVE TREE 18/40').paused, true);

  // Normal combat / item tooltips must NOT trigger already-paused
  assert.equal(detectPoe2PausedFromOcrText('Waystone Tier 15 Area contains 2 additional Rare Monsters').paused, false);
  assert.equal(detectPoe2PausedFromOcrText('Lumerius, the Saviour 82% Life').paused, false);
  assert.equal(detectPoe2PausedFromOcrText('Options for crafting your bow').paused, false);
  assert.equal(detectPoe2PausedFromOcrText('').paused, false);
});

test('detectPoe2LeftPanelFromOcrText detects Stash, Vendor, World Map, Character Sheet, Skills & Social without gameplay false positives', () => {
  assert.equal(detectPoe2LeftPanelFromOcrText('STASH Currency Dump MAPS INVENTORY 42,100 Gold').open, true);
  assert.equal(detectPoe2LeftPanelFromOcrText('INVENTORY Equip items').open, true);
  assert.equal(detectPoe2LeftPanelFromOcrText('WORLD ACT 1 QUESTS CEMETERY OF THE ETERNALS SHOW POINTS OF INTEREST').open, true);
  assert.equal(detectPoe2LeftPanelFromOcrText('CHARACTER STRENGTH 84 DEXTERITY 42 INTELLIGENCE 31 ARMOUR 620 EVASION 210').open, true);
  assert.equal(detectPoe2LeftPanelFromOcrText('PURCHASE ITEMS Renly Gold 12,400').open, true);
  assert.equal(detectPoe2LeftPanelFromOcrText('SKILL GEMS Lightning Spear DPS 1420').open, true);
  assert.equal(detectPoe2LeftPanelFromOcrText('SOCIAL FRIENDS PARTY GUILD').open, true);

  // Normal gameplay, town chat & our own Zone Guide text must NOT trigger auto-minimize!
  assert.equal(
    detectPoe2LeftPanelFromOcrText(
      'ACT 1 The Red Vale YOUR CURRENT QUEST (ACT 1 CEMETERY OF THE ETERNALS) BOSS TIPS THE RUST KING stack Fire Resistance CHECKPOINT WAYPOINT'
    ).open,
    false
  );
  assert.equal(detectPoe2LeftPanelFromOcrText('Treacherous Ground Find the entrance to the Grim Tangle in the Grelwood').open, false);
  assert.equal(detectPoe2LeftPanelFromOcrText('').open, false);
});

test('WinRT recognizes the open passive tree alongside combat dialogue', () => {
  const rows = ['PASSI SKILLS', '+ SKILL POItQTS:', 'Weapon Set:', '10 (10)', '10 (10)',
    'ASCENDANCY POINTS: O', 'p Search here', 'Slimy bastard!'];
  assert.deepEqual(detectPoe2PausedFromOcrText(rows.join('\n')), { paused: true, reason: 'passive-tree' });
});

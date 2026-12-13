const test = require('node:test');
const assert = require('node:assert/strict');
const { isSafeTownOrHideout, detectPoe2PausedFromOcrText } = require('../overlay/pause-guard');

test('isSafeTownOrHideout recognizes PoE2 towns and hideouts but never combat zones', () => {
  assert.equal(isSafeTownOrHideout('Clearfell Encampment'), true);
  assert.equal(isSafeTownOrHideout('The Hideaway'), true);
  assert.equal(isSafeTownOrHideout('Felled Hideout'), true);
  assert.equal(isSafeTownOrHideout('The Red Vale'), false);
  assert.equal(isSafeTownOrHideout('Nexus of Nightmare'), false);
});

test('detectPoe2PausedFromOcrText detects PoE2 pause screens without false positives', () => {
  assert.equal(detectPoe2PausedFromOcrText('GAME PAUSED RESUME OPTIONS EXIT TO LOG IN').paused, true);
  assert.equal(detectPoe2PausedFromOcrText('RESUME RETURN TO CHECKPOINT OPTIONS').paused, true);
  assert.equal(detectPoe2PausedFromOcrText('PASSIVE SKILLS 24 Points').paused, true);
  assert.equal(detectPoe2PausedFromOcrText('Waystone Tier 15 Rare Monsters').paused, false);
});

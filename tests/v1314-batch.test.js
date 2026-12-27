'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
require('./helpers/isolated-env');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const { scoreWhisperPriceFixRisk, toExaltedEquivalent } = require(path.join(ROOT, 'hub', 'trade.js'));
const { resolveTradeStatusOption, buildUpgradeTradeQuery, buildTradeSearchUrl } = require(path.join(ROOT, 'hub', 'pob-parser.js'));
const { sanitizePoe2ItemTextForPob } = require(path.join(ROOT, 'overlay', 'pob-engine.js'));

test('Whisper listings have a factual Instant Buyout comparison, not a seller accusation', () => {
  const row = (accountName, amount, isInstantBuyout) => ({ accountName, amount, currency: 'exalted', isInstantBuyout, ...(isInstantBuyout ? { goldFee: 12000 } : {}) });
  const listings = [row('one', 10, false), row('two', 35, false), row('three', 30, true), row('four', 30, true), row('five', 35, true)];
  scoreWhisperPriceFixRisk(listings);
  assert.match(listings[0].priceFixRisk.label, /Below 40% of instant buyout.*not counted/);
  assert.deepEqual([listings[0].priceFixRisk.belowInstantBuyout, listings[0].priceFixRisk.anchorEx], [true, 30]);
  assert.equal(Object.hasOwn(listings[0].priceFixRisk, 'score'), false);
  assert.equal(listings[1].priceFixRisk.belowInstantBuyout, false);
  for (const row of listings.slice(2)) {
    assert.equal(row.priceFixRisk, null);
    assert.equal(row.goldFee, 12000);
  }
  assert.equal(listings[2].supplyNote, '2 sellers at this price');
  assert.equal(listings[3].supplyNote, '2 sellers at this price');
  const whispers = [row('one', 10, false), row('two', 35, false)];
  scoreWhisperPriceFixRisk(whispers, { marketAnchorEx: 30 });
  assert.ok(whispers.every(({ priceFixRisk }) => priceFixRisk === null));
  assert.equal(toExaltedEquivalent(2, 'divine', 90), 180);
  assert.equal(toExaltedEquivalent(10, 'chaos', 90, { 'chaos orb': 3.5 }), 35);
});

test('v1.3.14 Trade Purchase Type Filter & Trade Item Sanitizer', () => {
  assert.equal(resolveTradeStatusOption('instant'), 'securable');
  assert.equal(resolveTradeStatusOption('whisper'), 'online');
  assert.equal(resolveTradeStatusOption('both'), 'available');

  const qInstant = buildUpgradeTradeQuery({ category: 'armour.boots', targetStats: ['+25% Movement Speed'], tradeMode: 'instant' });
  assert.equal(qInstant.query.status.option, 'securable');

  const urlInstant = buildTradeSearchUrl({ league: 'Conquerors of Wraeclast', category: 'armour.boots', targetStats: ['+25% Movement Speed'], tradeMode: 'instant' });
  const token = urlInstant.split('/').pop();
  const decoded = JSON.parse(zlib.gunzipSync(Buffer.from(token, 'base64url')).toString('utf8'));
  assert.equal(decoded.status.option, 'securable');

  const dirty = [
    'Rarity: Rare',
    'Storm Fang',
    'Winged Spear',
    '--------',
    '{ Prefix Modifier "Electrifying" (Tier: 2) — Damage, Lightning }',
    'Adds 12(10-15) to 98(85-102) Lightning Damage',
    'Note: ~b/o 15 exalted',
  ].join('\n');
  const clean = sanitizePoe2ItemTextForPob(dirty);
  assert.ok(clean.includes('{ Prefix Modifier') && !clean.includes('Note: ~b/o'));
  assert.ok(clean.includes('Adds 12 to 98 Lightning Damage'));
});

test('v1.3.14 UI, Shopper dropdowns, Resistance fix, Boss HUD hint, External Snip & fetch-more route', () => {
  const html = read('overlay/renderer/index.html');
  assert.equal((html.match(/id="beta-feedback-strip"/g) || []).length, 1);
  assert.ok(html.includes('id="beta-feedback-jump-btn"') && html.includes('Feedback &amp; Bugs (GitHub)'));
  assert.ok(html.includes('Where can I get free AI keys to use?') && html.includes('id="tut-ai-setup-box"'));
  assert.ok(html.includes('Settings for Shopping &amp; Build Coaching'));
  assert.ok(html.includes('id="build-trade-mode-select"'));
  assert.ok(!html.includes('Upgrade Shopper (A/B/C/D)'));
  assert.ok(html.includes('class="shopper-options-legend"'));

  const ba = read('overlay/renderer/build-advisor.js');
  assert.ok(ba.includes('detectCampaignContext') && ba.includes('ziggurat refuge') && ba.includes('doesLevelChangeAffectPob'));
  assert.ok(ba.includes('partitionItemListings') && ba.includes('more-listings-details') && ba.includes('simulateExtraListingsInLocalPob'));
  assert.ok(ba.includes("const orderedKeys = ['A', 'B', 'C', 'D']") && ba.includes('build-option-secondary'));

  const lua = read('overlay/pob-headless/pob_worker.lua');
  assert.ok(lua.includes('Res -%d%% (%d%% → %d%%)') && lua.includes('Chaos Res -%d%%') && lua.includes('manaDelta') && lua.includes('unrecognizedMods'));

  const mainJs = read('overlay/main.js');
  assert.ok(mainJs.includes('isExternalSnipToolTitle') && mainJs.includes('adobe express') && mainJs.includes('allowProcessProbe'));

  const appJs = read('overlay/renderer/app.js');
  assert.ok(appJs.includes('Click to see tips') && appJs.includes('boss-hud-click-hint'));
  assert.ok(appJs.includes('priceFixRisk') && appJs.includes('belowInstantBuyout') && appJs.includes('Below 40% of instant buyout'));
  assert.doesNotMatch(appJs, /chance this Whisper-Only listing is price fixing/);
  assert.ok(appJs.includes('tut-copy-agent-prompt-btn') && appJs.includes('free-ai-key-link'));

  const serverJs = read('hub/server.js');
  assert.ok(serverJs.includes("app.post('/api/trade/fetch-more', requireLocalTokenIfSet"));
});

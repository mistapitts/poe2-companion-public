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

test('v1.3.14 Price-Fixing Risk Engine: scores Whisper-Only price fixers high & spares Instant Buyouts and fair listings', () => {
  const now = Date.now();
  const hoursAgo = (h) => new Date(now - h * 3600 * 1000).toISOString();
  const minsAgo = (m) => new Date(now - m * 60 * 1000).toISOString();

  const peerListings = [
    { amount: 10, currency: 'exalted', seller: 'FixerBot99', indexed: hoursAgo(7), isInstantBuyout: false, onlineStatus: 'dnd', corrupted: false },
    { amount: 11, currency: 'exalted', seller: 'FixerBot99', indexed: hoursAgo(6), isInstantBuyout: false, onlineStatus: 'dnd', corrupted: false },
    { amount: 12, currency: 'exalted', seller: 'FixerBot99', indexed: hoursAgo(5), isInstantBuyout: false, onlineStatus: 'dnd', corrupted: false },
    { amount: 30, currency: 'exalted', seller: 'LegitMerchantA', indexed: minsAgo(25), isInstantBuyout: true, goldFee: 12000, onlineStatus: 'online', corrupted: false },
    { amount: 32, currency: 'exalted', seller: 'LegitMerchantB', indexed: minsAgo(40), isInstantBuyout: true, goldFee: 12000, onlineStatus: 'online', corrupted: false },
    { amount: 34, currency: 'exalted', seller: 'LegitMerchantC', indexed: hoursAgo(2), isInstantBuyout: true, goldFee: 12000, onlineStatus: 'online', corrupted: false },
    { amount: 35, currency: 'exalted', seller: 'FairWhisperUser', indexed: minsAgo(15), isInstantBuyout: false, onlineStatus: 'online', corrupted: false },
    { amount: 36, currency: 'exalted', seller: 'LegitMerchantD', indexed: hoursAgo(3), isInstantBuyout: true, goldFee: 12000, onlineStatus: 'online', corrupted: false },
  ];

  scoreWhisperPriceFixRisk(peerListings, { divineExaltedRate: 80, nowMs: now });
  const fixerRisk = peerListings[0].priceFixRisk;
  assert.ok(fixerRisk && fixerRisk.score >= 70 && fixerRisk.likelyFixed === true && fixerRisk.level === 'high');

  const buyoutRisk = peerListings[3].priceFixRisk;
  assert.equal(buyoutRisk, null);

  const fairRisk = peerListings[6].priceFixRisk;
  assert.ok(fairRisk && fairRisk.score <= 30 && fairRisk.likelyFixed === false);

  const freshBargain = { amount: 24, currency: 'exalted', seller: 'QuickSeller', indexed: minsAgo(2), isInstantBuyout: false, onlineStatus: 'online', corrupted: false };
  const freshSet = [freshBargain, ...peerListings.slice(3).map((x) => ({ ...x }))];
  scoreWhisperPriceFixRisk(freshSet, { divineExaltedRate: 80, nowMs: now });
  const freshRisk = freshSet[0].priceFixRisk;
  assert.ok(freshRisk && freshRisk.likelyFixed === false);

  assert.equal(toExaltedEquivalent(2, 'divine', 90), 180);
  assert.equal(toExaltedEquivalent(10, 'chaos', 90, { 'chaos orb': 3.5 }), 35);

  const smallMarket = [
    { amount: 50, currency: 'exalted', seller: 'SellerA', indexed: hoursAgo(26), isInstantBuyout: false, onlineStatus: 'online', corrupted: false },
    { amount: 55, currency: 'exalted', seller: 'SellerB', indexed: hoursAgo(26), isInstantBuyout: false, onlineStatus: 'online', corrupted: false },
    { amount: 500, currency: 'exalted', seller: 'OutlierC', indexed: hoursAgo(26), isInstantBuyout: false, onlineStatus: 'online', corrupted: false },
  ];
  scoreWhisperPriceFixRisk(smallMarket, { divineExaltedRate: 80, nowMs: now });
  assert.equal(smallMarket[0].priceFixRisk.likelyFixed, false);
  assert.equal(smallMarket[1].priceFixRisk.likelyFixed, false);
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
  assert.ok(appJs.includes('priceFixRisk') && appJs.includes('pricefix-pill'));
  assert.ok(appJs.includes('tut-copy-agent-prompt-btn') && appJs.includes('free-ai-key-link'));

  const serverJs = read('hub/server.js');
  assert.ok(serverJs.includes("app.post('/api/trade/fetch-more', requireLocalTokenIfSet"));
});

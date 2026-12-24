'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
require('./helpers/isolated-env');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('v1.3.8 UI: Build Advisor renames card to Settings for Shopping with slider & Shop button inside', () => {
  const html = read('overlay/renderer/index.html');
  assert.match(html, /<div class="build-rail-title">Settings for Shopping &amp; Build Coaching<\/div>/);
  assert.doesNotMatch(html, /Build Setup &amp; Priority/);
  assert.doesNotMatch(html, /class="build-focus-bar-horiz"/);

  const cardStart = html.indexOf('<div class="build-rail-title">Settings for Shopping &amp; Build Coaching</div>');
  const snapshotStart = html.indexOf('<div class="build-rail-title">Character Snapshot</div>');
  assert.ok(cardStart > 0 && snapshotStart > cardStart);
  const shoppingCard = html.slice(cardStart, snapshotStart);
  assert.match(shoppingCard, /id="build-slider-auto-chk"/);
  assert.match(shoppingCard, /id="build-focus-slider"/);
  assert.match(shoppingCard, /id="build-generate-btn"/);
  const pkg = JSON.parse(read('package.json'));
  assert.ok(html.includes(`PoE2 Companion v${pkg.version}`));
});

test('v1.3.8 Perf: Ctrl+D skips blocking 1080p Ritual OCR, timeout-safe pause check & verified FindWindow fast-path', () => {
  const mainJs = read('overlay/main.js');
  const priceCheckFn = mainJs.match(/async function triggerPriceCheck\([\s\S]*?\n\}/);
  assert.ok(priceCheckFn, 'Expected triggerPriceCheck function');
  assert.doesNotMatch(priceCheckFn[0], /captureCursorRegionOcr\(/, 'triggerPriceCheck must not block empty Ctrl+D with 1080p OCR');
  assert.match(priceCheckFn[0], /const identity = await winInput\.getForegroundPoe2Identity\(\)/);
  assert.match(priceCheckFn[0], /identity\s*\? await captureItemFromCursor\('price', identity(?:, [^)]+)?\)\s*:/);
  assert.match(priceCheckFn[0], /maybePausePoe2BeforeOpening\(\{\s*expectedIdentity:\s*identity\s*\}\)/);
  assert.match(mainJs, /if \(!identity \|\| await winInput\.getForegroundPoe2Identity\(\) !== identity\)/);
  assert.match(mainJs, /if \(ocrText === null \|\| !String\(ocrText\)\.trim\(\)\) return 'unknown';/);
  assert.match(mainJs, /if \(pauseState !== false\) return \{ paused: false, inSafeZone, reason: 'ocr-uncertain' \}/);
  assert.match(mainJs, /winInput\.sendPauseKey\(cfg\.pauseKey \|\| 'esc', identity, frame\.menuVersion\)/);
  assert.match(mainJs, /paused: false, inSafeZone, reason: 'pause-dispatched-unconfirmed'/);

  const cs = read('overlay/win-helper/Poe2WinHelper.cs');
  assert.match(cs, /extern IntPtr FindWindow\(/);
  assert.match(cs, /Native\.FindWindow\(null,\s*"Path of Exile 2"\)/);
  assert.match(cs, /PathOfExile/);
  assert.match(cs, /WaitForClipboardSequenceChange\(seqBefore,\s*280\)/);
});

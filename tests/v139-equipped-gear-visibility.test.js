'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
require('./helpers/isolated-env');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('v1.3.9 Equipped Gear Visibility: Build Coach peek uses build.equipped (not equippedItems) & Character Snapshot has Equipped Gear dropdown', () => {
  const ba = read('overlay/renderer/build-advisor.js');
  assert.doesNotMatch(ba, /\bequippedItems\b/, 'build-advisor.js must never read nonexistent equippedItems property');
  assert.match(ba, /Object\.entries\(bState\.build\.equipped \|\| \{\}\)/);
  assert.match(ba, /\$\('build-gear-strip'\)/);
  assert.match(ba, /\$\('build-gear-count'\)/);
  assert.match(ba, /build-gear-empty-warn/);

  const pkg = JSON.parse(read('package.json'));
  const html = read('overlay/renderer/index.html');
  assert.match(html, /id="build-gear-details"/);
  assert.match(html, /id="build-gear-count"/);
  assert.match(html, /id="build-gear-strip"/);
  assert.ok(html.includes(`PoE2 Companion v${pkg.version}`), 'footer version must match package.json');

  const bridge = read('overlay/pob-bridge.js');
  assert.match(bridge, /const gearCount = Object\.values\(build\.equipped \|\| \{\}\)/);
  assert.match(bridge, /0 gear slots/);
});

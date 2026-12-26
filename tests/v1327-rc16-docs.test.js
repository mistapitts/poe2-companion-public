'use strict';

// What the README and the Privacy Notice promise, checked against the real app. See helpers/main-app.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
require('./helpers/isolated-env');

const { makePng, startMainApp } = require('./helpers/main-app');
const { enter, login, logText } = require('./helpers/renderer-page');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const README = read('README.md');
const PRIVACY = read('docs/PRIVACY_NOTICE.md');
const GAME = 'Path of Exile 2';

const pausePictures = () => fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith(`poe2-pause-check-${process.pid}-`));

test('RC16 the README names the keys the app really uses, with and without WASD', async (t) => {
  const rows = [...README.matchAll(/^\| `([^`]+)`(?: \*\(auto-switches to `([^`]+)` with WASD\)\*)? \|/gm)].map(([, key, wasd]) => [key.replace(/ /g, ''), wasd || '']);
  const documented = new Map(rows);
  const keysFor = async (config) => (await (await startMainApp(t, { config })).invoke('overlay:get-client-config')).effectiveHotkeyDisplays;
  const standard = await keysFor({});
  const wasd = await startMainApp(t, { rendererReady: false });
  const ini = path.join(wasd.dir, 'documents', 'My Games', 'Path of Exile 2', 'poe2_production_Config.ini');
  fs.mkdirSync(path.dirname(ini), { recursive: true });
  fs.writeFileSync(ini, '[ACTION_KEYS]\nuser_input_mode=wasd\n');
  wasd.send('overlay:renderer-ready');
  const walking = (await wasd.invoke('overlay:get-client-config')).effectiveHotkeyDisplays;
  for (const action of ['priceCheck', 'itemAsk', 'screenAsk', 'bothAsk']) {
    assert.equal(documented.get(standard[action]), walking[action], `${action}: ${standard[action]} becomes ${walking[action]} with WASD`);
  }
  for (const action of ['drawer', 'connectedZones', 'editHud']) assert.equal(documented.get(standard[action]), '', action);
});

test('RC16 the README says which game language the app can read', () => {
  assert.match(README, /You need Windows 10 or 11 and Path of Exile 2 set to English/);
});

test('RC16 the Privacy Notice describes the picture that Auto-Pause takes, and it is gone right after the check', async (t) => {
  const paragraph = PRIVACY.split('\n').find((line) => /^- Auto-Pause needs a picture/.test(line));
  for (const promise of [/once you have allowed screenshots/i, /outside of town takes one picture/, /reads it on your computer/, /never sent anywhere/, /deleted right after the check/, /Turning off Auto-Pause or turning on Slim Mode stops/]) {
    assert.match(paragraph, promise);
  }
  assert.doesNotMatch(PRIVACY, /installation manifest/, 'The app no longer reads one');

  const openIn = async (config) => {
    const app = await startMainApp(t, { config: { autoPauseOnOpen: true, jitSeen: { screenCapture: true }, ...config }, clientLog: logText(...login('Hero'), enter('Clearfell')) });
    const seen = { legacyPictures: 0, existed: null };
    app.winInput.captureForegroundPoe2Frame = async () => {
      seen.legacyPictures += 1;
      return { ok: true, dataUrl: `data:image/png;base64,${makePng(192, 108).toString('base64')}` };
    };
    const readText = app.winInput.ocrImageFile.bind(app.winInput);
    app.winInput.ocrImageFile = (file, ...rest) => {
      seen.existed = fs.existsSync(file);
      return readText(file, ...rest);
    };
    app.helper.foreground = GAME;
    await app.pollFocus();
    await app.hotkeys.get('Alt+H')();
    const inMemoryPictures = app.helper.sent('CAPTURE_PAUSE_OCR').length;
    return { pictures: seen.legacyPictures + inMemoryPictures, existed: seen.legacyPictures ? seen.existed : (inMemoryPictures ? false : null), left: pausePictures() };
  };
  const one = await openIn({});
  assert.equal(one.pictures, 1);
  assert.deepEqual(one.left, []);
  assert.ok(one.existed === false || one.existed === true, `expected in-memory (false) or deleted temp file (true), got ${one.existed}`);
  const none = { pictures: 0, existed: null, left: [] };
  assert.deepEqual(await openIn({ autoPauseOnOpen: false }), none);
  assert.deepEqual(await openIn({ slimMode: true }), none);
  assert.deepEqual(await openIn({ jitSeen: { screenCapture: false } }), none, 'Nothing is captured before the player has allowed it');
});

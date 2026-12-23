'use strict';

// Features with one half in the main process or the hub and the other half in the window. The other RC16 tests of the
// window play the first half themselves; here a key press in the game goes through the whole app to the text on screen.

const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/isolated-env');

const { bringToFront, movePlayerWithWasd, showInGame } = require('./helpers/main-app');
const { WITH_AI, enter, levelUp, logLine, logText, login, openHero, openPage, pobCode, savedBuild } = require('./helpers/renderer-page');

const GAME = 'Path of Exile 2';
const BROWSER = 'Example - Mozilla Firefox';
const PRICE_CHECK = 'CommandOrControl+D';

const tab = (page, name) => page.click(`.tab-btn[data-tab="${name}"]`);
const inClearfell = (extra = []) => ({ clientLog: logText(login(), enter('Clearfell'), levelUp('Hero', 12), ...extra) });
const lastToast = (page) => page.toasts.at(-1)?.join(': ') || '';

/** The player presses a hotkey in the game, and the window opens. */
async function pressInGame(page, key) {
  await bringToFront(page.app, GAME);
  await page.app.hotkeys.get(key)();
  await page.idle();
}

// ------------------------------------------------------------------------------------------------------------
// The warning that the game goes on
// ------------------------------------------------------------------------------------------------------------
const warning = (page) => page.text('not-paused-warning-banner');

test('RC16 a window that was opened in town warns once the character has left it', async (t) => {
  const page = await openPage(t, { clientLog: logText(login(), enter('Clearfell Encampment'), levelUp('Hero', 12)) });
  showInGame(page.app);
  await pressInGame(page, PRICE_CHECK);
  assert.equal(warning(page), '');
  await page.app.gameLogs(enter('Clearfell'));
  await page.idle();
  assert.match(warning(page), /GAME NOT PAUSED/, 'RC15 kept quiet');
  await page.app.gameLogs(enter('Clearfell Encampment'));
  await page.idle();
  assert.equal(warning(page), '');
});

test('RC16 a new player reads why the game goes on, allows Auto-Pause there, and it works from the next key press', async (t) => {
  const page = await openPage(t, { config: { jitSeen: {} }, ...inClearfell() });
  const { app } = page;
  showInGame(app);
  app.answerQuestion = () => ({ response: 0 });
  await pressInGame(page, PRICE_CHECK);
  assert.match(warning(page), /Auto-Pause has to look at the game window first/);
  assert.deepEqual([app.questions.length, app.helper.sent('PAUSE').length], [0, 0]);
  await page.click('allow-screen-capture-btn');
  assert.equal(app.questions.length, 1);
  assert.match(warning(page), /Auto-Pause works from the next time you open this window/);
  await pressInGame(page, PRICE_CHECK);
  assert.match(warning(page), /PAUSE NOT CONFIRMED/);
  assert.equal(app.helper.sent('PAUSE').length, 1);
});

test('RC16 the warning tells an open panel, a paused game and a game in another language apart', async (t) => {
  const page = await openPage(t, inClearfell());
  for (const [screen, text, presses] of [
    ['INVENTORY\nCosmetics\n1,234 Gold', /A game panel such as your inventory or stash is open/, 0],
    ['RESUME GAME\nOPTIONS\nEXIT TO CHARACTER SELECTION', /^$/, 0],
    ['Life 1200 / 1200', /PAUSE NOT CONFIRMED/, 1],
  ]) {
    showInGame(page.app, { screen });
    await pressInGame(page, PRICE_CHECK);
    assert.match(warning(page), text, screen);
    assert.equal(page.app.helper.sent('PAUSE').length, presses, screen);
  }
});

test('RC16 a player whose game is not in English is told so, by the log and by the item', async (t) => {
  const page = await openPage(t, inClearfell());
  await bringToFront(page.app, GAME);
  await page.app.gameLogs(logLine(': Hero (Zauberin) ist jetzt Stufe 13'));
  await page.idle();
  assert.match(lastToast(page), /Path of Exile 2 Is Not Set to English/);
  showInGame(page.app, { item: 'Gegenstandsklasse: Helme\nSeltenheit: Selten\nNeue Krone\nEiserne Krone\n--------\nRüstung: 40\n--------\nGegenstandsstufe: 80\n--------\n+90 zu maximalem Leben' });
  await pressInGame(page, PRICE_CHECK);
  assert.match(lastToast(page), /Item Copy Failed: PoE2 Companion can only read the English game/, 'RC15 blamed the cursor');
  assert.match(warning(page), /Auto-Pause can only read the English game/);
});

// ------------------------------------------------------------------------------------------------------------
// Hotkeys
// ------------------------------------------------------------------------------------------------------------
test('RC16 the keys on screen are the keys that work, also for a player who moves with WASD', async (t) => {
  const page = await openPage(t, { ...inClearfell(), beforeOpen: movePlayerWithWasd });
  const { app } = page;
  showInGame(app);
  await pressInGame(page, 'F9');
  assert.match(page.toasts.flat().join(' '), /From now on: Price Check F2, Ask Item F9, Ask Screen F10, Ask Both F11/);
  const named = () => ['F9', 'Alt+Q', 'Alt+G'].filter((key) => page.text('tab-ask').includes(key));
  assert.deepEqual(named(), ['F9']);

  // README: Settings can give each of the three Ask actions its own key.
  await tab(page, 'settings');
  await page.choose('set-item-ask-hotkey', 'Alt+G');
  await page.click('save-client-settings-btn');
  await bringToFront(app, GAME);
  assert.deepEqual([app.hotkeys.has('Alt+G'), app.hotkeys.has('F9'), app.hotkeys.has('F10')], [true, false, true]);
  await pressInGame(page, 'Alt+G');
  assert.deepEqual(named(), ['Alt+G']);
});

test('RC16 a key that another program has is named in Settings until it works', async (t) => {
  const page = await openPage(t, { ...inClearfell(), beforeOpen: (starting) => starting.hotkeysOfOthers.add('Alt+Q') });
  const { app } = page;
  await bringToFront(app, GAME);
  await page.idle();
  assert.match(lastToast(page), /Hotkey Problem.*Alt\+Q \(Ask Item\) is already used by another program/);
  await page.receive('overlay:open-drawer', { tab: 'settings' });
  assert.match(page.text('hotkey-problems'), /Alt\+Q \(Ask Item\)/);
  app.hotkeysOfOthers.clear();
  await bringToFront(app, BROWSER);
  await bringToFront(app, GAME);
  await page.idle();
  assert.equal(page.text('hotkey-problems'), '');
});

// ------------------------------------------------------------------------------------------------------------
// The linked guide
// ------------------------------------------------------------------------------------------------------------
test('RC16 a damaged build code is no guide, and a guide that cannot be read any more says how to go on', async (t) => {
  const page = await openHero(t, { settings: WITH_AI, subTab: 'shopper' });
  const guide = pobCode({ name: 'Guide', level: 90 });
  const link = async (text) => { await page.type('build-target-input', text); await page.click('build-target-save-btn'); };
  await link(guide);
  assert.match(page.text('build-target-linked-pill'), /Target PoB2: Lvl 90/);
  await link(guide.slice(0, 200));
  assert.match(page.text('build-advisor-status'), /This build code is incomplete or damaged/, 'RC15 linked it as a note');
  assert.match(page.text('build-target-linked-pill'), /Target PoB2: Lvl 90/);

  // The site of a guide that was linked long ago is gone.
  const old = await openHero(t, { settings: WITH_AI, subTab: 'shopper', builds: [{ ...savedBuild('Hero'), targetBuildInput: 'https://pobb.in/AbCdEf12', targetBuildLabel: 'Old guide' }] });
  await old.click('build-generate-btn');
  assert.match(old.text('build-advisor-status'), /Your target guide cannot be used\. No PoB2 build could be loaded from this link\..*To shop without a guide, clear it with ✕ next to Link\./);
  assert.deepEqual(old.prompts, [], 'Nothing was paid');
});

'use strict';

// The start of the app, hotkeys, Auto-Pause and Settings, followed from what the player does to what is on screen.
// Everything runs in the real main process, and where the window matters in the real page as well.

const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/isolated-env');

const { bringToFront, movePlayerWithWasd, showInGame, startMainApp } = require('./helpers/main-app');
const { enter, levelUp, logLine, logText, login, openPage } = require('./helpers/renderer-page');

const GAME = 'Path of Exile 2';
const BROWSER = 'Example - Mozilla Firefox';
const toasts = (app) => app.sentTo('overlay:toast').map(({ title }) => title);

test('RC16 a player whose settings file was damaged is told that the settings are fresh ones', async (t) => {
  const app = await startMainApp(t, { config: null, files: { 'overlay-config.json': '{"buildCard":"Lightning Sorc' }, untilTerms: true });
  await app.invoke('overlay:show-legal-welcome');
  assert.equal((await app.invoke('overlay:accept-legal-terms', true)).ok, true);
  app.send('overlay:renderer-ready');
  app.send('overlay:set-interactive', true); // the Starter Guide opens
  await app.pollFocus();
  assert.deepEqual(toasts(app), ['Settings Were Reset']);
  await app.pollFocus();
  assert.equal(toasts(app).length, 1);
});

test('RC16 what the log says about the game language at the start is told once the player can see it', async (t) => {
  const lines = [login(), enter('Clearfell'), levelUp('Hero', 12), logLine(': Hero (Zauberin) ist jetzt Stufe 13')];
  const app = await startMainApp(t, { clientLog: logText(...lines) });
  await bringToFront(app, BROWSER);
  assert.deepEqual(toasts(app), [], 'Nobody would see it now');
  await bringToFront(app, GAME);
  assert.deepEqual(toasts(app), ['Path of Exile 2 Is Not Set to English']);

  const switched = await startMainApp(t, { clientLog: logText(...lines) });
  await bringToFront(switched, BROWSER);
  await switched.gameLogs(login(), enter('Clearfell'));
  await bringToFront(switched, GAME);
  assert.deepEqual(toasts(switched), [], 'By now the game is in English');
});

test('RC16 a hotkey pressed in the open window does not call a game "not paused" that the app has just paused', async (t) => {
  const page = await openPage(t, { clientLog: logText(login(), enter('Clearfell'), levelUp('Hero', 12)) });
  const { app } = page;
  const warning = () => page.text('not-paused-warning-banner');
  const press = async (key) => { await app.hotkeys.get(key)(); await page.idle(); };
  showInGame(app);
  await bringToFront(app, GAME);
  await press('CommandOrControl+D');
  assert.match(warning(), /PAUSE NOT CONFIRMED/);
  await bringToFront(app, 'PoE2 Companion');
  for (const key of ['Alt+H', 'Alt+Q', 'Alt+S']) {
    await press(key);
    assert.match(warning(), /PAUSE NOT CONFIRMED/, `${key}: the advice to press Esc would end the pause`);
  }
  assert.equal(app.helper.sent('PAUSE').length, 1);

  // Closed and opened again at once: the key was sent only a moment ago.
  page.click('close-btn');
  await page.idle();
  await bringToFront(app, GAME);
  await press('Alt+H');
  await bringToFront(app, 'PoE2 Companion');
  await press('Alt+Q');
  assert.match(warning(), /PAUSE NOT CONFIRMED/);
  assert.equal(app.helper.sent('PAUSE').length, 1);

  // The game was in front for a moment. It may still be paused, so the advice to press Esc would be wrong here too.
  await app.pollFocus();
  await bringToFront(app, GAME);
  await bringToFront(app, 'PoE2 Companion');
  await press('Alt+H');
  assert.match(warning(), /PAUSE NOT CONFIRMED/);

  // Back in the game nobody knows any more, and the key is needed again.
  await app.sleep(2600);
  await bringToFront(app, GAME);
  await press('Alt+H');
  assert.equal(app.helper.sent('PAUSE').length, 2);
});

test('RC16 a folder or web page with the name of the app in its title is not taken for the app', async (t) => {
  const app = await startMainApp(t);
  showInGame(app);
  for (const title of ['PoE2 Companion Exports - File Explorer', 'Release PoE2 Companion v1.3.27 - Mozilla Firefox']) {
    await bringToFront(app, GAME);
    assert.ok(app.hotkeys.has('Alt+H'));
    await bringToFront(app, title);
    assert.deepEqual([...app.hotkeys.keys()], [], `${title}: these keys belong to that program`);
    assert.equal(app.windows[0].isVisible(), false, title);
  }
  await bringToFront(app, 'PoE2 Companion Overlay');
  assert.ok(app.hotkeys.has('Alt+H'), 'This is the window of the app itself');
});

test('RC16 a player who moves with WASD and uses the free function keys already still gets Ask keys that no movement can press', async (t) => {
  const app = await startMainApp(t, { config: { quickChatHotkeys: ['F9', 'F10', 'F11', 'F3'].map((key) => ({ key, command: `/${key}` })) }, rendererReady: false });
  movePlayerWithWasd(app);
  app.send('overlay:renderer-ready');
  await bringToFront(app, GAME);
  const { itemAsk, screenAsk, bothAsk } = (await app.invoke('overlay:get-client-config')).effectiveHotkeyDisplays;
  assert.deepEqual([itemAsk, screenAsk, bothAsk], ['Ctrl+F9', 'Ctrl+F10', 'Ctrl+F11']);
  for (const key of ['CommandOrControl+F9', 'CommandOrControl+F10', 'CommandOrControl+F11']) assert.ok(app.hotkeys.has(key), key);
});

test('RC16 an Ask key with Ctrl that WASD players get is not one that the player uses already', async (t) => {
  const own = ['F9', 'F10', 'F11', 'F3', 'Ctrl+F9'];
  const app = await startMainApp(t, { config: { quickChatHotkeys: own.map((key) => ({ key, command: `/${key}` })) }, rendererReady: false });
  movePlayerWithWasd(app);
  app.send('overlay:renderer-ready');
  await bringToFront(app, GAME);
  const { effectiveHotkeyDisplays, hotkeyErrors } = await app.invoke('overlay:get-client-config');
  const { itemAsk, screenAsk, bothAsk } = effectiveHotkeyDisplays;
  assert.equal([itemAsk, screenAsk, bothAsk].includes('Ctrl+F9'), false);
  assert.deepEqual(hotkeyErrors, []);
});

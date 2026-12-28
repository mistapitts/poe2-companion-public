'use strict';

// The findings of the ten RC15 audits about hotkeys, Auto-Pause, the overlay window and the Windows helper. They run
// against the real main process with an isolated data folder; see helpers/main-app.js for what is replaced. Settings,
// saved progress and the app's start are tested in v1327-rc16-app-data.test.js, the other parts in the files named
// after them (v1327-rc16-page, -advisor, -engine, -parser, -trade, -items, -server, -hubai, -bridge, -inbox, -campaign).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { root } = require('./helpers/isolated-env');

const { findOpenGamePanel } = require('../overlay/pause-guard');
const { waitForScreenSnip } = require('../overlay/screen-snip');
const { TradeBrowserManager } = require('../overlay/trade-browser');
const { WindowsInputBridge } = require('../overlay/win-input');
const { bringToFront, createFakeClipboard, createFakeHelper, look, makePng, movePlayerWithWasd, showInGame, startMainApp } = require('./helpers/main-app');
const { enter, levelUp, logText, login } = require('./helpers/renderer-page');

const HELPER_SOURCE = fs.readFileSync(path.join(__dirname, '..', 'overlay', 'win-helper', 'Poe2WinHelper.cs'), 'utf8');
const GAME = 'Path of Exile 2';
const BROWSER = 'Example - Mozilla Firefox';
const COMPANION = 'PoE2 Companion';
const KEYS_IN_GAME = ['Alt+A', 'Alt+C', 'Alt+H', 'Alt+L', 'Alt+Q', 'Alt+S', 'Alt+Z', 'CommandOrControl+D', 'F3', 'F5', 'F6', 'F7'];
const GERMAN_HELMET = 'Gegenstandsklasse: Helme\nSeltenheit: Selten\nNeue Krone\nEiserne Krone\n--------\nRüstung: 40\n--------\nGegenstandsstufe: 80\n--------\n+90 zu maximalem Leben';

const keysOf = (app) => [...app.hotkeys.keys()].sort();
const press = (app, key) => app.hotkeys.get(key)();
const toasts = (app) => app.sentTo('overlay:toast').map(({ title }) => title);

// ------------------------------------------------------------------------------------------------------------
// Hotkeys
// ------------------------------------------------------------------------------------------------------------
test('RC16 keys are only taken from Windows while the player can mean the app', async (t) => {
  const app = await startMainApp(t);
  await bringToFront(app, GAME);
  assert.deepEqual(keysOf(app), KEYS_IN_GAME);

  await bringToFront(app, COMPANION);
  assert.deepEqual(keysOf(app), KEYS_IN_GAME.filter((key) => !/^F|\+D$/.test(key)), 'Price check and chat only make sense in the game');

  await bringToFront(app, GAME);
  app.helper.foreground = BROWSER;
  app.helper.emit('EVENT|FOREGROUND|');
  await app.waitFor(() => app.hotkeys.size === 0, 'the keys to be free without waiting for the next look');

  const always = await startMainApp(t, { config: { onlyShowInPoe2: false } });
  await bringToFront(always, BROWSER);
  assert.deepEqual(keysOf(always), ['Alt+H'], 'An overlay that is always there can be opened everywhere');
});

test('RC16 a key that another program has is reported once the player can see it, and works as soon as it is free', async (t) => {
  const app = await startMainApp(t, { rendererReady: false });
  for (const key of ['F6', 'CommandOrControl+D']) app.hotkeysOfOthers.add(key);
  app.send('overlay:renderer-ready');
  await bringToFront(app, BROWSER);
  assert.deepEqual(app.sentTo('overlay:hotkey-errors'), [], 'RC15 showed the message in a hidden window');

  await bringToFront(app, GAME);
  const [problems, ...more] = app.sentTo('overlay:hotkey-errors');
  assert.deepEqual([more.length, problems.length], [0, 2]);
  assert.match(problems[0], /^Ctrl\+D \(Price Check\) is already used by another program.*Choose another key in Settings/);
  assert.match(problems[1], /^F6 \(the chat command \/deaths\) is already used by another program/, 'RC15 never said that a chat key does not work');
  assert.deepEqual((await app.invoke('overlay:get-client-config')).hotkeyErrors, problems, 'Settings can show it at any time');
  await app.pollFocus();
  assert.equal(app.sentTo('overlay:hotkey-errors').length, 1);

  app.hotkeysOfOthers.clear();
  await bringToFront(app, BROWSER);
  await bringToFront(app, GAME);
  assert.deepEqual(keysOf(app), KEYS_IN_GAME, 'RC15 never tried F6 again');
  assert.deepEqual(app.sentTo('overlay:hotkey-errors').at(-1), []);
});

test('RC16 two actions on one key are reported, and the first one gets it', async (t) => {
  const app = await startMainApp(t, { config: { quickChatHotkeys: [{ key: 'alt+q', command: '/hideout' }, { key: 'F5', command: '/exit' }] } });
  showInGame(app);
  await bringToFront(app, GAME);
  assert.match(app.sentTo('overlay:hotkey-errors').flat().join(' '), /is set for both Ask Item and the chat command \/hideout, so it only does the first/);
  await press(app, 'Alt+Q');
  assert.equal(app.sentTo('overlay:open-ask').length, 1);
  assert.deepEqual(app.helper.sent('CHAT'), []);
});

test('RC16 a player who moves with WASD gets Ask keys that no movement can press', async (t) => {
  const app = await startMainApp(t, { rendererReady: false });
  movePlayerWithWasd(app);
  app.send('overlay:renderer-ready');
  await bringToFront(app, GAME);
  for (const key of ['Alt+Q', 'Alt+S', 'Alt+A']) assert.ok(!app.hotkeys.has(key), `${key} is pressed while the player walks and looks at items`);
  const config = await app.invoke('overlay:get-client-config');
  const { itemAsk, screenAsk, bothAsk } = config.effectiveHotkeys;
  assert.deepEqual([itemAsk, screenAsk, bothAsk], ['F9', 'F10', 'F11']);
  assert.deepEqual([config.effectiveHotkeyDisplays.itemAsk, config.wasdAutoSwitchedNoticePending], ['F9', true]);
  assert.ok(['F9', 'F10', 'F11'].every((key) => app.hotkeys.has(key)));

  const chosen = await app.invoke('overlay:save-client-config', { hotkeys: { screenAsk: 'Alt+S' } });
  const { effectiveHotkeys: now } = chosen;
  assert.deepEqual([now.itemAsk, now.screenAsk, now.bothAsk], ['F9', 'Alt+S', 'F11'], 'What the player chose stays, and moves no other key');
  assert.ok(app.hotkeys.has('Alt+S'));
  const automatic = await app.invoke('overlay:save-client-config', { hotkeys: { screenAsk: '' } });
  assert.equal(automatic.effectiveHotkeys.screenAsk, 'F10');

  const other = await startMainApp(t);
  assert.equal((await other.invoke('overlay:get-client-config')).effectiveHotkeys.itemAsk, 'Alt+Q', 'Nothing changes for the others');
});

test('RC16 a key that is held down opens the window once', async (t) => {
  const app = await startMainApp(t);
  showInGame(app);
  await bringToFront(app, GAME);
  await Promise.all([1, 2, 3, 4].map(() => press(app, 'CommandOrControl+D')));
  assert.equal(app.helper.sent('COPY_ITEM').length, 1);
  assert.equal(app.sentTo('overlay:open-price-check').length, 1);
  await press(app, 'CommandOrControl+D');
  assert.equal(app.sentTo('overlay:open-price-check').length, 2, 'The next press counts again');
});

test('RC16 the newest hotkey wins, however late the answer of an older one comes', async (t) => {
  const app = await startMainApp(t);
  showInGame(app);
  await bringToFront(app, GAME);
  let failScreenshot;
  app.winInput.captureForegroundPoe2Frame = () => new Promise((resolve) => { failScreenshot = () => resolve({ ok: false, code: 'CAPTURE_UNAVAILABLE' }); });
  const slow = press(app, 'Alt+S');
  await app.waitFor(() => failScreenshot, 'the screenshot');
  showInGame(app);
  await press(app, 'Alt+Q');
  failScreenshot();
  await slow;
  const opened = app.sentTo('overlay:open-ask');
  assert.deepEqual(opened.map(({ itemText, captureError }) => [itemText.split('\n')[2], captureError]), [['New Crown', null]], 'RC15 replaced the item with an empty question');
});

test('RC16 a player who has gone to another program meanwhile keeps the keyboard there', async (t) => {
  for (const [key, channel] of [['Alt+Q', 'overlay:open-ask'], ['CommandOrControl+D', 'overlay:open-price-check']]) {
    const app = await startMainApp(t);
    showInGame(app);
    await bringToFront(app, GAME);
    const { COPY_ITEM } = app.helper.replies;
    app.helper.replies.COPY_ITEM = () => { app.helper.foreground = BROWSER; return COPY_ITEM; };
    await press(app, key);
    assert.deepEqual(app.sentTo(channel), [], `RC15 opened its window over the browser (${key})`);
    assert.deepEqual(app.helper.sent('PAUSE'), []);
  }

  const app = await startMainApp(t, { clientLog: logText(login(), enter('Clearfell')) });
  showInGame(app);
  await bringToFront(app, GAME);
  const { OCR_FILE } = app.helper.replies;
  app.helper.replies.OCR_FILE = () => { app.helper.foreground = BROWSER; return OCR_FILE; };
  await press(app, 'Alt+H');
  assert.deepEqual(app.sentTo('overlay:open-drawer'), [], 'The main window opened over the browser');
});

test('RC16 a game that runs as administrator is named as the reason why nothing happens', async (t) => {
  const app = await startMainApp(t);
  showInGame(app);
  await bringToFront(app, GAME);
  app.helper.replies.POE_FOREGROUND_ID = 'runs-as-admin';
  await press(app, 'CommandOrControl+D');
  assert.deepEqual(toasts(app), ['Path of Exile 2 Runs as Administrator']);
  assert.deepEqual(app.sentTo('overlay:open-price-check'), []);

  const wasd = await startMainApp(t, { rendererReady: false });
  movePlayerWithWasd(wasd);
  wasd.send('overlay:renderer-ready');
  await bringToFront(wasd, GAME);
  assert.ok(!wasd.hotkeys.has('F2'), 'The helper watches F2 without taking it from the game');
  await bringToFront(wasd, BROWSER);
  wasd.helper.replies.POE_FOREGROUND_ID = 'runs-as-admin';
  await bringToFront(wasd, GAME);
  await press(wasd, 'F2');
  assert.deepEqual(toasts(wasd), ['Path of Exile 2 Runs as Administrator'], 'The helper hears no F2 there, so the key was dead without a word');
});

test('RC16 a missing Windows helper is named as the reason why nothing happens', async (t) => {
  const app = await startMainApp(t);
  await bringToFront(app, GAME);
  const send = app.winInput._send.bind(app.winInput);
  app.winInput._send = (cmd, ...rest) => (cmd === 'POE_FOREGROUND_ID' ? Promise.resolve({ ok: false, value: 'verified-native-helper-required' }) : send(cmd, ...rest)); // what the PowerShell fallback says
  await press(app, 'CommandOrControl+D');
  assert.deepEqual(toasts(app), ['The Windows Helper Is Not Running']);
});

// ------------------------------------------------------------------------------------------------------------
// Auto-Pause
// ------------------------------------------------------------------------------------------------------------
const lastPriceCheck = (app) => { const { gamePaused, inSafeZone, pauseReason } = app.sentTo('overlay:open-price-check').at(-1); return [gamePaused, inSafeZone, pauseReason]; };

test('RC16 leaving town counts from the moment the game has written it to its log', async (t) => {
  const app = await startMainApp(t, { clientLog: logText(login(), enter('Clearfell Encampment'), levelUp('Hero', 12)) });
  showInGame(app);
  await bringToFront(app, GAME);
  await press(app, 'CommandOrControl+D');
  assert.deepEqual([lastPriceCheck(app), app.helper.sent('PAUSE').length], [[false, true, 'safe-town'], 0]);

  fs.appendFileSync(app.logPath, logText(enter('Clearfell'))); // the watcher would look again in about a second
  await press(app, 'CommandOrControl+D');
  assert.deepEqual([lastPriceCheck(app), app.helper.sent('PAUSE').length], [[false, false, 'pause-dispatched-unconfirmed'], 1], 'RC15 neither paused nor warned');
  assert.deepEqual(app.sentTo('overlay:zone-changed').at(-1), { zone: 'Clearfell', initial: false, inSafeZone: false, visitOffset: app.logWatcher.guideVisitOffset, batch: app.logWatcher.guideVisits.slice(-2) });

  app.logWatcher.refreshNow = () => new Promise(() => {});
  app.logWatcher.currentZone = 'Clearfell Encampment';
  await press(app, 'CommandOrControl+D');
  assert.equal(lastPriceCheck(app)[1], false, 'A log that cannot be read in time proves no safety');
});

test('RC16 Escape is not pressed while a panel of the game is open, because it would only close the panel', async (t) => {
  for (const [screen, pauseKey, expected] of [
    ['INVENTORY\nCosmetics\n1,234 Gold', 'esc', [[false, false, 'panel-open'], 0]],
    ['STASH\nCurrency\nQuad\nINVENTORY', 'esc', [[false, false, 'panel-open'], 0]],
    ['INVENTORY\nCosmetics\n1,234 Gold', 'p', [[false, false, 'pause-dispatched-unconfirmed'], 1]],
    // The order in which Windows really reads an open inventory with an item under the cursor.
    ['NEW CROWN\nQuality: +20%\nItem Level: 80\n#Trader: selling maps\n@From Buyer: hi, is it still there?\nINVENTORY\nCosmetics', 'esc', [[false, false, 'panel-open'], 0]],
    ['NEW CROWN\nQuality: +20%\nItem Level: 80\n#Trader: selling maps from my stash', 'esc', [[false, false, 'pause-dispatched-unconfirmed'], 1]],
    ['Life 1200 / 1200', 'esc', [[false, false, 'pause-dispatched-unconfirmed'], 1]],
    ['RESUME GAME\nOPTIONS\nEXIT TO CHARACTER SELECTION', 'esc', [[true, false, 'already-paused'], 0]],
  ]) {
    const app = await startMainApp(t, { config: { pauseKey }, clientLog: logText(login(), enter('Clearfell')) });
    showInGame(app, { screen });
    await bringToFront(app, GAME);
    await press(app, 'CommandOrControl+D');
    assert.deepEqual([lastPriceCheck(app), app.helper.sent('PAUSE').length], expected, `${screen.split('\n')[0]}, ${pauseKey}`);
  }
  assert.ok(!findOpenGamePanel('#Trader: selling my inventory\n@From Buyer: check stash tab "INVENTORY"'), 'Chat about a panel is no panel');
});

test('RC16 Auto-Pause says what it needs on a new install, and works once the player has allowed it', async (t) => {
  const app = await startMainApp(t, { config: { jitSeen: {} }, clientLog: logText(login(), enter('Clearfell')) });
  let pictures = 0;
  showInGame(app);
  const capture = app.winInput.captureForegroundPoe2Frame;
  app.winInput.captureForegroundPoe2Frame = (...args) => { pictures += 1; return capture(...args); };
  const totalPictures = () => pictures + app.helper.sent('CAPTURE_PAUSE_OCR').length;
  await bringToFront(app, GAME);
  await press(app, 'CommandOrControl+D');
  assert.deepEqual([lastPriceCheck(app), totalPictures(), app.questions.length], [[false, false, 'needs-screenshot-consent'], 0, 0], 'No picture without permission');

  app.answerQuestion = () => ({ response: 1 });
  assert.deepEqual(await app.invoke('overlay:allow-screen-capture'), { ok: false });
  assert.ok(!app.readConfig().jitSeen.screenCapture);
  app.answerQuestion = () => ({ response: 0 });
  assert.deepEqual(await app.invoke('overlay:allow-screen-capture'), { ok: true });
  assert.match(app.questions.at(-1).detail, /Auto-Pause needs a picture too.*read on this PC only.*deleted at once/s);

  await press(app, 'CommandOrControl+D');
  assert.deepEqual([lastPriceCheck(app), totalPictures(), app.helper.sent('PAUSE').length], [[false, false, 'pause-dispatched-unconfirmed'], 1, 1]);
});

test('RC16 an earlier pause proves nothing once the player is back in the game', async (t) => {
  const app = await startMainApp(t, { clientLog: logText(login(), enter('Clearfell')) });
  showInGame(app, { screen: 'RESUME GAME\nOPTIONS\nEXIT TO CHARACTER SELECTION' });
  await bringToFront(app, GAME);
  await press(app, 'CommandOrControl+D');
  assert.deepEqual(lastPriceCheck(app), [true, false, 'already-paused']);
  app.send('overlay:set-interactive', true);
  await bringToFront(app, COMPANION);

  // They go on playing with the window still open, and press the key again in a fight.
  showInGame(app);
  await bringToFront(app, GAME);
  await press(app, 'CommandOrControl+D');
  assert.deepEqual([lastPriceCheck(app), app.helper.sent('PAUSE').length], [[false, false, 'pause-dispatched-unconfirmed'], 1], 'RC15 called the running game paused');
});

test('RC16 a game in another language is recognised, not blamed on the cursor, and not paused blindly', async (t) => {
  const app = await startMainApp(t, { clientLog: logText(login(), enter('Clearfell')) });
  showInGame(app, { screen: 'SPIEL FORTSETZEN\nOPTIONEN', item: GERMAN_HELMET });
  await bringToFront(app, GAME);
  await press(app, 'CommandOrControl+D');
  assert.equal(app.sentTo('overlay:open-price-check').at(-1).copyStatus, 'non-english-client');
  assert.deepEqual([lastPriceCheck(app), app.helper.sent('PAUSE').length], [[false, false, 'non-english-client'], 0], 'Escape would end the pause in this menu');

  app.logWatcher.emit('game-language', { english: false });
  assert.deepEqual(toasts(app), ['Path of Exile 2 Is Not Set to English']);

  showInGame(app);
  await press(app, 'CommandOrControl+D');
  assert.deepEqual([lastPriceCheck(app)[2], app.helper.sent('PAUSE').length], ['pause-dispatched-unconfirmed', 1], 'After a change to English everything works again');

  const other = await startMainApp(t, { clientLog: logText(login(), enter('Clearfell')) });
  showInGame(other);
  await bringToFront(other, GAME);
  const pauseReason = async () => { await press(other, 'Alt+H'); return other.sentTo('overlay:open-drawer').at(-1).pauseReason; };
  other.logWatcher.emit('game-language', { english: false });
  assert.equal(await pauseReason(), 'non-english-client');
  other.logWatcher.emit('game-language', { english: true });
  assert.equal(await pauseReason(), 'pause-dispatched-unconfirmed', 'Also for a player who checks no item first');
});

// ------------------------------------------------------------------------------------------------------------
// The overlay window
// ------------------------------------------------------------------------------------------------------------
test('RC16 the overlay goes to the monitor the game is on', async (t) => {
  const app = await startMainApp(t);
  const second = { bounds: { x: 1920, y: 0, width: 2048, height: 1152 }, workArea: { x: 1920, y: 0, width: 2048, height: 1112 } };
  app.displays.push(second);
  // Windows counts real pixels; at 125 % this monitor has 2560 x 1440 of them.
  app.toDipRect = ({ x, y, width, height }) => (x >= 1920 ? { x: 1920, y, width: width / 1.25, height: height / 1.25 } : { x, y, width, height });
  const place = () => look(app.windows[0]).bounds;
  assert.deepEqual(place(), { x: 0, y: 0, width: 1920, height: 1079 });

  app.helper.monitor = '1920,0,2560,1440';
  await bringToFront(app, GAME);
  assert.deepEqual(place(), { x: 1920, y: 0, width: 2048, height: 1151 }, 'RC15 stayed on the main monitor');

  app.displays.splice(1, 1); // the second monitor is switched off
  require('electron').screen.emit('display-removed');
  assert.deepEqual(place(), { x: 0, y: 0, width: 1920, height: 1079 });
});

test('RC16 an external Trade window receives clicks until the overlay regains real focus', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  // An older helper cannot put the panel behind the browser. Then the panel lets the clicks through instead.
  for (const [onlyShowInPoe2, olderHelper] of [[true, false], [false, false], [true, true], [false, true]]) {
    const app = await startMainApp(t, { config: { onlyShowInPoe2, tradeBrowser: 'system' } });
    const win = look(app.windows[0]);
    if (olderHelper) app.helper.replies.LOWER_OVERLAY_BEHIND_FG = { ok: false, value: 'unknown' };
    await bringToFront(app, GAME);
    app.send('overlay:set-interactive', true);
    assert.equal(win.ignoresMouse, false);
    assert.equal((await app.invoke('overlay:open-trade-url', 'https://www.pathofexile.com/trade2/search/poe2/Standard/abc')).ok, true);
    await bringToFront(app, COMPANION); // the browser is still starting
    assert.equal(win.onTop, false, 'The overlay must not cover the browser');
    await bringToFront(app, BROWSER);
    t.mock.timers.tick(4000);
    await bringToFront(app, BROWSER);
    await app.sleep(20);
    assert.equal(app.helper.sent('LOWER_OVERLAY_BEHIND_FG').at(-1).arg, `${0x1234} ${process.pid}`);
    assert.deepEqual([win.ignoresMouse, win.onTop, app.sentTo('overlay:force-close-modal').length], [olderHelper, false, 0], 'The backgrounded panel stays open without taking browser clicks');
    win.isFocused = () => true;
    win.emit('focus');
    await bringToFront(app, COMPANION);
    assert.deepEqual([win.ignoresMouse, win.onTop], [false, true], `RC15 let every click through until the next hotkey (only in game: ${onlyShowInPoe2})`);
  }
});

test('RC16 a page that crashed gives the mouse free and starts again', async (t) => {
  const app = await startMainApp(t);
  const win = look(app.windows[0]);
  await bringToFront(app, GAME);
  const crash = () => win.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
  for (let restarts = 1; restarts <= 3; restarts += 1) {
    app.send('overlay:set-interactive', true);
    assert.deepEqual([win.visible, win.ignoresMouse], [true, false]);
    crash();
    assert.deepEqual([win.visible, win.ignoresMouse, win.webContents.reloads], [false, true, restarts], 'RC15 left an invisible window that caught every click');
    app.send('overlay:renderer-ready');
    await app.pollFocus();
  }
  assert.deepEqual(app.errorBoxes, []);
  crash();
  assert.equal(win.webContents.reloads, 3, 'A page that keeps crashing is not started for ever');
  assert.deepEqual(app.errorBoxes.map(({ title }) => title), ['PoE2 Companion stopped working']);
});

test('RC16 the tray icon is a picture that Windows can show', async (t) => {
  const app = await startMainApp(t);
  assert.equal(app.trayIcon.isEmpty(), false, 'RC15 used an SVG, which is an empty picture there');
  for (const [name, size] of [['tray-icon.png', 16], ['tray-icon@2x.png', 32]]) {
    const png = fs.readFileSync(path.join(__dirname, '..', 'overlay', name));
    assert.deepEqual([png.toString('latin1', 1, 4), png.readUInt32BE(16), png.readUInt32BE(20)], ['PNG', size, size], name);
  }
});

test('RC16 the question about screenshots lies above an open overlay', async (t) => {
  const app = await startMainApp(t, { config: { jitSeen: {} } });
  app.answerQuestion = () => ({ response: 1 });
  await bringToFront(app, GAME);
  app.send('overlay:set-interactive', true);
  await app.invoke('overlay:capture-screen-snip');
  assert.equal(app.questions[0].parent, app.windows[0], 'RC15 asked behind the panel, so the button looked stuck');
  app.send('overlay:set-interactive', false);
  await press(app, 'Alt+S');
  assert.equal(app.questions[1].parent, null, 'Without an open window Windows has to go back to the game after the question');
});

// ------------------------------------------------------------------------------------------------------------
// The Windows helper
// ------------------------------------------------------------------------------------------------------------
test('RC16 every client of the game is accepted, and nothing else with a similar name', () => {
  const [, pattern] = HELPER_SOURCE.match(/bool IsPoeClientName[^@]+@"([^"]+)", RegexOptions\.IgnoreCase\)/);
  const isGame = (name) => new RegExp(pattern, 'i').test(name);
  for (const name of ['PathOfExile', 'PathOfExile_KG', 'PathOfExileSteam', 'PathOfExile_x64Steam', 'PathOfExileEGS', 'PathOfExile2']) assert.ok(isGame(name), name);
  for (const name of ['chrome', 'NotPathOfExile', 'Path of Building-PoE2', 'PathOfExile Trade', 'PathOfExile.Tool']) assert.ok(!isGame(name), name);
  assert.match(HELPER_SOURCE, /!string\.Equals\(GetWindowTitle\(hwnd\), "Path of Exile 2",/, 'PoE 1 has the same program names, so the title counts as well');
});

test('RC16 the helper works in real pixels, so a screenshot is whole at every Windows scaling', () => {
  const capture = HELPER_SOURCE.slice(HELPER_SOURCE.indexOf('args[0] == "--capture-poe2-frame-once"'));
  const aware = capture.search(/SetProcessDpiAwarenessContext\(/);
  assert.ok(aware > 0 && aware < capture.search(/CapturePoe2/), 'RC15 kept 64 % of the picture at 125 %');
});

test('RC16 only Path of Building for PoE 2 counts, and a minimized one is running', async () => {
  const helper = createFakeHelper(createFakeClipboard());
  const bridge = new WindowsInputBridge({ spawnImpl: helper.spawn, resolveNativeHelperPathImpl: () => 'C:\\fake\\poe2-win-helper.exe' });
  bridge.start();
  helper.replies.POB_WINDOW = 'minimized';
  assert.deepEqual(await bridge.getPobWindowBounds(), { found: false, minimized: true });
  helper.replies.POB_WINDOW = '10,20,1280,720,1';
  assert.deepEqual(await bridge.getPobWindowBounds(), { found: true, minimized: false, x: 10, y: 20, width: 1280, height: 720, focused: true });
  bridge.stop();
  const [program, window] = HELPER_SOURCE.match(/bool IsPobForPoe2\([^@]+@"([^"]+)"[^@]+@"([^"]+)"/).slice(1).map((pattern) => new RegExp(pattern, 'i'));
  const isPob2 = (name, title) => program.test(name) || window.test(title);
  assert.ok(isPob2('Path of Building-PoE2', '') && isPob2('Path{space}of{space}Building-PoE2', 'Fireball - Path of Building (PoE2)'));
  assert.ok(!isPob2('Path of Building', 'Path of Building'), 'RC15 took the one for PoE 1');
});

test('RC16 with two windows of Path of Building open, the one in front counts', { skip: process.platform !== 'win32' }, () => {
  let script = '';
  const bridge = new WindowsInputBridge({ spawnImpl: (_file, args) => { script = args.join('\n'); throw new Error('This test starts no helper'); }, resolveNativeHelperPathImpl: () => null });
  try { bridge.start(); } catch { /* only the script counts */ }
  bridge.stop();
  const [findPob2] = /function Find-Pob2 \{[\s\S]*?\n\}/.exec(script);
  const run = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '-'], { encoding: 'utf8', windowsHide: true, timeout: 60_000, input: `
Add-Type 'using System; public static class WinUser32 { public static IntPtr Front; public static IntPtr GetForegroundWindow() { return Front; } }'
function Get-Process { foreach ($id in 11, 22, 33) { [pscustomobject]@{ ProcessName = $(if ($id -eq 33) { 'browser' } else { 'Path of Building-PoE2' }); MainWindowTitle = ''; MainWindowHandle = [IntPtr]$id } } }
${findPob2}

(22, 11, 33 | ForEach-Object { [WinUser32]::Front = [IntPtr]$_; (Find-Pob2).MainWindowHandle }) -join ','
` });
  assert.deepEqual([run.stderr.trim(), run.stdout.trim().replace(/,(?:11|22)$/, ',any')], ['', '22,11,any']);
  assert.match(HELPER_SOURCE, /if \(p\.MainWindowHandle == inFront\) return p;/);
});

test('RC16 a helper that keeps stopping is replaced by the slower one, which needs no program of ours', { skip: process.platform !== 'win32' }, async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const helper = createFakeHelper(createFakeClipboard());
  const started = [];
  const bridge = new WindowsInputBridge({ spawnImpl: (file, ...rest) => { started.push(path.basename(String(file)).toLowerCase()); return helper.spawn(file, ...rest); }, resolveNativeHelperPathImpl: () => 'C:\\fake\\poe2-win-helper.exe' });
  for (let i = 0; i < 3; i += 1) {
    bridge.start();
    t.mock.timers.tick(2000);
    helper.proc.exit(1);
  }
  bridge.start();
  assert.deepEqual(started.map((name) => /helper/.test(name)), [true, true, true, false], 'RC15 started the broken one again and again');
  assert.equal(bridge.isUsingNativeHelper(), false);
  helper.proc.exit(0);
  t.mock.timers.tick(61_000);
  bridge.start();
  assert.equal(bridge.isUsingNativeHelper(), true, 'It gets another chance later');
  bridge.stop();
});

test('RC16 a helper that Windows refuses to start does not keep the app from starting', { skip: process.platform !== 'win32' }, (t) => {
  const broken = path.join(fs.mkdtempSync(path.join(root, 'broken-helper-')), 'poe2-win-helper.exe');
  fs.writeFileSync(broken, 'what a virus scanner left of it');
  const helper = createFakeHelper(createFakeClipboard());
  const bridge = new WindowsInputBridge({
    spawnImpl: (file, ...rest) => (file === broken ? spawn(file, ...rest) : helper.spawn(file, ...rest)),
    resolveNativeHelperPathImpl: () => broken,
  });
  t.after(() => bridge.stop());
  assert.doesNotThrow(() => bridge.start(), 'RC15 ended with "PoE2 Companion could not start: spawn UNKNOWN"');
  assert.deepEqual([bridge.isUsingNativeHelper(), helper.procs.length], [false, 1], 'The slower one takes over');
  bridge.start();
  assert.equal(helper.procs.length, 1);
});

test('RC16 the slower helper also works for a Windows user whose name has other letters', { skip: process.platform !== 'win32' }, async (t) => {
  const users = fs.mkdtempSync(path.join(root, 'users-'));
  const saved = { TEMP: process.env.TEMP, TMP: process.env.TMP };
  t.after(() => Object.assign(process.env, saved));
  for (const user of ['J\u00fcrgen', '\u0414\u043c\u0438\u0442\u0440\u0438\u0439']) {
    const temp = path.join(users, user);
    fs.mkdirSync(temp);
    Object.assign(process.env, { TEMP: temp, TMP: temp });
    const picture = path.join(temp, 'empty.png');
    fs.writeFileSync(picture, '');
    const bridge = new WindowsInputBridge({ resolveNativeHelperPathImpl: () => null });
    try {
      const title = await bridge._send('TITLE', '', 60_000);
      assert.equal(title.ok, true, `${user}: ${title.value}`); // RC15: Unable to find type [WinUser32]
      const text = await bridge._send('OCR_FILE', picture, 60_000);
      assert.ok(text.value && text.value !== 'OCR_ERROR', `${user}: RC15 did not find the picture`);
    } finally {
      bridge.stop();
    }
  }
});

test('RC16 the clipboard state says whose text it is, also while the player\'s own still has to come back', async () => {
  const helper = createFakeHelper(createFakeClipboard());
  const bridge = new WindowsInputBridge({ spawnImpl: helper.spawn, resolveNativeHelperPathImpl: () => 'C:\\fake\\poe2-win-helper.exe' });
  bridge.start();
  helper.replies.CLIP_STATE = '41,0,0';
  assert.deepEqual(await bridge.getClipboardState(), { sequence: 41, ownWrite: false, recoveryPending: false });
  helper.replies.CLIP_STATE = '42,1,1';
  assert.deepEqual(await bridge.getClipboardState(), { sequence: 42, ownWrite: true, recoveryPending: true });
  helper.replies.CLIP_STATE = 'unknown-command'; // the PowerShell fallback
  helper.replies.CLIP_SEQ = '43';
  assert.deepEqual(await bridge.getClipboardState(), { sequence: 43, ownWrite: false, recoveryPending: true }, 'Nobody said that it has come back');
  bridge.stop();
});

test('RC16 a picture that comes back to the clipboard while a snip is cancelled is not the snip', async () => {
  const oldPicture = { image: { id: 'old' }, sha256: 'old' };
  let now = 0;
  const pickerOpen = () => now >= 200 && now < 2000;
  const isBack = () => now >= 1950; // the helper puts back what the player had copied
  const result = await waitForScreenSnip({
    openPicker: async () => {},
    isPickerOpen: async () => pickerOpen(),
    isBackInFront: async () => !pickerOpen(),
    getClipboardState: async () => ({ sequence: isBack() ? 8 : 7, ownWrite: isBack(), recoveryPending: !isBack() }),
    readClipboardImage: async () => (isBack() ? oldPicture : null),
    now: () => now,
    sleep: async (ms) => { now += ms; },
  });
  assert.notEqual(result.status, 'captured', 'RC15 sent the old picture');
});

test('RC16 a PC without text recognition is told so, instead of being asked for another snip', async (t) => {
  const app = await startMainApp(t);
  app.winInput.isSnipToolActive = async () => false;
  await bringToFront(app, GAME);
  app.helper.replies.OCR_FILE = 'OCR_UNAVAILABLE';
  assert.deepEqual(await app.winInput.readImageText('C:\\fake\\snip.png'), { text: null, unavailable: true });
  let isOpen = false;
  let snips = 0;
  app.winInput.isSnipToolActive = async () => isOpen;
  app.onOpenExternal = () => {
    isOpen = true;
    snips += 1;
    setTimeout(() => { app.clipboard.setPicture(makePng(40, 40, snips)); isOpen = false; }, 700);
  };
  for (const channel of ['verisium:scan-tome-ocr', 'overlay:scan-ritual-ocr']) {
    const result = await app.invoke(channel);
    assert.deepEqual([result.ok, result.ocrUnavailable], [false, true], `RC15 reported an empty page (${channel})`);
    assert.match(result.error, /Windows cannot read text in pictures.*Language & region/);
  }
});

// ------------------------------------------------------------------------------------------------------------
// Trade window
// ------------------------------------------------------------------------------------------------------------
const TRADE_URL = 'https://www.pathofexile.com/trade2/search/poe2/Standard/abc';

test('RC16 a Trade page that was stopped without another one in its place is reported', async (t) => {
  const app = await startMainApp(t, { config: { tradeBrowser: 'in-overlay' } });
  app.pageError = Object.assign(new Error('ERR_ABORTED (-3)'), { code: 'ERR_ABORTED' });
  const result = await app.invoke('overlay:open-trade-url', TRADE_URL);
  assert.equal(result.ok, false, 'RC15 said that all was well and showed an empty window');
  assert.match(result.error, /could not be loaded/);
  assert.equal(app.windows.at(-1).isDestroyed(), true);
});

test('RC16 the Trade window is still the same one after five minutes', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const app = await startMainApp(t, { config: { tradeBrowser: 'in-overlay' } });
  await app.invoke('overlay:open-trade-url', TRADE_URL);
  const count = app.windows.length;
  t.mock.timers.tick(6 * 60 * 1000);
  app.logWatcher.emit('trade-action', {});
  await app.sleep(20);
  assert.equal(app.windows.at(-1).isDestroyed(), false, 'It is not about this trade any more, so it stays open');
  await app.invoke('overlay:open-trade-url', TRADE_URL);
  assert.equal(app.windows.length, count, 'RC15 forgot the window and opened another one');
});

test('RC16 closing the Trade window brings nobody back to the game who has gone on to something else', async () => {
  for (const [title, focused] of [['Trade - Path of Exile — Mozilla Firefox', 1], [COMPANION, 1], [BROWSER, 0], ['', 0]]) {
    let focusCalls = 0;
    const closed = [];
    const manager = new TradeBrowserManager({ winInput: { getActiveWindowTitle: async () => title, focusPoe2: async () => { focusCalls += 1; return true; }, closeBrowserWindowHandle: async (handle) => { closed.push(handle); return true; } } });
    manager.activePopup = { mode: 'external', hwnd: '1', pid: 2, ownershipVerified: true, openedAt: Date.now() };
    assert.equal(await manager.handleTradeActionDetected({ autoClose: true }), true);
    assert.deepEqual([focusCalls, closed], [focused, ['1;2']], title);
  }
});

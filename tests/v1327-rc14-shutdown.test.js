'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
require('./helpers/isolated-env');

const { createFakeClipboard, createFakeHelper, startMainApp } = require('./helpers/main-app');
const { CLIPBOARD_RECOVERY_WAIT_MS, WindowsInputBridge } = require('../overlay/win-input');

const HELPER_SOURCE = fs.readFileSync(path.join(__dirname, '..', 'overlay', 'win-helper', 'Poe2WinHelper.cs'), 'utf8');
const flush = () => new Promise((resolve) => setImmediate(resolve));

function startBridge({ native = true } = {}) {
  const helper = createFakeHelper(createFakeClipboard());
  const bridge = new WindowsInputBridge({ spawnImpl: helper.spawn, resolveNativeHelperPathImpl: () => (native ? 'C:\\fake\\poe2-win-helper.exe' : null) });
  bridge.start();
  return { bridge, helper };
}

/** Holds back one helper answer until release() is called. */
function hold(helper, cmd, value) {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  helper.replies[cmd] = async () => { await gate; return value; };
  return () => { release(); return flush(); };
}

// Makes the app choose the automatic F2 price-check key, which the native helper watches.
async function startWithF2(t) {
  const app = await startMainApp(t, { rendererReady: false });
  const gameConfig = path.join(app.dir, 'documents', 'My Games', 'Path of Exile 2', 'poe2_production_Config.ini');
  fs.mkdirSync(path.dirname(gameConfig), { recursive: true });
  fs.writeFileSync(gameConfig, '[ACTION_KEYS]\nuser_input_mode=wasd\n');
  app.send('overlay:renderer-ready');
  await app.waitFor(() => app.helper.sent('WATCH_POE2_KEY').some((c) => c.arg === 'F2'), 'the F2 watcher');
  await flush();
  return app;
}

test('RC14 the app waits longer for the helper than the helper can need to put the clipboard back', () => {
  const number = (pattern) => Number(HELPER_SOURCE.match(pattern)[1]);
  const chatBudget = number(/MaxChatBudgetMs = (\d+)/);
  const settle = number(/if \(dispatched\) SleepWithMessagePump\((\d+)\)/);
  const recovery = number(/_pendingRecoverySnapshot != null && eofSw\.ElapsedMilliseconds < (\d+)/);
  // 20 attempts, each at most: 8 tries of 10 ms to read the sequence number back, plus a 12 ms pause.
  const restoreAttempts = number(/attempt < (20); attempt\+\+/) * (8 * 10 + 12);
  const worstCase = chatBudget + settle + restoreAttempts + recovery;
  assert.ok(recovery > 1500, 'RC13 gave up after 1.5 seconds');
  assert.ok(CLIPBOARD_RECOVERY_WAIT_MS > worstCase + 1000, `${CLIPBOARD_RECOVERY_WAIT_MS} ms is too short for ${worstCase} ms`);
});

test('RC14 quitting gives the helper its full recovery time and never ends it early', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { bridge, helper } = startBridge();
  helper.onInputClosed = () => {}; // still putting the clipboard back
  let result = null;
  bridge.stopGracefully().then((r) => { result = r; });
  t.mock.timers.tick(CLIPBOARD_RECOVERY_WAIT_MS - 1);
  await flush();
  assert.equal(helper.proc.killed, false, 'RC13 killed the helper after 1.8 seconds, with the only copy of the clipboard');
  assert.equal(result, null);
  helper.proc.exit(0);
  await flush();
  assert.deepEqual(result, { ok: true, forcedKill: false, clipboardRecoveryFailed: false });
});

test('RC14 a helper that never exits is ended and reported as a failed recovery', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { bridge, helper } = startBridge();
  helper.onInputClosed = () => {};
  const stopping = bridge.stopGracefully();
  t.mock.timers.tick(CLIPBOARD_RECOVERY_WAIT_MS);
  assert.deepEqual(await stopping, { ok: false, forcedKill: true, clipboardRecoveryFailed: true });
  assert.equal(helper.proc.killed, true);
});

test('RC14 every abnormal helper exit counts as a failed clipboard recovery', async () => {
  for (const [code, signal] of [[1, null], [3, null], [3762504530, null], [null, 'SIGTERM']]) {
    const { bridge, helper } = startBridge();
    helper.onInputClosed = (proc) => proc.exit(code, signal);
    assert.deepEqual(await bridge.stopGracefully(), { ok: false, forcedKill: false, clipboardRecoveryFailed: true }, `exit code ${code}`);
  }
  const { bridge, helper } = startBridge({ native: false });
  helper.onInputClosed = (proc) => proc.exit(1);
  assert.equal((await bridge.stopGracefully()).clipboardRecoveryFailed, false, 'The PowerShell fallback never holds the clipboard');
});

test('RC14 a helper that stops in the middle of a chat command is reported, during and after quitting', async () => {
  const midChat = startBridge();
  midChat.helper.replies.CHAT = () => { setImmediate(() => midChat.helper.proc.exit(1)); };
  const res = await midChat.bridge.sendChatCommand('/hideout');
  assert.deepEqual(res, { ok: false, value: 'bridge exited', clipboardRestoreFailed: true });

  // The restore is still pending in the helper, and then the helper stops on its own.
  const later = startBridge();
  let warnings = 0;
  later.bridge.onClipboardLost(() => { warnings += 1; });
  later.helper.replies.CHAT = 'sent-clipboard-restore-failed';
  assert.equal((await later.bridge.sendChatCommand('/hideout')).clipboardRestoreFailed, true);
  later.helper.proc.exit(1);
  assert.equal(warnings, 1);

  const quitting = startBridge();
  quitting.helper.replies.CHAT = 'sent-clipboard-restore-failed';
  await quitting.bridge.sendChatCommand('/hideout');
  quitting.bridge.beginShutdown();
  quitting.helper.proc.exit(1); // before stopGracefully() is reached
  assert.equal((await quitting.bridge.stopGracefully()).clipboardRecoveryFailed, true);

  const clean = startBridge();
  clean.bridge.onClipboardLost(() => assert.fail('Nothing was at risk'));
  await clean.bridge.sendChatCommand('/hideout');
  clean.helper.proc.exit(1);
});

test('RC14 the player is told when the clipboard could not be put back while quitting', async (t) => {
  for (const code of [1, 3]) {
    const app = await startMainApp(t);
    app.helper.onInputClosed = (proc) => proc.exit(code);
    assert.equal(app.quit(), true, 'Quitting waits for the workers');
    await app.waitFor(() => app.quits > 0, 'the app to quit');
    assert.equal(app.errorBoxes.length, 1);
    assert.match(app.errorBoxes[0].content, /could not confirm that your clipboard was put back/);
    assert.equal(app.quit(), false, 'The second quit goes through');
  }
  const clean = await startMainApp(t);
  clean.quit();
  await clean.waitFor(() => clean.quits > 0, 'the app to quit');
  assert.deepEqual(clean.errorBoxes, []);
});

test('RC14 quitting turns off every hotkey and the F2 watcher before anything is awaited', async (t) => {
  const app = await startWithF2(t);
  await app.pollFocus();
  assert.ok(app.hotkeys.has('F5'), 'The chat shortcuts were active');
  let finishPob;
  app.pob.closeResult = () => new Promise((resolve) => { finishPob = resolve; });

  const commandsBefore = app.helper.commands.length;
  app.quit();
  // No await yet: all of this is already done.
  assert.equal(app.hotkeys.size, 0);
  assert.deepEqual(app.helper.commands.slice(commandsBefore).map((c) => `${c.cmd} ${c.arg}`), ['WATCH_POE2_KEY OFF']);

  // An F2 press the helper had already seen, a chat click and a focus check all arrive during the wait.
  const pricesBefore = app.sentTo('overlay:open-price-check').length;
  app.helper.emit('EVENT|POE2_KEY|F2|100:200');
  assert.equal((await app.invoke('overlay:chat-command', '/hideout')).ok, false);
  await app.pollFocus();
  await flush();
  assert.equal(app.sentTo('overlay:open-price-check').length, pricesBefore);
  assert.equal(app.hotkeys.size, 0);
  assert.equal(app.helper.commands.length, commandsBefore + 1, 'Nothing more reaches the helper');

  await app.waitFor(() => finishPob, 'the PoB2 worker to be closed');
  finishPob({ ok: true, workerExited: true, profileRemoved: true });
  await app.waitFor(() => app.quits > 0, 'the app to quit');
});

test('RC14 a focus check that is already running cannot bring the chat shortcuts back while quitting', async (t) => {
  const app = await startMainApp(t);
  const releaseTitle = hold(app.helper, 'TITLE', 'Path of Exile 2');
  const poll = app.pollFocus();
  let finishPob;
  app.pob.closeResult = () => new Promise((resolve) => { finishPob = resolve; });
  app.quit();
  await releaseTitle();
  await poll;
  assert.equal(app.hotkeys.size, 0, 'RC13 registered F5 to F7 again here');
  await app.waitFor(() => finishPob, 'the PoB2 worker to be closed');
  finishPob({ ok: true, workerExited: true, profileRemoved: true });
  await app.waitFor(() => app.quits > 0, 'the app to quit');
});

test('RC14 an overlay action that is already running does not open anything while quitting', async (t) => {
  const app = await startMainApp(t);
  const releaseId = hold(app.helper, 'POE_FOREGROUND_ID', '100:200');
  const pressed = [app.hotkeys.get('CommandOrControl+D')(), app.hotkeys.get('Alt+Q')(), app.hotkeys.get('Alt+H')()];
  app.quit();
  await releaseId();
  await Promise.all(pressed);
  await app.waitFor(() => app.quits > 0, 'the app to quit');
  assert.deepEqual(app.messages.filter((m) => /^overlay:open-/.test(m.channel)), []);
  assert.deepEqual(['COPY_ITEM', 'PAUSE', 'CHAT', 'FOCUS_POE'].flatMap((cmd) => app.helper.sent(cmd)), []);
});

test('RC14 hotkeys, F2, chat and the PoB2 engine work again when quitting is called off', async (t) => {
  const app = await startWithF2(t);
  app.pob.closeResult = { ok: false, workerExited: false, profileRemoved: false };
  app.quit();
  await app.waitFor(() => app.errorBoxes.length > 0, 'the message that quitting failed');
  assert.match(app.errorBoxes[0].content, /try Quit again/);
  assert.equal(app.quits, 0);
  assert.equal(app.helper.procs.length, 1, 'The helper was not stopped');

  await app.waitFor(() => app.helper.sent('WATCH_POE2_KEY').at(-1).arg === 'F2', 'the F2 watcher to come back');
  await flush();
  assert.ok(app.hotkeys.has('F9'), 'the Ask Item key while the game moves with WASD');
  await app.pollFocus();
  assert.ok(app.hotkeys.has('F5'));
  assert.equal((await app.invoke('overlay:chat-command', '/hideout')).ok, true);
  assert.equal(app.pobEngine.closing, false, 'RC13 left the PoB2 engine closed for good');
  app.helper.emit('EVENT|POE2_KEY|F2|100:200');
  await app.waitFor(() => app.sentTo('overlay:open-price-check').length > 0, 'F2 to open the price check');

  app.pob.closeResult = { ok: true, workerExited: true, profileRemoved: true };
  app.quit();
  await app.waitFor(() => app.quits > 0, 'the second try to quit');
});

test('RC14 the helper starts again after the services failed to start once', async (t) => {
  const { bridge, helper } = startBridge();
  bridge.stop();
  await flush();
  assert.deepEqual(await bridge.setForegroundScopedKey('F2'), { ok: false, value: 'shutting-down' });
  assert.equal(helper.procs.length, 1, 'Nothing restarts it by accident');
  bridge.cancelShutdown();
  bridge.start();
  assert.equal(helper.procs.length, 2);
  assert.equal(await bridge.isPoe2Running(), true);
  bridge.stop();
  const app = await startMainApp(t);
  assert.equal(app.winInput.isUsingNativeHelper(), true);
});

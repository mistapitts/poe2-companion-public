const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
require('./helpers/isolated-env');

const ROOT = path.resolve(__dirname, '..');
const mainSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'main.js'), 'utf8');
const preloadSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'preload.js'), 'utf8');
const appSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'app.js'), 'utf8').replace(/\r\n/g, '\n');

test('createWindow starts hidden, non-always-on-top, non-focusable, and click-through', () => {
  const winBlock = mainSrc.slice(mainSrc.indexOf('function createWindow()'), mainSrc.indexOf('mainWindow.on(\'blur\''));
  assert.match(winBlock, /show:\s*false/);
  assert.match(winBlock, /alwaysOnTop:\s*false/);
  assert.match(winBlock, /focusable:\s*false/);
  assert.match(winBlock, /setIgnoreMouseEvents\(true,\s*\{\s*forward:\s*true\s*\}\)/);
  assert.doesNotMatch(winBlock, /setAlwaysOnTop\(true/);
});

test('did-finish-load NEVER turns overlay interactive or fires open-tutorial before renderer is ready', () => {
  const start = mainSrc.indexOf("mainWindow.webContents.once('did-finish-load'");
  assert.ok(start > 0, 'did-finish-load handler should exist');
  const block = mainSrc.slice(start, mainSrc.indexOf('});', start) + 3);
  assert.doesNotMatch(block, /setOverlayInteractive\(true\)/, 'did-finish-load must never call setOverlayInteractive(true)');
  assert.doesNotMatch(block, /overlay:open-tutorial/, 'did-finish-load must not send overlay:open-tutorial before renderer-ready');
  assert.match(block, /hideOverlayCompletely\(\)/, 'did-finish-load must keep window hidden and drop alwaysOnTop when idle');
});

test('renderer-ready handshake gates interactive mode and triggers first-run tutorial safely', () => {
  assert.match(preloadSrc, /notifyRendererReady:\s*\(\)\s*=>\s*ipcRenderer\.send\('overlay:renderer-ready'\)/);
  assert.match(mainSrc, /ipcMain\.on\('overlay:renderer-ready'/);
  assert.match(mainSrc, /if\s*\(nextInteractive\s*&&\s*!rendererReady\)\s*\{\s*return;\s*\}/);

  const readyIdx = mainSrc.indexOf("ipcMain.on('overlay:renderer-ready'");
  const readyEnd = mainSrc.indexOf("ipcMain.on('overlay:set-interactive'", readyIdx);
  assert.ok(readyIdx >= 0 && readyEnd > readyIdx, 'renderer-ready handler should have a complete boundary');
  const readyBlock = mainSrc.slice(readyIdx, readyEnd);
  assert.match(readyBlock, /!cfg\.hasSeenTutorial\s*&&\s*!launchedInAutostart/);
  assert.match(readyBlock, /sendToRenderer\('overlay:open-tutorial'\)/);
  assert.doesNotMatch(readyBlock, /setOverlayInteractive\(true\)/, 'renderer openTutorial must reveal UI before calling setInteractive(true)');
});

test('renderer registers onOpenTutorial BEFORE notifying rendererReady and has invisible click failsafe', () => {
  const onTutIdx = appSrc.indexOf('api.onOpenTutorial(');
  const readyCallIdx = appSrc.indexOf('api.notifyRendererReady?.()');
  assert.ok(onTutIdx > 0, 'app.js must register api.onOpenTutorial');
  assert.ok(readyCallIdx > onTutIdx, 'api.notifyRendererReady() must run AFTER api.onOpenTutorial() is registered');

  const openTutIdx = appSrc.indexOf('function openTutorial(');
  const openTutBlock = appSrc.slice(openTutIdx, openTutIdx + 400);
  const unhideIdx = openTutBlock.indexOf("$('tutorial-shell').classList.remove('hidden')");
  const setIntIdx = openTutBlock.indexOf('api.setInteractive(true)');
  assert.ok(unhideIdx > 0 && setIntIdx > unhideIdx, 'openTutorial must show #tutorial-shell BEFORE calling api.setInteractive(true)');

  const closeTutIdx = appSrc.indexOf('async function closeTutorial(');
  const closeTutBlock = appSrc.slice(closeTutIdx, closeTutIdx + 450);
  const hideIdx = closeTutBlock.indexOf("$('tutorial-shell').classList.add('hidden')");
  const clearIntIdx = closeTutBlock.indexOf('api.setInteractive(false)');
  const awaitIdx = closeTutBlock.indexOf('await ');
  assert.ok(hideIdx > 0 && clearIntIdx > hideIdx && (awaitIdx === -1 || clearIntIdx < awaitIdx), 'closeTutorial must hide UI and release interactive lock BEFORE any await');

  assert.match(appSrc, /modalHidden\s*&&\s*tutorialHidden\s*&&\s*!state\.hudEditMode/);
});

test('syncPoe2FocusAndMacros does not keep overlay open on stale inOverlay when modalOrEditInteractive is false', () => {
  assert.doesNotMatch(mainSrc, /if\s*\(modalOrEditInteractive\s*\|\|\s*inOverlay\)/);
  assert.match(mainSrc, /hideOverlayCompletely\(\)/);
});

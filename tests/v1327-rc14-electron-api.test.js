'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
require('./helpers/isolated-env');

const { ELECTRON_VERSION, checkElectronUsage, strict } = require('./helpers/electron-api');
const { createFakeClipboard, fakeNativeImage, jpegDataUrlOf, makePng, startMainApp } = require('./helpers/main-app');
const { createClipboardIo } = require('../overlay/clipboard-io');
const pkg = require('../package.json');

const OVERLAY = path.join(__dirname, '..', 'overlay');

test('RC14 every Electron call in the app exists in the installed electron.d.ts and its Promise is handled', () => {
  assert.equal(ELECTRON_VERSION, pkg.devDependencies.electron.replace(/^[^\d]*/, ''), 'The checked types belong to the Electron that is shipped');
  const files = fs.readdirSync(OVERLAY, { recursive: true }).map((name) => name.replaceAll('\\', '/')).filter((name) => name.endsWith('.js'));
  for (const file of ['main.js', 'pob-bridge.js', 'clipboard-io.js', 'preload.js', 'renderer/app.js']) assert.ok(files.includes(file), file);
  for (const file of files) {
    const source = fs.readFileSync(path.join(OVERLAY, file), 'utf8');
    if (file.startsWith('renderer/')) assert.doesNotMatch(source, /\brequire\s*\(/, `${file} runs in the sandboxed page, which has only what preload.js offers`);
    else assert.deepEqual(checkElectronUsage(source, { processType: /preload/.test(file) ? 'Renderer' : 'Main' }), [], file);
  }
});

test('RC14 the Electron check reports the calls that broke RC13', () => {
  const rc13 = `
    const { clipboard, shell, ipcMain, screen: display } = require('electron');
    const prevImg = clipboard.readImage();
    ipcMain.handle('copy', (_e, text) => { clipboard.writeText(String(text)); return true; });
    const txt = clipboard.readText().trim();
    try { shell.openExternal('ms-screenclip:'); } catch {}
    display.getPrimaryDisplay().bounds;
  `;
  assert.deepEqual(checkElectronUsage(rc13), [
    'line 3: clipboard.readImage does not exist',
    'line 4: clipboard.writeText() returns a Promise that is not awaited',
    'line 5: clipboard.readText() returns a Promise that is not awaited',
    'line 6: shell.openExternal() returns a Promise that is not awaited',
  ]);
  const fixed = `
    const { clipboard, shell } = require('electron');
    const txt = (await clipboard.readText()).trim(); // clipboard.readImage() is gone
    const note = 'clipboard.readImage()' + \`\${await clipboard.has('image/png')} clipboard.readImage()\`;
    shell.openExternal('https://example.com').catch(() => {});
    const copy = (text) => clipboard.writeText(text);
  `;
  assert.deepEqual(checkElectronUsage(fixed), [], 'Awaited, chained and returned Promises, comments and strings are fine');
  assert.deepEqual(checkElectronUsage("const { remote } = require('electron');"), ["'electron' has no remote"]);
  assert.deepEqual(checkElectronUsage('mainWindow.setSkipTaskBar(true); tray.popUpContextMenu();'), ['line 1: BrowserWindow.setSkipTaskBar does not exist']);
});

test('RC14 the test Electron refuses calls the real one does not have', () => {
  const clipboard = strict('Clipboard', { readImage: () => null, readText: async () => '' }, { label: 'clipboard' });
  assert.throws(() => clipboard.readImage(), /clipboard\.readImage does not exist in Electron 45\.8\.2/);
  assert.throws(() => clipboard.writeText('x'), /fake clipboard does not implement writeText/);
});

test('RC14 clipboard pictures are read through ClipboardItem blobs', async () => {
  const fake = createFakeClipboard();
  const io = createClipboardIo({ clipboard: strict('Clipboard', fake.api), nativeImage: fakeNativeImage });

  assert.equal(await io.readImage(), null, 'An empty clipboard is not an error');
  fake.setText('just text');
  assert.equal(await io.readImage(), null, 'Text is not a picture');
  assert.equal(await io.readText(), 'just text');

  const png = makePng(20, 10, 7);
  fake.setPicture(png);
  const first = await io.readImage();
  assert.deepEqual(first.image.getSize(), { width: 20, height: 10 });
  assert.ok(first.image.toPNG().equals(png), 'The picture arrives byte for byte');
  fake.setPicture(png);
  assert.equal((await io.readImage()).sha256, first.sha256, 'The same picture keeps its identity');
  fake.setPicture(makePng(20, 10, 8));
  assert.notEqual((await io.readImage()).sha256, first.sha256, 'Another picture of the same size does not');

  fake.setPicture(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]), 'image/jpeg');
  assert.deepEqual((await io.readImage()).image.getSize(), { width: 8, height: 8 });
  fake.setPicture(Buffer.from('not decodable'), 'image/png');
  assert.equal(await io.readImage(), null);

  fake.state.busy = true;
  await assert.rejects(io.readImage(), /in use by another program/, 'A clipboard that cannot be read is not an empty one');
  assert.equal(await io.readText(), null, 'Neither is one with text on it');
  assert.equal(await io.writeText('x'), false, 'A failed copy is reported');
});

test('RC14 the running app reads and writes text and pictures with the Electron 45 clipboard', async (t) => {
  const app = await startMainApp(t);
  assert.deepEqual(app.errorBoxes, []);
  app.clipboard.setText('Item Class: Rings');
  assert.equal(await app.invoke('overlay:read-clipboard'), 'Item Class: Rings', 'RC13 passed the renderer a Promise here');
  assert.deepEqual(await app.invoke('overlay:read-clipboard-image'), { ok: false, empty: true });

  const picture = makePng(20, 10, 3);
  app.clipboard.setPicture(picture);
  assert.deepEqual(await app.invoke('overlay:read-clipboard-image'), { ok: true, dataUrl: jpegDataUrlOf(picture), width: 20, height: 10 });
  app.clipboard.setPicture(makePng(2800, 20, 3));
  assert.equal((await app.invoke('overlay:read-clipboard-image')).width, 1400, 'Wide pictures are still scaled down');

  assert.equal(await app.invoke('overlay:copy-clipboard', 'copied'), true);
  assert.equal(await app.invoke('overlay:read-clipboard'), 'copied');
  app.clipboard.state.busy = true;
  assert.equal(await app.invoke('overlay:copy-clipboard', 'lost'), false, 'The player must not be told a failed copy worked');
  const busy = await app.invoke('overlay:read-clipboard-image');
  assert.equal(busy.ok, false);
  assert.match(busy.error, /in use/);
});

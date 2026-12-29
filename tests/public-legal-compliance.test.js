'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
require('./helpers/isolated-env');
const {
  defaultLegalAcceptance, makeLegalAcceptance, hasCurrentLegalAcceptance, readLegalDocument,
} = require('../overlay/legal-consent');
const pkg = require('../package.json');

const ROOT = path.resolve(__dirname, '..');
const read = (name) => fs.readFileSync(path.join(ROOT, name), 'utf8');
const main = read('overlay/main.js');
const renderer = read('overlay/renderer/app.js');
const html = read('overlay/renderer/index.html');

// Run the actual main-process entry point against isolated synthetic services.
// No real player data, desktop, clipboard, provider, or game processes are used.
async function mockMain(t, initialConfig = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-legal-test-'));
  const configPath = path.join(dir, 'overlay-config.json');
  if (initialConfig) fs.writeFileSync(configPath, JSON.stringify(initialConfig));
  const handles = new Map(), events = new Map(), hotkeys = new Map(), messages = [];
  const calls = { api: 0, watch: 0, helper: 0, poll: 0, quit: 0, frames: 0, ocr: 0, itemCopy: 0 };
  let mockFrame = { ok: false, code: 'NOT_POE2_FOREGROUND' };
  let foregroundIdentity = '100:200';
  let dialogResponse = 0;
  let changeFocusDuringNotice = false;
  let noticeCount = 0;
  let pausedText = 'GAME PAUSED';
  let trustedEvent;
  let finishPobClose;
  let serverOptions;
  const app = new EventEmitter();
  Object.assign(app, {
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    getPath: () => dir,
    getVersion: () => pkg.version,
    isPackaged: false,
    quit: () => { calls.quit++; },
  });
  const ipcMain = {
    handle(name, cb) {
      assert.equal(handles.has(name), false, name + ' registered twice');
      handles.set(name, cb);
    },
    on(name, cb) { events.set(name, cb); },
  };
  class BrowserWindow extends EventEmitter {
    constructor() {
      super();
      this.webContents = new EventEmitter();
      this.webContents.mainFrame = {};
      this.webContents.setWindowOpenHandler = () => {};
      trustedEvent = { sender: this.webContents, senderFrame: this.webContents.mainFrame };
      this.webContents.send = (channel, payload) => messages.push({ channel, payload });
      this.visible = false;
    }
    setMenu() {}
    setMenuBarVisibility() {}
    setVisibleOnAllWorkspaces() {}
    setIgnoreMouseEvents() {}
    setFocusable() {}
    setAlwaysOnTop() {}
    setSkipTaskbar() {}
    setBounds() {}
    focus() {}
    show() { this.visible = true; }
    showInactive() { this.visible = true; }
    hide() { this.visible = false; }
    isVisible() { return this.visible; }
    isDestroyed() { return false; }
    async loadFile() { setImmediate(() => this.webContents.emit('did-finish-load')); }
  }
  class Tray extends EventEmitter {
    setToolTip() {}
    setContextMenu() {}
  }
  class ClientLogWatcher extends EventEmitter {
    constructor() { super(); this.currentZone = 'The Red Vale'; }
    async start() { calls.watch++; }
    async refreshNow() {}
    stop() {}
  }
  class WindowsInputBridge {
    onForegroundScopedKey() {}
    onForegroundWatchLost() {}
    onForegroundChanged() {}
    onClipboardLost() {}
    async setForegroundScopedKey() { return { ok: true }; }
    start() { calls.helper++; }
    stop() {}
    beginShutdown() {}
    cancelShutdown() {}
    async stopGracefully() { return { ok: true, forcedKill: false, clipboardRecoveryFailed: false }; }
    async captureForegroundPoe2Frame(expected) {
      assert.equal(expected, foregroundIdentity);
      calls.frames++;
      return mockFrame;
    }
    async getForegroundPoe2Identity() { return foregroundIdentity; }
    async shortcutHeld() { return false; }
    async menuVersion() { return '1'; }
    async isPoe2Focused() { return Boolean(foregroundIdentity); }
    async copyHoveredItem() { calls.itemCopy++; return { ok: false }; }
    async ocrImageFile() { calls.ocr++; return pausedText; }
    async sendPauseKey(_key, expected) { assert.equal(expected, foregroundIdentity); return { ok: true, value: 'dispatched' }; }
  }
  const nativeImage = {
    createFromPath: () => ({}),
    createFromDataURL: () => ({
      resize: () => ({}),
      getSize: () => ({ width: 1920, height: 1080 }),
      crop: () => ({ toPNG: () => Buffer.from('synthetic OCR fixture') }),
    }),
  };
  const safeStorage = { isEncryptionAvailable: () => true };
  const electron = {
    app, BrowserWindow, Tray, ipcMain, safeStorage, nativeImage,
    screen: Object.assign(new EventEmitter(), { getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 } }) }),
    Menu: { buildFromTemplate: (items) => items },
    globalShortcut: {
      unregisterAll: () => hotkeys.clear(),
      register: (key, cb) => { hotkeys.set(key, cb); return true; },
    },
    dialog: {
      showErrorBox: (_title, message) => assert.fail(message),
      showMessageBox: async () => {
        noticeCount++;
        assert.equal(calls.frames, 0, 'notice occurs before the first capture');
        if (changeFocusDuringNotice) foregroundIdentity = '101:202';
        return { response: dialogResponse };
      },
    },
    clipboard: {},
    shell: {},
  };
  const DiagnosticLogRecorder = class { record() {} flush() {} };
  const Pob2HeadlessEngine = class { stop() {} close() { return new Promise(resolve => { finishPobClose = resolve; }); } };
  const Pob2Bridge = class { dispose() {} };
  const TradeBrowserManager = class { dispose() {} };
  function createLocalHubServer(options) {
    calls.api++;
    serverOptions = options;
    const server = new EventEmitter();
    server.address = () => ({ port: 4829 });
    server.listen = (_port, host, cb) => {
      assert.equal(host, '127.0.0.1');
      cb();
    };
    server.close = () => {};
    return { server, agentInbox: { configure() {} } };
  }
  const mainRequire = createRequire(path.join(ROOT, 'overlay/main.js'));
  const mockedModules = {
    electron,
    '../hub/server': { createLocalHubServer },
    './client-log': { ClientLogWatcher },
    './win-input': { WindowsInputBridge },
    './trade-browser': { TradeBrowserManager },
    './pob-bridge': { Pob2Bridge },
    './pob-engine': { Pob2HeadlessEngine, warmPobDiscoveryCache() {} },
    './diagnostic-log': { DiagnosticLogRecorder },
  };
  vm.runInNewContext(main, {
    require: (name) => Object.hasOwn(mockedModules, name) ? mockedModules[name] : mainRequire(name),
    __dirname: path.join(ROOT, 'overlay'),
    console, Buffer,
    process: { platform: 'win32', pid: process.pid, argv: [], env: {} },
    setTimeout, clearTimeout,
    setInterval: () => { calls.poll++; return 1; },
    clearInterval: () => {},
  }, { filename: 'main.js' });
  await new Promise((resolve) => setImmediate(resolve));
  t.after(() => {
    app.emit('will-quit');
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return {
    handles, events, hotkeys, messages, calls, configPath, safeStorage,
    serverOptions: () => serverOptions,
    setFrame: (frame) => { mockFrame = frame; },
    setFocus: (identity) => { foregroundIdentity = identity; },
    setNotice: (response, changeFocus = false) => { dialogResponse = response; changeFocusDuringNotice = changeFocus; },
    setPausedText: (text) => { pausedText = text; },
    noticeCount: () => noticeCount,
    ready: () => events.get('overlay:renderer-ready')(trustedEvent),
    trustedEvent: () => trustedEvent,
    beginQuit: (event) => app.emit('before-quit', event),
    finishQuitDrain: (result) => finishPobClose(result),
    invoke: (name, value) => {
      assert.ok(handles.has(name), name + ' unavailable');
      return handles.get(name)(trustedEvent, value);
    },
  };
}

test('first launch starts no API, log watcher, helper, hotkeys, or gameplay IPC before explicit clickwrap', async (t) => {
  const m = await mockMain(t);
  assert.deepEqual({ ...m.calls }, { api: 0, watch: 0, helper: 0, poll: 0, quit: 0, frames: 0, ocr: 0, itemCopy: 0 });
  assert.equal(m.invoke('overlay:get-legal-status').accepted, false);
  assert.equal(m.invoke('overlay:get-legal-document', 'terms').ok, true);
  assert.equal(m.handles.has('overlay:get-local-api-url'), false);
  assert.equal(m.handles.has('overlay:save-client-config'), false);
  assert.equal(m.handles.has('overlay:capture-now'), false);
  assert.equal(m.invoke('overlay:show-legal-welcome').ok, true);
  assert.equal((await m.invoke('overlay:accept-legal-terms', false)).ok, false);
  assert.equal(fs.existsSync(m.configPath), false);
  assert.equal(m.calls.api, 0);

  const accepted = await m.invoke('overlay:accept-legal-terms', true);
  assert.equal(accepted.ok, true);
  assert.equal(m.calls.api, 1);
  assert.equal(m.calls.watch, 1);
  assert.equal(m.calls.helper, 1);
  const stored = JSON.parse(fs.readFileSync(m.configPath, 'utf8')).legalAcceptance;
  assert.equal(stored.accepted, true);
  assert.equal(stored.termsVersion, '1.0.0');
  assert.equal(stored.privacyVersion, '1.1.0');
  assert.equal(stored.edition, 'public');
  assert.equal(stored.appVersion, pkg.version);
  assert.ok(Number.isFinite(Date.parse(stored.acceptedAtUtc)));
  assert.equal(m.serverOptions().safeStorage, m.safeStorage);
  assert.equal(m.serverOptions().isLegalAccepted(), true);
  assert.equal(m.hotkeys.size, 0, 'hotkeys wait for normal renderer readiness');
  m.ready();
  assert.ok(m.hotkeys.has('Alt+S') && m.hotkeys.has('Alt+A'));
  assert.ok(m.messages.some(({ channel }) => channel === 'overlay:open-tutorial'));
  assert.equal(m.calls.poll, 1);
  m.invoke('overlay:save-client-config', { legalAcceptance: { accepted: false }, jitSeen: { voiceDictation: true } });
  assert.equal(m.invoke('overlay:get-legal-status').accepted, true);
  assert.equal(m.invoke('overlay:get-legal-status').jitSeen.voiceDictation, false);
  assert.equal(m.invoke('overlay:acknowledge-legal-notice', 'voiceDictation').ok, true);
  assert.equal(m.invoke('overlay:get-legal-status').jitSeen.voiceDictation, true);
});

test('decline quits while services are idle and material version changes require new acceptance', async (t) => {
  const old = { legalAcceptance: { ...makeLegalAcceptance(true, pkg.version), termsVersion: '0.9.0' }, hasSeenTutorial: true };
  const m = await mockMain(t, old);
  assert.equal(m.invoke('overlay:get-legal-status').accepted, false);
  m.invoke('overlay:show-legal-welcome');
  m.invoke('overlay:decline-legal-terms');
  assert.equal(m.calls.quit, 1);
  assert.equal(m.calls.api, 0);
  assert.equal(m.calls.watch, 0);
});

test('current acceptance starts the normal returning-user runtime without a welcome gate', async (t) => {
  const m = await mockMain(t, { legalAcceptance: makeLegalAcceptance(true, pkg.version), hasSeenTutorial: true });
  assert.equal(m.invoke('overlay:get-legal-status').accepted, true);
  assert.equal(m.calls.api, 1);
  assert.equal(m.calls.watch, 1);
  assert.equal(m.invoke('overlay:show-legal-welcome').ok, false);
  m.ready();
  assert.equal(m.messages.some(({ channel }) => channel === 'overlay:open-tutorial'), false);
});

test('Alt+S and Alt+A reject an unverified foreground and reuse a single game frame for pause OCR', async (t) => {
  const m = await mockMain(t, { legalAcceptance: makeLegalAcceptance(true, pkg.version), hasSeenTutorial: true });
  m.ready();
  m.setFocus(null);
  await m.hotkeys.get('Alt+A')();
  let last = m.messages.filter(({ channel }) => channel === 'overlay:open-ask').at(-1).payload;
  assert.equal(last.screenshotBase64, null);
  assert.equal(last.captureError, 'NOT_POE2_FOREGROUND');
  assert.equal(m.calls.itemCopy, 0);
  assert.equal(m.calls.frames, 0);
  assert.equal(m.calls.ocr, 0);
  assert.equal(m.noticeCount(), 0);
  m.setFocus('100:200');
  const fixture = 'data:image/png;base64,c3ludGhldGlj';
  m.setFrame({ ok: true, dataUrl: fixture });
  await m.hotkeys.get('Alt+S')();
  last = m.messages.filter(({ channel }) => channel === 'overlay:open-ask').at(-1).payload;
  assert.equal(last.screenshotBase64, fixture);
  assert.equal(last.captureError, null);
  assert.equal(m.calls.frames, 1, 'one native frame per hotkey even with pause OCR');
  assert.equal(m.calls.ocr, 1);
  const cs = read('overlay/win-helper/Poe2WinHelper.cs');
  assert.match(cs, /GetWindowThreadProcessId\(hwnd, out pid\)/);
  assert.match(cs, /\^PathOfExile\\w\*\$/, 'every client of the game: Steam, Epic, standalone');
  assert.match(cs, /proc\.MainWindowHandle != hwnd/);
  assert.match(cs, /GetVerifiedPoe2ForegroundWindow\(\) != hwnd/);
  assert.match(cs, /Native\.PrintWindow\(hwnd, hdc, 2\)/);
  assert.doesNotMatch(main, /desktopCapturer|getSources\(/);
  assert.match(main, /autoPauseOnOpen:\s*true/);
  const openAsk = renderer.slice(renderer.indexOf('api.onOpenAsk('), renderer.indexOf('api.onOpenPriceCheck('));
  assert.match(openAsk, /renderAskChips\(\)/);
  assert.doesNotMatch(openAsk, /submitAsk\(/);
});

test('first screenshot notice is affirmative, pre-acquisition, and preserves the focused game identity', async (t) => {
  const m = await mockMain(t, { legalAcceptance: makeLegalAcceptance(true, pkg.version), hasSeenTutorial: true });
  m.ready();
  m.setNotice(1);
  await m.hotkeys.get('Alt+S')();
  assert.equal(m.calls.frames, 0);
  assert.equal(m.invoke('overlay:get-legal-status').jitSeen.screenCapture, false);
  assert.equal(m.invoke('overlay:acknowledge-legal-notice', 'screenCapture').ok, false);
  m.setNotice(0, true);
  await m.hotkeys.get('Alt+A')();
  assert.equal(m.calls.frames, 0);
  assert.equal(m.calls.itemCopy, 0);
  assert.equal(m.invoke('overlay:get-legal-status').jitSeen.screenCapture, true);
  m.setNotice(0);
  m.setFrame({ ok: true, dataUrl: 'data:image/png;base64,c3ludGhldGlj' });
  m.setPausedText('ordinary zone text');
  await m.hotkeys.get('Alt+S')();
  assert.equal(m.calls.frames, 1);
  assert.equal(m.noticeCount(), 2, 'notice persists after affirmative continuation');
  const last = m.messages.filter(({ channel }) => channel === 'overlay:open-ask').at(-1).payload;
  assert.equal(last.gamePaused, false);
  assert.equal(last.pauseReason, 'pause-dispatched-unconfirmed');
});

test('privileged IPC and legal acceptance reject both foreign webContents and subframes', async (t) => {
  const m = await mockMain(t);
  const trusted = m.trustedEvent();
  assert.throws(() => m.handles.get('overlay:accept-legal-terms')({ sender: {}, senderFrame: trusted.senderFrame }, true), /Untrusted/);
  assert.throws(() => m.handles.get('overlay:accept-legal-terms')({ sender: trusted.sender, senderFrame: {} }, true), /Untrusted/);
  assert.equal(m.calls.api, 0);
  m.invoke('overlay:show-legal-welcome');
  assert.equal((await m.invoke('overlay:accept-legal-terms', true)).ok, true);
  assert.throws(() => m.handles.get('overlay:get-local-api-token')({ sender: trusted.sender, senderFrame: {} }), /Untrusted/);
  assert.throws(() => m.handles.get('overlay:capture-now')({ sender: {}, senderFrame: trusted.senderFrame }, 'screen'), /Untrusted/);
  m.events.get('overlay:renderer-ready')({});
  assert.equal(m.hotkeys.size, 0);
  m.ready();
  assert.ok(m.hotkeys.size > 0);
});

test('Quit waits until the headless calculation worker confirms exit', async (t) => {
  const m = await mockMain(t, { legalAcceptance: makeLegalAcceptance(true, pkg.version), hasSeenTutorial: true });
  let prevented = false;
  m.beginQuit({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(m.calls.quit, 0);
  await new Promise(resolve => setImmediate(resolve));
  m.finishQuitDrain({ ok: true, workerExited: true, profileRemoved: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(m.calls.quit, 1);
});

test('clickwrap documents are fixed offline bundle paths, with versioned affirmative acceptance', () => {
  assert.equal(hasCurrentLegalAcceptance({ legalAcceptance: defaultLegalAcceptance() }), false);
  assert.throws(() => makeLegalAcceptance(false, pkg.version));
  const current = makeLegalAcceptance(true, pkg.version, new Date('2026-12-20T12:00:00Z'));
  assert.equal(hasCurrentLegalAcceptance({ legalAcceptance: current }), true);
  assert.equal(hasCurrentLegalAcceptance({ legalAcceptance: { ...current, privacyVersion: '0.9.0' } }), false);
  assert.equal(readLegalDocument('../package.json').ok, false);
  assert.equal(readLegalDocument('__proto__').ok, false);
  const terms = readLegalDocument('terms');
  const privacy = readLegalDocument('privacy');
  assert.equal(terms.ok, true);
  assert.equal(privacy.ok, true);
  assert.match(terms.text, /Version 1\.0\.0/);
  assert.match(terms.text, /This product isn't affiliated with or endorsed by Grinding Gear Games in any way\./);
  for (const phrase of ['AS IS', 'MERCHANTABILITY', 'HARDCORE', '1668', '$10.00', '2024/2853', 'Article 50']) assert.ok(terms.text.includes(phrase), phrase);
  assert.match(privacy.text, /127\.0\.0\.1/);
  assert.match(privacy.text, /safeStorage/);
  assert.match(privacy.text, /30 days/);
  assert.equal(readLegalDocument('licenses').ok, true);
  for (const file of ['docs/**/*', 'LICENSE', 'THIRD_PARTY_NOTICES.txt']) assert.ok(pkg.build.files.includes(file));
  assert.match(pkg.scripts['dist:win'], /generate-third-party-notices\.js/);
  assert.ok(fs.existsSync(path.join(ROOT, 'scripts/generate-third-party-notices.js')));
  assert.match(read('THIRD_PARTY_NOTICES.txt'), /express/i);
});

test('renderer clickwrap precedes normal startup and optional checks are controllable; Gemini notice is non-blocking', () => {
  const gate = renderer.slice(renderer.indexOf('async function init()'), renderer.indexOf('async function init()') + 900);
  assert.ok(gate.indexOf('await requireLegalAcceptance()') >= 0);
  assert.ok(gate.indexOf('await requireLegalAcceptance()') < gate.indexOf('api.getLocalApiUrl()'));
  assert.match(renderer, /if \(state\.clientConfig\?\.autoCheckUpdatesAndGuides !== false\) \{\s*localFetch\('\/api\/campaign\/sync'/);
  assert.match(renderer, /if \(!manual && state\.clientConfig\?\.autoCheckUpdatesAndGuides === false\) return/);
  assert.match(html, /id="legal-welcome-modal"/);
  const checkbox = html.match(/<input[^>]*id="legal-accept-checkbox"[^>]*>/)[0];
  assert.doesNotMatch(checkbox, /\bchecked\b/);
  assert.match(html, /id="legal-accept-btn"[^>]*disabled/);
  assert.match(html, /Accept &amp; Start Setup Guide/);
  assert.match(html, /Decline &amp; Quit/);
  assert.match(renderer, /if \(!checkbox\.checked\) return/);
  assert.match(html, /Google's Gemini API requires users to be 18 or older/);
  assert.match(html, /model improvement and human review/);
  assert.doesNotMatch(renderer + html + main, /aiAge18Confirmed|confirmGeminiAge/);
  assert.match(renderer, /acknowledgeLegalNotice\('voiceDictation'\)/);
  assert.match(main, /async function confirmScreenCaptureNotice\(/);
});

test('public-facing product wording has no private edition or remote-service references or blanket safety promises', () => {
  const content = ['README.md', 'docs/TERMS_OF_USE.md', 'docs/PRIVACY_NOTICE.md', 'overlay/renderer/index.html', 'overlay/renderer/app.js', 'overlay/renderer/guide.js', 'overlay/renderer/styles.css'].map(read).join('\n');
  assert.doesNotMatch(content, /\bsqu(?:ad|adron)s?\b|\.onrender\.com|100% GGG.safe|100% Read.Only|Full PoE\.Ninja Hub|1:1 mirror/i);
  assert.match(content, /Economy Overview \(Data via poe\.ninja\)/);
});

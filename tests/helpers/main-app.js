'use strict';

// Runs the real overlay/main.js with its real modules. Only what a test must never touch is replaced:
// Electron itself (a fake that cannot offer more than electron.d.ts), the native helper process, the
// PoB2 worker, and the hub's fixed port, which the player's own running app may be using.

const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const isolated = require('./isolated-env');
const { strict, strictElectron } = require('./electron-api');

const ROOT = path.resolve(__dirname, '..', '..');
const OVERLAY = path.join(ROOT, 'overlay') + path.sep;
const pkg = require('../../package.json');
const { makeLegalAcceptance } = require('../../overlay/legal-consent');

/** A real PNG file. Different seeds give different pictures. */
function makePng(width = 4, height = 4, seed = 1) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc((width * 3 + 1) * height, seed);
  for (let y = 0; y < height; y += 1) rows[y * (width * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

/** Electron 45's clipboard: every call returns a Promise and pictures are blobs inside ClipboardItems. */
function createFakeClipboard() {
  const state = { sequence: 100, data: {}, busy: false, reads: 0 };
  const put = (data) => { state.data = data; state.sequence += 1; };
  const check = () => { state.reads += 1; if (state.busy) throw new Error('The clipboard is in use by another program'); };
  return {
    state,
    setText: (text) => put({ 'text/plain': Buffer.from(text, 'utf8') }),
    setPicture: (bytes, type = 'image/png') => put({ [type]: bytes }),
    clear: () => put({}),
    api: {
      async readText() { check(); return (state.data['text/plain'] || '').toString('utf8'); },
      async writeText(text) { check(); put({ 'text/plain': Buffer.from(text, 'utf8') }); },
      async read() {
        check();
        const data = state.data;
        if (!Object.keys(data).length) return [];
        return [strict('ClipboardItem', {
          types: Object.keys(data),
          async getType(type) {
            if (!data[type]) throw new DOMException(`The type ${type} was not found`, 'NotFoundError');
            return new Blob([data[type]], { type });
          },
        })];
      },
    },
  };
}

function fakeImage(bytes, size = null) {
  const isPng = bytes.length > 24 && bytes.toString('latin1', 1, 4) === 'PNG';
  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
  const { width, height } = size || (isPng ? { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) } : { width: isJpeg ? 8 : 0, height: isJpeg ? 8 : 0 });
  const digest = crypto.createHash('sha256').update(bytes).digest('hex');
  return strict('NativeImage', {
    isEmpty: () => width === 0,
    getSize: () => ({ width, height }),
    resize: (options) => fakeImage(bytes, { width: options.width, height: options.height || Math.round((height * options.width) / width) }),
    crop: (rect) => fakeImage(bytes, rect),
    toPNG: () => bytes,
    // Names its source picture, so a test can tell which one the app used.
    toJPEG: () => Buffer.from(`JPEG of ${digest}`),
    toDataURL: () => `data:image/png;base64,${bytes.toString('base64')}`,
  });
}

const jpegDataUrlOf = (bytes) => `data:image/jpeg;base64,${fakeImage(bytes).toJPEG().toString('base64')}`;

const fakeNativeImage = {
  createFromBuffer: (bytes) => fakeImage(bytes),
  createFromDataURL: (url) => fakeImage(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'), /^data:image\/svg/.test(url) ? { width: 32, height: 32 } : null),
};

/** The native helper as a process: answers commands on stdout and exits when its input is closed. */
function createFakeHelper(clipboard) {
  const helper = {
    commands: [],
    procs: [],
    foreground: 'Path of Exile 2',
    // command -> answer, or a function of its argument. `undefined` means the helper never answers.
    replies: {
      TITLE: () => helper.foreground,
      POE_FOREGROUND_ID: () => (helper.foreground === 'Path of Exile 2' ? '100:200' : ''),
      POE_RUNNING: '1',
      POE_PATH: '',
      POB_WINDOW: 'not-found',
      CLIP_SEQ: () => String(clipboard.state.sequence),
      IS_SNIP_ACTIVE: '0',
      WATCH_POE2_KEY: (arg) => (arg === 'OFF' ? 'off' : 'watching'),
      CHAT: 'sent',
      PAUSE: 'dispatched',
      FOCUS_POE: 'focused',
      LIST_BROWSER_WINDOWS_DETAILED: '',
    },
    onInputClosed: (proc) => proc.exit(0),
    sent: (cmd) => helper.commands.filter((c) => c.cmd === cmd),
    get proc() { return helper.procs.at(-1); },
    emit: (line) => helper.proc.stdout.emit('data', Buffer.from(`${line}\n`, 'utf8')),
  };
  helper.spawn = () => {
    const proc = new EventEmitter();
    proc.exited = false;
    proc.killed = false;
    proc.exit = (code, signal = null) => { if (!proc.exited) { proc.exited = true; proc.emit('exit', code, signal); } };
    proc.kill = () => { proc.killed = true; setImmediate(() => proc.exit(null, 'SIGTERM')); return true; };
    proc.stdout = new EventEmitter();
    proc.stdin = new EventEmitter();
    proc.stdin.write = (line) => {
      const [id, cmd, ...rest] = line.trim().split('|');
      const arg = rest.join('|');
      helper.commands.push({ cmd, arg });
      const reply = helper.replies[cmd];
      setImmediate(async () => {
        const value = await (typeof reply === 'function' ? reply(arg) : reply);
        if (value !== undefined && !proc.exited) proc.stdout.emit('data', Buffer.from(`OK|${id}|${value}\n`, 'utf8'));
      });
    };
    proc.stdin.end = () => setImmediate(() => helper.onInputClosed(proc));
    helper.procs.push(proc);
    return proc;
  };
  return helper;
}

/**
 * Starts the app as a returning player and resolves once its services run and the renderer is ready.
 * `files` are written into the data folder first, e.g. { 'builds/hero.json': '...' }.
 */
async function startMainApp(t, { config = {}, files = {}, clientLog = '', packaged = true, oldSourceData = null, rendererReady = true } = {}) {
  const dir = fs.mkdtempSync(path.join(isolated.root, 'main-app-'));
  const userData = path.join(dir, 'appdata', 'poe2-companion-public');
  const logPath = path.join(dir, 'Client.txt');
  const write = (target, content) => {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, typeof content === 'string' || Buffer.isBuffer(content) ? content : JSON.stringify(content));
  };
  write(logPath, clientLog);
  // Its own PoB2 settings, so a guided import never looks at the builds the player saves meanwhile.
  const pobBuilds = path.join(dir, 'pob2', 'Builds');
  fs.mkdirSync(pobBuilds, { recursive: true });
  write(path.join(dir, 'pob2', 'Settings.xml'), `<PathOfBuilding2><Misc buildPath="${pobBuilds}"/><Accounts lastToken="signed-in-token"/></PathOfBuilding2>`);
  const baseConfig = {
    legalAcceptance: makeLegalAcceptance(true, pkg.version),
    jitSeen: { screenCapture: true },
    hasSeenTutorial: true,
    autoCheckUpdatesAndGuides: false,
    clientLogPath: logPath,
    pobCustomDir: path.join(dir, 'pob2'),
    ...config,
  };
  if (config !== null && !oldSourceData) write(path.join(userData, 'overlay-config.json'), baseConfig);
  for (const [name, content] of Object.entries(files)) write(path.join(userData, name), content);
  if (oldSourceData) {
    write(path.join(dir, 'appdata', 'Electron', 'overlay-config.json'), baseConfig);
    for (const [name, content] of Object.entries(oldSourceData)) write(path.join(dir, 'appdata', 'Electron', name), content);
  }

  const clipboard = createFakeClipboard();
  const helper = createFakeHelper(clipboard);
  const handles = new Map();
  const listeners = new Map();
  const app = {
    dir, userData, logPath, pobBuilds, clipboard, helper, messages: [], hotkeys: new Map(), errorBoxes: [], opened: [], windows: [], quits: 0, hubServer: null, intervals: [],
    pob: { closes: 0, closeResult: { ok: true, workerExited: true, profileRemoved: true }, exportResult: null },
  };

  const electronApp = new EventEmitter();
  const paths = { userData, appData: path.join(dir, 'appdata'), documents: path.join(dir, 'documents') };
  Object.assign(electronApp, {
    isPackaged: packaged,
    requestSingleInstanceLock: () => true,
    whenReady: async () => {},
    getVersion: () => pkg.version,
    getPath: (name) => paths[name] || dir,
    setPath: (name, target) => { paths[name] = target; },
    getAppPath: () => ROOT,
    setLoginItemSettings() {},
    quit() { app.quits += 1; },
  });
  class BrowserWindow extends EventEmitter {
    constructor() {
      super();
      const contents = new EventEmitter();
      Object.assign(contents, {
        mainFrame: {}, session: { setPermissionRequestHandler() {} }, setWindowOpenHandler() {},
        send: (channel, payload) => app.messages.push({ channel, payload: payload === undefined ? payload : structuredClone(payload) }),
      });
      Object.assign(this, { webContents: contents, visible: false, destroyed: false, isFocusable: () => true, isFocused: () => false });
      const win = strict('BrowserWindow', this);
      app.windows.push(win);
      return win;
    }
    show() { this.visible = true; }
    showInactive() { this.visible = true; }
    hide() { this.visible = false; }
    isVisible() { return this.visible; }
    isDestroyed() { return this.destroyed; }
    close() { this.destroyed = true; this.emit('closed'); }
    destroy() { this.close(); }
    async loadFile() { setImmediate(() => this.webContents.emit('did-finish-load')); }
    async loadURL() { if (app.pageError) throw app.pageError; }
  }
  for (const name of ['setMenu', 'setMenuBarVisibility', 'setVisibleOnAllWorkspaces', 'setIgnoreMouseEvents', 'setFocusable', 'setAlwaysOnTop',
    'setSkipTaskbar', 'setBounds', 'focus', 'blur']) BrowserWindow.prototype[name] = function noop() {};
  class Tray extends EventEmitter {
    constructor() { super(); }
    setToolTip() {}
    setContextMenu() {}
    popUpContextMenu() {}
  }
  const electron = strictElectron({
    app: electronApp,
    BrowserWindow,
    Tray,
    Menu: { buildFromTemplate: (items) => items },
    clipboard: clipboard.api,
    nativeImage: fakeNativeImage,
    ipcMain: {
      handle: (channel, fn) => handles.set(channel, fn),
      removeHandler: (channel) => handles.delete(channel),
      on: (channel, fn) => listeners.set(channel, fn),
      removeListener: (channel) => listeners.delete(channel),
    },
    screen: { getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }) },
    shell: {
      openExternal: async (url) => { app.opened.push(url); app.onOpenExternal?.(url); },
      openPath: async (target) => { app.opened.push(target); return ''; },
    },
    globalShortcut: {
      register: (key, fn) => { app.hotkeys.set(key, fn); return true; },
      unregister: (key) => { app.hotkeys.delete(key); },
      unregisterAll: () => app.hotkeys.clear(),
    },
    dialog: {
      showErrorBox: (title, content) => { app.errorBoxes.push({ title, content }); },
      showMessageBox: async () => ({ response: 0 }),
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    },
    safeStorage: { isEncryptionAvailable: () => false },
  });

  // Fresh copies of the app's modules, all seeing the fake Electron.
  const electronPath = require.resolve('electron');
  const savedElectron = require.cache[electronPath];
  const forgetOverlay = () => { for (const file of Object.keys(require.cache)) if (file.startsWith(OVERLAY)) delete require.cache[file]; };
  forgetOverlay();
  require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: electron, children: [], paths: [] };
  const replaceExports = (id, make) => {
    const file = require.resolve(id);
    const real = require(id);
    const before = require.cache[file].exports;
    require.cache[file].exports = { ...real, ...make(real) };
    return () => { if (require.cache[file]) require.cache[file].exports = before; };
  };
  replaceExports('../../overlay/win-input', ({ WindowsInputBridge }) => ({
    WindowsInputBridge: class extends WindowsInputBridge {
      constructor() {
        super({ spawnImpl: helper.spawn, resolveNativeHelperPathImpl: () => 'C:\\fake\\poe2-win-helper.exe' });
        app.winInput = this;
      }
    },
  }));
  replaceExports('../../overlay/pob-engine', ({ Pob2HeadlessEngine }) => ({
    warmPobDiscoveryCache() {},
    Pob2HeadlessEngine: class extends Pob2HeadlessEngine {
      constructor() { super(); app.pobEngine = this; }
      getAvailability() { return { available: false, reason: 'Not installed in tests' }; }
      async close() { app.pob.closes += 1; await super.close(); return typeof app.pob.closeResult === 'function' ? app.pob.closeResult() : app.pob.closeResult; }
      async sendCommand(payload) { return app.pob.answer ? app.pob.answer(payload) : super.sendCommand(payload); }
    },
  }));
  replaceExports('../../overlay/pob-bridge', ({ Pob2Bridge }) => ({
    Pob2Bridge: class extends Pob2Bridge {
      constructor(options) { super(options); app.pobBridge = this; }
      // Never opens the player's own Path of Building 2.
      async launchPobIfNeeded() { return { ok: true, alreadyRunning: true }; }
      async installAndLaunch() { return { ok: false, error: 'Not installed in tests' }; }
    },
  }));
  replaceExports('../../overlay/client-log', ({ ClientLogWatcher }) => ({
    ClientLogWatcher: class extends ClientLogWatcher {
      constructor(...args) { super(...args); app.logWatcher = this; }
      // Never falls back to the log of an installed game.
      async _resolveFilePath() { return this.customPath && fs.existsSync(this.customPath) ? this.customPath : null; }
    },
  }));
  const restoreHub = replaceExports('../../hub/server', ({ createLocalHubServer }) => ({
    createLocalHubServer: (options) => {
      const hub = createLocalHubServer(options);
      const listen = hub.server.listen.bind(hub.server);
      hub.server.listen = (_port, host, done) => listen(0, host, done);
      Object.assign(app, { hubServer: hub.server, agentInbox: hub.agentInbox });
      return hub;
    },
  }));

  // Timers of the app must not keep the test process alive, and the focus poll is run by the test.
  const { setTimeout: realTimeout, setInterval: realInterval } = globalThis;
  globalThis.setTimeout = (...args) => { const timer = realTimeout(...args); timer.unref(); return timer; };
  globalThis.setInterval = (fn, ms, ...args) => {
    const isFocusPoll = fn.name === 'syncPoe2FocusAndMacros';
    const timer = realInterval(isFocusPoll ? () => {} : fn, ms, ...args);
    timer.unref();
    if (isFocusPoll) app.focusPoll = { run: fn, timer };
    return timer;
  };
  delete globalThis._poe2MacroLastAt;

  t.after(async () => {
    electronApp.emit('will-quit');
    app.logWatcher?.stop();
    app.agentInbox?.stopWatching();
    if (app.hubServer?.listening) { app.hubServer.closeAllConnections(); await new Promise((resolve) => app.hubServer.close(resolve)); }
    globalThis.setTimeout = realTimeout;
    globalThis.setInterval = realInterval;
    restoreHub();
    forgetOverlay();
    if (savedElectron) require.cache[electronPath] = savedElectron; else delete require.cache[electronPath];
    fs.rmSync(dir, { recursive: true, force: true });
  });

  require('../../overlay/main.js');
  const waitFor = async (check, what) => {
    const deadline = Date.now() + 5000;
    while (!check()) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}; errors shown: ${JSON.stringify(app.errorBoxes)}`);
      await new Promise((resolve) => realTimeout(resolve, 5));
    }
  };
  await waitFor(() => handles.has('overlay:capture-now') && app.windows.length > 0, 'the app to start');

  const trustedEvent = () => { const { webContents } = app.windows[0]; return { sender: webContents, senderFrame: webContents.mainFrame }; };
  Object.assign(app, {
    electronApp,
    waitFor,
    sleep: (ms) => new Promise((resolve) => realTimeout(resolve, ms)),
    invoke: (channel, payload) => handles.get(channel)(trustedEvent(), payload),
    send: (channel, payload) => listeners.get(channel)(trustedEvent(), payload),
    sentTo: (channel) => app.messages.filter((m) => m.channel === channel).map((m) => m.payload),
    readConfig: () => JSON.parse(fs.readFileSync(path.join(userData, 'overlay-config.json'), 'utf8')),
    pollFocus: () => app.focusPoll.run(),
    /** The game writes these lines, and the app looks at its log. */
    async gameLogs(...lines) {
      fs.appendFileSync(logPath, lines.flat().map((line) => `${line}\r\n`).join(''));
      await app.logWatcher._poll();
    },
    quit() {
      let prevented = false;
      electronApp.emit('before-quit', { preventDefault() { prevented = true; } });
      return prevented;
    },
  });
  if (rendererReady) app.send('overlay:renderer-ready');
  return app;
}

module.exports = { createFakeClipboard, createFakeHelper, fakeNativeImage, jpegDataUrlOf, makePng, startMainApp };

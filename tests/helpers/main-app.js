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
    resize: (options) => (width ? fakeImage(bytes, { width: options.width, height: options.height || Math.round((height * options.width) / width) }) : fakeImage(bytes)),
    crop: (rect) => fakeImage(bytes, rect),
    toPNG: () => bytes,
    // Names its source picture, so a test can tell which one the app used.
    toJPEG: () => Buffer.from(`JPEG of ${digest}`),
    toDataURL: () => `data:image/png;base64,${bytes.toString('base64')}`,
  });
}

const jpegDataUrlOf = (bytes) => `data:image/jpeg;base64,${fakeImage(bytes).toJPEG().toString('base64')}`;

// What a test can see of a fake window and the app cannot ask for: visible, ignoresMouse, onTop, bounds, destroyed.
const AS_SEEN = Symbol('as seen');
const look = (win) => win[AS_SEEN];

// Like the real one, it does not know SVG: such a picture is empty.
const fakeNativeImage = {
  createFromBuffer: (bytes) => fakeImage(bytes),
  createFromDataURL: (url) => fakeImage(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64')),
  createFromPath: (file) => fakeImage(fs.existsSync(file) ? fs.readFileSync(file) : Buffer.alloc(0)),
};

/** The native helper as a process: answers commands on stdout and exits when its input is closed. */
function createFakeHelper(clipboard) {
  const helper = {
    commands: [],
    procs: [],
    foreground: 'Path of Exile 2',
    monitor: '0,0,1920,1080',
    gameWindow: '100,100,1280,720',
    underPoint: 'other', // what Windows shows right under the overlay: 'poe2' or 'other'
    // command -> answer, or a function of its argument. `undefined` means the helper never answers.
    replies: {
      TITLE: () => helper.foreground,
      POE_FOREGROUND_ID: () => (helper.foreground === 'Path of Exile 2' ? '100:200' : ''),
      POE_RUNNING: '1',
      POE_PATH: '',
      POE_MONITOR: () => (helper.foreground === 'Path of Exile 2' ? helper.monitor : 'not-found'),
      POE_WINDOW: () => helper.gameWindow
        ? helper.gameWindow + (helper.foreground === 'Path of Exile 2' ? ',1' : ',0') : 'not-found',
      POE_UNDER_POINT: () => JSON.stringify({ ok: true, underPoint: helper.underPoint }),
      LOWER_OVERLAY_BEHIND_FG: () => JSON.stringify({ ok: true, lowered: true, behindFg: helper.foreground !== 'Path of Exile 2' }),
      POB_WINDOW: 'not-found',
      CLIP_SEQ: () => String(clipboard.state.sequence),
      CLIP_STATE: () => `${clipboard.state.sequence},0,0`,
      IS_SNIP_ACTIVE: '0',
      WATCH_POE2_KEY: (arg) => (arg === 'OFF' ? 'off' : 'watching'),
      CHAT: 'sent',
      MENU_VERSION: '1',
      SHORTCUT_HELD: '0',
      PAUSE: 'dispatched',
      FOREGROUND_OWNER: () => helper.foreground === 'Path of Exile 2' ? 'game' : 'unknown',
      INTERACTIVE_SESSION: 'updated',
      FOCUS_POE: 'focused',
      FOCUS_HANDOFF_STATE: '100:200|1',
      CAPTURE_PAUSE_OCR: async (arg) => {
        if (helper.foreground !== 'Path of Exile 2') return 'NOT_POE2_FOREGROUND';
        const readFgId = () => (typeof helper.replies.POE_FOREGROUND_ID === 'function'
          ? helper.replies.POE_FOREGROUND_ID()
          : String(helper.replies.POE_FOREGROUND_ID || ''));
        const expectedId = readFgId();
        if (arg && arg !== expectedId) return 'NOT_POE2_FOREGROUND';
        const ocrReply = helper.replies.OCR_FILE;
        const rawOcr = await (typeof ocrReply === 'function' ? ocrReply('') : ocrReply);
        if (helper.foreground !== 'Path of Exile 2') return 'NOT_POE2_FOREGROUND';
        if (arg && arg !== readFgId()) return 'NOT_POE2_FOREGROUND';
        if (rawOcr === 'OCR_UNAVAILABLE' || rawOcr === 'OCR_TIMEOUT' || rawOcr === 'OCR_ERROR') return rawOcr;
        const id = arg && /^\d+:\d+$/.test(arg) ? arg : (expectedId || '100:200');
        if (rawOcr === 'OCR_EMPTY') return `CAPTURE_OCR_EMPTY|${id}|1920x1080`;
        const text = typeof rawOcr === 'string' && rawOcr.startsWith('B64:')
          ? Buffer.from(rawOcr.slice(4), 'base64').toString('utf8')
          : String(rawOcr || '');
        const lines = text.split(/\r?\n/).filter((l) => l.length > 0);
        if (!lines.length) return `CAPTURE_OCR_EMPTY|${id}|1920x1080`;
        const encoded = Buffer.from(lines.map((l) => (l.includes('\t') ? l : `-\t${l}`)).join('\n'), 'utf8').toString('base64');
        return `CAPTURE_OCR_OK|${id}|1920x1080|${encoded}`;
      },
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
        if (value !== undefined && !proc.exited) {
          if (value && typeof value === 'object' && value.ok === false) {
            proc.stdout.emit('data', Buffer.from(`ERR|${id}|${value.value || 'error'}\n`, 'utf8'));
          } else {
            proc.stdout.emit('data', Buffer.from(`OK|${id}|${value}\n`, 'utf8'));
          }
        }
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
 * With `untilTerms` it resolves as soon as the app can ask the player to accept the terms.
 */
async function startMainApp(t, { config = {}, files = {}, clientLog = '', packaged = true, oldSourceData = null, rendererReady = true, untilTerms = false, refusedPorts = {}, loginItem = null, configuredPriceFeed = null } = {}) {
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
    hotkeysOfOthers: new Set(), // keys that Windows refuses, because another program has them
    loginSettings: [],
    questions: [], // what the app asked in message boxes
    triedPorts: [],
    displays: [{ bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }],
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
    getLoginItemSettings() {
      const item = app.loginSettings.at(-1) || loginItem;
      return { openAtLogin: Boolean(item?.openAtLogin), launchItems: item ? [{ ...item, args: item === loginItem && item.args || [] }] : [] };
    },
    setLoginItemSettings(settings) { app.loginSettings.push(settings); },
    quit() { app.quits += 1; },
  });
  class BrowserWindow extends EventEmitter {
    constructor() {
      super();
      const contents = new EventEmitter();
      Object.assign(contents, {
        mainFrame: {}, session: { setPermissionRequestHandler() {} }, setWindowOpenHandler() {},
        send: (channel, payload) => app.messages.push({ channel, payload: payload === undefined ? payload : structuredClone(payload) }),
        reloads: 0,
        reload: () => { contents.reloads += 1; },
      });
      Object.assign(this, { [AS_SEEN]: this, webContents: contents, visible: false, destroyed: false, isFocusable: () => true, isFocused: () => false, ignoresMouse: false, onTop: false, bounds: null });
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
    async loadFile(file) {
    this.webContents.mainFrame.url = require('node:url').pathToFileURL(file).href;
    setImmediate(() => this.webContents.emit('did-finish-load'));
  }
    async loadURL(url) {
      for (const next of [url, app.pageInstead]) if (next) this.webContents.emit('did-start-navigation', { url: next, isSameDocument: false, isMainFrame: true });
      if (app.pageError) throw app.pageError;
    }
    setIgnoreMouseEvents(ignore) { this.ignoresMouse = ignore; }
    getNativeWindowHandle() { const handle = Buffer.alloc(8); handle.writeUInt32LE(0x1234); return handle; }
    setAlwaysOnTop(onTop) { this.onTop = onTop; }
    setBounds(bounds) { this.bounds = { ...bounds }; }
  }
  for (const name of ['setMenu', 'setMenuBarVisibility', 'setVisibleOnAllWorkspaces', 'setFocusable', 'setSkipTaskbar', 'focus', 'blur']) BrowserWindow.prototype[name] = function noop() {};
  class Tray extends EventEmitter {
    constructor(icon) { super(); app.trayIcon = icon; }
    setToolTip() {}
    setContextMenu(items) { app.trayMenu = items; }
    popUpContextMenu() {}
  }
  const overlap = (a, b) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  const electron = strictElectron({
    app: electronApp,
    BrowserWindow,
    Tray,
    Menu: { buildFromTemplate: (items) => {
      Object.defineProperty(items, 'popup', { value: options => { app.contextMenu = items; options.callback?.(); } });
      return items;
    } },
    clipboard: clipboard.api,
    nativeImage: fakeNativeImage,
    ipcMain: {
      handle: (channel, fn) => handles.set(channel, fn),
      removeHandler: (channel) => handles.delete(channel),
      on: (channel, fn) => listeners.set(channel, fn),
      removeListener: (channel) => listeners.delete(channel),
    },
    screen: Object.assign(new EventEmitter(), {
      getPrimaryDisplay: () => app.displays[0],
      getCursorScreenPoint: () => app.cursor || { x: 0, y: 0 },
      getDisplayMatching: (rect) => app.displays.reduce((best, display) => (overlap(display.bounds, rect) > overlap(best.bounds, rect) ? display : best)),
      screenToDipRect: (_window, rect) => app.toDipRect?.(rect) || rect,
      dipToScreenPoint: (point) => app.toScreenPoint?.(point) || point,
    }),
    shell: {
      openExternal: async (url) => { app.opened.push(url); app.onOpenExternal?.(url); },
      openPath: async (target) => { app.opened.push(target); return ''; },
    },
    globalShortcut: {
      register: (key, fn) => {
        if (app.hotkeysOfOthers.has(key) || app.hotkeys.has(key)) return false;
        app.hotkeys.set(key, fn);
        return true;
      },
      unregister: (key) => { app.hotkeys.delete(key); },
      unregisterAll: () => app.hotkeys.clear(),
    },
    dialog: {
      showErrorBox: (title, content) => { app.errorBoxes.push({ title, content }); },
      showMessageBox: async (...args) => {
        const options = args.at(-1);
        app.questions.push({ parent: args.length > 1 ? args[0] : null, ...options });
        return app.answerQuestion ? app.answerQuestion(options) : { response: 0 };
      },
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
  replaceExports('../../overlay/trade-browser', ({ TradeBrowserManager }) => ({
    TradeBrowserManager: class extends TradeBrowserManager {
      constructor(options) {
        super({ ...options, spawnBrowser(_path, args) {
          app.opened.push(args.find(arg => arg.includes('https://'))?.replace(/^--app=/, ''));
          const child = Object.assign(new EventEmitter(), { unref() {} });
          setImmediate(() => child.emit('spawn'));
          return child;
        } });
      }
    },
  }));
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
      // A fixture-only, opt-in non-exchange source. The default app still uses
      // the mocked completed-hour HTTP route and no other market service.
      const { CurrencyRatesClient } = require('../../hub/currency');
      const currencyClient = configuredPriceFeed
        ? new CurrencyRatesClient(path.join(options.dataDir, 'fixture-price-feed'), {
          configuredPriceFeed, ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        })
        : null;
      const hub = createLocalHubServer(currencyClient ? { ...options, currencyClient } : options);
      const listen = hub.server.listen.bind(hub.server);
      hub.server.listen = (port, host, done) => {
        app.triedPorts.push(port);
        const code = refusedPorts[port];
        if (code) setImmediate(() => hub.server.emit('error', Object.assign(new Error(`listen ${code}: 127.0.0.1:${port}`), { code })));
        else listen(0, host, done);
      };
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
    const deadline = Date.now() + 30_000; // only reached when something hangs, also on a computer at full load
    while (!check()) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}; errors shown: ${JSON.stringify(app.errorBoxes)}`);
      await new Promise((resolve) => realTimeout(resolve, 5));
    }
  };
  await waitFor(() => handles.has(untilTerms ? 'overlay:accept-legal-terms' : 'overlay:capture-now') && app.windows.length > 0, 'the app to start');

  const trustedEvent = () => { const { webContents } = app.windows[0]; return { sender: webContents, senderFrame: webContents.mainFrame }; };
  Object.assign(app, {
    electronApp,
    waitFor,
    sleep: (ms) => new Promise((resolve) => realTimeout(resolve, ms)),
    invoke: (channel, payload) => handles.get(channel)(trustedEvent(), payload),
    send: (channel, ...args) => listeners.get(channel)(trustedEvent(), ...args),
    sentTo: (channel) => app.messages.filter((m) => m.channel === channel).map((m) => m.payload),
    readConfig: () => JSON.parse(fs.readFileSync(path.join(userData, 'overlay-config.json'), 'utf8')),
    pollFocus: () => app.focusPoll.run(),
    /** The game writes these lines, and the app looks at its log. */
    async gameLogs(...lines) {
      fs.appendFileSync(logPath, lines.flat().map((line) => `${line}\r\n`).join(''));
      await app.logWatcher.refreshNow();
    },
    quit() {
      let prevented = false;
      electronApp.emit('before-quit', { preventDefault() { prevented = true; } });
      return prevented;
    },
  });
  if (rendererReady && !untilTerms) app.send('overlay:renderer-ready');
  return app;
}

/** Another window comes to the front, and the helper reports it at once. */
async function bringToFront(app, title) {
  app.helper.foreground = title;
  app.helper.emit('EVENT|FOREGROUND|');
  await app.pollFocus();
}

const base64 = (text) => Buffer.from(text, 'utf8').toString('base64');
const HELMET = 'Item Class: Helmets\nRarity: Rare\nNew Crown\nIron Crown\n--------\nArmour: 40\n--------\nItem Level: 80\n--------\n+90 to maximum Life';

/** The game shows this text, and an item lies under the cursor. */
function showInGame(app, { screen = 'Life 1200 / 1200', item = HELMET } = {}) {
  app.winInput.captureForegroundPoe2Frame = async () => ({ ok: true, dataUrl: `data:image/png;base64,${makePng(192, 108).toString('base64')}` });
  app.helper.replies.OCR_FILE = `B64:${base64(screen)}`;
  app.helper.replies.COPY_ITEM = item ? `ITEM:${base64(item)}` : 'empty';
}

function movePlayerWithWasd(app) {
  const file = path.join(app.dir, 'documents', 'My Games', 'Path of Exile 2', 'poe2_production_Config.ini');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '[ACTION_KEYS]\nuser_input_mode=wasd\n');
}

module.exports = { bringToFront, createFakeClipboard, createFakeHelper, fakeNativeImage, jpegDataUrlOf, look, makePng, movePlayerWithWasd, showInGame, startMainApp };

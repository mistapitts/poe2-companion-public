const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  app,
  BrowserWindow,
  globalShortcut,
  clipboard,
  desktopCapturer,
  ipcMain,
  screen,
  shell,
  Tray,
  Menu,
  nativeImage,
} = require('electron');

const { createLocalHubServer } = require('../hub/server');
const { WindowsInputBridge } = require('./win-input');
const { Pob2Bridge } = require('./pob-bridge');
const { Pob2HeadlessEngine } = require('./pob-engine');
const { resolvePobInputToXml, parsePobXml, analyzeBuild } = require('../hub/pob-parser');
const { ClientLogWatcher } = require('./client-log');
const {
  isSafeTownOrHideout,
  detectPoe2PausedFromOcrText,
} = require('./pause-guard');

const pobEngine = new Pob2HeadlessEngine();
let mainWindow = null;

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
    mainWindow.webContents.send(channel, payload);
  }
}
let tray = null;
let localServer = null;
let localApiUrl = 'http://127.0.0.1:4829';
let registeredPoe2MacroKeys = [];
let focusPollTimer = null;
let modalOrEditInteractive = false;
let lastPoe2Focused = false;
let returnFocusToPoe2OnClose = false;
let overlayPausedGame = false;
let isFlushingFrame = false;
let lastHoverAllowClick = false;

const winInput = new WindowsInputBridge();
let pobBridge = null;
let logWatcher = null;

function getClientConfigPath() {
  return path.join(app.getPath('userData'), 'overlay-config.json');
}

function getDefaultClientConfig() {
  return {
    configSchemaVersion: 1,
    buildCard: '',
    autoCharacter: null,
    characterProgress: {},
    clientLogPath: '',
    voiceTldrEnabled: false,
    onlyShowInPoe2: true,
    autoPauseOnOpen: true,
    skipPauseInTown: true,
    pauseKey: 'esc',
    hasSeenTutorial: false,
    hotkeys: {
      itemAsk: 'Alt+Q',
      screenAsk: 'Alt+S',
      bothAsk: 'Alt+A',
      priceCheck: 'CommandOrControl+D',
      drawer: 'Alt+H',
      connectedZones: 'Alt+C',
      toggleZoneMinimize: 'Alt+Z',
      editHud: 'Alt+L',
    },
    quickChatHotkeys: [
      { key: 'F5', command: '/hideout' },
      { key: 'F6', command: '/deaths' },
      { key: 'F7', command: '/remaining' },
      { key: 'F8', command: '' },
    ],
    zoneGuideOptions: {
      enabled: true,
      autoMinimizeInTown: true,
      leftWallMigrated: true,
      showCampaignGuide: true,
      showRewardsAdvisor: true,
      showExitTips: true,
      showBossTips: true,
      autoShowOnZoneChange: true,
      persistent: true,
    },
    whisperOptions: {
      enabled: true,
      tradeOnly: false,
      autoHideSec: 45,
      replies: [
        { label: 'Invite', template: '/invite {sender}' },
        { label: '1 min', template: '@{sender} 1 min, in a boss/map!' },
        { label: 'Sold', template: '@{sender} Sorry, already sold!' },
        { label: 'Ty', template: '@{sender} ty gl!' },
      ],
    },
    dangerFilters: [
      {
        id: 'default-safe',
        name: 'Default Safe Waystones',
        rules: [
          'cannot reg',
          'less recov',
          'ele.*weak',
          'penetr',
          'temporal',
          'extra chaos',
          'burning g',
          'max.*res',
        ],
      },
    ],
    activeDangerFilterId: 'default-safe',
    savedRegexes: [],
    hudLayout: {
      zoneGuide: { x: 18, y: 86, width: 375, height: 270, visible: true },
      answerCard: { x: -410, y: 18, width: 390, height: 220, visible: true },
      whisperBar: { x: 18, y: -155, width: 460, height: 125, visible: true },
      toastStack: { x: -380, y: -180, width: 360, height: 150, visible: true },
    },
  };
}

function loadClientConfig() {
  const defaults = getDefaultClientConfig();
  const p = getClientConfigPath();
  if (fs.existsSync(p)) {
    try {
      const saved = JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
      return {
        ...defaults,
        ...saved,
        hotkeys: { ...defaults.hotkeys, ...(saved.hotkeys || {}) },
        quickChatHotkeys: Array.isArray(saved.quickChatHotkeys) && saved.quickChatHotkeys.length
          ? saved.quickChatHotkeys
          : defaults.quickChatHotkeys,
        zoneGuideOptions: (() => {
          const z = { ...defaults.zoneGuideOptions, ...(saved.zoneGuideOptions || {}) };
          if (!saved.zoneGuideOptions || saved.zoneGuideOptions.leftWallMigrated !== true) {
            z.autoMinimizeInTown = true;
            z.leftWallMigrated = true;
          }
          return z;
        })(),
        whisperOptions: {
          ...defaults.whisperOptions,
          ...(saved.whisperOptions || {}),
          replies: Array.isArray(saved.whisperOptions?.replies) && saved.whisperOptions.replies.length
            ? saved.whisperOptions.replies
            : defaults.whisperOptions.replies,
        },
        dangerFilters: Array.isArray(saved.dangerFilters) && saved.dangerFilters.length
          ? saved.dangerFilters
          : defaults.dangerFilters,
        characterProgress: { ...(saved.characterProgress || {}) },
        hudLayout: {
          zoneGuide: (() => {
            const zg = { ...defaults.hudLayout.zoneGuide, ...(saved.hudLayout?.zoneGuide || {}) };
            if (zg.x === 18 && zg.y === 18) zg.y = 86;
            return zg;
          })(),
          answerCard: { ...defaults.hudLayout.answerCard, ...(saved.hudLayout?.answerCard || {}) },
          whisperBar: { ...defaults.hudLayout.whisperBar, ...(saved.hudLayout?.whisperBar || {}) },
          toastStack: { ...defaults.hudLayout.toastStack, ...(saved.hudLayout?.toastStack || {}) },
        },
      };
    } catch {
      return defaults;
    }
  }
  return defaults;
}

function saveClientConfig(patch) {
  const current = loadClientConfig();
  const next = {
    ...current,
    ...patch,
    hotkeys: { ...current.hotkeys, ...(patch.hotkeys || {}) },
    quickChatHotkeys: patch.quickChatHotkeys !== undefined ? patch.quickChatHotkeys : current.quickChatHotkeys,
    zoneGuideOptions: { ...current.zoneGuideOptions, ...(patch.zoneGuideOptions || {}) },
    whisperOptions: {
      ...current.whisperOptions,
      ...(patch.whisperOptions || {}),
      replies: patch.whisperOptions?.replies !== undefined ? patch.whisperOptions.replies : current.whisperOptions.replies,
    },
    dangerFilters: patch.dangerFilters !== undefined ? patch.dangerFilters : current.dangerFilters,
    characterProgress: patch.characterProgress !== undefined
      ? { ...(current.characterProgress || {}), ...patch.characterProgress }
      : (current.characterProgress || {}),
    hudLayout: patch.hudLayout
      ? {
          zoneGuide: { ...current.hudLayout.zoneGuide, ...(patch.hudLayout.zoneGuide || {}) },
          answerCard: { ...current.hudLayout.answerCard, ...(patch.hudLayout.answerCard || {}) },
          whisperBar: { ...current.hudLayout.whisperBar, ...(patch.hudLayout.whisperBar || {}) },
          toastStack: { ...current.hudLayout.toastStack, ...(patch.hudLayout.toastStack || {}) },
        }
      : current.hudLayout,
  };
  const p = getClientConfigPath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

async function startEmbeddedLocalApi() {
  const dataDir = path.join(app.getPath('userData'), 'data');
  const kbDir = path.join(__dirname, '..', 'kb');
  const { server, agentInbox } = createLocalHubServer({ dataDir, kbDir });
  localServer = server;
  await new Promise((resolve) => {
    const finish = () => {
      const addr = server.address();
      localApiUrl = `http://127.0.0.1:${addr.port}`;
      agentInbox.configure({ apiBaseUrl: localApiUrl });
      resolve();
    };
    server.once('error', () => {
      // Fallback to any free port if 4829 is occupied
      server.listen(0, '127.0.0.1', finish);
    });
    server.listen(4829, '127.0.0.1', finish);
  });
}

async function captureItemFromCursor() {
  const before = clipboard.readText();
  const focused = await winInput.isPoe2Focused();
  if (focused) await winInput.sendCopy();
  const after = clipboard.readText();
  return after || before || '';
}

async function captureScreenBase64() {
  const primary = screen.getPrimaryDisplay();
  const { width, height } = primary.size;
  const targetWidth = Math.min(width, 1920);
  const targetHeight = Math.min(height, 1080);

  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: targetWidth, height: targetHeight },
  });
  if (!sources.length) return null;
  return sources[0].thumbnail.toDataURL();
}

function flushOverlayWindowFrame() {
  if (!mainWindow || mainWindow.isDestroyed() || isFlushingFrame || modalOrEditInteractive) return;
  const cfg = loadClientConfig();
  isFlushingFrame = true;
  try {
    if (mainWindow.isVisible()) {
      mainWindow.hide();
      if (lastPoe2Focused || cfg.onlyShowInPoe2 === false) {
        mainWindow.setAlwaysOnTop(true, 'screen-saver');
        mainWindow.showInactive();
      }
    }
  } finally {
    setTimeout(() => {
      isFlushingFrame = false;
    }, 60);
  }
}

function setOverlayInteractive(interactive) {
  modalOrEditInteractive = Boolean(interactive);
  lastHoverAllowClick = false;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const cfg = loadClientConfig();
  if (interactive) {
    if (lastPoe2Focused || overlayPausedGame) returnFocusToPoe2OnClose = true;
    mainWindow.setFocusable(true);
    mainWindow.setIgnoreMouseEvents(false);
    mainWindow.show();
    mainWindow.focus();
  } else {
    const shouldRefocusPoe2 = returnFocusToPoe2OnClose;
    returnFocusToPoe2OnClose = false;
    overlayPausedGame = false;
    mainWindow.setIgnoreMouseEvents(true, { forward: true });
    mainWindow.blur();
    mainWindow.setFocusable(false);
    if (shouldRefocusPoe2) {
      winInput.getActiveWindowTitle().then((fgTitle) => {
        if (!mainWindow || mainWindow.isDestroyed() || modalOrEditInteractive) return;
        const switchedToOtherApp = Boolean(
          fgTitle &&
          !/path of exile 2/i.test(fgTitle) &&
          !/poe2 companion/i.test(fgTitle)
        );
        if (switchedToOtherApp) {
          lastPoe2Focused = false;
          if (cfg.onlyShowInPoe2 !== false && mainWindow.isVisible()) mainWindow.hide();
          return;
        }
        lastPoe2Focused = true;
        isFlushingFrame = true;
        try {
          if (mainWindow.isVisible()) mainWindow.hide();
        } finally {
          setTimeout(() => {
            isFlushingFrame = false;
          }, 80);
        }
        winInput.focusPoe2().finally(() => {
          if (!mainWindow || mainWindow.isDestroyed() || modalOrEditInteractive) return;
          mainWindow.setAlwaysOnTop(true, 'screen-saver');
          mainWindow.showInactive();
        });
      }).catch(() => {});
    } else if (cfg.onlyShowInPoe2 !== false && !lastPoe2Focused) {
      mainWindow.hide();
    } else {
      flushOverlayWindowFrame();
    }
  }
}

function setHoverPassthrough(allowClick) {
  if (modalOrEditInteractive) return;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const next = Boolean(allowClick);
  if (next === lastHoverAllowClick) return;
  lastHoverAllowClick = next;
  if (next) {
    // Keep window non-focusable so clicking HUD buttons (◀ / ✓ / — / Whisper) NEVER steals
    // focus from PoE2 or triggers Windows 11 DWM's ghost white title bar on blur!
    if (mainWindow.isFocusable()) mainWindow.setFocusable(false);
    mainWindow.setIgnoreMouseEvents(false);
  } else {
    mainWindow.setIgnoreMouseEvents(true, { forward: true });
  }
}

async function isPoe2ScreenAlreadyPaused() {
  if (process.platform !== 'win32') return false;
  let tmpPath = null;
  try {
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1280, height: 720 },
    });
    if (!sources.length) return false;
    const thumb = sources[0].thumbnail;
    const size = thumb.getSize();
    if (!size.width || !size.height) return false;

    const cropRect = {
      x: Math.floor(size.width * 0.22),
      y: 0,
      width: Math.max(120, Math.floor(size.width * 0.56)),
      height: Math.max(120, Math.floor(size.height * 0.82)),
    };
    const croppedPng = thumb.crop(cropRect).toPNG();
    tmpPath = path.join(os.tmpdir(), `poe2-pause-check-${process.pid}-${Date.now()}.png`);
    fs.writeFileSync(tmpPath, croppedPng);

    const ocrText = await winInput.ocrImageFile(tmpPath, 1200);
    return detectPoe2PausedFromOcrText(ocrText).paused;
  } catch {
    return false;
  } finally {
    if (tmpPath) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
    }
  }
}

async function maybePausePoe2BeforeOpening() {
  const cfg = loadClientConfig();
  if (cfg.autoPauseOnOpen === false) return;
  if (modalOrEditInteractive || overlayPausedGame) return;
  if (cfg.skipPauseInTown !== false && isSafeTownOrHideout(logWatcher ? logWatcher.currentZone : '')) {
    return;
  }
  const focused = await winInput.isPoe2Focused();
  if (!focused) return;

  if (await isPoe2ScreenAlreadyPaused()) {
    return;
  }

  const res = await winInput.sendPauseKey(cfg.pauseKey || 'esc');
  if (res && res.ok && res.value === 'paused') {
    overlayPausedGame = true;
  }
}

async function triggerAskMode({ includeItem = false, includeScreenshot = false }) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  let itemText = '';
  let screenshotBase64 = null;

  if (includeItem) itemText = await captureItemFromCursor();
  if (includeScreenshot) screenshotBase64 = await captureScreenBase64();

  await maybePausePoe2BeforeOpening();
  setOverlayInteractive(true);
  mainWindow.webContents.send('overlay:open-ask', {
    itemText,
    screenshotBase64,
    zone: logWatcher ? logWatcher.currentZone : null,
  });
}

async function triggerPriceCheck() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const itemText = await captureItemFromCursor();
  await maybePausePoe2BeforeOpening();
  setOverlayInteractive(true);
  mainWindow.webContents.send('overlay:open-price-check', {
    itemText,
    zone: logWatcher ? logWatcher.currentZone : null,
  });
}

function unregisterPoe2Macros() {
  for (const k of registeredPoe2MacroKeys) {
    try { globalShortcut.unregister(k); } catch { /* ignore */ }
  }
  registeredPoe2MacroKeys = [];
}

function registerPrimaryHotkeys(cfg) {
  globalShortcut.unregisterAll();
  registeredPoe2MacroKeys = [];

  const hk = cfg.hotkeys;
  const tryReg = (accel, fn) => {
    if (!accel) return;
    try { globalShortcut.register(accel, fn); } catch (err) {
      console.warn(`[overlay] Could not register hotkey ${accel}:`, err.message);
    }
  };

  tryReg(hk.itemAsk, () => triggerAskMode({ includeItem: true, includeScreenshot: false }));
  tryReg(hk.screenAsk, () => triggerAskMode({ includeItem: false, includeScreenshot: true }));
  tryReg(hk.bothAsk, () => triggerAskMode({ includeItem: true, includeScreenshot: true }));
  tryReg(hk.priceCheck, () => triggerPriceCheck());
  tryReg(hk.drawer, async () => {
    await maybePausePoe2BeforeOpening();
    setOverlayInteractive(true);
    mainWindow?.webContents.send('overlay:open-drawer', { tab: 'kb' });
  });
  tryReg(hk.connectedZones, () => mainWindow?.webContents.send('overlay:toggle-connected-zones'));
  tryReg(hk.toggleZoneMinimize, () => mainWindow?.webContents.send('overlay:toggle-zone-minimize'));
  tryReg(hk.editHud, () => mainWindow?.webContents.send('overlay:toggle-hud-edit'));
}

async function syncPoe2FocusAndMacros() {
  const title = await winInput.getActiveWindowTitle();
  const inPoe2 = /path of exile 2/i.test(title);
  const inOverlay = /poe2 companion/i.test(title);
  lastPoe2Focused = inPoe2;

  const cfg = loadClientConfig();

  if (inPoe2 && registeredPoe2MacroKeys.length === 0) {
    for (const entry of cfg.quickChatHotkeys || []) {
      const k = String(entry.key || '').trim();
      const cmd = String(entry.command || '').trim();
      if (!k || !cmd) continue;
      try {
        if (globalShortcut.register(k, () => winInput.sendChatCommand(cmd))) {
          registeredPoe2MacroKeys.push(k);
        }
      } catch { /* ignore */ }
    }
  } else if (!inPoe2 && registeredPoe2MacroKeys.length > 0) {
    unregisterPoe2Macros();
  }

  if (!mainWindow || mainWindow.isDestroyed()) return;
  const inPob = /path of building/i.test(title);
  if (inPob && !modalOrEditInteractive) {
    if (mainWindow.isVisible()) mainWindow.hide();
    return;
  }
  if (cfg.onlyShowInPoe2 === false) {
    if (!mainWindow.isVisible()) mainWindow.showInactive();
    return;
  }

  if (modalOrEditInteractive || inOverlay) {
    if (!mainWindow.isVisible()) mainWindow.show();
    return;
  }

  if (inPoe2) {
    if (!mainWindow.isVisible()) {
      mainWindow.setAlwaysOnTop(true, 'screen-saver');
      mainWindow.showInactive();
    }
  } else if (mainWindow.isVisible()) {
    mainWindow.hide();
  }
}

function createWindow() {
  const fullBounds = screen.getPrimaryDisplay().bounds;

  mainWindow = new BrowserWindow({
    x: fullBounds.x,
    y: fullBounds.y,
    width: fullBounds.width,
    // Keep 1px shorter than full monitor height so Windows DWM NEVER paints a fullscreen caption bar!
    height: Math.max(400, fullBounds.height - 1),
    show: false,
    transparent: true,
    frame: false,
    thickFrame: false,
    autoHideMenuBar: true,
    roundedCorners: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    backgroundMaterial: 'none',
    focusable: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.setMenu(null);
  mainWindow.setMenuBarVisibility(false);
  mainWindow.setAlwaysOnTop(true, 'screen-saver');
  mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  mainWindow.setIgnoreMouseEvents(true, { forward: true });

  // Guard against Windows 11 DWM white caption bar on blur, AND auto-close overlay cleanly if user Alt+Tabs to another app!
  mainWindow.on('blur', () => {
    if (isFlushingFrame || !mainWindow || mainWindow.isDestroyed()) return;
    if (!modalOrEditInteractive) {
      try {
        mainWindow.setFocusable(false);
      } catch {
        // ignore
      }
      setTimeout(() => {
        if (!modalOrEditInteractive) flushOverlayWindowFrame();
      }, 20);
      return;
    }

    setTimeout(async () => {
      if (!modalOrEditInteractive || !mainWindow || mainWindow.isDestroyed()) return;
      const fgTitle = await winInput.getActiveWindowTitle().catch(() => '');
      const inOverlay = /poe2 companion/i.test(fgTitle);
      const inPoe2 = /path of exile 2/i.test(fgTitle);
      if (!inOverlay && !inPoe2 && fgTitle) {
        returnFocusToPoe2OnClose = false;
        lastPoe2Focused = false;
        sendToRenderer('overlay:force-close-modal', {});
        setOverlayInteractive(false);
      }
    }, 80);
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.webContents.once('did-finish-load', () => {
    const cfg = loadClientConfig();
    if (!cfg.hasSeenTutorial) {
      setOverlayInteractive(true);
      mainWindow?.webContents.send('overlay:open-tutorial');
    } else if (cfg.onlyShowInPoe2 !== false) {
      mainWindow?.hide();
    } else {
      mainWindow?.showInactive();
    }
    if (logWatcher?.currentZone) {
      mainWindow?.webContents.send('overlay:zone-changed', { zone: logWatcher.currentZone, initial: false });
    }
    if (logWatcher?.character) {
      mainWindow?.webContents.send('overlay:character-updated', logWatcher.character);
    }
  });
}

function createTray() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
    <rect width="32" height="32" rx="6" fill="#181410"/>
    <polygon points="16,4 28,16 16,28 4,16" fill="#d4a24c" stroke="#f5d796" stroke-width="2"/>
  </svg>`;
  const icon = nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);
  tray = new Tray(icon.resize({ width: 16, height: 16 }));
  tray.setToolTip(`PoE2 Companion v${app.getVersion()}`);

  const menu = Menu.buildFromTemplate([
    {
      label: 'Ask AI (Alt+Q / Alt+S / Alt+A)',
      click: () => triggerAskMode({ includeItem: false, includeScreenshot: false }),
    },
    {
      label: 'Price Check & Waystone Danger (Ctrl+D)',
      click: () => triggerPriceCheck(),
    },
    {
      label: 'Custom Regex Filter Creator',
      click: () => {
        setOverlayInteractive(true);
        mainWindow?.webContents.send('overlay:open-drawer', { tab: 'regex' });
      },
    },
    {
      label: 'AI Provider & API Key Setup',
      click: () => {
        setOverlayInteractive(true);
        mainWindow?.webContents.send('overlay:open-drawer', { tab: 'aiSetup' });
      },
    },
    {
      label: 'Move & Resize HUD (Alt+L)',
      click: () => mainWindow?.webContents.send('overlay:toggle-hud-edit'),
    },
    {
      label: 'Starter Guide & Tutorial',
      click: () => {
        setOverlayInteractive(true);
        mainWindow?.webContents.send('overlay:open-tutorial');
      },
    },
    {
      label: 'Settings',
      click: () => {
        setOverlayInteractive(true);
        mainWindow?.webContents.send('overlay:open-drawer', { tab: 'settings' });
      },
    },
    { type: 'separator' },
    { label: 'Quit PoE2 Companion', click: () => app.quit() },
  ]);

  tray.setContextMenu(menu);
  tray.on('click', () => {
    setOverlayInteractive(true);
    mainWindow?.webContents.send('overlay:open-drawer', { tab: 'ask' });
  });
}

app.whenReady().then(async () => {
  await startEmbeddedLocalApi();
  winInput.start();
  const cfg = loadClientConfig();
  createWindow();
  createTray();
  registerPrimaryHotkeys(cfg);

  logWatcher = new ClientLogWatcher(cfg.clientLogPath, () => winInput.getPoe2ExecutablePath());
  logWatcher.on('zone', ({ zone, initial }) => {
    mainWindow?.webContents.send('overlay:zone-changed', { zone, initial });
  });
  logWatcher.on('character', (ch) => {
    const cur = loadClientConfig();
    const merged = { ...(cur.autoCharacter || {}), ...ch };
    saveClientConfig({ autoCharacter: merged });
    mainWindow?.webContents.send('overlay:character-updated', merged);
  });
  logWatcher.on('whisper', (whisper) => {
    mainWindow?.webContents.send('overlay:whisper', whisper);
  });
  logWatcher.start();

  focusPollTimer = setInterval(syncPoe2FocusAndMacros, 350);

  ipcMain.on('overlay:set-interactive', (_e, interactive) => setOverlayInteractive(interactive));
  ipcMain.on('overlay:hover-passthrough', (_e, allowClick) => setHoverPassthrough(allowClick));
  ipcMain.handle('overlay:get-app-version', () => app.getVersion());
  ipcMain.handle('overlay:get-local-api-url', () => localApiUrl);
  ipcMain.handle('overlay:open-external', (_e, url) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) return shell.openExternal(url);
    return false;
  });
  ipcMain.handle('overlay:open-folder', (_e, dirPath) => {
    if (typeof dirPath === 'string' && dirPath.trim()) {
      fs.mkdirSync(dirPath, { recursive: true });
      return shell.openPath(dirPath);
    }
    return false;
  });
  ipcMain.handle('overlay:copy-clipboard', (_e, text) => {
    clipboard.writeText(String(text || ''));
    return true;
  });
  ipcMain.handle('overlay:get-client-config', () => loadClientConfig());
  ipcMain.handle('overlay:save-client-config', (_e, patch) => {
    const next = saveClientConfig(patch);
    registerPrimaryHotkeys(next);
    unregisterPoe2Macros();
    if (patch.clientLogPath !== undefined && logWatcher) {
      logWatcher.setPath(next.clientLogPath);
    }
    return next;
  });
  ipcMain.handle('overlay:chat-command', async (_e, cmd) => {
    const res = await winInput.sendChatCommand(cmd);
    if (!res.ok) clipboard.writeText(String(cmd || ''));
    return res;
  });
  ipcMain.handle('overlay:capture-now', async (_e, mode) => {
    const itemText = mode === 'item' || mode === 'both' ? await captureItemFromCursor() : '';
    const screenshotBase64 = mode === 'screen' || mode === 'both' ? await captureScreenBase64() : null;
    return { itemText, screenshotBase64, zone: logWatcher ? logWatcher.currentZone : null };
  });

  // Path of Building 2 Bridge (4-state detection, auto-installer, guided PoB2 overlay, clipboard/file auto-capture)
  pobBridge = new Pob2Bridge({
    userDataDir: app.getPath('userData'),
    winInput,
    onBuildImported: (payload) => sendToRenderer('overlay:pob-imported', payload),
    onInstallProgress: (payload) => sendToRenderer('overlay:pob-install-progress', payload),
  });

  ipcMain.handle('pob:status', (_e, currentCharName) => pobBridge.getStatus(currentCharName || ''));
  ipcMain.handle('pob:load-build', (_e, charName) => {
    const build = pobBridge.loadSavedBuild(charName || '');
    const analysis = build ? analyzeBuild(build) : null;
    return { build, analysis };
  });
  ipcMain.handle('pob:save-build', (_e, build) => {
    if (!build) return { ok: false };
    pobBridge.saveBuild(build);
    return { ok: true, analysis: analyzeBuild(build) };
  });
  ipcMain.handle('pob:parse-code', async (_e, { code, characterName, focusTick, budget, league }) => {
    try {
      const xml = await resolvePobInputToXml(code || '');
      if (!xml) return { ok: false, error: 'Could not read that Path of Building 2 code or pobb.in link.' };
      const build = parsePobXml(xml, { characterNameHint: characterName || '' });
      if (!build) return { ok: false, error: 'That text did not contain a valid Path of Building 2 build.' };
      pobBridge.saveBuild(build);
      const analysis = analyzeBuild(build, { focusTick: focusTick || 4, budget: budget || '1-5 div', league: league || 'Conquerors of Wraeclast' });
      return { ok: true, build, analysis };
    } catch (err) {
      return { ok: false, error: err.message || 'Failed to parse build.' };
    }
  });
  ipcMain.handle('pob:smart-action', async (_e, currentCharName) => {
    const status = pobBridge.getStatus(currentCharName || '');
    if (status.stateCode === 'not_installed') return pobBridge.installAndLaunch(currentCharName || '');
    // Immediately close & hide the PoE2 Companion modal + Zone Guide HUD so they NEVER block Path of Building!
    returnFocusToPoe2OnClose = false;
    lastPoe2Focused = false;
    sendToRenderer('overlay:force-close-modal', {});
    setOverlayInteractive(false);
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
      mainWindow.hide();
    }
    return pobBridge.startGuideSession(currentCharName || '');
  });
  ipcMain.handle('pob:stop-guide', () => {
    pobBridge.stopGuideSession();
    return { ok: true };
  });
  ipcMain.handle('pob:load-memory', (_e, charName) => pobBridge.loadCharacterMemory(charName || ''));
  ipcMain.handle('pob:save-memory', (_e, { characterName, patch }) =>
    pobBridge.saveCharacterMemory(characterName || '', patch || {})
  );
  ipcMain.handle('pob:engine-status', () => pobEngine.getAvailability());
  ipcMain.handle('pob:engine-load', (_e, payload = {}) => {
    const xml = payload.rawXml || pobBridge.loadSavedBuild(payload.characterName || '')?.rawXml || '';
    if (!xml) return { ok: false, error: 'Re-import your character from PoB2 once to unlock live local calculations.' };
    return pobEngine.loadBuildXml(xml, payload.characterName || '', payload);
  });
  ipcMain.handle('pob:engine-lab-report', (_e, payload = {}) => {
    const xml = payload.rawXml || pobBridge.loadSavedBuild(payload.characterName || '')?.rawXml || '';
    if (!xml) return { ok: false, error: 'Re-import your character from PoB2 once to unlock the live PoB2 Lab.' };
    return pobEngine.runLabReport(xml, payload);
  });
  ipcMain.handle('pob:engine-simulate-item', (_e, payload = {}) => {
    const xml = payload.rawXml || pobBridge.loadSavedBuild(payload.characterName || '')?.rawXml || '';
    if (!xml) return { ok: false, error: 'No PoB2 XML available for local simulation.' };
    return pobEngine.simulateItem(xml, payload);
  });
  ipcMain.handle('pob:engine-simulate-bundle', (_e, payload = {}) => {
    const xml = payload.rawXml || pobBridge.loadSavedBuild(payload.characterName || '')?.rawXml || '';
    if (!xml) return { ok: false, error: 'No PoB2 XML available for bundle simulation.' };
    return pobEngine.simulateBundle(xml, payload);
  });
  ipcMain.handle('pob:engine-simulate-whatif', (_e, payload = {}) => {
    const xml = payload.rawXml || pobBridge.loadSavedBuild(payload.characterName || '')?.rawXml || '';
    if (!xml) return { ok: false, error: 'No PoB2 XML available for what-if simulation.' };
    return pobEngine.simulateWhatIf(xml, payload);
  });
  ipcMain.handle('overlay:read-clipboard', () => clipboard.readText() || '');
});

app.on('will-quit', () => {
  if (focusPollTimer) clearInterval(focusPollTimer);
  if (logWatcher) logWatcher.stop();
  if (pobBridge) pobBridge.dispose();
  if (pobEngine) pobEngine.stop();
  winInput.stop();
  globalShortcut.unregisterAll();
  if (localServer) {
    try { localServer.close(); } catch { /* ignore */ }
  }
});

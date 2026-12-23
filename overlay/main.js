const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const {
  app,
  BrowserWindow,
  globalShortcut,
  clipboard,
  ipcMain: electronIpcMain,
  screen,
  shell,
  Tray,
  Menu,
  nativeImage,
  dialog,
  safeStorage,
} = require('electron');

const { createLocalHubServer } = require('../hub/server');
const { adoptOldSourceData } = require('./old-source-data');
const { createClipboardIo } = require('./clipboard-io');
const { waitForScreenSnip } = require('./screen-snip');
const { WindowsInputBridge } = require('./win-input');
const { TradeBrowserManager } = require('./trade-browser');
const { Pob2Bridge, applyPendingQuickEdits } = require('./pob-bridge');
const { Pob2HeadlessEngine, isValidPob2Dir, warmPobDiscoveryCache } = require('./pob-engine');
const {
  getBuildPlannerDir,
  listExistingBuildFiles,
  writeOrMergeBuildFile,
} = require('./build-planner-export');
const { resolvePobInputToXml, parsePobXml, analyzeBuild } = require('../hub/pob-parser');
const { ClientLogWatcher } = require('./client-log');
const { DiagnosticLogRecorder } = require('./diagnostic-log');
const { defaultLegalAcceptance, hasCurrentLegalAcceptance, makeLegalAcceptance, legalStatus, readLegalDocument } = require('./legal-consent');
const {
  scanClientLogForVerisium,
  matchRuneshapeTomeOcr,
  mergeVerisiumMaps,
  getVerisiumScopeKey,
  readVerisiumScope,
  readPoe2DialogueLogStatus,
} = require('./verisium-tracker');
const { endLogin, isVerisiumScopeOf, returnCredits, startCredits, takeBackCredits, withoutLogRecords } = require('./login-credits');
const {
  isSafeTownOrHideout,
  detectPoe2PausedFromOcrText,
} = require('./pause-guard');
const {
  detectPoe2WasdMode,
  detectPoe2BoundKey,
  resolveEffectivePriceCheckHotkey,
  formatHotkeyDisplay,
} = require('./wasd-guard');

const pobEngine = new Pob2HeadlessEngine();
const clipboardIo = createClipboardIo({ clipboard, nativeImage });
let mainWindow = null;
// Set before anything is awaited while quitting. Hotkeys, the focus poll and anything already on its way
// to opening the overlay check it, so none of them can press a key or reopen a window during shutdown.
let shutdownInProgress = false;
let readyToQuit = false;
// All overlay IPC is restricted to the actual top-level local overlay frame.
function assertTrustedOverlaySender(event) {
  if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.webContents ||
      event?.sender !== mainWindow.webContents || !event.senderFrame ||
      event.senderFrame !== mainWindow.webContents.mainFrame) {
    throw new Error('Untrusted overlay IPC sender.');
  }
}

const ipcMain = {
  handle(channel, listener) {
    electronIpcMain.handle(channel, (event, ...args) => {
      assertTrustedOverlaySender(event);
      return listener(event, ...args);
    });
  },
  on(channel, listener) {
    electronIpcMain.on(channel, (event, ...args) => {
      try { assertTrustedOverlaySender(event); }
      catch { return; }
      return listener(event, ...args);
    });
  },
};

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  adoptOldSourceData(app);
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (legalWelcomeActive) showLegalWelcomeWindow();
      else if (acceptedServicesStarted) dispatchToRenderer('overlay:open-drawer', { tab: 'ask' });
    }
  });
}

let rendererReady = false;
let pendingRendererEvents = [];

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
    mainWindow.webContents.send(channel, payload);
  }
}

function dispatchToRenderer(channel, payload) {
  if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.webContents) {
    if (!rendererReady) {
      pendingRendererEvents.push({ channel, payload });
      if (pendingRendererEvents.length > 200) pendingRendererEvents.shift();
    }
    return;
  }
  if (!rendererReady) {
    pendingRendererEvents.push({ channel, payload });
    if (pendingRendererEvents.length > 200) pendingRendererEvents.shift();
    return;
  }
  mainWindow.webContents.send(channel, payload);
}

function hideOverlayCompletely() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    mainWindow.setIgnoreMouseEvents(true, { forward: true });
    mainWindow.setFocusable(false);
    mainWindow.setAlwaysOnTop(false);
    if (mainWindow.isVisible()) mainWindow.hide();
  } catch {
    // ignore
  }
}
let tray = null;
let localServer = null;
let localApiUrl = 'http://127.0.0.1:4829';
const localApiToken = crypto.randomBytes(24).toString('hex');
let registeredPoe2MacroKeys = [];
let focusPollTimer = null;
let modalOrEditInteractive = false;
let lastPoe2Focused = false;
let lastPoe2Running = null;
let lastRunningCheckAt = 0;
let returnFocusToPoe2OnClose = false;
let overlayPausedGame = false;
let isFlushingFrame = false;
let lastHoverAllowClick = false;
let suppressBlurCloseUntil = 0;
let focusCheckGen = 0;
let dialogOpen = false;
let externalTradeHandoff = false;
let externalSnipActive = false;
const launchedInAutostart = process.argv.includes('--autostart');

const winInput = new WindowsInputBridge();
const tradeBrowser = new TradeBrowserManager({ winInput, BrowserWindow, shell });
let pobBridge = null;
let logWatcher = null;
let latestCharacterUpdate = null; // sent again whenever the renderer (re)loads
let otherPlayersOfLogin = new Set(); // lower-case names the log showed that are not the player's
let diagLog = null;
let acceptedServicesStarted = false;
let acceptedServicesStart = null;
let legalWelcomeActive = false;
let legalAcceptedThisLaunch = false;

function getClientConfigPath() {
  return path.join(app.getPath('userData'), 'overlay-config.json');
}

function getDefaultClientConfig() {
  return {
    configSchemaVersion: 1,
    buildCard: '',
    autoCharacter: null,
    characterBefore: null, // the one on screen before this login, in case the log names another player first
    creditsBefore: null, // the progress the named character had before this login, for the same case
    creditsTaken: {}, // what was taken back, per name, in case that was the mistake
    characterProgress: {},
    verisiumProgress: {},
    verisiumProgressByScope: {},
    verisiumDialogueWasOff: false,
    verisiumDialogueNoticeDismissed: false,
    clientLogPath: '',
    voiceTldrEnabled: false,
    onlyShowInPoe2: true,
    autoStartWithPoe2: false,
    tradeBrowser: 'system',
    tradeBrowserDefaultMigrated: true,
    autoCloseTradePopup: true,
    pobLabAutoMode: 'town',
    slimMode: false,
    pobCustomDir: '',
    pobLastRunMs: 7000,
    autoClosePobAfterImport: false,
    autoPauseOnOpen: true,
    skipPauseInTown: true,
    pauseKey: 'esc',
    hasSeenTutorial: false,
    legalAcceptance: defaultLegalAcceptance(),
    jitSeen: { screenCapture: false, voiceDictation: false },
    autoCheckUpdatesAndGuides: true,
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
      const merged = {
        ...defaults,
        ...saved,
        legalAcceptance: { ...defaults.legalAcceptance, ...(saved.legalAcceptance || {}) },
        jitSeen: { ...defaults.jitSeen, ...(saved.jitSeen || {}) },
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
        verisiumProgress: { ...(saved.verisiumProgress || {}) },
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
      if (saved.tradeBrowserDefaultMigrated !== true) {
        merged.tradeBrowserDefaultMigrated = true;
        if (!saved.tradeBrowser || saved.tradeBrowser === 'auto-popup') {
          merged.tradeBrowser = 'system';
        }
        try {
          fs.writeFileSync(p, JSON.stringify(merged, null, 2), 'utf8');
        } catch {
          // ignore
        }
      }
      merged.slimMode = merged.slimMode === true;
      if (merged.slimMode) merged.pobLabAutoMode = 'manual';
      return merged;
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
      ? Object.fromEntries(Object.entries({ ...current.characterProgress, ...patch.characterProgress }).filter(([, entry]) => entry))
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
  next.slimMode = next.slimMode === true;
  if (next.slimMode) next.pobLabAutoMode = 'manual';
  const p = getClientConfigPath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
  fs.renameSync(tmp, p);
  if (focusPollTimer && current.slimMode !== next.slimMode) armFocusPoll(next);
  return next;
}

// The tools the player's own AI agents can use. An agent that names no character works on a question that was asked
// lately, so it gets the character that question is about, who need not be the one being played by now.
const AGENT_WORK_MS = 2 * 60 * 60 * 1000;

function createLocalPobService(listOpenQuestions) {
  const findCharacter = (given) => {
    const name = String(given || '').trim();
    if (name) return { name };
    const active = String(loadClientConfig()?.autoCharacter?.name || '').trim();
    const byKey = (names) => new Map(names.map((n) => String(n || '').trim()).filter(Boolean).map((n) => [n.toLowerCase(), n]));
    const recent = listOpenQuestions().filter((q) => Date.now() - Date.parse(q.createdAt) < AGENT_WORK_MS);
    const asked = byKey(recent.map((q) => q.characterName || active));
    if (asked.size > 1) return { error: `The open questions are about different characters. Send characterName with one of: ${[...byKey([...asked.values(), active]).values()].join(', ')}.` };
    return { name: [...asked.values()][0] || active };
  };
  const calculate = (run, { isAboutCharacter = true } = {}) => async (payload = {}) => {
    let xml = String(payload?.rawXml || '').trim();
    let characterName = String(payload?.characterName || '').trim();
    if (!xml) {
      const { name, error } = findCharacter(characterName);
      if (error && isAboutCharacter) return { ok: false, error };
      const build = pobBridge?.loadSavedBuild(name || loadClientConfig()?.autoCharacter?.name);
      xml = build?.rawXml || '';
      characterName = build?.characterName || name;
    }
    if (!xml) return { ok: false, error: 'No saved PoB2 build XML found yet. Ask the player to import their character from Path of Building 2 first.' };
    const result = await run(xml, { ...payload, characterName });
    return characterName ? { ...result, characterName } : result;
  };

  return {
    getAvailability: () => pobEngine.getAvailability(),
    getCharacterSnapshot: (characterName = '') => {
      const cfg = loadClientConfig();
      const { name: targetName, error } = findCharacter(characterName);
      if (error) return { ok: false, error };
      const build = pobBridge ? pobBridge.loadSavedBuild(targetName) : null;
      const analysis = build ? analyzeBuild(build) : null;
      const memory = pobBridge ? pobBridge.loadCharacterMemory(build?.characterName || targetName) : null;
      const pobStatus = pobBridge ? pobBridge.getStatus(build?.characterName || targetName) : null;
      return {
        ok: true,
        hasBuild: Boolean(build),
        rawXmlAvailable: Boolean(build?.rawXml),
        pobEngine: pobEngine.getAvailability(),
        pobStatus,
        autoCharacter: cfg?.autoCharacter || null,
        build: build
          ? {
              characterName: build.characterName,
              className: build.className,
              ascendClassName: build.ascendClassName,
              level: build.level,
              mainSkill: build.mainSkill,
              stats: build.stats,
              equipped: build.equipped,
              skills: build.skills,
              passivesCount: Array.isArray(build.passives) ? build.passives.length : 0,
              updatedAt: build.updatedAt || null,
            }
          : null,
        analysis,
        memory,
      };
    },
    runLabReport: calculate((xml, payload) => pobEngine.runLabReport(xml, payload)),
    simulateWhatIf: calculate((xml, payload) => pobEngine.simulateWhatIf(xml, payload)),
    simulateItem: calculate((xml, payload) => pobEngine.simulateItem(xml, payload)),
    simulateBundle: calculate((xml, payload) => pobEngine.simulateBundle(xml, payload)),
    // Gems, passives and uniques are the same for everybody. A build only has to be open to look them up.
    queryPobData: calculate((xml, payload) => pobEngine.queryPobData(xml, payload), { isAboutCharacter: false }),
  };
}

async function startEmbeddedLocalApi() {
  const dataDir = path.join(app.getPath('userData'), 'data');
  const kbDir = path.join(__dirname, '..', 'kb');
  const { server, agentInbox } = createLocalHubServer({
    dataDir,
    kbDir,
    localAuthToken: localApiToken,
    pobService: createLocalPobService(() => agentInbox.listQuestions({ status: 'open' })),
    safeStorage,
    isLegalAccepted: () => hasCurrentLegalAcceptance(loadClientConfig()),
  });
  localServer = server;
  const listen = (port) => new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', onError);
      resolve();
    });
  });
  try {
    try { await listen(4829); }
    catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
      await listen(0);
    }
    localApiUrl = `http://127.0.0.1:${server.address().port}`;
    agentInbox.configure({ apiBaseUrl: localApiUrl });
  } catch (error) {
    try { server.close(); } catch { /* ignore */ }
    localServer = null;
    throw error;
  }
}

const { normalizeRawPoeItemText, isLikelyPoeItem } = require('../hub/item-parser');

function isLikelyPoeItemText(txt) {
  return isLikelyPoeItem(txt);
}

async function captureItemFromCursor(mode = 'price', expectedIdentity = null, triggerKey = '') {
  const identity = expectedIdentity || await winInput.getForegroundPoe2Identity();
  if (!identity) return { text: '', status: 'not-focused' };
  const res = await winInput.copyHoveredItem(mode, identity, triggerKey);
  const normalized = normalizeRawPoeItemText(res?.ok ? res.text : '');
  const itemText = normalized && isLikelyPoeItem(normalized) ? normalized : '';
  return { text: itemText, status: itemText ? 'ok' : (res?.status || 'empty') };
}

async function captureGameFrame(expectedIdentity = null) {
  try {
    const identity = expectedIdentity || await winInput.getForegroundPoe2Identity();
    if (!identity) return { ok: false, code: 'NOT_POE2_FOREGROUND' };
    const frame = await winInput.captureForegroundPoe2Frame(identity);
    return frame?.ok && frame.dataUrl ? { ...frame, identity } : { ok: false, code: frame?.code || 'CAPTURE_UNAVAILABLE' };
  } catch {
    return { ok: false, code: 'CAPTURE_UNAVAILABLE' };
  }
}

let screenCaptureNoticeInFlight = false;
async function confirmScreenCaptureNotice() {
  if (loadClientConfig().jitSeen?.screenCapture) return { ok: true };
  if (screenCaptureNoticeInFlight) return { ok: false, code: 'CAPTURE_NOTICE_CANCELLED' };
  screenCaptureNoticeInFlight = true;
  dialogOpen = true;
  try {
    const choice = await dialog.showMessageBox({
      type: 'info',
      title: 'Screenshot privacy',
      message: 'Allow your first screenshot?',
      detail: 'Screenshot hotkeys capture a single image of the focused Path of Exile 2 window. The manual Snip tool captures the region you select. Review your preview: if you send an image with a question, your selected AI provider receives it. Only share content you have permission to send.',
      buttons: ['Continue', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (choice.response !== 0) return { ok: false, code: 'CAPTURE_NOTICE_CANCELLED' };
    saveClientConfig({ jitSeen: { ...loadClientConfig().jitSeen, screenCapture: true } });
    return { ok: true };
  } catch {
    return { ok: false, code: 'CAPTURE_UNAVAILABLE' };
  } finally {
    screenCaptureNoticeInFlight = false;
    dialogOpen = false;
  }
}

async function captureGameFrameWithNotice(identity) {
  if (!identity || await winInput.getForegroundPoe2Identity() !== identity) return { ok: false, code: 'NOT_POE2_FOREGROUND' };
  const notice = await confirmScreenCaptureNotice();
  if (!notice.ok) return notice;
  // The notice can change foreground focus. Require the same original
  // verified window again; never activate or switch windows automatically.
  if (await winInput.getForegroundPoe2Identity() !== identity) {
    return { ok: false, code: 'NOT_POE2_FOREGROUND' };
  }
  return captureGameFrame(identity);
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

function isPoe2GameTitle(title) {
  return /^path of exile 2$/i.test(String(title || '').trim());
}

function isExternalSnipToolTitle(title) {
  const clean = String(title || '').trim();
  if (!clean) return false;
  return /^(?:snipping tool|screen snipping|screen clipping|snip & sketch|adobe express|sharex|greenshot|lightshot|gyazo|snagit)\b|\b(?:snipping tool|adobe express)\b/i.test(clean);
}

function isTransientWindowsShellTitle(title) {
  const clean = String(title || '').trim();
  return /^(?:task switching|search|start|windows input experience|windows shell experience(?: host)?|notification center|quick settings|system tray overflow window\.?|program manager)$/i.test(clean);
}

async function isExternalSnipToolFocused(title, { allowProcessProbe = false } = {}) {
  if (isExternalSnipToolTitle(title)) return true;
  if (allowProcessProbe && !String(title || '').trim() && !snipInProgress && winInput && typeof winInput.isSnipToolActive === 'function') {
    const active = await winInput.isSnipToolActive().catch(() => false);
    if (active) return true;
  }
  return false;
}

function setOverlayInteractive(interactive) {
  const nextInteractive = Boolean(interactive);
  if (legalWelcomeActive || !acceptedServicesStarted) return;
  if (nextInteractive && !rendererReady) {
    return;
  }
  modalOrEditInteractive = nextInteractive;
  lastHoverAllowClick = false;
  focusCheckGen += 1;
  const opGen = focusCheckGen;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const cfg = loadClientConfig();
  if (nextInteractive) {
    if (lastPoe2Focused || overlayPausedGame) returnFocusToPoe2OnClose = true;
    externalTradeHandoff = false;
    externalSnipActive = false;
    suppressBlurCloseUntil = Math.max(suppressBlurCloseUntil, Date.now() + 1500);
    mainWindow.setAlwaysOnTop(true, 'screen-saver');
    mainWindow.setFocusable(true);
    mainWindow.setIgnoreMouseEvents(false);
    mainWindow.show();
    mainWindow.focus();
  } else {
    const wasExternalSnip = externalSnipActive;
    externalTradeHandoff = false;
    externalSnipActive = false;
    if (wasExternalSnip) {
      try { mainWindow.setAlwaysOnTop(true, 'screen-saver'); } catch { /* ignore */ }
    }
    const shouldRefocusPoe2 = returnFocusToPoe2OnClose;
    returnFocusToPoe2OnClose = false;
    overlayPausedGame = false;
    mainWindow.setIgnoreMouseEvents(true, { forward: true });
    mainWindow.blur();
    mainWindow.setFocusable(false);
    if (shouldRefocusPoe2) {
      isFlushingFrame = true;
      try {
        mainWindow.setAlwaysOnTop(false);
        if (mainWindow.isVisible()) mainWindow.hide();
      } finally {
        setTimeout(() => {
          isFlushingFrame = false;
        }, 120);
      }
      setTimeout(() => {
        if (opGen !== focusCheckGen || !mainWindow || mainWindow.isDestroyed() || modalOrEditInteractive) return;
        winInput.getActiveWindowTitle().then((fgTitle) => {
          if (opGen !== focusCheckGen || !mainWindow || mainWindow.isDestroyed() || modalOrEditInteractive) return;
          const cleanFg = String(fgTitle || '').trim();
          if (!isPoe2GameTitle(cleanFg)) {
            lastPoe2Focused = false;
            if (cfg.onlyShowInPoe2 === false && !mainWindow.isDestroyed()) {
              mainWindow.setAlwaysOnTop(true, 'screen-saver');
              mainWindow.showInactive();
            } else {
              hideOverlayCompletely();
            }
            return;
          }
          lastPoe2Focused = true;
          winInput.focusPoe2().finally(() => {
            if (opGen !== focusCheckGen || !mainWindow || mainWindow.isDestroyed() || modalOrEditInteractive) return;
            mainWindow.setAlwaysOnTop(true, 'screen-saver');
            mainWindow.showInactive();
          });
        }).catch(() => {});
      }, 60);
    } else if (cfg.onlyShowInPoe2 !== false && !lastPoe2Focused) {
      hideOverlayCompletely();
    } else {
      flushOverlayWindowFrame();
    }
  }
}

function setHoverPassthrough(allowClick) {
  if (legalWelcomeActive || !acceptedServicesStarted || modalOrEditInteractive) return;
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

async function isPoe2ScreenAlreadyPaused(capturedFrame) {
  if (process.platform !== 'win32') return false;
  let tmpPath = null;
  try {
    // The screenshot hotkeys reuse their single verified game frame for OCR.
    // Other manual overlay hotkeys also require a window-only capture.
    const dataUrl = capturedFrame;
    if (!dataUrl) return 'unknown';
    const thumb = nativeImage.createFromDataURL(dataUrl);
    const size = thumb.getSize();
    if (!size.width || !size.height) return 'unknown';

    const cropRect = {
      x: Math.floor(size.width * 0.04),
      y: 0,
      width: Math.max(1, Math.floor(size.width * 0.92)),
      height: Math.max(1, Math.floor(size.height * 0.88)),
    };
    const croppedPng = thumb.crop(cropRect).toPNG();
    tmpPath = path.join(os.tmpdir(), `poe2-pause-check-${process.pid}-${Date.now()}.png`);
    fs.writeFileSync(tmpPath, croppedPng);

    const ocrText = await winInput.ocrImageFile(tmpPath, 1050);
    if (ocrText === null || !String(ocrText).trim()) return 'unknown';
    const pausedInfo = detectPoe2PausedFromOcrText(ocrText);
    if (pausedInfo.paused) return true;
    if (pausedInfo.uncertain) return 'unknown';
    return false;
  } catch {
    return 'unknown';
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

async function maybePausePoe2BeforeOpening({ capturedFrame, frameCapturedAt = 0, expectedIdentity } = {}) {
  if (maybePausePoe2BeforeOpening._inFlight) {
    return maybePausePoe2BeforeOpening._inFlight;
  }
  const run = async () => {
    const cfg = loadClientConfig();
    const inSafeZone = isSafeTownOrHideout(logWatcher?.currentZone);
    if (cfg.autoPauseOnOpen === false) return { paused: false, inSafeZone, reason: 'disabled' };
    if (cfg.slimMode) return { paused: false, inSafeZone, reason: 'slim-mode' };
    if (modalOrEditInteractive || overlayPausedGame) return { paused: Boolean(overlayPausedGame), inSafeZone, reason: 'already-open' };
    if (cfg.skipPauseInTown !== false && inSafeZone) {
      return { paused: false, inSafeZone: true, reason: 'safe-town' };
    }
    const lastDispatchAt = Number(maybePausePoe2BeforeOpening._lastDispatchedAt || 0);
    if (lastDispatchAt > 0 && ((frameCapturedAt && lastDispatchAt >= frameCapturedAt) || (Date.now() - lastDispatchAt < 2500))) {
      // Another concurrent overlay request just dispatched a pause key (after this frame was captured or moments ago).
      // Never reuse a stale pre-pause combat frame to send a second Esc that would unpause the game!
      return { paused: false, inSafeZone, reason: 'pause-dispatched-unconfirmed' };
    }
    const identity = expectedIdentity === undefined ? await winInput.getForegroundPoe2Identity() : expectedIdentity;
    if (!identity || await winInput.getForegroundPoe2Identity() !== identity) {
      return { paused: false, inSafeZone, reason: 'not-focused' };
    }
    // Avoid an undisclosed initial screenshot even for local-only pause OCR.
    // A screen hotkey already provides its single explicitly authorized frame.
    let frameForPause = capturedFrame;
    if (frameForPause === undefined && cfg.jitSeen?.screenCapture) {
      frameForPause = (await captureGameFrame(identity)).dataUrl;
    }
    // Re-check in case another pause completed while capturing a fresh frame
    const postCaptureDispatchAt = Number(maybePausePoe2BeforeOpening._lastDispatchedAt || 0);
    if (modalOrEditInteractive || overlayPausedGame) {
      return { paused: Boolean(overlayPausedGame), inSafeZone, reason: 'already-open' };
    }
    if (postCaptureDispatchAt > 0 && ((frameCapturedAt && postCaptureDispatchAt >= frameCapturedAt) || postCaptureDispatchAt > lastDispatchAt)) {
      return { paused: false, inSafeZone, reason: 'pause-dispatched-unconfirmed' };
    }
    const pauseState = await isPoe2ScreenAlreadyPaused(frameForPause);
    if (pauseState === true && await winInput.getForegroundPoe2Identity() === identity) {
      overlayPausedGame = true;
      return { paused: true, inSafeZone, reason: 'already-paused' };
    }
    if (pauseState !== false) return { paused: false, inSafeZone, reason: 'ocr-uncertain' };

    const res = await winInput.sendPauseKey(cfg.pauseKey || 'esc', identity);
    const definiteNoDispatch =
      res?.value === 'not-focused' ||
      res?.value === 'invalid-key' ||
      res?.value === 'modifiers-held' ||
      res?.reason === 'not-focused' ||
      (res?.ok === false && res?.value === 'verified-native-helper-required');
    if (res?.ok && res.value === 'dispatched') {
      maybePausePoe2BeforeOpening._lastDispatchedAt = Date.now();
      return { paused: false, inSafeZone, reason: 'pause-dispatched-unconfirmed' };
    }
    if (!definiteNoDispatch) {
      // A delayed or lost native acknowledgement (e.g., >1500ms helper timeout) may STILL have delivered
      // the pause key to PoE 2 — record _lastDispatchedAt so a stale combat frame never sends a second toggle!
      maybePausePoe2BeforeOpening._lastDispatchedAt = Date.now();
    }
    return { paused: false, inSafeZone, reason: res?.value === 'not-focused' ? 'not-focused' : 'pause-failed' };
  };
  maybePausePoe2BeforeOpening._inFlight = run().finally(() => { maybePausePoe2BeforeOpening._inFlight = null; });
  return maybePausePoe2BeforeOpening._inFlight;
}

let askScreenshotInFlight = false;

async function triggerAskMode({ includeItem = false, includeScreenshot = false, triggerKey = '' }) {
  if (!mainWindow || mainWindow.isDestroyed() || !acceptedServicesStarted) return;
  if (includeScreenshot && askScreenshotInFlight) return;
  if (includeScreenshot) askScreenshotInFlight = true;
  try {
    const identity = await winInput.getForegroundPoe2Identity();
    const frameCapturedAt = Date.now();
    const frame = includeScreenshot ? await captureGameFrameWithNotice(identity) : null;
    const screenshotBase64 = frame?.ok ? frame.dataUrl : null;
    const captureError = frame && !frame.ok ? frame.code : null;
    const itemCap = includeItem && !captureError && identity ? await captureItemFromCursor('price', identity, triggerKey) : { text: '', status: 'skipped' };
    const itemText = typeof itemCap === 'string' ? itemCap : (itemCap?.text || '');
    const copyStatus = typeof itemCap === 'string' ? (itemText ? 'ok' : 'empty') : (itemCap?.status || 'empty');
    const pauseInfo = captureError
      ? { paused: false, inSafeZone: isSafeTownOrHideout(logWatcher?.currentZone), reason: 'capture-unavailable' }
      : await maybePausePoe2BeforeOpening({ capturedFrame: includeScreenshot ? screenshotBase64 : undefined, frameCapturedAt, expectedIdentity: frame?.identity || identity });
    if (shutdownInProgress) return;
    dispatchToRenderer('overlay:open-ask', {
      itemText,
      copyStatus,
      screenshotBase64,
      captureError,
      zone: logWatcher ? logWatcher.currentZone : null,
      gamePaused: pauseInfo.paused,
      inSafeZone: pauseInfo.inSafeZone,
      pauseReason: pauseInfo.reason,
    });
  } finally {
    if (includeScreenshot) askScreenshotInFlight = false;
  }
}

let snipInProgress = false;
let snipGen = 0;
let snipStartedAt = 0;

async function captureScreenSnipFromUser() {
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: 'Overlay window unavailable.' };
  if (snipInProgress) {
    if (Date.now() - snipStartedAt < 2500) {
      return { ok: false, error: 'A screen snip is already starting.' };
    }
    const stillActive = await winInput.isSnipToolActive().catch(() => false);
    if (stillActive) return { ok: false, error: 'A screen snip is already in progress.' };
    snipGen += 1;
    snipInProgress = false;
  }
  const notice = await confirmScreenCaptureNotice();
  if (!notice.ok) return { ok: false, canceled: true, error: 'Screenshot not captured.' };
  if (snipInProgress) return { ok: false, error: 'A screen snip is already starting.' };
  const myGen = ++snipGen;
  snipInProgress = true;
  snipStartedAt = Date.now();
  suppressBlurCloseUntil = Date.now() + 48000;

  const wasVisible = mainWindow.isVisible();
  const wasInteractive = modalOrEditInteractive;
  const isSnipWindow = (t) => /^(?:snipping tool overlay|screen snipping|screen clipping|snip & sketch)$/i.test(String(t || '').trim());
  let pickerFailed = false;
  let snip = { status: 'cancelled' };
  try {
    snip = await waitForScreenSnip({
      openPicker: async () => {
        try {
          mainWindow.setAlwaysOnTop(false);
          if (wasVisible) mainWindow.hide();
        } catch { /* ignore */ }
        await new Promise((r) => setTimeout(r, 180));
        if (myGen !== snipGen || shutdownInProgress) return;
        // The player can still press Win+Shift+S if this Windows version cannot open the picker for us.
        shell.openExternal('ms-screenclip:').catch(() => { pickerFailed = true; });
      },
      isPickerOpen: async () => {
        const [fg, pickerActive] = await Promise.all([
          winInput.getActiveWindowTitle().catch(() => ''),
          winInput.isSnipToolActive().catch(() => false),
        ]);
        return isSnipWindow(fg) || pickerActive;
      },
      isBackInFront: async () => {
        const fg = await winInput.getActiveWindowTitle().catch(() => '');
        return pickerFailed || isPoe2GameTitle(fg) || /poe2 companion/i.test(fg) || Boolean(!mainWindow.isDestroyed() && mainWindow.isVisible());
      },
      getClipboardSequence: () => winInput.getClipboardSequenceNumber(),
      readClipboardImage: () => clipboardIo.readImage(),
      isSuperseded: () => myGen !== snipGen || !snipInProgress || shutdownInProgress,
    });
  } finally {
    if (myGen === snipGen) {
      snipInProgress = false;
      suppressBlurCloseUntil = Date.now() + 1500;
      try {
        if (wasVisible && !shutdownInProgress && !mainWindow.isDestroyed()) {
          const fgAfter = String(await winInput.getActiveWindowTitle().catch(() => '')).trim();
          const switchedAwayOnCancel = snip.status === 'cancelled' && Boolean(fgAfter && !isPoe2GameTitle(fgAfter) && !/poe2 companion/i.test(fgAfter) && !isTransientWindowsShellTitle(fgAfter));
          if (wasInteractive && !switchedAwayOnCancel) {
            setOverlayInteractive(true);
          } else if (switchedAwayOnCancel) {
            returnFocusToPoe2OnClose = false;
            lastPoe2Focused = false;
            sendToRenderer('overlay:force-close-modal', {});
            setOverlayInteractive(false);
          } else {
            mainWindow.showInactive();
            mainWindow.setAlwaysOnTop(true, 'screen-saver');
          }
        }
      } catch { /* ignore */ }
    }
  }

  if (snip.status === 'unconfirmed') {
    return {
      ok: false,
      needsManualPaste: true,
      error: 'PoE2 Companion could not confirm that the picture on your clipboard is this snip, so it was not used. If it is the one you want, paste it with Ctrl+V.',
    };
  }
  if (snip.status !== 'captured') {
    return { ok: false, cancelled: true, error: 'Snip cancelled or timed out. Click the button again to retry.' };
  }
  const picture = snip.image.getSize().width > 1400 ? snip.image.resize({ width: 1400 }) : snip.image;
  return { ok: true, dataUrl: `data:image/jpeg;base64,${picture.toJPEG(82).toString('base64')}` };
}

async function triggerPriceCheck() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const opts = arguments[0] && typeof arguments[0] === 'object' ? arguments[0] : {};
  const fromHotkey = Boolean(opts.fromHotkey);
  const expectedIdentity = typeof opts.expectedIdentity === 'string' && opts.expectedIdentity.trim() ? opts.expectedIdentity.trim() : '';
  const cfg = loadClientConfig();
  const identity = await winInput.getForegroundPoe2Identity();
  // Scope the automatic F2 Price Check shortcut (and PoE2-only mode hotkeys) strictly to foreground PoE 2
  // and verify the original window identity when triggered from a native foreground-scoped key event.
  const isAutoF2 = !cfg.priceCheckHotkeyCustomized && activeRegisteredPriceCheckHotkey === 'F2';
  if (fromHotkey && expectedIdentity && identity !== expectedIdentity) {
    return;
  }
  if (fromHotkey && !identity && (isAutoF2 || cfg.onlyShowInPoe2 !== false)) {
    return;
  }
  const copyResult = identity ? await captureItemFromCursor('price', identity, activeRegisteredPriceCheckHotkey || '') : { text: '', status: 'not-focused' };
  const itemText = typeof copyResult === 'string' ? copyResult : (copyResult?.text || '');
  const copyStatus = typeof copyResult === 'string' ? (itemText ? 'ok' : 'empty') : (copyResult?.status || 'empty');
  // Re-verify PoE 2 still owns foreground focus after item copy so a mid-copy Alt-Tab never lets F2 steal desktop focus!
  if (fromHotkey && identity) {
    const postCopyIdentity = await winInput.getForegroundPoe2Identity();
    if (!postCopyIdentity || postCopyIdentity !== identity || (expectedIdentity && postCopyIdentity !== expectedIdentity)) {
      return;
    }
  }
  const pauseInfo = await maybePausePoe2BeforeOpening({ expectedIdentity: identity });
  // Revalidate foreground identity AFTER pause inspection and immediately before opening/focusing overlay!
  if (fromHotkey && identity) {
    const postPauseIdentity = await winInput.getForegroundPoe2Identity();
    if (!postPauseIdentity || postPauseIdentity !== identity || (expectedIdentity && postPauseIdentity !== expectedIdentity)) {
      return;
    }
  }
  if (shutdownInProgress) return;
  dispatchToRenderer('overlay:open-price-check', {
    itemText,
    copyStatus,
    fromHotkey,
    ocrRitualText: '',
    zone: logWatcher ? logWatcher.currentZone : null,
    gamePaused: pauseInfo.paused,
    inSafeZone: pauseInfo.inSafeZone,
    pauseReason: pauseInfo.reason,
  });
}

// What the player should know when a chat command was not sent, or could not be confirmed.
function describeChatFailure(value) {
  switch (String(value || '').toLowerCase()) {
    case 'clipboard-preserve-unsafe':
      return 'Skipped to protect unsupported or very large content on your Windows clipboard (e.g., spreadsheet or graphic object). Copy plain text or clear your clipboard to send chat commands.';
    case 'clipboard-changed':
      return 'Skipped because your Windows clipboard changed mid-send — your newer clipboard content was kept.';
    case 'clipboard-busy':
    case 'clipboard-recovery-pending':
      return 'Windows clipboard was busy — skipped so your clipboard stays intact. Try again in a moment.';
    case 'clipboard-restore-failed':
      return 'Not sent, and your Windows clipboard could not be put back — copy your text or picture again before you paste.';
    case 'timeout':
    case 'bridge exited':
      return 'Could not confirm that the command was sent. Check the chat box, and copy your text or picture again before you paste.';
    case 'modifiers-held':
      return 'Release Ctrl/Alt/Shift cleanly before sending a chat command.';
    case 'stale':
      return 'The chat command waited too long and was dropped — send it again if you still need it.';
    case 'not-focused':
    case 'focus-lost-after-copy':
      return 'Keep Path of Exile 2 focused to send chat commands.';
    default:
      return 'Could not send the chat command to Path of Exile 2 right now.';
  }
}

function unregisterPoe2Macros() {
  for (const k of registeredPoe2MacroKeys) {
    try { globalShortcut.unregister(k); } catch { /* ignore */ }
  }
  registeredPoe2MacroKeys = [];
}

let hotkeyRegistrationErrors = [];
let activeRegisteredPriceCheckHotkey = null;
let wantsFocusScopedAutoF2 = false;
let activeFocusScopedAutoF2 = false;
let autoF2WatchGen = 0;
let autoF2SyncChain = Promise.resolve();
let lastAutoF2RetryAt = 0;
let lastWasdSyncAt = 0;

if (typeof winInput.onForegroundScopedKey === 'function') {
  winInput.onForegroundScopedKey(({ key, identity }) => {
    if (wantsFocusScopedAutoF2 && activeFocusScopedAutoF2 && String(key || '').toUpperCase() === 'F2' && identity) {
      triggerPriceCheck({ fromHotkey: true, expectedIdentity: identity });
    }
  });
}
if (typeof winInput.onForegroundWatchLost === 'function') {
  winInput.onForegroundWatchLost(() => {
    activeFocusScopedAutoF2 = false;
  });
}
if (typeof winInput.onClipboardLost === 'function') {
  winInput.onClipboardLost(() => {
    dispatchToRenderer('overlay:toast', {
      title: 'Check Your Clipboard',
      detail: 'The Windows helper stopped before it could put your clipboard back after a chat command. Copy your text or picture again before you paste.',
    });
  });
}

function emitHotkeyRegistrationErrors() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.webContents.send('overlay:hotkey-errors', [...hotkeyRegistrationErrors]);
    } catch { /* ignore */ }
  }
}

function syncFocusScopedAutoF2State(desiredOn) {
  const myGen = ++autoF2WatchGen;
  if (!desiredOn) {
    activeFocusScopedAutoF2 = false;
  }
  autoF2SyncChain = autoF2SyncChain.catch(() => {}).then(async () => {
    if (myGen !== autoF2WatchGen) return;
    const shouldWatch = Boolean(wantsFocusScopedAutoF2 && desiredOn);
    if (typeof winInput.setForegroundScopedKey !== 'function') {
      if (shouldWatch) {
        const msg = 'F2 (Price Check) requires the native Windows helper to stay scoped to Path of Exile 2 — choose a custom Price Check shortcut in Settings.';
        if (!hotkeyRegistrationErrors.includes(msg)) {
          hotkeyRegistrationErrors.push(msg);
          emitHotkeyRegistrationErrors();
        }
      }
      return;
    }
    try {
      const res = await winInput.setForegroundScopedKey(shouldWatch ? 'F2' : '');
      // Reconcile against latest desired state: never send OFF from a superseded registration while wantsFocusScopedAutoF2 is true!
      if (myGen !== autoF2WatchGen) {
        if (!wantsFocusScopedAutoF2 && shouldWatch && res?.ok) {
          await winInput.setForegroundScopedKey('').catch(() => {});
        }
        return;
      }
      if (shouldWatch) {
        if (res?.ok) {
          activeFocusScopedAutoF2 = true;
          hotkeyRegistrationErrors = hotkeyRegistrationErrors.filter((m) => !m.startsWith('F2 (Price Check) could not start foreground-scoped native capture'));
          emitHotkeyRegistrationErrors();
        } else {
          activeFocusScopedAutoF2 = false;
          const msg = `F2 (Price Check) could not start foreground-scoped native capture (${res?.value || 'unavailable'}) — choose a custom shortcut (e.g. Ctrl+G or F3) in Settings.`;
          if (!hotkeyRegistrationErrors.includes(msg)) {
            hotkeyRegistrationErrors.push(msg);
            console.warn(`[overlay] Hotkey warning: ${msg}`);
            emitHotkeyRegistrationErrors();
          }
        }
      } else {
        activeFocusScopedAutoF2 = false;
      }
    } catch {
      if (myGen === autoF2WatchGen) activeFocusScopedAutoF2 = false;
    }
  });
  return autoF2SyncChain;
}

function unregisterFocusScopedAutoF2() {
  wantsFocusScopedAutoF2 = false;
  return syncFocusScopedAutoF2State(false);
}

function registerFocusScopedAutoF2() {
  if (!wantsFocusScopedAutoF2 || activeFocusScopedAutoF2) return Promise.resolve();
  return syncFocusScopedAutoF2State(true);
}

function notifyRendererClientConfig(cfg, wasdDetected, effectivePriceCheckKey) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    mainWindow.webContents.send('overlay:client-config-updated', {
      ...cfg,
      poe2WasdDetected: wasdDetected,
      effectivePriceCheckHotkey: effectivePriceCheckKey,
      effectivePriceCheckHotkeyDisplay: formatHotkeyDisplay(effectivePriceCheckKey),
    });
  } catch { /* ignore */ }
}

function resolveAndSyncPriceCheckHotkey(cfg, { persist = true, reRegisterIfChanged = false } = {}) {
  const wasdDetected = detectPoe2WasdMode();
  const f2BoundInGame = wasdDetected === true ? detectPoe2BoundKey('F2') : false;
  const effectivePriceCheckKey = resolveEffectivePriceCheckHotkey({
    wasdDetected,
    savedHotkey: cfg.hotkeys?.priceCheck,
    customized: Boolean(cfg.priceCheckHotkeyCustomized),
    f2BoundInGame,
  });
  let currentCfg = cfg;
  let hotkeyChanged = false;
  if (persist && !cfg.priceCheckHotkeyCustomized && cfg.hotkeys?.priceCheck !== effectivePriceCheckKey) {
    if (wasdDetected === true) {
      currentCfg = saveClientConfig({
        hotkeys: { ...(cfg.hotkeys || {}), priceCheck: effectivePriceCheckKey },
        // Only announce an automatic switch to F2 when F2 is actually the effective shortcut (never when F2 conflict kept Ctrl+D)!
        wasdAutoSwitchedNoticePending: effectivePriceCheckKey === 'F2',
      });
      hotkeyChanged = true;
    } else if (wasdDetected === false) {
      currentCfg = saveClientConfig({
        hotkeys: { ...(cfg.hotkeys || {}), priceCheck: effectivePriceCheckKey },
        wasdAutoSwitchedNoticePending: false,
      });
      hotkeyChanged = true;
    }
  }
  const registeredChanged = Boolean(activeRegisteredPriceCheckHotkey && activeRegisteredPriceCheckHotkey !== effectivePriceCheckKey);
  if (reRegisterIfChanged && acceptedServicesStarted && registeredChanged) {
    registerPrimaryHotkeys(currentCfg);
    if (tray) updateTrayStatusMenu();
  }
  if (hotkeyChanged || registeredChanged) {
    notifyRendererClientConfig(currentCfg, wasdDetected, effectivePriceCheckKey);
  }
  return { cfg: currentCfg, wasdDetected, effectivePriceCheckKey };
}

function registerPrimaryHotkeys(cfg) {
  if (shutdownInProgress) return;
  globalShortcut.unregisterAll();
  registeredPoe2MacroKeys = [];
  unregisterFocusScopedAutoF2();
  hotkeyRegistrationErrors = [];

  const synced = resolveAndSyncPriceCheckHotkey(cfg, { persist: true, reRegisterIfChanged: false });
  const hk = synced.cfg.hotkeys || cfg.hotkeys;
  const effectivePriceCheckKey = synced.effectivePriceCheckKey;
  activeRegisteredPriceCheckHotkey = effectivePriceCheckKey;
  // Automatic WASD F2 must NEVER use globalShortcut.register('F2') (which intercepts F2 in File Explorer/Excel
  // during focus-poll gaps!). Instead, use the native helper's observational Raw Input foreground watcher.
  wantsFocusScopedAutoF2 = Boolean(!synced.cfg.priceCheckHotkeyCustomized && effectivePriceCheckKey === 'F2');
  const otherHotkeys = [
    ['Ask Item', hk.itemAsk],
    ['Ask Screen', hk.screenAsk],
    ['Ask Both', hk.bothAsk],
    ['Open Overlay', hk.drawer],
    ['Connected Zones', hk.connectedZones],
    ['Minimize Zone HUD', hk.toggleZoneMinimize],
    ['Edit HUD', hk.editHud],
    ...((synced.cfg.quickChatHotkeys || []).filter((e) => e?.key && e?.command).map((e) => [`Quick Chat (${e.command})`, e.key])),
  ];
  const f2InternalConflict = wantsFocusScopedAutoF2
    ? otherHotkeys.find(([, acc]) => String(acc || '').trim().toUpperCase() === 'F2')
    : null;
  if (f2InternalConflict) {
    wantsFocusScopedAutoF2 = false;
    hotkeyRegistrationErrors.push(`F2 (Price Check) conflicts with your "${f2InternalConflict[0]}" shortcut. Change one of them in Settings.`);
  }

  const tryReg = (name, accel, fn) => {
    if (!accel) return;
    try {
      const ok = globalShortcut.register(accel, fn);
      if (!ok) {
        const msg = `${accel} (${name}) is already used by another app (e.g. Exiled Exchange 2).`;
        hotkeyRegistrationErrors.push(msg);
        console.warn(`[overlay] Hotkey conflict: ${msg}`);
      }
    } catch (err) {
      hotkeyRegistrationErrors.push(`${accel} (${name}): ${err.message}`);
      console.warn(`[overlay] Could not register hotkey ${accel}:`, err.message);
    }
  };

  tryReg('Ask Item', hk.itemAsk, () => triggerAskMode({ includeItem: true, includeScreenshot: false, triggerKey: hk.itemAsk || '' }));
  tryReg('Ask Screen', hk.screenAsk, () => triggerAskMode({ includeItem: false, includeScreenshot: true, triggerKey: hk.screenAsk || '' }));
  tryReg('Ask Both', hk.bothAsk, () => triggerAskMode({ includeItem: true, includeScreenshot: true, triggerKey: hk.bothAsk || '' }));
  if (wantsFocusScopedAutoF2) {
    registerFocusScopedAutoF2();
  } else if (!f2InternalConflict) {
    tryReg('Price Check', effectivePriceCheckKey, () => triggerPriceCheck({ fromHotkey: true }));
  }
  tryReg('Open Overlay', hk.drawer, async () => {
    const pauseInfo = await maybePausePoe2BeforeOpening();
    if (shutdownInProgress) return;
    dispatchToRenderer('overlay:open-drawer', { tab: 'kb', gamePaused: pauseInfo.paused, inSafeZone: pauseInfo.inSafeZone, pauseReason: pauseInfo.reason });
  });
  tryReg('Connected Zones', hk.connectedZones, () => dispatchToRenderer('overlay:toggle-connected-zones'));
  tryReg('Minimize Zone HUD', hk.toggleZoneMinimize, () => dispatchToRenderer('overlay:toggle-zone-minimize'));
  tryReg('Edit HUD', hk.editHud, () => dispatchToRenderer('overlay:toggle-hud-edit'));
  if (mainWindow && !mainWindow.isDestroyed()) {
    setTimeout(() => {
      emitHotkeyRegistrationErrors();
    }, 1500);
  }
}

function buildDialogueStatusPayload() {
  const curCfg = loadClientConfig();
  let documentsDir = '';
  try { documentsDir = app.getPath('documents'); } catch { /* ignore */ }
  // Strictly read-only inspection of poe2_production_Config.ini (never modifies PoE 2 game files)
  const status = readPoe2DialogueLogStatus({ documentsDir });
  let wasOff = Boolean(curCfg.verisiumDialogueWasOff);
  if (status.found && status.enabled === false && !wasOff) {
    wasOff = true;
    saveClientConfig({ verisiumDialogueWasOff: true, verisiumDialogueNoticeDismissed: false });
  }
  return {
    ok: true,
    ...status,
    wasPreviouslyOff: wasOff,
    noticeDismissed: Boolean(curCfg.verisiumDialogueNoticeDismissed),
    checkedAt: Date.now(),
  };
}

function armFocusPoll(cfg) {
  if (focusPollTimer) clearInterval(focusPollTimer);
  focusPollTimer = setInterval(syncPoe2FocusAndMacros, cfg.slimMode ? 650 : 350);
}

async function syncPoe2FocusAndMacros() {
  const title = await winInput.getActiveWindowTitle();
  if (shutdownInProgress) return;
  const inPoe2 = isPoe2GameTitle(title);
  const inOverlay = /poe2 companion/i.test(title);
  lastPoe2Focused = inPoe2;

  const cfg = loadClientConfig();
  const nowMs = Date.now();
  // Periodically re-check PoE 2 movement mode (WASD <-> Mouse) mid-session so switching movement modes updates F2 <-> Ctrl+D automatically.
  if (!cfg.priceCheckHotkeyCustomized && nowMs - lastWasdSyncAt >= 2500) {
    lastWasdSyncAt = nowMs;
    resolveAndSyncPriceCheckHotkey(cfg, { persist: true, reRegisterIfChanged: true });
  }

  if (inPoe2 && wantsFocusScopedAutoF2 && !activeFocusScopedAutoF2 && nowMs - lastAutoF2RetryAt >= 3000) {
    lastAutoF2RetryAt = nowMs;
    registerFocusScopedAutoF2();
  }

  if (inPoe2 && registeredPoe2MacroKeys.length === 0) {
    if (!global._poe2MacroLastAt) global._poe2MacroLastAt = new Map();
    for (const entry of cfg.quickChatHotkeys || []) {
      const k = String(entry.key || '').trim();
      const cmd = String(entry.command || '').trim();
      if (!k || !cmd) continue;
      if (wantsFocusScopedAutoF2 && k.toUpperCase() === 'F2') continue;
      try {
        if (globalShortcut.register(k, () => {
          const now = Date.now();
          const prevAt = global._poe2MacroLastAt.get(k) || 0;
          if (now - prevAt < 400) return;
          global._poe2MacroLastAt.set(k, now);
          winInput.sendChatCommand(cmd).then((res) => {
            if (!res?.ok) {
              const unconfirmed = res?.value === 'timeout' || res?.value === 'bridge exited';
              dispatchToRenderer('overlay:toast', {
                title: `Chat Macro ${unconfirmed ? 'Not Confirmed' : 'Skipped'} (${k})`,
                detail: describeChatFailure(res?.value),
              });
            } else if (res?.clipboardRestoreFailed) {
              dispatchToRenderer('overlay:toast', {
                title: `Chat Macro Sent (${k})`,
                detail: 'Command sent, but Windows clipboard could not be restored automatically while another app held the clipboard.',
              });
            }
          }).catch(() => {});
        })) {
          registeredPoe2MacroKeys.push(k);
        }
      } catch { /* ignore */ }
    }
  } else if (!inPoe2 && registeredPoe2MacroKeys.length > 0) {
    unregisterPoe2Macros();
  }

  if (inPoe2) {
    if (lastPoe2Running !== true) {
      lastPoe2Running = true;
      updateTrayStatusMenu();
    }
    lastRunningCheckAt = nowMs;
  } else if (lastPoe2Running === null || nowMs - lastRunningCheckAt >= 2500) {
    lastRunningCheckAt = nowMs;
    const runningNow = await winInput.isPoe2Running().catch(() => false);
    if (shutdownInProgress) return;
    if (runningNow !== lastPoe2Running) {
      lastPoe2Running = runningNow;
      updateTrayStatusMenu();
    }
  }

  if (!mainWindow || mainWindow.isDestroyed()) return;
  const inPob = /path of building/i.test(title);
  if (inPob && !modalOrEditInteractive) {
    hideOverlayCompletely();
    return;
  }
  if (snipInProgress) {
    return;
  }
  const inExternalSnip = !inPoe2 && !inOverlay && isExternalSnipToolTitle(title);
  if (inExternalSnip) {
    // External screen snipper (Snipping Tool, Adobe Express, ShareX, etc.):
    // Keep the overlay OPEN & VISIBLE so the user can snip it freely — ONLY in-overlay snip buttons hide the overlay!
    if (modalOrEditInteractive && !externalSnipActive) {
      externalSnipActive = true;
      try { mainWindow.setAlwaysOnTop(false); } catch { /* ignore */ }
    }
    if (modalOrEditInteractive && !mainWindow.isVisible()) mainWindow.showInactive();
    return;
  }
  if (externalSnipActive) {
    externalSnipActive = false;
    try { mainWindow.setAlwaysOnTop(true, 'screen-saver'); } catch { /* ignore */ }
  }
  if (cfg.onlyShowInPoe2 === false) {
    if (!mainWindow.isVisible()) {
      mainWindow.setAlwaysOnTop(true, 'screen-saver');
      mainWindow.showInactive();
    }
    return;
  }

  if (modalOrEditInteractive) {
    if (externalTradeHandoff) {
      if (inPoe2 || inOverlay) {
        externalTradeHandoff = false;
        mainWindow.setAlwaysOnTop(true, 'screen-saver');
        mainWindow.setIgnoreMouseEvents(false);
        if (!mainWindow.isVisible()) mainWindow.show();
      }
      return;
    }
    const cleanTitle = String(title || '').trim();
    const inTradeWin = /poe2 trade/i.test(cleanTitle) || tradeBrowser.isTradeWindowFocused();
    const inTransientShell = isTransientWindowsShellTitle(cleanTitle);
    if (
      modalOrEditInteractive &&
      !dialogOpen &&
      cleanTitle &&
      !inOverlay &&
      !inPoe2 &&
      !inTradeWin &&
      !inTransientShell &&
      Date.now() >= suppressBlurCloseUntil
    ) {
      returnFocusToPoe2OnClose = false;
      lastPoe2Focused = false;
      sendToRenderer('overlay:force-close-modal', {});
      setOverlayInteractive(false);
      return;
    }
    if (!mainWindow.isVisible()) mainWindow.show();
    return;
  }

  if (inPoe2) {
    if (!mainWindow.isVisible()) {
      mainWindow.setAlwaysOnTop(true, 'screen-saver');
      mainWindow.showInactive();
    }
  } else if (mainWindow.isVisible()) {
    hideOverlayCompletely();
  }
}

function createWindow() {
  rendererReady = false;
  pendingRendererEvents = [];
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
    alwaysOnTop: false,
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
  mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  mainWindow.setIgnoreMouseEvents(true, { forward: true });

  // Guard against Windows 11 DWM white caption bar on blur, AND auto-close overlay cleanly if user Alt+Tabs to another app!
  mainWindow.on('blur', () => {
    if (legalWelcomeActive || !acceptedServicesStarted) return;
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

    const blurGen = focusCheckGen;
    if (!snipInProgress && !dialogOpen && !externalTradeHandoff && Date.now() >= suppressBlurCloseUntil && !tradeBrowser.isTradeWindowFocused()) {
      // Immediately disarm PoE2 focus return on blur — if they clicked out after Alt+Tabbing, NEVER yank them back to PoE 2!
      returnFocusToPoe2OnClose = false;
    }
    setTimeout(async () => {
      if (blurGen !== focusCheckGen || !modalOrEditInteractive || !mainWindow || mainWindow.isDestroyed()) return;
      if (snipInProgress || dialogOpen || externalTradeHandoff || Date.now() < suppressBlurCloseUntil || tradeBrowser.isTradeWindowFocused()) {
        return;
      }
      const fgTitle = String(await winInput.getActiveWindowTitle().catch(() => '')).trim();
      if (blurGen !== focusCheckGen || !modalOrEditInteractive || dialogOpen || snipInProgress || externalTradeHandoff || Date.now() < suppressBlurCloseUntil) {
        return;
      }
      const inOverlay = /poe2 companion/i.test(fgTitle);
      const inPoe2 = isPoe2GameTitle(fgTitle);
      const inTradeWindow = /poe2 trade/i.test(fgTitle);
      const inTransientShell = isTransientWindowsShellTitle(fgTitle);
      const inExternalSnip = !inPoe2 && !inOverlay && await isExternalSnipToolFocused(fgTitle, { allowProcessProbe: true });
      if (blurGen !== focusCheckGen || !modalOrEditInteractive || dialogOpen || snipInProgress || externalTradeHandoff || Date.now() < suppressBlurCloseUntil) {
        return;
      }
      if (inExternalSnip) {
        if (isExternalSnipToolTitle(fgTitle) && !externalSnipActive) {
          externalSnipActive = true;
          try { mainWindow.setAlwaysOnTop(false); } catch { /* ignore */ }
        }
        return;
      }
      if (inPoe2) {
        returnFocusToPoe2OnClose = true;
        return;
      }
      if (!inOverlay && !inTradeWindow && !inTransientShell && fgTitle) {
        returnFocusToPoe2OnClose = false;
        lastPoe2Focused = false;
        sendToRenderer('overlay:force-close-modal', {});
        setOverlayInteractive(false);
      }
    }, 110);
  });

  mainWindow.on('focus', () => {
    if (externalSnipActive && mainWindow && !mainWindow.isDestroyed()) {
      externalSnipActive = false;
      try { mainWindow.setAlwaysOnTop(true, 'screen-saver'); } catch { /* ignore */ }
    }
  });

  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html')).catch((err) => console.error(`The app window did not load: ${err.message}`));
  mainWindow.webContents.once('did-finish-load', () => {
    // NEVER turn interactive or fire IPC here before renderer init() registers its listeners
    // (otherwise the fullscreen transparent window captures all desktop clicks with no UI shown!).
    if (legalWelcomeActive) return;
    const cfg = loadClientConfig();
    if (!hasCurrentLegalAcceptance(cfg) || launchedInAutostart || cfg.onlyShowInPoe2 !== false) {
      hideOverlayCompletely();
    } else {
      mainWindow?.setAlwaysOnTop(true, 'screen-saver');
      mainWindow?.showInactive();
    }
  });
}

function applyAutoStartSetting(enabled) {
  if ((process.platform !== 'win32' && process.platform !== 'darwin') || !app.isPackaged) return;
  try {
    const exePath = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
    app.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      path: exePath,
      args: ['--autostart'],
    });
  } catch {
    // ignore
  }
}

function updateTrayStatusMenu() {
  if (!tray) return;
  if (!acceptedServicesStarted) {
    tray.setToolTip('PoE2 Companion - Review the welcome agreement');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Review Welcome Agreement', click: () => { if (legalWelcomeActive) showLegalWelcomeWindow(); } },
      { label: 'Quit PoE2 Companion', click: () => app.quit() },
    ]));
    return;
  }
  const cfg = loadClientConfig();
  const isRunning = Boolean(lastPoe2Running);
  const statusLabel = isRunning
    ? '● Active — Path of Exile 2 Detected'
    : '○ Not Running — No Path of Exile 2 Window Detected';
  tray.setToolTip(
    isRunning
      ? `PoE2 Companion v${app.getVersion()} — Active (Path of Exile 2 Running)`
      : `PoE2 Companion v${app.getVersion()} — Not Running (No Path of Exile 2 Window Detected)`
  );

  const menu = Menu.buildFromTemplate([
    { label: statusLabel, enabled: false },
    { type: 'separator' },
    {
      label: 'Open PoE2 Companion Window',
      click: () => {
        dispatchToRenderer('overlay:open-drawer', { tab: 'ask' });
      },
    },
    {
      label: 'Build Advisor & PoB2 Lab',
      click: () => {
        dispatchToRenderer('overlay:open-drawer', { tab: 'build' });
      },
    },
    {
      label: 'Ask AI (Alt+Q / Alt+S / Alt+A)',
      click: () => triggerAskMode({ includeItem: false, includeScreenshot: false }),
    },
    {
      label: `Price Check & Waystone Danger (${formatHotkeyDisplay(resolveAndSyncPriceCheckHotkey(cfg, { persist: true, reRegisterIfChanged: true }).effectivePriceCheckKey)})`,
      click: () => triggerPriceCheck(),
    },
    {
      label: 'AI Provider & API Key Setup',
      click: () => {
        dispatchToRenderer('overlay:open-drawer', { tab: 'aiSetup' });
      },
    },
    {
      label: 'Move & Resize HUD (Alt+L)',
      click: () => dispatchToRenderer('overlay:toggle-hud-edit'),
    },
    {
      label: 'Starter Guide & Tutorial',
      click: () => {
        dispatchToRenderer('overlay:open-tutorial');
      },
    },
    {
      label: 'Settings',
      click: () => {
        dispatchToRenderer('overlay:open-drawer', { tab: 'settings' });
      },
    },
    { type: 'separator' },
    {
      label: 'Auto-Start With Windows (Idle Until PoE 2 Opens)',
      type: 'checkbox',
      checked: Boolean(cfg.autoStartWithPoe2),
      click: (item) => {
        const next = saveClientConfig({ autoStartWithPoe2: Boolean(item.checked) });
        applyAutoStartSetting(next.autoStartWithPoe2);
        updateTrayStatusMenu();
      },
    },
    { label: 'Quit PoE2 Companion', click: () => app.quit() },
  ]);

  tray.setContextMenu(menu);
}

function createTray() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
    <rect width="32" height="32" rx="6" fill="#181410"/>
    <polygon points="16,4 28,16 16,28 4,16" fill="#d4a24c" stroke="#f5d796" stroke-width="2"/>
  </svg>`;
  const icon = nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);
  tray = new Tray(icon.resize({ width: 16, height: 16 }));
  updateTrayStatusMenu();
  tray.on('click', () => {
    updateTrayStatusMenu();
    tray.popUpContextMenu();
  });
}

function showLegalWelcomeWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return { ok: false, error: 'Welcome window unavailable.' };
  }
  legalWelcomeActive = true;
  mainWindow.setAlwaysOnTop(false);
  mainWindow.setSkipTaskbar(false);
  mainWindow.setFocusable(true);
  mainWindow.setIgnoreMouseEvents(false);
  mainWindow.show();
  mainWindow.focus();
  return { ok: true };
}

async function startAcceptedServices() {
  const cfg = loadClientConfig();
  if (!hasCurrentLegalAcceptance(cfg)) {
    throw new Error('Accept the current Terms of Use before starting PoE2 Companion.');
  }
  if (acceptedServicesStart) return acceptedServicesStart;
  acceptedServicesStart = initializeAcceptedServices(cfg);
  try {
    await acceptedServicesStart;
  } catch (error) {
    acceptedServicesStart = null;
    logWatcher?.stop();
    winInput.stop();
    if (localServer) {
      try { localServer.close(); } catch { /* ignore */ }
      localServer = null;
    }
    throw error;
  }
}

async function initializeAcceptedServices(cfg) {
  if (cfg.pobCustomDir) await pobEngine.setCustomDir(cfg.pobCustomDir);
  // Path of Building 2 Bridge and its IPC are initialized only after acceptance.
  if (!pobBridge) {
    pobBridge = new Pob2Bridge({
      userDataDir: app.getPath('userData'),
      winInput,
      shouldAutoClosePob: () => Boolean(loadClientConfig().autoClosePobAfterImport),
      onBuildImported: (payload) => {
        dispatchToRenderer('overlay:pob-imported', payload);
        if (payload?.autoClosedPob && mainWindow && !mainWindow.isDestroyed()) {
          dispatchToRenderer('overlay:open-drawer', { tab: 'build' });
        }
      },
      onInstallProgress: (payload) => sendToRenderer('overlay:pob-install-progress', payload),
    });
  }
  if (cfg.pobCustomDir) pobBridge.setCustomDir(cfg.pobCustomDir);
  await startEmbeddedLocalApi();
  winInput.cancelShutdown();
  winInput.start();
  warmPobDiscoveryCache();
  if (cfg.autoStartWithPoe2) applyAutoStartSetting(true);

  logWatcher = new ClientLogWatcher(cfg.clientLogPath, () => winInput.getPoe2ExecutablePath(), {
    lastCharacter: () => loadClientConfig().autoCharacter?.name || '',
    isOwnCharacter: (name) => pobBridge.hasSavedBuildOf(name),
  });
  const saveCredits = (patch) => {
    const saved = saveClientConfig(patch);
    if (!patch.verisiumProgressByScope) return;
    // The page skips a reward that it still shows as credited.
    const { cfg, wasdDetected, effectivePriceCheckKey } = resolveAndSyncPriceCheckHotkey(saved, { persist: false });
    notifyRendererClientConfig(cfg, wasdDetected, effectivePriceCheckKey);
  };
  const noteOtherPlayers = (login) => {
    login.otherPlayers.forEach((name) => otherPlayersOfLogin.add(name));
    const patch = takeBackCredits(loadClientConfig(), login);
    if (patch) saveCredits(patch);
  };
  logWatcher.on('login-ended', (login) => {
    noteOtherPlayers(login);
    const patch = returnCredits(loadClientConfig(), login);
    if (patch) saveCredits(patch);
  });
  logWatcher.on('zone', ({ zone, initial }) => {
    diagLog?.record('log', 'zone:changed', { zone, initial: Boolean(initial) });
    dispatchToRenderer('overlay:zone-changed', { zone, initial });
  });
  logWatcher.on('character-reset', ({ path: nextPath, reason, initial = false, otherPlayers = [], strangers = [], since = '' }) => {
    diagLog?.record('log', 'char:reset', { hasLogPath: Boolean(nextPath), reason });
    noteOtherPlayers({ otherPlayers, since });
    // Another log file means another installation. In every other case the player most likely goes on with
    // the same character, so it stays on screen with its build, and is credited again once the log names it.
    // If the log had named another player by mistake, the character from before this login comes back.
    const { autoCharacter, characterBefore } = loadClientConfig();
    const known = reason === 'path-changed' ? null
      : [autoCharacter, characterBefore].find((ch) => ch?.name && !otherPlayersOfLogin.has(ch.name.toLowerCase()));
    const unconfirmed = known ? { ...known, identityConfirmed: false } : null;
    const isNewLogin = reason === 'character-select' || reason === 'path-changed';
    saveClientConfig({
      autoCharacter: unconfirmed,
      ...(isNewLogin ? { characterBefore: null } : {}),
      // At the start of the app this can be the login of the last run. The times in the log tell.
      ...(isNewLogin && !initial ? endLogin(loadClientConfig(), strangers) : {}),
    });
    latestCharacterUpdate = unconfirmed && { ...unconfirmed, identityLost: true, reason };
    dispatchToRenderer('overlay:character-updated', latestCharacterUpdate);
  });
  logWatcher.on('character', (ch, { isNewLogin, otherPlayers, strangers, since, now }) => {
    diagLog?.record('log', 'char:updated', { hasCharacter: Boolean(ch?.name), className: ch?.className || null, level: ch?.level || null });
    otherPlayersOfLogin.clear();
    noteOtherPlayers({ otherPlayers, since });
    const cfgNow = loadClientConfig();
    const { autoCharacter, characterBefore } = cfgNow;
    const previous = autoCharacter || {};
    const sameCharacter = String(previous.name || '').trim().toLowerCase() === String(ch?.name || previous.name || '').trim().toLowerCase();
    latestCharacterUpdate = { ...(sameCharacter ? previous : {}), ...ch, identityConfirmed: true };
    const isReplaced = !sameCharacter && previous.name && (isNewLogin || !characterBefore);
    saveCredits({
      autoCharacter: latestCharacterUpdate,
      ...(isReplaced ? { characterBefore: previous } : {}),
      // After a restart of the app the login may still be the same one. The times in the log tell.
      ...startCredits(cfgNow, ch.name, { strangers, since, now, isNewLogin: isNewLogin && !ch.initial }),
    });
    // A guided import that is waiting for the player's Copy is meant for the character they are playing.
    pobBridge.currentCharacterHint = latestCharacterUpdate.name;
    dispatchToRenderer('overlay:character-updated', latestCharacterUpdate);
  });
  logWatcher.on('whisper', (whisper) => {
    diagLog?.record('log', 'whisper:received', { isTrade: Boolean(whisper?.isTrade) });
    dispatchToRenderer('overlay:whisper', whisper);
  });
  logWatcher.on('verisium', (ev) => {
    diagLog?.record('log', 'verisium:detected', { id: ev?.id, status: ev?.status, zone: ev?.zone });
    dispatchToRenderer('overlay:verisium-event', ev);
  });
  logWatcher.on('quest-progress', (ev) => {
    diagLog?.record('log', 'quest:progress', { kind: ev?.kind, zone: ev?.completedZone || ev?.zone, rewardId: ev?.rewardId || null });
    dispatchToRenderer('overlay:quest-progress', ev);
  });
  logWatcher.on('trade-action', () => {
    diagLog?.record('log', 'trade:action-detected');
    const cur = loadClientConfig();
    if (cur.autoCloseTradePopup !== false) {
      tradeBrowser.handleTradeActionDetected({ autoClose: true }).catch(() => {});
    }
  });
  await logWatcher.start();
  registerAcceptedRuntimeIpc();
  acceptedServicesStarted = true;
  if (tray) updateTrayStatusMenu();
}

function registerLegalIpc() {
  ipcMain.handle('overlay:get-legal-status', () => legalStatus(loadClientConfig()));
  ipcMain.handle('overlay:get-legal-document', (_e, kind) => readLegalDocument(kind));
  ipcMain.handle('overlay:get-client-config', () => {
    const cfg = loadClientConfig();
    const synced = resolveAndSyncPriceCheckHotkey(cfg, { persist: true, reRegisterIfChanged: true });
    return {
      ...synced.cfg,
      hotkeys: { ...(synced.cfg.hotkeys || {}), priceCheck: synced.effectivePriceCheckKey },
      poe2WasdDetected: synced.wasdDetected,
      effectivePriceCheckHotkey: synced.effectivePriceCheckKey,
      effectivePriceCheckHotkeyDisplay: formatHotkeyDisplay(synced.effectivePriceCheckKey),
    };
  });
  ipcMain.handle('overlay:get-app-version', () => app.getVersion());
  ipcMain.handle('overlay:show-legal-welcome', () => {
    if (acceptedServicesStarted) return { ok: false, error: 'Welcome agreement already accepted.' };
    return showLegalWelcomeWindow();
  });
  ipcMain.handle('overlay:accept-legal-terms', async (_e, confirmed) => {
    if (confirmed !== true || !legalWelcomeActive) {
      return { ok: false, error: 'Please review and check the agreement first.' };
    }
    try {
      if (!readLegalDocument('terms').ok || !readLegalDocument('privacy').ok) {
        throw new Error('The bundled agreement documents are unavailable. Please reinstall PoE2 Companion.');
      }
      if (!hasCurrentLegalAcceptance(loadClientConfig())) {
        saveClientConfig({ legalAcceptance: makeLegalAcceptance(confirmed, app.getVersion()) });
      }
      await startAcceptedServices();
      legalAcceptedThisLaunch = true;
      legalWelcomeActive = false;
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.setSkipTaskbar(true);
        hideOverlayCompletely();
      }
      return { ok: true, config: loadClientConfig() };
    } catch (error) {
      return { ok: false, error: error.message || 'Could not start PoE2 Companion.' };
    }
  });
  ipcMain.handle('overlay:decline-legal-terms', () => {
    app.quit();
    return { ok: true };
  });
}

function registerAcceptedRuntimeIpc() {
  ipcMain.on('overlay:renderer-ready', () => {
    if (rendererReady || !acceptedServicesStarted) return;
    rendererReady = true;
    const cfg = loadClientConfig();
    sendToRenderer('overlay:character-updated', latestCharacterUpdate);
    if (logWatcher?.currentZone) {
      sendToRenderer('overlay:zone-changed', { zone: logWatcher.currentZone, initial: false });
    }
    const queued = pendingRendererEvents.splice(0, pendingRendererEvents.length);
    const hasPendingUiOpen = queued.some((ev) => /^overlay:open-/.test(ev.channel));
    for (const ev of queued) {
      // Initial character & zone state were just sent synchronously above; skip redundant queued zone/char snapshots
      if (ev.channel === 'overlay:character-updated' || ev.channel === 'overlay:zone-changed') continue;
      sendToRenderer(ev.channel, ev.payload);
    }
    if (legalAcceptedThisLaunch || (!hasPendingUiOpen && !cfg.hasSeenTutorial && !launchedInAutostart)) {
      // Renderer opens #tutorial-shell FIRST and then calls api.setInteractive(true)
      sendToRenderer('overlay:open-tutorial');
    }
    registerPrimaryHotkeys(cfg);
    if (!focusPollTimer) armFocusPoll(cfg);
  });
  ipcMain.on('overlay:set-interactive', (_e, interactive) => setOverlayInteractive(interactive));
  ipcMain.on('overlay:hover-passthrough', (_e, allowClick) => setHoverPassthrough(allowClick));
  ipcMain.on('overlay:log-action', (_e, payload) => {
    if (!payload || !diagLog) return;
    diagLog.record(payload.source || 'renderer', payload.action || 'action', payload.detail ?? null);
  });
  /** Every character name this PC has stored, so none of them survives in an exported diagnostic log. */
  const knownCharacterNames = (cfg) => [
    cfg.autoCharacter?.name,
    cfg.characterBefore?.name,
    ...Object.keys(cfg.characterProgress || {}),
    ...Object.keys(cfg.verisiumProgressByScope || {}).map((scope) => scope.split('|').pop()),
    ...(pobBridge ? pobBridge.listSavedBuilds().map((build) => build.characterName) : []),
  ].filter((name) => name && !/^(?:all|default)$/i.test(name));
  ipcMain.handle('overlay:get-diagnostic-log', (_e, rendererState = {}) => {
    const curCfg = loadClientConfig();
    const activeChar = curCfg.autoCharacter?.name || rendererState?.characterName || '';
    let savedBuild = null;
    try {
      savedBuild = pobBridge ? pobBridge.loadSavedBuild(activeChar) : null;
    } catch {
      savedBuild = null;
    }
    const runtime = {
      currentZone: logWatcher?.currentZone || null,
      clientLogFound: Boolean(logWatcher?.filePath),
      customClientLogConfigured: Boolean(curCfg.clientLogPath),
      poe2Running: lastPoe2Running,
      poe2Focused: lastPoe2Focused,
      usingNativeHelper: winInput.isUsingNativeHelper(),
      pobStatus: pobBridge ? pobBridge.getStatus(activeChar) : null,
      pobEngineStatus: pobEngine.getAvailability(),
    };
    const result = diagLog.buildBundle({
      appVersion: app.getVersion(),
      edition: 'public',
      packaged: app.isPackaged,
      clientConfig: curCfg,
      runtime,
      savedBuild,
      rendererState,
      knownNames: knownCharacterNames(curCfg),
    });
    return { ok: true, ...result };
  });
  ipcMain.handle('verisium:scan-log', async (_e, opts = {}) => {
    try {
      const dialogueLog = buildDialogueStatusPayload();
      const logPath = logWatcher?.filePath || (logWatcher ? await logWatcher._resolveFilePath() : null);
      if (!logPath) {
        return { ok: false, dialogueLog, error: 'PoE 2 Client.txt not found yet. Launch Path of Exile 2 or check your Client.txt path in Settings.' };
      }
      const charName = String(opts?.characterName || '').trim();
      const res = await scanClientLogForVerisium(logPath, {
        characterName: charName,
        onlyMatchingCharacter: opts?.onlyMatchingCharacter !== undefined ? Boolean(opts.onlyMatchingCharacter) : Boolean(charName),
      });
      diagLog?.record('main', 'verisium:scan-log', res.ok ? { ...res.summary, dialogueEnabled: dialogueLog.enabled } : res.error);
      return { ...res, dialogueLog };
    } catch (err) {
      return { ok: false, error: err.message || 'Could not scan Client.txt for Verisium Runestones.' };
    }
  });
  ipcMain.handle('verisium:dialogue-status', () => buildDialogueStatusPayload());
  ipcMain.handle('verisium:dismiss-dialogue-notice', () => {
    saveClientConfig({ verisiumDialogueNoticeDismissed: true });
    return buildDialogueStatusPayload();
  });
  ipcMain.handle('verisium:merge', (_e, { scopeKey = 'default|all', incoming = {} } = {}) => {
    const curCfg = loadClientConfig();
    const safeKey = String(scopeKey || getVerisiumScopeKey()).slice(0, 96);
    const isOtherPlayers = [...otherPlayersOfLogin].some((name) => isVerisiumScopeOf(safeKey, name));
    const merged = mergeVerisiumMaps(readVerisiumScope(curCfg, safeKey), isOtherPlayers ? withoutLogRecords(incoming) : incoming);
    const saved = saveClientConfig({ verisiumProgressByScope: { ...curCfg.verisiumProgressByScope, [safeKey]: merged } });
    return { ok: true, scopeKey: safeKey, progress: merged, clientConfig: saved };
  });
  ipcMain.handle('char-progress:patch', (_e, { charKey = 'default', patch = {} } = {}) => {
    const safeKey = String(charKey || 'default').trim().toLowerCase().slice(0, 96) || 'default';
    const curCfg = loadClientConfig();
    const allProg = { ...(curCfg.characterProgress || {}) };
    const prev = (allProg[safeKey] && typeof allProg[safeKey] === 'object')
      ? allProg[safeKey]
      : { visitedZones: [], manualStepOrder: null, checkedRewards: [], uncheckedRewards: [], rewardSources: {} };
    // A credit from the log can still be on its way when its owner turns out to be another player.
    const isFromPlayerOrPob = patch.manualToggle || patch.allowQuestRewind || patch.autoAddSource === 'pob2';
    if (otherPlayersOfLogin.has(safeKey) && !isFromPlayerOrPob) return { ok: true, charKey: safeKey, entry: prev, clientConfig: curCfg };

    const visitedMap = new Map();
    for (const z of [...(prev.visitedZones || []), ...(Array.isArray(patch.addVisitedZones) ? patch.addVisitedZones : []), ...(Array.isArray(patch.visitedZones) ? patch.visitedZones : [])]) {
      const s = String(z || '').trim();
      if (s && !visitedMap.has(s.toLowerCase())) visitedMap.set(s.toLowerCase(), s);
    }

    const checkedSet = new Set(Array.isArray(prev.checkedRewards) ? prev.checkedRewards : []);
    const uncheckedSet = new Set(Array.isArray(prev.uncheckedRewards) ? prev.uncheckedRewards : []);
    const sources = { ...(prev.rewardSources && typeof prev.rewardSources === 'object' ? prev.rewardSources : {}) };

    // Explicit manual toggle (always wins)
    if (patch.manualToggle && patch.manualToggle.rewardId) {
      const rid = String(patch.manualToggle.rewardId);
      if (patch.manualToggle.checked) {
        checkedSet.add(rid);
        uncheckedSet.delete(rid);
        sources[rid] = 'manual';
      } else {
        checkedSet.delete(rid);
        uncheckedSet.add(rid);
        delete sources[rid];
      }
    }

    // Auto-check rewards from PoB2 or Client.txt (never overrides explicit manual uncheck or re-labels existing sourceless manual checks!)
    if (Array.isArray(patch.autoAddRewards)) {
      const src = String(patch.autoAddSource || 'pob2');
      for (const rawId of patch.autoAddRewards) {
        const rid = String(rawId || '').trim();
        if (!rid || uncheckedSet.has(rid)) continue;
        if (!checkedSet.has(rid)) {
          checkedSet.add(rid);
          sources[rid] = src;
        }
      }
    }

    // Reconcile PoB2 missing IDs: remove stale 'pob2' auto-checks while strictly preserving 'manual' & 'clientlog' checks!
    if (Array.isArray(patch.reconcilePobMissing)) {
      for (const rawId of patch.reconcilePobMissing) {
        const rid = String(rawId || '').trim();
        if (!rid) continue;
        if (checkedSet.has(rid) && sources[rid] === 'pob2') {
          checkedSet.delete(rid);
          delete sources[rid];
        }
      }
    }

    const completedDialogueZones = new Set([
      ...(Array.isArray(prev.completedDialogueZones) ? prev.completedDialogueZones : []),
      ...(Array.isArray(patch.completedDialogueZones) ? patch.completedDialogueZones : []),
    ].filter((name) => typeof name === 'string' && name.trim()));
    const nextEntry = {
      ...prev,
      completedDialogueZones: Array.from(completedDialogueZones),
      visitedZones: Array.from(visitedMap.values()),
      checkedRewards: Array.from(checkedSet),
      uncheckedRewards: Array.from(uncheckedSet),
      rewardSources: sources,
    };

    if (typeof patch.questProgressOrder === 'number') {
      nextEntry.questProgressOrder = patch.allowQuestRewind
        ? patch.questProgressOrder
        : Math.max(Number(prev.questProgressOrder || 0), patch.questProgressOrder);
    }
    if (patch.manualStepOrder !== undefined) {
      nextEntry.manualStepOrder = patch.manualStepOrder;
    }

    const saved = saveClientConfig({ characterProgress: { [safeKey]: nextEntry } });
    return { ok: true, charKey: safeKey, entry: nextEntry, clientConfig: saved };
  });
  ipcMain.handle('verisium:toggle', (_e, { scopeKey = 'default|all', entryId = '', checked = false, reset = false } = {}) => {
    if (!entryId) return { ok: false, error: 'Missing entryId' };
    const curCfg = loadClientConfig();
    const safeKey = String(scopeKey || getVerisiumScopeKey()).slice(0, 96);
    const cur = readVerisiumScope(curCfg, safeKey);
    if (reset || checked === null) {
      delete cur[entryId];
    } else {
      cur[entryId] = checked
        ? { status: 'manual', source: 'user', evidence: 'Marked unlocked by you', updatedAt: new Date().toISOString() }
        : { status: 'manual_off', source: 'user', evidence: "Unchecked by you (won't auto-recheck)", updatedAt: new Date().toISOString() };
    }
    const saved = saveClientConfig({ verisiumProgressByScope: { ...curCfg.verisiumProgressByScope, [safeKey]: cur } });
    diagLog?.record('main', 'verisium:toggle', { entryId, checked: reset ? 'reset' : checked });
    return { ok: true, scopeKey: safeKey, progress: cur, clientConfig: saved };
  });
  ipcMain.handle('overlay:get-local-api-token', () => localApiToken);
  ipcMain.handle('verisium:scan-tome-ocr', async () => {
    const snip = await captureScreenSnipFromUser();
    if (!snip.ok || !snip.dataUrl) return snip;
    const b64 = snip.dataUrl.replace(/^data:image\/\w+;base64,/, '');
    const tmpPath = path.join(os.tmpdir(), `poe2_tome_snip_${Date.now()}.jpg`);
    fs.writeFileSync(tmpPath, Buffer.from(b64, 'base64'));
    try {
      const text = (await winInput.ocrImageFile(tmpPath, 3000)) || '';
      const matched = matchRuneshapeTomeOcr(text);
      diagLog?.record('main', 'verisium:scan-tome-ocr', { matchedCount: matched.matched.length, undiscoveredCount: matched.undiscoveredCount, lineCount: matched.lineCount });
      return { ...matched, rawTextPreview: text.slice(0, 400) };
    } finally {
      try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    }
  });
  ipcMain.handle('overlay:get-local-api-url', () => localApiUrl);
  ipcMain.handle('overlay:open-external', (_e, url) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) return shell.openExternal(url);
    return false;
  });
  ipcMain.handle('overlay:open-trade-url', async (_e, url) => {
    const cur = loadClientConfig();
    const bounds = screen.getPrimaryDisplay().bounds;
    const pref = cur.tradeBrowser || 'system';
    suppressBlurCloseUntil = Date.now() + 2500;
    const res = await tradeBrowser.openTradeUrl(url, { preference: pref, bounds });
    if (res?.ok && res.mode !== 'in-overlay' && mainWindow && !mainWindow.isDestroyed()) {
      externalTradeHandoff = true;
      mainWindow.setAlwaysOnTop(false);
      mainWindow.setIgnoreMouseEvents(true, { forward: true });
    }
    return res;
  });
  ipcMain.handle('overlay:get-trade-browsers', () => {
    const cur = loadClientConfig();
    const detected = tradeBrowser.getDetectedBrowsers();
    return {
      ...detected,
      preference: cur.tradeBrowser || 'system',
      autoCloseTradePopup: cur.autoCloseTradePopup !== false,
      resolvedLabel: tradeBrowser.getResolvedLabel(cur.tradeBrowser || 'system'),
    };
  });
  ipcMain.handle('overlay:open-folder', (_e, dirPath) => {
    if (typeof dirPath === 'string' && dirPath.trim()) {
      fs.mkdirSync(dirPath, { recursive: true });
      return shell.openPath(dirPath);
    }
    return false;
  });
  ipcMain.handle('overlay:pick-folder', async (_e, title) => {
    dialogOpen = true;
    suppressBlurCloseUntil = Date.now() + 600000;
    let res;
    try {
      res = await dialog.showOpenDialog(mainWindow, {
        title: String(title || 'Select Folder'),
        properties: ['openDirectory', 'createDirectory'],
      });
    } finally {
      dialogOpen = false;
      suppressBlurCloseUntil = Date.now() + 1200;
    }
    if (res.canceled || !res.filePaths || !res.filePaths.length) {
      return { ok: false, canceled: true };
    }
    return { ok: true, dir: res.filePaths[0] };
  });
  ipcMain.handle('overlay:copy-clipboard', (_e, text) => clipboardIo.writeText(text));
  ipcMain.handle('overlay:acknowledge-legal-notice', (_e, kind) => {
    if (!['screenCapture', 'voiceDictation'].includes(kind)) {
      return { ok: false, error: 'Unknown notice.' };
    }
    const cfg = loadClientConfig();
    if (kind === 'screenCapture' && !cfg.jitSeen?.screenCapture) {
      return { ok: false, error: 'Review the screenshot notice before capturing.' };
    }
    const config = saveClientConfig({ jitSeen: { ...cfg.jitSeen, [kind]: true } });
    return { ok: true, config };
  });
  ipcMain.handle('overlay:save-client-config', (_e, patch) => {
    const safePatch = { ...(patch || {}) };
    delete safePatch.pobCustomDir;
    delete safePatch.legalAcceptance;
    delete safePatch.jitSeen;
    if (safePatch.autoCheckUpdatesAndGuides !== undefined) {
      safePatch.autoCheckUpdatesAndGuides = safePatch.autoCheckUpdatesAndGuides === true;
    }
    const prevCfg = loadClientConfig();
    const prevLogPath = String(prevCfg.clientLogPath || '').trim();
    const next = saveClientConfig(safePatch);
    if (safePatch.hotkeys !== undefined || safePatch.quickChatHotkeys !== undefined) {
      registerPrimaryHotkeys(next);
      updateTrayStatusMenu();
    }
    if (safePatch.clientLogPath !== undefined && logWatcher && String(next.clientLogPath || '').trim() !== prevLogPath) {
      logWatcher.setPath(next.clientLogPath);
    }
    if (safePatch.autoStartWithPoe2 !== undefined) {
      applyAutoStartSetting(next.autoStartWithPoe2);
      updateTrayStatusMenu();
    }
    const synced = resolveAndSyncPriceCheckHotkey(next, { persist: true, reRegisterIfChanged: true });
    return {
      ...synced.cfg,
      hotkeys: { ...(synced.cfg.hotkeys || {}), priceCheck: synced.effectivePriceCheckKey },
      poe2WasdDetected: synced.wasdDetected,
      effectivePriceCheckHotkey: synced.effectivePriceCheckKey,
      effectivePriceCheckHotkeyDisplay: formatHotkeyDisplay(synced.effectivePriceCheckKey),
    };
  });
  ipcMain.handle('overlay:chat-command', async (_e, cmd) => {
    const res = await winInput.sendChatCommand(cmd);
    // NEVER overwrite the player's Windows clipboard automatically when native chat dispatch refuses
    // (especially clipboard-preserve-unsafe / clipboard-changed / clipboard-busy); Whisper Bar offers an explicit manual Copy button!
    return {
      ...res,
      ...(res?.ok ? {} : { reason: describeChatFailure(res?.value) }),
      clipboardRestoreFailed: Boolean(res?.clipboardRestoreFailed),
      clipboardProtected: Boolean(!res?.ok && [
        'clipboard-preserve-unsafe',
        'clipboard-changed',
        'clipboard-busy',
        'clipboard-recovery-pending',
      ].includes(String(res?.value || '').toLowerCase())),
    };
  });
  ipcMain.handle('overlay:capture-now', async (_e, mode) => {
    const identity = await winInput.getForegroundPoe2Identity();
    const frame = mode === 'screen' || mode === 'both' ? await captureGameFrameWithNotice(identity) : null;
    const captureError = frame && !frame.ok ? frame.code : null;
    const itemCap = !captureError && identity && (mode === 'item' || mode === 'both') ? await captureItemFromCursor('price', identity) : { text: '', status: 'skipped' };
    const itemText = typeof itemCap === 'string' ? itemCap : (itemCap?.text || '');
    const copyStatus = typeof itemCap === 'string' ? (itemText ? 'ok' : 'empty') : (itemCap?.status || 'empty');
    return { itemText, copyStatus, screenshotBase64: frame?.ok ? frame.dataUrl : null, captureError, zone: logWatcher ? logWatcher.currentZone : null };
  });

  ipcMain.handle('pob:pick-custom-dir', async () => {
    dialogOpen = true;
    suppressBlurCloseUntil = Date.now() + 600000;
    let res;
    try {
      res = await dialog.showOpenDialog(mainWindow, {
        title: 'Select Path of Building Community (PoE2) Install Folder',
        properties: ['openDirectory'],
      });
    } finally {
      dialogOpen = false;
      suppressBlurCloseUntil = Date.now() + 1200;
    }
    if (res.canceled || !res.filePaths || !res.filePaths.length) {
      return { ok: false, canceled: true };
    }
    const chosen = res.filePaths[0];
    if (!isValidPob2Dir(chosen)) {
      return { ok: false, error: 'That folder does not look like a Path of Building Community (PoE2) install (must be the PoE2 edition, not PoE1).' };
    }
    saveClientConfig({ pobCustomDir: chosen });
    await pobEngine.setCustomDir(chosen);
    pobBridge.setCustomDir(chosen);
    return { ok: true, dir: chosen, availability: pobEngine.getAvailability() };
  });
  ipcMain.handle('pob:engine-cancel', () => pobEngine.cancelActiveAndWait());

  ipcMain.handle('pob:status', (_e, currentCharName) => pobBridge.getStatus(currentCharName || ''));
  ipcMain.handle('pob:load-build', (_e, charName) => {
    const build = pobBridge.loadSavedBuild(charName || '');
    const analysis = build ? analyzeBuild(build) : null;
    return { build, analysis };
  });
  ipcMain.handle('pob:save-build', (_e, build) => {
    if (!build || typeof build !== 'object' || Array.isArray(build)) return { ok: false, error: 'Invalid build payload.' };
    // Atomic field-specific update mode: strictly require a plain object patch + characterName (reject boolean/malformed _atomicPatch so it can NEVER overwrite the full build!).
    if (Object.prototype.hasOwnProperty.call(build, '_atomicPatch')) {
      const patchObj = build._atomicPatch;
      const charName = typeof build.characterName === 'string' ? build.characterName.trim() : '';
      if (!patchObj || typeof patchObj !== 'object' || Array.isArray(patchObj) || !charName) {
        return { ok: false, error: 'Invalid atomic build patch payload.' };
      }
      const expectedSaveRev = build._expectedSaveRev !== undefined ? build._expectedSaveRev : null;
      const patchRes = pobBridge.updateBuildFields(charName, patchObj, { expectedSaveRev });
      if (!patchRes.ok) {
        return {
          ok: false,
          stale: Boolean(patchRes.stale),
          error: patchRes.stale ? 'Build was updated concurrently; reloaded latest saved state.' : (patchRes.error || 'Build update failed.'),
          currentBuild: patchRes.currentBuild || null,
          currentAnalysis: patchRes.currentBuild ? analyzeBuild(patchRes.currentBuild) : null,
        };
      }
      return { ok: true, build: patchRes.build, analysis: analyzeBuild(patchRes.build) };
    }
    let toSave = { ...build };
    const shouldReparse = Boolean(toSave._reparseFromRawXml && toSave.rawXml);
    const expectedSaveRev = toSave._expectedSaveRev !== undefined ? toSave._expectedSaveRev : null;
    const preserveNewerTarget = Boolean(toSave._preserveDiskTargetIfUnchanged);
    const updatedGearSlot = typeof toSave._updatedGearSlot === 'string' ? toSave._updatedGearSlot : '';
    // Strip ALL internal '_' control keys before saving so transient metadata never persists to disk!
    for (const k of Object.keys(toSave)) {
      if (k.startsWith('_')) delete toSave[k];
    }
    const prevSaved = toSave.characterName ? pobBridge.loadSavedBuild(toSave.characterName) : null;
    if (expectedSaveRev !== null && prevSaved && Number(prevSaved.saveRev || 0) !== Number(expectedSaveRev)) {
      return {
        ok: false,
        stale: true,
        error: 'Build was updated concurrently; reloaded latest saved state.',
        currentBuild: prevSaved,
        currentAnalysis: analyzeBuild(prevSaved),
      };
    }
    // Guard against accidental destructive sparse overwrites when a fuller saved build already exists on disk!
    const prevHasRichBuild = Boolean(
      prevSaved && (
        prevSaved.rawXml ||
        Object.keys(prevSaved.equipped || {}).length > 0 ||
        (Array.isArray(prevSaved.skills) && prevSaved.skills.length > 0)
      )
    );
    const incomingIsSparse = !toSave.rawXml &&
      Object.keys(toSave.equipped || {}).length === 0 &&
      (!Array.isArray(toSave.skills) || toSave.skills.length === 0);
    if (prevHasRichBuild && incomingIsSparse) {
      return {
        ok: false,
        error: 'Refused to overwrite saved build with an incomplete build payload.',
        currentBuild: prevSaved,
        currentAnalysis: analyzeBuild(prevSaved),
      };
    }
    if (shouldReparse) {
      const preservedCharName = String(prevSaved?.characterName || toSave.characterName || '').trim();
      const reparsed = parsePobXml(toSave.rawXml, {
        characterNameHint: preservedCharName,
        overrideCharacterName: preservedCharName,
      });
      if (!reparsed) {
        return { ok: false, error: 'Updated PoB2 XML could not be reparsed cleanly — previous build preserved.' };
      }
      // Preserve pending note-only quick edits (gear & skills) + provenance (source, league, pobFilePath) across XML reparse!
      const prevPending = prevSaved?.pendingQuickEdits && typeof prevSaved.pendingQuickEdits === 'object' ? prevSaved.pendingQuickEdits : null;
      const incomingPending = toSave.pendingQuickEdits && typeof toSave.pendingQuickEdits === 'object' ? toSave.pendingQuickEdits : null;
      const pendingGear = { ...(prevPending?.gear || {}), ...(incomingPending?.gear || {}) };
      if (updatedGearSlot) delete pendingGear[updatedGearSlot];
      const edits = applyPendingQuickEdits(reparsed, {
        gear: pendingGear,
        skills: [incomingPending?.skills, prevPending?.skills].find(Array.isArray) || [],
      });
      toSave = {
        ...reparsed,
        equipped: edits.equipped,
        skills: edits.skills,
        source: toSave.source || prevSaved?.source || reparsed.source || '',
        league: toSave.league || prevSaved?.league || reparsed.league || '',
        importSource: toSave.importSource || prevSaved?.importSource || '',
        importedFrom: toSave.importedFrom || prevSaved?.importedFrom || '',
        pobFilePath: toSave.pobFilePath || prevSaved?.pobFilePath || '',
        targetBuildInput: preserveNewerTarget
          ? (prevSaved?.targetBuildInput ?? toSave.targetBuildInput ?? '')
          : (toSave.targetBuildInput ?? prevSaved?.targetBuildInput ?? ''),
        targetBuildLabel: preserveNewerTarget
          ? (prevSaved?.targetBuildLabel ?? toSave.targetBuildLabel ?? '')
          : (toSave.targetBuildLabel ?? prevSaved?.targetBuildLabel ?? ''),
        selectedMainSkills: Array.isArray(toSave.selectedMainSkills) ? toSave.selectedMainSkills : reparsed.selectedMainSkills,
        selectedSkillGroups: Array.isArray(toSave.selectedSkillGroups) ? toSave.selectedSkillGroups : reparsed.selectedSkillGroups,
        ...(edits.pendingQuickEdits ? { pendingQuickEdits: edits.pendingQuickEdits } : {}),
        quickSwapPendingReimport: Boolean(edits.pendingQuickEdits || toSave.quickSwapPendingReimport),
        importedAt: toSave.importedAt || new Date().toISOString(),
        saveRev: Number(prevSaved?.saveRev || toSave.saveRev || 0),
      };
    } else if (prevSaved) {
      if (!toSave.source && prevSaved.source) toSave.source = prevSaved.source;
      if (!toSave.importSource && prevSaved.importSource) toSave.importSource = prevSaved.importSource;
      // A build that says nothing about a target guide must not erase the one saved for this character.
      if (preserveNewerTarget || toSave.targetBuildInput === undefined) {
        toSave.targetBuildInput = prevSaved.targetBuildInput ?? toSave.targetBuildInput ?? '';
        toSave.targetBuildLabel = prevSaved.targetBuildLabel ?? toSave.targetBuildLabel ?? '';
      }
    }
    const saveRes = pobBridge.saveBuild(toSave, { expectedSaveRev });
    if (saveRes && typeof saveRes === 'object' && !saveRes.stale) {
      return { ok: false, error: saveRes.error || 'Build could not be saved.' };
    }
    if (saveRes && typeof saveRes === 'object') {
      return {
        ok: false,
        stale: true,
        error: 'Build was updated concurrently; reloaded latest saved state.',
        currentBuild: saveRes.currentBuild || null,
        currentAnalysis: saveRes.currentBuild ? analyzeBuild(saveRes.currentBuild) : null,
      };
    }
    return { ok: true, build: toSave, analysis: analyzeBuild(toSave) };
  });
  ipcMain.handle('pob:analyze-build', (_e, { build, pobLab = null, focusTick = 4, budget = '1-5 div', league = 'Conquerors of Wraeclast' } = {}) => {
    if (!build || typeof build !== 'object') return { ok: false, analysis: null };
    return {
      ok: true,
      analysis: analyzeBuild(build, {
        focusTick: Number(focusTick || 4),
        budget: String(budget || '1-5 div'),
        league: String(league || 'Conquerors of Wraeclast'),
        pobLab,
      }),
    };
  });
  ipcMain.handle('pob:parse-code', async (_e, { code, characterName, identityChoice = '', focusTick, budget, league }) => {
    try {
      const xml = await resolvePobInputToXml(code || '');
      if (!xml) return { ok: false, error: 'Could not read that Path of Building 2 code or pobb.in link.' };
      const build = parsePobXml(xml);
      if (!build) return { ok: false, error: 'That text did not contain a valid Path of Building 2 build.' };
      // A code of another character is only imported once the player has said whose build it is.
      const activeName = String(characterName || '').trim();
      const owner = pobBridge.identifyImport(build, activeName);
      if (owner.isOther && !['import-name', 'active-character'].includes(identityChoice)) {
        const importedCharacterText = owner.isNamed ? owner.name : `another character (level ${build.level} ${build.ascendClassName || build.className})`;
        return {
          ok: false,
          needsIdentityConfirmation: true,
          importedCharacterName: owner.name,
          importedCharacterText,
          activeCharacterName: activeName,
          error: `This code is for ${importedCharacterText}, but ${activeName} is your active character. Choose whose build it is.`,
        };
      }
      build.characterName = owner.isOther && identityChoice === 'active-character' ? activeName : owner.name;
      // Side-effect-free decode: tag canonical pob2-paste provenance and let the renderer perform one authoritative save
      // AFTER checking import generation, character identity, and expected revision!
      build.source = 'pob2-paste';
      build.importSource = 'pob2-paste';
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
  ipcMain.handle('pob:engine-query', (_e, payload = {}) => {
    const xml = payload.rawXml || pobBridge.loadSavedBuild(payload.characterName || '')?.rawXml || '';
    if (!xml) return { ok: false, error: 'No PoB2 XML available for PoB2 database/character query.' };
    return pobEngine.queryPobData(xml, payload);
  });
  ipcMain.handle('pob:list-build-planner-files', () => listExistingBuildFiles());
  ipcMain.handle('pob:open-build-planner-dir', () => {
    const dir = getBuildPlannerDir();
    fs.mkdirSync(dir, { recursive: true });
    return shell.openPath(dir);
  });
  ipcMain.handle('pob:export-build-planner', async (_e, payload = {}) => {
    try {
      const xml = payload.rawXml || pobBridge.loadSavedBuild(payload.characterName || '')?.rawXml || '';
      if (!xml) return { ok: false, error: 'Re-import your character from Path of Building 2 once before exporting a .build file.' };
      const exp = await pobEngine.exportPoe2Build(xml, payload);
      if (!exp?.ok) return { ok: false, error: exp?.error || 'Path of Building 2 could not create the .build file.' };
      return writeOrMergeBuildFile({
        mode: payload.mode === 'merge' ? 'merge' : 'new',
        targetFileName: payload.targetFileName || '',
        buildName: payload.buildName || payload.characterName || 'PoE2 Companion Build',
        treeVersion: exp.treeVersion || '1.0',
        fullBuildObj: exp.fullBuildObj,
        addedEntries: exp.addedEntries || {},
        mainSkillId: exp.mainSkillId || '',
        skippedSupports: exp.skippedSupports,
      });
    } catch (err) {
      return { ok: false, error: err.message || 'The .build file could not be saved.' };
    }
  });
  ipcMain.handle('overlay:read-clipboard', async () => (await clipboardIo.readText()) ?? '');
  ipcMain.handle('overlay:read-clipboard-image', async () => {
    try {
      const img = (await clipboardIo.readImage())?.image;
      if (!img) return { ok: false, empty: true };
      const sz = img.getSize();
      let outImg = img;
      if (sz.width > 1400) {
        outImg = img.resize({ width: 1400, quality: 'good' });
      }
      const jpeg = outImg.toJPEG(86);
      if (!jpeg || !jpeg.length) {
        const png = outImg.toPNG();
        if (!png || !png.length) return { ok: false, empty: true };
        return { ok: true, dataUrl: `data:image/png;base64,${png.toString('base64')}`, width: outImg.getSize().width, height: outImg.getSize().height };
      }
      return { ok: true, dataUrl: `data:image/jpeg;base64,${jpeg.toString('base64')}`, width: outImg.getSize().width, height: outImg.getSize().height };
    } catch (err) {
      return { ok: false, error: err?.message || 'Could not read image from clipboard' };
    }
  });
  ipcMain.handle('overlay:capture-screen-snip', () => captureScreenSnipFromUser());
  ipcMain.handle('overlay:scan-ritual-ocr', async () => {
    const snip = await captureScreenSnipFromUser();
    if (!snip.ok || !snip.dataUrl) return snip;
    const b64 = snip.dataUrl.replace(/^data:image\/\w+;base64,/, '');
    const tmpPath = path.join(os.tmpdir(), `poe2_ritual_snip_${Date.now()}.jpg`);
    fs.writeFileSync(tmpPath, Buffer.from(b64, 'base64'));
    try {
      const text = (await winInput.ocrImageFile(tmpPath, 2400)) || '';
      return { ok: true, text, lines: text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) };
    } finally {
      try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    }
  });
}

app.whenReady().then(async () => {
  diagLog = new DiagnosticLogRecorder({
    persistPath: path.join(app.getPath('userData'), 'diagnostic-events.json'),
  });
  diagLog.record('main', 'app:ready', { version: app.getVersion(), packaged: app.isPackaged, autostart: launchedInAutostart });
  registerLegalIpc();
  if (hasCurrentLegalAcceptance(loadClientConfig())) await startAcceptedServices();
  createWindow();
  createTray();
}).catch((error) => {
  dialog.showErrorBox('PoE2 Companion could not start', error.message || 'Restart PoE2 Companion and try again.');
  app.quit();
});

// Everything here runs before the first await, so whatever is already on its way finds the app closing.
function beginShutdown() {
  shutdownInProgress = true;
  if (focusPollTimer) {
    clearInterval(focusPollTimer);
    focusPollTimer = null;
  }
  unregisterPoe2Macros();
  try { globalShortcut.unregisterAll(); } catch { /* ignore */ }
  unregisterFocusScopedAutoF2();
  winInput.beginShutdown();
}

function abortShutdown() {
  shutdownInProgress = false;
  winInput.cancelShutdown();
  pobEngine.reopen();
  const cfg = loadClientConfig();
  registerPrimaryHotkeys(cfg);
  if (!focusPollTimer) armFocusPoll(cfg);
}

async function drainWorkersAndQuit() {
  const pobResult = await pobEngine.close();
  if (!pobResult?.workerExited) throw new Error('Worker exit unconfirmed.');
  if (!pobResult.profileRemoved) diagLog?.record('main', 'pob:profile-cleanup-unconfirmed');
  const { clipboardRecoveryFailed } = await winInput.stopGracefully();
  if (clipboardRecoveryFailed) {
    diagLog?.record('main', 'wininput:clipboard-recovery-unconfirmed');
    dialog.showErrorBox('Check your clipboard', 'PoE2 Companion could not confirm that your clipboard was put back after a chat command. It may hold the chat command instead of what you last copied, so copy your text or picture again before you paste.');
  }
  readyToQuit = true;
  app.quit();
}

app.on('before-quit', (event) => {
  if (readyToQuit || !acceptedServicesStarted) return;
  event.preventDefault();
  if (shutdownInProgress) return;
  beginShutdown();
  drainWorkersAndQuit().catch(() => {
    // Keep ownership of a worker whose exit is unconfirmed, and stay usable until the player retries Quit.
    abortShutdown();
    diagLog?.record('main', 'pob:shutdown-unconfirmed');
    dialog.showErrorBox('PoE2 Companion', 'Could not confirm the local Path of Building 2 worker has exited. Please try Quit again.');
  });
});

app.on('will-quit', () => {
  if (diagLog) diagLog.flush();
  if (focusPollTimer) {
    clearInterval(focusPollTimer);
    focusPollTimer = null;
  }
  unregisterPoe2Macros();
  if (logWatcher) logWatcher.stop();
  if (tradeBrowser) tradeBrowser.dispose();
  if (pobBridge) pobBridge.dispose();
  if (pobEngine && !readyToQuit) pobEngine.stop();
  winInput.stop();
  globalShortcut.unregisterAll();
  if (localServer) {
    try { localServer.close(); } catch { /* ignore */ }
  }
});
